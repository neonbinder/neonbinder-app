/**
 * NEO-939 — the ONE writer of `cardMatchKeys`, its backfill and its verify
 * walk.
 *
 * A wide intake run finds a scanned card by "this player's cards whose number
 * is 27". One row per (card, player), with the card's number cut by the same
 * three functions that cut a read number (`lib/intakeFind.ts`), plus the
 * card's row, set and sport. The contract is the note above `cardMatchKeys`
 * in schema.ts.
 *
 * DERIVED, never authored: if a row and its card disagree the card wins and
 * the row is rebuilt. The write sites (pinned by `cardMatchKeys.pin.test.ts`):
 *
 *   - card created, players changed: inside `syncCardPlayerLinks`
 *   - card deleted: inside `deleteCardPlayerLinks`
 *   - number changed: `selectorOptions.updateCardImpl`
 *   - card moved to another row: `setShapeMove.moveCards`
 *
 * The E2E reset drain (`selectorOptions.resetCardMatchKeysBatch`) is the one
 * other module that reads or deletes rows.
 *
 * ## Operator commands
 *
 *   # 1. dry run — reports what an armed run would write, writes nothing
 *   npx convex run cardMatchKeys:backfillCardMatchKeys '{}'
 *
 *   # 2. arm the deployment, run for real, disarm
 *   npx convex env set ALLOW_CARD_MATCH_KEYS_BACKFILL 1
 *   npx convex run cardMatchKeys:backfillCardMatchKeys '{"confirm":"BACKFILL"}'
 *   npx convex env remove ALLOW_CARD_MATCH_KEYS_BACKFILL
 *
 *   # 3. read-only check of the whole table against the cards
 *   npx convex run cardMatchKeys:verifyCardMatchKeys '{}'
 *
 *   # production: the same steps with --prod. Re-run until the report says
 *   # "complete": true; pass the returned `cursor` (backfill) or `resume`
 *   # (verify) back to carry on. The backfill's counts are per call; the
 *   # verify's are for the whole walk so far.
 *
 * The backfill has the two arms every one here has: `confirm: "BACKFILL"`
 * states the intent, the deployment flag guards the deployment you did not
 * mean to be pointed at.
 */

import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { numberKey, numberPrefix, numberTail } from "./lib/intakeFind";
import { findSetForSelectorOption } from "./lib/selectorAncestry";

/** The card facts the rows are built from: the card as it is now stored. */
export type CardMatchKeyFacts = Pick<
  Doc<"cardChecklist">,
  "_id" | "playerIds" | "cardNumber" | "selectorOptionId" | "sportId"
>;

/** Everything on a row but the card and the player it is for. */
type KeyFields = Pick<
  Doc<"cardMatchKeys">,
  "numberKey" | "numberTail" | "numberPrefix" | "checklistId" | "setId" | "sportId"
>;

export type CardMatchKeyPlan = {
  toInsert: Array<{ cardId: Id<"cardChecklist">; playerId: Id<"players"> } & KeyFields>;
  toPatch: Array<{ id: Id<"cardMatchKeys">; fields: KeyFields }>;
  toDelete: Array<Id<"cardMatchKeys">>;
};

const KEY_FIELDS = [
  "numberKey",
  "numberTail",
  "numberPrefix",
  "checklistId",
  "setId",
  "sportId",
] as const satisfies ReadonlyArray<keyof KeyFields>;

/**
 * What one card's rows must change by. Pure, and shared by the writer, the
 * backfill's dry run and the verify walk, so all three agree.
 *
 * One row per player, however often the card lists them. No set above the
 * card's row means no rows (`setId` is required).
 */
