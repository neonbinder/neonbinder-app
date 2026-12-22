/**
 * NEO-25: auto-derive marketplace feature values from data we already know —
 * the card's ancestor chain (sport / year / manufacturer / variant level) and
 * the card's own attribute columns — so a freshly-synced card isn't blank in
 * the features panel.
 *
 * These are DEFAULTS. Precedence when merging at card-creation time is:
 *
 *   set-level defaults  <  operator-set ancestor features (inherited)  <  card-observed facts
 *
 * i.e. an operator's explicit set-level value (selectorOptions.features) wins
 * over our derived guess, and a fact observed on the card (it carries an RC
 * attribute → Rookie Card) wins over both. Per-card operator overrides
 * (setCardFeature) continue to win over everything, unchanged.
 *
 * Feature keys mirror `EXPECTED_FEATURES` in ./expectedFeatures.ts.
 *
 * NEO-693: a card's TRAITS (RC, RELIC, SP/SSP, Reprint, Case Hit, Prospect, AU)
 * are its chips (`cardChecklist.attributes`) and nothing else. A card's
 * `features` never carries a trait key (`CARD_TRAIT_FEATURE_KEYS`); a set,
 * insert or parallel may still hold the toggle as its DEFAULT, and a new card
 * records it as a chip (`bornCardAttributes`).
 */

import { v, type Infer } from "convex/values";
import {
  CARD_TRAIT_FEATURE_KEYS,
  attributesFromNodeDefaults,
  claimedChipTokens,
} from "../lib/cardAttributes";

/**
 * NEO-569 — feature keys that are RETIRED: moved to a typed field and never
 * minted, copied or edited as a feature again. `league` became
 * `selectorOptions.leagueIds` (a set's NB leagues) and
 * `cardChecklist.leagueId` (a card's). The old sport-to-"MLB" derivation is
 * gone; every copy-down (`inheritableFeatures`, `mergeCardFeatures`) drops the
 * key, the edit doors refuse it, and only the armed `leagueBackfill.ts` reads
 * the legacy text (to resolve it once, then strip it).
 */
export const RETIRED_FEATURE_KEYS: ReadonlySet<string> = new Set(["league"]);

/**
 * eBay-standard "Era" item-specific buckets, named so the Era select
 * (NEO-73) and `eraForYear` can never drift apart.
 */
export const ERA_BUCKETS = {
  PRE_WWII: "Pre-WWII (Pre-1942)",
  POST_WWII: "Post-WWII (1942-69)",
  VINTAGE: "Vintage (1970-79)",
  MODERN: "Modern (1980-Now)",
} as const;

/** Selectable options for the Era feature (NEO-73). */
export const ERA_BUCKET_OPTIONS: ReadonlyArray<string> = Object.values(ERA_BUCKETS);

export type SetLevelFeatureInputs = {
  /** Sport-level value, e.g. "Baseball". */
  sport?: string;
  /** Year-level value, e.g. "2024" or a season like "2023-24". */
  year?: string;
  /** Manufacturer-level value, e.g. "Topps". */
  manufacturer?: string;
  /** `level` of the leaf selectorOption the card lives under. */
  leafLevel?: string;
  /**
   * Whether the leaf is an insert / a parallel, as `derivedVariantFlags`
   * (convex/variantRole.ts) reads it from the leaf's level and its variant
   * type's title. Transient: NEO-334 stopped storing these on the row.
   */
  leafIsInsert?: boolean;
  leafIsParallel?: boolean;
};

export type CardObservedInputs = {
  /**
   * NEO-693: IGNORED here. A trait is a chip; `bornCardAttributes` folds
   * `isRookie` / `isRelic` / `isProspect` into one when a card is born.
   * Kept on the type only so callers that still pass them compile.
   */
  isRookie?: boolean;
  isRelic?: boolean;
  /** NEO-591 — see `isRookie`: ignored here; born as a PROSPECT chip. */
  isProspect?: boolean;
  /**
   * NEO-345: IGNORED. A marketplace's autograph wording (BSC's, or SportLots'
   * literal "Unknown") is never a source of the autograph FORMAT — Jason:
   * "the marketplaces don't tell us which it is". Kept on the type only so
   * callers that still pass the observed wire value compile; it decides
   * nothing. The format is NB data on the leaf (`autographFormat` below).
   */
  autographType?: string;
  /**
   * NEO-345: the LEAF's `features.autographFormat` — the operator's answer,
   * once per synced insert/parallel/base node, to "how are these signed?".
   * A card carrying the AU token is born `autographed` with it; a card
   * without AU never is. Anything outside `AUTOGRAPH_FORMATS` is ignored.
   */
  autographFormat?: string;
  cardVariation?: string;
  /** Fallback when typed booleans are absent (e.g. legacy custom cards). */
  attributes?: ReadonlyArray<string>;
};

