/**
 * NEO-694 — Tidy Up's name lookups, queued when the walk opens and read as
 * they land.
 *
 * NEO-656 made Tidy Up's Wikidata lookups on-demand actions with the answer held
 * in the walk's memory. Opening a card then waited on a live lookup per name.
 * Jason chose to restore a backend queue and to queue every name when Tidy Up
 * opens: "restore the backend queue". His accepted exception to "nothing
 * stored", for THIS lane only, is the short-lived `tidyLookups` row. It holds
 * what Wikidata and ESPN answered for a (leaf, kind, name, sport), and nothing
 * else: never an operator answer, never the same-name players or the set's
 * preselect (`nameLookup` reads those live and merges them on every call).
 *
 * The surface (all public functions are admin-only, `requireAdmin` first):
 *
 *   - `enqueue`      queue a leaf's names. Deduped on (leaf, kind, name key,
 *                    sport); an existing row only has its expiry refreshed. New
 *                    rows go to the 5-wide `wikidataPool` 25 per mutation
 *                    (`wikidataPool.enqueueTidyLookups`). A name the hold rule
 *                    holds for the caller gets NO row (its id is null): the
 *                    hold is the caller's own facts, so a row would answer
 *                    another reader's question with this caller's facts.
 *   - `retry`        bump the row's generation, queue it again.
 *   - `runNow`       run one row's lookup right now, without waiting for the
 *                    pool (claimed first: once a minute per row). An unavailable
 *                    Wikidata settles the row `error` at once.
 *   - `nameLookup`   the walk's subscription: the card's live same-name players,
 *                    the hold rule (from the caller's own facts), then the row. Same shape as
 *                    `adapters/wikidata.lookupTidyName` plus `pending`.
 *   - `forgetLeaf`   delete the leaf's rows (the walk calls it when it closes).
 *   - `reap`         internal: delete expired rows, rescheduling itself only
 *                    while rows remain. No cron.
 *
 * TTL: a row lives 2 hours after the last touch (`enqueue`, `retry` or `runNow`).
 * One reap chain runs per leaf: `enqueue` starts it only when the leaf had no rows.
 *
 * The lookup body is `adapters/wikidata.runTidyLookupImpl` (a "use node" file,
 * so this V8 module reaches it through `ctx.runAction`). The pool's completion
 * backstop is `backstopTidyLookupImpl` below.
 */

import { ConvexError, v, type Infer, type ObjectType } from "convex/values";
import type { RunResult } from "@convex-dev/workpool";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAdmin } from "./auth";
import {
  awaitsOperatorBeforeLookup,
  LOOKUP_HISTORY_IDS_MAX,
  mergeLookupEnrichment,
  nameAndKey,
  pickEnrichment,
  readCardLookupFacts,
  readLookupContext,
  tidyNameEnrichmentValidator,
  tidyNameKindValidator,
  type CardLookupFacts,
  type Enrichment,
} from "./tidyNames";
import { tidyLookupEnrichmentValidator } from "./lib/tidyLookupEnrichment";
import {
  TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX,
  TIDY_LOOKUP_ENQUEUE_MAX,
} from "./lib/tidyOpenPass";

// The two enqueue caps have one definition, in `lib/tidyOpenPass.ts` (the web's open pass chunks by them).
// `TIDY_LOOKUP_ENQUEUE_MAX` is the most names one `enqueue` takes.
/**
 * The most names one `enqueue` takes that carry a `cardId` (a player name read
 * against the hold rule). The card's own reads (card, year ancestry, team rows)
 * are made once per card per call. Each such name then reads the sport row and
 * its same-name players, and the players its history ids name. Measured per
 * item, at its worst (its own card with a team, three namesakes, the 32 history
 * ids a lookup takes, 16 of which are rendered): 28 db calls and 27 documents,
 * so 1,403 calls and 1,352 documents for a full 50. A walk-shaped item (three
 * history ids) is 15 calls and 14 documents, 753 calls for 50. Convex allows
 * 4,096 calls and 32,000 documents a transaction. A bigger leaf calls `enqueue`
 * again with the rest.
 *
 * NEO-865: the pick list now reads up to 32 namesakes, not 3. Measured on a name
 * with 32 namesakes, one team each that year, whose careers share 4 teams: 9 calls, 38 documents; the
 * worst (64 distinct teams between them): 99 calls, 128 documents, and up to
 * about 66 more calls when the namesakes answer through alias or sport-
 * membership rows. Only a leaf of about 25 or more such names could pass 4,096 (one
 * name per player, and a few collide), which a real leaf does not.
 */
export { TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX, TIDY_LOOKUP_ENQUEUE_MAX };

/** A row lives this long after its last touch. */
export const TIDY_LOOKUP_TTL_MS = 2 * 60 * 60 * 1000;

/** Rows deleted per `reap` / `forgetLeaf` mutation. */
export const TIDY_LOOKUP_DELETE_PAGE = 200;

/** Rule E's obvious candidate (`tidyLeafFacts`), as `nameLookup` takes it. */
const preselectValidator = v.object({
  playerId: v.id("players"),
  sportId: v.id("selectorOptions"),
  sportValue: v.string(),
  reason: v.union(v.literal("priorYearProduct"), v.literal("onlyNamesake")),
});

const itemValidator = v.object({
  kind: tidyNameKindValidator,
  name: v.string(),
  sportId: v.id("selectorOptions"),
  /**
   * A player name's facts, so the hold rule can be read before a lookup is
   * queued (`heldBeforeLookup`): the card the name is on and what `nameLookup`
   * is given for it. Without a card nothing is held back (missing data is not a
   * claim) and the name is queued.
   */
  cardId: v.optional(v.id("cardChecklist")),
  historyPlayerIds: v.optional(v.array(v.id("players"))),
  preselect: v.optional(preselectValidator),
});

type StoredEnrichment = Infer<typeof tidyLookupEnrichmentValidator>;

/** What a lookup result is stored as: the Wikidata/ESPN keys only. */
export function pickStoredEnrichment(
  raw: Record<string, unknown> | undefined,
): StoredEnrichment | undefined {
  const picked = pickEnrichment(raw);
  if (!picked) return undefined;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { existingCandidates, preselect, ...stored } = picked;
  return stored;
}

// ─── enqueue / retry ────────────────────────────────────────────────────────

/**
 * The hold rule, read before a name is queued: the same reads and the same
 * rule `nameLookup` (and main's `lookupTidyName`) apply. A player name that
 * already has a same-name choice or a preselect is answered from those alone and
 * waits for the operator's "Add anyway" before any Wikidata call
 * (`awaitsOperatorBeforeLookup`, NEO-332/424), so queueing it would spend a
 * Wikidata call main never made. Teams are never held. A card or sport that is
 * gone (a `ConvexError` from the reads) holds nothing back.
 */
async function heldBeforeLookup(
  ctx: QueryCtx,
  item: Infer<typeof itemValidator>,
  cardFacts: Map<Id<"cardChecklist">, CardLookupFacts | null>,
): Promise<boolean> {
  if (item.kind !== "player" || item.cardId === undefined) return false;
  try {
    const { name } = nameAndKey(item.name);
    let facts = cardFacts.get(item.cardId);
    if (facts === undefined) {
      try {
        facts = await readCardLookupFacts(ctx, item.cardId);
      } catch (e) {
        // A card that is gone holds nothing back; every name on it reads the same.
        cardFacts.set(item.cardId, null);
        throw e;
      }
      cardFacts.set(item.cardId, facts);
    }
    if (facts === null) return false;
    const history = item.historyPlayerIds ?? [];
    const known = await readLookupContext(
      ctx,
      {
        cardId: item.cardId,
        kind: "player",
        name,
        sportId: item.sportId,
        ...(history.length > 0 ? { historyPlayerIds: history } : {}),
      },
      facts,
    );
    const held = mergeLookupEnrichment({
      incoming: undefined,
      history: known.history,
      live: known.live,
      preselect: item.preselect ? { ...item.preselect, name } : undefined,
    });
    return awaitsOperatorBeforeLookup(held);
  } catch (e) {
    // Only the refusals the reads raise on purpose (a card or sport that is gone)
    // hold nothing back; anything else is a real failure.
    if (e instanceof ConvexError) return false;
    throw e;
  }
}

