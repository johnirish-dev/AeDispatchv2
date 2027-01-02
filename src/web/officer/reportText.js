// The weekly report as words, from the rows the server gives. The same words are copied for the group
// chat and printed. Counts arrive already hidden where they are small, the barangay's and each purok's.

import { strings } from "../shared/strings.js";

const GROUPS = ["confirmed", "possible", "model"];

const day = (date, locale) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(date));

/** `report` is what the server gives (with the data label as the pages should treat it); `town` is its name. */
export function composeReport(language, report, town) {
  const words = strings.report[language];
  const count = (n) => (n === null ? words.fewer(report.minShown) : words.cases(n));
  const line = (row) => ({
    head: [`${row.name}: ${count(row.cases)}`, row.level === null ? words.notScored : words.risk(strings.officer.shared.levels[row.level])].join("; "),
    puroks: row.puroks.map((p) => `${p.name}: ${count(p.cases)}`),
  });
  return {
    warnings: [strings.report.approved[language] ? null : words.draft, report.dataLabel === "SYNTHETIC" ? words.synthetic : null].filter(Boolean),
    title: words.title(town),
    intro: words.week(report.week.label, day(report.week.start, words.locale), day(report.week.end, words.locale), report.casesTo.label),
    groups: GROUPS.map((basis) => ({ heading: words.groups[basis], lines: report.rows.filter((r) => r.basis === basis).map(line) })).filter((g) => g.lines.length),
    closing: words.closing,
    from: words.from(town),
  };
}

/** Plain text for pasting into a group chat. */
export function reportChatText({ warnings, title, intro, groups, closing, from }) {
  const entry = (l) => [`- ${l.head}`, ...l.puroks.map((p) => `    ${p}`)];
  return [...warnings, title, intro, ...groups.flatMap((g) => ["", g.heading, ...g.lines.flatMap(entry)]), "", closing, from].join("\n");
}
