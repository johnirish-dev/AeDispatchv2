// Import Cases: the officer picks the weekly case file, the server checks every row, and only then
// can it be imported. A file with any problem is refused as a whole. Where an import would set
// stored counts to 0, the barangays are listed and a tick-box must be set first.

import { ApiError, get, postCsv } from "../shared/api.js";
import { announce, clear, h, showResult, showState } from "../shared/dom.js";
import { icon } from "../shared/icons.js";
import { mountShell } from "../shared/shell.js";
import { strings } from "../shared/strings.js";

const t = strings.officer.import;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PROBLEMS_SHOWN = 8;

/** The chosen file { name, text }, the label picked and the label the database already has. */
let file = null;
let held = null;

const fileInput = h("input", {
  type: "file", accept: ".csv,text/csv", class: "sr-only", tabindex: "-1", "aria-hidden": "true",
  onchange: () => {
    const picked = fileInput.files?.[0];
    fileInput.value = "";
    if (picked) load(picked);
  },
});
const chooseButton = h("button", { class: "btn btn--primary", type: "button", onclick: () => fileInput.click() }, t.choose);
const fileName = h("p", { class: "file__name", hidden: true });
const label = h(
  "select",
  { class: "select", id: "holds", onchange: () => file && check() },
  h("option", { value: "" }, t.holdsUnset),
  h("option", { value: "SYNTHETIC" }, t.holdsSynthetic),
  h("option", { value: "REAL" }, t.holdsReal),
);
const labelField = h("div", { class: "field import__label" }, h("label", { class: "field__label", for: "holds" }, t.holds), label, h("p", { class: "field__help" }, t.holdsHelp));
const heldNote = h("p", { class: "muted", hidden: true });
const result = h("div", { class: "import__result" });
const drop = h(
  "section",
  { class: "dropzone", "aria-labelledby": "drop-title" },
  h("span", { class: "file__icon", "aria-hidden": "true" }, icon("file")),
  h("h2", { id: "drop-title" }, t.dropTitle),
  h("p", { class: "muted" }, t.dropNote),
  fileName,
  chooseButton,
  fileInput,
);
for (const type of ["dragenter", "dragover"]) drop.addEventListener(type, (e) => (e.preventDefault(), drop.classList.add("is-over")));
drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("is-over");
  const dropped = e.dataTransfer?.files?.[0];
  if (dropped) load(dropped);
});

/** A message about the chosen file. The focus stays where it is, so it is announced. */
function banner(kind, text) {
  announce(text, { assertive: kind === "error" });
  return h("p", { class: `banner banner--${kind}` }, text);
}

async function load(picked) {
  clear(result);
  file = null;
  if (picked.size > MAX_BYTES) return void result.append(banner("error", t.tooLarge));
  let text;
  try {
    text = await picked.text();
  } catch {
    return void result.append(banner("error", t.readError));
  }
  file = { name: picked.name, text };
  fileName.textContent = picked.name;
  fileName.hidden = false;
  chooseButton.textContent = t.replace;
  await check();
}

const chosen = () => held ?? label.value; // a labelled database takes only its own kind

async function check() {
  const asked = file;
  clear(result).append(h("p", { class: "muted", role: "status" }, t.checking));
  try {
    const found = await postCsv(`/api/officer/cases/check?${new URLSearchParams({ label: chosen() })}`, asked.text);
    if (file === asked) showCheck(found);
  } catch (err) {
    if (file === asked) showError(err);
  }
}

/** `sent`: the Import button was pressed, and it goes away with the summary, so the message takes the focus. */
function showError(err, sent = false) {
  if (err instanceof ApiError && err.status === 401) return;
  const problems = err.body?.problems;
  const text = problems ? t.notAccepted : err.message;
  if (sent) showResult(clear(result), "error", text);
  else clear(result).append(banner("error", text));
  if (!problems) return;
  const more = problems.length - MAX_PROBLEMS_SHOWN;
  result.append(
    h("ul", { class: "file__warnings" }, ...problems.slice(0, MAX_PROBLEMS_SHOWN).map((p) => h("li", {}, p)), more > 0 ? h("li", {}, t.moreProblems(more)) : null),
  );
}

function table(caption, head, rows) {
  return h(
    "div",
    { class: "table-wrap import__table", tabindex: "0", role: "region", "aria-label": caption },
    h(
      "table",
      { class: "table" },
      h("caption", { class: "sr-only" }, caption),
      h("thead", {}, h("tr", {}, ...head.map(([text, num]) => h("th", { scope: "col", class: num ? "num" : null }, text)))),
      h("tbody", {}, ...rows.map(([first, ...rest]) => h("tr", {}, h("th", { scope: "row" }, first), ...rest.map(([text, num]) => h("td", { class: num ? "num" : null }, text))))),
    ),
  );
}

