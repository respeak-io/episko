//! Episko's own LLM jobs, one adapter per backend (docs/headless.md): a one-shot `ask`, a
//! `fork_ask` on a session's own transcript, and a read-only `read_agent` in a project. Claude
//! and Codex (./headless_codex) run all three; an API entry `ask` (./headless_api) and
//! `read_agent` (./headless_tools' own tool loop), never `fork_ask`.

use std::io::{BufRead as _, Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::headless_codex::{Job, Origin};
use crate::platform::{augmented_path, physical_cwd, resolve_claude};
use crate::proxy::{claude_args, net_command};

// ---------- what an invoke says ----------

#[derive(serde::Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Claude,
    Codex,
    Api,
}

#[derive(serde::Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ApiFormat {
    Openai,
    Anthropic,
}

/// The backend the frontend resolved from `cc-episko-model`, sent with every job. It carries no
/// secret: an API entry's key stays in the keychain under `entry_id`.
#[derive(serde::Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BackendSpec {
    pub(crate) kind: Kind,
    #[serde(default)]
    pub(crate) entry_id: Option<String>,
    #[serde(default)]
    pub(crate) format: Option<ApiFormat>,
    #[serde(default)]
    pub(crate) base_url: Option<String>,
    #[serde(default)]
    pub(crate) quick: Option<String>,
    #[serde(default)]
    pub(crate) strong: Option<String>,
    /// An API entry's own word for its model's window, in tokens, when the server reports none.
    #[serde(default)]
    pub(crate) context_window: Option<u32>,
}

/// The backend every job ran on before there was a choice, and a read's when the invoke names none.
pub(crate) const CLAUDE: BackendSpec =
    BackendSpec { kind: Kind::Claude, entry_id: None, format: None, base_url: None, quick: None, strong: None, context_window: None };

#[derive(serde::Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Tier {
    Quick,
    Strong,
}

/// A model alias or id, never something the CLI could read as a flag.
pub(crate) fn model_or(model: Option<&str>, fallback: &str) -> String {
    match model.map(str::trim) {
        Some(m) if !m.is_empty() && !m.starts_with('-')
            && m.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '[' | ']')) => m.to_string(),
        _ => fallback.to_string(),
    }
}

pub(crate) fn unbuilt(kind: Kind) -> String {
    let name = match kind { Kind::Claude => "Claude Code", Kind::Codex => "Codex", Kind::Api => "an API backend" };
    format!("Episko cannot run this job on {name} yet")
}

/// Scratch cwd for headless runs' own transcripts. `scan_history_in` skips it by name, so it
/// must not create anything (each runner does) and must resolve through `physical_cwd` at the
/// temp dir: Claude encodes the child's resolved `getcwd()`, and the leaf may not exist yet,
/// which `physical_cwd` would pass through unresolved.
pub(crate) fn scratch_cwd() -> PathBuf {
    let mut d = PathBuf::from(physical_cwd(&std::env::temp_dir().to_string_lossy()));
    d.push("cc-launcher");
    d.push("trail-summary");
    d
}

/// A Codex model id from the spec, or None for Codex's own default. It rides JSON-RPC, not argv.
pub(crate) fn codex_model(spec: &BackendSpec, tier: Tier) -> Option<String> {
    let m = match tier { Tier::Quick => spec.quick.as_deref(), Tier::Strong => spec.strong.as_deref() }?.trim();
    (!m.is_empty() && m.len() <= 200 && !m.chars().any(|c| c.is_whitespace() || c.is_control())).then(|| m.to_string())
}

// ---------- the bounded runner ----------

fn claude_cmd(cwd: &Path, args: &[String], token: Option<&str>) -> Command {
    let mut cmd = net_command(resolve_claude());
    if let Some(t) = token {
        cmd.env("CLAUDE_CODE_OAUTH_TOKEN", t).env_remove("ANTHROPIC_API_KEY").env_remove("ANTHROPIC_AUTH_TOKEN");
    }
    cmd.env("PATH", augmented_path()).current_dir(cwd).args(claude_args(args));
    cmd
}

/// The exit status with whatever stdout said, on any exit: print mode reports a failed turn on
/// stdout. `token` runs it on a setup-token account (docs/accounts.md) rather than the login.
pub(crate) fn run_bounded(cwd: &Path, args: &[String], timeout: Duration, token: Option<&str>) -> Result<(ExitStatus, String), String> {
    bounded(claude_cmd(cwd, args, token), None, timeout, None, None)
}

/// A failed run's exit with claude's own words for it ("Not logged in"), which are on stdout.
fn exit_error(status: impl std::fmt::Display, out: &str) -> String {
    let why: String = out.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect();
    if why.is_empty() { format!("claude exited {status}") } else { format!("claude exited {status}: {why}") }
}

/// Trimmed stdout of a clean exit.
pub(crate) fn run_headless(cwd: &Path, args: &[String], timeout: Duration) -> Result<String, String> {
    match run_bounded(cwd, args, timeout, None)? {
        (status, out) if !status.success() => Err(exit_error(status, &out)),
        (_, text) => Ok(text.trim().to_string()),
    }
}

type Tap = Box<dyn FnMut(&str) + Send>;

