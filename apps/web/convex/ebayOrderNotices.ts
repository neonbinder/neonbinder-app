/**
 * NEO-1118 — eBay's ORDER_CONFIRMATION notice, and (NEO-1124) its
 * ITEM_MARKED_SHIPPED notice on the same route, destination and token. The
 * shipped one is taken only while shipped notices are on
 * (`lib/ebayEnv.ebayShippedNoticesOn`). Its fields are read from
 * `data.itemMarkedShipped` when that is an object (the wrapper seen on
 * production, 2026-12-31), else from `data` itself (eBay's published spec).
 * Its seller is their `publicUserId`, never the username; a notice about
 * something the seller bought names another seller and matches no one. A
 * shipped notice with no usable `publicUserId` is matched on `orderId`
 * instead: the owners whose stored eBay sales hold that order, looked for
 * among at most `ORDER_ID_PROFILES_READ` eBay profiles (no index leads with
 * the order id).
 *
 * The notice is only a CUE: when a genuine one arrives for a seller NB knows,
 * that seller's ordinary sales poll is asked to run now
 * (`listingSales.requestEbayNudge`). No sale is written from the payload and
 * nothing from it is stored; the 15-minute poll is unchanged and covers every
 * notice that is missed or dropped.
 *
 * `http.ts` routes `/webhooks/ebay/order-confirmation` here. It is its own
 * destination with its own verification token, apart from the Account
 * Deletion endpoint (`ebayConnect.ts`); what the two share is in
 * `lib/ebayNotice.ts`.
 *
 * POST, checked in this order (nothing is sent to the verifier until the
 * notice names a seller NB would act on):
 *   over 64 KB                                          413
 *   unreadable, another topic, or no usable seller id
 *     (a shipped one: nor a usable order id)            200, dropped
 *   a shipped notice while the switch is off            200, dropped
 *   eBay paused, or no owner matches                    200, dropped
 *   a check is already pending for the seller           200
 *   over 10 a minute for the seller, or 15 overall      200, dropped
 *   not configured                                      503
 *   signature header missing or oversized               412
 *   too long for the verifier                           200, dropped
 *   signature invalid / verifier unreachable /
 *     verification not configured                       412 / 500 / 503
 *   otherwise: the poll is asked for                    200
 * Logs carry the topic, outcome and duration: no seller, order or notice ids.
 * A notice with no usable seller id, or not read at all, also logs why
 * (`bad_json`, `no_data`, `unknown_topic`, `no_seller`) and its shape: key
 * names and JSON types, never a value.
 *
 * The overall limit holds its worst minute (a full bucket plus a minute's
 * refill) to 30 of the browser service's 60 webhook calls a minute, which
 * account-deletion checks share.
 *
 * Subscriptions: each seller is subscribed with their own token
 * (`ensureOrderNotices`), after Connect and by the daily cron
 * (`ensureAllOrderNotices`, also the one-off backfill). Nothing subscribes
 * without a destination id. No subscription id is stored. The shipped topic is
 * added only for a seller whose consent asked for its scope.
 */
