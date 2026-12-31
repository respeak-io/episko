# Settings (`settings.ts`, `setsearch.ts`)

One scrolling page, a rail that is a table of contents, and a search. `SET_TABS` is still
the one declarative table; `SET_GROUPS` names the three headings and each tab carries its
`group`. A section is named for the surface or the question (*Sidebar*, *Attention*, *On its
own*), never for the feature that shipped it: the old rail read as a changelog.

## The page

- Every visible tab paints in order into `#setBody`, each under a sticky `.set-sech`. `setTab`
  is what the rail lights. The spy sets it on scroll: **the last section whose top is above the
  reading line**, a third of the way down the pane. Not the last header above the *top edge* —
  that rule lit a long section's neighbour for the whole of its last screenful, which is the
  one question the rail exists to answer.
- **The line, not a count of visible pixels**, though "the section filling most of the pane" is
  the obvious reading of the same complaint. On pixels a slim section can never win: *Keys* is
  one row (94px) beside a 300px *Diagnostics*, so it would never light at all, and neither
  would *Guide*. Under a line every section owns the rail for its own height of scrolling.
- **The line slides where the scroll cannot follow**: it is the top edge until the first
  screenful has been scrolled and it reaches the pane's foot as the scroll runs out
  (`Math.min(scrollTop, Math.max(h / 3, h - left))`). The sections at either end are otherwise
  unreachable — nothing can scroll the last screenful's three sections up to a fixed line, so
  a first try at this lit *Guide* at the bottom and never lit *Diagnostics* at all. The
  invariant the whole rule keeps: the section the rail names is always on screen.
- A click sets the tab and scrolls, and `spyHold` keeps the spy out of the smooth scroll it
  started. The tour reads `.set-tab.on` as `settingsTab`, so `goToTab` marks the tab itself
  rather than leaving it to a scroll that may never happen.
