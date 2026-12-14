/**
 * NEO-765 — the order a seller walks a set in, pure, shared by the Pick List
 * (`pick/model.ts` `compareDefault`) and a box sorted by set (`binders/setFlow.ts`).
 *
 * Set order (Jason): sport, year newest first, set name. Inside a set
 * (Jason, 2026-12-08): "first all the base cards in rows, followed by
 * parallels followed inserts with parallels of inserts following each
 * insert": Base / All Pro / All Pro Black / All Pro Holo / NAP / NAP Holo /
 * The Expansion / The Expansion Black. The set and variant rules each read
 * one fact of both sides, so the order is a plain lexicographic one:
 * transitive whatever mix of cards and listings it sorts.
 */

import type { VariantRole } from "@/lib/variants/colours";
import { variantShown } from "./data/labels";
import type { Card } from "./data/types";

// ---------------------------------------------------------------------------
// Natural order
// ---------------------------------------------------------------------------

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Natural, case-blind order: "BC-2" < "BC-12", "12" < "12a" < "US150". */
export function naturalCompare(a: string, b: string): number {
  return COLLATOR.compare(a, b);
}

/** Exact, code-unit order: a set key is an id, never folded, so two keys tie only when equal. */
export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Newest year first; a row with no year last. */
export function compareYears(a: number | null, b: number | null): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return b - a;
}

// ---------------------------------------------------------------------------
// Set
// ---------------------------------------------------------------------------

/** The sport key of the title rows no NB player or team placed. */
export const TITLE_OTHER_SPORT = "title:other";

/** What the set step reads of a row or a card. `RowFacts` has all of it. */
export interface SetWalk {
  sportKey: string;
  sportName: string;
  year: number | null;
  setName: string;
  /** 0 for an NB set, 1 for a listing's own: NB's divider comes first when the names tie. */
  setRank: 0 | 1;
  setKey: string;
  fromTitle?: true;
}

/** Sport, year newest first, set: the Pick List's set order. */
export function compareSetWalk(a: SetWalk, b: SetWalk): number {
  return (
    // Other (the title rows no sport was found for) walks last; then sport by name.
    Number(a.sportKey === TITLE_OTHER_SPORT) - Number(b.sportKey === TITLE_OTHER_SPORT) ||
    naturalCompare(a.sportName, b.sportName) ||
    // A sport's NB sets (and listings' own) come before the sales NB didn't list.
    Number(Boolean(a.fromTitle)) - Number(Boolean(b.fromTitle)) ||
    compareYears(a.year, b.year) ||
    naturalCompare(a.setName, b.setName) ||
    a.setRank - b.setRank ||
    compareKeys(a.setKey, b.setKey)
  );
}

// ---------------------------------------------------------------------------
// Variant
// ---------------------------------------------------------------------------

/** What the variant step reads of a row or a card. `RowFacts` has all of it. */
export interface VariantWalk {
  /** Null: a listing whose variant word NB does not file by ("Variation", "SP") or that names none. */
  role: VariantRole | null;
  /** A listing's own variant word NB does not file by; null otherwise. */
  variantWord: string | null;
  /**
   * What an insert and its parallels share: the insert's name, or a
   * parallel's own name. A listing's group is its variant name. "" for Base.
   */
  variantGroup: string;
  /** 0 for an insert (and everything else), 1 for a parallel of an insert: the insert walks first. */
  variantSub: 0 | 1;
  /** The insert or parallel's name ("All Pro Black"); null for Base. */
  variantName: string | null;
}

/**
 * Where a row with no role walks: a listing whose variant word NB does not
 * file by or that names none. Right after Base, since an image variation or
 * a short print shares the base's number; never shown.
 */
const NO_ROLE_RANK = 0.5;

/** Base, then parallels, then inserts with their parallels. */
function walkRank(role: VariantRole | null): number {
  if (role === null) return NO_ROLE_RANK;
  if (role === "base") return 0;
  if (role === "parallel") return 1;
  return 2; // insert and insertParallel: the insert's own parallels follow it
}

/** Base, parallels by name, then each insert by name directly followed by its parallels by name. */
export function compareVariantWalk(a: VariantWalk, b: VariantWalk): number {
  return (
    walkRank(a.role) - walkRank(b.role) ||
    naturalCompare(a.variantWord ?? "", b.variantWord ?? "") ||
    naturalCompare(a.variantGroup, b.variantGroup) ||
    a.variantSub - b.variantSub ||
    naturalCompare(a.variantName ?? "", b.variantName ?? "")
  );
}

/**
 * A card's divider, from NB's own variant kind: a parallel under an insert
 * is an insert parallel; a variant of no kind ("Promo") reads like an insert.
 */
export function variantRole(card: Pick<Card, "variant">): VariantRole {
  const { kind, insertName } = card.variant;
  if (kind === "base") return "base";
  if (kind === "parallel") return insertName ? "insertParallel" : "parallel";
  return "insert";
}

/**
 * "Pennant Flyers", "Gold Refractor", "Pennant Flyers Gold"; null for Base.
 * The divider and Pick List text: a Display Name stands in for a full name and
 * an insert the parallel already says is not said twice (NEO-816). Never a sort
 * key; that is `variantSortName`.
 */
export function variantName(card: Pick<Card, "variant">): string | null {
  const { kind, name } = card.variant;
  if (kind === "base" || !name) return null;
  const { insert, parallel } = variantShown(card.variant);
  return insert ? `${insert} ${parallel}` : parallel;
}

/** `variantName` on NB's full names, for ordering only: a Display Name never moves a row. */
export function variantSortName(card: Pick<Card, "variant">): string | null {
  const { kind, name, insertName } = card.variant;
  if (kind === "base" || !name) return null;
  return insertName ? `${insertName} ${name}` : name;
}

/** An NB card's own variant, as the variant step reads it. */
export function cardVariantWalk(card: Pick<Card, "variant">): VariantWalk {
  const { name, insertName } = card.variant;
  const role = variantRole(card);
  return {
    role,
    variantWord: null,
    // An insert parallel files under its insert; an insert or a parallel under its own name.
    variantGroup: role === "base" ? "" : role === "insertParallel" ? (insertName ?? "") : (name ?? ""),
    variantSub: role === "insertParallel" ? 1 : 0,
    variantName: variantSortName(card),
  };
}

/** An NB card's set, as the set step reads it. */
export function cardSetWalk(card: Pick<Card, "set">): SetWalk {
  const { set } = card;
  return { sportKey: set.sport.id, sportName: set.sport.name, year: set.year, setName: set.name, setRank: 0, setKey: set.id };
}

/** Everything the walk reads of an NB card: shared by the Pick List's row facts and the box. */
export function cardWalkKeys(card: Pick<Card, "set" | "variant">): SetWalk & VariantWalk {
  return { ...cardSetWalk(card), ...cardVariantWalk(card) };
}
