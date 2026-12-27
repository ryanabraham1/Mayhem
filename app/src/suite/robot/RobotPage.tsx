import { useState, type ReactNode } from "react";
import { savedRobotTab, setRobotTab, type RobotTab } from "./robotTab";
import {
  ArrowDownToLine,
  Cable,
  CloudUpload,
  ListTree,
  HardDriveDownload,
  LogIn,
  LogOut,
  Plug,
  RefreshCw,
  Rocket,
  SlidersHorizontal,
  Unplug,
} from "lucide-react";
import { desktop } from "../native";
import { robotAddresses, useLive, useRobot } from "../robot";
import { useLogLibrary } from "../logLibrary";
import { parseLogName } from "../logName";
import type { RemoteLog } from "../native";
import { syncDefaults, teamSite, type LogSync, type UploadDetail } from "../logSync";
import { normalizeFolder } from "../logFolders";
import { SignalsEditor } from "../SignalsEditor";
import { RobotNow } from "./RobotNow";
import { RobotValues } from "./RobotValues";
import { resolveConstraints } from "../core/model.ts";
import type { SuiteState } from "../useSuiteProject";
import {
  Badge,
  Button,
  Dot,
  Field,
  NumberField,
  PageHeader,
  Panel,
  Segmented,
  Toggle,
  formatBytes,
  timeAgo,
} from "../ui";

// [label, unit]; the project stores SI units, so turn limits are shown in rad/s.
const constraintLabels: Record<string, [string, string]> = {
  maxVelocity: ["Max speed", "m/s"],
  maxAcceleration: ["Max acceleration", "m/s²"],
  maxAngularVelocity: ["Max turn rate", "rad/s"],
  maxAngularAcceleration: ["Max turn acceleration", "rad/s²"],
  translationKp: ["Translation kP", ""],
  rotationKp: ["Rotation kP", ""],
  handoffRadius: ["Handoff radius", "m"],
  crossTrackKp: ["Cross-track kP", ""],
  minVelocity: ["Min speed", "m/s"],
  stopDeceleration: ["Stop deceleration (0 = off)", "m/s²"],
  stopLag: ["Stop lag", "s"],
};
// Settings where 0 means off.
const zeroAllowed = new Set(["minVelocity", "stopDeceleration", "stopLag"]);

export function ConnectionPanel() {
  const robot = useRobot();
  const { live } = robot;
  const { status, error, topics } = useLive((l) => ({ status: l.status, error: l.error, topics: Object.keys(l.topics).length }));
  const [team, setTeam] = useState(String(robot.config.team));
  return (
    <Panel title="Connection" icon={Cable} className="mx-connection">
      <div className="mx-connection-status">
        <span className={`mx-robot-glyph is-${status}`}>
          {status === "connected" ? <Plug size={22} /> : <Unplug size={22} />}
        </span>
        <div>
          <strong>
            {status === "connected"
              ? "Connected"
              : status === "connecting" || status === "reconnecting"
                ? "Connecting…"
                : "Not connected"}
          </strong>
          <span>
            {robot.host}
            {status === "connected" && ` · ${topics} live values`}
          </span>
        </div>
        <Button
          variant={status === "disconnected" ? "primary" : "secondary"}
          onClick={() => (status === "disconnected" ? live.connect() : live.disconnect())}
        >
          {status === "disconnected" ? "Connect" : "Disconnect"}
        </Button>
      </div>
      <div className="mx-pair">
        <Field label="Team number">
          <input
            inputMode="numeric"
            aria-label="Team number"
            value={team}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, "").slice(0, 5);
              setTeam(digits);
              if (Number(digits) > 0) robot.update({ team: Number(digits) });
            }}
          />
        </Field>
        <Field label="Robot address">
          <input
            aria-label="Robot address"
            placeholder={robotAddresses(robot.config.team)[0].address}
            value={robot.config.address}
            list="mx-robot-addresses"
            onChange={(e) => robot.update({ address: e.target.value.trim() })}
          />
          <datalist id="mx-robot-addresses">
            {robotAddresses(robot.config.team).map((a) => (
              <option key={a.address} value={a.address}>
                {a.label}
              </option>
            ))}
            <option value="localhost">Simulator on this computer</option>
          </datalist>
        </Field>
      </div>
      <p className="mx-help">
        Plug into the robot over Ethernet or USB: leave the address empty for a roboRIO, or use <code>robot.local</code> for a 2027 SystemCore. Use <code>localhost</code> for a simulator on this computer (add <code>:port</code> if it
        isn't on 5810). Live values are read-only: Mayhem never commands the robot.
        {error && <span className="is-bad"> {error}</span>}
      </p>
    </Panel>
  );
}

