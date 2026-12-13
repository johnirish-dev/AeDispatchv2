import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SessionManager } from "../src/api/auth";
import { Api, TEST_PASSWORD, startApi } from "./apiHelpers";

// No officer data routes exist yet, so "an officer route" is any path under /api/officer:
// without a session it answers 401; with one it reaches the 404 for an unknown route.
const OFFICER_PATH = "/api/officer/anything";

describe("officer sign-in", () => {
  let api: Api;
  beforeAll(async () => {
    api = await startApi();
  });
  afterAll(() => api.close());

  it("officer routes answer 401 without a session", async () => {
    for (const path of [OFFICER_PATH, "/api/auth/me"]) {
      const res = await api.client().get(path);
      expect(res.status, path).toBe(401);
      expect(res.body.error).toMatch(/Sign in/);
    }
  });

  it("rejects a wrong password and an unknown user with the same answer", async () => {
    const wrong = await api.client().post("/api/auth/login", { username: "officer", password: "nope" });
    const unknown = await api.client().post("/api/auth/login", { username: "nobody", password: "nope" });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.setCookie).toHaveLength(0);
  });

  it("asks for both fields", async () => {
    const res = await api.client().post("/api/auth/login", { username: "officer" });
    expect(res.status).toBe(400);
  });

  it("signs in and sets a safe cookie", async () => {
    const c = api.client();
    const res = await c.loginAsOfficer();
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ username: "officer", role: "officer" });
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.setCookie[0]).toMatch(/HttpOnly/);
    expect(res.setCookie[0]).toMatch(/SameSite=Lax/);
    expect((await c.get("/api/auth/me")).status).toBe(200);
    expect((await c.get(OFFICER_PATH)).status).toBe(404);
  });

  it("signs out", async () => {
    const c = await api.officer();
    expect((await c.post("/api/auth/logout")).status).toBe(200);
    expect((await c.get("/api/auth/me")).status).toBe(401);
  });

  it("refuses a tampered cookie and one signed with another secret", async () => {
    const c = await api.officer();
    const tampered = api.client();
    tampered.cookie = c.cookie.slice(0, -1) + (c.cookie.endsWith("0") ? "1" : "0");
    expect((await tampered.get("/api/auth/me")).status).toBe(401);

    // a perfectly formed cookie, but signed by a server with a different secret
    const other = new SessionManager("another-secret", api.clock);
    let forged = "";
    other.start({ append: (_name: string, value: string) => (forged = value.split(";")[0]) } as never, "aed_officer", {
      kind: "officer",
      userId: 1,
      user: { id: 1, username: "officer", displayName: "x", role: "officer", townPsgc: "0500503000" },
    });
    expect(forged).toMatch(/^aed_officer=/);
    const stranger = api.client();
    stranger.cookie = forged;
    expect((await stranger.get("/api/auth/me")).status).toBe(401);
  });

  it("signs people out after 8 hours", async () => {
    const c = await api.officer();
    expect((await c.get("/api/auth/me")).status).toBe(200);
    api.advance(8 * 3_600_000 + 1000);
    expect((await c.get("/api/auth/me")).status).toBe(401);
  });
});

describe("password confirmation", () => {
  let api: Api;
  beforeAll(async () => {
    api = await startApi();
  });
  afterAll(() => api.close());

  it("needs a session, refuses a wrong password with 403, and accepts the right one", async () => {
    expect((await api.client().post("/api/auth/confirm", { password: TEST_PASSWORD })).status).toBe(401);
    const c = await api.officer();
    expect((await c.post("/api/auth/confirm", {})).status).toBe(400);
    expect((await c.post("/api/auth/confirm", { password: "wrong" })).status).toBe(403);
    const ok = await c.post("/api/auth/confirm", { password: TEST_PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ ok: true, minutes: 5 });
  });
});
