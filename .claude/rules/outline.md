---
paths:
  - "src/outline.ts"
  - "src/terminal.ts"
  - "src/questions.ts"
  - "src/questionsview.ts"
---

# The conversation outline (docs/sessions.md)

- **A Claude pane may be on the alternate screen**, with no scrollback to jump. `tui: "fullscreen"` draws its own virtualised scrollback (`baseY` stays 0, `scrollToLine` moves nothing, a marker is overwritten next frame); `tui: "default"` prints into normal history. The outline branches on `buffer.active.type` and requires neither renderer.
- **Normal buffer**: find the question in scrollback and let xterm jump. **Alternate screen**: ask the TUI to page with its own keys (`PageUp`/`PageDown`, `Ctrl+Home`/`Ctrl+End`), re-reading the screen after each page. Keys, not the wheel (a notch is one line). None of these keys can put text in the composer or confirm anything.
- **The question is found by its TEXT, never a coordinate taken at submit.** `UserPromptSubmit` fires at Enter, on the input box's row, before the REPL commits the message above it. ./outline owns the match (`promptKeys`, `normLine`, `lineHasPrompt`: a short question must *lead* its row); the submit marker is only a hint.
- **An alternate-screen hunt starts from the nearer end** (`huntFromTop`: only when the list starts where the conversation does) and stops when a page stops changing the screen (`screenShift` reads a move in either direction) or its time budget ends. "No change" is believed only after the full wait, or the footer's repaint ends the hunt on step one.
- **A turn Claude submits for you** (task notification, `!` shell line, slash command echo) is dropped by `isEnvelope` on both paths.
- **Prompts are memory only**, like tool payloads. `/clear` empties the list; `/compact` and `/resume` do not. A resumed pane seeds once from the provider's **whole** transcript (the mirror's 512KB tail holds none of a long conversation's questions).
