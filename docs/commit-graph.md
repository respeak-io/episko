# Project history: the commit graph panel

> Rules and their reasons, compressed. The full narratives live in git history (CLAUDE.md before the split). Trust the code over the docs when they disagree, and fix the doc in the same commit.

Opened from the project right-click menu (`Commit graph…`) and the dashboard inspector, never the header: history is a question you go looking for. The menu row drops when the folder isn't a repo (`git_head` already answered).

**The invariant is "never read a whole history", and it holds at both ends**: nothing runs until opened; then ONE page (`git log --skip=<n> -n <PAGE+1>`), next page only on scroll.

- **`more` is an observation** (one commit past the page) rather than a count, since counting means the walk this exists to avoid.
- **`--date-order`, not `--topo-order`**: paging by recency needs page 1 newest *across* refs; topo pulls a stale branch's whole chain forward.
- **`--decorate=full`**: short ref names can't be classified; `parseRefs` reads `refs/heads|remotes|tags`.
- **Not a repo → `Err`; a repo with no commits → an empty page**: git is inconsistent here and the panel must tell them apart.

**A marked span is a highlight, never a filter** (`GraphMark`, `inSpan`, `spanNeedsMore` in `graph.ts`). The dashboard's ribbon opens the panel on a day, and the panel lights the commits in it: a *filter* would need a date anchor in `git_graph`, a page shape that admits gaps, and lanes reconciled across one — where a highlight needs nothing from git at all, because `git_graph`'s `%at` and `git_log_days`' `%at` are the same clock, so the bar and the row agree by construction. Four rules hold it up. The span is **half-open** (`[from, to)`), or a commit at midnight is lit by two days at once. Reaching it **pages down** rather than filtering, stopping on `spanNeedsMore`'s two conditions and no others: the oldest loaded commit being more than `MARK_SLACK_MS` older than the span — **slack, because `--date-order` is by *commit* date and a rebased commit's author date dips below its neighbours'**, so stopping on the first older commit leaves that one dark — and `MARK_CAP`, which is what keeps the promise at the top of this file. The span survives a rescope and a ↻ (it is why the panel was opened) and is cleared only by its own ✕ or by closing. And the mark is **not** the accent: `.grow.on` is the one selected row and has to stay the loudest thing in the list, so the span is a quieter ground the selection reads on top of. Its count is of what is **loaded**, and it can legitimately exceed the ribbon's bar — this panel is all refs where `git_log_days` counts `--branches`, which is what the scope toggle beside it says.

**The full names live in tooltips, and they are the app's own** (`data-tip`, ./dom's one anchored tip) rather than the OS's `title`: a native tip is slow, unstyled and cannot hold a list, and a `+N` over eleven dependabot branches is a list.

**Bot work folds in two shapes, and the second is the one an all-refs page is made of** (`foldBots`). A **line** fold is a run of undecorated bot commits down one lane. A **tips** fold is a fan of bot branch heads, each on a lane of its own with a ref of its own — which is how a repo dependabot watches arrives, eleven deep, and which the line rule could never touch (it takes one lane, one line and no ref). The two predicates are disjoint *on the ref*, so an undecorated tip stays the line rule's and a fan of one falls under `minRun` rather than splitting the run below it. Neither loses anything: the fold row leaves by **every** lane the run left by (not just the last one's, or a fan would orphan every branch but one), and it carries every decoration the run wore, drawn as one `+N`. A tip carrying HEAD or a tag is refused — one is the checkout, the other marks a moment only that commit has.

Split: **`graph.ts` pure and tested** (lanes, naming, chips, geometry, `rowSvg`, the span); **`graphview.ts`** owns dialog, IPC, scroll. `layoutGraph` re-runs over the whole accumulated list per page, which is cheap and keeps lanes consistent across page boundaries with no inter-fetch state.