export const enqueue = mutation({
  args: {
    leafId: v.id("selectorOptions"),
    items: v.array(itemValidator),
  },
  returns: v.array(v.union(v.id("tidyLookups"), v.null())),
  handler: async (ctx, args): Promise<Array<Id<"tidyLookups"> | null>> => {
    await requireAdmin(ctx);
    return await enqueueImpl(ctx, args);
  },
});

/**
 * NEO-906: `enqueue`'s body after the auth check, so the server's open pass
 * (`tidyOpenPass.runLeafAs`, no signed-in caller) queues names by the same rule.
 * It reads no user: the rows are the leaf's, never a person's.
 */
export async function enqueueImpl(
  ctx: MutationCtx,
  args: { leafId: Id<"selectorOptions">; items: Array<Infer<typeof itemValidator>> },
): Promise<Array<Id<"tidyLookups"> | null>> {
  if (args.items.length > TIDY_LOOKUP_ENQUEUE_MAX) {
    throw new ConvexError(
      `At most ${TIDY_LOOKUP_ENQUEUE_MAX} names can be queued at once.`,
    );
  }
  if (
    args.items.filter((item) => item.cardId !== undefined).length >
    TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX
  ) {
    throw new ConvexError(
      `At most ${TIDY_LOOKUP_ENQUEUE_CARD_ITEMS_MAX} names with a card can be queued at once.`,
    );
  }
  for (const item of args.items) {
    if ((item.historyPlayerIds?.length ?? 0) > LOOKUP_HISTORY_IDS_MAX) {
      throw new ConvexError(
        `At most ${LOOKUP_HISTORY_IDS_MAX} history players can come with a lookup.`,
      );
    }
  }
  if (!(await ctx.db.get(args.leafId))) {
    throw new ConvexError("That set is gone. Refresh and try again.");
  }
  // The leaf's reap chain runs while it has rows: start one only when it had none.
  const leafHadRows =
    (await ctx.db
      .query("tidyLookups")
      .withIndex("by_leaf_expires", (q) => q.eq("leafId", args.leafId))
      .first()) !== null;
  const sportsChecked = new Set<string>();
  const expiresAt = Date.now() + TIDY_LOOKUP_TTL_MS;
  const ids: Array<Id<"tidyLookups"> | null> = [];
  const cardFacts = new Map<Id<"cardChecklist">, CardLookupFacts | null>();
  const fresh: Array<{ rowId: Id<"tidyLookups">; gen: number }> = [];
  let inserted = 0;

  for (const item of args.items) {
    const { name, key } = nameAndKey(item.name);
    if (!sportsChecked.has(item.sportId)) {
      const sport = await ctx.db.get(item.sportId);
      if (!sport || sport.level !== "sport") throw new ConvexError("Pick a sport.");
      sportsChecked.add(item.sportId);
    }
    const existing = await ctx.db
      .query("tidyLookups")
      .withIndex("by_leaf_key", (q) =>
        q
          .eq("leafId", args.leafId)
          .eq("kind", item.kind)
          .eq("nameKey", key)
          .eq("sportId", item.sportId),
      )
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { expiresAt });
      ids.push(existing._id);
      continue;
    }
    // A held name leaves no row: the hold is this caller's own facts, so a row
    // (shared by everyone reading the leaf) would answer another reader's question
    // with them. `nameLookup` applies the hold from each reader's facts; "Add
    // anyway" enqueues the name without them.
    if (await heldBeforeLookup(ctx, item, cardFacts)) {
      ids.push(null);
      continue;
    }
    const rowId = await ctx.db.insert("tidyLookups", {
      leafId: args.leafId,
      kind: item.kind,
      nameKey: key,
      name,
      sportId: item.sportId,
      status: "queued",
      gen: 0,
      expiresAt,
    });
    ids.push(rowId);
    inserted += 1;
    fresh.push({ rowId, gen: 0 });
  }

  if (fresh.length > 0) {
    await ctx.scheduler.runAfter(0, internal.wikidataPool.enqueueTidyLookups, { items: fresh });
  }
  if (inserted > 0) {
    if (!leafHadRows) {
      await ctx.scheduler.runAfter(TIDY_LOOKUP_TTL_MS, internal.tidyLookups.reap, {
        leafId: args.leafId,
      });
    }
  }
  return ids;
}

