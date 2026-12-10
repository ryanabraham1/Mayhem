import { expect, test, type WebSocketRoute } from "@playwright/test";

/** One NetworkTables value as the robot sends it (NT4: MessagePack [topic id, µs, type, value]). */
const value = (id: number, micros: number, text: string) => [0x94, id, 0xce, micros >>> 24, (micros >>> 16) & 255, (micros >>> 8) & 255, micros & 255, 4, 0xa0 + text.length, ...Buffer.from(text)];
/** The answer to the app's timestamp probe, without which it reconnects. */
const pong = [0x94, 0xff, 0, 2, 0];

test("follows a state machine live on the robot, and keeps one subscription while values stream in", async ({ page }) => {
  let robot: WebSocketRoute | undefined;
  const asked: { method: string }[] = [];
  await page.routeWebSocket(/:5810\/nt\//, (socket) => {
    robot = socket;
    socket.onMessage((message) => {
      if (typeof message === "string") asked.push(...(JSON.parse(message) as { method: string }[]));
      else socket.send(Buffer.from(pong));
    });
    socket.send(JSON.stringify([{ method: "announce", params: { id: 1, name: "/Mayhem/States/Intake/state", type: "string" } }]));
  });
  let sent = 0;
  const send = (state: string) => robot!.send(Buffer.from([...pong, ...value(1, ++sent, state)]));

  await page.goto("/");
  await page.getByRole("button", { name: "State machines", exact: true }).click();
  await page.getByRole("button", { name: /Intake state machine/ }).click();
  await page.getByRole("button", { name: "Live robot" }).click();
  await expect(page.getByText(/^Live · /)).toBeVisible();
  for (const state of ["Idle", "Acquiring", "Holding"]) {
    send(state);
    await expect(page.locator(".mx-state.is-active")).toContainText(state);
  }

  // The Overview asks for the values it shows once, however many arrive while it is open.
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator(".mx-side-robot")).toContainText("Live");
  const before = asked.length;
  for (let i = 0; i < 15; i++) {
    send(i % 2 ? "Idle" : "Holding");
    await page.waitForTimeout(60);
  }
  expect(asked.slice(before)).toEqual([]);
});
