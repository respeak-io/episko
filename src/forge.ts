// The code host a project is on, as the backend describes it: the wire shapes (codehost.rs, hosts.rs,
// work.rs, proxy.rs) and the words that follow from them. No provider is named in shared code
// beyond `kind`; a control asks `caps`, a sentence asks `label`. Pure, imports nothing.

// ---------- the wire ----------

export type ForgeKind = "github" | "forgejo"; // Gitea is "forgejo" with its own label

/** What differs between hosts. False hides the control; the backend refuses the verb as well. */
export interface Caps {
  ranges: boolean;        // a review comment over several lines
  review_extras: boolean; // file comments, suggestions, thread reply and resolve, draft toggle
  advisories: boolean;    // a feed of vulnerable dependencies
  accounts: boolean;      // several logins to pick from per project
}

/** `ProjectFacts.forge` and `PrReview.forge`. */
export interface Forge {
  kind: ForgeKind;
  label: string;   // "GitHub" | "Forgejo" | "Gitea"
  host: string;
  web_url: string; // no trailing slash
  slug: string;
  login: string | null; // null on GitHub, where `gh_accounts` answers it
  caps: Caps;
}

/** A host the user configured, as `forge_hosts` lists it. The token itself never comes back. */
export interface HostInfo {
  web_url: string; ssh_hosts: string[]; label: string; version: string;
  login: string | null; has_token: boolean;
}

export type CheckWord = "pass" | "fail" | "pending" | "skip" | "neutral"; // `PrCheck.state`

export interface ChecksRollup { total: number; passed: number; failed: number; pending: number; skipped: number }

/** What `pr_checks` is asked with: a board row's number and `head_oid`. */
export interface PrHead { number: number; oid: string }

/** `failing`: the first few names. A PR that could not be read is absent, `total: 0` ran nothing. */
export interface PrChecks { number: number; checks: ChecksRollup; failing: string[] }
export interface PrChecksRead { available: boolean; reason: string | null; prs: PrChecks[] }

export interface InheritedVar { name: string; value: string }
export interface ProxyStatus {
  mode: "env" | "manual";
  url: string;
  bypass: string; // comma separated, as normalised on save
  inherited: InheritedVar[];
  warnings: string[];
  error: string | null; // set: the setting cannot be read and every connection is blocked
}
export interface ProxyProbe { target: string; ok: boolean; via: "proxy" | "direct"; detail: string }

// ---------- the words ----------

/** How a sentence names the host; neutral until one is known. */
export const forgeLabel = (f: Pick<Forge, "label"> | null | undefined): string => f?.label || "the code host";

/** Whether a verb works on this host. True while none is known: the backend refuses it as well. */
export const can = (f: Pick<Forge, "caps"> | null | undefined, cap: keyof Caps): boolean => !f || f.caps[cap];

/** The command that brings a pull request into a checkout. */
export function checkoutHint(f: Pick<Forge, "kind"> | null | undefined, n: number): string {
  return !f || f.kind === "github"
    ? `gh pr checkout ${n}`
    : `git fetch origin pull/${n}/head:pr-${n} && git switch pr-${n}`;
}

/** Where a configured host makes the token Episko asks for. */
export const tokenPage = (webUrl: string): string => `${webUrl.replace(/\/+$/, "")}/user/settings/applications`;

/** What Settings › Code hosts opens with; `sshHost` only for a remote reached over ssh. */
export interface HostSetup { webUrl: string; sshHost: string }

/** The host a project's remote names, as far as the remote says; null where none can be set up. */
export function hostSetup(f: { origin: string | null; host: string | null; forge?: Forge | null } | null): HostSetup | null {
  if (f?.forge?.kind === "github" || !f?.origin || !f.host || /^(www\.)?github\.com$/i.test(f.host)) return null;
  if (f.forge) return { webUrl: f.forge.web_url, sshHost: "" };
  if (/^https?:\/\//i.test(f.origin)) {
    try { return { webUrl: new URL(f.origin).origin, sshHost: "" }; } catch { return null; }
  }
  // A name with no dot is most likely an alias from the user's ssh config, not a web address.
  return { webUrl: f.host.includes(".") ? `https://${f.host}` : "", sshHost: f.host };
}

// ---------- checks ----------

/** One glyph per state on every surface that draws one; `none` is a rollup nothing ran in. */
export const CHECK_GLYPH: Readonly<Record<CheckWord | "none", string>> = {
  pass: "✓", fail: "✕", pending: "◌", skip: "–", neutral: "–", none: "·",
};

/** The one state a rollup is drawn as: a failure beats a wait, and a wait beats a pass. */
export function rollupState(r: ChecksRollup): CheckWord | "none" {
  if (r.failed > 0) return "fail";
  if (r.pending > 0) return "pending";
  if (r.passed > 0) return "pass";
  return r.total > 0 ? "skip" : "none";
}

export function checksWord(r: ChecksRollup): string {
  switch (rollupState(r)) {
    case "fail": return `${r.failed} of ${r.total} failing`;
    case "pending": return `${r.pending} of ${r.total} running`;
    case "pass": return `${r.passed} passed`;
    case "none": return "no checks";
    default: return `${r.skipped} skipped`;
  }
}

/** The chip's tooltip: the count, and the first few names of what failed. */
export function checksTip(p: PrChecks): string {
  const word = checksWord(p.checks);
  if (!p.failing.length) return `Checks: ${word}`;
  const more = p.checks.failed - p.failing.length;
  return `Checks: ${word} · ${p.failing.join(", ")}${more > 0 ? ` +${more}` : ""}`;
}
