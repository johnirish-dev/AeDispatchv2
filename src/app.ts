import path from "node:path";
import express from "express";
import { authRoutes, requireOfficer } from "./api/auth";
import type { AppDeps } from "./api/deps";
import { errorHandler, notFound } from "./api/http";
import { officerRoutes } from "./api/officer";

// Everything comes from this server, so the browser is told to load nothing else. `data:` is for
// the arrow drawn on a drop-down list.
const HEADERS = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "no-referrer",
};

// The app is built here and started in server.ts, so tests can use it without
// opening a fixed port. Without `deps` it serves only the health check.
export function createApp(deps?: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.set(HEADERS);
    next();
  });
  // nothing about cases or officers stays in the browser's cache
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  if (deps) {
    app.use("/api/auth", authRoutes(deps.db, deps.sessions));
    // Every officer route needs the signed-in session.
    app.use("/api/officer", requireOfficer(deps.db, deps.sessions), officerRoutes(deps.db));
  }

  app.use("/api", notFound);

  // The pages. Mounted after the API so a page can never shadow a route.
  // `__dirname` is src/ while developing and dist/ after a build; both sit next to src/web.
  app.get("/", (_req, res) => res.redirect(302, "/officer/"));
  // the pages are not stored either, so Back after signing out does not show the last view
  app.use(express.static(path.join(__dirname, "..", "src", "web"), {
    setHeaders: (res, file) => {
      if (file.endsWith(".html")) res.setHeader("Cache-Control", "no-store");
    },
  }));
  app.use((_req, res) => {
    res.status(404).type("text/plain").send("Page not found.");
  });

  app.use(errorHandler);
  return app;
}
