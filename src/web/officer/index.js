// Dashboard: the weather of the last seven stored days, how many clusters and recommendations there
// are, the Tier 1 list (new this week apart from still recommended) and the cluster list. The order,
// the levels and the cluster marks all come from the server; this page only counts and draws them.
// A quiet week says so and highlights nothing.

import { ApiError, get } from "../shared/api.js";
import { clear, h, showState } from "../shared/dom.js";
import { icon } from "../shared/icons.js";
import { mountShell } from "../shared/shell.js";
import { strings } from "../shared/strings.js";
import { clusterBadge, clusterCard, day, fullDay, levelBadge, nameLink, problemNote, statusNote, weekLine, weekText } from "./parts.js";

const t = strings.officer.overview;
const QUEUE_HREF = "/officer/queue.html";

const head = h("header", { class: "page-head" }, h("div", { class: "page-head__left" }, h("h1", { class: "page-title" }, t.title)));
const body = h("div", { class: "stack" });

/** Measurement symbols and "7 days to …": readings that were taken, not a forecast. */
function weatherStrip(w) {
  if (!w) return h("p", { class: "muted" }, t.weatherNone);
  return h(
      "div",
      { class: "temp", role: "group", "aria-label": t.weatherTitle(fullDay(w.from), fullDay(w.to)) },
      h("span", { class: "temp__tag" }, icon("history"), t.weatherPeriod(day(w.to))),
      h("span", { class: "temp__item" }, icon("thermometer"), h("strong", { class: "temp__main" }, t.weatherTemp(Math.round(w.meanTempC))), h("span", { class: "temp__sub" }, t.weatherTempNote)),
      h("span", { class: "temp__item" }, icon("droplet"), h("strong", { class: "temp__main" }, t.weatherRain(Math.round(w.rainMm))), h("span", { class: "temp__sub" }, t.weatherRainNote)),
  );
}

/** Under the title rather than in it, so the sticky header stays one row high. */
const credit = (w) => (w ? h("p", { class: "credit" }, t.weatherUpdated(fullDay(w.to)), " ", t.weatherCredit) : null);

function stat(label, value, note) {
  return h(
    "a",
    { class: "stat", href: QUEUE_HREF },
    h("div", { class: "stat__head" }, h("span", { class: "stat__label" }, label)),
    h("div", { class: "stat__value" }, value ?? h("span", { "aria-label": t.stats.waiting }, "–")),
    h("div", { class: "stat__note" }, note),
  );
}

function stats(data) {
  const current = data.scores?.current ? data.scores : null;
  const count = (fresh) => (current ? current.tier1.filter((r) => r.newThisWeek === fresh).length : null);
  const note = (text) => (current ? text : t.stats.waiting);
  return h(
    "section",
    { class: "stats", "aria-label": t.stats.label },
    stat(t.stats.confirmed, data.clusters.filter((r) => r.cluster).length, t.stats.fromCases),
    stat(t.stats.possible, data.clusters.filter((r) => !r.cluster).length, t.stats.fromCases),
    stat(t.stats.fresh, count(true), note(t.stats.freshNote)),
    stat(t.stats.still, count(false), note(t.stats.stillNote)),
  );
}

function group(title, rows) {
  if (!rows.length) return null;
  return h(
    "div",
    { class: "group" },
    h("h3", { class: "group__title" }, title(rows.length)),
    h(
      "ul",
      { class: "list list--wrap" },
      ...rows.map((row) =>
        h(
          "li",
          { class: "list__item" },
          h("div", { class: "list__text" }, h("span", { class: "list__title" }, nameLink(row)), row.reason ? h("span", { class: "list__sub" }, strings.officer.shared.reason(row.reason)) : null),
          h("span", { class: "marks" }, levelBadge(row), clusterBadge(row)),
        ),
      ),
    ),
  );
}

/** What can truthfully be said above the list: all Low, or nothing recommended. */
function quiet(scores) {
  const levels = scores.ranked.map((r) => r.level);
  const missing = scores.notScored.length;
  const then = scores.week.label;
  if (!levels.length) return h("p", { class: "quiet" }, t.nothingScored(then));
  if (levels.length && levels.every((l) => l === 0)) return h("p", { class: "quiet" }, scores.current ? t.quiet(missing) : t.quietThen(then, missing));
  if (scores.tier1.length) return null;
  const moderate = levels.filter((l) => l === 1).length;
  return h("p", { class: "quiet" }, scores.current ? t.none(moderate, missing) : t.noneThen(then, moderate, missing));
}

function recommended(data) {
  const s = data.scores;
  const title = !s || s.current ? t.recommended.title(data.week.label) : t.recommended.lastTitle(s.week.label);
  return h(
    "section",
    { class: "card", "aria-labelledby": "tier1-title" },
    h(
      "div",
      { class: "card__head" },
      h("div", {}, h("h2", { id: "tier1-title" }, title), h("p", { class: "card__sub" }, !s || s.current ? t.recommended.note : t.recommended.lastNote(weekText(s.casesTo)))),
      h("a", { class: "btn btn--sm", href: QUEUE_HREF }, t.viewQueue),
    ),
    !s
      ? h("p", { class: "muted" }, t.recommended.never)
      : [
          quiet(s),
          group(s.current ? t.recommended.fresh : t.recommended.freshThen, s.tier1.filter((r) => r.newThisWeek)),
          group(s.current ? t.recommended.still : t.recommended.stillThen, s.tier1.filter((r) => !r.newThisWeek)),
        ],
  );
}

/** Every barangay without a score, under its reason. */
function notScored(data) {
  if (!data.scores?.current || !data.scores.notScored.length) return null;
  const byReason = new Map();
  for (const row of data.scores.notScored) byReason.set(row.reason, [...(byReason.get(row.reason) ?? []), row.name]);
  return h(
    "section",
    { class: "card", "aria-labelledby": "unscored-title" },
    h("div", { class: "card__head" }, h("h2", { id: "unscored-title" }, t.notScoredTitle(data.scores.notScored.length))),
    h("dl", { class: "reasons" }, ...[...byReason].map(([reason, names]) => h("div", {}, h("dt", {}, strings.officer.shared.reason(reason)), h("dd", {}, names.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).join(", "))))),
  );
}

function draw(data) {
  head.querySelector(".temp, .page-head__left > .muted")?.remove();
  head.querySelector(".page-head__left").append(weatherStrip(data.weather));
  const problem = problemNote(data);
  if (problem) return void clear(body).append(...[credit(data.weather), problem].filter(Boolean));
  clear(body).append(
    ...[
      h("div", {}, weekLine(data), credit(data.weather)),
      statusNote(data),
      stats(data),
      h("div", { class: "dash" }, h("div", { class: "side" }, recommended(data), notScored(data)), h("div", { class: "side" }, clusterCard(data))),
    ].filter(Boolean),
  );
}

async function load() {
  try {
    draw(await get("/api/officer/overview"));
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    showState(body, "error", { message: err.message || t.loadError, onRetry: load });
  }
}

body.append(h("p", { class: "muted", role: "status" }, strings.officer.shared.loading));
document.getElementById("main").append(head, body);
mountShell({ active: "overview" });
load();
// fresh numbers when the officer comes back to this tab, for example after an import in another
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) load();
});
