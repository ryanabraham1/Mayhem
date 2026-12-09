import type { Analysis, Channel, Recording, Sample } from "./core/analysis.ts";

/**
 * How a parsed log gets from the log reader (log.worker.ts) to the page. A big log is millions of
 * samples, and copying them between threads as objects froze the app for as long as it took to
 * rebuild them all. Packed, they are a few arrays handed over without copying, and a signal's
 * samples are rebuilt when something first reads them: opening a log reads only the signals shown.
 */
interface PackedChannel {
  name: string;
  type: string;
  sourceSamples?: number;
  times: Float64Array;
  /** Numbers and flags (0 or 1) in an array of their own; text, and mixed signals, as they are. */
  kind: "number" | "boolean" | "other";
  values: Float64Array | Uint8Array | Sample["value"][];
}
export interface PackedLog {
  recording: Omit<Recording, "channels"> & { channels: PackedChannel[] };
  analysis: Omit<Analysis, "estimatedCurrent"> & { estimatedCurrent?: PackedChannel };
}
export interface ParsedLog {
  recording: Recording;
  analysis: Analysis;
}

function packChannel({ name, type, sourceSamples, samples }: Channel): PackedChannel {
  const n = samples.length;
  const times = new Float64Array(n);
  for (let i = 0; i < n; i++) times[i] = samples[i].time;
  const only = n ? typeof samples[0].value : "string";
  const kind = (only === "number" || only === "boolean") && samples.every((s) => typeof s.value === only) ? only : "other";
  let values: PackedChannel["values"];
  if (kind === "other") values = samples.map((s) => s.value);
  else {
    values = kind === "number" ? new Float64Array(n) : new Uint8Array(n);
    for (let i = 0; i < n; i++) values[i] = Number(samples[i].value);
  }
  return { name, type, ...(sourceSamples === undefined ? {} : { sourceSamples }), times, kind, values };
}

function readSamples({ times, kind, values }: PackedChannel): Sample[] {
  const samples = new Array<Sample>(times.length);
  for (let i = 0; i < samples.length; i++) samples[i] = { time: times[i], value: kind === "boolean" ? values[i] === 1 : values[i] };
  return samples;
}

const counts = new WeakMap<Channel, number>();
/** How many samples a signal has, without rebuilding them. */
export const sampleCount = (channel: Channel) => counts.get(channel) ?? channel.samples.length;

function unpackChannel(packed: PackedChannel): Channel {
  let samples: Sample[] | undefined;
  const channel: Channel = {
    name: packed.name,
    type: packed.type,
    ...(packed.sourceSamples === undefined ? {} : { sourceSamples: packed.sourceSamples }),
    get samples() {
      return (samples ??= readSamples(packed));
    },
  };
  counts.set(channel, packed.times.length);
  return channel;
}

/** A parsed log ready to post, and the buffers to hand over with it. */
export function packLog({ recording, analysis }: ParsedLog): { log: PackedLog; transfer: ArrayBuffer[] } {
  const { estimatedCurrent, ...rest } = analysis;
  const channels = recording.channels.map(packChannel);
  const estimated = estimatedCurrent && packChannel(estimatedCurrent);
  const transfer = [...channels, ...(estimated ? [estimated] : [])].flatMap((c) =>
    [c.times, c.values].flatMap((v) => (ArrayBuffer.isView(v) ? [v.buffer as ArrayBuffer] : [])),
  );
  return { log: { recording: { ...recording, channels }, analysis: { ...rest, ...(estimated ? { estimatedCurrent: estimated } : {}) } }, transfer };
}

export function unpackLog({ recording, analysis }: PackedLog): ParsedLog {
  const { estimatedCurrent, ...rest } = analysis;
  return {
    recording: { ...recording, channels: recording.channels.map(unpackChannel) },
    analysis: { ...rest, ...(estimatedCurrent ? { estimatedCurrent: unpackChannel(estimatedCurrent) } : {}) },
  };
}

/** What the log reader is asked, and what it answers. The file's bytes go there and back uncopied. */
export interface LogRequest {
  id: number;
  buffer: ArrayBuffer;
  name: string;
  policy?: unknown;
}
export type LogReply = { id: number } & ({ log: PackedLog; buffer: ArrayBuffer } | { error: string });