import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { v } from "convex/values";
import { httpAction, internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { components, internal } from "./_generated/api";
import { isPlatformPaused } from "./marketplacePause";
import { listingCredentialOf, platformReachable } from "./listingOutbox";
import { ebayConfigured, ebayShippedNoticesOn } from "./lib/ebayEnv";
import { isRecord } from "./lib/ebayListing";
import {
  EBAY_ORDER_NOTICE_ROUTE,
  answerEbayChallenge,
  ebayOrderNoticeDestinationId,
  ebayOrderNoticeToken,
  ebaySiteEndpointUrl,
  ebaySignatureHeader,
  orderNoticeFitsVerifier,
  readEbayNoticeBody,
} from "./lib/ebayNotice";
import {
  EBAY_NOTIFICATION_ERRORS,
  EBAY_ORDER_NOTICE_TOPIC,
  EBAY_SHIPPED_NOTICE_TOPIC,
  createSubscription,
  deleteSubscription,
  enableSubscription,
  getSubscriptions,
  openEbaySellerSession,
  type EbayFailure,
  type EbayNoticeTopic,
  type EbaySellerSession,
  type EbaySubscriptionView,
} from "./adapters/ebaySeller";

/** Notices for one seller, and for everyone, that reach the verifier in a minute. */
export const ORDER_NOTICES_PER_SELLER_PER_MINUTE = 10;
export const ORDER_NOTICES_PER_MINUTE = 15;
/** NB owners one eBay account can match (seller conflicts are off on sandbox testing deployments). */
const MAX_NOTICE_OWNERS = 50;
const EBAY_USER_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const EBAY_ORDER_ID_RE = /^[A-Za-z0-9-]{1,64}$/;
/** eBay profiles searched for the owner of a shipped notice's order. */
export const ORDER_ID_PROFILES_READ = 100;
/** What the shape log takes from an unauthenticated body: a topic, and key names. */
const SENT_TOPIC_RE = /^[A-Z_]{1,64}$/;
const SHAPE_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
export const SHAPE_MAX_KEYS = 20;
/** Profiles one page of the daily subscription pass reads. */
export const ORDER_NOTICE_SELLERS_PER_PAGE = 100;
/** Spacing between the daily pass's per-seller calls, so it is not one burst. */
export const ORDER_NOTICE_STAGGER_MS = 2000;

const limiter = new RateLimiter(components.rateLimiter, {
  ebayOrderNoticeSeller: {
    kind: "token bucket",
    rate: ORDER_NOTICES_PER_SELLER_PER_MINUTE,
    period: MINUTE,
    capacity: ORDER_NOTICES_PER_SELLER_PER_MINUTE,
  },
  ebayOrderNoticeAll: {
    kind: "token bucket",
    rate: ORDER_NOTICES_PER_MINUTE,
    period: MINUTE,
    capacity: ORDER_NOTICES_PER_MINUTE,
  },
});

function endpointUrl(): string | null {
  return ebaySiteEndpointUrl(EBAY_ORDER_NOTICE_ROUTE);
}

/** GET: eBay's endpoint-validation challenge (sent when the destination is made). */
export const ebayOrderNoticeChallenge = httpAction(async (_ctx, req) => {
  return await answerEbayChallenge(req, ebayOrderNoticeToken(), endpointUrl());
});

type JsonType = "missing" | "null" | "boolean" | "number" | "string" | "array" | "object";
/** An object's key names and their types; `+unnamed` counts the keys left out. */
type ShapePart = JsonType | Record<string, JsonType | number>;
type NoticeShape = Record<"top" | "metadata" | "notification" | "data" | "itemMarkedShipped" | "user", ShapePart>;

/** Why NB could not take a seller from a notice, and what it was shaped like. */
type Diagnosis = { reason: "bad_json" | "no_data" | "unknown_topic" | "no_seller"; shape?: NoticeShape };

type ReadNotice =
  | { topic: EbayNoticeTopic; ebayUserId: string }
  | { topic: EbayNoticeTopic; orderId: string; diagnosis: Diagnosis }
  | { topic?: string; refused: Diagnosis };

function jsonType(value: unknown): JsonType {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  const type = typeof value;
  return type === "boolean" || type === "number" || type === "string" ? type : "object";
}

function shapePart(value: unknown): ShapePart {
  if (!isRecord(value)) return jsonType(value);
  const keys = Object.keys(value);
  const named = keys.filter((key) => SHAPE_KEY_RE.test(key)).slice(0, SHAPE_MAX_KEYS);
  const part: [string, JsonType | number][] = named.map((key) => [key, jsonType(value[key])]);
  if (keys.length > named.length) part.push(["+unnamed", keys.length - named.length]);
  return Object.fromEntries(part);
}

/**
 * The topic of a notice NB takes and the seller it names. An order notice
 * names them at `notification.data.user.userId`. A shipped one names them at
 * `publicUserId`, or failing that by its `orderId`, both read from
 * `notification.data.itemMarkedShipped` when that is an object, else from
 * `notification.data`. A username is never read.
 */
function readNotice(raw: string): ReadNotice {
  let body: unknown = null;
  try {
    body = JSON.parse(raw);
  } catch {
    return { refused: { reason: "bad_json" } };
  }
  const metadata = isRecord(body) ? body.metadata : undefined;
  const notification = isRecord(body) ? body.notification : undefined;
  const data = isRecord(notification) ? notification.data : undefined;
  const sent = isRecord(metadata) ? metadata.topic : undefined;
  const topic = sent === EBAY_ORDER_NOTICE_TOPIC || sent === EBAY_SHIPPED_NOTICE_TOPIC ? sent : null;
  const diagnosis = (reason: Diagnosis["reason"]): Diagnosis => ({
    reason,
    shape: {
      top: shapePart(body),
      metadata: shapePart(metadata),
      notification: shapePart(notification),
      data: shapePart(data),
      itemMarkedShipped: shapePart(isRecord(data) ? data.itemMarkedShipped : undefined),
      user: shapePart(isRecord(data) ? data.user : undefined),
    },
  });
  const sentTopic = topic ?? (typeof sent === "string" && SENT_TOPIC_RE.test(sent) ? sent : "other");
  const refused = (reason: Diagnosis["reason"]): ReadNotice => ({ topic: sentTopic, refused: diagnosis(reason) });

  if (!isRecord(data)) return refused("no_data");
  if (topic === null) return refused("unknown_topic");
  const shipped = isRecord(data.itemMarkedShipped) ? data.itemMarkedShipped : data;
  const named =
    topic === EBAY_SHIPPED_NOTICE_TOPIC ? shipped.publicUserId : isRecord(data.user) ? data.user.userId : undefined;
  if (typeof named === "string" && EBAY_USER_ID_RE.test(named)) return { topic, ebayUserId: named };
  const { orderId } = shipped;
  if (topic === EBAY_SHIPPED_NOTICE_TOPIC && typeof orderId === "string" && EBAY_ORDER_ID_RE.test(orderId)) {
    return { topic, orderId, diagnosis: diagnosis("no_seller") };
  }
  return refused("no_seller");
}

/** Warn, never error: a flood of forged notices must not page anyone. */
function logNotice(outcome: string, startedAt: number, topic: string | undefined, diagnosis?: Diagnosis): void {
  const log = outcome === "unavailable" || outcome === "not_configured" ? console.warn : console.log;
  log(
    JSON.stringify({
      msg: "ebay_order_notice",
      platform: "ebay",
      operation: "notice",
      ...(topic !== undefined ? { topic } : {}),
      outcome,
      ...diagnosis,
      durationMs: Date.now() - startedAt,
    }),
  );
}

/** POST: a seller has a new order, or one was marked shipped. See the file header for the order of the checks. */
export const ebayOrderNotice = httpAction(async (ctx, req) => {
  const startedAt = Date.now();
  let topic: string | undefined;
  let diagnosis: Diagnosis | undefined;
  const answer = (status: number, outcome: string): Response => {
    logNotice(outcome, startedAt, topic, diagnosis);
    return new Response(null, { status });
  };

  const raw = await readEbayNoticeBody(req);
  if (raw === null) return answer(413, "too_large");
  const notice = readNotice(raw);
  topic = notice.topic;
  if ("refused" in notice) {
    diagnosis = notice.refused;
    return answer(200, "not_an_order");
  }
  if ("diagnosis" in notice) diagnosis = notice.diagnosis;
  if (topic === EBAY_SHIPPED_NOTICE_TOPIC && !ebayShippedNoticesOn()) return answer(200, "switched_off");
  if (isPlatformPaused("ebay")) return answer(200, "paused");
  const owners: string[] =
    "orderId" in notice
      ? await ctx.runQuery(internal.ebayOrderNotices.ownersForShippedOrder, { orderId: notice.orderId })
      : await ctx.runQuery(internal.ebayOrderNotices.ownersForOrderNotice, { ebayUserId: notice.ebayUserId });
  if (owners.length === 0) return answer(200, "no_owner");

  let allPending = true;
  for (const ownerId of owners) {
    allPending = await ctx.runQuery(internal.listingSales.ebayNudgePending, { ownerId, now: Date.now() });
    if (!allPending) break;
  }
  if (allPending) return answer(200, "pending");

  // Keyed by NB's own user id: nothing from the notice is stored.
  const seller = await limiter.limit(ctx, "ebayOrderNoticeSeller", { key: owners[0] });
  if (!seller.ok) return answer(200, "rate_limited");
  const everyone = await limiter.limit(ctx, "ebayOrderNoticeAll");
  if (!everyone.ok) return answer(200, "rate_limited");

  if (!ebayOrderNoticeToken() || !ebayConfigured()) return answer(503, "not_configured");
  const signatureHeader = ebaySignatureHeader(req);
  if (signatureHeader === null) return answer(412, "invalid");
  // Too big for the verifier: not a failure eBay should see. The 15-minute
  // poll reads the order.
  if (!orderNoticeFitsVerifier(signatureHeader, raw)) return answer(200, "too_long");
  const verdict: "valid" | "invalid" | "unavailable" | "notConfigured" = await ctx.runAction(
    internal.credentials.verifyEbayNotification,
    { signatureHeader, body: raw, allowFake: true },
  );
  if (verdict === "invalid") return answer(412, "invalid");
  if (verdict === "notConfigured") return answer(503, "not_configured");
  if (verdict !== "valid") return answer(500, "unavailable");

  for (const ownerId of owners) {
    await ctx.runMutation(internal.listingSales.requestEbayNudge, { ownerId });
  }
  return answer(200, "accepted");
});

/** The NB owners whose profile names this eBay seller account (connected now). */
export const ownersForOrderNotice = internalQuery({
  args: { ebayUserId: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const profiles = await ctx.db
      .query("userProfiles")
      .withIndex("by_ebay_user", (q) => q.eq("marketplaceAccountIds.ebayUserId", args.ebayUserId))
      .take(MAX_NOTICE_OWNERS);
    return [...new Set(profiles.map((profile) => profile.userId))];
  },
});

/**
 * The NB owners (connected now) whose stored eBay sales hold this order, among
 * the first `ORDER_ID_PROFILES_READ` eBay profiles. One beyond the cap is left
 * to the 15-minute poll.
 */
export const ownersForShippedOrder = internalQuery({
  args: { orderId: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const profiles = await ctx.db
      .query("userProfiles")
      .withIndex("by_ebay_user", (q) => q.gt("marketplaceAccountIds.ebayUserId", ""))
      .take(ORDER_ID_PROFILES_READ);
    const owners: string[] = [];
    for (const userId of new Set(profiles.map((profile) => profile.userId))) {
      const sale = await ctx.db
        .query("marketplaceSales")
        .withIndex("by_owner_platform_order", (q) =>
          q.eq("ownerId", userId).eq("platform", "ebay").eq("orderId", args.orderId),
        )
        .first();
      if (sale) owners.push(userId);
      if (owners.length >= MAX_NOTICE_OWNERS) break;
    }
    return owners;
  },
});

// ── Subscriptions ──────────────────────────────────────────────────────────

const outcomeValidator = v.union(
  v.literal("subscribed"),
  v.literal("enabled"),
  v.literal("already"),
  v.literal("needs_consent"),
  v.literal("destination_disabled"),
  v.literal("no_session"),
  v.literal("not_configured"),
  v.literal("failed"),
);
type SubscriptionOutcome = typeof outcomeValidator.type;

function refusalOutcome(failure: EbayFailure): SubscriptionOutcome {
  if (failure.errorIds?.includes(EBAY_NOTIFICATION_ERRORS.destinationDisabled)) return "destination_disabled";
  if (failure.httpStatus === 403 || failure.errorIds?.includes(EBAY_NOTIFICATION_ERRORS.notAuthorized)) {
    return "needs_consent";
  }
  return "failed";
}

/**
 * Makes sure this seller's order notices are on: lists their subscriptions
 * with their own token, then creates one or enables a disabled one. One that
 * names another destination is deleted and created again for NB's. Safe to
 * run again. A seller whose consent does not cover the topic (`needs_consent`)
 * stays on the 15-minute poll.
 *
 * NEO-1124: after that, the same for the shipped topic, only while shipped
 * notices are on and the seller's consent is stamped. The answer is always the
 * order topic's; whatever happens to the shipped one is only logged.
 */
export const ensureOrderNotices = internalAction({
  args: { ownerId: v.string() },
  returns: outcomeValidator,
  handler: async (ctx, args): Promise<SubscriptionOutcome> => {
    const startedAt = Date.now();
    const done = (outcome: SubscriptionOutcome): SubscriptionOutcome =>
      logSubscription(EBAY_ORDER_NOTICE_TOPIC, outcome, startedAt);
    const destinationId = ebayOrderNoticeDestinationId();
    if (destinationId === null) return done("not_configured");
    const opened = await openEbaySellerSession(ctx, args.ownerId);
    if (!opened.ok) return done("no_session");
    const session = opened.value;
    const listed = await getSubscriptions(ctx, session);
    if (!listed.ok) return done(refusalOutcome(listed.failure));
    const outcome = done(await ensureTopic(ctx, session, destinationId, EBAY_ORDER_NOTICE_TOPIC, listed.value));
    await ensureShippedTopic(ctx, args.ownerId, session, destinationId, listed.value);
    return outcome;
  },
});

function logSubscription(topic: EbayNoticeTopic, outcome: SubscriptionOutcome, startedAt: number): SubscriptionOutcome {
  // A disabled destination stops every seller's notices: that one is an error.
  const log = outcome === "destination_disabled" ? console.error : console.log;
  log(
    JSON.stringify({
      msg: "ebay_order_subscription",
      platform: "ebay",
      operation: "ensureOrderNotices",
      topic,
      outcome,
      durationMs: Date.now() - startedAt,
    }),
  );
  return outcome;
}

/** One topic: leave it, enable it, replace one for another destination, or create it. */
async function ensureTopic(
  ctx: Pick<ActionCtx, "runAction">,
  session: EbaySellerSession,
  destinationId: string,
  topic: EbayNoticeTopic,
  subscriptions: EbaySubscriptionView[],
): Promise<SubscriptionOutcome> {
  const existing = subscriptions.find((s) => s.topicId === topic);
  if (existing) {
    if (existing.destinationId === null || existing.destinationId === destinationId) {
      if (existing.status === "ENABLED") return "already";
      const enabled = await enableSubscription(ctx, session, existing.subscriptionId);
      return enabled.ok ? "enabled" : refusalOutcome(enabled.failure);
    }
    const dropped = await deleteSubscription(ctx, session, existing.subscriptionId);
    if (!dropped.ok) return refusalOutcome(dropped.failure);
  }
  const created = await createSubscription(ctx, session, destinationId, topic);
  if (created.ok) return "subscribed";
  if (created.failure.errorIds?.includes(EBAY_NOTIFICATION_ERRORS.subscriptionExists)) return "already";
  return refusalOutcome(created.failure);
}

/**
 * NEO-1124: the shipped topic, for a stamped seller while the switch is on.
 * Never throws, and its session never renews the token (`reauthAttempted`),
 * so nothing here can mark the seller as needing to sign in again.
 */
async function ensureShippedTopic(
  ctx: Pick<ActionCtx, "runAction" | "runQuery">,
  ownerId: string,
  session: EbaySellerSession,
  destinationId: string,
  subscriptions: EbaySubscriptionView[],
): Promise<void> {
  if (!ebayShippedNoticesOn()) return;
  const startedAt = Date.now();
  try {
    const stamped: boolean = await ctx.runQuery(internal.ebayOrderNotices.hasShippedConsent, { ownerId });
    if (!stamped) return;
    const shipped: EbaySellerSession = { ...session, reauthAttempted: true, reauth: undefined };
    const outcome = await ensureTopic(ctx, shipped, destinationId, EBAY_SHIPPED_NOTICE_TOPIC, subscriptions);
    logSubscription(EBAY_SHIPPED_NOTICE_TOPIC, outcome, startedAt);
  } catch {
    logSubscription(EBAY_SHIPPED_NOTICE_TOPIC, "failed", startedAt);
  }
}

/** Whether the owner's eBay connection was granted the shipping scope. */
export const hasShippedConsent = internalQuery({
  args: { ownerId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const settings = await ctx.db
      .query("ebaySellerSettings")
      .withIndex("by_owner", (q) => q.eq("ownerId", args.ownerId))
      .unique();
    return settings?.shippedConsent !== undefined;
  },
});

/**
 * The daily pass (`crons.ts`): `ensureOrderNotices` for every connected eBay
 * seller, a page of profiles at a time, staggered. Does nothing without a
 * destination id, while eBay is paused or not wired here, and skips a seller
 * whose sign-in needs renewing. The one-off backfill is the same function:
 * `npx convex run ebayOrderNotices:ensureAllOrderNotices`.
 */
export const ensureAllOrderNotices = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({ scheduled: v.number(), isDone: v.boolean() }),
  handler: async (ctx, args) => {
    if (ebayOrderNoticeDestinationId() === null || !platformReachable("ebay")) {
      return { scheduled: 0, isDone: true };
    }
    // Every profile naming an eBay seller account (an absent id sorts below any string).
    const page = await ctx.db
      .query("userProfiles")
      .withIndex("by_ebay_user", (q) => q.gt("marketplaceAccountIds.ebayUserId", ""))
      .paginate({ numItems: ORDER_NOTICE_SELLERS_PER_PAGE, cursor: args.cursor ?? null });
    let scheduled = 0;
    for (const profile of page.page) {
      const credential = await listingCredentialOf(ctx, profile.userId, "ebay");
      if (!credential.hasCredentials || credential.needsReauth) continue;
      await ctx.scheduler.runAfter(scheduled * ORDER_NOTICE_STAGGER_MS, internal.ebayOrderNotices.ensureOrderNotices, {
        ownerId: profile.userId,
      });
      scheduled += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(
        scheduled * ORDER_NOTICE_STAGGER_MS,
        internal.ebayOrderNotices.ensureAllOrderNotices,
        { cursor: page.continueCursor },
      );
    }
    return { scheduled, isDone: page.isDone };
  },
});
