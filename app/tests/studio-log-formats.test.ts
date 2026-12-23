// @vitest-environment node
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { indexWPILog } from "../src/studio/core/wpilog.ts";
import { LogData } from "../src/studio/core/source.ts";
import { convertDSLog, cleanEventText } from "../src/studio/core/dslog.ts";
import { convertCSV } from "../src/studio/core/csvlog.ts";
import { convertRLOG } from "../src/studio/core/rlog.ts";
import { convertREVLOG } from "../src/studio/core/revlog.ts";
import { chooseLogFiles, detectFormat, toWPILog } from "../src/studio/core/convert.ts";
import { ctreDSLog, dsEvents, revDSLog, revlogV2, rlogRevision1, rlogRevision2 } from "./logFormatFixtures.ts";

const fixture = (name: string) => {
  const b = readFileSync(new URL(`./fixtures/dslog/${name}`, import.meta.url));
  return new Uint8Array(name.endsWith(".gz") ? gunzipSync(b) : b);
};
const open = (buffer: ArrayBuffer, name = "converted") => new LogData(name, buffer, indexWPILog(buffer));
const text = (s: string) => new TextEncoder().encode(s);
/** Every value of an entry, as [seconds, value]. */
const series = (log: LogData, key: string) => Array.from(log.times(key), (t, i) => [t, log.decode(key, i)]);

const DSLOG_FIELDS = [
  "/DSLog/BatteryVoltage",
  "/DSLog/CANUtilization",
  "/DSLog/CPUUtilization",
  "/DSLog/PacketLoss",
  "/DSLog/PowerDistributionCurrents",
  "/DSLog/Status/Brownout",
  "/DSLog/Status/DSDisabled",
  "/DSLog/Status/DSTeleop",
  "/DSLog/Status/RobotAuto",
  "/DSLog/Status/RobotDisabled",
  "/DSLog/Status/RobotTeleop",
  "/DSLog/Status/Watchdog",
  "/DSLog/TripTimeMS",
];

