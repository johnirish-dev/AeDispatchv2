// Priority queue: every scored barangay in the server's order (highest score first), with its risk
// level, its place on the Tier 1 list and any cluster, after those without a score and the reason.
// Exact counts: this is the health office's own page.

import { ApiError, get } from "../shared/api.js";
import { announce, clear, h, reveal, showState } from "../shared/dom.js";
import { icon } from "../shared/icons.js";
import { startLoadingScreen } from "../shared/loadingScreen.js";
import { mountShell } from "../shared/shell.js";
import { listSkeleton } from "../shared/skeleton.js";
import { strings } from "../shared/strings.js";
import { basisFilter, caseNote, day, clusterBadge, clusterCard, clusterNote, forecastBadge, inFilter, levelBadge, nameLink, problemNote, statusNote, weekText } from "./parts.js";

const t = strings.officer.queue;
const shared = strings.officer.shared;

const head = h("header", { class: "page-head" }, h("div", {}, h("h1", { class: "page-title" }, t.title)));
const body = h("div", { class: "stack" });
let query = "";
let basis = "all";

// lower case and without accents, so "banag" finds "Bañag"
const plain = (text) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

function table(caption, columns, rows, extra = "") {
  return h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      { class: `table table--cards ${extra}` },
      h("caption", { class: "sr-only" }, caption),
      h("thead", {}, h("tr", {}, ...columns.map((label) => h("th", { scope: "col" }, label)))),
      h("tbody", {}, ...rows),
    ),
  );
}

function row(b, rank, listed, current) {
  return h(
    "tr",
    {},
    h("th", { scope: "row", class: "c-name" }, h("span", { class: "rank" }, `${rank}.`), " ", nameLink(b)),
    h("td", { class: "c-risk" }, levelBadge(b)),
    h("td", { class: "c-score" }, h("span", { class: "card-only" }, t.score, " "), b.probability.toFixed(3)),
    h(
      "td",
      { class: "c-action" },
      h(
        "span",
        { class: "marks" },
        listed.has(b.psgc) && b.newThisWeek ? h("span", { class: "badge" }, current ? shared.new : shared.newThen) : null,
        clusterBadge(b),
        forecastBadge(b, listed.has(b.psgc)),
      ),
      h("span", { class: "status-note" }, caseNote(b)),
    ),
  );
}

function ranked(data) {
  const s = data.scores;
  if (!s.ranked.length) return h("p", { class: "empty" }, t.nothingScored(s.week.label));
  const listed = new Set(s.tier1.map((r) => r.psgc));
  const holder = h("div");
  const found = h("p", { class: "sr-only", role: "status" });
  const draw = () => {
    const rows = s.ranked.map((b, i) => [b, i + 1]).filter(([b]) => plain(b.name).includes(plain(query.trim())) && inFilter(b, basis, listed.has(b.psgc)));
    clear(holder).append(
      rows.length
        ? table(t.caption(s.week.label), [t.columns.barangay, t.columns.risk, t.columns.score, t.columns.status], rows.map(([b, rank]) => row(b, rank, listed, s.current)))
        : h("p", { class: "empty" }, t.noMatch),
    );
    found.textContent = query.trim() || basis !== "all" ? t.matches(rows.length) : "";
  };
  draw();
  return h(
    "section",
    // this week needs no heading (the page subtitle names the week); an earlier week keeps one, so it is not taken for this week's
    { class: "card", "aria-label": s.current ? t.rankedTitle(s.week.label) : t.lastTitle(s.week.label) },
    s.current ? null : h("div", { class: "card__head" }, h("div", {}, h("h2", {}, t.lastTitle(s.week.label)), h("p", { class: "card__sub" }, t.lastNote(weekText(s.casesTo))))),
    h(
      "div",
      { class: "toolbar queue__toolbar" },
      h(
        "div",
        { class: "search" },
        icon("search"),
        h("input", { class: "input search__input", type: "search", value: query, placeholder: t.search, "aria-label": t.searchLabel, autocomplete: "off", oninput: (e) => ((query = e.target.value), draw()) }),
      ),
      basisFilter(["all", "confirmed", "possible", "forecast", "notRecommended"], basis, (key) => ((basis = key), draw()), (key) => s.ranked.filter((b) => inFilter(b, key, listed.has(b.psgc))).length),
    ),
    found,
    holder,
  );
}

function notScored(data) {
  const rows = data.scores?.notScored ?? [];
  if (!rows.length) return null;
  return h(
    "section",
    { class: "card", "aria-labelledby": "unscored-title" },
    h("div", { class: "card__head" }, h("h2", { id: "unscored-title" }, t.notScoredTitle(rows.length, data.scores.week.label))),
    table(
      t.notScoredCaption,
      [t.columns.barangay, t.columns.reason],
      rows.map((b) =>
        h(
          "tr",
          {},
          h("th", { scope: "row", class: "c-name" }, nameLink(b), " ", clusterBadge(b)),
          h("td", { class: "c-action" }, shared.reason(b.reason), clusterNote(b) ? h("span", { class: "status-note" }, clusterNote(b)) : null),
        ),
      ),
    ),
  );
}

function draw(data) {
  head.querySelector(".page-head__sub")?.remove();
  const problem = problemNote(data);
  if (problem) return void clear(body).append(problem);
  // the week, and apart from it how old the cases are, since the two are not the same week
  head.firstElementChild.append(
    h(
      "p",
      { class: "page-head__sub queue__week" },
      h("strong", {}, t.weekName(data.week.label)),
      h("span", { class: "queue__dates" }, t.weekDates(day(data.week.start), day(data.week.end))),
      h("span", { class: "badge" }, t.casesUpTo(data.casesTo.label)),
    ),
  );
  // where the scores are for another week, this week's clusters are still shown, above them
  clear(body).append(
    ...[
      statusNote(data),
      data.scores?.current ? null : clusterCard(data),
      data.scores ? notScored(data) : null,
      data.scores ? ranked(data) : h("p", { class: "empty" }, t.never),
    ].filter(Boolean),
  );
  announce(t.title);
}

async function load() {
  try {
    draw(await get("/api/officer/overview"));
    reveal(body);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    showState(body, "error", { message: err.message || t.loadError, onRetry: load });
  }
}

body.append(listSkeleton());
document.getElementById("main").append(head, body);
startLoadingScreen();
mountShell({ active: "queue" });
load();
