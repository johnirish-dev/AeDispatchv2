// The weekly report: this week's list in its three groups, each barangay with its puroks and their
// counts, and the text the officer copies or prints for the health workers.

import { ApiError, get, post } from "../shared/api.js";
import { shownLabel } from "../shared/display.js";
import { clear, h, reveal, showResult, showState } from "../shared/dom.js";
import { startLoadingScreen } from "../shared/loadingScreen.js";
import { mountShell } from "../shared/shell.js";
import { listSkeleton } from "../shared/skeleton.js";
import { strings } from "../shared/strings.js";
import { levelBadge, nameLink, problemNote, statusNote, weekLine } from "./parts.js";
import { composeReport, reportChatText } from "./reportText.js";

const t = strings.officer.report;
const d = strings.officer.detail;
const LANGUAGE = "en";

const intro = h("div", {}, h("h1", { class: "page-title" }, t.title), h("p", { class: "page-head__sub" }, t.sub));
const head = h("header", { class: "page-head" }, intro);
const banners = h("div", {});
const body = h("div", { class: "stack" });
let dataWeeks = null;
let town = "";

const say = (kind, text) => showResult(clear(banners), kind, text);

const card = (id, title, ...content) => h("section", { class: "card", "aria-labelledby": id }, h("div", { class: "card__head" }, h("h2", { id }, title)), ...content);

const item = (row, note) => h("li", { class: "list__item" }, h("div", { class: "list__text" }, h("span", { class: "list__title" }, nameLink(row)), note));

const purokLine = (p, min) => (p.cases === null ? t.purokFewer(p.name, min) : t.purokCount(p.name, p.cases));

function listCards(data) {
  if (!data.rows.length) return [card("report-none", t.listTitle, h("p", { class: "muted" }, t.nothing))];
  return ["confirmed", "possible", "model"].map((basis) => {
    const rows = data.rows.filter((r) => r.basis === basis);
    if (!rows.length) return null;
    return card(
      `report-${basis}`,
      t.groups[basis](rows.length),
      h(
        "ul",
        { class: "list list--wrap" },
        ...rows.map((row) =>
          item(row, [
            h("span", { class: "marks" }, row.level === null ? null : levelBadge(row)),
            h("span", { class: "list__sub" }, row.cases === null ? t.fewer(data.minShown) : t.cases(row.cases)),
            row.puroks.length ? h("span", { class: "list__sub" }, row.puroks.map((p) => purokLine(p, data.minShown)).join(" · ")) : null,
          ]),
        ),
      ),
    );
  });
}

/** Records that this week's list went out, so what is not ticked done is kept. */
async function sent(data) {
  try {
    await post("/api/officer/report/sent", { week: data.week.label });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    say("error", err.message);
  }
}

function sendCard(data) {
  if (!data.rows.length) return null;
  const holder = h("div", { class: "notice" });

  function draw() {
    const report = composeReport(LANGUAGE, { ...data, dataLabel: shownLabel(data.dataLabel) }, town);
    const approved = strings.report.approved[LANGUAGE];
    const text = reportChatText(report);
    const area = h("textarea", { class: "textarea notice__chat", id: "report-chat", rows: Math.min(text.split("\n").length + 2, 24), readonly: true, lang: LANGUAGE });
    area.value = text;
    const copied = h("span", { class: "muted", role: "status" });
    const copy = h("button", { class: "btn btn--primary", type: "button", disabled: !approved }, d.copy);
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(area.value);
        copied.textContent = d.copied;
        sent(data);
      } catch {
        area.select();
        copied.textContent = d.copyFailed;
      }
    });
    const print = h("button", { class: "btn", type: "button", disabled: !approved }, d.print);
    print.addEventListener("click", () => {
      window.print();
      sent(data);
    });
    clear(holder).append(
      ...[
        approved ? null : h("p", { class: "banner banner--warn" }, t.draft),
        h("div", { class: "field" }, h("label", { class: "field__label", for: "report-chat" }, d.chatLabel), area),
        h("h3", { class: "group__title" }, d.printLabel),
        // what is printed: nothing else on the page is
        h(
          "article",
          { class: `notice__page${approved ? "" : " notice__page--draft"}`, lang: LANGUAGE },
          ...report.warnings.map((w) => h("p", { class: "notice__flag" }, w)),
          h("p", { class: "notice__title" }, report.title),
          h("p", {}, report.intro),
          ...report.groups.map((g) => h("div", {}, h("p", { class: "report__heading" }, g.heading), h("ul", { class: "report__lines" }, ...g.lines.map((l) => h("li", {}, l.head, l.puroks.length ? h("ul", { class: "report__lines" }, ...l.puroks.map((p) => h("li", {}, p))) : null))))),
          h("p", {}, report.closing),
          h("p", {}, report.from),
        ),
        h("div", { class: "actions" }, copy, print, copied),
      ].filter(Boolean),
    );
  }
  draw();
  const section = card("report-send", t.sendTitle, h("p", { class: "card__sub" }, t.sendNote), holder);
  section.classList.add("notice-card");
  return section;
}

function draw(data) {
  dataWeeks?.remove();
  dataWeeks = null;
  const problem = problemNote(data);
  if (problem) return void clear(body).append(problem);
  if (data.casesTo) intro.append((dataWeeks = weekLine(data)));
  clear(body).append(...[statusNote({ ...data, scores: { current: data.scored } }), ...listCards(data), sendCard(data)].filter(Boolean));
}

async function load() {
  try {
    draw(await get("/api/officer/report"));
    reveal(body);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    showState(body, "error", { message: err.message || t.loadError, onRetry: load });
  }
}

body.append(listSkeleton());
document.getElementById("main").append(head, banners, body);
startLoadingScreen();
town = (await mountShell({ active: "report" })).town.name;
load();
