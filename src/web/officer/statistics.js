// Case statistics: this year's cases by week against last year and the alert and epidemic lines, and
// each barangay's yearly totals against its own lines. Everything is worked out on the server; this
// page only draws it.

import { ApiError, get } from "../shared/api.js";
import { shownLabel } from "../shared/display.js";
import { clear, h, reveal, s, showState } from "../shared/dom.js";
import { startLoadingScreen } from "../shared/loadingScreen.js";
import { mountShell } from "../shared/shell.js";
import { listSkeleton } from "../shared/skeleton.js";
import { strings } from "../shared/strings.js";
import { fullDay, nameLink } from "./parts.js";

const t = strings.officer.statistics;
const BADGE = { above_epidemic: "badge--high", above_alert: "badge--elev", below_alert: "badge--low" };

const intro = h("div", {}, h("h1", { class: "page-title" }, t.title), h("p", { class: "page-head__sub" }, t.sub));
const head = h("header", { class: "page-head" }, intro);
const body = h("div", { class: "stack" });

const number = (x) => (x === null ? t.none : Number(x.toFixed(1)).toLocaleString("en-PH"));
const card = (id, title, note, ...content) =>
  h("section", { class: "card", "aria-labelledby": id }, h("div", { class: "card__head" }, h("div", {}, h("h2", { id }, title), note ? h("p", { class: "card__sub" }, note) : null)), ...content);

// ---- the weekly chart -----------------------------------------------------------------------

const W = 860; // narrower than the card, so 12px text is never drawn smaller
const H = 340;
const PAD = { left: 48, right: 12, top: 16, bottom: 44 };

/** A round step for about five grid lines. */
function stepFor(max) {
  const rough = max / 5 || 1;
  const size = 10 ** Math.floor(Math.log10(rough));
  return Math.max(1, [1, 2, 5, 10].find((m) => m * size >= rough) * size);
}

