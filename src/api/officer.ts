// The signed-in officer's routes. The town is always the officer's own, from the account, never
// from the request, so one town can neither read nor change another's data.

import express, { Router } from "express";
import type { Request } from "express";
import type { Db } from "../db/connection";
import { AppError } from "../errors";
import { listBarangays } from "../registry/barangays";
import { townOutlines } from "../registry/outlines";
import { loadTowns } from "../registry/towns";
import { checkCases, fileLabel, importCases, missingRowsOf } from "../services/caseImport";
import { databaseLabel } from "../services/dataLabel";
import { STATUSES, barangayDetail, decide, decisionList, recordVisit, setStatus } from "../services/decisions";
import { CaseFileError } from "../services/ingestion/caseFile";
import { purokPanel, townMap } from "../services/scoring/map";
import { townOverview } from "../services/scoring/overview";
import { scoreTown } from "../services/scoring/score";
import * as v from "../validate";

export const MAX_CASE_FILE = "10mb"; // for the two import routes only; everything else stays at 2 MB
const IMPORTS_SHOWN = 8;
const MAX_AT_ONCE = 100;
const MAX_REASON = 200;

const query = (req: Request, name: string) => (typeof req.query[name] === "string" ? (req.query[name] as string).trim() : "");

/** The barangay codes in the loader's messages, as names. */
function named(db: Db, problems: string[]): string[] {
  const names = new Map(listBarangays(db).map((b) => [b.psgc, b.name]));
  return problems.map((p) => p.replace(/\b\d{10}\b/g, (code) => names.get(code) ?? code));
}

/** The file as sent (text/csv) with its label, and a file that breaks the rules as a 400 with the problems. */
function withFile<T>(db: Db, req: Request, use: (text: string, label: ReturnType<typeof fileLabel>) => T): T {
  if (typeof req.body !== "string" || req.body.trim() === "") throw new AppError(400, "Send the case file as text/csv.");
  try {
    return use(req.body, fileLabel(req.body, query(req, "label") || undefined));
  } catch (err) {
    if (err instanceof CaseFileError) throw new AppError(400, "The file was not accepted.", { problems: named(db, err.problems) });
    throw err;
  }
}

export function officerRoutes(db: Db): Router {
  const router = Router();
  const csv = express.text({ type: "text/csv", limit: MAX_CASE_FILE });
  const officerOf = (req: Request) => ({ id: req.officer!.id, townPsgc: req.officer!.townPsgc });

  // the dashboard and the priority queue; reads only, and only the officer's own town
  router.get("/overview", (req, res) => {
    const psgc = req.officer!.townPsgc;
    // asOf is the server's clock, which the dashboard shows and counts on from
    res.json({ town: { psgc, name: loadTowns().find((t) => t.psgc === psgc)?.name }, asOf: new Date().toISOString(), ...townOverview(db, psgc) });
  });

  // the cluster map: stored scores only, and no case counts in either answer
  router.get("/map", (req, res) => {
    const psgc = req.officer!.townPsgc;
    res.json({ town: { psgc, name: loadTowns().find((t) => t.psgc === psgc)?.name }, dataLabel: databaseLabel(db) ?? null, ...townMap(db, psgc, query(req, "week")) });
  });

  // one barangay's puroks with exact counts: the officer's own data, so kept out of /map
  router.get("/map/barangays/:psgc", (req, res) => {
    res.json(purokPanel(db, req.officer!.townPsgc, req.params.psgc, query(req, "week")));
  });

  router.get("/map/outlines", (req, res) => {
    res.json(townOutlines(req.officer!.townPsgc));
  });

  router.get("/decisions", (req, res) => {
    res.json(decisionList(db, req.officer!.townPsgc));
  });

  router.post("/decisions", (req, res) => {
    const body = v.bodyObject(req.body);
    const psgcs = body.psgcs;
    if (!Array.isArray(psgcs) || !psgcs.length || psgcs.length > MAX_AT_ONCE) throw new AppError(400, "Choose the barangays.");
    decide(db, officerOf(req), {
      week: v.text(body.week, "week", 10),
      psgcs: [...new Set(psgcs.map((p) => v.text(p, "barangay", 10)))],
      decision: v.oneOf(body.decision, "decision", ["confirmed", "rejected"] as const),
      reason: v.optionalText(body.reason, "reason", MAX_REASON) ?? "",
    });
    res.json({ ok: true });
  });

  router.get("/barangays/:psgc", (req, res) => {
    res.json(barangayDetail(db, req.officer!.townPsgc, req.params.psgc));
  });

  router.post("/barangays/:psgc/team-visit", (req, res) => {
    const body = v.bodyObject(req.body);
    recordVisit(db, officerOf(req), {
      week: v.text(body.week, "week", 10), psgc: req.params.psgc,
      visit: v.bool(body.visit, "visit"), reason: v.optionalText(body.reason, "reason", MAX_REASON) ?? "",
    });
    res.json({ ok: true });
  });

  router.post("/actions/:id/status", (req, res) => {
    setStatus(db, officerOf(req), Number(req.params.id), v.oneOf(v.bodyObject(req.body).status, "status", STATUSES));
    res.json({ ok: true });
  });

  router.get("/cases", (req, res) => {
    const town = req.officer!.townPsgc;
    const imports = db.prepare(
      `SELECT i.file_name AS fileName, i.first_week AS firstWeek, i.last_week AS lastWeek, i.rows_in_file AS rows,
              i.total_cases AS totalCases, i.imported_at AS importedAt, u.display_name AS importedBy
       FROM case_import i JOIN staff_user u ON u.id = i.imported_by WHERE i.town_psgc = ? ORDER BY i.id DESC LIMIT ?`,
    ).all(town, IMPORTS_SHOWN);
    res.json({ label: databaseLabel(db) ?? null, missingRows: missingRowsOf(db, town), imports });
  });

  router.post("/cases/check", csv, (req, res) => {
    res.json(withFile(db, req, (text, label) => ({ label, ...checkCases(db, officerOf(req), text, label) })));
  });

  router.post("/cases/import", csv, (req, res) => {
    const name = query(req, "name").slice(0, 200) || "cases.csv";
    const done = withFile(db, req, (text, label) => ({
      label, ...importCases(db, officerOf(req), { name, text }, label, { confirmZero: query(req, "confirmZero") || undefined }),
    }));
    // score at once, so the pages do not wait for the next refresh; the import stands either way
    let scoring: { status: string; week?: string; reason?: string };
    try {
      const result = scoreTown(db, req.officer!.townPsgc);
      scoring = { status: result.status, week: result.week };
    } catch (err) {
      scoring = { status: "not_scored", reason: (err as Error).message };
    }
    res.json({ ...done, scoring, town: loadTowns().find((t) => t.psgc === req.officer!.townPsgc)?.name });
  });

  return router;
}
