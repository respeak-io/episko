// The Episko MCP server a Claude pane is launched with (`--mcp-config`): JSON-RPC over the
// telemetry listener's `/mcp`, answered here for the protocol and by the frontend for every
// tool call, since the task launch path lives there. docs/mcp.md.

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use crate::telemetry::{header_value, query_param};
use crate::AppState;

const PROTOCOL: &str = "2025-06-18";

/// Read into the agent's system prompt by Claude Code; the one steering lever that costs nothing.
const INSTRUCTIONS: &str = "You are running inside Episko, a desktop app that hosts several coding-agent \
sessions side by side. Run this project's tests, builds, lint and type checks through `run_task` \
rather than Bash: the run gets its own pane the user can watch and stop, with their PATH, their \
task overrides and their inputs. Use Bash freely for one-off commands no task covers. Ids are \
`<source>:<name>` (npm:test, just:lint, episko:typecheck); guess one, and a miss lists them all. \
Every call is its own run, so parallel calls run in parallel. If you work in a git worktree of \
your own, pass its path as `cwd`, or the task runs in this session's folder instead. \
To bring up a dev server, a desktop app or the whole dev environment, use `run_task` too, never \
Bash with run_in_background: it answers once the thing is up, with its addresses, and it keeps \
running in its pane. Call `stack_status` first to see what of this repository is already running \
across its worktrees (panes, containers, ports, pages); the project's own scripts reuse a shared \
database or container, so starting the dev task in your checkout is usually right.";

/// Appended for a pane that may start sessions of its own (docs/mcp.md § Sessions).
const SPAWN_INSTRUCTIONS: &str = " To hand a piece of work to a full agent of its own, one the user \
can watch, talk to and review in Episko, call `start_session` with a complete brief: it starts a new \
Claude session, by default in a git worktree on a new branch, and returns at once. Prefer it to an \
in-process subagent when the work is a change worth reviewing on its own branch. `session_status` \
waits for one to finish its turn and reports its answer; `list_sessions` shows what runs.";

/// What a pane's `--mcp-config` token unlocks: the token itself, and whether `start_session` is
/// among its tools, decided at launch (Settings › Launching, and how deep the pane already is).
pub(crate) struct McpGrant {
    token: String,
    spawn: bool,
}

/// 128 bits from the OS, hex. A tool call can launch processes, so the endpoint is not open
/// to whatever else on the machine (or a rebinding web page) can reach 127.0.0.1.
pub(crate) fn token() -> Result<String, String> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|e| format!("mcp token: {e}"))?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// The per-launch `--mcp-config` file. A file and not an inline argument, because an
/// argument (and the token in it) is readable by every user through `ps`.
pub(crate) fn write_mcp_config(state: &AppState, port: u16, session_id: &str, spawn: bool) -> std::io::Result<String> {
    let tok = token().map_err(std::io::Error::other)?;
    let mut dir = std::env::temp_dir();
    dir.push("cc-launcher");
    std::fs::create_dir_all(&dir)?;
    let cfg = json!({ "mcpServers": { "episko": {
        "type": "http",
        "url": format!("http://127.0.0.1:{port}/mcp?sid={session_id}"),
        "headers": { "Authorization": format!("Bearer {tok}") },
    }}});
    let path = dir.join(format!("mcp-{session_id}.json"));
    std::fs::write(&path, serde_json::to_string_pretty(&cfg)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    }
    state.mcp_tokens.lock().unwrap().insert(session_id.to_string(), McpGrant { token: tok, spawn });
    Ok(path.to_string_lossy().to_string())
}

pub(crate) fn forget_session(state: &AppState, session_id: &str) {
    state.mcp_tokens.lock().unwrap().remove(session_id);
}

