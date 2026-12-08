/**
 * NEO-749 — the MySlabs webhook: `POST /webhooks/myslabs/<43-char token>`.
 *
 * MySlabs posts one of three events (SOLD_PAYMENT_PENDING, PAYMENT_COMPLETE,
 * NON_PAYMENT) to the URL the owner pasted into their MySlabs account. The
 * requests are UNSIGNED and NEVER retried, and the payload carries the buyer's
 * name, email and address. So this endpoint is only a HINT:
 *
 *  1. The path must be exactly `/webhooks/myslabs/<token>` (`pathPrefix`
 *     matches deeper paths and an empty final segment too) with a well-shaped
 *     token, and the declared body size is capped (413), all BEFORE any
 *     database read; then the token names the owner
 *     (`myslabsSellerSettings.by_webhook_token`); no match is a 404.
 *  2. The actual body size is capped (413) before parsing.
 *  3. Only `event_type` (one of the three) and `slab.id` are read from the
 *     body. Everything else, the buyer's PII included, is dropped on the
 *     spot: the body is never stored, never logged, never passed on.
 *  4. A slab id that is not one of THIS owner's NB links is ignored (200).
 *  5. The answer is 200 and one `checkSlab` is scheduled: it re-reads the
 *     slab from MySlabs with the owner's own token and runs the poll's own
 *     record-and-apply (`listingSales.recordAndApplyMyslabsSlab`). A forged
 *     post can therefore only make NB re-read a slab MySlabs itself describes.
 *     Posts for one link are debounced (`checkRequestedAt`).
 *
 * Everything unrecognised answers 200 (MySlabs never retries, so a status
 * carries no information for it); only a bad token or an oversize body is not.
 */
import { httpAction, internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import { kickListingDrain } from "./listingOutbox";
import { recordAndApplyMyslabsSlab } from "./listingSales";
import { getSlab, isMyslabsSlabId, openMyslabsSellerSession } from "./adapters/myslabsSeller";
import { MYSLABS_WEBHOOK_TOKEN_RE } from "./lib/myslabsSettings";
import { isMyslabsWebhookEvent } from "./lib/myslabsSales";

/** MySlabs' payload is a few KB; more than this is refused unread. */
export const MYSLABS_WEBHOOK_MAX_BODY_BYTES = 64 * 1024;

/**
 * Posts for one link inside this window share one check: the check runs this
 * long after the first post, so it reads the slab after every post in the
 * window (a pending event and the payment right behind it).
 */
export const MYSLABS_CHECK_DEBOUNCE_MS = 2000;

const WEBHOOK_PATH_PREFIX = "/webhooks/myslabs/";

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The owner a webhook token names, or null (also null when two rows claim one token). */
export const ownerOfToken = internalQuery({
  args: { token: v.string() },
  returns: v.union(v.object({ ownerId: v.string() }), v.null()),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("myslabsSellerSettings")
      .withIndex("by_webhook_token", (q) => q.eq("webhookToken", args.token))
      .take(2);
    return rows.length === 1 ? { ownerId: rows[0].ownerId } : null;
  },
});

/**
 * Asks for a re-read of one of the owner's slabs: finds the link holding that
 * slab id (exactly one, else ignored), debounces per link, schedules the check.
 * Shared by the webhook and by the drain's crash re-check.
 */
export const requestCheck = internalMutation({
  args: { ownerId: v.string(), slabId: v.string() },
  returns: v.union(v.literal("scheduled"), v.literal("debounced"), v.literal("unknown")),
  handler: async (ctx, args) => {
    if (!isMyslabsSlabId(args.slabId)) return "unknown";
    const links = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_slab", (q) => q.eq("ownerId", args.ownerId).eq("slabId", args.slabId))
      .take(2);
    if (links.length !== 1) return "unknown";
    const link = links[0];
    const now = Date.now();
    // `checkRequestedAt` is when the scheduled check will run: a post before then is covered by it.
    if (link.checkRequestedAt !== undefined && now < link.checkRequestedAt) return "debounced";
    await ctx.db.patch(link._id, { checkRequestedAt: now + MYSLABS_CHECK_DEBOUNCE_MS });
    await ctx.scheduler.runAfter(MYSLABS_CHECK_DEBOUNCE_MS, internal.myslabsWebhook.checkSlab, {
      ownerId: args.ownerId,
      slabId: args.slabId,
    });
    return "scheduled";
  },
});

