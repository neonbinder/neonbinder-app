/**
 * NEO-720 — the request engine: one thread per request, for every kind.
 *
 * A request (`requests`) is a collector asking the crew for something: a
 * held-back or failed sync reported (`sync`), a card NB lacks (`card`), a set
 * NB lacks (`set`), a stock photo suggested for a catalog card (`photo`,
 * NEO-381, `catalogPhotos.ts`). Each has ONE private thread (`requestMessages`) between
 * that collector and the crew (one shared side). Either side closes; a reply
 * on a closed request reopens it and shows as new on the other side.
 *
 * Layout:
 *   - engine internals the kind modules call (`createRequest`, `postMessage`,
 *     `closeRequest`, `reopen`, `settleAwaitingRequests`, the shared reads);
 *     `postMessage` is the ONLY writer of `requestMessages`;
 *   - the collector's public functions (`requireSignedIn`, owner-scoped: a
 *     foreign or malformed id reads exactly like a gone one);
 *   - the crew's public functions (`requireAdmin`).
 * The kind-specific create paths (sync report, card and set request) live in
 * `syncReports.ts` and `collectionRequests.ts` and call the internals here.
 *
 * Invariant 9: nothing here reads a message body or a `detail` to derive card
 * data. A collector projection never carries `authorId`, `closedById`, another
 * collector, or a group count.
 */

import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { requireAdmin, requireSignedIn } from "./auth";
import {
  cardRequestDetailValidator,
  cardRequestSubjectValidator,
  cardRequestValidator,
  catalogResolutionValidator,
  photoRequestDetailValidator,
  photoRequestSubjectValidator,
  photoRequestValidator,
  requestEventValidator,
  requestKindValidator,
  requestResolutionValidator,
  requestSideValidator,
  requestStateValidator,
  setRequestDetailValidator,
  setRequestSubjectValidator,
  setRequestValidator,
  syncRequestDetailValidator,
  syncRequestSubjectValidator,
  syncRequestValidator,
  syncResolutionValidator,
} from "./schema";
import { listedCleanlySince } from "./syncReports";
import { SYNC_REPORT_GROUP_COUNT_CAP } from "../lib/collection/sync-report";
import { awaitingStateOf } from "../lib/requests/awaiting";
import { REQUEST_COPY, REQUEST_ERRORS } from "../lib/requests/copy";
import { REQUEST_CHIPS, REQUEST_KIND_LIST, REQUEST_KINDS, kindAllows, kindsOfChip } from "../lib/requests/kinds";
import {
  CLOSED_QUEUE_MAX,
  CLOSED_QUEUE_PAGE,
  HOUR_MS,
  MAX_COLLECTOR_MESSAGES_PER_HOUR,
  MAX_COLLECTOR_THREAD_MESSAGES,
  MAX_CREW_QUEUE,
  MAX_MY_REQUESTS,
  MAX_REQUEST_BODY,
  MAX_REQUEST_GROUP,
  MAX_THREAD_READ,
  UNREAD_BADGE_CAP,
} from "../lib/requests/limits";
import type { RequestAwaiting, RequestChip, RequestKind, RequestResolution, RequestSide } from "../lib/requests/types";
import { afterMessage } from "./requestNotifications";
import { deleteCatalogPhotoRows } from "./lib/catalogPhotoRows";

type Platform = Doc<"marketplaceListingSyncs">["platform"];
type ReadCtx = Pick<QueryCtx, "db">;

function refuse(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

// The schema's literals and the lib's words must stay one set: a kind or
// resolution added to one and not the other fails here, at typecheck.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const kindsPinned: Same<Doc<"requests">["kind"], RequestKind> = true;
const resolutionsPinned: Same<NonNullable<Doc<"requests">["resolution"]>, RequestResolution> = true;
void kindsPinned;
void resolutionsPinned;

// ── Types the kind modules use ─────────────────────────────────────────────

export type RequestDoc = Doc<"requests">;
export type SyncSubject = Infer<typeof syncRequestSubjectValidator>;
export type SyncDetail = Infer<typeof syncRequestDetailValidator>;

/** What `createRequest` takes: the kind's own subject and detail, plus the common words. */
export type NewRequest =
  | { kind: "sync"; ownerId: string; label: string; subject: SyncSubject; detail: SyncDetail; note?: string }
  | {
      kind: "card";
      ownerId: string;
      label: string;
      subject: Infer<typeof cardRequestSubjectValidator>;
      detail: Infer<typeof cardRequestDetailValidator>;
      note?: string;
    }
  | {
      kind: "set";
      ownerId: string;
      label: string;
      subject: Infer<typeof setRequestSubjectValidator>;
      detail: Infer<typeof setRequestDetailValidator>;
      note?: string;
    }
  | {
      kind: "photo";
      ownerId: string;
      label: string;
      subject: Infer<typeof photoRequestSubjectValidator>;
      detail: Infer<typeof photoRequestDetailValidator>;
      note?: string;
    };

/** Who is acting on a thread. The crew carries the admin's id (server only: never to a collector). */
export type RequestActor = { side: "collector" } | { side: "crew"; authorId: string };

// ── Engine internals (called by the kind modules; never public) ────────────

type SyncRequest = Extract<RequestDoc, { kind: "sync" }>;

/** Trimmed body, or undefined for blank. Refuses one past `MAX_REQUEST_BODY` ("Keep it under 2,000 characters."). */
export function cleanBody(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MAX_REQUEST_BODY) refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.bodyTooLong);
  return trimmed;
}

/**
 * Opens a request: one row, open, no messages, both sides read. `note`, when
 * given, becomes the first collector message through `postMessage` (so the
 * body cap, the hourly cap and the crew's unread flag apply). The caller owns
 * its own open-count caps and its snapshot (`label`, `subject`, `detail`).
 */
