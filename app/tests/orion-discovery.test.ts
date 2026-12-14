import { describe, expect, it } from "vitest";
import { orionsInClients } from "../src/suite/cameras";

describe("orionsInClients", () => {
  it("finds every Orion among the robot's NetworkTables clients, with the address it connects from", () => {
    const clients = [
      { id: "orion-shooter", conn: "10.32.56.11:52114" },
      { id: "AdvantageScope@1", conn: "10.32.56.5:61000" },
      { id: "orion-intake@2", conn: "10.32.56.12:40022" },
      { id: "orion-shooter@3", conn: "10.32.56.11:52200" },
      { id: "orion-v6", conn: "[fe80::1]:5000" },
      { id: "orion-", conn: "10.32.56.14:1" },
      { id: 7, conn: "10.32.56.15:1" },
    ];
    expect(orionsInClients(clients)).toEqual([
      { name: "intake", host: "10.32.56.12", source: "robot" },
      { name: "shooter", host: "10.32.56.11", source: "robot" },
      { name: "v6", host: "fe80::1", source: "robot" },
    ]);
  });
  it("is empty for anything that isn't a client list", () => {
    expect(orionsInClients(null)).toEqual([]);
    expect(orionsInClients({ id: "orion-a" })).toEqual([]);
  });
});
