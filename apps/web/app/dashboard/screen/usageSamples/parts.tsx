import { useId, type CSSProperties, type ReactNode } from "react";
import { dayOf, weekdayOf, type DailyData, type SeriesKey } from "./daily";

/**
 * NEO-787 chart samples: what the five share. A series is told apart three
 * ways at once, so colour is never the only cue: its colour role, its fill
 * (solid, striped, hollow) and its marker (circle, square, diamond); the
 * numbers are always printed or in a hidden table beside the picture.
 */

export type Fill = "solid" | "stripe" | "hollow";
export type Shape = "circle" | "square" | "diamond";

interface SeriesStyle {
  /** The series colour as text, so SVG and bars paint with `currentColor`. The `-text` roles are deepened in light to reach 3:1 on white. */
  text: string;
  /** A heat-cell tint and the ink that reads on every mix of it with the sheet. */
  pickVar: string;
  pickInk: string;
  fill: Fill;
  shape: Shape;
}

export const SERIES_STYLE: Record<SeriesKey, SeriesStyle> = {
  users: { text: "text-neon-green-text", pickVar: "--pick-green", pickInk: "text-pick-green-ink", fill: "solid", shape: "circle" },
  collection: { text: "text-neon-blue-text", pickVar: "--pick-blue", pickInk: "text-pick-blue-ink", fill: "stripe", shape: "square" },
  inventory: { text: "text-neon-yellow-text", pickVar: "--pick-amber", pickInk: "text-pick-amber-ink", fill: "hollow", shape: "diamond" },
};

/** The look of a bar of this fill, painted in the surrounding `currentColor`. */
export function fillStyle(fill: Fill): { className: string; style?: CSSProperties } {
  if (fill === "solid") return { className: "bg-current" };
  if (fill === "stripe") {
    return {
      className: "border border-current",
      style: { backgroundImage: "repeating-linear-gradient(45deg, currentColor 0 2px, transparent 2px 5px)" },
    };
  }
  return { className: "border-2 border-current", style: { backgroundColor: "color-mix(in oklab, currentColor 18%, transparent)" } };
}

/** One bar, `px` tall; a zero is no bar at all (the printed number says 0). */
export function Bar({ fill, px, className = "" }: { fill: Fill; px: number; className?: string }) {
  const look = fillStyle(fill);
  return (
    <div
      className={`w-full rounded-t-sm ${px > 0 ? look.className : ""} ${className}`}
      style={{ height: px, ...(px > 0 ? look.style : {}) }}
    />
  );
}

/** A marker mark in an SVG, centred on (x, y). The sheet-coloured edge keeps overlapping markers apart. */
export function Marker({ shape, x, y, size = 4 }: { shape: Shape; x: number; y: number; size?: number }) {
  const common = { fill: "currentColor", stroke: "var(--raised)", strokeWidth: 1.5 };
  if (shape === "circle") return <circle cx={x} cy={y} r={size} {...common} />;
  if (shape === "square") return <rect x={x - size} y={y - size} width={size * 2} height={size * 2} {...common} />;
  return <rect x={x - size} y={y - size} width={size * 2} height={size * 2} transform={`rotate(45 ${x} ${y})`} {...common} />;
}

/** Names the series for a picture that draws all three: the swatch is the chart's own mark. */
export function Legend({ data, kind }: { data: DailyData; kind: "line" | "bar" }) {
  return (
    <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2" aria-hidden="true">
      {data.series.map((s) => {
        const style = SERIES_STYLE[s.key];
        return (
          <li key={s.key} className="flex items-center gap-1.5">
            {kind === "line" ? (
              <svg width="22" height="12" viewBox="0 0 22 12" className={style.text}>
                <line x1="0" y1="6" x2="22" y2="6" stroke="currentColor" strokeWidth="2" />
                <Marker shape={style.shape} x={11} y={6} size={3.5} />
              </svg>
            ) : (
              <span className={`inline-block h-3 w-5 rounded-sm ${style.text}`}>
                <span className={`block h-full w-full rounded-sm ${fillStyle(style.fill).className}`} style={fillStyle(style.fill).style} />
              </span>
            )}
            <span>{s.label}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** The picture's text alternative: every number, one row a day, for a screen reader only. */
export function DailyTable({ caption, data }: { caption: string; data: DailyData }) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Day</th>
          {data.series.map((s) => (
            <th key={s.key} scope="col">
              {s.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {data.days.map((day, i) => (
          <tr key={day}>
            <th scope="row">{`${weekdayOf(day)} ${dayOf(day)}`}</th>
            {data.series.map((s) => (
              <td key={s.key}>{s.values[i]}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A sample's heading and its sheet. */
export function SampleFrame({ n, children }: { n: number; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="min-w-0">
      <h3 id={id} className="mb-2 text-sm font-semibold text-ink-2">{`Sample ${n}`}</h3>
      <div className="shadow-offset min-w-0 rounded-2xl border border-rule bg-raised p-4">{children}</div>
    </section>
  );
}
