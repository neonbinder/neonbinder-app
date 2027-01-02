/**
 * NEO-693 — a card's chips (`cardChecklist.attributes`) are the one record of
 * its traits. This module is the one reading of them, shared by the server
 * (listing inputs, titles, descriptions, eBay, catalogue) and the browser
 * (badges, search, the drawer).
 *
 * Pure: no env reads, no Convex imports, no marketplace values. It lives in
 * `convex/lib/` so both sides can import it (see `bscAttributeTokens.ts`).
 *
 * `features` appears here only for the one thing that is NOT a chip: an
 * autograph's FORMAT (`features.autographed`, "On Card" / "Sticker/Label").
 * The format is meaningful only while the `AU` chip is on.
 */

import { CODE_NAME_TAGS } from "../../lib/cards/staff-code-tokens";
import { isBareSerialToken, printRunFromToken } from "./bscAttributeTokens";

/** A chip token and the text shown for it. */
export type AttributeToken = {
  token: string;
  /** What the chip reads on screen, in the title tail and in aria-labels. */
  shown: string;
  /** The longer form a description line leads with, where there is one. */
  long?: string;
};

/**
 * Every token NB reads, in display order. `shown` is the chip's text;
 * `long` is the description's wording for the tokens that carry detail or
 * only a presence (VAR, ERR, UER, EXCH, FY).
 *
 * NEO-915: the thirteen card-type chips (`CARD_TYPE_CHIPS`) are NOT here. They
 * are starting tags (`STARTING_TAGS`): an admin edits their chip and name on
 * the Tags page, so the code no longer claims them (`isCodeAttributeToken`).
 */
export const ATTRIBUTE_TOKENS: ReadonlyArray<AttributeToken> = [
  { token: "RC", shown: "RC" },
  { token: "AU", shown: "AU" },
  { token: "RELIC", shown: "RELIC" },
  { token: "SP", shown: "SP" },
  { token: "SSP", shown: "SSP" },
  { token: "NUM", shown: "NUM" },
  { token: "REPRINT", shown: "Reprint" },
  { token: "CASEHIT", shown: "Case Hit" },
  { token: "PROSPECT", shown: "Prospect" },
  // NEO-743 — MGR is shown text only: its title behaviour is unchanged.
  { token: "MGR", shown: "MGR" },
  { token: "VAR", shown: "VAR", long: "Variation" },
  { token: "ERR", shown: "ERR", long: "Error card" },
  { token: "UER", shown: "UER", long: "Uncorrected error" },
  { token: "EXCH", shown: "EXCH", long: "Exchange card" },
  { token: "FY", shown: "FY", long: "First Year" },
];

const TOKEN_BY_UPPER: ReadonlyMap<string, AttributeToken> = new Map(
  ATTRIBUTE_TOKENS.map((t) => [t.token, t]),
);

/**
 * NEO-743 / NEO-915 — the thirteen card-type chips a smart-binder rule can pick
 * and the collector's "Card type" line names, with today's words. They are also
 * the starting tags' chips and names (`STARTING_TAGS`); this table is the
 * collector-facing and binder-rule reading, which stays as it is whatever an
 * admin does to the tags (Jason: the collection keeps the fixed 13). `shown` is
 * the text the chip prints; `long` is the card-type word.
 */
export const CARD_TYPE_CHIPS: ReadonlyArray<{ token: string; shown: string; long: string }> = [
  { token: "TC", shown: "TC", long: "Team Card" },
  { token: "CL", shown: "CL", long: "Checklist" },
  { token: "LL", shown: "LL", long: "League Leaders" },
  { token: "AS", shown: "AS", long: "All-Star" },
  { token: "HL", shown: "HL", long: "Highlight" },
  { token: "RB", shown: "RB", long: "Record Breaker" },
  { token: "PS", shown: "PS", long: "Postseason" },
  { token: "AW", shown: "AW", long: "Award Winner" },
  { token: "CO", shown: "CO", long: "Coach" },
  { token: "DP", shown: "DP", long: "Draft Pick" },
  { token: "IR", shown: "IR", long: "Instant Replay" },
  { token: "PB", shown: "PB", long: "Pro Bowl" },
  { token: "1ST", shown: "1st", long: "First Card" },
];

