import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Api, startApi } from "./apiHelpers";

// What the officer pages need from the server: the files themselves, served
// from the project with no outside requests.

describe("pages are served", () => {
  let api: Api;
  beforeAll(async () => {
    api = await startApi();
  });
  afterAll(() => api.close());

  it("sends / to the officer pages", async () => {
    const res = await fetch(`${api.baseUrl}/`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/officer/");
  });

  it.each(["/officer/", "/officer/login.html", "/officer/import.html", "/officer/queue.html", "/officer/report.html", "/officer/statistics.html", "/officer/barangay.html"])("serves %s as HTML", async (path) => {
    const res = await fetch(`${api.baseUrl}${path}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/html/);
  });

  it("serves the shared stylesheet and scripts", async () => {
    const css = await fetch(`${api.baseUrl}/shared/tokens.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toMatch(/text\/css/);
    const js = await fetch(`${api.baseUrl}/shared/api.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toMatch(/javascript/);
  });

  it.each(["manrope-latin-var"])("serves the stored font %s", async (name) => {
    const res = await fetch(`${api.baseUrl}/shared/fonts/${name}.woff2`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/font\/woff2/);
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(5000);
  });

  it("keeps the API as JSON: 401 without a session, 404 for an unknown route", async () => {
    const locked = await fetch(`${api.baseUrl}/api/officer/anything`);
    expect(locked.status).toBe(401);
    expect((await locked.json()).error).toMatch(/Sign in/);
    const unknown = await fetch(`${api.baseUrl}/api/nothing-here`);
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("content-type")).toMatch(/json/);
  });

  it("gives a plain 404 page for an unknown page", async () => {
    const res = await fetch(`${api.baseUrl}/no-such-page.html`);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toMatch(/text\/plain/);
  });
});

const webRoot = path.join(process.cwd(), "src", "web");
function webFiles(ext: string[]): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (ext.some((e) => entry.name.endsWith(e))) files.push(full);
    }
  };
  walk(webRoot);
  return files;
}

describe("page scripts", () => {
  const files = webFiles([".js"]);

  it.each(files.map((f) => path.relative(webRoot, f).replaceAll("\\", "/")))("%s is valid JavaScript", (name) => {
    const copy = path.join(os.tmpdir(), `check-${name.replaceAll("/", "-")}.mjs`);
    fs.copyFileSync(path.join(webRoot, name), copy);
    try {
      execFileSync(process.execPath, ["--check", copy], { stdio: "pipe" });
    } finally {
      fs.rmSync(copy, { force: true });
    }
  });

  // Offline rule: pages load nothing from another server. The SVG namespace is a name, not a request.
  it("asks no other server for scripts, styles, fonts or images", () => {
    const remote: string[] = [];
    for (const file of webFiles([".js", ".css", ".html"])) {
      const src = fs.readFileSync(file, "utf8").replaceAll("http://www.w3.org/2000/svg", "");
      for (const m of src.matchAll(/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"')]*/gi)) {
        remote.push(`${path.relative(webRoot, file)}: ${m[0]}`);
      }
    }
    expect(remote).toEqual([]);
  });
});

// A page asks for its words by name (strings.officer.login.title). If a name is missing the page
// stops while it builds and shows an empty screen, so every name a page uses must exist.
describe("page texts", () => {
  it("has every text the pages ask for", async () => {
    const copy = path.join(os.tmpdir(), "strings-check.mjs");
    fs.copyFileSync(path.join(webRoot, "shared", "strings.js"), copy);
    const { strings } = (await import(/* @vite-ignore */ `file://${copy.replaceAll("\\", "/")}`)) as { strings: Record<string, unknown> };
    fs.rmSync(copy, { force: true });

    const get = (dotted: string): unknown => dotted.split(".").reduce<unknown>((o, k) => (o == null ? undefined : (o as Record<string, unknown>)[k]), strings);
    const missing: string[] = [];
    for (const full of webFiles([".js"])) {
      if (path.basename(full) === "strings.js") continue;
      const src = fs.readFileSync(full, "utf8");
      const rel = path.relative(webRoot, full).replaceAll("\\", "/");
      for (const m of src.matchAll(/const\s+(\w+)\s*=\s*strings\.([\w.]+)\s*;/g)) {
        const [, alias, base] = m;
        if (get(base) === undefined) missing.push(`${rel}: strings.${base}`);
        for (const use of src.matchAll(new RegExp(String.raw`\b${alias}\.(\w+)`, "g"))) {
          if (get(base) !== undefined && !(use[1] in (get(base) as object))) missing.push(`${rel}: ${alias}.${use[1]} (strings.${base})`);
        }
      }
      for (const m of src.matchAll(/(?<![/\w])strings\.([A-Za-z][\w.]*[A-Za-z0-9_])/g)) {
        if (get(m[1]) === undefined) missing.push(`${rel}: strings.${m[1]}`);
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it("every menu link points to a page that exists", async () => {
    const copy = path.join(os.tmpdir(), "strings-nav-check.mjs");
    fs.copyFileSync(path.join(webRoot, "shared", "strings.js"), copy);
    const { strings } = (await import(/* @vite-ignore */ `file://${copy.replaceAll("\\", "/")}`)) as { strings: { officer: { nav: { href: string }[] } } };
    fs.rmSync(copy, { force: true });
    for (const { href } of strings.officer.nav) {
      const file = href.endsWith("/") ? `${href}index.html` : href;
      expect(fs.existsSync(path.join(webRoot, file)), href).toBe(true);
    }
  });
});
