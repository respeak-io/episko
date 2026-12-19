// Frontend provider registry: shared UI asks here for normalized events and history and
// never imports a vendor adapter or branches on a provider id. Adding a provider means one
// entry here, an adapter beside this file, and a control plane in agent.rs (docs/providers.md).

import { invoke } from "@tauri-apps/api/core";
import type { AgentEvent, ProviderEvent } from "../agents";
import type { HistEntry } from "../history";
import {
  agentInstalled, CLAUDE_CLI, type AgentCli, type AgentPermissionMode, type Restorable,
} from "../types";
import { CODEX_PERMISSION_MODES, codexEvents, codexHistoryEntries, codexHistoryMessages } from "./codex";
import { ANTIGRAVITY_PERMISSION_MODES, antigravityEvents, forget as forgetAntigravity } from "./antigravity";
import { protocolEvents, protocolPermissionModes, protocolProviders } from "./protocol";
import { IS_WIN } from "../dom";
import { refiled } from "../gitwatch";
import { account, accountName, forecast5h, forecast7d, hasH5Window, otherAccounts, scopedForecasts, type Forecast } from "../rl";

const CLAUDE_PERMISSION_MODES: readonly AgentPermissionMode[] = [
  { id: "default",           label: "Manual",       sub: "Asks before anything risky · Episko's permission cards", glyph: "◇", asks: true },
  { id: "plan",              label: "Plan",         sub: "Reads and plans; runs nothing until you accept",         glyph: "⊙", asks: false },
  { id: "acceptEdits",       label: "Accept edits", sub: "File edits go through; commands still ask",              glyph: "✎", asks: true },
  { id: "auto",              label: "Auto",         sub: "A model classifier answers the prompts for you",         glyph: "◈", asks: false },
  { id: "dontAsk",           label: "Don't ask",    sub: "Never prompts · anything not pre-approved is denied",    glyph: "⊘", asks: false },
  { id: "bypassPermissions", label: "Bypass",       sub: "No permission checks at all. Claude confirms once",      glyph: "⚠", asks: false },
];

// `at` is the message's own ISO timestamp where the provider records one; a reader that
// wants a clock parses it and shows nothing when it is absent.
// `compact` marks a compaction summary filed as a user turn (usage.rs).
export interface ProviderMessage { role: string; text: string; at?: string | null; compact?: boolean }

/** What a finished conversation left behind (usage.rs `TranscriptFacts`); absent, never zero. */
export interface ConversationFacts {
  recap: string; started: number; cost_usd: number | null; api_ms: number | null;
  lines_added: number; lines_removed: number; model: string; context_tokens: number; compactions: number;
  prs: { number: number; url: string; repo: string }[];
  files: { path: string; created: boolean; n: number }[];
}

export interface ProviderHistory {
  list(limit: number): Promise<HistEntry[]>;
  read(sessionId: string, cwd: string, limit: number): Promise<ProviderMessage[]>;
  // The questions alone, and from the whole conversation rather than the tail `read` answers
  // with: a day of tool traffic buries them, and an outline seeded from a tail lists none.
  asked?(sessionId: string, cwd: string, limit: number): Promise<ProviderMessage[]>;
  facts?(sessionId: string, cwd: string): Promise<ConversationFacts>;
  reconcile(entries: Restorable[]): Promise<Restorable[]>;
}

export interface ProviderPlugin {
  label: string;
  hint: string;
  more: string;
  aliases: string[];
  status(): Promise<boolean>;
  install(): Promise<void>;
  uninstall(): Promise<void>;
}

export interface AgentProviderAdapter {
  id: string;
  label: string;
  events?: (event: ProviderEvent) => AgentEvent[];
  forget?: (sessionId: string) => void;
  history?: ProviderHistory;
  permissionModes?: readonly AgentPermissionMode[];
  /** The launch mode that asks before every command, which a session without a project always gets. */
  askMode?: string;
  /** `ask_fork` can ask a copy of this provider's conversation (headless.rs `fork_ask`). */
  forkAsk?: boolean;
  plugin?: ProviderPlugin;
  // `label`/`sub` override the window's name where its length cannot say what it is: two
  // weekly windows differ by the model they cover, not by their span.
  rateLimitForecasts?: () => { windowMins: number; forecast: Forecast; label?: string; sub?: string; note?: string }[];
  /** Whose limits those are, and the last figures seen for the provider's other logins. */
  limitAccount?: () => { name: string; others: { name: string; windows: { windowMins: number; forecast: Forecast }[] }[] } | null;
}

