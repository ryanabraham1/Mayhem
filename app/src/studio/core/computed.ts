/**
 * Computed entries, as DogLog Studio has them: an entry calculated from other entries with a formula in the
 * `@team581/log-formula` language (MIT, Jonah Snider; see THIRD_PARTY_NOTICES.md). DogLog logs a formula as a
 * string entry whose metadata has `doglog.formula`; people can also define their own on a dashboard. Either way
 * the entry becomes a number, boolean or struct series that every view reads like a logged one.
 *
 * Values are calculated the first time something reads the entry, and kept for that log.
 */
import { check, createEvaluator, normalizePath, parse, parseUnit, structFieldUnit, type Expression, type FormulaStruct, type Plan, type Series, type ValueType } from "@team581/log-formula";
import type { LogData } from "./source.ts";
import type { EntryInfo } from "./wpilog.ts";
import { ALL_UNITS, unitForMetadata, unitForName } from "./units.ts";

/** The metadata property DogLog marks a formula entry with. */
export const FORMULA_PROPERTY = "doglog.formula";

/** A computed entry someone defined (saved with a dashboard). */
export interface ComputedDef {
  /** The entry's full name, e.g. /Shooter/Error. */
  name: string;
  formula: string;
  /** The unit to show the result in, e.g. rpm. */
  unit?: string;
}

/** A computed entry's values: times in seconds, one value array per struct field (one array otherwise). */
export interface ComputedSeries {
  t: Float64Array;
  fields: Float64Array[];
}

function metadataObject(metadata: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(metadata);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Whether a logged entry is a DogLog formula: a string whose metadata has `doglog.formula`. */
export function isFormulaEntry(e: Pick<EntryInfo, "type" | "metadata">): boolean {
  if (e.type !== "string" || !e.metadata.includes(FORMULA_PROPERTY)) return false;
  const value = metadataObject(e.metadata)?.[FORMULA_PROPERTY];
  return value !== undefined && value !== null && value !== false && value !== 0 && value !== "0";
}

// ---- Units: Mayhem's unit keys (metersPerSecond) and log-formula's labels (m/s) ----

const normalSymbol = (s: string) => s.replace("°", "deg").replace("²", "^2").replace("µ", "u");
/** log-formula label → Mayhem unit key, for the units both know. */
const KEY_BY_LABEL: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const [key, config] of Object.entries(ALL_UNITS)) {
    const label = parseUnit(config.symbol)?.label;
    // Only exact readings: "ns" reads as newtons, not nanoseconds.
    if (label && label === normalSymbol(config.symbol) && !(label in out)) out[label] = key;
  }
  return out;
})();
const LABEL_BY_KEY: Record<string, string> = Object.fromEntries(Object.entries(KEY_BY_LABEL).map(([label, key]) => [key, label]));

/** The Mayhem unit key for a log-formula unit label, or null. */
export const unitKeyForLabel = (label: string | undefined) => (label ? (KEY_BY_LABEL[label] ?? null) : null);

/** The text of a unit that log-formula reads: a label, or a Mayhem unit key. */
function formulaUnit(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  if (LABEL_BY_KEY[text]) return LABEL_BY_KEY[text];
  return parseUnit(text)?.label === undefined ? undefined : text;
}

// ---- Formulas ----

function addPaths(e: Expression, out: Set<string>) {
  switch (e.type) {
    case "entry":
      out.add(normalizePath(e.path));
      break;
    case "call":
      for (const a of e.arguments) addPaths(a, out);
      break;
    case "negate":
    case "not":
      addPaths(e.operand, out);
      break;
    case "binary":
      addPaths(e.left, out);
      addPaths(e.right, out);
      break;
    case "in":
      addPaths(e.value, out);
      for (const v of e.list) addPaths(v, out);
      break;
    case "conditional":
      addPaths(e.condition, out);
      addPaths(e.ifTrue, out);
      addPaths(e.ifFalse, out);
      break;
  }
}

/** A formula's problem without a log: a syntax error, with where it is in the text. */
export function formulaSyntax(text: string): { message: string; from: number; to: number } | null {
  const { errors } = parse(text);
  return errors.length ? { message: errors[0].message, from: errors[0].from, to: errors[0].to } : null;
}

