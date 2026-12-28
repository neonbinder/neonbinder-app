/**
 * NEO-749 — a collector's MySlabs seller connection and the settings
 * NeonBinder lists with there. The counterpart of `ebayConnect.ts`.
 *
 * MySlabs signs in by API key, never by password or consent page: the seller
 * copies ONE key from https://www.myslabs.com/api/v2/keys (NB never fetches it
 * itself) and pastes it into `saveKey`, which hands it straight to the browser
 * service (`credentials.connectMyslabs`). The browser service proves it with
 * MySlabs and keeps it in Secret Manager. Convex holds no key, secret or
 * bearer: only the has-credentials flag, the account key (sha256 of the client
 * id; the one-owner-per-account key), the three settings and the owner's
 * webhook token. Nothing here returns or logs the pasted key.
 *
 * Connected = listing (NEO-370 Revision 5). Settings, each optional with its
 * default applied here (`lib/myslabsSettings`): a $10 minimum price, offers on,
 * one shipping amount of $0, a minimum offer of 70% of the price. A settings save re-queues the owner's listed boxes
 * so every live slab picks the change up.
 *
 * The owner's webhook URL (`<convex site url>/webhooks/myslabs/<token>`) is
 * what the seller pastes into MySlabs. The token is minted on the first
 * connect, kept by a replace of the key, cleared by Disconnect, and shown to
 * the owner only (`connectionState`). The route itself is `http.ts`.
 */
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import { action, internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireSignedIn } from "./auth";
import { isPlatformPaused } from "./marketplacePause";
import { kickListingDrain, listingStateOf, pushesCounts, stopListingForSite } from "./listingOutbox";
import { platformSettings } from "./listingSync";
import { refuseMinimumTakeDown } from "./listingTakeDown";
import { takeDownArg } from "./lib/takeDownArg";
import { dropMyslabsHold, hasMyslabsHold } from "./lib/myslabsHold";
import { myslabsConfig, myslabsConfigured } from "./lib/myslabsEnv";
import { waitForMyslabsDrainToStandDown } from "./lib/myslabsDrainWait";
import {
  isValidMyslabsCents,
  isValidMyslabsPercent,
  myslabsSettingsOf,
  myslabsWebhookUrl,
  newMyslabsWebhookToken,
} from "./lib/myslabsSettings";
import type { MyslabsConnectError } from "./credentials";

// ── Copy (NB voice; the web shows these sentences as they are) ─────────────

const NOT_CONFIGURED = "MySlabs isn't hooked up on this NeonBinder yet.";
const PAUSED = "MySlabs is on pause for now. Check back soon.";
const CONNECT_ERRORS: Record<MyslabsConnectError, string> = {
  busy: "NeonBinder is already working on your MySlabs hookup. Give it a sec and try again.",
  notConfigured: NOT_CONFIGURED,
  keyNotAccepted: "MySlabs didn't accept that key. Copy it again from your MySlabs API keys page and paste it here.",
  accountSwitch: "That key is for a different MySlabs account. Disconnect first, then connect the new one.",
  notSeller: "That key works, but MySlabs says the account isn't an approved seller yet.",
  unavailable: "MySlabs isn't answering right now. Try again in a bit.",
  serviceNotReady: "NeonBinder's MySlabs hookup is still warming up. Try again in a few minutes.",
  badRequest: "That doesn't look like a MySlabs key. Copy the whole key from MySlabs and paste it again.",
  internal: "Something hiccuped on our side. Try again in a bit.",
};
/** `setMinimum` refused an amount that is not whole cents, zero or more. */
export const MYSLABS_MINIMUM_REFUSED = "Enter a minimum price of $0 or more.";
/** `setShipping` refused an amount that is not whole cents, zero or more. */
export const MYSLABS_SHIPPING_REFUSED = "Enter a shipping amount of $0 or more.";
/** `setMinimumOffer` refused a percent that is not a whole number from 1 to 100. */
export const MYSLABS_MINIMUM_OFFER_REFUSED = "Enter a minimum offer from 1% to 100%.";

/** Link rows one page of Disconnect's walks reads. */
const PURGE_PAGE = 200;
/** The longest pasted key the browser service reads; refused here first so a paste is never echoed back by a bigger error. */
const MAX_PASTED_KEY_LENGTH = 1024;
/** `accountKey` as the browser service sends it: sha256, lower-case hex. */
const ACCOUNT_KEY_RE = /^[0-9a-f]{64}$/;

