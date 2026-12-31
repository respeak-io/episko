# Sessions: engines, permission modes, other agents, external, restore & History

> Rules and their reasons, compressed. The full narratives live in git history (CLAUDE.md before the split). Trust the code over the docs when they disagree, and fix the doc in the same commit.

## Claude launch engines

`termEngine` picks where a Claude terminal lives; its hook instrumentation is identical for **embedded** (xterm pane), **ghostty**, **terminal / iterm**. Provider adapters declare `external-terminal` when they can preserve their control plane outside Episko. Codex does not yet, so its launch stays embedded and the UI says so rather than displaying an engine it will ignore.

## Provider launch permissions

`permissionModes` (`cc-perm-modes`) is a provider-keyed preference. Settings reads the
selected provider's `permissionModes` from `src/providers/index.ts`; changing Agent
replaces the choices and restores that provider's last selection. A terminal-only agent
advertises no `launch-permissions` capability and gets an intentional “configure this in
the agent” note. The former `cc-perm-mode` value migrates into Claude's entry.

The mode is only a *starting* policy, so it is not copied onto `Sess`: Claude's ⇧⇥ and a
provider's own TUI/config can change the live policy after launch. The new-session dialog
chips a non-default policy because that is the last moment the stored launch fact is
guaranteed true.

Both backend mappings are whitelists, never passthroughs:

- Claude's `permission_mode_arg` in `pty.rs` maps its six adapter choices to
  `claude --permission-mode`; standard emits no flag. Every embedded/external Claude
  spawner uses it, including the generated shell-script path. A seventh id, `ask`, is not
  offered in Settings: it emits `--permission-mode default` out loud, because silence defers
  to `defaultMode` in the user's own `settings.json`. Sessions without a project use it
  (below), and `launch_mode` forces it for the home folder whatever arrives.
- Codex's mapping lives at the provider boundary in `agent.rs`: `On request` emits
  `--ask-for-approval on-request`; `Read only` combines `never` with the `read-only`
  sandbox; the unoffered `ask` combines `untrusted` with `read-only`, because `on-request`
  takes its sandbox from `config.toml` and may write anywhere under home without asking; `Auto` combines `never` with `workspace-write`; `Full access` emits
  `--dangerously-bypass-approvals-and-sandbox`; `Codex config` emits nothing. The
  sandboxed `Auto` combination is the current stable expression of the old
  `--full-auto` behavior. Unknown ids emit nothing.

Whether an in-app approval card can appear is part of each provider-owned mode
definition (`asks`), distinct from the `permissions` capability that says the adapter
can route a native approval when one occurs. The quick-start guide consumes that
neutral fact rather than naming a vendor.

Claude validates its mode spellings and exits on an unknown one;
`claude_cli_still_accepts_every_permission_mode_we_offer` (`#[ignore]`d, no tokens, no
auth) checks the real binary per `RELEASE.md`. Rust unit tests pin every Codex mapping,
including hostile/unknown input and flag ordering before `resume`.

## Priority (`priority.rs`, Settings › Launching)

Five agents running their test suites at once oversubscribe any machine, and at normal
priority they compete with the desktop on equal terms: the window you are typing in
stalls. `cc-pane-priority` (on by default, `local`) puts everything a pane starts below
normal instead. That is a priority, not a cap: an idle machine still gives a pane every
core, which is why there is no CPU-percent limit beside it (a hard cap throttles an
overnight fleet nobody is competing with).

- **Every spawner calls `PanePriority::adopt` on the child pid**: claude, shell, task,
  agent, and the Codex App Server, because that sidecar rather than the TUI runs the
  agent's commands. Adopting never fails a launch.
