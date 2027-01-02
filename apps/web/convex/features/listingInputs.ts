/**
 * NEO-335 — how a NEW card's listing-title INPUTS are assembled, in one place.
 *
 * ## Why this exists
 *
 * `assessListingTitle` (generateListing.ts) is pure and has always been safe
 * for the browser. What was not shareable was the step BEFORE it: turning a
 * card plus its set into a `ListingCardInputs`. That lived inline in
 * `cardRowCreate.buildCardRowForInsert`, which drags in `sku.ts` and
 * `cardPlayerLinks.ts` and so can never reach the SPA bundle.
 *
 * NEO-335 asks the title question BEFORE save, on the wizard's "Card titles"
 * step, for cards that are not rows yet. A third hand-copied mapping is how
 * the title shown before save and the one written at insert drift apart, so
 * the mapping moved here and both sides call it:
 *
 *   - `buildCardRowForInsert` (server, at insert) — `mergeCardFeatures` +
 *     `listingInputsForCard`, then `titleAttentionItems` decides nothing at
 *     insert but reads the same assessment the row's flag is written from;
 *   - `components/SetSelector/card-titles.ts` (browser, before save) — the
 *     same two calls over a preview card and the set facts
 *     `resolveChecklistEntities` returns as `titleContext`;
 *   - `deriveCardAttention` (both) — `titleAttentionItems` over a STORED row.
 *
 * So "will this card be flagged after save?" and "is this card on the Card
 * titles step?" are one function of one assessment, and cannot disagree.
 *
 * ## Browser-safe, on purpose
 *
 * Imports only pure modules (`generateListing`, `deriveCardFeatures`,
 * `listingLimits`, `../listingShortName`) and a TYPE from `cardAttention`.
 * Keep it that way: the SPA imports this file.
 */

import { cardSubjectName } from "../../lib/cards/unnamed-card";
import type { AttentionItem, ListingTitleCutReason } from "./cardAttention";
import type { Id } from "../_generated/dataModel";
import {
  autographedFromFormat,
  bornCardAttributes,
  bornCardPrintRun,
  deriveCardObservedFeatures,
  describedFeatureFacts,
  NODE_ONLY_FEATURE_KEYS,
  RETIRED_FEATURE_KEYS,
  stripCardTraitFeatures,
} from "./deriveCardFeatures";
import { withAutographChip } from "../lib/autographRule";
import { cardTraits, chipAliasOf } from "../lib/cardAttributes";
import { tagMapForTokens, type AttributeTagMap } from "../lib/attributeTags";
import {
  assessListingTitle,
  leftOutOfTitle,
  TIDY_UP_STEP_NUMBER,
  TIDY_UP_STEP_TEAM,
  titleDescription,
  type AssessListingTitleOptions,
  type ListingCardInputs,
  type ListingTeamSplit,
  type ListingTitleAssessment,
} from "./generateListing";
import { ASPECT_VALUE_MAX, LISTING_TITLE_MAX } from "./listingLimits";
import {
  MAX_LISTING_SHORT_NAME_LENGTH,
  normalizeListingShortName,
  type TitleLevelFact,
} from "../listingShortName";

/**
 * The set-level facts a new card's title reads, resolved once per commit (or
 * once per resolve, for the pre-save step). Same shape the commit prelude
 * hands its chunks; `cardRowCreate.CardRowSetContext` extends it.
 */
