/**
 * NEO-720 — one-time backfill: `syncReports` and `cardRequests` become
 * `requests` rows with `requestMessages` threads, and the private cards and
 * sets that name a `cardRequests` id are re-pointed at the new row.
 *
 * Four phases, in this order, each paged on its own table (Convex allows one
 * `.paginate()` per function):
 *   syncReports    one `requests` row (kind sync) per legacy report; the
 *                  collector's note and the admin's close note become the
 *                  thread. An OPEN legacy report whose owner already has a
 *                  newer live request on the same set and platform (made in
 *                  the window between release and this run) is merged into
 *                  that request instead, so a collector never has two open
 *                  threads on one set and marketplace.
 *   cardRequests   one `requests` row (kind card or set) per legacy request,
 *                  and every private card or set it made is re-pointed.
 *   privateSets /  a sweep that re-points any straggler whose `requestId` is
 *   privateCards   still a `cardRequests` id, through the legacy row's
 *                  `migratedTo`. One with no `migratedTo` is counted
 *                  `orphaned`, never guessed.
 *
 * Every migrated row starts READ on both sides and is never `awaitingSync`:
 * the history must not flood anyone's badge. Idempotent: a legacy row with
 * `migratedTo` is skipped, and each legacy row is migrated in ONE mutation
 * (request, messages, re-points, `migratedTo`), so it is all or nothing.
 *
 * Two arms, the NEO-214 pair: `confirm: "BACKFILL"` per invocation and
 * `ALLOW_REQUESTS_BACKFILL=1` on the deployment. Without both it is a dry run
 * of ONE page (writes nothing, schedules nothing); a `confirm` on an unarmed
 * deployment is reported `refused`, never thrown. Armed, it pages itself to the
 * end; every scheduled page re-checks the flag, so unsetting it stops the loop.
 * Never logs or returns a note, body or label (collector text).
 *
 * ## Operator commands
 *
 *   npx convex run backfillRequests:verify '{}'                       # totals
 *   npx convex run backfillRequests:run '{}'                          # dry run, first page
 *   npx convex env set ALLOW_REQUESTS_BACKFILL 1
 *   npx convex run backfillRequests:run '{"confirm":"BACKFILL"}'      # pages itself to the end
 *   npx convex run backfillRequests:verify '{}'                       # the four gating counts read 0
 *   npx convex env remove ALLOW_REQUESTS_BACKFILL
 *   # production: the same with --prod
 *
 * No `--identity`: internal functions, and the deploy credential is the gate.
 * Delete this file in the narrow PR, once `verify` reads zero everywhere.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { MAX_PRIVATE_SET_CARDS } from "./collectionRequests";

export const CONFIRM_TOKEN = "BACKFILL";
export const ENV_FLAG = "ALLOW_REQUESTS_BACKFILL";

type Phase = "syncReports" | "cardRequests" | "privateSets" | "privateCards";
const PHASES: readonly Phase[] = ["syncReports", "cardRequests", "privateSets", "privateCards"];

/** Rows per page: a legacy report costs ~6 operations, a set request up to ~1,000 (its private cards). */
export const PAGE_SIZE: Record<Phase, number> = {
  syncReports: 50,
  cardRequests: 5,
  privateSets: 200,
  privateCards: 200,
};
/** Rows per `verifyPage`. */
export const VERIFY_PAGE = 500;

const phaseValidator = v.union(
  v.literal("syncReports"),
  v.literal("cardRequests"),
  v.literal("privateSets"),
  v.literal("privateCards"),
);

function deploymentIsArmed(): boolean {
  const value = process.env[ENV_FLAG];
  return value === "1" || value === "true";
}

type Counts = { scanned: number; migrated: number; merged: number; alreadyMigrated: number; repointed: number; orphaned: number };
const zero = (): Counts => ({ scanned: 0, migrated: 0, merged: 0, alreadyMigrated: 0, repointed: 0, orphaned: 0 });

// ── syncReports ────────────────────────────────────────────────────────────