/// Stdout is drained on a thread, since a `wait()` that only reads afterwards deadlocks; `input`
/// is written on another and stdin closed after it, which is the EOF `claude -p` reads up to.
/// `stop`, once set, ends the run as `STOPPED` (`stop_ask`); `tap` sees each line as it comes.
fn bounded(mut cmd: Command, input: Option<String>, timeout: Duration, stop: Option<&AtomicBool>, tap: Option<Tap>) -> Result<(ExitStatus, String), String> {
    let mut child = cmd
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("could not start claude: {e}"))?;
    if let Some(text) = input {
        let mut stdin = child.stdin.take().ok_or("no stdin")?;
        std::thread::spawn(move || { let _ = stdin.write_all(text.as_bytes()); });
    }

    let mut stdout = child.stdout.take().ok_or("no stdout")?;
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let Some(mut tap) = tap else { let _ = stdout.read_to_string(&mut s); return s };
        for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
            tap(&line);
            s.push_str(&line);
            s.push('\n');
        }
        s
    });

    let deadline = Instant::now() + timeout;
    loop {
        if stop.is_some_and(|s| s.load(Ordering::SeqCst)) {
            crate::platform::kill_hard(child.id()); // an npm shim's node outlives a plain kill on Windows
            let _ = child.wait();
            return Err(STOPPED.into());
        }
        match child.try_wait() {
            Ok(Some(status)) => return Ok((status, reader.join().unwrap_or_default())),
            Ok(None) => {
                if Instant::now() >= deadline {
                    crate::platform::kill_hard(child.id());
                    let _ = child.wait();
                    return Err("claude timed out".into());
                }
                std::thread::sleep(Duration::from_millis(120));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

// ---------- the Claude adapter's argv ----------

const HOOKS_OFF: &str = r#"{"disableAllHooks":true}"#;
const NO_MCP: &str = r#"{"mcpServers":{}}"#;

/// `summarize_day`'s argv as shipped: the user's hooks, MCP servers and tools load, and a
/// transcript lands in the scratch cwd. Moving it onto `ask_args` is a change of its own.
fn plain_args(model: &str, prompt: &str) -> Vec<String> {
    ["-p", prompt, "--model", model].map(String::from).to_vec()
}

/// The hardened one-shot: no tools, hooks, MCP or transcript, the prompt on stdin (cmd.exe caps
/// a command line at 8,191 characters), and always the JSON envelope, whose `is_error` is the
/// only failure signal print mode gives. `live` streams it, and the envelope is its `result` line.
fn ask_args(model: &str, schema: Option<&str>, live: bool) -> Vec<String> {
    let mut a: Vec<String> = [
        "-p", "--model", model, "--tools", "", "--settings", HOOKS_OFF,
        "--strict-mcp-config", "--mcp-config", NO_MCP, "--no-session-persistence", "--output-format",
    ]
    .map(String::from)
    .to_vec();
    let format: &[&str] = if live { &["stream-json", "--verbose", "--include-partial-messages"] } else { &["json"] };
    a.extend(format.iter().map(|s| s.to_string()));
    if let Some(s) = schema {
        a.extend(["--json-schema".to_string(), s.to_string()]);
    }
    a
}

/// The prompt sits right after `-p`: `--tools` and `--mcp-config` take lists and would swallow it.
pub(crate) fn fork_args(resume_id: &str, model: &str, prompt: &str, schema: Option<&str>) -> Vec<String> {
    let mut a: Vec<String> = [
        "-p", prompt, "--resume", resume_id, "--fork-session", "--no-session-persistence",
        "--model", model, "--tools", "", "--settings", HOOKS_OFF,
        "--strict-mcp-config", "--mcp-config", NO_MCP, "--output-format", "json",
    ]
    .map(String::from)
    .to_vec();
    if let Some(s) = schema {
        a.extend(["--json-schema".to_string(), s.to_string()]);
    }
    a
}

/// `--restricted` plus `--tools Read,Glob,Grep`: it can look and nothing else, no shell, no
/// edits, no web, no MCP, none of the user's settings (docs/stack.md).
fn read_args(prompt: &str) -> Vec<String> {
    [
        "-p", prompt, "--model", "sonnet", "--restricted", "--tools", "Read,Glob,Grep",
        "--strict-mcp-config", "--no-session-persistence", "--output-format", "stream-json", "--verbose",
    ]
    .map(String::from)
    .to_vec()
}

pub(crate) fn claude_model(spec: &BackendSpec, tier: Tier) -> String {
    match tier {
        Tier::Quick => model_or(spec.quick.as_deref(), "haiku"),
        Tier::Strong => model_or(spec.strong.as_deref(), "sonnet"),
    }
}

// ---------- ask: one question, no tools, no session ----------

const ASK_TIMEOUT: Duration = Duration::from_secs(120);
const TEXT_EVERY: Duration = Duration::from_millis(50);
const PROMPT_MAX: usize = 1_000_000;
const SCHEMA_MAX: usize = 4_000; // a schema still rides in argv

/// `json` is the object a schema asked for; `text` is the model's prose either way.
#[derive(serde::Serialize, Debug, PartialEq)]
pub(crate) struct Answer {
    pub(crate) text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) json: Option<serde_json::Value>,
}

/// Told the whole answer so far, raw, each time it grows: with a schema, a JSON object still open
/// at its end (./askepisko's `partialAnswer` reads it). It may start over, when a model retries.
pub(crate) type Live = Option<Arc<dyn Fn(&str) + Send + Sync>>;

/// One question to whichever backend the invoke named: an API over HTTP, a CLI on a blocking thread.
pub(crate) async fn ask(backend: BackendSpec, tier: Tier, prompt: String, schema: Option<String>, stop: Option<Arc<AtomicBool>>, live: Live) -> Result<Answer, String> {
    if backend.kind == Kind::Api {
        return crate::headless_api::ask(&backend, tier, &prompt, schema.as_deref(), live.as_deref()).await;
    }
    tauri::async_runtime::spawn_blocking(move || ask_cli(&backend, tier, &prompt, schema.as_deref(), stop.as_deref(), live))
        .await
        .map_err(|e| e.to_string())?
}

fn ask_cli(backend: &BackendSpec, tier: Tier, prompt: &str, schema: Option<&str>, stop: Option<&AtomicBool>, live: Live) -> Result<Answer, String> {
    match backend.kind {
        Kind::Claude => {
            // The prompt rides stdin, but a schema rides argv, which an npm shim hands to cmd.exe (pty.rs).
            if schema.is_some() && !crate::pty::prompt_arg_safe(&resolve_claude()) {
                return Err("this claude is an npm shim run through cmd.exe, which cannot take a schema safely; install the native claude".into());
            }
            let cwd = scratch_cwd();
            let _ = std::fs::create_dir_all(&cwd); // `scratch_cwd` only names it
            let args = ask_args(&claude_model(backend, tier), schema, live.is_some());
            let streamed = live.is_some();
            let mut typing = Typing { schema: schema.is_some(), text: String::new() };
            let tap = live.map(|l| -> Tap { Box::new(move |line| if typing.grew(line) { l(&typing.text) }) });
            let (status, out) = bounded(claude_cmd(&cwd, &args, None), Some(prompt.to_string()), ASK_TIMEOUT, stop, tap)?;
            parse_ask(status.success(), if streamed { envelope(&out) } else { out.trim() }, schema.is_some())
        }
        Kind::Codex => {
            let cwd = scratch_cwd();
            let _ = std::fs::create_dir_all(&cwd);
            let model = codex_model(backend, tier);
            let job = Job { cwd: &cwd, origin: Origin::Fresh, model: model.as_deref(), prompt, schema, timeout: ASK_TIMEOUT, shell: false, live: live.as_deref() };
            crate::headless_codex::run(&job, stop, None)
        }
        k => Err(unbuilt(k)),
    }
}

/// `summarize_day`'s run, on Claude whatever the setting says until its argv may change.
pub(crate) fn ask_plain(model: &str, prompt: &str, timeout: Duration) -> Result<String, String> {
    let cwd = scratch_cwd();
    let _ = std::fs::create_dir_all(&cwd);
    run_headless(&cwd, &plain_args(model, prompt), timeout)
}

/// A streamed ask's answer so far: the text blocks, or with a schema the input of the tool call
/// Claude Code fills it through.
struct Typing {
    schema: bool,
    text: String,
}

impl Typing {
    fn grew(&mut self, line: &str) -> bool {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { return false };
        if v["type"] != "stream_event" { return false; }
        let e = &v["event"];
        match e["type"].as_str() {
            // A second message, or a second call after a refused one, starts the answer over.
            Some("message_start") => self.text.clear(),
            Some("content_block_start") if e["content_block"]["type"] == "tool_use" => self.text.clear(),
            Some("content_block_delta") => {
                let piece = e["delta"][if self.schema { "partial_json" } else { "text" }].as_str().unwrap_or_default();
                self.text.push_str(piece);
                return !piece.is_empty();
            }
            _ => {}
        }
        false
    }
}

/// The `result` line of a `stream-json` run, the same object `--output-format json` prints alone.
fn envelope(out: &str) -> &str {
    out.lines().rev().find(|l| serde_json::from_str::<serde_json::Value>(l).is_ok_and(|v| v["type"] == "result")).unwrap_or_default()
}

fn parse_ask(ok: bool, out: &str, schema: bool) -> Result<Answer, String> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(out) else {
        return Err(if ok { "not a JSON answer".into() } else { "claude exited without an answer".into() });
    };
    let text = v.get("result").and_then(|r| r.as_str()).unwrap_or("").trim().to_string();
    if v.get("is_error").and_then(|b| b.as_bool()) == Some(true) {
        return Err(format!("claude reported an error: {}", text.chars().take(200).collect::<String>()));
    }
    if !schema {
        return if text.is_empty() { Err("the answer was empty".into()) } else { Ok(Answer { text, json: None }) };
    }
    let json = match v.get("structured_output") {
        Some(o) if o.is_object() => o.clone(),
        _ => serde_json::from_str::<serde_json::Value>(&text).ok().filter(|j| j.is_object()).ok_or("the answer filled no schema")?,
    };
    Ok(Answer { text, json: Some(json) })
}

type Stopper = Box<dyn Fn() + Send>;

/// The asks a person can still cancel, by the frontend's `ask_id`.
fn asking() -> &'static std::sync::Mutex<std::collections::HashMap<String, Stopper>> {
    static A: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, Stopper>>> = std::sync::OnceLock::new();
    A.get_or_init(Default::default)
}