/**
 * NEO-345: the closed vocabulary of an autograph's FORMAT — the non-"None"
 * values of the `autographed` feature, and the only values a leaf's
 * `autographFormat` may hold.
 */
export const AUTOGRAPH_FORMATS = ["On Card", "Sticker/Label"] as const;
export type AutographFormat = (typeof AUTOGRAPH_FORMATS)[number];

/**
 * NEO-345: the selector levels an autograph format may be stored on — the
 * leaves cards are committed under (a base variant type, an insert, a
 * parallel). A format on a set or a brand would answer for cards it never
 * cascades to.
 */
export const AUTOGRAPH_FORMAT_LEVELS: ReadonlySet<string> = new Set([
  "variantType",
  "insert",
  "parallel",
]);

/**
 * NEO-345: feature keys that belong to ONE node and are never copied down —
 * not to a child node at its creation, and not onto a card. Jason chose to
 * ask for the autograph format per synced part (each insert, each parallel),
 * never per set, so a parallel minted under an answered insert starts
 * unanswered and is asked for its own.
 */
export const NODE_ONLY_FEATURE_KEYS: ReadonlySet<string> = new Set([
  "autographFormat",
  // NEO-710: the Print run a new card under this row takes when it brings none
  // (`bornCardPrintRun`). Never the derived `selectorOptions.printRun`.
  "defaultPrintRun",
]);

/** The largest Print run an operator can type: the bound `updateCard` puts on a card's run. */
export const MAX_DEFAULT_PRINT_RUN = 1_000_000;

/** `n` when `value` is a whole number from 1 to `MAX_DEFAULT_PRINT_RUN` written in plain digits. */
function parseDefaultPrintRun(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_DEFAULT_PRINT_RUN ? n : undefined;
}

/**
 * NEO-773 — a Card Thickness as whole points: `20`, `20pt` and `35 PT` all read
 * as that integer when it is at least 1. Anything else (empty, words, decimals,
 * 0) is `undefined`. The value is stored as plain digits; "pt" is a display unit.
 */
export function parseCardThickness(value?: string): number | undefined {
  if (value === undefined) return undefined;
  const match = /^\s*(\d+)\s*(pt)?\s*$/i.exec(value);
  if (!match) return undefined;
  const n = Number(match[1]);
  return Number.isInteger(n) && n >= 1 ? n : undefined;
}

/**
 * NEO-773 (N1) — the value a card's physical features take when nothing says
 * otherwise: what `deriveSetLevelFeatures` writes, and what the listing
 * description treats as "not worth a line".
 */
export const CARD_FEATURE_DEFAULTS = {
  cardSize: "Standard",
  cardMaterial: "Card Stock",
  cardThickness: "20",
  language: "English",
  countryOfOrigin: "USA",
} as const;

/** NEO-773 (N2) — a card thicker than this many points is described. */
const DEFAULT_CARD_THICKNESS_PT = Number(CARD_FEATURE_DEFAULTS.cardThickness);

/**
 * NEO-773 (N2) — the physical and event facts that earn a line in a card's
 * listing description, each trimmed. Absent when the fact is blank or at its
 * default.
 */
export type DescribedFeatureFacts = {
  signedBy?: string;
  countryOfOrigin?: string;
  cardSize?: string;
  cardMaterial?: string;
  /** Whole points, only when over the default (20). */
  cardThicknessPt?: number;
  language?: string;
  eventTournament?: string;
  conventionEvent?: string;
};

/**
 * NEO-773 — the wire shape of `DescribedFeatureFacts`, the one validator every
 * `returns` / arg that carries `ListingCardInputs` reuses (`previewListingTitle`,
 * `failingTitles`). Convex validates `returns` strictly, so a field the type
 * gains and this omits throws `Object contains extra field`.
 */
