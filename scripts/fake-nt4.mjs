// A fake robot that speaks NetworkTables 4, for trying and testing Studio's live view without a robot:
//   node scripts/fake-nt4.mjs [--port 5810]
// It publishes a robot driving a figure eight (struct:Pose2d, with its schema), swerve module states,
// a flywheel's velocity and setpoint, battery voltage, enabled/autonomous flags and console messages, at
// 50 Hz, and answers time sync. `startFakeNT4({ port })` does the same from a test.
// It honors subscriptions (topic names or prefixes, "topicsonly", unsubscribe) and takes values clients publish;
// `tunables: true` adds /Tuning/Kp, /Tuning/Enabled and /Tuning/Mode for trying tuning mode, and `value(name)`
// reads any topic's latest value (what a client set, for example). `orions: [{ name, conn }]` puts Orion vision
// coprocessors in the server's `$clients` list (as NetworkTables clients `orion-<name>` connected from `conn`).
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

// ---- MessagePack, just what this needs ----
function pack(value, out = []) {
  if (value === null) out.push(0xc0);
  else if (value === true || value === false) out.push(value ? 0xc3 : 0xc2);
  else if (typeof value === "number") {
    if (Number.isInteger(value) && value >= 0 && value <= 0x7f) out.push(value);
    else if (Number.isInteger(value) && value < 0 && value >= -32) out.push(value + 0x100);
    else if (Number.isInteger(value) && Math.abs(value) < 2 ** 53) {
      const b = Buffer.alloc(9);
      b[0] = 0xd3;
      b.writeBigInt64BE(BigInt(value), 1);
      out.push(...b);
    } else {
      const b = Buffer.alloc(9);
      b[0] = 0xcb;
      b.writeDoubleBE(value, 1);
      out.push(...b);
    }
  } else if (typeof value === "string") {
    const s = Buffer.from(value);
    const h = Buffer.alloc(5);
    h[0] = 0xdb;
    h.writeUInt32BE(s.length, 1);
    out.push(...h, ...s);
  } else if (value instanceof Uint8Array) {
    const h = Buffer.alloc(5);
    h[0] = 0xc6;
    h.writeUInt32BE(value.length, 1);
    out.push(...h, ...value);
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    const h = Buffer.alloc(5);
    h[0] = 0xdf;
    h.writeUInt32BE(entries.length, 1);
    out.push(...h);
    for (const [k, v] of entries) pack(v, pack(k, out));
  } else if (Array.isArray(value)) {
    const h = Buffer.alloc(5);
    h[0] = 0xdd;
    h.writeUInt32BE(value.length, 1);
    out.push(...h);
    for (const v of value) pack(v, out);
  }
  return out;
}

function unpackAll(buf) {
  let p = 0;
  const one = () => {
    const b = buf[p++];
    if (b <= 0x7f) return b;
    if (b >= 0xe0) return b - 0x100;
    if ((b & 0xf0) === 0x90) return Array.from({ length: b & 0x0f }, one);
    const str = (n) => ((p += n), buf.toString("utf8", p - n, p));
    if ((b & 0xe0) === 0xa0) return str(b & 0x1f);
    switch (b) {
      case 0xc2:
        return false;
      case 0xc3:
        return true;
      case 0xd9:
        return str(buf[p++]);
      case 0xda:
        return (p += 2), str(buf.readUInt16BE(p - 2));
      case 0xdb:
        return (p += 4), str(buf.readUInt32BE(p - 4));
      case 0xca:
        return (p += 4), buf.readFloatBE(p - 4);
      case 0xcc:
        return buf[p++];
      case 0xcd:
        return (p += 2), buf.readUInt16BE(p - 2);
      case 0xce:
        return (p += 4), buf.readUInt32BE(p - 4);
      case 0xcf:
        return (p += 8), Number(buf.readBigUInt64BE(p - 8));
      case 0xd2:
        return (p += 4), buf.readInt32BE(p - 4);
      case 0xd3:
        return (p += 8), Number(buf.readBigInt64BE(p - 8));
      case 0xcb:
        return (p += 8), buf.readDoubleBE(p - 8);
    }
    throw new Error(`fake NT4: unsupported MessagePack byte ${b}`);
  };
  const out = [];
  while (p < buf.length) out.push(one());
  return out;
}