/// Episko's one-shot question for new jobs. `schema`, a JSON Schema object, asks for a filled one;
/// `ask_id` lets `stop_ask` end it, which kills a CLI run and drops an HTTP request, and streams
/// the answer as `ask-text` events under that id.
#[tauri::command]
pub(crate) async fn episko_ask(app: tauri::AppHandle, backend: BackendSpec, tier: Tier, prompt: String, schema: Option<serde_json::Value>, ask_id: Option<String>) -> Result<Answer, String> {
    if prompt.trim().is_empty() || prompt.len() > PROMPT_MAX {
        return Err(format!("a prompt is one byte to {PROMPT_MAX} bytes"));
    }
    let schema = match schema {
        None => None,
        Some(s) if s.is_object() && s.to_string().len() <= SCHEMA_MAX => Some(s.to_string()),
        Some(_) => return Err(format!("a schema is one JSON object of at most {SCHEMA_MAX} bytes")),
    };
    let Some(id) = ask_id else { return ask(backend, tier, prompt, schema, None, None).await };
    let stop = Arc::new(AtomicBool::new(false));
    let task = tauri::async_runtime::spawn(ask(backend, tier, prompt, schema, Some(stop.clone()), Some(text_to(app, id.clone()))));
    let (abort, flag) = (task.inner().abort_handle(), stop.clone());
    asking().lock().unwrap().insert(id.clone(), Box::new(move || { flag.store(true, Ordering::SeqCst); abort.abort(); }));
    let out = task.await;
    asking().lock().unwrap().remove(&id);
    out.map_err(|e| if stop.load(Ordering::SeqCst) { STOPPED.to_string() } else { e.to_string() })?
}

