import { beforeEach, describe, expect, it, vi } from "vitest";

const PREFS = "mayhem.studio.prefs.v1";
const OLD_TBA = "mayhem.studio.tba-key";
const load = async () => {
  vi.resetModules();
  // The app loads the store first (prefs and the store import each other).
  await import("../src/studio/store.ts");
  return (await import("../src/studio/prefs.ts")).usePrefs;
};

describe("Studio preferences", () => {
  beforeEach(() => localStorage.clear());

  it("moves a TBA API key the video pane saved on its own into the preferences", async () => {
    localStorage.setItem(PREFS, JSON.stringify({ timestamps: "original" }));
    localStorage.setItem(OLD_TBA, " abc123 ");
    const prefs = await load();
    expect(prefs.getState().tbaKey).toBe("abc123");
    expect(prefs.getState().timestamps).toBe("original");
    expect(JSON.parse(localStorage.getItem(PREFS)!).tbaKey).toBe("abc123");
    expect(localStorage.getItem(OLD_TBA)).toBeNull();
    // Loaded again, it comes from the preferences alone.
    expect((await load()).getState().tbaKey).toBe("abc123");
  });

  it("keeps the TBA key with the other preferences, trimmed; empty removes it", async () => {
    const prefs = await load();
    expect(prefs.getState().tbaKey).toBe("");
    prefs.getState().set({ tbaKey: "  key-1 " });
    expect(JSON.parse(localStorage.getItem(PREFS)!).tbaKey).toBe("key-1");
    prefs.getState().set({ sidebarWidth: 300 });
    expect((await load()).getState()).toMatchObject({ tbaKey: "key-1", sidebarWidth: 300 });
    prefs.getState().set({ tbaKey: "" });
    expect((await load()).getState().tbaKey).toBe("");
  });

  it("a preference saved before the move wins over a stale old key", async () => {
    localStorage.setItem(PREFS, JSON.stringify({ tbaKey: "new" }));
    localStorage.setItem(OLD_TBA, "old");
    expect((await load()).getState().tbaKey).toBe("new");
    expect(localStorage.getItem(OLD_TBA)).toBeNull();
  });
});
