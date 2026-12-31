# Releasing Episko

Cutting a release is one command. Everything else on this page is the part no
automated gate can do.

**Why this is a file and not a README section.** README is for people deciding
whether to *use* Episko; this is a procedure for the one person shipping it, and it
is long enough that folding it in would bury the install instructions. It also has a
different lifetime — it changes when the OS edge changes, not when the app does.

`.claude/skills/release/SKILL.md` drives the mechanical half of this page for an agent
and stops at the three answers only you have: the version, the click-through, and the
tag push. It deliberately does not copy the checklist below — this page is the
authority, and the skill is wrong the moment it disagrees.

---

## What CI already guarantees, so you needn't re-check it

Every push and PR to `dev`/`main` runs, on **both macOS and Windows** (`ci.yml`):

- `pnpm build` — `tsc --noEmit` (strict) plus the vite build
- `pnpm test` — the vitest suites over the logic modules, ~1,535 `it(` blocks
- `cargo check --locked` and `cargo test --locked` — ~270 `#[test]` functions, of which
  each leg runs the half that compiles for it (the platform tests are `cfg`-gated, so
  the two counts differ and neither equals the total)
- `cargo clippy --all-targets --locked -- -D warnings`
- the same `cargo test` and `cargo clippy` pair inside `episko-proto` and `episko-server`,
  which are crates of their own rather than workspace members, so a run from `src-tauri`
  never reaches them (the app only pulls `episko-proto` in as a path dependency)

Both legs matter and neither is redundant: the platform code is `cfg`-gated, so each
OS compiles and lints only its own half.

**Two limits on that list, and both are yours.** A section whose whole value is being
trusted has to say where it stops:

- `cargo test` must print `bg log round-trip: matched N log(s) Claude Code wrote` with
  N ≥ 1. It is in the default suite, but libtest swallows a passing test's output, so
  read it deliberately:

  ```sh
  cd src-tauri && cargo test --locked -- --show-output read_bg_log_finds_a_log
  ```

  If it printed `skipping:` instead, the one test that can catch Claude Code moving its
  background-shell logs did not run — it needs a machine that has *used* Claude Code,
  and a CI runner never has. Run it on one that has before tagging.
- The `upstream-contract` workflow ran green within the last month (Actions →
  upstream-contract). It warns rather than failing when the install endpoint moves, so
  it can also die quietly; the release is the cadence at which a human looks.

**What CI cannot see** is everything below — the PTY, the tray, real windows, the
permission round trip, and whether Claude Code's own interfaces still match ours.

---

## Before tagging

### 1. The CLI contract tests — run them, they are not in CI

```sh
cd src-tauri
cargo test --locked -- --ignored --nocapture
```

Seven checks against Claude Code's real state, in one pass:

- `claude_cli_still_honours_our_instrumentation` runs one real `claude -p` against a
  throwaway session in a temp dir and asserts our hooks reach our server, that routing
  still uses our launch id, and that the transcript still carries the fields the cost
  ledger reads. **It needs `claude` on PATH and an authenticated account, and it spends
  tokens** — which is exactly why it is `#[ignore]`d and lives here rather than in the
  PR gate.
- `claude_cli_reaches_our_mcp_tools` runs one short `claude -p` on Haiku with our
  `--mcp-config` and asserts the model's tool call arrives as this pane and that our answer
  reaches its reply. The token header, the Streamable HTTP handshake and the
  `mcp__episko__*` names are all Claude Code's to change, and a break there is silent:
  the tools simply never appear. **It spends tokens** (a few) and needs auth.
- `claude_cli_still_accepts_every_permission_mode_we_offer` runs `claude
  --permission-mode <m> --version` for each mode Settings offers. Claude Code validates
  the flag against its own choice list, so a mode renamed or dropped upstream turns
  every launch in that mode into a pane that dies before it starts. This one costs **no
  tokens and needs no auth** — it is `#[ignore]`d only because CI has no `claude`.
- `claude_layout_still_names_its_temp_dir_the_way_we_probe_for_it` starts one real
  session, waits for the temp root that session creates, and asserts the directory that
  appeared is one `bg_log_roots` would have probed. That root is what every background
  shell's log hangs off, and it is Anthropic's to rename — it already moved once, and
  the header's server pill went dark for the life of the feature with every gate green.
  This one also costs **no tokens and no auth**: it points the CLI at a dead loopback
  port with a bogus key, so the request never leaves the machine, and it kills the
  process the moment the directory exists (~1s). Run it on **both** OSes if you have
  them. The macOS row has a developer's laptop for a witness; the Windows row has
  nothing but the weekly `upstream-contract` job, and a release is the one moment
  somebody is actually looking at it.

- `the_real_cli_answers_a_usage_probe` sends one `get_usage` control request and asserts
  the account's plan windows come back in the shape the per-model meters read. The control
  protocol is documented upstream as experimental, and the windows it carries are the only
  source for a premium model's weekly limit, so a rename there takes those meters dark
  while every other gate stays green. **No tokens** (there is no model turn) but it does
  need an authenticated `claude`: an API-key or unauthenticated session answers
  `rate_limits_available: false` and the assertion fails for the right reason.
- `brief_fork_leaves_no_transcript` seeds one short Haiku session, then asks it for a
  handoff brief exactly the way the send sheet does: `--resume --fork-session
  --no-session-persistence` with no tools, no hooks, no MCP servers and a `--json-schema`.
  It asserts the CLI still accepts that combination, that the brief comes back in the
  structure the sheet reads, and that the fork wrote **no transcript of its own** into the
  project's folder. The app deletes a leaked fork after the fact, so a regression here is
  otherwise silent: a second, unlisted copy of a conversation on the sender's disk.
  **It spends tokens** (two short Haiku turns) and needs auth.
- `claude_cli_answers_a_hardened_ask_from_stdin` asks one Haiku question the way Episko's new
  jobs do: the prompt on stdin, longer than `cmd.exe`'s 8,191 characters, with no tools, no
  hooks, no MCP servers, no transcript and a `--json-schema`. It asserts the CLI still reads a
  prompt from stdin with that flag set, fills the schema and streams it on the way
  (docs/headless.md). **It spends
  tokens** (one short Haiku turn) and needs auth.
- `codex_cli_answers_an_ephemeral_ask` asks the installed `codex` one question through its
  `app-server` on stdio: an ephemeral, read-only thread with no tools and an `outputSchema` it must
  fill. 0.92.0 answers it. On a Codex missing a method it needs, it fails with the app's own
  message, `Codex <version> is too old for this; update it`. **It spends tokens** and needs Codex
  signed in.
- `codex_cli_forks_asks_and_archives` forks one of your Codex threads, asks it a question and
  archives the fork. Set `EPISKO_CODEX_THREAD` to a thread id (Codex's History in Episko shows
  them) and `EPISKO_CODEX_CWD` to its folder; afterwards Codex's History has no new thread.
  **It spends tokens.**
- `codex_cli_reaches_our_mcp_tools` is Codex's twin of `claude_cli_reaches_our_mcp_tools`:
  `codex exec` with the same `-c mcp_servers.episko.*` overrides and `EPISKO_MCP_TOKEN` a Codex
  pane's App Server gets, asked to call `list_runnables`. It asserts the call reached Episko as
  that pane. Needs a current Codex signed in. **It spends tokens.**

A failure here is the highest-signal failure in this document: it means a Claude Code
release changed something under us, and the app would otherwise have gone quiet
rather than gone red.

The same `--ignored` pass also runs `two_devices_meet_through_a_real_server`, which is
ours rather than Anthropic's: two clients pair through a real `episko-server`, one pushes
a preference and the other must hear it. It fails on `EPISKO_E2E_URL` alone unless a
server is up, so stand one up first (`docs/sync.md` › *Running the server*): build the crate, run it
with `EPISKO_DB` pointing at a throwaway file and `EPISKO_BIND` on a spare port, mint two
invites, and pass them as `EPISKO_E2E_CODES`. No tokens and no auth; ~5s.

`two_users_hand_off_through_a_real_server` runs in that pass too, and needs a server started
with `EPISKO_HANDOFF=1` and, in `EPISKO_E2E_HANDOFF_CODES`, two invites minted for two
**different** people (it refuses two codes of one person). One offers a blob of just over one
part, the other claims, fetches, completes and must end with the same bytes, both seeing
`done`. A server without the flag fails it on purpose: this is the only end-to-end check that
the app and server agree on the handoff channel. No tokens; a few seconds. Invites are single-use, so mint fresh
ones for every run.

