import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useAction, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import CardPairingModal from "@/components/SetSelector/CardPairingModal";
import { blocksParallelBuild, deriveCardAttention } from "@/components/SetSelector/card-attention";
import TidyUpWalk from "@/components/SetSelector/tidy/TidyUpWalk";
import { faceHeaderFromChain } from "@/components/SetSelector/tidy/face-header";
import { setTeamDefaultKind } from "@/components/SetSelector/teams-on-cards";
import { useLeafCareerGaps } from "@/components/SetSelector/useLeafCareerGaps";
import { tidyUpTitleFromChain } from "@/components/SetSelector/WizardChrome";
import type { LeafAttention } from "./BuildLedger";
import type { SetUpJobView } from "./setUpApi";
import { useMatchCardsSession } from "./useSetUpRunner";

/**
 * NEO-681 — what the Build ledger opens: the real Match Cards dialog on a
 * parked row, the real Tidy Up walk on a built one, and the probe that reads a
 * built row's cards for its Tidy Up count. Each is the Set Builder's own piece
 * fed the way `CardChecklist` feeds it.
 */

/**
 * Reads one built leaf's cards (`getCardChecklist`, the subscription
 * `CardChecklist` and the runner's hold watch already share) and reports the
 * count behind the Tidy Up button: the cards production's `deriveCardAttention` calls
 * pink ("fix"), the blockers (Jason, 2026-11-26: "Only blockers, ie pink,
 * should trigger the tidy up button"). A card with only blue checks is not
 * counted, and pink never reads the live career gaps, so none are fetched here.
 * Renders nothing; reports `undefined` while it loads and when it unmounts.
 *
 * It also asks the server to settle the leaf's waiting team names
 * (`settleTeamNames`): a name the cards printed before a team (or an alias on
 * one) existed stays on them as pending, and every such card reads pink though
 * the team is now there. The server gives each name the answer a card save
 * gives it and links only where a team answers. It asks once when the row is
 * first read and once more when the row's walk closes, never while the walk is
 * open. Nothing is stored.
 */
export function LeafAttentionProbe({
  leafId,
  onChange,
  paused = false,
}: {
  leafId: Id<"selectorOptions">;
  onChange: (leafId: Id<"selectorOptions">, facts: LeafAttention | undefined) => void;
  /** This leaf's Tidy Up walk is open: no settling until it closes. */
  paused?: boolean;
}) {
  const cards = useQuery(api.selectorOptions.getCardChecklist, { selectorOptionId: leafId });
  const facts = useMemo<LeafAttention | undefined>(() => {
    if (!cards) return undefined;
    return {
      total: cards.length,
      attention: cards.filter((c) => deriveCardAttention(c).level === "fix").length,
      blocking: cards.some((c) => blocksParallelBuild(c)),
    };
  }, [cards]);

  const { total, attention, blocking } = facts ?? { total: -1, attention: 0, blocking: false };
  useEffect(() => {
    onChange(leafId, total < 0 ? undefined : { total, attention, blocking });
    return () => onChange(leafId, undefined);
  }, [leafId, total, attention, blocking, onChange]);

  // NEO-681: a team name a card waits on is settled (linked to the team that answers to it now) once
  // when the row is first read, and once more each time its Tidy Up walk closes. Never while the walk
  // is open: its own answers (a name put back to waiting with Edit) stay the operator's, and the walk
  // settles the leaf itself after a team or an alias is made inside it.
  const settleTeamNames = useAction(api.tidySettleTeamNames.settleTeamNames);
  const hasWaitingTeamNames = cards ? cards.some((c) => (c.pendingTeamNames?.length ?? 0) > 0) : false;
  const settleDue = useRef(true);
  useEffect(() => {
    if (paused) {
      settleDue.current = true;
      return;
    }
    if (!hasWaitingTeamNames || !settleDue.current) return;
    settleDue.current = false;
    // A refusal or a network blip leaves the cards as they were: the walk still asks.
    void settleTeamNames({ leafId }).catch(() => undefined);
  }, [leafId, paused, hasWaitingTeamNames, settleTeamNames]);
  return null;
}

