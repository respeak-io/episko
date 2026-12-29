// The line unattended runs wait in (Settings › Tasks › Runs at once): what agents start through
// run_task and what runs after a turn. A run you click never waits. Pure; docs/tasks.md § Runs at once.

export const RUN_LIMITS = [1, 2, 3, 4, 6, 8, 0] as const; // 0 is no limit
export const clampRunLimit = (v: unknown): number => ((RUN_LIMITS as readonly unknown[]).includes(v) ? (v as number) : 0);

/** One run's place: waiting, then held from its start until its pane is done. */
export interface Turn { label: string; pane: string | null }

export class RunLine {
  private waiting: Turn[] = [];
  private held = new Set<Turn>();
  /** `live` says whether a started pane still counts; asked anew each time, so a lost exit frees its place. */
  constructor(private limit: () => number, private live: (pane: string) => boolean) {}

  enter(label: string): Turn {
    const t = { label, pane: null };
    this.waiting.push(t);
    return t;
  }
  /** Whether `t` may start now, first come first served; true also claims its place. */
  admit(t: Turn): boolean {
    if (this.held.has(t)) return true;
    const max = this.limit(), at = this.waiting.indexOf(t);
    if (at < 0 || (max && (at > 0 || this.running().length >= max))) return false;
    this.waiting.splice(at, 1);
    this.held.add(t);
    return true;
  }
  /** Gives the place back: the run never started, or whoever wanted it is gone. */
  leave(t: Turn): void {
    this.held.delete(t);
    this.waiting = this.waiting.filter((x) => x !== t);
  }
  running(): Turn[] {
    for (const t of this.held) if (t.pane && !this.live(t.pane)) this.held.delete(t);
    return [...this.held];
  }
  /** How many wait in front of `t`. */
  ahead(t: Turn): number { return Math.max(0, this.waiting.indexOf(t)); }
}

const SERVER_AFTER_MS = 10 * 60_000;
/** A pane still taking up a place. One that has listened on a port this long is a server its task never said it was. */
export const takesPlace = (r: { exitCode: number | null; startedAt: number } | undefined, listens: boolean, now: number): boolean =>
  !!r && r.exitCode == null && !(listens && now - r.startedAt > SERVER_AFTER_MS);
