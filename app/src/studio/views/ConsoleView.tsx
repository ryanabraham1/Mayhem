import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { Pane } from "../core/layout.ts";
import { useStudio } from "../store";
import { formatTime } from "./canvas";

interface Line {
  t: number;
  text: string;
  source: string;
  level: "error" | "warning" | "info";
}

const levelOf = (text: string): Line["level"] => (/\b(error|exception|fault|fatal|failed)\b/i.test(text) ? "error" : /\b(warn|warning|overrun|brownout|disconnected)\b/i.test(text) ? "warning" : "info");

/** Text messages over time (console output, alerts, any string signal), filtered, synced to the cursor. */
export function ConsoleView({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const time = useStudio((s) => s.time);
  const [query, setQuery] = useState("");
  const [onlyProblems, setOnlyProblems] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const sources = pane.signals.length ? pane.signals.map((s) => s.id) : log ? log.entries.filter((e) => e.type === "string" && /(^messages$|console|alerts?\/(errors|warnings))/i.test(e.name)).map((e) => e.key) : [];
  const lines = useMemo(() => {
    if (!log) return [];
    const out: Line[] = [];
    for (const id of sources) {
      const texts = log.texts(id);
      if (!texts) continue;
      for (let i = 0; i < texts.t.length; i++) {
        const text = texts.v[i];
        if (!text || (i > 0 && text === texts.v[i - 1])) continue;
        for (const line of text.split("\n")) if (line.trim()) out.push({ t: texts.t[i], text: line, source: id, level: levelOf(line) });
      }
    }
    return out.sort((a, b) => a.t - b.t);
  }, [log, sources.join("|")]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return lines.filter((l) => (!onlyProblems || l.level !== "info") && (!q || l.text.toLowerCase().includes(q)));
  }, [lines, query, onlyProblems]);
  let cursor = -1;
  for (let i = 0; i < filtered.length && filtered[i].t <= time; i++) cursor = i;
  useEffect(() => {
    const el = list.current?.querySelector<HTMLElement>(".is-cursor");
    el?.scrollIntoView({ block: "nearest" });
  }, [cursor]);
  return (
    <div className="st-console">
      <div className="st-console-bar">
        <label className="st-search">
          <Search size={13} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter messages" aria-label="Filter messages" />
        </label>
        <label className="st-check">
          <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} /> Errors and warnings
        </label>
        <span className="st-muted">{filtered.length.toLocaleString()} lines</span>
      </div>
      <div className="st-console-list" ref={list} role="log" aria-label="Console messages">
        {filtered.slice(Math.max(0, cursor - 400), cursor + 400).map((l, i, arr) => {
          const index = Math.max(0, cursor - 400) + i;
          return (
            <button key={`${l.t}-${index}`} className={`st-console-line is-${l.level} ${index === cursor ? "is-cursor" : ""} ${l.t > time ? "is-future" : ""}`} onClick={() => useStudio.getState().seek(l.t)}>
              <time>{log ? formatTime(l.t - log.start, 3) : ""}</time>
              <span>{l.text}</span>
              {arr.length && sources.length > 1 && <em>{l.source.split("/").pop()}</em>}
            </button>
          );
        })}
        {!filtered.length && <div className="st-empty-hint">{sources.length ? "No messages match" : "No console signal in this log. Drag a text signal here."}</div>}
      </div>
    </div>
  );
}
