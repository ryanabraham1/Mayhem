// The season's field model: WPILib's own layout (the asset the season names), never whichever
// matching asset a folder happens to list first. AdvantageScope's autoAssets has both 2025 fields,
// and "AndyMark" sorts before "Welded": the live sim drew the AndyMark field (tags up to 7 cm off
// WPILib's welded layout, which the robot code's sim uses).
import { describe, expect, it } from "vitest";
import { fieldFor, seasonField, type Asset } from "../src/three/advantageScope";
import { SEASONS } from "../src/suite/core/seasons";

const y2025 = SEASONS.find((s) => s.year === 2025)!;
const y2026 = SEASONS.find((s) => s.year === 2026)!;
const field = (name: string): Asset => ({ kind: "field", name, dir: `/a/${name}`, config: "{}", models: ["model.glb"] }) as Asset;

describe("the season's field model", () => {
  it("is the asset the season names (WPILib's layout), wherever it is listed", () => {
    const list = [field("Field3d_2025FRCFieldAndyMarkV3"), field("Field3d_2025FRCFieldWeldedV3"), field("Field3d_2026FRCFieldV2")];
    expect(seasonField(list, y2025)?.name).toBe("Field3d_2025FRCFieldWeldedV3");
    expect(fieldFor(list, y2025)?.name).toBe("Field3d_2025FRCFieldWeldedV3");
    expect(seasonField(list, y2026)?.name).toBe("Field3d_2026FRCFieldV2");
  });

  it("falls back to another version of the season's field when the named one is missing", () => {
    expect(seasonField([field("Field3d_2025FRCFieldAndyMarkV3")], y2025)?.name).toBe("Field3d_2025FRCFieldAndyMarkV3");
    expect(seasonField([field("Field3d_2026FRCFieldV1")], y2026)?.name).toBe("Field3d_2026FRCFieldV1");
  });
});