interface Compiled {
  problem?: string;
  /** Where in the formula text the problem is, when it is in the text. */
  at?: { from: number; to: number };
  plan?: Plan;
  /** Formula path → the signal id it reads in this log. */
  ids: Map<string, string>;
  type: ValueType | "struct";
  struct?: FormulaStruct;
  /** The result's unit as log-formula labels it (m/s^2). */
  unit?: string;
}

/** One computed entry of a log. Its `info` stands in the log's entry list. */
export class ComputedEntry {
  readonly info: EntryInfo;
  private compiled: Compiled | null = null;
  private compiling = false;
  private values: ComputedSeries | null = null;

  private readonly log: LogData;
  readonly key: string;
  readonly name: string;
  readonly formula: string;
  /** The unit asked for (DogLog's `unit` metadata, or the definition's). */
  readonly unit: string | undefined;
  /** Defined on a dashboard rather than logged. */
  readonly defined: boolean;
  private readonly logged: Record<string, unknown>;

  constructor(log: LogData, key: string, name: string, formula: string, unit: string | undefined, defined: boolean, logged: Record<string, unknown> = {}) {
    this.log = log;
    this.key = key;
    this.name = name;
    this.formula = formula;
    this.unit = unit;
    this.defined = defined;
    this.logged = logged;
    const self = this;
    this.info = {
      key,
      name,
      get type() {
        return self.entryType;
      },
      get metadata() {
        return self.metadata;
      },
      records: new Uint32Array(0),
      get count() {
        return self.series().t.length;
      },
    } as EntryInfo;
  }

  /** Why it has no values (a formula error, a missing input, a cycle), or undefined. */
  get problem(): string | undefined {
    return this.compile().problem;
  }

  /** Where in the formula the problem is, when it is a syntax or check error. */
  get problemAt(): { from: number; to: number } | undefined {
    return this.compile().at;
  }

  /** The signal ids the formula reads. */
  get inputs(): string[] {
    return [...this.compile().ids.values()];
  }

  get resultType(): ValueType | "struct" {
    return this.compile().type;
  }

  /** The result's unit label (m/s^2), if known. */
  get resultUnit(): string | undefined {
    return this.compile().unit;
  }

  /** The entry's type, as a logged entry's: double, boolean or struct:<name>. */
  get entryType(): string {
    const c = this.compile();
    return c.struct ? `struct:${c.struct.name}` : c.type === "boolean" ? "boolean" : "double";
  }

  get metadata(): string {
    const c = this.compile();
    const meta: Record<string, unknown> = { ...this.logged, [FORMULA_PROPERTY]: 1, formula: this.formula };
    const key = unitKeyForLabel(c.unit);
    // A unit the graphs know goes in under a name they read; others are kept as written.
    if (key) meta.unit = ALL_UNITS[key].names.find(Boolean) ?? key;
    else if (c.unit) meta.unit = c.unit;
    if (this.defined) meta.source = "Defined in this dashboard";
    if (c.problem) meta.problem = c.problem;
    return JSON.stringify(meta);
  }

  /** The struct's field paths (translation/x …) when the result is a struct. */
  get fieldPaths(): string[] {
    return this.compile().struct?.fields.map((f) => f.join("/").replaceAll(".", "/")) ?? [];
  }

  /**
   * The id a formula path reads: the entry itself, else under each folder of the formula's own entry, outermost
   * first (robot code logs paths relative to where it publishes, e.g. /Robot). A path into a struct entry
   * (/Drive/Pose/translation/x) reads that field.
   */
  private resolve(path: string): string | null {
    const folders = this.name.split("/");
    const roots = [""];
    for (let i = 1; i < folders.length; i++) roots.push(folders.slice(0, i).join("/"));
    // A merged log's formula reads its own log's entries, not the first log's under their short names.
    const own = /^\/Log\d+(?=\/)/.exec(this.name)?.[0];
    for (const root of own ? roots.filter((r) => r.startsWith(own)) : roots) {
      const id = this.findId(`${root}${path}`);
      if (id) return id;
    }
    return null;
  }