const errorResult = v.object({ ok: v.literal(false), error: v.string() });
type Fail = { ok: false; error: string };

async function settingsOf(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
): Promise<Doc<"myslabsSellerSettings"> | null> {
  return await ctx.db
    .query("myslabsSellerSettings")
    .withIndex("by_owner", (q) => q.eq("ownerId", ownerId))
    .unique();
}

/** Get-or-create the owner's settings row, then patch it. */
async function patchSettings(
  ctx: MutationCtx,
  ownerId: string,
  patch: Partial<Omit<Doc<"myslabsSellerSettings">, "_id" | "_creationTime" | "ownerId">>,
): Promise<void> {
  const now = Date.now();
  const row = await settingsOf(ctx, ownerId);
  if (row) await ctx.db.patch(row._id, { ...patch, lastUpdated: now });
  else await ctx.db.insert("myslabsSellerSettings", { ownerId, ...patch, lastUpdated: now });
}

/**
 * The settings changed: every card the owner has in listed boxes is queued
 * again for MySlabs (the walk a saved sign-in starts, whose last page kicks the
 * drain), so live slabs pick up the new minimum, offers or shipping. Not
 * listing: nothing to do.
 */
async function settingsChanged(ctx: MutationCtx, ownerId: string): Promise<void> {
  const state = await listingStateOf(ctx, ownerId, "myslabs");
  if (!state || !pushesCounts(state)) return;
  if (state.listingStartedAt !== undefined) {
    await ctx.scheduler.runAfter(0, internal.listingSync.startListingWalk, {
      ownerId,
      platform: "myslabs",
      startedAt: state.listingStartedAt,
    });
  } else {
    await kickListingDrain(ctx, ownerId, "myslabs");
  }
}

// ── Connection state ───────────────────────────────────────────────────────

/**
 * Where the signed-in collector stands with MySlabs. Small and subscribable
 * (one profile, one state, one settings row). `webhookUrl` is the owner's own,
 * with their secret token in it: it is built only here, for the caller's own
 * row, and no other function returns it.
 */
export const connectionState = query({
  args: {},
  returns: v.object({
    configured: v.boolean(),
    paused: v.boolean(),
    connected: v.boolean(),
    needsReauth: v.boolean(),
    /** Another NeonBinder account already lists from this MySlabs seller account (one owner per account). */
    sellerConflict: v.boolean(),
    settings: v.object({
      /** Whole cents; default 1000 ($10). */
      minimumCents: v.number(),
      /** Default true. */
      allowOffers: v.boolean(),
      /** Whole cents, one amount on every slab; default 0. */
      shippingCents: v.number(),
      /** Whole percent of a slab's price, 1 to 100; default 70. Sent as the slab's minimum offer when offers are on. */
      minimumOfferPercent: v.number(),
    }),
    /** True on a test deployment wired to the fake MySlabs. */
    testMode: v.boolean(),
    webhookUrl: v.union(v.string(), v.null()),
  }),
  handler: async (ctx) => {
    const ownerId = await requireSignedIn(ctx);
    const config = myslabsConfig();
    const row = await settingsOf(ctx, ownerId);
    const platform = await platformSettings(ctx, ownerId, "myslabs");
    return {
      configured: config !== null,
      paused: platform.paused,
      connected: platform.connected,
      needsReauth: platform.needsReauth,
      sellerConflict: platform.sellerConflict,
      settings: myslabsSettingsOf(row),
      testMode: config?.environment === "fake",
      webhookUrl: row?.webhookToken ? myslabsWebhookUrl(process.env.CONVEX_SITE_URL, row.webhookToken) : null,
    };
  },
});

// ── Settings ───────────────────────────────────────────────────────────────

/**
 * The lowest price NeonBinder lists a card at on MySlabs, whole cents (default
 * $10). A card priced below it is not listed (one summary line on Sync status).
 * Re-queues. Unchanged: nothing written, nothing queued.
 */
export const setMinimum = mutation({
  args: {
    cents: v.number(),
    /**
     * NEO-973: `myslabs` once the collector has confirmed that live listings
     * under the new minimum come down; else raising it over any is refused,
     * `LISTING_COMES_DOWN` (`listingTakeDown.refuseMinimumTakeDown`).
     */
    takeDown: takeDownArg,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    if (!isValidMyslabsCents(args.cents)) throw new ConvexError(MYSLABS_MINIMUM_REFUSED);
    const row = await settingsOf(ctx, ownerId);
    const current = myslabsSettingsOf(row).minimumCents;
    if (current === args.cents) return null;
    await refuseMinimumTakeDown(ctx, ownerId, current, args.cents, args.takeDown);
    await patchSettings(ctx, ownerId, { minimumCents: args.cents });
    await settingsChanged(ctx, ownerId);
    return null;
  },
});

