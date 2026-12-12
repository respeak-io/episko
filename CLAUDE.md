# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Episko is a Tauri v2 desktop app (Rust backend + vanilla-TS frontend) that launches and manages many coding-agent sessions at once (each in its own PTY) and streams provider capabilities such as status, context, usage and approvals back into the app. Claude Code, Codex and Antigravity CLI are integrated providers; the remaining discovered CLIs use a terminal-only adapter. macOS-first; still an early spike.

**The deep design notes live in `docs/`, one file per area, indexed at the bottom of this file. Read the matching doc before working on an area.** This file keeps the commands, the module maps, and the invariants that apply to almost any change.

## Commands

```sh
pnpm install            # first time
pnpm tauri dev      # run the app (Tauri + Vite dev server on fixed port 1420)
pnpm tauri build    # production bundle
pnpm build          # typechecks BOTH projects + vite build (frontend only; the beforeBuildCommand)
pnpm exec tsc --noEmit       # typecheck src/ only (tsconfig is noEmit)
pnpm exec tsc -p tsconfig.test.json --noEmit   # typecheck test/ (the other half)
pnpm test               # vitest: frontend unit tests (test/*.test.ts)
pnpm coverage           # the same suites with v8 coverage
```

Rust backend (run from `src-tauri/`): `cargo check`, `cargo test`, `cargo build`, `cargo clippy --all-targets`. **Clippy is a CI gate** (`-- -D warnings`, both OSes). Run `rustup component add clippy` first, then run every gate above locally before pushing, on the toolchains CI uses (`stable` Rust, the `.nvmrc` Node via `nvm use`). All three suites have gone red in CI for exactly one reason: the check was never run locally.

- **Package manager: `pnpm`**, never npm (`pnpm-lock.yaml`; `packageManager` pins the version; CI uses `--frozen-lockfile`).
- Half the Rust is platform-`cfg`-gated and invisible to any one machine. The **cfg-flip trick** type-checks the other half; see `docs/testing.md` for the procedure and its limits, and commit your real changes before running it.
- **Never build a test's temp path by hand.** `testutil::scratch_dir` resolves before it returns so fixtures compare like with like; `env::temp_dir()` is a symlink on macOS and an 8.3 short name on the Windows runner (`docs/testing.md`).

## Testing

**Unit-only: there is no end-to-end harness**, though the suites are substantial: roughly 3000 vitest + 600 cargo tests, run in CI on both OSes; `tsc` (strict) is the real linter. The render, view and DOM-owning modules on both sides are untested by design, since anything touching the DOM, PTYs or live telemetry is verified by running the app, and **`RELEASE.md` holds that manual checklist** plus the tag/verify steps. Coverage is a yardstick with no gate on it, deliberately (`docs/testing.md` for the numbers and the vitest reporter trap).

- **vitest runs in the `node` environment**: no module a test can reach may touch a browser global at module scope: `document`, `window`, *or* `navigator`. Platform predicates live in `dom.ts` (`IS_MAC`, `IS_WIN`) behind a `typeof navigator` guard; import those.
- **`test/` is typechecked by a SECOND tsconfig, and the split is load-bearing.** The suites
  need `@types/node` (the contract tests parse source with `node:fs`); `src/` must never
  have it, because it is bundled for a webview and the only thing stopping a `process.env`
  from compiling there is that node's globals are absent. So `tsconfig.json` keeps
  `"types": []` — **without it TypeScript auto-loads every package under `node_modules/@types`
  and that guard silently dies the moment anything adds `@types/node`** — and
  `tsconfig.test.json` extends it with `types: ["node", "vite/client"]` and an ES2022 lib.
  `pnpm build` runs both, so CI gates both. src files are compiled under each project, but
  only the base one gates them, which is what keeps the guard real. Tests went unchecked
  until 0.22.0 and had drifted: a `Sess` fixture still carried a field deleted two PRs
  earlier, and two `HistEntry` fixtures were missing a required one.
- Seven **contract tests parse source rather than call it**: `dispatch.test.ts` (a `[data-*]` branch is unreachable unless its attribute is in the dispatcher's `closest()` selector), `ipc.test.ts` (an `invoke("x", {…})` must pass exactly the arguments `#[tauri::command] fn x` declares, since Tauri rejects the whole invoke on one missing key) and `tour.test.ts` (a tour step's anchor must resolve in `index.html`, the rail legend it teaches must match `GLYPH`/`GCLASS`, and a card that says *Settings › Sounds* must name a tab `settings.ts` ships). The first two joins had silently broken in production before the tests existed; the third is the same shape. The fourth, `health.test.ts`, holds `isSourcePath` against `is_code_file` in `health.rs` — health.rs's own doc comment says the two lists must stay in step, and a comment is exactly as strong as whoever reads it; when they drifted, CSS files were measured and then silently never chipped. The fifth, `comments.test.ts`, is the comment gate (§ Comments). The sixth, `sync.test.ts`, fails when a `cc-` key is left unclassified or when `sync.ts` could read anything but what it is handed. The seventh, `maintsources.test.ts`, holds Maintenance's two halves together: the manifest's source ids to `SOURCES` in `maint.rs`, `MAINT_CAPS`, the facets, the cost classes and the wire enums (`CiStatus`, `Severity`, `AdvisoryKind`, `DeployState`, `EnvTier`, `ForgeBy`) to their Rust twins, and the maint modules to naming no vendor the manifest or `ForgeKind` knows.
- Rust tests are in-file `#[cfg(test)] mod tests`, several driving real `git` or the real `tiny_http` server; there is deliberately no `src-tauri/tests/` dir. Two `#[ignore]`d tests run against the real `claude` CLI via `cargo test -- --ignored`, which is a `RELEASE.md` step rather than a CI one.

## Comments

A comment says what the code cannot: a non-obvious *why*, an invariant to keep, or where the full story lives (`docs/`, the CHANGELOG, `git log -S`). It never restates the code, narrates the bug that shipped, or runs to a paragraph: **one or two lines, five at the very most**. A rule that needs more is a `docs/` entry with a one-line pointer in the code. `test/comments.test.ts` gates every source file on block length and density (0.3 comment lines per code line plus a small allowance), so a comment that outgrows this fails CI rather than a review. The 2026-09 sweep took the repo from 0.52 to 0.15; don't grow it back.

## Claude's core mechanism: per-launch instrumentation

This is the one idea that makes the whole app work; everything else hangs off it.

On every launch, the Rust backend (`write_instrument_settings`) generates a throwaway `--settings` file at `$TMPDIR/cc-launcher/instrument-<uuid>.json` containing a `statusLine` command and `hooks` for the full session lifecycle. Each hook/statusLine is a shell command that POSTs its JSON payload to a **localhost `tiny_http` server the app bound to an ephemeral port at startup**. Claude is then spawned as `claude --session-id <uuid> --settings <file>`, so:

- Every event carries the `session_id` we chose, letting the frontend route it to the right pane **before any output appears**.
- No global `~/.claude` mutation and no transcript-file parsing, so instrumentation is entirely per-launch and disappears with the temp file.