export async function createRequest(ctx: MutationCtx, input: NewRequest): Promise<Id<"requests">> {
  const now = Date.now();
  const note = cleanBody(input.note);
  const common = {
    ownerId: input.ownerId,
    state: "open" as const,
    label: input.label,
    openedAt: now,
    activityAt: now,
    messageCount: 0,
    collectorUnread: false,
    crewUnread: false,
    lastUpdated: now,
  };
  let id: Id<"requests">;
  switch (input.kind) {
    case "sync":
      id = await ctx.db.insert("requests", { ...common, kind: "sync", subject: input.subject, detail: input.detail });
      break;
    case "card":
      id = await ctx.db.insert("requests", { ...common, kind: "card", subject: input.subject, detail: input.detail });
      break;
    case "set":
      id = await ctx.db.insert("requests", { ...common, kind: "set", subject: input.subject, detail: input.detail });
      break;
    case "photo":
      id = await ctx.db.insert("requests", { ...common, kind: "photo", subject: input.subject, detail: input.detail });
      break;
  }
  // An opening note is part of sending the request: the hourly cap is for thread replies.
  if (note !== undefined) await postMessage(ctx, { id, by: { side: "collector" }, body: note, openingNote: true });
  return id;
}

/** Whether a thread takes no more collector messages (read off `messageCount`, as `postMessage` does). */
export function threadIsFull(request: Pick<RequestDoc, "messageCount">): boolean {
  return request.messageCount >= MAX_COLLECTOR_THREAD_MESSAGES;
}

/**
 * Whether the owner has sent `MAX_COLLECTOR_MESSAGES_PER_HOUR` collector
 * messages in the last hour, across threads (opening notes count; they are
 * never refused by it). One bounded index read.
 */
export async function collectorHourlyCapReached(ctx: ReadCtx, ownerId: string, now: number = Date.now()): Promise<boolean> {
  const lastHour = await ctx.db
    .query("requestMessages")
    .withIndex("by_owner_from_at", (q) => q.eq("ownerId", ownerId).eq("from", "collector").gt("at", now - HOUR_MS))
    .take(MAX_COLLECTOR_MESSAGES_PER_HOUR);
  return lastHour.length >= MAX_COLLECTOR_MESSAGES_PER_HOUR;
}

/**
 * The ONLY writer of `requestMessages`. Inserts the message, bumps
 * `messageCount`, `lastMessageFrom`, `activityAt` and `crewMessageAt`, sets the
 * OTHER side's unread flag when the message has a body, reopens a closed
 * request (event "reopened") when a body or reopen is posted on it, and calls
 * `requestNotifications.afterMessage` for a body. `event: "closed"` applies the
 * close in the same patch (`closeRequest` is the checked way in).
 *
 * A collector post with a body counts against the thread cap
 * (`MAX_COLLECTOR_THREAD_MESSAGES`, read off `messageCount`) and the owner's
 * hourly cap; crew posts and events always land, so a group close never
 * half-applies on one full thread. The hourly cap is for thread replies: an
 * `openingNote` (the note sent with a brand-new request, never one on an
 * existing thread) skips it, since the open-request caps already guard
 * creation; it still counts toward the 30.
 */
export async function postMessage(
  ctx: MutationCtx,
  args: {
    id: Id<"requests">;
    by: RequestActor;
    body?: string;
    event?: "closed" | "reopened";
    /** With event "closed" only. */
    resolution?: RequestResolution;
    /** The note that goes with creating a request, not a reply on an existing thread: no hourly cap. */
    openingNote?: boolean;
    /**
     * NEO-381 — a note on a decided request that leaves it closed (a stock
     * photo render's outcome on an added card request), never a reopen.
     */
    keepClosed?: boolean;
  },
): Promise<{ messageId: Id<"requestMessages">; reopened: boolean }> {
  const request = await ctx.db.get(args.id);
  if (!request) refuse(REQUEST_ERRORS.notFound, REQUEST_COPY.gone);
  const body = cleanBody(args.body);
  const from: RequestSide = args.by.side;
  const closing = args.event === "closed";
  // NEO-381 — a closed photo suggestion (declined, added, or closed by the
  // collector) never reopens: its files are gone or the card's now, so a reply
  // on it (collector's or crew's) posts but leaves it closed (the collector
  // suggests again instead). Card and set requests reopen as before.
  const staysClosed = request.kind === "photo" || args.keepClosed === true;
  const reopening =
    request.state === "closed" && !closing && !staysClosed && (body !== undefined || args.event === "reopened");
  if (body === undefined && !closing && !reopening) refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.bodyEmpty);
  const now = Date.now();

  if (from === "collector" && body !== undefined) {
    if (threadIsFull(request)) refuse(REQUEST_ERRORS.limit, REQUEST_COPY.threadFull);
    if (args.openingNote !== true && (await collectorHourlyCapReached(ctx, request.ownerId, now))) {
      refuse(REQUEST_ERRORS.slowDown, REQUEST_COPY.slowDown);
    }
  }

  const event = closing ? "closed" : reopening ? "reopened" : undefined;
  const resolution = closing && from === "crew" ? args.resolution : undefined;
  const messageId = await ctx.db.insert("requestMessages", {
    requestId: request._id,
    ownerId: request.ownerId,
    from,
    ...(args.by.side === "crew" ? { authorId: args.by.authorId } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(event !== undefined ? { event } : {}),
    ...(resolution !== undefined ? { resolution } : {}),
    at: now,
  });

  const stateFields = closing
    ? {
        state: "closed" as const,
        closedBy: from,
        closedById: args.by.side === "crew" ? args.by.authorId : undefined,
        closedAt: now,
        // Acting on a thread is reading it: a closed request holds no unread of its own side's.
        ...(from === "crew" ? { crewUnread: false } : { collectorUnread: false }),
      }
    : reopening
      ? { state: "open" as const, closedBy: undefined, closedById: undefined, closedAt: undefined }
      : {};
  const unreadFields =
    body !== undefined ? (from === "collector" ? { crewUnread: true } : { collectorUnread: true }) : {};
  await ctx.db.patch(request._id, {
    ...stateFields,
    ...unreadFields,
    messageCount: request.messageCount + 1,
    lastMessageFrom: from,
    ...(from === "crew" && request.crewMessageAt === undefined ? { crewMessageAt: now } : {}),
    activityAt: now,
    lastUpdated: now,
    ...(resolution !== undefined ? { resolution } : {}),
    // `awaitingSync` belongs to the sync member only: Mark fixed sets it, a reopen or any other close clears it.
    ...(request.kind === "sync" && (closing || reopening)
      ? { awaitingSync: closing && resolution === "fixed" ? (true as const) : undefined }
      : {}),
  });

  // NEO-381 — a closed photo request leaves no files behind. Approve has made
  // its ready rows live and dropped the failed ones, and decline has deleted
  // its rows, so for them this finds nothing; any other close (the thread's
  // close, a collector close) deletes what is still pending or submitted.
  if (closing && request.kind === "photo") {
    const rows = await ctx.db
      .query("catalogCardPhotos")
      .withIndex("by_request", (q) => q.eq("requestId", request._id))
      .take(PHOTO_REQUEST_ROWS_CAP);
    await deleteCatalogPhotoRows(
      ctx,
      rows.filter((row) => row.status !== "live"),
    );
  }

  if (body !== undefined) {
    try {
      await afterMessage(ctx, { requestId: request._id, messageId, to: from === "collector" ? "crew" : "collector" });
    } catch (e) {
      // NEO-721's hook must never refuse a reply.
      console.log(JSON.stringify({ event: "requests.afterMessage.failed", message: String(e).slice(0, 200) }));
    }
  }
  return { messageId, reopened: reopening };
}

