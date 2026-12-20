// The Episko MCP server a Claude pane (`--mcp-config`) or a Codex pane (`-c mcp_servers.episko.*`)
// is launched with: JSON-RPC over the telemetry listener's `/mcp`, answered here for the protocol
// and by the frontend for every tool call, since the task launch path lives there. docs/mcp.md.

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
agent session, by default in a git worktree on a new branch, and returns at once. Prefer it to an \
in-process subagent when the work is a change worth reviewing on its own branch. `session_status` \
waits for one to finish its turn and reports its answer; `list_sessions` shows what runs.";

/// The whole prompt of the fleet session, which works in a folder of Episko's rather than a project
/// (docs/mcp.md § Fleet).
const FLEET_INSTRUCTIONS: &str = "You are the fleet session inside Episko, a desktop app that hosts many \
coding-agent sessions across the user's projects. Your folder is Episko's own and holds no project: \
your work is the other sessions. `fleet_status` maps every project Episko knows: its checkouts with \
uncommitted files, unpushed commits and merged or gone branches, and the sessions open or shelved in \
each, with their ids. `ask_session` asks one of them a question from a fork of its conversation: it \
answers with everything it knows, nothing is typed into its pane, and nothing new appears in Episko. \
Read the facts first and ask only where they leave the question open. To have work done in a checkout \
(commit, push, a fix, a code review), start a session there with `start_session` rather than doing it \
yourself. To close sessions, shelve them or remove worktrees, call `propose_cleanup`: the user ticks \
what goes in a sheet, so give every item a reason they can check at a glance. When the user asks you to \
change one of Episko's own settings, call `set_setting`: they confirm it in a dialog and can undo it. \
You may run git and gh yourself to read, never to change another checkout.";

/// What a pane's `--mcp-config` token unlocks, decided at launch.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Grant {
    pub(crate) spawn: bool, // start_session and friends (Settings › Launching, and the pane's depth)
    pub(crate) fleet: bool, // the fleet session's tools in place of a project's
}

pub(crate) struct McpGrant {
    token: String,
    grant: Grant,
}

/// 128 bits from the OS, hex. A tool call can launch processes, so the endpoint is not open
/// to whatever else on the machine (or a rebinding web page) can reach 127.0.0.1.
pub(crate) fn token() -> Result<String, String> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|e| format!("mcp token: {e}"))?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// Files this launch's token under its pane, with what it unlocks.
fn remember(state: &AppState, session_id: &str, token: &str, grant: Grant) {
    state.mcp_tokens.lock().unwrap().insert(session_id.to_string(), McpGrant { token: token.to_string(), grant });
}

/// The variable a Codex App Server reads its bearer from: argv is readable through `ps`.
pub(crate) const CODEX_TOKEN_ENV: &str = "EPISKO_MCP_TOKEN";

/// A Codex pane's share of the server: `-c` overrides for its App Server, the token for its env.
pub(crate) struct CodexMcp {
    pub(crate) args: Vec<String>,
    pub(crate) token: String,
}

/// Mints and files the token; the overrides name only the variable that holds it.
pub(crate) fn codex_mcp(state: &AppState, port: u16, session_id: &str, grant: Grant) -> Result<CodexMcp, String> {
    let args = codex_args(port, session_id, grant)?;
    let token = token()?;
    remember(state, session_id, &token, grant);
    Ok(CodexMcp { args, token })
}

/// An npm shim reads these through cmd.exe, so every value is a TOML literal string of
/// characters that stay literal there and in Windows' argv quoting.
fn codex_args(port: u16, session_id: &str, grant: Grant) -> Result<Vec<String>, String> {
    if session_id.is_empty() || !session_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("a pane's id is letters, digits and dashes".into());
    }
    let mut kv = vec![
        format!("mcp_servers.episko.url='http://127.0.0.1:{port}/mcp?sid={session_id}'"),
        format!("mcp_servers.episko.bearer_token_env_var='{CODEX_TOKEN_ENV}'"),
        // Past Episko's own 45s hold, so a held call is answered before Codex gives up on it.
        "mcp_servers.episko.tool_timeout_sec=120".to_string(),
    ];
    // Codex reads a server's instructions as its tools' description at most; the fleet's are its prompt.
    if grant.fleet {
        let text = toml_literal(FLEET_INSTRUCTIONS).ok_or("the fleet's instructions cannot ride argv")?;
        kv.push(format!("developer_instructions={text}"));
    }
    Ok(kv.into_iter().flat_map(|v| ["-c".to_string(), v]).collect())
}

