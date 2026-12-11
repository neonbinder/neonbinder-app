import { scaleMax, weekdayOf, dayOf, type DailyData } from "./daily";
import { SERIES_STYLE, SampleFrame } from "./parts";

/**
 * How much of the tint a cell gets: none for zero, then 14 to 100 percent of the count's pick colour over the
 * sheet. The pick ink reads on every mix of the two, and the number is always printed, so the tint is only a cue.
 */
function tint(pickVar: string, value: number, max: number): string {
  const pct = value <= 0 ? 0 : Math.round(14 + (86 * value) / max);
  return `color-mix(in oklab, var(${pickVar}) ${pct}%, var(--raised))`;
}

/** Sample 5: a 7-day heat table, a row per count and a column per day, deeper cells for busier days. A real table, so it needs no second one. */
export default function SampleHeat({ data }: { data: DailyData }) {
  return (
    <SampleFrame n={5}>
      <table className="w-full table-fixed border-separate border-spacing-0.5 text-center">
        <caption className="sr-only">Sample 5, new per day over the last 7 days</caption>
        <thead>
          <tr>
            <td className="w-[4.5rem] sm:w-36" />
            {data.days.map((d) => (
              <th key={d} scope="col" className="min-w-0 pb-1 text-xs font-semibold text-ink-2">
                <span aria-hidden="true">{weekdayOf(d)}</span>
                <span className="sr-only">{`${weekdayOf(d)} ${dayOf(d)}`}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.series.map((s) => {
            const style = SERIES_STYLE[s.key];
            const max = scaleMax(s.values);
            return (
              <tr key={s.key}>
                <th scope="row" className="pr-1 text-left text-xs font-semibold text-ink-2 [overflow-wrap:anywhere]">
                  {s.label}
                </th>
                {s.values.map((v, i) => (
                  <td
                    key={data.days[i]}
                    className={`min-w-0 rounded-md border border-rule py-2 text-sm font-bold ${style.pickInk}`}
                    style={{ backgroundColor: tint(style.pickVar, v, max) }}
                  >
                    {v}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </SampleFrame>
  );
}
