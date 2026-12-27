/** A NetworkTables 4 client that records everything the robot publishes into a LiveLog.
 * Spec: allwpilib ntcore/doc/networktables4.adoc. Values arrive as MessagePack [topic id, server time µs,
 * type, value]; topics are announced as JSON. Topic id -1 carries the time sync. */
import { decodeNT4, nt4Ping } from "../../suite/core/nt4.ts";
import { encodeValue, logType, type LiveLog } from "./live.ts";

export type LiveState = "connecting" | "connected" | "disconnected";

export interface NT4Options {
  /** Team number, "localhost"/"sim", or a host name or IP, optionally with :port. */
  address: string;
  log: LiveLog;
  onState: (state: LiveState, detail?: string) => void;
  /** Client name the robot sees. */
  client?: string;
  /** "logging" (default): every topic's values. "lowBandwidth": every topic's name, but values only for the
   * topics `setWanted` names (AdvantageScope's default live mode). */
  mode?: LiveSubscribeMode;
  /** Put before every topic's name in the recording ("DS:" for the FIRST Driver Station, as its own logs name them). */
  prefix?: string;
}

export type LiveSubscribeMode = "logging" | "lowBandwidth";

/** Topics always subscribed in low-bandwidth mode: struct schemas and the robot's enabled state (AdvantageScope
 * subscribes the same, so the timeline shows enabled periods and structs decode). */
export const LOW_BANDWIDTH_ALWAYS = [
  "/.schema/",
  "/AdvantageKit/.schema/",
  "/AdvantageKit/Timestamp",
  "/AdvantageKit/DriverStation/Enabled",
  "/AdvantageKit/DriverStation/Autonomous",
  "/AdvantageKit/DriverStation/Test",
  "/FMSInfo/FMSControlData",
  "/DriverStation/ControlWord",
  "/Dscomm/Control",
  "/Netcomm/Control",
];

/** How often the clock is synced, and how many syncs in a row may go unanswered before the robot counts as gone
 * (the spec's connection aliveness check: a robot that loses power never closes the socket). */
const SYNC_MS = 1000;
const MAX_UNANSWERED = 3;

/** NetworkTables type ids, for values sent to the robot. */
const NT_TYPE_ID: Record<string, number> = { boolean: 0, double: 1, int: 2, float: 3, string: 4, json: 4 };

/** MessagePack for one value message [id, time, type, value] (just what publishing needs). */
function packValue(id: number, timeUs: number, typeId: number, value: number | boolean | string): Uint8Array<ArrayBuffer> {
  const out: number[] = [0x94];
  const int = (n: number) => {
    if (n >= 0 && n <= 0x7f) out.push(n);
    else if (n < 0 && n >= -32) out.push(n & 0xff);
    else {
      const b = new Uint8Array(9);
      b[0] = 0xd3;
      new DataView(b.buffer).setBigInt64(1, BigInt(Math.trunc(n)));
      out.push(...b);
    }
  };
  int(id);
  int(Math.round(timeUs));
  int(typeId);
  if (typeof value === "boolean") out.push(value ? 0xc3 : 0xc2);
  else if (typeof value === "string") {
    const t = new TextEncoder().encode(value);
    if (t.length < 32) out.push(0xa0 | t.length);
    else if (t.length < 256) out.push(0xd9, t.length);
    else if (t.length < 65536) out.push(0xda, t.length >> 8, t.length & 0xff);
    else out.push(0xdb, (t.length >>> 24) & 0xff, (t.length >> 16) & 0xff, (t.length >> 8) & 0xff, t.length & 0xff);
    out.push(...t);
  } else if (typeId === 2) int(value);
  else if (typeId === 3) {
    const b = new Uint8Array(5);
    b[0] = 0xca;
    new DataView(b.buffer).setFloat32(1, value);
    out.push(...b);
  } else {
    const b = new Uint8Array(9);
    b[0] = 0xcb;
    new DataView(b.buffer).setFloat64(1, value);
    out.push(...b);
  }
  return Uint8Array.from(out);
}

