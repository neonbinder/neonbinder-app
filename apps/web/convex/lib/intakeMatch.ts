/**
 * NEO-379 — match one scanned front/back pair to a card in a set variant.
 *
 * Pure and string-only, so the rules and the thresholds can be unit tested
 * and later tuned on real scans without a Convex harness. The Convex side
 * (`convex/intakeRuns.ts`) loads the variant's `cardChecklist` rows, turns
 * them into `IntakeCandidate`s and stores what this returns.
 *
 * The rules come from the product invariant (CLAUDE.md, 7 and 8):
 *
 *   - The card number ranks above the player, but nothing is keyed on a
 *     number without an exactly-one-match guard. A number shared by two
 *     cards picks one only when the player names exactly one of them.
 *   - A number/player disagreement is a likely misread. The number's card is
 *     proposed (it ranks higher), but the band is "check" and the reason says
 *     why, so the collector decides. It is never settled silently.
 *   - A tie (a number or a player that fits more than one card) leaves the
 *     pair UNMATCHED, with the tied cards as candidates. Never the first one.
 *
 * Variations (the same card with a different picture, `variationOfCardId`)
 * share their parent's number. A number hit on a parent and its variations is
 * one card, not a tie: the parent is proposed and the variations are listed
 * so the screen can switch between them (V in the CLI).
 */

import { parseSerial } from "./intakeVerdict";
import { playerNamesMatch, teamNamesMatch } from "./pairing/names";

/** What preprocess read off the pair. Any field may be missing. */
export interface IntakeRead {
  cardNumber: string | null;
  /** Every player name read off either side, front first. */
  players: string[];
  team: string | null;
}

/** One `cardChecklist` row of the variant, reduced to what matching reads. */
export interface IntakeCandidate {
  id: string;
  cardNumber: string;
  /** The names printed on the card (`playerLinks[].nameOnCard`, `cardName`). */
  names: string[];
  team?: string | null;
  /** Set when this row is a variation of another row in the variant. */
  variationOf?: string | null;
}

export type IntakeBand = "matched" | "check" | "none";

/**
 * Why the matcher decided what it did. A closed vocabulary so the screen can
 * word it for a collector and the thresholds can be measured per reason.
 */
export type IntakeReason =
  | "numberAndPlayer" // the number names one card and the player agrees
  | "numberOnly" // the number names one card; no player was read
  | "playerUnconfirmed" // the number names one card; the player read matches no card
  | "numberPlayerConflict" // the number names one card, the player names another
  | "numberSharedPlayerPicked" // several cards share the number; the player picked one
  | "numberShared" // several cards share the number and nothing picked one
  | "numberFuzzy" // only a look-alike reading of the number (O/0, I/1) found the card
  | "playerOnly" // no number hit; the player names exactly one card
  | "playerShared" // no number hit; the player fits several cards
  | "noMatch" // something was read, nothing in the variant fits
  | "nothingRead" // neither a number nor a player was read
  // Set by the Convex side, never by `matchIntakePair`:
  | "noVariant" // the run has no variant yet, so nothing was matched
  | "byUser"; // the collector picked the card

export interface IntakeMatchResult {
  /** The proposed card, or null when no card is proposed. */
  cardId: string | null;
  /** 0 to 100. */
  confidence: number;
  band: IntakeBand;
  reason: IntakeReason;
  /** Cards the collector may mean, best first. Includes `cardId` when set. */
  candidates: string[];
  /** Variations of the proposed card, for switching with V. */
  variations: string[];
}

/** At or above this a proposed card is "matched"; below it, "check this". */
export const INTAKE_MATCHED_MIN = 85;
/** Below this no card is proposed at all. */
export const INTAKE_NONE_BELOW = 20;
/** How many candidates a pair carries to the screen. */
export const INTAKE_MAX_CANDIDATES = 8;

/** The band for a proposal. The one rule; the demo intake reads it too. */
export function intakeBandFor(cardId: string | null, confidence: number): IntakeBand {
  if (!cardId || confidence < INTAKE_NONE_BELOW) return "none";
  return confidence >= INTAKE_MATCHED_MIN ? "matched" : "check";
}