/** NEO-906: `enqueue` for the server's open pass (`tidyOpenPass`). Internal. */
export const enqueueAs = internalMutation({
  args: {
    leafId: v.id("selectorOptions"),
    items: v.array(itemValidator),
  },
  returns: v.array(v.union(v.id("tidyLookups"), v.null())),
  handler: async (ctx, args): Promise<Array<Id<"tidyLookups"> | null>> => {
    return await enqueueImpl(ctx, args);
  },
});

export const retry = mutation({
  args: { rowId: v.id("tidyLookups") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await requireAdmin(ctx);
    const row = await ctx.db.get(args.rowId);
    if (!row) throw new ConvexError("That lookup is gone. Refresh and try again.");
    const gen = row.gen + 1;
    await ctx.db.patch(row._id, {
      gen,
      status: "queued",
      expiresAt: Date.now() + TIDY_LOOKUP_TTL_MS,
      runNowAt: undefined,
    });
    await ctx.scheduler.runAfter(0, internal.wikidataPool.enqueueTidyLookups, {
      items: [{ rowId: row._id, gen }],
    });
    return null;
  },
});

// ─── runNow ─────────────────────────────────────────────────────────────────

/** The row a lookup works from (`runTidyLookupImpl`, `runNow`). */
export const getForLookup = internalQuery({
  args: { id: v.id("tidyLookups") },
  returns: v.union(
    v.null(),
    v.object({
      kind: tidyNameKindValidator,
      name: v.string(),
      sportId: v.id("selectorOptions"),
      status: v.union(v.literal("queued"), v.literal("ready"), v.literal("error")),
      gen: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.id);
    if (!row) return null;
    return {
      kind: row.kind,
      name: row.name,
      sportId: row.sportId,
      status: row.status,
      gen: row.gen,
    };
  },
});

/** A `runNow` claim holds this long: another `runNow` on the row within it is refused. */
export const TIDY_RUN_NOW_CLAIM_MS = 60 * 1000;

/**
 * `runNow`'s claim on a row, taken before any lookup: only a `queued` row with
 * no claim under a minute old is claimed. It stamps `runNowAt` and refreshes the
 * row's expiry; `null` means "do not run".
 */
export const claimRunNow = internalMutation({
  args: { rowId: v.id("tidyLookups") },
  returns: v.union(v.null(), v.object({ gen: v.number() })),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.rowId);
    if (!row || row.status !== "queued") return null;
    const now = Date.now();
    if (row.runNowAt !== undefined && now - row.runNowAt < TIDY_RUN_NOW_CLAIM_MS) return null;
    await ctx.db.patch(row._id, { runNowAt: now, expiresAt: now + TIDY_LOOKUP_TTL_MS });
    return { gen: row.gen };
  },
});

/**
 * One lookup, right now. The same body the pool runs, minus the throw: an
 * unavailable Wikidata settles the row `error` at once (one try; the walk offers
 * Try again). A row that is gone, already settled, or claimed by a `runNow` in
 * the last minute is a no-op.
 */
export const runNow = action({
  args: { rowId: v.id("tidyLookups") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await requireAdmin(ctx);
    const claim = await ctx.runMutation(internal.tidyLookups.claimRunNow, { rowId: args.rowId });
    if (!claim) return null;
    await ctx.runAction(internal.adapters.wikidata.runTidyLookupNow, {
      rowId: args.rowId,
      gen: claim.gen,
    });
    return null;
  },
});

/**
 * A lookup's result lands on its row. Dropped when the row is gone or has moved
 * to a newer generation (a retry asked the question again).
 */
export const applyResult = internalMutation({
  args: {
    rowId: v.id("tidyLookups"),
    gen: v.number(),
    status: v.union(v.literal("ready"), v.literal("error")),
    enrichment: v.optional(v.any()),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const row = await ctx.db.get(args.rowId);
    if (!row || row.gen !== args.gen) return null;
    await ctx.db.patch(row._id, {
      status: args.status,
      enrichment: pickStoredEnrichment(args.enrichment as Record<string, unknown> | undefined),
    });
    return null;
  },
});