/// A TOML multi-line literal string, or None for text a shell or argv quoting would change.
fn toml_literal(text: &str) -> Option<String> {
    let safe = |c: char| (' '..='~').contains(&c) && !matches!(c, '"' | '%' | '!' | '^' | '\\');
    let ok = text.chars().all(safe) && !text.contains("'''") && !text.ends_with('\'');
    ok.then(|| format!("'''{text}'''"))
}

/// The per-launch `--mcp-config` file. A file and not an inline argument, because an
/// argument (and the token in it) is readable by every user through `ps`.
pub(crate) fn write_mcp_config(state: &AppState, port: u16, session_id: &str, grant: Grant) -> std::io::Result<String> {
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
    remember(state, session_id, &tok, grant);
    Ok(path.to_string_lossy().to_string())
}

pub(crate) fn forget_session(state: &AppState, session_id: &str) {
    state.mcp_tokens.lock().unwrap().remove(session_id);
}

fn tools(g: Grant) -> Value {
    let wait = json!({ "type": "integer", "minimum": 0, "maximum": 45,
        "description": "Seconds to wait before answering with a handle (default and most 45: a call held longer is cut off by the client). A run still going after that keeps running; task_status waits again." });
    let cwd = json!({ "type": "string",
        "description": "A checkout of this repository to run in, such as your own git worktree. Defaults to the session's folder." });
    let mut list = if g.fleet { fleet_tools(&wait) } else { json!([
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
    ]) };
    if g.spawn {
        list.as_array_mut().unwrap().extend(session_tools(&wait, g.fleet));
    }
    list
}

fn tool_names(g: Grant) -> Vec<String> {
    tools(g).as_array().map(|l| l.iter().filter_map(|t| t["name"].as_str().map(String::from)).collect()).unwrap_or_default()
}

fn fleet_tools(wait: &Value) -> Value {
    json!([
        {
            "name": "fleet_status",
            "description": "Every project Episko knows, read fresh: each checkout with its branch, \
uncommitted files, commits not pushed, whether the branch is merged into the trunk or its upstream is \
gone, and the sessions open or shelved in it with their ids and state. Read-only.",
            "inputSchema": { "type": "object", "properties": {
                "project": { "type": "string", "description": "Only projects whose name or path contains this." },
            } },
        },
        {
            "name": "ask_session",
            "description": "Ask one session a question and get its answer. The question goes to a fork of \
its conversation that runs without tools and is thrown away, so the session itself, its pane and its \
history are untouched and nothing new appears in Episko. Works for open and shelved sessions alike, \
Claude's and Codex's. Costs one model turn over that session's context, so ask where the facts leave \
the question open.",
            "inputSchema": { "type": "object", "properties": {
                "id": { "type": "string", "description": "A session id from fleet_status, open or shelved." },
                "question": { "type": "string", "description": "One plain question, e.g. whether anything it was asked to do is still open." },
                "model": { "type": "string", "enum": ["haiku", "sonnet"], "description": "haiku (default) is quick and cheap; sonnet for a long or subtle conversation. A Codex session takes these as its quick and strong model." },
                "wait_seconds": wait,
            }, "required": ["id", "question"] },
        },
        {
            "name": "propose_cleanup",
            "description": "Put a list of things to close in front of the user. They see each item with \
your reason, untick what should stay, and confirm; nothing happens without that. `close` stops an \
open session (its conversation stays in History), `shelve` stops it and keeps a row to resume from, \
`remove_worktree` removes a checkout that has no uncommitted work, closes what runs in it and deletes \
its branch only if merged, `forget` drops a shelved row. Answers with what the user did, or that the \
sheet is still open.",
            "inputSchema": { "type": "object", "properties": {
                "items": { "type": "array", "items": { "type": "object", "properties": {
                    "target": { "type": "string", "description": "A session id for close, shelve and forget; a checkout's path for remove_worktree." },
                    "action": { "type": "string", "enum": ["close", "shelve", "remove_worktree", "forget"] },
                    "reason": { "type": "string", "description": "One line the user can check, e.g. \"merged in #212, nothing uncommitted\"." },
                }, "required": ["target", "action", "reason"] } },
                "wait_seconds": wait,
            }, "required": ["items"] },
        },
        {
            "name": "set_setting",
            "description": "Change one of Episko's own settings, such as its sounds, the sidebar's sort or \
Episko's model. The user is asked in a dialog and nothing changes without their yes; a toast then offers \
Undo. Answers applied, declined or refused with the reason. A key or value Episko does not know is \
answered with every setting you may change and its values, so there is no need to list first. What \
tools agents get, what they may start, permission modes, sync, accounts and keys are never changed this way.",
            "inputSchema": { "type": "object", "properties": {
                "key": { "type": "string", "description": "The setting's key, e.g. `sound` or `sort`." },
                "value": { "type": "string", "description": "One of its values; a switch takes on or off." },
            }, "required": ["key", "value"] },
        },
    ])
}

