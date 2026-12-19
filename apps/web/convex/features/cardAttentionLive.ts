import {
  deriveCardAttention,
  type AttentionCardRow,
  type LiveAttention,
  type LiveCareerGap,
  type TitleDrops,
} from "./cardAttention";
import { bornCardPrintRun } from "./deriveCardFeatures";
import type { AttributeTagMap } from "../lib/attributeTags";

/**
 * NEO-906 — the live reads of the per-card attention rule, moved out of
 * `components/SetSelector/card-attention.ts` unchanged so the web and the
 * server share one implementation. User-facing labels stay in components.
 */

/**
 * NEO-645 — does this card need a person at all? Pink (to fix) or blue (to
 * check). The one question the badge, the "N need you" pill, the grid's
 * attention filter and the Tidy Up walk all ask, so they cannot disagree. A
 * card with only purple notes is not counted: notes never make a stop.
 */
export function needsTidyUp(row: AttentionCardRow, live?: LiveAttention): boolean {
  return deriveCardAttention(row, live).level !== "none";
}

/**
 * NEO-710 — the Print run a checklist's leaf row carries as its default
 * (`features.defaultPrintRun`), or undefined. The one reading is
 * `bornCardPrintRun`'s, so a malformed stored value reads as none here too.
 */
export function leafDefaultPrintRun(
  features: Readonly<Record<string, string>> | undefined,
): number | undefined {
  return bornCardPrintRun(undefined, features);
}

/**
 * NEO-710 — the live read for one card of a checklist: its career gaps, and
 * the leaf's default Print run for a HOME card only. A guest (cross-listed in
 * from another set) has a `selectorOptionId` that is not this leaf, so the row
 * says nothing about it and it raises no `printRun` item.
 *
 * NEO-711 — the leaf's "Drop Team / Drop Number when necessary" settings
 * (`titleDropsOf(leaf.metadata)`) go the same way: a home card only, so a
 * guest's cut title is never released by the checklist it is visiting.
 */
export function liveAttentionFor(
  card: { selectorOptionId?: string },
  leafId: string,
  careerGaps: readonly LiveCareerGap[] | undefined,
  leafPrintRun: number | undefined,
  leafTitleDrops?: TitleDrops,
  /**
   * NEO-743 — the card-tag vocabulary (`api.attributeTags.list`), whole: a tag
   * is global, so a guest card reads it like a home one. Undefined = not read
   * yet, and no card raises an `unknownTag`.
   */
  knownTags?: AttributeTagMap,
): LiveAttention {
  const home = card.selectorOptionId === leafId;
  return {
    careerGaps,
    rowPrintRun: home ? leafPrintRun : undefined,
    titleDrops: home ? leafTitleDrops : undefined,
    knownTags,
  };
}
