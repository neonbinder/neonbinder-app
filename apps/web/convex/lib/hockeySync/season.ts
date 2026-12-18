/**
 * NEO-907 (H2) - hockey season arithmetic, pure.
 *
 * A season is its START year, the way NB stores every stint (Crosby 2005, the
 * Coyotes 2014-2023): the 2026-27 season is 2026. The NHL writes the same season
 * three ways, and this is the one place they meet:
 *  - the NHL's own season id, `20262027`: its first four digits;
 *  - the release file's label, `2027`: the year the season ENDS, so the season
 *    is the label minus one;
 *  - NB's stint year, `2026`.
 *
 * The 2004-05 season was never played (the lockout). The NHL has no id for it,
 * and its coach records do not count it in `seasons`. NB's player stints run
 * straight through it (one club in 2003 and 2005 is one stint), so a stint
 * helper that steps "to the next season" steps over 2004.
 *
 * Pure and env-free.
 */

/** The first season the NHL played (1917-18). */
export const NHL_FIRST_SEASON = 1917;

/** The season that was not played (2004-05, the lockout). */
export const NHL_LOCKOUT_SEASON = 2004;

/** The NHL's own id of a season: `2026` is `20262027`. */
export function nhlSeasonId(season: number): number {
  return season * 10000 + (season + 1);
}

/**
 * The season (start year) a NHL season id names: `20262027` is `2026`. `null`
 * for anything that is not eight digits whose second year follows the first.
 */
export function seasonOfNhlSeasonId(id: number | string): number | null {
  const text = typeof id === "number" ? String(id) : id;
  if (!/^\d{8}$/.test(text)) return null;
  const first = Number(text.slice(0, 4));
  const second = Number(text.slice(4));
  return second === first + 1 ? first : null;
}

/** The season (start year) a release file's label names: label `2027` is season `2026`. */
export function seasonOfFileLabel(label: number): number {
  return label - 1;
}

/** The release file's label of a season: season `2026` is label `2027`. */
export function fileLabelOfSeason(season: number): number {
  return season + 1;
}

/** True for a season the NHL played: a whole year from 1917 on, never the lockout year. */
export function isNhlSeason(season: number): boolean {
  return Number.isInteger(season) && season >= NHL_FIRST_SEASON && season !== NHL_LOCKOUT_SEASON;
}

/** The season after `season`, stepping over the lockout: 2003 then 2005. */
export function nextSeason(season: number): number {
  const next = season + 1;
  return next === NHL_LOCKOUT_SEASON ? next + 1 : next;
}

/** The season before `season`, stepping over the lockout: 2005 then 2003. */
export function previousSeason(season: number): number {
  const before = season - 1;
  return before === NHL_LOCKOUT_SEASON ? before - 1 : before;
}

/** True when `later` is the season right after `earlier`, the lockout year not being one. */
export function followsSeason(earlier: number, later: number): boolean {
  return nextSeason(earlier) === later;
}

/**
 * Every season played from `first` to `last`, inclusive, oldest first. A span
 * that is not in order, or has a part that is not a whole year, is empty.
 */
export function seasonsInSpan(first: number, last: number): number[] {
  if (!Number.isInteger(first) || !Number.isInteger(last) || first > last) return [];
  const out: number[] = [];
  for (let s = first; s <= last; s += 1) if (isNhlSeason(s)) out.push(s);
  return out;
}

/**
 * Seasons as the stints that hold them: each run of consecutive seasons
 * (the lockout year not being a break) is one `{ fromYear, toYear }`. The input
 * need not be sorted or unique.
 */
export function seasonRuns(seasons: ReadonlyArray<number>): Array<{ fromYear: number; toYear: number }> {
  const sorted = [...new Set(seasons)].sort((a, b) => a - b);
  const runs: Array<{ fromYear: number; toYear: number }> = [];
  for (const s of sorted) {
    const last = runs[runs.length - 1];
    if (last && followsSeason(last.toYear, s)) last.toYear = s;
    else runs.push({ fromYear: s, toYear: s });
  }
  return runs;
}
