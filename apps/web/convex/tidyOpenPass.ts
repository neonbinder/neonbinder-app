/**
 * NEO-906 — Tidy Up's open pass on the server, with no browser.
 *
 * When a group opens, Tidy Up settles team names, reads the leaf's facts, then
 * runs the open pass: auto-link every pink card's waiting names, link the names
 * the set already answered, and queue the names still waiting for lookup. The
 * pass is `lib/tidyOpenPass.runOpenPass`: one function, the same body the
 * browser runs (NEO-884). This file only wires it to the server: its calls are
 * the same rules the web's hooks call (`linkOnOpenCards`, `linkSetPicks`,
 * `enqueue`, `settleTeamNames`, `tidyLeafFacts`), run for a named user.
 *
 * Nothing is stored (CLAUDE.md invariant 9): the memory (`ServerPassMemory`)
 * lives for one call, the answers are the cards' own fields, and the only rows
 * the pass leaves are the short-lived `tidyLookups` rows `enqueue` always makes.
 *
 * Order is the web's: settle, then facts, then the pass.
 *
 * What the server's memory does not have, because only a person looking at a
 * card needs it: holds on the next-card pick, Edit hold-backs, an open card. The
 * pass's tick is an awaited re-read of the leaf's cards where the browser waits
 * a `setTimeout(0)` for its live query.
 *
 *   - `runLeaf`   public, admin: one leaf (a card-bearing checklist).
 *   - `runLeafAs` internal: the same for a named user (the MCP, the executor).
 *   - `runSet`    public, admin: every card-bearing leaf of a set, one call
 *                 working until a time budget is spent and handing back a cursor.
 *   - `runSetAs`  internal: the same for a named user.
 */
