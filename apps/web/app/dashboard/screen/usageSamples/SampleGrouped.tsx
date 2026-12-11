import { fraction, scaleMax, weekdayOf, type DailyData } from "./daily";
import { Bar, DailyTable, Legend, SERIES_STYLE, SampleFrame } from "./parts";

const BAR_AREA = 88;

/** Sample 3: grouped bars, one group a day with a bar per count, all on one scale; solid, striped and hollow tell them apart. */
export default function SampleGrouped({ data }: { data: DailyData }) {
  const max = scaleMax(data.series.flatMap((s) => s.values));
  return (
    <SampleFrame n={3}>
      <div aria-hidden="true">
        <div className="grid grid-cols-7 gap-1 border-b border-rule-strong">
          {data.days.map((d, i) => (
            <div key={d} className="flex min-w-0 items-end justify-center gap-0.5" style={{ height: BAR_AREA + 18 }}>
              {data.series.map((s) => {
                const v = s.values[i] ?? 0;
                return (
                  <div key={s.key} className={`flex min-w-0 flex-1 flex-col items-center justify-end ${SERIES_STYLE[s.key].text}`}>
                    <span className="mb-0.5 text-[11px] font-semibold leading-none text-ink">{v}</span>
                    <Bar fill={SERIES_STYLE[s.key].fill} px={Math.round(fraction(v, max) * BAR_AREA)} />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="mt-1 grid grid-cols-7 gap-1">
          {data.days.map((d) => (
            <span key={d} className="min-w-0 text-center text-xs text-ink-2">
              {weekdayOf(d)}
            </span>
          ))}
        </div>
        <Legend data={data} kind="bar" />
      </div>
      <DailyTable caption="Sample 3, new per day over the last 7 days" data={data} />
    </SampleFrame>
  );
}
