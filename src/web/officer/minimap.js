// The dashboard's small cluster map: the same land, outlines and pins as the Cluster Map, drawn once and
// not interactive. The whole of it is one link to the full map. The pins are a fixed share of the map's
// width, so they shrink and grow with the screen. No case counts are drawn or sent: this is the map's
// own answer (levels and clusters). A hidden table gives the same facts in words.

import { ApiError, get } from "../shared/api.js";
import { clear, h, s } from "../shared/dom.js";
import { miniSkeleton } from "../shared/skeleton.js";
import { strings } from "../shared/strings.js";
import { LEVEL_CLASS, PIN, basemapElements, footRing, pathOf, pinParts } from "./mapdraw.js";

const t = strings.officer.overview.miniMap;
const shared = strings.officer.shared;
const MAP_HREF = "/officer/map.html";
const PIN_SHARE = 0.026; // a pin's head radius, as a share of the map's width

/** A pin the size of a letter, for the key under the map. */
function keyPin(cls, ring) {
  const [pin, hole] = pinParts(cls, 0, 6, 4.2);
  return s("svg", { class: "minikey__pin", viewBox: "-9 -8 18 19", "aria-hidden": "true", focusable: "false" }, ring ? footRing(ring, 0, 6, 7) : null, pin, hole);
}

function key() {
  const entry = (svg, text) => h("li", {}, svg, h("span", {}, text));
  return h(
    "ul",
    { class: "minikey" },
    ...shared.levels.map((label, i) => entry(keyPin(LEVEL_CLASS[i]), label)),
    entry(keyPin("dot--none", "confirmed"), t.ringConfirmed),
    entry(keyPin("dot--none", "possible"), t.ringPossible),
  );
}

function draw(map, outlines) {
  const pad = Math.max(outlines.width, outlines.height) * 0.03;
  const full = { x: -pad, y: -pad, w: outlines.width + 2 * pad, h: outlines.height + 2 * pad };
  const r = full.w * PIN_SHARE;
  const places = map.barangays.map((b) => ({ b, shape: outlines.barangays.find((o) => o.psgc === b.psgc) })).filter((p) => p.shape);
  places.sort((a, c) => a.shape.y - c.shape.y); // further south on top, as a map overlaps them
  const areas = s("g", {}, ...outlines.barangays.map((o) => s("path", { class: "map__area", d: pathOf(o.rings) })));
  const pins = places.map(({ b, shape }) => {
    const [pin, hole] = pinParts(b.level === null ? "dot--none" : LEVEL_CLASS[b.level], shape.x, shape.y, r);
    return s("g", {}, b.cluster ? footRing(b.cluster, shape.x, shape.y, r * 0.95) : null, pin, hole);
  });
  const confirmed = map.barangays.filter((b) => b.cluster === "confirmed").length;
  const possible = map.barangays.filter((b) => b.cluster === "possible").length;
  const svg = s("svg", { class: "minimap__svg", viewBox: `${full.x} ${full.y} ${full.w} ${full.h}`, "aria-hidden": "true", focusable: "false" }, areas, s("g", {}, ...basemapElements(outlines)), s("g", {}, ...pins));
  const rows = [...places].sort((a, c) => a.b.name.localeCompare(c.b.name, "en", { numeric: true })).map(({ b }) =>
    h("tr", {}, h("th", { scope: "row" }, b.name), h("td", {}, b.level === null ? shared.notScored : shared.levels[b.level]), h("td", {}, b.cluster === "confirmed" ? shared.confirmed : b.cluster === "possible" ? shared.possible : t.none)));
  return [
    h("a", { class: "minimap__link", href: MAP_HREF, "aria-label": t.alt(map.week.label, confirmed, possible) }, svg),
    key(),
    outlines.basemap ? h("p", { class: "credit" }, outlines.basemap.attribution) : null,
    h("div", { class: "sr-only" }, h("table", {}, h("caption", {}, t.tableCaption), h("thead", {}, h("tr", {}, ...[t.columns.barangay, t.columns.risk, t.columns.cluster].map((c) => h("th", { scope: "col" }, c)))), h("tbody", {}, ...rows))),
  ];
}

/** The card, at once; its map is drawn when the map's answer and the outlines have arrived. */
export function miniMapCard() {
  const inner = h("div", { class: "minimap__body" }, miniSkeleton());
  const sub = h("p", { class: "card__sub" });
  const card = h(
    "section",
    { class: "card minimap", "aria-labelledby": "minimap-title" },
    h("div", { class: "card__head" }, h("div", {}, h("h2", { id: "minimap-title" }, t.title), sub), h("a", { class: "btn btn--sm", href: MAP_HREF }, t.open)),
    inner,
  );
  const load = async () => {
    try {
      const [map, outlines] = await Promise.all([get("/api/officer/map"), get("/api/officer/map/outlines")]);
      if (map.problem === "no_scores") return void clear(inner).append(h("p", { class: "muted" }, t.noScores));
      sub.textContent = t.week(map.week.label);
      clear(inner).append(...draw(map, outlines).filter(Boolean));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      clear(inner).append(h("p", { class: "muted" }, t.loadError));
    }
  };
  return { card, load };
}