/** Said under the ledger while the row's stored fetch is being brought back. */
export const OPENING_MATCH_CARDS_TEXT = "Opening Match Cards…";

/**
 * Match Cards on a parked row, from the stored fetch (D8). Confirm runs the
 * build's tail and the row moves on (built, or failed with Try again); closing
 * leaves the row parked with its fetch, so Match Cards opens again from the
 * same place. A fetch that is gone is asked for again once (served from the
 * cache) and parks, commits or fails like a first run.
 */
export function MatchCardsDialog({
  job,
  onClose,
  restoreFocusRef,
}: {
  job: SetUpJobView;
  onClose: () => void;
  restoreFocusRef?: RefObject<HTMLElement | null>;
}) {
  const session = useMatchCardsSession(job);
  const { status, refetch } = session;
  const refetched = useRef(false);

  useEffect(() => {
    if (status !== "gone" || refetched.current) return;
    refetched.current = true;
    void refetch().then(
      (outcome) => {
        // Parked again: the row's new batch opens the dialog. Anything else is the row's own state now.
        if (outcome.kind !== "parked") onClose();
      },
      () => onClose(),
    );
  }, [status, refetch, onClose]);

  if (!session.initialData) {
    return (
      <p role="status" className="text-xs text-ink-2">
        {OPENING_MATCH_CARDS_TEXT}
      </p>
    );
  }
  return (
    <CardPairingModal
      isOpen
      onClose={onClose}
      onConfirm={async (result) => {
        await session.confirm(result);
        onClose();
      }}
      setLabel={job.name}
      initialData={session.initialData}
      sources={session.sources}
      resolveChecklistPairs={session.resolveChecklistPairs}
      restoreFocusRef={restoreFocusRef}
      // The fetch is stored whole: nothing is still arriving.
      isStreaming={false}
      streamSettled
    />
  );
}

/**
 * Tidy Up's walk on one built leaf, fed as `CardChecklist` feeds it: the
 * leaf's live cards, the career gaps read live for them, the face header and
 * title off the ancestor chain, and the set's "No Team" default.
 */
export function TidyWalkHost({
  leafId,
  onClose,
  onFinished,
  restoreFocusRef,
}: {
  leafId: Id<"selectorOptions">;
  onClose: () => void;
  /** NEO-681 (Tidy Up All): what runs when the walk ends, in place of `onClose`. */
  onFinished?: () => void;
  restoreFocusRef?: RefObject<HTMLElement | null>;
}) {
  const cards = useQuery(api.selectorOptions.getCardChecklist, { selectorOptionId: leafId });
  const careerGaps = useLeafCareerGaps(cards);
  const chain = useQuery(api.selectorOptions.getAncestorChain, { id: leafId });
  const row = useQuery(api.selectorOptions.getSelectorOptionById, { id: leafId });
  const title = useMemo(() => tidyUpTitleFromChain(chain), [chain]);
  const face = useMemo(() => faceHeaderFromChain(chain), [chain]);
  if (!cards || !chain) return null;
  return (
    <TidyUpWalk
      leafId={leafId}
      sportId={chain.find((c) => c.level === "sport")?._id}
      setName={face.setName}
      season={face.season}
      variantName={face.variantName}
      variantKind={face.variantKind}
      // NEO-639 (decision A): under the set's own "No Team" the Team tile offers a
      // card's teams and preselects none.
      setNoTeam={setTeamDefaultKind(row) === "noTeam"}
      title={title}
      cards={cards}
      careerGaps={careerGaps.gapsByCard}
      careerGapsReady={careerGaps.ready}
      restoreFocusRef={restoreFocusRef}
      onClose={onClose}
      onFinished={onFinished}
      // Jason, 2026-11-26: from the ledger the walk ends back at the ledger, with no summary screen.
      skipSummary
    />
  );
}
