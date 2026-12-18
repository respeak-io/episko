---
paths:
  - "src/providers/**"
  - "src/agents.ts"
  - "src/types.ts"
  - "src/panes.ts"
  - "src/projprefs.ts"
  - "src-tauri/src/agent.rs"
  - "src-tauri/src/protocol.rs"
  - "src-tauri/src/headless.rs"
  - "src-tauri/src/headless_api.rs"
  - "src-tauri/src/headless_codex.rs"
  - "src-tauri/src/headless_tools.rs"
  - "src/eskmodel.ts"
  - "src-tauri/integrations/**"
---

# Providers and launches (docs/providers.md, docs/agent-protocol.md)

- **`Sess.kind` is product shape, not vendor**: `"agent" | "shell" | "task"`. Agent sessions carry a stable `provider` plus copied `capabilities`; shared surfaces use `isAgent`, `hasAgentCapability`, `hasSessionState`. `isClaude` only where Claude's protocol or launch flags matter. `Sess.external` is orthogonal and only for providers advertising `external-terminal` (Claude today).
- **Adapters normalize; they never fork the cockpit.** Claude hooks go through `applyHook`/`applyStatusline`, Codex App Server methods through `providers/codex.ts` into `applyAgentEvent`; phase, attention, inspector, files, approvals, context, usage, roster and history all read the same `Sess`.
- **A provider with no adapter has no `session-state` capability** and gets the explicit terminal-only card. Never invent a phase for it: a badge nothing can clear is worse than none.
- **An agent nobody here runs (OMP, OpenCode) is not adapted here**: an extension inside it speaks the agent protocol. Its folder in episko-integrations is vendored into `src/providers/integrations.json` by a daily bot PR; **never hand-edit the vendored files**. Such a session is *community*, and the revive watchdog never types into it.
- **Provider events carry `sessionId` + `provider`** and are rejected if either does not match the pane. Integrated-provider limits live on `Sess.rateLimits` and fan out only between panes with the same non-null `rateLimitScope`.
- **Three orthogonal facts decide a launch**: what runs (`effectiveAgent(colorKey)`: `defaultAgent`, overridden per project by `agentByProject` and per launch by the dialog's agent chip), where its terminal lives (`termEngine`), and how it starts (`permissionModeFor(provider, colorKey)`). The bare `permissionModeFor(provider)` is the global value, for Settings only. Adapters own the choices, backend whitelists own the CLI mapping; a resume keeps its original provider (docs/sessions.md).
- **Episko's own LLM jobs go through `headless.rs`** with the backend the invoke sends, never a Rust static. A fork-ask runs on the session's own provider, never the setting; a new job's prompt goes on stdin (docs/headless.md).
