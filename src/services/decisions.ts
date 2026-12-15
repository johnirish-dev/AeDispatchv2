// What the officer decides about the barangays on the current week's list, and what is kept of it.
// An item is one barangay over consecutive listed weeks, so a still recommended one keeps its
// decision, also when its situation eases. When it gets more serious (model only, then possible
// cluster, then confirmed cluster) it is a new item and is decided again. Nothing here feeds the
// score or the evaluation, and nothing is sent anywhere.

import type { Db } from "../db/connection";
import { AppError } from "../errors";
import { listBarangays } from "../registry/barangays";
import { purokKey } from "../registry/puroks";
import { databaseLabel } from "./dataLabel";
import type { ModelFile } from "./modelInstall";
import { CLUSTER_WEEKS } from "./scoring/cluster";
import type { Features } from "./scoring/features";
import { townOverview, Overview } from "./scoring/overview";
import { contributions } from "./scoring/predict";
import { loadStoredWeather } from "./weather/daily";
import { QueueRow, ScoreOptions, listedBefore, prepare } from "./scoring/score";

export type Basis = "model" | "possible" | "confirmed";
export type Decision = "confirmed" | "rejected";
export const STATUSES = ["not_started", "in_progress", "done"] as const;
export type Status = (typeof STATUSES)[number];

const HISTORY_WEEKS = 6;
const DONE_SHOWN = 8;

export interface Officer {
  id: number;
  townPsgc: string;
}

/** What a notice may say: where to search and why, with no case counts and nothing about people. */
export interface NoticeFacts {
  basis: Basis;
  byTotal: boolean;
  byCount: boolean;
  /** Purok names with cases in the two latest known weeks. */
  puroks: string[];
  /** Search the whole barangay: no purok is recorded, or some cases have none. */
  wholeBarangay: boolean;
}

interface Who {
  by: string;
  at: string;
}

export interface ItemState {
  itemId: number | null;
  /** The first week of the item; null before anything is recorded. */
  since: string | null;
  decision: (Who & { decision: Decision; reason: string }) | null;
  visit: (Who & { visit: boolean; reason: string }) | null;
  status: (Who & { status: Status }) | null;
}

export type ListedRow = QueueRow & ItemState & { basis: Basis; needsDecision: boolean };

interface Item {
  id: number;
  psgc: string;
  week: string;
  basis: Basis;
  snapshot: string;
}

const basisOf = (row: QueueRow): Basis => (row.cluster ? "confirmed" : row.possibleTotal !== null ? "possible" : "model");
const RANK: Record<Basis, number> = { model: 0, possible: 1, confirmed: 2 };
const NOTHING: ItemState = { itemId: null, since: null, decision: null, visit: null, status: null };

/** The barangays on the current week's list: its clusters in their order, then the others by the model. */
function currentRows(overview: Overview): Map<string, QueueRow> {
  const rows = new Map(overview.clusters.map((r) => [r.psgc, r]));
  for (const r of overview.scores?.current ? overview.scores.tier1 : []) if (!rows.has(r.psgc)) rows.set(r.psgc, r);
  return rows;
}

function latest<T>(db: Db, table: "action_decision" | "team_visit" | "action_status", columns: string, itemId: number): (T & Who) | null {
  const row = db.prepare(
    `SELECT ${columns}, u.display_name AS by, t.at FROM ${table} t JOIN staff_user u ON u.id = t.officer_id WHERE t.item_id = ? ORDER BY t.id DESC LIMIT 1`,
  ).get(itemId) as (T & Who) | undefined;
  return row ?? null;
}

function stateOf(db: Db, item: Item): ItemState {
  const visit = latest<{ visit: number; reason: string }>(db, "team_visit", "t.visit, t.reason", item.id);
  return {
    itemId: item.id,
    since: item.week,
    decision: latest<{ decision: Decision; reason: string }>(db, "action_decision", "t.decision, t.reason", item.id),
    visit: visit && { ...visit, visit: visit.visit === 1 },
    status: latest<{ status: Status }>(db, "action_status", "t.status", item.id),
  };
}

const lastItem = (db: Db, psgc: string) =>
  db.prepare("SELECT id, psgc, week, basis, snapshot FROM action_item WHERE psgc = ? ORDER BY id DESC LIMIT 1").get(psgc) as Item | undefined;

