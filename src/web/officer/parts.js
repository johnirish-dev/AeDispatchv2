// Pieces the dashboard and the priority queue share: dates and weeks in words, the risk level and
// cluster marks, and the notes that say what a screen is showing. Every mark is a word, never a
// colour alone, and nothing is computed here that the server did not send.

import { h } from "../shared/dom.js";
import { strings } from "../shared/strings.js";

const t = strings.officer.shared;
const BADGES = ["badge--low", "badge--mod", "badge--elev", "badge--high"];

const at = (date) => new Date(`${date}T00:00:00Z`);
const words = (options) => new Intl.DateTimeFormat("en-PH", { timeZone: "UTC", ...options });
export const day = (date) => words({ day: "numeric", month: "short" }).format(at(date));
export const fullDay = (date) => words({ day: "numeric", month: "short", year: "numeric" }).format(at(date));
/** "2026-W48 (23 Nov to 29 Nov)". */
export const weekText = (week) => t.week(week.label, day(week.start), day(week.end));

export const barangayHref = (psgc) => `/officer/barangay.html?psgc=${encodeURIComponent(psgc)}`;
export const nameLink = (row) => h("a", { class: "row-link", href: barangayHref(row.psgc) }, row.name);

export const levelBadge = (row) =>
  h("span", { class: `badge ${row.level === null ? "badge--dashed" : BADGES[row.level]}` }, row.level === null ? t.notScored : t.levels[row.level]);

export const isCluster = (row) => row.cluster || row.possibleTotal !== null;

/** What a row rests on: "confirmed" or "possible" cluster, else the model alone ("model"). */
export const basisOf = (row) => (row.cluster ? "confirmed" : row.possibleTotal !== null ? "possible" : "model");

/** "Forecast" on a recommended barangay that has no cluster: the model put it on the list, not its cases. */
export const forecastBadge = (row, listed = true) =>
  listed && basisOf(row) === "model" ? h("span", { class: "badge badge--dashed" }, t.forecast) : null;

/** Whether a row belongs under a filter key; `listed` says whether it is on the recommended list. */
export function inFilter(row, key, listed = true) {
  if (key === "all") return true;
  if (key === "notRecommended") return !listed;
  if (key === "forecast") return listed && basisOf(row) === "model";
  return basisOf(row) === key;
}

/**
 * A dropdown that narrows a list by what its rows rest on; `onPick` gets the key. Drawn here rather than
 * as a native select so the open list matches the rest of the page. Keyboard: Enter, Space or the arrows
 * open it, the arrows move, Enter chooses, Escape closes.
 */
export function basisFilter(keys, current, onPick, countOf) {
  const id = `basis-${Math.random().toString(36).slice(2, 8)}`;
  let chosen = keys.indexOf(current);
  let active = chosen;
  const button = h("button", { type: "button", class: "dropdown__button", id, "aria-haspopup": "listbox", "aria-expanded": "false", "aria-controls": `${id}-list`, "aria-label": t.filterLabel });
  const list = h("ul", { class: "dropdown__list", id: `${id}-list`, role: "listbox", tabindex: "-1", "aria-label": t.filterLabel, hidden: true });
  const options = keys.map((key, i) => h("li", { class: "dropdown__option", role: "option", id: `${id}-${i}`, onclick: () => choose(i) }, t.filters[key], countOf ? h("span", { class: "dropdown__n" }, ` ${countOf(key)}`) : null));
  list.append(...options);
  const root = h("div", { class: "dropdown" }, button, list);

  const paint = () => {
    button.textContent = t.filters[keys[chosen]];
    options.forEach((o, i) => {
      o.setAttribute("aria-selected", String(i === chosen));
      o.classList.toggle("is-active", i === active);
    });
    list.setAttribute("aria-activedescendant", `${id}-${active}`);
  };
  const isOpen = () => !list.hidden;
  const open = () => { active = chosen; list.hidden = false; button.setAttribute("aria-expanded", "true"); paint(); list.focus(); };
  const close = (back = true) => { list.hidden = true; button.setAttribute("aria-expanded", "false"); if (back) button.focus(); };
  const choose = (i) => { const changed = i !== chosen; chosen = i; close(); paint(); if (changed) onPick(keys[i]); };

  button.addEventListener("click", () => (isOpen() ? close() : open()));
  button.addEventListener("keydown", (e) => { if (["ArrowDown", "ArrowUp"].includes(e.key)) { e.preventDefault(); open(); } });
  list.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") active = Math.min(active + 1, keys.length - 1);
    else if (e.key === "ArrowUp") active = Math.max(active - 1, 0);
    else if (e.key === "Home") active = 0;
    else if (e.key === "End") active = keys.length - 1;
    else if (e.key === "Enter" || e.key === " ") return void (e.preventDefault(), choose(active));
    else if (e.key === "Escape") return void (e.preventDefault(), close());
    else if (e.key === "Tab") return void close(false);
    else return;
    e.preventDefault();
    paint();
  });
  document.addEventListener("click", (e) => { if (isOpen() && !root.contains(e.target)) close(false); });
  paint();
  return root;
}

