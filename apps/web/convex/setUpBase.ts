/**
 * NEO-941 (P2-B2) — the Set Up wizard's Map Base step, on the server, for the MCP's `set_base_options`
 * and `set_base_map`. The web's `BaseMappingForm` / `BaseSetPicker` keep their own screens (the
 * dialog's pure rules moved to `convex/lib/baseSetScore.ts` and `baseChecklist.ts` in B1); these two
 * actions run the same reads and the same write, so an agent sees the lists and the pre-picks the
 * dialog shows and saves through the same mutation, in the same order.
 *
 *   options({ setId })   `BaseMappingForm.doSync`: the Base's marketplace lists through
 *                        `setReconciliation.fetchRawOptions` (the fetch cache answers, so a set the
 *                        Fetch step already read asks nothing new), the set's own listing as the extra
 *                        BSC row, the checklist sections the Base may link; each list scored and
 *                        pre-picked as the picker does (`lib/baseSetPicks`, `lib/baseSetScore`).
 *   map({ setId, ... })  `BaseMappingForm.handlePickerConfirm`: re-fetch, resolve each handle against
 *                        that fresh list (an unknown one is refused), then `setVariantTypePlatformData`
 *                        (with the row's `baseVersion`, as the form sends it) and `setUpFetch.start`
 *                        with `listsOnly` (the wizard's `driver.askAgain()` once Map Base is saved).
 *
 * The plan rules, each where it lands:
 *  - D5 "Ports move code, they never re-derive it": the lists, scores and pre-picks are the picker's
 *    own functions; the write is the form's own call.
 *  - D7 "The agent never replaces or removes a checklist, re-maps a mapped Base, deletes rows, or
 *    detaches links", as Jason's invariant 5 has it (only the operator detaches): a marketplace side
 *    whose slot already holds an id is never given a different one. It is refused here against the
 *    Base's current links and again inside the mutation (`refuseReplacingLinks`, B5), where it cannot
 *    race. Filling an empty side and linking checklist sections are allowed on a mapped Base: the
 *    wizard skips Map Base once the variant-type sync has mapped the Base, so a pasted checklist's
 *    sections would otherwise never be linked.
 *  - B4 "No marketplace id in any MCP input, output or new public return: options carry opaque
 *    handles (`h_` + 12 hex of SHA-256 over setId, side and id), and a save re-fetches (the fetch
 *    cache answers) and resolves each handle against that list; an unknown handle is refused."
 *  - S5: the set must be a set, the Base is the one under it, and a checklist section must be one the
 *    Base's own list offered.
 *
 * Every public function is `requireAdmin` first. Nothing here is stored (invariant 9): the lists are
 * read again on every call.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { action, internalQuery } from "./_generated/server";
import type { ActionCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { pausedPlatforms } from "./marketplacePause";
import { BASE_LINK_REPLACE_REFUSED, BASE_SECTION_REMOVE_REFUSED, readSelectorOptionRows } from "./selectorOptions";
import { slotIds } from "./platformSlots";
import type { SlotBearingRow } from "./platformSlots";
import { baseIsMapped, variantTypeOfKind } from "./lib/setUpFacts";
import { HANDLE_SHAPE, optionHandle, type HandleSide } from "./lib/optionHandles";
import {
  bscCandidatesOf,
  preselectedBsc,
  preselectedSportLots,
  scoredSportLotsOf,
  type BscCandidate,
  type ScoredSportLots,
} from "./lib/baseSetPicks";
import {
  LIKELY_MATCH_SCORE,
  baseCurrentLinksOf,
  picksUnchanged,
  replacedLinkSide,
  preselectedChecklistKeys,
  sameKeys,
  type BaseChecklistSection,
  type BaseCurrentLinks,
} from "./lib/baseSetScore";
import { baseChecklistOf, type BaseChecklistOptions } from "./lib/baseChecklist";
import { duplicateNames, nameKey } from "./lib/reconcile/marketplaceItemLabel";
import { blockedMessageFromErrors } from "./lib/reconcile/selectorSyncFeedback";
import { ATTACH_MORE_LABEL, EDIT_ATTRIBUTES_LABEL } from "./lib/reconcile/controlLabels";
import type { PlatformItem } from "./lib/reconcile/reconciliationSources";
import { MAX_SECTIONS } from "./lib/publishedChecklistSections";

// ---------------------------------------------------------------------------
// Sentences. The first four are `BaseMappingForm`'s own (kept in step by hand: the form holds them
// as private constants); the rest are new, for the agent.
// ---------------------------------------------------------------------------

/** `BaseMappingForm` SYNC_FAILED_PREFIX. */
const SYNC_FAILED_PREFIX = "Failed to fetch options";
/** `BaseMappingForm` NOTHING_TO_LINK_MESSAGE. */
const NOTHING_TO_LINK_MESSAGE = `Nothing to link yet — this set isn't on a marketplace. Attach one with ${ATTACH_MORE_LABEL} under ${EDIT_ATTRIBUTES_LABEL} when it is.`;
/** `BaseMappingForm` STALE_MESSAGE. */
const STALE_MESSAGE =
  "This Base mapping changed somewhere else while you were picking. Nothing was written — the choices below have been refreshed, so pick again.";
