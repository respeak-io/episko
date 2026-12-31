# CLAUDE.md

Episko is a Tauri v2 desktop app (Rust backend + vanilla-TS frontend) that launches and manages many coding-agent sessions at once, each in its own PTY, and streams provider capabilities (status, context, usage, approvals) back into the app. Claude Code, Codex and Antigravity CLI are integrated providers; other discovered CLIs get a terminal-only adapter. macOS-first; an early spike.

**Where the rest lives.** This file holds only what applies to almost any change.
- `src/CLAUDE.md` and `src-tauri/CLAUDE.md` hold the module maps and each side's conventions. They load once you touch a file there.
- `.claude/rules/*.md` hold the invariants of one area (terminal, phases, servers, git, diff, keys, storage, …). Each loads when you read or edit a file it names.
- `docs/` holds the design notes, one per area (index below). **Read the matching doc before working on an area.**
- **Trust the code over the docs** when they disagree, and fix the doc in the same commit. A rule belongs in the narrowest of these places that covers every file it constrains.

## Commands

```sh
pnpm install            # first time
pnpm tauri dev          # run the app (Vite on fixed port 1420)
pnpm tauri build        # production bundle
pnpm build              # typechecks BOTH tsconfigs + vite build (the beforeBuildCommand)
pnpm exec tsc --noEmit                         # typecheck src/
pnpm exec tsc -p tsconfig.test.json --noEmit   # typecheck test/
pnpm test               # vitest (test/*.test.ts)
pnpm coverage           # same suites with v8 coverage
```

Rust, from `src-tauri/`: `cargo check`, `cargo test`, `cargo clippy --all-targets`. **Clippy is a CI gate** (`-- -D warnings`, both OSes). Run every gate locally before pushing, on CI's toolchains (`stable` Rust after `rustup update stable`, the `.nvmrc` Node): all three suites have gone red in CI only because a check was never run locally.

- **`pnpm`, never npm** (CI uses `--frozen-lockfile`).
- Half the Rust is `cfg`-gated per platform and invisible to any one machine. The **cfg-flip trick** type-checks the other half (docs/testing.md); commit your real changes first.

## Testing

**Unit-only, no end-to-end harness**: ~3000 vitest + ~600 cargo tests in CI on both OSes, and strict `tsc` is the linter. Render, view and DOM-owning modules are untested by design; **`RELEASE.md` holds the manual checklist**. Coverage has no gate, deliberately (docs/testing.md).

- **`test/` has a second tsconfig, and the split is load-bearing.** `tsconfig.json` keeps `"types": []` so `src/` (bundled for a webview) never sees `@types/node`: without it TypeScript auto-loads every `@types` package and `process.env` compiles. `tsconfig.test.json` adds `node` and `vite/client`. `pnpm build` gates both.
- **Contract tests parse source rather than call it**, because these joins broke silently in production before:
  - `dispatch.test.ts`: every `[data-*]` branch's attribute is in the dispatcher's `closest()` selector, and vice versa.
  - `ipc.test.ts`: an `invoke("x", {…})` passes exactly what `fn x` declares.
  - `tour.test.ts`: tour anchors exist in `index.html`, the rail legend matches `GLYPH`/`GCLASS`, named Settings tabs exist.
  - `health.test.ts`: `isSourcePath` vs `is_code_file`.
  - `comments.test.ts`: the comment gate below.
  - `sync.test.ts`: every `cc-` key is classified.
  - `maintsources.test.ts`: Maintenance's TS and Rust halves.
- Rust tests are in-file `#[cfg(test)] mod tests`. **Never build a test's temp path by hand**: use `testutil::scratch_dir` (macOS symlinks and Windows 8.3 names; docs/testing.md).

## Comments

A comment says what the code cannot: a non-obvious *why*, an invariant, or where the full story lives (`docs/`, the CHANGELOG, `git log -S`). It never restates the code, narrates the bug that shipped, or runs to a paragraph: **one or two lines, five at most**. Anything longer is a `docs/` entry with a one-line pointer. `test/comments.test.ts` gates block length and density (0.3 comment lines per code line plus a small allowance). The same rule holds for this file and `.claude/rules/`: a rule, its reason in a clause, a pointer.

## Claude's core mechanism: per-launch instrumentation

On every launch `write_instrument_settings` writes a throwaway `--settings` file (`$TMPDIR/cc-launcher/instrument-<uuid>.json`) with a `statusLine` command and hooks for the whole session lifecycle. Each POSTs its JSON to a **localhost `tiny_http` server** bound at startup, and Claude runs as `claude --session-id <uuid> --settings <file>`. Every event carries our id before any output appears; nothing in `~/.claude` is mutated and no transcript is parsed for live state.

**Route by the stable launch id, never Claude's runtime `session_id`**, which changes on `/clear`, `/compact` and `/resume`. Every POST is tagged (`X-CC-Session`, or `?sid=` on the blocking permission hook) and the server forces it onto the payload. The constraints on this code (stripped PATH, the statusLine parsing in both Git Bash and PowerShell, the blocking `PermissionRequest`, the same-port supervisor) are in `.claude/rules/telemetry.md`.

## App-wide rules

- **Episko writes almost nothing outside its own storage.** In a user's repo, only `.episko/{tasks.toml,episko.toml,notes.toml,digest.md}`. Writes go through `toml_edit` read-modify-write, and Episko asks before creating a new committable file. Inside `~/.claude`:
  - *Move session* moves a transcript.
  - Handoff files a received transcript and its ticked memories (never overwriting) and archives the sender's transcript, both after the server's `done`.
  - The memory stream writes under `<project>/memory/`, replacing only the copy last agreed and only appending to `MEMORY.md`.

  Everything else is `localStorage` and the app dirs; Maintenance's ssh writes nothing under `~/.ssh`.