/** Rows one photo request holds at most (a front and a back, a few spare). */
const PHOTO_REQUEST_ROWS_CAP = 10;

/**
 * Closes one open request. A crew close carries a `resolution` the kind
 * allows (and a `body` when the registry says it needs a note); a collector
 * close carries none. Mark fixed (`fixed` on a sync request) sets
 * `awaitingSync`. Posts the close as one message. Refuses an already closed
 * request. Does NOT settle the rest of a group: `crewClose` does that.
 */
export async function closeRequest(
  ctx: MutationCtx,
  args: { id: Id<"requests">; by: RequestActor; resolution?: RequestResolution; body?: string },
): Promise<void> {
  const request = await ctx.db.get(args.id);
  if (!request) refuse(REQUEST_ERRORS.notFound, REQUEST_COPY.gone);
  if (request.state === "closed") refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.alreadyClosed);
  const body = cleanBody(args.body);
  if (args.by.side === "crew") {
    if (args.resolution === undefined || !kindAllows(request.kind, args.resolution)) {
      refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.wrongResolution);
    }
    if (REQUEST_KINDS[request.kind].noteRequired.includes(args.resolution) && body === undefined) {
      refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.noteRequired);
    }
  } else if (args.resolution !== undefined) {
    refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.wrongResolution);
  }
  await postMessage(ctx, { id: args.id, by: args.by, event: "closed", ...(body !== undefined ? { body } : {}), ...(args.resolution !== undefined ? { resolution: args.resolution } : {}) });
}

/**
 * Reopens a closed request with a message that has no body (a re-report that
 * has no note). A reply with a body reopens through `postMessage` already.
 * Returns whether it reopened; a request that is open is left alone.
 */
export async function reopen(ctx: MutationCtx, args: { id: Id<"requests">; by: RequestActor }): Promise<boolean> {
  const request = await ctx.db.get(args.id);
  if (!request || request.state === "open") return false;
  await postMessage(ctx, { id: args.id, by: args.by, event: "reopened" });
  return true;
}

/**
 * The drain's one-shot: after a CLEAN finish of (owner, variant, platform)
 * (`finishVariant`, outcome ok, record written), clear `awaitingSync` on the
 * owner's Mark-fixed request there when the run started after the fix and
 * none of its cards is still held back (or it names no cards, a failed-sync
 * report). TOTAL: bounded reads, literal patches, never throws. Writes
 * nothing when the cards did not land: "still held back" is read live
 * (`awaitingOf`).
 */
export async function settleAwaitingRequests(
  ctx: MutationCtx,
  args: { ownerId: string; variantId: Id<"selectorOptions">; platform: Platform },
): Promise<void> {
  try {
    const rows = await ctx.db
      .query("requests")
      .withIndex("by_owner_awaiting_subject", (q) =>
        q
          .eq("ownerId", args.ownerId)
          .eq("awaitingSync", true)
          .eq("subject.variantId", args.variantId)
          .eq("subject.platform", args.platform),
      )
      .take(2);
    if (rows.length === 0) return;
    const record = await ctx.db
      .query("marketplaceListingSyncs")
      .withIndex("by_owner_variant_platform", (q) =>
        q.eq("ownerId", args.ownerId).eq("variantId", args.variantId).eq("platform", args.platform),
      )
      .unique();
    if (!record || record.status !== "idle" || record.lastRunAt === undefined) return;
    const now = Date.now();
    for (const row of rows) {
      if (row.kind !== "sync" || row.closedAt === undefined) continue;
      // The run began before the fix: it says nothing about it.
      if (record.lastRunAt <= row.closedAt) continue;
      const landed = row.detail.cards.length === 0 || listedCleanlySince(record, row.detail.cards) !== undefined;
      if (landed) await ctx.db.patch(row._id, { awaitingSync: undefined, lastUpdated: now });
    }
  } catch (e) {
    console.log(JSON.stringify({ event: "requests.settle.failed", message: String(e).slice(0, 200) }));
  }
}