/// The answer so far as `ask-text` events, at most one per `TEXT_EVERY`. A piece skipped is in the
/// next one, and the finished answer is the invoke's own result.
fn text_to(app: tauri::AppHandle, ask_id: String) -> Arc<dyn Fn(&str) + Send + Sync> {
    use tauri::Emitter;
    let last = std::sync::Mutex::new(None::<Instant>);
    Arc::new(move |text| {
        let mut last = last.lock().unwrap();
        if last.is_some_and(|t| t.elapsed() < TEXT_EVERY) { return; }
        *last = Some(Instant::now());
        let _ = app.emit("ask-text", serde_json::json!({ "askId": ask_id, "text": text }));
    })
}

/// End the ask `episko_ask` started under `ask_id`; `false` when it already finished.
#[tauri::command(async)]
pub(crate) fn stop_ask(ask_id: String) -> bool {
    let stopper = asking().lock().unwrap().remove(&ask_id);
    stopper.map(|s| s()).is_some()
}

/// Whether a `claude` was found to run, rather than the bare name `resolve_claude` falls back to.
fn found(bin: &str) -> bool {
    bin != "claude" || crate::pty::resolve_cli("claude").is_some()
}

/// For the frontend's Auto, which takes Claude only when it is there.
#[tauri::command(async)]
pub(crate) fn claude_found() -> bool {
    found(&resolve_claude())
}

// ---------- fork_ask: a question to a copy of one session ----------

/// Read off any answer, failed ones included; a run killed at its timeout leaves none to read.
pub(crate) fn fork_id(stdout: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(stdout).ok()?;
    v.get("session_id").and_then(|s| s.as_str()).map(String::from)
}

/// Runs on `on`, the session's own provider, never the setting: only it can read the transcript.
/// Returns the exit's success and the CLI's envelope, which the caller judges; the fork is
/// deleted (Claude) or archived (Codex) after every run, so the pane, its transcript and History
/// stay untouched. Codex answers in Claude's envelope (`result`, `structured_output`); `model` ""
/// is Codex's own default.
pub(crate) fn fork_ask(on: Kind, cwd: &Path, resume_id: &str, model: &str, prompt: &str, schema: Option<&str>, timeout: Duration) -> Result<(bool, String), String> {
    match on {
        Kind::Claude => {}
        Kind::Codex => {
            let model = Some(model).filter(|m| !m.is_empty());
            let job = Job { cwd, origin: Origin::Fork(resume_id), model, prompt, schema, timeout, shell: false, live: None };
            let a = crate::headless_codex::run(&job, None, None)?;
            return Ok((true, serde_json::json!({ "result": a.text, "structured_output": a.json }).to_string()));
        }
        Kind::Api => return Err(unbuilt(on)),
    }
    let (status, out) = run_bounded(cwd, &fork_args(resume_id, model, prompt, schema), timeout, None)?;
    if let Some(fork) = fork_id(&out) {
        if let Err(e) = crate::usage::discard_fork(&cwd.to_string_lossy(), resume_id, &fork) {
            log::warn!("headless fork of {resume_id}: {e}");
        }
    }
    Ok((status.success(), out))
}

// ---------- read_agent: a read-only look at one project ----------
// The Fleet's tool agent is a PTY pane (pty.rs), not a job here.

const PROPOSE_SECS: u64 = 300;