export const describedFeatureFactsValidator = v.object({
  signedBy: v.optional(v.string()),
  countryOfOrigin: v.optional(v.string()),
  cardSize: v.optional(v.string()),
  cardMaterial: v.optional(v.string()),
  cardThicknessPt: v.optional(v.number()),
  language: v.optional(v.string()),
  eventTournament: v.optional(v.string()),
  conventionEvent: v.optional(v.string()),
});

// The type and the validator must agree both ways, so neither can drift alone.
type _FactsFromValidator = Infer<typeof describedFeatureFactsValidator>;
const _validatorCoversType: (facts: DescribedFeatureFacts) => _FactsFromValidator = (f) => f;
const _typeCoversValidator: (facts: _FactsFromValidator) => DescribedFeatureFacts = (f) => f;
void _validatorCoversType;
void _typeCoversValidator;

/**
 * NEO-773 (N2) — Jason, 2026-12-09: "any feature that is filled in/turned on
 * and not the default value ... if thickness is >20 it belongs in description,
 * and if card size is anything other than standard." Blank values count as
 * absent. Size, material, language and country are described unless they equal
 * their default (trimmed, case-folded); thickness when over 20pt (unparseable
 * text gives none); Signed By unless it is the card's own players, which is the
 * value it is seeded with (`playerNames.join(", ")`); the two event fields when
 * filled. `undefined` when nothing qualifies.
 */
export function describedFeatureFacts(
  features: Readonly<Record<string, string | undefined>> | undefined,
  playerNames: ReadonlyArray<string> = [],
): DescribedFeatureFacts | undefined {
  if (!features) return undefined;
  const filled = (key: string): string | undefined => features[key]?.trim() || undefined;
  const differsFrom = (value: string | undefined, fallback: string): string | undefined =>
    value !== undefined && value.toLowerCase() !== fallback.trim().toLowerCase()
      ? value
      : undefined;
  const facts: DescribedFeatureFacts = {};
  const signedBy = differsFrom(filled("signedBy"), playerNames.join(", "));
  if (signedBy) facts.signedBy = signedBy;
  const country = differsFrom(filled("countryOfOrigin"), CARD_FEATURE_DEFAULTS.countryOfOrigin);
  if (country) facts.countryOfOrigin = country;
  const size = differsFrom(filled("cardSize"), CARD_FEATURE_DEFAULTS.cardSize);
  if (size) facts.cardSize = size;
  const material = differsFrom(filled("cardMaterial"), CARD_FEATURE_DEFAULTS.cardMaterial);
  if (material) facts.cardMaterial = material;
  const thickness = parseCardThickness(features.cardThickness);
  if (thickness !== undefined && thickness > DEFAULT_CARD_THICKNESS_PT) {
    facts.cardThicknessPt = thickness;
  }
  const language = differsFrom(filled("language"), CARD_FEATURE_DEFAULTS.language);
  if (language) facts.language = language;
  const event = filled("eventTournament");
  if (event) facts.eventTournament = event;
  const convention = filled("conventionEvent");
  if (convention) facts.conventionEvent = convention;
  return Object.keys(facts).length > 0 ? facts : undefined;
}

/**
 * NEO-710 — the Print run a NEW card is born with. "Default for new cards"
 * (Jason): the card keeps its own run when it brings one (a marketplace, a
 * checklist, a parallel copy's SportLots/checklist run); only a card that
 * brings none takes its row's `features.defaultPrintRun`. The one reading,
 * called by every birth path and by the pre-save title preview so the stored
 * run, the title, the description and the eBay aspect agree. A malformed
 * stored default reads as none.
 */
export function bornCardPrintRun(
  cardRun: number | undefined,
  inherited: Readonly<Record<string, string>> | undefined,
): number | undefined {
  if (cardRun !== undefined) return cardRun;
  return parseDefaultPrintRun(inherited?.defaultPrintRun);
}

/**
 * A parent's `features` as a new child (node or card) inherits them: every
 * key except `NODE_ONLY_FEATURE_KEYS` and (NEO-569) `RETIRED_FEATURE_KEYS` —
 * a sport row from the reference seed still carries `league: "MLB"`, and
 * copying it down would re-mint what the backfill strips. Every creation-time
 * copy-down spreads this instead of the parent's raw map. A fresh object;
 * never the input.
 */
