# Changelog

Every release, newest first. This file is the **only** place release notes are written:
the app ships it and shows it in *What's new*, `release.yml` lifts the matching section
into the GitHub release, and CI refuses a `dev → main` pull request whose `Unreleased`
section is empty.

`pnpm changelog` drafts `Unreleased` from the commits since the last tag. It writes a
draft and stops. Nothing here is generated at release time, so what ships is what
somebody read.

Markers: `+` new · `~` changed · `!` fixed

## Unreleased

## 0.44.0 — 2026-12-31
A project's dashboard shows its app as an atlas: every screen on one map, the user stories, and what
each commit changed on them. Projects on Forgejo and Gitea work as GitHub's do, one proxy carries
Episko's connections, and a first start sets everything up with you. The Fleet agent can take green
work further by itself when you let it, and you choose which buttons stand in each bar.

+ *Settings › Tasks › Runs at once* limits how many tests, builds and checks agents run through
  Episko at the same time, across every session and project. The rest wait and start by themselves,
  and so does what runs after a turn. No limit until you pick one; a run you start never waits.
+ *Settings › Fleet agent* decides how far the Fleet agent goes on its own. It can start work without
  asking, run its sessions in auto mode, and hear from them by itself when they finish, fail or wait
  for you, read their answer and write back. A limit on rounds makes it wait for you again. All of it
  is off until you switch it on, and each project can answer for itself.
+ Finished work can go further on its own: *When a session's work is green* lets the Fleet agent
  commit it, open a pull request, merge it or deploy it. Episko runs the project's tests itself first,
  gives a red one a second run on its own, and waits for the CI before a merge. The session can put
  itself away afterwards. In a project's settings you write down what a release means there and pick
  the branch and the deploy task. Off until you choose a level.
+ **What's new lists a release's new settings.** Each one opens its row in Settings, and a button opens them all at once with a search such as `@since:0.44.0`, which also works when typed into Settings.
+ Projects on Forgejo or Gitea, Codeberg included, get their issues, pull requests, claims and
  review stage, as GitHub projects do. Add the host and a token under *Settings › Code hosts*, or
  press *Set it up* on the project's dashboard. What a host does not offer, such as an advisory
  feed or replying to a review thread, is hidden.
+ A pull request in the project's list shows how its checks stand, and its tooltip names what
  failed. That is whatever your runners report to the host: GitHub Actions, Forgejo Actions,
  Woodpecker, Drone, Jenkins.
+ *Settings › Network* sends Episko's connections, and the agents, shells and tasks it starts,
  through one proxy. *Test* tries GitHub and your code hosts through it. The page lists what it
  cannot reach, such as an agent's own ssh. The address takes no login, since every pane could read
  it; a proxy that needs one works through a local relay such as cntlm or px.
+ A first start opens a setup instead of a welcome card: which agent does the work, how far it may
  go alone, whether you want Maintenance and what it may ask, how sessions are sorted and heard, a
  first project and its code host, and which parts of the tour you want. Nothing is stored before
  its last page. *Settings › Guide* opens it again whenever you like.
+ Episko knows whether Claude Code, Codex and `gh` are signed in. The setup and a project's page
  offer *Sign in*, which types the command into a terminal and leaves the Enter to you.
+ *Settings › Model › Day summaries* switches the generated sentence per day off.
+ Right-click the inspector to choose which cards it shows: the branch and working set, processes,
  your questions, the plan and context. Hiding one offers Undo, and *Settings › Inspector › Cards
  the inspector shows* and ⌘K bring it back. It replaces the *List your questions* switch.
+ Right-click the top bar, a session's header or *Projects* in the sidebar to choose which buttons
  stand there. After an update they all do, as before; a new install starts with the everyday ones.
  Whatever you hide stays in the bar's ⋯ menu and its shortcut keeps working. The same switches are
  in *Settings › Header buttons*.
+ Right-click the status bar to choose which segments it shows. A new install starts with only
  usage limits and today's spend.
+ A project's dashboard has an *Atlas* tab: every screen of its app as a map, the user stories step by
  step, and what changed between two captures, made with project-atlas. A project that has none yet
  gets an offer there: *Set up with an agent* starts a session with a brief typed and leaves sending
  it to you, *Not for this project* takes the tab away, and ⌘K *Set up an atlas* brings it back.
+ The atlas's controls are in the project's header, so the map has the whole pane. One button names the
  capture on screen and its age. It lists the captures of all worktrees with how many commits each is
  behind and compares one with another, and its camera runs the project's own `atlas` task in a pane.
  The place in the atlas survives switching tabs, and back and forward know it.
+ *Full pages* (F) on the atlas's map and sheet shows every screen in its whole height at once. Beside a
  large screen the atlas names the pages its links lead to that were not captured, and hands one or all
  of them to an agent with a brief that adds them to the config and captures again.
+ An agent can point at something in the atlas: a screen, a step of a user story, or what changed on a
  screen. Its session gets a *Show in atlas* button with a note on it, and nothing opens until you press
  it. New sessions in a project with an atlas have it when *Settings › Launching* gives agents Episko's
  tools.
+ *Atlas* beside a commit in the commit graph shows what that commit or its whole branch changed on the
  app's screens, or everything since. Episko captures both states in a pane, without touching your
  checkout, and the atlas opens on the changes. For a branch it also finds the commits behind each one
  and shows the screen before and after every one of them.
+ Pick two commits in the commit graph, the second with Shift+click, and *Atlas* shows what changed on the
  screens between them. Every capture is kept from now on, in the repository's git folder and only on this
  machine, so a comparison of commits that were captured takes seconds and starts nothing. A camera marks
  those commits.
+ *Maintenance* has its tab on every dashboard before it is set up, with an example of what it shows. It
  still reads nothing until you switch it on.
+ A header, footer or menu that changed on many screens is one entry in the atlas's changes. The screens
  that only share it no longer count as changed.
~ A session an agent started still knows who started it after a restart.
~ On Windows, tools that read a window's address, such as Claude's dictation, now show
  `http://episko.localhost` for Episko instead of `http://tauri.localhost`, which every app built
  with Tauri shares. Projects, sessions, notes and settings move over on the first start. If you
  chose *Always* for the old address, you will be asked once more.
~ A project whose issues cannot be read still shows its pull requests, and the other way round, with
  a line saying what is missing. A failed issue read used to empty the whole list, and a failed
  pull request read was not mentioned at all.
~ Claiming or releasing an issue uses the GitHub account the project is set to. It used to go out as
  whichever account `gh` had active.
~ The tour starts in its first chapter, past the steps the setup already did, and its chapters come
  in a new order: worktrees, the project page and costs first.
~ A card in the inspector folds when you click its title, and keeps its summary while folded: the
  processes' total, the plan's progress, the number of questions, files and calls. Alt-click folds
  every card.
~ The top bar has a ⋯ beside Settings with *History, all projects*, *Shelve all sessions…* (what
  Sign off was), Maintenance and the keyboard shortcuts.
~ The Maintenance chip in the top bar can keep quiet until a project needs something or a check is
  running: switch *Maintenance while all is quiet* off. The ⋯, ⌘K and the all-projects screen still
  open Maintenance.
~ The session header has a ⋯ beside *＋ Session* with the terminal, the project's history, shelving,
  and copying or revealing the folder. History, Terminal and Run can stand there with their names or
  as icons.
~ A ⋯ beside *Projects* holds the sort order, *New group…* and *Add a project folder…*, and can
  collapse or expand every group.
~ *Settings › Sidebar › Context used on a session row* can show the figure on every row, only on the
  open one and the one under the pointer, or not at all.
~ A project keeps its newest shelved session in view and folds older ones into *N earlier sessions*,
  which opens in place and stays open across restarts.
~ The link to Episko's GitHub repository moved from the status bar to *Settings › Updates › Source
  code*, and the status bar's sync segment shows only while this machine is not in step.
~ The project's tabs moved into its header, which gives the dashboard a row back. *Today* is called
  *Overview* now: it always showed more than today. The main dashboard has the same tabs in the same place.
  They read on from the project's name, and in a narrow window the ones that do not fit are in a menu.
! A brief from Maintenance that starts an agent in its own checkout no longer tells it both to
  commit nothing and to commit its work there. It commits on its branch, and pushing stays with you.
! An agent whose task could not start is told so at once, rather than that it is still running.
! Behind a proxy set by `http_proxy` or in `~/.curlrc`, a session no longer sends its status, its
  prompts and its tool calls to the proxy on their way to Episko on the same machine.
! With Claude Code signed out, day summaries stop and the project's page says why. They used to fail
  once per day in the debug console. With Codex signed in, Codex writes them.
! When a project's day summary fails, the debug console now says why, in Claude's own words (*Not
  logged in*, for one), instead of only *claude exited exit status: 1*.
! Closing a session no longer logs a warning about its last status message.
! The plan card showed only its first five steps, so a long plan hid the step in progress. It now
  shows the done steps as one line, the live step and the three after it, and a button for the rest.

## 0.43.0 — 2026-12-21
Ask Episko a question about the app in ⌘K and it answers from its own guide, with the setting or
view one click away. Episko's agent features run on Claude Code, Codex or any API you add, a local
model included. A session no longer needs a project, the Fleet agent moved into the header, and
images open in a viewer inside the app.

+ *Settings › Sidebar › What a session row shows beside its name* turns each tag on a session row on
  or off: context used, processes, CPU, the checkout mark, another checkout, background agents,
  panes started together and agent-started sessions. Each tag has a chip for every kind of row it
  can show on (agents, tasks, shells), so CPU can stay on a task and leave an agent's row. Each tag
  shown takes room from the name, and a hidden one is still in the row's hover card.
+ Hovering a session row shows a card instead of one line: the full title, its status and for how
  long, then project and branch, folder, agent, model and effort, context, cost, what it is doing
  right now, todos, background agents, uncommitted changes, processes and who started it. An
  approval or a failed turn sits on top. A task's card has its command, where it came from and how
  long it ran.
+ The home screen lists every process Episko's panes run, across all projects, in a *Processes*
  section at the top of the right column. Each project is one row with its CPU and memory; open it
  to see each session and the processes it started, each with a ✕. A tree a closed pane left running
  stays visible under its project. A process using a whole core shows in red.
+ Settings › Launching › *Watch what sessions run* turns process watching down: *Without CPU* stops
  reading the CPU and drops the figures from the sidebar, the inspector and the home screen; *Off*
  stops reading processes at all, which also turns off finding servers nobody announced and warning
  about what a closed session left running.
+ Images open in a viewer inside Episko, the way markdown files do. It opens from a picture's path
  in a pane, the Context card, ⌘P, a link in a document or a screenshot in a README. The wheel or a
  pinch zooms at the pointer, you drag to move, double-click switches between actual size and fit,
  and you can turn and mirror the picture. ← and → step through the other images in its folder, or
  through the document's pictures. The footer shows the pixel size, the file size and the pixel
  under the pointer. Settings › Reader can turn it off, and picks what shows behind a transparent
  image.
+ The image viewer has a row of thumbnails along the bottom for the folder or the document. Click
  one to jump to it; T or the button in the footer folds the row away, and Episko remembers that.
+ An animated GIF, APNG or WebP can be paused, stepped frame by frame, scrubbed and slowed down or
  sped up in the image viewer. Space plays and pauses, `,` and `.` step a frame, `[` and `]` change
  the speed.
+ The image viewer opens TIFF, TGA, QOI and PPM/PGM/PBM files too, and on macOS HEIC and JPEG XL.
  Where a picture can't be shown, it offers to open it in its default app.
+ The markdown reader has a *Copy markdown* button that puts the whole document on the clipboard as
  written, ready to paste into a prompt or an issue.
+ *Describe tasks…*, the deploy and maintenance proposals and the sweep's checks run on Episko's
  model, an API included. An API reads the project through Episko's own tools: list a folder, read a
  file, find files, search them. The tools see only the project's folder, never a file a link leads
  out of it, never `.git`, `.env` or key files, and stop after 512 KiB read. A small local model
  works too: Episko has Ollama or LM Studio load the model, asks how much it reads at once and never
  sends more than half of that. The model picks files from the project's file list, Episko reads
  them, and only short notes carry over from one request to the next. A model that reads 128,000
  tokens or more at once looks around by itself instead. *Settings › Model* has a *Context window*
  field for an API whose server does not say, and *Test* shows what it found and how to raise a
  window that is too small. With no model at all, the button says so.
+ Codex sessions get Episko's tools, and the Fleet agent and the sessions agents start can run on
  Codex. With *Let agents run tasks through Episko* on, a Codex pane can run tasks and start
  sessions like a Claude one; its token reaches Codex in an environment variable, never on the
  command line. The Fleet agent starts on Episko's model when that is Claude Code or Codex, else on
  whichever of them is installed; with neither, the empty ⌘K says so and opens *Settings › Model*.
  `start_session` takes `agent` (`claude` or `codex`), else the project's own agent, and a Codex
  session starts on its brief as its first turn, nothing typed. If the installed Codex is too old
  for any of this, Episko says so and names its version.
+ Codex can be Episko's model. *Settings › Model* offers it while Codex is installed, with a model
  for quick jobs and one for the rest (blank uses Codex's own default), and Auto takes it when
  Claude Code is missing. Each question runs through Codex's App Server in a thread Codex does not
  keep, read-only, never asking, and with no shell, web search or MCP server of yours. The Fleet
  agent's `ask_session` can now ask a Codex session too: a fork of its thread answers and is
  archived afterwards. A Codex missing something this needs says *Codex <version> is too old for
  this; update it* instead of failing quietly.
+ *Settings › Model* picks what answers when Episko asks a model something of its own, such as the
  Trail's sentence about a day: Claude Code, or an API you add there, OpenAI-compatible (OpenAI,
  OpenRouter, Ollama, LM Studio) or Anthropic, with a model for quick jobs and one for the rest. A
  key is kept in this machine's keychain and never shown again; *Test* asks the API for one word.
  Auto uses Claude Code when it is installed. Asking a running session still uses that session's own
  agent.
+ *Ask Episko* in ⌘K answers questions about Episko itself. Start with `?`, or press Tab on any
  search: Episko looks through its guide, its design notes, the settings and the commands, asks the
  model chosen under *Settings › Model*, and answers in a few sentences with its sources and up to
  three next steps: open a setting or view, light up a control on screen, or run a command that only
  opens something. Enter opens the best match, or asks Episko when the search finds nothing. While
  you wait you see which sources are being read, then the answer as it is written; Esc stops it. It
  also knows what is on screen and which sessions are open, running outside Episko or shelved, so
  "what is running?" has an answer; their titles go to the model with the question. With no model it
  lists what it found.
+ Ask Episko and the Fleet agent can propose a setting change, and nothing changes until you say so.
  Ask "turn off sounds" and the answer shows a card, *Sounds: On → Off*, with *Apply*; the Fleet
  agent asks you in a dialog first. Either way a toast offers *Undo*. What tools agents get, what
  they may start, permission modes, sync, accounts and API keys are never changed this way.
+ Episko can start sessions without a project, for work that belongs to no repository, like clearing
  up a disk. Type anything in ⌘K and pick *New session without project* under the matches and the
  ask row: it starts a session in your home folder with your text as its first prompt. Where the
  text cannot go in at launch, it is typed into the prompt for you to send once Claude's
  folder-trust question is answered. Such a session always asks before it runs a command, whatever
  your permission settings or Codex's `config.toml` say. It runs on Episko's model when that is
  Claude Code, stays on this machine, and sits in a *No project* group after your projects while it
  is open or shelved; *Settings › Sidebar › Sessions without a project* moves that group to the top
  or hides it. *New session in <project>* does the same in the project on screen. Enter never starts
  one by itself: it opens the best match, or asks Episko when there is none.
+ The Fleet agent knows what *Maintenance* found. Ask it which projects have unreleased commits,
  what got worse this week or whether an advisory affects you, and it answers from what Episko last
  read, naming the projects and areas nobody has checked. Ask it to fix things and it proposes
  agents in a sheet, one row per finding with its reason and where the agent would work. Untick what
  should wait; the rest start as *Brief N agents* does, each with its brief typed and not sent. It
  can also propose a check, and the question says what runs and what leaves your machine. A
  project's own agent can read its project's state and no other's. The empty search field offers
  *Fix what Maintenance found* while something needs you.
~ A session row no longer shows CPU by default, and an agent's row no longer shows its processes
  either, so the name has the room. The chips under *What a session row shows beside its name* bring
  them back.
~ CPU figures count per core, as Activity Monitor and `top` do, so one busy core reads 100%.
  Settings › Launching › *Count CPU per core* switches back to a share of the machine.
~ ⌘K opens on a page instead of one long list: the Fleet agent on top, your sessions on the left,
  projects to start one in and the commands you use most on the right. The arrow keys move between
  them, and each part leads to all of its own. Typing searches as before.
~ ⌘K shows the sessions running outside Episko and the shelved ones too, and finds them by name.
~ The search field in the header now opens the Fleet agent. A dot on its icon says the agent is
  working, has finished something since you last looked, or is waiting for you. Opened empty, the
  palette shows at the top a waiting cleanup, the agent's last answer and the questions it typed
  into its prompt for you to send. The Fleet agent no longer has a sidebar row; opening it after a
  restart picks its last conversation back up. *Later* on a proposed cleanup puts it aside undecided
  and checks it again when you come back; *Keep all* declines it. *New conversation* starts the
  agent over and shelves the old conversation, and *+ Session* does the same while you look at it.
  There is one Fleet agent at a time.
! A question an agent raises (start a session, change a setting) no longer takes the Enter you were
  typing in a terminal as its yes. It ignores the keyboard for a moment, and Enter confirms only
  once you moved to the button. A started session's brief is shown whole, with the permission mode
  it will run in.
! An agent that starts a session always hears what became of it. A slow worktree used to outlast its
  call, and it was told nothing.
! A brief from Maintenance waits until the new session is at its prompt. It was typed after 15
  seconds whatever was on screen, and at once for Codex, so a startup dialog could take it.
! When a session in a new worktree does not start, the message says where the worktree was left, and
  trying again works without closing the failed pane first.
! Reloading Episko's window answers the agents that were waiting on it. Their calls used to hang
  until they timed out.
! Project icons in the sidebar sit centred over the line their sessions hang from.
! The search field in the header sits in the middle of the window, whatever badges stand beside it,
  and a narrow window shortens the field instead of pushing the close button out of view.
! Background shells show their address and output again at once. Claude Code moved their logs to a
  folder with a new kind of name, and Episko found them only after up to a minute, one session at a
  time.
! An Antigravity CLI pane waiting for your approval says so, with the badge and the sound; it used
  to look busy.
! *Move session here* on an Antigravity CLI pane ended it and opened Claude instead. It now offers
  only *Just show it here*.
! An `agy` that hangs can no longer keep Episko from starting or restoring sessions.
! A failed tool call no longer paints a working Antigravity CLI pane red, and a shelved one says it
  has no preview instead of showing an error.
! Antigravity CLI: turns that stayed open, tokens counted twice after a resume, limits shown on
  another account's pane, and a plugin switch stuck on *Checking…*.
! On Windows, a file path at the end of a sentence opens again. The full stop no longer becomes part
  of the link, which had sent `GESAMT.md.` to the system opener instead of the reader.
! A pull request link in the Questions sheet, a shelved session or the markdown reader now opens on
  the review stage, as one in a pane already did. They all went straight to the browser.