/** `BaseMappingForm` WRITE_FAILED_MESSAGE. */
const WRITE_FAILED_MESSAGE = "Couldn't link that set. Nothing changed — try again.";
/** No Base row, and how the agent goes on (NEO-997). A set can have none. */
export const NO_BASE_MESSAGE =
  "This set has no Base. If a source shows it has one, add it with set_variant_type_add. If not, skip Map Base.";
/** `BaseStep`'s footer reason when nothing is picked. */
export const PICK_A_SET_MESSAGE = "Pick a set to go on.";

/** Invariant 5: a link the Base holds is the operator's to change, on the Set Up screen. */
export const baseLinkedMessage = (side: Side): string =>
  `This Base is already linked on ${side === "bsc" ? "BuySportsCards" : "SportLots"}, and only the operator can change it. Open Map Base on the Set Up screen to change it.`;
/** Invariant 5, for sections: a checklist section the Base links is the operator's to remove. */
export const SECTIONS_ADD_ONLY_MESSAGE =
  "A checklist section already linked to this Base can only be removed by the operator, on the Set Up screen. Send every section the Base links now, plus the ones to add.";
export const NOT_A_SET_MESSAGE = "Map Base is for a set. Pick the set, then map its Base.";
export const UNKNOWN_HANDLE_MESSAGE =
  "That choice isn't on the list any more. Ask for the Base options again and pick from them.";
export const SECTIONS_NOT_OFFERED_MESSAGE =
  "This set's checklist sections weren't offered for its Base, so none can be linked here.";
export const UNKNOWN_SECTION_MESSAGE =
  "That checklist section isn't one this Base offers. Ask for the Base options again and pick from them.";
export const TOO_MANY_SECTIONS_MESSAGE = "That's more checklist sections than a set can hold. Pick fewer.";

const refusalValidator = v.object({ ok: v.literal(false), message: v.string() });
type Refusal = { ok: false; message: string };
const refuse = (message: string): Refusal => ({ ok: false, message });

const sideValidator = v.union(v.literal("sportlots"), v.literal("bsc"));
type Side = Infer<typeof sideValidator>;

const optionValidator = v.object({
  /** Opaque (B4): what `map` takes back. */
  handle: v.string(),
  name: v.string(),
  /** The picker's score for this row as the set's Base (absent for the set's own listing). */
  score: v.optional(v.number()),
  /** The picker's "likely match" pill (a score of 795 or more). */
  likelyMatch: v.boolean(),
  /** The picker has this row ticked when it opens. */
  preselected: v.boolean(),
  /** This is the row the Base is mapped to now. */
  current: v.boolean(),
  /** Another row on this side has the same name (the picker then shows ids; the handle tells them apart). */
  sameNameAsAnother: v.boolean(),
  /** The set's own BuySportsCards listing, offered as a row of its own. */
  isSetListing: v.optional(v.boolean()),
});

const sectionValidator = v.object({
  sectionKey: v.string(),
  name: v.string(),
  rowCount: v.optional(v.number()),
  kind: v.optional(
    v.union(v.literal("base"), v.literal("base-subset"), v.literal("base-child"), v.literal("other")),
  ),
  /** The Base links this section now. */
  linked: v.boolean(),
  /** The picker has this section ticked when it opens. */
  preselected: v.boolean(),
});

