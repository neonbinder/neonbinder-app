import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  useSensor,
  useSensors,
  MouseSensor,
  TouchSensor,
  KeyboardSensor,
  useDroppable,
  type Active,
  type Announcements,
  type DragStartEvent,
  type DragEndEvent,
  type Over,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import NeonButton from "../modules/NeonButton";
import { cardsText } from "../SetUp/FetchLedger";
import { ConfirmDialog } from "../modules/confirm-dialog";
import DialogFrame, {
  DialogFooterSlot,
  trapTab,
  type DialogPresentation,
  type RenderDialogFooter,
} from "../modules/DialogFrame";
import { useFieldTestClass } from "@/src/hooks/useFieldTestClass";
import { keyboardAwareCollision } from "@/lib/dnd/keyboard-aware-collision";
import { countReconciliationEdits } from "./reconciliation-edits";
import { Input } from "../primitives/Input";
import { Checkbox } from "../primitives/Checkbox";
import { ChoiceList, type Choice } from "./SetShapeDialog";
import type { Id } from "../../convex/_generated/dataModel";
import { isEditableTarget } from "../../lib/dom/is-editable-target";
import HeldElsewhereNote from "./HeldElsewhereNote";
import { heldIdSets, type HeldRow } from "./held-elsewhere";
import {
  duplicateNames,
  itemLabel,
  nameKey,
  itemLabelParts,
  sharedTitleLabels,
} from "./marketplace-item-label";
import {
  RENAME_TIP,
  TITLE_CLASH_ROW_LINE,
  readyTitleClashes,
  titleClashMessage,
  titleClashSignature,
  type ClashExistingRow,
} from "./ready-title-clashes";
import { MAX_SELECTOR_VALUE_LENGTH } from "../../convex/selectorSyncMatch";
import { useConvex } from "convex/react";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import { activateOnEnter } from "@/lib/dom/activate-on-enter";
import {
  LiveLine,
  RunGlyph,
  SleeveStrip,
  type RunLineKind,
} from "../modules/RunLedger";
import {
  checkKey,
  useBaseMatchProbe,
  type BaseMatchClient,
  type RowCheck,
} from "./base-match-probe";
import { BASE_MATCH_COPY } from "@/lib/cards/base-match";
import { useMediaQuery } from "@/src/hooks/useMediaQuery";
import { PICKS_BAR_HEIGHT_VAR, usePublishedHeight } from "@/src/hooks/usePublishedHeight";
import { PAUSE_NOTICE_COPY, sideLabel } from "@/lib/marketplace/pause-notice";
import { unaskedSideCopy, unaskedSideName } from "@/lib/marketplace/unasked-side";
import { WaitingOnMarketplaceRun } from "../modules/WaitingOnMarketplace";
import {
  MARKETPLACE_SOURCES,
  SOURCES_WITH_CHECKLIST,
  SOURCE_KEYS,
  picksMakeSet,
  type Picks,
  SOURCE_TOKEN,
  bySource,
  isMarketplaceSource,
  linksOf,
  reconcileSources,
  reconciliationReducer,
  type BySource,
  type ItemMetadata,
  type MarketplaceSourceKey,
  type PlatformItem,
  type ReadySet,
  type ReconciliationState,
  type SourceDescriptor,
  type SourceKey,
  type SourceTone,
  type SourcedItem,
  defaultTitleOf,
  soloKeysFor,
} from "./reconciliation-sources";

// ===== TYPES =====

// NEO-496 (C1a): the sets, their per-source links and the reducer live in
// `reconciliation-sources.ts`; these re-exports keep every importer's path.
export type { PlatformItem, ItemMetadata, ReadySet };
export { reconciliationReducer };

export type MatchedPair = {
  displayName: string;
  bsc: PlatformItem;
  sl: PlatformItem;
  confidence: number;
};

/**
 * NEO-137: a ranked SL candidate for a BSC row that ended up unmatched.
 * `alreadyMatched` means an auto-matched pair already claimed this SL set —
 * confirming it is what creates the M-NB-rows-to-1-marketplace-set mapping.
 */
export type SlCandidateGroup = {
  bsc: PlatformItem;
  candidates: Array<{
    sl: PlatformItem;
    confidence: number;
    alreadyMatched: boolean;
  }>;
};

export type ReconciledResult = {
  items: Array<{
    /**
     * NEO-211 (plan E): present when this item came from an existing NB row.
     * The store treats it as the tier-0 match, so a title changed in this dialog
     * renames that row rather than replacing it.
     */
    existingId?: Id<"selectorOptions">;
    value: string;
    // Arrays, not single ids: a set maps to 0-N per side. The mutation has
    // accepted `string | string[]` all along and allocates one slot per
    // element on insert — it was only this modal that could not express it.
    platformData: {
      bsc?: string[];
      sportlots?: string[];
    };
    // Marketplace display name per id, so each slot gets a meaningful label.
    // With several sets on a side, "which one is this" is otherwise unanswerable.
    // An array of `{ id, label }`, never a record keyed by id: a marketplace
    // id is external text and the Convex client throws on a non-ASCII object
    // key before the request leaves the browser (NEO-625).
    platformLabels?: {
      bsc?: { id: string; label: string }[];
      sportlots?: { id: string; label: string }[];
    };
    metadata?: ItemMetadata;
    /**
     * NEO-325 — the operator made this set with "Make its own set". The store
     * matches it by identity only and otherwise inserts it; see
     * `ReadySet.ownSet`. Absent on every other set. NEO-496: also on a new
     * set that holds checklist sections and no marketplace id.
     */
    identityOnly?: true;
    /**
     * NEO-496 — the checklist sections this set links, by key. ABSENT means
     * "leave the row's links as they are"; present REPLACES them ([] clears).
     * Sent for a new set that holds any, and for a saved row only when its
     * links changed here and were known to begin with.
     */
    checklistSectionKeys?: string[];
    /**
     * NEO-729 — where the operator filed this still-unsaved set, when the
     * caller passed `insertPlacement`: as a NEW insert, or into one of the
     * existing inserts with no BSC link. Absent means "a parallel", the
     * dialog's own level. Dialog state only; the caller does the move.
     */
    placement?: Placement;
  }>;
};

/** NEO-729 — see `ReconciledResult.items[].placement`. */
export type Placement =
  | { kind: "newInsert" }
  | { kind: "joinInsert"; insertId: Id<"selectorOptions"> };

/**
 * NEO-729 — what the placement control offers: the set's Insert type and the
 * inserts under it that carry no BSC link (the only ones a set can join).
 */
export type InsertPlacementOptions = {
  insertTypeId: Id<"selectorOptions">;
  inserts: Array<{ id: Id<"selectorOptions">; title: string }>;
};

/**
 * NEO-496 (C1b) — what a checklist section was auto-matched to, as
 * `fetchRawOptions` reports it: a saved sibling row, an auto-matched
 * marketplace pair (by both ids), or one unmatched marketplace item.
 */
export type ChecklistTarget =
  | { kind: "row"; rowId: Id<"selectorOptions"> }
  | { kind: "pair"; bsc: string; sportlots: string }
  | { kind: "item"; side: "bsc" | "sportlots"; platformValue: string };

/** A checklist section as the dialog lists it. */
export type ReconcileChecklistSection = {
  sectionKey: string;
  name: string;
  rowCount?: number;
  kind: "base" | "base-subset" | "base-child" | "other";
  parent?: string;
};

/**
 * NEO-496 (C1b) — the set's uploaded publisher checklist as a source. Absent:
 * the dialog is exactly the two-marketplace dialog it always was.
 */
export type ReconcileChecklist = {
  /** Every section not linked to any row in the set, file order. */
  sections: ReconcileChecklistSection[];
  /** Server-side auto-matches. Several sections may match one target. */
  matches: Array<{
    sectionKey: string;
    target: ChecklistTarget;
    confidence: number;
  }>;
  /**
   * Which sections the column lists before "Show all checklist sections":
   * `base-child` for the Parallels dialog (the Base's coloured runs),
   * `other` for an Inserts dialog, `all` for a type with no kind.
   */
  scope: "base-child" | "other" | "all";
  /**
   * The sections each saved row already links (rows with none are left out).
   * ABSENT means the links are unknown: no section may join a saved row and
   * no saved row's links are ever sent, so nothing can be lost.
   */
  rowLinks?: Array<{
    rowId: Id<"selectorOptions">;
    sections: Array<{ sectionKey: string; name: string; rowCount?: number }>;
  }>;
};

// ===== PROPS =====

/** The no-sides default, one array for the dialog's life (a fresh `[]` per
 *  render would re-run every memo keyed on it). */
const NO_SIDES: readonly string[] = [];
const NO_HIDDEN: readonly SourceKey[] = [];
/** Room kept between a focused row and the sticky picks bar below it, px. */
const BAR_GAP_PX = 8;

type ReconciliationModalProps = {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (result: ReconciledResult) => Promise<void>;
  level: string;
  // Optional override for the heading label. When provided, replaces the
  // default level-derived noun (e.g. caller passes "Inserts" to display
  // "Reconcile Inserts" instead of the generic "Reconcile Variants").
  levelLabel?: string;
  initialData: {
    autoMatched: MatchedPair[];
    unmatchedBsc: PlatformItem[];
    unmatchedSl: PlatformItem[];
    /** NEO-137 — ranked SL candidates per unmatched BSC row. Optional so
     *  callers that do not pass it behave exactly as before. */
    slCandidates?: SlCandidateGroup[];
  };
  showMetadata?: boolean;
  setName?: string;
  manufacturer?: string;
  // Additional SL-side starts-with prefixes used to narrow the unmatched SL
  // list (e.g., the Base variant's SL anchor name). Merged with the
  // set-name-derived defaults.
  extraSlPrefixes?: string[];
  /**
   * Marketplace ids NB rows elsewhere in the set already hold. Hidden from
   * Pending and, since NEO-312, held out of the auto-match seeding exactly like
   * `heldElsewhere` (less any id this sync's own `existingRows` carry), but
   * not named in a note.
   */
  usedSlPlatformValues?: string[];
  usedBscPlatformValues?: string[];
  /**
   * NEO-300 — NB rows OUTSIDE this sync's own level that already hold some of
   * the fetched marketplace ids (for Sync Inserts: the parallels Group
   * Parallels moved under an insert). Their ids are neither seeded Ready from
   * an auto-match nor offered in Pending, and the header says how many were
   * left alone, with a disclosure naming them. Only rows the fetch actually
   * returned belong here — the caller filters with `heldRowsReturnedBy`.
   *
   * Like `used*PlatformValues`, this also stops the auto-match seeding: that
   * seeding is what re-created every grouped parallel as a top-level insert.
   * Unlike them, the held rows are named in the header.
   */
  heldElsewhere?: {
    rows: HeldRow[];
    summary: string;
    toggleLabel: string;
  };
  /**
   * NEO-305 — the same hold, for ids another SET in the brand already holds
   * (a SportLots-derived "Bowman Blue" whose Base carries the id Bowman's
   * Parallels sync fetches again). Held exactly like `heldElsewhere` — not
   * offered, not auto-matched — and named in a note of its own, so the
   * grouped-parallels note keeps its wording and its count.
   */
  heldInBrand?: {
    rows: HeldRow[];
    summary: string;
    toggleLabel: string;
  };
  // Previously-saved insert rows for this variantType. Used to seed the
  // modal's matched / keptBsc / keptSl sections so re-running a sync
  // preserves prior reconciliation work instead of starting fresh.
  /**
   * NEO-211: a failure from the caller's own save, shown IN the dialog.
   *
   * `onConfirm` rejecting used to be an unhandled promise rejection: this
   * component's `handleConfirm` has a `finally` that clears `confirming` but no
   * `catch`, so the dialog simply sat there after "Save 76 sets" with no error
   * and no explanation. The caller now catches and hands the reason back here,
   * where the operator can read it and press Save again — the dialog stays open
   * deliberately, because closing it would throw away the whole reconciliation
   * they just did.
   */
  saveError?: string | null;
  /**
   * NEO-325 — `fetchRawOptions`' `twinIds`: ids whose name another id on the
   * same side shares in the marketplace's FULL list. An item listed here
   * always wears its `(#id)`, even when its namesake is not in this dialog
   * (the Base's own SportLots set is dropped from the list by id).
   */
  twinIds?: { bsc: readonly string[]; sportlots: readonly string[] };
  /**
   * NEO-325 — one sentence for the header when twins are why this dialog
   * opened (a one-sided fetch the form would otherwise have stored).
   */
  twinNotice?: string;
  /**
   * NEO-325 — where the Ready sets will be saved, as the operator reads it
   * ("2024 Topps Chrome › Inserts"). A title that clashes with a set already
   * saved there names this rather than "here". Optional: without it the
   * sentence says "here".
   */
  parentPath?: string;
  /**
   * NEO-325 — open with the SportLots prefix filter OFF. For a dialog opened
   * in place of a one-sided store: that store would have written every
   * fetched SportLots set, so hiding the ones outside the set's prefix would
   * hide work the operator is now answering for.
   */
  showAllSlInitially?: boolean;
  /**
   * NEO-325 (Jason, 2026-10-09) — check every pending set against the saved
   * Base of this variant type. Passed only for the variant type whose NB role
   * is `parallel` (VariantForm); never for Inserts. Each pending set is
   * probed on its marketplace and judged by `lib/cards/base-match.ts`: one
   * whose card count and first card agree with the Base stays listed, one
   * that disagrees is set aside behind "Show N that don't match the Base",
   * with the reason on its row. Nothing is stored; the verdicts die with the
   * dialog. Without it, the dialog is exactly what it was.
   */
  baseCheck?: { variantTypeId: Id<"selectorOptions"> };
  /** NEO-496 (C1b) — the set's checklist, a third column. See the type. */
  checklist?: ReconcileChecklist;
  /**
   * NEO-287 — slot sides (`"bsc"` / `"sportlots"`) the operator has paused,
   * from the fetch result's `pausedSides`, as Map Base Set gets them. A
   * paused side was never asked, so its column says so in place of the
   * search box, the toggles and "Nothing pending".
   */
  pausedSides?: readonly string[];
  /**
   * Slot sides the fetch never asked (the result's `skippedSides`: no
   * marketplace id on the set's path, or paused). A skipped column says it
   * wasn't asked in place of its search, toggles, list and "Nothing pending";
   * a paused one keeps the pause sentence instead.
   */
  skippedSides?: readonly string[];
  /**
   * Pending columns left off the page (Jason, 2026-11-26: "with SL paused that
   * column can hide right now"; temporary). Nothing in a hidden column is
   * dropped; it is only not drawn. The caller decides, from the pause switch.
   */
  hiddenSources?: readonly SourceKey[];
  /**
   * NEO-681 — `"embedded"` shows this inline in a wizard step instead of as a
   * popup: no scrim, no Tab trap, no Escape, no focus grab or restore.
   * Default `"modal"`.
   */
  presentation?: DialogPresentation;
  /**
   * NEO-729 — when passed, every unsaved Ready set offers where it is filed:
   * a parallel (the default), a new insert, or an existing insert with no BSC
   * link. Absent (the demo, every other caller) shows nothing and changes
   * nothing.
   */
  insertPlacement?: InsertPlacementOptions;
  /**
   * NEO-729 (Jason, 2026-12-04) — how many cards each item has, so every row
   * and Ready chip can show it: `"bsc:<id>"` / `"sportlots:<id>"` for a
   * marketplace set (its platform id); a checklist section's own `rowCount`
   * is read from `checklist`. Passed only by the wizard. Absent, no count is
   * drawn anywhere. An item with no entry draws nothing.
   */
  cardCounts?: ReadonlyMap<string, number>;
  /**
   * NEO-681 (Jason, 2026-11-26) — open with "Show all checklist sections"
   * already ticked, so a wizard step lists every pending section. Default off:
   * the production dialog keeps its filter.
   */
  showAllChecklistInitially?: boolean;
  /**
   * NEO-724 (Jason, 2026-12-03) — inline in a wizard, open with the Ready section unfolded,
   * so the sets a build just stored are listed for editing. Default off: NEO-716 folds Ready.
   */
  readyInitiallyOpen?: boolean;
  /**
   * NEO-681 — a host that owns the buttons (a wizard's Back / Next) draws them
   * here, in place of this dialog's own Cancel and Save. The save error and
   * the title-clash status beside them stay. What confirm and cancel do is
   * unchanged.
   */
  renderFooter?: RenderDialogFooter;
  existingRows?: Array<{
    /** The row's own `_id` — see `ReadySet.existingId`. Optional so callers
     *  that predate NEO-211 (and the tests that construct rows by hand) keep
     *  working; without it a title edit is still delete-and-insert. */
    existingId?: Id<"selectorOptions">;
    value: string;
    platformData: { bsc?: string | string[]; sportlots?: string | string[] };
    metadata?: ItemMetadata;
  }>;
};

/**
 * NEO-496 — why a checklist section cannot join a saved set whose checklist
 * links did not load (`ReadySet.checklistLinksUnknown`). Said beside the set
 * and in the drag announcements.
 */
export function checklistRefusal(setLabel: string): string {
  return `Checklist sections can't join ${setLabel} here: its saved sections didn't load. Close and sync again to try.`;
}

/** Same members, any order. */
function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const have = new Set(a);
  return b.every((key) => have.has(key));
}

/** "1 set change" / "2 set changes". */
function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

// ===== DRAGGABLE ITEM =====

// Text input with an inline "×" clear button that appears once the user
// has typed. Clicking it (or pressing Enter on it via keyboard) clears the
// value and returns focus to the input. Used for both BSC and SL filters.
function FilterInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  inputRef: externalRef,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  ariaLabel: string;
  /** NEO-300: lets the column's "Keep all" put focus back here once the list
   *  it emptied (and the button with it) is gone. */
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const ownRef = React.useRef<HTMLInputElement | null>(null);
  const inputRef = externalRef ?? ownRef;
  // Unique per-instance class so Maestro inputText targets THIS filter rather
  // than the first filter input on screen (multiple FilterInputs share a
  // className; see useFieldTestClass).
  const fieldClass = useFieldTestClass();
  const clear = () => {
    onChange("");
    inputRef.current?.focus();
  };
  return (
    <div className="relative mb-2">
      <Input
        bare
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        // NEO-220 (D8): Escape clears the filter — the same thing the "×"
        // does, and the reflex every search box on the web has trained.
        // Stopped here so it never reaches the dialog root, where Escape now
        // means "throw this reconciliation away".
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          if (value.length > 0) clear();
        }}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className={`${fieldClass()} w-full pl-2.5 pr-7 py-1.5 text-xs`}
      />
      {value.length > 0 && (
        <button
          type="button"
          onClick={clear}
          aria-label={`Clear ${ariaLabel.toLowerCase()}`}
          className="absolute right-0.5 top-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center rounded text-ink-3 hover:text-ink hover:bg-hover-raised focus-outline"
        >
          <span aria-hidden="true">×</span>
        </button>
      )}
    </div>
  );
}

/** Names that more than one distinct item carries, per source (NEO-325). */
type SourceDups = BySource<ReadonlySet<string>>;

/**
 * NEO-734 (Jason, 2026-12-05: "every column should be in alphabetical order in
 * these screens") — a column's rows in alphabetical order by their visible
 * label: case-insensitive, numbers as numbers, ties in the order given.
 * Display only: the reducer's lists keep their order.
 */
function alphabetical<T>(rows: readonly T[], labelOf: (row: T) => string): T[] {
  return rows
    .map((row, index) => ({ row, index, label: labelOf(row) }))
    .sort(
      (a, b) =>
        a.label.localeCompare(b.label, undefined, {
          sensitivity: "base",
          numeric: true,
        }) || a.index - b.index,
    )
    .map(({ row }) => row);
}

/** An item's accessible name, with its id when its source shares the name. */
const sourceItemLabel = (
  item: PlatformItem,
  source: SourceKey,
  dups: SourceDups,
) => itemLabel(item, source, dups[source]);

