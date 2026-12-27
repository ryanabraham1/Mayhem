import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowDownToLine, Download, Search, X } from "lucide-react";
import { activeDashboard, type Pane } from "../core/layout.ts";
import type { LogData } from "../core/source.ts";
import { dsConsoleLines, isDsConsole } from "../core/dscomm.ts";
import { alertGroup, alertGroups, alertSpans } from "../core/graphData.ts";
import { parseAnsi, stripAnsi, type AnsiStyle } from "../core/ansi.ts";
import { useStudio } from "../store";
import { formatLogTime } from "../prefs";
import { parseLogTime } from "./timeInput";
import { selectedTime } from "../timeSelection";

export interface ConsoleLine {
  t: number;
  /** As logged (may hold ANSI escapes). */
  raw: string;
  /** Without escapes: what filters and saves see. */
  text: string;
  source: string;
  level: "error" | "warning" | "info";
  /** The ANSI style in effect where this line starts (styles carry across a message's lines). */
  start: AnsiStyle;
}

const levelOf = (text: string): ConsoleLine["level"] => (/\b(error|exception|fault|fatal|failed)\b/i.test(text) ? "error" : /\b(warn|warning|overrun|brownout|disconnected)\b/i.test(text) ? "warning" : "info");

/** What a console shows when nothing is dragged into it: console text signals and WPILib alerts. */
export function defaultConsoleSources(log: LogData): string[] {
  return [...log.entries.filter((e) => isDsConsole(e.name) || (e.type === "string" && /(^messages$|console|alerts?\/(errors|warnings))/i.test(e.name))).map((e) => e.key), ...alertGroups(log)];
}

/** Every line of the sources, in time order: text messages split into lines, and alerts as they are raised
 * and cleared. */
export function consoleLines(log: LogData, sources: string[]): ConsoleLine[] {
  const out: ConsoleLine[] = [];
  const groups = new Set<string>();
  for (const id of sources) {
    const group = alertGroup(log, id);
    if (group && (!log.signal(id) || log.signal(id)?.kind === "stringArray")) {
      groups.add(group);
      continue;
    }
    if (isDsConsole(log.entry(id)?.name ?? "")) {
      for (const line of dsConsoleLines(log, id))
        for (const raw of line.text.split("\n")) if (raw.trim()) out.push({ t: line.t, raw, text: stripAnsi(raw), source: id, level: line.level === "info" ? levelOf(raw) : line.level, start: {} });
      continue;
    }
    const texts = log.texts(id);
    if (!texts) continue;
    for (let i = 0; i < texts.t.length; i++) {
      const value = texts.v[i];
      // Each logged message is a line, repeats included ("retrying" twice is two lines). Only the very same
      // record written twice (same time, same text) shows once.
      if (!value || (i > 0 && texts.t[i] === texts.t[i - 1] && value === texts.v[i - 1])) continue;
      let style: AnsiStyle = {};
      for (const raw of value.split("\n")) {
        const start = style;
        style = parseAnsi(raw, style).end;
        const text = stripAnsi(raw);
        if (text.trim()) out.push({ t: texts.t[i], raw, text, source: id, level: levelOf(text), start });
      }
    }
  }
  for (const group of groups)
    for (const a of alertSpans(log, group)) {
      const label = a.level === "error" ? "Error" : a.level === "warning" ? "Warning" : "Info";
      out.push({ t: a.start, raw: `${label}: ${a.text}`, text: `${label}: ${a.text}`, source: group, level: a.level, start: {} });
      if (Number.isFinite(a.end)) out.push({ t: a.end, raw: `Cleared: ${a.text}`, text: `Cleared: ${a.text}`, source: group, level: "info", start: {} });
    }
  return out.sort((a, b) => a.t - b.t);
}

/** AdvantageScope's filter: lines containing the text; a leading "!" keeps the lines that don't. */
export function filterLines(lines: ConsoleLine[], query: string, onlyProblems: boolean): ConsoleLine[] {
  const q = query.trim().toLowerCase();
  const exclude = q.startsWith("!");
  const needle = exclude ? q.slice(1).trim() : q;
  return lines.filter((l) => (!onlyProblems || l.level !== "info") && (!needle || l.text.toLowerCase().includes(needle) !== exclude));
}

/** The lines as a text file: one per line, time then source then text. */
export function consoleText(log: LogData, lines: ConsoleLine[]): string {
  return lines.map((l) => `${formatLogTime(l.t, log, 3)}\t${l.source}\t${l.text}`).join("\n") + "\n";
}

function spanStyle(s: AnsiStyle): { className: string; style: CSSProperties } {
  const cls: string[] = [];
  const style: CSSProperties = {};
  if (typeof s.fg === "number") cls.push(`st-ansi-f${s.fg}`);
  else if (s.fg) style.color = s.fg;
  if (typeof s.bg === "number") cls.push(`st-ansi-b${s.bg}`);
  else if (s.bg) style.background = s.bg;
  if (s.bold) cls.push("st-ansi-bold");
  if (s.dim) cls.push("st-ansi-dim");
  if (s.italic) cls.push("st-ansi-italic");
  if (s.underline) cls.push("st-ansi-underline");
  return { className: cls.join(" "), style };
}

function AnsiText({ line }: { line: ConsoleLine }) {
  if (!line.raw.includes("\u001b")) return <span>{line.text}</span>;
  const { spans } = parseAnsi(line.raw, line.start);
  return (
    <span>
      {spans.map((s, i) => {
        const { className, style } = spanStyle(s.style);
        return className || Object.keys(style).length ? (
          <span key={i} className={className} style={style}>
            {s.text}
          </span>
        ) : (
          s.text
        );
      })}
    </span>
  );
}

