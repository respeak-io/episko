// Starting a turn in an idle Claude pane without typing into it: a hook that waits on this
// server and exits 2, which Claude Code documents as waking an idle session (docs/mcp.md § Notices).

use std::collections::HashSet;
use std::io::{Read, Write};
use std::sync::Mutex;

use serde_json::json;
use tauri::{AppHandle, Manager, Runtime, State};

use crate::telemetry::{header_value, query_param};
use crate::AppState;

const FLAG: &str = "--wake";
/// Claude Code enforces an `asyncRewake` hook's timeout; a pane may well sit idle over a weekend.
const WAIT_SECS: u64 = 7 * 24 * 3600;

/// One pane that can be woken: what it has not been told yet, and the hook waiting to tell it.
pub(crate) struct Wake {
    token: String,
    queue: Vec<String>,
    waiting: Option<(tiny_http::Request, u32)>,
}

/// The waiting hooks' own processes. They are Episko's plumbing, never something a pane "runs".
static WAITERS: Mutex<Option<HashSet<u32>>> = Mutex::new(None);
pub(crate) fn is_waiter(pid: u32) -> bool {
    WAITERS.lock().unwrap().as_ref().is_some_and(|w| w.contains(&pid))
}
fn note_waiter(pid: u32, on: bool) {
    let mut w = WAITERS.lock().unwrap();
    let set = w.get_or_insert_with(HashSet::new);
    if on { set.insert(pid); } else { set.remove(&pid); }
}

/// The file a pane's waiting hook reads its address and bearer from; argv is readable through `ps`.
pub(crate) fn write_wake_file(state: &AppState, port: u16, session_id: &str) -> std::io::Result<String> {
    let token = crate::mcp::token().map_err(std::io::Error::other)?;
    let dir = std::env::temp_dir().join("cc-launcher");
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(format!("wake-{session_id}.json"));
    std::fs::write(&path, json!({ "port": port, "sid": session_id, "token": token }).to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    }
    state.wakes.lock().unwrap().insert(session_id.to_string(), Wake { token, queue: vec![], waiting: None });
    Ok(path.to_string_lossy().to_string())
}

/// The hook that waits: this very binary, since `curl` cannot exit 2 on purpose.
pub(crate) fn hook(file: &str) -> std::io::Result<serde_json::Value> {
    Ok(json!({
        "type": "command",
        "command": std::env::current_exe()?.to_string_lossy(),
        "args": [FLAG, file],
        "asyncRewake": true,
        "timeout": WAIT_SECS,
    }))
}

fn say(waiting: (tiny_http::Request, u32), status: u16, text: &str) -> bool {
    note_waiter(waiting.1, false);
    // Never chunked: the waiter reads a plain body.
    let res = tiny_http::Response::from_string(text).with_status_code(status).with_chunked_threshold(usize::MAX);
    waiting.0.respond(res).is_ok()
}

/// Hands what is queued to the hook that waits; kept for the next one if that is gone.
fn flush(w: &mut Wake) {
    if w.queue.is_empty() { return; }
    if let Some(waiting) = w.waiting.take() {
        if say(waiting, 200, &w.queue.join("\n\n")) { w.queue.clear(); }
    }
}

/// `/wake`: held until there is something to say. Every turn's end starts another, so the newest
/// one replaces the last, or a pane would be told the same thing twice.
pub(crate) fn handle<R: Runtime>(req: tiny_http::Request, url: &str, app: &AppHandle<R>) {
    let st = app.state::<AppState>();
    let sid = query_param(url, "sid").unwrap_or_default();
    let pid = query_param(url, "pid").and_then(|p| p.parse().ok()).unwrap_or(0);
    let bearer = header_value(&req, "Authorization").unwrap_or_default();
    let mut wakes = st.wakes.lock().unwrap();
    let Some(w) = wakes.get_mut(&sid).filter(|w| crate::mcp::same_token(bearer.strip_prefix("Bearer ").unwrap_or(""), &w.token)) else {
        drop(wakes);
        let _ = req.respond(tiny_http::Response::from_string("").with_status_code(401));
        return;
    };
    note_waiter(pid, true);
    if let Some(old) = w.waiting.replace((req, pid)) {
        say(old, 204, "");
    }
    flush(w);
}

pub(crate) fn forget_session(state: &AppState, session_id: &str) {
    let gone = state.wakes.lock().unwrap().remove(session_id);
    if let Some(waiting) = gone.and_then(|w| w.waiting) {
        say(waiting, 204, "");
    }
}

/// Tells a pane something: at once while a hook waits, idle or mid-turn, else as soon as the next one does. False for a pane launched without the hook.
#[tauri::command]
pub(crate) fn wake_session(state: State<AppState>, session_id: String, text: String) -> bool {
    let mut wakes = state.wakes.lock().unwrap();
    let Some(w) = wakes.get_mut(&session_id) else { return false };
    w.queue.push(text);
    flush(w);
    true
}

/// The waiting hook itself, when this binary was started as one: its exit code, 2 with the text on
/// stderr once Episko has something to say, 0 when it has nothing (it closed, or a newer one waits).
pub fn wait_if_asked() -> Option<i32> {
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() != Some(FLAG) {
        return None;
    }
    let file = args.next().unwrap_or_default();
    // Claude writes the hook's payload to stdin and would see a broken pipe otherwise.
    let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
    Some(match wait(std::path::Path::new(&file)) {
        Some(text) => {
            let _ = std::io::stderr().write_all(text.as_bytes());
            2
        }
        None => 0,
    })
}

pub(crate) fn wait(file: &std::path::Path) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()?;
    let port = u16::try_from(v["port"].as_u64()?).ok()?;
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).ok()?;
    write!(
        s,
        "GET /wake?sid={}&pid={} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {}\r\nConnection: close\r\n\r\n",
        v["sid"].as_str()?, std::process::id(), v["token"].as_str()?,
    ).ok()?;
    // No read timeout: Episko closing ends the connection, and Claude ends the hook with the pane.
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).ok()?;
    let raw = String::from_utf8_lossy(&raw);
    let (head, body) = raw.split_once("\r\n\r\n")?;
    (head.split_whitespace().nth(1) == Some("200") && !body.is_empty()).then(|| body.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_hook_is_this_binary_waking_on_exit_2_with_its_secret_in_the_file_only() {
        let h = hook("/tmp/wake-x.json").unwrap();
        assert_eq!(h["asyncRewake"], true);
        assert!(h.get("async").is_none(), "plain async hooks cannot wake anything");
        assert_eq!(h["args"], json!(["--wake", "/tmp/wake-x.json"]));
        assert!(h["timeout"].as_u64().unwrap() >= 24 * 3600, "an idle night must not end the wait");
        assert_eq!(h["command"], json!(std::env::current_exe().unwrap().to_string_lossy()));
    }

    #[test]
    fn a_waiter_without_its_file_or_episko_ends_quietly() {
        let dir = crate::testutil::scratch_dir();
        assert_eq!(wait(&dir.join("none.json")), None);
        // Bound and dropped again: nothing listens there.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let f = dir.join("wake.json");
        std::fs::write(&f, json!({ "port": port, "sid": "s", "token": "t" }).to_string()).unwrap();
        assert_eq!(wait(&f), None);
    }
}