! The outline jumps to a short question again. Claude's fullscreen view marks a sent question with
  `❯`, and a question under twelve characters was never found behind it, so the jump paged to the
  end.
! Starting an agent on an issue assigned to you no longer warns as if someone else were already on
  it. Every account `gh` has logged in on this machine counts as you, so a work and a personal login
  are one person.

## 0.42.0 — 2026-12-13
Maintenance shows what is going stale while nobody looks: CI, advisories, dependencies, releases,
deployments and production across every project, and it reads nothing until you switch it on.
Closing a session ends what it started and shows you first what goes. An agent can start sessions
of its own, a fleet agent proposes a cleanup across every project, and the sessions running when
Episko updates come back after the restart.

+ *Check prod* only asks what a project's `[deploy]` table names, so the Servers tab now lists every
  project that has none. *Find where these run* has Claude read each one's deploy scripts, compose
  files and CI, two at a time and read-only, and you apply each answer yourself. *Check prod* also
  picks up a `[deploy]` written since the last scan, and names any project that was never read.
+ *Check prod* now also keeps the preview image each address's page names (`og:image`). The Servers
  tab draws one card per project with that image, or with the project's own icon on its colour when
  the page names none. Clicking the picture opens the site.
+ Maintenance starts switched off and reads nothing until you say so. A *Set up Maintenance* chip in
  the top bar opens one sheet: every project or only the ones you tick, and what it may ask, grouped by
  where each question goes (this machine, your GitHub or GitLab account, public services, audit tools,
  your servers). Its × hides the offer for good. *Settings › Maintenance* has the same switch and
  sheet, and a project's own settings can switch it on or off for that project alone. Switched off,
  the board, the dashboard's Maintenance tab and the top bar chip are gone.
+ A *Maintenance* view beside *Activity* on the all-projects screen, and *Today | Maintenance* tabs
  on a project's dashboard, show what is rotting while nobody looks: CI and flaky jobs, security
  advisories, dependencies and packages behind their newest major, releases and deployments, git,
  production, and open work, read from whatever CI, update bot or forge the project uses. A check
  Episko cannot read says why instead of looking healthy, and every fix prefills a brief for an
  agent that you send yourself.
+ Production is checked only when you click: the deploy addresses, a server over SSH once you allow
  it on this machine, when a domain's registration runs out, and new errors in Sentry with a token
  saved in *Settings › Maintenance*. *Fix* on a new error hands the agent its stack trace.
+ *Settings › Maintenance* holds what this machine may ask: the sources it reads (switch one off and
  it is never asked from here), whether every check may ask a public service such as OSV.dev or
  endoflife.date, the servers *Check prod* may reach over SSH, where an allowed one can be taken
  back, and the error tracker's tokens. None of it syncs. The ⚙ in the Maintenance view's heading
  opens it.
+ Tick lines on Maintenance cards and *Brief N agents* starts one agent per line, tiled, each on a
  fix branch of its own, or in the project folder for a line that changes nothing.
+ *Since last week* on the all-projects screen says what changed since the checks a week ago.
+ A Maintenance chip in the top bar shows the project you are looking at as seven dots, red or amber
  where something needs you, or, on the all-projects screen, how many projects do. Click it for the
  project's facets, what to do there and the worst projects elsewhere, each one click from its board.
  The (i) in its heading explains each shape the chip takes and when.
+ A Maintenance check shows its progress: a bar with how many projects are done, what is being read
  right now, and a spinner on each card's facet while it is read. *Since last week* holds still until
  the check finishes instead of counting up project by project. Going from the all-projects view to a
  project's Maintenance tab and back reads a project again only once its last check is ten minutes
  old; the ⟳ beside *checked* always reads again.
+ Maintenance's *Coverage* sorts what it could not read by what closes the gap: a click, a login or
  token, a switch on GitHub, a retry. Each group says what it means, each row says why under its
  name, and each project is a chip with its icon that does the row's fix for it: click it to check
  that project, open its settings page or pick the GitHub account it reads as. *Check all* asks a
  public service for every project at once, and a fix that is a command opens in a terminal with it
  typed in, for you to press Enter. After a check, the row stays where it was and each project's chip
  says what came back, such as *node 18 EOL* or *nothing found*; click it for the board that shows it.
  A board that appears above while you read no longer pushes the page down.
+ A project's Maintenance *Overview* is laid out like its tabs: *To do* and *Runs on* side by side
  with *Coverage* across both, each card with its icon and its red and amber counted on its head.
  *Coverage* there groups what could not be read the way a tab's does, with the same fixes, and
  names every source that read cleanly on one line instead of a row each.
+ Maintenance's *Advisories and findings* are grouped by severity. Critical and high open on their
  first five rows, medium and low start folded, and each group's head names the projects it hits.
  Each row has its own *Patch* for that advisory alone, and *Patch all* briefs one agent per project
  on every advisory there.
+ Every Maintenance card has an (i) that says what it shows, what it reads, how to read its colours
  and what you can do there. A card with something red or amber in it counts those in its head and
  wears the colour down its edge, an empty one says *none open* in one line, and each tab says what
  it answers under its bar.
+ Back and forward, the mouse's side buttons included, step through those tabs as a browser's do:
  *Activity* and *Maintenance*, a Maintenance tab and the project it is narrowed to, and a
  dashboard's *Today* and *Maintenance*.
+ Antigravity CLI panes show their phase, context and Gemini limits; an opt-in plugin
  (*Settings › Launching*) adds tool calls, files and questions.
+ The New session dialog's agent chip picks the agent for that one session; the project keeps its own.
+ *Kill N orphaned* in the servers popover kills every orphaned port and left-behind tree in one go.
+ The Questions sheet has a search box. Typing narrows the list and the thread to the questions
  whose text or answer mentions every word, marks each hit, and opens a pasted block or summary
  that holds one. A row whose title does not show the word gets a line from the answer that
  does. ↵ steps through the matches, Esc clears the search, ⌘F (Ctrl+F) gets back to it, and
  *Copy matches* copies just what is listed.
+ Project groups nest. A group can sit inside another, up to four levels deep: drag one group
  onto another's header, or use *New group inside…* and *Move group to…* in a group's right-click
  menu. The folder button at the top of the rail makes an empty group to drag projects onto.
  Deleting a group moves what it held up one level, and a group the rail had folded opens when
  you rest a dragged row on it for a moment.
+ In the manual sort a group stays where you drag it, even an empty one, instead of following
  its first project. The activity and attention sorts still move a group with its projects, so
  one whose project needs you still rises.
+ *Settings › Launching › When a session closes* can end everything a session started instead,
  editor and browser included.
+ Before closing, shelving or stopping a session ends more than the session itself, Episko lists
  what goes and what stays, from the servers popover's ✕ too. A rerun asks nothing.
  *Don't show this again* turns the list off, and *Settings › Launching* brings it back.
+ Quitting Episko ends the dev servers and watchers your sessions started; *Settings › Launching*
  keeps them running instead. Only with *Everything* does Windows end them after a crash too.
+ A session's row shows what it runs beyond itself and the CPU it takes (`2 · 14%`), and the
  inspector lists each process with its runtime, CPU and memory, and a ✕ to kill it.
+ An agent can start sessions of its own: with Episko's tools on, a Claude session hands a brief to a
  new session in its own worktree and branch, waits for its answer and reads what it changed. Each one
  is a session like any other, with its pane, row and history, so you can watch it and talk to it.
  *Settings › Launching* sets how deep they may nest and whether each start asks you first.
+ A fleet agent that sees every project. Open it from the all-projects dashboard and ask what is
  still open: it reads each checkout's uncommitted work, unpushed commits and merged branches,
  asks sessions that are open or shelved from a throwaway copy of their conversation (nothing is
  typed into them, nothing new appears), starts reviews or commits as sessions of their own, and
  puts what it would close in front of you, each with its reason. Nothing closes until you confirm.
~ Pull request checks and update-bot checks read GitHub's states through one vocabulary. In the
  review pane a check GitHub marked *stale* now counts as failed (it showed as neutral); on the
  Dependencies card a required status that has not reported yet counts as running (it counted as
  failed).
~ A check state Episko does not recognise, or a finished check with no conclusion, reads as still
  running in both places, never as neutral or failed.
~ The Dependencies card files pull requests from the bot logins `[maintenance] bots` names in
  `.episko/episko.toml` (a self-hosted Renovate) as update-bot PRs, not as open work, and the
  brief it sends an agent speaks of security advisories rather than naming Dependabot.
~ Every tooltip in the app is drawn in Episko's own style, next to the control it explains, instead
  of the system's plain box. Moving along a row of buttons shows the next one at once, and a click
  puts it away until you move on.
~ While an agent reads a project to propose settings (*Propose with an agent*, *Re-check…*,
  *Describe tasks…*), the button that started it shows what it is doing: the files it has read and
  the searches it has run, with a *Stop* that ends the read and writes nothing.
~ A running task's card names everything its dev stack brought up: the other panes with their
  addresses, the Compose containers with their health and ports, and any page the stack declares.
  A server that never prints its address, such as uvicorn under its own logging, now shows the port
  it listens on.
~ A draft pull request says so. In *What's next*, *Open work* and the reader's list its chip has
  GitHub's dashed outline and its line starts with *draft*. The thread reader marks it *draft*
  where it used to say *open*. *What's next* lists drafts below the open issues, since nobody is
  asked to review one yet; a draft you are working on yourself stays at the top.
~ Updating Episko no longer leaves your sessions on the shelf. The agent sessions that were running
  come back by themselves after the restart, each with its conversation, and the one you were
  looking at is on stage again. Sessions you had shelved stay shelved. A turn the update cut off
  waits for you at the prompt rather than carrying on, and the update's confirmation says how many
  that is. Terminals and tasks still close.
~ Dependencies: Tauri 2.13 with `tauri-plugin-dialog` 2.9, `marked` 18.2.1, and the provider logos
  from `@lobehub/icons-static-svg` 1.104.
! A Claude turn you interrupt with Ctrl+C or Esc goes back to idle. Claude sends no hook for an
  interrupt, so the row used to keep pulsing amber until your next prompt.
! A Dependabot alert whose fix is already in the project's lockfile no longer reads as open work.
  GitHub closes an alert only when it scans the lockfile again, and never while the repository's
  dependency graph is off; the Dependencies overlay and the Maintenance board now check the
  lockfile themselves, set such an alert aside, and say which version is already installed.
! The usage heatmap and bar chart show one tooltip again, not two.
! A proposal's review dialog lists each value on a line of its own with its reason in small print
  underneath, in a wider dialog. A reason under a list of addresses used to collapse the whole list
  into one paragraph of literal dashes.
! A session whose agent had `cd`'d into another worktree no longer vanishes from *Pick back up* on the
  next start. Episko followed it there, but its conversation stayed filed where it began, so the
  restore found nothing and dropped the row. A row still pointing at the wrong folder is repaired.
! A session that had already finished no longer turns red when Claude Code reports a failed request
  of its own between turns, and the revive watchdog no longer types continues into it.
! A used-up spend or usage limit is no longer retried. Claude Code files it as a rate limit, so the
  watchdog kept sending continues that were refused until the limit reset hours later. The
  inspector now says the quota is used up, and that `/model` can switch to a model with room left.
! Windows services (svchost, TeamViewer, …) no longer show up as a closed pane's orphaned servers.
! A sidebar row keeps its title when the session writes into another checkout. A long branch name
  in its marker took the whole row and left the title a sliver at its left edge; the marker now
  shortens instead, and hovering the title still names the branch in full. The branch chip that
  opens on hover no longer crowds the title out either.
! A project can be dragged above the first group in the sidebar, or below the last. The top and
  bottom edges of a group's header now drop beside it rather than into it, and Esc cancels a drag.
! Closing or shelving a session ends the servers, watchers and builds it started, including a
  watcher whose script had already exited, which used to keep running on Windows. An editor, a
  browser or a shared build daemon it opened keeps running. An app that runs from the session's
  own project folder does not: a Tauri or Electron dev app ends with its task, so rerunning the
  task no longer hits a locked exe or a busy port.
! Removing a worktree also ends an editor or app that runs from the worktree or sits in it,
  which used to keep the folder from being deleted.
! When an update fails to install after your sessions were already ended for it, Episko now
  says so and brings its window back.
! A task's Stop and Re-run buttons in the inspector no longer miss a click that lands while
  the panel repaints.
! A row whose agents had all reported back goes ✓ when the turn ends, with the chime. It used to
  show ◐ for another 90 seconds and then turn ✓ silently, so the finished turn was easy to miss.

## 0.41.0 — 2026-11-18
Sessions now run below your other apps, so a fleet running its tests at once no longer freezes the
machine. A pull request under review gets its own row in the sidebar, issues and pull requests read
as GitHub draws them, and the sidebar holds still while the pointer is on it. OMP and OpenCode panes
now report their phase, tools, files and cost, as Claude Code and Codex panes do.

+ A pull request you open for review gets its own row in the sidebar, under the checkout of its
  branch, or under the project when that branch is not checked out here. A session and its review
  are one click apart, and coming back keeps the tab, the scroll position and what you were writing.
  The row counts the comments you have not sent yet. ✕ or Esc on the review closes it, row and all.
+ OMP and OpenCode panes show their phase, tool calls, files, plan, context, tokens and cost,
  as Claude Code and Codex panes do. Each reports through a small extension Episko loads into
  it for that launch only, so nothing changes in the agent's own setup. Both are marked
  *community*: approvals stay in the agent's terminal, and Episko never retries a turn for them.
  The chip's tooltip names the agent version the extension was tested with.
+ Sessions run below your other apps, so a handful of agents running their tests at once no longer
  freezes the machine. They still get every core nothing else is using. *Settings › Launching*
  turns it off; on Windows that reaches sessions already running, on macOS the next one started.
~ Issues and pull requests read as they do on GitHub, in the thread reader and on the review stage:
  tables, nested lists, folded `<details>` sections and the rest of GitHub's markdown. A pull
  request's test report used to show as rows of pipes, and the hidden notes a template leaves in a
  description no longer show at all.
~ Removing a project from the sidebar offers *Undo* for a few seconds, which puts it back where it was. The ✕ on a project's header removes it in one click, so it could go without you noticing.
~ In *Open work*, a pull request's row names its branch and the one it merges into (`head → base`),
  so you can see where it lands without opening it. A fork's branch reads `owner:branch`, as on GitHub.
! On the review stage, a link in a pull request's description, a review comment or the conversation
  tab opens in the browser. It used to do nothing.
! An agent started from a pane now sees the pane's folder in `PWD`, not the folder Episko was
  started from. OpenCode picks its project from `PWD`, so it could open in the wrong folder.
! The sidebar holds still while the pointer is on it. Closing one of a checkout's two sessions
  used to drop that checkout below its neighbour, right under the mouse. Now every project,
  checkout and session keeps its place until the pointer leaves, and the sidebar re-sorts then.
! Windows: Esc works again in a Claude pane after you have typed an umlaut or any other non-ASCII
  character into it. Until now a dialog such as `/tasks` or `/status` stayed open on Esc for the rest
  of that session while the arrow keys still worked.
! A session whose workflow or subagents work in another worktree now moves to that worktree in the
  sidebar on its own, as it already did when the agent itself wrote there. Until now it stayed under
  the checkout it was started in, with a card asking, until the fan-out ended. If the agents write
  to two checkouts at once, the card still asks.
! Killing a process from the running-servers list keeps the list open, with its tree still unfolded, so the next one is one click away.
! The running-servers list no longer shows empty cells that light up like a button with its icon missing; *Left behind* and *Running in your panes* drop the columns they never use.
! With *Shelved sessions under their checkout* on, a project you have not pinned lists its shelved sessions under their branch headers right away. Before, they only moved there once a session in that project was open.
! In the inspector, the card for a session working in another checkout keeps its buttons and heading
  inside the card. A long branch name used to push the second button's label out below it.

## 0.40.0 — 2026-11-11
The Questions sheet reads cleaner: pasted text folds into a box, and a compaction is a band between
the questions instead of one of them. The branch picker opens at once, a review's file tree ticks
whole folders as viewed, and on Windows Episko works against the lag that builds up over a long day.
*Settings › Updates* can also put Episko on a preview of what comes next.

+ A review's file list has a tick on every file and folder. A folder's tick marks everything under it
  as viewed in one click, and shows a dash while only part of it is.
+ *Settings › Updates* can put Episko on the preview channel: a build of a feature that has not
  shipped yet, replaced each time it changes. Settings you change in a preview stay with it, and
  switching back to the releases asks once whether to bring along the ones that differ. Your
  sessions, spend, notes and accounts are the same on both.
~ Text you pasted into a question (and any other `<tag>` block in it) shows as a folded box in
  the Questions sheet and on a shelved session's stage: what it is, its first line and how many
  lines it holds, one click to open. The outline and History name it in one line instead.
~ Windows: after a minute in the background, Episko hides and shows its page once, at most every
  15 minutes. That clears the frame bookkeeping in Chromium that makes hover and navigation lag after
  a long day. A window left visible on another monitor blinks. *Settings › Diagnostics › Reset the
  compositor* does the same on demand. Nothing reloads.
! A shell opened beside a session stays under that session in the sidebar when the session moves to
  another checkout, with a chip naming the checkout the shell still runs in. It used to drop under
  the old checkout while the two stayed side by side on stage.
! Small icon buttons draw their icon in the middle again: the close buttons on Settings and the
  dialogs, the quick open in the status bar's popovers, and about a dozen more sat up to 3px to the right.
! A stray dev server running under `uv run`, `just` or `make` in a known checkout now shows under *Left behind*.
! macOS: a pane's process rows no longer carry environment variables (a session token among them), and `npm exec` and `npm run` fold as wrappers.
! A long `npm ci` or `pnpm install` stays listed as what a pane is running.
! The branch picker opens the moment you click it, with the branches it knew last and a small
  spinner while it reads them again. It used to wait for GitHub first, which could take seconds, and
  could then appear in the window's top-left corner.
! When Claude compacted a conversation, a shelved session listed the summary it carried on from as
  one of your questions: a wall of text with the instructions meant for the model still in it. It is
  now a band between the questions saying where the context was compacted, with the summary folded
  under it and readable as formatted sections. The answer Claude gave after a compaction is filed
  under the question it was working on.

## 0.39.0 — 2026-11-03
Several Claude subscriptions can share the work: a new session starts on the first one that isn't
full, and one that hits its limit offers to move to the next. Every icon now comes from one set, a
shelved session shows what it left behind and the questions it answered, and a review opens even a
very large pull request in full.
+ A shelved session's panel says what it left behind: Claude's own recap of where things stood,
  when it started, what it cost, its model and how full its context was, the pull requests it
  opened with whether they are open or merged, the files it wrote, and anything left uncommitted
  in its folder.
+ A large pull request opens as a list of folded files, and each file's diff is drawn when you open
  it and put away when you fold it, so a review of tens of thousands of lines stays quick. Smaller
  pull requests open as before.
+ *Settings › Accounts* lists Claude subscriptions in order. A new session starts on the first one
  that isn't full and keeps it, so a second subscription needs no `/login`. *Sign in* runs
  `claude setup-token` and keeps the token in your keychain.
+ A session that hits its limit offers to resume on the next account.
~ Every icon is now drawn from one set (Lucide) instead of Unicode symbols, which came from
  whichever fallback font had them and so differed in size, weight and baseline. Icons are never
  smaller than 13px, however small the text beside them.
