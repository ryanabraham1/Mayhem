/** Saving a file Studio made (an export, a live session): the save dialog on the desktop app, a download in
 * the browser. Returns where it went (a path or the file name), or null when the person cancelled. */
const isDesktop = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const LABEL: Record<string, string> = { csv: "CSV", wpilog: "WPILOG", mcap: "MCAP", txt: "Text", json: "JSON" };

export async function saveFile(name: string, data: string | Uint8Array): Promise<string | null> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (isDesktop()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({ defaultPath: name, filters: [{ name: LABEL[ext] ?? ext.toUpperCase(), extensions: [ext] }] });
    if (!path) return null;
    const head = new TextEncoder().encode(path);
    const body = new Uint8Array(4 + head.length + bytes.length);
    new DataView(body.buffer).setUint32(0, head.length, true);
    body.set(head, 4);
    body.set(bytes, 4 + head.length);
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("studio_save_file", body);
    return path;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: ext === "csv" ? "text/csv" : "application/octet-stream" }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  return name;
}