const CARD_TYPE_BY_UPPER: ReadonlyMap<string, (typeof CARD_TYPE_CHIPS)[number]> = new Map(
  CARD_TYPE_CHIPS.map((t) => [t.token, t]),
);

/**
 * The text a chip is shown with; an unknown token is shown as written. A
 * card-type chip's token reads as its own shown text ("1ST" is "1st"), which is
 * what a named tag's description line says: "First Card (1st)."
 */
export function attributeShownText(token: string): string {
  const upper = token.trim().toUpperCase();
  return TOKEN_BY_UPPER.get(upper)?.shown ?? CARD_TYPE_BY_UPPER.get(upper)?.shown ?? token;
}

/** The description's long form for a token, when it has one. */
export function attributeLongForm(token: string): string | undefined {
  return TOKEN_BY_UPPER.get(token.trim().toUpperCase())?.long;
}

/**
 * NEO-915 — the collector-facing word for a card-type chip ("LL" is "League
 * Leaders"), or undefined for any other token. The fixed 13 with today's words
 * (the collection's "Card type" line, the smart-binder rule picker): it never
 * reads the Tags list.
 */
export function cardTypeLongForm(token: string): string | undefined {
  return CARD_TYPE_BY_UPPER.get(token.trim().toUpperCase())?.long;
}

/**
 * NEO-915 — is `text` the text of a chip NeonBinder already prints itself (a
 * built-in, such as SP, AU, AUTO or #'d)? Compared ignoring case. A chip an admin
 * types is refused when it is one (`normalizeTagChip`): those are read straight
 * off the stored list (the manager role, career gaps, the autograph format), so
 * an alias would half work. RC is the one exception and is handled by the caller
 * (it keeps its alias). Covers every token the code table owns
 * (`isCodeAttributeToken`: the listed tokens, `UNMATCHED-*`, `SN<n>`, `1/1`, the
 * bare serial number), each chip's shown text, and AUTO and #'d, which the title
 * prints for the autograph and numbered traits. It does NOT cover every print
 * run: a print-run text such as "/99" passes, because the code table does not
 * own it.
 */
export function isBuiltInChipText(text: string): boolean {
  const upper = text.trim().toUpperCase();
  return (
    isCodeAttributeToken(text) ||
    upper === "AUTO" ||
    upper === "#'D" ||
    ATTRIBUTE_TOKENS.some((t) => t.shown.toUpperCase() === upper)
  );
}

/**
 * NEO-743 — the card-type chips a source can CLAIM for a card (a checklist
 * prints "LL", "CL", ...), a smart-binder rule can pick and the collector's
 * "Card type" line names. `lib/checklists/parse-published-checklist.ts` keeps
 * its own copy (the client does not import a server module).
 */
export const CARD_TYPE_CHIP_TOKENS: ReadonlyArray<string> = CARD_TYPE_CHIPS.map((t) => t.token);

/**
 * NEO-743 (Jason, 2026-12-08: "plus RC, so ROO → Rookie Card works everywhere
 * RC does") — the chips an OLD `{kind: "chip"}` row may name: the card-type
 * chips and RC (`readTagMeaning` reads such a row). A source cannot CLAIM RC this
 * way (`claimedChipTokens` stays on `CARD_TYPE_CHIP_TOKENS`: a checklist's
 * rookie flag has its own door). NEO-915: new saves write a chip of the
 * admin's own; this list only reads the rows written before.
 */
export const MAPPABLE_CHIP_TOKENS: ReadonlyArray<string> = [...CARD_TYPE_CHIP_TOKENS, "RC"];

