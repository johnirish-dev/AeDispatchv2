// Officer sign-in and its access checks.
//
//   officer   -> a session cookie (login with the officer's username and password)
//
// Sessions are kept in memory, so a server restart signs people out. The cookie
// holds a random session id plus an HMAC of it, so it cannot be forged.
// SameSite=Lax keeps the cookie off cross-site POSTs.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import type { Db } from "../db/connection";
import { findStaffByUsername } from "../db/repositories/userRepo";
import { hashPassword, verifyPassword } from "../db/security";
import { AppError } from "../errors";
import { loadTowns } from "../registry/towns";
import { databaseLabel } from "../services/dataLabel";
import * as v from "../validate";
import { LoginLimit, PAUSE_MINUTES } from "./loginLimit";

export const OFFICER_COOKIE = "aed_officer";
const SESSION_HOURS = 8;
/** After the officer types the password again, a protected change is allowed for this long. */
export const CONFIRM_MINUTES = 5;
const MS_HOUR = 3_600_000;

export interface OfficerUser {
  id: number;
  username: string;
  displayName: string;
  role: string;
  townPsgc: string;
}

interface Session {
  kind: "officer";
  userId: number;
  user?: OfficerUser;
  /** The account's password hash at sign-in: a changed password ends the session. */
  passwordHash?: string;
  expiresAt: number;
  /** Until when the officer's password was last confirmed (see `confirm`). */
  confirmedUntil?: number;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      officer?: OfficerUser;
    }
  }
}

function parseCookies(header: string | undefined): Map<string, string> {
  const jar = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) jar.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
  return jar;
}

export class SessionManager {
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly secret: string = randomBytes(32).toString("hex"),
    private readonly clock: () => Date = () => new Date(),
    /** Set when the app is reached over HTTPS: the cookie is then never sent over plain HTTP. */
    private readonly secureCookie = false,
  ) {}

  now(): number {
    return this.clock().getTime();
  }

  private cookie(name: string, value: string, maxAge: number): string {
    return `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${this.secureCookie ? "; Secure" : ""}`;
  }

  private sign(id: string): string {
    return createHmac("sha256", this.secret).update(id).digest("hex");
  }

  /** Starts a session and sets its cookie on the response. */
  start(res: Response, cookieName: string, session: Omit<Session, "expiresAt">): void {
    const id = randomBytes(24).toString("hex");
    const maxAgeMs = SESSION_HOURS * MS_HOUR;
    this.sessions.set(id, { ...session, expiresAt: this.clock().getTime() + maxAgeMs });
    res.append("Set-Cookie", this.cookie(cookieName, `${id}.${this.sign(id)}`, maxAgeMs / 1000));
  }

  /** The live session for this request's cookie, or undefined. */
  find(req: Request, cookieName: string, kind: Session["kind"]): Session | undefined {
    const raw = parseCookies(req.headers.cookie).get(cookieName);
    if (!raw) return undefined;
    const [id, mac] = raw.split(".");
    if (!id || !mac) return undefined;
    const expected = Buffer.from(this.sign(id), "hex");
    const given = Buffer.from(mac, "hex");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;

    const session = this.sessions.get(id);
    if (!session || session.kind !== kind) return undefined;
    if (session.expiresAt <= this.clock().getTime()) {
      this.sessions.delete(id);
      return undefined;
    }
    return session;
  }

  /** Marks the officer's session as having just proved the password again; it counts for CONFIRM_MINUTES. */
  confirm(req: Request): number | undefined {
    const session = this.find(req, OFFICER_COOKIE, "officer");
    if (!session) return undefined;
    session.confirmedUntil = this.clock().getTime() + CONFIRM_MINUTES * 60_000;
    return CONFIRM_MINUTES;
  }

  isConfirmed(req: Request): boolean {
    const until = this.find(req, OFFICER_COOKIE, "officer")?.confirmedUntil;
    return until !== undefined && until > this.clock().getTime();
  }

  /** Ends the session of this request's cookie and clears the cookie. */
  end(req: Request, res: Response, cookieName: string): void {
    const raw = parseCookies(req.headers.cookie).get(cookieName);
    if (raw) this.sessions.delete(raw.split(".")[0]);
    res.append("Set-Cookie", this.cookie(cookieName, "", 0));
  }
}

// ---- access checks (middleware) ----------------------------------------------