- **Windows: one job object for every pane.** `JOB_OBJECT_LIMIT_PRIORITY_CLASS` pins
  every process in the job, children included, and a process inside cannot raise itself
  (Chromium sets its renderers' class; it is ignored). Because it is a job, the switch
  reaches running trees: off sets the class to normal, then drops the limit so programs
  may choose again. `BREAKAWAY_OK` stays set, since a program that asks to leave a job
  fails to start without it. The priority job never kills on close; each pane's own job
  does (below).
- **macOS: `setpriority` to nice 10 at launch**, inherited by everything forked after.
  Only new sessions follow a change: raising a process back takes root, so lowering the
  running ones would be a switch with no way back.
- **What it cannot reach**: whatever a child starts before it is adopted (microseconds;
  even a `.cmd` shim takes milliseconds to start its target), Docker's VM, and system
  services a command calls into — `tasklist` and `wmic` are served by WMI's host.
- The executed tests (`priority.rs`) spawn real processes and read the class back.

## Closing a pane ends what it started (`end_pane` in `pty.rs`)

Closing or shelving a pane ends **the work it started**, not just its process. The hard case
is Windows, which kills no child with its parent: a dev script that exits leaves its
`vite --watch` running with a ppid that names a dead process, so a tree walk from the pane's
root no longer reaches it (nine of these once held 13 GB). The opposite hazard is just as
real: everything a pane launches stays in its job, `cmd /c start` and libuv's `detached`
included, so a close that ends the whole job also ends the VS Code a shell's `code .`
opened, the browser `gh auth login` started, and the Gradle or turbo daemon other panes use.

- **One plan, shown and carried out.** `external::kill_plan` answers what closing a set of
  panes ends and spares; `pane_kill_plan` returns it to the frontend's close preview and
  `end_pane` executes the same call a moment later, so the two cannot disagree. A pane's
  set is its roots (the PTY child, plus the Codex App Server), their descendants through
  start-time-checked parent links (`ProcTable`, never a bare ppid), on Windows every pid
  its job holds (`JobObjectBasicProcessIdList`), and whatever a poll recorded under it
  (`seen_procs`, pid *and* start time). Episko and its ancestors are never in it.
- **`cc-pane-kill` decides what is spared** (Settings › Launching, *When a session closes*,
  `local`). **`safe`, the default**, spares the top of an app's tree when it is on the known
  list (`APPS`: editors, browsers, file managers) or is a Mac app (`app_bundle`); on Windows
  the owner of a visible top-level window at any depth (a venv's `python.exe` is a launcher
  whose same-named child draws the window); a shared build daemon (Gradle, Kotlin, nx, turbo,
  sccache's server) at any depth; and **every descendant of a spared process** (VS Code's
  extension host has no window). A browser started with `--headless` or
  `--remote-debugging-*` is a test runner's and is never spared. The pane's root is never
  spared. **`aggressive`** spares nothing and terminates the job.
- **What runs from the pane's own folder is its work.** A process whose executable lies inside
  the pane's workdir (a `pnpm tauri dev` build in `target/debug`, an Electron in
  `node_modules`, a venv's python) is never spared for its window, its name or its bundle, and
  neither is the same-named child a venv launcher starts. Only the shared-daemon rule still
  applies to it. Without this, rerunning a GUI dev task left the old app holding its exe and
  its port. Paths compare after `norm_path`, case-insensitively on Windows, against both the
  spelling the pane was given and its canonical one. A workdir that is a drive root, the home
  folder or above it is nobody's project and counts for nothing, since every per-user install
  lives under home. The backend keeps a pane's folder after the pane exits on its own
  (`AppState.pane_dirs`), so a later close still has it.
- **Removing a worktree ends what lives in it.** `end_panes_in` ends the worktree's panes like
  a close, and also ends whatever the safe rule would keep whose executable or cwd is inside
  the folder being removed, together with everything under it, shared daemons included: a
  process left in there would keep the folder from being deleted. The removal dialog asks
  `pane_kill_plan` with the same folder (`removing`), so those processes are listed under what
  ends. The call returns once the end is done, and the removal waits for it.
- **A Mac bundle is an app only where apps live.** Every framework Python (Homebrew,
  python.org, the CLT's `/usr/bin/python3`, and each venv made from one) runs as
  `…/Python.framework/…/Python.app/Contents/MacOS/Python`, and Cypress runs from a bundle in
  its cache, so "has a `.app` path" spared a pane's uvicorn. `app_bundle` takes the outermost
  bundle only when it sits under an `Applications` folder, with no `.framework/` or
  `node_modules/` on the way and not named for a runtime (`BUNDLE_RUNTIMES`). A real window
  check (CGWindowList) would be better and is not done.
- **Ended one pid at a time** (`external::carry_out`, `platform::kill_exact`): the start
  time is re-checked right before each signal, oldest first so a supervisor cannot restart a
  child, and a pid whose start time is unknown (0) is never touched. No `taskkill /T` on a
  tree nobody computed. **Windows** terminates at once (it has no polite signal); **elsewhere
  the root gets the PTY's SIGHUP and the rest SIGTERM**, and SIGKILL follows 1.5s later (0.8s
  on quit) only for what is still the same process, so claude's exit handlers and a
  transcript append before a move or handoff still run. A spared process stays in
  `seen_procs` marked `kept`, which keeps it out of *Left behind* and out of the folder
  match; a doomed one that could not be ended (an elevated child, EPERM) stays recorded,
  so the next poll lists it there rather than nobody.
- **Safe on Windows looks twice.** Between the plan's snapshot and the kills, the pane's
  work can start a process that is in its job and in no plan. `straggle` re-reads the job
  and ends what is new, unless it descends from something kept.
- **Windows priority outlives the pane.** A process cannot leave a job, so an app a safe
  close keeps stays in the priority job at below normal, with everything it starts later,
  until it is restarted. The preview says so while that setting is on.
- **Windows: one job per pane**, nested inside the priority job (`PanePriority::adopt`
  assigns the priority job first; assigned second, it would nest above the pane's). A pane
  gets its job only once an assign succeeded, so a failed one leaves no empty job to trust.
  The job outlives the pane's own exit and goes only when the pane is closed, so a pane that
  ended on its own still takes its leftovers with it. What started and escaped the job
  (`BREAKAWAY_OK` stays set) between two polls (4s) is the gap left.
- **One end per pane.** Several flows close a pane twice (stop for a transcript, then
  close; the inspector's Stop, then ✕); `begin_ending` makes the second `kill_session` a
  no-op, a pane with nothing left returns without a snapshot, and `end_pane` takes one.
- **The preview** (`cc-close-preview`, on by default): before a close or shelve, the
  frontend asks for the plan (1.5s at most, then it closes unlisted) and asks only if it
  ends something beyond the root, the agent's own MCP servers (`splitLaunch`, from the last
  poll) and wrappers (./closeplan `shownPlan`). An existing mid-turn or idle question takes
  the list into itself, and a bulk close (sign-off, removing a worktree) asks once for all
  of its panes. The question's tick, or Settings, turns the list off. Every path a person
  uses to end a pane goes through it: the header and row ✕, the row menu's Close and Stop,
  the fleet ✕, the inspector's Stop, and the servers popover's ✕ on a task or a stack.
  **Rerun is the exception**: it closes the old pane without a list, because what that close
  ends is the run being replaced, and its app goes with it under the own-folder rule. A second click while one is fetching or asking is
  dropped (`oneAtATime`), never queued as the same question for a pane already gone. The
  toast after a close waits for `pane-ended`, so it names only the pids that event reports
  as ended and says what was kept. A task stopped from the servers popover always gets a toast:
  the joined one when there is something to name, else *Stopped* with its label, at the latest
  5s later when no `pane-ended` comes (a pane with nothing left to end emits none).
- **Quitting** follows `cc-quit-kills` (on by default, `local`), in either mode:
  `end_all_on_quit` runs one plan over every live pane, every pane that still holds a job and
  every pane a poll recorded, synchronously on `RunEvent::Exit`, killing directly
  (`TerminateProcess`, `kill(2)`), never through a spawned process. An update quits by
  neither road: the Windows installer `process::exit`s inside the updater, so its
  `on_before_exit` (`updates.rs`) runs the same end, and elsewhere the frontend calls
  `end_panes_for_update` before `relaunch`, which restarts without `RunEvent::Exit`. On Windows
  the hook runs before the installer is launched, and that launch can still fail (a declined
  UAC prompt). The plugin offers no later hook, so the failure is reported instead: the
  frontend asks `panes_ended_for_update`, which shows the window the plugin's cleanup hid and
  says whether the panes were already ended, and the toast then says so. The panes show as
  exited, since each one's `pty-exit` still arrives. Elsewhere the panes are ended only after
  the install succeeded, so the step left to fail is the relaunch, and the toast says to reopen
  Episko. **Aggressive** also
  terminates the jobs, which reaches a breakaway process and a pane whose job could not be
  made, and keeps `KILL_ON_JOB_CLOSE` on them, so the kernel ends them after a crash too.
  **Safe** cannot: the kernel cannot filter, so a safe pane job never carries the flag, and
  **a crash of Episko in safe mode leaves the panes' work running** (the next start lists
  it under *Left behind*). Off, Windows leaves servers running; on macOS quitting still
  closes every pane's terminal, so a foreground server gets a hangup and usually stops
  anyway. A webview reload is not a quit and ends nothing.
- **Sleep ends nothing and is not a leak**: every process is frozen and resumes as it was.

## A terminal beside the session (⌘T)

Most shells are opened to run a command the agent just printed, so ⌘T puts the shell **beside**
the session on stage rather than in a pane of its own: the session keeps the left column at full
height, the shells stack on the right in launch order, and the shells nest under the session's
sidebar row. Settings › Launching (`cc-term-split`, on by default) turns it off; `terminalOther`
(⌘⌥T) takes whichever layout ⌘T is not set to. With an external launch engine ⌘T still opens the
external app and the switch dims.

- **One mechanism with run groups.** `stageGroup` holds a run's `groupId`, a maintenance session's
  `Sess.group.id` *or* an anchor session's own id; `inStageGroup`/`stageKeyOf` (./grouping) answer
  membership for all three, `paintStage` (./panes) lays them out, and `#terminals.tiled.split` is the
  grid variant. `stageMembers` answers a run or an agent group, never a split. The sidebar header and
  the run-only verbs stay run-only. An **agent group** is never folded in the sidebar, since its
  members sit under their own projects: it is reached from a member row's ⊞ N tag and from Back, and
  it does not survive a quit, like a split. `groupFocus` keeps the active tile, so a late member
  never takes the keyboard, `memberTakesStage` keeps it off the stage once you have left for a
  mirror, and `paneCapName` names each tile by its project and, until a first prompt gives its
  title something to say, by its line (docs/maintenance.md § Maintenance session). A task never anchors — a shell tiled
  into a run's output read as part of the run, and a chain's mosaic is the chain's — nor does an
  external pane (`splitAnchorFor`).
- **A split shell is never `activeId`.** `setActive(shell)` redirects to its anchor and focuses the
  tile; a tile click is `focusTile`, which moves the ring and the keyboard and nothing else. So the
  header, inspector, auto-fetch, the outline and the ✕ stay on the session being read, and
  `activeCwd()` (what the next ⌘T anchors on) is the session's, not the shell's. The nested row
  never lights as active for the same reason.
- **The rail follows the stage, and the row says where the shell really is.** Drift re-points the
  session (`adoptCheckout`) and nothing may `cd` the shell, so their folders can part.
  `clusterByWorktree` files a split shell by its anchor, or the two sit under different ⑃ headers
  while the stage tiles them; `shellElsewhere` then gives the nested row a chip naming the checkout
  it still runs in, since a command typed there lands in that folder. Only the rail reads it this
  way: `s.workdir` stays the truth for anything that acts on a checkout, so removing that worktree
  still counts and closes the shell.
- **`splitBeside` decides, `launchShell` obeys.** The setting, the `other` flag and the anchor rule
  are read in one function; `handToTerminal` passes `from` (the session a git verb was refused for)
  so a prefilled command lands beside that session too. A second "is split on?" test at a call site
  would be the half-off switch the sound rule warns about.
- **Closing the anchor un-splits its shells** (`splitOf` cleared) rather than closing them: a
  command running in one is not the close's to kill. Closing a shell repaints the stage through
  `paintStage` (the grid reflowed, the row count with it, and no ResizeObserver fires); the last
  shell gone untiles the anchor. Nothing here is persisted: a shell has no roster row, so a split
  does not survive a quit, exactly as a shell never did.
- **The alt chord had to be made to work first.** With ⌥ held a Mac reports the option-layer
  character (⌥T is †, ⌥E is `Dead`), so `comboOf` reads the physical key (`code`) under alt and
  only under alt; `key` stays the layout's letter everywhere else (`test/keys.test.ts`).

## A session row's own menu

Right-click a row under a project — a live pane, a shelved one or an external one — and `openSessionMenu` (./projmenu) opens the same `#ctxMenu` the project header and the ⑃ cluster header use, carrying that row's verbs. The dashboard's session rows emit `data-sel` too, so they answer the same way.

- **One mode for three kinds.** They answer the same question and differ only in how much of the session is ours: a live pane (all of it), a shelved one (a row and a transcript, so *Resume* and *Take off the shelf*), an external one (neither, so it can only be jumped to). Nothing on an external row stops it — Episko did not start it and `kill_session` cannot reach it.
- **`.srow` is matched before `[data-key]`**, the rule `data-wt` already follows one level up: a shelved or external row carries its *project's* key, so the general lookup would answer a row that has its own menu with the project's.
- **The head is the row's own glyph and label.** `rowGlyph`/`rowLabel`/`pastLabel` are exported from ./sidebarview for it, because the glyph vocabulary already lives in two tables that must move together and a third spelling would drift — and a menu must look like it belongs to the thing you clicked.
- **A row that cannot apply is dropped; one whose absence would read as a bug is greyed with why.** ⇩ follows `canShelve`, the same predicate the header ⋯'s *Shelve this session* reads. *Switch branch…* needs a branch, and greys while anything in that checkout is mid-turn (`busyIn`, shared with the worktree menu's switch row). *Review working set…* is an agent's only, since only an agent's folder is measured by the dirty sweep, and it reads the app-wide `dirtyByFolder` rather than `Sess.git`, which is only fresh on stage — "not read yet" is not "nothing uncommitted".
- **The branch pop hangs off the sidebar row, not off the menu.** `openSessionBranchPop` asks git first, so the menu is long closed by the time anything is placed; `rowAnchor` re-finds the row by its `data-*` if a repaint replaced the node meanwhile.
- **A task pane carries its own verbs first** — ⟳ *Run again*, ⋯ *Run again with…*, ■ *Stop*, ↗ *Reveal source* and the ▶ Run pin, all of them ./taskrun's and ./tasks', all of them already on the inspector's task card. ⟳ **replaces** the pane rather than adding one and re-runs *this step only*, so its sub says which; ■ keeps the pane and its output where ✕ takes both, and the two subs say so rather than leaving you to find out. A definition that has gone from the last discovery greys the row with *rescan with ▶ Run* instead of toasting after the click. The failed-task handoff stays in the card: it needs a target session picked, which is a submenu rather than a row.
- **Every act is a verb that already exists elsewhere** — ⌘T's shell (`openShellFor`, so `splitBeside` still decides where it lands), the inspector's working-set card, branch chip and task card, the drift card's follow/move, the header ⋯'s shelve and ✕, the shelf's ⟲. The menu adds reach, never a second implementation to keep in step.

