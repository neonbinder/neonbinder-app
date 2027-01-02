/**
 * NEO-312 — which of the PARALLEL's marketplace cards is each of the INSERT's
 * NB cards, on one marketplace side.
 *
 * ## The model
 *
 * A parallel's checklist is a copy of its insert's NB cards. Each copy is then
 * re-linked, per side, to the parallel's OWN marketplace card, fetched from the
 * parallel's own ids. This module is the re-link: pure, no database, no
 * network, and no name from NB ever leaves it — it compares strings the NB card
 * RECORDED from a marketplace at creation (its card number and the names
 * printed on it) against the strings the parallel's fetch returned.
 *
 * ## The key (planner's call M1, option b)
 *
 *   1. The card NUMBER — exact first; then with each side's `cardNumberPrefix`
 *      stripped (the insert's prefix from the NB number, the parallel's from
 *      the fetched one), case kept; then the same case-folded; and, for a
 *      VARIATION only, the number's stem (`11b` ↔ SportLots' `11`), because
 *      the two marketplaces number a variation differently and neither
 *      spelling survives the other.
 *
 *      Numbers are read as printed (NEO-489): "1a" and "1A" can be two cards
 *      in one set. The case-folded tiers (folded, stem) are used for a number
 *      only when it has no case-only twin on EITHER side, i.e. no other
 *      spelling of it that differs only by case among the insert's NB cards
 *      or among the fetched cards, a regular card's number and a variation's
 *      never being each other's twin (NEO-1107). With a twin, only the case-kept tiers
 *      apply, so "1A" still links to "1A" and "1a" is left for the operator,
 *      never folded onto its twin's card; unless the one row of that number
 *      with the same player(s) is the one NB card's of theirs (NEO-1107).
 *   2. WHO is on the card — `playersKey` of the names printed on it
 *      (`playerLinks[].nameOnCard` plus any still-pending names), else
 *      `nameKey(cardName)`. A team card (no names, a team on it) is keyed on
 *      its number alone, or on its title when it has no number.
 *   3. Whether it is a VARIATION, on both ends. SportLots files a card and its
 *      variations under one number with one player, so without this every base
 *      card that has a variation would match two SportLots rows and fail the
 *      guard below.
 *
 * The first number tier that yields any candidate is the one used; a later
 * tier never widens an earlier one.
 *
 * ## What else is read (NEO-1107)
 *
 *   • NO NUMBER (blank / "NNO") is never a key, at any tier or in any reach
 *     count: such a card is looked up by who is on it, among the fetched cards
 *     that have no number either.
 *   • VARIATION NAME is the key and the letter only confirms. Two names that
 *     are both present and neither equals nor contains the other
 *     (`suggestVariationPairings`) are different cards at every tier, for an NB
 *     card whose name is this marketplace's own (`variationNamesFrom`); across
 *     two sources the names never block. The stem tier likewise: for a name of
 *     this marketplace's own it crosses two different letters ("38c" / "38b")
 *     only on equal names, and for any other it crosses any letters.
 *   • THE SOURCE'S OWN READING (`asListed`): what this marketplace calls and
 *     numbers the NB card is tried first, then NB's strings, so a name or
 *     number corrected in NB still links.
 *   • TAGS (`attributes`, without the printing's own chips) only break a tie
 *     on the full key: several candidates, or several claimants, narrow to
 *     equal tag sets. An exactly-one match is never blocked by them.
 *
 * ## The guard, on BOTH ends (invariant 7)
 *
 * Card numbers are never unique at any scope. A card links on a side only when
 * it has EXACTLY ONE candidate there AND that candidate is claimed by no other
 * NB card. Anything else leaves the card unlinked on that side and counts it
 * `ambiguous` — never a guess, never first-wins.
 *
 * ## Two second chances, each under the same guard (NEO-312 fix round)
 *
 *   • SPELLING (hobby A9). A card whose who-key finds nothing — the two
 *     marketplaces spell a name differently ("Jose Ramirez Jr." against
 *     "José Ramírez") — links on its NUMBER (variation-aware, same tiers) when
 *     that number has exactly one card in the parallel's list, that card is
 *     reachable by number from no other insert card and wanted by nobody else,
 *     AND the names LOOSELY AGREE: after folding case, accents and
 *     punctuation and dropping the suffixes Jr/Sr/II/III/IV, at least one
 *     SURNAME (a name's last remaining word) is the same on both. A different
 *     player on the same number is a different card and is never linked —
 *     that would be a guess (invariant 7). Team cards are unaffected: they are
 *     keyed on the number alone to begin with.
 *   • EARLIER LINK (security 2). An ambiguous card whose candidates include
 *     exactly one ref that an OLD parallel card with the same key (`cardKey`)
 *     already held links to that ref: the operator's earlier pairing is the
 *     tiebreak, and a live link survives the rebuild. Two cards proposing the
 *     same ref both stay ambiguous.
 *   • PREFIX (NEO-616, Jason 2026-11-24: "sometimes parallels just have a
 *     different prefix ... if just the prefix varies then it is still a
 *     parallel and should keep its proper number"). A card still unlinked
 *     links to a fetched card whose number differs from its own ONLY in the
 *     prefix (`splitCardNumberPrefix`: "89B-1" / "89M-1", "12" / "T88-12") and
 *     whose players are the same (`sameWho`, the full key's own name test, all
 *     names on a multi-player card). A different remainder or a different
 *     player is a different card and never pairs. Exactly one candidate each
 *     way, and the fetched card is wanted by no card's full key, so a tie
 *     stays unlinked. The link carries `via: "prefix"`: the copy then takes the
 *     fetched card's own number.
 *   • ENDING (NEO-917, Jason 2026-12-19: "Match on a different ending: same
 *     player, one number is the other plus extra letters, and exactly one
 *     possible match each way. The card keeps its own printed number."). The
 *     prefix tier's twin, on the other end of the number: "SSSb1-AB" against
 *     "SSSb1-ABA" (`cardNumbersDifferByEnding`, either direction; letters
 *     straight after a digit are variation-like, so "38" / "38b" and "38" /
 *     "38SP" never qualify). The prefix tier settles FIRST, on its own
 *     candidates and reach, exactly as before the ending tier existed; the
 *     ending tier then runs only for a card with no prefix candidate, against
 *     fetched cards that are no card's prefix candidate. Same guards as the
 *     prefix tier: the same players (`sameWho`; a team card keyed on its
 *     number alone has no player, so it never takes an ending) and variation,
 *     the fetched card wanted by no card's full key and reachable by number
 *     from no card, and a link only on exactly one candidate each way (counted
 *     among the ending tier's own cards). A number longer than
 *     `MAX_CARD_NUMBER_LENGTH` takes no part. The link carries `via: "ending"`:
 *     the copy takes the fetched card's own number, as for a prefix.
 *     `options.noEndingFor` lists NB cards that sit the ending tier out (the
 *     add-new build's source cards already on the parallel). A fetched card
 *     that is an ending candidate of a card left unlinked is a TIE, not a new
 *     card: it is not in `unclaimed` (`tied`), so nothing is born from it.
 *   • NAME (NEO-1107, last): the same players and variation flag, exactly one
 *     such card on each whole side, and numbers of different KINDS
 *     (`cardNumberClass`: "22" / "DOM-JHM"). "38" and "250" never pair, and
 *     neither does one stem with a variation letter added or changed
 *     ("38" / "38b", "38a" / "38"). It does not run when either list is only
 *     part of a side (`partialList`): one such card among leftovers says
 *     nothing about the side.
 *
 * Variation names are compared as `suggestVariationPairings` compares them
 * (equal, or one inside the other); they also match when that holds once the
 * generic word ("var", "variation") is left out, by whole words.
 *
 * Tags narrow a tie only on a side where some fetched row carries one.
 *
 * A fetched card some card claimed and no card linked is in `contested`.
 */

