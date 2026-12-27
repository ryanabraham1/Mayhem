/** Statistics over a signal, as AdvantageScope's Statistics tab computes them: the signal is sampled once per
 * robot cycle (AdvantageKit's /Timestamp, else every 20 ms) inside the chosen time range, optionally as the
 * error against a reference (setpoint) signal, and summarized with the same measures (simple-statistics). */
import type { LogData, NumberSeries } from "./source.ts";
import { anyAkitTimestamps } from "./graphData.ts";
import { matchPeriods } from "./match.ts";

export const TIME_RANGES = ["full", "visible", "selection", "enabled", "auto", "teleop", "live30", "live10"] as const;
export type TimeRange = (typeof TIME_RANGES)[number];
export const TIME_RANGE_LABEL: Record<TimeRange, string> = {
  full: "Full log",
  visible: "Visible range",
  selection: "Selection",
  enabled: "Enabled",
  auto: "Autonomous",
  teleop: "Teleop",
  live30: "Last 30 s",
  live10: "Last 10 s",
};

const DT = 0.02;

/** The parts of the log a range covers. */
export function rangeSpans(log: LogData, range: TimeRange, visible: [number, number], selection: [number, number] | null): [number, number][] {
  let spans: [number, number][];
  switch (range) {
    case "full":
      spans = [[log.start, log.end]];
      break;
    case "visible":
      spans = [visible];
      break;
    case "selection":
      spans = [selection ?? visible];
      break;
    case "live30":
      spans = [[log.end - 30, log.end]];
      break;
    case "live10":
      spans = [[log.end - 10, log.end]];
      break;
    default:
      spans = matchPeriods(log)
        .filter((p) => range === "enabled" || p.mode === range)
        .map((p) => [p.start, p.end] as [number, number]);
  }
  return spans;
}

/** The times to sample at for a range: robot cycles (or a 20 ms grid) inside it. */
export function sampleTimes(log: LogData, range: TimeRange, visible: [number, number], selection: [number, number] | null): Float64Array {
  const spans = rangeSpans(log, range, visible, selection);
  const cycles = anyAkitTimestamps(log);
  const out: number[] = [];
  for (const [a, b] of spans) {
    if (cycles) {
      for (let i = 0; i < cycles.length; i++) if (cycles[i] >= a && cycles[i] <= b) out.push(cycles[i]);
    } else {
      // A grid anchored at the log's start, so every range samples the same instants.
      for (let k = Math.max(0, Math.ceil((a - log.start) / DT - 1e-9)); log.start + k * DT <= b && log.start + k * DT < log.end; k++) out.push(log.start + k * DT);
    }
  }
  return Float64Array.from(out);
}

/** `s` at each sample time (the value held from its last sample; before the first, the first). */
export function sampleAt(s: NumberSeries, times: Float64Array): Float64Array {
  const out = new Float64Array(times.length);
  let k = 0;
  const n = s.t.length;
  for (let i = 0; i < times.length; i++) {
    while (k < n - 1 && s.t[k + 1] <= times[i]) k++;
    out[i] = n ? s.v[k] : NaN;
  }
  return out;
}

export interface Measures {
  count: number;
  min: number;
  max: number;
  mean: number;
  median: number;
  mode: number;
  geometricMean: number;
  harmonicMean: number;
  quadraticMean: number;
  standardDeviation: number;
  medianAbsoluteDeviation: number;
  interquartileRange: number;
  skewness: number;
  p01: number;
  p05: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  p95: number;
  p99: number;
}

export const MEASURE_GROUPS: { title: string; rows: { key: keyof Measures; label: string; hint: string }[] }[] = [
  {
    title: "Summary",
    rows: [
      { key: "count", label: "Count", hint: "Samples: one per robot cycle, or one per logged value" },
      { key: "min", label: "Min", hint: "Smallest value" },
      { key: "max", label: "Max", hint: "Largest value" },
    ],
  },
  {
    title: "Center",
    rows: [
      { key: "mean", label: "Mean", hint: "Arithmetic mean" },
      { key: "median", label: "Median", hint: "Middle value (50th percentile)" },
      { key: "mode", label: "Mode", hint: "Most common value" },
      { key: "geometricMean", label: "Geometric mean", hint: "Mean of the logs (non-negative values); for growth rates" },
      { key: "harmonicMean", label: "Harmonic mean", hint: "Reciprocal of the mean reciprocal (positive values); for rates" },
      { key: "quadraticMean", label: "Quadratic mean", hint: "Root mean square; for values that swing positive and negative" },
    ],
  },
  {
    title: "Spread",
    rows: [
      { key: "standardDeviation", label: "Standard deviation", hint: "Sample standard deviation" },
      { key: "medianAbsoluteDeviation", label: "Median abs. deviation", hint: "Median of |x − median|; resists outliers" },
      { key: "interquartileRange", label: "Interquartile range", hint: "75th − 25th percentile" },
      { key: "skewness", label: "Skewness", hint: "Negative: tail to the left; positive: tail to the right" },
    ],
  },
  {
    title: "Percentiles",
    rows: [
      { key: "p01", label: "1st", hint: "1% of values fall below" },
      { key: "p05", label: "5th", hint: "5% of values fall below" },
      { key: "p10", label: "10th", hint: "10% of values fall below" },
      { key: "p25", label: "25th (Q1)", hint: "First quartile" },
      { key: "p50", label: "50th (median)", hint: "Second quartile" },
      { key: "p75", label: "75th (Q3)", hint: "Third quartile" },
      { key: "p90", label: "90th", hint: "90% of values fall below" },
      { key: "p95", label: "95th", hint: "95% of values fall below" },
      { key: "p99", label: "99th", hint: "99% of values fall below" },
    ],
  },
];

