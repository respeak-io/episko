// What stands in Maintenance's place while it reads nothing: the words, the way to switch it on, and a made-up
// board that fills in once, drawn by the board's own card renderer (docs/maintenance.md § Switching it on).
// Markup only; ./fleetui and ./dashboard paint it and answer `data-mtoffer`.

import { esc } from "./format";
import { icon, type IconName } from "./svgicons";
import { maintSamplesHtml } from "./maintview";

/** `project`: the one whose tab this is, null on the main dashboard. `others`: other projects are read already. */
export function maintOfferHtml(project: string | null, others: boolean): string {
  const row = (i: IconName, text: string) => `<li>${icon(i)}<span>${text}</span></li>`;
  const one = project !== null && others;
  return `<div class="atl-note mt-offer"><div class="mt-demo" inert aria-hidden="true"><span class="mts-peek-l">Example</span>${maintSamplesHtml()}</div>
    <div class="atl-say"><h2>${one ? `Maintenance does not read ${esc(project)}` : "See what goes stale while nobody looks"}</h2>
    <p>${one ? "Your other projects are read. This one is switched off, so nothing about it is asked anywhere."
      : `Maintenance checks ${project === null ? "every project" : `<b>${esc(project)}</b> and your other projects`} and puts what needs you first.`}</p>
    <ul>${row("shield", "Failing CI and security advisories")}${row("rocket", "Outdated dependencies and work nobody released")}${row("gitBranch", "Forgotten branches, production checks and open issues")}</ul>
    <div class="atl-acts">${one ? `<button class="act primary" type="button" data-mtoffer="on">Switch on for this project</button>` : ""}
      <button class="${one ? "atl-quiet" : "act primary"}" type="button" data-mtoffer="setup">${one ? "Change what it reads" : "Set up Maintenance"}</button></div>
    <p class="atl-foot">It reads nothing until you switch it on, and you choose which projects and what it may ask.</p></div></div>`;
}
