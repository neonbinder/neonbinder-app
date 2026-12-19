/**
 * NEO-906 — the settle predicate, moved out of `use-settle-team-names.ts`
 * unchanged so the web and the server ask the same question.
 */

/** The part of a card the settle's "is anything waiting" test reads. */
export type SettleCardFacts = {
  pendingTeamNames?: readonly string[];
  pendingPlayerNames?: readonly string[];
  teamOnCardIds?: readonly unknown[];
};

/**
 * NEO-681 — a card the server can settle: a team name waiting (a team or alias
 * may answer to it now), or a player name waiting beside a linked team (two
 * players answer to the name and the card's team may separate them).
 */
export function cardWaitsOnSettle(card: SettleCardFacts): boolean {
  if ((card.pendingTeamNames?.length ?? 0) > 0) return true;
  return (card.pendingPlayerNames?.length ?? 0) > 0 && (card.teamOnCardIds?.length ?? 0) > 0;
}
