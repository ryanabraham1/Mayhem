import { afterEach, expect, it, vi } from "vitest";
import { bridgeConnected, startBridge } from "../src/control/bridge";
import { act } from "../src/control/ui";

afterEach(() => vi.unstubAllGlobals());

it("presses the plus key and key combinations", () => {
  const pressed: string[] = [];
  const note = (e: KeyboardEvent) => pressed.push(`${e.ctrlKey ? "ctrl " : ""}${e.shiftKey ? "shift " : ""}${e.key}`);
  document.addEventListener("keydown", note);
  for (const key of ["+", "Control++", "Control+k", "Control+Shift+K", "Enter"]) act("press", undefined, key);
  document.removeEventListener("keydown", note);
  expect(pressed).toEqual(["+", "ctrl +", "ctrl k", "ctrl shift K", "Enter"]);
});

it("stays connected when the socket of a bridge stopped earlier closes late", () => {
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    onopen?: () => void;
    onclose?: () => void;
    constructor() {
      sockets.push(this);
    }
    send() {}
    close() {} // a browser reports the close later
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  const info = { app: "test", version: "1", status: () => ({}) };
  const stopFirst = startBridge(info);
  sockets[0].onopen!();
  stopFirst();
  const stopSecond = startBridge(info);
  sockets[1].onopen!();
  sockets[0].onclose!();
  expect(bridgeConnected()).toBe(true);
  stopSecond();
  expect(bridgeConnected()).toBe(false);
});
