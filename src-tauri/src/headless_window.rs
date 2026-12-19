//! How much one request to an API entry may carry (docs/headless.md § The API read-agent): the
//! model's context window as its server reports it (Ollama, LM Studio), else the entry's own field,
//! else 32k, and the per-call byte budget a read derives from it.

use serde_json::{json, Value};

use crate::headless::{BackendSpec, Kind, Tier};
use crate::headless_api::Conn;

/// The plan for a server that says nothing and an entry that names no window.
pub(crate) const ASSUMED: u32 = 32_768;
/// Ollama's window for a model it has not loaded and no `num_ctx` names: its smallest default
/// (it picks 4k, 32k or 256k by VRAM, and `OLLAMA_CONTEXT_LENGTH` overrides it unseen).
const OLLAMA_DEFAULT: u32 = 4_096;
pub(crate) const MIN: u32 = 1_024;
pub(crate) const MAX: u32 = 10_000_000;
/// From this window up a read keeps the multi-turn tool loop; below it, plan, read and notes.
pub(crate) const LOOP_MIN: u32 = 128_000;

#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Server {
    Ollama,
    Lmstudio,
}

/// Where the number came from: what the loaded model runs with, a Modelfile's `num_ctx`, the
/// server's default for a model not loaded yet, a guess under such a model's maximum, the entry,
/// or the assumption.
#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Basis {
    Running,
    NumCtx,
    Default,
    Max,
    Entry,
    Assumed,
}

#[derive(serde::Serialize, Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Window {
    pub(crate) tokens: u32,
    pub(crate) server: Option<Server>,
    pub(crate) basis: Basis,
}

impl Window {
    /// A local server's model that is not loaded: only once it is does the server know its window.
    fn guessed(&self) -> bool {
        self.server.is_some() && !matches!(self.basis, Basis::Running | Basis::NumCtx)
    }
}

/// Bytes of request body one call may send: half the window for input, at 3.5 bytes a token
/// (a low guess, so the real count stays under). The other half is the answer's room.
pub(crate) fn room(tokens: u32) -> usize {
    tokens as usize / 2 * 7 / 2
}

fn count(v: &Value) -> Option<u32> {
    v.as_u64().and_then(|n| u32::try_from(n).ok()).filter(|n| (MIN..=MAX).contains(n))
}

/// Ollama answers `llama3.2` as `llama3.2:latest`.
fn same_model(a: &str, b: &str) -> bool {
    let (a, b) = (a.trim().to_lowercase(), b.trim().to_lowercase());
    a == b || a == format!("{b}:latest") || b == format!("{a}:latest")
}

fn num_ctx(parameters: &str) -> Option<u32> {
    parameters.lines().find_map(|l| {
        let mut w = l.split_whitespace();
        (w.next() == Some("num_ctx")).then(|| w.next()?.parse::<u64>().ok()).flatten()
    }).and_then(|n| count(&json!(n)))
}

/// The window a read plans for. A model that is not loaded is loaded first, then asked about again.
pub(crate) async fn settle(conn: &Conn, entry: Option<u32>) -> Window {
    let w = detect(conn, entry).await;
    if !w.guessed() {
        return w;
    }
    conn.load().await;
    detect(conn, entry).await
}

