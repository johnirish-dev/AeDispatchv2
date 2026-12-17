// One barangay: the decision on this week's recommendation, the team visit for a cluster, the
// status, the notice, the case data, why the model ranks it where it does, and the record.
// Everything shown comes from the server; this page only draws it and sends the officer's choices.

import { ApiError, get, post } from "../shared/api.js";
import { shownLabel } from "../shared/display.js";
import { clear, h, showResult, showState } from "../shared/dom.js";
import { icon } from "../shared/icons.js";
import { mountShell } from "../shared/shell.js";
import { detailSkeleton } from "../shared/skeleton.js";
import { strings } from "../shared/strings.js";
import { chatText, composeNotice } from "./notice.js";
import { clusterBadge, clusterNote, isCluster, levelBadge, statusNote, weekText } from "./parts.js";
import { statusSelect } from "./status.js";

const t = strings.officer.detail;
const shared = strings.officer.shared;
const psgc = new URLSearchParams(window.location.search).get("psgc") ?? "";

const head = h("header", { class: "page-head page-head--scrolls" });
const banners = h("div", {});
const body = h("div", { class: "stack" });
let town = "";
let language = "en";

const when = (at) => new Date(at).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" });

const say = (kind, text) => showResult(clear(banners), kind, text);

async function send(path, sent) {
  try {
    await post(path, sent);
    say("success", t.saved);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    say("error", err.message);
  }
  load();
}

const card = (id, title, note, ...content) =>
  h("section", { class: "card", "aria-labelledby": id }, h("div", { class: "card__head" }, h("div", {}, h("h2", { id }, title), note ? h("p", { class: "card__sub" }, note) : null)), ...content);

// ---- decision, team visit, status -------------------------------------------------------

function decisionCard(data) {
  const { row } = data;
  if (!row) return data.week ? h("p", { class: "card muted" }, t.notListed(data.week.label)) : null;
  const choice = (decision, reason) => send("/api/officer/decisions", { week: data.week.label, psgcs: [psgc], decision, reason });
  const made = row.decision;
  if (made) {
    return card(
      "decision-title",
      t.decisionTitle,
      t.decisionNote,
      h("p", {}, h("span", { class: `badge ${made.decision === "confirmed" ? "badge--solid" : "badge--dashed"}` }, t[made.decision]), " ", h("span", { class: "muted" }, t.by(made.by, when(made.at)))),
      made.reason ? h("p", {}, made.reason) : null,
      made.decision === "rejected" ? h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: () => choice("confirmed") }, t.changeToConfirm)) : null,
    );
  }

  const reason = h("textarea", { class: "textarea", id: "reject-reason", rows: 3, maxlength: 200, "aria-describedby": "reject-hint" });
  const record = h("button", { class: "btn btn--primary", type: "button", disabled: true, onclick: () => choice("rejected", reason.value.trim()) }, t.recordRejection);
  reason.addEventListener("input", () => (record.disabled = !reason.value.trim()));
  const reject = h("button", { class: "btn", type: "button", onclick: () => ((choose.hidden = true), (panel.hidden = false), reason.focus()) }, t.reject);
  const choose = h("div", { class: "actions" }, h("button", { class: "btn btn--primary", type: "button", onclick: () => choice("confirmed") }, t.confirm), reject);
  const cancel = h("button", { class: "btn", type: "button", onclick: () => ((panel.hidden = true), (choose.hidden = false), reject.focus()) }, t.cancel);
  const panel = h(
    "div",
    { class: "field", hidden: true },
    h("label", { class: "field__label", for: "reject-reason" }, t.reason),
    reason,
    h("p", { class: "field__help", id: "reject-hint" }, t.reasonHint),
    h("div", { class: "actions" }, record, cancel),
  );
  return card("decision-title", t.decisionTitle, t.decisionNote, choose, panel);
}

