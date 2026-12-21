# Ask Episko

`src/askindex.ts` (corpus and ranking, tested) · `src/askepisko.ts` (prompt, schema, allowlists,
tested) · `src/palui.ts` (the palette page that asks and the offers it runs) · `src/tourui.ts`
(`spotlight`) · `test/askindex.test.ts`, `test/askepisko.test.ts`.

A question about Episko itself, typed into ⌘K. Episko searches its own documentation,
settings and commands, asks Episko's model (docs/headless.md) one `quick` question with
the best matches, and shows a short answer with its sources and up to three next steps.
The model never acts: it names targets from lists Episko keeps, and Episko runs them.

## Entering ask mode

- `?` at the front of the palette's input is a fourth prefix (`parsePal` mode `ask`): the only
  row is *Ask Episko: "…"*, so Enter asks.
- Without the prefix, any term adds the ask row. It leads the list for a term of three words or
  more, or when nothing matched well (`askLeads`, `goodMatch`: about three points of fuzzy score
  per character). Otherwise it trails the matches, so a setting's name still offers *Setting · …*
  first.
- Enter opens the best match, even with the ask row on top (`defaultSel` skips the ask row, a
  change waiting for Apply and the new-session rows). **When the search found nothing, Enter
  asks** (`askOnEnter` sets the ask row's `lead`): with no match at all, or when three words or
  more matched only as scattered letters. A shorter term keeps Enter on its weak match, since
  that is how an abbreviation matches. So a typo and Enter do cost one `quick` question; Esc
  stops it. *No matches · Add a project folder…* sits under the ask row. Tab, a click on the ask
  row and Enter after `?` always ask.
- After `⟩`, `@` or `/` there is no ask row, and Enter on no match does nothing.
- After the ask row come *New session without project* and *New session in <project>*, which
  start a session on the typed text (docs/sessions.md § Sessions without a project).

## The corpus (`askindex.ts`)

- The user guide (`userdocs/en/**/*.md`, weight 1) is bundled eagerly; it is small. The design
  notes (`docs/*.md`, weight 0.6) are a lazy `import.meta.glob`: about 750KB of text in one
  chunk per file, loaded the first time someone asks, so the startup bundle grows by about 30KB.
- `chunkMarkdown` cuts at every heading down to `###` and never inside a code fence. Slugs come
  from `markdown.ts`'s `slugify` over every heading in order, the reader's own rule, so a source
  chip opens the reader on its section.
- Settings rows come from `settingsIndex()` (label, hint, more, aliases) and palette commands
  from `PAL_CMDS` plus `CMD_WORDS`, the extra words a command is found by. Both are handed in by
  `palui`, and the index is rebuilt only when that list changes.
- Ranking is BM25 (k1 1.2, b 0.75) with the heading counted three times, times the kind's
  weight. `terms` lower-cases, drops English and German stop words, folds an English plural and
  maps common German words to the docs' English (`GLOSSARY`). "Main agent", "orchestrator" and
  similar words also count as `fleet`, the name Episko uses.
- The reader opens a bundled document by its virtual path under `/episko/`. `bundledDoc` hands
  over the text; the reader hides reload, copy, reveal and open for it and shows no images.

## The answer

- `episko_ask` with `episkoBackend()`, tier `quick`, and `ASK_SCHEMA`:
  `{answer, offers: [{kind: open | point | run | set, target, value, label}] (at most 3), sources: [chunk id]}`.
  Every property is required, as OpenAI's strict structured outputs demand; `value` is `""` except on `set`.
  The prompt holds the question, the top six hits trimmed to 9,000 characters (`excerpt` keeps
  the paragraphs sharing most words with the question), what Episko shows now, the controls on its
  window, and the allowed targets. A follow-up carries the previous question and answer. An API with
  a small window gets fewer characters (`askBudget`: its *Context window*, or 4,096 tokens assumed
  for a server on this machine), and the question stands again at the end, since a server that
  cuts an overlong prompt drops its start.
- **The app's own state is in the prompt** (`nowText`, gathered by `nowFacts` in `palui`): what the
  stage shows, how many projects there are and sessions wait for you, and the open, external and
  shelved sessions by project, title and state (at most 12, 8 and 6, the rest as a count), plus how
  many findings Maintenance's last checks left per project; with none it says nothing, since
  unchecked is not fine. "What is
  running?" is in no document, and a question can match none at all: "Was siehst du hier?" is only
  stop words. `POINTS`' copy goes along for the same reason. It is read from memory when the
  question is asked. Titles therefore reach whatever Settings › Model names, an API included; no
  transcript, path or file does.
- The prompt forbids naming its own sections, or an answer complains about "the provided excerpts"
  the user never saw. With nothing to say it names something it can help with.
- `readAnswer` keeps an offer only when its kind and target (and a `set` offer's value) are on
  this question's list, drops repeats past three, and keeps only sources that were hits. An empty or malformed answer is an
  error.
- **The page shows the wait.** First *<backend> is reading N sources* over their titles (the hits
  the prompt holds, `MAX_HITS`; with none, *is looking at what is open in Episko*), then the answer as it is written. `episko_ask` sends the raw
  reply so far as `ask-text` events (docs/headless.md § Streaming); `onAskText` drops any but the
  ask still out, `partialAnswer` reads the `answer` string from JSON still open at its end and
  closes bold or code marks for now, and only the text's own element is repainted. Offers and
  sources come with the finished answer, which `readAnswer` checks as ever: nothing in a partial
  reply can be clicked. `answer` is the schema's first property, so it is written first; a model
  that fills the form in another order only shows its text later.
- The answer is plain text through `inlineMd` (code, bold, italic; `&` and `<` escaped first).
  The palette is never painted from `renderAll`, so its `innerHTML` needs no guard.
- With no model (`resolveBackend` null), or when the ask fails, the page says why, offers
  *Open Settings › Model*, and lists the top hits as rows that open their section, setting or
  command. It is never a dead end.
- Esc while it asks cancels: the reply is dropped by request id, `stop_ask` ends the run (it
  kills the `claude` process tree, or aborts the HTTP request), and the search comes back with
  the question in it. Closing the palette or typing in the input stops it the same way. A token
  the API already generated is still billed.
- ⌘1 to ⌘3 (Ctrl on Windows) run the answer's offers from the search field or the follow-up,
  and are swallowed there so they never switch sessions under the palette.

## Offers and their allowlists (`askepisko.ts`)

| Kind | Targets | What runs |
| --- | --- | --- |
| `open` | `setting:<tab>/<row>` from this question's hits, `view:<id>` (`VIEWS`; the Maintenance ones open Settings › Maintenance while it is switched off), `session:<id>` of a live agent pane | `openSettingsOn`, the view's opener, `setActive` |
| `point` | `POINTS`: always-mounted controls (`#kbar`, `#btnNew`, `#setBtn`, …) with Episko's own copy | `spotlight` in `tourui.ts` |
| `run` | `RUN_OK`: palette commands that open or show something | the `PAL_CMDS` row's `run` |
| `set` | a registry entry (docs/settings.md § Agents) whose row is one of this question's hits, with a value other than the current one | `applySettingChange`, on Apply |

- `RUN_OK` holds nothing that adds, closes, changes a setting or types into a terminal. Each
  offer is checked again when it runs: a row, session or command gone since is a no-op.
- **A `set` offer changes nothing until you apply it.** The model sees a change only for the
  setting rows its question found (`allowedTargets`' `sets`, as `set <key> <value> : Settings › Tab ›
  Label → Value`), so the prompt grows by a few lines, not the whole registry. The answer page shows
  it as an accent card, *Label: now → new* with the value read when the page paints, *Apply* and its
  ⌘ number. The selection never starts on it, so a stray Enter applies nothing. A click, Enter once
  it is selected, or its ⌘ number applies it through `applySettingChange`, which checks the
  key, the value and the denylist again against the registry as it is then; a refusal is a toast.
  The change's own toast offers Undo.
- *Continue with the Fleet agent* is always offered under an answer: `openFleetAgent` with the
  question and answer typed into its prompt as one line (`fleetPrefill`), never sent. Ask mode
  writes nothing else to a PTY, so the two places Episko presses Enter stay two.
- `spotlight(point, back)` uses the tour's veil, hole and card with no chapter behind it. Its
  close is `data-tour="spotend"`, so it never calls `seed` and never writes `cc-tour`. It opens a
  collapsed panel first (`needs`), says so when the control is not on screen, ends on any pointer
  press outside its card (showing is not clicking), and repositions on resize. *Back to the
  answer* reopens the same page without asking again. *Open* clicks the control for you, only on
  a `POINTS` entry marked `open` (the search field, History, Settings, today's spend, usage),
  whose click opens something and changes nothing.
- While a tour chapter runs, `spotlight` returns false and does nothing; the answer page comes
  back with a toast saying the tour is running, so a point offer is never a dead end.
- `test/askepisko.test.ts` holds the joins: every `POINTS` selector is in `index.html`, every
  `RUN_OK` and `CMD_WORDS` key is a `PAL_CMDS` key in `palui.ts`, every view has a runner there,
  `MODEL_SETTING` (the no-answer page's row) is a tab and row in `settings.ts`, and `RUN_OK`
  leaves out the commands that add, open a terminal or change the sort.

## Not yet

There is no cost line under the answer. The design notes are English
developer prose; a German question finds them through the glossary only. Settings rows can be
changed only through the registry: a panel's insides, lists and text fields are opened, never set.