export function CollectionPanel() {
  const { sync } = useLogLibrary();
  const c = sync.config;
  // Selections are remembered; only the ones in the list now can be downloaded.
  const selected = sync.remote.filter((log) => c.selected.includes(log.path)).length;
  return (
    <Panel
      title="Automatic log collection"
      icon={HardDriveDownload}
      className="mx-collection"
      actions={
        <Badge tone={!c.autoPull ? "neutral" : sync.reach === "reachable" ? "good" : sync.reach === "unreachable" ? "warn" : "accent"}>
          {!c.autoPull ? "Off" : sync.reach === "reachable" ? "Robot found" : sync.reach === "unreachable" ? "Waiting for robot" : "Starting"}
        </Badge>
      }
    >
      {!desktop && (
        <p className="mx-callout">
          Robot collection runs in the Mayhem desktop app. In the browser you can still import and analyze logs.
        </p>
      )}
      <Segmented<"robot" | "folder">
        label="Log source"
        value={c.source}
        onChange={(source) => sync.update({ source })}
        options={[
          { value: "robot", label: "Robot over Ethernet" },
          { value: "folder", label: "Folder (simulation, USB)" },
        ]}
      />
      <Toggle
        label={c.source === "folder" ? "Collect new logs from the folder automatically" : "Collect logs whenever the robot is plugged in"}
        hint="Checks every 15 seconds while Mayhem is open. Files are only copied once they stop growing."
        checked={c.autoPull}
        disabled={!desktop}
        onChange={(autoPull) => sync.update({ autoPull })}
      />
      <Toggle
        label="Take every new log"
        hint="Otherwise only the files you tick below, plus any matching the name filter."
        checked={c.collectAll}
        disabled={!desktop}
        onChange={(collectAll) => sync.update({ collectAll })}
      />
      {!c.collectAll && (
        <div className="mx-inline">
          <Toggle
            label="Also take future logs named"
            checked={c.includeNew}
            disabled={!desktop}
            onChange={(includeNew) => sync.update({ includeNew })}
          />
          <input
            aria-label="Filename contains"
            placeholder="e.g. FRC_2026"
            value={c.nameContains}
            disabled={!c.includeNew}
            onChange={(e) => sync.update({ nameContains: e.target.value })}
          />
        </div>
      )}
      {c.source === "folder" ? (
        <Field label="Folder on this computer">
          <div className="mx-inline">
            <input
              aria-label="Local log folder"
              placeholder="/path/to/robot/project/logs"
              value={c.folder}
              onChange={(e) => sync.update({ folder: e.target.value })}
            />
            <Button
              size="sm"
              disabled={!desktop}
              onClick={async () => {
                const { open } = await import("@tauri-apps/plugin-dialog");
                const folder = await open({ directory: true, multiple: false });
                if (typeof folder === "string") sync.update({ folder });
              }}
            >
              Choose…
            </Button>
          </div>
        </Field>
      ) : (
      <Field label="Log folder on the robot">
        <input
          aria-label="Log folder"
          list="mx-log-directories"
          placeholder="/home/lvuser/wpilogs"
          value={c.directory}
          disabled={sync.busy}
          onChange={(e) => sync.changeDirectory(e.target.value)}
        />
        <datalist id="mx-log-directories">
          <option value="/home/lvuser/wpilogs" />
          <option value="/U/wpilogs" />
          <option value="/home/lvuser/logs" />
          <option value="/u/logs" />
          <option value="/home/systemcore/logs">SystemCore (2027)</option>
        </datalist>
      </Field>
      )}
      <div className="mx-remote-head">
        <Button icon={RefreshCw} size="sm" disabled={!desktop || sync.busy} onClick={() => void sync.refresh()}>
          {sync.busy ? "Working…" : c.source === "folder" ? "List folder logs" : "List robot logs"}
        </Button>
        <Button
          icon={ArrowDownToLine}
          size="sm"
          disabled={!desktop || sync.busy || !selected}
          onClick={() => void sync.downloadSelected()}
        >
          Download selected ({selected})
        </Button>
        <span className="mx-remote-status" role="status">
          {sync.status}
          {sync.lastChecked && !sync.status && `Checked ${timeAgo(sync.lastChecked)}`}
        </span>
      </div>
      <RemoteLogs sync={sync} />
    </Panel>
  );
}

