import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const origin = "http://127.0.0.1:3137";
const api = "http://127.0.0.1:8137";
const directory = (process.env.CHAT_E2E_DIR ??= mkdtempSync(
  join(tmpdir(), "chat-e2e-"),
));
export default defineConfig({
  testDir: "./e2e",
  // The test server and browser identities are shared by the seeded accounts.
  workers: 1,
  timeout: 60000,
  use: { baseURL: origin, channel: process.env.CHROME_CHANNEL || undefined },
  webServer: [
    {
      cwd: "../backend",
      command:
        ".venv/bin/alembic upgrade head && .venv/bin/uvicorn tests.browser_server:app --host 127.0.0.1 --port 8137 --ws-max-size 147456 --no-access-log",
      env: {
        APP_ENV: "test",
        OTP_PROVIDER: "console",
        SECRET_KEY: randomBytes(32).toString("hex"),
        BROWSER_OTP_INBOX: join(directory, "otp"),
        DATABASE_URL: "sqlite:///" + join(directory, "test.db"),
        UPLOAD_DIR: join(directory, "uploads"),
        MEDIA_STORAGE: "filesystem",
        ALLOWED_ORIGINS: origin,
      },
      url: api + "/ready",
    },
    {
      command: "npm run dev -- --hostname 127.0.0.1 --port 3137",
      env: {
        NEXT_PUBLIC_API_URL: api,
        NEXT_PUBLIC_DEMO_OTP: "0",
        NEXT_TELEMETRY_DISABLED: "1",
      },
      url: origin,
    },
  ],
});