/**
 * Each tone's classes, written out for Tailwind. `badge` is a pending row's
 * tag and a Ready set's chip; `heading` the column heading and its checkbox
 * tick; `idSuffix` a twin's `(#id)` beside its name — normal weight, a size
 * down, in the badge hue at 80% (still 4.5:1+ on the row's gray-800), so
 * "(#12345)" reads as belonging to the badge beside it without competing with
 * the name. Unique names get no suffix.
 */
const TONE_CLASSES: Record<
  SourceTone,
  { badge: string; heading: string; idSuffix: string }
> = {
  blue: {
    badge: "bg-notice-info-bg text-notice-info-ink border-notice-info-rule",
    heading: "text-neon-blue-text",
    idSuffix: "text-[11px] font-normal tabular-nums text-notice-info-ink",
  },
  purple: {
    badge: "bg-neon-purple/15 text-neon-purple-text border-neon-purple/60",
    heading: "text-neon-purple-text",
    idSuffix: "text-[11px] font-normal tabular-nums text-neon-purple-text",
  },
  // NEO-496 — the checklist: the Print Shop's teal, the printed sheet.
  teal: {
    badge: "bg-neon-teal/15 text-neon-teal-text border-neon-teal/60",
    heading: "text-neon-teal-text",
    idSuffix: "text-[11px] font-normal tabular-nums text-neon-teal-text",
  },
};

/**
 * dnd ids for marketplace items: `${side}-${platformValue}` for a Pending row,
 * and the same behind `mapped-` for a row in the "already mapped" reveal.
 *
 * The prefix is not decoration. DETACH and DISBAND return an item to Pending
 * even while another Ready set still maps it, so with the reveal on, the same
 * marketplace id can be a Pending row AND a mapped row at once — and dnd-kit
 * must never see one id registered twice. Both still resolve by platformValue.
 */
const MAPPED_DND_PREFIX = "mapped-";

/** An item's dnd id: `${token}-${platformValue}` (see `SOURCE_TOKEN`). */
const itemDndId = (source: SourceKey, platformValue: string) =>
  `${SOURCE_TOKEN[source]}-${platformValue}`;

/**
 * The source and item id a dnd item id names, or `null` for anything
 * else (a Ready set's `ready-<key>`). Sliced, never `replace`d: replace strips
 * the first occurrence anywhere, which corrupts a BSC slug containing it.
 */
function parseItemDndId(
  id: string,
): { source: SourceKey; platformValue: string } | null {
  const rest = id.startsWith(MAPPED_DND_PREFIX)
    ? id.slice(MAPPED_DND_PREFIX.length)
    : id;
  const source = SOURCE_KEYS.find((key) =>
    rest.startsWith(`${SOURCE_TOKEN[key]}-`),
  );
  if (!source) return null;
  return {
    source,
    platformValue: rest.slice(SOURCE_TOKEN[source].length + 1),
  };
}

/**
 * What a screen reader hears on every drag handle (dnd-kit's
 * aria-describedby). It describes the drag this dialog really has: the
 * KeyboardSensor is registered and `keyboardAwareCollision` lands keyboard
 * drops (NEO-300), so Space/Enter, the arrows and Space/Enter again do pair
 * and attach. A click on the handle selects instead, but that is pointer-only:
 * Enter on the handle starts a keyboard drag, never a click.
 */
const DRAG_INSTRUCTIONS =
  "Press Space or Enter to pick up this set. Use the arrow keys to move it onto a set from the other marketplace, or onto a Ready set above, then press Space or Enter to drop it. Press Escape to put it back.";

/** NEO-496 — the same, when a checklist column joins the marketplaces. */
const DRAG_INSTRUCTIONS_WITH_CHECKLIST =
  "Press Space or Enter to pick this up. Use the arrow keys to move it onto an item in another column, or onto a Ready set above, then press Space or Enter to drop it. Press Escape to put it back.";

/**
 * An item's visible name, with the id suffix when the name is shared
 * (NEO-325, styled `TONE_CLASSES[tone].idSuffix`). The suffix is real text,
 * separated by a real space, so it is part of the accessible name of whatever
 * control wraps it (WCAG 2.5.3 label in name).
 */
function ItemName({
  item,
  source,
  dups,
  suffixClassName,
}: {
  item: PlatformItem;
  source: SourceDescriptor;
  dups: SourceDups;
  suffixClassName?: string;
}) {
  const { name, suffix } = itemLabelParts(item, source.key, dups[source.key]);
  return (
    <>
      {name}
      {suffix && (
        <>
          {" "}
          <span className={suffixClassName ?? TONE_CLASSES[source.tone].idSuffix}>
            {suffix}
          </span>
        </>
      )}
    </>
  );
}

/** A pending row's place: its column, and its index among that column's "Make its own set" buttons. */
type ColumnPlace = { source: SourceKey; index: number };

/** What a click-off leaves alone: a marked pick target, or anything the user can operate. */
const PICK_KEEP_SELECTOR =
  '[data-pick-keep], button, a, input, textarea, select, label, summary, [role="button"], [role="checkbox"], [role="switch"], [role="tab"], [contenteditable="true"]';

function DraggableItem({
  id,
  name,
  source,
  isSelected,
  onClick,
  action,
  status,
  describedBy,
  count,
}: {
  id: string;
  /** The row's visible name — `<ItemName>`, so a twin carries its id. */
  name: React.ReactNode;
  /**
   * NEO-325 — the row's Base check: a glyph before the badge, and the same
   * state in words for a screen reader after the name, both inside the
   * handle so they are part of what the row is called.
   */
  status?: { kind: RunLineKind; srText: string };
  /** The source the row is from: its badge's words and colour. */
  source: SourceDescriptor;
  isSelected?: boolean;
  onClick?: (event: React.MouseEvent<HTMLElement>) => void;
  /**
   * NEO-300 — a control that lives INSIDE the row, on its right edge (today:
   * "Make its own set"). It is a SIBLING of the drag handle, never a child:
   * dnd-kit gives the handle role="button", and a button nested in a button
   * vanishes from the accessibility tree and would start a drag on press.
   */
  action?: React.ReactNode;
  /**
   * NEO-325 (a11y) — the id of a line that belongs to this row (the Base
   * check's reason under it), read as the handle's description ahead of
   * dnd-kit's own drag instructions, which it is merged with.
   */
  describedBy?: string;
  /**
   * NEO-729 — how many cards the item has, when the host knows (the wizard).
   * A quiet figure beside the row, a SIBLING of the handle so the handle's name
   * stays the row's name; the handle is described by it. Unknown draws nothing.
   */
  count?: number;
}) {
  const countId = useId();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  };

  // The column's own heading says which source this is, so a row shows no
  // badge; its accessible name still begins with the source ("BSC <name>").
  const platformLabel = source.badge;

  // NEO-716: the name always gets at least 9rem; in a column too narrow for that beside the
  // button, the row wraps and the button sits under the name (never a one-letter-wide name).
  // The row's whole box is the sortable node — so it is still the drop target
  // a pairing drag lands on, button area included — while only the handle
  // (badge + name) carries the drag listeners and the click-to-select.
  return (
    <div
      ref={setNodeRef}
      style={style}
      data-pick-keep=""
      className={`
 group flex flex-wrap items-center rounded-lg border
 text-sm font-medium transition-colors select-none
 ${isSelected
          ? "ring-2 ring-selection bg-neon-blue/10 border-selection"
          : "bg-raised border-control hover:border-ink-3"
        }
 `}
    >
      <div
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-describedby={
          [describedBy, count !== undefined ? countId : undefined, attributes["aria-describedby"]]
            .filter(Boolean)
            .join(" ") || undefined
        }
        // NEO-716 (a11y): a row that can be picked says whether it is.
        aria-pressed={onClick ? Boolean(isSelected) : undefined}
        onClick={onClick}
        className="flex-[1_1_9rem] min-w-0 self-stretch flex items-start gap-2 px-3 py-2 rounded-lg cursor-grab active:cursor-grabbing focus-outline focus-visible:outline-offset-[-2px]"
      >
        {status && <RunGlyph kind={status.kind} tones={CHECK_GLYPH_TONE} />}
        <span className="sr-only">{platformLabel}</span>
        <span className="text-ink-2 break-words min-w-0">{name}</span>
        {status && <span className="sr-only">{`, ${status.srText}`}</span>}
      </div>
      {count !== undefined && (
        <span
          id={countId}
          className="ml-auto shrink-0 self-center py-1.5 pr-3 text-xs tabular-nums text-ink-3"
        >
          {cardsText(count)}
        </span>
      )}
      {action && (
        <div
          className={`${count === undefined ? "ml-auto " : ""}shrink-0 py-1.5 pr-1.5`}
        >
          {action}
        </div>
      )}
    </div>
  );
}

/**
 * NEO-300 — the per-row "Make its own set" button, and the column's
 * "Keep all". Both are NeonButton's green outline (NEO-356: one button, its
 * colour decided in one place): green because pressing either sends items up
 * to Ready, whose rows carry that same green rail.
 *
 * `min-h-[28px]`: WCAG 2.5.8 wants 24px; 28 keeps the row a single line.
 */
const OWN_SET_BUTTON = "min-h-[28px] whitespace-nowrap";

// ===== BASE CHECK (NEO-325) =====

/**
 * The run ledger's glyphs and sleeves (modules/RunLedger), in tones for THIS
 * dialog, which is dark whatever the OS theme: the ledger's own defaults are
 * light/dark pairs for the blue build banner, and a `-700` glyph on this
 * dialog's gray-800 rows would vanish in a light OS. Every tone below clears
 * 3:1 against gray-800 (SC 1.4.11); the state is also said in words.
 */
const CHECK_GLYPH_TONE: Record<RunLineKind, string> = {
  waiting: "text-ink-3",
  building: "text-neon-blue-text motion-safe:animate-spin",
  built: "text-neon-green-text",
  skipped: "text-ink-2",
  blocked: "text-notice-warn-ink",
  stopped: "text-ink-3",
  failed: "text-notice-danger-ink",
  unfinished: "text-notice-warn-ink",
};
const CHECK_SLEEVE_TONE: Record<RunLineKind, string> = {
  waiting: "border-control bg-transparent",
  building: "border-selection bg-neon-blue/40 motion-safe:animate-pulse",
  built: "border-neon-green-text bg-neon-green",
  skipped: "border-ink-3 bg-ink-3/40",
  blocked: "border-neon-orange-text bg-neon-orange",
  stopped: "border-control bg-control/40",
  failed: "border-neon-pink-text bg-neon-pink",
  unfinished: "border-neon-orange-text bg-transparent",
};
/**
 * The Pending grid's columns, by how many sources the dialog lines up (one
 * column each; one column below sm whatever the count). Written out for
 * Tailwind.
 */
const PENDING_GRID_COLS: Record<number, string> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  // NEO-496: three columns only where each still fits a row and its button;
  // two from sm, one below (the max-sm rule beside this).
  3: "grid-cols-2 lg:grid-cols-3",
};

/** The column's sleeve strip draws at most this many; the rest are "+N". */
const SLEEVE_CAP = 200;

/** A check, in the ledger's terms: waiting, spinning, check, no-entry, minus. */
function checkKind(check: RowCheck): RunLineKind {
  if (check.state === "queued") return "waiting";
  if (check.state === "checking") return "building";
  return check.verdict === "match"
    ? "built"
    : check.verdict === "mismatch"
      ? "blocked"
      : "skipped";
}

function checkSrText(check: RowCheck): string {
  if (check.state !== "done") return BASE_MATCH_COPY.srChecking;
  return check.verdict === "match"
    ? BASE_MATCH_COPY.srMatch
    : check.verdict === "mismatch"
      ? BASE_MATCH_COPY.srMismatch
      : BASE_MATCH_COPY.srUnverifiable;
}

const isMismatch = (check: RowCheck | undefined) =>
  check?.state === "done" && check.verdict === "mismatch";

// ===== READY SET ROW =====

/**
 * One NeonBinder set: our editable title, plus every marketplace set mapped to
 * it. Also a drop target — dragging a pending item here attaches it, which is
 * how a set grows past the 1:1 case in either direction.
 */
function ReadySetRow({
  set,
  sources,
  label,
  onRename,
  onDetach,
  onDisband,
  onAttachClick,
  attachHint,
  showMetadata,
  onUpdateMetadata,
  dups,
  onDraftChange,
  clashMessageId,
  attachRefused,
  unaskedSources = [],
  countOf,
  placement,
}: {
  set: ReadySet;
  /** The dialog's sources, in column order: the order of the row's chips. */
  sources: readonly SourceDescriptor[];
  /**
   * NEO-325 — what this row's controls call the set: its title, plus its
   * mapped ids when another Ready set has the same title (two promoted SL
   * twins). See `sharedTitleLabels`. Never written back into `title`.
   */
  label: string;
  onRename: (title: string) => void;
  onDetach: (source: SourceKey, platformValue: string) => void;
  onDisband: () => void;
  onAttachClick?: () => void;
  /** Label for the pending item that would be attached, when one is selected. */
  attachHint?: string;
  showMetadata?: boolean;
  onUpdateMetadata?: (metadata: ItemMetadata) => void;
  /** NEO-325 — so a mapped twin's chip names its id, as its Pending row did. */
  dups: SourceDups;
  /**
   * NEO-325 — every edit of the title draft, and `null` once it is committed
   * or reverted, so the dialog can block Save on a title clash while the
   * operator is still typing (see `readyTitleClashes`).
   */
  onDraftChange?: (draft: string | null) => void;
  /**
   * NEO-325 — set while this row's title clashes with another set's: the id
   * of the sentence beside Save that says so. Marks the title field invalid,
   * puts a short line under it (so the clash is not told by colour alone),
   * and describes the field by that line first, then by the sentence.
   */
  clashMessageId?: string;
  /**
   * NEO-496 — set in place of `onAttachClick` when the selected item is a
   * checklist section and this saved set's checklist links are unknown: the
   * line that says why it cannot join.
   */
  attachRefused?: string;
  /**
   * Marketplace sides this fetch never asked (paused or skipped). A row says
   * "no SL mapping" only when SportLots was asked and this set has none of
   * its items; for a side nobody asked, that note would be noise.
   */
  unaskedSources?: readonly SourceKey[];
  /**
   * NEO-729 — a chip's card count, when the dialog was handed `cardCounts`;
   * undefined for an item with none, which draws nothing.
   */
  countOf?: (source: SourceKey, platformValue: string) => number | undefined;
  /**
   * NEO-729 — present only on an unsaved set when the dialog was handed
   * `insertPlacement`: where this set is filed (`value` undefined = a parallel).
   */
  placement?: {
    inserts: InsertPlacementOptions["inserts"];
    value: Placement | undefined;
    onChange: (next: Placement | undefined) => void;
  };
}) {
  const [expanded, setExpanded] = useState(false);
  // The row's OWN line; the footer's sentence ids are never reused here.
  const clashLineId = useId();
  const { setNodeRef, isOver } = useDroppable({ id: `ready-${set.key}` });

  // Title is edited against a LOCAL draft and committed on blur / Enter.
  //
  // Dispatching RENAME per keystroke would re-render the whole modal — every
  // Ready row, every Pending column — between characters, which is the
  // controlled-input keystroke-drop this codebase has been bitten by before.
  // It is not hypothetical here: a real reconcile can hold a dozen-plus sets.
  // `key` is stable and never reused, so seeding from props is safe.
  const [titleDraft, setTitleDraft] = useState(set.title);
  // Joining an existing insert saves under that insert's title, so the field
  // shows it, read-only; the typed draft waits for the operator to switch back.
  const placed = placement?.value;
  const joinedInsert =
    placed?.kind === "joinInsert"
      ? placement?.inserts.find((i) => i.id === placed.insertId)
      : undefined;
  // Enter and Escape act in place and leave focus in the field: blurring it
  // dropped focus to <body>, outside this aria-modal dialog. A later blur
  // (Tab, a click away) still commits, and finds nothing left to do.
  const commitTitle = () => {
    const next = titleDraft.trim();
    onDraftChange?.(null);
    // An empty title would save a nameless set; snap back instead.
    if (!next) {
      setTitleDraft(set.title);
      return;
    }
    if (next !== titleDraft) setTitleDraft(next);
    if (next !== set.title) onRename(next);
  };

  const confidenceColor =
    set.confidence >= 0.9
      ? "text-neon-green-text"
      : set.confidence >= 0.75
        ? "text-neon-yellow-text"
        : "text-neon-orange-text";

  const chip = (source: SourceDescriptor, item: PlatformItem) => (
    <span
      key={itemDndId(source.key, item.platformValue)}
      // max-w-full + the name's min-w-0: a long set name wraps inside the
      // chip at 320px rather than pushing it past the row (a11y audit).
      className={`inline-flex max-w-full items-center gap-1 text-[11px] px-1.5 py-0.5 rounded border ${
        TONE_CLASSES[source.tone].badge
      }`}
    >
      {/* The tag and the id suffix are muted by size and weight, never by
          opacity: a faded tone falls under 4.5:1 on the light theme's chips
          (A1). Same for every tone. */}
      <span className="text-[10px] font-normal">{source.badge}</span>
      <span className="min-w-0 break-words font-medium">
        <ItemName
          item={item}
          source={source}
          dups={dups}
          suffixClassName="text-[10px] font-normal tabular-nums"
        />
      </span>
      {(() => {
        const count = countOf?.(source.key, item.platformValue);
        return count === undefined ? null : (
          <span className="shrink-0 text-[10px] font-normal tabular-nums">
            {cardsText(count)}
          </span>
        );
      })()}
      <button
        type="button"
        onClick={() => onDetach(source.key, item.platformValue)}
        className="hit-area-24 inline-flex min-h-6 min-w-6 items-center justify-center text-neon-pink-text px-0.5 rounded focus-outline max-sm:min-h-11 max-sm:min-w-11"
        title={source.kind === "checklist" ? "Remove this section" : "Remove this mapping"}
        aria-label={
          // NEO-496: a checklist section can share its name with a
          // marketplace set on the same row, so its name says what it is.
          source.kind === "checklist"
            ? `Remove checklist section ${sourceItemLabel(item, source.key, dups)} from ${label}`
            : `Remove ${sourceItemLabel(item, source.key, dups)} from ${label}`
        }
      >
        ✕
      </button>
    </span>
  );

  return (
    <div
      ref={setNodeRef}
      // NEO-325: the green rail says "this saves". A title another set also
      // carries cannot save, so its rail turns the dialog's error pink until
      // the titles differ; the sentence beside Save says why.
      className={`border-l-4 ${
        clashMessageId ? "border-neon-pink-text" : "border-neon-green-text"
      } rounded-r-lg p-3 mb-2 transition-colors ${
        isOver ? "bg-neon-blue/10 ring-1 ring-selection" : "bg-raised/50"
      }`}
    >
      {/* One wrapping row. The DOM reads name, clash line, chips, then the
          percent, toggle and remove: the order a phone shows them, so on a
          phone the reading, tab and visual orders agree (a11y audit). The
          name takes the whole first line there, so a long set name reads in
          full, and the chips share the next line with the controls
          (right-aligned). Side by side, `sm:order-*` puts the controls back
          on the first line beside the name, then the clash line and the
          chips, each a full line. */}
      <div className="flex flex-wrap items-center gap-x-3 max-sm:gap-y-2">
        {/* The title is OUR set name, so it is an input, not a label. */}
        <Input
          bare
          type="text"
          value={joinedInsert ? joinedInsert.title : titleDraft}
          readOnly={joinedInsert !== undefined}
          onChange={(e) => {
            setTitleDraft(e.target.value);
            onDraftChange?.(e.target.value);
          }}
          onBlur={joinedInsert ? undefined : commitTitle}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (!joinedInsert) commitTitle();
            } else if (e.key === "Escape") {
              e.preventDefault();
              // NEO-220 (D8): Escape here reverts the title and nothing else.
              // The dialog root now treats an un-stopped Escape as "discard the
              // whole reconciliation", so abandoning one rename would have
              // thrown away every set on the screen.
              e.stopPropagation();
              if (joinedInsert) return;
              setTitleDraft(set.title);
              onDraftChange?.(null);
            }
          }}
          // A name over the store's ceiling is refused at Save; never let one
          // be typed.
          maxLength={MAX_SELECTOR_VALUE_LENGTH}
          // Shown only once the field is cleared to retype; the line below
          // carries the same tip while the title clashes.
          placeholder={clashMessageId ? RENAME_TIP : undefined}
          aria-label={`NeonBinder set name for ${label}`}
          aria-invalid={clashMessageId ? true : undefined}
          aria-describedby={
            clashMessageId ? `${clashLineId} ${clashMessageId}` : undefined
          }
          className={`flex-1 min-w-0 max-sm:basis-full sm:order-1 px-2 py-1 text-sm font-medium bg-raised-deep/60 border rounded focus:border-selection ${
            joinedInsert ? "text-ink-2" : "text-ink"
          } ${clashMessageId ? "border-neon-pink-text" : "border-rule-strong"}`}
        />
      {clashMessageId && (
        <p
          id={clashLineId}
          className="mt-1 basis-full text-xs text-neon-pink-text max-sm:mt-0 sm:order-3"
        >
          {TITLE_CLASH_ROW_LINE}{" "}
          {/* gray-400: a hint, quieter than the pink fact it follows. */}
          <span className="text-ink-3">{RENAME_TIP}</span>
        </p>
      )}

      <div
        className="mt-2 flex min-w-0 basis-full flex-wrap gap-1.5 max-sm:mt-0 max-sm:flex-1 max-sm:basis-0 sm:order-4"
      >
        {sources.map((source) =>
          set.links[source.key].map((i) => chip(source, i)),
        )}
        {/* N1 (Jason): a checklist section shows as its chip when one is
            linked and says nothing when none is; the no-mapping note is the
            marketplaces' alone. */}
        {sources.map(
          (source) =>
            source.kind !== "checklist" &&
            !unaskedSources.includes(source.key) &&
            set.links[source.key].length === 0 && (
              <span
                key={`no-${source.key}`}
                className="text-[11px] text-ink-3 italic"
              >
                {`no ${source.badge} mapping`}
              </span>
            ),
        )}
      </div>
        {set.confidence > 0 && (
          <span className={`text-xs shrink-0 sm:order-2 ${confidenceColor}`}>
            {Math.round(set.confidence * 100)}%
          </span>
        )}
        {showMetadata && (
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="hit-area-24 inline-flex items-center justify-center text-xs text-ink-3 hover:text-ink-2 px-2 sm:order-2 max-sm:min-h-11 max-sm:min-w-11"
            aria-label={`Toggle details for ${label}`}
            aria-expanded={expanded}
          >
            {expanded ? "▲" : "▼"}
          </button>
        )}
        <button
          onClick={onDisband}
          className="hit-area-24 inline-flex items-center justify-center text-xs text-neon-pink-text px-2 py-1 rounded hover:bg-neon-pink/10 shrink-0 sm:order-2 max-sm:min-h-11 max-sm:min-w-11"
          title="Remove this set (its mappings return to Pending)"
          aria-label={`Remove set ${label}`}
        >
          ✕
        </button>
      </div>

      {placement && (
        <PlacementControl
          label={label}
          inserts={placement.inserts}
          value={placement.value}
          onChange={placement.onChange}
        />
      )}

      {onAttachClick && (
        <NeonButton
          type="button"
          variant="secondary"
          size="1"
          onClick={onAttachClick}
          // NEO-499 — the label quotes a marketplace name; a long one wraps
          // inside the button rather than running out of the row. `min-h-6
          // py-1` is the same 24px on one line.
          className="mt-2 h-auto min-h-6 max-w-full py-1 text-left wrap-anywhere"
          // WCAG 2.5.3: the name begins with the visible words, then names
          // the set — every Ready row offers this button at once, so "this
          // set" alone would be the same name a dozen times.
          aria-label={`Add ${attachHint} to this set, ${label}`}
        >
          Add “{attachHint}” to this set
        </NeonButton>
      )}
      {attachRefused && (
        <p className="mt-2 text-xs text-notice-warn-ink">{attachRefused}</p>
      )}

      {showMetadata && expanded && onUpdateMetadata && (
        <MetadataEditor
          metadata={set.metadata || {}}
          onChange={onUpdateMetadata}
        />
      )}
    </div>
  );
}