/** The owner's request on (variant, platform): the open one, else the newest closed one (by `openedAt`). */
export async function newestSyncRequestOf(
  ctx: ReadCtx,
  ownerId: string,
  variantId: Id<"selectorOptions">,
  platform: Platform,
): Promise<SyncRequest | null> {
  for (const state of ["open", "closed"] as const) {
    const row = await ctx.db
      .query("requests")
      .withIndex("by_subject_state_owner", (q) =>
        q.eq("subject.variantId", variantId).eq("subject.platform", platform).eq("state", state).eq("ownerId", ownerId),
      )
      .order("desc")
      .first();
    if (row && row.kind === "sync") return row;
  }
  return null;
}

/** Every collector's open sync request on (variant, platform), at most `cap`, oldest first. */
export async function openSyncGroup(
  ctx: ReadCtx,
  variantId: Id<"selectorOptions">,
  platform: Platform,
  cap: number,
): Promise<SyncRequest[]> {
  const rows = await ctx.db
    .query("requests")
    .withIndex("by_subject_state_owner", (q) =>
      q.eq("subject.variantId", variantId).eq("subject.platform", platform).eq("state", "open"),
    )
    .take(cap);
  return rows.filter((r): r is SyncRequest => r.kind === "sync");
}

/** Where a Mark-fixed request stands, live from the owner's sync record; undefined when it is not awaiting. */
export async function awaitingOf(ctx: ReadCtx, request: RequestDoc): Promise<RequestAwaiting | undefined> {
  if (request.kind !== "sync" || request.awaitingSync !== true || request.closedAt === undefined) return undefined;
  const { variantId, platform } = request.subject;
  const record = await ctx.db
    .query("marketplaceListingSyncs")
    .withIndex("by_owner_variant_platform", (q) =>
      q.eq("ownerId", request.ownerId).eq("variantId", variantId).eq("platform", platform),
    )
    .unique();
  return awaitingStateOf(record, request.closedAt);
}

// ── Shared reads ───────────────────────────────────────────────────────────

/** The caller's request by a client-sent id; null for a malformed, gone or foreign one (all read alike). */
async function ownRequest(ctx: ReadCtx, ownerId: string, raw: string): Promise<RequestDoc | null> {
  const id = ctx.db.normalizeId("requests", raw);
  const row = id ? await ctx.db.get(id) : null;
  return row && row.ownerId === ownerId ? row : null;
}

/** A thread's messages, oldest first: the newest `MAX_THREAD_READ`, with whether older ones were cut. */
async function threadOf(ctx: ReadCtx, requestId: Id<"requests">) {
  const newest = await ctx.db
    .query("requestMessages")
    .withIndex("by_request_at", (q) => q.eq("requestId", requestId))
    .order("desc")
    .take(MAX_THREAD_READ + 1);
  const truncated = newest.length > MAX_THREAD_READ;
  const messages = newest
    .slice(0, MAX_THREAD_READ)
    .reverse()
    .map((m) => ({
      _id: m._id,
      from: m.from,
      ...(m.body !== undefined ? { body: m.body } : {}),
      ...(m.event !== undefined ? { event: m.event } : {}),
      ...(m.resolution !== undefined ? { resolution: m.resolution } : {}),
      at: m.at,
    }));
  return { messages, truncated };
}

// ── Validators ─────────────────────────────────────────────────────────────

const awaitingValidator = v.union(v.literal("syncToSee"), v.literal("stillHeld"));
const chipValidator = v.union(v.literal("listings"), v.literal("catalog"));
const showValidator = v.union(v.literal("newReply"), v.literal("open"), v.literal("closed"));
const subjectValidator = v.union(
  syncRequestSubjectValidator,
  cardRequestSubjectValidator,
  setRequestSubjectValidator,
  photoRequestSubjectValidator,
);

/** One message, as either side reads it. Never `authorId` or `ownerId`. */
export const requestMessageValidator = v.object({
  _id: v.id("requestMessages"),
  from: requestSideValidator,
  body: v.optional(v.string()),
  event: v.optional(requestEventValidator),
  resolution: v.optional(requestResolutionValidator),
  at: v.number(),
});

const collectorCommonFields = {
  _id: v.id("requests"),
  state: requestStateValidator,
  closedBy: v.optional(requestSideValidator),
  closedAt: v.optional(v.number()),
  label: v.string(),
  openedAt: v.number(),
  activityAt: v.number(),
  lastMessageFrom: v.optional(requestSideValidator),
  /** The crew has posted: a sync report's Withdraw is gone. */
  crewReplied: v.boolean(),
  messageCount: v.number(),
  /** The collector has not opened the newest crew message. */
  unread: v.boolean(),
};

/** One request in the collector's list. No detail cards, no owner, no `closedById`. */
export const collectorRowValidator = v.object({
  ...collectorCommonFields,
  kind: requestKindValidator,
  resolution: v.optional(requestResolutionValidator),
  subject: subjectValidator,
  /** Sync only: cards held back when it was sent. */
  heldBack: v.optional(v.number()),
  /** Sync only, Mark fixed and not yet landed. */
  awaiting: v.optional(awaitingValidator),
});

