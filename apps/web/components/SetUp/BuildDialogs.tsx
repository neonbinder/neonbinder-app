import { useEffect, useId, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import CardPairingModal from "@/components/SetSelector/CardPairingModal";
import {
  leafDefaultPrintRun,
  titleDropsOf,
} from "@/components/SetSelector/card-attention";
import TidyUpWalk, { type TidyRunProgress } from "@/components/SetSelector/tidy/TidyUpWalk";
import { useSettleLeafWhenWaiting } from "@/components/SetSelector/tidy/parts/use-settle-team-names";
import { faceHeaderFromChain } from "@/components/SetSelector/tidy/face-header";
import { setTeamDefaultKind } from "@/components/SetSelector/teams-on-cards";
import { useSittingTotal } from "@/components/SetSelector/tidy/run-total";
import { useLeafCareerGaps } from "@/components/SetSelector/useLeafCareerGaps";
import { useKnownTags } from "@/components/SetSelector/useKnownTags";
import WizardChrome, { tidyUpTitleFromChain } from "@/components/SetSelector/WizardChrome";
import DialogFrame, { DEFAULT_TABBABLE_SELECTOR, trapTab } from "@/components/modules/DialogFrame";
import { inertBackground } from "@/lib/dom/inert-background";
import type { LeafAttention } from "./BuildLedger";
import type { SetUpJobView } from "./setUpApi";
import { useMatchCardsSession } from "./useSetUpRunner";

/**
 * NEO-681 — what the Build ledger opens: the real Match Cards dialog on a
 * parked row, the real Tidy Up walk on a built one, and the probe that reads a
 * built row's counts for its Tidy Up count. Each is the Set Builder's own piece
 * fed the way `CardChecklist` feeds it.
 */

/**
 * Reads one built leaf's counts from the server (`tidyAttention.leafAttention`,
 * NEO-906) and reports the count behind the Tidy Up button: the cards
 * production's `deriveCardAttention` calls
 * pink ("fix"), the blockers (Jason, 2026-11-26: "Only blockers, ie pink,
 * should trigger the tidy up button"). A card with only blue checks is not
 * counted, and pink never reads the live career gaps, so none are fetched here.
 * Renders nothing; reports `undefined` while it loads and when it unmounts.
 *
 * It also asks the server to settle the leaf's waiting names
 * (`settleTeamNames`): a team name the cards printed before a team (or an alias
 * on one) existed stays on them as pending, and every such card reads pink
 * though the team is now there; a player name two players answer to, on a card
 * with a linked team, links to the one who was on that team that year. The
 * server gives each name the answer a card save gives it and links only where
 * exactly one answers. It asks once when the row is first read and once more
 * when the row's walk closes, never while the walk is open. Nothing is stored.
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
  // NEO-906: the counts come from the server (`tidyAttention.leafAttention`, no live reads, as before).
  const counts = useQuery(api.tidyAttention.leafAttention, { leafId });
  const total = counts ? counts.total : -1;
  const attention = counts?.fix ?? 0;
  const blocking = counts?.blocking ?? false;
  const namesAwaitingLookup = counts?.namesAwaitingLookup ?? 0;
  useEffect(() => {
    onChange(
      leafId,
      total < 0
        ? undefined
        : { total, attention, blocking, ...(namesAwaitingLookup > 0 ? { namesAwaitingLookup } : {}) },
    );
    return () => onChange(leafId, undefined);
  }, [leafId, total, attention, blocking, namesAwaitingLookup, onChange]);

  // NEO-681: the leaf's waiting names are settled once when the row is first read, and once more each
  // time its Tidy Up walk closes; never while the walk is open (see `useSettleLeafWhenWaiting`).
  useSettleLeafWhenWaiting(leafId, (counts?.settleWaiting ?? 0) > 0, paused, false);
  return null;
}

/**
 * NEO-811 (Jason, 2026-12-13): a Tidy Up All run counts its cards up front, and a row's Tidy
 * Up count (`LeafAttentionProbe`: pink cards only, no live reads) is not the number of cards
 * its walk opens (pink AND blue, with the career gaps, the row's Print run and Drop settings
 * and the tag vocabulary read live). Counted that way, the next row's cards joined the bar's
 * total only when it opened, and the bar fell back. This reports what one row's walk would
 * open: `tidyAttention.leafAttention`'s `walk` with the live reads on (NEO-906: the server
 * runs `walkOrder` with the arguments `TidyWalkHost` gives the walk).
 * Mounted only for the rows a run will walk, while it runs. Renders nothing; reports
 * `undefined` while it loads and when it unmounts.
 */
export function TidyRunCountProbe({
  leafId,
  onChange,
}: {
  leafId: Id<"selectorOptions">;
  onChange: (leafId: Id<"selectorOptions">, count: number | undefined) => void;
}) {
  const count = useQuery(api.tidyAttention.leafAttention, { leafId, live: true })?.walk;
  useEffect(() => {
    onChange(leafId, count);
    return () => onChange(leafId, undefined);
  }, [leafId, count, onChange]);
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
  onRefused,
  restoreFocusRef,
}: {
  job: SetUpJobView;
  onClose: () => void;
  /** Confirm was refused (an agent holds the row, or it moved on): nothing was committed; this is why. */
  onRefused?: (reason: string) => void;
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
        const outcome = await session.confirm(result);
        if (outcome.kind === "refused") onRefused?.(outcome.reason);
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

/** A run with nothing counted yet (the loading shell's default). */
const NO_RUN: TidyRunProgress = { before: 0, own: 0, here: 0, after: 0, total: 0, raiseTotal: () => {} };

/** What the loading shell says while a Tidy Up All run waits for the next row's cards. */
export const LOADING_NEXT_SET_TEXT = "Loading the next set…";

/**
 * NEO-681 (a11y audit): between two rows of a Tidy Up All run the old walk is
 * gone and the next one has no cards yet. Rendering nothing there drops focus
 * to the page and lifts the inert off the background, so this holds the dialog
 * (same frame, same title, same inert background) with focus parked on its
 * panel until the walk takes over. It hands nothing back when it goes: the
 * walk that replaces it owns focus. Escape closes the run (and only then gives
 * focus back), so a row that never loads is not a trap.
 */
function TidyWalkLoadingShell({
  title,
  run = NO_RUN,
  onClose,
  restoreFocusRef,
}: {
  title: string;
  run?: TidyRunProgress;
  onClose: () => void;
  restoreFocusRef?: RefObject<HTMLElement | null>;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closing = useRef(false);
  // NEO-811: the run's bar is `(total - cards still to do) / total` here too, so it holds its
  // place while the next row loads. The open row's own cleared cards are not still to do
  // (Back reopens a row whose passed cards may still read pink).
  const remaining = Math.max(0, run.here - run.own) + run.after;
  const planned = useSittingTotal(run.before + run.own + remaining, run);

  useEffect(() => {
    const opener = restoreFocusRef?.current ?? (document.activeElement as HTMLElement | null);
    const release = dialogRef.current ? inertBackground(dialogRef.current) : () => {};
    // Inert blurs whatever held focus; park it on the dialog, never on the page.
    panelRef.current?.focus({ preventScroll: true });
    return () => {
      release();
      if (!closing.current) return;
      requestAnimationFrame(() => {
        // eslint-disable-next-line react-hooks/exhaustive-deps -- read at close time on purpose, as TidyUpWalk does
        const target = restoreFocusRef?.current ?? opener;
        if (target && document.contains(target)) target.focus?.();
      });
    };
  }, [restoreFocusRef]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closing.current = true;
      onClose();
      return;
    }
    trapTab(event, panelRef.current, {
      selector: DEFAULT_TABBABLE_SELECTOR,
      isParked: (active) => active === panelRef.current,
      holdWhenEmpty: true,
    });
  };

  return (
    <DialogFrame
      labelledBy={titleId}
      scrimClassName="fixed inset-0 z-50 flex items-stretch justify-center bg-scrim sm:items-center sm:p-4"
      panelClassName="tidy-walk flex h-dvh w-full max-w-[45rem] flex-col bg-raised-deep outline-none sm:h-[calc(100dvh-2rem)] sm:rounded-lg sm:border sm:border-rule-strong sm:shadow-xl sm:shadow-offset"
      scrimRef={dialogRef}
      panelRef={panelRef}
      scrimProps={{ onKeyDown }}
      panelProps={{ tabIndex: -1 }}
    >
      <WizardChrome
        titleId={titleId}
        title={title}
        // The run's bar holds its place while the next row loads.
        done={planned - remaining}
        planned={planned}
        forwardOnly={false}
        subtitle={LOADING_NEXT_SET_TEXT}
      />
    </DialogFrame>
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
  run,
  restoreFocusRef,
}: {
  leafId: Id<"selectorOptions">;
  onClose: () => void;
  /** NEO-681 (Tidy Up All): what runs when the walk ends, in place of `onClose`; told how many cards the row moved past. */
  onFinished?: (cleared: number) => void;
  /** NEO-681 (Tidy Up All): the run's progress, so the bar covers every row's cards. */
  run?: TidyRunProgress;
  restoreFocusRef?: RefObject<HTMLElement | null>;
}) {
  const cards = useQuery(api.selectorOptions.getCardChecklist, { selectorOptionId: leafId });
  const careerGaps = useLeafCareerGaps(cards);
  const knownTags = useKnownTags();
  const chain = useQuery(api.selectorOptions.getAncestorChain, { id: leafId });
  const row = useQuery(api.selectorOptions.getSelectorOptionById, { id: leafId });
  const title = useMemo(() => tidyUpTitleFromChain(chain), [chain]);
  const face = useMemo(() => faceHeaderFromChain(chain), [chain]);
  if (!cards || !chain) {
    // A run (it hands over `onFinished`) holds the dialog while the next row loads.
    return onFinished ? (
      <TidyWalkLoadingShell title={title} run={run} onClose={onClose} restoreFocusRef={restoreFocusRef} />
    ) : null;
  }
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
      // NEO-710: the row's default Print run, for the blue "print run" tile on its own cards.
      rowPrintRun={leafDefaultPrintRun(row?.features)}
      // NEO-711: the row's Drop Team / Drop Number settings, for its own cards' cut titles.
      titleDrops={row ? titleDropsOf(row.metadata) : undefined}
      // NEO-743: the card-tag vocabulary, for the "unknown tag" tile.
      knownTags={knownTags}
      restoreFocusRef={restoreFocusRef}
      onClose={onClose}
      onFinished={onFinished}
      run={run}
      // Jason, 2026-11-26: from the ledger the walk ends back at the ledger, with no summary screen.
      skipSummary
    />
  );
}
