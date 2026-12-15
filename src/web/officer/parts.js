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

/** "Confirmed cluster" or "Possible cluster"; nothing where there is neither. */
export const clusterBadge = (row) =>
  isCluster(row) ? h("span", { class: `badge ${row.cluster ? "badge--solid" : "badge--dashed"}` }, row.cluster ? t.confirmed : t.possible) : null;

/** What a cluster rests on, always shown with it, and the barangay's cases in the two latest weeks. */
export function clusterNote(row) {
  if (!isCluster(row)) return null;
  const why = !row.cluster ? t.possibleWhy : row.clusterByTotal ? t.byTotal : row.clusterByCount ? t.byCount : null;
  return [why, row.total === null ? null : t.total(row.total)].filter(Boolean).join(" · ");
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

export const weekLine = (data) => h("p", { class: "page-head__sub" }, t.weekLine(weekText(data.week), weekText(data.casesTo)));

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
