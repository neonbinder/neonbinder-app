import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useMutation, useQuery } from "convex/react";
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
  type DragMoveEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { detectGroupings } from "./parallelDetection";
import NeonButton from "../modules/NeonButton";
import { Input } from "../primitives/Input";
import { Switch } from "../primitives/Switch";
import { ConfirmDialog } from "../modules/confirm-dialog";
import DialogFrame, {
  DialogFooterSlot,
  trapTab,
  type DialogPresentation,
  type RenderDialogFooter,
} from "../modules/DialogFrame";
import { isEditableTarget } from "../../lib/dom/is-editable-target";
import { useDebouncedValue } from "../../src/hooks/useDebouncedValue";
import { useOverflowing } from "../../src/hooks/useOverflowing";
import { keyboardAwareCollision } from "../../lib/dnd/keyboard-aware-collision";
import {
  canPaneAutoScroll,
  dragPointerX,
  isDocumentScroller,
} from "../../lib/dnd/pointer-bounded-scroll";
import { userFacingMessage } from "../../lib/errors/user-facing-message";
import { chunkGroupingPlan } from "../../convex/parallelGroupingPlan";
import { pairEligible, type GroupingCountMode } from "../../convex/parallelGroupingCounts";
import { useRowCardCountState } from "../SetUp/useRowCardCounts";
import { cardsText } from "../SetUp/FetchLedger";

/** NEO-854 — DRAFT copy for sign-off: what stayed separate after a save, and why. */
function skippedGroupingMessage(n: number): string {
  return n === 1
    ? "1 insert stayed separate: its card count doesn't match."
    : `${n} inserts stayed separate: their card counts don't match.`;
}