/** "3256" → 10.32.56.2, "sim" → 127.0.0.1, anything else as written. Port 5810 unless given. */
export function robotAddress(address: string, defaultPort = 5810): { host: string; port: number } {
  const raw = address.trim();
  const portMatch = /:(\d+)$/.exec(raw);
  const port = portMatch ? Number(portMatch[1]) : defaultPort;
  const host = portMatch ? raw.slice(0, portMatch.index) : raw;
  if (/^(sim|simulator|localhost)$/i.test(host) || host === "") return { host: "127.0.0.1", port };
  if (/^\d{1,5}$/.test(host)) {
    const team = Number(host);
    return { host: `10.${Math.floor(team / 100)}.${team % 100}.2`, port };
  }
  return { host, port };
}

interface Topic {
  name: string;
  type: string;
  /** The type as NetworkTables names it ("int", not "int64"). */
  ntType: string;
  properties: string;
}

/** Connects and keeps reconnecting until `close()`. */
export class NT4Recorder {
  private ws: WebSocket | null = null;
  private topics = new Map<number, Topic>();
  private mode: LiveSubscribeMode;
  /** Topic names (or folder prefixes) whose values are wanted in low-bandwidth mode. */
  private wanted = new Set<string>();
  /** The low-bandwidth value subscription's id; each change of `wanted` replaces it. */
  private dataSubuid = 10;
  /** Topics announced before this connection's clock was known: recorded once it is. */
  private announcedEarly: Topic[] = [];
  /** Values this client publishes (tuning): name → publisher id, type and the last value sent. */
  private published = new Map<string, { pubuid: number; ntType: string; value: number | boolean | string }>();
  private nextPubuid = 1;
  private closed = false;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private syncTimer: ReturnType<typeof setInterval> | undefined;
  /** Syncs sent since the robot was last heard from. */
  private unanswered = 0;
  private delay = 500;
  /** Server time = local time (µs) + offset. */
  private offset: number | null = null;
  private rtt = Infinity;
  /**
   * Added to the robot's timestamps to place them on the recording's timeline. Zero until the robot's clock
   * jumps (its program restarted and its clock began again): then later values continue after the earlier ones,
   * at the right distance in real time, instead of landing on top of them.
   */
  private shift = 0;
  /** The previous connection's clock offset, to tell a restarted robot from a reconnect to the same one. */
  private lastOffset: number | null = null;
  /** Values that arrive on a new connection before its clock is known. */
  private pending: ArrayBuffer[] | null = null;
  readonly options: NT4Options;
  readonly host: string;
  readonly port: number;

  constructor(options: NT4Options) {
    this.options = options;
    const { host, port } = robotAddress(options.address);
    this.host = host;
    this.port = port;
    this.mode = options.mode ?? "logging";
    this.connect();
  }

  /** The robot's clock now, seconds, once synced. */
  serverNow(): number | null {
    return this.offset === null ? null : (performance.now() * 1000 + this.offset + this.shift) / 1e6;
  }

  private connect() {
    if (this.closed) return;
    this.options.onState("connecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(`ws://${this.host}:${this.port}/nt/${encodeURIComponent(this.options.client ?? "MayhemStudio")}`, ["v4.1.networktables.first.wpi.edu", "networktables.first.wpi.edu"]);
    } catch (e) {
      this.options.onState("disconnected", e instanceof Error ? e.message : String(e));
      this.schedule();
      return;
    }
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    ws.onopen = () => {
      this.delay = 500;
      this.topics.clear();
      if (this.offset !== null) this.lastOffset = this.offset;
      this.offset = null;
      this.rtt = Infinity;
      this.pending = [];
      this.options.onState("connected");
      this.announcedEarly = [];
      ws.send(JSON.stringify(this.subscriptions()));
      // Tuned values carry over a reconnect: publish them again. Their values wait for the time sync (onBinary).
      if (this.published.size) this.send([...this.published].map(([name, p]) => ({ method: "publish", params: { name, pubuid: p.pubuid, type: p.ntType, properties: {} } })));
      this.unanswered = 0;
      this.sync();
      this.syncTimer = setInterval(() => {
        if (this.unanswered >= MAX_UNANSWERED) lost();
        else this.sync();
      }, SYNC_MS);
    };
    ws.onmessage = (event) => {
      this.unanswered = 0;
      if (typeof event.data === "string") this.onText(event.data);
      else this.onBinary(event.data as ArrayBuffer);
    };
    const lost = () => {
      // Closing a dead connection can take long to finish: don't wait for it, or hear from it again.
      ws.onclose = ws.onmessage = ws.onerror = null;
      ws.close();
      clearInterval(this.syncTimer);
      if (this.ws === ws) this.ws = null;
      if (this.closed) return;
      this.options.onState("disconnected", `No robot at ${this.host}:${this.port}. Retrying…`);
      this.schedule();
    };
    ws.onclose = lost;
    ws.onerror = () => ws.close();
  }

