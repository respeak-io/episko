# Headless jobs

Episko asks a model a question of its own in a few places: the Trail's day sentence, the handoff
brief, the fleet's `ask_session`, and the read-only agent behind *Describe*, *Propose* and the
sweep's checks. Each of these runs without a pane, without a PTY and without typing anything,
and each goes through `src-tauri/src/headless.rs`. That module holds one adapter per backend;
the callers decide what to ask and how to read the answer.

## Job kinds

| Kind | What it is | Today's callers |
| --- | --- | --- |
| `ask` | one question, no tools, no session, an answer in prose or filling a JSON Schema | `episko_ask` (Settings › Model's *Test*, Ask Episko in ⌘K: docs/ask.md), `summarize_day` on Codex or an API |
| `fork_ask` | a question to a forked copy of one session's conversation | `handoff_brief`, `ask_fork` |
| `read_agent` | a look around one project, reading and searching only, streamed as steps | `propose_toml` (`propose_deploy`, `propose_stack`, `propose_maint`, `sweep_check`) |

`summarize_day` takes Episko's model and the `quick` tier. On Claude it runs `ask_plain`, the
day-sentence argv as it shipped (`-p <prompt> --model haiku`, the user's hooks and MCP servers
loaded); moving that onto the hardened `ask` is a behaviour change of its own. On Codex or an
API it runs `ask`. With no backend at all it still answers a cached sentence, asks nothing, and the band says
there is no model.

The Fleet's tool agent is not a headless job. It is a PTY pane with Episko's MCP server
(docs/mcp.md), so it needs a CLI, and its engine is chosen by the launch path.

## Backends

Every job takes a `BackendSpec`, the backend the frontend resolved, sent with the invoke:
`{kind: "claude" | "codex" | "api", entryId?, format?: "openai" | "anthropic", baseUrl?, quick?,
strong?, contextWindow?}`. Rust keeps no static copy of the setting. It never carries a secret: an API entry's
key stays in the OS keychain under its entry id (docs/accounts.md § API keys).

A job asks for a tier, `quick` or `strong`, and the backend maps it to a model. Claude uses
`quick`/`strong` from the spec when given, else `haiku` and `sonnet`. Every Claude model id goes
through `model_or`, so a value shaped like a flag falls back to the alias and never reaches
argv. An API entry uses its own two ids; a blank one borrows the other.

Claude and Codex (`headless_codex.rs`) run every job. An API entry runs `ask`
(`headless_api.rs`) and `read_agent` (`headless_tools.rs` and `headless_plan.rs`, Episko's own
reading). `fork_ask`
needs the session's own transcript, so it refuses an API by name. Codex has no fixed tiers: `quick` and `strong` are the ids in
`cc-episko-codex`, and a blank one is Codex's own configured default.

## Episko's model (`cc-episko-model`, `src/eskmodel.ts`)

- The choice is `auto`, `claude`, `codex` or `api:<entryId>`, stored `local` and `own` per
  channel. The APIs are `cc-episko-apis`; Codex's two model ids are `cc-episko-codex`
  (`{quick, strong}`, `local`, `own`). Every read narrows (`clampChoice`, `clampApis`,
  `clampCodex`); an unknown choice, such as one from a later build, reads as Auto. The `codex` id
  comes from `src/providers/ids.ts`, since no vendor literal may sit outside `src/providers`.
- `resolveBackend` turns the choice into a `BackendSpec` at each call site. Auto takes Claude when
  `claude_found` says a `claude` is there, then Codex when the agent list has it installed, then
  the first API, else nothing. Until a probe answers, an explicit choice counts as there, so
  nothing changes at boot; Auto takes Codex only once it is known. A choice naming a removed API
  reads as Auto. A CLI that `login_state` calls signed out counts as missing (docs/setup.md). With
  nothing, the caller says so instead of asking (`noModelNow`).
- Codex is offered only while it is installed (`list_agents`, the same detection as the agent
  picker), and so is the *Codex models* row.
- The setting decides Episko's own questions, and the reads behind Describe, Propose and the
  sweep's checks: each invoke carries `backend: episkoBackend()`, and a missing one is Claude. With
  no model at all the click says so (`noModelNow`) and starts nothing. A fork-ask (`ask_session`,
  the handoff brief) runs on the asked session's own agent.

## Codex (`headless_codex.rs`)

- One `codex app-server` per job, with no transport flag: stdio is the default in every version
  (`--stdio` is a later alias that 0.92 refuses). It is the binary Codex panes resolve
  (`resolve_cli`), started like a pane's App Server (`process_command`: std runs an npm
  shim through `cmd.exe` and quotes it) with no console window and the augmented PATH. JSON-RPC lines over its pipes:
  `initialize`, `initialized`, `config/read` for the job's folder, then `thread/start` or
  `thread/fork`, then `turn/start` with the prompt as text input and the schema as
  `outputSchema`. The prompt and the schema never reach argv, so a shim is fine for both.
