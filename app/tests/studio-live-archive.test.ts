import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { KEEP_SESSIONS, SessionWriter, deleteSession, listSessions, readSession } from "../src/studio/core/liveArchive.ts";

describe("live session storage", () => {
  it("stores a growing recording in chunks that read back as the same WPILOG, keeping only the newest sessions", async () => {
    for (const s of await listSessions()) await deleteSession(s.id);
    const log = new LiveLog("Live · 127.0.0.1");
    const speed = log.entry("/Speed", "double");
    const writer = new SessionWriter(log.name);
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < 100; i++) log.append(speed, (round * 100 + i) * 20_000, encodeValue("double", i)!);
      await writer.write(log, log.latestTime);
    }
    await writer.write(log, log.latestTime); // nothing new: no empty chunk
    const [stored] = await listSessions();
    expect(stored).toMatchObject({ id: writer.id, name: log.name, bytes: log.sizeBytes });
    expect(stored.duration).toBeCloseTo(7.98, 2);
    expect(new Uint8Array(await readSession(writer.id))).toEqual(log.bytes());

    const later: SessionWriter[] = [];
    for (let i = 0; i < KEEP_SESSIONS; i++) {
      const w = new SessionWriter(`Live ${i}`);
      await w.write(log, 1);
      later.push(w);
    }
    const ids = (await listSessions()).map((s) => s.id);
    expect(ids).toHaveLength(KEEP_SESSIONS);
    expect(ids).not.toContain(writer.id);
  });
});
