import { afterEach, describe, expect, it } from "vitest";
import { LiveLog, encodeValue } from "../src/studio/core/live.ts";
import { components, findAutoEnd, glyphBoxes, otsu, shows3, shows4, type Gray } from "../src/studio/video/timerOcr.ts";
import { offsetFor } from "../src/studio/video/autoSync.ts";
import { describeMatch, firstDisable, getElimMatchString, getMatchInfo, MatchType, PlayoffType, tbaMatchKey, tbaMatchVideos, yearOf } from "../src/studio/video/tba.ts";
import { arrangeModules, describeArrangement, frameBox, normalizedSpeed, SWERVE_ARRANGEMENTS } from "../src/studio/core/swerve.ts";
import { moduleStates, chassisSpeeds } from "../src/studio/core/geometry.ts";
import { inside, placePoint, pointColor, pointSets } from "../src/studio/core/points.ts";
import { metadataColumns, metadataRows } from "../src/studio/core/metadata.ts";
import { popoutTarget, popoutUrl } from "../src/studio/popout.ts";
import { useStudio } from "../src/studio/store.ts";
import { NEW_VIEW_KEYS, shortcutList } from "../src/studio/shortcuts.ts";
import type { PaneSignal } from "../src/studio/core/layout.ts";

const us = (s: number) => Math.round(s * 1e6);

/** A 30 s qualification match log: enabled 2–17 s (auto) and 20–28 s, with FMS match info and the clock. */
function matchLog() {
  const log = new LiveLog("q12.wpilog");
  const enabled = log.entry("/DriverStation/Enabled", "boolean");
  const auto = log.entry("/DriverStation/Autonomous", "boolean");
  const event = log.entry("/DriverStation/EventName", "string");
  const type = log.entry("/DriverStation/MatchType", "int64");
  const number = log.entry("/DriverStation/MatchNumber", "int64");
  const clock = log.entry("/SystemStats/EpochTimeMicros", "int64");
  for (let i = 0; i <= 300; i++) {
    const s = i / 10;
    if (i % 10 === 0) {
      log.append(enabled, us(s), encodeValue("boolean", (s >= 2 && s < 17) || (s >= 20 && s < 28))!);
      log.append(auto, us(s), encodeValue("boolean", s < 18)!);
      log.append(event, us(s), encodeValue("string", "MNDU")!);
      log.append(type, us(s), encodeValue("int64", 2)!);
      log.append(number, us(s), encodeValue("int64", 12)!);
      log.append(clock, us(s), encodeValue("int64", Date.UTC(2025, 2, 8) * 1000 + s * 1e6)!);
    }
  }
  return log.snapshot();
}

describe("video sync from the score overlay", () => {
  it("finds auto's end from the timer going 0:04 → 0:03, to a fraction of a frame", async () => {
    // Box 4 shows the auto countdown starting at 5 s: 0:03 first shows at 17.25 s, so auto ends at 20.25 s.
    const read = async (t: number) => {
      const remaining = t < 5 ? 15 : Math.ceil(20.25 - t);
      return ["", "", "", "", `0${Math.max(0, remaining)}`.slice(-2).padStart(3, "0"), "", "", ""];
    };
    const seen: number[] = [];
    const end = await findAutoEnd(read, 60, { onProgress: (p) => seen.push(p.searched) });
    expect(end).not.toBeNull();
    expect(Math.abs(end! - 20.25)).toBeLessThan(1 / 60);
    expect(seen.at(-1)).toBe(18); // stopped searching once it found the countdown
  });

  it("gives up without a countdown, and stops when cancelled", async () => {
    expect(await findAutoEnd(async () => ["2:15", "", "", "", "", "", "", ""], 20)).toBeNull();
    const signal = { cancelled: false };
    let reads = 0;
    const stopped = findAutoEnd(async () => (++reads === 3 && (signal.cancelled = true), ["0:15"]), 60, { signal });
    expect(await stopped).toBeNull();
    expect(reads).toBe(3);
  });

  it("tells 0:04 from 0:03 and lines the video up with the log", () => {
    expect(shows4("004")).toBe(true);
    expect(shows3("0:03")).toBe(true);
    expect(shows3("004")).toBe(false);
    // Auto ends 21 s into the video and 17 s into a log starting at 0.5 s: the log starts 4.5 s into the video.
    expect(offsetFor(21, 17, 0.5)).toBeCloseTo(4.5);
  });

  it("splits a thresholded timer box into its digits", () => {
    // Two 6×10 zeros on a 20×14 dark box, with a stray speck that is no digit.
    const w = 20,
      h = 14;
    const px = new Uint8Array(w * h);
    const block = (x0: number) => {
      // A "0": a ring two pixels thick.
      for (let y = 2; y < 12; y++) for (let x = x0; x < x0 + 6; x++) if (y < 4 || y > 9 || x < x0 + 2 || x > x0 + 3) px[y * w + x] = 230;
    };
    block(2);
    block(11);
    px[0] = 230;
    const g: Gray = { w, h, px };
    const threshold = otsu(g);
    expect(threshold).toBeGreaterThanOrEqual(0);
    expect(threshold).toBeLessThan(230);
    const mask = new Uint8Array(w * h).map((_, i) => (px[i] > threshold ? 1 : 0));
    const { boxes } = components(mask, w, h);
    expect(boxes.length).toBe(3);
    expect(glyphBoxes(boxes, h).map((b) => b.x0)).toEqual([2, 11]);
  });
});

