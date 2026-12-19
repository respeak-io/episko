# Claude accounts

> Rules and their reasons, compressed. Trust the code over the docs when they disagree, and fix the doc in the same commit.

Someone with two subscriptions used to switch between them with `/login`, which moves every running session at once and rewrites `~/.claude.json`. Settings › Accounts lists setup-token accounts in priority order instead, and each new embedded Claude session starts on the first one that is switched on and not full. A session keeps its account for life.

## Shape

- **A token per account, handed to one process.** `claude setup-token` mints a long-lived OAuth token for the subscription the browser is signed in to. `spawn_claude` sets it as `CLAUDE_CODE_OAUTH_TOKEN` in that pane's environment and removes `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`, which would outrank it. Nothing in `~/.claude` changes, so transcripts, History, memory and the usage scan stay one tree, and `--resume` works across accounts. `CLAUDE_CONFIG_DIR` would also separate logins, but it splits all of that too.
- **The token never reaches the webview.** `accounts.rs` stores, lists, checks and forgets; `spawn_claude` reads it by label. The frontend holds labels and their order (`cc-claude-accounts`, local: the tokens are this machine's). Storage is `platform::seal_secret`, the one sync's token uses: a login-keychain item under service `episko-claude-token` with the label as its account, DPAPI on Windows, a 0600 file elsewhere. Because the service is fixed, an item added by hand with `security add-generic-password -s episko-claude-token -a <label> -w` shows up under *In your keychain*.
- **Embedded panes only.** An external terminal gets a command line, and a token in it would land in that terminal's scrollback and shell history. Those launches use the login, and the panel says so.
- **Adding one never involves a copy.** `setup-token` prints the token across two lines in a normal-width terminal, and the first hand copy came out at 72 of its 108 characters (a 401 on every call). *Sign in* prefills `claude setup-token` in a shell (prefilled, not entered: CLAUDE.md's two-places rule), reads the token back off the pane (`tokenFromLines`: xterm's soft wraps joined, a hard wrap continued while the next line is all token characters), stores it and closes the shell so it is not left on screen. A pasted token has its whitespace removed, and `accounts.rs` refuses one shorter than 100 characters by name.

## What Episko can know about a token

Measured on CLI 2.1.312, 2026-10-28. A setup token is narrower than a login:

- **`claude auth status`** says `oauth_token` and nothing else: no email, no plan. An account is its label.
- **The usage probe** (`get_usage`, ./rlprobe) answers `rate_limits_available: false`. So there is no free check, and a model's own weekly window (Fable's) is visible only for the login.
- **A turn's own figures do arrive.** The statusLine carries `rate_limits` for the token's account, and `claude -p --output-format stream-json` emits a `rate_limit_event` with both windows (`utilization` is a fraction). The *Check* button is that: one Haiku turn of a few words with `--no-session-persistence`, which proves the token and gives the account its first reading.

## Rules

