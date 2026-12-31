# Dev stacks

> Rules and their reasons, compressed. Trust the code over the docs when they disagree, and fix the doc in the same commit.

A project's dev environment is rarely one server. `just dev` in one repo brings up a Compose stack, a background API with its own `trap`, and vite in the foreground; another repo's *Dev: Frontend + Backend* is a fail-fast prep chain, two servers and a browser opener, each its own pane. The servers popover used to see the panes that announced a URL and the ports under a pane's process tree, which is none of the containers: their ports are held by Docker's daemon, not by anything a pane started. A stack is the view that puts them together.

## Shape

- **A stack is one dev-task launch** (`buildStacks` in ./stack). A run group, or a lone task pane, is a stack when it holds a background task, when `[stack] up` names it, or when a live pane in it **listens on a port**: evidence beats classification, so an undescribed `just app` serving 127.0.0.1:38418 is one whatever its name made tasks.rs guess. A finished one-shot group is history and drops out.
- **Containers belong to a repo, not a checkout.** Compose projects are per machine: `docker compose` run from a worktree reuses the main checkout's project (same name, same `container_name`s), and the `working_dir` label just names whoever started it last. So a stack takes every Compose container whose `working_dir` is inside any checkout of its repo, and says `from <checkout>` when that is not its own. `[stack] compose` adds projects by name for a stack whose containers live elsewhere.
- **Maintenance reads a remote host's containers by the same convention.** `ssh-host` asks `docker inspect` over ssh for the Compose project and service labels by name, through its own parser rather than `compose_containers`: `parse_ps` runs docker locally, drops what no Compose project owns, and `norm_path`s a remote path as if it were this machine's (docs/maintenance.md § Adapters).
- **A container nobody's pane accounts for is a `leftover`**, one block per repo. Only running ones: a stopped container is not something to monitor. A repo Episko does not know is not listed at all.
- **The summed state needs no config.** `failed`: a member exited non-zero (or a server exited at all), or a container is restarting, unhealthy, or exited non-zero during this stack's life. `starting`: a prep step still runs, a server has not listened yet, or a health check is starting. `ready`: none of those. The block names the member or container behind the state.
- **An exit counts only if it happened during the stack's life.** Docker reports an exit only as "Exited (1) 3 weeks ago"; `agoMs` reads that back, and an exit older than the stack's first pane is hidden rather than blamed. Without this every later run of a repo with one stale failed container starts red.

## Pages

A stack lists every address worth opening as chips under its head (`stackPages`), from three sources, one row per URL:

1. **`[stack] pages`**, declared by the team: for what nothing announces, such as a Caddyfile's routes. First, and a declared name wins over an announced one.
2. **What its panes announced** (`run.pages`, folded by `foldPages` in ./servers): every labelled address in a dev script's banner, not just the last. When two share a port, the named host is kept: `wirksam.localhost` is chosen for its cookies and CORS, while `127.0.0.1` is only where vite bound.
3. **Reverse-proxy routes on its containers**: Traefik's `Host(...)` router rules, read from the container labels (`traefik_pages`). Caddy keeps its routes in a file, which is what `pages` is for.

## Rules

- **Facts in Rust, rules in TypeScript.** `stack.rs` lists containers and reads `[stack]`; `stack.ts` decides. Labels are read by name in the `docker ps` template, never from `{{.Labels}}`, which is comma-joined while `config_files` holds commas.
- **Docker is optional.** No CLI, or a daemon that does not answer in 8s, is `available: false`: the stack is its panes alone, and the poll backs off to once a minute. It polls every 4s while a stack pane is live and every 20s otherwise.
- **⏹ stops, never removes.** It runs `[stack] down` when the project names one, as a task through the normal launch path; otherwise `docker compose -p <project> stop` behind a confirm, since every checkout shares the containers. `down` deletes containers and networks, and that is the project's call to make.
- **✕ on a stack closes its panes, and only its panes.** The containers stay, and the block becomes a leftover with its own ⏹.
- **A stack's panes leave the other sections.** Their task rows and loose ports would otherwise be listed twice.

