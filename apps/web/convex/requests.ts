/**
 * NEO-720 — the request engine: one thread per request, for every kind.
 *
 * STUB (signatures committed first so the kind modules, screens and tests can
 * build against them). Bodies are filled in the next commit.
 */

import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import {
  listingPlatformValidator,
  requestEventValidator,
  requestKindValidator,
  requestResolutionValidator,
  requestSideValidator,
  requestStateValidator,
  syncRequestDetailValidator,
  syncRequestSubjectValidator,
  cardRequestDetailValidator,
  cardRequestSubjectValidator,
  setRequestDetailValidator,
  setRequestSubjectValidator,
  syncResolutionValidator,
  catalogResolutionValidator,
  syncRequestValidator,
  cardRequestValidator,
  setRequestValidator,
} from "./schema";
import type { RequestAwaiting, RequestKind, RequestResolution, RequestSide } from "../lib/requests/types";

function notBuilt(): never {
  throw new ConvexError({ code: "NOT_BUILT", message: "NEO-720 stub" });
}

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
    };

/** Who is acting on a thread. The crew carries the admin's id (server only: never to a collector). */
export type RequestActor = { side: "collector" } | { side: "crew"; authorId: string };

// ── Engine internals (called by the kind modules; never public) ────────────

/** Trimmed body, or undefined for blank. Refuses one past `MAX_REQUEST_BODY` ("Keep it under 2,000 characters."). */
export function cleanBody(_raw: string | undefined): string | undefined {
  return notBuilt();
}

/**
 * Opens a request: one row, open, no messages, both sides read. `note`, when
 * given, becomes the first collector message through `postMessage` (so the
 * body cap, the hourly cap and the crew's unread flag apply). The caller owns
 * its own open-count caps and its snapshot (`label`, `subject`, `detail`).
 */
export async function createRequest(_ctx: MutationCtx, _input: NewRequest): Promise<Id<"requests">> {
  return notBuilt();
}

/**
 * The ONLY writer of `requestMessages`. Inserts the message, bumps
 * `messageCount`, `lastMessageFrom`, `activityAt` and `crewMessageAt`, sets the
 * OTHER side's unread flag when the message has a body, reopens a closed
 * request (event "reopened") when a body or reopen is posted on it, and calls
 * `requestNotifications.afterMessage` for a body. `event: "closed"` applies the
 * close in the same patch (`closeRequest` is the checked way in).
 */
export async function postMessage(
  _ctx: MutationCtx,
  _args: {
    id: Id<"requests">;
    by: RequestActor;
    body?: string;
    event?: "closed" | "reopened";
    /** With event "closed" only. */
    resolution?: RequestResolution;
  },
): Promise<{ messageId: Id<"requestMessages">; reopened: boolean }> {
  return notBuilt();
}

/**
 * Closes one open request. A crew close carries a `resolution` the kind
 * allows (and a `body` when the registry says it needs a note); a collector
 * close carries none. Mark fixed (`fixed` on a sync request) sets
 * `awaitingSync`. Posts the close as one message. Refuses an already closed
 * request. Does NOT settle the rest of a group: `crewClose` does that.
 */
export async function closeRequest(
  _ctx: MutationCtx,
  _args: { id: Id<"requests">; by: RequestActor; resolution?: RequestResolution; body?: string },
): Promise<void> {
  return notBuilt();
}

/**
 * Reopens a closed request with a message that has no body (a re-report that
 * has no note). A reply with a body reopens through `postMessage` already.
 * A request that is open is left alone.
 */
export async function reopen(_ctx: MutationCtx, _args: { id: Id<"requests">; by: RequestActor }): Promise<boolean> {
  return notBuilt();
}

/**
 * The drain's one-shot: after a CLEAN finish of (owner, variant, platform)
 * (`finishVariant`, outcome ok, record written), clear `awaitingSync` on the
 * owner's Mark-fixed request there when the run started after the fix and
 * none of its cards is still held back (or it names no cards, a failed-sync
 * report). TOTAL: bounded reads, literal patches, never throws.
 */
export async function settleAwaitingRequests(
  _ctx: MutationCtx,
  _args: { ownerId: string; variantId: Id<"selectorOptions">; platform: "bsc" | "ebay" },
): Promise<void> {
  return notBuilt();
}

/** The owner's request on (variant, platform): the open one, else the newest closed one (by `openedAt`). */
export async function newestSyncRequestOf(
  _ctx: Pick<QueryCtx, "db">,
  _ownerId: string,
  _variantId: Id<"selectorOptions">,
  _platform: "bsc" | "ebay",
): Promise<Extract<RequestDoc, { kind: "sync" }> | null> {
  return notBuilt();
}

/** Every collector's open sync request on (variant, platform), at most `cap`. */
export async function openSyncGroup(
  _ctx: Pick<QueryCtx, "db">,
  _variantId: Id<"selectorOptions">,
  _platform: "bsc" | "ebay",
  _cap: number,
): Promise<Extract<RequestDoc, { kind: "sync" }>[]> {
  return notBuilt();
}