describe("The Blue Alliance match videos", () => {
  it("reads the match from the log and the year from its clock", () => {
    const log = matchLog();
    const info = getMatchInfo(log)!;
    expect(info).toEqual({ year: 2025, event: "MNDU", matchType: MatchType.Qualification, matchNumber: 12 });
    expect(describeMatch(info)).toBe("2025 MNDU Qualification 12");
    expect(firstDisable(log)).toBeCloseTo(17);
    expect(yearOf(Date.UTC(2024, 0, 1))).toBe(2024); // ms
    expect(yearOf(Date.UTC(2024, 0, 1) / 1000)).toBe(2024); // s
    expect(yearOf(Date.UTC(2024, 0, 1) * 1000)).toBe(2024); // µs
    expect(yearOf(12)).toBeNull(); // a robot clock that never synced
  });

  it("finds the TBA match key and its YouTube videos", async () => {
    const asked: string[] = [];
    const tba: Record<string, unknown> = {
      "events/2025": [
        { key: "2025mnmi", first_event_code: "MNMI" },
        { key: "2025mndu", first_event_code: "mndu" },
      ],
      "event/2025mndu": { playoff_type: PlayoffType.DOUBLE_ELIM_8_TEAM },
      "match/2025mndu_qm12": { videos: [{ type: "youtube", key: "RLInhqDpIXI" }, { type: "tba", key: "x" }, { type: "youtube", key: "hsapO3lE2O8?t=3" }] },
    };
    const get = async (path: string) => (asked.push(path), tba[path]);
    const key = await tbaMatchKey({ year: 2025, event: "MNDU", matchType: MatchType.Qualification, matchNumber: 12 }, get);
    expect(key).toBe("2025mndu_qm12");
    expect(await tbaMatchVideos(key, get)).toEqual(["RLInhqDpIXI", "hsapO3lE2O8"]);
    expect(await tbaMatchKey({ year: 2025, event: "MNDU", matchType: MatchType.Elimination, matchNumber: 14 }, get)).toBe("2025mndu_f1m1");
    expect(asked).toContain("event/2025mndu");
    await expect(tbaMatchKey({ year: 2025, event: "NOPE", matchType: MatchType.Qualification, matchNumber: 1 }, get)).rejects.toThrow(/no 2025 event/);
  });

  it("names playoff matches as AdvantageScope does", () => {
    expect(getElimMatchString(PlayoffType.DOUBLE_ELIM_8_TEAM, 1)).toBe("sf1m1");
    expect(getElimMatchString(PlayoffType.DOUBLE_ELIM_8_TEAM, 13)).toBe("sf13m1");
    expect(getElimMatchString(PlayoffType.DOUBLE_ELIM_8_TEAM, 16)).toBe("f1m3");
    expect(getElimMatchString(PlayoffType.BRACKET_8_TEAM, 1)).toBe("qf1m1");
  });
});

