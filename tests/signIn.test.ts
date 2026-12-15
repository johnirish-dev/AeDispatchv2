import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listenSettings } from "../src/api/hosting";
import { MAX_FAILURES, PAUSE_MINUTES } from "../src/api/loginLimit";
import { resetPassword } from "../src/services/accounts";
import { Api, TEST_PASSWORD, TEST_USERNAME, startApi } from "./apiHelpers";

describe("protection of the sign-in", () => {
  let api: Api;
  const logged: string[] = [];
  beforeAll(async () => {
    vi.spyOn(console, "warn").mockImplementation((line: string) => void logged.push(line));
    api = await startApi();
  });
  afterAll(() => api.close());

  const login = (username: string, password: string) => api.client().post("/api/auth/login", { username, password });

  it("pauses after repeated wrong passwords, the same for a known and an unknown name, and logs no typed text", async () => {
    for (const username of [TEST_USERNAME, "my-secret-typed-here"]) {
      for (let i = 0; i < MAX_FAILURES; i++) expect((await login(username, "wrong-password")).status).toBe(401);
      expect((await login(username, "wrong-password")).status).toBe(429);
    }
    expect((await login(TEST_USERNAME, TEST_PASSWORD)).status).toBe(429);
    expect(logged.join("\n")).toContain(`"${TEST_USERNAME}"`);
    expect(logged.join("\n")).not.toMatch(/wrong-password|my-secret-typed-here/);
    api.advance(PAUSE_MINUTES * 60_000 + 1);
    expect((await login(TEST_USERNAME, TEST_PASSWORD)).status).toBe(200);
  });

  it("counts a wrong password typed again by a signed-in officer", async () => {
    api.advance(PAUSE_MINUTES * 60_000 + 1);
    const c = await api.officer();
    for (let i = 0; i < MAX_FAILURES; i++) expect((await c.post("/api/auth/confirm", { password: "no" })).status).toBe(403);
    expect((await c.post("/api/auth/confirm", { password: TEST_PASSWORD })).status).toBe(429);
  });

  it("ends the open sessions of an account whose password is changed", async () => {
    api.advance(PAUSE_MINUTES * 60_000 + 1);
    const c = await api.officer();
    expect((await c.get("/api/auth/me")).status).toBe(200);
    resetPassword(api.db, TEST_USERNAME, "another long password");
    expect((await c.get("/api/auth/me")).status).toBe(401);
    expect((await login(TEST_USERNAME, "another long password")).status).toBe(200);
  });

  it("sends protective headers, and keeps data and pages out of the cache", async () => {
    for (const [path, cache] of [["/officer/", "no-store"], ["/api/auth/me", "no-store"], ["/shared/api.js", "public, max-age=0"]]) {
      const res = await fetch(`${api.baseUrl}${path}`);
      expect(res.headers.get("content-security-policy"), path).toContain("default-src 'self'");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
      expect(res.headers.get("x-powered-by")).toBeNull();
      expect(res.headers.get("cache-control"), path).toBe(cache);
    }
  });

  it("listens beyond this computer only with HTTPS declared", () => {
    expect(listenSettings({})).toEqual({ host: "127.0.0.1", https: false });
    expect(listenSettings({ HOST: "::1" }).host).toBe("::1");
    expect(() => listenSettings({ HOST: "0.0.0.0" })).toThrow(/BEHIND_HTTPS/);
    expect(listenSettings({ HOST: "0.0.0.0", BEHIND_HTTPS: "on" })).toEqual({ host: "0.0.0.0", https: true });
  });
});
