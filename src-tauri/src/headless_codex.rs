//! Codex's headless adapter (docs/headless.md § Codex): one `codex app-server` per job, JSON-RPC
//! over its pipes, so a prompt and a schema never reach argv or `cmd.exe`. A fresh thread is
//! ephemeral; a fork, or a thread Codex kept anyway, is archived on every way out.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::headless::{Answer, Watch, STOPPED};

/// Where a job's thread comes from: a new ephemeral one, or a fork of a session's thread id.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Origin<'a> {
    Fresh,
    Fork(&'a str),
}

pub(crate) struct Job<'a> {
    pub(crate) cwd: &'a Path,
    pub(crate) origin: Origin<'a>,
    /// None is Codex's own configured default.
    pub(crate) model: Option<&'a str>,
    pub(crate) prompt: &'a str,
    pub(crate) schema: Option<&'a str>,
    pub(crate) timeout: Duration,
    /// Keeps the shell (read-only) for `read_agent`; every other job gets no tool at all.
    pub(crate) shell: bool,
    /// Told the answer so far as Codex writes it (`headless::Live`).
    pub(crate) live: Option<&'a (dyn Fn(&str) + Send + Sync)>,
}

const ARCHIVE_GRACE: Duration = Duration::from_secs(10);
const POLL: Duration = Duration::from_millis(120);
const ERR_MAX: u64 = 64 * 1024;

#[derive(Debug)]
enum Fail {
    Stopped,
    TimedOut,
    /// The server ended, with what it said on stderr.
    Closed(String),
    Rpc { method: String, code: Option<i64>, message: String },
    Turn(String),
    Other(String),
}

/// Ask Codex, on the binary Codex panes use. A Codex too old for any of it says so by name.
pub(crate) fn run(job: &Job, stop: Option<&AtomicBool>, watch: Watch) -> Result<Answer, String> {
    let bin = crate::pty::resolve_cli("codex").ok_or("Codex is not installed on this machine")?;
    let make = || command(&bin, job.cwd);
    run_on(&make, job, stop, watch).map_err(|f| explain(f, job.timeout, || version(&bin)))
}

