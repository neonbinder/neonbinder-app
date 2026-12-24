import React, {
  useCallback,
  useEffect,
  useMemo,
  useId,
  useReducer,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import NeonButton from "../modules/NeonButton";
import { ConfirmDialog } from "../modules/confirm-dialog";
import DialogFrame, { trapTab } from "../modules/DialogFrame";
import { Input } from "../primitives/Input";
import { countPairingEdits } from "./pairing-session-edits";
import { useFieldTestClass } from "@/src/hooks/useFieldTestClass";
import { keyboardAwareCollision } from "@/lib/dnd/keyboard-aware-collision";
import { isEditableTarget } from "../../lib/dom/is-editable-target";
// NEO-251 security review — the two bounds the server enforces on every path a
// player name can take, applied here as well so the operator finds out while
// the field is still in front of them rather than at the end of a 900-card
// commit. `MAX_CARD_PLAYERS` comes through the same `card-attention` seam the
// rest of this screen's shared card rules do.
import { MAX_CARD_PLAYERS } from "./card-attention";
import { MAX_PLAYER_NAME_LENGTH } from "../../lib/players/name-limits";
// NEO-640: one definition of "full confidence" with the predicate that decides
// whether this dialog opens at all.
import { isFullConfidence } from "./match-cards-needed";
import { Checkbox } from "../primitives/Checkbox";
// NEO-490 — the publisher's checklist as a third source: the name pairing the
// server uses (so a suggestion here is the server's own rule), the merge of
// the server's per-link answers, and the dialog's one-line row text.
import { isNoNumber } from "@/lib/checklists/match-published-checklist";
import type { AttributeTagMap } from "../../convex/lib/attributeTags";
import {
  pairedRowOf,
  unlinkableServerPair,
  type ChecklistPairAnswer,
  type ChecklistPairRequest,
} from "./checklist-match-apply";
import { checklistRowLine } from "./PublishedChecklistDialog";
import type { PairingCard, PairingResult } from "../../convex/lib/matchCards/pairingTypes";
import type {
  MatchedPair,
  PairingInitialData,
  ShelfRow,
} from "../../convex/lib/matchCards/pairingState";
import {
  candidateKey,
  checklistDragId,
  checklistDropKey,
  checklistEdits,
  conflictScopeLabels,
  domKey,
  dragId,
  isChecklistTarget,
  isMarketplacePair,
  joinCustomPlayers,
  joinPlayers,
  label,
  linkChecklist,
  matchedRowNeedsYou,
  nameChoiceOf,
  nameConflictOf,
  numberChoiceLabel,
  numberChoiceOf,
  openChecklistRows,
  otherRowHolders,
  parseChecklistDragId,
  parseDragId,
  playersConflictOf,
  plural,
  reducer,
  seedMatched,
  seedState,
  splitPlayers,
  stableNumberOf,
  type DragSide,
} from "../../convex/lib/matchCards/pairingReducer";
import { buildPairingResult } from "../../convex/lib/matchCards/pairingConfirm";
export {
  checklistRowOf,
  mergePair,
  otherRowHolders,
  rowHeldByOthers,
} from "../../convex/lib/matchCards/pairingReducer";

import {
  pickRadioOptions,
} from "./pick-options";


/**
 * NEO-137 — card-level pairing, before any NB card exists.
 *
 * Deliberately the same three-bucket screen the operator already knows from
 * set reconciliation (ReconciliationModal): matched pairs, unmatched-BSC,
 * unmatched-SL, plus a keep shelf for a card that legitimately lives on only
 * one marketplace. The vocabulary is identical because the problem is:
 * "these two lists describe the same things, tell me which line up".
 *
 * Why this exists at all: when two NB rows share one SportLots set — 1996
 * Score's Dugout Collection Artist's Proofs Series 1 and 2 both mapping to the
 * single SL "Dugout Collection Artists Proofs" — the sibling row's cards come
 * back in this row's SL fetch. Materialising them would invent bogus cards
 * under this row. Here they simply sit in unmatched-SL and are dropped unless
 * the operator deliberately keeps one, which is the same rule set
 * reconciliation already uses for marketplace noise.
 *
 * Nothing is written until Confirm. Cards are generated from confirmed pairs
 * plus kept singles, and only then do the player/team/Wikidata syncs run.
 *
 * Keyboard model (matches ReconciliationModal):
 *   Tab    — cycles filters, rows, footer buttons
 *   Enter  — confirm when focus is on Confirm
 *   Escape — cancel
 */

export type { PairingCard, PairingConflicts, PairingResult } from "../../convex/lib/matchCards/pairingTypes";

/**
 * One unmatched row: draggable, and a drop target for the other column.
 *
 * Both hooks share one id and one node, which is what makes linking work in
 * either direction for the price of one component — a BSC row dropped on a
 * SportLots row and a SportLots row dropped on a BSC row are the same link,
 * and `handleDragEnd` sorts out which end is which.
 *
 * `attributes` from `useDraggable` are deliberately NOT spread. They carry
 * `role="button"` and `tabIndex=0`, and this row is an <li> that already
 * contains two real <button>s:
 *   - `role="button"` on the wrapper makes those children presentational to
 *     assistive tech (ARIA hides nested widgets inside a widget), which would
 *     take the select/link/keep controls off the AT path entirely — the exact
 *     path this change is supposed to leave untouched.
 *   - `tabIndex=0` would add one dead tab stop per row to the dialog's focus
 *     trap (its Tab handler queries `[tabindex]:not([tabindex="-1"])`), so a
 *     900-row set would grow 900 stops that do nothing when activated.
 * The listeners alone are what the mouse and touch sensors need; the accessible
 * affordance for the same action is the click path, which is untouched.
 *
 * Plain clicks on the inner buttons still work because a drag needs 5px of
 * mouse movement or a 180ms touch hold, so it never starts from a plain press
 * (same reasoning as ParallelGroupingModal).
 *
 * NEO-300 — the <li> is also the drag's ACTIVATOR node. Without one, dnd-kit's
 * KeyboardSensor takes a Space or Enter bubbling up from ANY child as "lift
 * this row": it preventDefaults the key, so the Select / Link / Keep button
 * never fires, and a drag starts instead. That broke the keyboard path this
 * row's comment above calls the accessible one. With the <li> as the
 * activator, only a key pressed on the <li> itself lifts it — and the <li>
 * is deliberately not focusable, so keyboard users link by Select + Link,
 * exactly as before.
 */
function PairableRow({
  side,
  cardKey,
  acceptsChecklist = false,
  children,
}: {
  side: DragSide;
  cardKey: string;
  /** NEO-490 — a checklist row may be dropped here (the card is a leftover). */
  acceptsChecklist?: boolean;
  children: React.ReactNode;
}) {
  const id = dragId(side, cardKey);
  const {
    listeners,
    setNodeRef: setDragRef,
    setActivatorNodeRef,
    isDragging,
  } = useDraggable({ id });
  const { setNodeRef: setDropRef, isOver, active } = useDroppable({ id });
  const setRef = useCallback(
    (node: HTMLLIElement | null) => {
      setDragRef(node);
      setDropRef(node);
      setActivatorNodeRef(node);
    },
    [setDragRef, setDropRef, setActivatorNodeRef],
  );
  // Highlight only for a drop that would actually DO something. A row is its
  // own droppable, and same-column drops are no-ops, so an unconditional
  // `isOver` would promise a link that `handleDragEnd` then declines to make.
  // NEO-490: a checklist row dragged over is a link only onto a leftover.
  const activeId = typeof active?.id === "string" ? active.id : undefined;
  const isLinkTarget =
    isOver &&
    activeId !== undefined &&
    (parseChecklistDragId(activeId) !== undefined
      ? acceptsChecklist
      : parseDragId(activeId)?.side !== side);

  return (
    <li
      ref={setRef}
      // A-N3: the handle a Keep re-queries to move focus to the next row.
      data-pair-row={`${side}:${cardKey}`}
      {...listeners}
      className={`flex items-center gap-2 rounded cursor-grab active:cursor-grabbing ${
        isDragging ? "opacity-40" : ""
      } ${isLinkTarget ? "ring-2 ring-selection bg-pick-blue" : ""}`}
    >
      {children}
    </li>
  );
}

/**
 * NEO-490 — one checklist row: draggable onto its card (a linked row is no
 * longer listed, NEO-591).
 *
 * Same rules as `PairableRow`: the <li> is the activator and is not
 * focusable, the draggable's own attributes are not spread (they would hide
 * the row's buttons from assistive tech), and the button path — select the
 * row, then Link on the card — is the keyboard way to do the same thing.
 * `data-checklist-row` is the handle focus is re-queried by after a link or
 * an unlink swaps the row's controls.
 */
function ChecklistRowItem({
  rowIndex,
  children,
}: {
  rowIndex: number;
  children: React.ReactNode;
}) {
  const { listeners, setNodeRef, setActivatorNodeRef, isDragging } =
    useDraggable({ id: checklistDragId(rowIndex) });
  const setRef = useCallback(
    (node: HTMLLIElement | null) => {
      setNodeRef(node);
      setActivatorNodeRef(node);
    },
    [setNodeRef, setActivatorNodeRef],
  );
  return (
    <li
      ref={setRef}
      data-checklist-row={rowIndex}
      {...listeners}
      className={`flex items-center gap-2 rounded cursor-grab active:cursor-grabbing ${
        isDragging ? "opacity-40" : ""
      }`}
    >
      {children}
    </li>
  );
}


/**
 * NEO-251 — ONE "the two marketplaces disagree, pick one" control.
 *
 * Extracted verbatim from the name-conflict block NEO-189 built, and then used
 * for the roster conflict too. The extraction is the point: the two controls
 * are the same decision about different fields, and a second hand-written copy
 * is how a screen ends up with two radiogroups that behave differently under
 * the arrow keys, announce themselves differently, and drift apart the first
 * time either is fixed. The name-conflict markup is byte-for-byte what it was
 * — same classes, same aria, same DOM order — because the Maestro flow and
 * roughly forty unit assertions address it by its rendered text.
 *
 * `handleAttr` is a data attribute rather than an id because the focus helper
 * re-queries this subtree AFTER a dispatch: `ordered()` re-sorts
 * `state.matched` on every action, so an index or an element ref captured
 * beforehand cannot be trusted to still mean the same row.
 *
 * Deliberately NOT parameterised: the accent. Both conflicts use the same pink
 * rail and the same ⚠. A second alert colour on one row would make the two
 * controls compete for the operator's eye and dilute what pink means on this
 * screen — the words and the accessible names are what say which decision is
 * which.
 */
type ConflictSide = "bsc" | "sportlots" | "custom";

function ConflictRadioGroup<S extends string = ConflictSide>({
  handleAttr,
  handleKey,
  groupLabel,
  warningId,
  warning,
  radioGroupLabel,
  options,
  chosen,
  onChoose,
  children,
}: {
  /** e.g. `data-name-conflict` — the row handle the focus helper re-queries. */
  handleAttr: string;
  handleKey: string;
  /** Names the region: "Name conflict on #227c". */
  groupLabel: string;
  warningId: string;
  /**
   * The sentence explaining why there is a choice at all. Absent for a choice
   * with nothing wrong in it (the number picker when the sources agree): no
   * sentence, no pink rail.
   */
  warning?: string;
  /** Names the radiogroup: "Name for #227c". */
  radioGroupLabel: string;
  options: Array<{ side: S; label: string; ariaLabel: string }>;
  chosen: S;
  /**
   * `viaKeyboard` exists because the two ways of choosing need different
   * follow-through: an arrow key moves focus WITH selection (the APG pattern),
   * so the caller has to re-focus the newly-checked radio after the render; a
   * click already left focus on the right element.
   */
  onChoose: (side: S, viaKeyboard: boolean) => void;
  /** Extra controls under the pills — the roster conflict's own text field. */
  children?: React.ReactNode;
}) {
  return (
    <div
      role="group"
      // Named by the row's SCOPE, not by `label(m.card)`: see
      // `conflictScopeLabels`. The name has to hold still while the operator
      // uses the control it names.
      aria-label={groupLabel}
      // COLUMN, not a wrapping row. As `flex flex-wrap` the warning sentence
      // and the pills sat side by side when they happened to fit and dropped
      // below when they did not, so the same control was laid out differently
      // on adjacent rows purely as a function of how long the two values were
      // — the operator has to re-find the pills on every row. The sentence is
      // the explanation and the pills are the decision; they read
      // top-to-bottom, always. (The pills themselves still wrap — see the
      // radiogroup's own `flex flex-wrap` below.)
      className={`flex flex-col items-start gap-1.5 border-l-2 pl-2 py-1 ${
        warning ? "border-neon-pink-text" : "border-rule-strong"
      }`}
      {...{ [handleAttr]: handleKey }}
    >
      {/* The sentence is ink, not pink: these groups sit on the Matched
          row's tile, and pink text misses 4.5:1 on a dark tile (3.2:1). The
          pink rail beside it (3.2:1 there, 5.9:1 on light's white tile, past
          the 3:1 a mark needs) still says "decide this". */}
      {warning && (
        <span id={warningId} className="text-xs text-ink">
          {/* Decorative — the sentence itself carries the meaning, so AT
              shouldn't also be made to announce "warning sign" first. */}
          <span aria-hidden="true">⚠</span> {warning}
        </span>
      )}
      {/*
        a11y (NEO-189 audit) — this is a mutually exclusive,
        always-exactly-one-chosen set, i.e. exactly the case the WAI-ARIA APG
        radio-group pattern is for, not independent aria-pressed toggles (which
        carry no guarantee, semantic or enforced, that they're mutually
        exclusive, and give a keyboard user no arrow-key way to move between
        them as a set). Kept visually as pill buttons per the design — only the
        semantics and keyboard handling changed.
      */}
      <div
        role="radiogroup"
        aria-label={radioGroupLabel}
        aria-describedby={warning ? warningId : undefined}
        className="flex flex-wrap items-center gap-2"
        onKeyDown={(e) => {
          if (
            !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)
          ) {
            return;
          }
          // The APG pattern moves focus WITH selection on a single-select
          // radio group, and wraps at both ends. This used to be a toggle,
          // which was only correct while there were exactly two options — an
          // operator-typed value makes a third, and a toggle would have made
          // it unreachable by keyboard while leaving it clickable by mouse.
          // The order matches the rendered order, so "next" means the pill to
          // the right.
          e.preventDefault();
          const at = options.findIndex((o) => o.side === chosen);
          const step = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
          const next =
            options[(at + step + options.length) % options.length];
          onChoose(next.side, true);
        }}
      >
        {options.map((option) => (
          <button
            key={option.side}
            type="button"
            role="radio"
            aria-checked={chosen === option.side}
            // Roving tabindex: only the checked radio is a Tab stop, matching
            // native radio-group behaviour and the APG pattern.
            tabIndex={chosen === option.side ? 0 : -1}
            // The accessible name STARTS WITH the visible label so it
            // satisfies WCAG 2.5.3 Label in Name — a speech-input user saying
            // "click <value>" has to match what is actually announced.
            aria-label={option.ariaLabel}
            onClick={() => onChoose(option.side, false)}
            // The committed-selection pattern (DESIGN.md, Lists and
            // pickers): the cards columns' own blue pick plus
            // `selection-edge`. At rest a pill is `chip-strong`, the step for
            // "a tag sitting on a row tile": plain `chip` equals the Matched
            // row's own fill in dark and would vanish into it.
            className={`text-xs rounded border px-2 py-1.5 ${
              chosen === option.side
                ? "bg-pick-blue border-pick-blue-rule text-pick-blue-ink selection-edge"
                : "bg-chip-strong border-row-rule text-ink-2"
            }`}
          >
            {/* 1.4.1 Use of Color — the blue/grey fill pair differs by hue
                more than lightness, indistinguishable to a colour-blind
                operator deciding which value wins. The checkmark is the
                non-colour cue in both modes, and light adds the
                `selection-edge` line. */}
            {chosen === option.side && <span aria-hidden="true">✓ </span>}
            {option.label}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

/**
 * NEO-195 / NEO-330 a11y — the visible streaming sentence. Static text, NOT a
 * live region: it ticks "(7 of 20 done)" on every card, and a live region
 * re-reading the whole sentence per tick drowns the operator. The coarse
 * announcements below speak for it instead. Exported for the test.
 */
export function pairingStreamingSentence(progress?: { ready: number; total: number }): string {
  const count =
    progress && progress.total > 0 ? ` (${progress.ready} of ${progress.total} done)` : "";
  return `Pair away — teams are still resolving in the background${count}. Confirm unlocks when the fetch finishes.`;
}

/** Said at each quarter of the way through: "Teams resolving — 10 of 20 done." */
export function pairingStreamProgressAnnouncement(ready: number, total: number): string {
  return `Teams resolving — ${ready} of ${total} done.`;
}

/** Said once when the stream ends with the dialog open, then cleared. */
export const PAIRING_STREAM_DONE_ANNOUNCEMENT = "Teams are in. Confirm is ready.";

/** Said instead of the done announcement when some teams missed the wait. */
export function pairingStreamLateAnnouncement(teamsLateNotice: string): string {
  return `Confirm is ready. ${teamsLateNotice}`;
}

/** NEO-490 — Confirm could not get the server's answer for the checklist links. */
export const CHECKLIST_LINKS_FAILED =
  "Whoa, your checklist links didn't stick. Nothing's saved yet — hit Confirm to try again.";

/** Where `CHECKLIST_LINKS_FAILED` shows; Confirm is described by it. */
const CHECKLIST_ERROR_ID = "pairing-checklist-error";

/** NEO-490 / NEO-496 — added under the usual subtitle when the checklist is a source. */
export const CHECKLIST_COLUMN_SUBTITLE =
  "Your checklist's in the mix too. Link a leftover row to its card, or keep it as a card of its own. Rows left in the list don't get saved.";

/** NEO-496 — the usual subtitle, when a checklist row can be kept too. */
export const CHECKLIST_SOURCES_SUBTITLE =
  "No cards save until you confirm. Anything left below gets tossed. Keep it to save it.";

/** NEO-496 — every card lined up across the sources, the checklist among them. */
export const CHECKLIST_ALL_LINED_UP =
  "Every card lines up across your sources. Review and confirm — no cards are saved until you do.";

/** NEO-490 — the checklist's own gesture, said on screen like the card one. */
export const CHECKLIST_LINK_HINT =
  "Pick a checklist row, then hit Link on its card (or drag the row onto it).";

/**
 * NEO-496 — the checklist column's heading, in the same words as
 * "BSC only (N)": the rows on the checklist alone, still waiting on a link
 * or a Keep.
 */
export function checklistColumnHeading(open: number, setCards = false): string {
  return setCards
    ? `Set cards only (${open.toLocaleString("en-US")})`
    : `Checklist only (${open.toLocaleString("en-US")})`;
}

/**
 * NEO-779 — the third column in Set Up link mode holds the set's own cards,
 * not an uploaded checklist: its hint and its empty state say so.
 */
export const SET_CARDS_LINK_HINT =
  "Pick one of this set's cards, then hit Link on its marketplace card (or drag it onto it).";
export const SET_CARDS_ALL_FOUND = "Every card in this set found its marketplace match.";

/** NEO-496 — the checklist column when every row found its card. */
export const CHECKLIST_ALL_FOUND = "Every checklist row found its card.";

/**
 * NEO-496 — the server's checklist pairing, as a card's chip: "On checklist"
 * for a number match, "Checklist: #FS-3" when the card paired by name and the
 * row prints another number, "Checklist: NNO" when the row prints none (the
 * hand link's chip reads the same; not a conflict), and the % for a near-name
 * pair, like a fuzzy BSC/SportLots link.
 */
export function serverChecklistChipText(link: NonNullable<PairingCard["checklistLink"]>): {
  label: string;
  /** The row's number as the chip prints it, for the tooltip. */
  printed: string | undefined;
  percent: string | null;
} {
  // NEO-591 (variations): a stem pair is the row's number beside the card's
  // variation ("Checklist: #38" on 38, 38b and 38c), and no %: the row is
  // shared by design, not a near match.
  const number = (link.checklistNumber ?? (link.via === "stem" ? link.row?.number : undefined))?.trim();
  return {
    label: number
      ? `Checklist: ${isNoNumber(number) ? "NNO" : `#${number}`}${link.via === "stem" ? " · all versions" : ""}`
      : "On checklist",
    printed: number || undefined,
    percent:
      link.via !== "stem" && link.confidence !== undefined && !isFullConfidence(link.confidence)
        ? `${Math.round(link.confidence * 100)}%`
        : null,
  };
}

/**
 * N2 — a checklist chip's tooltip: the number the checklist prints for the
 * card, or (no number) that the card is on the checklist.
 */
export function checklistNumberTitle(printed: string | undefined): string {
  if (printed && isNoNumber(printed)) return "Your checklist prints this card with no number";
  return printed
    ? `Your checklist prints this card as #${printed}`
    : "This card is on your checklist";
}

/**
 * NEO-591 — the % a Matched row shows. A pair made by name while the numbers
 * differ is as sure as its least sure link, so the checklist link's own
 * confidence lowers the pair's (a hand link, 0, stays unscored). Without
 * `sourceNumbers` it is the pair's, as it always was.
 */
export function shownConfidence(pair: {
  confidence: number;
  card: Pick<PairingCard, "sourceNumbers" | "checklistLink">;
}): number {
  const link = pair.card.checklistLink?.confidence;
  if (pair.confidence === 0 || !pair.card.sourceNumbers || link === undefined) {
    return pair.confidence;
  }
  return Math.min(pair.confidence, link);
}

/**
 * Keep and Keep all, on every column: NeonButton's green outline, the same
 * button Reconcile's "Keep all" is (green: a kept card goes on to be saved).
 * 28px keeps a row one line on a desk; 44px on a phone.
 */
const KEEP_BUTTON = "min-h-[28px] shrink-0 whitespace-nowrap max-sm:min-h-11";

/**
 * The Unlink inside a checklist chip. A solid underline: the dotted one is
 * reserved for a name you can edit (the Matched rows' name choice).
 */
const CHIP_UNLINK =
  "min-h-6 rounded-r border-l border-pick-teal-rule px-1.5 font-semibold underline underline-offset-2 hover:text-ink focus-outline";

/**
 * A pick radio's own mark: a ring, filled when picked. The picked fill and
 * `selection-edge` alone are colour (and in dark the edge is clear), so the
 * mark says "picked" by shape too (WCAG 1.4.1). Drawn in the button's own
 * ink; the state itself is `aria-checked`.
 */
function RadioMark({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="mr-2 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-current align-middle"
    >
      {checked && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
    </span>
  );
}

/**
 * The chip, with (NEO-496) the same Unlink inside it a hand link's chip has
 * when the server's pair can be undone (`unlink`).
 */
function serverChecklistChip(
  link: NonNullable<PairingCard["checklistLink"]>,
  unlinkButton?: React.ReactNode,
  /**
   * The % the row beside the chip already prints ("62%"). The chip then keeps
   * only the words for a screen reader, and reads out THAT number.
   */
  shownPercent?: string,
) {
  const { label: text, printed, percent } = serverChecklistChipText(link);
  return (
    <span className="inline-flex shrink-0 items-stretch rounded border border-pick-teal-rule bg-pick-teal text-xs text-pick-teal-ink">
      <span
        className="flex items-center px-1.5 py-0.5"
        title={checklistNumberTitle(printed)}
      >
        {text}
      </span>
      {percent && shownPercent === undefined && (
        // A3: the percent alone says nothing to a screen reader; the hidden
        // words say what it measures. `relative` keeps the sr-only text
        // inside the chip.
        <span
          className="relative flex items-center border-l border-pick-teal-rule px-1.5 py-0.5 font-semibold"
          title="How close the names are"
        >
          <span className="sr-only">Name match </span>
          {percent}
        </span>
      )}
      {percent && shownPercent !== undefined && (
        // The row shows its % already; the chip keeps the words for a screen
        // reader without printing it twice, and says the number the row shows.
        <span className="relative">
          <span className="sr-only">Name match {shownPercent}</span>
        </span>
      )}
      {unlinkButton}
    </span>
  );
}

/**
 * NEO-490 a11y — what the checklist status region says. Kept as plain
 * functions so the words are one place for the dialog and its tests.
 */
export function checklistSelectedAnnouncement(rowNumber: string, setCards = false): string {
  return `${setCards ? "Set card" : "Checklist row"} ${rowNumber} selected. Press Link on a card.`;
}
export const CHECKLIST_SELECTION_CLEARED = "Selection cleared.";
/**
 * NEO-591 (a11y) — said when a hand link (click or drop) pairs a BSC card with
 * a SportLots card and there is no conflict to look at: the pair is now one
 * Matched row, which is folded.
 */
export function pairLinkedAnnouncement(bscLabel: string, slLabel: string): string {
  return `Linked ${bscLabel} to ${slLabel}. Moved to Matched.`;
}
export function checklistLinkedAnnouncement(
  rowNumber: string,
  cardLabel: string,
  rowsLeft: number,
  /** NEO-591: the card left its list and now sits in Matched. */
  movedToMatched = false,
  /** NEO-779: the third column holds the set's own cards, which are never kept. */
  setCards = false,
): string {
  const left =
    rowsLeft === 0
      ? setCards
        ? "Every set card is linked."
        : "Every checklist row is linked or kept."
      : `${plural(rowsLeft, "row")} left to link.`;
  return `Linked ${setCards ? "set card" : "checklist row"} ${rowNumber} to ${cardLabel}.${
    movedToMatched ? " Moved to Matched." : ""
  } ${left}`;
}
/**
 * NEO-591 — said when Unlink sends a hand-linked card back to its list (BSC
 * only, SportLots only or Keeping); its row is back in Checklist only.
 */
export function checklistUnlinkedMovedAnnouncement(
  cardLabel: string,
  list: string,
  setCards = false,
): string {
  return `Unlinked from ${cardLabel}. Moved back to ${list} and ${setCards ? "Set cards only" : "Checklist only"}.`;
}
export const CHECKLIST_UNLINKED = "Unlinked.";
/**
 * NEO-591 (variations) — said when Unlink leaves a checklist row other cards
 * still share: only this card let go, so the row is not back on the list.
 * Names the others by number up to two, else counts them.
 */
export function checklistUnlinkedSharedAnnouncement(
  cardNumber: string,
  rowNumber: string,
  others: readonly string[],
): string {
  const covers =
    others.length > 2
      ? `${others.length} other cards`
      : others.map((n) => numberChoiceLabel(n)).join(" and ");
  return `Unlinked from ${numberChoiceLabel(cardNumber)}. Row ${numberChoiceLabel(rowNumber)} still covers ${covers}.`;
}
/**
 * A-N1 — said when the operator's own Unlink drops a checklist link: which
 * card it left, and that the row can be picked again.
 */
export function checklistUnlinkedAnnouncement(
  cardLabel: string | undefined,
  setCards = false,
): string {
  const back = setCards ? "Set card's back on the list." : "Checklist row's back on the list.";
  return cardLabel
    ? `Unlinked from ${cardLabel}. ${back}`
    : `${CHECKLIST_UNLINKED} ${back}`;
}

/** A-N3 — the card after `card` in `list`, else the one before; by key. */
function neighbourOf(list: readonly PairingCard[], card: PairingCard): PairingCard | undefined {
  const key = candidateKey(card);
  const at = list.findIndex((c) => candidateKey(c) === key);
  if (at < 0) return undefined;
  return list[at + 1] ?? list[at - 1];
}

/**
 * A-N4 — where an arrow, Home or End moves a roving radio group of `count`
 * radios from index `at` (-1: none focused), wrapping at both ends; null for
 * any other key.
 */
export function radioStep(key: string, at: number, count: number): number | null {
  if (count === 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowDown" || key === "ArrowRight") return at < 0 ? 0 : (at + 1) % count;
  if (key === "ArrowUp" || key === "ArrowLeft") {
    return at < 0 ? count - 1 : (at - 1 + count) % count;
  }
  return null;
}

/** A marketplace Unlink or Remove took a checklist link with it. */
export function checklistLinkDroppedAnnouncement(rowNumber: string, setCards = false): string {
  return `${setCards ? "Set card" : "Checklist row"} ${rowNumber} unlinked too.`;
}

/** How long the done announcement stays in the region before it is cleared. */
export const PAIRING_STREAM_DONE_CLEAR_MS = 5000;

/**
 * Delay before the opening announcement, so the region (mounted with the
 * dialog) is in the accessibility tree before its text changes — text present
 * at insertion is not reliably announced.
 */
const PAIRING_STREAM_START_DELAY_MS = 150;

export default function CardPairingModal({
  isOpen,
  onClose,
  onConfirm,
  setLabel,
  initialData,
  isStreaming,
  streamSettled,
  streamProgress,
  teamsLateNotice,
  restoreFocusRef,
  waitingSlot,
  sources,
  resolveChecklistPairs,
  knownTags,
}: {
  /** NEO-743 — the card-tag vocabulary (`useKnownTags`); a tag matched to RC reads as RC here. */
  knownTags?: AttributeTagMap;
  /**
   * NEO-496 — the sources this fetch draws cards from (`fetchCardChecklist`'s
   * `sources`, or the caller's prediction until it returns). A marketplace
   * column shows when its side is a source (or holds a card); the checklist
   * column shows when the checklist is one. Omitted: both marketplace
   * columns, and a checklist column only once checklist rows arrive.
   */
  sources?: readonly ("bsc" | "sportlots" | "checklist")[];
  /**
   * NEO-490 — asks the server what each link means for its card (teams,
   * conflicts, filled players). Called at Confirm when any link exists; the
   * dialog itself stays Convex-free.
   */
  resolveChecklistPairs?: (
    pairs: ChecklistPairRequest[],
  ) => Promise<ChecklistPairAnswer[]>;
  /**
   * NEO-487 — the host's "Waiting on BuySportsCards…" line for this fetch,
   * shown under the streaming sentence. The dialog covers the page's own
   * copy while it is open, so it carries the host's here.
   */
  waitingSlot?: React.ReactNode;
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (result: PairingResult) => Promise<void>;
  /** e.g. "Dugout Collection Artist's Proofs Series 1" — for the heading. */
  setLabel?: string;
  initialData: PairingInitialData;
  /**
   * NEO-195 — the fetch is still running and more candidates are coming.
   *
   * Review may begin, but Confirm is BLOCKED while this is true: committing
   * mid-stream would save a partial checklist and silently discard every card
   * that had not arrived yet. Early review is the point; early commit is a bug.
   */
  isStreaming?: boolean;
  /**
   * NEO-341 — the parent has SEEN this fetch's whole batch with every team
   * lookup landed (`streamedBatchSettled`). Confirm stays blocked until it
   * has, even after `isStreaming` goes false: the fetch action's promise
   * resolves before the client necessarily has its last team writes, and a
   * card confirmed without its team skips the entity-review wizard.
   *
   * Omitted means "nothing to wait for" — a caller that does not stream.
   */
  streamSettled?: boolean;
  /** Progress for the streaming banner: cards released / cards found so far. */
  streamProgress?: { ready: number; total: number };
  /**
   * NEO-330 — what to say when the wait has ENDED with some teams still
   * out (`streamProgress.ready < total` once Confirm is no longer blocked —
   * `isStreaming` false and, NEO-341, `streamSettled` latched: exactly the
   * owner's "teams late" condition). The owner passes its
   * `TEAMS_LATE_NOTICE`, so the sync banner behind this modal and the line in
   * its footer say one sentence from one source. The line shows only while it
   * is true — a team that lands afterwards takes it away, the same rule the
   * owner's Confirm wrapper applies.
   */
  teamsLateNotice?: string;
  /**
   * a11y (NEO-221) — where to send keyboard focus when this dialog closes,
   * PREFERRED over this component's own `document.activeElement`-at-mount
   * capture.
   *
   * That capture is correct the FIRST time this opens (a plain click, nothing
   * unmounts in between). It is not reliable when `CardChecklist` reopens this
   * same modal via the entity wizard's "Back to Match Cards": that click unmounts
   * the wizard (removing whatever had focus — the "Back to Match Cards" button
   * itself) in the same state update that flips `isOpen` back to true, so by
   * the time this component's mount effect runs, the browser has already
   * blurred to `<body>` — capturing that "restores" focus to nowhere. Mirrors
   * `SyncReviewModal`'s own `restoreFocusRef` for the identical reason.
   * Optional and additive: omitting it keeps the original capture-on-mount
   * behavior for every existing caller/test.
   */
  restoreFocusRef?: RefObject<HTMLElement | null>;
}) {
  const [state, dispatch] = useReducer(
    reducer,
    { initialData, checklistSource: sources?.includes("checklist") === true, tags: knownTags },
    seedState,
  );
  // The vocabulary can arrive (or change) after the dialog opened.
  useEffect(() => {
    dispatch({ type: "SET_TAGS", tags: knownTags });
  }, [knownTags]);
  const [selectedBsc, setSelectedBsc] = useState<string | null>(null);
  /** NEO-490 — the checklist row picked for the button path, by row index. */
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const [checklistFilter, setChecklistFilter] = useState("");
  /** NEO-490 — the server could not answer for the links at Confirm. */
  const [checklistError, setChecklistError] = useState<string | null>(null);
  /**
   * NEO-490 a11y — Confirm is waiting on `resolveChecklistPairs`. Confirm
   * stays FOCUSABLE meanwhile (`aria-disabled`, the house pattern), so focus
   * is never dropped to <body> while the links are asked about, and a failure
   * can hand it straight back to the button the alert describes.
   */
  const [resolvingChecklist, setResolvingChecklist] = useState(false);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const checklistFilterRef = useRef<HTMLInputElement | null>(null);
  /**
   * NEO-490 a11y — the checklist's own always-mounted `role="status"` region.
   * Separate from `liveRegionRef` on purpose: that one is the stream's, and
   * clears its "done" line on a timer that must not eat a link announcement.
   */
  const checklistAnnouncerRef = useRef<HTMLDivElement | null>(null);
  const announceChecklist = useCallback((text: string) => {
    const el = checklistAnnouncerRef.current;
    if (!el) return;
    // The same words twice running would not be read again; a trailing
    // no-break space makes the second one a change.
    el.textContent = el.textContent === text ? `${text}\u00A0` : text;
  }, []);
  /** The card whose checklist link the operator's own Unlink is dropping. */
  const explicitUnlinkRef = useRef<string | null>(null);
  /**
   * NEO-189 follow-up — which matched row's title is open for editing, keyed
   * on `candidateKey`.
   *
   * NOT the array index, for the reason `LINK`, `KEEP` and `refocusSelectedRadio`
   * all avoid indexes: `ordered()` re-sorts `state.matched` after every
   * dispatch, and `ABSORB` inserts rows into it while the operator works. A
   * held index would silently come to mean a DIFFERENT row — so an `UNLINK`
   * or a streamed arrival elsewhere in the list would leave an open text field
   * sitting on someone else's card, which is the same class of bug as
   * number-keyed KEEP moving the wrong row to the shelf.
   *
   * A key that no longer matches any row (its row was unlinked out of
   * `matched`) simply matches nothing and no editor renders — the state is
   * self-cancelling rather than dangling.
   */
  const [editingKey, setEditingKey] = useState<string | null>(null);
  /** The in-progress text. Only meaningful while `editingKey` is set. */
  const [editDraft, setEditDraft] = useState("");
  /**
   * NEO-251 — the in-progress text of ONE roster field, keyed on
   * `candidateKey` for the same reason `editingKey` is: `ordered()` re-sorts
   * `state.matched` after every dispatch and `ABSORB` inserts rows into it, so
   * a held index would come to mean a different row and leave a half-typed
   * roster sitting on somebody else's card.
   *
   * One draft at a time rather than a map: only one field can have focus, and
   * a map would keep stale text alive for rows the operator has moved on from.
   * With no draft the field simply renders the row's current roster, so
   * `CHOOSE_PLAYERS` is reflected in it immediately.
   *
   * Unlike the title editor this field is always mounted, so Escape does not
   * unmount it and there is no removal-blur to race — hence no
   * `editSessionDoneRef` equivalent.
   */
  const [playersDraft, setPlayersDraft] = useState<{
    key: string;
    text: string;
  } | null>(null);
  /**
   * a11y (accessibility audit, NEO-251) — WCAG 3.3.1 Error Identification for
   * the two silent-refusal paths `RENAME` and `EDIT_PLAYERS` added over an
   * unbounded field: an over-length name or an over-count roster used to be
   * discarded with the input simply reverting to its old value and NOTHING
   * announced, sighted or not. These hold the message to show (and, for the
   * roster field, block the draft-clearing that was erasing what the operator
   * typed) until they correct it or move on. Keyed like `editingKey` /
   * `playersDraft` for the same reason: only one field can be in error at a
   * time, and a stale key must not paint an error on a row the operator has
   * moved off of.
   */
  const [nameError, setNameError] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const [playersError, setPlayersError] = useState<{
    key: string;
    message: string;
  } | null>(null);
  /**
   * Has the OPEN edit session already been settled?
   *
   * `finishEdit` has two triggers that a real browser fires as a PAIR, not as
   * alternatives: a browser dispatches `blur` when the focused element is
   * removed from the DOM, and settling an edit removes the field. So Escape
   * produces keydown → unmount → blur, and the blur arrives at a handler that
   * commits — resurrecting the draft the operator just cancelled. Enter has
   * the same shape; it is merely harmless there because both calls commit the
   * same text.
   *
   * A ref rather than state on purpose: it has to be readable and writable
   * synchronously WITHIN one browser event sequence, before React has
   * re-rendered anything. A state flag would still be stale when the blur
   * lands, which is exactly the window this closes.
   *
   * Reset when a new edit opens, not when one closes, so the flag's meaning is
   * "this session is spoken for" rather than "no edit is open" — the stray
   * blur arrives after `editingKey` is already null, so the latter could not
   * distinguish it from anything else.
   *
   * jsdom does not model removal-blur, so this is pinned by a test that
   * dispatches the two events explicitly inside one `act()`.
   */
  const editSessionDoneRef = useRef(false);
  const [bscFilter, setBscFilter] = useState("");
  const [slFilter, setSlFilter] = useState("");
  // Collapsed by default ONLY when there is unmatched work to do — the point
  // of collapsing is to put the operator's attention on the columns below.
  // With nothing unmatched there are no columns, and a collapsed dialog shows
  // three empty sections and a "▶ Matched (220)" the operator has to expand to
  // see anything at all.
  // NEO-717: "Only cards that need you" is on at open and hides the clean rows,
  // so the long Matched list no longer pushes the columns off screen and
  // Matched opens expanded: the checkbox filters that list, and a folded list
  // would leave it visibly doing nothing. The one exception is a list with
  // nothing to show (every Matched row clean, or no Matched row at all): there
  // the columns are the work, so the collapse rule above still applies.
  // NEO-496: read from the seeded state, not `initialData` — a card the
  // checklist paired is in Matched, not a leftover. Leftover checklist rows
  // do not collapse it: the matched pairs are the rows' link targets.
  const [matchedCollapsed, setMatchedCollapsed] = useState(
    () =>
      (state.unmatchedBsc.length > 0 || state.unmatchedSl.length > 0) &&
      state.matched.every((m) => !matchedRowNeedsYou(state, m, sources ?? [])),
  );
  const [confirming, setConfirming] = useState(false);
  // NEO-591: Keeping folds away like Matched. Open by default: what the
  // operator kept is what they came to check.
  const [keepingCollapsed, setKeepingCollapsed] = useState(false);
  // NEO-717 (Jason, 2026-12-02: "add a toggle ... so that it only shows cards
  // that need to be updated and turn that toggle on by default"). View only,
  // never stored (product rule 9): it hides Matched rows, never saves or drops
  // one, and which rows it hides is derived from live state on every render.
  const [onlyNeedsYou, setOnlyNeedsYou] = useState(true);
  // NEO-717 audit: a row must not vanish under the operator's hands. Both are
  // view-only React state, never stored and never saved (rule 9).
  //  - `pinnedKey`: the Matched row (`domKey`) focus is inside right now. It
  //    counts as needing the operator until focus leaves the row or the
  //    checkbox is toggled.
  //  - `touchedKeys`: every card (`candidateKey`) the operator changed in this
  //    dialog session (a name or number pick, a name or roster edit, a link or
  //    an unlink). Each stays visible for the rest of the session, through
  //    unticking and re-ticking the checkbox.
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const [touchedKeys, setTouchedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const touch = useCallback((...keys: string[]) => {
    setTouchedKeys((prev) => {
      if (keys.every((k) => prev.has(k))) return prev;
      const next = new Set(prev);
      for (const k of keys) next.add(k);
      return next;
    });
  }, []);
  const hiddenCountId = useId();
  // NEO-591: the number pickers the operator opened where the sources agree
  // ("38" and "38a"). An in-view disclosure, so state and not history.
  const [openNumberPickers, setOpenNumberPickers] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  /**
   * NEO-220 — is the "throw this session away?" confirm on screen?
   *
   * Distinct from `confirming`, which means "the commit is in flight". They are
   * mutually exclusive in practice (Cancel is not reachable mid-save) but they
   * are opposite questions, and one flag for both would make Escape during a
   * save open a discard dialog.
   */
  const [discardOpen, setDiscardOpen] = useState(false);

  // NEO-195: fold in candidates that became ready after the modal opened.
  // Append-only (see the ABSORB case), so nothing the operator has already
  // decided is disturbed.
  useEffect(() => {
    dispatch({
      type: "ABSORB",
      // Same normalisation as the seed — a conflict on a card that streamed in
      // late is no less a conflict (NEO-199).
      autoMatched: seedMatched(initialData.autoMatched),
      unmatchedBsc: initialData.unmatchedBsc,
      unmatchedSl: initialData.unmatchedSl,
      checklistOnly: initialData.checklistOnly ?? [],
      settled: streamSettled === true,
    });
  }, [initialData, streamSettled]);
  // NEO-496: the checklist column joins when the fetch says the checklist is
  // a source, which may be after the dialog opened (the caller learns it
  // from the fetch's own `sources`).
  const checklistIsSource = sources?.includes("checklist") === true;
  useEffect(() => {
    if (checklistIsSource) dispatch({ type: "CHECKLIST_SOURCE" });
  }, [checklistIsSource]);
  /**
   * NEO-195 / NEO-341 — Confirm is blocked while the fetch runs AND until the
   * reducer holds the end of its team lookups. Everything that used to read
   * `isStreaming` for the gate reads this.
   */
  const confirmBlocked =
    isStreaming === true ||
    (streamSettled !== undefined && !state.streamSettled);
  /**
   * NEO-490 a11y (S1) — say what happened to a checklist link, read off the
   * reducer's own answer rather than the click, so a refused drop says
   * nothing and a link taken away by something else is still heard:
   *
   *   added    — "Linked checklist row 17 to #SIG-ML Mike Lowell. 11 rows
   *              left to link."
   *   removed  — "Unlinked." for the row's own Unlink; "Checklist row 17
   *              unlinked too." when a marketplace Unlink or Remove took it
   */
  /**
   * NEO-779 — Set Up link mode: the third column holds the set's own cards.
   * Read off the cards themselves (a fetch is all of one kind), so a build's
   * dialog is exactly as it was.
   */
  const setCardsMode =
    state.checklistCards.some((c) => c.nbCardId !== undefined) ||
    state.matched.some((m) => m.card.nbCardId !== undefined);
  const prevLinksRef = useRef(state.checklistLinks);
  useEffect(() => {
    const prev = prevLinksRef.current;
    const next = state.checklistLinks;
    prevLinksRef.current = next;
    const rows = state.checklistRows;
    if (prev === next || !rows) return;
    const messages: string[] = [];
    const left = openChecklistRows(state).length;
    const cards = [
      ...state.matched.map((m) => m.card),
      ...state.keptBsc,
      ...state.keptSl,
      ...state.unmatchedBsc,
      ...state.unmatchedSl,
    ];
    /** Where a card sits now, in the words the section headings use. */
    const listOf = (key: string): string | undefined =>
      state.unmatchedBsc.some((c) => candidateKey(c) === key)
        ? "BSC only"
        : state.unmatchedSl.some((c) => candidateKey(c) === key)
          ? "SportLots only"
          : [...state.keptBsc, ...state.keptSl].some((c) => candidateKey(c) === key)
            ? "Keeping"
            : undefined;
    for (const [key, rowIndex] of next) {
      if (prev.get(key) === rowIndex) continue;
      const card = cards.find((c) => candidateKey(c) === key);
      const row = rows[rowIndex];
      if (!card || !row) continue;
      const moved = state.matched.some((m) => candidateKey(m.card) === key && m.linkedFrom);
      messages.push(checklistLinkedAnnouncement(row.number, label(card), left, moved, setCardsMode));
    }
    for (const [key, rowIndex] of prev) {
      if (next.has(key)) continue;
      if (explicitUnlinkRef.current === key) {
        explicitUnlinkRef.current = null;
        const card = cards.find((c) => candidateKey(c) === key);
        const list = listOf(key);
        messages.push(
          card && list
            ? checklistUnlinkedMovedAnnouncement(label(card), list, setCardsMode)
            : checklistUnlinkedAnnouncement(card ? label(card) : undefined, setCardsMode),
        );
        continue;
      }
      const row = rows[rowIndex];
      if (row) messages.push(checklistLinkDroppedAnnouncement(row.number, setCardsMode));
    }
    if (messages.length > 0) announceChecklist(messages.join(" "));
  }, [state, announceChecklist, setCardsMode]);
  // Everything paired and nothing set aside: the columns and keep shelf have
  // nothing to show and only add noise. Derived from CURRENT state, not the
  // initial snapshot, so unlinking a pair brings the columns straight back.
  // NEO-496: a checklist row, listed or kept, is something to look at too.
  const nothingToReconcile =
    state.unmatchedBsc.length === 0 &&
    state.unmatchedSl.length === 0 &&
    state.keptBsc.length === 0 &&
    state.keptSl.length === 0 &&
    state.checklistCards.length === 0;
  // NEO-189: how many merged rows the marketplaces disagree about the name on.
  // Surfaced on the section header too, because the Matched list is COLLAPSED
  // by default whenever there is unmatched work — which is exactly the state
  // manual pairing happens in — and a warning inside a closed section is not a
  // warning.
  // NEO-591: and wherever the name difference came from, a checklist's included.
  const nameConflictCount = state.matched.filter((m) => nameChoiceOf(state, m)).length;
  // NEO-251: counted SEPARATELY rather than folded into one "conflicts" total.
  // They are two different decisions on two different fields, and a single
  // number would tell the operator how much work there is without telling them
  // what kind — which is the half that decides whether to expand the section.
  const playersConflictCount = state.matched.filter(
    (m) => m.playersConflict,
  ).length;
  // NEO-717: the Matched rows that need nothing, by index in `state.matched`.
  // A row the operator changed this session counts as needing them
  // (`touchedKeys`), and so does the one under focus (`pinnedKey`, below).
  const matchedQuiet = state.matched.map(
    (m) => !matchedRowNeedsYou(state, m, sources ?? []) && !touchedKeys.has(candidateKey(m.card)),
  );
  const matchedClean = matchedQuiet.map((quiet, i) => quiet && pinnedKey !== domKey(state.matched[i].card));
  const hiddenCleanCount = onlyNeedsYou
    ? matchedClean.filter(Boolean).length
    : 0;
  /** What the checkbox says when the operator flips it (never on count drift). */
  const needsYouToggleAnnouncement = (on: boolean, streaming: boolean): string => {
    const total = state.matched.length;
    const clean = matchedQuiet.filter(Boolean).length;
    const needing = total - clean;
    if (!on) {
      return total === 1
        ? "Showing the 1 matched card."
        : `Showing all ${total.toLocaleString("en-US")} matched cards.`;
    }
    // While cards still stream in, "none" is only true so far.
    const lead =
      needing === 0
        ? streaming
          ? "None need you yet. More cards are still coming in."
          : "No cards need you."
        : needing === 1
          ? "Showing the 1 card that needs you."
          : `Showing the ${needing.toLocaleString("en-US")} cards that need you.`;
    if (clean === 0) return lead;
    return `${lead} ${clean.toLocaleString("en-US")} clean ${clean === 1 ? "match" : "matches"} tucked away.`;
  };
  const allMatchedHidden =
    hiddenCleanCount > 0 && hiddenCleanCount === state.matched.length;
  // NEO-201: how each conflict row is named to assistive tech. Derived from
  // the WHOLE matched list rather than per row, because whether a row needs a
  // disambiguator at all is a property of its number's group, not of the row.
  const conflictScopes = useMemo(
    () => conflictScopeLabels(state.matched, state.mintedNumbers, (m) => !!nameChoiceOf(state, m)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the name choice reads exactly these
    [state.matched, state.mintedNumbers, state.checklistLinks, state.checklistRows, state.namePicks],
  );
  const bscFieldClass = useFieldTestClass();
  const slFieldClass = useFieldTestClass();

  // A11y — the dialog asserts role="dialog" + aria-modal, so it has to behave
  // like one. Without this, Escape only worked once focus happened to be
  // inside, and a keyboard user had to Tab through the whole page behind the
  // dialog to reach it (WCAG 2.4.3 / 4.1.2).
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const bscFilterRef = useRef<HTMLInputElement | null>(null);
  const slFilterRef = useRef<HTMLInputElement | null>(null);
  const matchedToggleRef = useRef<HTMLButtonElement | null>(null);
  const keepingToggleRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    // Remember what opened us so focus can go back there on close, rather
    // than falling to <body>. Prefers the caller's durable trigger (see
    // restoreFocusRef's own doc comment) — falls back to the original
    // document.activeElement capture when the prop is absent.
    const restoreTarget = restoreFocusRef?.current;
    triggerRef.current = restoreTarget ?? (document.activeElement as HTMLElement | null);
    // The dialog itself, not Cancel (NEO-640). On a session with nothing
    // linked, kept or renamed, Cancel closes WITHOUT asking (`requestClose`),
    // and this dialog now opens mid-stream or on a "Back to Match Cards": a
    // moment the operator did not pick, possibly with an Enter still on its
    // way. Focus on the destructive button would turn that keystroke into a
    // discard. The container is named by the heading (aria-labelledby), so
    // opening announces "Match Cards — <set>, dialog"; one Tab reaches the
    // first control.
    const id = requestAnimationFrame(() => dialogRef.current?.focus());
    return () => {
      cancelAnimationFrame(id);
      triggerRef.current?.focus?.();
    };
  }, [isOpen, restoreFocusRef]);

  /**
   * Every action below removes the very <li> holding the button that was
   * clicked, so React unmounts it and focus silently falls to <body>. Move
   * focus to a stable neighbour instead — the column the item moved to or
   * from, which is where the operator's attention already is.
   */
  const refocus = useCallback((el: HTMLElement | null) => {
    requestAnimationFrame(() => el?.focus());
  }, []);

  /**
   * NEO-591 — an Unlink that leaves the checklist row to other cards has no
   * row to go to and has removed the chip that held focus. Focus the card:
   * its title (a Matched row), else its Remove on the Keeping shelf (a
   * one-marketplace card that just moved there), else the Matched toggle.
   * Looked up inside the frame, once the render has settled.
   */
  const focusUnlinkedCard = useCallback((key: string) => {
    requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      const target =
        dialog?.querySelector<HTMLElement>(`[data-card-title="${key}"]`) ??
        dialog?.querySelector<HTMLElement>(`[data-kept-card="${key}"]`) ??
        matchedToggleRef.current;
      target?.focus();
    });
  }, []);

  /**
   * NEO-189/a11y — focus the now-checked radio in a conflict radiogroup, by
   * `domKey` rather than by array index.
   *
   * NEO-251 generalised it over the row HANDLE (`data-name-conflict` /
   * `data-players-conflict`) rather than hard-coding the name one: a row can
   * now carry two conflict controls, and sending an arrow key in the roster
   * group to the title group's radio would move the operator's focus to a
   * different decision than the one they were making.
   *
   * Keyed by `domKey` rather than by array index because: the
   * radiogroup's own arrow-key handler dispatches CHOOSE_NAME first, and by
   * the time this runs the DOM has to be re-queried anyway (the CHOSEN radio
   * — the one that must end up focused — only exists post-render), and
   * `state.matched` is re-sorted by `ordered()` after every dispatch, so a
   * captured index or element ref from before the dispatch cannot be trusted
   * to still point at the same row afterward.
   */
  const refocusSelectedRadio = useCallback(
    (handleAttr: string, key: string) => {
      requestAnimationFrame(() => {
        dialogRef.current
          ?.querySelector<HTMLElement>(
            `[${handleAttr}="${key}"] [role="radio"][tabindex="0"]`,
          )
          ?.focus();
      });
    },
    [],
  );

  /**
   * NEO-189 follow-up — put focus back on the title button a rename just
   * closed.
   *
   * Same shape and same reasoning as `refocusSelectedRadio`: the button the
   * operator activated to open the editor does not exist while the editor is
   * open, so there is no element ref to keep — it has to be re-queried after
   * the render that swaps the input back out. Keyed by `domKey`, which a
   * rename cannot change (it is derived from the marketplace ref), so the
   * lookup still finds the row it was called for.
   *
   * Without it, committing or cancelling an edit drops focus to <body>, which
   * for a keyboard operator part-way down a 220-row list means losing their
   * place entirely.
   */
  const refocusCardTitle = useCallback((key: string) => {
    requestAnimationFrame(() => {
      dialogRef.current
        ?.querySelector<HTMLElement>(`[data-card-title="${key}"]`)
        ?.focus();
    });
  }, []);

  /**
   * Settle the open roster edit, if it belongs to this row.
   *
   * The reducer decides whether the typed list is actually a change (see
   * `EDIT_PLAYERS`): blank, over-length and unchanged all return the same state
   * object, so committing a field the operator only tabbed through is genuinely
   * nothing rather than a rewrite to the same value. That is what makes
   * commit-on-blur safe to wire up.
   */
  const commitPlayersDraft = (index: number, key: string) => {
    if (!playersDraft || playersDraft.key !== key) return;
    const { text } = playersDraft;
    const players = splitPlayers(text);
    // a11y (accessibility audit, NEO-251) — mirror `EDIT_PLAYERS`'s own two
    // bounds BEFORE dispatching. The reducer already refuses these silently
    // (by design — see its comment), but until now this caller cleared
    // `playersDraft` unconditionally right above, so a refusal erased the
    // operator's typed roster with no error shown, sighted or not (WCAG
    // 3.3.1). On a refusal here the draft is left in place — the field keeps
    // showing exactly what was typed — and a `role="alert"` message is
    // rendered next to it (see the field's `aria-describedby` below).
    if (players.length > 0) {
      if (players.length > MAX_CARD_PLAYERS) {
        setPlayersError({
          key,
          message: `A card can carry at most ${MAX_CARD_PLAYERS} players — remove some to save.`,
        });
        return;
      }
      const overLong = players.find(
        (name) => name.length > MAX_PLAYER_NAME_LENGTH,
      );
      if (overLong) {
        setPlayersError({
          key,
          message: `Player names are limited to ${MAX_PLAYER_NAME_LENGTH} characters — shorten it to save.`,
        });
        return;
      }
    }
    setPlayersError(null);
    setPlayersDraft(null);
    dispatch({ type: "EDIT_PLAYERS", index, players });
    const edited = state.matched[index];
    if (edited) touch(candidateKey(edited.card));
  };

  const visibleBsc = useMemo(
    () =>
      state.unmatchedBsc.filter((c) =>
        label(c).toLowerCase().includes(bscFilter.toLowerCase()),
      ),
    [state.unmatchedBsc, bscFilter],
  );
  const visibleSl = useMemo(
    () =>
      state.unmatchedSl.filter((c) =>
        label(c).toLowerCase().includes(slFilter.toLowerCase()),
      ),
    [state.unmatchedSl, slFilter],
  );

  /**
   * Link one BSC-only card to one SportLots-only card.
   *
   * Extracted so the two ways an operator can ask for a link — click-to-select
   * then click, and drag one row onto the other — are the SAME operation
   * rather than two implementations that can drift. The conflict handling in
   * particular is not incidental: NEO-189's rule is that a link whose two
   * sides name the card differently must be visible the moment it is made, and
   * manual pairing always happens with the Matched section collapsed, so the
   * auto-expand is what makes the warning a warning. A drag path that dropped
   * it would silently reintroduce the defect that feature exists to fix.
   *
   * `slSide` is looked up rather than passed because the drag path has only a
   * key; the click path's `c` is the same object out of the same array.
   */
  const performLink = useCallback(
    (bscKey: string, slKey: string) => {
      const bscSide = state.unmatchedBsc.find(
        (x) => candidateKey(x) === bscKey,
      );
      const slSide = state.unmatchedSl.find((x) => candidateKey(x) === slKey);
      const nameConflict = !!(
        bscSide &&
        slSide &&
        nameConflictOf(bscSide, slSide)
      );
      // NEO-251: a roster disagreement is as much a reason to open the section
      // as a title one. Manual pairing often happens with Matched collapsed,
      // so the auto-expand is what makes the warning a warning — a path that
      // raised only one of the two would silently reintroduce the defect for
      // the other.
      const playersConflict = !!(
        bscSide &&
        slSide &&
        playersConflictOf(bscSide, slSide)
      );
      const createsConflict = nameConflict || playersConflict;
      // Only ever opens — never closes a section the operator deliberately
      // expanded.
      if (createsConflict) {
        setMatchedCollapsed(false);
      }
      dispatch({ type: "LINK", bscKey, slKey });
      touch(bscKey, slKey);
      setSelectedBsc(null);
      // a11y (NEO-189 audit) — the <li> holding the control that was just
      // activated is about to unmount: it moved from a column into matched.
      // Left alone that drops focus to <body> at the exact moment a brand-new
      // decision (which name to keep) appears for the operator to make.
      if (createsConflict && bscSide) {
        // The TITLE group when there is one: it is the first control in the
        // row and the one whose value names the card. A roster-only conflict
        // sends focus to its own group instead.
        refocusSelectedRadio(
          nameConflict ? "data-name-conflict" : "data-players-conflict",
          domKey(bscSide),
        );
      } else if (bscSide && slSide) {
        // NEO-591 (a11y): a clean link moves the pair into a folded Matched, and
        // the toggle's name does not carry the count, so say where it went.
        // (Not by opening Matched: hand pairing is done with it folded so the
        // columns stay under the operator's hands.)
        announceChecklist(pairLinkedAnnouncement(label(bscSide), label(slSide)));
      }
    },
    [state.unmatchedBsc, state.unmatchedSl, refocusSelectedRadio, announceChecklist, touch],
  );

  /**
   * NEO-490 — link a checklist row to a card, by button or by drop.
   *
   * The row's own <li> stays (it swaps its select button for the linked line
   * and an Unlink), so focus goes to that Unlink: the operator's next move is
   * either the next row or undoing this one.
   */
  const focusChecklistRow = useCallback((rowIndex: number) => {
    requestAnimationFrame(() => {
      const target = dialogRef.current?.querySelector<HTMLElement>(
        `[data-checklist-row="${rowIndex}"] button`,
      );
      // N5: the row can be gone (the filter hides it now). Focus must land
      // somewhere in the column rather than fall to <body>.
      (target ?? checklistFilterRef.current)?.focus();
    });
  }, []);
  /**
   * A-N2 — an Unlink puts a row back on the list; a filter that would hide
   * it is cleared first, so focus (`focusChecklistRow`) lands on the row the
   * operator just freed rather than on the filter.
   */
  const revealChecklistRow = useCallback(
    (line: string) => {
      if (checklistFilter !== "" && !line.toLowerCase().includes(checklistFilter.toLowerCase())) {
        setChecklistFilter("");
      }
    },
    [checklistFilter],
  );
  /**
   * A-N3 — after a Keep takes a row out of its column, focus the next row's
   * primary control (its Select, or the first enabled control when that one
   * is disabled), else the previous row's, else the column's filter. `rowAttr`
   * is the row handle (`data-pair-row`, `data-checklist-row`) and `neighbour`
   * its value, re-queried after the render.
   */
  /** A-N4 — focus the radio `key` names inside its group, now. */
  const focusPickRadio = useCallback((group: HTMLElement, key: string) => {
    Array.from(group.querySelectorAll<HTMLElement>("[data-pick-radio]"))
      .find((el) => el.getAttribute("data-pick-radio") === key)
      ?.focus();
  }, []);
  const focusRowAfterRemoval = useCallback(
    (rowAttr: string, neighbour: string | null, fallback: HTMLElement | null) => {
      requestAnimationFrame(() => {
        const row =
          neighbour === null
            ? undefined
            : Array.from(
                dialogRef.current?.querySelectorAll<HTMLElement>(`[${rowAttr}]`) ?? [],
              ).find((el) => el.getAttribute(rowAttr) === neighbour);
        const target =
          row?.querySelector<HTMLElement>("[data-row-primary]:not(:disabled)") ??
          row?.querySelector<HTMLElement>("button:not(:disabled)");
        (target ?? fallback)?.focus();
      });
    },
    [],
  );
  const performChecklistLink = useCallback(
    (rowIndex: number, cardKey: string) => {
      // Read before the dispatch: the card and the row leave their lists, and
      // focus goes to the next card in the list the operator linked from (or
      // that list's filter when it was the last one).
      const made = linkChecklist(state, rowIndex, cardKey) !== state;
      const from = state.unmatchedBsc.find((c) => candidateKey(c) === cardKey);
      const fromSl = state.unmatchedSl.find((c) => candidateKey(c) === cardKey);
      const fromKept = [...state.keptBsc, ...state.keptSl].find(
        (c) => candidateKey(c) === cardKey,
      );
      const keptIds = [
        ...state.keptBsc.map((c) => `bsc:${candidateKey(c)}`),
        ...state.keptSl.map((c) => `sl:${candidateKey(c)}`),
        ...state.checklistKept.map((i) => `checklist:${i}`),
      ];
      dispatch({ type: "LINK_CHECKLIST", rowIndex, cardKey });
      // A hand link onto an already-Matched pair: keep the row visible so the
      // focus move below (`focusUnlinkedCard`) finds its title, not the toggle.
      touch(cardKey);
      setSelectedRow(null);
      setChecklistError(null);
      if (!made) {
        focusChecklistRow(rowIndex);
      } else if (from) {
        const next = neighbourOf(visibleBsc, from);
        focusRowAfterRemoval(
          "data-pair-row",
          next ? `bsc:${candidateKey(next)}` : null,
          bscFilterRef.current,
        );
      } else if (fromSl) {
        const next = neighbourOf(visibleSl, fromSl);
        focusRowAfterRemoval(
          "data-pair-row",
          next ? `sl:${candidateKey(next)}` : null,
          slFilterRef.current,
        );
      } else if (fromKept) {
        const id = `${state.keptBsc.includes(fromKept) ? "bsc" : "sl"}:${candidateKey(fromKept)}`;
        const at = keptIds.indexOf(id);
        focusRowAfterRemoval(
          "data-keeping-row",
          keptIds[at + 1] ?? keptIds[at - 1] ?? null,
          keepingToggleRef.current,
        );
      } else {
        // Already a Matched row: the chip it just gained is where to go on.
        focusUnlinkedCard(cardKey.replace(/[^A-Za-z0-9_-]+/g, "-"));
      }
    },
    [state, visibleBsc, visibleSl, focusChecklistRow, focusRowAfterRemoval, focusUnlinkedCard, touch],
  );

  // ── Drag-and-drop linking ────────────────────────────────────────────────
  // The activation constraints are load-bearing, not cosmetic: without them a
  // stationary press on a row's inner <button> starts a drag and the button's
  // onClick never fires, which would break the click-to-select path (and the
  // Maestro flow that drives it) the moment the listeners went on.
  // Mouse and touch, not PointerSensor: a touch drag starts on a 180ms hold,
  // so a swipe still scrolls the list and a tap still clicks. PointerSensor
  // lost every touch drag to the browser's own scroll (no `touch-action`).
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );
  const [activeDragId, setActiveDragId] = useState<string | null>(null);

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveDragId(String(event.active.id));
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setActiveDragId(null);
      const { active, over } = event;
      if (!over) return;
      // NEO-490: a checklist row dropped on a card links them. The reducer
      // refuses a card that is not a leftover.
      const rowIndex = parseChecklistDragId(String(active.id));
      if (rowIndex !== undefined) {
        const cardKey = checklistDropKey(String(over.id));
        if (cardKey !== undefined) performChecklistLink(rowIndex, cardKey);
        return;
      }
      const from = parseDragId(String(active.id));
      const to = parseDragId(String(over.id));
      if (!from || !to) return;
      // A row is its own drop target, and two rows in the same column are not
      // a pair — only a cross-column drop is a link.
      if (from.side === to.side) return;
      const bscKey = from.side === "bsc" ? from.key : to.key;
      const slKey = from.side === "sl" ? from.key : to.key;
      performLink(bscKey, slKey);
    },
    [performLink, performChecklistLink],
  );

  const handleDragCancel = useCallback(() => setActiveDragId(null), []);

  /** What the drag overlay shows: the dragged card's own row label. */
  const activeDragLabel = useMemo(() => {
    if (!activeDragId) return null;
    const rowIndex = parseChecklistDragId(activeDragId);
    if (rowIndex !== undefined) {
      const row = state.checklistRows?.[rowIndex];
      return row ? checklistRowLine(row) : null;
    }
    const parsed = parseDragId(activeDragId);
    if (!parsed) return null;
    const pool =
      parsed.side === "bsc" ? state.unmatchedBsc : state.unmatchedSl;
    const card = pool.find((c) => candidateKey(c) === parsed.key);
    return card ? label(card) : null;
  }, [activeDragId, state.unmatchedBsc, state.unmatchedSl, state.checklistRows]);

  const handleConfirm = useCallback(async () => {
    if (confirming) return;
    // NEO-195: never commit a partial checklist. The button is disabled while
    // streaming; this is the guard for a keyboard or programmatic path.
    // NEO-341: nor one whose last team lookups have not reached us yet.
    if (confirmBlocked) return;
    setConfirming(true);
    try {
      const outcome = await buildPairingResult(state, {
        resolveChecklistPairs:
          resolveChecklistPairs &&
          (async (pairs) => {
            // S4: Confirm stays focusable (aria-disabled) for this wait, so
            // focus is not dropped to <body> while the server answers.
            setResolvingChecklist(true);
            try {
              return await resolveChecklistPairs(pairs);
            } finally {
              setResolvingChecklist(false);
            }
          }),
      });
      if (!outcome.ok) {
        // S4: the operator lands back on Confirm, which the alert now
        // describes, wherever they pressed it from.
        setChecklistError(CHECKLIST_LINKS_FAILED);
        requestAnimationFrame(() => confirmBtnRef.current?.focus());
        return;
      }
      setChecklistError(null);
      await onConfirm(outcome.result);
    } finally {
      setConfirming(false);
    }
  }, [confirming, confirmBlocked, onConfirm, state, resolveChecklistPairs]);

  /**
   * NEO-220 — how much of this session a dismissal would throw away.
   *
   * Nothing on this screen is written until Confirm, so Escape and Cancel are
   * both silent discards of everything the operator has linked, kept and
   * renamed. `countPairingEdits` is pure and separately tested; see
   * `pairing-session-edits.ts` for what does and does not count.
   */
  const pendingEdits = useMemo(() => {
    // NEO-490 / NEO-496: the operator's checklist links and kept rows are
    // their work too.
    return countPairingEdits(state, candidateKey) + checklistEdits(state);
  }, [state]);

  /**
   * The single door out. Every dismissal path goes through here — root Escape
   * and the footer Cancel — so "was anything lost?" is asked in exactly one
   * place and cannot be forgotten on the next path someone adds.
   *
   * A clean session closes immediately: a confirm over nothing is a dialog that
   * teaches operators to dismiss confirms without reading them.
   */
  const requestClose = useCallback(() => {
    if (pendingEdits === 0) {
      onClose();
      return;
    }
    setDiscardOpen(true);
  }, [onClose, pendingEdits]);

  /**
   * NEO-330 a11y — the streaming announcements, written straight into an
   * always-mounted `role="status"` region (it renders no React children, so
   * nothing here fights reconciliation, and no announcement costs a render).
   *
   *   start     — the visible sentence, once, shortly after the stream is seen
   *   progress  — at each quarter (25/50/75%) of `ready / total`, never again
   *               for a quarter already said (a growing `total` can lower the
   *               fraction; it does not re-announce)
   *   done      — "Teams are in. Confirm is ready.", cleared after a few
   *               seconds so a later re-read of the region is not stale
   *
   * The visible "(X of Y done)" keeps ticking in the static sentence.
   */
  const liveRegionRef = useRef<HTMLDivElement | null>(null);
  const streamAnnounceRef = useRef<{ streaming: boolean; quarter: number }>({
    streaming: false,
    quarter: -1,
  });
  const liveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const streamReady = streamProgress?.ready ?? 0;
  const streamTotal = streamProgress?.total ?? 0;
  /**
   * The wait ended with teams still out — see `teamsLateNotice`. NEO-341:
   * "ended" is Confirm unblocking (`confirmBlocked`), which outlasts
   * `isStreaming` until this run's teams have landed or the owner gave up.
   */
  const teamsLate =
    !!teamsLateNotice && !confirmBlocked && streamTotal > 0 && streamReady < streamTotal;
  useEffect(() => {
    const say = (text: string, delay = 0) => {
      if (liveTimerRef.current !== null) clearTimeout(liveTimerRef.current);
      liveTimerRef.current = null;
      const write = () => {
        if (liveRegionRef.current) liveRegionRef.current.textContent = text;
      };
      if (delay > 0) liveTimerRef.current = setTimeout(write, delay);
      else write();
    };
    if (!isOpen) {
      // Closed: the region is gone. Start over on the next open.
      streamAnnounceRef.current = { streaming: false, quarter: -1 };
      return;
    }
    const seen = streamAnnounceRef.current;
    const quarter =
      streamTotal > 0 ? Math.min(3, Math.floor((streamReady / streamTotal) * 4)) : 0;
    // NEO-341 — the stream is "on" for as long as Confirm is blocked, so
    // "Confirm is ready" is said when it is, not when the fetch's promise
    // resolved with teams still on their way.
    if (confirmBlocked) {
      if (!seen.streaming) {
        streamAnnounceRef.current = { streaming: true, quarter };
        say(
          pairingStreamingSentence(
            streamTotal > 0 ? { ready: streamReady, total: streamTotal } : undefined,
          ),
          PAIRING_STREAM_START_DELAY_MS,
        );
      } else if (streamTotal > 0 && quarter > seen.quarter) {
        streamAnnounceRef.current = { streaming: true, quarter };
        say(pairingStreamProgressAnnouncement(streamReady, streamTotal));
      }
      return;
    }
    if (seen.streaming) {
      streamAnnounceRef.current = { streaming: false, quarter: -1 };
      // "Teams are in" would be false when some missed the wait: say what
      // happened instead, once, and leave the footer line to hold it.
      const done = teamsLate
        ? pairingStreamLateAnnouncement(teamsLateNotice ?? "")
        : PAIRING_STREAM_DONE_ANNOUNCEMENT;
      say(done);
      liveTimerRef.current = setTimeout(() => {
        liveTimerRef.current = null;
        if (liveRegionRef.current?.textContent === done) {
          liveRegionRef.current.textContent = "";
        }
      }, PAIRING_STREAM_DONE_CLEAR_MS);
    }
  }, [isOpen, confirmBlocked, streamReady, streamTotal, teamsLate, teamsLateNotice]);
  useEffect(
    () => () => {
      if (liveTimerRef.current !== null) clearTimeout(liveTimerRef.current);
    },
    [],
  );

  if (!isOpen) return null;

  const totalToSave =
    state.matched.length +
    state.keptBsc.length +
    state.keptSl.length +
    state.checklistKept.length;

  // ── NEO-490 / NEO-496: the publisher's checklist as a source ─────────────
  const checklistRows = state.checklistRows;
  const checklistActive = checklistRows !== null;
  /** Row index → the card it is linked to. */
  const rowToCard = new Map<number, string>();
  for (const [key, row] of state.checklistLinks) rowToCard.set(row, key);
  /** Every card on screen by key, for the Unlink control's name. */
  const cardLabels = new Map<string, string>();
  for (const c of [
    ...state.matched.map((m) => m.card),
    ...state.keptBsc,
    ...state.keptSl,
    ...state.unmatchedBsc,
    ...state.unmatchedSl,
  ]) {
    cardLabels.set(candidateKey(c), label(c));
  }
  /** NEO-496 — rows kept as cards of their own; not listed in the column. */
  const keptRowSet = new Set(state.checklistKept);
  /** Rows still waiting on a link or a Keep: the column heading's count. */
  const openRowCount = openChecklistRows(state).length;
  /** S3: how many listed rows read exactly alike, by their printed line. */
  const rowLineCounts = new Map<string, number>();
  if (checklistRows) {
    for (const i of state.checklistUnused) {
      const line = checklistRowLine(checklistRows[i]);
      rowLineCounts.set(line, (rowLineCounts.get(line) ?? 0) + 1);
    }
  }
  const checklistNeedle = checklistFilter.toLowerCase();
  const visibleRows = checklistRows
    ? state.checklistUnused.filter(
        (i) =>
          !keptRowSet.has(i) &&
          // A linked row sits with its card in Matched, not here.
          !rowToCard.has(i) &&
          checklistRowLine(checklistRows[i]).toLowerCase().includes(checklistNeedle),
      )
    : [];
  /** S3 for a row: its printed line, with its place when another reads alike. */
  const rowName = (rowIndex: number): string => {
    const line = checklistRows ? checklistRowLine(checklistRows[rowIndex]) : "";
    return (rowLineCounts.get(line) ?? 0) > 1
      ? `${line}, row ${rowIndex + 1} of ${checklistRows?.length ?? 0}`
      : line;
  };
  /** The picked row, while it is still a row that can be linked. */
  const activeRow =
    selectedRow !== null &&
    !rowToCard.has(selectedRow) &&
    !keptRowSet.has(selectedRow) &&
    state.checklistUnused.includes(selectedRow)
      ? selectedRow
      : null;
  /**
   * A-N4 — the roving radio groups' one Tab stop each: the picked card or
   * row while it is listed, else the first one listed.
   */
  const pickableRows = visibleRows;
  const checklistTabStop =
    activeRow !== null && pickableRows.includes(activeRow) ? activeRow : (pickableRows[0] ?? null);
  const bscTabStop =
    selectedBsc !== null && visibleBsc.some((c) => candidateKey(c) === selectedBsc)
      ? selectedBsc
      : visibleBsc[0]
        ? candidateKey(visibleBsc[0])
        : null;
  /**
   * "Checklist #1" on a linked card, with the card's own Unlink inside the
   * chip: the operator looking at the card can drop its row without hunting
   * for the row in the checklist column. Same move as the row's Unlink.
   *
   * Its name starts "Unlink card", so it never contains (or sits inside)
   * a marketplace "Unlink <card label>" or the row's "Unlink checklist row
   * … from <card label>"; specs match those by prefix and by substring.
   */
  /**
   * NEO-591: the same pick-one control the names use, for a number the sources
   * print differently. The rule's pick is preselected; the operator can take
   * any other. Like the name pills it names no source: the number is the
   * value, not who printed it. On a Matched row and on the Keeping shelf (a
   * minted single card has no pair to sit in).
   */
  const numberPicker = (card: PairingCard, scope: string) => {
    // NEO-779 (D8): an NB card keeps its own number; a picker would be a
    // control that does nothing. The "Numbers differ" note still says so.
    if (card.nbCardId) return null;
    const choice = numberChoiceOf(state, card);
    if (!choice) return null;
    const key = candidateKey(card);
    // Where the sources print the same number differently but agree on it
    // ("38" and "38a"), the choice is offered, not flagged: the chosen number
    // and a way to change it.
    const quiet = !choice.disagree;
    const open = !quiet || openNumberPickers.has(key);
    const group = (
      <ConflictRadioGroup
        handleAttr="data-number-conflict"
        handleKey={domKey(card)}
        groupLabel={quiet ? `Number choice on ${scope}` : `Number conflict on ${scope}`}
        warningId={`number-conflict-warning-${domKey(card)}`}
        warning={
          quiet
            ? undefined
            : "Sources disagree on the number. We picked one; check the card back."
        }
        radioGroupLabel={`Number for ${scope}`}
        chosen={choice.chosen}
        options={pickRadioOptions(choice.choices, "number", scope, numberChoiceLabel)}
        onChoose={(number, viaKeyboard) => {
          dispatch({ type: "CHOOSE_NUMBER", cardKey: key, number });
          touch(key);
          if (viaKeyboard) refocusSelectedRadio("data-number-conflict", domKey(card));
        }}
      />
    );
    if (!quiet) return group;
    return (
      <div className="flex flex-col items-start gap-1.5">
        <span className="flex flex-wrap items-baseline gap-2">
          {!open && (
            <span className="text-xs text-ink-2">
              Number {numberChoiceLabel(choice.chosen)}
            </span>
          )}
          <button
            type="button"
            aria-expanded={open}
            aria-label={`Change number for ${scope}`}
            onClick={() =>
              setOpenNumberPickers((prev) => {
                const next = new Set(prev);
                if (!next.delete(key)) next.add(key);
                return next;
              })
            }
            // A real 24px box, not py-2 -my-2: the negative margin pulled the
            // button's box up over the row's "Edit name for" button above it
            // and down over the pills below, and axe (SC 2.5.8 target-size)
            // counts an overlapped neighbour as under 24px.
            className="inline-flex min-h-6 items-center text-xs text-ink-2 underline decoration-dotted hover:text-neon-green-text focus-visible:text-neon-green-text focus-outline"
          >
            Change number
          </button>
        </span>
        {open && group}
      </div>
    );
  };

  /**
   * NEO-496 — the server's pairing as a chip. When the pair carries its row
   * and what the card was before it, the chip holds an Unlink named like a
   * hand link's ("Unlink card … from checklist row …"): the card gets its
   * own values back and the row is listed again, picked up by focus. A pair
   * stored before that data existed shows the chip alone.
   */
  const serverChip = (card: PairingCard, shownPercent?: string) => {
    const link = card.checklistLink;
    if (!link) return null;
    if (!unlinkableServerPair(card)) return serverChecklistChip(link, undefined, shownPercent);
    const cardKey = candidateKey(card);
    // The row joins the end of the list (see `unlinkServerChecklist`), unless
    // other cards still share it (NEO-591 variations).
    const rowIndex = state.checklistCards.length;
    const others = otherRowHolders(state, card);
    const shared = others.length > 0;
    // A one-marketplace card leaves Matched for Keeping when it is unlinked.
    const toKeeping =
      !isMarketplacePair(card) && state.matched.some((m) => candidateKey(m.card) === cardKey);
    const movedNote = toKeeping ? " Moved to Keeping." : "";
    return serverChecklistChip(
      link,
      <button
        type="button"
        className={CHIP_UNLINK}
        onClick={() => {
          dispatch({ type: "UNLINK_SERVER_CHECKLIST", cardKey });
          touch(cardKey);
          if (shared) {
            announceChecklist(
              checklistUnlinkedSharedAnnouncement(
                card.cardNumber,
                card.checklistLink.row.number,
                others.map((o) => o.cardNumber),
              ) + movedNote,
            );
            // The chip this button sat in is gone and there is no row to go
            // to: focus the card itself.
            focusUnlinkedCard(domKey(card));
            return;
          }
          announceChecklist(checklistUnlinkedAnnouncement(label(card), setCardsMode) + movedNote);
          revealChecklistRow(checklistRowLine(pairedRowOf(card.checklistLink.row)));
          focusChecklistRow(rowIndex);
        }}
        aria-label={`Unlink card ${label(card)} from ${setCardsMode ? "set card" : "checklist row"} ${checklistRowLine(
          pairedRowOf(card.checklistLink.row),
        )}`}
      >
        Unlink
      </button>,
      shownPercent,
    );
  };
  const checklistChip = (card: PairingCard, shownPercent?: string) => {
    // NEO-496: the server's own pairing reads the same way.
    if (card.checklistLink) return serverChip(card, shownPercent);
    const cardKey = candidateKey(card);
    const rowIndex = state.checklistLinks.get(cardKey);
    const row = rowIndex === undefined ? undefined : checklistRows?.[rowIndex];
    if (rowIndex === undefined || !row) return null;
    const cardLabel = cardLabels.get(cardKey) ?? "this card";
    return (
      <span className="inline-flex shrink-0 items-stretch rounded border border-pick-teal-rule bg-pick-teal text-xs text-pick-teal-ink">
        <span
          className="flex items-center px-1.5 py-0.5"
          title={
            row.noNumber
              ? "Your checklist prints this card with no number"
              : checklistNumberTitle(row.number)
          }
        >
          Checklist: {row.noNumber ? row.number : `#${row.number}`}
        </span>
        <button
          type="button"
          className={CHIP_UNLINK}
          onClick={() => {
            explicitUnlinkRef.current = cardKey;
            dispatch({ type: "UNLINK_CHECKLIST", cardKey });
            touch(cardKey);
            revealChecklistRow(checklistRowLine(row));
            const back = state.matched.find((m) => candidateKey(m.card) === cardKey)?.linkedFrom;
            if (!back) {
              focusChecklistRow(rowIndex);
              return;
            }
            // The card went back where it came from: focus it there, clearing
            // a filter that would hide it.
            const kind = card.platformData.bsc ? "bsc" : "sl";
            if (back === "column") {
              if (kind === "bsc" && bscFilter !== "" && !label(card).toLowerCase().includes(bscFilter.toLowerCase())) setBscFilter("");
              if (kind === "sl" && slFilter !== "" && !label(card).toLowerCase().includes(slFilter.toLowerCase())) setSlFilter("");
            }
            focusRowAfterRemoval(
              back === "kept" ? "data-keeping-row" : "data-pair-row",
              `${kind}:${cardKey}`,
              kind === "bsc" ? bscFilterRef.current : slFilterRef.current,
            );
          }}
          aria-label={`Unlink card ${cardLabel} from ${setCardsMode ? "set card" : "checklist row"} ${checklistRowLine(row)}`}
        >
          Unlink
        </button>
      </span>
    );
  };
  /** "Link" on a card a picked row may land on. */
  const checklistLinkButton = (c: PairingCard) => {
    const key = candidateKey(c);
    if (activeRow === null || state.checklistLinks.has(key)) return null;
    if (!isChecklistTarget(state, c)) return null;
    return (
      <NeonButton
        type="button"
        variant="secondary"
        outline
        size="1"
        className="shrink-0 min-h-8 min-w-11"
        onClick={() => performChecklistLink(activeRow, key)}
        aria-label={`Link selected ${setCardsMode ? "set card" : "checklist row"} to ${label(c)}`}
      >
        Link
      </NeonButton>
    );
  };
  // NEO-496: which columns show. A marketplace column shows when its side is
  // a source of this fetch, or when it holds a card anyway (never hide a
  // card the operator could lose); without `sources`, both show as before.
  const showAnyColumn = !nothingToReconcile;
  const showBscColumn =
    showAnyColumn &&
    (!sources ||
      sources.includes("bsc") ||
      state.unmatchedBsc.length > 0 ||
      state.keptBsc.length > 0);
  const showSlColumn =
    showAnyColumn &&
    (!sources ||
      sources.includes("sportlots") ||
      state.unmatchedSl.length > 0 ||
      state.keptSl.length > 0);
  const showChecklistColumn = showAnyColumn && checklistActive;
  // Up to three columns: BSC, SportLots, the checklist. Three stack to two at
  // tablet width and to one on a phone.
  const columnCount =
    (showBscColumn ? 1 : 0) + (showSlColumn ? 1 : 0) + (showChecklistColumn ? 1 : 0);
  const keptTotal =
    state.keptBsc.length + state.keptSl.length + state.checklistKept.length;

  /** The Keeping rows in the order they are listed, by `data-keeping-row`. */
  const keepingRowIds = [
    ...state.keptBsc.map((c) => `bsc:${candidateKey(c)}`),
    ...state.keptSl.map((c) => `sl:${candidateKey(c)}`),
    ...state.checklistKept.map((i) => `checklist:${i}`),
  ];
  /**
   * Remove on a Keeping row: the card goes back to its own list, and focus to
   * the next Keeping row (else the one before, else the Keeping heading).
   */
  const removeFromKeeping = (shelf: ShelfRow) => {
    const at = keepingRowIds.indexOf(`${shelf.kind}:${shelf.id}`);
    const neighbour = keepingRowIds[at + 1] ?? keepingRowIds[at - 1] ?? null;
    if (shelf.kind === "checklist") {
      dispatch({ type: "UNKEEP_CHECKLIST", rowIndex: Number(shelf.id) });
    } else {
      dispatch({ type: "UNKEEP", side: shelf.kind, key: shelf.id });
    }
    focusRowAfterRemoval("data-keeping-row", neighbour, keepingToggleRef.current);
  };

  /**
   * NEO-591 — one card row, drawn the same wherever it sits: a Matched pair,
   * or a card on the Keeping shelf (`shelf`). Same layout, title and edit,
   * chips and number picker; the shelf row's own action is Remove, which
   * sends the card back to its list, where a Matched pair offers Unlink.
   */
  const renderCardRow = (m: MatchedPair, i: number, shelf?: ShelfRow) => {
                    const rowKey = shelf ? shelf.key : candidateKey(m.card);
                    // NEO-201/NEO-251: what to call this row out loud. Derived
                    // once because BOTH conflict controls have to agree about
                    // it — two regions on one row naming that row differently
                    // is worse than the ambiguity the scope exists to remove.
                    // A Keeping row names its shelf so it cannot collide with a
                    // Matched row on the same number.
                    const scope = shelf
                      ? `#${stableNumberOf(m.card, state.mintedNumbers)} (Keeping, ${
                          shelf.kind === "checklist" ? "checklist" : shelf.kind === "bsc" ? "BSC" : "SL"
                        })`
                      : (conflictScopes.get(rowKey) ?? `#${m.card.cardNumber}`);
                    const numberChoice = numberChoiceOf(state, m.card);
                    // The % is shown once: here when the pair is scored below
                    // 100, else inside the checklist chip.
                    const shown = shownConfidence(m);
                    const amberShown = shown > 0 && !isFullConfidence(shown);
                    const chipSaysPercent =
                      !!m.card.checklistLink &&
                      serverChecklistChipText(m.card.checklistLink).percent !== null;
                    const editing = editingKey === rowKey;
                    /**
                     * Close the editor, optionally committing what was typed.
                     *
                     * `commit` is true for Enter and for blur, false for
                     * Escape. The reducer decides whether the typed name is
                     * actually a change (see RENAME): blank, whitespace-only
                     * and unchanged all return the same state object, so
                     * "commit" on a field the operator only tabbed through is
                     * genuinely a no-op rather than a rename to the same value.
                     *
                     * Focus goes back to the title button either way. It does
                     * not exist yet at this point — it is re-rendered by the
                     * state change on the next line — so the helper re-queries
                     * it by `domKey` after the paint.
                     */
                    const finishEdit = (commit: boolean) => {
                      // First call wins. See `editSessionDoneRef`: the browser
                      // fires a blur at the field this call is about to
                      // unmount, so without this an Escape would be followed
                      // by a commit of the very draft it cancelled.
                      if (editSessionDoneRef.current) return;
                      // a11y (NEO-251 audit) — mirror the reducer's own
                      // length bound BEFORE dispatching, so an over-length
                      // name can be reported instead of vanishing into
                      // `RENAME`'s silent no-op. Checked ahead of the
                      // `editSessionDoneRef` flip and the `setEditingKey`
                      // below: on a refusal neither runs, so the editor stays
                      // open, the typed text is untouched, and the field's own
                      // autofocus-on-render effect (below) pulls focus back in
                      // if a blur already carried it away.
                      if (commit && editDraft.trim().length > MAX_PLAYER_NAME_LENGTH) {
                        setNameError({
                          key: rowKey,
                          message: `Card names are limited to ${MAX_PLAYER_NAME_LENGTH} characters — shorten it to save.`,
                        });
                        return;
                      }
                      editSessionDoneRef.current = true;
                      setNameError(null);
                      if (commit) {
                        dispatch(
                          shelf
                            ? {
                                type: "RENAME_KEPT",
                                shelf: shelf.kind,
                                id: shelf.id,
                                cardName: editDraft,
                              }
                            : { type: "RENAME", index: i, cardName: editDraft },
                        );
                        if (!shelf) touch(candidateKey(m.card));
                      }
                      setEditingKey(null);
                      refocusCardTitle(domKey(m.card));
                    };
                    return (
                    <li
                      key={shelf ? shelf.key : candidateKey(m.card)}
                      data-keeping-row={shelf ? `${shelf.kind}:${shelf.id}` : undefined}
                      // A tile row, like the columns' rows. Not a control, so
                      // no hover fill. On a dark tile ink-3 and the error pink
                      // (neon-pink-text, which notice-danger-ink is) miss
                      // 4.5:1, so quiet text here is ink-2, an error message
                      // sits on its own `field` well, and Unlink fills pink
                      // under the pointer (DESIGN.md: Rows, chips and neutral
                      // buttons).
                      className="flex flex-col gap-1 text-sm text-ink-2 bg-row border border-row-rule rounded px-2 py-1"
                      // NEO-717: the Matched row under focus is held in view
                      // (`pinnedKey`) until focus leaves it.
                      onFocusCapture={shelf ? undefined : () => setPinnedKey(domKey(m.card))}
                      onBlurCapture={
                        shelf
                          ? undefined
                          : (e) => {
                              const next = e.relatedTarget as Node | null;
                              if (next ? e.currentTarget.contains(next) : e.currentTarget.contains(document.activeElement)) return;
                              const key = domKey(m.card);
                              setPinnedKey((prev) => (prev === key ? null : prev));
                            }
                      }
                    >
                      {/* NEO-490 (S5): both levels wrap, so at 320px the
                          checklist chip drops under the title and the row's
                          controls under that, instead of crushing the title. */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex min-w-0 flex-wrap items-center gap-2">
                          {editing ? (
                            <>
                              {/* The number is rendered STATICALLY beside the
                                  field rather than being part of it. It is the
                                  one thing on the row that says which card is
                                  being renamed — a card and its variation share
                                  a name far more often than they share nothing —
                                  and it is not the operator's to edit: it is
                                  BSC's number, and `candidateKey`, `domKey` and
                                  `compareCards` are all derived from it. */}
                              <span className="text-ink-2 shrink-0">
                                #{m.card.cardNumber}
                              </span>
                              <Input
                                bare
                                ref={(el) => {
                                  // Autofocus with the text selected: the
                                  // common edit is replacing a wrong name
                                  // outright, not amending it, so typing
                                  // should overwrite. Done on the ref rather
                                  // than with `autoFocus` because `autoFocus`
                                  // gives no selection.
                                  if (el && document.activeElement !== el) {
                                    el.focus();
                                    el.select();
                                  }
                                }}
                                className="min-w-0 flex-1 text-sm px-1.5 py-0.5"
                                type="text"
                                value={editDraft}
                                onChange={(e) => setEditDraft(e.target.value)}
                                // Named by the row's SCOPE, not by
                                // `label(m.card)`: the name is what this
                                // control changes, and a field that renames
                                // itself as you type is re-announced mid-edit.
                                // Same reasoning as `conflictScopeLabels`.
                                //
                                // NEO-272 — the scope, not the bare card
                                // NUMBER it used to be. Product invariant 7:
                                // a card number is never unique at any scope,
                                // and on THIS screen that is not an edge case
                                // but the premise — a card and its variations
                                // share one number, which is the whole reason
                                // the operator is here pairing them by hand.
                                // `conflictScopeLabels` already computes the
                                // stable disambiguator, and both of its forms
                                // (`· <variation>`, or an ordinal when no
                                // variation separates the group) sit beside
                                // THIS field on THIS row: the number is the
                                // static span to the left, the variation the
                                // static span to the right. So the field now
                                // names itself with what the operator can
                                // actually see, and nothing name-derived —
                                // which is what SC 2.5.3 asks for and what
                                // keeps the label still mid-edit.
                                //
                                // DEGRADATION: `scope` falls back to
                                // `#<number>` for a number carrying a single
                                // conflict and for every row carrying none at
                                // all, so the ordinary row's label is
                                // byte-identical to what it has always been —
                                // no trailing separator, nothing appended.
                                //
                                // "EDIT name for", not "Name for": the
                                // radiogroup below is already `Name for
                                // <scope>` — now the very same scope — so the
                                // obvious label would put two differently-roled
                                // controls with one accessible name on the
                                // same row, which is the ambiguity
                                // `conflictScopeLabels` exists to remove. It
                                // would also make the Maestro selector
                                // `id: "Name for #FS-1"` (already used
                                // against the radiogroup in
                                // checklist-pairing-dialog-cancel.yaml) match
                                // two elements.
                                aria-label={`Edit name for ${scope}`}
                                aria-invalid={
                                  nameError?.key === rowKey || undefined
                                }
                                aria-describedby={
                                  nameError?.key === rowKey
                                    ? `name-edit-error-${domKey(m.card)}`
                                    : undefined
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    finishEdit(true);
                                    return;
                                  }
                                  if (e.key === "Escape") {
                                    // MUST stop here. The dialog root's own
                                    // onKeyDown closes the whole modal on
                                    // Escape, so without this, abandoning a
                                    // rename would throw away every pairing
                                    // decision on the screen.
                                    e.stopPropagation();
                                    finishEdit(false);
                                  }
                                  // Everything else — arrows included — is
                                  // left alone. The radiogroup's arrow handler
                                  // is on a sibling subtree, not an ancestor
                                  // of this field, so it never sees these
                                  // keys; the dialog's Tab trap is the only
                                  // other handler above us and Tab out of a
                                  // field is exactly what it should do.
                                }}
                                onBlur={() => finishEdit(true)}
                              />
                              {m.card.cardVariation && (
                                <span className="text-ink-2 shrink-0">
                                  · {m.card.cardVariation}
                                </span>
                              )}
                              {nameError?.key === rowKey && (
                                // role="alert" — an assertive live region that
                                // announces itself the instant it mounts, which
                                // is when a refusal happens (see `finishEdit`).
                                // A `<p aria-describedby>` alone would only be
                                // heard if the field were re-focused, and the
                                // field never lost the DOM in this path.
                                <span
                                  id={`name-edit-error-${domKey(m.card)}`}
                                  role="alert"
                                  // The error pink (neon-pink-text) misses 4.5:1
                                  // on this row's dark tile, so the message
                                  // sits on its own `field` well, like the
                                  // input beside it.
                                  className="rounded bg-field px-1.5 py-0.5 text-xs text-notice-danger-ink"
                                >
                                  {nameError.message}
                                </span>
                              )}
                            </>
                          ) : (
                            <button
                              type="button"
                              // Re-queried by `refocusCardTitle` after the
                              // editor closes; keyed like `data-name-conflict`
                              // and for the same reason.
                              data-card-title={domKey(m.card)}
                              // inline-block + min-h-6: the text-sm line alone
                              // is a ~20px target; SC 2.5.8 needs 24px (axe
                              // target-size).
                              className="inline-block min-h-6 text-left border-b border-dotted border-control hover:border-neon-blue-text hover:text-ink"
                              onClick={() => {
                                // Prefilled with `cardName` ALONE — not
                                // `label()`. The number and the variation
                                // description are separate fields on the card;
                                // a field prefilled with "#461 Noah Cameron"
                                // invites an operator to retype the number into
                                // the name, and the commit would take it.
                                setEditDraft(m.card.cardName);
                                setEditingKey(rowKey);
                                setNameError(null);
                                // A fresh session is unsettled, whatever the
                                // last one did.
                                editSessionDoneRef.current = false;
                              }}
                              aria-label={
                                shelf?.kind === "checklist"
                                  ? `Edit name for checklist row ${label(m.card)}`
                                  : `Edit name for ${label(m.card)}`
                              }
                            >
                              {label(m.card)}
                            </button>
                          )}
                          {amberShown && (
                            // The chip's own % reads out as "Name match NN%"
                            // when it is the one hidden here; this one then
                            // stays silent so it is heard once.
                            <span
                              className="text-xs text-notice-warn-ink shrink-0"
                              aria-hidden={chipSaysPercent ? true : undefined}
                            >
                              {Math.round(shown * 100)}%
                            </span>
                          )}
                          {numberChoice?.disagree && (
                            // NEO-591: names paired the card, numbers did not
                            // confirm it. State only: the number picker
                            // below carries each number.
                            <span className="text-xs text-ink-2 shrink-0">
                              Numbers differ
                            </span>
                          )}
                          {shelf && (
                            // Which list Remove sends it back to.
                            <span className="text-xs text-ink-2 shrink-0">
                              {shelf.kind === "bsc" ? "BSC" : shelf.kind === "sl" ? "SL" : setCardsMode ? "Set card" : "Checklist row"}
                            </span>
                          )}
                          {checklistChip(m.card, amberShown ? `${Math.round(shown * 100)}%` : undefined)}
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          {checklistLinkButton(m.card)}
                          {/* NEO-496: a card on one marketplace and the
                              checklist has no marketplace half to split off. */}
                          {!shelf && isMarketplacePair(m.card) && (
                          <button
                            type="button"
                            className="rounded text-xs text-ink-2 underline underline-offset-2 hover:bg-neon-pink hover:text-on-neon-pink hover:no-underline px-2 py-1.5 focus-outline"
                            onClick={() => {
                              dispatch({ type: "UNLINK", index: i });
                              touch(candidateKey(m.card));
                              refocus(matchedToggleRef.current);
                            }}
                            aria-label={`Unlink ${label(m.card)}`}
                          >
                            Unlink
                          </button>
                          )}
                          {shelf && (
                            // Remove sends the card back to its own list (a
                            // kept checklist row, back to Checklist only).
                            <button
                              type="button"
                              className="rounded text-xs text-ink-2 underline underline-offset-2 hover:bg-neon-pink hover:text-on-neon-pink hover:no-underline px-2 py-1.5 focus-outline"
                              onClick={() => removeFromKeeping(shelf)}
                              aria-label={
                                shelf.kind === "checklist"
                                  ? `Remove checklist row ${rowName(Number(shelf.id))} from save list`
                                  : `Remove ${label(m.card)} from save list`
                              }
                              data-kept-card={domKey(m.card)}
                            >
                              Remove
                            </button>
                          )}
                        </span>
                      </div>
                      {/* NEO-189: the marketplaces name this card differently.
                          Show BOTH, say which one is currently winning, and
                          let the operator switch — the ambiguity is reported,
                          never resolved by heuristic.

                          NEO-344 (Jason, 2026-10-13): the pills, their
                          accessible names and the warning say only WHAT each
                          value is, never which marketplace it came from. "The
                          name in NB should come from the user when there is a
                          conflict and I don't want the user swayed by what
                          marketplace the data comes from." The `side` keys,
                          the BSC default and the reducer are unchanged; this
                          is display only. Each option still has a distinct
                          name because the values differ as strings by construction:
                          `conflictingNames` only reports differing names, and
                          `custom` exists only when it matches neither. */}
                      {(() => {
                        // NEO-591: ONE name picker for every name difference,
                        // whoever the sources are: one pill per distinct name,
                        // the operator's checklist's marked as theirs.
                        const nameChoice = nameChoiceOf(state, m);
                        if (!nameChoice) return null;
                        return (
                          <ConflictRadioGroup
                            handleAttr="data-name-conflict"
                            handleKey={domKey(m.card)}
                            groupLabel={`Name conflict on ${scope}`}
                            warningId={`name-conflict-warning-${domKey(m.card)}`}
                            warning="Potential names for this card — pick the right one before it is listed."
                            radioGroupLabel={`Name for ${scope}`}
                            chosen={nameChoice.chosen}
                            // NEO-272 — each pill's "which card is this
                            // for" qualifier is the row's SCOPE, the same
                            // one naming the group and the radiogroup
                            // above it. A number carrying two conflicts is
                            // precisely the shape `conflictScopeLabels`
                            // exists for. The scope is also the only
                            // qualifier that can go here: everything
                            // name-derived is the value under dispute.
                            options={pickRadioOptions(nameChoice.choices, "name", scope)}
                            onChoose={(value, viaKeyboard) => {
                              dispatch({ type: "CHOOSE_NAME_VALUE", index: i, value });
                              touch(candidateKey(m.card));
                              if (viaKeyboard) {
                                refocusSelectedRadio("data-name-conflict", domKey(m.card));
                              }
                            }}
                          />
                        );
                      })()}
                      {/* NEO-251: and the same for WHO IS ON the card. A
                          separate control because it is a separate decision —
                          the two marketplaces can agree about the title and
                          disagree about the roster, and the roster is what
                          becomes `playerIds` and therefore what a buyer is
                          shown. */}
                      {m.playersConflict && (
                        <ConflictRadioGroup
                          handleAttr="data-players-conflict"
                          handleKey={domKey(m.card)}
                          groupLabel={`Players conflict on ${scope}`}
                          warningId={`players-conflict-warning-${domKey(m.card)}`}
                          warning="Potential players for this card — pick the right ones before it is listed."
                          radioGroupLabel={`Players for ${scope}`}
                          chosen={m.playersConflict.chosen}
                          // Scoped exactly like the name pills above,
                          // and for the same NEO-272 reason — the two
                          // controls on one row have to agree about what
                          // that row is called, or the agreement
                          // `conflictScopeLabels` bought is spent again
                          // one level down.
                          options={[
                            {
                              side: "bsc",
                              label: joinPlayers(m.playersConflict.bsc),
                              ariaLabel: `${joinPlayers(m.playersConflict.bsc)} — use these players for ${scope}`,
                            },
                            {
                              side: "sportlots",
                              label: joinPlayers(m.playersConflict.sportlots),
                              ariaLabel: `${joinPlayers(m.playersConflict.sportlots)} — use these players for ${scope}`,
                            },
                            ...(m.playersConflict.custom !== undefined
                              ? [
                                  {
                                    side: "custom" as const,
                                    label: joinPlayers(m.playersConflict.custom),
                                    ariaLabel: `${joinPlayers(m.playersConflict.custom)} — use these players for ${scope}`,
                                  },
                                ]
                              : []),
                          ]}
                          onChoose={(side, viaKeyboard) => {
                            dispatch({ type: "CHOOSE_PLAYERS", index: i, side });
                            touch(candidateKey(m.card));
                            if (viaKeyboard) {
                              refocusSelectedRadio(
                                "data-players-conflict",
                                domKey(m.card),
                              );
                            }
                          }}
                        >
                          {/* NEO-251 — what NeonBinder ALREADY stores for this
                              card, when that is one of the two answers on
                              offer.

                              It is evidence, not a decision: the operator
                              settled this same disagreement on an earlier sync
                              and the NB row still carries their answer. Shown
                              rather than applied, and in gray rather than pink,
                              because pre-checking a radio from it would make an
                              untouched row read as reviewed — and because NB
                              owning the answer is exactly what stops a
                              marketplace becoming the source of truth. */}
                          {m.playersConflict.preferred && (
                            <span className="text-xs text-ink-2">
                              NeonBinder currently stores:{" "}
                              {joinPlayers(
                                m.playersConflict.preferred === "sportlots"
                                  ? m.playersConflict.sportlots
                                  : m.playersConflict.bsc,
                              )}
                            </span>
                          )}
                          {/* The operator's own roster. Rendered inline rather
                              than behind a click-to-edit affordance like the
                              title's: the card's players are not otherwise on
                              this row, so there is nothing to click, and a
                              roster the operator can see is half of what makes
                              the choice above answerable. */}
                          <Input
                            bare
                            // a11y/correctness (audit, NEO-251) — this field
                            // holds a `|`-joined LIST of names, and
                            // `MAX_PLAYER_NAME_LENGTH` bounds a single one. A
                            // native `maxLength` here capped the whole joined
                            // string at one name's limit, which silently
                            // truncated (no message, nothing announced) any
                            // roster of a few ordinarily-named players well
                            // before it hit the per-name or per-count bound
                            // the reducer actually enforces below — making
                            // `EDIT_PLAYERS`'s own over-length message
                            // unreachable by typing. The real bounds are
                            // reported, with a message, by `commitPlayersDraft`
                            // instead.
                            className="w-full min-w-0 text-xs px-1.5 py-0.5"
                            type="text"
                            // a11y (audit, NEO-251) — WCAG 3.3.2: the field
                            // carries no visible label at all, only the
                            // `aria-label` below, so a sighted operator who
                            // has not opened a screen reader has nothing
                            // telling them what to type or how to separate
                            // names. The placeholder repeats the
                            // `aria-label`'s own instruction rather than
                            // inventing new wording.
                            placeholder="Name | Name | Name"
                            ref={(el) => {
                              // Refocus after a refusal: `commitPlayersDraft`
                              // runs on blur too (tabbing away), by which
                              // point the browser has already moved focus
                              // elsewhere. Re-pulling it back — same trick the
                              // name editor's ref uses above — means the error
                              // message just rendered is announced from a
                              // field the operator can immediately correct,
                              // not one they have already left.
                              if (
                                el &&
                                playersError?.key === rowKey &&
                                document.activeElement !== el
                              ) {
                                el.focus();
                              }
                            }}
                            value={
                              playersDraft?.key === rowKey
                                ? playersDraft.text
                                : joinCustomPlayers(m.card.players ?? [])
                            }
                            onChange={(e) => {
                              setPlayersDraft({
                                key: rowKey,
                                text: e.target.value,
                              });
                              if (playersError?.key === rowKey) {
                                setPlayersError(null);
                              }
                            }}
                            // Named by the row's SCOPE and distinguished from
                            // the radiogroup above it, which is `Players for
                            // <scope>`: two differently-roled controls sharing
                            // one accessible name on one row is the ambiguity
                            // `conflictScopeLabels` exists to remove. The
                            // parenthetical is also where the separator is
                            // stated, since nothing else on screen says it.
                            aria-label={`Players for ${scope} (separate names with |)`}
                            aria-invalid={
                              playersError?.key === rowKey || undefined
                            }
                            aria-describedby={
                              playersError?.key === rowKey
                                ? `players-edit-error-${domKey(m.card)}`
                                : undefined
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                commitPlayersDraft(i, rowKey);
                                return;
                              }
                              if (e.key === "Escape") {
                                // MUST stop here — the dialog root's own
                                // Escape handler would otherwise throw away
                                // every pairing decision on the screen.
                                e.stopPropagation();
                                setPlayersDraft(null);
                                setPlayersError(null);
                              }
                            }}
                            onBlur={() => commitPlayersDraft(i, rowKey)}
                          />
                          {playersError?.key === rowKey && (
                            // role="alert" for the same reason as the name
                            // editor's: this mounts at the instant of refusal,
                            // so it needs to announce itself rather than wait
                            // to be discovered.
                            <span
                              id={`players-edit-error-${domKey(m.card)}`}
                              role="alert"
                              // Same as the name editor's: the error pink
                              // misses 4.5:1 on the row's dark tile, so it
                              // sits on a `field` well.
                              className="rounded bg-field px-1.5 py-0.5 text-xs text-notice-danger-ink"
                            >
                              {playersError.message}
                            </span>
                          )}
                        </ConflictRadioGroup>
                      )}
                      {numberPicker(m.card, scope)}
                    </li>
                    );
  };

  return (
    <DialogFrame
      labelledBy="card-pairing-heading"
      scrimClassName="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-focus"
      panelClassName="bg-raised-deep border border-rule-strong rounded-lg shadow-offset w-full max-w-5xl max-h-[92vh] flex flex-col"
      scrimRef={dialogRef}
      scrimProps={{
        // A programmatic focus target (the open effect above): out of the tab
        // order, with its own ring drawn inside the viewport edge, because the
        // box is the whole screen and a ring outside it would be off-screen
        // (WCAG 2.4.7).
        tabIndex: -1,
        onKeyDown: (e) => {
          if (e.key === "Escape") {
            // NEO-220: the discard confirm owns Escape while it is open. It is
            // a sibling in this portal, not a descendant, so a keypress inside
            // it never reaches here — this covers the case where focus is
            // somehow still behind it.
            if (discardOpen) return;
            // NEO-220 (D8): inside a text field Escape already means something
            // smaller — clear the filter, abandon the rename — and those
            // handlers stop propagation. Anything that reaches here from a
            // field is a field with no local meaning for the key, and closing
            // the whole dialog is not what the operator asked for.
            if (isEditableTarget(e.target)) return;
            // Escape during a drag CANCELS THE DRAG (dnd-kit's own document
            // listener), so it must not also close the modal — one keypress
            // that both aborts the gesture and throws away every unsaved
            // pairing is the worst possible reading of "cancel". `activeDragId`
            // is still set here whichever listener runs first: dnd-kit's cancel
            // only clears it via a React state update, which cannot land
            // mid-event.
            if (activeDragId) return;
            requestClose();
            return;
          }
          // Keep Tab inside the dialog — aria-modal="true" promises this.
          // Focus parked on the dialog itself (the open effect): Shift+Tab
          // from here would walk out to the page behind, so it wraps to the
          // last control; plain Tab already lands on the first.
          trapTab(e, dialogRef.current, {
            isParked: (active) => active === dialogRef.current,
          });
        },
      }}
      beside={
        /* NEO-220 — a SIBLING of the overlay, not a child of it.
           The overlay stack in this directory closes on backdrop click, and a
           confirm nested inside one would hand its own backdrop click straight
           to the thing it is protecting: click "no, keep working" on the
           backdrop and lose the session anyway. Rendered here it is also
           outside the modal root's `onKeyDown`, so ConfirmDialog's Escape is
           its own. */
        discardOpen && (
          <ConfirmDialog
            title={`Discard ${plural(pendingEdits, "pairing")}?`}
            description="Closing throws away every link, keep and name choice on this screen. No cards have been saved."
            confirmLabel={`Discard ${plural(pendingEdits, "pairing")}`}
            // Nothing is written on this path, so there is no in-flight window to
            // label — the same string keeps ConfirmDialog's contract honest.
            busyLabel={`Discard ${plural(pendingEdits, "pairing")}`}
            busy={false}
            onConfirm={() => {
              setDiscardOpen(false);
              onClose();
            }}
            onCancel={() => setDiscardOpen(false)}
          />
        )
      }
    >
          <header className="p-4 border-b border-rule-strong">
            <h2
              id="card-pairing-heading"
              className="text-lg font-semibold text-ink"
            >
              Match Cards{setLabel ? ` — ${setLabel}` : ""}
            </h2>
            <p className="text-xs text-ink-3 mt-1">
              {nothingToReconcile
                ? checklistActive
                  ? CHECKLIST_ALL_LINED_UP
                  : "Every card paired across both marketplaces. Review and confirm — no cards are saved until you do."
                : checklistActive
                  ? CHECKLIST_SOURCES_SUBTITLE
                  : "No cards are saved until you confirm. Anything left in a column below is discarded — keep a card to save it as single-marketplace."}
            </p>
            {checklistActive && !nothingToReconcile && (
              <p className="text-xs text-ink-3 mt-1">{CHECKLIST_COLUMN_SUBTITLE}</p>
            )}
            {/* NEO-195: cards arrive as they become reviewable, so say so.
                Without this the list silently grows under the operator and a
                disabled Confirm looks broken rather than deliberate.
                NEO-330 a11y: the sentence is static (Confirm's description
                points at it); the coarse announcements go through the
                always-mounted status region beside it. NEO-341: shown for as
                long as Confirm is blocked, which outlasts the fetch itself
                until this run's teams have landed (`confirmBlocked`). */}
            {confirmBlocked && (
              <p id="pairing-streaming-status" className="text-xs text-neon-blue-text mt-1">
                {pairingStreamingSentence(streamProgress)}
              </p>
            )}
            {waitingSlot}
            <div
              ref={liveRegionRef}
              id="pairing-streaming-announcer"
              role="status"
              className="sr-only"
            />
            {/* NEO-490 (S1): the checklist's own region — see
                `announceChecklist`. Always mounted, so the first message
                is heard. */}
            <div
              ref={checklistAnnouncerRef}
              role="status"
              className="sr-only"
            />
          </header>

          {/* NEO-189 operator feedback: the collapse control stays in reach
              however long the matched list is.

              Jason: "when I scroll the matched line should lock to the
              top... that will allow somebody to quickly collapse again."
              With 220 matched rows the toggle is the only way back to the
              columns.

              It is a sibling ABOVE the scroller, not a `position: sticky`
              bar inside it. It used to be sticky, and a sticky bar paints
              over whatever row happens to be under it: at most scroll
              positions a row's own button (Edit name, Unlink) sits half
              under the bar, so the operator sees a sliver of a control they
              cannot hit until they scroll again. axe-core's target-size rule
              measures exactly that (the row's button partly covered by the
              toggle, leaving a 5px strip; NEO-343, PR #335 CI) and, worse,
              whether it fires depends on the exact scrollTop. Outside the
              scroller nothing overlaps: rows are clipped by the scroller's
              edge and never covered by a control. It also removes the two
              workarounds the sticky bar needed (the scroller's top padding
              moved into the bar, and `scroll-pt-12` so a focus-driven scroll
              did not park the linked row under the bar): the browser scrolls
              within the scroller, which now begins below the bar.

              Opaque and flush with the dialog body (`bg-gray-900`), so at
              rest it reads as the section heading it always was. */}
          <div className="flex flex-none flex-wrap items-start justify-between gap-x-4 px-4 pt-4 bg-raised-deep border-b border-rule-strong/60">
            <button
              type="button"
              ref={matchedToggleRef}
              className="text-sm font-semibold text-ink-2 px-2 py-1.5"
              onClick={() => setMatchedCollapsed((v) => !v)}
              // The count is appended ONLY when there is a conflict: an
              // aria-label overrides the button's own text for assistive
              // tech, so a silent label would hide the very thing the
              // visible badge exists to announce.
              // NEO-251 adds a SECOND clause rather than replacing the
              // first, and puts it BEFORE the name-conflict clause: the
              // Maestro flow addresses this label with the full-match regex
              // `Collapse matched cards, .* with a name conflict`, so the
              // name-conflict wording must stay the LAST thing in the
              // string (PR #236 run 1 failed on exactly that). A row with no
              // roster conflict still produces the string it always did.
              aria-label={
                `${matchedCollapsed ? "Expand" : "Collapse"} matched cards` +
                (playersConflictCount > 0
                  ? `, ${playersConflictCount} with a player conflict`
                  : "") +
                (nameConflictCount > 0
                  ? `, ${nameConflictCount} with a name conflict`
                  : "")
              }
            >
              {matchedCollapsed ? "▶" : "▼"} Matched ({state.matched.length})
              {nameConflictCount > 0 && (
                <span className="text-neon-pink-text ml-2">
                  {/* The glyph is decorative — "name conflict(s)" already
                      carries the meaning in words, so AT shouldn't also be
                      made to announce "warning sign" on top of that. */}
                  <span aria-hidden="true">⚠</span> {nameConflictCount} name
                  conflict
                  {nameConflictCount === 1 ? "" : "s"}
                </span>
              )}
              {/* NEO-251: its OWN line, not a second clause on the name
                  badge. The two counts are two different kinds of work, and
                  "⚠ 3 name conflicts ⚠ 2 player conflicts" run together on
                  one line reads as one number the eye has to parse apart. */}
              {playersConflictCount > 0 && (
                <span className="block text-neon-pink-text">
                  <span aria-hidden="true">⚠</span> {playersConflictCount}{" "}
                  player conflict
                  {playersConflictCount === 1 ? "" : "s"}
                </span>
              )}
            </button>
            {/* NEO-717 — beside the Matched toggle, in the same bar above the
                scroller (never sticky inside it, NEO-343). A checkbox, the
                design system's one on/off control: its name is its label and
                its state is `checked`; the hidden count is a sibling the
                checkbox is described by, not part of its name. */}
            {state.matched.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-2 py-0.5">
                <Checkbox
                  label="Only cards that need you"
                  checked={onlyNeedsYou}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setOnlyNeedsYou(on);
                    setPinnedKey(null);
                    // NEO-717: the box filters the Matched list, so a folded
                    // list would show nothing happening. Open it; the
                    // Collapse button still folds it afterwards.
                    setMatchedCollapsed(false);
                    // Said on the operator's own toggle only, never on a
                    // count that drifted as cards streamed in.
                    announceChecklist(needsYouToggleAnnouncement(on, confirmBlocked));
                  }}
                  aria-describedby={
                    hiddenCleanCount > 0 && !allMatchedHidden ? hiddenCountId : undefined
                  }
                />
                {hiddenCleanCount > 0 && !allMatchedHidden && (
                  <span id={hiddenCountId} className="text-xs text-ink-2">
                    {hiddenCleanCount.toLocaleString("en-US")} clean {hiddenCleanCount === 1 ? "match" : "matches"} tucked away
                  </span>
                )}
              </div>
            )}
          </div>
          {/* NEO-490 (S2) — the row in hand. The checklist column comes
              last in the DOM (and, on a phone, below every card), while the
              Link buttons sit on the cards above it; without this the
              operator scrolls away from the row they picked and loses it.

              Pinned the way the Matched toggle is — a sibling ABOVE the
              scroller, not `position: sticky` inside it — so it never paints
              over a row's controls (NEO-343: a sticky bar half-covering a
              button fails axe target-size at some scroll positions). Clear
              is in the tab order and, like the row's own button, puts the
              row back down. */}
          {activeRow !== null && checklistRows?.[activeRow] && (
            <div className="flex-none flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-pick-teal-rule bg-pick-teal px-4 py-1.5 text-sm text-pick-teal-ink">
              <p className="min-w-0 flex-1">
                <span className="text-ink-2">Selected:</span>{" "}
                <span className="font-semibold">
                  {checklistRowLine(checklistRows[activeRow])}
                </span>
              </p>
              <button
                type="button"
                className="min-h-8 shrink-0 rounded px-2 py-0.5 text-xs font-semibold underline underline-offset-2 hover:text-ink focus-outline"
                onClick={() => {
                  const rowIndex = activeRow;
                  setSelectedRow(null);
                  announceChecklist(CHECKLIST_SELECTION_CLEARED);
                  focusChecklistRow(rowIndex);
                }}
                aria-label={setCardsMode ? "Clear selected set card" : "Clear selected checklist row"}
              >
                Clear
              </button>
            </div>
          )}
          <div className="flex-1 overflow-y-auto px-4 pt-2 pb-4 flex flex-col gap-4">
            {/* Matched */}
            <section>
              {!matchedCollapsed && allMatchedHidden && !confirmBlocked && (
                // NEO-717: every row is clean and tucked away. Say so rather
                // than leave an empty section that reads as broken, and only
                // once the stream is done: while cards still arrive, "all
                // matched cleanly" would be a claim about a list that grows.
                <p className="px-2 py-1 text-sm text-ink-2">
                  All {state.matched.length.toLocaleString("en-US")} matched cleanly. Nothing in Matched needs you.
                </p>
              )}
              {!matchedCollapsed && allMatchedHidden && confirmBlocked && (
                // Still streaming: say nothing about the list as a whole, but
                // don't leave an empty section. Static text, no live region.
                <p className="px-2 py-1 text-sm text-ink-2">
                  Matches are still coming in.
                </p>
              )}
              {!matchedCollapsed && !allMatchedHidden && (
                <ul className="flex flex-col gap-1">
                  {state.matched.map((m, i) =>
                    onlyNeedsYou && matchedClean[i] ? null : renderCardRow(m, i),
                  )}
                </ul>
              )}
            </section>

            {/* Keeping — directly under Matched, drawn with the same row.
                Hidden alongside the columns: with nothing unmatched there is
                nothing that could be kept, so "Nothing kept" describes cards
                that do not exist. Only cards the operator kept (or NB
                created) sit here; a card linked across is in Matched. */}
            {showAnyColumn && (
            <section>
              <h3 className="text-sm font-semibold text-ink-2">
                <button
                  type="button"
                  ref={keepingToggleRef}
                  aria-expanded={!keepingCollapsed}
                  className="text-sm font-semibold text-ink-2 px-2 py-1.5 focus-outline"
                  onClick={() => setKeepingCollapsed((v) => !v)}
                >
                  {/* The glyph is the fold state's picture; aria-expanded says it. */}
                  <span aria-hidden="true">{keepingCollapsed ? "▶" : "▼"}</span> Keeping (
                  {keptTotal})
                </button>
              </h3>
              {!keepingCollapsed &&
                (keptTotal === 0 ? (
                  <p className="text-xs text-ink-3 italic px-2">
                    Nothing kept — every unmatched card below will be discarded.
                  </p>
                ) : (
                  <ul className="flex flex-col gap-1">
                    {state.keptBsc.map((c) =>
                      renderCardRow({ card: c, confidence: 0 }, -1, {
                        kind: "bsc",
                        id: candidateKey(c),
                        key: `kb-${candidateKey(c)}`,
                      }),
                    )}
                    {state.keptSl.map((c) =>
                      renderCardRow({ card: c, confidence: 0 }, -1, {
                        kind: "sl",
                        id: candidateKey(c),
                        key: `ks-${candidateKey(c)}`,
                      }),
                    )}
                    {/* NEO-496 — checklist rows kept as cards of their own. */}
                    {checklistRows &&
                      state.checklistKept.map((rowIndex) => {
                        const card = state.checklistCards[rowIndex];
                        return card
                          ? renderCardRow({ card, confidence: 0 }, -1, {
                              kind: "checklist",
                              id: String(rowIndex),
                              key: `kc-${rowIndex}`,
                            })
                          : null;
                      })}
                  </ul>
                ))}
            </section>
            )}

            {/* Unmatched columns — omitted entirely when both are empty.
                Two headers reading "(0)" over two dead filter inputs is not
                information; it just buries the matched list the operator
                actually came to review. */}
            {showAnyColumn && (
            <DndContext
              sensors={sensors}
              // NEO-300 — not bare `pointerWithin`, which finds nothing for a
              // drag with no pointer; shared with the set builder's other
              // drag-and-drop dialogs.
              collisionDetection={keyboardAwareCollision}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
              onDragCancel={handleDragCancel}
            >
              {/* The affordance has to be SAID. Operator feedback on NEO-189:
                  a row that highlights on click, with nothing on screen naming
                  the gesture, is not discoverable — and the app's other
                  two-column pairing screens are drag-and-drop, so the missing
                  instruction was also the surprising one. Placed ABOVE the
                  columns rather than under them: below the lists it is past
                  the fold on any set with real unmatched counts, which is
                  every set where it matters.

                  Shown whenever either column has a card, not only when both
                  do. One lonely unmatched card is exactly when an operator is
                  most likely to be stuck, and the sentence still describes the
                  screen — the columns are what "the other column" means. */}
              {showBscColumn && showSlColumn &&
                (state.unmatchedBsc.length > 0 ||
                state.unmatchedSl.length > 0) && (
                <p className="text-xs text-ink-3 mb-2">
                  Drag a card onto its match in the other column to link them
                  (or click one, then click its match).
                </p>
              )}
              {/* NEO-490: the checklist's own gesture, said on screen like
                  the card one above it. The button path is the keyboard
                  path; drops land on a card in a column (the Matched list
                  and the keep shelf take the Link button). */}
              {showChecklistColumn && openRowCount > 0 && (
                <p className="text-xs text-ink-3 mb-2">
                  {setCardsMode ? SET_CARDS_LINK_HINT : CHECKLIST_LINK_HINT}
                </p>
              )}
              <div
                className={
                  columnCount >= 3
                    ? "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
                    : columnCount === 2
                      ? "grid grid-cols-1 md:grid-cols-2 gap-4"
                      : "grid grid-cols-1 gap-4"
                }
              >
              {showBscColumn && (
              <section>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-semibold text-ink-2">
                    BSC only ({state.unmatchedBsc.length})
                  </h3>
                  <NeonButton
                    type="button"
                    variant="primary"
                    outline
                    size="1"
                    className={KEEP_BUTTON}
                    disabled={state.unmatchedBsc.length === 0}
                    onClick={() => {
                      dispatch({ type: "KEEP_ALL", side: "bsc" });
                      refocus(bscFilterRef.current);
                    }}
                    aria-label="Keep all BSC-only cards"
                  >
                    Keep all
                  </NeonButton>
                </div>
                <Input
                  bare
                  ref={bscFilterRef}
                  className={`${bscFieldClass()} w-full px-3 py-1.5 text-base sm:text-sm`}
                  type="text"
                  value={bscFilter}
                  onChange={(e) => setBscFilter(e.target.value)}
                  // NEO-220 (D8): Escape in a filter clears the filter. It is
                  // the reflex every other search box on the web has trained,
                  // and letting it reach the dialog root instead means the
                  // operator loses the session to a keystroke they meant as
                  // "undo my typing".
                  onKeyDown={(e) => {
                    if (e.key !== "Escape") return;
                    e.preventDefault();
                    e.stopPropagation();
                    setBscFilter("");
                  }}
                  placeholder="Filter BSC cards"
                  aria-label="Filter BSC cards"
                />
                {/* A-N4: picking a BSC card is one-of-N, so the picks are
                    a roving radio group (one Tab stop; arrows, Home and End
                    move the pick), like the Matched rows' name choice. A
                    click on the picked card still drops the pick. */}
                <div
                  role="radiogroup"
                  aria-label="Pick a BSC card to link"
                  onKeyDown={(e) => {
                    const target = e.target as HTMLElement;
                    if (target.getAttribute("role") !== "radio") return;
                    const keys = visibleBsc.map(candidateKey);
                    const next = radioStep(
                      e.key,
                      keys.indexOf(target.getAttribute("data-pick-radio") ?? ""),
                      keys.length,
                    );
                    if (next === null) return;
                    e.preventDefault();
                    setSelectedBsc(keys[next]);
                    focusPickRadio(e.currentTarget, keys[next]);
                  }}
                >
                <ul className="flex flex-col gap-1 mt-2">
                  {visibleBsc.map((c) => (
                    <PairableRow
                      key={candidateKey(c)}
                      side="bsc"
                      cardKey={candidateKey(c)}
                      acceptsChecklist={isChecklistTarget(state, c)}
                    >
                      <button
                        type="button"
                        role="radio"
                        data-pick-radio={candidateKey(c)}
                        data-row-primary=""
                        tabIndex={bscTabStop === candidateKey(c) ? 0 : -1}
                        className={`flex-1 text-left text-sm rounded border px-2 py-1 focus-outline ${
                          selectedBsc === candidateKey(c)
                            ? "bg-pick-blue border-pick-blue-rule text-pick-blue-ink selection-edge"
                            : "bg-row border-row-rule text-ink-2 hover:bg-row-hover"
                        }`}
                        onClick={() =>
                          setSelectedBsc(
                            selectedBsc === candidateKey(c) ? null : candidateKey(c),
                          )
                        }
                        // Selection was conveyed by background colour alone.
                        aria-checked={selectedBsc === candidateKey(c)}
                        aria-label={
                          selectedBsc === candidateKey(c)
                            ? `${label(c)}, selected. Press to deselect.`
                            : `Select BSC card ${label(c)}`
                        }
                      >
                        <RadioMark checked={selectedBsc === candidateKey(c)} />
                        {label(c)}
                      </button>
                      {serverChip(c)}
                      {checklistLinkButton(c)}
                      <NeonButton
                        type="button"
                        variant="primary"
                        outline
                        size="1"
                        className={KEEP_BUTTON}
                        onClick={() => {
                          const neighbour = neighbourOf(visibleBsc, c);
                          dispatch({
                            type: "KEEP",
                            side: "bsc",
                            key: candidateKey(c),
                          });
                          // A-N3: on to the next card, not back to the top.
                          focusRowAfterRemoval(
                            "data-pair-row",
                            neighbour ? `bsc:${candidateKey(neighbour)}` : null,
                            bscFilterRef.current,
                          );
                        }}
                        aria-label={`Keep ${label(c)} as BSC-only`}
                      >
                        Keep
                      </NeonButton>
                    </PairableRow>
                  ))}
                </ul>
                </div>
              </section>
              )}

              {showSlColumn && (
              <section>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-semibold text-ink-2">
                    SportLots only ({state.unmatchedSl.length})
                  </h3>
                  <NeonButton
                    type="button"
                    variant="primary"
                    outline
                    size="1"
                    className={KEEP_BUTTON}
                    disabled={state.unmatchedSl.length === 0}
                    onClick={() => {
                      dispatch({ type: "KEEP_ALL", side: "sl" });
                      refocus(slFilterRef.current);
                    }}
                    aria-label="Keep all SportLots-only cards"
                  >
                    Keep all
                  </NeonButton>
                </div>
                <Input
                  bare
                  ref={slFilterRef}
                  className={`${slFieldClass()} w-full px-3 py-1.5 text-base sm:text-sm`}
                  type="text"
                  value={slFilter}
                  onChange={(e) => setSlFilter(e.target.value)}
                  // Same as the BSC filter above (NEO-220 D8).
                  onKeyDown={(e) => {
                    if (e.key !== "Escape") return;
                    e.preventDefault();
                    e.stopPropagation();
                    setSlFilter("");
                  }}
                  placeholder="Filter SportLots cards"
                  aria-label="Filter SportLots cards"
                />
                <ul className="flex flex-col gap-1 mt-2">
                  {visibleSl.map((c) => (
                    <PairableRow
                      key={candidateKey(c)}
                      side="sl"
                      cardKey={candidateKey(c)}
                      acceptsChecklist={isChecklistTarget(state, c)}
                    >
                      <button
                        type="button"
                        disabled={!selectedBsc}
                        data-row-primary=""
                        className="flex-1 text-left text-sm rounded border border-row-rule px-2 py-1 bg-row text-ink-2 enabled:hover:bg-row-hover disabled:opacity-60 focus-outline"
                        onClick={() => {
                          if (!selectedBsc) return;
                          // Same operation the drag path performs — including
                          // NEO-189's auto-expand of the Matched section when
                          // the link creates a name disagreement. See
                          // `performLink`.
                          performLink(selectedBsc, candidateKey(c));
                        }}
                        aria-label={`Link selected BSC card to ${label(c)}`}
                      >
                        {label(c)}
                      </button>
                      {serverChip(c)}
                      {checklistLinkButton(c)}
                      <NeonButton
                        type="button"
                        variant="primary"
                        outline
                        size="1"
                        className={KEEP_BUTTON}
                        onClick={() => {
                          const neighbour = neighbourOf(visibleSl, c);
                          dispatch({
                            type: "KEEP",
                            side: "sl",
                            key: candidateKey(c),
                          });
                          // A-N3: the next card's Link, or its Keep while no
                          // BSC card is picked (Link is disabled then).
                          focusRowAfterRemoval(
                            "data-pair-row",
                            neighbour ? `sl:${candidateKey(neighbour)}` : null,
                            slFilterRef.current,
                          );
                        }}
                        aria-label={`Keep ${label(c)} as SportLots-only`}
                      >
                        Keep
                      </NeonButton>
                    </PairableRow>
                  ))}
                </ul>
              </section>
              )}

              {/* NEO-490 / NEO-496 — the publisher's checklist: the rows no
                  marketplace card paired, a source like the two marketplace
                  columns. A row is linked to its card, or kept as a card of
                  its own (Keep / Keep all, onto the keep shelf). A linked row
                  leaves this list with its card and sits in Matched (NEO-591),
                  where the chip's Unlink undoes it. A row left here is dropped
                  at Confirm. */}
              {showChecklistColumn && checklistRows && (
                <section>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-sm font-semibold text-ink-2">
                      {checklistColumnHeading(openRowCount, setCardsMode)}
                    </h3>
                    {/* NEO-779 (D8): the set's own cards are never kept, so
                        there is nothing to keep all of. */}
                    {!setCardsMode && (
                    <NeonButton
                      type="button"
                      variant="primary"
                      outline
                      size="1"
                      className={KEEP_BUTTON}
                      disabled={openRowCount === 0}
                      onClick={() => {
                        dispatch({ type: "KEEP_ALL_CHECKLIST" });
                        setSelectedRow(null);
                        refocus(checklistFilterRef.current);
                      }}
                      aria-label="Keep all checklist-only cards"
                    >
                      Keep all
                    </NeonButton>
                    )}
                  </div>
                  {state.checklistCards.length === 0 && (
                    <p className="text-xs text-ink-3 mb-2">
                      {setCardsMode ? SET_CARDS_ALL_FOUND : CHECKLIST_ALL_FOUND}
                    </p>
                  )}
                  <Input
                    bare
                    ref={checklistFilterRef}
                    className="w-full px-3 py-1.5 text-base sm:text-sm"
                    type="text"
                    value={checklistFilter}
                    onChange={(e) => {
                      const value = e.target.value;
                      setChecklistFilter(value);
                      // N5: a picked row the filter now hides is no longer
                      // picked — a Link on a card must never land a row the
                      // operator cannot see.
                      if (selectedRow !== null) {
                        const row = checklistRows[selectedRow];
                        if (
                          !row ||
                          !checklistRowLine(row)
                            .toLowerCase()
                            .includes(value.toLowerCase())
                        ) {
                          setSelectedRow(null);
                          announceChecklist(CHECKLIST_SELECTION_CLEARED);
                        }
                      }
                    }}
                    onKeyDown={(e) => {
                      // N4: Escape clears a filter that has text. An empty
                      // one has nothing to clear, so the key goes on to the
                      // dialog like any other.
                      if (e.key !== "Escape" || checklistFilter === "") return;
                      e.preventDefault();
                      e.stopPropagation();
                      setChecklistFilter("");
                    }}
                    placeholder={setCardsMode ? "Filter set cards" : "Filter checklist rows"}
                    aria-label={setCardsMode ? "Filter set cards" : "Filter checklist rows"}
                  />
                  {/* N3: named apart from "Filter checklist rows" (a label
                      query for one would otherwise find both). "Leftover":
                      these are the rows the server could not pair, linked
                      or not — a linked row stays listed. */}
                  {/* A-N4: picking a row is one-of-N, a roving radio group
                      as in the BSC column. A linked row is not listed
                      (NEO-591), so every row here has its radio. */}
                  <div
                    role="radiogroup"
                    aria-label={setCardsMode ? "Pick a set card to link" : "Pick a checklist row to link"}
                    onKeyDown={(e) => {
                      const target = e.target as HTMLElement;
                      if (target.getAttribute("role") !== "radio") return;
                      const keys = pickableRows.map(String);
                      const next = radioStep(
                        e.key,
                        keys.indexOf(target.getAttribute("data-pick-radio") ?? ""),
                        keys.length,
                      );
                      if (next === null) return;
                      e.preventDefault();
                      const rowIndex = pickableRows[next];
                      setSelectedRow(rowIndex);
                      announceChecklist(
                        checklistSelectedAnnouncement(checklistRows[rowIndex].number, setCardsMode),
                      );
                      focusPickRadio(e.currentTarget, keys[next]);
                    }}
                  >
                  <ul
                    aria-label={setCardsMode ? "Leftover set cards" : "Leftover checklist rows"}
                    className="flex flex-col gap-1 mt-2"
                  >
                    {visibleRows.map((rowIndex) => {
                      const row = checklistRows[rowIndex];
                      const line = checklistRowLine(row);
                      // S3: two rows reading the same would give two
                      // controls one name; the file position tells them
                      // apart.
                      const named = rowName(rowIndex);
                      const picked = activeRow === rowIndex;
                      return (
                        <ChecklistRowItem key={rowIndex} rowIndex={rowIndex}>
                          <button
                            type="button"
                            role="radio"
                            data-pick-radio={String(rowIndex)}
                            data-row-primary=""
                            tabIndex={checklistTabStop === rowIndex ? 0 : -1}
                            className={`min-w-0 flex-1 text-left text-sm rounded border px-2 py-1 focus-outline ${
                              picked
                                ? "bg-pick-teal border-pick-teal-rule text-pick-teal-ink selection-edge"
                                : "bg-row border-row-rule text-ink-2 hover:bg-row-hover"
                            }`}
                            onClick={() => {
                              if (picked) {
                                setSelectedRow(null);
                                announceChecklist(CHECKLIST_SELECTION_CLEARED);
                                return;
                              }
                              setSelectedRow(rowIndex);
                              announceChecklist(checklistSelectedAnnouncement(row.number, setCardsMode));
                            }}
                            aria-checked={picked}
                            aria-label={`Select ${named}`}
                          >
                            <RadioMark checked={picked} />
                            {line}
                          </button>
                          {!state.checklistCards[rowIndex]?.nbCardId && (
                          <NeonButton
                            type="button"
                            variant="primary"
                            outline
                            size="1"
                            className={KEEP_BUTTON}
                            onClick={() => {
                              const at = visibleRows.indexOf(rowIndex);
                              const neighbour = visibleRows[at + 1] ?? visibleRows[at - 1];
                              if (picked) setSelectedRow(null);
                              dispatch({ type: "KEEP_CHECKLIST", rowIndex });
                              // A-N3: on to the next row, not back to the filter.
                              focusRowAfterRemoval(
                                "data-checklist-row",
                                neighbour === undefined ? null : String(neighbour),
                                checklistFilterRef.current,
                              );
                            }}
                            aria-label={`Keep ${named} as checklist-only`}
                          >
                            Keep
                          </NeonButton>
                          )}
                        </ChecklistRowItem>
                      );
                    })}
                  </ul>
                  </div>
                </section>
              )}
              </div>

              {/* Matches ReconciliationModal / ParallelGroupingModal exactly —
                  the same card, following the cursor. */}
              <DragOverlay>
                {activeDragLabel && (
                  <div className="px-3 py-2 rounded-lg border bg-raised border-selection ring-2 ring-selection shadow-lg text-sm font-medium">
                    <span className="text-ink-2">{activeDragLabel}</span>
                  </div>
                )}
              </DragOverlay>
            </DndContext>
            )}
          </div>

          <footer className="p-4 border-t border-rule-strong flex items-center justify-between gap-4">
            <div className="min-w-0 space-y-0.5">
              <span className="block text-xs text-ink-3">
                {totalToSave} card{totalToSave === 1 ? "" : "s"} will be saved
              </span>
              {/* NEO-330 — teams that missed the wait. The streaming line is
                  gone once Confirm unlocks, and the sync banner that says
                  this is behind the modal, so it is said here too, beside the
                  button it is about. Quiet and static (the status region
                  announced it once); Confirm's description points at it. */}
              {teamsLate && (
                <p id="pairing-teams-late" className="text-xs text-ink-2">
                  {teamsLateNotice}
                </p>
              )}
              {checklistError && (
                <p
                  id={CHECKLIST_ERROR_ID}
                  role="alert"
                  className="text-xs text-neon-pink-text"
                >
                  {checklistError}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              <NeonButton
                variant="negative"
                size="2"
                onClick={requestClose}
                // Specific, matching every other dialog in this directory —
                // CardChecklist renders a "Cancel new card" button on the same
                // page, so a bare "Cancel" would be ambiguous to assistive
                // tech and to Maestro's accessibility-tree selectors.
                aria-label="Cancel card matching"
              >
                Cancel
              </NeonButton>
              <NeonButton
                size="2"
                onClick={handleConfirm}
                // NEO-189/a11y: `disabled` only for the real terminal state
                // (already saving). While merely streaming, the button stays
                // FOCUSABLE — a native `disabled` button is pulled out of the
                // tab order entirely, so a keyboard user tabbing through the
                // footer would never even land on Confirm to learn why it
                // isn't doing anything, and `title` tooltips aren't reliably
                // announced by screen readers and can't be triggered by
                // keyboard on an unfocusable control either way. aria-disabled
                // keeps it reachable; handleConfirm's own confirmBlocked guard
                // (above) makes activating it a no-op, so this is safe.
                // NEO-490 (S4): not while the checklist links are asked
                // about — that wait keeps the button focusable, below.
                ref={confirmBtnRef}
                disabled={confirming && !resolvingChecklist}
                aria-disabled={confirmBlocked || resolvingChecklist || undefined}
                // Ties the reason to the control itself so it's available the
                // moment Confirm receives focus, rather than depending on the
                // operator having caught the coarse status announcements
                // (NEO-330: the sentence itself is no longer live).
                // NEO-490 (S4): and to the checklist alert while it shows.
                aria-describedby={
                  [
                    confirmBlocked
                      ? "pairing-streaming-status"
                      : teamsLate
                        ? "pairing-teams-late"
                        : null,
                    checklistError ? CHECKLIST_ERROR_ID : null,
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                aria-label="Confirm card matches"
                title={
                  confirmBlocked
                    ? "Still loading teams…"
                    : undefined
                }
              >
                {confirming
                  ? "Saving…"
                  : confirmBlocked
                    ? "Loading…"
                    : "Confirm"}
              </NeonButton>
            </div>
          </footer>
    </DialogFrame>
  );
}
