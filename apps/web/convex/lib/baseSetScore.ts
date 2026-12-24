/**
 * The Base picker's pure rules: the score a marketplace row earns as the
 * set's base, which scores pre-select, the sole-exact-match guard, the
 * unchanged-picks check and the checklist sections to pre-select. NEO-941 moved
 * them here, unchanged, out of `components/SetSelector/BaseSetPicker.tsx`, so
 * Convex functions (the MCP's Map Base tools) run the same code the dialog
 * does. The dialog imports and re-exports them.
 */
import { primaryId, slotEntries, slotFacet, type SlotBearingRow } from "../platformSlots";
import type { PlatformItem } from "./reconcile/reconciliationSources";

/** Same members, any order. */
export function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const have = new Set(a);
  return b.every((k) => have.has(k));
}

/**
 * The marketplace ids the Base is mapped to now: the SportLots primary, and
 * the BSC set (the slot a confirm refreshes in place).
 */
export type BaseCurrentLinks = { slId?: string; bscId?: string };

/**
 * What the Base row holds now, by marketplace id: the SportLots primary, and the BSC slot a confirm
 * refreshes in place (the setName slot, else a row written before facets existed, its untagged one).
 * `BaseMappingForm`'s read, shared by the Map Base action and the mutation that refuses a replace.
 */
export function baseCurrentLinksOf(row: SlotBearingRow): BaseCurrentLinks {
  const bscSlots = slotEntries(row, "bsc");
  const bscSlot =
    bscSlots.find((e) => slotFacet(row, "bsc", e.slot) === "setName") ??
    bscSlots.find((e) => slotFacet(row, "bsc", e.slot) === undefined);
  return { slId: primaryId(row, "sportlots"), bscId: bscSlot?.id };
}

/**
 * NEO-941 (invariant 5: only the operator detaches): the side an incoming pick would REPLACE, or
 * null. A side whose slot holds an id may not be given a different one; an empty side may be filled,
 * and the same id again is no change.
 */
export function replacedLinkSide(
  current: BaseCurrentLinks,
  incoming: { slId?: string; bscId?: string },
): "sportlots" | "bsc" | null {
  if (incoming.slId !== undefined && current.slId !== undefined && incoming.slId !== current.slId) return "sportlots";
  if (incoming.bscId !== undefined && current.bscId !== undefined && incoming.bscId !== current.bscId) return "bsc";
  return null;
}

/**
 * NEO-708 — true when a confirm would change nothing: something is picked,
 * every picked marketplace set is the one the Base already holds, and the
 * checklist sections (when the picker lists them) are the ones it links. A
 * side that was not picked is not touched by a confirm, so it cannot differ.
 * The one comparison behind both the footer's "Next" and the no-write close.
 */
export function picksUnchanged(
  selected: {
    sl?: PlatformItem;
    bsc?: PlatformItem;
    checklistSectionKeys?: readonly string[];
  },
  current: BaseCurrentLinks | undefined,
  linkedKeys: readonly string[] | undefined,
): boolean {
  const keys = selected.checklistSectionKeys;
  if (!selected.sl && !selected.bsc && (keys?.length ?? 0) === 0) return false;
  if (selected.sl && selected.sl.platformValue !== current?.slId) return false;
  if (selected.bsc && selected.bsc.platformValue !== current?.bscId) return false;
  if (linkedKeys && keys !== undefined && !sameKeys(keys, linkedKeys)) return false;
  return true;
}

/**
 * NEO-496 — a checklist section offered for the Base. `kind` is how the
 * section's name and card numbers classify it
 * (`lib/checklists/classify-sections.ts`, run server side): `base` is the
 * one section named base / base cards / base set, `base-subset` a section
 * that extends the base's numbering ("Base Rated Prospects", 101-200 after a
 * 1-100 base), `base-child` a parallel of either ("Base Red").
 */
export type BaseChecklistSection = {
  sectionKey: string;
  name: string;
  rowCount?: number;
  kind?: "base" | "base-subset" | "base-child" | "other";
};

/**
 * NEO-496 — the sections to pre-select for the Base: the sections the Base
 * already links when it links any, else the ONE section classified `base`
 * with every `base-subset` of it, else nothing (two named base, or none, and
 * the operator picks). Exported so
 * the rule is tested without rendering the dialog.
 */
export function preselectedChecklistKeys(
  sections: readonly BaseChecklistSection[],
  linkedKeys: readonly string[],
): string[] {
  if (linkedKeys.length > 0) return [...linkedKeys];
  const bases = sections.filter((s) => s.kind === "base");
  if (bases.length !== 1) return [];
  // Jason Q4: the Base links "Base" AND "Base Rated Prospects" — the base
  // and every subset of it, in file order.
  return sections
    .filter((s) => s.kind === "base" || s.kind === "base-subset")
    .map((s) => s.sectionKey);
}

