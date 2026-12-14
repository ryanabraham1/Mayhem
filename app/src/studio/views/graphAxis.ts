/** A line graph's per-axis settings, kept in the pane's options so they save with the dashboard:
 * `<side>Min`/`<side>Max` lock the range, `<side>Unit` picks the unit fields convert to, `<side>Conv` is a
 * manual conversion (JSON). */
import type { Pane } from "../core/layout.ts";
import type { AxisOptions } from "../core/graphData.ts";
import { ALL_UNITS, GROUP_BY_UNIT, unitSymbol, type Conversion } from "../core/units.ts";
import { useStudio } from "../store";

export type Side = "left" | "right";

export interface AxisSettings extends AxisOptions {
  locked: [number, number] | null;
}

export function axisSettings(pane: Pane, side: Side): AxisSettings {
  const o = pane.options ?? {};
  const min = o[`${side}Min`],
    max = o[`${side}Max`];
  let conversion: Conversion | null = null;
  const raw = o[`${side}Conv`];
  if (typeof raw === "string")
    try {
      const c = JSON.parse(raw) as Conversion;
      if (c && typeof c.factor === "number") conversion = c;
    } catch {
      /* a hand-edited dashboard with a broken conversion: no conversion */
    }
  return {
    locked: typeof min === "number" && typeof max === "number" && max > min ? [min, max] : null,
    unit: typeof o[`${side}Unit`] === "string" ? (o[`${side}Unit`] as string) : undefined,
    conversion,
  };
}

export interface AxisPatch {
  locked?: [number, number] | null;
  unit?: string | null;
  conversion?: Conversion | null;
}

/** The pane's options with an axis changed (null clears a setting). */
export function withAxis(options: Pane["options"], side: Side, patch: AxisPatch): NonNullable<Pane["options"]> {
  const next = { ...(options ?? {}) };
  if (patch.locked !== undefined) {
    delete next[`${side}Min`];
    delete next[`${side}Max`];
    if (patch.locked) {
      next[`${side}Min`] = patch.locked[0];
      next[`${side}Max`] = patch.locked[1];
    }
  }
  if (patch.unit !== undefined) {
    delete next[`${side}Unit`];
    if (patch.unit) next[`${side}Unit`] = patch.unit;
  }
  if (patch.conversion !== undefined) {
    delete next[`${side}Conv`];
    if (patch.conversion) next[`${side}Conv`] = JSON.stringify(patch.conversion);
  }
  return next;
}

export function setAxis(paneId: string, side: Side, patch: AxisPatch) {
  useStudio.getState().updatePane(paneId, (p) => ({ ...p, options: withAxis(p.options, side, patch) }));
  if (patch.conversion) rememberConversion(patch.conversion);
}

const RECENT_KEY = "mayhem.studio.recentConversions";

export function recentConversions(): Conversion[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((c) => c && typeof c.factor === "number").slice(0, 5) : [];
  } catch {
    return [];
  }
}

function rememberConversion(c: Conversion) {
  if (!c.group && c.factor === 1) return;
  const same = (a: Conversion) => a.group === c.group && a.from === c.from && a.to === c.to && a.factor === c.factor;
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([c, ...recentConversions().filter((x) => !same(x))].slice(0, 5)));
  } catch {
    /* storage blocked: no recent list */
  }
}

export function describeConversion(c: Conversion): string {
  const factor = c.factor !== 1 ? ` × ${+c.factor.toPrecision(6)}` : "";
  if (c.group && c.from && c.to) return `${unitSymbol(c.from)} → ${unitSymbol(c.to)}${factor}`;
  return factor ? `Raw${factor}` : "No units";
}

/** Units an axis can switch to: every unit of the group. */
export function unitsOfGroup(group: string): string[] {
  return Object.keys(ALL_UNITS).filter((u) => GROUP_BY_UNIT[u] === group);
}