/** simple-statistics' quantileSorted. */
export function quantileSorted(x: ArrayLike<number>, p: number): number {
  const n = x.length;
  if (!n) return NaN;
  const idx = n * p;
  if (p === 1) return x[n - 1];
  if (p === 0) return x[0];
  if (idx % 1 !== 0) return x[Math.ceil(idx) - 1];
  if (n % 2 === 0) return (x[idx - 1] + x[idx]) / 2;
  return x[idx];
}

/** All measures of sorted samples. */
export function measures(sorted: Float64Array): Measures {
  const n = sorted.length;
  const nan = NaN;
  if (!n) {
    return { count: 0, min: nan, max: nan, mean: nan, median: nan, mode: nan, geometricMean: nan, harmonicMean: nan, quadraticMean: nan, standardDeviation: nan, medianAbsoluteDeviation: nan, interquartileRange: nan, skewness: nan, p01: nan, p05: nan, p10: nan, p25: nan, p50: nan, p75: nan, p90: nan, p95: nan, p99: nan };
  }
  let sum = 0,
    sq = 0,
    logSum = 0,
    nonNegative = 0,
    recip = 0,
    positive = 0;
  for (let i = 0; i < n; i++) {
    const x = sorted[i];
    sum += x;
    sq += x * x;
    if (x >= 0) {
      logSum += Math.log(x);
      nonNegative++;
    }
    if (x > 0) {
      recip += 1 / x;
      positive++;
    }
  }
  const mean = sum / n;
  let dev2 = 0,
    dev3 = 0;
  for (let i = 0; i < n; i++) {
    const d = sorted[i] - mean;
    dev2 += d * d;
    dev3 += d * d * d;
  }
  // Mode: the most common value (the first one on ties).
  let mode = sorted[0],
    best = 1,
    run = 1;
  for (let i = 1; i < n; i++) {
    run = sorted[i] === sorted[i - 1] ? run + 1 : 1;
    if (run > best) {
      best = run;
      mode = sorted[i];
    }
  }
  const median = quantileSorted(sorted, 0.5);
  const deviations = new Float64Array(n);
  for (let i = 0; i < n; i++) deviations[i] = Math.abs(sorted[i] - median);
  deviations.sort();
  const sd = Math.sqrt(dev2 / (n - 1));
  return {
    count: n,
    min: sorted[0],
    max: sorted[n - 1],
    mean,
    median,
    mode,
    geometricMean: nonNegative ? Math.exp(logSum / nonNegative) : nan,
    harmonicMean: positive ? positive / recip : nan,
    quadraticMean: Math.sqrt(sq / n),
    standardDeviation: n < 2 ? nan : sd,
    medianAbsoluteDeviation: quantileSorted(deviations, 0.5),
    interquartileRange: quantileSorted(sorted, 0.75) - quantileSorted(sorted, 0.25),
    skewness: n < 3 ? nan : (n * dev3) / ((n - 1) * (n - 2) * sd ** 3),
    p01: quantileSorted(sorted, 0.01),
    p05: quantileSorted(sorted, 0.05),
    p10: quantileSorted(sorted, 0.1),
    p25: quantileSorted(sorted, 0.25),
    p50: median,
    p75: quantileSorted(sorted, 0.75),
    p90: quantileSorted(sorted, 0.9),
    p95: quantileSorted(sorted, 0.95),
    p99: quantileSorted(sorted, 0.99),
  };
}

export type ErrorMode = "relativeError" | "absoluteError";

/** The times inside a range's spans at which a signal was itself logged, so every logged value counts once however
 * long it lasted (AdvantageScope's per-sample statistics; the default weighs values by time). */
export function loggedTimes(series: NumberSeries, spans: [number, number][]): Float64Array {
  return series.t.filter((t) => spans.some(([a, b]) => t >= a && t <= b));
}

/** Sorted samples of a signal at `times`, or of its error against `reference` (measured − reference). */
export function sortedSamples(series: NumberSeries, times: Float64Array, reference?: NumberSeries | null, mode?: ErrorMode): Float64Array {
  const v = sampleAt(series, times);
  if (reference && mode) {
    const r = sampleAt(reference, times);
    for (let i = 0; i < v.length; i++) v[i] = mode === "absoluteError" ? Math.abs(v[i] - r[i]) : v[i] - r[i];
  }
  let n = 0;
  for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i])) v[n++] = v[i];
  return v.subarray(0, n).sort();
}

export const MAX_BINS = 1000;

/** Histogram counts of sorted samples in [min, max) with bins of `step` (values outside are left out). */
export function histogram(sorted: Float64Array, min: number, max: number, step: number): Float64Array {
  const bins = Math.max(1, Math.min(MAX_BINS, Math.ceil((max - min) / step - 1e-9)));
  const counts = new Float64Array(bins);
  for (let i = 0; i < sorted.length; i++) {
    const b = Math.floor((sorted[i] - min) / step);
    if (b >= 0 && b < bins) counts[b]++;
  }
  return counts;
}

/** A tidy histogram range and step covering every sample (about 40 bins). */
export function autoBins(lo: number, hi: number): { min: number; max: number; step: number } {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { min: 0, max: 10, step: 1 };
  if (hi - lo < 1e-9) return { min: lo - 0.5, max: lo + 0.5, step: 0.05 };
  const raw = (hi - lo) / 40;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const min = Math.floor(lo / step) * step;
  let max = Math.ceil(hi / step) * step;
  if (max <= hi) max += step;
  return { min, max, step };
}