export function inheritableFeatures(
  features: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const out: Record<string, string> = { ...(features ?? {}) };
  for (const key of NODE_ONLY_FEATURE_KEYS) delete out[key];
  for (const key of RETIRED_FEATURE_KEYS) delete out[key];
  return out;
}

export function isAutographFormat(value: unknown): value is AutographFormat {
  return (
    typeof value === "string" &&
    (AUTOGRAPH_FORMATS as ReadonlyArray<string>).includes(value)
  );
}

/**
 * NEO-345: does this card carry the AU (autograph) attribute token? The token
 * is NB's own attribute vocabulary (`cardChecklist.attributes`), case-folded
 * so a stored "au" from an older parse still counts.
 */
export function carriesAutographToken(
  attributes: ReadonlyArray<string> | undefined,
): boolean {
  return (attributes ?? []).some((a) => a.trim().toUpperCase() === "AU");
}

/**
 * NEO-345: the `autographed` value a card is born with, or undefined when the
 * card says nothing: the leaf's format when the card carries AU and the
 * format is a real one. AU without a format says nothing here, so the card
 * keeps what it inherited (the set-level default "None") until an operator
 * answers for its leaf.
 */
export function autographedFromFormat(
  attributes: ReadonlyArray<string> | undefined,
  autographFormat: string | undefined,
): AutographFormat | undefined {
  if (!carriesAutographToken(attributes)) return undefined;
  return isAutographFormat(autographFormat) ? autographFormat : undefined;
}

/**
 * Map a 4-digit year to eBay's standard "Era" item-specific bucket.
 * (NEO-25 product decision — eBay-standard buckets.)
 */
export function eraForYear(year: number): string {
  if (year <= 1941) return ERA_BUCKETS.PRE_WWII;
  if (year <= 1969) return ERA_BUCKETS.POST_WWII;
  if (year <= 1979) return ERA_BUCKETS.VINTAGE;
  return ERA_BUCKETS.MODERN;
}

/** Parse a leading 4-digit year out of a year/season string ("2023-24" → 2023). */
function parseYear(year: string | undefined): number | null {
  if (!year) return null;
  const m = year.match(/\d{4}/);
  if (!m) return null;
  const n = parseInt(m[0], 10);
  return n > 1000 && n < 3000 ? n : null;
}

/**
 * Features derivable from the set hierarchy alone (independent of the
 * individual card): era, vintage, season, manufacturer, cardType,
 * isReprint, autographed, cardSize, cardMaterial, language.
 */
