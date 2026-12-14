/** How Studio reaches a Phoenix Diagnostics server: through the desktop app (no CORS limits), else plain fetch. */
import { fetchTransport, type PhoenixTransport } from "./core/phoenix.ts";

const isDesktop = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const desktopTransport: PhoenixTransport = async (address, query, timeoutMs) => {
  const { invoke } = await import("@tauri-apps/api/core");
  return JSON.parse(await invoke<string>("phoenix_request", { address, query, timeoutMs }));
};

export const phoenixTransport = (): PhoenixTransport => (isDesktop() ? desktopTransport : fetchTransport);
