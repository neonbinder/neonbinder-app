import type { Id } from "../_generated/dataModel";
import type { LiveCareerGap } from "../features/cardAttention";
import { hasAttribute } from "./cardAttributes";

/**
 * NEO-906 — the pure half of `useLeafCareerGaps`, moved out of the hook
 * unchanged so the web and the server build the same pairs and map the answer
 * back onto the same cards. The hook keeps the subscription and the memos.
 */

/**
 * NEO-656 (J5/J6) — the most pairs one `careerGaps` call answers. One subscribed
 * query serves a leaf's cards (the client de-duplicates the pairs), so this
 * bounds the read, not the leaf: each distinct player and team is one document,
 * and nothing here ever reads a card.
 */
export const CAREER_GAPS_MAX_PAIRS = 1024;

/**
 * NEO-656 (security audit, S7) — the most distinct leaves (`selectorOptionId`s)
 * one `careerGaps` call answers. Each leaf is about ten ancestry reads, so the
 * pair cap alone would let 1024 pairs on 1024 leaves read ten thousand
 * documents. A walk's pairs sit in one leaf (and the checklist's in a few).
 */
export const CAREER_GAPS_MAX_LEAVES = 64;

/** The card fields the career rule reads (a `getCardChecklist` row has them all). */
export type CareerGapCard = {
  _id: Id<"cardChecklist">;
  /** The card's own set: a guest row keeps its HOME set, so its home year is the one read. */
  selectorOptionId: Id<"selectorOptions">;
  playerIds?: ReadonlyArray<Id<"players">>;
  teamOnCardIds?: ReadonlyArray<Id<"teams">>;
  /** NEO-715: a card carrying the MGR chip asks the manager career question. */
  attributes?: ReadonlyArray<string>;
};

/** One (set, player, team) the `careerGaps` query is asked about. */
export type CareerGapPair = {
  selectorOptionId: Id<"selectorOptions">;
  playerId: Id<"players">;
  teamId: Id<"teams">;
  role?: "manager";
};

export const pairKey = (selectorOptionId: string, playerId: string, teamId: string, role?: "manager") =>
  `${selectorOptionId}|${playerId}|${teamId}${role === "manager" ? "|manager" : ""}`;

/** NEO-715: the career question a card asks, read from its chips. */
const roleOf = (card: CareerGapCard): "manager" | undefined =>
  hasAttribute(card.attributes, "MGR") ? "manager" : undefined;

/**
 * The pairs the cards in hand name: a card with exactly ONE player (nobody can
 * say which of several a team belongs to, the same rule as the commit's), and
 * each team it carries.
 */
export function careerGapPairs(cards: readonly CareerGapCard[] | undefined): CareerGapPair[] {
  const seen = new Map<string, CareerGapPair>();
  for (const card of cards ?? []) {
    const playerIds = card.playerIds ?? [];
    if (playerIds.length !== 1) continue;
    const role = roleOf(card);
    for (const teamId of card.teamOnCardIds ?? []) {
      const key = pairKey(card.selectorOptionId, playerIds[0], teamId, role);
      if (!seen.has(key)) {
        seen.set(key, {
          selectorOptionId: card.selectorOptionId,
          playerId: playerIds[0],
          teamId,
          ...(role ? { role } : {}),
        });
      }
    }
  }
  // Sorted, so a reordered list is the same question. A checklist with more
  // pairs than the query takes shows no gap on the rest.
  return [...seen.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, CAREER_GAPS_MAX_PAIRS)
    .map(([, pair]) => pair);
}

/**
 * The answer (the pairs no stint covers) handed back on its cards: a card with
 * a gap, by card id. A card with none is absent.
 */
export function careerGapsByCardFrom(
  cards: readonly CareerGapCard[] | undefined,
  held: ReadonlyArray<CareerGapPair>,
): Map<string, LiveCareerGap[]> {
  const uncovered = new Set(held.map((g) => pairKey(g.selectorOptionId, g.playerId, g.teamId, g.role)));
  const out = new Map<string, LiveCareerGap[]>();
  for (const card of cards ?? []) {
    const playerIds = card.playerIds ?? [];
    if (playerIds.length !== 1) continue;
    const role = roleOf(card);
    const gaps = [...new Set(card.teamOnCardIds ?? [])]
      .filter((teamId) => uncovered.has(pairKey(card.selectorOptionId, playerIds[0], teamId, role)))
      .map((teamId) => ({ playerId: playerIds[0] as string, teamId: teamId as string }));
    if (gaps.length > 0) out.set(card._id as string, gaps);
  }
  return out;
}