/** The logs on the robot (or in the folder): what each one is, which are matches, and how much is chosen. */
function RemoteLogs({ sync }: { sync: LogSync }) {
  const { config } = sync;
  if (!sync.remote.length)
    return (
      <div className="mx-remote-list">
        <p>{config.source === "folder" ? "List the folder to pick specific logs." : "List the robot’s files to pick specific logs."}</p>
      </div>
    );
  const chosen = new Set(config.selected);
  const logs = sync.remote.map((log) => ({ ...log, ...parseLogName(log.name) }));
  const matches = logs.filter((log) => log.match).map((log) => log.path);
  const allMatches = matches.every((path) => chosen.has(path));
  const size = (list: RemoteLog[]) => `${list.length} ${list.length === 1 ? "log" : "logs"}, ${formatBytes(list.reduce((sum, log) => sum + log.size, 0))}`;
  const picked = logs.filter((log) => chosen.has(log.path));
  return (
    <>
      <div className="mx-remote-list">
        {logs.map((log) => (
          <label key={log.path} className={log.match ? "match" : undefined}>
            <input type="checkbox" checked={chosen.has(log.path)} onChange={(e) => sync.toggleSelected(log.path, e.target.checked)} />
            <span className="mx-remote-name">
              <b>{log.name}</b>
              {log.time && (
                <small>
                  {[log.time.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }), log.event].filter(Boolean).join(" · ")}
                </small>
              )}
            </span>
            {log.match && <Badge tone="accent">{log.match}</Badge>}
            <small>{formatBytes(log.size)}</small>
          </label>
        ))}
      </div>
      <div className="mx-remote-head">
        {matches.length > 0 && (
          <Button size="sm" onClick={() => sync.select(matches, !allMatches)}>
            {allMatches ? "Clear match logs" : `Select match logs (${matches.length})`}
          </Button>
        )}
        <span className="mx-remote-status">{picked.length ? `${size(picked)} selected of ${size(logs)}` : size(logs)}</span>
      </div>
    </>
  );
}

/** What each upload detail keeps; every option drops repeated values and gzips the log. */
const DETAIL_HINTS: Record<UploadDetail, string> = {
  full: "Every value change is kept. Only exact repeats are dropped, then the log is compressed.",
  standard: "Also thins numbers logged faster than 100 Hz, keeping each 10 ms window's low, high and last value so peaks and brownouts survive.",
  light: "Smallest. Also thins poses and arrays to 50 Hz and big arrays (game pieces, vision) to 10 Hz. Booleans and console messages are never thinned.",
};

/** Sign in with 3256 Tools, who this computer is signed in as, and the device-token fallback. */
function TeamAccountField() {
  const { sync } = useLogLibrary();
  const [token, setToken] = useState("");
  const account = sync.account;
  if (!desktop)
    return (
      <Group label="Team account" hint="Sign in from the Mayhem desktop app to share logs with the team.">
        {null}
      </Group>
    );
  return (
    <Group
      label="Team account"
      hint={
        account
          ? account.method === "token"
            ? "This computer uses a device token. Sign out to forget it."
            : `This computer is listed as “${account.device}” in the team site's Logs › Connect Mayhem, where it can be revoked.`
          : "Opens the team website in your browser. Approve there and Mayhem can read and upload robot logs for the team."
      }
    >
      {account ? (
        <div className="mx-inline">
          <span>
            Signed in to team {account.team}
            {account.method === "token" ? " with a device token" : ` as ${account.name || account.email}`}
          </span>
          <Button size="sm" variant="ghost" icon={LogOut} onClick={() => void sync.signOut()}>
            Sign out
          </Button>
        </div>
      ) : sync.signingIn ? (
        <div className="mx-inline" role="status">
          <span>Finish signing in in your browser…</span>
          <Button size="sm" variant="ghost" onClick={sync.cancelSignIn}>
            Cancel
          </Button>
        </div>
      ) : (
        <div>
          <Button icon={LogIn} disabled={!sync.accountChecked} onClick={() => void sync.signIn()}>
            Sign in with 3256 Tools
          </Button>
          <details className="mx-advanced-disclosure">
            <summary>Use a device token instead (robots, CI)</summary>
            <form
              className="mx-inline"
              onSubmit={(e) => {
                e.preventDefault();
                void sync.saveDeviceToken(token).then((ok) => ok && setToken(""));
              }}
            >
              <input
                type="password"
                aria-label="Device token"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="mhm_…"
              />
              <Button size="sm" type="submit" disabled={!token.trim()}>
                Use token
              </Button>
            </form>
          </details>
        </div>
      )}
    </Group>
  );
}