const claudeHistory: ProviderHistory = {
  async list(limit) {
    const rows = await invoke<Omit<HistEntry, "provider">[]>("list_session_history", { limit });
    return rows.map((row) => ({ ...row, provider: "claude" }));
  },
  read(sessionId, cwd, limit) {
    return invoke<ProviderMessage[]>("read_transcript", { cwd, sessionId, limit });
  },
  asked(sessionId, cwd, limit) {
    return invoke<ProviderMessage[]>("read_transcript_asked", { cwd, sessionId, limit });
  },
  facts(sessionId, cwd) {
    return invoke<ConversationFacts>("transcript_facts", { cwd, sessionId });
  },
  async reconcile(entries) {
    const byDir = new Map<string, Restorable[]>();
    for (const entry of entries) {
      const group = byDir.get(entry.workdir);
      if (group) group.push(entry); else byDir.set(entry.workdir, [entry]);
    }
    const found: Restorable[] = [];
    const missed: Restorable[] = [];
    await Promise.all([...byDir.entries()].map(async ([workdir, group]) => {
      const past = await invoke<{ session_id: string; title: string; last_active: number }[]>(
        "list_past_sessions", { workdir },
      );
      const byId = new Map(past.map((row) => [row.session_id.toLowerCase(), row]));
      for (const entry of group) {
        const hit = byId.get(entry.resumeId.toLowerCase());
        if (!hit) { missed.push(entry); continue; }
        found.push({
          ...entry,
          title: hit.title || entry.title || "",
          lastActivity: hit.last_active ? hit.last_active * 1000 : entry.lastActivity,
        });
      }
    }));
    // A row its folder does not hold is looked for by id before it is dropped for good:
    // a followed `cd` once re-pointed rows at a checkout the transcript never went to.
    if (missed.length) {
      const at = await invoke<{ session_id: string; workdir: string; title: string; last_active: number }[]>(
        "locate_transcripts", { ids: missed.map((entry) => entry.resumeId) },
      ); // a failure throws, and reconcileProviderRestorables then keeps every row
      const byId = new Map(at.map((row) => [row.session_id.toLowerCase(), row]));
      for (const entry of missed) {
        const hit = byId.get(entry.resumeId.toLowerCase());
        if (hit) found.push(refiled(entry, hit));
      }
    }
    return found;
  },
};

const codexHistory: ProviderHistory = {
  async list(limit) {
    const result = await invoke<unknown>("agent_history", {
      provider: "codex", threadId: null, limit,
    });
    return codexHistoryEntries(result);
  },
  async read(sessionId, _cwd, limit) {
    const result = await invoke<unknown>("agent_history", {
      provider: "codex", threadId: sessionId, limit,
    });
    return codexHistoryMessages(result, limit);
  },
  async reconcile(entries) {
    const rows = await codexHistory.list(300);
    const byId = new Map(rows.map((row) => [row.session_id.toLowerCase(), row]));
    const found: Restorable[] = [];
    for (const entry of entries) {
      const hit = byId.get(entry.resumeId.toLowerCase());
      if (!hit) continue;
      found.push({
        ...entry,
        title: hit.title || entry.title || "",
        lastActivity: hit.last_active ? hit.last_active * 1000 : entry.lastActivity,
      });
    }
    return found;
  },
};

const antigravityPlugin: ProviderPlugin = {
  label: "Episko plugin in Antigravity CLI",
  hint: "Adds tool calls, touched files and your questions to the inspector. Written into Antigravity CLI's own plugin folder, so it is opt-in.",
  more: "Without this plugin, Episko passes a per-launch statusLine flag and writes nothing to Antigravity's configuration. Turning it on validates and installs the bundled Episko hooks plugin via `agy plugin install`; turning it off removes it. New sessions pick up the change.",
  aliases: ["antigravity", "agy", "plugin", "hooks", "tools", "files", "questions"],
  status: () => invoke<boolean>("antigravity_plugin_status"),
  install: () => invoke<void>("antigravity_plugin_install"),
  uninstall: () => invoke<void>("antigravity_plugin_uninstall"),
};