export type ListingSetContext = {
  /** The sport row's value — the title's last filler token. */
  sportValue: string;
  /** The nearest `setName` ancestor's value. */
  setNameValue?: string;
  /** NEO-272 — the manufacturer's brand-unknown ROLE; absent = known. */
  manufacturerBrandUnknown?: boolean;
  /** The leaf row's complete `features` snapshot (NEO-71-74). */
  inheritedFeatures?: Record<string, string>;
  /**
   * NEO-335 — the chain's insert-level row's value ("Dugout Collection").
   * Carried with `insertIsRole`; it reaches the title only when that is true.
   */
  insertNameValue?: string;
  /**
   * NEO-335 — the insert-level row's NB role: an insert of an Insert type,
   * the kind read from its variant type's title (NEO-334, `variantRole.ts`,
   * via `titleChainFacts`). The insert name enters the title core on this
   * role, never on the insert row's own level or name.
   */
  insertIsRole?: boolean;
  /**
   * NEO-335 — a directly-synced parallel LEAF's own value, set only when the
   * leaf is a parallel by role (a sub-variant, or an insert-level row under a
   * Parallel type: `derivedVariantFlags`, NEO-334). Used as the parallel token
   * when the features snapshot names no parallel.
   */
  parallelLeafValue?: string;
  /**
   * NEO-535 — the set's box text ("Set name in titles"): the chain's resolved
   * `listingShortName` (nearest self-or-ancestor up to the setName row, with
   * the insert's and parallel's names appended when it sits above them; see
   * `titleChainFacts`), or the operator's draft on the Card titles step, which
   * is written to the leaf and so covers the whole description.
   */
  listingShortName?: string;
  /**
   * NEO-609 — EVERY level of the chain below the set, top level first, with
   * each one's variant type name (`titleChainFacts`). The title names them
   * all. Absent: the levels are built from `insertNameValue` /
   * `parallelLeafValue` as before.
   */
  titleLevels?: TitleLevelFact[];
  /**
   * NEO-1099 (NEO-1080) — the set's effective leagues all run a split season:
   * the title says "2026-27". The season feature itself stays "2026".
   */
  splitSeason?: boolean;
  /**
   * NEO-743 — the card-tag vocabulary (`attributeTags`), whole: the ONE map
   * every title, description and eBay Features writer resolves a card's
   * non-code chips through (`attributeTags` on the inputs is the card's own
   * slice of it). Loaded by the caller from `attributeTagStore`; absent reads
   * every such chip as unknown, which is production's text. NEO-915: a reader
   * with no database passes the starting tags (`startingTagMap`).
   */
  attributeTags?: AttributeTagMap;
};

/**
 * NEO-335 — what the wizard's pre-save "Card titles" step needs from the
 * server to title a card that is not a row yet: the set facts above, the
 * set-level team a teamless new card is born with (NEO-277), and the
 * CANONICAL name of every printed player/team spelling on the confirmed cards
 * that already resolves to an NB row. Returned by `resolveChecklistEntities`
 * as `titleContext` (built in `convex/listingTitleContext.ts`).
 *
 * A printed name that is NOT listed did not resolve before the wizard: it is
 * either a name the wizard asks about (its review row's decision says what
 * the card will carry) or one an operator ruled out earlier, which the card
 * will not carry at all. Never a guess from the printed spelling.
 */
export type TitleContext = ListingSetContext & {
  /** Full names of the leaf's set-level teams, in stored order. */
  setTeamNames: string[];
  /**
   * NEO-606 — the Location / Name of the teams this context names (the
   * set-level ones and every resolved printed team) that have a location, in
   * no particular order: a card's team finds its split by whole name. Passed
   * to the generator as `teamSplits`. Optional: an older server sends none.
   */
  teamSplits?: ListingTeamSplit[];
  /**
   * NEO-923 — the names (name, location, aliases) of the same teams, so the
   * pre-save title earns the chips the insert will (`autoCardChips` reads a
   * team's aliases, which the splits above do not carry). Optional: an older
   * server sends none.
   */
  teamForms?: Array<{ name: string; location?: string; aliases?: string[] }>;
  /**
   * NEO-528 round 3 — the NB name of the player a new card with no player of
   * its own is born with ("Player on every card"), or empty. Optional: an
   * older server sends none.
   */
  setPlayerNames?: string[];
  /** NEO-528 round 3 — that player's id, beside the name; absent when none. */
  setPlayerId?: Id<"players">;
  /**
   * NEO-528 + NEO-535 — the NB names of the cameos a new card is born with
   * (the row's default cameos), in order. Optional: an older server sends
   * none. The pre-save title names them as the insert will.
   */
  setCameoNames?: string[];
  /** Printed spelling (trimmed, verbatim) → the resolved player's name. */
  players: Array<{ printed: string; name: string }>;
  /** Printed spelling (trimmed, verbatim) → the resolved team's full name. */
  teams: Array<{ printed: string; name: string }>;
};

