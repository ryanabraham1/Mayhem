/** Several logs on one timeline, as AdvantageScope's "Add New Log(s)" does: each added log's fields go under
 * `/Log<n>` and its timestamps are shifted so the robot's enabled periods line up with the logs already open
 * (a port of AdvantageScope's MergeCalculator: a coarse alignment that scores candidate offsets by how well
 * enabled/auto/teleop periods overlap, refined by matching the enable/disable transitions). Logs without
 * enabled data are aligned by their first timestamps. */
import { LogData, type NumberSeries } from "./source.ts";
import { readHeader, type LogIndex } from "./wpilog.ts";
import { WPILogWriter } from "./logwriter.ts";

export const MERGE_PREFIX_RE = /^\/?Log\d+(?=\/|$)/;

/** AdvantageScope's applyKeyPrefix: `/Log1` + `/Drive/Pose` = `/Log1/Drive/Pose`, + `DS:enabled` = `/Log1/DS:enabled`. */
export function applyPrefix(prefix: string, key: string) {
  if (!prefix) return key;
  if (key === "" || key === "/") return prefix;
  return key.startsWith("/") ? prefix + key : `${prefix}/${key}`;
}

/** The name without a merge prefix (`/Log1/Drive/Pose` → `/Drive/Pose`, `/Log1/DS:enabled` → `DS:enabled`). */
export function removeMergePrefix(key: string) {
  const m = MERGE_PREFIX_RE.exec(key);
  if (!m) return key;
  const rest = key.slice(m[0].length);
  // A key that had no slash of its own ("DS:enabled", "NT:/x") got one from applyPrefix.
  return /^\/[^/]+:/.test(rest) ? rest.slice(1) : rest;
}

type Mode = "disabled" | "auto" | "teleop" | "test";
interface Range {
  start: number;
  end: number;
  mode: Mode;
}
interface Transition {
  t: number;
  from: Mode;
  to: Mode;
}

const ENABLED = [/^DS:enabled$/, /^\/DriverStation\/Enabled$/i, /\/DriverStation\/Enabled$/i];
const AUTO = [/^DS:autonomous$/, /^\/DriverStation\/Autonomous$/i, /\/DriverStation\/Autonomous$/i];
const TEST = [/^DS:test$/, /\/DriverStation\/Test$/i];

function series(log: LogData, tests: RegExp[]): NumberSeries | null {
  // Under its own name first, then in logs opened together (/Log0/DS:enabled).
  for (const name of [(n: string) => n, removeMergePrefix])
    for (const test of tests) {
      const e = log.entries.find((x) => x.type === "boolean" && test.test(name(x.name)));
      if (e) return log.numbers(e.key);
    }
  return null;
}

