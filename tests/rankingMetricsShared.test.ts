import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ndcgAtK, precisionAtK } from "../src/algorithms/metrics";

const shared = JSON.parse(readFileSync(path.join(__dirname, "fixtures", "shared", "ranking_metrics.json"), "utf8"));

describe("ranking metrics shared with the evaluation in model/", () => {
  for (const c of shared.cases) {
    it(c.name, () => {
      expect(precisionAtK(c.order, c.gains, c.k)).toBeCloseTo(c.precision, 12);
      expect(ndcgAtK(c.order, c.gains, c.k)).toBeCloseTo(c.ndcg, 12);
    });
  }
});
