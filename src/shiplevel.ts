// The levels finished work may reach, and a project's rule (docs/mcp.md § When everything is green). A leaf, so ./state can read it.

export type ShipLevel = "none" | "commit" | "pr" | "merge" | "deploy";
export const SHIP_LEVELS: readonly { id: ShipLevel; label: string; sub: string }[] = [
  { id: "none", label: "Leave it", sub: "The work stays in its session, for you to look at" },
  { id: "commit", label: "Commit", sub: "It is committed on its own branch; nothing leaves this machine" },
  { id: "pr", label: "Pull request", sub: "Its branch is pushed and a pull request opened" },
  { id: "merge", label: "Merge", sub: "The pull request is merged once its CI is green" },
  { id: "deploy", label: "Deploy", sub: "After the merge, the deploy task picked in the project's own settings runs; without one it ends at the merge" },
];
export type Tidy = "never" | "pr" | "merge";
export const TIDY: readonly { id: Tidy; label: string; sub: string }[] = [
  { id: "never", label: "Never", sub: "A finished session stays open" },
  { id: "pr", label: "After the pull request", sub: "It is shelved once its branch is pushed" },
  { id: "merge", label: "After the merge", sub: "It is shelved once its work is merged, and deployed where that is allowed" },
];
export const isShipLevel = (v: unknown): v is ShipLevel => SHIP_LEVELS.some((l) => l.id === v);
export const isTidy = (v: unknown): v is Tidy => TIDY.some((t) => t.id === v);
export const reaches = (have: ShipLevel, want: ShipLevel): boolean =>
  SHIP_LEVELS.findIndex((l) => l.id === have) >= SHIP_LEVELS.findIndex((l) => l.id === want);

/** One project's rule with Settings filled in. */
export interface ShipRule { level: ShipLevel; tidy: Tidy; into: string; deploy: string; note: string }
export const NOTE_MAX = 2_000;