/** "Confirmed cluster" or "Possible cluster"; nothing where there is neither. */
export const clusterBadge = (row) =>
  isCluster(row) ? h("span", { class: `badge ${row.cluster ? "badge--solid" : "badge--dashed"}` }, row.cluster ? t.confirmed : t.possible) : null;

/** What a cluster rests on, always shown with it, and the barangay's cases in the two latest weeks. */
export function clusterNote(row) {
  if (!isCluster(row)) return null;
  const why = !row.cluster ? t.possibleWhy : row.clusterByTotal ? t.byTotal : row.clusterByCount ? t.byCount : null;
  const unset = !row.cluster && row.purokCountSet === false ? t.countNotSet : null;
  return [why, unset, row.total === null ? null : t.total(row.total)].filter(Boolean).join(" · ");
}

/** Says when the current week cannot be scored, or has not been. */
export function statusNote(data) {
  const text = data.needsWeather
    ? t.waiting(data.week.label, data.needsWeather.label, fullDay(data.needsWeather.end))
    : data.week && !data.scores?.current
      ? t.notScoredYet(data.week.label)
      : null;
  return text ? h("p", { class: "banner banner--warn", role: "status" }, text) : null;
}

/** Why there is nothing at all to show, with where to go. */
export function problemNote(data) {
  if (data.problem === "no_model") return h("p", { class: "empty" }, t.noModel);
  if (data.problem === "no_cases") {
    return h("div", { class: "empty" }, h("p", {}, t.noCases), h("a", { class: "btn btn--primary", href: "/officer/import.html" }, strings.officer.import.title));
  }
  return null;
}

/** The barangay's cases in the two latest weeks and what the cluster rule made of them, so every row explains its own marks. */
export function caseNote(row) {
  const why = row.cluster ? (row.clusterByTotal ? t.byTotal : row.clusterByCount ? t.byCount : t.inPurok) : row.possibleTotal !== null ? t.possibleWhy : t.noCluster;
  const unset = row.possibleTotal !== null && !row.cluster && row.purokCountSet === false ? t.countNotSet : null;
  const text = [row.total === null ? null : t.casesTwoWeeks(row.total), why, unset].filter(Boolean).join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const weekLine = (data) => h("p", { class: "page-head__sub" }, t.weekLine(weekText(data.week), data.casesTo.label));

/** The clusters of the current week, confirmed first, in the order the server gives. */
export function clusterList(data) {
  if (!data.clusters.length) return h("p", { class: "muted" }, t.noClusters);
  return h(
    "ul",
    { class: "list list--wrap" },
    ...data.clusters.map((row) =>
      h(
        "li",
        { class: "list__item" },
        h(
          "div",
          { class: "list__text" },
          h("span", { class: "list__title" }, nameLink(row)),
          h("span", { class: "marks" }, clusterBadge(row), row.level === null ? null : levelBadge(row), row.newThisWeek ? h("span", { class: "badge" }, t.new) : null),
          h("span", { class: "list__sub" }, clusterNote(row)),
          row.reason ? h("span", { class: "list__sub" }, t.reason(row.reason)) : null,
        ),
      ),
    ),
  );
}

export const clusterCard = (data) =>
  h(
    "section",
    { class: "card", "aria-labelledby": "clusters-title" },
    h("div", { class: "card__head" }, h("div", {}, h("h2", { id: "clusters-title" }, t.clustersTitle(data.week.label)), h("p", { class: "card__sub" }, t.clustersNote))),
    clusterList(data),
  );
