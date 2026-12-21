---
paths:
  - "src/servers.ts"
  - "src/serversui.ts"
  - "src/stack.ts"
  - "src/stackview.ts"
  - "src/closeplan.ts"
  - "src/closepreview.ts"
  - "src-tauri/src/external.rs"
  - "src-tauri/src/priority.rs"
  - "src-tauri/src/pty.rs"
---

# Servers, background shells and process trees (docs/stack.md, docs/sessions.md § Closing a pane)

**Background shell logs**
- An agent's `Bash{run_in_background:true}` is seen for free: `tool_response.backgroundTaskId` on PostToolUse, output at `<root>/<folder>/<uuid>/tasks/<id>.output`. The folder was the project's slug and is a hash in current Claude Code (seen in 2.1.353): find it by the uuid (`bg_session_dirs`), never by name.
- **The root is not ours and cannot be derived** (`${CLAUDE_CODE_TMPDIR ?? "/tmp"}/claude-<uid>`; macOS ignores `TMPDIR`). `bg_log_roots` probes a ranked candidate list, the winner is remembered in `AppState.bg_root` and invalidated rather than defended, and anything below the first candidate raises `bglog-health`.
- **`BgServer.transcript` is captured at start and never recomputed**: Claude mints a new session dir on `/clear`, `/compact`, `/resume`. Widening the root must never re-derive it.

**Stopping**
- **Ask the agent while it can hear** (prefill `TaskStop <id>`; the human presses Enter). Once its session has ended, ✕ is `kill_listener` on the pid holding the port, which **re-checks at the kernel** that the pid still holds it and is ours.
- An **orphan** (pane exited) is kept only because a poll saw it under that pane first (`AppState.seen_ports`, forgotten when the socket closes).

**The kernel is the authority; a parsed log line is a guess**
- `session_ports` walks every listening socket up the ppid chain to a pane's PTY child.
- `reconcilePorts` joins records and ports in a ladder: a port a record names is that record's; then ONE silent record that could be a server and ONE loose port; the rest get rows of their own. It fails closed on ambiguity.
- `usefulPort` runs first (one `wrangler dev` holds five sockets, four of them noise). `reconcilePorts` **mutates**: poll only, never a render pass.

**Trees that outlived their pane**
- Each poll records every process under a pane by pid **and start time** (`seen_procs`); one no live pane holds is listed under *Left behind*. A folder match only ever accuses a runtime, never an editor.
- **Closing a pane ends its work through one plan** (`kill_plan`), shown by the close preview first. `cc-pane-kill` defaults to **safe**: editors, browsers, windowed apps and shared build daemons survive, unless they run from the pane's own folder or a worktree removal deletes it. A safe pane job never carries `KILL_ON_JOB_CLOSE`.
- **`cc-proc-watch` off means no poll**, so `seen_procs` goes stale and a close can miss a re-parented process; *Without CPU* only drops `with_cpu` (docs/stack.md § Turning it down).
- **Never `taskkill /T` a tree nobody computed**: kill by pid with the start time re-checked. A live pane's agent MCP servers and wrappers are folded.

**What the header lists, and why**
- **Every agent background shell** (nothing else shows it). `bgKind` splits *Running servers* (has an address) from *Background jobs*; only servers count toward the pill.
- **An Episko task only once it announced a URL** (it already has a pane and a phase).
- **A bare port** when nothing else explains it.
- **Stopping differs by source**: a task's ✕ is `closeSession`, an agent's shell is asked, a port row's ✕ kills the pid behind a confirm, and `markKilled` ends records naming it. Dismiss stops nothing.
- **Claude auto-backgrounds any Bash still running at 120s** (`timedOutAfterMs`, `run_in_background` unset): `npm ci`, `pytest`, watch loops. `isJob` only forbids such a record from adopting a loose port; the heading is `bgKind`'s, on evidence, never on the command string.

**A task's URL is latched as output streams** (`foldPages` in main.ts's `pty-output` handler), never rescanned from the rolling 40-line `run.tail`. It counts only on an announcing word or label, never a command echo. The chunk goes through `joinWraps` first: ConPTY breaks a wrapped row for real, which cut `:8787` to `:87`. On one port the named host beats `localhost`/`127.0.0.1`.

**Endings**
- **A server that died on its own keeps its row; one asked to stop does not.** A non-zero exit persists (red pill) until dismissed; `exit 0` and `null` leave. `liveServers` is what the poll re-reads, `shownServers` what the popover draws.
- Two endings carry no exit code. `"stale"`: the log went missing 10 min ago (from `missSince`). `"session"`: the pane's own `pty-exit` ends its records rather than clearing the array.
- Retirement fires on `reason === "notYet"` only; `noRoot`/`ambiguous` are an outage in our own probe.
