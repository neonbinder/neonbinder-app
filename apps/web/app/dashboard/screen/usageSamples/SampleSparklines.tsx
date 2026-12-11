import { scaleMax, weekdayOf, type DailyData, type DailySeries } from "./daily";
import { DailyTable, Marker, SERIES_STYLE, SampleFrame } from "./parts";

const W = 210;
const H = 44;
const PAD = 6;

function Sparkline({ series, days }: { series: DailySeries; days: string[] }) {
  const style = SERIES_STYLE[series.key];
  const max = scaleMax(series.values);
  const n = series.values.length;
  const x = (i: number) => ((i + 0.5) * W) / n;
  const y = (v: number) => PAD + (H - 2 * PAD) * (1 - v / max);
  const line = series.values.map((v, i) => `${x(i)},${y(v)}`).join(" ");
  const sum = series.values.reduce((a, b) => a + b, 0);
  return (
    <div className="grid min-w-0 gap-2 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-center">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-ink-2 [overflow-wrap:anywhere]">{series.label}</p>
        <p className="text-xl font-extrabold text-ink">{`+${sum.toLocaleString("en-US")}`}</p>
      </div>
      <div className={`min-w-0 max-w-sm ${style.text}`}>
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" aria-hidden="true">
          <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity="0.3" />
          <polygon points={`${x(0)},${y(0)} ${line} ${x(n - 1)},${y(0)}`} fill="currentColor" fillOpacity="0.14" />
          <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
          {series.values.map((v, i) => (
            <Marker key={days[i]} shape={style.shape} x={x(i)} y={y(v)} size={i === n - 1 ? 4 : 3} />
          ))}
        </svg>
        <div className="grid" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
          {series.values.map((v, i) => (
            <div key={days[i]} className="min-w-0 text-center leading-tight">
              <div className="text-[11px] text-ink-2">{weekdayOf(days[i]!)}</div>
              <div className="text-xs font-semibold text-ink">{v}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Sample 4: a sparkline beside each count's week, the day's number printed under its weekday. */
export default function SampleSparklines({ data }: { data: DailyData }) {
  return (
    <SampleFrame n={4}>
      <div aria-hidden="true" className="grid gap-5">
        {data.series.map((s) => (
          <Sparkline key={s.key} series={s} days={data.days} />
        ))}
      </div>
      <DailyTable caption="Sample 4, new per day over the last 7 days" data={data} />
    </SampleFrame>
  );
}
