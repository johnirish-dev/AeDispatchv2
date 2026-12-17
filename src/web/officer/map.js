// Cluster map: one bubble per barangay at its label point (inside its outline) over faint barangay outlines, zoom and pan by
// the SVG viewBox, the list beside it as the main way in, and a panel with the selected barangay's
// puroks. The server decides everything shown on the map (levels, clusters, bins, standouts) and sends
// no case count with it; this page only draws. The panel is the officer's own data and has exact counts.
//
// Sizes that must stay the same on screen are worked out from the zoom (units per pixel) every time the
// bubbles are drawn; only the viewBox changes while the map is dragged.

import { ApiError, get } from "../shared/api.js";
import { shownLabel } from "../shared/display.js";
import { announce, clear, h, s, showState } from "../shared/dom.js";
import { icon } from "../shared/icons.js";
import { mountShell } from "../shared/shell.js";
import { mapSkeleton } from "../shared/skeleton.js";
import { strings } from "../shared/strings.js";
import { LEVEL_CLASS, PIN, basemapElements, footRing, pathOf, pinParts } from "./mapdraw.js";
import { barangayHref, clusterBadge, levelBadge, weekText } from "./parts.js";

const t = strings.officer.map;
const shared = strings.officer.shared;
const ZOOM_STEP = 1.5;
const MAX_ZOOM = 40; // times the whole-town view
const DRAG_PIXELS = 4;
const ALPHA = 0.05;
// Sizes in screen pixels, used by the drawing and by the key so the two always match.
const SHEET_WIDTH = 700; // a map this narrow (or narrower) shows the details as a sheet from the bottom; map.css uses the same number
const SHEET_SHARE = 0.6; // the most of the map height that sheet may cover (map.css too)
const HOVER_MS = 500; // how long the mouse rests on a pin before its callout shows
const LEAVE_MS = 200; // how long the callout stays when the pointer leaves, so the pointer can reach it
const SIZE = { risk: 8, few: 5, some: 9, low: 9, high: 15, unknown: 4, ring: 4, mark: 5, markOffset: 2, cross: 5, text: 12, hatch: 6 };

const head = h("header", { class: "page-head" }, h("div", {}, h("h1", { class: "page-title" }, t.title)));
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
const boxes = new Map(); // each barangay's bounding box, by code
let openedFrom = "list"; // where the details were opened from, so closing them puts the focus back there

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