const optionsResultValidator = v.union(
  v.object({
    ok: v.literal(true),
    /** The Base is mapped on every marketplace that is not paused: `map` still links checklist sections, and fills an empty side, but never replaces a link. */
    mapped: v.boolean(),
    sportlots: v.array(optionValidator),
    bsc: v.array(optionValidator),
    /** Sides the operator has paused: nothing is offered on them. */
    pausedSides: v.array(sideValidator),
    /** Sides never asked (no marketplace id on the chain, or paused). */
    notAskedSides: v.array(sideValidator),
    /** Sides asked that did not answer: their list is empty or short for that reason. */
    unansweredSides: v.array(sideValidator),
    /** The set's checklist sections the Base may link, or null when none are offered. */
    checklist: v.union(v.null(), v.object({ sections: v.array(sectionValidator) })),
    /** What the picker has chosen when it opens. */
    preselected: v.object({
      sportlots: v.union(v.string(), v.null()),
      bsc: v.union(v.string(), v.null()),
      sectionKeys: v.array(v.string()),
    }),
  }),
  refusalValidator,
);
type OptionsResult = Infer<typeof optionsResultValidator>;

const mapResultValidator = v.union(
  v.object({
    ok: v.literal(true),
    /** A write was made (false: the picks were what the Base already holds). */
    wrote: v.boolean(),
    /** The Base is mapped on every marketplace that is not paused now. */
    mapped: v.boolean(),
    /** The server fetch of the Base's own lines was started (`setUpFetch.start`, lists only). */
    fetchStarted: v.boolean(),
  }),
  refusalValidator,
);
type MapResult = Infer<typeof mapResultValidator>;

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The set's Base row, by the wizard's own reader (`variantTypeOfKind`); false when the id is not a set. */
export const baseOf = internalQuery({
  args: { setId: v.id("selectorOptions") },
  returns: v.object({ isSet: v.boolean(), baseId: v.optional(v.id("selectorOptions")) }),
  handler: async (ctx, args) => {
    const set = await ctx.db.get(args.setId);
    if (!set || set.level !== "setName") return { isSet: false };
    const types = await readSelectorOptionRows(ctx, { level: "variantType", parentId: args.setId });
    const base = variantTypeOfKind(types, "base");
    return { isSet: true, ...(base ? { baseId: base._id } : {}) };
  },
});

/** What the form reads of the Base before it asks the marketplaces (no marketplace call yet). */
type BaseFacts = {
  baseId: Id<"selectorOptions">;
  row: Doc<"selectorOptions">;
  mapped: boolean;
  currentLinks: BaseCurrentLinks;
  setName: string;
  manufacturer: string;
  setListing: PlatformItem | undefined;
  filters: {
    sport?: string;
    year?: string;
    manufacturer?: string;
    setName?: string;
    variantType?: string;
  };
};

async function baseFactsOf(ctx: ActionCtx, setId: Id<"selectorOptions">): Promise<BaseFacts | Refusal> {
  const found = await ctx.runQuery(internal.setUpBase.baseOf, { setId });
  if (!found.isSet) return refuse(NOT_A_SET_MESSAGE);
  if (!found.baseId) return refuse(NO_BASE_MESSAGE);
  const baseId = found.baseId;
  const chain = await ctx.runQuery(api.selectorOptions.getAncestorChain, { id: baseId });
  const row = await ctx.runQuery(api.selectorOptions.getSelectorOptionById, { id: baseId });
  if (!row) return refuse(NO_BASE_MESSAGE);
  const valueOf = (level: string) => chain.find((c) => c.level === level)?.value;
  const setNameValue = valueOf("setName");
  // The form does not fetch without a sport, a year and a set name.
  if (!valueOf("sport") || !valueOf("year") || !setNameValue) return refuse(NOT_A_SET_MESSAGE);

  // The SET's own BSC slug, offered as a row of its own (NEO-219).
  const setNameRow = chain.find((c) => c.level === "setName");
  const setListingSlug = setNameRow ? slotIds(setNameRow, "bsc")[0] : undefined;
  const setListing: PlatformItem | undefined =
    setListingSlug && setNameValue ? { value: setNameValue, platformValue: setListingSlug } : undefined;

  return {
    baseId,
    row,
    mapped: baseIsMapped(row, [...pausedPlatforms()]),
    currentLinks: baseCurrentLinksOf(row as unknown as SlotBearingRow),
    setName: setNameValue,
    manufacturer: valueOf("manufacturer") ?? "",
    setListing,
    filters: {
      sport: valueOf("sport"),
      year: valueOf("year"),
      manufacturer: valueOf("manufacturer"),
      setName: setNameValue,
      variantType: valueOf("variantType"),
    },
  };
}