/** NEO-854 — the counts a suggest pass reads, as one comparable string (values and rule). */
function countsKeyOf(check: GroupingCountCheck): string {
  const entries = [...check.counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `${check.mode}|${entries.map(([id, n]) => `${id}=${n}`).join(",")}`;
}

/** NEO-854 — DRAFT copy for sign-off: why Save/Next is held until the counts are in. */
export const CHECKING_REASON = "Checking card counts…";

/** NEO-854 — DRAFT copy for sign-off: said once, after the dialog is on screen. */
function suggestionChangeText(change: SuggestionChange): string {
  const parts: string[] = [];
  if (change.added > 0) parts.push(`${plural(change.added, "parallel")} suggested`);
  if (change.withdrawn > 0) parts.push(`${plural(change.withdrawn, "suggestion")} withdrawn`);
  return parts.join(", ");
}

/** "1 pending move" / "2 pending moves". */
function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

type RowId = Id<"selectorOptions">;

export type Placement =
  | { kind: "ungrouped" }
  | { kind: "child"; parentId: RowId };

export type RowInfo = {
  _id: RowId;
  value: string;
  originalKind: "insert" | "parallel";
  originalParentId: RowId | null;
  // True for inserts that had parallel children at modal open. Such rows
  // can't themselves be moved (would orphan their existing parallels and
  // would create a parallels-of-parallels structure the schema doesn't
  // support).
  originalHadParallels: boolean;
};

/**
 * NEO-854 — the card counts that decide which groupings the dialog may SUGGEST
 * (and that the server re-checks on save). Separate from `cardCounts`, which is
 * only what rows DISPLAY: the Set Builder popup checks counts but shows none.
 *
 * `mode` is the host's rule (see `parallelGroupingCounts.ts`): the wizard step is
 * `"strict"`, the popup `"mismatch"`. `settled` is false while the host is still
 * reading counts; suggestions wait for it, the dialog is usable meanwhile.
 */
export type GroupingCountCheck = {
  mode: GroupingCountMode;
  counts: ReadonlyMap<string, number>;
  settled: boolean;
};

const NO_ROW_IDS: ReadonlySet<RowId> = new Set();

/** No counts at all, nothing pending: every name match suggests (the dialog on its own). */
const NO_COUNT_CHECK: GroupingCountCheck = { mode: "mismatch", counts: new Map(), settled: true };

export type SuggestionChange = {
  added: number;
  withdrawn: number;
  moved: ReadonlySet<RowId>;
  announce: boolean;
};

export type GroupingState = {
  rows: Map<RowId, RowInfo>;
  placement: Map<RowId, Placement>;
  // Rows whose current placement was set by auto-detection. Cleared per row
  // when the user explicitly accepts (Accept All) or moves the row.
  suggested: Set<RowId>;
  /**
   * NEO-854 — rows whose placement is still AUTOMATIC: set by detection and not
   * moved by hand since. `suggested` is the subset not yet accepted; Accept all
   * empties that but leaves this, because accepting is not placing. Only a hand
   * move ends it. A saved promotion of one of these is checked again by the
   * server against the rows' card counts.
   */
  auto: Set<RowId>;
  /** NEO-854 — rows the operator has moved by hand: a late suggestion never touches them. */
  touched: Set<RowId>;
  /** NEO-854 — whether the first suggest pass has run for this build of the state. */
  suggestionsDone: boolean;
  /**
   * NEO-854 — what the last suggest pass that CHANGED a placement did: how many
   * suggestions it added and withdrew, which rows it moved, and whether the
   * change happened after the dialog was on screen (so it is worth announcing).
   * A new object per such pass; untouched by every other action.
   */
  change: SuggestionChange | null;
  /**
   * NEO-300 — the rows picked to move together, in the order they were
   * picked. One row is today's single select; click-to-place and a drag of
   * any picked row move all of them.
   *
   * Only MOVABLE rows are ever in here: a row holding parallels cannot be
   * ticked, a range skips it, and a row that starts holding parallels drops
   * out (see MOVE). So every row in a move is valid by construction, and the
   * reducer's own checks are the backstop, not the gate.
   */
  selected: RowId[];
  /** Where a Shift range starts: the last row clicked, ticked or toggled. */
  anchor: RowId | null;
  /**
   * The selection OUTSIDE the current Shift range, captured when the anchor
   * was set. A second Shift+click from the same anchor replaces the range
   * instead of piling onto it, so it can shrink as well as grow.
   */
  rangeBase: RowId[];
  hasInitialized: boolean;
};

type State = GroupingState;

export type GroupingAction =
  | {
      type: "INIT";
      rows: Map<RowId, RowInfo>;
      placement: Map<RowId, Placement>;
      suggested?: Set<RowId>;
    }
  /**
   * NEO-854 — one step, once the counts have settled: an AUTOMATIC placement
   * whose pair no longer qualifies goes back to ungrouped, then groupings are
   * suggested again over what is ungrouped. Run on the first settle and on every
   * later counts change, so a count that arrives late, or changes, is honoured.
   * Only rows that are ungrouped and that the operator has not moved are ever
   * placed; a row the operator placed never moves. `declined` are rows the
   * server refused to group this session; `dragging` are the rows of a drag in
   * flight, which are never placed (nor made a parent) until it ends.
   * `announce` is false on the dialog's first paint. When nothing changes the
   * same state comes back.
   */
  | {
      type: "SUGGEST";
      check: GroupingCountCheck;
      declined: ReadonlySet<RowId>;
      dragging: ReadonlySet<RowId>;
      announce: boolean;
    }
  | { type: "RESET" }
  /**
   * Every placement change, one row or many, in ONE dispatch: a drop of six
   * rows is one render and one diff. `fromSelection` says the rows ARE the
   * selection (click-to-place, a drag of a selected row) — the selection is
   * spent. Otherwise (✕, a drag of an unselected row) the selection
   * survives, less any row the move made unmovable.
   */
  | {
      type: "MOVE";
      rowIds: RowId[];
      placement: Placement;
      fromSelection: boolean;
    }
  /** Plain click: this row alone. */
  | { type: "SELECT_ONLY"; rowId: RowId }
  /** Cmd/Ctrl+click, or the row's tick box: in or out. */
  | { type: "TOGGLE"; rowId: RowId }
  /**
   * Shift+click / Shift+Arrow: anchor to `rowId` over `list`, the movable
   * rows of ONE list in rendered order. A range never spans two lists: an
   * anchor in another list (or none) makes `from` — else `rowId` — the new
   * anchor, keeping whatever was already picked.
   */
  | { type: "SELECT_RANGE"; rowId: RowId; list: RowId[]; from?: RowId }
  | { type: "CLEAR_SELECTION" }
  | { type: "ACCEPT_ALL_SUGGESTIONS" };

type Action = GroupingAction;

export const emptyGroupingState: State = {
  rows: new Map(),
  placement: new Map(),
  suggested: new Set(),
  auto: new Set(),
  touched: new Set(),
  suggestionsDone: false,
  change: null,
  selected: [],
  anchor: null,
  rangeBase: [],
  hasInitialized: false,
};
const emptyState = emptyGroupingState;

const noSelection = {
  selected: [] as RowId[],
  anchor: null,
  rangeBase: [] as RowId[],
};

/**
 * Can this row be picked up at all? Not an insert that had parallels at open
 * (it would orphan them), and not a row holding parallels right now (a
 * parallel of a parallel). Exactly the rows the UI renders as "has
 * parallels" with a disabled row and tick box.
 */
function isMovableIn(state: State, rowId: RowId): boolean {
  const info = state.rows.get(rowId);
  if (!info) return false;
  if (info.originalKind === "insert" && info.originalHadParallels) return false;
  for (const p of state.placement.values()) {
    if (p.kind === "child" && p.parentId === rowId) return false;
  }
  return true;
}

function uniq(ids: RowId[]): RowId[] {
  return [...new Set(ids)];
}

/**
 * NEO-854 — the groupings detection would suggest now: [child, parent] pairs
 * over the rows that are inserts at open and ungrouped, by name prefix as ever,
 * each pair also passing the count rule. A row the operator moved, one the
 * server refused, one with parallels and one currently holding parallels are
 * never taken as a child. A row in an active drag is neither child nor parent:
 * the operator may drop it anywhere, and a parent that is then dragged under
 * something else would leave a chain.
 */
function suggestionsFor(
  state: State,
  check: GroupingCountCheck,
  declined: ReadonlySet<RowId>,
  dragging: ReadonlySet<RowId>,
): Array<[RowId, RowId]> {
  const holders = new Set<RowId>();
  for (const p of state.placement.values()) {
    if (p.kind === "child") holders.add(p.parentId);
  }
  const candidates: Array<{ _id: RowId; value: string }> = [];
  const excludeAsChild = new Set<RowId>();
  // Parents that already carried saved parallels at open: when the count rule
  // refuses the longest name match among them, the child stays ungrouped.
  const fixedParents = new Set<RowId>();
  for (const [id, info] of state.rows) {
    if (info.originalKind !== "insert") continue;
    if (state.placement.get(id)?.kind !== "ungrouped") continue;
    if (dragging.has(id)) continue;
    candidates.push({ _id: id, value: info.value });
    if (info.originalHadParallels) fixedParents.add(id);
    if (
      info.originalHadParallels ||
      holders.has(id) ||
      state.touched.has(id) ||
      declined.has(id)
    ) {
      excludeAsChild.add(id);
    }
  }
  const detection = detectGroupings(
    candidates,
    excludeAsChild,
    (parentId, childId) =>
      pairEligible(check.counts.get(parentId), check.counts.get(childId), check.mode),
    fixedParents,
  );
  const out: Array<[RowId, RowId]> = [];
  for (const [parentId, childIds] of detection.suggestions) {
    for (const childId of childIds) out.push([childId, parentId]);
  }
  return out;
}

export function groupingReducer(state: State, action: Action): State {
  switch (action.type) {
    case "INIT":
      return {
        rows: action.rows,
        placement: action.placement,
        suggested: action.suggested ?? new Set(),
        auto: new Set(action.suggested ?? []),
        touched: new Set(),
        suggestionsDone: false,
        change: null,
        ...noSelection,
        hasInitialized: true,
      };
    case "SUGGEST": {
      const { check, declined, dragging } = action;
      const { counts, mode } = check;
      // 1. Withdraw: an AUTOMATIC placement whose pair no longer qualifies goes
      // back to ungrouped. A row the operator placed is not in `auto`.
      const placement = new Map(state.placement);
      const suggested = new Set(state.suggested);
      const auto = new Set(state.auto);
      let withdrawn = 0;
      for (const id of state.auto) {
        if (dragging.has(id)) continue;
        const p = state.placement.get(id);
        if (p?.kind !== "child") continue;
        if (pairEligible(counts.get(p.parentId), counts.get(id), mode)) continue;
        placement.set(id, { kind: "ungrouped" });
        suggested.delete(id);
        auto.delete(id);
        withdrawn += 1;
      }
      // 2. Suggest again over what is ungrouped now.
      const found = suggestionsFor(
        { ...state, placement, suggested, auto },
        check,
        declined,
        dragging,
      );
      let added = 0;
      for (const [childId, parentId] of found) {
        placement.set(childId, { kind: "child", parentId });
        suggested.add(childId);
        auto.add(childId);
        added += 1;
      }
      const moved = new Set<RowId>();
      for (const [id, p] of placement) {
        const before = state.placement.get(id);
        if (before?.kind !== p.kind) moved.add(id);
        else if (before.kind === "child" && p.kind === "child" && before.parentId !== p.parentId) moved.add(id);
      }
      if (moved.size === 0) {
        return state.suggestionsDone ? state : { ...state, suggestionsDone: true };
      }
      const next: State = {
        ...state,
        placement,
        suggested,
        auto,
        suggestionsDone: true,
        change: { added, withdrawn, moved, announce: action.announce },
      };
      // The same prune MOVE does: a row that just became a parent can no longer
      // move, so it can no longer be picked.
      const keep = (id: RowId) => isMovableIn(next, id);
      const anchor = state.anchor && keep(state.anchor) ? state.anchor : null;
      return {
        ...next,
        selected: state.selected.filter(keep),
        anchor,
        rangeBase: anchor ? state.rangeBase.filter(keep) : [],
      };
    }
    case "RESET":
      return emptyState;
    case "MOVE": {
      const { rowIds, placement } = action;
      if (rowIds.length === 0) return state;
      // NEO-300 — the tree stays one level deep here, not only on the server.
      // Now that a demoted row gets a drop box, "✕ A, drag B under A, drag A
      // under C" is three ordinary gestures, and it would put B under a
      // parallel. The server's own guard reads the rows as they are BEFORE
      // the plan, so it cannot see a chain built entirely inside one plan.
      //
      // A move of several rows is all or nothing. The UI keeps invalid rows
      // out of the selection and makes a selected row's own box refuse the
      // drop, so reaching a refusal here means something upstream slipped;
      // moving part of a selection would leave the operator to work out
      // which part.
      if (placement.kind === "child") {
        const parentId = placement.parentId;
        // No row under itself, and a target that is moving is no target.
        if (rowIds.includes(parentId)) return state;
        // The target must be a top-level row...
        if (state.placement.get(parentId)?.kind !== "ungrouped") return state;
        // ...and no moved row may be holding parallels of its own.
        for (const id of rowIds) {
          if (!isMovableIn(state, id)) return state;
        }
      }
      const next = new Map(state.placement);
      const suggested = new Set(state.suggested);
      const auto = new Set(state.auto);
      const touched = new Set(state.touched);
      for (const id of rowIds) {
        if (!state.rows.has(id)) continue;
        next.set(id, placement);
        suggested.delete(id);
        // A hand move ends the row's automatic origin, for good.
        auto.delete(id);
        touched.add(id);
      }
      const moved: State = { ...state, placement: next, suggested, auto, touched };
      if (action.fromSelection) return { ...moved, ...noSelection };
      // A row the operator ticked earlier may have just been handed a
      // parallel (an unselected row dropped under it): it can no longer move,
      // so it can no longer be picked.
      const keep = (id: RowId) => isMovableIn(moved, id);
      const anchor = state.anchor && keep(state.anchor) ? state.anchor : null;
      return {
        ...moved,
        selected: state.selected.filter(keep),
        anchor,
        rangeBase: anchor ? state.rangeBase.filter(keep) : [],
      };
    }
    case "SELECT_ONLY":
      if (!isMovableIn(state, action.rowId)) return state;
      return {
        ...state,
        selected: [action.rowId],
        anchor: action.rowId,
        rangeBase: [],
      };
    case "TOGGLE": {
      const id = action.rowId;
      if (!isMovableIn(state, id)) return state;
      const selected = state.selected.includes(id)
        ? state.selected.filter((s) => s !== id)
        : [...state.selected, id];
      return {
        ...state,
        selected,
        anchor: id,
        rangeBase: selected.filter((s) => s !== id),
      };
    }
    case "SELECT_RANGE": {
      const list = action.list.filter((id) => isMovableIn(state, id));
      const to = list.indexOf(action.rowId);
      if (to < 0) return state;
      let anchor = state.anchor;
      let base = state.rangeBase;
      if (!anchor || !list.includes(anchor)) {
        anchor =
          action.from && list.includes(action.from) ? action.from : action.rowId;
        const start = anchor;
        base = state.selected.filter((s) => s !== start);
      }
      const from = list.indexOf(anchor);
      const range = list.slice(Math.min(from, to), Math.max(from, to) + 1);
      return {
        ...state,
        selected: uniq([...base, ...range]),
        anchor,
        rangeBase: base,
      };
    }
    case "CLEAR_SELECTION":
      if (state.selected.length === 0 && !state.anchor) return state;
      return { ...state, ...noSelection };
    case "ACCEPT_ALL_SUGGESTIONS":
      return { ...state, suggested: new Set() };
    default:
      return state;
  }
}
const reducer = groupingReducer;


type Tree = FunctionReturnType<
  typeof api.selectorOptions.getInsertTreeByVariantType
>;

function buildInitialState(tree: Tree): {
  rows: Map<RowId, RowInfo>;
  placement: Map<RowId, Placement>;
} {
  const rows = new Map<RowId, RowInfo>();
  const placement = new Map<RowId, Placement>();

  for (const { insert, parallels } of tree) {
    rows.set(insert._id, {
      _id: insert._id,
      value: insert.value,
      originalKind: "insert",
      originalParentId: null,
      originalHadParallels: parallels.length > 0,
    });
    placement.set(insert._id, { kind: "ungrouped" });
    for (const par of parallels) {
      rows.set(par._id, {
        _id: par._id,
        value: par.value,
        originalKind: "parallel",
        originalParentId: insert._id,
        originalHadParallels: false,
      });
      placement.set(par._id, { kind: "child", parentId: insert._id });
    }
  }

  // Suggestions are made separately (`SUGGEST`): only among currently-ungrouped
  // inserts, and only once the card counts they depend on have settled.
  return { rows, placement };
}

function computeDiff(state: State, mode?: GroupingCountMode): {
  promotions: Array<{ insertId: RowId; targetInsertId: RowId; automatic?: GroupingCountMode }>;
  demotions: Array<{ parallelId: RowId }>;
  reparentings: Array<{ parallelId: RowId; newInsertId: RowId }>;
} {
  const promotions: Array<{ insertId: RowId; targetInsertId: RowId; automatic?: GroupingCountMode }> = [];
  const demotions: Array<{ parallelId: RowId }> = [];
  const reparentings: Array<{ parallelId: RowId; newInsertId: RowId }> = [];
  for (const [rowId, current] of state.placement) {
    const info = state.rows.get(rowId);
    if (!info) continue;
    if (info.originalKind === "insert") {
      if (current.kind === "child") {
        promotions.push({
          insertId: rowId,
          targetInsertId: current.parentId,
          // NEO-854 — a suggested grouping the operator never moved is checked
          // again by the server, under the host's count rule.
          ...(mode !== undefined && state.auto.has(rowId) ? { automatic: mode } : {}),
        });
      }
    } else {
      if (current.kind === "ungrouped") {
        demotions.push({ parallelId: rowId });
      } else if (current.parentId !== info.originalParentId) {
        reparentings.push({
          parallelId: rowId,
          newInsertId: current.parentId,
        });
      }
    }
  }
  return { promotions, demotions, reparentings };
}

// ===== DRAGGABLE ROW =====

/** Which of a row's two selection controls a key or click came from. */
type RowControl = "tick" | "name";

/**
 * How the arrow keys find a row's tick box or name button: a data attribute,
 * NOT a DOM id. maestro-web reports an element's resource-id as
 * `id || aria-label`, so an id on a control hides its accessible name from
 * every flow ("Select <row>" could no longer be tapped by name).
 */
function rowControlKey(rowId: RowId, control: RowControl): string {
  return `${control}-${rowId}`;
}

/**
 * NEO-472 (perf) — memoised, and every handler takes the row's id, so the
 * dialog hands each row the SAME function on every render: a selection or a
 * filter keystroke re-renders only the rows whose own props changed, not all
 * 300 of a big variant type.
 */
const DraggableRow = memo(function DraggableRow({
  info,
  isSuggested,
  isSelected,
  isMovable,
  isRidingAlong,
  onNameClick,
  onTickClick,
  onNavKey,
  onReject,
  onJump,
  cardCount,
}: {
  info: RowInfo;
  isSuggested: boolean;
  isSelected: boolean;
  isMovable: boolean;
  /** Another selected row is being dragged, and this one goes with it. */
  isRidingAlong: boolean;
  onNameClick: (rowId: RowId, e: React.MouseEvent) => void;
  onTickClick: (rowId: RowId, e: React.MouseEvent) => void;
  onNavKey: (rowId: RowId, e: React.KeyboardEvent, control: RowControl) => void;
  onReject?: (rowId: RowId) => void;
  /** NEO-472 — the "has parallels" tag: bring this row's box into view. */
  onJump?: (rowId: RowId) => void;
  /** NEO-724 — how many cards the row has, when the host knows; nothing is drawn without it. */
  cardCount?: number;
}) {
  const nameId = useId();
  const countId = useId();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    isDragging,
  } = useDraggable({
    id: info._id,
    disabled: !isMovable,
    // NEO-300 — NOT dnd-kit's default role="button". This row WRAPS real
    // buttons (select, ✕), and a button inside a button is hidden from the
    // accessibility tree. "group" is a container role, so both stay exposed;
    // `aria-roledescription="draggable"` and the keyboard instructions
    // (aria-describedby) still come from dnd-kit, and the name is the row's
    // own text via aria-labelledby.
    attributes: { role: "group" },
  });

  // Selected wins over Suggested: with several rows picked, a picked row that
  // stayed yellow would read as "not in the move". The "Suggested" badge
  // still shows, and the tick carries the state for anyone who can't tell
  // the colours apart.
  const baseClass = isSelected
    ? "ring-1 ring-selection bg-neon-blue/10 border-selection"
    : isSuggested
      ? "border-notice-warn-rule bg-notice-warn-bg"
      : "bg-raised border-control hover:border-ink-3";

  // The outer div is the drag source and its own tab stop: Space/Enter on IT
  // starts a keyboard drag (tabIndex and the onKeyDown listener, not the
  // role, are what make that work). It is also the ACTIVATOR node — without
  // that, dnd-kit accepts a Space/Enter bubbling up from any child, calls
  // preventDefault and starts a drag, so pressing Enter on ✕ or on the
  // select button picked the row up instead of pressing the button.
  // Taps on the inner buttons are unaffected: a drag needs 5px of mouse
  // movement or a 180ms touch hold before it starts.
  return (
    <div
      ref={(el) => {
        setNodeRef(el);
        setActivatorNodeRef(el);
      }}
      {...listeners}
      {...attributes}
      // NEO-472 — never aria-disabled. dnd-kit sets it on a row that cannot
      // be dragged, and on a group aria-disabled disables everything inside:
      // the "has parallels" jump read as disabled and could not be pressed.
      // The row's own controls carry their state (the tick box and name are
      // natively disabled on a row that holds parallels).
      aria-disabled={undefined}
      aria-labelledby={nameId}
      style={{ opacity: isDragging || isRidingAlong ? 0.4 : 1 }}
      className={`rounded-lg border text-sm font-medium transition-all select-none flex items-stretch focus-outline ${baseClass} ${
        isMovable ? "cursor-grab active:cursor-grabbing" : "cursor-default"
      }`}
    >
      {/* NEO-300 — the tick box: the visible, modifier-free way to pick
          several rows (Cmd/Ctrl+click and Shift+click are the shortcuts).
          A 32px-wide hit area around a 16px box. Space toggles it like any
          checkbox; the row's drag handle is the outer div, and dnd-kit only
          starts a drag from a key pressed ON that div (activator node). */}
      <button
        type="button"
        role="checkbox"
        data-grouping-control={rowControlKey(info._id, "tick")}
        aria-checked={isSelected}
        aria-label={`Select ${info.value}`}
        disabled={!isMovable}
        onClick={(e) => onTickClick(info._id, e)}
        onKeyDown={(e) => onNavKey(info._id, e, "tick")}
        className={`group/tick shrink-0 w-8 flex items-center justify-center rounded-l-lg focus-outline focus-visible:-outline-offset-2 ${
          isMovable ? "cursor-pointer" : "cursor-default"
        }`}
      >
        <span
          aria-hidden="true"
          className={`h-4 w-4 rounded-[4px] border flex items-center justify-center transition-colors ${
            isSelected
              ? "bg-neon-blue border-selection text-on-neon-blue"
              : isMovable
                ? "border-ink-3 bg-raised-deep group-hover/tick:border-selection"
                : "border-rule-strong bg-transparent"
          }`}
        >
          {isSelected && (
            <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none">
              <path
                d="M3.5 8.5l3 3 6-7"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </span>
      </button>
      <button
        type="button"
        data-grouping-control={rowControlKey(info._id, "name")}
        onClick={(e) => onNameClick(info._id, e)}
        onKeyDown={(e) => onNavKey(info._id, e, "name")}
        disabled={!isMovable}
        aria-pressed={isSelected}
        aria-describedby={cardCount !== undefined ? countId : undefined}
        className={`flex-1 text-left pl-1 pr-3 py-2 flex items-center gap-2 ${
          isMovable ? "cursor-pointer" : "cursor-default"
        } disabled:opacity-100`}
      >
        <span id={nameId} className="text-ink-2 break-words flex-1">
          {info.value}
        </span>
        {isSuggested && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-notice-warn-bg text-notice-warn-ink border border-notice-warn-rule">
            Suggested
          </span>
        )}
        {!isMovable && !onJump && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-chip text-ink-2 border border-control">
            has parallels
          </span>
        )}
      </button>
      {/* NEO-724 — a quiet card count, a sibling of the name button (so the
          button's accessible name stays the row's name). Never wraps: the name
          beside it does the wrapping. */}
      {cardCount !== undefined && (
        <span id={countId} className="shrink-0 self-center pr-3 text-xs tabular-nums text-ink-3">
          {cardsText(cardCount)}
        </span>
      )}
      {/* NEO-472 — the "has parallels" tag is its own button now, a sibling
          of the name button rather than inside it (a button in a button is
          hidden from the accessibility tree). Same chip, same place; the
          button is the full row height so the hit area clears 24px. It never
          selects the row (it is not the name button) and never starts a drag:
          a row that holds parallels is not draggable at all, and the click
          is stopped before it reaches the "Top-level inserts" box, which is a
          click-to-place target while a selection is up. */}
      {!isMovable && onJump && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onJump(info._id);
          }}
          aria-label={`${info.value} has parallels. Jump to them`}
          title="Jump to its parallels"
          className="group/jump shrink-0 flex items-center pl-1 pr-3 rounded-r-lg cursor-pointer focus-outline focus-visible:-outline-offset-2"
        >
          <span
            aria-hidden="true"
            className="text-[10px] px-1.5 py-0.5 rounded bg-chip text-ink-2 border border-control transition-colors group-hover/jump:border-selection group-hover/jump:text-ink"
          >
            has parallels
          </span>
        </button>
      )}
      {onReject && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onReject(info._id);
          }}
          className="text-xs text-neon-pink-text px-3 rounded-r-lg hover:bg-neon-pink/10"
          aria-label={`Remove ${info.value} from parallels`}
        >
          ✕
        </button>
      )}
    </div>
  );
});

