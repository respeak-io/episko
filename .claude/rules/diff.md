---
paths:
  - "src/diff.ts"
  - "src/diffview.ts"
  - "src/patchview.ts"
  - "src/health.ts"
  - "src-tauri/src/health.rs"
---

# The diff overlay and code health

- **The overlay is shaped like a pull request**: an always-visible index rail and sticky file headers, both answering *which file am I in*.
  - `.dfile` must never regain `overflow: hidden` (each section would become its own scrollport and the header would stick to nothing).
  - A fold addresses its section by index (`fileSection`), never by walking up from the header (that lands on the shared sticky box `.dftop`).
  - The rail's spy allows one header's height of slack.
- **What a hunk means is ./diff's**: deletions pair with additions by **similarity, not position**, and word marks inside a pair are dropped below a similarity floor.
- **Code health is a signal, never a gate, and never delays the diff.** Chips land on a second pass (`project_health` reads the whole project); `applyChips` inserts into the existing DOM, since a repaint resets folds, scroll and the node under the pointer.
- **The backend answers facts, the frontend owns thresholds** (`[health]` in `.episko/episko.toml`; `clampHealth` refuses 0). **`measured: false` never renders as clean.**
- **A rule that fires on ordinary code is worse than none** (no `.unwrap()` rule: 156 hits in `git.rs`). Point a new rule at real code, not a fixture. Lessons already paid for: strip visibility modifiers before naming a function (`pub(crate)`); blank string literals and skip non-source paths before matching a silenced error; only a declaration can win the length chip (not a `describe(…)` call); nesting is measured from the enclosing function with the indent step detected per file.
- **A finding is selected, not flashed.** A chip lights every line it covers until another is picked; repeat clicks walk its places. `Chip.lines` is what to mark, `Chip.places` what a click walks. **Copy findings** puts them on the clipboard as text for a session, via `tauri-plugin-clipboard-manager`, never `navigator.clipboard`.
