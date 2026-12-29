//! Provider control planes beside an interactive agent PTY. The terminal stays the vendor's
//! UI; a sidecar transport is observed and forwarded as provider events for the frontend
//! adapter. Codex gets one loopback App Server per pane and its TUI connects with `--remote`.

use std::collections::{HashMap, HashSet};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{connect, Error as WsError, Message, WebSocket};

use crate::AppState;

pub(crate) struct AgentRuntime {
    child: Child,
    control: Sender<Control>,
}

enum Control {
    Resolve { token: String, behavior: String },
    Refresh,
    Stop,
}

struct PendingApproval {
    id: Value,
    method: String,
    params: Value,
}

type Socket = WebSocket<MaybeTlsStream<TcpStream>>;

pub(crate) fn process_command(bin: &str) -> Command {
    let mut cmd = bare_command(bin);
    crate::proxy::apply(&mut cmd);
    cmd
}

fn bare_command(bin: &str) -> Command {
    #[cfg(windows)]
    {
        // Codex is commonly an npm `.cmd` shim. std runs one through cmd.exe itself and quotes the
        // whole line, which `cmd /C bin args` does not: a spaced path beside a spaced argument broke it.
        let lower = bin.to_ascii_lowercase();
        if [".exe", ".com", ".cmd", ".bat"].iter().any(|x| lower.ends_with(x)) {
            Command::new(bin)
        } else {
            let mut cmd =
                Command::new(std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_string()));
            cmd.args(["/D", "/C", bin]);
            cmd
        }
    }
    #[cfg(not(windows))]
    {
        Command::new(bin)
    }
}

fn send(socket: &mut Socket, value: Value) -> Result<(), String> {
    socket
        .send(Message::Text(value.to_string().into()))
        .map_err(|e| format!("Codex App Server write: {e}"))
}

fn stdio_send(stdin: &mut impl Write, value: &Value) -> Result<(), String> {
    serde_json::to_writer(&mut *stdin, value).map_err(|e| e.to_string())?;
    stdin.write_all(b"\n").map_err(|e| e.to_string())?;
    stdin.flush().map_err(|e| e.to_string())
}

fn stdio_response(reader: &mut impl BufRead, id: u64) -> Result<Value, String> {
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            return Err("Codex App Server closed before answering".to_string());
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if value.get("id") != Some(&json!(id)) {
            continue;
        }
        if let Some(error) = value.get("error") {
            return Err(format!("Codex App Server request failed: {error}"));
        }
        return Ok(value.get("result").cloned().unwrap_or(Value::Null));
    }
}

fn codex_stdio_request(method: &str, params: Value) -> Result<Value, String> {
    let bin =
        crate::pty::resolve_cli("codex").ok_or_else(|| "Codex isn't installed".to_string())?;
    let mut command = process_command(&bin);
    command
        .args(["app-server", "--stdio"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = command
        .spawn()
        .map_err(|e| format!("start Codex App Server: {e}"))?;
    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let child = Arc::new(Mutex::new(child));
    let done = Arc::new(AtomicBool::new(false));
    let watchdog_child = child.clone();
    let watchdog_done = done.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(12));
        if !watchdog_done.load(Ordering::Relaxed) {
            if let Ok(mut child) = watchdog_child.lock() {
                let _ = child.kill();
            }
        }
    });
    let result = (|| {
        let mut stdin = stdin.ok_or_else(|| "Codex App Server stdin unavailable".to_string())?;
        let stdout = stdout.ok_or_else(|| "Codex App Server stdout unavailable".to_string())?;
        let mut reader = BufReader::new(stdout);
        stdio_send(
            &mut stdin,
            &json!({
                "method": "initialize", "id": 0,
                "params": { "clientInfo": { "name": "episko", "title": "Episko", "version": env!("CARGO_PKG_VERSION") } }
            }),
        )?;
        let _ = stdio_response(&mut reader, 0)?;
        stdio_send(
            &mut stdin,
            &json!({ "method": "initialized", "params": {} }),
        )?;
        stdio_send(
            &mut stdin,
            &json!({ "method": method, "id": 1, "params": params }),
        )?;
        stdio_response(&mut reader, 1)
    })();
    done.store(true, Ordering::Relaxed);
    if let Ok(mut child) = child.lock() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

fn message_value(message: Message) -> Option<Value> {
    let text = match message {
        Message::Text(text) => text.to_string(),
        Message::Binary(bytes) => String::from_utf8(bytes.to_vec()).ok()?,
        _ => return None,
    };
    serde_json::from_str(&text).ok()
}