function showCheck(c, sent = false) {
  const s = t.summary;
  const facts = [
    [s.label, c.label], [s.weeks, t.weekRange(c.firstWeek, c.lastWeek)], [s.rows, c.rowsInFile], [s.cases, c.totalCases],
    [s.filledZeros, c.filledZeros], [s.replaced, c.replaced], ...(c.otherTownRows ? [[s.otherTownRows, c.otherTownRows]] : []),
  ];
  const importButton = h("button", { class: "btn btn--primary", type: "button", disabled: c.zeroed > 0, onclick: () => send(c, importButton) }, t.importButton);
  const zeroed = c.zeroed === 0 ? [] : [
    h("h3", {}, t.zeroedTitle(c.zeroed)),
    h("p", { class: "muted" }, t.zeroedNote),
    table(t.zeroedCaption, [[t.barangay], [t.week], [t.storedNow, true]], c.zeroedList.map((z) => [z.name, [z.week], [z.cases, true]])),
    h("label", { class: "check" }, h("input", { type: "checkbox", onchange: (e) => (importButton.disabled = !e.target.checked) }), t.zeroedConfirm),
  ];
  const puroks = [
    ...(c.purokCountIgnored ?? []).map((p) => t.purokIgnored(p.name, p.registered, p.used)),
    ...(c.purokLookalikes ?? []).map((p) => t.purokLookalike(p.name, p.names)),
  ];
  const title = h("h2", { tabindex: "-1" }, t.summaryTitle);
  clear(result).append(
    title,
    h("dl", { class: "import__facts" }, ...facts.map(([name, value]) => h("div", {}, h("dt", {}, name), h("dd", {}, String(value))))),
    ...(puroks.length ? [h("h3", {}, t.purokTitle), h("ul", { class: "file__warnings" }, ...puroks.map((text) => h("li", {}, text)))] : []),
    ...zeroed,
    h("div", { class: "import__actions" }, importButton),
  );
  if (sent) title.focus();
  else announce(t.summaryTitle);
}

async function send(c, button) {
  button.disabled = true;
  button.textContent = t.importing;
  const query = new URLSearchParams({ name: file.name, label: chosen(), ...(c.zeroed ? { confirmZero: c.zeroKey } : {}) });
  try {
    const done = await postCsv(`/api/officer/cases/import?${query}`, file.text);
    const note = done.scoring.status === "waiting_for_weather" ? t.waiting(done.scoring.week) : done.scoring.status === "not_scored" ? t.notScored : t.scored(done.scoring.week);
    showResult(clear(result), "success", `${t.imported(t.weekRange(done.firstWeek, done.lastWeek))} ${note}`);
    file = null;
    loadRecent();
  } catch (err) {
    // the stored counts changed since the check: look again, and ask again
    if (err instanceof ApiError && err.status === 409 && err.body?.check) showCheck({ label: c.label, ...err.body.check }, true);
    else showError(err, true);
  }
}

const recent = h("div", {});

async function loadRecent() {
  try {
    const data = await get("/api/officer/cases");
    held = data.label;
    labelField.hidden = Boolean(held);
    heldNote.hidden = !held;
    heldNote.textContent = held ? t.databaseHolds(held) : "";
    clear(recent).append(
      data.imports.length === 0
        ? h("p", { class: "muted" }, t.recentNone)
        : h(
            "ul",
            { class: "list" },
            ...data.imports.map((i) =>
              h(
                "li",
                { class: "list__item" },
                h(
                  "div",
                  { class: "list__text" },
                  h("span", { class: "list__title" }, t.weekRange(i.firstWeek, i.lastWeek)),
                  h("span", { class: "list__sub" }, i.fileName),
                  h("span", { class: "list__sub" }, t.recentMeta(i.totalCases, i.importedBy, new Date(i.importedAt).toLocaleString("en-PH", { dateStyle: "medium", timeStyle: "short" }))),
                ),
              ),
            ),
          ),
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    showState(recent, "error", { message: err.message, onRetry: loadRecent });
  }
}

document.getElementById("main").append(
  h("header", { class: "page-head" }, h("div", {}, h("h1", { class: "page-title" }, t.title), h("p", { class: "page-head__sub" }, t.sub))),
  h(
    "div",
    { class: "import" },
    h("div", { class: "import__main" }, drop, heldNote, labelField, result),
    h(
      "div",
      { class: "import__main" },
      h("section", { class: "card" }, h("h2", {}, t.recentTitle), recent),
      h("section", { class: "card" }, h("h2", {}, t.formatTitle), h("p", { class: "card__sub" }, t.formatNote), h("pre", { class: "import__example", tabindex: "0", "aria-label": t.formatTitle }, t.formatExample)),
    ),
  ),
);
mountShell({ active: "import" });
loadRecent();
