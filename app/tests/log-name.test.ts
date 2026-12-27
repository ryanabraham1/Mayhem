import { describe, expect, it } from "vitest";
import { parseLogName } from "../src/suite/logName";

const utc = new Date(Date.UTC(2026, 2, 14, 17, 20, 30));
const local = new Date(2026, 2, 14, 17, 20, 30);

describe("what a log's name says", () => {
  it.each([
    ["akit_26-03-14_17-20-30.wpilog", { time: local }],
    ["akit_26-03-14_17-20-30_casd_q12.wpilog", { time: local, event: "casd", match: "Qualification 12" }],
    ["Log_26-03-14_17-20-30_casd_e3_intake jam.wpilog", { time: local, event: "casd", match: "Playoff 3" }],
    ["FRC_20260314_172030.wpilog", { time: utc }],
    ["FRC_20260314_172030_CASD_Q12.wpilog", { time: utc, event: "CASD", match: "Qualification 12" }],
    ["WPILIB_20260314_172030_CASD_P2.3.wpilog", { time: utc, event: "CASD", match: "Practice 2" }],
    ["REV_20260314_172030_CASD_E7.revlog", { time: utc, event: "CASD", match: "Playoff 7" }],
    ["FIRST_DS_20260314_172030.123456_FMS_CASD_Q_12(2).wpilog", { time: utc, event: "CASD", match: "Qualification 12" }],
    ["FIRST_DS_TIMED_CASD_N_0_20260314_172030.wpilog", { time: utc, event: "CASD" }],
    ["CASD_Q12_rio_2026-03-14_17-20-30.hoot", { time: local, event: "CASD", match: "Qualification 12" }],
    ["rio_2026-03-14_17-20-30.hoot", { time: local }],
    // Clock not set yet, an impossible date, and a name someone typed.
    ["FRC_TBD_1a2b3c4d.wpilog", {}],
    ["FRC_20261399_172030.wpilog", {}],
    ["match_q12.wpilog", {}],
  ])("%s", (name, expected) => expect(parseLogName(name)).toEqual(expected));
});
