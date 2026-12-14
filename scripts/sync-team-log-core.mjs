// Keep browser and desktop analysis identical without linking separate repositories.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve, join } from "node:path";
const target = process.argv[2];
if (!target)
  throw new Error(
    "Usage: node scripts/sync-team-log-core.mjs /path/to/3256-Tools",
  );
const destination = resolve(target, "lib/robot-logs/core");
await mkdir(destination, { recursive: true });
// The team site caches parsed logs and their analysis in the browser; this hash of the synced code is part of
// the cache key, so any change to parsing or analysis makes every saved analysis stale.
const version = createHash("sha256");
for (const name of ["analysis.ts", "wpilog.ts", "plot.ts"]) {
  let source = await readFile(
    new URL(`../app/src/suite/core/${name}`, import.meta.url),
    "utf8",
  );
  source =
    "// Synced from Mayhem. Update with scripts/sync-team-log-core.mjs in that repository.\n" +
    source.replaceAll("./analysis.ts", "./analysis");
  version.update(source);
  await writeFile(join(destination, name), source);
}
await writeFile(
  join(destination, "version.ts"),
  "// Synced from Mayhem. Update with scripts/sync-team-log-core.mjs in that repository.\n" +
    "/** Hash of the synced parser and analysis code. Saved analyses from other code are not reused. */\n" +
    `export const CORE_VERSION = "${version.digest("hex").slice(0, 16)}";\n`,
);
