/**
 * NEO-536 — "Tell the crew": a collector reports one held-back set (one
 * variant on one listing platform) to the admin team.
 *
 * NEO-720: a report is a `requests` row of kind `sync` (the request engine,
 * `convex/requests.ts`), with its thread in `requestMessages`. This module is
 * the kind's own part: what a report copies, the guards, the collector's
 * Sync status of it, and the admin's review data.
 *
 * The dashboard's Sync status panel (`dashboard.syncAlerts`) lists the sets
 * whose last sync held cards back or failed. Some reasons the collector fixes
 * themselves; the rest only the admin team can fix
 * (`lib/collection/sync-report.REPORTABLE_SYNC_REASONS`). For a set holding
 * any of those, or whose last sync failed, the collector can send a report:
 *   - `report` copies the reportable cards from the caller's OWN sync record
 *     (`marketplaceListingSyncs`); the client sends no card ids. A failed sync
 *     is reportable too: the report carries NB's own failure sentence and may
 *     name no card. A second report of the same set while one is open
 *     refreshes it; one on a closed thread refreshes it and reopens it.
 *   - `withdraw` deletes one of the caller's reports and its messages, until
 *     the crew has posted on it.
 *   - `myStatus` is where each reported card stands now, live.
 *
 * An admin (`requireAdmin`) reads the open ones (`queue`, oldest first, one
 * row per set and platform) and one in full (`review`). Closing (Mark fixed,
 * Not a bug), replying and reading the thread are the engine's
 * (`requests.crewClose`, `crewReply`, `crewThread`): a close settles every
 * open report on that set and platform, whoever sent it, because the fix is
 * to NB's shared catalog.
 *
 * Every collector read and write is owner-scoped: another collector's report
 * reads exactly like one that does not exist. NB data only: a report keeps
 * NB's own reasons and, for `rejected`/`missingAspect`, a short snapshot of
 * the detail NB's sync recorded, display-only for the admin, never NB data.
 */

import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { requireAdmin, requireSignedIn } from "./auth";
import { syncOutcome } from "./dashboard";
import { CatalogReader } from "./lib/catalogView";
import { ListingLabels } from "./lib/listingLabels";
import { requestStateValidator, listingPlatformValidator, listingProblemReasonValidator, syncResolutionValidator } from "./schema";
import {
  awaitingOf,
  collectorHourlyCapReached,
  createRequest,
  newestSyncRequestOf,
  openSyncGroup,
  postMessage,
  reopen,
  threadIsFull,
  type SyncDetail,
} from "./requests";
import { variantShownParts } from "../lib/collection/variant-words";
import { MAX_THREAD_READ } from "../lib/requests/limits";
import { REQUEST_COPY, REQUEST_ERRORS } from "../lib/requests/copy";
import {
  MAX_OPEN_SYNC_REPORTS,
  MAX_SYNC_REPORT_NOTE,
  SYNC_REPORT_GROUP_COUNT_CAP,
  heldBackSentence,
  reportableProblems,
} from "../lib/collection/sync-report";

type Ctx = Pick<QueryCtx, "db">;
type SyncRequest = Extract<Doc<"requests">, { kind: "sync" }>;
type Platform = Doc<"marketplaceListingSyncs">["platform"];

/** Sets the admin queue lists, oldest first. */
export const SYNC_REPORT_QUEUE = 50;
/**
 * Open reports the admin queue reads, oldest first (one more says "more"):
 * its rows and their counts both come from these, with no read per set.
 */
export const SYNC_REPORT_QUEUE_SCAN = 200;
/** NB's failure sentence a report keeps (the sync record's `lastError`, cut). */
const MAX_FAILURE = 300;
/** Request messages one withdraw deletes with the request; a longer thread refuses the withdraw. */
const MAX_WITHDRAW_MESSAGES = 1000;
/** Messages one page of a withdraw reads and deletes. */
const WITHDRAW_PAGE = 250;

export const SYNC_REPORT_ERRORS = {
  notFound: "SYNC_REPORT_NOT_FOUND",
  invalid: "SYNC_REPORT_INVALID",
  limit: "SYNC_REPORT_LIMIT",
} as const;

function refuse(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

/** Trimmed text, or undefined for blank. Refuses text over `MAX_SYNC_REPORT_NOTE`. */
function cleanNote(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_SYNC_REPORT_NOTE) {
    refuse(SYNC_REPORT_ERRORS.invalid, `That note is too long. Keep it under ${MAX_SYNC_REPORT_NOTE} characters.`);
  }
  return trimmed;
}

