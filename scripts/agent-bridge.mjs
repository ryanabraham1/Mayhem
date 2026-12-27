// The local agent bridge: lets MCP tools (and the CLI) reach the running Mayhem app. The app (desktop,
// dev server, or the web Studio when its owner turns it on) connects to ws://127.0.0.1:47820/app; the first
// MCP server to start listens there (the hub), later ones connect to the hub as agents. If the hub exits,
// the next agent to notice takes its place, and the app reconnects on its own.
//
// Only this computer can connect (127.0.0.1). Agents must present the token the hub writes to
// ~/.mayhem/agent-bridge.json (readable only by this user), so a web page cannot drive the app; apps are
// accepted only from the app's own origins.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const BRIDGE_PORT = Number(process.env.MAYHEM_BRIDGE_PORT || 47820);
const TOKEN_FILE = process.env.MAYHEM_BRIDGE_TOKEN_FILE || join(homedir(), ".mayhem", "agent-bridge.json");
const MAX_FRAME = 64 * 1024 * 1024;
const APP_ORIGINS = [/^tauri:\/\/localhost$/, /^https?:\/\/tauri\.localhost$/, /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/, /^https:\/\/(www\.)?warriorb\.org$/];

/** Origins allowed to connect as the app (the desktop app, local dev and the team site's Studio). */
export const appOriginAllowed = (origin) => !origin || APP_ORIGINS.some((re) => re.test(origin));

// ---- Minimal RFC 6455 server side: text frames, ping/pong, close, fragmented messages. ----

function acceptKey(key) {
  return createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
}

function frame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const n = data.length;
  const head = n < 126 ? Buffer.from([0x80 | opcode, n]) : n < 65536 ? Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(BigInt(n));
    return b;
  })()]);
  return Buffer.concat([head, data]);
}

class Peer {
  constructor(socket, kind, onMessage, onClose) {
    this.socket = socket;
    this.kind = kind;
    this.buffer = Buffer.alloc(0);
    this.parts = [];
    this.closed = false;
    socket.on("data", (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.parse(onMessage);
    });
    const close = () => {
      if (this.closed) return;
      this.closed = true;
      onClose(this);
    };
    socket.on("close", close);
    socket.on("error", close);
    // The HTTP server allows half-open sockets: a peer that hangs up sends FIN and nothing else.
    socket.on("end", () => {
      socket.destroy();
      close();
    });
    socket.setKeepAlive(true, 10_000);
    this.alive = true;
  }
  parse(onMessage) {
    for (;;) {
      const b = this.buffer;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0,
        opcode = b[0] & 0x0f,
        masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f,
        at = 2;
      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        len = Number(b.readBigUInt64BE(2));
        at = 10;
      }
      if (len > MAX_FRAME) return this.close(1009);
      const maskAt = at;
      if (masked) at += 4;
      if (b.length < at + len) return;
      const payload = Buffer.from(b.subarray(at, at + len));
      if (masked) for (let i = 0; i < len; i++) payload[i] ^= b[maskAt + (i & 3)];
      this.buffer = b.subarray(at + len);
      if (opcode === 8) return this.close(1000);
      this.alive = true;
      if (opcode === 9) this.socket.write(frame(10, payload));
      else if (opcode === 1 || opcode === 0 || opcode === 2) {
        this.parts.push(payload);
        if (fin) {
          const text = Buffer.concat(this.parts).toString("utf8");
          this.parts = [];
          onMessage(this, text);
        }
      }
    }
  }
  send(object) {
    if (!this.closed) this.socket.write(frame(1, JSON.stringify(object)));
  }
  close(code = 1000) {
    if (this.closed) return;
    const b = Buffer.alloc(2);
    b.writeUInt16BE(code);
    try {
      this.socket.write(frame(8, b));
    } catch {
      /* already gone */
    }
    this.socket.end();
    this.socket.destroySoon?.();
  }
  /** Pings the peer; one that has not answered since the last ping is gone (sleeping laptop, killed tab). */
  heartbeat() {
    if (this.closed) return;
    if (!this.alive) {
      this.socket.destroy();
      return;
    }
    this.alive = false;
    try {
      this.socket.write(frame(9, Buffer.alloc(0)));
    } catch {
      this.socket.destroy();
    }
  }
}

function readToken() {
  try {
    return JSON.parse(readFileSync(TOKEN_FILE, "utf8"));
  } catch {
    return null;
  }
}

/**
 * The bridge for one MCP server process. `call(method, params)` reaches the app through the hub,
 * whichever process the hub is.
 */
export class AgentBridge {
  constructor({ port = BRIDGE_PORT, log = () => undefined } = {}) {
    this.port = port;
    this.log = log;
    this.role = "none";
    this.apps = [];
    this.agents = new Set();
    this.pending = new Map();
    this.sequence = 0;
    this.starting = null;
  }

  /** Becomes the hub, or joins the existing one. Safe to call repeatedly. */
  ensure() {
    if (this.role !== "none") return Promise.resolve(this.role);
    this.starting ??= this.listen()
      .catch((error) => (error.code === "EADDRINUSE" ? this.join() : Promise.reject(error)))
      .finally(() => (this.starting = null));
    return this.starting;
  }

