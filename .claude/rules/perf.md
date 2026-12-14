---
paths:
  - "src/perf.ts"
  - "src/debug.ts"
---

# Debug console and Diagnostics (docs/architecture.md)

- The 🐞 console is state-of-now: `dlog()` into a 400-entry ring, `dbgSnapshot()` mirrored to `$TMPDIR/cc-launcher/episko-debug.json`. The durable timeline is the rolling `episko.log` (+ `panic.log`) in the OS app-log dir; every `dlog()` tees there via `log_frontend`.
- **Settings › Diagnostics records growth**: a reading every few minutes, teed via `log_frontend`, **never `dlog`** (it would push real events out of the ring).
- **It ships off**, and the tab says why: it must be armed before the day it is needed.
- **A counter's `kind` decides what it may accuse**: only `growth`, never a `level` (scrollback saturates by design) or a `rate`.
- **No verdict under half an hour or across a reload**: a busy turn looks alarming, and a reload resets every counter (it reads as a cure).
