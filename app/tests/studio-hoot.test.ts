import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hideNonProNotice, hootToWPILog, nonProNoticeHidden, setHootConverter, useHootStatus } from "../src/studio/hoot";
import { askCtreLicense, convertHootOnDesktop, LICENSE_REQUIRED, useLicenseQuestion } from "../src/suite/studio/hoot";
import { indexWPILog } from "../src/studio/core/wpilog";
import { LogData } from "../src/studio/core/source";
import { toWPILog } from "../src/studio/core/convert";
// @ts-expect-error plain ES module without types
import { bridgeState, createBridge, fakeOwletWPILog } from "../../scripts/desktop-bridge.mjs";

/** The desktop app's commands, faked by the bridge as the browser tests use it. */
const desktop = vi.hoisted(() => ({ handle: null as null | ((cmd: string, args?: unknown) => Promise<unknown>) }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args?: unknown) => {
    const reply = await desktop.handle!(cmd, args instanceof Uint8Array ? { __raw: Buffer.from(args).toString("base64") } : args);
    if (cmd !== "hoot_output") return reply;
    const bytes = Buffer.from(reply as string, "base64");
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  },
}));

/** A Hoot log's first bytes: the compliancy byte sits at offset 70. */
function hootBytes(compliancy = 19, marker = "") {
  const bytes = new Uint8Array(128 + marker.length);
  bytes[70] = compliancy;
  bytes.set(new TextEncoder().encode(marker), 128);
  return bytes;
}
const wpilog = () => {
  const b = fakeOwletWPILog() as Uint8Array;
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

beforeEach(() => {
  localStorage.clear();
  setHootConverter(null);
  useHootStatus.setState({ log: null, nonPro: false, skippedBytes: 0 });
});

describe("Studio's Hoot conversion (studio/hoot.ts)", () => {
  it("passes every other log through untouched", async () => {
    const converter = vi.fn();
    setHootConverter(converter);
    const buffer = new Uint8Array([1, 2, 3]).buffer;
    expect(await hootToWPILog("match.wpilog", buffer)).toBe(buffer);
    expect(converter).not.toHaveBeenCalled();
  });

  it("without a host converter leaves the log to the worker, which says to use the desktop app", async () => {
    const buffer = hootBytes().buffer;
    expect(await hootToWPILog("rio.hoot", buffer)).toBe(buffer);
    expect(() => toWPILog([{ name: "rio.hoot", bytes: new Uint8Array(buffer) }])).toThrow(/rio\.hoot is a CTRE Hoot log.*desktop app/);
  });

  it("converts through the host and reports non-Pro devices and unreadable output", async () => {
    const out = wpilog();
    setHootConverter(async () => ({ buffer: out, allPro: false, skippedBytes: 2048 }));
    expect(await hootToWPILog("rio.hoot", hootBytes().buffer)).toBe(out);
    expect(useHootStatus.getState()).toEqual({ log: "rio.hoot", nonPro: true, skippedBytes: 2048 });

    // "Don't show again" is remembered, and the next non-Pro log shows no notice.
    hideNonProNotice();
    expect(nonProNoticeHidden()).toBe(true);
    expect(useHootStatus.getState().nonPro).toBe(false);
    await hootToWPILog("other.hoot", hootBytes().buffer);
    expect(useHootStatus.getState()).toMatchObject({ log: "other.hoot", nonPro: false });

    // Opening a WPILOG afterwards clears the Hoot status.
    await hootToWPILog("match.wpilog", out);
    expect(useHootStatus.getState().log).toBeNull();
  });

  it("an unknown licensing answer (owlet couldn't check) shows no notice", async () => {
    setHootConverter(async () => ({ buffer: wpilog(), allPro: null, skippedBytes: 0 }));
    await hootToWPILog("rio.hoot", hootBytes().buffer);
    expect(useHootStatus.getState().nonPro).toBe(false);
  });
});

describe("CTRE's license (suite/studio/hoot.tsx)", () => {
  let dataDir = "";
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "mayhem-hoot-license-"));
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  it("shares one question between Hoot logs opened together", async () => {
    const first = askCtreLicense();
    expect(askCtreLicense()).toBe(first);
    useLicenseQuestion.getState().answer!(true);
    expect(await first).toBe(true);
    expect(useLicenseQuestion.getState().pending).toBeNull();
  });

  it("converts only after the person agrees, which the desktop app records", async () => {
    const state = bridgeState(process.cwd(), dataDir);
    desktop.handle = createBridge(state);
    const log = { name: "sim.hoot", buffer: hootBytes(19, "NONPRO").buffer };

    const declined = convertHootOnDesktop(log);
    await vi.waitFor(() => expect(useLicenseQuestion.getState().answer).not.toBeNull());
    useLicenseQuestion.getState().answer!(false);
    await expect(declined).rejects.toThrow(LICENSE_REQUIRED);
    expect(state.hoot.licenseAccepted).toBe(false);
    expect(state.hoot.conversions).toHaveLength(0);
    // The desktop app refuses by itself too.
    await expect(desktop.handle("hoot_convert", { path: "x.hoot" })).rejects.toThrow(LICENSE_REQUIRED);

    const agreed = convertHootOnDesktop(log);
    await vi.waitFor(() => expect(useLicenseQuestion.getState().answer).not.toBeNull());
    useLicenseQuestion.getState().answer!(true);
    const converted = await agreed;
    expect(state.hoot.licenseAccepted).toBe(true);
    expect(converted).toMatchObject({ allPro: false, skippedBytes: 0 });
    expect(indexWPILog(converted.buffer).entries.length).toBeGreaterThan(0);

    // Not asked again.
    await convertHootOnDesktop({ name: "qual.hoot", buffer: hootBytes(19, "DAMAGED").buffer }).then((c) => expect(c.skippedBytes).toBeGreaterThan(0));
    expect(useLicenseQuestion.getState().answer).toBeNull();
    expect(state.hoot.conversions).toHaveLength(2);
  });
});