~ Keyboard shortcuts draw ⌘, ⌥, ⇧ and ⏎ as icons in their key caps; off macOS, Shift is
  spelled out.
~ Links that open the full view of a card (*History*, *Commit graph*, *Review*, …) are drawn as
  small buttons with a ↗ after the label.
~ ✕ on a session that has finished its turn can close without asking: the question has a
  *Don't ask again* tick, and *Settings › Launching › Ask before closing a finished session*
  brings it back. A session still working always asks. The question also stops calling a
  finished session "still running".
~ An account without a 5-hour limit (verified Ultra plans, since 2026-10-30) shows only its weekly
  one: the status bar, the limits popover, *Usage & spend* and the all-projects dashboard drop the
  5-hour meter instead of leaving it at –. It comes back if the account reports a 5-hour window again.
~ Plans go by their new names: Max 5x shows as *Max*, Max 20x as *Ultra*.
~ A shelved session now opens on its questions, each with the agent's answer under it, from the
  whole conversation rather than its last stretch. *Transcript* in the bar shows the end of the
  conversation as before.
~ Running a task again replaces its last finished run instead of adding a row, so an agent
  retrying a failing suite keeps one row per task rather than one per attempt. A run still going,
  a run group's steps and the pane you are reading are left alone.
! Icon buttons in the sidebar and the top bar sit centred, and a shelved session's branch chip
  is a small square again instead of a wide box with its icon to the left.
! **A review shows all of a big pull request, and says so at the top when it cannot.** It read
  only the first 800 KB of the diff and the newest 100 commits, so a large pull request showed a
  fraction of its files with short counts and the wrong commit total, and the only warning sat
  below the last file. Every file is now listed with its counts, the ones too large to load at
  once are marked, the bar says how many, and the header gives GitHub's commit count. *Since your
  review* no longer calls the branch rewritten when your review is older than the newest 100.
! Showing more lines around a change in a review no longer clears that file's *Viewed* tick.

## 0.38.0 — 2026-10-29
The servers menu shows what each pane runs and what it left behind, an agent can be asked to tidy
up your branches, a live agent asks before ✕ closes it, and your questions open into a sheet with
their answers.
+ A shelved session's row shows which branch it was on: a ⌂ or ⑃ in that checkout's colour,
  with the branch name on hover.
+ *Settings › Sidebar › Shelved sessions under their checkout* lists shelved sessions under
  their branch's header instead of below the project.
+ *Your questions* opens into a sheet (⤢ in its header): every question in the session with the
  agent's closing answer under it, so what a session was about survives Claude compacting its
  scrollback. A resumed session gets its answers back from the transcript. *Copy all* copies the
  whole thing as markdown.
+ The servers menu lists processes left running under *Left behind*: anything still going after
  its pane closed, or after the script that started it died, with the memory it holds and a ✕ that
  stops it and everything it started.
+ The servers menu shows what each pane is running now, as a table with a ✕ per process. The MCP
  servers an agent starts with itself, and the shells and `npx` wrappers around everything, are folded.
+ Closing or shelving a pane says what stopped with it, and a process that outlives its pane is
  announced once, with *Kill* and *Show*.
+ The inspector shows a session's effort level beside its model.
+ The Branches view can ask an agent to tidy up: *✦ Ask an agent to tidy up* starts a session with
  a brief listing the dirty and detached checkouts and the unmerged branches, asking for a verdict
  per item and a plan before anything is deleted. Prefilled, never sent.
~ The Branches view's scope toggles are two buttons, *Delete N here* and *Delete N here + M on
  origin*, and the second asks before it deletes anything on the remote.
~ A detached checkout is named by its folder and commit (`pub-1.0.2 @ b1e3b1c`) instead of
  *(detached)*, and one holding commits no branch has can no longer be removed without a word.
  A dirty checkout says how many files are uncommitted, and the count opens the diff.
~ The ✕ on a running agent session asks before closing it, and points at ⇩ Shelve. Shells, tasks
  and ended sessions still close at once.
! **Claim & start puts the prompt in the new session again.** A fresh Claude session redraws its
  input box about half a second after it first appears, and anything typed into it at that moment
  was thrown away. The prefill was typed on a fixed timer that often landed right then, so the
  session sometimes opened empty. Episko now waits until the session has really started before
  typing. The same goes for dispatching a note and for handing review feedback to a new session.
! The four-second check of which ports and processes your panes hold, link hovers, diffs and icon
  reads no longer run on the thread that moves and paints the window.
! On Windows, closing a pane stops everything it started, not only its top process.
! Switching Claude accounts with `/login` no longer reads as both limit windows resetting. Each
  account keeps its own meters, and the limits popover names the account and shows the other one's.
! Merging a pull request no longer deletes its branch unless you tick *Delete the branch
  afterwards*, and keeps a protected branch or one other pull requests target, such as `dev`.
! The new-session dialog no longer shows the previous project's worktrees and branches while
  it loads, and opens faster in repos with several worktrees.
! Subagents writing in two worktrees no longer make their parent session follow its drift back
  and forth, with a toast each time. The drift is still shown on the chip.

## 0.37.0 — 2026-10-22
Pull requests show their branches and open on the conversation tab, agent reports are no longer
listed as your questions, and History stays within the project you are in.
+ The pull request reader shows which branch a PR merges from and into, and *Session on branch*
  starts a session on its head branch.
~ Starting an agent on an issue or pull request types the prompt in and waits for your Enter.
~ *Your questions* lists agent reports and messages from other sessions under their sender, folded
  together and unnumbered.
~ Back and forward moved into the title bar, beside ⌘K.
~ A pull request opens on its *Conversation* tab, as on GitHub, rather than on *Files*.
! Dashboard day lines describe the day's work without mentioning cost, and show its date and
  commit count.
! On Windows, a background job no longer shows up as a server with another session's address.
! History's project scope no longer lists sessions from the projects inside that folder.
! History shows Claude sessions without waiting for Codex, and a refresh keeps the row you picked.
! One huge file no longer hides the rest of a diff: it is marked as too large to show, and every
  file after it is listed.
! On Windows, sound alerts come from Episko itself, so a per-app mixer such as SteelSeries Sonar
  lists and routes them as Episko rather than MSEDGEWEBVIEW2.

## 0.36.0 — 2026-10-19
Step back and forward between screens like a browser, hand a Claude session to another machine
or a teammate through the sync server, and see a whole dev environment, panes and containers,
as one block in the servers popover.

+ **Back and forward between screens, like a browser.** ‹ › at the left of the header, the
  mouse's back and forward buttons, and ⌘[ ⌘] on macOS (Ctrl+Alt+← Ctrl+Alt+→ elsewhere) step through the
  sessions, dashboards, pull-request reviews and mirrors you had on stage. A closed session is
  skipped rather than reopened, and a dialog is never a stop. Rebind the keys in Settings › Keys.
  Alt+← Alt+→ stay a terminal's word jump; on a Mac, Ctrl+[ is still Escape in a pane, and a ⌘[ ⌘] you had already bound to something else keeps it.

