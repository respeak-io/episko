# Headless jobs

Episko asks a model a question of its own in a few places: the Trail's day sentence, the handoff
brief, the fleet's `ask_session`, and the read-only agent behind *Describe*, *Propose* and the
sweep's checks. Each of these runs without a pane, without a PTY and without typing anything,
and each goes through `src-tauri/src/headless.rs`. That module holds one adapter per backend;
the callers decide what to ask and how to read the answer.

## Job kinds

| Kind | What it is | Today's callers |
| --- | --- | --- |
| `ask` | one question, no tools, no session, an answer in prose or filling a JSON Schema | `episko_ask` (Settings › Model's *Test*, Ask Episko in ⌘K: docs/ask.md), `summarize_day` on an API |
| `fork_ask` | a question to a forked copy of one session's conversation | `handoff_brief`, `ask_fork` |
| `read_agent` | a look around one project with Read, Glob and Grep only, streamed as steps | `propose_toml` (`propose_deploy`, `propose_stack`, `propose_maint`, `sweep_check`) |

`summarize_day` takes Episko's model and the `quick` tier. On Claude it runs `ask_plain`, the
day-sentence argv as it shipped (`-p <prompt> --model haiku`, the user's hooks and MCP servers
loaded); moving that onto the hardened `ask` is a behaviour change of its own. On an API it runs
`ask`. With no backend at all it still answers a cached sentence, asks nothing, and the band says
there is no model.

The Fleet's tool agent is not a headless job. It is a PTY pane with Episko's MCP server
(docs/mcp.md), so it needs a CLI, and its engine is chosen by the launch path.

## Backends

Every job takes a `BackendSpec`, the backend the frontend resolved, sent with the invoke:
`{kind: "claude" | "codex" | "api", entryId?, format?: "openai" | "anthropic", baseUrl?, quick?,
strong?}`. Rust keeps no static copy of the setting. It never carries a secret: an API entry's
key stays in the OS keychain under its entry id (docs/accounts.md § API keys).

A job asks for a tier, `quick` or `strong`, and the backend maps it to a model. Claude uses
`quick`/`strong` from the spec when given, else `haiku` and `sonnet`. Every Claude model id goes
through `model_or`, so a value shaped like a flag falls back to the alias and never reaches
argv. An API entry uses its own two ids; a blank one borrows the other.

Claude runs every job. An API entry runs `ask` only (`headless_api.rs`). `fork_ask` needs the
session's own transcript and `read_agent` needs tools, so both refuse an API by name, and a Codex
backend is refused everywhere until its adapter lands.

## Episko's model (`cc-episko-model`, `src/eskmodel.ts`)

- The choice is `auto`, `claude` or `api:<entryId>`, stored `local` and `own` per channel. The
  APIs are `cc-episko-apis`. Every read narrows (`clampChoice`, `clampApis`); an unknown choice,
  such as one from a later build, reads as Auto.
- `resolveBackend` turns the choice into a `BackendSpec` at each call site. Auto takes Claude when
  `claude_found` says a `claude` is there, else the first API, else nothing; until the probe
  answers, Claude counts as there, so nothing changes at boot. A choice naming a removed API reads
  as Auto. With nothing, the caller says so instead of asking (`NO_MODEL`).
- The setting decides Episko's own questions only. A fork-ask (`ask_session`, the handoff brief)
  runs on the asked session's own agent, and `read_agent` (Describe, Propose, the sweep's checks)
  stays on Claude: without a `claude` it answers that reading a project needs Claude Code.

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
  failure print mode reports) and `--json-schema` when a schema is given.
- `ask` and `ask_plain` run in `scratch_cwd()`, which History skips by path
  (`scan_history_in`). Any other folder would put Episko's own questions into History.
- `fork_ask` runs on the session's own provider, never on the setting, since only that
  provider can read the transcript. The fork is deleted after every run (`discard_fork`), so
  the pane, its transcript and History stay untouched.
- No job types into a PTY, so the two places Episko presses Enter stay two.
- An `episko_ask` with an `askId` can be ended by `stop_ask`: a CLI run is killed with its
  process tree (`kill_hard`), an API call's task is aborted, and the invoke answers `stopped`.
- A job is a child of Episko, so the external-session list never shows it.

## Tests

`headless.rs`'s unit tests pin every job's exact argv. They also cover the stdin plumbing,
with `git hash-object --stdin` standing in for the CLI. `headless_api.rs`'s tests build each
format's request and read canned answers and error bodies; none touches the network. A real API
is a RELEASE.md check (Settings › Model's *Test*). `claude_cli_answers_a_hardened_ask_from_stdin`
runs the real CLI and spends a few tokens, so it is `#[ignore]`d and listed in RELEASE.md § 1.
