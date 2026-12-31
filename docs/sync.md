# Sync

A small self-hosted server (one binary, one SQLite file) so a user's preferences and spend
follow them between machines, and a team's notes, presence and claims stop making a round trip
through git. The full design is the *Episko Sync Server — Design Plan* doc; this file keeps the
rules code has to obey and the decisions taken on its open questions.

## The rule that decides every other question

**The server is an accelerator over git and `localStorage`, never an authority.** Every feature
works with it down or absent, and a solo user never needs one. Every synced fact keeps a local
source of truth, and the server only makes that fact arrive sooner. `notes.rs` ("a committed
file works on any remote or none") and `claim.ts` ("a hint, never a lock") already took this
stance.

The corollary is the telemetry-health rule, one level up: **when sync is unreachable, the app
says so.** `syncHealth` in `sync.ts` answers `down` once nothing has succeeded for
`SYNC_DOWN_MS`, or when nothing ever has. `down` raises the same red top-bar badge as a dead
telemetry port. `off` (not configured) is silent.

## What may leave the machine

`SYNC_KEYS` in `src/sync.ts` classifies every `cc-` key into one of four classes:

| Class | Treatment |
| --- | --- |
| `pref` | last-writer-wins per key (phase 1) |
| `account` | partitioned by device, summed on read (phase 1) |
| `roster` | path-keyed; waits for project identity (phase 2) |
| `local` | never leaves |

It is an **allowlist**. An unclassified key reads as `local`, and `test/sync.test.ts` fails
until a new key is classified, so every key is a deliberate choice.

**Facts and coordination sync. Anything that changes what runs, or what is permitted, stays in
git or on this machine.** This is why the following are `local`, even though some of them look
like preferences:

- `cc-perm-modes` / `cc-perm-mode`. A synced value could set bypass-permissions on every
  machine.
- `cc-trusted`, `cc-task-*`, `cc-autofetch`, `cc-digest-ok` and `cc-revive`. Each one decides
  something Episko runs, or types, on your behalf.

`tasks.toml`, `[branches] protect` and `[health]` stay git-only for the same reason.

**The privacy floor.** Nothing conversational goes over the wire: no transcripts, prompts, tool
payloads, diffs, file contents or health measurements, except a session you explicitly hand off
on a server with `EPISKO_HANDOFF` on (see below), and Claude's memory files between your own
machines once you switch that on (see *Claude's memory* below). `sync.ts` never touches storage itself.
Callers pass it a getter, and the contract test fails if it imports anything but `./store` or
reaches `localStorage`, `fetch` or Tauri.

## Merge rules

- **Prefs**: newer `at` wins, and a tie goes to the larger device id so every machine agrees.
  A key we would not send is a key we will not take. A JSON value that no longer parses is
  dropped on its own.
- **Usage**: the wire key is `day|device`. `cc-usage` keeps meaning *this machine*, and other
  machines land in `cc-usage-peers`, which `uBuckets`/`daySpend` fold in at read time. A cell
  only grows, and our own device is never taken back from the server.
- **Limits**: the freshest reading wins. An absent window list learned nothing and the held
  reading stands, while `[]` is a real answer (the `model_scoped` rule).
- **Cursors** never rewind.

## Decisions on the open questions

1. Presence is worth an always-on connection. The transport is a **WebSocket** (`tungstenite`
   is already a dependency), driven from Rust.
2. `.episko` files: add a per-project switch that chooses git or the server as the channel, and
   the same place silences the "not written down anywhere" notice. `digest.md` follows the
   switch.
3. Project identity: the **root commit sha** is the primary id (several roots: sort them and
   hash the list). An explicit `[project] id` is not required.
4. `cc-usage-detail`: **re-key by project id**, with a migration. Per-project history that
   cannot be mapped is accepted as lost.
5. One workspace **per team**.
6. The Windows token lives under **DPAPI**, and on macOS in the keychain.
7. No raw audit log. Settings › Sync shows, per stream, what it carries, whom it reaches and how
   much moved this run, plus every preference another machine changed here, as a field-level diff.

## Phasing

| Phase | Delivers | State |
| --- | --- | --- |
| 1. Personal sync | event log, prefs, usage partitioning, limits; one user, one token | built |
| 2. Identity and roster | root-commit ids, the path-keyed stores, the `cc-usage-detail` re-key, shared notes, presence | built |
| 3. Coordination | claims as leases, shown on the shared queue | built |
| 4. Handoff | send a stopped session to another of your machines or a teammate (docs/handoff.md) | built |
| 5. Memory | Claude's per-project memory files between one person's machines | built, off by default on both ends |

There is no synced roster of shelved sessions. A session moves between machines only when
somebody sends it, and the sending row says where it went until the recipient's machine takes
it (docs/handoff.md). Also not built: `episko-server` workspaces beyond the one default. A team
runs one server, which is the per-team answer.

## Where the code lives

Three crates joined by **path dependency**, not a cargo workspace. Each keeps its own
`Cargo.lock` and `target/`, so the release pipeline is unchanged. CI tests and lints the two
sync crates in their own step. Converting to a workspace later is one small PR.

- `episko-proto/` holds the wire types (`ClientMsg`, `ServerMsg`, `Event`, `Stream`). Both
  sides compile against it, so a message's shape cannot drift.
- `episko-server/` is the binary. `store.rs` holds the SQLite log, invites and tokens.
  `serve.rs` runs one thread per WebSocket connection, fans pushes out, and keeps presence in
  memory.
- `src-tauri/src/sync.rs` owns the connection. The socket, backoff and token live in Rust, so
  the token never reaches the webview and the socket survives a reload. It decides nothing
  about what syncs, and emits each server message as `sync-event`.
- `src/sync.ts` holds the rules (tested). `src/synclink.ts` is the driver. `src/syncui.ts`
  draws the badge and the status-bar segment (drawn only while this machine is out of step:
  reconnecting, unreachable, unpaired, or holding settings to review or reload), and `src/syncview.ts` draws the Settings › Sync
  panel.

## How a write travels

`synclink.hookStorage()` replaces `Storage.prototype.setItem`/`removeItem` once, before
anything writes. Every `localStorage` write in the app therefore passes one choke point, and
no call site has to remember sync exists.

1. A `pref` write marks the key **dirty** and stamps it, in `cc-sync-dirty` and
   `cc-sync-stamps`. Both survive a restart, so an edit made offline is still owed later.
2. A flush builds one push. It carries the dirty prefs, every day whose `cc-usage` total grew
   past what the server last took (`cc-sync-sent`), the day's detail split, and the limit
   readings if they changed.
3. The server answers `pushed`. Only then is a key cleared, and only if its stamp has not moved
   since. A key edited again mid-flight stays owed.
4. A reconnect (`welcome`) discards whatever was in flight and rebuilds the push from scratch.

Arriving events are applied through the rules. Remote prefs are written to `localStorage`
**without** marking them dirty, and take effect on the next reload. Settings › Sync and the
status bar say so. Peer spend lands in `cc-usage-peers`/`cc-detail-peers`, and every money
surface reads `dayTotal`/`dayDetail` in `usage.ts`. After applying a batch, the frontend acks
its highest seq, which `sync.rs` persists as the cursor. A crash between the two replays a
batch, and that is harmless because every merge is idempotent.

**Joining an existing setup adopts it.** A newly paired machine does not push its prefs at
once: they wait in `cc-sync-seed` until the first catch-up ends. It then offers only the keys
the server had nothing for, at the oldest possible stamp.

## Who is who

**A person is a name, and a name is claimed once.** Machines under one name share the personal
streams (prefs, spend, limits, roster); a teammate under another name sees only the team ones
(notes, claims, presence). `STREAM_INFO` in `sync.ts` is the table Settings › Sync shows, and the
server's `is_personal` is what enforces it. Three ways in:

- **Registration** (`EPISKO_REGISTER_CODE`, at least 12 characters, off by default): a new person
  pairs with the team code plus their own name. The name must be free (case-insensitive), so the
  team code cannot be used to claim someone else's name and read their settings. A wrong code
  costs 400 ms and is compared in equal time.
- **Add a machine**: a paired machine asks for a one-use code (`Invite` → `Invited`), always for
  its own user. This is how a second machine of yours joins, with the name left empty.
- **Admin invite**: `episko-server invite NAME`, as before (`--user NAME` still works).

`episko-server rename OLD NEW` renames a person in the tokens, the pending invites and the log's
actor column, which is what keeps their personal history theirs. That is the way out of the old
default name `me`, which Settings › Sync points out while it is still in use.

`welcome` carries `devices` (user, device, label) for the whole workspace. An older server
sends none and the last list heard stands (`cc-sync-devices`). A machine paired after this one
connected is named from its next reconnect, and until then it shows as `machine <id>`. The cost
popover, the status bar tooltip and *Usage & spend* split spend **by machine** once any other
machine has spent (`spendSources`).

**A preference from another machine is held until you say yes.** `synclink` never writes one
on arrival. It diffs it against what is here (`prefDiff`: the changed leaves of a JSON value, or
the scalar) and holds it in `cc-sync-pending`, and the review dialog (`syncreview.ts`) opens
showing each setting ticked to apply. Unticked ones keep this machine's value, and *Later* decides
nothing. The stamp is taken on arrival either way, so a declined value is not asked about again,
and a local edit drops whatever was waiting for that key. *Keep mine, always* (also in Settings
› Sync, per setting) adds the key to `cc-sync-exclude`: it is then neither sent nor taken
(`prefOutbox`/`acceptPref` both take the set). Accepted values apply on reload, as before.

## Project identity and the roster

`project_id` (git.rs) answers a folder's id: `git:<root sha>` (several roots sorted and joined
with `+`), or `remote:<owner/repo>` for a repo with no commit yet. It never uses the host, which
an ssh alias rewrites per machine. `synclink` asks once per folder and caches the answer in
`cc-proj-ids`. An id is useful without sync too: `addUsage` files a project's spend under it
(`setProjectKeyer`), and `rekeyDetail` moves name-keyed history onto the one id that name maps
to on this machine. A name that maps to several ids stays under the name, and that loss was
accepted.

The roster (favourites, order, groups, colours, custom icons, per-project agent and gh account)
travels as `roster` events keyed `fav|<id>`, `color|<id>`, and so on, with `order` and `groups`
as whole values. Rules, all in `roster.ts`:

- **Applied one entry at a time**, onto `pathOf(id)`, this machine's checkout of that project.
  An entry for a project not cloned here is **held** in `cc-sync-roster` and applied once an id
  resolves to a local folder.
- **Never send an absence you cannot see.** `mergeWire` carries entries for unknown ids through
  untouched, and keeps unknown ids in their slots in `order`.
- **Revealed entries lose.** An entry that only became visible (a pairing, an id resolving) goes
  at stamp 1 and never over a key the server already holds. Only a real local edit is stamped
  now.
- A group's `collapsed` state stays on this screen.

## Claude's memory: your machines only

Claude keeps per-project memory files in `<project dir>/memory/`, one folder per repo (keyed by
the main checkout, so every worktree shares it). With **both** switches on, `EPISKO_MEMORY` on
the server and Settings › Sync › *Claude's memory* here (`cc-memory-sync`, off by default), they
travel on the personal stream `memory`. A teammate never hears it; for them a memory goes only
inside a handoff, ticked (docs/handoff.md). Rules in `memsync.ts`, disk in `usage.rs`:

- **Keyed `<project id>|<name>.md`**, the name `[A-Za-z0-9._-]+.md` and at most 120 characters.
  `MEMORY.md` never travels: a file written here adds its index line from its own frontmatter,
  and a line the index lost is put back. A line is never taken out, whatever arrives.
- **Payload `{text, sha}`**, or `null` as a tombstone. A tombstone goes only for a file this
  machine saw (`cc-sync-memory`'s `seen` holds the sha each machine last agreed with the server)
  and no longer has. A file over 96 KiB stays home and is never read as removed, and neither is
  anything when the folder is missing or the project's checkout changed (`cc-sync-memory`'s
  `dirs` keeps the one each project is scanned in, so a second clone never reads as a removal).
- **Last writer wins**, except that a write or a removal only replaces the copy this machine
  last agreed on. A file edited here and not sent yet is kept and sent instead, at a
  newer stamp. A first discovery goes at stamp 1, like the roster, and only after the first
  catch-up, so it never undercuts a copy the server already held.
- **A name two machines each had is kept twice.** An arrival for a file this machine never agreed
  on (or any first discovery) never replaces it: it lands beside as `<name>.from-<device>.md`,
  and the local copy goes out anew, so every machine ends with both.
- **Case never folds a name.** `memory.md` is the index on macOS and Windows, so no case of it
  travels, and a name that differs only in case from a file already here is refused.
- **Memory pushes in a batch of its own.** The server refuses a whole push carrying memory while the stream is off, so
  memory never rides with prefs. A push is about half a MiB and 900 events at most, and a key or
  payload the server would refuse (`KEY_MAX`, `PAYLOAD_MAX` once JSON-escaped) never goes. A
  refused push comes back as `error` with `push: true`, which `sync.rs` turns into `pushFailed`
  for that push's id: nothing of it is agreed, and the next `pushed` lands on the next push.
- **Always advertised, applied only when allowed.** The app names `"memory"` in every hello, opted in or
  not: an arrival is **held** in `cc-sync-memory` until this machine has both the switch on and
  a checkout of the project. Advertising only when opted in would leave everything sent before
  behind the cursor.
- **A cursor can still pass memory it was never sent**: an older client acked past it, or the
  server's gate was off. So the first welcome that says `memory` sends `memory_replay`, and the
  server answers with this user's whole (compacted) memory stream in pages that never move the
  cursor; `cc-sync-memory`'s `caught` records that it happened, and a welcome without `memory`
  clears it. The first catch-up waits for the replay before any first discovery is stamped.
- **Held is capped at 2 MiB.** Past it the oldest arrivals for projects not cloned here go first,
  their stamps with them; when anything is let go or dropped, `caught` is cleared, so the next
  connection replays and nothing is lost for good, only late.
- **Driven on focus, on a Claude session's exit and every ten minutes**: apply what is held,
  then scan each project with an id and push what changed. Where auto memory is off
  (`autoMemoryEnabled: false`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY`, or a moved
  `autoMemoryDirectory`), nothing of that project is read or written.

## Shared notes and the work log: where they go is per project

Each project holds one choice (`cc-episko-share`, synced with the roster). It is set in the
project's settings under *The team's* (docs/settings.md), or quickly from Project menu › **Sharing**:

| Mode | Notes and work log |
| --- | --- |
| **Git** (the default) | Committed in `.episko/notes.toml` and `.episko/digest.md`, as before. With sync on, the server also carries them, so the team sees them before anyone pushes. |
| **Sync server** | Only the server carries them. Nothing is written into the repo, and no consent dialog appears, because choosing the mode is the consent. |
| **Nowhere** | Nothing is shared and nothing is offered. Notes a teammate committed still show. |

- **Notes** travel on the team stream `notes`, keyed `<project id>|<note id>`, with last writer
  wins. The dashboard shows the committed file and the server's copy as one list, one row per
  id, and the later `at` wins a disagreement (`sharedNow`).
- **Work-log lines** travel as `digest|<project id>|<day>` and seed the day's project sentence.
  A line from the file wins over the server's. The payload is `{line, covers}`, where `covers`
  holds the 12-character prefixes of the commits it summarised. A machine holding a closed day's
  commits that the line never saw redoes the line once per run, with the old line among the
  facts, and publishes the **union** of both covers (`digestMisses`, `digestCover`). Two machines
  that each lack the other's commits therefore converge rather than overwrite each other. A
  legacy plain-string line covers an unknown set and is trusted as it stands.
- **A shared project's spend is the team's to see.** Each machine adds
  `spend|<project id>|<day>|<device>` beside its detail push, for every project not set to
  Nowhere. The dashboard band then shows *your spend* beside *project spend*, broken down per
  person (`teamSpend`). Your own machines are left out of that breakdown, since your figure
  already includes them.
- **The channel is the team's; Nowhere is yours.** Choosing Git or Sync server publishes
  `share|<project id>` on the notes stream, and every teammate's checkout follows it, unless they
  chose Nowhere. Without this, one teammate left on Git would keep committing the file the
  others had moved off the repo.
- **Moving off the repo**: the project's settings offer *Move to the server* for
  a project not on Git that still has the file. It publishes every day in the file, deletes it,
  and commits that one path (`commit_digest_removal`: `git commit --only -- .episko/digest.md`,
  so anything the user had staged stays staged and out of the commit). Pushing stays the user's.
- **The "Not written down anywhere" offer** appears only in Git mode. Its **Don't offer this**
  button silences it for one project (`cc-digest-no`).

`tasks.toml`, `[branches] protect` and `[health]` never take this route, whatever the mode.
They change what runs or what is permitted.

## Running the server

```sh
cd episko-server && cargo build --release
EPISKO_DB=/srv/episko.db ./target/release/episko-server          # listens on 127.0.0.1:7878
EPISKO_DB=/srv/episko.db ./target/release/episko-server invite Ana   # prints EPSK-XXXX-XXXX
EPISKO_REGISTER_CODE=a-long-team-code ./target/release/episko-server  # or: people join themselves
```

It binds localhost and does not terminate TLS; put Caddy or Tailscale in front. The backup is
`cp episko.db`. `episko-server devices` lists paired machines, and `revoke <device>` shuts one
out; the app then halts and asks to pair again rather than retrying. Every six hours the server
compacts: an event superseded by a newer one of the same key goes once it is older than
`EPISKO_RETENTION_DAYS` (30). The latest per key always stays (per user on a personal stream,
since teammates share project ids), so a device that was away for months still converges.
Docker: `episko-server/Dockerfile` and `docker-compose.yml`
(`episko-server/README.md`), with settings in an untracked `.env` and proxy wiring in an untracked
`docker-compose.override.yml`, so `update.sh` moves a deployment between release tags without a
merge. **Every variable is optional and defaults to the old behaviour**; `.env.example` lists them
and a test in `main.rs` fails when one the source reads is missing from it or from `USAGE`.

**Handoff is off unless the server switches it on.** Handing a session to another machine
(docs/handoff.md) is the only feature that puts a transcript on the server, so it waits for
an operator to opt in:

| Variable | Default | |
| --- | --- | --- |
| `EPISKO_HANDOFF` | off | `1`, `true`, `yes` or `on` turns it on |
| `EPISKO_HANDOFF_TTL_HOURS` | `72` | how long an unclaimed handoff is held; clamped to 1..=720 |
| `EPISKO_HANDOFF_MAX_MB` | `64` | the largest blob accepted; clamped to 1..=1024 |

`welcome` always carries `handoff: {enabled, max_bytes, part_bytes, ttl_ms}`, `enabled: false`
included, so an app can tell a server with it off from an older server that never sends the
field. The TTL sweep runs every ten minutes whether or not it is on, so a blob held before an
operator switched it off still dies on schedule. A proxy must pass ~1 MiB WebSocket messages.

**The memory stream is off unless the server switches it on.** `EPISKO_MEMORY` (`1`, `true`,
`yes` or `on`; default off) lets one person's machines share Claude's per-project memory files on
the personal stream `memory`, which no teammate ever hears. `welcome.memory` says whether it is
on. A connection hears memory events, live or in its catch-up, only when its `hello.features`
named `"memory"` and the stream is on; switching it off stops serving what is stored too. A push
carrying one is `bad_message` while the stream is off or unasked, and the whole push is
refused, so a client sends memory in a batch of its own.

**A proxy in front: extra headers.** Every handshake, the pairing one included, carries
whatever `Name: value` headers Settings › Sync holds. That covers Traefik basic auth,
ForwardAuth on a header, and a Cloudflare Access service token (`CF-Access-Client-Id` +
`CF-Access-Client-Secret`). The rules:

- `parseHeaders` (sync.ts) and `check_headers` (sync.rs) each refuse the handshake's own
  headers (`Host`, `Upgrade`, `Sec-WebSocket-*`, …).
- Values are sealed beside the token (`Secret::Headers`, stored as hex JSON so the keychain arm
  can type it) and are **write-only**: status carries `headerNames` only.
- A 401, 403 or redirect from the proxy becomes a sentence naming the fix (`refused`), and the
  connection keeps retrying.
- A login-page redirect (browser SSO) cannot work, because nothing follows it.

**Testing against the real binary.** The ignored test `two_devices_meet_through_a_real_server`
in `sync.rs` pairs two devices through a running server and checks that a push arrives. Set
`EPISKO_E2E_URL` and `EPISKO_E2E_CODES` (two fresh invites, comma-separated), then run
`cargo test -- --ignored two_devices_meet`.

**The conversation.** A client sends `pair {code, label, user?}` and gets back `paired {token,
user, device}`; `user` is read only with the registration code. It then sends `hello {token, since, protocol, features?}` and gets `welcome`, followed by
`events` pages until `more` is false (and then `handoff_list`, if `features` named `"handoff"`). After that it pushes with `push {events}`, answered by
`pushed {seqs}`, and hears the other devices' pushes as `events`. The rules the server enforces:

- It mints the device id, so two machines with one label never share a usage cell.
- It stamps `actor`/`device` from the token, whatever the client sent.
- It stores only a hash of each token.
- It refuses a mismatched protocol with `error {code: "protocol"}` rather than misreading it.
- **It never sends a peer what it did not advertise.** `hello.features` is opt-in: a connection
  without `"handoff"` hears no `handoff*` message, even one addressed to its own user, and a
  `handoff*` it sends anyway is `bad_message`, as on an older server. The `memory` stream follows
  the same rule with `"memory"`. That is what lets the channel ship without a `PROTOCOL`
  bump. What a device last advertised is kept per token, so
  `welcome.devices[].handoff` tells the app which machines can receive one.
