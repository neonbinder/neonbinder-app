/**
 * NEO-941 (P2-C2) — the Set Up wizard's Reconcile Inserts / Reconcile Parallels step, on the server,
 * for the MCP's `set_reconcile_options` and `set_reconcile_save`. The web keeps its screens
 * (`VariantForm` and the `ReconciliationModal` it opens); their pure rules moved to
 * `convex/lib/reconcile/*` in C1 and are called here unchanged.
 *
 *   options({ setId, which })   `VariantForm.doSync`: the same reads, the same `fetchRawOptions` call
 *                               (the fetch cache answers), then `planVariantSync` in the wizard's
 *                               embedded mode. Says what the form would do with the fetch: say it is
 *                               blocked, store it as it is (and show the saved rows, once stored), open
 *                               Reconcile (the dialog's opening state, `seedReconciliation`), or go idle.
 *                               Writes nothing.
 *   save({ setId, which, ... }) either `accept` (the form's own automatic store of a one-sided fetch) or
 *                               `actions` (the operator's moves in the dialog, replayed through the
 *                               dialog's own reducer `reconcileSources`, then the dialog's Save:
 *                               `reconciledItemsOf`, `planReconcileConfirm`, `runReconcileConfirm`).
 *                               Both drain through `storeReconciledOptions` until it is done, with
 *                               `refuseUnlink: true`. `dryRun` does everything but the store.
 *
 * The plan rules, each where it lands:
 *  - D5 "Ports move code, they never re-derive it": every rule here is a function `VariantForm` or the
 *    dialog calls. The few lines the dialog holds inline (which Pending rows it lists, the title-clash
 *    view) are copied with a note, and `ReconciliationModal.serverParity.test.tsx` renders the real
 *    dialog on the same data to keep them in step.
 *  - D7 "The agent never replaces or removes a checklist, re-maps a mapped Base, deletes rows, or
 *    detaches links": a DETACH or DISBAND of a set that is already saved is refused here (the operator's
 *    to do), and the store is called with `refuseUnlink` (B5), which refuses, inside its transaction,
 *    any call that would detach a stale link.
 *  - Invariant 5, "Every attached marketplace id stays attached unless the operator detaches it, or that
 *    side was fetched successfully, no longer returns it, and the operator is told": the agent is not
 *    the operator, so a save that would detach is refused and the operator does it in the app.
 *  - B4 "No marketplace id in any MCP input, output or new public return": every marketplace item goes
 *    out as an opaque handle (`h_` + 12 hex of SHA-256 over the set, the source and the id) and comes
 *    back as one. A save reads the fetch again and resolves each handle against what the dialog would
 *    hold; an unknown handle is refused. A checklist section's handle is hashed too, so all three
 *    sources read alike.
 *  - S5: every handle is resolved against this set's own data; a placement may only name an insert of
 *    this set's own Insert type; typed values are cleaned of invisible characters and capped.
 *
 * Every public function is `requireAdmin` first. Nothing here is stored (invariant 9): the dialog's
 * state is built again on every call, and the replay is what the agent sends.
 */