import { ConvexError, v } from "convex/values";
import {
  action,
  internalAction,
  internalQuery,
  type ActionCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import { findSportForSelectorOption } from "./cardChecklist";
import { CARD_BEARING_LEVELS } from "./cardCounts";
import { loadLeafChecklistCards, tidyLeafFactsImpl } from "./selectorOptions";
import { leafAttentionOf } from "./tidyAttention";
import { linkSetPicksImpl } from "./tidyCards";
import { settleTeamNamesImpl } from "./tidySettleTeamNames";
import { collectDescendantIds } from "./lib/selectorAncestry";
import { cardWaitsOnSettle } from "./lib/settleWaiting";
import { ServerPassMemory, runOpenPass, type PassRow } from "./lib/tidyOpenPass";
import { clampBudgetMs } from "./lib/budgetMs";

/** A `runSet` call stops starting leaves after this long and hands back a cursor. */
export const RUN_SET_BUDGET_MS = 4 * 60 * 1000;

/** What one leaf's pass did. */
export const leafPassSummaryValidator = v.object({
  leafId: v.id("selectorOptions"),
  /** Pink cards the pass was handed (walk order). */
  pink: v.number(),
  /** Team names the settle linked before the pass. */
  settled: v.number(),
  /** The leaf's facts call answered ("ready") or failed (missing data holds nothing back). */
  facts: v.union(v.literal("ready"), v.literal("failed")),
  /** Cards that had a "Linked X to Y." note (a name linked by itself). */
  cardsLinked: v.number(),
  /** Lookup rows the pass queued or found already queued. */
  lookupsQueued: v.number(),
  /** The pass itself threw; whatever it had written stands. */
  failed: v.boolean(),
});
export type LeafPassSummary = {
  leafId: Id<"selectorOptions">;
  pink: number;
  settled: number;
  facts: "ready" | "failed";
  cardsLinked: number;
  lookupsQueued: number;
  failed: boolean;
};

const passRowValidator = v.object({
  _id: v.id("cardChecklist"),
  selectorOptionId: v.id("selectorOptions"),
  pendingPlayerNames: v.optional(v.array(v.string())),
  pendingTeamNames: v.optional(v.array(v.string())),
  playerLinks: v.optional(
    v.array(v.object({ nameOnCard: v.string(), playerId: v.optional(v.string()) })),
  ),
});

/**
 * The leaf's sport and whether any card waits on the settle (`cardWaitsOnSettle`,
 * the web's "settle when a card is waiting"). Internal.
 */
export const passStart = internalQuery({
  args: { leafId: v.id("selectorOptions") },
  returns: v.object({
    sportId: v.union(v.id("selectorOptions"), v.null()),
    settleWaiting: v.number(),
  }),
  handler: async (ctx, args) => {
    if (!(await ctx.db.get(args.leafId))) throw new ConvexError("That checklist is gone.");
    const cards = await loadLeafChecklistCards(ctx, args.leafId);
    return {
      sportId: (await findSportForSelectorOption(ctx, args.leafId)) ?? null,
      settleWaiting: cards.filter(cardWaitsOnSettle).length,
    };
  },
});

/**
 * The leaf's cards as the open pass reads them (the web's live rows), and with
 * `pink` the pink cards in walk order, as the walk hands them to the pass
 * (`leafAttentionOf`, the rules the Set Up row and the walk count with). Internal.
 */
export const passRows = internalQuery({
  args: { leafId: v.id("selectorOptions"), pink: v.boolean() },
  returns: v.object({
    rows: v.array(passRowValidator),
    pinkIds: v.array(v.id("cardChecklist")),
  }),
  handler: async (ctx, args) => {
    const cards = await loadLeafChecklistCards(ctx, args.leafId);
    const rows = cards.map((c) => ({
      _id: c._id,
      selectorOptionId: c.selectorOptionId,
      ...(c.pendingPlayerNames ? { pendingPlayerNames: c.pendingPlayerNames } : {}),
      ...(c.pendingTeamNames ? { pendingTeamNames: c.pendingTeamNames } : {}),
      ...(c.playerLinks
        ? {
            playerLinks: c.playerLinks.map((l) => ({
              nameOnCard: l.nameOnCard,
              ...(l.playerId ? { playerId: l.playerId as string } : {}),
            })),
          }
        : {}),
    }));
    if (!args.pink) return { rows, pinkIds: [] };
    const attention = await leafAttentionOf(ctx, args.leafId, { live: true, withCards: true });
    return {
      rows,
      pinkIds: (attention.cards ?? []).filter((c) => c.level === "fix").map((c) => c.cardId),
    };
  },
});

/** The card-bearing leaves under a set, in tree order. Internal. */
export const setLeaves = internalQuery({
  args: { setId: v.id("selectorOptions") },
  returns: v.array(v.id("selectorOptions")),
  handler: async (ctx, args) => {
    const set = await ctx.db.get(args.setId);
    if (!set) throw new ConvexError("That set is gone.");
    // Only a set: a year or a sport id would walk a far larger tree.
    if (set.level !== "setName") throw new ConvexError("Pick a set.");
    const out: Array<Id<"selectorOptions">> = [];
    for (const id of await collectDescendantIds(ctx, args.setId)) {
      const row = await ctx.db.get(id);
      if (row && (CARD_BEARING_LEVELS as readonly string[]).includes(row.level)) out.push(id);
    }
    return out;
  },
});

/**
 * One leaf's open pass for `userId`: settle, then the facts, then the pass the
 * browser runs (`lib/tidyOpenPass.runOpenPass`). Each step that fails holds
 * nothing back (missing data is not a claim), as in the browser.
 */
export async function runLeafPass(
  ctx: ActionCtx,
  userId: string,
  leafId: Id<"selectorOptions">,
  /** Filled as each step finishes, so a caller that catches a throw keeps what was reached. */
  reached?: Partial<Pick<LeafPassSummary, "settled" | "facts">>,
): Promise<LeafPassSummary> {
  const start = await ctx.runQuery(internal.tidyOpenPass.passStart, { leafId });

  // 1. Settle: a team or alias that now answers a waiting name links it (the web asks when
  // a card is waiting). A refusal leaves the cards as they were.
  let settled = 0;
  if (start.settleWaiting > 0) {
    try {
      settled = (await settleTeamNamesImpl(ctx, userId, { leafId })).linked;
      if (reached) reached.settled = settled;
    } catch {
      // Not a claim: the cards stay as they were.
    }
  }

  // 2. Facts: asked once; a failed call holds nothing back.
  const memory = new ServerPassMemory(leafId);
  let facts: "ready" | "failed" = "ready";
  try {
    memory.takeFacts(await tidyLeafFactsImpl(ctx, { selectorOptionId: leafId }));
  } catch {
    facts = "failed";
  }
  if (reached) reached.facts = facts;

  // 3. The pass, over the pink cards as they stand now.
  const first = await ctx.runQuery(internal.tidyOpenPass.passRows, { leafId, pink: true });
  let rows: ReadonlyMap<string, PassRow> = new Map(first.rows.map((r) => [r._id as string, r]));
  let failed = false;
  try {
    await runOpenPass(memory, {
      leafId,
      setSportId: start.sportId ?? undefined,
      cardIds: first.pinkIds,
      rows: () => rows,
      link: (cards) => ctx.runMutation(internal.tidyCards.linkOnOpenCardsAs, { userId, cards }),
      linkSetPicks: (args) => linkSetPicksImpl(ctx, userId, args),
      io: { enqueue: (args) => ctx.runMutation(internal.tidyLookups.enqueueAs, args) },
      onLinked: () => {},
      // The browser waits a tick for its live query; the server reads the cards again.
      tick: async () => {
        const next = await ctx.runQuery(internal.tidyOpenPass.passRows, { leafId, pink: false });
        rows = new Map(next.rows.map((r) => [r._id as string, r]));
      },
    });
  } catch {
    failed = true;
  }
  return {
    leafId,
    pink: first.pinkIds.length,
    settled,
    facts,
    cardsLinked: memory.linkNotes().length,
    lookupsQueued: memory.queuedRows(),
    failed,
  };
}

/**
 * `runLeafPass`, with a throw turned into that leaf's `failed: true` summary. The
 * counts the pass had reached before it threw (what settle linked, the facts call)
 * stay in the summary; the rest are zero.
 */
async function runLeafPassOrFail(
  ctx: ActionCtx,
  userId: string,
  leafId: Id<"selectorOptions">,
): Promise<LeafPassSummary> {
  const reached: Partial<Pick<LeafPassSummary, "settled" | "facts">> = {};
  try {
    return await runLeafPass(ctx, userId, leafId, reached);
  } catch {
    return {
      leafId,
      pink: 0,
      settled: reached.settled ?? 0,
      facts: reached.facts ?? "failed",
      cardsLinked: 0,
      lookupsQueued: 0,
      failed: true,
    };
  }
}

/**
 * `runSet`'s loop for `userId`: the set's card-bearing leaves after `cursor` (the
 * last leaf a call finished), at least one, then more while the budget lasts.
 */
export async function runSetPass(
  ctx: ActionCtx,
  userId: string,
  args: { setId: Id<"selectorOptions">; cursor?: string; budgetMs?: number },
): Promise<{ complete: boolean; continueCursor: string | null; leaves: LeafPassSummary[] }> {
  const started = Date.now();
  const budget = args.budgetMs ?? RUN_SET_BUDGET_MS;
  const all = await ctx.runQuery(internal.tidyOpenPass.setLeaves, { setId: args.setId });
  // A cursor that names no leaf (it was removed since) starts over: a pass is safe to repeat.
  const after = args.cursor ? all.findIndex((id) => (id as string) === args.cursor) : -1;
  const leaves: LeafPassSummary[] = [];
  let at = after + 1;
  for (; at < all.length; at += 1) {
    if (leaves.length > 0 && Date.now() - started >= budget) break;
    // One leaf that throws (a leaf over the card cap, one deleted mid-run) is that leaf's
    // failed summary; the loop carries on and the cursor advances past it.
    leaves.push(await runLeafPassOrFail(ctx, userId, all[at]));
  }
  const complete = at >= all.length;
  return {
    complete,
    continueCursor: complete ? null : (all[at - 1] as string),
    leaves,
  };
}

const runSetResultValidator = v.object({
  complete: v.boolean(),
  /** Pass it back as `cursor` to carry on; null once every leaf is done. */
  continueCursor: v.union(v.string(), v.null()),
  leaves: v.array(leafPassSummaryValidator),
});

/** Admin: the open pass over one card-bearing leaf, with no browser. */
export const runLeaf = action({
  args: { leafId: v.id("selectorOptions") },
  returns: leafPassSummaryValidator,
  handler: async (ctx, args): Promise<LeafPassSummary> => {
    const userId = await requireAdmin(ctx);
    return await runLeafPass(ctx, userId, args.leafId);
  },
});

/** The same for a user the server names (the MCP, the set-building executor). Internal. */
export const runLeafAs = internalAction({
  args: { userId: v.string(), leafId: v.id("selectorOptions") },
  returns: leafPassSummaryValidator,
  handler: async (ctx, args): Promise<LeafPassSummary> => {
    return await runLeafPass(ctx, args.userId, args.leafId);
  },
});

/**
 * Admin: the open pass over every card-bearing leaf of a set. One call works
 * until `RUN_SET_BUDGET_MS` is spent; `complete: false` and a `continueCursor`
 * say to call again with it.
 */
export const runSet = action({
  args: {
    setId: v.id("selectorOptions"),
    cursor: v.optional(v.string()),
    /** NEO-928: a shorter budget for a client with a short window; clamped to [5 s, `RUN_SET_BUDGET_MS`]. */
    budgetMs: v.optional(v.number()),
  },
  returns: runSetResultValidator,
  handler: async (ctx, args) => {
    const userId = await requireAdmin(ctx);
    return await runSetPass(ctx, userId, {
      ...args,
      budgetMs: clampBudgetMs(args.budgetMs, RUN_SET_BUDGET_MS),
    });
  },
});

/** The same for a user the server names; `budgetMs` overrides the budget (tests). Internal. */
export const runSetAs = internalAction({
  args: {
    userId: v.string(),
    setId: v.id("selectorOptions"),
    cursor: v.optional(v.string()),
    budgetMs: v.optional(v.number()),
  },
  returns: runSetResultValidator,
  handler: async (ctx, args) => {
    return await runSetPass(ctx, args.userId, args);
  },
});