/**
 * NEO-939 — a pair's check state as a screen and the bulk saves read it: a pair
 * still waiting for its check is "pending", never answered. On a wide run that
 * is any unanswered pair with no check yet (never one the collector picked: it
 * is not checked). On a single checklist it is any row that has a
 * `checkAttempt` and no answer: one the sync has just made, or one whose check
 * was withdrawn and is not yet queued again. A row from before this has no
 * `checkAttempt` and never waits.
 */
export function intakeShownCheckState<State extends string>(
  row: {
    checkState?: State;
    checkAttempt?: number;
    versionBand?: string;
    byUser?: boolean;
    setAside?: boolean;
    savedAt?: number;
  },
  wide: boolean,
): State | "pending" | undefined {
  if (row.checkState !== undefined || row.savedAt !== undefined || row.setAside) return row.checkState;
  const waiting = wide ? row.versionBand === undefined && !row.byUser : row.checkAttempt !== undefined;
  return waiting ? "pending" : undefined;
}

/** The two bulk saves: "Save N Matched" and "Save N Likely Base" (NEO-939). */
export type IntakeBulkGroup = "matched" | "likelyBase";

/**
 * NEO-939 — which bulk save takes an open pair, or null for neither: it must
 * name a card, and it goes by its band. A wide run's Likely Base is its own
 * group, never Matched. A pair still being read, or waiting to be
 * (`intakeShownCheckState`), waits, or its serial number would not be on the
 * copy. On a single checklist (`oneChecklist`), a pair still carrying a wide
 * pick's verdict (a kept Likely Base or Check this) is in neither. NEO-1073: a
 * tile of several scans is in one only when every scan is in the same one.
 */
export function intakeBulkGroup(row: {
  cardId?: string;
  band: IntakeBand;
  versionBand?: "matched" | "likelyBase" | "checkThis";
  setAside?: boolean;
  savedAt?: number;
  checkState?: "pending" | "done" | "failed" | "capped";
}, oneChecklist = false): IntakeBulkGroup | null {
  if (row.checkState === "pending") return null;
  if (oneChecklist && row.versionBand !== undefined) return null;
  if (!row.cardId || row.savedAt !== undefined || row.setAside) return null;
  if (row.versionBand === "likelyBase") return "likelyBase";
  return row.band === "matched" ? "matched" : null;
}

/** What tiling reads of a pair's match row. */
export interface IntakeTileRow {
  _creationTime: number;
  cardId?: string;
  /** "Different Cards" was pressed on the tile this scan was in. */
  repeatIsSecondCopy?: boolean;
  serialNumber?: string;
  setAside?: boolean;
  savedAt?: number;
  byUser?: boolean;
  versionBand?: string;
  checkState?: "pending" | "done" | "failed" | "capped";
  checkAttempt?: number;
}

/**
 * NEO-1073 — a run's open scans as tiles: one card scanned more than once is one
 * tile, counted by its scans. Jason: "We should assume it increases the quantity
 * of the existing scan and provide a button that says "Different Cards" to split
 * them apart."
 *
 * A tile is the open rows naming one card. A row with no card, a saved one, a
 * set-aside one and (`wide`) one still being checked are in no tile. A row with
 * a serial number, and every row of a card `ownLine` names (a raw 1 of 1), is a
 * tile of its own. A row "Different Cards" was pressed on keeps to a tile of its
 * own too; an unmarked scan of its card joins the first such tile.
 *
 * Each tile is in the order its rows were created, so its first is its lead.
 * `rows` are a whole run's, or every row of the cards asked about.
 */
