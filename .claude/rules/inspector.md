---
paths:
  - "src/files.ts"
  - "src/inspector.ts"
  - "src/inspectorview.ts"
  - "src/callsheet.ts"
  - "src/toolio.ts"
  - "src/phase.ts"
  - "src/explore.ts"
---

# The inspector's Context card and tool calls

- **The Context card is a set of files, not a log** (`files.ts`, `contextHtml`). One entry per path with a `kind` that only climbs read → edited → created, because agents constantly re-read what they just wrote.
- **It is fed from PostToolUse**, not Pre: `tool_response.type` tells a `Write` that created from one that overwrote. **Bash is not modelled**; the git-backed working-set card already answers what it did to the tree.
- **The `Tools` tab is one line per call, and a row opens ./callsheet** with input and response as ./toolio renders them, capped at capture (4000 chars a side) and held in memory only: **a tool payload never reaches `localStorage`**.
- **A payload never goes in the rail**: 296px is ~38 mono columns. The row keeps which call, how long, and the first line of a failure's reason.
- **Pair Pre and Post by `tool_use_id`, never by tool name** (the name match is only the fallback for a payload with no id).
- **A failure carries no `tool_response`**: `PostToolUseFailure` puts the reason in a plain-string `error`, so read both.
- **The app has three lists of files** (the git working set via ./patchview's `fileSetHtml`, this card, and the explorer's index) and they describe a path the same way. The explorer is the superset; a fourth list joins them rather than sitting beside them (docs/explorer.md).
