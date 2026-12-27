/** Connects the running app to the local agent bridge (scripts/agent-bridge.mjs, started by
 * `node scripts/mayhem.mjs mcp`), so an agent's MCP tools reach this window: list and run commands,
 * read what is on screen, click and type. Only ever connects to this computer (127.0.0.1). */
import { listCommands, registerCommands, runCommand } from "./registry";
import { act, snapshot, type UiAction } from "./ui";

export const BRIDGE_PORT = 47820;
const ENABLED_KEY = "mayhem.agent-bridge";

export interface BridgeInfo {
  app: string;
  version: string;
  status: () => Record<string, unknown>;
}

type Listener = (connected: boolean) => void;
const listeners = new Set<Listener>();
let connected = false;
export const bridgeConnected = () => connected;
export function onBridge(listener: Listener) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
const setConnected = (v: boolean) => {
  if (v === connected) return;
  connected = v;
  listeners.forEach((l) => l(v));
};

export function bridgeEnabled(defaultOn: boolean) {
  try {
    const v = localStorage.getItem(ENABLED_KEY);
    return v === null ? defaultOn : v === "on";
  } catch {
    return defaultOn;
  }
}
const enabledListeners = new Set<() => void>();
/** Calls `listener` when the "let agents control this window" setting changes. */
export function onBridgeEnabled(listener: () => void) {
  enabledListeners.add(listener);
  return () => void enabledListeners.delete(listener);
}
export function setBridgeEnabled(on: boolean) {
  try {
    localStorage.setItem(ENABLED_KEY, on ? "on" : "off");
  } catch {
    /* storage blocked: the choice lasts for this session */
  }
  enabledListeners.forEach((l) => l());
}

/** Starts connecting (and reconnecting) to the bridge. Returns a function that stops it. */
export function startBridge(info: BridgeInfo, port = BRIDGE_PORT): () => void {
  let socket: WebSocket | null = null;
  let stopped = false;
  let delay = 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unregister = registerCommands([
    {
      name: "ui.snapshot",
      description: "What is on screen: headings, alerts, open dialogs and every operable element (role, name, value, state) with a ref for ui.act.",
      params: { within: { type: "string", description: "CSS selector to limit the snapshot to" } },
      run: (a) => snapshot({ within: a.within as string | undefined }),
    },
    {
      name: "ui.act",
      description: "Operate an element by its name or ref from ui.snapshot: click, fill, select, check, uncheck, press (value: a key like Enter, Escape, Control+k), focus, hover, scroll.",
      params: {
        action: { type: "string", description: "What to do", required: true, enum: ["click", "fill", "select", "check", "uncheck", "press", "focus", "hover", "scroll"] },
        target: { type: "string", description: "Element name (as ui.snapshot shows it) or ref" },
        value: { type: "string", description: "Text to fill, option to select, or key to press" },
        role: { type: "string", description: "Only elements with this role (button, tab, textbox, …)" },
      },
      run: (a) => act(a.action as UiAction, a.target as string | undefined, a.value as string | undefined, a.role as string | undefined),
    },
  ]);
  const handle = async (method: string, params: Record<string, unknown>) => {
    switch (method) {
      case "status":
        return { app: info.app, version: info.version, url: location.href, title: document.title, ...info.status() };
      case "commands":
        return listCommands();
      case "run":
        return await runCommand(String(params.name ?? ""), (params.args as Record<string, unknown>) ?? {});
      case "snapshot":
        return snapshot({ within: params.within as string | undefined });
      case "act":
        return act(params.action as UiAction, params.target as string | undefined, params.value as string | undefined, params.role as string | undefined);
    }
    throw new Error(`Unknown bridge method ${method}.`);
  };
  const connect = () => {
    if (stopped) return;
    try {
      socket = new WebSocket(`ws://127.0.0.1:${port}/app`);
    } catch {
      retry();
      return;
    }
    const s = socket;
    s.onopen = () => {
      delay = 1000;
      setConnected(true);
      s.send(JSON.stringify({ type: "hello", role: "app", app: info.app, version: info.version, title: document.title, url: location.href }));
    };
    s.onmessage = async (event) => {
      let message: { type?: string; id?: number; method?: string; params?: Record<string, unknown> };
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (message.type !== "call" || typeof message.id !== "number") return;
      try {
        const result = await handle(String(message.method), message.params ?? {});
        s.send(JSON.stringify({ type: "result", id: message.id, result: result === undefined ? null : result }));
      } catch (error) {
        s.send(JSON.stringify({ type: "error", id: message.id, error: error instanceof Error ? error.message : String(error) }));
      }
    };
    s.onclose = () => {
      // Stopped: a bridge started since may already be connected.
      if (socket !== s) return;
      socket = null;
      setConnected(false);
      retry();
    };
    s.onerror = () => s.close();
  };
  const retry = () => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(connect, delay);
    // Quick at first (the agent is usually starting right now), then rarely: every failed attempt
    // shows up in the browser console.
    delay = Math.min(30_000, delay * 1.6);
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    socket?.close();
    socket = null;
    setConnected(false);
    unregister();
  };
}
