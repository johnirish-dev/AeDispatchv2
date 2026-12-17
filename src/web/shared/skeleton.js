// The loading screens: grey blocks in the places where the content will be. Only the content is shown,
// not the buttons, filters or search boxes, and nothing moves. Styles are in officer.css (.sk).

import { h } from "./dom.js";
import { strings } from "./strings.js";

const block = (cls = "") => h("span", { class: `sk ${cls}`, "aria-hidden": "true" });
const line = (width) => block(`sk--line sk--w${width}`);
const card = (...children) => h("div", { class: "card sk__card", "aria-hidden": "true" }, ...children);
const rows = (count) => Array.from({ length: count }, () => h("div", { class: "sk__row" }, line(40), line(25)));

/** The wrapper that tells a screen reader the page is loading; `content` is the grey blocks. */
function frame(cls, ...content) {
  return h("div", { class: `sk__page ${cls}`, role: "status", "aria-busy": "true" }, h("span", { class: "sr-only" }, strings.common.loading), ...content);
}

/** A list of barangays: the queue and the decisions page. */
export const listSkeleton = (count = 8) => frame("", card(block("sk--title"), ...rows(count)));

/** The dashboard: the four numbers, the list and the small map. */
export const dashboardSkeleton = () =>
  frame(
    "",
    h("div", { class: "sk__stats", "aria-hidden": "true" }, block("sk--stat"), block("sk--stat"), block("sk--stat"), block("sk--stat")),
    h("div", { class: "dash", "aria-hidden": "true" }, card(block("sk--title"), ...rows(6)), card(block("sk--title"), block("sk--minimap"))),
  );

/** One barangay: its summary, then the cases and the notice. */
export const detailSkeleton = () =>
  frame(
    "",
    card(block("sk--title"), line(60), line(40)),
    h("div", { class: "sk__two", "aria-hidden": "true" }, card(block("sk--title"), block("sk--chart")), card(block("sk--title"), ...rows(3))),
  );

/** The cluster map: the map and the list of barangays beside it. */
export const mapSkeleton = () =>
  frame("mapview", card(block("sk--map")), h("div", { class: "mapview__side", "aria-hidden": "true" }, card(block("sk--title"), ...rows(5))));

/** The small map on the dashboard, inside its card. */
export const miniSkeleton = () => frame("", block("sk--minimap"));
