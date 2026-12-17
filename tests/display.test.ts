import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// browser code, loaded by its path
const load = (file: string) => import(pathToFileURL(path.join(__dirname, "..", "src", "web", file)).href);

describe("the SYNTHETIC label on screen", () => {
  it("is hidden by the display setting, and never changes a REAL label", async () => {
    const { SHOW_SYNTHETIC_LABEL, shownLabel } = await load("shared/display.js");
    expect(SHOW_SYNTHETIC_LABEL).toBe(false);
    expect(shownLabel("SYNTHETIC")).toBeNull();
    expect(shownLabel("REAL")).toBeNull(); // nothing is drawn for either label while the setting is off
    expect(shownLabel(null)).toBeNull();
  });
});