export function planCardMatchKeys(
  existing: ReadonlyArray<Doc<"cardMatchKeys">>,
  card: CardMatchKeyFacts,
  setId: Id<"selectorOptions"> | undefined,
): CardMatchKeyPlan {
  const plan: CardMatchKeyPlan = { toInsert: [], toPatch: [], toDelete: [] };
  const wanted = new Set<Id<"players">>(setId ? (card.playerIds ?? []) : []);
  const fields: KeyFields | undefined = setId
    ? {
        numberKey: numberKey(card.cardNumber),
        numberTail: numberTail(card.cardNumber),
        numberPrefix: numberPrefix(card.cardNumber),
        checklistId: card.selectorOptionId,
        setId,
        sportId: card.sportId,
      }
    : undefined;
  for (const row of existing) {
    // A second row for a player already kept is not wanted either.
    if (!fields || !wanted.delete(row.playerId)) {
      plan.toDelete.push(row._id);
      continue;
    }
    if (KEY_FIELDS.some((key) => row[key] !== fields[key])) {
      plan.toPatch.push({ id: row._id, fields });
    }
  }
  if (fields) {
    for (const playerId of wanted) {
      plan.toInsert.push({ cardId: card._id, playerId, ...fields });
    }
  }
  return plan;
}

/**
 * The set above each checklist row, read once per transaction: a commit chunk
 * or a move asks for the same row for every card. Keyed on `ctx.db`, as
 * `cardDescriptionFanOut.cardProbeBudgetFor` is, so no caller has to thread it.
 */
const setIdByRow = new WeakMap<
  object,
  Map<Id<"selectorOptions">, Promise<Id<"selectorOptions"> | undefined>>
>();

function setIdOfRow(
  ctx: Pick<QueryCtx, "db">,
  rowId: Id<"selectorOptions">,
): Promise<Id<"selectorOptions"> | undefined> {
  let memo = setIdByRow.get(ctx.db);
  if (!memo) {
    memo = new Map();
    setIdByRow.set(ctx.db, memo);
  }
  let found = memo.get(rowId);
  if (!found) {
    found = findSetForSelectorOption(ctx, rowId);
    memo.set(rowId, found);
  }
  return found;
}

async function rowsOfCard(
  ctx: Pick<QueryCtx, "db">,
  cardId: Id<"cardChecklist">,
): Promise<Array<Doc<"cardMatchKeys">>> {
  return await ctx.db
    .query("cardMatchKeys")
    .withIndex("by_card", (q) => q.eq("cardId", cardId))
    .collect();
}

/**
 * A player's rows whose number key (`by: "number"`) or number tail
 * (`by: "tail"`) is `value`, inside `setId` when one is given: the wide-pick
 * find's read. At most `limit`; ask for one past your bound to see an overflow.
 */
export async function playerCardMatchKeys(
  ctx: Pick<QueryCtx, "db">,
  args: {
    playerId: Id<"players">;
    by: "number" | "tail";
    value: string;
    setId?: Id<"selectorOptions">;
    limit: number;
  },
): Promise<Array<Doc<"cardMatchKeys">>> {
  const { playerId, value, setId } = args;
  const table = ctx.db.query("cardMatchKeys");
  const rows =
    args.by === "number"
      ? table.withIndex("by_player_and_number", (q) => {
          const exact = q.eq("playerId", playerId).eq("numberKey", value);
          return setId ? exact.eq("setId", setId) : exact;
        })
      : table.withIndex("by_player_and_tail", (q) => {
          const tail = q.eq("playerId", playerId).eq("numberTail", value);
          return setId ? tail.eq("setId", setId) : tail;
        });
  return await rows.take(args.limit);
}

/** The plan for one card from what is stored. Reads only. */
async function planForCard(
  ctx: Pick<QueryCtx, "db">,
  card: CardMatchKeyFacts,
  existing: ReadonlyArray<Doc<"cardMatchKeys">>,
): Promise<{ plan: CardMatchKeyPlan; noSet: boolean }> {
  const hasPlayers = (card.playerIds ?? []).length > 0;
  const setId = hasPlayers ? await setIdOfRow(ctx, card.selectorOptionId) : undefined;
  return { plan: planCardMatchKeys(existing, card, setId), noSet: hasPlayers && !setId };
}

async function applyPlan(ctx: MutationCtx, plan: CardMatchKeyPlan): Promise<void> {
  const { toDelete, toPatch, toInsert } = plan;
  // A player swapped for another (a merge) takes the leaving row over: one
  // write, not a delete and an insert.
  const reused = Math.min(toDelete.length, toInsert.length);
  for (let i = 0; i < reused; i++) await ctx.db.patch(toDelete[i], toInsert[i]);
  for (const id of toDelete.slice(reused)) await ctx.db.delete(id);
  for (const { id, fields } of toPatch) await ctx.db.patch(id, fields);
  for (const row of toInsert.slice(reused)) await ctx.db.insert("cardMatchKeys", row);
}

