/**
 * NEO-941 — what `VariantForm` decides about a Sync Inserts / Sync Parallels
 * fetch, and how it drains a confirmed Reconcile, moved out of
 * `components/SetSelector/VariantForm.tsx` unchanged. The form calls these and
 * keeps only its React state; the server can call them too.
 *
 * Pure: no React, no Convex client. Every branch below is a branch the form had,
 * in the order it had them; `plan-variant-sync.parity.test.tsx` pins them to
 * the form's source.
 */
import type { Id } from "../../_generated/dataModel";
import {
  blockedMessageFromErrors,
  coveredSidesFromFetch,
  partialFailureMessage,
  planSinglePlatformStore,
  returnedIdsFromFetch,
  skippedSidesOf,
  storeItemsHitTwins,
  type SyncSide,
} from "./selector-sync-feedback";
import {
  heldIdSets,
  heldRowsReturnedBy,
  storeHoldsOf,
  type HeldRow,
  type StoreHolds,
} from "./held-elsewhere";
import {
  storeReconciledUntilDone,
  type ReconciledStoreDrain,
  type ReconciledStoreResult,
} from "./store-reconciled-until-done";
import type { PlatformItem } from "./reconciliation-sources";
import type {
  InsertPlacementOptions,
  RawOptionsResult,
  ReconciledResult,
} from "./reconcile-types";

// Stable, unique-to-this-error-mode string. Maestro flows assert on this
// substring to verify the column surfaced (not silently swallowed) a
// platform fetch failure.
export const SYNC_FAILED_PREFIX = "Sync failed: could not load variants";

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
export function hasSavedChecklistLinks(result: { checklist?: { rowLinks?: readonly unknown[] } }): boolean {
  return (result.checklist?.rowLinks?.length ?? 0) > 0;
}

/**
 * The checklist is why Reconcile opens: a section to place (NEO-496) or, in the wizard
 * only, a revisit after saving, which shows the saved sets and their links to edit in place.
 * The Set Builder's sync, with nothing left to place, stays as it was.
 */
export function checklistOpened(
  result: Parameters<typeof fetchSourceCount>[0] & { checklist?: { rowLinks?: readonly unknown[] } },
  embedded: boolean,
): boolean {
  return fetchSourceCount(result).checklist || (embedded && hasSavedChecklistLinks(result));
}

/** One item the single-platform store is sent. */
export type SinglePlatformStoreItem = {
  value: string;
  platformData: { bsc: string | undefined; sportlots: string | undefined };
};

/** Why Reconcile opens on a fetch instead of the form storing it. */
export type VariantSyncOpenReason = "bothSides" | "checklist" | "twins";

/** What `planVariantSync` decides, one branch per thing the form does next. */
export type VariantSyncPlan =
  /** Write nothing; say this (our words, never the adapter's). */
  | { kind: "blocked"; message: string }
  /** Open Reconcile on this fetch. */
  | { kind: "open"; reason: VariantSyncOpenReason }
  /**
   * Everything that came back is already held elsewhere. Nothing to store;
   * the form says so ("No new … to add.") and names the held rows.
   */
  | { kind: "nothingNew"; skipped: HeldRow[]; brandSkipped: HeldRow[] }
  /** Nothing came back and that is not a failure: the form goes idle. */
  | { kind: "idle" }
  /** One platform has data and every side was reached: store it, replayed. */
  | {
      kind: "store";
      items: SinglePlatformStoreItem[];
      coveredSides: SyncSide[];
      returnedIds: ReturnType<typeof returnedIdsFromFetch>;
      skipped: HeldRow[];
      brandSkipped: HeldRow[];
    };

/** The ids the set's other variant types hold (`getUsedInsertIdentifiersBySet`). */
export type UsedIdentifiers = {
  bscPlatformValues?: readonly string[];
  slPlatformValues?: readonly string[];
};