/// The npm shim goes through `cmd /D /C` like a pane's App Server (./agent). No transport flag:
/// stdio is every version's default, and 0.92 refuses `--stdio`.
fn command(bin: &str, cwd: &Path) -> Command {
    let mut cmd = crate::agent::process_command(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.env("PATH", crate::platform::augmented_path()).current_dir(cwd).arg("app-server");
    cmd
}

pub(crate) fn version(bin: &str) -> Option<String> {
    let mut cmd = crate::agent::process_command(bin);
    cmd.env("PATH", crate::platform::augmented_path()).arg("--version").stdin(Stdio::null());
    let out = crate::agent::output_within(cmd, "codex --version", Duration::from_secs(5)).ok()?;
    parse_version(&String::from_utf8_lossy(&out.stdout))
}

/// `codex-cli 0.92.0` → `0.92.0`.
fn parse_version(s: &str) -> Option<String> {
    s.split_whitespace().last().filter(|v| v.starts_with(|c: char| c.is_ascii_digit())).map(String::from)
}

pub(crate) fn too_old(version: Option<&str>) -> String {
    match version {
        Some(v) => format!("Codex {v} is too old for this; update it"),
        None => "This Codex is too old for this; update it".into(),
    }
}

/// A flag the CLI does not know, as clap words it, old and new.
pub(crate) fn refused_flag(stderr: &str) -> bool {
    let e = stderr.to_ascii_lowercase();
    ["unexpected argument", "unrecognized", "unknown option", "wasn't expected"].iter().any(|w| e.contains(w))
}

/// A method the server does not know: -32601, or serde's word for an unknown request tag.
pub(crate) fn unknown_method(code: Option<i64>, message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    code == Some(-32601) || ["method not found", "unknown variant", "unknown method"].iter().any(|w| m.contains(w))
}

fn clip(s: &str, n: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= n { s.to_string() } else { format!("{}…", s.chars().take(n).collect::<String>()) }
}

fn explain(f: Fail, timeout: Duration, version: impl FnOnce() -> Option<String>) -> String {
    match f {
        Fail::Stopped => STOPPED.into(),
        Fail::TimedOut => format!("Codex gave no answer within {}s", timeout.as_secs()),
        Fail::Closed(err) if refused_flag(&err) => too_old(version().as_deref()),
        Fail::Closed(err) if err.trim().is_empty() => "Codex's App Server ended without an answer".into(),
        Fail::Closed(err) => format!("Codex's App Server ended: {}", clip(&err, 300)),
        Fail::Rpc { code, message, .. } if unknown_method(code, &message) => too_old(version().as_deref()),
        Fail::Rpc { method, message, .. } => format!("Codex refused {method}: {}", clip(&message, 300)),
        Fail::Turn(m) => format!("Codex reported an error: {}", clip(&m, 300)),
        Fail::Other(m) => m,
    }
}

fn run_on(make: &dyn Fn() -> Command, job: &Job, stop: Option<&AtomicBool>, watch: Watch) -> Result<Answer, Fail> {
    let mut peer = Peer::spawn(make())?;
    let until = Instant::now() + job.timeout;
    let mut kept = None;
    let said = converse(&mut peer, job, until, stop, watch, &mut kept);
    if let Some(id) = &kept {
        archive(&mut peer, make, id);
    }
    peer.end();
    answer(said?, job.schema.is_some()).map_err(Fail::Other)
}

fn handshake(p: &mut Peer, until: Instant, stop: Option<&AtomicBool>) -> Result<(), Fail> {
    let info = json!({ "clientInfo": { "name": "episko", "title": "Episko", "version": env!("CARGO_PKG_VERSION") } });
    p.request("initialize", info, until, stop)?;
    p.send(&json!({ "method": "initialized", "params": {} }))
}

/// Turned off for every job; Codex ignores a feature key it does not know, so 0.92's names and
/// later ones sit side by side.
const OFF: &[&str] = &[
    "features.apps", "features.connectors", "features.plugins", "features.hooks", "features.memories",
    "features.collab", "features.multi_agent", "features.multi_agent_v2", "features.image_generation",
    "features.view_image", "features.web_search_request", "features.web_search_cached",
    "features.standalone_web_search", "features.request_permissions_tool", "features.tool_suggest",
    "features.code_mode", "features.goals", "tools.view_image", "tools.web_search",
    "tools.experimental_request_user_input.enabled",
];
const SHELL: &[&str] = &["features.shell_tool", "features.unified_exec", "features.shell_snapshot"];

/// Thread config that leaves a job no web search, no MCP server of the user's, and no shell unless
/// it reads a project. A dotted key keeps a server's own settings, which a whole table would replace.
fn lockdown(servers: &Value, shell: bool) -> Value {
    let keys = OFF.iter().chain(if shell { &[][..] } else { SHELL });
    let mut c: serde_json::Map<String, Value> = keys.map(|k| (k.to_string(), json!(false))).collect();
    c.insert("web_search".into(), json!("disabled"));
    // Codex starts no server named outside [A-Za-z0-9_-], so the dotted path always fits.
    let named = |n: &&String| !n.is_empty() && n.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-');
    for name in servers.as_object().into_iter().flat_map(|m| m.keys()).filter(named) {
        c.insert(format!("mcp_servers.{name}.enabled"), json!(false));
    }
    Value::Object(c)
}

/// Read-only and never asking: the job can look, and whatever would need a yes is simply not done.
fn thread_params(job: &Job, servers: &Value) -> Value {
    let mut v = json!({ "cwd": job.cwd.to_string_lossy(), "sandbox": "read-only", "approvalPolicy": "never", "ephemeral": true,
        "config": lockdown(servers, job.shell) });
    if let Some(m) = job.model { v["model"] = json!(m); }
    if let Origin::Fork(id) = job.origin {
        v["threadId"] = json!(id);
        v["excludeTurns"] = json!(true);
    }
    v
}

/// A thread on disk: a fork, or a fresh one from a Codex that dropped `ephemeral`.
fn on_disk(origin: Origin, thread: &Value) -> bool {
    matches!(origin, Origin::Fork(_)) || thread["ephemeral"] == false || thread["path"].as_str().is_some_and(|p| !p.is_empty())
}

/// `kept` is the thread to archive afterwards, set as soon as there is one.
fn converse(p: &mut Peer, job: &Job, until: Instant, stop: Option<&AtomicBool>, watch: Watch, kept: &mut Option<String>) -> Result<String, Fail> {
    handshake(p, until, stop)?;
    // The effective config as seen from the job's folder, a project's .codex/config.toml included.
    let config = p.request("config/read", json!({ "cwd": job.cwd.to_string_lossy() }), until, stop)?;
    let method = match job.origin { Origin::Fresh => "thread/start", Origin::Fork(_) => "thread/fork" };
    let started = p.request(method, thread_params(job, &config["config"]["mcp_servers"]), until, stop)?;
    let id = started.pointer("/thread/id").and_then(Value::as_str).ok_or_else(|| Fail::Other("Codex started no thread".into()))?.to_string();
    if on_disk(job.origin, &started["thread"]) {
        *kept = Some(id.clone());
    }
    let mut turn = json!({ "threadId": id, "input": [{ "type": "text", "text": job.prompt }] });
    if let Some(s) = job.schema {
        turn["outputSchema"] = serde_json::from_str(s).map_err(|e| Fail::Other(format!("not a schema: {e}")))?;
    }
    p.request("turn/start", turn, until, stop)?;
    let (mut said, mut error) = (None, None);
    let (mut item, mut typing) = (Value::Null, String::new());
    loop {
        let v = p.notification(until, stop)?;
        let params = &v["params"];
        if params["threadId"].as_str().is_some_and(|t| t != id) { continue; }
        match v["method"].as_str().unwrap_or_default() {
            "item/started" => if let Some(w) = watch { steps(&params["item"]).iter().for_each(|(t, i)| w(t, i)); },
            "item/agentMessage/delta" => if let (Some(l), Some(d)) = (job.live, params["delta"].as_str()) {
                if item != params["itemId"] { item = params["itemId"].clone(); typing.clear(); } // each message is its own text
                typing.push_str(d);
                l(&typing);
            },
            "item/completed" if params["item"]["type"] == "agentMessage" => said = params["item"]["text"].as_str().map(String::from),
            "error" if params["willRetry"] != true => error = params.pointer("/error/message").and_then(Value::as_str).map(String::from),
            "turn/completed" => {
                let status = params["turn"]["status"].as_str().unwrap_or("unknown");
                if status == "completed" {
                    return said.ok_or_else(|| Fail::Other("Codex finished without an answer".into()));
                }
                let why = params.pointer("/turn/error/message").and_then(Value::as_str).map(String::from);
                return Err(Fail::Turn(why.or(error).unwrap_or_else(|| format!("the turn ended {status}"))));
            }
            _ => {}
        }
    }
}

/// A thread on disk wrote a rollout; archived, History never lists it.
fn archive(p: &mut Peer, make: &dyn Fn() -> Command, id: &str) {
    let until = Instant::now() + ARCHIVE_GRACE;
    let params = json!({ "threadId": id });
    let r = match p.request("thread/archive", params.clone(), until, None) {
        // The server died with the fork in it: a fresh one archives it.
        Err(Fail::Closed(_)) => Peer::spawn(make()).and_then(|mut q| {
            let r = handshake(&mut q, until, None).and_then(|_| q.request("thread/archive", params, until, None));
            q.end();
            r
        }),
        r => r,
    };
    if let Err(e) = r {
        log::info!("headless Codex fork {id} not archived: {e:?}");
    }
}

fn answer(text: String, schema: bool) -> Result<Answer, String> {
    let text = text.trim().to_string();
    if !schema {
        return if text.is_empty() { Err("the answer was empty".into()) } else { Ok(Answer { text, json: None }) };
    }
    let json = serde_json::from_str::<Value>(&text).ok().filter(Value::is_object).ok_or("the answer filled no schema")?;
    Ok(Answer { text, json: Some(json) })
}

/// A command's parsed reads as the Claude-shaped steps ./proposing draws; anything else is no step.
fn steps(item: &Value) -> Vec<(String, Value)> {
    if item["type"] != "commandExecution" { return vec![]; }
    item["commandActions"].as_array().into_iter().flatten().filter_map(|a| match a["type"].as_str()? {
        "read" => Some(("Read".to_string(), json!({ "file_path": a["path"] }))),
        "search" => Some(("Grep".to_string(), json!({ "pattern": a["query"], "path": a["path"] }))),
        "listFiles" => Some(("Glob".to_string(), json!({ "pattern": "*", "path": a["path"] }))),
        _ => None,
    }).collect()
}

/// What Episko answers a request the server makes of it: never a yes.
fn refusal(request: &Value) -> Value {
    let id = request["id"].clone();
    match request["method"].as_str().unwrap_or_default() {
        "item/permissions/requestApproval" => json!({ "id": id, "result": { "permissions": {}, "scope": "turn" } }),
        "item/tool/requestUserInput" => json!({ "id": id, "result": { "answers": {} } }),
        "execCommandApproval" | "applyPatchApproval" => json!({ "id": id, "result": { "decision": "denied" } }),
        m if m.ends_with("requestApproval") => json!({ "id": id, "result": { "decision": "decline" } }),
        _ => json!({ "id": id, "error": { "code": -32601, "message": "Episko's headless client takes no such request" } }),
    }
}

/// One App Server: lines in on a thread so a deadline and a stop hold while a line is awaited.
struct Peer {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<String>,
    errs: Receiver<String>,
    stderr: Option<String>,
    next: u64,
    queue: VecDeque<Value>,
}

impl Peer {
    fn spawn(mut cmd: Command) -> Result<Self, Fail> {
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut cmd, 0); // so `kill_tree` reaches the shim's child
        let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
            .map_err(|e| Fail::Other(format!("could not start codex: {e}")))?;
        let (out, err) = (child.stdout.take(), child.stderr.take());
        let (tx, lines) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in out.into_iter().flat_map(|o| BufReader::new(o).lines().map_while(Result::ok)) {
                if tx.send(line).is_err() { return; }
            }
        });
        let (etx, errs) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut s = String::new();
            if let Some(e) = err { let _ = e.take(ERR_MAX).read_to_string(&mut s); }
            let _ = etx.send(s);
        });
        Ok(Peer { stdin: child.stdin.take(), child, lines, errs, stderr: None, next: 0, queue: VecDeque::new() })
    }

    fn closed(&mut self) -> Fail {
        if self.stderr.is_none() {
            self.stderr = Some(self.errs.recv_timeout(Duration::from_secs(2)).unwrap_or_default());
        }
        Fail::Closed(self.stderr.clone().unwrap_or_default())
    }

    fn send(&mut self, v: &Value) -> Result<(), Fail> {
        let ok = self.stdin.as_mut().is_some_and(|s| writeln!(s, "{v}").and_then(|_| s.flush()).is_ok());
        if ok { Ok(()) } else { Err(self.closed()) }
    }

    /// The next message, a request of the server's answered on the way.
    fn read(&mut self, until: Instant, stop: Option<&AtomicBool>) -> Result<Value, Fail> {
        loop {
            if stop.is_some_and(|s| s.load(Ordering::SeqCst)) { return Err(Fail::Stopped); }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() { return Err(Fail::TimedOut); }
            match self.lines.recv_timeout(left.min(POLL)) {
                Ok(line) => {
                    let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                    if v.get("method").is_some() && v.get("id").is_some() {
                        self.send(&refusal(&v))?;
                        continue;
                    }
                    return Ok(v);
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return Err(self.closed()),
            }
        }
    }

    fn request(&mut self, method: &str, params: Value, until: Instant, stop: Option<&AtomicBool>) -> Result<Value, Fail> {
        let id = self.next;
        self.next += 1;
        self.send(&json!({ "method": method, "id": id, "params": params }))?;
        loop {
            let v = self.read(until, stop)?;
            if v.get("id") != Some(&json!(id)) {
                if v.get("method").is_some() { self.queue.push_back(v); }
                continue;
            }
            if let Some(e) = v.get("error") {
                let message = e["message"].as_str().unwrap_or_default().to_string();
                return Err(Fail::Rpc { method: method.into(), code: e["code"].as_i64(), message });
            }
            return Ok(v.get("result").cloned().unwrap_or(Value::Null));
        }
    }

    fn notification(&mut self, until: Instant, stop: Option<&AtomicBool>) -> Result<Value, Fail> {
        if let Some(v) = self.queue.pop_front() { return Ok(v); }
        loop {
            let v = self.read(until, stop)?;
            if v.get("method").is_some() { return Ok(v); }
        }
    }

    fn end(mut self) {
        drop(self.stdin.take());
        crate::agent::kill_tree(&mut self.child);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const PEER: &str = "headless_codex::tests::fake_codex_peer";
    const SCHEMA: &str = r#"{"type":"object","additionalProperties":false,"required":["word"],"properties":{"word":{"type":"string"}}}"#;

    /// This test binary, run as the scripted App Server below: the same spawn, pipes and kill as Codex.
    fn fake(scenario: &str, log: &Path) -> impl Fn() -> Command {
        let (scenario, log) = (scenario.to_string(), log.to_path_buf());
        move || {
            let mut c = Command::new(std::env::current_exe().unwrap());
            c.args([PEER, "--exact", "--ignored", "--nocapture", "--test-threads=1", "-q"])
                .env("EPISKO_FAKE_CODEX", &scenario)
                .env("EPISKO_FAKE_CODEX_LOG", &log);
            c
        }
    }

    fn job<'a>(cwd: &'a Path, origin: Origin<'a>, schema: Option<&'a str>, timeout: Duration) -> Job<'a> {
        Job { cwd, origin, model: None, prompt: "Which word? ".repeat(50).leak(), schema, timeout, shell: false, live: None }
    }

    /// Runs one scenario; the answer as `run` reports it, and every line the fake was sent.
    fn go(scenario: &str, j: &Job, stop: Option<&AtomicBool>, watch: Watch) -> (Result<Answer, String>, Vec<Value>) {
        let dir = crate::testutil::scratch_dir();
        let log = dir.join("peer.jsonl");
        let make = fake(scenario, &log);
        let out = run_on(&make, j, stop, watch).map_err(|f| explain(f, j.timeout, || Some("0.80.0".into())));
        let sent = std::fs::read_to_string(&log).unwrap_or_default().lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
        (out, sent)
    }

    fn sent<'a>(log: &'a [Value], method: &str) -> Vec<&'a Value> {
        log.iter().filter(|v| v["method"] == method).collect()
    }

    #[test]
    #[ignore = "the scripted Codex App Server the other tests start; it does nothing run by hand"]
    fn fake_codex_peer() {
        let Ok(scenario) = std::env::var("EPISKO_FAKE_CODEX") else { return };
        let log = PathBuf::from(std::env::var("EPISKO_FAKE_CODEX_LOG").unwrap());
        let note = |v: &Value| {
            let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&log).unwrap();
            writeln!(f, "{v}").unwrap();
        };
        note(&json!({ "argv": std::env::args().collect::<Vec<_>>() }));
        let out = |v: Value| println!("{v}");
        let mut lines = std::io::stdin().lines().map_while(Result::ok);
        while let Some(line) = lines.next() {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            note(&v);
            let (id, tid) = (v["id"].clone(), v["params"]["threadId"].clone());
            match v["method"].as_str().unwrap_or_default() {
                "initialize" => out(json!({ "id": id, "result": { "userAgent": "fake" } })),
                "config/read" if scenario == "old" => out(json!({ "id": id, "error": { "code": -32601, "message": "method not found" } })),
                "config/read" => out(json!({ "id": id, "result": { "origins": {}, "config": { "mcp_servers": {
                    "docs": { "command": "docs-mcp" }, "a.b": { "command": "never-started" } } } } })),
                "thread/start" if scenario == "kept" => out(json!({ "id": id, "result": { "thread": { "id": "t-1",
                    "path": "/home/.codex/sessions/2026/12/18/rollout-t-1.jsonl" } } })),
                "thread/start" => out(json!({ "id": id, "result": { "thread": { "id": "t-1", "path": null } } })),
                "thread/fork" if scenario == "nofork" => out(json!({ "id": id, "error": { "code": -32600,
                    "message": "Invalid request: unknown variant `thread/fork`, expected one of `initialize`" } })),
                "thread/fork" => out(json!({ "id": id, "result": { "thread": { "id": "f-1" } } })),
                "thread/archive" => out(json!({ "id": id, "result": {} })),
                "turn/start" => {
                    out(json!({ "method": "turn/started", "params": { "threadId": tid, "turn": { "id": "u-1" } } }));
                    out(json!({ "id": id, "result": { "turn": { "id": "u-1", "status": "inProgress", "items": [] } } }));
                    match scenario.as_str() {
                        "hang" => {}
                        "fail" => {
                            out(json!({ "method": "error", "params": { "threadId": tid, "willRetry": false, "error": { "message": "stream lost" } } }));
                            out(json!({ "method": "turn/completed", "params": { "threadId": tid,
                                "turn": { "id": "u-1", "status": "failed", "error": { "message": "quota exceeded" } } } }));
                        }
                        _ => {
                            out(json!({ "method": "item/started", "params": { "threadId": tid, "item": { "type": "commandExecution",
                                "commandActions": [{ "type": "read", "path": "/p/justfile", "name": "justfile", "command": "cat justfile" }] } } }));
                            out(json!({ "id": "ask-1", "method": "item/commandExecution/requestApproval", "params": { "threadId": tid, "itemId": "c1" } }));
                            for l in lines.by_ref() {
                                let a: Value = serde_json::from_str(&l).unwrap_or_default();
                                note(&a);
                                if a["id"] == "ask-1" { break; }
                            }
                            out(json!({ "method": "item/completed", "params": { "threadId": "other", "item": { "type": "agentMessage", "text": "not mine" } } }));
                            let text = if v["params"]["outputSchema"].is_object() { r#"{"word":"heron"}"# } else { "Hello there." };
                            for (thread, item, d) in [(json!("other"), "m9", "not mine"), (tid.clone(), "m1", "Reading."), (tid.clone(), "m2", &text[..4]), (tid.clone(), "m2", &text[4..])] {
                                out(json!({ "method": "item/agentMessage/delta", "params": { "threadId": thread, "turnId": "u-1", "itemId": item, "delta": d } }));
                            }
                            out(json!({ "method": "item/completed", "params": { "threadId": tid, "item": { "type": "agentMessage", "text": text } } }));
                            out(json!({ "method": "turn/completed", "params": { "threadId": tid, "turn": { "id": "u-1", "status": "completed", "items": [] } } }));
                        }
                    }
                }
                _ => {}
            }
        }
    }

    #[test]
    fn an_ask_with_a_schema_fills_it_reads_only_and_says_no_to_every_request() {
        let dir = crate::testutil::scratch_dir();
        let mut j = job(&dir, Origin::Fresh, Some(SCHEMA), Duration::from_secs(60));
        j.model = Some("gpt-5.3-codex");
        let seen = std::sync::Mutex::new(vec![]);
        let w = |t: &str, i: &Value| seen.lock().unwrap().push((t.to_string(), i.clone()));
        let (out, log) = go("ask", &j, None, Some(&w));
        assert_eq!(out.unwrap().json, Some(json!({ "word": "heron" })));
        let start = &sent(&log, "thread/start")[0]["params"];
        assert_eq!((&start["ephemeral"], &start["sandbox"], &start["approvalPolicy"]), (&json!(true), &json!("read-only"), &json!("never")));
        assert_eq!((&start["model"], &start["cwd"]), (&json!("gpt-5.3-codex"), &json!(dir.to_string_lossy())));
        let turn = &sent(&log, "turn/start")[0]["params"];
        assert_eq!(turn["input"][0]["text"], j.prompt, "the prompt goes over JSON-RPC");
        assert_eq!(turn["outputSchema"], serde_json::from_str::<Value>(SCHEMA).unwrap());
        let argv = log[0]["argv"].to_string();
        assert!(!argv.contains("Which word"), "and never in argv: {argv}");
        assert!(log.iter().any(|v| v == &json!({ "id": "ask-1", "result": { "decision": "decline" } })), "{log:?}");
        assert_eq!(*seen.lock().unwrap(), [("Read".to_string(), json!({ "file_path": "/p/justfile" }))]);
        assert!(sent(&log, "thread/archive").is_empty(), "a fresh thread is ephemeral, nothing to archive");
        assert_eq!(sent(&log, "config/read")[0]["params"]["cwd"], json!(dir.to_string_lossy()));
        let c = &start["config"];
        assert_eq!((&c["features.shell_tool"], &c["features.unified_exec"], &c["web_search"]), (&json!(false), &json!(false), &json!("disabled")));
        assert_eq!(c["mcp_servers.docs.enabled"], false, "every MCP server of the user's is off: {c}");
        assert!(c.get("mcp_servers.a.b.enabled").is_none() && c.get("mcp_servers").is_none(), "{c}");
    }

    #[test]
    fn a_read_keeps_the_shell_and_nothing_else() {
        let dir = crate::testutil::scratch_dir();
        let mut j = job(&dir, Origin::Fresh, None, Duration::from_secs(60));
        j.shell = true;
        let (out, log) = go("ask", &j, None, None);
        assert_eq!(out.unwrap().text, "Hello there.");
        let c = &sent(&log, "thread/start")[0]["params"]["config"];
        assert!(c.get("features.shell_tool").is_none() && c.get("features.unified_exec").is_none(), "{c}");
        assert_eq!((&c["web_search"], &c["mcp_servers.docs.enabled"]), (&json!("disabled"), &json!(false)));
    }

    #[test]
    fn a_fresh_thread_codex_kept_on_disk_is_archived() {
        let dir = crate::testutil::scratch_dir();
        let (out, log) = go("kept", &job(&dir, Origin::Fresh, None, Duration::from_secs(60)), None, None);
        assert_eq!(out.unwrap().text, "Hello there.");
        assert_eq!(sent(&log, "thread/archive")[0]["params"], json!({ "threadId": "t-1" }));
        assert!(on_disk(Origin::Fresh, &json!({ "id": "t", "ephemeral": false })));
        assert!(!on_disk(Origin::Fresh, &json!({ "id": "t", "path": "" })));
    }

    #[test]
    fn the_app_server_talks_stdio_by_default_with_no_flag() {
        let cmd = command("codex.exe", Path::new("."));
        let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(args.last().map(String::as_str), Some("app-server"), "{args:?}");
        assert!(!args.iter().any(|a| a.starts_with("--")), "a transport flag an old Codex refuses: {args:?}");
    }

    #[test]
    fn a_plain_ask_is_its_prose_on_codexs_own_model() {
        let dir = crate::testutil::scratch_dir();
        let typed = std::sync::Mutex::new(vec![]);
        let live = |t: &str| typed.lock().unwrap().push(t.to_string());
        let mut j = job(&dir, Origin::Fresh, None, Duration::from_secs(60));
        j.live = Some(&live);
        let (out, log) = go("ask", &j, None, None);
        assert_eq!(*typed.lock().unwrap(), ["Reading.", "Hell", "Hello there."], "each message streams from its own start");
        assert_eq!(out.unwrap(), Answer { text: "Hello there.".into(), json: None }, "another thread's message is not the answer");
        assert!(sent(&log, "thread/start")[0]["params"].get("model").is_none());
        assert!(sent(&log, "turn/start")[0]["params"].get("outputSchema").is_none());
    }

    #[test]
    fn a_failed_turn_says_why() {
        let dir = crate::testutil::scratch_dir();
        let (out, _) = go("fail", &job(&dir, Origin::Fresh, None, Duration::from_secs(60)), None, None);
        assert_eq!(out.unwrap_err(), "Codex reported an error: quota exceeded");
    }

    #[test]
    fn a_timeout_and_a_stop_end_the_run() {
        let dir = crate::testutil::scratch_dir();
        let (out, _) = go("hang", &job(&dir, Origin::Fresh, None, Duration::from_secs(2)), None, None);
        assert_eq!(out.unwrap_err(), "Codex gave no answer within 2s");
        let stop = AtomicBool::new(false);
        let at = Instant::now();
        let out = std::thread::scope(|s| {
            s.spawn(|| { std::thread::sleep(Duration::from_millis(400)); stop.store(true, Ordering::SeqCst); });
            go("hang", &job(&dir, Origin::Fresh, None, Duration::from_secs(60)), Some(&stop), None).0
        });
        assert_eq!(out.unwrap_err(), STOPPED);
        assert!(at.elapsed() < Duration::from_secs(30), "the stop did not wait out the timeout");
    }

    #[test]
    fn a_fork_is_archived_whatever_became_of_it() {
        let dir = crate::testutil::scratch_dir();
        let src = "019a0000-1111-7222-8333-444455556666";
        let (out, log) = go("ask", &job(&dir, Origin::Fork(src), None, Duration::from_secs(60)), None, None);
        assert_eq!(out.unwrap().text, "Hello there.");
        let fork = &sent(&log, "thread/fork")[0]["params"];
        assert_eq!((&fork["threadId"], &fork["ephemeral"], &fork["sandbox"]), (&json!(src), &json!(true), &json!("read-only")));
        assert_eq!(sent(&log, "thread/archive")[0]["params"], json!({ "threadId": "f-1" }));
        assert_eq!((&fork["config"]["features.shell_tool"], &fork["config"]["mcp_servers.docs.enabled"]), (&json!(false), &json!(false)), "a fork has no tools either");
        assert_eq!(sent(&log, "turn/start")[0]["params"]["threadId"], "f-1", "the question goes to the fork, never the session");

        let (out, log) = go("fail", &job(&dir, Origin::Fork(src), None, Duration::from_secs(60)), None, None);
        assert!(out.is_err());
        assert_eq!(sent(&log, "thread/archive").len(), 1, "a failed turn's fork is archived too");
        let (out, log) = go("hang", &job(&dir, Origin::Fork(src), None, Duration::from_secs(1)), None, None);
        assert!(out.unwrap_err().contains("no answer"));
        assert_eq!(sent(&log, "thread/archive").len(), 1, "and a timed-out one");
    }

    #[test]
    fn a_codex_too_old_for_it_is_named() {
        let dir = crate::testutil::scratch_dir();
        let (out, log) = go("old", &job(&dir, Origin::Fresh, None, Duration::from_secs(60)), None, None);
        assert_eq!(out.unwrap_err(), "Codex 0.80.0 is too old for this; update it");
        assert!(sent(&log, "thread/start").is_empty(), "no thread without its lockdown");
        let (out, log) = go("nofork", &job(&dir, Origin::Fork("x"), None, Duration::from_secs(60)), None, None);
        assert_eq!(out.unwrap_err(), "Codex 0.80.0 is too old for this; update it");
        assert!(sent(&log, "thread/archive").is_empty(), "no fork, nothing to archive");

        assert!(refused_flag("error: Found argument '--stdio' which wasn't expected, or isn't valid in this context"));
        assert!(!refused_flag("Error: not logged in"));
        let flag = explain(Fail::Closed("error: unexpected argument '--listen' found".into()), Duration::ZERO, || Some("0.1.0".into()));
        assert_eq!(flag, "Codex 0.1.0 is too old for this; update it");
        assert!(unknown_method(Some(-32601), "") && unknown_method(None, "Method not found"));
        assert!(!unknown_method(Some(-32600), "Invalid request: missing field `threadId`"));
        assert_eq!(too_old(None), "This Codex is too old for this; update it");
        assert_eq!(parse_version("codex-cli 0.92.0\n").as_deref(), Some("0.92.0"));
        assert_eq!(parse_version("codex-cli"), None);
        let other = explain(Fail::Rpc { method: "thread/start".into(), code: Some(-32603), message: "boom".into() }, Duration::ZERO, || None);
        assert_eq!(other, "Codex refused thread/start: boom");
    }

    #[test]
    fn every_request_of_the_servers_is_a_no() {
        let r = |m: &str| refusal(&json!({ "id": 7, "method": m }));
        assert_eq!(r("item/fileChange/requestApproval"), json!({ "id": 7, "result": { "decision": "decline" } }));
        assert_eq!(r("item/permissions/requestApproval")["result"], json!({ "permissions": {}, "scope": "turn" }));
        assert_eq!(r("item/tool/requestUserInput")["result"], json!({ "answers": {} }));
        assert_eq!(r("execCommandApproval")["result"], json!({ "decision": "denied" }));
        assert_eq!(r("item/tool/call")["error"]["code"], -32601);
    }

    /// Against the real CLI (RELEASE.md § Codex): an ephemeral, tool-less ask filling a schema. A
    /// Codex too old for it fails with the message the app shows, naming its version.
    #[test]
    #[ignore = "runs the real codex CLI and spends tokens"]
    fn codex_cli_answers_an_ephemeral_ask() {
        let dir = crate::testutil::scratch_dir();
        let j = Job { cwd: &dir, origin: Origin::Fresh, model: None, prompt: "Answer with the word heron in the field `word`.",
            schema: Some(SCHEMA), timeout: Duration::from_secs(120), shell: false, live: None };
        let a = run(&j, None, None).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(a.json.as_ref().and_then(|v| v["word"].as_str()).map(str::to_lowercase).as_deref(), Some("heron"), "{a:?}");
    }

    /// A fork of a real thread, then archived: set `EPISKO_CODEX_THREAD` to a thread of yours and
    /// `EPISKO_CODEX_CWD` to its folder; afterwards Codex's History lists no new thread.
    #[test]
    #[ignore = "runs the real codex CLI on one of your threads and spends tokens"]
    fn codex_cli_forks_asks_and_archives() {
        let thread = std::env::var("EPISKO_CODEX_THREAD").expect("set EPISKO_CODEX_THREAD");
        let cwd = PathBuf::from(std::env::var("EPISKO_CODEX_CWD").expect("set EPISKO_CODEX_CWD"));
        let j = Job { cwd: &cwd, origin: Origin::Fork(&thread), model: None, prompt: "In one sentence, what were we working on?",
            schema: None, timeout: Duration::from_secs(180), shell: false, live: None };
        let a = run(&j, None, None).unwrap_or_else(|e| panic!("{e}"));
        assert!(!a.text.is_empty());
    }
}