describe("Driver Station logs", () => {
  // A real 2022 log pair (REV PDH) with AdvantageScope's own decoder output for it (fixtures/dslog).
  const reference = JSON.parse(readFileSync(new URL("./fixtures/dslog/advantagescope-reference.json", import.meta.url), "utf8"));
  const dslog = fixture("2022_02_27_151759.dslog.gz");
  const dsevents = fixture("2022_02_27_151759.dsevents.gz");

  it("reads a .dslog with AdvantageScope's field names and values", () => {
    const log = open(convertDSLog(dslog, null));
    expect(log.entries.map((e) => e.name)).toEqual(DSLOG_FIELDS);
    expect(log.entry("/DSLog/PowerDistributionCurrents")?.type).toBe("double[]");
    expect(log.entry("/DSLog/Status/Brownout")?.type).toBe("boolean");
    expect(log.end).toBeCloseTo((reference.cycles - 1) * 0.02, 6);
    const fields: [string, string][] = [
      ["tripTimeMs", "/DSLog/TripTimeMS"],
      ["packetLoss", "/DSLog/PacketLoss"],
      ["batteryVolts", "/DSLog/BatteryVoltage"],
      ["cpuUtilization", "/DSLog/CPUUtilization"],
      ["canUtilization", "/DSLog/CANUtilization"],
      ["brownout", "/DSLog/Status/Brownout"],
      ["watchdog", "/DSLog/Status/Watchdog"],
      ["dsTeleop", "/DSLog/Status/DSTeleop"],
      ["dsDisabled", "/DSLog/Status/DSDisabled"],
      ["robotTeleop", "/DSLog/Status/RobotTeleop"],
      ["robotAuto", "/DSLog/Status/RobotAuto"],
      ["robotDisabled", "/DSLog/Status/RobotDisabled"],
      ["powerDistributionCurrents", "/DSLog/PowerDistributionCurrents"],
    ];
    for (const sample of reference.dslog) {
      const t = sample.i * 0.02 + 1e-6;
      for (const [field, key] of fields) {
        const value = log.valueAt(key, t);
        if (typeof sample[field] === "number") expect(value, `${key} @ cycle ${sample.i}`).toBeCloseTo(sample[field], 9);
        else expect(value, `${key} @ cycle ${sample.i}`).toEqual(sample[field]);
      }
    }
    // Values that hold still are stored once.
    expect(log.entry("/DSLog/Status/Brownout")!.count).toBeLessThan(10);
  });

  it("reads a .dsevents with tags removed, timed from the file's start", () => {
    const log = open(convertDSLog(null, dsevents));
    expect(log.entries.map((e) => e.name)).toEqual(["/DSEvents"]);
    expect(log.entry("/DSEvents")!.count).toBe(reference.events);
    const all = series(log, "/DSEvents");
    for (const sample of reference.eventSamples) {
      expect(all[sample.j][0]).toBeCloseTo(sample.timestamp, 5);
      expect(all[sample.j][1]).toBe(sample.text);
    }
  });

  it("merges a .dslog and .dsevents opened together, and records the start time", () => {
    const { buffer, format } = toWPILog([
      { name: "2022_02_27 15_17_59 Sun.dsevents", bytes: dsevents },
      { name: "2022_02_27 15_17_59 Sun.dslog", bytes: dslog },
    ]);
    expect(format).toBe("dsevents");
    const index = indexWPILog(buffer);
    expect(index.entries.map((e) => e.name)).toEqual([...DSLOG_FIELDS, "/DSEvents"].sort());
    expect(index.header).toMatch(/^Driver Station log \(\.dslog \+ \.dsevents\), started 2022-02-27T/);
  });

  it("reads CTRE PDP currents as AdvantageScope does", () => {
    // Expected values: AdvantageScope's DSLogReader run on the same bytes.
    const expected = [
      { trip: 10, loss: 0.08, v: 12.5, robotDisabled: false, pd: [1.375, 9.5, 20.625, 15.625, 24.5, 23.25, 6.375, 10.75, 4.875, 3.75, 29.5, 16.5, 11.375, 12, 21.25, 23.875] },
      { trip: 10.5, loss: 0.08, v: 12.50390625, robotDisabled: true, pd: [2, 17.625, 30.625, 18.125, 25.125, 31.375, 7, 18.875, 15, 6.25, 30.125, 24.625, 12, 20.125, 31.25, 26.375] },
      { trip: 11, loss: 0.08, v: 12.5078125, robotDisabled: false, pd: [2.625, 25.75, 8.625, 20.75, 25.75, 7.5, 7.625, 27, 25, 8.75, 30.75, 0.75, 12.625, 28.25, 9.25, 28.875] },
    ];
    const log = open(convertDSLog(ctreDSLog(3), null));
    expected.forEach((e, i) => {
      const t = i * 0.02 + 1e-6;
      expect(log.valueAt("/DSLog/TripTimeMS", t)).toBe(e.trip);
      expect(log.valueAt("/DSLog/PacketLoss", t)).toBeCloseTo(e.loss, 12);
      expect(log.valueAt("/DSLog/BatteryVoltage", t)).toBe(e.v);
      expect(log.valueAt("/DSLog/CPUUtilization", t)).toBe(0.5);
      expect(log.valueAt("/DSLog/CANUtilization", t)).toBe(0.3);
      expect(log.valueAt("/DSLog/Status/RobotDisabled", t)).toBe(e.robotDisabled);
      expect(log.valueAt("/DSLog/PowerDistributionCurrents", t)).toEqual(e.pd);
    });
  });

  it("reads a log with no power distribution data and stops cleanly at a cut-off record", () => {
    const log = open(convertDSLog(fixture("2022_02_28_214943.dslog"), null));
    expect(log.entry("/DSLog/BatteryVoltage")!.count).toBeGreaterThan(0);
    expect(log.valueAt("/DSLog/PowerDistributionCurrents", 0)).toEqual([]);
    const cut = ctreDSLog(3).slice(0, -10);
    expect(open(convertDSLog(cut, null)).entry("/DSLog/TripTimeMS")!.count).toBe(2);
  });

  it("strips the Driver Station's tags from event text", () => {
    expect(cleanEventText("<TagVersion>1 <time> 00:12.345 <message> Robot ready <details> all good")).toBe("Robot ready all good");
    const log = open(convertDSLog(null, dsEvents([[1.5, "<TagVersion>1 <time>01.5 <message> Hello"]])));
    expect(series(log, "/DSEvents")).toEqual([[1.5, "Hello"]]);
  });

  it("rejects other versions with a clear message", () => {
    const v3 = ctreDSLog(1);
    v3[3] = 3;
    expect(() => convertDSLog(v3, null)).toThrow(/version 3; Studio reads Driver Station logs of version 4/);
  });

  it("converts a 10 MB .dslog in well under a second", () => {
    const big = revDSLog(Math.ceil((10 * 1024 * 1024) / 47));
    expect(big.length).toBeGreaterThan(10 * 1024 * 1024);
    const started = performance.now();
    const index = indexWPILog(convertDSLog(big, null));
    const ms = performance.now() - started;
    expect(index.entries.find((e) => e.name === "/DSLog/TripTimeMS")!.count).toBe(Math.ceil((10 * 1024 * 1024) / 47));
    expect(ms).toBeLessThan(1000);
  });
});

