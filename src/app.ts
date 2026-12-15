import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type Express } from "express";
import type { AppConfig } from "./config.js";
import { AppDatabase } from "./db/database.js";
import { createApiRouter } from "./routes/api.js";
import { createInternalRouter } from "./routes/internal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface CreatedApp {
  app: Express;
  db: AppDatabase;
}

export function createApp(config: AppConfig): CreatedApp {
  const db = new AppDatabase(config.databasePath, config.encryptionKey);

  const app = express();
  app.disable("x-powered-by");
  app.use(cors());
  app.use(express.json({ limit: "10mb" }));

  // Public health endpoint (Dino Service Contract v1)
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", version: config.version });
  });

  // Internal Dino Service Contract v1 endpoints
  app.use("/internal", createInternalRouter(db, config));

  // PWA REST API (proxied under /apps/gym/api/* by dino-mcp)
  app.use("/api", createApiRouter(db));

  // Static PWA assets (supports both dist/ and dist-test/)
  const publicDir =
    [
      path.resolve(__dirname, "../public"),
      path.resolve(__dirname, "../../public"),
      path.resolve(process.cwd(), "public"),
    ].find((p) => fs.existsSync(p)) || path.resolve(__dirname, "../public");
  app.use(express.static(publicDir));

  return { app, db };
}