/** One request in full, as its owner reads it (a thread's header). */
export const collectorRequestValidator = v.union(
  v.object({
    ...collectorCommonFields,
    kind: v.literal("sync"),
    resolution: v.optional(syncResolutionValidator),
    subject: syncRequestSubjectValidator,
    detail: syncRequestDetailValidator,
    awaiting: v.optional(awaitingValidator),
  }),
  v.object({
    ...collectorCommonFields,
    kind: v.literal("card"),
    resolution: v.optional(catalogResolutionValidator),
    subject: cardRequestSubjectValidator,
    detail: cardRequestDetailValidator,
  }),
  v.object({
    ...collectorCommonFields,
    kind: v.literal("set"),
    resolution: v.optional(catalogResolutionValidator),
    subject: setRequestSubjectValidator,
    detail: setRequestDetailValidator,
  }),
  v.object({
    ...collectorCommonFields,
    kind: v.literal("photo"),
    resolution: v.optional(catalogResolutionValidator),
    subject: photoRequestSubjectValidator,
    detail: photoRequestDetailValidator,
  }),
);

/** One request in the crew's list: no detail cards, no owner id. */
export const adminRowValidator = v.object({
  _id: v.id("requests"),
  kind: requestKindValidator,
  state: requestStateValidator,
  resolution: v.optional(requestResolutionValidator),
  label: v.string(),
  openedAt: v.number(),
  activityAt: v.number(),
  lastMessageFrom: v.optional(requestSideValidator),
  messageCount: v.number(),
  crewUnread: v.boolean(),
  subject: subjectValidator,
  /** Sync only. */
  heldBack: v.optional(v.number()),
  /** Sync only: the report names a failed run (the sentence is in the thread). */
  failed: v.optional(v.boolean()),
  /** Sync only: other collectors with this set open too, counted to the group cap. */
  alsoReportedBy: v.optional(v.number()),
  /** On the open queue: the collector's newest message on the thread, when there is one. */
  note: v.optional(v.string()),
  /** Card, set and photo requests on the open queue: the request carries photos (a photo suggestion always does). */
  hasPhotos: v.optional(v.boolean()),
  /** A closed request: when it was decided (the closed view's order). */
  closedAt: v.optional(v.number()),
});

/** The whole stored request, for the crew's thread (`ownerId` and `closedById` included). */
export const adminRequestValidator = v.union(
  v.object({ _id: v.id("requests"), _creationTime: v.number(), ...syncRequestValidator.fields }),
  v.object({ _id: v.id("requests"), _creationTime: v.number(), ...cardRequestValidator.fields }),
  v.object({ _id: v.id("requests"), _creationTime: v.number(), ...setRequestValidator.fields }),
  v.object({ _id: v.id("requests"), _creationTime: v.number(), ...photoRequestValidator.fields }),
);

// ── Projections ────────────────────────────────────────────────────────────

function collectorCommonOf(r: RequestDoc) {
  return {
    _id: r._id,
    state: r.state,
    ...(r.closedBy !== undefined ? { closedBy: r.closedBy } : {}),
    ...(r.closedAt !== undefined ? { closedAt: r.closedAt } : {}),
    label: r.label,
    openedAt: r.openedAt,
    activityAt: r.activityAt,
    ...(r.lastMessageFrom !== undefined ? { lastMessageFrom: r.lastMessageFrom } : {}),
    crewReplied: r.crewMessageAt !== undefined,
    messageCount: r.messageCount,
    unread: r.collectorUnread,
  };
}

function collectorRowOf(r: RequestDoc, awaiting: RequestAwaiting | undefined): Infer<typeof collectorRowValidator> {
  return {
    ...collectorCommonOf(r),
    kind: r.kind,
    ...(r.resolution !== undefined ? { resolution: r.resolution } : {}),
    subject: r.subject,
    ...(r.kind === "sync" ? { heldBack: r.detail.heldBack } : {}),
    ...(awaiting !== undefined ? { awaiting } : {}),
  };
}

function collectorRequestOf(r: RequestDoc, awaiting: RequestAwaiting | undefined): Infer<typeof collectorRequestValidator> {
  const common = collectorCommonOf(r);
  switch (r.kind) {
    case "sync":
      return {
        ...common,
        kind: "sync",
        ...(r.resolution !== undefined ? { resolution: r.resolution } : {}),
        subject: r.subject,
        detail: r.detail,
        ...(awaiting !== undefined ? { awaiting } : {}),
      };
    case "card":
      return {
        ...common,
        kind: "card",
        ...(r.resolution !== undefined ? { resolution: r.resolution } : {}),
        subject: r.subject,
        detail: r.detail,
      };
    case "set":
      return {
        ...common,
        kind: "set",
        ...(r.resolution !== undefined ? { resolution: r.resolution } : {}),
        subject: r.subject,
        detail: r.detail,
      };
    case "photo":
      return {
        ...common,
        kind: "photo",
        ...(r.resolution !== undefined ? { resolution: r.resolution } : {}),
        subject: r.subject,
        detail: r.detail,
      };
  }
}

/** Messages a row's latest-note read looks through, newest first (crew replies sit between the collector's words). */
const LATEST_NOTE_SCAN = 5;

/**
 * The collector's newest message body on a thread, or undefined. The crew's
 * list quotes it under a report, so a row says what the collector last wrote.
 * A thread with no messages is not read; one whose last message is the
 * collector's reads that message alone, and only when it has no body (a close
 * with no words) falls back to the bounded scan, newest first, at most
 * `LATEST_NOTE_SCAN` messages.
 */
async function latestNoteOf(ctx: ReadCtx, r: RequestDoc): Promise<string | undefined> {
  if (r.messageCount === 0) return undefined;
  if (r.lastMessageFrom === "collector") {
    const [newest] = await ctx.db
      .query("requestMessages")
      .withIndex("by_request_at", (q) => q.eq("requestId", r._id))
      .order("desc")
      .take(1);
    if (newest?.from === "collector" && newest.body !== undefined) return newest.body;
  }
  const latest = await ctx.db
    .query("requestMessages")
    .withIndex("by_request_at", (q) => q.eq("requestId", r._id))
    .order("desc")
    .take(LATEST_NOTE_SCAN);
  return latest.find((m) => m.from === "collector" && m.body !== undefined)?.body;
}

