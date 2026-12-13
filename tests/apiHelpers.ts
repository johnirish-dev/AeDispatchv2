// Starts the real app on a free port with an in-memory database holding one test
// officer, a fixed clock the test can move, and a tiny HTTP client that keeps cookies.

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { SessionManager } from "../src/api/auth";
import { createApp } from "../src/app";
import { createStaff } from "../src/db/repositories/userRepo";
import { hashPassword } from "../src/db/security";
import { emptyDb } from "./helpers";

export const ANCHOR = "2026-11-19";
export const TEST_USERNAME = "officer";
export const TEST_PASSWORD = "test-password";
export const TEST_TOWN = "0500503000"; // Daraga

export interface ApiResponse {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  setCookie: string[];
}

export class Client {
  cookie = "";
  headers: Record<string, string> = {};

  constructor(private readonly baseUrl: string) {}

  async request(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<ApiResponse> {
    const headers: Record<string, string> = { ...this.headers, ...extraHeaders };
    if (this.cookie) headers.cookie = this.cookie;
    let payload: string | undefined;
    if (body !== undefined) {
      headers["content-type"] = headers["content-type"] ?? "application/json";
      payload = typeof body === "string" ? body : JSON.stringify(body);
    }
    const res = await fetch(`${this.baseUrl}${path}`, { method, headers, body: payload, redirect: "manual" });
    const setCookie = res.headers.getSetCookie();
    const first = setCookie[0]?.split(";")[0];
    if (first) {
      // an empty value means "clear the cookie"
      this.cookie = first.endsWith("=") ? "" : first;
    }
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, setCookie };
  }

  get = (path: string) => this.request("GET", path);
  post = (path: string, body?: unknown) => this.request("POST", path, body ?? {});

  async loginAsOfficer(): Promise<ApiResponse> {
    return this.post("/api/auth/login", { username: TEST_USERNAME, password: TEST_PASSWORD });
  }
}

export async function startApi() {
  const db = emptyDb();
  createStaff(db, { username: TEST_USERNAME, displayName: "Health Officer (test)", passwordHash: hashPassword(TEST_PASSWORD), townPsgc: TEST_TOWN });

  let nowMs = new Date(`${ANCHOR}T09:00:00.000Z`).getTime();
  const clock = () => new Date(nowMs);
  const sessions = new SessionManager("test-secret", clock);
  const server: Server = createApp({ db, sessions }).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    db,
    sessions,
    baseUrl,
    clock,
    advance: (ms: number) => {
      nowMs += ms;
    },
    client: () => new Client(baseUrl),
    async officer(): Promise<Client> {
      const c = new Client(baseUrl);
      const res = await c.loginAsOfficer();
      if (res.status !== 200) throw new Error("test officer could not sign in");
      return c;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Api = Awaited<ReturnType<typeof startApi>>;