/**
 * The owner's request on the set a legacy report names: the open one, else
 * the newest closed one (by `openedAt`), as `requests.newestSyncRequestOf`.
 * Read straight off the index so this file keeps no import from `requests.ts`.
 */
async function liveRequestFor(ctx: Pick<QueryCtx, "db">, row: Doc<"syncReports">) {
  for (const state of ["open", "closed"] as const) {
    const found = await ctx.db
      .query("requests")
      .withIndex("by_subject_state_owner", (q) =>
        q
          .eq("subject.variantId", row.variantId)
          .eq("subject.platform", row.platform)
          .eq("state", state)
          .eq("ownerId", row.ownerId),
      )
      .order("desc")
      .first();
    if (found) return found;
  }
  return null;
}

/** Migrates (or merges, or, unarmed, only counts) one legacy report. */
async function migrateSyncReport(ctx: MutationCtx, row: Doc<"syncReports">, write: boolean, counts: Counts): Promise<void> {
  counts.scanned += 1;
  if (row.migratedTo) {
    counts.alreadyMigrated += 1;
    return;
  }
  const closed = row.status !== "open";
  const closedAt = closed ? (row.closedAt ?? row.lastUpdated) : undefined;

  if (!closed) {
    // A live request on this set made after the legacy report: merge into it.
    const live = await liveRequestFor(ctx, row);
    if (live && live.openedAt > row._creationTime) {
      counts.merged += 1;
      if (!write) return;
      if (row.note !== undefined) {
        await ctx.db.insert("requestMessages", {
          requestId: live._id,
          ownerId: row.ownerId,
          from: "collector",
          body: row.note,
          at: row._creationTime,
        });
      }
      await ctx.db.patch(live._id, {
        openedAt: row._creationTime,
        ...(row.note !== undefined ? { messageCount: live.messageCount + 1 } : {}),
      });
      await ctx.db.patch(row._id, { migratedTo: live._id });
      return;
    }
  }

  counts.migrated += 1;
  if (!write) return;
  const messageCount = (row.note !== undefined ? 1 : 0) + (closed ? 1 : 0);
  const id = await ctx.db.insert("requests", {
    ownerId: row.ownerId,
    kind: "sync",
    state: closed ? "closed" : "open",
    ...(row.status === "fixed" ? { resolution: "fixed" as const } : row.status === "notABug" ? { resolution: "notABug" as const } : {}),
    ...(closed
      ? {
          closedBy: "crew" as const,
          ...(row.closedBy !== undefined ? { closedById: row.closedBy } : {}),
          closedAt,
          crewMessageAt: closedAt,
        }
      : {}),
    label: row.label,
    openedAt: row._creationTime,
    activityAt: closedAt ?? row._creationTime,
    ...(closed ? { lastMessageFrom: "crew" as const } : row.note !== undefined ? { lastMessageFrom: "collector" as const } : {}),
    messageCount,
    collectorUnread: false,
    crewUnread: false,
    subject: { variantId: row.variantId, platform: row.platform },
    detail: { cards: row.cards, heldBack: row.heldBack },
    lastUpdated: row.lastUpdated,
  });
  if (row.note !== undefined) {
    await ctx.db.insert("requestMessages", {
      requestId: id,
      ownerId: row.ownerId,
      from: "collector",
      body: row.note,
      at: row._creationTime,
    });
  }
  if (closed && closedAt !== undefined && (row.status === "fixed" || row.status === "notABug")) {
    await ctx.db.insert("requestMessages", {
      requestId: id,
      ownerId: row.ownerId,
      from: "crew",
      ...(row.closedBy !== undefined ? { authorId: row.closedBy } : {}),
      event: "closed",
      resolution: row.status,
      ...(row.closeNote !== undefined ? { body: row.closeNote } : {}),
      at: closedAt,
    });
  }
  await ctx.db.patch(row._id, { migratedTo: id });
}

// ── cardRequests ───────────────────────────────────────────────────────────

