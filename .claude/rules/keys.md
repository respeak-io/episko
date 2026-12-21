---
paths:
  - "src/keys.ts"
  - "src/main.ts"
  - "src/settings.ts"
  - "src/footer.ts"
  - "src/footerview.ts"
  - "src/palui.ts"
  - "src/sidebarview.ts"
  - "src/confirm.ts"
---

# Shortcuts and status-bar popovers

- **Read every shortcut from its binding.** `keyPrefs` (./state, from `keys.ts`) is the one table: `matchAction` dispatches it in main.ts, Settings › Keys rebinds it, the footer, palette hints and sidebar titles read it. Never compare `e.key` to a letter for an app shortcut; never spell a chord into a label. Matching is exact.
- **Escape stays hard-coded**: it backs out of whichever dialog is open, so it is nine bindings, not one. A tenth in `confirm.ts` pre-empts all of them (capture-phase listener at module scope + `stopImmediatePropagation`).
- **Read a chord through `activeBind(keyPrefs, id)`, never `keyPrefs.binds[id]`**: that is where the master switch applies. **The Settings picker is the one exception**: it edits the stored chords, so with the switch off it still shows them.
- **Two independent levels of off, neither destructive**: a cleared row (`binds[id] === null`) and the master switch round-trip separately through `cc-keys`; turning the switch back on must not resurrect cleared rows. Neither reaches Escape or a terminal's own copy/paste.
- **Every status-bar popover carries a quick open** (`popGoHtml` in ./footerview, `data-fgo`, `openFootTarget` in main.ts): one icon in the header's right corner, never a row. `"usage"` is the Usage & spend window; every other value is a Settings section id, and a misspelt one opens Settings at the top silently. `test/dispatch.test.ts` holds the two lists together.
- The previews in Settings › Status bar paint popovers with the same renderer (`.fpv-pop` kills pointer events); nothing inside one may shrink to fit the preview's height cap.