import { cardNumberStem, variationLabelKey } from "../../lib/cards/variations";
import {
  MAX_CARD_NUMBER_LENGTH,
  cardNumberClass,
  cardNumbersDifferByEnding,
  cardNumbersDifferOnlyByPrefix,
  exactChecklistNumber,
  isNoNumber,
  splitCardNumberPrefix,
} from "../../lib/cards/card-number";
import { nameKey, playersKey } from "../../lib/cards/card-name";
import { takeNameTags, type NameTagSet } from "../../lib/cards/staff-code-tokens";
import { cardTraits } from "./cardAttributes";

/** One NB card of the insert, reduced to what the key reads. */
export type LinkableNbCard = {
  /** Opaque to this module; echoed back in the result. */
  id: string;
  cardNumber: string;
  cardName: string;
  /** `playerLinks[].nameOnCard` then `pendingPlayerNames`, as stored. */
  namesOnCard: string[];
  /** No names on the card and at least one team on it. */
  isTeamCard: boolean;
  /** Linked to a parent card, or carrying a variation name. */
  isVariation: boolean;
  cardVariation?: string;
  /** The card's chips as stored; read only to break a tie. */
  attributes?: string[];
  /**
   * NEO-1107 — this side's own reading of the card: the row the SOURCE's list
   * holds under the card's ref. Tried before NB's strings. Absent, the card is
   * read from NB's strings alone.
   */
  asListed?: ListedReading;
};

/** What one marketplace calls and numbers an NB card. A fetched row fits. */
export type ListedReading = Pick<
  FetchedParallelCard,
  "cardNumber" | "cardName" | "players" | "isVariation" | "cardVariation" | "attributes" | "nameTags"
>;

/** One card the parallel's fetch returned on one side. */
export type FetchedParallelCard = {
  /** The marketplace's identity for the card (BSC id, SportLots description). */
  ref: string;
  /** The marketplace set it came from — one of the parallel's own ids. */
  setId?: string;
  cardNumber: string;
  cardName: string;
  players?: string[];
  isVariation?: boolean;
  cardVariation?: string;
  printRun?: number;
  /** NEO-714 — the print run that is not serial numbered, as the side's own row gave it. */
  unnumberedPrintRun?: number;
  /**
   * NEO-752 — the team names the row prints, as the adapter parsed them. Read
   * only by a card born from this row (a team the data names is a claim); the
   * linker never looks at it.
   */
  teams?: string[];
  /**
   * NEO-915 — the tags taken off the end of the row's name ("HC", "TA", "MGR",
   * "CO"), as the adapter parsed them, each once. Read only by a card born from
   * this row; the linker never looks at it. The row's other attributes ("LL",
   * "RC") are not here and are not carried.
   */
  nameTags?: string[];
  /** NEO-1107 — the row's tags as parsed ("BTS", "NUM", "SP"); read to break a tie. */
  attributes?: string[];
};

/**
 * How a link was made: the full key, the number alone, an earlier link, a
 * number that differs from the NB card's only in its prefix (NEO-616), one
 * that is the NB card's number plus (or minus) extra letters at the end
 * (NEO-917), or the name alone across two kinds of number (NEO-1107).
 */
export type LinkVia = "key" | "number" | "earlierLink" | "prefix" | "ending" | "name";

export type CardLinkOutcome =
  | { kind: "linked"; card: FetchedParallelCard; via: LinkVia }
  | { kind: "ambiguous" }
  | { kind: "none" };

export type SideLinkResult = {
  /** One entry per NB card id, in input order. */
  outcomes: Map<string, CardLinkOutcome>;
  linked: number;
  ambiguous: number;
  none: number;
  /**
   * Fetched cards no insert card matched at all — not linked, and not a
   * candidate of any card (so an ambiguous card's rivals are NOT here). In
   * fetch order.
   */
  unclaimed: FetchedParallelCard[];
  /**
   * NEO-917 — fetched cards left out of `unclaimed` because the ending tier
   * found them a candidate of a card it then did not link (a rival, or a card
   * that had two candidates): a tie for the operator, never a new card. In
   * fetch order.
   */
  tied: FetchedParallelCard[];
  /**
   * NEO-1107 — fetched cards some card claimed by its key and no card linked,
   * in fetch order. In neither `unclaimed` nor `tied`.
   */
  contested: FetchedParallelCard[];
  /**
   * NEO-1107 — NB card id → the number this side prints for its copy, where
   * the link says the copy has its own: a `prefix`, `ending` or `name` link,
   * or a variation under another letter. A number this marketplace also uses
   * for the NB card (`asListed`) is not its own. The caller still applies
   * `preferCardNumber(own, the NB number)`.
   */
  ownNumbers: Map<string, string>;
};

export type LinkOptions = {
  /**
   * NEO-915 — the tags a name's end may hold (the Tags list, read once per
   * action by the caller), required so a caller cannot link with a list nobody
   * chose. Names are compared without a trailing run of them.
   */
  nameTags: NameTagSet;
  /**
   * `cardKey` of an OLD parallel card → the refs it held on this side. Read
   * only to break a tie between candidates (see the header).
   */
  earlierRefsByKey?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * NEO-917 — ids of NB cards that take no part in the ending tier (they can
   * neither link by an ending nor be counted as rivals for one).
   */
  noEndingFor?: ReadonlySet<string>;
  /**
   * NEO-1107 — one of the two lists is not a whole side (leftover rows, or a
   * subset of the cards), so the name tier does not run.
   */
  partialList?: boolean;
  /**
   * NEO-1107 — ids of the NB cards whose variation name is this list's
   * marketplace's own (they hold a ref on it). For any other card two
   * differing variation names do not block; a card's `asListed` reading is
   * always this marketplace's. Absent: every card.
   */
  variationNamesFrom?: ReadonlySet<string>;
};

type Identity =
  | { kind: "number" }
  | { kind: "players"; key: string; nameKey: string }
  | { kind: "name"; key: string };

