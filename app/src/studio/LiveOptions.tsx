/** The Live robot section's options: where live data comes from, what is received, and how long it's kept. */
import { usePrefs, DEFAULT_PREFS, DISCARD_CHOICES } from "./prefs";
import { useStudio, type LiveSource } from "./store";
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
        <select
          className="st-select"
          aria-label="Live source"
          value={live ? (live.source ?? "nt") : source}
          disabled={!!live}
          onChange={(e) => set({ liveSource: e.target.value as LiveSource })}
          title={live ? "Disconnect to pick another source" : undefined}
        >
          <option value="nt">NetworkTables (robot or simulator)</option>
          <option value="phoenix">Phoenix 6 devices</option>
          <option value="systemcore">SystemCore diagnostics</option>
          <option value="ds">Driver Station on this computer</option>
        </select>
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

/** The live settings that aren't the default, named for the Live robot section's summary. */
export function useLiveSettingsSummary(): string[] {
  const liveMode = usePrefs((p) => p.liveMode);
  const discard = usePrefs((p) => p.discardMinutes);
  const source = usePrefs((p) => p.liveSource);
  const live = useStudio((s) => s.live);
  return [
    { nt: "", phoenix: "Phoenix", systemcore: "SystemCore", ds: "Driver Station" }[live?.source ?? source],
    liveMode === "lowBandwidth" ? "Fields in use" : "",
    discard === DEFAULT_PREFS.discardMinutes ? "" : discard === null ? "Keep all" : `Keep ${discardLabel(discard)}`,
  ].filter(Boolean);
}