fn initialize(socket: &mut Socket) -> Result<(), String> {
    send(
        socket,
        json!({
            "method": "initialize",
            "id": 0,
            "params": {
                "clientInfo": {
                    "name": "episko",
                    "title": "Episko",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }
        }),
    )?;
    loop {
        let message = socket
            .read()
            .map_err(|e| format!("Codex App Server initialize: {e}"))?;
        let Some(value) = message_value(message) else {
            continue;
        };
        if value.get("id") == Some(&json!(0)) {
            if let Some(error) = value.get("error") {
                return Err(format!("Codex App Server rejected Episko: {error}"));
            }
            break;
        }
    }
    send(socket, json!({ "method": "initialized", "params": {} }))
}

fn set_read_timeout(socket: &mut Socket) -> Result<(), String> {
    match socket.get_mut() {
        MaybeTlsStream::Plain(stream) => stream
            .set_read_timeout(Some(Duration::from_millis(120)))
            .map_err(|e| format!("Codex App Server read timeout: {e}")),
        _ => Err("Codex loopback connection unexpectedly negotiated TLS".to_string()),
    }
}

fn emit_provider_event<R: Runtime>(
    app: &AppHandle<R>,
    session_id: &str,
    method: &str,
    params: Value,
    request_id: Option<&str>,
) {
    let _ = app.emit(
        "agent-event",
        json!({
            "sessionId": session_id,
            "provider": "codex",
            "method": method,
            "params": params,
            "requestId": request_id,
        }),
    );
}

fn message_thread_id(value: &Value) -> Option<&str> {
    value
        .pointer("/params/threadId")
        .or_else(|| value.pointer("/params/thread/id"))
        .and_then(Value::as_str)
}

fn message_parent_thread_id(value: &Value) -> Option<&str> {
    value
        .pointer("/params/thread/parentThreadId")
        .and_then(Value::as_str)
}

fn child_params(mut params: Value, child: bool) -> Value {
    if child {
        if let Some(map) = params.as_object_mut() {
            map.insert("episkoChild".to_string(), Value::Bool(true));
        }
    }
    params
}

fn register_descendant(routed: &mut HashSet<String>, value: &Value) {
    let (Some(child), Some(parent)) = (message_thread_id(value), message_parent_thread_id(value))
    else {
        return;
    };
    if routed.contains(parent) {
        routed.insert(child.to_string());
    }
}

/// `None` means the message names an unrelated thread and must be dropped. Messages
/// without a thread id are account/server events and remain routed to the pane.
fn routed_child(bound: Option<&str>, routed: &HashSet<String>, value: &Value) -> Option<bool> {
    let (Some(bound), Some(message_thread)) = (bound, message_thread_id(value)) else {
        return Some(false);
    };
    routed
        .contains(message_thread)
        .then_some(message_thread != bound)
}

/// Rolling rate-limit notifications omit unchanged fields and null out unavailable account
/// metadata, so only concrete values are folded into the last complete snapshot.
fn merge_sparse(base: &mut Value, update: &Value) {
    if update.is_null() {
        return;
    }
    match (base, update) {
        (Value::Object(base), Value::Object(update)) => {
            for (key, value) in update {
                if value.is_null() {
                    continue;
                }
                if let Some(old) = base.get_mut(key) {
                    merge_sparse(old, value);
                } else {
                    base.insert(key.clone(), value.clone());
                }
            }
        }
        (base, update) => *base = update.clone(),
    }
}

/// Only ChatGPT auth exposes a stable identity; API-key and Bedrock responses name the auth
/// kind, not the credential, so sharing those would merge unrelated accounts. Hashed so the
/// frontend can share account-wide snapshots without receiving PII.
fn account_scope(result: &Value) -> Option<String> {
    let account = result.get("account")?;
    if account.get("type").and_then(Value::as_str) != Some("chatgpt") {
        return None;
    }
    let email = account.get("email")?.as_str()?.trim();
    if email.is_empty() {
        return None;
    }
    let identity = format!("chatgpt:{email}");
    let mut hasher = DefaultHasher::new();
    identity.hash(&mut hasher);
    Some(format!("codex:{:016x}", hasher.finish()))
}

fn rate_limits_request(id: u64) -> Value {
    json!({ "method": "account/rateLimits/read", "id": id })
}

fn account_request(id: u64) -> Value {
    json!({ "method": "account/read", "id": id, "params": { "refreshToken": false } })
}

/// Forget everything derived from the previous account before re-reading identity, in-flight
/// quota reads included: their response ids must not inherit the next account's scope.
fn invalidate_account_state(
    account_read_request: &mut Option<u64>,
    rate_limit_requests: &mut HashSet<u64>,
    rate_limit_snapshot: &mut Value,
    rate_limit_scope: &mut Option<String>,
) {
    *account_read_request = None;
    rate_limit_requests.clear();
    *rate_limit_snapshot = Value::Object(serde_json::Map::new());
    *rate_limit_scope = None;
}

fn request_account_refresh(
    socket: &mut Socket,
    next_id: &mut u64,
    account_read_request: &mut Option<u64>,
    rate_limit_requests: &mut HashSet<u64>,
    rate_limit_snapshot: &mut Value,
    rate_limit_scope: &mut Option<String>,
) -> Result<(), String> {
    invalidate_account_state(
        account_read_request,
        rate_limit_requests,
        rate_limit_snapshot,
        rate_limit_scope,
    );
    let id = *next_id;
    *next_id += 1;
    send(socket, account_request(id))?;
    *account_read_request = Some(id);
    Ok(())
}

fn thread_matches(value: &Value) -> bool {
    let Some(thread) = value.pointer("/params/thread") else {
        return false;
    };
    thread.get("parentThreadId").is_none_or(Value::is_null)
}

fn approval_token(method: &str, params: &Value, serial: u64) -> String {
    let item = params
        .get("itemId")
        .and_then(Value::as_str)
        .unwrap_or("request");
    format!("codex:{serial}:{method}:{item}")
}

fn approval_response(method: &str, behavior: &str, params: &Value) -> Option<Value> {
    match (method, behavior) {
        // Leave the App Server request unanswered on this connection. The TUI owns
        // another copy and can answer it; `serverRequest/resolved` then reaches us.
        (_, "terminal") => None,
        ("item/permissions/requestApproval", "allow") => Some(json!({
            "permissions": params.get("permissions").cloned().unwrap_or_else(|| json!({})),
            "scope": "turn"
        })),
        ("item/permissions/requestApproval", _) => {
            Some(json!({ "permissions": {}, "scope": "turn" }))
        }
        (_, "allow") => Some(json!({ "decision": "accept" })),
        (_, "deny") => Some(json!({ "decision": "decline" })),
        _ => Some(json!({ "decision": "decline" })),
    }
}

fn thread_usage_request(id: u64, thread_id: &str) -> Value {
    json!({
        "method": "account/usage/read",
        "id": id,
        "params": { "threadId": thread_id }
    })
}

fn method_not_found(value: &Value) -> bool {
    value.pointer("/error/code").and_then(Value::as_i64) == Some(-32601)
        || value
            .pointer("/error/message")
            .and_then(Value::as_str)
            .is_some_and(|s| s.to_ascii_lowercase().contains("method not found"))
}

fn observer_loop<R: Runtime>(
    app: AppHandle<R>,
    session_id: String,
    mut socket: Socket,
    control: Receiver<Control>,
    mut brief: Option<Brief>,
) {
    let mut thread_id: Option<String> = None;
    let mut routed_threads: HashSet<String> = HashSet::new();
    // Request id 1 is the account read sent at startup; its response earns the first complete
    // quota read. Reload refreshes take the same route so an account switch never reuses the old scope.
    let mut account_read_request = Some(1u64);
    let mut rate_limit_requests: HashSet<u64> = HashSet::new();
    let mut rate_limit_snapshot = Value::Object(serde_json::Map::new());
    let mut rate_limit_scope: Option<String> = None;
    let mut next_id = 2u64;
    let mut resume_request: Option<u64> = None;
    // One `account/usage/read` in flight at a time: token notifications burst at turn end, and
    // an older estimate landing after a newer one would move the cost gauge backwards.
    let mut usage_request: Option<u64> = None;
    let mut usage_dirty = false;
    let mut usage_supported = true;
    let mut approval_serial = 0u64;
    let mut pending: HashMap<String, PendingApproval> = HashMap::new();
    let mut stopped = false;
    let mut brief_request: Option<(u64, Brief)> = None;

    loop {
        loop {
            match control.try_recv() {
                Ok(Control::Stop) => {
                    stopped = true;
                    break;
                }
                Ok(Control::Resolve { token, behavior }) => {
                    let Some(request) = pending.remove(&token) else {
                        continue;
                    };
                    if let Some(result) =
                        approval_response(&request.method, &behavior, &request.params)
                    {
                        if let Err(e) =
                            send(&mut socket, json!({ "id": request.id, "result": result }))
                        {
                            log::warn!("codex observer resolve failed · {session_id}: {e}");
                        }
                    }
                }
                Ok(Control::Refresh) => {
                    // One account read in flight is enough; thread and cost refreshes run alongside it.
                    if account_read_request.is_none() {
                        match request_account_refresh(
                            &mut socket,
                            &mut next_id,
                            &mut account_read_request,
                            &mut rate_limit_requests,
                            &mut rate_limit_snapshot,
                            &mut rate_limit_scope,
                        ) {
                            Ok(()) => {}
                            Err(e) => {
                                log::warn!("Codex account refresh failed · {session_id}: {e}")
                            }
                        }
                    }
                    if let Some(thread) = thread_id.as_deref() {
                        let id_num = next_id;
                        next_id += 1;
                        match send(
                            &mut socket,
                            json!({ "method": "thread/resume", "id": id_num, "params": { "threadId": thread } }),
                        ) {
                            Ok(()) => resume_request = Some(id_num),
                            Err(e) => log::warn!("Codex thread refresh failed · {session_id}: {e}"),
                        }
                        if usage_supported {
                            if usage_request.is_some() {
                                usage_dirty = true;
                            } else {
                                let usage_id = next_id;
                                next_id += 1;
                                match send(&mut socket, thread_usage_request(usage_id, thread)) {
                                    Ok(()) => usage_request = Some(usage_id),
                                    Err(e) => {
                                        log::warn!("Codex usage refresh failed · {session_id}: {e}")
                                    }
                                }
                            }
                        }
                    }
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    stopped = true;
                    break;
                }
            }
        }
        if stopped {
            break;
        }

        let message = match socket.read() {
            Ok(message) => message,
            Err(WsError::Io(e))
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                continue;
            }
            Err(WsError::ConnectionClosed | WsError::AlreadyClosed) => break,
            Err(e) => {
                log::warn!("codex observer read failed · {session_id}: {e}");
                break;
            }
        };
        let Some(value) = message_value(message) else {
            continue;
        };

        if account_read_request.is_some_and(|id| value.get("id") == Some(&json!(id))) {
            account_read_request = None;
            if let Some(result) = value.get("result") {
                rate_limit_scope = account_scope(result);
            } else if let Some(error) = value.get("error") {
                rate_limit_scope = None;
                log::warn!("Codex account identity read failed · {session_id}: {error}");
            }
            let id_num = next_id;
            next_id += 1;
            match send(&mut socket, rate_limits_request(id_num)) {
                Ok(()) => {
                    rate_limit_requests.insert(id_num);
                }
                Err(e) => log::warn!("Codex rate-limit read failed · {session_id}: {e}"),
            }
            continue;
        }

        let response_id = value.get("id").and_then(Value::as_u64);
        if response_id.is_some_and(|id| rate_limit_requests.remove(&id)) {
            if let Some(result) = value.get("result") {
                rate_limit_snapshot = result
                    .get("rateLimits")
                    .cloned()
                    .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
                let mut payload = result.clone();
                if let Some(map) = payload.as_object_mut() {
                    map.insert("episkoScope".to_string(), json!(rate_limit_scope.clone()));
                }
                emit_provider_event(
                    &app,
                    &session_id,
                    "account/rateLimits/updated",
                    payload,
                    None,
                );
            }
            continue;
        }

        if usage_request.is_some_and(|id| value.get("id") == Some(&json!(id))) {
            usage_request = None;
            if let Some(result) = value.get("result") {
                emit_provider_event(
                    &app,
                    &session_id,
                    "episko/thread/usage",
                    result.clone(),
                    None,
                );
            } else if let Some(error) = value.get("error") {
                if method_not_found(&value) {
                    // A stale CLI without this method loses the estimate, not the whole observer.
                    usage_supported = false;
                    log::debug!("Codex App Server has no thread usage estimate · {session_id}");
                } else {
                    // Auth and provider failures can heal, so the next token update tries again.
                    log::warn!("codex observer usage estimate failed · {session_id}: {error}");
                }
            }
            if usage_dirty && usage_supported {
                usage_dirty = false;
                if let Some(thread) = thread_id.as_deref() {
                    let id_num = next_id;
                    next_id += 1;
                    match send(&mut socket, thread_usage_request(id_num, thread)) {
                        Ok(()) => usage_request = Some(id_num),
                        Err(e) => {
                            log::warn!("codex observer usage refresh failed · {session_id}: {e}")
                        }
                    }
                }
            } else {
                usage_dirty = false;
            }
            continue;
        }

        // The subscription's response carries the whole thread plus model and sandbox settings;
        // forward it as a synthetic event so the adapter needn't know this observer's JSON-RPC ids.
        if resume_request.is_some_and(|id| value.get("id") == Some(&json!(id))) {
            resume_request = None;
            if let Some(result) = value.get("result") {
                emit_provider_event(
                    &app,
                    &session_id,
                    "episko/thread/resumed",
                    result.clone(),
                    None,
                );
            } else if let Some(error) = value.get("error") {
                log::warn!("Codex observer subscribe failed · {session_id}: {error}");
            }
            // Subscribed (or refused, which turn/start then says): the session starts on its brief.
            // A resume is only ever sent once a thread is bound, so the brief is never dropped here.
            if let (Some(thread), Some(b)) = (thread_id.as_deref(), brief.take()) {
                let id_num = next_id;
                next_id += 1;
                match send(&mut socket, brief_turn(id_num, thread, &b.text)) {
                    Ok(()) => brief_request = Some((id_num, b)),
                    Err(e) => log::warn!("Codex brief not sent · {session_id}: {e}"),
                }
            }
            continue;
        }

        if let Some((_, b)) = brief_request.take_if(|(id, _)| value.get("id") == Some(&json!(*id))) {
            if let Some(error) = value.get("error") {
                let message = error.get("message").and_then(Value::as_str).unwrap_or_default();
                let why = if crate::headless_codex::unknown_method(error.get("code").and_then(Value::as_i64), message) {
                    crate::headless_codex::too_old(crate::headless_codex::version(&b.bin).as_deref())
                } else {
                    format!("Codex refused the session's brief: {message}")
                };
                log::warn!("Codex brief refused · {session_id}: {error}");
                emit_provider_event(&app, &session_id, "error", json!({ "message": why }), None);
            }
            continue;
        }

        let method = value.get("method").and_then(Value::as_str).unwrap_or("");
        let mut params = value.get("params").cloned().unwrap_or(Value::Null);

        // Sign-in, sign-out and account switches invalidate both the sharing scope and the quota
        // snapshot. Supersede any account read in flight: the notification is newer evidence.
        if method == "account/updated" {
            if let Err(e) = request_account_refresh(
                &mut socket,
                &mut next_id,
                &mut account_read_request,
                &mut rate_limit_requests,
                &mut rate_limit_snapshot,
                &mut rate_limit_scope,
            ) {
                log::warn!("Codex account update refresh failed · {session_id}: {e}");
            }
            // Clear the webview's old scope now too: if auth is broken the follow-up reads may
            // never succeed, and yesterday's shareable quota would be worse than no reading.
            emit_provider_event(
                &app,
                &session_id,
                "account/rateLimits/updated",
                json!({ "rateLimits": {}, "episkoScope": null }),
                None,
            );
            continue;
        }

        // Quota notifications are sparse; publish the rolling complete view under the account
        // scope so reloads and sibling panes never replace a known window with an omitted one.
        if method == "account/rateLimits/updated" {
            // Until identity is known a notification could belong to either side of an account
            // switch; the complete read chained from account/read publishes the authoritative one.
            if account_read_request.is_some() {
                continue;
            }
            if let Some(update) = params.get("rateLimits") {
                merge_sparse(&mut rate_limit_snapshot, update);
            }
            emit_provider_event(
                &app,
                &session_id,
                method,
                json!({
                    "rateLimits": rate_limit_snapshot.clone(),
                    "episkoScope": rate_limit_scope.clone()
                }),
                None,
            );
            continue;
        }

        // Each pane owns its App Server, so its root thread is unambiguous. Never compare `cwd`:
        // App Server reports a resolved path while the launcher may keep the user's symlink
        // spelling. A later root is `/clear`; replace the route.
        if method == "thread/started" && thread_matches(&value) {
            let Some(id) = message_thread_id(&value).map(str::to_owned) else {
                continue;
            };
            if thread_id.as_deref() == Some(id.as_str()) {
                continue;
            }
            thread_id = Some(id.clone());
            routed_threads.clear();
            routed_threads.insert(id.clone());
            emit_provider_event(&app, &session_id, method, params.clone(), None);
            let id_num = next_id;
            next_id += 1;
            if let Err(e) = send(
                &mut socket,
                json!({ "method": "thread/resume", "id": id_num, "params": { "threadId": id } }),
            ) {
                log::warn!("codex observer subscribe failed · {session_id}: {e}");
            } else {
                resume_request = Some(id_num);
            }
            continue;
        }

        // A spawned thread belongs to this pane when its parent is already routed; the full
        // descendant set lets nested subagents through while unrelated top-level work stays invisible.
        if method == "thread/started" {
            register_descendant(&mut routed_threads, &value);
        }

        let Some(is_child) = routed_child(thread_id.as_deref(), &routed_threads, &value) else {
            continue;
        };
        params = child_params(params, is_child);

        if value.get("id").is_some() && method.ends_with("/requestApproval") {
            approval_serial += 1;
            let token = approval_token(method, &params, approval_serial);
            pending.insert(
                token.clone(),
                PendingApproval {
                    id: value["id"].clone(),
                    method: method.to_string(),
                    params: params.clone(),
                },
            );
            emit_provider_event(&app, &session_id, method, params, Some(&token));
            continue;
        }

        if method == "serverRequest/resolved" {
            let raw = params.get("requestId");
            let resolved: Vec<String> = pending
                .iter()
                .filter(|(_, request)| Some(&request.id) == raw)
                .map(|(token, _)| token.clone())
                .collect();
            for token in resolved {
                pending.remove(&token);
                emit_provider_event(
                    &app,
                    &session_id,
                    "episko/request/resolved",
                    json!({ "requestId": token }),
                    None,
                );
            }
            continue;
        }

        if !method.is_empty() {
            emit_provider_event(&app, &session_id, method, params, None);
            // A token event means the cumulative estimate may have changed; ask for the provider's
            // per-model reading rather than repricing one aggregate. Its USD value wins, with the
            // adapter's public-rate fallback for subscription routes that only return groups.
            if method == "thread/tokenUsage/updated" && !is_child && usage_supported {
                if usage_request.is_some() {
                    usage_dirty = true;
                } else if let Some(thread) = thread_id.as_deref() {
                    let id_num = next_id;
                    next_id += 1;
                    match send(&mut socket, thread_usage_request(id_num, thread)) {
                        Ok(()) => usage_request = Some(id_num),
                        Err(e) => {
                            log::warn!("codex observer usage read failed · {session_id}: {e}")
                        }
                    }
                }
            }
        }
    }

    // `stop_runtime` sends Stop and then kills the child, so the socket can close while this
    // thread sits in `read()` and never sees it. Drain once more before calling a deliberate
    // close a disconnect: a dropped sender means the runtime was taken away too.
    if !stopped {
        loop {
            match control.try_recv() {
                Ok(Control::Stop) | Err(TryRecvError::Disconnected) => {
                    stopped = true;
                    break;
                }
                Ok(_) => continue,
                Err(TryRecvError::Empty) => break,
            }
        }
    }

    if !stopped {
        emit_provider_event(&app, &session_id, "episko/disconnected", Value::Null, None);
        if let Some(state) = app.try_state::<AppState>() {
            if let Some(mut runtime) = state.agent_runtimes.lock().unwrap().remove(&session_id) {
                let _ = runtime.child.kill();
                let _ = runtime.child.wait();
            }
        }
    }
}

