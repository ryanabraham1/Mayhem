/** Where the web Studio gets logs from: a URL, or the team site's log library when Studio is hosted there.
 * The site says so with <meta name="mayhem-studio:cloud" content="/api/robot-logs"> in studio.html (its
 * vendor script writes it); a plain build has no library and opens files and URLs only. */
import { create } from "zustand";
import { isGzip } from "../core/convert";
import type { FolderCount } from "../../suite/logFolders";

export interface HostConfig {
  /** The site's robot-log API (same origin, team sign-in cookie): GET list, GET <id>/file → { url, name }. */
  cloud?: string;
  /** Where "back" goes on the site, and what it is called. */
  back?: { href: string; label: string };
  /** Where to sign in; `next` is appended. */
  login?: string;
}

export function hostConfig(doc: Document = document): HostConfig {
  const meta = (name: string) => doc.querySelector<HTMLMetaElement>(`meta[name="mayhem-studio:${name}"]`)?.content.trim() || undefined;
  const back = meta("back");
  const [href, label] = back ? back.split("|") : [];
  return { cloud: meta("cloud"), back: href ? { href, label: label || "Back" } : undefined, login: meta("login") };
}

/** Recordings bigger than this are refused before download, as on the site. */
export const MAX_LOG_BYTES = 250 * 1024 * 1024;

export interface Download {
  name: string;
  loaded: number;
  total: number | null;
  abort: () => void;
}
/** The download in progress, for the progress toast. */
export const useDownload = create<{ current: Download | null }>(() => ({ current: null }));

/** Downloads `url`, reporting progress, and refuses anything bigger than MAX_LOG_BYTES. */
export async function download(url: string, name: string, init: RequestInit = {}): Promise<ArrayBuffer> {
  const controller = new AbortController();
  const progress: Download = { name, loaded: 0, total: null, abort: () => controller.abort() };
  useDownload.setState({ current: progress });
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) throw new Error(`Could not download ${name} (${response.status}).`);
    const total = Number(response.headers.get("content-length")) || null;
    if (total && total > MAX_LOG_BYTES) throw new Error(`${name} is larger than the 250 MB limit.`);
    useDownload.setState({ current: { ...progress, total } });
    if (!response.body) return await response.arrayBuffer();
    let shown = 0;
    return await readLimited(response.body, name, (loaded) => {
      if (loaded - shown > 1 << 18) {
        shown = loaded;
        useDownload.setState({ current: { ...progress, total, loaded } });
      }
    });
  } catch (e) {
    throw e instanceof DOMException && e.name === "AbortError" ? new Error("Download cancelled.") : e;
  } finally {
    useDownload.setState({ current: null });
  }
}

/** Enforce the same limit on transferred and expanded bytes, even without Content-Length. */
async function readLimited(stream: ReadableStream<Uint8Array>, name: string, onProgress?: (loaded: number) => void): Promise<ArrayBuffer> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.byteLength;
    if (loaded > MAX_LOG_BYTES) {
      await reader.cancel();
      throw new Error(`${name} is larger than the 250 MB limit.`);
    }
    onProgress?.(loaded);
  }
  const bytes = new Uint8Array(loaded);
  let at = 0;
  for (const p of parts) bytes.set(p, (at += p.byteLength) - p.byteLength);
  return bytes.buffer;
}

/** A log's name from its URL: the last path segment. */
export function nameFromUrl(url: string): string {
  try {
    return decodeURIComponent(new URL(url, location.href).pathname.split("/").pop() || "") || "log.wpilog";
  } catch {
    return "log.wpilog";
  }
}

export interface CloudLog {
  sha256: string;
  name: string;
  size: number;
  created_at: string;
  device?: { name: string } | null;
  /** The team folder it is filed in (sites with folders). */
  folder?: string | null;
}

export class SignInError extends Error {}

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (response.status === 401) throw new SignInError(body.error || "Sign in to the team site to see its logs.");
  if (!response.ok) throw new Error(body.error || `The team site answered ${response.status}.`);
  return body;
}

/** One page of the site's library, newest first; `next` is the cursor for the page after it. */
/** A page of the library, newest first; `folder` lists one folder's logs (not its subfolders'). */
export async function listCloud(
  api: string,
  before?: string | null,
  folder?: string,
): Promise<{ logs: CloudLog[]; next: string | null; folders?: FolderCount[] }> {
  const query = new URLSearchParams();
  if (before) query.set("before", before);
  if (folder) query.set("folder", folder);
  const url = query.size ? `${api}?${query}` : api;
  return readJson(await fetch(url, { cache: "no-store", credentials: "same-origin" }));
}

const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), (n) => n.toString(16).padStart(2, "0")).join("");

/** Downloads a library log by its SHA-256 (the site's id) and checks the bytes are that log. */
export async function fetchCloud(api: string, id: string): Promise<{ name: string; bytes: ArrayBuffer }> {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("That is not a team log id.");
  const info = await readJson<{ url: string; name: string }>(await fetch(`${api}/${id}/file`, { cache: "no-store", credentials: "same-origin" }));
  const stored = await download(info.url, info.name, { cache: "no-store" });
  // The library id hashes the original WPILOG. Older recordings are stored plain.
  const bytes = isGzip(new Uint8Array(stored))
    ? await readLimited(new Response(stored).body!.pipeThrough(new DecompressionStream("gzip")), info.name)
    : stored;
  if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== id) throw new Error("The downloaded log does not match the team library's copy. Try again.");
  return { name: info.name, bytes };
}
