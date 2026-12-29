# Backend (`src-tauri/src/`)

Loaded once you touch a file under `src-tauri/`. Area rules live in `.claude/rules/` (they load with the files they name); design notes in `docs/`.

`main.rs` only calls `episko_lib::run()`; `lib.rs` is the bootstrap and the logic is the modules under it. Dependencies point downward, `platform.rs` at the bottom and `proxy.rs` on it. Tests are in-file `#[cfg(test)] mod tests`, several driving real `git` or the real `tiny_http` server; there is deliberately no `src-tauri/tests/` dir. `episko-proto` and `episko-server` are crates of their own, not workspace members: run their gates from their own folders.

## Conventions

- **`AppState` and `Session` live in the crate root** (`crate::AppState`). No `state.rs`: `run()` is their only constructor, so owner and definition stay together. Fields need no visibility annotation (every module is a descendant of the root); only the structs carry `pub(crate)`, for the private-in-public lint.
- **A plain `#[tauri::command]` runs on the main thread**, which on Windows drags and paints the window. Anything touching disk, a process or the network is `#[tauri::command(async)]` or `async fn`; only `write_pty`/`resize_pty` (their order matters) and the window/tray calls stay plain.
- **`pub(crate)`, never `pub`**, including on a command in a private module. `tasks.rs`'s `pub` only looks like a counter-example: `mod tasks;` is private.
- **`platform.rs`'s first half imports nothing from the crate**, which is what lets every module depend on it. The second half (OS integrations) may.
- **A cfg-gated helper with a single consumer belongs to that module**, not `platform.rs`: `apply_utf8_locale` and `interactive_shell` are `pty.rs`'s (the leaf layer must not import `portable_pty`), `same_path` is `git.rs`'s.
- **New commands go in the `invoke_handler![...]` list** at the bottom of `run()`. `test/ipc.test.ts` holds every frontend `invoke("x", {…})` to the arguments the fn declares; Tauri rejects the whole call on one missing key.

`AppState` holds the telemetry `port` (`AtomicU16`), `sync`, `sessions` (PTY master + writer + child killer per id), `agent_runtimes`, `owned_pids` (docs/sessions.md), `io_samples`/`io_retired` (subtle: read docs/architecture.md first), the held-open permission requests `pending`, and `caffeinate`.

**Launch path.** `spawn_claude` opens a PTY, spawns Claude and starts the reader/reaper pair via `stream_pty_session`; `write_pty`/`resize_pty`/`kill_session` work by session id. `spawn_shell` runs a login shell, `spawn_task` a discovered task, `spawn_agent` a non-Claude provider: Codex first gets a loopback App Server (`agent.rs`), with Episko's tools and a brief when asked, and the TUI is pointed at it with `--remote`; an agent-protocol provider gets its extension and token from `protocol.rs`; terminal-only providers go through `argv_command`. The reaper stops a provider runtime before emitting `pty-exit`.

## Modules