// ===== PLACEMENT CONTROL (NEO-729) =====

const PLACE_AS_PARALLEL = "__place_parallel__";
const PLACE_AS_NEW_INSERT = "__place_new_insert__";

export const PLACEMENT_COPY = {
  legend: "File as",
  parallel: "Parallel",
  newInsert: "New insert",
  /** Starts with the visible word "Change" (WCAG 2.5.3). */
  change: (label: string) => `Change where ${label} is filed`,
  /** Starts with the visible legend "File as" (WCAG 2.5.3), then names the set. */
  group: (label: string) => `File as, ${label}`,
  filter: (label: string) => `Find an insert for ${label}`,
  /** Starts with the visible word (WCAG 2.5.3), then names the set. */
  asParallel: (label: string) => `Parallel, ${label}`,
  asNewInsert: (label: string) => `New insert, ${label}`,
  /** The visible words on the choice that joins an existing insert. */
  joinInsert: (insert: string) => `Add to insert ${insert}`,
  /** The same choice on the folded line: it joins the insert, it does not rename the set. */
  joinedInsert: (insert: string) => `part of insert ${insert}`,
  /** Starts with the visible words (WCAG 2.5.3), then names the set. */
  toInsert: (label: string, insert: string) => `Add to insert ${insert}, ${label}`,
};

/**
 * Where one unsaved Ready set is filed: a parallel (the default), a new
 * insert, or an existing insert with no BSC link. One folded line
 * ("File as: Parallel" and `Change`) that unfolds into the same filterable
 * radio list the Make-insert dialog uses. Enter or a click chooses and folds;
 * the arrow keys browse; Escape folds without leaving the dialog.
 */
