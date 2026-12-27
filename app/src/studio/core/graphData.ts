/** What a line graph draws for a field, beyond the raw series: its unit, its derivative or integral
 * (AdvantageScope's math), AdvantageKit-cycle resampling, the axis unit every field on an axis converts to,
 * and WPILib persistent alerts. Everything derived is cached per log and series, so drawing allocates nothing. */
import { dsAlertRoots, dsAlerts, type DsAlert } from "./dscomm.ts";
import { splitId, type LogData, type NumberSeries } from "./source.ts";
import { GROUP_BY_UNIT, affine, conversionAffine, filteredUnit, schemaMembers, unitForMetadata, unitForName, unitForStructPath, unitSymbol, type Conversion, type Filter } from "./units.ts";

const unitCache = new WeakMap<LogData, Map<string, string | null>>();
const memberCache = new WeakMap<LogData, Map<string, Record<string, string>>>();

function memberType(log: LogData, struct: string, field: string): string | null {
  let cache = memberCache.get(log);
  if (!cache) memberCache.set(log, (cache = new Map()));
  let members = cache.get(struct);
  if (!members) cache.set(struct, (members = schemaMembers(log.schemas[struct] ?? "")));
  const type = members[field];
  return type ? type.replace(/^struct:/, "") : null;
}

/** The unit of a numeric signal: struct field type, then entry metadata, then the name's suffix, then (for an
 * array element) its array's unit. Null when nothing says. */
export function signalUnit(log: LogData, id: string): string | null {
  let cache = unitCache.get(log);
  if (!cache) unitCache.set(log, (cache = new Map()));
  if (cache.has(id)) return cache.get(id)!;
  const unit = findUnit(log, id);
  cache.set(id, unit);
  return unit;
}

function findUnit(log: LogData, id: string): string | null {
  const [key, path] = splitId(id);
  const e = log.entry(key);
  if (!e) return null;
  if (path === "length") return null;
  if (path !== undefined && e.type.startsWith("struct:")) {
    const struct = e.type.slice(7).replace(/\[\]$/, "");
    const fromStruct = unitForStructPath(struct, path, (s, f) => memberType(log, s, f));
    if (fromStruct) return fromStruct;
    // A struct field named like a unit (VelocityRadPerSec).
    return unitForName(path.split("/").pop() ?? "");
  }
  // A number, or an element of a number array (which has its array's unit).
  const numeric = path === undefined ? e.type === "double" || e.type === "float" || e.type === "int64" : /^\d+$/.test(path) && /^(double|float|int64)\[\]$/.test(e.type);
  if (!numeric) return null;
  return unitForMetadata(e.metadata) ?? unitForName(e.name);
}

/** AdvantageKit's cycle timestamps for a field's namespace (its values are logged only when they change). */
export function akitTimestamps(log: LogData, key: string): Float64Array | null {
  let candidate: string | null = null;
  if (key.startsWith("NT:/AdvantageKit/")) candidate = "NT:/AdvantageKit/Timestamp";
  else if (key.startsWith("NT:") || key.startsWith("DS:")) return null;
  else if (key.startsWith("/")) candidate = "/Timestamp";
  if (!candidate || log.entry(candidate)?.key !== candidate) return null;
  return log.times(candidate);
}

/** Any AdvantageKit timestamp entry in the log (for sampling statistics once per robot cycle). */
export function anyAkitTimestamps(log: LogData): Float64Array | null {
  for (const k of ["/Timestamp", "NT:/AdvantageKit/Timestamp"]) if (log.entry(k)?.key === k) return log.times(k);
  return null;
}

/** `s` held at every time of `cycles` inside s's own span. */
export function resample(s: NumberSeries, cycles: Float64Array): NumberSeries {
  const n = s.t.length;
  if (!n) return s;
  let lo = 0,
    hi = cycles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cycles[mid] < s.t[0]) lo = mid + 1;
    else hi = mid;
  }
  let end = lo;
  while (end < cycles.length && cycles[end] <= s.t[n - 1]) end++;
  const t = cycles.slice(lo, end);
  const v = new Float64Array(t.length);
  let k = 0;
  for (let i = 0; i < t.length; i++) {
    while (k < n - 1 && t[i] >= s.t[k + 1]) k++;
    v[i] = s.v[k];
  }
  return t.length ? { t, v } : s;
}