/** Move the view by a fraction of its size (for the arrow buttons). */
function panBy(dx, dy) {
  setBox({ ...box, x: box.x + dx * box.w, y: box.y + dy * box.h });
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

/** The part of the map, in pixels, that the details cover: the right side on a wide map, the bottom on a narrow one. */
function coveredByDetails() {
  if (!ui.panel.childElementCount) return { x: 0, y: 0 };
  return ui.mapBox.clientWidth <= SHEET_WIDTH ? { x: 0, y: ui.mapBox.clientHeight * SHEET_SHARE } : { x: ui.panel.offsetWidth, y: 0 };
}

/** Centre on a barangay, close enough that it fills a good part of the map. */
function centreOn(psgc) {
  const shape = shapeOf(psgc);
  if (!shape) return;
  const b = bounds(shape.rings);
  const w = Math.min(full.w, Math.max(b.w * 2.2, full.w / 6));
  const k = w / full.w;
  const r = ui.svg.getBoundingClientRect();
  const upp = r.width && r.height ? Math.max(w / r.width, (full.h * k) / r.height) : 0;
  // the details cover part of the map: put the barangay in the middle of the part left uncovered
  const cover = coveredByDetails();
  setBox({ x: b.x + b.w / 2 - w / 2 + (cover.x * upp) / 2, y: b.y + b.h / 2 - (full.h * k) / 2 + (cover.y * upp) / 2, w, h: full.h * k });
  drawBubbles();
}

// ---------- drawing ----------

function drawOutlines() {
  boxes.clear();
  for (const b of outlines.barangays) boxes.set(b.psgc, bounds(b.rings));
  clear(ui.areas).append(
    ...outlines.barangays.map((b) =>
      s("path", { class: "map__area", d: pathOf(b.rings), "data-psgc": b.psgc }),
    ),
  );
  for (const path of ui.areas.children) {
    const psgc = path.getAttribute("data-psgc");
    path.addEventListener("click", (e) => activate(psgc, e));
  }
}

/** Roads, rivers and the coast, once; they never change with the week. Widths are in pixels (css). */
function drawBasemap() {
  clear(ui.base).append(...basemapElements(outlines));
}

/** The scale bar, the north arrow and the credit: fixed on the screen, redrawn when the zoom or size changes. */
function drawScale() {
  const r = ui.svg.getBoundingClientRect();
  if (!r.width) return;
  const upp = unitsPerPixel();
  const metres = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find((m) => m / upp >= 60) ?? 5000;
  const bar = metres / upp;
  const credit = outlines.basemap?.attribution ?? "";
  ui.credit.textContent = credit;
  ui.credit.setAttribute("x", r.width - 12);
  ui.credit.setAttribute("y", r.height - 12);
  const y = r.height - 36;
  ui.scaleBar.setAttribute("x", r.width - 12 - bar);
  ui.scaleBar.setAttribute("y", y);
  ui.scaleBar.setAttribute("width", bar);
  ui.scaleText.textContent = t.scaleText(metres);
  ui.scaleText.setAttribute("x", r.width - 12 - bar);
  ui.scaleText.setAttribute("y", y - 4);
  const nx = r.width - 22;
  ui.north.setAttribute("points", `${nx},10 ${nx + 7},28 ${nx},24 ${nx - 7},28`);
  ui.northText.setAttribute("x", nx);
  ui.northText.setAttribute("y", 44);
}

const PIN_SCALE = 0.85; // a pin's head is this share of the old bubble size, so the pins stay about as big as the bubbles were
const PIN_MIN = 4.5;

function lookOf(b) {
  const look = bubbleOf(b);
  return { ...look, pin: Math.max(PIN_MIN, look.px * PIN_SCALE) };
}

/** What a barangay's pin says: its class, a size in pixels (the old bubble size) and whether it is hatched. */
function bubbleOf(b) {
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
  hideCallout(); // the marks are drawn again, so a callout would point at nothing
  ui.marks.clear();
  ui.growing = null;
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
    const r = px(look.pin);
    const [mark, hole] = pinParts(look.cls, x, y, r, look.square ? "url(#map-hatch)" : null);
    for (const [name, value] of Object.entries({ "data-psgc": b.psgc, tabindex: "0", role: "button", "aria-label": describe(b) })) mark.setAttribute(name, value);
    mark.addEventListener("click", (e) => activate(b.psgc, e));
    const body = s("g", { class: "pin" }, mark, hole);
    const g = s("g", {}, body);
    // the pin under the mouse grows about its foot and comes to the front, so it is clear which one is meant
    const grow = (on) => {
      if (on) {
        if (ui.growing && ui.growing.mark !== mark) ui.growing.grow(false); // only one at a time, even if a leave was missed
        ui.growing = { mark, grow };
        body.classList.add("pin--grown");
        if (g.nextSibling) g.parentNode.append(g);
      } else {
        body.classList.remove("pin--grown");
        if (ui.growing?.mark === mark) ui.growing = null;
      }
    };
    mark.addEventListener("pointerenter", (e) => {
      if (e.pointerType !== "mouse") return;
      grow(true);
      window.clearTimeout(ui.hoverTimer);
      ui.hoverTimer = window.setTimeout(() => showCallout(b.psgc), HOVER_MS); // only after the mouse has rested on the pin
    });
    mark.addEventListener("pointerleave", () => { grow(false); window.clearTimeout(ui.hoverTimer); leaveCallout(); });
    mark.addEventListener("focus", () => mark.matches(":focus-visible") && (grow(true), showCallout(b.psgc)));
    mark.addEventListener("blur", (e) => { grow(false); if (!ui.callout.contains(e.relatedTarget)) leaveCallout(); });
    mark.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      choose(b.psgc, "map");
    });
    ui.marks.set(b.psgc, mark);
    if (b.cluster) g.prepend(footRing(b.cluster, x, y, r * 0.9 + px(SIZE.ring)));
    if (b.standsOut) g.append(standoutShape(b.standsOut, x + r + px(SIZE.markOffset + 3), y - PIN.height * r + px(2), px(SIZE.mark)));
    layer.push(g);
  }
  clear(ui.bubbles).append(...layer);
  drawNames(items, upp);
  drawScale();

  // the chosen barangay: its outline, its name, and its approximate purok locations
  for (const path of ui.areas.children) path.classList.toggle("map__area--selected", path.getAttribute("data-psgc") === selected);
  clear(ui.picked);
  if (selected && shapeOf(selected)) {
    const { x, y, name } = shapeOf(selected);
    const pin = lookOf(byPsgc(selected)).pin;
    ui.picked.append(s("text", { class: "map__name", x: x + px(pin + 5), y: y - px(pin * PIN.head - 4), "font-size": px(SIZE.text) }, name));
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

// ---------- the callout ----------
// A small card that points at a barangay's bubble: on hover (mouse), on tap (touch) and on keyboard focus.
// It says the name and the level in words and has a button for the details. It shows no case counts. It
// stays while the pointer is over it, and Escape closes it (WCAG 1.4.13).

/** The pin drawn small, so the callout carries the same colour, hatch and foot ring as the map. */
function calloutIcon(b) {
  const look = lookOf(b);
  const [mark, hole] = pinParts(look.cls, 14, 30, 6, look.square ? "#e3e6df" : null);
  return s("svg", { class: "callout__icon", viewBox: "0 11 28 26", "aria-hidden": "true", focusable: "false" }, b.cluster ? footRing(b.cluster, 14, 30, 11) : null, mark, hole);
}

function showCallout(psgc, stay = false) {
  window.clearTimeout(ui.leaveTimer);
  const b = byPsgc(psgc);
  const mark = ui.marks.get(psgc);
  if (!b || !mark || !ui.callout) return;
  ui.calloutStay = stay;
  if (ui.calloutFor !== psgc || ui.callout.hidden) {
    ui.calloutFor = psgc;
    ui.callout.setAttribute("aria-label", t.callout.label(b.name));
    const note = [b.level === null && b.reason ? t.notScoredBecause(b.reason) : null, view === "cases" ? binText(b) : null, b.standsOut ? t.standout[b.standsOut] : null].filter(Boolean);
    clear(ui.callout).append(
      h("div", { class: "callout__head" }, calloutIcon(b), h("strong", { class: "callout__name" }, b.name)),
      h("p", { class: "marks" }, levelBadge(b), clusterBadge({ cluster: b.cluster === "confirmed", possibleTotal: b.cluster === "possible" ? 0 : null })),
      ...note.map((line) => h("p", { class: "callout__note" }, line)),
    );
    ui.callout.hidden = false;
  }
  placeCallout(mark);
}

/** Above the bubble if it fits, else below; kept inside the map, with the pointer still on the bubble. */
function placeCallout(mark) {
  // positions are measured from the inside of the map's border, which is where an absolutely placed card starts
  const m = ui.mapBox.getBoundingClientRect();
  const x0 = m.left + ui.mapBox.clientLeft;
  const y0 = m.top + ui.mapBox.clientTop;
  const r = mark.getBoundingClientRect();
  const width = ui.callout.offsetWidth;
  const height = ui.callout.offsetHeight;
  const gap = 10;
  const centre = r.left + r.width / 2 - x0;
  const left = Math.round(Math.min(Math.max(centre - width / 2, 8), Math.max(8, ui.mapBox.clientWidth - width - 8)));
  const above = r.top - y0 - height - gap >= 8;
  const edge = parseFloat(getComputedStyle(ui.callout).borderLeftWidth) || 0; // the pointer is placed from the inside of the card's own border
  ui.callout.style.left = `${left}px`;
  ui.callout.style.top = `${Math.round(above ? r.top - y0 - height - gap : r.bottom - y0 + gap)}px`;
  ui.callout.style.setProperty("--pointer", `${(Math.min(Math.max(centre - left, 14), width - 14) - edge).toFixed(2)}px`);
  ui.callout.classList.toggle("callout--below", !above);
}

function hideCallout(keepPending = false) {
  window.clearTimeout(ui.leaveTimer);
  if (!keepPending) window.clearTimeout(ui.hoverTimer); // a pin the mouse has since moved onto keeps its own wait
  if (!ui.callout) return;
  ui.callout.hidden = true;
  ui.calloutFor = null;
  ui.calloutStay = false;
}

/** The pointer or focus left the bubble: close after a moment, unless it went onto the callout or the callout was opened by a tap. */
function leaveCallout() {
  window.clearTimeout(ui.leaveTimer);
  ui.leaveTimer = window.setTimeout(() => {
    if (!ui.calloutStay && !ui.callout.matches(":hover") && !ui.callout.contains(document.activeElement)) hideCallout(true);
  }, LEAVE_MS);
}

/** A click or tap on a barangay: a mouse opens the details at once, a finger shows the callout first. */
function activate(psgc, event) {
  if (ui.dragged) return;
  if (event.pointerType === "touch" && !(ui.calloutFor === psgc && !ui.callout.hidden)) showCallout(psgc, true); // a second tap opens the details
  else choose(psgc, "map");
}

const NAME_CHAR_PX = 7; // a name's width on screen, about, at 12 px

/** Barangay names, as a map does: a name is shown only where it fits inside its barangay and does not touch a bubble or another name. */
function drawNames(items, upp) {
  const px = (n) => n * upp;
  const taken = items.map(({ shape, look }) => ({ x0: shape.x - px(look.pin + 6), x1: shape.x + px(look.pin + 6), y0: shape.y - px(look.pin * PIN.height + 4), y1: shape.y + px(look.pin * 0.45 + 8) }));
  const free = (r) => taken.every((o) => r.x1 < o.x0 || r.x0 > o.x1 || r.y1 < o.y0 || r.y0 > o.y1);
  const areaOf = (psgc) => (boxes.get(psgc) ? boxes.get(psgc).w * boxes.get(psgc).h : 0);
  const names = [];
  for (const { b, shape, look } of [...items].sort((a, c) => areaOf(c.b.psgc) - areaOf(a.b.psgc))) {
    const box = boxes.get(b.psgc);
    if (!box || b.psgc === selected) continue;
    const width = px(b.name.length * NAME_CHAR_PX);
    const rect = { x0: shape.x - width / 2, x1: shape.x + width / 2, y0: shape.y + px(look.pin * 0.45 + 9), y1: shape.y + px(look.pin * 0.45 + 23) };
    if (rect.x0 < box.x || rect.x1 > box.x + box.w || rect.y1 > box.y + box.h || !free(rect)) continue;
    taken.push(rect);
    names.push(s("text", { class: "map__place", x: shape.x, y: rect.y1 - px(3), "text-anchor": "middle", "font-size": px(SIZE.text) }, b.name));
  }
  clear(ui.names).append(...names);
}

function swatch(kind) {
  const C = 18; // the middle of the 36 px swatch; one unit is one pixel, as on the map
  const svg = (...c) => s("svg", { viewBox: "0 0 36 36", "aria-hidden": "true", focusable: "false" }, ...c);
  const pinOf = (cls, px, fill = null) => {
    const r = Math.max(PIN_MIN, px * PIN_SCALE);
    return pinParts(cls, C, C + (PIN.height / 2) * r, r, fill); // the pin is centred in the swatch
  };
  const ringOf = (cls, px) => {
    const r = Math.max(PIN_MIN, px * PIN_SCALE);
    return footRing(cls, C, C + (PIN.height / 2) * r, r * 0.9 + SIZE.ring);
  };
  switch (kind) {
    case "level0": case "level1": case "level2": case "level3": return svg(...pinOf(LEVEL_CLASS[Number(kind.slice(5))], SIZE.risk));
    case "none": return svg(...pinOf("dot--none", SIZE.risk));
    case "road": return svg(s("line", { class: "base base__case--road_major", x1: 4, y1: C, x2: 32, y2: C }), s("line", { class: "base base--road_major", x1: 4, y1: C, x2: 32, y2: C }));
    case "water": return svg(s("line", { class: "base base--river", x1: 4, y1: C, x2: 32, y2: C }));
    case "few": return svg(...pinOf("dot--few", SIZE.few));
    case "some":
      return svg(
        s("defs", {}, s("pattern", { id: "key-hatch", patternUnits: "userSpaceOnUse", width: SIZE.hatch, height: SIZE.hatch }, s("rect", { class: "hatch-back", width: SIZE.hatch, height: SIZE.hatch }), s("path", { class: "hatch-line", d: `M0 ${SIZE.hatch}L${SIZE.hatch} 0`, "stroke-width": 1.5 }))),
        ...pinOf("dot--some", SIZE.some, "url(#key-hatch)"),
      );
    case "low": return svg(...pinOf("dot--rlow", SIZE.low));
    case "high": return svg(...pinOf("dot--rhigh", SIZE.high));
    case "unknown": return svg(...pinOf("dot--unknown", SIZE.unknown));
    case "confirmed": return svg(ringOf("confirmed", SIZE.risk), ...pinOf("dot--none", SIZE.risk));
    case "possible": return svg(ringOf("possible", SIZE.risk), ...pinOf("dot--none", SIZE.risk));
    case "hot_spot": case "higher_than_neighbours": return svg(standoutShape(kind, C, C, SIZE.mark));
    default: return svg(s("line", { class: "where", x1: C - SIZE.cross, y1: C, x2: C + SIZE.cross, y2: C }), s("line", { class: "where", x1: C, y1: C - SIZE.cross, x2: C, y2: C + SIZE.cross }));
  }
}

function drawKey() {
  const entry = (kind, text) => h("li", {}, swatch(kind), h("span", {}, text));
  const riskEntries = shared.levels.map((label, i) => entry(`level${i}`, label)).concat([entry("none", t.notScored)]);
  const caseEntries = ["few", "some", "low", "high", "unknown"].map((bin) => entry(bin, binWords(t.bins, bin)));
  const seen = (kind) => data.barangays.some((b) => b.standsOut === kind);
  clear(ui.key).append(
    h("p", { class: "mapkey__title" }, view === "risk" ? t.legendRisk : t.legendCases),
    h("ul", { class: "mapkey" }, ...(view === "risk" ? riskEntries : caseEntries)),
    h("p", { class: "mapkey__title" }, t.legendMarks),
    h(
      "ul",
      { class: "mapkey" },
      entry("confirmed", t.confirmed),
      entry("possible", t.possible),
      ...["hot_spot", "higher_than_neighbours"].filter(seen).map((kind) => entry(kind, t.standoutKey[kind])),
      ui.panelData?.puroks.some((p) => p.location) ? entry("where", t.purokMarkerKey) : null,
      outlines.basemap ? entry("road", t.roadKey) : null,
      outlines.basemap ? entry("water", t.waterKey) : null,
    ),
    h("p", { class: "mapkey__credit" }, outlines.attribution, " ", t.outlinesNote, outlines.basemap ? ` ${outlines.basemap.attribution}.` : ""),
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

/** A bin's words, with the smallest count shown and the rate edge the server uses. */
const binWords = (set, bin) => set[bin](data.rateBins.minShown, data.rateBins.edge);

function binText(b) {
  return binWords(t.binShort, b.bin ?? "unknown");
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
          { class: "mapitem", type: "button", "data-psgc": b.psgc, "aria-current": b.psgc === selected ? "true" : null, onclick: () => choose(b.psgc, "list") },
          h("span", { class: "mapitem__name" }, b.name),
          h("span", { class: "marks" }, levelBadge(b), clusterBadge({ cluster: b.cluster === "confirmed", possibleTotal: b.cluster === "possible" ? 0 : null })),
          b.level === null && b.reason ? h("span", { class: "mapitem__sub" }, t.notScoredBecause(b.reason)) : null,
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
      ...p.notes.map((n) => h("p", { class: "panel__note" }, n.kind === "near_edge" ? t.panel.nearEdge(n.purok, n.metres) : n.kind === "lookalike" ? t.panel.lookalike(n.purok, n.caseName) : t.panel.locationsFile)),
      h("p", { class: "panel__line" }, h("a", { href: barangayHref(p.psgc) }, t.panel.open)),
    ),
  );
}

async function choose(psgc, from = openedFrom) {
  openedFrom = from;
  hideCallout();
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
    ui.heading.focus({ preventScroll: true });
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
  // the focus goes back to where the details were opened from
  if (openedFrom === "map") ui.marks.get(was)?.focus();
  else ui.list.querySelector(`[data-psgc="${was}"]`)?.focus();
}

// ---------- the page ----------

/**
 * A small popup that goes with a button: it shows when the button is pressed (and, unless hover is off, while the
 * mouse is on the button or the popup), and Escape or a press elsewhere closes it. Used for the legend, the note on
 * the pattern and the map controls.
 */
function popup(button, box, { hover = true } = {}) {
  const pop = { button, box, pinned: false, timer: 0 };
  pop.show = (open, delay = 0) => {
    window.clearTimeout(pop.timer);
    const apply = () => { box.hidden = !open; button.setAttribute("aria-expanded", String(open)); if (!open) pop.pinned = false; };
    if (delay) pop.timer = window.setTimeout(apply, delay);
    else apply();
  };
  button.addEventListener("click", () => { pop.pinned = box.hidden || !pop.pinned; pop.show(pop.pinned); });
  for (const el of hover ? [button, box] : []) {
    el.addEventListener("pointerenter", (e) => e.pointerType === "mouse" && pop.show(true));
    el.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && !pop.pinned && pop.show(false, 250));
  }
  (ui.pops ??= []).push(pop);
  return pop;
}