/**
 * The workpool completion backstop: a row can never be stranded on `queued`.
 * A plain function so tests can drive it without mounting the component.
 *
 * `onComplete` runs only after the final attempt (success, a non-retryable
 * error, or attempts spent), so a row still `queued` at the SAME generation was
 * never answered: it becomes `error`, and the walk offers Try again.
 */
export async function backstopTidyLookupImpl(
  ctx: Pick<MutationCtx, "db">,
  context: { rowId: Id<"tidyLookups">; gen: number },
  result: Pick<RunResult, "kind">,
): Promise<null> {
  const row = await ctx.db.get(context.rowId);
  if (!row) return null;
  if (row.status !== "queued") return null;
  if (row.gen !== context.gen) return null;
  console.warn(
    JSON.stringify({
      msg: "tidy_lookup_backstopped",
      rowId: row._id,
      resultKind: result.kind,
    }),
  );
  await ctx.db.patch(row._id, { status: "error" });
  return null;
}

// ─── nameLookup ─────────────────────────────────────────────────────────────

/** What `nameLookup` answers: `lookupTidyName`'s shape, plus `pending`. */
export type NameLookupAnswer = {
  status: "pending" | "ready" | "error";
  enrichment?: Enrichment;
  /** `pending` with no row at all (expired or reaped): the walk queues the name again. */
  missing?: true;
};

/**
 * What the walk reads for one name on one card.
 *
 * Same shape `adapters/wikidata.lookupTidyName` returns, plus `pending` (no row
 * yet, or the row is still `queued`). The order is the action's:
 *
 *  1. the live reads: the card and sport are proved, then the same-name players,
 *     the set's history candidates first (`historyPlayerIds`);
 *  2. the hold rule, from the caller's own facts: a player name that already has
 *     a same-name choice or a preselect is answered from those alone (no row is
 *     read, and none need exist), until `full: true`;
 *  3. the card's row, keyed by its own leaf;
 *  4. the row's answer merged with the live players and the preselect.
 *
 * `error` keeps the candidates; the tile offers Try again.
 */
const nameLookupArgs = {
  cardId: v.id("cardChecklist"),
  kind: tidyNameKindValidator,
  name: v.string(),
  sportId: v.id("selectorOptions"),
  /** The set's own history picks (`tidyLeafFacts`), carried first among the candidates. */
  historyPlayerIds: v.optional(v.array(v.id("players"))),
  /** Rule E's obvious candidate (`tidyLeafFacts`), carried onto the answer. */
  preselect: v.optional(preselectValidator),
  /** "Add anyway": hold nothing back. */
  full: v.optional(v.literal(true)),
};
export const nameLookup = query({
  args: nameLookupArgs,
  returns: v.object({
    status: v.union(v.literal("pending"), v.literal("ready"), v.literal("error")),
    enrichment: v.optional(tidyNameEnrichmentValidator),
    missing: v.optional(v.literal(true)),
  }),
  handler: async (ctx, args): Promise<NameLookupAnswer> => {
    await requireAdmin(ctx);
    return await nameLookupAnswer(ctx, args);
  },
});

