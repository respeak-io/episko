# The Atlas tab

project-atlas, a tool in a repository of its own, opens a web app in a real browser, photographs every screen and records which button leads where. The result is a folder, `atlas/.out`, and a viewer: a map of the screens, the user stories step by step, and what changed between two captures. Episko **hosts** that viewer on a project's dashboard and reads the folders. It does not capture by itself, edits no config and writes nothing into the project.

## The pieces

| | |
|---|---|
| `src-tauri/src/atlas.rs` | what captures there are, and the file server the viewer is loaded from |
| `src-tauri/atlas-viewer/` | the viewer, vendored by `scripts/vendor-atlas.mjs`, compiled in. `VERSION` names its commit |
| `src/atlas.ts` | the rules: which capture, compared with which, how old, the viewer's messages, the briefs |
| `src/atlasview.ts` | the bar and the notes that stand in for the frame. Emits `data-atl*` only |
| `src/atlasui.ts` | the state, the frame, the bar's verbs. The only prober of `data-atl*` and caller of `atlas_*` |
| `src/dashboard.ts` | owns the tab (`dashTab`), as it does for Maintenance |

## When something is read

The tab exists when a checkout of the project holds a capture (`atlas/.out` or a copy `atlas/.out-<name>`) or an `atlas/atlas.config.mjs`.

- `atlas_here` runs when a project is opened. It looks files up and reads none.
- `atlas_list` runs when somebody **looks at the tab**, on the bar's reload button, and when a task named `atlas` ends in this project. A step back or forward inside the atlas is no new look. It reads every `atlas.json` and asks git how far each checkout has moved on.
- Nothing runs at startup and nothing from a render. `paintAtlas` is in the dashboard's pass and only builds strings; `test/atlas.test.ts` holds both.

A capture an agent makes in its own shell is no task of Episko's, so it shows on the next look or on reload. In a monorepo the atlas is found where the project is: `packages/web/atlas` belongs to a project opened on `packages/web`.

## Which one is shown

The newest readable `.out` of any checkout, and a kept copy only when there is no `.out`. The bar's *Showing* menu has them all, plus the checkouts with a config and no capture yet. The choice and the place in the viewer are kept per project while Episko runs, and nothing of it is stored.

*Compare with* starts at nothing. A click away stands the suggestion: for a worktree's capture the main checkout's, otherwise the newest kept copy of the same checkout, and always the same product. The viewer does the comparing, in the browser, when the folder has no fitting `diff.json`.

A capture is **out of date** when git counts commits in its checkout after the one it names. A commit git does not know, or none, is *not known* and is never shown as up to date.

## The three verbs

- **Capture** runs the project's own task named `atlas` (a package script, a just recipe, a `tasks.toml` entry) in a pane, through `runRunnable` like a click in the run picker. It runs in the checkout on screen whatever *Settings › Tasks* says about the folder (`TaskLaunchOpts.ownCwd`), since the config and the output are that checkout's. No such task, no button; one that cannot run (its tool is not on PATH) leaves the button greyed with the reason. Two runs would write one folder, so the button is busy from the click on, also while the task's dependencies run and there is no pane yet (`isUnderway` in `tasks.ts`).
- **Update with an agent** starts a session in that checkout with a brief typed in and not sent. The user sends it as their own words and `atlas.json` came with the repository, so `updateBrief` takes only what cannot hold a sentence from it: a sha, a branch name, a day, journey ids.
- **Open in browser** opens an address of its own, which works until Episko quits or eight newer ones were opened.

⌘K has *Set up an atlas*: a project that has one opens its tab, any other gets an agent with a brief, also typed and not sent.

## The server

`atlas_open` starts one `tiny_http` listener on `127.0.0.1` the first time it is called. Every open gets an address with a random token, `/<token>/viewer/`, `/<token>/atlas/` and `/<token>/before/`, and `atlas_close` forgets it. Under a token only these three folders are answered: GET and HEAD, a `Host` that is this address, no `..`, no backslash or colon, and a path that still lies in the folder after links are followed. The headers are those of project-atlas's own `serve.mjs`: a saved page (`page.html`) runs no script. Files are read whole and closed, because on Windows a capture cannot replace a file somebody holds open.

**The frame can call no command.** Tauri answers a page from another origin only when a capability lists it under `remote`, and none of ours does. `http://127.0.0.1:<port>` is another origin than the app's, so the viewer, and any captured page in it, is refused. `a_page_of_this_server_can_call_no_command` in `atlas.rs` tests that against our real capability file. Never add a `remote` entry that matches localhost.

The frame has `sandbox="allow-scripts allow-same-origin"`. The second one keeps its origin, which the message check needs; it is not the app's origin, so it cannot lift its own sandbox.

## The frame

`#atlasFrame` is static in `index.html`. A frame that is written again, or moved in the document, loads again and forgets where one stood, so the paint goes into its two neighbours, `#atlasBar` and `#atlasNote`, and switching tabs only hides it. It loads when another capture is chosen, when the one on screen was made again, or on reload, each time at the same place. Another project empties it.

It is navigated with `location.replace`. A `src` would add an entry to the web view's own history, and Back inside the frame would lead to an address that is closed by now.

**Messages** are objects with `atlas: 1`. We read them only from our own frame's window and its origin, then narrow them (`viewerMsg`).

| From the viewer | |
|---|---|
| `ready` | it listens now: we send the theme, and `go` if Back was pressed meanwhile |
| `hash` | where it stands |
| `key` | a chord, function key or Escape it had no use for; `BrowserBack` and `BrowserForward` for the mouse's side buttons and Alt+Left/Right |

| To the viewer | |
|---|---|
| `theme` | `light` or `dark`, Episko's own |
| `go` | a hash to show |

A key is sent on as a `keydown` on the frame element, so every listener on the window sees it like a real one, the capture-phase ones too. Typing never comes through: `viewerMsg` takes a plain key only when it is Escape or a function key.

A click into the frame is no click in our document. All we get is that the window loses the focus to it, and that closes the open menus.

**Back and forward.** A view, a story and an open screen are steps (`atlasPlace`). The filter, the search and the step within a story ride along in `Place.hash` and are refreshed in place. `goAtlas` sets the hash before the viewer answers, or the pass that records the place would see the old one and write a new step.

The viewer never goes back by itself: it hands the mouse's side buttons and Alt+Left/Right over, and `goNav` decides (`step` in `viewerMsg`). Inside a screen's *Live page* no script runs, so presses there reach nobody.

The viewer advises whoever serves it to send `frame-ancestors`. We do not: a page would have to know the random token to frame it, and a wrong entry for `tauri://localhost` would leave the frame empty on macOS, where we cannot try it.

## The viewer's copy

`node scripts/vendor-atlas.mjs <project-atlas folder>` copies `dist/viewer`. Run it after a build over there, and never edit the copy. `atlas/2` in `atlas.rs` is the format this viewer reads: a newer capture is listed with the sentence that says so.

To look at a real capture through the real server:

```sh
ATLAS_DIR=<project> cargo test --lib -- --ignored live_atlas --nocapture
```

It prints addresses and answers for `ATLAS_SECS` (600).

## Platforms

Windows was tried in WebView2 159 with a scratch window: the page at `http://tauri.localhost` may frame the server, messages pass both ways, and a command called from inside is refused. On macOS the app's page is `tauri://localhost`, and the frame is plain http. `NSAllowsLocalNetworking` in `Info.plist` allows that for local addresses only. Whether WKWebView needs it for a loopback address has not been tried on a Mac yet; `RELEASE.md` asks for it.