function valueAt(s: NumberSeries | null, t: number) {
  if (!s) return false;
  let lo = 0,
    hi = s.t.length - 1,
    found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (s.t[mid] <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found >= 0 && s.v[found] > 0.5;
}

/** AdvantageScope's getRobotStateRanges, then normalized to cover the whole log. Empty when never enabled. */
function stateRanges(log: LogData): { ranges: Range[]; modeInfo: boolean } {
  const enabled = series(log, ENABLED);
  if (!enabled || !enabled.t.length) return { ranges: [], modeInfo: false };
  const auto = series(log, AUTO);
  const test = series(log, TEST);
  const times = [...new Set([...enabled.t, ...(auto?.t ?? []), ...(test?.t ?? [])])].sort((a, b) => a - b);
  const raw: { start: number; end?: number; mode: Mode }[] = [];
  times.forEach((t, i) => {
    const mode: Mode = valueAt(enabled, t) ? (valueAt(auto, t) ? "auto" : valueAt(test, t) ? "test" : "teleop") : "disabled";
    const end = i < times.length - 1 ? times[i + 1] : undefined;
    const lastRange = raw[raw.length - 1];
    if (lastRange && lastRange.mode === mode) lastRange.end = end;
    else raw.push({ start: t, end, mode });
  });
  if (!raw.some((r) => r.mode !== "disabled")) return { ranges: [], modeInfo: false };
  const [l0, l1] = [log.start, log.end];
  const ranges: Range[] = raw.map((r) => ({ start: r.start, end: r.end ?? Math.max(r.start, l1), mode: r.mode }));
  if (ranges[0].start > l0) {
    if (ranges[0].mode === "disabled") ranges[0].start = l0;
    else if (ranges[0].start - l0 > 5) ranges.unshift({ start: l0, end: ranges[0].start, mode: "disabled" });
    else ranges[0].start = l0;
  }
  const lastRange = ranges[ranges.length - 1];
  if (lastRange.end < l1) lastRange.end = l1;
  return { ranges, modeInfo: !!auto || !!test };
}

function transitions(ranges: Range[]): Transition[] {
  const out: Transition[] = [];
  for (let i = 0; i < ranges.length - 1; i++) if (ranges[i].mode !== ranges[i + 1].mode) out.push({ t: ranges[i].end, from: ranges[i].mode, to: ranges[i + 1].mode });
  return out;
}

function compatible(a: Transition, b: Transition, modeInfo: boolean) {
  if ((a.from === "disabled" && b.from === "disabled") || (a.to === "disabled" && b.to === "disabled")) return true;
  if (a.from !== "disabled" && a.to !== "disabled" && b.from !== "disabled" && b.to !== "disabled") return !modeInfo || (a.from === b.from && a.to === b.to);
  return false;
}

const enabledTotal = (ranges: Range[]) => ranges.reduce((n, r) => n + (r.mode !== "disabled" ? r.end - r.start : 0), 0);

function score(offset: number, tr: [number, number], sr: [number, number], tRanges: Range[], sRanges: Range[], tEnabled: number, sEnabled: number, modeInfo: boolean) {
  const w0 = Math.max(tr[0], sr[0] + offset),
    w1 = Math.min(tr[1], sr[1] + offset);
  if (w1 < w0) return { score: -Infinity, overlap: 0 };
  let overlap = 0,
    matched = 0,
    mismatchedMode = 0,
    mismatch = 0,
    i = 0,
    j = 0;
  while (i < tRanges.length && j < sRanges.length) {
    const t = tRanges[i],
      s = sRanges[j];
    const s0 = s.start + offset,
      s1 = s.end + offset;
    const a = Math.max(w0, t.start, s0),
      b = Math.min(w1, t.end, s1);
    if (b > a) {
      const d = b - a;
      const te = t.mode !== "disabled",
        se = s.mode !== "disabled";
      if (te && se) {
        overlap += d;
        if (!modeInfo || t.mode === s.mode) matched += d;
        else mismatchedMode += d;
      } else if (te !== se) mismatch += d;
    }
    if (t.end < s1) i++;
    else j++;
  }
  const outside = Math.max(0, tEnabled + sEnabled - 2 * overlap - mismatch);
  return { score: matched * 1 + mismatchedMode * 0.25 - mismatch * 0.25 - outside * 0.1, overlap };
}

/** Seconds to add to `source`'s timestamps to line it up with `target` (AdvantageScope's getMergeOffset). */
export function mergeOffset(target: LogData, source: LogData): number {
  const tr: [number, number] = [target.start, target.end],
    sr: [number, number] = [source.start, source.end];
  const fallback = tr[0] - sr[0];
  const t = stateRanges(target),
    s = stateRanges(source);
  if (!t.ranges.length || !s.ranges.length) return fallback;
  const modeInfo = t.modeInfo && s.modeInfo;
  const tt = transitions(t.ranges),
    st = transitions(s.ranges);
  const candidates: { offset: number; rising: boolean }[] = [];
  for (const a of tt) for (const b of st) if (compatible(a, b, modeInfo)) candidates.push({ offset: a.t - b.t, rising: a.from === "disabled" && b.from === "disabled" });
  for (const a of t.ranges)
    for (const b of s.ranges)
      if (a.mode !== "disabled" && b.mode !== "disabled") candidates.push({ offset: a.start - b.start, rising: false }, { offset: a.end - b.end, rising: false });
  if (!candidates.length) return fallback;
  const te = enabledTotal(t.ranges),
    se = enabledTotal(s.ranges);
  let best = candidates[0].offset,
    bestScore = -Infinity,
    bestOverlap = 0,
    bestRising = false;
  for (const c of candidates) {
    const r = score(c.offset, tr, sr, t.ranges, s.ranges, te, se, modeInfo);
    if (r.score > bestScore + 1e-6 || (Math.abs(r.score - bestScore) <= 1e-6 && c.rising && !bestRising)) {
      bestScore = r.score;
      best = c.offset;
      bestOverlap = r.overlap;
      bestRising = c.rising;
    }
  }
  if (bestOverlap <= 0 && te > 0 && se > 0) return fallback;
  return refine(best, tt, st, modeInfo);
}

function refine(coarse: number, tt: Transition[], st: Transition[], modeInfo: boolean): number {
  const pairs: { ti: number; si: number; offset: number; error: number; exact: boolean; rising: boolean }[] = [];
  tt.forEach((a, ti) =>
    st.forEach((b, si) => {
      if (!compatible(a, b, modeInfo)) return;
      const offset = a.t - b.t;
      const error = Math.abs(offset - coarse);
      if (error <= 1) pairs.push({ ti, si, offset, error, exact: !modeInfo || (a.from === b.from && a.to === b.to), rising: a.from === "disabled" && b.from === "disabled" });
    }),
  );
  pairs.sort((a, b) => (a.exact !== b.exact ? (a.exact ? -1 : 1) : a.error - b.error));
  const usedT = new Set<number>(),
    usedS = new Set<number>();
  const residuals: { offset: number; rising: boolean }[] = [];
  for (const p of pairs)
    if (!usedT.has(p.ti) && !usedS.has(p.si)) {
      usedT.add(p.ti);
      usedS.add(p.si);
      residuals.push({ offset: p.offset, rising: p.rising });
    }
  if (!residuals.length) return coarse;
  if (residuals.length === 1) return residuals[0].offset;
  residuals.sort((a, b) => a.offset - b.offset);
  const mean = (xs: { offset: number }[]) => xs.reduce((n, x) => n + x.offset, 0) / xs.length;
  if (residuals.length === 2) {
    const span = residuals[1].offset - residuals[0].offset;
    if (span <= 0.25 || residuals[0].rising === residuals[1].rising) return mean(residuals);
    return residuals[0].rising ? residuals[0].offset : residuals[1].offset;
  }
  let cluster: typeof residuals = [],
    bestSpan = Infinity;
  for (let i = 0; i < residuals.length; i++)
    for (let j = i; j < residuals.length; j++) {
      const span = residuals[j].offset - residuals[i].offset;
      if (span > 0.1) break;
      const n = j - i + 1;
      if (n > cluster.length || (n === cluster.length && span < bestSpan)) {
        cluster = residuals.slice(i, j + 1);
        bestSpan = span;
      }
    }
  if (cluster.length < 2) {
    const half = Math.floor(residuals.length / 2) + 1;
    bestSpan = Infinity;
    for (let i = 0; i <= residuals.length - half; i++) {
      const span = residuals[i + half - 1].offset - residuals[i].offset;
      if (span < bestSpan) {
        bestSpan = span;
        cluster = residuals.slice(i, i + half);
      }
    }
  }
  const core = mean(cluster);
  const radius = Math.max(0.08, Math.min(0.2, bestSpan * 2.5));
  const inliers = residuals.filter((r) => Math.abs(r.offset - core) <= radius);
  return inliers.length ? mean(inliers) : core;
}

export interface MergePart {
  name: string;
  buffer: ArrayBuffer;
  index: LogIndex;
  /** `/Log1`, or "" to keep the names as they are. */
  prefix: string;
  /** Seconds added to every timestamp. */
  offset: number;
}

/** One WPILOG holding every part: each entry renamed under its part's prefix, each record shifted by its part's
 * offset. Timestamps stay non-negative: when an offset would push records before zero, every part moves later
 * by the same amount (returned as `shift`, so "original timestamps" can be shown unshifted). */
export function writeMerged(parts: MergePart[]): { buffer: ArrayBuffer; shift: number } {
  let earliest = Infinity;
  for (const p of parts) if (p.index.entries.some((e) => e.count)) earliest = Math.min(earliest, p.index.start + p.offset);
  const shift = Number.isFinite(earliest) && earliest < 0 ? -earliest : 0;
  const size = parts.reduce((n, p) => n + p.buffer.byteLength, 0);
  const w = new WPILogWriter(`Mayhem Studio: ${parts.map((p) => p.name).join(" + ")}`, size + 4096);
  for (const p of parts) {
    const bytes = new Uint8Array(p.buffer);
    const add = (p.offset + shift) * 1e6;
    for (const e of p.index.entries) {
      if (!e.count) continue;
      // Struct schemas stay where every log's structs look them up (/.schema/struct:Name).
      const entry = w.entry(e.name.startsWith("/.schema/") ? e.name : applyPrefix(p.prefix, e.name), e.type, e.metadata);
      for (let i = 0; i < e.count; i++) {
        const h = readHeader(bytes, e.records[i]);
        w.bytes(entry, h.time * 1e6 + add, bytes.subarray(h.payload, h.payload + h.size), false);
      }
    }
  }
  return { buffer: w.finish(), shift };
}

/** A LogData over an indexed buffer, for computing offsets (no caches worth keeping). */
export const logOf = (name: string, buffer: ArrayBuffer, index: LogIndex) => new LogData(name, buffer, index);

/** Picked or dropped files as logs: a .dslog and the .dsevents of the same name are one log; every other file is
 * a log of its own. Returns indexes into `names`, in the order given. */
export function groupLogFiles(names: string[]): number[][] {
  const groups: number[][] = [];
  const used = new Set<number>();
  const base = (n: string) => n.replace(/\.(dslog|dsevents)$/i, "").toLowerCase();
  names.forEach((n, i) => {
    if (used.has(i)) return;
    used.add(i);
    const group = [i];
    const kind = /\.dslog$/i.test(n) ? "dslog" : /\.dsevents$/i.test(n) ? "dsevents" : null;
    if (kind) {
      const other = names.findIndex((m, j) => !used.has(j) && base(m) === base(n) && (kind === "dslog" ? /\.dsevents$/i : /\.dslog$/i).test(m));
      if (other >= 0) {
        used.add(other);
        group.push(other);
      }
    }
    groups.push(group);
  });
  return groups;
}
