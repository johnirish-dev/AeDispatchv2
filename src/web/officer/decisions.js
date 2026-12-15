// Decisions: what on this week's list still needs one (several can be confirmed at once), what has
// been decided, and the confirmed ones that have left the list and are not done yet. Rejecting,
// team visits and the notice are on each barangay's page.

import { ApiError, get, post } from "../shared/api.js";
import { announce, clear, h, showState } from "../shared/dom.js";
import { mountShell } from "../shared/shell.js";
import { strings } from "../shared/strings.js";
import { clusterBadge, clusterNote, levelBadge, nameLink, problemNote, statusNote, weekLine } from "./parts.js";
import { statusSelect } from "./status.js";

const t = strings.officer.decisions;
const d = strings.officer.detail;
const shared = strings.officer.shared;

const intro = h("div", {}, h("h1", { class: "page-title" }, t.title), h("p", { class: "page-head__sub" }, t.sub));
const head = h("header", { class: "page-head" }, intro);
const banners = h("div", {});
const body = h("div", { class: "stack" });
let dataWeeks = null;

function say(kind, text) {
  announce(text, { assertive: kind === "error" });
  clear(banners).append(h("p", { class: `banner banner--${kind}`, role: kind === "error" ? "alert" : "status" }, text));
}

const card = (id, title, ...content) => h("section", { class: "card", "aria-labelledby": id }, h("div", { class: "card__head" }, h("h2", { id }, title)), ...content);

const marks = (row) => h("span", { class: "marks" }, row.level === null ? null : levelBadge(row), clusterBadge(row) ?? h("span", { class: "badge" }, t.modelOnly));

/** The notes under a name: what the cluster rests on, and why there is no score. */
const notes = (row) => [
  clusterNote(row) ? h("span", { class: "list__sub" }, clusterNote(row)) : null,
  row.reason ? h("span", { class: "list__sub" }, shared.reason(row.reason)) : null,
];

function toDecide(data) {
  const rows = data.items.filter((r) => r.needsDecision);
  if (!rows.length) return card("decide-title", t.toDecide(0), h("p", { class: "muted" }, t.nothingToDecide));
  const chosen = new Set();
  const button = h("button", { class: "btn btn--primary", type: "button", disabled: true }, t.confirmSelected(0));
  const boxes = rows.map((row) =>
    h("input", { type: "checkbox", "aria-label": row.name, onchange: (e) => pick(row.psgc, e.target.checked) }),
  );
  const all = h("input", {
    type: "checkbox",
    onchange: (e) => rows.forEach((row, i) => ((boxes[i].checked = e.target.checked), pick(row.psgc, e.target.checked))),
  });
  function pick(psgc, on) {
    if (on) chosen.add(psgc);
    else chosen.delete(psgc);
    button.disabled = chosen.size === 0;
    button.textContent = t.confirmSelected(chosen.size);
    all.checked = chosen.size === rows.length;
  }
  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = t.confirming;
    try {
      await post("/api/officer/decisions", { week: data.week.label, psgcs: [...chosen], decision: "confirmed" });
      say("success", t.saved(chosen.size));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      say("error", err.message);
    }
    load();
  });
  return card(
    "decide-title",
    t.toDecide(rows.length),
    h("label", { class: "pick-all" }, all, t.selectAll),
    h(
      "ul",
      { class: "list list--wrap" },
      ...rows.map((row, i) => h("li", { class: "list__item list__item--pick" }, boxes[i], h("div", { class: "list__text" }, h("span", { class: "list__title" }, nameLink(row)), marks(row), ...notes(row)))),
    ),
    h("div", { class: "actions" }, button),
  );
}

function decided(data) {
  const rows = data.items.filter((r) => !r.needsDecision);
  if (!rows.length) return null;
  return card(
    "decided-title",
    t.decided(rows.length),
    h(
      "ul",
      { class: "list list--wrap" },
      ...rows.map((row) =>
        h(
          "li",
          { class: "list__item" },
          h(
            "div",
            { class: "list__text" },
            h("span", { class: "list__title" }, nameLink(row)),
            h("span", { class: "marks" }, h("span", { class: `badge ${row.decision.decision === "confirmed" ? "badge--solid" : "badge--dashed"}` }, d[row.decision.decision]), clusterBadge(row)),
            clusterNote(row) ? h("span", { class: "list__sub" }, clusterNote(row)) : null,
            row.decision.reason ? h("span", { class: "list__sub" }, row.decision.reason) : null,
            row.visit ? h("span", { class: "list__sub" }, d.visitSaved(row.visit.visit)) : null,
            h("span", { class: "list__sub" }, t.since(row.since)),
          ),
          row.decision.decision === "confirmed" ? statusSelect(row, say, load) : null,
        ),
      ),
    ),
  );
}

function followUp(data) {
  if (!data.followUp.length) return null;
  return card(
    "follow-title",
    t.followUp(data.followUp.length),
    h("p", { class: "card__sub" }, t.followUpNote),
    h(
      "ul",
      { class: "list list--wrap" },
      ...data.followUp.map((row) =>
        h("li", { class: "list__item" }, h("div", { class: "list__text" }, h("span", { class: "list__title" }, nameLink(row)), h("span", { class: "list__sub" }, t.since(row.since))), statusSelect(row, say, load)),
      ),
    ),
  );
}

function draw(data) {
  dataWeeks?.remove();
  dataWeeks = null;
  const problem = problemNote(data);
  if (problem) return void clear(body).append(problem);
  if (data.casesTo) intro.append((dataWeeks = weekLine(data)));
  clear(body).append(...[statusNote({ ...data, scores: { current: data.scored } }), toDecide(data), decided(data), followUp(data)].filter(Boolean));
}

async function load() {
  try {
    draw(await get("/api/officer/decisions"));
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    showState(body, "error", { message: err.message || t.loadError, onRetry: load });
  }
}

body.append(h("p", { class: "muted", role: "status" }, shared.loading));
document.getElementById("main").append(head, banners, body);
mountShell({ active: "decisions" });
load();