/** The facts a card itself contributes to its features and title. */
export type ListingCardFacts = {
  cardNumber: string;
  /**
   * NEO-693 — the card's chips (`cardChecklist.attributes`) are the one record
   * of its traits: RC, RELIC, SP/SSP, AU, REPRINT, CASEHIT, PROSPECT, VAR and
   * every other chip. A STORED card passes its own `attributes` and nothing
   * else; a NEW card passes the chips it is born with (`bornCardAttributes`).
   */
  attributes?: ReadonlyArray<string>;
  /**
   * NEO-693 — typed flags a NEW card may arrive with, folded into chips
   * (`bornCardAttributes`: `isRookie` -> RC, `isRelic` -> RELIC, `isProspect`
   * -> PROSPECT, `isManager` -> MGR, `isVariation` -> VAR). Never read off a
   * stored row's columns.
   */
  isRookie?: boolean;
  isRelic?: boolean;
  isProspect?: boolean;
  isManager?: boolean;
  isVariation?: boolean;
  /** NEO-743 — the checklist's card-type chips and the team-card shape, folded into chips the same way. */
  claimedChips?: ReadonlyArray<string>;
  teamCard?: boolean;
  /** NEO-923 — the chips the card gets by itself from its name (`autoCardChips`), folded into chips the same way. */
  autoChips?: ReadonlyArray<string>;
  /** Observed only: folded into `features.autographed`. */
  autographType?: string;
  cardVariation?: string;
  /** NEO-693 — the card is a variation of another (its `variationOfCardId`). */
  variationOfCardId?: string | null;
  /** NEO-693 — `cardChecklist.cardError`: ERR / UER detail. */
  cardError?: string;
  /**
   * NEO-773 — `cardChecklist.notes`: the card's own Notes, stated at the end
   * of its description. A stored card passes its own; a new card the ones it is
   * born with.
   */
  notes?: string;
  printRun?: number;
  /**
   * NEO-714 — `cardChecklist.unnumberedPrintRun`: a print run that is not
   * serial numbered. Never `/N`: no default and no `bornCardPrintRun` read it,
   * so a new card is titled with the value it carries.
   */
  unnumberedPrintRun?: number;
  /**
   * NEO-312 — the features map to merge onto INSTEAD of the set snapshot (a
   * parallel copy's). The commit and the pre-save step never pass it.
   */
  baseFeatures?: Record<string, string>;
  /**
   * NEO-321 — a parallel copy's own parallel name, applied last. The commit
   * and the pre-save step never pass it.
   */
  parallelName?: string;
};

/**
 * The card's `features` as a new row is born with them: the set snapshot (or
 * a copy's base), then what the card itself shows, then its parallel name.
 * Precedence is NEO-71-74's: inherited < observed.
 *
 * NEO-535 — a card born on a parallel leaf names that leaf, whatever path
 * creates it: a parallel copy passes the leaf's NB name itself
 * (`card.parallelName`, NEO-321), and a card committed through the wizard or
 * added by hand gets the same from the chain (`set.parallelLeafValue`, set by
 * `titleChainFacts` only on a parallel ROLE, read through `variantRole`).
 * The leaf's snapshot often inherits another name ("Base" from a Parallel
 * type), which would leave the parallel out of the title.
 */
export function mergeCardFeatures(
  card: ListingCardFacts,
  set: ListingSetContext,
): Record<string, string> {
  const merged: Record<string, string> = {
    ...(card.baseFeatures ?? set.inheritedFeatures ?? {}),
    ...deriveCardObservedFeatures({
      isRookie: card.isRookie,
      isRelic: card.isRelic,
      isProspect: card.isProspect,
      autographType: card.autographType,
      cardVariation: card.cardVariation,
      attributes: card.attributes,
    }),
  };
  const ownParallelName = card.parallelName?.trim() || set.parallelLeafValue?.trim();
  if (ownParallelName) merged.parallelName = ownParallelName;
  // NEO-345 — the leaf's autograph FORMAT (`set.inheritedFeatures
  // .autographFormat`: the operator's answer stored on the leaf, or the
  // wizard's draft answer before save). A card carrying AU is born
  // `autographed` with it. Fill-empty, the rule `applyBscAttributeFill` uses
  // on a stored row: an `autographed` the card already has (a parallel
  // copy's insert-card fact, an operator's set-level value) is kept.
  const formatted = autographedFromFormat(
    card.attributes,
    set.inheritedFeatures?.autographFormat,
  );
  if (formatted && (merged.autographed ?? "None") === "None") {
    merged.autographed = formatted;
  }
  // The format is a fact about the LEAF, not about any one card — and so is
  // every other node-only key (NEO-710: the default Print run), whichever map
  // (`baseFeatures` of a copy, or the leaf's) it arrived in.
  for (const key of NODE_ONLY_FEATURE_KEYS) delete merged[key];
  // NEO-569 — a retired key (the free-text League) is never born on a card,
  // whatever an un-stripped snapshot or a copy's base still carries.
  for (const key of RETIRED_FEATURE_KEYS) delete merged[key];
  // NEO-693 — a card's `features` never carries a trait key: the chips do. A
  // leaf's trait default (a short-print insert) reached the card as a chip
  // through `bornCardAttributes`, so the key is not copied beside it.
  return stripCardTraitFeatures(merged);
}