export function deriveSetLevelFeatures(
  inputs: SetLevelFeatureInputs,
): Record<string, string> {
  const f: Record<string, string> = {};

  // NEO-569 — no League here any more: a set's leagues are NB rows
  // (`selectorOptions.leagueIds`), defaulted at set creation, never a string
  // derived from the sport's name.

  // Era + Vintage — from the 4-digit year.
  const yearNum = parseYear(inputs.year);
  if (yearNum !== null) {
    f.era = eraForYear(yearNum);
    f.vintage = eraForYear(yearNum) !== ERA_BUCKETS.MODERN ? "true" : "false";
  }

  // Season — eBay's Season aspect is usually just the Year label verbatim;
  // an operator overrides it for split-year sports (e.g. year "2021" but
  // season "2020-21"). Mirrors whatever string the year node carries, valid
  // 4-digit year or not.
  if (inputs.year) f.season = inputs.year;

  // Manufacturer — straight from the ancestor row.
  const mfr = inputs.manufacturer?.trim();
  if (mfr) f.manufacturer = mfr;

  // Card Type — from the leaf variant level.
  if (inputs.leafLevel === "parallel" || inputs.leafIsParallel) {
    f.cardType = "Parallel";
  } else if (inputs.leafLevel === "insert" || inputs.leafIsInsert) {
    f.cardType = "Insert";
  } else if (inputs.leafLevel === "variantType") {
    f.cardType = "Base";
    // Parallel/Variety — a base card (no insert/parallel) has no special
    // variant, so default it to "Base" too. Inserts/Parallels intentionally
    // do NOT get a generic "Insert"/"Parallel" default here — their real
    // parallel name (e.g. "Gold Refractor") comes from the card's own
    // observed cardVariation (deriveCardObservedFeatures), which is
    // specific harvest data a generic string would only misrepresent.
    f.parallelName = "Base";
  }

  // Reprint — default false; our pipeline has no reprint signal yet, and an
  // operator can flip it per-set/per-card.
  f.isReprint = "false";

  // Autographed — default "None"; most cards are not autographed. An AU card
  // takes its leaf's `autographFormat` (NEO-345), and an operator can flip it
  // per-set/per-card. Never a marketplace's wording.
  f.autographed = "None";

  // Card Size / Material / Thickness / Language / Country of Origin —
  // default to the overwhelming majority case for the sports cards NB
  // catalogs today; an operator flips these per-set for the rare oddball
  // (minis, acetate/metal parallels, a foreign-language or foreign-printed
  // release), same "default the common case, override the exception"
  // pattern as isReprint/autographed above. Country of Origin has no other
  // signal to derive from yet (no manufacturer->country mapping is reliable
  // enough to encode) — "USA" is the fallback until a better source exists.
  f.cardSize = CARD_FEATURE_DEFAULTS.cardSize;
  f.cardMaterial = CARD_FEATURE_DEFAULTS.cardMaterial;
  f.cardThickness = CARD_FEATURE_DEFAULTS.cardThickness;
  f.language = CARD_FEATURE_DEFAULTS.language;
  f.countryOfOrigin = CARD_FEATURE_DEFAULTS.countryOfOrigin;

  return f;
}

const LEVEL_HEURISTIC_KEYS: Partial<Record<string, string[]>> = {
  // NEO-569 — `sport: ["league"]` retired; a sport row derives nothing.
  year: ["era", "vintage", "season"],
  manufacturer: ["manufacturer"],
  // variantType (Base) also gets a "Base" parallelName default — see
  // deriveSetLevelFeatures. insert/parallel intentionally do NOT list
  // parallelName: deriveSetLevelFeatures never sets it for those levels
  // (their real value is card-observed, not a node-level default).
  variantType: ["cardType", "parallelName"],
  insert: ["cardType"],
  parallel: ["cardType"],
  setName: [
    "isReprint",
    "autographed",
    "cardSize",
    "cardMaterial",
    "cardThickness",
    "language",
    "countryOfOrigin",
  ],
};

/**
 * Own-level heuristic contribution for a single selectorOptions node, keyed
 * by the node's OWN level/value — never an ancestor or descendant. Callers
 * merge this on top of the immediate parent's `features` (copy-down) to
 * produce the new row's complete resolved snapshot, once, at creation time
 * (NEO-71-74: write-once feature snapshots — see convex/selectorOptions.ts).
 *
 * `deriveSetLevelFeatures` unconditionally returns `isReprint: "false"`,
 * `autographed: "None"`, `cardSize: "Standard"`, `cardMaterial: "Card Stock"`,
 * `cardThickness: "20"`, `language: "English"`, and
 * `countryOfOrigin: "USA"` on every call regardless of input, so a naive
 * per-level reuse would leak them onto every level — `LEVEL_HEURISTIC_KEYS`
 * filters each level down to only the key(s) it actually owns.
 */
export function deriveOwnLevelFeatures(
  level: string,
  value: string,
  /** `derivedVariantFlags(level, parentVariantType)`; never a stored field. */
  flags?: { isInsert?: boolean; isParallel?: boolean },
): Record<string, string> {
  const keys = LEVEL_HEURISTIC_KEYS[level];
  if (!keys) return {};
  const full = deriveSetLevelFeatures({
    sport: level === "sport" ? value : undefined,
    year: level === "year" ? value : undefined,
    manufacturer: level === "manufacturer" ? value : undefined,
    leafLevel: level,
    leafIsInsert: flags?.isInsert,
    leafIsParallel: flags?.isParallel,
  });
  const picked: Record<string, string> = {};
  for (const key of keys) {
    if (full[key] !== undefined) picked[key] = full[key];
  }
  return picked;
}

