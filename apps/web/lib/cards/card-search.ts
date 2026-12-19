/**
 * NEO-343 — the set builder checklist's search box: which cards a typed query
 * finds.
 *
 * A checklist can run to hundreds of rows in a virtualised list (only the rows
 * near the viewport exist in the DOM), so "scroll until you see #6a" is not a
 * way to reach a card — for an operator or for an E2E flow. The search box
 * narrows the list to the cards the query names.
 *
 * ## What the rule is
 *
 * - The query splits on whitespace into terms. EVERY term must match (AND),
 *   and a term matches when it matches ANY of the card's fields (OR).
 * - The card number is a PREFIX match: "6" finds 6, 6a and 60–69 but not 16,
 *   and "6a" does not also find 16a and 26a. Every other field is a
 *   substring match ("gronk" finds Gronkowski). A number is the strongest
 *   handle on a card, and a substring match on it buries the one card asked
 *   for among every number that merely contains the digits.
 * - Case- and accent-insensitive: "jose" finds "José".
 * - A leading "#" on a term is ignored, so "#6a" and "6a" both find card 6a —
 *   the row prints the number as "#6a", and that is what people type.
 *
 * ## What it reads: what the row shows
 *
 * The fields are the strings `CardChecklistItem` renders, so what you can see
 * on a row is what you can find it by:
 *
 * - numbers  — the card number (prefix match, see above);
 * - names    — the card name, each linked player's name, and the name each
 *              card printed for its players;
 * - teams    — each linked team's full name ("New England Patriots"); an
 *              operator-typed team with no row yet, as the row shows it;
 * - features — the attribute badges (RC, AU, RELIC, SP, SSP, #'d, …) and the
 *              words a collector uses for them ("rookie", "auto",
 *              "short print", "numbered"), the print run ("/99"), the
 *              variation text, the autograph line, and a cross-release card's
 *              home set;
 * - platform — which marketplace slots are filled ON NB'S OWN ROW: "BSC" /
 *              "BuySportsCards", "SL" / "SportLots". Nothing here queries a
 *              marketplace; it reads whether `platformData.<side>` is present.
 *              A term that exactly equals one of those four (after "#" and
 *              case folding) matches this field ONLY, so "sl" never finds
 *              "Islanders".
 * - attention — whether the card needs a person, by the one rule the
 *              checklist's "N need you" pill and its walker count with
 *              (`deriveCardAttention`, `convex/features/cardAttention.ts`). Read
 *              only by the exact term "attention", which, like the platform
 *              keywords, matches this flag and nothing else and ANDs with the
 *              other terms ("attention bills"). Deliberately unadvertised: no
 *              placeholder, help text or empty state names it.
 *
 * Deliberately NOT read: `bscTeamName`. It is a marketplace's hint, never NB
 * data (CLAUDE.md product invariant), and the row does not render it.
 *
 * ## Keep in step
 *
 * `badgeTerms` mirrors `badgeLabel` in `components/SetSelector/attribute-badges.ts`
 * (the row's badge text), except the reconciliation tokens the row filters out
 * (NEO-793). CardChecklist.search.test.tsx renders the REAL row and
 * checks that every badge it prints is findable, so a new badge that is not
 * added here fails a test rather than silently becoming unsearchable.
 *
 * Pure: no Convex, no React. Team and player names arrive as lookups the
 * caller resolved.
 */

import {
  deriveCardAttention,
  type AttentionCardRow,
  type LiveAttention,
} from "../../convex/features/cardAttention";
import {
  attributeShownText,
  cardTraits,
  chipAliasOf,
  isCodeAttributeToken,
} from "../../convex/lib/cardAttributes";
import { tagMeaningOf, type AttributeTagMap } from "../../convex/lib/attributeTags";
import { foldNameForCompare } from "../entities/normalize-name";

/**
 * The parts of a checklist row the search reads. Structural, so any row shape
 * fits. Includes every field the attention rule reads (`AttentionCardRow`), so
 * the "attention" keyword asks the same question of the same row the "need
 * you" pill does.
 */