/**
 * NEO-915 — the most claimed tokens one card may carry (card-type chips and the
 * name tags a source took off the end of a name, together). A caller over it
 * refuses the card (a client) or skips the row (a parser).
 */
export const MAX_CLAIMED_CHIPS = 40;

/** A claimed tag is at most as long as a stored attribute token. */
const CLAIMED_TAG_MAX_LENGTH = 32;
/** The shape of a tag a name's end can hold: capitals of two or more, or "N". */
const CLAIMED_TAG_SHAPE = /^(?:[A-Z]{2,}|N)$/;

/**
 * NEO-915 — is `upper` (trimmed, upper-cased) a tag a source may claim beside
 * the card-type chips: shaped like a name tag (capitals, two or more, or "N")
 * and not one the code table owns (`isCodeAttributeToken`), or (NEO-1109) one of
 * the code-table letters a name prints (`CODE_NAME_TAGS`: RC, SP, ERR ...),
 * which comes off the name and has to stay on the card? MGR keeps its own door
 * (the manager claim).
 */
export function isClaimableTagToken(upper: string): boolean {
  return (
    upper.length <= CLAIMED_TAG_MAX_LENGTH &&
    CLAIMED_TAG_SHAPE.test(upper) &&
    ((upper !== "MGR" && CODE_NAME_TAGS.includes(upper)) || !isCodeAttributeToken(upper))
  );
}

/**
 * NEO-743 — the claimed chips an UNTRUSTED list names: trimmed and upper-cased,
 * each once. NEO-915: a card-type chip, or a tag a name's end can hold that the
 * code table does not own (`isClaimableTagToken`). The card-type chips come
 * first in catalogue order, the tags after them in the order met. `unknown` is
 * how many entries were neither (a caller that refuses can count on it).
 */
export function claimedChipTokens(raw: ReadonlyArray<string> | null | undefined): {
  tokens: string[];
  unknown: number;
} {
  const known = new Set<string>();
  const tags = new Set<string>();
  let unknown = 0;
  for (const entry of raw ?? []) {
    const token = typeof entry === "string" ? entry.trim().toUpperCase() : "";
    if (CARD_TYPE_CHIP_TOKENS.includes(token)) known.add(token);
    else if (isClaimableTagToken(token)) tags.add(token);
    else unknown++;
  }
  return { tokens: [...CARD_TYPE_CHIP_TOKENS.filter((t) => known.has(t)), ...tags], unknown };
}

/**
 * NEO-743 — the card-tag vocabulary as the chip readers need it: a token and
 * what it means. Structural, so this module needs no import of
 * `attributeTags.ts` (which imports this one); `AttributeTagEntries` fits it.
 */
export type ChipAliasEntries = ReadonlyArray<{
  token: string;
  meaning: { chip?: string };
}>;

/**
 * NEO-743 (Jason, 2026-12-08: "plus RC, so ROO → Rookie Card works everywhere
 * RC does") — the NB chip a stored token is an alias of, or undefined. NEO-915:
 * only RC. A tag whose chip is "RC" (any case) makes a stored "ROO" read as the
 * RC chip everywhere RC is read (the rookie trait, the title, the description).
 * Every other chip text is the tag's own chip: a stored token keeps being itself
 * (`cardTraits().other`), and `cardChips` (attributeTags.ts) gives its chip. A
 * code token is never an alias. `tags` holds normalized (trimmed, upper-cased)
 * tokens, as `attributeTags.ts` builds them.
 */
export function chipAliasOf(
  tags: ChipAliasEntries | null | undefined,
  stored: string,
): string | undefined {
  if (!tags || tags.length === 0) return undefined;
  const upper = stored.trim().toUpperCase();
  if (upper.length === 0 || isCodeAttributeToken(upper)) return undefined;
  const chip = tags.find((entry) => entry.token === upper)?.meaning.chip;
  return chip !== undefined && chip.trim().toUpperCase() === "RC" ? "RC" : undefined;
}