- Every thread is `sandbox: "read-only"`, `approvalPolicy: "never"` and `ephemeral: true`. Codex
  documents an ephemeral thread as never materialised on disk, so an `ask` leaves no rollout and
  no row in Codex's History; it also runs in `scratch_cwd()`. A fresh thread whose `thread/start`
  answer still has a `path` (or `ephemeral: false`) was kept by a Codex that ignores the flag, so
  it is archived afterwards like a fork. A request the server makes anyway (an approval, a
  question for the user, a tool call) is answered no.
- `ask` and `fork_ask` run with no tools, the way Claude's `--tools ""` does. Each thread's
  `config` turns off the shell (`features.shell_tool`, `unified_exec`), web search
  (`web_search: "disabled"` and the feature flags), apps, plugins, hooks, image tools, sub-agents
  and asking the user, and every MCP server `config/read` lists, user's and project's, as
  `mcp_servers.<name>.enabled = false`. A dotted key keeps the server's own settings; a whole
  `mcp_servers` table would replace them and fail. Codex ignores feature keys it does not know,
  so 0.92's names and later ones are both sent. What stays on: the plan tool (`update_plan`,
  which only records steps), `apply_patch` where a model has it (the read-only sandbox refuses
  every write), and any tool a later Codex adds under a name not listed in `OFF`. `read_agent`
  keeps the shell, still read-only, and loses the rest.
- The answer is the last `item/completed` of type `agentMessage` on the job's own thread; the run
  ends at that thread's `turn/completed`. A failed turn reports `turn.error.message` (or the last
  `error` notification that will not be retried). With a schema, the answer must be a JSON object.
- `fork_ask` forks by thread id (`excludeTurns`, ephemeral where the Codex supports it), asks the
  fork, and then archives it in every case: an answer, a failed turn, a timeout or a stop. If the
  server died with the fork in it, a fresh one archives it. The question goes to the fork, never
  to the session's thread, and never over a pane's own App Server, whose observer would take a new
  root thread for a `/clear`. It answers in Claude's envelope (`result`, `structured_output`), so
  `ask_fork` reads both the same way. `ask_session` maps `haiku` to Codex's quick id and `sonnet`
  to its strong one, and retries nothing.
- `read_agent` on Codex is an ephemeral thread in the project folder, read-only and never asking,
  so it can read but never write or run anything that needs a yes. Its `commandActions` (read,
  search, list files) become the Read, Grep and Glob steps ./proposing draws.
- A timeout, `stop_ask` and `stop_propose` kill the App Server with its process tree
  (`kill_tree`, the whole process group on unix: the npm shim's node and the native binary with
  it). `stop_propose` sets the job's stop flag rather than killing a pid.