## Back and forward between screens (./nav)

‹ › at the left of the stage header, the mouse's back/forward buttons and two bindable actions
(`navBack`/`navForward`: ⌘[ ⌘] on macOS, Ctrl+Alt+← Ctrl+Alt+→ elsewhere) step through what has owned the
stage. A *location* is a session (`activeId`) or a copy of `mirror` — an external or shelved
mirror, a project dashboard, the fleet, a pull-request review. ./nav is the pure half (two stacks,
the cursor, `sameLoc`, the labels); main.ts holds the driver beside `renderAllNow`.

- **One recording point.** `renderAllNow` compares where the stage is against the cursor and
  records a difference (`visit`), next to `syncAttn`. Every `takeStage` schedules a pass
  (`setStageMoved`), so `setActive` — which paints its own surfaces and calls no `renderAll` — is
  recorded too, and a pass only ever sees where the stage *settled* within a frame: a close that
  lands on home and then on the next pane is one entry, not two, and a handover caught mid-flight
  (`null`) is none. **A handover that spans an await is not one frame**: *Move session* and a task
  re-run close the pane, await IPC, then stage the replacement, and a frame painted in between
  would record the sidebar neighbour the close fell to — a place you never chose, one Back away.
  Such a flow takes `holdNav()` (./dom) before the close and releases it in a `finally`; while
  held, `renderAllNow` records nothing, and the release schedules the pass that records where it
  landed.