/** Turns offers on or off for every MySlabs slab NB makes for the collector (default on). Re-queues; unchanged: nothing. */
export const setOffers = mutation({
  args: { on: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    const row = await settingsOf(ctx, ownerId);
    if (myslabsSettingsOf(row).allowOffers === args.on) return null;
    await patchSettings(ctx, ownerId, { allowOffers: args.on });
    await settingsChanged(ctx, ownerId);
    return null;
  },
});

/** The one shipping amount NB puts on every MySlabs slab, whole cents (default $0). Re-queues; unchanged: nothing. */
export const setShipping = mutation({
  args: { cents: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    if (!isValidMyslabsCents(args.cents)) throw new ConvexError(MYSLABS_SHIPPING_REFUSED);
    const row = await settingsOf(ctx, ownerId);
    if (myslabsSettingsOf(row).shippingCents === args.cents) return null;
    await patchSettings(ctx, ownerId, { shippingCents: args.cents });
    await settingsChanged(ctx, ownerId);
    return null;
  },
});

/**
 * The lowest offer NB lets MySlabs take on every slab, a whole percent of the
 * slab's price, 1 to 100 (default 70). Re-queues. Unchanged: nothing written,
 * nothing queued.
 */
export const setMinimumOffer = mutation({
  args: { percent: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ownerId = await requireSignedIn(ctx);
    if (!isValidMyslabsPercent(args.percent)) throw new ConvexError(MYSLABS_MINIMUM_OFFER_REFUSED);
    const row = await settingsOf(ctx, ownerId);
    if (myslabsSettingsOf(row).minimumOfferPercent === args.percent) return null;
    await patchSettings(ctx, ownerId, { minimumOfferPercent: args.percent });
    await settingsChanged(ctx, ownerId);
    return null;
  },
});

// ── Connect ────────────────────────────────────────────────────────────────

/**
 * True when NB still has a slab out for the owner on MySlabs: a link row
 * `live`, `posting` (a POST that may have landed) or `pending` (a payment in
 * progress). Disconnect keeps the live and pending ones.
 */
async function hasHeldMyslabsLinks(ctx: Pick<QueryCtx, "db">, ownerId: string): Promise<boolean> {
  for (const status of ["live", "posting", "pending"] as const) {
    const row = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_status", (q) => q.eq("ownerId", ownerId).eq("status", status))
      .first();
    if (row !== null) return true;
  }
  return false;
}

/**
 * Before a connect reaches the browser service: the MySlabs account it must
 * stay on, or null when any account may connect. NB's link rows hold slab ids
 * on the account the profile names, so while any are held a replaced key must
 * come back as that same account (the service refuses a different one with
 * `409 account_switch` BEFORE it overwrites the stored key).
 */
