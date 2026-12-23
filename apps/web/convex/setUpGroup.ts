/**
 * NEO-941 (P2-B2) — the Set Up wizard's Group Parallels step, on the server, for the MCP's
 * `set_group_options` and `set_group_save`. The dialog (`ParallelGroupingModal`) keeps its screen;
 * its state machine moved to `convex/lib/parallelGrouping.ts` in B1 and is called here unchanged.
 *
 *   options({ setId })          `GroupStep`: the Insert type's tree (`insertTreeOf`, what
 *                               `getInsertTreeByVariantType` returns), each row's card count
 *                               (`loadRowCardCounts`, the number the Attributes step offers as Total
 *                               Cards), and the dialog's own starting state in STRICT mode
 *                               (`buildInitialState`): a parallel is suggested only when both counts
 *                               are known and equal (NEO-854).
 *   save({ setId, ... })        `ParallelGroupingModal.handleConfirm`: the same starting state, the
 *                               agent's placements applied through the dialog's own reducer (`MOVE`,
 *                               so a move the dialog refuses is refused), `computeDiff` in strict
 *                               mode (a suggestion nobody moved goes as `automatic: "strict"`, which
 *                               the mutation re-checks against stored counts), cut by
 *                               `chunkGroupingPlan` and sent to `applyParallelGroupings` one chunk at
 *                               a time, in the dialog's order.
 *
 * The plan rules, each where it lands:
 *  - D5 "Ports move code, they never re-derive it": the state, the diff and the chunking are the
 *    dialog's own functions.
 *  - D7 / B5: "`set_group_save` sends promotions of ungrouped inserts only, never a demotion or
 *    reparenting." A parallel cannot be a placement here, and a plan that held a demotion or a
 *    reparenting would be refused before anything is written.
 *  - S5: "Every rowId / placement / target must sit under `setId`": the only rows a placement may
 *    name are inserts of this set's own Insert type.
 *
 * Nothing is stored (invariant 9): the starting state is built again on every call.
 */