/**
 * Whether a card, set or photo request carries photos, as the crew's list
 * says "photos": a photo suggestion is photos; a card request's private card
 * holds a front or back image; a set request has none of its own.
 */
async function hasPhotosOf(ctx: ReadCtx, r: RequestDoc): Promise<boolean | undefined> {
  if (r.kind === "sync") return undefined;
  if (r.kind === "photo") return true;
  const privateCardId = r.kind === "card" ? r.subject.privateCardId : undefined;
  const card = privateCardId ? await ctx.db.get(privateCardId) : null;
  return Boolean(card?.frontImageId || card?.backImageId);
}

function adminRowOf(
  r: RequestDoc,
  alsoReportedBy: number | undefined,
  note?: string,
  hasPhotos?: boolean,
): Infer<typeof adminRowValidator> {
  return {
    _id: r._id,
    kind: r.kind,
    state: r.state,
    ...(r.resolution !== undefined ? { resolution: r.resolution } : {}),
    label: r.label,
    openedAt: r.openedAt,
    activityAt: r.activityAt,
    ...(r.lastMessageFrom !== undefined ? { lastMessageFrom: r.lastMessageFrom } : {}),
    messageCount: r.messageCount,
    crewUnread: r.crewUnread,
    subject: r.subject,
    ...(r.kind === "sync"
      ? {
          heldBack: r.detail.heldBack,
          ...(r.detail.failure !== undefined ? { failed: true } : {}),
          ...(alsoReportedBy !== undefined ? { alsoReportedBy } : {}),
        }
      : {}),
    ...(note !== undefined ? { note } : {}),
    ...(hasPhotos !== undefined ? { hasPhotos } : {}),
    ...(r.closedAt !== undefined ? { closedAt: r.closedAt } : {}),
  };
}

function groupKeyOf(r: SyncRequest): string {
  return `${r.subject.variantId}|${r.subject.platform}`;
}

// ── Collector ──────────────────────────────────────────────────────────────

/**
 * The caller's requests: `show` picks the status chip, `kind` an optional
 * kind chip. Newest activity first, at most `MAX_MY_REQUESTS` (`more`: there
 * are others). `chips` are the kind chips with at least one request of the
 * caller's, any state, in display order (the list shows them only when there
 * are two or more).
 */
export const mine = query({
  args: { show: showValidator, kind: v.optional(chipValidator) },
  returns: v.object({ rows: v.array(collectorRowValidator), more: v.boolean(), chips: v.array(chipValidator) }),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const kinds: RequestKind[] = args.kind ? kindsOfChip(args.kind) : REQUEST_KIND_LIST;
    let found: RequestDoc[] = [];
    if (args.show === "newReply") {
      const unread = await ctx.db
        .query("requests")
        .withIndex("by_owner_collector_unread", (q) => q.eq("ownerId", ownerId).eq("collectorUnread", true))
        .order("desc")
        .take(MAX_MY_REQUESTS + 1);
      found = unread.filter((r) => kinds.includes(r.kind));
    } else {
      const state = args.show === "open" ? "open" : "closed";
      for (const kind of kinds) {
        found.push(
          ...(await ctx.db
            .query("requests")
            .withIndex("by_owner_kind_state_activity", (q) =>
              q.eq("ownerId", ownerId).eq("kind", kind).eq("state", state),
            )
            .order("desc")
            .take(MAX_MY_REQUESTS + 1)),
        );
      }
    }
    found.sort((a, b) => b.activityAt - a.activityAt);
    const rows = [];
    for (const r of found.slice(0, MAX_MY_REQUESTS)) rows.push(collectorRowOf(r, await awaitingOf(ctx, r)));
    const chips: RequestChip[] = [];
    for (const chip of REQUEST_CHIPS) {
      for (const kind of kindsOfChip(chip.id)) {
        const any = await ctx.db
          .query("requests")
          .withIndex("by_owner_kind_state_activity", (q) => q.eq("ownerId", ownerId).eq("kind", kind))
          .first();
        if (any) {
          chips.push(chip.id);
          break;
        }
      }
    }
    return { rows, more: found.length > MAX_MY_REQUESTS, chips };
  },
});

/** One of the caller's requests with its thread (the newest `MAX_THREAD_READ` messages, oldest first). Null for a foreign, malformed or gone id. */
export const thread = query({
  args: { id: v.string() },
  returns: v.union(
    v.object({ request: collectorRequestValidator, messages: v.array(requestMessageValidator), truncated: v.boolean() }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const request = await ownRequest(ctx, ownerId, args.id);
    if (!request) return null;
    const { messages, truncated } = await threadOf(ctx, request._id);
    return { request: collectorRequestOf(request, await awaitingOf(ctx, request)), messages, truncated };
  },
});

/** Reply on one of the caller's threads. A reply on a closed request reopens it. */
export const reply = mutation({
  args: { id: v.string(), body: v.string() },
  returns: v.object({ reopened: v.boolean() }),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const request = await ownRequest(ctx, ownerId, args.id);
    if (!request) refuse(REQUEST_ERRORS.notFound, REQUEST_COPY.notYours);
    const body = cleanBody(args.body);
    if (body === undefined) refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.bodyEmpty);
    const { reopened } = await postMessage(ctx, { id: request._id, by: { side: "collector" }, body });
    return { reopened };
  },
});

