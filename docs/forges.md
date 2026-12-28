# Code hosts

> Rules and their reasons, compressed. Trust the code over the docs when they disagree, and fix the doc in the same commit.

Issues, pull requests, reviews and checks used to mean GitHub, through `gh`. They now sit behind three traits in `codehost.rs`, with two providers: GitHub, and Forgejo with its parent Gitea. GitHub needs no setup. A Forgejo host is added in Settings › Code hosts.

## Shape

| File | What |
| --- | --- |
| `codehost.rs` | the wire types, the three traits, `Caps`, the check vocabulary (`CheckState`, `ChecksRollup`) and `Cache<T>`. Names no provider and does no I/O |
| `forge.rs` | not part of the seam: which kind of host a remote is on, for Maintenance (docs/maintenance.md). It carries no token and no trait |
| `github.rs`, `github_pr.rs` | GitHub through `gh`: accounts and threads, then the pull request half |
| `forgejo.rs` | Forgejo and Gitea over REST |
| `hosts.rs` | the configured hosts, their tokens, matching a remote to one, `forge_for`, `project_facts` |
| `work.rs`, `review.rs`, `deps.rs` | the commands. They ask `forge_for` and call a trait |
| `forge.ts` | the same wire shapes for the frontend, and the words that follow from them |
| `projfacts.ts` | one `project_facts` answer per folder, forgotten when the hosts change |
| `forgesview.ts` | Settings › Code hosts as markup |

- **Three traits, not one**: `IssueTracker`, `CodeReview`, `Ci`. A `Forge` holds one of each, so a tracker or a pipeline from somewhere else replaces one box and leaves the other two. There is no setting for mixing them yet.
- **The seam sits below the cache and above the parsing.** `gh()` takes gh's own arguments, `--jq` and GraphQL, so it cannot be the common call.
- **The command names kept their `gh_` prefix.** They are addresses the frontend and `ipc.test.ts` know. They answer for every host.

## Which host a project is on

- **`origin` decides, and only against hosts you configured.** Everything else goes to `gh`, as it always did, GitHub Enterprise included.
- **Nothing in a repository can name a host.** There is no committed host list on purpose: a file a colleague can change could then send your token somewhere. A request always goes to the stored web address, never to one built from the remote.
- **An http(s) remote** needs the same host name and port, then the longest matching path. http and https on their usual ports count as one site.
- **An ssh remote** carries neither the web port nor a path. Its name may be the web host, one of the host's *SSH host names*, or, when neither fits, what `ssh -G` makes of an `~/.ssh/config` alias. When two configured hosts fit, it matches neither, and every read and write answers with a sentence that names both. The way out is a port on the right one's SSH host name (`git.example.org:2222`, or `:22` if the remote names none): the entry whose port agrees wins, and one whose port contradicts the remote is out.
- **Whatever matches nothing goes to `gh`**, so an ssh name of github.com is refused for any other host.
- **`facts.forge` is the tier**, never the slug (`projectTier` in ./dash). A project on an unknown host gets the git half and a card that names the host, with *Set it up*, which opens Settings with the address filled in.

## Capabilities

`Caps` holds four booleans, each one place where the hosts differ:

| Cap | Covers |
| --- | --- |
| `ranges` | a review comment over several lines |
| `review_extras` | file comments, suggestions, reply, resolve, the draft switch |
| `advisories` | a feed of vulnerable dependencies |
| `accounts` | several logins to pick from per project |

- A false one **hides** its control, and the trait's default method refuses the verb with `NOT_HERE`. Both halves are needed: the frontend's copy of the facts can be old.
- **Shared code asks `caps` and `label`, never `kind`.** A new host then needs no edit in the views.
- Add a fifth only when a second provider really differs there. Reply, resolve and the rest move together today, so they are one.

## Checks

- **CI here means what runners report to the host on a commit**: GitHub's check runs and statuses, Forgejo's commit statuses. Forgejo Actions, Woodpecker, Drone and Jenkins all post those, so no runner needs an adapter to be seen. Runs, logs, re-run and cancel stay on the host. An adapter for one runner's own API would implement `Ci`.
- **`CheckState::read` is the only normaliser**, for both hosts. The words are Maintenance's (`maint_ci::check_status`), so the board and Maintenance never disagree. Unknown and empty count as **pending**, since neither proves a pull request is ready. Stale and cancelled count as failed, and neutral as passed, as GitHub's merge rule has it.
- **A rollup is complete or it is absent.** Forgejo pages its status list and reports a `state` for the page alone, so reading page one alone turns a failure on page two green. A pull request missing from `pr_checks`' answer was not read; `total: 0` means nothing ran. The board draws no chip for either.
- **The board paints first** and the chips land on a second call.

## Forgejo

