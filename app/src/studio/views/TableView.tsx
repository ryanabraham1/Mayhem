import { useEffect, useMemo, useRef, useState } from "react";
import type { Pane } from "../core/layout.ts";
import { formatValue, splitId } from "../core/source.ts";
import { useStudio } from "../store";
import { SignalChips, shortName } from "./SignalChips";
import { formatTime } from "./canvas";

const ROW = 24;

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

export function TableView({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const time = useStudio((s) => s.time);
  const playing = useStudio((s) => s.playing);
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(300);
  const signals = pane.signals.filter((s) => !s.hidden);
  const times = useMemo(() => (log ? mergedTimes([...new Set(signals.map((s) => splitId(s.id)[0]))].map((k) => log.times(k))) : new Float64Array()), [log, signals.map((s) => s.id).join("|")]);
  const cursorRow = useMemo(() => {
    let lo = 0,
      hi = times.length - 1,
      found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= time) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  }, [times, time]);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Follow the cursor while playing, or when it jumps out of view.
  useEffect(() => {
    const el = scroller.current;
    if (!el || cursorRow < 0) return;
    const top = cursorRow * ROW;
    if (top < el.scrollTop || top > el.scrollTop + el.clientHeight - ROW * 2) el.scrollTop = Math.max(0, top - el.clientHeight / 2);
  }, [cursorRow, playing]);
  if (!log) return null;
  const first = Math.max(0, Math.floor(scrollTop / ROW) - 5);
  const last = Math.min(times.length, first + Math.ceil(height / ROW) + 10);
  const rows = [];
  for (let i = first; i < last; i++) {
    const t = times[i];
    rows.push(
      <div key={i} role="row" className={`st-table-row ${i === cursorRow ? "is-cursor" : ""}`} style={{ top: i * ROW }} onClick={() => useStudio.getState().seek(t)}>
        <span role="cell" className="st-table-time">
          {formatTime(t - log.start, 3)}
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
      <div className="st-table" role="table" aria-label={`${pane.title ?? "Table"}`} style={{ ["--cols" as string]: signals.length }}>
        <div role="row" className="st-table-head">
          <span role="columnheader">Time</span>
          {signals.map((s) => (
            <span role="columnheader" key={s.id} title={s.id}>
              {shortName(s.id)}
            </span>
          ))}
        </div>
        <div className="st-table-body" ref={scroller} onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}>
          <div style={{ height: times.length * ROW, position: "relative" }}>{rows}</div>
        </div>
      </div>
      {!pane.signals.length && <div className="st-empty-hint">Drag signals here to list every value with its time</div>}
    </div>
  );
}
