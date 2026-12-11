import type { UsageView } from "../usage";

/**
 * NEO-787 daily usage bars: the pure pieces (weekday labels, scale, the seven days of each count).
 * Pure, so the weekday and scale rules are tested once.
 */

export type SeriesKey = keyof UsageView;

export interface DailySeries {
  key: SeriesKey;
  label: string;
  /** New per day, oldest first, one number per entry of `days`. */
  values: number[];
  /** The count's bound stopped it early, so each day's number is a lower bound ("N+"), as on the tile. */
  partial: boolean;
}

export interface DailyData {
  /** US Central dates "YYYY-MM-DD", oldest first. */
  days: string[];
  series: DailySeries[];
}

const SERIES: ReadonlyArray<{ key: SeriesKey; label: string }> = [
  { key: "users", label: "Users" },
  { key: "collection", label: "Cards in collections" },
  { key: "inventory", label: "Cards in inventory" },
];

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A Central date string as a UTC noon, so no time zone can move it to the day before or after. */
function noon(date: string): Date | null {
  const m = DATE.exec(date);
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
}

/** "2026-12-08" → "Tue". A string that is not a date reads as itself. */
export function weekdayOf(date: string): string {
  const at = noon(date);
  if (!at) return date;
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" }).format(at);
}

/** "2026-12-08" → "Dec 8". */
export function dayOf(date: string): string {
  const at = noon(date);
  if (!at) return date;
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(at);
}

/** The top of a chart's scale: the largest value, never below 1, so an all-zero week divides by one and draws flat. */
export function scaleMax(values: readonly number[]): number {
  return Math.max(1, ...values);
}

/** How far up the scale a value sits, 0..1. Zero stays zero; anything above zero is at least a sliver. */
export function fraction(value: number, max: number): number {
  if (value <= 0) return 0;
  return Math.min(1, Math.max(value / max, 0.04));
}

/** The seven days of all three stats, or null unless the row carries every one of them (an older snapshot has none). */
export function dailyData(view: UsageView, days: readonly string[] | undefined): DailyData | null {
  if (!days || days.length === 0) return null;
  const series: DailySeries[] = [];
  for (const { key, label } of SERIES) {
    const values = view[key].daily;
    if (!values || values.length !== days.length) return null;
    series.push({ key, label, values, partial: view[key].partial });
  }
  return { days: [...days], series };
}
