# Coding-agent provider contract

Episko has one cockpit and several ways to feed it. Shared features depend on
capabilities; only provider adapters depend on vendor protocols.

```text
Claude hooks/statusLine ──────┐
Codex App Server ─────────────┼─ provider-neutral state/events ─ Sess ─ shared UI
Antigravity statusLine/hooks ─┤
agent protocol ───────────────┘   (OMP, OpenCode: an extension inside the agent translates)
```

An agent nobody on the team runs is not integrated here: its extension speaks Episko's
agent protocol from inside the agent instead (`docs/agent-protocol.md`). Such a provider is
a folder in episko-integrations, vendored into `src/providers/integrations.json`; the
registry adds one shared `protocolEvents` entry per vendored integration, so it needs no
vendor module and no hand-written row on either side.

An agent with no structured integration still gets the PTY, worktree, project,
terminal and git features. It advertises no session capabilities and is shown honestly
as terminal-only. Never infer trusted state by scraping a TUI's text.

## The boundaries

- `src/providers/manifest.json` is the single capability matrix consumed by the
  frontend and Rust's `list_agents`. A capability is a user-visible promise, not a
  transport detail.
- `episko-tools` promises that a pane takes Episko's MCP server and starts on a brief
  at spawn (Claude: `--mcp-config` and argv; Codex: `-c` overrides on its App Server and
  a first `turn/start`). `start_session` and the Fleet agent run only on such a provider
  (`takesBrief`; docs/mcp.md), and `agent::takes_brief` refuses both for any other.
- `src/providers/index.ts` is the frontend registry for normalized event/history
  adapters and provider-owned launch-policy choices. Shared modules call the registry
  rather than importing `codex.ts` or a future vendor module.
- `src/providers/<provider>.ts` translates native payloads into `AgentEvent` and maps
  public history data into `HistEntry` / transcript messages.
- `src/providers/control.ts` owns provider-specific approval routing.
- `src/agents.ts` owns the normalized event vocabulary and the only shared reducer
  into `Sess`.
- `src-tauri/src/agent.rs` is the backend control-plane registry. It starts provider
  sidecars, supplies provider launch arguments, resolves their requests and reads
  public history APIs.
- `src-tauri/src/pty.rs` owns the generic catalogue and PTY. It must not learn a
  provider's command shape.

Raw provider checks are allowed only at a real integration boundary: launching a
vendor protocol, adapting native events, handling Claude's external-session registry,
or keeping account-specific usage semantics separate. Shared render, inspector,
grouping and action code asks for a capability or calls the provider registry.
`test/provider-contract.test.ts` enforces that rule for frontend source.

## Adding an agent-aware feature

Start by classifying it:

1. A universal Episko feature, such as worktrees or terminal resize, needs no provider
   change.
2. A structured session feature, such as context, approvals or quota, belongs in the
   neutral model and may need a capability.
3. A vendor-only command stays inside that provider adapter unless it can be expressed
   as a useful neutral capability.

For a structured feature:

1. Describe the state without vendor names. Add a neutral `Sess` field and, for
   control-plane providers, an `AgentEvent` in `src/agents.ts`.
2. Add a capability only if providers can genuinely lack the complete feature. Do not
   add a capability for every field or native event.
3. Gate shared UI with `hasAgentCapability(session, "feature")`, never
   `session.provider === "codex"`.
4. Teach every provider that claims the capability to populate the same state. Claude
   usually does so in `phase.ts`; control-plane providers do so in their adapter.
5. Give unsupported providers an intentional fallback: hide the meter, disable resume,
   explain the missing integration, or leave the interaction in the terminal.
6. Test the neutral reducer once, every claiming adapter with native fixtures, and the
   unsupported fallback.

Example: a remaining-quota card should consume normalized rate-limit windows. Claude
may fill them from statusLine and Codex from App Server, but the card should know
neither fact.

Two shared-state rules are easy to lose when adding a second control plane:

- Runtime approvals form a neutral FIFO on `Sess`. The inspector projects one head
  request while preserving later requests from parallel tools or child agents; resolving
  one promotes the next. A provider adapter supplies opaque request ids and its control
  boundary answers them.
- Account-wide quota may fan out between panes only when their non-null opaque
  `rateLimitScope` values match. The provider boundary derives that scope only from a
  stable native account identity, without exposing it; an auth *mode* alone is not an
  identity and must stay local. Shared code compares scopes, never vendor ids. A null
  update clears panes that shared the owner's previous scope so an account switch
  cannot leave sibling panes displaying the old quota.

## Adding an integrated provider

Terminal-only support begins with one `AgentSpec` row in `pty.rs`. First-class support
also requires all of the following:

1. Confirm the vendor exposes a structured, public interface. Do not parse screen
   output or private databases. If no one here will run and test the agent, stop and
   use the agent protocol instead (`docs/agent-protocol.md`).
2. Add the provider and only its proven capabilities to `manifest.json`.
3. Add a native frontend adapter and register it in `PROVIDER_ADAPTERS`.
4. Add the backend sidecar/control-plane branch in `agent.rs`; keep `pty.rs` generic.
5. Route history through a public provider API and implement list, read and restore
   reconciliation if `history` / `resume` are advertised.
6. Verify permission decisions return through `providers/control.ts` if `permissions`
   is advertised.
7. If `launch-permissions` is advertised, expose provider-owned choices in the
   frontend registry and whitelist every one at the backend launch boundary. Approval
   routing (`permissions`) and starting policy (`launch-permissions`) are separate
   promises.
8. Add native-payload fixtures for events, history and failures. Test launch/resume
   argument construction in Rust and verify both macOS and Windows CI.
9. Run the manual session checklist in `RELEASE.md`: start, prompt, tool activity,
   approval, failure, context/usage/cost, close, history and resume.

The manifest and registry must have exactly the same integrated provider ids. CI also
rejects unknown capability names and an integrated provider without `session-state`.
That means adding a manifest entry without its frontend adapter, or inventing a feature
flag in Rust that TypeScript cannot understand, fails before merge.

## Pull-request definition of done

For any change that touches agent sessions:

- Shared behavior is provider-neutral and has no new vendor branch.
- Capability claims match what every adapter can actually supply.
- Claude and Codex still pass their relevant fixtures.
- Terminal-only agents degrade intentionally.
- History and resume retain the original provider identity.
- Cumulative values such as cost do not double-count after resume.
- Frontend tests, TypeScript, Cargo tests, Cargo check and Clippy pass.

If a provider cannot support the feature because its public interface lacks the data,
leave the capability off and document the limitation. Honest partial support is a
first-class outcome; fabricated state is not.

## Antigravity CLI (`agy`): two-stage integration

Antigravity CLI splits cleanly into two stages because `agy --settings` accepts
`statusLine` per launch but rejects `hooks`, which can only be loaded from a customization
root or an installed plugin:

1. **Per-launch (default, writes nothing to agy's configuration):** `agent.rs` mints a
   per-pane bearer token in `agent_tokens`, writes it as a 0600 header file in the pane's
   launch folder (`EPISKO_AUTH`, read by `curl -H @file`, so it is in no process's argv),
   passes `EPISKO_URL` in the environment, and launches `agy` with a whitelisted `--mode`, optional
   `--conversation <id>`, and inline `--settings` whose `statusLine` command POSTs to
   `/agy?sid=<id>&kind=status`. `/agy` strips `email` into an opaque `accountScope` hash
   and forwards normalized `session-state`, `context`, `usage` (quota) and `resume`
   events.
2. **Opt-in hooks plugin (Settings › Launching):** Installing the bundled `episko` plugin
   (`agy plugin validate`, `install`, then `enable`, since a reinstall keeps a disabled copy
   disabled) registers `SessionStart`,
   `PreInvocation`, `PostInvocation`, `PostToolUse` (`*`) and `Stop`, adding prompts,
   completed tool calls, touched files and `Stop` failure details. `PreToolUse` is
   deliberately unregistered (an empty `{}` response denies the tool), so live in-flight
   tool rows, `permissions` and `history` are not claimed. When the plugin is not
   installed, `list_agents` drops `activity` so the inspector shows its unsupported
   fallback rather than an empty list. macOS and Linux only: agy runs a plugin hook through
   `cmd` on Windows.

   The statusLine and the hooks are separate POSTs, so the adapter takes either order: a
   turn opens on the first `PreInvocation` or `working`, ends on an `idle` statusLine only
   after a `working` one or a `Stop`, and a tool or a failed `Stop` reported after that
   `idle` changes no phase it cannot close again. If that `idle` came before either and
   nothing followed it, the `Stop` ends the turn itself. A `Stop` with `fullyIdle: false` ends
   nothing.

`agent_state` says `tool_use` while an approval is on screen and `working` while a tool runs
(measured on 1.5.20; auto mode never shows `tool_use`), so `tool_use` raises the pane's
attention with no buttons: the answer belongs to agy's TUI. The plugin probe behind
`list_agents` has a 3 s deadline, because every provider's launch waits on that list.

Two things only Claude can do are withheld here: *Move session here* relocates Claude's
transcript (a drifted agy pane gets *Just show it here*), and a shelved row has no preview,
since agy offers no `history`.
