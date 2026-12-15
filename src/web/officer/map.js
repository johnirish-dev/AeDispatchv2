// Cluster map: one bubble per barangay at its label point (inside its outline) over faint barangay outlines, zoom and pan by
// the SVG viewBox, the list beside it as the main way in, and a panel with the selected barangay's
// puroks. The server decides everything shown on the map (levels, clusters, bins, standouts) and sends
// no case count with it; this page only draws. The panel is the officer's own data and has exact counts.
//
// Sizes that must stay the same on screen are worked out from the zoom (units per pixel) every time the
// bubbles are drawn; only the viewBox changes while the map is dragged.

import { ApiError, get } from "../shared/api.js";
import { announce, clear, h, s, showState } from "../shared/dom.js";
import { mountShell } from "../shared/shell.js";
import { strings } from "../shared/strings.js";
import { barangayHref, clusterBadge, levelBadge, weekText } from "./parts.js";

const t = strings.officer.map;
const shared = strings.officer.shared;
const LEVEL_CLASS = ["dot--low", "dot--mod", "dot--elev", "dot--high"];
const ZOOM_STEP = 1.5;
const MAX_ZOOM = 40; // times the whole-town view
const DRAG_PIXELS = 4;
const ALPHA = 0.05;
// Sizes in screen pixels, used by the drawing and by the key so the two always match.
const SIZE = { risk: 8, few: 5, some: 9, low: 9, high: 15, unknown: 4, ring: 4, mark: 5, markOffset: 2, cross: 5, text: 12, hatch: 6 };

const head = h("header", { class: "page-head" }, h("div", {}, h("h1", { class: "page-title" }, t.title), h("p", { class: "page-head__sub" }, t.intro)));
const body = h("div", { class: "stack" });

let me;
let outlines; // the town's outlines, once
let data; // /api/officer/map
let view = "risk";
let selected = null;
let filter = "";
let box; // the viewBox: { x, y, w, h }
let full; // the whole-town viewBox
let ui = {}; // pieces of the page that change

const plain = (text) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const byPsgc = (psgc) => data.barangays.find((b) => b.psgc === psgc);
const shapeOf = (psgc) => outlines.barangays.find((b) => b.psgc === psgc);

// ---------- the viewBox ----------

