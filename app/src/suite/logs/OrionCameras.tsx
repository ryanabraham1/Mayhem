import { useEffect, useState } from "react";
import { Check, CloudDownload, RefreshCw, Square, Trash2 } from "lucide-react";
import { desktop } from "../native";
import { Button, IconButton, formatBytes, timeAgo } from "../ui";
import {
  cancelDownload,
  deleteLocalRecording,
  downloadMissing,
  downloadOne,
  finished,
  haveLocally,
  missingRecordings,
  recordingKey,
  refreshOrions,
  setOrionSettings,
  useOrions,
  type OrionRecording,
} from "../cameras";
import { recordingName } from "../../studio/video/cameraSync";

const describe = (r: Pick<OrionRecording, "files" | "durationS" | "sizeBytes" | "startedAt">) => {
  const started = r.startedAt ? Date.parse(r.startedAt) : NaN;
  const parts = [`${r.files.length} camera${r.files.length === 1 ? "" : "s"}`, `${Math.round(r.durationS)} s`];
  if (r.sizeBytes) parts.push(formatBytes(r.sizeBytes));
  if (Number.isFinite(started)) parts.unshift(timeAgo(started));
  return parts.join(" · ");
};

/** The Logs page's camera recordings: the Orions connected to the robot (found by themselves over
 * NetworkTables, plus any typed), what each recorded, downloaded on request or automatically after each match
 * (converted to MP4 on the Orion first when needed). Studio shows them beside the logs they go with. */
export function OrionCameras({ robot, query, notify }: { robot: string; query: string; notify: (m: string) => void }) {
  const s = useOrions();
  const [hosts, setHosts] = useState(s.settings.hosts);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!desktop || asked) return;
    setAsked(true);
    void refreshOrions(robot);
  }, [asked, robot]);

  if (!desktop)
    return (
      <section aria-label="Cameras">
        <div className="mx-rail-head">
          <h2>Cameras</h2>
        </div>
        <p className="mx-rail-note">Orion camera recordings download in the desktop app.</p>
      </section>
    );

  const filter = query.trim().toLowerCase();
  const matches = (r: { id: string; label: string; match: string | null }) => !filter || `${r.id} ${r.label} ${r.match ?? ""}`.toLowerCase().includes(filter);
  const missing = missingRecordings(s);
  const refresh = () => void refreshOrions(robot);
  return (
    <section aria-label="Cameras">
      <div className="mx-rail-head is-steps">
        <h2>Cameras</h2>
        <span className="mx-rail-sub">{s.local.length}</span>
        <IconButton label="Look for Orion recordings" icon={RefreshCw} className={s.loading ? "is-spinning" : ""} disabled={s.loading} onClick={refresh} />
      </div>
      {s.robotNote && (
        <p className={`mx-rail-note ${s.robotNote.ok ? "" : "is-muted"}`} role="status">
          {s.robotNote.text}
        </p>
      )}
      <label className="mx-check">
        <input type="checkbox" checked={s.settings.auto} onChange={(e) => setOrionSettings({ auto: e.target.checked })} />
        Download new recordings automatically
      </label>
      <div className="mx-log-list">
        {s.devices.map((d) => {
          const listing = s.listings[d.name];
          const shown = (listing?.recordings ?? []).filter(matches);
          return (
            <div key={d.name} className="mx-orion-device" role="group" aria-label={`Orion ${d.name}`}>
              <p className="mx-orion-device-name">
                <strong>{d.name}</strong> {d.host !== d.name && <small>{d.host}</small>}
              </p>
              {listing?.error ? (
                <p className="mx-rail-note" role="alert">
                  {listing.error}
                </p>
              ) : listing && !listing.recordings.length ? (
                <p className="mx-rail-note">No recordings on this Orion yet.</p>
              ) : null}
              {shown.map((r) => {
                const k = recordingKey(d.name, r.id);
                const p = s.progress[k];
                const failed = s.failed[k];
                const name = recordingName(r);
                return (
                  <div key={k} className="mx-cloud-log">
                    <span>
                      <strong title={r.id}>{name}</strong>
                      <small>{p ? p.text : failed ? <span className="mx-orion-error">{failed}</span> : finished(r) ? describe(r) : "Still recording…"}</small>
                      {p?.fraction !== undefined && <progress max={1} value={p.fraction} aria-label={`${name} progress`} />}
                    </span>
                    {p ? (
                      <IconButton label={`Stop downloading ${name} from ${d.name}`} icon={Square} onClick={() => cancelDownload(d.name, r.id)} />
                    ) : haveLocally(s.local, d.name, r.id) ? (
                      <Check size={15} aria-label={`${name} from ${d.name} is on this computer`} className="mx-orion-have" />
                    ) : (
                      <IconButton
                        label={`Download ${name} from ${d.name}`}
                        icon={CloudDownload}
                        disabled={!finished(r)}
                        onClick={() => void downloadOne(d, r).then((ok) => ok && notify(`Downloaded ${name} from ${d.name}. Open its log in Studio to watch every camera together.`))}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
        {missing.length > 1 && (
          <Button size="sm" variant="ghost" icon={CloudDownload} onClick={() => void downloadMissing().then((n) => n && notify(`Downloaded ${n} camera recording${n === 1 ? "" : "s"} from Orion.`))}>
            Download all {missing.length}
          </Button>
        )}
      </div>
      <form
        className="mx-orion-host"
        onSubmit={(e) => {
          e.preventDefault();
          setOrionSettings({ hosts });
          refresh();
        }}
      >
        <input aria-label="Other Orion addresses" placeholder="Other Orions (address, …)" value={hosts} spellCheck={false} onChange={(e) => setHosts(e.target.value)} onBlur={() => setOrionSettings({ hosts })} title="Orions not connected to the robot right now: names or IP addresses, separated by commas" />
        <Button size="sm" type="submit" disabled={s.loading}>
          Add
        </Button>
      </form>
      {s.local.some(matches) && (
        <div className="mx-log-list" aria-label="Camera recordings on this computer">
          <p className="mx-rail-note">On this computer</p>
          {s.local.filter(matches).map((r) => (
            <div key={r.key} className="mx-cloud-log">
              <span>
                <strong title={r.id}>{recordingName(r)}</strong>
                <small>
                  {r.device} · {describe(r)}
                </small>
              </span>
              <IconButton
                label={`Delete ${recordingName(r)} from ${r.device} on this computer`}
                icon={Trash2}
                onClick={() => {
                  if (window.confirm(`Delete ${recordingName(r)}'s ${r.device} camera videos from this computer? The Orion keeps its own copy until it runs out of room.`))
                    deleteLocalRecording(r.key).catch((e) => notify(String(e)));
                }}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