/// Asked of the server when it can tell; the entry's field only where it cannot.
async fn detect(conn: &Conn, entry: Option<u32>) -> Window {
    let entry = entry.and_then(|n| count(&json!(n)));
    let model = conn.model.as_str();
    let win = |tokens, server, basis| Window { tokens, server, basis };
    let or_entry = |server, fallback: Option<Window>| match entry {
        Some(n) => win(n, server, Basis::Entry),
        None => fallback.unwrap_or(win(ASSUMED, server, Basis::Assumed)),
    };
    if let Some(ps) = conn.probe("/api/ps", None).await.filter(|v| v["models"].is_array()) {
        let o = Some(Server::Ollama);
        let running = ps["models"].as_array().into_iter().flatten()
            .find(|m| [&m["name"], &m["model"]].iter().any(|n| n.as_str().is_some_and(|n| same_model(n, model))))
            .and_then(|m| count(&m["context_length"]));
        if let Some(n) = running {
            return win(n, o, Basis::Running);
        }
        let show = conn.probe("/api/show", Some(json!({ "model": model }))).await.unwrap_or(Value::Null);
        if let Some(n) = show["parameters"].as_str().and_then(num_ctx) {
            return win(n, o, Basis::NumCtx);
        }
        let arch = show["model_info"]["general.architecture"].as_str().unwrap_or_default();
        let max = count(&show["model_info"][format!("{arch}.context_length")]);
        return or_entry(o, Some(win(max.map_or(OLLAMA_DEFAULT, |m| m.min(OLLAMA_DEFAULT)), o, Basis::Default)));
    }
    let lm = conn.probe("/api/v1/models", None).await
        .filter(|v| v["models"].as_array().is_some_and(|a| a.iter().any(|m| m["key"].is_string())));
    if let Some(lm) = lm {
        let l = Some(Server::Lmstudio);
        let models = lm["models"].as_array().into_iter().flatten();
        let ids = |m: &&Value| m["loaded_instances"].as_array().into_iter().flatten().any(|i| i["id"].as_str().is_some_and(|i| same_model(i, model)));
        let Some(m) = models.clone().find(|m| m["key"].as_str().is_some_and(|k| same_model(k, model))).or_else(|| models.clone().find(ids)) else {
            return or_entry(l, None);
        };
        let loaded = m["loaded_instances"].as_array().into_iter().flatten();
        let inst = loaded.clone().find(|i| i["id"].as_str().is_some_and(|i| same_model(i, model))).or_else(|| loaded.clone().next());
        if let Some(n) = inst.and_then(|i| count(&i["config"]["context_length"])) {
            return win(n, l, Basis::Running);
        }
        // The maximum is not what LM Studio will load it with, which can be far less.
        return or_entry(l, count(&m["max_context_length"]).map(|n| win(n.min(ASSUMED), l, Basis::Max)));
    }
    or_entry(None, None)
}

/// What to change when a window is too small, by the server that sets it.
pub(crate) fn fix(w: &Window) -> &'static str {
    match w.server {
        Some(Server::Ollama) => "Raise it with PARAMETER num_ctx 16384 (or more) in a Modelfile, or OLLAMA_CONTEXT_LENGTH where the Ollama server starts.",
        Some(Server::Lmstudio) => "Load the model in LM Studio with a context length of 16,384 or more.",
        None => "Use a model with a larger window, or set its real size as Context window on the API in Settings › Model.",
    }
}