- **A tab is a place, as it is in a browser.** The fleet's Overview/Maintenance, Maintenance's
  sub-tab and the project a tab is narrowed to, and a dashboard's Today/Maintenance/Atlas with its
  sub-tab, ride on the entry as `Loc.at` (./nav's `Place`); `here()` reads them through
  `fleetPlace`/`dashPlace`, and `mirror` stays field-less. `Place.hash`, the atlas viewer's exact
  position, rides along uncompared (docs/atlas.md). A tab the project no longer has is not alive
  (`dashPlaceLive`), or Back would land on Today and record it for ever. A switch must schedule a `renderAll`,
  since the pass is the one recording point and a switch that only repaints its own pane is
  recorded late or never. A step within one screen only moves the tab (`openFleetAt`,
  `openDashboardAt`): `openFleet` would forget which session ✕ leads back to, and
  `openDashboard` re-reads the whole project. Sorts, filter chips and enlarge overlays are not places.
- **A step moves the cursor before it opens anything**, so the pass after it finds the stage
  already where the cursor says and records nothing; forward survives a step back.
- **Reopen through the verb a click uses** (`openLoc`): `setActive`, `openRunGroup`,
  `openExternal`, `openDormant`, `openDashboardAt`, `openFleetAt`, `openPrReview`. Nothing here touches
  `takeStage` or `hidden`, so a new stage kind is a new `Loc` arm and a new opener, not a new path.
- **Identity, not labels.** An external mirror is keyed by pid (its session id rotates on
  `/clear`, the same reason `mirror` carries the pid). A tiled run group is **one** location:
  clicking a tile moves `activeId`, so `here()` reports the group and the tile is not an entry. A
  split shell is never `activeId`, and dialogs and overlays (Settings, the diff, ⌘K, ⌘P, History)
  never touch the stage, so neither is an entry.
- **Dead entries are skipped and dropped as a step passes them**, and the buttons ask the same
  `alive` predicate through `peek`, so a closed session never greys in as a destination. A
  dashboard or review stays alive while its root is a project the sidebar lists, from the same
  sources ./grouping's `allProjects` reads: a favourite, a live pane's project, a shelved one's,
  an external session's repo, or a checkout mid-removal. The back stack is capped at 50.
- **Ctrl+[ is Escape to a terminal**, which is why the non-mac default differs: a `KeyActionDef`
  may carry `pc`, and `shippedCombo`/`defaultKeyBinds(mac)` pick per platform. On a Mac, where
  `mod` is ⌘ *or* Ctrl, `comboOf` reads a bare Ctrl on `[`/`]` as no modifier at all, so Ctrl+[
  still reaches a pane as ESC (and Ctrl+] as ^]); and a bracket typed with ⌥ (German, French,
  Nordic layouts put `[` on ⌥5) drops that ⌥, since it is part of the character. Left and right
  are the only arrows `comboOf` binds. The buttons sit in the top bar's `.top-nav`, beside ⌘K, so no
  stage's header paint rewrites them; `renderNav` sets their state and tooltip every pass.
- **Never ship Alt+←/→ off macOS**: an app chord is matched before xterm, so a pane never sees it,
  and that is the word jump in Codex's composer, Claude's input and every readline shell. The PC
  default is Ctrl+Alt+←/→ (JetBrains' back/forward), which no terminal binds; rebinding is one row.
- **./keys never reads the platform.** Every function that resolves a default (`clampKeyBinds`,
  `keyOverrides`, `resetKey`, …) and every matcher takes `mac`, so vitest runs both platforms.
  `clampKeyBinds` settles the user's stored chords **before** any shipped default, so a default a
  release adds (⌘[ here, on a chord a Mac user may already have bound) loses to the user's
  binding rather than silently switching it off.

## Coding-agent providers (`kind:"agent"`)

Every coding conversation is now `Sess.kind === "agent"`. `provider` is a stable catalogue id and `capabilities` says what its adapter can actually supply: session state, activity, context, usage, runtime permissions, launch-permission choices, resume, history, external-terminal support, and Episko's tools with a brief at spawn (`episko-tools`). Shells and tasks remain their own kinds. `isClaude` is reserved for Claude-specific launch/protocol decisions; shared surfaces gate on `hasAgentCapability` / `hasSessionState`.

`spawn_agent` runs non-Claude CLIs in an embedded pane: same PTY, xterm and project tree, with an optional provider control plane beside it. `AGENTS` in `pty.rs` is the discovery table (21 entries); `list_agents` returns all rows with `path` and `capabilities`, and `launchAgent` builds the self-describing session.

**Which agent runs is a preference, not a per-launch question.** It is one of three facts about a launch beside `termEngine` (where the terminal opens) and that provider's entry in `permissionModes` (how it starts), and it is stored and read exactly like them:

- **Global**: `defaultAgent` / `cc-agent`, Settings › Launching, listed *first* of the three because it is the outermost — what runs, then where, then how. Claude Code is the default **value**, no longer a hardcoded choice.
- **Per project**: `agentByProject` / `cc-agent-by-project`, a `Record<colorKey, id>` set from the project's own context menu (`Agent · X`). Keyed by repo root, so every worktree of a repo inherits one answer — which is why the worktree menu names the agent but has no picker of its own; a per-checkout picker would be setting something other than what it appeared to. Personal, in `localStorage`, deliberately **not** `.episko/` — a colleague opening the same repo keeps whichever agent they drive.
- **`pickAgent`** (./types, tested) resolves the two with a plain cascade: override → default → Claude, skipping any id that is not **installed** — `agentInstalled`, not merely "present in the list", since the list now includes agents this machine hasn't got. That skip is the whole reason it is a function: both prefs are ids in `localStorage` and the probe re-runs every startup, so without it uninstalling an agent breaks ⌘N in every project pinned to it. A dead *override* drops to the default rather than straight to Claude — the plain cascade every settings system has.
- **`launch()` resolves the provider before it builds anything.** A resume carries `resumeProvider`, so changing the default cannot reopen a Codex thread in Claude (or vice versa). Dashboard issue dispatch follows the same project preference; its claim is released from provider-neutral `pty-exit`, so no provider-specific lifecycle hook is required.
- **Every launch surface says which agent it is about to start**: the project menu's `＋ New session` sub, the worktree menu's `＋ New session here`, and a chip in the new-session dialog — shown only when it is *not* Claude, on the same "the chip means something is different here" rule the permission-mode chip follows. The dialog shows any integrated provider's non-default launch policy. Settings swaps the policy list with the selected agent; unsupported agents get an explicit terminal/config fallback.

- **The list is what Herdr detects, because that list is the industry's** — Amp, Antigravity, Cline, Codex, Cursor, Devin, Droid, Gemini, GitHub Copilot, Grok, Hermes, Kilo, Kimi, Kiro, Maki, MastraCode, OMP, OpenCode, Pi, Qoder, Qwen. **Three binaries are not their product's name and cannot be guessed**: Antigravity ships `agy`, Kiro ships `kiro-cli`, Cursor ships `cursor-agent`. A wrong name here fails *silently* — the agent simply never appears on a machine that has it, which is indistinguishable from not having installed it — so each one comes from the vendor's own installer rather than from the label.
- **Claude Code is deliberately not in the table.** `spawn_claude` launches it instrumented; a second entry would offer the same binary stripped of the phase, cost, context and permission cockpit that are the reason to run it in Episko, with nothing on the row to say which one you picked.
- **Integration is capability-based.** Claude's adapter is its existing hooks/statusLine pipeline. Codex starts one loopback [`codex app-server --listen`](https://developers.openai.com/codex/app-server/) per pane; Episko observes JSON-RPC while the real TUI connects with `codex --remote`. `src/providers/codex.ts` is the only frontend module that knows Codex item/method shapes and normalizes them into `src/agents.ts`'s shared events. It supplies phase, activity, context/token usage, approvals, rate limits, history and resume. Codex spending is explicitly an API-equivalent estimate: App Server's cumulative USD estimate wins when present, otherwise its per-model usage groups are priced at standard public API rates. Its WebSocket transport is experimental; the isolated backend transport is the compatibility boundary if Codex changes it. The complete extension contract lives in `docs/providers.md`.
  - Each pane owns a dedicated App Server, so the observer claims its top-level thread without comparing the App Server's resolved `cwd` to the launcher's spelling; this also lets `/clear` replace the route. It keeps that thread's full descendant set. Descendant tool/file activity and approvals are tagged and routed into the parent's shared timeline/approval queue; their lifecycle, plan and token events are ignored so a child cannot mark its parent done or replace its plan. Activity ids include the child thread id to prevent collisions.
  - App Server quota notifications are sparse, so the backend folds concrete fields into its last complete quota read. It hashes a stable ChatGPT identity into an opaque scope; API-key/Bedrock auth exposes only its mode, not a credential identity, so those readings deliberately stay per-pane instead of risking a cross-account merge. The neutral fleet reducer shares or clears snapshots only among panes with the same non-null scope. `account/updated` invalidates old identity/read state before it requests a fresh account and complete quota snapshot; a webview reload explicitly refreshes account quota, thread metadata and the usage estimate.
  - A provider without an adapter is honestly terminal-only. `midFlight` then answers false because nothing can report it idle; otherwise one long-lived pane would make its checkout permanently unswitchable. Integrated agents use the normal phase/attention rules.
  - The **dirty dot does** count an agent pane's folder (`refreshDirtyStates`), because "this checkout has uncommitted work" is answered by git, not by telemetry. A shell's still doesn't: a shell is as often opened to look as to change.
- **Detection is `resolve_cli`, and it lives in `pty.rs` rather than beside `resolve_claude`.** Its Windows half *is* `win_resolve` (which exists for `argv_command`), and `platform.rs`'s first half must stay free of crate dependencies. Two deliberate differences from `resolve_claude`: it returns `None` rather than falling back to the bare name (a fallback would put all 21 agents in every picker, 20 of them a route to "command not found"), and it never spawns a login shell (`resolve_claude` can afford one probe; this runs the whole table, and 21 login shells is a visible stall on a Mac — `augmented_path()` already harvested that PATH once per run).
- **The terminal-only launch goes through `argv_command`**, the same helper `spawn_task` uses. Integrated provider launchers own their command shape; Codex's helper likewise crosses through `cmd.exe` for npm `.cmd` shims on Windows.
- **Keystrokes take `clipboardKeys`, not `shellKeys`.** These are full-screen TUIs that own their keyboard; a shell pane's ⌥/⌘ word-navigation rewrites would land inside whatever the agent has bound there. Ctrl+Shift+C/V is the one pair worth taking, because Ctrl+C has to stay the interrupt.
- **The pid stays out of Claude's `owned_pids`** because that set only filters Claude's external registry. Integrated runtimes live in `agent_runtimes`, stop with their PTY, join the provider-aware restore roster, and are adopted after a webview reload. Terminal-only providers advertise neither resume nor history and therefore do not join the roster.
- **The selectors paint real provider marks, never inferred initials.** Vendor ids and vetted SVG imports live together at `src/providers/logos.ts`; the shared project menu and Settings ask that boundary for a trusted fragment. Most marks come from the version-pinned Lobe Icons SVG catalogue, while Droid/Factory, Maki, OMP and Pi use first-party compact assets because substituting similarly named AI products would be worse than a neutral fallback. `AgentSpec.mark` remains only as a backwards-compatible backend wire field. A contract test requires every catalogue id to have an explicit asset mapping. Expanding *more supported* keeps the menu header in place and scrolls the bounded agent list instead of growing beyond the viewport.
- **What isn't installed is shown, greyed, rather than dropped — and this replaced the opposite rule.** `list_agents` used to filter, copying `available_terminals`' contract, and that was wrong: an external terminal Episko doesn't offer is one you can plainly see is not on your Mac, whereas an agent that silently fails to appear is indistinguishable from Episko not supporting it, and the only place to take that question is the issue tracker. The picker now lists the installed ones above a fold and the rest below it (`agentShowAll`, sticky for the app's life), each greyed row saying `not on PATH · <bin>` — **the binary name is the answer**, more precise than any install link and immune to the rot twenty-one vendor URLs would bring. `cls: "dis"` is what makes them inert: every click listener on `#ctxMenu` that can see them bails on a `.dis` row before reading its act, so there is no dead branch to write. Settings offers installed agents only (a segmented control cannot carry twenty-two), and says in its hint how many others exist and where to read about them. This is the rule `tasks.rs` already follows for a Runnable that cannot run and `projmenu.ts` for a worktree that cannot be removed: **what can't be used says why.**
- **The `Agent · X` row is on the project menu unconditionally**, including on a machine with nothing but Claude installed — which is the case where it earns most, since the picker behind it is where "Episko supports twenty-one of these" is written down. Dropping it there would hide the feature from exactly the person who hasn't found it.
- **`»` is two tables.** `sidebarview.ts` draws the glyph and `tray.ts`'s `SHAPE` names the shape `icons.rs`'s `shape_sdf` rasterises (`dchevron`); change them together or the tray disagrees with the rail beside it. It is deliberately not a diamond variant — `◆` is the one glyph in that menu meaning *drop what you are doing*.

**What this is not.** Episko does not classify state by matching the terminal's bottom buffer. It reads provider-owned structured interfaces (Claude hooks, Codex App Server). A later OpenCode adapter should implement the same normalized event seam, not add screen regexes that silently break when a TUI is restyled.

## Sessions without a project (`loose.ts`)

Something that belongs to no repository (clearing a disk, reading a log) runs in the home
folder. ⌘K offers *New session without project* for any typed text, carrying the text, and as
a command of that name with none; the sidebar files these sessions under *No project*.

- **The folder is the identity**, as for the fleet (docs/mcp.md § Fleet): `inLoose(dir,
  looseDir)` is an exact `pathKey` match against `loose_dir` (`norm_path` of `HOME` /
  `USERPROFILE`, nfc'd at boot). Never a prefix: the fleet folder and most projects live under
  home. A restore, a resume, an update's carryover, a reload's adoption and a History row are
  therefore one too, with no flag stored; `launch` names them *No project* and keys them to the
  home folder whatever the caller passed.
- **It always asks.** `launch` and `launchAgent` send the provider's `askMode` past the global
  and any project mode (`startMode`): `ask` for both. `spawn_claude` and the Ghostty and
  Terminal spawners check the folder again (`launch_mode`), and `spawn_agent` does for Codex
  (`agent_launch_mode`), so a bypass never reaches argv for one. `looseAgent` never picks a provider with no `askMode`; a History resume
  keeps its provider, and one that cannot be told to ask starts on its own settings.
- **Provider**: Episko's model when it is a CLI (Claude today), else the default agent if it
  can ask, else Claude. Always embedded and focused on stage, and with no MCP tools:
  `start_session` would cut a worktree of home.
- **The typed text** goes into argv when `claude_takes_prompt` says `spawn_claude` would take it
  (`first_prompt_ok` with `prompt_arg_safe`). Otherwise, for an npm `.cmd` shim, a single word or
  another provider, it is typed into the prompt once the REPL is up and never sent
  (`launchWithText` → `prefillFresh`), as the Fleet door does. No new Enter. Such a launch is
  embedded whatever the engine, since an external pane has no PTY to type into. Home is never a
  trusted folder, so Claude's trust dialog usually comes first: there the text waits for the
  first statusLine (Codex: its first thread event) with no 15 s cap (`freshReady(sid, true)`), and is dropped with a toast if
  the session ends first, because a digit typed into that dialog would answer it.
- **The palette rows trail everything**: after the matches and the ask row, and `defaultSel`
  never starts on them, so Enter opens the best match or asks Episko, and a typo never starts a
  session. *New session in <project>* starts one in the project on screen (its root, its own
  agent and mode) by the same text rule; the fleet's folder and home are never that project.
- **Sidebar**: one *No project* group after the projects under every sort (`looseAtEnd`), shown
  only while it holds a live, shelved or external session. Settings › Sidebar › *Sessions without
  a project* (`cc-loose-place`) moves it before them or hides it. Hidden is the rail's alone
  (`railProjects`), and not while a session in it asks you something, since a hidden question is a
  trap: `projectList` keeps the group, so ⌘K, the needs-you badge, the tray and ⌘1–9 still reach
  it. ⌘1–9 number its sessions where it sits, last unless it is on top. It is matched by folder
  before name, so a project called *No project* or home's basename never joins it, and the fleet
  session stays out. No dashboard, project menu, drag or user group; ＋ starts another, and the
  rows keep their close, shelve and resume. `realProjects()` is the list without it, for the
  fleet dashboard, Maintenance and the palette's *Launch* rows.
- **Nothing walks home.** Task discovery, the dirty sweep, the branch and worktree polls,
  auto-fetch, `git_branch` after a launch, the dashboard, the explorer and `fleet_status`'s
  repositories all skip the folder; were home a dotfiles repo, the sweep alone would be a
  `git status` over every file under it. `probeIcon` refuses it for every caller (its read of
  first-level folders would raise macOS's access prompts), and `iconFor` ignores a logo found
  there before. ▶ Run shows no *Describe tasks…* strip for it, and `watchProposal` refuses
  home, so no stack, deploy or Maintenance read runs there and nothing writes `~/.episko`.
  Home is never a project: *Add a project folder* refuses it and a favourite there is dropped
  from the list.
- **It stays on this machine.** `sendGateFor` refuses a home session, since its folder names
  nothing on the other one; the palette drops *Send to…* for it, and `projectList` never turns
  home into a project row through a finished send.
- **History** files a home row under *No project*, and ◧ scoped to it lists home's own rows,
  never those of the projects under it.

## External (non-Episko) sessions

Discovered from `~/.claude/sessions/<pid>.json` (one per running interactive session; same path/format on Windows; VS Code-hosted included; format details in the `claude-code-local-session-registry` memory). The listing is OS-agnostic: `list_external_sessions` liveness-checks against `ProcTable`, one in-process `sysinfo` snapshot (no `ps` spawns; 3s poll).

- **Filter owned sessions by pid, never by session id**: Episko's own sessions register there too, and `/resume`//`/clear` rewrite `<pid>.json` with a *new* id, so an id exclude lets a live owned session reappear as "external". `owned_pids` plus the ancestry walk (`ProcTable::is_descendant_of`) also catch child-terminal launches.
- **The walk is deliberately broad and bites in dev**: `pnpm tauri dev` started from an Episko pane becomes its descendant, so a second instance's sessions vanish from the first's external list. **Run dev builds from a real terminal**, and prefer quitting the installed app; dev and installed share one `episko-debug.json` (keyed by `$TMPDIR`) but **not** localStorage (WebKit keys the store by binary identity; measured, and `scripts/reconcile-usage.mjs` depends on it, targeting `io.respeak.episko` explicitly).
- `read_transcript` mirrors read-only. **`focus_external_session` is written twice**, because "which window is that pid's terminal" has no portable answer. macOS: exact tab by tty via AppleScript for Terminal/iTerm2, else `open` the owning `.app` (required for Electron hosts, whose integrated terminal runs under a helper System Events can't target; we can front VS Code, not the panel). Windows: walk to the first ancestor owning a visible top-level window, then `SetForegroundWindow`. It must not stop at the windowless `Code.exe` pty host, must find classic `conhost` via a per-level *child* scan (it owns the window but is a child), and must give up rather than answer `explorer.exe` (a wrong window looks like success). Known gap: Windows Terminal as default console host is nowhere in the ancestry. A host owns one window per project, so the window is chosen by matching the project folder against the caption (hint read from the session's own registry file), falling back topmost.
- **Known gap**: sessions launched into an external Terminal/iTerm via `open -a` aren't in our process tree, so they rely on the id exclude and can leak after a `/resume`.

## Restorable sessions

Restore remembers what resumable provider conversations were on screen rather than copying conversation state. The roster stores `provider` + `resumeId`; Claude hands that id to `--resume`, while Codex hands its thread id to `codex --remote … resume`.

- **The roster** (`cc-restore`) holds open sessions whose provider advertises `resume`; `closeSession` removes an entry (explicit close means done); shells, tasks and terminal-only agents never join. Saves are debounced *with a ceiling* (`ROSTER_MAX_STALE`), because continuous events would reset a pure trailing debounce forever.
- **Resume `resumeId`, not `id`**: each runtime-id rotation starts a **new transcript file**, so the launch uuid goes stale as a resume target. `run_telemetry_server` preserves the incoming id as `claude_session_id` before forcing ours on; the frontend tracks `Sess.resumeId` and saves on rotation. Routing is unchanged.
- **`--resume` and `--session-id` are mutually exclusive** (resume wins); `--settings` stays keyed to the launch uuid, so `X-CC-Session` routes whatever id Claude runs under.
- **Verified against the real CLIs**: resume runs in the **original cwd** and a live id is never resumed twice (`dormantBusy`). A webview reload orphans every PTY; `live_sessions` → `backendLive` makes it busy, and startup re-adopts every provider-backed agent pane. Adoption waits for agent discovery, with the checked-in provider manifest as the capability fallback, so a fast `live_sessions` result cannot rebuild an integrated pane as terminal-only. Scrollback uses `ScrollBuf`'s sequence-number snapshot protocol, so a chunk emitted around adoption is neither duplicated nor lost. Claude hooks and the Codex observer keep routing to the stable Episko pane id.
- **`list_past_sessions` labels**: `ai-title` (last occurrence wins) → `last-prompt` → first user message. That layout is internal to Claude Code and unstable, so the chain is load-bearing. Bounded tail (64KB, widened to 512KB when neither record was in range). No transcript → dropped (launched-but-never-prompted writes none).
- **The transcript folder keys on the *physical* workdir** (`project_transcript_dir` canonicalizes via `physical_cwd`: `getcwd()` reports resolved paths, so encoding the user's spelling returns empty and reads as "no past sessions"). Windows canonical form is verbatim `\\?\` and **must** be stripped (`strip_verbatim`, separated so it's testable off-Windows). Both live in `platform.rs` (`repo_root_of` needs the same resolution).
- **Claude's cost counter survives the relaunch, so the day's baseline must too**: `total_cost_usd` comes back from `--resume` still carrying the previous process's spend (observed across a 25s kill; reset across 10h; undocumented where the line falls), and a new `Sess` with `cost: null` double-books the carried figure; that shipped (~$28 booked twice in one day). `costDelta` (usage.ts) keys the baseline by **Claude's runtime session id** (resume preserves it) and treats a *drop* as the counter restarting. The baseline is **persisted** (`cc-cost-base`), because memory-only missed the commonest route, quit→reopen→restore, and the drop branch is what makes a stale entry harmless, so retention is capped by count rather than age. **Anything that diffs a cumulative telemetry figure against a `Sess` field repeats the bug.**
- **The roster is a convenience layer rather than a system of record**: Claude transcripts and Codex thread history remain the durable sources.
- **An update's restart resumes what was running; a quit does not.** A quit is a choice and leaves dormant rows; an update ends sessions nobody chose to end. So `runUpdate` (./update) writes `cc-update-resume` (./carryover: the roster ids of every `canShelve`, un-exited pane, the active one last) together with a roster flush, **after the download and before `install`**, because on Windows `install` exits the app itself and no `beforeunload` runs. The boot spends the mark after `loadDormants` + `settleDue` and resumes those rows through `launch`, 400ms apart. It is removed before the first launch (a crash mid-resume must not loop), ignored when the version did not change (the install never happened) or after six hours, and left unspent under an external engine, which would open a window per session. Shelved rows are not in it, shells and tasks are not resumable, and a turn the restart cut off comes back at the prompt: Episko never types *continue* (the two-Enter rule).
- **The stage has one owner**: `activeId` and `mirror` (`{kind:"ext"|"past"|"dash"|"fleet"}`) are mutually exclusive; timer-driven inspector repaints must bail on `mirror`, and not merely on the external case; `stageGroup` is a modifier rather than another owner. **`takeStage(show)` in `dom.ts` is the only code that may touch `#extPane`/`#dashPane`/`#fleetPane` and the `stage-*` grid classes**, and **`"home"` is the fleet screen** rather than a splash: `dom.ts` imports nothing, so main.ts hands it `openFleet` through `setStageHome` and every exit from the stage goes through it. `closeExternalView` no longer takes the stage at all — `setActive` takes it for a pane, `leaveMirror` sends it home — because a closer that both clears the pointer and picks the next screen had two callers wanting each half. Openers hiding rivals by hand shipped two-of-four complete: both panes are `position:absolute; inset:0` with **no z-index**, so DOM order decides and a missed hide puts the mirror *behind* an opaque pane, reading as "the click only changed the colours". The dashboard and the fleet each hide the inspector column outright (`.app.stage-dash`, `.app.stage-fleet`); there is no longer a collapsed rail. Add a stage kind by extending `Stage`, never by poking `hidden` at a call site.

## Shelving, one session or all

The middle answer between leaving a session open and closing it. A shelved session's
process, PTY and WebGL context are given back; its **row stays in the sidebar** under
its project, one click from carrying on. `canShelve` (./types) is the single gate:
`isAgent` + not `external` + a workdir + the `resume` capability.

- **A shelved session is not a new kind of object.** `shelveSession` (./panes) builds
  the same `Restorable` a quit already writes (`rosterEntry`, ./mirror) and puts it in
  `dormants`, so it inherits the read-only mirror, the ⟲ button, `dormantBusy`, the
  `cc-restore` persistence and the provider reconcile at boot for nothing. The copy is
  the union of the two ways in ("shelved", never "from your last run"), because with
  one row shape a reader cannot be told which it is — and does not need to be.
- **The dormant row goes on before the pane comes down.** `closeSession` ends in
  `flushRoster`, which keeps only the dormants that are not also live; an entry added
  first survives the very flush its own close triggers, one added after loses the race.
- **`backendLive` is pruned by hand at the same moment.** `kill_session` drops the PTY
  synchronously, but `backendLive` is a 3s poll — so for three seconds `dormantBusy`
  would paint the fresh row "busy" and refuse the resume the shelve just made possible.
- **External sessions cannot be shelved, and that is the point.** `kill_session` cannot
  reach a process in the user's own Terminal, so the row would go while the agent ran on.
- **The verb and the mechanism are separate on purpose.** `shelveSession` (./panes) is
  the pane operation; `shelveSessionAsked` (./actions) is the verb the stage ⋯'s *Shelve this
  session* and the palette row trigger, and the confirmation is the whole difference between them. The
  sign-off sheet calls the mechanism directly, having already asked about the fleet.
- **`midWork` is what a shelve interrupts**, and it is wider than `midFlight` by exactly
  one case: a turn that ended while its fan-out runs on is `done` with no attention.
  Both shelve paths read it, so the single-session warning and the sign-off sheet cannot
  disagree about which sessions are still working.

**Earlier shelved rows fold.** Under each project the newest shelved row stays, and from two
older ones on the rest fold into one *N earlier sessions* row that unfolds in place (`foldPast` in
./grouping; the row on stage is never folded away). The unfolded projects are `cc-past-open`,
`local`: paths are this machine's. Rows under a ⑃ header (Settings › Sidebar) do not fold.

**Shelve all sessions** (./signoff, still *sign off* in the code; the top bar's ⋯) is the bulk
half. It opens a *sheet*
rather than an `ask()`, because the answer is not yes/no: two of the three groups it
lists are exceptions the user has to be able to change first. Sessions still working are
**kept** by default (the cost of stopping a turn is work you redo; the cost of leaving a
session up is what the feature exists to reduce), and shells/tasks — which can only be
closed, never shelved — are offered for closing with the switch **on**, listed by name.
Neither switch is remembered: both are answers about tonight's fleet, and a remembered
"close my shells" would kill a dev server three weeks later. The headline counts what the
switches have left selected, so it and the button can never disagree.

Two seams are load-bearing. ./signoff reaches `shelveSession`/`closeSession` through its
**host** rather than importing ./panes, because ./footer must close its popover and
./panes imports ./footer — a direct import closes the ring. And `#extPane`'s bar is
written per opener (`renderExtHeader` / `renderPastHeader`), since one pane now serves a
session running in another terminal *and* one running nowhere at all.

## Send to… (handing a session to another machine)

A Claude session can be sent to another of your machines or to a teammate through the sync
server (docs/handoff.md has the protocol, the ownership argument and the failure table). The
verb sits beside ⇩ everywhere shelving does: a live row's menu, a shelved row's menu, the ⌘K
action page and the shelved mirror's card. Each stays visible, greyed with `sendGate`'s
reason, so when the server has handoff off the button itself says so.

- **Sending starts with a shelve.** A live pane goes through `stopForTranscript` (./actions) and then
  `shelveSession`, so the dormant row exists before anything is packed and *Cancel* at any
  step leaves exactly a shelved session behind. `stopForTranscript` is the drift move's
  kill-and-wait, extracted so both callers wait for `pty-exit` rather than for the signal:
  a transcript packed while Claude still holds it open is a torn read.
- **A sent row stays, locked.** `handoffBusy` feeds `dormantBusy` and `histBusy`, so
  neither ⟲ nor History can resume a conversation another machine may own. The row's tag says
  where it stands (`rowText`); ↶ takes it back until the recipient claims it.
- **Only the server's outcome decides the row.** `done` archives the
  transcript here and removes the row (a *handed to …* row stays until ✕); a decline, recall
  or expiry puts it back on the shelf with a toast. A server that cannot be heard leaves it
  locked; only an explicit `enabled: false`, a list without it, or expiry plus an hour returns
  it, and then ⟲ asks first (`confirmReturned`), because nobody can rule out that the other
  machine already carried on.
- **Nothing is typed.** The brief is a headless, forked, unpersisted `claude -p` after the
  pane is gone (`handoff_brief`); the Enter rule's two places are unchanged.
- **Receiving ends in a shelved row.** The other machine's ⇠ row opens a sheet; *Resume here*
  claims it, and on the server's `done` the install writes an ordinary roster row and resumes it
  through `resumeDormant`, so restore, History and drift treat it like any session started there.

## History (`◷`, ⌘⇧H)

Answers "reopen the one I closed", which the roster cannot. It joins Claude's transcript scan (including IDE/terminal sessions) with Codex `thread/list`; selecting a Codex row uses `thread/read`, and resume carries the provider id. `history.ts` owns provider-neutral rules, `historyui.ts` the dialog, and each provider adapter maps its public history shape.

- **The cwd comes from inside the file, never the folder name**: the `<enc>` scheme is lossy, with no inverse. `transcript_origin` reads `cwd` (and `gitBranch`) off the first user record, from a bounded *head*. No `cwd` → dropped (`--resume` must run in the original dir, so the row could only fail).
- **Then `norm_path`**: Claude records the path as typed (`e:\proj` vs `E:\proj`) while everything compared against is normalised; skipping this made 135 of 219 rows read as worktrees, and 32 after.
- **Each row carries its `repo_root`** (`repo_root_of`, memoised per unique cwd, skipped for gone folders; the same enrichment `list_external_sessions` gets from `git_repo_info`). Load-bearing for `histProject()` and the ◧ scope filter: a worktree lives *beside* its repo, so no prefix test finds it.
- **Bounded before it reads**: an `(mtime, len)` pass ranks every transcript and only the newest `limit` get the tail scan, so `limit` caps I/O rather than rows. Runs on a blocking thread.
- **"Last active" is read out of the records, never off the file** (`TranscriptMeta::last_active`, a `line_timestamp` substring scan above the metadata gate). Claude appends untimestamped bookkeeping (`mode`, `permission-mode`, `ai-title`, `last-prompt`) when a session starts and again when it goes away, so **every transcript open at a shutdown is stamped with the shutdown, to the second** — four sessions last worked at 08:08, 10:30, 12:50 and 15:50 all read "6h ago" after one 03:41 reboot, and the same collapse files a day's work into the wrong day in the Trail. The file mtime survives only as the fallback for a transcript with no timestamped record at all. Rows are re-sorted on the honest figure after pass 2, since pass 1's mtime rank is only an approximation of it (mtime is never *earlier* than the newest record beneath it, so ranking the cheap pass by it is still sound — it can cost a slot, not correctness).
- **The scan was profiled, and both hot spots were the unguessable ones** (subprocess spawns and tail reads; the directory walk was negligible). Both were removed rather than paged: `repo_root_of` reads the `.git` layout directly, with no subprocess; it walks from the **physical** cwd (git resolves symlinks before answering, and a linked worktree's root comes from the canonically-written `gitdir:` file, so an unresolved walk disagrees with *itself* and splits a repo from its own worktrees); a **stale worktree**'s dangling `.git` pointer means "not a repository" rather than starting a parent search; following it would file a dead checkout under a repo that forgot it. Tested by substitution against git's own answers. `transcript_meta` reads a 64KB tail, widening to 512KB only when **both** `ai-title` and `last-prompt` were missing. Each is last-wins, so one in range means the newest is; accepting on *either* mislabelled rows. Verified against the full corpus: zero differ from an always-full read.
- **◧ scopes to the resolved project, and a project inside a folder keeps its own rows.** The path test is still the fallback (a deleted subfolder, a package favourited inside a monorepo), but a repo, pane or favourite nested *inside* the scoped folder owns its rows. Applied to every row, it gave a folder that holds other projects all of their sessions too: scoped to `Respeak_Experiments`, 111 of 116 rows were its children's.
- **Each provider's rows land as they arrive.** Claude's scan takes ~0.15s; Codex's `thread/list` starts `codex app-server` and takes 1.4–3.3s, and one `Promise.all` held the whole list behind it. A refresh keeps the row you picked (by provider and id) and an untouched selection on the newest row, so Enter just after opening still resumes the newest.
- **Same resume constraints as a dormant row, surfaced not hidden**: a live id is listed but tagged `live` (a second `--resume` interleaves); a vanished folder is tagged `no folder`, not dropped.
- **A shelved session's stage leads with what you asked, each question with its closing answer.** ./mirror paints the Questions sheet's thread (`qThreadHtml` with `live: false`, which drops *Find in terminal* and the ↩ mark) where the transcript's tail used to be, and that tail is the bar's second tab; a conversation with no questions opens on it. The questions come from the **whole** transcript (`readProviderAsked`, the read a resume seeds its outline with), never the mirror's 512KB tail, which on a long session held one question (`yeah`) and none of what it was about. The side card carries no copy of the list: the stage already is one.
- **The shelved card says what the conversation left behind, read off the transcript's own records** (`transcript_facts` in usage.rs, one pass over the whole file that parses only the lines a substring says can matter: ~30ms on a 29MB transcript). Claude's recap of where things stood (`away_summary`, minus the hint it appends for the CLI's reader), when it started, the last `cost-state` (a resume restores it rather than restarting it: none of 504 transcripts held two runs), the model and the context the last main-thread response sent (a subagent's is not this conversation's), how often it compacted, the pull requests it opened (`pr-link`, with their state from `gh_issue` — counted only when gh answers for that very URL, since a PR in another repo has a number too), and the files it wrote: a `toolUseResult` carrying `filePath` and `structuredPatch` is a write that succeeded, `type: "create"` one that made the file, and a failure is a plain string. Bash edits are not modelled, as in the live Context card. Absent is never zero: a provider without the reader answers `null`, and a field the transcript never wrote stays off the card. The folder's working set joins `refreshDirtyStates` while the card is on stage, as an external mirror's does. The stage's buttons and the answers' links go to its own listener on `#extPane`, not to main.ts's dispatcher. History's detail pane lists what you asked *below* its Resume button (that dialog's primary action must stay above the fold), with `askedHtml` over its own tail read.
- **The detail pane leads with what you asked**, above *how it ended*: a conversation is identified by its questions, and the last few messages of a tail are usually the agent's. Both come from one `readProviderHistory` read; the envelope turns Claude writes as you (`<command-name>`, the `Caveat:` preamble, an interrupted request) are dropped by ./outline's `isEnvelope`, the same filter that keeps them out of a resumed pane's outline — and out of a live one's: a background task reporting back (`<task-notification>`) arrives through `UserPromptSubmit` exactly like a keystroke, and was listed as a question until 0.25.1.
- **Two doors, one dialog**: the stage-header `◷` opens *scoped* (everything beside it acts on the project on screen; `syncStageButtons` greys it with them); the top-bar `◷` is whole-machine. Reuses `#wtDlg`'s `.wt-*` skin and the mirror's `.tvmsg` preview.

## The outline of a resumed session

**Each question keeps the agent's closing answer** (`Prompt.answer`, ./outline's `noteAnswer`), because once Claude Code compacts the conversation the scrollback no longer says what a session was about, and the outline's rail fits one line of a question and none of a reply. Claude's `Stop` hook carries it as `last_assistant_message`; Codex's is its completed `agentMessage` item. It is filed under the newest entry, except that a `Stop` with `queuedPrompt` set belongs to the turn *before* the queued prompt, so it goes one entry back. The latest word wins, so a background task's report-back answers inside the question that started it. Like a prompt it is held in memory only. A resumed pane gets answers from the same whole-file read as its questions: `read_transcript_asked` keeps the last assistant message before each question and trims by question rather than by message. The sheet that shows them (./questions, ⤢ in the outline's head) renders each answer through ./markdown with images off and caches the result per answer, since it repaints with `renderAll`.

A resumed pane starts blind: its questions are in the provider's transcript, not in the hooks it is about to receive. So `seedOutline` (./panes, both spawners) does one `readProviderAsked` read at launch and `seedPrompts` (./outline) puts the user turns in front of anything the pane has already recorded — everything the transcript holds predates it. **That read is the questions alone, and from the whole file.** The mirror's reader (`read_transcript`) answers out of the last 512KB, which a day of tool traffic fills many times over: on a real 4.5MB transcript the newest of its four questions sat 3.5MB above that window, so a pane resumed at lunchtime restored none of them and its outline said *one* — the question it had just been asked. A tail is the right read for a mirror, which shows how a conversation ended, and the wrong one for an index of it, so `read_transcript_asked` streams the lot and keeps the user turns (`transcript_msg` is the line parser both share). It runs **once**: a second read would list the lot twice, and no dedupe can tell that from a question genuinely asked twice. `isEnvelope` guards **both** paths, not just this one: Claude Code fires `UserPromptSubmit` for the turns it submits on your behalf — a background task's `<task-notification>`, a `!` line's `<bash-input>`/`<bash-stdout>`, a slash command's echo, the `[Image: source: …]` sidecar a paste files beside a question — so a pane that ran six background tasks listed six of them as questions. The match is on the START of a message alone, and `[Image #1] why is it red?` is a question while `[Image: source: …]` is not.

**A turn another agent submitted is listed, but as theirs.** A subagent's hand-back (`<agent-message from="…">[Subagent hand-back] …`), a `SendMessage` from one, and another session's `<cross-session-message from-name="…">` all arrive through `UserPromptSubmit` too (the transcript adds an *Another Claude session sent a message:* preamble). Unlike an envelope they are conversation the agent answered, so ./outline's `parseRelay` keeps them: it strips the frame and the harness's two-column indent, and sets `Prompt.relay` with who sent it. `outlineItems` numbers only your questions and folds a run of two or more relays into one row (a fan-out's reports land back to back and used to bury the question that started it); History's *what you asked* drops them, and both transcript views draw them with ◇/⇄ instead of your ❯. A relay arriving mid-turn does not set `queuedPrompt`, for the same reason a `<task-notification>` does not.

**A compaction is a marker, not a question.** Claude Code files its summary as a `user` line (`isCompactSummary`, ~7–28k characters), which listed it as question *#n* with the wrapper it addresses to the model: the tools it had used, *resume directly*, the transcript path. `transcript_msg` flags it `compact` and keeps up to 40k of it, against 4000 for a question; the flag, not the text, decides, because about one real summary in six opens with `<system-reminder>` and would otherwise be dropped as an envelope. `seedPrompts` turns it into `Prompt.compact` with `compactSummary`'s text (the wrapper off, each `1. Section:` a heading), `outlineItems` gives it no number, and `noteAnswer` passes over it: what the agent says after an auto-compaction answers the question it was on, by the same latest-word rule. The Questions sheet and the shelved stage draw a band with the summary folded under it; the outline draws a rule; History's *what you asked* drops it. Only a transcript read produces one: a live compaction fires `SessionStart` with no summary in it.

**The Questions sheet's search narrows both halves and marks the thread without touching it.** Every term has to appear somewhere in the entry: the question, its answer, a compaction's summary, or the name of whoever relayed it. A quoted run counts as one term. Terms are matched against the raw text read the way it renders (./outline's `plain` drops backticks, `*` and heading marks), so a phrase that `**` or a code span splits in the markdown still matches. When the one-line label of a matching row does not show a term, `hitSnippet` puts the stretch of question or answer around it under the row. The hits in the thread are a CSS custom highlight (`CSS.highlights`) rather than `<mark>` elements: the thread is an `innerHTML`-guarded surface, so a mark would be a node the guard never wrote. The ranges die with each repaint, so every paint marks them again. A paste or summary that holds a hit unfolds when the query changes, and only then, so a fold you close afterwards stays closed. ↵/↓ and ⇧↵/↑ step through the matches. Esc clears the search first and closes the sheet on a second press. The query also survives *Find in terminal* and coming back to the same session.

- **A Claude pane on the fullscreen renderer has no scrollback at all, and that is the whole story.** Claude Code ships two renderers behind the `tui` setting: `"fullscreen"` takes the **alternate screen** — `\x1b[?1049h\x1b[2J\x1b[H` in its first hundred bytes, then `?1000h/?1002h/?1003h/?1006h` to grab the mouse, and no `?1049l` until it exits (probed against the real CLI, not read off a doc) — and keeps a virtualised scrollback of its own; `"default"` is the classic main-screen renderer, which prints into the terminal's history like anything else, and `CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1` forces it for one launch. xterm's alternate buffer holds exactly one screen: `baseY` is always 0, `viewportY` never moves, `scrollToLine` is a no-op and `registerMarker` returns a row the next frame paints over. That is why the first cut of this feature jumped to the prompt bar, and why the second — which matched the text — lit up whatever line happened to be showing: the questions were never in the buffer to begin with. The debug line said so at every click (`view 0 → 0`), which is the argument for logging the viewport either side of a jump.
- **One path per buffer kind, and neither renderer is required.** `scrollToPrompt` branches on `buffer.active.type`. A normal buffer — the classic renderer, a shell, a task, any agent that prints — is the scrollback path below: find the line, `scrollToLine`, mark it. The alternate screen is the hunt: the conversation is the TUI's, so the jump is asked of it **with its own keys** — `PageUp`/`PageDown` to page, `Ctrl+Home`/`Ctrl+End` for the two ends, straight from its key table (context `Scroll`) and each probed against the real CLI — with the text search re-run on every redrawn screen. Keys rather than the wheel, which was the first driver: in this TUI a notch is `scroll:lineUp`, **one line**, so a wheel hunt had to measure what a notch was worth and still crawled, while a page is deterministic and never longer than a screen, so a hit cannot be stepped over. Four rules make the hunt safe and finite. **The nearer end first**, unless the question is on screen already, and *which* end is `huntFromTop`'s (./outline): the list is only what this pane recorded, so it places a question in the conversation only when it starts where the conversation does — a fresh pane always, a resumed one once the seed has restored what came before — and anything else is hunted from the live end. Where it does place one, the **clock** picks the end rather than the list position, since rows pile up with time and not with questions. Reading it off the list alone is what shipped: a resumed pane listing a single live question read as *the first of one*, so every click paged down from the top of a fourteen-hour conversation and gave up six seconds later on a question that was 66 pages up from the live end. A question already showing moves nothing, since jumping to an end would undo the reading you are in. **A page that changes nothing is the far end** (`screenShift` reads 0), which ends a hunt in a young session after one page — and it reads a move in **either** direction, since a page forward moves content *up* and a one-way read let the rows that never move (separators, composer, footer: four to six, against a threshold of four) outvote it, so every hunt from the top ended after one PageDown unless the question was already on the first screen (that shipped, 0.25.0). But *a write is not a redraw*: the footer repaints on its own clock, so "no change" is believed only after the full `FRAME_MS`, or the hunt ends on step one (that shipped, for an afternoon). Nor is *half* a redraw one, so the settle restarts on every chunk and a still screen is re-read after a longer `CONFIRM_MS` before it counts as the end — the first page after an end-jump took 273ms to arrive against the real CLI, and a hunt that reads one slow page as the far end never leaves page one. **A time budget as well as a page count**, so a long conversation gets as far as it can rather than hanging on a click: pages redraw in 30-270ms against the real CLI, so the 15s budget is the bound that matters and `HUNT_PAGES` is only a stop. It is that long because 66 pages was a question nine minutes old, and a click that fails is worse than one that takes a moment and says so — the toast lands at 0.7s, and the next click on any row calls the hunt off. And a hunt that found nothing **returns to the live end**, because failing to find your question must not also lose your place — and it says which of the two failures it was, since a hunt that reached the far end has read the whole conversation and can say the question is not in it, while one the budget stopped can only say it is further back than a click reaches. One hunt at a time (two would page each other), and a slow one says so after ~0.7s rather than looking dead. The log line names the pane, the direction, the page count and why the hunt stopped — never the text.
- **A paging key is not typing.** This is the only place Episko writes to a live session outside the two documented Enter presses, and it stays outside that rule on purpose: `PageUp` and `Ctrl+End` can put nothing in the composer and confirm nothing, and they are exactly what the user's own keyboard would have sent. Nothing is ever typed to find a question. (Codex's TUI is on the alternate screen too and takes the same path; whether it pages on the same keys is untested, and a TUI that ignores them simply reports *not found*.)
- **The submit marker is a hint, and the text is the address.** `UserPromptSubmit` fires the moment you press Enter, *before* the REPL has committed the message: Claude Code's frame is redrawn from its top, so the message lands several rows **above** the cursor row the hook can mark, and the marked row is still inside the input box until enough output has pushed it out. Jumping to it therefore scrolled to the prompt bar — for the newest question, to nothing at all, since the viewport was already there. So every row is now resolved by **matching what you typed** against the scrollback, on the click that needs it: ./outline turns the question's first line into a key (`promptKeys`; `normLine` strips the REPL's own `>` off both sides, so a quoted or bulleted question still matches, a key under 12 characters must *lead* its row rather than merely appear in it, and the 60-character key is retried at 24 because Ink wraps the message at the pane's width, not ours — the first rendered row may hold less of it than the key), and ./terminal joins each wrap-run, walks up to the hint's line and takes the **nearest hit at or above** it — the message is above the cursor row, while a reply quoting you back is below, and two identical questions resolve to their own occurrences because each has its own hint. The hit is anchored with a marker of its own and `found` stops the scan repeating; a miss stamps `lost` and falls back to the hint, which is still roughly right. A pane's whole buffer is one scan, run at most once per question.
- **A restored row is not greyed, and it is not pretending.** It has no marker at all because Episko never watched it arrive — but `--resume` replays the conversation into the pane, so the same search finds it, top-down (its replay is above everything the pane has done since). Only a miss greys the row, and its tooltip then says *before this pane* rather than *scrolled out*. The `↩` mark is on it either way, because "this came from the transcript" stays true after a hit.
- **A jump the viewport cannot make is still a jump.** `scrollToLine` clamps at `ybase`, so a question whose turn produced less than a screenful of output — always the newest one, and every one of them in a young session — is already on screen and the scroll moves nothing at all. That reads as a dead click and is how the feature first shipped broken (measured: markers at 5/23/41 against a `ybase` of 26, so only the first two moved). So `flashLine` selects the line either way — the whole wrap-run of it, since a question that took three rows is three rows of answer — and **the mark, not the scroll, is the answer** to *where did I ask this*. It is a selection rather than a decoration because `registerDecoration` is xterm's proposed API and throws without `allowProposedApi` — which would have taken the scroll down with it; the marking is wrapped in a `try` for the same reason. `dlog` records the line and the viewport either side of every jump, which is what answers the question next time.
- **A time only when the transcript said one.** `TranscriptMsg.at` passes Claude's ISO timestamp straight through (`Date.parse` is the reader); `Prompt.at` is 0 when nothing said, and the row then shows no clock rather than inventing one. Codex records none today, so its restored rows are the honest blank.

## Reviving a session the API killed (`revive.ts`, `tickRevive` in `actions.ts`)

Ships **off** (`cc-revive`, Settings › On its own). Switched on, it types a carry-on into a
session whose turn ended in `StopFailure` — the overnight case, where the cost of a
thirty-second outage is eight hours of a session sitting at its prompt. `revive.ts` is
pure and holds every rule; `tickRevive` is a 10s poll that applies what it returns and
decides nothing.

- **A poll, not a timeout scheduled to `reviveDeadline`.** The two things worth waking
  for are a rung falling due and the network coming back, and only one is an event. A Wi-Fi
  interface reassociating at 04:12 fires nothing, so a deadline-driven design would sit on
  an overdue attempt with no reason to re-examine it. The 10s is only the granularity of
  "how soon after the internet returns"; the ladder's own waits are minutes wide.
- **`attention` is checked before anything that can return `send`.** A blocking permission
  sits at a prompt indistinguishable from an idle one, so a continue typed into it
  *answers* it. This is the one failure mode here that is destructive rather than useless.
- **`apiErr`, not `phase === "error"`.** A failed tool call reddens the same glyph; only
  `StopFailure` writes `apiErr`, and only that means the API killed the turn.
- **The terminal list is a denylist and the unknown bucket defaults ON.** Retrying a kind
  we should not costs a few no-op turns bounded by `attempts`; *not* retrying a kind
  Anthropic added after this build costs the night, silently, on the failure nobody
  anticipated. `TERMINAL_KINDS` (auth, billing, org, invalid request, model, and
  `max_output_tokens`) is the part no preference can switch back on.
- **A used-up quota is terminal too, though it arrives as `rate_limit`.** A monthly spend
  cap or a model's usage limit is a 429 to the API, so Claude Code files it under the same
  enum as a passing one; only `error_details` tells them apart (`quotaText` in ./accounts: a
  reset time, a usage or spend limit). Its reset is hours out, past any sane ladder, and
  Claude Code schedules its own continue for it ("set to continue automatically at 4am"),
  so every continue typed before then was one more refusal on the screen.
- **`ReviveState.attempts` survives the turns a continue starts.** It is cleared in exactly
  one place — `endTurn`'s success branch in `phase.ts` — and deliberately *not* in
  `newTurn`, which is where it looks like it belongs. Clear it there and a down API (each
  new turn failing in milliseconds) restarts the streak at rung one every time, flattening
  the ladder into a fixed `baseMs` hammer.
- **A fresh `apiErr.at` re-times the ladder from when the failure happened**, not from
  when the poll noticed, and `send` moves `dueAt` to the next rung as part of sending — so
  a write that goes nowhere and provokes no new `StopFailure` cannot be re-sent every tick
  until the budget is gone.
- **No fan-out guard, which is a reversal rather than an omission.** Agents killed
  alongside their parent never send `SubagentStop`, so `subagents` stays high with nothing
  behind it; standing down for it would sleep through `FANOUT_DEAD_MS` (an hour) in exactly
  the scenario this exists for. (`bgWaiting` could not express it anyway — it requires
  `done`/`idle`, so on a session already narrowed to `error` it is false by construction.)
- **Being offline does not consume an attempt.** `dueAt` stays in the past, so the next
  tick after the interface returns sends immediately. For the failure this was written for,
  every attempt would otherwise be spent while there was no network to spend it on.
- **`jitterPct` is not a nicety.** Six sessions killed by one 529 back off identically and
  return in the same second, at which point they are the overload.
- **One noise, at the give-up.** `soundSnap.reviving` silences the `error` chime for a
  failure the watchdog already has a schedule for; the first failure still rings (no
  schedule exists yet) and `tickRevive` plays `error` by hand when it stops trying. Six
  buzzes for one outage is how somebody ends up switching all the sounds off.
- **Backstop below all of it**: `spawn_claude` sets `CLAUDE_CODE_MAX_RETRIES=12` unless the
  user's environment already sets it. Claude Code's own classifier already covers 429/5xx
  and the connection errors, so a wider leash means fewer turns ever reach this module.
