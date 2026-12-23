// @vitest-environment node
import { describe, expect, it } from "vitest";
import { LiveLog } from "../src/studio/core/live.ts";
import { PhoenixRecorder, phoenixAddress, phoenixDeviceName, phoenixValue } from "../src/studio/core/phoenix.ts";
// @ts-expect-error: a plain .mjs test helper
import { startFakePhoenix } from "../../scripts/fake-phoenix.mjs";

const until = async (test: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe("Phoenix Diagnostics", () => {
  it("names devices and values as AdvantageScope does", () => {
    const base = { CANbus: "rio", CANivoreDevName: "", IsPROApplication: true };
    expect(phoenixDeviceName({ ...base, Model: "Talon FX", Name: "Talon FX (Device ID 3)", ID: 3 })).toBe("TalonFX-3");
    expect(phoenixDeviceName({ ...base, Model: "CANcoder", Name: "Front Left", ID: 7, CANivoreDevName: "drive" })).toBe("CANivore-drive/CANcoder-Front Left");
    expect(phoenixValue("ControlMode", 3)).toEqual({ type: "string", value: "DutyCycleOut" });
    expect(phoenixValue("Velocity", 12.5)).toEqual({ type: "double", value: 12.5 });
    expect(phoenixAddress("3256")).toBe("10.32.56.2:1250");
    expect(phoenixAddress("localhost:1300")).toBe("127.0.0.1:1300");
  });

  it("records every Phoenix 6 signal in logging mode and only wanted ones in low bandwidth", async () => {
    const server = await startFakePhoenix({ port: 0 });
    const log = new LiveLog("Live");
    const states: string[] = [];
    const rec = new PhoenixRecorder({ address: `localhost:${server.port}`, log, onState: (s) => states.push(s), mode: "lowBandwidth" });
    const snap = () => log.snapshot(undefined, { keepEmpty: true });
    const count = (name: string) => snap().entries.find((e) => e.name === name)?.count ?? 0;
    try {
      await until(() => snap().entries.some((e) => e.name === "Phoenix6/CANivore-drive/CANcoder-Front Left/AbsolutePosition"));
      expect(states).toContain("connected");
      // The Phoenix 5 device is skipped.
      expect(snap().entries.some((e) => /SRX/.test(e.name))).toBe(false);
      const velocity = snap().entries.find((e) => e.name === "Phoenix6/TalonFX-3/Velocity")!;
      expect(JSON.parse(velocity.metadata)).toEqual({ units: "rotations per second", description: "Velocity of the device" });
      await new Promise((r) => setTimeout(r, 300));
      expect(count("Phoenix6/TalonFX-3/Velocity")).toBe(0);

      rec.setWanted(["Phoenix6/TalonFX-3/Velocity", "Phoenix6/TalonFX-3/ControlMode"]);
      await until(() => count("Phoenix6/TalonFX-3/Velocity") > 10 && count("Phoenix6/TalonFX-3/ControlMode") > 10);
      expect(count("Phoenix6/TalonFX-3/SupplyCurrent")).toBe(0);
      const s = snap();
      const series = s.numbers(s.entries.find((e) => e.name === "Phoenix6/TalonFX-3/Velocity")!.key)!;
      // No point twice, times always forward, from about zero.
      for (let i = 1; i < series.t.length; i++) expect(series.t[i]).toBeGreaterThan(series.t[i - 1]);
      expect(series.t[0]).toBeLessThan(3);
      const mode = s.entries.find((e) => e.name === "Phoenix6/TalonFX-3/ControlMode")!.key;
      expect(["NeutralOut", "DutyCycleOut"]).toContain(String(s.valueAt(mode, series.t[series.t.length - 1])));

      rec.setMode("logging");
      await until(() => count("Phoenix6/TalonFX-3/SupplyCurrent") > 5 && count("Phoenix6/CANivore-drive/CANcoder-Front Left/AbsolutePosition") > 5);
    } finally {
      rec.close();
      await server.close();
    }
  }, 20000);

  it("goes on recording, in order, after the robot reboots and its clock starts over", async () => {
    let clock = 500;
    let value = 1;
    const ok = { GeneralReturn: { Error: 0, ErrorMessage: "" } };
    const transport = async (_address: string, query: string) => {
      const action = new URLSearchParams(query).get("action");
      if (action === "getdevices") return { ...ok, DeviceArray: [{ Model: "Talon FX", Name: "Talon FX (Device ID 3)", ID: 3, CANbus: "rio", CANivoreDevName: "", IsPROApplication: true }] };
      if (action === "getsignals") return { ...ok, Signals: [{ Id: 1, Name: "Velocity", Summary: "", Units: "rps" }] };
      clock += 0.05;
      return { ...ok, Points: [{ Ordinal: 0, Timestamp: clock, Signals: { 1: value } }] };
    };
    const log = new LiveLog("Live");
    const rec = new PhoenixRecorder({ address: "sim", log, onState: () => {}, transport: transport as never, mode: "logging" });
    const series = () => log.snapshot().numbers("Phoenix6/TalonFX-3/Velocity");
    try {
      await until(() => (series()?.v.length ?? 0) > 3);
      clock = 2;
      value = 2;
      await until(() => series()!.v.filter((v) => v === 2).length > 3);
      const { t } = series()!;
      for (let i = 1; i < t.length; i++) expect(t[i]).toBeGreaterThan(t[i - 1]);
      expect(Math.abs(t[t.length - 1] - rec.serverNow()!)).toBeLessThan(1);
    } finally {
      rec.close();
    }
  }, 20000);
});