/**
 * The generator's inputs for a new card. `mergedFeatures` is
 * `mergeCardFeatures`' answer for the same card and set — passed in rather
 * than recomputed because the insert also stores it.
 *
 * `playerNames` / `teamNames` are CANONICAL names, in the card's stored order:
 * the title says "Dwight Gooden", not the "Doc Gooden" a card prints (NEO-254).
 */
export function listingInputsForCard(
  card: ListingCardFacts,
  set: ListingSetContext,
  names: {
    playerNames: string[];
    teamNames?: string[];
    teamSplits?: ListingTeamSplit[];
    cameoNames?: string[];
  },
  mergedFeatures: Record<string, string> = mergeCardFeatures(card, set),
): ListingCardInputs {
  // NEO-335 — the insert's name joins the core on the insert row's NB ROLE,
  // never on its level or its name (product invariant 4).
  const insertName =
    set.insertIsRole === true ? set.insertNameValue?.trim() || undefined : undefined;
  // NEO-535 — a card on a parallel leaf names that leaf, as every parallel
  // copy does (NEO-321): the leaf's own NB value, set only on the parallel
  // ROLE (`titleChainFacts` → `derivedVariantFlags`), wins over whatever the
  // features say. Those are often a name the leaf's snapshot inherited ("Base"
  // from a Parallel type) and stored on cards committed before NEO-535, so a
  // stored card's preview and Regenerate name the leaf too. `parallelName` is
  // not an operator-editable feature (`expectedFeatures`), so nothing an
  // operator typed is overridden. Off a parallel leaf the features' name is
  // the parallel token, as before (NEO-335).
  const parallelName =
    set.parallelLeafValue?.trim() || mergedFeatures.parallelName?.trim() || undefined;
  const setShortName = set.listingShortName?.trim() || undefined;
  const titleLevels = set.titleLevels && set.titleLevels.length > 0 ? set.titleLevels : undefined;
  // NEO-335 — the leaf's parallel ROLE earns the parallel its "Parallel"
  // label. `parallelLeafValue` is set by `titleChainFacts` only on that role
  // (`derivedVariantFlags`), so its presence is the role, never its wording.
  const parallelIsRole = !!set.parallelLeafValue?.trim();
  // NEO-693 — the traits are read off the card's chips, one reading
  // (`cardTraits`) shared with every other surface. `features` appears only
  // for an autograph's FORMAT, meaningful while AU is on.
  const chips = bornCardAttributes({
    attributes: card.attributes,
    isRookie: card.isRookie,
    isRelic: card.isRelic,
    isProspect: card.isProspect,
    isManager: card.isManager,
    isVariation: card.isVariation,
    claimedChips: card.claimedChips,
    teamCard: card.teamCard,
    autoChips: card.autoChips,
  });
  const traits = cardTraits({
    attributes: chips,
    features: mergedFeatures,
    cardVariation: card.cardVariation,
    variationOfCardId: card.variationOfCardId,
    cardError: card.cardError,
  }, set.attributeTags);
  // NEO-743 / NEO-915 — `traits.other` keeps every stored token except one
  // whose tag has the chip RC (the rookie trait), so `tagsOnCard` is the
  // vocabulary's word ({chip?, name?}) on each of the card's tags that has a row.
  // NEO-915 (Jason: "If a tag has a name then it is printed in the
  // description"): a tag whose chip is RC is the rookie trait, so it is not in
  // `traits.other`; its name, when it has one, travels beside the others so the
  // description prints its line after the rookie wording.
  const rookieTags = tagMapForTokens(
    set.attributeTags,
    chips.filter((token) => chipAliasOf(set.attributeTags, token) !== undefined),
  ).filter((entry) => entry.meaning.name !== undefined);
  const tagsOnCard = [...tagMapForTokens(set.attributeTags, traits.other), ...rookieTags];
  const describedFeatures = describedFeatureFacts(mergedFeatures, names.playerNames);
  return {
    cardNumber: card.cardNumber,
    playerNames: names.playerNames,
    // NEO-528 — the people also pictured; absent when none, so a card with no
    // cameo builds exactly the inputs it did before.
    ...(names.cameoNames && names.cameoNames.length > 0 ? { cameoNames: names.cameoNames } : {}),
    year: mergedFeatures.season,
    ...(set.splitSeason ? { splitSeason: true } : {}),
    manufacturer: mergedFeatures.manufacturer,
    manufacturerBrandUnknown: set.manufacturerBrandUnknown,
    setName: set.setNameValue,
    ...(insertName ? { insertName } : {}),
    // NEO-609 — absent when the chain has no level, so a Base card builds
    // exactly the inputs it did before.
    ...(titleLevels ? { titleLevels } : {}),
    ...(setShortName ? { setShortName } : {}),
    parallelName,
    ...(parallelIsRole ? { parallelIsRole: true } : {}),
    ...(traits.rookie ? { isRookie: true } : {}),
    ...(traits.relic ? { isRelic: true } : {}),
    // AU gives AUTO whether or not a format is known (NEO-693).
    ...(traits.autograph ? { isAutograph: true } : {}),
    ...(traits.autographFormat ? { autographed: traits.autographFormat } : {}),
    printRun: card.printRun,
    ...(card.unnumberedPrintRun ? { unnumberedPrintRun: card.unnumberedPrintRun } : {}),
    ...(traits.shortPrint ? { shortPrint: traits.shortPrint } : {}),
    ...(traits.reprint ? { isReprint: true } : {}),
    ...(traits.caseHit ? { isCaseHit: true } : {}),
    ...(traits.prospect ? { isProspect: true } : {}),
    ...(traits.variation.isVariation ? { isVariation: true } : {}),
    cardVariation: card.cardVariation,
    ...(traits.other.length > 0 ? { otherAttributes: traits.other } : {}),
    // NEO-743 — the vocabulary's word on this card's own chips, resolved here
    // once; absent when none has a row, so a card without one builds exactly
    // the inputs it did before.
    ...(tagsOnCard.length > 0 ? { attributeTags: tagsOnCard } : {}),
    ...(traits.error?.detail ? { cardError: traits.error.detail } : {}),
    // NEO-773 — the physical and event facts off the card's features, and its
    // Notes; each absent when there is none, so a card with neither builds
    // exactly the inputs it did before.
    ...(describedFeatures ? { describedFeatures } : {}),
    ...(card.notes?.trim() ? { notes: card.notes } : {}),
    teamNames: names.teamNames,
    // NEO-606 — absent when no team on the card has a split, so a card without
    // one builds exactly the inputs it did before.
    ...(names.teamSplits && names.teamSplits.length > 0 ? { teamSplits: names.teamSplits } : {}),
    sport: set.sportValue,
  };
}

