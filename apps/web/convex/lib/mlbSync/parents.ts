/**
 * NEO-677 — `resolveParents`: an MLB parent club (id, name, years) -> the NB
 * era row of that club. A port of the one-time pass's `link.mjs`
 * `resolveParents` (NEO-676), body unchanged except that the pass's
 * `CURRENT_SEASON` constant is a parameter and the types are written out.
 *
 * NB keeps ONE row per name, dated from the name's earliest season (NEO-611),
 * so the rows of one MLB id overlap (the Angels' 1961-open row spans California
 * and Anaheim). A year therefore cannot pick the row; the parent's NAME in that
 * season does: each range carries `parentName` and resolves to the era row of
 * that parent whose name is it.
 *
 * A range without a `parentName` resolves only when exactly one era of the id
 * covers the year; otherwise it is `unresolved`. Pieces no placed era covers
 * come back as `unresolved` (and are not sent); neighbouring pieces on one row
 * merge.
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import { foldNameText } from "../../../lib/entities/normalize-name";

/** The name fold: the shared `foldNameText` (accents off, lowercase), spaces collapsed. */
export const normName = (s: string): string =>
  foldNameText(String(s)).replace(/\s+/g, " ").trim();

/** A parent as MLB reports it for a span of seasons. */
export type ParentRange = {
  parentMlbId: number;
  parentName?: string;
  fromYear: number;
  toYear?: number;
};

/** An NB era row of an MLB club, as `resolveParents` reads it. */
export type ParentEra = {
  key: string;
  name: string;
  from: number;
  to?: number;
  id?: Id<"teams">;
};

export type ParentEntry = {
  parentTeamId: Id<"teams">;
  fromYear: number;
  toYear?: number;
};

export type UnresolvedParent = {
  parentMlbId: number;
  from: number;
  to?: number;
  reason: string;
  eraKey?: string;
};

type Outcome =
  | { id: Id<"teams">; open: boolean }
  | { id?: undefined; reason: string; eraKey?: string };

export function resolveParents(
  parentClubs: readonly ParentRange[] | undefined,
  erasByMlbId: ReadonlyMap<number, readonly ParentEra[]>,
  currentSeason: number,
): { entries: ParentEntry[]; unresolved: UnresolvedParent[] } {
  const entries: ParentEntry[] = [];
  const unresolved: UnresolvedParent[] = [];
  for (const p of parentClubs ?? []) {
    const all = erasByMlbId.get(p.parentMlbId) ?? [];
    const eras = p.parentName
      ? all.filter((e) => normName(e.name) === normName(p.parentName as string))
      : all;
    const pTo = p.toYear ?? Math.max(currentSeason, p.fromYear);
    // per season: the era row, or why there is none
    const outcome = (y: number): Outcome => {
      const covering = eras.filter((e) => e.from <= y && y <= (e.to ?? Infinity));
      if (covering.length === 0) return { reason: "no-era-covers" };
      if (covering.length > 1) {
        return { reason: "several-eras-cover", eraKey: covering.map((e) => e.key).join(" + ") };
      }
      const e = covering[0];
      return e.id
        ? { id: e.id, open: e.to === undefined }
        : { reason: "era-not-placed", eraKey: e.key };
    };
    const same = (a: Outcome, b: Outcome): boolean =>
      a.id !== undefined
        ? a.id === b.id
        : b.id === undefined && a.reason === b.reason && a.eraKey === b.eraKey;
    const pieces: Array<{ o: Outcome; from: number; to: number }> = [];
    for (let y = p.fromYear; y <= pTo; y++) {
      const o = outcome(y);
      const last = pieces.at(-1);
      if (last && same(last.o, o)) {
        last.to = y;
        last.o = o;
      } else pieces.push({ o, from: y, to: y });
    }
    for (const piece of pieces) {
      if (piece.o.id === undefined) {
        unresolved.push({
          parentMlbId: p.parentMlbId,
          from: piece.from,
          ...(p.toYear === undefined && piece.to === pTo ? {} : { to: piece.to }),
          reason: piece.o.reason,
          ...(piece.o.eraKey ? { eraKey: piece.o.eraKey } : {}),
        });
        continue;
      }
      const entry: ParentEntry = {
        parentTeamId: piece.o.id,
        fromYear: piece.from,
        ...(p.toYear === undefined && piece.to === pTo && piece.o.open ? {} : { toYear: piece.to }),
      };
      const last = entries.at(-1);
      if (
        last &&
        last.parentTeamId === entry.parentTeamId &&
        last.toYear !== undefined &&
        last.toYear + 1 === entry.fromYear
      ) {
        if (entry.toYear === undefined) delete last.toYear;
        else last.toYear = entry.toYear;
      } else entries.push(entry);
    }
  }
  return { entries, unresolved };
}