  private findId(full: string): string | null {
    const e = this.log.entry(full);
    if (e) return e.key === this.key ? null : e.key;
    const parts = full.split("/");
    for (let i = parts.length - 1; i > 1; i--) {
      const head = this.log.entry(parts.slice(0, i).join("/"));
      if (!head || !head.type.startsWith("struct:")) continue;
      const id = `${head.key}#${parts.slice(i).join("/")}`;
      return this.log.signal(id) ? id : null;
    }
    return null;
  }

  private inputUnit(id: string): string | undefined {
    const hash = id.indexOf("#");
    const e = this.log.entry(hash < 0 ? id : id.slice(0, hash));
    if (!e) return undefined;
    const computed = this.log.computed.get(e.key);
    if (computed) return computed.resultUnit;
    if (hash >= 0) {
      const struct = e.type.replace(/^struct:/, "").replace(/\[\]$/, "");
      const field = id.slice(hash + 1).split("/").pop() ?? "";
      return structFieldUnit(struct, field) ?? formulaUnit(unitForName(field));
    }
    const meta = metadataObject(e.metadata);
    const written = meta && (typeof meta.unit === "string" ? meta.unit : typeof meta.units === "string" ? meta.units : undefined);
    return formulaUnit(written) ?? formulaUnit(unitForMetadata(e.metadata)) ?? formulaUnit(unitForName(e.name));
  }

  private inputType(id: string): ValueType | undefined {
    const computed = this.log.computed.get(id);
    if (computed) {
      const t = computed.resultType;
      return t === "struct" ? undefined : t;
    }
    const kind = this.log.signal(id)?.kind;
    return kind === "number" || kind === "boolean" || kind === "string" ? kind : undefined;
  }

  private compile(): Compiled {
    if (this.compiled) return this.compiled;
    if (this.compiling) return { problem: "It depends on itself.", ids: new Map(), type: "number" };
    this.compiling = true;
    try {
      this.compiled = this.check();
    } finally {
      this.compiling = false;
    }
    return this.compiled;
  }

  private check(): Compiled {
    const ids = new Map<string, string>();
    const fail = (problem: string, at?: { from: number; to: number }): Compiled => ({ problem, ...(at ? { at: { from: at.from, to: at.to } } : {}), ids, type: "number" });
    const parsed = parse(this.formula);
    if (!parsed.formula) return fail(parsed.errors[0]?.message ?? "This formula can't be read.", parsed.errors[0]);
    const paths = new Set<string>();
    for (const d of parsed.formula.definitions) addPaths(d.value, paths);
    addPaths(parsed.formula.result, paths);
    for (const path of paths) {
      const id = this.resolve(path);
      if (!id) return fail(`\`${path}\` isn't in this log.`);
      ids.set(path, id);
      const computed = this.log.computed.get(id);
      if (computed) {
        if (computed.compile().problem === "It depends on itself." || computed === this) return fail("It depends on itself.");
        if (computed.problem) return fail(`\`${computed.name}\` can't be calculated.`);
      }
      if (!this.inputType(id)) return fail(`\`${this.log.signal(id)?.name ?? path}\` isn't a number, true or false, or text.`);
    }
    if (this.unit && !parseUnit(formulaUnit(this.unit) ?? this.unit)) return fail(`\`${this.unit}\` isn't a unit.`);
    const plan = check(parsed.formula, {
      units: (path) => {
        const id = ids.get(path);
        return id ? this.inputUnit(id) : undefined;
      },
      types: (path) => {
        const id = ids.get(path);
        return id ? this.inputType(id) : undefined;
      },
      ...(this.unit ? { unit: formulaUnit(this.unit) ?? this.unit } : {}),
    });
    if (plan.errors.length) return fail(plan.errors[0].message, plan.errors[0]);
    const label = plan.unit?.label || undefined;
    return { plan, ids, type: plan.type, ...(plan.struct ? { struct: plan.struct } : {}), ...(label ? { unit: label } : {}) };
  }