/**
 * The names on a card, for comparing only. NEO-871: fetched names no longer
 * carry a trailing run of staff codes, and a card saved before that still does
 * ("Brett Kennedy PC", or "Jacoby Dale HC" and "TA"), so the run comes off BOTH
 * sides here: a name that kept its code on both ("Brian Pozos HC" off "Brian
 * Pozos HC LL") must still equal itself. Nothing stored changes.
 */
function namesToCompare(printed: readonly string[], nameTags: NameTagSet): string[] {
  const names = printed.map((n) => n.trim()).filter(Boolean);
  const { name, codes } = takeNameTags(names.join(" / "), nameTags);
  return codes.length > 0 ? name.split(" / ").filter(Boolean) : names;
}

/** A card's own name, for comparing only, read the same way. */
function cardNameToCompare(cardName: string, nameTags: NameTagSet): string {
  return takeNameTags(cardName, nameTags).name;
}

/** One way of reading an NB card: the source's own (`asListed`), or NB's. */
type Reading = Omit<LinkableNbCard, "id" | "asListed"> & {
  /** False where this reading's variation name is another source's. */
  namesBind?: boolean;
};

/** The readings of a card, the source's own first. */
function readingsOf(card: LinkableNbCard, namesBind = true): Reading[] {
  const listed = card.asListed;
  if (!listed) return [namesBind ? card : { ...card, namesBind }];
  return [
    {
      cardNumber: listed.cardNumber,
      cardName: listed.cardName,
      namesOnCard: listed.players ?? [],
      isTeamCard: card.isTeamCard,
      isVariation: fetchedIsVariation(listed),
      ...(listed.cardVariation ? { cardVariation: listed.cardVariation } : {}),
      attributes: tagsOfRow(listed),
    },
    card,
  ];
}

/** A marketplace row's tags: its attributes and the ones taken off its name. */
function tagsOfRow(f: Pick<FetchedParallelCard, "attributes" | "nameTags">): string[] {
  return [...(f.attributes ?? []), ...(f.nameTags ?? [])];
}

/**
 * A tag set for comparing: every chip that says something about the card
 * itself. `cardTraits().other` already leaves out the printing's chips (NUM,
 * AU, RELIC, RC, SP, SSP, VAR, ...), the `unmatched-*` markers and print runs.
 */
function tagKey(attributes: readonly string[] | undefined): string {
  return cardTraits({ attributes })
    .other.map((t) => t.toUpperCase())
    .filter((t) => t !== "REF-COLLISION")
    .sort()
    .join("\u0000");
}

/** The words that say only "this is a variation", never which one. */
const GENERIC_VARIATION_WORDS: ReadonlySet<string> = new Set(["var", "variation", "variations"]);

/**
 * A variation name's words without the generic ones, each fenced by "|" so that
 * containment is by whole words ("art" is not inside "heart"). "" when nothing
 * is left: the name reads as blank.
 */