/// `set_setting`'s arguments as the frontend reads them: a key, and the value as a string
/// (an agent may send a switch as a boolean). Anything else is answered here, never emitted.
fn setting_args(args: &Value) -> Result<Value, String> {
    let key = args.get("key").and_then(Value::as_str).map(str::trim).filter(|k| !k.is_empty())
        .ok_or("set_setting needs `key`, such as `sound`; one Episko does not know is answered with the list.")?;
    let value = match args.get("value") {
        Some(Value::String(v)) => v.trim().to_string(),
        Some(Value::Bool(b)) => (if *b { "on" } else { "off" }).to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => return Err(format!("set_setting needs `value` for `{key}`: one of its values, as a string.")),
    };
    Ok(json!({ "key": key, "value": value }))
}

fn session_tools(wait: &Value, fleet: bool) -> [Value; 3] {
    let (r#where, list) = if fleet {
        ("The path of a checkout from fleet_status to work in, or `new` for a new worktree of `repo`.",
            "The agent sessions open in Episko across every project: id, title, branch, folder, state, and which session started each. Read-only.")
    } else {
        ("`new` (default): a new worktree on `branch`. `here`: this session's own folder, shared with you. Or the path of an existing checkout of this repository.",
            "The agent sessions open in Episko for this repository, across its worktrees: id, title, branch, folder, state, and which session started each. Read-only.")
    };
    [
        json!({
            "name": "start_session",
            "description": "Start a new agent session in Episko, Claude Code or Codex, with `prompt` as its \
first message. It gets its own pane, sidebar row, inspector and history, the user can talk to it, and it runs with the \
project's own permission mode. Answers at once with its id; session_status follows it. By default it \
works in a new git worktree on a new branch cut from your current branch, so several can change code \
at once without colliding.",
            "inputSchema": { "type": "object", "properties": {
                "prompt": { "type": "string", "description": "The whole brief: the session starts knowing nothing of this conversation." },
                "title": { "type": "string", "description": "A few words naming the work; also names the branch when none is given." },
                "where": { "type": "string", "description": r#where },
                "repo": { "type": "string", "description": "Fleet session only: the repository a `new` worktree is made in, as fleet_status names it." },
                "branch": { "type": "string", "description": "The branch for a new worktree; an existing one is checked out, a new one is cut from `base`. Defaults to agent/<title>." },
                "base": { "type": "string", "description": "What a new branch is cut from. Defaults to the branch you are on." },
                "agent": { "type": "string", "enum": ["claude", "codex"], "description": "Which agent runs it. Defaults to the project's own agent, or whichever of the two is installed." },
            }, "required": ["prompt"] },
        }),
        json!({
            "name": "list_sessions",
            "description": list,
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

/// The pane's grant when the bearer matches its token, None when it does not.
fn authorised(state: &AppState, req: &tiny_http::Request, sid: &str) -> Option<Grant> {
    let tokens = state.mcp_tokens.lock().unwrap();
    let grant = tokens.get(sid)?;
    header_value(req, "Authorization")
        .and_then(|h| h.strip_prefix("Bearer ").map(str::to_string))
        .is_some_and(|got| same(&got, &grant.token))
        .then_some(grant.grant)
}

/// One `/mcp` request. Only `tools/call` is held open: it goes to the frontend as `mcp-call`
/// and is answered by `resolve_mcp`, the PermissionRequest shape.
pub(crate) fn handle<R: Runtime>(req: tiny_http::Request, url: &str, body: &str, app: &AppHandle<R>) {
    let st = app.state::<AppState>();
    let sid = query_param(url, "sid").unwrap_or_default();
    let Some(grant) = authorised(&st, &req, &sid) else {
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
                "instructions": match (grant.fleet, grant.spawn) {
                    (true, _) => FLEET_INSTRUCTIONS.to_string(),
                    (false, true) => format!("{INSTRUCTIONS}{SPAWN_INSTRUCTIONS}"),
                    (false, false) => INSTRUCTIONS.to_string(),
                },
            }))));
        }
        "ping" => respond(req, 200, Some(rpc_result(&id, json!({})))),
        "tools/list" => respond(req, 200, Some(rpc_result(&id, json!({ "tools": tools(grant) })))),
        "tools/call" => {
            let tool = params.get("name").and_then(Value::as_str).unwrap_or("");
            // The grant is enforced, not only advertised: a tool this pane was not given is refused here.
            if !tool_names(grant).iter().any(|n| n == tool) {
                return respond(req, 200, Some(rpc_result(&id, json!({
                    "content": [{ "type": "text", "text": format!("`{tool}` is not one of this session's tools (Settings › Launching decides at launch).") }],
                    "isError": true,
                }))));
            }
            let mut args = params.get("arguments").cloned().unwrap_or(json!({}));
            if tool == "set_setting" {
                match setting_args(&args) {
                    Ok(a) => args = a,
                    Err(e) => return respond(req, 200, Some(rpc_result(&id, json!({ "content": [{ "type": "text", "text": e }], "isError": true })))),
                }
            }
            let call = format!("m{}", st.next_perm.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
            // Parked before the emit, or an answer quicker than this thread finds nothing to answer.
            st.mcp_pending.lock().unwrap().insert(call.clone(), (req, id));
            let _ = app.emit("mcp-call", json!({
                "id": call,
                "sessionId": sid,
                "tool": tool,
                "args": args,
            }));
        }
        _ => respond(req, 200, Some(rpc_error(&id, -32601, "method not found"))),
    }
}