/** Close one of the caller's open requests. */
export const close = mutation({
  args: { id: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const request = await ownRequest(ctx, ownerId, args.id);
    if (!request) refuse(REQUEST_ERRORS.notFound, REQUEST_COPY.notYours);
    await closeRequest(ctx, { id: request._id, by: { side: "collector" } });
    return null;
  },
});

/** The caller has opened the thread: clear its unread flag. Idempotent; a foreign or gone id is a no-op. */
export const markRead = mutation({
  args: { id: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const request = await ownRequest(ctx, ownerId, args.id);
    if (request && request.collectorUnread) await ctx.db.patch(request._id, { collectorUnread: false });
    return null;
  },
});

/** How many of the caller's requests have a crew message they have not opened, to `UNREAD_BADGE_CAP`. `more`: past it ("99+"). */
export const counts = query({
  args: {},
  returns: v.object({ unread: v.number(), more: v.boolean() }),
  handler: async (ctx) => {
    const ownerId = await requireSignedIn(ctx);
    const rows = await ctx.db
      .query("requests")
      .withIndex("by_owner_collector_unread", (q) => q.eq("ownerId", ownerId).eq("collectorUnread", true))
      .take(UNREAD_BADGE_CAP + 1);
    return { unread: Math.min(rows.length, UNREAD_BADGE_CAP), more: rows.length > UNREAD_BADGE_CAP };
  },
});

// ── Crew ───────────────────────────────────────────────────────────────────

/**
 * The crew's list. `open`: every open request (one `kind` chip or all), those
 * with a collector message the crew has not opened first, then oldest first;
 * sync rows say how many other collectors have the set open too (counted among
 * the rows read, to the group cap). `closed`: one `resolution`, or every one
 * the kind chip's kinds can close with, newest decided first (a close with no
 * resolution, a collector's, is not listed), `limit` rows (default 50, at most
 * 500; each read is bounded by `limit + 1`). `open` returns at most
 * `MAX_CREW_QUEUE`; `more`: there are others. No collector ids.
 */
