import { fraction, scaleMax, weekdayOf, type DailyData } from "./daily";
import { Bar, DailyTable, SERIES_STYLE, SampleFrame } from "./parts";

const BAR_AREA = 72;

/** Sample 1: a small 7-bar chart of its own under each count, each on its own scale, the day's number over the bar. */
export default function SampleBarsEach({ data }: { data: DailyData }) {
  return (
    <SampleFrame n={1}>
      <div aria-hidden="true" className="grid gap-5 sm:grid-cols-3">
        {data.series.map((s) => {
          const style = SERIES_STYLE[s.key];
          const max = scaleMax(s.values);
          return (
            <div key={s.key} className="min-w-0">
              <p className="mb-2 text-sm font-semibold text-ink-2 [overflow-wrap:anywhere]">{s.label}</p>
              <div className={`flex items-end gap-1 border-b border-rule-strong ${style.text}`} style={{ height: BAR_AREA + 20 }}>
                {s.values.map((v, i) => (
                  <div key={data.days[i]} className="flex min-w-0 flex-1 flex-col items-center justify-end">
                    <span className="mb-0.5 text-xs font-semibold text-ink">{v}</span>
                    <Bar fill="solid" px={Math.round(fraction(v, max) * BAR_AREA)} />
                  </div>
                ))}
              </div>
              <div className="mt-1 flex gap-1">
                {data.days.map((d) => (
                  <span key={d} className="min-w-0 flex-1 text-center text-xs text-ink-2">
                    {weekdayOf(d)}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <DailyTable caption="Sample 1, new per day over the last 7 days" data={data} />
    </SampleFrame>
  );
}