describe("CSV logs", () => {
  it("reads AdvantageScope's table format", () => {
    const csv = [
      "Timestamp,/Drive/Speed,/Drive/Enabled,/Drive/Mode,/Drive/Modules,/Drive/Raw,/Drive/Names",
      '0.0,1.5,true,"Idle",[1; 2; 3],(empty),["a"; "b"]',
      '0.02,1.5,true,"Idle",[1; 2; 3],0a-ff,["a"; "b"]',
      '0.04,2.25,false,"Auto",[],0a-ff,["a"; "b"]',
    ].join("\n");
    const log = open(convertCSV(text(csv)));
    expect(log.entries.map((e) => [e.name, e.type])).toEqual([
      ["/Drive/Enabled", "boolean"],
      ["/Drive/Mode", "string"],
      ["/Drive/Modules", "double[]"],
      ["/Drive/Names", "string[]"],
      ["/Drive/Raw", "raw"],
      ["/Drive/Speed", "double"],
    ]);
    expect(series(log, "/Drive/Speed")).toEqual([
      [0, 1.5],
      [0.04, 2.25],
    ]);
    expect(series(log, "/Drive/Mode")).toEqual([
      [0, "Idle"],
      [0.04, "Auto"],
    ]);
    expect(series(log, "/Drive/Modules")).toEqual([
      [0, [1, 2, 3]],
      [0.04, []],
    ]);
    expect(series(log, "/Drive/Names")).toEqual([[0, ["a", "b"]]]);
    expect(series(log, "/Drive/Raw")).toEqual([
      [0, new Uint8Array()],
      [0.02, Uint8Array.of(0x0a, 0xff)],
    ]);
  });

  it("reads the list format, sorted by time, with objects split into fields", () => {
    const csv = ["Timestamp,Key,Value", "0.5,/Arm/Angle,0.25", '0.1,/Arm/State,{"goal": 2, "ok": true}', "0.3,/Arm/Angle,0.2", "0.4,/Arm/Note,hello, world"].join("\r\n");
    const log = open(convertCSV(text(csv)));
    expect(series(log, "/Arm/Angle")).toEqual([
      [0.3, 0.2],
      [0.5, 0.25],
    ]);
    expect(series(log, "/Arm/State/goal")).toEqual([[0.1, 2]]);
    expect(series(log, "/Arm/State/ok")).toEqual([[0.1, true]]);
    expect(series(log, "/Arm/Note")).toEqual([[0.4, "hello, world"]]);
  });

  it("skips empty cells and allows quoted cells", () => {
    const csv = 'timestamp,a,b\n1,,"x, y"\n2,3,\n';
    const log = open(convertCSV(text(csv)));
    expect(series(log, "a")).toEqual([[2, 3]]);
    expect(series(log, "b")).toEqual([[1, "x, y"]]);
  });

  it("explains a CSV it can't read", () => {
    expect(() => convertCSV(text("time,value\n1,2"))).toThrow(/first row must be "Timestamp,Key,Value"/);
    expect(() => convertCSV(text("Timestamp,a,b\n1,2"))).toThrow(/Row 2 of the CSV file has 2 columns; the header has 3/);
  });
});

