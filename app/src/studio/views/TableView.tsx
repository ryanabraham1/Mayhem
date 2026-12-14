import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine } from "lucide-react";
import type { Pane } from "../core/layout.ts";
import { formatValue, splitId, type LogData } from "../core/source.ts";
import { useStudio } from "../store";
import { openMenu } from "../Menu";
import { SignalChips, moveSignal, shortName } from "./SignalChips";
import { formatLogTime } from "../prefs";
import { parseLogTime } from "./timeInput";
import { selectedTime } from "../timeSelection";

const ROW = 24;
const COLUMN_MIME = "application/x-mayhem-column";

/** Every timestamp of every signal in the pane, merged; one row each. */
function mergedTimes(arrays: Float64Array[]): Float64Array {
  if (!arrays.length) return new Float64Array();
  if (arrays.length === 1) return arrays[0];
  const total = arrays.reduce((n, a) => n + a.length, 0);
  const all = new Float64Array(total);
  let at = 0;
  for (const a of arrays) {
    all.set(a, at);
    at += a.length;
  }
  all.sort();
  let n = 0;
  for (let i = 0; i < all.length; i++) if (i === 0 || all[i] !== all[n - 1]) all[n++] = all[i];
  return all.subarray(0, n);
}

const changeCache = new WeakMap<LogData, Map<string, Float64Array>>();

/** The times a signal's shown value changes (its first sample, then every sample that differs from the last). */
export function changeTimes(log: LogData, id: string): Float64Array {
  let cache = changeCache.get(log);
  if (!cache) changeCache.set(log, (cache = new Map()));
  const hit = cache.get(id);
  if (hit) return hit;
  const nums = log.signal(id)?.kind === "number" || log.signal(id)?.kind === "boolean" ? log.numbers(id) : null;
  const out: number[] = [];
  if (nums) {
    for (let i = 0; i < nums.t.length; i++) {
      const a = nums.v[i],
        b = nums.v[i - 1];
      if (i === 0 || (a !== b && !(Number.isNaN(a) && Number.isNaN(b)))) out.push(nums.t[i]);
    }
  } else {
    const texts = log.texts(id);
    if (texts) for (let i = 0; i < texts.t.length; i++) if (i === 0 || texts.v[i] !== texts.v[i - 1]) out.push(texts.t[i]);
  }
  const result = Float64Array.from(out);
  cache.set(id, result);
  return result;
}

