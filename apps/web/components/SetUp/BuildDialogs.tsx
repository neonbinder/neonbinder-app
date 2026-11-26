import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import CardPairingModal from "@/components/SetSelector/CardPairingModal";
import { blocksParallelBuild, needsTidyUp } from "@/components/SetSelector/card-attention";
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
 * count Tidy Up (N) shows: the cards production's `needsTidyUp` says need a
 * person, career gaps read live. Renders nothing; reports `undefined` while it
 * loads and when it unmounts.
 */
export function LeafAttentionProbe({
  leafId,
  onChange,
}: {
  leafId: Id<"selectorOptions">;
  onChange: (leafId: Id<"selectorOptions">, facts: LeafAttention | undefined) => void;
}) {
  const cards = useQuery(api.selectorOptions.getCardChecklist, { selectorOptionId: leafId });
  const careerGaps = useLeafCareerGaps(cards);
  const facts = useMemo<LeafAttention | undefined>(() => {
    if (!cards) return undefined;
    return {
      total: cards.length,
      attention: cards.filter((c) => needsTidyUp(c, { careerGaps: careerGaps.gapsByCard.get(c._id) })).length,
      blocking: cards.some((c) => blocksParallelBuild(c)),
    };
  }, [cards, careerGaps.gapsByCard]);

  const { total, attention, blocking } = facts ?? { total: -1, attention: 0, blocking: false };
  useEffect(() => {
    onChange(leafId, total < 0 ? undefined : { total, attention, blocking });
    return () => onChange(leafId, undefined);
  }, [leafId, total, attention, blocking, onChange]);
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
  restoreFocusRef,
}: {
  leafId: Id<"selectorOptions">;
  onClose: () => void;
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
    />
  );
}