import { ConvexError, v, type Infer } from "convex/values";
import type { FunctionArgs } from "convex/server";
import { action, internalQuery } from "./_generated/server";
import type { ActionCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { pausedPlatforms } from "./marketplacePause";
import { primarySlot, slotEntries, slotIds, slotLabel } from "./platformSlots";
import { variantTypeKind } from "./variantRole";
import { RECONCILE_UNLINK_REFUSED } from "./setReconciliation";
import { MAX_CARD_NUMBER_PREFIX_LENGTH } from "./cardNumberPrefix";
import { variantTypeOfKind } from "./lib/setUpFacts";
import { optionHandle, type HandleSide } from "./lib/optionHandles";
import { stripInvisible } from "./lib/stripInvisible";
import { bscSourceIds } from "./lib/reconcile/bscSourceIds";
import {
  SYNC_FAILED_PREFIX,
  checklistOpened,
  planReconcileConfirm,
  planVariantSync,
  runReconcileConfirm,
  type VariantSyncPlan,
} from "./lib/reconcile/planVariantSync";
import {
  HOLDER_PATH_SEPARATOR,
  heldRowsReturnedBy,
  parallelsInTree,
  type HeldRow,
} from "./lib/reconcile/heldElsewhere";
import {
  coveredSidesFromFetch,
  returnedIdsFromFetch,
  skippedSidesOf,
} from "./lib/reconcile/selectorSyncFeedback";
import {
  MARKETPLACE_SOURCES,
  SOURCES_WITH_CHECKLIST,
  SOURCE_KEYS,
  reconcileSources,
  type PlatformItem,
  type ReadySet,
  type ReconciliationAction,
  type ReconciliationState,
  type SourceKey,
} from "./lib/reconcile/reconciliationSources";
import {
  reconciledItemsOf,
  seedReconciliation,
  type ReconciliationSeed,
} from "./lib/reconcile/seedReconciliation";
import { scopedPendingOf } from "./lib/reconcile/pendingView";
import { checkKey, runBaseMatchCheck, type BaseSignatureResult } from "./lib/baseMatchProbeRun";
import type { BaseJudgement } from "../lib/cards/base-match";
import { readyTitleClashes, titleClashMessage } from "./lib/reconcile/readyTitleClashes";
import { storeReconciledUntilDone } from "./lib/reconcile/storeReconciledUntilDone";
import type {
  InsertPlacementOptions,
  Placement,
  RawOptionsResult,
  ReconcileChecklist,
  ReconcileExistingRow,
  ReconciledResult,
  SlCandidateGroup,
} from "./lib/reconcile/reconcileTypes";

// ---------------------------------------------------------------------------
// Sentences, written for the agent, except the two that are the form's
// own (`SYNC_FAILED_PREFIX`, "No new … to add.") and the title-clash sentences, which are the dialog's.
// ---------------------------------------------------------------------------

export const NOT_A_SET_MESSAGE = "Reconcile is for a set. Pick the set, then reconcile its inserts or parallels.";
export const noTypeMessage = (which: Which) => `This set has no ${which === "inserts" ? "Inserts" : "Parallels"} type yet.`;
export const NOTHING_ASKED_MESSAGE =
  "Say what to save: accept to store the fetch as it is, or actions for the choices you make (an empty list saves the dialog as it opens).";
export const BOTH_ASKED_MESSAGE = "Say either accept or actions, not both.";
export const TOO_MANY_ACTIONS_MESSAGE = "That's more actions than one save takes. Save in smaller batches.";
export const ACCEPT_NEEDS_OPEN_MESSAGE =
  "This fetch isn't one the app stores by itself: it needs the choices the dialog asks for. Send actions instead.";
export const ACTIONS_NEED_STORE_MESSAGE =
  "This fetch is stored as it is, with nothing to reconcile by hand until it is stored. Send accept first.";
export const UNKNOWN_HANDLE_MESSAGE =
  "That choice isn't in the dialog any more. Ask for the reconcile options again and pick from them.";
export const UNKNOWN_SET_MESSAGE =
  "That set isn't in the dialog. Ask for the reconcile options again, or name a set an earlier action made.";
export const AMBIGUOUS_SET_MESSAGE = "More than one set in the dialog looks like that one. Name one of the others.";
export const NO_CHANGE_MESSAGE =
  "That changed nothing, so it was left out: the choice may already hold, or can't be made here (two items from one source, or a checklist section onto a set whose saved sections aren't known).";
export const SAVED_SET_MESSAGE =
  "That set is already saved, and taking links off a saved set is for the operator. Open Reconcile in the app to do it.";
export const NO_PLACEMENT_MESSAGE =
  "Only a set that isn't saved yet can be filed as an insert, and only when this set has an Insert type.";
export const UNKNOWN_INSERT_MESSAGE =
  "That insert isn't one a parallel can join: only inserts of this set's own Insert type with no BuySportsCards link are offered.";
export const EMPTY_TITLE_MESSAGE = "A set needs a name.";
export const NOTHING_TO_SAVE_MESSAGE = "There are no sets to save. Make at least one set first.";
export const IDLE_MESSAGE = "Nothing came back to store, and nothing needs storing.";
export const SAVE_FAILED_MESSAGE = "Couldn't save these sets. Nothing was changed — try again.";
export const PARTLY_SAVED_MESSAGE = "Some of these sets are saved. Save again to finish the rest.";
export const UNFINISHED_MESSAGE = "Some sets were not stored. Save again to store the rest.";
export const UNLINK_REFUSED_MESSAGE =
  "Saving this would take a marketplace link off a set, because the marketplace no longer lists it. Nothing was saved. Taking a link off is for the operator: open Reconcile in the app.";

/** Most actions one save replays (plan P2-D: `set_reconcile_save` actions <= 200). */
export const MAX_ACTIONS = 200;
/** Most items one action names. */
export const MAX_ITEMS_PER_ACTION = 200;
/** S5: a typed set title / card prefix is capped. */
export const MAX_TITLE_LENGTH = 200;
/** The ONE prefix ceiling (NEO-291): the attributes panel and the dialog's store both use it. */
export const MAX_PREFIX_LENGTH = MAX_CARD_NUMBER_PREFIX_LENGTH;

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

const whichValidator = v.union(v.literal("inserts"), v.literal("parallels"));
type Which = Infer<typeof whichValidator>;
const kindOf = (which: Which): "insert" | "parallel" => (which === "inserts" ? "insert" : "parallel");

const sourceValidator = v.union(v.literal("bsc"), v.literal("sportlots"), v.literal("checklist"));
const marketSideValidator = v.union(v.literal("bsc"), v.literal("sportlots"));
const refusalValidator = v.object({ ok: v.literal(false), message: v.string() });
type Refusal = { ok: false; message: string };
const refuse = (message: string): Refusal => ({ ok: false, message });

/** NEO-325: one pending marketplace set's check against the saved Base (Reconcile Parallels only). */
const baseCheckValidator = v.object({
  verdict: v.union(v.literal("match"), v.literal("mismatch"), v.literal("unverifiable")),
  /** The dialog's own reason sentence for the verdict. */
  reason: v.string(),
});

const itemOutValidator = v.object({
  /** Opaque (B4): what an action takes back. */
  handle: v.string(),
  name: v.string(),
  /** Parallels only, a marketplace set the Base check ran on: its verdict and reason (no marketplace id in it). */
  baseCheck: v.optional(baseCheckValidator),
  /** A checklist section only: its card count and kind. */
  rowCount: v.optional(v.number()),
  kind: v.optional(v.string()),
});

const heldOutValidator = v.object({
  name: v.string(),
  parentName: v.optional(v.string()),
  path: v.optional(v.array(v.string())),
});

const setOutValidator = v.object({
  /** Opaque: what an action takes back (a saved set is named by its row, an unsaved one by its links). */
  handle: v.string(),
  title: v.string(),
  /** The set is a row already saved: its links can be added to, never taken off (D7). */
  saved: v.boolean(),
  confidence: v.number(),
  ownSet: v.optional(v.boolean()),
  /** Its saved checklist sections weren't handed over: none can be added, none are ever sent. */
  checklistLinksUnknown: v.optional(v.boolean()),
  cardNumberPrefix: v.optional(v.string()),
  links: v.object({
    bsc: v.array(itemOutValidator),
    sportlots: v.array(itemOutValidator),
    checklist: v.array(itemOutValidator),
  }),
});

const dialogValidator = v.object({
  /** Why the dialog is open: both marketplaces, the checklist, a name twin, or the saved rows after a store. */
  reason: v.union(v.literal("bothSides"), v.literal("checklist"), v.literal("twins"), v.literal("afterStore")),
  /** The Ready sets as the dialog opens: restored rows, then the reconciler's own pairs. */
  sets: v.array(setOutValidator),
  /** The Pending columns as the dialog lists them (`showAll` lists every row). */
  pending: v.object({
    bsc: v.array(itemOutValidator),
    sportlots: v.array(itemOutValidator),
    checklist: v.array(itemOutValidator),
  }),
  /**
   * Parallels only, when the Base check ran (NEO-325, `VariantForm` `baseCheck`): the pending marketplace sets
   * whose card count or first card disagree with the saved Base. The dialog sets them aside behind "Show N that
   * don't match the Base" and `pending` leaves them out; each carries its reason. A handle here still works for
   * PROMOTE_SOLO (a set-aside row is promoted by its own "Make its own set"); PROMOTE_SOLO_MANY (Keep all) leaves
   * them out.
   */
  setAside: v.optional(v.object({ bsc: v.array(itemOutValidator), sportlots: v.array(itemOutValidator) })),
  /** Pending rows the default view leaves out (SportLots names that don't open with this set's; sections of the other kind). */
  notListed: v.object({ sportlots: v.number(), checklist: v.number() }),
  /** Columns the dialog hides (SportLots, while it is paused). */
  hiddenSources: v.array(sourceValidator),
  pausedSides: v.array(marketSideValidator),
  skippedSides: v.array(marketSideValidator),
  /** Marketplace sets whose name two or more ids share: never paired for the agent. */
  twins: v.object({ bsc: v.array(v.string()), sportlots: v.array(v.string()) }),
  /** Sets another row of this variant type holds (grouped parallels): left alone. */
  held: v.array(heldOutValidator),
  /** Sets another set in the brand holds (SportLots): left alone. */
  heldInBrand: v.array(heldOutValidator),
  /** Ranked SportLots candidates for a BuySportsCards set that stayed unpaired. */
  slCandidates: v.array(
    v.object({
      bsc: v.string(),
      candidates: v.array(v.object({ sl: v.string(), confidence: v.number(), alreadyMatched: v.boolean() })),
    }),
  ),
  /** Parallels only, when the set has an Insert type: the inserts a parallel can join. */
  placement: v.optional(v.object({ inserts: v.array(v.object({ insertId: v.id("selectorOptions"), title: v.string() })) })),
  /** Which checklist sections the default view lists (`all` when no kind). */
  checklistScope: v.optional(v.union(v.literal("base-child"), v.literal("other"), v.literal("all"))),
});

const storePlanItemValidator = v.object({ name: v.string(), source: marketSideValidator, handle: v.string() });

const optionsResultValidator = v.union(
  refusalValidator,
  v.object({ ok: v.literal(true), which: whichValidator, kind: v.literal("blocked"), message: v.string() }),
  v.object({ ok: v.literal(true), which: whichValidator, kind: v.literal("idle"), message: v.string() }),
  v.object({
    ok: v.literal(true),
    which: whichValidator,
    kind: v.literal("nothingNew"),
    message: v.string(),
    held: v.array(heldOutValidator),
    heldInBrand: v.array(heldOutValidator),
  }),
  v.object({
    ok: v.literal(true),
    which: whichValidator,
    /** One marketplace has data and every side was reached: the app stores it as it is (`save` with `accept`). */
    kind: v.literal("store"),
    items: v.array(storePlanItemValidator),
    held: v.array(heldOutValidator),
    heldInBrand: v.array(heldOutValidator),
    /** Every one of those sets is already saved: the app then shows them in the dialog to edit; `dialog` is that. */
    stored: v.boolean(),
    dialog: v.optional(dialogValidator),
  }),
  v.object({
    ok: v.literal(true),
    which: whichValidator,
    /** The dialog opens: the operator's choices decide. */
    kind: v.literal("open"),
    dialog: dialogValidator,
  }),
);
type OptionsResult = Infer<typeof optionsResultValidator>;

const itemRefValidator = v.object({ source: sourceValidator, handle: v.string() });
/** A set: a handle `options` gave, or `newSet: n`, the nth set an earlier action of this save made (from 1). */
const setRefValidator = v.object({ handle: v.optional(v.string()), newSet: v.optional(v.number()) });
const placementChoiceValidator = v.union(
  v.null(),
  v.object({ kind: v.literal("newInsert") }),
  v.object({ kind: v.literal("joinInsert"), insertId: v.id("selectorOptions") }),
);

/**
 * The operator's moves in the dialog, `reconcileSources`' own actions (PROMOTE_PAIR, PROMOTE_GROUP,
 * PROMOTE_SOLO, PROMOTE_SOLO_MANY, ATTACH, DETACH, DISBAND, RENAME, UPDATE_METADATA) with handles for
 * keys, plus PLACE, the placement control's own choice. Nothing else is accepted (B6's pattern).
 */
const actionValidator = v.union(
  v.object({ type: v.literal("PROMOTE_PAIR"), a: itemRefValidator, b: itemRefValidator }),
  v.object({ type: v.literal("PROMOTE_GROUP"), items: v.array(itemRefValidator) }),
  v.object({ type: v.literal("PROMOTE_SOLO"), item: itemRefValidator }),
  v.object({ type: v.literal("PROMOTE_SOLO_MANY"), source: sourceValidator, handles: v.array(v.string()) }),
  v.object({ type: v.literal("ATTACH"), set: setRefValidator, item: itemRefValidator }),
  v.object({ type: v.literal("DETACH"), set: setRefValidator, item: itemRefValidator }),
  v.object({ type: v.literal("DISBAND"), set: setRefValidator }),
  v.object({ type: v.literal("RENAME"), set: setRefValidator, title: v.string() }),
  v.object({ type: v.literal("UPDATE_METADATA"), set: setRefValidator, cardNumberPrefix: v.string() }),
  v.object({ type: v.literal("PLACE"), set: setRefValidator, placement: placementChoiceValidator }),
);
type Action = Infer<typeof actionValidator>;

const savedSetValidator = v.object({
  name: v.string(),
  /** The set was already a saved row (this save renames or adds to it). */
  saved: v.boolean(),
  links: v.object({ bsc: v.number(), sportlots: v.number(), checklist: v.number() }),
  placement: v.optional(v.union(v.literal("newInsert"), v.literal("joinInsert"))),
});

const holdsValidator = v.object({
  /** Items the store held back: label and why (its own reason words). */
  withheld: v.array(v.object({ label: v.string(), reason: v.string() })),
  withheldTotal: v.number(),
  /** Items held back against this variant type's own rows. */
  withheldSiblings: v.array(v.object({ label: v.string(), reason: v.string() })),
  withheldSiblingsTotal: v.number(),
  /** Titles the store refused to change (it applied the links anyway). */
  renamesRefused: v.array(v.object({ label: v.string(), requested: v.string(), reason: v.string() })),
  renamesRefusedTotal: v.number(),
  subtreeWalkSkipped: v.boolean(),
  /** Rows the store left where they are because they already live elsewhere in the set or brand. */
  leftAlone: v.array(v.string()),
  leftAloneTotal: v.number(),
});

const saveResultValidator = v.union(
  refusalValidator,
  v.object({
    ok: v.literal(true),
    dryRun: v.boolean(),
    /** Something was written. Always false for a dry run, and for a fetch with nothing to store. */
    wrote: v.boolean(),
    /** How the save went: the one-sided store, the dialog's Save, or nothing to store. */
    kind: v.union(v.literal("stored"), v.literal("confirmed"), v.literal("nothingNew"), v.literal("idle")),
    message: v.string(),
    /** What was stored (or, dry run, would be). */
    sets: v.array(savedSetValidator),
    /** Dry run only: every action and check the save would have refused, so all can be fixed at once. */
    refusals: v.array(v.object({ index: v.optional(v.number()), message: v.string() })),
    /** The server's count of rows now linked (absent for a dry run). */
    storedCount: v.optional(v.number()),
    /** The store stopped before the end of the list: save again. */
    unfinished: v.boolean(),
    holds: v.optional(holdsValidator),
  }),
);
type SaveResult = Infer<typeof saveResultValidator>;

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The set's variant type of this kind (`variantTypeOfKind`, as the wizard picks it), or why there is none. */
export const variantTypeFor = internalQuery({
  args: { setId: v.id("selectorOptions"), which: whichValidator },
  returns: v.object({ isSet: v.boolean(), variantTypeId: v.optional(v.id("selectorOptions")) }),
  handler: async (ctx, args) => {
    const set = await ctx.db.get(args.setId);
    if (!set || set.level !== "setName") return { isSet: false };
    const types = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", args.setId))
      .collect();
    const type = variantTypeOfKind(types, kindOf(args.which));
    return { isSet: true, ...(type ? { variantTypeId: type._id } : {}) };
  },
});

type Gathered = {
  setId: Id<"selectorOptions">;
  which: Which;
  variantTypeId: Id<"selectorOptions">;
  variantKind: "insert" | "parallel";
  variantTypeValue: string;
  setNameValue: string;
  manufacturerValue: string;
  extraSlPrefixes: string[];
  result: RawOptionsResult;
  plan: VariantSyncPlan;
  existingRows: ReconcileExistingRow[];
  /** The saved rows' marketplace ids, as `storedIdsSeeded` reads them. */
  savedIds: { bsc: Set<string>; sportlots: Set<string> };
  insertPlacement: InsertPlacementOptions | undefined;
  groupedParallels: HeldRow[];
  brandHeldRows: HeldRow[];
  usedBsc: string[] | undefined;
  usedSl: string[] | undefined;
  hiddenSources: SourceKey[];
};

/**
 * `VariantForm`'s reads and `doSync`'s fetch, then its decision. The wizard embeds the form, so the
 * decision is made in embedded mode. Returns a refusal in the form's own words when the fetch fails.
 */
async function gather(ctx: ActionCtx, setId: Id<"selectorOptions">, which: Which): Promise<Gathered | Refusal> {
  const found = await ctx.runQuery(internal.setUpReconcile.variantTypeFor, { setId, which });
  if (!found.isSet) return refuse(NOT_A_SET_MESSAGE);
  if (!found.variantTypeId) return refuse(noTypeMessage(which));
  const variantTypeId = found.variantTypeId;

  const chain = await ctx.runQuery(api.selectorOptions.getAncestorChain, { id: variantTypeId });
  const valueOf = (level: string) => chain.find((a) => a.level === level)?.value;
  const sportValue = valueOf("sport");
  const yearValue = valueOf("year");
  const setNameValue = valueOf("setName");
  const manufacturerValue = valueOf("manufacturer");
  const variantTypeRow = chain.find((a) => a.level === "variantType");
  const variantTypeValue = variantTypeRow?.value;
  // `doSync` does not fetch without a sport and a year.
  if (!sportValue || !yearValue || !setNameValue || !variantTypeValue) return refuse(NOT_A_SET_MESSAGE);
  const variantKind = kindOf(which);

  const usedIdentifiers = await ctx.runQuery(api.selectorOptions.getUsedInsertIdentifiersBySet, {
    setId,
    excludeVariantTypeId: variantTypeId,
  });
  const existingVariantRows = await ctx.runQuery(api.selectorOptions.getSelectorOptions, {
    level: "insert",
    parentId: variantTypeId,
  });
  // NEO-729 — a parallel can be filed as an insert when the set has an Insert type.
  let insertPlacement: InsertPlacementOptions | undefined;
  if (variantKind === "parallel") {
    const setVariantTypes = await ctx.runQuery(api.selectorOptions.getSelectorOptions, {
      level: "variantType",
      parentId: setId,
    });
    const insertTypeRow = setVariantTypes.find((r) => variantTypeKind(r) === "insert");
    if (insertTypeRow) {
      const insertTypeRows = await ctx.runQuery(api.selectorOptions.getSelectorOptions, {
        level: "insert",
        parentId: insertTypeRow._id,
      });
      insertPlacement = {
        insertTypeId: insertTypeRow._id,
        inserts: insertTypeRows
          .filter((r) => slotIds(r, "bsc").length === 0)
          .map((r) => ({ id: r._id, title: r.value })),
      };
    }
  }
  const baseVariant = await ctx.runQuery(api.selectorOptions.getBaseVariantBySet, { setId });
  const insertTree = await ctx.runQuery(api.selectorOptions.getInsertTreeByVariantType, { variantTypeId });
  const groupedParallels: HeldRow[] = parallelsInTree(insertTree);
  const brandHolders = await ctx.runQuery(api.setParallelConversion.getBrandSlHolders, { variantTypeId });
  const brandHeldRows: HeldRow[] = brandHolders.rows.map((r) => ({
    key: r.key,
    name: r.name,
    bsc: [],
    sportlots: r.sportlots,
  }));

  let result: RawOptionsResult;
  try {
    result = (await ctx.runAction(api.setReconciliation.fetchRawOptions, {
      level: "insert",
      parentId: variantTypeId,
      parentFilters: {
        sport: sportValue,
        year: yearValue,
        manufacturer: manufacturerValue,
        setName: setNameValue,
        variantType: variantTypeValue,
      },
      // NEO-137: the SL display name is the PRIMARY SLOT's label (`VariantForm.doSync`).
      ...(() => {
        if (!baseVariant) return {};
        const slot = primarySlot(baseVariant, "sportlots");
        if (!slot) return {};
        const label = slotLabel(baseVariant, "sportlots", slot);
        return label ? { baseSlPrefix: label } : {};
      })(),
    })) as RawOptionsResult;
  } catch {
    // The thrown text can carry a marketplace URL or a credential hint: ours only (NEO-211 F3).
    return refuse(`${SYNC_FAILED_PREFIX}. Nothing was changed.`);
  }

  const plan = planVariantSync(result, {
    held: groupedParallels,
    brandHeld: brandHeldRows,
    used: usedIdentifiers,
    embedded: true,
  });

  // `extraSlPrefixes`: the label of each SportLots slot the Base holds (`VariantForm`).
  const extraSlPrefixes: string[] = [];
  if (baseVariant) {
    const seen = new Set<string>();
    for (const { slot } of slotEntries(baseVariant, "sportlots")) {
      const label = slotLabel(baseVariant, "sportlots", slot);
      if (label && !seen.has(label)) {
        seen.add(label);
        extraSlPrefixes.push(label);
      }
    }
  }

  return {
    setId,
    which,
    variantTypeId,
    variantKind,
    variantTypeValue,
    setNameValue,
    manufacturerValue: manufacturerValue ?? "",
    extraSlPrefixes,
    result,
    plan,
    existingRows: existingVariantRows.map((r) => ({
      // NEO-211 (plan E): carried so a rename inside the dialog stays a rename of THIS row.
      existingId: r._id,
      value: r.value,
      platformData: {
        // Source ids only: a `variant`-tagged id is the BSC axis a row was filed under (NEO-729).
        bsc: bscSourceIds(r, "insert"),
        sportlots: slotIds(r, "sportlots"),
      },
      metadata: r.metadata,
    })),
    savedIds: {
      bsc: new Set(existingVariantRows.flatMap((r) => slotIds(r, "bsc"))),
      sportlots: new Set(existingVariantRows.flatMap((r) => slotIds(r, "sportlots"))),
    },
    insertPlacement,
    groupedParallels,
    brandHeldRows,
    usedBsc: usedIdentifiers.bscPlatformValues,
    usedSl: usedIdentifiers.slPlatformValues,
    // Jason, 2026-11-26: "with SL paused that column can hide right now" (`VariantForm`).
    hiddenSources: pausedPlatforms().has("sportlots") ? ["sportlots"] : [],
  };
}

// ---------------------------------------------------------------------------
// The Base check (NEO-325), for Reconcile Parallels
// ---------------------------------------------------------------------------

/** Verdicts by `checkKey(side, platformValue)`; null when the check is off (not a Parallels step, or no usable Base). */
type BaseChecks = ReadonlyMap<string, BaseJudgement> | null;

/**
 * `VariantForm` passes `baseCheck` for the PARALLEL variant type only (a parallel is the Base's checklist
 * in another colour, an insert is not), and the dialog's probe hook then reads the Base's signature and checks
 * each pending marketplace set against it. This is that hook's run on the server (`runBaseMatchCheck`, the same
 * batching, judging and sign-in stop; `lib/cards/base-match.ts` decides): same calls, `api.baseMatchProbe.*`.
 *
 * Off (null) exactly where the dialog's check is off: not a parallel type, a signature that is not `ok` (a Base
 * with no cards and no Set Up run included), or a call that threw. A set that could not be probed is
 * `unverifiable`, never a mismatch, so it stays listed.
 */
async function baseChecksOf(
  ctx: ActionCtx,
  g: Gathered,
  scope: { bsc: readonly string[]; sportlots: readonly string[] },
  budgetMs?: number,
): Promise<BaseChecks> {
  if (g.variantKind !== "parallel") return null;
  if (scope.bsc.length === 0 && scope.sportlots.length === 0) return null;
  try {
    let signature: BaseSignatureResult = await ctx.runQuery(api.baseMatchProbe.getBaseSignatureForVariantType, {
      variantTypeId: g.variantTypeId,
    });
    // NEO-681: a Base with no cards yet, in a set with a Set Up run, is checked against the Base's cached
    // marketplace cards; a failed call is the same `noCards`: no check.
    if (signature.status === "noCards" && signature.setUpRun) {
      try {
        signature = await ctx.runAction(api.baseMatchProbe.baseSignatureFromCache, { variantTypeId: g.variantTypeId });
      } catch {
        // stays `noCards`
      }
    }
    if (signature.status !== "ok") return null;
    return await runBaseMatchCheck(signature, scope, {
      probeBsc: (ids) => ctx.runAction(api.baseMatchProbe.probeBscSets, { variantTypeId: g.variantTypeId, variantNameIds: ids }),
      probeSlFirstPage: (ids) => ctx.runAction(api.baseMatchProbe.probeSlFirstPage, { setIds: ids, variantTypeId: g.variantTypeId }),
      probeSlCount: (ids) => ctx.runAction(api.baseMatchProbe.probeSlCount, { setIds: ids, variantTypeId: g.variantTypeId }),
    }, { budgetMs });
  } catch {
    return null;
  }
}

/**
 * NEO-941: the Base check's wall-clock inside `save`, kept under `options`'s (the check's own default, 5
 * minutes) so the store still has room before the action's 10-minute limit. Ids it does not reach get no
 * verdict, and Keep all leaves them out.
 */
export const SAVE_CHECK_BUDGET_MS = 2 * 60_000;

const isSetAside = (checks: BaseChecks, source: SourceKey, platformValue: string): boolean =>
  checks?.get(checkKey(source as "bsc" | "sportlots", platformValue))?.verdict === "mismatch";

// ---------------------------------------------------------------------------
// The dialog, as `VariantForm` hands it to `ReconciliationModal`
// ---------------------------------------------------------------------------

type DialogProps = {
  checklist: ReconcileChecklist | undefined;
  seed: ReconciliationSeed;
  modalHeld: HeldRow[];
  modalBrandHeld: HeldRow[];
  twinIds: RawOptionsResult["twinIds"];
  showAllSlInitially: boolean;
  showAllChecklistInitially: boolean;
  pausedSides: string[];
  skippedSides: string[];
  slCandidates: SlCandidateGroup[] | undefined;
};

/** What `VariantForm` passes `ReconciliationModal`, and the dialog's own opening state. */
function dialogOf(g: Gathered): DialogProps {
  const { result } = g;
  const checklistScope: ReconcileChecklist["scope"] = g.variantKind === "parallel" ? "base-child" : "other";
  const checklist: ReconcileChecklist | undefined = result.checklist
    ? {
        sections: result.checklist.sections,
        matches: result.checklist.matches,
        rowLinks: result.checklist.rowLinks,
        tiedSectionKeys: result.checklist.tiedSectionKeys,
        scope: checklistScope,
      }
    : undefined;
  const modalHeld = heldRowsReturnedBy(g.groupedParallels, result);
  const modalBrandHeld = heldRowsReturnedBy(g.brandHeldRows, result);
  const seed = seedReconciliation({
    initialData: {
      autoMatched: result.autoMatched,
      unmatchedBsc: result.unmatchedBsc,
      unmatchedSl: result.unmatchedSl,
      slCandidates: result.slCandidates,
    },
    existingRows: g.existingRows,
    checklist,
    heldElsewhere: { rows: modalHeld },
    heldInBrand: { rows: modalBrandHeld },
    usedSlPlatformValues: g.usedSl,
    usedBscPlatformValues: g.usedBsc,
  });
  const oneSided = result.bscOptions.length === 0 || result.slOptions.length === 0;
  return {
    checklist,
    seed,
    modalHeld,
    modalBrandHeld,
    twinIds: result.twinIds,
    showAllSlInitially: !!result.twinIds && !checklistOpened(result, true) && oneSided,
    showAllChecklistInitially: g.variantKind === "parallel",
    pausedSides: result.pausedSides ?? [],
    skippedSides: skippedSidesOf(result),
    slCandidates: result.slCandidates,
  };
}

/**
 * What the dialog lists in each Pending column with its search boxes empty (`lib/reconcile/pendingView`,
 * the dialog's own memos copied: `ReconciliationModal.serverParity.test.tsx` keeps them in step).
 */
function scopedPendingFor(g: Gathered, d: DialogProps, state: ReconciliationState, showAll: boolean) {
  return scopedPendingOf(state, {
    usedBsc: g.usedBsc,
    usedSl: g.usedSl,
    setName: g.setNameValue,
    manufacturer: g.manufacturerValue,
    extraSlPrefixes: g.extraSlPrefixes,
    showAllSl: showAll || d.showAllSlInitially,
    showAllChecklist: showAll || d.showAllChecklistInitially,
    checklist: d.checklist,
  });
}

/** The Base check over what the dialog's columns list before any search (`probeScope` in the dialog). */
function baseChecksOfDialog(ctx: ActionCtx, g: Gathered, d: DialogProps, showAll: boolean): Promise<BaseChecks> {
  if (g.variantKind !== "parallel") return Promise.resolve(null);
  const scoped = scopedPendingFor(g, d, d.seed.state, showAll);
  const hidden = g.hiddenSources;
  return baseChecksOf(ctx, g, {
    bsc: hidden.includes("bsc") ? [] : scoped.bsc.map((i) => i.platformValue),
    sportlots: hidden.includes("sportlots") ? [] : scoped.sportlots.map((i) => i.platformValue),
  });
}

// ---------------------------------------------------------------------------
// Handles
// ---------------------------------------------------------------------------

const SIDE_OF: Record<SourceKey, HandleSide> = {
  bsc: "reconcileBsc",
  sportlots: "reconcileSportlots",
  checklist: "reconcileChecklist",
};

type ItemRef = { source: SourceKey; item: PlatformItem };

/** Every item and set the dialog holds, by handle. Handles are scoped to the set and the variant type. */
type Book = {
  handleOf: (source: SourceKey, platformValue: string) => string;
  resolve: (source: SourceKey, handle: string) => PlatformItem | undefined;
  setHandleOf: (key: string) => string;
  /** The keys of the seed's sets that carry this handle. */
  setKeysOf: (handle: string) => string[];
};

function setSignature(set: ReadySet): string {
  // A saved set is its row. An unsaved one is its links: no two of the reconciler's own sets share one.
  if (set.existingId !== undefined) return `row:${set.existingId}`;
  return `links:${SOURCE_KEYS.map((s) => set.links[s].map((i) => i.platformValue).sort().join("+")).join("|")}`;
}

async function bookOf(g: Gathered, state: ReconciliationState, slCandidates: SlCandidateGroup[] | undefined): Promise<Book> {
  const scope = `${g.variantTypeId}`;
  const byKey = new Map<string, { handle: string; item: PlatformItem }>();
  const byHandle = new Map<string, PlatformItem>();
  const add = async (source: SourceKey, item: PlatformItem) => {
    const key = `${source}\u0000${item.platformValue}`;
    if (byKey.has(key)) return;
    const handle = await optionHandle(String(g.setId), SIDE_OF[source], `${scope}|${item.platformValue}`);
    byKey.set(key, { handle, item });
    byHandle.set(`${source}\u0000${handle}`, item);
  };
  for (const source of SOURCE_KEYS) {
    for (const item of state.pending[source]) await add(source, item);
  }
  for (const set of state.ready) {
    for (const source of SOURCE_KEYS) {
      for (const item of set.links[source]) await add(source, item);
    }
  }
  for (const group of slCandidates ?? []) {
    await add("bsc", group.bsc);
    for (const c of group.candidates) await add("sportlots", c.sl);
  }
  // Twin ids are NOT added: a twin the lists above never held has no entry here, so it gets no handle
  // in the options and nothing can resolve to it (S1: the replay takes only what the dialog offers).

  const setHandles = new Map<string, string>();
  const keysByHandle = new Map<string, string[]>();
  for (const set of state.ready) {
    const handle = await optionHandle(String(g.setId), "reconcileSet", `${scope}|${setSignature(set)}`);
    setHandles.set(set.key, handle);
    keysByHandle.set(handle, [...(keysByHandle.get(handle) ?? []), set.key]);
  }
  return {
    handleOf: (source, platformValue) => byKey.get(`${source}\u0000${platformValue}`)?.handle ?? "",
    resolve: (source, handle) => byHandle.get(`${source}\u0000${handle}`),
    setHandleOf: (key) => setHandles.get(key) ?? "",
    setKeysOf: (handle) => keysByHandle.get(handle) ?? [],
  };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

type ItemOut = Infer<typeof itemOutValidator>;
type DialogOut = Infer<typeof dialogValidator>;

function heldOut(rows: readonly HeldRow[]) {
  // NB names only: a held row's marketplace ids stay inside.
  return rows.map((r) => ({
    name: r.name,
    ...(r.parentName !== undefined ? { parentName: r.parentName } : {}),
    ...(r.path !== undefined ? { path: r.path } : {}),
  }));
}

function dialogOut(
  g: Gathered,
  d: DialogProps,
  state: ReconciliationState,
  book: Book,
  reason: DialogOut["reason"],
  showAll: boolean,
  checks: BaseChecks,
): DialogOut {
  const sectionOf = new Map((d.checklist?.sections ?? []).map((s) => [s.sectionKey, s]));
  const rowCounts = new Map<string, number>();
  for (const link of d.checklist?.rowLinks ?? []) {
    for (const s of link.sections) if (s.rowCount !== undefined) rowCounts.set(s.sectionKey, s.rowCount);
  }
  const itemOut = (source: SourceKey, item: PlatformItem): ItemOut => {
    const verdict = source === "checklist" ? undefined : checks?.get(checkKey(source, item.platformValue));
    const base: ItemOut = {
      handle: book.handleOf(source, item.platformValue),
      name: item.value,
      ...(verdict ? { baseCheck: { verdict: verdict.verdict, reason: verdict.reason } } : {}),
    };
    if (source !== "checklist") return base;
    const section = sectionOf.get(item.platformValue);
    const rowCount = section?.rowCount ?? rowCounts.get(item.platformValue);
    return {
      ...base,
      ...(rowCount !== undefined ? { rowCount } : {}),
      ...(section?.kind !== undefined ? { kind: section.kind } : {}),
    };
  };
  const scoped = scopedPendingFor(g, d, state, showAll);
  const hidden = g.hiddenSources;
  // NEO-325: the dialog lists a pending set the Base check set aside behind "Show N that don't match the Base",
  // not in the column; `setAside` is that group, each with its reason.
  const listed = (source: SourceKey) =>
    hidden.includes(source)
      ? []
      : scoped[source].filter((i) => !isSetAside(checks, source, i.platformValue)).map((i) => itemOut(source, i));
  const setAsideOf = (source: "bsc" | "sportlots") =>
    hidden.includes(source)
      ? []
      : scoped[source].filter((i) => isSetAside(checks, source, i.platformValue)).map((i) => itemOut(source, i));
  const handlesOf = (side: "bsc" | "sportlots") =>
    (d.twinIds?.[side] ?? []).map((id) => book.handleOf(side, id)).filter((h) => h !== "");
  return {
    reason,
    sets: state.ready.map((set) => ({
      handle: book.setHandleOf(set.key),
      title: set.title,
      saved: set.existingId !== undefined,
      confidence: set.confidence,
      ...(set.ownSet ? { ownSet: true } : {}),
      ...(set.checklistLinksUnknown ? { checklistLinksUnknown: true } : {}),
      ...(set.metadata?.cardNumberPrefix ? { cardNumberPrefix: set.metadata.cardNumberPrefix } : {}),
      links: {
        bsc: set.links.bsc.map((i) => itemOut("bsc", i)),
        sportlots: set.links.sportlots.map((i) => itemOut("sportlots", i)),
        checklist: set.links.checklist.map((i) => itemOut("checklist", i)),
      },
    })),
    pending: { bsc: listed("bsc"), sportlots: listed("sportlots"), checklist: listed("checklist") },
    ...(checks ? { setAside: { bsc: setAsideOf("bsc"), sportlots: setAsideOf("sportlots") } } : {}),
    notListed: {
      sportlots: hidden.includes("sportlots") ? 0 : state.pending.sportlots.length - scoped.sportlots.length,
      checklist: state.pending.checklist.length - scoped.checklist.length,
    },
    hiddenSources: hidden,
    pausedSides: d.pausedSides.filter((s): s is "bsc" | "sportlots" => s === "bsc" || s === "sportlots"),
    skippedSides: d.skippedSides.filter((s): s is "bsc" | "sportlots" => s === "bsc" || s === "sportlots"),
    twins: { bsc: handlesOf("bsc"), sportlots: handlesOf("sportlots") },
    held: heldOut(d.modalHeld),
    heldInBrand: heldOut(d.modalBrandHeld),
    slCandidates: (d.slCandidates ?? []).map((group) => ({
      bsc: book.handleOf("bsc", group.bsc.platformValue),
      candidates: group.candidates.map((c) => ({
        sl: book.handleOf("sportlots", c.sl.platformValue),
        confidence: c.confidence,
        alreadyMatched: c.alreadyMatched,
      })),
    })),
    ...(g.insertPlacement
      ? { placement: { inserts: g.insertPlacement.inserts.map((i) => ({ insertId: i.id, title: i.title })) } }
      : {}),
    ...(d.checklist ? { checklistScope: d.checklist.scope } : {}),
  };
}

// ---------------------------------------------------------------------------
// options
// ---------------------------------------------------------------------------

/** `VariantForm.storedIdsSeeded` (copied: keep in step): the saved rows already hold every id the store would write. */
function storedIdsSeeded(
  stored: { bsc: string[]; sportlots: string[] },
  have: { bsc: Set<string>; sportlots: Set<string> },
): boolean {
  return stored.bsc.every((id) => have.bsc.has(id)) && stored.sportlots.every((id) => have.sportlots.has(id));
}

const variantsLabelOf = (g: Gathered) =>
  g.variantTypeValue.endsWith("s") ? g.variantTypeValue : `${g.variantTypeValue}s`;

export const options = action({
  args: {
    setId: v.id("selectorOptions"),
    which: whichValidator,
    /** List every Pending row, as the dialog's "Show all" does (SportLots names of other sets, every checklist section). */
    showAll: v.optional(v.boolean()),
  },
  returns: optionsResultValidator,
  handler: async (ctx, args): Promise<OptionsResult> => {
    await requireAdmin(ctx);
    const g = await gather(ctx, args.setId, args.which);
    if ("ok" in g) return g;
    const { plan } = g;
    const showAll = args.showAll === true;
    const which = args.which;

    if (plan.kind === "blocked") return { ok: true, which, kind: "blocked", message: plan.message };
    if (plan.kind === "idle") return { ok: true, which, kind: "idle", message: IDLE_MESSAGE };
    if (plan.kind === "nothingNew") {
      return {
        ok: true,
        which,
        kind: "nothingNew",
        message: `No new ${variantsLabelOf(g).toLowerCase()} to add.`,
        held: heldOut(plan.skipped),
        heldInBrand: heldOut(plan.brandSkipped),
      };
    }

    if (plan.kind === "open") {
      const d = dialogOf(g);
      const book = await bookOf(g, d.seed.state, d.slCandidates);
      const checks = await baseChecksOfDialog(ctx, g, d, showAll);
      return { ok: true, which, kind: "open", dialog: dialogOut(g, d, d.seed.state, book, plan.reason, showAll, checks) };
    }

    // plan.kind === "store": the form stores it, then (wizard, a clean store) opens the dialog on the rows.
    const storedIds = {
      bsc: plan.items.flatMap((i) => (i.platformData.bsc ? [i.platformData.bsc] : [])),
      sportlots: plan.items.flatMap((i) => (i.platformData.sportlots ? [i.platformData.sportlots] : [])),
    };
    const stored = storedIdsSeeded(storedIds, g.savedIds);
    const cleanStore = plan.skipped.length === 0 && plan.brandSkipped.length === 0;
    let dialog: DialogOut | undefined;
    if (stored && cleanStore) {
      const d = dialogOf(g);
      const book = await bookOf(g, d.seed.state, d.slCandidates);
      const checks = await baseChecksOfDialog(ctx, g, d, showAll);
      dialog = dialogOut(g, d, d.seed.state, book, "afterStore", showAll, checks);
    }
    return {
      ok: true,
      which,
      kind: "store",
      items: await Promise.all(
        plan.items.map(async (i) => {
          const source = i.platformData.bsc ? ("bsc" as const) : ("sportlots" as const);
          const id = (i.platformData.bsc ?? i.platformData.sportlots) as string;
          return { name: i.value, source, handle: await handleFor(g, source, id) };
        }),
      ),
      held: heldOut(plan.skipped),
      heldInBrand: heldOut(plan.brandSkipped),
      stored,
      ...(dialog ? { dialog } : {}),
    };
  },
});

/** The handle of an item the dialog's own lists do not hold (a store item the seed has not seen yet). */
function handleFor(g: Gathered, source: "bsc" | "sportlots", id: string): Promise<string> {
  return optionHandle(String(g.setId), SIDE_OF[source], `${g.variantTypeId}|${id}`);
}

// ---------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------

type Refused = { index: number | undefined; message: string };

type Replayed = {
  state: ReconciliationState;
  placements: Record<string, Placement>;
  refusals: Refused[];
};

/** Typed text is cleaned and capped (S5). */
function clean(text: string, max: number): string | null {
  const cleaned = stripInvisible(text).trim();
  return cleaned.length > max ? null : cleaned;
}

/**
 * Apply the agent's actions to the seed through `reconcileSources`, the dialog's own reducer. Each
 * action is resolved first (handles in, keys out), then checked against what the dialog would offer, then
 * dispatched; an action the reducer leaves unchanged is refused, as an action the dialog's controls would
 * not have sent. A refused action is left out and the replay goes on, so every refusal is reported.
 */
function replay(g: Gathered, d: DialogProps, book: Book, actions: readonly Action[], checks: BaseChecks): Replayed {
  let state = d.seed.state;
  let placements: Record<string, Placement> = {};
  const refusals: Refused[] = [];
  const made: string[] = [];

  /** An item the handle names, wherever the dialog holds it (a set's link, a Pending row, a candidate). */
  const itemOf = (ref: { source: SourceKey; handle: string }): ItemRef | null => {
    const item = book.resolve(ref.source, ref.handle);
    return item ? { source: ref.source, item } : null;
  };
  /**
   * S1: an item a solo or a Keep all PULLS must be in Pending now (the dialog's "Make its own set" and "Keep
   * all" are on Pending rows only). A Ready item, a saved set's link, a SportLots candidate that is not a Pending
   * row, or an item an earlier action of this save already moved, is not on offer: refused with the
   * unknown-handle sentence, like a handle that was never given.
   */
  const inPending = (source: SourceKey, item: PlatformItem): boolean =>
    state.pending[source].some((p) => p.platformValue === item.platformValue);
  const pulledOf = (ref: { source: SourceKey; handle: string }): ItemRef | null => {
    const found = itemOf(ref);
    return found && inPending(found.source, found.item) ? found : null;
  };
  /**
   * What the dialog's `resolveItem` finds for a drag (PAIR, GROUP, ATTACH): an item in Pending, or in a link of a
   * current Ready set ("Show mapped" makes Ready links draggable, and one marketplace set backing two NB sets is
   * production's own case). A twin or a SportLots candidate in neither is not on offer.
   */
  const draggedOf = (ref: { source: SourceKey; handle: string }): ItemRef | null => {
    const found = itemOf(ref);
    if (!found) return null;
    if (inPending(found.source, found.item)) return found;
    const inReady = state.ready.some((set) =>
      set.links[found.source].some((i) => i.platformValue === found.item.platformValue),
    );
    return inReady ? found : null;
  };
  const setKeyOf = (ref: { handle?: string; newSet?: number }): { key: string } | { error: string } => {
    if ((ref.handle === undefined) === (ref.newSet === undefined)) return { error: UNKNOWN_SET_MESSAGE };
    if (ref.newSet !== undefined) {
      const key = made[ref.newSet - 1];
      return key !== undefined && state.ready.some((s) => s.key === key) ? { key } : { error: UNKNOWN_SET_MESSAGE };
    }
    const keys = book.setKeysOf(ref.handle as string).filter((k) => state.ready.some((s) => s.key === k));
    if (keys.length === 0) return { error: UNKNOWN_SET_MESSAGE };
    if (keys.length > 1) return { error: AMBIGUOUS_SET_MESSAGE };
    return { key: keys[0] };
  };

  const dispatch = (index: number, action: ReconciliationAction): boolean => {
    const next = reconcileSources(state, action);
    if (next === state) {
      refusals.push({ index, message: NO_CHANGE_MESSAGE });
      return false;
    }
    const before = new Set(state.ready.map((s) => s.key));
    for (const set of next.ready) if (!before.has(set.key)) made.push(set.key);
    state = next;
    return true;
  };

  actions.forEach((action, index) => {
    const fail = (message: string) => void refusals.push({ index, message });
    switch (action.type) {
      case "PROMOTE_PAIR": {
        const a = draggedOf(action.a);
        const b = draggedOf(action.b);
        if (!a || !b) return fail(UNKNOWN_HANDLE_MESSAGE);
        dispatch(index, { type: "PROMOTE_PAIR", a, b });
        return;
      }
      case "PROMOTE_GROUP": {
        if (action.items.length > MAX_ITEMS_PER_ACTION) return fail(TOO_MANY_ACTIONS_MESSAGE);
        const items = action.items.map(draggedOf);
        if (items.some((i) => i === null)) return fail(UNKNOWN_HANDLE_MESSAGE);
        dispatch(index, { type: "PROMOTE_GROUP", items: items as ItemRef[] });
        return;
      }
      case "PROMOTE_SOLO": {
        const it = pulledOf(action.item);
        if (!it) return fail(UNKNOWN_HANDLE_MESSAGE);
        dispatch(index, { type: "PROMOTE_SOLO", source: it.source, item: it.item });
        return;
      }
      case "PROMOTE_SOLO_MANY": {
        if (action.handles.length > MAX_ITEMS_PER_ACTION) return fail(TOO_MANY_ACTIONS_MESSAGE);
        const items = action.handles.map((h) => pulledOf({ source: action.source, handle: h })?.item);
        if (items.some((i) => i === undefined)) return fail(UNKNOWN_HANDLE_MESSAGE);
        // NEO-325: "Keep all" never takes a set the Base check set aside (it is promoted only by its own
        // "Make its own set", a PROMOTE_SOLO), and, while the check runs, only a row it has answered for
        // (the dialog's `state === "done"`): one the time budget did not reach is "still checking" and is left out.
        const keepable = (items as PlatformItem[]).filter((i) =>
          checks !== null && action.source !== "checklist"
            ? checks.has(checkKey(action.source, i.platformValue)) && !isSetAside(checks, action.source, i.platformValue)
            : !isSetAside(checks, action.source, i.platformValue),
        );
        dispatch(index, { type: "PROMOTE_SOLO_MANY", source: action.source, items: keepable });
        return;
      }
      case "ATTACH": {
        const found = setKeyOf(action.set);
        if ("error" in found) return fail(found.error);
        const key = found.key;
        const it = draggedOf(action.item);
        if (!it) return fail(UNKNOWN_HANDLE_MESSAGE);
        dispatch(index, { type: "ATTACH", key, source: it.source, item: it.item });
        return;
      }
      case "DETACH": {
        const found = setKeyOf(action.set);
        if ("error" in found) return fail(found.error);
        const key = found.key;
        const it = itemOf(action.item);
        if (!it) return fail(UNKNOWN_HANDLE_MESSAGE);
        // D7 / invariant 5: a link on a saved set is the operator's to take off.
        if (state.ready.find((s) => s.key === key)?.existingId !== undefined) return fail(SAVED_SET_MESSAGE);
        dispatch(index, { type: "DETACH", key, source: it.source, platformValue: it.item.platformValue });
        return;
      }
      case "DISBAND": {
        const found = setKeyOf(action.set);
        if ("error" in found) return fail(found.error);
        const key = found.key;
        if (state.ready.find((s) => s.key === key)?.existingId !== undefined) return fail(SAVED_SET_MESSAGE);
        dispatch(index, { type: "DISBAND", key });
        return;
      }
      case "RENAME": {
        const found = setKeyOf(action.set);
        if ("error" in found) return fail(found.error);
        const key = found.key;
        // The title field's commit: an empty title snaps back, nothing is dispatched.
        const title = clean(action.title, MAX_TITLE_LENGTH);
        if (title === null) return fail(`Set names are at most ${MAX_TITLE_LENGTH} characters.`);
        if (!title) return fail(EMPTY_TITLE_MESSAGE);
        dispatch(index, { type: "RENAME", key, title });
        return;
      }
      case "UPDATE_METADATA": {
        const found = setKeyOf(action.set);
        if ("error" in found) return fail(found.error);
        const key = found.key;
        const prefix = clean(action.cardNumberPrefix, MAX_PREFIX_LENGTH);
        if (prefix === null) return fail(`A card prefix is at most ${MAX_PREFIX_LENGTH} characters.`);
        dispatch(index, { type: "UPDATE_METADATA", key, metadata: { cardNumberPrefix: prefix } });
        return;
      }
      case "PLACE": {
        const found = setKeyOf(action.set);
        if ("error" in found) return fail(found.error);
        const key = found.key;
        // The control is drawn only for an unsaved set, and only when the caller offered it.
        if (g.insertPlacement === undefined || state.ready.find((s) => s.key === key)?.existingId !== undefined) {
          return fail(NO_PLACEMENT_MESSAGE);
        }
        const choice = action.placement;
        if (choice !== null && choice.kind === "joinInsert" && !g.insertPlacement.inserts.some((i) => i.id === choice.insertId)) {
          return fail(UNKNOWN_INSERT_MESSAGE);
        }
        const { [key]: _gone, ...rest } = placements;
        placements = choice === null ? rest : { ...rest, [key]: choice };
        return;
      }
    }
  });
  return { state, placements, refusals };
}

// ---------------------------------------------------------------------------
// save
// ---------------------------------------------------------------------------

type SetOut = Infer<typeof savedSetValidator>;

function setsOf(items: ReconciledResult["items"]): SetOut[] {
  return items.map((item) => ({
    name: item.value,
    saved: item.existingId !== undefined,
    links: {
      bsc: item.platformData.bsc?.length ?? 0,
      sportlots: item.platformData.sportlots?.length ?? 0,
      checklist: item.checklistSectionKeys?.length ?? 0,
    },
    ...(item.placement ? { placement: item.placement.kind } : {}),
  }));
}

type Stored = Awaited<ReturnType<typeof storeReconciledUntilDone>>["stored"];

function holdsOf(stored: Stored): Infer<typeof holdsValidator> | undefined {
  const withheld = stored.withheldElsewhere ?? [];
  const siblings = stored.withheldSiblings ?? [];
  const renames = stored.renameRefused ?? [];
  const leftAlone = stored.heldElsewhere ?? [];
  const withheldTotal = Math.max(stored.withheldElsewhereTotal ?? 0, withheld.length);
  const withheldSiblingsTotal = Math.max(stored.withheldSiblingsTotal ?? 0, siblings.length);
  const renamesRefusedTotal = Math.max(stored.renameRefusedTotal ?? 0, renames.length);
  const leftAloneTotal = Math.max(stored.heldElsewhereTotal ?? 0, leftAlone.length);
  const subtreeWalkSkipped = stored.subtreeWalkSkipped === true;
  if (
    withheldTotal === 0 &&
    withheldSiblingsTotal === 0 &&
    renamesRefusedTotal === 0 &&
    leftAloneTotal === 0 &&
    !subtreeWalkSkipped
  ) {
    return undefined;
  }
  return {
    // Names and the store's own reason words only: nothing in these entries is a marketplace id.
    withheld: withheld.map((e) => ({ label: e.label, reason: String(e.reason) })),
    withheldTotal,
    withheldSiblings: siblings.map((e) => ({ label: e.label, reason: String(e.reason) })),
    withheldSiblingsTotal,
    renamesRefused: renames.map((e) => ({ label: e.value, requested: e.requested, reason: e.reason })),
    renamesRefusedTotal,
    subtreeWalkSkipped,
    leftAlone: leftAlone.map((e) => e.value),
    leftAloneTotal,
  };
}

/** Read a ConvexError's `data.code` (production redacts `.message`; `data` crosses intact). */
function errorCode(e: unknown): string | null {
  if (!(e instanceof ConvexError)) return null;
  const data: unknown = e.data;
  if (typeof data !== "object" || data === null) return null;
  const { code } = data as { code?: unknown };
  return typeof code === "string" ? code : null;
}

/**
 * S3: would the main store take a link off a set? Asks `storeReconciledOptions` for its own unlink pass with
 * `unlinkCheckOnly`, which always rolls back, so nothing is written either way.
 */
async function unlinkRefusedBy(
  ctx: ActionCtx,
  mainArgs: Omit<FunctionArgs<typeof api.setReconciliation.storeReconciledOptions>, "refuseUnlink" | "unlinkCheckOnly">,
): Promise<boolean> {
  try {
    await ctx.runMutation(api.setReconciliation.storeReconciledOptions, {
      ...mainArgs,
      refuseUnlink: true,
      unlinkCheckOnly: true,
    });
    return false;
  } catch (e) {
    // `RECONCILE_UNLINK_CHECKED` is the clean answer; any other failure is left to the real store to report.
    return errorCode(e) === RECONCILE_UNLINK_REFUSED;
  }
}

export const save = action({
  args: {
    setId: v.id("selectorOptions"),
    which: whichValidator,
    /** Store the fetch as it is: the form's own automatic store of a one-sided fetch. */
    accept: v.optional(v.boolean()),
    /** The dialog's choices, replayed in order. An empty list saves the dialog as it opens. */
    actions: v.optional(v.array(actionValidator)),
    /** Do everything but the store, and say what would be stored and every refusal. */
    dryRun: v.optional(v.boolean()),
  },
  returns: saveResultValidator,
  handler: async (ctx, args): Promise<SaveResult> => {
    await requireAdmin(ctx);
    const dryRun = args.dryRun === true;
    const accept = args.accept === true;
    // The cheap refusals first.
    if (accept && args.actions !== undefined) return refuse(BOTH_ASKED_MESSAGE);
    if (!accept && args.actions === undefined) return refuse(NOTHING_ASKED_MESSAGE);
    if (args.actions !== undefined && args.actions.length > MAX_ACTIONS) return refuse(TOO_MANY_ACTIONS_MESSAGE);

    const g = await gather(ctx, args.setId, args.which);
    if ("ok" in g) return g;
    const { plan } = g;

    // `refuseUnlink` (B5): the store refuses, in its own transaction, any call that would detach a link.
    const store = (
      storeArgs: Omit<FunctionArgs<typeof api.setReconciliation.storeReconciledOptions>, "refuseUnlink" | "unlinkCheckOnly">,
    ) =>
      ctx.runMutation(api.setReconciliation.storeReconciledOptions, { ...storeArgs, refuseUnlink: true });

    // ----- accept: `VariantForm.doSync`'s own store of a one-sided fetch -----
    if (accept) {
      if (plan.kind === "blocked") return refuse(plan.message);
      if (plan.kind === "open") return refuse(ACCEPT_NEEDS_OPEN_MESSAGE);
      if (plan.kind === "idle") {
        return { ok: true, dryRun, wrote: false, kind: "idle", message: IDLE_MESSAGE, sets: [], refusals: [], unfinished: false };
      }
      if (plan.kind === "nothingNew") {
        return {
          ok: true,
          dryRun,
          wrote: false,
          kind: "nothingNew",
          message: `No new ${variantsLabelOf(g).toLowerCase()} to add.`,
          sets: [],
          refusals: [],
          unfinished: false,
        };
      }
      const sets: SetOut[] = plan.items.map((i) => ({
        name: i.value,
        saved: false,
        links: {
          bsc: i.platformData.bsc ? 1 : 0,
          sportlots: i.platformData.sportlots ? 1 : 0,
          checklist: 0,
        },
      }));
      if (dryRun) {
        return { ok: true, dryRun, wrote: false, kind: "stored", message: `Would store ${sets.length} variants (single platform).`, sets, refusals: [], unfinished: false };
      }
      try {
        const { stored, converged } = await storeReconciledUntilDone(store, {
          level: "insert" as const,
          parentId: g.variantTypeId,
          reconciledItems: plan.items,
          coveredSides: plan.coveredSides,
          returnedIds: plan.returnedIds,
        });
        return {
          ok: true,
          dryRun,
          wrote: true,
          kind: "stored",
          message: converged
            ? `Stored ${stored.optionsCount ?? plan.items.length} variants (single platform)`
            : (stored.message ?? UNFINISHED_MESSAGE),
          sets,
          refusals: [],
          storedCount: stored.optionsCount,
          unfinished: !converged,
          holds: holdsOf(stored),
        };
      } catch (e) {
        return refuse(errorCode(e) === RECONCILE_UNLINK_REFUSED ? UNLINK_REFUSED_MESSAGE : `${SYNC_FAILED_PREFIX}. Nothing was changed.`);
      }
    }

    // ----- actions: the dialog -----
    if (plan.kind === "blocked") return refuse(plan.message);
    if (plan.kind === "idle") {
      return { ok: true, dryRun, wrote: false, kind: "idle", message: IDLE_MESSAGE, sets: [], refusals: [], unfinished: false };
    }
    if (plan.kind === "nothingNew") {
      return {
        ok: true,
        dryRun,
        wrote: false,
        kind: "nothingNew",
        message: `No new ${variantsLabelOf(g).toLowerCase()} to add.`,
        sets: [],
        refusals: [],
        unfinished: false,
      };
    }
    if (plan.kind === "store") {
      // The wizard opens the dialog on the saved rows once the store is clean; before that there is none.
      const storedIds = {
        bsc: plan.items.flatMap((i) => (i.platformData.bsc ? [i.platformData.bsc] : [])),
        sportlots: plan.items.flatMap((i) => (i.platformData.sportlots ? [i.platformData.sportlots] : [])),
      };
      if (!storedIdsSeeded(storedIds, g.savedIds) || plan.skipped.length > 0 || plan.brandSkipped.length > 0) {
        return refuse(ACTIONS_NEED_STORE_MESSAGE);
      }
    }

    const d = dialogOf(g);
    const book = await bookOf(g, d.seed.state, d.slCandidates);
    // NEO-325: the Base check is needed only to leave set-aside rows out of a "Keep all": probe just the
    // marketplace sets those actions name, as the dialog's check would have judged them.
    const keepAllScope = { bsc: [] as string[], sportlots: [] as string[] };
    for (const action of args.actions ?? []) {
      if (action.type !== "PROMOTE_SOLO_MANY" || action.source === "checklist" || action.handles.length > MAX_ITEMS_PER_ACTION) continue;
      for (const handle of action.handles) {
        const item = book.resolve(action.source, handle);
        // Every item a Keep all handle resolves to is probed; `pulledOf` still enforces Pending at replay.
        if (item) keepAllScope[action.source].push(item.platformValue);
      }
    }
    const checks = await baseChecksOf(ctx, g, keepAllScope, SAVE_CHECK_BUDGET_MS);
    const replayed = replay(g, d, book, args.actions ?? [], checks);
    const refusals: Refused[] = [...replayed.refusals];

    // The dialog's Save: disabled with nothing Ready, blocked while two sets would save under one name.
    const { state, placements } = replayed;
    if (state.ready.length === 0) refusals.push({ index: undefined, message: NOTHING_TO_SAVE_MESSAGE });
    const clashView = state.ready.map((set) => ({
      key: set.key,
      title: set.title,
      ownSet: set.ownSet,
      bsc: set.links.bsc,
      sl: set.links.sportlots,
    }));
    const parentPath = [g.setNameValue, g.variantTypeValue].join(HOLDER_PATH_SEPARATOR);
    for (const clash of readyTitleClashes(clashView, new Map(), d.seed.savedSiblings)) {
      refusals.push({ index: undefined, message: titleClashMessage(clash, parentPath) });
    }

    const items = reconciledItemsOf(state, {
      sources: d.checklist ? SOURCES_WITH_CHECKLIST : MARKETPLACE_SOURCES,
      hasChecklist: d.checklist !== undefined,
      savedChecklistKeys: d.seed.savedChecklistKeys,
      insertPlacement: g.insertPlacement,
      placements,
    });
    const sets = setsOf(items);

    // S3 (NEO-941): would the store take a link off a set? Asked BEFORE anything is committed, because a save
    // with placed sets commits those first and would then refuse at the main store with part of it saved. The
    // preflight runs the main store's own unlink pass and rolls everything back. A dry run reports it as a refusal.
    let confirmPlan: ReturnType<typeof planReconcileConfirm> | undefined;
    const covered = coveredSidesFromFetch(g.result.errors, skippedSidesOf(g.result));
    const returnedIds = returnedIdsFromFetch(g.result);
    if (refusals.length === 0 || dryRun) {
      try {
        confirmPlan = planReconcileConfirm(
          { items },
          { variantTypeId: g.variantTypeId, insertPlacement: g.insertPlacement, covered, returnedIds },
        );
      } catch {
        confirmPlan = undefined;
      }
      if (confirmPlan && (dryRun || confirmPlan.placed) && confirmPlan.main.items.length > 0) {
        const wouldUnlink = await unlinkRefusedBy(ctx, confirmPlan.main.args);
        if (wouldUnlink) refusals.push({ index: undefined, message: UNLINK_REFUSED_MESSAGE });
      }
    }

    if (dryRun) {
      return {
        ok: true,
        dryRun,
        wrote: false,
        kind: "confirmed",
        message:
          refusals.length === 0
            ? `Would save ${sets.length} ${sets.length === 1 ? "set" : "sets"}.`
            : `Would refuse: ${refusals.length} ${refusals.length === 1 ? "thing" : "things"} to fix.`,
        sets,
        refusals,
        unfinished: false,
      };
    }
    if (refusals.length > 0) {
      return refuse(`Nothing was saved. ${refusals.map((r) => (r.index === undefined ? r.message : `Action ${r.index + 1}: ${r.message}`)).join(" ")}`);
    }

    // `VariantForm.handleReconciliationConfirm`, in its order.
    const progress = { placedCommitted: false };
    try {
      const plannedConfirm =
        confirmPlan ??
        planReconcileConfirm(
          { items },
          { variantTypeId: g.variantTypeId, insertPlacement: g.insertPlacement, covered, returnedIds },
        );
      const run = await runReconcileConfirm(store, plannedConfirm, progress);
      if (run.kind === "placedUnfinished") {
        return { ok: true, dryRun, wrote: true, kind: "confirmed", message: run.message ?? UNFINISHED_MESSAGE, sets, refusals: [], unfinished: true };
      }
      const { stored, converged } = run.drained;
      return {
        ok: true,
        dryRun,
        wrote: true,
        kind: "confirmed",
        message: converged ? `Saved ${sets.length} ${sets.length === 1 ? "set" : "sets"}.` : (stored.message ?? UNFINISHED_MESSAGE),
        sets,
        refusals: [],
        storedCount: stored.optionsCount,
        unfinished: !converged,
        holds: holdsOf(stored),
      };
    } catch (e) {
      // The main store refusing after the placed sets were committed leaves a partly saved save: say so,
      // not "Nothing was saved" (the unlink sentence says it).
      if (progress.placedCommitted) return refuse(PARTLY_SAVED_MESSAGE);
      if (errorCode(e) === RECONCILE_UNLINK_REFUSED) return refuse(UNLINK_REFUSED_MESSAGE);
      return refuse(SAVE_FAILED_MESSAGE);
    }
  },
});