/**
 * Is `stored` the chip `want` (upper case)? Case-insensitive. NEO-743 (Jason,
 * 2026-12-07: "Treat as #'d chip"): a stored bare "SN" (BSC's serial-numbered
 * tag with no print run) is the `NUM` chip. A token the vocabulary maps to a
 * chip (`chipAliasOf`) is that chip too.
 */
function isChip(stored: string, want: string, tags?: ChipAliasEntries | null): boolean {
  const upper = stored.trim().toUpperCase();
  return (
    upper === want ||
    (want === "NUM" && isBareSerialToken(stored)) ||
    chipAliasOf(tags, upper) === want
  );
}

/**
 * Is `token` among `attrs`? Case-insensitive; tolerates a missing list. With
 * `tags` (the vocabulary), a stored token mapped to `token` counts.
 */
export function hasAttribute(
  attrs: ReadonlyArray<string> | null | undefined,
  token: string,
  tags?: ChipAliasEntries | null,
): boolean {
  if (!attrs) return false;
  const want = token.trim().toUpperCase();
  return attrs.some((a) => isChip(a, want, tags));
}

/**
 * `attrs` without the chip `token`: every spelling of it, so removing `NUM`
 * also removes a stored bare "SN" (NEO-743), and, given `tags`, removing `CO`
 * also removes a stored token the vocabulary maps to `CO`. Order kept.
 */
export function withoutAttribute(
  attrs: ReadonlyArray<string>,
  token: string,
  tags?: ChipAliasEntries | null,
): string[] {
  const want = token.trim().toUpperCase();
  return attrs.filter((a) => !isChip(a, want, tags));
}

/**
 * NEO-1107 — `attributes` with the `NUM` chip set to match the card: present
 * exactly when the card has a print run or its OWN marketplace row is tagged
 * numbered. Only `NUM` (and its bare "SN" spelling) is added or removed; the
 * rest keep their order.
 */
export function withNumberedChip(
  attributes: ReadonlyArray<string>,
  card: { printRun?: number; rowAttributes?: ReadonlyArray<string> | null },
): string[] {
  const numbered = card.printRun !== undefined || hasAttribute(card.rowAttributes, "NUM");
  if (!numbered) return withoutAttribute(attributes, "NUM");
  return hasAttribute(attributes, "NUM") ? [...attributes] : [...attributes, "NUM"];
}

/** The chips whose detail lives in `cardChecklist.cardError`. */
export const ERROR_DETAIL_TOKENS: ReadonlyArray<string> = ["ERR", "UER"];

/**
 * Feature keys that used to carry a card's traits. A card's `features` no
 * longer carries them; the chips do.
 */
export const CARD_TRAIT_FEATURE_KEYS: ReadonlyArray<string> = [
  "shortPrint",
  "isRookie",
  "isRelic",
  "isReprint",
  "isCaseHit",
  "isProspect",
];

export type CardTraitsInput = {
  attributes?: ReadonlyArray<string> | null;
  features?: Readonly<Record<string, string>> | null;
  cardVariation?: string | null;
  variationOfCardId?: string | null;
  cardError?: string | null;
};

export type CardTraits = {
  autograph: boolean;
  /** Only when AU is on and `features.autographed` is anything but "None" or blank. */
  autographFormat?: string;
  rookie: boolean;
  relic: boolean;
  shortPrint?: "SP" | "SSP";
  reprint: boolean;
  caseHit: boolean;
  prospect: boolean;
  numbered: boolean;
  /**
   * A card is a variation when it has the VAR chip, a `cardVariation` name,
   * or a `variationOfCardId` link. Derived on read, never stored twice.
   */
  variation: { isVariation: boolean; name?: string };
  /** ERR or UER, with its detail only while that chip is on. */
  error?: { token: string; detail?: string };
  /**
   * Every remaining chip: not one of the named traits above, not
   * `unmatched-*`, not a raw print-run token (`SN<n>`, `1/1`) or a bare `SN`. Stored order,
   * case-insensitive dedupe.
   */
  other: string[];
};

