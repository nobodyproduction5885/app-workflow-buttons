import { defineConfig, devices } from "@playwright/test";
import fs from "fs";
import path from "path";

// Playwright E2E configuration for Workflow Buttons.
// Browser runs use the app-owned sql.js/localStorage driver. Tauri validation
// separately exercises the app-owned on-disk SQLite database.
const E2E_ARTIFACT_DIR = path.join(process.cwd(), "tests", "e2e", "tmp");
if (!fs.existsSync(E2E_ARTIFACT_DIR)) {
  fs.mkdirSync(E2E_ARTIFACT_DIR, { recursive: true });
}

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: "html",
  use: {
    baseURL: "http://127.0.0.1:3800",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command:
      "corepack pnpm exec vite --host 127.0.0.1 --port 3800 --strictPort",
    url: "http://127.0.0.1:3800",
    reuseExistingServer: !process.env.CI,
  },
});
