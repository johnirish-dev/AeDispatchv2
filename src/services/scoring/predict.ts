// The probability, level and per-feature contributions from a model file (as model/export.py `predict`).

import type { ModelFile } from "../modelInstall";
import type { Features } from "./features";

export const LEVELS = ["low", "moderate", "elevated", "high"] as const;

/** coefficient * (value - mean) / scale, per feature: how far each one moves the score. */
export function contributions(model: ModelFile, features: Features): { feature: string; value: number; contribution: number }[] {
  return model.features.map((name, i) => {
    const value = features[name as keyof Features];
    return { feature: name, value, contribution: (model.coefficients[i] * (value - model.mean[i])) / model.scale[i] };
  });
}

export function probability(model: ModelFile, features: Features): number {
  const z = contributions(model, features).reduce((sum, c) => sum + c.contribution, model.intercept);
  return 1 / (1 + Math.exp(-z));
}

/** 0 (Low) to 3 (High): at or above a boundary has that level. Null without cut-offs (ranking only). */
export function levelOf(model: ModelFile, p: number): number | null {
  const cuts = model.cut_offs;
  if (!cuts) return null;
  return [cuts.moderate, cuts.elevated, cuts.high].filter((bound) => p >= bound).length;
}

/** The lowest level that puts a barangay on the Tier 1 list. */
export function tier1Level(model: ModelFile): number {
  return Math.max(1, LEVELS.indexOf((model.cut_offs?.tier1_from ?? "elevated") as (typeof LEVELS)[number]));
}
