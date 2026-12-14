/** The Live robot section's options: where live data comes from, what is received, and how long it's kept. */
import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { usePrefs, DEFAULT_PREFS, DISCARD_CHOICES } from "./prefs";
import { useStudio } from "./store";
import { Seg } from "./Seg";
import "./studio-io.css";

const discardLabel = (m: number | null) => (m === null ? "Keep all" : m < 60 ? `${m} min` : `${m / 60} h`);

export function LiveOptions() {
  const liveMode = usePrefs((p) => p.liveMode);
  const discard = usePrefs((p) => p.discardMinutes);
  const source = usePrefs((p) => p.liveSource);
  const set = usePrefs((p) => p.set);
  const live = useStudio((s) => s.live);
  const phoenix = (live?.source ?? source) === "phoenix";
  return (
    <div className="st-live-options" aria-label="Live options">
      <div className="st-field-row">
        <span>Source</span>
        <Seg
          name="Live source"
          small
          value={live ? (live.source ?? "nt") : source}
          onChange={(v) => set({ liveSource: v })}
          options={[
            { value: "nt", label: "NetworkTables", disabled: !!live, title: "The robot's NetworkTables (port 5810)" },
            { value: "phoenix", label: "Phoenix", disabled: !!live, title: "The robot's Phoenix Diagnostics server (port 1250): Phoenix 6 devices' signals" },
          ]}
        />
      </div>
      <div className="st-field-row">
        <span>Receive</span>
        <Seg
          name="Live mode"
          small
          value={liveMode}
          onChange={(v) => set({ liveMode: v })}
          options={[
            { value: "logging", label: "Everything", title: phoenix ? "Read every signal of every device" : "Record every topic, so anything can be looked back at later" },
            { value: "lowBandwidth", label: "Fields in use", title: "Only the signals shown in a view (less network traffic; others list without data)" },
          ]}
        />
      </div>
      <div className="st-field-row">
        <span>Keep</span>
        <select
          className="st-select"
          aria-label="Keep live data"
          value={discard === null ? "all" : String(discard)}
          onChange={(e) => set({ discardMinutes: e.target.value === "all" ? null : Number(e.target.value) })}
          title="Older live data is dropped from memory (the saved session keeps it)"
        >
          {DISCARD_CHOICES.map((m) => (
            <option key={String(m)} value={m === null ? "all" : String(m)}>
              {m === null ? "Keep all" : `Last ${discardLabel(m)}`}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** The live options behind one "Options" disclosure, its summary naming whatever isn't the default. */
export function LiveOptionsDisclosure() {
  const liveMode = usePrefs((p) => p.liveMode);
  const discard = usePrefs((p) => p.discardMinutes);
  const source = usePrefs((p) => p.liveSource);
  const live = useStudio((s) => s.live);
  const changed = [
    (live?.source ?? source) === "phoenix" ? "Phoenix" : "",
    liveMode === "lowBandwidth" ? "Fields in use" : "",
    discard === DEFAULT_PREFS.discardMinutes ? "" : discard === null ? "Keep all" : `Keep ${discardLabel(discard)}`,
  ].filter(Boolean);
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="st-live-more">
      <button type="button" className="st-live-more-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <ChevronRight size={13} aria-hidden className="st-lib-chevron" />
        Options
        {changed.length > 0 && <span className="st-live-more-sum">{changed.join(" · ")}</span>}
      </button>
      {open && (
        <div id={id}>
          <LiveOptions />
        </div>
      )}
    </div>
  );
}