/** Finite difference of adjacent samples, as AdvantageScope: central where it can, one-sided at the ends; the
 * first sample has no derivative. */
export function differentiate(s: NumberSeries): NumberSeries {
  const n = s.t.length;
  if (n < 2) return { t: new Float64Array(), v: new Float64Array() };
  const t = s.t.slice(1);
  const v = new Float64Array(n - 1);
  for (let i = 1; i < n; i++) {
    const prev = i - 1,
      next = Math.min(n - 1, i + 1);
    v[i - 1] = (s.v[next] - s.v[prev]) / (s.t[next] - s.t[prev]);
  }
  return { t, v };
}

/** Trapezoidal integral from the first sample. */
export function integrate(s: NumberSeries): NumberSeries {
  const n = s.t.length;
  const v = new Float64Array(n);
  let total = 0;
  for (let i = 1; i < n; i++) {
    total += (s.t[i] - s.t[i - 1]) * (s.v[i] + s.v[i - 1]) * 0.5;
    v[i] = total;
  }
  return { t: s.t, v };
}

const derived = new WeakMap<NumberSeries, Map<string, NumberSeries>>();

/** The series a graph draws for a field: resampled to AdvantageKit cycles when that matters (a filter, or a
 * smooth/points line), then differentiated or integrated. Cached on the decoded series. */
export function fieldSeries(log: LogData, id: string, filter: Filter = "none", style: "stepped" | "smooth" | "points" = "stepped"): NumberSeries | null {
  const base = log.numbers(id);
  if (!base) return null;
  const cycles = filter !== "none" || style !== "stepped" ? akitTimestamps(log, splitId(id)[0]) : null;
  const key = `${filter}:${cycles ? "c" : ""}`;
  if (key === "none:") return base;
  let cache = derived.get(base);
  if (!cache) derived.set(base, (cache = new Map()));
  let out = cache.get(key);
  if (!out) {
    let s = cycles ? resample(base, cycles) : base;
    if (filter === "differentiate") s = differentiate(s);
    else if (filter === "integrate") s = integrate(s);
    out = s;
    cache.set(key, out);
  }
  return out;
}

/** How an axis turns each field's values into what it shows. */
export interface AxisUnits {
  /** "auto": every field converts to `unit`; "manual": a person's conversion; "none": raw values. */
  status: "auto" | "manual" | "none" | "inconsistent";
  /** The axis unit before any field's derivative or integral (null: none). */
  unit: string | null;
  group: string | null;
}

export interface AxisOptions {
  /** Quick-switch target unit. */
  unit?: string;
  conversion?: Conversion | null;
}

/** AdvantageScope's rule: a manual conversion wins; else every visible field must carry a unit of one group,
 * and they all convert to the chosen unit (or the first field's). */
export function axisUnits(log: LogData, ids: string[], opts: AxisOptions): AxisUnits {
  if (opts.conversion) return { status: "manual", unit: opts.conversion.group && opts.conversion.to ? opts.conversion.to : null, group: opts.conversion.group };
  const present = ids.filter((id) => log.signal(id));
  if (!present.length) return { status: "none", unit: null, group: null };
  let first: string | null = null;
  for (const id of present) {
    const u = signalUnit(log, id);
    if (!u || !(u in GROUP_BY_UNIT)) return { status: "inconsistent", unit: null, group: null };
    if (!first) first = u;
    else if (GROUP_BY_UNIT[u] !== GROUP_BY_UNIT[first]) return { status: "inconsistent", unit: null, group: null };
  }
  const group = GROUP_BY_UNIT[first!];
  const unit = opts.unit && GROUP_BY_UNIT[opts.unit] === group ? opts.unit : first!;
  return { status: "auto", unit, group };
}