/** The filled half of the view toggle: one shape that slides under the pressed button. */
function moveThumb() {
  const on = ui.viewButtons[view];
  if (!ui.viewThumb || !on?.offsetWidth) return;
  ui.viewThumb.style.width = `${on.offsetWidth}px`;
  ui.viewThumb.style.transform = `translateX(${on.offsetLeft}px)`;
}

function drawView() {
  for (const [name, button] of Object.entries(ui.viewButtons)) button.setAttribute("aria-pressed", String(name === view));
  moveThumb();
  drawBubbles();
  drawKey();
}

/** Earlier and later week buttons around the week shown; the weeks are the scored ones, latest first. */
let lastStep = "earlier";
let justStepped = false;
const chevron = (turn) => s("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" }, s("polyline", { points: "7,15 12,9 17,15", transform: `rotate(${turn} 12 12)`, fill: "none", stroke: "currentColor", "stroke-width": 2.5, "stroke-linecap": "round", "stroke-linejoin": "round" }));

function weekControl(weeks, current) {
  const at = weeks.indexOf(current);
  const go = (to, step) => () => { lastStep = step; justStepped = true; load(to); };
  const slide = justStepped ? ` mapbar__weektext--${lastStep}` : ""; // the new week slides in from the side the button points to
  justStepped = false;
  const earlier = h("button", { class: "seg__btn mapbar__step", type: "button", "aria-label": t.weekEarlier, disabled: at >= weeks.length - 1, onclick: go(weeks[at + 1], "earlier") }, chevron(-90));
  const later = h("button", { class: "seg__btn mapbar__step", type: "button", "aria-label": t.weekLater, disabled: at <= 0, onclick: go(weeks[at - 1], "later") }, chevron(90));
  const label = h("span", { class: `mapbar__weektext${slide}`, id: "map-week", tabindex: "-1", title: weekText(data.week) }, current);
  ui.weekButtons = { earlier, later, label };
  return h("div", { class: "seg", role: "group", "aria-label": t.week }, earlier, label, later);
}