## `[stack]`

```toml
[stack]
up = "just:dev"        # the task that starts it: marks a run as a stack even when nothing in it is background
down = "just:down"     # what ⏹ runs instead of `docker compose stop`
compose = ["shared-infra"]  # Compose projects that belong here wherever they were started
pages = { App = "https://app.localhost:8443/ui/" }  # addresses nothing announces
```

Ids are task ids as `list_runnables` and the Run picker spell them. Everything is optional, and a broken file reads as no table.

## What each task is

tasks.rs guesses a long-running task from its name (`dev`, `start`, `serve`, `watch`), which makes `just app` a quick check and a GUI window something that never "finishes". The describer replaces the guess with a reading: every task gets a `[run."<id>"]` entry in `.episko/episko.toml`, written by the same headless, read-only agent as `[stack]` and reviewed the same way.

```toml
[run."just:dev"]
kind = "server"      # check test build server app watch infra-up infra-down deploy script
pages = { Frontend = "http://wirksam.localhost:47300", Backend = "http://wirksam.localhost:47301" }
ready = "Ctrl+C to stop"   # a line its output prints once it is up
stops = "episko:stop-dev-containers"
brings_up = ["db", "adminer"]
hash = "1f3a9c0e"    # cmdHash of the command it described
```

- **Pinned to the command it read.** `hash` is `cmdHash` of the command (a compound task: the tasks it runs). When the recipe changes, the entry is **stale**: the picker says *changed?* and the description changes nothing until it is re-checked. A description of a command that no longer exists is not a fact.
- **It can only add.** A fresh `server`/`app`/`watch` turns `background` on; nothing turns a declared `isBackground` or a tasks.toml `background = true` off.
- **What reads it:** the picker's end column (the kind, a `deploy` in red with its note as the tooltip), a stack member's readiness (`ready` latched off its output; an `app` is up while its window runs), the stack's page chips (`described`, after `[stack] pages`), and ⏹ (`stops`, when `[stack] down` is unset).
- **Measured:** wirksam, 37 tasks, 24 seconds. It followed `just dev` into `scripts/dev.mjs` for the real ports and host, and took the stop command from that script's own comment.

## Setting it up with an agent

Two doors, one agent. The **▶ Run picker** carries a *Dev stack* strip, since that is where you go to start one: it shows the table, offers **▶ Start stack** when `up` names a task this checkout has (that row is tagged *stack*), and otherwise offers the agent. Project settings › *The team's* › **Dev stack** shows the same and adds *Open file*.

**The agent is headless, like the day summary** (`propose_stack`), and runs on Episko's model (docs/headless.md § `read_agent`; Codex and an API read the same way with their own tools). On Claude it is `claude -p` in the project, with no PTY and no session, `--restricted --tools Read,Glob,Grep --strict-mcp-config`. It can read and search the project and nothing else: no shell, no edits, no web, no MCP, and none of the user's settings files, whose allow rules could otherwise reopen Bash. It is handed the ids discovery found (`stackPrompt`), so it never guesses a slug, and answers with one fenced `toml` block plus a `WHY` line per value naming the file and lines it read. Measured on a real repo: about 13 seconds; the budget is 300.

**A read somebody started is shown while it runs.** `propose_toml` asks for `--output-format stream-json`, so each tool call reaches the webview as a `propose-step` event (the tool and its input, nothing worded) and ./proposing turns it into the line that replaces the button: what it is working out, the files read and searches run, the last three steps, and a Stop. Stop is `stop_propose`, which kills the one run registered for that folder and makes it answer `stopped`, which the frontend reports as nothing written rather than as a failure. The maintenance sweep's per-project checks pass no watcher, so they are neither shown nor stoppable. Two `#[ignore]`d tests in deploy.rs drive the real CLI, because the stream is its format, not ours.

