//! Episko's model over an HTTP API (docs/headless.md): `ask` on an OpenAI-style
//! `/chat/completions` or Anthropic's `/v1/messages`, and the `Conn` ./headless_tools' loop posts
//! through. The entry comes with the invoke; its key comes from ./api_keys by entry id and is never
//! logged, echoed or sent over plain http off the machine.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::headless::{Answer, ApiFormat, BackendSpec, Tier, STOPPED};
use crate::proxy::{api_route, ApiRoute};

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

/// `typed` asks for the schema the server's own way (`response_format`, or a forced tool call),
/// `stream` for the answer in pieces.
#[derive(Clone, Copy)]
struct How {
    typed: bool,
    stream: bool,
}

fn build(format: ApiFormat, url: &url::Url, model: &str, key: Option<&str>, prompt: &str, schema: Option<&Value>, how: How) -> Call {
    let How { typed, stream } = how;
    let text = match schema {
        Some(s) if !typed => with_instruction(prompt, s),
        _ => prompt.to_string(),
    };
    let messages = json!([{ "role": "user", "content": text }]);
    let typed = schema.filter(|_| typed);
    let mut call = match format {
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
    };
    if stream {
        call.body["stream"] = json!(true);
    }
    call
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

/// A reply without the reasoning some servers leave in it. A chat template may have eaten the
/// opening tag, and a reply that never closed it holds no answer. A tag in code or JSON is text.
pub(crate) fn unthought(text: &str) -> &str {
    let t = text.trim();
    match t.find("</think>") {
        Some(i) if t.starts_with("<think>") || !(t[..i].contains("<think>") || t[..i].ends_with('`') || t.starts_with(['{', '`'])) => t[i + "</think>".len()..].trim(),
        None if t.starts_with("<think>") => "",
        _ => t,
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
    let text = unthought(&text).to_string();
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

/// The request again without what a refusal may have been about. OpenAI answers 400 and names
/// `stream` when an organisation may not stream a model.
fn retry<T>(out: &Result<T, Sent>, how: How, schema: bool) -> Option<How> {
    match out {
        Err(Sent::Status(s, body)) if schema_refused(*s) => {
            if how.stream && body.to_ascii_lowercase().contains("stream") {
                return Some(How { stream: false, ..how });
            }
            (how.typed && schema).then_some(How { typed: false, ..how })
        }
        _ => None,
    }
}

/// One client per way out (docs/network.md): a proxy is for leaving the machine, never for a local server.
fn client(host: &str, local: bool) -> Result<reqwest::Client, String> {
    static CLIENTS: Mutex<Vec<(ApiRoute, reqwest::Client)>> = Mutex::new(vec![]);
    let route = if local { ApiRoute::Direct } else { api_route(host)? };
    let mut made = CLIENTS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, c)) = made.iter().find(|(r, _)| *r == route) {
        return Ok(c.clone());
    }
    let make = || {
        // `rustls-no-provider`: a client cannot be built before one is installed. Err = already is.
        let _ = rustls::crypto::ring::default_provider().install_default();
        let b = reqwest::Client::builder().connect_timeout(CONNECT).timeout(TOTAL)
            .redirect(reqwest::redirect::Policy::none()).user_agent("Episko");
        let b = match &route {
            ApiRoute::System => Ok(b),
            ApiRoute::Direct => Ok(b.no_proxy()),
            ApiRoute::Proxy(p) => reqwest::Proxy::all(p).map(|p| b.no_proxy().proxy(p)),
        };
        b.and_then(|b| b.build()).map_err(|e| format!("could not set up the HTTP client: {e}"))
    };
    let c = make()?;
    made.push((route, c.clone()));
    Ok(c)
}

pub(crate) enum Sent {
    Status(u16, String),
    Failed(String),
    Stopped,
    Late,
}

/// The response of a 2xx, its body still to read.
async fn reach(call: &Call, host: &str, local: bool) -> Result<reqwest::Response, Sent> {
    let mut req = client(host, local).map_err(Sent::Failed)?.post(&call.url).json(&call.body);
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
    if !(200..300).contains(&status) {
        return Err(Sent::Status(status, res.text().await.map_err(|e| broke_off(host, e))?));
    }
    Ok(res)
}

fn broke_off(host: &str, e: reqwest::Error) -> Sent {
    Sent::Failed(format!("{host}'s answer broke off: {}", e.without_url()))
}

fn parse(body: &str, host: &str) -> Result<Value, Sent> {
    serde_json::from_str(body).map_err(|_| Sent::Failed(format!("{host} answered with something that is not JSON: {}", clip(body))))
}

async fn send(call: &Call, host: &str, local: bool) -> Result<Value, Sent> {
    let res = reach(call, host, local).await?;
    parse(&res.text().await.map_err(|e| broke_off(host, e))?, host)
}

/// `send` for a streamed request: `live` sees the answer grow, and the result is the body the same
/// request would have had in one piece.
async fn send_live(call: &Call, host: &str, local: bool, format: ApiFormat, live: &(dyn Fn(&str) + Send + Sync)) -> Result<Value, Sent> {
    let mut res = reach(call, host, local).await?;
    let mut s = Pieces::new(format);
    while let Some(chunk) = res.chunk().await.map_err(|e| broke_off(host, e))? {
        if s.push(&chunk) {
            live(unthought(s.so_far()));
        }
    }
    s.whole(host)
}

/// A server-sent event stream put back together from either format's `data:` lines.
struct Pieces {
    format: ApiFormat,
    /// Bytes of a line still open: a chunk ends anywhere, inside a character too.
    open: Vec<u8>,
    /// What came before any `data:` line: a server that ignores `stream` answers in one JSON body.
    plain: Vec<u8>,
    streamed: bool,
    text: String,
    tool: String,
    refusal: String,
    error: Option<String>,
    done: bool,
}

impl Pieces {
    fn new(format: ApiFormat) -> Self {
        Pieces { format, open: vec![], plain: vec![], streamed: false, text: String::new(), tool: String::new(),
            refusal: String::new(), error: None, done: false }
    }

    fn so_far(&self) -> &str {
        if self.tool.is_empty() { &self.text } else { &self.tool }
    }

    /// Whether the answer grew.
    fn push(&mut self, chunk: &[u8]) -> bool {
        let before = self.text.len() + self.tool.len();
        if !self.streamed {
            self.plain.extend_from_slice(chunk);
        }
        self.open.extend_from_slice(chunk);
        while let Some(end) = self.open.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.open.drain(..=end).collect();
            self.line(&String::from_utf8_lossy(&line));
        }
        self.text.len() + self.tool.len() > before
    }

    fn line(&mut self, line: &str) {
        let Some(data) = line.trim().strip_prefix("data:").map(str::trim) else { return };
        self.streamed = true;
        if data == "[DONE]" {
            self.done = true;
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(data) else { return };
        if !v["error"].is_null() {
            self.error = Some(server_says(data));
            return;
        }
        let add = |to: &mut String, v: &Value| to.push_str(v.as_str().unwrap_or_default());
        match self.format {
            ApiFormat::Openai => {
                let c = &v["choices"][0];
                add(&mut self.text, &c["delta"]["content"]);
                add(&mut self.refusal, &c["delta"]["refusal"]);
                self.done |= c["finish_reason"].is_string();
            }
            ApiFormat::Anthropic => {
                add(&mut self.text, &v["delta"]["text"]);
                add(&mut self.tool, &v["delta"]["partial_json"]);
                self.done |= v["type"] == "message_stop";
            }
        }
    }

    /// The finished answer in its format's unstreamed shape, for `read_answer`.
    fn whole(mut self, host: &str) -> Result<Value, Sent> {
        let last = std::mem::take(&mut self.open);
        self.line(&String::from_utf8_lossy(&last));
        if !self.streamed {
            return parse(&String::from_utf8_lossy(&self.plain), host);
        }
        if let Some(e) = self.error {
            return Err(Sent::Failed(format!("{host} stopped answering: {e}")));
        }
        if !self.done {
            return Err(Sent::Failed(format!("{host}'s answer broke off before its end")));
        }
        Ok(match self.format {
            ApiFormat::Openai => json!({ "choices": [{ "message": { "content": self.text, "refusal": self.refusal } }] }),
            ApiFormat::Anthropic => {
                let input = serde_json::from_str::<Value>(&self.tool).unwrap_or(Value::Null);
                json!({ "content": [{ "type": "text", "text": self.text }, { "type": "tool_use", "name": TOOL, "input": input }] })
            }
        })
    }
}

/// A server's text can quote what it was sent; the key never leaves this function in it.
/// Also where `clip` cut a message inside the key: what is left of it ends at the ellipsis.
fn scrub(s: String, key: Option<&str>) -> String {
    let Some(k) = key.filter(|k| k.len() >= 4) else { return s };
    let s = s.replace(k, "…");
    let cut = (4..k.len()).rev().filter_map(|n| k.get(..n)).map(|p| format!("{p}…")).find(|p| s.contains(p.as_str()));
    match cut {
        Some(p) => s.replace(&p, "…"),
        None => s,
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
        let c = client(&self.host, self.local).ok()?;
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

pub(crate) async fn ask(spec: &BackendSpec, tier: Tier, prompt: &str, schema: Option<&str>, live: Option<&(dyn Fn(&str) + Send + Sync)>) -> Result<Answer, String> {
    let owned = spec.clone();
    let conn = tauri::async_runtime::spawn_blocking(move || Conn::open(&owned, tier)).await.map_err(|e| e.to_string())??;
    let schema = schema.map(serde_json::from_str::<Value>).transpose().map_err(|e| format!("the schema is not JSON: {e}"))?;
    let mut how = How { typed: true, stream: live.is_some() };
    let out = loop {
        let call = build(conn.format, &conn.url, &conn.model, conn.key.as_deref(), prompt, schema.as_ref(), how);
        let out = match live.filter(|_| how.stream) {
            Some(l) => send_live(&call, &conn.host, conn.local, conn.format, l).await,
            None => send(&call, &conn.host, conn.local).await,
        };
        let Some(next) = retry(&out, how, schema.is_some()) else { break out };
        how = next;
    };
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

    #[test]
    fn reasoning_left_in_the_reply_is_not_the_answer() {
        assert_eq!(unthought("<think>\nmaybe {\"w\":1}</think>\n\nFixed it."), "Fixed it.");
        assert_eq!(unthought("a template ate the tag</think>Fixed it."), "Fixed it.");
        assert_eq!(unthought("<think>never finished"), "");
        assert_eq!(unthought("It now cuts at `</think>`."), "It now cuts at `</think>`.");
        assert_eq!(unthought(r#"{"w":"cuts at </think>"}"#), r#"{"w":"cuts at </think>"}"#);
        assert_eq!(unthought("Renders `<think>…</think>` blocks."), "Renders `<think>…</think>` blocks.");
        let v = json!({"choices":[{"message":{"content":"<think>{\"w\":\"no\"} or {</think>{\"w\":\"yes\"}"}}]});
        assert_eq!(read_answer(ApiFormat::Openai, &v, true).unwrap().json, Some(json!({"w":"yes"})));
    }

    const ONCE: How = How { typed: true, stream: false };

    /// The stream in chunks of `n` bytes, so lines and characters break anywhere: the last text
    /// seen growing, and the body it adds up to.
    fn streamed(format: ApiFormat, body: &str, n: usize) -> (String, Result<Value, String>) {
        let (mut s, mut seen) = (Pieces::new(format), String::new());
        for c in body.as_bytes().chunks(n) {
            if s.push(c) { seen = s.so_far().to_string(); }
        }
        (seen, s.whole("h").map_err(|e| match e { Sent::Failed(e) => e, _ => "?".into() }))
    }

    #[test]
    fn an_openai_stream_adds_up_to_its_message() {
        let ev = |v: Value| format!("data: {v}\r\n\r\n");
        let piece = |c: &str| ev(json!({"choices":[{"delta":{"content":c},"finish_reason":null}]}));
        let cut = format!(": keep-alive\n\n{}{}{}", piece(""), piece(r#"{"w":"grün"#), piece(r#"er"}"#));
        let full = format!("{cut}{}{}data: [DONE]\n\n", ev(json!({"choices":[{"delta":{},"finish_reason":"stop"}]})), ev(json!({"choices":[],"usage":{"total_tokens":9}})));
        for n in [1, 7, 4096] {
            let (seen, v) = streamed(ApiFormat::Openai, &full, n);
            assert_eq!(seen, r#"{"w":"grüner"}"#, "chunks of {n}");
            assert_eq!(read_answer(ApiFormat::Openai, &v.unwrap(), true).unwrap().json, Some(json!({"w":"grüner"})));
        }
        assert!(streamed(ApiFormat::Openai, &cut, 64).1.unwrap_err().contains("broke off"), "half an answer is none");
        let failed = format!("{cut}{}", ev(json!({"error":{"message":"overloaded"}})));
        assert!(streamed(ApiFormat::Openai, &failed, 64).1.unwrap_err().contains("overloaded"));
        let no = ev(json!({"choices":[{"delta":{"refusal":"Not that."},"finish_reason":"stop"}]}));
        assert!(read_answer(ApiFormat::Openai, &streamed(ApiFormat::Openai, no.trim_end(), 64).1.unwrap(), true).unwrap_err().contains("Not that."));
        let (seen, v) = streamed(ApiFormat::Openai, r#"{"choices":[{"message":{"content":"Hi"}}]}"#, 5);
        assert_eq!((seen.as_str(), read_answer(ApiFormat::Openai, &v.unwrap(), false).unwrap().text.as_str()), ("", "Hi"), "a server that ignores stream");
    }

    #[test]
    fn an_anthropic_stream_adds_up_to_its_tool_call() {
        let ev = |v: Value| format!("event: {}\ndata: {v}\n\n", v["type"].as_str().unwrap());
        let mut body = ev(json!({"type":"message_start","message":{"content":[]}}));
        body += &ev(json!({"type":"content_block_start","index":0,"content_block":{"type":"tool_use","name":"answer","input":{}}}));
        for p in ["", r#"{"w":"her"#, r#"on"}"#] {
            body += &ev(json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":p}}));
        }
        body += &ev(json!({"type":"message_delta","delta":{"stop_reason":"tool_use"}}));
        let end = ev(json!({"type":"message_stop"}));
        let (seen, v) = streamed(ApiFormat::Anthropic, &format!("{body}{end}"), 11);
        assert_eq!(seen, r#"{"w":"heron"}"#);
        assert_eq!(read_answer(ApiFormat::Anthropic, &v.unwrap(), true).unwrap().json, Some(json!({"w":"heron"})));
        assert!(streamed(ApiFormat::Anthropic, &body, 11).1.is_err());
        let prose = ev(json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}})) + &end;
        assert_eq!(read_answer(ApiFormat::Anthropic, &streamed(ApiFormat::Anthropic, &prose, 9).1.unwrap(), false).unwrap().text, "Hi");
        let broken = ev(json!({"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}));
        assert!(streamed(ApiFormat::Anthropic, &format!("{body}{broken}"), 11).1.unwrap_err().contains("Overloaded"));
    }

    #[test]
    fn a_refused_request_goes_again_without_what_was_refused() {
        let no = |s: u16, b: &str| Err::<(), _>(Sent::Status(s, b.into()));
        let how = |typed, stream| How { typed, stream };
        let next = |o: &Result<(), Sent>, h, schema| retry(o, h, schema).map(|h| (h.typed, h.stream));
        let unverified = no(400, "Your organization must be verified to stream this model.");
        assert_eq!(next(&unverified, how(true, true), true), Some((true, false)));
        assert_eq!(next(&no(400, "response_format is not supported"), how(true, true), true), Some((false, true)));
        assert_eq!(next(&unverified, how(true, false), true), Some((false, false)));
        assert_eq!(next(&unverified, how(false, false), true), None, "each part goes once, so it ends");
        assert_eq!(next(&no(400, "bad model"), how(true, true), false), None, "with no schema there is nothing to ask in words");
        assert_eq!(next(&no(401, "stream"), how(true, true), true), None);
        assert_eq!(next(&Ok(()), how(true, true), true), None);
    }

    /// A real socket: the pieces reach `live` before the answer ends.
    #[test]
    fn a_streamed_ask_shows_its_pieces_over_http() {
        use std::io::{Read as _, Write as _};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", server.local_addr().unwrap());
        let (go, wait) = std::sync::mpsc::channel::<()>();
        let peer = std::thread::spawn(move || {
            let (mut s, _) = server.accept().unwrap();
            let (mut got, mut buf) = (String::new(), [0u8; 4096]);
            while !got.contains("\"stream\":true") {
                let n = s.read(&mut buf).unwrap();
                assert!(n > 0, "the request never asked for a stream: {got}");
                got.push_str(&String::from_utf8_lossy(&buf[..n]));
            }
            let piece = |c: &str, end: Value| format!("data: {}\n\n", json!({"choices":[{"delta":{"content":c},"finish_reason":end}]}));
            write!(s, "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{}", piece("Hel", Value::Null)).unwrap();
            s.flush().unwrap();
            wait.recv_timeout(Duration::from_secs(20)).expect("the first piece was not shown before the rest was sent");
            write!(s, "{}", piece("lo", json!("stop"))).unwrap();
        });
        let api = spec(&format!(r#"{{"kind":"api","entryId":"stream-test","format":"openai","baseUrl":"{base}","quick":"m"}}"#));
        let seen = std::sync::Mutex::new(vec![]);
        let live = |t: &str| { seen.lock().unwrap().push(t.to_string()); let _ = go.send(()); };
        let a = tauri::async_runtime::block_on(ask(&api, Tier::Quick, "Hi", None, Some(&live))).unwrap();
        peer.join().unwrap();
        assert_eq!((a.text.as_str(), seen.into_inner().unwrap()), ("Hello", vec!["Hel".to_string(), "Hello".into()]));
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
        let typed = build(ApiFormat::Openai, &u, "m1", Some("sk-1"), "Hi", Some(&schema), ONCE);
        assert_eq!(typed.url, "https://api.example/v1/chat/completions");
        assert_eq!(typed.headers, [("authorization", "Bearer sk-1".to_string())]);
        assert_eq!(typed.body, json!({
            "model": "m1", "messages": [{"role":"user","content":"Hi"}],
            "response_format": {"type":"json_schema","json_schema":{"name":"answer","schema":schema}},
        }));
        let words = build(ApiFormat::Openai, &u, "m1", None, "Hi", Some(&schema), How { typed: false, stream: true });
        assert_eq!(words.body["stream"], true);
        assert!(words.headers.is_empty(), "no key, no header");
        assert!(words.body.get("response_format").is_none());
        let content = words.body["messages"][0]["content"].as_str().unwrap();
        assert!(content.starts_with("Hi\n\n") && content.ends_with(&schema.to_string()), "{content}");
        let prose = build(ApiFormat::Openai, &u, "m1", None, "Hi", None, ONCE);
        assert_eq!(prose.body, json!({"model":"m1","messages":[{"role":"user","content":"Hi"}]}));
    }

    #[test]
    fn an_anthropic_request_forces_its_tool_for_a_schema() {
        let u = endpoint(ApiFormat::Anthropic, "https://api.anthropic.com", true).unwrap();
        let schema = json!({"type":"object"});
        let c = build(ApiFormat::Anthropic, &u, "m2", Some("k-2"), "Hi", Some(&schema), ONCE);
        assert_eq!(c.url, "https://api.anthropic.com/v1/messages");
        assert_eq!(c.headers, [("anthropic-version", "2023-06-01".to_string()), ("x-api-key", "k-2".to_string())]);
        assert_eq!(c.body["max_tokens"], MAX_TOKENS);
        assert_eq!(c.body["tools"][0]["input_schema"], schema);
        assert_eq!(c.body["tool_choice"], json!({"type":"tool","name":"answer"}));
        let prose = build(ApiFormat::Anthropic, &u, "m2", None, "Hi", None, ONCE);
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
        let long = format!("{} sk-secret-0123456789", "x".repeat(185));
        let cut = scrub(clip(&format!("{long} and more")), Some("sk-secret-0123456789"));
        assert!(!cut.contains("sk-s"), "a key clipped in half is still a key: {cut}");
    }

    #[test]
    fn an_api_ask_without_a_usable_entry_is_refused_before_any_request() {
        let run = |s: &str| tauri::async_runtime::block_on(ask(&spec(s), Tier::Quick, "Hi", None, None)).unwrap_err();
        assert!(run(r#"{"kind":"api","entryId":"e1","baseUrl":"https://x/v1","quick":"m"}"#).contains("format"));
        assert!(run(r#"{"kind":"api","format":"openai","entryId":"../x","baseUrl":"https://x/v1","quick":"m"}"#).contains("entry id"));
        assert!(run(r#"{"kind":"api","format":"openai","entryId":"e1","baseUrl":"x","quick":"m"}"#).contains("not an address"));
        assert!(run(r#"{"kind":"api","format":"openai","entryId":"e1","baseUrl":"https://x/v1"}"#).contains("no model"));
    }
}
