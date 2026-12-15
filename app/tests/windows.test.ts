import { describe, expect, it } from "vitest";
import { isExtraWindow, windowStart, windowUrl } from "../src/suite/windows";

describe("app windows", () => {
  it("the first window has no window id and opens where it was", () => {
    expect(isExtraWindow("")).toBe(false);
    expect(isExtraWindow("?studio-popout=x&dash=y")).toBe(false);
    expect(windowStart("")).toEqual({ sim: false });
  });

  it("another window's address says its page and whether it watches the sim", () => {
    const url = windowUrl("w1", { page: "studio", sim: true }, "http://127.0.0.1:1420/?old=1#hash");
    expect(url).toBe("http://127.0.0.1:1420/?window=w1&page=studio&sim=1");
    const query = new URL(url).search;
    expect(isExtraWindow(query)).toBe(true);
    expect(windowStart(query)).toEqual({ page: "studio", sim: true });
    expect(windowStart(new URL(windowUrl("w2", { page: "states", sim: false }, "http://x/")).search)).toEqual({ page: "states", sim: false });
  });
});