**Nothing is written until Apply.** `checkProposal` drops any `up`/`down` that names no task the project has or the proposal adds, and says so; the review dialog shows each value with its reason. Apply writes the proposed tasks to `.episko/tasks.toml` first (a `down` may name one), then `[stack]` through `toml_edit` (`write_stack`), keeping every other table and comment. Nothing is committed. Creating `.episko/episko.toml` needs no second question: the dialog was it.

**The same agent answers `[deploy]`.** `propose_toml` (deploy.rs) is the one headless read-only run and `fenced` the one reader of its answer's block and `WHY` lines; `propose_stack` and `propose_deploy` each add only their question and their table. Where a project runs is Maintenance's (docs/maintenance.md), and unlike this dialog its Apply asks once more before creating `.episko/episko.toml`.

**It never syncs.** `up` and `down` name tasks Episko runs, the same class as `tasks.toml`, which docs/sync.md keeps in git: a value that arrived through the server would change what ⏹ runs with no commit anyone reviewed.

## Left behind

A process outlives its pane in two ways. The pane closes and something under it ignores the hangup, or, on **Windows, which never kills a child with its parent**, a dev script dies and its watcher grandchild runs on. The second leaked nine `vite build --watch` (about 13 GB) over three days. None held a port, so the orphan port rows could not see them.

