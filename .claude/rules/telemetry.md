---
paths:
  - "src-tauri/src/telemetry.rs"
  - "src-tauri/src/pty.rs"
  - "src-tauri/src/mcp.rs"
  - "src-tauri/src/wake.rs"
---

# Instrumentation and the telemetry server

The mechanism itself is in CLAUDE.md § Claude's core mechanism. Constraints on this code:

- **Claude runs hooks and the statusLine with a stripped PATH.** Generated commands use absolute `/usr/bin/curl` and `/bin/cat`, never bare names. `resolve_claude()` probes known install locations (falling back to the login shell) and `augmented_path()` rebuilds PATH, since a GUI app launched from Finder is stripped too.
- **The hooks run no shell; the statusLine cannot avoid one.** Hooks use the exec form (`command` + `args`, each element verbatim), so only `curl` is spawned. The statusLine has neither `args` nor `shell` and goes through Git Bash when installed, else PowerShell, so its one command must parse in both: no `&` call operator, no `$null`, no `Write-Output`, forward slashes. Get it wrong and every statusLine figure (model, context, cost, duration, rate limits) silently disappears while hooks keep phases flowing.
- **Neither half can be checked by reading the generated JSON**, since such a test agrees with the intent. Both are executed against a mock server: `statusline_command_posts_from_every_shell_claude_might_pick` and `hook_exec_form_posts_without_any_shell` (a shell may not parse the string; with no shell, shell-style quoting reaches curl verbatim). Failures are silent (`-s` + `async`).
- **`PermissionRequest` is a blocking `type:"http"` hook**; every other event is `"async": true`. The server holds the request in `AppState.pending`, emits `permission`, and answers only when `resolve_permission` is called with allow/deny/terminal. Never make it async or answer early, or Claude hangs or loses the decision.
- **The `--wake` hook is the one hook meant to stay** (`asyncRewake`, `timeout` of a week; docs/mcp.md § On its own): it exits 2 with a notice, or 0. `main.rs` answers it before Tauri starts, so nothing may run ahead of `wait_if_asked`. Never give it a second job: exit 2 starts a paid turn.
- **Every POST carries the stable launch id**: `X-CC-Session` on hook/statusLine, `?sid=` on the permission hook (no shell to add a header). `run_telemetry_server` forces it onto the payload's `session_id`, because Claude mints a new one on `/clear`, `/compact` and `/resume`.
- **The server is supervised and comes back on the SAME port** (`serve_telemetry`). `tiny_http` leaves its accept loop on any `accept()` error and closes the socket. Instrument files are never rewritten, so reclaiming the port revives every running pane; a fresh port only after `REBIND_GIVE_UP` (8) attempts, then `AppState.port` (`AtomicU16`) is updated. **Sleep before re-binding**: `tiny_http`'s `Drop` never joins its accept thread, and `SO_REUSEADDR` does not help against a listening socket. Both transitions emit `telemetry-health` (the top bar's red badge): a deaf fleet must never look like a quiet one.
- Two `#[ignore]`d tests run against the real `claude` CLI (`cargo test -- --ignored`), a RELEASE.md step, not CI.