pub(crate) fn tokens(n: u32) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// The window a read of this entry plans for, its model loaded, for Settings › Model's *Test*.
#[tauri::command]
pub(crate) async fn api_window(backend: BackendSpec) -> Result<Window, String> {
    if backend.kind != Kind::Api {
        return Err("only an API entry has a window to ask about".into());
    }
    let owned = backend.clone();
    let conn = tauri::async_runtime::spawn_blocking(move || Conn::open(&owned, Tier::Strong)).await.map_err(|e| e.to_string())??;
    Ok(settle(&conn, backend.context_window).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    /// What a fake server was asked: method, path, and the Authorization header.
    type Log = Arc<Mutex<Vec<(String, String, Option<String>)>>>;

    /// A server answering by path; a path it does not know is a 404, and a 302's text is where to.
    fn server(routes: Vec<(&'static str, u16, String)>) -> (String, Log) {
        let s = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = s.server_addr().to_ip().unwrap().port();
        let log = Log::default();
        let l = log.clone();
        std::thread::spawn(move || {
            while let Ok(Some(mut req)) = s.recv_timeout(Duration::from_secs(10)) {
                let mut body = String::new();
                let _ = req.as_reader().read_to_string(&mut body);
                let auth = req.headers().iter().find(|h| h.field.equiv("authorization")).map(|h| h.value.to_string());
                let path = req.url().to_string();
                l.lock().unwrap().push((req.method().to_string(), path.clone(), auth));
                let (code, text): (u16, String) = routes.iter().find(|(p, _, _)| *p == path).map_or((404, "{}".to_string()), |(_, c, t)| (*c, t.clone()));
                let mut res = tiny_http::Response::from_string(text.clone()).with_status_code(code);
                if code == 302 {
                    res = res.with_header(tiny_http::Header::from_bytes(&b"Location"[..], text.as_bytes()).unwrap());
                }
                let _ = req.respond(res);
            }
        });
        (format!("http://127.0.0.1:{port}"), log)
    }

    fn conn(base: &str, model: &str, key: Option<&str>) -> Conn {
        let spec: BackendSpec = serde_json::from_str(&format!(r#"{{"kind":"api","entryId":"w1","format":"openai","baseUrl":"{base}/v1","strong":"{model}"}}"#)).unwrap();
        Conn::keyed(&spec, key)
    }

    fn run(c: &Conn, entry: Option<u32>) -> Window {
        tauri::async_runtime::block_on(detect(c, entry))
    }

    const SHOW: &str = r#"{"parameters":"temperature 0.7","model_info":{"general.architecture":"llama","llama.context_length":131072}}"#;

    #[test]
    fn ollama_says_what_a_loaded_model_runs_with() {
        let ps = r#"{"models":[{"name":"other:latest","model":"other:latest","context_length":2048},{"name":"qwen3:latest","model":"qwen3:latest","context_length":8192}]}"#;
        let (base, log) = server(vec![("/api/ps", 200, ps.into())]);
        assert_eq!(run(&conn(&base, "qwen3", None), Some(65_536)), Window { tokens: 8192, server: Some(Server::Ollama), basis: Basis::Running }, "the running model wins over the entry");
        assert_eq!(log.lock().unwrap().len(), 1, "one probe is enough");
    }

    #[test]
    fn ollama_not_loaded_reads_num_ctx_else_its_default() {
        let empty = r#"{"models":[]}"#.to_string();
        let (base, log) = server(vec![("/api/ps", 200, empty.clone()), ("/api/show", 200, SHOW.replace("temperature 0.7", r"temperature 0.7\nnum_ctx 16384"))]);
        assert_eq!(run(&conn(&base, "llama3.2", None), None), Window { tokens: 16_384, server: Some(Server::Ollama), basis: Basis::NumCtx });
        assert_eq!(log.lock().unwrap()[1].0, "POST");

        let (base, _) = server(vec![("/api/ps", 200, empty.clone()), ("/api/show", 200, SHOW.into())]);
        let c = conn(&base, "llama3.2", None);
        assert_eq!(run(&c, None), Window { tokens: 4096, server: Some(Server::Ollama), basis: Basis::Default });
        assert_eq!(run(&c, Some(32_768)).basis, Basis::Entry, "the entry knows what OLLAMA_CONTEXT_LENGTH says");

        let tiny = SHOW.replace("131072", "2048");
        let (base, _) = server(vec![("/api/ps", 200, empty), ("/api/show", 200, tiny)]);
        assert_eq!(run(&conn(&base, "llama3.2", None), None).tokens, 2048, "never more than the model holds");
    }

    #[test]
    fn lm_studio_says_what_is_loaded_else_a_guess_under_the_maximum() {
        let loaded = r#"{"models":[{"type":"llm","key":"google/gemma-4","loaded_instances":[{"id":"google/gemma-4","config":{"context_length":4096}}],"max_context_length":262144}]}"#;
        let (base, log) = server(vec![("/api/v1/models", 200, loaded.into())]);
        assert_eq!(run(&conn(&base, "google/gemma-4", None), None), Window { tokens: 4096, server: Some(Server::Lmstudio), basis: Basis::Running });
        assert_eq!(log.lock().unwrap().iter().map(|l| l.1.as_str()).collect::<Vec<_>>(), ["/api/ps", "/api/v1/models"], "a 404 from Ollama's endpoint moves on");

        let idle = r#"{"models":[{"type":"llm","key":"google/gemma-4","loaded_instances":[],"max_context_length":262144}]}"#;
        let (base, _) = server(vec![("/api/v1/models", 200, idle.into())]);
        let c = conn(&base, "google/gemma-4", None);
        assert_eq!(run(&c, None), Window { tokens: ASSUMED, server: Some(Server::Lmstudio), basis: Basis::Max }, "never the tool loop on a maximum");
        let (base, _) = server(vec![("/api/v1/models", 200, idle.replace("262144", "8192"))]);
        assert_eq!(run(&conn(&base, "google/gemma-4", None), None).tokens, 8192);
        assert_eq!(run(&c, Some(8192)).basis, Basis::Entry);
        assert_eq!(run(&conn(&base, "elsewhere", None), None), Window { tokens: ASSUMED, server: Some(Server::Lmstudio), basis: Basis::Assumed });
    }

    /// A server whose answer to `path` is `before` until a chat request loads the model.
    fn loads(path: &'static str, before: &'static str, after: &'static str) -> (String, Arc<Mutex<Vec<String>>>) {
        let s = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let port = s.server_addr().to_ip().unwrap().port();
        let chats = Arc::new(Mutex::new(Vec::new()));
        let log = chats.clone();
        std::thread::spawn(move || {
            while let Ok(Some(mut req)) = s.recv_timeout(Duration::from_secs(10)) {
                let mut body = String::new();
                let _ = req.as_reader().read_to_string(&mut body);
                let (code, text) = match req.url() {
                    "/v1/chat/completions" => { log.lock().unwrap().push(body); (200, "{}") }
                    u if u == path => (200, if log.lock().unwrap().is_empty() { before } else { after }),
                    _ => (404, "{}"),
                };
                let _ = req.respond(tiny_http::Response::from_string(text).with_status_code(code));
            }
        });
        (format!("http://127.0.0.1:{port}"), chats)
    }

    #[test]
    fn a_model_not_loaded_is_loaded_and_asked_about_again() {
        let ask = |base: &str, entry| tauri::async_runtime::block_on(settle(&conn(base, "qwen3", None), entry));
        let (base, chats) = loads("/api/v1/models", r#"{"models":[{"key":"qwen3","loaded_instances":[],"max_context_length":262144}]}"#,
            r#"{"models":[{"key":"qwen3","loaded_instances":[{"id":"qwen3","config":{"context_length":4096}}],"max_context_length":262144}]}"#);
        assert_eq!(ask(&base, Some(200_000)), Window { tokens: 4096, server: Some(Server::Lmstudio), basis: Basis::Running }, "what it loaded with beats the entry");
        assert_eq!(ask(&base, None).tokens, 4096);
        let sent = chats.lock().unwrap().clone();
        assert!(sent.len() == 1 && sent[0].contains(r#""max_tokens":1"#) && sent[0].contains("qwen3"), "loaded once, by one token: {sent:?}");

        let (base, chats) = loads("/api/ps", r#"{"models":[]}"#, r#"{"models":[{"name":"qwen3:latest","context_length":32768}]}"#);
        assert_eq!(ask(&base, None), Window { tokens: 32_768, server: Some(Server::Ollama), basis: Basis::Running }, "Ollama's 4k guess is lifted");
        assert_eq!(chats.lock().unwrap().len(), 1);

        let (base, log) = server(vec![]);
        assert_eq!(ask(&base, Some(200_000)).basis, Basis::Entry);
        assert!(log.lock().unwrap().iter().all(|l| l.0 == "GET"), "a server that says nothing about itself is sent nothing to load");
    }

    #[test]
    fn a_server_that_says_nothing_or_garbage_is_the_entry_or_the_assumption() {
        let (base, _) = server(vec![]);
        let c = conn(&base, "m", None);
        assert_eq!(run(&c, None), Window { tokens: ASSUMED, server: None, basis: Basis::Assumed });
        assert_eq!(run(&c, Some(200_000)), Window { tokens: 200_000, server: None, basis: Basis::Entry });
        assert_eq!(run(&c, Some(10)).basis, Basis::Assumed, "an entry out of bounds counts for nothing");
        let garbage = vec![
            ("/api/ps", 200, "not json".to_string()),
            ("/api/v1/models", 200, r#"{"error":"Unexpected endpoint"}"#.to_string()),
        ];
        let (base, _) = server(garbage);
        assert_eq!(run(&conn(&base, "m", None), None).basis, Basis::Assumed);
        let odd = r#"{"models":[{"name":"m","context_length":"big"}]}"#.to_string();
        let (base, _) = server(vec![("/api/ps", 200, odd), ("/api/show", 500, "{}".into())]);
        assert_eq!(run(&conn(&base, "m", None), None), Window { tokens: 4096, server: Some(Server::Ollama), basis: Basis::Default });
    }

    #[test]
    fn a_probe_carries_the_key_only_to_the_entrys_own_server() {
        let (away, away_log) = server(vec![]);
        let (base, log) = server(vec![("/api/ps", 302, format!("{away}/api/ps")), ("/api/v1/models", 302, format!("{away}/api/v1/models"))]);
        assert_eq!(run(&conn(&base, "m", Some("sk-local-1")), None).basis, Basis::Assumed);
        let log = log.lock().unwrap();
        assert!(log.iter().all(|(_, _, a)| a.as_deref() == Some("Bearer sk-local-1")), "{log:?}");
        assert!(away_log.lock().unwrap().is_empty(), "nothing reached the other host");
    }

    #[test]
    fn the_budget_is_half_the_window_at_three_and_a_half_bytes_a_token() {
        assert_eq!(room(4096), 7168);
        assert_eq!(room(ASSUMED), 57_344);
        assert_eq!(room(LOOP_MIN), 224_000);
        assert_eq!(tokens(4096), "4,096");
        assert_eq!(tokens(262_144), "262,144");
        assert_eq!(tokens(512), "512");
        assert!(fix(&Window { tokens: 4096, server: Some(Server::Ollama), basis: Basis::Running }).contains("num_ctx"));
    }
}