function visitCard(data) {
  const { row } = data;
  if (!row || !isCluster(row)) return null;
  const held = row.visit;
  const option = (value, label) => {
    const input = h("input", { type: "radio", name: "visit" });
    input.checked = held?.visit === value;
    return { input, el: h("label", { class: "check" }, input, label) };
  };
  const yes = option(true, t.visitYes);
  const no = option(false, t.visitNo);
  const reason = h("input", { class: "input", id: "visit-reason", type: "text", maxlength: 200, "aria-describedby": "visit-hint" });
  reason.value = held?.reason ?? "";
  const save = h("button", { class: "btn", type: "button", disabled: true }, t.saveVisit);
  for (const o of [yes, no]) o.input.addEventListener("change", () => (save.disabled = false));
  reason.addEventListener("input", () => (save.disabled = !(yes.input.checked || no.input.checked)));
  save.addEventListener("click", () =>
    send(`/api/officer/barangays/${psgc}/team-visit`, { week: data.week.label, visit: yes.input.checked, reason: reason.value.trim() }),
  );
  return card(
    "visit-title",
    t.visitTitle,
    t.visitNote,
    held ? h("p", { class: "muted" }, `${t.visitSaved(held.visit)}. ${t.by(held.by, when(held.at))}`) : null,
    h("fieldset", { class: "choices" }, h("legend", { class: "sr-only" }, t.visitTitle), yes.el, no.el),
    h("div", { class: "field" }, h("label", { class: "field__label", for: "visit-reason" }, t.visitReason), reason, h("p", { class: "field__help", id: "visit-hint" }, t.reasonHint)),
    h("div", { class: "actions" }, save),
  );
}

function statusCard(data) {
  const state = data.row ?? data.state;
  if (state?.decision?.decision !== "confirmed") return null;
  return card("status-title", t.statusTitle, state.status ? t.statusSet(when(state.status.at)) : null, statusSelect({ ...state, name: data.barangay.name }, say, load));
}

// ---- the notice ---------------------------------------------------------------------------

function noticeCard(data) {
  if (!data.notice) return null;
  const holder = h("div", { class: "notice" });
  const select = h("select", { class: "select", id: "notice-language" }, ...Object.entries(t.languages).map(([value, label]) => h("option", { value }, label)));
  select.value = language;
  select.addEventListener("change", () => {
    language = select.value;
    draw();
  });

  function draw() {
    const compose = () => composeNotice(language, { ...data.notice, dataLabel: shownLabel(data.notice.dataLabel) }, data.barangay.name, town);
    const notice = compose();
    const text = chatText(notice);
    const approved = strings.notice.approved[language];
    const area = h("textarea", { class: "textarea notice__chat", id: "notice-chat", rows: text.split("\n").length + 4, readonly: true, lang: language });
    area.value = text;
    const copied = h("span", { class: "muted", role: "status" });
    const copy = h("button", { class: "btn btn--primary", type: "button", disabled: !approved }, t.copy);
    copy.addEventListener("click", async () => {
      refresh();
      try {
        await navigator.clipboard.writeText(area.value);
        copied.textContent = t.copied;
      } catch {
        area.select();
        copied.textContent = t.copyFailed;
      }
    });
    const print = h("button", { class: "btn", type: "button", disabled: !approved }, t.print);
    print.addEventListener("click", () => window.print());
    const values = notice.lines.map(([, value]) => h("dd", {}, value));
    // the issue date is the day it goes out, so a page left open overnight is brought up to date
    const refresh = () => {
      const fresh = compose();
      area.value = chatText(fresh);
      fresh.lines.forEach(([, value], i) => (values[i].textContent = value));
    };
    // also when printing is started from the browser's own menu
    window.onbeforeprint = refresh;
    clear(holder).append(
      ...[
        approved ? null : h("p", { class: "banner banner--warn" }, t.draft),
        language === "fil" && !strings.notice.reviewed.fil ? h("p", { class: "banner banner--warn" }, t.unreviewed) : null,
        h("div", { class: "field" }, h("label", { class: "field__label", for: "notice-chat" }, t.chatLabel), area),
        h("h3", { class: "group__title" }, t.printLabel),
        // what is printed: nothing else on the page is
        h(
          "article",
          { class: `notice__page${approved ? "" : " notice__page--draft"}`, lang: language },
          ...notice.warnings.map((text) => h("p", { class: "notice__flag" }, text)),
          h("p", { class: "notice__title" }, notice.title),
          h("dl", {}, ...notice.lines.map(([label], i) => h("div", {}, h("dt", {}, label), values[i]))),
          h("p", {}, notice.closing),
          h("p", {}, notice.from),
        ),
        h("div", { class: "actions" }, copy, print, copied),
      ].filter(Boolean),
    );
  }
  draw();
  const section = card("notice-title", t.noticeTitle, t.noticeNote, h("div", { class: "field notice__language" }, h("label", { class: "field__label", for: "notice-language" }, t.language), select), holder);
  section.classList.add("notice-card");
  return section;
}

// ---- the case data and the model -------------------------------------------------------

