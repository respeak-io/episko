// The drawing beside the Atlas tab's words: an app nobody has surveyed yet, as wireframes in six areas, and
// one journey through them that traces itself once. A string of SVG built in code, so nothing is loaded.

const CARD_H = 64, DESK = 104, PHONE = 31, GAP = 12, ROW = 82;

const r = (x: number, y: number, w: number, h: number, cls = "ad-s", rx = 1.5) =>
  `<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/>`;
const each = (ns: number[], f: (n: number, i: number) => string) => ns.map(f).join("");

// One symbol per kind of page: `ad-l` a line of text, `ad-s` a surface, `ad-b` the button that leads on.
const DESKS: Record<string, string> = {
  hero: r(8, 7, 18, 3, "ad-l") + r(84, 6, 13, 5) + r(8, 19, 44, 5, "ad-l") + r(8, 27, 34, 3, "ad-l") + r(8, 36, 20, 7, "ad-b") + r(62, 17, 34, 28) + each([8, 39, 70], (x) => r(x, 51, 27, 8)),
  list: r(0, 0, 23, CARD_H, "ad-s", 4) + each([8, 14, 20], (y) => r(5, y, 13, 2, "ad-l")) + each([8, 20, 32, 44, 54], (y, i) => r(30, y, 8, 6) + r(42, y + 1.5, 26 + (i * 7) % 16, 2.5, "ad-l") + r(86, y + 1.5, 10, 2.5, "ad-l")),
  form: r(33, 8, 38, 4, "ad-l") + each([17, 28, 39], (y) => r(27, y, 50, 7)) + r(27, 51, 50, 7, "ad-b"),
  grid: r(8, 7, 26, 3.5, "ad-l") + each([8, 39, 70], (x) => r(x, 16, 26, 18) + r(x, 39, 26, 18)),
  chart: r(8, 7, 22, 3.5, "ad-l") + each([8, 39, 70], (x) => r(x, 15, 26, 10)) + each([14, 22, 17, 26, 19, 29, 23], (h, i) => r(10 + i * 13, 58 - h, 7, h)),
  modal: r(8, 7, 26, 3.5) + r(8, 15, 88, 43) + `<rect class="ad-m" x="28" y="19" width="48" height="31" rx="3"/>` + r(33, 25, 24, 3, "ad-l") + r(33, 31, 34, 2, "ad-l") + r(56, 40, 15, 6, "ad-b"),
};
const PHONES: Record<string, string> = {
  pstart: r(6, 8, 19, 18) + r(5, 32, 21, 3, "ad-l") + r(8, 38, 15, 2, "ad-l") + r(4, 52, 23, 6, "ad-b"),
  plist: r(4, 7, 14, 3, "ad-l") + each([15, 24, 33, 42, 51], (y) => r(4, y, 23, 6)),
  pform: r(4, 7, 18, 3, "ad-l") + each([16, 26, 36], (y) => r(4, y, 23, 6)) + r(4, 52, 23, 6, "ad-b"),
};
const KINDS = { ...DESKS, ...PHONES }, D = Object.keys(DESKS), P = Object.keys(PHONES);

const AREAS: [x: number, y: number, w: number, h: number, name: string, hue: number][] = [
  [40, 60, 380, 250, "Start", 165], [432, 60, 508, 250, "Sign-up", 255], [40, 322, 560, 296, "Workspace", 75],
  [612, 322, 328, 296, "Settings", 310], [40, 630, 380, 190, "Admin", 15], [432, 630, 508, 190, "Share", 210],
];
// The screens the journey stands on, as area, row and place in the row.
const STOPS: [number, number, number][] = [[0, 0, 2], [1, 0, 0], [1, 1, 1], [2, 2, 4], [3, 2, 0], [5, 0, 1]];

interface Card { area: number; row: number; i: number; x: number; y: number; w: number }

function cardsOf([ax, ay, aw, ah]: (typeof AREAS)[number], area: number): Card[] {
  const out: Card[] = [];
  for (let row = 0, y = ay + 50; y + 62 < ay + ah; row++, y += ROW) {
    const end = ax + aw - 14 - ((row * 90 + area * 40) % 120);   // rows end at different places, as real ones do
    for (let i = 0, x = ax + 18; ; i++) {
      const w = (i + row + area) % 3 === 2 ? PHONE : DESK;
      if (x + w > end) break;
      out.push({ area, row, i, x, y, w });
      x += w + GAP;
    }
  }
  return out;
}

const cardSvg = ({ area, row, i, x, y, w }: Card): string => {
  const kinds = w === PHONE ? P : D, kind = kinds[(area * 5 + row * 7 + i * 3) % kinds.length];
  return `<rect class="ad-c" x="${x}" y="${y}" width="${w}" height="${CARD_H}" rx="${w === PHONE ? 6 : 4}"/><use href="#ad-${kind}" x="${x}" y="${y}"/>`;
};

/** From one stop to the next: straight along a row, else out below and in from above. */
function leg(a: Card, b: Card): string {
  if (a.y === b.y) return `M${a.x + a.w + 4} ${a.y + 32}H${b.x - 5}`;
  const from = [a.x + a.w / 2, a.y + CARD_H + 4], to = [b.x + b.w / 2, b.y - 5], mid = (from[1] + to[1]) / 2;
  return `M${from.join(" ")}C${from[0]} ${mid} ${to[0]} ${mid} ${to.join(" ")}`;
}

/** `--i` is the stop: styles.css counts the journey's delays from it. */
export function atlasDrawing(): string {
  const areas = AREAS.map((a, k) => ({ a, cards: cardsOf(a, k) }));
  const land = areas.map(({ a: [x, y, w, h, name, hue], cards }, k) =>
    `<g class="area" style="--h:${hue};--i:${k}"><rect class="ad-t" x="${x}" y="${y}" width="${w}" height="${h}" rx="12"/>`
    + `<text x="${x + 18}" y="${y + 31}">${name}</text>${cards.map(cardSvg).join("")}</g>`).join("");
  const all = areas.flatMap((x) => x.cards);
  const stops = STOPS.map(([area, row, i]) => all.find((c) => c.area === area && c.row === row && c.i === i)!);
  const way = stops.map((c, i) => {
    const next = stops[i + 1];
    return `<g style="--i:${i}">${next ? `<path class="leg" pathLength="1" d="${leg(c, next)}"/>` : ""}`
      + `<rect class="ring" x="${c.x - 2.5}" y="${c.y - 2.5}" width="${c.w + 5}" height="${CARD_H + 5}" rx="${c.w === PHONE ? 8 : 6.5}"/>`
      + `<circle class="stop" cx="${c.x}" cy="${c.y}" r="8.5"/><text class="no" x="${c.x}" y="${c.y}" dy=".35em">${i + 1}</text></g>`;
  }).join("");
  const kinds = Object.entries(KINDS).map(([k, body]) => `<g id="ad-${k}">${body}</g>`).join("");
  return `<svg viewBox="28 48 924 784" preserveAspectRatio="xMinYMid meet" aria-hidden="true"><defs>${kinds}</defs>${land}<g class="way">${way}</g></svg>`;
}
