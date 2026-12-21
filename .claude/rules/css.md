---
paths:
  - "src/styles.css"
  - "src/motion.ts"
  - "src/svgicons.ts"
  - "index.html"
---

# Styles, motion and icons

- **An infinite animation or a `backdrop-filter` is a per-frame GPU cost.** Each pins the WebView2 compositor to the monitor's refresh rate (144Hz on Windows desktops) for as long as it exists.
- **A dialog mounted at `opacity: 0` must not keep its blur**: the blur is gated on `:not(.show)`.
- **The switches are ./motion's table and nothing else**: `fx-still` (cancel), `fx-flat` (no blur), `fx-idle` (paused while the window is in the background, via main.ts's `onFocusChanged`), put on `<html>` by ./actions' `applyFx`. `fx-still` is a superset of `prefers-reduced-motion: reduce`, but the two must agree on the **substitutes** (animations that carry a state); `test/motion.test.ts` fails if those lists drift. Cancel and pause are separate on purpose: a cancelled animation restarts every glyph in lockstep.
- **Icons come from ./svgicons** (Lucide, inline SVG in `currentColor`); never a Unicode symbol painted as an icon (it renders from whatever fallback font, at whatever size). Size with `--ic`, never width/height; a fixed-size icon `<button>` gets `padding: 0` (no button reset; the browser's 6px pushes the icon right). The markdown reader emits no `<svg>` and uses CSS masks.
- `.dfile` must never get `overflow: hidden` (rules/diff.md).
