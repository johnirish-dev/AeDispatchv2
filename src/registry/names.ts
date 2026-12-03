// Matching barangay names to their PSGC code. Same rule as model/names.py:
// accents removed, lower case, everything that is not a letter or a digit dropped.
// tests/fixtures/shared/names.csv keeps the two languages in step.
// A name that matches no barangay and no listed alias is an error, never a guess.
// Names are matched within one town (TownNames): two towns may use the same barangay name.

import { ALIASES_FILE, readTable } from "./files";

export function nameKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export interface Alias {
  alias: string;
  psgc: string;
  source: string;
}

export class UnmappedNamesError extends Error {
  constructor(public readonly names: string[]) {
    super(`${names.length} name(s) do not match any barangay or alias: ${names.map((n) => `"${n}"`).join(", ")}. Add them to the alias table if they are real.`);
    this.name = "UnmappedNamesError";
  }
}

export function loadAliases(file: string = ALIASES_FILE): Alias[] {
  return readTable(file, ["alias", "psgc", "source"]).map((r) => ({ alias: r.alias, psgc: r.psgc, source: r.source }));
}

export class NameMapper {
  private readonly byKey = new Map<string, string>();

  /** `official` maps PSGC -> official name. */
  constructor(official: ReadonlyMap<string, string>, aliases: readonly Alias[] = []) {
    const problems: string[] = [];
    for (const [psgc, name] of official) {
      const key = nameKey(name);
      const taken = this.byKey.get(key);
      if (key === "") problems.push(`official name "${name}" (${psgc}) has no letters or digits`);
      else if (taken !== undefined) problems.push(`official names of ${taken} and ${psgc} have the same key "${key}"`);
      else this.byKey.set(key, psgc);
    }
    for (const a of aliases) {
      const key = nameKey(a.alias);
      const taken = this.byKey.get(key);
      if (!official.has(a.psgc)) problems.push(`alias "${a.alias}" points to unknown PSGC ${a.psgc}`);
      else if (key === "") problems.push(`alias "${a.alias}" has no letters or digits`);
      else if (taken !== undefined && taken !== a.psgc) problems.push(`alias "${a.alias}" (${a.psgc}) collides with the name of ${taken}`);
      else this.byKey.set(key, a.psgc);
    }
    if (problems.length > 0) throw new Error(`The name table is inconsistent: ${problems.join("; ")}`);
  }

  lookup(name: string): string | undefined {
    const key = nameKey(name);
    return key === "" ? undefined : this.byKey.get(key);
  }

  map(name: string): string {
    const psgc = this.lookup(name);
    if (psgc === undefined) throw new UnmappedNamesError([name]);
    return psgc;
  }

  /** Maps every name, or throws once with all the names that do not match. */
  mapAll(names: readonly string[]): string[] {
    const found = names.map((n) => this.lookup(n));
    const missing = [...new Set(names.filter((_, i) => found[i] === undefined))].sort();
    if (missing.length > 0) throw new UnmappedNamesError(missing);
    return found as string[];
  }
}

/** One name table per town. A name is never matched across towns. */
export class TownNames {
  private readonly mappers = new Map<string, NameMapper>();

  constructor(barangays: readonly { psgc: string; name: string; townPsgc: string }[], aliases: readonly Alias[] = []) {
    const known = new Set(barangays.map((b) => b.psgc));
    const unknown = aliases.filter((a) => !known.has(a.psgc));
    if (unknown.length > 0) throw new Error(`The name table is inconsistent: ${unknown.map((a) => `alias "${a.alias}" points to unknown PSGC ${a.psgc}`).join("; ")}`);
    for (const town of [...new Set(barangays.map((b) => b.townPsgc))].sort()) {
      const official = new Map(barangays.filter((b) => b.townPsgc === town).map((b) => [b.psgc, b.name]));
      this.mappers.set(town, new NameMapper(official, aliases.filter((a) => official.has(a.psgc))));
    }
  }

  /** The barangay code for `name` in that town. The town may be left out only when there is just one. */
  lookup(name: string, townPsgc?: string): string | undefined {
    if (townPsgc === undefined) {
      if (this.mappers.size !== 1) throw new Error(`Cannot match "${name}" without its town: ${this.mappers.size} towns are registered.`);
      townPsgc = [...this.mappers.keys()][0];
    }
    const mapper = this.mappers.get(townPsgc);
    if (!mapper) throw new Error(`No barangays are registered for town ${townPsgc}.`);
    return mapper.lookup(name);
  }

  map(name: string, townPsgc?: string): string {
    const psgc = this.lookup(name, townPsgc);
    if (psgc === undefined) throw new UnmappedNamesError([name]);
    return psgc;
  }
}