type BaseLists = {
  sl: ScoredSportLots[];
  bsc: BscCandidate[];
  checklist: { sections: BaseChecklistSection[]; linkedKeys: string[] } | null;
  pausedSides: Side[];
  notAskedSides: Side[];
  unansweredSides: Side[];
  /** The handles, side by side with the lists they name. */
  slHandles: string[];
  bscHandles: string[];
};

/**
 * `BaseMappingForm.doSync`'s fetch and its outcomes: the failed fetch, and the one case that opens
 * no picker (nothing on either side, no set listing and no checklist section), each with the form's
 * own sentence. Anything else is a decision for the operator, and so for the agent.
 */
async function baseListsOf(
  ctx: ActionCtx,
  setId: Id<"selectorOptions">,
  facts: BaseFacts,
): Promise<BaseLists | Refusal> {
  let result;
  try {
    result = await ctx.runAction(api.setReconciliation.fetchRawOptions, {
      level: "insert",
      parentId: facts.baseId,
      parentFilters: facts.filters,
    });
  } catch {
    // The thrown text can carry a marketplace URL or a credential hint: ours only.
    return refuse(`${SYNC_FAILED_PREFIX}. Nothing was changed.`);
  }
  if (!result.success) {
    return refuse(blockedMessageFromErrors(SYNC_FAILED_PREFIX, result.errors ?? []) ?? `${SYNC_FAILED_PREFIX}.`);
  }
  const checklist = baseChecklistOf(result.checklist as BaseChecklistOptions, String(facts.baseId));
  if (
    result.slOptions.length === 0 &&
    result.bscOptions.length === 0 &&
    !facts.setListing &&
    !checklist
  ) {
    return refuse(NOTHING_TO_LINK_MESSAGE);
  }

  const pausedSides = (result.pausedSides ?? []) as Side[];
  const skipped = (result.skippedSides ?? []) as Side[];
  const sl = scoredSportLotsOf(result.slOptions, facts.setName, facts.manufacturer, pausedSides.includes("sportlots"));
  const bsc = bscCandidatesOf(
    result.bscOptions,
    facts.setListing,
    facts.setName,
    facts.manufacturer,
    pausedSides.includes("bsc"),
  );
  const handleOf = (side: HandleSide, id: string) => optionHandle(String(setId), side, id);
  return {
    sl,
    bsc,
    checklist,
    pausedSides,
    // The picker's own reading: a paused side has its own pane, the rest are sides skipped for want of a link.
    notAskedSides: skipped.filter((s) => !pausedSides.includes(s)),
    unansweredSides: [
      ...new Set(
        (result.errors ?? [])
          .map((e) => (e.platform === "bsc" || e.platform === "sportlots" ? (e.platform as Side) : null))
          .filter((s): s is Side => s !== null),
      ),
    ],
    slHandles: await Promise.all(sl.map((opt) => handleOf("sportlots", opt.platformValue))),
    bscHandles: await Promise.all(
      bsc.map((c) => handleOf(c.isSetListing ? "bscSetListing" : "bsc", c.item.platformValue)),
    ),
  };
}

// ---------------------------------------------------------------------------
// options
// ---------------------------------------------------------------------------