/// The fleet session's folder: Episko's own, so no project's CLAUDE.md, settings or memory apply to it.
#[tauri::command(async)]
pub(crate) fn fleet_dir(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("fleet");
    std::fs::create_dir_all(&dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    Ok(crate::platform::norm_path(&dir.to_string_lossy()))
}

/// The frontend's `inFleet` comparison: either slash, no trailing one, and case only where the
/// file system ignores it, so a launch it calls a fleet session is never refused here.
pub(crate) fn same_folder(a: &str, b: &str) -> bool {
    let key = |p: &str| crate::platform::norm_path(p).replace('\\', "/").trim_end_matches('/').to_string();
    let (a, b) = (key(a), key(b));
    if cfg!(any(windows, target_os = "macos")) { a.eq_ignore_ascii_case(&b) } else { a == b }
}

/// The webview (re)loaded: whoever was to answer the calls still held is gone.
#[tauri::command]
pub(crate) fn drop_mcp_calls(state: State<AppState>) {
    for (_, (req, rpc_id)) in state.mcp_pending.lock().unwrap().drain() {
        respond(req, 200, Some(rpc_result(&rpc_id, json!({
            "content": [{ "type": "text", "text": "Episko's window reloaded, so this call was dropped; what it asked for may have been done. Look, then ask again." }],
            "isError": true,
        }))));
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

    const ALL: [Grant; 4] = [
        Grant { spawn: false, fleet: false }, Grant { spawn: true, fleet: false },
        Grant { spawn: false, fleet: true }, Grant { spawn: true, fleet: true },
    ];

    #[test]
    fn every_tool_declares_an_object_schema() {
        for g in ALL {
            for t in tools(g).as_array().unwrap() {
                assert!(t["name"].as_str().is_some_and(|n| !n.is_empty()));
                assert_eq!(t["inputSchema"]["type"], "object", "{}", t["name"]);
            }
        }
    }

    #[test]
    fn the_fleet_folder_matches_however_it_is_spelled_and_nothing_else() {
        assert!(same_folder("/data/fleet/", "/data/fleet"));
        assert!(!same_folder("/data/fleet-2", "/data/fleet"));
        assert!(!same_folder("/data/fleet/sub", "/data/fleet"));
        #[cfg(windows)]
        assert!(same_folder(r"C:\Users\Mail\fleet\", r"c:\users\mail\fleet"));
    }

    #[test]
    fn each_grant_lists_its_own_tools_and_no_others() {
        let has = |g, n: &str| tool_names(g).iter().any(|x| x == n);
        let session = ["start_session", "list_sessions", "session_status"];
        let fleet = ["fleet_status", "ask_session", "propose_cleanup", "set_setting"];
        for n in session { assert!(!has(ALL[0], n) && has(ALL[1], n) && !has(ALL[2], n) && has(ALL[3], n), "{n}"); }
        for n in fleet { assert!(!has(ALL[0], n) && !has(ALL[1], n) && has(ALL[2], n) && has(ALL[3], n), "{n}"); }
        // The fleet session has no project, so a task tool would only ever refuse.
        assert!(has(ALL[0], "run_task") && !has(ALL[2], "run_task") && !has(ALL[3], "run_task"));
    }

    #[test]
    fn a_codex_pane_names_the_server_and_the_token_variable_never_the_token() {
        let sid = "0b7e9c1a-1111-4222-8333-444455556666";
        let args = codex_args(4317, sid, Grant { spawn: true, fleet: false }).unwrap();
        assert_eq!(args, [
            "-c", &format!("mcp_servers.episko.url='http://127.0.0.1:4317/mcp?sid={sid}'"),
            "-c", "mcp_servers.episko.bearer_token_env_var='EPISKO_MCP_TOKEN'",
            "-c", "mcp_servers.episko.tool_timeout_sec=120",
        ]);
        let fleet = codex_args(4317, sid, Grant { spawn: true, fleet: true }).unwrap();
        let dev = fleet.iter().find(|a| a.starts_with("developer_instructions=")).expect("the fleet's prompt");
        assert_eq!(dev, &format!("developer_instructions='''{FLEET_INSTRUCTIONS}'''"));
        assert!(codex_args(1, "a b", Grant::default()).is_err() && codex_args(1, "a&calc", Grant::default()).is_err());
        assert!(codex_args(1, "", Grant::default()).is_err());
    }

    #[test]
    fn only_shell_inert_text_becomes_a_toml_literal() {
        assert_eq!(toml_literal("Episko's own (a, b): `x`").as_deref(), Some("'''Episko's own (a, b): `x`'''"));
        for bad in ["50% done", "say \"hi\"", "a\nb", "c:\\dir", "wow!", "x^y", "it'''s", "ends'", "naïve"] {
            assert_eq!(toml_literal(bad), None, "{bad}");
        }
    }

    #[test]
    fn set_setting_reads_a_key_and_any_value_as_a_string() {
        assert_eq!(setting_args(&json!({"key": " sound ", "value": "off"})).unwrap(), json!({"key": "sound", "value": "off"}));
        assert_eq!(setting_args(&json!({"key": "sound", "value": false})).unwrap()["value"], "off");
        assert_eq!(setting_args(&json!({"key": "sound", "value": true})).unwrap()["value"], "on");
        assert_eq!(setting_args(&json!({"key": "fetch:every", "value": 300000})).unwrap()["value"], "300000");
        for bad in [json!({}), json!({"key": "", "value": "on"}), json!({"key": 3, "value": "on"}), json!({"key": "sound"}),
            json!({"key": "sound", "value": null}), json!({"key": "sound", "value": ["on"]})] {
            assert!(setting_args(&bad).is_err(), "{bad}");
        }
    }
}