export function planVariantSync(
  result: RawOptionsResult,
  {
    held,
    brandHeld,
    used,
    embedded,
  }: {
    /** The parallels grouped under this variant type's inserts. */
    held: readonly HeldRow[];
    /** The rows under the brand's other sets that hold a SportLots id. */
    brandHeld: readonly HeldRow[];
    used: UsedIdentifiers | null | undefined;
    /** Inside the Set Up wizard (never the Set Builder). */
    embedded: boolean;
  },
): VariantSyncPlan {
  if (!result.success) {
    // NEO-211 F3: `result.message` here is fetchRawOptions' OUTER-CATCH
    // string, which embeds the thrown exception text — an adapter response
    // body, a marketplace URL, or a credential hint. Raw marketplace text
    // must never reach the DOM, so the platform names are ours and the
    // detail stays in the Convex logs.
    return {
      kind: "blocked",
      message:
        blockedMessageFromErrors(SYNC_FAILED_PREFIX, result.errors) ??
        `${SYNC_FAILED_PREFIX}.`,
    };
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
    return {
      kind: "blocked",
      message:
        blockedMessageFromErrors(SYNC_FAILED_PREFIX, result.errors) ??
        `${SYNC_FAILED_PREFIX}.`,
    };
  }

  if (result.bscOptions.length > 0 && result.slOptions.length > 0) {
    // Both platforms have data — show reconciliation modal
    return { kind: "open", reason: "bothSides" };
  }

  if (checklistOpened(result, embedded)) {
    // NEO-496 — one marketplace plus the checklist is two sources, and a
    // checklist alone is one the operator must place by hand: Reconcile
    // opens on this fetch, the first auto-sync included, exactly as it
    // does for two marketplaces. A marketplace side that FAILED still
    // blocks, as it would the single-platform store: nothing is known
    // about it, and lining sets up against half a picture is a guess.
    const plan = planSinglePlatformStore(result.errors, skippedSidesOf(result));
    if (plan.kind === "blocked") {
      return { kind: "blocked", message: partialFailureMessage(SYNC_FAILED_PREFIX, plan) };
    }
    return { kind: "open", reason: "checklist" };
  }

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
  const plan = planSinglePlatformStore(result.errors, skippedSidesOf(result));
  if (plan.kind === "blocked") {
    return { kind: "blocked", message: partialFailureMessage(SYNC_FAILED_PREFIX, plan) };
  }

  // NEO-300: a set a grouped parallel already holds is not a new
  // insert. Filtered out of what is STORED only — `returnedIds` below
  // stays the whole fetch, because the grouped row's link is still
  // listed and must not read as delisted.
  const skipped = heldRowsReturnedBy(held, result);
  // NEO-305: and a set another set in the brand already holds.
  const brandSkipped = heldRowsReturnedBy(brandHeld, result);
  const heldIds = heldIdSets([...skipped, ...brandSkipped]);
  // NEO-312: and a set another variant type in this set holds — where
  // "Make insert of…" / "Make parallel of…" moved it. Not named in the
  // note, same as the modal, which hides these from Pending without a
  // word. The auto-sync waits for this list, so it is never undefined
  // here on the first run.
  for (const id of used?.bscPlatformValues ?? []) heldIds.bsc.add(id);
  for (const id of used?.slPlatformValues ?? []) heldIds.sportlots.add(id);
  const items: SinglePlatformStoreItem[] = [
    ...result.bscOptions
      .filter((o: PlatformItem) => !heldIds.bsc.has(o.platformValue))
      .map((o: PlatformItem) => ({
        value: o.value,
        platformData: { bsc: o.platformValue as string | undefined, sportlots: undefined },
      })),
    ...result.slOptions
      .filter((o: PlatformItem) => !heldIds.sportlots.has(o.platformValue))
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
    return { kind: "open", reason: "twins" };
  }

  // NEO-300: everything that came back is already grouped. Nothing to
  // store, but the operator is told why rather than the panel closing on
  // a sync that looked like it did nothing.
  if (items.length === 0 && skipped.length + brandSkipped.length > 0) {
    return { kind: "nothingNew", skipped, brandSkipped };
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
    return { kind: "idle" };
  }

  return {
    kind: "store",
    items,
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
    skipped,
    brandSkipped,
  };
}

// ===== THE CONFIRM DRAIN =====

/** One call to `storeReconciledOptions`, as a Reconcile confirm makes it. */
export type ReconcileConfirmStoreArgs = {
  level: "insert";
  parentId: Id<"selectorOptions">;
  reconciledItems: ReconcileConfirmStoreItem[];
  coveredSides?: SyncSide[];
  returnedIds?: ReturnType<typeof returnedIdsFromFetch>;
  bscAxisFrom?: Id<"selectorOptions">;
};