  /** The entry's values, calculated on first use. */
  series(): ComputedSeries {
    if (this.values) return this.values;
    const empty: ComputedSeries = { t: new Float64Array(0), fields: [new Float64Array(0)] };
    const c = this.compile();
    if (!c.plan) return (this.values = empty);
    // Set first, so a formula that reaches itself through another one reads nothing instead of looping.
    this.values = empty;
    const inputs: Record<string, Series> = {};
    for (const [path, id] of c.ids) {
      const type = this.inputType(id);
      if (type === "string") {
        const s = this.log.texts(id);
        inputs[path] = { timestamps: micros(s?.t), values: s?.v ?? [], length: s?.t.length ?? 0 };
      } else {
        const s = this.log.numbers(id);
        inputs[path] = { timestamps: micros(s?.t), values: s?.v ?? new Float64Array(0), length: s?.t.length ?? 0 };
      }
    }
    const evaluator = createEvaluator(c.plan);
    evaluator.sync(inputs);
    const out = evaluator.output;
    const width = c.struct?.fields.length ?? 1;
    // Booleans and structs have no "undefined" sample: the previous value holds until the next one.
    const keep: number[] = [];
    for (let i = 0; i < out.length; i++) {
      if (c.type === "number" && !c.struct) keep.push(i);
      else {
        let ok = true;
        for (let f = 0; f < width; f++) if (Number.isNaN(out.values[i * width + f])) ok = false;
        if (ok) keep.push(i);
      }
    }
    const t = new Float64Array(keep.length);
    const fields = Array.from({ length: width }, () => new Float64Array(keep.length));
    keep.forEach((i, n) => {
      t[n] = out.timestamps[i] / 1e6;
      for (let f = 0; f < width; f++) fields[f][n] = out.values[i * width + f];
    });
    this.values = { t, fields };
    return this.values;
  }

  /** Sample `i` as a plain value: a number, a boolean, or a struct object. */
  value(i: number): number | boolean | Record<string, unknown> | undefined {
    const s = this.series();
    if (i < 0 || i >= s.t.length) return undefined;
    const c = this.compile();
    if (c.struct) {
      const out: Record<string, unknown> = {};
      c.struct.fields.forEach((path, f) => {
        const parts = path.flatMap((p) => p.split("."));
        let node = out;
        for (const p of parts.slice(0, -1)) node = (node[p] ??= {}) as Record<string, unknown>;
        node[parts[parts.length - 1]] = s.fields[f][i];
      });
      return out;
    }
    const v = s.fields[0][i];
    return c.type === "boolean" ? v === 1 : v;
  }

  /** The values of a struct field (translation/x), or of the whole entry. */
  numbers(path?: string): { t: Float64Array; v: Float64Array } | null {
    const s = this.series();
    if (path === undefined) return this.compile().struct ? null : { t: s.t, v: s.fields[0] };
    const f = this.fieldPaths.indexOf(path);
    return f < 0 ? null : { t: s.t, v: s.fields[f] };
  }
}

function micros(t: Float64Array | undefined): Float64Array {
  if (!t) return new Float64Array(0);
  const out = new Float64Array(t.length);
  // Whole microseconds, as logged: samples of different inputs at the same moment line up exactly.
  for (let i = 0; i < t.length; i++) out[i] = Math.round(t[i] * 1e6);
  return out;
}

/** The computed entries of a log's own formula entries (DogLog's `DogLog.computed`). */
export function loggedFormulas(log: LogData, entries: EntryInfo[]): ComputedEntry[] {
  const out: ComputedEntry[] = [];
  for (const e of entries) {
    if (!isFormulaEntry(e) || !e.count) continue;
    // The latest formula is used for the whole log.
    const text = log.decode(e.key, e.count - 1);
    if (typeof text !== "string") continue;
    const meta = metadataObject(e.metadata) ?? {};
    const unit = typeof meta.unit === "string" ? meta.unit : typeof meta.units === "string" ? meta.units : undefined;
    out.push(new ComputedEntry(log, e.key, e.name, text, unit, false, meta));
  }
  return out;
}