/// What `read_agent` reports and how it can be stopped, for a click somebody is watching; the
/// sweep's checks pass none. A step is a tool call as the agent asked for it, read by ./proposing.
pub(crate) type Watch<'a> = Option<&'a (dyn Fn(&str, &serde_json::Value) + Sync)>;

/// How `stop_propose` ends a read: Claude's by its pid, Codex's by a flag its job polls, so the
/// App Server's whole process group goes (`kill_tree`), not only an npm launcher.
enum Halt {
    Pid(u32),
    Flag(Arc<AtomicBool>),
}

/// The reads a person is watching, by dir, so `stop_propose` can end one. One per project:
/// the frontend refuses a second while one is out.
fn watched() -> &'static std::sync::Mutex<std::collections::HashMap<String, Halt>> {
    static W: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, Halt>>> = std::sync::OnceLock::new();
    W.get_or_init(Default::default)
}

/// The answer of a read `stop_propose` ended (actions.ts matches it) or an ask `stop_ask` ended.
pub(crate) const STOPPED: &str = "stopped";

/// Look around `dir` and answer `prompt`: `-p`, no PTY, no session, in the real project. Never in
/// the home folder, where sessions without a project run: it holds no project, and every secret.
pub(crate) fn read_agent(backend: &BackendSpec, dir: &str, prompt: &str, watch: Watch) -> Result<String, String> {
    if crate::pty::is_loose(dir) {
        return Err("your home folder is no project, so Episko reads nothing there".into());
    }
    match backend.kind {
        Kind::Claude => {}
        Kind::Codex => return flagged(dir, watch, |stop| read_codex(backend, dir, prompt, stop, watch)),
        Kind::Api => return flagged(dir, watch, |stop| read_api(backend, dir, prompt, stop, watch)),
    }
    let bin = resolve_claude();
    if !found(&bin) {
        return Err("reading a project on Claude Code needs it installed, and this machine does not have it: pick Codex or an API under Settings › Model".into());
    }
    let mut cmd = net_command(bin);
    cmd.env("PATH", augmented_path()).current_dir(dir).args(claude_args(&read_args(prompt)));
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
        .map_err(|e| format!("could not start claude: {e}"))?;
    let pid = child.id();
    if watch.is_some() {
        watched().lock().unwrap().insert(dir.to_string(), Halt::Pid(pid));
    }
    let (out, mut err) = (child.stdout.take().ok_or("no stdout")?, child.stderr.take().ok_or("no stderr")?);
    let errs = std::thread::spawn(move || { let mut s = String::new(); let _ = err.read_to_string(&mut s); s });
    // A reader thread, so the deadline holds while a line is still being waited for.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(out).lines().map_while(Result::ok) {
            if tx.send(line).is_err() { return; }
        }
    });
    let deadline = Instant::now() + Duration::from_secs(PROPOSE_SECS);
    let (mut answer, mut late) = (None, false);
    loop {
        match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(line) => match said(&line) {
                Said::Steps(steps) => if let Some(w) = watch { steps.iter().for_each(|(t, i)| w(t, i)); },
                Said::Done(r) => answer = Some(r),
                Said::Other => {}
            },
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => { crate::platform::kill_hard(pid); late = true; break; }
        }
    }
    // Gone from the map means `stop_propose` took it, which is not a failure to report.
    let stopped = watch.is_some() && watched().lock().unwrap().remove(dir).is_none();
    let status = child.wait().map_err(|e| e.to_string())?;
    if stopped { return Err(STOPPED.into()); }
    if late { return Err(format!("no proposal after {PROPOSE_SECS}s")); }
    answer.unwrap_or_else(|| Err(format!("claude exited {status}: {}", errs.join().unwrap_or_default().trim())))
}

/// A read `stop_propose` ends by a flag the job polls, registered while somebody watches it.
fn flagged(dir: &str, watch: Watch, run: impl FnOnce(&AtomicBool) -> Result<String, String>) -> Result<String, String> {
    let stop = Arc::new(AtomicBool::new(false));
    if watch.is_some() { watched().lock().unwrap().insert(dir.to_string(), Halt::Flag(stop.clone())); }
    let out = run(&stop);
    if watch.is_some() && watched().lock().unwrap().remove(dir).is_none() { return Err(STOPPED.into()); }
    out
}

/// Codex's read: an ephemeral thread in the project, read-only and never asking (./headless_codex).
fn read_codex(backend: &BackendSpec, dir: &str, prompt: &str, stop: &AtomicBool, watch: Watch) -> Result<String, String> {
    let model = codex_model(backend, Tier::Strong);
    let job = Job { cwd: Path::new(dir), origin: Origin::Fresh, model: model.as_deref(), prompt, schema: None,
        timeout: Duration::from_secs(PROPOSE_SECS), shell: true, live: None };
    crate::headless_codex::run(&job, Some(stop), watch).map(|a| a.text)
}

/// An API's read: Episko's own loop with four read-only tools jailed to `dir` (./headless_tools).
fn read_api(backend: &BackendSpec, dir: &str, prompt: &str, stop: &AtomicBool, watch: Watch) -> Result<String, String> {
    use crate::headless_tools::{read, Limits, BUDGET, MAX_TURNS};
    let lim = Limits { turns: MAX_TURNS, budget: BUDGET, timeout: Duration::from_secs(PROPOSE_SECS) };
    read(backend, dir, prompt, None, stop, watch, &lim).map(|a| a.text)
}