/**
 * Features observed on the specific card. These reflect what the BSC/SL
 * adapter actually saw and win over inherited set-level values. NEO-693: never
 * a trait key (`CARD_TRAIT_FEATURE_KEYS`); those are chips.
 */
export function deriveCardObservedFeatures(
  card: CardObservedInputs,
): Record<string, string> {
  const f: Record<string, string> = {};
  const attrs = card.attributes ?? [];
  // NEO-693: no trait key (RC, RELIC, SP/SSP, Prospect) is emitted: the chips
  // are the record. Only the autograph FORMAT and the parallel name remain.
  // NEO-345: an autograph's FORMAT is NB data, never a marketplace's guess.
  // The card's AU token says it IS signed; the leaf's `autographFormat` (the
  // operator's answer) says how. `card.autographType` is deliberately not
  // read: SportLots only ever says "Unknown", and that used to be turned into
  // "On Card" — a guess presented as a fact. `signedBy` is seeded by the
  // writer (cardRowCreate / applyBscAttributeFill) from the card's players,
  // the same "just became non-None" rule `setCardFeature` applies.
  const autographed = autographedFromFormat(attrs, card.autographFormat);
  if (autographed) f.autographed = autographed;
  if (card.cardVariation && card.cardVariation.trim()) {
    f.parallelName = card.cardVariation.trim();
  }
  return f;
}

/**
 * Gap-fill helper for the one-time backfill of existing rows: compute every
 * auto-derivable feature, then let the card's EXISTING values win (so operator
 * overrides and already-derived keys are never clobbered).
 */
export function deriveBackfillFeatures(
  setInputs: SetLevelFeatureInputs,
  cardInputs: CardObservedInputs,
  existing: Record<string, string> | undefined,
): Record<string, string> {
  return stripCardTraitFeatures({
    ...deriveSetLevelFeatures(setInputs),
    ...deriveCardObservedFeatures(cardInputs),
    ...(existing ?? {}),
  });
}

/**
 * NEO-693 — a card's `features` without the keys that used to carry its
 * traits (`CARD_TRAIT_FEATURE_KEYS`). A card inherits its leaf's feature
 * snapshot, and a leaf may hold a trait as a default; the card records that as
 * a chip instead, so the key never rides onto the card. A fresh object; never
 * the input.
 */
export function stripCardTraitFeatures(
  features: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const out: Record<string, string> = { ...(features ?? {}) };
  for (const key of CARD_TRAIT_FEATURE_KEYS) delete out[key];
  return out;
}

/**
 * NEO-743 — is a card a team card by its shape: no players on it and some
 * team. The one rule `linkableOf` (`parallelChecklistBuild.ts`) reads for
 * `isTeamCard`. `players` is the linked players' printed names, the pending
 * player names and the player ids; `teams` is `teamOnCardIds` and the pending
 * team names (only the lengths are read).
 */
export function isTeamCardShape(args: {
  players: ReadonlyArray<unknown> | null | undefined;
  teams: ReadonlyArray<unknown> | null | undefined;
}): boolean {
  const hasPlayers = (args.players?.length ?? 0) > 0;
  const hasTeams = (args.teams?.length ?? 0) > 0;
  return !hasPlayers && hasTeams;
}

/**
 * NEO-693 — the chips a NEW card is born with: what it arrives with, the
 * traits its typed flags state (`isRookie` -> RC, `isRelic` -> RELIC,
 * `isProspect` -> PROSPECT), VAR for a checklist variation row, and the trait
 * defaults its leaf holds (`attributesFromNodeDefaults`: a short-print insert,
 * a Reprint set). One reading, shared by every creation path, so the title
 * built beside it and the chips stored agree.
 *
 * A parallel COPY (`copy: true`) keeps its source card's chips only; the leaf's
 * defaults were already applied to the source. Case-insensitive de-dupe, the
 * card's own order first.
 */