| Module | What |
| --- | --- |
| `lib.rs` | `run()`, `AppState`/`Session`, the window (docs/native-ui.md), tray mirror, panic hook, `write_debug_file`/`log_frontend`, `confirm_quit`, `invoke_handler!` |
| `git.rs` | worktrees, branches (local and remote-only), the working-set diff, the paged commit graph, fetch/pull/push, commit/stash/discard, branch sweeps, Maintenance's readers (`hygiene`, `release_facts`, `deploy_lag`, tags) |
| `tasks.rs` | runnable discovery (docs/tasks.md) |
| `usage.rs` | everything read from `~/.claude`: transcripts, History's scan, the token ledger, `transcript_facts`, the memory handoff and stream (`memory_scan`/`memory_write`: replace only the copy last agreed, `if_sha`; only ever append to `MEMORY.md`), `current_account`, `claude_usage_limits` |
| `pty.rs` | the four launch engines, Claude's permission-mode whitelist (`launch_mode`: home always asks), app-wide disk I/O, background-shell logs (`bg_log_roots`, `read_bg_log`), `stream_pty_session`, the PTY lifecycle, `write_pty` |
| `agent.rs` | provider control planes beside a PTY: Codex App Server observer (Episko's MCP server as `-c` overrides on it, a brief as the bound thread's first `turn/start`), Antigravity statusLine + `/agy` route + hooks plugin, launch-policy/approval routing, history calls |
| `priority.rs` | panes run below the desktop: one Windows job object, `setpriority` on macOS, each pane's nested job, `cc-pane-kill`'s mode (docs/sessions.md § Priority, § Closing a pane) |
| `telemetry.rs` | `write_instrument_settings`, `run_telemetry_server` (`/hook`, `/statusline`, `/permission`, `/agent`, `/agy`, `/mcp`, `/wake`), the `serve_telemetry` supervisor, `resolve_permission` |
| `accounts.rs` | setup-token accounts sealed via `platform::seal_secret`; `token_for` is only `spawn_claude`'s; no command returns a token (docs/accounts.md) |
| `land.rs` | the git and GitHub half of `finish_session`: a branch against its target, a push of the checked commit, its pull request (docs/mcp.md § When everything is green) |
| `wake.rs` | starts a turn in an idle Claude pane: the `--wake` hook this binary runs as, `/wake`, `wake_session` (docs/mcp.md § On its own) |
| `mcp.rs` | the Episko MCP server a Claude pane (`--mcp-config`) or Codex pane (`codex_mcp`: `-c` overrides, the token in env) launches with: a bearer token per launch and its `McpGrant`, `fleet_dir`, JSON-RPC on `/mcp`, `resolve_mcp`; the fleet-only `set_setting` and `propose_check` have their args read here first (docs/mcp.md) |
| `protocol.rs` | the agent protocol: a bundled extension per launch with a token in env, token minting shared with `agent.rs`, the `/agent` route; launch shape from vendored `src/providers/integrations.json`, never a vendor branch (docs/agent-protocol.md) |
| `platform.rs` | OS leaves (top half: `norm_path`, `loose_dir`, `physical_cwd`, `path_holders`, `remove_tree`) + OS integrations (bottom: `seal_secret`/`open_secret`, `resolve_link_path`) |
| `external.rs` | the `~/.claude/sessions` registry, `ProcTable`, terminal focus, `session_ports`, `process_poll`, `kill_proc_tree`, `kill_plan`/`carry_out` (docs/stack.md, docs/sessions.md § Closing a pane) |
| `github.rs` | GitHub through `gh`: accounts, issues/PRs, one thread in full, claim writes; `gh()`/`classify()` are the one account-and-token path |
| `review.rs` | one PR under review, on any host: the whole PR, the merge and branch deletion policy, its diff against the merge base (missing commits fetched by oid, no ref written), a file at an oid, review writes, a merge pinned to the head you saw (docs/review.md) |
| `deps.rs` | Dependabot alerts and update-bot PRs as shared reads (`Shared<K, T>`, reuse it for any new shared read), `bot_of`, `coverage_of`, manifests (read, never run), `<pm> outdated` (a `tool`: click only) (docs/dependencies.md) |
| `maint.rs` | Maintenance's backend: wire types, the compiled-in `src/maintmanifest.json` (`SOURCES`, `MAINT_CAPS`), detection, `[maintenance]` setup, the `exec` seam (`SysExec`/`FakeExec`, `TRUSTED_BINS`, `resolve_bin`, `ssh_cmd`, `sealed_ok`), the cost gate, the report cache, `gh_coverage`/`github_repo`/`gitlab_project`. Facts only (docs/maintenance.md) |
| `proxy.rs` | how Episko and what it starts reach the network: the setting, a child's environment (`net_command`, `child_env`, `git_env`, `ssh_through`), our own connections (`http_client`, `api_route`, `dial`, `updater_route`), `episko --proxy-connect`, `redact`. Imports only `platform.rs` (docs/network.md) |
| `codehost.rs` | the code-host seam: wire types, `IssueTracker`/`CodeReview`/`Ci`, `Caps`, `CheckState`/`ChecksRollup`, `Cache<T>`. Names no provider, does no I/O (docs/forges.md) |
| `hosts.rs` | the hosts set up in Settings and their sealed tokens, matching `origin` to one, `forge_for`, `project_facts` |
| `work.rs` | the board's commands over any host (still named `gh_`): threads, claims, closing, `pr_checks`, merged-PR evidence, protected branches, the keep list |
| `forgejo.rs` | Forgejo and Gitea over REST, all three traits |
| `github_pr.rs` | GitHub's pull requests behind `CodeReview` and `Ci` |
| `forge.rs` | detection for Maintenance, not the seam: which forge a remote lives on (pin, host table, ssh alias, self-naming host); GitLab's transport (`glab`, `classify_glab`, `pct`) |
| `maint_ci.rs` | CI facet: `norm_status`/`check_status`, the ONE map to `CiStatus` (an unknown word is `unknown`, never a pass); `github-actions`, `forge-commit-status`, `gitlab-ci`, `github-actions-reruns` |
| `maint_sec.rs` | security facet, reporter-neutral `Advisory`: Dependabot, code/secret scanning, `sarif-files`, `osv` (public), `npm-audit`/`pnpm-audit`/`cargo-audit` (tool; `cargo-audit` as its own binary, since `.cargo/config.toml` can alias `cargo audit`) |
| `maint_eol.rs` | `runtime-eol` (public): declared runtimes read, never run; cycles from endoflife.date. A range or a word is a gap, an unmatched version unknown |
| `maint_host.rs` | `ssh-host` (remote): only ticked `[deploy] host`s, one read-only `HOST_SCRIPT` over the user's ssh, `SSH_OPTS` so nothing is written under `~/.ssh`; an unparsed section is a gap, never 0 |
| `lockfile.rs` | what a lockfile says is installed (`Cargo.lock`, `package-lock.json` v2/v3, `pnpm-lock.yaml` 6/9); an unknown format is a gap; git/tarball/path copies are named, never placed by version |
| `maint_pkgs.rs` | `npm-registry`/`crates-registry` (public): newest release per direct dependency; only names leave, never to a non-default registry |
| `maint_rdap.rs` | `rdap-domain` (public): registration expiry over RDAP; the vendored PSL (`src-tauri/data/`, refreshed by RELEASE.md) cuts a host to its registered domain; no redirect followed |
| `maint_err.rs` | `sentry-issues` (remote): unresolved issues and newest release, only with a saved token; `maint_trace` on *Fix* only, frames but never user data |
| `maint_tokens.rs` | Maintenance's service tokens, sealed per kind and host; `has`/`open` for `SysExec` alone; no command returns a token |
| `maint_sweep.rs` | the advisory sweep: `parse_query`, OSV's record on a click, `match_project`, `parse_check` (held to `test/fixtures/sweep-wire.json`) |
| `maint_repo.rs` | forge records: `dependabot-prs`/`renovate-prs`, `github-releases`, `github-deployments` (`norm_deploy`), `github-work`/`gitlab-work` |
| `maint_git.rs` | local sources `git-local`, `git-tags`, `changelog`, `deploy-tags`; `measure` (`behind: None` is a gap, never 0, never a lazy fetch), `env_tier` |
| `origin.rs` | the page's address: the `episko` scheme, and the two hops that bring localStorage to it (docs/architecture.md § The page's address) |
| `notes.rs` | shared notes (`.episko/notes.toml`) |
| `logins.rs` | `login_state`: is claude, codex or gh signed in; asks the CLI, never names an account (docs/setup.md) |
| `headless.rs` | Episko's own LLM jobs, one adapter per backend (`BackendSpec` per invoke, `Tier`): `ask`/`episko_ask`/`stop_ask` (Claude: prompt on stdin, nothing of the user's loaded; Codex: `headless_codex`; an API: `headless_api`), `fork_ask` (the session's own provider), `read_agent`/`stop_propose` (any backend, never in the home folder), `claude_found`; `run_bounded`, `scratch_cwd`, `model_or`, `codex_model` (docs/headless.md) |
| `headless_codex.rs` | Codex's jobs over one `codex app-server` (stdio) each: ephemeral read-only threads with no tools that never ask, a fork or kept thread archived on every way out, requests answered no, a too-old Codex named by version (docs/headless.md § Codex) |
| `headless_api.rs` | `ask` over an OpenAI-style or Anthropic HTTP API (`reqwest`, rustls + ring): request building, schema typed then in words, answers and errors read; no redirect, the key scrubbed from every error; `Conn` for the tool loop |
| `headless_tools.rs` | `read_agent` on an API: `Jail` (list_dir, read_file, glob, grep confined to the folder after every link, secrets and `.git` refused), `Talk` per format, and from a 128k window Episko's own tool loop with turn/byte/time caps; a stop drops the request in flight (docs/headless.md § The API read-agent) |
| `headless_plan.rs` | the same read below 128k: plan from a folded file tree, read through the jail, notes (merged when they outgrow the answer), answer; no request over half the window, calls kept back for the answer |
| `headless_window.rs` | an API model's context window: Ollama and LM Studio asked (`settle` loads the model first), else the entry's field, else 32k; `room`, `api_window` (*Test*) |
| `api_keys.rs` | API keys sealed per entry id (`episko-api-key`); `open` is `headless_api`'s alone; no command returns a key (docs/accounts.md) |
| `summarize.rs` | `summarize_day` (Episko's model, quick tier; Claude keeps `headless::ask_plain`'s argv) + `.episko/digest.md`, `handoff_brief`, `ask_fork` (on the session's `provider`, Claude or Codex): prompts and answer parsing over `headless::fork_ask` (docs/handoff.md, docs/mcp.md § Fleet) |
| `imaging.rs` | pictures: `way_of` (what is one and how it reaches the webview), `read_image`/`read_md_image`, `list_images`, `image_thumb`, animation frames held for the viewer (`anim_open`/`anim_frame`) (docs/markdown.md § Images) |
| `icons.rs` | project favicon/logo probing; the tray's status glyphs (`glyph_rgba`, `shape_sdf`) |
| `files.rs` | the explorer's index (`git ls-files`, else a bounded walk); `index_of` is what `health.rs` measures |
| `health.rs` | code-shape facts (lines, spans, nesting, complexity, duplicates); thresholds are `health.ts`'s. `is_code_file` is held to `isSourcePath` by `test/health.test.ts` |
| `stack.rs` | Compose containers, `compose_stop` (stop, never down), `[stack]` read/write, `propose_stack` (docs/stack.md) |
| `deploy.rs` | `[deploy]` parse/write (an unsafe value refused), `edit_toml` (the shared read-modify-write), `propose_toml` (`headless::read_agent` on the invoke's backend, else Claude)/`fenced`, `http_probe` (remote, click only), `og_image` |
| `sync.rs` | the sync WebSocket, pairing, the sealed token, the cursor, `sync-event`; decides nothing about what syncs (docs/sync.md) |
| `handoff.rs` | the `EPKH` container, staging, `Transfers`, pack/send/claim/install/settle; installs nothing before the server's `done` (docs/handoff.md) |
| `updates.rs` | the update check per channel (docs/releases.md § Preview builds) |
| `testutil.rs` | `git`, `scratch_dir`; `cfg(test)` only. Never build a test's temp path by hand (docs/testing.md) |