fn tools(spawn: bool) -> Value {
    let wait = json!({ "type": "integer", "minimum": 0, "maximum": 45,
        "description": "Seconds to wait before answering with a handle (default and most 45: a call held longer is cut off by the client). A run still going after that keeps running; task_status waits again." });
    let cwd = json!({ "type": "string",
        "description": "A checkout of this repository to run in, such as your own git worktree. Defaults to the session's folder." });
    let mut list = json!([
        {
            "name": "list_runnables",
            "description": "List the tasks this project defines (package.json scripts, justfile recipes, \
VS Code tasks, Makefile targets, .episko/tasks.toml, ...) as Episko discovers them for this session's \
folder, with the id run_task takes and the command each runs.",
            "inputSchema": { "type": "object", "properties": { "cwd": cwd } },
        },
        {
            "name": "run_task",
            "description": "Run one of the project's tasks in its own Episko pane, which the user can \
watch. A check, test or build is waited for and answered with its exit code and output. A server, \
app, watcher or compound dev task is answered once it is up, with its addresses, and keeps running; \
one already running in that checkout is reported rather than started twice. An unknown id is \
answered with the full list, so there is no need to list first.",
            "inputSchema": { "type": "object", "properties": {
                "id": { "type": "string", "description": "`<source>:<name>`: an npm script is npm:<script>, a .episko/tasks.toml task episko:<label>, a just recipe just:<recipe>." },
                "inputs": { "type": "object", "additionalProperties": { "type": "string" },
                    "description": "Values for the task's declared inputs, by input id." },
                "wait_seconds": wait,
                "cwd": cwd,
                "again": { "type": "boolean", "description": "Start a second copy of a server or app even though one is already running in this checkout." },
            }, "required": ["id"] },
        },
        {
            "name": "stack_status",
            "description": "What of this repository's dev environment is running right now, across every \
checkout of it: each dev task's panes and their state, the Docker Compose containers with their health, \
ports and which checkout started them, and the addresses worth opening. Read-only.",
            "inputSchema": { "type": "object", "properties": {} },
        },
        {
            "name": "task_status",
            "description": "Keep waiting for a run that run_task returned before it finished, then \
report its exit code and output.",
            "inputSchema": { "type": "object", "properties": {
                "handle": { "type": "string", "description": "The handle run_task returned." },
                "wait_seconds": wait,
            }, "required": ["handle"] },
        },
    ]);
    if spawn {
        list.as_array_mut().unwrap().extend(session_tools(&wait));
    }
    list
}

const SESSION_TOOLS: [&str; 3] = ["start_session", "list_sessions", "session_status"];

fn session_tools(wait: &Value) -> [Value; 3] {
    [
        json!({
            "name": "start_session",
            "description": "Start a new Claude session in Episko with `prompt` as its first message. It \
gets its own pane, sidebar row, inspector and history, the user can talk to it, and it runs with the \
project's own permission mode. Answers at once with its id; session_status follows it. By default it \
works in a new git worktree on a new branch cut from your current branch, so several can change code \
at once without colliding.",
            "inputSchema": { "type": "object", "properties": {
                "prompt": { "type": "string", "description": "The whole brief: the session starts knowing nothing of this conversation." },
                "title": { "type": "string", "description": "A few words naming the work; also names the branch when none is given." },
                "where": { "type": "string", "description": "`new` (default): a new worktree on `branch`. `here`: this session's own folder, shared with you. Or the path of an existing checkout of this repository." },
                "branch": { "type": "string", "description": "The branch for a new worktree; an existing one is checked out, a new one is cut from `base`. Defaults to agent/<title>." },
                "base": { "type": "string", "description": "What a new branch is cut from. Defaults to the branch you are on." },
            }, "required": ["prompt"] },
        }),
        json!({
            "name": "list_sessions",
            "description": "The agent sessions open in Episko for this repository, across its worktrees: \
id, title, branch, folder, state, and which session started each. Read-only.",
            "inputSchema": { "type": "object", "properties": {} },
        }),
        json!({
            "name": "session_status",
            "description": "Wait for a session to finish its turn or need its user, then report its state, \
its last answer, its branch and what it has changed. Answers sooner when it is already waiting.",
            "inputSchema": { "type": "object", "properties": {
                "id": { "type": "string", "description": "The id start_session or list_sessions gave." },
                "wait_seconds": wait,
            }, "required": ["id"] },
        }),
    ]
}

fn respond(req: tiny_http::Request, status: u16, body: Option<Value>) {
    let text = body.map(|b| b.to_string()).unwrap_or_default();
    let mut res = tiny_http::Response::from_string(text).with_status_code(status);
    if status == 200 {
        res = res.with_header(
            tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap(),
        );
    }
    let _ = req.respond(res);
}