/** A labelled group of controls. Unlike Field it is not a <label>, so clicking the caption presses nothing. */
function Group({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-field-group">
      <div className="mx-field">
        <span className="mx-field-label">{label}</span>
        {children}
      </div>
      {hint && <span className="mx-field-hint">{hint}</span>}
    </div>
  );
}

/** The team folder new uploads go into; the website files a recording there unless someone already filed it. */
function UploadFolderField({ sync }: { sync: LogSync }) {
  const [draft, setDraft] = useState(sync.config.uploadFolder);
  const [problem, setProblem] = useState("");
  const save = () => {
    try {
      const folder = normalizeFolder(draft) ?? "";
      setDraft(folder);
      setProblem("");
      if (folder !== sync.config.uploadFolder) sync.update({ uploadFolder: folder });
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Field
      label="Upload folder"
      hint={problem || "New uploads go into this team folder. Leave it empty to upload unfiled. Use / for a folder inside another."}
    >
      <input
        aria-label="Upload folder"
        aria-invalid={!!problem}
        placeholder="None (e.g. Week 2/Quals)"
        list="mx-upload-folders"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === "Enter" && save()}
      />
      <datalist id="mx-upload-folders">
        {sync.cloud.folders.map((f) => (
          <option key={f.name} value={f.name} />
        ))}
      </datalist>
    </Field>
  );
}

function UploadPanel() {
  const { sync, logs } = useLogLibrary();
  const c = sync.config;
  const uploaded = logs.filter((l) => l.upload === "uploaded").length;
  return (
    <Panel
      title="Team upload"
      icon={CloudUpload}
      actions={
        <Badge tone={sync.uploading ? "accent" : sync.queued ? "warn" : "neutral"}>
          {sync.uploading ? "Uploading…" : `${sync.queued} queued · ${uploaded} uploaded`}
        </Badge>
      }
    >
      <Toggle
        label="Upload new logs automatically"
        hint="Collected and imported logs join the upload queue. Failed uploads retry with backoff."
        checked={c.autoUpload}
        disabled={!desktop}
        onChange={(autoUpload) => sync.update({ autoUpload })}
      />
      <Field label="Team website">
        <input
          aria-label="Team website"
          placeholder={syncDefaults.site}
          value={c.site}
          onChange={(e) => sync.update({ site: e.target.value })}
          onBlur={() => sync.update({ site: teamSite(c.site) })}
        />
      </Field>
      <TeamAccountField />
      <Group label="Upload detail" hint={DETAIL_HINTS[c.uploadDetail]}>
        <Segmented<UploadDetail>
          label="Upload detail"
          value={c.uploadDetail}
          onChange={(uploadDetail) => sync.update({ uploadDetail })}
          options={[
            { value: "full", label: "Full", title: DETAIL_HINTS.full },
            { value: "standard", label: "Standard", title: DETAIL_HINTS.standard },
            { value: "light", label: "Light", title: DETAIL_HINTS.light },
          ]}
        />
      </Group>
      <UploadFolderField sync={sync} />
      <NumberField
        label="Largest upload"
        unit="MB"
        value={c.maxUploadMB}
        min={1}
        step={5}
        digits={0}
        change={(maxUploadMB) => sync.update({ maxUploadMB: Math.max(1, Math.round(maxUploadMB)) })}
      />
      <Toggle label="Pause uploads" checked={c.cloudPaused} onChange={(cloudPaused) => sync.update({ cloudPaused })} />
    </Panel>
  );
}