// ───────────────────────────────────────────────────────────────────────────
// Validators
// ───────────────────────────────────────────────────────────────────────────

/** One set in the admin queue: the oldest open report on it stands for the rest. */
export const syncReportQueueItemValidator = v.object({
  _id: v.id("requests"),
  label: v.string(),
  platform: listingPlatformValidator,
  variantId: v.id("selectorOptions"),
  heldBack: v.number(),
  /** The report names a failed sync (the sentence is on the review). */
  failed: v.optional(v.boolean()),
  reportedAt: v.number(),
  /** Other collectors with this set open too, counted to `SYNC_REPORT_GROUP_COUNT_CAP` (equal reads "20+"). */
  alsoReportedBy: v.number(),
});

/**
 * NEO-720 — where one reported set stands now, for the collector's request
 * thread and Sync status: each reported card live ("listed" once the last
 * sync no longer holds it back), when the set last synced cleanly, and, when
 * the last run failed, NB's own sentence for it. Never another collector's.
 */
export const syncStatusViewValidator = v.object({
  variantId: v.id("selectorOptions"),
  platform: listingPlatformValidator,
  label: v.string(),
  cards: v.array(
    v.object({
      /** The NB card's id, as a stable key. */
      key: v.string(),
      number: v.optional(v.string()),
      player: v.optional(v.string()),
      /** The parallel or insert the card is in (absent for a base card). */
      variation: v.optional(v.string()),
      /** The held-back reason, as a sentence. */
      reason: v.string(),
      state: v.union(v.literal("listed"), v.literal("held")),
    }),
  ),
  /** The last sync of this set that finished cleanly. */
  lastFinishedAt: v.optional(v.number()),
  lastRunFailed: v.boolean(),
  /** NB's failure sentence, when the last run failed. */
  failure: v.optional(v.string()),
  /** Mark fixed and not landed yet: wait for a sync ("syncToSee") or it was still held ("stillHeld"). */
  awaiting: v.optional(v.union(v.literal("syncToSee"), v.literal("stillHeld"))),
});
export type SyncStatusView = Infer<typeof syncStatusViewValidator>;

// ───────────────────────────────────────────────────────────────────────────
// Shared reads
// ───────────────────────────────────────────────────────────────────────────

/**
 * Other open reports on the report's set and platform, counted to
 * `SYNC_REPORT_GROUP_COUNT_CAP`: one capped read of the set's open reports.
 * The review and the dashboard's admin list (`crewDesk.waiting`, a few rows)
 * count this way; the queue counts the reports it has already read.
 */
export async function alsoReportedBy(ctx: Ctx, row: SyncRequest): Promise<number> {
  const group = await openSyncGroup(ctx, row.subject.variantId, row.subject.platform, SYNC_REPORT_GROUP_COUNT_CAP + 1);
  return Math.min(group.filter((r) => r._id !== row._id).length, SYNC_REPORT_GROUP_COUNT_CAP);
}

/** The same held-back cards, in the same order, with the same reasons and details (key order aside). */
function sameCards(a: SyncDetail["cards"], b: SyncDetail["cards"]): boolean {
  return a.length === b.length && a.every((c, i) => c.cardId === b[i].cardId && c.reason === b[i].reason && c.detail === b[i].detail);
}

/** The owner's sync record of one set on one platform (one at most). */
async function syncRecordOf(
  ctx: Ctx,
  ownerId: string,
  variantId: Id<"selectorOptions">,
  platform: Platform,
): Promise<Doc<"marketplaceListingSyncs"> | null> {
  return await ctx.db
    .query("marketplaceListingSyncs")
    .withIndex("by_owner_variant_platform", (q) =>
      q.eq("ownerId", ownerId).eq("variantId", variantId).eq("platform", platform),
    )
    .unique();
}

/** The caller's own sync request by a client-sent id; null for a malformed, gone, foreign or other-kind one. */
async function ownSyncRequest(ctx: Ctx, ownerId: string, raw: string): Promise<SyncRequest | null> {
  const id = ctx.db.normalizeId("requests", raw);
  const row = id ? await ctx.db.get(id) : null;
  return row && row.kind === "sync" && row.ownerId === ownerId ? row : null;
}

/**
 * The body of the newest message the collector wrote on a thread (an event
 * with no body is not one), or undefined. Reads newest first and stops at the
 * first hit, at most `MAX_THREAD_READ` messages deep.
 */