export function intakeTiles<Row extends IntakeTileRow>(
  rows: ReadonlyArray<Row>,
  { wide, ownLine }: { wide: boolean; ownLine: (cardId: NonNullable<Row["cardId"]>) => boolean },
): Row[][] {
  const tiles: Row[][] = [];
  const byCard = new Map<string, Row[]>();
  for (const row of [...rows].sort((a, b) => a._creationTime - b._creationTime)) {
    if (!row.cardId || row.savedAt !== undefined || row.setAside) continue;
    if (wide && intakeShownCheckState(row, wide) === "pending") continue;
    if (row.serialNumber?.trim() || ownLine(row.cardId as NonNullable<Row["cardId"]>)) {
      tiles.push([row]);
      continue;
    }
    const group = byCard.get(row.cardId);
    if (group) group.push(row);
    else byCard.set(row.cardId, [row]);
  }
  for (const group of byCard.values()) {
    const [first, ...apart] = group.filter((row) => row.repeatIsSecondCopy);
    if (!first) {
      tiles.push(group);
      continue;
    }
    tiles.push(group.filter((row) => row === first || !row.repeatIsSecondCopy));
    tiles.push(...apart.map((row) => [row]));
  }
  return tiles;
}

/** What `intakeAsksRepeat` reads of a pair's match row. */
export interface IntakeRepeatRow {
  pairId: string;
  frontIndex: number;
  serialNumber?: string;
  repeatIsSecondCopy?: boolean;
  setAside?: boolean;
  savedAt?: number;
}

/**
 * NEO-939 — a wide run, or one narrowed from wide: a SAVED scan comes before
 * any unsaved one, whatever the scan order, so a re-scan of a saved card is
 * always asked about.
 */
export function intakeSavedPairOwns(run: { variantId?: string; scope?: unknown; wasWide?: boolean }): boolean {
  return (run.variantId === undefined && run.scope !== undefined) || run.wasWide === true;
}

/**
 * NEO-1102 — a saved line's printed sticker count once `printed` is in: the
 * larger of what it had and what arrived, never past the copies the run put on
 * the line. The record mutation stores this, and the screen shows it at once.
 */
export function intakePrintedCount(had: number | undefined, printed: number, saved: number | undefined): number {
  return Math.max(had ?? 0, Math.min(printed, saved ?? 1));
}

/**
 * NEO-1073 — "This card is already in this run", asked for the two repeats that
 * can't be taken as two copies: a raw 1 of 1 (`oneOfOne`), and a serial number
 * an earlier scan of the card has too. Every other repeat just counts.
 *
 * `cardRows` is every row of the run naming the row's card. Earlier is scan
 * order, and a saved scan comes first whatever its order, unless "Second copy"
 * was answered on it (under `savedOwns` even then). A set-aside scan is not in
 * the run, and "Second copy" (`repeatIsSecondCopy`) answers it.
 */
export function intakeAsksRepeat(
  row: IntakeRepeatRow,
  cardRows: ReadonlyArray<IntakeRepeatRow>,
  { oneOfOne, savedOwns, serialNumber = row.serialNumber }: { oneOfOne: boolean; savedOwns: boolean; serialNumber?: string },
): boolean {
  if (row.repeatIsSecondCopy || row.setAside || row.savedAt !== undefined) return false;
  const serial = serialNumber?.trim();
  if (!serial && !oneOfOne) return false;
  return cardRows.some(
    (other) =>
      other.pairId !== row.pairId &&
      !other.setAside &&
      ((other.savedAt !== undefined && (savedOwns || !other.repeatIsSecondCopy)) || other.frontIndex < row.frontIndex) &&
      (oneOfOne || sameSerial(other.serialNumber, serial)),
  );
}

/** "03/50" and "3/50" are one serial. Text that doesn't parse is compared trimmed. */
function sameSerial(a: string | undefined, b: string | undefined): boolean {
  const [one, other] = [parseSerial(a), parseSerial(b)];
  if (one && other) return one.copy === other.copy && one.printRun === other.printRun;
  return a?.trim() === b?.trim();
}

/** The pill a row wears, least sure first. A wide pick's comes from its check. */
const SURENESS = { none: 0, check: 1, checkThis: 1, likelyBase: 2, matched: 3 } as const;

/** NEO-1073 — the scan whose band a tile shows: its least sure, the earliest of equals. */
export function intakeLeastSure<
  Row extends { band: IntakeBand; versionBand?: "matched" | "likelyBase" | "checkThis" },
