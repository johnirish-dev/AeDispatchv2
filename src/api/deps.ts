import type { Db } from "../db/connection";
import type { SessionManager } from "./auth";

/** What the API routes need. Later stages add the ranking and the model here. */
export interface AppDeps {
  db: Db;
  sessions: SessionManager;
}