/** The three title-shaped attention kinds, which this module owns. */
export type TitleAttentionItem = Extract<
  AttentionItem,
  { kind: "titleOverLimit" | "titleTruncated" | "aspectValueOverLimit" }
>;

/** The row fields the title kinds read — a stored row, or a row-to-be. */
export type TitleAttentionFields = {
  listingTitle?: string;
  /** NEO-101 — the generator cut the title's core at creation. */
  listingTitleTruncated?: boolean;
  cardVariation?: string;
};

/**
 * NEO-101 — what a card's title and variation still need from a human.
 *
 * Moved here from `deriveCardAttention` verbatim (it calls this) so the
 * pre-save step asks the same question of a card that is not a row yet.
 *
 * The two title rules are MUTUALLY EXCLUSIVE: a title that is both over the
 * cap and flagged truncated has one thing worth saying — it is too long — and
 * rewriting it clears both. The variation rule is independent and warn-only.
 */
export function titleAttentionItems(row: TitleAttentionFields): TitleAttentionItem[] {
  const items: TitleAttentionItem[] = [];
  const titleLength = row.listingTitle?.length ?? 0;
  if (titleLength > LISTING_TITLE_MAX) {
    items.push({ kind: "titleOverLimit", length: titleLength });
  } else if (row.listingTitleTruncated) {
    items.push({ kind: "titleTruncated" });
  }
  // Measured TRIMMED (NEO-335 adversarial pass): a variation that fits once
  // its stray whitespace is gone is not too long, and a new row stores it
  // trimmed (`storedCardVariation`). Measuring the padding put a card on the
  // pre-save step with nothing the operator could fix.
  const variationLength = row.cardVariation?.trim().length ?? 0;
  if (variationLength > ASPECT_VALUE_MAX) {
    items.push({
      kind: "aspectValueOverLimit",
      field: "cardVariation",
      length: variationLength,
    });
  }
  return items;
}

/**
 * NEO-335 — the `cardVariation` a NEW row stores: the printed one, trimmed;
 * blank is none. `buildCardRowForInsert` writes this, and the pre-save step
 * measures the same value, so the two agree on who is over the aspect cap.
 */
