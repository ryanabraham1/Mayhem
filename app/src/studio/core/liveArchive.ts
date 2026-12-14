// Live recordings kept in the browser's storage while they are made, so a session survives the app closing,
// crashing or reloading. Each session is a WPILOG written in chunks as it grows; the newest few are kept.

const DB_NAME = "mayhem-studio-live";
const SESSIONS = "sessions";
const CHUNKS = "chunks";
/** How many recent sessions to keep. */
export const KEEP_SESSIONS = 3;

export interface LiveSession {
  id: string;
  name: string;
  /** When recording began and last wrote, ms since the epoch. */
  started: number;
  updated: number;
  bytes: number;
  /** Seconds of robot time recorded. */
  duration: number;
}

let opening: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("This browser has no storage for live sessions."));
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(SESSIONS, { keyPath: "id" });
      request.result.createObjectStore(CHUNKS, { keyPath: ["id", "seq"] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((e) => {
    opening = null;
    throw e;
  });
  return opening;
}

function done(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("Storage write was aborted."));
  });
}

const request = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

/** Recent sessions, newest first. */
export async function listSessions(): Promise<LiveSession[]> {
  const d = await db();
  const all = await request(d.transaction(SESSIONS).objectStore(SESSIONS).getAll() as IDBRequest<LiveSession[]>);
  return all.sort((a, b) => b.updated - a.updated);
}

export async function deleteSession(id: string) {
  const d = await db();
  const tx = d.transaction([SESSIONS, CHUNKS], "readwrite");
  tx.objectStore(SESSIONS).delete(id);
  tx.objectStore(CHUNKS).delete(IDBKeyRange.bound([id, 0], [id, Infinity]));
  await done(tx);
}

/** The session's WPILOG bytes. */
export async function readSession(id: string): Promise<ArrayBuffer> {
  const d = await db();
  const chunks = await request(
    d.transaction(CHUNKS).objectStore(CHUNKS).getAll(IDBKeyRange.bound([id, 0], [id, Infinity])) as IDBRequest<{ seq: number; bytes: Uint8Array }[]>,
  );
  chunks.sort((a, b) => a.seq - b.seq);
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.bytes.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c.bytes, at);
    at += c.bytes.length;
  }
  return out.buffer;
}

/** Writes a growing recording to storage: call `write` with everything recorded so far; only what is new is stored. */
export class SessionWriter {
  readonly id: string;
  private seq = 0;
  private written = 0;
  private meta: LiveSession;
  private chain: Promise<void>;
  /** Set when storage refused a write (full, or private browsing); the recording itself goes on. */
  failed: string | null = null;

  constructor(name: string) {
    this.id = `live-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const now = Date.now();
    this.meta = { id: this.id, name, started: now, updated: now, bytes: 0, duration: 0 };
    // Make room first: only the newest sessions are kept.
    this.chain = listSessions()
      .then((all) => Promise.all(all.slice(KEEP_SESSIONS - 1).map((s) => deleteSession(s.id))))
      .then(() => undefined)
      .catch((e) => this.fail(e));
  }

  private fail(e: unknown) {
    this.failed = e instanceof Error ? e.message : String(e);
  }

  /** Stores what `log` recorded since the last write (it only ever appends). */
  write(log: { sizeBytes: number; bytesFrom(offset: number): Uint8Array }, duration: number): Promise<void> {
    if (this.failed || log.sizeBytes <= this.written) return this.chain;
    const chunk = log.bytesFrom(this.written);
    this.written += chunk.length;
    const seq = this.seq++;
    this.meta = { ...this.meta, updated: Date.now(), bytes: this.written, duration };
    const meta = this.meta;
    this.chain = this.chain.then(async () => {
      if (this.failed) return;
      try {
        const d = await db();
        const tx = d.transaction([SESSIONS, CHUNKS], "readwrite");
        tx.objectStore(CHUNKS).put({ id: this.id, seq, bytes: chunk });
        tx.objectStore(SESSIONS).put(meta);
        await done(tx);
      } catch (e) {
        this.fail(e);
      }
    });
    return this.chain;
  }

  /** Resolves when everything written so far is stored. */
  flushed() {
    return this.chain;
  }
}
