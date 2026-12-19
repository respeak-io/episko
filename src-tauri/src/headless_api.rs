//! Episko's model over an HTTP API (docs/headless.md): `ask` on an OpenAI-style
//! `/chat/completions` or Anthropic's `/v1/messages`, and the `Conn` ./headless_tools' loop posts
//! through. The entry comes with the invoke; its key comes from ./api_keys by entry id and is never
//! logged, echoed or sent over plain http off the machine.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::headless::{Answer, ApiFormat, BackendSpec, Tier, STOPPED};

const CONNECT: Duration = Duration::from_secs(10);
const TOTAL: Duration = Duration::from_secs(120);
const PROBE: Duration = Duration::from_secs(3);
pub(crate) const MAX_TOKENS: u32 = 4096;
const ANTHROPIC_VERSION: &str = "2023-06-01";
pub(crate) const TOOL: &str = "answer";

/// One request as it goes out, built without a client so a test can read it whole.
#[derive(PartialEq)]
struct Call {
    url: String,
    headers: Vec<(&'static str, String)>,
    body: Value,
}

// By hand: the derived one would print the key in a failed assertion.
impl std::fmt::Debug for Call {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let names: Vec<_> = self.headers.iter().map(|(h, _)| *h).collect();
        f.debug_struct("Call").field("url", &self.url).field("headers", &names).field("body", &self.body).finish()
    }
}

fn model_for(spec: &BackendSpec, tier: Tier) -> Result<String, String> {
    let pick = |m: &Option<String>| m.as_deref().map(str::trim).filter(|m| !m.is_empty()).map(String::from);
    let (want, other) = match tier { Tier::Quick => (&spec.quick, &spec.strong), Tier::Strong => (&spec.strong, &spec.quick) };
    pick(want).or_else(|| pick(other)).ok_or_else(|| "this API names no model: add a model id to it in Settings › Model".into())
}

