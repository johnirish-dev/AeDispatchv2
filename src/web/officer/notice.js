// The Search and Destroy notice as words, from the facts the server gives and the wording kept
// with the other text. The same words are copied for the group chat and printed: where to search and
// why, with no case counts and nothing about any person.

import { strings } from "../shared/strings.js";

const day = (date, locale) => new Intl.DateTimeFormat(locale, { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(`${date}T00:00:00Z`));

/** Why the barangay is on the notice, with the label of a cluster that rests on less than a purok count. */
function why(facts, words) {
  if (facts.basis === "model") return words.why.model;
  if (facts.basis === "possible") return words.why.possible;
  return facts.byTotal ? words.why.byTotal : facts.byCount ? words.why.byCount : words.why.confirmed;
}

function where(facts, words) {
  const puroks = facts.puroks.join(", ");
  if (!facts.wholeBarangay) return puroks;
  return puroks ? words.wholeThen(puroks) : words.whole;
}

/**
 * The notice in one language. `notice` is what the server gives, `barangay` and `town` are names.
 * The warnings go first, so text selected by hand or pasted elsewhere cannot pass for a real notice:
 * one while the wording is not approved, one for made-up data.
 */
export function composeNotice(language, notice, barangay, town) {
  const words = strings.notice[language];
  return {
    warnings: [strings.notice.approved[language] ? null : words.draft, notice.dataLabel === "SYNTHETIC" ? words.synthetic : null].filter(Boolean),
    title: words.title,
    lines: [
      [words.labels.barangay, barangay],
      [words.labels.week, words.week(notice.week.label, day(notice.week.start, words.locale), day(notice.week.end, words.locale))],
      [words.labels.why, why(notice, words)],
      [words.labels.where, where(notice, words)],
      [words.labels.what, words.what],
    ],
    closing: words.closing,
    from: words.from(town),
  };
}

/** Short plain text for pasting into a group chat. */
export function chatText({ warnings, title, lines, closing, from }) {
  return [...warnings, title, ...lines.map(([label, text]) => `${label}: ${text}`), closing, from].filter(Boolean).join("\n");
}
