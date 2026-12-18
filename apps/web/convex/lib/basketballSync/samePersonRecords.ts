/**
 * NEO-835 (D3) - the cleaning behind `samePerson.ts`, pure: a source's
 * school-season rows and yearly bios become one `CollegeRecord` per id.
 */
import { entityNameCompareTokens } from "../../../lib/entities/normalize-name";
import { isBirthDate } from "../birthDate";

export type CollegeGender = "men" | "women";

/** One id at one school in one season. At most one row per id, school and label. */
export type SchoolSeasonRow = {
  gender: CollegeGender;
  athleteId: string;
  name: string;
  label: number;
  school: string;
  /** Source rows (games) behind it; only compared within one id and season. */
  rows: number;
  jersey?: string;
};

/** What the source says about an id's person in one season's file. At most one per id and label. */
export type BioRow = {
  gender: CollegeGender;
  athleteId: string;
  label: number;
  birthDate?: string;
  birthCity?: string;
  birthState?: string;
  heightInches?: number;
};

export type RecordSeason = { label: number; school: string; jersey?: string };

/** The seasons a dated college stint covers, by label: `{2023, 2026}` is 2024, 2025 and 2026. */
export function seasonsOf(stint: { school: string; fromYear?: number; toYear?: number }) {
  const { school, fromYear, toYear } = stint;
  if (fromYear === undefined || toYear === undefined) return [];
  if (fromYear === toYear) return [{ label: toYear, school }];
  return Array.from({ length: toYear - fromYear }, (_, i) => ({ label: fromYear + 1 + i, school }));
}

/** One source id, cleaned: what the rule reads. */
export type CollegeRecord = {
  gender: CollegeGender;
  athleteId: string;
  name: string;
  /** Wrong-school rows dropped, ties kept; by label, then school. Never empty. */
  seasons: ReadonlyArray<RecordSeason>;
  /** Only a date that makes him 16 to 30 in his first season. */
  birthDate?: string;
  /** Folded for comparison, never for display. */
  birthCity?: string;
  birthState?: string;
  heightInches?: number;
};

const MIN_FIRST_SEASON_AGE = 16;
const MAX_FIRST_SEASON_AGE = 30;

/** Text order that does not depend on a locale; numeric ids sort as numbers. */
export const compareIds = (a: string, b: string): number =>
  a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

const scoped = (r: { gender: CollegeGender; athleteId: string }) => `${r.gender}:${r.athleteId}`;

export function groupBy<T>(items: Iterable<T>, keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const held = out.get(key);
    if (held) held.push(item);
    else out.set(key, [item]);
  }
  return out;
}

/**
 * The birth date, or nothing when it cannot be his: many early ones are the
 * day the row was typed in (a 2004 date on a 2005 player).
 */
export function plausibleBirthDate(birthDate: string | undefined, firstLabel: number): string | undefined {
  if (birthDate === undefined || !isBirthDate(birthDate)) return undefined;
  const age = firstLabel - Number(birthDate.slice(0, 4));
  return age >= MIN_FIRST_SEASON_AGE && age <= MAX_FIRST_SEASON_AGE ? birthDate : undefined;
}

/** One id's rows of one season: the school with the most rows, and every school tied for it. */
export function dropWrongSchoolRows<T extends { rows: number }>(season: ReadonlyArray<T>): T[] {
  const most = Math.max(...season.map((r) => r.rows));
  return season.filter((r) => r.rows === most);
}

const foldPlace = (place: string | undefined): string | undefined =>
  place === undefined ? undefined : entityNameCompareTokens(place).join(" ") || undefined;

/** The name on most of an id's rows; on a tie, the one seen first. `rows` is in label order. */
function usualName(rows: ReadonlyArray<SchoolSeasonRow>): string {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
  let best = rows[0].name;
  for (const [name, n] of counts) if (n > (counts.get(best) ?? 0)) best = name;
  return best;
}

/** The newest file that fills a field speaks for the id. `bios` is newest first. */
function newest<K extends "birthDate" | "birthCity" | "birthState" | "heightInches">(
  bios: ReadonlyArray<BioRow>,
  field: K,
): BioRow[K] | undefined {
  return bios.find((b) => b[field])?.[field];
}

/** Every id in `rows` as one cleaned record, in id order. A bio for an id with no row is ignored. */
export function collegeRecords(
  rows: ReadonlyArray<SchoolSeasonRow>,
  bios: ReadonlyArray<BioRow>,
): CollegeRecord[] {
  const biosById = groupBy(bios, scoped);
  const records: CollegeRecord[] = [];
  for (const [id, unsorted] of groupBy(rows, scoped)) {
    const mine = [...unsorted].sort((a, b) => a.label - b.label || compareIds(a.school, b.school));
    const bio = [...(biosById.get(id) ?? [])].sort((a, b) => b.label - a.label);
    const birthDate = plausibleBirthDate(newest(bio, "birthDate"), mine[0].label);
    const birthCity = foldPlace(newest(bio, "birthCity"));
    const birthState = foldPlace(newest(bio, "birthState"));
    const heightInches = newest(bio, "heightInches");
    records.push({
      gender: mine[0].gender,
      athleteId: mine[0].athleteId,
      name: usualName(mine),
      seasons: [...groupBy(mine, (r) => String(r.label)).values()].flatMap((season) =>
        dropWrongSchoolRows(season).map((r) => ({
          label: r.label,
          school: r.school,
          ...(r.jersey ? { jersey: r.jersey } : {}),
        })),
      ),
      ...(birthDate ? { birthDate } : {}),
      ...(birthCity ? { birthCity } : {}),
      ...(birthState ? { birthState } : {}),
      ...(heightInches ? { heightInches } : {}),
    });
  }
  return records.sort((a, b) => (a.gender < b.gender ? -1 : a.gender > b.gender ? 1 : compareIds(a.athleteId, b.athleteId)));
}