function PlacementControl({
  label,
  inserts,
  value,
  onChange,
}: {
  label: string;
  inserts: InsertPlacementOptions["inserts"];
  value: Placement | undefined;
  onChange: (next: Placement | undefined) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [wantsFocus, setWantsFocus] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  // Unfolding grows the row inside the Ready list's short scroll box: bring
  // the group into view (nearest edge, no jump when it already is). Focus
  // moves as it did; this only scrolls.
  useEffect(() => {
    if (!expanded) return;
    const reduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    wrapperRef.current?.scrollIntoView?.({
      block: "nearest",
      behavior: reduced ? "auto" : "smooth",
    });
  }, [expanded]);
  const choices = useMemo<Choice[]>(
    () => [
      {
        id: PLACE_AS_PARALLEL,
        label: PLACEMENT_COPY.parallel,
        ariaLabel: PLACEMENT_COPY.asParallel(label),
      },
      {
        id: PLACE_AS_NEW_INSERT,
        label: PLACEMENT_COPY.newInsert,
        ariaLabel: PLACEMENT_COPY.asNewInsert(label),
      },
      ...inserts.map((insert) => ({
        id: insert.id as string,
        label: PLACEMENT_COPY.joinInsert(insert.title),
        foldedLabel: PLACEMENT_COPY.joinedInsert(insert.title),
        // The filter finds an insert by its title, as it always has.
        filterText: insert.title,
        ariaLabel: PLACEMENT_COPY.toInsert(label, insert.title),
      })),
    ],
    [label, inserts],
  );
  const selectedId =
    value === undefined
      ? PLACE_AS_PARALLEL
      : value.kind === "newInsert"
        ? PLACE_AS_NEW_INSERT
        : value.insertId;
  const select = (id: string) => {
    onChange(
      id === PLACE_AS_PARALLEL
        ? undefined
        : id === PLACE_AS_NEW_INSERT
          ? { kind: "newInsert" }
          : { kind: "joinInsert", insertId: id as Id<"selectorOptions"> },
    );
  };
  const fold = () => {
    setExpanded(false);
    setWantsFocus(true);
  };
  return (
    <div
      ref={wrapperRef}
      className="mt-2"
      onKeyDown={(event) => {
        // The dialog treats a bare Escape as "discard everything": here it
        // only closes the list.
        if (event.key !== "Escape" || !expanded) return;
        event.preventDefault();
        event.stopPropagation();
        fold();
      }}
    >
      <ChoiceList
        legend={PLACEMENT_COPY.legend}
        choices={choices}
        selectedId={selectedId}
        onSelect={select}
        onPick={fold}
        groupLabel={PLACEMENT_COPY.group(label)}
        filterLabel={PLACEMENT_COPY.filter(label)}
        collapsed={!expanded}
        changeLabel={PLACEMENT_COPY.change(label)}
        onExpand={() => {
          setExpanded(true);
          setWantsFocus(true);
        }}
        takeFocus={wantsFocus}
        onTookFocus={() => setWantsFocus(false)}
      />
    </div>
  );
}

// ===== METADATA EDITOR (inline) =====

function MetadataEditor({
  metadata,
  onChange,
}: {
  metadata: ItemMetadata;
  onChange: (metadata: ItemMetadata) => void;
}) {
  // Unique per-instance class so Maestro inputText targets THIS row's prefix
  // input rather than the first one (MetadataEditor renders once per item;
  // see useFieldTestClass).
  const fieldClass = useFieldTestClass();
  return (
    <div className="mt-2 pt-2 border-t border-rule-strong flex flex-wrap gap-3 items-center">
      {/* NEO-291: the Insert/Parallel checkboxes that sat before this field
          are gone — a row's kind comes from the hierarchy, never from a tick.
          The same words the Attributes panel uses for the same fact. */}
      <label className="flex items-center gap-1.5 text-xs text-ink-3">
        Card prefix
        <Input
          bare
          type="text"
          value={metadata.cardNumberPrefix || ""}
          onChange={(e) => onChange({ cardNumberPrefix: e.target.value })}
          placeholder="e.g. DK-"
          className={`${fieldClass("prefix")} w-20 px-1.5 py-0.5 text-xs`}
        />
      </label>
    </div>
  );
}

// ===== MAIN COMPONENT =====

/**
 * NEO-325 — the Convex client is read only when the caller asked for the
 * Base check. The dialog's other callers (and their component tests, whose
 * hand-built `convex/react` mocks predate it) never touch `useConvex`.
 * `baseCheck` is fixed for a dialog's life (VariantForm decides it before
 * the dialog opens), so the two paths never swap under a mounted dialog.
 */
export default function ReconciliationModal(props: ReconciliationModalProps) {
  return props.baseCheck ? (
    <ReconciliationDialogWithClient {...props} />
  ) : (
    <ReconciliationDialog {...props} client={null} />
  );
}

function ReconciliationDialogWithClient(props: ReconciliationModalProps) {
  const client = useConvex();
  return <ReconciliationDialog {...props} client={client ?? null} />;
}

function ReconciliationDialog({
  isOpen,
  onClose,
  onConfirm,
  level,
  levelLabel: levelLabelProp,
  initialData,
  showMetadata = false,
  setName = "",
  manufacturer = "",
  extraSlPrefixes = [],
  usedSlPlatformValues = [],
  usedBscPlatformValues = [],
  existingRows = [],
  saveError = null,
  heldElsewhere,
  heldInBrand,
  twinIds,
  twinNotice,
  parentPath,
  showAllSlInitially = false,
  baseCheck,
  checklist,
  pausedSides = NO_SIDES,
  skippedSides = NO_SIDES,
  hiddenSources = NO_HIDDEN,
  presentation = "modal",
  insertPlacement,
  cardCounts,
  showAllChecklistInitially = false,
  readyInitiallyOpen = false,
  renderFooter,
  client,
}: ReconciliationModalProps & { client: BaseMatchClient | null }) {
  // NEO-496: the columns this dialog lines up. The two marketplaces always;
  // the set's checklist joins them when the caller hands one over. Fixed for
  // the dialog's life (the caller decides before it opens).
  const hasChecklist = checklist !== undefined;
  const sources = hasChecklist ? SOURCES_WITH_CHECKLIST : MARKETPLACE_SOURCES;
  const shownSources = useMemo(
    () => sources.filter((source) => !hiddenSources.includes(source.key)),
    [sources, hiddenSources],
  );
  const sourceByKey = useMemo(
    () => new Map(sources.map((source) => [source.key, source])),
    [sources],
  );
  // Ids rows elsewhere in the set already hold, per marketplace.
  const usedBySource = useMemo<BySource<ReadonlySet<string>>>(
    () => ({
      bsc: new Set(usedBscPlatformValues),
      sportlots: new Set(usedSlPlatformValues),
      checklist: new Set<string>(),
    }),
    [usedBscPlatformValues, usedSlPlatformValues],
  );
  // Build the initial state once from a snapshot of initialData + existingRows.
  //
  // Previously-saved rows come back as Ready sets with ALL of their mappings
  // restored. The old code kept only the first id per side (`firstBsc`), which
  // silently dropped operator-attached extras every time the modal reopened —
  // invisible, because the row still looked plausible with one id.
  //
  // NEO-325: the same pass records every saved row under the parent — the
  // ones seeded into Ready and the ones that were not — so Save can refuse a
  // title that would sit beside one of them (`readyTitleClashes`).
  const seed = useMemo(() => {
    const ready: ReadySet[] = [];
    const savedSiblings: ClashExistingRow[] = [];
    const used = bySource(() => new Set<string>());
    let seq = 0;

    // What the fetch handed over, per source, before any matching. A
    // checklist's items are its sections: key as the id, name as printed.
    const unmatched: BySource<PlatformItem[]> = {
      bsc: initialData.unmatchedBsc,
      sportlots: initialData.unmatchedSl,
      checklist: (checklist?.sections ?? []).map((section) => ({
        value: section.name,
        platformValue: section.sectionKey,
      })),
    };
    // NEO-496 — the sections each saved row already links, by row id. Null
    // when the caller did not say (`rowLinks` absent): then they are unknown.
    const rowLinkMap: Map<string, PlatformItem[]> | null =
      checklist?.rowLinks
        ? new Map(
            checklist.rowLinks.map((link) => [
              String(link.rowId),
              link.sections.map((section) => ({
                value: section.name,
                platformValue: section.sectionKey,
              })),
            ]),
          )
        : null;
    // Saved rows a checklist match points at: seeded even with no ids, so
    // the matched section has a set to join.
    const matchedRowIds = new Set(
      (checklist?.matches ?? []).flatMap((m) =>
        m.target.kind === "row" ? [String(m.target.rowId)] : [],
      ),
    );
    // The checklist keys each restored set was SAVED with, by Ready key, so
    // Save sends a row's keys only when they changed here.
    const savedChecklistKeys = new Map<string, string[]>();
    // An auto-match is one item from each of two sources.
    const halvesOf = (m: MatchedPair): [SourcedItem, SourcedItem] => [
      { source: "bsc", item: m.bsc },
      { source: "sportlots", item: m.sl },
    ];

    // platformValue → freshest PlatformItem, so restored rows show the current
    // marketplace display name rather than the NB title we saved them under.
    const byPv = bySource((key) => {
      const map = new Map<string, PlatformItem>();
      for (const item of unmatched[key]) map.set(item.platformValue, item);
      return map;
    });
    for (const m of initialData.autoMatched) {
      for (const { source, item } of halvesOf(m)) {
        byPv[source].set(item.platformValue, item);
      }
    }

    const toIds = (v: string | string[] | undefined): string[] =>
      typeof v === "string" ? [v] : Array.isArray(v) ? v : [];
    // A saved row's checklist links, or null when they are unknown.
    const savedSections = (
      row: (typeof existingRows)[number],
    ): PlatformItem[] | null => {
      if (!checklist) return [];
      if (!rowLinkMap) return null;
      return row.existingId ? (rowLinkMap.get(String(row.existingId)) ?? []) : [];
    };
    for (const sections of rowLinkMap?.values() ?? []) {
      for (const section of sections) {
        if (!byPv.checklist.has(section.platformValue)) {
          byPv.checklist.set(section.platformValue, section);
        }
      }
    }
    const savedIds = (
      row: (typeof existingRows)[number],
      key: SourceKey,
    ): string[] =>
      isMarketplaceSource(key)
        ? toIds(row.platformData[key])
        : (savedSections(row) ?? []).map((section) => section.platformValue);

    for (const row of existingRows) {
      const ids = bySource((key) => savedIds(row, key));
      const isMatchTarget =
        row.existingId !== undefined && matchedRowIds.has(String(row.existingId));
      if (SOURCE_KEYS.every((key) => ids[key].length === 0) && !isMatchTarget) {
        // Not seeded: a row with no marketplace ids has nothing to reconcile,
        // but it is still a set under this parent with this name.
        savedSiblings.push({ name: row.value, bsc: [], sportlots: [] });
        continue;
      }
      const key = `set-${seq++}`;
      savedSiblings.push({
        name: row.value,
        bsc: ids.bsc,
        sportlots: ids.sportlots,
        seededKey: key,
      });
      const linksUnknown = savedSections(row) === null;
      if (!linksUnknown) savedChecklistKeys.set(key, ids.checklist);
      ready.push({
        key,
        existingId: row.existingId,
        title: row.value,
        links: bySource((source) =>
          ids[source].map(
            (id) =>
              byPv[source].get(id) ?? { value: row.value, platformValue: id },
          ),
        ),
        confidence: 0,
        // NEO-291: project to the one field the modal edits. Callers hand
        // over the row's whole stored metadata (`setNamePrefix`,
        // `isBrandUnknown` and the rest), which tsc accepts structurally but
        // `storeReconciledOptions`' `v.object` rejects at runtime.
        metadata: row.metadata?.cardNumberPrefix
          ? { cardNumberPrefix: row.metadata.cardNumberPrefix }
          : undefined,
        ...(linksUnknown ? { checklistLinksUnknown: true as const } : {}),
      });
      for (const source of SOURCE_KEYS) {
        for (const id of ids[source]) used[source].add(id);
      }
    }

    // NEO-300: ids another NB row already holds (a grouped parallel, for
    // Sync Inserts). Seeded AFTER the restored rows so they never stop this
    // level's own rows coming back, and BEFORE the auto-matches so a grouped
    // set is not handed back as a fresh Ready set — which is exactly how a
    // Sync Inserts after Group Parallels re-created every grouped row.
    // NEO-305: ids another set in the brand holds are held the same way.
    const heldMarketplace = heldIdSets([
      ...(heldElsewhere?.rows ?? []),
      ...(heldInBrand?.rows ?? []),
    ]);
    const held: BySource<Set<string>> = {
      bsc: heldMarketplace.bsc,
      sportlots: heldMarketplace.sportlots,
      checklist: new Set<string>(),
    };
    // NEO-312: ids the caller says rows ELSEWHERE in the set hold
    // (`used*PlatformValues`) are held too. Before, they only trimmed Pending,
    // so after "Make insert of…" moved a SportLots link to another variant
    // type, the next sync auto-matched it straight back into Ready and Save
    // put that one link on a second NB row. Less the ids this sync's own
    // restored rows carry: a Sub-Variants caller's list includes its own
    // parallels, and those must keep coming back as this sync's rows.
    // `used` holds exactly the restored ids at this point.
    for (const source of SOURCE_KEYS) {
      for (const id of usedBySource[source]) {
        if (!used[source].has(id)) held[source].add(id);
      }
    }
    for (const source of SOURCE_KEYS) {
      for (const id of held[source]) used[source].add(id);
    }
    // The unheld half of an auto-match whose other half is held: an ordinary
    // unassigned marketplace set, so it goes to Pending rather than vanishing.
    const released = bySource<PlatformItem[]>(() => []);
    // Only the rows restored from `existingRows` take an attached half below;
    // the auto-match sets pushed after them are the reconciler's guesses, not
    // our data, and a second guess is not joined onto a first.
    const restoredCount = ready.length;

    // Auto-matches. These are suggestions the reconciler made; a pair that
    // collides with nothing arrives as a Ready set because 95%+ of them are
    // right, and a wrong one is one ✕ away from Pending. A pair that collides
    // on ONE half is not skipped whole: its other half is attached or released
    // (NEO-306, below), because a skipped half is a link nobody can make.
    for (const m of initialData.autoMatched) {
      const halves = halvesOf(m);
      const isHeld = halves.map((h) => held[h.source].has(h.item.platformValue));
      if (isHeld[0] !== isHeld[1]) {
        halves.forEach((h, i) => {
          if (!isHeld[i]) released[h.source].push(h.item);
        });
      }
      // A held half is never attached anywhere, and its unheld partner was
      // just released above: the NEO-300/305 path, untouched by NEO-306.
      if (isHeld[0] || isHeld[1]) continue;
      const isUsed = halves.map((h) => used[h.source].has(h.item.platformValue));
      if (isUsed[0] && isUsed[1]) continue;
      if (isUsed[0] || isUsed[1]) {
        // Exactly one half is already mapped. NEO-306: the SportLots review
        // files "Blue" as a parallel holding its SL id, and the next Sync
        // Parallels auto-matches BSC "Blue" with that same SL id. Skipping
        // the whole pair (the old behaviour) dropped BSC Blue on the floor:
        // in neither Ready nor Pending, so it could never be linked.
        //
        // The free half joins the ONE restored row that carries the used
        // half's id — matched by id, never by name — as an ordinary attached
        // chip the operator can ✕ back to Pending. The free half is held or
        // placed nowhere (`used` holds every held and restored id and every
        // id placed so far), so the attach duplicates nothing. A free half the
        // caller's `used*PlatformValues` names never reaches here: it is held
        // (NEO-312, above) and took the held branch. In every case with no
        // single row to join — no restored row carries that id (an earlier
        // auto-match placed it), or two do (a shared marketplace id) — it goes
        // to Pending, where it is handled like any loose item.
        const usedHalf = isUsed[0] ? halves[0] : halves[1];
        const free = isUsed[0] ? halves[1] : halves[0];
        const owners: number[] = [];
        for (let i = 0; i < restoredCount; i++) {
          const mapped = ready[i].links[usedHalf.source];
          if (mapped.some((it) => it.platformValue === usedHalf.item.platformValue)) {
            owners.push(i);
          }
        }
        if (owners.length === 1) {
          const row = ready[owners[0]];
          ready[owners[0]] = {
            ...row,
            links: {
              ...row.links,
              [free.source]: [...row.links[free.source], free.item],
            },
          };
          used[free.source].add(free.item.platformValue);
        } else {
          released[free.source].push(free.item);
        }
        continue;
      }
      ready.push({
        key: `set-${seq++}`,
        title: m.displayName,
        links: linksOf(...halves),
        confidence: m.confidence,
      });
      for (const h of halves) used[h.source].add(h.item.platformValue);
    }

    // NEO-496 — the checklist's auto-matches, made server side. Each section
    // joins the set its target is: a saved row, an auto-matched pair, or a
    // marketplace item (which becomes a set with it, as an auto-matched pair
    // of two marketplaces does). Several sections may join one set ("Base
    // Red" and "Base Rated Prospects Red" both join "Red"). A target that is
    // not there, is held, or is ambiguous leaves the section in Pending.
    // Nothing is created that the fetch did not already pair.
    const itemSets = new Map<string, number>();
    for (const match of checklist?.matches ?? []) {
      const section = byPv.checklist.get(match.sectionKey);
      if (!section || used.checklist.has(section.platformValue)) continue;
      const attachTo = (index: number) => {
        const row = ready[index];
        if (row.checklistLinksUnknown) return false;
        if (!row.links.checklist.some((i) => i.platformValue === section.platformValue)) {
          ready[index] = {
            ...row,
            links: { ...row.links, checklist: [...row.links.checklist, section] },
          };
        }
        used.checklist.add(section.platformValue);
        return true;
      };
      const target = match.target;
      let placed = false;
      if (target.kind === "row") {
        const owners = ready
          .map((set, index) => (set.existingId === target.rowId ? index : -1))
          .filter((index) => index >= 0);
        if (owners.length === 1) placed = attachTo(owners[0]);
      } else if (target.kind === "pair") {
        const owners = ready
          .map((set, index) =>
            set.links.bsc.some((i) => i.platformValue === target.bsc) &&
            set.links.sportlots.some((i) => i.platformValue === target.sportlots)
              ? index
              : -1,
          )
          .filter((index) => index >= 0);
        if (owners.length === 1) placed = attachTo(owners[0]);
      } else {
        const side = target.side;
        const pv = target.platformValue;
        const itemKey = `${side}\u0000${pv}`;
        const made = itemSets.get(itemKey);
        if (made !== undefined) {
          placed = attachTo(made);
        } else if (held[side].has(pv)) {
          placed = false;
        } else if (used[side].has(pv)) {
          // Already on a set (restored, or an auto-matched pair): join it when
          // exactly one set holds it.
          const owners = ready
            .map((set, index) =>
              set.links[side].some((i) => i.platformValue === pv) ? index : -1,
            )
            .filter((index) => index >= 0);
          if (owners.length === 1) placed = attachTo(owners[0]);
        } else {
          const item = byPv[side].get(pv);
          if (item) {
            ready.push({
              key: `set-${seq++}`,
              title: item.value,
              links: linksOf({ source: side, item }, { source: "checklist", item: section }),
              confidence: match.confidence,
            });
            used[side].add(pv);
            used.checklist.add(section.platformValue);
            itemSets.set(itemKey, ready.length - 1);
            placed = true;
          }
        }
      }
      if (!placed) released.checklist.push(section);
    }

    const pendingOf = (items: PlatformItem[], usedIds: Set<string>) => {
      const seen = new Set<string>();
      return items.filter((it) => {
        if (usedIds.has(it.platformValue) || seen.has(it.platformValue)) {
          return false;
        }
        seen.add(it.platformValue);
        return true;
      });
    };
    const state: ReconciliationState = {
      ready,
      pending: bySource((source) =>
        pendingOf([...unmatched[source], ...released[source]], used[source]),
      ),
      seq,
    };
    return { state, savedSiblings, savedChecklistKeys };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const initialState = seed.state;
  const savedSiblings = seed.savedSiblings;
  const savedChecklistKeys = seed.savedChecklistKeys;
  const [state, dispatch] = useReducer(reconcileSources, initialState);

  // NEO-716 — PICKS: at most one item per source column. Clicking an item
  // picks it (or swaps its column's pick, or unpicks it); once every column
  // that has something to pick holds a pick the set is made at once, and with
  // fewer, "Keep" in the bar above the columns makes it. Clicking a Ready set
  // attaches every pick to it. Drag does the same things but is not
  // keyboard-operable, so the click path is the accessible one.
  //
  // NEO-325: held by `platformValue`, never by name. SportLots lists distinct
  // sets under one name, and a name-keyed pick resolved every twin to the
  // first one — so "pair the 3rd Anime" linked the 1st Anime's id.
  const [storedPicks, setPicks] = useState<Picks>({});
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  // NEO-729 — where each unsaved set is filed, by the set's key. Absent is
  // "a parallel". Dialog state only: never stored, never in the URL.
  const [placements, setPlacements] = useState<Record<string, Placement>>({});
  // NEO-729 — what "Move all to Inserts" just did, spoken once (WCAG 4.1.3: the
  // list it empties takes the pressed button with it, and focus moves on). Its own
  // always-mounted status region in the footer, apart from the title-clash one.
  // The next press, key or status clears it.
  const [movedNote, setMovedNote] = useState("");
  useEffect(() => {
    if (!movedNote) return;
    const clear = () => setMovedNote("");
    document.addEventListener("pointerdown", clear, true);
    document.addEventListener("keydown", clear, true);
    return () => {
      document.removeEventListener("pointerdown", clear, true);
      document.removeEventListener("keydown", clear, true);
    };
  }, [movedNote]);
  /**
   * NEO-220 — is the "throw this session away?" confirm on screen?
   *
   * Separate from `confirming` ("the save is in flight") on purpose: they are
   * opposite questions, and one flag for both would make Escape during a save
   * offer to discard the work being saved.
   */
  const [discardOpen, setDiscardOpen] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  /** The Pending heading: the subtitle's "N pending" lands here. */
  const pendingHeadingRef = useRef<HTMLHeadingElement | null>(null);
  /** Marketplace sides this fetch never asked: paused, or skipped. */
  const unaskedSources = useMemo(
    () =>
      sources
        .map((source) => source.key)
        .filter(
          (key) =>
            isMarketplaceSource(key) &&
            (pausedSides.includes(key) || skippedSides.includes(key)),
        ),
    [sources, pausedSides, skippedSides],
  );
  /** The Pending columns' grid: the desktop jump's first row is in here. */
  const pendingGridRef = useRef<HTMLDivElement | null>(null);
  /** Each Pending column's label ("SportLots (3)"), by source. */
  const columnLabelRefs = useRef<Partial<Record<SourceKey, HTMLHeadingElement | null>>>({});
  /**
   * The subtitle's "N pending": scroll to the pending work and put focus on
   * it. An in-view move, so nothing goes in history.
   *
   * Side by side (sm and up) that is the Pending heading, with every column
   * just below it. On a phone the columns stack, so the heading can sit over
   * an empty column with the work two columns down: there it lands on the
   * first column that holds anything.
   */
  const jumpToPending = useCallback(() => {
    const media = (query: string) =>
      typeof window.matchMedia === "function" && window.matchMedia(query).matches;
    const behavior: ScrollBehavior = media("(prefers-reduced-motion: reduce)") ? "auto" : "smooth";
    // Tailwind's `max-sm` (under 40rem), where PENDING's grid is one column.
    if (media("(max-width: 39.99rem)")) {
      const first = sources.find((source) => state.pending[source.key].length > 0);
      const target = (first && columnLabelRefs.current[first.key]) || pendingHeadingRef.current;
      if (!target) return;
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "start", behavior });
      return;
    }
    const heading = pendingHeadingRef.current;
    if (!heading) return;
    heading.focus({ preventScroll: true });
    // The heading to the top, then the first pending row up from under the
    // footer: below the heading's intro, search and toggles it can sit past
    // the body's bottom edge. Focus stays on the heading.
    heading.scrollIntoView?.({ block: "start", behavior: "auto" });
    // Every pending row (and no mapped one) carries "Make its own set".
    pendingGridRef.current
      ?.querySelector<HTMLElement>("[data-own-set]")
      ?.scrollIntoView?.({ block: "nearest", behavior });
  }, [sources, state.pending]);
  /** What had focus before this opened, so it can go back there on close
   *  rather than falling to `<body>` (WCAG 2.4.3) — matches CardPairingModal. */
  const triggerRef = useRef<HTMLElement | null>(null);
  // Default SL-side prefixes: full set name, set name with manufacturer
  // prefix stripped, plus any caller-supplied extras (typically the SL Base
  // anchor's name). De-duped and lowercased.
  // e.g. setName="Topps Chrome", mfg="Topps", extra=["Chrome"] → ["topps chrome", "chrome"]
  const defaultSlPrefixes = useMemo(() => {
    const setNorm = setName.trim().toLowerCase();
    const mfgNorm = manufacturer.trim().toLowerCase();
    const prefixes: string[] = [];
    const seen = new Set<string>();
    const push = (p: string) => {
      const v = p.trim().toLowerCase();
      if (v && !seen.has(v)) {
        seen.add(v);
        prefixes.push(v);
      }
    };
    if (setNorm) push(setNorm);
    if (mfgNorm && setNorm.startsWith(`${mfgNorm} `)) {
      push(setNorm.slice(mfgNorm.length + 1).trim());
    }
    for (const extra of extraSlPrefixes) push(extra);
    return prefixes;
  }, [setName, manufacturer, extraSlPrefixes]);

  // Each column's search box.
  const [filters, setFilters] = useState<BySource<string>>(() =>
    bySource(() => ""),
  );
  const setFilterOf = useCallback(
    (source: SourceKey, value: string) =>
      setFilters((prev) => ({ ...prev, [source]: value })),
    [],
  );
  const [showAllSl, setShowAllSl] = useState<boolean>(showAllSlInitially);
  // NEO-496 — the checklist column's "Show all": off, it lists the sections
  // this dialog's kind wants (the Base's runs for Parallels, the rest for
  // Inserts); on, every section not already linked.
  const [showAllChecklist, setShowAllChecklist] = useState<boolean>(showAllChecklistInitially);
  const sectionKindByKey = useMemo(
    () =>
      new Map(
        (checklist?.sections ?? []).map((section) => [
          section.sectionKey,
          section.kind,
        ]),
      ),
    [checklist],
  );
  const checklistScope = checklist?.scope ?? "all";
  // NEO-729 — card counts, only when the host handed `cardCounts` (the wizard). A marketplace
  // set's count is looked up by its platform id; a checklist section carries its own.
  const sectionCountByKey = useMemo(() => {
    const counts = new Map<string, number>();
    for (const section of checklist?.sections ?? []) {
      if (section.rowCount !== undefined) counts.set(section.sectionKey, section.rowCount);
    }
    for (const link of checklist?.rowLinks ?? []) {
      for (const section of link.sections) {
        if (section.rowCount !== undefined && !counts.has(section.sectionKey)) {
          counts.set(section.sectionKey, section.rowCount);
        }
      }
    }
    return counts;
  }, [checklist]);
  const countOf = (source: SourceKey, platformValue: string): number | undefined => {
    if (!cardCounts) return undefined;
    return source === "checklist"
      ? sectionCountByKey.get(platformValue)
      : cardCounts.get(`${source}:${platformValue}`);
  };
  const [readyFilter, setReadyFilter] = useState<string>("");
  // Reveal items that some NB set already maps. NOT a sharing concept —
  // mapping never consumed anything, this just keeps the default list short
  // by hiding what is already accounted for.
  const [showMapped, setShowMapped] = useState<BySource<boolean>>(() =>
    bySource(() => false),
  );

  // The "Show all" toggle controls the SL prefix filter only. The typed
  // query is applied as a secondary contains-search on top of whatever
  // the prefix filter selects (mirroring how the BSC filter works).
  const activeSlPrefixes = useMemo(() => {
    if (showAllSl) return [];
    return defaultSlPrefixes;
  }, [showAllSl, defaultSlPrefixes]);

  const queries = useMemo(
    () => bySource((source) => filters[source].trim().toLowerCase()),
    [filters],
  );

  // Filter pending columns by platformValue only. The same display value can
  // legitimately appear across variantTypes ("Inception" exists as both a Base
  // and a Parallel) — only the underlying platform identifier identifies a set.
  //
  // NOTE what is deliberately NOT here: nothing is hidden because some other NB
  // set already maps to it. `usedSlPlatformValues` scopes this modal to its own
  // level; within it, a marketplace set may be mapped by any number of NB sets.
  //
  // NEO-325 — in three steps, because the Base check needs two of them. The
  // SCOPE is what a column shows with its search box empty (other-level ids
  // and the SportLots prefix applied): that is what the check reaches. The
  // QUERIED list adds the search box: that is the check's priority. The
  // FILTERED list (below) then sets aside what does not match the Base.
  const scopedPending = useMemo(
    () =>
      bySource((source) =>
        state.pending[source].filter((item) => {
          if (usedBySource[source].has(item.platformValue)) return false;
          // The SportLots prefix filter: SportLots lists every variant type's
          // sets together, so its column opens on the ones named for this set.
          if (source === "sportlots") {
            const v = item.value.toLowerCase();
            if (
              activeSlPrefixes.length > 0 &&
              !activeSlPrefixes.some((p) => v.startsWith(p))
            ) {
              return false;
            }
          }
          // NEO-496 — the checklist column opens on the sections of this
          // dialog's kind (`checklist.scope`). A section the fetch did not
          // classify (none should be) is always listed.
          if (source === "checklist" && !showAllChecklist && checklistScope !== "all") {
            const kind = sectionKindByKey.get(item.platformValue);
            if (kind !== undefined && kind !== checklistScope) return false;
          }
          return true;
        }),
      ),
    [
      state.pending,
      activeSlPrefixes,
      usedBySource,
      showAllChecklist,
      checklistScope,
      sectionKindByKey,
    ],
  );

  const queriedPending = useMemo(
    () =>
      bySource((source) => {
        const query = queries[source];
        if (!query) return scopedPending[source];
        return scopedPending[source].filter((item) =>
          item.value.toLowerCase().includes(query),
        );
      }),
    [scopedPending, queries],
  );

  // NEO-325 — the Base check (see `baseCheck`). It runs over the columns
  // BEFORE anything is set aside, so a set keeps its verdict whether or not
  // it is on screen; closing the dialog cancels it. Marketplace sets only.
  const probeScope = useMemo(
    () => ({
      bsc: scopedPending.bsc.map((i) => i.platformValue),
      sportlots: scopedPending.sportlots.map((i) => i.platformValue),
    }),
    [scopedPending],
  );
  const probeView = useMemo(
    () => ({
      bsc: queriedPending.bsc.map((i) => i.platformValue),
      sportlots: queriedPending.sportlots.map((i) => i.platformValue),
    }),
    [queriedPending],
  );
  const probe = useBaseMatchProbe({
    client,
    variantTypeId: isOpen ? baseCheck?.variantTypeId : undefined,
    scope: probeScope,
    view: probeView,
  });
  const checksOn = probe.phase === "on";
  const probeChecks = probe.checks;
  const checkOf = useCallback(
    (source: SourceKey, platformValue: string): RowCheck | undefined =>
      checksOn && isMarketplaceSource(source)
        ? probeChecks.get(checkKey(source, platformValue))
        : undefined,
    [checksOn, probeChecks],
  );
  // Set aside: a VIEW filter only. The rows stay in Pending (reducer state)
  // and behind each column's "Show N that don't match the Base".
  const [showMismatched, setShowMismatched] = useState<BySource<boolean>>(() =>
    bySource(() => false),
  );
  const mismatched = useMemo(
    () =>
      bySource((source) =>
        checksOn
          ? queriedPending[source].filter((i) =>
              isMismatch(checkOf(source, i.platformValue)),
            )
          : [],
      ),
    [checksOn, queriedPending, checkOf],
  );

  // NEO-325 (a11y) — a picked Pending row the Base check sets aside while
  // its column's set-aside rows are hidden is no longer on screen, so it is
  // no longer picked: otherwise the next click would pair with a row the
  // operator cannot see. Derived (never an effect), so no render ever holds
  // it; the toggle clears it for good (below), so revealing the group never
  // brings back a pick the operator did not see made. A row of the
  // "already mapped" reveal carrying the same id still shows it, so it stays.
  const picks = useMemo<Picks>(() => {
    const out: Picks = {};
    for (const source of SOURCE_KEYS) {
      const platformValue = storedPicks[source];
      if (platformValue === undefined) continue;
      if (
        !showMismatched[source] &&
        isMismatch(checkOf(source, platformValue)) &&
        state.pending[source].some((i) => i.platformValue === platformValue)
      ) {
        const query = queries[source];
        const mappedShown =
          showMapped[source] &&
          state.ready.some((set) =>
            set.links[source].some(
              (i) =>
                i.platformValue === platformValue &&
                (!query || i.value.toLowerCase().includes(query)),
            ),
          );
        if (!mappedShown) continue;
      }
      out[source] = platformValue;
    }
    return out;
  }, [
    storedPicks,
    showMismatched,
    checkOf,
    state.pending,
    state.ready,
    showMapped,
    queries,
  ]);

  const filteredPending = useMemo(
    () =>
      bySource((source) => {
        if (mismatched[source].length === 0) return queriedPending[source];
        const out = new Set(mismatched[source].map((i) => i.platformValue));
        return queriedPending[source].filter((i) => !out.has(i.platformValue));
      }),
    [queriedPending, mismatched],
  );

  // A real reconcile can hold a dozen-plus Ready sets, which pushes Pending out
  // of reach — the dialog body is its own scroller, so there is no getting back
  // to it without a lot of wheel. Filtering by OUR title or by any mapped
  // item's name keeps both halves usable, and it is how an operator finds
  // the one set they came to fix.
  const readyQuery = useMemo(
    () => readyFilter.trim().toLowerCase(),
    [readyFilter],
  );
  const filteredReady = useMemo(() => {
    if (!readyQuery) return state.ready;
    return state.ready.filter(
      (set) =>
        set.title.toLowerCase().includes(readyQuery) ||
        SOURCE_KEYS.some((source) =>
          set.links[source].some((i) => i.value.toLowerCase().includes(readyQuery)),
        ),
    );
  }, [state.ready, readyQuery]);

  // One entry per item already mapped by some NB set, carrying the titles
  // that map it so the operator can see where it is in use.
  const mappedItems = useCallback(
    (source: SourceKey): Array<{ item: PlatformItem; usedBy: string[] }> => {
      const byPv = new Map<string, { item: PlatformItem; usedBy: string[] }>();
      for (const set of state.ready) {
        for (const item of set.links[source]) {
          const hit = byPv.get(item.platformValue);
          if (hit) hit.usedBy.push(set.title);
          else byPv.set(item.platformValue, { item, usedBy: [set.title] });
        }
      }
      return [...byPv.values()];
    },
    [state.ready],
  );

  // Resolve a dragged/clicked item by its id, whether it is still pending or
  // already mapped somewhere. NEO-325: by id ONLY — a name is not an
  // identity, and SportLots reuses names across distinct sets.
  const resolveItem = useCallback(
    (source: SourceKey, platformValue: string): PlatformItem | undefined => {
      const pending = state.pending[source].find(
        (i) => i.platformValue === platformValue,
      );
      if (pending) return pending;
      for (const set of state.ready) {
        const hit = set.links[source].find(
          (i) => i.platformValue === platformValue,
        );
        if (hit) return hit;
      }
      return undefined;
    },
    [state.pending, state.ready],
  );

  // NEO-716 — the picks as items, in column order. A pick whose item has gone
  // (made into a set some other way) is not one.
  const itemsOfPicks = useCallback(
    (held: Picks): SourcedItem[] =>
      SOURCE_KEYS.flatMap((source) => {
        const platformValue = held[source];
        const item =
          platformValue === undefined ? undefined : resolveItem(source, platformValue);
        return item ? [{ source, item }] : [];
      }),
    [resolveItem],
  );
  const pickedItems = useMemo(() => itemsOfPicks(picks), [itemsOfPicks, picks]);
  // The columns a set is made across: shown, asked, and holding at least one
  // item that can be picked (a set-aside row counts once its group is revealed).
  // The column's search box is a view and never counts: a column whose pending
  // rows the search hides is still a column a set is made across, so a search
  // can never turn two picks into a set that skipped a column.
  const eligibleSources = useMemo(
    () =>
      shownSources
        .map((source) => source.key)
        .filter(
          (key) =>
            !unaskedSources.includes(key) &&
            scopedPending[key].some(
              (item) => showMismatched[key] || !isMismatch(checkOf(key, item.platformValue)),
            ),
        ),
    [shownSources, unaskedSources, scopedPending, showMismatched, checkOf],
  );
  // NEO-325 (D2) — which names more than one distinct item in a source
  // carries, so only those rows show their id. Computed over the WHOLE source
  // (Pending plus every item mapped in Ready), never the filtered view: a
  // suffix that came and went as the operator typed would make the same row
  // read differently from one keystroke to the next.
  const dups = useMemo<SourceDups>(() => {
    // NEO-325 — plus every name the FETCH called a twin, judged on the
    // marketplace's whole list: a twin whose namesake never reached this
    // dialog still needs its id to be told from that namesake elsewhere.
    const twins: BySource<readonly string[] | undefined> = {
      bsc: twinIds?.bsc,
      sportlots: twinIds?.sportlots,
      checklist: undefined,
    };
    const withTwins = (
      items: PlatformItem[],
      ids: readonly string[] | undefined,
    ): Set<string> => {
      const out = duplicateNames(items);
      if (!ids || ids.length === 0) return out;
      const twin = new Set(ids);
      for (const item of items) {
        if (twin.has(item.platformValue)) out.add(nameKey(item.value));
      }
      return out;
    };
    return bySource((source) =>
      withTwins(
        [...state.pending[source], ...state.ready.flatMap((set) => set.links[source])],
        twins[source],
      ),
    );
  }, [state.pending, state.ready, twinIds]);

  // The Ready sets as the title-clash and shared-title helpers read them:
  // their marketplace links under the helpers' `bsc`/`sl` names.
  const clashView = useMemo(
    () =>
      state.ready.map((set) => ({
        key: set.key,
        title: set.title,
        ownSet: set.ownSet,
        bsc: set.links.bsc,
        sl: set.links.sportlots,
      })),
    [state.ready],
  );

  // NEO-325 — Ready rows' names for their own controls. Over EVERY Ready set,
  // never the filtered view, for the same reason as `dups` above.
  const readyLabels = useMemo(
    () => sharedTitleLabels(clashView),
    [clashView],
  );
  const readyLabelOf = useCallback(
    (set: ReadySet) => readyLabels.get(set.key) ?? set.title,
    [readyLabels],
  );

  // NEO-325 — Save is blocked while two sets would save under one title
  // (`readyTitleClashes`). A Ready row's title draft is NOT dispatched per
  // keystroke — a RENAME per letter would re-render every row and column of
  // the dialog — so the live drafts are kept in a ref, and `titleDraftView`,
  // the copy the render reads, is replaced only when a keystroke changes the
  // answer (starts or ends a clash, or changes what its sentence says) and on
  // every commit or revert. Save therefore re-enables the moment the titles
  // differ, at one render per change of answer rather than one per letter.
  const titleDraftsRef = useRef<Map<string, string>>(new Map());
  const shownDraftsRef = useRef<ReadonlyMap<string, string>>(new Map());
  const [titleDraftView, setTitleDraftView] = useState<
    ReadonlyMap<string, string>
  >(() => new Map());
  const titleClashes = useMemo(
    () => readyTitleClashes(clashView, titleDraftView, savedSiblings),
    [clashView, titleDraftView, savedSiblings],
  );
  const handleTitleDraft = useCallback(
    (key: string, draft: string | null) => {
      const drafts = titleDraftsRef.current;
      if (draft === null) {
        // A blur after Enter or Escape already cleared this row's draft.
        if (!drafts.has(key)) return;
        drafts.delete(key);
      } else {
        drafts.set(key, draft);
      }
      const answerOf = (view: ReadonlyMap<string, string>) =>
        titleClashSignature(readyTitleClashes(clashView, view, savedSiblings));
      if (draft !== null && answerOf(shownDraftsRef.current) === answerOf(drafts)) {
        return;
      }
      const next = new Map(drafts);
      shownDraftsRef.current = next;
      setTitleDraftView(next);
    },
    [clashView, savedSiblings],
  );
  const clashBaseId = useId();
  const clashMessageIdOf = (index: number) => `${clashBaseId}-title-clash-${index}`;
  // Ready key → the id of the sentence that names its clash.
  const clashMessageIdByKey = useMemo(() => {
    const byKey = new Map<string, string>();
    titleClashes.forEach((clash, index) => {
      for (const key of clash.readyKeys) {
        byKey.set(key, `${clashBaseId}-title-clash-${index}`);
      }
    });
    return byKey;
  }, [titleClashes, clashBaseId]);
  const saveBlockedByTitles = titleClashes.length > 0;
  const clashMessageOf = useCallback(
    (clash: (typeof titleClashes)[number]) => titleClashMessage(clash, parentPath),
    [parentPath],
  );
  const twinNoticeId = useId();

  // Mouse and touch, not PointerSensor: a touch drag starts on a 180ms hold,
  // so a swipe still scrolls the list and a tap still clicks. PointerSensor
  // lost every touch drag to the browser's own scroll (no `touch-action`).
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );

  // What a screen reader hears during a drag. dnd-kit's defaults speak the raw
  // dnd id ("Picked up draggable item sl-11"); these speak the item the way
  // its row reads, id suffix and all for a twin, and the set it lands on.
  const announcements = useMemo<Announcements>(() => {
    const labelOf = (id: UniqueIdentifier): string | null => {
      const ref = parseItemDndId(String(id));
      if (!ref) return null;
      const item = resolveItem(ref.source, ref.platformValue);
      return item ? sourceItemLabel(item, ref.source, dups) : null;
    };
    const readySetOf = (id: UniqueIdentifier): ReadySet | undefined => {
      const raw = String(id);
      if (!raw.startsWith("ready-")) return undefined;
      const key = raw.slice("ready-".length);
      return state.ready.find((s) => s.key === key);
    };
    // Mirrors handleDragEnd: what this drop does, said before it happens.
    const outcome = (
      active: Active,
      over: Over | null,
    ):
      | { kind: "attach"; set: ReadySet; already: boolean }
      | { kind: "refused"; set: ReadySet }
      | { kind: "pair"; other: string; makes: boolean }
      | { kind: "none"; other: string | null; sameSource?: SourceKey } => {
      if (!over || over.id === active.id) return { kind: "none", other: null };
      const set = readySetOf(over.id);
      const ref = parseItemDndId(String(active.id));
      if (set && ref && ref.source === "checklist" && set.checklistLinksUnknown) {
        return { kind: "refused", set };
      }
      if (set && ref) {
        return {
          kind: "attach",
          set,
          already: set.links[ref.source].some(
            (i) => i.platformValue === ref.platformValue,
          ),
        };
      }
      const overRef = parseItemDndId(String(over.id));
      const other = labelOf(over.id);
      if (ref && overRef && other && overRef.source !== ref.source) {
        // Dropping picks both; the set is made only if that reaches every column.
        const makes = picksMakeSet(
          itemsOfPicks({
            ...picks,
            [ref.source]: ref.platformValue,
            [overRef.source]: overRef.platformValue,
          }),
          eligibleSources,
        );
        return { kind: "pair", other, makes };
      }
      return { kind: "none", other, sameSource: ref?.source };
    };
    return {
      onDragStart: ({ active }) => {
        const label = labelOf(active.id);
        return label ? `Picked up ${label}.` : undefined;
      },
      onDragOver: ({ active, over }) => {
        const label = labelOf(active.id);
        if (!label) return undefined;
        if (over && over.id === active.id) {
          return `${label} is back where it started.`;
        }
        const next = outcome(active, over);
        if (next.kind === "attach") {
          return next.already
            ? `${label} is over ${readyLabelOf(next.set)}, which already has it.`
            : `${label} is over ${readyLabelOf(next.set)}. Drop to add it to that set.`;
        }
        if (next.kind === "pair") {
          return next.makes
            ? `${label} is over ${next.other}. Drop to make them one set.`
            : `${label} is over ${next.other}. Drop to pick both.`;
        }
        if (next.kind === "refused") {
          return `${label} is over ${readyLabelOf(next.set)}. ${checklistRefusal(readyLabelOf(next.set))}`;
        }
        return next.other
          ? `${label} is over ${next.other}, from the same ${
              next.sameSource === "checklist" ? "checklist" : "marketplace"
            }. Dropping here changes nothing.`
          : `${label} is not over anywhere it can be dropped.`;
      },
      onDragEnd: ({ active, over }) => {
        const label = labelOf(active.id);
        if (!label) return undefined;
        const next = outcome(active, over);
        if (next.kind === "attach") {
          return next.already
            ? `${readyLabelOf(next.set)} already has ${label}. Nothing changed.`
            : `Dropped ${label} on ${readyLabelOf(next.set)}.`;
        }
        if (next.kind === "pair") {
          return next.makes
            ? `Dropped ${label} on ${next.other}. They are now one set.`
            : `Dropped ${label} on ${next.other}. Both are picked.`;
        }
        if (next.kind === "refused") {
          return `Dropped ${label}. Nothing changed. ${checklistRefusal(readyLabelOf(next.set))}`;
        }
        return `Dropped ${label}. Nothing changed.`;
      },
      onDragCancel: ({ active }) => {
        const label = labelOf(active.id);
        return label ? `Put ${label} back. Nothing changed.` : undefined;
      },
    };
  }, [resolveItem, dups, state.ready, readyLabelOf, itemsOfPicks, picks, eligibleSources]);

  // Each column's search box, so focus can be put back there.
  const [filterRefs] = useState(() =>
    bySource(() => React.createRef<HTMLInputElement>()),
  );

  /**
   * NEO-300 — keep focus in the column after its row (or all its rows) leave.
   *
   * The pressed button unmounts with its row, which drops focus to <body> —
   * a keyboard operator working down a column would be thrown out of it on
   * every press. Next row's button (the one that slid into the pressed one's
   * place), else the last one, else the column's filter.
   *
   * NEO-716 (Jason: "Do not move focus at all when selecting"): this is the only
   * focus a select / pair / attach / "Make its own set" runs. It never moves
   * focus anywhere new; it only holds the column's place after the focused row
   * (or the picks bar's Keep / Clear) is gone, and with `onlyIfDropped` does
   * nothing while the focused element is still there.
   */
  // NEO-724: with nothing left pending the wizard folds Pending to its header, so a column's search box
  // is not there to take focus; the header's toggle does.
  const pendingToggleRef = useRef<HTMLButtonElement | null>(null);
  // Set when the toggle unmounts while it holds focus (an item came back to Pending); see the effect below.
  const pendingToggleHadFocusRef = useRef(false);
  // A callback ref, because its cleanup runs while the node is still in the document, so focus can be read.
  const setPendingToggle = useCallback((node: HTMLButtonElement | null) => {
    pendingToggleRef.current = node;
    if (!node) return;
    return () => {
      if (document.activeElement === node) pendingToggleHadFocusRef.current = true;
      pendingToggleRef.current = null;
    };
  }, []);
  // Whether focus sat in Pending's columns when the last select / pair ran (before its commit). The fold
  // effect only moves focus for a focus the columns lost, never one that was elsewhere (NEO-716).
  const focusWasInPendingRef = useRef(false);
  const refocusColumn = useCallback(
    (source: SourceKey, index: number, onlyIfDropped = false) => {
      focusWasInPendingRef.current = !!pendingGridRef.current?.contains(document.activeElement);
      requestAnimationFrame(() => {
        // Only when the focused control went away with its row: anywhere else the
        // operator put focus there, and nothing here moves it.
        if (onlyIfDropped) {
          const active = document.activeElement;
          if (active && active !== document.body && active.isConnected) return;
        }
        const buttons = dialogRef.current?.querySelectorAll<HTMLElement>(
          `button[data-own-set="${SOURCE_TOKEN[source]}"]`,
        );
        const next =
          buttons && buttons.length > 0
            ? buttons[Math.min(index, buttons.length - 1)]
            : filterRefs[source].current;
        // preventScroll: the next row sits where the pressed one was, so nothing moves.
        (next && !next.closest("[hidden]") ? next : pendingToggleRef.current)?.focus({ preventScroll: true });
      });
    },
    [filterRefs],
  );

  // NEO-716 (a11y) — what the dialog says aloud after a click. One polite line,
  // always mounted. A repeat of the same words alternates a trailing no-break
  // space so the region still changes, and is spoken again.
  const [said, setSaid] = useState({ text: "", flip: false });
  const say = useCallback(
    (text: string) =>
      setSaid((prev) => ({ text, flip: prev.text === text && !prev.flip })),
    [],
  );
  const spoken = said.flip ? `${said.text}\u00a0` : said.text;
  const itemsLabel = useCallback(
    (items: readonly SourcedItem[]) =>
      items.map((p) => sourceItemLabel(p.item, p.source, dups)).join(" + "),
    [dups],
  );

  // NEO-716 (a11y) — where a pending row sits: its column and its place among that
  // column's "Make its own set" buttons, which `refocusColumn` finds again by DOM order.
  const placeOf = useCallback((el: Element | null | undefined): ColumnPlace | null => {
    const button = el
      ?.closest("[data-pick-keep]")
      ?.querySelector<HTMLElement>("button[data-own-set]");
    const source = SOURCE_KEYS.find((key) => SOURCE_TOKEN[key] === button?.dataset.ownSet);
    if (!button || !source) return null;
    const all = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(
        `button[data-own-set="${SOURCE_TOKEN[source]}"]`,
      ) ?? [],
    );
    return { source, index: Math.max(0, all.indexOf(button)) };
  }, []);
  /** The row last picked by a click, or the row a drag started on. */
  const lastPickPlaceRef = useRef<ColumnPlace | null>(null);
  const dragPlaceRef = useRef<ColumnPlace | null>(null);

  // Picks in: make the set at once when they reach every eligible column,
  // otherwise hold them (only the ones that still resolve). `place` is where the
  // focused row sat: when it leaves with the set, focus stays in its column.
  // `click` is set for a click (a drag has its own announcements): what it says.
  const applyPicks = useCallback(
    (
      next: Picks,
      place: ColumnPlace | null,
      click?: { picked?: SourcedItem; unpicked?: boolean },
    ) => {
      const items = itemsOfPicks(next);
      if (picksMakeSet(items, eligibleSources)) {
        dispatch({ type: "PROMOTE_GROUP", items });
        setPicks({});
        if (click) say(`Made a set from ${itemsLabel(items)}.`);
        if (place) refocusColumn(place.source, place.index, true);
        return;
      }
      const held: Picks = {};
      for (const { source, item } of items) held[source] = item.platformValue;
      setPicks(held);
      if (click?.picked) {
        say(
          `Picked ${itemsLabel([click.picked])}. ${items.length} of ${eligibleSources.length} columns.`,
        );
      } else if (click?.unpicked) {
        say("Pick cleared.");
      }
    },
    [itemsOfPicks, eligibleSources, itemsLabel, say, refocusColumn],
  );

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      setActiveDragId(event.active.id as string);
      // NEO-716 (Jason: "Do not move focus at all when selecting"): the drop holds the column's place
      // only for a focus the drag took away with its row. A mouse press does not focus a button in
      // Safari and Firefox, so a mouse drag that started with focus elsewhere never gets one: the
      // place is kept only when the row held focus at the start, or the drag began on the keyboard.
      const { activatorEvent } = event;
      const target = activatorEvent.target;
      const row = target instanceof Element ? target.closest("[data-pick-keep]") : null;
      const focus = document.activeElement;
      const focusInRow = !!row && !!focus && row.contains(focus);
      const fromKeyboard = activatorEvent instanceof KeyboardEvent;
      dragPlaceRef.current =
        target instanceof Element && (focusInRow || fromKeyboard) ? placeOf(target) : null;
    },
    [placeOf],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setActiveDragId(null);
      const { active, over } = event;
      if (!over) return;

      const activeId = active.id as string;
      const overId = over.id as string;

      const activeRef = parseItemDndId(activeId);
      if (!activeRef) return;
      const activeSource = activeRef.source;
      const activeItem = resolveItem(activeSource, activeRef.platformValue);
      if (!activeItem) return;

      // Dropped on a Ready set → join it.
      if (overId.startsWith("ready-")) {
        dispatch({
          type: "ATTACH",
          key: overId.slice("ready-".length),
          source: activeSource,
          item: activeItem,
        });
        const place = dragPlaceRef.current;
        if (place) refocusColumn(place.source, place.index, true);
        return;
      }

      // Dropped on another source's pending item → both are picked, as if
      // clicked one after the other.
      const overRef = parseItemDndId(overId);
      if (!overRef || overRef.source === activeSource) return;
      const overItem = resolveItem(overRef.source, overRef.platformValue);
      if (!overItem) return;

      applyPicks(
        {
          ...picks,
          [activeSource]: activeRef.platformValue,
          [overRef.source]: overRef.platformValue,
        },
        dragPlaceRef.current,
      );
    },
    [resolveItem, applyPicks, picks, refocusColumn],
  );

  // Click-to-pick, the keyboard-reachable mirror of the drags above.
  const handlePendingClick = useCallback(
    (source: SourceKey, platformValue: string, row: Element) => {
      const next: Picks = { ...picks };
      const unpicked = next[source] === platformValue;
      if (unpicked) delete next[source];
      else next[source] = platformValue;
      const rowPlace = placeOf(row);
      if (!unpicked && rowPlace) lastPickPlaceRef.current = rowPlace;
      const item = resolveItem(source, platformValue);
      // Focus is held for the row that has it, which may not be the one just clicked.
      applyPicks(next, placeOf(document.activeElement), {
        picked: !unpicked && item ? { source, item } : undefined,
        unpicked,
      });
    },
    [picks, applyPicks, placeOf, resolveItem],
  );

  // The column the picks bar's Keep / Clear hand focus back to when they go: the last
  // pick's (the row picked last if it is still picked, else the last picked column).
  const picksPlace = useCallback((): ColumnPlace | null => {
    // Only when focus is in the bar, which is about to go: anywhere else it is not lost.
    if (!document.activeElement?.closest('[role="group"][data-pick-keep]')) return null;
    const last = lastPickPlaceRef.current;
    if (last && picks[last.source] !== undefined) return last;
    const lastItem = pickedItems[pickedItems.length - 1];
    return lastItem ? { source: lastItem.source, index: 0 } : null;
  }, [picks, pickedItems]);

  const clearPicks = useCallback(() => {
    const place = picksPlace();
    setPicks({});
    say("Picks cleared.");
    if (place) refocusColumn(place.source, place.index, true);
  }, [picksPlace, say, refocusColumn]);

  // NEO-716: clicking off. A click on a pick target, a control or a field is theirs;
  // a click on the scrollbar (it lands on the scrolling body itself) is not a click
  // on the page; one that ends a drag is the drag's.
  const handleClickOff = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (activeDragId) return;
      const target = e.target as Element;
      if (target.closest(PICK_KEEP_SELECTOR)) return;
      if (target === e.currentTarget) {
        const { offsetX, offsetY } = e.nativeEvent;
        if (
          offsetX > e.currentTarget.clientWidth ||
          offsetY > e.currentTarget.clientHeight
        ) {
          return;
        }
      }
      if (Object.keys(picks).length > 0) say("Picks cleared.");
      setPicks((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    },
    [activeDragId, picks, say],
  );

  // A Ready set clicked while picks exist: every pick joins it.
  const handleAttachClick = useCallback(
    (key: string) => {
      for (const { source, item } of pickedItems) {
        dispatch({ type: "ATTACH", key, source, item });
      }
      const target = state.ready.find((set) => set.key === key);
      if (target && pickedItems.length > 0) {
        say(`Added ${itemsLabel(pickedItems)} to ${readyLabelOf(target)}.`);
      }
      // A pending row that had focus leaves with its pick; a Ready control keeps it.
      const place = placeOf(document.activeElement);
      setPicks({});
      if (place) refocusColumn(place.source, place.index, true);
    },
    [pickedItems, state.ready, say, itemsLabel, readyLabelOf, placeOf, refocusColumn],
  );

  // "Keep": the picks, fewer than every column, become one set.
  const handleKeepPicks = useCallback(() => {
    const place = picksPlace();
    if (pickedItems.length >= 2) {
      dispatch({ type: "PROMOTE_GROUP", items: pickedItems });
      say(`Made a set from ${itemsLabel(pickedItems)}.`);
    }
    setPicks({});
    if (place) refocusColumn(place.source, place.index, true);
  }, [pickedItems, picksPlace, say, itemsLabel, refocusColumn]);

  /**
   * NEO-325 (a11y, WCAG 2.4.3) — a verdict that sets a row aside takes the
   * row out of its column under the operator. If focus was on it (its handle
   * or its "Make its own set"), the browser drops it to <body>, outside this
   * aria-modal dialog. Park it on that column's "Show N that don't match the
   * Base", which just appeared or grew and says where the row went. Only when
   * focus really was dropped; anywhere else, the operator put it there.
   */
  const mismatchCountsRef = useRef<BySource<number>>(bySource(() => 0));
  /** The column focus was last in (`onFocusCapture`), for when several grew. */
  const lastFocusSourceRef = useRef<SourceKey | null>(null);
  useEffect(() => {
    const prev = mismatchCountsRef.current;
    const grown = SOURCE_KEYS.filter(
      (source) => mismatched[source].length > prev[source],
    );
    // Several at once: the column focus was last in, else the last of them.
    const lastFocus = lastFocusSourceRef.current;
    const grew: SourceKey | null =
      grown.length > 1
        ? lastFocus && grown.includes(lastFocus)
          ? lastFocus
          : grown[grown.length - 1]
        : (grown[0] ?? null);
    mismatchCountsRef.current = bySource((source) => mismatched[source].length);
    if (!grew || !isOpen) return;
    if (document.activeElement !== document.body) return;
    dialogRef.current
      ?.querySelector<HTMLElement>(
        `button[data-base-toggle="${SOURCE_TOKEN[grew]}"]`,
      )
      ?.focus();
  }, [mismatched, isOpen]);

  const mismatchGroupBaseId = useId();
  const reasonBaseId = useId();
  /** A row's reason line id. Marketplace ids are made safe for an IDREF list. */
  const reasonIdOf = (source: SourceKey, platformValue: string) =>
    `${reasonBaseId}-reason-${SOURCE_TOKEN[source]}-${platformValue.replace(
      /[^A-Za-z0-9_-]/g,
      (c) => `_${c.charCodeAt(0)}_`,
    )}`;

  const handlePromoteSolo = useCallback(
    (source: SourceKey, platformValue: string, index: number) => {
      const item = resolveItem(source, platformValue);
      if (item) dispatch({ type: "PROMOTE_SOLO", source, item });
      setPicks({});
      refocusColumn(source, index);
    },
    [resolveItem, refocusColumn],
  );

  const handleConfirm = useCallback(async () => {
    // NEO-325: Save is aria-disabled (not removed from the tab order) while
    // titles clash, so a press still arrives here. It must not save; it
    // takes the operator to the first title that needs a new name instead
    // (a press that did nothing at all read as a broken button).
    if (saveBlockedByTitles) {
      dialogRef.current
        ?.querySelector<HTMLElement>('input[aria-invalid="true"]')
        ?.focus();
      return;
    }
    setConfirming(true);
    try {
      const items: ReconciledResult["items"] = state.ready.map((set) => {
        // Marketplace ids go to `platformData`, one key per marketplace with
        // any, and each id's display name to `platformLabels`.
        const platformData: ReconciledResult["items"][number]["platformData"] = {};
        const platformLabels: Partial<
          Record<MarketplaceSourceKey, { id: string; label: string }[]>
        > = {};
        for (const source of sources) {
          if (source.kind !== "marketplace") continue;
          const linked = set.links[source.key];
          if (linked.length === 0) continue;
          platformData[source.key] = linked.map((i) => i.platformValue);
          platformLabels[source.key] = linked.map((i) => ({
            id: i.platformValue,
            label: i.value,
          }));
        }
        // A set whose title was cleared takes its first linked item's name.
        let fallbackTitle = "";
        for (const source of sources) {
          const first = set.links[source.key][0];
          if (first?.value) {
            fallbackTitle = defaultTitleOf(source.key, first);
            break;
          }
        }

        // NEO-496 — the checklist sections, only when Save must say them: a
        // new set holding any, or a saved row whose links were known and
        // changed here. Absent leaves the row's links exactly as they are,
        // which is the only safe answer for links nobody here could see.
        const sectionKeys = set.links.checklist.map((i) => i.platformValue);
        let checklistSectionKeys: string[] | undefined;
        if (hasChecklist && !set.checklistLinksUnknown) {
          if (set.existingId === undefined) {
            if (sectionKeys.length > 0) checklistSectionKeys = sectionKeys;
          } else {
            const saved = savedChecklistKeys.get(set.key) ?? [];
            if (!sameKeys(saved, sectionKeys)) checklistSectionKeys = sectionKeys;
          }
        }
        const hasMarketplaceId = Object.keys(platformData).length > 0;

        return {
          // Undefined for a set built in this dialog, which is exactly right:
          // the store then falls through to its id/value matcher.
          existingId: set.existingId,
          value: set.title.trim() || fallbackTitle,
          platformData,
          ...(Object.keys(platformLabels).length > 0 ? { platformLabels } : {}),
          metadata: set.metadata,
          // NEO-325: a set the operator made its own is matched by identity
          // only, so a SportLots twin saved after its namesake is stored as
          // its own row rather than withheld against the namesake by name.
          // NEO-496: a new set from the checklist alone has no id to be
          // matched by, so it too is its own set rather than a name match.
          ...(set.ownSet ||
          (set.existingId === undefined &&
            !hasMarketplaceId &&
            checklistSectionKeys !== undefined)
            ? { identityOnly: true as const }
            : {}),
          ...(checklistSectionKeys !== undefined ? { checklistSectionKeys } : {}),
          // NEO-729 — only a set that is still unsaved, and only when the
          // caller offered the control.
          ...(insertPlacement !== undefined &&
          set.existingId === undefined &&
          placements[set.key] !== undefined
            ? { placement: placements[set.key] }
            : {}),
        };
      });

      // Anything left in Pending is intentionally discarded — SL especially
      // returns siblings from other variantTypes that don't belong here.
      await onConfirm({ items });
    } finally {
      setConfirming(false);
    }
  }, [
    state,
    onConfirm,
    saveBlockedByTitles,
    sources,
    hasChecklist,
    savedChecklistKeys,
    insertPlacement,
    placements,
  ]);

  /**
   * NEO-220 — how much of this session a dismissal would throw away.
   *
   * A diff against the seeded state, not a counter: the modal opens with a
   * screenful of Ready sets restored from `existingRows`, so "the list is not
   * empty" says nothing about whether the operator has done anything.
   * `countReconciliationEdits` is pure and separately tested; it reads each
   * set's links as one list per source.
   */
  const pendingEdits = useMemo(() => {
    const editView = (s: ReconciliationState) => ({
      ready: s.ready.map((set) => ({
        key: set.key,
        title: set.title,
        metadata: set.metadata,
        // NEO-729 — the same rule that decides whether the set's placement
        // is sent: an unsaved Ready set the control is offered on.
        placed:
          insertPlacement !== undefined &&
          set.existingId === undefined &&
          placements[set.key] !== undefined,
        ...set.links,
      })),
    });
    return countReconciliationEdits(editView(initialState), editView(state));
  }, [initialState, state, insertPlacement, placements]);

  /**
   * The single door out. Backdrop click, footer Cancel and root Escape all come
   * through here, so the "was anything lost?" question is asked once rather
   * than three times — and cannot be forgotten on the next path someone adds.
   *
   * The backdrop is the reason this dialog needed the guard most: a reconcile
   * of a real set is twenty minutes of dragging, and one stray click outside
   * the panel ended it silently.
   */
  const requestClose = useCallback(() => {
    if (confirming) return;
    if (pendingEdits === 0) {
      onClose();
      return;
    }
    setDiscardOpen(true);
  }, [confirming, onClose, pendingEdits]);

  /**
   * a11y: `aria-modal="true"` is a promise that focus starts inside and stays
   * inside. It starts here, on the container, so the first Tab lands on the
   * dialog's own first control rather than wherever the operator had been on
   * the page behind.
   *
   * Trigger is captured and restored on close (mirrors CardPairingModal's own
   * effect) — without it, closing this dialog (Cancel, Confirm, or the
   * discard confirm) drops focus to `<body>` instead of back to whatever
   * button opened it (WCAG 2.4.3).
   */
  useEffect(() => {
    // Embedded in a wizard step, the host owns focus: nothing is grabbed on
    // open and nothing restored on close.
    if (!isOpen || presentation === "embedded") return;
    triggerRef.current = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => {
      if (triggerRef.current?.isConnected) triggerRef.current.focus();
    };
  }, [isOpen, presentation]);

  // NEO-681: embedded, the dialog replaces the "Syncing" card (or its loading line), which
  // takes focus with it; when that leaves focus on the page body, the heading takes it.
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    if (presentation !== "embedded") return;
    const active = document.activeElement;
    if (!active || active === document.body) headingRef.current?.focus({ preventScroll: true });
  }, [presentation]);

  // Find the dragged item for the overlay. Resolved by id, like the drop, so
  // the overlay names the item that will actually land.
  const activeDragItem = useMemo(() => {
    if (!activeDragId) return null;
    const ref = parseItemDndId(activeDragId);
    if (!ref) return null;
    const item = resolveItem(ref.source, ref.platformValue);
    const source = sourceByKey.get(ref.source);
    return item && source ? { item, source } : null;
  }, [activeDragId, resolveItem, sourceByKey]);

  // The items a Ready row's "Add … to this set" would attach, for its label.
  const attachHint =
    pickedItems.length > 0
      ? pickedItems.map((p) => sourceItemLabel(p.item, p.source, dups)).join(" + ")
      : undefined;
  const pickedChecklist = pickedItems.some((p) => p.source === "checklist");

  // The panes (embedded only: Ready on top, the source columns below) scroll on their own from lg up
  // (the step gives the body a height); below lg the body is one scroller (md) or the page is (below md),
  // so a pane there is neither a region nor a tab stop. Three columns need lg's width to stand side by side.
  const lgUp = useMediaQuery("(min-width: 64rem)");
  const scrollingPanes = presentation === "embedded" && lgUp;
  // NEO-716 (a11y, SC 2.4.11): the sticky picks bar must not hide the row a keyboard focus scrolls to.
  // Below md the page scrolls and the bar sticks to the screen beside the wizard's footer, so the bar
  // publishes its height for the shell's scroll padding (`html`'s) to count. From md to lg the body is
  // the scroller and the bar sticks inside it, where `html`'s padding does not reach: the body's own
  // scroll padding is the bar's height.
  const mdUp = useMediaQuery("(min-width: 48rem)");
  const [picksBarEl, setPicksBarEl] = useState<HTMLDivElement | null>(null);
  const bodyScrollerRef = useRef<HTMLDivElement | null>(null);
  usePublishedHeight(picksBarEl, PICKS_BAR_HEIGHT_VAR, !mdUp);
  useLayoutEffect(() => {
    const scroller = bodyScrollerRef.current;
    if (!picksBarEl || !scroller || !mdUp) return;
    const pad = () => {
      scroller.style.scrollPaddingBottom = `${Math.ceil(picksBarEl.getBoundingClientRect().height) + BAR_GAP_PX}px`;
    };
    pad();
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(pad);
    resized?.observe(picksBarEl);
    return () => {
      resized?.disconnect();
      scroller.style.scrollPaddingBottom = "";
    };
  }, [picksBarEl, mdUp]);
  // NEO-716: inline in the wizard, at every width, the Ready header folds its body away. It starts folded
  // (Jason: "ready should be collapsed by default as I expect that it is rare to want to see whats in it").
  // NEO-724: unless the host asks for it open. Local state only.
  const [readyOpen, setReadyOpen] = useState(readyInitiallyOpen);
  const readyBodyId = useId();
  const readyHintId = useId();
  // NEO-724: inline in the wizard, a Pending with nothing in it folds to its header so Ready takes the
  // room; the header opens it again (the "already mapped" reveal lives in there). Local state only.
  const [pendingOpen, setPendingOpen] = useState(false);
  const pendingBodyId = useId();
  const readyCollapsible = presentation === "embedded";
  const readyCollapsed = readyCollapsible && !readyOpen;
  const readyHeldHint = readyCollapsed && pickedItems.length > 0;
  // NEO-716: a set made while Ready is folded flashes its count for a moment, so the work is seen to land.
  // Derived from the Ready list growing (never an effect), cleared by a timer.
  const [readySeen, setReadySeen] = useState(state.ready.length);
  const [readyFlash, setReadyFlash] = useState({ on: false, n: 0 });
  if (state.ready.length !== readySeen) {
    setReadySeen(state.ready.length);
    if (state.ready.length > readySeen && readyCollapsed) {
      setReadyFlash((prev) => ({ on: true, n: prev.n + 1 }));
    }
  }
  useEffect(() => {
    if (!readyFlash.on) return;
    const timer = setTimeout(() => setReadyFlash((prev) => ({ ...prev, on: false })), 1000);
    return () => clearTimeout(timer);
  }, [readyFlash]);

  const pendingCount = sources.reduce(
    (n, source) => n + state.pending[source.key].length,
    0,
  );
  const pendingFoldable = presentation === "embedded" && pendingCount === 0;
  const pendingFolded = pendingFoldable && !pendingOpen;
  // NEO-724 (a11y): an item came back to Pending after the operator opened the empty one, so the next
  // empty state folds again. Adjusted during render, like `readySeen` above.
  if (pendingCount > 0 && pendingOpen) setPendingOpen(false);
  // NEO-724 (2.4.3, a11y): a pairing's commit can land after `refocusColumn`'s one frame, leaving focus in
  // the columns that just hid. When Pending folds after a select / pair that began with focus in its
  // columns (not on mount, not on the operator's own click, which leaves focus on the toggle), a focus
  // that has nowhere to be goes to the toggle.
  const wasPendingFolded = useRef(pendingFolded);
  // Every commit: the flag belongs to the commit that follows the click, so a stale one never outlives it.
  useEffect(() => {
    const was = wasPendingFolded.current;
    wasPendingFolded.current = pendingFolded;
    const lost = focusWasInPendingRef.current;
    focusWasInPendingRef.current = false;
    if (!pendingFolded || was || !lost) return;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected || active.closest("[hidden]")) {
      pendingToggleRef.current?.focus({ preventScroll: true });
    }
  });
  // NEO-724 (2.4.3, a11y): an item appearing while the toggle has focus swaps the toggle for a plain
  // heading; focus goes to that heading rather than dropping to the body.
  useEffect(() => {
    if (pendingFoldable) {
      pendingToggleHadFocusRef.current = false;
      return;
    }
    if (!pendingToggleHadFocusRef.current) return;
    pendingToggleHadFocusRef.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      pendingHeadingRef.current?.focus({ preventScroll: true });
    }
  }, [pendingFoldable]);

  if (!isOpen) return null;

  const readyHeadingText = `Ready (${filteredReady.length}${
    filteredReady.length !== state.ready.length ? ` of ${state.ready.length}` : ""
  })`;
  const levelLabel =
    levelLabelProp ??
    (level === "insert"
      ? "Variants"
      : level === "parallel"
        ? "Variants of Variants"
        : level);

  const saveCount = state.ready.length;

  const renderPendingColumn = (source: SourceDescriptor) => {
    const key = source.key;
    const token = SOURCE_TOKEN[key];
    const filtered = filteredPending[key];
    const all = state.pending[key];
    const query = queries[key];
    const sideName = source.label;
    // The Base check and its copy are a marketplace's; any other source's
    // column never has a verdict, so none of it renders there.
    const probeSide = isMarketplaceSource(key) ? key : null;
    const paused = probeSide !== null && pausedSides.includes(probeSide);
    // Skipped for want of a link; a pause has its own sentence and wins.
    const unasked = probeSide !== null && !paused && skippedSides.includes(probeSide);
    const narrowed = filtered.length !== all.length;
    // NEO-325 — the Base check's view of this column. `scoped` is what the
    // check reaches (the counter and the sleeves); `mismatched` is what the
    // search box shows of the sets set aside.
    const scoped = scopedPending[key];
    const columnMismatched = mismatched[key];
    const revealMismatched =
      checksOn && columnMismatched.length > 0 && showMismatched[key];
    // NEO-300 — Keep all acts on exactly the rows that carry a "Make its own
    // set" button: `filtered`, i.e. after the search box, the SportLots
    // prefix filter ("Show all" off) and the other-level exclusion. The
    // "already mapped" reveal is not included — those already back a set,
    // and none of them offers "Make its own set" either.
    //
    // NEO-325 — and, while the Base check runs, never a row that does not
    // match the Base (revealed or not) or one still being checked: Keep all
    // promotes only what has been checked. A set-aside row is promoted only
    // by its own "Make its own set".
    const keepable =
      checksOn && probeSide
        ? filtered.filter((i) => checkOf(key, i.platformValue)?.state === "done")
        : filtered;
    const stillChecking = filtered.length - keepable.length;
    const keepNarrowed = keepable.length !== all.length;
    //
    // Labels: the accessible name BEGINS with the visible words (WCAG 2.5.3
    // label in name: "Keep all" or "Keep all N"), then names the column.
    // Neither column's name is a substring of the other's, and neither
    // matches CardPairingModal's "Keep all BSC-only cards". What it does and
    // what it leaves out is its DESCRIPTION (an sr-only line), not its name.
    const keepAllShown = keepNarrowed && keepable.length > 0 ? keepable.length : null;
    const isChecklist = source.kind === "checklist";
    // NEO-496 — a checklist's items are sections, never "sets", and its name
    // is a common noun ("checklist sections", not "Checklist sets").
    const itemWord = (n: number) => `${source.noun}${n === 1 ? "" : "s"}`;
    const keepAllName = isChecklist
      ? keepAllShown === null
        ? `Keep all, ${source.sentenceLabel} sections`
        : `Keep all ${keepAllShown}, ${source.sentenceLabel} ${itemWord(keepAllShown)}`
      : BASE_MATCH_COPY.keepAllName(keepAllShown, sideName);
    const keepAllDescription = `${
      keepNarrowed
        ? keepable.length === 1
          ? `Make the 1 listed ${source.sentenceLabel} ${source.noun} its own NeonBinder set.`
          : `Make each of the ${keepable.length} listed ${source.sentenceLabel} ${itemWord(2)} its own NeonBinder set.`
        : `Make every pending ${source.sentenceLabel} ${source.noun} its own NeonBinder set.`
    }${
      checksOn
        ? BASE_MATCH_COPY.keepAllLeftOut(stillChecking, columnMismatched.length)
        : ""
    }`;
    const keepAll = () => {
      if (keepable.length === 0) return;
      dispatch({ type: "PROMOTE_SOLO_MANY", source: key, items: keepable });
      setPicks({});
      // The list this emptied took the focused button with it.
      requestAnimationFrame(() => filterRefs[key].current?.focus());
    };
    // NEO-729 (Jason, 2026-12-04) — "Move all to Inserts": only what the opened group
    // still lists (what the search shows of the sets set aside; a row already made
    // its own set is out of Pending). Each becomes its own set filed as a new insert.
    const mismatchedTotal = checksOn
      ? scopedPending[key].filter((i) => isMismatch(checkOf(key, i.platformValue))).length
      : 0;
    const moveAllShown =
      columnMismatched.length !== mismatchedTotal && columnMismatched.length > 0
        ? columnMismatched.length
        : null;
    const moveAllToInserts = () => {
      if (columnMismatched.length === 0) return;
      const keys = soloKeysFor(state, columnMismatched);
      dispatch({ type: "PROMOTE_SOLO_MANY", source: key, items: columnMismatched });
      setPlacements((prev) => {
        const next = { ...prev };
        for (const setKey of keys) next[setKey] = { kind: "newInsert" };
        return next;
      });
      setPicks({});
      // Spoken now, in the same batch as the dispatch and before the focus move.
      setMovedNote(`${plural(columnMismatched.length, "set")} moved to Inserts`);
      // The list this emptied took the focused button with it.
      requestAnimationFrame(() => filterRefs[key].current?.focus());
    };
    // Already-mapped items, revealed on request. Mapping never consumed them —
    // this toggle only keeps the default list to what still needs attention.
    const mapped = showMapped[key]
      ? alphabetical(
          mappedItems(key).filter(
            ({ item }) =>
              !query || item.value.toLowerCase().includes(query),
          ),
          ({ item }) => item.value,
        )
      : [];
    // NEO-734 — what the column lists, in alphabetical order. Each group keeps
    // its own place; `filtered` and `columnMismatched` stay as the reducer has
    // them for Keep all and Move all, whose order files the new sets.
    const shownMismatched = alphabetical(columnMismatched, (i) => i.value);
    const shownFiltered = alphabetical(filtered, (i) => i.value);

    // The column's Base-check counter, over everything the check reaches.
    let settled = 0;
    let matched = 0;
    let notMatched = 0;
    let unverifiable = 0;
    if (checksOn) {
      for (const item of scoped) {
        const check = checkOf(key, item.platformValue);
        if (check?.state !== "done") continue;
        settled++;
        if (check.verdict === "match") matched++;
        else if (check.verdict === "mismatch") notMatched++;
        else unverifiable++;
      }
    }
    const checkTotal = scoped.length;
    const checkHeader =
      settled < checkTotal
        ? BASE_MATCH_COPY.checkingHeader(settled, checkTotal)
        : BASE_MATCH_COPY.checkedHeader(matched, notMatched, unverifiable);
    // The check is SPOKEN once for the whole dialog (`probe.announcement`,
    // rendered under the Pending heading), never per column.
    const toggleVisible = BASE_MATCH_COPY.mismatchedToggle(columnMismatched.length);
    const mismatchGroupId = `${mismatchGroupBaseId}-${token}`;
    const toggleTextId = `${mismatchGroupBaseId}-${token}-toggle`;
    const keepAllDescId = `${mismatchGroupBaseId}-${token}-keep-all`;
    const toggleMismatched = () => {
      // Whichever way it goes, a picked set-aside row of this column stops
      // being picked: hidden, it would pair unseen; revealed, it would come
      // back picked without the operator having seen it chosen.
      setPicks((prev) => {
        const platformValue = prev[key];
        if (platformValue === undefined || !isMismatch(checkOf(key, platformValue))) {
          return prev;
        }
        const { [key]: _gone, ...rest } = prev;
        return rest;
      });
      setShowMismatched((prev) => ({ ...prev, [key]: !prev[key] }));
    };

    /** A row's check, for its glyph and words; undefined with the check off. */
    const statusOf = (item: PlatformItem) => {
      const check = checkOf(key, item.platformValue);
      return check ? { kind: checkKind(check), srText: checkSrText(check) } : undefined;
    };

    /**
     * One pending row. When the Base check was asked for, every row is
     * wrapped from the first render (so neither the check starting nor a
     * verdict landing swaps the row's element type and remounts it under
     * focus), and a row set aside or not checkable carries its reason under
     * it — the handle's description, so the reason is read with the row.
     */
    const pendingRow = (item: PlatformItem, buttonIndex: number) => {
      const check = checkOf(key, item.platformValue);
      const reason =
        check?.state === "done" && check.verdict !== "match" ? check : undefined;
      const reasonId = reason ? reasonIdOf(key, item.platformValue) : undefined;
      const row = (
        // NEO-325: keyed and dnd-identified by marketplace id. Keyed by
        // name, two same-named SportLots sets shared a React key, and
        // filtering the column left a stale twin on screen.
        <DraggableItem
          key={itemDndId(key, item.platformValue)}
          id={itemDndId(key, item.platformValue)}
          name={<ItemName item={item} source={source} dups={dups} />}
          source={source}
          isSelected={picks[key] === item.platformValue}
          onClick={(event) =>
            handlePendingClick(key, item.platformValue, event.currentTarget)
          }
          status={statusOf(item)}
          describedBy={reasonId}
          count={countOf(key, item.platformValue)}
          action={
            <NeonButton
              type="button"
              variant="primary"
              outline
              size="1"
              data-own-set={token}
              onClick={() =>
                handlePromoteSolo(key, item.platformValue, buttonIndex)
              }
              className={OWN_SET_BUTTON}
              // WCAG 2.5.3: the name begins with the visible text, then
              // names the row — with its id when the name is shared, so
              // twins are distinct to a screen reader too.
              // bowman-insert-grouping-builds-parallels.yaml taps this by
              // id (Maestro id: is a full-string regex match), so a
              // unique name must stay exactly `Make its own set: <name>`.
              // NEO-496: a section may share its name with a marketplace
              // set in the next column, so its name says it is a section.
              aria-label={
                isChecklist
                  ? `Make its own set from checklist section: ${sourceItemLabel(item, key, dups)}`
                  : `Make its own set: ${sourceItemLabel(item, key, dups)}`
              }
            >
              Make its own set
            </NeonButton>
          }
        />
      );
      // Decided on `baseCheck`, which is fixed for the dialog's life — never
      // on the probe's phase, whose off → on flip would swap every row's
      // element type and remount it, dropping focus to <body>.
      if (!baseCheck) return row;
      return (
        <div key={itemDndId(key, item.platformValue)}>
          {row}
          {reason && (
            // amber-300: the dialog's "a person should look at this" tone
            // (the twin notice); gray-400 for "couldn't check", a fact
            // rather than a finding. Both clear 4.5:1 on gray-900.
            <p
              id={reasonId}
              className={`text-[11px] mt-0.5 px-1 ${
                reason.verdict === "mismatch" ? "text-notice-warn-ink" : "text-ink-3"
              }`}
            >
              {reason.reason}
            </p>
          )}
        </div>
      );
    };
    // "Make its own set" buttons are found again by DOM order after a
    // promote (`refocusColumn`), so the index counts the revealed rows, which
    // render first.
    const revealedCount = revealMismatched ? columnMismatched.length : 0;

    return (
      <div
        key={key}
        // NEO-716: from lg up in the wizard each column is its own flex column, so
        // its header, filter and toggles stay put and only its list (below) scrolls.
        className={scrollingPanes ? "flex min-h-0 min-w-0 flex-col" : undefined}
        onFocusCapture={() => {
          lastFocusSourceRef.current = key;
        }}
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          {/* A real heading under "Pending" (h3): the phone jump lands here,
              and a screen reader announces where it landed (NEO-496 a11y). */}
          <h4
            ref={(el) => {
              columnLabelRefs.current[key] = el;
            }}
            // The phone jump's landing spot (see `jumpToPending`).
            tabIndex={-1}
            className={`scroll-mt-2 rounded-sm text-xs font-medium uppercase tracking-wide focus-outline ${
              TONE_CLASSES[source.tone].heading
            }`}
          >
            {sideName} ({filtered.length}
            {narrowed ? ` of ${all.length}` : ""})
          </h4>
          {/* aria-disabled, never `disabled`: a Base verdict that sets aside
              the column's last keepable row must not take focus with it (a
              disabled button drops focus to <body>). `keepAll` guards.
              A side never asked (paused or skipped) has nothing to keep, so
              it has no Keep all at all. */}
          {!paused && !unasked && (
          <>
          <NeonButton
            type="button"
            variant="primary"
            outline
            size="1"
            onClick={keepAll}
            aria-disabled={keepable.length === 0 ? true : undefined}
            aria-label={keepAllName}
            aria-describedby={keepAllDescId}
            title={keepAllDescription}
            className={OWN_SET_BUTTON}
          >
            {/* Filtered, the number says the button reaches only what is
                listed — never the rows the search is hiding. */}
            {keepAllShown === null ? "Keep all" : `Keep all ${keepAllShown}`}
          </NeonButton>
          <span id={keepAllDescId} className="sr-only">
            {keepAllDescription}
          </span>
          </>
          )}
        </div>
        {paused ? (
          // NEO-287: the side was never asked. Not the empty copy (it did not
          // "return" nothing) and nothing to search or toggle. Amber, the
          // house "nothing broke" colour, as Map Base Set's pane.
          <p className="text-sm text-notice-warn-ink py-2">
            {PAUSE_NOTICE_COPY.pane(sideLabel(key))}
          </p>
        ) : unasked && probeSide !== null ? (
          // Never asked: no list to search or toggle, and "Nothing pending"
          // would claim an answer nobody got (Map Base Set's line).
          <p className="text-sm text-ink-3 py-2">
            {unaskedSideCopy(unaskedSideName(probeSide), setName)}
          </p>
        ) : (
        <>
        {checksOn && probeSide && checkTotal > 0 && (
          // NEO-325 — the column's Base check, in the run ledger's shape: a
          // counter and a sleeve per set filling as each one settles. The
          // sleeves are decorative (aria-hidden); the counter and the rows say
          // it all in words, and the dialog's one live line speaks the run.
          <div className="mb-2">
            <p className="text-[11px] text-ink-3 tabular-nums">
              {checkHeader}
            </p>
            <SleeveStrip
              items={scoped.slice(0, SLEEVE_CAP).map((item) => {
                const check = checkOf(key, item.platformValue);
                const label = sourceItemLabel(item, key, dups);
                return {
                  key: item.platformValue,
                  kind: check ? checkKind(check) : "waiting",
                  title:
                    check?.state === "done"
                      ? `${label} — ${check.reason}`
                      : `${label} — ${BASE_MATCH_COPY.srChecking}`,
                };
              })}
              tones={CHECK_SLEEVE_TONE}
              more={Math.max(0, scoped.length - SLEEVE_CAP)}
              moreClassName="text-[10px] leading-[14px] text-ink-3 tabular-nums"
            />
          </div>
        )}
        {checksOn && probeSide && probe.stopped[probeSide] && (
          // NEO-325 (security F1) — the column's check stopped because the
          // marketplace answered a whole batch "signed out". The dialog's
          // live line says it to a screen reader; this says it to everyone,
          // in the dialog's amber "a person should look at this" tone (the
          // twin notice). Not itself a live region: said once, up there.
          <p className="mb-2 text-xs text-notice-warn-ink">
            {BASE_MATCH_COPY.stoppedNotice(probeSide)}
          </p>
        )}
        <FilterInput
          value={filters[key]}
          onChange={(next) => setFilterOf(key, next)}
          placeholder={`${source.filterLabel}...`}
          ariaLabel={source.filterLabel}
          inputRef={filterRefs[key]}
        />
        {/* The column's checkboxes share a line, wrapping only when the column is too narrow
            for both; a side with only one still takes a line of its own, never a blank one.
            Each label is the box's 24px target (A-N8); the row gap keeps wrapped boxes
            clear of one another where a sticky footer cuts the lower one (SC 2.5.8; axe measures the box). */}
        <div className="mb-2 flex flex-wrap gap-x-4 gap-y-2">
          {isChecklist ? (
            // NEO-496 — the checklist's own "Show all": its column opens on
            // the sections that fit this dialog (`checklist.scope`).
            checklistScope !== "all" && (
              <Checkbox
                className="text-xs text-ink-3 select-none"
                checked={showAllChecklist}
                onChange={(e) => setShowAllChecklist(e.target.checked)}
                aria-label="Show all checklist sections"
              >
                Show all checklist sections
              </Checkbox>
            )
          ) : (
            // Only SL has a prefix filter worth toggling.
            key === "sportlots" && (
              <Checkbox
                className="text-xs text-ink-3 select-none"
                checked={showAllSl}
                onChange={(e) => setShowAllSl(e.target.checked)}
                aria-label="Show all SportLots items"
              >
                Show all SportLots items
              </Checkbox>
            )
          )}
          <Checkbox
            className="text-xs text-ink-3 select-none"
            checked={showMapped[key]}
            onChange={(e) => {
              const checked = e.target.checked;
              setShowMapped((prev) => ({ ...prev, [key]: checked }));
            }}
            aria-label={`Show ${source.sentenceLabel} ${itemWord(2)} already mapped`}
          >
            {`Show ${itemWord(2)} already mapped`}
          </Checkbox>
        </div>
        {checksOn && probeSide && columnMismatched.length > 0 && (
          // NEO-325 — the sets the Base check set aside, never silently gone.
          // A disclosure: its words (constant) say how many, and its state is
          // `aria-expanded` alone — the name never flips Show/Hide. Enter is
          // handled here because the E2E driver's `pressKey` has no default
          // action. No DOM id on the button (Maestro's id is `id ||
          // aria-label`): the group is labelled by the span inside it.
          <button
            type="button"
            data-base-toggle={token}
            aria-expanded={showMismatched[key]}
            aria-controls={showMismatched[key] ? mismatchGroupId : undefined}
            aria-label={BASE_MATCH_COPY.toggleName(toggleVisible, probeSide)}
            onClick={toggleMismatched}
            onKeyDown={(event) => activateOnEnter(event, toggleMismatched)}
            className="group mb-2 inline-flex items-center gap-1 min-h-[24px] rounded-sm text-xs font-medium text-notice-warn-ink underline decoration-dotted underline-offset-2 hover:decoration-solid focus-outline"
          >
            <ChevronRightIcon
              aria-hidden="true"
              className={`h-3.5 w-3.5 shrink-0 motion-safe:transition-transform ${
                showMismatched[key] ? "rotate-90" : ""
              }`}
            />
            <span id={toggleTextId}>{toggleVisible}</span>
          </button>
        )}
        <div
          // NEO-716: the column's own scroller from lg up (embedded), a named
          // region and tab stop only while it scrolls, as Group Parallels' panes.
          {...(scrollingPanes
            ? {
                role: "region",
                "aria-label": `${source.label} ${isChecklist ? "sections" : "items"}`,
                tabIndex: 0,
              }
            : {})}
          className={`space-y-1.5 min-h-[60px] ${
            scrollingPanes
              ? "flex-1 overflow-y-auto p-1 rounded-lg focus-outline focus-visible:-outline-offset-2"
              : ""
          }`}
        >
          {revealMismatched && (
            // Set apart from the rows that matched by an amber rule, the
            // reason's own tone, so the eye reads them as one group.
            <div
              id={mismatchGroupId}
              role="group"
              aria-labelledby={toggleTextId}
              className="space-y-1.5 border-l-2 border-notice-warn-rule pl-2 pb-1"
            >
              {insertPlacement !== undefined && (
                <NeonButton
                  type="button"
                  variant="primary"
                  outline
                  size="1"
                  onClick={moveAllToInserts}
                  aria-label={BASE_MATCH_COPY.moveAllName(moveAllShown, sideName)}
                  className={OWN_SET_BUTTON}
                >
                  {BASE_MATCH_COPY.moveAllText(moveAllShown)}
                </NeonButton>
              )}
              {shownMismatched.map((item, index) => pendingRow(item, index))}
            </div>
          )}
          {shownFiltered.map((item, index) => pendingRow(item, revealedCount + index))}
          {mapped.map(({ item, usedBy }) => (
            <div key={`${MAPPED_DND_PREFIX}${itemDndId(key, item.platformValue)}`}>
              <DraggableItem
                // Its own dnd id: the same marketplace id can be a Pending
                // row above at the same time (see MAPPED_DND_PREFIX).
                id={`${MAPPED_DND_PREFIX}${itemDndId(key, item.platformValue)}`}
                name={<ItemName item={item} source={source} dups={dups} />}
                source={source}
                isSelected={picks[key] === item.platformValue}
                onClick={(event) =>
            handlePendingClick(key, item.platformValue, event.currentTarget)
          }
                count={countOf(key, item.platformValue)}
              />
              {/* gray-400: gray-500 on the gray-900 panel is 3.67:1. */}
              <p className="text-[11px] text-ink-3 mt-0.5 px-1 truncate">
                mapped to {usedBy.join(", ")}
              </p>
            </div>
          ))}
          {all.length === 0 && mapped.length === 0 && (
            <p className="text-xs text-ink-3 italic py-2">
              {isChecklist
                ? "Nothing pending on the checklist"
                : `Nothing pending on ${sideName}`}
            </p>
          )}
          {all.length > 0 && filtered.length === 0 && columnMismatched.length === 0 && (
            <p className="text-xs text-ink-3 italic py-2">
              {query
                ? isChecklist
                  ? `No checklist sections contain "${query}"`
                  : `No ${source.badge} items contain "${query}"`
                : isChecklist && !showAllChecklist && checklistScope !== "all"
                  ? "No sections fit here. Tick Show all checklist sections to see the rest."
                  : key === "sportlots" && activeSlPrefixes.length > 0
                  ? `No SL items start with ${activeSlPrefixes
                      .map((p) => `"${p}"`)
                      .join(" or ")}`
                  : "Nothing to show"}
            </p>
          )}
        </div>
        </>
        )}
      </div>
    );
  };

  const saveLabel = confirming ? "Saving..." : `Save ${plural(saveCount, "set")}`;
  // NEO-681: inline in a wizard step the dialog takes the step's own inset and heading size.
  const embedded = presentation === "embedded";

  // NEO-716: the picks bar. The chips wrap (a name wraps, it is never clipped); Keep and Clear
  // stay together on a line of their own, which never wraps.
  const picksBar =
    pickedItems.length >= 2 ? (
      <div
        role="group"
        aria-label="Picked items"
        data-pick-keep=""
        className="flex min-w-0 items-start justify-end gap-x-2 gap-y-1"
      >
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 py-0.5">
          {pickedItems.map(({ source, item }, index) => {
            const descriptor = sourceByKey.get(source);
            if (!descriptor) return null;
            return (
              <React.Fragment key={itemDndId(source, item.platformValue)}>
                {index > 0 && (
                  <span aria-hidden="true" className="text-xs text-ink-3">
                    +
                  </span>
                )}
                <span
                  className={`inline-flex max-w-full items-center gap-1 text-[11px] px-1.5 py-0.5 rounded border ${
                    TONE_CLASSES[descriptor.tone].badge
                  }`}
                >
                  <span className="text-[10px] font-normal">{descriptor.badge}</span>
                  <span className="min-w-0 break-words font-medium">
                    <ItemName
                      item={item}
                      source={descriptor}
                      dups={dups}
                      suffixClassName="text-[10px] font-normal tabular-nums"
                    />
                  </span>
                </span>
              </React.Fragment>
            );
          })}
        </div>
        <span className="flex shrink-0 gap-2">
          <NeonButton
            type="button"
            variant="primary"
            size="1"
            onClick={handleKeepPicks}
            aria-label="Keep picks as one set"
            className={`${OWN_SET_BUTTON} max-md:min-h-[44px]`}
          >
            Keep
          </NeonButton>
          <NeonButton
            type="button"
            variant="negative"
            outline
            size="1"
            onClick={clearPicks}
            aria-label="Clear picks"
            className={`${OWN_SET_BUTTON} max-md:min-h-[44px]`}
          >
            Clear
          </NeonButton>
        </span>
      </div>
    ) : null;
  // Below lg inside the wizard the page (or the body) scrolls, and the bar follows the operator:
  // stuck to the bottom, just above the wizard's own footer, on the panel's own background.
  const stickyPicksBar = embedded && !scrollingPanes;

  return (
    <DialogFrame
      presentation={presentation}
      labelledBy="reconciliation-heading"
      // NEO-325 — the twin sentence is why this dialog opened in place of a
      // save; it is read with the heading, not announced.
      describedBy={twinNotice ? twinNoticeId : undefined}
      scrimClassName="fixed inset-0 bg-scrim flex items-center justify-center z-50 p-4 outline-none"
      panelClassName="bg-raised-deep border border-rule-strong shadow-offset rounded-xl max-w-6xl w-full max-h-[90vh] flex flex-col"
      scrimRef={dialogRef}
      scrimProps={{
        tabIndex: -1,
        onClick: requestClose,
        onKeyDown: (e) => {
          if (e.key === "Escape") {
            // The discard confirm owns Escape while it is open. It is a sibling
            // in this portal rather than a descendant, so its own keypresses
            // never reach here; this covers focus left behind it.
            if (discardOpen) return;
            // D8: inside a text field Escape already means something smaller —
            // clear the filter, revert the title — and those handlers stop
            // propagation. Anything arriving here from a field is a field with
            // no local meaning for the key.
            if (isEditableTarget(e.target)) return;
            // Escape during a drag cancels the DRAG (dnd-kit's own document
            // listener). One keypress must not also end the session.
            if (activeDragId) return;
            e.preventDefault();
            requestClose();
            return;
          }
          // Keep Tab inside the dialog — aria-modal="true" promises this.
          trapTab(e, dialogRef.current);
        },
      }}
      panelProps={{ onClick: (e) => e.stopPropagation() }}
      beside={
        /* NEO-220 — a SIBLING of the overlay, not a child of it. This overlay
           closes on backdrop click; a confirm nested inside it would hand its
           own backdrop click straight to the thing it is protecting. */
        discardOpen && (
          <ConfirmDialog
            title={`Discard ${plural(pendingEdits, "set change")}?`}
            description="Closing throws away the sets you built here. Nothing has been saved yet."
            confirmLabel={`Discard ${plural(pendingEdits, "set change")}`}
            // Nothing is written on this path, so there is no in-flight window.
            busyLabel={`Discard ${plural(pendingEdits, "set change")}`}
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
        <div className={embedded ? "pb-3 border-b border-rule-strong" : "px-6 py-4 border-b border-rule-strong"}>
          <h2
            id="reconciliation-heading"
            ref={headingRef}
            // NEO-681: inline, the heading is where focus lands when the step opens.
            tabIndex={embedded ? -1 : undefined}
            className={`${embedded ? "text-lg w-fit rounded-sm focus:outline-none" : "text-xl"} font-semibold text-ink`}
          >
            Reconcile {levelLabel}
          </h2>
          {/* NEO-716: inline in the wizard the Ready (N) and Pending (N) headings below already
              show these counts, so the line is the popup's alone. */}
          {!embedded && (
            <p className="text-sm text-ink-3 mt-1">
              {saveCount} ready
              {pendingCount > 0 && (
                <>
                  {", "}
                  {/* A jump down to Pending, below Ready. Solid underline: the
                      dotted one is an editable name's. */}
                  <button
                    type="button"
                    onClick={jumpToPending}
                    aria-label={`${pendingCount} pending, go to Pending`}
                    className="hit-area-24 rounded-sm text-ink-2 underline underline-offset-2 hover:text-ink focus-outline"
                  >
                    {pendingCount} pending
                  </button>
                </>
              )}
            </p>
          )}
          {twinNotice && (
            // NEO-325 — why this opened instead of saving on its own. Amber,
            // the builder's "a person should look at this" tone; not live:
            // it is on screen when the dialog opens, read with its heading.
            <p id={twinNoticeId} className="text-sm text-notice-warn-ink mt-1 max-w-[80ch]">
              {twinNotice}
            </p>
          )}
          {heldElsewhere && heldElsewhere.rows.length > 0 && (
            <div className="mt-1">
              <HeldElsewhereNote
                rows={heldElsewhere.rows}
                summary={heldElsewhere.summary}
                toggleLabel={heldElsewhere.toggleLabel}
              />
            </div>
          )}
          {heldInBrand && heldInBrand.rows.length > 0 && (
            <div className="mt-1">
              <HeldElsewhereNote
                rows={heldInBrand.rows}
                summary={heldInBrand.summary}
                toggleLabel={heldInBrand.toggleLabel}
              />
            </div>
          )}
        </div>

        {/* One DndContext over BOTH sections — a pending item is dragged onto a
            Ready set, so they cannot be in separate contexts. */}
        <DndContext
          sensors={sensors}
          // NEO-300 — not bare `pointerWithin`: a keyboard drag has no
          // pointer, and that dropped every keyboard drag on nothing.
          collisionDetection={keyboardAwareCollision}
          accessibility={{
            announcements,
            screenReaderInstructions: {
              draggable: hasChecklist ? DRAG_INSTRUCTIONS_WITH_CHECKLIST : DRAG_INSTRUCTIONS,
            },
          }}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
        >
          {/* NEO-681 / NEO-716: inline in the wizard (from lg up) Ready sits on top, full
              width, and the Pending source columns lie side by side below it. Ready's list
              and each column's list scroll on their own (the step gives this body a
              height), so a pair made below is seen landing above. Ready is as tall as its
              sets, up to half the body, and folds away from its header; Pending takes the rest.
              Below lg it is the one stacked column it always was. */}
          <div
            ref={bodyScrollerRef}
            // NEO-716: a click that lands on nothing the picking flow uses puts the picks
            // down. Rows, the picks bar and every button, field or link keep them.
            onClick={handleClickOff}
            className={`flex-1 min-h-0 py-4 space-y-6 ${
              embedded
                ? // Below md the page scrolls (so the picks bar can stick to the screen); md is the one
                  // body scroller; from lg each pane scrolls on its own, with the grid's bottom edge snug.
                  "overflow-visible md:overflow-y-auto lg:flex lg:flex-col lg:gap-4 lg:space-y-0 lg:overflow-hidden lg:pb-1"
                : "overflow-y-auto px-6"
            }`}
          >
            {/* ── READY ─────────────────────────────────────────────── */}
            <div
              className={
                embedded
                  ? // NEO-724: a folded Pending hands Ready the room, but only when Ready is open to use
                    // it; with both folded each header sits at its natural height at the top.
                    `lg:flex lg:min-h-0 lg:flex-col ${
                      pendingFolded
                        ? readyCollapsed
                          ? "lg:flex-none"
                          : "lg:flex-1"
                        : "lg:flex-none lg:max-h-[50%]"
                    }`
                  : undefined
              }
            >
              <h3 className="text-sm font-medium text-ink-2 mb-1">
                {readyCollapsible ? (
                  /* NEO-716: inline, the header folds the section away, so Pending
                     gets the room. The heading stays an h3; its text is the button's name. */
                  <button
                    type="button"
                    aria-expanded={readyOpen}
                    aria-controls={readyBodyId}
                    aria-describedby={readyHeldHint ? readyHintId : undefined}
                    onClick={() => setReadyOpen((open) => !open)}
                    className="hit-area-24 inline-flex items-center gap-1 rounded-sm hover:text-ink focus-outline"
                  >
                    <ChevronRightIcon
                      aria-hidden="true"
                      className={`h-3.5 w-3.5 shrink-0 motion-safe:transition-transform ${
                        readyOpen ? "rotate-90" : ""
                      }`}
                    />
                    {/* A set made while this is folded flashes the count (colour and weight,
                        a second); under reduced motion it just holds, with no fade. */}
                    <span
                      data-ready-count=""
                      className={`motion-safe:transition-colors motion-safe:duration-500 ${
                        readyFlash.on ? "font-semibold text-neon-green-text" : ""
                      }`}
                    >
                      {readyHeadingText}
                    </span>
                  </button>
                ) : (
                  readyHeadingText
                )}
              </h3>
              {readyHeldHint && (
                // Hidden, not sr-only: it describes the toggle without joining its name.
                <span id={readyHintId} hidden>
                  Open to add your picks to a set.
                </span>
              )}
              <div
                id={readyBodyId}
                hidden={readyCollapsed}
                className={embedded ? "lg:flex lg:min-h-0 lg:flex-1 lg:flex-col" : undefined}
              >
              <p className="text-xs text-ink-3 mb-2">
                These become NeonBinder sets. The title is ours — edit it freely.
                {hasChecklist
                  ? " Each set can map to any number of BSC and SportLots sets and checklist sections."
                  : " Each set can map to any number of BSC and SportLots sets."}
              </p>
              {state.ready.length > 0 && (
                <div className="mb-2">
                  <FilterInput
                    value={readyFilter}
                    onChange={setReadyFilter}
                    placeholder="Filter sets..."
                    ariaLabel="Filter NeonBinder sets"
                  />
                </div>
              )}
              {/* NEO-716: Ready's heading, explainer and filter stay in view; only this
                  list scrolls, a named region and tab stop while it does. */}
              <div
                {...(scrollingPanes ? { role: "region", "aria-label": "Ready cards", tabIndex: 0 } : {})}
                className={embedded ? "lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:px-1 rounded-lg focus-outline focus-visible:-outline-offset-2" : undefined}
              >
              {state.ready.length === 0 ? (
                <p className="text-xs text-ink-3 italic py-2">
                  No sets yet. Pick items below, or make one its own set.
                </p>
              ) : filteredReady.length === 0 ? (
                <p className="text-xs text-ink-3 italic py-2">
                  No sets match "{readyQuery}"
                </p>
              ) : (
                filteredReady.map((set) => (
                  <ReadySetRow
                    key={set.key}
                    set={set}
                    sources={sources}
                    unaskedSources={unaskedSources}
                    countOf={cardCounts ? countOf : undefined}
                    label={readyLabelOf(set)}
                    showMetadata={showMetadata}
                    dups={dups}
                    attachHint={attachHint}
                    onAttachClick={
                      attachHint !== undefined &&
                      !(pickedChecklist && set.checklistLinksUnknown)
                        ? () => handleAttachClick(set.key)
                        : undefined
                    }
                    attachRefused={
                      attachHint !== undefined &&
                      pickedChecklist &&
                      set.checklistLinksUnknown
                        ? checklistRefusal(readyLabelOf(set))
                        : undefined
                    }
                    onRename={(title) =>
                      dispatch({ type: "RENAME", key: set.key, title })
                    }
                    onDetach={(source, platformValue) =>
                      dispatch({ type: "DETACH", key: set.key, source, platformValue })
                    }
                    onDisband={() => dispatch({ type: "DISBAND", key: set.key })}
                    onUpdateMetadata={(metadata) =>
                      dispatch({ type: "UPDATE_METADATA", key: set.key, metadata })
                    }
                    onDraftChange={(draft) => handleTitleDraft(set.key, draft)}
                    clashMessageId={clashMessageIdByKey.get(set.key)}
                    placement={
                      insertPlacement !== undefined && set.existingId === undefined
                        ? {
                            inserts: insertPlacement.inserts,
                            value: placements[set.key],
                            onChange: (next) =>
                              setPlacements((prev) => {
                                const { [set.key]: _gone, ...rest } = prev;
                                return next === undefined ? rest : { ...rest, [set.key]: next };
                              }),
                          }
                        : undefined
                    }
                  />
                ))
              )}
              </div>
              </div>
            </div>

            {/* ── PENDING ───────────────────────────────────────────── */}
            {/* NEO-716: this pane does not scroll as a whole from lg up. Its heading,
                explainer and live lines stay at the top; each source column below scrolls
                its own list, so it is neither a region nor a tab stop. */}
            <div
              className={
                embedded
                  ? `lg:flex lg:min-h-0 lg:flex-col lg:overflow-hidden ${pendingFolded ? "lg:flex-none" : "lg:flex-1"}`
                  : undefined
              }
            >
              {/* NEO-716: the heading and its line on the left; on the right the picks
                  bar, in a box that is always there (even empty) so showing it never
                  moves the columns. It wraps under the line on a phone. Where the wizard
                  scrolls as a page (below lg) the bar sticks to the screen's bottom instead,
                  at the end of this pane, and the box is not drawn. */}
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 flex-[1_1_24rem]">
                  <h3
                    ref={pendingHeadingRef}
                    tabIndex={-1}
                    className="scroll-mt-2 rounded-sm text-sm font-medium text-ink-2 mb-1 focus-outline"
                  >
                    {pendingFoldable ? (
                      <button
                        ref={setPendingToggle}
                        type="button"
                        aria-expanded={pendingOpen}
                        aria-controls={pendingBodyId}
                        onClick={() => setPendingOpen((open) => !open)}
                        className="hit-area-24 inline-flex items-center gap-1 rounded-sm hover:text-ink focus-outline"
                      >
                        <ChevronRightIcon
                          aria-hidden="true"
                          className={`h-3.5 w-3.5 shrink-0 motion-safe:transition-transform ${
                            pendingOpen ? "rotate-90" : ""
                          }`}
                        />
                        Pending ({pendingCount})
                      </button>
                    ) : (
                      <>Pending ({pendingCount})</>
                    )}
                  </h3>
                  <p hidden={pendingFolded} className="text-xs text-ink-3 mb-2">
                    {embedded
                      ? "Pick one from each column to make a set, or open Ready and drag one onto a set there. Anything left here is not saved."
                      : "Pick one from each column to make a set, or drag one onto a set above to add it there. Anything left here is not saved."}
                  </p>
                  {/* NEO-716 (a11y): what a pick, a clear, a set made or a set added said, once. */}
                  <LiveLine text={spoken} />
                </div>
                {!stickyPicksBar && !pendingFolded && (
                  <div className="mb-2 flex min-h-14 min-w-0 flex-[0_1_32rem] items-start justify-end">
                    {picksBar}
                  </div>
                )}
              </div>
              {/* NEO-325 — the Base check's ONE live line for both columns:
                  a start line, at most a line per quarter, one closing
                  sentence (see base-match-probe). Mounted for the dialog's
                  life when the check was asked for, so it is in the tree
                  (empty) before its first words. */}
              {baseCheck && <LiveLine text={probe.announcement} />}
              {/* PR 451 (NEO-487) — "Waiting on BuySportsCards… 12s" while
                  a Base check call is held up by BSC. Mounted for the
                  dialog's life beside the check's live line. */}
              {baseCheck && (
                <WaitingOnMarketplaceRun
                  runKey={probe.bscWait.runKey}
                  active={probe.bscWait.active}
                  marketplace="BuySportsCards"
                  className="mb-2"
                />
              )}
              {/* NEO-341: one column below sm. Side by side in a phone-width
                  dialog each column was ~170px, and a row's "Make its own
                  set" button left the item name one letter wide. */}
              <div
                id={pendingBodyId}
                hidden={pendingFolded}
                ref={pendingGridRef}
                className={`grid ${PENDING_GRID_COLS[shownSources.length] ?? "grid-cols-2"} max-sm:grid-cols-1 gap-4 ${
                  scrollingPanes ? "min-h-0 flex-1" : ""
                }`}
              >
                {shownSources.map((source) => renderPendingColumn(source))}
              </div>
              {stickyPicksBar && !pendingFolded && picksBar && (
                <div
                  ref={setPicksBarEl}
                  className="sticky bottom-[var(--wizard-footer-h,4.5rem)] z-[5] mt-2 border-t border-rule-strong bg-raised-deep py-2 md:bottom-0"
                >
                  {picksBar}
                </div>
              )}
            </div>
          </div>

          <DragOverlay>
            {activeDragItem && (
              <div className="px-3 py-2 rounded-lg border bg-raised border-selection ring-2 ring-selection shadow-lg text-sm font-medium">
                <span className="text-ink-2">
                  <ItemName
                    item={activeDragItem.item}
                    source={activeDragItem.source}
                    dups={dups}
                  />
                </span>
              </div>
            )}
          </DragOverlay>
        </DndContext>

        {/* Footer */}
        <div
          className={`flex justify-end items-center gap-3 flex-wrap ${
            embedded ? "pt-2" : "px-6 py-4 border-t border-rule-strong"
          }`}
        >
          {saveError && (
            // role="alert": the operator pressed Save and is watching the
            // button, not this spot, so this has to interrupt.
            <span
              role="alert"
              className="mr-auto text-sm text-neon-pink-text max-w-md"
            >
              {saveError}
            </span>
          )}
          {/* NEO-325 — why Save is unavailable, said beside it. Always
              mounted so the region exists before a clash fills it (polite:
              it appears as the operator types). Empty, it takes no room. */}
          {/* NEO-729 — "Move all to Inserts" spoken, never shown. Separate from the
              title-clash status below so a clash never rewrites it. */}
          <div role="status" className="sr-only">
            {movedNote}
          </div>
          <div
            role="status"
            className="max-w-md text-right text-sm text-neon-pink-text space-y-1"
          >
            {titleClashes.map((clash, index) => (
              <p key={clash.key} id={clashMessageIdOf(index)}>
                {clashMessageOf(clash)}
              </p>
            ))}
          </div>
          {renderFooter ? (
            // NEO-681 — the host's own buttons, on a row of their own under
            // the save error and the title-clash status above.
            <div className="basis-full">
              <DialogFooterSlot
                render={renderFooter}
                actions={{
                  confirm: () => void handleConfirm(),
                  cancel: requestClose,
                  canConfirm: !(confirming || saveCount === 0),
                  confirmLabel: saveLabel,
                  busy: confirming,
                }}
              />
            </div>
          ) : (
            <>
          <NeonButton variant="negative" onClick={requestClose} disabled={confirming}>
            Cancel
          </NeonButton>
          <NeonButton
            onClick={handleConfirm}
            disabled={confirming || saveCount === 0}
            // aria-disabled, not disabled: a disabled button leaves the tab
            // order, and the reason it is unavailable would be unreachable
            // from it (the CardPairingModal Confirm precedent).
            aria-disabled={saveBlockedByTitles || undefined}
            // Maestro web cannot read disabled / aria-disabled /
            // aria-describedby, so the reason rides on `title` too: with no
            // aria-label on this button, maestro-web takes it as the
            // button's id, and it is a hover tooltip. Only while blocked;
            // the visible text stays `Save N sets` either way.
            title={
              saveBlockedByTitles
                ? titleClashes.map(clashMessageOf).join(" ")
                : undefined
            }
            aria-describedby={
              saveBlockedByTitles
                ? titleClashes.map((_, index) => clashMessageIdOf(index)).join(" ")
                : undefined
            }
          >
            {saveLabel}
          </NeonButton>
            </>
          )}
        </div>
    </DialogFrame>
  );
}