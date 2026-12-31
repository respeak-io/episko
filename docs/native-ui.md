# Native UI: one title bar, and the tray menu

> Rules and their reasons, compressed. The full narratives live in git history (CLAUDE.md before the split). Trust the code over the docs when they disagree, and fix the doc in the same commit.

## One title bar: the header

The app draws its own header, so the native bar is gone on both platforms, by different routes, and the difference is the point:

- **macOS keeps its decorations**: `titleBarStyle: "Overlay"` + `hiddenTitle`, the *real* traffic lights floated over `.top` (drawing our own loses the green button's zoom-or-fullscreen duality); `html.mac` reserves the gap, `html.fs` closes it in fullscreen. **`trafficLightPosition.y` is not the gap above the buttons**: tao sizes the titlebar container to `button_height + y` and AppKit keeps the button at `origin.y = 9` of a 14pt button, so the visible gap is `y − 9` and centring wants `9 + (H − 14) / 2`, giving **22** for today's 40px `.top`; the arithmetic is checkable in a ten-line `swift` script against a bare `NSWindow`, cheaper than a rebuild per guess.
- **Windows**: `decorations: false`, `#winCtl` draws minimize/maximize/close.
- **A browser gets neither**: the same HTML opens on vite's port, and `IS_WIN` is a user-agent read, so everything acting on the native window gates on **`IS_TAURI`** (`dom.ts`), including the platform class itself (no class → CSS shows no controls, reserves no gap).

Easy to get wrong:

- **The window is built in `setup()` rather than by the config** (`"create": false`): `decorations` is not a per-platform config key, and a `tauri.windows.conf.json` would replace the whole `windows` array. **Flipping it after creation behaves differently**: tauri attaches its undecorated-resize child window only when the webview is created over an *already* undecorated window; a late flip yields edges that cannot be dragged. (tao does not drop `WS_CAPTION`; it zeroes the non-client area, keeping shadow/corners/snap, so a style-bit check reads "decorated" either way; measure `GetClientRect` vs `GetWindowRect` instead: 1px inset here, 30 with a bar.)
- **Dragging is `data-tauri-drag-region="deep"`** on the header, which excludes only what the DOM calls clickable. `#kbar` (the search field, also the Fleet agent's door) is a `<div>` with a click listener, so it opts out explicitly (`="false"`), or the drag swallows its mouseup and ⌘K stops opening with nothing logged. `renderKbar` sets only its class, so the opt-out attribute survives every paint.
- **Close goes through the OS close request** (`win.close()`), giving the same `quit-requested` confirm as Ctrl+Q, never around the guard.
- **Maximize is only asked for**; the glyph flips on the `onResized` that comes back (also catching Win+↑, snap, and the drag region's own double-click; the same listener tells macOS it entered fullscreen).

## No OS dialogs: `confirm.ts`

The same argument as the title bar, one layer up. Every yes/no question was
`ask()` from `tauri-plugin-dialog`, which draws the platform's own box; all ten now go
through `ask` in `confirm.ts`, which keeps that function's exact signature so a call
site changes only its import.

- **The reason is not only that it looked foreign.** A native box cannot say which of
  its two buttons is the destructive one — "Remove" and "Cancel" come back as two grey
  buttons in whatever order the platform prefers — and it flattens a message written in
  paragraphs into one blob. `kind` now picks the button: `info` accent, `warning`/
  `error` red. `dialogBody` (`format.ts`) reads the message's blank lines, bullets and
  backticks, so the prose stays plain text and is edited where it is written.
- **`open` stays native and must.** That one is the OS *file browser* — sidebar,
  recents, permissions — and an in-app imitation is strictly worse. It is the only
  export of that plugin still imported anywhere; `test/confirm.test.ts` fails on any
  other, in any module.
- **It has its own backdrop, not `#scrim`.** These open *over* `#wtDlg` and `#mgrDlg`,
  so sharing would mean pulling the backdrop out from under the dialog that asked, or
  teaching `dropScrim` about a dialog that outranks everything it lists. z-index 92/93,
  above every other overlay; the contract test asserts nothing outranks it. The sheets that
  share its look (`.cfm.srv`) stand at 90/91, so a question raised while one is open is on top.
- **A question an agent raised (`unasked`) does not take the keys you are typing.** It opens over
  whatever pane you are in, so for 0.7 s no key counts, the focus goes to the box rather than the
  button, and ⏎ confirms only once ⇥ moved to the button. No click counts for as long, and one
  beside the box never answers. A held ⏎ or space answers nothing in any
  dialog. `quote` shows the agent's own text (a brief) whole and set apart from the app's words.
- **A modal has to actually own the keyboard**, and one capture listener is not enough
  to do it. `confirm.ts` registers its `keydown` at module scope so it runs before
  main.ts's (added later, same target, same phase), and calls
  **`stopImmediatePropagation`** — the weaker `stopPropagation` blocks main.ts's
  *bubble* dispatcher but not its capture-phase listener for `reveal`, which is how
  ⌘⇧⏎ opened a Finder window from behind an unanswered "Remove worktree?". Esc, the
  cancel button and a backdrop click all resolve `false`; a question raised while
  another is up queues behind it rather than cancelling it.
- **Closed means `visibility: hidden`, not just `opacity: 0`.** The app's older
  overlays get away with opacity alone; this one has two buttons that answer a
  destructive question, and an invisible "Remove worktree" left in the tab order is
  reachable by ⇥ from anywhere in the app.

## No native tooltips: `wireTips`

The same argument again: the browser's own `title` box is the OS's font and colours, appears
late, and sits wherever the cursor happened to be. Every tooltip is the app's `.tip`, drawn by
`wireTips` in `dom.ts`, and nothing changes at a call site: `title="…"` and `data-tip="…"` both work.

- **The title is taken on hover, not rewritten in source.** Blink and WebKit both decide which
  title to draw *after* the mouse event that reached the element has been dispatched (`mouseMoved`
  dispatches, then calls `mouseDidMoveOverElement`), so a capture-phase `mouseover`/`mousemove`
  that moves it into `data-tip` is in time. **Every ancestor's title is moved too**, because a
  parent's title shows through a child that has none; an empty one still ends the walk, as it does
  natively. `mousemove` is there for a repaint that sets a title again under a pointer that has
  not moved.
- **Once hovered, `el.title` reads `""`.** Read a tooltip's words from your own model, never back
  from the DOM. A guard written as `el.title !== tip` still works, and rewrites once per hover.
- **An icon whose title was its only name gets it as `aria-label`**, so a screen reader keeps it.
- **Anchored to the control, not the cursor**: above it, below when there is no room, clamped to
  the window. A host taller than 48px (a row, a card) puts it by the pointer instead.
- **A repaint's twin keeps the tip**: a node with the same words replaces the hovered one
  without a blink or a second wait. A click, a key or the wheel puts it away until the pointer
  moves on, and within 500ms of one tip the next opens at once.
- **A card, not words: `data-tipcard="<key>"`.** The tip asks the provider registered with
  `setTipCard` for trusted markup when the pointer arrives, so live figures stay out of the host's
  markup (an `innerHTML` guard would repaint on every one). A session row's is ./sesstip's facts,
  drawn by `sessCardHtml`; a child with a `title` of its own still shows that instead.
- **A surface with a tooltip of its own uses its own attribute.** The usage heatmap's follows
  the cursor and reads `data-utip`; while it read `data-tip`, both were drawn.
- **It sits at z-index 90**, over every overlay but `confirm.ts`'s, which holds no tips and must
  stay on top (`test/confirm.test.ts`).

## Inspector cards

The agent inspector has three kinds of card. **Act cards** (Needs you, API error, Drift, Tracked,
Background agents) speak when needed and never fold or hide. **Status** has no title and always
shows. **Reference cards** (Processes, Your questions, Plan, Context) and the untitled *Branch and
working set* are what you choose: `cc-insp-cards` = `{ hidden, folded }`, parsed by ./inspcards.

- **A card's title is its one header control** (`cardHead`): a button with `aria-expanded`,
  Enter/Space to fold, Alt/⌥-click to fold or unfold every card. The chevron slot is reserved and
  empty on an open card until the header is hovered or focused, and stays as ▸ on a folded one.
  The fade is CSS under `prefers-reduced-motion: no-preference`; `fx-still` kills it with the rest.
- **Siblings sit beside the button, never inside it**: ↗ on Your questions, Files|Tools on Context
  (drawn only while open: a switch for a closed body opens on nothing). The dispatcher tests them
  before `data-cardfold`.
- **A folded header keeps the body's job**: Processes keeps `data-psum="all"` so `tickProcs` patches
  it with no repaint, Plan keeps `2 / 5` and its bar, Questions its count, Context
  `N files · M calls`. Folding writes the key and repaints; focus is put back on the same
  `data-*` control after `paintInspector`'s swap.
- **One menu for the whole panel, "Inspector shows"**: right-click anywhere but an act card (those
  keep the native menu so a command or path stays copyable), or Shift+F10 / the Menu key through
  an explicit keydown, since WKWebView raises no `contextmenu` for them. Copy first when text is
  selected; the cards as `menuitemcheckbox`; fold/unfold every card; *Inspector settings…*.
  `inspMenuSpec` is pure and `test/inspcards.test.ts` fails if an item is a number, a choice or a
  behaviour switch: those live in Settings only. The status bar has the same menu, built from
  `FOOT_SEGS` by `footMenuSpec`.
- **Hiding never asks**: an `actToast` with Undo says where the card comes back (the menu,
  Settings › Inspector, ⌘K). No standing "show it again" line, as a hidden status-bar segment
  leaves none. Every route lands in `toggleInspCard`.
- **Hidden is stored, not shown**, so a card added later shows for everyone. On first read, a
  `cc-outline.enabled` of false becomes `hidden: ["questions"]`; for one release the switch also
  writes `cc-outline.enabled` in step, for older builds on the preview channel and synced machines.
- **The plan is windowed around the live step** (`planWindow`): `✓ N done`, the step in progress,
  up to three after it, then a real `+N more` / `Show fewer` button held in memory like the
  outline's.
- **A fresh install's status bar is quieter**: on the tour's first run (`initTour()` true) and with
  no `cc-foot` stored, `FRESH_FOOT` hides Session count, Disk I/O, Where new sessions open,
  Shortcuts and the debug button. An existing bar never changes.

## The ⋯ menus

The top bar, the stage header and the rail's heading each have one ⋯ (`./moremenus`, pure; wired in
main.ts through ./menu). Every item there is also reachable another way, so a menu row is never the
only door.

**Which verbs also stand as buttons is the user's choice** (`cc-bars` = `{ hidden }`, ./barprefs pure,
./barsui draws and wires): right-click the bar, or Settings › Header buttons.

- **An update takes no button away.** Nothing stored means everything shows, since that install had
  them all. Only a first run seeds `FRESH_BARS`, with the quieter status bar and `ctx: "hover"`
  (`seedFreshLook`).
- **The ⋯ always holds every verb**, shown as a button or not, so its rows never move and hiding
  loses nothing (`test/barprefs.test.ts`). A button and its row call the same function in main.ts.
- **On or off, in a fixed order; no dragging.** The tour, the docs and Ask Episko point at places, and
  a header that wraps differently on every machine cannot be tested at narrow widths.
- The buttons sit `hidden` in index.html and `syncBars` shows them after the header is painted: what
  the stage can offer (`stageMoreIn`) decides beside the switch. A dashboard's header has its own
  controls, so the right-click menu stays native there.
- *Names on the buttons* gives way below 1081px of window: the icons stay.
- **The context figure on a row** is always, on hover or off (`ctxShow` in ./rowprefs), beside the
  other row tags but a setting of its own.

- **Top bar, `#moreBtn` "More"**, beside Settings: *History, all projects*, *Shelve all sessions…*
  (the old Sign off sheet, ./signoff, now hung from the ⋯), *Maintenance* (the chip's popover hung
  from the ⋯; with Maintenance off, Settings › Maintenance; with nothing to show, the fleet's
  board) and *Keyboard shortcuts* (Settings › Keys). Caffeinate's cup and ▾ stay standing.
- **Stage header, `#btnMore` "More for this session"**, right of ＋ Session: *Open a terminal here*,
  *History of this project*, *Shelve this session* (only where `canShelve`), then *Copy the folder
  path* and *Reveal the folder*. On the project pane and a review the first two are left out, as
  that pane has its own tiles; the ⋯ is hidden when it would open on nothing (the fleet). ▶ Run always
  stands.
- **Rail, `#railMore` "Projects"**, beside the PROJECTS heading: *Sort order* as a ticked group
  (./menu has no submenus; Settings › Sidebar and ⌘K change it too), *New group…*, *Add a project
  folder…*, and *Collapse all groups* / *Expand all groups*, each only while it would change one.
  Collapse sidebar stays a button. Until a project is pinned, the rail also draws its own *Add a
  project folder…* row (`firstAddRow`, `[data-add]`), which is what the tour's first step lights.
- **A shortcut is drawn at the row's right** (`MenuItem.kbd`), read from its binding through
  `comboText(activeBind(…))`, so a cleared chord shows none. ⌘⇧H opens History scoped to the
  project on stage, so the top bar's *all projects* row shows it only when nothing is on stage.
- **The folder path is the project name's tip** and, when switched on, a line beside the title
  (`setHeadPath` writes both; `stageHeadPath()` is what *Copy* hands over).
- **A pick that opens a popover waits a tick**: the menu's click is still bubbling to the
  document's outside-click closers, which would shut the popover on the same click. A second press
  on an open ⋯ only closes it (`menuOpenFrom`).
- **With *Maintenance while all is quiet* off, the chip shows only while it has news**: red or amber,
  or a scan of its scope out. ⋯, ⌘K and the fleet still reach Maintenance.
- **The status bar says only what changes**: the repo link is *Settings › Updates › Source code*,
  and Sync's segment is drawn only while this machine is out of step (./syncui).

## The tray menu

The OS owns the font, row height, highlight and radius; Episko controls each row's string and its 16px image. Sessions group under their project and carry status as a coloured icon beside a `title · status` label, the title being Claude's own OSC summary of the conversation (clipped to one line; the branch fills in until a summary arrives); the header row says which repo. The menu is as wide as its widest row, so the clip length in `tray.ts` is the width policy.

- **Menu item text is always drawn in the menu's own colour**: glyphs in labels (`◆` waiting, `✕` died) arrived Quit-grey. Icons are images and are **not** tinted, which is the whole reason they exist.
- **Therefore the icon must not be a template image**, the exact opposite of the tray icon in `run()`, which *is* one. Swap the two and every dot comes out menu-grey.
- **The frontend picks shape and colour, Rust only rasterises**: `GCLASS` maps status → class, `styles.css` gives the hue, `tray.ts` reads it back (`classRgb`); a palette copied into Rust would part from the sidebar at the first re-step.
- **32px source**: muda scales to an 18pt row on macOS and blits into a hard-coded 16×16 on Windows, and 32 halves exactly for one and still out-resolves the other on retina.
- **A project header is a *disabled* item, and disabled is load-bearing**: the menu handler treats every unrecognised id as a session to select (the `sid` catch-all); disabled items fire no `MenuEvent`. Anything new needs a matched id or `enabled(false)`.
- **The signature guard covers the icons**: shape and colour are in the signature alongside the label, because a shell going live→ended changes no wording but must repaint.

Windows has no `set_title` (icon only); whether the 16×16 blit reads well there is a `RELEASE.md` click-through.