async function newestCollectorBody(ctx: Ctx, requestId: Id<"requests">): Promise<string | undefined> {
  let read = 0;
  for await (const m of ctx.db.query("requestMessages").withIndex("by_request_at", (q) => q.eq("requestId", requestId)).order("desc")) {
    if (m.from === "collector" && m.body !== undefined) return m.body.trim();
    read += 1;
    if (read >= MAX_THREAD_READ) break;
  }
  return undefined;
}

/** Why a note on an existing thread would be refused (full thread, then the hourly cap), or undefined when it fits. */
async function noteRefusal(
  ctx: MutationCtx,
  ownerId: string,
  request: SyncRequest,
): Promise<"full" | "slowDown" | undefined> {
  if (threadIsFull(request)) return "full";
  if (await collectorHourlyCapReached(ctx, ownerId)) return "slowDown";
  return undefined;
}

/**
 * Delete a request and every message on its thread (the one way a request
 * leaves for good). Messages go in pages until none remain, then the request.
 * A thread past `MAX_WITHDRAW_MESSAGES` is REFUSED rather than half-deleted
 * (the throw rolls the mutation back whole): a collector's own posts are
 * capped at 200, and only collector-closed re-reports add more, so a real
 * thread is far under the bound, which keeps one mutation well inside
 * Convex's write limits.
 */
export async function deleteRequestWithMessages(ctx: MutationCtx, id: Id<"requests">): Promise<void> {
  let deleted = 0;
  for (;;) {
    const page = await ctx.db
      .query("requestMessages")
      .withIndex("by_request_at", (q) => q.eq("requestId", id))
      .take(WITHDRAW_PAGE);
    if (page.length === 0) break;
    deleted += page.length;
    if (deleted > MAX_WITHDRAW_MESSAGES) refuse(REQUEST_ERRORS.limit, REQUEST_COPY.withdrawTooLong);
    for (const m of page) await ctx.db.delete(m._id);
  }
  await ctx.db.delete(id);
}

/**
 * When the reporter's set last listed without holding back any reported
 * card: the record's last run time, when its last run finished (`idle`), its
 * held-back list is whole (not cut at the writer's cap, which could hide a
 * card) and names none of them. Undefined otherwise, or with no record.
 * Computed on read; nothing is stored.
 */
export function listedCleanlySince(
  record: Pick<Doc<"marketplaceListingSyncs">, "status" | "lastRunAt" | "problems" | "problemsTotal"> | null,
  reported: ReadonlyArray<{ cardId: string }>,
): number | undefined {
  if (!record || record.status !== "idle" || record.lastRunAt === undefined) return undefined;
  if ((record.problemsTotal ?? record.problems.length) > record.problems.length) return undefined;
  const held = new Set(record.problems.flatMap((p) => (p.cardId === undefined ? [] : [p.cardId as string])));
  return reported.some((c) => held.has(c.cardId)) ? undefined : record.lastRunAt;
}

// ───────────────────────────────────────────────────────────────────────────
// Collector
// ───────────────────────────────────────────────────────────────────────────

/**
 * Report one set to the admin team. Copies the reportable cards from the
 * caller's own sync record of that set and platform (at most
 * `MAX_SYNC_REPORT_CARDS`; `heldBack` counts them all). Refuses with no
 * record, or a set that neither failed its last sync nor holds a reportable
 * card. A failed last sync reports with NB's failure sentence and may name no
 * card (NEO-720). The caller's newest request on the same set and platform is
 * refreshed instead: an open one in place (`already: true`; a refresh that
 * changes nothing writes nothing), a closed one reopened with the new
 * snapshot (`already: false`). A `note` is a message on the thread; the same
 * note again (the newest collector message's, trimmed) on an open report adds
 * none. A note never rolls a report back: a thread already full, or an owner
 * past the hourly cap (`MAX_COLLECTOR_MESSAGES_PER_HOUR`), takes the new
 * snapshot (and a closed thread reopens) with no note (`noteAdded: false`,
 * `noteRefused` says why). A note on an existing thread is a reply, so the
 * hourly cap applies to it; only the first note of a brand-new report is
 * exempt (and it still counts toward the cap). At most
 * `MAX_OPEN_SYNC_REPORTS` open per collector.
 */
