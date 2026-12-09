import { formatScanPlace, formatScanTime, glossScanMessage } from "@/lib/shipping/tracking-status";
import type { TimelineScan } from "@/components/modules/ScanTimeline";

/**
 * NEO-764 — the buyer's scan history: newest first, a day header over each
 * day's scans, the time in a column at the left, USPS's words (glossed where
 * they alarm) and the town in quiet type under them, on a rail of dots. The
 * newest scan is the lit one.
 *
 * Label History (the seller's side) keeps `ScanTimeline`; this is the buyer's
 * picture of the same scans and words. `scans` arrive oldest first
 * (`sortScansOldestFirst`) and are turned round here.
 *
 * One list per day, each named "USPS scans, <day>", under that day's heading.
 * Every scan is a list item that still carries the full formatted time ("Dec 4,
 * 2026, 7:00 AM") for a reader that cannot see the header; the sighted column
 * shows only the clock time, since the header above it says the day.
 */

interface DayGroup {
  key: string;
  /** "Fri, Dec 4" for the header. */
  heading: string;
  /** "Dec 4, 2026" for the list's name. */
  full: string;
  scans: { scan: TimelineScan; newest: boolean }[];
}

function groupByDay(scans: readonly TimelineScan[]): DayGroup[] {
  const newestFirst = [...scans].reverse();
  const groups: DayGroup[] = [];
  newestFirst.forEach((scan, index) => {
    const date = new Date(scan.at);
    const key = date.toLocaleDateString(undefined, { dateStyle: "medium" });
    let group = groups[groups.length - 1];
    if (!group || group.key !== key) {
      group = {
        key,
        heading: date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }),
        full: key,
        scans: [],
      };
      groups.push(group);
    }
    group.scans.push({ scan, newest: index === 0 });
  });
  return groups;
}

export default function ScanHistory({ scans }: { scans: readonly TimelineScan[] }) {
  const groups = groupByDay(scans);
  return (
    <div className="flex flex-col gap-5">
      {groups.map((group) => (
        <div key={group.key} className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold text-ink">{group.heading}</h3>
          <ol role="list" aria-label={`USPS scans, ${group.full}`} className="flex flex-col">
            {group.scans.map(({ scan, newest }, index) => {
              const place = formatScanPlace(scan);
              const lastInDay = index === group.scans.length - 1;
              return (
                <li
                  key={`${scan.at}-${index}`}
                  className="grid grid-cols-[4.25rem_1rem_minmax(0,1fr)] gap-x-3"
                >
                  <time
                    dateTime={new Date(scan.at).toISOString()}
                    className={`pt-0.5 text-right text-xs tabular-nums ${newest ? "font-semibold text-ink" : "text-ink-2"}`}
                  >
                    <span aria-hidden="true">{new Date(scan.at).toLocaleTimeString(undefined, { timeStyle: "short" })}</span>
                    <span className="sr-only">{formatScanTime(scan.at)}</span>
                  </time>
                  <span aria-hidden="true" className="relative flex justify-center">
                    {!lastInDay && <span className="absolute -bottom-1.5 top-3 w-0.5 rounded-full bg-rule-strong" />}
                    <span
                      className={`relative z-10 mt-1 rounded-full ${
                        newest
                          ? "h-3.5 w-3.5 bg-neon-green-text shadow-[0_0_10px_rgb(0_213_88/calc(0.65*var(--glow)))] ring-4 ring-neon-green/25"
                          : "mt-1.5 h-2.5 w-2.5 border-2 border-neon-green-text bg-surface"
                      }`}
                    />
                  </span>
                  <div className={lastInDay ? "pb-0" : "pb-5"}>
                    <span className="sr-only">, </span>
                    <p className={newest ? "text-base font-semibold text-ink" : "text-sm text-ink-2"}>
                      {glossScanMessage(scan.message)}
                    </p>
                    {place && (
                      <p className="mt-0.5 text-xs text-ink-3">
                        <span className="sr-only">, </span>
                        {place}
                      </p>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </div>
  );
}
