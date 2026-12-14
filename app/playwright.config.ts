import { defineConfig } from "@playwright/test";

// Another checkout or agent may be running its own tests: MAYHEM_E2E_PORT gives this run its own server.
const port = Number(process.env.MAYHEM_E2E_PORT || 4173);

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
    storageState: "e2e/details-open.json",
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
