/** CTRE Hoot logs in Studio. Hoot is a closed format that only CTRE's owlet tool reads, so Studio can't
 * convert it itself: the host (the desktop app, app/src/suite/studio/hoot.tsx) supplies a converter, and
 * the store runs it before the log worker. This file stays web-safe: no desktop imports. */
import { create } from "zustand";
import { detectFormat } from "./core/convert.ts";

export interface HootConversion {
  /** The WPILOG owlet wrote, its files (one per GB) joined into one. */
  buffer: ArrayBuffer;
  /** false: some devices aren't Pro-licensed, so fewer of their signals were logged. null: unknown. */
  allPro: boolean | null;
  /** Bytes of owlet's output that couldn't be read as WPILOG records and were left out (normally 0). */
  skippedBytes: number;
}
export type HootConverter = (file: { name: string; buffer: ArrayBuffer }) => Promise<HootConversion>;

let converter: HootConverter | null = null;
/** Set by Studio's host (StudioApp registers `host.convertHoot`); null removes it. */
export function setHootConverter(next: HootConverter | null) {
  converter = next;
}

/** What to tell the person about the Hoot log that is open: nothing unless the last opened log was one. */
export const useHootStatus = create<{ log: string | null; nonPro: boolean; skippedBytes: number }>(() => ({ log: null, nonPro: false, skippedBytes: 0 }));

const HIDE_NON_PRO = "mayhem.studio.hide-hoot-non-pro";
export function nonProNoticeHidden() {
  try {
    return localStorage.getItem(HIDE_NON_PRO) === "yes";
  } catch {
    return false;
  }
}
/** "Don't show again" for the non-Pro notice, as AdvantageScope's skipHootNonProWarning. */
export function hideNonProNotice() {
  try {
    localStorage.setItem(HIDE_NON_PRO, "yes");
  } catch {
    /* storage unavailable: the notice comes back next time */
  }
  useHootStatus.setState({ nonPro: false });
}

/** The log as Studio can read it: a Hoot log converted to WPILOG by the host; anything else as it is. With
 * no converter (the web build) a Hoot log goes on unchanged and the log worker explains where to open it. */
export async function hootToWPILog(name: string, buffer: ArrayBuffer): Promise<ArrayBuffer> {
  if (detectFormat(name, new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 16))) !== "hoot") {
    useHootStatus.setState({ log: null, nonPro: false, skippedBytes: 0 });
    return buffer;
  }
  if (!converter) return buffer;
  const converted = await converter({ name, buffer });
  useHootStatus.setState({ log: name, nonPro: converted.allPro === false && !nonProNoticeHidden(), skippedBytes: converted.skippedBytes });
  return converted.buffer;
}

/** A Hoot log embedded in a WPILOG (a `log:hoot` entry) converted by the host, or null without a converter. */
export async function convertHootChild(name: string, buffer: ArrayBuffer): Promise<ArrayBuffer | null> {
  if (!converter) return null;
  return (await converter({ name: `${name.split("/").pop() || "embedded"}.hoot`, buffer })).buffer;
}