// ===== DROP ZONE =====

function DropZone({
  id,
  title,
  subtitle,
  children,
  isClickTarget,
  onClick,
  emptyText,
  highlight,
  refusesDrop,
  compactWhenEmpty,
  boxFor,
  flash,
  outlineWhenTarget,
}: {
  id: string;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  isClickTarget?: boolean;
  onClick?: () => void;
  emptyText?: string;
  highlight?: boolean;
  /**
   * NEO-300 — this box's own row is among the rows being moved, so the box
   * takes no drop (a drop over it lands nowhere) and says why in its
   * subtitle, rather than accepting the drop and then refusing it.
   */
  refusesDrop?: boolean;
  /**
   * NEO-472 — an empty box shrinks to one line: its title and its subtitle
   * side by side, no empty-state paragraph. Still the same droppable and the
   * same click target, so a drop or a click-to-place lands as before.
   */
  compactWhenEmpty?: boolean;
  /**
   * NEO-472 — the row this box belongs to, for the "has parallels" jump to
   * find it. A box with one is focusable from script only (tabIndex -1), so
   * the jump can move focus here and a screen reader hears the box's name.
   */
  boxFor?: RowId;
  /** NEO-472 — lit briefly after a jump, so the eye finds where it landed. */
  flash?: boolean;
  /**
   * NEO-660 — a box that accepts the selection wears a dashed blue border at
   * rest (solid on hover), so the targets read as targets. Only the Parallels
   * boxes pass it; drag-over and the jump's ring keep their own looks.
   */
  outlineWhenTarget?: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id, disabled: refusesDrop });
  const titleId = useId();
  const subtitleId = useId();
  const keyHintId = useId();
  // NEO-472 — while a selection is up the box is a place-it-here target, and
  // a keyboard user can reach it too: it joins the Tab order and Enter or
  // Space on the box itself does what a click does. Only on the box itself:
  // a key pressed on a row's button inside it is that button's.
  const keyboardTarget = Boolean(isClickTarget && onClick);
  const showEmpty =
    Array.isArray(children) ? children.length === 0 : !children;
  const compact = compactWhenEmpty && showEmpty;
  const outlineTarget = Boolean(outlineWhenTarget && isClickTarget);
  return (
    <div
      ref={setNodeRef}
      // NEO-472 — a named group: the jump moves focus here, and a screen
      // reader announces "Parallels of …" rather than an anonymous div.
      role="group"
      aria-labelledby={titleId}
      // NEO-472 — landing on a box reads its subtitle (the count, or what a
      // click or Enter will do with the selection).
      aria-describedby={
        [subtitle ? subtitleId : null, keyboardTarget ? keyHintId : null]
          .filter(Boolean)
          .join(" ") || undefined
      }
      tabIndex={keyboardTarget ? 0 : boxFor ? -1 : undefined}
      data-box-for={boxFor}
      data-jumped={flash ? "true" : undefined}
      onClick={isClickTarget ? onClick : undefined}
      onKeyDown={
        keyboardTarget
          ? (e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              onClick?.();
            }
          : undefined
      }
      // NEO-472 — the jump's light is a different SHAPE from a drag-over, not
      // a deeper tint of it: a ring standing 2px off the box (a line, so it
      // reads in light, which has no glows) plus a neon halo in dark, scaled
      // by --glow. Drag-over stays a border and a faint fill.
      className={`rounded-lg border-2 transition motion-reduce:transition-none focus-outline ${
        isOver
          ? "border-selection bg-neon-blue/5"
          : flash
            ? "border-selection bg-raised-deep/30 ring-2 ring-selection ring-offset-2 ring-offset-raised-deep shadow-[0_0_14px_3px_rgb(0_194_255/calc(0.45*var(--glow)))]"
            : outlineTarget
              ? `border-dashed border-selection hover:border-solid ${
                  // A suggested box keeps its yellow cue as a fill inside
                  // the blue dashed border.
                  highlight ? "bg-notice-warn-bg/25" : "bg-raised-deep/30"
                }`
              : highlight
                ? "border-notice-warn-rule/50 bg-notice-warn-bg/25"
                : "border-rule-strong bg-raised-deep/30"
      } ${isClickTarget ? `cursor-pointer ${outlineTarget ? "" : "hover:border-control"}` : ""}`}
    >
      {compact ? (
        // Same nesting as the full header (box > row > title), so anything
        // that walks up from the title to the box still finds it.
        <div className="px-4 py-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <div id={titleId} className="text-sm font-semibold text-ink-2 break-words">
            {title}
          </div>
          {subtitle && (
            <div className="text-xs text-ink-3">
              {/* Below `sm` the line wraps and a dot would start the second
                  line on its own; the gap alone separates them there. */}
              <span aria-hidden="true" className="mr-2 hidden sm:inline">
                ·
              </span>
              <span id={subtitleId}>{subtitle}</span>
            </div>
          )}
          {keyboardTarget && (
            <span id={keyHintId} className="sr-only">
              Press Enter to move the selection here.
            </span>
          )}
        </div>
      ) : (
        <>
      <div className="px-4 pt-3 pb-2 border-b border-rule-strong/60">
        <div id={titleId} className="text-sm font-semibold text-ink-2 break-words">
          {title}
        </div>
        {subtitle && (
          <div id={subtitleId} className="text-xs text-ink-3 mt-0.5">
            {subtitle}
          </div>
        )}
        {keyboardTarget && (
          <span id={keyHintId} className="sr-only">
            Press Enter to move the selection here.
          </span>
        )}
      </div>
      <div className="p-3 space-y-1.5 min-h-[48px]">
        {showEmpty ? (
          <p className="text-xs text-ink-3 italic py-1 break-words">
            {emptyText ?? "Drop rows here"}
          </p>
        ) : (
          children
        )}
      </div>
        </>
      )}
    </div>
  );
}

