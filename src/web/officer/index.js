// Dashboard: the weather of the last seven stored days, how many clusters and recommendations there
// are, the Tier 1 list (new this week apart from still recommended) and the cluster list. The order,
// the levels and the cluster marks all come from the server; this page only counts and draws them.
// A quiet week says so and highlights nothing.

import { ApiError, get } from "../shared/api.js";
import { clear, h, reveal, showState } from "../shared/dom.js";
import { icon } from "../shared/icons.js";
import { startLoadingScreen } from "../shared/loadingScreen.js";
import { mountShell } from "../shared/shell.js";
import { dashboardSkeleton } from "../shared/skeleton.js";
import { strings } from "../shared/strings.js";
import { miniMapCard } from "./minimap.js";
import { basisFilter, caseNote, clusterBadge, day, fullDay, forecastBadge, inFilter, levelBadge, nameLink, problemNote, statusNote, weekLine } from "./parts.js";

const t = strings.officer.overview;
const QUEUE_HREF = "/officer/queue.html";

// The date and time are the server's, not this computer's: each load tells how far the two clocks are apart,
// and the pill counts on from there every second.
const clockText = h("span", {}, "–");
const clock = h("time", { class: "clock" }, h("i", { class: "clock__dot", "aria-hidden": "true" }), clockText);
const clockFormat = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Manila", weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
let clockOffsetMs = null;

function tick() {
  if (clockOffsetMs === null) return;
  const now = new Date(Date.now() + clockOffsetMs);
  clockText.textContent = clockFormat.format(now);
  clock.dateTime = now.toISOString();
}

const head = h("header", { class: "page-head" }, h("div", { class: "page-head__left" }, h("h1", { class: "page-title" }, t.title)), clock);
const body = h("div", { class: "stack" });
const miniMap = miniMapCard();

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
const credit = (w) => (w ? h("p", { class: "credit" }, t.weatherCredit) : null);

/** A headline number as a card, as in v1: the label and a round arrow on top, the number below. The first is the green one. */
function stat(label, value, hero = false) {
  return h(
    "a",
    { class: `stat${hero ? " stat--hero" : ""}`, href: QUEUE_HREF },
    h("div", { class: "stat__head" }, h("span", { class: "stat__label" }, label), h("span", { class: "round", "aria-hidden": "true" }, icon("up"))),
    h("div", { class: "stat__value" }, value ?? h("span", { "aria-label": t.stats.waiting }, "–")),
  );
}

function stats(data) {
  const current = data.scores?.current ? data.scores : null;
  const count = (fresh) => (current ? current.tier1.filter((r) => r.newThisWeek === fresh).length : null);
  return h(
    "section",
    { class: "stats", "aria-label": t.stats.label },
    stat(t.stats.recommended, current ? current.tier1.length : null, true),
    stat(t.stats.confirmed, data.clusters.filter((r) => r.cluster).length),
    stat(t.stats.possible, data.clusters.filter((r) => !r.cluster).length),
    stat(t.stats.fresh, count(true)),
  );
}

function group(title, rows) {
  if (!rows.length) return null;
  return h(
    "div",
    { class: "group" },
    title ? h("h3", { class: "group__title" }, title(rows.length)) : null,
    h(
      "ul",
      { class: "list list--wrap" },
      ...rows.map((row) =>
        h(
          "li",
          { class: "list__item" },
          h("div", { class: "list__text" }, h("span", { class: "list__title" }, nameLink(row)), h("span", { class: "list__sub" }, caseNote(row)), row.reason ? h("span", { class: "list__sub" }, strings.officer.shared.reason(row.reason)) : null),
          h("span", { class: "marks" }, levelBadge(row), clusterBadge(row), forecastBadge(row)),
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
  const lists = h("div");
  const drawLists = (key) => {
    const rows = (s?.tier1 ?? []).filter((r) => inFilter(r, key));
    clear(lists).append(
      ...(rows.length
        ? [
            group(s.current ? t.recommended.fresh : t.recommended.freshThen, rows.filter((r) => r.newThisWeek)),
            group(null, rows.filter((r) => !r.newThisWeek)), // the rest are still recommended: the count is in the box above
          ].filter(Boolean)
        : [h("p", { class: "muted", role: "status" }, strings.officer.shared.filterNone)]),
    );
  };
  const filters = () => (s?.tier1.length ? basisFilter(["all", "confirmed", "possible", "forecast"], "all", drawLists) : null);
  if (s) drawLists("all");
  const title = !s || s.current ? t.recommended.title(data.week.label) : t.recommended.lastTitle(s.week.label);
  return h(
    "section",
    { class: "card", "aria-labelledby": "tier1-title" },
    h(
      "div",
      { class: "card__head" },
      h("div", {}, h("h2", { id: "tier1-title" }, title), h("p", { class: "card__sub" }, !s || s.current ? t.recommended.note : t.recommended.lastNote(s.casesTo.label))),
      h("div", { class: "card__actions" }, filters(), h("a", { class: "btn btn--sm", href: QUEUE_HREF }, t.viewQueue)),
    ),
    !s ? h("p", { class: "muted" }, t.recommended.never) : [quiet(s), lists],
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
  const problem = problemNote(data);
  // the week on the left, the last seven days of weather on the right of the same line
  const weekRow = h("div", { class: "weekrow" }, problem ? h("span") : weekLine(data), weatherStrip(data.weather));
  if (problem) return void clear(body).append(...[weekRow, problem, credit(data.weather)].filter(Boolean));
  clear(body).append(
    ...[
      weekRow,
      statusNote(data),
      stats(data),
      h("div", { class: "dash" }, h("div", { class: "side" }, recommended(data), notScored(data)), h("div", { class: "side" }, miniMap.card)),
      credit(data.weather),
    ].filter(Boolean),
  );
}

async function load() {
  try {
    const data = await get("/api/officer/overview");
    clockOffsetMs = Date.parse(data.asOf) - Date.now();
    tick();
    draw(data);
    reveal(body);
    miniMap.load();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    showState(body, "error", { message: err.message || t.loadError, onRetry: load });
  }
}

body.append(dashboardSkeleton());
document.getElementById("main").append(head, body);
startLoadingScreen();
mountShell({ active: "overview" });
load();
window.setInterval(tick, 1000);
// fresh numbers when the officer comes back to this tab, for example after an import in another
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) load();
});
