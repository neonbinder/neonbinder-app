/**
 * NEO-677 P5 — which dates the nightly transactions call asks for.
 *
 * The transactions endpoint has no paging and no cursor, so the window is the
 * only bound: from the transactions read's own last SUCCESSFUL run's start minus
 * one day (overlap, so a transaction filed late is seen twice rather than
 * never), through today, and never before the current season's start (S3: a
 * pass that keeps failing cannot grow the window past one season). The first
 * run (no cursor) starts at the season start, and a span longer than a month is
 * cut into consecutive windows of at most `WINDOW_DAYS` so no single response is
 * a whole year (a year was 28 MB).
 *
 * Dates are UTC `YYYY-MM-DD`. Pure and env-free.
 */
import type { MlbSeason } from "./apiTypes";

export const TRANSACTION_OVERLAP_MS = 24 * 60 * 60 * 1000;
/** Longest window, in days (inclusive of both ends). */
export const WINDOW_DAYS = 31;

export type DateWindow = { startDate: string; endDate: string };

const DAY_MS = 24 * 60 * 60 * 1000;
const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const dateMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);

/**
 * A season's first day for the first-run window: `regularSeasonStartDate`, else
 * `seasonStartDate`.
 */
export function seasonStartDate(season: MlbSeason): string | undefined {
  return season.regularSeasonStartDate ?? season.seasonStartDate;
}

/** The earliest of several sports' season starts (the first run reads from there). */
export function earliestSeasonStart(seasons: ReadonlyArray<MlbSeason>): string | undefined {
  const starts = seasons.map(seasonStartDate).filter((d): d is string => d !== undefined);
  return starts.length === 0 ? undefined : starts.sort()[0];
}

/**
 * The consecutive windows to read. `lastSuccessStartedAt` (ms) is the start of
 * the last successful run; absent, `firstRunStartDate` is where the first run
 * begins. Returns `[]` when there is neither (the caller reports it; it never
 * guesses a start).
 */
export function transactionWindows(args: {
  lastSuccessStartedAt?: number;
  firstRunStartDate?: string;
  /** The current season's start: the earliest a window may begin. */
  seasonStartDate?: string;
  now: number;
}): DateWindow[] {
  const end = args.now;
  let start: number;
  if (args.lastSuccessStartedAt !== undefined) {
    start = dateMs(isoDate(args.lastSuccessStartedAt - TRANSACTION_OVERLAP_MS));
    const floor = args.seasonStartDate !== undefined ? dateMs(args.seasonStartDate) : NaN;
    if (!Number.isNaN(floor) && start < floor) start = floor;
  } else if (args.firstRunStartDate !== undefined && !Number.isNaN(dateMs(args.firstRunStartDate))) {
    start = dateMs(args.firstRunStartDate);
  } else {
    return [];
  }
  const endDay = dateMs(isoDate(end));
  if (start > endDay) start = endDay;
  const windows: DateWindow[] = [];
  for (let from = start; from <= endDay; from += WINDOW_DAYS * DAY_MS) {
    const to = Math.min(from + (WINDOW_DAYS - 1) * DAY_MS, endDay);
    windows.push({ startDate: isoDate(from), endDate: isoDate(to) });
  }
  return windows;
}
