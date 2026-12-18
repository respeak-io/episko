// Sessions without a project (docs/sessions.md § Sessions without a project): they run in the
// home folder, which is told apart by the folder alone, like the fleet's, so a restore, a resume
// or a History row is one too with no flag to lose. No DOM; ./panes launches, ./grouping groups.

import { pathKey } from "./fleetagent";
import { CLAUDE_CLI, type AgentCli } from "./types";
import type { BackendSpec } from "./eskmodel";

export const LOOSE_LABEL = "No project";

/** Exact, never a prefix: the fleet folder and every project under home would be swallowed. */
export const inLoose = (dir: string, looseDir: string): boolean => !!looseDir && !!dir && pathKey(dir) === pathKey(looseDir);

/**
 * Episko's model when it is a CLI, else the default agent if it can be told to ask, else Claude.
 * `askMode` is ./providers' `providerAskMode` and `installed` finds an installed agent by id,
 * passed in so this module stays a leaf.
 */
export function looseAgent(backend: BackendSpec | null, def: AgentCli, askMode: (id: string) => string | null,
  installed: (id: string) => AgentCli | undefined = () => undefined): AgentCli {
  if (backend?.kind === CLAUDE_CLI.id) return CLAUDE_CLI;
  const asks = (a: AgentCli | undefined): a is AgentCli => !!a && !!askMode(a.id) && a.capabilities.includes("launch-permissions");
  const model = backend && backend.kind !== "api" ? installed(backend.kind) : undefined;
  return asks(model) ? model : asks(def) ? def : CLAUDE_CLI;
}

/** The mode a launch sends: the provider's asking one without a project, else the chosen one ("default" is no flag). */
export function startMode(chosen: string | null, loose: boolean, askMode: string | null): string | null {
  if (loose) return askMode;
  return chosen && chosen !== "default" ? chosen : null;
}
