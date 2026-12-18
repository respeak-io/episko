# Headless jobs

Episko asks a model a question of its own in a few places: the Trail's day sentence, the handoff
brief, the fleet's `ask_session`, and the read-only agent behind *Describe*, *Propose* and the
sweep's checks. Each of these runs without a pane, without a PTY and without typing anything,
and each goes through `src-tauri/src/headless.rs`. That module holds one adapter per backend;
the callers decide what to ask and how to read the answer.

## Job kinds

| Kind | What it is | Today's callers |
| --- | --- | --- |
| `ask` | one question, no tools, no session, an answer in prose or filling a JSON Schema | `episko_ask` (nothing calls it yet) |
| `fork_ask` | a question to a forked copy of one session's conversation | `handoff_brief`, `ask_fork` |
| `read_agent` | a look around one project with Read, Glob and Grep only, streamed as steps | `propose_toml` (`propose_deploy`, `propose_stack`, `propose_maint`, `sweep_check`) |

`summarize_day` runs `ask_plain`, Claude's day-sentence argv as it shipped (`-p <prompt>
--model <m>`, the user's hooks and MCP servers loaded). Moving it onto the hardened `ask` is a
behaviour change of its own, not a refactor.

The Fleet's tool agent is not a headless job. It is a PTY pane with Episko's MCP server
(docs/mcp.md), so it needs a CLI, and its engine is chosen by the launch path.

## Backends

Every job takes a `BackendSpec`, the backend the frontend resolved, sent with the invoke:
`{kind: "claude" | "codex" | "api", entryId?, format?: "openai" | "anthropic", baseUrl?, quick?,
strong?}`. Rust keeps no static copy of the setting. It never carries a secret: an API entry's
key stays in the OS keychain under its entry id.

A job asks for a tier, `quick` or `strong`, and the backend maps it to a model. Claude uses
`quick`/`strong` from the spec when given, else `haiku` and `sonnet`. Every model id goes
through `model_or`, so a value shaped like a flag falls back to the alias and never reaches
argv.

Only the Claude adapter is built. A Codex or API backend is refused with an error that names
it.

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
- A job is a child of Episko, so the external-session list never shows it.

## Tests

`headless.rs`'s unit tests pin every job's exact argv. They also cover the stdin plumbing,
with `git hash-object --stdin` standing in for the CLI. `claude_cli_answers_a_hardened_ask_from_stdin`
runs the real CLI and spends a few tokens, so it is `#[ignore]`d and listed in RELEASE.md § 1.
