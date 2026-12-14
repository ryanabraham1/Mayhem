// Writes sample.wpilogxz: a small WPILOG (a double and a string entry) compressed with the xz command-line tool,
// for the .wpilogxz tests (studio-decoders.test.ts). Run from app/: node tests/fixtures/xz/make.mjs
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { WPILogWriter } from "../../../src/studio/core/logwriter.ts";

const w = new WPILogWriter("xz sample", 4096);
const value = w.entry("/Drive/Speed", "double");
for (let i = 0; i < 50; i++) w.double(value, i * 20_000, i * 0.1, false);
w.string(w.entry("/Status", "string"), 0, "compressed", false);
const xz = execFileSync("xz", ["--format=xz", "--check=crc64", "-9", "-c"], { input: new Uint8Array(w.finish()) });
writeFileSync(new URL("./sample.wpilogxz", import.meta.url), xz);
console.log(`sample.wpilogxz: ${xz.length} bytes`);