export const report = mutation({
  args: {
    variantId: v.id("selectorOptions"),
    platform: listingPlatformValidator,
    note: v.optional(v.string()),
  },
  returns: v.object({
    id: v.id("requests"),
    already: v.boolean(),
    /** Present, false, only when a note was sent and the thread did not take it. */
    noteAdded: v.optional(v.literal(false)),
    /** Why the note was not added: the thread is full, or the owner sent too many this hour. */
    noteRefused: v.optional(v.union(v.literal("full"), v.literal("slowDown"))),
  }),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const note = cleanNote(args.note);
    const record = await syncRecordOf(ctx, ownerId, args.variantId, args.platform);
    if (!record) {
      refuse(SYNC_REPORT_ERRORS.notFound, "That set hasn't synced there yet, so there's nothing to report.");
    }
    const failed = syncOutcome(record, Date.now()).failed;
    const { cards, heldBack } = reportableProblems(record.problems);
    if (!failed && heldBack === 0) {
      refuse(
        SYNC_REPORT_ERRORS.invalid,
        "Nothing held back in that set needs the crew. Each card's reason says what to change.",
      );
    }
    const failure = failed && record.lastError !== undefined ? record.lastError.slice(0, MAX_FAILURE) : undefined;
    const detail: SyncDetail = { cards, heldBack, ...(failure !== undefined ? { failure } : {}) };
    const now = Date.now();
    const newest = await newestSyncRequestOf(ctx, ownerId, args.variantId, args.platform);
    if (newest && newest.state === "open") {
      // Sent again with nothing new: leave the row (and its "refreshed" time) alone.
      const same =
        heldBack === newest.detail.heldBack &&
        failure === newest.detail.failure &&
        sameCards(cards, newest.detail.cards);
      if (!same) await ctx.db.patch(newest._id, { detail, activityAt: now, lastUpdated: now });
      // The same note again is the note already there, not a new message.
      // A full thread or the hourly cap refuses only the note: the snapshot above still refreshes.
      const newNote = note !== undefined && note !== (await newestCollectorBody(ctx, newest._id));
      const refused = newNote ? await noteRefusal(ctx, ownerId, newest) : undefined;
      if (newNote && refused === undefined) await postMessage(ctx, { id: newest._id, by: { side: "collector" }, body: note });
      return {
        id: newest._id,
        already: true,
        ...(refused !== undefined ? { noteAdded: false as const, noteRefused: refused } : {}),
      };
    }
    const mineOpen = await ctx.db
      .query("requests")
      .withIndex("by_owner_kind_state_activity", (q) => q.eq("ownerId", ownerId).eq("kind", "sync").eq("state", "open"))
      .take(MAX_OPEN_SYNC_REPORTS);
    if (mineOpen.length >= MAX_OPEN_SYNC_REPORTS) {
      refuse(
        SYNC_REPORT_ERRORS.limit,
        `You have ${MAX_OPEN_SYNC_REPORTS} reports open. Withdraw one, or wait for the crew to close some.`,
      );
    }
    if (newest) {
      // Closed: refresh its snapshot and reopen the same thread (a note reopens it by itself).
      // A full thread or the hourly cap refuses only the note: the report still lands, reopened with no body.
      await ctx.db.patch(newest._id, { detail, activityAt: now, lastUpdated: now });
      const refused = note !== undefined ? await noteRefusal(ctx, ownerId, newest) : undefined;
      if (note !== undefined && refused === undefined) {
        await postMessage(ctx, { id: newest._id, by: { side: "collector" }, body: note });
      } else {
        await reopen(ctx, { id: newest._id, by: { side: "collector" } });
      }
      return {
        id: newest._id,
        already: false,
        ...(refused !== undefined ? { noteAdded: false as const, noteRefused: refused } : {}),
      };
    }
    const label = await new ListingLabels(ctx, { brand: true }).setLabel(args.variantId);
    const id = await createRequest(ctx, {
      kind: "sync",
      ownerId,
      label,
      subject: { variantId: args.variantId, platform: args.platform },
      detail,
      ...(note !== undefined ? { note } : {}),
    });
    return { id, already: false };
  },
});

/**
 * Withdraw one of the caller's reports: deletes it and its messages. Anyone
 * else's reads as not found. Refused once the crew has posted on it (a reply
 * or a close): the thread is theirs to read too.
 */
