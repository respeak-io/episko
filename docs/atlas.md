# The Atlas tab

project-atlas (`@respeak/project-atlas` on npm; the name without the scope is somebody else's), a tool in a repository of its own, opens a web app in a real browser, photographs every screen and records which button leads where. The result is a folder, `atlas/.out`, and a viewer: a map of the screens, the user stories step by step, and what changed between two captures. Episko **hosts** that viewer on a project's dashboard and reads the folders. It does not capture by itself, edits no config and writes nothing into the project.

## The pieces

| | |
|---|---|
| `src-tauri/src/atlas.rs` | what captures there are, and the file server the viewer is loaded from |
| `src-tauri/atlas-viewer/` | the viewer, vendored by `scripts/vendor-atlas.mjs`, compiled in. `VERSION` names its commit |
| `src/atlas.ts` | the rules: which capture, compared with which, how old, the viewer's messages, the briefs |
| `src/atlasview.ts` | the view switch, the capture button and what stands in the frame's place. Emits `data-atl*` only |
| `src/atlashistory.ts` | what a commit or branch in the graph can be compared with, and what such a run left |
| `src/atlasdraw.ts` | the empty pane's drawing, a string of SVG |
| `src/atlasui.ts` | the state, the frame, the messages, the verbs. The only prober of `data-atl*` and caller of `atlas_*` |
| `src/dashboard.ts` | owns the tab (`dashTab`), as it does for Maintenance |

## When something is read

**Every project has the tab.** One without an atlas is offered one there. A project *has an atlas* when a checkout holds a capture (`atlas/.out` or a copy `atlas/.out-<name>`) or an `atlas/atlas.config.mjs`.

*Not for this project* takes the tab away for that project, on this machine (`cc-proj-prefs[key].atlas`, only ever `false`; `atlasTab` decides). It comes back through the toast's *Undo*, ⌘K *Set up an atlas*, *Project settings › Atlas tab*, and by itself once there is an atlas: the answer was about the offer.

- `atlas_here` runs when a project is opened. It looks files up and reads none.
- `atlas_list` runs when somebody **looks at the tab**, on *Read the captures again*, when a task named `atlas` ends in this project, and when an agent's turn ends here while the tab is up. A step back or forward inside the atlas is no new look. It reads every `atlas.json` and asks git how far each checkout has moved on.
- Nothing runs at startup and nothing from a render. `paintAtlas` is in the dashboard's pass and only builds strings; `test/atlas.test.ts` holds both.

A capture an agent makes in its own shell is no task of Episko's. The end of a turn in this project counts as a look while the tab is on screen (`atlasTurnEnded`), so a first capture shows up by itself; otherwise it is there on the next look or on reload. In a monorepo the atlas is found where the project is: `packages/web/atlas` belongs to a project opened on `packages/web`.

## Which one is shown

The newest readable `.out` of any checkout, and a kept copy only when there is no `.out`. That is the first look only. After it the tab stays with its checkout (`settlePick`), also while that has no capture, and `cc-atlas-shown` keeps the checkout per project over a restart; the rest of the choice and the place in the viewer are kept while Episko runs. A newer `.out` of another checkout is offered in a toast with its branch and folder, once (`newerElsewhere`), and only *Show it* changes the screen. The popover's *Showing* has them all, plus the checkouts with a config and no capture yet, and names the folder of the one on screen, as the button's tooltip does.

*Compared with* starts at nothing. The suggestion stands first in it: for a worktree's capture the main checkout's, otherwise the newest kept copy of the same checkout, and always the same product. The viewer does the comparing, in the browser, when the folder has no fitting `diff.json`.

A capture is **out of date** when git counts commits in its checkout after the one it names. A commit git does not know, or none, is *not known* and is never shown as up to date.

## The verbs

- **Capture** runs the project's own task named `atlas` (a package script, a just recipe, a `tasks.toml` entry) in a pane, through `runRunnable` like a click in the run picker. It runs in the checkout on screen whatever *Settings › Tasks* says about the folder (`TaskLaunchOpts.ownCwd`), since the config and the output are that checkout's. No such task, no camera; one that cannot run (its tool is not on PATH) leaves it greyed with the reason, and so does one whose command can be read and has no `capture` in it (`otherCommand`: a package script, a `tasks.toml` line). A just recipe or a script that calls another task cannot be read and is taken at its name. Two runs would write one folder, so while one runs the camera is the way to its pane instead, from the click on, also while the task's dependencies run and there is no pane yet (`isUnderway` in `tasks.ts`).
- **Update with an agent** starts a session in that checkout with a brief typed in and not sent. The user sends it as their own words and `atlas.json` came with the repository, so `updateBrief` takes only what cannot hold a sentence from it: a sha, a branch name, a day, journey ids.
- **Add to the atlas**, beside a large screen in the viewer, is the same for the pages its links lead to and nobody captured (`addBrief`). A plain recapture would not find them: the config names what is captured. The wish comes out of the frame, so Episko asks first and names the pages, and `askedPages` takes only addresses of plain characters without a space, also an encoded one. Words joined by hyphens still get through, so the brief calls the addresses data.
- **Open in browser** opens an address of its own, which works until Episko quits or eight newer ones were opened.

The empty pane and ⌘K have *Set up*: a project that has an atlas opens its tab, any other gets an agent with a brief, also typed and not sent. While that session is open the pane offers it instead of a second one.

## Earlier commits

The commit graph has an *Atlas* button beside the selected commit when the project has an atlas, and the capture popover leads there (*What changed since a commit…*). `historyRuns` offers up to three kinds of comparison:

| | runs |
|---|---|
| What *branch* changed, unless the main checkout's branch or its upstream holds it already (`git_base`) | `--since <the main checkout's branch, or its upstream> --to <branch> --commits` |
| What this commit changed | `--since <first parent> --to <commit>` |
| Everything since this commit | `--since <commit> --commits` |
| What changed from A to B, with two commits picked in the graph (docs/commit-graph.md) | `--since <A> --to <B> --commits` |

A local branch is as old as its last pull, so `git_base` takes its upstream (`origin/main`) where that shares more with the commit. It reads what the last fetch left and fetches nothing.

The arguments go behind the project's own `atlas` task (`TaskLaunchOpts.args`, `withArgs`; npm alone needs a `--`), so the task has to be a script that ends in `atlas capture`. A just recipe takes no arguments it did not declare, and `noHistory` says so in the menu. Only plain names reach the command: a branch with any other character goes in as its sha. The run needs today's config, so it takes the checkout on screen when that has one, else the main one's, else the first that has.

project-atlas does the work: it captures commits in a copy of the repository, keeps them as `atlas/.out-<sha8>`, and writes `diff.json` into the later one. `--commits` adds which commit changed what, with pictures of each screen before and after it in `commits/`.

**From the captures so far.** project-atlas keeps every capture in the repository's git folder (`<common dir>/atlas/<config folder>`), as frozen pages and for all worktrees, and `--known` answers the same comparisons from there in seconds, without starting the app. `atlas_past` reads the heads of its records: the graph marks each captured commit with a camera, and `knownRuns` puts these comparisons first in the menu where a capture lies in question (one alone compares with nothing). A capture of uncommitted work marks no commit, but counts for the commits after it, since the command finds the one that later held the same files. A file git does not know (`loose` in the record) takes no camera away. Two commits on different lines are compared since they parted, and the menu says so. After a rebase the camera is gone and the command still finds the capture. The result is always the pair `atlas/.out-changes` and `.out-changes-before`, which `against` keeps apart from real captures: they carry the time of the capture they are drawn from.

When the pane ends, `historyMade` looks for a `diff.json` newer than the run's start and for the capture it names (`Capture.compared`, matched by `capturedAt`). For a commit or a branch it looks in every `.out-<sha8>` of the checkout, because the command reads the branch when it starts and the branch may have moved on since the graph was read, or since the last run of that pane. The exit code would not do, since a journey that broke off is a 1 as well. For the same reason `captureRun` counts such a pane while it runs and never as a failed capture. With the tab up the atlas goes to *Changes*, otherwise a toast offers it. A capture of a commit is named by it and never counts as behind (`atlas.json` has git's own short sha, often 7 characters, so `ofCommit` compares both ways), and what a capture was compared with is suggested first in *Compared with*.

## What an agent offers

A session's agent can point at a place in the atlas (`show_in_atlas`, docs/mcp.md § Showing something in the atlas). `openShow` puts the capture, the comparison and the hash in place first and opens the tab after, so the viewer loads once and at the right place.

## The header and the empty pane

The dashboard's tabs, the viewer's switch and the capture button are static hosts in the stage header (`#dashTabs`, `#atlasViews`, `#atlasCap`), so the viewer has the whole pane. The main dashboard's `#fleetTabs` stand in the same place. CSS shows them on the dash stage and the Atlas tab alone (`#stageHead[data-tab]`, written by `showTab`). The project's name is cut at a width that depends on the header's and never on the tab, and a bold ghost holds each tab's width, so no tab moves under the pointer. The chips go by the header's width alone (`@container head`), and on this tab they are left out. Only when the two controls are folded as far as they go does a tab move into the tabs' menu for them (`ATLAS_ROOM` in ./headtabs, docs/dashboard.md). The switch and the capture button fold by what fits, since a branch, an age and the Maintenance tab need as much room as they need: `fitHead` measures and writes `#stageHead[data-fold]`, in the order Session's word, the names of the views not in front, the age, the branch. It also puts the switch in the middle of the pane, or as near to it as its neighbours allow, and counts the longest name while names are folded, so going to another view moves nothing else. Nothing wraps, and a capture that needs somebody keeps its colour. The buttons say all of it in their `aria-label`, whatever is folded.

The open tab is joined to the page below it; the views are a boxed switch, so the two levels do not look alike. The mark under the view in front is one element, moved by `slideMark` (./dom): place and width are set at once, a transform plays. A click on a view moves the thumb before the viewer answers and then puts the focus into the frame, so its keys work; from the keyboard the focus stays. Arrow keys move the focus and open nothing, because opening a tab can read files.

The capture button says what is on screen, how old it is (`35m`, `12 commits behind`, `capturing 1:12`, `capture failed`), and its popover (`captureMenu`, drawn by ./menu with `wide`) holds everything else. The clock and the comparison's progress are written beside the painted markup: a repaint every second would restart the spinner and drop the focus.

The drawing beside the empty pane's words is inline SVG in Episko's own colours. Its journey traces itself the first time a project shows it, then stands; with reduced motion or effects off it is simply there.

## The server

`atlas_open` starts one `tiny_http` listener on `127.0.0.1` the first time it is called. Every open gets an address with a random token, `/<token>/viewer/`, `/<token>/atlas/` and `/<token>/before/`, and `atlas_close` forgets it. Under a token only these three folders are answered: GET and HEAD, a `Host` that is this address, no `..`, no backslash or colon, and a path that still lies in the folder after links are followed. The headers are those of project-atlas's own `serve.mjs`: a saved page (`page.html`) runs no script. Files are read whole and closed, because on Windows a capture cannot replace a file somebody holds open.

**The frame can call no command.** Tauri answers a page from another origin only when a capability lists it under `remote`, and none of ours does. `http://127.0.0.1:<port>` is another origin than the app's, so the viewer, and any captured page in it, is refused. `a_page_of_this_server_can_call_no_command` in `atlas.rs` tests that against our real capability file. Never add a `remote` entry that matches localhost.

The frame has `sandbox="allow-scripts allow-same-origin"`. The second one keeps its origin, which the message check needs; it is not the app's origin, so it cannot lift its own sandbox.

## The frame

`#atlasFrame` is static in `index.html`. A frame that is written again, or moved in the document, loads again and forgets where one stood, so the paint goes into its neighbour `#atlasNote` and into the stage header, and switching tabs only hides it. It loads when another capture is chosen, when the one on screen or its `diff.json` was made again (`shownKey`), or on reload, each time at the same place. Another project empties it.

It is navigated with `location.replace`. A `src` would add an entry to the web view's own history, and Back inside the frame would lead to an address that is closed by now.

**Messages** are objects with `atlas: 1`. We read them only from our own frame's window and its origin, then narrow them (`viewerMsg`).

| From the viewer | |
|---|---|
| `listening` | its script runs: we answer with `look`, and show the frame |
| `ready` | the atlas is on screen: we send `go` if Back was pressed meanwhile, or the view chosen meanwhile |
| `state` | the view in front, the views with their counts, a comparison under way: what the header's switch is drawn from |
| `hash` | where it stands |
| `ask` | `compare`: open the popover. `add`: put the pages of the app nobody captured into the atlas (`{ screen, pages }`) |
| `press` | the pointer went down in it |
| `key` | a chord, function key or Escape it had no use for; `BrowserBack` and `BrowserForward` for the mouse's side buttons and Alt+Left/Right |

| To the viewer | |
|---|---|
| `look` | the theme and Episko's colours and fonts by the viewer's names (`LOOK_COLORS`), the project's accent as `route`; again when one of them changes and the tab is up. A page that loads behind another tab gets it on the next look: over another project's session the accent is that one's |
| `set` | a view to go to |
| `go` | a hash to show |
| `do` | `find`: `/` was pressed on the tab, outside the frame |

The atlas came with the repository, so nothing in a `state` is believed: only the four views Episko knows are drawn, each once, names cut to 24 characters and always as text, counts only as whole numbers. A viewer that has not said `listening` after ten seconds gets a note with *Open in browser* in its place. A viewer from before these messages never says it: the vendored copy and this code go together.

A key is sent on as a `keydown` on the frame element, so every listener on the window sees it like a real one, the capture-phase ones too. Typing never comes through: `viewerMsg` takes a plain key only when it is Escape or a function key.

A click into the frame is no click in our document. The viewer says `press`, and the window loses the focus to the frame, which is all there is when the press was on a captured page: either closes the open menus.

**Back and forward.** A view, a story, a large screen and the sheet of screens are steps (`atlasPlace`). The filter, the search, the step within a story and what is marked on the map ride along in `Place.hash` and are refreshed in place. Leafing from one large screen to the next is one step where it rests (`leafing`, `rested`), or Back would walk through every screen flipped past. `goAtlas` sets the hash before the viewer answers, or the pass that records the place would see the old one and write a new step.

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

Windows was tried in WebView2 159 with a scratch window: the page at `http://tauri.localhost` may frame the server, messages pass both ways, and a command called from inside is refused. Release builds load from `http://episko.localhost` since (docs/architecture.md § The page's address), which has not been tried with the frame. On macOS the app's page is `tauri://localhost`, and the frame is plain http. `NSAllowsLocalNetworking` in `Info.plist` allows that for local addresses only. Whether WKWebView needs it for a loopback address has not been tried on a Mac yet; `RELEASE.md` asks for it.