// ---- WebSocket frames (server side: unmasked out, masked in) ----
function frame(opcode, payload) {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len]) : len < 65536 ? Buffer.from([0x80 | opcode, 126, len >> 8, len & 255]) : Buffer.concat([Buffer.from([0x80 | opcode, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(len)); return b; })()]);
  return Buffer.concat([head, payload]);
}

const f64 = (...xs) => {
  const b = Buffer.alloc(8 * xs.length);
  xs.forEach((x, i) => b.writeDoubleLE(x, i * 8));
  return new Uint8Array(b);
};

const TOPICS = [
  { name: "/.schema/struct:Translation2d", type: "structschema" },
  { name: "/.schema/struct:Rotation2d", type: "structschema" },
  { name: "/.schema/struct:Pose2d", type: "structschema" },
  { name: "/.schema/struct:SwerveModuleState", type: "structschema" },
  { name: "/AdvantageKit/RealOutputs/Odometry/Robot", type: "struct:Pose2d" },
  { name: "/AdvantageKit/RealOutputs/SwerveStates/Measured", type: "struct:SwerveModuleState[]" },
  { name: "/AdvantageKit/Flywheel/Velocity", type: "double" },
  { name: "/AdvantageKit/Flywheel/Setpoint", type: "double" },
  { name: "/AdvantageKit/SystemStats/BatteryVoltage", type: "double" },
  { name: "/AdvantageKit/DriverStation/Enabled", type: "boolean" },
  { name: "/AdvantageKit/DriverStation/Autonomous", type: "boolean" },
  { name: "/AdvantageKit/RealOutputs/Superstructure/State", type: "string" },
  { name: "/AdvantageKit/Messages", type: "string" },
  { name: "/AdvantageKit/Shooter/ShotCount", type: "int" },
];
const SCHEMAS = {
  "/.schema/struct:Translation2d": "double x;double y",
  "/.schema/struct:Rotation2d": "double value",
  "/.schema/struct:Pose2d": "Translation2d translation;Rotation2d rotation",
  "/.schema/struct:SwerveModuleState": "double speed;Rotation2d angle",
};

/** The robot's state `t` seconds after it started. */
function sample(t) {
  const a = t * 0.5;
  const x = 8.27 + 4 * Math.sin(a),
    y = 4.1 + 2 * Math.sin(2 * a);
  const heading = Math.atan2(4 * Math.cos(2 * a), 4 * Math.cos(a));
  const speed = Math.hypot(2 * Math.cos(a), 2 * Math.cos(2 * a));
  const setpoint = Math.floor(t / 4) % 2 ? 60 : 30;
  const velocity = setpoint - (setpoint - 20) * Math.exp(-((t % 4) * 3));
  return {
    pose: f64(x, y, heading),
    modules: f64(...[0, 1, 2, 3].flatMap((i) => [speed * (i % 2 ? 0.95 : 1.05), heading + i * 0.02])),
    velocity,
    setpoint,
    voltage: 12.6 - Math.abs(velocity) * 0.012 + Math.sin(t * 7) * 0.05,
    enabled: t % 30 > 2,
    auto: t % 30 > 2 && t % 30 < 17,
    state: velocity > setpoint - 3 ? "Shooting" : "SpinningUp",
    shots: Math.floor(t / 2),
  };
}

const TYPE_IDS = { boolean: 0, double: 1, int: 2, float: 3, string: 4, json: 4 };
const TUNABLES = [
  { name: "/Tuning/Kp", type: "double", value: 0.5 },
  { name: "/Tuning/Enabled", type: "boolean", value: true },
  { name: "/Tuning/Mode", type: "string", value: "Auto" },
];

