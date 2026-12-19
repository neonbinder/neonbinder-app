/**
 * NEO-536 — the dashboard's "with the crew" section: what is open between a
 * collector and the admin team, below Sync status.
 *
 * NEO-720: both asks are `requests` rows now (the request engine,
 * `convex/requests.ts`): sync reports (`kind: "sync"`) and card and set
 * requests (`kind: "card" | "set"`).
 *
 * - `mine`: the caller's open asks: card and set requests (and, NEO-381, photo
 *   suggestions) still open and sync
 *   reports still open, and, per set and platform, the request id and state of
 *   the caller's newest report there (open or closed), so Sync status can
 *   link "Reported, see thread".
 * - `waiting`: for an admin, the open asks from every collector, oldest
 *   first, each with the id the admin screens open it by.
 *
 * Open items only (Jason, 2026-11-13: the dashboard holds stats and actions,
 * no history). A closed request shows in the collector's Requests list
 * (`requests.mine`) instead. NB data only.
 */

import { v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { requireAdmin, requireSignedIn } from "./auth";
import { MAX_REQUEST_LIST } from "./collectionRequests";
import { awaitingOf } from "./requests";
import { alsoReportedBy } from "./syncReports";
import {
  cardRequestKindValidator,
  listingPlatformValidator,
  requestKindValidator,
  requestResolutionValidator,
  requestSideValidator,
  requestStateValidator,
} from "./schema";
import { MAX_OPEN_SYNC_REPORTS } from "../lib/collection/sync-report";
import type { RequestAwaiting } from "../lib/requests/types";

type SyncRequest = Extract<Doc<"requests">, { kind: "sync" }>;
/** A card or set request, or (NEO-381) a stock photo suggestion: the asks Collector Requests decides. */
type CatalogRequest = Extract<Doc<"requests">, { kind: "card" | "set" | "photo" }>;
const CATALOG_KINDS = ["card", "set", "photo"] as const;
const isCatalogRequest = (r: Doc<"requests">): r is CatalogRequest =>
  r.kind === "card" || r.kind === "set" || r.kind === "photo";

/** Asks of each kind `mine` names (the rest are counted). */
export const CREW_DESK_SHOWN = 6;
/**
 * Asks of each kind `waiting` lists, oldest first: what the dashboard draws
 * (`app/dashboard/screen/crew.ts` `WAITING_SHOWN`, pinned equal by
 * `CrewDesk.test.tsx`). The dashboard merges the two kinds oldest first and
 * draws that many, so neither kind needs more; the rest live on Collector Requests.
 */
export const CREW_DESK_WAITING = 8;
/** Unread requests `mine` reads at most for "New reply" rows (open or closed). */
export const CREW_DESK_UNREAD_SCAN = 20;
/** Newest messages read to find the crew's last words on one row. */
const CREW_TEXT_SCAN = 20;
/**
 * Open reports `waiting` reads at most while finding `CREW_DESK_WAITING` + 1
 * sets (several collectors can report one set). Past it, "more".
 */
export const CREW_DESK_REPORT_SCAN = 100;

const requestItemValidator = v.object({
  _id: v.id("requests"),
  /** NEO-381: `photo` is a stock photo suggestion, opened on /admin/card-requests by `_id` like the others. */
  kind: v.union(cardRequestKindValidator, v.literal("photo")),
  label: v.string(),
  requestedAt: v.number(),
  /** The collector's newest message the crew has not opened (a "New message" row). */
  crewUnread: v.boolean(),
  /** Who wrote last (none: no message yet). `waiting` rows leave it out. */
  lastMessageFrom: v.optional(requestSideValidator),
});

const reportItemValidator = v.object({
  _id: v.id("requests"),
  label: v.string(),
  platform: listingPlatformValidator,
  variantId: v.id("selectorOptions"),
  heldBack: v.number(),
  reportedAt: v.number(),
  /** The crew has posted on it: Withdraw is gone. */
  crewReplied: v.boolean(),
  /** Who wrote last (none: no message yet). */
  lastMessageFrom: v.optional(requestSideValidator),
});

/**
 * A request the collector has something to act on: a crew message not yet
 * opened (`unread`, open or closed), or a Mark-fixed report waiting on a sync
 * (`awaiting`). `crewText` is the crew's last words, only where a row shows
 * them (unread, or waiting to sync).
 */
const noticeValidator = v.object({
  _id: v.id("requests"),
  kind: requestKindValidator,
  state: requestStateValidator,
  /** How a closed request was settled, for the status pill a closed row wears. */
  resolution: v.optional(requestResolutionValidator),
  label: v.string(),
  platform: v.optional(listingPlatformValidator),
  openedAt: v.number(),
  unread: v.boolean(),
  crewReplied: v.boolean(),
  lastMessageFrom: v.optional(requestSideValidator),
  awaiting: v.optional(v.union(v.literal("syncToSee"), v.literal("stillHeld"))),
  crewText: v.optional(v.string()),
});

/** An admin's report row: with how many other collectors have that set open too (`syncReports.queue`'s count). */
const waitingReportItemValidator = v.object({
  _id: v.id("requests"),
  label: v.string(),
  platform: listingPlatformValidator,
  variantId: v.id("selectorOptions"),
  heldBack: v.number(),
  reportedAt: v.number(),
  /** The report names a failed sync. */
  failed: v.optional(v.boolean()),
  /** Other collectors with this set open too, counted to `SYNC_REPORT_GROUP_COUNT_CAP` (equal reads "20+"). */
  alsoReportedBy: v.number(),
  /** The collector's newest message the crew has not opened. */
  crewUnread: v.boolean(),
});

/** One set and platform whose Mark-fixed report waits on a sync, and where it stands (`requests.mine`'s `awaiting`). */
const awaitingKeyValidator = v.object({
  variantId: v.id("selectorOptions"),
  platform: listingPlatformValidator,
  requestId: v.id("requests"),
  awaiting: v.union(v.literal("syncToSee"), v.literal("stillHeld")),
});
type AwaitingKey = Infer<typeof awaitingKeyValidator>;

/** One set and platform the caller has an open report on, and that report. */
const reportedKeyValidator = v.object({
  variantId: v.id("selectorOptions"),
  platform: listingPlatformValidator,
  requestId: v.id("requests"),
  state: v.literal("open"),
});

/** One set and platform the caller has reported, with its newest report there in any state. */
const requestKeyValidator = v.object({
  variantId: v.id("selectorOptions"),
  platform: listingPlatformValidator,
  requestId: v.id("requests"),
  state: requestStateValidator,
});

/**
 * The caller's open asks, newest first, at most `CREW_DESK_SHOWN` of each,
 * with how many there are of each (`requestsTotal`, `reportsTotal`) for
 * "+N more". `reportedKeys` names the set, platform and request of EVERY open
 * report (not only the shown ones), so Sync status can say "Reported" on any
 * set and link its thread. `requestKeys` is the caller's newest report on
 * each set and platform in either state (open ones first, then the newest
 * closed ones, at most `MAX_OPEN_SYNC_REPORTS` of each), so a closed one links
 * too. Open card and set requests are the caller's newest `MAX_REQUEST_LIST`
 * of each kind (the per-collector cap on open ones is below it); open reports
 * are capped at `MAX_OPEN_SYNC_REPORTS` per collector, so both counts are
 * whole.
 */
export const mine = query({
  args: {},
  returns: v.object({
    requests: v.array(requestItemValidator),
    requestsTotal: v.number(),
    reports: v.array(reportItemValidator),
    reportsTotal: v.number(),
    reportedKeys: v.array(reportedKeyValidator),
    requestKeys: v.array(requestKeyValidator),
    notices: v.array(noticeValidator),
    /**
     * Mark-fixed reports waiting on a sync, one per set and platform (the newest), not only the shown notices, so Sync
     * status can say so. Read bounded at `MAX_OPEN_SYNC_REPORTS`, in the index's order (by set and platform, not recency).
     */
    awaitingKeys: v.array(awaitingKeyValidator),
    /** Closed notices past `CREW_DESK_SHOWN` (the open ones are in `requests` and `reports`). */
    noticesMore: v.number(),
  }),
  handler: async (ctx) => {
    const ownerId = await requireSignedIn(ctx);
    const waiting: CatalogRequest[] = [];
    for (const kind of CATALOG_KINDS) {
      const rows = await ctx.db
        .query("requests")
        .withIndex("by_owner_kind_state_activity", (q) => q.eq("ownerId", ownerId).eq("kind", kind).eq("state", "open"))
        .order("desc")
        .take(MAX_REQUEST_LIST);
      waiting.push(...rows.filter(isCatalogRequest));
    }
    waiting.sort((a, b) => b.openedAt - a.openedAt);
    const openReports = (
      await ctx.db
        .query("requests")
        .withIndex("by_owner_kind_state_activity", (q) => q.eq("ownerId", ownerId).eq("kind", "sync").eq("state", "open"))
        .order("desc")
        .take(MAX_OPEN_SYNC_REPORTS)
    ).filter((r): r is SyncRequest => r.kind === "sync");
    openReports.sort((a, b) => b.openedAt - a.openedAt);
    const closedReports = (
      await ctx.db
        .query("requests")
        .withIndex("by_owner_kind_state_activity", (q) => q.eq("ownerId", ownerId).eq("kind", "sync").eq("state", "closed"))
        .order("desc")
        .take(MAX_OPEN_SYNC_REPORTS)
    ).filter((r): r is SyncRequest => r.kind === "sync");
    closedReports.sort((a, b) => b.openedAt - a.openedAt);
    // The newest request on each set and platform: an open one wins, else the newest closed.
    const requestKeys: Array<{
      variantId: SyncRequest["subject"]["variantId"];
      platform: SyncRequest["subject"]["platform"];
      requestId: SyncRequest["_id"];
      state: "open" | "closed";
    }> = [];
    const seen = new Set<string>();
    for (const r of [...openReports, ...closedReports]) {
      const key = `${r.subject.variantId}|${r.subject.platform}`;
      if (seen.has(key)) continue;
      seen.add(key);
      requestKeys.push({ variantId: r.subject.variantId, platform: r.subject.platform, requestId: r._id, state: r.state });
    }
    return {
      requests: waiting.slice(0, CREW_DESK_SHOWN).map((r) => ({
        _id: r._id,
        kind: r.kind,
        label: r.label,
        requestedAt: r.openedAt,
        crewUnread: r.crewUnread,
        ...(r.lastMessageFrom !== undefined ? { lastMessageFrom: r.lastMessageFrom } : {}),
      })),
      requestsTotal: waiting.length,
      reports: openReports.slice(0, CREW_DESK_SHOWN).map((r) => ({
        _id: r._id,
        label: r.label,
        platform: r.subject.platform,
        variantId: r.subject.variantId,
        heldBack: r.detail.heldBack,
        reportedAt: r.openedAt,
        crewReplied: r.crewMessageAt !== undefined,
        ...(r.lastMessageFrom !== undefined ? { lastMessageFrom: r.lastMessageFrom } : {}),
      })),
      reportsTotal: openReports.length,
      reportedKeys: openReports.map((r) => ({
        variantId: r.subject.variantId,
        platform: r.subject.platform,
        requestId: r._id,
        state: "open" as const,
      })),
      requestKeys,
      ...(await noticesOf(ctx, ownerId)),
    };
  },
});

/** The crew's last words on a request, whole (a body is at most `MAX_REQUEST_BODY`; the row wraps it); undefined when it has posted none. */
async function crewTextOf(ctx: QueryCtx, requestId: Id<"requests">): Promise<string | undefined> {
  const newest = await ctx.db
    .query("requestMessages")
    .withIndex("by_request_at", (q) => q.eq("requestId", requestId))
    .order("desc")
    .take(CREW_TEXT_SCAN);
  return newest.find((m) => m.from === "crew" && m.body !== undefined)?.body;
}

/**
 * The requests with something for the collector to act on, whatever their
 * state: those with an unopened crew message (the newest `CREW_DESK_UNREAD_SCAN`)
 * and Mark-fixed sync reports still waiting on a sync (`awaitingSync`: at most
 * `MAX_OPEN_SYNC_REPORTS`, read in the index's order, which is by set and
 * platform, not by recency, so past that bound which ones are read is not
 * "newest first"). Open ones overlay their row in `requests` or
 * `reports`; closed ones are rows of their own, the newest `CREW_DESK_SHOWN`
 * (`noticesMore`: the rest).
 */
async function noticesOf(ctx: QueryCtx, ownerId: string) {
  const unread = await ctx.db
    .query("requests")
    .withIndex("by_owner_collector_unread", (q) => q.eq("ownerId", ownerId).eq("collectorUnread", true))
    .order("desc")
    .take(CREW_DESK_UNREAD_SCAN);
  const awaiting = await ctx.db
    .query("requests")
    .withIndex("by_owner_awaiting_subject", (q) => q.eq("ownerId", ownerId).eq("awaitingSync", true))
    .take(MAX_OPEN_SYNC_REPORTS);
  const byId = new Map<string, Doc<"requests">>();
  for (const r of [...unread, ...awaiting]) byId.set(r._id, r);
  const all = [...byId.values()].sort((a, b) => b.activityAt - a.activityAt);
  const open = all.filter((r) => r.state === "open");
  const closed = all.filter((r) => r.state === "closed");
  // Where each waiting report stands: one indexed read apiece, bounded by the `awaiting` take above.
  const standing = new Map<string, RequestAwaiting | undefined>();
  // One key per set and platform: when two waiting reports share one, the newest stands.
  const keyed = new Map<string, { key: AwaitingKey; openedAt: number }>();
  for (const r of awaiting) {
    const state = await awaitingOf(ctx, r);
    standing.set(r._id, state);
    if (state !== undefined && r.kind === "sync") {
      const id = `${r.subject.variantId}|${r.subject.platform}`;
      const held = keyed.get(id);
      if (held && held.openedAt >= r.openedAt) continue;
      keyed.set(id, {
        openedAt: r.openedAt,
        key: { variantId: r.subject.variantId, platform: r.subject.platform, requestId: r._id, awaiting: state },
      });
    }
  }
  const awaitingKeys = [...keyed.values()].map((k) => k.key);
  const notices = [];
  for (const r of [...open, ...closed.slice(0, CREW_DESK_SHOWN)]) {
    const state = standing.has(r._id) ? standing.get(r._id) : await awaitingOf(ctx, r);
    const crewText = r.collectorUnread || state === "syncToSee" ? await crewTextOf(ctx, r._id) : undefined;
    notices.push({
      _id: r._id,
      kind: r.kind,
      state: r.state,
      ...(r.resolution !== undefined ? { resolution: r.resolution } : {}),
      label: r.label,
      ...(r.kind === "sync" ? { platform: r.subject.platform } : {}),
      openedAt: r.openedAt,
      unread: r.collectorUnread,
      crewReplied: r.crewMessageAt !== undefined,
      ...(r.lastMessageFrom !== undefined ? { lastMessageFrom: r.lastMessageFrom } : {}),
      ...(state !== undefined ? { awaiting: state } : {}),
      ...(crewText !== undefined ? { crewText } : {}),
    });
  }
  return { notices, awaitingKeys, noticesMore: Math.max(0, closed.length - CREW_DESK_SHOWN) };
}

/**
 * Every collector's open asks, for an admin: open card and set requests
 * (opened on /admin/card-requests by `_id` and `kind`) and open sync reports
 * (by `_id`), oldest first, at most `CREW_DESK_WAITING` of each; `…More`:
 * another is past them. One report row per set and platform, the oldest
 * open one standing for the rest (an admin's close settles them together),
 * with how many other collectors have it open too (`alsoReportedBy`, counted
 * only for the rows returned). `crewUnread` marks a row whose collector wrote
 * last. No collector ids.
 *
 * Unread ones come first: the open requests whose collector wrote last are
 * read through the crew-unread index (the oldest `CREW_DESK_REPORT_SCAN`),
 * then the oldest open ones fill what is left, so a "New message" row newer
 * than the oldest few still reaches the dashboard's "New message first" sort.
 * A report group whose unread request is not its oldest shows that request.
 *
 * Bounded for a subscription: `CREW_DESK_REPORT_SCAN` unread reads,
 * `CREW_DESK_WAITING` + 1 requests per kind, at most `CREW_DESK_REPORT_SCAN`
 * reports, and `SYNC_REPORT_GROUP_COUNT_CAP` + 1 per returned report row, a
 * few hundred documents at worst.
 */
export const waiting = query({
  args: {},
  returns: v.object({
    requests: v.array(requestItemValidator),
    requestsMore: v.boolean(),
    reports: v.array(waitingReportItemValidator),
    reportsMore: v.boolean(),
  }),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    // Open requests whose collector wrote last, oldest activity first.
    const unread = (
      await ctx.db
        .query("requests")
        .withIndex("by_crew_unread", (q) => q.eq("crewUnread", true))
        .take(CREW_DESK_REPORT_SCAN)
    ).filter((r) => r.state === "open");
    unread.sort((a, b) => a.openedAt - b.openedAt);
    const requestRows: CatalogRequest[] = [];
    for (const kind of CATALOG_KINDS) {
      const oldest = await ctx.db
        .query("requests")
        .withIndex("by_kind_state_opened", (q) => q.eq("kind", kind).eq("state", "open"))
        .take(CREW_DESK_WAITING + 1);
      const ofKind: CatalogRequest[] = [];
      const taken = new Set<string>();
      for (const r of [...unread.filter((u) => u.kind === kind), ...oldest]) {
        if (!isCatalogRequest(r) || taken.has(r._id)) continue;
        taken.add(r._id);
        ofKind.push(r);
      }
      requestRows.push(...ofKind.slice(0, CREW_DESK_WAITING + 1));
    }
    requestRows.sort((a, b) => a.openedAt - b.openedAt);
    // What is drawn: the unread ones first, then the oldest, shown oldest first.
    const shownRequests = [...requestRows.filter((r) => r.crewUnread), ...requestRows.filter((r) => !r.crewUnread)]
      .slice(0, CREW_DESK_WAITING)
      .sort((a, b) => a.openedAt - b.openedAt);
    // One report per set: an unread one first, then the oldest open one on each set, until one set past what is drawn.
    const firsts: SyncRequest[] = [];
    const seen = new Set<string>();
    for (const r of unread) {
      if (r.kind !== "sync" || firsts.length > CREW_DESK_WAITING) continue;
      const group = `${r.subject.variantId}|${r.subject.platform}`;
      if (seen.has(group)) continue;
      seen.add(group);
      firsts.push(r);
    }
    let scanned = 0;
    for await (const r of ctx.db.query("requests").withIndex("by_kind_state_opened", (q) => q.eq("kind", "sync").eq("state", "open"))) {
      if (r.kind !== "sync") continue;
      scanned += 1;
      const group = `${r.subject.variantId}|${r.subject.platform}`;
      if (!seen.has(group)) {
        seen.add(group);
        firsts.push(r);
      }
      if (firsts.length > CREW_DESK_WAITING) break;
      if (scanned >= CREW_DESK_REPORT_SCAN) break;
    }
    // Past the scan with nothing more found: there may be sets beyond it, so say "more" rather than guess.
    const reportsMore = firsts.length > CREW_DESK_WAITING || scanned >= CREW_DESK_REPORT_SCAN;
    const reports = [];
    const shownReports = firsts.slice(0, CREW_DESK_WAITING).sort((a, b) => a.openedAt - b.openedAt);
    for (const r of shownReports) {
      reports.push({
        _id: r._id,
        label: r.label,
        platform: r.subject.platform,
        variantId: r.subject.variantId,
        heldBack: r.detail.heldBack,
        reportedAt: r.openedAt,
        ...(r.detail.failure !== undefined ? { failed: true } : {}),
        alsoReportedBy: await alsoReportedBy(ctx, r),
        crewUnread: r.crewUnread,
      });
    }
    return {
      requests: shownRequests.map((r) => ({
        _id: r._id,
        kind: r.kind,
        label: r.label,
        requestedAt: r.openedAt,
        crewUnread: r.crewUnread,
      })),
      requestsMore: requestRows.length > CREW_DESK_WAITING,
      reports,
      reportsMore,
    };
  },
});
