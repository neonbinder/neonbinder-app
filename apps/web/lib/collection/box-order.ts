/**
 * NEO-815 — the order a box's cards come in, pure, shared by the collector's
 * desk (`binders/model.ts` `compareBoxCards`) and the server's page reader
 * (`convex/boxPages.ts`), so a big box reads in the order a small one is
 * drawn in. Ported from production, not re-derived:
 *
 *   - `compareBoxCards` is `binders/model.ts`'s dealer order (NEO-364 D18):
 *     set (year, then name, then id), then card number, then the variant
 *     (kind, order, full name), then the regular card before its variation.
 *   - The walk (`compareSetWalk`, `compareVariantWalk` and the keys behind
 *     them) is `walkOrder.ts`'s: the order a box sorted by set is flowed in
 *     (`binders/setFlow.ts` `setFlow`).
 *
 * Both orders were written against the hydrated view model (`Card`); here they
 * read the structural fields they need, so the server can sort rows it has
 * not hydrated. `walkOrder.test.tsx` and `box-order.test.ts` pin the two
 * copies against each other.
 *
 * Big boxes keep one order the client's sort cannot: inside one variant the
 * server pages in the checklist's own order (`cardChecklist.sortOrder`, then
 * creation time), the order the checklist stamped from card numbers with
 * `lib/cards/card-number` `compareCardNumbers`. An edited card number keeps
 * its old place until the next add (Jason: keep today's behaviour), and a tie
 * inside a variant breaks on `sortOrder`, then creation time, never on player
 * names (accepted big-box deviations, NEO-815 plan D14).
 */

import { compareCardNumbers as compareChecklistCardNumbers } from "../cards/card-number";
import { variantShownParts } from "./variant-words";
import type { VariantRole } from "../variants/colours";

// ---------------------------------------------------------------------------
// Box order (`compareBoxCards`)
// ---------------------------------------------------------------------------

export type BoxVariantKind = "base" | "insert" | "parallel" | "other";

/** What the box order reads of a card. A hydrated `Card` has all of it. */
export interface BoxOrderCard {
  cardNumber: string;
  /** Present for an image or photo variation, null for the regular card. */
  cardVariation: string | null;
  set: { id: string; year: number; name: string };
  variant: {
    id: string;
    kind: BoxVariantKind;
    /** Position among the set's variants; 0 for a card read on its own. */
    order: number;
    name: string | null;
    insertName: string | null;
  };
}

export const BOX_KIND_ORDER: Record<BoxVariantKind, number> = { base: 0, insert: 1, parallel: 2, other: 3 };

/**
 * A variant's full name, for ordering and grouping (never a Display Name):
 * "Base", "Gold Refractor", "Pennant Flyers Gold". Same as `variantSortLabel`
 * in `app/collection/final/data/labels.ts`.
 */
export function variantSortLabel(variant: Pick<BoxOrderCard["variant"], "kind" | "name" | "insertName">): string {
  if (variant.kind === "base" || !variant.name) return "Base";
  return variant.insertName ? `${variant.insertName} ${variant.name}` : variant.name;
}