export function startFakeNT4({ port = 5810, host = "127.0.0.1", hz = 50, tunables = false, orions = [] } = {}) {
  const started = performance.now();
  const now = () => Math.round((performance.now() - started) * 1000) + 5_000_000; // robot clock, µs
  const clients = new Set();
  const topics = TOPICS.map((t) => ({ ...t }));
  /** Latest value per topic id: [type id, value]. */
  const last = new Map();
  for (const [name, text] of Object.entries(SCHEMAS)) last.set(topics.findIndex((x) => x.name === name), [5, new Uint8Array(Buffer.from(text))]);
  if (tunables) for (const t of TUNABLES) last.set(topics.push({ name: t.name, type: t.type }) - 1, [TYPE_IDS[t.type], t.value]);
  // The server's meta topic: every client connected, as MessagePack [{ id, conn }].
  const clientsTopic = topics.push({ name: "$clients", type: "msgpack" }) - 1;
  last.set(clientsTopic, [5, new Uint8Array(pack(orions.map((o) => ({ id: `orion-${o.name}`, conn: o.conn }))))]);
  // As in ntcore, a prefix only reaches the server's `$` meta topics if it starts with `$` itself.
  const matches = (sub, name) => sub.topics.some((x) => (sub.prefix ? name.startsWith(x) && (x.startsWith("$") || !name.startsWith("$")) : name === x));
  const sees = (c, i) => [...c.subs.values()].some((sub) => matches(sub, topics[i].name));
  const wants = (c, i) => [...c.subs.values()].some((sub) => !sub.topicsonly && matches(sub, topics[i].name));
  /** Announces newly visible topics to a client and sends the latest values of newly wanted ones. */
  const refresh = (c) => {
    const announce = [];
    const values = [];
    topics.forEach((t, i) => {
      if (!c.announced.has(i) && sees(c, i)) {
        c.announced.add(i);
        announce.push({ method: "announce", params: { name: t.name, id: i, type: t.type, properties: {} } });
      }
      const wanted = wants(c, i);
      if (wanted && !c.wanted.has(i) && last.has(i)) values.push(...pack([i, now(), ...last.get(i)]));
      if (wanted) c.wanted.add(i);
      else c.wanted.delete(i);
    });
    if (announce.length) c.socket.write(frame(1, Buffer.from(JSON.stringify(announce))));
    if (values.length) c.socket.write(frame(2, Buffer.from(values)));
  };
  const server = createServer((_req, res) => res.writeHead(426).end());
  server.on("upgrade", (req, socket) => {
    if (!/^\/nt\//.test(req.url ?? "")) return socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    const offered = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((s) => s.trim());
    const protocol = offered.find((p) => p === "v4.1.networktables.first.wpi.edu") ?? offered.find((p) => p === "networktables.first.wpi.edu");
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + GUID).digest("base64");
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, ...(protocol ? [`Sec-WebSocket-Protocol: ${protocol}`] : []), "", ""].join("\r\n"));
    socket.setNoDelay(true);
    const client = { socket, subs: new Map(), announced: new Set(), wanted: new Set(), pubs: new Map(), lastMessage: -1 };
    clients.add(client);
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (buffer.length < 2) return;
        const opcode = buffer[0] & 0x0f;
        let len = buffer[1] & 0x7f,
          at = 2;
        if (len === 126) (len = buffer.readUInt16BE(2)), (at = 4);
        else if (len === 127) (len = Number(buffer.readBigUInt64BE(2))), (at = 10);
        if (buffer.length < at + 4 + len) return;
        const mask = buffer.subarray(at, at + 4);
        const payload = Buffer.from(buffer.subarray(at + 4, at + 4 + len));
        for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
        buffer = buffer.subarray(at + 4 + len);
        if (opcode === 8) return socket.end();
        if (opcode === 9) socket.write(frame(10, payload));
        if (opcode === 1) {
          for (const m of JSON.parse(payload.toString())) {
            const p = m.params ?? {};
            if (m.method === "subscribe") {
              const o = p.options ?? {};
              client.subs.set(p.subuid, { topics: p.topics ?? [], prefix: !!o.prefix, topicsonly: !!o.topicsonly });
            } else if (m.method === "unsubscribe") client.subs.delete(p.subuid);
            else if (m.method === "publish") {
              let i = topics.findIndex((t) => t.name === p.name);
              if (i < 0) i = topics.push({ name: p.name, type: p.type }) - 1;
              client.pubs.set(p.pubuid, i);
              for (const c of clients) refresh(c);
            } else if (m.method === "unpublish") client.pubs.delete(p.pubuid);
          }
          refresh(client);
        }
        if (opcode === 2) {
          for (const v of unpackAll(payload)) {
            if (!Array.isArray(v)) continue;
            if (v[0] === -1) socket.write(frame(2, Buffer.from(pack([-1, now(), 2, v[3]]))));
            else if (client.pubs.has(v[0])) {
              const i = client.pubs.get(v[0]);
              last.set(i, [v[2], v[3]]);
              const bytes = Buffer.from(pack([i, v[1] || now(), v[2], v[3]]));
              for (const c of clients) if (c !== client && c.wanted.has(i)) c.socket.write(frame(2, bytes));
            }
          }
        }
      }
    });
    const drop = () => clients.delete(client);
    socket.on("close", drop);
    socket.on("error", drop);
  });
  const id = (name) => topics.findIndex((t) => t.name === name);
  const timer = setInterval(() => {
    const t = now();
    const s = sample(t / 1e6 - 5);
    const values = [
      [id("/AdvantageKit/RealOutputs/Odometry/Robot"), 5, s.pose],
      [id("/AdvantageKit/RealOutputs/SwerveStates/Measured"), 5, s.modules],
      [id("/AdvantageKit/Flywheel/Velocity"), 1, s.velocity],
      [id("/AdvantageKit/Flywheel/Setpoint"), 1, s.setpoint],
      [id("/AdvantageKit/SystemStats/BatteryVoltage"), 1, s.voltage],
      [id("/AdvantageKit/DriverStation/Enabled"), 0, s.enabled],
      [id("/AdvantageKit/DriverStation/Autonomous"), 0, s.auto],
      [id("/AdvantageKit/RealOutputs/Superstructure/State"), 4, s.state],
      [id("/AdvantageKit/Shooter/ShotCount"), 2, s.shots],
    ];
    for (const [topic, type, value] of values) last.set(topic, [type, value]);
    for (const c of clients) {
      const mine = values.filter(([topic]) => c.wanted.has(topic));
      if (mine.length) c.socket.write(frame(2, Buffer.from(mine.flatMap(([topic, type, value]) => pack([topic, t, type, value])))));
      const second = Math.floor(t / 1e6);
      if (second !== c.lastMessage && second % 3 === 0 && c.wanted.has(id("/AdvantageKit/Messages"))) {
        c.lastMessage = second;
        c.socket.write(frame(2, Buffer.from(pack([id("/AdvantageKit/Messages"), t, 4, second % 9 === 0 ? `Warning: battery dipped to ${s.voltage.toFixed(2)} V` : `Shot ${s.shots} fired at ${s.velocity.toFixed(1)} rps`]))));
      }
    }
  }, 1000 / hz);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      resolve({
        port: server.address().port,
        /** The latest value of a topic (what the robot or a client last set), or undefined. */
        value: (name) => last.get(id(name))?.[1],
        /** How many clients receive values of a topic right now. */
        receivers: (name) => [...clients].filter((c) => c.wanted.has(id(name))).length,
        close: () => {
          clearInterval(timer);
          for (const c of clients) c.socket.destroy();
          return new Promise((r) => server.close(() => r()));
        },
      });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf("--port");
  const nt = await startFakeNT4({ port: i > 0 ? Number(process.argv[i + 1]) : 5810, tunables: process.argv.includes("--tunables") });
  console.log(`Fake robot publishing NetworkTables 4 on 127.0.0.1:${nt.port}. Connect Studio to "localhost:${nt.port}".`);
}