export function storedCardVariation(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * What the cut-short flag reads off an assessment. Only `coreFits` is required:
 * a caller (or a test) that holds just that says nothing about the shortened
 * set name, so the title is flagged as it always was.
 */
export type TitleCutFacts = {
  coreFits: boolean;
  fits?: boolean;
  tidyUp?: boolean;
  dropped?: readonly string[];
  /** `true` on an assessment; the preview query sends `boolean | undefined`. */
  shortNameUsed?: boolean;
};

/**
 * NEO-645 (Jason, 2026-11-23) — the title is built from the set's box text
 * ("Shorten the set name"), fits eBay's cap, and that is the ONLY thing cut:
 * no Tidy Up cut is out and nothing is left out to fit. Such a title is as
 * complete as the card's facts allow, so nobody has to check it. It is no
 * blue "cut short" stop; the Listing title tile says it with a purple note.
 */
export function titleFitsOnShortName(facts: TitleCutFacts): boolean {
  return (
    facts.shortNameUsed === true &&
    facts.fits !== false &&
    facts.tidyUp === false &&
    facts.dropped !== undefined &&
    facts.dropped.length === 0
  );
}

/**
 * NEO-609 — the `listingTitleTruncated` value a GENERATED title is stored
 * with, from the assessment it was written from: `true` while a Tidy Up cut is
 * still out (or the title came from the box and the box version left
 * something out or is over the cap), `undefined` otherwise, which in a patch
 * clears a flag the old title carried. A title that fits only because the set
 * name was shortened, with nothing left out, is not flagged (NEO-645,
 * `titleFitsOnShortName`). The one reading every writer of a generated title
 * uses (insert, Regenerate, a player link, a team removal); only an operator's
 * own typed title clears the flag without asking it.
 */
export function generatedTitleTruncatedFlag(assessment: TitleCutFacts): true | undefined {
  if (assessment.coreFits) return undefined;
  return titleFitsOnShortName(assessment) ? undefined : true;
}

/**
 * NEO-711 — why a GENERATED title waits in Tidy Up, stored beside it
 * (`cardChecklist.listingTitleCutReason`). `assessment` is
 * `assessListingTitle(inputs)` (nothing quiet); `writtenTitle` is the title the
 * caller stores. Undefined unless ALL hold:
 *
 *  - the written title is the assessment's own title;
 *  - the assessment flags it (`generatedTitleTruncatedFlag`);
 *  - it is within eBay's cap (an over-cap title is a pink stop, never released);
 *  - a whole team (`TIDY_UP_STEP_TEAM`) or the card number
 *    (`TIDY_UP_STEP_NUMBER`) is still out of it.
 *
 * `releasedBy` re-assesses the same inputs with the team, the number and both
 * made quiet (`AssessListingTitleOptions.quiet`): the title is the same either
 * way, only whether the card still waits changes.
 */
export function titleCutReasonFor(
  inputs: ListingCardInputs,
  assessment: ListingTitleAssessment,
  writtenTitle: string,
): ListingTitleCutReason | undefined {
  if (writtenTitle !== assessment.title) return undefined;
  if (generatedTitleTruncatedFlag(assessment) !== true) return undefined;
  if (writtenTitle.length > LISTING_TITLE_MAX) return undefined;
  const cut = {
    team: assessment.tidyUpSteps.includes(TIDY_UP_STEP_TEAM),
    number: assessment.tidyUpSteps.includes(TIDY_UP_STEP_NUMBER),
  };
  if (!cut.team && !cut.number) return undefined;
  const releasedWith = (quiet: NonNullable<AssessListingTitleOptions["quiet"]>) =>
    generatedTitleTruncatedFlag(assessListingTitle(inputs, { quiet })) === undefined;
  return {
    title: writtenTitle,
    cut,
    releasedBy: {
      team: releasedWith({ team: true }),
      number: releasedWith({ number: true }),
      both: releasedWith({ team: true, number: true }),
    },
  };
}

/** The two stored cut fields of a title, as one patch-ready pair. */
export type TitleCutFields = {
  listingTitleTruncated: true | undefined;
  listingTitleCutReason: ListingTitleCutReason | undefined;
};

/** A title nobody's generator wrote (or one an operator answered): both cleared. */
export const NO_TITLE_CUT: TitleCutFields = {
  listingTitleTruncated: undefined,
  listingTitleCutReason: undefined,
};

/**
 * NEO-711 — the one reading every writer of a title uses for the two stored
 * cut fields: the flag (`generatedTitleTruncatedFlag`) and its reason
 * (`titleCutReasonFor`) when `writtenTitle` is the assessment's own title,
 * both cleared otherwise (a typed title). `undefined` in a patch deletes the
 * field, so the pair goes into the same patch as the title.
 */
export function titleCutFields(
  inputs: ListingCardInputs,
  assessment: ListingTitleAssessment,
  writtenTitle: string,
): TitleCutFields {
  if (writtenTitle !== assessment.title) return NO_TITLE_CUT;
  return {
    listingTitleTruncated: generatedTitleTruncatedFlag(assessment),
    listingTitleCutReason: titleCutReasonFor(inputs, assessment, writtenTitle),
  };
}

/** NEO-711 — two stored reasons say the same thing (absent equals absent). */
export function sameTitleCutReason(
  a: ListingTitleCutReason | undefined,
  b: ListingTitleCutReason | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.title === b.title &&
    a.cut.team === b.cut.team &&
    a.cut.number === b.cut.number &&
    a.releasedBy.team === b.releasedBy.team &&
    a.releasedBy.number === b.releasedBy.number &&
    a.releasedBy.both === b.releasedBy.both
  );
}

