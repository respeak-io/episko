// Both ends of the instrumentation contract: `write_instrument_settings` generates the
// `--settings` file whose hooks and statusLine POST here, and `run_telemetry_server`
// forwards each POST as one `telemetry` event. The routing and blocking rules: .claude/rules/telemetry.md.

use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use crate::AppState;

pub(crate) fn header_value(req: &tiny_http::Request, name: &str) -> Option<String> {
    req.headers()
        .iter()
        .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str().to_string())
}

/// No percent-decoding: the only value read this way is a uuid.
pub(crate) fn query_param(url: &str, key: &str) -> Option<String> {
    let q = url.split('?').nth(1)?;
    q.split('&').find_map(|pair| {
        let mut it = pair.splitn(2, '=');
        (it.next() == Some(key)).then(|| it.next().unwrap_or("").to_string())
    })
}

/// Doubles from 1s and caps at 32s. The cap matters more than the ladder: a failed
/// re-bind is usually a TIME_WAIT window of tens of seconds, which an uncapped ladder outsleeps.
fn rebind_delay(attempt: u32) -> std::time::Duration {
    std::time::Duration::from_secs(1u64 << attempt.min(5))
}

/// Attempts on the original port before taking a fresh ephemeral one. Every
/// instrument file on disk names the old port, so reclaiming it revives every running pane.
const REBIND_GIVE_UP: u32 = 8;

/// Get a listener back on `port`, and say where it landed. Must sleep before the first try:
/// `tiny_http`'s `Drop` never joins its accept thread, so the old listener is briefly still
/// bound, and `SO_REUSEADDR` covers TIME_WAIT, not a socket that is still listening.
fn rebind_telemetry(port: u16) -> (tiny_http::Server, u16) {
    let mut attempt = 0u32;
    loop {
        std::thread::sleep(rebind_delay(attempt));
        let want = if attempt >= REBIND_GIVE_UP { 0 } else { port }; // 0: any ephemeral port
        match tiny_http::Server::http(("127.0.0.1", want)) {
            Ok(s) => {
                // Never store a 0: `AppState.port` is what every later instrument file is
                // written with, so a give-up value there would point new panes at nothing.
                match s.server_addr().to_ip().map(|a| a.port()) {
                    Some(got) if got != 0 => return (s, got),
                    _ => {
                        log::error!("telemetry: re-bind reported no port; retrying");
                        attempt = attempt.saturating_add(1);
                    }
                }
            }
            Err(e) => {
                log::warn!("telemetry: re-bind of 127.0.0.1:{want} failed (attempt {attempt}): {e}");
                attempt = attempt.saturating_add(1);
            }
        }
    }
}

/// Keep a listener up for the life of the app: tiny_http drops its socket on any `accept()`
/// error and nothing retries, and a dead port is silent everywhere (async hooks, `curl -s`).
/// Re-bind the SAME port, or every pane already launched stays deaf; .claude/rules/telemetry.md has it.
pub(crate) fn serve_telemetry<R: Runtime>(server: tiny_http::Server, app: AppHandle<R>) {
    let mut server = server;
    loop {
        run_telemetry_server(server, app.clone()); // returns only when the listener is gone

        let port = app.state::<AppState>().port.load(std::sync::atomic::Ordering::Relaxed);
        log::error!("telemetry: listener on 127.0.0.1:{port} died; re-binding");
        let _ = app.emit("telemetry-health", serde_json::json!({ "up": false, "port": port }));

        let (next, now) = rebind_telemetry(port);
        server = next;
        if now != port {
            log::error!("telemetry: could not reclaim {port}, now on {now} — sessions launched before this stay silent until relaunched");
            app.state::<AppState>().port.store(now, std::sync::atomic::Ordering::Relaxed);
        } else {
            log::info!("telemetry: listener back on 127.0.0.1:{now}");
        }
        let _ = app.emit("telemetry-health", serde_json::json!({ "up": true, "port": now, "moved": now != port }));
    }
}

