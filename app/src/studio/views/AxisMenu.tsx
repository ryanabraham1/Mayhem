/** The line graph's axis controls: the menu behind each axis button (lock, edit range, units, derivative and
 * integral, clear) and the small editors it opens (range, manual unit conversion). */
import { useEffect, useRef, useState } from "react";
import type { Pane } from "../core/layout.ts";
import type { AxisUnits } from "../core/graphData.ts";
import { GROUP_LABEL, UNIT_GROUPS, evalFactor, unitSymbol, type Conversion } from "../core/units.ts";
import type { MenuItem } from "../Menu";
import { useStudio } from "../store";
import { axisSettings, describeConversion, recentConversions, setAxis, unitsOfGroup, type Side } from "./graphAxis";

export type AxisEditorKind = "range" | "conversion";

const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

export function axisMenuItems(pane: Pane, side: Side, units: AxisUnits, drawn: [number, number], open: (kind: AxisEditorKind) => void): MenuItem[] {
  const st = useStudio.getState();
  const settings = axisSettings(pane, side);
  const fields = pane.signals.filter((s) => (s.axis ?? "left") === side);
  const items: MenuItem[] = [];
  items.push({ label: settings.locked ? "Unlock axis (fit to data)" : "Lock axis", checked: !!settings.locked, run: () => setAxis(pane.id, side, { locked: settings.locked ? null : [drawn[0], drawn[1]] }) });
  items.push({ label: "Edit range…", run: () => open("range") });
  items.push({ separator: true });
  if (units.status === "auto" && units.group) {
    items.push({ label: `${GROUP_LABEL[units.group] ?? units.group} units`, disabled: true, run: () => undefined });
    for (const u of unitsOfGroup(units.group)) items.push({ label: `${capital(u.replace(/([A-Z])/g, " $1").toLowerCase())} (${unitSymbol(u)})`, checked: u === units.unit, run: () => setAxis(pane.id, side, { unit: u }) });
    items.push({ separator: true });
  } else if (units.status === "inconsistent") items.push({ label: "Fields have different or no units", disabled: true, run: () => undefined });
  items.push({ label: "Edit conversion…", run: () => open("conversion") });
  items.push({ label: "Disable automatic units", checked: !!settings.conversion && !settings.conversion.group && settings.conversion.factor === 1, run: () => setAxis(pane.id, side, { conversion: { group: null, factor: 1 }, unit: null }) });
  for (const c of recentConversions()) items.push({ label: `Recent: ${describeConversion(c)}`, run: () => setAxis(pane.id, side, { conversion: c, unit: null }) });
  if (settings.conversion || settings.unit) items.push({ label: "Reset units", run: () => setAxis(pane.id, side, { conversion: null, unit: null }) });
  if (fields.length) {
    items.push({ separator: true });
    const all = (f: "differentiate" | "integrate" | undefined) => fields.every((s) => s.filter === f);
    const apply = (f: "differentiate" | "integrate" | undefined) =>
      st.updatePane(pane.id, (p) => ({ ...p, signals: p.signals.map((s) => ((s.axis ?? "left") === side ? { ...s, filter: f } : s)) }));
    items.push({ label: "Values", checked: all(undefined), run: () => apply(undefined) });
    items.push({ label: "Differentiate (d/dt)", checked: all("differentiate"), run: () => apply("differentiate") });
    items.push({ label: "Integrate (∫ dt)", checked: all("integrate"), run: () => apply("integrate") });
    items.push({ separator: true });
    items.push({ label: `Clear all on the ${side} axis`, danger: true, run: () => st.updatePane(pane.id, (p) => ({ ...p, signals: p.signals.filter((s) => (s.axis ?? "left") !== side) })) });
  }
  return items;
}

/** A small form over the graph for an axis: its range, or a manual unit conversion. */
export function AxisEditor({ pane, side, kind, drawn, units, onClose }: { pane: Pane; side: Side; kind: AxisEditorKind; drawn: [number, number]; units: AxisUnits; onClose: () => void }) {
  const settings = axisSettings(pane, side);
  const ref = useRef<HTMLFormElement>(null);
  const range = settings.locked ?? drawn;
  const round = (v: number) => String(+v.toPrecision(6));
  const [min, setMin] = useState(round(range[0]));
  const [max, setMax] = useState(round(range[1]));
  const start: Conversion = settings.conversion ?? (units.group && units.unit ? { group: units.group, from: units.unit, to: units.unit, factor: 1 } : { group: null, factor: 1 });
  const [group, setGroup] = useState<string>(start.group ?? "");
  const [from, setFrom] = useState(start.from ?? "");
  const [to, setTo] = useState(start.to ?? "");
  const [factor, setFactor] = useState(String(start.factor));
  const [error, setError] = useState("");
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("input, select")?.focus();
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, [onClose]);
  const units_ = group ? unitsOfGroup(group) : [];
  const submit = () => {
    if (kind === "range") {
      const a = Number(min),
        b = Number(max);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return setError("Max must be greater than min.");
      setAxis(pane.id, side, { locked: [a, b] });
    } else {
      let f: number;
      try {
        f = evalFactor(factor || "1");
      } catch (e) {
        return setError(`Extra factor: ${(e as Error).message}`);
      }
      const c: Conversion = group && from && to ? { group, from, to, factor: f } : { group: null, factor: f };
      setAxis(pane.id, side, { conversion: c, unit: null });
    }
    onClose();
  };
  return (
    <form
      ref={ref}
      className={`st-axis-editor is-${side}`}
      role="dialog"
      aria-label={kind === "range" ? `${capital(side)} axis range` : `${capital(side)} axis unit conversion`}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => e.key === "Escape" && onClose()}
    >
      <strong>{kind === "range" ? "Axis range" : "Unit conversion"}</strong>
      {kind === "range" ? (
        <div className="st-axis-grid">
          <label>
            Min
            <input inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} aria-label="Minimum" />
          </label>
          <label>
            Max
            <input inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} aria-label="Maximum" />
          </label>
        </div>
      ) : (
        <div className="st-axis-grid">
          <label className="is-wide">
            Type
            <select
              value={group}
              aria-label="Unit type"
              onChange={(e) => {
                const g = e.target.value;
                setGroup(g);
                const first = g ? unitsOfGroup(g)[0] : "";
                setFrom(first);
                setTo(first);
              }}
            >
              <option value="">None (factor only)</option>
              {Object.keys(UNIT_GROUPS).map((g) => (
                <option key={g} value={g}>
                  {GROUP_LABEL[g] ?? g}
                </option>
              ))}
            </select>
          </label>
          {group && (
            <>
              <label>
                From
                <select value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From unit">
                  {units_.map((u) => (
                    <option key={u} value={u}>
                      {unitSymbol(u)} · {u.replace(/([A-Z])/g, " $1").toLowerCase()}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                To
                <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="To unit">
                  {units_.map((u) => (
                    <option key={u} value={u}>
                      {unitSymbol(u)} · {u.replace(/([A-Z])/g, " $1").toLowerCase()}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label className="is-wide">
            Extra factor <span className="st-muted">(gear ratio; 1.5*pi works)</span>
            <input value={factor} onChange={(e) => setFactor(e.target.value)} aria-label="Extra factor" />
          </label>
        </div>
      )}
      {error && <p className="st-axis-error">{error}</p>}
      <div className="st-axis-actions">
        <button type="button" className="st-btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="st-btn st-btn-primary">
          Apply
        </button>
      </div>
    </form>
  );
}