export const connectGuard = internalQuery({
  args: { ownerId: v.string() },
  returns: v.object({ expectAccountKey: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", args.ownerId))
      .first();
    const known = profile?.marketplaceAccountIds?.myslabsAccountKey;
    if (known === undefined || !ACCOUNT_KEY_RE.test(known)) return { expectAccountKey: null };
    return { expectAccountKey: (await hasHeldMyslabsLinks(ctx, args.ownerId)) ? known : null };
  },
});

/**
 * `credentials.connectMyslabs`, after the service stored a session: checks
 * the account and only then records it, in one transaction. A DIFFERENT
 * account than the one the profile names, while slabs are held, is refused
 * writing nothing (`accountSwitch`; the service's own check normally stops it
 * first). Otherwise it puts the seller's account key on the profile
 * (`marketplaceAccountIds.myslabsAccountKey`, the one-owner-per-account key
 * the listing setup checks next) and the connection's bookkeeping on the
 * settings row. The webhook token is minted here the first time and kept by
 * every later connect (a replaced key keeps the URL the seller already pasted
 * into MySlabs). Settings stay as they were. `staleLinks`: link rows are
 * left (the live and pending ones a Disconnect keeps) from a different account
 * the listing state last bound, and the profile names no account (a Disconnect
 * cleared it) or already names this one (an earlier connect's purge stopped
 * short); the caller clears them, since their slab ids mean nothing on this
 * account. It reports them again until the purge has finished and listing has
 * started on this account, so a later connect finishes a cut-short purge.
 */
export const recordMyslabsConnection = internalMutation({
  args: { ownerId: v.string(), accountKey: v.string() },
  returns: v.union(
    v.object({ kind: v.literal("accountSwitch") }),
    v.object({ kind: v.literal("recorded"), staleLinks: v.boolean() }),
  ),
  handler: async (ctx, args) => {
    if (!ACCOUNT_KEY_RE.test(args.accountKey)) throw new Error("MySlabs account key has an unexpected shape");
    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", args.ownerId))
      .first();
    const known = profile?.marketplaceAccountIds?.myslabsAccountKey;
    if (known !== undefined && known !== args.accountKey && (await hasHeldMyslabsLinks(ctx, args.ownerId))) {
      return { kind: "accountSwitch" as const };
    }
    const anyLink = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_card_key", (q) => q.eq("ownerId", args.ownerId))
      .first();
    const state = await listingStateOf(ctx, args.ownerId, "myslabs");
    // The profile names no account (a Disconnect cleared it) or already names
    // this one (an earlier connect recorded it but its purge stopped short):
    // either way rows left from another account the listing state last bound
    // are still stale. The state keeps that account until listing starts on
    // this one, which a connect does only once the purge has finished.
    const staleLinks =
      (known === undefined || known === args.accountKey) &&
      anyLink !== null &&
      state?.platformAccountId !== undefined &&
      state.platformAccountId !== args.accountKey;
    const accounts = { ...(profile?.marketplaceAccountIds ?? {}), myslabsAccountKey: args.accountKey };
    if (profile) await ctx.db.patch(profile._id, { marketplaceAccountIds: accounts });
    else await ctx.db.insert("userProfiles", { userId: args.ownerId, marketplaceAccountIds: accounts });
    const row = await settingsOf(ctx, args.ownerId);
    await patchSettings(ctx, args.ownerId, {
      connectedAt: Date.now(),
      webhookToken: row?.webhookToken ?? newMyslabsWebhookToken(),
    });
    return { kind: "recorded" as const, staleLinks };
  },
});

/**
 * A connect's first step: the drain stands still while the key is replaced.
 * Only the listing stamp moves (`listingStartedAt` cleared, so a run in flight
 * stands down at its next write and no new one claims); the queue, the
 * dormant state and the links stay exactly as they were. Returns the stamp it
 * took (`null`: listing was not on, nothing held) for `releaseMyslabsDrain`.
 */
export const holdMyslabsDrain = internalMutation({
  args: { ownerId: v.string() },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, args) => {
    const state = await listingStateOf(ctx, args.ownerId, "myslabs");
    if (!state || !pushesCounts(state) || state.listingStartedAt === undefined) return null;
    await ctx.db.patch(state._id, { listingStartedAt: undefined, drainRequested: undefined, lastUpdated: Date.now() });
    return state.listingStartedAt;
  },
});

/**
 * Puts back what `holdMyslabsDrain` took (`startedAt`, its answer) and runs
 * the drain for whatever waited. Only while the row is still as the hold left
 * it (no stamp, not dormant): a Disconnect or a fresh save that landed since
 * owns the state and this does nothing.
 */
export const releaseMyslabsDrain = internalMutation({
  args: { ownerId: v.string(), startedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await listingStateOf(ctx, args.ownerId, "myslabs");
    if (!state || state.listingStartedAt !== undefined || state.dormant !== undefined) return null;
    await ctx.db.patch(state._id, { listingStartedAt: args.startedAt, lastUpdated: Date.now() });
    await kickListingDrain(ctx, args.ownerId, "myslabs");
    return null;
  },
});

/** Runs the owner's MySlabs drain now (a reconnect after a refused key leaves a queue that waited). */
export const kickMyslabsDrain = internalMutation({
  args: { ownerId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await kickListingDrain(ctx, args.ownerId, "myslabs");
    return null;
  },
});

/**
 * The seller pasted their MySlabs key: has the browser service prove and store
 * it, records the connection and starts listing. Pressing it again with a new
 * key replaces the old one (Replace key) and keeps the webhook URL. The pasted
 * key goes to the browser service and nowhere else.
 */
