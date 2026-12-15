import dotenv from "dotenv";
import path from "node:path";

dotenv.config();

export interface AppConfig {
  port: number;
  databasePath: string;
  internalApiToken: string;
  encryptionKey: string;
  readOnly: boolean;
  version: string;
}

export function loadConfig(): AppConfig {
  return {
    port: Number(process.env.PORT || 3000),
    databasePath: path.resolve(process.env.DATABASE_PATH || "./data/gym.db"),
    internalApiToken: (process.env.INTERNAL_API_TOKEN || "").trim(),
    encryptionKey: (process.env.ENCRYPTION_KEY || "").trim(),
    readOnly: process.env.READ_ONLY === "true" || process.env.READ_ONLY === "1",
    version: "0.1.0",
  };
}