- `openSettingsOn(tab, row?)`: the quick opens, the ⑃ dialog, ⌘K, Ask Episko and the tour land on a row
  lit for three seconds (`.set-lit`). `row` is the control's `id`, else its `set` verb, else
  its kind (`rowId`). Keep those stable: they are addresses, and Ask Episko's answers name them
  (`settingsIndex` hands it each row's hint, more and aliases to search; docs/ask.md). With no `row`, a row that shares
  the section's id is taken (`keys`), so a one-row section lights its row. Opening Settings
  lists the account and token stores, and each answer repaints the page: `renderSettings`
  puts the light back mid-animation (`landed`) and resumes the scroll, and hands a text field
  holding the caret back focused where it was, or a Check landing mid-typing ate the field.
- A row is the label, `hint` (one sentence, on the page), `more` behind *why* (`openWhy`), the
  control on the right, and under it whatever folds (`openPanels`): the six panels, a toggle's
  preview, the agent's cards, a multi's chips. An action's preview is its answer and never
  folds. A seg with no logo is an inline picker with the active option's sub under the label.
- **A switch and the one number it governs are ONE row** (`cadence` on a toggle: auto-fetch's
  interval, the vitals sample rate). Split in two they were a riddle — *At most every · how
  old a count may get before arriving at the pane fetches again* reads as nothing, because the
  subject was in the row above. The cadence is `segInline` beside the switch, its active sub
  under the hint, and both dim (never disable) while the switch is off, so the stored choice
  survives. One `isDefault`/`reset` covers both halves; the search reads a cadence's options
  and labels as the row's own.
- **A `multi` with an empty list is not a picker**: no fold, the summary as plain text, and
  `empty` on the row saying where the list *is* filled. A dropdown that opens on one sentence
  reads as a control that does nothing — and both of these (stop rules, hand-trusted folders)
  are only ever filled elsewhere.
- **Inspector › Cards the inspector shows** is a `switches` row (set `cards`, key `cc-insp-cards`)
  that absorbed *List your questions* and its search words. Plan and Branch carry an `idle` line
  while the session on stage has no plan or no git checkout. Lines per question and Expand on hover
  stay where they were and dim while Your questions is hidden. Folding is view state and never
  gets a row (docs/native-ui.md § Inspector cards).
- **A run of switches that answer one question is one row** (`switches`): a fold over the
  named switches, each with the sentence that decides it, since five rows reading *Ask X when
  Maintenance checks* were one question asked five times. Unlike a `multi`'s chips, each item
  keeps its sentence on the page rather than in a tooltip: there it is a disclosure, what that
  switch sends. A door that lands on such a row opens it, since its summary switches nothing.
- `isDefault`/`reset` per control give the accent bar, ⟲ on hover and `@changed`. A control
  without `isDefault` is never marked; a list with no safe reset (trusted folders, stop rules)
  has none. `summary` is the fold button's text and the search's `value`.
- **Accounts** is *Claude accounts* (docs/accounts.md), a row that is its own panel and has
  no reset: a credential is not a preference.
- **Model** is Episko's own model (docs/headless.md). The tab label is one plain word, since a tour
  card cannot name a label with an apostrophe; the row is *Episko's model*. That row is a seg over
  Auto, Claude Code, Codex while it is installed, and one option per API, each option's sub saying
  what it runs on now (Auto's names what it falls to). Its *why* says that asking a running session
  always uses that session's own agent, Claude Code or Codex. *Codex models* (`eskCodex`, row id
  `eskcodex`, `cc-episko-codex`) shows only while Codex is installed: two model ids behind a fold,
  blank for Codex's own default, saved by its *Save* (`data-setesk="cxsave"`, fields
  `data-eskfield="cxquick"`/`"cxstrong"`). *Model APIs* (`eskApis`, row id `eskapis`) is its own panel with
  no reset, like the accounts: each API with its format, address, models, key state and its last
  *Test*, and one form for adding and editing (format, name, base URL, the quick and strong model
  ids, the context window in tokens, and a write-only key field). The window may stay blank: a read
  asks the server for it, and the field counts only where the server says nothing (docs/headless.md
  § The window). *Test* asks the quick model for one word and then `api_window`, which loads the
  strong model on Ollama or LM Studio if it has to and says what a read of it plans for, shown as
  *Context: 4,096 tokens (Ollama, loaded)*, with an amber warning
  and its fix below 8,192 tokens (`windowText`, `windowWarning` in `eskmodel.ts`). `data-setesk`
  carries its clicks and `data-eskfield` its fields, both on `#setBody`. Opening Settings lists the saved keys again, as it lists the tokens.
- **Maintenance** is this machine's half of the Maintenance view, all of it local
  (docs/maintenance.md § Surfaces). A note says what is the team's instead (`[maintenance]`
  and its thresholds, per project); then *Sources to read*, a `multi` over every manifest
  source that is on by default (`cc-maint-prefs.off`), each chip with its source's icon
  (`sourceLogo`: the mark of the service its label names, bundled and never fetched, else a
  glyph for what a local read or a protocol reads); *Public services every check may ask*,
  one row whose fold holds a switch per public source with the same icon and its disclosure beside it, one dimmed while that source is skipped
  (`switches`, below); *Servers this machine may check*, the `[deploy]` hosts a project in the cache
  names plus any already allowed, a trust list with no reset like *Trusted projects*; and one
  *<label> tokens* row per kind of service token the manifest names (`tokenKinds`, row id
  `tokenRow(kind)`, `tok-sentry`): each saved host with *Check* and *Forget*, and a form with
  the host prefilled and a write-only token field that empties once saved. The board's ⚙,
  a public Coverage row and *Add token…* land here through `openSettingsOn("maint", …)`.
  Opening Settings lists the saved tokens again, as it lists the Claude ones.
- **Updates** holds the channel and *Source code*, an action row opening respeak-io/episko: the
  repo link the status bar used to carry. There is no About tab for one link.
- The rail ends with *Elsewhere*: Usage & spend and What's new keep their own windows
  (0.26.0). The doors call the openers through the host, and two pointer rows answer the
  search for them, because a search in Settings that says there is no such thing is worse
  than a report inside Settings.

