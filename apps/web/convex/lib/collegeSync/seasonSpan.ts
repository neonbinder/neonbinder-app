/**
 * NEO-835 (D4) — the stint rule for a season that runs over two calendar
 * years, pure.
 *
 * NB stores a college basketball season by its ending-year label `L` as the
 * stint `{L-1, L}`, and several seasons as `{first season's start year, last
 * season's ending year}`: seasons 2008, 2009 and 2010 are `{2007, 2010}`. So
 * consecutive seasons SHARE a year (2009 is `{2008, 2009}`, 2010 is
 * `{2009, 2010}`), where production's one-year seasons only touch. Production's
 * `classifyStint` fed `{L, L}` or `{L-1, L-1}` gets this wrong both ways.
 *
 * `span` is how many years a season starts before its label: 0 is production's
 * rule, unchanged; 1 is the two-year rule here. Undated and open stints and
 * roles are read by production's own `stintAlreadyPresent`, not copied.
 *
 * NOTE: like `lib/mlbSync/stints.ts`, importing this file loads `bulkLoad.ts`.
 * `lib/mlbSync/undoLink.ts` imports only a type from here.
 */
import type { Id } from "../../_generated/dataModel";
import type { StintRole } from "../../../lib/players/stint-role";
import { stintAlreadyPresent } from "../../bulkLoad";
import {
  applyBackOrBridge,
  classifyStint,
  type StintClass,
  type StoredStint,
} from "../mlbSync/stints";

/** Years a season starts before its label: 0 = `{L, L}`, 1 = `{L-1, L}`. */
export type SeasonSpan = 0 | 1;

/** One season of one team: `label` is the ending-year label `L`. */
export type SpanSeason = {
  teamId: Id<"teams">;
  label: number;
  role?: StintRole;
  span: SeasonSpan;
};

/**
 * What a season labelled `label` on `teamId` does to `career`. Same answer
 * shape as `classifyStint`, and the same order: present, then bridge, extend,
 * extend back, new.
 *
 * Span 1, for a stint of that team and role against `{L-1, L}`. A dated stint
 * that overlaps the two years without covering both either ends in L-1 or
 * starts in L, so these are every overlap:
 *  - covers both years (an open stint runs on), or undated: `present`;
 *  - ends in L-1 (`{L-1, L-1}` included): `extend` to L;
 *  - starts in L (`{L, L}` and an open one included): `extend-back` to L-1;
 *  - one of each: `bridge`, the earlier taking the later's `toYear`;
 *  - no overlap: `new`. A stint ending L-2 or starting L+1 is a season apart
 *    (a gap year), not adjacent.
 * No class ever shortens a stint.
 */
export function classifySeasonSpan(
  career: ReadonlyArray<StoredStint>,
  season: SpanSeason,
): StintClass {
  const { teamId, label, span } = season;
  const role = season.role !== undefined ? { role: season.role } : {};
  if (span === 0) return classifyStint(career, { teamId, season: label, ...role });

  const start = label - 1;
  const holds = (s: StoredStint, year: number) =>
    stintAlreadyPresent([s], { teamId, fromYear: year, toYear: year, ...role });
  if (career.some((s) => holds(s, start) && holds(s, label))) return { kind: "present" };

  const ours = (s: StoredStint) => s.teamId === teamId && s.role === season.role;
  const index = career.findIndex((s) => ours(s) && s.toYear === start);
  const back = career.findIndex((s) => ours(s) && s.fromYear === label);
  if (index >= 0 && back >= 0 && back !== index) {
    const later = career[back];
    return {
      kind: "bridge",
      index,
      laterIndex: back,
      ...(later.toYear !== undefined ? { toYear: later.toYear } : {}),
    };
  }
  if (index >= 0) return { kind: "extend", index, toYear: label };
  if (back >= 0) return { kind: "extend-back", index: back, fromYear: start };
  return { kind: "new", stint: { teamId, fromYear: start, toYear: label, ...role } };
}

/**
 * `applyBackOrBridge` for a season with a span: the career after an
 * `extend-back` or a `bridge`, never a mutation of `career`, and `null` for any
 * other class or a stale index (the caller then writes nothing). Production's
 * function checks a bridge against a one-year gap, so it refuses the span-1
 * one; a span-1 class must be applied here.
 */
export function applySeasonSpanBackOrBridge(
  career: ReadonlyArray<StoredStint>,
  cls: StintClass,
  season: SpanSeason,
): StoredStint[] | null {
  const { teamId, label, role, span } = season;
  if (span === 0) return applyBackOrBridge(career, cls, { teamId, season: label, role });
  // A stint starting in L goes back to L-1: production's own step for season L-1.
  if (cls.kind === "extend-back") {
    return applyBackOrBridge(career, cls, { teamId, season: label - 1, role });
  }
  if (cls.kind !== "bridge") return null;
  const at = career[cls.index];
  const later = career[cls.laterIndex];
  if (
    !at ||
    !later ||
    at.teamId !== teamId ||
    at.role !== role ||
    at.toYear !== label - 1 ||
    later.teamId !== teamId ||
    later.role !== role ||
    later.fromYear !== label
  )
    return null;
  const merged: StoredStint = { ...at };
  if (later.toYear !== undefined) merged.toYear = later.toYear;
  else delete merged.toYear;
  const next = career.map((s) => ({ ...s }));
  next[cls.index] = merged;
  return next.filter((_, i) => i !== cls.laterIndex);
}
