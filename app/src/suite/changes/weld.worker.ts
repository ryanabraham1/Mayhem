import { creased, weld, type Shaded, type WeldPart } from "../core/weld.ts";

/** A large CAD model made light enough to draw at sim rate (core/weld.ts), off the page's thread. */
self.onmessage = (event: MessageEvent<{ groups: WeldPart[][]; grid: number }>) => {
  const out: Shaded[] = event.data.groups.map((parts) => creased(weld(parts, event.data.grid)));
  self.postMessage(out, { transfer: out.flatMap((s) => [s.positions.buffer, s.normals.buffer, s.index.buffer]) });
};