/** Sets in box order: year, then name, then id. */
export function compareBoxSets(
  a: { id: string; year: number; name: string },
  b: { id: string; year: number; name: string },
): number {
  return a.year - b.year || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

/**
 * A dealer's box order (NEO-364 D18): by set (year, then name), then card
 * number (natural: 2 before 10, 10a after 10) as `compareNumbers` reads it,
 * then the variant, so a base card and its parallels stand together the way a
 * box is flipped through. The card's own variation goes last.
 */
export function createBoxCardComparator(
  compareNumbers: (a: string, b: string) => number,
): (a: BoxOrderCard, b: BoxOrderCard) => number {
  return (a, b) => {
    if (a.set.id !== b.set.id) return compareBoxSets(a.set, b.set);
    return (
      compareNumbers(a.cardNumber, b.cardNumber) ||
      (a.variant.id === b.variant.id
        ? 0
        : BOX_KIND_ORDER[a.variant.kind] - BOX_KIND_ORDER[b.variant.kind] ||
          a.variant.order - b.variant.order ||
          variantSortLabel(a.variant).localeCompare(variantSortLabel(b.variant))) ||
      Number(a.cardVariation !== null) - Number(b.cardVariation !== null)
    );
  };
}

/** Box order with the checklist's own number comparator (the one `sortOrder` was stamped with). */
export const compareBoxCards = createBoxCardComparator(compareChecklistCardNumbers);

// ---------------------------------------------------------------------------
// The server's merge key
// ---------------------------------------------------------------------------

/**
 * Where one catalog card stands among a set's cards in one box row, as the
 * server merges variants' streams: number first, then the variant's rank (kind,
 * order, full name), then the variant's id (a total order when two variants
 * rank alike), then the checklist's own order inside the variant. The
 * variation flag is not in it: inside a variant `sortOrder` decides (the
 * accepted deviation above), and across variants a rank already differs.
 */
export interface BoxStreamKey {
  cardNumber: string;
  kindRank: number;
  order: number;
  label: string;
  variantId: string;
  sortOrder: number;
  created: number;
}

export function compareBoxStreamKeys(a: BoxStreamKey, b: BoxStreamKey): number {
  return (
    compareChecklistCardNumbers(a.cardNumber, b.cardNumber) ||
    (a.variantId === b.variantId
      ? 0
      : a.kindRank - b.kindRank ||
        a.order - b.order ||
        a.label.localeCompare(b.label) ||
        (a.variantId < b.variantId ? -1 : 1)) ||
    a.sortOrder - b.sortOrder ||
    a.created - b.created
  );
}

// ---------------------------------------------------------------------------
// The walk (`walkOrder.ts`, `setFlow.ts`)
// ---------------------------------------------------------------------------

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Natural, case-blind order: "BC-2" < "BC-12", "12" < "12a" < "US150". */
export function naturalCompare(a: string, b: string): number {
  return COLLATOR.compare(a, b);
}

/** Exact, code-unit order: a key is an id, never folded, so two keys tie only when equal. */
export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Newest year first; a row with no year last. */
export function compareYears(a: number | null, b: number | null): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return b - a;
}

/** The sport key of the title rows no NB player or team placed. */
export const TITLE_OTHER_SPORT = "title:other";

/** What the set step reads of a card. */
export interface SetWalk {
  sportKey: string;
  sportName: string;
  year: number | null;
  setName: string;
  /** 0 for an NB set, 1 for a listing's own. */
  setRank: 0 | 1;
  setKey: string;
  fromTitle?: true;
}

/** Sport, year newest first, set: the walk's set order. */
export function compareSetWalk(a: SetWalk, b: SetWalk): number {
  return (
    Number(a.sportKey === TITLE_OTHER_SPORT) - Number(b.sportKey === TITLE_OTHER_SPORT) ||
    naturalCompare(a.sportName, b.sportName) ||
    Number(Boolean(a.fromTitle)) - Number(Boolean(b.fromTitle)) ||
    compareYears(a.year, b.year) ||
    naturalCompare(a.setName, b.setName) ||
    a.setRank - b.setRank ||
    compareKeys(a.setKey, b.setKey)
  );
}

/** What the variant step reads of a card. */
export interface VariantWalk {
  role: VariantRole | null;
  variantWord: string | null;
  /** What an insert and its parallels share: the insert's name, or a parallel's own name. "" for Base. */
  variantGroup: string;
  /** 0 for an insert (and everything else), 1 for a parallel of an insert. */
  variantSub: 0 | 1;
  variantName: string | null;
}

const NO_ROLE_RANK = 0.5;

function walkRank(role: VariantRole | null): number {
  if (role === null) return NO_ROLE_RANK;
  if (role === "base") return 0;
  if (role === "parallel") return 1;
  return 2;
}