describe("the desktop bridge's fake owlet", () => {
  let dataDir = "";
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "mayhem-hoot-test-"));
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));
  const raw = (bytes: Uint8Array) => ({ __raw: Buffer.from(bytes).toString("base64") });

  it("downloads the build for the log's compliancy once and writes a WPILOG of Phoenix 6 signals", async () => {
    const state = bridgeState(process.cwd(), dataDir);
    const handle = createBridge(state);
    state.hoot.licenseAccepted = true;
    const result = await handle("hoot_convert", raw(hootBytes(19)));
    expect(result).toMatchObject({ skippedBytes: 0, allPro: true });
    expect(state.hoot.downloads).toEqual(["owlet-26.3.0-C19"]);
    await handle("hoot_convert", raw(hootBytes(19, "NONPRO"))).then((r: { allPro: boolean }) => expect(r).toMatchObject({ allPro: false }));
    expect(state.hoot.downloads).toHaveLength(1);

    const bytes = Buffer.from(await handle("hoot_output", { id: result.id }), "base64");
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const log = new LogData("sim.hoot", buffer, indexWPILog(buffer));
    expect(log.entries.map((e) => e.name)).toEqual(expect.arrayContaining(["Phoenix6/TalonFX-1/DutyCycle", "Phoenix6/Pigeon2-1/Yaw", "Phoenix6/TalonFX-1/RobotEnable"]));
    await expect(handle("hoot_output", { id: result.id })).rejects.toThrow(/gone/);
  });

  it("refuses logs that are too old, too short or that no build decodes", async () => {
    const state = bridgeState(process.cwd(), dataDir);
    state.hoot.licenseAccepted = true;
    const handle = createBridge(state);
    await expect(handle("hoot_convert", raw(hootBytes(5)))).rejects.toThrow(/too old.*Phoenix 2024/);
    await expect(handle("hoot_convert", raw(new Uint8Array(20)))).rejects.toThrow(/too short/);
    await expect(handle("hoot_convert", raw(hootBytes(99)))).rejects.toThrow(/compliancy 99/);
    await expect(handle("hoot_convert", raw(hootBytes(19, "BADHOOT")))).rejects.toThrow(/could not convert/);
  });
});
