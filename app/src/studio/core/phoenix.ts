/**
 * Live data from CTRE's Phoenix Diagnostics server (port 1250 on the robot): Phoenix 6 devices and their signals,
 * as AdvantageScope's Phoenix source reads them. Devices are listed every second; each device's signal list is
 * read once; signal values ("plot" data) are polled every 50 ms, for the signals in use (low bandwidth) or all of
 * them (logging). Fields are named "Phoenix6/<device>/<signal>", the same as AdvantageScope, so its layouts and
 * Studio's dashboards carry over. Times are seconds since the connection began.
 */
import type { LiveLog } from "./live.ts";
import { encodeValue } from "./live.ts";
import type { LiveState, LiveSubscribeMode } from "./nt4.ts";
import { robotAddress } from "./nt4.ts";
import { PHOENIX_ENUMS } from "./phoenixEnums.ts";

export const PHOENIX_PORT = 1250;
export const PHOENIX_PREFIX = "Phoenix6";
const DEVICES_MS = 1000;
const DEVICES_TIMEOUT = 3000;
const SIGNALS_TIMEOUT = 3000;
const PLOT_MS = 50;
const PLOT_TIMEOUT = PLOT_MS - 10;

/** Fetches `/?<query>` from the diagnostics server at `address` ("host:port") and returns the parsed JSON. */
export type PhoenixTransport = (address: string, query: string, timeoutMs: number) => Promise<unknown>;

