# Frontend (`src/`, `index.html`, `src/styles.css`)

Loaded once you touch a file under `src/`. Area rules live in `.claude/rules/` (they load with the files they name); design notes in `docs/`.

**No framework.** State lives in `sessions: Map<session_id, Sess>` (owned by `state.ts`) plus module-level variables, and **every mutation ends with `renderAll()`**, which re-renders sidebar, mini-rail, inspector, header, footer, attention badge and tray from scratch. No diffing: don't mutate the DOM directly. `renderAll()` is **coalesced**: a call marks the pass due and one flush per animation frame paints, with a 250ms `setTimeout` fallback because rAF never fires while the window is hidden (and the tray is read exactly then). The 🐞 console counts `paints` beside events.

`main.ts` is bootstrap: imports and the `setXHost`/`setX` wiring (the seam map), one-time startup, `renderAll()`, every `listen()` handler, the delegated `[data-*]` dispatcher and global keydown, the ResizeObserver, back/forward's impure half (`here`, `navAlive`, `openLoc`), the quit guard, window controls and the `setInterval`s.

## Module graph rules

- **No import cycles.** Re-run a cycle check after any change that adds an import.
- **Dependency direction is state ← render ← wiring.** A logic module never imports render code or `main.ts`.
- **When an extracted function needs something further up:** (1) move the callee down too if it is leaf-shaped; (2) a settable hook defaulting to a no-op (`setRlLogger`, `setPanesRenderAll`) if it belongs to the render layer; (3) an extra parameter as a last resort. A control panel touching many things may take **one host object** (`settings`, `palui`, `projmenu`); prefer per-callee setters below ~4.
- **A `*view.ts` takes data and returns a string**: no `$()`, no `innerHTML`, no renderer call. The `render*` that paints it stays with the element's owner.
- **`state.ts`'s `setX` setters assign and nothing else.** Persistence and `renderAll()` belong to the call site (`actions.ts`). Reads use the live ESM binding (`activeId`, never `state.activeId`).
- **Every `innerHTML` surface on `renderAll`'s path is guarded**: assigned only when the string changed. On an interactive surface that is correctness (an assignment destroys the node under the pointer and can drop a click). A per-second clock in the markup defeats the guard; invalidate the cache wherever another module writes the element (`stageGen`). docs/architecture.md before adding a surface.
- **Tests run in vitest's `node` environment**: nothing a test can reach may touch `document`, `window` or `navigator` at module scope. Platform predicates are `dom.ts`'s `IS_MAC`/`IS_WIN`.

## Modules

**Tested logic** (no DOM, no Tauri, no render imports; one `test/*.test.ts` each):