- **One login per host**, from an access token with these scopes. Without a token, public repositories can be read and nothing written.

  | Scope | For |
  | --- | --- |
  | `read:user` | whose token it is; saving fails without it |
  | `write:repository` | pull requests, reviews, merging, checks, branches |
  | `write:issue` | issues, claims, comments, closing |
  | `read:organization` | only for a claim label that belongs to the organisation. Without it that label counts as missing |

- **The token is sealed** (`platform::seal_secret`) and never reaches the webview: `forge_hosts` answers `has_token`. Saving asks the host for its version **without** the token first, and sends it only once something that looks like Forgejo has answered, because a login page or a captive portal answers too.
- **Redirects are off**, so a token never follows one to another address. A renamed repository is the one exception: its new name is looked up below the same web address and the call is made again under it.
- **`http://` is taken only for the local network**: a loopback, private or link-local address, or a name under `.localhost`, `.local`, `.lan` or `.internal`. It needs a yes in Settings on top. A public name over `http://` is refused outright.
- **Pull requests come from the issue list**, which is complete and quick, and get their branch and head from `/pulls`, which can take many seconds on a large host. A dispatch into a new worktree waits for the branch name and starts at `origin/<branch>`, fetching once if it is not here yet: the trunk under that name would be the wrong code.
- **A read has a time budget, and what it did not reach is said, never dropped in silence.**

  | Read | Budget | Cut short |
  | --- | --- | --- |
  | open issues, open pull requests | 30s each, the newest 60 | *only n of m were read*, under the queue |
  | their branches | 20s, eight at a time | the rows stay without a branch, and are counted |
  | their checks | 40s | no chip on those rows, and a count |
  | merged pull requests, for *Branches* | 40s, the newest 100 closed | `MergedPrs.reason` beside `available: true`. The view shows it with *Read on* |
  | reviews, protected branches, one commit's statuses | 45s | an error: half of one would read as the whole |

  Merged branches never change, so what was read is kept and each *Read on* gets further. The issue half and the pull request half of a board fail separately (`board` in `work.rs`).
- **The Dependencies view has no advisories here**, so its tab is hidden, and the report's `reason` lists what else is missing. An empty list while something is loading or unread never says "none".
- **An AGit pull request has no branch of its own**, though Forgejo says its head lives in the base repository. It counts as another repository's, so nothing deletes or checks out a branch of the same name.
- **Commits arrive newest first** and are turned round, since the review stage counts from the oldest.
- **`mergeable: false` can also mean "still checking"**, so it is a warning and never blocks. A merge carries the head you read.
- **Gitea is best effort**: the same API where both have it.

## Adding a provider

A provider serves one or more of the three traits in `codehost.rs`: `IssueTracker` (issues, claims, closing), `CodeReview` (pull requests, reviews, merging, branches) and `Ci` (the checks of a commit). `Forge::from_one` puts one provider in all three seats.

1. Write `yours.rs` with the traits it can serve. Return finished sentences as errors; no command re-words them.
2. Build every client through `proxy::http_client`, and spawn through `proxy::net_command`. Never `reqwest::Client::new` or `Command::new` (docs/network.md).
3. Read states through `CheckState::read`, page until the host's own total is reached, and put what is missing in `Listed::problem`.
4. Let `hosts.rs` pick it in `forge_for`, and fill `ForgeFacts` honestly. Leave the merge and branch deletion policy in `review.rs`: it holds for every host.
5. Add the kind to `Kind` and to `ForgeKind` in ./forge. `test/forge.test.ts` fails when a wire field exists on one side only.

Two limits are built in:

- **A thread is a number**, in the traits, the claim ledger and the frontend. GitLab would fit; Jira and Linear, with keys like `ABC-12`, would not without changing that.
- **`Ci` is one method, `checks`.** There is no call for runs, logs or re-running a job yet, so an adapter for a runner's own API could only answer what the host's statuses already say.

## Checking it against a real server

Two ignored tests talk to a server, and skip themselves when their variables are missing. Run them with `cargo test forgejo -- --ignored --nocapture` in `src-tauri/`.

| Test | Needs |
| --- | --- |
| `the_adapter_holds_against_a_real_server` | `EPISKO_FORGEJO_URL`, `EPISKO_FORGEJO_TOKEN` (all scopes) and `EPISKO_FORGEJO_TOKEN2`, a second user's token, since nobody approves their own pull request. It writes: a throwaway container only. It makes an organisation of its own and deletes it |
| `a_public_server_reads_without_a_token` | `EPISKO_FORGEJO_URL`, `EPISKO_FORGEJO_REPO` (`owner/repo`), and optionally `EPISKO_FORGEJO_PR`. Anonymous, reads only |

**Not here, deliberately:** run lists and logs, checks for a branch without a pull request, several accounts on one Forgejo host, syncing hosts between machines, and Forgejo's thread reply and resolve.