- There is no minimum version. A Codex too old for this is found when it answers: a method it
  does not know (-32601, or serde's *unknown variant*), or an App Server that refuses a flag
  (clap's *unexpected argument*), should one ever be added. Either becomes `Codex <version> is too
  old for this; update it`, the version read from `codex --version`. Codex 0.92 has every method
  this uses.

## The API adapter (`headless_api.rs`)

- `reqwest`'s async client with rustls and the ring provider, the one the updater already pulls
  in (`rustls-no-provider`, so `client` installs ring first). A 10s connect timeout and 120s in
  all. Redirects are not followed, and a server on this machine is reached with no proxy.
- OpenAI format: `POST {baseUrl}/chat/completions`, `Authorization: Bearer` when a key is saved.
  A schema goes as `response_format: {type: "json_schema", json_schema: {name, schema}}`.
- Anthropic format: `POST {baseUrl}/v1/messages` (a base ending in `/v1` is not doubled),
  `x-api-key` and `anthropic-version: 2023-06-01`, `max_tokens` 4096. A schema is a forced tool
  call (`tools` with `input_schema`, `tool_choice: {type: "tool"}`), and its `input` is the answer.
- When a server answers 400 or 422 to a typed schema, the request goes again with the schema
  asked for in words, and the first JSON object in the reply is taken (bare, fenced or inside a
  sentence).
- Errors say what to fix: a refused key (401, 403), a wrong address or model (404), a rate limit
  (429), a redirect, a server that is not running. The key is taken out of every error text.

## The API read-agent (`headless_tools.rs`, `headless_plan.rs`)

An API has no tools of its own, so for `read_agent` Episko reads the project itself, on the
entry's `strong` model. How depends on the model's context window. From 128,000 tokens
(`LOOP_MIN`) it runs a tool loop, and the whole conversation goes out on every turn. Below that
it plans, reads and takes notes, so that no request grows with the project.

### The window (`headless_window.rs`)

- Asked of the server at the start of each read: on the base URL's own scheme, host and port, with
  the entry's key, a 3 s timeout and no redirect, so the key goes nowhere else. A server that
  answers neither question (a 404, anything that is not the shape below) is simply one that does
  not say.
- Ollama: `GET /api/ps` gives a loaded model's `context_length`, the window it runs with. For a
  model not loaded, `POST /api/show`: a `num_ctx` in its parameters, else Ollama's default, read
  as 4,096 and never more than the model's own `context_length`. Ollama picks 4k, 32k or 256k by
  VRAM, and `OLLAMA_CONTEXT_LENGTH` overrides that; its API tells neither for a model not loaded.
- LM Studio: `GET /api/v1/models`, the loaded instance's `config.context_length`. The
  `max_context_length` of a model not loaded is what it could hold; LM Studio loads it with its
  own setting, often far less. So that number counts only as a guess, 32,768 at most.
- A model that Ollama or LM Studio has not loaded is loaded before anything is planned (`settle`):
  one request for one token, then the question again, and the running number counts. The guesses
  above stay only where the model still does not show as loaded.
- The entry's *Context window* field (Settings › Model) counts where the server says nothing, or
  only a guess about a model not loaded; a running model's number and a Modelfile's `num_ctx` win
  over it. With neither, a read plans for 32,768 tokens.
- One request may carry half the window at 3.5 bytes a token (`room`): 7,168 bytes at 4k, 56 KiB
  at 32k. The other half is the answer's. `api_window` answers the same question for *Test*,
  and loads the strong model the same way, which may be another one than *Test* just asked.

### Under 128k: plan, read, notes (`headless_plan.rs`)

1. Plan. The model gets the request and the project's files, one `path (size)` per line from the
   same walk the tools use. Folders open shallow first, and one that would not fit stays folded
   as `dir/ (N files, size)`. The model names up to 12 files or globs and up to 4 regular
   expressions, as JSON: in words, then on its last of 3 turns through `response_format` or a
   forced tool. Paths named in prose or in a wrong shape count too. In the first round an empty
   list is asked again, and a plan that still names nothing ends the read with that: an answer
   would be invented. From 16k on it may look first with `list_dir`, `glob` and `grep`; only the
   last turn's results go along, cut to a third of what is left.
2. Read. Episko reads the chosen files through the jail, at most 256 KiB each and 512 KiB in
   all, and runs the searches. Files named by path come before what a glob or folder matches, and
   a notice says how many past the 12 were not read. When the files fit beside every note in
   full, the answer call gets them whole, and may ask instead for more files with notes of what it
   learned (`{"more": […], "notes": …}`).
   Otherwise each file goes to a note call, a large one in parts by line, asked for the facts the
   request needs with their line numbers.
3. At most two more rounds, each planned from the notes and never from earlier file text. Then
   the answer, from the notes alone when there are any.

Each note is asked to keep to its part of what the answer has room for. When they come out longer
than that, merge calls write them again shorter before the answer, in groups that fit one
request, each held to an equal share. A plan has less room than the answer, so it sees every
note, the long ones shortened. Refusals and limits are notices, kept apart in a small space of
their own so that they never take a fact's place.

Every body is measured before it goes out, and what does not fit is folded, cut or taken in
parts. A window that cannot hold the request and the tree's top level fails at once with its size
and what to change, and sends nothing. A refused path or a missing file becomes a notice. A read
sends at most 40 requests. Two are always kept for the answer and its retry in words, and as many
as the notes need to be merged; no further round starts without room for a plan and a note. It
stops taking notes with a quarter of its 300 s left. A server that answers 400 to the tools gets a
plan without them. In the Anthropic format the typed answer is a tool too, so there the plan and
the answer are then asked for in words, with no tool in the request.

Known windows: Ollama's 4k default reads in many small steps, and a large project may not fit at
all; 16k or more reads comfortably. A hosted API reports nothing, so set the field (200000 for a
200k model) to get the tool loop.

### From 128k: the tool loop (`headless_tools.rs`)

It sends the prompt with four tool definitions, runs each tool call the model makes, sends the
results back, and repeats until the model answers in prose.

- The tools: `list_dir(path)`, `read_file(path, offset?, limit?)` (numbered lines, 400 by default,
  at most 64 KiB a call, no file over 10 MiB), `glob(pattern)` (`*`, `?`, `**`, `{a,b}`; a
  pattern with no `/` matches names at any depth) and `grep(pattern, path?)` (a `regex` regular
  expression, which runs in linear time; files over 1 MiB and binary files skipped, 64 MiB scanned
  and 100 matches at most). Nothing writes,
  runs a command or reaches the network.
- The jail. Every path is joined to the project's canonical folder and canonicalised, so every
  symlink, junction and 8.3 name is followed, and refused unless it is still inside. Refused before
  anything touches the disk: a `\\server` or `//server` path (Windows would authenticate to it), a
  drive-relative or verbatim prefix, a `:` in a name (an NTFS stream) and a device name (`CON`,
  `NUL`, `COM1`). Refused by name, asked for or reached through a link: `.git` and anything in it,
  `.ssh`, `.gnupg`, `.aws`, `.docker`, `.kube`, `.env*` (a folder too, with everything in it),
  `*.env`, `*.tfvars`, keys and certificates (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*` and the
  other ssh key names) and credential files (`.netrc`, `.npmrc`, `.pypirc`, `.git-credentials`,
  `.mcp.json`). A hard link is the file itself and cannot be told apart.
- Walks (`glob`, `grep` over a folder) never follow a link and never enter `node_modules`, `target`
  or `.git`; they stop after 50,000 entries, and at the next entry once Stop is pressed or the
  300 s are up. `list_dir` hides `.git` and secret files. A glob is matched by table, its repeated
  `**` folded into one, so no pattern costs more than its length times the path's depth.
- A refused path, a missing file or a bad pattern goes back to the model as the tool's error
  (`is_error` on Anthropic, `Error: …` on OpenAI), and the loop goes on.
- Caps: 12 model turns, 512 KiB of tool output in all (less where half the window, beside the
  request, holds less), and the read's 300 s. The last turn, or the
  first after the budget is spent, sends `tool_choice: none`, asks for the answer now and repeats
  the request; a model that still calls a tool fails the read. A stop (`stop_propose`) or the deadline drops the HTTP
  request in flight: `Conn::post` runs it as a task and aborts it.
- With a schema (no caller sends one yet), Anthropic gets an `answer` tool all along and a forced
  `tool_choice` on the last turn; OpenAI gets `response_format: json_schema` on the last turn, and
  a server that answers 400 or 422 to it is asked in words, as `ask` does.
- Each tool call becomes the Read, Glob or Grep step ./proposing already draws.
- A model must support tool calls. One that does not usually answers 400, and the read shows the
  server's own words.
- `read_agent` refuses the home folder on every backend before anything starts (`pty::is_loose`):
  sessions without a project run there, and it holds no project but every secret.


## Invariants

- A new job's prompt goes on stdin, never in argv. `claude -p` with no prompt argument reads
  stdin to EOF. The 8,191-character `cmd.exe` limit on an npm shim, and the shell parsing
  there, never apply to the prompt. The older jobs keep their argv prompts until a change
  says otherwise.
- A schema still rides in argv (`--json-schema`), so `episko_ask` caps it at 4,000 bytes,
  and `ask` refuses one when `claude` is an npm shim (`prompt_arg_safe`), the way `ask_fork`
  refuses a question. A prose ask still works on a shim.
- The hardened `ask` loads nothing of the user's: `--tools "" --settings
  {"disableAllHooks":true} --strict-mcp-config --mcp-config {"mcpServers":{}}
  --no-session-persistence`, plus `--output-format json` always (its `is_error` is the only
  failure print mode reports; streamed, the same object is the `result` line) and
  `--json-schema` when a schema is given.
- `ask` and `ask_plain` run in `scratch_cwd()`, which History skips by path
  (`scan_history_in`). Any other folder would put Episko's own questions into History.
- `fork_ask` runs on the session's own provider, never on the setting, since only that
  provider can read the transcript. The fork is deleted after every run (`discard_fork`), so
  the pane, its transcript and History stay untouched.
- No job types into a PTY, so the two places Episko presses Enter stay two.
- An `episko_ask` with an `askId` can be ended by `stop_ask`: a CLI run is killed with its
  process tree (`kill_hard`, or `kill_tree` for Codex's App Server), an API call's task is
  aborted, and the invoke answers `stopped`.
- A job is a child of Episko, so the external-session list never shows it.

## Streaming

An `episko_ask` with an `askId` also streams: `ask-text` events `{askId, text}`, the whole raw
reply so far, at most one every 50 ms (`text_to`). Whole rather than a delta, so a piece skipped
is in the next one and a reply that starts over replaces itself. The invoke still answers with the
finished, parsed reply, and a caller that shows nothing while it waits streams nothing.

- Claude: `--output-format stream-json --verbose --include-partial-messages` in place of `json`.
  With a schema, Claude Code fills it through its `StructuredOutput` tool, so the reply is that
  call's `input_json_delta` pieces (`Typing`); prose and thinking beside it are skipped.
- Codex: `item/agentMessage/delta` notifications of the job's own thread, one text per item.
- An API: `stream: true`, the `data:` lines put back together (`Pieces`) into the body the same
  request would have had in one piece, so `read_answer` reads both. A stream that ends without
  `[DONE]`, a `finish_reason` or `message_stop` is an error, never half an answer. A server that
  ignores `stream` and answers in one JSON body is read as before. A 400 or 422 that names
  `stream` (OpenAI's answer to an organisation it has not verified) goes again unstreamed.

## Tests

`headless.rs`'s unit tests pin every job's exact argv. They also cover the stdin plumbing,
with `git hash-object --stdin` standing in for the CLI. `headless_api.rs`'s tests build each
format's request and read canned answers and error bodies; none touches the network.
`headless_tools.rs`'s tests check the jail (`..`, absolute paths, a symlink out of the project on
unix, a junction on Windows, secret names, network and stream paths) and drive the whole loop
against a local `tiny_http` server scripted per format: a tool call, a tool error, a refused path,
the structured answer, the turn and byte caps, a typed answer refused then asked in words, a stop
and a deadline mid-request. `headless_plan.rs`'s run whole reads the same way: a 4k window over a
project far larger than it (no request may exceed the room), the request limit reached in the
middle of the notes, notes that outgrow the answer (every fact must reach it), files that fit and
files that fit only without the notes, a follow-up round, a plan in the wrong shape, a server that
takes no tools, a stop in the middle of note-taking, a window too small to plan, and the tree
folding to fit; those that take notes run on both formats. `headless_window.rs`'s stand in for
Ollama and LM Studio, loaded, not loaded and loaded by the read, a 404 and garbage, and check
that a redirect never carries the key to another host. A real API
is a RELEASE.md check (Settings › Model's *Test*). `claude_cli_answers_a_hardened_ask_from_stdin`
runs the real CLI and spends a few tokens, so it is `#[ignore]`d and listed in RELEASE.md § 1.

`headless_codex.rs`'s tests drive the real spawn, pipes and kill against a scripted App Server:
the test binary runs itself as `fake_codex_peer` (an `#[ignore]`d test that does nothing by hand)
with the scenario in `EPISKO_FAKE_CODEX`, and logs every line it was sent. They cover an ask with
a schema and its tool lockdown, a read that keeps the shell, a prose ask, a failed turn, a
timeout, a stop, a fork archived after an answer, a failure and a timeout, a fresh thread Codex
kept on disk, and the too-old mapping for an unknown method and a refused flag.
`codex_cli_answers_an_ephemeral_ask` and `codex_cli_forks_asks_and_archives` run the real Codex
(RELEASE.md § 1 and § Codex as Episko's model).
