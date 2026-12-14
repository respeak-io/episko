---
paths:
  - "src/phase.ts"
  - "src/types.ts"
  - "src/agents.ts"
  - "src/grouping.ts"
  - "src/attn.ts"
  - "src/permissions.ts"
  - "src/sidebarview.ts"
  - "src/tray.ts"
  - "src-tauri/src/icons.rs"
---

# Phases, glyphs and attention (docs/architecture.md)

- **A turn the API killed ends in `error`.** `StopFailure` sets `Sess.apiErr`; **`endTurn` is the one place that decides done vs error**; every surface reads `phaseText(s)`, never `PILL_TEXT[s.phase]`.
- **`done` is not absorbing, and a queued prompt is not the end of a turn.** `UserPromptSubmit` fires at Enter, mid-turn included, so the running turn's `Stop` comes after it: `Sess.queuedPrompt` (set from `working`, consumed by one `Stop`) keeps that `Stop` from reading as "your turn". The tool guard is bounded by `STRAGGLER_MS`, never by `phase === "done"`. **An envelope never queues** (`isEnvelope`): the running turn answers it in place with one `Stop`.
- **A prompt never dispatched leaves `thinking` with nothing to end it** (Esc from a finished pane: no turn, no `Stop`, no idle `Notification`). `applyStatusline` calls it `idle` after `TURN_STALL_MS` (3 min) only when both `phaseSince` and `apiMsSince` are stale. `idle`, not `done`: nothing was asked of you.
- **A turn that ended while its agents run on stays `background`.** `Sess.fanout` holds the run (from `PreToolUse{Workflow}`); `Sess.agents` holds live agents keyed by `agent_id`. Read through `liveAgents`/`liveCount`, never `.size`: an agent a newer fan-out inherited is stamped `orphanedAt` and ages out on its own short window.
- **A pane glyph lives in tables that move together**: `GLYPH`/`GCLASS` (`sidebarview.ts`), `tray.ts`'s `SHAPE`, and `icons.rs`'s `shape_sdf`. Never add a status to one without the others; `test/tour.test.ts` also holds the rail legend to `GLYPH`/`GCLASS`.
- **`donebg`** (⧗, in done's green) is a `done` pane with a live background *job* (no address). `needsYou`/`urgencyRank` are untouched: nothing will continue the conversation. A *server* behind a done pane keeps the plain ✓. `liveJobs`/`jobWaiting` are spelled in ./types, not read from ./servers.
- **`needsYou` is the raw fact; `attnPending` is what you count at the user.** A session visited since it finished leaves the badge, tray, palette group and collapsed glyph (`seenAt >= attnAt`); a blocking permission never does. `attnAt` is stamped only in `syncAttn()`, the first line of `renderAllNow`. Don't fold the filter into `needsYou`, or the two flip each other every paint.
- **A pending ask is retired by the call it gated, never by the next call to start.** Parallel tools and subagent hooks (under the parent's id) land right after every question. `releaseAnswered` retires only asks whose call reported back (`PostToolUse`/`PostToolUseFailure`); the join is tool + command via `permCmd`, since `PermissionRequest` has no `tool_use_id`.
- **Backstop for Claude's rotating `session_id`**: a session that keeps receiving statusLines is un-ended (a statusLine only fires from a live REPL).
