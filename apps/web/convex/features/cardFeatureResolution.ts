/**
 * NEO-773 — "Update Cards": the pure rules behind the attributes panel's
 * button. Jason, 2026-12-09: "What we really need to do is just trigger
 * re-evaluation of all of the attributes on all of the cards under whatever we
 * have set"; "copy does not copy values down but rather retriggers attribute
 * resolution on all cards below it"; "if the Insert level set 20 but the
 * specific insert variant set it to 130 then the card should resolve to 130".
 *
 * No `ctx`, no env: the run (`convex/cardFeaturesResolve.ts`) reads the rows and
 * writes the patches, and this module only answers two questions.
 *
 *   - which attributes does a card re-evaluate (`resolvedCardKeys`,
 *     `resolvedTraitKeys`), and
 *   - what does one card become under the row it hangs from
 *     (`cardResolutionSource`, `resolvedCardPatch`).
 *
 * ## Each card resolves from its own row
 *
 * A row's `features` is its resolved snapshot (a row below follows an edit
 * above it unless it set its own, `setSelectorOptionFeature`), so the nearest
 * row that set a value is the card's own row's value. The row the operator
 * pressed the button on only sets which cards are re-checked; it is never the
 * source.
 *
 * A value the card's row holds REPLACES the card's own. A value the row does
 * not hold leaves the card alone.
 *
 *   - Plain attributes (Era, Season, Card Thickness, …): the row's stored value
 *     is written onto the card's `features`, as stored.
 *   - Autographed: a row's On Card or Sticker/Label is written with the AU chip
 *     (NEO-978: a known type means the card is signed). Where the row holds none
 *     or "None", a signed card takes the row's Autograph format, else keeps the
 *     type it has; "None" never replaces a known type.
 *   - Trait toggles (Short Print, Reprint, Case Hit, Prospect, Relic): a card's
 *     traits are its chips (NEO-693), never a feature. A toggle the row holds
 *     "on" puts the chip on the card (the chip `attributesFromNodeDefaults`
 *     gives a new card); one it holds "off" takes the chip off.
 *   - The row's default Print run overwrites the card's `printRun`.
 *
 * Never re-evaluated: the keys that live on one node (`NODE_ONLY_FEATURE_KEYS`:
 * the Autograph format and the default Print run themselves), the retired ones,
 * the trait keys as `features`, Total Card Count, and the card-only Signed By.
 */

import {
  CARD_TRAIT_FEATURE_KEYS,
  attributesFromNodeDefaults,
  withoutAttribute,
} from "../lib/cardAttributes";
import { EXPECTED_FEATURES } from "./expectedFeatures";
import {
  NODE_ONLY_FEATURE_KEYS,
  RETIRED_FEATURE_KEYS,
  autographedFromFormat,
  bornCardPrintRun,
} from "./deriveCardFeatures";
import { isAutographFormat, withAutographChip } from "../lib/autographRule";

/**
 * The levels cards hang from (`CARD_BEARING_LEVELS`, convex/cardCounts.ts; not
 * imported: that module carries the count ledger). The default Print run is
 * read from these rows only.
 */
const CARD_BEARING_LEVELS: ReadonlySet<string> = new Set(["variantType", "insert", "parallel"]);

/** The panel's own applicability test for a feature, minus what Update Cards never re-evaluates. */
function panelShows(feature: (typeof EXPECTED_FEATURES)[number], sport: string | undefined): boolean {
  // The panel is the set-level view of the list (`hiddenAtLevels: ["set"]`).
  if (feature.hiddenAtLevels?.includes("set")) return false;
  if (!feature.applicableSports) return true;
  if (!sport) return true;
  return feature.applicableSports.includes(sport);
}

/**
 * The plain feature keys Update Cards re-evaluates: what the attributes panel shows
 * for the row (`SetAttributesPanel`'s `applicable`), without the node-only,
 * retired and trait keys. Today: era, vintage, season, releaseDate,
 * autographed, countryOfOrigin, cardSize, cardMaterial,
 * cardThickness, language, eventTournament, conventionEvent.
 *
 * `level` is the row's level; the panel shows the same list at every level, so
 * it decides nothing today and is carried so the panel and the run ask one
 * question in one shape.
 */
export function resolvedCardKeys(args: { level: string; sport?: string }): string[] {
  return EXPECTED_FEATURES.filter(
    (feature) =>
      panelShows(feature, args.sport) &&
      feature.key !== "totalCardCount" &&
      !NODE_ONLY_FEATURE_KEYS.has(feature.key) &&
      !RETIRED_FEATURE_KEYS.has(feature.key) &&
      !CARD_TRAIT_FEATURE_KEYS.includes(feature.key),
  ).map((feature) => feature.key);
}

/**
 * The trait toggle keys the panel shows for the row (shortPrint, isReprint,
 * isCaseHit, isProspect, isRelic). Each is a chip on a card.
 */
export function resolvedTraitKeys(args: { level: string; sport?: string }): string[] {
  return EXPECTED_FEATURES.filter(
    (feature) => panelShows(feature, args.sport) && CARD_TRAIT_FEATURE_KEYS.includes(feature.key),
  ).map((feature) => feature.key);
}

/** The chips each trait toggle stands for; "off" removes every one of them. */
const TRAIT_CHIPS: Readonly<Record<string, ReadonlyArray<string>>> = {
  shortPrint: ["SP", "SSP"],
  isReprint: ["REPRINT"],
  isCaseHit: ["CASEHIT"],
  isProspect: ["PROSPECT"],
  isRelic: ["RELIC"],
};