/// What a provider sidecar needs to launch. `pty.rs` knows no vendor command shape; an
/// integrated provider adds its sidecar and arguments here, an unlisted one stays terminal-only.
pub(crate) struct ProviderLaunch<'a> {
    session_id: &'a str,
    workdir: &'a str,
    bin: &'a str,
    resume: Option<&'a str>,
    mode: Option<&'a str>,
    tools: Option<crate::mcp::Grant>,
    brief: Option<&'a str>,
}

impl<'a> ProviderLaunch<'a> {
    pub(crate) fn new(
        session_id: &'a str,
        workdir: &'a str,
        bin: &'a str,
        resume: Option<&'a str>,
        mode: Option<&'a str>,
    ) -> Self {
        Self {
            session_id,
            workdir,
            bin,
            resume,
            mode,
            tools: None,
            brief: None,
        }
    }

    /// Episko's MCP server with this grant, and the first turn: honoured only by `takes_brief` providers.
    pub(crate) fn with_tools(mut self, tools: Option<crate::mcp::Grant>, brief: Option<&'a str>) -> Self {
        self.tools = tools;
        self.brief = brief;
        self
    }
}

/// Whether a provider takes Episko's MCP server and a first turn at spawn (manifest `episko-tools`).
pub(crate) fn takes_brief(provider: &str) -> bool {
    provider == "codex"
}

/// What a session started on a brief is told first, and the binary to name a too-old version of.
struct Brief {
    text: String,
    bin: String,
}

fn brief_turn(id: u64, thread: &str, text: &str) -> Value {
    json!({ "method": "turn/start", "id": id, "params": { "threadId": thread, "input": [{ "type": "text", "text": text }] } })
}

/// The arguments and extra environment a provider's TUI starts with.
#[derive(Default)]
pub(crate) struct ProviderStart {
    pub(crate) args: Vec<String>,
    pub(crate) env: Vec<(String, String)>,
}

/// Codex uses a sidecar, Antigravity uses per-launch `--settings` + loopback POSTs, and
/// agent-protocol providers come from the vendored manifest; anything else is terminal-only.
pub(crate) fn start_provider(
    provider: &str,
    app: AppHandle,
    state: &AppState,
    launch: ProviderLaunch<'_>,
) -> Result<ProviderStart, String> {
    match provider {
        "codex" => {
            let port = state.port.load(Ordering::Relaxed);
            let mcp = launch.tools.map(|g| crate::mcp::codex_mcp(state, port, launch.session_id, g)).transpose()?;
            let brief = launch.brief.map(|text| Brief { text: text.to_string(), bin: launch.bin.to_string() });
            let endpoint = start_codex(app, state, launch.session_id, launch.workdir, launch.bin, mcp.as_ref(), brief)
                .inspect_err(|_| crate::mcp::forget_session(state, launch.session_id))?;
            Ok(ProviderStart {
                args: codex_launch_args(&endpoint, launch.workdir, launch.resume, launch.mode),
                env: Vec::new(),
            })
        }
        "antigravity" => start_antigravity(state, launch.session_id, launch.resume, launch.mode),
        _ => {
            let port = state.port.load(Ordering::Relaxed);
            Ok(crate::protocol::prepare(state, provider, port, launch.session_id, launch.mode)?
                .unwrap_or_default())
        }
    }
}

/// Whitelist from Episko's Antigravity policy ids to `--mode`; unknown ids fall back to agy's settings.
fn antigravity_permission_args(mode: Option<&str>) -> &'static [&'static str] {
    match mode.map(str::trim) {
        None | Some("") | Some("default") => &[],
        Some("accept-edits") => &["--mode", "accept-edits"],
        Some("auto") => &["--mode", "auto"],
        Some("plan") => &["--mode", "plan"],
        Some(other) => {
            log::warn!("ignoring unknown Antigravity permission mode {other:?} — using settings");
            &[]
        }
    }
}

