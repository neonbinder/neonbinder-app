/**
 * NEO-939 — finding a scanned card under a wide pick: which players a read
 * name means, whether a card number agrees, and which one set leads.
 *
 * Pure: the caller does every database read and passes plain rows. The rules
 * are a port of the locked matching run behind NEO-939 and were measured as
 * written, so a change here is a rule change, not a tidy-up. Where they differ
 * from another NB normaliser (names, numbers) that is deliberate: keep these.
 *
 * The key table writer must build its number columns with `numberKey`,
 * `numberTail` and `numberPrefix`, so a stored key and a read number are cut
 * the same way.
 */

import { foldNameText } from "../../lib/entities/normalize-name";

/** Read names looked up as players, counted before short ones are skipped. */
export const FIND_MAX_PLAYER_NAMES = 4;
/** A name shorter than this once normalised is not looked up. */
export const FIND_MIN_NAME_LENGTH = 3;
/** Read names tried in the text fallback. */
export const FIND_MAX_TEXT_NAMES = 3;
/** Players read from the name search. */
export const FIND_PLAYER_SEARCH_LIMIT = 10;
/** Rows read per text fallback query. */
export const FIND_TEXT_SEARCH_LIMIT = 300;

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/** Every dash but the ASCII one: the shared fold would make each a space. */
const LONG_DASHES = /[\u2010-\u2015]/g;

/**
 * Accents stripped by the shared fold (NEO-643); letters, digits and spaces
 * only; lower case. A dash of any kind is deleted, so "Smith–Jones" read off a
 * card is still "Smith-Jones".
 */
export function normalizeFindName(name: string | null | undefined): string {
  return foldNameText((name || "").replace(LONG_DASHES, ""))
    .replace(/[^a-z0-9 ]/g, "")
    .trim();
}

/** The read names to look up as players. */
export function findLookupNames(
  names: ReadonlyArray<string | null | undefined>,
): string[] {
  return names
    .filter((n): n is string => !!n)
    .slice(0, FIND_MAX_PLAYER_NAMES)
    .filter((n) => normalizeFindName(n).length >= FIND_MIN_NAME_LENGTH);
}

/** Does this player answer a read name, by name or by alias? */
export function playerAnswersName(
  readName: string,
  player: {
    name: string;
    aliases?: ReadonlyArray<string | { name: string }> | null;
  },
): boolean {
  const want = normalizeFindName(readName);
  return (
    normalizeFindName(player.name) === want ||
    (player.aliases || []).some(
      (a) => normalizeFindName(typeof a === "string" ? a : a.name) === want,
    )
  );
}

/**
 * The text searches to run when the player lookup found no card at all: one
 * per name, "<name> <number>".
 */
export function findTextQueries(
  names: ReadonlyArray<string | null | undefined>,
  cardNumber: string | null | undefined,
): string[] {
  return names
    .filter((n): n is string => !!n)
    .slice(0, FIND_MAX_TEXT_NAMES)
    .map((n) => `${n} ${cardNumber || ""}`);
}

// ---------------------------------------------------------------------------
// Card numbers
// ---------------------------------------------------------------------------

