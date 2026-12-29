// Moving the store to Episko's own address (docs/architecture.md § The page's address). A webview
// keys localStorage to the address, so the first start at the new one brings everything along.

import type { Channel } from "./channel";

/** Set at the new address, last: without it a copy was cut short and starts over. */
export const MOVED = "cc-origin-moved";

type Shelf = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "clear">;

/** Tauri's default address, which every Tauri app shares. */
export const isOldAddress = (at: { protocol: string; hostname: string }): boolean =>
  at.protocol === "tauri:" || at.hostname === "tauri.localhost";

/** What a start at the new address does. Only stable moves the store: moved by a preview, a return to
 *  an older stable would work on at the old address, and its next update would skip what it wrote. */
export const firstStep = (mark: string | null, channel: Channel): "open" | "stay" | "move" =>
  mark ? "open" : channel === "preview" ? "stay" : "move";

/** Every key, a preview's copies included. JSON text, so a lone surrogate in a cut title survives the IPC. */
export function packStore(s: Shelf): string {
  const all: Record<string, string> = {};
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i);
    const v = k === null ? null : s.getItem(k);
    if (k !== null && v !== null) all[k] = v;
  }
  return JSON.stringify(all);
}

/** All of it or nothing: throws with the store left empty. */
export function unpackStore(s: Shelf, raw: string, at: string): number {
  const all: unknown = JSON.parse(raw);
  if (!all || typeof all !== "object" || Array.isArray(all)) throw new Error("not a packed store");
  const rows = Object.entries(all);
  s.clear();
  try {
    for (const [k, v] of rows) {
      if (typeof v !== "string") throw new Error(`${k} is not text`);
      s.setItem(k, v);
      if (s.getItem(k) !== v) throw new Error(`${k} did not arrive whole`);
    }
    s.setItem(MOVED, at);
  } catch (e) {
    s.clear();
    throw e;
  }
  return rows.length;
}