export type SearchableCard = Omit<AttentionCardRow, "platformData"> & {
  cardNumber: string;
  cardName: string;
  playerIds?: readonly string[];
  /** NEO-254: the name each card PRINTED for its players. */
  playerLinks?: ReadonlyArray<{ playerId: string; nameOnCard: string }>;
  /** Typed player names that link to nobody yet. */
  pendingPlayerNames?: readonly string[];
  teamOnCardIds?: readonly string[];
  /** Typed team names no `teams` row exists for yet; the row prints them. */
  pendingTeamNames?: readonly string[];
  attributes?: readonly string[];
  printRun?: number;
  cardVariation?: string;
  features?: Record<string, string>;
  platformData: NonNullable<AttentionCardRow["platformData"]>;
  isCrossListed?: boolean;
  homeSetLabel?: string;
};

/**
 * Names the caller resolved for the ids on the cards: team id → full name
 * ("San Diego Padres", `teamFullName`), player id → the player's name. An id
 * missing from a map (not loaded yet, or past a read bound) simply contributes
 * nothing; the card's own name and printed names still match.
 */
export type CardSearchLookups = {
  teamNames: ReadonlyMap<string, string>;
  playerNames: ReadonlyMap<string, string>;
};

export const EMPTY_CARD_SEARCH_LOOKUPS: CardSearchLookups = {
  teamNames: new Map(),
  playerNames: new Map(),
};

/** The searchable strings of one card, by field. Display strings, not folded. */
export type CardSearchFields = {
  numbers: string[];
  names: string[];
  teams: string[];
  features: string[];
  platforms: string[];
};

/** Case- and accent-fold one string for comparison. */
export function foldSearchText(raw: string): string {
  return foldNameForCompare(raw);
}

/**
 * The query's terms, folded, with a leading "#" dropped from each. Empty when
 * the query has nothing to search for (blank, or only "#"s) — the caller then
 * shows every card.
 */
