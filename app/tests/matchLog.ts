// Shared by tests/wpilog-match-size.test.ts and e2e/logs-large.spec.ts.

/** A synthetic full match log shaped like an AdvantageKit robot at 50 Hz: `signals` entries logged every
 * 20 ms loop for `seconds`. Mostly noisy doubles (motor currents, positions), some slow or constant doubles,
 * flags, states, Pose2d structs and the PDH channel-current array, plus battery voltage and total current
 * with one 180 A spike and a sag to 6.8 V at t = 100 s. Written straight into one buffer so building a
 * 60 MB log stays fast. Returns the log and how many samples a full (unthinned) parse would hold. */
export function matchLog(seconds: number, signals: number) {
  const loops = Math.round(seconds * 50);
  type Entry = { name: string; type: string; value: (loop: number) => Uint8Array };
  // Payloads are written into scratch buffers and copied into the log at once, so building millions of records
  // doesn't allocate millions of small arrays.
  const one = new Float64Array(1), oneBytes = new Uint8Array(one.buffer);
  const many = new Float64Array(24), manyBytes = new Uint8Array(many.buffer);
  const pose = new Float64Array(3), poseBytes = new Uint8Array(pose.buffer);
  const flag = new Uint8Array(1);
  const AUTO = new TextEncoder().encode("AUTO"), TELE = new TextEncoder().encode("TELE");
  const f64 = (v: number) => ((one[0] = v), oneBytes);
  const entries: Entry[] = [
    { name: "/SystemStats/BatteryVoltage", type: "double", value: (i) => f64(i === 5000 ? 6.8 : 12.4 - 0.4 * Math.abs(Math.sin(i / 90))) },
    { name: "/PowerDistribution/TotalCurrent", type: "double", value: (i) => f64(i === 5000 ? 180 : 20 + 15 * Math.abs(Math.sin(i / 70))) },
    {
      name: "/PowerDistribution/ChannelCurrent",
      type: "double[]",
      value: (i) => {
        for (let c = 0; c < 24; c++) many[c] = Math.abs(Math.sin(i / 50 + c)) * 3;
        return manyBytes;
      },
    },
  ];
  let samples = 2 + 24;
  for (let n = 0; entries.length < signals; n++) {
    const kind = n % 20;
    if (kind < 11) {
      entries.push({ name: `/RealOutputs/Mech${n}/SupplyCurrentAmps`, type: "double", value: (i) => f64(10 + 5 * Math.sin(i / 13 + n) + ((i * 7919 + n) % 97) / 97) });
      samples += 1;
    } else if (kind < 15) {
      entries.push({ name: `/RealOutputs/Mech${n}/Setpoint`, type: "double", value: (i) => f64(Math.floor(i / 500) * 0.5) });
      samples += 1;
    } else if (kind < 19) {
      entries.push({ name: `/RealOutputs/Mech${n}/AtGoal`, type: "boolean", value: (i) => ((flag[0] = Math.floor(i / 300) % 2), flag) });
      samples += 1;
    } else if (n % 40 === 19) {
      entries.push({ name: `/RealOutputs/Mech${n}/State`, type: "string", value: (i) => (i < 750 ? AUTO : TELE) });
      samples += 1;
    } else {
      entries.push({
        name: `/RealOutputs/Odometry${n}/Pose`,
        type: "struct:Pose2d",
        value: (i) => ((pose[0] = i * 0.001), (pose[1] = 4 + Math.sin(i / 100)), (pose[2] = i * 0.0005), poseBytes),
      });
      samples += 3;
    }
  }
  const text = new TextEncoder();
  const chunks: Uint8Array[] = [new Uint8Array([0x57, 0x50, 0x49, 0x4c, 0x4f, 0x47, 0, 1, 0, 0, 0, 0])];
  let size = chunks[0].length;
  const starts: Uint8Array[] = entries.map((e, id) => {
    const name = text.encode(e.name),
      type = text.encode(e.type);
    const payload = new Uint8Array(1 + 4 + 4 + name.length + 4 + type.length + 4);
    const v = new DataView(payload.buffer);
    v.setUint32(1, id + 1, true);
    v.setUint32(5, name.length, true);
    payload.set(name, 9);
    v.setUint32(9 + name.length, type.length, true);
    payload.set(type, 13 + name.length);
    const record = new Uint8Array(1 + 2 + 1 + 4 + payload.length);
    record[0] = 0x31; // 2-byte id, 1-byte size, 4-byte timestamp
    record[3] = payload.length;
    record.set(payload, 8);
    return record;
  });
  for (const s of starts) size += s.length;
  // Payload sizes don't depend on the loop, so the whole file size is known up front.
  const widths = entries.map((e) => e.value(0).length);
  size += loops * widths.reduce((n, w) => n + 8 + w, 0);
  const bytes = new Uint8Array(size),
    view = new DataView(bytes.buffer);
  let at = 0;
  for (const c of [...chunks, ...starts]) {
    bytes.set(c, at);
    at += c.length;
  }
  for (let i = 0; i < loops; i++) {
    const micros = i * 20_000;
    for (let id = 0; id < entries.length; id++) {
      const payload = entries[id].value(i);
      bytes[at] = 0x31;
      view.setUint16(at + 1, id + 1, true);
      bytes[at + 3] = payload.length;
      view.setUint32(at + 4, micros, true);
      bytes.set(payload, at + 8);
      at += 8 + payload.length;
    }
  }
  return { buffer: bytes.buffer, fullSamples: samples * loops, signals: entries.length };
}