function chart(data) {
  const { weeks, year } = data;
  const step = stepFor(Math.max(...weeks.flatMap((w) => [w.cases, w.previous, w.epidemic].map((v) => v ?? 0)), 1));
  const top = step * Math.ceil(Math.max(...weeks.flatMap((w) => [w.cases, w.previous, w.epidemic].map((v) => v ?? 0)), 1) / step);
  const slot = (W - PAD.left - PAD.right) / weeks.length;
  const x = (i) => PAD.left + slot * (i + 0.5);
  const y = (v) => PAD.top + (H - PAD.top - PAD.bottom) * (1 - v / top);
  const base = y(0);

  // a line breaks where there is no value, never joining across a gap
  const line = (key, kind) => {
    let pen = "M";
    const d = weeks.map((w, i) => {
      if (w[key] === null) return void (pen = "M");
      const part = `${pen}${x(i).toFixed(1)} ${y(w[key]).toFixed(1)}`;
      pen = "L";
      return part;
    }).filter(Boolean).join("");
    return d ? s("path", { class: `weekly__line weekly__line--${kind}`, d }) : null;
  };

  const tip = s("g", { class: "weekly__tip", visibility: "hidden" });
  const show = (w, i) => {
    const rows = [
      t.weekTitle(w.week),
      `${year}: ${w.cases ?? t.none}`,
      `${year - 1}: ${w.previous ?? t.none}`,
      `${t.alertLine}: ${number(w.alert)}`,
      `${t.epidemicLine}: ${number(w.epidemic)}`,
    ];
    const width = 190;
    const left = Math.min(Math.max(x(i) - width / 2, PAD.left), W - PAD.right - width);
    tip.replaceChildren(
      s("line", { class: "weekly__cross", x1: x(i), x2: x(i), y1: PAD.top, y2: base }),
      s("rect", { class: "weekly__tipbox", x: left, y: PAD.top, width, height: rows.length * 18 + 12, rx: 8 }),
      ...rows.map((text, n) => s("text", { class: n ? "weekly__tiptext" : "weekly__tiptext weekly__tiphead", x: left + 10, y: PAD.top + 20 + n * 18 }, text)),
    );
    tip.setAttribute("visibility", "visible");
  };

  const svg = s(
    "svg",
    { class: "weekly", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": t.chartAlt(year) },
    ...Array.from({ length: top / step + 1 }, (_, n) => [
      s("line", { class: "weekly__grid", x1: PAD.left, x2: W - PAD.right, y1: y(n * step), y2: y(n * step) }),
      s("text", { class: "weekly__axis", x: PAD.left - 8, y: y(n * step) + 4, "text-anchor": "end" }, (n * step).toLocaleString("en-PH")),
    ]).flat(),
    ...weeks.map((w, i) => (w.cases ? s("rect", { class: "weekly__bar", x: x(i) - slot * 0.36, y: y(w.cases), width: slot * 0.72, height: base - y(w.cases), rx: 2 }) : null)),
    line("previous", "previous"),
    line("alert", "alert"),
    line("epidemic", "epidemic"),
    ...weeks.map((w, i) => (w.week % 2 ? s("text", { class: "weekly__axis", x: x(i), y: base + 18, "text-anchor": "middle" }, w.week) : null)),
    s("text", { class: "weekly__axis", x: (PAD.left + W - PAD.right) / 2, y: H - 6, "text-anchor": "middle" }, t.weekAxis),
    shownLabel(data.dataLabel) === "SYNTHETIC" ? s("text", { class: "weekly__axis", x: W - PAD.right, y: H - 6, "text-anchor": "end" }, "SYNTHETIC") : null,
    ...weeks.map((w, i) => {
      const hit = s("rect", { class: "weekly__hit", x: x(i) - slot / 2, y: PAD.top, width: slot, height: base - PAD.top });
      hit.addEventListener("pointerenter", () => show(w, i));
      return hit;
    }),
    tip,
  );
  svg.addEventListener("pointerleave", () => tip.setAttribute("visibility", "hidden"));
  return svg;
}

function legend(year) {
  const key = (kind, label) =>
    h("li", {}, s("svg", { class: "weekly__key", viewBox: "0 0 24 12", "aria-hidden": "true" }, kind === "bar" ? s("rect", { class: "weekly__bar", x: 6, y: 1, width: 12, height: 10, rx: 2 }) : s("path", { class: `weekly__line weekly__line--${kind}`, d: "M1 6H23" })), label);
  return h("ul", { class: "weekly__legend" }, key("bar", t.cases(year)), key("previous", t.cases(year - 1)), key("alert", t.alertLine), key("epidemic", t.epidemicLine));
}

/** The same numbers as the chart, for those who cannot see it. */
const weekTable = (data) =>
  h(
    "table",
    { class: "sr-only" },
    h("caption", {}, t.chartAlt(data.year)),
    h("thead", {}, h("tr", {}, ...[t.week, String(data.year), String(data.year - 1), t.alertLine, t.epidemicLine].map((c) => h("th", { scope: "col" }, c)))),
    h("tbody", {}, ...data.weeks.map((w) => h("tr", {}, h("th", { scope: "row" }, w.week), ...[w.cases ?? t.none, w.previous ?? t.none, number(w.alert), number(w.epidemic)].map((v) => h("td", {}, v))))),
  );

// ---- the barangay table ---------------------------------------------------------------------

function yearTable(data) {
  const columns = [t.barangay, ...data.years.map(String), t.mean, t.sd, t.alertLine, t.epidemicLine, t.status];
  const cells = (row) => [
    ...row.totals.map((v) => h("td", { class: "num" }, v.toLocaleString("en-PH"))),
    ...[row.mean, row.sd, row.alert, row.epidemic].map((v) => h("td", { class: "num" }, number(v))),
    h("td", {}, row.status ? h("span", { class: `badge ${BADGE[row.status]}` }, t.statuses[row.status]) : t.none),
  ];
  return h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      { class: "table table--stats" },
      h("caption", { class: "sr-only" }, t.tableTitle),
      h("thead", {}, h("tr", {}, ...columns.map((c, i) => h("th", { scope: "col", class: i && i < columns.length - 1 ? "num" : null }, c)))),
      h(
        "tbody",
        {},
        ...data.barangays.map((row) => h("tr", {}, h("th", { scope: "row" }, nameLink(row)), ...cells(row))),
        h("tr", { class: "is-total" }, h("th", { scope: "row" }, t.town), ...cells(data.town)),
      ),
    ),
  );
}

function draw(data) {
  if (!data.year) return void clear(body).append(h("p", { class: "card muted" }, strings.officer.shared.noCases));
  intro.append(h("p", { class: "page-head__sub" }, t.casesTo(data.casesTo.label, fullDay(data.casesTo.end))));
  const enough = data.earlier.length >= 2;
  const basis = enough ? t.basis(data.earlier[0], data.earlier[data.earlier.length - 1], data.earlier.length) : t.tooFew;
  clear(body).append(
    card("chart-title", t.chartTitle(data.year), basis, legend(data.year), chart(data), weekTable(data)),
    card("table-title", t.tableTitle, t.tableNote(data.year), yearTable(data)),
  );
}

async function load() {
  try {
    draw(await get("/api/officer/statistics"));
    reveal(body);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    showState(body, "error", { message: err.message || t.loadError, onRetry: load });
  }
}

body.append(listSkeleton());
document.getElementById("main").append(head, body);
startLoadingScreen();
await mountShell({ active: "statistics" });
load();