describe("AdvantageKit RLOG", () => {
  it("reads revision 2: typed keys, big-endian values, structs and their schemas", () => {
    const log = open(convertRLOG(rlogRevision2()));
    expect(indexWPILog(convertRLOG(rlogRevision2())).schemas).toEqual({ Translation2d: "double x;double y" });
    expect(log.entries.map((e) => [e.name, e.type])).toEqual([
      ["/RealOutputs/Count", "int64"],
      ["/RealOutputs/Enabled", "boolean"],
      ["/RealOutputs/Flywheel/Velocity", "double"],
      ["/RealOutputs/Gain", "float"],
      ["/RealOutputs/Mode", "string"],
      ["/RealOutputs/Names", "string[]"],
      ["/RealOutputs/Setpoints", "double[]"],
      ["/RealOutputs/Target", "struct:Translation2d"],
    ]);
    expect(series(log, "/RealOutputs/Flywheel/Velocity")).toEqual([
      [0.02, 1234.5],
      [0.04, 1300],
    ]);
    expect(series(log, "/RealOutputs/Enabled")).toEqual([
      [0.02, true],
      [0.04, false],
    ]);
    expect(log.valueAt("/RealOutputs/Count", 1)).toBe(-7);
    expect(log.valueAt("/RealOutputs/Gain", 1)).toBe(0.5);
    expect(log.valueAt("/RealOutputs/Setpoints", 1)).toEqual([1.5, -2.25]);
    expect(log.valueAt("/RealOutputs/Names", 1)).toEqual(["fl", "right"]);
    expect(log.valueAt("/RealOutputs/Target", 1)).toEqual({ x: 3, y: 4 });
  });

  it("reads revision 1's fixed value types, with a null written as the key's empty value", () => {
    const log = open(convertRLOG(rlogRevision1()));
    expect(series(log, "/Drive/LeftVolts")).toEqual([
      [1, 11.25],
      [1.02, 0],
    ]);
    expect(log.valueAt("/Drive/Ticks", 2)).toBe(-42);
    expect(log.valueAt("/Drive/Brake", 2)).toBe(true);
    expect(series(log, "/Drive/State")).toEqual([
      [1, "Idle"],
      [1.02, "Drive"],
    ]);
    expect(log.valueAt("/Drive/Modules", 2)).toEqual([1, 2]);
    expect(log.valueAt("/Drive/Labels", 2)).toEqual(["a", "bc"]);
  });

  it("goes on after a damaged value in revision 1", () => {
    const bytes = rlogRevision1();
    // The type of "/Drive/Modules" in the first cycle becomes one RLOG doesn't have.
    const modules = bytes.findIndex((b, i) => b === 2 && bytes[i + 1] === 0 && bytes[i + 2] === 5 && bytes[i + 3] === 4);
    bytes[modules + 3] = 99;
    const log = open(convertRLOG(bytes));
    expect(series(log, "/Drive/State")).toEqual([
      [1, "Idle"],
      [1.02, "Drive"],
    ]);
  });

  it("keeps everything before a cut-off cycle", () => {
    const full = rlogRevision2();
    const log = open(convertRLOG(full.slice(0, full.length - 3)));
    expect(series(log, "/RealOutputs/Flywheel/Velocity")).toEqual([
      [0.02, 1234.5],
      [0.04, 1300],
    ]);
    expect(log.entry("/RealOutputs/Enabled")!.count).toBe(1);
  });
});