export const queue = query({
  args: {
    view: v.union(v.literal("open"), v.literal("closed")),
    kind: v.optional(chipValidator),
    resolution: v.optional(requestResolutionValidator),
    /** Closed view only: how many resolved rows to return (default 50, clamped to 1..500). */
    limit: v.optional(v.number()),
  },
  returns: v.object({ rows: v.array(adminRowValidator), more: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const kinds: RequestKind[] = args.kind ? kindsOfChip(args.kind) : REQUEST_KIND_LIST;
    if (args.view === "closed") {
      const asked = Number.isNaN(args.limit) ? undefined : args.limit;
      const limit = Math.min(CLOSED_QUEUE_MAX, Math.max(1, Math.floor(asked ?? CLOSED_QUEUE_PAGE)));
      // One resolution, or (none given) every one each kind can close with: one bounded read per kind and resolution.
      const found: RequestDoc[] = [];
      for (const kind of kinds) {
        const resolutions = args.resolution === undefined ? REQUEST_KINDS[kind].resolutions : [args.resolution];
        for (const resolution of resolutions) {
          if (!kindAllows(kind, resolution)) continue;
          found.push(
            ...(await ctx.db
              .query("requests")
              .withIndex("by_kind_state_resolution_closed", (q) =>
                q.eq("kind", kind).eq("state", "closed").eq("resolution", resolution),
              )
              .order("desc")
              .take(limit + 1)),
          );
        }
      }
      found.sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
      const rows = [];
      for (const r of found.slice(0, limit)) rows.push(adminRowOf(r, undefined, undefined, await hasPhotosOf(ctx, r)));
      return { rows, more: found.length > limit };
    }
    const unread = (
      await ctx.db
        .query("requests")
        .withIndex("by_crew_unread", (q) => q.eq("crewUnread", true))
        .take(MAX_CREW_QUEUE + 1)
    ).filter((r) => r.state === "open" && kinds.includes(r.kind));
    const open: RequestDoc[] = [];
    for (const kind of kinds) {
      open.push(
        ...(await ctx.db
          .query("requests")
          .withIndex("by_kind_state_opened", (q) => q.eq("kind", kind).eq("state", "open"))
          .take(MAX_CREW_QUEUE + 1)),
      );
    }
    open.sort((a, b) => a.openedAt - b.openedAt);
    unread.sort((a, b) => a.openedAt - b.openedAt);
    const seen = new Set<Id<"requests">>();
    const merged: RequestDoc[] = [];
    for (const r of [...unread, ...open]) {
      if (seen.has(r._id)) continue;
      seen.add(r._id);
      merged.push(r);
    }
    const inGroup = new Map<string, number>();
    for (const r of merged) if (r.kind === "sync") inGroup.set(groupKeyOf(r), (inGroup.get(groupKeyOf(r)) ?? 0) + 1);
    const rows = [];
    for (const r of merged.slice(0, MAX_CREW_QUEUE)) {
      rows.push(
        adminRowOf(
          r,
          r.kind === "sync" ? Math.min((inGroup.get(groupKeyOf(r)) ?? 1) - 1, SYNC_REPORT_GROUP_COUNT_CAP) : undefined,
          await latestNoteOf(ctx, r),
          await hasPhotosOf(ctx, r),
        ),
      );
    }
    return { rows, more: merged.length > MAX_CREW_QUEUE };
  },
});

/** One request in full with its thread, for the crew. Null for a bad or gone id. */
export const crewThread = query({
  args: { id: v.string() },
  returns: v.union(
    v.object({
      request: adminRequestValidator,
      messages: v.array(requestMessageValidator),
      truncated: v.boolean(),
      /** Sync only: other collectors with this set open too, counted to the group cap. */
      alsoReportedBy: v.number(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const id = ctx.db.normalizeId("requests", args.id);
    const request = id ? await ctx.db.get(id) : null;
    if (!request) return null;
    const { messages, truncated } = await threadOf(ctx, request._id);
    let alsoReportedBy = 0;
    if (request.kind === "sync" && request.state === "open") {
      const group = await openSyncGroup(ctx, request.subject.variantId, request.subject.platform, SYNC_REPORT_GROUP_COUNT_CAP + 1);
      alsoReportedBy = Math.min(group.filter((r) => r._id !== request._id).length, SYNC_REPORT_GROUP_COUNT_CAP);
    }
    return { request, messages, truncated, alsoReportedBy };
  },
});

/** The open sync requests a group action settles: the request itself plus every other collector's open one on the set. */
async function groupOf(ctx: ReadCtx, request: SyncRequest): Promise<SyncRequest[]> {
  const group = await openSyncGroup(ctx, request.subject.variantId, request.subject.platform, MAX_REQUEST_GROUP + 1);
  if (group.length > MAX_REQUEST_GROUP) refuse(REQUEST_ERRORS.limit, REQUEST_COPY.groupTooBig);
  return [request, ...group.filter((r) => r._id !== request._id)];
}

/** Reply on one thread. `alsoGroup` (sync only) sends the same words to every other open request on the set. */
export const crewReply = mutation({
  args: { id: v.string(), body: v.string(), alsoGroup: v.optional(v.boolean()) },
  returns: v.object({ sent: v.number() }),
  handler: async (ctx, args) => {
    const adminId = await requireAdmin(ctx);
    const id = ctx.db.normalizeId("requests", args.id);
    const request = id ? await ctx.db.get(id) : null;
    if (!request) refuse(REQUEST_ERRORS.notFound, REQUEST_COPY.gone);
    const body = cleanBody(args.body);
    if (body === undefined) refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.bodyEmpty);
    const targets: RequestDoc[] =
      args.alsoGroup === true && request.kind === "sync" && request.state === "open" ? await groupOf(ctx, request) : [request];
    for (const target of targets) {
      await postMessage(ctx, { id: target._id, by: { side: "crew", authorId: adminId }, body });
    }
    return { sent: targets.length };
  },
});

/**
 * Close one request, and with it (sync) every open request on the same set and
 * platform, whoever sent it: the fix is to NB's shared catalog. Only the
 * resolutions the kind's registry lists as thread closes are taken here (a
 * card or set request is decided in its review). Not a bug needs a note: the
 * collector reads it. `fixed` is Mark fixed (`awaitingSync`).
 */
export const crewClose = mutation({
  args: { id: v.string(), resolution: requestResolutionValidator, body: v.optional(v.string()) },
  returns: v.object({ closed: v.number() }),
  handler: async (ctx, args) => {
    const adminId = await requireAdmin(ctx);
    const id = ctx.db.normalizeId("requests", args.id);
    const request = id ? await ctx.db.get(id) : null;
    if (!request) refuse(REQUEST_ERRORS.notFound, REQUEST_COPY.gone);
    if (request.state === "closed") refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.alreadyClosed);
    const info = REQUEST_KINDS[request.kind];
    if (info.threadResolutions.length === 0) refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.notClosable);
    if (!info.threadResolutions.includes(args.resolution)) refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.wrongResolution);
    const body = cleanBody(args.body);
    if (info.noteRequired.includes(args.resolution) && body === undefined) {
      refuse(REQUEST_ERRORS.invalid, REQUEST_COPY.noteRequired);
    }
    const targets: RequestDoc[] = request.kind === "sync" ? await groupOf(ctx, request) : [request];
    for (const target of targets) {
      await closeRequest(ctx, {
        id: target._id,
        by: { side: "crew", authorId: adminId },
        resolution: args.resolution,
        ...(body !== undefined ? { body } : {}),
      });
    }
    return { closed: targets.length };
  },
});

/** The crew has opened the thread. Idempotent. */
export const crewMarkRead = mutation({
  args: { id: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const id = ctx.db.normalizeId("requests", args.id);
    const request = id ? await ctx.db.get(id) : null;
    if (request && request.crewUnread) await ctx.db.patch(request._id, { crewUnread: false });
    return null;
  },
});

/**
 * How many requests are open, every kind: the set Collector Requests' Waiting
 * lists, counted for the admin nav's pink bubble. One shared budget across the
 * kinds (`UNREAD_BADGE_CAP + 1` rows in all, each read takes what is left and
 * the loop stops once past the cap), so it stays small; `more`: past the cap.
 */
export const crewOpenCounts = query({
  args: {},
  returns: v.object({ open: v.number(), more: v.boolean() }),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    let total = 0;
    for (const kind of REQUEST_KIND_LIST) {
      if (total > UNREAD_BADGE_CAP) break;
      const rows = await ctx.db
        .query("requests")
        .withIndex("by_kind_state_opened", (q) => q.eq("kind", kind).eq("state", "open"))
        .take(UNREAD_BADGE_CAP + 1 - total);
      total += rows.length;
    }
    return { open: Math.min(total, UNREAD_BADGE_CAP), more: total > UNREAD_BADGE_CAP };
  },
});

/** How many requests have a collector message the crew has not opened, to `UNREAD_BADGE_CAP`. */
export const crewCounts = query({
  args: {},
  returns: v.object({ unread: v.number(), more: v.boolean() }),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const rows = await ctx.db
      .query("requests")
      .withIndex("by_crew_unread", (q) => q.eq("crewUnread", true))
      .take(UNREAD_BADGE_CAP + 1);
    return { unread: Math.min(rows.length, UNREAD_BADGE_CAP), more: rows.length > UNREAD_BADGE_CAP };
  },
});
