import { expect, test, type Page } from "@playwright/test";
import { desktop, fixtureRepo } from "./reviewBridge";

// More windows of the app (suite/windows.ts) and Studio on the app's own simulation: the live sim
// serves NetworkTables at 127.0.0.1:5810, so Studio, in another window, streams from it.

/** The answer to the app's timestamp probe, without which it reconnects. */
const pong = [0x94, 0xff, 0, 2, 0];
/** One NetworkTables double as the robot sends it (NT4: MessagePack [topic id, µs, type 1, float64]). */
const double = (id: number, micros: number, v: number) => {
  const b = Buffer.alloc(8);
  b.writeDoubleBE(v);
  return [0x94, id, 0xce, micros >>> 24, (micros >>> 16) & 255, (micros >>> 8) & 255, micros & 255, 1, 0xcb, ...b];
};

/** A simulated robot at 127.0.0.1:5810, and the desktop saying Mayhem's live sim runs. Returns the hosts asked for. */
async function simulation(page: Page) {
  const hosts: string[] = [];
  await page.routeWebSocket(/:5810\/nt\//, (socket) => {
    hosts.push(new URL(socket.url()).hostname);
    socket.onMessage((message) => {
      if (typeof message !== "string") socket.send(Buffer.from(pong));
    });
    socket.send(JSON.stringify([{ method: "announce", params: { id: 1, name: "/SmartDashboard/Elevator/Height", type: "double" } }]));
    let t = 0;
    const timer = setInterval(() => socket.send(Buffer.from([...pong, ...double(1, (t += 20000), Math.sin(t / 1e6))])), 50);
    socket.onClose(() => clearInterval(timer));
  });
  await page.addInitScript(() => {
    const internals = (window as any).__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    internals.invoke = async (cmd: string, args: unknown) => (cmd === "sim_session_running" ? true : invoke(cmd, args));
  });
  return hosts;
}

test("Studio offers Mayhem's running simulation and streams it, leaving the robot address alone", async ({ page }) => {
  await desktop(page, fixtureRepo());
  const hosts = await simulation(page);
  await page.goto("/");
  await page.getByRole("navigation", { name: "Suite tools" }).getByRole("button", { name: "Studio" }).click();
  const offer = page.getByRole("group", { name: "Mayhem's simulation" });
  await expect(offer).toContainText("Mayhem's simulation is running on this computer.");
  const address = await page.getByRole("textbox", { name: "Robot address" }).inputValue();
  await page.screenshot({ path: test.info().outputPath("studio-sim-offer.png") });
  await offer.getByRole("button", { name: "Connect to the sim" }).click();
  await expect(page.getByText(/^Streaming from 127\.0\.0\.1/)).toBeVisible();
  expect(hosts).toContain("127.0.0.1");
  await expect(offer).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Signals" })).toContainText("SmartDashboard");
  await page.screenshot({ path: test.info().outputPath("studio-sim-streaming.png") });
  // The robot address is still the real robot's: the sim was a connection, not a new address.
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("textbox", { name: "Robot address" })).toHaveValue(address);
});

test("a window opened to watch the sim opens on Studio and connects to it by itself", async ({ page }) => {
  await desktop(page, fixtureRepo());
  await simulation(page);
  await page.goto("/?window=wtest&page=studio&sim=1");
  await expect(page.getByRole("navigation", { name: "Suite tools" }).getByRole("button", { name: "Studio" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText(/^Streaming from 127\.0\.0\.1/)).toBeVisible();
});

test("Open in new window opens the page shown in a window of its own; the first window's page is kept", async ({ page, context }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Suite tools" });
  await nav.getByRole("button", { name: "Studio" }).click();
  await nav.getByRole("button", { name: "State machines" }).click();
  const opened = context.waitForEvent("page");
  await page.getByRole("button", { name: "Open in new window" }).click();
  const second = await opened;
  expect(new URL(second.url()).searchParams.get("page")).toBe("states");
  const secondNav = second.getByRole("navigation", { name: "Suite tools" });
  await expect(secondNav.getByRole("button", { name: "State machines" })).toHaveAttribute("aria-current", "page");
  // Moving around the second window doesn't change the page the app reopens on.
  await secondNav.getByRole("button", { name: "Logs" }).click();
  await expect(secondNav.getByRole("button", { name: "Logs" })).toHaveAttribute("aria-current", "page");
  await page.reload();
  await expect(nav.getByRole("button", { name: "State machines" })).toHaveAttribute("aria-current", "page");
});