+ **Hand a session to another machine, or to a teammate.** On a sync server started with
  `EPISKO_HANDOFF=1`, *Send to…* on a Claude session stops it, drafts a short brief and sends
  the conversation with the code it was working on. The other machine gets a ⇠ row under the
  project (or in an *Incoming* strip when it isn't cloned there): open it to read the brief,
  pick the checkout, and *Resume here* downloads it, lands the code in a new worktree when it
  travelled, and resumes the conversation. *Decline*, ↶ *Take it back* and *Give back* (while it
  downloads) all leave the sender with a resumable session; nothing is written on the receiving
  machine until the server says it has changed hands. A transcript carries whatever the agent
  read, so the send sheet says so every time. Permission modes never travel, including the one
  the transcript itself records.
  The project's saved Claude memories can go along, ticked one by one: a teammate is only ever
  offered project and reference memories, never the ones about you, and the session that wrote
  each is stripped. The receiving machine adds them beside its own and never replaces one it has.

+ **Claude's memory follows you between your machines.** On a sync server started with
  `EPISKO_MEMORY=1`, switch on Settings › Sync › *Claude's memory* and each project's saved
  memories reach your other machines, never a teammate's. A file edited on two machines keeps the
  later one, a local edit that has not gone out yet is never overwritten, two machines that each
  already had a memory of one name keep both copies, `MEMORY.md` only ever
  gains lines, and a project you have not cloned on a machine gets its memories once you do.

+ **A dev environment is one block in the servers popover.** Start `just dev` or a compound
  task like *Dev: Frontend + Backend*, and the popover groups its panes with the Docker Compose
  containers of the repo: each pane's port or URL, each container's health and ports, and one
  state for the whole stack. *Starting* names what it is waiting for, *failed* names the step
  or container that broke (a crash-looping container included), and *ready* means every prep
  step passed, every server listens and every health check is green. Containers that outlive
  their panes stay listed, with ⏹ to stop them. An optional `[stack]` table in
  `.episko/episko.toml` names the project's own `down` task; the ▶ Run picker and project
  settings show it (with *Start stack* when it names an `up` task), and *Set up with an
  agent* has Claude read your justfile, tasks.json and compose files in the background,
  read-only, and propose the table, each value with the file and lines it is based on, for
  you to apply or discard. It describes every task too: whether it is a check, a test, a
  server, a desktop app or a deploy, what it serves, which line means it is up and what
  stops it, so Episko stops guessing from names like `dev` and `start`; the ▶ Run picker
  shows each task's kind and marks a deploy. Each stack lists every page worth opening: what its panes
  announce, its containers' Traefik routes, and any `pages` the table declares.

~ **Sync server: handoff and the memory stream.** The sync protocol learns the handoff messages,
  the capability fields a client and server advertise, and a `memory` stream; an app or server
  from before this sees nothing new on the wire. The server's database gains the tables that hold
  a handoff until it is picked up, and an existing `episko.db` is upgraded in place. Handoff is on
  with `EPISKO_HANDOFF=1` (`EPISKO_HANDOFF_TTL_HOURS`, `EPISKO_HANDOFF_MAX_MB`) and the memory
  stream with `EPISKO_MEMORY=1`; both are off by default, and starting the server with handoff off
  expires every handoff still open. `revoke` ends the open handoffs of the machine it shuts out,
  and of the person when it was their last, and closes that machine's live connection; a name
  that still owns a personal log is no longer free to register with the team code. A proxy in
  front must pass WebSocket messages of at least 1 MiB.

~ **Trusting a project is a button, not a hidden click.** A justfile, Taskfile or mise config
  is listed by running it, so Episko asks first, but the only way to answer was clicking a
  greyed-out row. The ▶ Run picker now says why those tasks are hidden and offers
  **Trust <project>…**, and project settings carry the same switch, with *Revoke*.

~ **An agent can start your dev server through Episko, not only a check.** `run_task` used to
  take one-shot tasks only. A dev server, a desktop app or a whole compound dev task is now
  answered once it is up, with its addresses, and keeps running in its pane; `stack_status`
  tells the agent what of the repository already runs across its worktrees, so it stops
  probing ports.

! **A task whose program is not installed says so.** A VS Code task that runs `pwsh` on a Mac
  without it was offered like any other and failed at launch; it is now a greyed row reading
  *pwsh is not installed*, in the ▶ Run picker and for agents alike.

! **A task opens on the host its project chose.** A dev script that serves on
  `wirksam.localhost` (so its cookie and CORS work) showed `127.0.0.1` instead, because only
  vite's own `Local:` line was read; the frontend then opened on the wrong origin. Every
  labelled address a task prints is kept now, the named host wins on a shared port, and the
  task's inspector lists them all.

! **A long prefilled prompt arrives whole.** Claude Code reads text typed into a fresh session
  in one burst as a paste: under 1 KB it collapsed to `[Pasted text]` before you could read it,
  and past 1 KB it lost the first 1,024 characters. A dispatched note or issue, and the stack
  setup brief, are now typed in small beats, so the whole sentence is there to read before
  you press Enter.

## 0.35.0 — 2026-10-15
Review a pull request inside Episko: the diff against its merge base, threads on their lines,
one pending review sent as Comment, Approve or Request changes, and a PR link in a pane opens it
there. A Claude session can run your project's tasks through Episko, and the dispatch sheet asks
where the agent should work.

+ **Starting an agent on an issue asks where it should run.** The dispatch sheet gains a *Where*
  picker: this folder, a worktree that already exists, or a new worktree on a branch it names for
  you (`issue-<n>-<title>`, or a pull request's own head) and cuts from the branch you choose, the
  trunk by default. Dispatching the same issue again lands beside the earlier work.

+ **A Claude session can run your project's tasks through Episko.** Every Claude pane now starts
  with a small Episko tool server: `list_runnables` shows the agent the same tasks ▶ Run does,
  and `run_task` starts one in its own pane beside the session, with your PATH, overrides and
  remembered inputs, then hands the exit code and output back to the agent. You see the run
  as it happens instead of a Bash call scrolling past, and approving the tool goes through the
  usual permission prompt. One-shot tasks only for now (tests, builds, lint); a dev server is
  still yours to start. Off until you turn it on in Settings › Launching, or for one project in
  its settings.

+ **Review a pull request without leaving Episko.** ⊞ on a PR in the project's queue, or *Review
  changes* in its reader, opens it on a stage of its own: the diff against the merge base, each
  file's review threads on the lines they belong to, and a `+` on every line GitHub will take a
  comment on (shift-click for a range, ± to write a suggestion). Comments collect as a pending
  review and go to GitHub in one Submit, as Comment, Approve or Request changes. Reply to and
  resolve threads, tick files Viewed (the tick clears itself when the file changes again), see
  only what changed since your last review or one commit at a time, hide whitespace, reveal more
  context, read the conversation and the checks, mark it ready, and merge it, pinned to the head
  you reviewed. *→ agent* prefills a thread, or your whole pending review, into a session on the
  PR's branch, in its own worktree.

+ **A pull request link in a pane opens that review too.** ⌘-click a github.com PR link and,
  when one of your projects is that repository, it opens on the review stage rather than in
  your browser. Any other link still goes to the browser; *Settings › Reader* turns it off.

~ **The changed-files rail is a folder tree.** Both the review and the working-set viewer nest
  files in their folders now; the switch at the top of the rail puts the flat list back.

! **Esc closes the dialog, not the dashboard under it.** Pressing Esc in the new-session dialog,
  the run picker, a task's input prompt, the palette or a project's right-click menu also closed
  the project dashboard behind it; the task manager's Esc closed the dashboard instead of itself.

! **Deleting branches shows where it is.** Each ticked row waits, spins while it goes, then turns
  ✓ or ✕ (hover for git's reason), and the button counts "Deleting 4 of 13…"; removing checkouts
  does the same. A branch that had a checkout is now deleted by the sweep rather than by the
  checkout's removal, so it is reported as deleted, with its sha, instead of kept as "not found".

## 0.34.0 — 2026-10-09
A session that wanders into another worktree is followed there now, and still says where it
started. Each project gets its own settings, permission mode and auto-fetch included. The review
overlay learns to commit, stash and discard, down to a single hunk, and keeps a Stashes tab. Issues
open inside Episko beside the list you came from, the Run picker shows what a task actually runs,
and Ctrl+Shift+C copies wherever you are.

+ **Updating the sync server is one command.** `episko-server/update.sh` moves a Docker deployment
  to the newest release tag (or the one you name): it shows what changed in the server and any
  setting the release added, backs up the database, builds while the old server keeps running and
  checks the new one came up. Settings now go in an untracked `.env` (every one is listed in
  `.env.example`) and proxy wiring in `docker-compose.override.yml`, so an update never conflicts
  with your Traefik labels.

+ **A session that moves to another worktree is followed there.** When an agent starts writing in a
  different checkout, Episko now switches the header, working set and git buttons to it on its own,
  instead of asking in the inspector while showing the old folder's numbers. The agent keeps running
  where it started, and the session says so: its row reads *from dev*, the header shows both
  branches and the inspector's *Started in* card still offers *Move session here*. Switch it off in
  *Settings › On its own*.

+ **Each project has its own settings.** Open them with ⚙ on the project's dashboard or with
  *Project settings…* in its menu. *Yours* holds what this project decides for itself on this
  machine: its agent, its permission mode, whether and how often it auto-fetches, its GitHub
  account and its run-on-stop task. Anything left on *Settings* follows the global choice, and
  each row says which one is in force. *The team's* holds where notes and the work log go,
  along with what the server already has and the move off the repo.

+ **A project can start in a different permission mode.** Plan mode in a production repo and
  Bypass in a scratch one, without changing Settings each time. The new-session dialog and a
  dashboard dispatch show the mode the project will actually use.

+ **Commit, stash and discard from the review overlay.** Every file in the working-set diff has a
  tick; commit the ticked ones with a message, stash them (untracked files included), or discard
  them back to the last commit. A file's ↶ discards just that file, and a hunk's *discard hunk*
  just that hunk. Discarding always asks first, and says when an agent is working in that folder.

+ **A Stashes tab.** See what each stash holds, then apply, pop or drop it. The stash is shared by
  every worktree of a repo, so one made on another branch says so. When a repo has stashes, the
  inspector's git card and the dashboard's Working set card show them even with nothing uncommitted.

+ **See what's behind a task before you run it.** In the ▶ Run picker, → (or the row's ⓘ) opens
  what the row actually does: the command as it will run, the folder, its environment, what it
  waits for and what it asks, with the definition shown from its own file and the lines that
  define it highlighted. *Open file*, *Reveal* and *Edit…* are one click from there, and a task
  overridden in `.episko/tasks.toml` says so.

+ **Ctrl+Shift+C copies, everywhere.** In a Claude pane and in any dialog with text selected it now
  copies the selection rather than opening the web inspector, as it already did in a shell. Switch it
  off in *Settings › Keys* to have the chord open the inspector again.

~ **Settings names the projects that ignore it.** Agent, Permission mode and auto-fetch list
  every project that decides for itself, and each name opens that project's settings.

~ **Settings › Sync › Projects is a summary now.** It groups projects by where they share, and
  each name opens that project's settings, where the choice is made.

~ **Recent and pinned tasks name their source.** Two `dev` rows, one from `package.json` and one
  from `.vscode/tasks.json`, used to look identical once they moved up into *Recent*. Each now
  carries a small tag saying which file it came from.

~ **Issues and pull requests open inside Episko, beside the list you opened them from.** Clicking
  a row in *What's next*, *Open work* or *Still needed?* reads the thread in the dashboard instead
  of sending you to the browser, and the list stays where it was on the right: from *What's next*
  the queue itself stays live beside the thread. ↑ and ↓ (or j and k) move to the next thread, a
  quiet issue can be closed or kept without leaving, and ↗ on a row still opens it on GitHub.

! **Re-running a task runs that project's task.** Task ids are only unique within a project, so
  ⟳ on a `dev` pane could start another project's `dev` in that project's folder, and a dependency
  could come from the wrong project too. Each project now keeps its own, and a task deleted from its
  file says so instead of re-running the old definition.

! **The working-set card counts a new folder's files.** A folder nobody had committed yet counted
  as one new file, and its lines not at all, so the card could say *6 files · 1 new* while the
  diff it opens listed 26. The card now counts each file in it, so the two agree.

## 0.33.0 — 2026-10-03
Markdown opens inside Episko: a README, or a plan an agent just wrote, reads as a document with
its headings beside it instead of sending you to another app. Sync learns to say who is who and
what goes where — settings from another machine wait for you rather than landing unseen, a team
can register itself, and a shared project shows your spend beside everyone's. Underneath, Tauri
moves to 2.12 and every dependency is current.

+ **Markdown files open in a reader inside Episko.** A `.md` link clicked in a pane, a row of the
  Context card or a file picked in ⌘P now opens in a dialog: the document rendered with its tables,
  task lists and screenshots, its headings in a rail beside it, and links to other documents
  followed in place with ← to go back. *Source* shows the file as written, ↗ still hands it to your
  default app. *Settings › Reader* sets the width, the text size and whether images load, and can
  switch the reader off. Images from the web stay unfetched unless you ask for them.
+ **See where your spend came from.** Once another of your machines has spent, the cost popover,
  its tooltip and *Usage & spend* split the figure by machine, named the way you named them when
  pairing.
+ **Each project's sharing channel, in one table.** Settings › Sync › Projects shows every
  project's sync id and lets you pick Git, Sync server or Nowhere. Choosing Git or Sync server now
  switches your teammates too, so nobody keeps committing a file the rest moved off the repo.
+ **People register themselves.** Set `EPISKO_REGISTER_CODE` on the server and a teammate pairs
  with that code and their own name; no more inviting each person by hand. A name is claimed once,
  so the team code cannot be used to read someone else's settings. Another machine of yours joins
  through *Add a machine* in Settings › Sync, and `episko-server rename me YourName` retires the
  old default name.
+ **Your spend and the project's.** On a project shared through sync, the dashboard shows what you
  spent beside what the whole team spent, person by person.
~ **Settings › Sync says who is who and what goes where.** It lists every machine on the server
  under its user (yours first, teammates after, with who is online), what each stream carries and
  whether it reaches your machines or everyone, and every preference another machine changed here
  as a before-and-after diff. The raw log of sent keys is gone.
~ **A work-log line knows which commits it covers.** A teammate holding commits the line missed
  redoes it, starting from the old line, so neither machine's work drops out of the day.
~ **Settings from another machine wait for you.** They no longer land unseen: a dialog shows each
  one as a before-and-after and applies what you leave ticked. *Keep mine, always*, or the per-setting
  switches in Settings › Sync, keep a setting to this machine, neither sent nor taken.
~ *Move to the server and commit* deletes `.episko/digest.md` and commits just that, leaving
  anything you had staged alone.
~ **⌘T from a task opens a shell of its own** rather than tiling it beside the run's output.
~ **Dependencies are current.** Tauri 2.12 and its plugins (the updater among them, to 2.13), with
  every Rust and JavaScript dependency moved to its latest compatible release.
! **The GitHub account picker no longer vanishes without a word on an older gh.** gh before
  2.81.0 cannot list its accounts, so the picker was simply missing. The dashboard now says
  which gh you have and how to update it, where the picker would be.
! **"Signed in as …, which cannot see this repository" names the right account.** It named
  whichever account was active when Episko started, even after `gh auth switch` changed it.
! **A task's address is found when it lives under a path or a `.localhost` name.** A line like
  `Ready: http://app.localhost:8443/ui/` now lands in the running-servers pill with its path, and a
  running task's inspector card shows it as a link.
! **A release tag is no longer listed as a branch, and deleting one can no longer delete the tag.** A
  fetch refspec that mirrors tags under `refs/remotes` put every tag in Branches as a merged branch
  `tags/vX`, and deleting it on the remote removed the real tag. Those refs are skipped now, and a
  remote delete names `refs/heads/…` in full so it can only ever reach a branch.

## 0.32.0 — 2026-09-29
Episko can sync through a small server you run yourself, so a second machine feels like the
first and a team sees each other's work without a round trip through git. It is an accelerator,
never an authority: with the server down or absent, everything works exactly as before. Beside
it, *Open work* narrows by kind, label and owner, a session that drifted into another worktree
can be shown there without a restart, and every terminal fits its pane again.

+ **Sync your settings, spend and limits between machines.** Run `episko-server` (one binary, one
  SQLite file, or `docker compose up`), print an invite with `episko-server invite`, and pair in
  *Settings › Sync*. Preferences follow you and apply on the next reload. Today's spend becomes the
  sum of every machine rather than whichever one you are looking at, and a limit window one machine
  has learned shows on the others with no probe. Joining an existing setup adopts it rather than
  overwriting it.
+ **Your projects follow you too.** Favourites, order, groups, colours, custom icons and each
  project's agent and GitHub account travel by the project's root commit, so a checkout at a
  different path on another machine is the same project. A project not cloned there waits until it is.
+ **See who on the team has a session open, and where.** With a shared server the all-projects
  dashboard gains *Team now*: every teammate's live sessions, blocked ones first. It shows the
  project, branch and state, never a session's title.
+ **Choose where a project's shared notes and work log go.** *Project menu › Sharing*: committed in
  git as before, through the sync server with nothing in the repo, or nowhere. The *Not written down
  anywhere* offer now has a *Don't offer this*.
+ **A claim on an issue is a lease.** Dispatching an agent at shared work tells the team within a
  second, is renewed while the session runs, and lapses minutes after a machine disappears. It is
  still only a hint.
+ **Put the sync server behind Traefik auth or Cloudflare Access.** *Settings › Sync* takes extra
  headers for the proxy in front: `Authorization: Basic …`, or a Cloudflare Access service token's
  two `CF-Access-Client-*` lines. They are sealed with the sync token and never shown again, and a
  proxy that says no is named as the reason.
+ **Open work narrows by kind, by label and by who has it.** Issues, pull requests and
  *Unclaimed* sit beside a search box, and every label on the board is a chip; picked labels
  AND together, like GitHub's own filter. A label on a row is a chip too, so "what else is
  area:output?" is one click. Opened from a narrowed *What's next*, the view starts on that kind.
+ **A session that is working in another worktree can be shown there without a restart.** Beside
  *Move session here*, the drift card now offers *Just show it here*: the pane, its branch and its
  working set switch to the checkout the agent is writing into, while the agent keeps running where
  it started. A note in the inspector says so, and *Move session here* is still one click away.
  The move dialog now also says why a move has to restart: a running agent can't change folders.
~ **Per-project spend is kept per project, not per folder name.** Two checkouts both called `api`
  no longer share a row. Existing history moves over where the name is unambiguous.
~ **A sync that stops is said out loud.** A red *sync* badge joins the telemetry one in the top bar
  whenever the server has been unreachable for two minutes.
! **Ctrl shortcuts work on Windows while a session has focus.** The terminal turned Ctrl+K,
  Ctrl+T, Ctrl+1… into control characters and kept them to itself, so every app shortcut went
  dead the moment you clicked into a pane. A chord bound in Settings › Keys now reaches the app
  first; switch shortcuts off there and the terminal gets every key back.
! **The new-session dialog keeps *Start session here* in view.** A checkout with dozens of
  uncommitted files pushed the buttons below the pane; the file list now scrolls in a box of
  its own (and names every file rather than the first ten), and the action row stays pinned.
! **Ctrl+click on a link in a Claude pane opens it once on Windows, not twice.** Claude Code's
  fullscreen renderer captures the mouse and opens a Ctrl+clicked link itself, and the terminal
  was handing it the click as well as opening the link. A modifier-click on an underlined link
  now stays with Episko. macOS never saw this: the mouse protocol has no bit for Cmd.
! **History no longer loses a session that started with a pasted image.** The folder a
  session ran in was looked for only near the top of its transcript, and an image in the
  first prompt pushed it far past that, so the row was dropped while `/resume` still found it.
! **A turn that ended on top of a Monitor shows ⧗, like one on top of a background shell.**
  An agent watching a CI run with Claude Code's `Monitor` tool left its row on a plain ✓, because
  a Monitor answers `taskId` where a backgrounded shell answers `backgroundTaskId`. It now counts as
  a background job: it is listed under *Background jobs* by its description, and it stands down
  when its log says it exited or was killed, exactly as a shell's does.
! **A terminal fits its pane again.** Every terminal was sized a row or two taller than the space
  it had — the pane's padding, and in a split or run group its caption, were counted as terminal —
  so the prompt could sit below the bottom edge where no scroll reached it, and a split shell
  scrolled its own caption (and its ✕) out of view to keep the cursor on screen.

## 0.31.0 — 2026-09-23
A session row in the sidebar has its own menu, ✕ on a port stops a server nobody else
could, *What's next* folds sixteen bot pull requests into one row, and the all-projects
dashboard wears each project's icon, groups like the sidebar, and says what it is still reading.

+ **Group the all-projects dashboard the way the sidebar is grouped.** *Group* beside the sort
  puts the cards (or the rows) under the sidebar's own headings, with everything you have filed
  nowhere under *Top level*. Each run sits where its first member already sat, so the switch
  reorders nothing; it is offered once you have made a group.
+ **What's next folds a run of rows that say the same thing.** Sixteen dependency pull requests from
  one bot become one row — *16 pull requests from dependabot · all ready to merge* — that opens where
  it sits, and so do the out-of-date packages. Folded, not filtered: an advisory, an issue and a note
  are never folded away, a run of two stays as it was, and a search folds nothing, since what it left
  is the list you asked for. Ready-to-merge and blocked runs are two folds, because the ladder already
  says they are not the same pile of work.
+ **Right-click a session in the sidebar.** The row's own verbs, where the row is: a terminal beside
  it, switch its branch, review its working set, open its folder or copy the path, shelve it, close
  it — and *Follow it* when the session has drifted to another checkout. Shelved rows get resume and
  take-off-the-shelf; an external one gets a jump to its terminal. A row that cannot do something
  says why rather than offering it: ⇩ is absent where a conversation could not come back, and
  *Review working set…* greys with "not read yet" rather than pretending a folder is clean.
+ **A task row's menu runs the task.** ⟳ *Run again*, ⋯ *Run again with…* (its parameters), ■ *Stop*,
  ↗ *Reveal source* and the ▶ Run pin — the inspector's task card, on the row itself. ■ keeps the
  pane and its output; ✕ takes both, and each says which.
+ **✕ on a port in the servers popover kills whatever holds it.** A server typed by hand in a shell,
  or one an agent left running after its pane closed, finally has a stop: Episko confirms, checks
  that the pid still holds that port and was started from one of its panes, kills it and everything
  it started, and says whether the port came free. A server that outlived its pane stays listed as
  *orphaned* instead of vanishing. An agent's server is still *asked* to stop while its session is
  alive, and killed once there is nobody left to ask.
~ **The all-projects dashboard says what it is still reading.** A project's bars, branch chip and
  activity shimmer until the scan answers, while its name, icon, live sessions and cost — all local
  — paint at once. *Where it went*, the token figure, *Pick back up* and the project list
  itself no longer claim there is nothing there while they are still being read — in
  particular, *No projects yet* can no longer flash in front of a fleet that is about to paint. A refresh over figures already on screen keeps
  them and says so in the header, as before.
~ **A project wears its own icon on the all-projects dashboard.** The card and the list row draw
  the logo the sidebar already found (or the emoji you picked), and keep the coloured initial for
  a folder that has none.
~ **A long branch chip keeps the end that names it.** `origin/dependabot/npm_and_yarn/01_frontend/…`
  said nothing at all once the ellipsis had eaten the last segment; the chip now gives away the path
  in front of it instead and keeps `…/eslint-plugin-vue`.
~ **The commit graph and the Landed card use the app's own tooltips**, not the OS's — they appear
  without the wait, sit still under the control they belong to, and a `+N` chip lists the branches it
  stands for one per line.
! **A project with no commits in the window no longer strands its session glyph mid-row.** The
  row list reserved the spark's width whether or not there were bars to put in it.
! **⊘ bots on the Landed card actually folds something.** It only ever took a run of bare bot
  commits down one lane, and a repo dependabot watches has none of those — its bot work arrives as a
  fan of branch tips, each with its own lane and its own ref. Those fold now, into one row that says
  how many branches and whose, and the chip lights on the setting rather than on the outcome, so it
  no longer looks off in both states on a page with nothing to fold.
! **The servers popover shows ports nobody announced.** One started by hand (`pnpm dev` typed into a shell
  pane, say) was meant to appear as a ◎ row, but the port list reached the frontend under the wrong
  field name, so none ever appeared.

## 0.30.0 — 2026-09-19
Episko opens on a dashboard of every project rather than a card saying nothing is running,
the project page is three columns ending in one ranked list of what is next, an issue reads
in full beside the project it belongs to, and Claude Code installed through npm launches on
Windows.

+ **A dashboard for every project at once** (the Episko logo, top left). Five figures for the fleet,
  then a card a project — sessions, commits a bar a day, branch, uncommitted work (or "not read yet",
  never a false clean) and cost — beside the week's spend and limits. 7/14/30 days; cards or rows.
+ **Since you were last here** replaces the day-by-day timeline: commits, sessions, spend and who else
  has been in since the moment you left — not since midnight, so *Mark read* clears it. Click a bar for
  that day's commits and sessions, or open the commit graph already scrolled to that day.
+ **Landed: a small commit graph over every branch**, so you can see what the branch you are not on
  has been doing. Each chip wears its lane's colour, and a run of bot bumps folds into one row —
  folded, not hidden, so the lane still joins the commits either side. ⤢ opens the full graph.
+ **Read an issue without leaving Episko.** ⤢ on a *What's next* row opens the whole thread — the
  body and every comment — beside the project it belongs to. ▶ starts an agent through the same
  sheet the row does, and nothing is written to GitHub from the panel.
+ **Search what's next.** A box at the top of the column narrows the list to whatever you type —
  a number, a package, a word in a title — and the chips count what is left.
+ **Fable's own weekly limit, in the meters.** A premium model spends a weekly allowance
  separate from the account's, and no telemetry carries it, so the limits popover and
  *Usage & spend* ask the CLI when they open. Levels rather than forecasts: one reading
  has no pace behind it.
~ **The app opens on the all-projects dashboard, not a "No sessions running" card.** Closing the last
  session, leaving a project page or a mirror, and a boot with nothing restored all land there. The
  Episko logo is the way back from anywhere and lights up when you are there; the ▦ button is gone.
~ **The project page is three columns and reads left to right**: where you are (the sessions running
  here, the branch, its checkouts), what moved (the band, the working set, Landed), what's next.
~ **Open work, Still needed?, Dependencies and Notes are one ranked list.** They were four cards asking
  four versions of the same question; an issue that is also a stale suggestion is now one row, not two.
~ **✕ leaves a project dashboard or a read-only mirror**, which had no close button at all, and
  Esc leaves a mirror too. On the fleet screen ✕ goes back to a session, so it is there only
  when there is one to go back to.
~ **A row in *What's next* keeps its second verbs out of the way** until you point at it or Tab
  to it — close a quiet issue, open it on GitHub, read it here. ▶ is always there.
~ **The whole list fits the column now**, scrolling under the search and the chips instead of stopping
  at eight rows and saying "…and 14 more".
~ **The note box sits at the foot of the column and stays there** while the list scrolls past it. It
  opens into a multi-line field as you type: Enter files the note, Shift+Enter starts a line.
~ **The twelve-row "Do something here" menu is five tiles.** Four of its rows were already buttons in
  the header above it, working on the very project you are looking at.
~ **⌘I on a project page folds the right-hand column** instead of collapsing the inspector to a strip
  of glyphs. The strip existed because the page's verbs lived only there; they no longer do.
! **Claude Code installed through npm now launches on Windows.** `npm i -g` leaves an
  extensionless sh shim beside `claude.cmd`, and Episko was starting the one Windows refuses.

## 0.29.0 — 2026-09-17
The project dashboard reads your dependencies, ⌘T opens a shell beside the session rather
than over it, a link in a pane waits for ⌘, and a Finder launch no longer makes every project
claim it isn't a git repository.

+ **A Dependencies card on the project dashboard.** Dependabot's advisories and the update
  bots' pull requests, one row per advisory however many packages it hit, each saying what
  the fix will cost, from a lockfile bump to a major upgrade. ▶ hands an agent the whole
  brief, editable before it is sent; nothing is merged, dismissed or commented for you.
+ **Ask your package manager what is out of date**, from the *Out of date* tab: pnpm, npm,
  yarn, cargo, go or pip, by the lockfile that is actually there. It never runs on its own.
+ **The path in the stage header copies itself.** Click it for the full path, wherever the
  stage is: a session, a checkout its work drifted to, an external terminal, a dashboard.
+ **⌘T opens the shell beside the session**: the agent left, your shells stacked right and
  nested under its row. Settings › Launching turns it off; ⌘⌥T takes the other layout.
~ **One select-all, in the same two places in every table**: a tri-state tick in the header's
  own column, and `All` / `None` beside the count. Branches and Checkouts each hid its pair.
~ **The Settings rail follows what you are reading**, lighting the section under a line a
  third of the way down the pane rather than whatever header sits at the top edge.
~ **A switch and the interval it governs are one row.** Split over two, the interval's label
  and hint had no subject and read as a riddle.
~ **A path or an address in a pane opens on ⌘-click** (Ctrl elsewhere), as in every other
  terminal. A plain click opened it, so focusing a pane or dragging along a path did too.
~ **A list with nothing in it no longer pretends to be a dropdown.** *Run after a session
  stops* and *Trusted projects* say their one sentence on the row instead.
~ **Trust is explained where the word is used**: *Let trusted projects introspect themselves*
  is now *Run a project's own tool to list its tasks*.
! **Every project claimed it "isn't a git repository".** A Finder launch strips the PATH, so
  most git calls ran Apple's `/usr/bin/git` shim, which refuses everything until Xcode's
  licence is accepted. Every git call now runs with a PATH that finds the real one.
! **A git that cannot run now says so**, in git's own words and in the log. A failed call
  used to read as "this folder is not a repository", which is what hid the above.
! **Answering a permission hands the keyboard back to the pane.** The repaint that removes
  the card took focus with it, and the terminal stayed deaf until you clicked it.
! **Shift-click in the Branches table flashed a selection on and then off again.** The rows
  never refused a browser text selection. Every table with tick boxes takes a range now.
! **▶ Run from a task's own pane finds the project's tasks.** Every run surface asks the
  folder discovery actually ran in, not the subfolder a command happened to use.
! **A project with an umlaut in its path was missing from its own History.** Paths are spelled
  precomposed on both sides now, and stored ones are repaired on read.
! **A pane stayed ● after answering when a background task finished mid-turn.** That notice
  fires the prompt hook like a typed message; it queues nothing now.
! **A Windows path is a link for its whole length.** `\n`, `\r` and `\t` read as printed
  escapes, so `C:\repo\tests\x.ts` was cut at `\tests` and landed on the home folder instead.
! **A chord with ⌥ in it never fired on a Mac.** ⌥ changes the character a key reports
  (⌥T is †), so the recorder and the matcher both read the physical key under it now.

## 0.28.0 — 2026-09-11
Settings is one page with a search, every emoji is a project icon, the checkout you are
looking at fetches itself so *2 behind* is true when you read it, a branch can be locked
against deletion, an ask no longer vanishes a second after it arrives, and there is one theme.

+ **Auto-fetch, so "2 behind" is true when you read it.** The checkout you are looking at is
  fetched when you arrive and every five minutes it stays on screen — nothing else, because a
  count nobody is reading is not worth a round trip. Settings › Git switches it and sets the
  interval; an unreachable remote is backed off, and the card says so rather than showing a
  frozen number.
+ **Right-click any branch row** in Branches: start a session on it, open a terminal there,
  switch that project folder to it (the row names which one — in a repo full of worktrees a
  "this folder" points at nothing), protect it, copy its name. *New session here* uses the
  branch's own worktree when it has one and makes one when it does not.
+ **Protect a branch from deletion.** The list lives in `.episko/episko.toml`
  (`[branches] protect = ["main", "release/*"]`), so it is committed and everybody who pulls
  the repo gets it. Every deleter refuses it in the backend — the sweep, the single delete,
  and the branch a worktree removal would take with it.
+ **Branches GitHub protects wear the same lock**, read from the repo's own branch list beside
  the merged pull requests. It guards the remote ref alone, which is why Episko keeps its own
  list for the local half, and why that lock cannot be lifted from here.
+ **Settings › Privacy**, on macOS. Those *"Episko would like to access data from other apps"*
  dialogs name Episko because macOS blames whichever app is *responsible* for a process, and
  every agent, task and shell here is a child of ours — so the tab says what the dialog means,
  whether Episko holds full disk access, and what granting it would hand to every agent it
  launches.
+ **A denied prompt can be taken back.** macOS remembers a *Don't Allow* per app that was read
  and never asks twice, and offers no pane to undo it. *Denied prompts › Reset* clears Episko's
  answers.
+ **What macOS checked, on demand.** One pass over the system log lists every permission check
  made in Episko's name in the last day and names the binary that actually reached — an agent,
  something it ran, or the app itself.
+ **A question card says what is being asked.** `AskUserQuestion` keeps its ask in a list the
  card did not read, so it named a tool and showed nothing under it.
+ **Settings is one page, with a search.** Twelve sections under three headings, named for the
  surface or the question rather than the feature that shipped them; the rail follows the scroll
  and turns into a match count when you type. `@changed` lists what differs from its default,
  `@new` what arrived since you last read What's new, and ⌘K finds a setting by name.
+ **Every setting says its value, and a changed one can go back.** A bar marks a row that differs
  from its default and ⟲ restores it; the big panels fold to one line, and a search hit inside
  one opens it on the matching line. Usage & spend and What's new have a door in the rail.
+ **Every emoji is a project icon now, not the 64 we picked.** The panel behind a project's
  colour dot opens on a search field over the whole Unicode set — type `rocket`, `calendar`,
  `crab` — with the old shortlist still first under *Suggested* and every Unicode group below
  it. ↵ takes the top hit, a pasted emoji is its own result (so skin tones and ZWJ sequences
  still work), and only the rows on screen are ever built, which is what keeps a 1,914-glyph
  list opening instantly. Flags are left out where the font has no glyphs for them.
~ **Every hint is one sentence, with the reasoning behind *why*.** The same facts, read when you
  want them; the search reads both halves. A quick open lands on its row, lit for a moment,
  rather than at the top of a tab.
~ **A session's git card appears at once.** It waited for the 5s working-tree poll before
  drawing anything, so a new pane had no branch, no counts and then a card that shoved the
  panel down when it landed. The folder is read on arrival now, with a skeleton in its place.
~ **One theme.** The light theme is retired: its phase glyphs were never re-stepped for a
  white ground (2:1 where the dark ones sit at 8:1), and the terminal, most of the window, is
  coloured by Claude's own theme either way. The ◐ button and the Theme setting go with it.
! **A pending ask survives the next tool call.** Claude runs tools in parallel and a subagent's
  hooks arrive under its parent's id, so whichever call landed a second later was retiring a
  question nobody had answered: the ◆ went out about a second after it appeared, the *needs
  you* badge never counted it, and Allow/Deny left the inspector. An ask is retired now by the
  call it gated reporting back, or by the turn ending.
! **A prompt you cancelled no longer leaves the pane pulsing.** Claude fires its submit hook
  the moment you press Enter, so a prompt then cancelled with Esc — or edited and re-sent —
  left a finished session on the amber working dot with nothing that could ever end it. Three
  minutes of a `thinking` pane with no API request completing reads as *idle* now: nothing was
  asked of you, and your text is sitting in the composer.
! **A long branch name no longer pushes the ahead/behind count out of the git card.** The count
  is what you came for, so the name is what gives way.
! **The emoji picker opens again.** *Pick an emoji…* redrew the panel in place, which detached
  the button you had just clicked — and the app's outside-click closer, seeing a target with no
  parent, decided the click had landed outside and shut the panel on the same tick.
! **An emoji icon is no longer clipped by its own box.** A colour emoji's ink fills its em box,
  so drawn at nine tenths of the icon it reached all four edges and the rounded 15px frame ate
  the corners — a calendar lost its last column. It is inset now, and still the same size on
  every surface that paints one.

## 0.27.0 — 2026-09-09
Branches are one table now, Usage & spend names every model it used to file under *Other*,
and a project's icon can be an emoji.

+ **Filter chips that are also the quick-selects** in Branches: *Merged*, *Gone*, *Stale*,
  *Local only*, *Checked out*, a name filter, and shift-click for a range.
+ **Checkouts is a second tab of that table**, with the same ticks and a *Remove* that takes
  the folders and, where git's safe delete accepts them, their branches.
+ **A project's icon can be an emoji.** Project menu › Appearance › *Pick an emoji*: a grid to
  choose from, or whatever the OS picker hands over.
+ **Icon discovery reads what `index.html` declares**, so a favicon that is an inline SVG is
  found at last, as is one under a name nothing could have guessed.
~ **The Branches view is one table.** Local and remote were two lists with two selections, so
  clearing a merged branch out of both meant finding it twice. Where it lives is a column now,
  and two toggles in the action bar say where a delete lands.
~ **Switch branch is a dropdown**, on the project's Repository card, on a session's own git
  card and on every row of the Branches view. It switches on the pick, and the one confirm
  left is for sessions that stay open on ground that just moved.
~ **Usage & spend names every model.** Fable, and anything a non-Claude provider runs, was
  counted as *Other*; the chart, the mix and the legend name each one, a family keeping its
  colour across releases.
! **The default branch is never offered for deletion.** Comparing a repo against something
  other than its default made `main` "merged" like any other branch.
! Removing a worktree from the sidebar keeps its row until git is done, instead of collapsing
  the project under the pointer.

## 0.26.0 — 2026-09-08
What the status bar and the dashboard only summarise now opens in one click — and the
outline finds the question you clicked.

+ **What's uncommitted, on the project dashboard.** A *Working set* card names the changed
  files; the card opens the review overlay, a row opens it on that file.
+ **A quick open in every status-bar popover**, top right, to the panel behind it: today's
  spend and your limits open *Usage & spend*, the shortcut sheet Settings › Keys, the
  terminal picker Sessions, disk I/O Diagnostics.
+ **Re-run a whole stack from its run group's header.** ⟳ stops every step and starts the
  chain again from the top; a step's own ⟳ still re-runs that step alone.
~ **Usage & spend is its own window.** Nothing in it was a setting, and it was the one
  Settings tab that had to widen the whole dialog to fit. Open it from either money popover
  or from `⌘K`.
~ **A finished turn whose background shell is still running wears ⧗ rather than ✓.** It is
  still your turn, and a dev server that announced an address keeps the plain tick — the
  header pill already counts those.
~ Settings arrives at the top of the tab a link names, rather than wherever you last left
  the pane scrolled. The terminal picker names itself, as the other popovers do.
~ Re-running one step of a run group keeps it in the group, instead of dropping a loose row
  beside the fold it came from.
~ A question the jump could not find says which it was: read to the end of the conversation
  and not in it, or further back than one jump reaches.
~ A hovered outline row no longer repeats in a tooltip the question it has just unfolded.
! **Clicking a question in a resumed pane finds it again.** The jump chose which end to
  search from by counting the outline's own rows, so a resumed pane paged down from the top
  of a fourteen-hour conversation and gave up. It goes by the question's clock now.
! **A resumed session restores every question it was asked**, not the handful in the last
  512KB of its transcript. A day of tool traffic buries them many times over.
! A `!` shell line and a pasted image's sidecar are turns Claude submits for you, and each
  was landing in the outline as a question of yours.
! **A checkout with no session no longer claims to be clean.** Those folders had never been
  measured; the Checkouts card says `—` until they are, and a dirty row opens its own diff.
! Clicking a file header in the review overlay folds it again. The header shares a sticky
  box with its health chips, so the toggle had been landing on the box.
! The task inspector's *Send output to …* button no longer overflows the rail when the
  session it names is long; the full name is in its tooltip.

## 0.25.1 — 2026-09-06
Two outline fixes: jumping to an early question works again, and a background task's report is not one of your questions.

! **Jumping to an early question works again.** The outline read a page forward as "nothing
  moved" and gave up, so a question in the first half only resolved from the first screen.
! **A background task reporting back is not one of your questions.** Its notification comes
  in through the same hook as a keystroke and was listed as one.

## 0.25.0 — 2026-09-04
The questions you asked, listed and clickable — and the paths your agents print are links.

+ **Your questions, in the inspector.** Every prompt you sent a pane, newest first; click
  one and the session goes back to where you asked it. Settings › Sessions has the switches.
+ **Resume a session and its questions come back**, read from the conversation's own
  transcript with the times it recorded, and they jump too.
+ **A shelved session's card and History's detail pane lead with what you asked**, and a
  click there jumps the read-only transcript beside it to that message.
+ **Pick which GitHub account a project reads as**, from the project menu or the GitHub
  card. `gh` switches accounts globally, so a work and a personal login could not both be
  right at once.
+ **Paths and URLs in a pane are clickable**, whatever agent runs in it. A path is only
  underlined once Episko has found it on disk, so spaces and broken lines still open.
+ A relative path resolves against where the pane's process actually is, so it survives a
  `cd`; a terminal's own OSC 8 hyperlinks open too.
+ A running-server row says **where it looked** for its log, and offers Reveal and Copy.
+ Settings › Appearance › *Clean up session names*: the characters stripped from a session's
  name are yours to add to, so a new spinner frame needn't wait for an Episko release.
~ The server popover splits **Running servers** from **Background jobs**; only something with
  an address counts, so a backgrounded `pytest` no longer inflates the pill.
~ The inspector's state, model and context share one card, so the working set and the
  questions sit above the fold.
~ The GitHub card names the account a failed read ran as, rather than passing GitHub's own
  wording through.
! Background shell logs were never found at all: the path was built from the wrong temp root,
  so every row sat at "starting…" for the life of the session.
! A shell whose log never appears now retires instead of staying on the list forever, and a
  session's rows leave when its pane ends.
! A session no longer sits on a green tick while it works: a prompt typed mid-turn made the
  running turn's end read as *your turn*, for the whole of the next turn.
! Day spend: resuming a session whose original pane was still running re-booked the whole
  running total every ~10s — a $12 session once booked $1,820.
! History and the token ledger no longer stop dead on a transcript containing an umlaut or an
  emoji at the wrong byte.
! An agent that `cd`'d before writing no longer looked like it had come home, which cleared
  the drift card while it worked somewhere else.
! A branch sweep that finished after you switched project put its result — and its toast — in
  the other project's Branches view.
! *Keep* an issue and *Share* a note now ask before creating a committable file in your repo,
  as the work log already did.
! A permission the backend refused dropped its card and said nothing.
! `[exited with code unknown]` is read as an ending; a truncation notice no longer is.
! *How it ended* in History was a one-line sliver with its own scrollbar.
! Task manager: *Open tasks.toml* was refused by the opener's URL scope and could only fail.
! Tasks: a VS Code `npm` task with `dependsOn` skipped its own script, Taskfile and mise
  projects were withheld unless `just` was on, and an `${input:…}` used only in `env` is asked for.
! `gh: Not Found (HTTP 404)` no longer reads as "GitHub CLI (gh) is not installed".
! The sidebar's worktree chips are tinted by branch again, the file-drop outline has its
  rounded corners back, and *Reveal folder* is offered on shell and task panes too.
! The working-set diff no longer undercounts removed lines in a file whose comments start
  with `--`.

## 0.24.0 — 2026-08-28
Put the fleet down for the night and pick it up in the morning. The hook server
survives a hiccup instead of going quiet for good, and Episko will now tell you what
it weighs after a day left open.

+ Shelve a session: ⇩ in the stage header stops it and leaves its row behind, where ⟲
  picks the conversation back up — the same row a restart already produced.
+ Sign off shelves the whole fleet at once, from the top bar. Sessions still working are
  kept by default; shells and tasks with nothing to resume are offered for closing.
+ A red *telemetry* badge in the top bar when the hook server is down, so a screen of
  frozen readings can no longer look like a quiet fleet.
+ Settings › Appearance › Visual effects: switches for animations, background blur, and
  whether Episko keeps animating once the window is behind something else.
+ Settings › Diagnostics samples what the interface weighs — DOM nodes, heap, canvases,
  terminal buffers — into `episko.log`, so a slow leak survives the reload that fixes it.
+ The web inspector ships in release builds, opened from Settings › Diagnostics.
  `EPISKO_SOURCEMAP=1 pnpm tauri build` makes its profiles name our own functions.
+ Terminal scrollback is a setting — 1,000, 4,000 or the previous 8,000 lines per pane.
  Lowering it applies to the panes already open.
+ **Reload the interface**, as a button that says what it does. It was always the fix for
  a sluggish window and never killed your fleet.
~ Episko stops animating while the window is behind something else, and picks up where it
  left off. An animation you cannot see is telling you nothing.
! The telemetry server no longer dies for good on one network hiccup, leaving every
  session at `idle` with no model, context, files or tools. It re-binds its own port.
! A session in a worktree no longer becomes a project of its own after a reload. A second
  Ctrl+R during boot saved an empty roster over the identities it had not read yet.
! Claude Code 2.1.250 animates its window title with ◐◑◒◓; those frames were landing in
  the sidebar in front of session names.
! Seventeen dialogs, popovers and scrims no longer blur what is behind them while closed
  — each held a live GPU surface to frost a panel nobody could see.

## 0.23.0 — 2026-08-26
**Signed and notarized by Apple.** Nothing to clear on install.

~ macOS builds carry a Developer ID certificate, so the `xattr -dr com.apple.quarantine`
  step is gone — download, drag, open.
! Folder and microphone permissions stay granted across updates. An ad-hoc build got a new
  identity every release, so macOS treated each one as a new app and asked again.

## 0.22.0 — 2026-08-25
Episko runs the other coding agents too, and which one starts is a setting rather
than a question. The diff reads like a pull request and says what the change did to
the shape of the code, the header lists the dev servers your agents left running,
and a turn the API kills overnight can pick itself back up.

+ **The dev servers your agents leave running, in the header.** When an agent backgrounds a
  shell — which is how `pnpm dev`, `uvicorn` and every watcher gets started — Episko now sees
  it, reads the log that shell is writing, and shows a count beside the reactor. The pill goes
  green once something has actually announced a URL. Open it and each row names the project and
  the command, offers the URL as a button that opens your browser, jumps to the session that
  started it, and expands to the last lines of its output. **Stop** asks that session's agent to
  run `TaskStop` rather than killing the process behind its back, so the agent stops believing
  it still has a server. A server that **crashes** — the port was already taken, which is the
  commonest way this goes wrong — turns the pill red and keeps its row until you dismiss it,
  rather than dropping the count back to zero and saying nothing. Nothing new is instrumented:
  it all rides the `PostToolUse` hook Episko already receives, and an idle server's log costs
  one length check rather than a read.

+ **A session the API kills overnight can now carry on by itself.** A 529, or a Wi-Fi
  interface that power-saved itself at 03:40, ends the turn — and the session then sits at
  its prompt until somebody types at it, which if it happened at midnight means eight
  hours of nothing. Settings › Sessions › *Carry on after an API error* (off until you
  switch it on) waits and sends a carry-on for you, on a backoff ladder you set: first
  wait, multiplier, per-wait cap, how many tries before it gives up, and how much to
  scatter each wait so a fleet killed by one outage doesn't come back in lockstep and
  become the next one. The panel shows the ladder those five numbers produce and the
  outage it rides out — about half an hour on the shipped defaults. It never types into a
  session that is asking you something, never retries what waiting cannot fix (bad
  credentials, billing, a malformed request), and while the machine has no network at all
  it holds its attempts rather than spending them. The inspector's error card counts down
  to the next try; the only noise it makes is the moment it gives up and hands the session
  back to you.

+ **And it asks the kernel, not just the output.** Episko now walks every listening TCP port
  back up the process tree to the pane it came from, so a server shows up whether or not
  anything announced it — including one you started by hand in a shell pane, and one whose
  banner Episko cannot parse. Where a port and a pane's own words agree, the words win (they
  carry the scheme and any base path); where a pane started something and went quiet, the one
  unexplained port under it fills in the address; anything left over gets a row of its own.
  Debugger and kernel-assigned sockets are filtered out, so one `wrangler dev` is one row
  rather than five.

+ **Tasks you ran yourself are in there too.** A `just dev`, a VS Code task or an npm script
  launched from **▶ Run** joins the same list the moment it prints a URL, marked `▶` so you can
  tell it apart — and because Episko owns that terminal, its **Stop** really does stop it. A
  task only appears once it is serving: it already has a pane and a sidebar row, and the one
  thing those cannot give you is an address to click.

+ **The diff tells you what the change did to the code, not just what it says.** Every
  changed file now carries a row of findings above its first hunk, and the index marks the
  files that earned them, so you can see which one to open first. Click a finding to go to
  the line that earned it.

  Seven rules, and the one that matters most is **duplication**: six or more lines you just
  added that already exist somewhere else in the project, named with the file and line they
  are a copy of. It is the thing linters are not configured to look for and the thing that
  most reliably goes wrong in generated code. Beside it: **silenced errors** (a new bare
  `except:`, an empty `catch`, `as any`, `@ts-ignore`), the **complexity** and **nesting**
  of the functions your change actually went into, a **long function**, a file that is now
  **among the largest in this project** — measured against the project's own distribution
  rather than a number somebody picked — and, once beside the totals, whether **no test
  changed**.

  Nothing here blocks anything, and nothing is a score. A file the measurement could not
  read says nothing rather than showing zeroes, and comments and blank lines are stripped
  before anything is counted, so a well-documented file is not mistaken for a big one.

+ **Thresholds are yours.** A `[health]` block in `.episko/episko.toml` sets `cognitive`,
  `nesting`, `long_fn` and `size_add` for a project; anything you leave out keeps its
  default. Committable, so a team's thresholds travel with the repo.

+ **A finding stays put, and you can hand it to an agent.** Clicking a chip used to flash
  its line for a second and fade out, which told you the click registered and nothing else.
  Now it *selects*: every line the finding covers lights up and stays lit while you read
  around it, the chip stays lit with it, and a finding in several places walks to the next
  one each time you click it. The chips ride along with the file header as you scroll, so
  the control is still there when you arrive.

  And **copy findings** puts the whole list on the clipboard as text written to be pasted
  into a session — every finding names its file and its line, so the agent that made the
  change can go and fix it.

+ **Only the words that actually changed are highlighted.** A `-`/`+` pair is now matched up
  and the difference marked inside the line, so a one-argument change reads as a one-argument
  change instead of two whole red and green lines. A line that was rewritten rather than
  edited is left plain, deliberately: marking nine fragments of it says less than the row's
  colour already did.

+ **Side by side.** A **side by side** button in the diff's header puts the old and new
  versions in two columns; the choice is remembered. Pairing is by similarity rather than by
  position, which is what keeps a changed line opposite its real counterpart when an agent
  added a few comment lines above it.

+ **Episko runs the other agents too, and which one is a setting.** Settings › Sessions
  gains *Agent*, sitting above *Launch engine* and *Permission mode* because it is the
  outermost of the three: what a session runs, then where its terminal opens, then how
  it starts. Claude Code is now the default **value** rather than a hardcoded choice, and
  the alternatives are the coding-agent CLIs actually installed on your machine — Codex,
  OpenCode, Gemini, Cursor, Copilot, Grok, Droid, Amp, Qwen, Kimi, Kiro, Antigravity,
  Devin, Cline, Pi and the rest, twenty-one in all. Only agents found on your PATH are
  offered, so the picker never promises a binary you haven't got.

  The agents you *haven't* installed are listed too, folded below the ones you have and
  greyed, each saying which binary Episko searched your PATH for. A row that simply
  wasn't there read as "Episko doesn't support Codex" — which is a support ticket, not
  an answer.

  Any project can override the choice from its own right-click menu (*Agent · Codex*),
  keyed to the repo so every worktree of it agrees. `⌘N`, the new-session dialog and a worktree
  launch all obey. Uninstall an agent and anything pinned to it quietly falls back
  rather than failing to start.

  What an agent pane deliberately does *not* have is a phase, a cost or a context gauge.
  Those come from hooks Episko writes into Claude Code's own settings, and no other agent
  reads them — so instead of a grid of dashes, the row says `»`, the inspector says which
  agent and where, and every launch surface names the agent before you commit to it.
  Two things ignore the setting on purpose: resuming a conversation (that is Claude's own
  transcript), and dispatching at a GitHub issue (the claim is handed back on a hook only
  Claude fires, so an uninstrumented agent would hold the issue forever).

~ **Claude Code now gets a longer retry leash inside Episko.** Launches set
  `CLAUDE_CODE_MAX_RETRIES=12` unless your own environment already sets it, which widens
  the outage its own backoff rides out before the turn ends at all. A request that
  eventually succeeds never needs the watchdog above.

~ **The diff overlay reviews like a pull request.** Expanding a working set used to give
  you the files back to back with nothing between them, so scrolling into the middle of one
  left nothing on screen saying which file you were in. There is now an **index down the
  left** — one row a file, grouped by folder, marking whichever file you are currently
  reading — and every **file header sticks** to the top while its file is under the pointer.
  Click a row in the index to go straight there.

! **A Codex turn you stopped yourself is no longer treated as an outage.** Pressing Esc
  in a Codex session reported the turn as *failed* rather than as stopped, which put the
  red error card on the pane — and, with *Carry on after an API error* switched on, had
  Episko type the prompt back in and press Enter about thirty seconds later, restarting
  the work you had just cancelled. Only a real failure is a failure now; an unfamiliar
  status still reports as one, because losing an error is worse than over-reporting it.

! **A damaged preference no longer costs you the window.** Four keys — the per-project
  agent, project colours, favourites and the sidebar order — were parsed at startup with
  no guard, so a value truncated by a crash mid-write (or edited by hand) threw before
  any of the app existed: a blank window, and no way in to clear the key that caused it.
  Each one is now read for the shape it is meant to be, and anything else is discarded on
  its own rather than taking the session with it.

! **Code health measures what it says it measures.** Four faults, each of which failed by
  going quiet rather than by being wrong out loud. Indentation was read in the file's own
  step, but a tie between two step sizes resolved to the largest instead of the smallest,
  so depth came out too small and the nesting chip simply never fired. A Rust lifetime
  (`&'a str`) was read as an opening quote, which blanked the rest of its line — taking the
  brace with it, and skewing every span and depth measured after it in that file. CSS,
  SCSS, Bash and Kotlin-script files were measured by the backend and then never chipped,
  because the two halves of the source-extension list had drifted apart. A single
  silenced error described itself as "This change addsline 42". A `#` comment in a Python
  or shell file was read as code, so prose like `# never use a bare except:` earned a red
  chip. And **Copy findings** rebuilt its set-level chips without the report, dropping the
  *partial sweep* caveat from the text it hands to a session — the one line that says the
  measurement is incomplete.

! **A Claude Code self-update no longer reads as 300 MiB of agent churn.** Claude Code
  updates itself by writing a whole new ~290 MiB binary, and it does that inside a session
  Episko launched — so the kernel charged those bytes to a `claude` process and the
  inspector's disk figure showed a day's work having written thirty times what it really
  did, in the first minute, on the first launch after a few days away. The update's own
  size now comes back out of the figure and out of the rate beside it. Only bytes a new
  binary on disk accounts for are ever discounted, so an agent writing hard still shows up
  as an agent writing hard.

! **Keep-awake now survives the PC sleeping.** On Windows the assertion was set once and
  never re-stated, but Windows drops a thread's execution state across suspend/resume — so
  the first sleep ended it permanently, and because the button only re-asks the backend when
  its *flags* change (in *Until agents idle*, one session left at `done` holds them steady
  for days), nothing ever restored it. The cup went on steaming over a machine that idle-slept
  every half hour. The thread that owns the assertion now re-states it every 30s.

! **A reload no longer strands the assertion.** Reloading the webview while caffeinated
  restarted the button with no memory of it, leaving the backend holding the machine awake
  with the cup painted off — and nothing short of quitting could stop it. Startup now clears
  it explicitly.

! **A finished session no longer hides behind a previous run's agents.** Launching a second
  fan-out restarts the run's counters but inherited whatever the last one left running, so
  agents an interrupt had killed rode the new run's tally — a pane read **34 / 36 with all
  34 of that run finished**, and went on reading it, because every one of the new run's own
  events refreshed the hour those leftovers were being measured against. The number was the
  cheap half: a session that had been waiting on a human since 19:57 was reported as busy,
  so it never reached the reactor badge, the tray title or the palette's *Needs you*. Agents
  are now tracked by the `agent_id` the hooks carry rather than counted, so an inherited one
  ages out on its own clock, its completion is credited to the run that actually spawned it,
  and the fleet card, the row tooltip and the debug snapshot each say how many agents belong
  to an earlier run and what kind they were.

! **The findings say what they mean.** Pointing the rules at real code rather than at test
  fixtures turned up five things they got wrong, all now fixed: a Rust function was named
  after its visibility keyword rather than itself (`pub`, for the whole backend); a
  changelog entry *describing* a swallowed error was flagged as one, along with the pattern
  list itself; the complexity and length findings could point at a line the diff does not
  show, so clicking them did nothing visible; on a test file the longest "function" was
  always the `describe` wrapping it; and nesting was counted differently in braced and
  indented languages — 2-space Python and YAML reported half their real depth and so never
  tripped it at all. Depth is now "levels inside this function" in both, and file size is
  compared against the project's *code* rather than against its documentation. Three more
  since: documentation quoting the code it documents was reported as a duplicate of it, a
  copy whose function was renamed slipped past the duplicate rule, and a diff too large to
  read in full left the findings quietly covering fewer files than the change did.

! **‹ Back in a project menu's drill-down goes back instead of shutting the menu.**
  Found while adding the agent picker beside it: `#ctxMenu` carries three click
  listeners, and stopping propagation never stopped its *siblings* — so the listener
  after the one that handled ‹ Back saw the same click, found the menu reopened, and
  closed it again. *Move to group → ‹ Back* had done this since the drill-down shipped.

## 0.21.0 — 2026-08-21
A first run that explains itself, ⌘P to find any file in a project, and a tool call you
can open to see exactly what ran and what came back. The project overview learned to push
and switch branch, the status bar became yours to arrange, and every dialog is Episko's own.

+ **A guided first run, and a way back to it.** The welcome card opens a picker rather than
  a linear tour: *Quick start* is required, five chapters are optional and remembered one at
  a time, and all of it stays replayable from **Settings › Guide** — a chapter you walk out
  of halfway says *Resume*. Quick start walks the launch the app actually has, makes you
  answer a real permission, and teaches the rail's seven states as a key in the rail's own
  colours. It opens on a genuine first run and never after an update; a release that ships a
  chapter puts a *Show me →* button on its *What's new* entry instead.

+ **Find any file in the project, with ⌘P.** Leave the field empty and it browses the folder
  you are in; type and it finds across the whole project, ranked by the matcher ⌘K already
  uses. **Every row says what has been happening to it** — an amber `M` where git sees a
  change, and the Context card's `✦ ◆ ○` where an agent created, edited or read it. Chips
  narrow the same list to *Changed* or *Touched*. `↵` opens, `⌘↵` reveals, `⌥↵` copies the
  path, `⌫` steps up a folder — and a file git has something to say about opens its diff
  rather than leaving the app.

+ **A tool call opens in a window of its own.** A row on the Tools tab was a name, one
  abbreviated argument and a latency bar. Click it now for the whole command, prompt or
  patch that was submitted and the whole of what came back, beside every other call the
  session still holds. **A call that failed says why on the row itself** — the reason Claude
  Code sends was being dropped on the floor. Calls group under *Just now* / *Last 5 minutes*
  / *Last hour*; Copy takes the call, and each half has its own unlabelled copy button. A
  window rather than an unfolding row, because the inspector is 296px and a diff is 80–120
  columns. None of it is written to disk.

+ **The project overview gets a Repository card.** Where the main checkout stands and the
  five verbs that act on it: the branch, whether it is ahead, behind, diverged or tracking
  nothing, how many files are uncommitted, and ⇣ Pull · ⇡ Push · ⇄ Switch branch ·
  ⑂ Commit graph · ⌥ Branches. **Push fetches first, exactly as pull does** — nothing on
  that pane runs git on a schedule, so without it a push goes out against a stale `behind`
  and comes back as a raw rejection. **⇄ Switch branch** opens the worktree dialog on its
  switch card, so all four of its guards arrive with it.

+ **The status bar carries disk I/O, and Settings › Footer decides what else it carries.**
  I/O was a card costing ~120px of the inspector to show a figure that is not about the
  session you are looking at; the bar now shows today's read and write, and clicking it
  opens the live rates and all three windows at once. There is a switch per segment —
  session count, spend, limits, I/O, launch engine, Shortcuts, the debug console — **each
  showing what it controls in both states**: the chip as it sits on the bar, and what opens
  when you click it. The repo link, the version and What's new have no switch, so the bar
  can never end up empty.

+ **The new-session dialog names the uncommitted files instead of counting them.** "3 files
  uncommitted" left the question you actually walk in with — whose work, and where — until
  after you had started a session on top of it. Each file now appears with what happened to
  it and its own `+/−`, renames showing both names. It costs the same one-or-two git
  processes the count already did.

~ **Every confirmation is Episko's own dialog now, not the operating system's.** Ten
  questions used to pop a Windows task dialog or a macOS sheet: system chrome, the Windows
  ding, and two identical grey buttons in whatever order the platform preferred — so the one
  that deletes a checkout looked exactly like the one that doesn't. The destructive answer is
  red now, prose written in paragraphs is read as paragraphs, ⏎ confirms and Esc cancels. The
  file picker stays native, being the OS's own file browser.

~ **The diff viewer opens as a list of the files, not a wall of every hunk.** One row per
  file — status, path, `+40 −12` — folded, so the first thing you see is what moved. Each row
  carries ↗ to open the file and ⌂ to show it in your file manager.

~ **The Context card says what a row does**, since both its tabs are lists of plain-looking
  rows that are all click targets. **And a call's timing lands on the call it belongs to**:
  pairing a start and end by tool *name* picks the most recent open call so named, which is
  wrong whenever two calls of one tool overlap — routine under parallel subagents.

~ **A new file's lines are counted**, so `+N −M` is never a pair of zeroes beside a tree that
  plainly gained something. `git diff` has nothing to say about a file that was never
  committed, which is why the card read `+0 −0` while the viewer showed `+37` for that very
  same file. Bounded on purpose: an untracked *folder* stays one entry, and a file too large
  or too binary adds nothing rather than a guess.

~ **A resumed workflow keeps its name.** Resuming a run passes a script *path* rather than
  the script, which used to demote the fleet to "Background agents" with its counters wiped.

! **A tool call's output can no longer land on another call's row.** Pairing fell back to the
  tool name whenever the id matched nothing — not only when the payload carried none — so a
  reply whose opening row had aged out closed the oldest *other* open call of that tool and
  stamped its output, latency and failure onto it.

! **The explorer stops showing a project as it was the first time you opened it.** A cache
  *hit* restarted the thirty-second clock, so anyone reopening ⌘P more often than that never
  got a second read. It now also marks the files inside a newly created folder — git
  collapses those into one entry unless asked otherwise, so the newest files in a project
  arrived unmarked and the *Changed* chip filtered them out. And one file now reads as one
  letter: the explorer and the new-session dialog read git's status by opposite rules,
  showing `M` in one against `A` in the other.

! **A session working through the shell no longer reports the branch it launched on.** An
  agent told to prefer Bash creates files with `cat > f` and never calls a write tool, and
  both things that notice a session has moved read either a write's path or a `cwd` that
  Claude Code pins to the launch directory — so the pane sat on `main` while every byte of
  its work went to a worktree it had made itself. A shell command that really wrote now
  counts as a write into the directory it ran in.

! **"Last active" now means the last thing the session did, not the last time its file was
  touched.** It was read off the transcript's mtime, and Claude appends untimestamped
  bookkeeping records whenever a session starts or goes away — so every conversation open
  when a machine shut down was stamped with the shutdown, to the second. Half of this
  machine's 352 transcripts were wrong by more than ten minutes and some by weeks. It fixes
  the dormant rows, History's ordering and buckets, and the day a session is filed under in
  the Trail.

! **Windows: the tray menu no longer stops updating after a day**, and the log no longer
  fills with a warning that says nothing went wrong. Each session row's coloured status image
  minted a fresh Windows bitmap on every rebuild without ever releasing it, so a long-lived
  instance hit the 10,000-handle limit — after which the menu froze at whatever it last drew
  and the app logged `The operation completed successfully.` twice a second for hours. Fixed
  in a patched build of the menu library, reported upstream.

! **The working-set card stops arguing with itself.** A folder whose only change was one new
  file read `+0 −0`, `0 files` and — a line below — a `1 new` chip: three figures for one
  file. It states the set once now (`9 files · 2 new`), and a tree with nothing deleted no
  longer hands the whole churn bar to its red half.

! **A Claude Code self-update no longer reads as 300 MiB of agent churn.** Claude Code writes
  a whole new ~290 MiB binary inside a session Episko launched, so the kernel charged those
  bytes to a `claude` process and a day's work looked like thirty times what it really did.
  The update's own size now comes back out of the figure and the rate beside it; only bytes a
  new binary on disk accounts for are ever discounted.

! **A finished fleet's badge stands down instead of haunting the row.** A `SubagentStop` can
  genuinely never arrive — an interrupted workflow's agents, a turn the API killed — so one
  missed event left a pane reading "2/8 ◑" hours after everything had completed.

! **Seven ⌘K rows did nothing when you clicked them.** *Add a project folder*, *Open a
  terminal*, *Reveal the current folder*, *Change the sidebar sort order*, both panel toggles
  and *Toggle the theme* were wired to the palette's placeholder handlers, which the table
  copied when the module loaded.

! **A push Episko refuses now hands over a command that works.** A branch with commits on
  both sides was declined with `git pull --ff-only && git push`, which cannot fast-forward a
  branch that has moved on locally. A branch merely behind with nothing of its own now
  answers "nothing to push" rather than predicting a rejection that could never happen.

! **Smaller repairs.** The header's glyphs sit on the middle of their buttons. A symlinked
  folder in a non-repo project is no longer listed as a file. The explorer's "some files not
  shown" warning no longer fires for a project that fits exactly, nor stays silent for one
  that genuinely doesn't. Hiding *Session count* no longer leaves the status bar opening with
  a stray divider. A tool answering with a JSON list no longer reads as *(nothing returned)*.

## 0.20.0 — 2026-08-14
A session that wants you lights up its own row, the "your turn" badge lets go of the
ones you have opened, and the sidebar says which project dashboard is on screen.

+ **A recent row in the ▶ Run picker can be forgotten.** Hover it for the ✕, or press ⇧⌫.
  The task drops back into its own source group below (the confirmation says which file),
  and running it again earns its place back. ⌘K's Recent group reads the same history.

+ **A session that starts wanting you lights up its sidebar row** in that state's own
  colour, fading over a few seconds: a turn ending, a turn the API killed, a permission,
  a run going red.

~ **The "your turn" badge queues newest first, and opening a session takes it out** of the
  badge, the tray title and the palette's *Needs you*. A blocking permission stays, since
  looking at one is not answering it. **Settings › Sessions › When a session wants you**
  sets the duration and switches off any of it, with a preview to pick the duration by eye.

! **The new-session dialog stops resizing after it opens.** Its lists arrive in three waves
  and the box was sized by whatever was in it, so *Start session here* moved out from under
  a pointer already travelling towards it. The height is fixed now and the list scrolls; a
  repo with no worktrees says so under the *Worktrees* heading, which used to vanish with
  the skeletons.

! **The sidebar shows which project dashboard you are looking at.** Opening one left every
  row unselected, and collapsed to the rail nothing said which project was on screen. The
  project's header now carries the same selection a session row does, and its rail button
  lights the same way; a repo split across its checkouts marks the project's own row.

## 0.19.0 — 2026-08-10
The inspector stops listing tool calls and starts listing files — what the agent
created, edited and read, each one a click away from opening.

+ **The inspector tells you which files a session has been into, and opens them.** Where
  the activity panel listed the last eight tool calls — on a busy turn about forty seconds
  of history, most of it `Bash` — there is now a set of *files*, grouped by what the agent
  did to each one: **Created**, **Edited**, **Read**. One row per file rather than one per
  call, newest first, kept for the whole conversation instead of scrolling away, with a
  `×3` when it has been back. **Click a row and the file opens; click its ⌂ and your file
  manager shows it.** A file outside the session's own folder — a config in your home
  directory, a dependency, another checkout — is marked and shows where it actually lives,
  because that is the one case where the folder matters more than the filename. Reading
  what an agent is doing to your tree no longer means reading the terminal.

~ **Everything that touched no file is one line now.** `Bash ×47` says what forty-seven
  `Bash` rows were telling you, and it is what buys the room the filenames needed. Nothing
  is lost: the old timeline, latency bars and all, is a click away under the card's
  `Tools` tab. What Bash itself did to the tree is left to the working-set card above,
  which reads git and therefore knows.

## 0.18.0 — 2026-08-10
Every shortcut is yours to rebind or switch off, a session whose agents are still
working stops claiming your turn, and the disk-I/O box explains its own gigabyte.

+ **Every keyboard shortcut can be changed.** Settings › Keys lists the fourteen the app
  dispatches, each recording the chord you actually press rather than asking you to
  assemble one from a modifier menu. Taking a chord somebody else had works, and the row it
  came from says so and reads *Off*. ⊘ switches any single shortcut off on its own,
  with ⟲ beside it to put it back. Binding a single digit carves it out of ⌘1–9 and
  leaves the other eight. Only
  what you changed is stored, so a default improved in a later release still reaches you.
  The footer's ⌘ Shortcuts sheet, the palette's hints and the sidebar's button labels all
  read the same table now, so none of them can go on advertising a chord you replaced.

+ **…or switched off, one at a time or all at once.** ⊘ on a row turns that shortcut off
  and leaves every other alone; the switch at the top of the tab hands the whole keyboard
  back to the agents in your panes, for the sessions where ⌘K, ⌘B and ⌘T are theirs and
  turning off fourteen rows one at a time is a chore rather than a setting. A row that is
  off reads *Off* in a dashed cell and is named in the line above the list, so which
  shortcuts will not fire is answerable by scanning rather than by reading fourteen
  chords. Nothing is
  lost, since every chord is kept and comes back exactly as it was, and nothing you need to
  undo it is behind a shortcut: Esc still backs out of whatever is open, a terminal keeps
  its own copy/paste, and every shortcut is a button somewhere. The cheat sheet says it is
  off rather than going quietly empty.

~ **Reveal this folder moved to ⌘⇧⏎.** Plain ⌘⏎ is the run picker's pin, and the two were
  a keypress apart on the same key. Rebind it if you preferred it where it was.

! **A shifted shortcut no longer depends on where it was written.** ⌘⇧B and ⌘B were told
  apart only by ⌘⇧B's branch sitting higher up the handler; a shifted chord added below
  its unshifted twin would silently never have fired. Matching is exact now.

+ **A session whose agents are still working no longer says "your turn".** The `Workflow`
  tool hands back a run id in about two seconds, so the turn ends while its fleet runs on,
  and for the twenty minutes that followed, the sidebar showed a green ✓, the header
  counted the session among the ones waiting on you, and the only trace of thirteen live
  agents was a `1 subagent` chip. Such a session now reads `◐ 13 agents working`, carries
  a `12/13` tally on its row and its own glyph in the tray, drops out of the *your turn*
  count, and gets a card in the inspector naming the run, what it is for and the phases it
  declared. None of that costs a byte of disk or a poll: the name comes out of the
  `Workflow` call itself, the counts off the subagent hooks Episko already receives. A
  session started outside Episko is unchanged, since it runs without the instrumentation,
  so nothing reports its agents either way.

+ **The disk-I/O box explains itself.** A day of agents reads as a gigabyte written, which
  looks like a bug and isn't, so the `i` on the box now says why: Claude Code fsyncs its
  transcript after every message and each flush commits whole blocks (~32× the
  transcript's own growth), page-cache hits never reach the disk, and an exited child's
  bytes are never added to its parent, so the `git` and `ripgrep` work under an agent is
  invisible here no matter how the process tree is walked.

! **The usage-limit forecast stops crying wolf.** It read the last half-hour as your pace
  for the rest of the window, so a burst got extrapolated across hours that never
  happened, once projecting 127% on a window that finished at 47%. It is now capped at
  the pace the window has actually sustained: across the windows the app has logged, the
  typical miss drops by a third and the worst overshoot by more than half, and no window's
  forecast got worse. A steady burn is untouched, so one genuinely heading for the cap
  still goes red as early as it ever did. *Burn rate* on the Usage card now shows the pace
  the projection is built on.

! **The I/O figures were labelled in the wrong units.** They all divide by 1024, so they
  were always KiB, MiB and GiB, so the old labels understated what you were reading by up to
  7.4%. Fixed in the resource box and in History's transcript sizes; the rate column grew
  to fit and can no longer wrap.

! **A password typed into a pane on Windows arrives whole.** ConPTY re-synthesizes typed
  bytes as console key events, and for many characters (`§ ° ± – — " ✓`, and the no-break
  space a passphrase copied out of a document carries) it uses an Alt+numpad sequence,
  where the character rides on the key-*up* record, which `getpass`, and every other CRT
  hidden-prompt reader, ignores. 54 of 86 sampled non-ASCII characters never reached the
  secret and nothing said so: gpg reported `Bad session key`, which is also what it says
  for a genuinely wrong passphrase. Episko now answers ConPTY with key records, as Windows
  Terminal does. ASCII, `^C`, arrows and pastes go down the pipe byte for byte as before,
  and nothing changes on macOS.

! **One checkout, one worktree row.** `❯ Terminal` opens a shell wherever the pane on
  stage is running, so opening one while a task pane held the stage started it in that
  task's own folder, and a VS Code task routinely declares one (`00_scripts/clone_db`). The
  sidebar grouped panes by the folder they run in, so that shell became a checkout of its
  own: two headers, the same branch on both, a session each. Any folder inside a checkout
  Episko knows about now groups with that checkout, whatever put the pane there, so the
  shell sits under the branch it is actually on, and a run group whose steps declare
  different folders can no longer be split across headers either.

## 0.17.0 — 2026-08-07
The fleet can finally reach you from another window, and a project's dashboard does
the routine half of git — and its slowest read — without making you wait for it.

+ **Episko can now reach you from another window.** Every signal it had until now was
  visual — the sidebar glyph, the attention badge, the tray — and all three need the
  window in front of you, which is the opposite of why you run six agents at once. A
  blocked permission was the worst of it: Claude stopped, doing nothing, until you
  happened to look. **Settings › Sounds** gives ten moments a noise — a permission, your
  turn, a failed turn, a run passing or failing, a usage-limit mark, a session starting
  or ending — each with its own sound from a palette of ten, a master volume, and an
  *only when Episko is in the background* mode. Every button in the pane plays what it
  does, because a list of names is unusable until you have heard one.
  Three of the ten start switched off (a tool call failing, a session ending, a session
  launching): they fire on routine activity, and a set of alerts you learn to ignore
  makes the permission chime worthless too. For the same reason a burst is one sound,
  not six — the same moment genuinely reaches the app twice, and a fleet moving together
  is still one moment — except that a *more urgent* event always cuts through, so a
  permission landing right after a "your turn" is never the one that gets swallowed.

+ **⇣ Pull on the project dashboard** — fast-forward a repo's main checkout without
  opening a session or a shell for it. It *fetches first*, always: nothing on a dashboard
  runs git on a schedule, so the ahead/behind it knows is as old as the last fetch, and a
  pull that trusted it would report "already up to date" without ever reaching the remote.
  The subtitle says which number it is reading and how old that number is. Everything
  unsafe stays refused: the pull is `--ff-only`, and a diverged branch or one tracking no
  upstream hands you a prefilled terminal with the command that *would* work. A pull that
  landed re-reads the whole pane — including a colleague's `.episko/digest.md` and notes,
  which is most of the reason to pull from here.

! **The dashboard's GitHub card arrives seconds sooner, and says it is coming.** Its
  `gh` calls were fired *after* the local reads finished — so the network could not start
  until a scan of every transcript on the machine had completed, for a card that has
  nothing to do with any of them. They now start first, the three `gh` calls run at once
  instead of one after another (1.7–2.3s of them became 0.7–1.0s), and the cards are no
  longer hidden behind the rest of the load, so an answer that arrives early is shown
  early. The GitHub half also gets a skeleton of its own during the wait: one generic
  placeholder used to stand in for up to four cards, which read as nothing being there
  rather than as something being on its way.

## 0.16.0 — 2026-08-07
The branches nobody will touch again get a broom, switching branch waits only for
work actually in flight, and the projects you are working in keep their checkouts
on screen.

+ **A Branches view, and the cleanup that goes with it.** A project's dashboard now
  opens a full-screen table of every branch worth deleting — merged into the trunk,
  orphaned by a deleted remote branch, or shipped in a pull request — with the checkout
  each one holds, who wrote its last commit, and where it stands. Tick what should go
  and it goes; a branch whose worktree is dirty, locked or has a session running is
  shown with the reason rather than quietly missing. Episko runs git's *safe* delete,
  and the one exception is spelled out on the row: a squash-merged branch is contained
  in nothing, so only its merged pull request can vouch for it. Every deleted branch
  comes back with the sha that restores it.
+ **Branches on the remote can be cleaned up too**, under the same roof and a narrower
  rule: only what is provably in the trunk or provably merged, never a force, never the
  default branch, and never a ref that moved since the list was read.

+ **Switch branch… is on the ⌂ header's right-click menu**, next to the checkout's other
  verbs. It was reachable only by opening the worktree dialog and finding the repo row
  first — three steps from the thing you were already pointing at. The row is the repo's
  own folder only (a worktree keeps its branch, which is what a worktree is for) and says
  before the click what it will cost: which sessions stay open, or which are still
  working and worth waiting for.

+ **You can switch the folder to a branch that only exists on a remote** — a colleague's
  work, or your own from another machine. It cuts a local branch set to track the remote
  one, so `git push` and `git pull` there take no arguments afterwards, and the card says
  so before you commit to it. Previously the picker listed local branches only, and a
  branch you could plainly see in the same dialog's *Remote branches* group was reachable
  only through a terminal.

+ Settings › Worktrees can exempt the projects you are already working in from the
  hover-reveal: with *Keep them listed in projects with a session* on, a project with a
  pane open in any of its checkouts keeps its idle ones on screen — that is the moment
  the sibling worktree is the next thing you launch into, and hovering for it every time
  is a toll. Projects with nothing running still collapse, so the rail's length still
  tracks what you are doing. Off by default, and the preview shows both halves at once.

~ **The new-session dialog says more about a branch and asks less of you.** A
  remote-only branch shows how far it is from the trunk and whose commit is on the end
  of it, for the row you are on. Which branch counts as "the trunk" is now a per-project
  choice rather than always whatever HEAD happens to sit on — so a repo parked on a
  feature branch stops calling half its history merged.

~ **An open session no longer blocks switching the repo folder's branch — work in
  flight does.** *Switch branch…* refused whenever any pane lived in the folder, which
  made it unreachable in exactly the case it exists for: a root you keep an agent parked
  in. Closing a conversation you wanted to keep, to change what HEAD points at, was the
  only way out. Now the question is whether anything is actually running: an agent
  mid-turn (or holding a permission) blocks, a task blocks until it exits, and a
  terminal pane never does — it is the prompt you would type `git switch` into. When
  something does block, the card names it and offers a jump to it instead of "close it
  first"; when nothing does, the sessions that stay open are named too, along with the
  branch their next turn will land on. A dirty tree still gets a terminal rather than a
  silent carry-across.

! ⌘⇧B / ⌘⇧T prefill a task's inputs like every other run surface — the dialog opens only for an input that has no answer anywhere
! The footer's usage, spend and attention popovers no longer swallow a click when telemetry repaints them mid-press

## 0.15.0 — 2026-08-05
Task chains fold into one row, projects into your own headings, a reload hands every
pane back — and a big fleet stops paying for what nobody is looking at.

! **A big fleet no longer silently drops old terminals onto the slow renderer.** Every
  pane held a WebGL context for the life of the pane, and webviews cap a page at 16
  live contexts — one pane past that and the browser starts evicting the *oldest*,
  exactly the long-lived sessions you keep returning to, permanently downgrading them
  to DOM rendering with no error anywhere. Contexts now come from a small pool over
  the recently-viewed panes, so the cliff is unreachable however many panes exist,
  switching between the panes you actually work in stops paying a renderer rebuild
  each time — and a context lost anyway logs itself to the 🐞 console and heals the
  next time the pane is activated.
~ **A burst of telemetry costs one repaint, not one per event.** Every hook and
  statusLine used to trigger a full render of every surface, and N busy agents
  multiplied that into a constant main-thread load that grew with the fleet. Renders
  now coalesce to at most one paint per animation frame; the 🐞 console counts paints
  beside received events, so the batching is visible while the app runs.
! **Ended sessions stop taxing the app forever.** An ended session's pane now releases
  its 8000-line scrollback once it leaves the stage — the final screen stays, and
  History reopens the full transcript from disk — and panes whose process has exited
  drop out of the 4-second branch poll. The quit dialog also stops counting a finished
  task as "still running".
! **A reload no longer loses your panes — they come back, scrollback included.** A
  webview reload left every `claude` process running with nothing on screen attached
  to it, and then offered the orphans back as dormant rows with *Resume* enabled — a
  second `--resume` against a transcript its live process still owns, which silently
  interleaves both conversations into one file. Two halves fix it: the sidebar and
  History now ask the backend which PTYs it actually holds, so a live orphan can
  never read as resumable; and startup rebuilds a pane for each one, replaying the
  recent output the backend now retains per session, so the conversation is simply
  on screen again where it was.
! **Opening the working set no longer costs a git process per untracked file.** Each
  untracked file entered the peek's patch through its own `git diff --no-index` — up to
  300 processes back to back on one click, each allocating a console on Windows, which
  is exactly the creation storm behind the occasional `git.exe` `0xc0000142` dialog.
  The cap is now 25, and the viewer's existing truncation note covers the rest — nobody
  reads 300 untracked files in a peek.
~ **The statusLine ticks every 10 seconds instead of every 3.** The tick is the idle
  cadence only — an active session's statusLine already re-runs on its own events — and
  on Windows each tick costs a Git Bash, a curl and a console, per session, on or off
  screen, forever. Nothing it carries (model, context %, cost, duration, rate limits)
  moves faster than minutes while a session sits idle, so this is the same figures at a
  third of the process churn.

+ **A task chain is one row, and it opens into a tiled stage.** A `dependsOn` launch
  still runs one pane per step — an exit code per step is what the phase glyphs are —
  but the sidebar now folds the steps into a single row carrying the worst step's
  status, so a failed build reads as a failed chain even when a later step never ran.
  Clicking the row tiles every step on the stage at once, and closing one tile focuses
  the next in the chain rather than abandoning the rest.
+ **Projects can be grouped, and a group folds away.** Name a set of projects — *Work*,
  *Side* — and collapse it to a single line when you are not in it. Right-click a project
  for *Add to group…*, or drag it onto a group the way you already drag one to reorder;
  right-click the group's own heading to rename, fold, or delete it. A group has no
  order of its own: it sits where its first project sits, so the sort you picked still
  decides the rail and dragging a project takes its group with it.
+ **A folded group still says when something in it needs you.** The heading carries the
  status glyph of the most urgent session it is hiding and a dot for uncommitted changes,
  because a tidy-up that could bury a session waiting on a permission would be a trap.
  ⌘1–9 still reaches into a folded group, and taking a session in one onto the stage
  unfolds it rather than leaving the rail with nothing selected.
! **Tasks now get the PATH your own terminal has.** A login shell reads `~/.zshrc` only
  when it is *interactive*, and that is where nvm, pnpm, mise and Homebrew's `shellenv`
  actually live — so a `justfile` could report no tasks at all, and a task that worked in
  your terminal could die in Episko on *command not found*. The PATH is now harvested
  from an interactive login shell instead.
! **Windows: npm scripts launch.** Windows starts real executables and nothing else, so
  every `package.json` script — a `.cmd` shim, not a program — failed to start. Scripts
  are now resolved the way the shell would and routed through `cmd.exe`.
! **A VS Code compound task can run.** A `tasks.json` entry with no `command` but a
  `dependsOn` list — usually exactly the one `isDefault` marks as the build — was blocked
  as "no command" instead of running the steps it names.

~ **Windows: a session no longer launches a PowerShell for every hook.** Each lifecycle
  event — every tool call, every turn, every notification — used to start a whole
  PowerShell just to reach `curl`, about 220ms and a second process each time, per
  session. Claude Code can now be handed the command and its arguments directly, with no
  shell in between, so a hook is one short-lived `curl` and nothing else. The statusLine
  still needs a shell and is unchanged.
! **The branch shown beside a session cost two `git` processes a session, every four
  seconds.** With a few sessions open that was a git launched roughly twice a second to
  re-read a file that hadn't changed — enough, on Windows, where starting a process is
  the expensive part, to be a real share of what the machine was doing. It reads `.git`
  directly now, like the worktree roster beside it already did. Nothing on screen
  changes.
+ **Running a task that takes parameters no longer costs a dialog.** *Run* now starts it
  with what it already knows — the values you gave last time, or the definition's own
  defaults — and a `⋯` button beside the row (⌥⏎, or *⋯ Parameters* on a finished run)
  is there for the times you want to change them. The row's tooltip shows the command as
  it will actually run, so nothing is filled in behind your back, and the prompt still
  opens by itself when a value genuinely has nowhere to come from.
! **A `just` recipe taking `*args` stops asking for them.** A `*name` parameter takes
  zero or more arguments, so `just saas-start` is a complete command — but it was read as
  a required value and put a prompt in front of every run. `+name`, which does want at
  least one, is unchanged. Such a recipe can also now be a run-on-stop rule.
! **The parameter prompt looks like the rest of the app.** Its Cancel button was drawing
  as a raw platform button, and the pair sat flush against the field above them.

~ **The menu-bar menu shows status in colour, and groups sessions by project.** Every
  row used to be one long string — glyph, project, branch and status — and a menu item's
  text is always drawn in the menu's own colour, so `◆` (waiting on you) and `✕` (the
  turn died) arrived the same grey as *Quit*: the two states you open that menu for were
  the two it could not show. The double spaces meant to line the columns up did nothing
  either, the menu font being proportional. Each session now carries its status as a
  real coloured icon in the sidebar's own vocabulary — amber ●, green ✓, pink ◆, red ✕,
  hollow ○ idle — under a heading naming its project, so the row itself is just the
  branch. The colours are read from the app's stylesheet rather than restated, so they
  cannot drift from the sidebar's.

! **Today's disk figure is today's, rather than last night's arriving late.** The daily
  I/O rollup credited a reading to the day the *poll* happened, and the poll only runs
  while a session is on stage — so a stretch with the dashboard up, or the window in the
  background, went unsampled and the next reading dropped the whole gap on whichever day
  it landed in. Across a midnight that meant a full evening of churn appearing as a
  morning's work: 530MB reported on a day that had done about 25MB, while the evening
  that earned it showed 54MB. An increment measured across a boundary is now spread over
  the days it actually covers, and a minute-by-minute heartbeat keeps the window short
  even with nothing on stage. The heartbeat reads only the counters — no `git` call
  beside it, and no more writing than before, because a disk meter that churns the disk
  is measuring itself.
~ **The last recurring `git` process is gone.** The pane on stage re-ran a private
  `git status` every 4 seconds to refresh the inspector's working-set numbers — the
  only subprocess the app still spawned on a timer — re-learning what the stale-driven
  dirty poll already reads for every folder at once. The inspector now picks its
  numbers up from that shared read: an agent's edits still land on the next tick, and
  changes made behind Episko's back (your editor, a build) surface within the sweep's
  15 seconds instead of 4 — the same trade the sidebar's dirty dot has always made.
! **A running task no longer books its disk reads again on every poll.** The app-wide
  I/O total kept a session's bytes past its exit by "retiring" any sampled pid it no
  longer recognised — but it recognised pids by the list that exists to tell *claude*
  processes apart from external ones, which shells and tasks never join. So a live test
  run or terminal pane read as freshly exited on every 4-second poll, and its whole
  cumulative counter was banked again each time: one vitest run could inflate a day's
  read figure by two orders of magnitude. Retirement now keys on the actual pane
  roster, so a pane's bytes are banked exactly once, when it closes. Days recorded
  before this fix overstate reads badly — there is no way to repair them after the
  fact, so trust the figure from the first fixed day on.

! **Starting an agent on an issue now actually claims it.** *Claim & start* has never
  written anything to GitHub. The call was one argument short, and a call that is one
  argument short is not a partial call — it is no call at all, so no assignee, no label
  and no comment have landed since the feature shipped, behind a toast that cheerfully
  said *Started on #232*. Handing the issue back when the agent stops was broken the same
  way and even quieter. Both write what they say they will now, and a claim that only
  half lands says so on screen instead of in a log nobody opens.
! **A dispatched prompt is sent, rather than left sitting in the box.** The Enter that
  submits it travelled in the same keystroke burst as the prompt itself — and Claude
  reads a burst as a *paste*, where a carriage return is a new line, not a send. So the
  agent you started was still waiting for you to press Enter, which is the one thing the
  button exists to spare you.
~ **The dispatch sheet no longer promises a worktree it does not make**, and *push the
  branch now* is gone with it. Nothing ever implemented that switch — there was no branch
  to push and the command never took the argument — and a control that cannot act is
  worse than one that is missing, because flipping it reads as a decision taken.
~ **The disk-I/O total looks like something you can click, and says why clicking it
  sometimes changes nothing.** The row cycles three windows — today, this run, everything
  recorded — but it was pixel-identical to the two static rows above it until you happened
  to hover, so there was nothing to suggest it did anything. It now carries a `⟳`. And on
  a machine's first day all three windows genuinely read the same, because the only day
  recorded *is* today and all of it *was* this run: correct, and indistinguishable from a
  dead button, so the row now says so in a line that disappears the moment they diverge.
! **"Everything recorded" no longer claims zero on a machine that has recorded nothing.**
  An empty rollup rendered as `0 B read · 0 B written`, which says the disk sat idle
  rather than that nothing was kept — the distinction the per-project spend strip already
  makes with a dash. It reads *not recorded* now.
! **Removing a worktree on Windows no longer half-works.** `git worktree remove` deletes
  the checkout folder *before* it unregisters the worktree, and carries on past a failed
  delete — so on Windows, where a folder any process holds open cannot be deleted, a
  removal would leave the worktree gone from git with its directory still on disk.
  Episko read that as "nothing happened" and offered `git worktree remove --force`, the
  one command that could no longer work: *fatal: is not a working tree*. It now asks
  whether the worktree is still registered rather than guessing from the folder, and the
  common cause is gone too — removing a checkout from a session waits for that session's
  process to actually die, instead of deleting the folder it is still sitting in.
+ **When a folder won't delete, Episko says who is holding it.** Processes it started are
  cleared without asking; anything else — an editor, a dev server, a terminal you left
  open — is listed by name, with the choice to terminate them and retry or leave the
  folder alone. Read-only files, which nothing is holding at all, are simply cleared.

## 0.14.0 — 2026-08-03
A day's work becomes something the team can read, and the app gets quieter underneath.

+ **The project dashboard says when it is still reading.** Opening a project costs a
  scan of every transcript on the machine, three git calls and — on a GitHub repo — two
  more `gh` calls after those, and none of it used to show. The strip led with a
  confident row of zeros, the aside was simply short a card or two, and a folder still
  being read looked exactly like a folder with nothing in it. Every wait now draws the
  shape of what is coming: the strip, the timeline, the aside's cards, and the issues
  card that arrives last. A day whose sentence is still being written says *writing*
  beside the plain headline it already has, rather than hiding a line you can read to
  promise a better one.
! **Every project in the sidebar opens its dashboard, not just the ones with a session
  running.** A folder Episko knew about only from a session in another terminal, only
  from past sessions, or from a worktree whose session had ended simply did not respond
  to the click — with nothing greyed out to say why, because the header was built without
  the handler rather than with a disabled one. A worktree's header now opens its
  *project's* dashboard, too: keyed to the checkout it matched no sessions at all, so the
  timeline showed commits nobody appeared to have worked on. Checkouts are a card inside
  the project, which is where they belong.
! **Clicking a session from the project dashboard opens it.** Picking an external or a
  restorable session while the dashboard was on screen changed the header, the inspector
  and the accent colour but left the dashboard itself sitting on top of the transcript it
  had just loaded, so the click read as recolouring the page. Leaving a dashboard you had
  collapsed to its icon rail (⌘I) also carried the rail onto the next session, where it
  held the wrong buttons — and closing the dashboard with nothing else running left a
  blank stage instead of the "no sessions" card. All three were the same missing
  handover: what takes the stage now says so in one place, and everything else steps
  aside.
! **The dashboard no longer shows the last project's answers under the new project's
  name.** Clicking from one project to another kept the previous one's tier for a beat,
  so a repository could flash *not a repo* — losing the worktree and commit-graph verbs
  with it — and a GitHub project's issues could appear briefly under a folder that has
  none.
+ **A day now gets two sentences: yours, and the project's.** The one on the timeline is
  still your day — your sessions, your spend. Above it, on days more than one person
  committed, sits a second line describing what the *project* did, written from the
  commits and pull requests alone. A release tagged by a bot doesn't make a day a team
  day, and on a day you worked alone the box is absent rather than repeating the line
  beneath it.
+ **The shared work log can be found, and it holds the right half.** The project's line
  can be written to `.episko/digest.md` and committed, so everyone who pulls gets the
  same account instead of re-deriving — and paying for — their own; on a team repo that
  makes it cheaper than a summary per person, not dearer. Nothing in the app offered it
  before: the timeline now says so at its foot once there is something to share, and the
  inspector carries *Share the work log…* beside the other project verbs.
+ **↗ Jump to its terminal works on Windows.** Clicking an external session used to
  answer *"focusing external sessions isn't supported on Windows yet"*; it now brings
  the hosting window forward — Windows Terminal, VS Code, or a plain console alike. With
  several windows of one app open it picks the one running that session rather than
  whichever was last in front. macOS still lands on the exact tab; Windows has no tty to
  aim at, so it lands on the window.
~ **Your own half never reaches a file.** It was one sentence blending both, which meant
  a committed line was whoever generated it last describing the part of the day they
  personally saw — and your session titles and daily spend went into a file that gets
  pushed. Your line now stays in Episko's own cache.
~ **A work log already in the repo is contributed to without asking.** Creating a
  committable file in your repo still needs an explicit yes; adding your days to one a
  colleague has already committed does not, or the file quietly becomes one person's
  diary.
! ***What's new* shows its formatting instead of its asterisks.** Emphasis rendered as
  literal `*` and `**` throughout the release notes — every italic in the file, and any
  entry that put an italic inside a bold phrase, which came out with no bold either. The
  one-line summary at the top of each release was rendered as plain text as well.
! ***What's new* no longer opens on a blank "next release".** Cutting a release leaves an
  empty section behind for the next one, and every build shipped with that section
  showing in the sidebar — a row that opened on a heading, "not released yet", and
  nothing else.
~ **The generated-by-a-model mark reads as a mark, not as the last word of the
  sentence.** In the shared box it sits in the box's own bottom-right corner instead of
  trailing the text wherever it happened to wrap.
~ **The dashboard's right-hand column gets more room and takes a share of a wide
  window.** Issues, checkouts and notes all put a title next to a number, and at a fixed
  width every one of them was cut short while the timeline beside them — one capped
  sentence per row — took the whole of any extra space.
~ **Every action in the project inspector says what it does.** Four of them carried a
  label and nothing else while the rest had a line underneath, so the list read as two
  kinds of thing.
! **Removing a worktree that is already gone says so up front.** A checkout merged and
  deleted outside Episko still asked the full "the folder goes, its branch is deleted"
  warning, and only after you clicked through did it report that the folder had been gone
  all along. It now offers to prune git's leftover record of it instead, and says plainly
  that nothing is lost.
! **The hover bar of checkouts appears on projects with nothing running.** Resting on a
  project revealed its idle worktrees only if something was already running in that repo —
  and closing the last session made the rows disappear again. Episko now knows a
  project's checkouts whether or not it is busy, which is exactly when you want to start
  one.
! **A permission decision can no longer be swallowed by a repaint.** The inspector was
  rebuilt on every telemetry event — several times a second with a few agents running —
  so a click on *Allow* that happened to span one of those rebuilds landed on nothing,
  leaving the session waiting on an answer you had already given. The panel now repaints
  only when something on it changed. The collapsed project rail is the same fix.
~ **Episko writes to disk far less while it is just running.** Three records were
  persisted on every status update from every session — roughly once a second on a busy
  fleet, mostly rewriting bytes that hadn't changed, one of them 25× larger than the
  figure it accompanied. The day's spend is still saved the instant it changes; the
  breakdowns behind it are saved on a timer and flushed when you quit. Daily records are
  also capped now instead of growing forever.
+ **The day's spend opens.** *today $x.xx* in the status bar is now a button, like the
  limits beside it: it shows what the day cost, split by project and by session, and
  clicking a session that is still running jumps to it. Whatever the split can't account
  for is a row of its own rather than quietly missing, so the popover can never read
  lower than the segment that opened it.
~ **The inspector's read/written figure says which window it covers, and defaults to
  today.** It was labelled *total* while showing neither a daily nor a lifetime number:
  the processes' own counters, which start again every time Episko does. Episko now keeps
  a daily record, and the row cycles today → this run → everything recorded.
~ **One ＋ on the project dashboard, not two.** *New session* and *New worktree session…*
  sat one above the other, so picking the right row meant knowing whether the folder was
  a repo — which is what the dialog asks about anyway. *New session* now opens that
  dialog, exactly as ＋ Session in the header already did, and starts straight away in a
  folder that has no branches to choose between.
! **The dashboard's buttons stop flickering under the pointer.** ▶ Start and everything
  beside it pulsed between their hover and resting colours while the mouse sat still on
  them — the whole pane was rebuilt on every telemetry event, so with a few agents
  running the button was destroyed and recreated several times a second. The same rebuild
  emptied the note box while you were typing in it. Both stop: the dashboard now repaints
  only what actually changed, which on a quiet minute is nothing.
! **Starting an agent on an issue works, and the claim gets written.** Every dispatch from
  the dashboard reported *Could not start a session* — while starting one. The pane was
  there and the agent was idle in it: what never arrived was the prompt naming the issue,
  and the claim that tells a colleague somebody has this one. Dispatching a note had the
  same hole, and consumed the note on the way through.
! **A project's day summaries appear straight away.** Every past day's sentence was
  already on disk from the first time you looked, but the timeline asked for today's
  first — and today is the one day that has to be re-written, so a week of summaries
  paid for days ago waited behind one live model call, and behind the full 45-second
  timeout when that call wedged. The days that cost nothing now fill immediately and
  today's arrives when it arrives.
! **Opening a second project while the first is still summarising no longer leaves it
  blank.** The request was dropped rather than queued, so that project showed its plain
  headlines for the whole visit even though every sentence was cached. A summary that
  lands after you have moved on also no longer files itself under the project you moved
  to.
! **A repo cloned through an SSH host alias is on GitHub after all.** Two GitHub accounts
  on one machine means an `~/.ssh/config` entry per identity — `github.com-work` pointing
  at `github.com` — and that alias, not the hostname, is what the remote URL carries. The
  dashboard read the name literally, decided the project was hosted somewhere it had
  never heard of, and hid issues, pull requests and claims behind a card explaining that
  the remote wasn't GitHub. `gh` had been resolving those aliases all along.

## 0.13.7 — 2026-08-01
The project dashboard stops being a page you can only read.

~ **The stage header's buttons work on a project dashboard.** ◷ History, ❯ Terminal and
  ▶ Run were greyed out there and ＋ Session opened ⌘K to ask which project — while the
  project's name sat in the header beside them. All four now act on the project on
  screen: History opens scoped to it, Terminal and Run start in its root, and ＋ Session
  opens the same new-session dialog you get from one of its sessions. ⌘T, ⌘⇧R, ⌘⇧H and
  ⌘⏎ follow.

## 0.13.6 — 2026-08-01
Housekeeping on the surfaces 0.13 added, plus two in History.

! **The project dashboard's top strip reads as five figures again.** It was printing
  the raw markup of its own commit sparkline as text, and stacking the five tiles into
  a column one per row instead of laying them across. Two separate faults that arrived
  looking like one.
! **⌘K's project swatches lost the grey dot beside them.** Every coloured square in the
  list had a second, larger circle spilling out of its corner — a switch knob it had
  inherited from an unrelated control that happened to share its name.
! **The stage header runs the full width of the window.** The title, ◷ History,
  ❯ Terminal, ▶ Run and ＋ Session had to share the space left over beside the
  inspector; the inspector now starts below the header instead of beside it, which is
  where it was always acting from anyway.
! **The *Reveal idle checkouts on hover* switch sits beside its label**, not on its own
  line underneath it, matching every other switch in Settings.
! **⌘I on a project dashboard collapses the inspector to its 44px rail.** It was
  documented and drawn that way but the panel never actually narrowed, so the rail was
  a row of glyphs adrift in a full-width empty panel.
! **The macOS traffic lights have room to breathe.** The Episko logo sat close enough to
  them to read as a fourth button in the row.
! **History no longer lists Episko's own summariser.** The one-line summary the Trail
  writes for each day is a real Claude session, so it left a transcript behind — and
  History, which reads every transcript on the machine, listed all of them. Dozens of
  identical rows reading "Below is a factual record of one day of…", crowding out the
  conversations you were looking for.
! **A transcript with nothing to preview says so in a box, not over the whole dialog.**
  Picking a session that turned out to be tool calls only replaced the entire list with
  one centred sentence, which read as the dialog breaking rather than as an answer.

## 0.13.5 — 2026-08-01
Two things 0.13.0 shipped that had never been clicked.

! **Clicking a project opens its dashboard.** It did nothing at all in 0.13.0 — the
  header carried the right attribute and the handler had the right branch, but the
  attribute was missing from the delegated click selector, so the branch was
  unreachable and the whole feature was dead on arrival.
! **The sidebar shows a hairline filling under a project while it counts down** to
  revealing that project's idle checkouts. Without it the panel appeared a second after
  you stopped moving, which read as a glitch rather than as a deliberate pause. It fills
  in step with the real timer rather than restarting whenever the sidebar repaints, it
  is drawn on every kind of project row rather than only the two with saved sessions,
  and the preview in Settings › Worktrees shows it too — the timing you are setting
  there is the thing it is previewing.
! **What's new opens by itself after an update again.** It skipped 0.13.0 entirely: the
  release that introduced the screen is the one where nobody has a record of having read
  it, and that empty record was being read as "brand new install, stay quiet". It now
  remembers every version it has shown you, so each one announces once and going back to
  an older build stays silent.
! **The macOS traffic lights sit centred in the header.** They were 5px from the top
  edge and 21px from the bottom of a 40px bar — `trafficLightPosition.y` is not the gap
  above the buttons but the height tao gives the titlebar container, so the number that
  reads as "centred" is 22, not 14.
! **Resuming a session no longer charges the day twice for it.** Claude's cost counter
  keeps running across a `--resume`, so the pane a relaunch creates — *Move session*,
  a restore, a History reopen — inherited a total that had already been counted and
  booked all of it again. One worktree move put $28 into the day a second time, so the
  day read $68 while the session that earned it read $39. The day's increment is now
  measured against the conversation rather than against the pane showing it, and that
  measurement now survives quitting the app — restoring a session after a restart was
  the commonest way to hit this and the last one still open. Days already recorded stay
  inflated — nothing stored says by how much — so `scripts/reconcile-usage.mjs` rebuilds
  them from the transcripts instead. It leaves a day alone rather than guessing at it
  when the records behind it can't all be priced, and says which ones and why.
~ **The release-notes button is a document icon, and sits to the right of the version
  number** it explains rather than the left. It was also sharing a CSS class with the
  usage sparkline, which gave an 18px button a 24px-tall glyph.

## 0.13.0 — 2026-07-31
A project is a place you arrive at now, not a session you fall into.

+ **Clicking a project opens a dashboard.** The last week of that project's commits and
  sessions, summarised a day at a time, with every commit one keystroke away.
+ **Issues and pull requests**, with triage for the ones that have gone quiet and a
  *claim* so a colleague's agent doesn't start the same work twice. Starting an agent on
  an issue creates a worktree, sends the prompt, and says so on GitHub.
+ **A shared work log.** `.episko/digest.md` is committed, so the team reads one history
  instead of each paying to re-derive it. Notes can be shared the same way.
+ **What's new** — this screen. It opens once after an update, and the ✦ beside the
  version number in the footer reopens it.
~ **The sidebar only lists checkouts something is running in.** Rest on a project for a
  moment to see the rest; the timings are yours to set in Settings › Worktrees.
~ The project header's ⌘I collapses the inspector to an icon rail rather than hiding it,
  because on the dashboard it holds the only copy of History, Terminal and Run.

## 0.12.0 — 2026-07-31
Six branches landed at once, and the window finally has one title bar.

+ The app draws its own title bar on both platforms — the native one is gone.
+ A session notices when an agent leaves the checkout it was launched in, and offers to
  follow it there or move the conversation.
+ **Commit graph** — a project's history, one page at a time, from the project menu.
+ Choose the permission mode a session starts in.
+ Right-click a ⑃ cluster header for its own menu; ＋ launches straight into that checkout.
~ The ＋ Session picker offers branches that exist only on a remote.
~ The main checkout stops dressing as a worktree — it wears ⌂ and the project's own accent.
! Ctrl+Shift+C / Ctrl+Shift+V copy and paste in shell and task panes.
! A turn the API killed no longer turns green a minute later.
! Windows: one canonical path spelling, so a repo stops rendering as two.

## 0.11.1 — 2026-07-28
A one-line fix for something that made a whole feature look broken.

! A symlinked working directory found no past sessions at all. The transcript folder is
  keyed by the *physical* path, so encoding the spelling you typed found nothing — which
  read as "no history" rather than as a failure.

## 0.11.0 — 2026-07-27
**Runnables** — Episko runs the task definitions your project already ships.

+ Run tasks from `package.json`, `justfile`, `Makefile`, `Taskfile.yml`, `mise.toml`,
  `Cargo.toml`, and VS Code's `tasks.json` / `launch.json`. A run is just another pane,
  so it gets the phase glyphs, the tray and ⌘1–9 for free.
+ **Run after a session stops**: when an agent finishes a turn in a project, verify it.
+ A project task panel for pinning, hiding, editing and overriding — writing only ever
  to `.episko/tasks.toml`, never to another tool's file.
+ The episko.dev site, and a README written around what Episko actually does.
! Ctrl+C interrupts an embedded Claude pane; it never exits it.
! Ctrl+V pastes images correctly.

## 0.10.1 — 2026-07-23
Cleanup after the rename.

! Recover settings stranded by the Muster → Episko rename. macOS keys localStorage to
  the bundle id, so a renamed bundle looked like a factory reset.

## 0.10.0 — 2026-07-23
**Muster is now Episko.** Same app, better name.

~ Renamed throughout, including the bundle id — see 0.10.1 for the settings this stranded.
! Windows: one canonical path spelling, so external sessions merge into their project.
! Embedded-terminal ghost cells — resize is debounced and forces a repaint.

## 0.9.0 — 2026-07-22
Released as Muster.

+ Worktree grouping in the sidebar: several checkouts of one repo read as one project.
+ Session history — reopen a session you closed.

## 0.8.0 — 2026-07-21
Released as Muster.

+ Usage analytics: spend per day, per model and per project, with a token ledger read
  from Claude's own transcripts.

## 0.7.0 — 2026-07-21
Released as Muster.

+ External sessions — Claude sessions started outside the app are listed, mirrored
  read-only, and can be jumped to in their own terminal.

## 0.6.0 — 2026-07-21
Released as Muster.

+ The permission cockpit: a blocking permission request is answered in the app, without
  switching to the pane that asked.

## 0.5.1 — 2026-07-20
Released as Muster.

! The tray title no longer lags a phase behind the sidebar.

## 0.5.0 — 2026-07-20
Released as Muster.

+ The ⑃ worktree dialog: create, switch and prune checkouts without leaving the app.

## 0.4.3 — 2026-07-18
Released as Muster. The first build worth installing.

+ Auto-update, so this is the last one you install by hand.