  private schedule() {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => this.connect(), this.delay);
    this.delay = Math.min(5000, this.delay * 1.6);
  }

  private sync() {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.unanswered++;
    this.ws.send(nt4Ping(performance.now() * 1000));
  }

  /** The subscribe messages for the current mode. */
  private subscriptions() {
    if (this.mode === "logging") return [{ method: "subscribe", params: { topics: [""], subuid: 1, options: { all: true, prefix: true } } }];
    return [
      { method: "subscribe", params: { topics: [""], subuid: 2, options: { topicsonly: true, prefix: true } } },
      this.dataSubscription(),
    ];
  }

  private dataSubscription() {
    const prefix = this.options.prefix ?? "";
    const topics = [...new Set([...LOW_BANDWIDTH_ALWAYS, ...this.wanted])].map((t) => (t.startsWith(prefix) ? t.slice(prefix.length) : t));
    return { method: "subscribe", params: { topics, subuid: this.dataSubuid, options: { prefix: true, periodic: 0.02 } } };
  }

  private send(messages: object[]) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(messages));
  }

  /** "logging": every value of every topic. "lowBandwidth": names of every topic, values of the wanted ones. */
  setMode(mode: LiveSubscribeMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.send([1, 2, this.dataSubuid].map((subuid) => ({ method: "unsubscribe", params: { subuid } })));
    this.dataSubuid++;
    this.send(this.subscriptions());
  }

  getMode(): LiveSubscribeMode {
    return this.mode;
  }

  /** The topics (exact names or folder prefixes) whose values low-bandwidth mode receives. */
  setWanted(names: Iterable<string>) {
    const next = new Set(names);
    if (next.size === this.wanted.size && [...next].every((n) => this.wanted.has(n))) return;
    this.wanted = next;
    if (this.mode !== "lowBandwidth") return;
    const old = this.dataSubuid++;
    this.send([this.dataSubscription(), { method: "unsubscribe", params: { subuid: old } }]);
  }

  /** The NetworkTables type of an announced topic ("double", "boolean", "string", …). */
  topicType(name: string): string | undefined {
    for (const t of this.topics.values()) if (t.name === name) return t.ntType;
    return this.published.get(name)?.ntType;
  }

  /** The announced topic's properties (JSON), e.g. to read its "mutable" flag. */
  topicProperties(name: string): Record<string, unknown> | undefined {
    for (const t of this.topics.values())
      if (t.name === name) {
        try {
          return JSON.parse(t.properties);
        } catch {
          return {};
        }
      }
    return undefined;
  }

  /** Values this client is publishing to the robot (tuning), by topic name. */
  tuned(): Map<string, number | boolean | string> {
    return new Map([...this.published].map(([name, p]) => [name, p.value]));
  }

  /**
   * Sends a value to the robot: publishes the topic (once) and sets it. The value is also recorded locally, so the
   * views show it at once. Republished after a reconnect until `unpublish`.
   */
  publish(name: string, ntType: string, value: number | boolean | string) {
    const typeId = NT_TYPE_ID[ntType];
    if (typeId === undefined) throw new Error(`Can't send a ${ntType} value`);
    if (typeId === 2 && typeof value === "number") value = Math.trunc(value);
    let p = this.published.get(name);
    const open = this.ws?.readyState === WebSocket.OPEN;
    if (!p) {
      p = { pubuid: this.nextPubuid++, ntType, value };
      this.published.set(name, p);
      if (open) this.send([{ method: "publish", params: { name, pubuid: p.pubuid, type: ntType, properties: {} } }]);
    }
    p.value = value;
    // Until the clock is known the value waits: a timestamp of 0 would make it a default the robot's own value beats.
    if (this.offset !== null) {
      const serverUs = performance.now() * 1000 + this.offset;
      if (open) this.ws!.send(packValue(p.pubuid, serverUs, typeId, value));
      const type = logType(ntType);
      const payload = encodeValue(type, value);
      if (payload) {
        const at = Math.max(0, serverUs + this.shift);
        const log = this.options.log;
        log.append(log.entry(name, type, this.topicPropertiesText(name), at), at, payload);
      }
    }
  }

  private topicPropertiesText(name: string): string {
    for (const t of this.topics.values()) if (t.name === name) return t.properties;
    return "{}";
  }

  /** Stops sending a tuned value; the robot goes back to its own. */
  unpublish(name: string) {
    const p = this.published.get(name);
    if (!p) return;
    this.published.delete(name);
    this.send([{ method: "unpublish", params: { pubuid: p.pubuid } }]);
  }

  /** Records an announced topic with no values yet, so low-bandwidth mode can list every topic. */
  private record(topic: Topic) {
    if (this.offset === null) {
      this.announcedEarly.push(topic);
      return;
    }
    const at = Math.max(0, performance.now() * 1000 + this.offset + this.shift);
    this.options.log.entry(topic.name, topic.type, topic.properties, at);
  }

  private onText(text: string) {
    let messages: { method?: string; params?: Record<string, unknown> }[];
    try {
      messages = JSON.parse(text);
    } catch {
      return;
    }
    if (!Array.isArray(messages)) return;
    for (const m of messages) {
      const p = m.params ?? {};
      if (m.method === "announce" && typeof p.id === "number" && typeof p.name === "string" && typeof p.type === "string") {
        const topic = { name: (this.options.prefix ?? "") + p.name, type: logType(p.type), ntType: p.type, properties: JSON.stringify(p.properties ?? {}) };
        this.topics.set(p.id, topic);
        this.record(topic);
      } else if (m.method === "unannounce" && typeof p.id === "number") {
        this.topics.delete(p.id);
      }
    }
  }

  private onBinary(buffer: ArrayBuffer) {
    let values: unknown[][];
    try {
      values = decodeNT4(buffer);
    } catch {
      return;
    }
    const nowUs = performance.now() * 1000;
    for (const [id, time, , value] of values) {
      if (typeof id !== "number" || typeof time !== "number") continue;
      if (id === -1) {
        // Time sync reply: [-1, server time, type, our send time].
        const rtt = nowUs - Number(value);
        if (rtt >= 0 && rtt <= this.rtt * 1.5 + 2000) {
          this.rtt = rtt;
          const first = this.offset === null;
          this.offset = Number(time) + rtt / 2 - nowUs;
          // The robot's clock moved by more than network jitter since the last connection: it restarted.
          if (first && this.lastOffset !== null && Math.abs(this.offset - this.lastOffset) > 1e6) this.shift += this.lastOffset - this.offset;
        }
        if (this.pending) {
          const held = this.pending;
          this.pending = null;
          const early = this.announcedEarly;
          this.announcedEarly = [];
          for (const t of early) this.record(t);
          for (const b of held) this.onBinary(b);
          for (const [name, p] of this.published) this.publish(name, p.ntType, p.value);
        }
        continue;
      }
      const topic = this.topics.get(id);
      if (!topic) continue;
      if (this.pending) {
        // Hold values until this connection's clock is known (the time sync reply comes within milliseconds).
        if (this.pending.length < 2000) this.pending.push(buffer);
        return;
      }
      const payload = encodeValue(topic.type, value);
      if (!payload) continue;
      const log = this.options.log;
      const at = Math.max(0, Number(time) + this.shift);
      const entry = log.entry(topic.name, topic.type, topic.properties, at);
      log.append(entry, at, payload);
    }
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    clearInterval(this.syncTimer);
    this.ws?.close();
    this.ws = null;
    this.options.onState("disconnected");
  }
}
