// The optional buttons of the three bars (./barprefs): shown, hidden, and what each does. The verbs are
// the ⋯ menus' own, handed in by main.ts, so a button and its menu row cannot part.

import { $ } from "./dom";
import { BARS, barDef, barMenuSpec, barShown, isBarItem, type BarId, type BarItem } from "./barprefs";
import { onViewMenu, openMenu } from "./menu";
import { stageMoreIn } from "./panes";
import { barPrefs, SORT_META, sortMode } from "./state";
import { glyphIcon } from "./svgicons";

export interface BarHost {
  run: Record<Exclude<BarItem, "top:maint" | "stage:names">, (at: HTMLElement) => void>;
  toggle: (id: BarItem) => void;
  settings: (bar: BarId) => void;
}

const BUTTON: Record<keyof BarHost["run"], string> = {
  "top:history": "histBtn", "top:shelveAll": "signoffBtn",
  "stage:path": "hPath", "stage:history": "btnHist", "stage:terminal": "btnTerm", "stage:shelve": "btnShelve",
  "rail:sort": "railSort", "rail:newGroup": "railNewGroup", "rail:addFolder": "railAdd",
};
const FRAME: Record<BarId, string> = { top: "header.top", stage: "#stageHead", rail: ".rail-top" };

let sortDrawn = "";
/** On renderAll's path, after the header: what the stage can offer decides beside the switch. */
export function syncBars(): void {
  const m = stageMoreIn();
  const can: Partial<Record<BarItem, boolean>> = {
    "stage:path": m.path, "stage:history": !m.bare, "stage:terminal": !m.bare, "stage:shelve": m.shelve,
  };
  for (const [item, id] of Object.entries(BUTTON) as [keyof BarHost["run"], string][]) {
    const off = !barShown(barPrefs, item) || can[item] === false, el = $(id);
    if (el.hidden !== off) el.hidden = off;
  }
  for (const [id, tip] of [["btnHist", "Reopen a past session in this project, including ones you closed (⌘⇧H)"], ["btnTerm", "Open a plain terminal in this folder (⌘T)"]]) {
    const b = $(id) as HTMLButtonElement;
    b.disabled = !m.cwd;
    b.title = m.cwd ? tip : "Start a session first; this runs in the active project";
  }
  $("stageHead").classList.toggle("named", barShown(barPrefs, "stage:names"));
  if (sortDrawn !== sortMode) {
    sortDrawn = sortMode;
    const b = $("railSort");
    b.innerHTML = glyphIcon(SORT_META[sortMode].glyph, "solo");
    b.title = `Sort: ${SORT_META[sortMode].label} · click to change`;
    b.classList.toggle("on", sortMode !== "manual");
  }
}

// Wired from main.ts.
export function wireBars(host: BarHost): void {
  for (const [item, id] of Object.entries(BUTTON) as [keyof BarHost["run"], string][]) {
    $(id).addEventListener("click", (e) => host.run[item](e.currentTarget as HTMLElement));
  }
  for (const { id: bar } of BARS) {
    const el = document.querySelector<HTMLElement>(FRAME[bar])!;
    onViewMenu(el, {
      // A dashboard's header has its own controls, and selected text keeps the native Copy.
      skip: () => (bar === "stage" && stageMoreIn().bare) || !!getSelection()?.toString(),
      open: (at) => openMenu(at, {
        groups: barMenuSpec(barPrefs, bar),
        onPick: (id) => {
          const item = id.slice("show:".length);
          if (id === "settings") host.settings(barDef(bar).id);
          else if (isBarItem(item)) host.toggle(item);
        },
      }),
    });
  }
}
