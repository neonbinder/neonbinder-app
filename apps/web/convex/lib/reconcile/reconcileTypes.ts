/**
 * NEO-941 — the types the Reconcile dialog and its callers share, moved out of
 * `components/SetSelector/ReconciliationModal.tsx` unchanged so the server can
 * name them too (`ReconciliationModal` re-exports each). Types only.
 */
import type { Id } from "../../_generated/dataModel";
import type { PlatformItem, ItemMetadata } from "./reconciliationSources";
import type { TwinIds } from "./selectorSyncFeedback";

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
   * NEO-1108 — sections whose exact or same-words name tied between targets
   * (e.g. two saved rows). They are not kept by default. Absent: no ties.
   */
  tiedSectionKeys?: string[];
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

/**
 * A row already saved under the dialog's parent (`existingRows`).
 */
export type ReconcileExistingRow = {
  /** The row's own `_id` — see `ReadySet.existingId`. Optional so callers
   *  that predate NEO-211 (and the tests that construct rows by hand) keep
   *  working; without it a title edit is still delete-and-insert. */
  existingId?: Id<"selectorOptions">;
  value: string;
  platformData: { bsc?: string | string[]; sportlots?: string | string[] };
  metadata?: ItemMetadata;
};

/**
 * What `fetchRawOptions` returns for a Reconcile (a Sync Inserts / Sync
 * Parallels fetch), as `VariantForm` reads it. Moved from `VariantForm.tsx`
 * unchanged (NEO-941).
 */
export type RawOptionsResult = {
  success: boolean;
  bscOptions: PlatformItem[];
  slOptions: PlatformItem[];
  autoMatched: MatchedPair[];
  unmatchedBsc: PlatformItem[];
  unmatchedSl: PlatformItem[];
  // NEO-137: ranked SL candidates per unmatched BSC row, including sets an
  // auto-match already claimed. Feeds the modal's "Use this set too" affordance.
  slCandidates?: SlCandidateGroup[];
  errors: Array<{ platform: string; message: string }>;
  message?: string;
  /**
   * NEO-325 — ids whose name two or more ids share on that side's full list.
   * Optional so an older result shape reads as "no twins".
   */
  twinIds?: TwinIds;
  /**
   * NEO-287 — slot sides the operator has paused (a subset of the result's
   * `skippedSides`). Handed to Reconcile so a paused column says so.
   * Optional: an older result reads as "none".
   */
  pausedSides?: string[];
  /**
   * NEO-496 — the set's uploaded checklist, when it has a ready one: its
   * sections not linked to any row, the server's auto-matches, and the links
   * the rows under this variant type already hold. Absent without one.
   */
  checklist?: Omit<ReconcileChecklist, "scope"> & {
    baseSectionNames?: string[];
    unmatchedSectionKeys?: string[];
  };
};