## The search (`setsearch.ts`, pure)

- `parseQuery`: words plus `@changed` `@new` `@mac` `@in:<section|heading>` `@key:<cc-…>` `@since:<version>`. An
  unknown `@` word is reported in the status line, never ignored.
- `matchRow`: the filters first, then every word must match one field. The first field found
  wins and is the one reported: label 10 (+4 as a prefix), section 6, value 5, option 5,
  panel line 4, alias 4, key 4, hint 3, more 2 (the line ahead of the alias, so a hit
  inside a panel opens it). With no whole-word hit anywhere, letters in
  order in the label match and the hit is flagged `fuzzy`; the status line says so.
- A hit on an option, an alias, the key or a panel line shows under the row as *matched …*,
  because a row that appears for no visible reason teaches you the search is broken. A panel
  line hit opens the panel on that line. Page order is kept; the rail's counts carry the ranking.
- `@new` reads a control's `since` against What's new's seen versions (`versionUnread`,
  through the host), so it means "since you last read What's new", not "in this release".
- `@since:` is "in this release": What's new lists each release's rows (`settingsSince`, read
  by `settingsFor` in ./changelog) and opens Settings on that search, since opening What's new
  marks the release read and leaves `@new` empty. Several `@since:` match any of them.

## Code hosts and Network

Rust owns both settings, so neither has a `cc-` key, `@key:` finds neither, and neither syncs.

- **`forgesview.ts` and `proxyview.ts` draw**, ./settings keeps what is typed, ./actions calls the
  backend. A refusal is a finished sentence and shows in red above the buttons.
- **A token field is write-only**: emptied on save and when Settings closes, never filled back in.
  Left empty on a host that has one, it keeps the saved token; *Remove its token* is its own button.
- **`openForgeSettings`** is the dashboard's *Set it up*, with the project's host filled in.
- **A host change calls `forgesChanged`**: the list first, then the open dashboard and the cached
  `project_facts`. In the other order a project keeps its old answer until a restart.
- **The proxy applies on Save, not on click**: half an address must not cut the network. ⟲ and the
  accent bar follow the mode alone. Saving reconnects sync.
- A repaint puts the caret back into the field being typed in (`renderSettings`), since a host may
  take seconds to answer. A field needs an `id` for that.

## Project settings (`projsettings.ts`, `projsetview.ts`, `projprefs.ts`)

One project's own settings, in a dialog of its own. It opens from the dashboard's ⚙ chip in
*Set up for*, from *Project settings…* in the project menu, and from a global row's
*decides this for itself* line. Settings is the default and a project is the exception.