// ───────────────────────────────────────────────────────────────────────────
// The writer
// ───────────────────────────────────────────────────────────────────────────

/**
 * Bring one card's rows in line with `card`, which must be the card AS IT IS
 * NOW STORED (after the caller's own write). Diffs against `by_card`, so a
 * card that has not changed costs one read and no writes.
 *
 * `fresh: true` is for a card inserted in the same transaction: nothing to
 * diff against, so the read is skipped.
 */
export async function syncCardMatchKeys(
  ctx: MutationCtx,
  card: CardMatchKeyFacts,
  opts: { fresh?: boolean } = {},
): Promise<void> {
  if (opts.fresh && (card.playerIds ?? []).length === 0) return;
  const existing = opts.fresh ? [] : await rowsOfCard(ctx, card._id);
  const { plan, noSet } = await planForCard(ctx, card, existing);
  if (noSet) {
    console.warn(JSON.stringify({ msg: "card_match_keys_no_set", cardChecklistId: card._id }));
  }
  await applyPlan(ctx, plan);
}

/** `syncCardMatchKeys` for a caller that does not hold the card as stored. */
export async function syncCardMatchKeysById(
  ctx: MutationCtx,
  cardId: Id<"cardChecklist">,
): Promise<void> {
  const card = await ctx.db.get(cardId);
  if (!card) {
    await deleteCardMatchKeys(ctx, cardId);
    return;
  }
  await syncCardMatchKeys(ctx, card);
}

/** Every row for one card, removed. The ids, for a caller that logs them. */
export async function deleteCardMatchKeys(
  ctx: MutationCtx,
  cardId: Id<"cardChecklist">,
): Promise<Array<Id<"cardMatchKeys">>> {
  const rows = await rowsOfCard(ctx, cardId);
  for (const row of rows) await ctx.db.delete(row._id);
  return rows.map((row) => row._id);
}

/**
 * The most moved cards (with players) re-keyed inside the move's own
 * transaction. Each costs about three operations, and a move already spends
 * two per card up to `MAX_CARDS_PER_MOVE` (1,500), so keying them all inline
 * would be about 7,500, past the ~4,000 that fails. A bigger move hands them
 * to `resyncCardMatchKeys`, as `moveCards` does its descriptions.
 */
export const MOVED_CARDS_INLINE = 200;

/** Cards per `resyncCardMatchKeys` run: about 700 operations. */
export const RESYNC_CARDS_PER_PAGE = 200;

/**
 * The hook for `moveCards`. `cards` are the moved cards AS NOW STORED. A card
 * with no players has no rows, so it is passed over.
 */
export async function syncMovedCardMatchKeys(
  ctx: MutationCtx,
  cards: ReadonlyArray<CardMatchKeyFacts>,
): Promise<void> {
  const keyed = cards.filter((card) => (card.playerIds ?? []).length > 0);
  if (keyed.length === 0) return;
  if (keyed.length <= MOVED_CARDS_INLINE) {
    for (const card of keyed) await syncCardMatchKeys(ctx, card);
    return;
  }
  await ctx.scheduler.runAfter(0, internal.cardMatchKeys.resyncCardMatchKeys, {
    cardIds: keyed.map((card) => card._id),
    index: 0,
  });
}

/**
 * The tail of a big move: a page of cards per run, scheduling itself. Each card
 * is read as it is now, so a re-run or a second move in between is harmless.
 */
