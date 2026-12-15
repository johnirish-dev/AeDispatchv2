import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// The notice is browser code, so it is loaded by its path. Made-up facts for a real barangay name.
const load = (file: string) => import(pathToFileURL(path.join(__dirname, "..", "src", "web", file)).href);
const week = { label: "2026-W50", start: "2026-12-07", end: "2026-12-13" };
const facts = (over: object = {}) => ({ basis: "confirmed", byTotal: false, byCount: false, puroks: ["Purok 1", "Purok 2"], wholeBarangay: false, dataLabel: "SYNTHETIC", week, ...over });

describe("the Search and Destroy notice", () => {
  it("is locked until its wording is approved, and the Filipino is marked until it is reviewed", async () => {
    const { strings } = await load("shared/strings.js");
    expect(strings.notice.approved).toEqual({ en: false, fil: false });
    expect(strings.notice.reviewed.fil).toBe(false);
  });

  it("marks the text itself as a draft until that language is approved", async () => {
    const { composeNotice, chatText } = await load("officer/notice.js");
    const { strings } = await load("shared/strings.js");
    const real = () => chatText(composeNotice("en", facts({ dataLabel: "REAL" }), "Alcala", "Daraga"));
    expect(real().startsWith(strings.notice.en.draft)).toBe(true);
    strings.notice.approved.en = true;
    expect(real().startsWith(strings.notice.en.title)).toBe(true);
    strings.notice.approved.en = false;
  });

  it("says in both languages where to search and why, with the cluster's label and no counts", async () => {
    const { composeNotice, chatText } = await load("officer/notice.js");
    const { strings } = await load("shared/strings.js");
    const variants: Record<string, object> = {
      model: { basis: "model" },
      confirmed: {},
      byTotal: { byTotal: true, puroks: [], wholeBarangay: true },
      byCount: { byCount: true, puroks: [], wholeBarangay: true },
      possible: { basis: "possible", puroks: ["Purok 1"], wholeBarangay: true },
    };
    for (const language of ["en", "fil"]) {
      const words = strings.notice[language];
      for (const [name, over] of Object.entries(variants)) {
        const text: string = chatText(composeNotice(language, facts(over), "Alcala", "Daraga"));
        expect(text.startsWith(`${words.draft}\n${words.synthetic}\n`)).toBe(true);
        expect(text).toContain("Alcala");
        expect(text).toContain(words.why[name]);
        // the only digits are those of the week, its dates and the purok names
        const rest = text.split("\n").filter((line) => !line.startsWith(`${words.labels.week}:`)).join("\n");
        expect(rest.replace(/Purok \d+/g, "")).not.toMatch(/\d/);
      }
      expect(chatText(composeNotice(language, facts({ dataLabel: "REAL" }), "Alcala", "Daraga"))).not.toContain("SYNTHETIC");
    }
    expect(chatText(composeNotice("en", facts(variants.possible), "Alcala", "Daraga"))).toContain("The whole barangay. Start with Purok 1.");
    expect(chatText(composeNotice("en", facts(), "Alcala", "Daraga"))).toContain("Where: Purok 1, Purok 2");
  });
});