**Route by the stable launch id, never Claude's runtime `session_id`.** Claude mints a *new* `session_id` on `/clear`, `/compact` and `/resume`, so the payload's `session_id` drifts away from the uuid we launched with, after which telemetry would route to nothing (inspector freezes) and the `SessionEnd` fired at the rotation would leave the pane showing the "ended" `·` glyph while the process runs on. So every hook/statusLine POST is tagged with our stable uuid via an **`X-CC-Session` header** (and the blocking permission hook via **`?sid=`**, since it's `type:"http"` with no shell to add a header). `run_telemetry_server` reads that and *forces* it onto the payload's `session_id` before emitting. As a backstop, the frontend un-ends any session that keeps receiving statusLines (a statusLine only fires from a live REPL).

Three hard constraints shape this code:

- **Claude runs hooks/statusLine with a stripped PATH.** Generated commands use absolute `/usr/bin/curl` and `/bin/cat`, never bare `curl`. Likewise `resolve_claude()` probes known install locations (and falls back to the login shell) and `augmented_path()` rebuilds a usable PATH, because a GUI app launched from Finder also gets a stripped PATH.
- **The hooks run no shell; the statusLine cannot avoid one.** A command hook takes an **exec form** (`command` plus an `args` array, each element delivered verbatim), so the hooks spawn `curl` and nothing else (the shell form it replaced paid a PowerShell launch per hook event). The statusLine gets no such escape: Claude Code defines neither `args` nor `shell` for it and routes it through **Git Bash whenever Git Bash is installed** (else PowerShell), so that one command must parse in *either* shell: no `&` call operator, no `$null`, no `Write-Output`, and forward slashes. Get that wrong and there is no error, just every figure the statusLine carries (model, context %, cost, duration, **the rate limits**) gone at once while the hooks keep phases flowing. That shipped once.
  **Neither half can be checked by reading the generated JSON** (such a test agrees with our intent, and the intent was the bug), so both are *executed* against a mock server for no tokens: `statusline_command_posts_from_every_shell_claude_might_pick` and `hook_exec_form_posts_without_any_shell`, guarding opposite hazards (a shell may not *parse* the string; with no shell nothing strips quotes, so shell-style quoting reaches curl verbatim). Both failures are silent (`-s` + `async`).
- **`PermissionRequest` is a *blocking* `type:"http"` hook**, unlike the other events (`"async": true`, fire-and-forget). The telemetry server holds that request open in `AppState.pending`, emits a `permission` event to the UI, and only responds when `resolve_permission` is called with allow/deny/terminal. Do not make it async or respond early, or Claude will hang or lose the decision.
- **The server must be supervised, and it must come back on the SAME port.** `tiny_http`'s accept thread `break`s out of its loop on *any* `accept()` error, and `IncomingRequests::next()` is `self.server.recv().ok()` — so one `Err` becomes a `None` that ends the `for` loop, drops the `Server` and closes the socket. One `ECONNABORTED` did exactly that after six days of uptime and it stayed dead for fourteen hours: `AppState.port` still held the number, so every session launched afterwards got an instrument file pointing at a closed socket and sat at `idle` with no model, context, files or tools. Nothing anywhere said so — the hooks are `async` and everything uses `curl -s`. So `run_telemetry_server` is wrapped in **`serve_telemetry`**, which re-binds and re-binds *that port*: an instrument file is written at launch and never revisited, so reclaiming the number revives every running pane on its next statusLine, while a fresh port would only help future launches (it takes one only after the ladder has run out — `REBIND_GIVE_UP = 8` attempts, so ~two minutes of failures — and then updates the now-**`AtomicU16`** `AppState.port`). Re-binding **must sleep first** — `tiny_http`'s `Drop` pokes its accept thread but never joins it, so the old listener is briefly still bound and `SO_REUSEADDR` does not help against a *listening* socket. Both transitions emit `telemetry-health`, which raises the top bar's red badge; a fleet nobody can hear must never look like a quiet one.

## Backend (`src-tauri/src/`): forty-one modules

`main.rs` only calls `episko_lib::run()`. `lib.rs` is the **bootstrap**; the backend logic is the forty modules under it. Dependencies point downward, `platform.rs` at the bottom. Rust tests are in-file `#[cfg(test)] mod tests`, next to their subject.

| Module | What |
| --- | --- |
| `lib.rs` | `run()`, `AppState`/`Session`, the window (see docs/native-ui.md), the tray mirror, the panic hook, `write_debug_file`/`log_frontend`, `confirm_quit`, and the `invoke_handler!` list |
| `git.rs` | worktrees, branches (local **and** remote-only, each with its standing and author), the working-set diff, the paged commit graph, the toolbar's fetch/pull/push, the review overlay's commit/stash/discard, commit info, the branch sweeps (`sweep_branches`, `delete_remote_branches`), and Maintenance's readers (`hygiene`, `release_facts`, `deploy_lag`, measured against `maint_trunk`, and `tag_refs` with `newest_tag`/`tag_at`) |
| `tasks.rs` | runnable discovery; see docs/tasks.md |
| `usage.rs` | transcripts (incl. History's whole-machine scan) + the token ledger; everything read out of `~/.claude`, plus what a finished conversation left behind (`transcript_facts`: recap, cost, context, PRs, files written; docs/sessions.md), plus the project memory folder handoff and the memory stream carry (`memory_dir`, list, `strip_origin`, `memory_scan`/`memory_write`: handoff's write is absent-only, the stream's replaces or removes only the copy last agreed (`if_sha`); either only ever appends to `MEMORY.md`), plus the account facts that tree does not hold: who is logged in (`current_account`, `oauthAccount` in `~/.claude.json`, stamped onto every statusLine) and the per-model plan limits, asked of the CLI (`claude_usage_limits`) |
| `pty.rs` | the four launch engines, Claude's permission-mode whitelist, app-wide disk I/O (incl. `read_bg_log`, the tail of a background shell's output, and `bg_log_roots`/`bg_log_path`, where to find it), `stream_pty_session`, the PTY lifecycle |
| `agent.rs` | provider control planes beside a PTY: Codex App Server observer, Antigravity per-launch statusLine + `/agy` route + opt-in hooks plugin commands, launch-policy/approval routing and public history calls |
| `priority.rs` | everything a pane starts runs below the desktop (Settings › Launching): one Windows job object every spawner adopts its child into, so a switch reaches running trees; `setpriority` at launch on macOS (docs/sessions.md § Priority). Also each pane's own nested job, whose pid list a close reads, plus `cc-pane-kill`'s mode and the in-flight set that makes a second close a no-op; only an aggressive pane job with quit-kills on carries `KILL_ON_JOB_CLOSE` (§ Closing a pane) |
| `telemetry.rs` | `write_instrument_settings`, `run_telemetry_server` (plus `/agent`, `/agy` and `/mcp` dispatch) + the `serve_telemetry` supervisor that re-binds it, `resolve_permission` |
| `accounts.rs` | setup-token accounts (docs/accounts.md): store, list, check and forget a token by label through `platform::seal_secret`, and `token_for`, which only `spawn_claude` calls; no command returns a token |
| `mcp.rs` | the Episko MCP server a Claude pane is launched with: the per-launch `--mcp-config` and its bearer token with what it unlocks (`McpGrant`: the session tools or not, the fleet tools in place of a project's; `tools/call` refuses anything else), the fleet session's folder (`fleet_dir`), the JSON-RPC handshake on the telemetry listener's `/mcp`, and `resolve_mcp`, which answers a held `tools/call` (docs/mcp.md) |
| `protocol.rs` | Episko's agent protocol (docs/agent-protocol.md): writes a bundled extension (`src-tauri/integrations/`, vendored from episko-integrations) into a per-launch folder with a token in the agent's env, shares per-pane token minting/auth/revocation with `agent.rs`, and owns the listener's `/agent` route, which checks token, size and version and forwards `agent-event`. Launch shape comes from an integration's `launch` block in the vendored `src/providers/integrations.json` (plus the generated `integrations/bundle.rs` table), never a vendor branch |
| `platform.rs` | OS leaves (top half, incl. `norm_path`/`physical_cwd` and the `path_holders`/`remove_tree` group) + OS integrations (bottom half, incl. the per-OS secret store `seal_secret`/`open_secret` that sync, accounts and maint_tokens share) |
| `external.rs` | the `~/.claude/sessions` registry, `ProcTable`, terminal focus, `session_ports` (which TCP ports a pane's process tree is listening on), `process_poll` (one snapshot: the ports, what each pane runs, and the trees still running after their pane closed or their parent died), `kill_proc_tree` (docs/stack.md), and `kill_plan`/`carry_out`, the one answer to what closing a pane ends and spares, shown by the close preview and executed by `end_pane` (docs/sessions.md § Closing a pane) |
| `github.rs` | `gh`: issues/PRs, one thread read in full (body + comments) behind the queue's ⤢, the claim writes, closing, the committed keep list, the merged-PR evidence behind the broom's force; `gh()`/`classify()` are `pub(crate)` so `deps.rs` shares one account-and-token path rather than a second copy |
| `review.rs` | one pull request under review (docs/review.md): the whole PR in one GraphQL read (threads, reviews, checks — their states in `maint_ci`'s vocabulary — commits), its diff against the merge base with any missing commits fetched by oid and no ref written, a file at an oid for expanding context, and the writes: a review with its comments in one call, reply, resolve, a conversation comment, ready/draft and a merge pinned to the head you saw |
| `deps.rs` | Dependabot alerts and the update bots' PRs with their check rollup (over `maint_ci::check_status`), each a shared read (`alerts_read`, `bot_prs_read`) whose cache `dep_report` and Maintenance's sources both go through, one read in flight per key (`Shared<K, T>`, `pub(crate)` and generic over its key, answer and three windows, so another shared read is one `static`, not a second copy); `bot_of` over the manifest's `bots` table plus `[maintenance] bots`; `coverage_of` (`classify_deps` as a typed coverage); what the manifests declare (read, never run), and `<pm> outdated`, a `tool`-class command: like Maintenance's audit tools it runs in your project on a click and never in a scan or on a load path (docs/maintenance.md § Cost classes, docs/dependencies.md) |
| `maint.rs` | Maintenance's backend (docs/maintenance.md): the wire types, the compiled-in `src/maintmanifest.json` (refused at load if a row is malformed; `SOURCES`, `MAINT_CAPS`), detection and its 30s cache, `[maintenance]` (forgiving, with `readable`) and its setup (`maint_setup`/`propose_maint`/`write_maint`: only `trunk`, `tag_pattern`, `sarif` and `bots`, an unsafe value refused and named, `keep_setup` held to deploy.ts's `checkMaintCfg` by `test/fixtures/maint-checks.json`), the `exec` seam (`SysExec` refuses any binary `TRUSTED_BINS` does not give the source's cost class, and spawns a `tool` as the absolute file `resolve_bin` found, never a name cmd.exe would first look up in the project, and ssh as `ssh_cmd`: the OS client first on Windows, under `SSH_OPTS`; a token rides on curl's stdin, and a sealed one only over https to the host it was saved for or a subdomain (`sealed_ok`), never in a scan; `FakeExec` in tests), the cost gate, the `(root, source, account)` report cache, the two every GitHub adapter shares: `gh_coverage` (a `gh` failure as a typed coverage with its fix) and `github_repo` (`owner/repo` on github.com, refused for any other host pinned as GitHub), and `gitlab_project`, every GitLab adapter's host and full path (a pinned self-hosted GitLab is read); `maint_detect`/`maint_read`/`maint_invalidate`. Facts only: what they mean is `maint.ts`'s |
| `forge.rs` | which forge a remote lives on, decided before any file: the `[maintenance] forge` pin, a known-host table (an ssh alias resolved through `git::ssh_hostname`), a host that names its software, else `unknown`; `path` is everything after the host, so a GitLab subgroup survives, and `api_host()` is where a CLI is pointed (a bare alias's real host, an https port). Also GitLab's transport: `glab` (glab's own per-host login, never a prompt), `classify_glab` (missing or signed out is `noTool`, a 404/403 `noAccess`, each fix `glab auth login --hostname <host>`) and `pct`, a path as one URL segment |
| `maint_ci.rs` | the CI facet: `norm_status`/`check_status`, the ONE map from any vendor's check word to `CiStatus` (an unknown word is `unknown`, never a pass; `review.rs` and `deps.rs` project it, pinned by `testdata/maint/check-verdicts.json`; GitLab's words too, `manual` as `neutral`), and the sources `github-actions` (the forge's default branch, every run back to each workflow's newest pass, disabled workflows as gaps) and `forge-commit-status` (the head's status rollup from every other CI that reports to GitHub, Actions left out so nothing counts twice) and `gitlab-ci` (the project's default branch, then its pipelines, one stream per trigger), and `github-actions-reruns`: every branch's runs over 30 days read in pages side by side, and each re-run's jobs across its attempts (a job carried into the next attempt keeps its start, so it is a copy, not a second try; a gate that failed because others did is no flake), kept per finished attempt |
| `maint_sec.rs` | the security facet, every finding a reporter-neutral `Advisory` with its severity normalised beside the raw word: `dependabot-alerts`, GitHub's code and secret scanning, `sarif-files`, `osv` (`public`: the lockfiles' packages to OSV.dev's querybatch, then each record by id, cached while its `modified` stands and capped per read; GitHub's severity word where the record is GitHub's, else its CVSS 3 vector scored) and `npm-audit`/`pnpm-audit`/`cargo-audit` (`tool`: on a click, in each folder holding the lockfile, a non-zero exit with a report being findings; a missing binary is `noTool` with its install; `cargo-audit` runs as its own binary, since a project's `.cargo/config.toml` can alias `cargo audit` into `cargo run`) |
| `maint_eol.rs` | `runtime-eol` (`public`): the runtimes a project declares, read and never run (`.nvmrc`, `engines.node`, `.python-version`, `requires-python`, `rust-toolchain`, `go.mod`, an official image's tag in a Dockerfile or compose file, `.tool-versions`; a range, a channel or a word is a gap, never a guess), then each product's cycles from endoflife.date, cached per product for a day: only the product's name leaves the machine. A version is in the longest cycle it starts with, and one no cycle holds is unknown, never fine |
| `maint_host.rs` | `ssh-host` (`remote`): only to a `[deploy] host` this machine ticked, checked here against the file (`Ctx.hosts`) as well as in TS, since a pull can move it under a stale detection; one compiled-in, read-only POSIX script over the person's own ssh in one round trip (`HOST_SCRIPT`, its own limits fitting inside the cap, so one hung daemon costs its section and not the read; `SSH_OPTS` in the seam outrank their config, so nothing is written under `~/.ssh`), parsed section by section: uptime, load, disks, pending and security updates and how old the lists are, a needed reboot, and each container's state, health and restarts by the Compose labels. A section that did not parse is `None` and a gap, never 0, and an answer with no sentinel or no end marker is an error. `ssh_coverage` maps ssh's failures, each fix a command for a terminal, and two projects on one host share one read (`Shared`, per alias), a failure kept by nobody once it lands. Facts only; `maint.ts` judges |
| `lockfile.rs` | what a lockfile says is installed, for `osv` and the advisory sweep: `Cargo.lock` (crates.io only), `package-lock.json` v2/v3 and `pnpm-lock.yaml` 6.x/9.x; a format version it does not know is a gap, never a lockfile with nothing in it, and a copy from git, a tarball or a path is named (`unpinned`, or `local` for a path or link), never placed by a version; `direct` is what each importer declares itself, with where a copy came from when that is not the default registry |
| `maint_pkgs.rs` | the deps facet's registry reads, `npm-registry` and `crates-registry` (`public`): each direct dependency from `lockfile.rs`, then the newest release its registry names, one GET in flight per name (`Shared`, keyed by registry and name, keeping no failure). Only names leave the machine, and a name a project-level `.npmrc`, a `resolved` host or a pnpm `tarball` gives another registry is never sent; four asks in a row that reach nobody end a read's asking. A package at its newest is only counted, so the wire carries what is behind or unplaced. Facts only; how far behind that is and in what order is `maint.ts`'s |
| `maint_rdap.rs` | `rdap-domain` (`public`): when the registered domain behind each `[deploy]` address runs out, from its own registry over RDAP. The vendored Public Suffix List (`src-tauri/data/`, refreshed by a RELEASE.md step) cuts a host to its registered domain, so only `example.com` is ever sent, and an IP, a local name or a platform's subdomain (`x.vercel.app`) never is; IANA's list of servers, plus a small supplement IANA always outranks, picks the registry, and no redirect is followed. A record is kept a day per domain (`Shared`), a failure by nobody. Facts only; what a date or a status word means is `maint.ts`'s |
| `maint_err.rs` | the Prod facet's error trackers: `sentry-issues` (`remote`, so only *Check prod* asks it), the unresolved issues and newest release of the project `[deploy] sentry` names, read with the token saved for the tracker's host and never sent without one (`noTool`, no request). A 401/403/404/429 is a typed coverage (`refusal`), `sentry_url` must be https and Sentry's API (`slot_of`: `sentry.io` and its two regions share a slot, and no other `*.sentry.io` has one), and only an issue's words and counts are kept, never an event, trace or user. On *Fix* only, `maint_trace` reads the latest event of at most five issues with the same token and refusals, keeping each exception's type, value and frame locations (never a user, tag, request or variable) and caching nothing. Facts only; what is *new* and how loud is `maint.ts`'s |
| `maint_tokens.rs` | Maintenance's service tokens (docs/accounts.md): sealed per kind and host through `platform::seal_secret`, `KINDS` (bearer only), `has`/`open` for `SysExec` alone, `slot_at` (the slot a request's host reads with, which `sealed_ok` requires to be exactly the token's), and save/forget/check/list commands, none of which returns a token. Saving or forgetting one drops every report read with that kind |
| `maint_sweep.rs` | the advisory sweep (docs/maintenance.md § Advisory sweep): `parse_query` (an id only for a known scheme, a package and its range, junk refused), the record from OSV.dev on a click (only ids are sent; one naming no package follows its aliases), `match_project` (each project's copies of the asked packages, its unpinned copies and what it could not read — a manifest of any ecosystem with no lockfile above it is unread, at any depth the index reaches — from `lockfile.rs`, read never run; held to `test/fixtures/sweep-wire.json`) and `parse_check`, the read-only agent's fenced verdict (`deploy::propose_toml`). Facts only; `maint.ts` decides |
| `maint_repo.rs` | the forge's own records: `dependabot-prs` and `renovate-prs`, one bot each over one shared `gh pr list`, `configured` from the bot's config files, so a config with no PR is *silent*; `github-releases`; `github-deployments` (one GraphQL read of the environments, `norm_deploy` the one map into `DeployState`); and open work, `github-work` and `gitlab-work` (one GraphQL read each: open issue and PR totals and the reviews waiting on the account) |
| `maint_git.rs` | the local Maintenance sources `git-local`, `git-tags`, `changelog` and `deploy-tags`: thin wrappers over git.rs's readers that turn "not a repo" and "no trunk" into a coverage rather than an empty answer; `measure`, the lag both deployment sources count in the clone (`behind: None` and a gap, never 0, and never a lazy fetch), and `env_tier` |
| `notes.rs` | shared notes (`.episko/notes.toml`) |
| `summarize.rs` | `summarize_day` (Haiku via `claude -p`) over both `Scope`s + the committed `.episko/digest.md`, and `handoff_brief` (a forked, tool-less, unpersisted resume; docs/handoff.md), and `ask_fork`, the same fork with a question the fleet session wrote (docs/mcp.md § Fleet) |
| `icons.rs` | project favicon/logo probing, including what a page's `<link rel="icon">` declares (which may be the whole icon, inline) + the tray menu's status glyphs (`glyph_rgba`) |
| `files.rs` | the explorer's project index: `git ls-files` for a repo, a bounded walk for anything else; `index_of` is the in-crate half, so `health.rs` measures exactly the files the explorer lists |
| `health.rs` | what a change did to the shape of the code: code lines with comments stripped, function spans, nesting, approximate cognitive complexity, and the cross-file duplicate index. Facts only — which of them earn a chip is `health.ts`'s |
| `stack.rs` | a dev stack's other half: every Compose container on the machine (`compose_containers`, labels read by name since `config_files` has commas in it), `compose_stop` (stop, never down), the `[stack]` table of `.episko/episko.toml` read and written (`write_stack`, through `toml_edit`), and `propose_stack`: `deploy.rs`'s headless read-only agent asked about tasks and the stack. Facts only; `stack.ts` decides (docs/stack.md) |
| `deploy.rs` | `[deploy]`, where a project runs (docs/maintenance.md): `parse_deploy` (forgiving; a host that is not an ssh alias (`ssh_alias`: it reaches a brief and a shell prefill), a service that is not one argv word, a non-http address, a url name holding `:` (it would pass for another prod source's `prod:<kind>:…` key), a `sentry` that is not `org/project`, or an `envs` entry that is not a printable name and a `*`-only tag glob is dropped), `deploy_config`, `propose_deploy`, and `write_deploy` (refuses an unsafe value) over `edit_toml`, the read-modify-write `write_maint` shares (`toml_edit`, only changed keys replaced, no write when unchanged, `create` gates a new file). Also `propose_toml` + `fenced`: the one headless `claude -p` in the project with `--restricted --tools Read,Glob,Grep` (the day summary's shape with read access) and the reader of its answer's block, which `propose_stack` and `propose_maint` share; and `http_probe`, the `remote` source that asks each `[deploy]` address through the absolute curl with `-w '%{json}\n%{certs}'` (a click only: the cost gate refuses it in every scan), reading the leaf's expiry in OpenSSL's and x509asn1's spellings, where a certificate curl could not print is unknown, never fine, and the preview image a page names (`og_image`), fetched once and kept in the app cache for `maint_thumb` |
| `sync.rs` | the sync server connection (docs/sync.md): one WebSocket held from Rust with its backoff, pairing, the token sealed per OS (DPAPI, the keychain, a 0600 file), the persisted cursor, and `sync-event`. Decides nothing about what syncs |
| `handoff.rs` | handing a stopped session to another machine (docs/handoff.md): the `EPKH` container, the staging folders, `Transfers` (the upload/download driver `sync.rs` runs on its socket, so part bytes never reach the webview) and the pack/send/claim/install/settle commands, plus `handoff_memories` and the `memory/` entries (refused to a teammate unless project or reference, on both ends). Installs nothing before the server says `done`, and a memory never fails an install |
| `updates.rs` | the update check per channel (docs/releases.md § Preview builds): which manifests a channel reads, when a lower version is the way back, and the found update handed to the webview's resource table so the updater plugin installs it |
| `testutil.rs` | `git`, `scratch_dir`, `cfg(test)` only |

Five conventions hold across them:

- **`AppState` and `Session` live in the crate root**, reached as `crate::AppState`. There is deliberately **no `state.rs`**, because `run()` is their only constructor and it lives in `lib.rs`, so owner and definition stay together. Their *fields* need no visibility annotation at all (a private field is visible to the defining module and every descendant, and every module here is a descendant of the crate root); only the structs carry `pub(crate)`, and only to satisfy the private-in-public lint. Don't mix in a `state.rs` later.
- **A plain `#[tauri::command]` runs on the main thread**, which on Windows is the one that drags and paints the window. Anything that touches disk, a process or the network is `#[tauri::command(async)]` (or `async fn`); only `write_pty`/`resize_pty`, whose order matters, and the window/tray calls stay plain. `session_ports` ran there every 4s for months (docs/stack.md).
- **`pub(crate)`, never `pub`**, including on a `#[tauri::command]` fn in a private module, which works. `tasks.rs` uses plain `pub` and only looks like a counter-example: `mod tasks;` is private, so `pub` inside it is unreachable from outside the crate anyway.
- **`platform.rs`'s first half imports nothing from the crate.** That is exactly what lets every other module depend on it; the second half (the OS integrations) may, since `set_caffeinate` takes `State<AppState>`. **Don't let the first half grow a crate dependency.**
- **A cfg-gated helper with a single consumer module belongs to *that* module** rather than to `platform.rs`. `apply_utf8_locale` and `interactive_shell` are `pty.rs`'s (`apply_utf8_locale` takes a `portable_pty::CommandBuilder`, and the leaf layer must not import `portable_pty`), `same_path` is `git.rs`'s.

`AppState` holds the telemetry `port`, `sync` (the sync connection's control), `sessions: HashMap<session_id, Session>` (each = PTY master + writer + child killer), `agent_runtimes` (provider control-plane child + control channel), `owned_pids` (Claude external-registry filtering; see docs/sessions.md), `io_samples`, `io_retired`, the held-open Claude `pending` permission requests, and `caffeinate`.

The disk-I/O accounting behind `io_samples`/`io_retired` (run vs. day vs. all-time, the `cc-io` rollup, `splitIo`, what the counters do and don't cover) is subtle and lives in `docs/architecture.md`; read it before touching any of it.

- **PTY** via `portable-pty`. `spawn_claude` opens a PTY, spawns Claude, and (via `stream_pty_session`) starts the reader/reaper pair. `write_pty` / `resize_pty` / `kill_session` operate by session id. `spawn_shell` runs a login shell; `spawn_task` runs a discovered task; `spawn_agent` runs a non-Claude provider. Codex first starts a loopback App Server in `agent.rs` and points the real TUI at it with `--remote`; an agent-protocol provider gets its extension and token from `protocol.rs`; terminal-only providers go straight through `argv_command`. The reaper stops any provider runtime before emitting `pty-exit` (docs/sessions.md).
- **`write_pty` is the one place that decides what a child receives**, and on Windows that is not "the bytes we were given": ConPTY re-synthesizes a VT stream into key events, and a character it best-fits into the OEM code page arrives on a key-**up** record, where `_getwch` (Python's `getpass`, i.e. any script asking for a secret) never looks. So a non-ASCII character goes out as a win32 input record instead (`win32_input_encode`), exactly as Windows Terminal does. **ASCII and escape sequences are never rewritten, bar one: the Esc key.** One record is enough for ConPTY to start holding a bare ESC at the end of a write as the opening of a sequence, so after a single umlaut Esc went dead in that pane while arrows still worked; the Esc key goes as a record too. Read docs/architecture.md before touching it; a hidden prompt makes every mistake here silent.
- **Telemetry server** (`run_telemetry_server`) forwards `/hook` and `/statusline` POSTs as one `telemetry` event each; `/permission` is the blocking path described above.
- Commands are registered in the `invoke_handler![...]` list at the bottom of `run()`; add new `#[tauri::command]` fns there.

## Frontend (`src/`, `index.html`, `src/styles.css`): 157 modules

**No framework, and no longer one file.** 157 modules; `main.ts` is **bootstrap only**. State lives in a `sessions: Map<session_id, Sess>` (owned by `state.ts`) plus module-level variables; **every mutation ends by calling `renderAll()`**, which re-renders the sidebar, mini-rail, inspector, header, footer, attention badge, and tray from scratch. There is no diffing, so follow this render-everything pattern rather than mutating DOM directly. **`renderAll()` is coalesced**: a call only marks the pass due, and one flush per animation frame paints whatever state every event in that frame left behind, so a telemetry burst from N sessions costs a single paint. The rAF is paired with a 250ms `setTimeout` fallback, and that is not belt-and-braces: rAF never fires while the window is hidden, and the tray this pass repaints is exactly the surface being read then. The 🐞 console counts paints beside received events (`paints` in the stats line), so the batching is checkable while the app runs.

What `main.ts` still holds, deliberately: the imports and the whole of the `setXHost`/`setX` wiring (the seam map, which belongs in the file that owns the graph), the one-time startup blocks, `renderAll()`, every `listen()` handler, the delegated `[data-*]` click dispatcher and the global keydown, the ResizeObserver, the back/forward driver (./nav's impure half: `here`, `navAlive`, `openLoc`), the quit guard, the debug-console button wiring, the window controls (see docs/native-ui.md), and the `setInterval`s.

**Tested logic modules** (seventy-seven, with no DOM, no Tauri and no render imports; these are what the vitest suites cover, one `test/*.test.ts` per module bar `types.ts`, whose discriminants are exercised through the four suites that import it, plus `dispatch.test.ts` and `ipc.test.ts` which read source instead of importing it):

| Module | What |
| --- | --- |
| `types.ts` | the shared data model: `Sess` (`Sess.group`: agent panes started together, tiled and never persisted), `Phase`, `Fanout`, and the one-line discriminants that read them (`isClaude`, `statusKey`, `PILL_TEXT`, `bgWaiting`, `fanoutTally`, `runElapsed`, `taskStateText`, `paneDir`) |
| `agents.ts` | provider-neutral agent events and the shared reducer that mutates `Sess`; adapters feed this rather than writing a second cockpit |
| `providers/index.ts` | provider registry: normalized event/plugin adapters plus history/read/restore contracts used by shared UI |
| `providers/control.ts` | provider-specific approval routing, kept out of shared actions and reducers |
| `providers/codex.ts` | Codex App Server methods/items → normalized events, plus public thread history mapping |
| `providers/antigravity.ts` | Antigravity CLI statusLine + opt-in hooks → normalized events, per-session turn-edge memory and launch permission modes |
| `providers/protocol.ts` | Episko's agent protocol → normalized events for every community provider: checks each event against `protocol-v1.schema.json`'s shapes, drops a malformed one whole (logged by field, never value), clips the rest, and remembers partial usage per pane (docs/agent-protocol.md) |
| `emoji.ts` | the emoji picker over the whole Unicode set: what a query matches and in what order, the suggested row, and the rows the virtualised grid paints (`rowWindow` — the two spacers, since only a screenful of ~1,900 glyphs is ever in the DOM). Its data is `emojidata.ts`, generated from Unicode's `emoji-test.txt` by `scripts/gen-emoji.mjs`; skin tones and hair are left out of it, and the panel's field takes them anyway |
| `format.ts` | durations, paths, escaping, sparklines, recency bands, money and token counts; data in, string out. `dialogBody` is here too: a confirmation's plain-text prose → the markup ./confirm paints. So is `cleanTitle` — the OSC title minus Claude's spinner — because that table tracks somebody else's release and belongs where it can be tested. `TitlePrefs` (Settings › Appearance, `cc-title`) only ever **adds** to that table, so a new spinner family needs no release; added codepoints are emitted as `\u{…}` escapes, since the field invites people to type the character class's own syntax. `emojiDataUri`/`normEmoji` are here for the same reason: a project's emoji icon is stored as the emoji and read back as an SVG data URI, so every surface that paints an icon keeps taking a URL |
| `gitops.ts` | the review overlay's write verbs: which paths a ticked file means (a rename is two), which hunk may be discarded alone, what a discard asks, and which stash is another branch's (docs/worktrees.md) |
| `review.ts` | a pull request under review: the reviews open in the sidebar (`cc-review-open`: `withOpenReview`, `noteOpenReview`, `openReviewTag`), which diff a view asks for and which of its sides are GitHub's numbering (`rangeArgs`, `liveSides`), where GitHub will take a comment (`commentableIn`, `canComment`), where a thread or a draft is drawn (`place`), the pending review and its payload, Viewed that undoes itself (`fileSig`), the file tree both rails share (`treeRows`, `treeOrder`) and a folder's tick over its subtree (`filesUnder`, `dirStates`), revealed context (`expandGap`), the merge's refusals and warnings, and the brief an agent is prefilled with (docs/review.md) |
| `diff.ts` | the unified-diff parser behind the working-set viewer (the extraction precedent), plus what a *reader* needs from a hunk: which deletion became which addition (by similarity, not by position), and which words inside that pair moved — including when marking them would be noise |
| `rl.ts` | account-wide rate limits: merging readings, burn rate, the window forecast, and the per-model weekly windows the statusLine never carries (a level, never a forecast) |
| `accounts.ts` | setup-token accounts in priority order (`cc-claude-accounts`): the store and its repair, when one is full (`acctFull`: 99%, or a refused turn), which a launch takes (`pickAcct`; none is the login), and the token read back off a `claude setup-token` pane (`tokenFromLines`) (docs/accounts.md) |
| `usage.ts` | the `cc-usage` daily rollup, `uBuckets`/`uSum`, the day/token join, `daySpend`'s split of a day, how a model is named (`modelName`) and the one order and colour slot every model surface shares (`modelSeries`), the `cc-io` disk rollup and what keeps a claude self-update's ~290 MiB out of it |
| `phase.ts` | `applyHook` / `applyStatusline`: telemetry → session state. The heart of the display |
| `files.ts` | the inspector's Context card: which files a session read, edited and created, the ladder a file's kind climbs, and the one-line tally of everything that moved no file |
| `health.ts` | which of `health.rs`'s measurements are worth saying: the thresholds and where each comes from, the two rules the patch answers alone (silenced errors, no test changed), and what a chip says |
| `toolio.ts` | what a tool call *was* and what came back: the three response shapes worth modelling by hand, the generic dump for everything else, the cap both sides are cut to as they land, and what Copy hands over |
| `termlinks.ts` | what in a pane's output is worth a click: where a URL ends and the sentence's punctuation begins, and — for a path — the ordered readings it might be, since a folder a person named has spaces in it. Proposals only; disk decides |
| `palette.ts` | ⌘K ranking: fuzzy match, scoring, prefix parsing, frecency |
| `setsearch.ts` | the Settings search: what a word may match and in what order it is reported, the five `@` words, and a highlight that never nests |
| `grouping.ts` | what the sidebar shows and in what order, and the hold that keeps that order still while the pointer is on the rail (`holdOrder`/`railRanks`, armed by ./sidebar: a re-sort waits until the pointer leaves); `urgencyRank`, `needsYou`/`attnPending`/`syncAttn`, `nextAfterClose`, `dormantBusy`, and the stage's groups: the run-group fold (`foldRunGroups`, `groupPhase`, `nextInGroup`), the members of a run or a maintenance session (`groupKey`, `stageMembers`, `groupFocus`, `memberTakesStage`, `paneCapName`), `checkoutBusy` and a session's split shells (`stageKeyOf`, `inStageGroup`, `splitShells`, `splitAnchorFor`), plus where an open review's row goes (`reviewCheckout`, `groupReviews`, `placeReviews`) |
| `tasks.ts` | the frontend half of Runnables: `stopRuleBlocked`, `launchWithDeps` (dep memoisation), `findDepCycle`, `applyRunner`, `${input:…}` glue, and `replacedRuns` (a new run replaces the last finished pane of its task, so retries keep one row) |
| `spawn.ts` | sessions an agent starts (`start_session`): `cc-agent-spawn` (on, ask, depth), how deep a session sits (`childDepth`, stored on `Sess.spawnDepth` at launch), what a call may ask for (`startArgs`, which mirrors `spawn_claude`'s prompt check), the branch it gets, when `session_status` has something to report (`settled`) and what the three tools say (docs/mcp.md § Sessions) |
| `fleetagent.ts` | the fleet session (a Claude session in Episko's own folder, `inFleet`): what `fleet_status` says of each checkout (`gitFacts`, `fleetText`), what `ask_session` may ask and when two calls are one fork (`askArgs`, `askKey`), and a proposed cleanup: its items, the sheet's button, the order it runs in and what the agent is told (docs/mcp.md § Fleet) |
| `mcptools.ts` | what the Episko MCP tools tell an agent: which runnables it may start (`refuseRun`), whose value fills an input, and a run's output folded the way a terminal leaves it (`appendOutput`) (docs/mcp.md) |
| `history.ts` | History's rules: `histProject` (regrafting a row onto a project), `histBusy`, the scope/search predicates, day buckets |
| `servers.ts` | the dev servers running behind the header pill, from all three sources: recognising an agent's backgrounded shell off its PostToolUse payload and reading its log file (the URL, the peek, the sentinel that says it died, and what the row says when the log was never found), telling a *server* from a *job* Claude auto-backgrounded at its 120s timeout (`timedOut`, `isJob`, `bgKind`), latching the URL an Episko task announces as its output streams, and reconciling both against the ports the kernel actually reports (`usefulPort`, `reconcilePorts`), plus what a process tree is called and how it is folded (`procLabel`, `procRows`, `splitLaunch`: the MCP servers an agent starts with itself), whether a left-behind one is news (`leftShown`, `newlyLeft`: a grace, and no daemon that outlives its parent by design), and what a pane's work costs (`paneLoad`, `procStat`: the sidebar chip and the inspector's Processes card, whose figures are patched rather than painted; docs/stack.md) |
| `closeplan.ts` | what a close preview shows of `pane_kill_plan`'s answer (`shownPlan`: never the pane's root, the agent's own MCP servers or a wrapper, so a plain close asks nothing), the list's text (`planText`), and `cc-pane-kill`'s two modes (`paneKillMode`, anything unknown is `safe`) (docs/sessions.md § Closing a pane) |
| `gitwatch.ts` | `gitMutates`: whether a shell command an agent ran is worth re-reading git for; `driftTarget`/`driftUpdate`: which checkout its work has moved to, from writes, `cwd`, and the `cd` of a shell-only agent that calls no write tool |
| `autofetch.ts` | when the checkout on stage is due a `git fetch`: the cadence, the repo-keyed record of the last one, and how far a remote that cannot be reached is backed off |
| `graph.ts` | the commit graph: `layoutGraph`'s lanes, what names a lane (`lineRef`, `lineTip`), `parseRefs`, the geometry and `rowSvg`/`rowSvgAt`, and `foldBots` — why bot work is *folded* rather than filtered out, in the two shapes it arrives in (a run down one lane, a fan of branch tips) |
| `nav.ts` | back/forward between stage locations: the two stacks and the cursor, `visit` (record), `step` (move, skipping and dropping dead entries), `peek`, `sameLoc` (an external mirror by pid, a tiled run group as one place) and the tooltip (docs/sessions.md) |
| `peek.ts` | the sidebar's hover-to-reveal: what arms, what cancels, what the next deadline is |
| `attn.ts` | the moment a session starts wanting you: the highlight that fades off its row, the order the "your turn" badge queues in, and what opening a pane does to it |
| `projgroups.ts` | the user's named groups of projects: the store, its repair, and every mutation of it |
| `projprefs.ts` | a project's own answers to global settings (`cc-proj-prefs`: permission mode per provider, auto-fetch's switch and cadence): the store, its repair, resolving against Settings half by half, and `overriders`, which a global row reads to name who ignores it |
| `trail.ts` | a day of work assembled from transcripts, git and the usage rollup; `dayFacts` (yours) and `projectDayFacts`/`sharedDay` (the team's) |
| `notes.ts` | the one thing on the dashboard you type; capture, filing, removal |
| `branches.ts` | branches as ONE row each wherever their refs live: what is worth deleting, which half of it may go, what blocks each, the filter chips that narrow before a select-all (two, Unpushed and Untouched, for Maintenance's counts of them), where a checkout can switch to, and what the picker remembers of that list (`cc-branch-lists`) (see docs/worktrees.md) |
| `pick.ts` | the ONE selection rule every tick-box table obeys: toggle, shift-extends-**and-adds** from the anchor each table keeps for itself, an off row never ticked, and the header tick's three states over the rows on screen |
| `dash.ts` | the project dashboard's rules: `projectTier`, `dashDays`, `dashPulse`, `projectCost`, and `sinceFacts` + the `cc-dash-seen` stamp behind *Since you were last here* |
| `queue.ts` | the project pane's one ranked queue: what open work, triage, dependency advisories and notes look like as one list, in what order, and why a thread that is two of those is still one row. `quiet` is a **facet**, not a source — a quiet row is also an issue and is counted in both, so the chips deliberately do not sum to *All*. `searchQueue` is the pool the chips then count over, never a seventh chip. A run of rows that say the same thing — one bot's pull requests, the out-of-date packages — stands behind one fold row (`groupKey`, `foldQueue`), which is why `rankQueue` clusters a group before it returns: without that, two bots interleave by recency and neither run ever reaches three. A red default branch (`QueueInput.ci`, kind and chip `ci`, from ./maint's `ciRows`) **leads rank 0**, ahead of a critical advisory, since it blocks every merge after it; its chip is drawn only while it holds a row, and it is never folded |
| `fleet.ts` | the all-projects dashboard's rules: one card per project, the three sorts, the window's own figures, and the three states of a checkout nobody has swept |
| `explore.ts` | the explorer's rules: browse vs. find over one index, the scope filters, the touch join, what ↵ does (see docs/explorer.md) |
| `ghwork.ts` | issues and PRs: recency buckets, what triage dares suggest, who already has one |
| `issue.ts` | one thread read in full: what its line says, and its markdown as GitHub draws it (`mdHtml`, shared with the review stage: `marked` through ./markdown's `htmlOut`) — links http(s) only and handed to the host pane's own attribute, an image drawn rather than fetched, an author's tag closed where its body ends |
| `deps.ts` | dependency work: a narrow semver that answers `null` rather than guessing, the verdict a fix earns (lockfile bump / widen the range / major / via a parent), one row per advisory however many packages it hit, which bot PR already covers it, and the brief an agent is sent (see docs/dependencies.md) |
| `markdown.ts` | the markdown reader's rules: which paths it takes, `marked` with every token that could carry author markup overridden (no raw HTML, no `href` but `#`, no `src` it did not write), link targets resolved against the document, GitHub's heading slugs, `cc-markdown`'s prefs (docs/markdown.md). `htmlOut` and `closeAuthorTags` are ./issue's guard too |
| `changelog.ts` | CHANGELOG.md → releases, `inlineMd`'s bold/italic/code, and the one moment *What's new* opens by itself |
| `compositorreset.ts` | when to hide the webview for a moment so Chromium's `cc` resets its frame bookkeeping (Windows; `compositorresetui.ts` does it, also from Settings › Diagnostics) |
| `claim.ts` | what Episko writes when you dispatch at shared work, and who decides; where the dispatched agent runs (this folder, a checkout, a new worktree) |
| `sound.ts` | which moments are worth hearing, the tones as data, and (the hard part) what stops a fleet becoming a fruit machine |
| `keys.ts` | the bindable actions, a chord's parse/format/match, the per-platform default a `pc` chord gives (`shippedCombo`), what happens when a rebind takes a chord somebody else had, and what the master switch turns off |
| `footprefs.ts` | which segments the status bar shows: the table, the store, its repair, and why three of them have no switch |
| `motion.ts` | which visual effects may cost a GPU frame: the table, the store, and the classes `<html>` carries for the two standing switches plus the background pause |
| `tour.ts` | the guided tour's chapters and rules: when the picker is offered, what a step waits for, which panel its anchor needs open, and why a release intro is just a chapter (see docs/tour.md) |
| `revive.ts` | carrying on after the API kills a turn: which failures a retry can fix, the backoff ladder, and the three things it must never type into |
| `carryover.ts` | what an update's restart brings back: the mark the installing build leaves (`cc-update-resume`, the roster ids of the running agent panes, active last), when the boot after may spend it (`carryDue`: version changed, under six hours), and the confirmation's account of it. Shelved rows stay shelved; a quit resumes nothing (docs/sessions.md) |
| `outline.ts` | the conversation outline: what counts as a question worth listing, how a prompt is normalised and capped, which of Claude's four `SessionStart` sources starts a new one, which end of a conversation a hunt pages in from (`huntFromTop`), what a resumed pane recovers from its transcript (`seedPrompts`, `isEnvelope`), the tagged blocks inside a question (a paste, a pasted reminder) split from its prose (`promptParts`, `promptFlat`), and what the Questions sheet's search matches and why a row matched (`searchTerms`, `promptHits`, `hitPattern`, `hitSnippet`) |
| `perf.ts` | what the interface weighs and what that is allowed to mean: the counter table and the three kinds (only an unbounded one may accuse), the drift between two readings, the greppable log line, and the scrollback knob |
| `store.ts` | reading a `cc-` key without trusting it: `safeParse`, `readObj`, `readList`, and what each answers for a truncated or wrongly shaped value |
| `channel.ts` | what a preview build keeps to itself: every `cc-` key is `own` (a setting, kept under a `preview:` prefix that falls back to stable's value) or `shared` (written through), `overlay` over a handed-in store, `leaves`, which keeps a preview's own settings off sync, what the first run after a switch asks about (`differing`, `adopt`, `drop`), and what the footer calls an update that changes channel (docs/releases.md) |
| `sync.ts` | what may leave the machine and how it comes back: the `cc-` key allowlist (`SYNC_KEYS`, every key classified or the suite fails), last-writer-wins, usage partitioned by device, the limits merge, and when sync counts as down (docs/sync.md) |
| `stack.ts` | a dev stack: the panes one dev task launched plus the Compose containers of its **repo** (Compose projects are per machine, so a worktree's run shares the main checkout's database), and the one state that sums them — `failed` names the member or container, `starting` names what it waits for, `ready` needs every prep step 0, every server listening and every health check green. An exit counts only if it happened during the stack's life (`containerState`), or a three-week-old `Exited (1)` paints every run red (docs/stack.md) |
| `runinfo.ts` | what each task IS, as the headless describer read it (`[run."<id>"]`: kind, pages, ready, stops, brings_up, note): `applyRunInfo` lays it over discovery, a description pinned by `cmdHash` to the command it read so an edited task reads as **stale and changes nothing**, and a fresh one can only turn `background` **on**. tasks.rs's name rule (`dev`/`start`/`serve`/`watch`) is the fallback for a project nobody described. `describePrompt`/`checkRun`/`runSummaryText` are the describer's prompt, check and review text (docs/stack.md) |
| `roster.ts` | the seven path-keyed stores on the wire, spoken in project ids: `rosterWire`, `applyWire` (one entry onto this machine's checkout, or held until one exists), and `mergeWire`, which carries every entry for a project not cloned here so no machine ever sends the absence of what it cannot see |
| `handoff.ts` | a session handed to or from another machine (docs/handoff.md): the `cc-handoff` records, `reduce` (one server event onto them, idempotent; a `list` is the whole truth, so a sent record the server no longer holds comes back as `returned`), `onCaps` (a server that cannot be heard **locks** an open offer and only an explicit `enabled: false` or expiry plus an hour returns it), `handoffBusy` (what `dormantBusy`/`histBusy` refuse on), and the send sheet's rules: `sendGate`, `targets`, `gitChoices` (no preset for a dirty tree), `memoryOffer` (a teammate never sees user or feedback memories), `keepTicks` (a tick the person changed survives a recomputed offer), `memoryName`, `fromTeammate`, and the recipient's: `incomingByProject`, `placeGate` (judged on the worktree a session may get, since Claude refuses a folder path past 200 characters), `restorableFor` |
| `memsync.ts` | the memory stream between one person's machines (docs/sync.md): `memKey`/`parseMemKey`/`validName` (never `MEMORY.md`), `diffLocal` (a tombstone only for a file this machine saw go, a first discovery revealed at stamp 1), `acceptMem`/`holdMem` (arrivals held, capped, until a checkout and the opt-in exist), `mergeMemWire` (carries projects not cloned here), `memChunks` (memory always pushes in batches of its own) |
| `maintsources.ts` | Maintenance's manifest as TypeScript (docs/maintenance.md): `src/maintmanifest.json`'s facets, sources, markers and bots, the closed `MAINT_CAPS` (`capsOf` throws on an unknown one), `sourceDef` (throws on an unknown id), `runnable`, maint.rs's cost gate mirrored for the buttons only, and `disclosure`, the sentence every door to a `public` source carries (who receives what; maint.rs refuses a public source whose manifest row has no `sends`), and `tokenKinds`, one Settings › Maintenance control per service-token kind the manifest names. Its suite reads `maint.rs` and holds the manifest's ids to `SOURCES` and `MAINT_CAPS` to the Rust list |
| `maint.ts` | what Maintenance's facts mean: the wire mirrored and narrowed (`narrowMaint`: a wrong shape is an `error` for that source alone; the suite holds it to `test/fixtures/maint-wire.json`), `MAINT_DEFAULTS`/`clampMaint`, `facetCell`'s ladder (only an `ok` source with positive evidence draws the grey dot; a facet's second kind of facts joins its first through `worseOf`, where a `blind` kind never speaks a pass or an unknown over one that answered), `findings` with their verbs (one line per kind per project: four advisories are one *Patch*, three red workflows one *Fix*, every job past `flaky_reruns` passes on a re-run one `ci:flaky` *Fix* (`flakyJobs`: amber for noise beside red for broken, never in Today's queue), every runtime past or near its end one *Upgrade* (`runtimeStates`), every package a major or more behind one info *Upgrade* (`pkgStates`: a ranking, never amber, and the deps cell joins it to the bots through `worseOf`), production behind the trunk one *Plan deploy* and a failed deploy one *Fix* (`deployStates`: lag judged on production alone, a failure red there and amber on staging, previews hidden and an idle environment never judged), and the Security cell names its two worst severity buckets, `sevMix`, a runtime past its end among them), `projectBand`, `rankMaint` (ends on the path), `FACET_TAB` and the cross-project tabs' rows (`tabFindings` adds the rows only a tab shows, so every row has a verb; `tabRows` filters by project and ends on the path; `tabGaps` counts what an empty tab reached a verdict on, so it never reads as clear; `findingTarget` is the tab and board a card line opens on, `projectPicks` a tab's project picker; `tabBoards` lays each tab out for its question: Security's advisories, one row per advisory across projects in severity groups (`sevGroups`, folded by `advFold`: red open on its first rows) with each project's brief once (`advVerbs`) and a row's own verb on it alone, the packages behind their newest major per project (`packagesBoard`, ordered by majors behind, the sum a floor with a `+` whenever anything could not be placed), Delivery's CI board with its run strip, the Flaky jobs board (`flakyBoard`), the Deployments board (`deployBoard`) and the release table, Code's hygiene table, Work's table, Servers' host cards (`hostBoard`: one per `[deploy] host`, the newest read among the projects naming it), its Errors board (`errorBoard`, one row per linked tracker and, narrowed to one project, its issues) and addresses, a zero the grey dot; `needsCount` is every badge, red and amber only; a never-run click-only source is an *offer* (`offers`), never a row or a count; `boardDoor` is where every board number opens, over one table tested column by column; `coverGroups` is a tab's Coverage, one row per source and reason across projects with the one action that fixes it, a click-only row keeping its place once asked with each project's answer on its chip (`sourceResult`, `boardTab`), and `whyWord` says a cell's reason so none reads a bare *can't check*; `coverSetups` is its code-scanning *Set up* where the forge offers it switched off, and `setupKeyOf` the `[maintenance]` key a reason names), `mergeAdvisories` (one row per vulnerability across reporters, by id or alias), `comingUp` (certificate, registration and end-of-life dates), `prodChecks` (what *Check prod* runs: the prod sources a scan may never run, so a public one such as a domain's registry keeps its own door; `prodTip` and `prodNone` say so over each source's label), `hostRows` (`[deploy] host` joined to its projects: a known problem among them, else muted unless every one was read fine), a host's vitals (`hostState`: thresholds as data, one card line per kind (`prod:host:*`), and the grey dot only with its disks and updates read off fresh lists; `prodRule` is one judge per prod kind through `worseOf`, and a domain's never vouches alone (`domainStates`: lapsed, held or expired red, expiring or renewed-unpaid amber, no date and no status word unknown; one `prod:domain:<domain>` *Fix* each, `domainBoard`, `currentDomains`), and an error tracker's (`errorStates`: new since the newest release or by the tracker's own word, regressed or escalating amber at `new_errors`, red when fatal or past `error_users`, a backlog info and never amber, no recent event *silent*; one `prod:errors:new` *Fix*, the one prod line that is code work and runs on a branch, which reads the stack traces of `errorPicks` first (`narrowTrace`), what that sends said by `traceAsk` in its tip and `sessionTip`; `errorSummary`, `currentErrors`, and `tokenDoor`, a coverage Settings › Maintenance answers); `hostSkips`, a host this machine has not ticked, found by `sees` and skipped as `off` is, which words the cell *not allowed here* only when nothing else of the facet could be asked), `tabModel`, everything a tab draws but its host's chrome, which the fleet and the project dashboard both build so one project's sub-tab is exactly the fleet narrowed to it (`Boards.one` drops the column that would only repeat its name), and the project tab's own cards (`probeRows`, `coverRows` and `sourceCover`, which sorts them under a tab's Coverage heads, `forgeText`, with `outdatedText` and `advFix` for what only its dependency read knows), the `cc-maint` snapshot (`takeSnap`, `clampSnaps` — a wrong shape drops its root, oversize is refused —, `pastCells`, always muted and as of then, never a dot), the kept last scan (`clampKept` through the wire's own narrowing, `packKept` the newest that fit), Today's red default branch (`ciRows`: a row per red workflow once the cell reaches a verdict, else the snapshot's), the advisory sweep's verdict per project (`sweepVerdict` over ./deps' `satisfies`: affected, else unsure for anything it cannot place or read, never a guess, else patched, else not using; `sweepReport`), the week's marks and `weekDigest`, *Since last week*: changes between a project's check a week ago and its latest, compared only where both were read in full (`cc-maint-week` keeps identities and counts, never a payload; *closed* and *cleared*, never merged or patched), and a maintenance session: `VERB_KIND` (every verb classified or it fails to compile), `SESSION_MAX`, `cardsShown`, `sessionLines`, `trunkOf`, `fixBranch`, `sessionPlan` (where each ticked line runs, an earlier branch with no checkout planned as what it is), `sessionGate` and the sweep's `sweepGate`, `sessionText`. Names no vendor |
| `deploy.ts` | the setup rules of `[deploy]` and `[maintenance]` (docs/maintenance.md): `narrowDeploy`, `deployPrompt` (the stack describer's agent, asked where the project runs), `checkDeploy` (deploy.rs's refusals word for word, held by `test/fixtures/deploy-checks.json`, which both suites run, so a value that would become a flag or a non-http request never reaches Apply, `envs` included), `deployText` (the Apply dialog, naming each current value it removes: `deployLosses`), `deploySummary` and `NO_FILE`, the write's refusal for a file that is not there, which `proposeDeploy` turns into a second question; and the same for `[maintenance]`'s four agent-proposed keys: `maintPrompt`, `checkMaintCfg` (held by `test/fixtures/maint-checks.json`), `maintCfgText`/`maintCfgLosses`, `maintCfgSummary`, for `proposeMaint` |
| `proposing.ts` | a headless proposal while it reads (`proposeDeploy`/`proposeMaint`/`proposeStack`): deploy.rs's `propose-step` events (one tool call each) as steps (`stepOf`, `addStep`), the counts and the last three, and `liveHtml`, the line that stands where the button was, with the host surface's own Stop attributes. No clock in it, since a ticking figure defeats every `innerHTML` guard; `state.ts`'s `proposals` holds one per project root |
| `maintbrief.ts` | `briefFor`: the brief each finding's verb prefills, from the facts alone and naming no reporter (*Fix*'s by the ordered `FIX` table, one exact key test per kind; `flakyBrief` hunts a flaky job's nondeterminism in its logs and never adds a retry, `deployFixBrief` reads a failed deploy's log and waits for a person, `domainBrief` finds who renews a registration and changes nothing, and `errorBrief` names each new or returning error, with the stack trace *Fix* read for it or why none was, and asks for the cause fixed in code with a failing test first, touching nothing in the tracker); *Plan deploy*'s `deployBrief` says what would ship and forbids shipping it; the advisory and update-PR briefs reuse `deps.ts`'s compatibility and verify blocks, *Upgrade* moves a runtime in every file that declares it, and lists the packages behind their newest major (`packagesBrief`); the advisory sweep's `sweepBrief` (Patch's own lines) and `sweepPrompt` (what the read-only agent is asked); a session's `sessionBrief` and `branchNote` (where the agent stands, install first, no push) |
| `maintbadge.ts` | whether a look at a Maintenance view reads a project again (`scanStale`: per project, past `MAINT_FRESH_MS`, so fleet → project → fleet reads nothing twice), how far a Maintenance scan has got (`scanProgress`: every project weighs the same and its detection is a step, so one with forty sources never stalls the bar; `progressText`, `readingNow`, `readingSub`) and what the header's Maintenance chip says (`projectChip`: a project's facets as dots and its red and amber lines counted, a snapshot never coloured; `fleetChip`, never clear while a project is unread) and lists (`worstProjects`, `popLines`) |
| `maintlogos.ts` | every Maintenance source's icon by manifest source id (`sourceLogo`): the mark of the service its label names (so *Dependabot alerts* wears Dependabot's, not the forge's it is read from), bundled from `src/assets/maint/` in `currentColor` and never fetched, since fetching one would ask the service its switch decides about; a source naming no service (a local read, a protocol such as RDAP) draws a glyph for what it reads. Source ids stop here, as vendor ids do in `providers/logos.ts`, and its suite holds the two tables to exactly the manifest's sources |
| `maintsetup.ts` | switching Maintenance on (docs/maintenance.md § Switching it on): it reads nothing until somebody answers, since some sources leave the machine. `cc-maint-prefs.on` is the global half (null until answered) and `cc-proj-prefs`' `maint` each project's own (`maintOnFor`, `maintAnyOn`); the setup sheet's five groups are the manifest's cost classes (`SEND_GROUPS`, `offAfter`), and `offerSetup` is when the top bar offers it until its × |

**Shared**: `bpop.ts` (the branch chooser `#bPop`, opened from the ⑃ dialog, the dashboard's Repository chip, a Branches row's ⇄ and a session's git card), `state.ts` (the session map, the stage pointer, every persisted preference), `store.ts` (the one home for reading a `cc-` key: `safeParse`/`readObj`/`readList`, a leaf that imports nothing), `svgicons.ts` (every icon in the app: Lucide paths drawn as inline SVG in `currentColor`, a leaf. A data table keeps its plain glyph char, so tests, tooltips and the tray still read it, and the paint site turns it into an icon with `glyphIcon`; a `<kbd>` draws its key through `keyCap`. **A Unicode symbol painted as an icon comes from whatever fallback font has it, at whatever size that font draws it**, which is why none are left. Size an icon with `--ic`, never width/height, and give a fixed-size icon `<button>` `padding: 0`: there is no button reset, and the browser's 6px a side pushes a grid-centred icon to the right. The markdown reader is the one surface that may emit no `<svg>`, so it uses CSS masks) and `dom.ts` (`$`, `toast`, the shared scrim, the app's one tooltip, `IS_MAC`/`MOD`/`chord`).

**Markup-only views**, untested by design: `questionsview` (the Questions sheet's index, thread and the markdown *Copy* hands over; ./mirror paints the same thread on a shelved session's stage), `stackview` (a stack's block in the servers popover; its `data-sv*` attributes are probed by ./serversui, and `dispatch.test.ts` reads both), `usageview`, `inspectorview`, `sidebarview`, `issueview` (the thread reader: one issue or pull request, its body and its comments, in the `"issue"` overlay), `depsview` (the Dependencies card, its three-tab overlay and its dispatch sheet — split out of `dashview` rather than grown inside it, which is why `dispatch.test.ts` now reads BOTH for `data-dash*` and fails if a third view file starts emitting them), `patchview` (the diff viewer's files, hunks and index — split out of `diffview` when it grew two line layouts, and where `hunkHtml` moved from `inspectorview`, whose only caller it never was; it also owns the one status-letter table and the one dirty-file row every host that *lists* a working set draws, since two hand-kept copies of that table each carried a comment claiming to be shared with the other), `landedview` (the *Landed* section: the lite commit graph's rows, its ref chips and its fold row — the newest rows of one page of `graph.ts`'s own layout, with none of `graphview`'s paging, scrolling or message overlay), `reviewview` (the pull-request review's head, bar, threads, drafts, the comment being written, the conversation and checks tabs; it emits only `data-rv*`, held against ./reviewui's listener by `dispatch.test.ts`), `fleetview` (the all-projects dashboard's markup; it emits only `data-fl*`, which is what keeps it out of the `data-dash*` contract and inside its own), `maintsetupview` (the Maintenance setup sheet: a sneak preview drawn by ./maintview's own card, which projects as a wall of chips, and what it may ask grouped by where each question goes), `maintview` (Maintenance's cards, cells, findings, quiet fold, all-clear, the *Since last week* band, a session's ticks and action bar, the five cross-project tabs' boards, Delivery's Deployments and Servers' host cards and Errors board among them, and the project dashboard's Maintenance tab, whose sub-tabs draw the same boards through one `MaintTabView`; it emits only `data-mt*`, held against ./maintui's `maintClick` by `dispatch.test.ts`, so a card can sit on the fleet and the dashboard without joining either pane's contract), `maintguide` (what each Maintenance card answers, for its (i): what it shows, *Read from* built from the manifest's sources by capability so it names no vendor, how to read its colours and what you can do there; ./maintui paints it into `#mtGuide`), `syncview` (Settings › Sync: the pairing form, the connection's state, who is on the server, what travels to whom, which settings follow you, the review list for ones waiting, and a summary of where each project shares, linking to that project's settings), `projsetview` (the project settings panel: Settings' row classes under a project's header, in two headed groups, *Yours* and *The team's*), `handoffview` (the send sheet's steps, the incoming sheet, the ⇠ rows and the *Incoming* strip, and the row a handed session leaves behind; the privacy warning lives here, verbatim, so nothing can make it dismissable), `accountsview` (Settings › Accounts: the order with each account's last figures, the keychain items not yet listed, and the two ways to add one; and Settings › Maintenance's service tokens per kind, each saved host with its check and a write-only add form), `footerview` (the engine picker, the shortcut sheet and `popGoHtml`, the quick-open icon every status-bar popover carries — extracted from `footer.ts`, which owns those elements, so Settings' previews of the popovers can paint them with the real renderer).

**DOM-owning / render**, untested by design: `sidebar`, `footer`, `tray`, `inspector`, `compositorresetui`, `confirm` (every yes/no question in the app), `menu` (the popover menu: a title, groups of items and a pick, anchored to the control it belongs to — a separator is a rule *between two groups* and so can never be drawn beside nothing, which a row list carrying its own `null` separators could and did), `callsheet` (the tool-call window: the dialog, its list/detail split and the two independent `innerHTML` guards that let you select text in it), `questions` (`#qDlg`, opened from *Your questions*' ⤢: every question with the agent's closing answer, rendered through ./markdown once per answer; its own click listener), `debug`, `worktree` (the new-session dialog and the worktree removal flows, the biggest single module), `settings`, `usagedlg` (the Usage & spend window: a report rather than a setting, so its own dialog, and the target of the money and limits popovers' quick opens), `projsettings` (one project's settings dialog, opened from the dashboard's ⚙ chip, the project menu and a global row's *decides this for itself* link; docs/settings.md), `taskui`, `palui`, `projmenu`, `caffeinate`, `signoff` (the top bar's sign-off sheet: shelve the whole fleet at once, docs/sessions.md), `cleanupui` (`#cuDlg`: what the fleet session proposed to close, ticked to go; nothing closes without its yes), `diffview` (the working-set review overlay: the dialog, its index rail, the scroll spy and which line layout is current), `graphview` (the paged commit-graph panel), `mirror`, `historyui`, `update` (the footer's update chip, the switch between channels and the question the first run after one asks), `serversui` (the header's running-server pill, its popover and the poll behind it), `explorer` (⌘P, the project explorer), `reviewui` (the pull-request review stage: `#reviewPane`, its reads and writes, the pending review, handing feedback to an agent, the `ReviewHost` seam; docs/review.md), `fleetui` (the all-projects pane: its two whole-fleet reads, its own `#fleetPane` listener and the `FleetHost` seam), `tourui` (the veil, the card and the chapter picker), `syncui` (the sync badge beside the telemetry one, and the status bar's sync segment), `syncreview` (the dialog that holds another machine's settings until you tick them), `mdreader` (the markdown reader dialog and `openFileOrRead`, the one place a file open chooses the reader or the OS), `handoffui` (`#handoffDlg`. Sending: stop, brief, review, pack, offer, then what each outcome does here: archive on `done`, back on the shelf after a decline, recall or expiry, and a confirm before resuming one whose outcome never came. Receiving: claim, download, install on `done`, resume, give back, Retry; docs/handoff.md), `chime` (the only file that touches Web Audio, a live browser resource, so a test would only assert against its own mock).

**Behaviour**, IPC and DOM all the way down, so untested too, and therefore the thinnest ice in the app: `panes` (the four spawners + a pane's lifecycle), `terminal` (the xterm plumbing), `taskrun` (run on stop), `actions` (the app-level verbs), `icons` (the per-project glyph store), `rlprobe` (one throttled `claude_usage_limits` call, made when a surface that shows per-model limits opens), `mcp` (the MCP tools' driver: answers each `mcp-call` by launching through the ▶ Run path and following the pane to its exit), `channelhook` (main.ts's first import: in a preview build, puts ./channel's overlay under `Storage.prototype` before any module reads a key), `closepreview` (the close preview's driver: one `pane_kill_plan` call, 1.5s at most, and one question for any number of panes, merged into a question the close already asks; `stopSessionAsked` gates every Stop the same way, and `oneAtATime` drops a second click while one is asking), `synclink` (sync's driver: the one `Storage.prototype.setItem` hook that sees every write, the outbox, applying what other machines sent, and the memory stream's scan and write), `maintscan` (Maintenance's one cache and the only caller of `maint_detect`/`maint_read`: `scanFleet`/`scanProject` with six reads in flight and a seq guard, each project's reads asked, out and holding a slot (`fleetProgress`, `projectProgress`) and `maintGen`, bumped on every change so a per-frame summary can be memoised; the week's marks as a sweep found them until it finishes (`weeksHeld`), `runSource` (and `askingFor`, whether a click-only read of a project, or of the sources named, is still out, and `clicked`, which ones a click asked this session, so Coverage says what came back until `forgetClicked`), and `maintPrefs`, the per-machine `cc-maint-prefs` that Settings › Maintenance edits: `setMaintOff` the sources it skips, `setMaintPublic` its public switches, `setMaintHost` the `[deploy]` hosts this machine may reach (`deployHosts` lists those the cache names); the advisory sweep's runs (`runSweep`, `checkSweep`), in memory for the session and never a `cc-` key; the `cc-maint` snapshot (`maintSnap`), the whole last scan (`cc-maint-scan`, loaded into the cache as `kept` so a boot paints the boards as they were) and the `cc-maint-week` marks (`maintWeek`, which the band reads and nothing scans for), each read once at load, written once when a scan finishes, dropped by `forgetMaint`; local, since another checkout's state is not this one's; a scan starts only on a person's ask — choosing the view, or a boot that lands on it (`maintOnBoot`, main.ts, once) — and `test/maint.test.ts` fails if `openFleet`, `loadFleet`, `renderFleet` or `buildView` can reach one), `maintsetupui` (`#mtsDlg`, the setup sheet opened from the top bar's offer and Settings › Maintenance; it holds the draft until *Switch on*), `maintpop` (the top bar's Maintenance chip and its popover: the project on the stage, else the fleet, from the cache alone and memoised on `maintGen`, with its own `#mtPop` listener over `data-mb*`; its *Check* is its one scan, and `test/maint.test.ts` holds its paint and its open to none), `maintui` (`maintClick`, the one prober of `data-mt*`, called first by a host's listener, a card's (i) first of all (`data-mthelp`, the `#mtGuide` popover); `maintPicked` and `startSession`, the ticks and what they start; a cell opens its tab through `MaintHost.openTab`, whose tab and project filter are fleetui's module state rather than a `mirror` field (back/forward records them as `Loc.at`) (a card line (`data-mtfind`, after its verb, or Enter through `maintKey`) opens its tab at the board it summarises, and a tab's project picker (`data-mtpick`) is a `./menu` popover; on the dashboard it opens the same sub-tab, or that sub-tab's Coverage through `openCover` when the cell cannot check, a board's ⤢ reaches the pane's own overlays through `openView`, and the Runs on card's doors go through `deploy`); *Check prod* (`data-mtprod`, the fleet head's over `MaintHost.roots` or one project's), a `runSource` per click-only prod source; and the verbs: an agent prefilled through the host and never sent (an error tracker's *Fix*, and its ticked line in a session, read the stack traces through `maint_trace` first, one click per line and one project of a session at a time, and say in the brief why any was not read), a fetch, a click-only read; and Coverage's doors, a forge settings page (`data-mturl`), a copied fix (`data-mtcopy`), a fix command typed into a terminal (`data-mtterm`), a project's account picker (`data-mtacct`, `MaintHost.pickAccount`) and, on the dashboard, a `[maintenance]` key's *Propose with an agent* / *Open file* (`data-mtcfg`, `MaintHost.setup`); an advisory row's own verb on that advisory alone (`data-mtadv`, a menu of its projects when it hits several), a click's answer on Coverage, whose chip opens the board that shows it (`data-mtboard`) and whose *Clear* takes it off the row (`data-mtseen`), and a board number (`data-mtdoor`), a fetch here or `MaintHost.openDashboard`'s `door`, which opens the project's Branches on a chip, Checkouts, the Work view on a kind, Landed or the dependency view; and the advisory sweep's `data-mtsweep`: submit, a row's *Patch* or *Check with an agent*, *Brief N agents*, *Copy report*, a recent run; and `data-mthost`, a `[deploy] host`'s doors: Allow or Disallow ticks it for this machine and connects nowhere, Check asks that host for every project naming it, and SSH is `MaintHost.terminal`, typed in and never sent).

Four rules keep that graph honest. **There are no import cycles across the 157 modules; re-run a cycle check after any change that adds an import.**

- **Dependency direction is state ← render ← wiring.** A logic module must not import render code or `main.ts`.
- **When an extracted function needs something that lives further up**, resolve it in this order: (1) **move the callee down too** if it is itself leaf-shaped, which is why `icons.ts` sits below `sidebar.ts` and `usage.ts` below `phase.ts`; (2) **a settable hook defaulting to a no-op** (`setRlLogger`, `setPanesRenderAll`) when the callee genuinely belongs to the render layer; (3) **an extra parameter** only as a last resort, since it changes a signature the move was supposed to leave alone. A control panel touching many things it doesn't own may take **one host object** instead of N setters (`settings`, `palui`, `projmenu`); prefer per-callee setters below ~4.
- **A `*view.ts` takes data and returns a string**: no `$()`, no `innerHTML`, no renderer call. The `render*` function that paints the result stays with whoever owns the element, its timers and its delegated handlers. If a candidate seems to need a `setSomething`, it is a `render*` and should stay behind.
- **`state.ts`'s `setX` setters assign and nothing else.** Persistence and `renderAll()` belong to the call site, which is what `actions.ts` is for. (Conflating the two is a bug this codebase has already shipped once: a settings picker called `state.ts`'s `setWtGroup` instead of `actions.ts`'s, so the choice never persisted.) Reads are the live ESM binding and stay bare identifiers (`activeId`, never `state.activeId`).

**Every `innerHTML` surface on `renderAll`'s path is guarded**: markup is rebuilt every pass but assigned only when the string differs from the last write. On an interactive surface the guard is doing *correctness* work: an assignment destroys the node under the pointer, which can silently drop a click (a permission *Allow* was lost exactly that way). A per-second clock in the markup defeats a guard entirely, and the cache must be invalidated wherever another module writes the same element (`stageGen`). Full story (which surfaces, the measurement trap, why `textContent` surfaces need no guard) in `docs/architecture.md`; read it before adding any surface to `renderAll`.

And the things that hold however the files are arranged:

- **`Sess.kind` is product shape, not vendor**: `"agent" | "shell" | "task"`.
  Agent sessions carry a stable `provider` plus copied `capabilities`; shared surfaces
  use `isAgent`, `hasAgentCapability` and `hasSessionState`. Use `isClaude` only where
  the actual Claude protocol/launch flags matter. `Sess.external` is orthogonal and
  only available to providers advertising `external-terminal` (Claude today).
- **⌘T opens a shell BESIDE the session on stage, and a split shell is never `activeId`.** The
  stage's tiling (`stageGroup`, `paintStage` in ./panes) is one mechanism for run groups, a
  maintenance session's panes (`Sess.group`) and splits: a split is keyed by the anchor session's own id, the anchor keeps the left column at
  full height and its shells stack on the right (`--split-rows`). A shell is an attachment: a
  tile click or its nested sidebar row moves the ring and the keyboard (`focusTile`), never
  `activeId`, so the header, inspector, auto-fetch and ✕ stay on the session you are reading.
  Closing the anchor un-splits its shells rather than killing them. `splitBeside` in ./panes is
  the ONE place that decides split vs. own pane (Settings › Launching; `terminalOther` is the
  other layout either way); a task and an external pane never anchor (`splitAnchorFor`).
  `docs/sessions.md`.
- **Provider adapters normalize; they do not fork the cockpit.** Claude hooks call
  `applyHook`/`applyStatusline`; Codex App Server methods pass through
  `providers/codex.ts` into `applyAgentEvent`. Phase, attention, inspector, files,
  approvals, context, usage, roster and history then read the same `Sess`. A provider
  with no adapter has no `session-state` capability and gets the explicit terminal-only
  card; never invent a phase for it, because a badge nothing can clear is worse than no
  badge. An agent nobody here runs (OMP, OpenCode) is not adapted here at all: an
  extension inside it speaks the agent protocol. Its folder in episko-integrations is
  vendored into `src/providers/integrations.json` by a daily bot PR, which is all it takes
  to launch it (docs/agent-protocol.md); never hand-edit the vendored files. Such a session
  is marked *community*, and the revive watchdog never types into it.
- **A pane glyph that isn't a phase lives in two tables that must move together**:
  `sidebarview.ts`'s (`❯` shell, `»` agent) and `tray.ts`'s `SHAPE` plus `icons.rs`'s
  `shape_sdf` (`chevron`, `dchevron`). The tray once spelled every kind of pane with the
  phase vocabulary and drew a live shell as an idle agent.
- **A pane's WebGL context comes from a small LRU pool** (`attachWebgl`/`detachWebgl` in `terminal.ts`, `GL_POOL_MAX` = 8). Both simpler designs (a context per pane for life, dispose-per-deactivation) were tried and are wrong; `docs/architecture.md` says why, along with the ended-pane scrollback rules.
- **A claude pane's keystrokes are filtered before the PTY sees them.** They go through `claudeInput` in `terminal.ts`, which swallows a fast double `^C`. xterm keeps only **one** `attachCustomKeyEventHandler` per pane: a new key rule belongs in `claudeInput`/`claudeKeys` (claude), `shellKeys` (shell) or `clipboardKeys` (task), never in a second handler.
- **A path in a pane is only a link once disk says so.** ./termlinks proposes readings
  of a line (a folder a person named has spaces in it, the agent may have broken the path
  across lines of its own, and a `printf` puts a literal `\n` inside the token),
  `resolve_link_path` answers which exists, and nothing is underlined until one does.
  That check is the whole safety margin: it is what lets the proposals be greedy, and it
  is why there must be no second "does this look like a path?" test at a call site — the
  same half-off switch the sound rule warns about, one layer down. A relative candidate is
  tried against the pane's **live cwd first** (`session_cwd` — a shell that has `cd`ed
  reports its directory to nobody), then its drift dir, then its workdir, then the
  ancestors of everything in its Context card, which is what resolves a path an agent
  shortened against a root it never ran in. It opens on **MOD+click only** (`modClick` in
  ./terminal): xterm activates on any mouseup whose mousedown shared the link, so a focus
  click, a drag along a path and a double-click (which fires twice) each opened one, and
  `open` on a directory is a Finder window. And a backslash is a **separator, not an
  escape**, wherever the escape table cannot explain it: `\t` cut `C:\repo\tests\x.ts`
  down to a prefix that always exists. `wireLinks` runs on **every** pane (claude,
  agent, shell, task): a path in Codex's output is the same path, and a shell pane has no
  Context card behind it at all. The OSC 8 half stays http(s)-only, because a program
  chooses that URI, not us.
- **Copy/paste in a shell or task pane is Ctrl+Shift+C/V**, read/written via `tauri-plugin-clipboard-manager` (never `navigator.clipboard`, which raises OS permission prompts) and pasted through `term.paste` (never `write_pty`, since bracketed paste and `\r\n`→`\r` must still apply).
- **A `[data-*]` branch is only reachable if its attribute is ALSO in the dispatcher's
  `closest()` selector.** One selector decides what `el` is; an unlisted attribute means
  `el` is null and the handler returns before the branch written for it. `tsc` is happy
  and every unit test passes, so the feature is simply dead, and only clicking it finds
  out. That is how the dashboard shipped in 0.13.0 with its entry point disconnected.
  `test/dispatch.test.ts` now compares the two halves in both directions (an unlisted
  branch is unreachable; a listed attribute with no branch silently swallows clicks).
- **Every status-bar popover carries a quick open, and its destination is checked.** The
  popovers summarise; the panel that answers in full is one click away (`popGoHtml` in
  ./footerview, `data-fgo`, `openFootTarget` in main.ts). It is **one icon in the header's
  right corner, never a row of its own** — these are menus, and a full-width button at the
  foot read as the main event rather than the way out; the name an icon owes you is its
  tooltip. That corner is why the header is one rule for the whole family
  (`.menupop .up-h, .menupop .sc-h`) and why the engine picker grew a header at all.
  `"usage"` is the Usage & spend window; **every other value is a Settings section id**, and
  a misspelt one is silent — `openSettingsOn` scrolls nowhere and the page opens at the top,
  which looks like it worked. `test/dispatch.test.ts` holds the two lists
  together. The previews in Settings › Status bar paint it with the same renderer (they are
  inert: `.fpv-pop` kills pointer events), and nothing inside one may shrink to fit that
  preview's height cap — a scroll region gets `min-height: 0` for free and collapsed to
  nothing, taking rows out of the *middle*, where the mask exists to fade the tail.
- **Read every shortcut from its binding.** `keyPrefs` (./state, from `keys.ts`) is the
  one table; `matchAction` dispatches it in main.ts, Settings › Keys rebinds it, and the
  footer popover, the palette hints and the sidebar's button titles all *read* it. Never
  compare `e.key` to a letter for an app-level shortcut, and never spell a chord into a
  label. Both were how the handler, the cheat sheet and the hints drifted apart before.
  Matching is **exact**, so a shifted binding no longer has to be written above its
  unshifted twin to fire (the old chain's documented trap). Escape stays hard-coded: it
  backs out of whichever dialog is open, so it is nine bindings, not one. A tenth lives
  in `confirm.ts` and deliberately pre-empts all of them (see the rule below).
- **Read a chord through `activeBind(keyPrefs, id)`, never `keyPrefs.binds[id]`.** That is
  the one place the master switch is applied, and `matchAction`/`shortcutRows` take the
  whole `KeyPrefs` so a caller cannot skip it. A display site that read `binds` directly
  would leave the footer sheet, the palette and the tooltips advertising chords the app
  has stopped answering. **The Settings picker is the one exception** and must stay one:
  it *edits* the stored chords, so with the switch off it still shows what you set;
  resolving through `activeBind` there would blank every row and turn "your
  chords are kept" into a lie.
- **There are two independent levels of off, and neither is destructive.** A cleared row
  (`binds[id] === null`, the ⊘ button) says *this chord is in my way*; the master switch
  says *give the keyboard back to the agents*. They round-trip separately through
  `cc-keys`, so flipping the switch back on must not resurrect rows cleared one at a
  time. Neither reaches Escape (nine dialogs rather than one action, and never bindable) or a
  terminal's own copy/paste (xterm's handler, below this layer), which is what makes
  either safe to leave on.
- **Event wiring**: `listen("pty-output" | "pty-exit" | "telemetry" | "permission" | "agent-event" | "mcp-call" | "pane-ended" | "sync-event" | "propose-step" | "tray-select")` at the bottom of `main.ts`. Claude telemetry routes by stable launch id; provider events carry `sessionId` + `provider` and are rejected if either does not match the pane.
- `applyHook` maps Claude lifecycle events and `applyStatusline` fills its model/context/cost/duration. `applyAgentEvent` maps normalized provider events onto the same state machine. Claude account limits remain in global `rl`, which holds the windows of the account **a new session would start on** (the login, or a setup-token account from Settings › Accounts): a `/login` or a change of that account swaps it with the slot rather than reading as a reset, and a token pane's readings go to its own account's slot (`docs/architecture.md`, `docs/accounts.md`); integrated-provider limits live on `Sess.rateLimits` and fan out only between panes whose non-null opaque `rateLimitScope` matches.
- **A premium model's weekly window reaches no telemetry, so it is ASKED for, and it is a
  level.** The statusLine carries `five_hour` and `seven_day` and nothing else, so Fable's
  separate allowance — routinely the window that binds first on an account that runs one —
  is invisible to every hook. ./rlprobe asks the CLI over its control protocol
  (`get_usage`, no model turn and no tokens) when the limits popover or *Usage & spend*
  opens, never on a timer. Three rules travel with it: the probe **closes stdin rather than
  killing**, or it leaves a stale `~/.claude/sessions/<pid>.json` behind; **absent
  `model_scoped` is not an empty one** (absent means nothing was learned and the last
  reading stands, `[]` is the account having no such window), and the **label is the
  server's**, so a new model bucket needs no release — reading `seven_day_opus` by name
  would have shipped a meter that is null for exactly the accounts that need it. One
  reading has no slope, so these surfaces drop the burn rate, projection and time-to-cap
  rather than printing the level back with a `~`. `docs/architecture.md`.
- **The inspector's Context card is a *set of files*, not a log of tool calls** (`files.ts`, `contextHtml`). `Sess.files` holds one entry per path with a `kind` that only ever climbs read → edited → created, because an agent re-reads what it just wrote constantly and a last-verb-wins field would demote half the edited files seconds later. It is fed from **PostToolUse**, not the Pre hook the timeline opens on: `tool_response.type` is what distinguishes a `Write` that created from one that overwrote. **Bash is deliberately not modelled** — `touch`, `>` and `sed -i` reach us as a shell string, and what they did to the tree is already answered correctly by the working-set card that reads git; the non-file tools are summarised in one line instead. The old timeline is still there under the card's `Tools` tab, one line per call, and **a row opens ./callsheet** rather than unfolding: `tool_input` and `tool_response` as ./toolio renders them, capped at capture (4000 chars a side) because a `Read` response is an entire file, and held in memory only — a tool payload must never reach `localStorage`. **A payload does not go in the rail.** 296px is ~38 characters of 10.5px mono, and every one of these is an 80–120 column artifact, so the row unfolding two `<pre>`s into it rendered a four-line patch as eleven and (with the `overflow-wrap: anywhere` that width forces) broke a diff's `+`/`−` off the lines that carry their meaning. What stays on the row is what a rail is good at — which call, how long, and the **first line of a failure's reason**, the one payload promoted out of a click because it has no other surface in the app. Two joins there are load-bearing. **Pair a call's Pre and Post hooks by `tool_use_id`, never by tool name**: the name picks the most recent open call so named, which is wrong whenever two calls of one tool overlap, and hanging an output off the wrong row is a lie the card states in full (the name match survives only as the fallback for a payload with no id). And **a failure carries no `tool_response` at all** — `PostToolUseFailure` puts the reason in a plain-string `error` — so anything reading a result has to read both fields.
- **Every ahead/behind figure is as old as the last fetch, so Episko fetches for the pane
  you are looking at.** `upstream_state` reads `refs/remotes` and never the network, which is
  why a session opened on a branch a colleague had moved used to say *in sync* and mean it.
  ./autofetch owns the rule and `tickAutoFetch` runs it: the **active pane's checkout only**,
  on arrival and on a 20s tick that mostly answers "not due" — a behind count nobody is
  reading is not worth a round trip, and one fetch serves every worktree of a repo, so the
  record is keyed by repo (`fetchedByRepo`, on `colorKey`) and not by checkout. It calls the
  same `git_action(op:"fetch")` the buttons do, quietly: **no toast, no terminal handoff**,
  since nobody asked for this one — the failure goes to the log and to the sync chip's
  tooltip, because a count frozen by an unreachable remote reads exactly like a true one.
  `git_run` gives that remote **45s** before killing it, so a failing repo is backed off
  rather than retried, and `gitBusy` is the one lock an automatic and a clicked fetch share.
  Settings › On its own; docs/worktrees.md.
- **A branch is ONE row wherever its refs live, and the button pressed says where a delete
  lands — never what may be ticked.** Local and remote were two tables with two selections,
  so deleting a merged feature branch from both places was two hunts and two clicks; where it
  lives is a *property* (the Where cell), and `anyDeletable` gates the checkbox so a repo whose
  work all sits on the remote does not open with every row inert. *Delete here* and *Delete on
  <remote>* are two buttons, and the second asks before it runs: an `on <remote>` switch that
  defaulted off made a ticked remote-only row delete nothing, and people missed it. The note
  rides **inside** the sticky action bar, because above the table it scrolled out of view
  exactly when it mattered. Two branches are refused whatever the evidence says — the trunk in
  force, and **the remote's own `is_default`**, which is the one that bites: the trunk is
  overridable, so a repo comparing against `origin/dev` finds `main` genuinely "merged into
  origin/dev" and would otherwise offer to delete it. The filter chips **narrow** and the
  select-all takes what is left ("everything merged" is Merged → All), shift-click takes the
  range in the order on screen and adds rather than toggles, and Checkouts is a **tab** of the
  same table rather than a fourth place that lists folders. **All four tick-box tables share
  one rule and one pair of controls** (./pick, `pickHead`/`pickButtons`): the tri-state tick in
  the header's own tick column and `All`/`None` in the action bar, emitting `data-dashpickall`
  / `data-dashpicknone` whichever table they are in. Maintenance's card lines are a fifth surface:
  ./pick's rule and the same mark with `data-mttick`/`data-mtpicknone`, no header tick and no `All`,
  since the cards are not a table and a fleet-wide All would always pass the cap of eight. They were three answers in two places with
  shift in exactly one table, and a **row must set `user-select: none`** or a shift-click paints
  a text selection over the table instead of ticking a range — which is what "shift-click is
  broken" actually was. **A row's right-click menu** (./projmenu's one `#ctxMenu`, a fourth mode taking a
  callback rather than host entries) starts a session on the branch — its worktree, the
  project's folder, or a worktree made for it — switches this folder to it, and sets the lock.
  **A locked branch is refused before every other rule and by every deleter**, because the
  frontend's copy of the list is one paint old: `[branches] protect` in `.episko/episko.toml`
  is committed, so the refusal is the whole team's, and GitHub's own protection is a second,
  read-only source that guards the remote ref alone. Full rules in `docs/worktrees.md`.
- **Switching a branch is a dropdown, in four places, over one verb** (`switchCheckout`;
  `switchOptions`/`midFlightText` in ./branches are the rules, so no surface grows its own).
  It switches on the pick: `switch_branch` already refuses a running task and a target checked
  out elsewhere and hands a dirty tree to a terminal, the frontend adds the half only it can
  see (a pane mid-turn), and the one confirm left is for sessions that **stay open** on new
  ground. A dialog that only ever says yes is a click, not a question.
- **The diff overlay is a review surface, and it is shaped like a pull request** — an
  index rail that is always on screen and file headers that **stick** to the top of the
  scroller. Both exist for one question the old single-column list could not answer
  without scrolling back up: *which file am I in*. So `.dfile` must never regain
  `overflow: hidden` (it would make each section its own scrollport and the sticky header
  would then stick to a box that never scrolls, i.e. not at all), **a fold must address its
  section by index** (`fileSection`, the lookup the rail and *expand all* already used) rather
  than by walking up from the header, which since the chips joined it in one sticky box lands
  on that box and silently folds nothing, and the rail's spy
  allows **one header's height of slack** — "the last header above the top edge" is wrong
  by one file for the whole handoff, while an arriving header is pushing the outgoing one
  out. Everything about what a hunk *means* is ./diff's, not the view's: which deletion
  became which addition is decided by **similarity, not position** (an agent's commonest
  edit is three comment lines added above one changed line, which positional pairing gets
  wrong and then offsets the rest of the run), and the word marks inside a pair are
  dropped entirely below a similarity floor, because a rewritten comment lit up in nine
  fragments says less than the row's own colour already did.
- **Code health is a signal, never a gate, and it never delays the diff.** The chips on a
  changed file (`health.rs` measures, ./health decides, ./patchview draws) land on a
  *second* pass: `project_health` reads every file in the project to build its duplicate
  index, so the overlay paints the patch first and `applyChips` inserts into the DOM that
  is already there rather than repainting it — a repaint would reset every fold, lose
  where you had scrolled to, and destroy the node under the pointer. Three rules hold
  whatever else changes. **The backend answers facts and the frontend owns thresholds**
  (`p90_code_lines` is the one project-wide number, because "big" is relative or it is
  nothing), so a `[health]` table in `.episko/episko.toml` changes behaviour without a
  rebuild — and `clampHealth` refuses a 0 at the boundary, since a threshold of 0 fires on
  every file. **`measured: false` must never render as clean**: a file the backend could
  not read carries a row of zeroes and every one of them is meaningless. And **a rule that
  fires on ordinary code is worse than no rule** — `.unwrap()` was the obvious silenced-error
  pattern and is deliberately absent, because it appears 156 times in `git.rs` alone and a
  chip on every Rust change teaches you to ignore the row that matters. Four more of that
  last kind, each found by pointing the rules at real code rather than at a fixture:
  **strip the visibility modifier before naming a function** (`pub(crate)` carries its own
  parentheses, so the name search read `pub` for the whole Rust backend, and `pub(crate)
  struct` slipped past the keyword rejection to register as a function); **blank string
  literals and skip non-source paths before matching a silenced error** (the CHANGELOG entry
  *announcing* the rule earned a red chip, and the pattern table earned six on itself);
  **only a declaration can win the length chip** (a call with a trailing block keeps the
  callee's name, so on every vitest file the longest "function" was the `describe`); and
  **nesting is measured from the enclosing function in both families**, with the indent step
  detected per file — absolute depth made one threshold mean two things, and a hard-coded
  four columns made the rule silently *never fire* on 2-space Python or YAML.
- **A finding is selected, not flashed, and it is copyable.** Clicking a chip lights every
  line it covers and stays lit until you pick another or click it again; a repeat click on
  a finding with several *places* walks to the next one. Two lists, deliberately: `Chip.lines`
  is everything to mark (a complex function marks the whole span the change added inside it)
  and `Chip.places` is what a click walks (that same function has exactly one) — conflating
  them made a chip claim "200 places". The chip row shares one sticky box with the file
  header (`.dftop`), because the control that walks between marks a hundred lines apart has
  to still be on screen when you get there. And **copy findings** puts them on the clipboard
  as text written for a session to act on: the premise of the whole feature is that you are
  reviewing work you did not type, so the fix will not be typed by you either, and a chip you
  can only look at makes you the courier. Clipboard via `tauri-plugin-clipboard-manager`,
  never `navigator.clipboard` (an OS permission prompt).
- **A Claude pane may be on the ALTERNATE screen, and then it has no scrollback to jump.**
  Claude Code has two renderers, a documented setting: `tui: "fullscreen"` (the flicker-free
  alt-screen renderer with its own virtualised scrollback; `?1049h` + `2J` at startup, mouse
  grabbed, never leaves) and `tui: "default"` (the classic main-screen renderer, which prints
  into the terminal's history like anything else). On the first, `buffer.active` is one
  screen, `baseY` is always 0, `scrollToLine` moves nothing (every click logged `view 0 → 0`)
  and a marker is a row the next frame overwrites — the first cut jumped to the prompt bar and
  the second highlighted whatever happened to be on screen. **So the outline has one path per
  buffer kind, and requires neither renderer**: it branches on `buffer.active.type`. On a
  normal buffer (the classic renderer, a shell, a task, any provider that prints) the question
  is found in the scrollback and xterm jumps to it. On the alternate screen the conversation
  belongs to the TUI, so ./terminal **asks the TUI to page**, with its own keys (`PageUp`/
  `PageDown`, `Ctrl+Home`/`Ctrl+End` — its key table, each probed against the real CLI),
  re-reading the screen after every page until the question is on it. Keys, not the wheel: a
  notch is `scroll:lineUp`, one line, and had to be measured, while a page is deterministic
  and never longer than a screen. None of these can put a character in the composer or
  confirm anything, which is what keeps this off the list of two places Episko types at a
  session.
- **The question is found by its TEXT, never by a coordinate taken at the submit.** A marker
  registered on `UserPromptSubmit` cannot be the answer even on a normal buffer: the hook
  fires as you press Enter, so it lands on the input box's cursor row while the REPL commits
  the message *above* it a frame later. ./outline owns the match (`promptKeys`, `normLine`,
  `lineHasPrompt` — a short question must *lead* its row, since `includes` on "go on" matches
  anything, and the key is retried short for a REPL that wrapped the message itself);
  ./terminal walks the wrap-runs and, on a plain scrollback, takes the nearest hit at or above
  the submit marker it kept as a hint. A hunt on the alternate screen starts from the **nearer
  end**, which the list can only name when it starts where the conversation does
  (`huntFromTop`: a resumed pane's does once the seed has restored what came before, and
  anything else is hunted from the live end — judging it by list position alone sent every
  click to the top of a fourteen-hour conversation), and stops when a page stops changing
  the screen — that is the far end (`screenShift` reads 0, and it reads a move in **either**
  direction, or the rows that never move outvote a page forward) — or when its
  time budget does; a write is not a redraw, so "no change" is only believed after the full
  wait, or the footer's own repaint ends the hunt on step one (that shipped). A turn
  Claude submits *for* you — a background task's notification, a `!` shell line, a slash
  command's echo — fires `UserPromptSubmit` like any other and is dropped by `isEnvelope`
  on **both** paths, or the panel fills with `<task-notification>` where the questions
  should be (that shipped too). Prompts are
  **in memory only**, like a tool payload, and `/clear` empties the list while `/compact`
  and `/resume` do not. A **resumed** pane seeds its list from the provider's transcript,
  once, and from the whole of it: the mirror's 512KB tail read holds none of a long
  conversation's questions. `docs/sessions.md` has all of it.
- **A turn the API killed ends in `error`.** `StopFailure` sets `Sess.apiErr`; **`endTurn` is the single place that decides done vs. error**; every surface reads `phaseText(s)`, never `PILL_TEXT[s.phase]` directly. The trap (a 60s idle nudge that relabels the failure) shipped once; see `docs/architecture.md`.
- **`done` is not an absorbing state, and a queued prompt is not the end of a turn.**
  Claude Code fires `UserPromptSubmit` the moment you press Enter, mid-turn included, so
  the running turn's `Stop` arrives *after* it — `Sess.queuedPrompt` (set from `working`,
  consumed by one `Stop`) is what stops that `Stop` being read as "your turn". And the
  tool guard in `applyHook` is bounded by `STRAGGLER_MS` rather than by `s.phase ===
  "done"`: unbounded, one `Stop` silenced every later `PreToolUse`/`PostToolUse` and the
  row claimed your turn for the whole of the next turn. Both shipped; see
  `docs/architecture.md`. And **an envelope never queues**: the notice that a background
  task finished fires the same hook mid-turn, but the running turn answers it in place and
  gets one `Stop`, so queuing it spent that `Stop` and the pane sat ● after its answer
  (`isEnvelope`, the list the outline drops). That shipped too.
- **A prompt that was never dispatched leaves `thinking` with nothing that can end it.**
  `UserPromptSubmit` fires at Enter, so a prompt cancelled with Esc (or edited and re-sent)
  from a *finished* pane starts no turn, gets no `Stop`, and gets no idle `Notification`
  either — text back in the composer is not an idle REPL. `applyStatusline` calls it `idle`
  after `TURN_STALL_MS` (3 min), and only when **both** clocks are stale: `phaseSince` and
  `apiMsSince`, since `cost.total_api_duration_ms` is added to as a request *completes* and
  is flat through any single in-flight response. `idle`, not `done` — nothing was asked of
  you, so no badge or chime is invented. `thinking` only (`docs/architecture.md`).
- **A turn that ended while its agents run on stays `background`.** The `Workflow` tool returns a run id in ~2s and `Stop` fires while its fleet runs for another twenty minutes, so `done` alone stopped meaning "your turn". `Sess.fanout` holds the run (named from the `PreToolUse{Workflow}` payload, with no disk and no backend) and **`Sess.agents` holds the agents still up, keyed by the `agent_id` both `Subagent*` hooks carry** — identity rather than a counter, for the same reason a tool call's Pre and Post pair by `tool_use_id`. Read it through `liveAgents`/`liveCount`, never by `.size`: an agent a *newer* fan-out inherited is stamped `orphanedAt` by `startFanout` and ages out on its own short window, because the hour that guards a live fleet only guards a ghost once the run that would report its Stop has been replaced (that is the "34 / 36" bug — see `docs/architecture.md`). `statusKey` answers `"background"` for a live fleet, and `needsYou` says no. **Never add a status to `GLYPH`/`GCLASS` without also adding it to `tray.ts`'s `SHAPE`**; see `docs/architecture.md`.
- **A `localStorage` write on the telemetry path is a disk write**: statusLines land every ~10s per session. Three cadences, chosen deliberately: eager (`cc-usage`, small and unreconstructable), only-when-changed (`cc-cost-base`), floored and flushed on quit/midnight (`cc-usage-detail` 30s, `cc-io` 60s). Cap anything keyed by day. Sizes and reasoning: `docs/architecture.md`.
- **A model is named on read, and both spellings must land on one name.** The transcript
  scan stores `message.model` verbatim and the live provider rows store `Sess.model`, so
  `usage.rs` never spells a family: ./usage's `modelName` turns `claude-fable-5-1` and the
  statusLine's "Claude Fable 5.1" into one key, or a day's tokens draw the same model twice.
  It is idempotent (a store may already hold a named key) and it names *everything* — the
  fixed opus/sonnet/haiku/other columns it replaced filed a whole provider under `Other`.
  ./usageview owns the colours; `modelSeries` owns the order and which version wears the hue.
- **An infinite animation and a `backdrop-filter` are a per-frame GPU cost, not a
  one-off.** Each pins the WebView2 compositor to the monitor's refresh rate for as long
  as it exists — 144Hz on a Windows desktop against the 60 this was designed at, which is
  why the complaint arrived from Windows and not from the Mac. Two rules follow. **A
  dialog that stays mounted at `opacity: 0` must not keep its blur**: eighteen do (that
  is what lets them fade), and each was a live render surface for a panel nobody can see,
  so the blur is gated on `:not(.show)`. And **the switches are ./motion's table and
  nothing else** — `fx-still` (cancel), `fx-flat` (no blur) and `fx-idle` (paused while
  the window is in the background, applied by main.ts's `onFocusChanged`), all put on
  `<html>` by ./actions' `applyFx`. `fx-still` is a deliberate *superset* of the OS's own
  `prefers-reduced-motion: reduce` — it flattens every transition where reduce names
  eight and tames a ninth — but the two must agree on the four **substitutes**, the
  places where an animation carries a state rather than decorating one and ending it
  would delete information; `test/motion.test.ts` fails if those lists drift apart.
  The cancel and the pause are separate on purpose — a paused animation resumes
  mid-cycle, where a cancelled one would restart every session's glyph in lockstep.
- **Persistence is all `localStorage`**, every key prefixed `cc-`; `grep '"cc-'` for the current set.
  A new key goes in `SYNC_KEYS` **and** in one of ./channel's two lists: a preview build keeps an
  `own` key apart from stable's, so a key in the wrong list is either a setting that leaks into
  stable or a record a return to stable loses.
  **Every read of one narrows rather than trusts.** `state.ts` reads its preferences at
  module scope in the module everything else imports, so a `JSON.parse` that throws there
  is a blank window before any UI exists to say why — and a stored value is not safe just
  because we wrote it (a crash mid-write truncates, and these are the keys people hand-edit).
  A parseable value of the wrong shape is the sharper half: `"null"` and `"[]"` survive the
  parse and only fail at the first property access, somewhere else entirely. Read through
  **`store.ts`** (`readObj` / `readList` / `safeParse`) or a narrowing local (`strMap` /
  `strList` / `favList` / a `clamp*`), never a bare `JSON.parse`, and discard a bad value on
  its own rather than letting it take the session (`test/store.test.ts`, `test/state.test.ts`).
- **A path is compared by exact string, so it has ONE spelling: precomposed (NFC).** The macOS
  folder dialog hands back `o` + U+0308 for an `ö` that Claude, git and the backend's
  `norm_path` all write as one code point, and a project picked that way lost its scoped
  History, its dormant row and every past-session read, since Claude files the transcript
  under the precomposed slug. ./format's `nfcPath` takes every path that enters from the OS,
  the `cc-` readers repair what they stored before (`favList`, `pathMap`, `clampGroups`, the
  icon and roster reads), and `project_transcript_dir` encodes from the precomposed spelling.
- **Debug console** (🐞, bottom-right): in-app event log + live state via `dlog()`/`dbgSnapshot()`; flags unrouted telemetry and JS errors; mirrors a snapshot to `$TMPDIR/cc-launcher/episko-debug.json` for external tools. The snapshot is state-of-now and does not survive a crash. The durable timeline is the rolling `episko.log` (+ `panic.log`) in the OS app-log dir, which every `dlog()` tees into via `log_frontend` (`docs/architecture.md`).
- **A leak that takes fifteen hours cannot be diagnosed from a snapshot.** `dbgSnapshot`
  is state-of-now, so the *growth* half is **Settings › Diagnostics** (./perf decides,
  ./debug samples): one reading every few minutes, teed into the rolling `episko.log` via
  `log_frontend` — **never `dlog`**, which would push real events out of the 400-entry
  ring the panel exists to show. Three rules. It **ships off** and the tab says why, since
  the recorder has to be armed before the day it is needed. A counter's `kind` decides
  what it may accuse: only an unbounded `growth` one, never a `level` (scrollback lines
  saturate at their ceiling by design) or a `rate` (a total that counts is not a leak) —
  the health.ts rule, one level down. And **no verdict under half an hour or across a
  reload**: a busy turn makes any counter look alarming, and the reload that fixes this
  bug resets every one of them to zero, which reads as a cure. The tab's other three rows
  are the inspector (the `devtools` Cargo feature ships it in release builds), the
  scrollback limit, and the reload itself — a button because it *looks* like it kills
  your fleet and does not.

## App-wide rules

- **Episko writes almost nothing outside its own storage.** In a user's repo: only `.episko/{tasks.toml,episko.toml,notes.toml,digest.md}`, always through `toml_edit`/read-modify-write so hand-written formatting survives, and always asking before creating a new committable file. Inside `~/.claude` there are four writes. *Move session* moves a transcript. A handoff recipient files the received transcript and the memories ticked to come with it, never overwriting either (a new memory only adds a line to `MEMORY.md`). A handoff sender archives its own transcript. Both handoff writes wait for the server's `done` (docs/handoff.md). The memory stream, with both switches on, writes, replaces or removes files under `<project>/memory/`; it replaces or removes a file only while it is still the copy last agreed, puts a conflict beside it as `<name>.from-<device>.md`, and only appends to `MEMORY.md` (docs/sync.md). Everything else is `localStorage` and the app dirs. Nor does Maintenance's ssh check write under `~/.ssh`, whatever the user's config asks: its own options hold it to that (`SSH_OPTS`, docs/maintenance.md).
- **The app has three lists of files, and they must describe a path the same way.** The
  working set (git, `wpeekHtml` → the peek — drawn in every host that asks about one: the
  inspector, the external mirror, the ⑃ dialog's fact and the dashboard's Working set card,
  but one list, one row (./patchview's `fileSetHtml`) and one viewer), the Context card (the hook stream, `files.ts`)
  and the explorer (`explore.ts`, the project index). The explorer is the superset: its
  scope chips are *filters* over the other two rather than a fourth idea, it reuses their
  marks and colours, and a row's ↵ hands a changed file to the peek rather than growing a
  viewer of its own. Adding a fourth place that lists files means adding it to that join,
  not beside it (docs/explorer.md).
- **The stage has one owner**: `activeId` and the `mirror` pointer (`{kind:"ext"|"past"|"dash"|"fleet"|"review"}`) are mutually exclusive, and `takeStage(show)` in `dom.ts` is the only code that may touch `#extPane`/`#dashPane`/`#fleetPane`/`#reviewPane` and the `stage-*` grid classes. **`takeStage("home")` is the fleet screen** (`setStageHome`, wired in main.ts): every exit from the stage — the last session closed, a dashboard or a mirror stepped out of, the boot with nothing restored — lands on the all-projects dashboard, so *no sessions running* is not a screen this app has. Add a stage kind by extending `Stage`, never by poking `hidden` at a call site — and note that **`tsc` cannot flag a widened `mirror` union**: `setMirror` still accepts every call and every `mirror?.kind === "x"` site still compiles, so the thirteen read sites have to be walked by hand.
- **Back/forward records in ONE place and reopens through the openers.** `renderAllNow`
  compares the stage against ./nav's cursor (`visit`); every `takeStage` schedules that pass, so
  a step, which moves the cursor first, records nothing. A flow that closes a pane, **awaits**,
  then stages its replacement must `holdNav()` (./dom) across the await, or the neighbour the
  close fell to becomes an entry. A location is a session (a tiled run
  group counts once) or a copy of `mirror`; a split shell and every dialog are not entries.
  `openLoc` in main.ts reopens through `setActive`/`openDashboard`/… and never `takeStage`.
  `docs/sessions.md`.
- **Three orthogonal facts decide a launch**: `defaultAgent` (**what** runs — Claude Code by default, overridable per project via `agentByProject` and for one launch by the New session dialog's agent chip, `opts.agent`; resolved by `pickAgent` in ./types), `termEngine` (**where** its terminal lives), and the selected provider's entry in `permissionModes` (**how** it starts). The first and third can be answered per project (`agentByProject`, `cc-proj-prefs`), so a launch site reads `effectiveAgent(colorKey)` and `permissionModeFor(provider, colorKey)`; the bare `permissionModeFor(provider)` is the global value and only Settings may show it. Provider adapters own the choices; backend whitelists own their CLI mapping. `launch()` forks on the provider before it builds anything; a resume carries its original provider, while new sessions and dashboard issue dispatch follow the project preference (`docs/sessions.md`).
- **A background shell's log is addressed by the transcript path it had AT START, under
  a root we have to go and find.** An agent's `Bash{run_in_background:true}` is how every
  dev server in this app gets started, and Episko sees it for free:
  `tool_response.backgroundTaskId` on a PostToolUse it already receives, with the output
  at `<root>/<slug>/<uuid>/tasks/<id>.output`. Only the `<slug>/<uuid>` half genuinely
  mirrors `transcript_path`. **The root is not ours and cannot be derived** — it is
  `${CLAUDE_CODE_TMPDIR ?? "/tmp"}/claude-<uid>`, and the `env::temp_dir()/claude` we
  used to build has never once existed on a Mac (macOS ignores `TMPDIR` here — measured,
  not inferred), so every row sat at "starting…" for the life of the feature with `tsc`,
  vitest and cargo all green. So `bg_log_roots` probes a **ranked candidate
  list** (both directory shapes on every OS; only the order differs per OS, and no
  platform's row is asserted as the only possible answer), the winner is remembered in
  `AppState.bg_root` and invalidated rather than defended, and anything resolving below
  the first candidate raises `bglog-health` the way a re-bound telemetry port does — the
  feature still works and the app says so anyway, which buys one release of warning
  before the fallback stops matching too. But Claude mints a **new** session dir on
  `/clear`, `/compact` and `/resume`, so re-deriving the `<slug>/<uuid>` half later
  points at a directory that has never held the log. `BgServer.transcript` is captured
  when the shell is recorded and never recomputed (./servers, ./types); widening the
  ROOT must never re-derive it. Same trap as the `X-CC-Session` rule above, one level
  down.
- **Stopping a server is asked of the agent while the agent can hear, and killed once it
  cannot.** The agent holds `TaskStop`, believes the server is up, and goes on saying so
  after a kill it never saw. So while its Claude session is live, ./serversui prefills
  `TaskStop <id>` and the human presses Enter (the `handToTerminal`/`sendOutputToSession`
  contract). Once the session has ended or gone there is nobody to ask, and ✕ becomes
  `kill_listener` on the pid the kernel says holds the server's port. A listener whose pane
  exited is an **orphan**: ancestry dies with the pane, so `session_ports` keeps it only
  because a poll saw it under that pane first (`AppState.seen_ports`, forgotten the poll
  its socket closes, so a reused pid cannot inherit it). One started and orphaned inside a
  single poll is never seen; catching those would need a *project*-level answer.
  **`kill_listener` re-checks at the kernel** that the pid still holds that port and is
  ours before killing its tree, because the row it came from is one poll old.
- **The kernel is the authority; a parsed log line is a guess.** `session_ports`
  (external.rs) walks every listening TCP socket back up the ppid chain to a pane's PTY
  child — measured **eight** hops from a `vite` leaf to `episko.exe`, well inside
  `is_descendant_of`'s cap — and that is the only signal that can see a server nobody
  announced: one typed by hand into a shell pane, or one whose banner nothing parses.
  `reconcilePorts` joins the two in a three-step ladder (a port a record already names
  is that record's → **one** silent record *that could be a server* and **one** loose
  port are each other → the rest get rows of their own), failing closed the moment
  either side is ambiguous.
  **`usefulPort` runs first and matters**: one real `wrangler dev` holds five listening
  sockets, of which four are Node's inspector and kernel-assigned control channels, so
  an unfiltered scan puts four pieces of noise in front of one useful row. And
  **`reconcilePorts` mutates**, so it belongs to the poll and never to a render pass.
- **A process tree that outlived its pane is listed, not guessed at** (docs/stack.md). Windows
  kills no child with its parent, so a dead dev script leaves its `vite build --watch` running
  with no port to find it by; nine of them held 13 GB once. Each poll records every process under
  a pane by pid **and start time** (`seen_procs`), and one no live pane holds any more is shown
  under *Left behind*. A folder match only ever accuses a runtime, never an editor's process.
  Closing a pane ends its work through **one plan** (`kill_plan`: its job's pids on Windows, its
  start-time-checked descendants, what a poll recorded), which the close preview shows first.
  `cc-pane-kill` defaults to **safe**: an editor, a browser, a windowed app and a shared build
  daemon a pane launched survive, with everything under them. The first three do not when they
  run from the pane's own folder (a dev build is the pane's work), and none does when a worktree
  removal is deleting the folder it runs from or sits in. A safe pane job never carries
  `KILL_ON_JOB_CLOSE`, so a crash leaves the work running (docs/sessions.md § Closing a pane).
  Never `taskkill /T` a tree nobody computed: kill by pid with the start time re-checked. What a live pane runs is listed
  too, with the agent's own MCP servers and every wrapper folded, or each pane is thirty rows.
- **The header lists three sources on different rules, because it is for what is
  otherwise invisible.** An agent's background shell has no pane, no row, nothing on screen, so
  **every** one is listed, but only one with an address is called a *server*: `bgKind`
  splits the popover into **Running servers** and **Background jobs**, and only the first
  heading counts toward the pill. An Episko **task** (`just dev`, a VS Code task,
  an npm script) already has a pane, a sidebar row, a glyph and a phase, so it appears
  **only once it has announced a URL** — the one thing its pane cannot give you. Same
  reason a failed *task* never appears here and a failed *shell* does: the sidebar has
  already gone red about the first. A bare **port** is listed when nothing else explains
  it, which is the only way a server started by hand in a shell pane has ever been
  visible. Stopping differs with the source and honestly so: Episko owns a task's PTY, so
  ✕ there is a real `closeSession` (what the pane's own ✕ does), an agent's shell is
  asked (see above), and a port row's ✕ kills the pid holding it, behind a confirm, since
  nothing else will ever stop a server typed by hand or left behind by a closed pane. A
  kill ends the records that named the port as *stopped* (`markKilled`), or the kill's
  own non-zero exit sentinel would paint the pill red. **Dismiss stops nothing**: it
  only clears a row that has already ended.
- **Claude Code backgrounds things nobody chose to background.** Any Bash command still
  running at its **120s timeout** is auto-backgrounded with `run_in_background` UNSET —
  12 of 143 real payloads, and they are `npm ci`, `pytest`, `vue-tsc`, `gh run watch`
  polls and `until …; do sleep …; done` waits, which is how a one-shot `python3 -c` once
  reached the header calling itself a running server. `tool_response.timedOutAfterMs` is
  how we know, `isJob` is the only thing that reads it, and what it decides is narrow:
  such a record may **never silently adopt a loose kernel port**, because nothing about
  it says it opened one. It does **not** decide the heading — that is `bgKind`, and it
  splits on *evidence* (an address, announced or adopted) rather than on the command
  string, for the same reason ./health has no `.unwrap()` rule: a rule that fires on
  ordinary commands teaches you to ignore the row that matters.
- **A turn that ended on top of a job says so, and still needs you.** `statusKey` answers
  **`donebg`** (⧗, in *done's* green) for a `done` pane with a live background shell that
  announced no address — a CI watcher, a build, a test run. `needsYou` and `urgencyRank` read
  the phase and are deliberately untouched: unlike a fan-out (◐, which suppresses the badge
  because its agents report back into the turn), nothing here will continue the conversation,
  so the agent is waiting on you either way and only the glyph differs. A **server** (`bgKind`:
  it has a URL) keeps the plain ✓ — infrastructure you left running, already counted by the
  header pill; a glyph that fires on every pane with a `pnpm dev` behind it teaches you to
  ignore it. `liveJobs`/`jobWaiting` are spelled in ./types rather than read from ./servers,
  which imports it.
- **A task's server URL is latched as its output streams, never rescanned from `tail`.**
  `run.tail` is a rolling 40 lines, so a dev server's banner is gone from it seconds
  after the first HMR line — a URL read back off the tail would appear and then silently
  vanish. `foldPages` folds **every** address per line in main.ts's `pty-output` handler
  into `run.pages` (`run.url` is the first), and is **stricter than `serverUrl`**: a URL
  counts only on an announcing word or a label (`▶ Frontend http://…`, `docs: http://…`),
  never on a command echo or request log, because its answer sticks and a stray
  `curl http://localhost:9999` would otherwise put a wrong address on the row permanently.
  **On one port the named host wins** over `localhost`/`127.0.0.1`: a project serving on
  `wirksam.localhost` does it for its cookies and CORS, and vite's `Local: 127.0.0.1` line
  opened the frontend on the wrong origin.
- **A server that died on its own keeps its row; one that was asked to stop does not.**
  A dev server exiting on `EADDRINUSE` two seconds in is the commonest way this goes
  wrong, and dropping the count 1 → 0 would be the exact silence the feature exists to
  end — so a **non-zero** exit persists (red pill) until dismissed, the rule task panes
  already follow. `exit === 0` (a background one-shot finishing) and `exit === null` (a
  kill somebody requested) are not news and leave. `liveServers` is what the poll
  re-reads, `shownServers` what the popover draws; keep those two questions apart, or a
  dead log is re-read every four seconds forever. **Two further endings carry no exit
  code at all**, and that is the point: a record whose root was found and whose log never
  appeared **retires** ten minutes after the log went MISSING (`endReason: "stale"`;
  measured from `missSince` rather than from `startedAt`, or a log read all afternoon and
  then deleted would be given up on four seconds later as *log never appeared*), and a
  pane's own `pty-exit` **ends** every live record it started
  (`"session"`) rather than clearing the array, which would delete the crashed-server
  rows this whole rule exists to keep. Both are `exit: null`, so `failedServers` never
  sees them and the pill never goes red for something that did not fail — and `endReason`
  is what stops "nobody could find it", "somebody asked for this" and "it exited" from
  collapsing into one word. Retirement fires on `reason === "notYet"` alone: `noRoot` and
  `ambiguous` are an outage in our own probe, and a probe outage that quietly retires the
  fleet is a worse silence than the one being fixed.
- **`needsYou` is the raw fact; `attnPending` is what you count at the user.** A session
  you have been to since it finished leaves the badge, the tray title, the palette's
  "Needs you" group and a collapsed group's glyph (`Sess.seenAt >= Sess.attnAt`, ./attn);
  a blocking permission never leaves any of them, because looking at one is not answering
  it. `attnAt` is stamped in **one** place — `syncAttn()`, the first line of
  `renderAllNow` — never at the five events that can set it, and never from `phaseSince`,
  which a permission does not move. Don't fold the filter into `needsYou`: `syncAttn`
  asks that one, and the two would then flip each other every paint (`docs/architecture.md`).
- **A pending ask is retired by the call it gated, never by the next call to start.** Claude
  runs tools in parallel and a subagent's hooks arrive under the **parent's** id, so on a busy
  pane another `PreToolUse` lands a second or two after every question — `clearPending` there
  took the ◆ out almost as fast as it appeared and answered the still-held request `terminal`,
  which is what made this look intermittent instead of broken. `releaseAnswered` (./permissions)
  retires only the asks whose call reported back (`PostToolUse`/`PostToolUseFailure`); anything
  else waits for a turn boundary. The join is the **tool plus its command** — Claude's
  `PermissionRequest` payload carries no `tool_use_id` — so both sides run the same `permCmd`
  over the same `tool_input` (`docs/architecture.md`).
- **Every yes/no question goes through `ask` in `confirm.ts`, and nothing is ever asked
  natively.** `ask()` from `@tauri-apps/plugin-dialog` draws an OS box — system font,
  system button order, no way to mark which of the two answers deletes something, and
  the message flattened to one blob — so all ten confirmations were moved into the app's
  own skin. `confirm.ts` keeps the plugin's exact signature (`ask(message, { title, kind,
  okLabel, cancelLabel })`), so a call site changes only its import. `kind` is not
  decoration: `info` gets the accent button, `warning`/`error` get the red one. The
  message stays plain text — `dialogBody` (./format) reads its blank lines, bullets and
  backticks — so wording is edited where it is written, not in markup.
  **`open` is the one native dialog left**, deliberately: that is the OS file browser,
  and imitating it in-app would be strictly worse. `test/confirm.test.ts` fails if any
  other export of that plugin comes back.
  The dialog also owns the keyboard while it is up: a **capture-phase** `keydown`
  registered at module scope (so it beats main.ts's, whose listeners are added later in
  the same phase on the same target) calling **`stopImmediatePropagation`** — plain
  `stopPropagation` leaves main.ts's own capture listener for `reveal` live behind the
  modal. Esc, the cancel button and a backdrop click all resolve `false`; a second
  question raised while one is up **queues** rather than replacing it.
- **No tooltip is drawn by the browser.** `wireTips` (./dom) moves every `title` into `data-tip`
  on hover, before the browser picks one to draw, and draws it as `.tip`, so `title=` stays the way
  to write one. Once hovered `el.title` is `""`: never read a tooltip back from the DOM. A tooltip
  of a surface's own (the usage heatmap's) takes its own attribute, or both draw (docs/native-ui.md).
- **A permission the OS asks about is Episko's problem even when it is an agent that
  reached.** macOS blames the *responsible* process, so a session reading another app's data
  raises a dialog in our name. Settings › Privacy (macOS only) explains it, probes the one
  grant that can be given in advance, opens the pane and undoes a denial — and offers full
  disk access without ever recommending it, because every agent inherits it (docs/macos-access.md).
- **A sound is raised, never decided at the call site.** Every trigger calls `playSound(ev)` unconditionally and lets `sound.ts` answer; a second "are sounds on?" test anywhere is a switch that turns half the feature off (`docs/sounds.md`).
- **Episko presses Enter for you in exactly two places**, and it must stay two: `tickRevive` in `actions.ts`, bringing back a session whose turn the API killed, and the Dependencies **dispatch**, whose sheet holds the whole brief in an editable box and so *is* the reading (docs/dependencies.md) — and where the `\r` must be a `write_pty` of its own, a beat behind the text, or the REPL reads it as a paste. Everything else that puts text in a terminal — the issue/PR dispatch, `sendOutputToSession`, `handToTerminal`, ./serversui's `TaskStop`, Maintenance's verbs and a maintenance session's panes — prefills and stops, because a human is there to read it before committing. The revive path exists precisely because nobody is. Every rule about when it may do that lives in `revive.ts` and is tested (`docs/sessions.md`); the driver decides nothing, and a new "should we retry this?" test at a call site would be the same half-off switch the sound rule above warns about. The outline's **paging keys** are not an exception to any of this: `PageUp` and `Ctrl+End` can put nothing in the composer and confirm nothing, and they are exactly what the user's own keyboard would have sent. Nor is **handoff**: its brief runs headless after the pane is gone, and a received session resumes through an ordinary `launch({resume})`, so neither types into a PTY. Nor is an agent's **`start_session`**: its brief is Claude's argv at spawn (docs/mcp.md § Sessions). Nor is the fleet's **`ask_session`**: a headless fork of the transcript, never the pane (docs/mcp.md § Fleet).

## Deep dives (`docs/`)

The full design notes (the shipped-bug histories and every invariant's reasoning) live in `docs/`, split out of this file. **Read the matching doc before working on an area.** The one-liners here are only each doc's sharpest rule.

- **`docs/testing.md`**: the gates in full, the cfg-flip trick and its limits, coverage caveats, the fixture-path trap.
- **`docs/tasks.md`**: runnables (`tasks.rs`, `▶ Run`, ⌘⇧B, run groups, run-on-stop, overrides). Discovery never executes the project; `dependsOn` is memoised (one chord once launched 27 panes for 11 tasks); a login shell does **not** give a task the user's PATH; Windows `CreateProcessW` cannot run a script; what can't run says so rather than disappearing.
- **`docs/releases.md`**: `CHANGELOG.md` has three consumers that must never disagree; the gate is on the PR rather than the tag; don't reintroduce the fresh-install guard. A preview build (the `preview` branch, one prerelease) never reaches `releases/latest` and keeps its settings under its own prefix, so a preview may add a key but must never reshape a shared one.
- **`docs/dependencies.md`**: dependency work — Today's rows, the Maintenance tab's Security boards and the ⤢ overlay. Every verb starts an agent — nothing is merged, dismissed or commented for you; one advisory is ONE row however many packages GitHub filed it against; `satisfies` answers `null` for a range shape it does not model rather than guessing either way, and a bare version means opposite things in Cargo and npm; the alert API needs a `security_events` scope gh does not have by default, and saying so IS the fix; the package-manager scan is a `tool`-class command, so like every program Episko runs in your project (the audit tools too) it runs on a click and never on a load path or in a scan; which class a command is decides that, never its call site (docs/maintenance.md § Cost classes).
- **`docs/dashboard.md`**: the project dashboard and its GitHub half. Three tiers (GitHub / git / neither); per-project cost comes from `cc-usage-detail`, never `cc-usage`; a claim is only ever a hint; a day's two generated sentences must never be mixed, and only the project half is committable (`.episko/digest.md`).
- **`docs/commit-graph.md`**: never read a whole history (one page at a time, `--date-order`); a tag never names a lane; `gc-*` is the chip prefix, `gco-*` the overlay's.
- **`docs/architecture.md`**: the deep halves of the backend/frontend sections above: disk-I/O accounting, the `innerHTML` guards, the needs-you set's two stamps, the WebGL pool, keystrokes/clipboard, `StopFailure`, storage cadences, the two logging tiers, and the per-model plan-limit probe.
- **`docs/worktrees.md`**: project groups, the peek rows, the worktree roster and polls (`worktree_heads` is spawn-free and pollable; `list_worktrees` is neither), removal (a failed `git worktree remove` does **not** mean nothing happened), drift (`Drift.via` decides the repair: follow in place vs. kill-wait-move-relaunch, or track it without moving via `Sess.home`; follow and track are applied without asking unless `cc-drift-auto` is off, the move never is), and the Branches view — one row per branch with the button pressed deciding where a delete lands, never what may be ticked, and the default branch refused whatever the trunk is set to.
- **`docs/sessions.md`**: launch engines, permission modes (a whitelist rather than a passthrough), back/forward between stage locations (recorded in one place, reopened through the openers), the shell beside a session (⌘T; a split shell is never `activeId`), a session row's own right-click menu (matched before `[data-key]`, since a shelved or external row carries its project's key), external sessions (filter owned ones by pid rather than by session id), restore (use `resumeId` rather than `id`; `costDelta` baselines, since anything that diffs a cumulative telemetry figure against a `Sess` field repeats a shipped bug), History, shelving (a shelved session becomes the same restorable row a quit writes — never a second kind of row — and the dormant entry must go on the list *before* `closeSession` flushes the roster), and the revive watchdog (never type at a session that is asking you something; the attempt counter must survive the turns it starts, or the ladder flattens into a hammer).
- **`docs/providers.md`**: the provider contract, shared capability matrix, adapter/backend boundaries, feature checklist and the definition of done for adding first-class agents.
- **`docs/agent-protocol.md`**: the protocol community agents report through. The vendor translation lives in an extension inside the agent (episko-integrations, where CI runs it in the real CLI); Episko only checks, clips and shows. Changes arrive as a vendoring PR from episko-integrations' main, never at release time. The token stays out of argv, a malformed event is dropped whole, and approvals from the app are not in v1.
- **`docs/native-ui.md`**: the title bar (the window is built in `setup()` rather than by config; drag-region gotchas), the tray menu (icons exist because menu text is always menu-coloured; project headers must be disabled items), the OS dialogs Episko stopped drawing (`confirm.ts` — a native box cannot mark its destructive button; the file picker is the one that stays), and the native tooltip (`wireTips` takes every `title` on hover).
- **`docs/tour.md`**: the guided tour. It opens on the *absence* of `cc-tour` and never after an update; a release intro is a chapter with a `since`, not a second mechanism; the veil is `pointer-events:none` so the lit control is the live one, and it must never join `SCRIM_DLGS`; a missing anchor skips a step **unless the step is waiting**, because a waiting step's anchor is usually what it is waiting for. **Write a step against the app, never against a mock, and walk it before you believe it** — every bug this feature has had was a card pointing confidently at something that was not there.
- **`docs/review.md`**: the pull-request review stage. Comments anchor to GitHub's own diff (merge base → head; `path` + `side` + `line`), and a line outside its hunks is a 422, so the `+` is only drawn where GitHub takes one; other views are for reading; the pending review is local until one Submit; Viewed undoes itself when the file changes; a merge carries the head you reviewed; feedback reaches an agent as a prefill, never a send.
- **`docs/explorer.md`**: the project explorer (⌘P). One index feeds both modes; the marks come from the other two file lists; `git ls-files` is why there is no ignore parser; nothing watches the filesystem, and this is not the feature that changes that.
- **`docs/macos-access.md`**: why a macOS permission dialog names Episko when it was an agent that reached. The app may explain, detect, deep-link and reset — it can never grant, and it never recommends full disk access, since every agent it launches inherits one.
- **`docs/settings.md`**: one page under three headings, the rail as a scroll spy, the search's fields and `@` words, `isDefault`/`reset` per control, and the two contract tests that hold the section ids (a tab's `id`/`label` stay on one line, and nothing else in `settings.ts` may use that shape).
- **`docs/sync.md`**: the self-hosted sync server. The server accelerates git and `localStorage` and is never the authority; the key list is an allowlist; anything that changes what runs or what is permitted stays local; usage is partitioned by device, never merged.
- **`docs/markdown.md`**: the in-app markdown reader. The webview has IPC and no CSP, so no author markup reaches it: tag names only, links by data attribute, images read by the backend; `openFileOrRead` is the one reader-vs-OS decision.
- **`docs/stack.md`**: dev stacks in the servers popover. Ready and failed are read off exit codes, listening ports and Docker health, so nothing needs configuring; containers belong to a repo, not a checkout; `[stack]` names only what cannot be inferred (`up`, `down`, `compose`); ⏹ runs `[stack] down` or `docker compose stop`, never `down`.
- **`docs/mcp.md`**: the Episko MCP server inside a Claude pane. Off unless Settings › Launching or the project says otherwise; a token per launch, because a tool call starts processes; every call is answered by the frontend through the same launch path a click takes; one-shot tasks only, since a server that never exits has no result to return.
- **`docs/handoff.md`**: handing a stopped session to another machine. The server picks the one owner, and nothing is installed or archived before its `done`. A sender that cannot hear the server stays locked instead of guessing. A transcript carries every secret the agent read, so the warning shows on every send, and permission modes never travel.
- **`docs/accounts.md`**: Claude accounts by setup token. A token is handed to one embedded pane as `CLAUDE_CODE_OAUTH_TOKEN` and never reaches the webview; a reading is filed by the pane's account, never by the payload's; the usage probe answers nothing for a token; a session that hits its limit is offered the next account, never moved.
- **`docs/maintenance.md`**: the Maintenance view (fleet and project tab), seven fixed facets fed by pluggable sources. Unknown is never green: only a facet with an `ok` source and positive evidence draws the grey dot, and a tool we recognise but cannot read is a *marker* that says *can't check (X)*. Rust reads facts and a typed coverage, TS decides, and the frontend never names a vendor. A source's cost class is enforced in Rust, so a scan never runs a program in your project or touches your infrastructure, and only a person switching to the view starts one. `src/maintmanifest.json` is the one list both sides read. A maintenance session ticks card lines into up to eight tiled agents on `maint/<line>` fix branches, each prefilled and never sent.
- **`userdocs/`** is not design notes but the user docs, in [Recap](https://github.com/respeak-io/recap)'s format (`sync.json` plus Markdown per language). Write an image as `media/<file>` and nothing else, since Recap swaps that literal for the uploaded URL; `test/userdocs.test.ts` holds the manifest, the links and every *Settings › X* against the app. Rendering it onto episko.dev waits on respeak-io/recap#15.
- **`docs/sounds.md`**: sound alerts. The hard part is playing one sound instead of six: the same moment reaches the frontend twice *by design*, so every play is gated, except that a more urgent event still gets through the burst window, which is the point. Anything that fires on routine activity ships switched off.

## Notes on scope & doc drift

macOS-first assumptions remain in the window/terminal layer: `osascript`, `open -a`, external-terminal engines. Terminal-window focus is **no longer** one of them, since `focus_external_session` has a win32 half (see docs/sessions.md), though only macOS can address an individual tab. Windows has a working embedded-only port (PowerShell/`curl.exe` hook variants behind `#[cfg(windows)]`, cross-platform external-session listing); Linux is unported but the non-`ps` paths are written to be OS-agnostic. Resource reporting is **no longer** one of the macOS-bound bits: `all_sessions_resources` reports disk I/O through `sysinfo` (one refresh, every OS) rather than shelling out to `ps`, so `ps_one` is now reached only from the macOS-only terminal-focus path.

**`SPIKE.md` is a historical record and is not maintained.** It describes the Phase-0 spike (single-session, "observe-only" permissions, one file per side) and is kept as the record of where this started rather than as a description of today. It carries a banner saying so. Don't consult it for how the app works today, and don't edit it to match; `README.md` is current.

**Trust the code over the docs** when they disagree, and fix the doc in the same commit.