export const resyncCardMatchKeys = internalMutation({
  args: { cardIds: v.array(v.id("cardChecklist")), index: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const start = Number.isInteger(args.index) && args.index >= 0 ? args.index : 0;
    const end = Math.min(start + RESYNC_CARDS_PER_PAGE, args.cardIds.length);
    for (let i = start; i < end; i++) await syncCardMatchKeysById(ctx, args.cardIds[i]);
    if (end < args.cardIds.length) {
      await ctx.scheduler.runAfter(0, internal.cardMatchKeys.resyncCardMatchKeys, {
        cardIds: args.cardIds,
        index: end,
      });
    }
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The backfill
// ───────────────────────────────────────────────────────────────────────────

const CONFIRM_TOKEN = "BACKFILL";
const ENV_FLAG = "ALLOW_CARD_MATCH_KEYS_BACKFILL";

function deploymentIsArmed(): boolean {
  const value = process.env[ENV_FLAG];
  return value === "1" || value === "true";
}

/** Cards per page of the backfill and of the verify walk's card pass. */
export const CARDS_PER_PAGE = 200;

/** Rows per page of the verify walk's row pass: one card read each. */
export const KEY_ROWS_PER_PAGE = 500;

/** A call stops after the first page that lands past this; re-run to resume. */
const TIME_BUDGET_MS = 150_000;

function clampPage(requested: number | undefined, most: number): number {
  if (requested === undefined || !Number.isFinite(requested)) return most;
  return Math.max(1, Math.min(Math.floor(requested), most));
}

const NOT_ARMED_MESSAGE =
  `Refused: this deployment is not armed for the backfill. ` +
  `Set ${ENV_FLAG}=1 on it (npx convex env set ${ENV_FLAG} 1), re-run, and ` +
  `remove the flag afterwards. Nothing was written; the counts below are what ` +
  `an armed run would have done.`;
const APPLIED_MESSAGE = "Applied. Run the verify walk to confirm.";
const DRY_RUN_MESSAGE =
  `Dry run — nothing written. Arm with ${ENV_FLAG}=1 on the deployment and ` +
  `re-run with {"confirm":"${CONFIRM_TOKEN}"} to apply.`;

const backfillCounts = {
  scanned: v.number(),
  cardsChanged: v.number(),
  rowsInserted: v.number(),
  rowsUpdated: v.number(),
  rowsDeleted: v.number(),
  noSet: v.number(),
};
const backfillPageValidator = v.object({
  ...backfillCounts,
  isDone: v.boolean(),
  continueCursor: v.string(),
});
type BackfillPage = Infer<typeof backfillPageValidator>;

/**
 * One page of the backfill. `apply: false` computes the same plan and writes
 * nothing. Re-asserts the arming itself when applying.
 */
export const backfillCardMatchKeysPage = internalMutation({
  args: {
    cursor: v.union(v.string(), v.null()),
    apply: v.boolean(),
    pageSize: v.optional(v.number()),
  },
  returns: backfillPageValidator,
  handler: async (ctx, args) => {
    if (args.apply && !deploymentIsArmed()) throw new ConvexError(NOT_ARMED_MESSAGE);
    const page = await ctx.db
      .query("cardChecklist")
      .paginate({ cursor: args.cursor, numItems: clampPage(args.pageSize, CARDS_PER_PAGE) });
    let cardsChanged = 0;
    let rowsInserted = 0;
    let rowsUpdated = 0;
    let rowsDeleted = 0;
    let noSet = 0;
    for (const card of page.page) {
      const existing = await rowsOfCard(ctx, card._id);
      const found = await planForCard(ctx, card, existing);
      const { plan } = found;
      if (found.noSet) noSet++;
      if (plan.toInsert.length + plan.toPatch.length + plan.toDelete.length === 0) continue;
      cardsChanged++;
      rowsInserted += plan.toInsert.length;
      rowsUpdated += plan.toPatch.length;
      rowsDeleted += plan.toDelete.length;
      if (args.apply) await applyPlan(ctx, plan);
    }
    return {
      scanned: page.page.length,
      cardsChanged,
      rowsInserted,
      rowsUpdated,
      rowsDeleted,
      noSet,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * NEO-939 — fill `cardMatchKeys` for cards written before the table existed.
 * Dry run by default; see the header. Idempotent: a second run reports zeros.
 */
export const backfillCardMatchKeys = internalAction({
  args: {
    confirm: v.optional(v.string()),
    cursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    armed: v.boolean(),
    message: v.string(),
    complete: v.boolean(),
    cursor: v.optional(v.string()),
    ...backfillCounts,
  }),
  handler: async (ctx, args) => {
    const intendsToWrite = args.confirm === CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !deploymentIsArmed();
    const armed = intendsToWrite && !refusedForFlag;
    const startedAt = Date.now();

    const totals = {
      scanned: 0,
      cardsChanged: 0,
      rowsInserted: 0,
      rowsUpdated: 0,
      rowsDeleted: 0,
      noSet: 0,
    };
    let cursor: string | null = args.cursor ?? null;
    let complete = false;
    for (;;) {
      const page: BackfillPage = await ctx.runMutation(
        internal.cardMatchKeys.backfillCardMatchKeysPage,
        {
          cursor,
          apply: armed,
          ...(args.pageSize === undefined ? {} : { pageSize: args.pageSize }),
        },
      );
      totals.scanned += page.scanned;
      totals.cardsChanged += page.cardsChanged;
      totals.rowsInserted += page.rowsInserted;
      totals.rowsUpdated += page.rowsUpdated;
      totals.rowsDeleted += page.rowsDeleted;
      totals.noSet += page.noSet;
      cursor = page.continueCursor;
      if (page.isDone) {
        complete = true;
        break;
      }
      if (Date.now() - startedAt >= TIME_BUDGET_MS) break;
    }

    // One audit line: counts and flags only.
    console.log(
      JSON.stringify({ msg: "backfill_card_match_keys", armed, refusedForFlag, complete, ...totals }),
    );

    return {
      armed,
      message: refusedForFlag ? NOT_ARMED_MESSAGE : armed ? APPLIED_MESSAGE : DRY_RUN_MESSAGE,
      complete,
      ...(complete || cursor === null ? {} : { cursor }),
      ...totals,
    };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The verify walk (read-only)
// ───────────────────────────────────────────────────────────────────────────

/** Ids kept per fault kind, to look one up by hand. */
const SAMPLE_LIMIT = 20;

const groupValidator = v.object({
  playerId: v.id("players"),
  numberTail: v.string(),
  count: v.number(),
});
type Group = Infer<typeof groupValidator>;

const faultsValidator = v.object({
  /** Rows a card should have and does not. */
  missing: v.array(v.id("cardChecklist")),
  /** Rows that should not exist: not on the card, doubled, or no card. */
  extra: v.array(v.id("cardChecklist")),
  /** Rows for the right player that disagree with the card. */
  stale: v.array(v.id("cardChecklist")),
});

const verifyStateValidator = v.object({
  /** Cards first (missing, extra, stale), then the table's own rows. */
  phase: v.union(v.literal("cards"), v.literal("rows")),
  cursor: v.union(v.string(), v.null()),
  cardsScanned: v.number(),
  rowsScanned: v.number(),
  missing: v.number(),
  extra: v.number(),
  stale: v.number(),
  samples: faultsValidator,
  /** The (player, tail) group the row pass is in, carried between pages. */
  run: v.optional(groupValidator),
  /** The biggest group seen: what one find has to read for one player. */
  largestGroup: v.optional(groupValidator),
});
type VerifyState = Infer<typeof verifyStateValidator>;

function addSample(into: Array<Id<"cardChecklist">>, cardId: Id<"cardChecklist">): void {
  if (into.length < SAMPLE_LIMIT && !into.includes(cardId)) into.push(cardId);
}

export const verifyCardMatchKeyCardsPage = internalQuery({
  args: { state: verifyStateValidator, pageSize: v.optional(v.number()) },
  returns: v.object({ state: verifyStateValidator, isDone: v.boolean() }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("cardChecklist")
      .paginate({
        cursor: args.state.cursor,
        numItems: clampPage(args.pageSize, CARDS_PER_PAGE),
      });
    const state: VerifyState = structuredClone(args.state);
    for (const card of page.page) {
      const existing = await rowsOfCard(ctx, card._id);
      const { plan } = await planForCard(ctx, card, existing);
      state.missing += plan.toInsert.length;
      state.extra += plan.toDelete.length;
      state.stale += plan.toPatch.length;
      if (plan.toInsert.length > 0) addSample(state.samples.missing, card._id);
      if (plan.toDelete.length > 0) addSample(state.samples.extra, card._id);
      if (plan.toPatch.length > 0) addSample(state.samples.stale, card._id);
    }
    state.cardsScanned += page.page.length;
    state.cursor = page.continueCursor;
    return { state, isDone: page.isDone };
  },
});

export const verifyCardMatchKeyRowsPage = internalQuery({
  args: { state: verifyStateValidator, pageSize: v.optional(v.number()) },
  returns: v.object({ state: verifyStateValidator, isDone: v.boolean() }),
  handler: async (ctx, args) => {
    // Index order puts a (player, tail) group together.
    const page = await ctx.db
      .query("cardMatchKeys")
      .withIndex("by_player_and_tail")
      .paginate({
        cursor: args.state.cursor,
        numItems: clampPage(args.pageSize, KEY_ROWS_PER_PAGE),
      });
    const state: VerifyState = structuredClone(args.state);
    let run: Group | undefined = state.run;
    const cardExists = new Map<Id<"cardChecklist">, boolean>();
    for (const row of page.page) {
      let exists = cardExists.get(row.cardId);
      if (exists === undefined) {
        exists = (await ctx.db.get(row.cardId)) !== null;
        cardExists.set(row.cardId, exists);
      }
      // A row on a card that exists was judged by the card pass.
      if (!exists) {
        state.extra += 1;
        addSample(state.samples.extra, row.cardId);
      }
      run =
        run && run.playerId === row.playerId && run.numberTail === row.numberTail
          ? { ...run, count: run.count + 1 }
          : { playerId: row.playerId, numberTail: row.numberTail, count: 1 };
      if (!state.largestGroup || run.count > state.largestGroup.count) {
        state.largestGroup = run;
      }
    }
    if (run) state.run = run;
    state.rowsScanned += page.page.length;
    state.cursor = page.continueCursor;
    return { state, isDone: page.isDone };
  },
});

const EMPTY_STATE: VerifyState = {
  phase: "cards",
  cursor: null,
  cardsScanned: 0,
  rowsScanned: 0,
  missing: 0,
  extra: 0,
  stale: 0,
  samples: { missing: [], extra: [], stale: [] },
};

/**
 * Walk every card, then every row, and report where the table disagrees with
 * the cards, plus the largest (player, tail) group. Writes nothing. Faults
 * from writes landing while it walks are possible; re-check a sample id.
 */
export const verifyCardMatchKeys = internalAction({
  args: {
    resume: v.optional(verifyStateValidator),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    complete: v.boolean(),
    cardsScanned: v.number(),
    rowsScanned: v.number(),
    missing: v.number(),
    extra: v.number(),
    stale: v.number(),
    samples: faultsValidator,
    largestGroup: v.optional(groupValidator),
    resume: v.optional(verifyStateValidator),
  }),
  handler: async (ctx, args) => {
    const startedAt = Date.now();
    const size = args.pageSize === undefined ? {} : { pageSize: args.pageSize };
    let state: VerifyState = args.resume ?? EMPTY_STATE;
    let complete = false;
    for (;;) {
      const page: { state: VerifyState; isDone: boolean } = await ctx.runQuery(
        state.phase === "cards"
          ? internal.cardMatchKeys.verifyCardMatchKeyCardsPage
          : internal.cardMatchKeys.verifyCardMatchKeyRowsPage,
        { state, ...size },
      );
      state = page.state;
      if (page.isDone) {
        if (state.phase === "rows") {
          complete = true;
          break;
        }
        state = { ...state, phase: "rows", cursor: null };
      }
      if (Date.now() - startedAt >= TIME_BUDGET_MS) break;
    }

    const report = {
      complete,
      cardsScanned: state.cardsScanned,
      rowsScanned: state.rowsScanned,
      missing: state.missing,
      extra: state.extra,
      stale: state.stale,
      samples: state.samples,
      ...(state.largestGroup ? { largestGroup: state.largestGroup } : {}),
    };
    // Counts only in the log.
    const { samples: _samples, largestGroup, ...counts } = report;
    console.log(
      JSON.stringify({
        msg: "verify_card_match_keys",
        ...counts,
        largestGroupSize: largestGroup?.count ?? 0,
      }),
    );
    return { ...report, ...(complete ? {} : { resume: state }) };
  },
});