export function bornCardAttributes(args: {
  attributes?: ReadonlyArray<string> | null;
  isRookie?: boolean;
  isRelic?: boolean;
  isProspect?: boolean;
  /** NEO-715 — a checklist manager row: born with the MGR chip. */
  isManager?: boolean;
  /** A checklist variation row: born with the VAR chip (name may be empty). */
  isVariation?: boolean;
  inheritedFeatures?: Readonly<Record<string, string>> | null;
  copy?: boolean;
  /** NEO-743 — the card is a team card by shape (`isTeamCardShape`): adds TC. */
  teamCard?: boolean;
  /**
   * NEO-923 — the chips the card gets by itself from what it is
   * (`autoCardChips`: TC for a team card by its name, STAD for a stadium). Added
   * beside `teamCard`: a new card's TC is the shape OR the name rule.
   */
  autoChips?: ReadonlyArray<string> | null;
  /**
   * NEO-743 — chips a source claims for the card (a checklist's "LL", "CL",
   * ...). Each is upper-cased and de-duped against the chips already there.
   */
  claimedChips?: ReadonlyArray<string> | null;
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const token = raw.trim();
    if (!token) return;
    const key = token.toUpperCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(token);
  };
  for (const token of args.attributes ?? []) add(token);
  if (args.isRookie) add("RC");
  if (args.isRelic) add("RELIC");
  if (args.isProspect) add("PROSPECT");
  if (args.isManager) add("MGR");
  if (args.isVariation) add("VAR");
  if (!args.copy) {
    for (const token of attributesFromNodeDefaults(args.inheritedFeatures)) add(token);
  }
  if (args.teamCard) add("TC");
  for (const token of args.autoChips ?? []) add(token);
  // NEO-743 / NEO-915 — only a card-type chip or a tag a name's end can hold is
  // a claim (`claimedChipTokens`); anything else a caller sends is dropped
  // here, whatever the door that sent it checked.
  for (const token of claimedChipTokens(args.claimedChips).tokens) add(token);
  return out;
}

/**
 * NEO-773 — what a typed or pasted value is saved as, before it is validated:
 * a Card Thickness written "35pt" or "35 pt" is saved as "35" (Jason,
 * 2026-12-09: a pasted "35pt" is accepted and saved as 35). A value that does
 * not read as a thickness ("0", "abc", "2.5") passes through unchanged so
 * `validateFeatureValue` refuses it. Every other key passes through. Called
 * first by `applyFeatureEdit`, for a value that is not a clear.
 */
export function normalizeFeatureValue(key: string, value: string): string {
  if (key !== "cardThickness") return value;
  const points = parseCardThickness(value);
  return points === undefined ? value : String(points);
}

/**
 * Server-side guard for the constrained select-type features (NEO-72/73):
 * rejects an era write that doesn't match the fixed bucket set, in case a
 * caller bypasses the `<select>` UI. No-op for every other feature key.
 *
 * NEO-569: "league" is not a feature any more (see `RETIRED_FEATURE_KEYS`);
 * the doors refuse the key before this guard is reached.
 */
export function validateFeatureValue(key: string, value: string): void {
  if (key === "era" && !ERA_BUCKET_OPTIONS.includes(value)) {
    throw new Error(`Invalid era value: ${value}`);
  }
  if (key === "totalCardCount" && value !== "" && !/^\d+$/.test(value)) {
    throw new Error(`Invalid totalCardCount value: ${value}`);
  }
  // NEO-710: a row's default Print run is a whole number, 1 to 1,000,000 (the
  // bound `updateCard` puts on a card's run). (A clear, "", never reaches this
  // guard; see `applyFeatureEdit` in selectorOptions.ts.)
  if (key === "defaultPrintRun" && parseDefaultPrintRun(value) === undefined) {
    throw new Error(`Invalid defaultPrintRun value: ${value}`);
  }
  // NEO-773: Card Thickness is a whole number of points in plain digits, at
  // least 1 ("pt" is the display unit, never part of the stored value). (A
  // clear, "", never reaches this guard; see `applyFeatureEdit`.)
  if (
    key === "cardThickness" &&
    (!/^\d+$/.test(value) || parseCardThickness(value) === undefined)
  ) {
    throw new Error(`Invalid cardThickness value: ${value}`);
  }
  // NEO-345: a leaf's autograph format is a closed vocabulary — the cascade
  // writes it into `features.autographed`, whose own options are exactly
  // these plus "None". (A clear, "", never reaches this guard; see
  // `applyFeatureEdit` in selectorOptions.ts.)
  if (key === "autographFormat" && !isAutographFormat(value)) {
    throw new Error(`Invalid autographFormat value: ${value}`);
  }
}