/** value shown = raw * scale + offset, and the unit label that goes with it. */
export function fieldTransform(log: LogData, id: string, axis: AxisUnits, opts: AxisOptions, filter: Filter = "none"): { scale: number; offset: number; unit: string | null } {
  if (axis.status === "manual" && opts.conversion) {
    const a = conversionAffine(opts.conversion);
    // A derivative or integral of a temperature has no offset.
    return { scale: a.scale, offset: filter === "none" ? a.offset : 0, unit: axis.unit ? filteredUnit(axis.unit, filter) : null };
  }
  if (axis.status === "auto" && axis.unit) {
    const src = signalUnit(log, id)!;
    const a = affine(src, axis.unit);
    return { scale: a.scale, offset: filter === "none" ? a.offset : 0, unit: filteredUnit(axis.unit, filter) };
  }
  const own = signalUnit(log, id);
  return { scale: 1, offset: 0, unit: own ? filteredUnit(own, filter) : null };
}

export const unitLabel = (unit: string | null) => (unit ? unitSymbol(unit) : "");

// ---- WPILib persistent alerts -------------------------------------------------------------------------

export type AlertLevel = "error" | "warning" | "info";
export const ALERT_LEVELS: AlertLevel[] = ["error", "warning", "info"];

/** The alerts group a signal names: the group itself (`…/Alerts`) or one of its errors/warnings/infos lists. */
export function alertGroup(log: LogData, id: string): string | null {
  if (dsAlerts(log, id).length) return id;
  const key = splitId(id)[0];
  const m = /^(.*)\/(errors|warnings|infos)$/.exec(key);
  const group = m ? m[1] : key;
  for (const level of ALERT_LEVELS) {
    const e = log.entry(`${group}/${level}s`);
    if (e && e.type === "string[]") return group;
  }
  return null;
}

/** Every alerts group in the log. */
export function alertGroups(log: LogData): string[] {
  const out = new Set<string>(dsAlertRoots(log));
  for (const e of log.entries) {
    const m = /^(.*)\/(errors|warnings|infos)$/.exec(e.key);
    if (m && e.type === "string[]") out.add(m[1]);
  }
  return [...out];
}

export interface Alert {
  level: AlertLevel;
  text: string;
  start: number;
  /** When it cleared (Infinity while still active at the end of the log). */
  end: number;
}

const alertCache = new WeakMap<LogData, Map<string, Alert[]>>();

/** Each alert's active span, as AdvantageScope reads the errors/warnings/infos string arrays: an alert starts
 * when its text appears (once per copy) and ends when that copy disappears. */
export function alertSpans(log: LogData, group: string): Alert[] {
  let cache = alertCache.get(log);
  if (!cache) alertCache.set(log, (cache = new Map()));
  const hit = cache.get(group);
  if (hit) return hit;
  const out: Alert[] = dsAlerts(log, group).flatMap((a) => dsAlertSpans(log, a));
  for (const level of ALERT_LEVELS) {
    const key = `${group}/${level}s`;
    const e = log.entry(key);
    if (!e || e.type !== "string[]") continue;
    const t = log.times(key);
    const active: Alert[] = [];
    for (let i = 0; i < e.count; i++) {
      const values = (log.decode(key, i) as string[] | undefined) ?? [];
      const counts = new Map<string, number>();
      for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
      for (const [text, n] of counts) {
        let have = active.filter((a) => a.text === text).length;
        for (; have < n; have++) {
          const a = { level, text, start: t[i], end: Infinity };
          active.push(a);
          out.push(a);
        }
      }
      for (let k = active.length - 1; k >= 0; k--) {
        const a = active[k];
        const want = counts.get(a.text) ?? 0;
        const have = active.filter((x) => x.text === a.text).length;
        if (have > want) {
          a.end = t[i];
          active.splice(k, 1);
        }
      }
    }
  }
  cache.set(group, out);
  return out;
}

