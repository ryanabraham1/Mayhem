import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Box, Cpu, Eraser, Gamepad2, Keyboard, ListChecks, PanelRightClose, PanelRightOpen, Pause, Radio, Play, RefreshCw, SlidersHorizontal, Square, Timer, TriangleAlert, Workflow, X, type LucideIcon } from "lucide-react";
import { FieldArt } from "../FieldArt";
import type { MachineManifest } from "../core/machines.ts";
import type { Season } from "../core/seasons.ts";
import type { Button as PadButton } from "../core/review/scenarios.ts";
import { buttonPurposes, KEYS, type LiveState, type Pad } from "../core/review/livesim.ts";
import { Button, EmptyState, IconButton, NumberField, Segmented, Toggle } from "../ui";
import type { LiveSim as Live } from "./useLiveSim";
import { openAppWindow } from "../windows";
import "./livesim.css";

// three.js loads with the 3D view, not with the app.
const Live3D = lazy(() => import("./Live3D").then((m) => ({ default: m.Live3D })));

const PAD_BUTTONS: PadButton[] = ["A", "B", "X", "Y", "LB", "RB", "LT", "RT", "Up", "Down", "Left", "Right", "Back", "Start"];
const ARROW: Partial<Record<PadButton, LucideIcon>> = { Up: ArrowUp, Down: ArrowDown, Left: ArrowLeft, Right: ArrowRight };
const VIEW_KEY = "mayhem.live-view.v1";
const CONTROLS_KEY = "mayhem.live-controls.v1";
const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be off (a private window): the choice still applies, it just isn't remembered.
  }
};
const savedView = (): "3d" | "2d" => {
  try {
    return localStorage.getItem(VIEW_KEY) === "2d" ? "2d" : "3d";
  } catch {
    return "3d";
  }
};

/** The page header's control while it runs: Stop. Everything else sits on the view. */
export function LiveActions({ live }: { live: Live }) {
  if (live.status !== "running" && live.status !== "stopping") return null;
  return (
    <>
      <Button
        icon={Radio}
        disabled={live.status !== "running"}
        title="Open Studio in a new window, streaming this sim's NetworkTables, to watch any signal while you drive"
        onClick={() => void openAppWindow("studio", { sim: true, title: "Studio" }).catch((e) => live.note(String(e), "bad"))}
      >
        Watch in Studio
      </Button>
      <Button icon={Square} disabled={live.status !== "running"} onClick={() => void live.stop()}>
        Stop
      </Button>
    </>
  );
}

