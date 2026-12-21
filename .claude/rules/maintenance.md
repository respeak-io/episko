---
paths:
  - "src/maint*.ts"
  - "src/maintmanifest.json"
  - "src/deploy.ts"
  - "src/proposing.ts"
  - "src-tauri/src/maint*.rs"
  - "src-tauri/src/deploy.rs"
  - "src-tauri/src/forge.rs"
  - "src-tauri/src/lockfile.rs"
  - "src-tauri/src/deps.rs"
---

# Maintenance (read docs/maintenance.md first)

- **Unknown is never green.** Only a facet with an `ok` source and positive evidence draws the grey dot; a tool recognised but unreadable is a *marker* (*can't check (X)*). A gap is `None`, never 0.
- **Rust reads facts and a typed coverage; TS decides.** The frontend names no vendor (`test/maintsources.test.ts` checks the maint modules).
- **`src/maintmanifest.json` is the one list both sides read.** `test/maintsources.test.ts` holds its ids to `SOURCES`/`MAINT_CAPS` and the wire enums (`CiStatus`, `Severity`, `AdvisoryKind`, `DeployState`, `EnvTier`, `ForgeBy`) to their Rust twins.
- **A source's cost class is enforced in Rust** (the cost gate, `TRUSTED_BINS`): a scan never runs a program in the project (`tool`) or touches infrastructure (`remote`); those run on a click. A `public` source needs its manifest `sends` sentence.
- **Only a person starts a scan**: choosing the view, or a boot that lands on it. `test/maint.test.ts` fails if `openFleet`, `loadFleet`, `renderFleet`, `buildView` or `maintpop`'s paint/open can reach one.
- **Tokens never leave Rust**: a sealed token only over https to the host it was saved for (`sealed_ok`), on curl's stdin, never in a scan. ssh writes nothing under `~/.ssh` (`SSH_OPTS`).
- **Every verb prefills an agent and never sends.** A maintenance session tiles up to eight agents on `maint/<line>` branches.
- `data-mt*` is probed only by ./maintui's `maintClick`, held by `test/dispatch.test.ts`.