export const saveKey = action({
  args: { key: v.string() },
  returns: v.union(v.object({ ok: v.literal(true) }), errorResult),
  handler: async (ctx, args): Promise<{ ok: true } | Fail> => {
    const ownerId = await requireSignedIn(ctx);
    if (!myslabsConfigured()) return { ok: false, error: NOT_CONFIGURED };
    if (isPlatformPaused("myslabs")) return { ok: false, error: PAUSED };
    const pasted = args.key.trim();
    if (pasted.length === 0 || pasted.length > MAX_PASTED_KEY_LENGTH) {
      return { ok: false, error: CONNECT_ERRORS.badRequest };
    }
    const result = await ctx.runAction(internal.credentials.connectMyslabs, {
      userId: ownerId,
      key: pasted,
      listing: "save",
    });
    if (!result.ok) return { ok: false, error: CONNECT_ERRORS[result.error] };
    await ctx.runMutation(internal.myslabsConnect.kickMyslabsDrain, { ownerId });
    return { ok: true };
  },
});

// ── Disconnect ─────────────────────────────────────────────────────────────

/** One page of the owner's LIVE MySlabs slabs (link id and slab id), for Disconnect to take down. */
export const liveMyslabsLinksPage = internalQuery({
  args: { ownerId: v.string(), cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    slabs: v.array(v.object({ linkId: v.id("myslabsListingLinks"), slabId: v.string() })),
    cursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_card_key", (q) => q.eq("ownerId", args.ownerId))
      .paginate({ numItems: PURGE_PAGE, cursor: args.cursor });
    const slabs: Array<{ linkId: (typeof page.page)[number]["_id"]; slabId: string }> = [];
    for (const row of page.page) {
      if (row.status === "live" && row.slabId) slabs.push({ linkId: row._id, slabId: row.slabId });
    }
    return { slabs, cursor: page.continueCursor, isDone: page.isDone };
  },
});

/** Disconnect's first step: listing on MySlabs stops (the queue cleared, a running drain stands down at its next write). */
export const stopMyslabsListing = internalMutation({
  args: { ownerId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await stopListingForSite(ctx, args.ownerId, "myslabs");
    return null;
  },
});

/** Whether a drain run still holds the owner's MySlabs lease (Disconnect waits for it to stand down). */
export const myslabsDrainRunning = internalQuery({
  args: { ownerId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const state = await listingStateOf(ctx, args.ownerId, "myslabs");
    return state?.drainLeaseToken !== undefined && (state.drainLeaseExpiresAt ?? 0) > Date.now();
  },
});

/**
 * Marks link rows ended after Disconnect took their slabs down on MySlabs (the
 * drain's own delete writes the same status). Only the owner's own rows, and
 * only ones still `live`.
 */
export const markMyslabsLinksEnded = internalMutation({
  args: { ownerId: v.string(), linkIds: v.array(v.id("myslabsListingLinks")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    for (const linkId of args.linkIds.slice(0, PURGE_PAGE)) {
      const row = await ctx.db.get(linkId);
      if (!row || row.ownerId !== args.ownerId || row.status !== "live") continue;
      await ctx.db.patch(row._id, { status: "ended", stuck: undefined, lastUpdated: now });
    }
    return null;
  },
});

/** Drops the card's `mayBeListed` problem from the owner's MySlabs sync record for its set, when it carries one. */
async function dropHeldProblem(ctx: MutationCtx, ownerId: string, cardId: Id<"cardChecklist">, now: number): Promise<void> {
  const card = await ctx.db.get(cardId);
  if (!card) return;
  // `.take(2)`, not `.unique()`: a duplicate row must never fail a Disconnect, and
  // each row that carries the hold drops it.
  const syncs = await ctx.db
    .query("marketplaceListingSyncs")
    .withIndex("by_owner_variant_platform", (q) =>
      q.eq("ownerId", ownerId).eq("variantId", card.selectorOptionId).eq("platform", "myslabs"),
    )
    .take(2);
  for (const sync of syncs) {
    if (hasMyslabsHold(sync, cardId)) await dropMyslabsHold(ctx, sync, cardId, now);
  }
}

/**
 * One page of the owner's MySlabs link rows, deleted (Disconnect, after the
 * stored session is gone). A row still `live` (a slab MySlabs would not end) or
 * `pending` (a payment is in progress on it) is kept, so a reconnect to the
 * same account can manage it again; `keptLive` counts the live ones.
 */
export const purgeMyslabsLinksPage = internalMutation({
  args: {
    ownerId: v.string(),
    cursor: v.union(v.string(), v.null()),
    /** A connect to a different account after Disconnect: the kept live and pending rows go too (their slab ids mean nothing there). */
    dropHeld: v.optional(v.boolean()),
  },
  returns: v.object({ cursor: v.string(), isDone: v.boolean(), keptLive: v.number() }),
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_card_key", (q) => q.eq("ownerId", args.ownerId))
      .paginate({ numItems: PURGE_PAGE, cursor: args.cursor });
    let keptLive = 0;
    const now = Date.now();
    for (const row of page.page) {
      const gone = args.dropHeld === true || (row.status !== "live" && row.status !== "pending");
      if (!gone) {
        if (row.status === "live") keptLive += 1;
        continue;
      }
      await ctx.db.delete(row._id);
      // A `posting` link with no slab id is the lost-create hold's other half
      // (`releaseMyslabsPosting` needs both): with the link gone the card is
      // no longer held, so its `mayBeListed` problem leaves the sync record too.
      if (row.status === "posting" && row.slabId === undefined) await dropHeldProblem(ctx, args.ownerId, row.cardId, now);
    }
    return { cursor: page.continueCursor, isDone: page.isDone, keptLive };
  },
});