function build() {
  full = wholeTown();
  const town = me.town.name;
  const confirmed = data.barangays.filter((b) => b.cluster === "confirmed").length;
  const possible = data.barangays.filter((b) => b.cluster === "possible").length;

  ui.viewButtons = {
    risk: h("button", { class: "seg__btn", type: "button", "aria-pressed": "true", onclick: () => ((view = "risk"), drawView()) }, t.viewRisk),
    cases: h("button", { class: "seg__btn", type: "button", "aria-pressed": "false", onclick: () => ((view = "cases"), drawView()) }, t.viewCases),
  };
  ui.areas = s("g", {});
  ui.base = s("g", { "aria-hidden": "true" });
  ui.names = s("g", { "aria-hidden": "true" });
  ui.bubbles = s("g", {});
  ui.picked = s("g", {});
  ui.hatchBack = s("rect", { class: "hatch-back" });
  ui.hatchLine = s("path", { class: "hatch-line" });
  ui.hatch = s("pattern", { id: "map-hatch", patternUnits: "userSpaceOnUse" }, ui.hatchBack, ui.hatchLine);
  ui.inner = s("svg", { x: 0, y: 0, width: "100%", height: "100%", preserveAspectRatio: "xMidYMid meet", viewBox: `${full.x} ${full.y} ${full.w} ${full.h}` }, ui.areas, ui.base, ui.names, ui.bubbles, ui.picked);
  // the label sits in the outer drawing, which does not zoom or move, so it stays in every screenshot
  ui.labelBack = s("rect", { class: "map__label-back", x: 8, y: 8, width: 236, height: 26, rx: 6 });
  ui.labelText = s("text", { class: "map__label", x: 18, y: 26 }, t.synthetic);
  const label = shownLabel(data.dataLabel) === "SYNTHETIC" ? [ui.labelBack, ui.labelText] : [];
  // the marks of an exploratory result say so inside the drawing too, so a screenshot keeps the caveat
  ui.caveat = data.barangays.some((b) => b.standsOut) ? s("text", { class: "map__caveat", x: 12, y: 22 }, t.standoutInMap) : null;
  ui.scaleBar = s("rect", { class: "map__scale", height: 3 });
  ui.scaleText = s("text", { class: "map__scale-text" });
  ui.credit = s("text", { class: "map__credit", "text-anchor": "end" });
  ui.north = s("polygon", { class: "map__scale" });
  ui.northText = s("text", { class: "map__scale-text", "text-anchor": "middle" }, t.north);
  const fixed = s("g", { "aria-hidden": "true" }, ui.scaleBar, ui.scaleText, ui.credit, ui.north, ui.northText);
  ui.svg = s("svg", { class: "map__svg", role: "img", "aria-label": t.alt(town, data.barangays.length, confirmed, possible) }, s("defs", {}, ui.hatch), ui.inner, fixed, ...label, ...(ui.caveat ? [ui.caveat] : []));
  ui.key = h("div");
  ui.pattern = h("p", { class: "pattern" }, patternText(data.pattern));
  ui.panel = h("div", { class: "map__panel" });
  ui.callout = h("div", { class: "callout", role: "group", hidden: true });
  ui.callout.addEventListener("pointerenter", () => window.clearTimeout(ui.leaveTimer));
  ui.callout.addEventListener("click", () => ui.calloutFor && choose(ui.calloutFor, "map")); // the card itself opens the details
  ui.callout.addEventListener("pointerleave", leaveCallout);
  ui.marks = new Map();
  ui.list = h("ul", { class: "mapitems mapitems--scroll" });
  ui.found = h("p", { class: "sr-only", role: "status" });
  const search = h("input", { class: "input", id: "map-filter", type: "search", autocomplete: "off", oninput: (e) => ((filter = e.target.value), drawList()) });
  ui.pops = [];
  const keyButton = h("button", { class: "maplegend__btn", type: "button", "aria-expanded": "false", "aria-controls": "map-key", "aria-label": t.legendTitle, title: t.legendTitle }, icon("layers"));
  const keyBox = h("div", { class: "mapkeypop", id: "map-key", role: "group", "aria-label": t.legendTitle, hidden: true }, ui.key);
  popup(keyButton, keyBox, { hover: false });
  const aboutButton = h("button", { class: "mapq", type: "button", "aria-expanded": "false", "aria-controls": "map-about", "aria-label": t.aboutLabel }, "?");
  const aboutBox = h("div", { class: "mapkeypop mapkeypop--about", id: "map-about", role: "group", "aria-label": t.aboutLabel, hidden: true }, ui.pattern, h("p", { class: "map__note" }, t.limits));
  popup(aboutButton, aboutBox);
  // a pad: the four moves round a middle button that shows the whole town, and the zoom buttons beside it
  const triangle = (turn) => s("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" }, s("polyline", { points: "7,15 12,9 17,15", transform: `rotate(${turn} 12 12)`, fill: "none", stroke: "currentColor", "stroke-width": 2.5, "stroke-linecap": "round", "stroke-linejoin": "round" }));
  const padButton = (cls, turn, label, dx, dy) => h("button", { class: `mapctl__btn mapctl__pad ${cls}`, type: "button", "aria-label": label, onclick: () => panBy(dx, dy) }, triangle(turn));
  // closed: one small button; open: the pad, as in the map controls people know (press or hover to open)
  const ctlToggle = h(
    "button",
    { class: "mapctl__btn mapctl__toggle", type: "button", "aria-expanded": "false", "aria-controls": "map-controls", "aria-label": t.controlsLabel, title: t.controlsLabel },
    s("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" }, s("circle", { cx: 12, cy: 12, r: 6.5, fill: "none", stroke: "currentColor", "stroke-width": 2 }), s("circle", { cx: 12, cy: 12, r: 2 })),
  );
  const ctlBox = h(
    "div",
    { class: "mapctl__box", id: "map-controls", role: "group", "aria-label": t.controlsLabel, hidden: true },
    padButton("mapctl__up", 0, t.panUp, 0, -0.25),
    h("button", { class: "mapctl__btn mapctl__in", type: "button", "aria-label": t.zoomIn, onclick: () => zoomBy(ZOOM_STEP) }, "+"),
    padButton("mapctl__left", -90, t.panLeft, -0.25, 0),
    h("button", { class: "mapctl__btn mapctl__fit", type: "button", "aria-label": t.zoomReset, title: t.zoomReset, onclick: showWhole }, s("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" }, s("path", { d: "M5 10V5h5M14 5h5v5M19 14v5h-5M10 19H5v-5", fill: "none", stroke: "currentColor", "stroke-width": 2.5, "stroke-linecap": "round", "stroke-linejoin": "round" }))),
    padButton("mapctl__right", 90, t.panRight, 0.25, 0),
    h("button", { class: "mapctl__btn mapctl__mid", type: "button", "aria-label": t.controlsClose, title: t.controlsClose, onclick: () => { ctlPop.show(false); ctlToggle.focus(); } }, s("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" }, s("circle", { cx: 12, cy: 12, r: 6.5, fill: "none", stroke: "currentColor", "stroke-width": 2 }), s("circle", { cx: 12, cy: 12, r: 2 }))),
    padButton("mapctl__down", 180, t.panDown, 0, 0.25),
    h("button", { class: "mapctl__btn mapctl__out", type: "button", "aria-label": t.zoomOut, onclick: () => zoomBy(1 / ZOOM_STEP) }, "−"),
  );
  const ctlPop = popup(ctlToggle, ctlBox, { hover: false });
  ctlToggle.addEventListener("click", () => { if (!ctlBox.hidden) ctlBox.querySelector(".mapctl__mid").focus(); });
  const controls = h("div", { class: "mapctl" }, ctlToggle, ctlBox);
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
          (ui.viewSeg = h("div", { class: "seg seg--slide", role: "group", "aria-label": t.viewLabel }, (ui.viewThumb = h("span", { class: "seg__thumb", "aria-hidden": "true" })), ui.viewButtons.risk, ui.viewButtons.cases)),
          h("div", { class: "mapkeywrap" }, aboutBox, aboutButton),
        ),
        (ui.mapBox = h("div", { class: "map" }, ui.svg, h("div", { class: `maplegend${label.length ? " maplegend--below" : ""}` }, keyButton, keyBox), controls, ui.callout, ui.panel)),
      ),
      h(
        "div",
        { class: "mapview__side" },
        h(
          "section",
          { class: "card", "aria-labelledby": "map-list-title" },
          h("div", { class: "card__head" }, h("h2", { id: "map-list-title" }, t.listTitle)),
          h("div", { class: "toolbar" }, h("label", { class: "sr-only", for: "map-filter" }, t.filter), h("div", { class: "search" }, search)),
          ui.found,
          ui.list,
        ),
      ),
    ),
  );
  search.setAttribute("placeholder", t.filter);
  // fit the label's box to its text (set once the text is on the page and can be measured)
  if (shownLabel(data.dataLabel) === "SYNTHETIC") ui.labelBack.setAttribute("width", Math.ceil(ui.labelText.getComputedTextLength()) + 20);
  drawOutlines();
  drawBasemap();
  wireMap();
  box = { ...full };
  drawList();
  drawView();
  // the thumb is placed at once, and only moves with a transition from the next press on
  ui.viewSeg.classList.remove("seg--ready");
  window.requestAnimationFrame(() => ui.viewSeg.classList.add("seg--ready"));
  document.fonts?.ready.then(() => { ui.viewSeg.classList.remove("seg--ready"); moveThumb(); window.requestAnimationFrame(() => ui.viewSeg.classList.add("seg--ready")); });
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
  ui.svg.addEventListener("click", (e) => !e.target.closest("[data-psgc]") && hideCallout());
  // a fast mouse can skip the leave event of a pin: whenever the mouse moves, a pin that is not under it shrinks back
  const settle = () => {
    const g = ui.growing;
    if (g && !g.mark.matches(":hover") && document.activeElement !== g.mark) g.grow(false);
  };
  ui.svg.addEventListener("pointermove", settle);
  ui.svg.addEventListener("pointerleave", settle);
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
let drawn = false; // once the page is drawn, a week change replaces it without a loading screen, so focus is not thrown away