/** Runs the owner's drain when sale changes queued work (a sale lowers copies and re-queues the card). */
export const kickDrainAfterCheck = internalMutation({
  args: { ownerId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await kickListingDrain(ctx, args.ownerId, "myslabs");
    return null;
  },
});

/**
 * Re-reads one slab with the owner's token and runs the poll's record-and-apply
 * on it. Safe to run twice and to race the poll (the apply is once-only).
 * Nothing about the buyer is read, so nothing is logged or stored.
 */
export const checkSlab = internalAction({
  args: { ownerId: v.string(), slabId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const startedAt = Date.now();
    const log = (outcome: string): null => {
      console.log(
        JSON.stringify({ msg: "myslabs_slab_check", platform: "myslabs", operation: "checkSlab", outcome, durationMs: Date.now() - startedAt }),
      );
      return null;
    };
    const opened = await openMyslabsSellerSession(ctx, args.ownerId);
    if (!opened.ok) return log(opened.failure.kind);
    const read = await getSlab(ctx, opened.value, args.slabId);
    if (!read.ok) return log(read.failure.kind);
    if (read.value === null) return log("gone");
    const r = await recordAndApplyMyslabsSlab(ctx, args.ownerId, read.value);
    if (r.kind === "stored") await ctx.runMutation(internal.myslabsWebhook.kickDrainAfterCheck, { ownerId: args.ownerId });
    return log(r.kind);
  },
});

/** What the body may name: the event and the slab, nothing else is read. */
function hintOf(raw: string): { slabId: string } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const body = parsed as { event_type?: unknown; slab?: unknown };
  if (!isMyslabsWebhookEvent(body.event_type)) return null;
  const slab = body.slab;
  if (typeof slab !== "object" || slab === null) return null;
  const id = (slab as { id?: unknown }).id;
  const text = typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? String(id) : typeof id === "string" ? id : null;
  return text !== null && isMyslabsSlabId(text) ? { slabId: text } : null;
}

export const handleMyslabsWebhook = httpAction(async (ctx, req) => {
  // Exactly /webhooks/myslabs/<token>: a path with more segments (or none) is
  // not the URL NB handed out, whatever its last segment is.
  const pathname = new URL(req.url).pathname;
  const token = pathname.startsWith(WEBHOOK_PATH_PREFIX) ? pathname.slice(WEBHOOK_PATH_PREFIX.length) : "";
  if (!MYSLABS_WEBHOOK_TOKEN_RE.test(token)) return json(404, { error: "not_found" });

  // The declared size is checked before the owner lookup: an oversize post to
  // a well-shaped path costs no database read.
  const tooLarge = () => json(413, { error: "payload_too_large" });
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MYSLABS_WEBHOOK_MAX_BODY_BYTES) return tooLarge();

  const owner = await ctx.runQuery(internal.myslabsWebhook.ownerOfToken, { token });
  if (!owner) return json(404, { error: "not_found" });

  const raw = await req.text();
  if (new TextEncoder().encode(raw).length > MYSLABS_WEBHOOK_MAX_BODY_BYTES) return tooLarge();

  const hint = hintOf(raw);
  if (hint === null) return json(200, { ignored: true });
  const outcome = await ctx.runMutation(internal.myslabsWebhook.requestCheck, { ownerId: owner.ownerId, slabId: hint.slabId });
  // No body, no token, no slab id in the log: only that a post arrived and what NB did with it.
  console.log(JSON.stringify({ msg: "myslabs_webhook", platform: "myslabs", operation: "webhook", outcome }));
  return json(200, { ok: true });
});