| Module | What |
| --- | --- |
| `types.ts` | the data model: `Sess`, `Phase`, `Fanout` and the discriminants that read them (`isClaude`, `statusKey`, `PILL_TEXT`, `pickAgent`, `paneDir`, …) |
| `agents.ts` | provider-neutral agent events and the reducer that mutates `Sess` |
| `providers/index.ts` | the provider registry: normalized event/plugin adapters, history/read/restore contracts |
| `providers/control.ts` | provider-specific approval routing |
| `providers/codex.ts` | Codex App Server methods/items → normalized events; thread history |
| `providers/antigravity.ts` | Antigravity statusLine + hooks → normalized events; launch permission modes |
| `providers/protocol.ts` | the agent protocol → normalized events: schema-checked, a malformed event dropped whole (docs/agent-protocol.md) |
| `providers/logos.ts` | provider marks for the agent selectors; vendor ids stop here |
| `providers/signin.ts` | each agent's install and login command, its name in the setup, what its modes mean on the road (docs/setup.md) |
| `providers/ids.ts` | the vendor ids shared code must name (`CODEX_ID` for Episko's model) |
| `emoji.ts` | the emoji picker's matching, order and virtualised rows; data in generated `emojidata.ts` (`scripts/gen-emoji.mjs`) |
| `format.ts` | durations, paths, escaping, money, tokens; `dialogBody`, `cleanTitle` + `TitlePrefs`, `nfcPath`, emoji icons as data URIs |
| `gitops.ts` | the review overlay's write verbs: paths per tick, discardable hunks, stashes (docs/worktrees.md) |
| `review.ts` | a PR under review: open reviews, diff ranges, where GitHub takes a comment, the pending review, Viewed, the file tree, merge checks, the agent brief (docs/review.md) |
| `diff.ts` | the unified-diff parser; which deletion became which addition (by similarity) and the word marks inside a pair |
| `rl.ts` | account-wide rate limits: merging, burn rate, forecast, per-model weekly windows (a level) |
| `accounts.ts` | setup-token accounts in priority order (`cc-claude-accounts`), `acctFull`, `pickAcct`, `tokenFromLines` (docs/accounts.md) |
| `eskmodel.ts` | Episko's model: `cc-episko-model`, the APIs in `cc-episko-apis`, Codex's ids in `cc-episko-codex`, `resolveBackend` (the `BackendSpec` an invoke carries; null is "no model"; Auto: Claude, Codex, an API) (docs/headless.md) |
| `usage.ts` | the `cc-usage` rollup, buckets, `daySpend`, `modelName`/`modelSeries`, the `cc-io` rollup |
| `phase.ts` | `applyHook`/`applyStatusline`: telemetry → session state, the heart of the display |
| `permissions.ts` | the pending-approval queue; `Sess`'s scalar fields project its head; `releaseAnswered` |
| `files.ts` | the Context card: files read/edited/created, the climbing kind, the non-file tally |
| `health.ts` | which of `health.rs`'s measurements earn a chip, and what it says |
| `toolio.ts` | a tool call's input/response rendered, capped at capture, and what Copy hands over |
| `termlinks.ts` | what in pane output is worth a click: URL ends, path readings (proposals only; disk decides) |
| `palette.ts` | ⌘K ranking: fuzzy match, scoring, prefixes (`?` asks), frecency, the ask row (`askLeads`), new-session rows, `defaultSel`, the opening page (`homeRows`, arrows `stepSel`) |
| `askindex.ts` | Ask Episko's corpus: bundled docs cut at headings (notes lazy), settings rows, commands; BM25 `search` (docs/ask.md) |
| `askepisko.ts` | Ask Episko's prompt, schema, the app state in it (`nowText`) and allowlists (`POINTS`, `RUN_OK`, `VIEWS`, the `set` rows); `readAnswer` drops an offer off them |
| `setreg.ts` | what an agent may propose to change: `registryOf` over Settings' table, the denylist, `checkSet`, `allowedText` (docs/settings.md § Agents) |
| `setsearch.ts` | Settings search: matching, order, the `@` words, highlights |
| `grouping.ts` | sidebar contents and order (+ the hover hold), `urgencyRank`, `needsYou`/`attnPending`/`syncAttn`, the fleet's `fleetDot` (no sidebar row), run groups, stage groups, split shells, review rows |
| `tasks.ts` | Runnables' frontend half: stop rules, `launchWithDeps` (memoised; `isUnderway` until its own pane starts), cycles, runners, inputs, `replacedRuns` |
| `runline.ts` | *Runs at once*: the line agents' and after-turn runs wait in (`RunLine`, `takesPlace`; docs/tasks.md) |
| `spawn.ts` | sessions an agent starts (`start_session`): settings, depth, args, the child's agent (`childAgent`, `takesBrief`), branch, `settled` (docs/mcp.md § Sessions) |
| `fleetagent.ts` | the fleet session: the CLI it starts on (`fleetCli`), `fleet_status`, `ask_session` args, cleanup proposals, the opening page's Fleet lines (docs/mcp.md § Fleet) |
| `loose.ts` | sessions without a project: `inLoose` (home, exact), `looseAgent`, `startMode` (always asks) (docs/sessions.md) |
| `mcptools.ts` | what MCP tools tell an agent: `refuseRun`, input values, output folded like a terminal |
| `history.ts` | History: `histProject`, `histBusy`, scope/search, day buckets |
| `servers.ts` | dev servers behind the header pill: bg shells, task URLs, kernel ports, process trees, left-behind trees, pane load |
| `closeplan.ts` | what a close preview shows of `pane_kill_plan`, `cc-pane-kill`'s modes |
| `gitwatch.ts` | `gitMutates`; `driftTarget`/`driftUpdate` |
| `autofetch.ts` | when the staged checkout is due a `git fetch`; repo-keyed record, backoff |
| `graph.ts` | the commit graph: lanes, refs, geometry, `foldBots` (docs/commit-graph.md) |
| `nav.ts` | back/forward stacks, `visit`, `step`, `sameLoc` |
| `peek.ts` | the sidebar's hover-to-reveal timing |
| `attn.ts` | when a session starts wanting you: fade, badge order, what opening does |
| `projgroups.ts` | named project groups: store, repair, mutations |
| `fleetauto.ts` | how far the Fleet agent goes on its own (`cc-fleet-auto`): the switches, `Lineage`, what is worth a notice and its words (docs/mcp.md § On its own) |
| `shiplevel.ts`, `ship.ts` | how far green work may go per project, and each decision on the way: the checks that count, what the CI says (docs/mcp.md § When everything is green) |
| `shiprun.ts` | `finish_session`: checks, push, pull request, CI, merge, deploy, shelf |
| `notices.ts` | drives those notices: who owes whom an answer, the tick, the round limit, `sendTo` |
| `projprefs.ts` | per-project answers to global settings (`cc-proj-prefs`), `overriders` |
| `trail.ts` | a day of work from transcripts, git and usage; `dayFacts`, `projectDayFacts` |
| `notes.ts` | the dashboard's note: capture, filing, removal |
| `branches.ts` | one row per branch: what may be deleted where, blockers, filter chips, switch targets, `cc-branch-lists` |
| `pick.ts` | the ONE selection rule for every tick-box table |
| `dash.ts` | project dashboard rules: tiers, days, pulse, cost, *Since you were last here* |
| `atlas.ts` | the Atlas tab: which capture and compared with which, how old it is, its popover, the viewer's messages narrowed, the two briefs (docs/atlas.md) |
| `atlasshow.ts` | `show_in_atlas`: what an agent offers to show, where that is in the viewer, and the answer it gets (docs/mcp.md) |
| `atlasdraw.ts` | the drawing in the Atlas tab's empty pane, as a string of SVG |
| `queue.ts` | the project pane's ranked queue: sources, facets, folds, red CI leads |
| `fleet.ts` | the all-projects dashboard: cards, sorts, sweep states |
| `fleetload.ts` | the home stage's Processes: the servers poll by project, figure slots, heat (docs/stack.md) |
| `explore.ts` | the explorer: browse vs find over one index, scope filters, ↵ (docs/explorer.md) |
| `forge.ts` | the code host a project is on: wire shapes (held against Rust), `can` (ask a capability, never which host), the token page, the check glyphs and a rollup's word (docs/forges.md) |
| `ghwork.ts` | issues and PRs: recency, triage hints, who has one |
| `issue.ts` | one thread in full; `mdHtml` (shared with review) |
| `deps.ts` | dependency work: narrow semver (`null` over a guess), fix verdicts, one row per advisory, briefs (docs/dependencies.md) |
| `markdown.ts` | the markdown reader: `marked` with author markup overridden, link resolution, slugs, `htmlOut` (docs/markdown.md) |
| `imgview.ts` | the image viewer's rules: fit, zoom at a point, pan limits, turn and mirror, the pixel under the pointer, folder order, which files are pictures (`IMG_EXTS`), where a thumbnail comes from, animation timing |
| `changelog.ts` | CHANGELOG.md → releases, `inlineMd`, when *What's new* opens, a release's settings (`settingsFor`) |
| `compositorreset.ts` | when to hide the webview so Chromium resets frame bookkeeping (Windows) |
| `claim.ts` | what a dispatch at shared work writes, and where the agent runs |
| `sound.ts` | which moments are heard, tones, and the burst gate (docs/sounds.md) |
| `keys.ts` | bindable actions, chord parse/format/match, `shippedCombo`, rebind conflicts, the master switch |
| `footprefs.ts` | which status-bar segments show, a fresh install's seed, the "Status bar shows" menu |
| `inspcards.ts` | which inspector cards show and fold (`cc-insp-cards`), the "Inspector shows" menu, the plan's window (docs/native-ui.md § Inspector cards) |
| `moremenus.ts`, `barprefs.ts` | the three ⋯ menus, and which of their verbs also stand as buttons (docs/native-ui.md § The ⋯ menus) |
| `rowprefs.ts` | which tags a sidebar session row draws beside its name |
| `sesstip.ts` | what a session row's hover card says, built at hover |
| `motion.ts` | which effects may cost a GPU frame; the `fx-*` classes |
| `tour.ts` | tour chapters and rules (docs/tour.md) |
| `setup.ts` | the first-run setup: its draft, `changes` (what the end stores), `placeOf` (a remote's code host), `writerOf` (docs/setup.md) |
| `setupview.ts`, `setupscenes.ts` | the setup's words and its six drawings: data in, string out; a scene's `tell` moves what it drew |
| `revive.ts` | carrying on after the API kills a turn: retryable failures, backoff, never type into an ask |
| `carryover.ts` | what an update's restart brings back (`cc-update-resume`) |
| `outline.ts` | the conversation outline: questions, normalisation, hunt direction, transcript seed, envelopes, search |
| `perf.ts` | Diagnostics: counter kinds, drift, the log line |
| `store.ts` | reading a `cc-` key without trusting it: `safeParse`, `readObj`, `readList` |
| `origin.ts` | moving the store to Episko's own address: `packStore`/`unpackStore`, all or nothing (docs/architecture.md § The page's address) |
| `channel.ts` | preview builds: every `cc-` key `own` or `shared`, `overlay`, first-run adopt/drop (docs/releases.md) |
| `sync.ts` | what may leave the machine: `SYNC_KEYS` allowlist, last-writer-wins, per-device usage (docs/sync.md) |
| `stack.ts` | a dev stack: panes + the repo's Compose containers, one summed state (docs/stack.md) |
| `runinfo.ts` | what each task IS per the headless describer, pinned by `cmdHash` (docs/stack.md) |
| `roster.ts` | path-keyed stores on the wire in project ids: `rosterWire`, `applyWire`, `mergeWire` |
| `handoff.ts` | handoff records, `reduce`, `onCaps`, the send sheet's and recipient's gates (docs/handoff.md) |
| `memsync.ts` | the memory stream between one person's machines (docs/sync.md) |
| `maintsources.ts` | Maintenance's manifest as TS: facets, sources, `MAINT_CAPS`, cost gate mirror, `disclosure` |
| `maint.ts` | what Maintenance's facts mean: narrowing, cells, findings and verbs, tab boards, snapshots, sessions. Names no vendor (docs/maintenance.md) |
| `deploy.ts` | `[deploy]`/`[maintenance]` setup rules, prompts, checks held by shared fixtures |
| `proposing.ts` | a headless proposal while it reads: steps, `liveHtml` |
| `maintbrief.ts` | the brief each Maintenance verb prefills |
| `maintagent.ts` | Maintenance for agents: what `maint_status` says (unknown said as unknown, bounded), which proposed findings and checks are refused, the question's words (docs/mcp.md § Maintenance) |
| `maintbadge.ts` | scan staleness, scan progress, the header chip |
| `maintlogos.ts` | Maintenance source icons, bundled, never fetched |
| `maintsetup.ts` | switching Maintenance on: global + per-project opt-in, setup groups |

**Shared**: `projfacts.ts` (`project_facts`, one answer per folder), `bpop.ts` (the branch chooser), `state.ts` (session map, stage pointer, persisted preferences), `store.ts` (see above; a leaf), `svgicons.ts` (every icon: Lucide paths as inline SVG in `currentColor`; data tables keep a glyph char and paint through `glyphIcon`; size with `--ic`; never a Unicode symbol as an icon), `dom.ts` (`$`, `toast`, the scrim, the tooltip, `IS_MAC`/`MOD`/`chord`, `takeStage`, `slideMark` and `tabRowKeys` for a row of tabs).

**Markup-only views** (untested by design): `questionsview`, `stackview`, `usageview`, `inspectorview`, `sidebarview`, `issueview`, `dashview`, `atlasview` (`data-atl*` only), `depsview`, `patchview` (also the one status-letter table and dirty-file row), `landedview`, `reviewview` (`data-rv*` only), `fleetview` (`data-fl*` only), `maintsetupview`, `maintview` (`data-mt*` only), `maintguide`, `syncview`, `forgesview`, `proxyview`, `projsetview`, `handoffview` (the privacy warning, verbatim), `accountsview`, `footerview` (`popGoHtml`).

**DOM-owning / render** (untested by design): `sidebar`, `footer`, `tray`, `inspector`, `compositorresetui`, `confirm` (every yes/no question), `menu` (popover menus; separators only between groups), `callsheet`, `questions`, `debug`, `worktree` (new-session dialog and worktree removal; the biggest module), `settings` (also `settingRegistry`, `applySettingChange`: a proposed change, with Undo), `usagedlg`, `projsettings`, `taskui`, `palui`, `projmenu`, `caffeinate`, `signoff` (the shelve-all sheet), `cleanupui` (the Fleet agent's proposal sheet, both kinds), `changelogui`, `dashboard`, `diffview`, `graphview`, `mirror`, `historyui`, `update`, `serversui`, `explorer`, `reviewui`, `fleetui`, `setupui` (the first-run setup), `tourui` (also `spotlight`, a chapterless veil for Ask Episko), `syncui`, `syncreview`, `mdreader` (`openFileOrRead`; bundled docs by `/episko/` path), `imgviewer` (`openImage`), `handoffui`, `chime` (the only Web Audio).

**Behaviour** (IPC and DOM, untested, the thinnest ice): `atlasui` (the Atlas tab's state, frame and messages), `barsui` (header buttons), `headtabs` (the dashboards' tabs), `panes` (the spawners, a pane's lifecycle, `splitBeside`), `terminal` (xterm plumbing), `weblink` (every clicked web link: a known repo's PR to the review stage, the rest to the browser), `taskrun`, `actions` (app-level verbs, persistence), `icons`, `rlprobe`, `mcp` (answers `mcp-call` through the ▶ Run path; `set_setting` asks first), `maintmcp` (the three Maintenance tools: reads the cache, runs only behind the sheet or `ask`), `channelhook` (main.ts's first import), `closepreview`, `synclink` (the one `setItem` hook, outbox, memory stream), `maintscan` (Maintenance's one cache and only caller of `maint_detect`/`maint_read`; a scan starts only on a person's ask, held by `test/maint.test.ts`), `maintsetupui`, `maintpop`, `maintui` (`maintClick`, the one prober of `data-mt*`).
