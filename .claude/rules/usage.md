---
paths:
  - "src/rl.ts"
  - "src/rlprobe.ts"
  - "src/accounts.ts"
  - "src/usage.ts"
  - "src/usageview.ts"
  - "src/usagedlg.ts"
  - "src/phase.ts"
  - "src-tauri/src/usage.rs"
  - "src-tauri/src/accounts.rs"
---

# Limits, usage and model names (docs/architecture.md, docs/accounts.md)

- **Claude account limits live in global `rl`**, holding the windows of the account **a new session would start on** (the login or a setup-token account). A `/login` or a change of that account swaps it with the slot rather than reading as a reset; a token pane's readings go to its own account's slot, never by the payload's.
- **A premium model's weekly window reaches no telemetry, so it is asked for, and it is a level.** The statusLine carries only `five_hour` and `seven_day`. ./rlprobe asks the CLI over its control protocol (`get_usage`, no tokens) when the limits popover or *Usage & spend* opens, never on a timer.
  - The probe **closes stdin rather than killing**, or it leaves a stale `~/.claude/sessions/<pid>.json`.
  - **Absent `model_scoped` is not an empty one**: absent keeps the last reading, `[]` means no such window.
  - **The label is the server's**, so a new model bucket needs no release.
  - One reading has no slope: drop burn rate, projection and time-to-cap.
- **A model is named on read, and both spellings land on one name.** The transcript scan stores `message.model` verbatim, live rows store `Sess.model`; ./usage's `modelName` maps both to one key, idempotently and for every model (no fixed opus/sonnet/haiku columns). ./usageview owns the colours, `modelSeries` the order.
- **Per-project cost comes from `cc-usage-detail`, never `cc-usage`** (docs/dashboard.md).
- Storage cadences for these keys: rules/storage.md.
