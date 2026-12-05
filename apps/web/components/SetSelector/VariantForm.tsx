import React, { useEffect, useId, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { GenericId } from "convex/values";
import NeonButton from "../modules/NeonButton";
import type { DialogPresentation, RenderDialogFooter } from "../modules/DialogFrame";
import { WaitingOnMarketplaceRun } from "../modules/WaitingOnMarketplace";
import { LoadingNote, SkeletonBars } from "@/app/collection/final/catalog/Skeleton";
import { mintWaitKey } from "@/lib/marketplace/wait-key";
import { primarySlot, slotEntries, slotIds, slotLabel } from "../../convex/platformSlots";
import { variantTypeKind } from "../../convex/variantRole";
import ReconciliationModal, {
  type ReconcileChecklist,
  type ReconciledResult,
  type MatchedPair,
  type PlatformItem,
  type SlCandidateGroup,
  type InsertPlacementOptions,
} from "./ReconciliationModal";
import SyncDoneNotice from "./SyncDoneNotice";
import { usePausedPlatforms } from "@/src/hooks/usePausedPlatforms";
import {
  blockedMessageFromErrors,
  buildUnlinkedNotices,
  coveredSidesFromFetch,
  returnedIdsFromFetch,
  skippedSidesOf,
  totalsBySideFor,
  partialFailureMessage,
  planSinglePlatformStore,
  storeItemsHitTwins,
  twinReconcileNotice,
  type TwinIds,
  type UnlinkedEntry,
} from "./selector-sync-feedback";
import { storeReconciledUntilDone } from "./store-reconciled-until-done";
import { bscSourceIds } from "./bsc-source-ids";
import { reportCaughtError } from "@/lib/observability/report-caught-error";
import StoreHoldNotices from "./StoreHoldNotices";
import type { HeldElsewhereEntry } from "../../convex/selectorSyncStore";
import HeldElsewhereNote, {
  groupedAsParallelsSummary,
  linkedElsewhereSummary,
  linkedInBrandSummary,
  savedSetsMessage,
} from "./HeldElsewhereNote";
import {
  heldIdSets,
  heldRowsReturnedBy,
  mergeServerHeld,
  storeHoldsOf,
  type StoreHolds,
  parallelsInTree,
  type HeldRow,
  HOLDER_PATH_SEPARATOR,
} from "./held-elsewhere";

type RawOptionsResult = {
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

/**
 * NEO-496 (coordinator decision 1, row A's rule) — how many sources a fetch
 * brought: each marketplace that returned anything, plus the checklist when
 * it has a section still to place. Two or more open Reconcile, exactly as two
 * marketplaces always have; a checklist alone opens it too, so its sections
 * become sets only when the operator says so. Exported for its tests.
 */
export function fetchSourceCount(result: {
  bscOptions: readonly unknown[];
  slOptions: readonly unknown[];
  checklist?: { sections: readonly unknown[] };
}): { marketplaces: number; checklist: boolean } {
  return {
    marketplaces:
      (result.bscOptions.length > 0 ? 1 : 0) + (result.slOptions.length > 0 ? 1 : 0),
    checklist: (result.checklist?.sections.length ?? 0) > 0,
  };
}

/**
 * NEO-681 — the fetch carries a checklist whose sections are all linked to rows
 * already: the saved sets and their links, with nothing left to place.
 */
function hasSavedChecklistLinks(result: { checklist?: { rowLinks: readonly unknown[] } }): boolean {
  return (result.checklist?.rowLinks.length ?? 0) > 0;
}

// Stable, unique-to-this-error-mode string. Maestro flows assert on this
// substring to verify the column surfaced (not silently swallowed) a
// platform fetch failure.
const SYNC_FAILED_PREFIX = "Sync failed: could not load variants";

// NEO-300: the disclosure's accessible name. Distinct from ParallelForm's, which
// can be on screen in the next column at the same time.
const GROUPED_TOGGLE_LABEL = "Show grouped";
// NEO-305: the brand-wide hold's disclosure — its own name, so it never
// collides with "Show grouped" when both notes are up.
const LINKED_TOGGLE_LABEL = "Show linked sets";

/** The Pending columns Reconcile leaves off while SportLots is paused. */
const HIDDEN_WHILE_SL_PAUSED = ["sportlots"] as const;

export default function VariantForm({
  variantTypeId,
  onDone,
  presentation,
  renderFooter,
  onBusyChange,
  cardCounts,
}: {
  variantTypeId: GenericId<"selectorOptions">;
  onDone?: () => void;
  /**
   * NEO-681 — handed to the Reconcile dialog this form opens: `"embedded"`
   * shows it inline in a wizard step. Default `"modal"`.
   */
  presentation?: DialogPresentation;
  /**
   * NEO-681 — handed to the Reconcile dialog: a host that owns the buttons
   * (a wizard's Back / Next) draws them in place of the dialog's own.
   */
  renderFooter?: RenderDialogFooter;
  /**
   * NEO-681 — a wizard host asks to hear when there is nothing to act on yet:
   * the sync has not settled, or Reconcile is waiting on its data. Embedded only.
   */
  onBusyChange?: (busy: boolean) => void;
  /**
   * NEO-729 — handed to the Reconcile dialog: the card count of each
   * marketplace set (`"bsc:<id>"` / `"sportlots:<id>"`), shown on its row.
   * Only the wizard passes it; absent, the dialog draws no counts.
   */
  cardCounts?: ReadonlyMap<string, number>;
}) {
  const fetchRawOptions = useAction(api.setReconciliation.fetchRawOptions);
  const storeReconciledOptions = useMutation(api.setReconciliation.storeReconciledOptions);
  const ancestorChain = useQuery(api.selectorOptions.getAncestorChain, {
    id: variantTypeId,
  });
  const pausedSites = usePausedPlatforms();
  const [loading, setLoading] = useState(false);
  // NEO-681: the first sync has run its course (a result, a refusal or a failure).
  const [settled, setSettled] = useState(false);
  // PR 451 (NEO-487) — the current fetch's run key for the wait line.
  const [waitKey, setWaitKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [showReconciliation, setShowReconciliation] = useState(false);
  const [reconciliationData, setReconciliationData] = useState<RawOptionsResult | null>(null);
  // NEO-724 — wizard only: a clean single-platform store opens Reconcile on the rows it just
  // stored (Ready unfolded), so the operator can edit names the marketplace gave. `listAfterStore`
  // says why Reconcile is open; `storedIds` are the marketplace ids the store wrote, which the
  // dialog waits on (it snapshots its rows once, on open).
  const [listAfterStore, setListAfterStore] = useState(false);
  // `message` is the sentence the plain (non-wizard) path shows, kept for the fallback below.
  const [storedIds, setStoredIds] = useState<{ bsc: string[]; sportlots: string[]; message: string } | null>(null);
  // NEO-211 (plan D): rows whose marketplace link the store just detached
  // because that side was reached and no longer lists them. The rows themselves
  // survive — this is the only place the admin is told it happened.
  const [unlinked, setUnlinked] = useState<UnlinkedEntry[]>([]);
  // The server truncates `unlinked` to a 50-row sample and reports the real
  // count here, so the notice can say "312 sets" while naming two of them.
  const [unlinkedTotal, setUnlinkedTotal] = useState<number | undefined>(undefined);
  // NEO-211: a failed save from inside the reconciliation dialog. Shown IN the
  // dialog so the operator's reconciliation survives and Save can be retried.
  const [saveError, setSaveError] = useState<string | null>(null);
  // NEO-300: fetched sets the single-platform store skipped because a parallel
  // under this variant type already holds them. Shown beside the result.
  const [heldSkipped, setHeldSkipped] = useState<HeldRow[]>([]);
  // The true count behind `heldSkipped`: the store's list is a capped sample.
  const [heldTotal, setHeldTotal] = useState(0);
  // NEO-305: fetched SportLots sets the single-platform store skipped because
  // another SET in the brand already holds them. Its own note, beside the
  // grouped one.
  const [brandHeldSkipped, setBrandHeldSkipped] = useState<HeldRow[]>([]);
  // NEO-300: what the store itself withheld, or could not check. Holds the
  // panel open — see StoreHoldNotices.
  const [storeHolds, setStoreHolds] = useState<StoreHolds | null>(null);
  // a11y: the held-rows summary lives INSIDE the status region; its toggle and
  // list render after it, labelled by this id (see HeldElsewhereNote).
  const heldSummaryId = useId();
  const brandHeldSummaryId = useId();
  const triggered = useRef(false);
  // a11y: a11y-focus-park landing spot for the two moments below where the
  // control that had focus unmounts out from under it.
  const panelRef = useRef<HTMLDivElement | null>(null);
  const headingId = `variant-sync-heading-${variantTypeId}`;
  const wasLoadingRef = useRef(false);
  const hadUnlinkedRef = useRef(false);

  const sportValue = ancestorChain?.find((a: { level: string }) => a.level === "sport")?.value;
  const yearValue = ancestorChain?.find((a: { level: string }) => a.level === "year")?.value;
  const manufacturerValue = ancestorChain?.find(
    (a: { level: string }) => a.level === "manufacturer",
  )?.value;
  const setNameAncestor = ancestorChain?.find(
    (a: { level: string }) => a.level === "setName",
  );
  const setNameValue = setNameAncestor?.value;
  const setId = setNameAncestor?._id as GenericId<"selectorOptions"> | undefined;

  // Exclude the *current* variantType from the "used" check so re-running
  // the same sync still surfaces previously-saved rows (the user can then
  // prune them via the keep shelf). Sibling variantTypes remain blocked.
  const usedIdentifiers = useQuery(
    api.selectorOptions.getUsedInsertIdentifiersBySet,
    setId ? { setId, excludeVariantTypeId: variantTypeId } : "skip",
  );
  const variantTypeRow = ancestorChain?.find(
    (a: { level: string }) => a.level === "variantType",
  );
  const variantTypeValue = variantTypeRow?.value;
  // NEO-325 (Jason, 2026-10-09) — the Reconcile dialog checks every pending
  // set against the saved Base, for the PARALLEL variant type only: a
  // parallel is the Base's checklist in another colour, an insert is not.
  // Decided by the chain's own row's kind (`variantTypeKind`, NEO-334: a
  // variant type's title IS its kind). Parallels of an insert (ParallelForm)
  // are out of scope.
  const checksAgainstBase = variantTypeKind(variantTypeRow) === "parallel";
  // NEO-496 — the checklist column opens on the sections of this type's kind:
  // the Base's coloured runs for Parallels, everything else for Inserts.
  const variantKind = variantTypeKind(variantTypeRow);
  const checklistScope: ReconcileChecklist["scope"] =
    variantKind === "parallel" ? "base-child" : variantKind === "insert" ? "other" : "all";
  // NEO-681 — inside the Set Up wizard (never in the Set Builder).
  const embedded = presentation === "embedded";
  // The checklist is why Reconcile opens: a section to place (NEO-496) or, in the wizard
  // only, a revisit after saving, which shows the saved sets and their links to edit in place.
  // The Set Builder's sync, with nothing left to place, stays as it was.
  const checklistOpened = (result: Parameters<typeof fetchSourceCount>[0] & { checklist?: { rowLinks: readonly unknown[] } }) =>
    fetchSourceCount(result).checklist || (embedded && hasSavedChecklistLinks(result));
  // Pluralized variantType label ("Insert" → "Inserts") for headings and
  // the reconciliation modal title. Falls back to "Variants" until the
  // ancestor chain resolves.
  const variantsLabel = variantTypeValue
    ? variantTypeValue.endsWith("s")
      ? variantTypeValue
      : `${variantTypeValue}s`
    : "Variants";

  // For Insert/Parallel variantTypes, look up the sibling Base variantType
  // (terminal, no children) so its SL platform mapping can be passed as an
  // additional SL prefix to ReconciliationModal — SL has no native set
  // entity, so the Base anchor's SL set name is the tightest SL-side
  // filter we have without a new scraper.
  // Previously-saved insert rows under THIS variantType. Threaded into
  // ReconciliationModal as `existingRows` so re-running the sync preserves
  // prior matched pairs and keep-shelf entries instead of starting over.
  const existingVariantRows = useQuery(
    api.selectorOptions.getSelectorOptions,
    { level: "insert", parentId: variantTypeId },
  );

  // NEO-729 — the Parallels step offers to file a BSC "parallel" as an INSERT
  // when the set has an Insert type: the type, then its inserts that carry no
  // BSC link (the only ones a set can join). Read only for the parallel kind.
  const setVariantTypes = useQuery(
    api.selectorOptions.getSelectorOptions,
    setId && variantKind === "parallel"
      ? { level: "variantType", parentId: setId }
      : "skip",
  );
  const insertTypeRow = setVariantTypes?.find((r) => variantTypeKind(r) === "insert");
  const insertTypeRows = useQuery(
    api.selectorOptions.getSelectorOptions,
    insertTypeRow ? { level: "insert", parentId: insertTypeRow._id } : "skip",
  );
  const insertPlacement: InsertPlacementOptions | undefined =
    insertTypeRow && insertTypeRows
      ? {
          insertTypeId: insertTypeRow._id,
          inserts: insertTypeRows
            .filter((r) => slotIds(r, "bsc").length === 0)
            .map((r) => ({ id: r._id, title: r.value })),
        }
      : undefined;

  const baseVariant = useQuery(
    api.selectorOptions.getBaseVariantBySet,
    setId ? { setId } : "skip",
  );

  // NEO-300: the parallels under this variant type's inserts. Group Parallels
  // moves an insert row under another insert as `level=parallel`, keeping its
  // marketplace ids — and neither `existingVariantRows` (inserts only) nor
  // `usedIdentifiers` (other variant types only) sees it there. Without this,
  // the next sync re-creates every grouped row as a top-level insert.
  const insertTree = useQuery(api.selectorOptions.getInsertTreeByVariantType, {
    variantTypeId,
  });
  const groupedParallels: HeldRow[] = insertTree
    ? parallelsInTree(insertTree)
    : [];
  // NEO-312: a holder the STORE names is "grouped" only when it is a parallel
  // under one of this variant type's inserts — decided by NB parent id. The
  // store now walks the whole set and the brand, so it can name a row in
  // another variant type or set, and the note must not call that grouped.
  const insertIds = new Set((insertTree ?? []).map((e) => String(e.insert._id)));
  const isGroupedHere = (e: HeldElsewhereEntry) =>
    e.level === "parallel" && insertIds.has(String(e.parentId));
  // The note's summary: "grouped as parallels" unless the store named a row
  // outside this variant type, which the generic line covers truthfully.
  const heldSummary = heldSkipped.some((r) => r.elsewhere)
    ? linkedElsewhereSummary(heldTotal)
    : groupedAsParallelsSummary(heldTotal);

  // NEO-305: SportLots ids held by rows under the brand's OTHER sets.
  // SportLots answers this sync with the brand's whole list, and the used-id
  // check above only looks inside this set — so a set like "Bowman Blue",
  // whose Base already holds the id, came back as a fresh candidate here and
  // taking it put one SportLots id on two rows. Held the way a grouped
  // parallel is: not offered, not auto-matched, and named in a note.
  const brandHolders = useQuery(api.setParallelConversion.getBrandSlHolders, {
    variantTypeId,
  });
  const brandHeldRows: HeldRow[] = (brandHolders?.rows ?? []).map((r) => ({
    key: r.key,
    name: r.name,
    bsc: [],
    sportlots: r.sportlots,
  }));

  // The subset the open reconcile modal was told about, so its confirm can
  // tell the store's extras from what the header already named.
  const modalHeldRows: HeldRow[] = reconciliationData
    ? heldRowsReturnedBy(groupedParallels, reconciliationData)
    : [];
  const modalBrandHeldRows: HeldRow[] = reconciliationData
    ? heldRowsReturnedBy(brandHeldRows, reconciliationData)
    : [];

  const doSync = async () => {
    if (!sportValue || !yearValue) return;
    setLoading(true);
    setMessage(null);
    setHeldSkipped([]);
    setHeldTotal(0);
    setBrandHeldSkipped([]);
    setStoreHolds(null);
    setListAfterStore(false);
    setStoredIds(null);
    const key = mintWaitKey();
    setWaitKey(key);
    try {
      const result = await fetchRawOptions({
        waitKey: key,
        level: "insert",
        parentId: variantTypeId,
        parentFilters: {
          sport: sportValue,
          year: yearValue,
          manufacturer: manufacturerValue,
          setName: setNameValue,
          variantType: variantTypeValue,
        },
        // NEO-137: the SL display name is the PRIMARY SLOT's label. It used to
        // live in platformData.sportlotsDisplay, a single string that had no
        // meaning once a row could hold several SL sets.
        ...(() => {
          if (!baseVariant) return {};
          const slot = primarySlot(baseVariant, "sportlots");
          if (!slot) return {};
          const label = slotLabel(baseVariant, "sportlots", slot);
          return label ? { baseSlPrefix: label } : {};
        })(),
      });

      if (!result.success) {
        // NEO-211 F3: `result.message` here is fetchRawOptions' OUTER-CATCH
        // string, which embeds the thrown exception text — an adapter response
        // body, a marketplace URL, or a credential hint. Raw marketplace text
        // must never reach the DOM, so the platform names are ours and the
        // detail stays in the Convex logs.
        setMessage(
          blockedMessageFromErrors(SYNC_FAILED_PREFIX, result.errors) ??
            `${SYNC_FAILED_PREFIX}.`,
        );
        return;
      }

      // Both adapters came back empty AND at least one reported an error, so
      // nothing is known about either side. Surface it and write nothing.
      //
      // Deliberately NO onDone() here (NEO-211). onDone returns EntityColumn to
      // idle, which unmounts this form — taking the alert AND its Retry button
      // with it, so the operator was told nothing and had no way to re-run. The
      // original reason for calling it was to make the panel-header actions
      // ("Group Parallels") reachable again; they still are, one Cancel click
      // away in this panel's own footer, which is a far better trade than an
      // invisible failure. Partial-failure visibility is acceptance #2 of the
      // ticket, and it cannot be delivered by a message that never renders.
      //
      // The copy is built entirely from OUR strings — the adapter's own
      // `message` is deliberately not interpolated, per the same rule as the
      // partial-failure branch below: marketplace response text is untrusted
      // third-party output and never becomes user-facing error copy here.
      if (
        result.bscOptions.length === 0 &&
        result.slOptions.length === 0 &&
        result.errors.length > 0
      ) {
        setMessage(
          blockedMessageFromErrors(SYNC_FAILED_PREFIX, result.errors) ??
            `${SYNC_FAILED_PREFIX}.`,
        );
        return;
      }

      if (result.bscOptions.length > 0 && result.slOptions.length > 0) {
        // Both platforms have data — show reconciliation modal
        setReconciliationData(result);
        setShowReconciliation(true);
        // Not `result.message`: its warning suffix interpolates each adapter's
        // own error text. The modal is opening anyway, so there is nothing to say.
        setMessage(null);
      } else if (checklistOpened(result)) {
        // NEO-496 — one marketplace plus the checklist is two sources, and a
        // checklist alone is one the operator must place by hand: Reconcile
        // opens on this fetch, the first auto-sync included, exactly as it
        // does for two marketplaces. A marketplace side that FAILED still
        // blocks, as it would the single-platform store: nothing is known
        // about it, and lining sets up against half a picture is a guess.
        const plan = planSinglePlatformStore(
          result.errors,
          skippedSidesOf(result),
        );
        if (plan.kind === "blocked") {
          setMessage(partialFailureMessage(SYNC_FAILED_PREFIX, plan));
          return;
        }
        setReconciliationData(result);
        setShowReconciliation(true);
        setMessage(null);
      } else {
        // Only ONE platform has data. Storing that is a claim about BOTH sides:
        // the store may act on rows linked to the side that came back empty. So
        // the empty side has to have been genuinely REACHED and genuinely empty.
        //
        // NEO-211 (plan B): if any adapter errored, we know nothing about the
        // empty side, so write nothing at all and name the platform that failed.
        // Deliberately NOT calling onDone() here — onDone returns EntityColumn
        // to idle mode, which unmounts this form and takes the alert (and its
        // Retry button) with it. The operator has to be able to see that their
        // data was left alone and to re-run the sync.
        // NEO-239: a side skipped for lack of ids is not "reached and empty",
        // so it never enters coveredSides — otherwise this store would unlink
        // every child's slot on a marketplace the fetch never queried.
        const plan = planSinglePlatformStore(
          result.errors,
          skippedSidesOf(result),
        );
        if (plan.kind === "blocked") {
          setMessage(partialFailureMessage(SYNC_FAILED_PREFIX, plan));
          return;
        }

        // NEO-300: a set a grouped parallel already holds is not a new
        // insert. Filtered out of what is STORED only — `returnedIds` below
        // stays the whole fetch, because the grouped row's link is still
        // listed and must not read as delisted.
        const skipped = heldRowsReturnedBy(groupedParallels, result);
        // NEO-305: and a set another set in the brand already holds.
        const brandSkipped = heldRowsReturnedBy(brandHeldRows, result);
        const held = heldIdSets([...skipped, ...brandSkipped]);
        // NEO-312: and a set another variant type in this set holds — where
        // "Make insert of…" / "Make parallel of…" moved it. Not named in the
        // note, same as the modal, which hides these from Pending without a
        // word. The auto-sync waits for this list, so it is never undefined
        // here on the first run.
        for (const id of usedIdentifiers?.bscPlatformValues ?? []) held.bsc.add(id);
        for (const id of usedIdentifiers?.slPlatformValues ?? []) held.sportlots.add(id);
        const items = [
          ...result.bscOptions
            .filter((o: PlatformItem) => !held.bsc.has(o.platformValue))
            .map((o: PlatformItem) => ({
              value: o.value,
              platformData: { bsc: o.platformValue as string | undefined, sportlots: undefined },
            })),
          ...result.slOptions
            .filter((o: PlatformItem) => !held.sportlots.has(o.platformValue))
            .map((o: PlatformItem) => ({
              value: o.value,
              platformData: { bsc: undefined, sportlots: o.platformValue as string | undefined },
            })),
        ];

        // NEO-325 — rule A (Jason): a name two or more marketplace ids share
        // is never stored without the operator. If anything this store would
        // write is one of those ids, open Reconcile on the same fetch instead
        // — one side may be empty there, and the modal handles that like any
        // other unpaired item. Keyed on ids (`twinIds`), never on names.
        if (storeItemsHitTwins(items, result.twinIds)) {
          setReconciliationData(result);
          setShowReconciliation(true);
          setMessage(null);
          return;
        }

        // NEO-300: everything that came back is already grouped. Nothing to
        // store, but the operator is told why rather than the panel closing on
        // a sync that looked like it did nothing.
        if (items.length === 0 && skipped.length + brandSkipped.length > 0) {
          setHeldSkipped(skipped);
          setHeldTotal(skipped.length);
          setBrandHeldSkipped(brandSkipped);
          setMessage(`No new ${variantsLabel.toLowerCase()} to add.`);
          return;
        }

        // NEO-239 — NOTHING CAME BACK, AND THAT IS NOT A FAILURE.
        //
        // Either both sides were skipped for want of ids on this chain (a
        // hand-built subtree: `skippedSides` is both, `errors` is empty), or a
        // side that WAS reached genuinely had nothing. In neither case is there
        // anything to store, anything to unlink, or anything to retry — the
        // only useful next move is "+ Custom", which lives on the idle column
        // behind this form. So go idle rather than sitting on a Retry the
        // operator cannot act on.
        //
        // A routing rule, not an optimisation: leaving the panel up stranded
        // ten E2E flows at the Inserts column of a hand-made subtree (CI run
        // 5), and it is what a real operator building a set by hand meets on
        // their very first Sync.
        if (items.length === 0) {
          setMessage(null);
          onDone?.();
          return;
        }

        // NEO-296 — REPLAYED until the store says it is finished. The store
        // stops on a write budget and reports `hasMore`; a single call would
        // drop every row past it and this panel would say otherwise. See
        // `storeReconciledUntilDone`.
        const { stored, converged } = await storeReconciledUntilDone(
          storeReconciledOptions,
          {
            level: "insert",
            parentId: variantTypeId,
            reconciledItems: items,
            // Every side that was REACHED — the store is allowed to detach
            // links only on those. Without it the mutation infers coverage
            // from the items it was handed and never touches the empty side at
            // all; with a SKIPPED side wrongly in it, the mutation would
            // detach every child's slot on a marketplace nobody asked
            // (NEO-239).
            coveredSides: plan.coveredSides,
            // What the FETCH returned, which on this path is the whole story:
            // the empty side comes through as [], the statement that licenses
            // unlinking its rows.
            returnedIds: returnedIdsFromFetch(result),
          },
        );
        const unlinkedRows: UnlinkedEntry[] = stored.unlinked ?? [];
        setUnlinkedTotal(stored.unlinkedTotal);

        setUnlinked(unlinkedRows);
        // NEO-300: the store re-checks in its own transaction and may have
        // left alone rows this filter missed — they join the same note.
        const heldAll = mergeServerHeld(skipped, stored, isGroupedHere);
        setHeldSkipped(heldAll.rows);
        setHeldTotal(heldAll.total);
        setBrandHeldSkipped(brandSkipped);
        // NEO-325: with what was sent, so a withheld twin is named by its id.
        const holds = storeHoldsOf(stored, items);
        setStoreHolds(holds);
        const outcome =
          // NEO-296 — the count is the SERVER'S (`optionsCount`: rows now
          // linked), never `items.length`. The old sentence counted what was
          // SENT, so a truncated store told the operator a number nothing had
          // written. `items.length` survives only as a fallback for a result
          // shape that predates the field.
          //
          // A store that did not converge gets the server's own sentence,
          // which names how many rows it did not reach and what to do —
          // composing our own here is how this went wrong the first time.
          // `result.message` is never used: it carries the adapter-text
          // warning suffix.
          converged
            ? `Stored ${stored.optionsCount ?? items.length} variants (single platform)`
            : (stored.message ??
              "Some variants were not stored. Run the sync again to store the rest.");
        setMessage(outcome);

        // A detach the operator has not seen is a silent data change. Hold the
        // panel open so the notice renders; they close it themselves. Same for
        // an unfinished store — closing would take the only account of it.
        // NB: empty-empty-no-errors MUST land here and call onDone — it is the
        // normal path for a custom subtree (both adapters short-circuit), and
        // EntityColumn renders this form INSTEAD of the idle "+ Custom" button
        // while mode === "sync", so not returning to idle hides that button.
        // NEO-300: likewise a skip — closing would hide that the sync left
        // grouped parallels alone.
        if (
          converged &&
          unlinkedRows.length === 0 &&
          heldAll.total === 0 &&
          brandSkipped.length === 0 &&
          holds === null
        ) {
          if (embedded) {
            // NEO-724 (Jason, 2026-12-03): the wizard lists what was stored, as a
            // multi-platform build does, "so the user can see the inserts that were
            // built" and edit odd marketplace names. Reconcile opens on the stored rows.
            setStoredIds({
              bsc: items.flatMap((i) => (i.platformData.bsc ? [i.platformData.bsc] : [])),
              sportlots: items.flatMap((i) =>
                i.platformData.sportlots ? [i.platformData.sportlots] : [],
              ),
              message: outcome,
            });
            setReconciliationData(result);
            setListAfterStore(true);
            setShowReconciliation(true);
            setMessage(null);
          } else {
            onDone?.();
          }
        }
      }
    } catch (error) {
      // NEO-211 F3: the thrown text here is a Convex/adapter error that can
      // carry a marketplace URL, a response body or a credential hint, and this
      // catch also covers the single-platform store call. Our own fixed string;
      // the detail stays in the Convex logs. Keeps the SYNC_FAILED_PREFIX lead
      // so the isError branch still renders Retry + Cancel.
      // NEO-625: the fixed string left nothing in any log. Sentry gets the
      // error's name, function and request id (server) or scrubbed message (client).
      reportCaughtError(error, { feature: "variant-form", step: "sync" });
      setMessage(`${SYNC_FAILED_PREFIX}. Nothing was changed.`);
    } finally {
      setLoading(false);
      setSettled(true);
    }
  };

  const handleReconciliationConfirm = async (result: ReconciledResult) => {
    // Both read off the fetch result the modal was built from. If it is gone
    // we say nothing rather than guessing — see `coveredSidesFromFetch`. A side
    // the fetch SKIPPED for lack of ids is subtracted too (NEO-239): it raises
    // no error, and calling it covered would unlink every child's slot on a
    // marketplace that was never asked.
    const covered = coveredSidesFromFetch(
      reconciliationData?.errors,
      skippedSidesOf(reconciliationData),
    );
    const returnedIds = reconciliationData
      ? returnedIdsFromFetch(reconciliationData)
      : undefined;
    // Clear any previous failure so a retry does not show a stale reason.
    setSaveError(null);
    const toStoreItem = (item: ReconciledResult["items"][number]) => ({
      value: item.value,
      platformData: item.platformData,
      // Forwarded so every allocated slot gets the marketplace's own set
      // name. A set may map to several sets per side, and without labels
      // the slots are indistinguishable ids downstream.
      platformLabels: item.platformLabels,
      metadata: item.metadata,
      // NEO-211 (plan E): the NB row this modal row IS. With it the store
      // treats a title edit as a rename of that row, keeping its _id and its
      // whole subtree; without it, a rename was delete-and-reinsert.
      existingId: item.existingId,
      // NEO-325: a set the operator made with "Make its own set" is matched
      // by identity only, so a twin saved after its namesake is its own row
      // instead of being withheld against it by name.
      ...(item.identityOnly ? { identityOnly: true } : {}),
      // NEO-496: the checklist sections, only when the dialog says them —
      // absent leaves the row's links untouched, present replaces them.
      ...(item.checklistSectionKeys !== undefined
        ? { checklistSectionKeys: item.checklistSectionKeys }
        : {}),
    });
    // NEO-729 — sets the operator filed as inserts go first, under the set's
    // Insert type; everything else is stored under this type exactly as before.
    const placedItems = result.items.filter((item) => item.placement !== undefined);
    const reconciledItems = result.items
      .filter((item) => item.placement === undefined)
      .map(toStoreItem);
    let placedHolds: StoreHolds | null = null;
    // What the placed store itself reported storing; set once it finished.
    let placedStoredCount: number | undefined;
    let placedCommitted = false;
    let drained;
    try {
      if (placedItems.length > 0) {
        // The modal only offers placement when it was handed `insertPlacement`.
        if (!insertPlacement) throw new Error("placement without an Insert type");
        const placedStore = placedItems.map((item) => {
          const store = toStoreItem(item);
          const placement = item.placement;
          if (placement?.kind !== "joinInsert") return store;
          // Joining an existing insert: that row, under its own title (no rename).
          const joined = insertPlacement.inserts.find(
            (insert) => insert.id === placement.insertId,
          );
          if (!joined) throw new Error("placement into an insert that is gone");
          return { ...store, existingId: joined.id, value: joined.title };
        });
        // No coveredSides / returnedIds: this call only adds; the unlink pass
        // belongs to the Parallels store below.
        const placedDrain = await storeReconciledUntilDone(storeReconciledOptions, {
          level: "insert",
          parentId: insertPlacement.insertTypeId,
          reconciledItems: placedStore,
          bscAxisFrom: variantTypeId,
        });
        if (!placedDrain.converged) {
          setSaveError(
            placedDrain.stored.message ??
              "Some sets were not stored. Press Save to store the rest.",
          );
          return;
        }
        placedHolds = storeHoldsOf(placedDrain.stored, placedStore);
        placedStoredCount = placedDrain.stored.optionsCount;
        placedCommitted = true;
      }
      // NEO-296 — replayed until the store is finished; see the doSync path.
      drained = await storeReconciledUntilDone(storeReconciledOptions, {
        level: "insert",
        parentId: variantTypeId,
        reconciledItems,
        // Every side that answered. The modal opens when both returned rows, or
        // (NEO-325) when a one-sided fetch carried a name twin — then the empty
        // side was reached and empty, exactly as the single-platform store
        // would have claimed. Derived from the fetch either way. Spread
        // rather than assigned so an absent fetch result OMITS the arg — the
        // store then unlinks nothing, instead of being told both sides were fine.
        ...(covered ? { coveredSides: covered } : {}),
        // NEO-211 F1: what the MARKETPLACE returned, sent separately from what the
        // operator confirmed above. The store cannot derive "no longer listed"
        // from `reconciledItems`: a restored row is always in there (so a delisted
        // set could never be unlinked) and a row the operator disbanded is not
        // (so a set the marketplace still lists looked delisted, and the admin got
        // a false "No longer listed" notice). Derived from the FETCH, never from
        // the modal's output.
        ...(returnedIds ? { returnedIds } : {}),
      });
    } catch (error) {
      // Our own fixed string: the thrown text is a Convex server error that can
      // carry marketplace/response detail, and it must not reach the DOM.
      // Deliberately does NOT close the dialog — the operator's whole
      // reconciliation is in there and closing would discard it.
      // NEO-625: reported, so a save that fails before it leaves the browser
      // (the Convex client refusing an argument) is no longer invisible.
      reportCaughtError(error, { feature: "variant-form", step: "reconcile-save" });
      // NEO-729 — once the sets filed as inserts are stored, they ARE saved.
      setSaveError(
        placedCommitted
          ? "Some of these sets are saved. Press Save to finish the rest, or Cancel to close."
          : "Couldn't save these sets. Nothing was changed — press Save to try again, or Cancel to close.",
      );
      return;
    }
    const { stored, converged } = drained;
    if (!converged) {
      // NEO-296 — the store is still reporting more to do. The dialog STAYS
      // OPEN, carrying the server's own account of what it did not reach:
      // Save re-sends the identical list, which is exactly what continues the
      // walk, and closing here would report a finished reconciliation that is
      // not one.
      setSaveError(
        stored.message ??
          "Some sets were not stored. Press Save to store the rest.",
      );
      return;
    }
    setShowReconciliation(false);
    const unlinkedRows = stored.unlinked ?? [];
    setUnlinkedTotal(stored.unlinkedTotal);
    setUnlinked(unlinkedRows);
    // NEO-300: the modal's header already named what the client filter held
    // back. If the store left alone MORE than that — rows the loaded tree did
    // not show as held — the panel stays up to say so, with the whole list.
    //
    // Likewise anything the store WITHHELD or could not check (StoreHoldNotices):
    // the operator has to act on it, so the panel stays up to carry it.
    const heldAll = mergeServerHeld(modalHeldRows, stored, isGroupedHere);
    const holds = mergeStoreHolds(placedHolds, storeHoldsOf(stored, reconciledItems));
    if (heldAll.extra > 0 || holds !== null) {
      setHeldSkipped(heldAll.extra > 0 ? heldAll.rows : []);
      setHeldTotal(heldAll.extra > 0 ? heldAll.total : 0);
      setStoreHolds(holds);
      setMessage(
        savedSetsMessage(
          stored.optionsCount !== undefined &&
            (placedItems.length === 0 || placedStoredCount !== undefined)
            ? stored.optionsCount + (placedStoredCount ?? 0)
            : result.items.length,
        ),
      );
      return;
    }
    // Same rule as the single-platform path: a silent detach is not acceptable,
    // so the panel stays up to carry the notice.
    if (unlinkedRows.length === 0) onDone?.();
  };

  useEffect(() => {
    // Gate on baseVariant being loaded (object or null) so the SL Base
    // prefix can flow into fetchRawOptions on the first call. Without
    // this, doSync fires before getBaseVariantBySet resolves and
    // baseSlPrefix arrives empty.
    //
    // NEO-300: gated on the insert tree too. The single-platform branch filters
    // against it, and a sync that fired before it loaded would re-create every
    // grouped parallel as an insert — the bug this gate exists to prevent.
    // NEO-305: and on the brand's other sets' SportLots ids, for the same
    // reason — a sync before they load would offer them as new.
    // NEO-312: and on the ids the set's OTHER variant types hold. The
    // single-platform branch stores with no dialog, so a sync before they
    // load re-creates a row "Make insert of…" just moved away.
    if (
      sportValue &&
      yearValue &&
      baseVariant !== undefined &&
      insertTree !== undefined &&
      brandHolders !== undefined &&
      usedIdentifiers !== undefined &&
      !triggered.current
    ) {
      triggered.current = true;
      doSync();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- doSync deliberately omitted — same one-shot auto-sync latch; including it would loop
  }, [sportValue, yearValue, baseVariant, insertTree, brandHolders, usedIdentifiers]);

  // a11y: `loading` hides the ENTIRE button row below (Retry/Cancel), so a
  // click on Retry unmounts itself on the very next render — the browser
  // drops focus to <body> with no recovery. Guarded on the actual blur (per
  // this codebase's rAF-focus-park lesson) so it only fires when something
  // really did just vanish, not on every loading change.
  useEffect(() => {
    const wasLoading = wasLoadingRef.current;
    wasLoadingRef.current = loading;
    if (!wasLoading && loading && document.activeElement === document.body) {
      panelRef.current?.focus();
    }
  }, [loading]);

  // a11y: clicking the unlink notice's Dismiss unmounts the notice — Dismiss
  // included — with no sibling control taking focus. Same guard shape as
  // above, keyed on the notice's own visibility instead of `loading`.
  useEffect(() => {
    const hadUnlinked = hadUnlinkedRef.current;
    hadUnlinkedRef.current = unlinked.length > 0;
    if (hadUnlinked && unlinked.length === 0 && document.activeElement === document.body) {
      panelRef.current?.focus();
    }
  }, [unlinked]);

  // NEO-724: the store's ids not yet in the saved-rows query, once that query has answered. A render
  // behind is normal; one that stays missing (an id the store linked somewhere this query does not
  // list) must not hold the skeleton and Next, so after a moment the step falls back to the plain
  // "Stored N variants" panel, as before the list-after-store.
  const storedRowsMissing =
    listAfterStore &&
    !!storedIds &&
    existingVariantRows !== undefined &&
    !storedIdsSeeded(storedIds, existingVariantRows);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);
  // The fallback unmounts the loading block, which may hold focus, and mounts the panel with no focus
  // move of its own (onDone does nothing here and the shell's heading focus keys on the step). So the
  // panel takes focus once it is drawn, but only if focus was on the body or inside that block.
  const loadingGroupRef = useRef<HTMLDivElement | null>(null);
  const parkFocusOnPanel = useRef(false);
  useEffect(() => {
    if (!parkFocusOnPanel.current) return;
    parkFocusOnPanel.current = false;
    panelRef.current?.focus({ preventScroll: true });
  }, [showReconciliation, listAfterStore]);
  useEffect(() => {
    if (!storedRowsMissing || !storedIds) return;
    const fallBack = window.setTimeout(() => {
      const active = document.activeElement;
      parkFocusOnPanel.current =
        !active || active === document.body || !!loadingGroupRef.current?.contains(active);
      setShowReconciliation(false);
      setListAfterStore(false);
      setMessage(storedIds.message);
      setStoredIds(null);
      onDoneRef.current?.();
    }, STORED_ROWS_WAIT_MS);
    return () => window.clearTimeout(fallBack);
  }, [storedRowsMissing, storedIds]);

  // NEO-681: Reconcile is wanted but not drawable yet (its fetch result or the rows it
  // reads are still arriving). In the wizard the step says so instead of showing nothing.
  const reconcileReady =
    showReconciliation &&
    !!reconciliationData &&
    existingVariantRows !== undefined &&
    insertTree !== undefined &&
    // NEO-724: the dialog snapshots the saved rows once, on open, so after a store it waits
    // until the query shows every id the store wrote.
    (!listAfterStore ||
      !storedIds ||
      storedIdsSeeded(storedIds, existingVariantRows));
  // NEO-724: the wizard's two waits — the first sync, and Reconcile's own data — show one
  // loading block in the shape of what is coming, in place of the "Syncing" card.
  const reconcileLoading =
    embedded && ((!settled && !showReconciliation) || (showReconciliation && !reconcileReady));
  const busy = embedded && (loading || !settled || (showReconciliation && !reconcileReady));
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  return (
    <>
      {/* NEO-681: in the wizard the Reconcile dialog is the step's own heading, so the
          "Syncing" card steps aside once it is on screen. The Set Builder keeps it. */}
      {!(embedded && showReconciliation) && !reconcileLoading && (
      <div
        ref={panelRef}
        tabIndex={-1}
        aria-labelledby={headingId}
        className="bg-raised p-6 rounded-lg shadow shadow-offset"
      >
        <h2 id={headingId} className="text-xl font-semibold mb-4">
          Syncing {variantsLabel}
        </h2>

        {loading && (
          <p className="text-ink-3 mb-4">
            Fetching {variantsLabel.toLowerCase()} for {setNameValue || "..."} from all connected platforms...
          </p>
        )}
        {/* PR 451 (NEO-487) — "Waiting on BuySportsCards… 12s" while the
            fetch is held up by a BSC call. Not while the Reconcile dialog is
            open over this panel: it carries its own line for its Base
            check, and one wait line on the page is the rule. */}
        <WaitingOnMarketplaceRun
          runKey={waitKey}
          active={loading && !showReconciliation}
          marketplace="BuySportsCards"
          className="mb-4"
        />

        {(() => {
          const isError =
            !!message &&
            (message.startsWith("Error") ||
              message.startsWith("Failed") ||
              message.startsWith(SYNC_FAILED_PREFIX));
          return (
            <>
              {/* NEO-211 (plan D): rows the marketplace stopped listing. The
                  rows are still ours — only the marketplace link went away —
                  so this is a notice, not an error, and it sits above the
                  outcome message it explains. */}
              {!showReconciliation && (
                <SyncDoneNotice
                  notices={buildUnlinkedNotices(unlinked, "insert", {
                    totalsBySide: totalsBySideFor(unlinked, unlinkedTotal),
                  })}
                  onDismiss={() => setUnlinked([])}
                  // NEO-260: name the Dismiss button per column. Variants and
                  // Parallels can each show a notice at once, and a bare
                  // "Dismiss notice" gives both the same accessible name —
                  // ambiguous for a screen reader, and an ambiguous
                  // resource-id for an E2E `id:` selector, which Maestro
                  // matches as an UNANCHORED regex.
                  columnLabel="Variants"
                />
              )}

              {message && !showReconciliation && (
                // WCAG 4.1.3: the success/info case ("Stored N variants…")
                // needs a role too, or a screen-reader user gets zero
                // announcement that the sync finished — role="status" implies
                // aria-live="polite" on its own, so no explicit aria-live here.
                <div
                  role={isError ? "alert" : "status"}
                  className={
                    isError
                      ? "p-3 mb-4 bg-neon-pink/10 border border-neon-pink-text rounded-md text-neon-pink-text text-sm"
                      : "p-3 mb-4 bg-notice-info-bg border border-notice-info-rule rounded-md text-notice-info-ink text-sm"
                  }
                >
                  {message}
                  {!isError && heldTotal > 0 && (
                    <p id={heldSummaryId} className="mt-1">
                      {heldSummary}
                    </p>
                  )}
                  {!isError && brandHeldSkipped.length > 0 && (
                    <p id={brandHeldSummaryId} className="mt-1">
                      {linkedInBrandSummary(brandHeldSkipped.length)}
                    </p>
                  )}
                </div>
              )}

              {/* a11y audit (NEO-300): the toggle and list sit OUTSIDE the
                  status region — opened inside it, every row would be read
                  aloud. The summary above is what gets announced. */}
              {message && !showReconciliation && !isError && heldTotal > 0 && (
                <div className="-mt-2 mb-4 px-3">
                  <HeldElsewhereNote
                    tone="panel"
                    rows={heldSkipped}
                    total={heldTotal}
                    summary={heldSummary}
                    summaryId={heldSummaryId}
                    toggleLabel={GROUPED_TOGGLE_LABEL}
                  />
                </div>
              )}
              {message &&
                !showReconciliation &&
                !isError &&
                brandHeldSkipped.length > 0 && (
                  <div className="-mt-2 mb-4 px-3">
                    <HeldElsewhereNote
                      tone="panel"
                      rows={brandHeldSkipped}
                      summary={linkedInBrandSummary(brandHeldSkipped.length)}
                      summaryId={brandHeldSummaryId}
                      toggleLabel={LINKED_TOGGLE_LABEL}
                    />
                  </div>
                )}

              {/* Mounted for the whole sync, empty until the store answers:
                  its status regions must exist BEFORE they fill, or a screen
                  reader may never announce them. */}
              <StoreHoldNotices
                holds={storeHolds && !showReconciliation && !isError ? storeHolds : null}
              />

              {!loading && !showReconciliation && !(embedded && !isError) && (
                <div className="flex gap-2">
                  {isError && <NeonButton onClick={doSync}>Retry</NeonButton>}
                  {/* NEO-681: the wizard's footer (Back, Next) is how a step is left. */}
                  {!embedded && (
                    <NeonButton variant="negative" onClick={onDone}>
                      {isError ? "Cancel" : "Close"}
                    </NeonButton>
                  )}
                </div>
              )}
            </>
          );
        })()}
      </div>
      )}

      {reconcileLoading && (
        <EmbeddedReconcileLoading
          groupRef={loadingGroupRef}
          title={variantTypeValue ? `Reconcile ${variantsLabel}` : null}
          // NEO-724: no marketplace claim (a set with no links fetches from none), and no names before they load.
          note={variantTypeValue ? `Loading ${variantsLabel.toLowerCase()}…` : "Loading…"}
          waitKey={waitKey}
          waiting={loading && !showReconciliation}
        />
      )}

      {reconcileReady && reconciliationData && (
        <ReconciliationModal
          isOpen={showReconciliation}
          presentation={presentation}
          // NEO-681 (Jason, 2026-11-26): the wizard's Reconcile parallels lists every
          // pending checklist section, as if "Show all checklist sections" were ticked.
          showAllChecklistInitially={embedded && variantKind === "parallel"}
          renderFooter={renderFooter}
          cardCounts={cardCounts}
          readyInitiallyOpen={listAfterStore}
          onClose={() => {
            setSaveError(null);
            setShowReconciliation(false);
            setListAfterStore(false);
            onDone?.();
          }}
          onConfirm={handleReconciliationConfirm}
          saveError={saveError}
          insertPlacement={insertPlacement}
          level="insert"
          levelLabel={variantsLabel}
          twinIds={reconciliationData.twinIds}
          baseCheck={checksAgainstBase ? { variantTypeId } : undefined}
          // NEO-325 — where the reconciled rows are saved: the set and this
          // variant type.
          parentPath={
            setNameValue && variantTypeValue
              ? [setNameValue, variantTypeValue].join(HOLDER_PATH_SEPARATOR)
              : undefined
          }
          twinNotice={
            // Said only when twins are WHY the modal opened (one side empty);
            // a two-sided reconcile is what the operator expects. NEO-496: a
            // dialog the checklist opened was never going to be a store.
            reconciliationData.twinIds &&
            !listAfterStore &&
            !checklistOpened(reconciliationData) &&
            (reconciliationData.bscOptions.length === 0 ||
              reconciliationData.slOptions.length === 0)
              ? twinReconcileNotice(reconciliationData.twinIds)
              : undefined
          }
          showAllSlInitially={
            !!reconciliationData.twinIds &&
            !checklistOpened(reconciliationData) &&
            (reconciliationData.bscOptions.length === 0 ||
              reconciliationData.slOptions.length === 0)
          }
          pausedSides={reconciliationData.pausedSides ?? []}
          skippedSides={skippedSidesOf(reconciliationData)}
          // Jason, 2026-11-26: "with SL paused that column can hide right now" (temporary).
          hiddenSources={pausedSites.has("sportlots") ? HIDDEN_WHILE_SL_PAUSED : undefined}
          checklist={
            reconciliationData.checklist
              ? {
                  sections: reconciliationData.checklist.sections,
                  matches: reconciliationData.checklist.matches,
                  rowLinks: reconciliationData.checklist.rowLinks,
                  scope: checklistScope,
                }
              : undefined
          }
          initialData={{
            autoMatched: reconciliationData.autoMatched,
            unmatchedBsc: reconciliationData.unmatchedBsc,
            unmatchedSl: reconciliationData.unmatchedSl,
            // NEO-137: lets the modal offer an already-claimed SL set to a
            // second NB row (the 1996 Score shared-set case).
            slCandidates: reconciliationData.slCandidates,
          }}
          showMetadata
          setName={setNameValue || ""}
          manufacturer={manufacturerValue || ""}
          extraSlPrefixes={(() => {
            // extraSlPrefixes wants human display strings for the SL prefix
            // filter (the stored value is a numeric SL radio ID).
            // NEO-137: every attached SL slot carries a label, so this is
            // simply "the label of each slot" — primary included. That
            // subsumes the old sportlotsDisplay-plus-platformLabels union.
            if (!baseVariant) return [];
            const prefixes: string[] = [];
            const seen = new Set<string>();
            for (const { slot } of slotEntries(baseVariant, "sportlots")) {
              const label = slotLabel(baseVariant, "sportlots", slot);
              if (label && !seen.has(label)) {
                seen.add(label);
                prefixes.push(label);
              }
            }
            return prefixes;
          })()}
          usedSlPlatformValues={usedIdentifiers?.slPlatformValues}
          usedBscPlatformValues={usedIdentifiers?.bscPlatformValues}
          heldElsewhere={{
            rows: modalHeldRows,
            summary: groupedAsParallelsSummary(modalHeldRows.length),
            toggleLabel: GROUPED_TOGGLE_LABEL,
          }}
          heldInBrand={{
            rows: modalBrandHeldRows,
            summary: linkedInBrandSummary(modalBrandHeldRows.length),
            toggleLabel: LINKED_TOGGLE_LABEL,
          }}
          existingRows={existingVariantRows?.map((r) => ({
            // NEO-211 (plan E): carried through the modal so a rename inside it
            // stays a rename of THIS row.
            existingId: r._id,
            value: r.value,
            // The modal speaks marketplace IDs, not slots.
            platformData: {
              // Source ids only: a `variant`-tagged id is the BSC axis a row
              // was filed under (NEO-729), not a set to map.
              bsc: bscSourceIds(r, "insert"),
              sportlots: slotIds(r, "sportlots"),
            },
            metadata: r.metadata,
          }))}
        />
      )}
    </>
  );
}

/**
 * NEO-729 — the notices of the two stores a Parallels save can make (the sets
 * filed as inserts, then the rest) read as one: lists joined, totals summed.
 */
function mergeStoreHolds(a: StoreHolds | null, b: StoreHolds | null): StoreHolds | null {
  if (!a) return b;
  if (!b) return a;
  return {
    withheld: [...a.withheld, ...b.withheld],
    withheldTotal: a.withheldTotal + b.withheldTotal,
    subtreeWalkSkipped: a.subtreeWalkSkipped || b.subtreeWalkSkipped,
    siblings: [...(a.siblings ?? []), ...(b.siblings ?? [])],
    siblingsTotal: (a.siblingsTotal ?? 0) + (b.siblingsTotal ?? 0),
    renames: [...(a.renames ?? []), ...(b.renames ?? [])],
    renamesTotal: (a.renamesTotal ?? 0) + (b.renamesTotal ?? 0),
  };
}

/** NEO-724 — how long the step waits for the saved-rows query to show a stored id before it stops waiting. */
const STORED_ROWS_WAIT_MS = 3000;

/** NEO-724 — has the saved-rows query caught up with every marketplace id the store wrote? */
function storedIdsSeeded(
  stored: { bsc: string[]; sportlots: string[] },
  rows: ReadonlyArray<Parameters<typeof slotIds>[0]>,
): boolean {
  const have = {
    bsc: new Set(rows.flatMap((r) => slotIds(r, "bsc"))),
    sportlots: new Set(rows.flatMap((r) => slotIds(r, "sportlots"))),
  };
  return (
    stored.bsc.every((id) => have.bsc.has(id)) &&
    stored.sportlots.every((id) => have.sportlots.has(id))
  );
}

/**
 * NEO-681 / NEO-724 — the wizard's Reconcile step while it waits (the first sync, then
 * Reconcile's own data): the step's heading (a bar until the variant type resolves), grey
 * bars in the shape of the Ready and Pending sections, a screen-reader line, and the
 * marketplace wait line. It takes focus when the "Syncing" card it replaced dropped it.
 */
function EmbeddedReconcileLoading({
  groupRef,
  title,
  note,
  waitKey,
  waiting,
}: {
  groupRef: React.RefObject<HTMLDivElement | null>;
  title: string | null;
  note: string;
  waitKey: string | null;
  waiting: boolean;
}) {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  // The panel this replaced held focus and is gone, so focus is on the page body. The heading takes it
  // once it exists; until then (a bar stands in for it) the group itself does, so it never sits on the body.
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || active === groupRef.current) {
      (headingRef.current ?? groupRef.current)?.focus({ preventScroll: true });
    }
  }, [title, groupRef]);
  return (
    <div ref={groupRef} tabIndex={-1} role="group" aria-label={title ?? "Reconcile"} className="space-y-4 focus:outline-none">
      {title ? (
        <h2 ref={headingRef} tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus:outline-none">
          {title}
        </h2>
      ) : (
        <span aria-hidden="true" className="block h-7 w-48 rounded bg-rule motion-safe:animate-pulse" />
      )}
      <LoadingNote>{note}</LoadingNote>
      <WaitingOnMarketplaceRun
        runKey={waitKey}
        active={waiting}
        marketplace="BuySportsCards"
      />
      <div className="space-y-6">
        <section className="space-y-3">
          <span aria-hidden="true" className="block h-4 w-24 rounded bg-rule motion-safe:animate-pulse" />
          <SkeletonBars rows={3} />
        </section>
        <section className="space-y-3">
          <span aria-hidden="true" className="block h-4 w-28 rounded bg-rule motion-safe:animate-pulse" />
          <SkeletonBars rows={5} />
        </section>
      </div>
    </div>
  );
}