/** Base, then parallels by name, then each insert by name directly followed by its parallels by name. */
export function compareVariantWalk(a: VariantWalk, b: VariantWalk): number {
  return (
    walkRank(a.role) - walkRank(b.role) ||
    naturalCompare(a.variantWord ?? "", b.variantWord ?? "") ||
    naturalCompare(a.variantGroup, b.variantGroup) ||
    a.variantSub - b.variantSub ||
    naturalCompare(a.variantName ?? "", b.variantName ?? "")
  );
}

/** The words a variant is read from (a hydrated `VariantRef` has all of them). */
export interface VariantWords {
  kind: BoxVariantKind;
  name: string | null;
  insertName: string | null;
  displayName?: string | null;
  insertDisplayName?: string | null;
}

/** A card's divider, from NB's own variant kind: a parallel under an insert is an insert parallel; a variant of no kind reads like an insert. */
export function variantRoleOf(variant: Pick<VariantWords, "kind" | "insertName">): VariantRole {
  const { kind, insertName } = variant;
  if (kind === "base") return "base";
  if (kind === "parallel") return insertName ? "insertParallel" : "parallel";
  return "insert";
}

/** "Pennant Flyers Gold": the divider text, a Display Name standing in for a full name (NEO-816); null for Base. */
export function variantNameOf(variant: VariantWords): string | null {
  const { kind, name, insertName, displayName, insertDisplayName } = variant;
  if (kind === "base" || !name) return null;
  const { insert, parallel } = variantShownParts({ name, displayName, insertName, insertDisplayName });
  return insert ? `${insert} ${parallel}` : parallel;
}

/** The full-name twin of `variantNameOf`, for ordering only. */
export function variantSortNameOf(variant: Pick<VariantWords, "kind" | "name" | "insertName">): string | null {
  const { kind, name, insertName } = variant;
  if (kind === "base" || !name) return null;
  return insertName ? `${insertName} ${name}` : name;
}

/** An NB variant, as the variant step reads it. */
export function variantWalkOf(variant: VariantWords): VariantWalk {
  const { name, insertName } = variant;
  const role = variantRoleOf(variant);
  return {
    role,
    variantWord: null,
    variantGroup: role === "base" ? "" : role === "insertParallel" ? (insertName ?? "") : (name ?? ""),
    variantSub: role === "insertParallel" ? 1 : 0,
    variantName: variantSortNameOf(variant),
  };
}

/** An NB set, as the set step reads it. */
export function setWalkOf(set: { id: string; year: number; name: string; sport: { id: string; name: string } }): SetWalk {
  return { sportKey: set.sport.id, sportName: set.sport.name, year: set.year, setName: set.name, setRank: 0, setKey: set.id };
}

/** What a box sorted by set orders one line by (`setFlow`'s key). */
export interface FlowKey {
  walk: SetWalk & VariantWalk;
  variantId: string;
  cardNumber: string;
  /** The card's players, joined: "A / B". */
  players: string;
  copyId: string;
}

/** `setFlow`'s order: set, variant, number, players, then copy id. */
export function compareFlowKeys(a: FlowKey, b: FlowKey): number {
  return (
    compareSetWalk(a.walk, b.walk) ||
    compareVariantWalk(a.walk, b.walk) ||
    compareKeys(a.variantId, b.variantId) ||
    naturalCompare(a.cardNumber, b.cardNumber) ||
    naturalCompare(a.players, b.players) ||
    compareKeys(a.copyId, b.copyId)
  );
}

/** Two sections of a box sorted by set, by the walk: set, then variant, then variant id. */
export function compareSectionWalks(
  a: { walk: SetWalk & VariantWalk; variantId: string },
  b: { walk: SetWalk & VariantWalk; variantId: string },
): number {
  return compareSetWalk(a.walk, b.walk) || compareVariantWalk(a.walk, b.walk) || compareKeys(a.variantId, b.variantId);
}