function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Text messages over time (console output, WPILib alerts, any string signal), filtered, synced to the cursor. */
export function ConsoleView({ pane }: { pane: Pane }) {
  const log = useStudio((s) => s.log);
  const time = useStudio((s) => s.time);
  const selected = useStudio((s) => selectedTime(s) !== null);
  const hover = useStudio((s) => s.hover);
  const query = typeof pane.options?.consoleFilter === "string" ? pane.options.consoleFilter : "";
  const onlyProblems = pane.options?.consoleProblems === true;
  const setOption = (k: string, v: string | boolean) => useStudio.getState().updatePane(pane.id, (p) => ({ ...p, options: { ...p.options, [k]: v } }));
  const [jump, setJump] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const sources = pane.signals.length ? pane.signals.filter((s) => !s.hidden).map((s) => s.id) : log ? defaultConsoleSources(log) : [];
  const lines = useMemo(() => (log ? consoleLines(log, sources) : []), [log, sources.join("|")]);
  const filtered = useMemo(() => filterLines(lines, query, onlyProblems), [lines, query, onlyProblems]);
  let lo = 0,
    hi = filtered.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (filtered[mid].t <= time) lo = mid + 1;
    else hi = mid;
  }
  const cursor = lo - 1;
  let hoverLine = -1;
  if (hover !== null) {
    let a = 0,
      b = filtered.length;
    while (a < b) {
      const mid = (a + b) >> 1;
      if (filtered[mid].t <= hover) a = mid + 1;
      else b = mid;
    }
    hoverLine = a - 1;
  }
  const scrollToCursor = () => list.current?.querySelector<HTMLElement>(".is-cursor, .is-at")?.scrollIntoView({ block: "nearest" });
  useEffect(() => {
    scrollToCursor();
  }, [cursor]);
  // Ctrl+F (⌘F) filters this console when it is the focused pane, or the only console on the dashboard.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "f" || e.shiftKey || e.altKey) return;
      const s = useStudio.getState();
      const consoles = Object.values(activeDashboard(s.workspace).panes).filter((p) => p.kind === "console");
      const only = consoles.length === 1 && consoles[0].id === pane.id;
      if (!(only || s.focused === pane.id || root.current?.contains(document.activeElement))) return;
      e.preventDefault();
      filterInput.current?.focus();
      filterInput.current?.select();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [pane.id]);
  const excluding = query.trim().startsWith("!");
  const first = Math.max(0, cursor - 400);
  return (
    <div className="st-console" ref={root}>
      <div className="st-console-bar">
        <label className={`st-search ${excluding ? "is-excluding" : ""}`} title="Show lines containing this text; start with ! to hide them instead. Ctrl+F">
          <Search size={13} />
          <input ref={filterInput} value={query} onChange={(e) => setOption("consoleFilter", e.target.value)} placeholder="Filter (!text hides)" aria-label="Filter messages" onKeyDown={(e) => e.key === "Escape" && setOption("consoleFilter", "")} />
          {query && (
            <button className="st-icon-btn" aria-label="Clear filter" onClick={() => setOption("consoleFilter", "")}>
              <X size={12} />
            </button>
          )}
        </label>
        <label className="st-check">
          <input type="checkbox" checked={onlyProblems} onChange={(e) => setOption("consoleProblems", e.target.checked)} /> Errors and warnings
        </label>
        <form
          className="st-jump"
          onSubmit={(e) => {
            e.preventDefault();
            const t = log && jump.trim() ? parseLogTime(jump, log) : null;
            if (t !== null) useStudio.getState().seek(t);
            else scrollToCursor();
          }}
        >
          <input value={jump} onChange={(e) => setJump(e.target.value)} placeholder="Jump to time" aria-label="Jump to time" />
          <button type="submit" className="st-icon-btn" aria-label={jump.trim() ? "Jump to this time" : "Jump to cursor"}>
            <ArrowDownToLine size={14} />
          </button>
        </form>
        <span className="st-muted">{filtered.length.toLocaleString()} lines</span>
        <button className="st-icon-btn" aria-label="Save console as text file" title="Save the lines shown as a text file" disabled={!log || !filtered.length} onClick={() => log && download(`${log.name.replace(/\.[^.]+$/, "")}-console.txt`, consoleText(log, filtered))}>
          <Download size={14} />
        </button>
      </div>
      <div className="st-console-list" ref={list} role="log" aria-label="Console messages" onPointerLeave={() => useStudio.getState().setHover(null)}>
        {filtered.slice(first, cursor + 400).map((l, i) => {
          const index = first + i;
          return (
            <button
              key={`${l.t}-${index}`}
              className={`st-console-line is-${l.level} ${index === cursor ? (selected ? "is-cursor" : "is-at") : ""} ${index === hoverLine && index !== cursor ? "is-hover" : ""} ${l.t > time ? "is-future" : ""}`}
              onClick={() => useStudio.getState().seek(l.t)}
              // Hovering a line previews its time in every view; right-click deselects the time (AdvantageScope).
              onPointerEnter={() => useStudio.getState().setHover(l.t)}
              onContextMenu={(e) => {
                e.preventDefault();
                useStudio.getState().deselect();
              }}
            >
              <time>{log ? formatLogTime(l.t, log, 3) : ""}</time>
              <AnsiText line={l} />
              {sources.length > 1 && <em>{l.source.split("/").filter(Boolean).pop()}</em>}
            </button>
          );
        })}
        {!filtered.length && <div className="st-empty-hint">{sources.length ? "No messages match" : "No console signal in this log. Drag a text signal here."}</div>}
      </div>
    </div>
  );
}