function variationWords(raw: string | undefined): string {
  const words = variationLabelKey(raw ?? "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0 && !GENERIC_VARIATION_WORDS.has(w));
  return words.length > 0 ? `|${words.join("|")}|` : "";
}

/**
 * Both variation names present, and neither equals nor contains the other: as
 * written (production's `suggestVariationPairings` test), or by their words.
 */
function variationNamesDiffer(a: string | undefined, b: string | undefined): boolean {
  const left = variationLabelKey(a ?? "");
  const right = variationLabelKey(b ?? "");
  if (!left || !right || left.includes(right) || right.includes(left)) return false;
  if (variationNamesEqual(a, b)) return false;
  const mine = variationWords(a);
  const theirs = variationWords(b);
  return !!mine && !!theirs && !mine.includes(theirs) && !theirs.includes(mine);
}

/** Both variation names present and the same, as written or by their words. */
function variationNamesEqual(a: string | undefined, b: string | undefined): boolean {
  const written = nameKey(a ?? "");
  if (written && written === nameKey(b ?? "")) return true;
  const words = variationWords(a);
  return !!words && words === variationWords(b);
}

/** The letters after a number ("38c" → "c"), "" when there are none. */
function variationLetters(n: string): string {
  return /^\d+([a-z]+)$/i.exec(n)?.[1].toUpperCase() ?? "";
}

function identityOf(card: Reading, nameTags: NameTagSet): Identity {
  const names = namesToCompare(card.namesOnCard, nameTags);
  if (names.length > 0) {
    return {
      kind: "players",
      key: playersKey(names),
      nameKey: nameKey(cardNameToCompare(card.cardName, nameTags)),
    };
  }
  if (card.isTeamCard && !isNoNumber(card.cardNumber)) return { kind: "number" };
  return { kind: "name", key: nameKey(cardNameToCompare(card.cardName, nameTags)) };
}

/**
 * The identity of an NB card for "is this the same card" questions ACROSS a
 * rebuild: its number, who is on it, and whether it is a variation. Two NB
 * rows with the same key are the same checklist entry as far as the build can
 * tell — used to find the old parallel card a new copy replaces (earlier-link
 * tiebreak, SKU carry). Never unique on its own: callers apply exactly-one.
 */
export function cardKey(card: Omit<LinkableNbCard, "id">, nameTags: NameTagSet): string {
  const who = identityOf(card, nameTags);
  const whoKey =
    who.kind === "number" ? "#team" : who.kind === "players" ? `p:${who.key}` : `n:${who.key}`;
  // Case kept (NEO-489): "1a" and "1A" are two checklist entries. Both ends
  // of every comparison are NB rows copied from the same insert, so they
  // share one spelling.
  return `${card.cardNumber.trim()}\u0000${whoKey}\u0000${card.isVariation ? 1 : 0}`;
}

/** What `sameWho` reads off a fetched row, computed once per row. */
type RowWho = {
  /** `playersKey` of the row's names, null when it names nobody. */
  players: string | null;
  name: string;
};

function rowWhoOf(f: FetchedParallelCard, nameTags: NameTagSet): RowWho {
  const players = namesToCompare(f.players ?? [], nameTags);
  return {
    players: players.length > 0 ? playersKey(players) : null,
    name: nameKey(cardNameToCompare(f.cardName, nameTags)),
  };
}

/**
 * Is a row the same who as an NB card? `rowsByWho` and `cardsByWho` are this
 * test as lookups; the three must agree.
 */
function sameWho(id: Identity, f: RowWho): boolean {
  if (id.kind === "number") return true;
  if (id.kind === "players") {
    return f.players !== null ? f.players === id.key : f.name === id.nameKey;
  }
  // A card with no recorded names: its title is the only string it kept.
  return id.key.length > 0 && f.name === id.key;
}

/** An index key: the variation flag and a who key. */
const flagged = (isVariation: boolean, key: string): string =>
  `${isVariation ? 1 : 0}\u0000${key}`;

/**
 * The rows at `positions`, looked up by who a card is (never a numbered team
 * card, which is any row). Positions come back in ascending order.
 */
function rowsByWho(
  positions: Iterable<number>,
  whoOfRow: (i: number) => RowWho,
  isVariationRow: (i: number) => boolean,
): (who: Identity, isVariation: boolean) => readonly number[] {
  const byPlayers = new Map<string, number[]>();
  const playerlessByName = new Map<string, number[]>();
  const byName = new Map<string, number[]>();
  for (const i of positions) {
    const row = whoOfRow(i);
    const isVariation = isVariationRow(i);
    if (row.players !== null) push(byPlayers, flagged(isVariation, row.players), i);
    else push(playerlessByName, flagged(isVariation, row.name), i);
    push(byName, flagged(isVariation, row.name), i);
  }
  return (who, isVariation) => {
    if (who.kind === "number") return [];
    if (who.kind === "name") {
      return who.key.length > 0 ? (byName.get(flagged(isVariation, who.key)) ?? []) : [];
    }
    const named = byPlayers.get(flagged(isVariation, who.key)) ?? [];
    const nameless = playerlessByName.get(flagged(isVariation, who.nameKey)) ?? [];
    if (nameless.length === 0) return named;
    if (named.length === 0) return nameless;
    return [...named, ...nameless].sort((a, b) => a - b);
  };
}

/**
 * NB readings looked up by the row they are the same who as. A numbered team
 * card names no player and is never found. A card's position can come back
 * more than once (one per reading).
 */
function cardsByWho(
  entries: Iterable<{ position: number; who: Identity; isVariation: boolean }>,
): (row: RowWho, isVariation: boolean) => ReadonlyArray<readonly number[]> {
  const byPlayers = new Map<string, number[]>();
  const playersByName = new Map<string, number[]>();
  const byName = new Map<string, number[]>();
  for (const { position, who, isVariation } of entries) {
    if (who.kind === "players") {
      push(byPlayers, flagged(isVariation, who.key), position);
      push(playersByName, flagged(isVariation, who.nameKey), position);
    } else if (who.kind === "name" && who.key.length > 0) {
      push(byName, flagged(isVariation, who.key), position);
    }
  }
  return (row, isVariation) => [
    (row.players !== null
      ? byPlayers.get(flagged(isVariation, row.players))
      : playersByName.get(flagged(isVariation, row.name))) ?? [],
    byName.get(flagged(isVariation, row.name)) ?? [],
  ];
}

/**
 * NEO-917 — which of `cards` are the same player(s) as a marketplace card, by
 * the linker's own name test (`sameWho`), whatever the variation? A card keyed
 * on its number alone (a numbered team card) names no player, so it is never
 * the same player as anything. A team card with no number is read by its title.
 * The cards are read once; the answer is their positions, in one or more lists
 * that may repeat.
 */
export function sameWhoFinder(
  cards: readonly LinkableNbCard[],
  nameTags: NameTagSet,
): (f: FetchedParallelCard) => ReadonlyArray<readonly number[]> {
  const find = cardsByWho(
    cards.flatMap((card, position) =>
      readingsOf(card).map((reading) => ({
        position,
        who: identityOf(reading, nameTags),
        isVariation: false,
      })),
    ),
  );
  return (f) => find(rowWhoOf(f, nameTags), false);
}

/**
 * NEO-1107 — a marketplace row read as a card, to ask the linker about it.
 * Shaped as a stored card would be: its roster, its team shape, its tags.
 */
export function rowAsCard(f: FetchedParallelCard, id: string): LinkableNbCard {
  const namesOnCard = (f.players ?? []).map((n) => n.trim()).filter(Boolean);
  return {
    id,
    cardNumber: f.cardNumber,
    cardName: f.cardName,
    namesOnCard,
    isTeamCard: namesOnCard.length === 0 && (f.teams?.length ?? 0) > 0,
    isVariation: fetchedIsVariation(f),
    ...(f.cardVariation?.trim() ? { cardVariation: f.cardVariation } : {}),
    attributes: tagsOfRow(f),
  };
}

/** Name suffixes that are not a surname: "Ken Griffey Jr." → "griffey". */
const NAME_SUFFIXES: ReadonlySet<string> = new Set(["jr", "sr", "ii", "iii", "iv"]);

/** Each name's surname, folded: its last word once suffixes are dropped. */
function surnamesOf(names: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const name of names) {
    const words = nameKey(name)
      .split(" ")
      .filter((w) => w.length > 0 && !NAME_SUFFIXES.has(w));
    const last = words[words.length - 1];
    if (last) out.add(last);
  }
  return out;
}

/** A marketplace card's names: its roster, else its title split on joiners. */
function fetchedNames(f: FetchedParallelCard, nameTags: NameTagSet): string[] {
  const players = namesToCompare(f.players ?? [], nameTags);
  return players.length > 0 ? players : cardNameToCompare(f.cardName, nameTags).split(/\s*[/|&]\s*/);
}

/**
 * The spelling fallback's name test (see the header): at least one surname in
 * common between the NB card's printed names (else its title) and the
 * marketplace card's.
 */
function namesLooselyAgree(card: Reading, f: FetchedParallelCard, nameTags: NameTagSet): boolean {
  const nbNames = namesToCompare(card.namesOnCard, nameTags);
  const mine = surnamesOf(nbNames.length > 0 ? nbNames : [cardNameToCompare(card.cardName, nameTags)]);
  if (mine.size === 0) return false;
  for (const surname of surnamesOf(fetchedNames(f, nameTags))) {
    if (mine.has(surname)) return true;
  }
  return false;
}

/**
 * Is a FETCHED marketplace card a variation of another? The one reading the
 * link uses, exported (NEO-325) so the Base match probe picks the "first card"
 * of a marketplace set by the same rule.
 */
export function fetchedIsVariation(
  f: Pick<FetchedParallelCard, "isVariation" | "cardVariation">,
): boolean {
  return f.isVariation === true || !!f.cardVariation?.trim();
}

/**
 * Trimmed, case kept; with `prefix` removed from the front when present (the
 * prefix itself is compared case-folded).
 */
function stripPrefixKeepCase(cardNumber: string, prefix: string | undefined): string {
  const n = cardNumber.trim();
  const p = prefix?.trim().toUpperCase();
  return p && n.toUpperCase().startsWith(p) && n.length > p.length ? n.slice(p.length) : n;
}

/**
 * The folded numbers that have more than one case-kept spelling in `numbers`
 * ("1a" and "1A"): their case-folded tiers would merge two printed numbers.
 */
function caseTwins(numbers: Iterable<string>): Set<string> {
  const spellings = new Map<string, Set<string>>();
  for (const n of numbers) {
    const folded = n.toUpperCase();
    const seen = spellings.get(folded);
    if (seen) seen.add(n);
    else spellings.set(folded, new Set([n]));
  }
  const twins = new Set<string>();
  for (const [folded, seen] of spellings) {
    if (seen.size > 1) twins.add(folded);
  }
  return twins;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(value);
  else map.set(key, [value]);
}

