import { indexWPILog } from "./core/wpilog.ts";

/** Indexes a log off the main thread and hands the bytes and the index back without copying them. */
self.onmessage = async (event: MessageEvent<{ id: number; buffer: ArrayBuffer; gzip?: boolean }>) => {
  const { id } = event.data;
  try {
    let buffer = event.data.buffer;
    if (event.data.gzip) buffer = await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
    const started = performance.now();
    const index = indexWPILog(buffer);
    const ms = performance.now() - started;
    (self as unknown as Worker).postMessage({ id, index, buffer, ms }, [buffer, ...index.entries.map((e) => e.records.buffer as ArrayBuffer)]);
  } catch (error) {
    (self as unknown as Worker).postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