function bounds(rings) {
  const points = rings.flat();
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

function wholeTown() {
  const pad = Math.max(outlines.width, outlines.height) * 0.03;
  return { x: -pad, y: -pad, w: outlines.width + 2 * pad, h: outlines.height + 2 * pad };
}

/** Map units per screen pixel, as the SVG draws the viewBox (the whole of it fits, centred). */
function unitsPerPixel() {
  const r = ui.svg.getBoundingClientRect();
  return r.width && r.height ? Math.max(box.w / r.width, box.h / r.height) : 1;
}

const zoomLevel = () => full.w / box.w;

function setBox(next) {
  // keep the middle of the view inside the town, so the map cannot be lost
  const cx = Math.min(Math.max(next.x + next.w / 2, 0), outlines.width);
  const cy = Math.min(Math.max(next.y + next.h / 2, 0), outlines.height);
  box = { x: cx - next.w / 2, y: cy - next.h / 2, w: next.w, h: next.h };
  ui.inner.setAttribute("viewBox", `${box.x} ${box.y} ${box.w} ${box.h}`);
}

function zoomBy(factor, around = null) {
  const w = Math.min(full.w, Math.max(full.w / MAX_ZOOM, box.w / factor));
  const k = w / box.w;
  const fx = around ? (around.x - box.x) / box.w : 0.5;
  const fy = around ? (around.y - box.y) / box.h : 0.5;
  setBox({ x: box.x + (box.w - w) * fx, y: box.y + (box.h - box.h * k) * fy, w, h: box.h * k });
  drawBubbles();
}

function showWhole() {
  box = { ...full };
  setBox(box);
  drawBubbles();
}

/** Centre on a barangay, close enough that it fills a good part of the map. */
function centreOn(psgc) {
  const shape = shapeOf(psgc);
  if (!shape) return;
  const b = bounds(shape.rings);
  const w = Math.min(full.w, Math.max(b.w * 2.2, full.w / 6));
  const k = w / full.w;
  setBox({ x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - (full.h * k) / 2, w, h: full.h * k });
  drawBubbles();
}

// ---------- drawing ----------

const pathOf = (rings) => rings.map((ring) => `M${ring.map(([x, y]) => `${x} ${y}`).join("L")}Z`).join("");

function drawOutlines() {
  clear(ui.areas).append(
    ...outlines.barangays.map((b) =>
      s("path", { class: "map__area", d: pathOf(b.rings), "data-psgc": b.psgc }, s("title", {}, t.outline(b.name))),
    ),
  );
  for (const path of ui.areas.children) path.addEventListener("click", () => !ui.dragged && choose(path.getAttribute("data-psgc")));
}

/** The bubble a barangay is drawn with: its class, size in pixels and whether it is a square. */
function lookOf(b) {
  if (view === "risk") return { cls: b.level === null ? "dot--none" : LEVEL_CLASS[b.level], px: SIZE.risk, square: false };
  const bin = b.bin ?? "unknown";
  return {
    few: { cls: "dot--few", px: SIZE.few, square: false },
    some: { cls: "dot--some", px: SIZE.some, square: true },
    low: { cls: "dot--rlow", px: SIZE.low, square: false },
    high: { cls: "dot--rhigh", px: SIZE.high, square: false },
    unknown: { cls: "dot--unknown", px: SIZE.unknown, square: false },
  }[bin];
}

/** What a barangay's bubble says in words (its tooltip), so the colour or shape is never the only carrier. */
function describe(b) {
  const state = view === "risk" ? (b.level === null ? t.notScored : shared.levels[b.level]) : binText(b);
  return [`${b.name}: ${state}`, b.cluster ? t.clusterWord[b.cluster] : null, b.standsOut ? t.standout[b.standsOut] : null].filter(Boolean).join("; ");
}

/** The mark for a standout: a diamond for a hot spot, a triangle for higher than its neighbours. */
function standoutShape(kind, x, y, r) {
  const k = r * 0.9;
  return s("polygon", {
    class: "mark",
    points: kind === "hot_spot" ? `${x} ${y - k} ${x + k} ${y} ${x} ${y + k} ${x - k} ${y}` : `${x} ${y - k} ${x + k} ${y + k} ${x - k} ${y + k}`,
  });
}

function drawBubbles() {
  const upp = unitsPerPixel();
  const px = (n) => n * upp;
  // the hatch of the "some" bin keeps its size on screen
  ui.hatch.setAttribute("width", px(SIZE.hatch));
  ui.hatch.setAttribute("height", px(SIZE.hatch));
  ui.hatchBack.setAttribute("width", px(SIZE.hatch));
  ui.hatchBack.setAttribute("height", px(SIZE.hatch));
  ui.hatchLine.setAttribute("d", `M0 ${px(SIZE.hatch)}L${px(SIZE.hatch)} 0`);
  ui.hatchLine.setAttribute("stroke-width", px(1.5));
  const items = data.barangays.map((b) => ({ b, shape: shapeOf(b.psgc), look: lookOf(b) })).filter((i) => i.shape);
  // larger ones first, so the smaller ones sit on top; equal sizes by risk, so the higher risk is on top
  items.sort((a, c) => c.look.px - a.look.px || (a.b.level ?? -1) - (c.b.level ?? -1));
  const layer = [];
  for (const { b, shape, look } of items) {
    const { x, y } = shape;
    const r = px(look.px);
    const mark = look.square
      ? s("rect", { class: `dot ${look.cls}`, x: x - r, y: y - r, width: 2 * r, height: 2 * r, rx: px(2), fill: "url(#map-hatch)" })
      : s("circle", { class: `dot ${look.cls}`, cx: x, cy: y, r });
    mark.addEventListener("click", () => !ui.dragged && choose(b.psgc));
    mark.append(s("title", {}, describe(b)));
    const g = s("g", {}, mark);
    if (b.cluster) g.append(s("circle", { class: `ring ring--${b.cluster}`, cx: x, cy: y, r: r + px(SIZE.ring) }));
    if (b.standsOut) g.append(standoutShape(b.standsOut, x + r + px(SIZE.markOffset), y - r - px(SIZE.markOffset), px(SIZE.mark)));
    layer.push(g);
  }
  clear(ui.bubbles).append(...layer);

  // the chosen barangay: its outline, its name, and its approximate purok locations
  for (const path of ui.areas.children) path.classList.toggle("map__area--selected", path.getAttribute("data-psgc") === selected);
  clear(ui.picked);
  if (selected && shapeOf(selected)) {
    const { x, y, name } = shapeOf(selected);
    ui.picked.append(s("text", { class: "map__name", x: x + px(12), y: y + px(4), "font-size": px(SIZE.text) }, name));
    for (const p of ui.panelData?.puroks ?? []) {
      if (!p.location) continue;
      const { x: lx, y: ly } = p.location;
      const a = px(SIZE.cross);
      ui.picked.append(
        s("g", {},
          s("line", { class: "where", x1: lx - a, y1: ly, x2: lx + a, y2: ly }),
          s("line", { class: "where", x1: lx, y1: ly - a, x2: lx, y2: ly + a }),
          s("text", { class: "where__text", x: lx + px(8), y: ly + px(4), "font-size": px(SIZE.text) }, `${p.name}: ${t.purokMarkerKey.split(" (")[0].toLowerCase()}`),
          s("title", {}, `${t.purokMarkerKey.split(" (")[0]}: ${p.name} (${p.location.source})`)),
      );
    }
  }
  ui.svg.classList.toggle("map__svg--zoomed", zoomLevel() > 1.001);
  ui.svg.style.touchAction = zoomLevel() > 1.001 ? "none" : "";
}

function swatch(kind) {
  const C = 18; // the middle of the 36 px swatch; one unit is one pixel, as on the map
  const svg = (...c) => s("svg", { viewBox: "0 0 36 36", "aria-hidden": "true", focusable: "false" }, ...c);
  const circle = (cls, r) => s("circle", { class: `dot ${cls}`, cx: C, cy: C, r });
  const ring = (cls, r) => s("circle", { class: `ring ${cls}`, cx: C, cy: C, r: r + SIZE.ring });
  switch (kind) {
    case "level0": case "level1": case "level2": case "level3": return svg(circle(LEVEL_CLASS[Number(kind.slice(5))], SIZE.risk));
    case "none": return svg(circle("dot--none", SIZE.risk));
    case "few": return svg(circle("dot--few", SIZE.few));
    case "some":
      return svg(
        s("defs", {}, s("pattern", { id: "key-hatch", patternUnits: "userSpaceOnUse", width: SIZE.hatch, height: SIZE.hatch }, s("rect", { class: "hatch-back", width: SIZE.hatch, height: SIZE.hatch }), s("path", { class: "hatch-line", d: `M0 ${SIZE.hatch}L${SIZE.hatch} 0`, "stroke-width": 1.5 }))),
        s("rect", { class: "dot dot--some", x: C - SIZE.some, y: C - SIZE.some, width: 2 * SIZE.some, height: 2 * SIZE.some, rx: 2, fill: "url(#key-hatch)" }),
      );
    case "low": return svg(circle("dot--rlow", SIZE.low));
    case "high": return svg(circle("dot--rhigh", SIZE.high));
    case "unknown": return svg(circle("dot--unknown", SIZE.unknown));
    case "confirmed": return svg(circle("dot--none", SIZE.risk), ring("ring--confirmed", SIZE.risk));
    case "possible": return svg(circle("dot--none", SIZE.risk), ring("ring--possible", SIZE.risk));
    case "hot_spot": case "higher_than_neighbours": return svg(standoutShape(kind, C, C, SIZE.mark));
    default: return svg(s("line", { class: "where", x1: C - SIZE.cross, y1: C, x2: C + SIZE.cross, y2: C }), s("line", { class: "where", x1: C, y1: C - SIZE.cross, x2: C, y2: C + SIZE.cross }));
  }
}

function drawKey() {
  const entry = (kind, text) => h("li", {}, swatch(kind), h("span", {}, text));
  const riskEntries = shared.levels.map((label, i) => entry(`level${i}`, label)).concat([entry("none", t.notScored)]);
  const caseEntries = ["few", "some", "low", "high", "unknown"].map((bin) => entry(bin, t.bins[bin]));
  const seen = (kind) => data.barangays.some((b) => b.standsOut === kind);
  clear(ui.key).append(
    h("p", { class: "mapkey__title" }, view === "risk" ? t.legendRisk : t.legendCases),
    h("ul", { class: "mapkey" }, ...(view === "risk" ? riskEntries : caseEntries)),
    h("p", { class: "mapkey__title" }, t.legendTitle),
    h(
      "ul",
      { class: "mapkey" },
      entry("confirmed", t.confirmed),
      entry("possible", t.possible),
      ...["hot_spot", "higher_than_neighbours"].filter(seen).map((kind) => entry(kind, t.standoutKey[kind])),
      ui.panelData?.puroks.some((p) => p.location) ? entry("where", t.purokMarkerKey) : null,
    ),
  );
}

function patternText(p) {
  if (!p) return "";
  if (!p.testable) return t.patternNot[p.reason];
  const i = p.i.toFixed(2);
  const pv = p.p < 0.001 ? "below 0.001" : p.p.toFixed(3);
  return p.p <= ALPHA ? (p.i > p.expected ? t.patternAlike(i, pv) : t.patternUnlike(i, pv)) : t.patternNone(i, pv);
}

// ---------- the list ----------

function binText(b) {
  return b.bin ? t.binShort[b.bin] : t.binShort.unknown;
}

function drawList() {
  const rows = data.barangays.filter((b) => plain(b.name).includes(plain(filter.trim())));
  clear(ui.list).append(
    ...rows.map((b) =>
      h(
        "li",
        {},
        h(
          "button",
          { class: "mapitem", type: "button", "data-psgc": b.psgc, "aria-pressed": String(b.psgc === selected), onclick: () => choose(b.psgc) },
          h("span", { class: "mapitem__name" }, b.name),
          h("span", { class: "marks" }, levelBadge(b), clusterBadge({ cluster: b.cluster === "confirmed", possibleTotal: b.cluster === "possible" ? 0 : null })),
          h("span", { class: "mapitem__sub" }, binText(b)),
          b.standsOut ? h("span", { class: "mapitem__sub" }, `${t.standout[b.standsOut]}: ${t.notConfirmed}`) : null,
        ),
      ),
    ),
  );
  if (!rows.length) ui.list.append(h("li", { class: "empty" }, t.noMatch));
  ui.found.textContent = filter.trim() ? t.matches(rows.length) : "";
}

// ---------- the panel ----------

function statusLine(p) {
  if (p.cluster === "possible") return t.panel.possible;
  if (p.cluster === "confirmed") return p.clusterByTotal ? t.panel.byTotal : p.clusterByCount ? t.panel.byCount : t.panel.inPurok;
  return t.panel.noCluster;
}

function drawPanel(p) {
  const a = p.window[0].label;
  const b = p.window[p.window.length - 1].label;
  const rows = p.puroks.map((x) => h("tr", {}, h("th", { scope: "row" }, x.name), h("td", {}, String(x.cases)), h("td", {}, x.cluster ? t.panel.clusterIn : t.panel.none)));
  const sources = [...new Set(p.puroks.filter((x) => x.location).map((x) => x.location.source))];
  const missing = p.puroks.some((x) => !x.location);
  ui.heading = h("h2", { class: "panel__title", id: "panel-title", tabindex: "-1" }, t.panel.title(p.name));
  clear(ui.panel).append(
    h(
      "section",
      { class: "card panel", "aria-labelledby": "panel-title" },
      h(
        "div",
        { class: "panel__head" },
        h("div", {}, ui.heading, h("p", { class: "marks panel__line" }, levelBadge(p), clusterBadge({ cluster: p.cluster === "confirmed", possibleTotal: p.cluster === "possible" ? 0 : null }))),
        h("button", { class: "btn btn--sm", type: "button", onclick: close }, t.panel.close),
      ),
      h("p", { class: "panel__line" }, statusLine(p)),
      h("p", { class: "panel__note" }, t.panel.weeks(a, b), " ", t.panel.counts),
      p.total === null ? null : h("p", { class: "panel__line" }, t.panel.total(p.total)),
      p.puroks.length
        ? h("div", { class: "table-wrap" }, h("table", { class: "table" }, h("caption", { class: "sr-only" }, t.panel.puroks), h("thead", {}, h("tr", {}, ...[t.panel.purok, t.panel.cases, t.panel.status].map((c) => h("th", { scope: "col" }, c)))), h("tbody", {}, ...rows)))
        : h("p", { class: "panel__line muted" }, t.panel.noPuroks),
      p.unrecorded === null ? null : h("p", { class: "panel__line" }, t.panel.unrecorded(p.unrecorded)),
      sources.length ? h("p", { class: "panel__note" }, t.panel.markers(sources.join(", ")), missing ? ` ${t.panel.noLocation}` : "") : null,
      ...p.notes.map((n) => h("p", { class: "panel__note" }, n.kind === "near_edge" ? t.panel.nearEdge(n.purok, n.metres) : t.panel.lookalike(n.purok, n.caseName))),
      h("p", { class: "panel__line" }, h("a", { href: barangayHref(p.psgc) }, t.panel.open)),
    ),
  );
}

async function choose(psgc) {
  selected = psgc;
  ui.panelData = null;
  clear(ui.panel).append(h("p", { class: "empty", role: "status" }, t.panel.loading));
  drawList();
  centreOn(psgc);
  try {
    const panel = await get(`/api/officer/map/barangays/${encodeURIComponent(psgc)}?week=${encodeURIComponent(data.week.label)}`);
    if (selected !== psgc) return; // another barangay was chosen meanwhile
    ui.panelData = panel;
    drawPanel(panel);
    drawBubbles();
    drawKey();
    ui.heading.focus();
  } catch (err) {
    if (selected !== psgc) return;
    clear(ui.panel).append(h("p", { class: "banner banner--error", role: "alert" }, err instanceof ApiError ? err.message : t.panel.loadError));
  }
}

function close() {
  const was = selected;
  selected = null;
  ui.panelData = null;
  clear(ui.panel);
  drawList();
  drawBubbles();
  drawKey();
  ui.list.querySelector(`[data-psgc="${was}"]`)?.focus();
}

// ---------- the page ----------

function drawView() {
  for (const [name, button] of Object.entries(ui.viewButtons)) button.setAttribute("aria-pressed", String(name === view));
  drawBubbles();
  drawKey();
}

function weekControl(weeks, current) {
  const ascending = [...weeks].reverse();
  const slider = h("input", { id: "map-week", type: "range", min: "0", max: String(Math.max(0, ascending.length - 1)), step: "1", value: String(ascending.indexOf(current)), disabled: ascending.length < 2 });
  const out = h("output", { for: "map-week", id: "map-week-out" }, "");
  const text = (label) => `${label}${label === weeks[0] ? ` (${t.weekLatest})` : ""}`;
  const show = (label) => {
    out.textContent = label === data.week.label ? t.weekText(weekText(data.week)) : t.weekText(text(label));
    slider.setAttribute("aria-valuetext", text(label));
  };
  slider.addEventListener("input", () => show(ascending[Number(slider.value)]));
  slider.addEventListener("change", () => load(ascending[Number(slider.value)]));
  show(current);
  return h("div", { class: "mapbar__week" }, h("label", { for: "map-week", class: "group__title" }, t.week), slider, out);
}

function build() {
  full = wholeTown();
  const town = me.town.name;
  const confirmed = data.barangays.filter((b) => b.cluster === "confirmed").length;
  const possible = data.barangays.filter((b) => b.cluster === "possible").length;

  ui.viewButtons = {
    risk: h("button", { class: "btn btn--sm", type: "button", "aria-pressed": "true", onclick: () => ((view = "risk"), drawView()) }, t.viewRisk),
    cases: h("button", { class: "btn btn--sm", type: "button", "aria-pressed": "false", onclick: () => ((view = "cases"), drawView()) }, t.viewCases),
  };
  ui.areas = s("g", {});
  ui.bubbles = s("g", {});
  ui.picked = s("g", {});
  ui.hatchBack = s("rect", { class: "hatch-back" });
  ui.hatchLine = s("path", { class: "hatch-line" });
  ui.hatch = s("pattern", { id: "map-hatch", patternUnits: "userSpaceOnUse" }, ui.hatchBack, ui.hatchLine);
  ui.inner = s("svg", { x: 0, y: 0, width: "100%", height: "100%", preserveAspectRatio: "xMidYMid meet", viewBox: `${full.x} ${full.y} ${full.w} ${full.h}` }, ui.areas, ui.bubbles, ui.picked);
  // the label sits in the outer drawing, which does not zoom or move, so it stays in every screenshot
  ui.labelBack = s("rect", { class: "map__label-back", x: 8, y: 8, width: 236, height: 26, rx: 6 });
  ui.labelText = s("text", { class: "map__label", x: 18, y: 26 }, t.synthetic);
  const label = data.dataLabel === "SYNTHETIC" ? [ui.labelBack, ui.labelText] : [];
  // the marks of an exploratory result say so inside the drawing too, so a screenshot keeps the caveat
  const caveat = data.barangays.some((b) => b.standsOut) ? [s("text", { class: "map__caveat", x: 12, y: "100%", dy: -12 }, t.standoutInMap)] : [];
  ui.svg = s("svg", { class: "map__svg", role: "img", "aria-label": t.alt(town, data.barangays.length, confirmed, possible) }, s("defs", {}, ui.hatch), ui.inner, ...label, ...caveat);
  ui.key = h("div");
  ui.pattern = h("p", { class: "pattern" }, patternText(data.pattern));
  ui.panel = h("div", { id: "map-panel" });
  ui.list = h("ul", { class: "mapitems mapitems--scroll" });
  ui.found = h("p", { class: "sr-only", role: "status" });
  const search = h("input", { class: "input", id: "map-filter", type: "search", autocomplete: "off", oninput: (e) => ((filter = e.target.value), drawList()) });
  const standouts = data.barangays.filter((b) => b.standsOut).length;

  clear(body).append(
    h(
      "div",
      { class: "mapview" },
      h(
        "section",
        { class: "card", "aria-labelledby": "map-title" },
        h("h2", { class: "sr-only", id: "map-title" }, t.title),
        h(
          "div",
          { class: "mapbar" },
          weekControl(data.weeks, data.week.label),
          h("fieldset", { class: "mapbar__view" }, h("legend", {}, t.viewLabel), ui.viewButtons.risk, ui.viewButtons.cases),
          h("div", { class: "mapbar__zoom" },
            h("button", { class: "btn btn--sm", type: "button", "aria-label": t.zoomIn, onclick: () => zoomBy(ZOOM_STEP) }, "+"),
            h("button", { class: "btn btn--sm", type: "button", "aria-label": t.zoomOut, onclick: () => zoomBy(1 / ZOOM_STEP) }, "−"),
            h("button", { class: "btn btn--sm", type: "button", onclick: showWhole }, t.zoomReset)),
        ),
        h("div", { class: "map" }, ui.svg),
        h("p", { class: "map__hint" }, t.zoomHint),
        ui.key,
        ui.pattern,
        h("p", { class: "map__note" }, t.standoutNote, " ", standouts ? "" : t.noStandout),
        h("p", { class: "map__note" }, t.limits),
        h("p", { class: "map__note" }, outlines.attribution, " ", t.outlinesNote),
      ),
      h(
        "div",
        { class: "mapview__side" },
        ui.panel,
        h(
          "section",
          { class: "card", "aria-labelledby": "map-list-title" },
          h("div", { class: "card__head" }, h("div", {}, h("h2", { id: "map-list-title" }, t.listTitle), h("p", { class: "card__sub" }, t.listNote))),
          h("div", { class: "toolbar" }, h("label", { class: "sr-only", for: "map-filter" }, t.filter), h("div", { class: "search" }, search)),
          ui.found,
          ui.list,
        ),
      ),
    ),
  );
  search.setAttribute("placeholder", t.filter);
  // fit the label's box to its text (set once the text is on the page and can be measured)
  if (data.dataLabel === "SYNTHETIC") ui.labelBack.setAttribute("width", Math.ceil(ui.labelText.getComputedTextLength()) + 20);
  drawOutlines();
  wireMap();
  box = { ...full };
  drawList();
  drawView();
}

/** Drag to move, Ctrl and the wheel to zoom. A click is not a drag. */
function wireMap() {
  let start = null;
  ui.dragged = false;
  const toUnits = (event) => {
    const r = ui.svg.getBoundingClientRect();
    const upp = unitsPerPixel();
    return { x: box.x + (event.clientX - r.left - (r.width - box.w / upp) / 2) * upp, y: box.y + (event.clientY - r.top - (r.height - box.h / upp) / 2) * upp };
  };
  ui.svg.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    start = { px: e.clientX, py: e.clientY, box: { ...box }, id: e.pointerId };
    ui.dragged = false;
  });
  ui.svg.addEventListener("pointermove", (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.px;
    const dy = e.clientY - start.py;
    if (!ui.dragged && Math.hypot(dx, dy) < DRAG_PIXELS) return;
    if (!ui.dragged) {
      ui.dragged = true;
      ui.svg.setPointerCapture(e.pointerId);
      ui.svg.classList.add("map__svg--dragging");
    }
    const upp = unitsPerPixel();
    setBox({ ...start.box, x: start.box.x - dx * upp, y: start.box.y - dy * upp });
  });
  const end = () => {
    if (!start) return;
    start = null;
    ui.svg.classList.remove("map__svg--dragging");
    // a click fires right after the button is released: it must still see that this was a drag
    window.setTimeout(() => (ui.dragged = false), 0);
  };
  ui.svg.addEventListener("pointerup", end);
  ui.svg.addEventListener("pointercancel", end);
  ui.svg.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return; // a plain wheel scrolls the page
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, toUnits(e));
  }, { passive: false });
  if (typeof ResizeObserver === "function") new ResizeObserver(() => data && drawBubbles()).observe(ui.svg);
}

let loadCount = 0;

async function load(week = "") {
  const mine = ++loadCount; // a slow answer for an earlier week must not replace a later one
  showState(body, "loading", { message: strings.common.loading });
  try {
    const next = await get(`/api/officer/map${week ? `?week=${encodeURIComponent(week)}` : ""}`);
    if (mine !== loadCount) return;
    data = next;
    if (data.problem === "no_scores") return showState(body, "empty", { message: t.noScores });
    outlines = outlines ?? (await get("/api/officer/map/outlines"));
    if (mine !== loadCount) return;
    const keep = selected && byPsgc(selected) ? selected : null;
    selected = null;
    build();
    if (keep) await choose(keep);
    if (week) {
      announce(t.weekText(weekText(data.week)));
      document.getElementById("map-week")?.focus(); // the page body was redrawn: keep the keyboard on the slider
    }
  } catch (err) {
    showState(body, "error", { message: err instanceof ApiError ? err.message : t.loadError, onRetry: () => load(week) });
  }
}

document.getElementById("main").append(head, body);
me = await mountShell({ active: "map" });
await load();