**Lane naming** (each rule below was observed wrong on this repo's own history first); rows carry `label` (their line) and `merged` (what a merge took in):

- A row's label is the nearest ref **above** it on its own line rather than the line's first.
- **A tag never names a line** (labels propagate down; tags stay chips).
- What a merge took in is read from a ref **below** it, falling back to the merge subject (marked `from: "merge"`, the last place a deleted branch's name survives); `mergeBranchName` matches only git's/GitHub's own phrasings, because a guessed lane name is worse than a blank one.

**Chips are reduced rather than listed** (`refChips`): a local branch absorbs its remote twins (`main ⇡`), an unmatched remote keeps `origin/` (the prefix *is* the difference), `origin/HEAD` is dropped, order is fixed HEAD → local → remote → tag (the leftmost survives a narrow column), the tail folds to `+N`. Chips never flex-shrink; each has its own ceiling with ellipsis, the column *fades* overflow. Inside a chip the `⇡` sits in a non-shrinking span, and the name **splits at its last `/`**: the head shrinks 999 to the tail's 1, so the segment that identifies a ref is the last thing to go (`origin/dependabot/npm_and_yarn/01_frontend/eslint-plugin-vue` said nothing at all when the ellipsis ate the tail). The tail carries the separator, or the elision reads as one word.

**Layout couplings**: `.grow`'s CSS height must equal `ROW_H` (lanes are drawn edge-to-edge per row; nothing may add to a row's box, so selection is a background plus inset shadow rather than a border). The trailing columns are fixed-width (each row is its own grid; `auto` would stagger per author name). **The graph and the chips are ONE measured cell** (`sizeLeftColumn`): each row's SVG spans only the lanes that row touches, so chips land against the real silhouette. Sizing the two separately left ~100px of dead column in a many-lane repo.

**A row shows a subject; a message is prose.** The detail strip is a two-line summary; the full message opens in an overlay *inside* the dialog (`⤢`, ⏎, double-click), so the graph stays behind it, ↑/↓ still walk commits, and **Esc steps out one layer** (main.ts calls `graphEscape`, not `closeGraph`). The message is fetched **per commit** (`git_commit_message` → `git show -s --format=%B`, cached by sha). Carrying `%b` on every page forced a length cap that truncated the one message being read. The command refuses non-hex object names (a leading dash would read as an option). The strip's `⤢ Full message` and the overlay's `✕ Close` share one footprint (`.gswap`; `.graph-detail`'s 64px height puts them on the same pixels), so closing takes no mouse travel by construction.

**Naming trap**: `gc-*` is the ref-chip prefix, so the overlay's own classes are `gco-*`; `.gc-head` on the overlay header gave every HEAD chip a header's padding.

**A narrow panel gives up in order** (container queries on the *dialog*, not viewport): the date shortens (`2 days ago` → `2d`, both rendered, CSS picks), then the sha column, then author and header path. **The subject never yields.** It did, because an `fr` track gives up before fixed ones; it is now `minmax(0, var(--gleft-w))` with a floor, and the measured cap is also bounded by a share of panel width (`sizeLeftColumn`, re-run on resize, the one rung of the ladder in JS).

Lane colours are `--gl-0…7`. Scope (`all refs` / `this branch`) resets on each open, deliberately not persisted, since all-refs is the answer the panel exists to give.

## Two commits

Shift+click, or Shift+↑/↓, picks a second commit (`other` in `graphview.ts`), and the strip shows the two ends and how many commits lie between. `rangeOf` in `graph.ts` puts them in order, whichever was picked first, and lights what `git log A..B` would list, from the loaded commits alone. Two on different lines (`line` false) are compared since they parted, because that is what `--since` does with them, and the strip and the menu say so. A plain click ends it. Without an atlas it only counts.

## Atlas

With an atlas in the project, the detail strip has an *Atlas* button: what the selected commit or its branch changed on the app's screens. With two picked it is what changed between them. A camera marks each commit somebody captured (`GraphHost.captured`). The graph only passes the commit or the range on (`setGraphHost`). The menu needs a moment, since captures and tasks are read first, so it looks its button up again in the strip, and `closeGraph` empties the strip so that no menu opens over what comes after; docs/atlas.md § Earlier commits has the rest.