/** The row at or before time t, or -1. */
function rowAt(times: Float64Array, t: number) {
  let lo = 0,
    hi = times.length - 1,
    found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** A row for every change of any signal in the pane (or every sample), synced to the cursor. */
export function TableView({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const time = useStudio((s) => s.time);
  const selected = useStudio((s) => selectedTime(s) !== null);
  const hover = useStudio((s) => s.hover);
  const playing = useStudio((s) => s.playing);
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(300);
  const [jump, setJump] = useState("");
  const [jumpError, setJumpError] = useState(false);
  const [dropAt, setDropAt] = useState<number | null>(null);
  // AdvantageScope shows a row only when a value changes; "every sample" shows rows where nothing changed too.
  const everySample = pane.options?.tableAllSamples === true;
  const signals = pane.signals.filter((s) => !s.hidden);
  const key = signals.map((s) => s.id).join("|");
  const times = useMemo(() => {
    if (!log) return new Float64Array();
    if (everySample) return mergedTimes([...new Set(signals.map((s) => splitId(s.id)[0]))].map((k) => log.times(k)));
    return mergedTimes(signals.map((s) => changeTimes(log, s.id)));
  }, [log, key, everySample]);
  const cursorRow = useMemo(() => rowAt(times, time), [times, time]);
  const hoverRow = useMemo(() => (hover === null ? -1 : rowAt(times, hover)), [times, hover]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const scrollToRow = (row: number, always = false) => {
    const el = scroller.current;
    if (!el || row < 0) return;
    const top = row * ROW;
    if (always || top < el.scrollTop || top > el.scrollTop + el.clientHeight - ROW * 2) el.scrollTop = Math.max(0, top - el.clientHeight / 2);
  };
  // Follow the cursor while playing, or when it jumps out of view.
  useEffect(() => {
    scrollToRow(cursorRow);
  }, [cursorRow, playing]);
  if (!log) return null;
  const goTo = () => {
    const t = parseLogTime(jump, log);
    if (t === null) {
      setJumpError(!!jump.trim());
      if (!jump.trim()) scrollToRow(cursorRow, true);
      return;
    }
    setJumpError(false);
    useStudio.getState().seek(t);
    scrollToRow(rowAt(times, t), true);
  };
  const reorder = (from: number, to: number) => {
    // Columns are the visible signals; map back to the pane's list (hidden ones keep their places).
    const ids = signals.map((s) => s.id);
    const all = pane.signals.map((s) => s.id);
    const fromIndex = all.indexOf(ids[from]);
    const toIndex = to >= ids.length ? all.length : all.indexOf(ids[to]);
    useStudio.getState().updatePane(pane.id, (p) => ({ ...p, signals: moveSignal(p.signals, fromIndex, fromIndex < toIndex ? toIndex - 1 : toIndex) }));
  };
  const first = Math.max(0, Math.floor(scrollTop / ROW) - 5);
  const last = Math.min(times.length, first + Math.ceil(height / ROW) + 10);
  const rows = [];
  for (let i = first; i < last; i++) {
    const t = times[i];
    rows.push(
      <div
        key={i}
        role="row"
        className={`st-table-row ${selected && i === cursorRow ? "is-cursor" : ""} ${i === hoverRow && i !== cursorRow ? "is-hover" : ""}`}
        style={{ top: i * ROW }}
        onClick={() => useStudio.getState().seek(t)}
        // Hovering a row previews its time in every view; right-click deselects the time (AdvantageScope).
        onPointerEnter={() => useStudio.getState().setHover(t)}
        onContextMenu={(e) => {
          e.preventDefault();
          useStudio.getState().deselect();
        }}
      >
        <span role="cell" className="st-table-time">
          {formatLogTime(t, log, 3)}
        </span>
        {signals.map((s) => (
          <span role="cell" key={s.id}>
            {formatValue(log.valueAt(s.id, t), 4)}
          </span>
        ))}
      </div>,
    );
  }
  return (
    <div className="st-graph">
      <SignalChips pane={pane} compact />
      <div className="st-pane-options st-table-bar">
        <form
          className={`st-jump ${jumpError ? "is-error" : ""}`}
          onSubmit={(e) => {
            e.preventDefault();
            goTo();
          }}
        >
          <input value={jump} onChange={(e) => setJump(e.target.value)} placeholder="Jump to time" aria-label="Jump to time" title="A time (83.4 or 1:23.4); Enter jumps there" />
          <button type="submit" className="st-icon-btn" aria-label={jump.trim() ? "Jump to this time" : "Jump to cursor"} title={jump.trim() ? "Jump to this time" : "Scroll to the cursor"}>
            <ArrowDownToLine size={14} />
          </button>
        </form>
        <label className="st-check" title="AdvantageScope's table: a row only when a value changes">
          <input type="checkbox" checked={!everySample} onChange={(e) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, tableAllSamples: !e.target.checked } }))} /> Only changes
        </label>
        <span className="st-muted">{times.length.toLocaleString()} rows</span>
      </div>
      <div className="st-table" role="table" aria-label={`${pane.title ?? "Table"}`} style={{ ["--cols" as string]: signals.length }}>
        <div role="row" className="st-table-head">
          <span role="columnheader">Time</span>
          {signals.map((s, index) => (
            <span
              role="columnheader"
              key={s.id}
              title={`${s.id}\nDrag to reorder; right-click for options.`}
              draggable
              className={`${dropAt === index ? "is-drop-before" : ""} ${dropAt === index + 1 && index === signals.length - 1 ? "is-drop-after" : ""}`}
              onDragStart={(e) => {
                e.dataTransfer.setData(COLUMN_MIME, `${pane.id}\n${index}`);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(COLUMN_MIME)) return;
                e.preventDefault();
                e.stopPropagation();
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setDropAt(e.clientX > r.left + r.width / 2 ? index + 1 : index);
              }}
              onDragLeave={() => setDropAt(null)}
              onDragEnd={() => setDropAt(null)}
              onDrop={(e) => {
                const raw = e.dataTransfer.getData(COLUMN_MIME);
                if (!raw) return;
                e.preventDefault();
                e.stopPropagation();
                const [paneId, from] = raw.split("\n");
                const at = dropAt ?? index;
                setDropAt(null);
                if (paneId === pane.id) reorder(Number(from), at);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openMenu(e.clientX, e.clientY, [
                  { label: "Move left", disabled: index === 0, run: () => reorder(index, index - 1) },
                  { label: "Move right", disabled: index === signals.length - 1, run: () => reorder(index, index + 2) },
                  { separator: true },
                  { label: "Remove column", run: () => useStudio.getState().removeSignal(pane.id, s.id) },
                ]);
              }}
            >
              {shortName(s.id)}
            </span>
          ))}
        </div>
        <div className="st-table-body" ref={scroller} onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)} onPointerLeave={() => useStudio.getState().setHover(null)}>
          <div style={{ height: times.length * ROW, position: "relative" }}>{rows}</div>
        </div>
      </div>
      {!pane.signals.length && <div className="st-empty-hint">Drag signals here to list every change with its time</div>}
    </div>
  );
}
