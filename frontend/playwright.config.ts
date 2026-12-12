import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const origin = "http://127.0.0.1:3137";
const api = "http://127.0.0.1:8137";
const directory = (process.env.CHAT_E2E_DIR ??= mkdtempSync(
  join(tmpdir(), "chat-e2e-"),
));
export default defineConfig({
  testDir: "./e2e",
  timeout: 60000,
  use: { baseURL: origin, channel: process.env.CHROME_CHANNEL || undefined },
  webServer: [
    {
      cwd: "../backend",
      command:
        ".venv/bin/alembic upgrade head && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8137 --ws-max-size 147456",
      env: {
        ENVIRONMENT: "test",
        DEMO_MODE: "true",
        DATABASE_URL: "sqlite:///" + join(directory, "test.db"),
        ALLOWED_ORIGINS: origin,
      },
      url: api + "/ready",
    },
    {
      command: process.env.E2E_PRODUCTION
        ? "npm run build && npm start -- --hostname 127.0.0.1 --port 3137"
        : "npm run dev -- --hostname 127.0.0.1 --port 3137",
      env: { NEXT_PUBLIC_API_URL: api, NEXT_TELEMETRY_DISABLED: "1" },
      url: origin,
    },
  ],
});
