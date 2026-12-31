---
paths:
  - "src/state.ts"
  - "src/store.ts"
  - "src/sync.ts"
  - "src/synclink.ts"
  - "src/channel.ts"
  - "src/origin.ts"
  - "src/move.ts"
  - "src-tauri/src/origin.rs"
  - "src/roster.ts"
  - "src/usage.ts"
  - "src/actions.ts"
---

# Persistence (docs/architecture.md, docs/sync.md, docs/releases.md)

- **Every key is `cc-`-prefixed `localStorage`**; `grep '"cc-'` for the set. A new key goes in `SYNC_KEYS` (`test/sync.test.ts` fails on an unclassified one) **and** in one of ./channel's two lists: `own` (a preview build keeps it apart) or `shared` (written through). Wrong list = a setting leaking into stable, or a record a return to stable loses. A preview may add a key but never reshape a shared one.
- **Every read narrows rather than trusts**, through `store.ts` (`readObj`/`readList`/`safeParse`) or a narrowing local (`strMap`, `strList`, a `clamp*`), never a bare `JSON.parse`. `state.ts` reads at module scope in the module everything imports, so a throw there is a blank window. `"null"` and `"[]"` parse fine and fail later. Discard a bad value on its own.
- **A write on the telemetry path is a disk write** (a statusLine every ~10s per session). Three cadences: eager (`cc-usage`, small and unreconstructable), only-when-changed (`cc-cost-base`), floored and flushed on quit/midnight (`cc-usage-detail` 30s, `cc-io` 60s). Cap anything keyed by day.
- **The store belongs to the page's address**: changing the scheme or host in `origin.rs` empties it, unless `move.html` brings it along (docs/architecture.md § The page's address).
- **A tool payload never reaches `localStorage`** (memory only), and neither do prompts.
- **`state.ts`'s setters assign and nothing else**; persistence and `renderAll()` happen at the call site (`actions.ts`). A settings picker once called the state setter and the choice never persisted.
- **Paths are stored precomposed (NFC)**: `nfcPath` on entry, and readers repair what they stored before (`favList`, `pathMap`, `clampGroups`, icon and roster reads).