export { setRobotTab, type RobotTab } from "./robotTab";

function LimitsPanel({ s }: { s: SuiteState }) {
  const { project } = s;
  const fields = (keys: string[]) => Object.entries(resolveConstraints(project.robot.constraints)).flatMap(([key, value]) => {
    if (!keys.includes(key) || typeof value !== "number") return [];
    const [label, unit] = constraintLabels[key] ?? [key, ""];
    return (
      <NumberField
        key={key}
        label={label}
        unit={unit}
        value={value}
        digits={4}
        step={0.05}
        min={zeroAllowed.has(key) ? 0 : 0.001}
        change={(v) =>
          s.commit((p) => {
            (p.robot.constraints as unknown as Record<string, number>)[key] = v;
          })
        }
      />
    );
  });
  return (
    <Panel title="Robot dimensions" icon={SlidersHorizontal}>
      <div className="mx-grid-fields">
        <NumberField
          label="Robot length"
          value={project.robot.length}
          min={0.01}
          unit="m"
          change={(v) =>
            s.commit((p) => {
              p.robot.length = v;
            })
          }
        />
        <NumberField
          label="Robot width"
          value={project.robot.width}
          min={0.01}
          unit="m"
          change={(v) =>
            s.commit((p) => {
              p.robot.width = v;
            })
          }
        />
      </div>
      <h3 className="mx-subhead">Drive limits</h3>
      <div className="mx-grid-fields">
        {fields(["maxVelocity", "maxAcceleration", "maxAngularVelocity", "maxAngularAcceleration", "minVelocity", "handoffRadius"])}
      </div>
      <details className="mx-limit-group">
        <summary>Feedback gains</summary>
        <p className="mx-help">Gains affect the robot, not the ideal preview.</p>
        <div className="mx-grid-fields">{fields(["translationKp", "rotationKp", "crossTrackKp"])}</div>
      </details>
      <details className="mx-limit-group">
        <summary>Braking</summary>
        <div className="mx-grid-fields">{fields(["stopDeceleration", "stopLag"])}</div>
        <Toggle
          label="Slow down before slower steps"
          hint="Start braking before the handoff."
          checked={!!project.robot.constraints.anticipateSpeedCaps}
          onChange={(on) =>
            s.commit((p) => {
              p.robot.constraints.anticipateSpeedCaps = on;
            })
          }
        />
      </details>
    </Panel>
  );
}

export function RobotPage({ s, openChanges }: { s: SuiteState; openChanges: () => void }) {
  const { project } = s;
  const [tab, setTabState] = useState(savedRobotTab);
  const setTab = (next: RobotTab) => {
    setTabState(next);
    setRobotTab(next);
  };
  return (
    <div className="mx-page-scroll">
      <PageHeader title="Robot" subtitle={tab === "connection" ? "Read-only connection" : project.name} />
      <div className="mx-robot-tabs">
        <Segmented
          label="Robot section"
          value={tab}
          onChange={setTab}
          options={[
            { value: "now", label: "On the robot now", icon: Rocket },
            { value: "values", label: "Values", icon: ListTree },
            { value: "specs", label: "Specs & limits", icon: SlidersHorizontal },
            { value: "connection", label: "Connection", icon: Cable },
            { value: "logs", label: "Log collection", icon: HardDriveDownload },
          ]}
        />
      </div>
      {tab === "now" && <RobotNow openChanges={openChanges} />}
      {tab === "values" && <RobotValues />}
      {tab === "specs" && (
        <>
          <div className="mx-robot-grid mx-specs">
            <LimitsPanel s={s} />
            <SignalsEditor project={project} commit={s.commit} />
          </div>
          <p className="mx-foot-note">
            <Dot /> Lengths are in meters and angles in degrees; exported code uses meters and radians.
            Field coordinates use the blue-alliance origin.
          </p>
        </>
      )}
      {tab === "connection" && (
        <div className="mx-robot-grid">
          <ConnectionPanel />
        </div>
      )}
      {tab === "logs" && (
        <div className="mx-robot-grid">
          <CollectionPanel />
          <UploadPanel />
        </div>
      )}
    </div>
  );
}