export type ReconcileConfirmStoreItem = {
  value: string;
  platformData: ReconciledResult["items"][number]["platformData"];
  platformLabels: ReconciledResult["items"][number]["platformLabels"];
  metadata: ReconciledResult["items"][number]["metadata"];
  existingId: ReconciledResult["items"][number]["existingId"];
  identityOnly?: true;
  checklistSectionKeys?: string[];
};

/** The calls a confirmed Reconcile makes, in order. */
export type ReconcileConfirmPlan = {
  /**
   * NEO-729 — the sets the operator filed as inserts, stored first under the
   * set's Insert type. Null when none were. No coveredSides / returnedIds:
   * this call only adds; the unlink pass belongs to the Parallels store below.
   */
  placed: { args: ReconcileConfirmStoreArgs; items: ReconcileConfirmStoreItem[] } | null;
  /** Everything else, stored under this variant type exactly as before. */
  main: { args: ReconcileConfirmStoreArgs; items: ReconcileConfirmStoreItem[] };
  /** How many sets were filed as inserts. */
  placedCount: number;
};

/**
 * What a confirmed Reconcile stores. Throws what the form threw (a placement
 * the dialog should never have offered), so the caller's catch answers.
 */
export function planReconcileConfirm(
  result: ReconciledResult,
  {
    variantTypeId,
    insertPlacement,
    covered,
    returnedIds,
  }: {
    variantTypeId: Id<"selectorOptions">;
    insertPlacement: InsertPlacementOptions | undefined;
    /** `coveredSidesFromFetch(...)` off the fetch the dialog was built from. */
    covered: ReturnType<typeof coveredSidesFromFetch>;
    /** `returnedIdsFromFetch(...)`, or undefined when the fetch is gone. */
    returnedIds: ReturnType<typeof returnedIdsFromFetch> | undefined;
  },
): ReconcileConfirmPlan {
  const toStoreItem = (item: ReconciledResult["items"][number]): ReconcileConfirmStoreItem => ({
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
    ...(item.identityOnly ? { identityOnly: true as const } : {}),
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
  let placed: ReconcileConfirmPlan["placed"] = null;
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
    placed = {
      items: placedStore,
      args: {
        level: "insert",
        parentId: insertPlacement.insertTypeId,
        reconciledItems: placedStore,
        bscAxisFrom: variantTypeId,
      },
    };
  }
  return {
    placed,
    placedCount: placedItems.length,
    main: {
      items: reconciledItems,
      args: {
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
      },
    },
  };
}

/** How far a confirm got, for the caller's catch ("some of these sets are saved"). */
export type ReconcileConfirmProgress = { placedCommitted: boolean };

export type ReconcileConfirmRun =
  /** The placed store reported more to do: stay open and say what it said. */
  | { kind: "placedUnfinished"; message: string | undefined }
  | {
      kind: "done";
      drained: ReconciledStoreDrain;
      /** What the placed store itself reported holding back, when there was one. */
      placedHolds: StoreHolds | null;
      /** What the placed store itself reported storing; set once it finished. */
      placedStoredCount: number | undefined;
    };

/**
 * Drain the plan: the placed store (when there is one) to its end, then the
 * main one, each replayed until the store says it is finished (NEO-296). A
 * store that throws throws out of here, with `progress` saying whether the
 * placed sets were already committed.
 */
export async function runReconcileConfirm(
  store: (args: ReconcileConfirmStoreArgs) => Promise<ReconciledStoreResult | null | undefined>,
  plan: ReconcileConfirmPlan,
  progress: ReconcileConfirmProgress = { placedCommitted: false },
): Promise<ReconcileConfirmRun> {
  let placedHolds: StoreHolds | null = null;
  let placedStoredCount: number | undefined;
  if (plan.placed) {
    const placedDrain = await storeReconciledUntilDone(store, plan.placed.args);
    if (!placedDrain.converged) {
      return { kind: "placedUnfinished", message: placedDrain.stored.message };
    }
    placedHolds = storeHoldsOf(placedDrain.stored, plan.placed.items);
    placedStoredCount = placedDrain.stored.optionsCount;
    progress.placedCommitted = true;
  }
  // NEO-296 — replayed until the store is finished; see the doSync path.
  const drained = await storeReconciledUntilDone(store, plan.main.args);
  return { kind: "done", drained, placedHolds, placedStoredCount };
}
