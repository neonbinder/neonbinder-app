import { useCallback, useEffect, useRef } from "react";
import { useAction } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { useWalkMemory } from "../walk-memory";

/**
 * NEO-681 — settle the walk's leaf after the operator makes a team or saves an
 * alias from inside the walk, so the other cards waiting on that name drop out of
 * the walk as the new answer links them. Fire and forget: a refusal or a network
 * blip leaves the cards as they were, and the walk still asks. While it runs the
 * walk's memory says so (`isSettling`), so the Team tile offers no "Apply to
 * all" for cards the settle is already linking. The hold outlasts the action
 * until the card list shows what it linked, or a short grace period passes
 * (`endSettle`): Convex does not promise the list updates before the action's
 * promise resolves.
 */
export function useSettleTeamNames(leafId: Id<"selectorOptions">): () => void {
  const settle = useAction(api.tidySettleTeamNames.settleTeamNames);
  const memory = useWalkMemory();
  return useCallback(() => {
    memory.beginSettle();
    void Promise.resolve(settle({ leafId }))
      .then((out) => out.linked)
      .catch(() => 0)
      .then((linked) => memory.endSettle(linked));
  }, [settle, leafId, memory]);
}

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

/**
 * NEO-681 — ask the server to settle a leaf's waiting names (`settleTeamNames`)
 * once when the leaf's cards are first read, and once more each time its Tidy Up
 * walk closes. Never while the walk is open (`paused`): its own answers (a name
 * put back to waiting with Edit) stay the operator's, and the walk settles the
 * leaf itself after a team or an alias is made inside it. Only when a card is
 * waiting (`cardWaitsOnSettle`). A refusal or a network blip leaves the cards as
 * they were and the walk still asks. Nothing is stored.
 *
 * NEO-626 — `held` is a commit in flight. While it is true the hook
 * writes nothing and does not spend the due settle (a walk that opens meanwhile
 * still re-arms it, as `paused` always does): a settle write mid-commit
 * conflicts with the commit's own writes and re-runs the card list query the commit is waiting on. When the hold lifts with
 * cards waiting, the settle runs once as it would have on first read; a leaf
 * that already settled gets no extra one.
 */
export function useSettleLeafOnRead(
  leafId: Id<"selectorOptions">,
  cards: ReadonlyArray<SettleCardFacts> | undefined,
  paused: boolean,
  held: boolean,
) {
  const settle = useAction(api.tidySettleTeamNames.settleTeamNames);
  const anyWaiting = cards ? cards.some(cardWaitsOnSettle) : false;
  const settleDue = useRef(true);
  useEffect(() => {
    if (paused) {
      settleDue.current = true;
      return;
    }
    if (held) return;
    if (!anyWaiting || !settleDue.current) return;
    settleDue.current = false;
    void Promise.resolve(settle({ leafId })).catch(() => undefined);
  }, [leafId, paused, held, anyWaiting, settle]);
}