/** Chips with a field of their own on `CardTraits`; never in `other`. */
const NAMED_TOKENS: ReadonlySet<string> = new Set([
  "RC",
  "AU",
  "RELIC",
  "SP",
  "SSP",
  "NUM",
  "REPRINT",
  "CASEHIT",
  "PROSPECT",
  "VAR",
]);

const RAW_PRINT_RUN = /^SN\s*\d+$/i;

/**
 * NEO-743 — does the code already say what this chip is? True for every token
 * `ATTRIBUTE_TOKENS` lists, every chip `CardTraits` has a field for, an
 * `UNMATCHED-*` marker and a print-run token (`SN<n>`, `1/1`). The
 * `attributeTags` table never defines one of these (the code wins), and a
 * chip that is none of them is a card tag the table may name.
 */
export function isCodeAttributeToken(token: string): boolean {
  const trimmed = token.trim();
  const upper = trimmed.toUpperCase();
  return (
    TOKEN_BY_UPPER.has(upper) ||
    NAMED_TOKENS.has(upper) ||
    upper.startsWith("UNMATCHED-") ||
    RAW_PRINT_RUN.test(trimmed) ||
    printRunFromToken(trimmed) !== undefined ||
    // NEO-743: a bare "SN" is the NUM chip, never an unknown tag.
    isBareSerialToken(trimmed)
  );
}

function trimmedOrUndefined(value: string | null | undefined): string | undefined {
  const t = value?.trim();
  return t ? t : undefined;
}

/**
 * Read a card's traits from its chips (and its autograph format). Given
 * `tags` (the vocabulary), a stored token whose tag has the chip "RC" is read
 * AS the RC chip (`chipAliasOf`: "ROO" becomes the rookie trait and leaves
 * `other`). NEO-915: every other stored token stays itself in `other`, so every
 * reader of `other` (title, description, eBay Features, `unknownTagTokens`,
 * `cardChips`) resolves its tag through the vocabulary.
 */
export function cardTraits(card: CardTraitsInput, tags?: ChipAliasEntries | null): CardTraits {
  const attrs = card.attributes ?? [];
  const autograph = hasAttribute(attrs, "AU");

  // Production printed and sent whatever `features.autographed` held unless
  // it was "None" (or blank), so a non-standard value is carried as it is.
  const formatValue = trimmedOrUndefined(card.features?.autographed);
  const autographFormat =
    autograph && formatValue !== undefined && formatValue !== "None"
      ? formatValue
      : undefined;

  const shortPrint = hasAttribute(attrs, "SSP")
    ? "SSP"
    : hasAttribute(attrs, "SP")
      ? "SP"
      : undefined;

  const name = trimmedOrUndefined(card.cardVariation);
  const isVariation =
    hasAttribute(attrs, "VAR") || name !== undefined || !!card.variationOfCardId;

  const errorToken = attrs
    .map((a) => a.trim().toUpperCase())
    .find((a) => ERROR_DETAIL_TOKENS.includes(a));
  const errorDetail = errorToken ? trimmedOrUndefined(card.cardError) : undefined;

  const other: string[] = [];
  const seen = new Set<string>();
  for (const raw of attrs) {
    const stored = raw.trim();
    if (!stored) continue;
    // NEO-743: a token the vocabulary maps to RC is the RC chip.
    const token = chipAliasOf(tags, stored) ?? stored;
    const upper = token.toUpperCase();
    if (NAMED_TOKENS.has(upper)) continue;
    if (upper.startsWith("UNMATCHED-")) continue;
    // A raw print run (`SN<n>`, `1/1`) is the print run, never an attribute.
    if (RAW_PRINT_RUN.test(token) || printRunFromToken(token) !== undefined) continue;
    // NEO-743: a bare "SN" reads as the NUM chip (`numbered`), not an attribute.
    if (isBareSerialToken(token)) continue;
    if (seen.has(upper)) continue;
    seen.add(upper);
    other.push(token);
  }

  return {
    autograph,
    ...(autographFormat !== undefined ? { autographFormat } : {}),
    // NEO-743: a token the vocabulary maps to RC (ROO) is the RC chip.
    rookie: hasAttribute(attrs, "RC", tags),
    relic: hasAttribute(attrs, "RELIC"),
    ...(shortPrint ? { shortPrint } : {}),
    reprint: hasAttribute(attrs, "REPRINT"),
    caseHit: hasAttribute(attrs, "CASEHIT"),
    prospect: hasAttribute(attrs, "PROSPECT"),
    numbered: hasAttribute(attrs, "NUM"),
    variation: { isVariation, ...(name !== undefined ? { name } : {}) },
    ...(errorToken
      ? {
          error: {
            token: errorToken,
            ...(errorDetail !== undefined ? { detail: errorDetail } : {}),
          },
        }
      : {}),
    other,
  };
}

