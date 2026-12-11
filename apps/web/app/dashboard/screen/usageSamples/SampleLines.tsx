import { scaleMax, weekdayOf, dayOf, type DailyData } from "./daily";
import { DailyTable, Legend, Marker, SERIES_STYLE, SampleFrame } from "./parts";

const W = 340;
const H = 176;
const LEFT = 26;
const RIGHT = 12;
const TOP = 12;
const BOTTOM = 26;

/** Sample 2: one line chart, three series on one scale, a gridline at the top, middle and zero, a legend below. */
export default function SampleLines({ data }: { data: DailyData }) {
  const max = scaleMax(data.series.flatMap((s) => s.values));
  const plotW = W - LEFT - RIGHT;
  const plotH = H - TOP - BOTTOM;
  const x = (i: number) => LEFT + (data.days.length === 1 ? plotW / 2 : (i * plotW) / (data.days.length - 1));
  const y = (v: number) => TOP + plotH * (1 - v / max);
  const ticks = max >= 4 ? [0, Math.round(max / 2), max] : [0, max];
  return (
    <SampleFrame n={2}>
      <div aria-hidden="true">
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full max-w-md" fontSize="11">
          {ticks.map((t) => (
            <g key={t} className="text-ink-3">
              <line x1={LEFT} x2={W - RIGHT} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={t === 0 ? 0.9 : 0.35} strokeDasharray={t === 0 ? undefined : "3 3"} />
              <text x={LEFT - 6} y={y(t) + 4} textAnchor="end" fill="currentColor">
                {t}
              </text>
            </g>
          ))}
          {data.days.map((d, i) => (
            <text key={d} x={x(i)} y={H - 8} textAnchor="middle" fill="currentColor" className="text-ink-2">
              {weekdayOf(d)}
            </text>
          ))}
          {data.series.map((s) => {
            const style = SERIES_STYLE[s.key];
            return (
              <g key={s.key} className={style.text}>
                <polyline
                  points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinejoin="round"
                />
                {s.values.map((v, i) => (
                  <g key={data.days[i]}>
                    <title>{`${weekdayOf(data.days[i]!)} ${dayOf(data.days[i]!)}: ${v} ${s.label.toLowerCase()}`}</title>
                    <Marker shape={style.shape} x={x(i)} y={y(v)} size={3.5} />
                  </g>
                ))}
              </g>
            );
          })}
        </svg>
        <Legend data={data} kind="line" />
      </div>
      <DailyTable caption="Sample 2, new per day over the last 7 days" data={data} />
    </SampleFrame>
  );
}
