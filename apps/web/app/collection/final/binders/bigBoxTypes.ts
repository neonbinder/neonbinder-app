/**
 * NEO-815 — the props contract of the big-box desk (`BigBoxDesk.tsx`).
 *
 * A box of more than `BIG_BOX_LINES` lines is drawn as piles: a row (or, in a box
 * sorted by set, a set/variant section) is a pile until it is spread, and a spread
 * pile pages its cards in on demand. The desk is driven only by these props; the
 * store hook that fills them (`useBigBox`) lives in `../data`.
 */

import type { VariantRole } from "@/lib/variants/colours";
import type { SetWalk, VariantWalk } from "../walkOrder";
import type { Card, CopyId, Container, Copy } from "../data/types";
import type { CardsById } from "./model";

/** One pile: a row of the box, or one set/variant section of a box sorted by set. */
export type PileKey = { kind: "row"; slot: number | null } | { kind: "section"; setId: string | null; variantId: string | null };

/** One stored count: the lines and copies of one set/variant in one row. */
export interface BoxSection {
  slot: number | null;
  setId: string | null;
  variantId: string | null;
  lines: number;
  copies: number;
}

/** One row's stored totals: `slot` null is "in no row". */
export interface RowTotal {
  slot: number | null;
  lines: number;
  copies: number;
}

/** What a sorted-mode section reads as, fetched on demand by variant id. */
export interface SectionLabel {
  variantId: string;
  setText: string;
  variantText: string | null;
  role: VariantRole;
  walk: SetWalk & VariantWalk;
}

/** The box's counts: still being sorted, or built. */
export type BigBoxSections =
  | { state: "building"; sortedLines: number; totalLines: number | null }
  | {
      state: "built";
      /** Each row's totals (subscribed, one document): Rows 1 to 5, then the cards in no row. */
      rows: readonly RowTotal[];
      /** The section rows, for a box sorted by set. Null until loaded, and null in row mode. */
      sections: readonly BoxSection[] | null;
      /** Moves whenever a write moves a section row; the sections are read again when it does. */
      version: number;
    };

/** The one spread pile and the cards paged into it so far. */
export interface BigBoxWindow {
  pile: PileKey;
  /** Row mode: the set the window starts at (a hunt), or null for the pile's front. */
  fromSet: string | null;
  copies: readonly Copy[];
  cards: CardsById;
  done: boolean;
  loading: boolean;
}

export interface BigBoxModel {
  sections: BigBoxSections;
  /** Sorted mode, by variant id; may fill in late. */
  labels: ReadonlyMap<string, SectionLabel>;
  /** Sorted mode: variant ids whose label read finished without them (the variant is gone), so they are not still loading. */
  goneLabels?: ReadonlySet<string>;
  /** Row mode, keyed `String(slot ?? "none")`: the first line of the row. */
  fronts: ReadonlyMap<string, { copy: Copy; card: Card }>;
  /** The one spread pile, or null when every pile is stacked. */
  window: BigBoxWindow | null;
  /** Spreads a pile (restacking any other); null restacks. */
  spread(pile: PileKey | null): void;
  /** Pages the next 200 lines into the window. */
  showMore(): void;
}

export interface BigBoxDeskProps {
  box: Pick<Container, "id" | "name" | "count">;
  /** True when the box shows its cards in set order. */
  sorted: boolean;
  model: BigBoxModel;
  /** Ringed and focused once it is in the window. */
  found: CopyId | null;
  onOpen(card: Card, copy: Copy): void;
  /** Absent for the visitor. */
  onPlace?(copy: Copy, row: number | null): Promise<CopyId | null>;
  draggingId?: string | null;
}

/** The visitor's desk takes the same props without the owner's move controls. */
export type ReadOnlyBigBoxDeskProps = Omit<BigBoxDeskProps, "onPlace" | "draggingId">;