/**
 * NEO-472 — the filter's words, lower-cased. Every word must appear in a
 * name, in any order, so "topps 1991" finds "1991 Topps Chrome" as well.
 */
function filterTokens(filter: string): string[] {
  return filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function nameMatches(name: string, tokens: string[]): boolean {
  const lower = name.toLowerCase();
  return tokens.every((t) => lower.includes(t));
}

/**
 * NEO-472 — which element scrolls `el` into view: the nearest ancestor that
 * scrolls (the right-hand pane from `md` up), else the dialog body (the one
 * scroller on a phone, where the panes stack).
 */
function scrollerOf(el: HTMLElement, body: HTMLElement | null): HTMLElement | null {
  for (let n = el.parentElement; n; n = n.parentElement) {
    if (n === body) return n;
    const overflowY = getComputedStyle(n).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return n;
  }
  return body;
}

/** How long a box stays lit after a jump. */
const JUMP_FLASH_MS = 1600;
/** Breathing room above a box the jump scrolls to, in px. */
const JUMP_GAP = 8;

// ===== SKELETON =====

function ModalSkeleton() {
  return (
    <div className="space-y-4">
      <div className="h-24 rounded-lg border border-rule-strong bg-raised-deep/30 animate-pulse" />
      <div className="h-32 rounded-lg border border-rule-strong bg-raised-deep/30 animate-pulse" />
      <div className="h-24 rounded-lg border border-rule-strong bg-raised-deep/30 animate-pulse" />
    </div>
  );
}

// ===== MAIN =====

type ParallelGroupingModalProps = {
  isOpen: boolean;
  onClose: () => void;
  variantTypeId: RowId;
  /**
   * NEO-681 — `"embedded"` shows this inline in a wizard step instead of as a
   * popup: no scrim, no Tab trap, no Escape, no focus grab or restore.
   * Default `"modal"`.
   */
  presentation?: DialogPresentation;
  /**
   * NEO-681 — a host that owns the buttons (a wizard's Back / Next) draws them
   * here, in place of this dialog's own Cancel and Save. The counts, the
   * refusal and the selection status beside them stay. What confirm and
   * cancel do is unchanged.
   */
  renderFooter?: RenderDialogFooter;
  /**
   * NEO-724 — each row's card count by row id, from the Fetch step's counts
   * (the wizard's Group Parallels step passes them). A row with no entry shows
   * no count; without this prop (the Set Builder popup) no row shows one.
   */
  cardCounts?: ReadonlyMap<string, number>;
  /**
   * NEO-854 — the counts that decide which groupings are SUGGESTED, from a host
   * that owns them (the wizard step). Without it, and without `setId`, every
   * name match is suggested and saved as a hand grouping, as before.
   */
  countCheck?: GroupingCountCheck;
  /**
   * NEO-854 — the Set Builder popup passes its set and the dialog reads the
   * counts itself, checking only (the popup still shows none). A suggestion is
   * dropped only when both counts are known and differ. Ignored when
   * `countCheck` is given.
   */
  setId?: RowId;
};

/**
 * NEO-854 — the popup's counts: read here, for checking only. The wrapper
 * exists so a host that hands counts in (or none at all) calls no extra hook.
 */
function PopupCountCheck(props: ParallelGroupingModalProps & { setId: RowId }) {
  const tree = useQuery(
    api.selectorOptions.getInsertTreeByVariantType,
    props.isOpen ? { variantTypeId: props.variantTypeId } : "skip",
  );
  const rows = useMemo(
    () => (tree ? tree.flatMap(({ insert, parallels }) => [insert, ...parallels]) : []),
    [tree],
  );
  const { counts, settled } = useRowCardCountState(props.setId, rows, props.isOpen && tree !== undefined);
  const countCheck = useMemo<GroupingCountCheck>(
    () => ({ mode: "mismatch", counts, settled }),
    [counts, settled],
  );
  return <ParallelGroupingDialog {...props} countCheck={countCheck} />;
}

export default function ParallelGroupingModal(props: ParallelGroupingModalProps) {
  if (props.countCheck === undefined && props.setId !== undefined) {
    return <PopupCountCheck {...props} setId={props.setId} />;
  }
  return <ParallelGroupingDialog {...props} />;
}

function ParallelGroupingDialog({
  isOpen,
  onClose,
  variantTypeId,
  presentation = "modal",
  renderFooter,
  cardCounts,
  countCheck,
}: ParallelGroupingModalProps) {
  const check = countCheck ?? NO_COUNT_CHECK;
  /** NEO-854 — rows the server refused to group: never suggested again this session. */
  const declinedRef = useRef<Set<RowId>>(new Set());
  // NEO-681: inline in a wizard step the dialog takes the step's own inset and heading size.
  const embedded = presentation === "embedded";
  const tree = useQuery(
    api.selectorOptions.getInsertTreeByVariantType,
    isOpen ? { variantTypeId } : "skip",
  );
  const apply = useMutation(api.selectorOptions.applyParallelGroupings);
  const checkingReasonId = useId();
  const [state, dispatch] = useReducer(reducer, emptyState);
  const [confirming, setConfirming] = useState(false);
  /**
   * NEO-300 (a11y) — Save stays FOCUSABLE while the save is in flight.
   *
   * It used native `disabled`, which drops focus to <body> the moment it is
   * pressed; a refusal ("Refractor" is already a parallel of "Chrome".) then
   * arrived as a role="alert" with a keyboard user stranded nowhere near it.
   * `aria-disabled` keeps focus on Save, and this ref is the double-press
   * guard native `disabled` used to be (a state read in the click handler
   * would be one render stale).
   */
  const confirmingRef = useRef(false);
  const saveRef = useRef<HTMLButtonElement | null>(null);
  const wasConfirmingRef = useRef(false);
  /**
   * NEO-220 — is the "throw these moves away?" confirm on screen? Distinct
   * from `confirming` ("the save is in flight"), which is the opposite
   * question.
   */
  const [discardOpen, setDiscardOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * NEO-854 — what a save left separate (card counts no longer qualify). Its own
   * note beside the pending-changes count, not an error: it clears on the
   * operator's first new move, a save, or close.
   */
  const [skipNote, setSkipNote] = useState<string | null>(null);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  /**
   * NEO-308 (a11y, WCAG 2.4.7) — where this dialog PARKS focus: on open,
   * after Clear, and after a save that leaves Save disabled. It used to be
   * the overlay itself, which is `outline-none` (it is the whole backdrop, so
   * a ring on it would sit on the viewport edge) and showed nothing. The
   * heading carries its own ring and names the dialog it is in — the
   * `session-heading` pattern from the placeholder intake page. It sits
   * inside the overlay, so Escape still bubbles to the overlay's handler.
   */
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  /** What had focus before this opened, so it can go back there on close
   *  rather than falling to `<body>` (WCAG 2.4.3) — matches CardPairingModal. */
  const triggerRef = useRef<HTMLElement | null>(null);
  /** NEO-472 — the dialog body: the one scroller on a phone. */
  const bodyRef = useRef<HTMLDivElement | null>(null);
  /**
   * NEO-472 — the filter over both panes. View state only: it narrows what is
   * on screen and never touches the reducer, so the selection, the pending
   * moves and the save are exactly what they would be without it.
   */
  const [filter, setFilter] = useState("");
  const filterRef = useRef<HTMLInputElement | null>(null);
  /** NEO-472 — the box the last "has parallels" jump landed on, lit briefly. */
  const [jumpedTo, setJumpedTo] = useState<RowId | null>(null);
  // NEO-660 — whether a ticked row's own "Parallels of …" box stays in the
  // right pane. Off by default; per session, so it is not reset by a new
  // selection.
  const [showSelectedBoxes, setShowSelectedBoxes] = useState(false);
  const showSelectedBoxesHintId = useId();
  const jumpTimerRef = useRef<number | null>(null);
  /**
   * NEO-472 (a11y) — each scroller is a Tab stop while it has something to
   * scroll (axe scrollable-region-focusable): a pane of empty boxes holds no
   * control to scroll it by.
   */
  const [setBodyScroller, bodyOverflows] = useOverflowing();
  const [setLeftScroller, leftOverflows] = useOverflowing();
  const [setRightScroller, rightOverflows] = useOverflowing();
  const bodyRefCallback = useCallback(
    (el: HTMLDivElement | null) => {
      bodyRef.current = el;
      setBodyScroller(el);
    },
    [setBodyScroller],
  );

  // Initialize once when the tree first resolves. Subsequent updates from
  // other tabs are intentionally ignored — re-initializing would discard the
  // user's pending edits. The modal closes after a successful confirm so a
  // re-open will fetch fresh data.
  //
  // NEO-308 — the one-shot init has a second trigger: a PARTIAL save. When a
  // chunk is refused after earlier chunks landed, handleConfirm RESETs while
  // the modal stays open; `hasInitialized` drops to false and this re-INITs
  // from the live tree, which already holds the landed chunks. The pending
  // moves that did not land are discarded with the old state — what is on
  // screen is then exactly what is saved, plus fresh suggestions.
  // NEO-854 — the counts as VALUES (and the host's rule), so a new Map with the
  // same numbers is no change: `useRowCardCounts` hands out a fresh Map whenever
  // any fetch line changes status.
  const countsKey = useMemo(() => countsKeyOf(check), [check]);
  /**
   * NEO-854 — the last suggest pass that ran: for which build of the state (its
   * `rows` Map is new per INIT) and under which counts. A pass runs on the first
   * settle of a build and afterwards only when the counts really changed since.
   */
  const lastPassRef = useRef<{ rows: unknown; key: string } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (state.hasInitialized) return;
    if (!tree) return;
    const init = buildInitialState(tree);
    dispatch({ type: "INIT", rows: init.rows, placement: init.placement });
    // Suggestions in the same batch when the counts are in, so the dialog never
    // paints once without them (and says nothing about them); otherwise the
    // effect below makes them when the counts settle, and the operator can work
    // by hand meanwhile.
    if (check.settled) {
      lastPassRef.current = { rows: init.rows, key: countsKey };
      dispatch({
        type: "SUGGEST",
        check,
        declined: declinedRef.current,
        dragging: NO_ROW_IDS,
        announce: false,
      });
    }
  }, [isOpen, tree, state.hasInitialized, check, countsKey]);

  /** NEO-854 — the rows of a drag in flight: never placed, until it ends. */
  const draggingIds = useMemo<ReadonlySet<RowId>>(() => {
    if (!activeDragId) return NO_ROW_IDS;
    const id = activeDragId as RowId;
    return state.selected.includes(id) ? new Set(state.selected) : new Set([id]);
  }, [activeDragId, state.selected]);

  /**
   * NEO-854 — the control that held focus when a suggest pass ran, so focus can
   * follow it if that pass moves its row to the other pane (the row remounts).
   */
  const pendingFocusRef = useRef<string | null>(null);

  // NEO-854 — the suggest pass: withdraw automatic placements that no longer
  // qualify and suggest again, in one reducer step. It runs on the FIRST settle
  // of each build of the state (a rebuild after RESET counts as a first settle),
  // and afterwards only when the card counts really changed since the last pass
  // that ran. A drag, a hand move, or a refused save is not a reason to suggest.
  // While a drag or a save is in flight it waits, and a real change that landed
  // meanwhile runs once when it ends. A row the operator placed is never moved by
  // it. An unchanged result is the same state object, so this does not loop.
  useEffect(() => {
    if (!isOpen || !state.hasInitialized || !check.settled) return;
    if (confirming || draggingIds.size > 0) return;
    const last = lastPassRef.current;
    if (last && last.rows === state.rows && last.key === countsKey) return;
    lastPassRef.current = { rows: state.rows, key: countsKey };
    const active = document.activeElement;
    pendingFocusRef.current =
      active instanceof HTMLElement && overlayRef.current?.contains(active)
        ? active.getAttribute("data-grouping-control")
        : null;
    dispatch({
      type: "SUGGEST",
      check,
      declined: declinedRef.current,
      dragging: draggingIds,
      announce: true,
    });
  }, [isOpen, state.hasInitialized, state.rows, check, countsKey, confirming, draggingIds]);

  // NEO-854 — a late suggestion or withdrawal that moved the row holding focus
  // to the other pane remounts its controls, which drops focus to <body>. Follow
  // the same control on the moved row; if it is not there (the filter hides it),
  // park on the heading. Never touches focus that is still somewhere sensible.
  useLayoutEffect(() => {
    const key = pendingFocusRef.current;
    pendingFocusRef.current = null;
    const moved = state.change?.moved;
    const overlay = overlayRef.current;
    if (!key || !moved || !overlay) return;
    const held = [...moved].some(
      (id) => key === rowControlKey(id, "tick") || key === rowControlKey(id, "name"),
    );
    if (!held) return;
    const active = document.activeElement;
    if (active && active !== document.body && overlay.contains(active)) return;
    (
      overlay.querySelector<HTMLElement>(`[data-grouping-control="${key}"]`) ??
      headingRef.current
    )?.focus();
  }, [state.change]);

  // Reset reducer when the modal closes so a re-open starts fresh.
  useEffect(() => {
    if (!isOpen && state.hasInitialized) {
      dispatch({ type: "RESET" });
    }
  }, [isOpen, state.hasInitialized]);

  // NEO-472 — the filter and the jump's light are per session too: cleared
  // as the dialog closes (state adjusted during render, React's pattern for
  // "reset when a prop changes", not an effect).
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen);
    if (!isOpen) {
      setFilter("");
      setJumpedTo(null);
      setShowSelectedBoxes(false);
      // NEO-854 — the skipped-grouping note goes with the session.
      setSkipNote(null);
    }
  }

  // NEO-854 — and so do the rows the server refused: a reopen suggests afresh
  // from the current counts. (An effect, not render: it writes a ref.)
  useEffect(() => {
    if (!isOpen) declinedRef.current.clear();
  }, [isOpen]);

  useEffect(
    () => () => {
      if (jumpTimerRef.current !== null) {
        window.clearTimeout(jumpTimerRef.current);
      }
    },
    [],
  );

  // NEO-300 — the body is NEVER scrolled by this component. An effect here
  // used to `scrollIntoView` the LAST ✕ in the list on open and on every
  // placement change (it was added so a Maestro tap on a ✕ would not land on
  // the footer). On a real variant type the last ✕ is at the bottom of a long
  // list, so the dialog opened scrolled to the bottom and jumped there again
  // on every drag, ✕ and "Accept all" — the operator lost their place on
  // every move. A flow that needs a row inside the body's viewport scrolls
  // the body itself. Pinned by ParallelGroupingModal.test.tsx.
  //
  // NEO-472 — the one exception is the operator's own: a row's "has
  // parallels" tag scrolls to that row's box when it is clicked (handleJump).
  // Nothing scrolls on a state change.

  // Top-level rows: current placement "ungrouped". Demoted parallels show up
  // here too (originalKind=parallel) — they become inserts on Save.
  const ungroupedRows = useMemo(() => {
    const out: RowInfo[] = [];
    for (const info of state.rows.values()) {
      if (state.placement.get(info._id)?.kind === "ungrouped") {
        out.push(info);
      }
    }
    out.sort((a, b) => a.value.localeCompare(b.value));
    return out;
  }, [state]);

  // Children grouped by parent insert id (current placement).
  const childrenByParent = useMemo(() => {
    const map = new Map<RowId, RowInfo[]>();
    for (const [rowId, p] of state.placement) {
      if (p.kind !== "child") continue;
      const info = state.rows.get(rowId);
      if (!info) continue;
      const list = map.get(p.parentId) ?? [];
      list.push(info);
      map.set(p.parentId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.value.localeCompare(b.value));
    }
    return map;
  }, [state]);

  /**
   * NEO-300 — every top-level row gets a "Parallels of …" box, including a
   * parallel demoted in this session.
   *
   * It used to be only rows that were inserts at open, so ✕-ing a saved
   * parallel left it with nowhere to receive parallels until a Save and a
   * re-open. The box list is not widened by this beyond what the operator
   * does: every original top-level insert already had one, and the extra
   * boxes are exactly the rows they demoted, one per ✕ or drag-out. Showing
   * boxes only for rows with children would have been the only way to
   * SHRINK the list, and it would take away the one way to start a group
   * under an insert that has no parallels yet.
   */
  const parentRows = ungroupedRows;

  /** Rows that currently have at least one row placed under them. */
  const parentsWithChildren = useMemo(
    () => new Set(childrenByParent.keys()),
    [childrenByParent],
  );

  /**
   * NEO-472 — the top-level rows the filter lets through, in the same order
   * as `ungroupedRows`. A row shows when its own name matches, or when any
   * parallel under it right now matches (so "Gold" finds every insert with a
   * Gold parallel). Its box shows exactly when the row does, so the two panes
   * always list the same inserts in the same order, and a shown box shows
   * ALL its parallels: the filter picks groups, it does not split one.
   */
  // NEO-472 (perf) — the panes follow the filter at a lower priority than
  // the typing, so the field stays responsive on a 300-row variant type.
  const deferredFilter = useDeferredValue(filter);
  const tokens = useMemo(() => filterTokens(deferredFilter), [deferredFilter]);
  const isFiltering = tokens.length > 0;
  const visibleTopRows = useMemo(() => {
    if (!isFiltering) return ungroupedRows;
    return ungroupedRows.filter(
      (r) =>
        nameMatches(r.value, tokens) ||
        (childrenByParent.get(r._id) ?? []).some((c) =>
          nameMatches(c.value, tokens),
        ),
    );
  }, [isFiltering, ungroupedRows, childrenByParent, tokens]);
  // `parentRows` IS the top-level list, so the filtered boxes are the
  // filtered rows.
  const visibleParentRows = visibleTopRows;

  /** Every row on screen: the shown top-level rows and their parallels. */
  const visibleRowIds = useMemo(() => {
    const ids = new Set<RowId>();
    for (const r of visibleTopRows) {
      ids.add(r._id);
      for (const c of childrenByParent.get(r._id) ?? []) ids.add(c._id);
    }
    return ids;
  }, [visibleTopRows, childrenByParent]);

  // Mouse and touch, not PointerSensor: a touch drag starts on a 180ms hold,
  // so a swipe still scrolls the list and a tap still clicks. PointerSensor
  // lost every touch drag to the browser's own scroll (no `touch-action`).
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );

  const selectedSet = useMemo(() => new Set(state.selected), [state.selected]);
  // The Parallels boxes on screen: the filtered ones, less a selected row's
  // own box while the switch is off.
  const shownParentRows = visibleParentRows.filter(
    (parent) => showSelectedBoxes || !selectedSet.has(parent._id),
  );
  const selectedCount = state.selected.length;

  /**
   * NEO-300 — each row's list, as the movable rows of that list in rendered
   * order: the top-level list, or one "Parallels of …" box. A Shift range
   * and the arrow keys stay inside it. Ranges do not span boxes: "from here
   * to there" across boxes would take in every row of every box between,
   * which is never what a run of look-alike names means.
   *
   * NEO-472 — over the rows ON SCREEN: with a filter up, a Shift range and
   * the arrows skip the rows it hides, so a range never picks up a row the
   * operator cannot see. A shown box always shows all its rows.
   */
  const listOfRow = useMemo(() => {
    const map = new Map<RowId, RowId[]>();
    const top = visibleTopRows
      .filter(
        (r) =>
          !(r.originalKind === "insert" && r.originalHadParallels) &&
          !parentsWithChildren.has(r._id),
      )
      .map((r) => r._id);
    for (const r of visibleTopRows) map.set(r._id, top);
    for (const list of childrenByParent.values()) {
      const ids = list.map((r) => r._id);
      for (const id of ids) map.set(id, ids);
    }
    return map;
  }, [visibleTopRows, childrenByParent, parentsWithChildren]);

  /**
   * NEO-472 (perf) — the row handlers read the lists through this ref so
   * they keep one identity for the dialog's life (see DraggableRow's memo).
   * Updated after each commit, so a click reads the lists on screen.
   */
  const listOfRowRef = useRef(listOfRow);
  useLayoutEffect(() => {
    listOfRowRef.current = listOfRow;
  }, [listOfRow]);

  /** The rows a drag of `rowId` carries: the whole selection if it is in it. */
  const rowsCarriedBy = useCallback(
    (rowId: RowId): { rowIds: RowId[]; fromSelection: boolean } =>
      selectedSet.has(rowId)
        ? { rowIds: state.selected, fromSelection: true }
        : { rowIds: [rowId], fromSelection: false },
    [selectedSet, state.selected],
  );

  // NEO-685 — the pointer's x, so a pane auto-scrolls only while the pointer
  // is over it (see `canPaneAutoScroll`). Null for a keyboard drag.
  const dragPointerXRef = useRef<number | null>(null);
  const handleDragMove = useCallback((e: DragMoveEvent) => {
    dragPointerXRef.current = dragPointerX(e.activatorEvent, e.delta);
  }, []);
  const autoScrollOptions = useMemo(
    () => ({
      canScroll: (element: Element) =>
        canPaneAutoScroll(
          element.getBoundingClientRect(),
          dragPointerXRef.current,
          isDocumentScroller(element),
        ),
    }),
    [],
  );

  const handleDragStart = useCallback((e: DragStartEvent) => {
    dragPointerXRef.current = dragPointerX(e.activatorEvent, { x: 0, y: 0 });
    setActiveDragId(e.active.id as string);
    // NEO-472 — a drag's own highlight takes over: the jump's light goes
    // out so the two never show at once.
    if (jumpTimerRef.current !== null) {
      window.clearTimeout(jumpTimerRef.current);
      jumpTimerRef.current = null;
    }
    setJumpedTo(null);
  }, []);

  // A drag cancelled by Escape or a pointercancel (a touch scroll, a tab
  // switch) never reaches `onDragEnd`. Without this the carried rows stayed
  // dimmed and the Escape guard below kept treating every later Escape as
  // "cancel the drag", so the dialog stopped closing until another drag ran.
  const handleDragCancel = useCallback(() => {
    dragPointerXRef.current = null;
    setActiveDragId(null);
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      dragPointerXRef.current = null;
      setActiveDragId(null);
      const { active, over } = event;
      if (!over) return;
      const rowId = active.id as RowId;
      const overId = over.id as string;
      if (!state.rows.has(rowId)) return;
      const carried = rowsCarriedBy(rowId);
      if (overId === "drop-ungrouped") {
        dispatch({
          type: "MOVE",
          ...carried,
          placement: { kind: "ungrouped" },
        });
        return;
      }
      if (overId.startsWith("drop-insert-")) {
        const parentId = overId.replace("drop-insert-", "") as RowId;
        dispatch({
          type: "MOVE",
          ...carried,
          placement: { kind: "child", parentId },
        });
      }
    },
    [state.rows, rowsCarriedBy],
  );

  /**
   * NEO-300 — a click on a row's name. Plain: this row alone (today's
   * single select, ready for click-to-place). Cmd (macOS) / Ctrl: in or out
   * of the selection. Shift: the run from the anchor, within this list.
   *
   * stopPropagation: a row sits INSIDE a drop box, and while anything is
   * selected the whole box is a click target. Without it, clicking a row to
   * select it also dropped the previous selection into that row's box.
   */
  const handleNameClick = useCallback(
    (rowId: RowId, e: React.MouseEvent) => {
      e.stopPropagation();
      if (e.shiftKey) {
        dispatch({
          type: "SELECT_RANGE",
          rowId,
          list: listOfRowRef.current.get(rowId) ?? [rowId],
        });
      } else if (e.metaKey || e.ctrlKey) {
        dispatch({ type: "TOGGLE", rowId });
      } else {
        dispatch({ type: "SELECT_ONLY", rowId });
      }
    },
    [],
  );

  /** The tick box: toggles; Shift extends the run, as the name does. */
  const handleTickClick = useCallback(
    (rowId: RowId, e: React.MouseEvent) => {
      e.stopPropagation();
      if (e.shiftKey) {
        dispatch({
          type: "SELECT_RANGE",
          rowId,
          list: listOfRowRef.current.get(rowId) ?? [rowId],
        });
      } else {
        dispatch({ type: "TOGGLE", rowId });
      }
    },
    [],
  );

  /** ✕ on a parallel: back to the top level, alone; the selection stays. */
  const handleReject = useCallback((rowId: RowId) => {
    dispatch({
      type: "MOVE",
      rowIds: [rowId],
      placement: { kind: "ungrouped" },
      fromSelection: false,
    });
  }, []);

  /**
   * NEO-300 — keyboard parity, on a row's tick box or name button.
   * ↑/↓ moves focus to the same control on the neighbouring row of this
   * list; Shift+↑/↓ also extends the selection from the anchor (the row it
   * started on, if the anchor is elsewhere). Space on the tick box toggles
   * it — a native button press, nothing to handle here. Esc (the dialog's
   * handler) clears. The drag handle is the row's outer div, so none of
   * these collide with dnd-kit's Space-to-lift.
   */
  const handleNavKey = useCallback(
    (rowId: RowId, e: React.KeyboardEvent, control: RowControl) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      const list = listOfRowRef.current.get(rowId);
      if (!list) return;
      const at = list.indexOf(rowId);
      if (at < 0) return;
      // The arrow is ours either way: never let it scroll the body instead.
      e.preventDefault();
      const next = list[at + (e.key === "ArrowDown" ? 1 : -1)];
      if (!next) return;
      if (e.shiftKey) {
        dispatch({ type: "SELECT_RANGE", rowId: next, list, from: rowId });
      }
      overlayRef.current
        ?.querySelector<HTMLElement>(
          `[data-grouping-control="${rowControlKey(next, control)}"]`,
        )
        ?.focus();
    },
    [],
  );

  const handleZoneClick = useCallback(
    (placement: Placement) => {
      if (state.selected.length === 0) return;
      dispatch({
        type: "MOVE",
        rowIds: state.selected,
        placement,
        fromSelection: true,
      });
    },
    [state.selected],
  );

  /**
   * NEO-472 — a row's "has parallels" tag: bring that row's box into view
   * and light it briefly.
   *
   * The ONE place this dialog scrolls anything, and only because the
   * operator asked (see the NEO-300 note above: nothing scrolls on a state
   * change). It scrolls whichever element holds the box: the right-hand pane
   * from `md` up, the dialog body on a phone. Smooth unless the operator has
   * asked for reduced motion. Focus moves to the box, a named group, so a
   * keyboard user lands beside the parallels and a screen reader says where;
   * `preventScroll` because the scroll above already placed it.
   */
  const handleJump = useCallback((rowId: RowId) => {
    const box = overlayRef.current?.querySelector<HTMLElement>(
      `[data-box-for="${rowId}"]`,
    );
    if (!box) return;
    const scroller = scrollerOf(box, bodyRef.current);
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (scroller) {
      const top =
        scroller.scrollTop +
        box.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top -
        JUMP_GAP;
      scroller.scrollTo({
        top: Math.max(0, top),
        behavior: reduceMotion ? "auto" : "smooth",
      });
    }
    box.focus({ preventScroll: true });
    setJumpedTo(rowId);
    if (jumpTimerRef.current !== null) {
      window.clearTimeout(jumpTimerRef.current);
    }
    jumpTimerRef.current = window.setTimeout(() => {
      jumpTimerRef.current = null;
      setJumpedTo(null);
    }, JUMP_FLASH_MS);
  }, []);

  const countMode = countCheck?.mode;
  const diff = useMemo(() => computeDiff(state, countMode), [state, countMode]);
  const totalChanges =
    diff.promotions.length + diff.demotions.length + diff.reparentings.length;

  /**
   * NEO-854 — the first suggest pass has not run yet (the tree or the card
   * counts are still being read). Save/Next is held until it has, so an early
   * press cannot skip the suggestions the dialog is about to make. Back, Cancel
   * and hand moves stay live.
   */
  const checking = !state.suggestionsDone;

  const handleConfirm = useCallback(async () => {
    if (confirmingRef.current) return;
    if (checking) return;
    if (totalChanges === 0) {
      onClose();
      return;
    }
    confirmingRef.current = true;
    setConfirming(true);
    setError(null);
    setSkipNote(null);
    // NEO-308 — one call per chunk of at most the server's cap, in the order
    // `chunkGroupingPlan` gives (demotions → reparentings → promotions). Each
    // chunk is applied whole or not at all; there is deliberately no wrapper
    // making the SAVE all-or-nothing (Jason's ruling). Sequential, never
    // parallel: a later chunk's checks rely on the earlier ones having landed.
    // The in-flight guard above (ref, aria-disabled Save) spans the whole loop.
    const chunks = chunkGroupingPlan(diff);
    let applied = 0;
    // NEO-854 — suggested groupings the server left out (card counts no longer
    // qualify), across every chunk that landed.
    const skipped: RowId[] = [];
    try {
      for (const chunk of chunks) {
        const result = await apply({ variantTypeId, ...chunk });
        applied += 1;
        if (result?.skipped) skipped.push(...result.skipped);
      }
      // Reset state so re-open rebuilds from fresh tree.
      dispatch({ type: "RESET" });
      if (skipped.length > 0) {
        // Stay open on the live tree, those rows are not suggested again, and
        // the operator is told what stayed separate.
        for (const id of skipped) declinedRef.current.add(id);
        setSkipNote(skippedGroupingMessage(skipped.length));
        return;
      }
      onClose();
    } catch (err) {
      // NEO-300: the mutation's refusals are ConvexErrors carrying a sentence
      // written for the operator ("Refractor" is already a parallel of
      // "Chrome".) — `data` crosses intact, while `.message` arrives with the
      // "[CONVEX M(...)] [Request ID: …]" prefix on prod. Anything else keeps
      // the old reading so no failure goes quiet.
      setError(
        userFacingMessage(
          err,
          err instanceof Error ? err.message : "Failed to apply changes",
        ),
      );
      // NEO-854 — an earlier chunk may have left rows separate before a later
      // one was refused: they are still not suggested again, and the operator
      // hears about both.
      if (skipped.length > 0) {
        for (const id of skipped) declinedRef.current.add(id);
        setSkipNote(skippedGroupingMessage(skipped.length));
      }
      // NEO-308: landed chunks are already in `tree` (a mutation promise
      // resolves only once this client's subscriptions reflect it). Rebuild
      // from it; a refusal with nothing landed keeps the pending moves, as
      // before. `error` is component state, not reducer state, so the
      // refusal stays on screen across the rebuild.
      if (applied > 0) dispatch({ type: "RESET" });
    } finally {
      confirmingRef.current = false;
      setConfirming(false);
    }
  }, [apply, checking, diff, onClose, totalChanges, variantTypeId]);

  // a11y: the focus-park pattern from VariantForm/ParallelForm. Should focus
  // still fall to <body> across the save (a re-render that remounts Save),
  // put it back on Save — beside the footer where a refusal appears — rather
  // than leave a keyboard user at the top of the page. Guarded on the actual
  // blur so it never steals focus the operator moved themselves.
  //
  // NEO-308 — a partial save lands here with the state just RESET, so Save
  // renders natively `disabled` ("No changes") until the rebuild, and a
  // focused button that becomes disabled drops focus to <body> in the
  // browser. Focus on a disabled Save, or on <body> with Save disabled, goes
  // to the dialog's heading instead (as Clear does): still inside the
  // dialog, where Tab and Escape work, and the refusal is announced by its
  // role="alert" either way.
  useEffect(() => {
    const was = wasConfirmingRef.current;
    wasConfirmingRef.current = confirming;
    if (!was || confirming) return;
    const save = saveRef.current;
    const active = document.activeElement;
    if (active !== document.body && !(active === save && save?.disabled)) {
      return;
    }
    if (save && !save.disabled) save.focus();
    else headingRef.current?.focus();
  }, [confirming]);

  /**
   * NEO-220 — the single door out.
   *
   * Backdrop click, footer Cancel and Escape all come through here, so the
   * "would this lose anything?" question is asked once. `totalChanges` is
   * already the number the footer shows, which means the confirm and the
   * footer can never disagree about how much work is on screen.
   */
  const requestClose = useCallback(() => {
    if (confirming) return;
    if (totalChanges === 0) {
      onClose();
      return;
    }
    setDiscardOpen(true);
  }, [confirming, onClose, totalChanges]);

  /**
   * NEO-220 — focus opens inside the dialog, and returns to whatever opened
   * it on close. NEO-308: on the heading, not the container — see
   * `headingRef`.
   *
   * The focus-in-and-back-out half is what makes the root `onKeyDown` below
   * reachable at all: Escape is handled on the overlay element now, not on
   * `window`, and a keypress only reaches it if focus is inside. The window
   * listener it replaced fired wherever focus happened to be, including
   * inside the discard confirm this dialog now renders — one Escape would
   * have dismissed the confirm AND the session it was protecting.
   *
   * Capture-trigger-restore-on-close mirrors CardPairingModal's own effect —
   * without it, closing (Cancel, Confirm, or the discard confirm) drops focus
   * to `<body>` instead of back to the "Group Parallels" button that opened
   * this dialog.
   */
  useEffect(() => {
    // Embedded in a wizard step, the host owns focus: nothing is grabbed on
    // open and nothing restored on close.
    if (!isOpen || presentation === "embedded") return;
    triggerRef.current = document.activeElement as HTMLElement | null;
    headingRef.current?.focus();
    return () => {
      if (triggerRef.current?.isConnected) triggerRef.current.focus();
    };
  }, [isOpen, presentation]);

  /**
   * NEO-472 (a11y) — the filter's match count. Shown at once, but announced
   * only once typing pauses: a status that spoke on every keystroke would
   * talk over the typing. The debounce restarts on each change, so the timer
   * is cleared as the text changes and as the dialog closes (the text goes
   * empty) or unmounts.
   */
  const filterCountText =
    isOpen && isFiltering && tree !== undefined && state.hasInitialized
      ? `${visibleTopRows.length} of ${ungroupedRows.length} inserts`
      : "";
  const announcedFilterCount = useDebouncedValue(filterCountText, 500);

  if (!isOpen) return null;

  // NEO-308 — also loading while the state is not built from the tree: a
  // partial save RESETs and the INIT effect rebuilds one commit later, and
  // without this the body painted zero rows for that commit.
  const isLoading = tree === undefined || !state.hasInitialized;
  const suggestionCount = state.suggested.size;
  const hasSuggestions = suggestionCount > 0;

  const activeDragValue = activeDragId
    ? state.rows.get(activeDragId as RowId)?.value
    : null;
  /** How many rows the drag in flight carries (1 for a lone row). */
  const dragCount =
    activeDragId && selectedSet.has(activeDragId as RowId) ? selectedCount : 1;
  /**
   * The rows a drop or a box click would move right now: the dragged rows
   * during a drag, the selection otherwise. A box whose own row is among
   * them takes no drop and no click.
   */
  const movingSet: Set<RowId> = activeDragId
    ? selectedSet.has(activeDragId as RowId)
      ? selectedSet
      : new Set([activeDragId as RowId])
    : selectedSet;

  // Box subtitles while a selection is up. The one-row wording is unchanged
  // (a Maestro flow waits on it); the several-row wording is NEO-300 DRAFT
  // copy for Jason.
  const topLevelHint =
    selectedCount === 1
      ? "Click here to place the selected row at the top level"
      : `Click here to place the ${selectedCount} selected rows at the top level`;
  const boxHint =
    selectedCount === 1
      ? "Click here to make the selected row a parallel"
      : `Click here to make the ${selectedCount} selected rows parallels`;
  const ownBoxHint = "Selected";

  /**
   * NEO-472 — selected rows the filter is hiding. They stay selected (the
   * filter is view state; it never edits the selection), so a click-to-place
   * or a drag of a selected row still moves them. The footer count says how
   * many are out of sight, so nothing moves that the operator was not told
   * about.
   */
  const hiddenSelectedCount = isFiltering
    ? state.selected.filter((id) => !visibleRowIds.has(id)).length
    : 0;

  const saveLabel = confirming
    ? "Saving..."
    : totalChanges === 0
      ? "No changes"
      : `Save ${totalChanges} change${totalChanges === 1 ? "" : "s"}`;

  const renderRow = (
    info: RowInfo,
    isMovable: boolean,
    /** A parallel in a box: it has a ✕. */
    rejectable: boolean,
    /** NEO-472 — the row's "has parallels" tag jumps to its box. */
    jumpable: boolean,
  ) => (
    <DraggableRow
      key={info._id}
      info={info}
      isSuggested={state.suggested.has(info._id)}
      isSelected={selectedSet.has(info._id)}
      isMovable={isMovable}
      isRidingAlong={
        dragCount > 1 &&
        activeDragId !== info._id &&
        selectedSet.has(info._id)
      }
      onNameClick={handleNameClick}
      onTickClick={handleTickClick}
      onNavKey={handleNavKey}
      onReject={rejectable ? handleReject : undefined}
      onJump={jumpable ? handleJump : undefined}
      cardCount={cardCounts?.get(info._id)}
    />
  );

  return (
    <DialogFrame
      presentation={presentation}
      labelledBy="parallel-grouping-heading"
      scrimClassName="fixed inset-0 bg-scrim flex items-center justify-center z-50 p-4 outline-none"
      // NEO-472 — wide and nearly full height: from `md` up the body holds
      // two panes side by side, and each needs the room to scroll.
      panelClassName="bg-raised-deep border border-rule-strong shadow-offset rounded-xl max-w-7xl w-full max-h-full md:h-full flex flex-col"
      scrimRef={overlayRef}
      scrimProps={{
        // Focusable only programmatically — it exists so Escape has somewhere
        // to land inside this dialog rather than on `window`. NEO-308: nothing
        // parks focus here any more (see `headingRef`); it stays focusable so
        // a pointer click on the panel's blank space keeps focus in the dialog.
        tabIndex: -1,
        onClick: requestClose,
        onKeyDown: (e) => {
          if (e.key === "Escape") {
            // The discard confirm is a sibling in this portal and owns Escape
            // while it is open.
            if (discardOpen) return;
            // D8: Escape inside a text field means something smaller and local.
            if (isEditableTarget(e.target)) return;
            // Escape during a drag cancels the DRAG (dnd-kit's own document
            // listener); one keypress must not also end the session.
            if (activeDragId) return;
            e.preventDefault();
            // NEO-300 — Escape peels one layer at a time: a selection first,
            // then the dialog (through the discard guard, as before).
            if (state.selected.length > 0) {
              dispatch({ type: "CLEAR_SELECTION" });
              return;
            }
            requestClose();
            return;
          }
          // NEO-308 — the heading (and the overlay) are parked-focus targets
          // outside the tabbable list: Shift+Tab from one of them would
          // otherwise walk out of the dialog, since nothing focusable precedes
          // the heading.
          // NEO-472 — named, not "anything off the list": a box the jump
          // focused (tabIndex -1) is off the list too, and Shift+Tab from it
          // belongs to the browser (the control just above it), not the footer.
          trapTab(e, overlayRef.current, {
            isParked: (active) =>
              active === overlayRef.current || active === headingRef.current,
          });
        },
      }}
      panelProps={{ onClick: (e) => e.stopPropagation() }}
      beside={
        /* NEO-220 — a SIBLING of the overlay, not a child of it: this overlay
           closes on backdrop click, and a confirm nested inside it would hand
           its own backdrop click straight to the thing it is protecting. */
        discardOpen && (
          <ConfirmDialog
            title={`Discard ${plural(totalChanges, "pending move")}?`}
            description="Closing puts every parallel back where it was. Nothing has been saved yet."
            confirmLabel={`Discard ${plural(totalChanges, "pending move")}`}
            // Nothing is written on this path, so there is no in-flight window.
            busyLabel={`Discard ${plural(totalChanges, "pending move")}`}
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
        {/* Header */}
        <div
          className={`border-b border-rule-strong flex flex-col items-stretch gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4 ${
            embedded ? "pb-3" : "px-6 py-4"
          }`}
        >
          <div className="min-w-0 flex-1">
            <h2
              id="parallel-grouping-heading"
              ref={headingRef}
              // NEO-308 — the parked-focus target (see `headingRef`), so it
              // needs a visible ring of its own (WCAG 2.4.7) in the popup. Inline in
              // the wizard it takes focus on step arrival, so it draws none.
              tabIndex={-1}
              className={`${embedded ? "text-lg w-fit" : "text-xl"} font-semibold text-ink rounded-sm focus-outline`}
            >
              Group Parallels
            </h2>
            <p className="text-sm text-ink-3 mt-1">
              Drag inserts under a parent to make them parallels. Drag
              parallels back to "Top-level" to demote them.
            </p>
          </div>
          {hasSuggestions && (
            <NeonButton
              variant="secondary"
              onClick={() => dispatch({ type: "ACCEPT_ALL_SUGGESTIONS" })}
              className="max-sm:w-full max-sm:min-h-11 sm:shrink-0"
            >
              Accept all suggestions ({suggestionCount})
            </NeonButton>
          )}
        </div>

        {/* NEO-472 — the filter, above both panes and outside the body's
            scroll, so it stays put on a phone too. */}
        <div className={`pt-4 flex flex-wrap items-center gap-x-3 gap-y-1 ${embedded ? "" : "px-6"}`}>
          <div className="relative w-full max-w-sm">
            <Input
              bare
              ref={filterRef}
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              // Escape clears the filter first (the reflex every search box
              // has trained), and is stopped so it never reaches the dialog,
              // where it means "close". An empty filter's Escape is ignored
              // there anyway: Escape in a text field is a local key (D8).
              onKeyDown={(e) => {
                if (e.key !== "Escape" || filter.length === 0) return;
                e.preventDefault();
                e.stopPropagation();
                setFilter("");
              }}
              placeholder="Filter inserts, like Prismatic Green"
              aria-label="Filter inserts"
              className="w-full pl-2.5 pr-8 py-1.5 text-sm"
            />
            {filter.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFilter("");
                  filterRef.current?.focus();
                }}
                aria-label="Clear the insert filter"
                // 28px to see; below `sm` an invisible 8px skirt makes the
                // hit area 44px for a thumb.
                className="absolute right-0.5 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded text-ink-3 hover:text-ink hover:bg-hover-raised focus-outline after:absolute after:-inset-2 after:content-[''] sm:after:hidden"
              >
                <span aria-hidden="true">×</span>
              </button>
            )}
          </div>
          {/* The count on screen follows each keystroke; it is not a live
              region. The status beside it is always mounted and carries
              the same words once typing pauses (see filterCountText). */}
          <span
            data-filter-count
            aria-hidden={filterCountText ? undefined : true}
            className="text-xs text-ink-3 tabular-nums"
          >
            {filterCountText}
          </span>
          <span role="status" data-filter-announce className="sr-only">
            {announcedFilterCount}
          </span>
          {/* Out here, not in the right pane's scroller, so it never
              scrolls away and both panes start level. The label wraps the
              switch, so it names it with no id. */}
          <label className="flex min-h-11 cursor-pointer items-center gap-3 md:ml-auto">
            <Switch
              checked={showSelectedBoxes}
              onCheckedChange={setShowSelectedBoxes}
              aria-describedby={showSelectedBoxesHintId}
            />
            <span className="text-sm font-medium text-ink-2 break-words">
              Show boxes for selected inserts
            </span>
          </label>
          {/* Outside the label, so it describes the switch without joining
              its name. */}
          <span id={showSelectedBoxesHintId} className="sr-only">
            When off, each selected insert's own box is hidden.
          </span>
        </div>

        {/* Body. NEO-472: on a phone it is the one scroller and the panes
            stack, as before; from `md` up it holds still and each pane
            scrolls on its own. It still carries `data-grouping-body`. */}
        <div
          ref={bodyRefCallback}
          // A Tab stop only while it scrolls (a phone): see useOverflowing.
          // The house scroller pattern (PublicCover): a group, named while
          // it is a stop, so a screen reader says what the stop is.
          role="group"
          aria-label={bodyOverflows ? "Inserts and their parallels" : undefined}
          tabIndex={bodyOverflows ? 0 : undefined}
          className={`flex-1 min-h-0 overflow-y-auto py-4 md:overflow-hidden md:flex md:flex-col focus-outline focus-visible:-outline-offset-2 ${embedded ? "" : "px-6"}`}
          data-grouping-body
        >
          {isLoading ? (
            <ModalSkeleton />
          ) : (
            // dnd-kit autoscroll: on by default. It scrolls the scrollable
            // ancestors of the droppable under the pointer (the dragged row's
            // own while over none), so a drag from the left pane scrolls the
            // right pane as it nears that pane's top or bottom edge. Both
            // panes are plain `overflow-y: auto` boxes, which is what its
            // ancestor walk looks for (the body is `overflow: hidden` from
            // `md` up, so it is not one). A box's measured rectangle tracks
            // its own pane's scroll (dnd-kit's Rect), so a drop after the
            // right pane has scrolled still lands on the box under the
            // pointer. `canScroll` (NEO-685) keeps a pane still while the
            // pointer is over the other pane: dnd-kit tests only the y.
            // `grid-rows-1` is minmax(0, 1fr): the row is held to
            // the body's height, so the panes scroll instead of growing.
            <DndContext
              sensors={sensors}
              collisionDetection={keyboardAwareCollision}
              autoScroll={autoScrollOptions}
              onDragStart={handleDragStart}
              onDragMove={handleDragMove}
              onDragEnd={handleDragEnd}
              onDragCancel={handleDragCancel}
            >
              <div className="space-y-4 md:space-y-0 md:grid md:grid-cols-2 md:grid-rows-1 md:gap-6 md:flex-1 md:min-h-0">
                {/* Left pane: Top-level / Ungrouped pool. The padding keeps
                    focus outlines clear of the pane's clipping edge. */}
                <section
                  ref={setLeftScroller}
                  aria-label="Inserts"
                  // A named region is the scroller axe asks to be focusable
                  // (scrollable-region-focusable); it stays a region because
                  // that is what it is, and only while it scrolls.
                  // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling region must be reachable by keyboard
                  tabIndex={leftOverflows ? 0 : undefined}
                  className="md:min-h-0 md:overflow-y-auto md:p-1.5 rounded-lg focus-outline focus-visible:-outline-offset-2"
                >
                <DropZone
                  id="drop-ungrouped"
                  title="Top-level inserts"
                  subtitle={
                    selectedCount > 0
                      ? topLevelHint
                      : "Demoted parallels appear here. They become inserts on Save."
                  }
                  isClickTarget={selectedCount > 0}
                  onClick={() => handleZoneClick({ kind: "ungrouped" })}
                  emptyText={
                    isFiltering
                      ? `No inserts match "${deferredFilter.trim()}"`
                      : "(no top-level inserts)"
                  }
                >
                  {visibleTopRows.map((info) => {
                    const isFixedParent =
                      info.originalKind === "insert" &&
                      info.originalHadParallels;
                    // NEO-300: a row holding parallels in this session is a
                    // parent too, for as long as it holds them — see MOVE.
                    const isParentNow = parentsWithChildren.has(info._id);
                    const isMovable = !isFixedParent && !isParentNow;
                    return renderRow(info, isMovable, false, !isMovable);
                  })}
                </DropZone>
                </section>

                {/* Right pane: per-insert "Parallels of X" boxes, in the
                    same order as the rows on the left. */}
                <section
                  ref={setRightScroller}
                  aria-label="Parallels by insert"
                  // A named region is the scroller axe asks to be focusable
                  // (scrollable-region-focusable); it stays a region because
                  // that is what it is, and only while it scrolls.
                  // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling region must be reachable by keyboard
                  tabIndex={rightOverflows ? 0 : undefined}
                  className="space-y-4 md:min-h-0 md:overflow-y-auto md:p-1.5 rounded-lg focus-outline focus-visible:-outline-offset-2"
                >
                {shownParentRows.length === 0 && (isFiltering || selectedCount > 0) && (
                  <p className="text-xs text-ink-3 italic py-1 break-words">
                    {isFiltering
                      ? `No parallels to show for "${deferredFilter.trim()}"`
                      : 'Every box here belongs to a selected insert. Turn on "Show boxes for selected inserts" to see them.'}
                  </p>
                )}
                {shownParentRows.map((parent) => {
                  const children = childrenByParent.get(parent._id) ?? [];
                  const hasYellow = children.some((c) =>
                    state.suggested.has(c._id),
                  );
                  const isOwnRowMoving = movingSet.has(parent._id);
                  return (
                    <DropZone
                      key={parent._id}
                      id={`drop-insert-${parent._id}`}
                      title={`Parallels of "${parent.value}"`}
                      subtitle={
                        selectedCount === 0
                          ? children.length === 0
                            ? "drop here"
                            : `${children.length} parallel${children.length === 1 ? "" : "s"}`
                          : selectedSet.has(parent._id)
                            ? ownBoxHint
                            : boxHint
                      }
                      isClickTarget={
                        selectedCount > 0 && !selectedSet.has(parent._id)
                      }
                      refusesDrop={isOwnRowMoving}
                      onClick={() =>
                        handleZoneClick({
                          kind: "child",
                          parentId: parent._id,
                        })
                      }
                      compactWhenEmpty
                      boxFor={parent._id}
                      flash={jumpedTo === parent._id}
                      highlight={hasYellow}
                      outlineWhenTarget
                    >
                      {children.map((info) =>
                        renderRow(info, true, true, false),
                      )}
                    </DropZone>
                  );
                })}
                </section>
              </div>

              <DragOverlay>
                {activeDragValue &&
                  (dragCount > 1 ? (
                    // NEO-300 — several rows ride on one drag: a small stack
                    // of cards, the grabbed row on top and the count on its
                    // corner. Static offsets, no animation.
                    <div className="relative">
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 translate-x-2 translate-y-2 rotate-[1.5deg] rounded-lg border border-neon-blue-text/35 bg-raised"
                      />
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 translate-x-1 translate-y-1 rotate-[0.75deg] rounded-lg border border-neon-blue-text/60 bg-raised"
                      />
                      <div className="relative px-3 py-2 rounded-lg border bg-raised border-selection ring-2 ring-selection shadow-lg text-sm font-medium flex items-center gap-3">
                        <span className="text-ink-2 break-words flex-1">
                          {activeDragValue}
                        </span>
                        <span className="shrink-0 rounded-full bg-neon-blue px-2 py-0.5 text-[11px] font-bold leading-4 text-on-neon-blue tabular-nums">
                          {dragCount} rows
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="px-3 py-2 rounded-lg border bg-raised border-selection ring-2 ring-selection shadow-lg text-sm font-medium">
                      <span className="text-ink-2">{activeDragValue}</span>
                    </div>
                  ))}
              </DragOverlay>
            </DndContext>
          )}
        </div>

        {/* Footer */}
        <div
          className={`flex flex-wrap items-center justify-between gap-3 ${
            embedded ? "pt-3" : "px-6 py-4 border-t border-rule-strong"
          }`}
        >
          {/* The counts keep their own element: a Maestro flow reads
              "0 promotions, 1 demotion, 1 re-parented" off exactly this. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
          <div className="text-xs text-ink-3">
            {error ? (
              // role="alert": the operator pressed Save and is watching the
              // button, so a refusal has to be announced, not just painted.
              <span role="alert" className="text-notice-danger-ink">
                {error}
              </span>
            ) : totalChanges > 0 ? (
              <>
                {diff.promotions.length} promotion
                {diff.promotions.length === 1 ? "" : "s"},{" "}
                {diff.demotions.length} demotion
                {diff.demotions.length === 1 ? "" : "s"}
                {diff.reparentings.length > 0
                  ? `, ${diff.reparentings.length} re-parented`
                  : ""}
              </>
            ) : (
              <span className="text-ink-3">No changes yet</span>
            )}
          </div>
          {/* NEO-854 — what a save left separate: its own element, so the
              pending-changes count above is never replaced by it. Always
              mounted, so it is announced when it fills; gone on the
              operator's first new move (touched), a save, or close. */}
          <div
            role="status"
            data-skipped-note
            className={skipNote !== null && state.touched.size === 0 ? "text-xs text-ink-2" : "sr-only"}
          >
            {skipNote !== null && state.touched.size === 0 ? skipNote : ""}
          </div>
          {/* NEO-854 — while the first suggest pass is still waiting on the
              card counts: why Save is held (a wizard host says so beside Next). Back, Cancel and moves stay live. */}
          {checking && !isLoading && !renderFooter && (
            <span id={checkingReasonId} className="text-xs text-ink-3">
              {CHECKING_REASON}
            </span>
          )}
          {/* NEO-300 — the selection count, in the footer because the footer
              never scrolls away and never moves the rows above it. The
              status region is always mounted so each change is announced;
              Clear sits outside it so it is not read out as part of the
              count. */}
          <div className="flex items-center gap-2 text-xs">
            <span
              role="status"
              data-selection-count
              className={
                selectedCount > 0
                  ? "rounded-full border border-neon-blue-text/60 bg-neon-blue/10 px-2.5 py-0.5 font-semibold text-neon-blue-text tabular-nums"
                  : "sr-only"
              }
            >
              {selectedCount === 0
                ? ""
                : hiddenSelectedCount > 0
                  ? `${selectedCount} selected (${hiddenSelectedCount} hidden by the filter)`
                  : `${selectedCount} selected`}
            </span>
            {/* NEO-854 (a11y) — says when suggestions were added or withdrawn
                after the dialog was on screen. Always mounted so a change is
                announced; empty (silent) on the first paint and whenever a
                pass changed nothing. */}
            <span role="status" data-suggestion-change className="sr-only">
              {state.change?.announce ? suggestionChangeText(state.change) : ""}
            </span>
            {selectedCount > 0 && (
              <button
                type="button"
                aria-label="Clear selection"
                onClick={() => {
                  dispatch({ type: "CLEAR_SELECTION" });
                  // The button goes with the selection; keep focus inside
                  // the dialog, where Escape and Tab still work.
                  headingRef.current?.focus();
                }}
                className="rounded-sm px-1 text-ink-2 underline underline-offset-2 hover:text-ink focus-outline"
              >
                Clear
              </button>
            )}
          </div>
          </div>
          {renderFooter ? (
            // NEO-681 — the host's own buttons, on a row of their own under
            // the counts and the refusal above.
            <div className="basis-full">
              <DialogFooterSlot
                render={renderFooter}
                actions={{
                  confirm: () => void handleConfirm(),
                  cancel: requestClose,
                  canConfirm: !(isLoading || totalChanges === 0),
                  confirmLabel: saveLabel,
                  busy: confirming,
                  checking,
                }}
              />
            </div>
          ) : (
          <div className="flex gap-3">
            <NeonButton variant="negative" onClick={requestClose} disabled={confirming}>
              Cancel
            </NeonButton>
            <NeonButton
              ref={saveRef}
              onClick={handleConfirm}
              // In flight: aria-disabled, not `disabled` — see confirmingRef.
              // The not-actionable states (loading, nothing to save) keep
              // native `disabled`; focus is never on Save when they begin.
              // NEO-854: held the same way until the first suggest pass is done.
              aria-disabled={confirming || checking || undefined}
              aria-describedby={checking && !isLoading && !renderFooter ? checkingReasonId : undefined}
              disabled={isLoading || totalChanges === 0}
            >
              {saveLabel}
            </NeonButton>
          </div>
          )}
        </div>
    </DialogFrame>
  );
}