  listen() {
    return new Promise((resolve, reject) => {
      const token = randomBytes(24).toString("hex");
      const server = createServer((_req, res) => {
        res.writeHead(426, { "content-type": "text/plain" });
        res.end("Mayhem agent bridge: connect with a WebSocket.\n");
      });
      server.on("upgrade", (req, socket) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        const origin = req.headers.origin;
        const isApp = url.pathname === "/app";
        const isAgent = url.pathname === "/agent" && url.searchParams.get("token") === token;
        if ((!isApp && !isAgent) || (isApp && !appOriginAllowed(origin)) || req.headers.upgrade?.toLowerCase() !== "websocket" || !req.headers["sec-websocket-key"]) {
          socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
          return;
        }
        socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${acceptKey(req.headers["sec-websocket-key"])}`, "", ""].join("\r\n"));
        socket.setNoDelay(true);
        const peer = new Peer(socket, isApp ? "app" : "agent", (p, text) => this.onPeerMessage(p, text), (p) => this.onPeerClose(p));
        if (isAgent) this.agents.add(peer);
      });
      server.once("error", reject);
      server.listen(this.port, "127.0.0.1", () => {
        server.off("error", reject);
        mkdirSync(join(TOKEN_FILE, ".."), { recursive: true });
        writeFileSync(TOKEN_FILE, JSON.stringify({ port: this.port, token, pid: process.pid }), { mode: 0o600 });
        try {
          chmodSync(TOKEN_FILE, 0o600);
        } catch {
          /* not supported on this file system */
        }
        server.unref();
        this.heartbeatTimer = setInterval(() => {
          for (const peer of [...this.apps, ...this.agents]) peer.heartbeat();
        }, 15_000);
        this.heartbeatTimer.unref();
        this.server = server;
        this.role = "hub";
        this.log(`agent bridge listening on 127.0.0.1:${this.port}`);
        resolve("hub");
      });
    });
  }

  join() {
    return new Promise((resolve, reject) => {
      const info = readToken();
      if (!info?.token) return reject(new Error("Another program is using the agent bridge port and no bridge token was found."));
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}/agent?token=${info.token}`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error("The agent bridge hub did not answer."));
      }, 3000);
      ws.onopen = () => {
        clearTimeout(timer);
        // Closed while joining (an MCP client that hung up at once): leave, or the socket keeps the process alive.
        if (this.closed) {
          ws.close();
          return reject(new Error("The agent bridge is closed."));
        }
        this.hub = ws;
        this.role = "agent";
        resolve("agent");
      };
      ws.onmessage = (event) => this.onHubMessage(String(event.data));
      ws.onclose = () => {
        clearTimeout(timer);
        if (this.hub === ws) {
          this.hub = null;
          this.role = "none";
          for (const p of this.pending.values()) p.reject(new Error("The agent bridge restarted; try again."));
          this.pending.clear();
        }
        reject(new Error("Could not join the agent bridge."));
      };
    });
  }

  onPeerMessage(peer, text) {
    let m;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (peer.kind === "app") {
      if (m.type === "hello") {
        peer.info = { app: m.app, version: m.version, title: m.title, url: m.url, connectedAt: new Date().toISOString() };
        this.apps = [peer, ...this.apps.filter((a) => a !== peer)];
        return;
      }
      if ((m.type === "result" || m.type === "error") && typeof m.id === "number") {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        if (p.forward) p.forward.send({ type: m.type, id: p.forwardId, result: m.result, error: m.error });
        else if (m.type === "result") p.resolve(m.result);
        else p.reject(new Error(m.error));
      }
      return;
    }
    // An agent (another MCP process) asks the hub to call the app.
    if (m.type === "call" && typeof m.id === "number")
      this.callApp(m.method, m.params, { forward: peer, forwardId: m.id, timeoutMs: m.timeoutMs }).catch((error) => peer.send({ type: "error", id: m.id, error: error.message }));
  }

  onPeerClose(peer) {
    this.agents.delete(peer);
    this.apps = this.apps.filter((a) => a !== peer);
  }

  onHubMessage(text) {
    let m;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.type === "result") p.resolve(m.result);
    else p.reject(new Error(m.error));
  }

  appsInfo() {
    return this.apps.map((a, i) => ({ index: i, ...a.info }));
  }

  callApp(method, params = {}, { forward, forwardId, timeoutMs = 20000 } = {}) {
    if (method === "_apps") {
      const apps = this.appsInfo();
      if (forward) forward.send({ type: "result", id: forwardId, result: apps });
      return Promise.resolve(apps);
    }
    const target = this.apps[Number(params?.app ?? 0)];
    if (!target && this.apps.length)
      return Promise.reject(new Error(`No open window ${params.app}: ${this.apps.length === 1 ? "only window 0 is" : `windows 0 to ${this.apps.length - 1} are`} connected.`));
    if (!target)
      return Promise.reject(new Error("The Mayhem app isn't connected. Open Mayhem (desktop app, or the dev server); it connects to the agent bridge on its own within a few seconds."));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const error = new Error(`The app did not answer ${method} within ${timeoutMs / 1000} s.`);
        if (forward) forward.send({ type: "error", id: forwardId, error: error.message });
        reject(error);
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, forward, forwardId });
      target.send({ type: "call", id, method, params });
    });
  }

  /** Calls the app: `status`, `commands`, `run` ({name, args}), `snapshot`, `act`, or `_apps`. */
  async call(method, params = {}, timeoutMs = 20000) {
    await this.ensure();
    if (this.role === "hub") {
      // Give an app that is reconnecting a moment to arrive.
      for (let i = 0; i < 60 && !this.apps.length && method !== "_apps"; i++) await new Promise((r) => setTimeout(r, 100));
      return this.callApp(method, params, { timeoutMs });
    }
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The app did not answer ${method} within ${timeoutMs / 1000} s.`));
      }, timeoutMs + 1000);
      this.pending.set(id, { resolve, reject, timer });
      this.hub.send(JSON.stringify({ type: "call", id, method, params, timeoutMs }));
    });
  }

  close() {
    this.closed = true;
    clearInterval(this.heartbeatTimer);
    this.server?.close();
    this.hub?.close();
    for (const peer of [...this.apps, ...this.agents]) peer.close();
    this.role = "none";
  }
}