/** The week being decided, with the list and what is needed to look back over earlier weeks. */
function current(db: Db, townPsgc: string, options: ScoreOptions = {}) {
  const stored = options.stored ?? loadStoredWeather();
  const overview = townOverview(db, townPsgc, { ...options, stored });
  if (overview.problem) return { overview, rows: new Map<string, QueueRow>(), ready: undefined };
  const ready = prepare(db, townPsgc, { ...options, stored });
  const before = new Map<number, Set<string>>();
  /** Whether the barangay was on the list in every week from `week` up to the current one. */
  const listedSince = (psgc: string, week: string): boolean => {
    for (let at = ready.calendar.weeks.findIndex((w) => w.label === week) + 1; at <= ready.origin; at++) {
      // the same "listed the week before" as the dashboard's "new this week"
      const set = before.get(at) ?? before.set(at, listedBefore(db, ready.context, at)).get(at)!;
      if (!set.has(psgc)) return false;
    }
    return true;
  };
  return { overview, rows: currentRows(overview), ready: { ...ready, listedSince } };
}
type Current = ReturnType<typeof current>;

/** The item a listed barangay belongs to, if one still holds. */
function openItem(db: Db, now: Current, row: QueueRow): Item | undefined {
  const item = lastItem(db, row.psgc);
  return item && RANK[item.basis] >= RANK[basisOf(row)] && now.ready!.listedSince(row.psgc, item.week) ? item : undefined;
}

function listed(db: Db, now: Current, row: QueueRow): ListedRow {
  const item = openItem(db, now, row);
  const state = item ? stateOf(db, item) : NOTHING;
  return { ...row, ...state, basis: basisOf(row), needsDecision: !state.decision };
}