- **Seen, then lost.** Each poll records every process under a live pane, keyed by pid **and start time** (`AppState.seen_procs`), and forgets one that exited or whose pid was reused. A recorded process that no live pane holds any more is left behind; the popover shows each orphaned tree once, at its top (`track_left`).
- **Found by folder**, for a stray from before this run or from another terminal: a *runtime* or task runner (`RUNTIMES`: node, python, bun, uv, uvx, just, make…) whose parent is gone and whose command line or cwd lies in a checkout Episko knows. The task runners are there because `uv run uvicorn` and `just dev` stay alive as the parent, so the runtime under them is never the orphan. It stays an allowlist, because an editor's own processes carry the project path too and must never be accused.
- **Not news:** a tree younger than `LEFT_GRACE_MS` (a closing pane takes a beat to die) and the daemons that outlive their parent by design and retire on their own (`DAEMONS`: git's fsmonitor, MSBuild nodes, the Gradle daemon…).
- **✕ asks, then kills the tree.** `kill_proc_tree` refuses unless its last poll reported that pid with that start time, then names every member, since POSIX `kill -pid` reaches only a group leader's group.
- **Closing a pane ends its work first** (`end_pane`: its job on Windows, its start-time-checked descendants and what a poll recorded under it, by `cc-pane-kill`'s rule; docs/sessions.md § Closing a pane). What the safe mode spares (an editor, a browser, a shared daemon) stays in the record marked kept, so neither the record nor the folder match lists it here; a doomed one that could not be ended is listed. A process that dies on its own while its pane runs on still leaves its children, and those are what the section lists.

## Running in your panes

The same poll lists what every live pane is running now, as a table per pane with a ✕ per process. Two folds keep it readable, because a Claude pane on Windows carries about thirty processes before it has done anything: six MCP servers, each behind `cmd /c`, `npx` and a console host.

- **Started with the agent** (`splitLaunch`): a branch whose top began within `AT_LAUNCH_S` of the pane's root, and is not a shell, is the agent's own helpers, its MCP servers. Measured: up to 35s after `claude.exe` on a busy Windows machine. A shell branch (`bash`, `zsh`, `pwsh`) is how the agent runs a command, so it is work however early it began. A pane running only those is folded into one line at the end of the section. Only an agent pane is split; everything under a shell counts as work.
- **Wrappers** (`isPlumbing`: shells, console hosts, `npx`/`pnpm`/`uvx`/`just`/`make` launchers, npm under its macOS title `npm exec …`) are hidden and their children lifted to their depth (`procRows`), so `cmd /c npx vite` reads as `vite`. *Show wrappers* puts them back. A package manager's own work (`npm ci`, `pnpm install`: `PM_WORK`) is never a wrapper, on any OS or argv shape, since it has no child to lift. That list names the work because `pnpm dev` is a bare script name, so wrapper verbs cannot be listed.
- **A retitled process's argv is not sysinfo's `cmd()` on macOS.** `process.title` blanks the argv area while argc still counts, and sysinfo skips the blanks and reads on into the environment, `CLAUDE_CODE_MESSAGING_TOKEN` included. So macOS reads `KERN_PROCARGS2` itself (`macos_argv`, `parse_procargs`) and takes exactly argc strings, blanks counted, which leaves a real `make FOO=1` whole. Telling env strings apart by their shape is what this replaced. A title too long for its argv area leaves no blanks, so a process whose argv[0] is not named after its exec path is also cut at its first non-flag `=`. That costs a real `python app.py FOO=1` its tail in the row, since `python` runs as `Python`.

## On the session itself: the sidebar chip and the Processes card

The poll also puts each pane's tree on its session (`Sess.procs`, with the machine's core count),
so the session's own row and inspector say what it runs without opening the popover.

- **Context %** (the `ctx` tag) is drawn into every agent row but shown, by CSS alone, only on the
  open row and under the pointer, so hover stays out of the render; the inspector has the figure.
- **The sidebar chip** (`sload`) has two halves, processes and CPU, each shown per kind of row
  (Settings › Sidebar › *What a session row shows beside its name*, ./rowprefs). CPU is hidden on
  every row by default, since a figure moving on each is noise to most. The chip appears only while
  the pane runs work (`paneLoad`: the same `splitLaunch` as above, so an agent's MCP servers never
  light it) and reads `2 · 14%`: processes doing work, and their CPU.
- **Every CPU figure is percent of one core by default** (Activity Monitor's and `top`'s column,
  `cc-cpu-core`), so one busy core reads 100% and agrees with the red it turns. Off, the figures
  divide by the logical CPUs as Task Manager does, sysinfo's count read once (`logical_cpus`, since
  `available_parallelism` follows affinity and cgroups). The poll applies the choice as it lands:
  `cores` on `s.procs` and in `procSnapshot` is the divisor, 1 per core. Its tooltip names the branches oldest
  first, each after its topmost worker (`branchLabels`). It sits in guarded markup, so an order
  by memory would rewrite the row on every poll.