describe("swerve options", () => {
  const modules = [0, 1, 2, 3].map((i) => ({ speed: i, angle: 0 }));
  it("puts each module at the corner its arrangement says", () => {
    expect(arrangeModules(modules).map((m) => m.speed)).toEqual([0, 1, 2, 3]);
    expect(arrangeModules(modules, "1,0,3,2").map((m) => m.speed)).toEqual([1, 0, 3, 2]);
    expect(arrangeModules(modules, "0,3,1,2").map((m) => m.speed)).toEqual([0, 3, 1, 2]);
    expect(arrangeModules(modules.slice(0, 3), "1,0,3,2")).toHaveLength(3); // only four modules are rearranged
    expect(arrangeModules(modules, "9,9,9,9").map((m) => m.speed)).toEqual([0, 1, 2, 3]);
    expect(SWERVE_ARRANGEMENTS).toHaveLength(6);
    expect(describeArrangement("3,0,2,1")).toBe("FL=3 FR=0 BL=2 BR=1");
  });

  it("sizes the frame from the robot and scales vectors to max speed", () => {
    expect(frameBox(0.65, 0.65, 100)).toEqual({ length: 100, width: 100 });
    expect(frameBox(0.8, 0.4, 100)).toEqual({ length: 100, width: 50 }); // long robot: narrow frame
    expect(frameBox(0.4, 0.8, 100)).toEqual({ length: 50, width: 100 }); // wide robot: short frame
    expect(normalizedSpeed(2.25, 4.5)).toBe(0.5);
    expect(normalizedSpeed(-9, 4.5)).toBe(-1);
  });

  it("reads 2027's SwerveModuleVelocity and ChassisVelocities", () => {
    expect(moduleStates([{ velocity: 2, angle: { value: 0.5 } }])).toEqual([{ speed: 2, angle: 0.5 }]);
    expect(chassisSpeeds({ vx: 1, vy: 2, omega: 3 })).toEqual({ vx: 1, vy: 2, omega: 3 });
  });
});

describe("points options", () => {
  function pointsLog() {
    const log = new LiveLog("points.wpilog");
    const corners = log.entry("/Vision/Corners", "double[]");
    const xs = log.entry("/Vision/X", "double[]");
    const ys = log.entry("/Vision/Y", "double[]");
    log.append(corners, 0, encodeValue("double[]", [10, 20, 30, 40])!);
    log.append(xs, 0, encodeValue("double[]", [1, 2, 3])!);
    log.append(ys, 0, encodeValue("double[]", [7, 8])!);
    return log.snapshot();
  }

  it("pairs an x-only signal with the y-only signal after it", () => {
    const log = pointsLog();
    const signals: PaneSignal[] = [
      { id: "/Vision/Corners", options: { shape: "cross", size: "large", groupSize: 2 } },
      { id: "/Vision/X", options: { component: "x" } },
      { id: "/Vision/Y", options: { component: "y" } },
    ];
    const sets = pointSets(log, signals, 0);
    expect(sets).toHaveLength(2);
    expect(sets[0]).toMatchObject({ points: [[10, 20], [30, 40]], shape: "cross", size: "large", groupSize: 2 });
    expect(sets[1].points).toEqual([[1, 7], [2, 8], [3, 0]]);
    expect(sets[1].shape).toBe("plus");
    // A lone y signal: x is 0.
    expect(pointSets(log, [signals[2]], 0)[0].points).toEqual([[0, 7], [0, 8]]);
  });

  it("places points by orientation and origin, hides those off the image, and colors groups", () => {
    expect(placePoint([10, 20], "xr,yd", "ul", 960, 720)).toEqual([10, 20]);
    expect(placePoint([10, 20], "xr,yu", "ll", 960, 720)).toEqual([10, 700]);
    expect(placePoint([10, 20], "xu,yl", "lr", 960, 720)).toEqual([940, 710]);
    expect(placePoint([0, 0], "xr,yd", "c", 960, 720)).toEqual([480, 360]);
    expect(placePoint([5, 5], "xr,yd", "ur", 960, 720)).toEqual([965, 5]);
    expect(inside([965, 5], 960, 720)).toBe(false);
    expect(inside([960, 720], 960, 720)).toBe(true);
    const palette = ["a", "b", "c"];
    expect([0, 1, 2, 3, 4].map((i) => pointColor(i, 2, palette, "own"))).toEqual(["a", "a", "b", "b", "c"]);
    expect(pointColor(4, 0, palette, "own")).toBe("own");
  });
});