export const withdraw = mutation({
  args: { id: v.id("requests") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const row = await ownSyncRequest(ctx, ownerId, args.id);
    if (!row) refuse(SYNC_REPORT_ERRORS.notFound, "That report isn't one of yours.");
    if (row.crewMessageAt !== undefined) {
      refuse(SYNC_REPORT_ERRORS.invalid, "Our crew has answered that report, so it can't be withdrawn. Reply on its thread instead.");
    }
    await deleteRequestWithMessages(ctx, row._id);
    return null;
  },
});

/**
 * Where one of the caller's reports stands now: each reported card as listed
 * or still held back (from the caller's own sync record), when the set last
 * synced cleanly, whether the last run failed and NB's sentence for it, and
 * where a Mark-fixed report waits. Null for a bad, gone, foreign or
 * other-kind id. A card gone from NB is left out. Read live; nothing stored.
 */
export const myStatus = query({
  args: { id: v.string() },
  returns: v.union(syncStatusViewValidator, v.null()),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const request = await ownSyncRequest(ctx, ownerId, args.id);
    if (!request) return null;
    const { variantId, platform } = request.subject;
    const record = await syncRecordOf(ctx, ownerId, variantId, platform);
    const failed = record ? syncOutcome(record, Date.now()).failed : false;
    const held = new Set<string>((record?.problems ?? []).flatMap((p) => (p.cardId === undefined ? [] : [p.cardId as string])));
    // A held-back list cut at the writer's cap could hide a card: none of the cut ones reads "listed".
    const cut = record !== null && (record.problemsTotal ?? record.problems.length) > record.problems.length;
    const labels = new ListingLabels(ctx, { brand: true });
    const reader = new CatalogReader(ctx);
    const cards = [];
    for (const c of request.detail.cards) {
      const card = await labels.card(c.cardId);
      if (!card) continue;
      const variant = await reader.variantRef(card.variantId);
      // NEO-816: a collector-facing label, so the Display Name when one was typed and no insert said twice.
      const shown =
        !variant || (variant.level === "variantType" && variant.kind === "base")
          ? null
          : variantShownParts({
              name: variant.name,
              displayName: variant.displayName,
              insertName: variant.level === "parallel" ? (variant.insert?.name ?? null) : null,
              insertDisplayName: variant.insertDisplayName,
            });
      const variation = shown ? (shown.insert ? `${shown.insert} ${shown.parallel}` : shown.parallel) : undefined;
      cards.push({
        key: c.cardId as string,
        ...(card.cardNo ? { number: card.cardNo } : {}),
        ...(card.cardLabel !== undefined ? { player: card.cardLabel } : {}),
        ...(variation ? { variation } : {}),
        reason: heldBackSentence({ reason: c.reason, ...(c.detail !== undefined ? { detail: c.detail } : {}) }, platform, "thread"),
        state: record !== null && !cut && !held.has(c.cardId as string) ? ("listed" as const) : ("held" as const),
      });
    }
    const awaiting = await awaitingOf(ctx, request);
    return {
      variantId,
      platform,
      label: request.label,
      cards,
      ...(record?.lastSuccessAt !== undefined ? { lastFinishedAt: record.lastSuccessAt } : {}),
      lastRunFailed: failed,
      ...(failed && record?.lastError !== undefined ? { failure: record.lastError.slice(0, MAX_FAILURE) } : {}),
      ...(awaiting !== undefined ? { awaiting } : {}),
    };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Admin
// ───────────────────────────────────────────────────────────────────────────

/**
 * Open reports, oldest first: one row per set and platform (the oldest open
 * report on it stands for the others), at most `SYNC_REPORT_QUEUE` sets, all
 * from the oldest `SYNC_REPORT_QUEUE_SCAN` open reports. `alsoReportedBy`
 * counts the set's other reports among those same rows, to
 * `SYNC_REPORT_GROUP_COUNT_CAP`: exact while that many or fewer are open,
 * and with more, a floor (newer reports past the scan are not counted; the
 * review counts them all). One bounded read, no read per set, because the
 * list is a subscription. `more`: another open report or set is past the
 * list. No collector ids.
 */
export const queue = query({
  args: {},
  returns: v.object({ reports: v.array(syncReportQueueItemValidator), more: v.boolean() }),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const rows = (
      await ctx.db
        .query("requests")
        .withIndex("by_kind_state_opened", (q) => q.eq("kind", "sync").eq("state", "open"))
        .take(SYNC_REPORT_QUEUE_SCAN + 1)
    ).filter((r): r is SyncRequest => r.kind === "sync");
    const read = rows.slice(0, SYNC_REPORT_QUEUE_SCAN);
    const groupOf = (row: SyncRequest) => `${row.subject.variantId}|${row.subject.platform}`;
    const inGroup = new Map<string, number>();
    for (const row of read) inGroup.set(groupOf(row), (inGroup.get(groupOf(row)) ?? 0) + 1);
    const seen = new Set<string>();
    const firsts: SyncRequest[] = [];
    for (const row of read) {
      if (seen.has(groupOf(row))) continue;
      seen.add(groupOf(row));
      firsts.push(row);
    }
    const reports = firsts.slice(0, SYNC_REPORT_QUEUE).map((row) => ({
      _id: row._id,
      label: row.label,
      platform: row.subject.platform,
      variantId: row.subject.variantId,
      heldBack: row.detail.heldBack,
      ...(row.detail.failure !== undefined ? { failed: true } : {}),
      reportedAt: row.openedAt,
      alsoReportedBy: Math.min((inGroup.get(groupOf(row)) ?? 1) - 1, SYNC_REPORT_GROUP_COUNT_CAP),
    }));
    return { reports, more: rows.length > SYNC_REPORT_QUEUE_SCAN || firsts.length > SYNC_REPORT_QUEUE };
  },
});

/**
 * One report in full, for the admin's review: the held cards by NB number
 * and name (a card gone from NB is left out, `cardsGone` counts it), how many
 * other collectors have the set open too, the reporter's id (only to open
 * their sync status, `/admin/sync-status?owner=`), NB's failure sentence when
 * the report names a failed sync, and when the reporter's set last listed
 * without holding a reported card back (`listedCleanlySince`, computed now;
 * nothing closes on it). The thread (the note, the crew's messages) is read
 * through `requests.crewThread`. Null for a bad id or a gone report.
 */
export const review = query({
  args: { id: v.string() },
  returns: v.union(
    v.object({
      _id: v.id("requests"),
      state: requestStateValidator,
      resolution: v.optional(syncResolutionValidator),
      label: v.string(),
      platform: listingPlatformValidator,
      variantId: v.id("selectorOptions"),
      heldBack: v.number(),
      /** NB's failure sentence, when the report names a failed sync (cards may then be empty). */
      failure: v.optional(v.string()),
      reportedAt: v.number(),
      lastUpdated: v.number(),
      closedAt: v.optional(v.number()),
      ownerId: v.string(),
      cards: v.array(
        v.object({
          cardId: v.id("cardChecklist"),
          reason: listingProblemReasonValidator,
          detail: v.optional(v.string()),
          cardNumber: v.string(),
          /** Player names joined " / ", else the card's NB name; absent when both are blank. */
          cardLabel: v.optional(v.string()),
        }),
      ),
      cardsGone: v.number(),
      alsoReportedBy: v.number(),
      listedCleanlySince: v.optional(v.number()),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const id = ctx.db.normalizeId("requests", args.id);
    const row = id ? await ctx.db.get(id) : null;
    if (!row || row.kind !== "sync") return null;
    const labels = new ListingLabels(ctx, { brand: true });
    const cards = [];
    let cardsGone = 0;
    for (const c of row.detail.cards) {
      const card = await labels.card(c.cardId);
      if (!card) {
        cardsGone += 1;
        continue;
      }
      cards.push({
        cardId: c.cardId,
        reason: c.reason,
        ...(c.detail !== undefined ? { detail: c.detail } : {}),
        cardNumber: card.cardNo,
        ...(card.cardLabel !== undefined ? { cardLabel: card.cardLabel } : {}),
      });
    }
    const record = await syncRecordOf(ctx, row.ownerId, row.subject.variantId, row.subject.platform);
    const since = listedCleanlySince(record, row.detail.cards);
    return {
      _id: row._id,
      state: row.state,
      ...(row.resolution !== undefined ? { resolution: row.resolution } : {}),
      label: row.label,
      platform: row.subject.platform,
      variantId: row.subject.variantId,
      heldBack: row.detail.heldBack,
      ...(row.detail.failure !== undefined ? { failure: row.detail.failure } : {}),
      reportedAt: row.openedAt,
      lastUpdated: row.lastUpdated,
      ...(row.closedAt !== undefined ? { closedAt: row.closedAt } : {}),
      ownerId: row.ownerId,
      cards,
      cardsGone,
      alsoReportedBy: row.state === "open" ? await alsoReportedBy(ctx, row) : 0,
      ...(since !== undefined ? { listedCleanlySince: since } : {}),
    };
  },
});
