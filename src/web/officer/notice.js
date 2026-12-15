// The Search and Destroy notice as words, from the facts the server gives and the wording kept
// with the other text. The same words are copied for the group chat and printed: where to search and
// why, with no case counts and nothing about any person.

import { strings } from "../shared/strings.js";

// the day on this computer, not the UTC day, which is still yesterday in the early morning here
const day = (date, locale) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);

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
 * The notice in one language. `notice` is what the server gives, `barangay` and `town` are names,
 * `issued` is the day it is handed out: the week of the case data is not on a notice.
 * The warnings go first, so text selected by hand or pasted elsewhere cannot pass for a real notice:
 * one while the wording is not approved, one for made-up data.
 */
export function composeNotice(language, notice, barangay, town, issued = new Date()) {
  const words = strings.notice[language];
  return {
    warnings: [strings.notice.approved[language] ? null : words.draft, notice.dataLabel === "SYNTHETIC" ? words.synthetic : null].filter(Boolean),
    title: words.title,
    lines: [
      [words.labels.barangay, barangay],
      [words.labels.issued, words.issued(day(issued, words.locale))],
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
