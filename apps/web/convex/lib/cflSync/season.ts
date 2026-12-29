/**
 * NEO-1033 - the cfl.ca nightly's season and window, pure.
 *
 * The feed states no season, so the night reads the clock: it writes only from
 * June 1 to October 31 (UTC, the cron's clock) and the season it writes is that
 * calendar year. Outside the window the feed is mixed with next year's
 * signings, so a real run does nothing. A dry run writes no NB row and plans at
 * any time, under the same calendar year.
 *
 * Pure and env-free.
 */

/** The first and last calendar months (1-12) a night writes in: June and October. */
export const CFL_FIRST_MONTH = 6;
export const CFL_LAST_MONTH = 10;

/** What a real run answers outside the window. */
export const CFL_OFF_SEASON = "Off season";

/** Whether a real run may write at `now` (milliseconds since the epoch). */
export function inCflSeason(now: number): boolean {
  const month = new Date(now).getUTCMonth() + 1;
  return month >= CFL_FIRST_MONTH && month <= CFL_LAST_MONTH;
}

/** The season a run at `now` reads: the calendar year, as NB stores a stint year. */
export function cflSeasonOf(now: number): number {
  return new Date(now).getUTCFullYear();
}
