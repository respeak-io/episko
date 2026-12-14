---
paths:
  - "src/autofetch.ts"
  - "src/branches.ts"
  - "src/bpop.ts"
  - "src/pick.ts"
  - "src/gitops.ts"
  - "src/gitwatch.ts"
  - "src/dashboard.ts"
  - "src/dashview.ts"
  - "src-tauri/src/git.rs"
---

# Git surfaces (docs/worktrees.md)

- **Every ahead/behind figure is as old as the last fetch**, so Episko fetches for the pane you are looking at. `tickAutoFetch` (rules in ./autofetch) fetches the **active pane's checkout only**, on arrival and on a 20s tick, keyed by repo (`fetchedByRepo` on `colorKey`). It uses `git_action(op:"fetch")` quietly: no toast, no terminal; a failure goes to the log and the sync chip's tooltip. `git_run` kills a remote after 45s and a failing repo is backed off. `gitBusy` is the one lock automatic and clicked fetches share.
- **A branch is ONE row wherever its refs live**; where it lives is the Where cell. **The button pressed says where a delete lands** (*Delete here*, *Delete on <remote>*, which asks first), never what may be ticked; `anyDeletable` gates the checkbox. The note rides inside the sticky action bar.
- **Refused whatever the evidence says**: the trunk in force, and the remote's own `is_default` (a repo comparing against `origin/dev` finds `main` "merged").
- **A locked branch is refused before every other rule and by every deleter** (`[branches] protect` in `.episko/episko.toml`, committed, so the whole team's). GitHub's protection is a second, read-only source for the remote ref.
- **Filter chips narrow and select-all takes what is left**; shift-click takes the on-screen range and adds. Checkouts is a tab of the same table.
- **All tick-box tables share ./pick's rule and controls** (`pickHead`/`pickButtons`, `data-dashpickall`/`data-dashpicknone`). A row must set `user-select: none`, or shift-click paints a text selection instead of ticking a range. Maintenance's card lines use the same rule (`data-mttick`/`data-mtpicknone`) with no header tick and no All.
- **A row's right-click menu** (./projmenu's `#ctxMenu`) starts a session on the branch, switches this folder to it, or sets the lock.
- **Switching a branch is a dropdown in four places over one verb** (`switchCheckout`; rules in ./branches' `switchOptions`/`midFlightText`). It switches on the pick: `switch_branch` refuses a running task or a target checked out elsewhere and hands a dirty tree to a terminal; the one confirm left is for sessions that stay open on new ground.
