import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { download, fetchCloud, hostConfig, listCloud, MAX_LOG_BYTES, nameFromUrl, SignInError, useDownload } from "../src/studio/web/remote";

const sha = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)), (n) => n.toString(16).padStart(2, "0")).join("");
const respond = (body: BodyInit | null, init: ResponseInit = {}) => vi.fn(async () => new Response(body, init));

afterEach(() => vi.unstubAllGlobals());

describe("web Studio host", () => {
  it("reads the team site's settings from studio.html's meta tags, and has none in a plain build", () => {
    const doc = new DOMParser().parseFromString('<meta name="mayhem-studio:cloud" content="/api/robot-logs"><meta name="mayhem-studio:back" content="/logs|Robot logs">', "text/html");
    expect(hostConfig(doc)).toEqual({ cloud: "/api/robot-logs", back: { href: "/logs", label: "Robot logs" }, login: undefined });
    expect(hostConfig(new DOMParser().parseFromString("<p></p>", "text/html"))).toEqual({ cloud: undefined, back: undefined, login: undefined });
  });

  it("names a log by its URL's file name", () => {
    expect(nameFromUrl("https://example.com/logs/qual%2012.wpilog?sig=1")).toBe("qual 12.wpilog");
    expect(nameFromUrl("https://example.com/")).toBe("log.wpilog");
  });

  it("downloads a log in pieces, showing progress until done", async () => {
    const bytes = new Uint8Array(1 << 20).map((_, i) => i % 251);
    vi.stubGlobal("fetch", respond(bytes, { headers: { "content-length": String(bytes.length) } }));
    const seen: (number | null)[] = [];
    const stop = useDownload.subscribe((s) => seen.push(s.current?.total ?? null));
    const got = new Uint8Array(await download("/x.wpilog", "x.wpilog"));
    stop();
    expect(got).toEqual(bytes);
    expect(seen).toContain(bytes.length);
    expect(useDownload.getState().current).toBeNull();
  });

  it("refuses a log over the size limit before downloading it", async () => {
    vi.stubGlobal("fetch", respond("x", { headers: { "content-length": String(MAX_LOG_BYTES + 1) } }));
    await expect(download("/big.wpilog", "big.wpilog")).rejects.toThrow("250 MB");
  });

  it("unpacks compressed team recordings before hashing and opening them", async () => {
    const log = new TextEncoder().encode("WPILOG test bytes");
    const stored = new Uint8Array(gzipSync(log));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.endsWith("/file") ? Response.json({ url: "/blob", name: "qual.wpilog" }) : new Response(stored)));
    const result = await fetchCloud("/api/robot-logs", await sha(log));
    expect(Array.from(new Uint8Array(result.bytes))).toEqual(Array.from(log));
    await expect(fetchCloud("/api/robot-logs", await sha(stored))).rejects.toThrow("does not match");
  });

  it("opens a team log only when its bytes match its SHA-256, and asks to sign in when signed out", async () => {
    const log = new TextEncoder().encode("WPILOG test bytes");
    const id = await sha(log);
    const fetch = vi.fn(async (url: string) => (url.endsWith("/file") ? Response.json({ url: "/blob", name: "qual.wpilog" }) : new Response(log)));
    vi.stubGlobal("fetch", fetch);
    expect(await fetchCloud("/api/robot-logs", id)).toMatchObject({ name: "qual.wpilog" });
    expect(fetch.mock.calls[0][0]).toBe(`/api/robot-logs/${id}/file`);
    await expect(fetchCloud("/api/robot-logs", "0".repeat(64))).rejects.toThrow("does not match");
    await expect(fetchCloud("/api/robot-logs", "../secrets")).rejects.toThrow("not a team log id");

    vi.stubGlobal("fetch", respond(JSON.stringify({ error: "Team sign-in or a device token is required" }), { status: 401 }));
    await expect(listCloud("/api/robot-logs")).rejects.toBeInstanceOf(SignInError);
  });
});