- **Two headed groups, *Yours* and *The team's*.** *Yours* holds overrides that stay on this
  machine and affect nobody else: agent, permission mode, agent tools, the Fleet agent's three switches, how far green work goes (with its target branch, deploy task and what a release means), when a finished session is put away, auto-fetch and its
  cadence, GitHub account, whether Maintenance reads it, whether it has the Atlas tab (no override of anything: *Not for this project*, undone here; docs/atlas.md), run-on-stop, and whether its task files may be run to list them. *The team's* holds the sharing channel, which switches teammates too, and three committed tables of `.episko/episko.toml`: the dev stack's `[stack]` (docs/stack.md), *Where it runs* (`[deploy]`) and *Maintenance* (`[maintenance]`'s trunk, tag pattern, SARIF paths and bots; docs/maintenance.md). Each row shows what is set, opens the file and starts an agent to propose it, and nothing is written until its Apply.
  Changing a team setting while believing it is personal is the mistake the split exists to
  prevent, so a new row has to choose a group.
- **Every override row offers *Settings* as its first option**, and that is the only way back:
  no stored value means "follow". Under each label, a line says what is in force and where it
  comes from (*Plan here; Settings says Ask*). An overridden row gets Settings' accent bar and a ⟲.
- **A global row names the projects that ignore it** (`elsewhere`, from `overriders`). Without
  that line, a project overriding Settings looks like a Settings switch that does nothing. Each
  name opens that project's panel, which replaces Settings rather than stacking on top of it.
- **Resolution is read at the use site with the project key**: `permissionModeFor(provider,
  colorKey)` and `agentToolsFor(colorKey)` at launch, `autoFetchFor(colorKey)` in `tickAutoFetch`. Auto-fetch falls back to
  Settings **per half**, so a project that only turns fetching off keeps the global cadence.
- **`cc-proj-prefs` is `local`**: everything in it changes what runs or what is permitted
  (docs/sync.md). The agent and gh pins keep their own roster-synced keys.
- Settings › Sync › Projects is a summary grouped by channel, and its names open the panel. The
  switch, the team's last choice, what the server holds and *Move to the server* all live in
  the panel.
- The committed `.episko/episko.toml` tables (branch locks, `[claim]`, `[health]`) are
  mentioned here but not yet edited from here. They stay where they take effect.

## Agents (`setreg.ts`, pure)

Ask Episko and the Fleet agent can propose a change to a setting; only the user's click or yes
applies it (docs/ask.md § Offers, docs/mcp.md § Fleet).

- **The registry is generated, never listed by hand.** `settingRegistry()` runs `registryOf` over
  the tabs on screen: one entry per seg, toggle, toggle cadence and Worktree grouping, plus each
  panel's own switch (`PANEL_SWITCH`: peek, attention, title, revive, sound, keys). An entry is
  `{key, tab, tabLabel, row, label, store, kind: switch | choice, values: [{value, label}], read}`.
  `key` is the row's `set` verb, a cadence's own verb, or the panel's id; `row` is the row a
  search hit names. A switch takes `on` or `off`. Text fields, steppers, lists of items (`multi`,
  `switches`), actions, credentials and a switch disabled right now have no entry.
- **The denylist** (`DENY_KEYS`, `DENY_KEY_PATTERN`, `DENY_SETS`) is applied when the registry is
  built and again by `checkSet` on every change: `cc-agent-tools`, `cc-agent-spawn` (with its
  `spawn:ask`, the ask-before-start switch), the permission modes (`permmode:*`, `cc-perm-modes`,
  `cc-perm-mode`, `cc-proj-prefs`), how far the Fleet agent goes on its own (`fleetauto:*`, `cc-fleet-auto`), every `cc-sync-*` key and `cc-memory-sync`, the accounts
  (`cc-claude-accounts`), the APIs (`cc-episko-apis`), plus what runs a project's code or leaves the
  machine (`introspect`, `plugin:*`, `maint:*` and `cc-maint-prefs`, `md:remote`, the update
  `channel`). Verbs are denied besides keys because one key can hold a harmless row next to a
  denied one (`cc-task-prefs`). `cc-episko-model` is allowed: it is a plain choice.
  `test/setreg.test.ts` holds every denied name to a key or verb the source still has.
- **A change goes through the row's own setter** (`changeSetting`): `applySetting` with `1`/`0`
  for a switch, the panel's own verb for a panel, and only when the value differs, since several
  setters toggle. Persistence, the Rust pushes, sync's stamping and the repaint are therefore what a
  click does. A value that did not take is reported, never assumed. `applySettingChange` then
  shows *Label: A → B* with *Undo*, which goes back through the same path.
- `checkSet` takes a switch as on/off/true/false/1/0 and a choice by its value or by a label naming
  one option. A miss (an unknown key, a bad value) is worth the whole list (`allowedText`); a
  denied key gets the reason only.

## Contracts

- `test/tour.test.ts` and `test/dispatch.test.ts` parse `id: "…", label: "…"` pairs out of
  `settings.ts` as the tab list. A tab's `id` and `label` stay on one line, and nothing else
  in the file may use that shape (the doors use `open:`/`name:`). Every `data-fgo` target and
  every "Settings › X" in a tour card must name a tab.
- The provider-contract test forbids vendor ids in shared code, so the Agent row's aliases
  come from the registry's labels rather than being spelled here.
- WebKit draws its own ✕ on a `type="search"` field; ours is the only one (`styles.css`).