/** A pane: a slim title bar (icon, title, actions) over its content. */
function Pane({ icon: Icon, title, actions, className = "", label, children }: { icon: LucideIcon; title: string; actions?: ReactNode; className?: string; label?: string; children: ReactNode }) {
  return (
    <section className={`mx-live-pane ${className}`} aria-label={label ?? title}>
      <header className="mx-live-pane-head">
        <Icon size={15} aria-hidden="true" />
        <h2>{title}</h2>
        {actions && <div className="mx-live-pane-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

/** One part of the controls pane: a quiet title, then its controls. */
function Section({ title, icon: Icon, aside, children }: { title: string; icon: LucideIcon; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="mx-live-section" aria-label={title}>
      <header>
        <Icon size={14} aria-hidden="true" />
        <h3>{title}</h3>
        {aside && <span className="mx-live-aside">{aside}</span>}
      </header>
      {children}
    </section>
  );
}

/** Which buttons and sticks are down right now on one controller. */
function PadView({ pad, label }: { pad: Pad; label: string }) {
  const on = (b: PadButton) => (b === "LT" ? pad.axes.leftTrigger > 0.5 : b === "RT" ? pad.axes.rightTrigger > 0.5 : pad.buttons.includes(b));
  const stick = (x: number, y: number, name: string) => (
    <svg className="mx-live-stick" viewBox="-1.25 -1.25 2.5 2.5" role="img" aria-label={`${name} stick ${x.toFixed(1)}, ${(-y).toFixed(1)}`}>
      <circle r="1" />
      <circle className="is-knob" cx={x * 0.7} cy={y * 0.7} r=".38" />
    </svg>
  );
  return (
    <div className="mx-live-pad" role="group" aria-label={label}>
      <span className="mx-live-pad-name">{label}</span>
      <div className="mx-live-pad-body">
        {stick(pad.axes.leftX, pad.axes.leftY, "Left")}
        {stick(pad.axes.rightX, pad.axes.rightY, "Right")}
        <div className="mx-live-buttons">
          {PAD_BUTTONS.map((b) => {
            const Arrow = ARROW[b];
            return (
              <span key={b} className={on(b) ? "is-on" : ""} aria-label={`${b}${on(b) ? " down" : ""}`}>
                {Arrow ? <Arrow size={10} aria-hidden="true" /> : b}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** The field from above, with the path the robot has driven. */
function LiveField({ live, season }: { live: Live; season: Season }) {
  const field = season.field;
  const pose = live.state?.pose;
  const [w, h] = [field.length + 0.6, field.width + 0.6];
  return (
    <div className="mx-live-2d">
      {/* Two layers: the field drawing never changes, so only the robot and its trail repaint on each tick. */}
      <div className="mx-live-field mx-auto-overlay" style={{ width: `min(100cqw, ${(100 * w) / h}cqh)`, aspectRatio: `${w} / ${h}` }} role="img" aria-label="Robot on the field">
        <svg className="mx-live-field-art" viewBox={`-.3 -.3 ${w} ${h}`} aria-hidden="true">
          <g transform={`translate(0 ${field.width}) scale(1 -1)`}>
            <FieldArt field={field} hideFuel />
          </g>
        </svg>
        <svg className="mx-live-field-robot" viewBox={`-.3 -.3 ${w} ${h}`} aria-hidden="true">
          {live.trail.length > 1 && <polyline className="is-after" points={live.trail.map((p) => `${p.x},${field.width - p.y}`).join(" ")} />}
          {pose && (
            <g className="mx-overlay-robot is-after" transform={`translate(${pose.x},${field.width - pose.y}) rotate(${(-pose.heading * 180) / Math.PI})`}>
              <rect x="-.42" y="-.42" width=".84" height=".84" rx=".06" />
              <path d="M-.12,-.17 L.15,0 L-.12,.17" fill="none" />
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}

/** In the view's title bar: the sim clock, the robot's mode and auto, pause. */
function Dock({ live, autos }: { live: Live; autos: string[] }) {
  const [auto, setAuto] = useState(autos[0] ?? "");
  useEffect(() => {
    if (!autos.includes(auto)) setAuto(autos[0] ?? "");
  }, [autos, auto]);
  const s = live.state;
  const mode = (next: LiveState["mode"]) =>
    next === "auto" && auto ? live.steps(["disabled", "wait 0.1", `select auto ${auto}`, "wait 0.2", "auto"], `Auto: ${auto}`) : live.steps([next]);
  return (
    <div className="mx-live-dock" role="toolbar" aria-label="Robot">
      <span className="mx-live-clock" aria-label="Sim clock">
        <i className={`mx-live-led is-${live.paused || live.speed < 0.8 ? "warn" : "good"}`} />
        <span className="mx-live-num">{(s?.time ?? 0).toFixed(1)} s</span>
        <span className="mx-live-speed">{live.paused ? "paused" : `${live.speed.toFixed(1)}×`}</span>
      </span>
      <Segmented
        label="Robot mode"
        value={s?.mode ?? "disabled"}
        onChange={mode}
        options={[
          { value: "disabled", label: "Disabled" },
          { value: "teleop", label: "Teleop" },
          { value: "auto", label: "Auto" },
        ]}
      />
      {autos.length > 0 && (
        <select className="mx-select-compact mx-live-auto" value={auto} onChange={(e) => setAuto(e.target.value)} aria-label="Auto to run" title={auto}>
          {autos.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
      )}
      <IconButton label={live.paused ? "Resume" : "Pause"} icon={live.paused ? Play : Pause} onClick={() => live.setPaused(!live.paused)} />
      {s?.estop && <span className="mx-live-flag">E-stopped</span>}
      {s?.physics?.tippedOver && <span className="mx-live-flag">Tipped over</span>}
    </div>
  );
}

/** Floating in the view's corner: the driver's controller, and the keyboard map on demand. */
function PadCard({ live }: { live: Live }) {
  const [keys, setKeys] = useState(false);
  return (
    <div className="mx-live-padcard">
      <div className="mx-live-padcard-head">
        <span>{live.gamepads[0] ? `Driver · ${live.gamepads[0]}` : "Driver · keyboard"}</span>
        <button type="button" className="mx-live-keys-toggle" aria-expanded={keys} onClick={() => setKeys(!keys)}>
          <Keyboard size={13} aria-hidden="true" /> Keys
        </button>
      </div>
      <PadView pad={live.pads.driver} label="Driver" />
      {live.gamepads.length > 1 && <PadView pad={live.pads.operator} label="Operator" />}
      {keys && (
        <dl className="mx-live-keys" aria-label="Keyboard">
          {KEYS.map((k) => (
            <div key={k.label}>
              <dt>
                <kbd>{k.label}</kbd>
              </dt>
              <dd>{k.does}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** Each machine's state now; a state's chip takes the machine there with the controller. */
function Machines({ live, machines }: { live: Live; machines: MachineManifest[] }) {
  if (!machines.length) return <p className="mx-live-hint">No state machines in tools/mayhem/machines.json.</p>;
  return (
    <div className="mx-live-machines">
      {machines.map((m) => {
        const now = live.state?.states[m.id];
        return (
          <div key={m.id} className="mx-live-machine" role="group" aria-label={m.name}>
            <div className="mx-live-machine-head">
              <span title={m.name}>{m.name}</span>
              <code title={now}>{now ?? "—"}</code>
            </div>
            <div className="mx-live-chips">
              {m.states.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`mx-live-chip ${now === s.id ? "is-on" : ""}`}
                  aria-pressed={now === s.id}
                  title={`Go to ${s.name}${s.description ? `: ${s.description}` : ""}`}
                  aria-label={`Go to ${m.name} ${s.name}`}
                  onClick={() => live.goTo(m, s.id)}
                >
                  {s.id}
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Tap or hold any controller button; each says what the robot's machines use it for. */
function Controller({ live, machines }: { live: Live; machines: MachineManifest[] }) {
  const [port, setPort] = useState<"0" | "1">("0");
  const [how, setHow] = useState<"tap" | "hold">("tap");
  const purposes = useMemo(() => buttonPurposes(machines), [machines]);
  const p = Number(port);
  const held = (b: PadButton) => live.held.some((h) => h.button === b && h.port === p);
  const press = (b: PadButton) => {
    if (how === "hold") live.hold(b, p);
    else live.steps([`${p ? "operator " : ""}press ${b}`], `Tapped ${b}${p ? " (operator)" : ""}`);
  };
  return (
    <>
      <div className="mx-live-row">
        <Segmented label="Controller" value={port} onChange={setPort} options={[{ value: "0", label: "Driver" }, { value: "1", label: "Operator" }]} />
        <Segmented label="Tap or hold" value={how} onChange={setHow} options={[{ value: "tap", label: "Tap" }, { value: "hold", label: "Hold" }]} />
      </div>
      <div className="mx-live-buttongrid">
        {PAD_BUTTONS.map((b) => {
          const does = p === 0 ? purposes.get(b)?.join(", ") : undefined;
          const verb = how === "tap" ? "Tap" : held(b) ? "Release" : "Hold";
          return (
            <button
              key={b}
              type="button"
              className={`mx-live-padbtn ${held(b) ? "is-on" : ""} ${does ? "" : "is-unused"}`}
              aria-pressed={how === "hold" ? held(b) : undefined}
              aria-label={`${verb} ${b}${p ? " on the operator controller" : ""}`}
              title={does ? `${b}: ${does}` : `${b}: not bound`}
              onClick={() => press(b)}
            >
              <strong>{ARROW[b] ? `D-pad ${b.toLowerCase()}` : b}</strong>
              <span>{does ?? "—"}</span>
            </button>
          );
        })}
      </div>
      {live.held.length > 0 && (
        <div className="mx-live-held">
          <span>Holding</span>
          {live.held.map((h) => (
            <button key={`${h.port}${h.button}`} type="button" className="mx-live-chip is-on" onClick={() => live.release(h.button, h.port)} aria-label={`Release ${h.button}`}>
              {h.port ? `Operator ${h.button}` : h.button}
              <X size={11} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** What the Driver Station and the field tell the robot: match time, game data, station, FMS, e-stop. */
function Match({ live }: { live: Live }) {
  const [seconds, setSeconds] = useState(135);
  const [fms, setFms] = useState(false);
  const [data, setData] = useState("");
  const [station, setStation] = useState("");
  const estop = live.state?.estop;
  return (
    <>
      <div className="mx-live-row is-end">
        <NumberField label="Match time" unit="s" value={seconds} change={setSeconds} min={0} step={1} digits={1} />
        <Button onClick={() => live.steps([`match time ${seconds}`], `Match time ${seconds} s`)}>Set</Button>
        <Button variant="ghost" onClick={() => live.steps(["match time 20"], "Match time 20 s (endgame)")}>
          Endgame
        </Button>
      </div>
      <div className="mx-live-row is-end">
        <label className="mx-field">
          <span className="mx-field-label">Game data</span>
          <input value={data} onChange={(e) => setData(e.target.value)} placeholder="None" />
        </label>
        <Button onClick={() => live.steps([`game data ${data}`], `Game data "${data}"`)}>Set</Button>
      </div>
      <div className="mx-live-row is-end">
        <label className="mx-field">
          <span className="mx-field-label">Driver station</span>
          <select
            value={station}
            onChange={(e) => {
              setStation(e.target.value);
              live.steps([`station ${e.target.value}`], `Driver station ${e.target.value}`);
            }}
          >
            <option value="" disabled>
              Choose
            </option>
            {["blue", "red"].flatMap((a) =>
              [1, 2, 3].map((n) => (
                <option key={`${a}${n}`} value={`${a} ${n}`}>
                  {`${a === "blue" ? "Blue" : "Red"} ${n}`}
                </option>
              )),
            )}
          </select>
        </label>
      </div>
      <div className="mx-live-row is-between">
        <Toggle
          label="Field (FMS) attached"
          checked={fms}
          onChange={(on) => {
            setFms(on);
            live.steps([`fms ${on ? "on" : "off"}`], on ? "FMS attached" : "FMS detached");
          }}
        />
        <Button variant={estop ? "secondary" : "danger"} onClick={() => live.steps([estop ? "estop off" : "estop"], estop ? "E-stop cleared" : "E-stop")}>
          {estop ? "Clear e-stop" : "E-stop"}
        </Button>
      </div>
    </>
  );
}

/** Simulated sensors: a digital or analog input, or any WPILib simulated device's value. */
function Sensors({ live }: { live: Live }) {
  const [dio, setDio] = useState(0);
  const [ai, setAi] = useState(0);
  const [volts, setVolts] = useState(2.5);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [find, setFind] = useState("");
  const devices = Object.entries(live.devices ?? {});
  const matching = devices.filter(([name]) => name.toLowerCase().includes(find.trim().toLowerCase()));
  const shown = matching.slice(0, 12);
  return (
    <>
      <div className="mx-live-row is-end">
        <NumberField label="Digital input" value={dio} change={setDio} min={0} step={1} digits={0} />
        <Button onClick={() => live.steps([`set DIO ${dio} true`], `DIO ${dio} on`)}>On</Button>
        <Button onClick={() => live.steps([`set DIO ${dio} false`], `DIO ${dio} off`)}>Off</Button>
      </div>
      <div className="mx-live-row is-end">
        <NumberField label="Analog input" value={ai} change={setAi} min={0} step={1} digits={0} />
        <NumberField label="Volts" unit="V" value={volts} change={setVolts} min={0} step={0.1} digits={2} />
        <Button onClick={() => live.steps([`set AI ${ai} ${volts}`], `AI ${ai} at ${volts} V`)}>Set</Button>
      </div>
      <div className="mx-live-row is-between">
        <span className="mx-live-hint">{live.devices ? `${devices.length} simulated devices` : "WPILib simulated devices"}</span>
        <Button size="sm" variant="ghost" icon={RefreshCw} onClick={live.readDevices}>
          {live.devices ? "Refresh" : "List devices"}
        </Button>
      </div>
      {live.devices && devices.length > 0 && (
        <input className="mx-live-find" type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a device" aria-label="Find a device" />
      )}
      {shown.map(([name, values]) => (
        <details key={name} className="mx-live-device">
          <summary title={name}>{name}</summary>
          {Object.entries(values).map(([key, value]) => {
            const settable = key.startsWith(">") || key.startsWith("<>");
            const k = key.replace(/^(<>|<|>)/, "");
            const id = `${name}/${k}`;
            const text = edits[id] ?? String(value);
            return (
              <div key={key} className="mx-live-device-value">
                <span title={k}>{k}</span>
                {settable ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      live.steps([`set "${name}" "${k}" ${text}`], `${name} ${k} = ${text}`);
                    }}
                  >
                    <input aria-label={`${name} ${k}`} title="Enter to set" value={text} onChange={(e) => setEdits({ ...edits, [id]: e.target.value })} />
                  </form>
                ) : (
                  <code>{String(value)}</code>
                )}
              </div>
            );
          })}
        </details>
      ))}
      {matching.length > shown.length && <p className="mx-live-hint">{matching.length - shown.length} more; narrow the search to see them.</p>}
    </>
  );
}

function Activity({ live }: { live: Live }) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [live.events]);
  return (
    <ol className="mx-live-events" ref={list} aria-label="Activity">
      {live.events.map((e, i) => (
        <li key={i} className={e.tone ? `is-${e.tone}` : ""}>
          <span className="mx-live-time">{e.time.toFixed(1)}</span>
          <span>{e.text}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The robot code on this computer, running live in its own simulation: drive it with the keyboard
 * or a game controller (through the team's own bindings, since it is the team's own code), watch
 * it in 3D, send a machine to a state, press any button, set what the field and sensors say.
 * Before it starts: what it does, and Start.
 */
export function LiveBody({ live, machines, autos, season }: { live: Live; machines: MachineManifest[]; autos: string[]; season: Season }) {
  const [alliance, setAlliance] = useState<"blue" | "red">("blue");
  const [view, setView] = useState(savedView);
  const [controls, setControls] = useState(() => {
    try {
      return localStorage.getItem(CONTROLS_KEY) !== "hidden";
    } catch {
      return true;
    }
  });
  const showControls = (on: boolean) => {
    setControls(on);
    remember(CONTROLS_KEY, on ? "shown" : "hidden");
  };
  const { show3d } = live;
  useEffect(() => {
    show3d(view === "3d");
    remember(VIEW_KEY, view);
  }, [view, show3d]);

  if (live.status !== "running" && live.status !== "stopping") {
    const busy = live.status === "building" || live.status === "starting";
    return (
      <div className="mx-live-start">
        <EmptyState
          icon={Gamepad2}
          title="Drive the robot code live"
          action={
            <div className="mx-empty-actions">
              <Segmented label="Alliance" value={alliance} onChange={setAlliance} options={[{ value: "blue", label: "Blue" }, { value: "red", label: "Red" }]} />
              <Button variant="primary" icon={Play} disabled={busy} onClick={() => void live.start({ alliance, field: true })}>
                {live.status === "building" ? "Building…" : live.status === "starting" ? "Starting…" : "Start"}
              </Button>
            </div>
          }
        >
          Builds the code on this computer and runs it in real time on the field. Drive with the keyboard or a controller, change modes and jump to any state.
        </EmptyState>
        {live.status === "building" && <p className="mx-live-hint">The first build takes a few minutes; later starts reuse it.</p>}
        {live.log && !busy && (
          <p className="mx-live-hint">
            Last run's log: <code>{live.log}</code>
          </p>
        )}
        {live.error && (
          <div className="mx-callout is-bad mx-live-failure" role="alert">
            <TriangleAlert size={16} aria-hidden="true" />
            <pre>{live.error}</pre>
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={`mx-live-ws ${controls ? "" : "is-wide"}`}>
      <Pane
        icon={Box}
        title="Field"
        className="mx-live-view"
        actions={
          <>
            <Dock live={live} autos={autos} />
            {view === "2d" && <IconButton label="Clear path" icon={Eraser} onClick={live.clearTrail} />}
            <Segmented label="View" value={view} onChange={setView} options={[{ value: "3d", label: "3D" }, { value: "2d", label: "2D" }]} />
            {!controls && <IconButton label="Show controls" icon={PanelRightOpen} onClick={() => showControls(true)} />}
          </>
        }
      >
        <div className="mx-live-viewport">
          {view === "3d" ? (
            <Suspense fallback={<p className="mx-live-3d-status">Loading 3D…</p>}>
              <Live3D scene={live.scene} pose={live.state?.pose} season={season} red={alliance === "red"} speed={live.paused ? 1 : live.speed} onFlat={() => setView("2d")} />
            </Suspense>
          ) : (
            <LiveField live={live} season={season} />
          )}
          <PadCard live={live} />
        </div>
      </Pane>
      {controls && (
      <Pane icon={SlidersHorizontal} title="Controls" className="mx-live-inspector" label="Live controls" actions={<IconButton label="Hide controls" icon={PanelRightClose} onClick={() => showControls(false)} />}>
        <div className="mx-live-scroll">
          <Section title="States" icon={Workflow} aside="Click one to go there">
            <Machines live={live} machines={machines} />
          </Section>
          <Section title="Controller" icon={Gamepad2}>
            <Controller live={live} machines={machines} />
          </Section>
          <Section title="Match" icon={Timer}>
            <Match live={live} />
          </Section>
          <Section title="Sensors" icon={Cpu}>
            <Sensors live={live} />
          </Section>
          <Section title="Activity" icon={ListChecks}>
            <Activity live={live} />
          </Section>
        </div>
      </Pane>
      )}
    </div>
  );
}