export function parseCardSearchTerms(query: string): string[] {
  return query
    .split(/\s+/)
    .map((term) => foldSearchText(term.replace(/^#+/, "")))
    .filter((term) => term.length > 0);
}

/**
 * The words one attribute badge answers to: the badge text the row prints,
 * plus the collector's words for it. Mirrors `badgeLabel` in
 * attribute-badges.ts — see the module note.
 */
function badgeTerms(token: string): string[] {
  switch (token) {
    case "RC":
      return ["RC", "rookie"];
    case "AU":
      return ["AU", "auto", "autograph"];
    case "RELIC":
      return ["RELIC"];
    case "SP":
      return ["SP", "short print"];
    case "SSP":
      return ["SSP", "super short print"];
    case "NUM":
      return ["#'d", "numbered"];
    // The row prints no badge for these (NEO-793), so there is nothing to find.
    case "unmatched-bsc":
    case "unmatched-sl":
      return [];
    default:
      return [attributeShownText(token)];
  }
}

/** Every searchable string of one card, grouped by field. */
export function cardSearchFields(
  card: SearchableCard,
  lookups: CardSearchLookups = EMPTY_CARD_SEARCH_LOOKUPS,
  /** NEO-743 / NEO-915: the card-tag vocabulary; a tag is found by its text, its chip and its name. */
  tags?: AttributeTagMap,
): CardSearchFields {
  const names: string[] = [];
  if (card.cardName) names.push(card.cardName);
  for (const id of card.playerIds ?? []) {
    const name = lookups.playerNames.get(id);
    if (name) names.push(name);
  }
  for (const link of card.playerLinks ?? []) {
    if (link.nameOnCard) names.push(link.nameOnCard);
  }
  for (const pending of card.pendingPlayerNames ?? []) {
    if (pending) names.push(pending);
  }

  const teams: string[] = [];
  for (const id of card.teamOnCardIds ?? []) {
    const name = lookups.teamNames.get(id);
    if (name) teams.push(name);
  }
  // As the row prints it: "Wisconsin Badgers (unconfirmed)".
  for (const pending of card.pendingTeamNames ?? []) {
    if (pending) teams.push(`${pending} (unconfirmed)`);
  }

  const features: string[] = [];
  for (const stored of card.attributes ?? []) {
    // NEO-743 / NEO-915: as the row prints it (`rowBadges`), and by the tag's
    // own text, its chip and its name (Jason: a card is found by chip, tag or
    // name). A tag with the chip RC is the RC badge, and is still found as the tag.
    const alias = chipAliasOf(tags, stored);
    features.push(...badgeTerms(alias ?? stored));
    if (alias) features.push(stored);
    const meaning = alias || isCodeAttributeToken(stored) ? undefined : tagMeaningOf(tags, stored);
    if (meaning?.name !== undefined) features.push(`${stored} · ${meaning.name}`, meaning.name);
    if (meaning?.chip !== undefined) features.push(meaning.chip);
  }
  if (card.printRun) features.push(`/${card.printRun}`);
  if (card.cardVariation) features.push(card.cardVariation);
  // NEO-693: the AU chip (above) answers "auto"/"autograph"; the format the
  // row prints ("On Card auto") is searchable only while AU is on, as the row
  // prints it. `cardTraits` is the one reading.
  const { autographFormat } = cardTraits(
    { attributes: card.attributes, features: card.features },
    tags,
  );
  if (autographFormat) features.push(`${autographFormat} auto`);
  if (card.isCrossListed) {
    features.push("cross-release");
    if (card.homeSetLabel) features.push(card.homeSetLabel);
  }

  const platforms: string[] = [];
  if (card.platformData.bsc) platforms.push("BSC", "BuySportsCards");
  if (card.platformData.sportlots) platforms.push("SL", "SportLots");

  return {
    numbers: card.cardNumber ? [card.cardNumber] : [],
    names,
    teams,
    features,
    platforms,
  };
}

/**
 * One card, folded and ready to match: its number (prefix-matched) and every
 * other field in one string (substring-matched). The other fields are joined
 * with a newline, which no term can contain (terms split on whitespace), so a
 * term never matches across the seam between two fields.
 */
export type CardSearchHaystack = {
  number: string;
  text: string;
  /** The platform aliases of the filled slots, folded ("bsc", "sl", …). */
  platforms: readonly string[];
  /** `deriveCardAttention(card).level !== "none"` — what the "attention" keyword reads. */
  attention: boolean;
};

/**
 * A term that IS a platform's name or code reads as "linked on that
 * platform" and nothing else. Otherwise "sl" would also find every
 * "New York Islanders" card. A longer or different term ("slo",
 * "sportl") is an ordinary substring term.
 */
const PLATFORM_ALIASES: ReadonlySet<string> = new Set([
  "bsc",
  "buysportscards",
  "sl",
  "sportlots",
]);

/**
 * The term that reads as "needs a person" and nothing else — a keyword, like
 * the platform aliases, so a card name containing "attention" is not found by
 * it. Compared after the same folding (`parseCardSearchTerms`).
 */
const ATTENTION_KEYWORD = "attention";

export function cardSearchHaystack(
  card: SearchableCard,
  lookups: CardSearchLookups = EMPTY_CARD_SEARCH_LOOKUPS,
  /** NEO-656: the career gaps read live for this card; none without them. */
  live?: LiveAttention,
): CardSearchHaystack {
  const fields = cardSearchFields(card, lookups, live?.knownTags);
  return {
    number: foldSearchText(card.cardNumber ?? ""),
    text: foldSearchText(
      [
        ...fields.names,
        ...fields.teams,
        ...fields.features,
        ...fields.platforms,
      ].join("\n"),
    ),
    platforms: fields.platforms.map(foldSearchText),
    // NEO-645: pink (to fix) or blue (to check), the pill's own rule.
    attention: deriveCardAttention(card, live).level !== "none",
  };
}

/**
 * Every term matches. A platform alias matches the platform field only, and
 * "attention" the attention flag only; any other term matches the start of
 * the card number or somewhere in the other fields. No terms matches
 * everything.
 */
export function haystackMatches(
  haystack: CardSearchHaystack,
  terms: readonly string[],
): boolean {
  return terms.every((term) => {
    if (term === ATTENTION_KEYWORD) return haystack.attention;
    if (PLATFORM_ALIASES.has(term)) return haystack.platforms.includes(term);
    return haystack.number.startsWith(term) || haystack.text.includes(term);
  });
}

/** Convenience for one card: does `query` find it? */
export function cardMatchesSearch(
  card: SearchableCard,
  query: string,
  lookups: CardSearchLookups = EMPTY_CARD_SEARCH_LOOKUPS,
  live?: LiveAttention,
): boolean {
  return haystackMatches(
    cardSearchHaystack(card, lookups, live),
    parseCardSearchTerms(query),
  );
}