/**
 * An EXACT match on the set's own name, or on the set name with the
 * manufacturer prefix stripped. These two are the only scores this dialog
 * pre-selects from — see `preselectScore`.
 */
export const EXACT_SET_NAME_SCORE = 1000;
export const PREFIX_STRIPPED_SCORE = 950;

/**
 * A bare manufacturer row ("Topps" under set "Topps Chrome").
 *
 * NEO-219 decision 7: this used to score 1000 — the SAME tier as an exact set
 * name — which made "Topps" outrank "Topps Chrome" whenever the sort was
 * stable-by-input-order, and auto-selected the brand's catch-all row as a set's
 * base. A brand name is the weakest real signal here, not the strongest: it is
 * demoted BELOW the generic "Base"/"Base Set" rows, which at least claim to be
 * a base set.
 */
export const EXACT_MANUFACTURER_SCORE = 600;

/**
 * At or above this score a row shows the "likely match" pill.
 *
 * Deliberately LOWER than the pre-select threshold, and unchanged from before
 * NEO-219: the generic "Base" / "Base Set" rows still say "likely match"
 * (`.maestro/flows/set-selector/sets-base.yaml` asserts the pill), they are
 * just no longer pre-selected on the operator's behalf.
 */
export const LIKELY_MATCH_SCORE = 795;

/**
 * The one rule for "safe to pre-select".
 *
 * Pre-selection is a claim that a human need not look. Only an exact name match
 * earns that: everything below 950 is a guess, and a guess that is pre-selected
 * gets confirmed by reflex. Exported (with `scoreBaseSetMatch`) so the scoring
 * table can be tested without rendering the dialog.
 */
export function preselectScore(score: number): boolean {
  return score >= PREFIX_STRIPPED_SCORE;
}

/**
 * NEO-325 — the candidate to pre-select, or `null`: the ONE candidate whose
 * score clears `preselectScore`, and only when it is the only one.
 *
 * SportLots lists distinct sets under one name, so two rows can both be an
 * exact match for the set. Picking the first of them would be a guess wearing
 * a pre-selection, and Enter would link it. Two or more exact matches select
 * nothing; the operator chooses (CLAUDE.md invariant 7, exactly-one-match).
 * The same holds for one exact and one prefix-stripped exact match: both
 * clear the bar, so neither is "the" match. Exported so the rule can be
 * tested without rendering the dialog.
 */
export function soleExactMatch<T>(
  candidates: readonly T[],
  scoreOf: (candidate: T) => number | null,
): T | null {
  let found: T | null = null;
  for (const candidate of candidates) {
    const score = scoreOf(candidate);
    if (score === null || !preselectScore(score)) continue;
    if (found !== null) return null;
    found = candidate;
  }
  return found;
}

// Returns a score indicating how likely `slValue` is the base set.
// Tiers (higher = more likely):
//   1000 — exact match on the set name
//    950 — exact match on the set name with the manufacturer prefix stripped
//    900-885 — "<setName> Base Set" / "<setName> Base"
//    800/795 — trailing "Base Set" / "Base" (generic base row)
//    600 — exact match on the MANUFACTURER (NEO-219: below generic)
//    <600 — weaker fuzzy signals
export function scoreBaseSetMatch(
  slValue: string,
  setName: string,
  manufacturer: string,
): number {
  const norm = slValue.toLowerCase().trim();
  const setNorm = setName.toLowerCase().trim();
  const mfgNorm = manufacturer.toLowerCase().trim();

  // Tier 1: exact match on set name
  if (setNorm && norm === setNorm) return EXACT_SET_NAME_SCORE;

  // Tier 2: exact match on set name with manufacturer prefix stripped
  // (e.g., setName "Topps Opening Day", mfg "Topps" → match "Opening Day")
  const stripped =
    mfgNorm && setNorm.startsWith(`${mfgNorm} `)
      ? setNorm.slice(mfgNorm.length + 1).trim()
      : "";
  if (stripped && norm === stripped) return PREFIX_STRIPPED_SCORE;

  // Tier 3: set name + "Base Set"/"Base" appended
  if (setNorm) {
    if (norm === `${setNorm} base set`) return 900;
    if (norm === `${setNorm} base`) return 895;
  }
  if (stripped) {
    if (norm === `${stripped} base set`) return 890;
    if (norm === `${stripped} base`) return 885;
  }

  // Tier 4: generic "Base Set" / "Base" row
  if (norm === "base set") return 800;
  if (norm === "base") return LIKELY_MATCH_SCORE;

  // Tier 5 (NEO-219): a bare manufacturer row. Below every tier above.
  if (mfgNorm && norm === mfgNorm) return EXACT_MANUFACTURER_SCORE;

  // Weaker fuzzy signals below
  if (setNorm && norm.startsWith(setNorm)) {
    const suffix = norm.slice(setNorm.length).trim();
    return 500 - suffix.length;
  }
  if (setNorm && norm.includes(setNorm)) return 300;

  return 0;
}
