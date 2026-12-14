// Makes app/tests/fixtures/match-video.webm: a 24 s, 30 fps match video whose score overlay (the 2024/2025
// large lower banner, where AdvantageScope looks) counts auto down from 0:15 starting at 3 s, so auto ends at
// 18.0 s in the video. Each frame also shows its own number, so tests can check frame stepping.
//
// Frames are drawn in Playwright's Chromium and encoded to VP9 with Playwright's own ffmpeg (Playwright's
// Chromium plays WebM but not H.264). Run from the repo: node scripts/make-match-video.mjs
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const APP = join(ROOT, "app");
const OUT = join(APP, "tests/fixtures/match-video.webm");
const W = 1280,
  H = 720,
  FPS = 30,
  SECONDS = 24;

function playwrightFfmpeg() {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache/ms-playwright");
  const dir = readdirSync(cache)
    .filter((d) => d.startsWith("ffmpeg-"))
    .sort()
    .pop();
  const bin = dir && join(cache, dir, process.platform === "darwin" ? "ffmpeg-mac" : process.platform === "win32" ? "ffmpeg-win64.exe" : "ffmpeg-linux");
  if (!bin || !existsSync(bin)) throw new Error("Playwright's ffmpeg is missing: run `npx playwright install ffmpeg` in app/.");
  return bin;
}

const { chromium } = createRequire(join(APP, "package.json"))("@playwright/test");
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(`<canvas width=${W} height=${H}></canvas>`);
const ffmpeg = spawn(playwrightFfmpeg(), ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "pipe:0", "-c:v", "libvpx-vp9", "-b:v", "300k", "-deadline", "realtime", "-cpu-used", "8", "-g", String(FPS), "-pix_fmt", "yuv420p", OUT], { stdio: ["pipe", "inherit", "inherit"] });
const done = new Promise((resolve, reject) => ffmpeg.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed (${code})`)))));

for (let frame = 0; frame < FPS * SECONDS; frame++) {
  const jpeg = await page.evaluate(
    ({ frame, W, H, FPS }) => {
      const ctx = document.querySelector("canvas").getContext("2d");
      const t = frame / FPS;
      // The field: carpet, a robot crossing it.
      ctx.fillStyle = "#3d4a3f";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#c4473a";
      ctx.fillRect(120 + t * 38, 300 + Math.sin(t) * 60, 90, 90);
      ctx.fillStyle = "#f2f2f2";
      ctx.font = "600 34px sans-serif";
      ctx.textBaseline = "top";
      ctx.fillText(`Frame ${frame}`, 40, 40);
      // The score banner: auto counts 0:15 → 0:00 from 3 s (auto ends at 18 s), then teleop from 2:15.
      const left = (865 / 1920) * W,
        top = (980 / 1080) * H,
        width = (200 / 1920) * W,
        height = (90 / 1080) * H;
      ctx.fillStyle = "#1b1f2a";
      ctx.fillRect(left - 260, top - 6, width + 520, height + 12);
      ctx.fillStyle = "#2f5bd3";
      ctx.fillRect(left - 250, top, 240, height);
      ctx.fillStyle = "#d33a2f";
      ctx.fillRect(left + width + 10, top, 240, height);
      const remaining = t < 3 ? 15 : t < 18 ? Math.ceil(18 - t) : t < 19 ? 0 : Math.max(0, 135 - Math.floor(t - 19));
      const text = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
      ctx.fillStyle = "#ffffff";
      ctx.font = `700 ${Math.round(height * 0.62)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, left + width / 2, top + height / 2);
      ctx.textAlign = "start";
      return ctx.canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
    },
    { frame, W, H, FPS },
  );
  if (!ffmpeg.stdin.write(Buffer.from(jpeg, "base64"))) await new Promise((r) => ffmpeg.stdin.once("drain", r));
}
ffmpeg.stdin.end();
await done;
await browser.close();
console.log(`Wrote ${OUT}`);
