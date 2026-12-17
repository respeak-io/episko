// The one door for a web link clicked anywhere in the app: a PR of a project on hand goes to the
// review stage (`cc-pr-links`, docs/review.md), anything else to the browser.

import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "./dom";
import { prLinksInApp } from "./state";

/** The project the click came from, tried first. */
export interface LinkNear { project: string; root: string }

// ./reviewui's `openPrLink`, set from main.ts: true means it took the link onto the review stage.
let prOpener: (url: string, near?: LinkNear) => Promise<boolean> = async () => false;
export function setPrLinkOpener(f: typeof prOpener) { prOpener = f; }

/** True when the link went to the review stage, so a sheet over the stage knows to close. */
export async function openWebLink(url: string, near?: LinkNear): Promise<boolean> {
  if (prLinksInApp && await prOpener(url, near).catch(() => false)) return true;
  try { await openUrl(url); }
  catch (e) { toast("Couldn't open the link: " + e); }
  return false;
}
