/** Compressed log files unpacked before reading: gzip (`.wpilog.gz`, any format) and xz (`.wpilogxz`, the
 * xz-compressed WPILOG AdvantageKit can write). xz is decoded by xz-decompress (xz-embedded in WebAssembly),
 * the decoder AdvantageScope's web build uses, so it works in the browser and the desktop app alike. */
import { isGzip, isXz } from "./convert.ts";

const read = (stream: ReadableStream<Uint8Array>) => new Response(stream).arrayBuffer();

/** The file's bytes, decompressed when it is gzip or xz; as they are otherwise. */
export async function unpackLog(bytes: Uint8Array): Promise<Uint8Array> {
  if (isGzip(bytes)) return new Uint8Array(await read(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip"))));
  if (isXz(bytes)) {
    const { XzReadableStream } = await import("xz-decompress");
    try {
      return new Uint8Array(await read(new XzReadableStream(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream())));
    } catch (error) {
      throw new Error(`This xz file could not be decompressed (${error instanceof Error ? error.message : String(error)}). It may be cut off or damaged.`);
    }
  }
  return bytes;
}