- **The Processes card** in the inspector (agent, shell and task panes) lists the session's own
  process, the work as a tree with wrappers hidden, each with a ✕ (`killProc`, the popover's
  own kill, confirm included), and the MCP servers as one line. A process the OS gave no start
  time (ProcTable's 0) shows no runtime, and an agent whose own process has none dates its launch
  from its earliest non-shell branch, so its MCP servers still fold.
- **Every figure is patched, never painted.** CPU, memory and runtime move every poll, and both
  surfaces sit behind an `innerHTML` guard that would otherwise reassign every 4s and drop the
  click under the pointer. The markup holds names and empty `data-sload`/`data-pstat`/`data-psum`
  slots; `applyLoads` (./sidebar) and `tickProcs` (./inspector) fill them after a paint and on
  main.ts's one-second tick, which is also what makes the runtime count up.
- **CPU is computed here, not read from sysinfo** (`cpu_mark`, `cpu_figures`): the CPU time a
  process used since the last poll over the wall time between them, in percent of one core, kept
  by pid and start time in `AppState.proc_cpu`. sysinfo's own `cpu_usage` read ~0 for a
  process's first two readings on Windows and, on macOS, keeps its last value while a process
  sits idle, so an idle process would go on reading busy. A process reads 0 on its first poll and
  its real figure from the second (`a_busy_process_reads_as_busy_from_its_second_poll`).
- **Each poll reads a fresh `System`** holding only the processes it wants, and `proc_cpu` is
  rebuilt from exactly those, so nothing that exited keeps an entry, or on Windows an open
  process handle. Two polls under 500ms apart keep the last figure, since a few clock ticks are noise.
- **A pane that exited shows no tree.** pty-exit drops `Sess.procs` at once and sets
  `Sess.ptyExited`, and `ptyGone` gates the row, the inspector and the popover's pane rows, since
  the next poll is up to four seconds away and every one of them carries a ✕. `isExited` cannot
  do this: SessionEnd marks a Claude pane `ended` on `/clear` and `/compact` while its REPL runs on.

## On the home stage: Processes, by project

The fleet screen's right column opens with the same poll, for every project at once (`./fleetload`
the rules, `fleetview`'s `loadSec` the markup). It exists because a busy pane in a project you are not
looking at shows on no surface you can see: the sidebar chip is on that project's row, the inspector
is on that session.

- **A project is one row until opened**, and its figure counts everything its panes hold: the agent,
  its MCP servers and its work, since a spinning MCP server is as much the machine's problem as a test
  run. Opened, it lists each pane (click opens it) and the pane's work as `procRows` with ✕
  (`killProc`, confirm included). A left-behind tree is never folded away; it is the one row nothing
  else on screen still points at.
- **Order is by name, never by a figure**, for the same guard as the sidebar chip. A hog is found by
  colour instead: the tick marks a slot warm from 30% of one core and hot from 80% (`loadHeat`),
  summed per row, so one pegged core reads hot whichever way the figure counts.
- **It is drawn only while the poll reads CPU** (Settings › *Watch what sessions run*, below).
- **Figures are `data-lcpu` slots** keyed `all`, `p:<project>`, `s:<pane>`, `l:<tree>` or a pid.
  `tickFleetLoad` fills them after each paint and on main.ts's one-second tick from `procSnapshot()`.

## Toasts

- **Closing or shelving a pane** says what went with it, from the last poll's view of its tree (`paneClosing`, before `kill_session`). Only work started since the pane opened is named; the agent's MCP servers are expected to go.
- **A tree that outlived what started it** is announced once (`newlyLeft`), with *Kill* and *Show*. A folder match never is: it was found at startup, not seen leaving.

## One poll, off the main thread

`process_poll` takes one process snapshot for the ports, the pane trees and the left-behind trees. On Windows the snapshot costs ~45ms, the socket table ~30ms and the command/memory read ~30ms, measured. It is `#[tauri::command(async)]`: a plain `#[tauri::command]` runs on the main thread, which on Windows is the one that drags and paints the window, and `session_ports` used to run there every 4s.

## Turning it down (`cc-proc-watch`)

Settings › Launching › *Watch what sessions run* has three steps, one row because the lower two only
make sense against the first (`procWatchMode`, ./servers):

- **Everything** (the default) reads all of the above.
- **Without CPU** passes `figures: false`: `poll_kind` drops `with_cpu`, the CPU book is cleared so a
  switch back reads 0 before a real figure rather than a burst, and `s.procs` is never set, so the
  sidebar chip, the inspector card and the home section go. Ports, left-behind trees and the close
  toasts keep working; memory is still read, since those name what a tree holds.
- **Off** never calls `process_poll` (`dropProcs` clears what the last one found). What is lost is
  real: a server nobody announced, every left-behind warning, and `kill_plan`'s `seen_procs`, so a
  close can miss a process whose parent had already exited. The Settings row's *why* says so.

## Not yet

Closing a stack's pane is still the single SIGHUP every pane gets, so a recipe's own `trap` cleanup may not run; sending Ctrl+C to the foreground group first is the next step. Container logs are not shown yet. Agents cannot see stacks until the MCP tools grow `stack_status` and `ensure_stack`.