import { v, type Infer } from "convex/values";
import { action, internalQuery, query } from "./_generated/server";
import type { QueryCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { insertTreeOf, readSelectorOptionRows } from "./selectorOptions";
import { loadRowCardCounts } from "./lib/rowCardCounts";
import { variantTypeOfKind } from "./lib/setUpFacts";
import {
  buildInitialState,
  computeDiff,
  emptyGroupingState,
  groupingReducer,
  type GroupingCountCheck,
  type GroupingState,
  type Placement,
} from "./lib/parallelGrouping";
import { MAX_PARALLEL_GROUPING_ENTRIES, chunkGroupingPlan } from "./parallelGroupingPlan";
import { userFacingMessage } from "../lib/errors/user-facing-message";

/** `GroupStep`'s message for a set with no Insert type. */
export const NO_INSERTS_MESSAGE = "This set has no Inserts to group parallels under.";
export const NOT_A_SET_MESSAGE = "Group Parallels is for a set. Pick the set, then group its parallels.";
// DRAFT copy, pending sign-off.
export const NOTHING_ASKED_MESSAGE =
  "Say what to save: acceptSuggested to save the suggested groupings, or placements for the ones you choose.";
export const TOO_MANY_PLACEMENTS_MESSAGE = `That's more than ${MAX_PARALLEL_GROUPING_ENTRIES} placements in one save. Save in smaller batches.`;
export const NOT_AN_INSERT_MESSAGE =
  "That row isn't one of this set's inserts, and only inserts can be grouped here. Ask for the group options again.";
export const ONLY_PROMOTIONS_MESSAGE =
  "This save would move a parallel that is already grouped. Moving those is for the operator: open Group Parallels in the app.";
export const FAILED_TO_APPLY_MESSAGE = "Failed to apply changes";

const rowRefValidator = v.object({
  rowId: v.id("selectorOptions"),
  name: v.string(),
  /** How many cards the row has (the number Attributes offers as Total Cards); absent when unknown. */
  cardCount: v.optional(v.number()),
});

const optionsResultValidator = v.union(
  v.object({
    ok: v.literal(true),
    inserts: v.array(
      v.object({
        rowId: v.id("selectorOptions"),
        name: v.string(),
        cardCount: v.optional(v.number()),
        /** Parallels already under this insert. An insert holding any cannot be moved. */
        parallels: v.array(rowRefValidator),
        /**
         * The insert the dialog suggests this one go under (strict: both counts known and equal). It is
         * saved with the rest unless a placement sends this row to `null`.
         */
        suggestedParentRowId: v.optional(v.id("selectorOptions")),
      }),
    ),
  }),
  v.object({ ok: v.literal(false), message: v.string() }),
);
type OptionsResult = Infer<typeof optionsResultValidator>;

type Tree = Array<{
  insert: { _id: Id<"selectorOptions">; value: string };
  parallels: Array<{ _id: Id<"selectorOptions">; value: string }>;
}>;

type GroupingRead =
  | { kind: "notASet" }
  | { kind: "noInserts" }
  | {
      kind: "ok";
      insertTypeId: Id<"selectorOptions">;
      tree: Tree;
      counts: Array<{ rowId: Id<"selectorOptions">; count: number }>;
    };

/**
 * The reads the dialog's starting state is built from: the Insert type's tree and every row's count.
 * One read of each (the tree, then four range reads for the counts), the same ones `GroupStep` makes.
 */
async function readGrouping(ctx: Pick<QueryCtx, "db">, setId: Id<"selectorOptions">): Promise<GroupingRead> {
  const set = await ctx.db.get(setId);
  if (!set || set.level !== "setName") return { kind: "notASet" };
  const types = await readSelectorOptionRows(ctx, { level: "variantType", parentId: setId });
  const insertType = variantTypeOfKind(types, "insert");
  if (!insertType) return { kind: "noInserts" };
  const tree = await insertTreeOf(ctx, insertType._id);
  const countOf = await loadRowCardCounts(ctx, setId, Date.now());
  const counts: Array<{ rowId: Id<"selectorOptions">; count: number }> = [];
  for (const { insert, parallels } of tree) {
    for (const row of [insert, ...parallels]) {
      const count = countOf(row);
      if (count !== undefined) counts.push({ rowId: row._id, count });
    }
  }
  return {
    kind: "ok",
    insertTypeId: insertType._id,
    tree: tree.map(({ insert, parallels }) => ({
      insert: { _id: insert._id, value: insert.value },
      parallels: parallels.map((p) => ({ _id: p._id, value: p.value })),
    })),
    counts,
  };
}

/**
 * `GroupStep`'s check, and the dialog's own INIT: the wizard is strict (a parallel is suggested only
 * when both counts are known and equal), and the counts have all been read, so the check is settled.
 */
function startingStateOf(read: Extract<GroupingRead, { kind: "ok" }>): GroupingState {
  const check: GroupingCountCheck = { mode: "strict", counts: new Map(read.counts.map((c) => [c.rowId, c.count])), settled: true };
  const init = buildInitialState(read.tree, check);
  return groupingReducer(emptyGroupingState, {
    type: "INIT",
    rows: init.rows,
    placement: init.placement,
    suggested: init.suggested,
  });
}

export const options = query({
  args: { setId: v.id("selectorOptions") },
  returns: optionsResultValidator,
  handler: async (ctx, args): Promise<OptionsResult> => {
    await requireAdmin(ctx);
    const read = await readGrouping(ctx, args.setId);
    if (read.kind === "notASet") return { ok: false as const, message: NOT_A_SET_MESSAGE };
    if (read.kind === "noInserts") return { ok: false as const, message: NO_INSERTS_MESSAGE };
    const state = startingStateOf(read);
    const counts = new Map(read.counts.map((c) => [c.rowId, c.count]));
    const withCount = (row: { _id: Id<"selectorOptions">; value: string }) => {
      const cardCount = counts.get(row._id);
      return { rowId: row._id, name: row.value, ...(cardCount !== undefined ? { cardCount } : {}) };
    };
    return {
      ok: true as const,
      inserts: read.tree.map(({ insert, parallels }) => {
        const placement = state.placement.get(insert._id);
        return {
          ...withCount(insert),
          parallels: parallels.map(withCount),
          ...(placement?.kind === "child" ? { suggestedParentRowId: placement.parentId } : {}),
        };
      }),
    };
  },
});

/** `options`' reads for `save` (an action has no `ctx.db`). Internal: no gate to bypass. */
export const readState = internalQuery({
  args: { setId: v.id("selectorOptions") },
  returns: v.union(
    v.object({ kind: v.literal("notASet") }),
    v.object({ kind: v.literal("noInserts") }),
    v.object({
      kind: v.literal("ok"),
      insertTypeId: v.id("selectorOptions"),
      tree: v.array(
        v.object({
          insert: v.object({ _id: v.id("selectorOptions"), value: v.string() }),
          parallels: v.array(v.object({ _id: v.id("selectorOptions"), value: v.string() })),
        }),
      ),
      counts: v.array(v.object({ rowId: v.id("selectorOptions"), count: v.number() })),
    }),
  ),
  handler: async (ctx, args): Promise<GroupingRead> => readGrouping(ctx, args.setId),
});

const saveResultValidator = v.union(
  v.object({
    ok: v.literal(true),
    /** Inserts moved under another insert. */
    promoted: v.number(),
    /** Suggested groupings the server left out because the rows' counts no longer qualify. */
    skipped: v.array(v.id("selectorOptions")),
  }),
  v.object({
    ok: v.literal(false),
    message: v.string(),
    /** Inserts already moved by chunks that landed before the refusal (each chunk is whole or not at all). */
    promoted: v.number(),
  }),
);
type SaveResult = Infer<typeof saveResultValidator>;

const refuse = (message: string, promoted = 0): SaveResult => ({ ok: false as const, message, promoted });

export const save = action({
  args: {
    setId: v.id("selectorOptions"),
    /** Save the suggested groupings as `options` lists them. */
    acceptSuggested: v.optional(v.boolean()),
    /**
     * Inserts to put under another insert, on top of the suggestions. `parentRowId: null` leaves the
     * row ungrouped (it drops a suggestion for that row).
     */
    placements: v.optional(
      v.array(v.object({ rowId: v.id("selectorOptions"), parentRowId: v.union(v.id("selectorOptions"), v.null()) })),
    ),
  },
  returns: saveResultValidator,
  handler: async (ctx, args): Promise<SaveResult> => {
    await requireAdmin(ctx);
    const placements = args.placements ?? [];
    if (placements.length > MAX_PARALLEL_GROUPING_ENTRIES) return refuse(TOO_MANY_PLACEMENTS_MESSAGE);
    if (args.acceptSuggested !== true && placements.length === 0) return refuse(NOTHING_ASKED_MESSAGE);

    const read = await ctx.runQuery(internal.setUpGroup.readState, { setId: args.setId });
    if (read.kind === "notASet") return refuse(NOT_A_SET_MESSAGE);
    if (read.kind === "noInserts") return refuse(NO_INSERTS_MESSAGE);

    // The dialog's own state, then each placement through its own reducer.
    let state = startingStateOf(read);
    for (const { rowId, parentRowId } of placements) {
      // S5: only this set's inserts. A parallel, or a row of another set, is not a placement.
      const row = state.rows.get(rowId);
      const parent = parentRowId === null ? null : state.rows.get(parentRowId);
      if (!row || row.originalKind !== "insert" || (parentRowId !== null && (!parent || parent.originalKind !== "insert"))) {
        return refuse(NOT_AN_INSERT_MESSAGE);
      }
      const placement: Placement = parentRowId === null ? { kind: "ungrouped" } : { kind: "child", parentId: parentRowId };
      const next = groupingReducer(state, { type: "MOVE", rowIds: [rowId], placement, fromSelection: false });
      // The reducer returns the state it was given when the dialog would not allow the move
      // (a target that is itself moving, a row holding parallels): nothing is written then.
      if (next === state) {
        return refuse(
          `"${row.value}" can't go under "${parent?.value ?? "that insert"}": an insert that holds parallels can't move, and a target must be an ungrouped insert.`,
        );
      }
      state = next;
    }

    // `handleConfirm`: strict mode, so an untouched suggestion goes as `automatic: "strict"`.
    const diff = computeDiff(state, "strict");
    // B5: promotions of ungrouped inserts only. Placements name inserts, so this cannot happen; a plan
    // that held one is refused before anything is written.
    if (diff.demotions.length > 0 || diff.reparentings.length > 0) return refuse(ONLY_PROMOTIONS_MESSAGE);
    if (diff.promotions.length === 0) return { ok: true as const, promoted: 0, skipped: [] };

    let promoted = 0;
    const skipped: Id<"selectorOptions">[] = [];
    try {
      for (const chunk of chunkGroupingPlan({ promotions: diff.promotions, demotions: [], reparentings: [] })) {
        const applied = await ctx.runMutation(api.selectorOptions.applyParallelGroupings, {
          variantTypeId: read.insertTypeId,
          ...chunk,
        });
        promoted += applied.promoted;
        skipped.push(...applied.skipped);
      }
    } catch (error) {
      return refuse(userFacingMessage(error, FAILED_TO_APPLY_MESSAGE), promoted);
    }
    return { ok: true as const, promoted, skipped };
  },
});