export function requireOfficer(db: Db, sessions: SessionManager): RequestHandler {
  return (req, _res, next) => {
    const session = sessions.find(req, OFFICER_COOKIE, "officer");
    // read again each time: an account disabled, moved or given a new password by a command takes effect at once
    const staff = session?.user && findStaffByUsername(db, session.user.username);
    if (!session?.user || !staff?.active || !staff.townPsgc || staff.passwordHash !== session.passwordHash) return next(new AppError(401, "Sign in as a health officer."));
    req.officer = { ...session.user, townPsgc: staff.townPsgc };
    next();
  };
}

/** For changes that need the password typed again: 403 until the officer has confirmed it. */
export function requireRecentPassword(sessions: SessionManager): RequestHandler {
  return (req, _res, next) => {
    if (!sessions.isConfirmed(req)) return next(new AppError(403, "Enter your password to continue.", { needsPassword: true }));
    next();
  };
}

// ---- /api/auth ---------------------------------------------------------------

// Checked against when the username does not exist, so a wrong user and a wrong
// password take the same time and give the same answer.
const DUMMY_HASH = hashPassword("not-a-real-password");

export function authRoutes(db: Db, sessions: SessionManager): Router {
  const router = Router();
  const limit = new LoginLimit(() => sessions.now());

  /** Refused before the password is looked at, so guessing costs the server nothing while paused. */
  const refuseWhilePaused = (username: string, req: Request) => {
    if (limit.paused(username, req.ip ?? "")) throw new AppError(429, `Too many wrong passwords. Try again in ${PAUSE_MINUTES} minutes.`);
  };
  /** Logged with the account's name only: a mistyped username field can hold a password. */
  const wrongPassword = (username: string, account: string | undefined, req: Request) => {
    const who = account ? `"${account}"` : "an unknown username";
    console.warn(`${new Date(sessions.now()).toISOString()} Wrong password for ${who}.`);
    if (limit.failed(username, req.ip ?? "")) console.warn(`Sign-in is paused for ${PAUSE_MINUTES} minutes after repeated wrong passwords (last: ${who}).`);
  };

  router.post("/login", (req, res) => {
    const body = v.bodyObject(req.body);
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (username === "" || password === "") throw new AppError(400, "Enter a username and a password.");

    refuseWhilePaused(username, req);
    const staff = findStaffByUsername(db, username);
    const ok = verifyPassword(password, staff ? staff.passwordHash : DUMMY_HASH);
    if (!staff || !ok || !staff.active) {
      wrongPassword(username, staff?.username, req);
      throw new AppError(401, "Wrong username or password.");
    }
    limit.passed(username);
    if (!staff.townPsgc) throw new AppError(403, "This account has no town yet. Ask your administrator to set it.");

    const user: OfficerUser = { id: staff.id, username: staff.username, displayName: staff.displayName, role: staff.role, townPsgc: staff.townPsgc };
    sessions.start(res, OFFICER_COOKIE, { kind: "officer", userId: staff.id, user, passwordHash: staff.passwordHash });
    res.json({ user });
  });

  // The signed-in officer types the password again. A wrong one is a 403 (not a 401, which would send the page to the sign-in).
  router.post("/confirm", requireOfficer(db, sessions), (req, res) => {
    const body = v.bodyObject(req.body);
    const password = typeof body.password === "string" ? body.password : "";
    if (password === "") throw new AppError(400, "Enter your password.");
    const { username } = req.officer!;
    refuseWhilePaused(username, req);
    const staff = findStaffByUsername(db, username);
    if (!staff || !verifyPassword(password, staff.passwordHash)) {
      wrongPassword(username, staff?.username, req);
      throw new AppError(403, "Wrong password.");
    }
    limit.passed(username);
    res.json({ ok: true, minutes: sessions.confirm(req) });
  });

  router.post("/logout", (req, res) => {
    sessions.end(req, res, OFFICER_COOKIE);
    res.json({ ok: true });
  });

  router.get("/me", requireOfficer(db, sessions), (req, res) => {
    const town = loadTowns().find((t) => t.psgc === req.officer!.townPsgc);
    res.json({ user: req.officer, town: { psgc: req.officer!.townPsgc, name: town?.name ?? "" }, dataLabel: databaseLabel(db) ?? null });
  });

  return router;
}