/**
 * The chips a new card starts with from the trait defaults its set / insert /
 * parallel carries (`shortPrint`, `isReprint`, `isCaseHit`, `isProspect`,
 * `isRookie`, `isRelic`). A node's own defaults stay on the node; a card
 * records them as chips. Values read as production reads them: `"true"` for
 * the checkboxes, `"SP"` / `"SSP"` for short print.
 */
export function attributesFromNodeDefaults(
  inheritedFeatures: Readonly<Record<string, string>> | null | undefined,
): string[] {
  const f = inheritedFeatures ?? {};
  const out: string[] = [];
  if (f.shortPrint === "SP" || f.shortPrint === "SSP") out.push(f.shortPrint);
  if (f.isReprint === "true") out.push("REPRINT");
  if (f.isCaseHit === "true") out.push("CASEHIT");
  if (f.isProspect === "true") out.push("PROSPECT");
  if (f.isRookie === "true") out.push("RC");
  if (f.isRelic === "true") out.push("RELIC");
  return out;
}

/**
 * The chips each trait feature key stands for (`attributesFromNodeDefaults`).
 * `isRookie` and `isRelic` are not here: production copied a parallel's source
 * columns as-is, so a parallel's Rookie / Relic default never changes a copy's
 * RC / RELIC (NEO-693 parity).
 */
const TRAIT_KEY_CHIPS: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ["shortPrint", ["SP", "SSP"]],
  ["isReprint", ["REPRINT"]],
  ["isCaseHit", ["CASEHIT"]],
  ["isProspect", ["PROSPECT"]],
];

/**
 * A parallel copy's chips: drop the source card's chip for every trait the
 * PARALLEL owns. A trait is the parallel's when its node holds the key with a
 * value different from the insert's; this is `copyFeaturesForParallel`'s
 * `parallelOwns` test (`cardRowCreate.ts`), so a parallel that says Short
 * Print "None" under a short-print insert leaves its copies without SP. The
 * parallel's own chip for that trait comes back through
 * `attributesFromNodeDefaults(parallelSnapshot)`.
 */
export function withoutParallelOwnedTraitChips(
  attributes: ReadonlyArray<string>,
  insertSnapshot: Readonly<Record<string, string>> | null | undefined,
  parallelSnapshot: Readonly<Record<string, string>> | null | undefined,
): string[] {
  const insert = insertSnapshot ?? {};
  const parallel = parallelSnapshot ?? {};
  const dropped = new Set<string>();
  for (const [key, chips] of TRAIT_KEY_CHIPS) {
    if (key in parallel && parallel[key] !== insert[key]) {
      for (const chip of chips) dropped.add(chip);
    }
  }
  return attributes.filter((token) => !dropped.has(token.trim().toUpperCase()));
}