/** The stored value that reads "off" for a trait toggle (the panel writes these). */
function traitOffValue(key: string): string {
  return key === "shortPrint" ? "None" : "false";
}

/** What a card's own row holds, ready to lay over the cards on it. */
export type CardResolutionSource = {
  /** The plain keys the row holds, values as stored. */
  features: Record<string, string>;
  /** The trait toggles the row holds, values as stored. */
  traits: Record<string, string>;
  /** The row's default Print run, on a row cards hang from; else absent. */
  printRun?: number;
  /**
   * The row's own Autograph format (`features.autographFormat`, a node-only
   * key), which an AU card under it takes for `autographed` when the row's own
   * value is absent or "None".
   */
  autographFormat?: string;
};

/** What the source row looks like to this module. */
export type UpdateCardsRow = {
  level: string;
  features?: Readonly<Record<string, string>>;
};

/**
 * What `row` holds of the attributes Update Cards re-evaluates. A key counts as held
 * when the row stores a non-empty value for it (an empty value is how the panel
 * reads "not set"). The default Print run is read the way a new card reads it
 * (`bornCardPrintRun`).
 */
export function cardResolutionSource(row: UpdateCardsRow, sport?: string): CardResolutionSource {
  const held = (keys: string[]): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const key of keys) {
      const value = row.features?.[key];
      if (value !== undefined && value !== "") out[key] = value;
    }
    return out;
  };
  const printRun = CARD_BEARING_LEVELS.has(row.level)
    ? bornCardPrintRun(undefined, row.features)
    : undefined;
  const autographFormat = row.features?.autographFormat;
  return {
    features: held(resolvedCardKeys({ level: row.level, sport })),
    traits: held(resolvedTraitKeys({ level: row.level, sport })),
    ...(printRun !== undefined ? { printRun } : {}),
    ...(autographFormat !== undefined ? { autographFormat } : {}),
  };
}

/** The card fields this module reads. */
export type UpdateCardsCard = {
  features?: Readonly<Record<string, string>>;
  attributes?: ReadonlyArray<string>;
  printRun?: number;
};

/** The fields to write on a card; absent = leave as it is. */
export type ResolvedCardPatch = {
  features?: Record<string, string>;
  attributes?: string[];
  printRun?: number;
};

/**
 * The card's chips after one trait toggle: "on" adds the chip a new card would
 * get (`attributesFromNodeDefaults`) and, for Short Print, takes the other
 * short print chip off; "off" takes the toggle's chips off; any other stored
 * value leaves the chips alone.
 */
function chipsAfterToggle(attrs: string[], key: string, value: string): string[] {
  const chips = TRAIT_CHIPS[key] ?? [];
  const onTokens = attributesFromNodeDefaults({ [key]: value });
  if (onTokens.length > 0) {
    let next = attrs;
    for (const chip of chips) {
      if (!onTokens.includes(chip)) next = withoutAttribute(next, chip);
    }
    for (const token of onTokens) {
      if (!next.some((a) => a.trim().toUpperCase() === token)) next = [...next, token];
    }
    return next;
  }
  if (value === traitOffValue(key)) {
    let next = attrs;
    for (const chip of chips) next = withoutAttribute(next, chip);
    return next;
  }
  return attrs;
}

/**
 * What one card becomes under `source` (its own row), or `null` when it already
 * matches (an "already matched" card is counted and never written).
 *
 * Autographed: the row's value when it is a known type. Otherwise a signed card
 * (AU, or a known type of its own) takes the row's Autograph format, else keeps
 * the known type it has; the row's "None" lands only where neither says anything
 * (NEO-978). A card that ends with a known type ends with the AU chip.
 *
 * Values are written as stored, with no `validateFeatureValue`: a row still
 * holding an old value (a Card Thickness written "20pt") is applied as it is.
 */
export function resolvedCardPatch(
  card: UpdateCardsCard,
  source: CardResolutionSource,
): ResolvedCardPatch | null {
  const patch: ResolvedCardPatch = {};

  const features: Record<string, string> = { ...(card.features ?? {}) };
  let featuresChanged = false;
  const wanted: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(source.features)) {
    if (key === "autographed") continue;
    wanted.push([key, value]);
  }
  const ownType = card.features?.autographed;
  let autographed: string | undefined = source.features.autographed;
  if (!isAutographFormat(autographed)) {
    autographed =
      autographedFromFormat(withAutographChip(card.attributes, ownType), source.autographFormat) ??
      (isAutographFormat(ownType) ? ownType : autographed);
  }
  if (autographed !== undefined) wanted.push(["autographed", autographed]);
  for (const [key, value] of wanted) {
    if (features[key] !== value) {
      features[key] = value;
      featuresChanged = true;
    }
  }
  if (featuresChanged) patch.features = features;

  const before = [...(card.attributes ?? [])];
  let attributes = before;
  for (const [key, value] of Object.entries(source.traits)) {
    attributes = chipsAfterToggle(attributes, key, value);
  }
  attributes = withAutographChip(attributes, features.autographed);
  if (JSON.stringify(attributes) !== JSON.stringify(before)) patch.attributes = attributes;

  if (source.printRun !== undefined && card.printRun !== source.printRun) {
    patch.printRun = source.printRun;
  }

  return Object.keys(patch).length === 0 ? null : patch;
}