/**
 * `caseTwins`, read among the regular cards and among the variations apart: no
 * tier pairs one with the other, so "Ab-402" and its variation "AB-402" are not
 * twins (NEO-1107). Keyed by `twinKey`.
 */
function twinKeys(cards: readonly { number: string; isVariation: boolean }[]): Set<string> {
  return new Set(
    [false, true].flatMap((isVariation) =>
      [
        ...caseTwins(cards.filter((c) => c.isVariation === isVariation).map((c) => c.number)),
      ].map((folded) => twinKey(folded, isVariation)),
    ),
  );
}

function twinKey(folded: string, isVariation: boolean): string {
  return `${isVariation ? "v" : "r"}:${folded}`;
}

/** The NB side's case-only twins, as printed and as this side lists them (`twinKeys`). */
function nbTwinNumbers(
  nbCards: readonly LinkableNbCard[],
  nbPrefix: string | undefined,
): Set<string> {
  return new Set([
    ...twinKeys(
      nbCards.map((c) => ({
        number: stripPrefixKeepCase(c.cardNumber, nbPrefix),
        isVariation: c.isVariation,
      })),
    ),
    ...twinKeys(
      nbCards.flatMap((c) =>
        c.asListed
          ? [
              {
                number: stripPrefixKeepCase(c.asListed.cardNumber, nbPrefix),
                isVariation: fetchedIsVariation(c.asListed),
              },
            ]
          : [],
      ),
    ),
  ]);
}

/** The letters straight after a number's last digits, as printed ("401b" → "b"). */
function endLetters(cardNumber: string): string {
  return /\d([A-Za-z]+)$/.exec(cardNumber.trim())?.[1] ?? "";
}

/** The stem tier's key for a number, the side's prefix taken off. */
function stemKeyOf(cardNumber: string, prefix: string | undefined): string {
  return cardNumberStem(stripPrefixKeepCase(cardNumber, prefix).toUpperCase()).toUpperCase();
}

/**
 * NEO-917 — each number a printed number reduces to by taking a trailing run of
 * letters off its end ("SSSb1-ABA" → "SSSb1-AB", "SSSb1-A"): the numbers it
 * could be an ending of. Candidates only; `cardNumbersDifferByEnding` decides.
 */
function endingBases(printed: string): string[] {
  const bases: string[] = [];
  for (let end = printed.length - 1; end > 0; end--) {
    if (!/[A-Za-z]/.test(printed[end])) break;
    bases.push(printed.slice(0, end));
  }
  return bases;
}

/**
 * Link every NB card to at most one of `fetched`, under the guard.
 *
 * `prefixes.nb` is the `cardNumberPrefix` in force on the INSERT's chain,
 * `prefixes.fetched` the one on the PARALLEL's. Either may be absent.
 */
export function linkCardsToSide(
  nbCards: readonly LinkableNbCard[],
  fetched: readonly FetchedParallelCard[],
  prefixes: { nb?: string; fetched?: string } = {},
  options: LinkOptions,
): SideLinkResult {
  return link(nbCards, fetched, prefixes, options, nbTwinNumbers(nbCards, prefixes.nb));
}

/**
 * How many of `nbCards` claim a row by the full key when it is the only row:
 * what `linkCardsToSide(nbCards, [row], ...)` calls ambiguous or linked by key.
 * The cards are indexed once, and only those whose number (or, with no number,
 * who) can reach the row are linked, so asking row by row does not link every
 * card every time. `nbCards` ids are unique.
 */
export function rowClaimants(
  nbCards: readonly LinkableNbCard[],
  prefixes: { nb?: string; fetched?: string } = {},
  options: Pick<LinkOptions, "nameTags" | "variationNamesFrom">,
): (row: FetchedParallelCard) => number {
  const twins = nbTwinNumbers(nbCards, prefixes.nb);
  const byExact = new Map<string, number[]>();
  const byStem = new Map<string, number[]>();
  const unnumbered: Array<{ position: number; who: Identity; isVariation: boolean }> = [];
  nbCards.forEach((card, position) => {
    for (const reading of readingsOf(card)) {
      if (isNoNumber(reading.cardNumber)) {
        unnumbered.push({
          position,
          who: identityOf(reading, options.nameTags),
          isVariation: reading.isVariation,
        });
        continue;
      }
      push(byExact, reading.cardNumber.trim(), position);
      push(byStem, stemKeyOf(reading.cardNumber, prefixes.nb), position);
    }
  });
  const unnumberedByWho = cardsByWho(unnumbered);
  return (row) => {
    const near = isNoNumber(row.cardNumber)
      ? unnumberedByWho(rowWhoOf(row, options.nameTags), fetchedIsVariation(row))
      : [
          byExact.get(row.cardNumber.trim()) ?? [],
          byStem.get(stemKeyOf(row.cardNumber, prefixes.fetched)) ?? [],
        ];
    const positions = new Set<number>();
    for (const list of near) for (const position of list) positions.add(position);
    if (positions.size === 0) return 0;
    const result = link(
      [...positions].sort((a, b) => a - b).map((position) => nbCards[position]),
      [row],
      prefixes,
      // One row is part of a list.
      {
        nameTags: options.nameTags,
        variationNamesFrom: options.variationNamesFrom,
        partialList: true,
      },
      twins,
    );
    let claimants = 0;
    for (const outcome of result.outcomes.values()) {
      if (outcome.kind === "ambiguous" || (outcome.kind === "linked" && outcome.via === "key")) {
        claimants++;
      }
    }
    return claimants;
  };
}