fn antigravity_statusline_settings() -> String {
    #[cfg(windows)]
    // Unverified on Windows: mirrors telemetry.rs's System32 curl form with cmd env expansion.
    let cmd = r#"C:/Windows/System32/curl.exe -s -o NUL --noproxy 127.0.0.1 --max-time 1 -X POST "%EPISKO_URL%&kind=status" -H @"%EPISKO_AUTH%" --data-binary @-"#;
    // The header comes from a file: a token on curl's command line is readable to every user via `ps`.
    #[cfg(not(windows))]
    let cmd = r#"/usr/bin/curl -s -o /dev/null --noproxy 127.0.0.1 --max-time 1 -X POST "$EPISKO_URL&kind=status" -H @"$EPISKO_AUTH" --data-binary @-"#;
    json!({
        "statusLine": {
            "type": "command",
            "command": cmd,
            "stack_with_default": true,
        }
    })
    .to_string()
}

fn antigravity_launch_args(resume: Option<&str>, mode: Option<&str>) -> Vec<String> {
    let mut args = antigravity_permission_args(mode)
        .iter()
        .map(|arg| (*arg).to_string())
        .collect::<Vec<_>>();
    if let Some(conv) = resume.map(str::trim).filter(|s| !s.is_empty()) {
        args.extend(["--conversation".to_string(), conv.to_string()]);
    }
    args.extend(["--settings".to_string(), antigravity_statusline_settings()]);
    args
}

pub(crate) fn start_antigravity(
    state: &AppState,
    session_id: &str,
    resume: Option<&str>,
    mode: Option<&str>,
) -> Result<ProviderStart, String> {
    if !crate::protocol::valid_id(session_id) {
        return Err(format!("not a valid session id: {session_id}"));
    }
    let port = state.port.load(Ordering::Relaxed);
    let token = crate::protocol::mint_token(state, session_id, "antigravity")?;
    // In the pane's launch folder, which `forget_session` deletes with the token.
    let auth = write_auth_header(&crate::protocol::launch_dir(session_id), &token)
        .inspect_err(|_| crate::protocol::forget_session(state, session_id))?;
    let env = vec![
        (
            "EPISKO_URL".to_string(),
            format!("http://127.0.0.1:{port}/agy?sid={session_id}"),
        ),
        ("EPISKO_AUTH".to_string(), auth.to_string_lossy().to_string()),
    ];
    log::info!("antigravity · {session_id} · statusLine on 127.0.0.1:{port}");
    Ok(ProviderStart {
        args: antigravity_launch_args(resume, mode),
        env,
    })
}

/// curl's `-H @file` form of the bearer header, readable by this user only.
fn write_auth_header(dir: &std::path::Path, token: &str) -> Result<std::path::PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("create launch folder: {e}"))?;
    let path = dir.join("auth.header");
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&path).map_err(|e| format!("write auth header: {e}"))?;
    writeln!(file, "Authorization: Bearer {token}").map_err(|e| format!("write auth header: {e}"))?;
    Ok(path)
}

fn antigravity_account_scope(email: &str) -> Option<String> {
    let trimmed = email.trim();
    if trimmed.is_empty() {
        return None;
    }
    let identity = format!("antigravity:{trimmed}");
    let mut hasher = DefaultHasher::new();
    identity.hash(&mut hasher);
    Some(format!("antigravity:{:016x}", hasher.finish()))
}

/// Remove `email` before emitting to the webview and replace it with an opaque, stable scope.
fn scrub_antigravity_payload(value: &mut Value) {
    let Some(map) = value.as_object_mut() else {
        return;
    };
    map.remove("accountScope"); // ours to derive, never the payload's to claim
    if let Some(email_val) = map.remove("email") {
        if let Some(scope) = email_val.as_str().and_then(antigravity_account_scope) {
            map.insert("accountScope".to_string(), Value::String(scope));
        }
    }
}

/// `POST /agy?sid=<pane>&kind=status|hook` with `Authorization: Bearer <token>`.
/// Never logs a body; strips `email` before emitting `agent-event`.
pub(crate) fn handle_antigravity<R: Runtime>(
    mut request: tiny_http::Request,
    url: &str,
    app: &AppHandle<R>,
) {
    let sid = crate::telemetry::query_param(url, "sid").unwrap_or_default();
    let kind = crate::telemetry::query_param(url, "kind").unwrap_or_default();
    let presented = crate::telemetry::header_value(&request, "Authorization")
        .and_then(|v| v.strip_prefix("Bearer ").map(str::to_string))
        .unwrap_or_default();
    let authorized = crate::protocol::authorize_token(&app.state::<AppState>(), &sid, &presented)
        .is_some_and(|p| p == "antigravity");
    if !authorized {
        log::debug!("antigravity: 401 for sid {}", sid.get(..8).unwrap_or(&sid));
        return crate::protocol::respond(request, 401, "unknown session or token");
    }
    if kind != "status" && kind != "hook" {
        return crate::protocol::respond(request, 400, "kind must be status or hook");
    }
    let body = match crate::protocol::read_body(&mut request) {
        Ok(body) => body,
        Err((status, why)) => {
            log::warn!("antigravity: POST refused: {why}");
            return crate::protocol::respond(request, status, why);
        }
    };
    let mut value = match serde_json::from_str::<Value>(&body) {
        Ok(v) if v.is_object() => v,
        _ => return crate::protocol::respond(request, 400, "body must be a JSON object"),
    };
    scrub_antigravity_payload(&mut value);
    let _ = app.emit(
        "agent-event",
        json!({
            "sessionId": sid,
            "provider": "antigravity",
            "method": kind,
            "params": value,
            "requestId": Value::Null,
        }),
    );
    crate::protocol::respond(request, 204, "");
}

const AGY_PLUGIN_NAME: &str = "episko";
const AGY_PLUGIN_JSON: &str = include_str!("../integrations/antigravity-plugin/plugin.json");
const AGY_HOOKS_JSON: &str = include_str!("../integrations/antigravity-plugin/hooks.json");
const AGY_HOOK_SH: &str = include_str!("../integrations/antigravity-plugin/hook.sh");

fn agy_command(bin: &str) -> Command {
    let mut cmd = process_command(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.env("PATH", crate::platform::augmented_path())
        .stdin(Stdio::null());
    cmd
}

/// `agy plugin list --json` (1.5.20): `[{"name", "enabled", "version", "source", "path", "hooks"}]`.
/// A disabled copy runs no hooks and an older one may speak an older contract, so both count as
/// absent, and switching the row on reinstalls this build's.
fn parse_agy_plugin_list(raw: &str) -> Result<bool, String> {
    let list: Vec<Value> = serde_json::from_str(raw.trim())
        .map_err(|e| format!("parse `agy plugin list --json`: {e}"))?;
    let bundled = serde_json::from_str::<Value>(AGY_PLUGIN_JSON)
        .ok()
        .and_then(|v| v.get("version").and_then(Value::as_str).map(str::to_string));
    Ok(list.iter().any(|p| {
        p.get("name").and_then(Value::as_str) == Some(AGY_PLUGIN_NAME)
            && p.get("enabled").and_then(Value::as_bool) != Some(false)
            && p.get("version").and_then(Value::as_str) == bundled.as_deref()
    }))
}

/// The list answers in ~60 ms; every launch waits on the one at startup, so it gets no more than this.
const AGY_PROBE: Duration = Duration::from_secs(3);
const AGY_PLUGIN_OP: Duration = Duration::from_secs(60);

/// How long the pipes may stay open after a clean exit: something it left running can hold them.
const PIPE_GRACE: Duration = Duration::from_secs(2);

/// Ends a child and what it started: `agy` may be a wrapper or a `.cmd` shim, whose real process
/// would otherwise live on and hold the pipes.
pub(crate) fn kill_tree(child: &mut std::process::Child) {
    let pid = child.id();
    #[cfg(unix)]
    let _ = crate::platform::sys_command("kill").args(["-9", &format!("-{pid}")]).stderr(Stdio::null()).status();
    #[cfg(windows)]
    let _ = crate::platform::sys_command("taskkill").args(["/F", "/T", "/PID", &pid.to_string()]).output();
    let _ = child.kill();
    let _ = child.wait();
}

/// `Command::output` with a deadline. Both pipes drain on their own threads, or a full one would
/// stall the child.
pub(crate) fn output_within(mut cmd: Command, what: &str, limit: Duration) -> Result<std::process::Output, String> {
    fn drain(pipe: Option<impl Read + Send + 'static>) -> std::sync::mpsc::Receiver<Vec<u8>> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut p) = pipe {
                let _ = p.read_to_end(&mut buf);
            }
            let _ = tx.send(buf);
        });
        rx
    }
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0); // so `kill_tree` reaches all of it
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("run `{what}`: {e}"))?;
    let (out, err) = (drain(child.stdout.take()), drain(child.stderr.take()));
    let deadline = std::time::Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            Ok(None) => {
                kill_tree(&mut child);
                return Err(format!("`{what}` gave no answer within {}s", limit.as_secs_f32()));
            }
            Err(e) => {
                kill_tree(&mut child);
                return Err(format!("wait for `{what}`: {e}"));
            }
        }
    };
    let until = std::time::Instant::now() + PIPE_GRACE;
    let rest = |rx: std::sync::mpsc::Receiver<Vec<u8>>| {
        rx.recv_timeout(until.saturating_duration_since(std::time::Instant::now())).unwrap_or_default()
    };
    Ok(std::process::Output { status, stdout: rest(out), stderr: rest(err) })
}

fn agy_plugin_installed(bin: &str) -> Result<bool, String> {
    let mut cmd = agy_command(bin);
    cmd.args(["plugin", "list", "--json"]);
    let out = output_within(cmd, "agy plugin list --json", AGY_PROBE)?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("`agy plugin list --json` exited with {}", out.status)
        } else {
            err
        });
    }
    parse_agy_plugin_list(&String::from_utf8_lossy(&out.stdout))
}

