/**
 * NEO-773 — "Copy to Cards": the pure rules behind the attributes panel's
 * button (Jason: "We should update the attribute panel to add a button that
 * says "Copy to Cards" that copies all attributes to cards.").
 *
 * No `ctx`, no env: the run (`convex/cardFeaturesResolve.ts`) reads the rows and
 * writes the patches, and this module only answers two questions.
 *
 *   - which attributes does the button copy (`resolvedCardKeys`), and
 *   - what does one card become (`resolvedCardPatch`).
 *
 * ## Replace, not fill (Jason, 2026-12-09)
 *
 * A value the row holds REPLACES the card's own. A value the row does not hold
 * leaves the card alone.
 *
 *   - Plain attributes (Era, Season, Autographed, Card Thickness, …): the
 *     row's stored value is written onto the card's `features`, as stored.
 *   - Trait toggles (Short Print, Reprint, Case Hit, Prospect, Relic): a card's
 *     traits are its chips (NEO-693), never a feature. A toggle the row holds
 *     "on" puts the chip on the card (the chip `attributesFromNodeDefaults`
 *     gives a new card); one it holds "off" takes the chip off.
 *   - The row's default Print run overwrites the card's `printRun`, on the
 *     rows cards hang from only.
 *
 * Never copied: the keys that live on one node (`NODE_ONLY_FEATURE_KEYS`: the
 * Autograph format and the default Print run itself), the retired ones, the
 * trait keys as `features`, and the card-only Signed By.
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

/**
 * The levels cards hang from (`CARD_BEARING_LEVELS`, convex/cardCounts.ts; not
 * imported: that module carries the count ledger). The default Print run is
 * copied from these rows only.
 */
const CARD_BEARING_LEVELS: ReadonlySet<string> = new Set(["variantType", "insert", "parallel"]);

/** The panel's own applicability test for a feature, minus what Copy to Cards never copies. */
function panelShows(feature: (typeof EXPECTED_FEATURES)[number], sport: string | undefined): boolean {
  // The panel is the set-level view of the list (`hiddenAtLevels: ["set"]`).
  if (feature.hiddenAtLevels?.includes("set")) return false;
  if (!feature.applicableSports) return true;
  if (!sport) return true;
  return feature.applicableSports.includes(sport);
}

/**
 * The plain feature keys Copy to Cards copies: what the attributes panel shows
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

/** What the row holds, ready to lay over cards. */
export type CardResolutionSource = {
  /** The plain keys the row holds, values as stored. */
  features: Record<string, string>;
  /** The trait toggles the row holds, values as stored. */
  traits: Record<string, string>;
  /** The row's default Print run, on a row cards hang from; else absent. */
  printRun?: number;
};

/** What the source row looks like to this module. */
export type UpdateCardsRow = {
  level: string;
  features?: Readonly<Record<string, string>>;
};

/**
 * What `row` holds of the attributes Copy to Cards copies. A key counts as held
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
  return {
    features: held(resolvedCardKeys({ level: row.level, sport })),
    traits: held(resolvedTraitKeys({ level: row.level, sport })),
    ...(printRun !== undefined ? { printRun } : {}),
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
 * What one card becomes under `source`, or `null` when it already matches (an
 * "already matched" card is counted and never written).
 *
 * `autographFormat` is the card's own row's Autograph format (the leaf's
 * `features.autographFormat`): a card carrying AU whose row names a real
 * format keeps its `autographed`, the one that format gave it
 * (`autographedFromFormat`, NEO-345).
 *
 * Values are copied as stored, with no `validateFeatureValue`: a row still
 * holding an old value (a Card Thickness written "20pt") copies as it is.
 */
export function resolvedCardPatch(
  card: UpdateCardsCard,
  source: CardResolutionSource,
  autographFormat?: string,
): ResolvedCardPatch | null {
  const patch: ResolvedCardPatch = {};

  const features: Record<string, string> = { ...(card.features ?? {}) };
  let featuresChanged = false;
  for (const [key, value] of Object.entries(source.features)) {
    if (key === "autographed" && autographedFromFormat(card.attributes, autographFormat) !== undefined) {
      continue;
    }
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
  if (JSON.stringify(attributes) !== JSON.stringify(before)) patch.attributes = attributes;

  if (source.printRun !== undefined && card.printRun !== source.printRun) {
    patch.printRun = source.printRun;
  }

  return Object.keys(patch).length === 0 ? null : patch;
}

/**
 * The row beneath's `features` after the same copy (rows below follow too,
 * Jason 2026-12-09): the held plain keys and trait toggles laid over its own
 * features, so a card added there later matches. `null` when it already
 * matches. Never the row's node-only keys (its own Autograph format, its own
 * default Print run), which `source` never holds.
 */
export function copyToRowFeatures(
  rowFeatures: Readonly<Record<string, string>> | undefined,
  source: CardResolutionSource,
): Record<string, string> | null {
  const next: Record<string, string> = { ...(rowFeatures ?? {}) };
  let changed = false;
  for (const [key, value] of [...Object.entries(source.features), ...Object.entries(source.traits)]) {
    if (next[key] !== value) {
      next[key] = value;
      changed = true;
    }
  }
  return changed ? next : null;
}