/**
 * The row fields a NEW card is born with that `titleAttentionItems` reads,
 * from its assessment — exactly what `buildCardRowForInsert` writes when no
 * operator answer rides on the card.
 */
export function titleAttentionFieldsAtInsert(
  assessment: ListingTitleAssessment,
  cardVariation: string | undefined,
): TitleAttentionFields {
  return {
    listingTitle: assessment.title,
    ...(generatedTitleTruncatedFlag(assessment) ? { listingTitleTruncated: true } : {}),
    cardVariation: storedCardVariation(cardVariation),
  };
}

/**
 * Everything one new card's title comes to, in one call: the merged features,
 * the generator's inputs, its assessment, and the attention items the row
 * would be born with. The pre-save step's single entry point.
 */
export function assessNewCardListing(
  card: ListingCardFacts,
  set: ListingSetContext,
  names: {
    playerNames: string[];
    teamNames?: string[];
    teamSplits?: ListingTeamSplit[];
    cameoNames?: string[];
    /**
     * NEO-645, NEO-742 — the card's own name: the title carries it whenever it
     * has one (`cardSubjectName`), where the player names would go, as the
     * born row and Regenerate title it. Omitted by a caller with no name to
     * give; the assessment then reads as it always did.
     */
    cardName?: string;
    /** NEO-742 — the players' names as the card printed them (`nameOnCard`). */
    printedPlayerNames?: string[];
  },
): {
  mergedFeatures: Record<string, string>;
  inputs: ListingCardInputs;
  assessment: ListingTitleAssessment;
  items: TitleAttentionItem[];
} {
  // NEO-693 — a card that is not a row yet is titled with the chips it WILL be
  // born with, its leaf's trait defaults included (`bornCardAttributes`), so
  // the title shown before save is the one written at insert.
  // NEO-710 — and with the Print run it WILL be born with (`bornCardPrintRun`).
  const born: ListingCardFacts = {
    ...card,
    printRun: bornCardPrintRun(card.printRun, set.inheritedFeatures),
    attributes: bornCardAttributes({
      attributes: card.attributes,
      isRookie: card.isRookie,
      isRelic: card.isRelic,
      isProspect: card.isProspect,
      isManager: card.isManager,
      isVariation: card.isVariation,
      claimedChips: card.claimedChips,
      teamCard: card.teamCard,
      autoChips: card.autoChips,
      inheritedFeatures: card.baseFeatures ?? set.inheritedFeatures,
      copy: card.baseFeatures !== undefined,
    }),
  };
  const mergedFeatures = mergeCardFeatures(born, set);
  // NEO-978 — a known autograph type means AU, as `buildCardRowForInsert` saves it.
  born.attributes = withAutographChip(born.attributes, mergedFeatures.autographed);
  const inputs = listingInputsForCard(born, set, names, mergedFeatures);
  const subjectName = cardSubjectName({ cardName: names.cardName });
  if (subjectName) inputs.subjectName = subjectName;
  if (names.printedPlayerNames && names.printedPlayerNames.length > 0) {
    inputs.printedPlayerNames = names.printedPlayerNames;
  }
  const assessment = assessListingTitle(inputs);
  return {
    mergedFeatures,
    inputs,
    assessment,
    items: titleAttentionItems(titleAttentionFieldsAtInsert(assessment, card.cardVariation)),
  };
}

/**
 * NEO-535 — what a title's text leaves out of the card's facts, computed from
 * the text itself (the operator's own words included). Lives beside the
 * generator, which reads the same description; re-exported here for the Card
 * titles step.
 */
export { leftOutOfTitle };