pub(crate) fn write_agy_plugin_dir(dir: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("create plugin dir: {e}"))?;
    std::fs::write(dir.join("plugin.json"), AGY_PLUGIN_JSON)
        .map_err(|e| format!("write plugin.json: {e}"))?;
    std::fs::write(dir.join("hooks.json"), AGY_HOOKS_JSON)
        .map_err(|e| format!("write hooks.json: {e}"))?;
    let hook = dir.join("hook.sh");
    std::fs::write(&hook, AGY_HOOK_SH).map_err(|e| format!("write hook.sh: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("chmod hook.sh: {e}"))?;
    }
    Ok(())
}

fn drop_activity_if_uninstalled(
    provider: &str,
    plugin_installed: bool,
    capabilities: &mut Vec<String>,
) {
    if provider == "antigravity" && !plugin_installed {
        capabilities.retain(|c| c != "activity");
    }
}

/// Without the opt-in hooks plugin, Antigravity reports no tool or file activity; drop the
/// capability so the inspector shows its unsupported fallback rather than an empty list.
pub(crate) fn adjust_capabilities(
    provider: &str,
    bin: Option<&str>,
    capabilities: &mut Vec<String>,
) {
    if provider != "antigravity" {
        return;
    }
    // Never shell out to the host `agy` CLI during unit tests.
    #[cfg(test)]
    let installed = {
        let _ = bin;
        false
    };
    #[cfg(not(test))]
    // The plugin's hook is a POSIX script, so on Windows an enabled copy still reports nothing.
    let installed = !cfg!(windows)
        && bin.is_some_and(|b| {
            agy_plugin_installed(b).unwrap_or_else(|e| {
                log::warn!("antigravity: plugin probe failed, tools and files off: {e}");
                false
            })
        });
    drop_activity_if_uninstalled(provider, installed, capabilities);
}

#[tauri::command(async)]
pub(crate) fn antigravity_plugin_status() -> Result<bool, String> {
    let Some(bin) = crate::pty::resolve_cli("agy") else {
        return Ok(false);
    };
    agy_plugin_installed(&bin)
}

#[tauri::command(async)]
pub(crate) fn antigravity_plugin_install(app: AppHandle) -> Result<(), String> {
    // agy runs a plugin hook through `cmd /c` there, and the hook is a POSIX script.
    if cfg!(windows) {
        return Err("The Episko plugin for Antigravity CLI runs on macOS and Linux only".into());
    }
    let bin = crate::pty::resolve_cli("agy")
        .ok_or_else(|| "Antigravity CLI isn't installed".to_string())?;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app data dir: {e}"))?
        .join("antigravity-plugin");
    write_agy_plugin_dir(&dir)?;

    let mut cmd = agy_command(&bin);
    cmd.args(["plugin", "validate"]).arg(&dir).arg("--json");
    let validate = output_within(cmd, "agy plugin validate", AGY_PLUGIN_OP)?;
    let val_stdout = String::from_utf8_lossy(&validate.stdout);
    let json_invalid = serde_json::from_str::<Value>(val_stdout.trim())
        .ok()
        .and_then(|v| v.get("valid").and_then(Value::as_bool))
        == Some(false);
    if !validate.status.success() || json_invalid {
        let detail = String::from_utf8_lossy(&validate.stderr).trim().to_string();
        let fallback = val_stdout.trim().to_string();
        return Err(if !detail.is_empty() {
            format!("plugin validation failed: {detail}")
        } else if !fallback.is_empty() {
            format!("plugin validation failed: {fallback}")
        } else {
            format!("plugin validation exited with {}", validate.status)
        });
    }

    let mut cmd = agy_command(&bin);
    cmd.args(["plugin", "install"]).arg(&dir);
    let install = output_within(cmd, "agy plugin install", AGY_PLUGIN_OP)?;
    if !install.status.success() {
        let detail = String::from_utf8_lossy(&install.stderr).trim().to_string();
        return Err(if detail.is_empty() {
            format!("`agy plugin install` exited with {}", install.status)
        } else {
            detail
        });
    }
    // A reinstall over a disabled copy leaves it disabled (agy 1.5.20), so switch it on explicitly.
    let mut cmd = agy_command(&bin);
    cmd.args(["plugin", "enable", AGY_PLUGIN_NAME]);
    let enable = output_within(cmd, "agy plugin enable", AGY_PLUGIN_OP)?;
    if !enable.status.success() {
        let detail = String::from_utf8_lossy(&enable.stderr).trim().to_string();
        return Err(if detail.is_empty() {
            format!("`agy plugin enable` exited with {}", enable.status)
        } else {
            detail
        });
    }
    log::info!("antigravity: installed episko plugin from {}", dir.display());
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn antigravity_plugin_uninstall() -> Result<(), String> {
    let bin = crate::pty::resolve_cli("agy")
        .ok_or_else(|| "Antigravity CLI isn't installed".to_string())?;
    let mut cmd = agy_command(&bin);
    cmd.args(["plugin", "uninstall", AGY_PLUGIN_NAME]);
    let out = output_within(cmd, "agy plugin uninstall", AGY_PLUGIN_OP)?;
    if !out.status.success() {
        let detail = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if detail.is_empty() {
            format!("`agy plugin uninstall` exited with {}", out.status)
        } else {
            detail
        });
    }
    log::info!("antigravity: uninstalled episko plugin");
    Ok(())
}

/// Whitelist from Episko's Codex policy ids to CLI primitives; the mode string itself never
/// becomes an argument (the same boundary as Claude's `permission_mode_arg`), and an unknown
/// id degrades to Codex's own config rather than failing every launch.
fn codex_permission_args(mode: Option<&str>) -> &'static [&'static str] {
    match mode.map(str::trim) {
        None | Some("") | Some("default") => &[],
        Some("on-request") => &["--ask-for-approval", "on-request"],
        // Sessions without a project: every command asks and every write needs an approval,
        // whatever config.toml's sandbox_mode says (on-request alone defers to it).
        Some("ask") => &["--ask-for-approval", "untrusted", "--sandbox", "read-only"],
        Some("read-only") => &["--ask-for-approval", "never", "--sandbox", "read-only"],
        // The old full-auto: no approval pauses, but writes stay inside the workspace sandbox.
        Some("auto") => &[
            "--ask-for-approval",
            "never",
            "--sandbox",
            "workspace-write",
        ],
        Some("bypass") => &["--dangerously-bypass-approvals-and-sandbox"],
        Some(other) => {
            log::warn!("ignoring unknown Codex permission mode {other:?} — using config");
            &[]
        }
    }
}

/// The mode a provider's launch gets: in the home folder Codex always asks, mirroring Claude's
/// `launch_mode`, so a bypass, auto or the config default never reaches its argv there.
pub(crate) fn agent_launch_mode<'m>(
    provider: &str,
    workdir: &str,
    mode: Option<&'m str>,
) -> Option<&'m str> {
    if provider == "codex" && crate::pty::is_loose(workdir) {
        return Some("ask");
    }
    mode
}

fn codex_launch_args(
    endpoint: &str,
    workdir: &str,
    resume: Option<&str>,
    mode: Option<&str>,
) -> Vec<String> {
    let mut args = codex_permission_args(mode)
        .iter()
        .map(|arg| (*arg).to_string())
        .collect::<Vec<_>>();
    args.extend([
        "--remote".to_string(),
        endpoint.to_string(),
        "-C".to_string(),
        workdir.to_string(),
    ]);
    if let Some(thread) = resume {
        args.extend(["resume".to_string(), thread.to_string()]);
    }
    args
}

/// The App Server runs the agent, so it, not the TUI, is the MCP client: the overrides go on it,
/// and the token in its environment.
fn app_server_command(bin: &str, workdir: &str, endpoint: &str, mcp: Option<&crate::mcp::CodexMcp>) -> Command {
    let mut command = process_command(bin);
    command.args(["app-server", "--listen", endpoint]);
    if let Some(m) = mcp {
        command.args(&m.args).env(crate::mcp::CODEX_TOKEN_ENV, &m.token);
    }
    command.current_dir(workdir).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    command
}

/// The first 8 KB of the App Server's stderr, read to the end so a chatty server never blocks on it.
fn stderr_head(pipe: Option<std::process::ChildStderr>) -> Arc<Mutex<String>> {
    let head = Arc::new(Mutex::new(String::new()));
    let keep = head.clone();
    if let Some(mut pipe) = pipe {
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n @ 1..) = pipe.read(&mut buf) {
                let mut h = keep.lock().unwrap();
                if h.len() < 8192 {
                    h.push_str(&String::from_utf8_lossy(&buf[..n]));
                }
            }
        });
    }
    head
}

/// An App Server that would not start: one refusing a flag Episko sends is a Codex too old, by name.
fn startup_failure(status: &str, stderr: &str, bin: &str) -> String {
    if crate::headless_codex::refused_flag(stderr) {
        return crate::headless_codex::too_old(crate::headless_codex::version(bin).as_deref());
    }
    match stderr.lines().rev().map(str::trim).find(|l| !l.is_empty()) {
        Some(last) => format!("Codex App Server exited during startup ({status}): {last}"),
        None => format!("Codex App Server exited during startup ({status})"),
    }
}