async function load(week = "") {
  const mine = ++loadCount; // a slow answer for an earlier week must not replace a later one
  if (!drawn) clear(body).append(mapSkeleton());
  try {
    const next = await get(`/api/officer/map${week ? `?week=${encodeURIComponent(week)}` : ""}`);
    if (mine !== loadCount) return;
    data = next;
    if (data.problem === "no_scores") {
      drawn = false;
      return showState(body, "empty", { message: t.noScores });
    }
    outlines = outlines ?? (await get("/api/officer/map/outlines"));
    if (mine !== loadCount) return;
    const keep = selected && byPsgc(selected) ? selected : null;
    selected = null;
    build();
    drawn = true;
    if (keep) await choose(keep);
    if (week) {
      announce(t.weekText(weekText(data.week)));
      // the page body was redrawn: keep the keyboard on the button that was pressed, or on the week if that one can go no further
      const { earlier, later, label } = ui.weekButtons;
      const want = lastStep === "later" ? later : earlier;
      (want.disabled ? label : want).focus();
    }
  } catch (err) {
    drawn = false;
    showState(body, "error", { message: err instanceof ApiError ? err.message : t.loadError, onRetry: () => load(week) });
  }
}

// Escape closes the callout first, then the details when the focus is in them
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !ui.callout) return;
  const open = (ui.pops ?? []).find((pop) => !pop.box.hidden);
  if (open) {
    const inside = open.box.contains(document.activeElement);
    open.show(false);
    if (inside) open.button.focus();
  } else if (!ui.callout.hidden) {
    const mark = ui.marks.get(ui.calloutFor);
    const inside = ui.callout.contains(document.activeElement);
    hideCallout();
    if (inside) mark?.focus();
  } else if (selected && ui.panel.contains(document.activeElement)) close();
});

// a press anywhere else closes a key that was pinned open
document.addEventListener("click", (e) => {
  for (const pop of ui.pops ?? []) if (pop.pinned && !pop.box.contains(e.target) && !pop.button.contains(e.target)) pop.show(false);
});

document.getElementById("main").append(head, body);
me = await mountShell({ active: "map" });
await load();