/** `linkCardsToSide`, with the NB side's case twins read by the caller. */
function link(
  nbCards: readonly LinkableNbCard[],
  fetched: readonly FetchedParallelCard[],
  prefixes: { nb?: string; fetched?: string },
  options: LinkOptions,
  nbTwins: ReadonlySet<string>,
): SideLinkResult {
  // Three indexes over the fetched list, one per number tier. Indexed by
  // POSITION so two fetched rows that happen to share a ref (SportLots'
  // indistinguishable descriptions) stay two candidates and fail the guard.
  const exact = new Map<string, number[]>();
  const strippedKept = new Map<string, number[]>();
  const stripped = new Map<string, number[]>();
  const stem = new Map<string, number[]>();
  const fetchedSpellings: Array<{ number: string; isVariation: boolean }> = [];
  // NEO-1107 — a card with no number is in none of the number indexes.
  const unnumbered: number[] = [];
  fetched.forEach((f, i) => {
    if (isNoNumber(f.cardNumber)) {
      unnumbered.push(i);
      return;
    }
    push(exact, f.cardNumber.trim(), i);
    const kept = stripPrefixKeepCase(f.cardNumber, prefixes.fetched);
    fetchedSpellings.push({ number: kept, isVariation: fetchedIsVariation(f) });
    push(strippedKept, kept, i);
    const s = kept.toUpperCase();
    push(stripped, s, i);
    push(stem, stemKeyOf(f.cardNumber, prefixes.fetched), i);
  });
  // NEO-489 — a folded number with a case-only twin on either side ("1a"
  // and "1A") never uses the folded tiers: folding would merge two printed
  // numbers. Its cards link by a case-kept tier or not at all.
  const fetchedTwins = twinKeys(fetchedSpellings);

  // Each row's keys and each reading's identity, computed once: a row or a
  // card is looked up by them, never compared with every other one.
  const rowVariation = fetched.map((f) => fetchedIsVariation(f));
  const rowWhos = new Array<RowWho | undefined>(fetched.length);
  const whoOfRow = (i: number): RowWho =>
    (rowWhos[i] ??= rowWhoOf(fetched[i], options.nameTags));
  const identities = new Map<Reading, Identity>();
  const identify = (card: Reading): Identity => {
    let who = identities.get(card);
    if (!who) {
      who = identityOf(card, options.nameTags);
      identities.set(card, who);
    }
    return who;
  };
  const unnumberedByWho = rowsByWho(unnumbered, whoOfRow, (i) => rowVariation[i]);
  /** The NB cards by folded number, for `foldedByWho`. */
  const nbByFolded = new Map<string, LinkableNbCard[]>();
  for (const card of nbCards) {
    const numbers = [card.cardNumber, ...(card.asListed ? [card.asListed.cardNumber] : [])];
    for (const s of new Set(
      numbers.map((n) => stripPrefixKeepCase(n, prefixes.nb).toUpperCase()),
    )) {
      push(nbByFolded, s, card);
    }
  }

  const numberTiers = (card: Reading): Array<readonly number[] | undefined> => {
    if (isNoNumber(card.cardNumber)) return [];
    const kept = stripPrefixKeepCase(card.cardNumber, prefixes.nb);
    const s = kept.toUpperCase();
    const twin = twinKey(s, card.isVariation);
    if (fetchedTwins.has(twin) || nbTwins.has(twin)) {
      return [exact.get(card.cardNumber.trim()), strippedKept.get(kept)];
    }
    return [
      exact.get(card.cardNumber.trim()),
      strippedKept.get(kept),
      stripped.get(s),
      card.isVariation ? stemTier(card, s) : undefined,
    ];
  };
  /**
   * The stem's cards. A name this marketplace gave the card crosses two
   * different letters only when the names are equal.
   */
  const stemTier = (card: Reading, s: string): number[] => {
    const mine = variationLetters(s);
    return (stem.get(cardNumberStem(s).toUpperCase()) ?? []).filter((i) => {
      const theirs = variationLetters(
        stripPrefixKeepCase(fetched[i].cardNumber, prefixes.fetched),
      );
      return (
        card.namesBind === false ||
        !mine ||
        !theirs ||
        mine === theirs ||
        variationNamesEqual(card.cardVariation, fetched[i].cardVariation)
      );
    });
  };
  const namesBlock = (card: Reading, i: number): boolean =>
    card.namesBind !== false &&
    variationNamesDiffer(card.cardVariation, fetched[i].cardVariation);
  const sameVariation = (card: Reading, i: number): boolean =>
    rowVariation[i] === card.isVariation && !namesBlock(card, i);

  /** The full key: number tier, variation, and who. */
  const candidatesOf = (card: Reading): number[] => {
    const who = identify(card);
    const accept = (i: number): boolean =>
      sameVariation(card, i) && sameWho(who, whoOfRow(i));
    // No number: who is on it, among the cards with no number either.
    const tiers = isNoNumber(card.cardNumber)
      ? [unnumberedByWho(who, card.isVariation)]
      : numberTiers(card);
    for (const tier of tiers) {
      const hits = (tier ?? []).filter(accept);
      if (hits.length === 0) continue;
      if (hits.length > 1 && card.isVariation && card.cardVariation?.trim()) {
        // Several variations of one card by one player: the variation's own
        // name is the only thing left that can tell them apart, and it has to
        // leave exactly one.
        const named = hits.filter((i) =>
          variationNamesEqual(card.cardVariation, fetched[i].cardVariation),
        );
        if (named.length === 1) return named;
      }
      return hits;
    }
    return foldedByWho(card, accept);
  };

  /**
   * NEO-1107 — a number with a case-only twin, folded for its own player(s):
   * "SA-Jd" Jim Dodd is the list's "SA-JD" Jim Dodd though "SA-JD" is also Jo
   * Dane's. Only when that is the one row, and the one NB card, of theirs; among
   * one player's variations, the one of that name. Letters straight after the
   * digits must be as printed: "1a" and "1A" are two cards.
   */
  const foldedByWho = (card: Reading, accept: (i: number) => boolean): number[] => {
    if (isNoNumber(card.cardNumber) || identify(card).kind !== "players") return [];
    const s = stripPrefixKeepCase(card.cardNumber, prefixes.nb).toUpperCase();
    const named = (r: Reading, i: number): boolean =>
      variationNamesEqual(r.cardVariation, fetched[i].cardVariation);
    let hits = (stripped.get(s) ?? []).filter(accept);
    if (hits.length > 1 && card.isVariation) hits = hits.filter((i) => named(card, i));
    if (hits.length !== 1) return [];
    const row = hits[0];
    if (endLetters(card.cardNumber) !== endLetters(fetched[row].cardNumber)) return [];
    const theirs = (nbByFolded.get(s) ?? [])
      .map((c) =>
        readingsOf(c).filter(
          (r) => r.isVariation === card.isVariation && sameWho(identify(r), whoOfRow(row)),
        ),
      )
      .filter((readings) => readings.length > 0);
    if (theirs.length === 1) return hits;
    const sameName = theirs.filter((readings) => readings.some((r) => named(r, row)));
    return card.isVariation && named(card, row) && sameName.length === 1 ? hits : [];
  };

  /** The number alone (variation-aware): the first tier with any hit. */
  const numberCandidatesOf = (card: Reading): number[] => {
    for (const tier of numberTiers(card)) {
      const hits = (tier ?? []).filter((i) => sameVariation(card, i));
      if (hits.length > 0) return hits;
    }
    return [];
  };

  const readings = new Map(
    nbCards.map((c) => [c.id, readingsOf(c, options.variationNamesFrom?.has(c.id) ?? true)]),
  );
  /** The first reading that finds anything, and what it finds. */
  const firstHits = (
    card: LinkableNbCard,
    hitsOf: (reading: Reading) => readonly number[],
  ): { hits: readonly number[]; reading: Reading } => {
    for (const reading of readings.get(card.id) ?? []) {
      const hits = hitsOf(reading);
      if (hits.length > 0) return { hits, reading };
    }
    return { hits: [], reading: card };
  };

  // Every NB card that COUNTS a fetched card among its candidates claims it,
  // not only the cards with a single candidate: a fetched card two NB cards
  // could both be is not known to be either's.
  const candidates = new Map<string, readonly number[]>();
  const claimsByFetched = new Map<number, number>();
  // The tags of the reading that claimed, for the tie-break.
  const claimTags = new Map<string, string>();
  // Reachable by NUMBER at any tier, from any card — the reverse end of the
  // spelling fallback's guard, deliberately wider than the forward end.
  const numberReach = new Map<number, number>();
  for (const card of nbCards) {
    const { hits, reading } = firstHits(card, candidatesOf);
    candidates.set(card.id, hits);
    claimTags.set(card.id, tagKey(reading.attributes));
    for (const i of hits) {
      claimsByFetched.set(i, (claimsByFetched.get(i) ?? 0) + 1);
    }
    const reach = new Set<number>();
    for (const r of readings.get(card.id) ?? []) {
      for (const tier of numberTiers(r)) {
        for (const i of tier ?? []) if (sameVariation(r, i)) reach.add(i);
      }
    }
    for (const i of reach) numberReach.set(i, (numberReach.get(i) ?? 0) + 1);
  }

  // NEO-616 — the fetched cards by the remainder of their number, for the
  // prefix tier. The remainder is compared as printed (case kept), so a
  // case-only twin ("1a" / "1A") is never folded onto the other.
  const byRemainder = new Map<string, number[]>();
  fetched.forEach((f, i) => {
    const split = splitCardNumberPrefix(f.cardNumber);
    if (split) push(byRemainder, split.remainder, i);
  });
  const prefixCandidatesOf = (card: Reading): number[] => {
    const split = splitCardNumberPrefix(card.cardNumber);
    if (!split) return [];
    const who = identify(card);
    return (byRemainder.get(split.remainder) ?? []).filter(
      (i) =>
        cardNumbersDifferOnlyByPrefix(card.cardNumber, fetched[i].cardNumber) &&
        sameVariation(card, i) &&
        sameWho(who, whoOfRow(i)),
    );
  };

  // NEO-917 — the fetched cards by the number they extend (each way a trailing
  // run of letters can come off) and by the number as printed, for the ending
  // tier. As printed, case kept, like the prefix tier.
  const byPrinted = new Map<string, number[]>();
  const byEndingBase = new Map<string, number[]>();
  fetched.forEach((f, i) => {
    const printed = exactChecklistNumber(f.cardNumber);
    push(byPrinted, printed, i);
    for (const base of endingBases(printed)) push(byEndingBase, base, i);
  });
  const endingCandidatesOf = (card: Reading): number[] => {
    const who = identify(card);
    // A numbered team card is keyed on its number alone: no player to be "the same".
    if (who.kind === "number") return [];
    if (card.cardNumber.trim().length > MAX_CARD_NUMBER_LENGTH) return [];
    const printed = exactChecklistNumber(card.cardNumber);
    const near = new Set<number>(byEndingBase.get(printed) ?? []);
    for (const base of endingBases(printed)) {
      for (const i of byPrinted.get(base) ?? []) near.add(i);
    }
    return [...near]
      .filter(
        (i) =>
          fetched[i].cardNumber.trim().length <= MAX_CARD_NUMBER_LENGTH &&
          cardNumbersDifferByEnding(card.cardNumber, fetched[i].cardNumber) &&
          sameVariation(card, i) &&
          sameWho(who, whoOfRow(i)),
      )
      .sort((a, b) => a - b);
  };

  // NEO-1107 — tags break a tie, and only a tie: a card with several
  // candidates, or a candidate with several claimants, drops the pairs whose
  // tags differ when it has one whose tags are equal.
  const fetchedTags = fetched.map((f) => tagKey(tagsOfRow(f)));
  // A side whose rows carry no tag says nothing about tags: its ties stay ties.
  const sideHasTags = fetchedTags.some((t) => t !== "");
  const tagsEqual = (id: string, i: number): boolean =>
    sideHasTags && claimTags.get(id) === fetchedTags[i];
  const rowsWithEqualClaim = new Set<number>();
  for (const [id, hits] of candidates) {
    for (const i of hits) if (tagsEqual(id, i)) rowsWithEqualClaim.add(i);
  }
  const narrowed = new Map<string, readonly number[]>();
  const narrowedClaims = new Map<number, number>();
  for (const [id, hits] of candidates) {
    const cardTied = hits.length > 1 && hits.some((i) => tagsEqual(id, i));
    const kept = hits.filter(
      (i) =>
        tagsEqual(id, i) ||
        !(cardTied || ((claimsByFetched.get(i) ?? 0) > 1 && rowsWithEqualClaim.has(i))),
    );
    narrowed.set(id, kept);
    for (const i of kept) narrowedClaims.set(i, (narrowedClaims.get(i) ?? 0) + 1);
  }

  const outcomes = new Map<string, CardLinkOutcome>();
  const taken = new Set<number>();
  for (const card of nbCards) {
    const hits = candidates.get(card.id) ?? [];
    const kept = narrowed.get(card.id) ?? [];
    if (hits.length === 0) {
      outcomes.set(card.id, { kind: "none" });
    } else if (
      kept.length === 1 &&
      narrowedClaims.get(kept[0]) === 1 &&
      // What narrowing left alone must be an equal-tags pair: a tie is never
      // settled by elimination onto a card with other tags.
      (tagsEqual(card.id, kept[0]) || (hits.length === 1 && claimsByFetched.get(kept[0]) === 1))
    ) {
      outcomes.set(card.id, { kind: "linked", card: fetched[kept[0]], via: "key" });
      taken.add(kept[0]);
    } else {
      // Two candidates for this card, or one candidate two cards want.
      outcomes.set(card.id, { kind: "ambiguous" });
    }
  }

  // Second chances. Each proposes; a fetched card proposed twice, or already
  // taken, or wanted by any card's full key, is refused for everyone.
  const proposals = new Map<number, Array<{ id: string; via: LinkVia }>>();
  const propose = (id: string, i: number, via: LinkVia) => {
    const list = proposals.get(i);
    if (list) list.push({ id, via });
    else proposals.set(i, [{ id, via }]);
  };
  // NEO-616 — the prefix tier's candidates, for every unlinked card, and how
  // many such cards each fetched card is a candidate of (the reverse end of
  // its exactly-one guard). Settled first, on its own.
  const prefixHits = new Map<string, readonly number[]>();
  const prefixReach = new Map<number, number>();
  for (const card of nbCards) {
    // Every card not already linked by its key counts, an ambiguous one too:
    // one that is an equally good candidate for the fetched card is a tie.
    if (outcomes.get(card.id)?.kind === "linked") continue;
    const { hits } = firstHits(card, prefixCandidatesOf);
    prefixHits.set(card.id, hits);
    for (const i of hits) prefixReach.set(i, (prefixReach.get(i) ?? 0) + 1);
  }
  // NEO-917 — the ending tier, only for an unlinked card with no prefix
  // candidate and fetched cards that are no card's prefix candidate, with its
  // own reach count. A fetched card it found for a card left unlinked is a tie
  // if no link takes it (see `tied`).
  const endingHits = new Map<string, readonly number[]>();
  const endingReach = new Map<number, number>();
  const endingReached = new Set<number>();
  for (const card of nbCards) {
    if (outcomes.get(card.id)?.kind === "linked") continue;
    if ((prefixHits.get(card.id) ?? []).length > 0) continue;
    if (options.noEndingFor?.has(card.id)) continue;
    const { hits } = firstHits(card, (r) =>
      endingCandidatesOf(r).filter((i) => !prefixReach.has(i)),
    );
    endingHits.set(card.id, hits);
    for (const i of hits) {
      endingReach.set(i, (endingReach.get(i) ?? 0) + 1);
      endingReached.add(i);
    }
  }
  for (const card of nbCards) {
    const outcome = outcomes.get(card.id);
    if (outcome?.kind === "none") {
      // Spelling: exactly one by number, reachable by number from this card
      // alone, no card's full key wants it, and a surname agrees — never a
      // different player on the same number.
      const { hits: byNumber, reading } = firstHits(card, numberCandidatesOf);
      if (
        byNumber.length === 1 &&
        numberReach.get(byNumber[0]) === 1 &&
        (claimsByFetched.get(byNumber[0]) ?? 0) === 0 &&
        namesLooselyAgree(reading, fetched[byNumber[0]], options.nameTags)
      ) {
        propose(card.id, byNumber[0], "number");
        continue;
      }
      // Prefix: only the prefix of the number differs, the players are the
      // same, exactly one candidate each way.
      const byPrefix = prefixHits.get(card.id) ?? [];
      if (
        byPrefix.length === 1 &&
        prefixReach.get(byPrefix[0]) === 1 &&
        (claimsByFetched.get(byPrefix[0]) ?? 0) === 0 &&
        // A card the number spelling reaches is that card's to propose; the
        // prefix tier never cancels a link the number tier makes.
        (numberReach.get(byPrefix[0]) ?? 0) === 0
      ) {
        propose(card.id, byPrefix[0], "prefix");
        continue;
      }
      // Ending (NEO-917): the same guards, for a card with no prefix candidate.
      const byEnding = endingHits.get(card.id) ?? [];
      if (
        byEnding.length === 1 &&
        endingReach.get(byEnding[0]) === 1 &&
        (claimsByFetched.get(byEnding[0]) ?? 0) === 0 &&
        (numberReach.get(byEnding[0]) ?? 0) === 0
      ) {
        propose(card.id, byEnding[0], "ending");
      }
    } else if (outcome?.kind === "ambiguous" && options.earlierRefsByKey) {
      const earlier = options.earlierRefsByKey.get(cardKey(card, options.nameTags));
      if (!earlier || earlier.size === 0) continue;
      const held = (candidates.get(card.id) ?? []).filter((i) =>
        earlier.has(fetched[i].ref),
      );
      if (held.length === 1) propose(card.id, held[0], "earlierLink");
    }
  }
  for (const [i, list] of proposals) {
    if (list.length !== 1 || taken.has(i)) continue;
    const { id, via } = list[0];
    outcomes.set(id, { kind: "linked", card: fetched[i], via });
    taken.add(i);
  }

  // NEO-1107 — the name tier, last: only for a card nothing else reached.
  const stemOf = (cardNumber: string, prefix: string | undefined): string =>
    cardNumberStem(stripPrefixKeepCase(exactChecklistNumber(cardNumber), prefix)).toUpperCase();
  // Walked from the rows nothing took or claimed, so a build whose rows are
  // all spoken for costs nothing here. Never over part of a side.
  const open = options.partialList
    ? []
    : fetched.flatMap((_, i) =>
        taken.has(i) || (claimsByFetched.get(i) ?? 0) > 0 ? [] : [i],
      );
  if (open.length > 0) {
    // The NB cards and the rows by who, so each open row looks its namesakes up.
    const namesakesOf = cardsByWho(
      nbCards.flatMap((card, position) =>
        (readings.get(card.id) ?? []).map((r) => ({
          position,
          who: identify(r),
          isVariation: r.isVariation,
        })),
      ),
    );
    const rowsOf = rowsByWho(fetched.keys(), whoOfRow, (i) => rowVariation[i]);
    for (const i of open) {
      if (taken.has(i)) continue;
      // Exactly one card: a second one, anywhere in the lists, ends the look.
      let position: number | undefined;
      const onlyOne = namesakesOf(whoOfRow(i), rowVariation[i]).every((list) =>
        list.every((found) => (position ??= found) === found),
      );
      if (!onlyOne || position === undefined) continue;
      const card = nbCards[position];
      if (outcomes.get(card.id)?.kind !== "none") continue;
      const { hits, reading } = firstHits(card, (r) => rowsOf(identify(r), r.isVariation));
      if (hits.length !== 1 || hits[0] !== i) continue;
      if (namesBlock(reading, i)) continue;
      if (cardNumberClass(reading.cardNumber) === cardNumberClass(fetched[i].cardNumber)) continue;
      // One stem, a variation letter added or changed: left unlinked.
      if (stemOf(reading.cardNumber, prefixes.nb) === stemOf(fetched[i].cardNumber, prefixes.fetched)) {
        continue;
      }
      outcomes.set(card.id, { kind: "linked", card: fetched[i], via: "name" });
      taken.add(i);
    }
  }

  const ownNumbers = new Map<string, string>();
  for (const card of nbCards) {
    const outcome = outcomes.get(card.id);
    if (outcome?.kind !== "linked") continue;
    const printed = outcome.card.cardNumber;
    if (
      card.asListed &&
      exactChecklistNumber(card.asListed.cardNumber) === exactChecklistNumber(printed)
    ) {
      continue;
    }
    const mine = stripPrefixKeepCase(card.cardNumber, prefixes.nb).toUpperCase();
    const theirs = stripPrefixKeepCase(printed, prefixes.fetched).toUpperCase();
    const otherLetter =
      card.isVariation && mine !== theirs && cardNumberStem(mine) === cardNumberStem(theirs);
    if (
      outcome.via === "prefix" ||
      outcome.via === "ending" ||
      outcome.via === "name" ||
      otherLetter
    ) {
      ownNumbers.set(card.id, printed.trim());
    }
  }

  let linked = 0;
  let ambiguous = 0;
  let none = 0;
  for (const outcome of outcomes.values()) {
    if (outcome.kind === "linked") linked++;
    else if (outcome.kind === "ambiguous") ambiguous++;
    else none++;
  }
  const unclaimed = fetched.filter(
    (_, i) =>
      !taken.has(i) && (claimsByFetched.get(i) ?? 0) === 0 && !endingReached.has(i),
  );
  const tied = fetched.filter(
    (_, i) =>
      !taken.has(i) && (claimsByFetched.get(i) ?? 0) === 0 && endingReached.has(i),
  );
  const contested = fetched.filter(
    (_, i) => !taken.has(i) && (claimsByFetched.get(i) ?? 0) > 0,
  );
  return {
    outcomes,
    linked,
    ambiguous,
    none,
    unclaimed,
    tied,
    contested,
    ownNumbers,
  };
}
