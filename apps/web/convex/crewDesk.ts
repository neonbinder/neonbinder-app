/**
 * NEO-536 — the dashboard's "with the crew" section: what is open between a
 * collector and the admin team, below Sync status.
 *
 * NEO-720: both asks are `requests` rows now (the request engine,
 * `convex/requests.ts`): sync reports (`kind: "sync"`) and card and set
 * requests (`kind: "card" | "set"`).
 *
 * - `mine`: the caller's open asks: card and set requests still open and sync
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

import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { query } from "./_generated/server";
import { requireAdmin, requireSignedIn } from "./auth";
import { MAX_REQUEST_LIST } from "./collectionRequests";
import { alsoReportedBy } from "./syncReports";
import { cardRequestKindValidator, listingPlatformValidator, requestStateValidator } from "./schema";
import { MAX_OPEN_SYNC_REPORTS } from "../lib/collection/sync-report";

type SyncRequest = Extract<Doc<"requests">, { kind: "sync" }>;
type CatalogRequest = Exclude<Doc<"requests">, { kind: "sync" }>;

/** Asks of each kind `mine` names (the rest are counted). */
export const CREW_DESK_SHOWN = 6;
/**
 * Asks of each kind `waiting` lists, oldest first: what the dashboard draws
 * (`app/dashboard/screen/crew.ts` `WAITING_SHOWN`, pinned equal by
 * `CrewDesk.test.tsx`). The dashboard merges the two kinds oldest first and
 * draws that many, so neither kind needs more; the rest live on Card Requests.
 */
export const CREW_DESK_WAITING = 8;
/**
 * Open reports `waiting` reads at most while finding `CREW_DESK_WAITING` + 1
 * sets (several collectors can report one set). Past it, "more".
 */
export const CREW_DESK_REPORT_SCAN = 100;

const requestItemValidator = v.object({
  _id: v.id("requests"),
  kind: cardRequestKindValidator,
  label: v.string(),
  requestedAt: v.number(),
  /** The collector's newest message the crew has not opened (a "New message" row). */
  crewUnread: v.boolean(),
});

const reportItemValidator = v.object({
  _id: v.id("requests"),
  label: v.string(),
  platform: listingPlatformValidator,
  variantId: v.id("selectorOptions"),
  heldBack: v.number(),
  reportedAt: v.number(),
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
  }),
  handler: async (ctx) => {
    const ownerId = await requireSignedIn(ctx);
    const waiting: CatalogRequest[] = [];
    for (const kind of ["card", "set"] as const) {
      const rows = await ctx.db
        .query("requests")
        .withIndex("by_owner_kind_state_activity", (q) => q.eq("ownerId", ownerId).eq("kind", kind).eq("state", "open"))
        .order("desc")
        .take(MAX_REQUEST_LIST);
      waiting.push(...rows.filter((r): r is CatalogRequest => r.kind !== "sync"));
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
      })),
      requestsTotal: waiting.length,
      reports: openReports.slice(0, CREW_DESK_SHOWN).map((r) => ({
        _id: r._id,
        label: r.label,
        platform: r.subject.platform,
        variantId: r.subject.variantId,
        heldBack: r.detail.heldBack,
        reportedAt: r.openedAt,
      })),
      reportsTotal: openReports.length,
      reportedKeys: openReports.map((r) => ({
        variantId: r.subject.variantId,
        platform: r.subject.platform,
        requestId: r._id,
        state: "open" as const,
      })),
      requestKeys,
    };
  },
});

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
 * Bounded for a subscription: `CREW_DESK_WAITING` + 1 requests per kind, at
 * most `CREW_DESK_REPORT_SCAN` reports, and `SYNC_REPORT_GROUP_COUNT_CAP` + 1
 * per returned report row, a couple of hundred documents at worst.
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
    const requestRows: CatalogRequest[] = [];
    for (const kind of ["card", "set"] as const) {
      const rows = await ctx.db
        .query("requests")
        .withIndex("by_kind_state_opened", (q) => q.eq("kind", kind).eq("state", "open"))
        .take(CREW_DESK_WAITING + 1);
      requestRows.push(...rows.filter((r): r is CatalogRequest => r.kind !== "sync"));
    }
    requestRows.sort((a, b) => a.openedAt - b.openedAt);
    // The oldest open report on each set, until one set past what is drawn.
    const firsts: SyncRequest[] = [];
    const seen = new Set<string>();
    let scanned = 0;
    for await (const r of ctx.db.query("requests").withIndex("by_kind_state_opened", (q) => q.eq("kind", "sync").eq("state", "open"))) {
      if (r.kind !== "sync") continue;
      scanned += 1;
      const group = `${r.subject.variantId}|${r.subject.platform}`;
      if (!seen.has(group)) {
        seen.add(group);
        firsts.push(r);
        if (firsts.length > CREW_DESK_WAITING) break;
      }
      if (scanned >= CREW_DESK_REPORT_SCAN) break;
    }
    // Past the scan with nothing more found: there may be sets beyond it, so say "more" rather than guess.
    const reportsMore = firsts.length > CREW_DESK_WAITING || scanned >= CREW_DESK_REPORT_SCAN;
    const reports = [];
    for (const r of firsts.slice(0, CREW_DESK_WAITING)) {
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
      requests: requestRows.slice(0, CREW_DESK_WAITING).map((r) => ({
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