export const options = action({
  args: { setId: v.id("selectorOptions") },
  returns: optionsResultValidator,
  handler: async (ctx, args): Promise<OptionsResult> => {
    await requireAdmin(ctx);
    const facts = await baseFactsOf(ctx, args.setId);
    if ("ok" in facts) return facts;
    const lists = await baseListsOf(ctx, args.setId, facts);
    if ("ok" in lists) return lists;

    const preSl = preselectedSportLots(lists.sl);
    const preBsc = preselectedBsc(lists.bsc);
    const slDups = duplicateNames(lists.sl);
    const bscDups = duplicateNames(lists.bsc.filter((c) => !c.isSetListing).map((c) => c.item));
    const checklist = lists.checklist;
    const preKeys = checklist ? preselectedChecklistKeys(checklist.sections, checklist.linkedKeys) : [];

    const sportlots = lists.sl.map((opt, i) => ({
      handle: lists.slHandles[i],
      name: opt.value,
      score: opt.score,
      likelyMatch: opt.score >= LIKELY_MATCH_SCORE,
      preselected: preSl === opt,
      current: facts.currentLinks.slId !== undefined && opt.platformValue === facts.currentLinks.slId,
      sameNameAsAnother: slDups.has(nameKey(opt.value)),
    }));
    const bsc = lists.bsc.map((c, i) => ({
      handle: lists.bscHandles[i],
      name: c.item.value,
      ...(c.score !== null ? { score: c.score } : {}),
      likelyMatch: c.score !== null && c.score >= LIKELY_MATCH_SCORE,
      preselected: preBsc === c,
      current: facts.currentLinks.bscId !== undefined && c.item.platformValue === facts.currentLinks.bscId,
      sameNameAsAnother: !c.isSetListing && bscDups.has(nameKey(c.item.value)),
      ...(c.isSetListing ? { isSetListing: true } : {}),
    }));
    return {
      ok: true,
      mapped: facts.mapped,
      sportlots,
      bsc,
      pausedSides: lists.pausedSides,
      notAskedSides: lists.notAskedSides,
      unansweredSides: lists.unansweredSides,
      checklist: checklist
        ? {
            sections: checklist.sections.map((s) => ({
              sectionKey: s.sectionKey,
              name: s.name,
              ...(s.rowCount !== undefined ? { rowCount: s.rowCount } : {}),
              ...(s.kind !== undefined ? { kind: s.kind } : {}),
              linked: checklist.linkedKeys.includes(s.sectionKey),
              preselected: preKeys.includes(s.sectionKey),
            })),
          }
        : null,
      preselected: {
        sportlots: preSl ? lists.slHandles[lists.sl.indexOf(preSl)] : null,
        bsc: preBsc ? lists.bscHandles[lists.bsc.indexOf(preBsc)] : null,
        sectionKeys: preKeys,
      },
    };
  },
});

// ---------------------------------------------------------------------------
// map
// ---------------------------------------------------------------------------

/** Read a ConvexError's `data.code` (production redacts `.message`; `data` crosses intact). */
function errorCode(e: unknown): string | null {
  if (!(e instanceof ConvexError)) return null;
  const data: unknown = e.data;
  if (typeof data !== "object" || data === null) return null;
  const { code } = data as { code?: unknown };
  return typeof code === "string" ? code : null;
}

/** The `data.side` of a `BASE_LINK_REPLACE_REFUSED` refusal. */
function errorSide(e: unknown): Side | null {
  if (!(e instanceof ConvexError)) return null;
  const data: unknown = e.data;
  const side = typeof data === "object" && data !== null ? (data as { side?: unknown }).side : undefined;
  return side === "bsc" || side === "sportlots" ? side : null;
}