/// Start the loopback App Server and Episko observer. The returned endpoint is passed
/// to the real Codex TUI; both clients then share the same thread and approvals.
fn start_codex(
    app: AppHandle,
    state: &AppState,
    session_id: &str,
    workdir: &str,
    codex_bin: &str,
    mcp: Option<&crate::mcp::CodexMcp>,
    brief: Option<Brief>,
) -> Result<String, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("reserve Codex App Server port: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    drop(listener);
    let endpoint = format!("ws://127.0.0.1:{port}");

    let mut command = app_server_command(codex_bin, workdir, &endpoint, mcp);
    let mut child = command
        .spawn()
        .map_err(|e| format!("start Codex App Server: {e}"))?;
    let said = stderr_head(child.stderr.take());
    // The app server, not the TUI, runs the agent's commands, so it is what must yield.
    state.pane_priority.adopt(session_id, Some(child.id()));

    let mut last_error = String::new();
    let mut socket = None;
    for _ in 0..60 {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            std::thread::sleep(PIPE_GRACE / 4); // its last words, still on their way through the pipe
            return Err(startup_failure(&status.to_string(), &said.lock().unwrap(), codex_bin));
        }
        match connect(endpoint.as_str()) {
            Ok((connected, _)) => {
                socket = Some(connected);
                break;
            }
            Err(e) => last_error = e.to_string(),
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let Some(mut socket) = socket else {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!(
            "Codex App Server did not become ready: {last_error}"
        ));
    };
    if let Err(e) = initialize(&mut socket)
        .and_then(|()| send(&mut socket, account_request(1)))
        .and_then(|()| set_read_timeout(&mut socket))
    {
        let _ = child.kill();
        let _ = child.wait();
        return Err(e);
    }

    let (control_tx, control_rx) = mpsc::channel();
    state.agent_runtimes.lock().unwrap().insert(
        session_id.to_string(),
        AgentRuntime {
            child,
            control: control_tx,
        },
    );
    let sid = session_id.to_string();
    std::thread::spawn(move || observer_loop(app, sid, socket, control_rx, brief));
    log::info!("codex app-server · {session_id} · {endpoint}");
    Ok(endpoint)
}

/// The provider sidecar's pid: part of its pane, so a pane's end counts it as a root.
pub(crate) fn runtime_pid(state: &AppState, session_id: &str) -> Option<u32> {
    state.agent_runtimes.lock().unwrap().get(session_id).map(|r| r.child.id())
}

pub(crate) fn stop_runtime(state: &AppState, session_id: &str) {
    let Some(mut runtime) = state.agent_runtimes.lock().unwrap().remove(session_id) else {
        return;
    };
    let _ = runtime.control.send(Control::Stop);
    let _ = runtime.child.kill();
    let _ = runtime.child.wait();
}

#[tauri::command]
pub(crate) fn resolve_agent_request(
    state: State<AppState>,
    session_id: String,
    request_id: String,
    behavior: String,
) -> Result<(), String> {
    let control = state
        .agent_runtimes
        .lock()
        .unwrap()
        .get(&session_id)
        .map(|runtime| runtime.control.clone())
        .ok_or_else(|| format!("no integrated agent runtime for {session_id}"))?;
    control
        .send(Control::Resolve {
            token: request_id,
            behavior,
        })
        .map_err(|_| "agent observer has stopped".to_string())
}

/// Re-publish provider state that may have changed while the webview was absent: the PTY and
/// observer survive a reload, so orphan adoption asks the live control plane for a fresh snapshot.
#[tauri::command]
pub(crate) fn refresh_agent_state(
    state: State<AppState>,
    session_id: String,
) -> Result<(), String> {
    let control = state
        .agent_runtimes
        .lock()
        .unwrap()
        .get(&session_id)
        .map(|runtime| runtime.control.clone())
        .ok_or_else(|| format!("no integrated agent runtime for {session_id}"))?;
    control
        .send(Control::Refresh)
        .map_err(|_| "agent observer has stopped".to_string())
}