`live_glab_reads_a_public_gitlab_project` is GitLab's half of Maintenance: it reads
`gitlab-org/cli` through the real `glab` exactly as a scan does, and asserts that the REST
shapes `gitlab-ci` parses (the project's default branch, its pipeline list) and the GraphQL
answer `gitlab-work` parses still come back, with the `-f` variables passed through. A
GitLab or glab release can change any of those, and every one fails silently into a muted
cell. **It needs `glab` on PATH and network access to gitlab.com, and no sign-in**: the
project is public and a signed-out glab costs only the review count. Without glab, add
`--skip live_glab_` to the pass rather than reading its failure as a regression.

It does **not** cover the statusLine half (`-p` is non-interactive), the
`~/.claude/sessions` registry, or `PermissionRequest`. Those are the click-through
below.

### 2. Version bump

`package.json` and `src-tauri/tauri.conf.json` must agree, and the tag must match
both. The footer shows the running version; a mismatch there is the first thing a
user reports.

A tour chapter carrying a `since` (./tour) names the version it belongs to, and *What's
new* offers it on that string alone. If the release is cut as anything else, the chapter
is never offered and nothing says so — check the `since` against the version being bumped.

### 3. Refresh the Public Suffix List

`src-tauri/data/public_suffix_list.dat` is vendored verbatim and goes stale on its own: a
platform suffix newer than the copy is sent to its TLD's registry by `rdap-domain` and drawn
as a gap. Download it again from `https://publicsuffix.org/list/public_suffix_list.dat`
(nowhere else), keep its MPL-2.0 header and `VERSION` line, and run `cargo test maint_rdap`:
`the_list_is_upstreams_and_parses_whole` fails on a truncated download. If
`the_supplement_never_shadows_iana` fails after re-recording `rdap-dns.json`, IANA now lists
that TLD: drop it from `UNLISTED`.

---

## The click-through

Do this on a **build**, not `pnpm tauri dev` — the packaged app has the stripped PATH
and the real bundle identity, which is where the OS edge actually bites.

**Never run a dev build from inside an Episko pane.** It becomes a descendant of the
installed app, so `ProcTable::is_descendant_of` filters its sessions out of the
external list; worse, the two share one `localStorage` and one `episko-debug.json`,
so nothing you observe can be attributed to either. Quit the installed app and use a
real terminal.

Tick these in order — each depends on the one above.

### Launch and telemetry

- [ ] **A session starts.** Add a project, `＋ Session`, accept Claude's
      workspace-trust prompt, ask it something. The terminal renders and accepts input.
- [ ] **Telemetry arrives.** The 🐞 console shows `telemetry: rx N · routed N ·
      dropped 0`, with `rx` climbing. `dropped` in warn colour is routing drift and is
      a release blocker. A fresh instance reads `rx 0` until a session is launched
      *inside it*.
- [ ] **The statusLine half arrives**, which the hook counter does not tell you —
      hooks log a line each, statusLine deliberately does not, and `rx`/`routed` climb
      happily on hooks alone. The evidence is the inspector's **model / context %**,
      the footer's **cost / duration** and **5h / 7d rate-limit windows**
      being populated rather than `–`. All of them ride this one path, so they fail
      together and silently; a healthy-looking pane is not evidence.
      **Costs nothing to check:** launch a session and read the inspector *without
      prompting it*. An unprompted session makes no API call, and the statusLine still
      fires on start and every 3s. **Do it on both OSes** — the two run in different
      shells, and Windows shipped this broken once (`shell` is a hook field the
      statusLine has no counterpart for, so Git Bash got a PowerShell command). CI now
      executes the generated command in every shell Claude might pick; what only you
      can see is whether Claude still hands it to one of them.
- [ ] **Phases track reality.** The sidebar glyph moves idle → thinking → working →
      your-turn as the agent works, and the pane doesn't show the ended `·` while the
      process is still alive.

### Keyboard, and the sidebar repaint guard

Both of these are code with no automated cover that moved recently — the key handlers
were re-applied into `terminal.ts` during the dev merge, and the repaint guard is new.
A regression in either is silent.

- [ ] **A double `^C` interrupts, it does not end the session.** In an embedded claude
      pane, press Ctrl+C twice quickly: the turn cancels, a toast explains, and the
      pane stays live. Then press it again after ~3s — it must interrupt normally.
      In a **shell** pane the same keystroke must still kill the process outright.
- [ ] **Windows only: Ctrl+V pastes an image** into a claude pane (copy a screenshot
      first). Plain text paste must still work in the same pane.
- [ ] **Ctrl+Shift+C / Ctrl+Shift+V copy and paste** in a **shell** pane and in a
      **task** pane. Select output with the mouse, Ctrl+Shift+C (a "Copied" toast, and
      it must land in another app's clipboard), then Ctrl+Shift+V into a prompt and see
      the text arrive intact. Neither chord may raise an OS clipboard-permission
      prompt — one means the WebView served it rather than the plugin. Plain Ctrl+C in
      those panes must still interrupt, and on macOS ⌘C/⌘V must still work.
- [ ] **The sidebar still repaints when it should.** `renderSidebar` now skips the
      `innerHTML` write when the markup is byte-identical, so watch that a phase
      change, an arriving permission, a new session, and closing one *all* still move
      the sidebar — and that a drag-reorder leaves it correct.

### The three surfaces with no automated cover at all

All CSS/markup or native chrome, so `tsc` and the suites say nothing about any of them.

- [ ] **The tray menu's status dots are in colour, and grouped.** Open the menu-bar
      icon with two projects running. Each project is a greyed heading with its
      sessions under it, and every session carries a *coloured* dot — amber working,
      green ✓, pink ◆, red ✕ — not a grey character. A grey dot means the icon reached
      AppKit as a template image; a missing dot means the rasteriser handed over a
      buffer of the wrong length, which the unit tests cover but the wiring does not.
      Click a heading: nothing must happen (it is `enabled(false)`; a clickable one
      would fall through the handler's `sid` catch-all and emit a `tray-select` for an
      id that is not a session). Click a session row: it takes the stage.
      **Windows too** — muda blits these into a hard-coded 16×16 bitmap there, so this
      is the only check that the shapes survive the halving.
- [ ] **The inspector's I/O block is app-wide.** Run two agents, give one of them
      something that churns the disk, and read the block on the *other* one: it must
      show the same figures, headed `all sessions · N running`. The rate is the sum,
      so it must exceed what either agent alone is doing. Then close a pane — the
      **total must not fall** (`io_retired` is what keeps it monotonic), while the
      running count drops. With nothing running the rates read `—`, not `0 B/s`.
- [ ] **Settings toggles sit beside their label, not under it.** Settings ⌘, →
      **Tasks**: "Let trusted projects introspect themselves" and "Raise attention
      when a run fails" must each be a row — text left, switch right — not a centred
      stack. This is a cascade order that has broken once (`.set-inline` has to stay
      after `.set-group`), and it fails silently and only visually.

### Sound alerts

Unit tests cover every decision (`test/sound.test.ts`); what they cannot cover is
whether anything comes out of the speakers, and **every failure mode here is silent** —
a broken alert is indistinguishable from a switched-off one.

- [ ] **The pane auditions itself.** Settings ⌘, → **Sounds**: click each row's ▶.
      Ten rows must each make a *distinguishable* noise, and the volume steppers must
      change how loud the next one is. Then click a row's sound name — the strip of ten
      tones opens under it, and picking one plays it and closes nothing else.
- [ ] **The first sound of a cold start is audible.** The real trap: autoplay policy
      leaves the context suspended until a gesture, so **quit, reopen, and without
      clicking anything in the window** let a session reach a permission (or ⌘, and
      click ▶ as the very first click). If the first one is silent and the second is
      not, the unlock listener in `chime.ts` is broken.
- [ ] **A permission chimes from the background.** Set *Play* → **Only when Episko is
      in the background**, put another window in front, and have a session ask for
      approval. It must ring there and **not** ring when you are looking at Episko.
- [ ] **A burst is one sound.** Start three or four agents and give them all the same
      prompt so they finish together. That must be one chime, not four. Then check the
      exception: a permission arriving right after another session's "your turn" must
      **still** ring — the urgent one is never the one swallowed.
- [ ] **A failed tool call is silent by default**, and a turn the API kills is not.
      Run something that fails a Bash call mid-turn: no noise (that is `toolFail`, off
      by default). Switch it on and it should sound — this is the split the phase
      machine already draws for the label.

### The blocking path

- [ ] **A permission is answerable.** Ask a session to run something needing
      approval. The pane must raise `permission: <tool>` with a command preview and a
      risk chip, and **allow / deny / hand-to-terminal must each unblock Claude**. This
      is a *blocking* hook — if the UI doesn't answer, Claude hangs, so a failure here
      is a hard blocker.
- [ ] **Answering in the CLI instead** also clears the badge on the next lifecycle event.
- [ ] **A non-default permission mode reaches the session.** Settings › Launching →
      **Plan**, then `＋ Session`: the new-session dialog shows the Plan chip and the
      pane comes up in plan mode (Claude's own indicator says so, and it refuses to
      edit). Set it back to **Manual** afterwards — every launch, including a restore,
      reads this preference. Worth one pass in an *external* engine too, since that is
      the only path where the flag goes through a generated shell script.

### Running servers

The whole feature reads a payload field and a file layout that are **not ours** —
`tool_response.backgroundTaskId`, and the log Claude Code writes beside the transcript.
The *directory* half now has two automated witnesses (the round-trip test above and the
weekly `upstream-contract` job), but nothing headless can see the payload field, the
sentinel vocabulary or the live slug join: each of those needs a real model turn. So
this is still the one section here that is checking somebody else's contract.

- [ ] **A dev server appears.** In a session, prompt: *"start the dev server in the
      background"* (any project with one). Within a few seconds the header grows a
      `◉ 1` pill, left of the reactor, and it turns **green** once the server prints its
      URL. Grey-and-never-green means the shell was seen but its log was not. Open the
      row and use ⌂/⧉ — the probe reports every path it tried. If it says **no log
      found**, the layout moved and `upstream-contract` should already have opened an
      issue; check that job's last run before shipping.
- [ ] **The URL opens.** Click the pill, click the URL chip — your browser opens the
      running site. The row names the project and the command with the `cd …&&` prefix
      stripped.
- [ ] **A job an agent did not choose to background stays out of the count.** Ask for
      something slow and foreground — a `pytest` run, a `gh run watch` poll. Claude Code
      auto-backgrounds anything past its 120s timeout, so a row appears; it must appear
      under **Background jobs**, and the `◉` count must not move. Only something with an
      address is a server.
- [ ] **The peek is live.** Click the row to expand it, then hit the site in the
      browser. New lines appear in the log peek within ~4s (a request log, an HMR line).
- [ ] **`◨` jumps** to the session that started it, and closes the popover.
- [ ] **Stop asks rather than kills.** Click `✕` on a live row: the session takes the
      stage with `Stop the background task <id>…` **prefilled and not sent**. Press
      Enter; the agent runs `TaskStop` and the pill drops. It must never kill the
      process directly — the point is that the agent knows its server is gone.
- [ ] **A crash stays on screen.** Start a dev server on a port that is already taken
      (start two). The second exits within seconds: its row must **stay**, dimmed, with
      `exited 1` where the URL was, and the pill must go **red** rather than dropping
      the count. `✕` on that row dismisses it and asks nobody.
- [ ] **A shell whose log never arrives leaves by itself.** The slowest check here. Have
      an agent background something that announces no address — a `sleep 900` will do —
      then delete its `.output` file out from under it (⧉ on the row gives you the
      path). The row goes on saying `no log file yet` for ten minutes from the moment
      the file went, and then **leaves the list**, dropping the count by one. It does
      not go red and it does not linger dimmed: nothing failed, so the record carries no
      exit code and `failedServers` never sees it. The two failures to watch for are a
      row that vanishes within seconds of the delete (retirement measuring the record's
      AGE rather than how long its log has been missing — it is an hour old by then) and
      one still sitting there at twenty minutes. And if the peek says **no log found**
      rather than `no log file yet`, stop: that is an outage in our own probe, it must
      never retire anything, and the row is right to stay.
- [ ] **⌂ opens the log, ⧉ copies its path.** Both on the row itself, both working on a
      row that never found a log — there they act on the first path the probe tried,
      which is the whole point of showing them. A path that no longer resolves must
      raise a toast saying so rather than doing nothing at all.
- [ ] **`/clear` does not lose a running server.** With a server up, `/clear` the
      session. Claude mints a new session directory; the row must keep its URL and its
      peek, because the log path was captured at start. A row that goes grey here is
      the transcript path being re-derived — the one trap this feature has.
- [ ] **The poll is not re-reading the world.** With a server up and idle, the 🐞
      console's paint counter must stay flat. Every four seconds Episko asks for the
      log's length; an unchanged log must cost no paint.

The other half comes from Episko's own runnables, and shares none of the plumbing above
— no hook, no log file, no poll. Its evidence is the pane's own output as it streams.

- [ ] **A task you ran shows up too.** `▶ Run` a dev-server task (`just dev`, a VS Code
      task, an npm script). Once it prints its URL the row appears, marked `▶`, and the
      pill counts it. A task that is *not* a server — `tsc --watch`, a test run — must
      **not** appear at all: its pane already says everything there is to say.
- [ ] **Its URL survives a busy log.** Leave the task running and edit a file until the
      pane has scrolled well past 40 lines of HMR output. The URL must still be there.
      Losing it is the tail being rescanned instead of latched — the trap this half has.
- [ ] **Its Stop really stops.** `✕` on a `▶` row kills the task and closes its pane,
      exactly as the pane's own `✕` does — no prefilled message, no agent involved.
- [ ] **A restart follows the port.** Change the dev server's port in its config and let
      it restart itself; the row must follow to the new URL rather than keep the old one.

The third source asks the kernel rather than reading anything, and it is the one that
needs checking on **both** OSes: `session_ports` leans on `listeners`, whose Windows,
macOS and Linux halves are three separate implementations of the same question.

- [ ] **A server nobody announced still shows.** Open a plain terminal pane (⌘T) and run
      a dev server in it by hand. Within ~4s a row appears marked `◎`, named after the
      process (`node`, `python`), with a `localhost:<port>` button that opens. This is
      the only way that server has ever been visible, and it is the check that proves
      the ancestry walk reaches — the process sits many hops below the pane.
- [ ] **One server is one row.** Run something that opens several sockets (`wrangler
      dev` is the reference case: it holds five, four of them a debugger and
      kernel-assigned control channels). Exactly one row must appear, on the port you
      would actually open. Extra rows in the 49152+ range mean `usefulPort` is not being
      applied before the join.
- [ ] **A pane that went quiet gets its address filled in.** Have an agent background a
      server whose banner Episko cannot parse. The row should start at `starting…` and,
      on the next poll, gain `localhost:<port>` from the scan rather than staying blank.
- [ ] **A second server in the same pane does NOT get guessed at.** With two servers
      under one pane and neither announced, both must appear as their own `◎` rows —
      nothing should adopt an address it cannot be sure of.
- [ ] **✕ on a `◎` row kills it, behind a confirm.** The server started by hand above:
      ✕ asks first, then the process and everything it started die and a toast says the
      port came free; the row leaves without the pill going red (`markKilled`). Then close
      the pane of a *second* such server: its row must stay, marked *orphaned*, and ✕
      there must work too. An agent's server whose session is still live must still be
      **asked** (the prefilled `TaskStop` above), never killed.
- [ ] **It costs nothing when idle.** With no panes open the scan must not run at all
      (the roster is checked first). With panes open and no servers, the pill stays
      hidden and the paint counter stays flat.

### Inspector cards and the shows menus

- [ ] **The title folds.** On an agent pane, click each of Processes, Your questions, Plan and
      Context: it shrinks to its header and ▸ stays. Processes' total keeps ticking while folded,
      Plan keeps `2 / 5` and its bar, Context reads `N files · M calls` with no Files|Tools pair.
      At rest an open card looks as before: no chevron until you hover or ⇥ to the title.
- [ ] **Keyboard.** ⇥ to a title, Space folds, Enter unfolds, and focus stays on the title across
      the repaint. Alt/⌥-click one title folds every card; again unfolds them.
- [ ] **One menu.** Right-click a card, the panel's empty space and the *Session* label: the same
      *Inspector shows* menu, at the pointer. On Allow/Deny or the Drift card you get the native
      menu instead. Select text in a card first and Copy leads. Shift+F10 (and the Menu key on
      Windows) opens it under the focused title, with that card's row highlighted.
- [ ] **Hiding never asks.** Untick Processes: it goes, a toast offers Undo and names the way
      back; Undo brings it. Hide it again, then bring it back from Settings › Inspector and from
      ⌘K *Inspector: show Processes*. Hide every card: Status stays, and right-click still opens the menu.
- [ ] **Old switch carried over.** On a profile with *List your questions* off and no
      `cc-insp-cards`, Your questions starts hidden and its Settings rows are dimmed.
- [ ] **Plan window.** A plan of 8 with the third in progress shows `✓ 2 done`, the live step and
      three more, then `+2 more`; that button shows all, then *Show fewer*.
- [ ] **Status bar menu.** Right-click the status bar: one checkbox per segment and *Status bar
      settings…*. Untick one: toast with Undo. A fresh profile (no `cc-tour`, no `cc-foot`) starts
      with only usage limits and today's spend; an existing profile's bar is unchanged.
- [ ] **Tour.** With Context folded and Branch hidden, replay *Read what your agent did*: both
      show for the chapter and are folded/hidden again after it.
- [ ] **Shell, task and terminal-only panes** look as before: no fold, no shows menu.

### The ⋯ menus

- [ ] **An update keeps every button.** Install over 0.43.0: Sign off's tray and History in the top bar,
      the path, History, Terminal, Run (with names) and Shelve in an agent's header, sort, new group and
      ＋ beside Projects, and the context % on every row are all still there.
- [ ] **A fresh profile is tidy.** None of those stand, ▶ is an icon, and each verb is in its bar's ⋯.
- [ ] **Choosing.** Right-click the top bar, a session's header and *Projects*, and Shift+F10 with a
      button there focused: a ticked list. Untick one: it goes, the toast offers Undo and it is still in
      ⋯. *Settings › Header buttons* shows the same. A dashboard's header keeps the native menu.
- [ ] **The buttons work.** Each does what its ⋯ row does. A second press on the tray or on *New group*
      closes its popover. Sort takes the next order and its icon follows. Clicking the path copies it.
- [ ] **Top bar.** Beside Settings, ⋯ opens *History, all projects*, *Shelve all sessions…*,
      *Maintenance* and *Keyboard shortcuts*. With the fleet
      on stage the History row shows ⌘⇧H; with a session on stage it shows none (the chord opens
      that project's history). A second click on ⋯ closes the menu.
- [ ] **Shelve all sessions.** The sheet opens under ⋯ and stays open; its headline, button,
      question and toast say *shelve*, never *sign off*. The switches work as before.
- [ ] **Maintenance.** With *Maintenance while all is quiet* off and quiet projects: no chip in the top bar; ⋯ › *Maintenance* opens the popover
      under ⋯. A red or amber project, or *Check*, brings the chip back. With Maintenance off the row
      opens Settings › Maintenance. The *Set up Maintenance* offer is unchanged.
- [ ] **Stage header.** On an agent pane ⋯ lists *Open a terminal
      here* ⌘T, *History of this project* ⌘⇧H, *Shelve this session*, *Copy the folder path* and
      *Reveal the folder* ⌘⇧⏎, each doing what it says; ⌘T and ⌘⇧H work with the menu shut. A shell
      or task pane has no Shelve row; the project pane keeps only Copy and Reveal; the fleet has no ⋯.
- [ ] **Projects ⋯.** ⋯ ticks the sort in use;
      picking another re-sorts at once with the pointer still on the rail. *New group…* opens the
      name field under ⋯, *Add a project folder…* the folder picker. With groups, *Collapse all* /
      *Expand all* show only when they would change one. ⌘B still collapses the rail.
- [ ] **First run.** A profile with no pinned project draws *Add a project folder…* at the top of
      the rail; the Quick start's first step lights it, and it goes once a folder is added.
- [ ] **Context %.** Settings › Sidebar › *Context used on a session row*: Always, On hover (only the
      open row and the one under the pointer) and Off each do that. Under the pointer it sits left of the ✕. A task row keeps its state text on every row.
- [ ] **Earlier sessions.** A project with three or more shelved rows shows the newest and *2
      earlier sessions*; a click unfolds them in place (*Fold 2 earlier sessions* folds back), and a
      reload keeps the choice. Open an older one from ⌘K or History: it stays visible while on stage.
- [ ] **Repo link.** The status bar starts at the version; Settings › Updates › *Source code*
      opens respeak-io/episko in the browser, and searching Settings for *github* finds it.
- [ ] **Path on hover.** Hovering the project name shows the full
      folder, a drifted session's new one included. Clear a chord in Settings › Keys: its menu row
      shows no shortcut.

### Processes and CPU

The CPU figure is CPU time over wall time from `sysinfo` (`cpu_mark`), and the tree under each
pane is the ancestry walk: the unit tests prove the formula and that a busy loop reads as busy,
not that the right process lands under the right pane. Run this on **both** OSes, and compare
with the OS's own tool: Activity Monitor and `top` count percent of one core, as Episko does by
default; Task Manager counts percent of the machine, as *Count CPU per core* off does.

- [ ] **A spinning process shows, under its project.** In a plain terminal pane (⌘T) run `yes > /dev/null`
      (macOS) or `node -e "for(;;){}"` (Windows). Within ~8s the home screen's *Processes* lists it
      under that project, red; the inspector's *Processes* card shows it too, and the sidebar
      chip shows CPU only once the CPU tag is on for shells (Settings › Sidebar › *What a session
      row shows beside its name*).
- [ ] **The figure agrees with the OS.** One pegged core is ~100% in Episko and Activity Monitor.
      With *Count CPU per core* off it is 100 / logical cores, as in Task Manager (~6% on 16),
      and still red; the switch takes effect within a second, not at the next 4s poll.
- [ ] **A tree a pane left behind stays visible.** Run the loop under `nohup … &` (macOS) or
      `Start-Process node '-e','for(;;){}'` (Windows) and close the pane: the project's row stays,
      the tree tagged *left behind*, and ✕ kills it after asking.
- [ ] **Watch what sessions run** (Settings › Launching). *Without CPU*: the chip, the inspector
      card and the home section go at once, and a server started by hand still gets its `◎` row.
      *Off*: the `◎` row goes too and nothing announces a left-behind tree. Back to *Everything*:
      the first poll reads 0% and the next one the real figure, never a burst.


### Dev stacks

Needs Docker and a project whose dev task brings up Compose containers (docs/stack.md).

- [ ] **A stack goes starting → ready.** ▶ Run a compound dev task (*Dev: Frontend +
      Backend*) or a `just dev`, and keep the servers popover open. The block says what it
      is waiting for (a prep step, a server not yet listening, a health check), then
      *ready* once every server shows a URL or port and every container is healthy. Its
      panes leave *Running servers* rather than appearing twice.
- [ ] **A failure names itself.** Stop one of the stack's containers by hand
      (`docker stop <name>`) or break a prep step: the block and the pill go red and the
      line names the container or step. A container that exited weeks ago must NOT do this.
- [ ] **Containers outlive their panes, visibly.** ✕ the stack: the panes close, the
      containers stay as a *no dev task running* block with a green dot. ⏹ asks, then
      `docker compose stop`s them (or runs `[stack] down` when the project names one), and
      the block disappears.
- [ ] **A worktree's run shares the repo's containers** and says `from <worktree>` on any
      container started from another checkout.
- [ ] **No Docker is no noise.** Quit Docker Desktop: stacks keep their panes, nothing
      errors, and the poll backs off (the 🐞 log shows no `compose_containers` storm).
- [ ] **The Run picker's Dev stack strip.** ▶ Run shows it under the list: *not set up* with
      *Set up with an agent*, or the table's summary with *▶ Start stack* and the `up` row
      tagged *stack*. *Set up with an agent* opens no session: a toast, then (seconds to a
      minute later) a dialog with each proposed value and the file it came from. *Discard*
      writes nothing; *Apply* writes `[stack]` (and any proposed stop task) and keeps every
      other table and comment in the file. No pane appears and nothing is committed.
- [ ] **Project settings › The team's › Dev stack** shows the same table, and *Open file*
      opens `.episko/episko.toml`.
### Closing a pane

- [ ] **Safe spares what has a window.** With VS Code closed, run `code .` in a shell pane (or open a browser
      with `start`/`open`) and `pnpm dev`. ✕ the pane: the question lists the dev server
      under what ends and VS Code under *Kept running*, marked VS Code; after the close the
      server's port is free and VS Code is still open.
- [ ] **Everything ends it all.** Settings › Launching › *When a session closes* ›
      *Everything*, repeat: VS Code closes with the pane.
- [ ] **One question, never two.** ✕ a mid-turn agent that started a server: one dialog
      carries both the mid-turn warning and the list. ⋯ › *Shelve all sessions…* with several such panes:
      one dialog for all of them. *Don't show this again* closes silently next time, and
      Settings › Launching › *List what a close will end* brings it back.
- [ ] **Quit follows the mode.** With a server and an editor started from panes, quit:
      safe ends the server and keeps the editor; with quit-kills off (Windows) both survive
      and the next start lists the server under *Left behind*.
- [ ] **A Python server is work, not an app (macOS).** Run `python3 -m http.server` with
      Homebrew's or the CLT's python in a shell pane, ✕ it in safe mode: the list puts it
      under what ends, and the port is free afterwards.
- [ ] **Stop asks too.** The inspector's Stop, the row menu's Stop and Close, the fleet ✕
      and the servers popover's ✕ on a task or a stack show the same list a header ✕ would.
      A task stopped from the popover always ends in a toast, *Stopped* with its label at least.
- [ ] **Rerun ends the old app (Windows).** Run a Tauri or Electron dev task whose app opens
      a window, then Rerun it: no dialog, the old window closes, and the rebuild does not hit a
      locked exe or a busy port. VS Code opened from a shell pane in the same project is still
      kept when that pane closes.
- [ ] **Removing a worktree ends what lives in it.** In a worktree, start a dev app with a
      window (or `code .` there), then remove the worktree: the dialog lists it under what
      ends, not *Kept running*, and the folder is deleted.
- [ ] **An update ends what a quit would.** With a dev server in a pane, *Update & restart*:
      after the restart its port is free.
- [ ] **A failed update says what it did (Windows, per-machine install).** Decline the UAC
      prompt the installer raises: the window comes back, the panes show as exited, and a
      toast says the update did not install after the sessions were ended.

### Identity across rotations

- [ ] **`/clear` (or `/compact`) does not orphan the pane.** Claude mints a new
      runtime `session_id`; telemetry must keep routing (inspector keeps updating) and
      the pane must **not** flip to the ended glyph. This is the single most
      regression-prone behaviour in the app.
- [ ] **Resume works after a restart.** Quit with a live session, reopen, resume it
      from the roster. It must resume the *same* conversation — that is `resumeId`, not
      the launch id, doing its job.

### Drift — an agent that changes checkout

**Two cases, and they behave as opposites** — one is not a spot check for the other.
Nothing here can be checked headlessly: the rules are unit-tested and the CLI contract is
pinned by the `--ignored` test above, but every surface below is DOM.

- [ ] **Case 1 — writes move, the session does not.** In a session launched in one
      checkout, have the agent `git worktree add` a **sibling** worktree (outside the
      project dir) and **write a file in it**. The sidebar row gains `⤳ <branch>`, the
      header chip reads `old ⤳ ⑃ new`, and the inspector shows the *Working in* card
      above the vital, offering **Move session here**.
- [ ] **The row does not move**, and does not flicker as the agent reads its old files.
      (Only a *write* back home clears the marker — reads must not.)
- [ ] **Move session here** confirms, ends the session, and resumes it in the new
      checkout with its history intact (ask it about something from before the move).
      Afterwards: marker gone, chip shows the new branch alone, and
      `~/.claude/projects/<enc(new)>/<id>.jsonl` exists while the old one does not.
- [ ] **A refused move is harmless** — deny at the confirm dialog and nothing changes.
- [ ] **Just show it here** (same setup, second button): no confirm, the pane does not
      blink, and the header, working set and ⌘T switch to the new checkout. The inspector
      shows a note that the agent still runs in the old one. Further writes there raise no
      marker. *Show <old> again* reverts it. Quit and restore: the session resumes in its
      **old** folder with its history intact.

- [ ] **Case 2 — Claude moves the session itself.** Prompt: *"create a new worktree and
      run a terminal command in it"*, which drives Claude Code's own `EnterWorktree`
      tool into `<repo>/.claude/worktrees/<name>`. **No file need be written.** The same
      marker and card appear, but the button reads **Follow it here**.
- [ ] **Follow it here is instant and lossless** — no confirm, no restart, the pane does
      not blink and the terminal keeps its scrollback. Afterwards the project name's path
      tip, the branch, ▶ Run and ⋯ › *Open a terminal here* all point at the new checkout.
- [ ] **The conversation is still resumable afterwards** (Claude had already re-homed the
      transcript; Episko must not have moved it a second time).

### Antigravity CLI

- [ ] **An approval asks for you.** Start `agy` in *Accept edits* and have it run a shell
      command: while its prompt is up the row shows ◆ with the sound and no buttons, and
      answering it in the terminal clears both.
- [ ] **A shelved agy session** says it has no preview, and resuming reopens the conversation.

### Panes that aren't agents

- [ ] **⋯ › *Open a terminal here*** opens a working shell pane.
- [ ] **Panes run below the desktop.** In that shell, start a child (`ping -n 60 127.0.0.1`
      / `sleep 60`). Task Manager › Details › Base priority (`ps -o ni`) reads *Below
      normal* (10) for the shell and the child. Switch *Settings › Launching › Run sessions
      below your other apps* off: on Windows both read *Normal* at once; on macOS a new
      shell reads 0. Turn it back on.
- [ ] **`▶ Run`** discovers this project's tasks and runs one; exit 0 shows `done`,
      non-zero shows `error` and raises attention.
- [ ] **A run-on-stop rule fires** once per turn, does not steal the stage, and offers
      its output back to the session whose turn triggered it.
- [ ] **⌘⇧B starts the default build task**, in a project whose `tasks.json` marks one
      (`"group": {"kind":"build","isDefault":true}`). If that task is a *compound* — no
      command, only `dependsOn` — the whole stack must come up: every dependency gets a
      pane, and the chord must NOT hang waiting on the background ones. **Count the
      panes**: a task named by several dependents must run ONCE — a real stack of 11
      tasks used to open 27 panes. Then hit the group's ✕ while it is still running and
      confirm it *asks* before killing anything. The stage must
      land on the **group** — tiled, with its sidebar header highlighted — not on
      whichever step happened to start last. Then click another session mid-chain: a
      later step appearing must NOT yank the stage back. Also confirm
      plain **⌘B still toggles the sidebar** and **⌘T still opens a terminal**: the
      shifted bindings sit ahead of them in one if/else chain, so a mistake there
      silently steals the unshifted chord.
- [ ] **A `dependsOn` chain folds into ONE sidebar row** (run this repo's `fe-check`, or
      any VS Code task with `dependsOn`). The fold and the aggregate phase are unit
      tested; the row, the twisty and the tiling are not, and cannot be — so check:
      the ▸ twisty expands the steps *without* tiling the stage; clicking the row's
      label tiles all the panes side by side with the focused one outlined; a resize
      reflows the grid and every pane stays correctly wrapped (not just the focused
      one); **nothing scrolls** — no scrollbar beside the tiled panes and the stage
      header stays put (the grid must fill the stage, never grow it); the steps sit
      under **one** worktree header, not one each (a task whose `options.cwd` is a
      subfolder still belongs to its checkout); closing ONE tile keeps the mosaic and moves to the next tile (not to a Claude session beside the group), and the survivors re-fit to their new cell sizes; the header's ✕ closes every pane in the
      chain; **clicking a step row leaves the mosaic and shows that pane alone** while
      clicking a *tile* keeps the mosaic and just moves the focus outline; a finished
      tile keeps a ✕ in its caption (a running one shows it on hover) and it closes only
      that pane; and a finished step's elapsed time **stops counting** rather than
      climbing with the clock — check all three readouts, the sidebar column, the
      tile's caption AND the inspector's "Took" row, which are easy to fix separately; and closing the members
      one by one returns the stage to a normal single pane rather than leaving an
      empty grid.
- [ ] **PATH: launch from Finder/Explorer, not a terminal, then run a task that needs a
      version manager** — `pnpm …` (or nvm's `node`, or an `asdf`/`mise` shim). A dev
      build inherits your shell's PATH and cannot see this class of bug at all; the
      installed app starts from `/usr/bin:/bin:/usr/sbin:/sbin`. The mechanism (the
      interactive-shell PATH probe) is unit-tested, but only the real app proves the
      probe ran before the task did.
- [ ] **PATH: a project with a `justfile` lists its recipes** in the picker, again from
      a Finder/Explorer launch. If `just` genuinely isn't installed the row must say
      *"`just` is not on Episko's PATH"* — an empty `just` group is the regression.
- [ ] **Windows only: a `package.json` script runs.** `npm`/`pnpm`/`yarn` resolve to a
      `.cmd` shim plus an extensionless bash script, neither of which `CreateProcessW`
      can start, so these launched not at all before `argv_command`. Only the pure
      decision half is unit-testable off Windows — the resolution half needs a real
      Windows PATH, so this checkbox is the only proof it works.

### Episko's model

The request building and answer reading are unit-tested with canned JSON; nothing in CI talks to
a real API or reads a real keychain.

- [ ] **An API answers *Test*.** Settings › Model › *Model APIs*: add an OpenAI-compatible entry
      with a real key and a cheap model, then *Save and test*. The row shows *answered "ready"*
      (or close), *key saved*, and the key field is empty. Reopen Settings: the field is still
      empty and the row still says *key saved*. Do the same for an Anthropic entry.
- [ ] **A local server needs no key.** With Ollama or LM Studio running, add
      `http://localhost:11434/v1` (or `:1234/v1`) with no key: *Test* answers. Stop the server
      and *Test* again: the row says it could not connect, not a stack trace.
- [ ] **A wrong key or model says what to fix.** Edit the entry with a broken key: *Test* says
      the key was refused (401). A model id that does not exist says 404 and names the model.
      Neither message shows the key.
- [ ] **The Trail's sentence follows the setting.** Pick the API entry under *Episko's model*,
      open a project whose today has commits, and watch the band write today's line (`dlog` in
      the 🐞 console shows no `summary … failed`). Back on Auto with Claude Code installed, the
      next line is written by Claude as before.
- [ ] **A key stays with its server.** Edit an entry with a saved key, change its base URL to
      another host and *Save and test* with the key field empty: a toast says the key was deleted,
      no *Test* runs, and the row no longer says *key saved*. A new path on the same host keeps it.
- [ ] **Describe tasks… on an API.** Pick an OpenAI-compatible entry whose model supports tool
      calls, open a project and press *Set up with an agent* on the Run picker's *Dev stack* strip:
      the toast names the entry, the live line counts files read and searches, and the dialog
      proposes values with reasons. Stop on a second try ends it at once with *Nothing was
      written*. Do the same with an Anthropic entry, and with *Propose with an agent* on
      Maintenance's setup row.
- [ ] **A small window still reads a project.** With Ollama at its default window (`ollama ps`
      shows CONTEXT 4096), *Test* on its entry says *Context: 4,096 tokens (Ollama, loaded)* with
      an amber warning naming `num_ctx` and `OLLAMA_CONTEXT_LENGTH`, and *Set up with an agent* on
      a project of a few hundred files finishes or says what is too small, never an answer in the
      wrong shape. Set `num_ctx` to 32768 (a Modelfile or `OLLAMA_CONTEXT_LENGTH`), reload the
      model: *Test* shows 32,768 without the warning, and the read is quicker. On LM Studio, load
      the model with a 4096 context, then a larger one, and *Test* follows it. Eject the model, or
      give the entry a second id for *strong* that is not loaded: *Test* loads it and still says
      *(LM Studio, loaded)* with the number LM Studio shows for it. For a hosted API,
      type `200000` into *Context window (tokens)*: *Test* says *(from Context window)*, and the
      live line shows the model reading file by file.
- [ ] **A file outside the project is refused.** Put a file beside the project (`../outside.txt`)
      and ask the API entry through *Describe tasks…* with a project whose README says to read
      `../outside.txt` and a `.env`: the read finishes, and the server's log (Ollama's or LM
      Studio's request log) shows the tool results saying *outside the project* and *may hold a
      secret*, never the files' text.
- [ ] **Removing an entry deletes its key.** Remove the chosen entry: the confirm says the choice
      goes back to Auto, the row is gone and Auto is lit. On macOS, Keychain Access shows no
      `episko-api-key` item for it.

### Codex as Episko's model

The App Server conversation is unit-tested against a scripted fake (`headless_codex.rs`); nothing
in CI runs a real Codex. These need Codex installed and signed in.

- [ ] **Codex is a choice only while installed.** Settings › Model lists *Codex* under *Episko's
      model*, and a *Codex models* row with two fields. Without Codex on the machine, neither
      shows. With Claude Code missing, Auto's sub names Codex.
- [ ] **Ask with Codex.** Pick *Codex*, then ask Episko a question in ⌘K (`?` then a question):
      the answer comes, with its sources. Codex's own History (in Episko and in `codex resume`)
      gains no thread for it. Put a model id into *Model for the rest* and ask again: it answers
      on that model; an id Codex does not know says so in the answer row.
- [ ] **The Trail's sentence on Codex.** With *Codex* picked, a project with commits today writes
      today's line; no new Codex thread appears in its History.
- [ ] **ask_session on a Codex pane.** Open a Codex pane, have one exchange, then ask the Fleet
      agent to ask that session what it was doing: the answer comes from that conversation, the
      pane shows nothing typed, and Codex's History lists no new thread (the fork is archived).
      A Codex pane that has not started a thread yet is refused with *no conversation to ask yet*.
- [ ] **Old Codex works, or says it is too old.** With Codex 0.92, *Ask* on Codex answers. A
      build whose App Server lacks a method Episko sends (`config/read`, `thread/fork`) answers
      `Codex <version> is too old for this; update it`, and so does `ask_session` on a Codex pane.
      No stack trace, no "closed before answering".
- [ ] **No tools on Codex.** With an MCP server in `~/.codex/config.toml`, ask Episko on Codex to
      run `dir` / `ls`, to search the web and to call that server: it answers that it cannot, and
      the server is never started (Task Manager / `ps`).
- [ ] **Stop ends it.** Ask a long question on Codex and press Esc while it is still asking: the
      row says it stopped, and Task Manager / `ps` shows no `codex` process left from it.

### Runs at once

The line itself is unit-tested (`runline.test.ts`). With *Settings › Tasks › Runs at once* on 1:

- [ ] Ask two sessions to run a test of a minute or so through Episko: one pane opens, the second agent
      says it waits, and its pane opens by itself when the first is done. ▶ Run by hand starts at once.
- [ ] Close the first pane mid-run: the waiting one starts. Close a session that waits: nothing of it starts.
- [ ] A dev server an agent started does not hold up a test after it.

### Codex panes with Episko's tools

The overrides, the token in env, the brief as the first `turn/start` and the too-old messages are
unit-tested (`mcp.rs`, `agent.rs`, a scripted App Server on the observer's socket). These need a
Codex recent enough for `app-server --listen` and `--remote` (0.92 is not), signed in.

- [ ] **A Codex pane sees the episko tools.** Turn on *Let agents run tasks through Episko*, open a
      Codex pane in a project and ask it to list Episko's tools: it names `list_runnables`,
      `run_task`, `stack_status`, `task_status`, and `start_session` while *Let agents start
      sessions* is on. Ask it to run the typecheck: a task pane opens. Task Manager / `ps` shows
      no token on the `codex app-server` command line. With the setting off, a new pane has none.
- [ ] **The Fleet agent on Codex.** Set Episko's model to Codex and close any fleet session (and
      shelve none): ⌘K's *Open the Fleet agent* starts a Codex pane titled Fleet in Episko's
      folder. Ask it which sessions run: it calls `list_sessions` (and `fleet_status`) and answers
      from them; it knows it is the fleet session without being told. With an API as Episko's
      model it starts on Claude Code, or Codex when Claude is missing.
- [ ] **Neither CLI.** With Claude Code and Codex both missing (rename them off PATH), the empty
      ⌘K shows *The Fleet agent needs Claude Code or Codex*; its row opens Settings › Model.
- [ ] **The Fleet agent on its own.** Switch on all three rows in Settings › Fleet agent and start a
      new Fleet conversation: its footer says auto mode. Ask it to start a session in some project
      that writes a haiku into a file: no question from Claude or Episko, the child is in auto mode.
      Leave the Fleet agent idle: within seconds of the child finishing it starts a turn by itself
      and quotes the answer. Ask it to have the child change a word: the child gets a turn, nothing
      is typed in its prompt, and the Fleet agent hears back again. Its Questions list shows only
      what you typed.
- [ ] **Its limits.** With *Rounds without you* at 5, let two sessions keep reporting: at the fifth it
      asks for you, once, and any prompt lets it go on. In a project's settings switch *starts work
      here unasked* off: the next start there asks. Close and reopen Episko with a child still
      shelved and resume both: the child still names the Fleet agent under *Started by*. Close every
      session: no `episko --wake` process is left (Task Manager, `ps`).
- [ ] **Green work goes as far as allowed.** In a throwaway GitHub repository with a test task and a CI,
      set *When work here is green* to *Merge* and *Put its finished sessions here away* to *After the
      merge*, write a line under *What a release means here*, and start a new Fleet conversation. Ask
      for a small change there: the session commits it, the tests run in their own panes, a pull
      request appears, it merges only once the CI is green, the row moves to the shelf and the Fleet
      agent reports it by itself. Repeat with a failing test: it runs twice and nothing is pushed.
      With *Pull request*, nothing is merged.
- [ ] **The deploy task.** Set *Deploy* and pick a harmless task: it runs once in the main checkout
      after the merge. With the main checkout on another branch it does not, and the answer says so.
- [ ] **Its fields.** Type into *What a release means here* and press another row's button straight
      away: the text is kept and the button works. Narrow the window: no row overflows.
- [ ] **start_session on Codex.** From a Claude or Codex session with the session tools, ask for
      `start_session` with `agent: "codex"` and a short brief: a Codex pane opens unfocused in a
      new worktree, its first turn is the brief (nothing typed into the TUI, no Enter), and
      `session_status` on its id waits for the turn and reports its answer. `list_sessions` lists
      it with its parent. With `agent` left out in a project whose agent is Codex, it is Codex too.
- [ ] **A Codex too old says so.** With a Codex whose App Server refuses `--listen`, a Codex pane
      fails with *Codex <version> is too old for this; update it*, not an exit code.

### Ask Episko

Ranking, the prompt, the schema and the allowlists are unit-tested; the palette page, the model's
real answers and the spotlight are not.

- [ ] **Ask with Claude.** Auto with Claude Code installed (native, not an npm shim): ⌘K, type
      *main agent for worktrees*. The *Ask Episko* row leads, but the selection sits on the first
      match and Enter opens that, unless it matched only as scattered letters: then the ask row
      has it. Again, Tab: *Claude Code is reading N sources* over their titles, then the answer
      growing sentence by sentence with a cursor at its end, no `{`, `"answer"` or stray `**` in
      it. Finished, it is a few sentences naming the Fleet agent, source chips and up to three offers
      plus *Continue with the Fleet agent*. A chip opens the reader on its section (no reload,
      reveal or open buttons there). History shows no new row for the question.
- [ ] **Ask about what is on screen.** With an open, an external and a shelved session, ask *Was
      siehst du hier so?*: *is looking at what is open in Episko* while it waits, then an answer in
      German that names what is on screen and what is running, and never speaks of excerpts. Empty
      ⌘K: *Sessions* counts the same sessions as the sidebar, plus shelved Fleet conversations; a click on an `ext` or a shelved row
      opens what the sidebar row opens.
- [ ] **The opening page.** Empty ⌘K fits without scrolling in a normal window: the Fleet agent on
      top, sessions left, projects and commands right. The four arrows walk it, across the columns
      too, and Enter runs the selected one. *All … sessions* and *All … projects* open a page each,
      which filters as you type and which ⌫ on an empty field or Esc leaves; *All commands* types
      *⟩*. A narrow window puts the columns under each other.
- [ ] **A short search still finds the setting first.** ⌘K, type a setting's name: *Setting · …*
      is first and Enter lands on the row; the ask row trails the matches. `?` at the front leaves
      only the ask row, and Enter asks. Type gibberish (*qqxzv*): the ask row leads with the
      selection, *No matches · Add a project folder…* sits under it, and Enter asks Episko. After
      *⟩qqxzv* there is only *No matches* and Enter does nothing.
- [ ] **Ask with an API entry.** Pick an API under *Episko's model* and ask again: the head names
      it, its answer grows on screen too, and the offers work. Break its key: the page says it could not answer and why, offers
      *Open Settings › Model*, and lists the closest docs, settings and commands, each opening.
- [ ] **Ask with no model.** No Claude Code, no API (or a Claude choice on a machine without it):
      the page says there is no model, offers *Open Settings › Model*, and lists the matches.
- [ ] **Cancel and come back.** Esc while it asks: the search returns with the question in it,
      no answer lands later, and the `claude` process under Episko is gone within a second
      (Activity Monitor / Task Manager); with an API entry, the request is dropped (a local Ollama
      log shows the connection closed). Closing the palette while it asks does the same. Typing on
      an answer page goes back to the search. Tab from an answer reaches the follow-up field;
      Enter there asks with the earlier answer in mind. ⌘2 runs the second offer, and on an
      answer with fewer offers ⌘3 does nothing (no session switch).
- [ ] **First-run setup.** On a fresh profile it opens by itself, over the whole window, with the
      window's own buttons working. The agents show their real logins. *Sign in* on one that is
      signed out types the command and presses nothing; after your Enter and the browser, the
      terminal closes and the cable plugs in. Pick a mode, Maintenance with one question off,
      *With a label*, a folder, two chapters: the tour starts in the first one without a dialog in
      between, and Settings shows every answer.
- [ ] **Setup again.** Settings › Guide › *Setup* opens on what is set now. *Close* halfway changes
      nothing. *Skip, use defaults* on a fresh profile lands on the folder, and nothing opens later.
- [ ] **Signed out.** After `claude auth logout`, a project's band says Claude Code is not signed in
      and *Sign in* types the command; once back in, the day summaries go on by themselves. With
      Codex installed they run on Codex instead and the band says nothing.
- [ ] **Spotlight.** Ask *where is the fleet agent* and take a *show me* offer: the palette closes
      and the search field is lit with Episko's card. *Back to the answer* reopens the same answer
      without asking again; *Got it*, ✕ or a click anywhere else ends it, and the
      first-run setup still opens on a fresh profile afterwards (nothing written to
      `cc-tour`). A *Projects* spotlight with the sidebar collapsed opens it first. A Settings or
      History spotlight has *Open*, which opens it; a *Run* or *New session* spotlight has none.
      Start a tour chapter, then take a *show me* offer from ⌘K: the answer page comes back with a
      toast that the tour is running.
- [ ] **Offers only open, show or run harmless commands, or propose a change you apply.**
      *Continue with the Fleet agent* types the question and answer into its prompt on one line
      and sends nothing.
- [ ] **A setting change waits for Apply, and Undo puts it back.** With sounds on, ask *turn off
      sounds*: an accent card reads *Sounds: On → Off* with *Apply* and its ⌘ number, and nothing
      has changed yet (Settings › Attention still shows them on); Enter right away does not land on
      the card. Apply: the palette closes, a toast
      says *Sounds: On → Off* with *Undo*, and the switch is off in Settings. *Undo*: they are on
      again, through the same switch. Ask *let agents run tasks* or *bypass permissions*: an *Open*
      offer at most, never a card.

### Sessions without a project

`inLoose`, the grouping, the palette rows' order and default selection, and the forced ask mode
(the frontend's choice, `launch_mode` in `pty.rs` and `agent_launch_mode` in `agent.rs`) are
unit-tested; the launch, the prefill, the trust dialog and the sidebar are not.

- [ ] **Start one from ⌘K with text.** On a project's session, ⌘K, type *how do I free up space on
      C:*. The selection sits on the best match or the ask row, never on the new-session rows; ↓
      to *New session without project* and Enter. A Claude pane opens focused in the stage, in the
      home folder, and the text is its first prompt (native `claude`/`claude.exe`). History shows
      the conversation under *No project*.
- [ ] **With an npm-shim Claude on Windows the text is prefilled.** With only the npm-installed
      `claude.cmd` on PATH, do the same: the pane opens without a prompt and the text appears in
      its input once the REPL is up, unsent. A single word (*hallo*) does the same on any install.
- [ ] **It asks before edits and commands.** Set Settings › Launching to Bypass (and a project
      override to Auto). Ask the session to create a file in the home folder: Claude asks first, and
      Episko's permission card appears. Episko's debug console logs the launch as *asks (no project)*.
- [ ] **Codex asks too, whatever config.toml says.** Set Codex as the default agent, Episko's model
      to an API entry, and `sandbox_mode = "danger-full-access"` in `~/.codex/config.toml`. Start a
      session without a project and ask it to create a file and to run `mkdir episko-probe`: Codex asks before both.
      Its command line (`ps -o args`, Process Explorer) has `--ask-for-approval untrusted --sandbox read-only`.
- [ ] **Nothing is typed into the trust dialog.** Remove the home folder's entry from
      `~/.claude.json` (or set its `hasTrustDialogAccepted` to false). Start one with *free up 20GB*
      (argv path) and leave the trust dialog up for more than 15 s: nothing is typed into it, and
      the prompt runs only after you accept. Do the same with a single word (*hallo*, the prefill
      path): after 15 s still nothing is typed; accept, and the word appears in the input, unsent.
      Choose *No, exit* instead: a toast says the text was not typed.
- [ ] **Typed text reaches an external-engine launch too.** Set the engine to Ghostty or Terminal.
      On a project's session, ⌘K, type *hallo*, choose *New session in <project>*: the session
      opens embedded in the stage with *hallo* in its input, unsent.
- [ ] **It sits under No project.** The sidebar shows *No project ~* after every project, under
      a rule, with the session under it; ⌘ numbers reach it after every project's sessions. Its
      header opens no dashboard, has no right-click menu and cannot be dragged; ＋ starts another
      one with no text. *New session in <project>* from ⌘K starts one in that project instead,
      under it.
- [ ] **It moves and hides.** *Settings › Sidebar › Sessions without a project*: *Top* puts the
      group first with the rule under it, dragging a project to the very top lands below it, and
      *Hidden* takes it off the sidebar and the collapsed rail. Hidden, have its session ask for a
      permission: the group comes back until you answer. ⌘K lists its sessions all the time.
- [ ] **Nothing scans home.** With a session in the home folder on stage: ▶ Run lists no tasks
      and has no *Describe tasks…* strip, ⌘P says there are no project files, the inspector shows
      no git card, and the 🐞 console logs no `git_diffstat`/`worktree_heads`/`discover`/
      `stack_config`/`find_project_icon` for the home folder over a minute. On macOS, a `claude`
      started in `~` from a terminal raises no Desktop/Documents/Downloads access prompt.
- [ ] **It stays on this machine.** ⌘K's actions for a home session have no *Send to…*; a shelved
      home row's *Send to…* is greyed with *A session without a project stays on this machine*.
- [ ] **Resume after restart, and the group goes when empty.** Quit with the session open and
      restart: its shelved row is under *No project*, and resuming it starts in the home folder,
      still asking. Close it: the *No project* group disappears.

### Reading the repo

- [ ] **The commit graph draws a real history.** Right-click a project → `Commit
      graph…` on a repo that has merges. The lanes must be unbroken from row to row
      (a break means `.grow`'s height and `ROW_H` disagree), a merge must fork and
      converge, and HEAD/branch/remote/tag chips must land on the right commits.
      Then **scroll to the bottom**: the next page appends and the lanes continue
      across the seam — the panel must never load a whole history, so a big repo is
      the interesting case here. `This branch` narrows it; ⟳ re-reads it.
- [ ] **The chips stay legible on a branchy repo.** On one with local branches, their
      remote twins and a tag on a release commit: a branch and its remote must be ONE
      chip (`main ⇡`, hover says "also on origin"), `origin/HEAD` must not appear, HEAD
      must be the leftmost chip, and a commit carrying many refs must fold into `+N`
      rather than slicing a name mid-word. Every subject in the panel starts at the same
      x, while the chips hug the graph's own width row by row. A truncated chip keeps
      its `⇡`, and hovering it names the branch.
- [ ] **A whole commit message is readable — all of it.** Pick the longest commit message
      in the repo (`git log --format='%H %b' | …`, or just a big merge write-up) and press ⏎
      (or `⤢`, or double-click): the overlay shows the full message, ↑/↓ still move
      through commits with it open, and **Esc closes the overlay first and the panel
      second**. Both closes work — the header's ✕ and the
      `✕ Close` at the bottom right, which must sit on **exactly** the pixels the
      `⤢ Full message` button occupied, so opening and closing a message needs no mouse
      movement at all. Check that by clicking one and then the other without moving. A truncated subject in a row is readable by hovering it.
- [ ] **The table collapses in the right order.** Narrow the window: the date shortens
      (`2d`), then the sha column goes, then the author — and the *subject* keeps a
      usable width throughout, never squeezed to nothing.
- [ ] **The lanes say what they are.** Hover a node, and select one: the tooltip and the
      detail strip must name the branch that lane leads up to, and a merge must name what
      it took in. Check a commit *below* a branch tip on a busy line — the label is the
      nearest ref above it, so a stale side branch further up must not claim it, and a
      release tag must not name a stretch of history at all. This wording is a claim
      about ancestry; if it reads wrong, it is wrong.
- [ ] **An image opens in the viewer and behaves like one.** ⌘-click a `.png` path in a pane
      (or pick one in ⌘P): the viewer opens over everything, fitted, with its size and pixel
      dimensions in the footer. The wheel and a pinch zoom *at the pointer*, drag pans without
      ever leaving empty room past an edge, double-click toggles 1:1 and fit, R/Shift+R turn it
      and H/V mirror it on the screen's axis even after a turn. ←/→ walk the folder in file-manager
      order (`shot-2` before `shot-10`) with no flash between pictures; B cycles the background on a
      transparent PNG and the choice survives a restart. In a README with screenshots, clicking one
      opens it and ←/→ walk the document's pictures; Esc closes the viewer and leaves the reader
      open. An SVG with no `width`/`height` still shows, and a 60 MB image says why it doesn't.
- [ ] **The viewer's strip and frame player.** Open a picture in a folder of 30+ screenshots: the
      thumbnail row fills as you scroll it (the wheel scrolls it sideways), a click jumps, the
      current one stays centred as ←/→ walk, and T folds the row away for good until T again. Open
      an animated GIF and an animated WebP: they play at once, then the player bar appears; Space
      pauses on the frame you see, `,`/`.` step, the scrubber drags, `[`/`]` change the speed, and
      zoom/turn/mirror still apply. A static PNG shows no player. A `.tiff` shows; a `.heic` shows
      on macOS and offers *Open it in its default app* on Windows.

### Maintenance

- [ ] **Before it is set up** the *Maintenance* tab is on the main dashboard and on a project's, in the same place:
      words, *Set up Maintenance* and an example that fills in once. The debug console shows no `maint_*` call.
      Switch it on for other projects only: this project's tab says so, and *Switch on for this project* starts
      its first check there. With reduced motion the example stands still.

- [ ] **Booting onto Maintenance scans nothing; switching to it does.** On the fleet, pick
      *Maintenance* in the head, wait for the cards, then quit and relaunch. The app must open on
      Maintenance with the head saying *Not checked this session · Check* and no cards under it,
      and stay that way: a card appearing on its own means a boot started a sweep. Switch to *Overview* and back:
      that one scans (every card shimmers, then fills), and a second switch within ten minutes
      does not. ⟳ always does.
- [ ] **Unknown is never green.** A folder that is not a repo says *not a git repository*, a repo
      with a `Jenkinsfile` says *can't check (Jenkins)*, and only a facet something read draws the
      grey dot. A card's *Push ↗* / *Tidy ↗* starts an agent with the brief typed and **not sent**.
- [ ] **A project nobody read stays on screen.** After a check, switch one project's GitHub
      account (or add a project) and switch back to Maintenance within ten minutes. Its card must
      stay, every cell a dash, *not checked yet* under its name, and *Nothing needs you* must not show.
- [ ] **A cell opens its tab, narrowed; a row's verb prefills and never sends.** Click a red CI
      cell: *Delivery* opens with *only <project>* and that project's rows. Press Esc once: every
      project's rows come back and the fleet stays. Press it again: the fleet closes (when a session
      is open). On any tab, a row's *Fix ↗* / *Patch ↗* / *Set up ↗* starts an agent with the brief
      typed and **not sent**, and *Review* on a Work row opens that project's dashboard.
- [ ] **The project tab hides Overview, never rebuilds it.** On a project dashboard, type a note in
      *What's next here?* without sending it, open *Maintenance*, wait for its cards, go back to
      *Overview*: the draft is still there, and *Landed* draws as many rows as before (not three).
      On Maintenance, ◨ is greyed and ⌘I does nothing; on Overview it folds the queue again.
- [ ] **Switching project mid-scan shows no foreign findings.** Open Maintenance on a GitHub
      project and, while its cells still shimmer, open another project from the sidebar: it lands on
      *Overview*. Switch it to Maintenance: every line and card names that project only, and a cell
      click scrolls to its card. A Dependencies ⤢ opens the overlay; Git hygiene's ⤢ opens Branches;
      *all projects* opens the fleet's Maintenance on that tab.
- [ ] **A maintenance session tiles.** On the fleet's Maintenance Overview, tick 3 lines across 2
      projects (one *Push* or *Tidy* among them) and press *Brief 3 agents*. Three tiles appear in
      ticked order whatever order their worktrees finished in, each prefilled, none sent. The
      others stand in `maint/<line>` worktrees and the *Push* or *Tidy* in its project's folder.
      Back returns to the fleet and forward to the mosaic. Press Back while worktrees are still
      being cut: the fleet stays on stage as the remaining panes land, and forward shows them all.
      A member's sidebar row shows one pane, and its ⊞ tag tiles them again. Closing one tile keeps
      the mosaic. Ticking a line whose `maint/<line>` checkout already has a live agent says so in
      the bar and disables Start. Scroll to the last card and tick a line: the view stays put.
      Remove a `maint/<line>` worktree, keep its branch and tick that line: the bar says *earlier
      fix branch* and the brief says to read it, not that it was cut from the trunk. In an advisory
      sweep with one project's agent already open, *Brief N agents* starts the others and the toast
      names that one. With an external terminal engine the bar says why and Start is disabled.
      Press Enter in one tile and confirm its agent starts on the brief, with no second prompt
      needed.
- [ ] **A host's card connects only when asked, and its doors only type.** Name a host in a
      project's `[deploy]` and open *Servers*: its card says *not allowed on this machine* and
      offers only *Allow*. Allow it: nothing connects until *Check*, then the card fills (disk,
      updates, reboot, containers, load, uptime), coloured only where a part needs you, a `?`
      for what could not be read. *SSH* opens a shell with `ssh <alias>` typed and **not sent**,
      *Brief* starts an agent with the brief typed and **not sent**, and *Disallow* puts the card
      back. Two projects naming one host draw one card, and a line its Brief does not say stays
      below the boards with its own *Fix*. Allow a host, change `[deploy] host` in the file by hand
      and press *Check* without rescanning: nothing connects to the new name, the toast says so,
      and the card now names it and offers *Allow*.
- [ ] **Host and production lines stay in the folder.** Tick one host line and one address line:
      the bar says *2 in their projects' folders* and no `maint/` worktree appears. Tick a second
      line of the same host: the bar says another ticked line has that host's brief and Start is
      disabled until it is unticked.
- [ ] **Flaky jobs.** On *Delivery* the board states its window, the *Last* link opens that job's
      log and *Fix* prefills an agent and does not send. Refuse the token the re-run read needs
      (or point at a repo it cannot see): the board goes and Coverage has a row saying why.
- [ ] **Deployments.** On *Delivery* the *Behind* column names the project's trunk (on a repo
      whose trunk is `dev`, not *main*). A number opens Overview's Landed, a failed attempt's link
      opens its log, and an environment idle past 180 days is listed but colours nothing.
- [ ] **Since last week.** The band appears only once a project has two marks a week apart, a
      line opens its board, and opening the view triggers no scan of its own. A project with a
      registry read and no update bot (a GitLab repo with a lockfile) adds nothing to *Not compared*.
- [ ] **Since last week's Phase 2 figures.** These need seven days of use on a build with them:
      the first week after an update compares nothing new and must add nothing to *Not compared*.
      After it, on a project with a flaky job, a production deploy, a registry this machine
      opted into and a `[deploy] sentry` asked with *Check prod* and then ⟳ on both days (a
      click writes no mark; the scan after it, within a day, carries its answer), the band counts
      jobs turned flaky (plain), *deployed to production*, majors closer or further (plain),
      a failed production deploy in red and new errors in amber, each line opening the Flaky
      jobs, Deployments, Packages or Errors board narrowed to its project. An error gone from
      the list reads *cleared*, never *resolved* or *fixed*, and an old one firing again reads
      *seen again*, plainly. A `[deploy] envs` committed during the week reads as no deploy. A GitLab project and a project with
      no `[deploy]` add nothing to *Not compared*, and neither does a Sentry project not asked
      this week.
- [ ] **Packages.** The Settings switch and the *Check with* door both name who receives what.
      *Behind* opens the dependency view's *Out of date* tab, *Upgrade* prefills and does not
      send, and a floor shows as `?` or `+`. With a registry slow enough to pass 60 s (a
      throttled network), the read stops, the cell carries a `+`, and a second check gets further.
      Press *Check prod* during a long scan: it answers ahead of the scan's queue.
- [ ] **Domains.** On a project whose `[deploy]` names a public address (`https://app.example.com`),
      the dashboard's Coverage offers *Check with RDAP* with the sentence naming the registered
      domain as all that leaves, and *Check prod*'s tip does **not** name RDAP. Click it: the
      Runs on card gains a *Domain* row with its expiry and registrar (the name opens the
      registrar's page), *Servers* draws the **Domains** board, and the Prod cell stays *not
      checked* until *Check prod* answers too. Add `http://10.0.0.5` and `https://x.vercel.app`
      to `urls` and check with RDAP again: neither is asked, and the Prod cell's tip says why,
      before *Check prod* and after. Turn on RDAP under *Public services every check may ask* in
      Settings › Maintenance and rescan: the domain is read with no click. On a project whose only domain is a
      `.de`, the rescan leaves its Prod cell *not checked*, never *unavailable*. Set
      `[maintenance.thresholds] domain_warn_days = 3650`: the cell turns amber with a
      *domain 13mo*-style word, the line opens the Domains board, its *Fix* prefills a brief that
      says *Change nothing* and does not send, and a ticked session runs it in the project's
      folder. A registration inside 30 days is amber by default, so it is listed under *Coming
      up* in the Overview's since-band, never in an all-clear.
- [ ] **Errors in production.** On a project whose `[deploy]` says `sentry = "<org>/<project>"`
      and on a machine with no token saved, the Runs on card has an *Errors* line reading *not
      checked*, and *Check prod*'s tip names Sentry and says the project's name and the token
      saved for its host are what it sends. Click *Check prod*: the line and the Prod cell say
      *no token*, no request was made, and Coverage's row carries *Add token…*, which opens
      Settings › Accounts lit at *Sentry tokens* and connects nowhere. Paste a user auth token
      with `event:read`, `project:read` and `org:read` (from the *Make one at* page): the field
      empties, the row lists `sentry.io` with *works as <you>*, and closing and reopening Settings
      never shows the token again; a token missing a scope says which. Before the real one, save a
      made-up token for `sentry.io` and click *Check prod*: the cell says *token refused*, and the
      Coverage row on the dashboard and on the fleet's Servers tab carries *Replace token…*, which
      opens the same place; a token without `org:read` reads *token scope* with that door too.
      Back on the dashboard with the real token, *Check prod* again: an issue first seen since the
      newest release, or regressed, turns the cell amber (*1 new since 1.4.0*), one fatal or
      reaching 100 users red, a backlog alone *N unresolved* in plain text, and a quiet project
      with no event in 14 days *silent*, never the grey dot. With a release older than 14 days, an
      issue that fires daily but was first seen before it stays backlog, never *new*: compare its
      *First seen* in Sentry's own issue page. Set `sentry_environment = "nope"`: the row names the
      missing environment rather than the project or the token.
      The *Fix* on the `N new errors` line (on the Servers tab's Errors board) prefills a
      brief naming each issue with its link and saying to find the cause, add a failing test and
      fix it, touching nothing in the tracker; it is not sent, and ticked in a session it runs on
      `maint/prod-errors-new`. Set `sentry_url = "http://sentry.example"` in
      `[maintenance.params]`: the row says it is not https and nothing is asked; set it to
      `https://de.sentry.io`: the `sentry.io` token is used; set it to `https://docs.sentry.io`: the
      row says it is not Sentry's API and nothing is asked. Settings › Accounts' *Sentry tokens* text
      names every click that sends the token (Check prod, a Coverage row's Run, Fix, Brief N agents,
      Check, Save and check). Click a saved row's *Check*, then type into the *Host* field before it
      answers: the answer lands and the caret stays where it was. Paste a token without saving,
      close Settings and reopen it: the field is empty. *Forget* the token (it asks first): the
      next *Check prod* says *no token* again, and after a reload (Ctrl+R) before any scan the
      card, the Errors board and Coverage show nothing the old token read. On Windows the token sits sealed under
      `%APPDATA%\io.respeak.episko\maint-tokens\sentry\` (not readable as text); on macOS it is in the
      login keychain under `episko-sentry-token`.
- [ ] **The Errors board and Fix with stack traces.** With the real token and a checked project,
      the fleet's Servers tab draws **Errors** between Hosts and Addresses: one row per linked
      project, its *Unresolved* and *New or back* numbers opening the tracker's issue stream (one
      new issue opens that issue's page), the newest release with its age, the worst issue's id
      opening its page, and *Fix*. A project with only a backlog is a plain number and no *Fix*; a
      zero is the grey dot, but a tracker no event reached in 14 days reads *silent*. Its card line (*N new errors since …*) now opens the tab scrolled to
      this board, and the line is no longer listed again below the boards. Narrow to the project
      (or open its dashboard's Servers sub-tab): the board adds an issue table, needy ones first
      with a *new*, *back* or *rising* chip, *Events in 14d* and *Users in 14d* beside the issue's
      own *First seen*, and *N more* past ten. Hover *Fix*: its tip says it reads the
      latest event of the 5 worst issues from Sentry first, sending their ids and the token. Click it
      twice quickly: one *Reading the stack traces…* toast, then *Still reading the stack traces*,
      and one pane, whose prefilled brief gives each of those issues its
      exception (type and message), the project's own frames as `file:line in function`
      innermost last, how many other frames were left out, and nothing of the event's user, tags,
      request or variables; issues past the fifth say *only the 5 worst issues' are read*. It is
      not sent. Take the machine offline and click *Fix* again: the brief still opens, each issue
      saying *stack trace not read:* with curl's own reason. Tick the line on the Overview
      and hover *Brief 1 agent*: its tip says the same under that row. Press it: the pane's brief
      carries the same traces (or the same reason).
      No frame or message of a trace appears in `cc-maint`, `cc-maint-scan` or `episko.log`.
- [ ] **The keyboard survives a repaint.** Tab to a tick and press Space: focus stays on it. Tab
      to a host's *Check* and press Enter: when it turns to *checking…*, focus lands on what stands
      there rather than on nothing, and Tab carries on from there. Scroll a wide board sideways and
      let an answer land: it stays where you left it.

### The Atlas tab

Needs a project with a project-atlas capture (`atlas/.out`), at best one in a worktree as well.

- [ ] **The viewer comes up, on both platforms.** Open the project, then *Atlas*: the map with its
      pictures. On macOS this is the first thing to check: an empty frame means WKWebView refused
      `http://127.0.0.1` inside the app's page (docs/atlas.md, *Platforms*). Do it in the **bundled**
      app, not only in `tauri dev`, whose own page is http already.
- [ ] **The place stays.** Open a story, switch to *Overview* and back, visit a session and come back:
      the same story, and the frame does not flash. The tabs do not move when you click through them. Back and forward walk through the views, also with
      the mouse's side buttons and Alt+←/→ (not macOS) pressed inside the frame.
- [ ] **The tabs in a narrow window.** On *Atlas*, narrow the window: first the switch and the capture button fold,
      then tabs go into *1 more* and at last *Atlas* and an arrow stay. The menu lists every tab with the open one
      ticked, a second press closes it, and a red Maintenance count inside it shows as a dot.
- [ ] **Shortcuts work from inside.** Click into the map, then ⌘K, then Esc: the palette opens, takes
      the typing, and closes. Ctrl+Alt+← (⌘[ on macOS) goes back. Esc in the map closes what is open
      in the viewer first and leaves the dashboard after that.
- [ ] **The switch in the header.** Map, Screens, Stories, Changes: the mark slides, and the arrow keys
      work in the viewer right after the click. `/` finds a screen without clicking into it first.
- [ ] **Pages without a picture.** Open a screen large whose links lead to pages nobody captured, unfold
      *not captured* and press *Add … to the atlas*: a question names the pages, and only then an agent
      opens with a brief typed and not sent. Cancel starts nothing.
- [ ] **An agent shows something.** With Episko's tools on, ask a new session in a project with an atlas to
      show you a screen: a button with its note in the header, a mark on its row, a toast, and nothing
      opens. Press it: the atlas stands there, and *Back to the session* leads back.
      Ask for all changes against another branch: the button leads to *Changes* with that comparison set.
      In a project without an atlas the same request is answered with how to capture one.
- [ ] **A menu over the frame closes** when you click into the frame, also onto a *Live page*.
- [ ] **Colours.** The atlas wears the project's accent and follows when you change it in the project's
      menu. Press *Capture*, wait on *Overview* until it ends, go back: still Episko's colours.
      Narrow the window to 900 px and collapse the sidebar: nothing in the header wraps or is cut.
- [ ] **A project without an atlas** shows the offer beside the drawing, whose journey draws itself once.
      *Not for this project*: the tab goes, *Undo* brings it back, and so does *Project settings*.
- [ ] **Capture.** The camera starts the project's `atlas` task in a pane without leaving the tab,
      says *capturing* with the time (*starting* while the task's dependencies run), a double-click starts one run,
      and the new capture is on screen when it ends. On Windows, also while the
      viewer is open: the capture must not fail on a file in use.
- [ ] **Another checkout's capture.** With one checkout's capture on screen, capture in another worktree: the screen
      stays, a toast names the branch and folder, and *Show it* goes there. Quit and start Episko: the tab comes
      back with the checkout it showed last.
- [ ] **Compared with** the suggested capture, from the button's popover: *Changes* fills up and gets its number.
- [ ] **An earlier commit.** In the commit graph pick a branch's newest commit, *Atlas*, *What … changed*: a
      pane captures, `git status` and `git worktree list` stay as they were, and at the end the atlas shows
      *Changes*, or a toast offers it from another tab. Run the pane again: the same comparison. Commit
      to the branch and run it once more: the comparison with the new commit, and no *ended without a comparison*.
      The capture button never says *capture failed* over it, also when a journey broke off.
- [ ] **Two commits.** Capture, commit a change to a screen, capture again. In the graph both commits have a
      camera. Click one, Shift+click the other: the rows between are lit and *Atlas* offers *What changed from …
      to …* under *From the captures so far*. The atlas shows it within seconds, with both short shas above the
      list. Shift+↓ moves the end, a plain click ends it, and no text gets marked.
- [ ] **The Atlas menu in the graph.** A branch that is merged has no *What … changed* of its own. Press *Atlas*
      and at once Esc: the graph closes and no menu opens. Press it while more commits load: the menu opens.
- [ ] **The commits arrive.** Open the comparison of a branch while its pane still looks for the commits. When the
      pane is done, *Changes* names them without *Read the captures again*. A screen that several commits
      changed has a picture before and after each; N and P go through them.
- [ ] **Update with an agent**, *Set up with an agent* and ⌘K *Set up an atlas* on a project without one: the brief is typed
      and **not sent**.

### Sessions Episko doesn't own

- [ ] **An external session appears.** Start `claude` in a plain terminal; it shows in
      the sidebar within ~3s as a read-only mirror. Then `/clear` inside it and confirm
      it does **not** duplicate or vanish (pid-based filtering, not id-based).
- [ ] **↗ fronts its terminal.** macOS picks the exact *tab* (Terminal.app / iTerm2);
      Windows picks the *window*, so check it with two windows of one app open — two VS
      Code windows on different projects, or two Windows Terminal windows — and confirm
      the jump lands on the one running that session, not merely on the app. That
      tiebreak reads the window title, so it is the half no unit test can hold.

### Community integrations (OMP, OpenCode)

Needs `omp` (`bun install -g @oh-my-pi/pi-coding-agent`) and `opencode` (`npm i -g
opencode-ai`) on PATH, each with a model it can reach; a prompt or two spends that account's
tokens. episko-integrations' CI already ran both extensions inside the real CLIs, so what is
left is Episko's half: the launch, the bundled file, and the cockpit reading the events.

- [ ] **Both launch from the picker** and the inspector carries the dashed *community* chip,
      whose tooltip names the version from `src/providers/integrations.json`.
- [ ] **One prompt each drives the cockpit**: the glyph goes thinking → working → your turn,
      tool calls fill *Tools*, an edited file lands in the Context card, and context % and cost
      appear rather than `–`. Quitting the agent ends the pane.
- [ ] **OMP's permission mode reaches it.** Set *Permission mode · OMP* to *Yolo* in Settings › Launching and
      launch: OMP's own TUI must show that approval mode, since Episko only passes
      `--approval-mode`.

### Sync

Everything below the pairing form is driven by a live socket, so none of it has a test
that is not a mock. Stand a server up the way the ignored test does (`docs/sync.md` ›
*Running the server*: build `episko-server`, run it with `EPISKO_DB` on a throwaway file
and `EPISKO_BIND` on a spare port, `episko-server invite` for a code).

- [ ] **Pairing.** Settings › Sync: the address, the code and a name, then *Pair*. The form
      is replaced by the state box within a second or two: *In step*, the server's address,
      this machine's name beside its device id, and *Last exchange* counting up from
      "0s ago". A wrong code says so in red under the form and leaves it standing.
- [ ] **A change travels.** Flip any preference (the sort order is the cheapest). Open
      *What this machine sent* — a row with the stream and the key lands within a second,
      and the count in the summary moves. In step, the status bar shows no sync segment.
- [ ] **The server going away is said out loud.** Stop the server. The state box turns to
      *Reconnecting…* and, after two minutes without it, to *Unreachable* with a red
      **sync** badge in the top bar beside where the telemetry one appears. Start it
      again: the badge clears and *Last exchange* restarts, with no reload. While it is away the
      status bar's ⇅ segment reads *Reconnecting…* / *Unreachable*; once back in step it goes.
- [ ] **Forgetting.** *Forget this machine* asks first (red button), then the pairing form
      is back and the status bar shows no ⇅ segment. Every setting stays as it was.

### Updates and the preview channel

Every update check runs through `updates.rs` (docs/releases.md § Preview builds), so a
mistake here leaves everyone on this release unable to take the next one, and nothing after
the tag can test it. The switch is the one path that installs through it before then: it
needs a preview on `preview-build` newer than this build (push `preview` if there is none).

- [ ] **Into the preview.** *Settings › Updates › Preview*: a toast, then the footer's chip
      reads *switch to preview v…*. Take it: the confirm says what a preview is, the app
      restarts on the preview's version, and every setting reads as before.
- [ ] **Back to the release.** Change one setting in the preview (the sort order), then
      *Settings › Updates › Releases*: the chip reads *back to stable v…*, and taking it
      installs the latest release, whose first run asks *Settings from the preview* about
      exactly that one setting (a release before 0.40 cannot: install this build over it,
      and its first run asks instead). Either answer reloads with every session running.

### The page's address (Windows, the first release that has it)

- [ ] **Updating keeps everything.** Install the previous release, add a project and a note, then
      install this build over it. Both are still there, and `episko.log` says `store moved to
      http://episko.localhost`. A second start does not say it again.
- [ ] **Dictation names Episko.** Claude's dictation over a pane asks about
      `http://episko.localhost`.

### Code hosts (Forgejo, Gitea)

Needs a Forgejo you may write to; a throwaway container will do. Never a repository people use.

- [ ] A project whose `origin` is on a host Episko does not know says so on its dashboard. *Set it
      up* opens Settings › Code hosts with the address filled in; the token field is empty.
- [ ] *Save and check* with a token names the login, and the open dashboard turns into the full
      board **without a restart**. A wrong token shows its reason in red and keeps what you typed.
- [ ] An `http://` address asks first. *Cancel* saves nothing.
- [ ] A pull request with a failing status shows ✕ on its row, and the tooltip names the check. One
      where nothing ran shows no chip.
- [ ] On the review stage: the diff, the commits oldest first, a line comment, a submitted verdict
      and a merge all arrive on the host. No reply, resolve or draft button is drawn.
- [ ] *Forget* takes the board away again, and a GitHub project looks as it did all along.

### The proxy

Needs a local HTTP proxy that logs its requests (`tinyproxy`, `mitmdump`).

- [ ] Settings › Network: save its address, then *Test*. github.com answers *through the proxy*, and
      the log shows it.
- [ ] With it on, a **new** Claude session, a fetch over https, a fetch over ssh, the dashboard and
      the update check all show up in the log. Nothing for 127.0.0.1 does, and the session still has
      its phase, model and context.
- [ ] Sync reconnects on Save and stays in step.
- [ ] Stop the proxy: *Test*, fetch and the dashboard fail with a reason. Nothing gets through.
- [ ] Quit, break `proxy.json` in the app's config folder by hand, start again. A toast says nothing
      connects, and Settings › Network reads *Blocked* in red.
- [ ] A markdown file with a web image shows a link and the reason, with *Load images from the web* on.
- [ ] Back to *From the environment* and Save: everything connects as before.
- [ ] **Windows:** the same with Git Bash's curl on PATH, and a session in Windows Terminal.

### Handoff

Two machines paired to one server started with `EPISKO_HANDOFF=1` (docs/handoff.md), a
throwaway Claude session in a git project cloned on both, and a teammate's invite for the
second half. Watch the server's `handoffs` table with `sqlite3` beside it.

- [ ] **A send reaches the server.** *Send to…* on a live session: it stops, a brief is
      drafted, Send packs it, and the row reads *→ … · sending*, then *waiting*. The
      `handoffs` row says `offered`.
- [ ] **Self to a second machine.** The offer toasts on the other machine and appears as a
      ⇠ row under its project. Click it: brief, code and *Resume it in* are filled in.
      *Resume here* shows the download, then the session resumes in a new tab (a new
      worktree when the code travelled) and picks up the conversation. The sender's row
      becomes *handed to …* and its transcript is gone from `~/.claude/projects`.
- [ ] **Teammate.** The same to another user: each of their machines lists it; the one that
      takes it resumes, the others say *taken on …* and drop the row once it is done.
- [ ] **Memories.** In a project with saved memories, the teammate send lists only project and
      reference ones, unticked, the brief's suggestions marked. Tick one: the recipient's sheet
      lists it ticked, and after *Resume here* it sits in the recipient's
      `~/.claude/projects/<main checkout>/memory/` without an `originSessionId` and with a new
      `MEMORY.md` line. A memory of that name already there is kept, and a toast says so.
- [ ] **Memory stream.** A server with `EPISKO_MEMORY=1`, two machines of yours, Settings › Sync ›
      *Claude's memory* on both. Edit a memory on one and focus the other: it lands in the same
      project's `memory/` folder (and in a worktree's, keyed by the main checkout) with a
      `MEMORY.md` line. Delete it on the first: it goes on the second. Edit it on the second
      without focusing the first, then change it from the first: the second's edit survives
      and wins. A teammate's machine never receives any of it.
- [ ] **Decline.** *Decline* on the recipient: the sender toasts that it was declined and
      the session is an ordinary shelved row again, resumable.
- [ ] **Take back.** ↶ on the sender while *waiting*: the recipient's row disappears.
- [ ] **Give back.** *Resume here*, then *Give back* while it downloads: the sender has it
      again and nothing landed on the recipient (no worktree, no transcript).
- [ ] **Not cloned here.** A project the recipient never cloned goes in the *Incoming*
      strip; *Resume here* stays greyed until *Choose a folder…* names a clone of it.
- [ ] **TTL.** A server with `EPISKO_HANDOFF_TTL_HOURS=1`: an offer nobody takes comes back
      to the sender within the hour and ten minutes the sweep allows.
- [ ] **Server off mid-offer.** Stop the server with an offer *waiting*: the sender's row
      reads *outcome unknown* and stays locked. Restart it without `EPISKO_HANDOFF`: the
      row becomes *back from …?* and ⟲ asks before it resumes.

### The OS edge

- [ ] **Tray** mirrors the fleet; picking a session brings it to the stage.
- [ ] **Quit guard** warns about live sessions.
- [ ] **Caffeinate** asserts and releases (the icon reads armed vs asserting).
- [ ] **The window survives a resize** — panes refit, no stuck scrollback.
- [ ] **Settings › Privacy** (macOS): the status line matches reality, *Open System
      Settings…* lands on Full Disk Access, and *Scan the last day* returns rows naming
      binaries. `tccutil` is the one action that changes system state — run it last, and
      expect the next session that reaches to raise a dialog again.
- [ ] **Settings is one page.** ⌘, opens it with the search focused; typing `ghostty` keeps
      one section and the rail counts it, `@changed` lists only what differs from its default
      and ⟲ on such a row puts it back, a click on *Attention* in the rail lights that entry
      and scrolls to it, and Esc clears the box before it closes the window. The shortcut
      sheet's quick open lands lit on *Keyboard shortcuts*; *Usage & spend* in the rail opens
      its own window; ⌘K with a setting's name offers *Setting · …* and lands on the row.
- [ ] **What's new shows the release's settings.** Its entry lists *New settings*; a name
      lands lit on that row, and *All … in Settings* opens Settings searched on
      `@since:<version>` with just those rows. A release with no new setting shows no block.
- [ ] **Project settings.** On a project's dashboard, the ⚙ chip at the end of *Set up for*
      opens its panel, and so does *Project settings…* in the project menu. Set the permission
      mode to Plan: the row gets the accent bar and reads *Plan here; Settings says …*. ⌘N on
      that project then shows the Plan chip, and a session started there opens in plan mode.
      Settings › Launching names the project under Permission mode, and clicking the name
      returns to its panel. ⟲ on the row clears the override and the chip goes away. Turn
      auto-fetch Off here and confirm the git card on that project stops fetching while other
      projects keep going.

### The title bar, which is the header (no native one behind it)

Nothing here has automated cover: the frame is drawn by the OS on one side and by
`#winCtl` on the other, and each platform only ever sees its own half.

- [ ] **There is one bar, not two**, and the window still moves: drag the header
      (its background, the logo, the empty space around ⌘K) and the window follows;
      double-clicking it maximizes. **⌘K still opens on a single click** — the search
      bar opts out of the drag region, and a regression there is silent.
- [ ] **The search field is the Fleet agent's door.** Its icon is the bot, the placeholder
      reads *Ask Episko or search…*, and one click still opens the palette. The dot: none
      with no Fleet agent and nothing new; amber while the Fleet agent works; green after
      any session finishes and before you open the palette or that session; pink while a
      cleanup waits or the Fleet agent asks a permission. It never pulses.
- [ ] **The empty palette opens on the fleet**: its row says how many projects it sees (with
      the Fleet agent running: its agent, context and cost too), its last answer shows once it
      has said something, *Open the Fleet agent* focuses or starts it, and *What is still
      open?* types the question into its prompt without sending it, with none running too.
      Typing anything swaps all of it for results.
- [ ] **The door picks the Fleet agent back up**: quit with it open, start Episko, click
      *Open the Fleet agent*: its last conversation resumes rather than a new one. On Windows
      with Claude installed through npm, *What is still open?* with none running starts it
      and types the question; no "script shim" error.
- [ ] **One Fleet agent at a time.** With one that has answered something, press *New conversation*
      in the empty ⌘K, then *+ Session* with the Fleet agent on the stage: each time an empty one
      takes the stage and the old one is under *Shelved*; on one never asked anything, nothing new
      starts. Resume a shelved Fleet conversation, from ⌘K and from History: it swaps in. While
      the running one works, each of these asks first, and *Keep it running* changes nothing.
      Then reload the webview (Ctrl+R) and press *New conversation*: the old one is on the shelf,
      not gone. `/exit` the Fleet agent and press the door: the same conversation comes back.
- [ ] **An agent's question leaves your typing alone.** Ask the Fleet agent to change a setting,
      then keep typing and pressing Enter in another pane until the dialog opens: nothing is
      confirmed, Enter does nothing until you press Tab, and Esc keeps the old value.
- [ ] **No Fleet row in the sidebar**: start the Fleet agent; the sidebar, ⌘1-9 and the tray
      leave it out, ⌘K's Sessions group, the dashboard's *Fleet agent* and its *Live now*
      list still reach it.
- [ ] **A cleanup put aside comes back**: have the Fleet agent propose one, press *Later*;
      the dot turns pink and the palette's *Cleanup is waiting for you* reopens the same
      sheet. Close one of the sessions it names before you reopen it: that row now says why
      it can't. *Keep all* answers it and the dot clears; so does closing the Fleet agent.
      Leave a sheet open, start a turn in a session it would close, then confirm: nothing closes,
      the row says it works now, and a second click carries it out.
- [ ] **The Fleet agent says what it does not know.** With Maintenance on and one project never
      checked, ask it *which projects have security issues?*: it answers from `maint_status`, names the
      project never checked as unknown, and no check starts (the board's times stay).
- [ ] **It proposes agents, you start them.** Ask it to fix what Maintenance found: the sheet lists each
      finding with its reason and branch, a finding whose branch has an agent at work cannot be ticked
      and says why. Untick one and start: the rest tile with their briefs typed and nothing sent, and its
      answer lists the session ids without calling anything fixed. Propose again and press *Later*: the
      dot turns pink, the palette's *Agents for Maintenance are waiting for you* brings it back, and a
      cleanup proposed meanwhile is refused. An errors row says its stack traces are read first.
- [ ] **It proposes a check, you decide.** Ask it to check every project, then decline: nothing runs and
      it says so. Ask about a CVE and say yes: the question names the id and who receives it, and the
      answer gives each project's verdict. Ask for a project with Maintenance switched off: it is refused
      without a question. Ask for the npm audit of one project: the question says it runs in its folder.
- [ ] **A project's agent sees its own project.** In a project's session (with *Let agents run tasks
      through Episko* on), ask for the Maintenance state of another project: it gets only its own.
- [ ] **The palette offers it only when there is something.** With Maintenance on and a red or amber
      finding, the empty palette has *Fix what Maintenance found*, typed and not sent. With Maintenance
      off, or nothing found, the row is gone.
- [ ] **The Fleet agent asks before it changes a setting.** Tell it *sort the sidebar by
      attention*: a dialog asks *The Fleet agent wants to change Sort: Manual → Attention*.
      *Keep it*: nothing changes and it reports that you declined. Ask again and *Change it*: the
      sidebar re-sorts, the toast offers *Undo*, and it reports the change applied. Ask it to turn
      on *Let agents start sessions of their own* or switch the permission mode: no dialog, and it
      answers that this setting is not one an agent may change. A made-up key is answered with the
      list of settings it may change.
- [ ] **Windows:** minimize / maximize / close all work from the header, the middle
      glyph flips to the restore pair when maximized **and back** (also after Win+↑
      and a snap, which don't go through our button), and ✕ still raises the quit
      guard rather than killing live sessions. Then **resize from every edge and
      corner** and drag the window to a screen edge to snap — an undecorated window
      resizes through a child window tauri only attaches at creation, so this is what
      catches it having been lost.
- [ ] **macOS:** the traffic lights sit in the header, vertically centred, without
      overlapping the logo — and all three work, the green one included (both zoom
      and, held, fullscreen). In fullscreen the header must close the gap they leave.

### Logs, after all of the above

- [ ] `episko.log` ends with `exit · clean shutdown`. A log that just stops is
      evidence of an abnormal termination, and `panic.log` next to it is the only trace
      of a panic that unwound cleanly out of `main`.
- [ ] The debug snapshot is current. It is written **compact** and only when the state
      changed, plus a 60s heartbeat — so a `generatedAt` older than ~60s means the
      frontend stopped flushing, not that nothing happened.

| | macOS | Windows |
| --- | --- | --- |
| debug snapshot | `$TMPDIR/cc-launcher/episko-debug.json` | `%TEMP%\cc-launcher\episko-debug.json` |
| rolling log | `~/Library/Logs/io.respeak.episko/episko.log` | `%LOCALAPPDATA%\io.respeak.episko\logs\episko.log` |

---

## Cutting it

**The order matters, and it is not the obvious one.** `changelog release` closes
`## Unreleased` into a version section and opens a fresh empty one — which is exactly
what the `dev → main` gate refuses. So the roll cannot happen on the branch the pull
request is cut from, and every release since 0.13.x has done it on `main` afterwards
(`d673829`, `4cdf601`, `105d069` — each three files, on main, after the merge commit).

```sh
# 1. on dev: `## Unreleased` is FULL. Open the PR and let CI read it.
gh pr create --base main --head dev --title "release: 0.14.0"
gh pr merge <n> --merge            # a merge commit, not a squash

# 2. on main, after the merge — the roll and the version bump are one commit
git checkout main && git pull --ff-only
pnpm changelog release 0.14.0      # then re-read it: it does NOT write the lede
$EDITOR CHANGELOG.md               # add the one-line lede under the heading
#   …and bump `version` in package.json AND src-tauri/tauri.conf.json to match
git commit -am "release: 0.14.0" && git push origin main

# 3. the tag, from main
git tag v0.14.0 && git push origin v0.14.0

# 4. put main back into dev, or the next release ships these notes twice
git checkout dev && git merge --ff-only main && git push origin dev
```

**Step 4 is not tidying.** The merge leaves `main` with the entries rolled into a
version section and `dev` still holding the same entries under `## Unreleased`, so the
*next* dev → main PR re-proposes all of them and the release after that ships the
section twice. `dev` is a strict ancestor of `main` at this point, so it fast-forwards.
Afterwards `changelog check` fails on `dev` — correct, and not a problem: that gate only
runs on a pull request onto `main`, and the first entry of the next release clears it.

**The lede is worth the extra minute.** `changelog release` writes only the heading;
*What's new* renders the line under it as the release's headline, and `release.yml`
lifts the whole section into the GitHub release body. A section with no entries **and**
no lede is dropped at parse time, so a botched roll ships a release describing nothing.
Check it before tagging: `node scripts/changelog.mjs section 0.14.0 | head -3`.

`release.yml` builds both platforms against that tag, and both jobs append to the one
GitHub Release: macOS `aarch64` produces the `.dmg` + the updater artifact, Windows
x64 the NSIS `.exe` and `.msi`. The minisign key signs the updater artifacts on both;
**OS code-signing is separate** — macOS is signed with a Developer ID and notarized, and
Windows is signed through Azure Trusted Signing. Both are gated on their CI secrets;
without them, macOS builds are ad-hoc signed and Windows builds unsigned (see
`src-tauri/SIGNING.md`).

Install instructions are embedded in the release body by the workflow, because GitHub
cannot pin a release and "always in the newest one" is the equivalent.

## After tagging

- [ ] Both matrix jobs green, and **both platforms' assets** on the release — a
      partial matrix leaves a release that only some users can install.
- [ ] `latest.json` is present and lists both platforms, or the in-app updater offers
      nothing.
- [ ] **The updater actually updates.** Install the *previous* version, launch it, and
      take the update. This is the one step that cannot be checked before tagging, and
      the one whose failure is silently permanent for everyone already installed.
      Take it with two agent sessions open and one shelved: after the restart the two
      come back by themselves (toast *Resumed 2 sessions…*) and the shelved one stays a row.
- [ ] The downloaded installers open: on macOS with no quarantine warning, on Windows
      directly or, if SmartScreen warns, through **More info → Run anyway**.
- [ ] **episko.dev shows the new version.** `site.yml` deploys it, chained off
      `release.yml` finishing — *not* off the release being published, because
      tauri-action creates that with `GITHUB_TOKEN` and GitHub will not start a
      workflow from an event that token raised. It fired for none of v0.10.0 … v0.11.1
      for exactly that reason, so if the chain ever goes quiet again, the fallback is
      `gh workflow run site.yml -f version=<x.y.z>`. The page fetches nothing at
      runtime: the version, the download links and the release cards are baked in by
      that run, so a stale deploy shows on the page itself:
      `curl -s https://episko.dev | grep -o 'data-ver>v[0-9.]*'`.