- **Episko presses Enter for you in exactly two places**:
  - `tickRevive` (`actions.ts`, rules in `revive.ts`) brings back a turn the API killed.
  - The Dependencies **dispatch**, whose sheet holds the whole editable brief. Its `\r` is a separate `write_pty`, a beat later.

  Everything else that puts text in a terminal prefills and stops, because a human reads it first. Paging keys, headless briefs, `start_session` (argv at spawn, or a Codex child's first `turn/start`) and `ask_session` (a headless fork) type nothing into a pane, so they are no exception.
- **Every yes/no question goes through `ask` in `confirm.ts`**, never a native dialog (`test/confirm.test.ts`). `kind` picks the button colour (`warning`/`error` red). The message is plain text read by `dialogBody`. A second question queues. The OS file picker (`open`) is the one native dialog left.
- **A `[data-*]` branch is only reachable if its attribute is also in the dispatcher's `closest()` selector.** `tsc` and every unit test stay green when it is not; `test/dispatch.test.ts` checks both directions.
- **No tooltip is drawn by the browser.** `wireTips` (./dom) moves `title` into `data-tip` on hover, so write `title=` but never read it back from the DOM (docs/native-ui.md).
- **A code host is reached through its trait (`codehost.rs`) and described by its `caps`.** Shared code never asks which host it is; a new one is an adapter behind `forge_for`. Only an `origin` that matches a host the user configured ever uses a token, and no committed file may name one (docs/forges.md).
- **Every way onto the network goes through `proxy.rs`**: `net_command` for a child, `http_client`, `api_route` or `dial` for our own. `sys_command` is for children that stay on the machine. A setting that cannot be read blocks, never a direct connection (docs/network.md).
- **A sound is raised, never decided at the call site**: always call `playSound(ev)`; a second "are sounds on?" test is a switch that turns half the feature off (docs/sounds.md).
- **`Sess.kind` is product shape (`agent | shell | task`), not vendor**; use `isClaude` only where Claude's protocol matters (`.claude/rules/providers.md`).
- **A path has ONE spelling, precomposed (NFC)**: `nfcPath` on everything entering from the OS. The macOS folder dialog hands back decomposed `ö`, and Claude files transcripts under the precomposed slug.
- **Persistence is `cc-`-prefixed `localStorage`**; a new key needs `SYNC_KEYS` and a ./channel list, and every read narrows (`.claude/rules/storage.md`).
- **Event wiring**: `listen("pty-output" | "pty-exit" | "telemetry" | "permission" | "agent-event" | "mcp-call" | "pane-ended" | "sync-event" | "propose-step" | "ask-text" | "tray-select")` at the bottom of `main.ts`.
- **Debug**: 🐞 console (`dlog()`, `dbgSnapshot()`) for now, the rolling `episko.log` for history (`.claude/rules/perf.md`).

## Deep dives (`docs/`)

- `testing.md`: the gates, the cfg-flip trick, coverage caveats, fixture paths.
- `architecture.md`: disk-I/O accounting, `innerHTML` guards, the needs-you stamps, the WebGL pool, keystrokes, `StopFailure`, storage cadences, logging, the plan-limit probe.
- `sessions.md`: launch engines, permission modes, back/forward, split shells, external sessions, restore (`resumeId`, `costDelta`), History, shelving, revive, closing a pane.
- `providers.md` / `agent-protocol.md`: the provider contract; how community agents report (vendored, never hand-edited).
- `tasks.md`: runnables. Discovery never executes the project; `dependsOn` is memoised.
- `worktrees.md`: project groups, the worktree roster, removal, drift, the Branches view.
- `atlas.md`: the Atlas tab: project-atlas's viewer in a frame, its server, its messages.
- `dashboard.md`, `commit-graph.md`, `explorer.md`, `review.md`: the project pane and its surfaces.
- `dependencies.md`, `maintenance.md`: dependency work and the Maintenance view.
- `forges.md`, `network.md`: GitHub and Forgejo behind three traits; the one proxy and what it cannot reach.
- `stack.md`: dev stacks, servers, process trees.
- `mcp.md`: the Episko MCP server in a Claude pane, sessions an agent starts, the fleet session.
- `headless.md`: Episko's own LLM jobs (ask, fork-ask, read agent), their backends and invariants.
- `ask.md`: Ask Episko in the palette: the bundled docs index, the answer, the offers and their allowlists.
- `handoff.md`, `sync.md`, `accounts.md`: moving sessions between machines, the sync server, setup-token accounts.
- `setup.md`: the first-run setup and the login checks.
- `native-ui.md`, `tour.md`, `settings.md`, `markdown.md`, `sounds.md`, `macos-access.md`: UI chrome and smaller features.
- `releases.md`: CHANGELOG's three consumers, preview builds.
- `userdocs/` is user documentation in Recap's format: images as `media/<file>` only; `test/userdocs.test.ts` holds it to the app.

## Scope

macOS-first assumptions remain in the window/terminal layer (`osascript`, `open -a`, external-terminal engines). Windows has a working embedded-only port (PowerShell/`curl.exe` hook variants behind `#[cfg(windows)]`); Linux is unported but the non-`ps` paths are OS-agnostic. **`SPIKE.md` is a historical record**: don't consult it or edit it; `README.md` is current.