describe("REVLOG", () => {
  // Entry names, metadata and values match REV's own converter (@rev-robotics/revlog-converter 2.0.0) on this file.
  it("decodes SPARK status frames, firmware, robot state, match info and events", () => {
    const log = open(convertREVLOG(revlogV2()));
    const names = log.entries.map((e) => e.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "DS:controlWord/enabled",
        "DS:controlWord/robotMode",
        "DS:matchInfo/eventName",
        "DS:matchInfo/matchNumber",
        "DS:matchInfo/matchType",
        "REV/StatusLogger/Event",
        "REV/rio0/Spark-3/APPLIED_OUTPUT",
        "REV/rio0/Spark-3/CURRENT",
        "REV/rio0/Spark-3/FIRMWARE",
        "REV/rio0/Spark-3/MOTOR_TEMPERATURE",
        "REV/rio0/Spark-3/VOLTAGE",
        "REV/rio0/Spark-3/INVERTED",
      ]),
    );
    expect(names).toHaveLength(18);
    expect(log.entry("REV/rio0/Spark-3/CURRENT")!.metadata).toBe("A");
    expect(series(log, "REV/rio0/Spark-3/APPLIED_OUTPUT")).toEqual([
      [1.01, 0.49999114963225183],
      [1.03, -0.2500109866634113],
    ]);
    expect(series(log, "REV/rio0/Spark-3/CURRENT")).toEqual([
      [1.01, 9.999999999999991],
      [1.03, 39.999999999999964],
    ]);
    expect(series(log, "REV/rio0/Spark-3/MOTOR_TEMPERATURE")).toEqual([
      [1.01, 30],
      [1.03, 31],
    ]);
    expect(series(log, "REV/rio0/Spark-3/FIRMWARE")).toEqual([[1, "25.1.7"]]);
    expect(log.valueAt("DS:controlWord/enabled", 2)).toBe(true);
    expect(log.valueAt("DS:controlWord/robotMode", 2)).toBe("teleoperated");
    expect(log.valueAt("DS:matchInfo/eventName", 2)).toBe("CMP1");
    expect(log.valueAt("DS:matchInfo/matchNumber", 2)).toBe(14);
    expect(series(log, "REV/StatusLogger/Event")).toEqual([[1.04, "stopped: done"]]);
  });

  it("rejects a newer format and a file with no records", () => {
    const newer = revlogV2();
    newer[4 + 6] = 3; // header record payload: "REVLOG", major
    expect(() => convertREVLOG(newer)).toThrow(/format version 3\.0; Studio reads REVLOG formats up to 2\.x/);
    expect(() => convertREVLOG(new Uint8Array(0))).toThrow(/no records/);
  });
});

describe("format detection", () => {
  it("recognises formats by content and by extension", () => {
    const wpilog = new Uint8Array(convertCSV(text("Timestamp,a\n1,2")));
    expect(detectFormat("whatever.bin", wpilog)).toBe("wpilog");
    expect(detectFormat("x.dslog", ctreDSLog(1))).toBe("dslog");
    expect(detectFormat("no-extension", ctreDSLog(1))).toBe("dslog");
    expect(detectFormat("no-extension", dsEvents([[0, "<TagVersion>1 <message> hi"]]))).toBe("dsevents");
    expect(detectFormat("Log_24-03-01.rlog", rlogRevision2())).toBe("rlog");
    expect(detectFormat("unnamed", rlogRevision1())).toBe("rlog");
    expect(detectFormat("unnamed", revlogV2())).toBe("revlog");
    expect(detectFormat("export.CSV", text("Timestamp,a"))).toBe("csv");
    expect(detectFormat("unnamed", text("Timestamp,Key,Value"))).toBe("csv");
    expect(detectFormat("robot.hoot", new Uint8Array(100))).toBe("hoot");
    expect(detectFormat("x.wpilogxz", Uint8Array.of(0xfd, 0x37, 0x7a, 0x58, 0x5a, 0))).toBe("wpilogxz");
  });

  it("explains files it can't open", () => {
    expect(() => toWPILog([{ name: "rio.hoot", bytes: new Uint8Array(100) }])).toThrow(/rio\.hoot is a CTRE Hoot log.*owlet/);
    expect(() => toWPILog([{ name: "a.wpilogxz", bytes: Uint8Array.of(0xfd, 0x37, 0x7a, 0x58, 0x5a, 0) }])).toThrow(/xz-compressed WPILOG/);
    expect(() => toWPILog([{ name: "photo.png", bytes: Uint8Array.of(0x89, 0x50, 0x4e, 0x47) }])).toThrow(/can't tell what kind of log photo\.png is/);
  });

  it("pairs a .dslog with its .dsevents when both are picked", () => {
    expect(chooseLogFiles(["a.dslog", "b.dsevents", "a.dsevents"])).toEqual({ primary: 0, extra: [2] });
    expect(chooseLogFiles(["a.DSEVENTS", "z.dslog"])).toEqual({ primary: 0, extra: [1] });
    expect(chooseLogFiles(["match.wpilog", "a.dsevents"])).toEqual({ primary: 0, extra: [] });
    expect(chooseLogFiles(["a.dslog"])).toEqual({ primary: 0, extra: [] });
  });
});
