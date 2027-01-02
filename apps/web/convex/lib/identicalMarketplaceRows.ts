/**
 * NEO-1107 — a marketplace list that prints one card twice: rows equal in
 * everything but the ref become one row before linking (two identical rows are
 * two candidates, so the guard would link neither).
 *
 * Only for a real number: two cards with no number that read the same are two
 * cards. Nothing here chooses between two cards, only between two refs for one.
 * Pure: no database, no network.
 */

import {
  rowClaimants,
  type FetchedParallelCard,
  type LinkableNbCard,
} from "./parallelCardLink";
import { isNoNumber } from "../../lib/cards/card-number";
import type { NameTagSet } from "../../lib/cards/staff-code-tokens";

/** A marketplace row as compared here. A row with no ref is never collapsed. */
export type IdenticalRow = Omit<FetchedParallelCard, "ref"> & {
  ref?: string;
  sportlotsRef?: string;
  cardError?: string;
  autographType?: string;
};

export type CollapseOptions = {
  /** Refs cards already hold on this side: a held ref is the one kept. */
  heldRefs?: ReadonlySet<string>;
  /**
   * The source set's NB cards. Rows that two or more of them claim are left as
   * they are.
   */
  parent?: {
    cards: readonly LinkableNbCard[];
    nameTags: NameTagSet;
    prefixes?: { nb?: string; fetched?: string };
    /** `LinkOptions.variationNamesFrom`, for this side. */
    variationNamesFrom?: ReadonlySet<string>;
  };
};

/**
 * Everything a row says except its ref, or null for a row that never collapses
 * (no real number).
 */
export function identicalRowKey(row: IdenticalRow): string | null {
  if (isNoNumber(row.cardNumber)) return null;
  const set = (values: readonly string[] | undefined) => [...(values ?? [])].sort();
  return JSON.stringify([
    row.setId ?? "",
    row.cardNumber.trim(),
    row.cardName,
    row.players ?? [],
    row.isVariation === true,
    row.cardVariation?.trim() ?? "",
    row.teams ?? [],
    row.printRun ?? null,
    row.unnumberedPrintRun ?? null,
    set(row.attributes),
    set(row.nameTags),
    row.sportlotsRef ?? "",
    row.cardError ?? "",
    row.autographType ?? "",
  ]);
}

/**
 * `rows` in their own order with each group of identical rows reduced to the
 * refs cards already hold, else to the lowest ref by string order.
 * `collapsed` is how many rows were dropped.
 */
export function collapseIdenticalRows<T>(
  rows: readonly T[],
  read: (row: T) => IdenticalRow,
  options: CollapseOptions = {},
): { rows: T[]; collapsed: number } {
  const groups = new Map<string, Array<{ index: number; ref: string; row: IdenticalRow }>>();
  rows.forEach((raw, index) => {
    const row = read(raw);
    const key = identicalRowKey(row);
    if (key === null || !row.ref) return;
    const group = groups.get(key);
    const entry = { index, ref: row.ref, row };
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  });

  const dropped = new Set<number>();
  const { parent, heldRefs } = options;
  // The parent is indexed once, and only when a group needs it.
  let claimantsOf: ReturnType<typeof rowClaimants> | undefined;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    if (parent) {
      claimantsOf ??= rowClaimants(parent.cards, parent.prefixes, {
        nameTags: parent.nameTags,
        variationNamesFrom: parent.variationNamesFrom,
      });
      if (claimantsOf({ ...group[0].row, ref: group[0].ref }) >= 2) continue;
    }
    const byRef = [...group].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
    const held = byRef.filter((e) => heldRefs?.has(e.ref));
    const wanted = held.length > 0 ? held : [byRef[0]];
    // One row per kept ref.
    const kept = new Map<string, number>();
    for (const e of wanted) if (!kept.has(e.ref)) kept.set(e.ref, e.index);
    const keptIndexes = new Set(kept.values());
    for (const e of group) if (!keptIndexes.has(e.index)) dropped.add(e.index);
  }

  return { rows: rows.filter((_, i) => !dropped.has(i)), collapsed: dropped.size };
}
