import { expect, it } from "vitest";
import { demoLog } from "../../scripts/make-demo-log.mjs";
import { analyze, type Recording } from "../src/suite/core/analysis";
import { parseWPILog } from "../src/suite/core/wpilog";
import { packLog, sampleCount, unpackLog } from "../src/suite/logTransfer";

/** What the page receives: posted with its buffers handed over, as the log reader does. */
function send(recording: Recording) {
  const parsed = { recording, analysis: analyze(recording) };
  const { log, transfer } = packLog(parsed);
  return { parsed, received: unpackLog(structuredClone(log, { transfer })), transfer };
}
const bytes = demoLog({ sha: "a".repeat(40) });
const demo = () => parseWPILog(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, "practice.wpilog");

it("delivers a log exactly as the reader parsed it", () => {
  const { parsed, received, transfer } = send(demo());
  expect(JSON.parse(JSON.stringify(received))).toEqual(JSON.parse(JSON.stringify(parsed)));
  expect(analyze(received.recording)).toEqual(parsed.analysis);
  // Handed over, not copied.
  expect(transfer.length).toBeGreaterThan(0);
  expect(transfer.every((b) => b.byteLength === 0)).toBe(true);
});

it("keeps text, flags, mixed values, empty and thinned signals", () => {
  const { received } = send({
    name: "odd",
    duration: 3,
    warnings: ["w"],
    channels: [
      { name: "text", type: "string", samples: [{ time: 0, value: "A" }, { time: 1, value: "" }] },
      { name: "flag", type: "boolean", samples: [{ time: 0, value: true }, { time: 1, value: false }] },
      { name: "mixed", type: "json", samples: [{ time: 0, value: 1 }, { time: 1, value: "x" }, { time: 2, value: false }] },
      { name: "empty", type: "double", samples: [] },
      { name: "thinned", type: "double", samples: [{ time: 0.1, value: -0.5 }], sourceSamples: 900 },
    ],
  });
  const [text, flag, mixed, empty, thinned] = received.recording.channels;
  expect(text.samples.map((s) => s.value)).toEqual(["A", ""]);
  expect(flag.samples.map((s) => s.value)).toEqual([true, false]);
  expect(mixed.samples.map((s) => s.value)).toEqual([1, "x", false]);
  expect(empty.samples).toEqual([]);
  expect(thinned).toMatchObject({ sourceSamples: 900, samples: [{ time: 0.1, value: -0.5 }] });
  expect("sourceSamples" in text).toBe(false);
  expect(received.recording.channels.map(sampleCount)).toEqual([2, 2, 3, 0, 1]);
});

it("rebuilds a signal's samples once, when first read", () => {
  const { received } = send(demo());
  const [channel] = received.recording.channels;
  expect(Object.getOwnPropertyDescriptor(channel, "samples")?.get).toBeTruthy();
  expect(channel.samples).toBe(channel.samples);
});
