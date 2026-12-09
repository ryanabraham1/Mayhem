import { memo } from "react";
import type { Decoration, FieldDrawing, Vec2 } from "./core/seasons.ts";
export type { Decoration, FieldDrawing };
const pts = (p: Vec2[]) => p.map(([x, y]) => `${x},${y}`).join(" ");
const DECO_STYLE: Record<
  string,
  { fill?: string; stroke?: string; op?: number }
> = {
  blueZone: { fill: "var(--blue-alliance)", op: 0.045 },
  redZone: { fill: "var(--red-alliance)", op: 0.045 },
  tape: { stroke: "var(--field-line)" },
  blueTape: { stroke: "var(--blue-alliance)", op: 0.7 },
  redTape: { stroke: "var(--red-alliance)", op: 0.7 },
  fuel: { fill: "#e3b341", op: 0.22 },
  algae: { fill: "#2bb5a0", op: 0.35 },
  structure: { fill: "var(--structure)", stroke: "var(--structure-stroke)" },
  blue: {
    fill: "var(--blue-alliance)",
    stroke: "var(--blue-alliance)",
    op: 0.12,
  },
  red: { fill: "var(--red-alliance)", stroke: "var(--red-alliance)", op: 0.12 },
};

/** Dots as one shape: the field has hundreds of Fuel, and one element each makes every redraw slow. */
const dots = (list: Decoration[]) =>
  list.map(({ center: [x, y], radius: r }) => `M${x - r},${y}a${r},${r} 0 1 0 ${2 * r},0a${r},${r} 0 1 0 ${-2 * r},0z`).join("");

/** Game pieces staged on the field, left out where a replay draws its own. */
const GAME_PIECES = new Set(["fuel", "algae"]);

export const FieldArt = memo(function FieldArt({
  field,
  hideFuel,
}: {
  field: FieldDrawing;
  hideFuel?: boolean;
}) {
  const d = (field.decorations ?? []).filter(
    (x) => !(hideFuel && GAME_PIECES.has(x.style)),
  );
  const draw = (dec: Decoration, i: number) => {
    const st = DECO_STYLE[dec.style] ?? {};
    if (dec.kind === "circle") {
      // Drawn once, with the first of its style.
      const same = d.filter((x) => x.kind === "circle" && x.style === dec.style);
      return same[0] === dec ? <path key={i} d={dots(same)} fill={st.fill} opacity={st.op} /> : null;
    }
    if (dec.kind === "line")
      return (
        <polyline
          key={i}
          points={pts(dec.points)}
          stroke={st.stroke ?? st.fill}
          strokeWidth={dec.width}
          opacity={st.op}
          fill="none"
        />
      );
    return (
      <polygon
        key={i}
        points={pts(dec.points)}
        fill={st.fill ?? "none"}
        fillOpacity={st.op ?? 1}
        stroke={st.stroke}
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
        strokeOpacity={st.stroke ? 0.9 : 0}
      />
    );
  };
  return (
    <g>
      <rect
        x={0}
        y={0}
        width={field.length}
        height={field.width}
        fill="var(--carpet)"
      />
      {d.filter((x) => x.style.endsWith("Zone")).map(draw)}
      {d.filter((x) => !x.style.endsWith("Zone")).map(draw)}
      <rect
        x={0}
        y={0}
        width={field.length}
        height={field.width}
        fill="none"
        stroke="var(--border-strong)"
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
});