/** Where to search, from the case data of the two latest known weeks. */
function purokCases(db: Db, psgc: string, weeks: string[]) {
  const rows = db.prepare(`SELECT purok, cases FROM current_purok_week WHERE psgc = ? AND week IN (${weeks.map(() => "?").join()}) ORDER BY week`)
    .all(psgc, ...weeks) as { purok: string; cases: number }[];
  const puroks = new Map<string, { name: string; cases: number }>();
  for (const r of rows) {
    const known = puroks.get(purokKey(r.purok));
    // the spelling of the latest week is the one shown
    puroks.set(purokKey(r.purok), { name: r.purok, cases: (known?.cases ?? 0) + r.cases });
  }
  return [...puroks.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
}

function windowWeeks(now: Current, length: number): string[] {
  const { calendar, origin, context } = now.ready!;
  return Array.from({ length }, (_, i) => calendar.weeks[origin - context.delay - i]?.label).filter(Boolean);
}

function factsOf(db: Db, now: Current, row: QueueRow): NoticeFacts {
  const puroks = purokCases(db, row.psgc, windowWeeks(now, CLUSTER_WEEKS)).filter((p) => p.cases > 0).map((p) => p.name);
  const basis = basisOf(row);
  return { basis, byTotal: row.clusterByTotal, byCount: row.clusterByCount, puroks, wholeBarangay: !puroks.length || basis === "possible" || row.clusterByCount };
}

/** The notice facts kept with an item; the score kept beside them is not part of a notice. */
function confirmedFacts(item: Item): NoticeFacts {
  const { basis, byTotal, byCount, puroks, wholeBarangay } = JSON.parse(item.snapshot) as NoticeFacts;
  return { basis, byTotal, byCount, puroks, wholeBarangay };
}

export function decisionList(db: Db, townPsgc: string, options: ScoreOptions = {}) {
  const now = current(db, townPsgc, options);
  const rows = [...now.rows.values()].map((row) => listed(db, now, row));
  const open = new Set(rows.map((r) => r.itemId));
  const names = new Map(listBarangays(db).filter((b) => b.townPsgc === townPsgc).map((b) => [b.psgc, b.name]));
  const earlier = (db.prepare("SELECT id, psgc, week, basis, snapshot FROM action_item ORDER BY id DESC").all() as Item[])
    .filter((item) => names.has(item.psgc) && !open.has(item.id))
    .map((item) => ({ psgc: item.psgc, name: names.get(item.psgc)!, basis: item.basis, ...stateOf(db, item) }))
    .filter((item) => item.decision?.decision === "confirmed");
  return {
    problem: now.overview.problem,
    week: now.overview.week,
    needsWeather: now.overview.needsWeather,
    scored: now.overview.scores?.current ?? false,
    items: rows,
    // confirmed earlier and no longer on the list: what is not done stays until it is
    followUp: [...earlier.filter((i) => i.status?.status !== "done"), ...earlier.filter((i) => i.status?.status === "done").slice(0, DONE_SHOWN)],
  };
}

function ownBarangay(db: Db, townPsgc: string, psgc: string) {
  const barangay = listBarangays(db).find((b) => b.psgc === psgc && b.townPsgc === townPsgc);
  // another town's barangay is answered like one that does not exist
  if (!barangay) throw new AppError(404, "No such barangay.");
  return barangay;
}

/** Why the model ranks it where it does, from the stored inputs and the model that run used. */
function explanation(db: Db, townPsgc: string, psgc: string) {
  const row = db.prepare(
    `SELECT s.features, s.probability, s.level, r.decision_week AS week, v.document
     FROM score s JOIN score_run r ON r.id = s.run_id JOIN model_version v ON v.id = r.model_version_id
     WHERE r.town_psgc = ? AND s.psgc = ? ORDER BY r.decision_week DESC, r.id DESC LIMIT 1`,
  ).get(townPsgc, psgc) as { features: string; probability: number; level: number | null; week: string; document: string } | undefined;
  if (!row) return null;
  const features = JSON.parse(row.features) as Features;
  return { week: row.week, probability: row.probability, level: row.level, factors: contributions(JSON.parse(row.document) as ModelFile, features) };
}

export function barangayDetail(db: Db, townPsgc: string, psgc: string, options: ScoreOptions = {}) {
  const barangay = ownBarangay(db, townPsgc, psgc);
  const now = current(db, townPsgc, options);
  const found = now.rows.get(psgc);
  const row = found ? listed(db, now, found) : null;
  const item = row ? (row.itemId === null ? undefined : lastItem(db, psgc)) : lastItem(db, psgc);
  const state = item ? stateOf(db, item) : NOTHING;

  let evidence = null;
  if (now.ready) {
    const weekCases = db.prepare("SELECT cases FROM current_case_week WHERE psgc = ? AND week = ?");
    evidence = {
      weeks: windowWeeks(now, HISTORY_WEEKS).reverse().map((week) => ({ week, cases: (weekCases.get(psgc, week) as { cases: number } | undefined)?.cases ?? null })),
      puroks: purokCases(db, psgc, windowWeeks(now, CLUSTER_WEEKS)),
    };
  }

  // a notice exists only for a confirmed action: the current facts while it is listed, else what was confirmed
  const facts: NoticeFacts | null = state.decision?.decision !== "confirmed" ? null : found ? factsOf(db, now, found) : confirmedFacts(item!);
  const entries = db.prepare(
    `SELECT e.kind, e.value, e.reason, e.at, u.display_name AS by, i.week, i.id AS item, i.basis FROM (
       SELECT item_id, 'decision' AS kind, decision AS value, reason, officer_id, at FROM action_decision
       UNION ALL SELECT item_id, 'visit', CASE visit WHEN 1 THEN 'yes' ELSE 'no' END, reason, officer_id, at FROM team_visit
       UNION ALL SELECT item_id, 'status', status, '', officer_id, at FROM action_status
     ) e JOIN action_item i ON i.id = e.item_id JOIN staff_user u ON u.id = e.officer_id WHERE i.psgc = ? ORDER BY e.at DESC`,
  ).all(psgc) as { kind: "decision" | "visit" | "status"; value: string; reason: string; at: string; by: string; week: string; item: number; basis: Basis }[];
  // an item holds the level of its latest decision, so only that entry is given a level
  const levelled = new Set<number>();
  const history = entries.map(({ item: id, basis, ...entry }) => {
    const latestDecision = entry.kind === "decision" && !levelled.has(id);
    if (latestDecision) levelled.add(id);
    return { ...entry, level: latestDecision ? basis : null };
  });

  return {
    barangay: { psgc, name: barangay.name },
    problem: now.overview.problem,
    week: now.overview.week,
    needsWeather: now.overview.needsWeather,
    scored: now.overview.scores?.current ?? false,
    row,
    state: row ? null : item ? { ...state, basis: item.basis } : null,
    evidence,
    explanation: explanation(db, townPsgc, psgc),
    notice: facts && { ...facts, dataLabel: databaseLabel(db) ?? null },
    history,
  };
}

const snapshotOf = (db: Db, now: Current, row: QueueRow) => JSON.stringify({ ...factsOf(db, now, row), level: row.level, probability: row.probability });

function itemFor(db: Db, now: Current, row: QueueRow, at: string): number {
  const open = openItem(db, now, row);
  if (open) return open.id;
  const run = db.prepare("SELECT id FROM score_run WHERE town_psgc = ? AND decision_week = ? ORDER BY id DESC LIMIT 1")
    .get(now.ready!.context.town, now.ready!.week) as { id: number } | undefined;
  return Number(db.prepare("INSERT INTO action_item (psgc, week, basis, snapshot, run_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(row.psgc, now.ready!.week, basisOf(row), snapshotOf(db, now, row), run?.id ?? null, at).lastInsertRowid);
}

/** The listed row of an own-town barangay in the week the officer was looking at. */
function onList(db: Db, officer: Officer, now: Current, week: string, psgc: string): QueueRow {
  ownBarangay(db, officer.townPsgc, psgc);
  const row = now.rows.get(psgc);
  if (now.overview.week?.label !== week || !row) throw new AppError(409, "The list has changed since this page was opened. Reload it.");
  return row;
}

/** Confirms several at once, or rejects one with a reason. A confirmation stays; a rejection can be changed. */
export function decide(db: Db, officer: Officer, input: { week: string; psgcs: string[]; decision: Decision; reason: string }, options: ScoreOptions = {}): void {
  if (input.decision === "rejected" && !input.reason) throw new AppError(400, "A rejection needs a reason.");
  if (input.decision === "rejected" && input.psgcs.length !== 1) throw new AppError(400, "Reject one barangay at a time.");
  const at = (options.now ?? new Date()).toISOString();
  db.transaction(() => {
    const now = current(db, officer.townPsgc, options);
    for (const psgc of input.psgcs) {
      const row = onList(db, officer, now, input.week, psgc);
      const itemId = itemFor(db, now, row, at);
      const held = latest<{ decision: Decision }>(db, "action_decision", "t.decision", itemId)?.decision;
      if (held === "confirmed") {
        if (input.decision === "confirmed") continue;
        throw new AppError(409, "This recommendation is already confirmed.");
      }
      // An item opened at a higher level (by a team visit, or rejected then) holds the level it is
      // decided at now, so that rising to that level again is decided again.
      db.prepare("UPDATE action_item SET basis = ?, snapshot = ? WHERE id = ? AND basis <> ?")
        .run(basisOf(row), snapshotOf(db, now, row), itemId, basisOf(row));
      db.prepare("INSERT INTO action_decision (item_id, decision, reason, officer_id, at) VALUES (?, ?, ?, ?, ?)")
        .run(itemId, input.decision, input.decision === "rejected" ? input.reason : "", officer.id, at);
    }
  })();
}

export function recordVisit(db: Db, officer: Officer, input: { week: string; psgc: string; visit: boolean; reason: string }, options: ScoreOptions = {}): void {
  const at = (options.now ?? new Date()).toISOString();
  db.transaction(() => {
    const now = current(db, officer.townPsgc, options);
    const row = onList(db, officer, now, input.week, input.psgc);
    if (basisOf(row) === "model") throw new AppError(409, "A team visit is recorded for a cluster only.");
    db.prepare("INSERT INTO team_visit (item_id, visit, reason, officer_id, at) VALUES (?, ?, ?, ?, ?)")
      .run(itemFor(db, now, row, at), Number(input.visit), input.visit ? "" : input.reason, officer.id, at);
  })();
}

export function setStatus(db: Db, officer: Officer, itemId: number, status: Status, now = new Date()): void {
  const item = db.prepare("SELECT i.id FROM action_item i JOIN barangay b ON b.psgc = i.psgc WHERE i.id = ? AND b.town_psgc = ?").get(itemId, officer.townPsgc);
  if (!item) throw new AppError(404, "No such recommendation.");
  if (latest<{ decision: Decision }>(db, "action_decision", "t.decision", itemId)?.decision !== "confirmed") {
    throw new AppError(409, "Only a confirmed recommendation has a status.");
  }
  db.prepare("INSERT INTO action_status (item_id, status, officer_id, at) VALUES (?, ?, ?, ?)").run(itemId, status, officer.id, now.toISOString());
}