/** Migrates (or, unarmed, only counts) one legacy card or set request and re-points what it made. */
async function migrateCardRequest(ctx: MutationCtx, row: Doc<"cardRequests">, write: boolean, counts: Counts): Promise<void> {
  counts.scanned += 1;
  if (row.migratedTo) {
    counts.alreadyMigrated += 1;
    return;
  }
  counts.migrated += 1;
  if (!write) return;
  const closed = row.status !== "waiting";
  const closedAt = closed ? (row.decidedAt ?? row.lastUpdated) : undefined;
  const resolution = row.status === "added" ? ("added" as const) : row.status === "declined" ? ("declined" as const) : undefined;
  const common = {
    ownerId: row.ownerId,
    state: closed ? ("closed" as const) : ("open" as const),
    ...(closed
      ? {
          closedBy: "crew" as const,
          ...(row.decidedBy !== undefined ? { closedById: row.decidedBy } : {}),
          closedAt,
          crewMessageAt: closedAt,
        }
      : {}),
    label: row.label,
    openedAt: row._creationTime,
    activityAt: row.decidedAt ?? row._creationTime,
    ...(closed ? { lastMessageFrom: "crew" as const } : row.notes !== undefined ? { lastMessageFrom: "collector" as const } : {}),
    messageCount: (row.notes !== undefined ? 1 : 0) + (closed ? 1 : 0),
    collectorUnread: false,
    crewUnread: false,
    lastUpdated: row.lastUpdated,
  };
  const searched = row.searched !== undefined ? { searched: row.searched } : {};
  const id: Id<"requests"> =
    row.kind === "card"
      ? await ctx.db.insert("requests", {
          ...common,
          kind: "card",
          ...(resolution !== undefined ? { resolution } : {}),
          subject: row.privateCardId !== undefined ? { privateCardId: row.privateCardId } : {},
          detail: { ...searched, ...(row.addedCardId !== undefined ? { addedCardId: row.addedCardId } : {}) },
        })
      : await ctx.db.insert("requests", {
          ...common,
          kind: "set",
          ...(resolution !== undefined ? { resolution } : {}),
          subject: row.privateSetId !== undefined ? { privateSetId: row.privateSetId } : {},
          detail: { ...searched, ...(row.addedSetId !== undefined ? { addedSetId: row.addedSetId } : {}) },
        });
  if (row.notes !== undefined) {
    await ctx.db.insert("requestMessages", {
      requestId: id,
      ownerId: row.ownerId,
      from: "collector",
      body: row.notes,
      at: row._creationTime,
    });
  }
  if (closed && closedAt !== undefined && resolution !== undefined) {
    await ctx.db.insert("requestMessages", {
      requestId: id,
      ownerId: row.ownerId,
      from: "crew",
      ...(row.decidedBy !== undefined ? { authorId: row.decidedBy } : {}),
      event: "closed",
      resolution,
      ...(row.decisionNote !== undefined ? { body: row.decisionNote } : {}),
      at: closedAt,
    });
  }
  // What it made now names the new row.
  if (row.privateCardId !== undefined) {
    const card = await ctx.db.get(row.privateCardId);
    if (card && card.requestId === row._id) {
      await ctx.db.patch(card._id, { requestId: id });
      counts.repointed += 1;
    }
  }
  const privateSetId = row.privateSetId;
  if (privateSetId !== undefined) {
    const set = await ctx.db.get(privateSetId);
    if (set && set.requestId === row._id) {
      await ctx.db.patch(set._id, { requestId: id });
      counts.repointed += 1;
    }
    const cards = await ctx.db
      .query("privateCards")
      .withIndex("by_private_set", (q) => q.eq("privateSetId", privateSetId))
      .take(MAX_PRIVATE_SET_CARDS);
    for (const card of cards) {
      if (card.requestId !== row._id) continue;
      await ctx.db.patch(card._id, { requestId: id });
      counts.repointed += 1;
    }
  }
  await ctx.db.patch(row._id, { migratedTo: id });
}