export const PROVIDER_ADAPTERS: readonly AgentProviderAdapter[] = [
  { id: "claude", label: "Claude", history: claudeHistory, permissionModes: CLAUDE_PERMISSION_MODES, askMode: "ask", forkAsk: true, rateLimitForecasts: () => [
    ...(hasH5Window() ? [{ windowMins: 300, forecast: forecast5h() }] : []),
    { windowMins: 10080, forecast: forecast7d() },
    // Per-model weekly windows last: they are the same 7 days, named by the model they cover,
    // and they arrive from ./rlprobe rather than from the statusLine.
    ...scopedForecasts().map((w) => ({
      windowMins: 10080, forecast: w.forecast, label: w.label, sub: "weekly · this model",
      note: "level only · no pace behind it",
    })),
  ], limitAccount: () => account && {
    name: accountName(account),
    others: otherAccounts().map((o) => ({
      name: accountName(o.acct),
      windows: [...(o.h5 ? [{ windowMins: 300, forecast: o.h5 }] : []), { windowMins: 10080, forecast: o.d7 }],
    })),
  } },
  { id: "codex", label: "Codex", events: codexEvents, history: codexHistory, permissionModes: CODEX_PERMISSION_MODES, askMode: "ask", forkAsk: true },
  // No plugin row on Windows: agy runs a plugin hook through `cmd`, and the hook is a POSIX script.
  { id: "antigravity", label: "Antigravity CLI", events: antigravityEvents, forget: forgetAntigravity, permissionModes: ANTIGRAVITY_PERMISSION_MODES, plugin: IS_WIN ? undefined : antigravityPlugin },
  // Community integrations, vendored from episko-integrations: the extension translates.
  ...protocolProviders().map(({ id, label }) => ({ id, label, events: protocolEvents, permissionModes: protocolPermissionModes(id) })),
];

const PROVIDERS = new Map(PROVIDER_ADAPTERS.map((provider) => [provider.id, provider]));

export const providerAdapter = (id: string) => PROVIDERS.get(id);

/** Installed providers that ship an opt-in hooks plugin managed from Settings › Launching. */
export function installedPluginProviders(
  installed: readonly AgentCli[],
): (AgentProviderAdapter & { plugin: ProviderPlugin })[] {
  const ids = new Set(installed.filter(agentInstalled).map((a) => a.id));
  return PROVIDER_ADAPTERS.filter(
    (p): p is AgentProviderAdapter & { plugin: ProviderPlugin } => !!p.plugin && ids.has(p.id),
  );
}

/** Null when the provider cannot be told to ask: a session without a project never starts on it. */
export const providerAskMode = (provider: string): string | null => providerAdapter(provider)?.askMode ?? null;

export function providerPermissionMode(provider: string, id: string): AgentPermissionMode | null {
  const modes = providerAdapter(provider)?.permissionModes;
  if (!modes?.length) return null;
  return modes.find((mode) => mode.id === id) ?? modes[0];
}

/** Integrated history readers whose CLI is installed and advertises the capability. */
export function historyProviders(available: AgentCli[]): AgentProviderAdapter[] {
  return PROVIDER_ADAPTERS.filter((provider) => {
    const cli = provider.id === CLAUDE_CLI.id
      ? CLAUDE_CLI
      : available.find((candidate) => candidate.id === provider.id);
    return !!provider.history && !!cli && agentInstalled(cli) && cli.capabilities.includes("history");
  });
}

export async function readProviderHistory(
  provider: string, sessionId: string, cwd: string, limit: number,
): Promise<ProviderMessage[]> {
  const history = providerAdapter(provider)?.history;
  if (!history) throw new Error(`history is not integrated for ${provider}`);
  return history.read(sessionId, cwd, limit);
}

/** The questions a conversation holds; a provider with no reader of its own answers from `read`. */
export async function readProviderAsked(
  provider: string, sessionId: string, cwd: string, limit: number,
): Promise<ProviderMessage[]> {
  const history = providerAdapter(provider)?.history;
  if (!history) throw new Error(`history is not integrated for ${provider}`);
  return history.asked ? history.asked(sessionId, cwd, limit) : history.read(sessionId, cwd, limit);
}

/** A provider that records none of this answers null, which is not a conversation with none of it. */
export async function readProviderFacts(provider: string, sessionId: string, cwd: string): Promise<ConversationFacts | null> {
  const history = providerAdapter(provider)?.history;
  return history?.facts ? history.facts(sessionId, cwd) : null;
}

// A provider whose history call fails keeps its rows (a transient PATH/auth failure must not erase
// the roster); so does one without history, for rosters written by older builds.
export async function reconcileProviderRestorables(entries: Restorable[]): Promise<Restorable[]> {
  const grouped = new Map<string, Restorable[]>();
  for (const entry of entries) {
    const group = grouped.get(entry.provider);
    if (group) group.push(entry); else grouped.set(entry.provider, [entry]);
  }
  const groups = await Promise.all([...grouped.entries()].map(async ([provider, rows]) => {
    const history = providerAdapter(provider)?.history;
    if (!history) return rows;
    try { return await history.reconcile(rows); }
    catch { return rows; }
  }));
  return groups.flat();
}
