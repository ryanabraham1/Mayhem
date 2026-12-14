// A stand-in for the robot simulation, for the app driver and browser tests on a test repo with no
// Gradle wrapper (scripts/desktop-bridge.mjs). It plays the probe's steps (probe.cpp) against one
// toy machine, the fixture's Shooter: OFF, SHOOTING while A is held on any controller in teleop or
// auto. It logs what the real probe would: Mayhem/States/Shooter/state, a shooter speed that goes
// to 60 while shooting, the simulated pose, and each `wait until` in the result.

/** A WPILOG of `entries`: [{ name, type: "double" | "string", samples: [[seconds, value], …] }]. */
export function writeWPILog(entries) {
  const parts = [Buffer.from("5750494c4f47000100000000", "hex")];
  const u32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const string = (s) => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s)]);
  const record = (id, time, payload) => {
    const h = Buffer.alloc(13);
    h[0] = 0x3f;
    h.writeUInt32LE(id, 1);
    h.writeUInt32LE(payload.length, 5);
    h.writeUInt32LE(Math.round(time * 1e6), 9);
    parts.push(h, payload);
  };
  entries.forEach((e, i) => record(0, 0, Buffer.concat([Buffer.from([0]), u32(i + 1), string(e.name), string(e.type), string("")])));
  const samples = entries.flatMap((e, i) => e.samples.map(([time, value]) => ({ id: i + 1, time, value, type: e.type })));
  samples.sort((a, b) => a.time - b.time);
  for (const s of samples) {
    if (s.type === "double") {
      const b = Buffer.alloc(8);
      b.writeDoubleLE(s.value);
      record(s.id, s.time, b);
    } else record(s.id, s.time, Buffer.from(String(s.value)));
  }
  return Buffer.concat(parts);
}

/** Runs a probe scenario ({ steps }) on the toy robot: the log bytes and the probe's result JSON. */
export function fakeRun(scenario) {
  let t = 0, mode = "disabled", state = "OFF";
  const held = new Set();
  const states = [[0, "OFF"]], speed = [], waits = [];
  const loop = () => {
    const next = mode !== "disabled" && [...held].some((k) => k.endsWith(":A")) ? "SHOOTING" : "OFF";
    if (next !== state) states.push([t, (state = next)]);
    speed.push([t, state === "SHOOTING" ? 60 : 0]);
    t = Math.round((t + 0.02) * 100) / 100;
  };
  for (const step of scenario.steps) {
    if (step.kind === "mode") mode = step.mode;
    else if (step.kind === "button") {
      const key = `${step.controller ?? 0}:${step.button}`;
      if (step.down) held.add(key);
      else held.delete(key);
    } else if (step.kind === "wait") for (let i = 0; i < Math.round(step.seconds / 0.02); i++) loop();
    else if (step.kind === "waitUntil") {
      const topic = step.topics.find((x) => /Shooter/i.test(x)) ? "/Mayhem/States/Shooter/state" : undefined;
      const wait = { text: step.text, from: t, met: false, ...(topic ? { topic } : {}) };
      for (let i = 0; i <= Math.round(step.seconds / 0.02); i++) {
        if (topic && step.op === "is" && state === step.value) {
          Object.assign(wait, { met: true, time: t });
          break;
        }
        loop();
      }
      wait.last = state;
      waits.push(wait);
    }
  }
  loop();
  const log = writeWPILog([
    { name: "/RealOutputs/Mayhem/States/Shooter/state", type: "string", samples: states },
    { name: "/RealOutputs/Shooter/reqVelocity", type: "double", samples: speed },
    { name: "Sim/RobotPose/x", type: "double", samples: speed.map(([time]) => [time, 2]) },
    { name: "Sim/RobotPose/y", type: "double", samples: speed.map(([time]) => [time, 4]) },
    { name: "Sim/RobotPose/heading", type: "double", samples: speed.map(([time]) => [time, 0]) },
  ]);
  return { log, result: JSON.stringify({ seconds: t, waits }) };
}
