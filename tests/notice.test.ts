import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// The notice is browser code, so it is loaded by its path. Made-up facts for a real barangay name.
const load = (file: string) => import(pathToFileURL(path.join(__dirname, "..", "src", "web", file)).href);
const issued = new Date(2026, 11, 14, 0, 30); // just after midnight, local time
const facts = (over: object = {}) => ({ basis: "confirmed", byTotal: false, byCount: false, puroks: ["Purok 1", "Purok 2"], wholeBarangay: false, dataLabel: "SYNTHETIC", ...over });

describe("the Search and Destroy notice", () => {
  it("has approved wording in both languages, and the Filipino is marked until it is reviewed", async () => {
    const { strings } = await load("shared/strings.js");
    expect(strings.notice.approved).toEqual({ en: true, fil: true });
    expect(strings.notice.reviewed.fil).toBe(false);
  });

  it("marks the text itself as a draft while a language is not approved", async () => {
    const { composeNotice, chatText } = await load("officer/notice.js");
    const { strings } = await load("shared/strings.js");
    const real = () => chatText(composeNotice("en", facts({ dataLabel: "REAL" }), "Alcala", "Daraga"));
    expect(real().startsWith(strings.notice.en.title)).toBe(true);
    strings.notice.approved.en = false;
    expect(real().startsWith(strings.notice.en.draft)).toBe(true);
    strings.notice.approved.en = true;
  });

  it("gives the day it is issued and asks for this week, without the week of the data", async () => {
    const { composeNotice, chatText } = await load("officer/notice.js");
    const text = (language: string) => chatText(composeNotice(language, facts({ basis: "model" }), "Alcala", "Daraga", issued));
    expect(text("en")).toContain("Issued: Dec 14, 2026. Please do this week.\nWhy: Dengue risk here is expected to rise in the next two weeks. No cluster has been found yet.");
    expect(text("fil")).toContain("Inilabas: Dis 14, 2026. Pakigawa ngayong linggo.\nBakit: Inaasahang tataas ang panganib ng dengue rito sa susunod na dalawang linggo. Wala pang nakitang kumpol ng kaso.");
    expect(text("en")).not.toMatch(/-W\d/);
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
        expect(text.startsWith(`${words.synthetic}\n${words.title}\n`)).toBe(true);
        expect(text).toContain("Alcala");
        expect(text).toContain(words.why[name]);
        // the only digits are those of the issue date and the purok names
        const rest = text.split("\n").filter((line) => !line.startsWith(`${words.labels.issued}:`)).join("\n");
        expect(rest.replace(/Purok \d+/g, "")).not.toMatch(/\d/);
      }
      expect(chatText(composeNotice(language, facts({ dataLabel: "REAL" }), "Alcala", "Daraga"))).not.toContain("SYNTHETIC");
    }
    expect(chatText(composeNotice("en", facts(variants.possible), "Alcala", "Daraga"))).toContain("The whole barangay. Start with Purok 1.");
    expect(chatText(composeNotice("en", facts(), "Alcala", "Daraga"))).toContain("Where: Purok 1, Purok 2");
  });
});
