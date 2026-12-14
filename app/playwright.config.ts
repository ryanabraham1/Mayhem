import { defineConfig } from "@playwright/test";
import { readFileSync } from "node:fs";

// Another checkout (another agent's worktree) may be running its tests: MAYHEM_E2E_PORT moves this one.
const port = Number(process.env.MAYHEM_E2E_PORT ?? 4173);
const storage = JSON.parse(readFileSync(new URL("./e2e/details-open.json", import.meta.url), "utf8"));
for (const o of storage.origins) o.origin = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 2,
  timeout: 45_000,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // Tests drive the state inspector, which a laptop-sized window otherwise starts with hidden.
    storageState: storage,
    browserName: "chromium",
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: `npm run preview -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