/** The full key: upper case, A-Z and 0-9 only. */
export function numberKey(cardNumber: string | null | undefined): string {
  return (cardNumber || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** The last segment after "-" or a space, upper case. */
export function numberTail(cardNumber: string | null | undefined): string {
  return (String(cardNumber || "").split(/[-\s]/).pop() || "").toUpperCase();
}

/** Every segment before the last, joined; "" when there is only one. */
export function numberPrefix(cardNumber: string | null | undefined): string {
  const parts = String(cardNumber || "").toUpperCase().split(/[-\s]/);
  return parts.length > 1 ? parts.slice(0, -1).join("") : "";
}

/**
 * How well a card's number agrees with the number read: 2 for the same full
 * key, 1 for the same tail, 0 for neither. A tail match is refused when both
 * numbers carry a prefix and the prefixes differ (SMLB-27 against HFA-27).
 */
export function scoreCardNumber(
  readNumber: string | null | undefined,
  cardNumber: string | null | undefined,
): 0 | 1 | 2 {
  const want = numberKey(readNumber);
  if (numberKey(cardNumber) === want) return 2;
  if (!want || numberTail(cardNumber) !== numberTail(readNumber)) return 0;
  const cardPrefix = numberPrefix(cardNumber);
  const readPrefix = numberPrefix(readNumber);
  return cardPrefix && readPrefix && cardPrefix !== readPrefix ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

/** The words of a title: runs of a-z and 0-9 after lower-casing. */
export function wordSet(text: string | null | undefined): Set<string> {
  return new Set((text || "").toLowerCase().match(/[a-z0-9]+/g) ?? []);
}

/** The four-digit years in the read copyright line. */
export function readYears(
  copyrightYear: string | number | null | undefined,
): string[] {
  return String(copyrightYear || "").match(/\p{Nd}{4}/gu) ?? [];
}

/**
 * Two decimal places, rounding the binary value as the locked run did: an
 * exact half (only ever an odd eighth: 0.125, 0.375, ...) goes to the even
 * neighbour, where `toFixed` alone would always take the higher one.
 */
export function roundShare(value: number): number {
  const eighths = value * 8;
  if (Number.isInteger(eighths) && eighths % 2 !== 0) {
    const lower = Math.floor(value * 100);
    return (lower % 2 === 0 ? lower : lower + 1) / 100;
  }
  return Number(value.toFixed(2));
}

/** One candidate card: its number agreed, and it sits inside the pick. */
export interface IntakeFindHit {
  cardId: string;
  /** The row whose checklist holds the card. */
  versionId: string;
  /** The set the version belongs to. */
  setId: string;
  /** The set row's name. */
  setName: string;
  /** The set's year row value ("2026", "2025-26"). */
  setYear: string;
  /** From {@link scoreCardNumber}; a 0 card is not a hit. */
  score: 1 | 2;
}

export interface IntakeFoundVersion {
  versionId: string;
  /** The hits in this version at the set's best number score. */
  cardIds: string[];
}

export type IntakeRanking =
  | { kind: "notFound" }
  /** Two or more sets lead together: listed, never picked between. */
  | { kind: "tie"; setIds: string[] }
  | { kind: "found"; setId: string; versions: IntakeFoundVersion[] };

/** Compared left to right, higher wins. */
type SetScore = [
  yearRead: number,
  wordShare: number,
  numberScore: number,
  wordsMissing: number,
];

function compareScores(a: SetScore, b: SetScore): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/**
 * Rank the candidates' sets and list the leading set's versions.
 *
 * A set scores on, in order: its year is among the years read; the share of
 * its name's words found in the read set wording plus insert title (2
 * places); the best number score among its hits; fewer of its name's words
 * missing. One set must lead alone.
 */
export function rankIntakeFind(
  read: {
    setText?: string | null;
    insertTitle?: string | null;
    copyrightYear?: string | number | null;
  },
  hits: ReadonlyArray<IntakeFindHit>,
): IntakeRanking {
  const words = new Set([...wordSet(read.setText), ...wordSet(read.insertTitle)]);
  const years = readYears(read.copyrightYear);

  const scores = new Map<string, SetScore>();
  for (const hit of hits) {
    const name = wordSet(hit.setName);
    let shared = 0;
    for (const word of name) if (words.has(word)) shared++;
    const score: SetScore = [
      years.includes(hit.setYear.slice(0, 4)) ? 1 : 0,
      // A set name with no a-z or 0-9 word shares nothing.
      name.size ? roundShare(shared / name.size) : 0,
      hit.score,
      shared - name.size,
    ];
    const held = scores.get(hit.setId);
    if (!held || compareScores(score, held) > 0) scores.set(hit.setId, score);
  }
  if (scores.size === 0) return { kind: "notFound" };

  let best: SetScore | undefined;
  for (const score of scores.values()) {
    if (!best || compareScores(score, best) > 0) best = score;
  }
  const top = [...scores]
    .filter(([, score]) => compareScores(score, best!) === 0)
    .map(([setId]) => setId);
  if (top.length > 1) return { kind: "tie", setIds: top };

  const inSet = hits.filter((hit) => hit.setId === top[0]);
  const bestNumber = Math.max(...inSet.map((hit) => hit.score));
  const byVersion = new Map<string, Set<string>>();
  for (const hit of inSet) {
    if (hit.score !== bestNumber) continue;
    let cards = byVersion.get(hit.versionId);
    if (!cards) byVersion.set(hit.versionId, (cards = new Set()));
    cards.add(hit.cardId);
  }
  return {
    kind: "found",
    setId: top[0],
    versions: [...byVersion.keys()]
      .sort()
      .map((versionId) => ({ versionId, cardIds: [...byVersion.get(versionId)!] })),
  };
}
