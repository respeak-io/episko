# The first-run setup

`src/setup.ts` (rules, tested) · `src/setupview.ts` (words) · `src/setupscenes.ts` (drawings) ·
`src/setupui.ts` (driver) · `src/providers/signin.ts` (each agent's commands) ·
`src-tauri/src/logins.rs` (the login checks) · `test/setup.test.ts` · Settings › Guide

A first run used to land on an empty rail under a welcome card. Whoever had no agent, or one that
was signed out, found out from a session that stopped, or from the debug console: a signed-out
Claude Code made every day summary fail with *exit status 1*.

## Six steps

| Step | Asks | Stores |
| --- | --- | --- |
| Agent | who does the work, with its login; *Install*, *Sign in*, a proxy | `cc-agent` |
| Permissions | the mode new sessions of that agent start in | `cc-perm-modes` |
| Views | Maintenance and what it may ask, day summaries | `cc-maint-prefs`, `cc-dash-summaries` |
| Sessions | worktree grouping, sounds | `cc-worktree-group`, `cc-sound` |
| Project | a folder, and its code host's sign-in | `cc-favorites` |
| Tour | which chapters | `cc-tour` |

It has no key of its own. **It opens by itself on the absence of `cc-tour`**, and leaving it by any
way writes that key, so nothing pops up afterwards: no welcome card, no chapter picker, no release
notes (`initChangelog(initSetup(…, initTour()))`). Quitting the app halfway leaves the key absent,
and it opens again. An existing user has the key and is never interrupted; Settings › Guide opens
the same pages with *Close* in the corner instead of *Skip, use defaults*.

## Nothing is stored before the end

The pages edit a `Draft`. `changes` compares it with what was set when the setup opened and hands
back only what differs, and only from steps that were on screen, so going through it again cannot
reset anything. One exception: Maintenance never answered before takes a seen *off* as an answer,
or the header would offer it a minute later.

Three things act at once, because each is a click that says so: the proxy, a code host's token, and
whatever runs in the terminal.

## Logins

`login_state` asks the CLI itself and reads no credential file:

- Claude Code: `claude auth status` prints JSON (`loggedIn`, `subscriptionType`), exit 1 when out.
- Codex: `codex login status`, in words and on **stderr**.
- gh: the exit code of `gh auth status`; its text names the account, so it is not read.
- Antigravity has no such command and stays `unknown`.

It answers `missing`, `in`, `out` or `unknown`, plus a few words such as *Max plan*. The account's
address never leaves the Rust side. **Only a clear `out` holds anything back**: an old CLI that
knows no status command, or a check that timed out, counts as fine.

Outside the setup the answer lives in `logins` (./state), in memory only. `resolveBackend` passes
over a signed-out Claude Code or Codex, so Auto falls to the next one. A summary that fails asks
again; signed out, the pass stops there instead of failing once per day, the project's band says so
with *Sign in*, and `resumeSummaries` picks the pass up once somebody is back. Asked at boot, when
the window gets the focus, and every 30 s only while nothing can answer for Episko.

## The terminal

*Sign in* and *Install* open a shell over the drawing with the command typed. **The Enter is the
user's**, as everywhere (`test/setup.test.ts` holds it). The command goes in once the prompt has
been quiet for 0.7 s, or after 3 s. The pane is no `Sess`: main.ts hands output of an id it does not
know to `setupOutput`. While it is open the logins are asked every 2.5 s, and it closes as soon as
the sign-in holds; an installer gets 3 s of silence first, so its last lines are not cut off.

A fresh install is not on this process's `PATH`. `augmented_path` ends with the folders the
installers use, so the agent is found without a restart.

## The page

- Over the whole window at z-index 57: menus, What's new, toasts and questions stay above it. The
  app below is `inert`, and the Windows buttons move into its header while it is open.
- The drawings are SVG, built once per step and afterwards told what changed (`tell`), so a choice
  moves what is there. Every motion ends by itself; with motion off the drawing jumps to its end
  state.
- What the Maintenance picture feeds from which source is read from the manifest, so it cannot
  promise a source that does not exist.
- Under 900 px the drawing goes and the words stay.