>(rows: readonly [Row, ...Row[]]): Row {
  const sureness = (row: Row) => SURENESS[row.versionBand ?? row.band];
  return rows.reduce((least, row) => (sureness(row) < sureness(least) ? row : least), rows[0]);
}

/**
 * The comparable form of a card number: upper case, no spaces, no leading
 * "#" or "No.", and leading zeros dropped from each run of digits ("007" and
 * "7" are one number). Hyphens and letter prefixes stay, because an auto or
 * relic number ("RA-MT", "PR-12") is the prefix as much as the digits.
 */
export function normalizeIntakeCardNumber(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/^(#|NO\.?)/, "")
    .replace(/\d+/g, (digits) => digits.replace(/^0+(?=\d)/, ""));
}

/**
 * The look-alike form, for a fallback only: the characters OCR swaps most
 * (O/0, I/L/1, S/5, B/8, Z/2) folded to digits. A hit through this form is
 * never "matched" on its own.
 */
function foldLookAlikes(normalized: string): string {
  return normalized
    .replace(/[O]/g, "0")
    .replace(/[IL]/g, "1")
    .replace(/[S]/g, "5")
    .replace(/[B]/g, "8")
    .replace(/[Z]/g, "2")
    .replace(/\d+/g, (digits) => digits.replace(/^0+(?=\d)/, ""));
}

/**
 * The keys a read number is compared on. NB stores numbers bare, without the
 * marketplace prefix the variant may carry (`metadata.cardNumberPrefix`, e.g.
 * "DK-"), while the card itself prints it; so the read is compared both as
 * read and with that prefix taken off.
 */
function readNumberKeys(raw: string, prefix: string | null | undefined): string[] {
  const full = normalizeIntakeCardNumber(raw);
  const keys = [full];
  if (prefix) {
    const p = normalizeIntakeCardNumber(prefix);
    if (p && full.startsWith(p) && full.length > p.length) {
      keys.push(normalizeIntakeCardNumber(full.slice(p.length)));
    }
  }
  return keys;
}

interface PlayerHit {
  match: boolean;
  exact: boolean;
}

/** Does any read player name any name on the card? A subset is a match. */
function playerHit(read: string[], card: IntakeCandidate): PlayerHit {
  let match = false;
  for (const r of read) {
    for (const n of card.names) {
      const m = playerNamesMatch(r, n);
      if (m.exact) return { match: true, exact: true };
      if (m.match) match = true;
    }
  }
  return { match, exact: false };
}

/**
 * Collapse rows to cards: a variation folds into its parent when the parent
 * is also present. Returns the head ids in input order.
 */
function heads(rows: IntakeCandidate[], byId: Map<string, IntakeCandidate>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const present = new Set(rows.map((r) => r.id));
  for (const row of rows) {
    const head = row.variationOf && present.has(row.variationOf) && byId.has(row.variationOf)
      ? row.variationOf
      : row.id;
    if (!seen.has(head)) {
      seen.add(head);
      out.push(head);
    }
  }
  return out;
}

function result(
  cardId: string | null,
  confidence: number,
  reason: IntakeReason,
  candidates: string[],
  variationsOf: Map<string, string[]>,
): IntakeMatchResult {
  const ordered = cardId ? [cardId, ...candidates.filter((c) => c !== cardId)] : candidates;
  return {
    cardId,
    confidence,
    band: intakeBandFor(cardId, confidence),
    reason,
    candidates: [...new Set(ordered)].slice(0, INTAKE_MAX_CANDIDATES),
    variations: cardId ? (variationsOf.get(cardId) ?? []) : [],
  };
}

/**
 * Match one read pair against the variant's cards.
 *
 * `prefix` is the variant's `cardNumberPrefix`, when it has one.
 */
export function matchIntakePair(
  read: IntakeRead,
  cards: IntakeCandidate[],
  prefix?: string | null,
): IntakeMatchResult {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const variationsOf = new Map<string, string[]>();
  for (const c of cards) {
    if (c.variationOf && byId.has(c.variationOf)) {
      const list = variationsOf.get(c.variationOf) ?? [];
      list.push(c.id);
      variationsOf.set(c.variationOf, list);
    }
  }

  const players = read.players.map((p) => p.trim()).filter(Boolean);
  const number = read.cardNumber?.trim() || null;
  if (!number && players.length === 0) {
    return result(null, 0, "nothingRead", [], variationsOf);
  }

  const playerHits = players.length > 0
    ? heads(cards.filter((c) => playerHit(players, c).match), byId)
    : [];
  const playerMatches = (id: string) => {
    const card = byId.get(id);
    if (!card) return false;
    if (playerHit(players, card).match) return true;
    // A head's variations print the same player; a hit on one counts for it.
    return (variationsOf.get(id) ?? []).some((v) => {
      const row = byId.get(v);
      return !!row && playerHit(players, row).match;
    });
  };

  if (number) {
    const keys = new Set(readNumberKeys(number, prefix));
    let numberHits = heads(
      cards.filter((c) => keys.has(normalizeIntakeCardNumber(c.cardNumber))),
      byId,
    );
    let fuzzy = false;
    if (numberHits.length === 0) {
      const folded = new Set([...keys].map(foldLookAlikes));
      numberHits = heads(
        cards.filter((c) => folded.has(foldLookAlikes(normalizeIntakeCardNumber(c.cardNumber)))),
        byId,
      );
      fuzzy = numberHits.length > 0;
    }

    if (numberHits.length === 1) {
      const id = numberHits[0];
      if (fuzzy) {
        // A look-alike number is a lead, never a match on its own.
        if (players.length > 0 && playerMatches(id)) {
          return result(id, 80, "numberFuzzy", [], variationsOf);
        }
        return result(id, 55, "numberFuzzy", playerHits, variationsOf);
      }
      if (players.length === 0) return result(id, 88, "numberOnly", [], variationsOf);
      if (playerMatches(id)) return result(id, 97, "numberAndPlayer", [], variationsOf);
      const elsewhere = playerHits.filter((h) => h !== id);
      if (elsewhere.length > 0) {
        // The number ranks above the player, so its card is proposed; the
        // disagreement is shown, never settled here.
        return result(id, 45, "numberPlayerConflict", elsewhere, variationsOf);
      }
      return result(id, 70, "playerUnconfirmed", [], variationsOf);
    }

    if (numberHits.length > 1) {
      const picked = players.length > 0 ? numberHits.filter(playerMatches) : [];
      if (picked.length === 1) {
        return result(picked[0], fuzzy ? 60 : 80, "numberSharedPlayerPicked", numberHits, variationsOf);
      }
      // A tie stays unmatched for the collector to pick.
      return result(null, 0, "numberShared", picked.length > 1 ? picked : numberHits, variationsOf);
    }
  }

  // No number hit: the player is the only lead left.
  if (playerHits.length === 1) {
    return result(playerHits[0], 60, "playerOnly", [], variationsOf);
  }
  if (playerHits.length > 1) {
    if (read.team) {
      const team = read.team;
      const byTeam = playerHits.filter((id) => {
        const t = byId.get(id)?.team;
        return !!t && teamNamesMatch(team, t).match;
      });
      if (byTeam.length === 1) {
        return result(byTeam[0], 50, "playerOnly", playerHits, variationsOf);
      }
    }
    return result(null, 0, "playerShared", playerHits, variationsOf);
  }
  return result(null, 0, "noMatch", [], variationsOf);
}

/**
 * The names a `cardChecklist` row prints, for `IntakeCandidate.names`: each
 * linked player's printed name, plus the card name split on the separators
 * multi-player cards use ("A / B", "A & B").
 */
export function intakeNamesFor(
  cardName: string,
  playerLinks: ReadonlyArray<{ nameOnCard: string }> | undefined,
): string[] {
  const names = new Set<string>();
  for (const link of playerLinks ?? []) {
    if (link.nameOnCard.trim()) names.add(link.nameOnCard.trim());
  }
  for (const part of cardName.split(/\s+(?:\/|&)\s+/)) {
    if (part.trim()) names.add(part.trim());
  }
  return [...names];
}