- **Readings are filed by the pane's account, never by the payload's.** `episko_account` names the login (`usage::current_account`), which a token pane does not use, so `applyStatusline` reads `Sess.account` first and files the reading under `tok:<label>` (`applyAccountReadings`). The `/login` guard (`acctSince`) only applies to panes that follow the login.
- **The meters show the account a new session would take.** `syncShownAccount` runs after every statusLine and every list change: the pick if there is one, else the login. Swapping goes through `showAccount` (the swap #229 added), so a change of account never reads as a window closing. `noteAccount` records a `/login` but leaves a token account on show alone.
- **Full is 99%, or a refused turn.** A session started at 99% gets one turn at best. A `StopFailure` of kind `rate_limit` marks its account in `limitHits` until its 5h reset (an hour if unknown), because the window that refused it may be one no reading shows (Fable's weekly). `rate_limit` also names a passing 429, so that hold applies only when the message gives a reset or a window was already at 90% (`quotaHit`); otherwise it is fifteen minutes. A revive retry refused again offers nothing a second time.
- **A pick never lands on an account that cannot launch.** One whose token is missing from the last listing (made at startup and on every Settings open) or whose last *Check* failed is skipped and tagged in the panel, rather than failing every launch until someone switches it off.
- **Token readings stay on this machine.** A label is local, so another machine's `max20` may be a different subscription: sync sends no `rl` while a token account is on show and drops a peer's `tok:` reading.
- **When every account is full, the login is the fallback.** It is not an entry in the list; someone who wants it first adds that account as a token too.
- **A refused session is offered the next account, never moved.** `onLimitHit` shows an action toast; *Resume on …* stops the pane, then `launch({resume, account})` in the same checkout, the drift-move path. Nothing is typed into the session, and the prompt cache does not survive: the first turn on the new account reads the whole context again.
- **Terms.** Holding several subscriptions is allowed and sharing one is not (Consumer Terms §2). Choosing between your own at launch is ordinary use; quietly hopping accounts mid-session to dodge a limit would read as bypassing a protective measure (§3), which is why nothing here moves a running session by itself.

## Maintenance's service tokens

Settings › Maintenance keeps the tokens Maintenance reads a service with when that service has no CLI of its own to hold one (an error tracker; `docs/maintenance.md` § Exec). One control per kind the manifest's `token` row names, with its label, default host, the page that makes one and the scopes a read needs, all data.

- **Sealed per kind and host.** `maint_tokens.rs` stores each through the same `platform::seal_secret`: a login-keychain item under the kind's service (`episko-sentry-token`) with the host as its account on macOS, DPAPI on Windows, a 0600 file elsewhere, under `<app_config_dir>/maint-tokens/<kind>/<host, : as _>.token`. A host typed as an address is folded to its slot (`https://de.sentry.io/` is `sentry.io`, and any other `*.sentry.io`, a page rather than the API, is refused), and `maint_token_save` answers the slot it used.
- **Nothing returns a token.** `maint_tokens` lists kinds and hosts, `maint_token_check` answers who the token is and which needed scopes it lacks (one read of the host's own API root, no project asked about), and only `SysExec` opens one, for the request it is about to make. The paste field is write-only: emptied once saved, never filled back, and the list and checks live in memory (no `cc-` key), so nothing syncs.
- **A token goes only where it was saved for.** https only, to a host whose own slot is exactly that one (so `sentry.io`'s also to its regions `us.` and `de.sentry.io`, never to another subdomain: `docs.` and `status.sentry.io` are served by third parties), and only on a click whose tip says so: *Check prod* or a Coverage row's *Run*, *Fix* on an errors line or *Brief N agents* with one ticked (the latest event of at most five issues, sent their ids), or *Check* and *Save and check* here, which read the host's own API root once (`tokenSends` is that sentence, shown on the row before anything is saved); a committed `sentry_url` picks among the hosts saved here and cannot send one anywhere else. curl runs with `-q`, so no curlrc can add a `-v` that prints the header, and a failure's words have the token taken out before a card or a brief shows them. None is ever read from an env var or a tool's rc file (`~/.sentryclirc`).
- **Saving or forgetting one drops every answer read with that kind**, in Rust's cache (`forget_token_reads`), in the view's (`forgetTokenReads` in `maintscan.ts`) and in what the next boot paints (the kept scans, and the snapshots' lines with the cell they coloured, `snapWithout`), so the cell reads *not checked* at once and after a restart and the next click asks again rather than showing what the old token was told.

## API keys for Episko's model

Settings › Model lists the APIs Episko's model can be (docs/headless.md). Each entry is
`{id, name, format, baseUrl, quick, strong}` in `cc-episko-apis`, and its key is in the keychain.

- **Sealed per entry id.** `api_keys.rs` stores a key through the same `platform::seal_secret`: a
  login-keychain item under service `episko-api-key` with the entry id as its account on macOS,
  DPAPI on Windows, a 0600 file elsewhere, under `<app_config_dir>/api-keys/<id>.key`. The id is
  minted by the frontend (`api-` and six base-36 characters) and checked on both sides, so it is
  always a safe account and file name. A key must be printable ASCII with no space, quote or
  backslash, because the keychain arm types it unquoted.
- **Nothing returns a key.** `api_keys` lists the ids that have one, `api_key_save` and
  `api_key_forget` write and delete, and only `headless_api.rs` opens one, for the request it is
  about to send. The key field is write-only: emptied once saved and on closing Settings, and
  editing an entry with the field left empty keeps the saved key. *Test* and every job's error
  text have the key taken out.
- **A key goes to the base URL its entry names**, over https, or over plain http only to a server
  on this machine (`localhost`, `127.0.0.1`, `::1`). The slot is the entry id, not the host, so
  two entries on one host keep two keys. Saving an entry whose base URL moved to another server
  (scheme, host or port) with the key field empty deletes the saved key and skips the automatic
  *Test*, so the old key never reaches the new server from this form. A redirect is not followed. A local server such as
  Ollama or LM Studio needs no key, and none is sent when none is saved. Keys are never read from
  `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`.
- **Removing an entry deletes its key**, after an `ask`. If it was the chosen model, the choice goes
  back to Auto. Both keys are `local`, and `cc-episko-apis` is `shared` between channels like
  `cc-claude-accounts`, since the keychain is not split by channel.
