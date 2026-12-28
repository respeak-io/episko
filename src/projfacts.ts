// What each project folder is, as `project_facts` answered: one read per folder a run, shared by the
// dashboard, the review stage's links and the two account pickers, which only need to know its host.

import { invoke } from "@tauri-apps/api/core";
import type { ProjectFacts } from "./dash";

const reads = new Map<string, Promise<ProjectFacts | null>>();
const known = new Map<string, ProjectFacts>();

/** `fresh` asks again, as opening a dashboard does. Null when it could not be asked, which is not kept. */
export function factsOf(root: string, fresh = false): Promise<ProjectFacts | null> {
  const held = fresh ? undefined : reads.get(root);
  if (held) return held;
  const p = invoke<ProjectFacts>("project_facts", { dir: root }).catch(() => null).then((f) => {
    // Only the newest question may answer: a host saved meanwhile makes this one out of date.
    if (reads.get(root) === p) { if (f) known.set(root, f); else reads.delete(root); }
    return f;
  });
  reads.set(root, p);
  return p;
}

/** The gh account pin means something here: on GitHub, or while nobody has asked yet. */
export function accountsHere(root: string): boolean {
  const f = known.get(root);
  return !f || !!f.forge?.caps.accounts;
}

/** Call when the configured code hosts change: every answer above may now be another one. */
export function forgetFacts(): void { reads.clear(); known.clear(); }
