---
paths:
  - "src/dom.ts"
  - "src/nav.ts"
  - "src/main.ts"
  - "src/panes.ts"
  - "src/grouping.ts"
  - "src/mirror.ts"
  - "src/fleetui.ts"
  - "src/dashboard.ts"
  - "src/reviewui.ts"
---

# The stage, back/forward and split shells (docs/sessions.md)

- **The stage has one owner**: `activeId` and `mirror` (`{kind:"ext"|"past"|"dash"|"fleet"|"review"}`) are mutually exclusive, and `takeStage(show)` in `dom.ts` is the only code touching `#extPane`/`#dashPane`/`#fleetPane`/`#reviewPane` and the `stage-*` classes. Add a kind by extending `Stage`, never by poking `hidden`.
- **`tsc` cannot flag a widened `mirror` union**: every `mirror?.kind === "x"` still compiles, so walk the read sites by hand.
- **`takeStage("home")` is the fleet screen**: every exit from the stage lands on the all-projects dashboard; there is no "no sessions" screen.
- **Back/forward records in ONE place**: `renderAllNow` compares the stage with ./nav's cursor (`visit`). A flow that closes a pane, awaits, then stages its replacement must `holdNav()` across the await. A tiled run group is one location; split shells and dialogs are not entries. `openLoc` reopens through `setActive`/`openDashboard`/…, never `takeStage`.
- **⌘T opens a shell beside the session on stage, and a split shell is never `activeId`.** Run groups, maintenance sessions (`Sess.group`) and splits share one tiling (`stageGroup`, `paintStage`). The anchor keeps the left column, its shells stack right (`--split-rows`). A tile click moves focus (`focusTile`), never `activeId`, so header, inspector, auto-fetch and ✕ stay on the session you read. Closing the anchor un-splits its shells. `splitBeside` is the ONE place that decides split vs own pane; a task or external pane never anchors (`splitAnchorFor`).
- **A session row's right-click menu** is matched before `[data-key]`, since a shelved or external row carries its project's key.