describe("metadata", () => {
  it("puts real and replay values side by side", () => {
    const log = new LiveLog("replay.wpilog");
    const put = (name: string, value: string) => log.append(log.entry(name, "string"), 0, encodeValue("string", value)!);
    put("/RealMetadata/GitSHA", "abc123");
    put("/ReplayMetadata/GitSHA", "def456");
    put("/RealMetadata/BuildDate", "2025-03-08");
    put("/ReplayMetadata/RobotName", "Dozer");
    put("NT:/AdvantageKit/RealMetadata/Project", "Robot2025");
    const rows = metadataRows(log.snapshot());
    expect(rows).toEqual([
      { key: "BuildDate", generic: null, real: "2025-03-08", replay: null },
      { key: "GitSHA", generic: null, real: "abc123", replay: "def456" },
      { key: "Project", generic: null, real: "Robot2025", replay: null },
      { key: "RobotName", generic: null, real: null, replay: "Dozer" },
    ]);
    expect(metadataColumns(rows)).toEqual(["real", "replay"]);
  });

  it("keeps plain metadata and build constants in one value column", () => {
    const log = new LiveLog("plain.wpilog");
    log.append(log.entry("/Metadata/Team", "string"), 0, encodeValue("string", "3256")!);
    log.append(log.entry("BuildConstants/GIT_BRANCH", "string"), 0, encodeValue("string", "main")!);
    const rows = metadataRows(log.snapshot());
    expect(rows.map((r) => [r.key, r.generic])).toEqual([
      ["BuildConstants/GIT_BRANCH", "main"],
      ["Team", "3256"],
    ]);
    expect(metadataColumns(rows)).toEqual(["generic"]);
  });
});

describe("timeline navigation", () => {
  afterEach(() => useStudio.setState({ log: null, selection: null, loop: false }));
  const open = () => {
    const log = matchLog();
    useStudio.setState({ log, status: "ready", time: log.start, range: [log.start, log.end], selection: null });
    return log;
  };

  it("zooms to when the robot was enabled, to a selection, and around a point", () => {
    const log = open();
    expect(useStudio.getState().zoomEnabled()).toBe(true);
    const [a, b] = useStudio.getState().range;
    expect(a - log.start).toBeCloseTo(2);
    expect(b - log.start).toBeCloseTo(28);
    expect(useStudio.getState().zoomSelection()).toBe(false);
    useStudio.setState({ selection: [log.start + 5, log.start + 9] });
    expect(useStudio.getState().zoomSelection()).toBe(true);
    expect(useStudio.getState().range).toEqual([log.start + 5, log.start + 9]);
    useStudio.getState().zoomAround(log.start + 6, 0.5);
    const [c, d] = useStudio.getState().range;
    expect(c - log.start).toBeCloseTo(5.5);
    expect(d - log.start).toBeCloseTo(7.5);
  });

  it("turns looping on and off", () => {
    open();
    useStudio.getState().setLoop(true);
    expect(useStudio.getState().loop).toBe(true);
    useStudio.getState().setLoop(false);
    expect(useStudio.getState().loop).toBe(false);
  });

  it("moves a dashboard tab", () => {
    const s = useStudio.getState();
    const first = s.newDashboard("First").id;
    const second = s.newDashboard("Second").id;
    const ids = () => useStudio.getState().workspace.dashboards.map((d) => d.id);
    const at = ids().indexOf(second);
    useStudio.getState().moveDashboard(second, 0);
    expect(ids()[0]).toBe(second);
    expect(ids()).toContain(first);
    useStudio.getState().moveDashboard(second, at);
    expect(ids().indexOf(second)).toBe(at);
  });

  it("lists AdvantageScope's shortcuts once each", () => {
    const noop = () => undefined;
    const list = shortcutList({ toggleSignals: noop, toggleLibrary: noop, toggleHelp: noop, openFile: noop, addViewMenu: noop, popOut: noop });
    expect(new Set(list.map((s) => s.id)).size).toBe(list.length);
    expect(list.find((s) => s.id === "enabled")?.keys).toMatch(/\+\\$/);
    expect(NEW_VIEW_KEYS.map(([, kind]) => kind)).toContain("video");
  });
});

describe("pop-out windows", () => {
  it("round-trips a pane's window address", () => {
    const url = popoutUrl({ id: "w1", dashboard: "d-1", pane: "p 2" }, "http://localhost:5173/app/?x=1#studio");
    expect(url).toBe("http://localhost:5173/app/?studio-popout=w1&dash=d-1&pane=p+2");
    expect(popoutTarget(new URL(url).search)).toEqual({ id: "w1", dashboard: "d-1", pane: "p 2" });
    expect(popoutTarget("?dash=d-1")).toBeNull();
  });
});