/** When one Driver Station alert was active, with its text at the time: new text while it is active starts another. */
function dsAlertSpans(log: LogData, alert: DsAlert): Alert[] {
  const active = log.numbers(alert.active);
  if (!active) return [];
  const texts = log.texts(alert.text);
  const level = ALERT_LEVELS[alert.level];
  const out: Alert[] = [];
  let open: Alert | null = null,
    said = false;
  const times = [...new Set([...active.t, ...(texts?.t ?? [])])].sort((a, b) => a - b);
  let a = -1,
    k = -1;
  for (const t of times) {
    while (a + 1 < active.t.length && active.t[a + 1] <= t) a++;
    while (texts && k + 1 < texts.t.length && texts.t[k + 1] <= t) k++;
    const on = a >= 0 && active.v[a] !== 0;
    const text = texts && k >= 0 ? texts.v[k] : null;
    if (open && !on) {
      open.end = t;
      open = null;
    } else if (on && (!open || (text !== null && text !== open.text))) {
      // The text can arrive just after the alert: it replaces the id shown until then.
      if (open && !said && text !== null) open.text = text;
      else {
        if (open) open.end = t;
        out.push((open = { level, text: text ?? alert.id, start: t, end: Infinity }));
      }
      said = text !== null;
    }
  }
  return out;
}

/** Alerts packed into rows so none overlap (AdvantageScope's layout: errors first, then warnings, then infos). */
export function alertRows(alerts: Alert[], end: number): Alert[][] {
  const rows: Alert[][] = [];
  for (const a of alerts) {
    const stop = Number.isFinite(a.end) ? a.end : end;
    let row = rows.find((r) => r.every((o) => (Number.isFinite(o.end) ? o.end : end) <= a.start || o.start >= stop));
    if (!row) rows.push((row = []));
    row.push(a);
  }
  return rows;
}

// ---- Drawing buffers ------------------------------------------------------------------------------------

/** Per-pixel min/max of a series between t0 and t1, written into reusable typed arrays (no garbage per frame).
 * Each bucket keeps its first sample's time and the first, min, max and last values. */
export class Decimated {
  n = 0;
  /** The sample before the window (its value holds into it), or NaN. */
  before = NaN;
  beforeT = NaN;
  /** Samples inside the window. */
  count = 0;
  x = new Float64Array(256);
  first = new Float64Array(256);
  min = new Float64Array(256);
  max = new Float64Array(256);
  last = new Float64Array(256);

  private grow(n: number) {
    if (n <= this.x.length) return;
    const size = Math.max(n, this.x.length * 2);
    for (const k of ["x", "first", "min", "max", "last"] as const) {
      const next = new Float64Array(size);
      next.set(this[k]);
      this[k] = next;
    }
  }

  fill(s: NumberSeries, t0: number, t1: number, buckets: number): this {
    this.n = 0;
    this.before = this.beforeT = NaN;
    this.count = 0;
    const t = s.t,
      v = s.v,
      n = t.length;
    if (!n || t1 <= t0) return this;
    let lo = 0,
      hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (t[mid] < t0) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) {
      this.before = v[lo - 1];
      this.beforeT = t[lo - 1];
    }
    this.grow(buckets + 2);
    const width = (t1 - t0) / buckets;
    let i = lo;
    while (i < n && t[i] <= t1) {
      const bucketEnd = t0 + (Math.floor((t[i] - t0) / width) + 1) * width;
      let first = v[i],
        min = first,
        max = first,
        last = first;
      let x = t[i];
      i++;
      while (i < n && t[i] < bucketEnd && t[i] <= t1) {
        const y = v[i++];
        if (Number.isNaN(y)) continue;
        // Nothing but NaN so far: the bucket starts at its first real value.
        if (Number.isNaN(first)) {
          first = min = max = last = y;
          x = t[i - 1];
          continue;
        }
        if (y < min) min = y;
        if (y > max) max = y;
        last = y;
      }
      this.push(x, first, min, max, last);
    }
    this.count = i - lo;
    // One point past the window keeps the line running to the edge.
    if (i < n) this.push(t[i], v[i], v[i], v[i], v[i]);
    return this;
  }

  private push(x: number, first: number, min: number, max: number, last: number) {
    if (this.n >= this.x.length) this.grow(this.n + 1);
    const k = this.n++;
    this.x[k] = x;
    this.first[k] = first;
    this.min[k] = min;
    this.max[k] = max;
    this.last[k] = last;
  }
}

/** The value of a series at time t (its last sample at or before t), or undefined. */
export function seriesAt(s: NumberSeries, t: number): number | undefined {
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
  return found < 0 ? undefined : s.v[found];
}
