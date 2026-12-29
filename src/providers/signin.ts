// How each agent the setup knows is installed and signed in, and what its modes mean on the
// setup's road. Vendor facts, kept out of shared code (docs/setup.md).

import { CODEX_ID } from "./ids";

/** The agents with an inspector of their own; every other one Episko finds runs as a terminal. */
export const MAIN_AGENTS = ["claude", CODEX_ID, "antigravity"] as const;
export const AGENT_NAMES: Readonly<Record<string, string>> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity CLI" };
/** The CLIs Episko's own jobs can run on, in Auto's order (docs/headless.md). */
export const BACKEND_AGENTS: readonly string[] = ["claude", CODEX_ID];

/** Typed into a terminal, never entered. An agent without one signs in inside its own screen. */
export const SIGN_IN: Readonly<Record<string, string>> = {
  claude: "claude auth login", codex: "codex login", antigravity: "agy", gh: "gh auth login",
};

/** The vendor's own installer, as its docs give it. None for Antigravity: its page opens instead. */
export function installCommand(id: string, win: boolean): string | null {
  if (id === "claude") return win ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash";
  if (id === CODEX_ID) return win ? 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"' : "curl -fsSL https://chatgpt.com/codex/install.sh | sh";
  return null;
}
export const INSTALL_PAGE: Readonly<Record<string, string>> = {
  antigravity: "https://antigravity.google/docs/install/?tab=cli", gh: "https://cli.github.com",
};

/** Where the road's gates stand for a permission mode; an agent we know no modes of asks its own way. */
export type RoadKind = "edit" | "cmd" | "none" | "plan" | "read";
export function roadKind(provider: string, mode: string, asks = true): RoadKind {
  if (mode === "plan") return "plan";
  if (mode === "read-only" || mode === "dontAsk") return "read";
  if (provider === "claude" && mode === "default") return "edit";
  return asks ? "cmd" : "none";
}