/** A private set or card whose `requestId` still names a legacy request: re-point it through that row's `migratedTo`. */
async function sweepRow(
  ctx: MutationCtx,
  row: Doc<"privateSets"> | Doc<"privateCards">,
  write: boolean,
  counts: Counts,
): Promise<void> {
  counts.scanned += 1;
  const legacyId = ctx.db.normalizeId("cardRequests", row.requestId);
  if (!legacyId) return;
  const legacy = await ctx.db.get(legacyId);
  if (!legacy?.migratedTo) {
    counts.orphaned += 1;
    return;
  }
  counts.repointed += 1;
  if (write) await ctx.db.patch(row._id, { requestId: legacy.migratedTo });
}

// ── The run ────────────────────────────────────────────────────────────────

/**
 * One page of one phase. Armed (`confirm` + the env flag) it writes and, until
 * the last phase is done, schedules the next page. `migrated` counts what was
 * (armed) or would be (dry run) migrated; `merged` the open legacy reports
 * folded into a live request; `repointed` private rows moved to the new id.
 */
export const run = internalMutation({
  args: { confirm: v.optional(v.literal("BACKFILL")), phase: v.optional(phaseValidator), cursor: v.optional(v.string()) },
  returns: v.object({
    armed: v.boolean(),
    refused: v.boolean(),
    phase: phaseValidator,
    scanned: v.number(),
    migrated: v.number(),
    merged: v.number(),
    alreadyMigrated: v.number(),
    repointed: v.number(),
    orphaned: v.number(),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const phase: Phase = args.phase ?? "syncReports";
    const asked = args.confirm === CONFIRM_TOKEN;
    const armed = asked && deploymentIsArmed();
    const refused = asked && !armed;
    const counts = zero();
    const numItems = PAGE_SIZE[phase];
    const cursor = args.cursor ?? null;
    let continueCursor = "";
    let pageDone = true;
    if (phase === "syncReports") {
      const page = await ctx.db.query("syncReports").paginate({ numItems, cursor });
      for (const row of page.page) await migrateSyncReport(ctx, row, armed, counts);
      continueCursor = page.continueCursor;
      pageDone = page.isDone;
    } else if (phase === "cardRequests") {
      const page = await ctx.db.query("cardRequests").paginate({ numItems, cursor });
      for (const row of page.page) await migrateCardRequest(ctx, row, armed, counts);
      continueCursor = page.continueCursor;
      pageDone = page.isDone;
    } else if (phase === "privateSets") {
      const page = await ctx.db.query("privateSets").paginate({ numItems, cursor });
      for (const row of page.page) await sweepRow(ctx, row, armed, counts);
      continueCursor = page.continueCursor;
      pageDone = page.isDone;
    } else {
      const page = await ctx.db.query("privateCards").paginate({ numItems, cursor });
      for (const row of page.page) await sweepRow(ctx, row, armed, counts);
      continueCursor = page.continueCursor;
      pageDone = page.isDone;
    }
    const nextPhase = PHASES[PHASES.indexOf(phase) + 1] as Phase | undefined;
    const isDone = pageDone && nextPhase === undefined;
    if (armed && !isDone) {
      await ctx.scheduler.runAfter(
        0,
        internal.backfillRequests.run,
        pageDone && nextPhase !== undefined
          ? { confirm: CONFIRM_TOKEN, phase: nextPhase }
          : { confirm: CONFIRM_TOKEN, phase, cursor: continueCursor },
      );
    }
    console.log(JSON.stringify({ event: "backfillRequests", armed, refused, phase, ...counts, isDone }));
    return { armed, refused, phase, ...counts, continueCursor, isDone };
  },
});

// ── Verify ─────────────────────────────────────────────────────────────────

const verifyTableValidator = v.union(
  v.literal("syncReports"),
  v.literal("cardRequests"),
  v.literal("privateSets"),
  v.literal("privateCards"),
);

/** One page of one table's verification counts. Reads only. */
export const verifyPage = internalQuery({
  args: { table: verifyTableValidator, cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    total: v.number(),
    unmigrated: v.number(),
    onLegacy: v.number(),
    mismatched: v.number(),
    targetGone: v.number(),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx: QueryCtx, args) => {
    const out = { total: 0, unmigrated: 0, onLegacy: 0, mismatched: 0, targetGone: 0 };
    const paginate = { numItems: VERIFY_PAGE, cursor: args.cursor };
    if (args.table === "syncReports") {
      const page = await ctx.db.query("syncReports").paginate(paginate);
      for (const row of page.page) {
        out.total += 1;
        if (!row.migratedTo) {
          out.unmigrated += 1;
          continue;
        }
        const target = await ctx.db.get(row.migratedTo);
        if (!target) out.targetGone += 1;
        else if (
          target.ownerId !== row.ownerId ||
          target.kind !== "sync" ||
          target.subject.variantId !== row.variantId ||
          target.subject.platform !== row.platform
        ) {
          out.mismatched += 1;
        }
      }
      return { ...out, continueCursor: page.continueCursor, isDone: page.isDone };
    }
    if (args.table === "cardRequests") {
      const page = await ctx.db.query("cardRequests").paginate(paginate);
      for (const row of page.page) {
        out.total += 1;
        if (!row.migratedTo) {
          out.unmigrated += 1;
          continue;
        }
        const target = await ctx.db.get(row.migratedTo);
        if (!target) out.targetGone += 1;
        else if (target.ownerId !== row.ownerId || target.kind !== row.kind) out.mismatched += 1;
      }
      return { ...out, continueCursor: page.continueCursor, isDone: page.isDone };
    }
    const page =
      args.table === "privateSets"
        ? await ctx.db.query("privateSets").paginate(paginate)
        : await ctx.db.query("privateCards").paginate(paginate);
    for (const row of page.page) {
      out.total += 1;
      if (ctx.db.normalizeId("cardRequests", row.requestId)) out.onLegacy += 1;
    }
    return { ...out, continueCursor: page.continueCursor, isDone: page.isDone };
  },
});

/**
 * The totals the narrow PR waits on. `syncReportsUnmigrated`,
 * `cardRequestsUnmigrated`, `privateCardsOnLegacy`, `privateSetsOnLegacy` and
 * `mismatched` must all read 0. `targetGone` (a migrated request later
 * withdrawn: correct) and the table totals are reported, not gating.
 */
export const verify = internalAction({
  args: {},
  returns: v.object({
    syncReportsUnmigrated: v.number(),
    cardRequestsUnmigrated: v.number(),
    privateCardsOnLegacy: v.number(),
    privateSetsOnLegacy: v.number(),
    mismatched: v.number(),
    targetGone: v.number(),
    syncReports: v.number(),
    cardRequests: v.number(),
  }),
  handler: async (ctx) => {
    const sum = { syncReports: 0, cardRequests: 0, syncUn: 0, cardUn: 0, setsLegacy: 0, cardsLegacy: 0, mismatched: 0, gone: 0 };
    for (const table of PHASES) {
      let cursor: string | null = null;
      for (;;) {
        const page: {
          total: number;
          unmigrated: number;
          onLegacy: number;
          mismatched: number;
          targetGone: number;
          continueCursor: string;
          isDone: boolean;
        } = await ctx.runQuery(internal.backfillRequests.verifyPage, { table, cursor });
        if (table === "syncReports") {
          sum.syncReports += page.total;
          sum.syncUn += page.unmigrated;
        } else if (table === "cardRequests") {
          sum.cardRequests += page.total;
          sum.cardUn += page.unmigrated;
        } else if (table === "privateSets") sum.setsLegacy += page.onLegacy;
        else sum.cardsLegacy += page.onLegacy;
        sum.mismatched += page.mismatched;
        sum.gone += page.targetGone;
        if (page.isDone) break;
        cursor = page.continueCursor;
      }
    }
    return {
      syncReportsUnmigrated: sum.syncUn,
      cardRequestsUnmigrated: sum.cardUn,
      privateCardsOnLegacy: sum.cardsLegacy,
      privateSetsOnLegacy: sum.setsLegacy,
      mismatched: sum.mismatched,
      targetGone: sum.gone,
      syncReports: sum.syncReports,
      cardRequests: sum.cardRequests,
    };
  },
});
