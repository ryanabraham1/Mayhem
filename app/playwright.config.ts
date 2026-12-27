import { defineConfig } from "@playwright/test";
import { readFileSync } from "node:fs";

// Another checkout (another agent's worktree) may be running its tests: MAYHEM_E2E_PORT moves this one.
const port = Number(process.env.MAYHEM_E2E_PORT ?? 4173);
const storage = JSON.parse(readFileSync(new URL("./e2e/details-open.json", import.meta.url), "utf8"));
for (const o of storage.origins) o.origin = `http://127.0.0.1:${port}`;
/** Specs whose tests draw 3D views (Studio's 3D field, the live sim's and the project robot's 3D view, web Studio's). */
const WEBGL_SPECS = /\/(studio-field3d|studio-field3d-objects|studio-field-cameras|studio-field-settings|live-sim|project-robot|studio-web|replay-frames|studio-orion-live|studio-layout)\.spec\.ts$/;
/** The visual check drives the live sim in 3D for minutes; on CI's CPU-drawn WebGL it slows every test beside it past its limits. */
const VISUAL_SPECS = /\/sim-visual\.spec\.ts$/;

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
    // No animations, so a test never sees something halfway in or out (e2e/motion.spec.ts turns them on).
    reducedMotion: "reduce",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // Without a GPU (CI) Chromium draws WebGL on the CPU, so two 3D views drawn at once starve each other and
  // neither loads its field in time. The specs that draw 3D views take turns; everything else runs beside them.
  // The visual check has a project of its own: CI runs it as a step after the rest, alone (ci.yml).
  projects: [
    { name: "3d", testMatch: WEBGL_SPECS, workers: 1 },
    { name: "app", testIgnore: [WEBGL_SPECS, VISUAL_SPECS] },
    { name: "visual", testMatch: VISUAL_SPECS, workers: 1 },
  ],
  webServer: {
    command: `npm run preview -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
