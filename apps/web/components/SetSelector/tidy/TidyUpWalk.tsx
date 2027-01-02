import {
  startTransition,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import DialogFrame, { trapTab } from "../../modules/DialogFrame";
import { inertBackground } from "@/lib/dom/inert-background";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import { isEditableTarget } from "@/lib/dom/is-editable-target";
import NeonButton from "../../modules/NeonButton";
import { focusWithoutOpening } from "../../primitives/Autocomplete";
import HintedLabel from "../HintedLabel";
import WizardChrome from "../WizardChrome";
import {
  deriveCardAttention,
  isAwaitingTeamLookup,
  liveAttentionFor,
  needsTidyUp,
  teamLookupStatusLine,
  type TitleDrops,
} from "../card-attention";
import type { CardChecklistRow } from "../card-checklist-row";
import { AnsweredProvider, type AnsweredOptions } from "./answered";
import { BeforeSaveProvider, createBeforeSaveRegistry, gapKey, useWalkHolds } from "./before-save";
import { InlineStackProvider, useCloseTopInlinePart, useInlineStackOpen } from "./inline-stack";
import type { VariantKind } from "../../../app/collection/final/data/types";
import TidyCardFace from "./TidyCardFace";
import { TIDY_FOCUSABLE as FOCUSABLE, firstFocusTarget } from "./focus-target";
import type { TidyTileProps } from "./tile-types";
import AutographTile from "./tiles/AutographTile";
import PrintRunTile from "./tiles/PrintRunTile";
import CardNameTile from "./tiles/CardNameTile";
import CareerTile from "./tiles/CareerTile";
import MoreAboutTile from "./tiles/MoreAboutTile";
import PlayerTile from "./tiles/PlayerTile";
import SourcesDisagreeTile from "./tiles/SourcesDisagreeTile";
import TeamTile from "./tiles/TeamTile";
import type { AttributeTagMap } from "../../../convex/lib/attributeTags";
import TitleTile from "./tiles/TitleTile";
import CaptionTile from "./tiles/CaptionTile";
import UnknownTagTile from "./tiles/UnknownTagTile";
import { useTidyKeys } from "./useTidyKeys";
import { useSittingTotal } from "./run-total";
import { TIDY_DONE, useTidyWalkUrl } from "./useTidyWalkUrl";
import {
  SKELETON_MAX_MS,
  useLeafFacts,
  useLinkOnOpen,
  useOpenPass,
  useWalkMemory,
  useWalkMemoryStore,
  WalkMemoryProvider,
} from "./walk-memory";
import {
  cardsLeft,
  cardsSkipped,
  cardsSkippedText,
  cardsStillToCheck,
  cardsStillToCheckText,
  cardsTallyText,
  loadSitting,
  nextCardId,
  pickNextCard,
  previousCardId,
  saveSitting,
  walkOrder,
  withoutCard,
  withPassed,
  withShown,
  type CareerGapsByCard,
} from "./walk-order";

/**
 * NEO-645 — Tidy Up, one card at a time.
 *
 * One dialog walks the checklist's cards that need a person: pink to fix,
 * blue to check, in `walk-order.ts`'s order. The cards are already written
 * (Match Cards ended); every tile saves the moment it is answered (J1), so
 * what is left for the walk is to look at each card and move on.
 *
 *   - **Save & next** adds the default stint for each career gap shown
 *     (`tidyCards.saveCard`) and moves on. Nothing records that a blue item was
 *     seen (NEO-656): the data decides what shows. It is held while anything is
 *     pink: the card cannot be listed without that answer.
 *   - **Skip: not ready to list** moves on with no write. The card stays
 *     flagged; the end screen counts it by what is still on it. Pink never
 *     blocks Skip.
 *   - **Save for later** (Esc) closes the walk. Nothing rolls back.
 *   - **Back** steps to the card before, as it is now.
 *
 * The position is `?tidy=<cardId>` (`useTidyWalkUrl`), so a refresh lands on
 * the same card and the browser's Back walks back through the cards.
 *
 * ## What the walk remembers
 *
 * Only for the sitting, only in memory (`walk-memory.tsx`): the set's facts
 * (asked once when the walk opens), the open pass (NEO-694: every pink card's
 * names linked and their lookups queued as soon as the facts are in), and what
 * was answered on the open card. The card is the record of its names. A
 * name's lookup is a short-lived server row (`tidyLookups`), deleted when the
 * walk closes.
 *
 * ## The queue is derived, not held
 *
 * The cards on screen come from the live `cards` prop. Which card is open is
 * the URL's; which cards are done is the sitting's `passed` list
 * (`walk-order.ts`). Nothing chases the derived list, so a lookup landing or
 * a write from another tab moves the count and never the card you are on,
 * with ONE exception (NEO-737). Jason, 2026-12-05: "If something got resolved
 * before we go here (this is production) then we should not have shown this
 * card." and "if there is nothing to do then we should skip the card." A card
 * the walk arrived at going forward (a pick, Save & next, Skip, the first
 * card) that settles with nothing left on it, and that the operator has not
 * touched this sitting, is stepped past like a settled card under the skeleton:
 * a replace to the next card, so Back never lands on it, or the end screen.
 * A touched card, one reached by Back and one in "Review the N skipped" stay.
 * NEO-711: the checklist's "Drop Team / Drop Number when necessary"
 * (`titleDrops`, read live from its row) releases a card the same way: it
 * leaves the order and the counts, and one you have touched stays on screen.
 *
 * ## Keys
 *
 * See `useTidyKeys`: Enter and Esc are a field's, a control's or an open
 * inline part's first.
 *
 * Chrome (portal into a nested Radix `Theme`, `inertBackground`, the Tab trap)
 * follows `ParallelTitlesDialog`; full-screen on a phone, a fixed-height panel
 * from `sm` up, so the footer never moves under a click whatever the card shows.
 */

/** The footer's words. Jason-approved; do not re-word. */
export const TIDY_BACK_LABEL = "Back";
export const TIDY_SAVE_FOR_LATER_LABEL = "Save for later (Esc)";
export const TIDY_SKIP_LABEL = "Skip: not ready to list";
export const TIDY_SAVE_LABEL = "Save & next (Enter)";
export const TIDY_DONE_LABEL = "Done (Esc)";
export const TIDY_SAVE_FAILED = "Didn't save, try again";
/**
 * NEO-681 (Jason, 2026-11-28): Tidy Up's "Delete card". Two presses, as the
 * checklist row's Del then Confirm? is: the first arms, the second deletes.
 */
export const TIDY_DELETE_LABEL = "Delete card";
export const TIDY_DELETE_CONFIRM_LABEL = "Confirm delete";
/** Said when the server refused without putting it into words (the checklist row's own sentence). */
export const TIDY_DELETE_FAILED = "That delete didn't go through. Give it another shot.";

/** The sr-only line a deleted card leaves: "Card #38 deleted." */
export function cardDeletedLine(cardNumber: string): string {
  return `Card #${cardNumber} deleted.`;
}

/** Said when the first press arms Delete card (a11y audit): the card, and both ways out. */
export function cardDeleteArmedLine(cardNumber: string): string {
  return `Card #${cardNumber} will be deleted. Press Confirm delete to go ahead, Esc to keep it.`;
}
/** Said when Escape puts an armed Delete card back. Blur and an outside tap say nothing. */
export const TIDY_DELETE_CANCELLED_LINE = "Delete cancelled.";

/** The end screen's way back to the cards it skipped: "Review the 3 skipped". */
export function reviewSkippedLabel(skipped: number): string {
  return skipped === 1 ? "Review the skipped card" : `Review the ${skipped} skipped`;
}

/** The end screen's way back to blue cards that were saved: "Check the 2 cards still to check". */
export function checkStillToCheckLabel(count: number): string {
  return count === 1 ? "Check the card still to check" : `Check the ${count} cards still to check`;
}

/**
 * The end screen's review button names what it reviews (NEO-656, B20): a skipped
 * (pink) card gets "Review the skipped card(s)"; when only blue cards remain,
 * "Check the N cards still to check". The tally beside it counts the same way.
 */
export function reviewButtonLabel(skipped: number, stillToCheck: number): string {
  return skipped > 0 ? reviewSkippedLabel(skipped) : checkStillToCheckLabel(stillToCheck);
}

/** "3 to fix before this card can save. Skip it and it can't be listed until it's fixed." */
export function mustFixLine(fix: number): string {
  return `${fix} to fix before this card can save. Skip it and it can't be listed until it's fixed.`;
}

/** Nothing skipped, nothing waiting. */
export const TIDY_ALL_CLEAR = "All tidy. Nothing on this checklist needs you.";

type WalkProps = {
  /** The checklist the walk is on. */
  leafId: Id<"selectorOptions">;
  /** The sport-level row, from the ancestor chain. */
  sportId?: Id<"selectorOptions">;
  /** The set's name (the `setName` row, not the leaf), for tile copy and the face. */
  setName: string;
  /** The card face's set line: the season, and the leaf's variant (`faceHeaderFromChain`). */
  season?: string;
  variantName?: string | null;
  variantKind?: VariantKind;
  /**
   * NEO-639 (decision A): the checklist's own team default is "No Team". The Team
   * tile then offers a teamless card's teams and preselects none, and "Apply to
   * all" offers nothing, the same rule the server's fills follow.
   */
  setNoTeam?: boolean;
  /** The dialog's name: "Tidy up 2024 Topps Chrome". */
  title?: string;
  /** The checklist's live rows, ALL of them: the walk derives its own queue. */
  cards: readonly CardChecklistRow[];
  /**
   * NEO-656: the career gaps read live for these cards (`useLeafCareerGaps`),
   * by card id. Omitted: none (a walk rendered alone).
   */
  careerGaps?: CareerGapsByCard;
  /** The gaps' first answer has arrived. The walk holds its first card until then. */
  careerGapsReady?: boolean;
  /**
   * NEO-710: the checklist's default Print run (`features.defaultPrintRun`, read
   * live from its leaf row), for the blue "print run" tile on its own cards.
   * Omitted: no card raises that item.
   */
  rowPrintRun?: number;
  /**
   * NEO-711: the checklist's "Drop Team / Drop Number when necessary" settings
   * (`titleDropsOf(metadata)`, read live from its leaf row). A home card whose
   * cut title they release is not waiting; the Title tile shows them as chips.
   * Omitted: nothing is released and the tile shows no chips.
   */
  titleDrops?: TitleDrops;
  /**
   * NEO-743: the card-tag vocabulary (`api.attributeTags.list`), read ONCE by the
   * host. A card carrying a chip that is in no code table and has no entry here
   * raises the blue "unknown tag" tile. Omitted or not read yet: none does.
   */
  knownTags?: AttributeTagMap;
  /**
   * A durable control to give focus back to. The pill that opens the walk
   * leaves the page when the count reaches zero, so the opener cannot be
   * trusted to survive the sitting.
   */
  restoreFocusRef?: RefObject<HTMLElement | null>;
  /** The walk is done with the screen (Save for later, Done). */
  onClose: () => void;
  /**
   * NEO-681 (Jason, 2026-11-26): the Set Up wizard's Build ledger skips the
   * end-of-walk summary. When the walk ends it closes, which returns to the
   * ledger. The Set Builder's own walk keeps its summary.
   */
  skipSummary?: boolean;
  /**
   * NEO-681 (Jason, 2026-11-28, Tidy Up All): with `skipSummary`, what runs when
   * the walk ends instead of `onClose`, so a run of rows can go on to the next
   * one. Esc and Save for later still call `onClose`, which ends the whole run.
   * Omitted: the walk ends with `onClose` as it always has.
   */
  onFinished?: (cleared: number) => void;
  /**
   * NEO-681 (Jason, 2026-11-28, Tidy Up All): the run this walk is one row of, so the
   * bar covers every card that needs tidying, not just this row's. `before` is the
   * cards the run finished in earlier rows; `after` the cards still needing tidy in
   * the rows after this one. NEO-811: `total` is the run's fixed total, which this
   * walk lifts (`raiseTotal`) only when what it measures outgrows it. Omitted: the
   * bar is this walk's own.
   */
  run?: Pick<TidyRunProgress, "before" | "after" | "total" | "raiseTotal">;
};

/** What a Tidy Up All run knows about its progress, row by row (`useTidyAll`). */
export interface TidyRunProgress {
  /** Cards the run's other rows finished. */
  before: number;
  /** Cards this row already finished when it was last walked to its end (the loading shell adds them: Back reopens it). */
  own: number;
  /** The open row's cards still needing tidy, as the ledger counts them (the loading shell uses it). */
  here: number;
  /** Cards still needing tidy in the rows after the open one. */
  after: number;
  /**
   * NEO-811 (Jason, 2026-12-13): the bar's total, fixed for the run (in memory, never
   * stored) and lifted only when the cards counted grow past it. 0 until a row has counted.
   */
  total: number;
  /** Lift the run's total to at least `total` (never lowers it). */
  raiseTotal: (total: number) => void;
}

export default function TidyUpWalk(props: WalkProps) {
  // One memory per open walk; it goes with the walk (never stored).
  const memory = useWalkMemoryStore();
  return (
    <WalkMemoryProvider value={memory}>
      <InlineStackProvider>
        <WalkDialog {...props} />
      </InlineStackProvider>
    </WalkMemoryProvider>
  );
}

/**
 * "#38b · Image Variation · Mike Trout": number, variation, who is on it. The
 * number is its own piece because the header line wraps anywhere and a printed
 * number such as "FS-3" must never split ("#FS-" over "3").
 */
export function cardHeaderParts(
  row: Pick<CardChecklistRow, "cardNumber" | "cardName" | "cardVariation" | "pendingPlayerNames">,
  playerNames: readonly string[] | undefined,
): { number: string; rest: string } {
  const who =
    playerNames && playerNames.length > 0
      ? playerNames.join(" / ")
      : (row.pendingPlayerNames ?? []).length > 0
        ? (row.pendingPlayerNames ?? []).join(" / ")
        : row.cardName;
  return {
    number: `#${row.cardNumber}`,
    rest: [row.cardVariation?.trim(), who?.trim()]
      .filter((part): part is string => !!part)
      .join(" · "),
  };
}

/** The whole line as one string: "#38b · Image Variation · Mike Trout". */
export function cardHeaderLine(
  row: Pick<CardChecklistRow, "cardNumber" | "cardName" | "cardVariation" | "pendingPlayerNames">,
  playerNames: readonly string[] | undefined,
): string {
  const { number, rest } = cardHeaderParts(row, playerNames);
  return rest ? `${number} · ${rest}` : number;
}

const NO_CAREER_GAPS: CareerGapsByCard = new Map();

function WalkDialog({
  leafId,
  sportId,
  setName,
  season,
  variantName,
  variantKind,
  setNoTeam = false,
  title,
  cards,
  careerGaps = NO_CAREER_GAPS,
  careerGapsReady = true,
  rowPrintRun,
  titleDrops,
  knownTags,
  restoreFocusRef,
  onClose,
  skipSummary = false,
  onFinished,
  run,
}: WalkProps) {
  const titleId = useId();
  const statusId = useId();
  const url = useTidyWalkUrl();
  const { location, entryKey, canStepBack, goToCard, showCard, replaceCard, showDone, finish, stepBack } = url;

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const saveRef = useRef<HTMLButtonElement | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const saveForLaterRef = useRef<HTMLButtonElement | null>(null);
  const deleteRef = useRef<HTMLButtonElement | null>(null);
  const headerLineId = useId();
  const doneLineId = useId();
  const doneLookupId = useId();
  const doneTallyId = useId();

  // ── the sitting ─────────────────────────────────────────────────────────
  // Both halves are read while rendering (the count, the bar, the end screen,
  // whether Back has anywhere to go), so both are state; storage only mirrors
  // them for a refresh.
  const [initial] = useState(() => loadSitting(leafId));
  const [passed, setPassed] = useState<readonly string[]>(initial.passed);
  const [trail, setTrail] = useState<readonly string[]>(initial.trail);
  // The skipped cards "Review the N skipped" offered again, and not yet left. They
  // stay in `passed` (so Back to the end screen shows the same tally and the same
  // button); while one is in here it counts as open, wherever the walk is but the
  // end screen.
  const [reviewing, setReviewing] = useState<readonly string[]>(initial.reviewing);

  // ── what the walk reads ─────────────────────────────────────────────────
  const memory = useWalkMemory();
  // The set's facts: asked once, held in memory (never stored).
  useLeafFacts(memory, leafId);
  // NEO-711: one object per pair of settings, so a re-render of the host is no change.
  const dropTeam = titleDrops?.team === true;
  const dropNumber = titleDrops?.number === true;
  const hasDrops = titleDrops !== undefined;
  const leafDrops = useMemo<TitleDrops | undefined>(
    () => (hasDrops ? { team: dropTeam, number: dropNumber } : undefined),
    [hasDrops, dropTeam, dropNumber],
  );
  const leafRun = useMemo(
    () => ({ leafId: leafId as string, printRun: rowPrintRun, titleDrops: leafDrops, knownTags }),
    [leafId, rowPrintRun, leafDrops, knownTags],
  );
  // NEO-1086: to-fix first only for the sitting the "N need you" pill started.
  const fixFirst = initial.fixFirst;
  const order = useMemo(
    () => walkOrder(cards, careerGaps, undefined, leafRun, { fixFirst }),
    [cards, careerGaps, leafRun, fixFirst],
  );
  const rowsById = useMemo(() => new Map(cards.map((c) => [c._id as string, c])), [cards]);
  // NEO-694: where the lookups are keyed, known before any row of the card asks (set while
  // rendering, never an effect: a row's own effect runs before this component's).
  memory.setLeaf(leafId);
  useMemo(() => {
    for (const c of cards) if (c.isCrossListed) memory.noteCardLeaf(c._id, c.selectorOptionId);
  }, [memory, cards]);
  const awaitingLookup = useMemo(() => cards.filter(isAwaitingTeamLookup).length, [cards]);
  // The end screen's lookup line must not say "nothing for you to do" while cards still need a person.
  const needYouCount = useMemo(
    () =>
      cards.filter((c) => needsTidyUp(c, liveAttentionFor(c, leafId, careerGaps.get(c._id), rowPrintRun, leafDrops, knownTags)))
        .length,
    [cards, careerGaps, leafId, rowPrintRun, leafDrops, knownTags],
  );

  // What the walk counts as done: `passed`, less the skipped cards being
  // reviewed. The end screen reads `passed` whole, so Back to it restores it.
  const openPassed = useMemo(() => {
    if (reviewing.length === 0 || location.kind === "done") return passed;
    const back = new Set(reviewing);
    return passed.filter((id) => !back.has(id));
  }, [passed, reviewing, location.kind]);

  const current: CardChecklistRow | undefined =
    location.kind === "card" ? rowsById.get(location.cardId) : undefined;
  const currentId = current?._id as string | undefined;
  const attention = current
    ? deriveCardAttention(
        current,
        liveAttentionFor(current, leafId, careerGaps.get(current._id), rowPrintRun, leafDrops, knownTags),
      )
    : undefined;

  // NEO-694: the cards the pick landed on while the walk was still looking at them (the open
  // pass's link on them, an Apply to all resolving them, or their names not yet checked since
  // the walk's last write). Jason: "show skeletons for a moment while we do a look up ... if we
  // need to skip on to the next the user never knows the first ever occurred."
  // `ids` is the chain of cards the skeleton has stood on; `key` the router entry it was last set
  // at, so a move the walk did not make (Back) drops it.
  const [probe, setProbe] = useState<{ ids: readonly string[]; key: string } | null>(null);
  const holdOf = useCallback(
    (id: string) => memory.pickHold(id, rowsById.get(id)?.pendingPlayerNames?.length ?? 0),
    [memory, rowsById],
  );
  const probing = probe !== null && currentId !== undefined && probe.ids.includes(currentId);
  // NEO-737: the card on screen has left `order` (its live level is `none`): nothing is left to do on it.
  const settled = current !== undefined && !order.some((e) => e.row._id === currentId);
  const probedLeft = probing && settled;
  const heldNow = currentId !== undefined ? holdOf(currentId) : null;
  const probedHold = probing ? heldNow : null;
  // NEO-737: the card the walk itself last moved FORWARD to (a pick, Save & next, Skip, the first
  // card, the probe's step). `key` is the router entry it was set at, as the probe's is: a move the
  // walk did not make (Back, a pasted link) leaves it nothing to stand on.
  // `arrived`: the walk's own move has committed (the card on screen is `id`). Any later render on
  // another card clears it, so a browser Forward back onto `id` is not a forward arrival.
  const [forward, setForward] = useState<{ id: string; key: string; arrived: boolean } | null>(null);
  if (forward !== null && entryKey !== forward.key && currentId !== forward.id) setForward(null);
  else if (forward !== null && !forward.arrived && currentId === forward.id) setForward({ ...forward, arrived: true });
  else if (forward !== null && forward.arrived && currentId !== forward.id) setForward(null);
  const arrivedForward = forward !== null && forward.id === currentId;
  // NEO-737: cards the operator has put a hand on this sitting (in memory only). Marked by an
  // input inside the panel, an answer, an open inline part and an armed Delete (below).
  const touched = useRef<Set<string>>(new Set());
  // A move the walk did not make (Back, a pasted link) leaves the skeleton nothing to stand on.
  if (probe !== null && !probing && entryKey !== probe.key) setProbe(null);
  // Settled, and the card still needs the operator: it is shown, and stays theirs (never held again).
  if (probe !== null && probing && !probedLeft && probedHold === null) setProbe(null);
  // The skeleton stands while the card is held, and after it settles for as long as it takes
  // to step off a card that has left the walk. A card that still needs the operator is shown.
  const skeleton = probing && (probedLeft || probedHold !== null);

  // One card's names, players and teams: subscribed for the open card only.
  const context = useQuery(
    api.tidyCards.cardContext,
    current ? { cardId: current._id } : "skip",
  );
  // What the walk held for a card goes when the walk leaves it.
  useEffect(() => {
    if (!currentId) return;
    return () => memory.leaveCard(currentId);
  }, [memory, currentId]);

  // `first`, or an id that is not one of this checklist's cards (a stale or
  // pasted link): replace it with the first card still to walk. The id never
  // reaches a Convex argument unless a row of ours carries it.
  // NEO-656: it also waits for the career gaps' first answer, so a card whose
  // only blue item is a gap is in the order when the first card is picked.
  // NEO-681 (Delete card): not while a delete is in flight. The card's row leaves
  // `cards` before the delete's own continuation runs, and without this hold the
  // repair below would read the open card as a stale id and jump to the first
  // card ahead of the walk's own step to the next one.
  const [deleting, setDeleting] = useState<string | null>(null);
  // Declared here (not beside their handlers) because the one step-off effect below reads them.
  const [saving, setSaving] = useState(false);
  const [armed, setArmed] = useState(false);
  // A delete's sentence, held until the walk reaches the card it belongs to.
  const [cardDeletedPending, setCardDeletedPending] = useState<{
    forId: string | null;
    deletedId: string;
    line: string;
    /** NEO-737: the card the line was held for, when the walk stepped past it to `forId`. */
    from?: string;
  } | null>(null);
  // NEO-737: cards the walk stepped past, until one is on screen again. A link line for one of
  // them is not said for the card that follows.
  const steppedPast = useRef<Set<string>>(new Set());
  // Before the step effect below, so a card that arrives already settled is marked after this clears it.
  useEffect(() => {
    if (currentId) steppedPast.current.delete(currentId);
  }, [currentId]);
  const inlineOpen = useInlineStackOpen();
  const needsResolve =
    careerGapsReady &&
    deleting === null &&
    (location.kind === "first" || (location.kind === "card" && !current));
  const firstTarget = needsResolve
    ? nextCardId(order, { passed: openPassed, trail: [], reviewing: [] }, null)
    : null;
  // `entryKey` is a dependency on purpose: it changes with every committed
  // navigation, so if another writer ever puts `tidy=first` (or a stale id) back
  // over the replace below, even in the same flush, the walk resolves again
  // instead of sitting on "Finding the next card." with inputs that never
  // changed. Idempotent: once the URL shows one of our cards, `needsResolve` is
  // false and nothing is written.
  useEffect(() => {
    if (!needsResolve) return;
    if (firstTarget) {
      // The first card is a forward arrival (NEO-737). Same transition as the replace.
      startTransition(() => {
        setForward({ id: firstTarget, key: entryKey, arrived: false });
        showCard(firstTarget);
      });
    } else showDone();
  }, [needsResolve, firstTarget, entryKey, showCard, showDone]);

  // The trail, for Back after a refresh. Grown in the render that first shows
  // a card (the render-phase update React documents for "information from
  // previous renders"), so no effect chases the URL.
  // A card under the skeleton is not "shown" yet: if it steps off silently, Back never lands on it.
  if (currentId && !skeleton) {
    const shown = withShown({ passed, trail, reviewing }, currentId);
    if (shown.trail !== trail) setTrail(shown.trail);
  }
  useEffect(() => {
    saveSitting(leafId, { passed, trail, reviewing, fixFirst });
  }, [leafId, passed, trail, reviewing, fixFirst]);

  const left = cardsLeft(order, { passed: openPassed, trail: [], reviewing: [] });
  // By the card's level NOW (B20): pink is "not ready to list", blue alone is
  // "still to check", and a card fixed elsewhere is in neither.
  const skipped = cardsSkipped(order, { passed, trail: [], reviewing: [] });
  const stillToCheck = cardsStillToCheck(order, { passed, trail: [], reviewing: [] });
  // Cards the sitting moved past that no longer need a person.
  const fixed = Math.max(0, passed.length - skipped - stillToCheck);
  const isDone = location.kind === "done";
  // The wizard's walk ends at the ledger, not at the summary.
  // A run's next row is told how many cards this one moved past, for the run's bar.
  const passedCount = useRef(0);
  useEffect(() => {
    passedCount.current = passed.length;
  }, [passed]);
  useEffect(() => {
    if (!skipSummary || !isDone) return;
    if (onFinished) onFinished(passedCount.current);
    else onClose();
  }, [skipSummary, isDone, onClose, onFinished]);

  // ── moving ──────────────────────────────────────────────────────────────
  /** Leave `fromId` going forward: to the next card still to walk, or the end. */
  const advance = useCallback(
    (fromId: string) => {
      const sitting = withPassed({ passed: openPassed, trail, reviewing: [] }, fromId);
      setPassed((prev) => (prev.includes(fromId) ? prev : [...prev, fromId]));
      setReviewing((prev) => (prev.includes(fromId) ? prev.filter((id) => id !== fromId) : prev));
      const pick = pickNextCard(order, sitting, fromId, holdOf);
      if (pick.kind === "end") {
        finish(fromId);
        return;
      }
      // At once, whatever the card is being held for: a held card is shown as a skeleton (below).
      if (pick.kind === "held") setProbe({ ids: [pick.id], key: entryKey });
      setForward({ id: pick.id, key: entryKey, arrived: false });
      goToCard(pick.id, fromId);
    },
    [openPassed, trail, order, goToCard, finish, holdOf, entryKey],
  );

  // Nothing waits forever: a skeleton that has stood this long gives way to the card.
  useEffect(() => {
    if (!probe) return;
    const timer = setTimeout(() => setProbe(null), SKELETON_MAX_MS);
    return () => clearTimeout(timer);
  }, [probe]);

  // The walk may be closed (Esc) while the server is still answering; a late
  // answer must not put a card back in the URL of the page it left.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const [saveFailed, setSaveFailed] = useState(false);
  const saveCard = useMutation(api.tidyCards.saveCard);
  // NEO-657: what an open tile form still has to write before Save & next moves on.
  const [beforeSave] = useState(createBeforeSaveRegistry);

  // NEO-839: a tile can hold Save & next for something only the box has (a title over 80 that was
  // never stored). Each live hold counts as one more thing to fix, beside the attention items.
  const walkHolds = useWalkHolds();
  // The other way: a stored title over 80 is one fix item, and the tile credits it back while the
  // box holds a valid title that Save & next writes first.
  const pinkCount =
    (attention?.items.filter((i) => i.level === "fix").length ?? 0) -
    walkHolds.discounted +
    walkHolds.count;
  const beforeSaveRegistry = useMemo(
    () => ({ ...beforeSave.registry, hold: walkHolds.hold, discount: walkHolds.discount }),
    [beforeSave.registry, walkHolds.hold, walkHolds.discount],
  );
  // Not while the career question is in flight: a card that just gained a team
  // shows no gap until the live answer comes back, and a Save pressed in that
  // moment would write no default stint and leave the card blue.
  const canSave =
    isDone ||
    (!!current && pinkCount === 0 && !saving && !skeleton && deleting === null && careerGapsReady);

  const save = async () => {
    if (isDone) {
      onClose();
      return;
    }
    if (!current || saving || skeleton || deleting !== null || pinkCount > 0 || !careerGapsReady) return;
    setSaving(true);
    setSaveFailed(false);
    const cardId = current._id;
    // The career gaps shown take the default stint (main's); with none shown
    // there is nothing to write. NEO-842: a gap whose form the operator emptied
    // (Clear, or by hand) is not named: the card keeps its team, no stint.
    const shown = (attention?.items ?? []).flatMap((i) =>
      i.kind === "careerGap"
        ? [{ playerId: i.playerId as Id<"players">, teamId: i.teamId as Id<"teams"> }]
        : [],
    );
    let gaps = shown;
    const wrote = new Set<string>();
    try {
      // A tile's open form writes first. A gap it wrote a stint for (an edited
      // form that misses the set year, say) is not also given the default
      // stint: main's hook wrote only the form. The key is the gap (player and
      // team), so a player's other gap still gets its own.
      if (!(await beforeSave.run(wrote))) throw new Error("A tile could not write its form");
      gaps = shown.filter(
        (g) => !wrote.has(gapKey(g.playerId, g.teamId)) && !memory.gapCleared(cardId, g.playerId, g.teamId),
      );
      if (gaps.length > 0) await saveCard({ cardId, gaps });
    } catch {
      setDeleteFailed(null);
      setSaveFailed(true);
      setSaving(false);
      return;
    }
    // Save for later (or Esc) closed the walk while the writes were going: it stays closed.
    if (!mounted.current) return;
    // A stint written for this card's player can settle other cards of theirs
    // too, so the walk moves on only once the cards and the career gaps have
    // been read again (`afterSave` below): `order` here is from before the write.
    if (gaps.length > 0 || wrote.size > 0) {
      memory.noteWrite();
      setAfterSave(cardId);
      return;
    }
    // One transition for the state and the navigation, so the old card never
    // renders with Save pressable again for a frame (router navigation is a
    // transition; a sibling setState outside it lands first).
    startTransition(() => {
      setSaving(false);
      advance(cardId);
    });
  };

  // The card whose save wrote a stint, waiting for the live cards and gaps.
  // The mutation resolves after the transition that carries its effects, so the
  // render this state causes already reads the settled cards; it also waits for
  // the gap query to have answered the pairs the cards name now.
  const [afterSave, setAfterSave] = useState<string | null>(null);
  useEffect(() => {
    if (afterSave === null || !careerGapsReady) return;
    const from = afterSave;
    setAfterSave(null);
    startTransition(() => {
      setSaving(false);
      advance(from);
    });
  }, [afterSave, careerGapsReady, advance]);

  // An open inline part (a search, the New Team form, a title edit) or an armed Delete is the
  // operator's, and stays so for the sitting. Before the step effect, so a commit marks first.
  // Only for the card this effect last ran on: the inline-stack count drops in the unmount cleanup,
  // so the commit that moves on to the next card still reads the old card's part as open.
  const markedOn = useRef<string | undefined>(undefined);
  useEffect(() => {
    const same = markedOn.current === currentId;
    markedOn.current = currentId;
    if (currentId && same && (inlineOpen || armed)) touched.current.add(currentId);
  }, [currentId, inlineOpen, armed]);
  // NEO-737: the one place the walk steps off a card that has nothing left to do (the probe's step,
  // generalised). Jason, 2026-12-05: "If something got resolved before we go here (this is
  // production) then we should not have shown this card." and "if there is nothing to do then we
  // should skip the card." The card on screen has left `order` and either
  //  - it is under the skeleton (its check is the card's own link on open, `useLinkOnOpen`, which
  //    lifts the "check" hold; the other holds lift on their own, the Apply to all hold has its
  //    own cap), or
  //  - the walk arrived at it going forward and it settled later: during the skeleton, after the
  //    skeleton's cap, or after it was drawn.
  // Never for a card the operator has touched this sitting (an input in the panel, an answer, an open
  // inline part, an armed Delete), while a hold is on it, a save, a delete or the career question is
  // in flight, nor for a card reached by Back or by "Review the N skipped": those are the operator's
  // choice. A card that still needs the operator is shown, and stays theirs. The step is a replace,
  // so Back never lands on it; the next card may be held too (the skeleton stays), and with none
  // left it is the end screen.
  const steppedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!probe && !arrivedForward) {
      steppedFor.current = null;
      return;
    }
    if (currentId === undefined || !(probing || arrivedForward)) return;
    if (!settled || heldNow !== null) return;
    // A held card under the skeleton is replaced as production replaces it; the guards are for a
    // card that is drawn.
    if (
      !probing &&
      (saving ||
        afterSave !== null ||
        deleting !== null ||
        !careerGapsReady ||
        reviewing.includes(currentId) ||
        touched.current.has(currentId) ||
        memory.hasOperatorWork(currentId))
    ) {
      return;
    }
    const sitting = withPassed({ passed: openPassed, trail, reviewing: [] }, currentId);
    const next = nextCardId(order, sitting, currentId);
    const step = `${currentId}>${next ?? TIDY_DONE}`;
    if (steppedFor.current === step) return;
    steppedFor.current = step;
    // A card that was drawn leaves the trail too, so Back (footer or browser) never lands on it.
    const gone = withoutCard({ passed: [], trail, reviewing: [] }, currentId).trail;
    // The skeleton stays until the replace has committed: the card being left is never drawn.
    // (The next card's own turn clears it, or the end screen's: no card to stand on.)
    // One transition for the state and the replace (router navigation is a transition).
    steppedPast.current.add(currentId);
    // What was held for this card is not said for the next one.
    memory.takeLinkNote(currentId);
    startTransition(() => {
      setTrail(gone);
      // "Card #N deleted." was held for this card: it is said for the card that is shown instead.
      setCardDeletedPending((pending) =>
        pending && pending.forId === currentId ? { ...pending, forId: next, from: currentId } : pending,
      );
      if (next === null) {
        showDone();
        return;
      }
      setProbe({ ids: [...(probe?.ids ?? []), next], key: entryKey });
      setForward({ id: next, key: entryKey, arrived: false });
      replaceCard(next);
    });
  }, [
    probe,
    probing,
    arrivedForward,
    currentId,
    settled,
    entryKey,
    heldNow,
    saving,
    afterSave,
    deleting,
    careerGapsReady,
    reviewing,
    memory,
    order,
    openPassed,
    trail,
    replaceCard,
    showDone,
  ]);
  // The cards the sitting passed that are still flagged, in walk order.
  const skippedIds = useMemo(() => {
    const passedSet = new Set(passed);
    return order.filter(({ row }) => passedSet.has(row._id)).map(({ row }) => row._id as string);
  }, [order, passed]);

  /**
   * End screen → "Review the N skipped": the skipped cards are offered again,
   * starting at the first of them. `passed` is left alone (the tally and this
   * button are derived from it, so Back to the end screen shows both as they
   * were); the cards are marked as being reviewed, which makes each count as
   * open until it is left again. The walk moves to the first: a push.
   */
  const reviewSkipped = () => {
    // Pink first: the cards "not ready to list" are what the button counts, so
    // a lower-numbered blue card must not be where the review opens. The rest
    // follow in walk order.
    const passedIds = new Set(skippedIds);
    const firstPink = order.find(
      ({ row, attention }) => passedIds.has(row._id as string) && attention.level === "fix",
    );
    const first = (firstPink?.row._id as string | undefined) ?? skippedIds[0];
    if (!first) return;
    // One transition for the state and the push (router navigation is a
    // transition; a sibling setState outside it would render the old URL first).
    startTransition(() => {
      setReviewing(skippedIds);
      // From the end screen, so the footer's Back is the browser's Back: a step to it.
      goToCard(first, TIDY_DONE);
    });
  };

  const skip = () => {
    if (!current || saving || deleting !== null) return;
    setSaveFailed(false);
    advance(current._id);
  };

  const back = () => {
    if (saving || deleting !== null) return;
    setSaveFailed(false);
    if (canStepBack) {
      stepBack();
      return;
    }
    const prev = previousCardId({ passed, trail, reviewing }, currentId ?? null);
    if (prev) showCard(prev);
  };

  const canGoBack =
    !saving && deleting === null && (canStepBack || previousCardId({ passed, trail, reviewing }, currentId ?? null) !== null);

  // ── Delete card (NEO-681) ───────────────────────────────────────────────
  // Jason, 2026-11-28: "in Tidy Up we simply add a 'Delete Card' button that
  // literally just deletes the card from NB. The admin can use it when BSC
  // messes up." Production's own delete (`selectorOptions.deleteCard`), two
  // presses as the checklist row's Del then Confirm? is: the first arms, the
  // second deletes. A card a collector owns is refused by the server, in words.
  const deleteCardMutation = useMutation(api.selectorOptions.deleteCard);
  // What the last answer says to a screen reader. The tile that was answered
  // is gone by the next frame, so the line lives here, mounted for the whole
  // sitting (a change to a live region already in the page is announced).
  const [announcement, setAnnouncement] = useState("");
  // NEO-743: the sentence a card-tag answer said; shown (not only spoken) while it is still the line.
  const [tagLine, setTagLine] = useState("");
  const tagLineShown = tagLine !== "" && announcement === tagLine;
  const [deleteFailed, setDeleteFailed] = useState<string | null>(null);
  const [refocusDelete, setRefocusDelete] = useState(0);
  // A guest row visiting from another product is unlinked on the checklist, not deleted here.
  const crossListed = current?.isCrossListed === true && !!current.crossListingId;
  const canDelete = !isDone && !!current && !crossListed;

  // What the delete's continuation reads once the server has answered: the walk
  // as it is NOW (the cards have usually already left `cards`), never a render's closure.
  const live = useRef({ order, openPassed, passed, trail, reviewing });
  useEffect(() => {
    live.current = { order, openPassed, passed, trail, reviewing };
  });
  const deleteCurrent = async () => {
    if (!current || saving || skeleton || deleting !== null) return;
    const cardId = current._id as string;
    const number = current.cardNumber;
    setArmed(false);
    setDeleteFailed(null);
    setSaveFailed(false);
    setDeleting(cardId);
    try {
      await deleteCardMutation({ id: current._id });
    } catch (error) {
      // The card is still here: say why, and put focus back on the control pressed.
      setDeleteFailed(userFacingMessage(error, TIDY_DELETE_FAILED));
      setDeleting(null);
      setRefocusDelete((n) => n + 1);
      return;
    }
    if (!mounted.current) return;
    const now = live.current;
    const gone = withoutCard({ passed: now.openPassed, trail: now.trail, reviewing: [] }, cardId);
    const next = nextCardId(now.order, gone, cardId);
    const kept = withoutCard({ passed: now.passed, trail: now.trail, reviewing: now.reviewing }, cardId);
    // One transition for the state and the replace, so the deleted card is never
    // shown again between them (router navigation is a transition).
    startTransition(() => {
      setPassed(kept.passed);
      setTrail(kept.trail);
      setReviewing(kept.reviewing);
      // The sentence belongs to the card that arrives: held as pending, keyed to
      // that card's id, and said from the frame that places focus on it (the
      // router commits the replace on its own schedule, so no timer can say it
      // "after" the arrival, and speech queued before a focus move can be cut off).
      setCardDeletedPending({ forId: next ?? null, deletedId: cardId, line: cardDeletedLine(number) });
      setDeleting(null);
      // The card after a delete is a forward arrival too (NEO-737): if it settles untouched it is stepped past.
      if (next) {
        setForward({ id: next, key: entryKey, arrived: false });
        replaceCard(next);
      } else showDone();
    });
  };

  // The arm sentence is said once. Disarming without a word (blur, an outside
  // press) takes it out of the live region again, so arming the same card a
  // second time sets new text and is announced again.
  const armLine = useRef<string | null>(null);
  const arm = () => {
    if (!current) return;
    setDeleteFailed(null);
    setArmed(true);
    armLine.current = cardDeleteArmedLine(current.cardNumber);
    setAnnouncement(armLine.current);
  };
  const disarmQuietly = useCallback(() => {
    setArmed(false);
    const said = armLine.current;
    armLine.current = null;
    if (said) setAnnouncement((now) => (now === said ? "" : now));
  }, []);
  // Safari and iOS taps do not focus a button, so blur never fires: the next
  // press anywhere but on the control puts it back too.
  useEffect(() => {
    if (!armed) return;
    const onPointerDown = (event: PointerEvent) => {
      const control = deleteRef.current;
      if (control && event.target instanceof Node && control.contains(event.target)) return;
      disarmQuietly();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [armed, disarmQuietly]);

  // After a refusal focus returns to the control the operator pressed, unless
  // they have moved on during the round trip.
  useEffect(() => {
    if (refocusDelete === 0) return;
    const control = deleteRef.current;
    if (!control) return;
    const active = document.activeElement;
    if (!active || active === document.body || active === control) control.focus();
  }, [refocusDelete]);

  // ── keys ────────────────────────────────────────────────────────────────
  const closeTopInlinePart = useCloseTopInlinePart();
  const onKeys = useTidyKeys({
    canSave,
    inlineOpen,
    closeTopInlinePart,
    onSave: () => void save(),
    onSaveForLater: onClose,
  });

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    onKeys(event);
    if (event.defaultPrevented) return;
    trapTab(event, panelRef.current, {
      selector: FOCUSABLE,
      isParked: (active) => active === panelRef.current,
      holdWhenEmpty: true,
    });
  };

  // ── focus ───────────────────────────────────────────────────────────────
  // On open: capture the opener BEFORE the background goes inert (inert blurs
  // it), and give focus back when the walk goes.
  useEffect(() => {
    const opener = restoreFocusRef?.current ?? (document.activeElement as HTMLElement | null);
    const release = dialogRef.current ? inertBackground(dialogRef.current) : () => {};
    // NEO-626: the walk can open before its first card (it waits for the career
    // gaps), so the panel holds focus until the rules below move it on.
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    return () => {
      release();
      requestAnimationFrame(() => {
        // The durable target is asked for NOW, not when the walk opened: the
        // checklist picks between its "N need you" pill (if cards still need
        // someone) and its Sync button (the pill is gone), and only the
        // moment the walk closes knows which.
        // eslint-disable-next-line react-hooks/exhaustive-deps -- read at close time on purpose
        const target = restoreFocusRef?.current ?? opener;
        if (target && document.contains(target)) target.focus?.();
      });
    };
  }, [restoreFocusRef]);

  // ── where focus goes on a card ──────────────────────────────────────────
  // ONE rule, whatever brought it here (a card opening, Save & next, Skip,
  // Back, Forward, the repair below, an answer on a tile): the first pink
  // tile's lead control (`firstFocusTarget`: its filled button, else its first
  // control that is not an Edit), and with nothing pink left, Save & next. A field the
  // operator is typing in is left alone.
  //
  // A pink tile can be on the page before its controls are (the card's context
  // is still loading), and Save & next is not the answer while something is
  // pink. So the focus is OWED until it can be given: the card header holds it
  // meanwhile, and the panel observer below pays the debt once the controls
  // arrive, while focus is still parked on the header (anyone who has moved
  // focus on their own is not chased).
  // Read by the callbacks below at the moment they run, never closed over.
  const pinkCountRef = useRef(pinkCount);
  const isDoneRef = useRef(isDone);
  const skeletonRef = useRef(skeleton);
  useEffect(() => {
    pinkCountRef.current = pinkCount;
    isDoneRef.current = isDone;
    skeletonRef.current = skeleton;
  });
  const focusOwed = useRef(false);
  // The pending delete line, readable from a frame callback (never closed over).
  const cardDeletedPendingRef = useRef(cardDeletedPending);
  useEffect(() => {
    cardDeletedPendingRef.current = cardDeletedPending;
  });
  const placeFocus = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const active = document.activeElement;
    if (active && panel.contains(active) && isEditableTarget(active)) {
      focusOwed.current = false;
      return;
    }
    const pink = panel.querySelector<HTMLElement>('[data-tidy-level="fix"]');
    const first = pink ? firstFocusTarget(pink) : null;
    // A combobox opens its list on focus; code handing focus over never opens it.
    if (first) {
      focusOwed.current = false;
      focusWithoutOpening(first);
    } else if (pinkCountRef.current === 0 && !skeletonRef.current && saveRef.current) {
      focusOwed.current = false;
      saveRef.current.focus();
    } else {
      // Under the skeleton the card is not there yet: the header holds focus and
      // the debt stays owed until the card is shown.
      headerRef.current?.focus({ preventScroll: true });
    }
  }, []);

  // On every card. `reviewing` is a dependency on purpose: "Review the N
  // skipped" changes it in the same transition that moves the walk to the first
  // skipped card, so that landing is placed by this effect, not left to the
  // lost-focus repair below. The end screen has no tiles: its header group.
  useEffect(() => {
    if (!currentId && !isDone) return;
    focusOwed.current = !isDone;
    const id = requestAnimationFrame(() => {
      if (isDone) {
        const active = document.activeElement;
        if (!(active && panelRef.current?.contains(active) && isEditableTarget(active))) {
          headerRef.current?.focus({ preventScroll: true });
        }
      } else {
        placeFocus();
      }
      // "Card #N deleted." is said from the frame that has just placed focus on
      // the card that arrived, so the focus move cannot cut it off. A pending
      // line for any other card is left alone (the router has not committed yet).
      const pending = cardDeletedPendingRef.current;
      if (pending && (pending.forId === null ? isDone : currentId === pending.forId)) {
        cardDeletedPendingRef.current = null;
        setAnnouncement(pending.line);
        setCardDeletedPending(null);
      }
    });
    return () => cancelAnimationFrame(id);
  }, [currentId, isDone, reviewing, skeleton, placeFocus]);

  // An ANSWER on a tile (`useAnswered`): focus goes on by the same rule, never
  // back to the control that was pressed (an answered row's Change, a reopened
  // search: one more Enter there would undo the answer). Decided a frame later,
  // from the page, so it sees the card as the answer left it.
  const [answerTick, setAnswerTick] = useState(0);
  // NEO-737: the operator has put a hand on the card on screen. Any input inside the panel counts
  // (a write reaches `onAnswered` only after the server answers, by which time the card may
  // already have settled from that very write); a skeleton is not a card, so it is never marked.
  // The card the last input was made on: an answer that lands after the walk moved on is that
  // card's, never the next one's.
  const lastInputCard = useRef<string | null>(null);
  const noteTouched = useCallback(() => {
    const open = memory.openCardId();
    if (open && !skeletonRef.current) {
      touched.current.add(open);
      lastInputCard.current = open;
    }
  }, [memory]);
  const onAnswered = useCallback((message?: string, options?: AnsweredOptions) => {
    const open = memory.openCardId();
    if (open && open === lastInputCard.current && !skeletonRef.current) touched.current.add(open);
    // An answer is a write: the cards after this one are looked at again before they are shown.
    memory.noteWrite();
    // A tile's answer saved: an earlier "Didn't save, try again" is out of date.
    setSaveFailed(false);
    if (!options?.keepFocus) setAnswerTick((t) => t + 1);
    setTagLine(options?.tag && message ? message : "");
    if (message) setAnnouncement(message);
  }, [memory]);
  // Names linked on open ADD to what is being said (a delete's line may be
  // mid-announcement); every other answer replaces it.
  const onLinked = useCallback((message: string) => {
    setAnswerTick((t) => t + 1);
    setAnnouncement((now) => (now ? now + " " + message : message));
  }, []);
  // NEO-680: a waiting name that exactly one player answers to links by itself.
  // It is said through the same line an answer is, and focus is placed by the
  // same rule, since the row the operator was on may have just been replaced.
  const onLinkedRef = useRef(onLinked);
  useEffect(() => {
    onLinkedRef.current = onLinked;
  });
  // A card shown once its skeleton has gone says what linking did to it.
  useEffect(() => {
    if (skeleton || !currentId) return;
    const note = memory.takeLinkNote(currentId);
    if (note) onLinkedRef.current(note);
  }, [skeleton, currentId, memory]);
  // Said for a card on screen; one linked under the skeleton waits for it to be shown (or is never said).
  const sayLinked = (message: string) => {
    if (currentId && steppedPast.current.has(currentId)) return;
    if (skeleton && currentId) memory.addLinkNote(currentId, message);
    else onLinked(message);
  };
  useLinkOnOpen(memory, current, sayLinked);
  // NEO-694: the open pass. Jason: "queue up all of the look ups as soon as we open
  // Tidy Up". Every pink card is linked and its names queued, in walk order, once the facts are in.
  const pinkIds = useMemo(
    () => order.filter((e) => e.attention.level === "fix").map((e) => e.row._id as string),
    [order],
  );
  useOpenPass(memory, {
    leafId,
    setSportId: sportId,
    ready: memory.factsSettled() && careerGapsReady,
    cardIds: pinkIds,
    rows: rowsById,
    onLinked: sayLinked,
  });
  // The walk's rows and open card, for the holds on the next-card pick.
  useEffect(() => {
    memory.noteRows(rowsById);
  }, [memory, rowsById]);
  useEffect(() => {
    memory.setOpenCard(currentId ?? null);
  }, [memory, currentId]);
  // The walk is the lookups' owner: its rows go when it closes or ends.
  const forgetLeaf = useMutation(api.tidyLookups.forgetLeaf);
  const forgetLeafRef = useRef(forgetLeaf);
  useEffect(() => {
    forgetLeafRef.current = forgetLeaf;
  });
  const forget = useCallback(() => {
    memory.forgetRows();
    for (const leaf of memory.leaves()) {
      try {
        void Promise.resolve(forgetLeafRef.current({ leafId: leaf })).catch(() => {});
      } catch {
        // Best effort: the rows expire on their own.
      }
    }
  }, [memory]);
  useEffect(() => {
    memory.open();
    return () => {
      memory.close();
      forget();
    };
  }, [memory, forget]);
  useEffect(() => {
    if (isDone) forget();
  }, [isDone, forget]);
  // A sentence belongs to the card it was said on: a new card starts with
  // nothing said, so the same sentence can be said again.
  const [saidOnCard, setSaidOnCard] = useState(currentId);
  if (saidOnCard !== currentId) {
    setSaidOnCard(currentId);
    setAnnouncement("");
    // A card starts unarmed, with no refusal said about the one before.
    setArmed(false);
    setDeleteFailed(null);
  }
  // "Card #N deleted." waits for the card that arrives (`null`: the end screen)
  // and is said by the focus frame above. If the router settles on some other
  // card (the next one vanished, or Back was pressed), the line is dropped so it
  // can never be said on a later visit. Only a settled id counts: the deleted
  // card, and no card at all (the replace not yet committed), leave it pending.
  if (
    cardDeletedPending &&
    currentId &&
    currentId !== cardDeletedPending.deletedId &&
    currentId !== cardDeletedPending.forId &&
    currentId !== cardDeletedPending.from
  ) {
    setCardDeletedPending(null);
  }
  useEffect(() => {
    if (answerTick === 0) return;
    focusOwed.current = true;
    const id = requestAnimationFrame(placeFocus);
    return () => cancelAnimationFrame(id);
  }, [answerTick, placeFocus]);

  // Back goes unavailable at the oldest card. It is `aria-disabled`, so focus is
  // not thrown out; if it was on Back, it moves to the next control along.
  const hadBack = useRef(canGoBack);
  useEffect(() => {
    if (hadBack.current && !canGoBack && document.activeElement === backRef.current) {
      saveForLaterRef.current?.focus({ preventScroll: true });
    }
    hadBack.current = canGoBack;
  }, [canGoBack]);

  // Focus that is lost inside the walk comes back to the walk. A tile answer
  // (No team on this card, Looks right, a picked chip) can unmount the very
  // button that was pressed; the browser then drops focus to <body>, outside
  // the dialog's key handler, and Enter and Esc go nowhere. Watch the panel
  // for changes and, one frame after the dust settles, place focus by the rule
  // above. Only a LOST focus is repaired (or one parked on the header while
  // the rule still owes a control): while focus is on any live element (a field
  // being typed in, a control that took it itself) nothing moves.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof MutationObserver === "undefined") return;
    let frame = 0;
    const settle = () => {
      frame = 0;
      const active = document.activeElement;
      const lost =
        !active ||
        active === document.body ||
        active === document.documentElement ||
        (active instanceof HTMLElement && active.matches(":disabled"));
      const parked = active === headerRef.current || active === panel;
      if (!panel.isConnected || !(lost || (parked && focusOwed.current))) return;
      if (isDoneRef.current) {
        (headerRef.current ?? panel).focus({ preventScroll: true });
        return;
      }
      focusOwed.current = true;
      placeFocus();
    };
    const observer = new MutationObserver(() => {
      if (frame === 0) frame = requestAnimationFrame(settle);
    });
    observer.observe(panel, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled"],
    });
    return () => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [placeFocus]);

  const playerNames = context?.players.map((p) => p.nameOnCard ?? p.name);
  const header = current ? cardHeaderParts(current, playerNames) : null;

  const tileProps: TidyTileProps | null =
    current && attention
      ? { row: current, context, attention, leafId, sportId, leafCards: cards, setName, setNoTeam, titleDrops: leafDrops, knownTags }
      : null;

  // Jason, 2026-11-28: the bar alone says how much is left (no count), and it covers every
  // card that needs tidying: this walk's, and, in a Tidy Up All run, every row's.
  // NEO-811 (Jason, 2026-12-13): the total is fixed when the sitting starts and the bar only
  // fills it: (total - cards still to do) / total. The run's rows count their cards the same
  // way this walk does (`walkOrder`), so the total holds when the next row opens.
  const remaining = left + (run?.after ?? 0);
  const planned = useSittingTotal((run?.before ?? 0) + openPassed.length + remaining, run);
  const done = planned - remaining;
  // Jason, 2026-11-28: the title is blue on the first card of the set, so a new set is visibly starting.
  const firstOfSet = currentId !== undefined && (trail[0] ?? currentId) === currentId;

  // The host skips the summary: it is closing (the effect above), so the end screen is never drawn.
  if (skipSummary && isDone) return null;

  return (
    <AnsweredProvider value={onAnswered}>
      <BeforeSaveProvider value={beforeSaveRegistry}>
        <DialogFrame
          labelledBy={titleId}
          scrimClassName="fixed inset-0 z-50 flex items-stretch justify-center bg-scrim sm:items-center sm:p-4"
          panelClassName="tidy-walk flex h-dvh w-full max-w-[45rem] flex-col bg-raised-deep outline-none sm:h-[calc(100dvh-2rem)] sm:rounded-lg sm:border sm:border-rule-strong sm:shadow-xl sm:shadow-offset"
          scrimRef={dialogRef}
          panelRef={panelRef}
          scrimProps={{ onKeyDown }}
          panelProps={{
            tabIndex: -1,
            onPointerDownCapture: noteTouched,
            onKeyDownCapture: noteTouched,
            // Voice Control and AXPress click with no pointer or key first; text arrives as an input event.
            onClickCapture: noteTouched,
            onInputCapture: noteTouched,
          }}
        >
            <WizardChrome
              titleId={titleId}
              title={title}
              done={done}
              planned={planned}
              forwardOnly={false}
              titleBlue={firstOfSet}
            />

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {/* The end screen's verdict, mounted for the whole sitting so the line is a
                  change to a live region already in the page (and a walk that opens on
                  the end screen announces nothing it did not just do). */}
              <p
                id={doneLineId}
                role="status"
                className={`mb-2 empty:hidden ${
                  skipped > 0
                    ? "text-base font-semibold text-neon-pink-text"
                    : stillToCheck > 0
                      ? "text-base font-semibold text-neon-blue-text"
                      : "text-sm text-ink-2"
                }`}
              >
                {isDone
                  ? skipped > 0
                    ? cardsSkippedText(skipped)
                    : stillToCheck > 0
                      ? cardsStillToCheckText(stillToCheck)
                      : awaitingLookup === 0
                        ? TIDY_ALL_CLEAR
                        : ""
                  : ""}
              </p>
              {isDone ? (
                <div
                  ref={headerRef}
                  tabIndex={-1}
                  role="group"
                  aria-labelledby={`${doneLineId} ${doneTallyId} ${doneLookupId}`}
                  className="focus-outline grid gap-2"
                >
                  {passed.length > 0 && (
                    <p id={doneTallyId} className="text-sm text-ink">
                      {cardsTallyText(fixed, skipped, stillToCheck)}
                    </p>
                  )}
                  {awaitingLookup > 0 && (
                    <p id={doneLookupId} className="text-sm text-ink-2">
                      {teamLookupStatusLine(awaitingLookup, needYouCount)}
                    </p>
                  )}
                </div>
              ) : skeleton ? (
                // NEO-694: a card the walk is still looking at. Nothing here says which card it is.
                <div
                  ref={headerRef}
                  tabIndex={-1}
                  aria-busy="true"
                  className="grid gap-3.5 focus:outline-none"
                >
                  <div className="grid justify-items-center gap-3 sm:grid-cols-[9rem_minmax(0,1fr)] sm:justify-items-start">
                    <div
                      aria-hidden="true"
                      className="w-36 rounded-md bg-chip motion-safe:animate-pulse"
                      style={{ aspectRatio: "5 / 7" }}
                    />
                    <div aria-hidden="true" className="h-5 w-3/5 rounded bg-chip motion-safe:animate-pulse" />
                  </div>
                  {[0, 1].map((n) => (
                    <div
                      key={n}
                      aria-hidden="true"
                      className="grid gap-2 rounded-[10px] border-[1.5px] border-dashed border-rule-strong px-3.5 py-3"
                    >
                      <div className="h-3.5 w-1/4 rounded bg-chip motion-safe:animate-pulse" />
                      <div className="h-2.5 w-3/5 rounded bg-chip motion-safe:animate-pulse" />
                    </div>
                  ))}
                </div>
              ) : tileProps ? (
                <div className="grid gap-3.5" key={tileProps.row._id}>
                  <div className="grid justify-items-center gap-3 text-center sm:grid-cols-[auto_minmax(0,1fr)] sm:justify-items-start sm:text-left">
                    <TidyCardFace
                      row={tileProps.row}
                      context={context}
                      setName={setName}
                      season={season}
                      variantName={variantName}
                      variantKind={variantKind}
                      knownTags={knownTags}
                    />
                    <div
                      ref={headerRef}
                      tabIndex={-1}
                      role="group"
                      aria-labelledby={headerLineId}
                      className="focus-outline grid min-w-0 gap-1"
                    >
                      <p id={headerLineId} className="text-lg font-semibold text-ink wrap-anywhere">
                        <span className="whitespace-nowrap">{header?.number}</span>
                        {header?.rest ? ` · ${header.rest}` : ""}
                      </p>
                    </div>
                  </div>
                  <SourcesDisagreeTile {...tileProps} />
                  <PlayerTile {...tileProps} />
                  <CardNameTile {...tileProps} />
                  <div className="ml-[18px] empty:hidden">
                    <CareerTile {...tileProps} />
                  </div>
                  <TeamTile {...tileProps} />
                  <AutographTile {...tileProps} />
                  <PrintRunTile {...tileProps} />
                  <UnknownTagTile {...tileProps} />
                  <TitleTile {...tileProps} />
                  <CaptionTile {...tileProps} />
                  <MoreAboutTile {...tileProps} />
                </div>
              ) : (
                <p className="text-sm text-ink-3">Finding the next card.</p>
              )}
            </div>

            <div className="grid shrink-0 gap-2 border-t border-rule-strong px-5 py-3.5">
              <div className="flex flex-wrap items-center justify-end gap-2">
                <NeonButton
                  type="button"
                  variant="secondary"
                  outline
                  className={canDelete ? undefined : "mr-auto"}
                  ref={backRef}
                  onClick={() => {
                    if (canGoBack) back();
                  }}
                  aria-disabled={!canGoBack || undefined}
                >
                  {TIDY_BACK_LABEL}
                </NeonButton>
                {canDelete && (
                  // NEO-681: left, beside Back, away from Save & next. One control whose
                  // words change, so focus stays on it between the two presses. Blur and
                  // Escape put it back; that Escape is this control's, never the walk's.
                  <NeonButton
                    ref={deleteRef}
                    type="button"
                    variant="negative"
                    outline={!armed}
                    className="mr-auto"
                    onClick={() => {
                      if (saving || skeleton || deleting !== null) return;
                      if (!armed) {
                        arm();
                        return;
                      }
                      void deleteCurrent();
                    }}
                    onBlur={disarmQuietly}
                    onKeyDown={(event) => {
                      // A held key must not arm and delete in one gesture.
                      if ((event.key === "Enter" || event.key === " ") && event.repeat) {
                        event.preventDefault();
                        return;
                      }
                      if (event.key !== "Escape" || !armed) return;
                      event.preventDefault();
                      event.stopPropagation();
                      armLine.current = null;
                      setArmed(false);
                      setAnnouncement(TIDY_DELETE_CANCELLED_LINE);
                    }}
                    aria-disabled={saving || deleting !== null || skeleton || undefined}
                  >
                    {armed ? TIDY_DELETE_CONFIRM_LABEL : TIDY_DELETE_LABEL}
                  </NeonButton>
                )}
                {isDone ? (
                  <>
                    {skippedIds.length > 0 && (
                      <NeonButton type="button" variant="secondary" onClick={reviewSkipped}>
                        {reviewButtonLabel(skipped, stillToCheck)}
                      </NeonButton>
                    )}
                    <NeonButton type="button" onClick={onClose}>
                      <HintedLabel label={TIDY_DONE_LABEL} />
                    </NeonButton>
                  </>
                ) : (
                  <>
                    <NeonButton
                      ref={saveForLaterRef}
                      type="button"
                      variant="secondary"
                      outline
                      onClick={onClose}
                    >
                      <HintedLabel label={TIDY_SAVE_FOR_LATER_LABEL} />
                    </NeonButton>
                    <NeonButton
                      type="button"
                      variant="negative"
                      outline
                      onClick={skip}
                      aria-disabled={!current || saving || undefined}
                    >
                      {TIDY_SKIP_LABEL}
                    </NeonButton>
                    <NeonButton
                      ref={saveRef}
                      type="button"
                      onClick={() => void save()}
                      aria-disabled={!canSave || undefined}
                      aria-describedby={pinkCount > 0 ? statusId : undefined}
                    >
                      <HintedLabel label={TIDY_SAVE_LABEL} />
                    </NeonButton>
                  </>
                )}
              </div>
              {/* Always mounted, so a change is announced; the line says why Save is held. */}
              <p
                id={statusId}
                role="status"
                className="min-h-4 text-right text-xs text-neon-pink-text"
              >
                {!isDone && !skeleton && pinkCount > 0 ? mustFixLine(pinkCount) : ""}
              </p>
              {/* Always mounted: what the last answer saved, for a screen reader. Kept
                  apart from the alert below. NEO-743: the answer a card-tag tile gave
                  ("Named T: Name.", "Matched T to Coach (CO).", "Dropped T from
                  listings.") is shown too, until the card or the line changes. */}
              <p
                role="status"
                className={tagLineShown ? "text-right text-xs text-ink-2" : "sr-only"}
              >
                {announcement}
              </p>
              {saveFailed && (
                <p role="alert" className="text-right text-xs text-neon-pink-text">
                  {TIDY_SAVE_FAILED}
                </p>
              )}
              {deleteFailed && (
                <p role="alert" className="text-right text-xs text-neon-pink-text">
                  {deleteFailed}
                </p>
              )}
            </div>
        </DialogFrame>
      </BeforeSaveProvider>
    </AnsweredProvider>
  );
}