export const map = action({
  args: {
    setId: v.id("selectorOptions"),
    /** A SportLots handle from `options`. Absent: no SportLots set is picked. */
    sportlots: v.optional(v.string()),
    /** A BuySportsCards handle from `options`. Absent: no BuySportsCards set is picked. */
    bsc: v.optional(v.string()),
    /** The checklist sections the Base uses. Absent: the Base's checklist links are left as they are. */
    sectionKeys: v.optional(v.array(v.string())),
  },
  returns: mapResultValidator,
  handler: async (ctx, args): Promise<MapResult> => {
    await requireAdmin(ctx);
    // The cheap refusals first: a handle that cannot be one, and more sections than a set holds.
    for (const handle of [args.sportlots, args.bsc]) {
      if (handle !== undefined && !HANDLE_SHAPE.test(handle)) return refuse(UNKNOWN_HANDLE_MESSAGE);
    }
    if (args.sectionKeys !== undefined && args.sectionKeys.length > MAX_SECTIONS) {
      return refuse(TOO_MANY_SECTIONS_MESSAGE);
    }

    const facts = await baseFactsOf(ctx, args.setId);
    if ("ok" in facts) return facts;
    // B4: resolve each handle against a fresh list of this set's options.
    const lists = await baseListsOf(ctx, args.setId, facts);
    if ("ok" in lists) return lists;
    let sl: PlatformItem | undefined;
    if (args.sportlots !== undefined) {
      const at = lists.slHandles.indexOf(args.sportlots);
      if (at < 0) return refuse(UNKNOWN_HANDLE_MESSAGE);
      sl = lists.sl[at];
    }
    let bsc: PlatformItem | undefined;
    if (args.bsc !== undefined) {
      const at = lists.bscHandles.indexOf(args.bsc);
      if (at < 0) return refuse(UNKNOWN_HANDLE_MESSAGE);
      bsc = lists.bsc[at].item;
    }
    // Invariant 5, early (the write asks again, in its own transaction): a side that holds a link is
    // never given a different one. Filling an empty side, the same pick again and sections alone pass.
    const replaced = replacedLinkSide(facts.currentLinks, { slId: sl?.platformValue, bscId: bsc?.platformValue });
    if (replaced) return refuse(baseLinkedMessage(replaced));
    // S5: a section must be one this Base's own list offered; a list the picker never showed
    // (`checklist` null) is never written, because its links are unknown.
    const keys = args.sectionKeys;
    if (keys !== undefined) {
      if (!lists.checklist) return refuse(SECTIONS_NOT_OFFERED_MESSAGE);
      const offered = new Set(lists.checklist.sections.map((s) => s.sectionKey));
      if (keys.some((k) => !offered.has(k))) return refuse(UNKNOWN_SECTION_MESSAGE);
      // Invariant 5, early (the write asks again, in its own transaction): sections are add-only, so
      // the keys must hold every section the Base links now. Never a subset, never `[]` over a link.
      const sent = new Set(keys);
      if (lists.checklist.linkedKeys.some((k) => !sent.has(k))) return refuse(SECTIONS_ADD_ONLY_MESSAGE);
    }

    // `handlePickerConfirm`, in its order. Nothing picked is never a confirm (`doConfirm`'s guard).
    if (!sl && !bsc && (keys?.length ?? 0) === 0) return refuse(PICK_A_SET_MESSAGE);
    const selected = {
      ...(sl ? { sl } : {}),
      ...(bsc ? { bsc } : {}),
      ...(keys !== undefined ? { checklistSectionKeys: keys } : {}),
    };

    let wrote = false;
    // NEO-708: every pick is what the Base holds now: nothing to write, and the Base is linked.
    if (!picksUnchanged(selected, facts.currentLinks, lists.checklist?.linkedKeys)) {
      const checklistSectionKeys =
        lists.checklist && keys !== undefined && !sameKeys(keys, lists.checklist.linkedKeys) ? keys : undefined;
      const platformData: { bsc?: string; sportlots?: string; sportlotsDisplay?: string } = {};
      if (sl) {
        platformData.sportlots = sl.platformValue;
        platformData.sportlotsDisplay = sl.value;
      }
      if (bsc) platformData.bsc = bsc.platformValue;
      // Only the sections the Base already links were picked: nothing to write.
      const sectionsOnly = !platformData.sportlots && !platformData.bsc && checklistSectionKeys === undefined;
      if (!sectionsOnly) {
        try {
          await ctx.runMutation(api.selectorOptions.setVariantTypePlatformData, {
            variantTypeId: facts.baseId,
            platformData,
            // BSC's own name for the set that was picked: the label of the slot written.
            ...(bsc?.value ? { bscLabel: bsc.value } : {}),
            ...(checklistSectionKeys !== undefined ? { checklistSectionKeys } : {}),
            baseVersion: facts.row.lastUpdated,
            refuseReplacingLinks: true,
          });
          wrote = true;
        } catch (e) {
          const code = errorCode(e);
          if (code === "BASE_MAPPING_STALE") return refuse(STALE_MESSAGE);
          if (code === BASE_LINK_REPLACE_REFUSED) return refuse(baseLinkedMessage(errorSide(e) ?? "sportlots"));
          if (code === BASE_SECTION_REMOVE_REFUSED) return refuse(SECTIONS_ADD_ONLY_MESSAGE);
          return refuse(WRITE_FAILED_MESSAGE);
        }
      }
    }

    // `onClose("mapped")` in BaseStep: the wizard's one fetch asks again for the Base's lines.
    let fetchStarted = true;
    try {
      await ctx.runMutation(api.setUpFetch.start, { setId: args.setId, listsOnly: true });
    } catch {
      fetchStarted = false;
    }
    const after = await ctx.runQuery(api.selectorOptions.getSelectorOptionById, { id: facts.baseId });
    return { ok: true, wrote, mapped: baseIsMapped(after ?? undefined, [...pausedPlatforms()]), fetchStarted };
  },
});