fn rpc_result(id: &Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn rpc_error(id: &Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// Byte-for-byte, without an early exit on the first difference.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The pane's `spawn` grant when the bearer matches its token, None when it does not.
fn authorised(state: &AppState, req: &tiny_http::Request, sid: &str) -> Option<bool> {
    let tokens = state.mcp_tokens.lock().unwrap();
    let grant = tokens.get(sid)?;
    header_value(req, "Authorization")
        .and_then(|h| h.strip_prefix("Bearer ").map(str::to_string))
        .is_some_and(|got| same(&got, &grant.token))
        .then_some(grant.spawn)
}

/// One `/mcp` request. Only `tools/call` is held open: it goes to the frontend as `mcp-call`
/// and is answered by `resolve_mcp`, the PermissionRequest shape.
pub(crate) fn handle<R: Runtime>(req: tiny_http::Request, url: &str, body: &str, app: &AppHandle<R>) {
    let st = app.state::<AppState>();
    let sid = query_param(url, "sid").unwrap_or_default();
    let Some(spawn) = authorised(&st, &req, &sid) else {
        log::warn!("mcp: refused an unauthorised request for sid {sid:?}");
        return respond(req, 401, None);
    };
    // Streamable HTTP lets a server decline the GET stream; nothing here is pushed.
    if *req.method() != tiny_http::Method::Post {
        return respond(req, 405, None);
    }
    let Ok(msg) = serde_json::from_str::<Value>(body) else {
        return respond(req, 400, Some(rpc_error(&Value::Null, -32700, "parse error")));
    };
    let Some(id) = msg.get("id").cloned() else {
        return respond(req, 202, None); // a notification: nothing to answer
    };
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    match method {
        "initialize" => {
            let version = params.get("protocolVersion").and_then(Value::as_str).unwrap_or(PROTOCOL);
            respond(req, 200, Some(rpc_result(&id, json!({
                "protocolVersion": version,
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "episko", "version": env!("CARGO_PKG_VERSION") },
                "instructions": if spawn { format!("{INSTRUCTIONS}{SPAWN_INSTRUCTIONS}") } else { INSTRUCTIONS.to_string() },
            }))));
        }
        "ping" => respond(req, 200, Some(rpc_result(&id, json!({})))),
        "tools/list" => respond(req, 200, Some(rpc_result(&id, json!({ "tools": tools(spawn) })))),
        "tools/call" => {
            let tool = params.get("name").and_then(Value::as_str).unwrap_or("");
            // The grant is enforced, not only advertised: a pane launched without it never starts one.
            if !spawn && SESSION_TOOLS.contains(&tool) {
                return respond(req, 200, Some(rpc_result(&id, json!({
                    "content": [{ "type": "text", "text": "This session was started without the session tools (Settings › Launching)." }],
                    "isError": true,
                }))));
            }
            let call = format!("m{}", st.next_perm.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
            // Parked before the emit, or an answer quicker than this thread finds nothing to answer.
            st.mcp_pending.lock().unwrap().insert(call.clone(), (req, id));
            let _ = app.emit("mcp-call", json!({
                "id": call,
                "sessionId": sid,
                "tool": tool,
                "args": params.get("arguments").cloned().unwrap_or(json!({})),
            }));
        }
        _ => respond(req, 200, Some(rpc_error(&id, -32601, "method not found"))),
    }
}

/// Answer a held `tools/call` with the frontend's text.
#[tauri::command]
pub(crate) fn resolve_mcp(state: State<AppState>, id: String, text: String, is_error: bool) {
    if let Some((req, rpc_id)) = state.mcp_pending.lock().unwrap().remove(&id) {
        respond(req, 200, Some(rpc_result(&rpc_id, json!({
            "content": [{ "type": "text", "text": text }],
            "isError": is_error,
        }))));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_is_128_bits_of_hex_and_never_repeats() {
        let (a, b) = (token().unwrap(), token().unwrap());
        assert_eq!(a.len(), 32);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn same_compares_whole_strings() {
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "ab"));
        assert!(!same("", "a"));
    }

    #[test]
    fn every_tool_declares_an_object_schema() {
        for t in tools(true).as_array().unwrap() {
            assert!(t["name"].as_str().is_some_and(|n| !n.is_empty()));
            assert_eq!(t["inputSchema"]["type"], "object", "{}", t["name"]);
        }
    }

    #[test]
    fn session_tools_are_listed_only_for_a_pane_granted_them() {
        let names = |spawn| -> Vec<String> {
            tools(spawn).as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect()
        };
        // SESSION_TOOLS is what tools/call refuses without the grant, so it must be exactly the extra ones.
        let extra: Vec<String> = names(true).into_iter().filter(|n| !names(false).contains(n)).collect();
        assert_eq!(extra, SESSION_TOOLS);
    }
}
