// A fake Phoenix 6 diagnostics server (what runs on a robot at port 1250), for trying and testing Studio's
// Phoenix Diagnostics live source without a robot:
//   node scripts/fake-phoenix.mjs [--port 1250]
// It lists a Talon FX on the roboRIO's bus, a CANcoder on a CANivore named "drive" and a Phoenix 5 device (which
// Studio skips, as AdvantageScope does), and serves their signals' plot data with CORS headers so the browser
// build can read it too. `startFakePhoenix({ port })` does the same from a test; `requests` counts each action.
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const DEVICES = [
  { Model: "Talon FX", Name: "Talon FX (Device ID 3)", ID: 3, CANbus: "rio", CANivoreDevName: "", IsPROApplication: true },
  { Model: "CANcoder", Name: "Front Left", ID: 7, CANbus: "drive", CANivoreDevName: "drive", IsPROApplication: true },
  { Model: "Talon SRX", Name: "Talon SRX (Device ID 9)", ID: 9, CANbus: "rio", CANivoreDevName: "", IsPROApplication: false },
];
const SIGNALS = {
  "Talon FX": [
    { Id: 1, Name: "Velocity", Summary: "Velocity of the device", Units: "rotations per second", at: (t) => 40 + 20 * Math.sin(t) },
    { Id: 2, Name: "SupplyCurrent", Summary: "Measured supply side current", Units: "A", at: (t) => 18 + 6 * Math.cos(t * 2) },
    { Id: 3, Name: "ControlMode", Summary: "The active control mode of the motor controller", Units: "", at: (t) => (Math.floor(t) % 2 ? 3 : 1) },
  ],
  CANcoder: [{ Id: 1, Name: "AbsolutePosition", Summary: "Absolute position of the device", Units: "rotations", at: (t) => (t * 0.1) % 1 }],
};

export function startFakePhoenix({ port = 1250, host = "127.0.0.1" } = {}) {
  const started = performance.now();
  const clock = () => 250 + (performance.now() - started) / 1000; // the server's clock, seconds
  const requests = { getdevices: 0, getsignals: 0, plotpro: 0 };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const action = url.searchParams.get("action") ?? "";
    const send = (body) => res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(JSON.stringify({ GeneralReturn: { Error: 0, ErrorMessage: "" }, ...body }));
    if (action in requests) requests[action]++;
    const device = DEVICES.find((d) => d.Model === url.searchParams.get("model") && String(d.ID) === url.searchParams.get("id"));
    if (action === "getdevices") return send({ BusUtilPerc: 12, DeviceArray: DEVICES });
    if (action === "getsignals" && device) return send({ Signals: (SIGNALS[device.Model] ?? []).map(({ at: _at, ...s }) => s) });
    if (action === "plotpro" && device) {
      const ids = (url.searchParams.get("signals") ?? "").split(",").map(Number);
      const signals = (SIGNALS[device.Model] ?? []).filter((s) => ids.includes(s.Id));
      const resolution = Number(url.searchParams.get("resolution") ?? 50) / 1000;
      const now = Math.floor(clock() * 100) / 100;
      const Points = [];
      // A point every 10 ms over the last `resolution` seconds.
      for (let t = now - resolution + 0.01; t <= now + 1e-9; t += 0.01) Points.push({ Ordinal: Math.round(t * 100), Timestamp: Math.round(t * 100) / 100, Signals: Object.fromEntries(signals.map((s) => [String(s.Id), s.at(t)])) });
      return send({ Count: Points.length, Points });
    }
    res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" }).end(JSON.stringify({ GeneralReturn: { Error: 1, ErrorMessage: "Unknown request" } }));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    // The page keeps polling over keep-alive connections; close() alone waits for them to go idle, which can take
    // until the test times out. Dropping them makes closing immediate.
    const close = () =>
      new Promise((r) => {
        server.close(() => r());
        server.closeAllConnections();
      });
    server.listen(port, host, () => resolve({ port: server.address().port, requests, close }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf("--port");
  const p = await startFakePhoenix({ port: i > 0 ? Number(process.argv[i + 1]) : 1250 });
  console.log(`Fake Phoenix Diagnostics server on 127.0.0.1:${p.port}. In Studio, choose Phoenix and connect to "localhost:${p.port}".`);
}