/** A small table: the first cell of each row is its heading; columns after it may be numbers. */
const table = (caption, columns, rows, kind = "") =>
  h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      { class: `table ${kind}` },
      h("caption", { class: "sr-only" }, caption),
      h("thead", {}, h("tr", {}, ...columns.map(([label, num]) => h("th", { scope: "col", class: num ? "num" : null }, label)))),
      h("tbody", {}, ...rows.map(([first, ...rest]) => h("tr", {}, h("th", { scope: "row" }, first), ...rest.map((value, i) => h("td", { class: columns[i + 1][1] ? "num" : null }, value))))),
    ),
  );

function evidenceCard(data) {
  const e = data.evidence;
  if (!e) return null;
  return card(
    "evidence-title",
    t.evidenceTitle,
    null,
    h("h3", { class: "group__title" }, t.weeks),
    table(t.weeks, [[t.week], [t.cases, true]], e.weeks.map((w) => [w.week, w.cases ?? t.noRow])),
    h("h3", { class: "group__title" }, t.puroks),
    e.puroks.length ? table(t.puroks, [[t.purok], [t.cases, true]], e.puroks.map((p) => [p.name, p.cases])) : h("p", { class: "muted" }, t.noPuroks),
  );
}

const number = (x, digits = 2) => Number(x.toFixed(digits)).toLocaleString("en-PH");

/** The model's inputs in words a person reads: the two season terms as one, the logs undone. */
function factorRows(factors) {
  const by = Object.fromEntries(factors.map((f) => [f.feature, f]));
  const season = { feature: "season", value: null, contribution: (by.season_sin?.contribution ?? 0) + (by.season_cos?.contribution ?? 0) };
  const shown = (f) => (f.feature.startsWith("log_") ? number(Math.exp(f.value), 0) : number(f.value));
  return [...factors.filter((f) => !f.feature.startsWith("season_")), season]
    .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution))
    .map((f) => [
      [t.factors[f.feature] ?? f.feature, f.value === null ? null : h("span", { class: "list__sub" }, `${t.value}: ${shown(f)}`)],
      (f.contribution < 0 ? t.lowers : t.raises)(Math.abs(f.contribution).toFixed(2)),
    ]);
}

function whyCard(data) {
  const e = data.explanation;
  if (!e) return card("why-title", t.whyTitle, null, h("p", { class: "muted" }, t.noScore));
  return card("why-title", t.whyTitle, t.whyNote(e.week, e.probability.toFixed(3)), table(t.whyTitle, [[t.factor], [t.effect]], factorRows(e.factors), "table--factors"));
}

function historyCard(data) {
  if (!data.history.length) return null;
  const words = (e) => (e.kind === "status" ? t.historyStatus(t.statuses[e.value]) : t.history[e.kind][e.value]);
  const what = (e) => (e.level ? t.atLevel(words(e), t.levels[e.level]) : words(e));
  return card(
    "history-title",
    t.historyTitle,
    null,
    h(
      "ul",
      { class: "list list--wrap" },
      ...data.history.map((e) =>
        h("li", { class: "list__item" }, h("div", { class: "list__text" }, h("span", { class: "list__title" }, what(e)), e.reason ? h("span", { class: "list__sub" }, e.reason) : null, h("span", { class: "list__sub" }, t.by(e.by, when(e.at))))),
      ),
    ),
  );
}

// ---- the page -------------------------------------------------------------------------------

function draw(data) {
  const { row } = data;
  document.title = `${data.barangay.name} · AeDispatch`;
  clear(head).append(
    h(
      "div",
      {},
      h("a", { class: "btn btn--sm btn--back", href: "/officer/decisions.html" }, icon("chevron"), t.back),
      h("h1", { class: "page-title" }, data.barangay.name),
      row ? h("p", { class: "marks" }, levelBadge(row), clusterBadge(row)) : null,
      data.week ? h("p", { class: "page-head__sub" }, [weekText(data.week), row && clusterNote(row)].filter(Boolean).join(" · ")) : null,
      row?.reason ? h("p", { class: "page-head__sub" }, shared.reason(row.reason)) : null,
    ),
  );
  clear(body).append(
    ...[
      statusNote({ ...data, scores: { current: data.scored } }),
      decisionCard(data),
      visitCard(data),
      statusCard(data),
      noticeCard(data),
      evidenceCard(data),
      whyCard(data),
      historyCard(data),
    ].filter(Boolean),
  );
}

async function load() {
  try {
    draw(await get(`/api/officer/barangays/${encodeURIComponent(psgc)}`));
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    showState(body, "error", { message: err.message || t.loadError, onRetry: load });
  }
}

body.append(detailSkeleton());
document.getElementById("main").append(head, banners, body);
town = (await mountShell({ active: "decisions" })).town.name;
load();