/**
 * Disconnect's bookkeeping, under the credential lock once the session is
 * gone: the account key leaves the profile and the webhook token and
 * connection stamp leave the settings row, so the old URL stops working. The
 * three settings stay: a reconnect finds the seller's choices as they left
 * them. The listing state keeps the account it last bound.
 */
export const forgetMyslabsConnection = internalMutation({
  args: { ownerId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await settingsOf(ctx, args.ownerId);
    if (row) {
      await ctx.db.patch(row._id, { webhookToken: undefined, connectedAt: undefined, lastUpdated: Date.now() });
    }
    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", args.ownerId))
      .first();
    if (profile?.marketplaceAccountIds?.myslabsAccountKey !== undefined) {
      const { myslabsAccountKey: _gone, ...rest } = profile.marketplaceAccountIds;
      await ctx.db.patch(profile._id, { marketplaceAccountIds: rest });
    }
    return null;
  },
});

/** The owner's live MySlabs slabs NB knows of (what a refused Disconnect reports as not ended). */
async function countLiveMyslabsLinks(ctx: Pick<ActionCtx, "runQuery">, ownerId: string): Promise<number> {
  let live = 0;
  for (let cursor: string | null = null; ; ) {
    const page: { slabs: Array<{ slabId: string }>; cursor: string; isDone: boolean } = await ctx.runQuery(
      internal.myslabsConnect.liveMyslabsLinksPage,
      { ownerId, cursor },
    );
    live += page.slabs.length;
    if (page.isDone) return live;
    cursor = page.cursor;
  }
}

/**
 * Disconnects MySlabs. Listing stops first (the queue cleared; a running drain
 * stands down at its next write, and Disconnect waits for it, up to a minute).
 * Then, under the credential lock so no drain or token refresh runs beside it
 * (`credentials.disconnectMyslabsAndWithdraw`): every live NB slab is taken
 * down on MySlabs and its link marked ended (best effort; otherwise MySlabs
 * keeps selling slabs NB no longer updates), THEN the stored key goes, the link
 * rows go except any still live, and the account key and webhook token go. The
 * settings stay. Sales history stays. `notEnded`: slabs NB could not take
 * down; the collector ends those on MySlabs.
 */
export const disconnect = action({
  args: {},
  returns: v.object({ ok: v.boolean(), notEnded: v.number() }),
  handler: async (ctx): Promise<{ ok: boolean; notEnded: number }> => {
    const ownerId = await requireSignedIn(ctx);
    const startedAt = Date.now();
    await ctx.runMutation(internal.myslabsConnect.stopMyslabsListing, { ownerId });
    const drainStoodDown = await waitForMyslabsDrainToStandDown(ctx, ownerId);
    // A drain still running could post a slab after the withdraw read the
    // links: touch nothing and let the collector press Disconnect again.
    const result = drainStoodDown
      ? await ctx.runAction(internal.credentials.disconnectMyslabsAndWithdraw, { userId: ownerId })
      : { ok: false, notEnded: await countLiveMyslabsLinks(ctx, ownerId) };
    console.log(
      JSON.stringify({
        msg: "myslabs_disconnect",
        platform: "myslabs",
        operation: "disconnect",
        ok: result.ok,
        drainStoodDown,
        notEnded: result.notEnded,
        durationMs: Date.now() - startedAt,
      }),
    );
    return result;
  },
});