/// End the read a person started in `dir`; `false` when none is out.
#[tauri::command(async)]
pub(crate) fn stop_propose(dir: String) -> bool {
    let halt = watched().lock().unwrap().remove(&dir);
    match &halt {
        Some(Halt::Pid(pid)) => crate::platform::kill_hard(*pid),
        Some(Halt::Flag(stop)) => stop.store(true, Ordering::SeqCst),
        None => {}
    }
    halt.is_some()
}

/// One `stream-json` line: the tool calls it makes, the run's answer, or neither.
#[derive(Debug, PartialEq)]
enum Said { Steps(Vec<(String, serde_json::Value)>), Done(Result<String, String>), Other }

fn said(line: &str) -> Said {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { return Said::Other };
    match v["type"].as_str() {
        Some("assistant") => Said::Steps(v["message"]["content"].as_array().into_iter().flatten()
            .filter(|c| c["type"] == "tool_use")
            .filter_map(|c| Some((c["name"].as_str()?.to_string(), c["input"].clone())))
            .collect()),
        Some("result") => {
            let text = v["result"].as_str().unwrap_or_default().to_string();
            Said::Done(if v["is_error"] == true || v["subtype"] != "success" {
                Err(format!("the agent stopped: {}", if text.is_empty() { v["subtype"].as_str().unwrap_or("no answer") } else { &text }))
            } else { Ok(text) })
        }
        _ => Said::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SRC: &str = "11111111-2222-3333-4444-555555555555";
    const SCHEMA: &str = r#"{"type":"object"}"#;

    fn spec(json: &str) -> Result<BackendSpec, serde_json::Error> {
        serde_json::from_str(json)
    }

    #[test]
    fn a_backend_arrives_the_way_an_invoke_sends_it() {
        assert_eq!(spec(r#"{"kind":"claude"}"#).unwrap(), CLAUDE);
        let api = spec(r#"{"kind":"api","entryId":"e1","format":"openai","baseUrl":"https://x/v1","quick":"m-small","strong":"m-big"}"#).unwrap();
        assert_eq!((api.kind, api.format, api.entry_id.as_deref()), (Kind::Api, Some(ApiFormat::Openai), Some("e1")));
        assert_eq!(api.base_url.as_deref(), Some("https://x/v1"));
        assert!(spec(r#"{"kind":"gemini"}"#).is_err(), "an unknown backend is refused, not defaulted");
        assert!(spec(r#"{"kind":"api","format":"grpc"}"#).is_err());
        assert_eq!(serde_json::from_str::<Tier>(r#""strong""#).unwrap(), Tier::Strong);
    }

    #[test]
    fn a_failed_run_says_why_in_claudes_words() {
        assert_eq!(exit_error("exit status: 1", "Not logged in · Please run /login\n"), "claude exited exit status: 1: Not logged in · Please run /login");
        assert_eq!(exit_error("exit status: 1", " \n"), "claude exited exit status: 1");
        assert_eq!(exit_error(1, &"ü".repeat(500)).chars().count(), "claude exited 1: ".len() + 200);
    }

    #[test]
    fn a_tier_is_a_claude_alias_unless_the_backend_names_a_safe_model() {
        assert_eq!(claude_model(&CLAUDE, Tier::Quick), "haiku");
        assert_eq!(claude_model(&CLAUDE, Tier::Strong), "sonnet");
        let own = spec(r#"{"kind":"claude","quick":"claude-haiku-4-5","strong":"--tools"}"#).unwrap();
        assert_eq!(claude_model(&own, Tier::Quick), "claude-haiku-4-5");
        assert_eq!(claude_model(&own, Tier::Strong), "sonnet", "a flag-shaped model never reaches argv");
    }

    #[test]
    fn an_api_is_refused_by_name_where_it_needs_a_cli() {
        assert!(fork_ask(Kind::Api, Path::new("."), SRC, "haiku", "x", None, ASK_TIMEOUT).unwrap_err().contains("API"));
    }

    #[test]
    fn no_read_starts_in_the_home_folder() {
        let api = spec(r#"{"kind":"api","entryId":"e1","format":"openai","baseUrl":"http://127.0.0.1:9/v1","strong":"m"}"#).unwrap();
        let home = crate::platform::home_dir();
        for b in [&api, &CLAUDE] {
            assert!(read_agent(b, &home, "x", None).unwrap_err().contains("home folder"));
        }
        assert!(read_agent(&api, ".", "x", Some(&|_, _| {})).unwrap_err().contains("127.0.0.1"), "elsewhere the loop runs");
        assert!(!stop_propose(".".into()), "and a watched read leaves the map when it ends");
    }

    #[test]
    fn a_codex_tier_is_its_own_model_id_or_codexs_default() {
        let c = spec(r#"{"kind":"codex","quick":" gpt-5.3-codex-mini ","strong":""}"#).unwrap();
        assert_eq!(codex_model(&c, Tier::Quick).as_deref(), Some("gpt-5.3-codex-mini"));
        assert_eq!(codex_model(&c, Tier::Strong), None, "blank is Codex's configured default");
        assert_eq!(codex_model(&spec(r#"{"kind":"codex","quick":"two words"}"#).unwrap(), Tier::Quick), None);
        assert_eq!(codex_model(&spec(r#"{"kind":"codex"}"#).unwrap(), Tier::Quick), None);
    }

    #[test]
    fn the_shipped_jobs_keep_their_exact_argv() {
        assert_eq!(plain_args("haiku", "Below is"), ["-p", "Below is", "--model", "haiku"]);
        assert_eq!(
            fork_args(SRC, "haiku", "P", Some(SCHEMA)),
            ["-p", "P", "--resume", SRC, "--fork-session", "--no-session-persistence", "--model", "haiku",
             "--tools", "", "--settings", r#"{"disableAllHooks":true}"#, "--strict-mcp-config",
             "--mcp-config", r#"{"mcpServers":{}}"#, "--output-format", "json", "--json-schema", SCHEMA],
        );
        let prose = fork_args(SRC, "haiku", "P", None);
        assert_eq!(prose[..], fork_args(SRC, "haiku", "P", Some(SCHEMA))[..17], "the question is the brief minus its schema");
        assert_eq!(
            read_args("P"),
            ["-p", "P", "--model", "sonnet", "--restricted", "--tools", "Read,Glob,Grep", "--strict-mcp-config",
             "--no-session-persistence", "--output-format", "stream-json", "--verbose"],
        );
    }

    #[test]
    fn the_hardened_ask_carries_no_prompt_and_loads_nothing_of_the_users() {
        let a = ask_args("haiku", None, false);
        assert_eq!(
            a,
            ["-p", "--model", "haiku", "--tools", "", "--settings", r#"{"disableAllHooks":true}"#,
             "--strict-mcp-config", "--mcp-config", r#"{"mcpServers":{}}"#, "--no-session-persistence",
             "--output-format", "json"],
        );
        let live = ask_args("haiku", None, true);
        assert_eq!(live[..a.len() - 1], a[..a.len() - 1], "streaming changes the output format and nothing else");
        assert_eq!(&live[a.len() - 1..], ["stream-json", "--verbose", "--include-partial-messages"]);
        let s = ask_args("sonnet", Some(SCHEMA), false);
        assert_eq!(&s[s.len() - 2..], ["--json-schema", SCHEMA]);
        assert!(!s.iter().any(|x| x == "--bare"), "--bare breaks a subscription login");
    }

    #[test]
    fn an_ask_answer_is_its_text_and_with_a_schema_its_object() {
        let ok = |s: &str, schema| parse_ask(true, s, schema);
        assert_eq!(ok(r#"{"result":" Hi. "}"#, false), Ok(Answer { text: "Hi.".into(), json: None }));
        assert_eq!(ok(r#"{"result":"","structured_output":{"a":1}}"#, true).unwrap().json, Some(serde_json::json!({"a":1})));
        assert_eq!(ok(r#"{"result":"{\"a\":2}"}"#, true).unwrap().json, Some(serde_json::json!({"a":2})));
        assert!(ok(r#"{"result":"prose"}"#, true).is_err());
        assert!(ok(r#"{"result":""}"#, false).is_err());
        assert!(ok(r#"{"is_error":true,"result":"rate limited"}"#, false).unwrap_err().contains("rate limited"));
        assert_eq!(parse_ask(false, "Error: x", false), Err("claude exited without an answer".into()));
        let wire = serde_json::to_value(Answer { text: "t".into(), json: None }).unwrap();
        assert_eq!(wire, serde_json::json!({ "text": "t" }));
    }

    /// Lines as Claude Code 2.1.353 writes them, cut to the fields read here.
    #[test]
    fn a_streamed_ask_grows_and_ends_in_the_same_envelope() {
        let ev = |e: serde_json::Value| serde_json::json!({ "type": "stream_event", "event": e, "session_id": "s" }).to_string();
        let call = ev(serde_json::json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "tool_use", "name": "StructuredOutput", "input": {} } }));
        let delta = |d: serde_json::Value| ev(serde_json::json!({ "type": "content_block_delta", "index": 0, "delta": d }));
        let json = |p: &str| delta(serde_json::json!({ "type": "input_json_delta", "partial_json": p }));
        let prose = |p: &str| delta(serde_json::json!({ "type": "text_delta", "text": p }));

        let mut t = Typing { schema: true, text: String::new() };
        assert!(!t.grew(&call) && !t.grew(&prose("Let me fill it in.")) && !t.grew(&json("")) && !t.grew("not json"));
        assert!(t.grew(&json(r#"{"answer":"The Fl"#)) && t.grew(&json("eet")));
        assert_eq!(t.text, r#"{"answer":"The Fleet"#);
        assert!(!t.grew(&call) && t.text.is_empty(), "a second try starts over");

        let mut t = Typing { schema: false, text: String::new() };
        assert!(t.grew(&prose("Hel")) && t.grew(&prose("lo")) && !t.grew(&json("{")));
        assert_eq!(t.text, "Hello");

        let end = r#"{"duration_api_ms":9,"type":"result","is_error":false,"result":"","structured_output":{"a":1}}"#;
        assert_eq!(parse_ask(true, envelope(&format!("{call}\n{end}\n")), true).unwrap().json, Some(serde_json::json!({ "a": 1 })));
        assert!(parse_ask(false, envelope(&call), true).unwrap_err().contains("without an answer"));
    }

    /// `git hash-object --stdin` stands in for claude: it answers only once stdin reaches EOF.
    fn hash(input: Option<String>) -> String {
        let mut cmd = Command::new("git");
        cmd.args(["hash-object", "--no-filters", "--stdin"]);
        let (status, out) = bounded(cmd, input, Duration::from_secs(30), None, None).expect("git runs");
        assert!(status.success());
        out.trim().to_string()
    }

    #[test]
    fn a_prompt_on_stdin_arrives_whole_and_closed() {
        assert_eq!(hash(None), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391", "no input is an empty, closed stdin");
        assert_eq!(hash(Some("hello\n".into())), "ce013625030ba8dba906f756967f9e9ca394464a");
        let seen = Arc::new(std::sync::Mutex::new(vec![]));
        let log = seen.clone();
        let mut cmd = Command::new("git");
        cmd.args(["hash-object", "--no-filters", "--stdin"]);
        let tap: Tap = Box::new(move |l| log.lock().unwrap().push(l.to_string()));
        let (_, out) = bounded(cmd, None, Duration::from_secs(30), None, Some(tap)).unwrap();
        assert_eq!(*seen.lock().unwrap(), [out.trim()], "a tap sees each line, and the whole comes back too");
        // Larger than any pipe buffer, so a writer on the waiting thread would deadlock.
        let dir = crate::testutil::scratch_dir();
        let big: String = (0..40_000).map(|i| format!("line {i}\n")).collect();
        std::fs::write(dir.join("big.txt"), &big).unwrap();
        let file = Command::new("git").current_dir(&dir).args(["hash-object", "--no-filters", "big.txt"]).output().unwrap();
        assert_eq!(hash(Some(big)), String::from_utf8_lossy(&file.stdout).trim());
    }

    #[test]
    fn a_stopped_run_ends_as_stopped_and_an_unknown_ask_stops_nothing() {
        let mut cmd = Command::new("git");
        cmd.args(["hash-object", "--stdin"]);
        let stop = AtomicBool::new(true);
        assert_eq!(bounded(cmd, Some("x".into()), Duration::from_secs(30), Some(&stop), None).unwrap_err(), STOPPED);
        assert!(!stop_ask("never-asked".into()));
    }

    #[test]
    fn stopping_a_codex_read_sets_its_flag() {
        let (dir, flag) = ("/stop-propose-test/codex".to_string(), Arc::new(AtomicBool::new(false)));
        watched().lock().unwrap().insert(dir.clone(), Halt::Flag(flag.clone()));
        assert!(stop_propose(dir.clone()) && flag.load(Ordering::SeqCst), "the job polls it and kills the group");
        assert!(!stop_propose(dir), "and it is out of the map");
    }

    #[test]
    fn a_stream_line_is_a_step_an_answer_or_nothing() {
        let call = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/p/justfile"}},{"type":"tool_use","name":"Grep","input":{"pattern":"ssh"}}]}}"#;
        let Said::Steps(steps) = said(call) else { panic!("not steps") };
        assert_eq!(steps.iter().map(|(t, _)| t.as_str()).collect::<Vec<_>>(), ["Read", "Grep"]);
        assert_eq!(steps[0].1["file_path"], "/p/justfile");
        // Prose the agent writes is not a step, and the init banner is nothing.
        assert_eq!(said(r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}"#), Said::Steps(vec![]));
        assert_eq!(said(r#"{"type":"system","subtype":"init"}"#), Said::Other);
        assert_eq!(said("not json"), Said::Other);
        assert_eq!(said(r#"{"type":"result","subtype":"success","is_error":false,"result":"```toml\n```"}"#), Said::Done(Ok("```toml\n```".into())));
        let Said::Done(Err(e)) = said(r#"{"type":"result","subtype":"error_max_turns","is_error":true}"#) else { panic!("not a failure") };
        assert!(e.contains("error_max_turns"), "{e}");
    }

    /// Against the real CLI, a few Haiku tokens: the hardened flags still combine with a prompt
    /// on stdin and a schema, and the answer fills it (RELEASE.md).
    #[test]
    #[ignore = "runs the real claude CLI and spends tokens"]
    fn claude_cli_answers_a_hardened_ask_from_stdin() {
        let schema = r#"{"type":"object","additionalProperties":false,"required":["word"],"properties":{"word":{"type":"string"}}}"#;
        let prompt = format!("Answer with the word heron in the field `word`.\n{}", "Padding past cmd.exe's limit. ".repeat(400));
        let seen = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        let live: Arc<dyn Fn(&str) + Send + Sync> = Arc::new(move |t| log.lock().unwrap().push(t.to_string()));
        let a = ask_cli(&CLAUDE, Tier::Quick, &prompt, Some(schema), None, Some(live)).expect("the hardened ask was refused");
        assert!(seen.lock().unwrap().iter().any(|t| t.contains("\"word\"")), "the answer did not stream");
        assert_eq!(a.json.as_ref().and_then(|j| j["word"].as_str()).map(str::to_lowercase).as_deref(), Some("heron"), "{a:?}");
    }
}
