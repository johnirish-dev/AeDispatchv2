import path from "node:path";
import express from "express";
import { authRoutes, requireOfficer } from "./api/auth";
import type { AppDeps } from "./api/deps";
import { errorHandler, notFound } from "./api/http";
import { officerRoutes } from "./api/officer";

// The app is built here and started in server.ts, so tests can use it without
// opening a fixed port. Without `deps` it serves only the health check.
export function createApp(deps?: AppDeps) {
  const app = express();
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
  app.use(express.static(path.join(__dirname, "..", "src", "web")));
  app.use((_req, res) => {
    res.status(404).type("text/plain").send("Page not found.");
  });

  app.use(errorHandler);
  return app;
}
