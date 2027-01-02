import { describe, expect, it } from "vitest";
// @ts-expect-error plain page script
import { composeReport, reportChatText } from "../src/web/officer/reportText.js";

const report = {
  week: { label: "2026-W50", start: "2026-12-07", end: "2026-12-13" },
  casesTo: { label: "2026-W48" },
  minShown: 3,
  dataLabel: "SYNTHETIC",
  rows: [
    { name: "Anislag", basis: "model", level: 3, cases: null, puroks: [{ name: "Purok 1", cases: null }] },
    { name: "Malabog", basis: "confirmed", level: 3, cases: 6, puroks: [{ name: "Purok 1", cases: 4 }, { name: "Purok 2", cases: null }] },
  ],
};

describe("the weekly report's text", () => {
  it("puts clusters first, lists each purok with its own count, hides small counts and marks draft and made-up data", () => {
    const text = reportChatText(composeReport("en", report, "Daraga"));
    expect(text).toContain("- Malabog: 6 cases; risk High\n    Purok 1: 4 cases\n    Purok 2: fewer than 3 cases");
    expect(text).toContain("- Anislag: fewer than 3 cases; risk High\n    Purok 1: fewer than 3 cases");
    expect(text.indexOf("Anislag")).toBeGreaterThan(text.indexOf("Malabog"));
    expect(text).toMatch(/DRAFT, NOT APPROVED\nSYNTHETIC SAMPLE DATA/);
    expect(text).not.toContain("POSSIBLE CLUSTER");
    expect(text).not.toMatch(/Filipino|kaso/);
  });
});