/** Plain fetch (the browser build, where the server's CORS headers allow it). */
export const fetchTransport: PhoenixTransport = async (address, query, timeoutMs) => {
  const res = await fetch(`http://${address}/?${query}`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Phoenix Diagnostics answered ${res.status}`);
  return res.json();
};

export interface PhoenixDevice {
  CANbus: string;
  CANivoreDevName: string;
  ID: number;
  Model: string;
  Name: string;
  IsPROApplication: boolean;
}

export interface PhoenixSignal {
  Id: number;
  Name: string;
  Summary: string;
  Units: string;
}

interface PhoenixPoint {
  Ordinal: number;
  Timestamp: number;
  Signals: Record<string, number>;
}

interface Reply {
  GeneralReturn?: { Error: number; ErrorMessage?: string };
}

/** A device's field folder name, as AdvantageScope names it: "TalonFX-3", "CANivore-drive/Pigeon2-1". */
export function phoenixDeviceName(device: PhoenixDevice): string {
  let name = device.Model.replaceAll(" ", "");
  const lower = name.toLowerCase();
  if (lower.startsWith("cancoder")) name = "CANcoder";
  else if (lower.startsWith("talonfxs")) name = "TalonFXS";
  else if (lower.startsWith("talonfx")) name = "TalonFX";
  else if (lower.startsWith("pigeon2")) name = "Pigeon2";
  else if (lower.startsWith("canrange") || lower.startsWith("canrage")) name = "CANrange";
  else if (lower.startsWith("candi")) name = "CANdi";
  name = `${name}-${device.Name.startsWith(device.Model) ? device.ID : device.Name}`;
  if (device.CANivoreDevName) name = `CANivore-${device.CANivoreDevName}/${name}`;
  return name;
}

/** The value Studio records for a signal sample: enum signals become their names. */
export function phoenixValue(signal: string, value: number): { type: "double" | "string"; value: number | string } {
  const names = PHOENIX_ENUMS[signal];
  return names ? { type: "string", value: names[value] ?? "" } : { type: "double", value };
}

/** "host:port" of the diagnostics server for what the person typed (team number, "sim", address). */
export function phoenixAddress(address: string): string {
  const { host } = robotAddress(address);
  const port = /:(\d+)$/.exec(address.trim());
  return `${host}:${port ? port[1] : PHOENIX_PORT}`;
}

export interface PhoenixOptions {
  address: string;
  log: LiveLog;
  onState(state: LiveState, detail?: string): void;
  transport?: PhoenixTransport;
  mode?: LiveSubscribeMode;
}

interface Device {
  info: PhoenixDevice;
  signals: PhoenixSignal[] | null;
  loading: boolean;
  busy: boolean;
  /** Newest point time recorded, so overlapping replies don't record a point twice. */
  last: number;
}

/** Polls a Phoenix Diagnostics server into `log` until `close()`. Same shape as NT4Recorder for the store. */
export class PhoenixRecorder {
  readonly options: PhoenixOptions;
  readonly address: string;
  private transport: PhoenixTransport;
  private devices = new Map<string, Device>();
  private wanted = new Set<string>();
  private mode: LiveSubscribeMode;
  private closed = false;
  private connected = false;
  private devicesTimer: ReturnType<typeof setInterval>;
  private plotTimer: ReturnType<typeof setInterval>;
  /** performance.now() (ms) when the connection began; recording time zero. */
  private startReal: number | null = null;
  /** The server's clock (s) at recording time zero, set from the first plot data. */
  private startServer: number | null = null;

  constructor(options: PhoenixOptions) {
    this.options = options;
    this.address = phoenixAddress(options.address);
    this.transport = options.transport ?? fetchTransport;
    this.mode = options.mode ?? "logging";
    options.onState("connecting");
    void this.pollDevices();
    this.devicesTimer = setInterval(() => void this.pollDevices(), DEVICES_MS);
    this.plotTimer = setInterval(() => this.pollPlots(), PLOT_MS);
  }

  serverNow(): number | null {
    return this.startReal === null ? null : (performance.now() - this.startReal) / 1000;
  }

  setMode(mode: LiveSubscribeMode) {
    this.mode = mode;
  }

  setWanted(names: Iterable<string>) {
    this.wanted = new Set(names);
  }

  /** Phoenix Diagnostics is read-only here: nothing is tuned. */
  tuned(): Map<string, number | boolean | string> {
    return new Map();
  }

  private async request<T extends Reply>(query: string, timeout: number): Promise<T> {
    const reply = (await this.transport(this.address, query, timeout)) as T;
    if (!reply || typeof reply !== "object") throw new Error("Phoenix Diagnostics sent no data");
    if (reply.GeneralReturn && reply.GeneralReturn.Error !== 0) throw new Error(reply.GeneralReturn.ErrorMessage || `Phoenix Diagnostics error ${reply.GeneralReturn.Error}`);
    return reply;
  }

  private query(action: string, d: PhoenixDevice, extra = "") {
    return `action=${action}&model=${encodeURIComponent(d.Model)}&id=${d.ID}&canbus=${encodeURIComponent(d.CANbus)}${extra}`;
  }

  private async pollDevices() {
    let list: PhoenixDevice[];
    try {
      list = (await this.request<Reply & { DeviceArray: PhoenixDevice[] }>("action=getdevices", DEVICES_TIMEOUT)).DeviceArray ?? [];
    } catch (e) {
      if (this.closed) return;
      const was = this.connected;
      this.connected = false;
      this.options.onState(was ? "disconnected" : "connecting", `No Phoenix Diagnostics server at ${this.address}${e instanceof Error && e.message ? ` (${e.message})` : ""}. Retrying…`);
      return;
    }
    if (this.closed) return;
    if (!this.connected) {
      this.connected = true;
      if (this.startReal === null) this.startReal = performance.now();
      this.options.onState("connected");
    }
    for (const info of list) {
      // Phoenix 6 devices run the "pro" application whatever their license; Phoenix 5 devices list no signals.
      if (!info.IsPROApplication) continue;
      const name = phoenixDeviceName(info);
      let d = this.devices.get(name);
      if (!d) this.devices.set(name, (d = { info, signals: null, loading: false, busy: false, last: -Infinity }));
      if (!d.signals?.length && !d.loading) void this.loadSignals(name, d);
    }
  }

  private async loadSignals(name: string, d: Device) {
    d.loading = true;
    try {
      const signals = (await this.request<Reply & { Signals: PhoenixSignal[] }>(this.query("getsignals", d.info), SIGNALS_TIMEOUT)).Signals ?? [];
      if (this.closed) return;
      d.signals = signals;
      const at = (this.serverNow() ?? 0) * 1e6;
      for (const s of signals) {
        const meta = s.Units ? JSON.stringify({ units: s.Units, description: s.Summary }) : "";
        this.options.log.entry(`${PHOENIX_PREFIX}/${name}/${s.Name}`, PHOENIX_ENUMS[s.Name] ? "string" : "double", meta, at);
      }
    } catch {
      /* tried again with the next device list */
    } finally {
      d.loading = false;
    }
  }

  /** The signals to read for each device now. */
  private plan(): [string, Device, PhoenixSignal[]][] {
    const out: [string, Device, PhoenixSignal[]][] = [];
    for (const [name, d] of this.devices) {
      if (!d.signals?.length) continue;
      const prefix = `${PHOENIX_PREFIX}/${name}/`;
      const signals = this.mode === "logging" ? d.signals : d.signals.filter((s) => this.wanted.has(prefix + s.Name) || this.wanted.has(`/${prefix}${s.Name}`));
      if (signals.length) out.push([name, d, signals]);
    }
    return out;
  }

  private pollPlots() {
    if (!this.connected || this.closed) return;
    const plan = this.plan();
    // Requests for each device are spread over the period, as AdvantageScope does.
    plan.forEach(([name, d, signals], i) => {
      setTimeout(() => void this.readPlot(name, d, signals), (PLOT_MS / plan.length) * i);
    });
  }

  private async readPlot(name: string, d: Device, signals: PhoenixSignal[]) {
    if (d.busy || this.closed) return;
    d.busy = true;
    try {
      const reply = await this.request<Reply & { Points: PhoenixPoint[] }>(this.query("plotpro", d.info, `&signals=${signals.map((s) => s.Id).join(",")}&resolution=${PLOT_MS}`), PLOT_TIMEOUT);
      if (this.closed) return;
      this.record(name, d, signals, reply.Points ?? []);
    } catch {
      /* a slow reply: the next poll reads again */
    } finally {
      d.busy = false;
    }
  }

  private record(name: string, d: Device, signals: PhoenixSignal[], points: PhoenixPoint[]) {
    if (!points.length) return;
    if (this.startServer === null && this.startReal !== null) this.startServer = points[points.length - 1].Timestamp - (performance.now() - this.startReal) / 1000;
    // The device's newest point is well before one already recorded: the robot rebooted and its clock began again.
    const newest = points[points.length - 1].Timestamp;
    if (newest < d.last - 1 && this.startReal !== null) {
      const start = newest - (performance.now() - this.startReal) / 1000;
      // Another device may have found the new clock already: one timeline for all of them.
      if (Math.abs(start - (this.startServer ?? 0)) > 1) this.startServer = start;
      d.last = -Infinity;
    }
    const zero = this.startServer ?? 0;
    const byId = new Map(signals.map((s) => [s.Id, s]));
    const log = this.options.log;
    for (const p of points) {
      if (!(p.Timestamp > d.last)) continue;
      d.last = p.Timestamp;
      const t = p.Timestamp - zero;
      if (t < 0) continue;
      for (const [id, raw] of Object.entries(p.Signals)) {
        const s = byId.get(Number(id));
        if (!s || typeof raw !== "number") continue;
        const { type, value } = phoenixValue(s.Name, raw);
        const payload = encodeValue(type, value);
        if (!payload) continue;
        const entry = log.entry(`${PHOENIX_PREFIX}/${name}/${s.Name}`, type, s.Units ? JSON.stringify({ units: s.Units, description: s.Summary }) : "", t * 1e6);
        log.append(entry, t * 1e6, payload);
      }
    }
  }

  close() {
    this.closed = true;
    clearInterval(this.devicesTimer);
    clearInterval(this.plotTimer);
    this.options.onState("disconnected");
  }
}