/// Provider history through its public control plane, never its private on-disk rollout
/// format: either the recent list or one thread with turns populated.
#[tauri::command]
pub(crate) async fn agent_history(
    provider: String,
    thread_id: Option<String>,
    limit: usize,
) -> Result<Value, String> {
    if provider != "codex" {
        return Err(format!("history is not integrated for {provider}"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(id) = thread_id {
            codex_stdio_request(
                "thread/read",
                json!({ "threadId": id, "includeTurns": true }),
            )
        } else {
            let mut result = codex_stdio_request(
                "thread/list",
                json!({
                    "limit": limit, "sortKey": "updated_at", "sortDirection": "desc"
                }),
            )?;
            if let Some(rows) = result.get_mut("data").and_then(Value::as_array_mut) {
                for row in rows {
                    let cwd = row
                        .get("cwd")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    row["episkoExists"] = json!(std::path::Path::new(&cwd).is_dir());
                    row["episkoRepoRoot"] = json!(crate::git::repo_root_of(&cwd));
                    let bytes = row
                        .get("path")
                        .and_then(Value::as_str)
                        .and_then(|p| std::fs::metadata(p).ok())
                        .map(|m| m.len())
                        .unwrap_or(0);
                    row["episkoBytes"] = json!(bytes);
                }
            }
            Ok(result)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claims_top_level_threads_without_requiring_a_byte_identical_cwd() {
        let top = json!({ "params": { "thread": { "id": "t", "cwd": "/work", "parentThreadId": null } } });
        let child =
            json!({ "params": { "thread": { "id": "c", "cwd": "/work", "parentThreadId": "t" } } });
        assert!(thread_matches(&top));
        assert!(!thread_matches(&child));
    }

    #[test]
    fn maps_episko_permission_verbs_to_each_app_server_response_shape() {
        let params = json!({ "permissions": { "network": { "enabled": true } } });
        assert_eq!(
            approval_response("item/commandExecution/requestApproval", "allow", &params),
            Some(json!({ "decision": "accept" }))
        );
        assert_eq!(
            approval_response("item/fileChange/requestApproval", "deny", &params),
            Some(json!({ "decision": "decline" }))
        );
        assert_eq!(
            approval_response("item/permissions/requestApproval", "allow", &params),
            Some(json!({
                "permissions": { "network": { "enabled": true } }, "scope": "turn"
            }))
        );
        assert_eq!(
            approval_response("item/permissions/requestApproval", "deny", &params),
            Some(json!({ "permissions": {}, "scope": "turn" }))
        );
        assert_eq!(
            approval_response("item/commandExecution/requestApproval", "terminal", &params),
            None
        );
    }

    #[test]
    fn approval_tokens_are_opaque_and_unique_even_for_one_item() {
        let p = json!({ "itemId": "call-1" });
        assert_ne!(
            approval_token("item/commandExecution/requestApproval", &p, 1),
            approval_token("item/commandExecution/requestApproval", &p, 2)
        );
    }

    #[test]
    fn sparse_rate_limits_preserve_omitted_and_null_fields() {
        let mut complete = json!({
            "primary": { "usedPercent": 12, "resetsAt": 100 },
            "secondary": { "usedPercent": 34, "resetsAt": 200 }
        });
        merge_sparse(
            &mut complete,
            &json!({
                "primary": { "usedPercent": 20, "resetsAt": null },
                "credits": { "balance": 4 }
            }),
        );
        assert_eq!(
            complete,
            json!({
                "primary": { "usedPercent": 20, "resetsAt": 100 },
                "secondary": { "usedPercent": 34, "resetsAt": 200 },
                "credits": { "balance": 4 }
            })
        );
    }

    #[test]
    fn account_scopes_are_opaque_stable_and_distinct() {
        let a = json!({ "account": { "type": "chatgpt", "email": "a@example.com" } });
        let b = json!({ "account": { "type": "chatgpt", "email": "b@example.com" } });
        let a_scope = account_scope(&a).unwrap();
        assert_eq!(account_scope(&a), Some(a_scope.clone()));
        assert_ne!(account_scope(&b), Some(a_scope.clone()));
        assert!(a_scope.starts_with("codex:"));
        assert!(!a_scope.contains("example.com"));
        assert_eq!(account_scope(&json!({ "account": null })), None);
        assert_eq!(account_scope(&json!({ "account": { "type": "apiKey" } })), None);
        assert_eq!(
            account_scope(&json!({ "account": { "type": "chatgpt", "email": null } })),
            None
        );
        assert_eq!(
            account_scope(&json!({ "account": { "type": "chatgpt", "email": "  " } })),
            None
        );
    }

    #[test]
    fn account_updates_invalidate_identity_and_every_old_quota_read() {
        let mut account_request = Some(8);
        let mut rate_requests = HashSet::from([9, 10]);
        let mut snapshot = json!({ "primary": { "usedPercent": 42 } });
        let mut scope = Some("codex:old".to_string());
        invalidate_account_state(
            &mut account_request,
            &mut rate_requests,
            &mut snapshot,
            &mut scope,
        );
        assert_eq!(account_request, None);
        assert!(rate_requests.is_empty());
        assert_eq!(snapshot, json!({}));
        assert_eq!(scope, None);
    }

    #[test]
    fn routes_nested_descendants_but_not_unrelated_threads() {
        let mut routed = HashSet::from(["parent".to_string()]);
        let child = json!({ "params": { "thread": {
            "id": "child", "parentThreadId": "parent"
        } } });
        register_descendant(&mut routed, &child);
        assert_eq!(routed_child(Some("parent"), &routed, &child), Some(true));

        let grandchild = json!({ "params": { "thread": {
            "id": "grandchild", "parentThreadId": "child"
        } } });
        register_descendant(&mut routed, &grandchild);
        assert_eq!(
            routed_child(Some("parent"), &routed, &grandchild),
            Some(true)
        );

        let unrelated = json!({ "params": { "threadId": "other" } });
        assert_eq!(routed_child(Some("parent"), &routed, &unrelated), None);
        assert_eq!(
            routed_child(Some("parent"), &routed, &json!({ "params": {} })),
            Some(false)
        );
        assert_eq!(
            child_params(json!({ "threadId": "child" }), true),
            json!({ "threadId": "child", "episkoChild": true })
        );
    }

    #[test]
    fn requests_the_provider_owned_estimate_for_one_thread() {
        assert_eq!(
            thread_usage_request(7, "thread-1"),
            json!({
                "method": "account/usage/read",
                "id": 7,
                "params": { "threadId": "thread-1" }
            })
        );
    }

    #[test]
    fn only_an_unknown_method_permanently_disables_the_optional_estimate() {
        assert!(method_not_found(
            &json!({ "error": { "code": -32601, "message": "nope" } })
        ));
        assert!(method_not_found(
            &json!({ "error": { "code": 500, "message": "Method not found: account/usage/read" } })
        ));
        assert!(!method_not_found(
            &json!({ "error": { "code": 401, "message": "sign in again" } })
        ));
    }

    #[test]
    fn codex_launch_policies_are_whitelisted_and_precede_resume() {
        assert_eq!(codex_permission_args(None), &[] as &[&str]);
        assert_eq!(codex_permission_args(Some("default")), &[] as &[&str]);
        assert_eq!(
            codex_permission_args(Some("on-request")),
            &["--ask-for-approval", "on-request"]
        );
        assert_eq!(
            codex_permission_args(Some("auto")),
            &[
                "--ask-for-approval",
                "never",
                "--sandbox",
                "workspace-write"
            ]
        );
        assert_eq!(
            codex_permission_args(Some("read-only")),
            &["--ask-for-approval", "never", "--sandbox", "read-only"]
        );
        assert_eq!(
            codex_permission_args(Some("ask")),
            &["--ask-for-approval", "untrusted", "--sandbox", "read-only"]
        );
        assert_eq!(
            codex_permission_args(Some("bypass")),
            &["--dangerously-bypass-approvals-and-sandbox"]
        );
        for hostile in ["auto; rm -rf /", "--yolo", "$(id)", "AUTO"] {
            assert!(codex_permission_args(Some(hostile)).is_empty());
        }

        assert_eq!(
            codex_launch_args("ws://127.0.0.1:9", "/work", Some("thread-1"), Some("auto")),
            [
                "--ask-for-approval",
                "never",
                "--sandbox",
                "workspace-write",
                "--remote",
                "ws://127.0.0.1:9",
                "-C",
                "/work",
                "resume",
                "thread-1",
            ]
        );
    }

    /// In the home folder no mode reaches Codex's argv but the asking one; a project keeps its own.
    #[test]
    fn the_app_server_gets_episkos_mcp_server_and_the_token_only_in_its_env() {
        let mcp = crate::mcp::CodexMcp { args: vec!["-c".into(), "mcp_servers.episko.url='http://x'".into()], token: "f00d".repeat(8) };
        let cmd = app_server_command("codex.exe", ".", "ws://127.0.0.1:9", Some(&mcp));
        let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(args, ["app-server", "--listen", "ws://127.0.0.1:9", "-c", "mcp_servers.episko.url='http://x'"]);
        assert!(!args.iter().any(|a| a.contains(&mcp.token)));
        // The proxy variables every network child gets stand beside it (./proxy).
        let has = |cmd: &Command, what: &str| cmd.get_envs().filter(|(k, v)| *k == what || v.is_some_and(|v| *v == *mcp.token)).count();
        assert_eq!(has(&cmd, crate::mcp::CODEX_TOKEN_ENV), 1);
        let bare = app_server_command("codex.exe", ".", "ws://127.0.0.1:9", None);
        assert_eq!(bare.get_args().count(), 3, "tools off: no server, no token");
        assert_eq!(has(&bare, crate::mcp::CODEX_TOKEN_ENV), 0);
        assert!(takes_brief("codex") && !takes_brief("antigravity") && !takes_brief("opencode"));
    }

    /// npm's shim under `C:\Program Files` or a spaced user name, with the Fleet agent's prose in argv.
    #[cfg(windows)]
    #[test]
    fn a_shim_in_a_spaced_folder_takes_a_spaced_argument() {
        let bin = crate::testutil::scratch_dir().join("with space").join("codex.cmd");
        std::fs::create_dir_all(bin.parent().unwrap()).unwrap();
        std::fs::write(&bin, "@echo off\r\necho %*\r\n").unwrap();
        let mcp = crate::mcp::CodexMcp { args: vec!["developer_instructions='''you look after (all) it, then ask & wait'''".into()], token: String::new() };
        let out = app_server_command(&bin.to_string_lossy(), ".", "ws://127.0.0.1:9", Some(&mcp)).stdout(Stdio::piped()).output().unwrap();
        let said = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success() && said.contains("look after (all) it, then ask & wait'''"), "{said}{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn an_app_server_refusing_a_flag_names_a_codex_too_old() {
        let old = startup_failure("exit code: 2", "error: unexpected argument '--listen' found\n\nUsage: codex app-server", "episko-no-such-codex");
        assert_eq!(old, crate::headless_codex::too_old(None));
        let other = startup_failure("exit code: 1", "\nError: not logged in\n\n", "episko-no-such-codex");
        assert_eq!(other, "Codex App Server exited during startup (exit code: 1): Error: not logged in");
        assert_eq!(startup_failure("exit code: 1", "", "x"), "Codex App Server exited during startup (exit code: 1)");
    }

    /// A scripted App Server on the observer's websocket: it starts the pane's root thread, answers
    /// the subscription and the turn with `turn_reply`. Every request it saw, and what was emitted.
    fn run_brief(brief: Option<&str>, turn_reply: Value) -> (Vec<Value>, Vec<Value>) {
        use tauri::Listener;
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let endpoint = format!("ws://{}", listener.local_addr().unwrap());
        let peer = std::thread::spawn(move || {
            let (tcp, _) = listener.accept().unwrap();
            tcp.set_read_timeout(Some(Duration::from_millis(800))).unwrap();
            let mut ws = tungstenite::accept(tcp).unwrap();
            let say = |ws: &mut WebSocket<TcpStream>, v: Value| ws.send(Message::Text(v.to_string().into())).unwrap();
            let mut seen = vec![];
            while let Ok(m) = ws.read() {
                let Some(v) = message_value(m) else { continue };
                let id = v["id"].clone();
                match v["method"].as_str().unwrap_or_default() {
                    "initialize" => say(&mut ws, json!({ "id": id, "result": {} })),
                    "initialized" => say(&mut ws, json!({ "method": "thread/started", "params": { "thread": { "id": "t-1", "parentThreadId": null } } })),
                    "thread/resume" => say(&mut ws, json!({ "id": id, "result": { "thread": { "id": "t-1" } } })),
                    "turn/start" => { let mut r = turn_reply.clone(); r["id"] = id; say(&mut ws, r) }
                    _ => {}
                }
                seen.push(v);
            }
            seen
        });
        let app = tauri::test::mock_app();
        let emitted = Arc::new(Mutex::new(vec![]));
        let sink = emitted.clone();
        app.listen("agent-event", move |e| sink.lock().unwrap().push(serde_json::from_str::<Value>(e.payload()).unwrap()));
        let (mut socket, _) = connect(endpoint.as_str()).unwrap();
        initialize(&mut socket).and_then(|()| set_read_timeout(&mut socket)).unwrap();
        let (_tx, rx) = mpsc::channel();
        let brief = brief.map(|t| Brief { text: t.into(), bin: "episko-no-such-codex".into() });
        let h = app.handle().clone();
        let observer = std::thread::spawn(move || observer_loop(h, "pane-1".into(), socket, rx, brief));
        let seen = peer.join().unwrap();
        observer.join().unwrap();
        let out = emitted.lock().unwrap().clone();
        (seen, out)
    }

    #[test]
    fn a_brief_is_the_bound_threads_first_turn_once_subscribed() {
        let text = "Fix the flaky test in sync.rs and commit it.";
        let (seen, emitted) = run_brief(Some(text), json!({ "result": { "turn": { "id": "u-1", "status": "inProgress" } } }));
        let methods: Vec<_> = seen.iter().filter_map(|v| v["method"].as_str()).collect();
        assert_eq!(methods, ["initialize", "initialized", "thread/resume", "turn/start"], "the brief follows the subscription");
        let turn = &seen[3]["params"];
        assert_eq!(turn, &json!({ "threadId": "t-1", "input": [{ "type": "text", "text": text }] }));
        assert!(!emitted.iter().any(|e| e["method"] == "error"), "{emitted:?}");

        let (seen, _) = run_brief(None, json!({}));
        assert!(!seen.iter().any(|v| v["method"] == "turn/start"), "no brief, no turn: {seen:?}");
    }

    #[test]
    fn a_codex_without_turn_start_is_named_too_old_on_the_pane() {
        let (_, emitted) = run_brief(Some("Review the open branch please."), json!({ "error": { "code": -32601, "message": "Method not found" } }));
        let err = emitted.iter().find(|e| e["method"] == "error").expect("an error event");
        assert_eq!(err["params"]["message"], crate::headless_codex::too_old(None));
        assert_eq!(err["sessionId"], "pane-1");

        let (_, emitted) = run_brief(Some("Review the open branch please."), json!({ "error": { "code": -32600, "message": "thread is busy" } }));
        let err = emitted.iter().find(|e| e["method"] == "error").expect("an error event");
        assert_eq!(err["params"]["message"], "Codex refused the session's brief: thread is busy");
    }

    #[test]
    fn codex_in_the_home_folder_always_asks() {
        let home = crate::platform::home_dir();
        assert!(!home.is_empty(), "the test needs HOME / USERPROFILE");
        let asks = ["--ask-for-approval", "untrusted", "--sandbox", "read-only"];
        for m in [
            Some("bypass"),
            Some("auto"),
            Some("default"),
            Some("on-request"),
            None,
        ] {
            for dir in [home.clone(), format!("{home}/")] {
                let mode = agent_launch_mode("codex", &dir, m);
                let args = codex_launch_args("ws://127.0.0.1:9", &dir, None, mode);
                assert_eq!(&args[..4], &asks, "{m:?} in {dir}");
                let unattended = |a: &String| a == "never" || a.contains("dangerously");
                assert!(!args.iter().any(unattended), "{m:?}");
            }
        }
        let project = format!("{home}/code/app");
        assert_eq!(
            agent_launch_mode("codex", &project, Some("bypass")),
            Some("bypass")
        );
        assert_eq!(agent_launch_mode("codex", &project, None), None);
        // Other providers keep their own: the frontend never starts one without a project.
        assert_eq!(
            agent_launch_mode("antigravity", &home, Some("auto")),
            Some("auto")
        );
    }

    #[test]
    fn antigravity_launch_policies_are_whitelisted_and_precede_resume_and_settings() {
        assert_eq!(antigravity_permission_args(None), &[] as &[&str]);
        assert_eq!(antigravity_permission_args(Some("")), &[] as &[&str]);
        assert_eq!(antigravity_permission_args(Some("default")), &[] as &[&str]);
        assert_eq!(
            antigravity_permission_args(Some("accept-edits")),
            &["--mode", "accept-edits"]
        );
        assert_eq!(
            antigravity_permission_args(Some("auto")),
            &["--mode", "auto"]
        );
        assert_eq!(
            antigravity_permission_args(Some("plan")),
            &["--mode", "plan"]
        );
        for hostile in ["auto; rm -rf /", "--yolo", "$(id)", "AUTO", "bypass"] {
            assert!(antigravity_permission_args(Some(hostile)).is_empty());
        }

        let args = antigravity_launch_args(Some("conv-42"), Some("auto"));
        assert_eq!(&args[..4], ["--mode", "auto", "--conversation", "conv-42"]);
        assert_eq!(args[4], "--settings");
        let parsed: Value = serde_json::from_str(&args[5]).expect("valid inline settings JSON");
        assert_eq!(parsed["statusLine"]["type"], "command");
        assert_eq!(parsed["statusLine"]["stack_with_default"], true);
        let cmd = parsed["statusLine"]["command"].as_str().unwrap();
        assert!(cmd.contains("EPISKO_URL"));
        assert!(cmd.contains("EPISKO_AUTH") && !cmd.contains("TOKEN"));
        assert!(cmd.contains("kind=status"));
        assert!(parsed.get("hooks").is_none());
    }

    #[test]
    fn antigravity_email_is_stripped_and_hashed_to_opaque_scope() {
        let mut a = json!({ "email": "alice@example.com", "agent_state": "working" });
        let mut b = json!({ "email": "bob@example.com", "agent_state": "working" });
        let mut a2 = json!({ "email": " alice@example.com ", "agent_state": "idle" });
        scrub_antigravity_payload(&mut a);
        scrub_antigravity_payload(&mut b);
        scrub_antigravity_payload(&mut a2);

        assert!(a.get("email").is_none());
        let scope_a = a["accountScope"].as_str().expect("accountScope set");
        assert!(scope_a.starts_with("antigravity:"));
        assert!(!scope_a.contains("example.com"));
        assert_eq!(scope_a, a2["accountScope"].as_str().unwrap());
        assert_ne!(scope_a, b["accountScope"].as_str().unwrap());

        let mut claimed = json!({ "accountScope": "codex:someone" });
        scrub_antigravity_payload(&mut claimed);
        assert!(claimed.get("accountScope").is_none(), "a payload cannot name its own scope");

        let mut blank = json!({ "email": "  " });
        scrub_antigravity_payload(&mut blank);
        assert!(blank.get("email").is_none());
        assert!(blank.get("accountScope").is_none());
    }

    #[test]
    fn antigravity_plugin_bundle_is_valid_and_registers_no_pre_tool_use() {
        let manifest: Value =
            serde_json::from_str(AGY_PLUGIN_JSON).expect("plugin.json must be valid JSON");
        assert_eq!(manifest["name"], AGY_PLUGIN_NAME);
        assert!(manifest["description"].as_str().is_some_and(|s| !s.is_empty()));
        assert_eq!(manifest["homepage"], "https://episko.dev");

        let hooks_doc: Value =
            serde_json::from_str(AGY_HOOKS_JSON).expect("hooks.json must be valid JSON");
        let root = hooks_doc
            .as_object()
            .and_then(|m| m.get(AGY_PLUGIN_NAME))
            .and_then(Value::as_object)
            .expect("hooks.json must have top-level episko object");
        assert!(!root.contains_key("PreToolUse"), "PreToolUse must never be registered");

        for flat in ["SessionStart", "PreInvocation", "PostInvocation", "Stop"] {
            let entries = root
                .get(flat)
                .and_then(Value::as_array)
                .unwrap_or_else(|| panic!("missing flat hook array for {flat}"));
            assert!(!entries.is_empty(), "{flat} must register at least one hook");
            for h in entries {
                assert_eq!(h["type"], "command", "{flat}");
                assert_eq!(h["command"], "./hook.sh", "{flat} must invoke ./hook.sh");
            }
        }

        let post_tool = root
            .get("PostToolUse")
            .and_then(Value::as_array)
            .expect("PostToolUse matcher groups");
        assert!(!post_tool.is_empty());
        for group in post_tool {
            assert_eq!(group["matcher"], "*");
            let entries = group["hooks"].as_array().expect("matcher hooks array");
            assert!(!entries.is_empty());
            for h in entries {
                assert_eq!(h["type"], "command");
                assert_eq!(h["command"], "./hook.sh");
            }
        }

        let dir = crate::testutil::scratch_dir();
        write_agy_plugin_dir(&dir).expect("write plugin dir");
        assert!(dir.join("plugin.json").is_file());
        assert!(dir.join("hooks.json").is_file());
        assert!(dir.join("hook.sh").is_file());

        #[cfg(unix)]
        {
            let out = Command::new("/bin/sh")
                .arg(dir.join("hook.sh"))
                .env_remove("EPISKO_URL")
                .env_remove("EPISKO_AUTH")
                .stdin(Stdio::null())
                .output()
                .expect("run hook.sh");
            assert!(out.status.success(), "hook.sh must never fail outside Episko");
            assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "{}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_hung_plugin_probe_is_killed_and_a_chatty_one_is_read_whole() {
        let sh = |script: &str| {
            let mut c = Command::new("/bin/sh");
            c.args(["-c", script]);
            c
        };
        // A wrapper's own child has to go too, so the script names it.
        let dir = crate::testutil::scratch_dir();
        let pid_file = dir.join("pid");
        let at = std::time::Instant::now();
        let script = format!("sleep 30 & echo $! > '{}'; wait", pid_file.display());
        let err = output_within(sh(&script), "agy", Duration::from_secs(1)).unwrap_err();
        assert!(err.contains("no answer"), "{err}");
        assert!(at.elapsed() < Duration::from_secs(10), "the deadline did not hold");
        let pid = std::fs::read_to_string(&pid_file).unwrap().trim().to_string();
        let alive = || Command::new("/bin/kill").args(["-0", &pid]).stderr(Stdio::null()).status().unwrap().success();
        let gone_by = std::time::Instant::now() + Duration::from_secs(5);
        while alive() && std::time::Instant::now() < gone_by {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!alive(), "the wrapper's child outlived the deadline");
        let _ = std::fs::remove_dir_all(&dir);
        // A clean exit counts even while something it left running holds the pipes.
        let at = std::time::Instant::now();
        assert!(output_within(sh("sleep 8 & exit 0"), "agy", Duration::from_secs(60)).unwrap().status.success());
        assert!(at.elapsed() < Duration::from_secs(7), "waited on a pipe nobody would close");
        // More than a pipe buffer on both streams: a child nobody drains would never exit.
        let out = output_within(
            sh("head -c 300000 /dev/zero; head -c 300000 /dev/zero >&2; exit 3"),
            "agy",
            Duration::from_secs(20),
        )
        .unwrap();
        assert_eq!((out.stdout.len(), out.stderr.len(), out.status.code()), (300_000, 300_000, Some(3)));
    }

    #[test]
    fn antigravity_plugin_list_counts_only_this_builds_enabled_plugin() {
        let version = serde_json::from_str::<Value>(AGY_PLUGIN_JSON).unwrap()["version"]
            .as_str()
            .unwrap()
            .to_string();
        let row = |enabled: bool, v: &str| {
            format!(r#"[{{"name":"episko","enabled":{enabled},"version":"{v}","source":"antigravity","path":"/p/episko","hooks":["episko"]}}]"#)
        };
        assert!(!parse_agy_plugin_list("[]").unwrap());
        assert!(!parse_agy_plugin_list(r#"[{"name":"other","enabled":true}]"#).unwrap());
        // Measured shape, agy 1.5.20.
        assert!(parse_agy_plugin_list(&row(true, &version)).unwrap());
        assert!(!parse_agy_plugin_list(&row(false, &version)).unwrap(), "disabled");
        assert!(!parse_agy_plugin_list(&row(true, "1.0.0")).unwrap(), "an older build's plugin");
        assert!(parse_agy_plugin_list("not json").is_err());
    }

    #[test]
    fn antigravity_drops_activity_capability_when_plugin_is_not_installed() {
        let mut caps = vec![
            "session-state".to_string(),
            "activity".to_string(),
            "context".to_string(),
        ];
        drop_activity_if_uninstalled("antigravity", false, &mut caps);
        assert_eq!(caps, ["session-state", "context"]);

        let mut with_plugin = vec!["session-state".to_string(), "activity".to_string()];
        drop_activity_if_uninstalled("antigravity", true, &mut with_plugin);
        assert_eq!(with_plugin, ["session-state", "activity"]);

        let mut codex = vec!["session-state".to_string(), "activity".to_string()];
        drop_activity_if_uninstalled("codex", false, &mut codex);
        assert_eq!(codex, ["session-state", "activity"]);
    }
}
