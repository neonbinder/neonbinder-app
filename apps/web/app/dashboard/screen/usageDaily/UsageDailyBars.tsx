import type { UsageView } from "../usage";
import { dailyData, dayOf, fraction, scaleMax, weekdayOf, type DailyData, type SeriesKey } from "./daily";

/** The tallest bar, in px; the day's number sits over it. */
const BAR_AREA = 72;

/** Each series' colour as text, so its bars paint with `currentColor`. The `-text` roles are deepened in light to reach 3:1 on white. */
const SERIES_TEXT: Record<SeriesKey, string> = {
  users: "text-neon-green-text",
  collection: "text-neon-blue-text",
  inventory: "text-neon-yellow-text",
};

/** One bar, `px` tall; a zero is no bar at all (the printed number says 0). */
function Bar({ px }: { px: number }) {
  return <div className={`w-full rounded-t-sm ${px > 0 ? "bg-current" : ""}`} style={{ height: px }} />;
}

/** The pictures' text alternative: every number, one row a day, for a screen reader only. */
function DailyTable({ data }: { data: DailyData }) {
  return (
    <table className="sr-only">
      <caption>New per day over the last 7 days</caption>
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
              <td key={s.key}>{`${(s.values[i] ?? 0).toLocaleString("en-US")}${s.partial ? " or more" : ""}`}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * NEO-787 — the last 7 days of new users, cards in collections and cards in
 * inventory: a small 7-bar chart for each count, each on its own scale, the
 * day's number over its bar and the weekday under it. The sheet spans the
 * dashboard column; the charts sit three across only where the column has the
 * room to give every weekday its full label (a container query on the sheet's
 * own width, so it follows the column, not the screen) and stack one per row
 * otherwise. A day label never wraps.
 *
 * Draws nothing unless the row carries `daily` for all three counts and the
 * `days` they fall on. The pictures are hidden from a screen reader; one table
 * holds every number.
 */
export default function UsageDailyBars({ view, days }: { view: UsageView; days: readonly string[] | undefined }) {
  const data = dailyData(view, days);
  if (!data) return null;
  return (
    <div className="shadow-offset mt-3 min-w-0 rounded-2xl border border-rule bg-raised p-4">
      {/* `relative overflow-hidden` holds the screen-reader table (absolutely placed) inside the sheet, so it adds no sideways scroll on a phone. */}
      <div className="@container relative min-w-0 overflow-hidden">
        <div aria-hidden="true">
          <p className="mb-3 text-xs text-ink-3">New per day, last 7 days</p>
          <div className="grid gap-6 @min-[48rem]:grid-cols-3 @min-[48rem]:gap-5">
            {data.series.map((s) => {
              const max = scaleMax(s.values);
              return (
                <div key={s.key} className="min-w-0">
                  <p className="mb-2 text-sm font-semibold text-ink-2 [overflow-wrap:anywhere]">{s.label}</p>
                  <div
                    className={`flex items-end gap-1 border-b border-rule-strong ${SERIES_TEXT[s.key]}`}
                    style={{ height: BAR_AREA + 20 }}
                  >
                    {s.values.map((v, i) => (
                      <div key={data.days[i]} className="flex min-w-0 flex-1 flex-col items-center justify-end">
                        <span className="mb-0.5 whitespace-nowrap text-xs font-semibold text-ink">{`${v.toLocaleString("en-US")}${s.partial ? "+" : ""}`}</span>
                        <Bar px={Math.round(fraction(v, max) * BAR_AREA)} />
                      </div>
                    ))}
                  </div>
                  <div className="mt-1 flex gap-1">
                    {data.days.map((d) => (
                      <span key={d} className="min-w-0 flex-1 whitespace-nowrap text-center text-xs text-ink-2">
                        {weekdayOf(d)}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <DailyTable data={data} />
      </div>
    </div>
  );
}