/** NEO-906: `nameLookup`'s answer after the auth check (it reads no user), for callers with no signed-in caller. */
export async function nameLookupAnswer(
  ctx: QueryCtx,
  args: ObjectType<typeof nameLookupArgs>,
): Promise<NameLookupAnswer> {
  const { name, key } = nameAndKey(args.name);
  if ((args.historyPlayerIds?.length ?? 0) > LOOKUP_HISTORY_IDS_MAX) {
    throw new ConvexError(
      `At most ${LOOKUP_HISTORY_IDS_MAX} history players can come with a lookup.`,
    );
  }
  const known = await readLookupContext(ctx, {
    cardId: args.cardId,
    kind: args.kind,
    name,
    sportId: args.sportId,
    ...(args.historyPlayerIds ? { historyPlayerIds: args.historyPlayerIds } : {}),
  });

  const preselect =
    args.kind === "player" && args.preselect ? { ...args.preselect, name } : undefined;
  if (args.kind === "player" && args.full !== true) {
    const held = mergeLookupEnrichment({
      incoming: undefined,
      history: known.history,
      live: known.live,
      preselect,
    });
    if (awaitsOperatorBeforeLookup(held)) {
      return { status: "ready" as const, ...(held ? { enrichment: held } : {}) };
    }
  }

  // Only a name this caller's facts do not hold reads a row.
  const row = await rowFor(ctx, known.card.selectorOptionId, args.kind, key, args.sportId);
  if (!row) return { status: "pending" as const, missing: true as const };
  if (row.status === "queued") return { status: "pending" as const };
  const incoming: Enrichment | undefined =
    row.status === "ready" ? row.enrichment : undefined;
  const enrichment = mergeLookupEnrichment({
    incoming,
    history: known.history,
    live: known.live,
    preselect,
  });
  return { status: row.status, ...(enrichment ? { enrichment } : {}) };
}

async function rowFor(
  ctx: Pick<QueryCtx, "db">,
  leafId: Id<"selectorOptions">,
  kind: "player" | "team",
  nameKey: string,
  sportId: Id<"selectorOptions">,
): Promise<Doc<"tidyLookups"> | null> {
  return ctx.db
    .query("tidyLookups")
    .withIndex("by_leaf_key", (q) =>
      q.eq("leafId", leafId).eq("kind", kind).eq("nameKey", nameKey).eq("sportId", sportId),
    )
    .unique();
}

// ─── forgetLeaf / reap ──────────────────────────────────────────────────────

/** Delete up to one page of the leaf's rows; true when more may remain. */
async function deleteLeafPage(ctx: MutationCtx, leafId: Id<"selectorOptions">): Promise<boolean> {
  const rows = await ctx.db
    .query("tidyLookups")
    .withIndex("by_leaf_expires", (q) => q.eq("leafId", leafId))
    .take(TIDY_LOOKUP_DELETE_PAGE);
  for (const row of rows) await ctx.db.delete(row._id);
  return rows.length === TIDY_LOOKUP_DELETE_PAGE;
}

/** The walk closes: its rows go. A leaf with more than a page continues in the background. */
export const forgetLeaf = mutation({
  args: { leafId: v.id("selectorOptions") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await requireAdmin(ctx);
    if (await deleteLeafPage(ctx, args.leafId)) {
      await ctx.scheduler.runAfter(0, internal.tidyLookups.forgetLeafPage, {
        leafId: args.leafId,
      });
    }
    return null;
  },
});

export const forgetLeafPage = internalMutation({
  args: { leafId: v.id("selectorOptions") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    if (await deleteLeafPage(ctx, args.leafId)) {
      await ctx.scheduler.runAfter(0, internal.tidyLookups.forgetLeafPage, {
        leafId: args.leafId,
      });
    }
    return null;
  },
});

/**
 * Delete the leaf's expired rows, a page at a time. A full page runs again at
 * once; otherwise it runs again at the earliest remaining expiry, and stops when
 * the leaf has no rows left. No cron: `enqueue` starts the chain.
 */
export const reap = internalMutation({
  args: { leafId: v.id("selectorOptions") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const now = Date.now();
    const expired = await ctx.db
      .query("tidyLookups")
      .withIndex("by_leaf_expires", (q) => q.eq("leafId", args.leafId).lte("expiresAt", now))
      .take(TIDY_LOOKUP_DELETE_PAGE);
    for (const row of expired) await ctx.db.delete(row._id);
    if (expired.length === TIDY_LOOKUP_DELETE_PAGE) {
      await ctx.scheduler.runAfter(0, internal.tidyLookups.reap, { leafId: args.leafId });
      return null;
    }
    const next = await ctx.db
      .query("tidyLookups")
      .withIndex("by_leaf_expires", (q) => q.eq("leafId", args.leafId))
      .first();
    if (next) {
      await ctx.scheduler.runAfter(
        Math.max(next.expiresAt - now, 0),
        internal.tidyLookups.reap,
        { leafId: args.leafId },
      );
    }
    return null;
  },
});