/**
 * NEO-535 — the prefill for the "Set name in titles" box when nothing is
 * stored: the builder's own full description for this set's cards, without
 * the "Insert" / "Parallel" labels ("2026 Leaf Metal 1991 Gold Prospects
 * Autographs Prismatic Silver"). The year and maker come from the leaf's
 * features snapshot, the insert from its NB role. Never the stored box text.
 *
 * The box holds the WHOLE description, parallel included (Jason). A card on
 * a parallel leaf names that leaf: the parallel build gives every copy the
 * leaf's own NB name as its `parallelName` (NEO-321), over whatever the
 * leaf's snapshot inherited (often the "Base" a Parallel type handed down,
 * which the description leaves out). So the description is read for such a
 * card, never a blank one. `card.parallelName` is that name when the caller
 * has the row; otherwise the parallel leaf's value (`parallelLeafValue`,
 * set only on a parallel role) stands in for it.
 *
 * NEO-1099 — the year is the plain one ("2026") on a split season too. A saved
 * name is used as typed, so a "2026-27" saved from the prefill could never drop
 * its "-27".
 */
export function setDescriptionForTitles(
  set: ListingSetContext,
  card: { parallelName?: string } = {},
): string {
  const parallelName = card.parallelName?.trim() || set.parallelLeafValue?.trim() || undefined;
  return titleDescription(
    listingInputsForCard(
      { cardNumber: "", ...(parallelName ? { parallelName } : {}) },
      { ...set, listingShortName: undefined, splitSeason: undefined },
      { playerNames: [] },
    ),
  );
}

/**
 * NEO-535 — the bound on a KEPT title (`checkTitleAnswer`): a generated title
 * over eBay's cap is kept as shown, so the bound is not the cap. Generous
 * enough for any real set description plus the card's facts.
 */
export const LISTING_TITLE_KEPT_MAX = 400;

/**
 * NEO-335 — the operator's pre-save title answer, held to the same caps the
 * write paths hold (`updateCard` for the title; the aspect cap for the
 * variation the step asks to be trimmed). Returns the trimmed values, or
 * throws a message naming the card by NB's own card number.
 *
 * Shared by the commit action (refuses the whole commit before any phase
 * writes) and the chunk that writes the row (the writer caps, as the house
 * does for every internal arg that lands in a stored field).
 */
export function checkTitleAnswer(
  answer: {
    listingTitle?: string;
    listingTitleKept?: string;
    cardVariation?: string;
    cardVariationAnswered?: boolean;
  },
  where: string,
): { listingTitle?: string; listingTitleKept?: string; cardVariation?: string } {
  const out: { listingTitle?: string; listingTitleKept?: string; cardVariation?: string } = {};
  // The operator's own title is held to eBay's cap. The KEPT one is the
  // title the step SHOWED, which since NEO-535 may be over the cap (the
  // generator stops rather than cut description words): keeping it only
  // answers the first-name question, and the row is still flagged
  // `titleOverLimit` by its length. It is bounded, not capped.
  for (const field of ["listingTitle", "listingTitleKept"] as const) {
    const raw = answer[field];
    if (raw === undefined) continue;
    const title = raw.trim();
    const limit = field === "listingTitle" ? LISTING_TITLE_MAX : LISTING_TITLE_KEPT_MAX;
    if (title.length > limit) {
      throw new Error(
        `${where}: the title is ${title.length} characters; the limit is ${limit}.`,
      );
    }
    if (title) out[field] = title;
  }
  if (answer.cardVariationAnswered && answer.cardVariation !== undefined) {
    const variation = answer.cardVariation.trim();
    if (variation.length > ASPECT_VALUE_MAX) {
      throw new Error(
        `${where}: the variation is ${variation.length} characters; the limit is ${ASPECT_VALUE_MAX}.`,
      );
    }
    // Empty is no answer: clearing a variation is not what "trim it" asks.
    if (variation) out.cardVariation = variation;
  }
  return out;
}

/**
 * NEO-335 — a short name as the operator typed it, checked BEFORE it is sent:
 * the same rule both write paths apply (`normalizeListingShortName`, the
 * attributes panel's mutation and the commit's batch-level arg), read without
 * throwing so the Card titles step can say what is wrong in place.
 *
 * `value` is the trimmed short name to send (undefined when blank: nothing is
 * sent); `error` is the server's own sentence when it would be refused.
 */
export function checkShortNameAnswer(
  raw: string | undefined,
): { value?: string; error?: string } {
  if (raw === undefined) return {};
  try {
    const value = normalizeListingShortName(raw);
    return value === undefined ? {} : { value };
  } catch (e) {
    const data = (e as { data?: unknown }).data;
    return {
      error:
        typeof data === "string"
          ? data
          : `Set name in titles tops out at ${MAX_LISTING_SHORT_NAME_LENGTH} characters.`,
    };
  }
}