fn loopback(u: &url::Url) -> bool {
    match u.host() {
        Some(url::Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// The endpoint for `base`, which may already end in the path the format adds. A key goes over
/// https, or over plain http only to this machine (a local server).
fn endpoint(format: ApiFormat, base: &str, keyed: bool) -> Result<url::Url, String> {
    let base = base.trim();
    let mut u = url::Url::parse(base).map_err(|_| format!("{base:?} is not an address; one starts with https://"))?;
    if !matches!(u.scheme(), "https" | "http") {
        return Err(format!("{base:?} is not an http or https address"));
    }
    if !u.username().is_empty() || u.password().is_some() || u.query().is_some() || u.fragment().is_some() {
        return Err("the base URL is an address alone: no user name, password, ? or # in it".into());
    }
    if keyed && u.scheme() == "http" && !loopback(&u) {
        return Err("a key is only sent over https, or over http to this machine: change the base URL to https".into());
    }
    let path = u.path().trim_end_matches('/').to_string();
    let (path, tail) = match format {
        ApiFormat::Openai => (path.strip_suffix("/chat/completions").unwrap_or(&path).to_string(), "/chat/completions"),
        ApiFormat::Anthropic => {
            let p = path.strip_suffix("/v1/messages").or_else(|| path.strip_suffix("/v1")).unwrap_or(&path);
            (p.to_string(), "/v1/messages")
        }
    };
    u.set_path(&format!("{path}{tail}"));
    Ok(u)
}

/// Asked in words, for a server that refused the typed way or never had one.
pub(crate) fn with_instruction(prompt: &str, schema: &Value) -> String {
    format!("{prompt}\n\nAnswer with one JSON object that fits this JSON Schema, and nothing else: no prose, no code fence.\n{schema}")
}

/// `typed` asks for the schema the server's own way: `response_format`, or a forced tool call.
fn build(format: ApiFormat, url: &url::Url, model: &str, key: Option<&str>, prompt: &str, schema: Option<&Value>, typed: bool) -> Call {
    let text = match schema {
        Some(s) if !typed => with_instruction(prompt, s),
        _ => prompt.to_string(),
    };
    let messages = json!([{ "role": "user", "content": text }]);
    let typed = schema.filter(|_| typed);
    match format {
        ApiFormat::Openai => {
            let mut body = json!({ "model": model, "messages": messages });
            if let Some(s) = typed {
                body["response_format"] = json!({ "type": "json_schema", "json_schema": { "name": TOOL, "schema": s } });
            }
            Call { url: url.to_string(), headers: headers(format, key), body }
        }
        ApiFormat::Anthropic => {
            let mut body = json!({ "model": model, "max_tokens": MAX_TOKENS, "messages": messages });
            if let Some(s) = typed {
                body["tools"] = json!([{ "name": TOOL, "description": "Give the answer.", "input_schema": s }]);
                body["tool_choice"] = json!({ "type": "tool", "name": TOOL });
            }
            Call { url: url.to_string(), headers: headers(format, key), body }
        }
    }
}

fn headers(format: ApiFormat, key: Option<&str>) -> Vec<(&'static str, String)> {
    match format {
        ApiFormat::Openai => key.map(|k| vec![("authorization", format!("Bearer {k}"))]).unwrap_or_default(),
        ApiFormat::Anthropic => {
            let mut h = vec![("anthropic-version", ANTHROPIC_VERSION.to_string())];
            h.extend(key.map(|k| ("x-api-key", k.to_string())));
            h
        }
    }
}

/// A JSON object in a model's prose: bare, fenced, or the outermost braces in a sentence.
pub(crate) fn json_in(text: &str) -> Option<Value> {
    let t = text.trim();
    let t = t.strip_prefix("```json").or_else(|| t.strip_prefix("```")).map_or(t, |r| r.trim_end().trim_end_matches("```")).trim();
    if let Some(v) = serde_json::from_str::<Value>(t).ok().filter(Value::is_object) {
        return Some(v);
    }
    let (a, b) = (t.find('{')?, t.rfind('}')?);
    serde_json::from_str::<Value>(t.get(a..=b)?).ok().filter(Value::is_object)
}

fn read_answer(format: ApiFormat, v: &Value, schema: bool) -> Result<Answer, String> {
    let (text, tool) = match format {
        ApiFormat::Openai => {
            let msg = &v["choices"][0]["message"];
            if let Some(r) = msg["refusal"].as_str().filter(|r| !r.is_empty()) {
                return Err(format!("the model declined: {}", clip(r)));
            }
            let text = match &msg["content"] {
                Value::String(s) => s.clone(),
                Value::Array(parts) => parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join(""),
                _ => String::new(),
            };
            (text, None)
        }
        ApiFormat::Anthropic => {
            let blocks = v["content"].as_array().map(Vec::as_slice).unwrap_or_default();
            let text = blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("");
            let tool = blocks.iter().find(|b| b["type"] == "tool_use" && b["name"] == TOOL).map(|b| b["input"].clone());
            (text, tool.filter(Value::is_object))
        }
    };
    let text = text.trim().to_string();
    if !schema {
        return if text.is_empty() { Err("the answer was empty".into()) } else { Ok(Answer { text, json: None }) };
    }
    let json = tool.or_else(|| json_in(&text)).ok_or("the answer filled no schema")?;
    Ok(Answer { text: if text.is_empty() { json.to_string() } else { text }, json: Some(json) })
}

pub(crate) fn clip(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() <= 200 { s.to_string() } else { format!("{}…", s.chars().take(199).collect::<String>()) }
}

/// What the server said about itself, from either format's error body or its text.
fn server_says(body: &str) -> String {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let said = v["error"]["message"].as_str().or_else(|| v["error"].as_str()).or_else(|| v["message"].as_str());
    clip(said.unwrap_or(body))
}

fn status_error(host: &str, status: u16, body: &str, model: &str, keyed: bool) -> String {
    let said = server_says(body);
    let why = match status {
        401 | 403 if keyed => format!("{host} refused the key ({status}): save the right one for this API"),
        401 | 403 => format!("{host} wants a key ({status}): save one for this API"),
        404 => format!("{host} answered 404: check the base URL, and that the model {model:?} exists there"),
        429 => format!("{host} is rate limiting ({status}): try again later"),
        300..=399 => format!("{host} redirected ({status}): put the address it moves to in the base URL"),
        _ => format!("{host} answered {status}"),
    };
    if said.is_empty() { why } else { format!("{why}: {said}") }
}

/// A server that cannot take a typed schema answers 400 or 422; the retry asks in words.
pub(crate) fn schema_refused(status: u16) -> bool {
    matches!(status, 400 | 422)
}

/// One client per kind of host: a proxy is for leaving the machine, never for a local server.
fn client(local: bool) -> Result<reqwest::Client, String> {
    static REMOTE: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    static LOCAL: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    let make = || {
        // `rustls-no-provider`: a client cannot be built before one is installed. Err = already is.
        let _ = rustls::crypto::ring::default_provider().install_default();
        let b = reqwest::Client::builder().connect_timeout(CONNECT).timeout(TOTAL)
            .redirect(reqwest::redirect::Policy::none()).user_agent("Episko");
        (if local { b.no_proxy() } else { b }).build().map_err(|e| format!("could not set up the HTTP client: {e}"))
    };
    (if local { &LOCAL } else { &REMOTE }).get_or_init(make).clone()
}

pub(crate) enum Sent {
    Status(u16, String),
    Failed(String),
    Stopped,
    Late,
}

async fn send(call: &Call, host: &str, local: bool) -> Result<Value, Sent> {
    let mut req = client(local).map_err(Sent::Failed)?.post(&call.url).json(&call.body);
    for (h, v) in &call.headers {
        req = req.header(*h, v);
    }
    let res = req.send().await.map_err(|e| Sent::Failed(if e.is_connect() {
        format!("could not connect to {host}: is the server running, and is the base URL right?")
    } else if e.is_timeout() {
        format!("{host} did not answer within {}s", TOTAL.as_secs())
    } else {
        format!("the request to {host} failed: {}", e.without_url())
    }))?;
    let status = res.status().as_u16();
    let body = res.text().await.map_err(|e| Sent::Failed(format!("{host}'s answer broke off: {}", e.without_url())))?;
    if !(200..300).contains(&status) {
        return Err(Sent::Status(status, body));
    }
    serde_json::from_str(&body).map_err(|_| Sent::Failed(format!("{host} answered with something that is not JSON: {}", clip(&body))))
}

/// A server's text can quote what it was sent; the key never leaves this function in it.
fn scrub(s: String, key: Option<&str>) -> String {
    match key {
        Some(k) if k.len() >= 4 => s.replace(k, "…"),
        _ => s,
    }
}

/// One entry, ready to post to. No `Debug`: it holds the key.
#[derive(Clone)]
pub(crate) struct Conn {
    pub(crate) format: ApiFormat,
    url: url::Url,
    host: String,
    local: bool,
    pub(crate) model: String,
    key: Option<String>,
}

impl Conn {
    /// Opens the key, which on macOS waits on /usr/bin/security: call it off the async workers.
    pub(crate) fn open(spec: &BackendSpec, tier: Tier) -> Result<Conn, String> {
        let format = spec.format.ok_or("this API names no format")?;
        let id = spec.entry_id.as_deref().filter(|id| crate::api_keys::valid_id(id)).ok_or("this API has no entry id")?;
        let key = crate::api_keys::open(id);
        let url = endpoint(format, spec.base_url.as_deref().unwrap_or_default(), key.is_some())?;
        let (host, local) = (url.host_str().unwrap_or("the server").to_string(), loopback(&url));
        Ok(Conn { format, model: model_for(spec, tier)?, url, host, local, key })
    }

    fn call(&self, body: Value) -> Call {
        Call { url: self.url.to_string(), headers: headers(self.format, self.key.as_deref()), body }
    }

    /// What went wrong in words, the key taken out of anything the server echoed.
    pub(crate) fn fail(&self, s: Sent) -> String {
        let e = match s {
            Sent::Status(status, body) => status_error(&self.host, status, &body, &self.model, self.key.is_some()),
            Sent::Failed(e) => e,
            Sent::Stopped => STOPPED.to_string(),
            Sent::Late => format!("{} gave no answer in time", self.host),
        };
        scrub(e, self.key.as_deref())
    }

    /// One request from a blocking thread. `stop` or `deadline` drops it mid-flight.
    pub(crate) fn post(&self, body: Value, stop: &AtomicBool, deadline: Instant) -> Result<Value, Sent> {
        let (call, host, local) = (self.call(body), self.host.clone(), self.local);
        wait(async move { send(&call, &host, local).await }, stop, deadline)?
    }

    /// `path` on the base URL's own server (scheme, host and port), with the entry's headers and a
    /// short timeout; None for anything but a 2xx JSON answer. A redirect is never followed.
    pub(crate) async fn probe(&self, path: &str, body: Option<Value>) -> Option<Value> {
        let mut u = self.url.clone();
        u.set_path(path);
        let c = client(self.local).ok()?;
        let mut req = match body { Some(b) => c.post(u.as_str()).json(&b), None => c.get(u.as_str()) }.timeout(PROBE);
        for (h, v) in headers(self.format, self.key.as_deref()) {
            req = req.header(h, v);
        }
        let res = req.send().await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        serde_json::from_str(&res.text().await.ok()?).ok()
    }

    /// Makes a local server load the model, by the smallest request there is: one token. What it
    /// answers does not matter, and a model it cannot load fails on the first real request.
    pub(crate) async fn load(&self) {
        let body = json!({ "model": self.model, "max_tokens": 1, "messages": [{ "role": "user", "content": "ready" }] });
        let _ = send(&self.call(body), &self.host, self.local).await;
    }

    #[cfg(test)]
    pub(crate) fn keyed(spec: &BackendSpec, key: Option<&str>) -> Conn {
        let mut c = Conn::open(spec, Tier::Strong).unwrap();
        let url = endpoint(c.format, spec.base_url.as_deref().unwrap_or_default(), key.is_some()).unwrap();
        (c.url, c.key) = (url, key.map(String::from));
        c
    }
}

/// `fut` run as a task from a blocking thread, dropped when `stop` is set or `deadline` passes.
pub(crate) fn wait<T: Send + 'static>(fut: impl std::future::Future<Output = T> + Send + 'static, stop: &AtomicBool, deadline: Instant) -> Result<T, Sent> {
    let (tx, rx) = std::sync::mpsc::channel();
    let task = tauri::async_runtime::spawn(async move { let _ = tx.send(fut.await); });
    loop {
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(r) => return Ok(r),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return Err(Sent::Failed("the request ended without an answer".into())),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
        }
        if stop.load(Ordering::SeqCst) {
            task.abort();
            return Err(Sent::Stopped);
        }
        if Instant::now() >= deadline {
            task.abort();
            return Err(Sent::Late);
        }
    }
}

pub(crate) async fn ask(spec: &BackendSpec, tier: Tier, prompt: &str, schema: Option<&str>) -> Result<Answer, String> {
    let owned = spec.clone();
    let conn = tauri::async_runtime::spawn_blocking(move || Conn::open(&owned, tier)).await.map_err(|e| e.to_string())??;
    let schema = schema.map(serde_json::from_str::<Value>).transpose().map_err(|e| format!("the schema is not JSON: {e}"))?;
    let call = |typed| build(conn.format, &conn.url, &conn.model, conn.key.as_deref(), prompt, schema.as_ref(), typed);
    let mut out = send(&call(true), &conn.host, conn.local).await;
    if matches!(&out, Err(Sent::Status(s, _)) if schema.is_some() && schema_refused(*s)) {
        out = send(&call(false), &conn.host, conn.local).await;
    }
    match out {
        Ok(v) => read_answer(conn.format, &v, schema.is_some()).map_err(|e| scrub(e, conn.key.as_deref())),
        Err(s) => Err(conn.fail(s)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(json: &str) -> BackendSpec {
        serde_json::from_str(json).unwrap()
    }

    fn url(format: ApiFormat, base: &str) -> String {
        endpoint(format, base, false).map(|u| u.to_string()).unwrap_or_else(|e| e)
    }

    #[test]
    fn a_base_url_becomes_its_formats_endpoint() {
        assert_eq!(url(ApiFormat::Openai, "https://api.openai.com/v1"), "https://api.openai.com/v1/chat/completions");
        assert_eq!(url(ApiFormat::Openai, "https://api.openai.com/v1/"), "https://api.openai.com/v1/chat/completions");
        assert_eq!(url(ApiFormat::Openai, "http://localhost:11434/v1/chat/completions"), "http://localhost:11434/v1/chat/completions");
        assert_eq!(url(ApiFormat::Anthropic, "https://api.anthropic.com"), "https://api.anthropic.com/v1/messages");
        assert_eq!(url(ApiFormat::Anthropic, "https://api.anthropic.com/v1"), "https://api.anthropic.com/v1/messages");
        assert_eq!(url(ApiFormat::Anthropic, "https://proxy.example/anthropic/v1/messages"), "https://proxy.example/anthropic/v1/messages");
        for bad in ["", "api.openai.com", "ftp://x/v1", "https://u:p@x/v1", "https://x/v1?k=1", "https://x/v1#a"] {
            assert!(endpoint(ApiFormat::Openai, bad, false).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_key_never_goes_over_plain_http_off_the_machine() {
        assert!(endpoint(ApiFormat::Openai, "http://192.168.1.5:1234/v1", false).is_ok(), "no key, any server");
        assert!(endpoint(ApiFormat::Openai, "http://192.168.1.5:1234/v1", true).unwrap_err().contains("https"));
        for local in ["http://localhost:1234/v1", "http://127.0.0.1:8080/v1", "http://[::1]:8080/v1"] {
            assert!(endpoint(ApiFormat::Openai, local, true).is_ok(), "{local}");
        }
        assert!(endpoint(ApiFormat::Anthropic, "https://api.anthropic.com", true).is_ok());
    }

    #[test]
    fn a_tier_is_the_entrys_own_model_or_its_other_one() {
        let both = spec(r#"{"kind":"api","quick":"small","strong":"big"}"#);
        assert_eq!(model_for(&both, Tier::Quick).unwrap(), "small");
        assert_eq!(model_for(&both, Tier::Strong).unwrap(), "big");
        let one = spec(r#"{"kind":"api","quick":" ","strong":"big"}"#);
        assert_eq!(model_for(&one, Tier::Quick).unwrap(), "big", "a blank tier borrows the other");
        assert!(model_for(&spec(r#"{"kind":"api"}"#), Tier::Quick).is_err());
    }

    #[test]
    fn an_openai_request_asks_for_its_schema_then_in_words() {
        let u = endpoint(ApiFormat::Openai, "https://api.example/v1", true).unwrap();
        let schema = json!({"type":"object","properties":{"w":{"type":"string"}}});
        let typed = build(ApiFormat::Openai, &u, "m1", Some("sk-1"), "Hi", Some(&schema), true);
        assert_eq!(typed.url, "https://api.example/v1/chat/completions");
        assert_eq!(typed.headers, [("authorization", "Bearer sk-1".to_string())]);
        assert_eq!(typed.body, json!({
            "model": "m1", "messages": [{"role":"user","content":"Hi"}],
            "response_format": {"type":"json_schema","json_schema":{"name":"answer","schema":schema}},
        }));
        let words = build(ApiFormat::Openai, &u, "m1", None, "Hi", Some(&schema), false);
        assert!(words.headers.is_empty(), "no key, no header");
        assert!(words.body.get("response_format").is_none());
        let content = words.body["messages"][0]["content"].as_str().unwrap();
        assert!(content.starts_with("Hi\n\n") && content.ends_with(&schema.to_string()), "{content}");
        let prose = build(ApiFormat::Openai, &u, "m1", None, "Hi", None, true);
        assert_eq!(prose.body, json!({"model":"m1","messages":[{"role":"user","content":"Hi"}]}));
    }

    #[test]
    fn an_anthropic_request_forces_its_tool_for_a_schema() {
        let u = endpoint(ApiFormat::Anthropic, "https://api.anthropic.com", true).unwrap();
        let schema = json!({"type":"object"});
        let c = build(ApiFormat::Anthropic, &u, "m2", Some("k-2"), "Hi", Some(&schema), true);
        assert_eq!(c.url, "https://api.anthropic.com/v1/messages");
        assert_eq!(c.headers, [("anthropic-version", "2023-06-01".to_string()), ("x-api-key", "k-2".to_string())]);
        assert_eq!(c.body["max_tokens"], MAX_TOKENS);
        assert_eq!(c.body["tools"][0]["input_schema"], schema);
        assert_eq!(c.body["tool_choice"], json!({"type":"tool","name":"answer"}));
        let prose = build(ApiFormat::Anthropic, &u, "m2", None, "Hi", None, true);
        assert!(prose.body.get("tools").is_none() && prose.headers.len() == 1);
        assert!(!format!("{c:?}").contains("k-2"), "Debug never prints the key");
    }

    #[test]
    fn an_openai_answer_is_its_message() {
        let ok = |v: Value, schema| read_answer(ApiFormat::Openai, &v, schema);
        let msg = |c: Value| json!({"choices":[{"message":{"role":"assistant","content":c},"finish_reason":"stop"}]});
        assert_eq!(ok(msg(json!(" A day of fixes. ")), false), Ok(Answer { text: "A day of fixes.".into(), json: None }));
        assert_eq!(ok(msg(json!([{"type":"text","text":"Hi"}])), false).unwrap().text, "Hi");
        assert_eq!(ok(msg(json!("{\"w\":\"heron\"}")), true).unwrap().json, Some(json!({"w":"heron"})));
        assert_eq!(ok(msg(json!("```json\n{\"w\":1}\n```")), true).unwrap().json, Some(json!({"w":1})));
        assert_eq!(ok(msg(json!("Sure: {\"w\":2} there.")), true).unwrap().json, Some(json!({"w":2})));
        assert!(ok(msg(json!("no object")), true).is_err());
        assert!(ok(msg(Value::Null), false).unwrap_err().contains("empty"));
        let refused = json!({"choices":[{"message":{"content":null,"refusal":"Not that."}}]});
        assert!(ok(refused, false).unwrap_err().contains("Not that."));
    }

    #[test]
    fn an_anthropic_answer_is_its_text_or_its_tool_input() {
        let ok = |v: Value, schema| read_answer(ApiFormat::Anthropic, &v, schema);
        let text = json!({"content":[{"type":"text","text":"One "},{"type":"text","text":"line."}],"stop_reason":"end_turn"});
        assert_eq!(ok(text, false).unwrap().text, "One line.");
        let tool = json!({"content":[{"type":"tool_use","id":"t1","name":"answer","input":{"w":"heron"}}],"stop_reason":"tool_use"});
        let a = ok(tool, true).unwrap();
        assert_eq!((a.json, a.text), (Some(json!({"w":"heron"})), r#"{"w":"heron"}"#.to_string()));
        let worded = json!({"content":[{"type":"text","text":"{\"w\":3}"}]});
        assert_eq!(ok(worded, true).unwrap().json, Some(json!({"w":3})));
        assert!(ok(json!({"content":[]}), false).is_err());
    }

    #[test]
    fn a_failed_status_says_what_to_fix() {
        let openai = r#"{"error":{"message":"Incorrect API key provided","type":"invalid_request_error"}}"#;
        let e = status_error("api.example", 401, openai, "m", true);
        assert!(e.contains("refused the key (401)") && e.ends_with("Incorrect API key provided"), "{e}");
        assert!(status_error("api.example", 401, "", "m", false).contains("wants a key"));
        let anthropic = r#"{"type":"error","error":{"type":"not_found_error","message":"model: nope"}}"#;
        let e = status_error("api.anthropic.com", 404, anthropic, "nope", true);
        assert!(e.contains("404") && e.contains("\"nope\"") && e.ends_with("model: nope"), "{e}");
        assert!(status_error("h", 429, "", "m", true).contains("rate limiting"));
        assert!(status_error("h", 502, "<html>Bad gateway</html>", "m", true).starts_with("h answered 502"));
        assert!(schema_refused(400) && schema_refused(422) && !schema_refused(401) && !schema_refused(404));
        assert_eq!(scrub("bad key sk-secret-1 sent".into(), Some("sk-secret-1")), "bad key … sent");
    }

    #[test]
    fn an_api_ask_without_a_usable_entry_is_refused_before_any_request() {
        let run = |s: &str| tauri::async_runtime::block_on(ask(&spec(s), Tier::Quick, "Hi", None)).unwrap_err();
        assert!(run(r#"{"kind":"api","entryId":"e1","baseUrl":"https://x/v1","quick":"m"}"#).contains("format"));
        assert!(run(r#"{"kind":"api","format":"openai","entryId":"../x","baseUrl":"https://x/v1","quick":"m"}"#).contains("entry id"));
        assert!(run(r#"{"kind":"api","format":"openai","entryId":"e1","baseUrl":"x","quick":"m"}"#).contains("not an address"));
        assert!(run(r#"{"kind":"api","format":"openai","entryId":"e1","baseUrl":"https://x/v1"}"#).contains("no model"));
    }
}