/** Where a Mark-fixed request stands, live from the owner's sync record; undefined when it is not awaiting. */
export async function awaitingOf(
  _ctx: Pick<QueryCtx, "db">,
  _request: RequestDoc,
): Promise<RequestAwaiting | undefined> {
  return notBuilt();
}

/**
 * A `privateCards.requestId` / `privateSets.requestId` as a `requests` id,
 * whichever table it still names (PR1 only; PR2 deletes this). A legacy id the
 * backfill has not moved yet refuses "That request is being moved. Try again
 * in a minute."
 */
export async function resolveRequestId(
  _ctx: Pick<QueryCtx, "db">,
  _raw: Id<"cardRequests"> | Id<"requests">,
): Promise<Id<"requests">> {
  return notBuilt();
}

// ── Validators ─────────────────────────────────────────────────────────────

const awaitingValidator = v.union(v.literal("syncToSee"), v.literal("stillHeld"));
const chipValidator = v.union(v.literal("listings"), v.literal("catalog"));
const showValidator = v.union(v.literal("newReply"), v.literal("open"), v.literal("closed"));
const subjectValidator = v.union(syncRequestSubjectValidator, cardRequestSubjectValidator, setRequestSubjectValidator);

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
});

/** The whole stored request, for the crew's thread (`ownerId` and `closedById` included). */
export const adminRequestValidator = v.union(
  v.object({ _id: v.id("requests"), _creationTime: v.number(), ...syncRequestValidator.fields }),
  v.object({ _id: v.id("requests"), _creationTime: v.number(), ...cardRequestValidator.fields }),
  v.object({ _id: v.id("requests"), _creationTime: v.number(), ...setRequestValidator.fields }),
);

// ── Collector ──────────────────────────────────────────────────────────────

/** The caller's requests: `show` picks the status chip, `kind` an optional kind chip. Newest activity first. */
export const mine = query({
  args: { show: showValidator, kind: v.optional(chipValidator) },
  returns: v.object({ rows: v.array(collectorRowValidator), more: v.boolean(), chips: v.array(chipValidator) }),
  handler: async () => notBuilt(),
});

/** One of the caller's requests with its thread (the newest `MAX_THREAD_READ` messages, oldest first). Null for a foreign, malformed or gone id. */
export const thread = query({
  args: { id: v.string() },
  returns: v.union(
    v.object({ request: collectorRequestValidator, messages: v.array(requestMessageValidator), truncated: v.boolean() }),
    v.null(),
  ),
  handler: async () => notBuilt(),
});

/** Reply on one of the caller's threads. A reply on a closed request reopens it. */
export const reply = mutation({
  args: { id: v.string(), body: v.string() },
  returns: v.object({ reopened: v.boolean() }),
  handler: async () => notBuilt(),
});

/** Close one of the caller's open requests. */
export const close = mutation({
  args: { id: v.string() },
  returns: v.null(),
  handler: async () => notBuilt(),
});

/** The caller has opened the thread: clear its unread flag. Idempotent; a foreign or gone id is a no-op. */
export const markRead = mutation({
  args: { id: v.string() },
  returns: v.null(),
  handler: async () => notBuilt(),
});

/** How many of the caller's requests have a crew message they have not opened, to `UNREAD_BADGE_CAP`. `more`: past it ("99+"). */
export const counts = query({
  args: {},
  returns: v.object({ unread: v.number(), more: v.boolean() }),
  handler: async () => notBuilt(),
});

// ── Crew ───────────────────────────────────────────────────────────────────

/** The crew's list. `open`: every open request (one `kind` chip or all), unread first. `closed`: one resolution, newest first. */
export const queue = query({
  args: {
    view: v.union(v.literal("open"), v.literal("closed")),
    kind: v.optional(chipValidator),
    resolution: v.optional(requestResolutionValidator),
  },
  returns: v.object({ rows: v.array(adminRowValidator), more: v.boolean() }),
  handler: async () => notBuilt(),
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
  handler: async () => notBuilt(),
});

/** Reply on one thread. `alsoGroup` (sync only) sends the same words to every other open request on the set. */
export const crewReply = mutation({
  args: { id: v.string(), body: v.string(), alsoGroup: v.optional(v.boolean()) },
  returns: v.object({ sent: v.number() }),
  handler: async () => notBuilt(),
});

/** Close one request, and with it (sync) every open request on the same set and platform. */
export const crewClose = mutation({
  args: { id: v.string(), resolution: requestResolutionValidator, body: v.optional(v.string()) },
  returns: v.object({ closed: v.number() }),
  handler: async () => notBuilt(),
});

/** The crew has opened the thread. Idempotent. */
export const crewMarkRead = mutation({
  args: { id: v.string() },
  returns: v.null(),
  handler: async () => notBuilt(),
});

/** How many requests have a collector message the crew has not opened, to `UNREAD_BADGE_CAP`. */
export const crewCounts = query({
  args: {},
  returns: v.object({ unread: v.number(), more: v.boolean() }),
  handler: async () => notBuilt(),
});

export type _Unused = [RequestKind, RequestSide, typeof listingPlatformValidator, typeof requestKindValidator];