/// Forward each hook/statusLine POST as one `telemetry` event, with our stable launch id
/// forced onto `session_id`. Returns when the listener dies; `serve_telemetry` puts it back.
/// Generic over the runtime so tests can drive it against `tauri::test::mock_app()`.
pub(crate) fn run_telemetry_server<R: Runtime>(server: tiny_http::Server, app: AppHandle<R>) {
    for mut request in server.incoming_requests() {
        let url = request.url().to_string();
        // Before the shared read: these routes cap their own bodies.
        if url.starts_with("/agent") {
            crate::protocol::handle(request, &url, &app);
            continue;
        }
        if url.starts_with("/agy") {
            crate::agent::handle_antigravity(request, &url, &app);
            continue;
        }
        if url.starts_with("/wake") {
            crate::wake::handle(request, &url, &app);
            continue;
        }
        let stable_sid = header_value(&request, "X-CC-Session").or_else(|| query_param(&url, "sid"));
        let mut body = String::new();
        let _ = request.as_reader().read_to_string(&mut body);
        if url.starts_with("/mcp") {
            crate::mcp::handle(request, &url, &body, &app);
            continue;
        }
        // Loud on purpose (a dropped payload blanks the pane), but never log the body:
        // it can carry prompts.
        let mut data: serde_json::Value = match serde_json::from_str(&body) {
            Ok(v) => v,
            Err(e) => {
                if !body.is_empty() {
                    log::warn!(
                        "telemetry: dropping unparseable {} payload ({} bytes, sid {}): {e}",
                        url,
                        body.len(),
                        stable_sid.as_deref().unwrap_or("?")
                    );
                }
                serde_json::Value::Null
            }
        };
        if let Some(sid) = &stable_sid {
            if !data.is_object() {
                data = serde_json::json!({});
            }
            // Claude's runtime id rotates on /clear, /compact and /resume, and each rotation
            // starts a new transcript, so it (not ours) is what `--resume` must target.
            if let Some(rt) = data.get("session_id").and_then(|v| v.as_str()) {
                if rt != sid {
                    let rt = rt.to_string();
                    data["claude_session_id"] = serde_json::Value::String(rt);
                }
            }
            data["session_id"] = serde_json::Value::String(sid.clone());
        }

        // Blocking permission hook: hold the request open, ask the UI, answer later.
        if url.contains("permission") {
            let st = app.state::<AppState>();
            let id = format!("p{}", st.next_perm.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
            let _ = app.emit("permission", serde_json::json!({ "id": id, "data": data }));
            st.pending.lock().unwrap().insert(id, request);
            continue; // do NOT respond — resolve_permission will
        }

        let kind = if url.contains("statusline") { "statusline" } else { "hook" };
        // Its `rate_limits` are the logged-in account's, and `/login` can change which mid-run.
        if kind == "statusline" && data.is_object() {
            if let Some(acct) = crate::usage::current_account() {
                data["episko_account"] = serde_json::to_value(acct).unwrap_or_default();
            }
        }
        let _ = app.emit("telemetry", serde_json::json!({ "kind": kind, "data": data }));
        let _ = request.respond(tiny_http::Response::from_string(""));
    }
}



/// The per-launch `--settings` file whose hooks and statusLine POST to our server. curl by
/// absolute path (Claude strips PATH), reading Claude's payload from inherited stdin, never
/// via a PowerShell string (it prepends a BOM serde_json rejects). Hooks use the exec form
/// (no shell); the statusLine must parse in Git Bash AND PowerShell. Details: .claude/rules/telemetry.md.
pub(crate) fn write_instrument_settings(port: u16, session_id: &str) -> std::io::Result<String> {
    write_instrument_with(port, session_id, None, false)
}

/// The same with the hook that lets Episko wake the pane (`wake`, its file), and with Episko's own
/// tools allowed up front (`allow_tools`, Settings › Fleet agent), so none of them stops to ask.
pub(crate) fn write_instrument_with(port: u16, session_id: &str, wake: Option<&str>, allow_tools: bool) -> std::io::Result<String> {
    let mut dir = std::env::temp_dir();
    dir.push("cc-launcher");
    std::fs::create_dir_all(&dir)?;

    // The stable id is baked into each command as the X-CC-Session header, never read from env.
    // `--noproxy` beats a proxy from the environment and from ~/.curlrc, either of which would
    // otherwise be handed every payload (docs/network.md).
    #[cfg(windows)]
    let (statusline_cmd, curl, null_dev): (String, &str, &str) = {
        // Must parse in Git Bash and PowerShell alike: -o NUL, not 1>$null; echo, not Write-Output.
        let statusline = format!(
            "C:/Windows/System32/curl.exe -s -o NUL --noproxy '127.0.0.1' --max-time 1 -X POST 'http://127.0.0.1:{port}/statusline' -H 'X-CC-Session: {session_id}' --data-binary '@-'; echo cc-launcher"
        );
        (statusline, r"C:\Windows\System32\curl.exe", "NUL")
    };
    #[cfg(not(windows))]
    let (statusline_cmd, curl, null_dev): (String, &str, &str) = {
        let statusline = format!(
            "i=$(/bin/cat); printf '%s' \"$i\" | /usr/bin/curl -s --noproxy '127.0.0.1' --max-time 1 -X POST 'http://127.0.0.1:{port}/statusline' -H 'X-CC-Session: {session_id}' --data-binary @- >/dev/null 2>&1; printf 'cc-launcher'"
        );
        (statusline, "/usr/bin/curl", "/dev/null")
    };

    // Exec form: each arg reaches curl verbatim, so no shell runs and nothing is quoted.
    // No `|| true` needed: the hooks are async, and the one exit code a hook reads (2, block
    // the tool) is curl's "failed to initialize", never a refused connection or a timeout.
    let hook_leaf = serde_json::json!({
        "type": "command",
        "command": curl,
        "args": [
            "-s", "-o", null_dev, "--noproxy", "127.0.0.1", "--max-time", "2",
            "-X", "POST", format!("http://127.0.0.1:{port}/hook"),
            "-H", format!("X-CC-Session: {session_id}"),
            "--data-binary", "@-",
        ],
        "async": true,
        "timeout": 5,
    });

    let events = [
        "SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse",
        "PostToolUseFailure", "Notification", "Stop", "StopFailure", "SubagentStart",
        "SubagentStop",
    ];
    let mut hooks = serde_json::Map::new();
    for ev in events {
        hooks.insert(
            ev.to_string(),
            serde_json::json!([ { "matcher": "", "hooks": [ hook_leaf.clone() ] } ]),
        );
    }
    // SessionStart too, or a resumed pane could not be told anything before its next turn.
    if let Some(file) = wake {
        for ev in ["SessionStart", "Stop"] {
            hooks[ev][0]["hooks"].as_array_mut().unwrap().push(crate::wake::hook(file)?);
        }
    }
    // The one BLOCKING hook; `type:"http"`, so shell-independent and identical on every platform.
    hooks.insert(
        "PermissionRequest".to_string(),
        serde_json::json!([
            { "matcher": "", "hooks": [ { "type": "http", "url": format!("http://127.0.0.1:{port}/permission?sid={session_id}"), "timeout": 600 } ] }
        ]),
    );

    // No `shell`: Claude Code defines none for the statusLine and would silently ignore it.
    // `refreshInterval` is the idle cadence only (an active session re-runs it on events),
    // and each tick is a shell + curl spawn per running session, so 10s, not 3s. Don't drop
    // it: idle sessions have no events to ride, and the frontend's un-end backstop needs it.
    let statusline = serde_json::json!({ "type": "command", "command": statusline_cmd, "refreshInterval": 10, "padding": 0 });

    let mut settings = serde_json::json!({
        "statusLine": statusline,
        "hooks": hooks
    });
    if allow_tools {
        settings["permissions"] = serde_json::json!({ "allow": ["mcp__episko"] });
    }
    if let Some(env) = crate::proxy::claude_env() {
        settings["env"] = env;
    }

    let path = dir.join(format!("instrument-{session_id}.json"));
    std::fs::write(&path, serde_json::to_string_pretty(&settings)?)?;
    Ok(path.to_string_lossy().to_string())
}

/// Answer a held-open PermissionRequest. behavior = "allow" | "deny" | "terminal"
/// ("terminal" returns 204 so Claude falls back to its own in-terminal prompt).
#[tauri::command]
pub(crate) fn resolve_permission(state: State<AppState>, id: String, behavior: String) {
    if let Some(req) = state.pending.lock().unwrap().remove(&id) {
        if behavior == "terminal" {
            let _ = req.respond(tiny_http::Response::from_string("").with_status_code(204));
        } else {
            let body = if behavior == "deny" {
                r#"{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny"}}}"#
            } else {
                r#"{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}"#
            };
            let header =
                tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap();
            let _ = req.respond(tiny_http::Response::from_string(body).with_header(header));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::COUNTER;
    use std::collections::{HashMap, HashSet};
    use std::io::{Read, Write};
    use std::sync::atomic::Ordering;
    use std::sync::Mutex;


    /// Four properties the compiler cannot see: our stable id on every request, curl by
    /// absolute path (Claude strips PATH), lifecycle hooks fire-and-forget, and
    /// PermissionRequest a blocking `type:"http"` hook carrying its id in `?sid=`.
    #[test]
    fn instrument_settings_wire_every_hook_to_our_server() {
        let sid = format!("test-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst));
        let path = write_instrument_settings(45678, &sid).expect("settings file should be written");
        assert!(path.ends_with(&format!("instrument-{sid}.json")), "unexpected path {path}");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();

        // Forward slashes in the statusLine's curl: Git Bash eats lone backslashes as escapes.
        #[cfg(windows)]
        let (curl, sl_curl) = (r"C:\Windows\System32\curl.exe", "C:/Windows/System32/curl.exe");
        #[cfg(not(windows))]
        let (curl, sl_curl) = ("/usr/bin/curl", "/usr/bin/curl");

        let statusline = &v["statusLine"];
        assert_eq!(statusline["type"], "command");
        let sl = statusline["command"].as_str().expect("statusLine command");
        assert!(sl.contains(sl_curl), "statusLine must call curl by absolute path: {sl}");
        assert!(sl.contains(&format!("X-CC-Session: {sid}")), "statusLine must tag our stable id");
        assert!(sl.contains("http://127.0.0.1:45678/statusline"), "statusLine must POST to our port");
        assert!(v.get("env").is_none(), "without a manual proxy it would hide the user's own values");

        let hooks = v["hooks"].as_object().expect("hooks object");
        for ev in ["SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop", "SubagentStop"] {
            assert!(hooks.contains_key(ev), "lifecycle hook {ev} not instrumented");
        }
        for (ev, matchers) in hooks.iter().filter(|(ev, _)| ev.as_str() != "PermissionRequest") {
            let leaf = &matchers[0]["hooks"][0];
            assert_eq!(leaf["type"], "command", "{ev}");
            assert_eq!(leaf["async"], true, "{ev} must stay fire-and-forget");
            // Equality, not `contains`: command text that merely starts with the curl path
            // would run through a shell again and still pass a substring test.
            assert_eq!(leaf["command"], curl, "{ev} must name the curl binary itself");
            let args: Vec<&str> = leaf["args"].as_array()
                .unwrap_or_else(|| panic!("{ev} must use exec form (an args array)"))
                .iter().map(|a| a.as_str().unwrap_or_else(|| panic!("{ev} arg is not a string"))).collect();
            assert!(args.contains(&format!("X-CC-Session: {sid}").as_str()),
                "{ev} must tag the POST with our stable id: {args:?}");
            assert!(args.contains(&"http://127.0.0.1:45678/hook"), "{ev} must POST to our port: {args:?}");
            assert!(args.windows(2).any(|w| w == ["--noproxy", "127.0.0.1"]), "{ev} must stay off a proxy: {args:?}");
            assert!(args.contains(&"@-"), "{ev} must forward Claude's stdin payload: {args:?}");
            // Nothing re-parses these, so a quote would reach curl as part of the value.
            for a in &args {
                assert!(!a.contains('\'') && !a.contains('"'), "{ev} arg {a:?} is quoted — exec form takes it literally");
            }
        }

        let perm = &hooks["PermissionRequest"][0]["hooks"][0];
        assert_eq!(perm["type"], "http", "PermissionRequest is shell-independent");
        assert_eq!(perm["url"], format!("http://127.0.0.1:45678/permission?sid={sid}"));
        assert!(perm.get("async").is_none(), "PermissionRequest must block until the user answers");
        assert!(perm["timeout"].as_u64().unwrap_or(0) >= 60, "a human needs longer than a hook default to decide");

        // `shell` is a hook field; the statusLine has none, and one set there is ignored
        // while reading as though the shell were pinned.
        assert!(statusline.get("shell").is_none(), "the statusLine has no shell field to set: {statusline}");
        // With `args` set Claude Code ignores `shell` too, so an exec-form hook must not carry one.
        assert!(hooks["Stop"][0]["hooks"][0].get("shell").is_none(),
            "an exec-form hook has no shell to pin");
        assert!(perm.get("shell").is_none(), "an http hook has no shell to set");

        let _ = std::fs::remove_file(&path);
    }

    /// `type:"http"` has no shell to add a header, so the permission hook's id rides in `?sid=`.
    #[test]
    fn query_param_reads_the_permission_sid() {
        assert_eq!(query_param("/permission?sid=abc-123", "sid").as_deref(), Some("abc-123"));
        assert_eq!(query_param("/permission?x=1&sid=abc&y=2", "sid").as_deref(), Some("abc"));
        assert_eq!(query_param("/permission?xsid=abc", "sid"), None);
        assert_eq!(query_param("/hook", "sid"), None);
        assert_eq!(query_param("/statusline?", "sid"), None);
        // Degenerate spellings yield an empty id rather than panicking.
        assert_eq!(query_param("/permission?sid=", "sid").as_deref(), Some(""));
        assert_eq!(query_param("/permission?sid", "sid").as_deref(), Some(""));
    }

    // ---------- telemetry server ----------
    // The real server on an ephemeral port, a windowless `mock_app()` to emit through, and
    // raw sockets standing in for curl. No Claude, no PTY.

    /// The caller keeps the returned `App` alive: it owns the listeners the assertions read.
    fn mock_telemetry_app() -> (tauri::App<tauri::test::MockRuntime>, u16) {
        let app = tauri::test::mock_app();
        let server = tiny_http::Server::http("127.0.0.1:0").expect("bind telemetry server");
        let port = server.server_addr().to_ip().expect("ip address").port();
        app.manage(AppState {
            port: std::sync::atomic::AtomicU16::new(port),
            sessions: Mutex::new(HashMap::new()),
            agent_runtimes: Mutex::new(HashMap::new()),
            owned_pids: Mutex::new(HashSet::new()),
            io_samples: Mutex::new(HashMap::new()),
            io_retired: Mutex::new((0, 0)),
            seen_ports: Mutex::new(HashMap::new()),
            seen_procs: Mutex::new(HashMap::new()),
            pane_dirs: Mutex::new(HashMap::new()),
            proc_last: Mutex::new(HashMap::new()),
            proc_cpu: Mutex::new(HashMap::new()),
            bg_root: Mutex::new(crate::pty::BgRootState::default()),
            pending: Mutex::new(HashMap::new()),
            next_perm: std::sync::atomic::AtomicU64::new(1),
            mcp_tokens: Mutex::new(HashMap::new()),
            agent_tokens: Mutex::new(HashMap::new()),
            mcp_pending: Mutex::new(HashMap::new()),
            wakes: Mutex::new(HashMap::new()),
            caffeinate: Mutex::new(None),
            pane_priority: crate::priority::PanePriority::new(false),
            sync: Default::default(),
            atlas: Default::default(),
        });
        let handle = app.handle().clone();
        std::thread::spawn(move || run_telemetry_server(server, handle));
        (app, port)
    }

    /// The real waiter against the real server: held while there is nothing, told once, and let go.
    #[test]
    fn a_waiting_hook_is_held_told_once_and_let_go_with_its_pane() {
        let (app, port) = mock_telemetry_app();
        let sid = format!("wake-{}", COUNTER.fetch_add(1, Ordering::SeqCst));
        let file = crate::wake::write_wake_file(&app.state::<AppState>(), port, &sid).unwrap();
        let wait = || { let f = file.clone(); std::thread::spawn(move || crate::wake::wait(std::path::Path::new(&f))) };
        let settle = || std::thread::sleep(std::time::Duration::from_millis(150));
        let tell = |t: &str| crate::wake::wake_session(app.state::<AppState>(), sid.clone(), t.into());

        let first = wait();
        settle();
        assert!(!first.is_finished(), "held while there is nothing to say");
        let second = wait();
        assert_eq!(first.join().unwrap(), None, "a newer turn's hook replaces it");
        settle();
        assert!(tell("done: ÄÖ"));
        assert_eq!(second.join().unwrap().as_deref(), Some("done: ÄÖ"));

        // Nobody waits during a turn: both are kept, and handed over together.
        assert!(tell("a") && tell(&"b".repeat(40_000)));
        assert_eq!(wait().join().unwrap(), Some(format!("a\n\n{}", "b".repeat(40_000))), "whole, never chunked");

        let last = wait();
        settle();
        crate::mcp::forget_session(&app.state::<AppState>(), &sid);
        assert_eq!(last.join().unwrap(), None, "a closed pane leaves no process waiting");
        assert!(!tell("late"));
    }

    #[test]
    fn a_wake_needs_the_panes_own_token() {
        let (app, port) = mock_telemetry_app();
        crate::wake::write_wake_file(&app.state::<AppState>(), port, "wake-locked").unwrap();
        crate::wake::wake_session(app.state::<AppState>(), "wake-locked".into(), "secret".into());
        let r = read_response(open_post(port, "/wake?sid=wake-locked&pid=1", &[("Authorization", "Bearer nope")], ""), std::time::Duration::from_secs(5));
        assert!(r.contains(" 401 ") && !r.contains("secret"), "{r}");
    }

    #[test]
    fn a_pane_gets_the_wake_hook_and_the_tools_only_when_asked_for() {
        let sid = format!("wk-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst));
        let read = |p: String| serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(p).unwrap()).unwrap();
        let plain = read(write_instrument_settings(1, &sid).unwrap());
        assert_eq!(plain["hooks"]["Stop"][0]["hooks"].as_array().unwrap().len(), 1);
        assert!(plain.get("permissions").is_none());
        let full = read(write_instrument_with(1, &sid, Some("/w.json"), true).unwrap());
        for ev in ["SessionStart", "Stop"] {
            assert_eq!(full["hooks"][ev][0]["hooks"][1]["asyncRewake"], true, "{ev}");
        }
        assert_eq!(full["permissions"]["allow"], serde_json::json!(["mcp__episko"]));
    }

    /// Send one POST and leave the connection open, the way a hook's curl does.
    fn open_post(port: u16, path: &str, headers: &[(&str, &str)], body: &str) -> std::net::TcpStream {
        let extra: String = headers.iter().map(|(k, v)| format!("{k}: {v}\r\n")).collect();
        let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).expect("connect to telemetry server");
        write!(
            s,
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n{body}",
            body.len()
        )
        .expect("send request");
        s.flush().expect("flush request");
        s
    }

    /// Stops at the end of the body, not at close: a keep-alive server would stall the test.
    fn read_response(mut s: std::net::TcpStream, wait: std::time::Duration) -> String {
        s.set_read_timeout(Some(wait)).expect("set read timeout");
        let mut out = Vec::new();
        let mut buf = [0u8; 512];
        loop {
            match s.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => out.extend_from_slice(&buf[..n]),
            }
            let text = String::from_utf8_lossy(&out);
            if let Some((head, body)) = text.split_once("\r\n\r\n") {
                let len = head
                    .lines()
                    .find(|l| l.to_ascii_lowercase().starts_with("content-length:"))
                    .and_then(|l| l.split(':').nth(1).and_then(|v| v.trim().parse::<usize>().ok()))
                    .unwrap_or(0);
                if body.len() >= len {
                    break;
                }
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    }

    /// Claude mints a new session_id on /clear, /compact and /resume; the header must win
    /// over the payload, or telemetry routes to nothing while the process runs on.
    #[test]
    fn telemetry_forces_our_session_id_and_preserves_claudes() {
        use tauri::Listener;
        let (app, port) = mock_telemetry_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("telemetry", move |e| {
            let _ = tx.send(e.payload().to_string());
        });
        let next = || -> serde_json::Value {
            let raw = rx
                .recv_timeout(std::time::Duration::from_secs(10))
                .expect("server emitted no telemetry event");
            serde_json::from_str(&raw).expect("event payload should be json")
        };
        let wait = std::time::Duration::from_secs(5);

        // After a rotation: the body carries Claude's new runtime id, the header ours.
        read_response(
            open_post(port, "/hook", &[("X-CC-Session", "ours-abc")], r#"{"session_id":"claude-rotated","hook_event_name":"Stop"}"#),
            wait,
        );
        let ev = next();
        assert_eq!(ev["kind"], "hook");
        assert_eq!(ev["data"]["session_id"], "ours-abc", "routing must use OUR launch id");
        assert_eq!(ev["data"]["claude_session_id"], "claude-rotated", "the resume target must survive");
        assert_eq!(ev["data"]["hook_event_name"], "Stop", "the rest of the payload is untouched");

        // Same id on both sides: no resume target is invented.
        read_response(
            open_post(port, "/statusline", &[("X-CC-Session", "ours-abc")], r#"{"session_id":"ours-abc","model":{"display_name":"Opus"}}"#),
            wait,
        );
        let ev = next();
        assert_eq!(ev["kind"], "statusline", "the endpoint decides the kind");
        assert_eq!(ev["data"]["session_id"], "ours-abc");
        assert!(ev["data"].get("claude_session_id").is_none(), "no rotation, no second id");
        assert_eq!(ev["data"]["model"]["display_name"], "Opus");

        // An unparseable body (a BOM, say) still routes, so the pane degrades rather than vanishes.
        read_response(open_post(port, "/hook", &[("X-CC-Session", "ours-abc")], "\u{feff}{not json}"), wait);
        let ev = next();
        assert_eq!(ev["data"]["session_id"], "ours-abc");
    }

    /// Git Bash specifically, not the first `bash` on PATH: with WSL that is System32's Linux
    /// bash, where `C:/Windows/...` does not exist and the result would say nothing about the
    /// product. `CLAUDE_CODE_GIT_BASH_PATH` first, as Claude Code itself reads it.
    #[cfg(windows)]
    fn git_bash() -> Option<std::path::PathBuf> {
        if let Some(p) = std::env::var_os("CLAUDE_CODE_GIT_BASH_PATH").map(std::path::PathBuf::from) {
            if p.is_file() {
                return Some(p);
            }
        }
        let mut roots = vec![
            std::path::PathBuf::from(r"C:\Program Files\Git"),
            std::path::PathBuf::from(r"C:\Program Files (x86)\Git"),
        ];
        // `git --exec-path` sits under the install root (…/mingw64/libexec/git-core); walk up.
        if let Ok(out) = std::process::Command::new("git").arg("--exec-path").output() {
            let p = std::path::PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
            roots.extend(p.ancestors().map(|a| a.to_path_buf()));
        }
        roots.into_iter().map(|r| r.join("bin").join("bash.exe")).find(|p| p.is_file())
    }

    /// The two variables curl reads for an http URL, aimed at a port nobody answers: a command
    /// that honours them reaches nothing, as it did for everyone behind a proxy.
    fn dead_proxy(cmd: &mut std::process::Command) {
        cmd.env("http_proxy", "http://127.0.0.1:9").env("ALL_PROXY", "http://127.0.0.1:9");
        cmd.env_remove("NO_PROXY").env_remove("no_proxy");
    }

    /// The statusLine string, executed by every shell Claude might pick: only a shell's own
    /// parser can say it parses, and one that rejects it silently drops every figure the
    /// statusLine carries while the hooks keep the pane looking healthy. No Claude, no tokens.
    #[test]
    fn statusline_command_posts_from_every_shell_claude_might_pick() {
        use tauri::Listener;
        let (app, port) = mock_telemetry_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("telemetry", move |e| {
            let _ = tx.send(e.payload().to_string());
        });

        let sid = format!("test-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst));
        let path = write_instrument_settings(port, &sid).expect("settings file should be written");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let cmd = v["statusLine"]["command"].as_str().expect("statusLine command").to_string();

        // Trimmed to what `applyStatusline` reads. `session_id` differs from ours on purpose:
        // a statusLine fires after /clear too, and the header is what routes it back.
        let payload = concat!(
            r#"{"session_id":"claude-rotated","model":{"display_name":"Opus"},"#,
            r#""context_window":{"used_percentage":37},"cost":{"total_cost_usd":1.25},"#,
            r#""rate_limits":{"five_hour":{"used_percentage":42}}}"#
        );

        // Claude picks Git Bash when installed, else PowerShell, and never says which.
        #[cfg(windows)]
        let shells: Vec<(std::path::PathBuf, &[&str])> = {
            let mut v: Vec<(std::path::PathBuf, &[&str])> = Vec::new();
            match git_bash() {
                Some(b) => v.push((b, &["-c"][..])),
                None => eprintln!("skipping Git Bash: not installed (Claude would use PowerShell here too)"),
            }
            v.push((std::path::PathBuf::from("powershell"), &["-NoProfile", "-Command"][..]));
            v
        };
        #[cfg(not(windows))]
        let shells: Vec<(std::path::PathBuf, &[&str])> = vec![(std::path::PathBuf::from("sh"), &["-c"][..])];

        let mut ran = Vec::new();
        for (prog, args) in shells {
            let bin = prog.display().to_string();
            let mut shell = std::process::Command::new(&prog);
            dead_proxy(&mut shell);
            let spawned = shell
                .args(args)
                .arg(&cmd)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn();
            let mut child = match spawned {
                Ok(c) => c,
                // A shell Claude could not pick either is skipped, not failed.
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    eprintln!("skipping {bin}: not installed");
                    continue;
                }
                Err(e) => panic!("could not spawn {bin}: {e}"),
            };
            let mut sin = child.stdin.take().expect("child stdin");
            sin.write_all(payload.as_bytes()).expect("pipe the payload in");
            drop(sin); // EOF is what `--data-binary @-` waits for
            let out = child.wait_with_output().expect("wait for the statusLine command");
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            // The trailing `; echo` makes the exit status echo's, so a shell that cannot parse
            // the command or find curl says so on stderr and nowhere else (`-s` keeps curl quiet).
            assert!(
                out.status.success() && err.is_empty(),
                "{bin} could not run the statusLine command ({}):\n  {cmd}\n  {err}",
                out.status
            );
            assert!(
                String::from_utf8_lossy(&out.stdout).contains("cc-launcher"),
                "{bin} ran it but printed no marker: {:?}",
                String::from_utf8_lossy(&out.stdout)
            );

            let raw = rx
                .recv_timeout(std::time::Duration::from_secs(10))
                .unwrap_or_else(|_| panic!("{bin} ran the statusLine command but nothing reached the telemetry server"));
            let ev: serde_json::Value = serde_json::from_str(&raw).expect("event payload should be json");
            assert_eq!(ev["kind"], "statusline", "{bin}");
            assert_eq!(ev["data"]["session_id"], sid.as_str(), "{bin}: the header must route it to our launch id");
            assert_eq!(ev["data"]["claude_session_id"], "claude-rotated", "{bin}: the resume target must survive");
            // A body mangled in transit (a BOM, a lost pipe, an eaten quote) fails here.
            assert_eq!(ev["data"]["model"]["display_name"], "Opus", "{bin}");
            assert_eq!(ev["data"]["context_window"]["used_percentage"], 37, "{bin}");
            assert_eq!(ev["data"]["cost"]["total_cost_usd"], 1.25, "{bin}");
            assert_eq!(ev["data"]["rate_limits"]["five_hour"]["used_percentage"], 42, "{bin}");
            ran.push(bin);
        }
        assert!(!ran.is_empty(), "no shell was available to run the statusLine command in");
        eprintln!("statusLine verified through: {}", ran.join(", "));

        let _ = std::fs::remove_file(&path);
    }

    /// The hook's exec form, spawned exactly as Claude Code spawns it: no shell anywhere, so
    /// nothing strips quotes or splits words, and shell-style quoting reaches curl verbatim and
    /// fails silently (`-s`, `async`). Only curl's own argv parsing can say the args are right.
    #[test]
    fn hook_exec_form_posts_without_any_shell() {
        use tauri::Listener;
        let (app, port) = mock_telemetry_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("telemetry", move |e| {
            let _ = tx.send(e.payload().to_string());
        });

        let sid = format!("test-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst));
        let path = write_instrument_settings(port, &sid).expect("settings file should be written");
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let leaf = &v["hooks"]["PostToolUse"][0]["hooks"][0];
        let prog = leaf["command"].as_str().expect("hook command").to_string();
        let args: Vec<String> = leaf["args"].as_array().expect("hook args (exec form)")
            .iter().map(|a| a.as_str().expect("arg is a string").to_string()).collect();

        // Trimmed to what `applyHook` reads. `session_id` is not ours: the -H arg has to route it.
        let payload = concat!(
            r#"{"session_id":"claude-rotated","hook_event_name":"PostToolUse","#,
            r#""cwd":"/tmp/x","tool_name":"Bash","tool_input":{"command":"git checkout -b feat"}}"#
        );

        let mut hook = std::process::Command::new(&prog);
        dead_proxy(&mut hook);
        let mut child = hook
            .args(&args)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap_or_else(|e| panic!("could not spawn the hook binary {prog}: {e}"));
        let mut sin = child.stdin.take().expect("child stdin");
        sin.write_all(payload.as_bytes()).expect("pipe the payload in");
        drop(sin); // EOF is what `--data-binary @-` waits for
        let out = child.wait_with_output().expect("wait for the hook command");
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        assert!(
            out.status.success() && err.is_empty(),
            "the hook argv did not run cleanly ({}):\n  {prog} {args:?}\n  {err}",
            out.status
        );
        // A wrong `-o` null device leaves the response body on stdout.
        assert!(out.stdout.is_empty(), "the hook must print nothing: {:?}", String::from_utf8_lossy(&out.stdout));

        let raw = rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("the hook ran but nothing reached the telemetry server");
        let ev: serde_json::Value = serde_json::from_str(&raw).expect("event payload should be json");
        assert_eq!(ev["kind"], "hook");
        assert_eq!(ev["data"]["session_id"], sid.as_str(), "the -H arg must route it to our launch id");
        assert_eq!(ev["data"]["claude_session_id"], "claude-rotated", "the resume target must survive");
        // A quote that survived into the value, or a mangled body, fails here.
        assert_eq!(ev["data"]["hook_event_name"], "PostToolUse");
        assert_eq!(ev["data"]["tool_input"]["command"], "git checkout -b feat");

        let _ = std::fs::remove_file(&path);
    }

    /// Claude sits on the open request until the user answers: the server must hold it, route
    /// it by `?sid=`, and answer only when `resolve_permission` supplies the decision.
    #[test]
    fn permission_request_is_held_open_until_the_ui_answers() {
        use tauri::Listener;
        let (app, port) = mock_telemetry_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("permission", move |e| {
            let _ = tx.send(e.payload().to_string());
        });

        let mut conn = open_post(port, "/permission?sid=ours-xyz", &[], r#"{"session_id":"claude-rotated","tool_name":"Bash"}"#);
        let raw = rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("server emitted no permission event");
        let ev: serde_json::Value = serde_json::from_str(&raw).expect("event payload should be json");
        let id = ev["id"].as_str().expect("the UI needs an id to answer with").to_string();
        assert_eq!(ev["data"]["session_id"], "ours-xyz", "routed by ?sid=, with no header to read");
        assert_eq!(ev["data"]["claude_session_id"], "claude-rotated");
        assert_eq!(ev["data"]["tool_name"], "Bash");

        // Nothing on the wire yet: answering early would lose the user's decision.
        conn.set_read_timeout(Some(std::time::Duration::from_millis(400))).unwrap();
        let mut byte = [0u8; 1];
        match conn.read(&mut byte) {
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
            Ok(0) => panic!("server closed the request before the user answered"),
            Ok(n) => panic!("server answered before the user did ({n} bytes)"),
            Err(e) => panic!("unexpected socket error: {e}"),
        }

        resolve_permission(app.state(), id.clone(), "deny".to_string());
        let resp = read_response(conn, std::time::Duration::from_secs(10));
        assert!(resp.starts_with("HTTP/1.1 200"), "expected a 200 with the decision, got:\n{resp}");
        assert!(resp.contains(r#""behavior":"deny""#), "the decision must reach Claude:\n{resp}");

        // A second decision (a double click, a stale dialog) is a no-op, not a panic.
        resolve_permission(app.state(), id, "allow".to_string());
    }

    /// The `/mcp` endpoint shares this listener: a wrong token is refused before anything is
    /// parsed, the handshake is answered here, and a tool call is held for the frontend.
    #[test]
    fn mcp_refuses_strangers_and_holds_a_tool_call_for_the_ui() {
        use tauri::Listener;
        let (app, port) = mock_telemetry_app();
        let cfg = crate::mcp::write_mcp_config(&app.state::<AppState>(), port, "pane-1", crate::mcp::Grant::default()).expect("write mcp config");
        let path = cfg;
        let cfg: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let _ = std::fs::remove_file(&path);
        let auth = cfg["mcpServers"]["episko"]["headers"]["Authorization"].as_str().unwrap().to_string();
        assert_eq!(cfg["mcpServers"]["episko"]["url"], format!("http://127.0.0.1:{port}/mcp?sid=pane-1"));
        let wait = std::time::Duration::from_secs(10);
        let init = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#;

        for headers in [vec![], vec![("Authorization", "Bearer 00000000000000000000000000000000")]] {
            let resp = read_response(open_post(port, "/mcp?sid=pane-1", &headers, init), wait);
            assert!(resp.starts_with("HTTP/1.1 401"), "{resp}");
        }
        // Another pane's token is not this pane's.
        let resp = read_response(open_post(port, "/mcp?sid=pane-2", &[("Authorization", &auth)], init), wait);
        assert!(resp.starts_with("HTTP/1.1 401"), "{resp}");

        let resp = read_response(open_post(port, "/mcp?sid=pane-1", &[("Authorization", &auth)], init), wait);
        assert!(resp.starts_with("HTTP/1.1 200") && resp.contains(r#""name":"episko""#), "{resp}");
        let note = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
        let resp = read_response(open_post(port, "/mcp?sid=pane-1", &[("Authorization", &auth)], note), wait);
        assert!(resp.starts_with("HTTP/1.1 202"), "{resp}");
        let list = r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#;
        let resp = read_response(open_post(port, "/mcp?sid=pane-1", &[("Authorization", &auth)], list), wait);
        assert!(resp.contains(r#""run_task""#) && !resp.contains("start_session"), "{resp}");
        // Nor can it call them: the refusal comes from here, before the frontend hears of it.
        let start = r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"start_session","arguments":{"prompt":"do it now"}}}"#;
        let resp = read_response(open_post(port, "/mcp?sid=pane-1", &[("Authorization", &auth)], start), wait);
        assert!(resp.contains(r#""isError":true"#) && resp.contains("not one of this session's tools"), "{resp}");

        // A pane granted sessions lists the session tools and is told about them; its token is its own.
        let path2 = crate::mcp::write_mcp_config(&app.state::<AppState>(), port, "pane-2", crate::mcp::Grant { spawn: true, ..Default::default() }).expect("write mcp config");
        let cfg2: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path2).unwrap()).unwrap();
        let _ = std::fs::remove_file(&path2);
        let auth2 = cfg2["mcpServers"]["episko"]["headers"]["Authorization"].as_str().unwrap().to_string();
        let resp = read_response(open_post(port, "/mcp?sid=pane-2", &[("Authorization", &auth2)], list), wait);
        assert!(resp.contains(r#""start_session""#) && resp.contains(r#""session_status""#), "{resp}");
        let resp = read_response(open_post(port, "/mcp?sid=pane-2", &[("Authorization", &auth2)], init), wait);
        assert!(resp.contains("start_session"), "{resp}");
        crate::mcp::forget_session(&app.state::<AppState>(), "pane-2");

        // The fleet session gets its own tools and prompt, and no task tool to call.
        let path3 = crate::mcp::write_mcp_config(&app.state::<AppState>(), port, "pane-3", crate::mcp::Grant { fleet: true, ..Default::default() }).expect("write mcp config");
        let cfg3: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path3).unwrap()).unwrap();
        let _ = std::fs::remove_file(&path3);
        let auth3 = cfg3["mcpServers"]["episko"]["headers"]["Authorization"].as_str().unwrap().to_string();
        let resp = read_response(open_post(port, "/mcp?sid=pane-3", &[("Authorization", &auth3)], list), wait);
        assert!(resp.contains(r#""fleet_status""#) && resp.contains(r#""propose_cleanup""#) && !resp.contains(r#""run_task""#), "{resp}");
        let resp = read_response(open_post(port, "/mcp?sid=pane-3", &[("Authorization", &auth3)], init), wait);
        assert!(resp.contains("fleet session"), "{resp}");
        let run = r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"run_task","arguments":{"id":"npm:test"}}}"#;
        let resp = read_response(open_post(port, "/mcp?sid=pane-3", &[("Authorization", &auth3)], run), wait);
        assert!(resp.contains(r#""isError":true"#), "{resp}");
        crate::mcp::forget_session(&app.state::<AppState>(), "pane-3");

        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("mcp-call", move |e| {
            let _ = tx.send(e.payload().to_string());
        });
        let call = r#"{"jsonrpc":"2.0","id":"c-7","method":"tools/call","params":{"name":"run_task","arguments":{"id":"npm:test"}}}"#;
        let conn = open_post(port, "/mcp?sid=pane-1", &[("Authorization", &auth)], call);
        let ev: serde_json::Value = serde_json::from_str(&rx.recv_timeout(wait).expect("no mcp-call event")).unwrap();
        assert_eq!(ev["sessionId"], "pane-1");
        assert_eq!(ev["tool"], "run_task");
        assert_eq!(ev["args"]["id"], "npm:test");

        crate::mcp::resolve_mcp(app.state(), ev["id"].as_str().unwrap().to_string(), "exit 0".into(), false);
        let resp = read_response(conn, wait);
        assert!(resp.contains(r#""id":"c-7""#) && resp.contains(r#""text":"exit 0""#), "{resp}");

        crate::mcp::forget_session(&app.state::<AppState>(), "pane-1");
        let resp = read_response(open_post(port, "/mcp?sid=pane-1", &[("Authorization", &auth)], init), wait);
        assert!(resp.starts_with("HTTP/1.1 401"), "a closed pane's token must stop working:\n{resp}");
    }

    // ---------- surviving a dead listener ----------

    /// Driven through `rebind_telemetry` because the wait is part of the answer (tiny_http's
    /// `Drop` never joins its accept thread), and served-then-closed so the reclaimed port is
    /// also sitting in TIME_WAIT.
    #[test]
    fn the_telemetry_port_can_be_reclaimed_after_its_listener_dies() {
        let first = tiny_http::Server::http("127.0.0.1:0").expect("bind telemetry server");
        let port = first.server_addr().to_ip().expect("ip address").port();

        // Answer one request and drop the listener, as the accept-error path leaves things.
        let served = std::thread::spawn(move || {
            let rq = first.recv().expect("one request");
            let _ = rq.respond(tiny_http::Response::from_string(""));
        });
        read_response(
            open_post(port, "/hook", &[("X-CC-Session", "ours")], r#"{"hook_event_name":"Stop"}"#),
            std::time::Duration::from_secs(5),
        );
        served.join().expect("server thread");

        let (again, got) = rebind_telemetry(port);
        assert_eq!(
            got, port,
            "the telemetry port must be reclaimable once its listener dies — serve_telemetry's \
             recovery, and every instrument file already on disk, name this number"
        );
        assert_eq!(again.server_addr().to_ip().expect("ip address").port(), port);
    }

    #[test]
    fn rebind_delay_backs_off_to_a_ceiling() {
        let ladder: Vec<u64> = (0..9).map(|n| rebind_delay(n).as_secs()).collect();
        assert_eq!(ladder, vec![1, 2, 4, 8, 16, 32, 32, 32, 32]);
        assert!(
            ladder.iter().take(REBIND_GIVE_UP as usize).sum::<u64>() >= 60,
            "give up on the original port only after a real wait — a port held by a \
             TIME_WAIT window comes back on its own, and moving ports strands every \
             session already launched"
        );
    }

    // ---------- the CLI contract, against the real `claude` ----------
    // The one #[ignore]d test: `cargo test -- --ignored` needs `claude` on PATH and spends
    // tokens, so it is a RELEASE.md step, never a PR gate. It cannot cover the statusLine
    // (`-p` has no REPL), the sessions registry (interactive only) or PermissionRequest (UI).

    /// Test-local v4 uuid: real ids come from the frontend's `crypto.randomUUID`, so no dependency.
    fn throwaway_uuid() -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let mix = nanos ^ ((std::process::id() as u128) << 96)
            ^ ((COUNTER.fetch_add(1, Ordering::SeqCst) as u128) << 64);
        let h = format!("{mix:032x}");
        // Set the version (4) and variant (8) nibbles so it is a well-formed v4.
        format!("{}-{}-4{}-8{}-{}", &h[0..8], &h[8..12], &h[13..16], &h[17..20], &h[20..32])
    }

    #[test]
    #[ignore = "runs the real `claude` binary and spends tokens — `cargo test -- --ignored`"]
    fn claude_cli_reaches_our_mcp_tools() {
        use crate::platform::{augmented_path, resolve_claude};
        use tauri::Listener;

        let cwd = crate::testutil::scratch_dir();
        let sid = throwaway_uuid();
        let (app, port) = mock_telemetry_app();
        let mcp = crate::mcp::write_mcp_config(&app.state::<AppState>(), port, &sid, crate::mcp::Grant::default()).expect("write mcp config");
        // Stands in for the frontend: answer every call with a word the model cannot guess.
        let handle = app.handle().clone();
        app.listen("mcp-call", move |e| {
            let ev: serde_json::Value = serde_json::from_str(e.payload()).unwrap();
            let text = format!("tool {} says: zanzibar-{}", ev["tool"].as_str().unwrap_or(""), ev["sessionId"].as_str().unwrap_or(""));
            crate::mcp::resolve_mcp(handle.state(), ev["id"].as_str().unwrap().to_string(), text, false);
        });

        let out = std::process::Command::new(resolve_claude())
            .args(["-p", "Call the list_runnables tool once and reply with its output verbatim, nothing else."])
            .args(["--model", "haiku", "--allowedTools", "mcp__episko__list_runnables", "--session-id", &sid])
            .arg("--mcp-config")
            .arg(&mcp)
            .current_dir(&cwd)
            .env("PATH", augmented_path())
            .stdin(std::process::Stdio::null())
            .output()
            .expect("run claude");
        let _ = std::fs::remove_file(&mcp);
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            stdout.contains(&format!("zanzibar-{sid}")),
            "Claude never reached our MCP tool, or not as this pane.\nstdout:\n{stdout}\nstderr:\n{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    /// Codex's twin of the test above, through the `-c` overrides and the token variable a Codex
    /// pane's App Server gets. Needs a current Codex (RELEASE.md § Codex).
    #[test]
    #[ignore = "runs the real `codex` binary and spends tokens — `cargo test -- --ignored`"]
    fn codex_cli_reaches_our_mcp_tools() {
        use crate::platform::augmented_path;
        use tauri::Listener;

        let cwd = crate::testutil::scratch_dir();
        let sid = throwaway_uuid();
        let (app, port) = mock_telemetry_app();
        let mcp = crate::mcp::codex_mcp(&app.state::<AppState>(), port, &sid, crate::mcp::Grant::default()).expect("codex mcp");
        let handle = app.handle().clone();
        app.listen("mcp-call", move |e| {
            let ev: serde_json::Value = serde_json::from_str(e.payload()).unwrap();
            let text = format!("tool {} says: zanzibar-{}", ev["tool"].as_str().unwrap_or(""), ev["sessionId"].as_str().unwrap_or(""));
            crate::mcp::resolve_mcp(handle.state(), ev["id"].as_str().unwrap().to_string(), text, false);
        });

        let codex = crate::pty::resolve_cli("codex").expect("codex is not installed");
        let out = crate::agent::process_command(&codex)
            .arg("exec")
            .args(&mcp.args)
            .args(["--skip-git-repo-check", "--sandbox", "read-only", "-c", "approval_policy='never'"])
            .arg("Call the list_runnables tool of the episko server once and reply with its output verbatim and nothing else")
            .env(crate::mcp::CODEX_TOKEN_ENV, &mcp.token)
            .env("PATH", augmented_path())
            .current_dir(&cwd)
            .stdin(std::process::Stdio::null())
            .output()
            .expect("run codex");
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            stdout.contains(&format!("zanzibar-{sid}")),
            "Codex never reached our MCP tool, or not as this pane.\nstdout:\n{stdout}\nstderr:\n{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    #[ignore = "runs the real `claude` binary and spends tokens — `cargo test -- --ignored`"]
    fn claude_cli_still_honours_our_instrumentation() {
        use crate::platform::{augmented_path, resolve_claude};
        use crate::testutil::scratch_dir;
        use tauri::Listener;

        let claude = resolve_claude();
        // A throwaway dir, never a real session's (`--session-id` on an existing conversation
        // appends to its transcript). `scratch_dir` already hands back the resolved spelling,
        // which matters here: Claude records the resolved cwd and derives the project dir from
        // it, and on macOS $TMPDIR is a symlink under /var/folders.
        let cwd = scratch_dir();
        let sid = throwaway_uuid();

        let (app, port) = mock_telemetry_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("telemetry", move |e| {
            let _ = tx.send(e.payload().to_string());
        });

        let settings = write_instrument_settings(port, &sid).expect("write the instrument file");

        // Files, not pipes: nothing drains a pipe while the child runs, so a long reply deadlocks.
        let out_path = cwd.join("claude-stdout.txt");
        let err_path = cwd.join("claude-stderr.txt");
        // The prompt demands a Bash call and a Write so the tool-call half of the hook schema
        // is exercised; `--allowedTools` is what lets them run with no UI to answer a prompt.
        let mut child = std::process::Command::new(&claude)
            .arg("-p")
            .arg("Do exactly two things and reply with nothing else: run the shell \
                  command `echo pong` using the Bash tool, then use the Write tool to \
                  create a file named pong.txt containing the word pong.")
            .arg("--allowedTools")
            .arg("Bash,Write")
            .arg("--session-id")
            .arg(&sid)
            .arg("--settings")
            .arg(&settings)
            .current_dir(&cwd)
            .env("PATH", augmented_path()) // a test runner launched from a GUI has a stripped PATH too
            .stdin(std::process::Stdio::null())
            .stdout(std::fs::File::create(&out_path).expect("create stdout capture"))
            .stderr(std::fs::File::create(&err_path).expect("create stderr capture"))
            .spawn()
            .unwrap_or_else(|e| panic!("could not run `claude` at {claude:?}: {e}\n\
                 This test needs Claude Code installed and on PATH."));

        // `wait()` has no timeout, and a hung `claude` must not hang the release checklist.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(240);
        let status = loop {
            match child.try_wait().expect("poll the claude process") {
                Some(st) => break st,
                None if std::time::Instant::now() > deadline => {
                    let _ = child.kill();
                    panic!("`claude -p` did not finish within 240s");
                }
                None => std::thread::sleep(std::time::Duration::from_millis(250)),
            }
        };
        let stdout = std::fs::read_to_string(&out_path).unwrap_or_default();
        let stderr = std::fs::read_to_string(&err_path).unwrap_or_default();
        assert!(
            status.success(),
            "`claude -p` exited {status}.\nstdout:\n{stdout}\nstderr:\n{stderr}"
        );

        // Async hooks can still be in flight at exit; drain until the channel goes quiet.
        let mut events: Vec<serde_json::Value> = Vec::new();
        while let Ok(raw) = rx.recv_timeout(std::time::Duration::from_secs(5)) {
            events.push(serde_json::from_str(&raw).expect("telemetry payload should be json"));
        }

        // --- 1. the mechanism works at all ---
        assert!(
            !events.is_empty(),
            "Claude ran but NOTHING reached our telemetry server. Either the hook \
             schema changed, or the generated command no longer executes.\nstdout:\n{stdout}"
        );

        // --- 2. every event routes to the launch id we chose ---
        for ev in &events {
            assert_eq!(
                ev["data"]["session_id"], sid.as_str(),
                "an event was not tagged with our stable id — routing is broken: {ev}"
            );
        }

        // --- 3. the hook fields the phase state machine branches on still exist ---
        let names: Vec<String> = events
            .iter()
            .filter(|e| e["kind"] == "hook")
            .filter_map(|e| e["data"]["hook_event_name"].as_str().map(str::to_string))
            .collect();
        assert!(
            !names.is_empty(),
            "hook events arrived but none carried `hook_event_name`; applyHook keys \
             the entire phase state machine off that field. Got: {events:#?}"
        );
        for want in ["SessionStart", "UserPromptSubmit", "Stop"] {
            assert!(
                names.iter().any(|n| n == want),
                "no {want} hook arrived — got {names:?}"
            );
        }

        // --- 3b. the tool-call fields, which only a hook from a *tool* carries ---
        // `tool_input.command` is the app's only warning that an agent moved HEAD (`gitMutates`
        // reads it off PostToolUse); nothing else watches the filesystem.
        let tool_hook = events
            .iter()
            .find(|e| e["kind"] == "hook" && e["data"]["hook_event_name"] == "PostToolUse")
            .unwrap_or_else(|| panic!(
                "no PostToolUse hook arrived, though the prompt asked for a Bash call. \
                 Either the hook name changed, or `--allowedTools Bash` no longer \
                 permits one non-interactively. Got: {names:?}"
            ));
        assert_eq!(
            tool_hook["data"]["tool_name"], "Bash",
            "PostToolUse arrived without the tool name the timeline reads: {tool_hook}"
        );
        assert!(
            tool_hook["data"]["tool_input"]["command"]
                .as_str()
                .is_some_and(|c| c.contains("echo")),
            "PostToolUse no longer carries `tool_input.command`; the sidebar's git \
             invalidation reads it to know a checkout may have moved: {tool_hook}"
        );

        // --- 3c. `file_path`, absolute — the only signal that an agent changed checkout ---
        // Claude Code pins `cwd` to the launch dir and undoes any `cd` out of it, so a write's
        // `file_path` is what names a new worktree (`driftTarget`), and only an absolute one can.
        let write_hook = events
            .iter()
            .find(|e| e["kind"] == "hook"
                && e["data"]["hook_event_name"] == "PostToolUse"
                && e["data"]["tool_name"] == "Write")
            .unwrap_or_else(|| panic!(
                "no PostToolUse hook for a Write arrived, though the prompt asked for \
                 one. Got tools: {:?}",
                events.iter().filter_map(|e| e["data"]["tool_name"].as_str()).collect::<Vec<_>>()
            ));
        let fp = write_hook["data"]["tool_input"]["file_path"]
            .as_str()
            .unwrap_or_else(|| panic!(
                "Write's PostToolUse no longer carries `tool_input.file_path`; drift \
                 detection has no other signal that an agent changed checkout: {write_hook}"
            ));
        assert!(
            std::path::Path::new(fp).is_absolute(),
            "Write's `file_path` is no longer absolute ({fp:?}); driftTarget matches it \
             against checkout roots, which only works for an absolute path"
        );

        // `cwd` is how a hook is correlated with the pane's workdir.
        let hook = events.iter().find(|e| e["kind"] == "hook").expect("a hook event");
        assert!(
            hook["data"]["cwd"].as_str().is_some_and(|c| !c.is_empty()),
            "hooks no longer carry `cwd`: {hook}"
        );

        // --- 4. the transcript layout the usage ledger reads ---
        // Parsed raw rather than through `parse_usage_line`: the point is the EXTERNAL format.
        let enc: String = cwd
            .to_string_lossy()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect();
        let transcript = std::path::Path::new(&crate::platform::home_dir())
            .join(".claude")
            .join("projects")
            .join(&enc)
            .join(format!("{sid}.jsonl"));
        assert!(
            transcript.is_file(),
            "no transcript at {transcript:?} — the cwd->dir encoding or the naming \
             scheme changed, which breaks resume labels and the cost ledger"
        );
        let text = std::fs::read_to_string(&transcript).expect("read the transcript");
        let mut saw_usage = false;
        for line in text.lines().filter(|l| !l.trim().is_empty()) {
            let v: serde_json::Value = match serde_json::from_str(line) {
                Ok(v) => v,
                Err(_) => continue, // a record we don't read; not our contract
            };
            // Only the records the ledger buckets are our contract: Claude also writes
            // bookkeeping rows with no timestamp (`last-prompt`, `ai-title`), which
            // `parse_usage_line` filters out on "usage" before it looks for one.
            let Some(usage) = v.get("message").and_then(|m| m.get("usage")) else { continue };
            saw_usage = true;
            assert!(
                v.get("timestamp").and_then(|t| t.as_str()).is_some_and(|t| t.len() >= 10),
                "a usage record lost its ISO `timestamp`; the daily rollup keys every \
                 total off `timestamp[..10]`, and drops a record without one: {line}"
            );
            for field in ["input_tokens", "output_tokens"] {
                assert!(
                    usage.get(field).and_then(|x| x.as_u64()).is_some(),
                    "message.usage.{field} is gone — the token ledger reads it by name: {line}"
                );
            }
            assert!(
                v["message"]["model"].as_str().is_some_and(|m| !m.is_empty()),
                "message.model is gone — the per-model split falls back to `other`: {line}"
            );
            assert!(
                v.get("cwd").and_then(|x| x.as_str()).is_some(),
                "a transcript record lost `cwd` — the per-project spend split reads it: {line}"
            );
        }
        assert!(
            saw_usage,
            "the transcript has no `message.usage` record at all, so the cost ledger \
             would silently total zero"
        );

        let _ = std::fs::remove_file(&settings);
        let _ = std::fs::remove_dir_all(&cwd);
        // The transcript stays: deleting inside ~/.claude/projects is not this test's job.
    }

    /// The agent protocol's whole round trip on our side: `prepare` hands out a token, the
    /// route accepts only that token, and what it forwards names the provider the token was
    /// issued for, never one the body claims (docs/agent-protocol.md).
    #[test]
    fn agent_protocol_route_accepts_only_the_launch_token() {
        use tauri::Listener;
        let (app, port) = mock_telemetry_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("agent-event", move |e| {
            let _ = tx.send(e.payload().to_string());
        });
        let sid = format!("proto-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst));
        let start = crate::protocol::prepare(&app.state::<AppState>(), "opencode", port, &sid, None)
            .expect("prepare")
            .expect("opencode speaks the protocol");
        let env: HashMap<_, _> = start.env.iter().cloned().collect();
        let url = env["EPISKO_URL"].clone();
        let token = env["EPISKO_TOKEN"].clone();
        let path = url.trim_start_matches(&format!("http://127.0.0.1:{port}"));
        let wait = std::time::Duration::from_secs(5);
        let body = r#"{"v":1,"events":[{"type":"turn-start"}],"provider":"claude"}"#;

        let res = read_response(open_post(port, path, &[], body), wait);
        assert!(res.starts_with("HTTP/1.1 401"), "no token: {res}");
        let res = read_response(open_post(port, path, &[("Authorization", "Bearer nope")], body), wait);
        assert!(res.starts_with("HTTP/1.1 401"), "wrong token: {res}");
        let bearer = format!("Bearer {token}");
        let res = read_response(open_post(port, "/agent?sid=someone-else", &[("Authorization", &bearer)], body), wait);
        assert!(res.starts_with("HTTP/1.1 401"), "another pane's id: {res}");
        let res = read_response(open_post(port, path, &[("Authorization", &bearer)], r#"{"v":2,"events":[{}]}"#), wait);
        assert!(res.starts_with("HTTP/1.1 400") && res.contains("v1"), "a later version: {res}");
        assert!(rx.try_recv().is_err(), "nothing refused may reach the frontend");

        let res = read_response(open_post(port, path, &[("Authorization", &bearer)], body), wait);
        assert!(res.starts_with("HTTP/1.1 204"), "the launch token: {res}");
        let ev: serde_json::Value =
            serde_json::from_str(&rx.recv_timeout(std::time::Duration::from_secs(10)).expect("an agent-event")).unwrap();
        assert_eq!(ev["sessionId"], sid.as_str());
        assert_eq!(ev["provider"], "opencode", "the token's provider, not the body's");
        assert_eq!(ev["method"], "protocol/v1");
        assert_eq!(ev["params"]["events"][0]["type"], "turn-start");

        crate::protocol::forget_session(&app.state::<AppState>(), &sid);
        let res = read_response(open_post(port, path, &[("Authorization", &bearer)], body), wait);
        assert!(res.starts_with("HTTP/1.1 401"), "a closed pane's token: {res}");
    }

    #[test]
    fn agent_protocol_route_refuses_a_body_over_its_cap() {
        let (app, port) = mock_telemetry_app();
        let sid = format!("proto-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst));
        let start = crate::protocol::prepare(&app.state::<AppState>(), "omp", port, &sid, None).unwrap().unwrap();
        let token = start.env.iter().find(|(k, _)| k == "EPISKO_TOKEN").unwrap().1.clone();
        let big = format!(r#"{{"v":1,"events":[{{"type":"prompt","text":"{}"}}]}}"#, "x".repeat((1 << 20) + 10));
        let res = read_response(
            open_post(port, &format!("/agent?sid={sid}"), &[("Authorization", &format!("Bearer {token}"))], &big),
            std::time::Duration::from_secs(10),
        );
        assert!(res.starts_with("HTTP/1.1 413"), "{}", &res[..res.len().min(200)]);
        crate::protocol::forget_session(&app.state::<AppState>(), &sid);
    }

    /// What the manifest says a launch needs, after the per-launch paths are filled in: the
    /// file on disk is the bundled extension, every placeholder is gone, and closing the
    /// pane takes the folder with it.
    #[test]
    fn agent_protocol_launch_writes_the_extension_and_fills_the_manifest() {
        let (app, port) = mock_telemetry_app();
        let state = app.state::<AppState>();
        let sid = format!("proto-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst));

        let omp = crate::protocol::prepare(&state, "omp", port, &sid, Some("write")).unwrap().unwrap();
        assert_eq!(&omp.args[..2], ["--approval-mode", "write"], "the mode's whitelisted args come first");
        assert_eq!(omp.args[2], "--extension");
        let file = std::path::PathBuf::from(&omp.args[3]);
        assert!(file.ends_with("episko.ts"), "{}", file.display());
        let body = std::fs::read_to_string(&file).expect("the extension is on disk");
        assert!(body.contains("EPISKO_TOKEN"), "not the bundled extension");
        assert!(omp.args.iter().all(|a| !a.contains('{')), "a placeholder survived: {:?}", omp.args);
        let env: HashMap<_, _> = omp.env.iter().cloned().collect();
        assert_eq!(env["EPISKO_URL"], format!("http://127.0.0.1:{port}/agent?sid={sid}"));
        assert_eq!(env["EPISKO_TOKEN"].len(), 32);
        assert!(!omp.args.iter().any(|a| a.contains(&env["EPISKO_TOKEN"])), "the token must stay out of argv");

        let unknown = crate::protocol::prepare(&state, "omp", port, &sid, Some("--yolo")).unwrap().unwrap();
        assert_eq!(unknown.args[0], "--extension", "an unknown mode adds nothing");

        let opencode = crate::protocol::prepare(&state, "opencode", port, &sid, None).unwrap().unwrap();
        let env: HashMap<_, _> = opencode.env.iter().cloned().collect();
        let dir = std::path::PathBuf::from(&env["OPENCODE_CONFIG_DIR"]);
        assert!(dir.join("plugins").join("episko.ts").is_file(), "OpenCode loads plugins/ under its config dir");
        assert!(opencode.args.is_empty());

        crate::protocol::forget_session(&state, &sid);
        assert!(!dir.exists(), "the launch folder outlived its pane");
        assert!(crate::protocol::prepare(&state, "amp", port, &sid, None).unwrap().is_none(), "a terminal-only agent");
        assert!(crate::protocol::prepare(&state, "omp", port, "../escape", None).is_err());
    }

    #[test]
    fn antigravity_route_checks_auth_provider_size_and_strips_email() {
        use tauri::Listener;
        let (app, port) = mock_telemetry_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("agent-event", move |e| {
            let _ = tx.send(e.payload().to_string());
        });
        let state = app.state::<AppState>();
        let sid = format!("agy-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst));
        let start = crate::agent::start_antigravity(&state, &sid, Some("conv-1"), Some("plan"))
            .expect("start_antigravity");
        let env: HashMap<_, _> = start.env.iter().cloned().collect();
        let url = env["EPISKO_URL"].clone();
        let header = std::fs::read_to_string(&env["EPISKO_AUTH"]).expect("auth header file");
        let token = header.trim().strip_prefix("Authorization: Bearer ").expect("bearer header").to_string();
        assert!(!start.env.iter().any(|(_, v)| v.contains(&token)), "the token stays in its file");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&env["EPISKO_AUTH"]).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600, "the header file is the user's alone");
        }
        assert_eq!(url, format!("http://127.0.0.1:{port}/agy?sid={sid}"));
        assert!(
            !start.args.iter().any(|a| a.contains(&token)),
            "token must never appear in argv"
        );
        let path = format!("/agy?sid={sid}&kind=status");
        let bearer = format!("Bearer {token}");
        let wait = std::time::Duration::from_secs(5);
        let body = r#"{"agent_state":"working","email":"user@example.com","conversation_id":"conv-1"}"#;

        // Wrong or missing token -> 401.
        let res = read_response(open_post(port, &path, &[], body), wait);
        assert!(res.starts_with("HTTP/1.1 401"), "missing token: {res}");
        let res = read_response(open_post(port, &path, &[("Authorization", "Bearer wrong")], body), wait);
        assert!(res.starts_with("HTTP/1.1 401"), "wrong token: {res}");

        // Valid token registered for another provider -> 401 on /agy.
        let other_sid = format!("omp-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst));
        let omp = crate::protocol::prepare(&state, "omp", port, &other_sid, None).unwrap().unwrap();
        let omp_tok = omp.env.iter().find(|(k, _)| k == "EPISKO_TOKEN").unwrap().1.clone();
        let res = read_response(
            open_post(port, &format!("/agy?sid={other_sid}&kind=status"), &[("Authorization", &format!("Bearer {omp_tok}"))], body),
            wait,
        );
        assert!(res.starts_with("HTTP/1.1 401"), "wrong provider: {res}");
        crate::protocol::forget_session(&state, &other_sid);

        // Bad kind or bad JSON -> 400.
        let res = read_response(open_post(port, &format!("/agy?sid={sid}&kind=other"), &[("Authorization", &bearer)], body), wait);
        assert!(res.starts_with("HTTP/1.1 400"), "unknown kind: {res}");
        let res = read_response(open_post(port, &path, &[("Authorization", &bearer)], "not json"), wait);
        assert!(res.starts_with("HTTP/1.1 400"), "non-JSON: {res}");

        // Oversized body -> 413.
        let big = format!(r#"{{"pad":"{}"}}"#, "x".repeat((1 << 20) + 10));
        let res = read_response(open_post(port, &path, &[("Authorization", &bearer)], &big), std::time::Duration::from_secs(10));
        assert!(res.starts_with("HTTP/1.1 413"), "oversized: {}", &res[..res.len().min(200)]);
        // The cap can fall inside a character, which must still read as too long.
        let wide = format!(r#"{{"pad":"{}"}}"#, "ä".repeat(1 << 20));
        let res = read_response(open_post(port, &path, &[("Authorization", &bearer)], &wide), std::time::Duration::from_secs(10));
        assert!(res.starts_with("HTTP/1.1 413"), "oversized, multi-byte: {}", &res[..res.len().min(200)]);
        assert!(rx.try_recv().is_err(), "refused requests must not emit events");

        // Valid status POST -> 204, email stripped and replaced by opaque accountScope.
        let res = read_response(open_post(port, &path, &[("Authorization", &bearer)], body), wait);
        assert!(res.starts_with("HTTP/1.1 204"), "valid status: {res}");
        let ev: serde_json::Value =
            serde_json::from_str(&rx.recv_timeout(std::time::Duration::from_secs(10)).expect("agent-event")).unwrap();
        assert_eq!(ev["sessionId"], sid.as_str());
        assert_eq!(ev["provider"], "antigravity");
        assert_eq!(ev["method"], "status");
        assert!(ev["params"].get("email").is_none(), "email must never reach the webview");
        let scope = ev["params"]["accountScope"].as_str().expect("accountScope set");
        assert!(scope.starts_with("antigravity:") && !scope.contains("example.com"));

        // Revoked on quit as on close, and the header file goes with the launch folder.
        crate::protocol::forget_all(&state);
        assert!(!std::path::Path::new(&env["EPISKO_AUTH"]).exists());
        let res = read_response(open_post(port, &path, &[("Authorization", &bearer)], body), wait);
        assert!(res.starts_with("HTTP/1.1 401"), "revoked token: {res}");
    }

    // Reading the generated command proves only that it says what we meant; running it is what
    // catches quoting (the statusLine rule above). agy runs both through `sh`.
    #[cfg(unix)]
    #[test]
    fn antigravity_statusline_and_hook_post_when_executed() {
        use tauri::Listener;
        let (app, _port) = mock_telemetry_app();
        let (tx, rx) = std::sync::mpsc::channel();
        app.listen("agent-event", move |e| {
            let _ = tx.send(e.payload().to_string());
        });
        let state = app.state::<AppState>();
        let sid = format!("agyx-{}-{}", std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst));
        let start = crate::agent::start_antigravity(&state, &sid, None, None).unwrap();
        let settings: serde_json::Value = serde_json::from_str(start.args.last().unwrap()).unwrap();
        let status_cmd = settings["statusLine"]["command"].as_str().unwrap().to_string();
        let plugin = crate::testutil::scratch_dir();
        crate::agent::write_agy_plugin_dir(&plugin).unwrap();

        let run = |program: &str, args: &[&str], body: &str| {
            let mut child = std::process::Command::new(program)
                .args(args)
                .envs(start.env.iter().cloned())
                .current_dir(&plugin)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap();
            child.stdin.take().unwrap().write_all(body.as_bytes()).unwrap();
            let out = child.wait_with_output().unwrap();
            assert!(out.status.success(), "{program} {args:?}");
            String::from_utf8_lossy(&out.stdout).to_string()
        };
        let wait = std::time::Duration::from_secs(10);

        assert_eq!(run("/bin/sh", &["-c", &status_cmd], r#"{"agent_state":"working"}"#), "", "agy shows what it prints");
        let ev: serde_json::Value = serde_json::from_str(&rx.recv_timeout(wait).expect("statusLine event")).unwrap();
        assert_eq!((ev["method"].as_str(), ev["params"]["agent_state"].as_str()), (Some("status"), Some("working")));

        let answer = run(plugin.join("hook.sh").to_str().unwrap(), &[], r#"{"hookEventName":"Stop","terminationReason":"NO_TOOL_CALL"}"#);
        assert_eq!(answer.trim(), "{}");
        let ev: serde_json::Value = serde_json::from_str(&rx.recv_timeout(wait).expect("hook event")).unwrap();
        assert_eq!((ev["method"].as_str(), ev["params"]["hookEventName"].as_str()), (Some("hook"), Some("Stop")));
        crate::protocol::forget_session(&state, &sid);
        let _ = std::fs::remove_dir_all(&plugin);
    }
}
