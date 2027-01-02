// Per-user state reset for E2E test isolation.
//
// Problem: NEW_PROFILE_TEST_EMAIL_<worker> and TEST_EMAIL_<worker> resolve to
// fixed Clerk users that are reused across CI runs. After a test successfully
// saves profile data, the next run starts from the *previous* run's values
// (under the retired Maestro suite, whose `inputText` appended rather than
// replaced, that produced concatenated garbage).
//
// Fix: a test signs the user in, then calls `resetMyTestState` to wipe that
// user's own per-user state (and, NEO-552, their fake BSC namespace) before
// the assertions run.
//
// Security posture — why this is safe as a *public* function:
// - It is scoped to the CALLER: it deletes only rows owned by
//   getCurrentUserId(ctx). A signed-in user can only wipe their own data, never
//   anyone else's. There is no clerkUserId argument to spoof.
// - It is gated by the presence of the TESTING_RESET_SECRET env var on the
//   Convex deployment. That var is set on dev + preview deployments only;
//   production has no value, so the mutation throws there and real users'
//   profiles can never be deleted. (We check presence, not the value — it's
//   purely an on/off flag here. The value is never sent to the client, so it
//   can't leak through the bundle or the test runner's artifacts.)
// - Deletes are strictly scoped to the three per-user tables via the by_user
//   index. No bulk-wipe paths, no cross-user reach.

import {
  mutation,
  action,
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { api, internal } from "./_generated/api";
import { v } from "convex/values";
import { getCurrentUserId, requireAdmin } from "./auth";
import { bscGateKey, BSC_GATE_DEPLOYMENT_KEY } from "./lib/bscGateKey";
import { convexSlugOf, fakeBscNamespaceFor, fakeBscPrefixFor, fakeBscUserTag } from "./lib/fakeBscNamespace";
import { CLERK_USER_ID_RE, placeholderJobPrefix } from "./lib/placeholderObjects";
import {
  intakeRecordingFilePrefix,
  intakeRecordingIdOf,
  intakeRecordingValidator,
  parseIntakeRecording,
  recordedReadResponse,
} from "./lib/intakeModels";
// NEO-287 — the operator switch. A paused marketplace is seeded as `skipped`,
// before any read of its stored credentials.
import { isPlatformPaused } from "./marketplacePause";
import { ebayConfig, ebayConfigured, ebayConsentScope, ebayShippedNoticesOn } from "./lib/ebayEnv";
import { EBAY_ORDER_NOTICE_ROUTE, ebaySiteEndpointUrl } from "./lib/ebayNotice";
import { myslabsConfig } from "./lib/myslabsEnv";
import { buildMyslabsSku, myslabsConditionOf, myslabsListingKey, myslabsSkuOwnerPart } from "./lib/myslabsListing";
import { deleteSlab, openMyslabsSellerSession } from "./adapters/myslabsSeller";
import type { Doc, Id } from "./_generated/dataModel";
import { dropOwnerPhotos } from "./copyPhotos";
import { deleteCatalogPhotoRows, dropUserSuggestions, type CatalogPhotoRow } from "./lib/catalogPhotoRows";
import { SHARED_PHOTO_SOURCES } from "./schema";
import { syncStockReference } from "./stockReferences";
import {
  BOX_ROWS,
  addOne,
  applyCopyChanges,
  defaultConditionOf,
  getOrCreateMain,
  changeOf,
  counted,
  placeFields,
  placeOfCopyCard,
  resolveHome,
  type CountChange,
} from "./collection";
import { bornBuilt, moveSections } from "./collectionBoxSections";
import { ListingGate } from "./listingGate";
import {
  intakePhotoFailureValidator,
  listingPlatformValidator,
  listingProblemReasonValidator,
  saleShipmentValidator,
} from "./schema";
import { readTrackingNumber } from "./lib/saleShipments";
import { DRAIN_LEASE_MS } from "./listingDrain";
import { settleAwaitingRequests } from "./requests";
import {
  LISTING_PLATFORMS,
  listingStateOf,
  listsAnywhere,
  listsOnMarketplaces,
  newToken,
  platformOnStatusScreens,
  pushesCounts,
} from "./listingOutbox";
import { VISIT_GAP_MS } from "./dashboard";
import { newScanPageToken } from "./shipmentTracking";
import type { ActionCtx } from "./_generated/server";
import {
  applySaleLinesCore,
  pollOwnerGuarded,
  projectEbayOrderForRecord,
  recordOrderCore,
  SALE_ITEMS_PER_APPLY,
  type ProjectedOrder,
} from "./listingSales";
import { eraOfVariant } from "./lib/eraOfVariant";
import { ebayLineTitle, projectEbayOrder } from "./lib/ebayListing";
import { getInventoryItem, openEbaySellerSession } from "./adapters/ebaySeller";
import { TEST_OUTBOX_SEQ, TEST_SALE_ORDER_PREFIX, TEST_SYNC_MARK } from "./lib/testSeedMarks";
import { EBAY_NO_SHIPPING_SERVICE_REFUSAL } from "../lib/marketplace/listing-copy";
import { bscConditionFor, type BscEra } from "./lib/bscConditions";
import { clearPriceGuidePage, PRICE_GUIDE_CLEAR_ROWS } from "./lib/priceGuideWrites";
import { buildListingSku } from "./lib/listingSku";
import { foldBscTargets, type ListingCopy } from "./lib/bscSheetPlan";
import { hasListingCondition } from "./lib/listingReadiness";
import { BSC_LISTED_BOUNDS, BSC_ORDER_BOUNDS, bscListedText } from "./lib/bscOrders";
import { CatalogReader } from "./lib/catalogView";
import { variantTypeKind } from "./variantRole";
import { slotIds } from "./platformSlots";
import { resolveBscTarget } from "./lib/bscHttp";
import { cancelQueuedBscTeamChecksFor } from "./bscTeamPool";
import { upsertSuggestion, type MlbSyncSuggestionDraft } from "./mlbSyncSuggestions";
import { managesTeamInSeason, overlappingPlayingStints } from "./lib/mlbSyncSuggestion";
import { sortTeamYears } from "../lib/players/team-tenure";
import {
  isCfbdAthleteId,
  isCfbdCoachId,
  isCfbdTeamId,
  isCflPlayerId,
  isCflTeamId,
  isEspnAthleteId,
  isEspnLeagueId,
  isEspnTeamId,
  isGsisId,
  isNflverseCoachKey,
  isNflverseTeamCode,
  isNhlCoachId,
  isNhlPlayerId,
  isNhlTeamId,
  isNpbPlayerId,
  isNpbTeamCode,
  seasonSpanOfSource,
  type PlayerSourceSlot,
} from "./lib/sourceSlots";
import {
  linkPlayerSourceId,
  playerIdsBySourceId,
  sourceIdsOfPlayer,
  unlinkPlayerSourceId,
} from "./lib/playerSourceIds";
import { findFootballSportId } from "./lib/footballSync/sportRow";
import { mergeLeagueSeasons } from "./lib/soccerSync/state";
import { MAX_MANAGING_STINT_LABEL_LENGTH } from "./setSportManagingStintLabel";
import { normalizePlayerName } from "./players";
import { normalizeTeamName } from "./teams";
import { findDefaultLeagueId, normalizeLeagueName } from "./leagues";
import { assertBirthDate } from "./lib/birthDate";
import { MIN_BIRTH_YEAR, maxBirthYear } from "../lib/players/career-years";
import { MAX_PARENT_CLUBS } from "./lib/parentClubs";
import { MAX_MINOR_LEAGUE_CLASSES, minorLeagueClassesValidator } from "./lib/leagueClass";

/**
 * What {@link seedMyTestLabelScans} hands back.
 *
 * Written out as a named type, and used to annotate both the handler and the
 * `ctx.runMutation` call in {@link seedMyTestCredentials}, purely to break a
 * TypeScript inference cycle: an action in this file calls an internal
 * mutation in this file, so `internal.testing.*` cannot be resolved while the
 * module's own exports are still being inferred. Explicit annotations cut the
 * cycle; without them tsc reports TS7022/TS7023 on both functions.
 */
type ScanFixtureResult = {
  purchaseId: Id<"labelPurchases">;
  scans: number;
  applied: boolean;
};

/** What {@link seedMyTestProblemLabels} hands back; named for the same inference-cycle reason as {@link ScanFixtureResult}. */
type ProblemScanFixtureResult = {
  purchaseIds: Id<"labelPurchases">[];
  applied: boolean;
};

// ─── NEO-552 — the fake BuySportsCards account of a test user ───────────────
//
// On a deployment wired to the fake BSC (`resolveBscTarget` is not "real",
// which needs `NEONBINDER_BSC_API_BASE` AND `TESTING_RESET_SECRET`:
// services/fake-bsc/CONTRACT.md, "App seams"), every test user signs in
// to the fake as `nb+<convexSlug>-<userTag>@fake.invalid`. The part between
// `nb+` and the `@`, `<convexSlug>-<userTag>`, is the user's namespace on the
// fake (CONTRACT.md, "Namespace"): their listings, photos, orders and faults
// live under it, so two deployments, or two users on one, never share state.
// The deployment's own namespaces all start with `<convexSlug>-`, which is
// what the scripted reset clears (`resetFakeBscForDeploymentFromCli`).
//
// The password is the fake's fixed sign-in password, not a secret: the fake
// is reachable only by our own service accounts (CONTRACT.md, "Who may call
// it"), and a real BSC account never signs in through these helpers.

/** The fake BSC's sign-in password (CONTRACT.md, "Accounts and per-run isolation"). */
export const FAKE_BSC_PASSWORD = "fake-bsc-password";

/**
 * Whether this deployment's BSC calls go to the fake rather than the real
 * site. A test deployment whose fake settings are unusable (`misconfigured`)
 * counts as fake: it must still seed the fake account and fail on the fake's
 * calls, never fall back to a real BSC account.
 */
export function fakeBscMode(env: Record<string, string | undefined> = process.env): boolean {
  return resolveBscTarget(env).mode !== "real";
}

// NEO-628: the namespace derivation lives in `lib/fakeBscNamespace.ts` (the BSC
// call gate keys on it too, and `bscSeller` -> `bscCallGate` must not import
// this module: `testing` reaches the listing drainer, which reaches `bscSeller`).
// Re-exported here, where its callers and tests have always imported it from.
export { convexSlugOf, fakeBscNamespaceFor, fakeBscPrefixFor, fakeBscUserTag };

/** The test user's fake BSC sign-in, `nb+<namespace>@fake.invalid`. */
export function fakeBscUsernameFor(userId: string, cloudUrl: string | undefined): string {
  return `nb+${fakeBscNamespaceFor(userId, cloudUrl)}@fake.invalid`;
}

/**
 * Every browser-service key this deployment's fake BSC sessions are stored
 * under starts with this: `buysportscards-credentials-fake-<convexSlug>-`.
 * Throws without a usable `CONVEX_CLOUD_URL`, like {@link fakeBscPrefixFor}.
 */
export function fakeBscCredentialKeyPrefixFor(cloudUrl: string | undefined): string {
  return `buysportscards-credentials-fake-${fakeBscPrefixFor(cloudUrl)}`;
}

/**
 * NEO-552 — the browser service's Secret Manager key for a test user's fake
 * BSC session: `buysportscards-credentials-fake-<convexSlug>-<clerkUserId>`.
 *
 * The bare key (`buysportscards-credentials-<clerkUserId>`) is per Clerk user,
 * and Secret Manager is one store per GCP project, so every deployment that
 * signs in the same test user would share one session and overwrite each
 * other's. Putting the deployment's slug in the key gives each deployment its
 * own. `credentials.credKey` is the only caller, and only in fake mode: a
 * deployment on the real BSC keeps the bare key byte for byte.
 *
 * The browser service treats the key as opaque under its `KEY_PATTERN`
 * (`^[a-z0-9]+-credentials-[a-zA-Z0-9_-]+$`): the slug is lowercase letters,
 * digits and hyphens, and a Clerk id is letters, digits and underscores.
 */
export function fakeBscCredentialKeyFor(userId: string, cloudUrl: string | undefined): string {
  return `${fakeBscCredentialKeyPrefixFor(cloudUrl)}${userId}`;
}

/**
 * The caller's namespace when this deployment is on the fake, else null. Only
 * ever derived from the verified Clerk subject, so a caller can reach no
 * namespace but their own.
 */
function fakeBscNamespaceOf(userId: string): string | null {
  return fakeBscMode() ? fakeBscNamespaceFor(userId, process.env.CONVEX_CLOUD_URL) : null;
}

/** What every `internal.fakeBsc` control action answers (it reports, never throws). */
type FakeBscControlResult = { ok: true; skipped: boolean } | { ok: false; status?: number; error: string };

/**
 * Throws unless the fake did what was asked. `skipped` means the fake module
 * found no fake to talk to, which only a caller that already decided this
 * deployment is on the fake can reach, so it is a failure too.
 */
function requireFakeBscDone(result: FakeBscControlResult, what: string): void {
  if (!result.ok) {
    throw new Error(`Fake BuySportsCards did not ${what}: ${result.error}${result.status ? ` (${result.status})` : ""}`);
  }
  if (result.skipped) {
    throw new Error(`Fake BuySportsCards did not ${what}: this deployment has no fake to reach`);
  }
}

/** What the caller's reset deletes, per table family. */
const resetCountsFields = {
  publicProfiles: v.number(),
  userProfiles: v.number(),
  prizePool: v.number(),
  // NEO-358: the caller's collection (copies before the containers they
  // live in). NEO-359: wants before the containers they may be scoped to.
  collectionCopies: v.number(),
  collectionWants: v.number(),
  // NEO-361: the caller's requests, with their private cards and sets.
  // NEO-720: the caller's `requests` (every kind, sync included) and their threads.
  cardRequests: v.number(),
  collectionContainers: v.number(),
  collectionBuildingSets: v.number(),
  // NEO-378: the caller's common prices per variant.
  variantCommonPrices: v.number(),
  // NEO-370: the caller's marketplace listing rows, all four tables
  // (outbox, per-variant syncs, per-platform states, sales) summed, plus
  // (NEO-759) the stored listed totals and the link and settings rows, plus
  // (NEO-831) the caller's sale stickers, plus (NEO-1098) their price guidance.
  marketplaceListing: v.number(),
};

/** Written out to cut the inference cycle described on {@link ScanFixtureResult}. */
type ResetCounts = { [K in keyof typeof resetCountsFields]: number };

/**
 * The caller's per-user test state: their rows here, and (NEO-552) their
 * namespace on the fake BSC when the deployment uses it.
 *
 * An action, not a mutation, so the fake's namespace is cleared before this
 * returns. The reset page goes straight on to the credential seed and the
 * spec, and a reset scheduled from a mutation could land on the fake after
 * them, wiping the faults or orders a spec had just set up.
 *
 * The rows go first, in one transaction (`resetMyTestStateRows`). If the fake
 * then fails to answer, the call throws: a spec must not run against a
 * namespace still holding the last run's listings.
 */
export const resetMyTestState = action({
  args: {},
  returns: v.object({
    ...resetCountsFields,
    // NEO-552: true when the caller's fake BSC namespace was cleared too
    // (false on a deployment that talks to the real site).
    fakeBscNamespaceReset: v.boolean(),
  }),
  handler: async (ctx) => {
    // Fail closed in production: the enabling flag is unset there.
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test reset is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    // NEO-815: an account holding thousands of copies (a spec that seeded a
    // 5,001-line box and died before its clean-up) cannot be read in the one
    // transaction below (4,096-read limit). Its copies go first, a batch a
    // transaction, until none are left; the rows mutation then finds the rest
    // of the account as small as any other. The action still returns only
    // when the whole reset is done, which every caller relies on.
    let batchedCopies = 0;
    for (;;) {
      const { deleted }: { deleted: number } = await ctx.runMutation(internal.testing.resetMyTestStateCopiesBatch, {
        userId,
      });
      batchedCopies += deleted;
      if (deleted < RESET_COPIES_PER_BATCH) break;
    }
    // NEO-1098 — price guidance is a row per card read, so it goes in batches too.
    let priceGuideRows = 0;
    for (;;) {
      const { deleted }: { deleted: number } = await ctx.runMutation(internal.testing.resetMyTestStatePriceGuideBatch, {
        userId,
      });
      priceGuideRows += deleted;
      if (deleted < PRICE_GUIDE_CLEAR_ROWS) break;
    }
    const rows: ResetCounts = await ctx.runMutation(internal.testing.resetMyTestStateRows, { userId });
    const counts: ResetCounts = {
      ...rows,
      collectionCopies: rows.collectionCopies + batchedCopies,
      marketplaceListing: rows.marketplaceListing + priceGuideRows,
    };
    const ns = fakeBscNamespaceOf(userId);
    if (ns) {
      // NEO-628: the caller's own BSC call gate goes with their namespace (a
      // breaker spec's window or failure run must not outlive its reset). Only
      // this user's row: the key is derived from the verified subject.
      // A no-op unless the deployment is really on the fake: no `ns:` row can
      // exist elsewhere (a misconfigured fake must not fail every reset over a
      // row that cannot be there).
      const key = bscGateKey({ mode: "fake", fakeNs: ns });
      if (key !== BSC_GATE_DEPLOYMENT_KEY && resolveBscTarget(process.env).mode === "fake") {
        await ctx.runMutation(internal.bscCallGate.clearForTesting, { key });
      }
      const done: FakeBscControlResult = await ctx.runAction(internal.fakeBsc.resetNamespace, { ns });
      requireFakeBscDone(done, "clear your test account");
    }
    return { ...counts, fakeBscNamespaceReset: ns !== null };
  },
});

/** Copies one {@link resetMyTestStateCopiesBatch} call deletes at most. */
export const RESET_COPIES_PER_BATCH = 1000;

/**
 * NEO-815 — one batch of {@link resetMyTestState}'s copy delete: up to
 * {@link RESET_COPIES_PER_BATCH} of `userId`'s own `collectionCopies`, in their
 * own transaction, so an account past Convex's 4,096-read limit can still be
 * reset. The action calls it until a batch comes back short. Internal; `userId`
 * comes only from the public action's verified Clerk subject. Re-checks the
 * testing flag, as every write helper here does.
 */
export const resetMyTestStateCopiesBatch = internalMutation({
  args: { userId: v.string() },
  returns: v.object({ deleted: v.number() }),
  handler: async (ctx, { userId }): Promise<{ deleted: number }> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test reset is not enabled on this deployment");
    }
    const rows = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", userId))
      .take(RESET_COPIES_PER_BATCH);
    for (const row of rows) {
      await ctx.db.delete(row._id);
    }
    // NEO-815: their box section rows go in the same batches (ids and counts of the copies above).
    const sections = await ctx.db
      .query("collectionBoxSections")
      .withIndex("by_owner_home_slot_set_variant", (q) => q.eq("ownerId", userId))
      .take(RESET_COPIES_PER_BATCH);
    for (const row of sections) await ctx.db.delete(row._id);
    return { deleted: rows.length };
  },
});

/**
 * NEO-1098 — one batch of {@link resetMyTestState}'s price guidance delete (up
 * to `PRICE_GUIDE_CLEAR_ROWS` of `userId`'s rows, checklist rows first). The
 * action calls it until a batch comes back short. Internal; `userId` comes only
 * from the public action's verified Clerk subject.
 */
export const resetMyTestStatePriceGuideBatch = internalMutation({
  args: { userId: v.string() },
  returns: v.object({ deleted: v.number() }),
  handler: async (ctx, { userId }): Promise<{ deleted: number }> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test reset is not enabled on this deployment");
    }
    return { deleted: await clearPriceGuidePage(ctx, userId) };
  },
});

/**
 * NEO-976 — every stock photo made from `userId`'s shared photos, live ones and
 * an admin's edits of them included, with their files; each card's matching
 * reference follows. A catalog card outlives the account's reset, so without
 * this one run's photo would block the next run's offer (the first live photo
 * wins).
 */
async function dropSharedStockPhotos(ctx: MutationCtx, userId: string): Promise<void> {
  const rows = new Map<Id<"catalogCardPhotos">, CatalogPhotoRow>();
  for (const source of SHARED_PHOTO_SOURCES) {
    const shared = await ctx.db
      .query("catalogCardPhotos")
      .withIndex("by_added_by_source", (q) => q.eq("addedBy", userId).eq("source", source))
      .collect();
    for (const row of shared) rows.set(row._id, row);
  }
  // An admin's edit of one is the admin's row, and is found by the copy it is of.
  for (const copyId of new Set([...rows.values()].map((row) => row.copyId))) {
    if (!copyId) continue;
    const ofCopy = await ctx.db
      .query("catalogCardPhotos")
      .withIndex("by_copy", (q) => q.eq("copyId", copyId))
      .collect();
    for (const row of ofCopy) rows.set(row._id, row);
  }
  await deleteCatalogPhotoRows(ctx, [...rows.values()]);
  for (const cardId of new Set([...rows.values()].map((row) => row.cardId))) await syncStockReference(ctx, cardId);
}

/**
 * The rows half of {@link resetMyTestState}: deletes `userId`'s own per-user
 * rows. Internal; `userId` comes only from the public action's verified Clerk
 * subject. Re-checks the testing flag, as every write helper here does.
 */
export const resetMyTestStateRows = internalMutation({
  args: { userId: v.string() },
  returns: v.object(resetCountsFields),
  handler: async (ctx, { userId }): Promise<ResetCounts> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test reset is not enabled on this deployment");
    }

    const publicProfiles = await ctx.db
      .query("publicProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    for (const row of publicProfiles) {
      await ctx.db.delete(row._id);
    }

    const userProfiles = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    for (const row of userProfiles) {
      await ctx.db.delete(row._id);
    }
    // NEO-976: a reset account has answered "no" to sharing photos, so the
    // question never opens in an unrelated spec. The two specs about it clear
    // the answer with `clearMyTestStockPhotoConsent`.
    await ctx.db.insert("userProfiles", { userId, stockPhotoConsent: { allowed: false, at: Date.now() } });
    await dropSharedStockPhotos(ctx, userId);

    const prizePool = await ctx.db
      .query("prizePool")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    for (const row of prizePool) {
      await ctx.db.delete(row._id);
    }

    // NEO-358 — the caller's collection. Copies first: every copy names a
    // container as its home, so the containers go after them.
    const collectionCopies = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", userId))
      .collect();
    for (const row of collectionCopies) {
      await ctx.db.delete(row._id);
    }
    // NEO-815 — their box section rows (the copy batches took most of them), before the boxes.
    // A big box holds thousands of section rows, so they go in batches, never in one read.
    for (;;) {
      const batch = await ctx.db
        .query("collectionBoxSections")
        .withIndex("by_owner_home_slot_set_variant", (q) => q.eq("ownerId", userId))
        .take(500);
      if (batch.length === 0) break;
      for (const row of batch) await ctx.db.delete(row._id);
    }
    // NEO-377 — their photos and files, live or waiting on an Undo.
    await dropOwnerPhotos(ctx, userId);
    // NEO-481 — their photo edit render tickets, so a rerun inside the hour
    // starts with the full rate and in-flight allowance.
    const editTickets = await ctx.db
      .query("photoEditTickets")
      .withIndex("by_owner_and_created", (q) => q.eq("ownerId", userId))
      .collect();
    for (const row of editTickets) await ctx.db.delete(row._id);

    // NEO-359 — wants may name a container as their binder, so they go
    // before the containers too.
    const collectionWants = await ctx.db
      .query("collectionWants")
      .withIndex("by_owner_and_card", (q) => q.eq("ownerId", userId))
      .collect();
    for (const row of collectionWants) {
      await ctx.db.delete(row._id);
    }

    // NEO-361 — the caller's private cards (photos with them), private sets
    // and requests. Their copies went with the copies above.
    const privateCards = await ctx.db
      .query("privateCards")
      .withIndex("by_owner", (q) => q.eq("ownerId", userId))
      .collect();
    for (const row of privateCards) {
      for (const id of [row.frontImageId, row.backImageId]) {
        if (id && (await ctx.db.system.get(id))) await ctx.storage.delete(id);
      }
      await ctx.db.delete(row._id);
    }
    const privateSets = await ctx.db
      .query("privateSets")
      .withIndex("by_owner", (q) => q.eq("ownerId", userId))
      .collect();
    for (const row of privateSets) {
      await ctx.db.delete(row._id);
    }
    // NEO-381 — the caller's photo suggestions not taken into the catalog,
    // with their files, before the requests they belong to.
    await dropUserSuggestions(ctx, userId);
    // NEO-720 — the caller's requests and their threads (messages first).
    const requestMessages = await ctx.db
      .query("requestMessages")
      .withIndex("by_owner_from_at", (q) => q.eq("ownerId", userId))
      .collect();
    for (const row of requestMessages) {
      await ctx.db.delete(row._id);
    }
    const requests = await ctx.db
      .query("requests")
      .withIndex("by_owner_kind_state_activity", (q) => q.eq("ownerId", userId))
      .collect();
    for (const row of requests) {
      await ctx.db.delete(row._id);
    }

    const collectionContainers = await ctx.db
      .query("collectionContainers")
      .withIndex("by_owner_and_system", (q) => q.eq("ownerId", userId))
      .collect();
    for (const row of collectionContainers) {
      // NEO-401 — a smart binder's stored fits go with it.
      const fits = await ctx.db
        .query("collectionBinderFits")
        .withIndex("by_binder_order", (q) => q.eq("binderId", row._id))
        .collect();
      for (const fit of fits) await ctx.db.delete(fit._id);
      const state = await ctx.db
        .query("collectionBinderFitsState")
        .withIndex("by_binder", (q) => q.eq("binderId", row._id))
        .unique();
      if (state) await ctx.db.delete(state._id);
      await ctx.db.delete(row._id);
    }

    const collectionBuildingSets = await ctx.db
      .query("collectionBuildingSets")
      .withIndex("by_owner_and_set", (q) => q.eq("ownerId", userId))
      .collect();
    for (const row of collectionBuildingSets) {
      await ctx.db.delete(row._id);
    }

    const variantCommonPrices = await ctx.db
      .query("variantCommonPrices")
      .withIndex("by_owner_and_variant", (q) => q.eq("ownerId", userId))
      .collect();
    for (const row of variantCommonPrices) {
      await ctx.db.delete(row._id);
    }

    // NEO-370 — the caller's listing outbox, per-variant sync records,
    // per-platform states and sales. Every one is keyed on ownerId first, so
    // each is a prefix read of its own index.
    const listingOutbox = await ctx.db
      .query("listingOutbox")
      .withIndex("by_owner_platform_variant", (q) => q.eq("ownerId", userId))
      .collect();
    const listingSyncs = await ctx.db
      .query("marketplaceListingSyncs")
      .withIndex("by_owner_variant_platform", (q) => q.eq("ownerId", userId))
      .collect();
    const listingStates = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", userId))
      .collect();
    const sales = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_owner_date", (q) => q.eq("ownerId", userId))
      .collect();
    // NEO-759 — the caller's stored listed totals.
    const listedTotals = await ctx.db
      .query("marketplaceListedTotals")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", userId))
      .collect();
    // NEO-415 — the caller's eBay link rows and eBay settings.
    const listingLinks = await ctx.db
      .query("marketplaceListingLinks")
      .withIndex("by_owner_platform_card_condition", (q) => q.eq("ownerId", userId))
      .collect();
    const ebaySettings = await ctx.db
      .query("ebaySellerSettings")
      .withIndex("by_owner", (q) => q.eq("ownerId", userId))
      .collect();
    // NEO-749 — the caller's MySlabs slab links and settings.
    const myslabsLinks = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_card_key", (q) => q.eq("ownerId", userId))
      .collect();
    const myslabsSettings = await ctx.db
      .query("myslabsSellerSettings")
      .withIndex("by_owner", (q) => q.eq("ownerId", userId))
      .collect();
    // NEO-831 — the caller's sale stickers (prefix of `by_owner_card_grader_cert`).
    // Counted into `marketplaceListing`, so the reset's shape does not move.
    const saleStickers = await ctx.db
      .query("saleStickers")
      .withIndex("by_owner_card_grader_cert", (q) => q.eq("ownerId", userId))
      .collect();
    // NEO-831 — the caller's own sticker captions (prefix of `by_owner_card`), counted the same way.
    const stickerCaptions = await ctx.db
      .query("stickerCaptions")
      .withIndex("by_owner_card", (q) => q.eq("ownerId", userId))
      .collect();
    for (const row of [
      ...listingOutbox,
      ...listingSyncs,
      ...listingStates,
      ...listedTotals,
      ...sales,
      ...listingLinks,
      ...ebaySettings,
      ...myslabsLinks,
      ...myslabsSettings,
      ...saleStickers,
      ...stickerCaptions,
    ]) {
      await ctx.db.delete(row._id);
    }

    return {
      publicProfiles: publicProfiles.length,
      userProfiles: userProfiles.length,
      prizePool: prizePool.length,
      collectionCopies: collectionCopies.length,
      collectionWants: collectionWants.length,
      cardRequests: requests.length + requestMessages.length,
      collectionContainers: collectionContainers.length,
      collectionBuildingSets: collectionBuildingSets.length,
      variantCommonPrices: variantCommonPrices.length,
      marketplaceListing:
        listingOutbox.length +
        listingSyncs.length +
        listingStates.length +
        listedTotals.length +
        sales.length +
        listingLinks.length +
        ebaySettings.length +
        myslabsLinks.length +
        myslabsSettings.length +
        saleStickers.length +
        stickerCaptions.length,
    };
  },
});

// ─── NEO-552 — the caller's fake BSC faults and orders ──────────────────────
//
// What a spec sets up on its own fake BSC account. Both are public actions,
// because the E2E pages call them as the signed-in worker, and both carry the
// testing seeds' locks: they throw where `TESTING_RESET_SECRET` is unset
// (every production deployment), they refuse an anonymous caller, and they act
// only on the caller's own namespace, derived from the verified Clerk subject
// (no namespace argument exists to spoof). They also refuse a deployment that
// talks to the real BSC, so a spec can never aim a fault or an order there.
// The fake's caller key and ID token are added by `fakeBsc`; nothing secret
// passes through these arguments or comes back from them.

/** The most rules one call sets: a spec needs a handful, never a list. */
export const MAX_FAKE_BSC_FAULT_RULES = 20;
/** Longest delay a rule may ask for: two minutes, past every BSC call budget NB sets. */
export const MAX_FAKE_BSC_DELAY_MS = 120_000;
/** Longest a rule may live (the fake's default is 10 minutes). One hour. */
export const MAX_FAKE_BSC_FAULT_TTL_S = 3_600;
/** Most items on one injected order. */
export const MAX_FAKE_BSC_ORDER_ITEMS = 50;
/** Most error ids one `ebayError` fault carries (the fake's own cap). */
export const MAX_FAKE_EBAY_ERROR_IDS = 10;

/** One fault rule, as CONTRACT.md "Faults" names it. */
export const fakeBscFaultRuleValidator = v.object({
  match: v.object({
    method: v.union(v.literal("GET"), v.literal("POST"), v.literal("PUT"), v.literal("DELETE")),
    // The BSC path template NB's own call telemetry uses (`seller/order/:id`).
    pathTemplate: v.string(),
    cardId: v.optional(v.string()),
  }),
  kind: v.union(
    v.literal("429"),
    v.literal("503"),
    v.literal("delay"),
    v.literal("hang"),
    v.literal("reset"),
    // NEO-807 — a 200 with no body (BSC's answer for a variant slug it no longer knows); BSC templates only.
    v.literal("emptyBody"),
    // NEO-555 — the two kinds that answer in eBay's own bodies; their template must start `ebay/`.
    v.literal("ebayError"),
    v.literal("unauthorized"),
    // NEO-770 — answers MySlabs' recorded 400 grade refusal; its template must start `myslabs/`.
    v.literal("myslabsRefusal"),
    // NEO-774 — the slab is made and the answer is lost (503); its template must start `myslabs/`.
    v.literal("myslabsLostCreate"),
  ),
  delayMs: v.optional(v.number()),
  retryAfterS: v.optional(v.number()),
  times: v.optional(v.number()),
  ttlS: v.optional(v.number()),
  /** `ebayError` only: the HTTP status answered (400-599). */
  status: v.optional(v.number()),
  /** `ebayError` only: eBay's error ids in the body (1-10 whole numbers). */
  errorIds: v.optional(v.array(v.number())),
});
type FakeBscFaultRule = (typeof fakeBscFaultRuleValidator)["type"];

/**
 * One order a spec injects into its fake seller's order history, in NB's own
 * terms; the fake renders BSC's wire shape from it. Ids, conditions and SKUs
 * are bounded as `parseBscOrder` bounds what it reads.
 */
export const fakeBscOrderValidator = v.object({
  orderNo: v.optional(v.string()),
  status: v.optional(v.string()),
  /** When the order was placed, epoch ms. The fake's clock when absent. */
  orderDateMs: v.optional(v.number()),
  items: v.array(
    v.object({
      cardId: v.string(),
      condition: v.string(),
      quantity: v.number(),
      priceCents: v.optional(v.number()),
      sellerSku: v.optional(v.string()),
    }),
  ),
});
type FakeBscOrder = (typeof fakeBscOrderValidator)["type"];

/**
 * An order as a spec sends it (`addMyBscOrder`): an item is either the BSC ids
 * themselves, or `listedCardNumber`, a card THIS caller lists on BuySportsCards
 * named by its printed number. A spec never sees a BSC card id or an NB SKU,
 * so the server resolves the number against the caller's own listings, exactly
 * one (`listedCardForOrder`), and builds the id item from it.
 */
export const fakeBscOrderRequestValidator = v.object({
  orderNo: v.optional(v.string()),
  status: v.optional(v.string()),
  orderDateMs: v.optional(v.number()),
  items: v.array(
    v.union(
      fakeBscOrderValidator.fields.items.element,
      v.object({ listedCardNumber: v.string(), quantity: v.number(), priceCents: v.optional(v.number()) }),
    ),
  ),
});
type FakeBscOrderRequest = (typeof fakeBscOrderRequestValidator)["type"];

const isWholeIn = (n: number | undefined, min: number, max: number) =>
  n === undefined || (Number.isInteger(n) && n >= min && n <= max);

/** Throws on the first rule a spec could not have meant; the fake never sees it. */
export function checkFakeBscFaultRules(rules: FakeBscFaultRule[]): void {
  if (rules.length === 0 || rules.length > MAX_FAKE_BSC_FAULT_RULES) {
    throw new Error(`Set between 1 and ${MAX_FAKE_BSC_FAULT_RULES} fault rules`);
  }
  for (const rule of rules) {
    // NEO-555 — a template may end in `/*` to cover everything under a prefix
    // (`ebay/api/sell/*`). The star is only ever the last segment, so a rule
    // can never be a bare `*` that matches every path of both marketplaces.
    const template = rule.match.pathTemplate;
    const literal = template.endsWith("/*") ? template.slice(0, -2) : template;
    if (
      template.length === 0 ||
      template.length > 200 ||
      literal.length === 0 ||
      !/^[A-Za-z0-9/_:.-]+$/.test(literal) ||
      template.includes("..") ||
      template.includes("//") ||
      // A scheme (`https:`) makes it a URL, not a path; `:id` placeholders follow a slash.
      /^[A-Za-z][A-Za-z0-9+.-]*:/.test(template)
    ) {
      throw new Error("A fault rule's pathTemplate must be a marketplace path template such as seller/order/:id or ebay/api/sell/*");
    }
    const ebayKind = rule.kind === "ebayError" || rule.kind === "unauthorized";
    if (ebayKind && !template.startsWith("ebay/")) {
      throw new Error(`A ${rule.kind} fault's pathTemplate must start with ebay/`);
    }
    if ((rule.kind === "myslabsRefusal" || rule.kind === "myslabsLostCreate") && !template.startsWith("myslabs/")) {
      throw new Error(`A ${rule.kind} fault's pathTemplate must start with myslabs/`);
    }
    if (rule.kind === "emptyBody" && (template.startsWith("ebay/") || template.startsWith("myslabs/") || template.startsWith("identity/"))) {
      throw new Error("An emptyBody fault is BuySportsCards' answer: its pathTemplate must not start with ebay/, myslabs/ or identity/");
    }
    if (rule.kind === "ebayError") {
      if (!isWholeIn(rule.status, 400, 599) || rule.status === undefined) {
        throw new Error("An ebayError fault needs a status from 400 to 599");
      }
      const ids = rule.errorIds;
      if (!ids || ids.length < 1 || ids.length > MAX_FAKE_EBAY_ERROR_IDS || !ids.every((id) => isWholeIn(id, 1, 9_999_999))) {
        throw new Error(`An ebayError fault needs 1 to ${MAX_FAKE_EBAY_ERROR_IDS} errorIds, each a whole number`);
      }
    } else if (rule.status !== undefined || rule.errorIds !== undefined) {
      throw new Error("status and errorIds belong to ebayError faults");
    }
    if (rule.match.cardId !== undefined && !/^[A-Za-z0-9-]{1,64}$/.test(rule.match.cardId)) {
      throw new Error("A fault rule's cardId must be a BSC card id");
    }
    if (rule.kind === "delay" && rule.delayMs === undefined) {
      throw new Error("A delay fault needs delayMs");
    }
    if (!isWholeIn(rule.delayMs, 0, MAX_FAKE_BSC_DELAY_MS)) {
      throw new Error(`delayMs must be a whole number from 0 to ${MAX_FAKE_BSC_DELAY_MS}`);
    }
    if (!isWholeIn(rule.retryAfterS, 0, 3_600)) throw new Error("retryAfterS must be a whole number from 0 to 3600");
    if (!isWholeIn(rule.times, 1, 1_000)) throw new Error("times must be a whole number from 1 to 1000");
    if (!isWholeIn(rule.ttlS, 1, MAX_FAKE_BSC_FAULT_TTL_S)) {
      throw new Error(`ttlS must be a whole number from 1 to ${MAX_FAKE_BSC_FAULT_TTL_S}`);
    }
  }
}

/** NEO-1098: most entries one sheet-price call sets (the fake's own cap). */
export const MAX_FAKE_BSC_SHEET_PRICES = 500;
/** The highest price, in dollars, the fake takes on a sheet row. */
export const MAX_FAKE_BSC_SHEET_PRICE_DOLLARS = 100_000;

/**
 * One card's market values on the caller's fake seller sheet (CONTRACT.md,
 * "Seller sheet market prices"): dollars, numbers, as real BSC sends them.
 * No `condition` = every condition.
 */
export const fakeBscSheetPriceValidator = v.object({
  cardId: v.string(),
  condition: v.optional(v.string()),
  lastSoldPrice: v.optional(v.number()),
  leastPriceForType: v.optional(v.number()),
});
type FakeBscSheetPrice = (typeof fakeBscSheetPriceValidator)["type"];

function checkFakeBscSheetPriceCount(count: number): void {
  if (count > MAX_FAKE_BSC_SHEET_PRICES) {
    throw new Error(`Set at most ${MAX_FAKE_BSC_SHEET_PRICES} sheet prices`);
  }
}

/** Throws on the first entry the fake would refuse. An empty list clears. */
export function checkFakeBscSheetPrices(prices: FakeBscSheetPrice[]): void {
  checkFakeBscSheetPriceCount(prices.length);
  const seen = new Set<string>();
  for (const price of prices) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(price.cardId)) throw new Error("A sheet price's cardId must be a BSC card id");
    const { condition } = price;
    if (condition !== undefined && (condition.length < 1 || condition.length > 32 || condition.toLowerCase() === "all")) {
      throw new Error("A sheet price's condition is one condition, or none for every condition");
    }
    if (price.lastSoldPrice === undefined && price.leastPriceForType === undefined) {
      throw new Error("A sheet price needs lastSoldPrice or leastPriceForType");
    }
    for (const dollars of [price.lastSoldPrice, price.leastPriceForType]) {
      if (dollars === undefined) continue;
      if (!Number.isFinite(dollars) || dollars < 0 || dollars > MAX_FAKE_BSC_SHEET_PRICE_DOLLARS) {
        throw new Error(`A sheet price is from 0 to ${MAX_FAKE_BSC_SHEET_PRICE_DOLLARS} dollars`);
      }
    }
    const key = `${price.cardId}|${condition ?? ""}`;
    if (seen.has(key)) throw new Error("A sheet price repeats a cardId and condition");
    seen.add(key);
  }
}

/**
 * NEO-1098: one `testing.setMyBscSheetPrices` entry: the fake's own, or one
 * naming an NB card (`nbCardId`) instead of the fake's `cardId`, for a spec that
 * only knows the card it made. Exactly one of the two.
 */
export const myBscSheetPriceValidator = v.object({
  ...fakeBscSheetPriceValidator.fields,
  cardId: v.optional(v.string()),
  nbCardId: v.optional(v.id("cardChecklist")),
});

/** NEO-1098: each card's own BuySportsCards id, from its link; null where the card is gone or has none. */
export const bscRefsOfCards = internalQuery({
  args: { cardIds: v.array(v.id("cardChecklist")) },
  returns: v.array(v.union(v.string(), v.null())),
  handler: async (ctx, args) => {
    const refs: Array<string | null> = [];
    for (const cardId of args.cardIds) {
      const card = await ctx.db.get(cardId);
      refs.push(card?.platformData?.bsc?.ref || null);
    }
    return refs;
  },
});

/** Throws on an order `parseBscOrder` could not read back. */
export function checkFakeBscOrder(order: FakeBscOrder): void {
  const fits = (s: string | undefined, max: number) => s === undefined || (s.trim() !== "" && s.length <= max);
  if (!fits(order.orderNo, BSC_ORDER_BOUNDS.orderNo)) throw new Error("orderNo is blank or too long");
  if (!fits(order.status, BSC_ORDER_BOUNDS.status)) throw new Error("status is blank or too long");
  if (order.orderDateMs !== undefined && !(Number.isInteger(order.orderDateMs) && order.orderDateMs >= 0)) {
    throw new Error("orderDateMs must be epoch milliseconds");
  }
  if (order.items.length === 0 || order.items.length > MAX_FAKE_BSC_ORDER_ITEMS) {
    throw new Error(`An order carries between 1 and ${MAX_FAKE_BSC_ORDER_ITEMS} items`);
  }
  for (const item of order.items) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(item.cardId)) throw new Error("An item's cardId must be a BSC card id");
    if (!fits(item.condition, BSC_ORDER_BOUNDS.condition)) throw new Error("An item's condition is blank or too long");
    if (!fits(item.sellerSku, BSC_ORDER_BOUNDS.sku)) throw new Error("An item's sellerSku is blank or too long");
    if (!isWholeIn(item.quantity, 1, 1_000)) throw new Error("An item's quantity must be a whole number from 1 to 1000");
    if (!isWholeIn(item.priceCents, 0, 100_000_000)) throw new Error("An item's priceCents must be whole cents");
  }
}

/**
 * The caller's namespace for a fault or order call, after the testing locks.
 * Throws off a testing deployment, for an anonymous caller, and on a
 * deployment that talks to the real BSC.
 */
async function callerFakeBscNamespace(ctx: ActionCtx): Promise<string> {
  if (!process.env.TESTING_RESET_SECRET) {
    throw new Error("Fake BuySportsCards controls are not enabled on this deployment");
  }
  const userId = await getCurrentUserId(ctx);
  if (!userId) {
    throw new Error("Not authenticated");
  }
  const ns = fakeBscNamespaceOf(userId);
  if (!ns) {
    throw new Error("This deployment talks to the real BuySportsCards, so it takes no fake faults or orders");
  }
  return ns;
}

/**
 * Replace the caller's fault rules on the fake BSC (CONTRACT.md, "Faults"):
 * a 429, a 503, a delay, a hang or a reset on the calls a rule matches. The
 * fake drops each rule after `times` matches or `ttlS` seconds.
 */
export const setMyBscFaults = action({
  args: { rules: v.array(fakeBscFaultRuleValidator) },
  returns: v.object({ rules: v.number() }),
  handler: async (ctx, args) => {
    const ns = await callerFakeBscNamespace(ctx);
    checkFakeBscFaultRules(args.rules);
    const done: FakeBscControlResult = await ctx.runAction(internal.fakeBsc.setFaults, { ns, rules: args.rules });
    requireFakeBscDone(done, "set the fault rules");
    return { rules: args.rules.length };
  },
});

/**
 * NEO-1098 — replace the market prices on the caller's fake seller sheet
 * (`lastSoldPrice`, `leastPriceForType`); `[]` clears them. A single-condition
 * read carries them; with none set no row has either. The fake's reset clears
 * them with the rest of the namespace. An entry may name an NB card
 * (`nbCardId`): its BuySportsCards id is read from the card's link here.
 */
export const setMyBscSheetPrices = action({
  args: { prices: v.array(myBscSheetPriceValidator) },
  returns: v.object({ prices: v.number() }),
  handler: async (ctx, args) => {
    const ns = await callerFakeBscNamespace(ctx);
    checkFakeBscSheetPriceCount(args.prices.length);
    if (args.prices.some((p) => (p.cardId === undefined) === (p.nbCardId === undefined))) {
      throw new Error("A sheet price names its card by cardId or nbCardId, one of the two");
    }
    const nbCardIds = args.prices.flatMap((p) => (p.nbCardId === undefined ? [] : [p.nbCardId]));
    const refs: Array<string | null> =
      nbCardIds.length === 0 ? [] : await ctx.runQuery(internal.testing.bscRefsOfCards, { cardIds: nbCardIds });
    const refOf = new Map(nbCardIds.map((id, i) => [id, refs[i]]));
    const prices = args.prices.map(({ cardId, nbCardId, ...price }) => {
      const ref = nbCardId === undefined ? cardId : refOf.get(nbCardId);
      if (!ref) throw new Error("That card has no BuySportsCards id to set a sheet price on");
      return { ...price, cardId: ref };
    });
    checkFakeBscSheetPrices(prices);
    const done: FakeBscControlResult = await ctx.runAction(internal.fakeBsc.setSheetPrices, { ns, prices });
    requireFakeBscDone(done, "set the sheet prices");
    return { prices: prices.length };
  },
});

// ── Naming a sold card by its printed number (NEO-555, G1) ───────────────────

/** How many of the caller's copies or links one resolution reads (a test user holds a handful). */
const LISTED_SCAN_MAX = 2_000;
const LISTED_NUMBER_MAX = 32;

/** What `listedCardForOrder` found: how many listings carry that number, and the ids when exactly one. */
export const listedCardResolutionValidator = v.object({
  matches: v.number(),
  ebay: v.optional(v.object({ sku: v.string(), listingId: v.string() })),
  bsc: v.optional(v.object({ cardId: v.string(), condition: v.string(), sku: v.string() })),
});
export type ListedCardResolution = (typeof listedCardResolutionValidator)["type"];

const foldNumber = (n: string) => n.trim().toLowerCase();

/**
 * The caller's OWN live listing of the card printed `cardNumber`, on one
 * platform. A card number is never unique at any scope (CLAUDE.md invariant
 * 7), so this answers `matches` and fills the ids only when it is exactly 1.
 *   - eBay: a `live` link of the caller's with a listing id (NB's link rows
 *     are the listings it made); one match per link (card + condition bucket).
 *   - BSC: NB keeps no BSC listing row, so a listing is what the drain would
 *     push: the caller's graded-free copies in a box that lists, folded the
 *     way the push folds them (`foldBscTargets`), for a card that carries a
 *     BSC id; one match per (card, BSC condition).
 * Another user's listings are never read: every query is keyed on `ownerId`.
 */
export async function resolveListedCard(
  ctx: QueryCtx,
  args: { ownerId: string; platform: "ebay" | "bsc"; cardNumber: string },
): Promise<ListedCardResolution> {
  const wanted = foldNumber(args.cardNumber);
  const cards = new Map<string, Doc<"cardChecklist"> | null>();
  const cardOf = async (id: Id<"cardChecklist">) => {
    if (!cards.has(id)) cards.set(id, await ctx.db.get(id));
    return cards.get(id) ?? null;
  };
  if (args.platform === "ebay") {
    const links = await ctx.db
      .query("marketplaceListingLinks")
      .withIndex("by_owner_platform_card_condition", (q) => q.eq("ownerId", args.ownerId).eq("platform", "ebay"))
      .take(LISTED_SCAN_MAX + 1);
    if (links.length > LISTED_SCAN_MAX) throw new Error("Too many eBay listings to name a card by its number");
    const found: Array<{ sku: string; listingId: string }> = [];
    for (const link of links) {
      if (link.status !== "live" || link.listingId === undefined) continue;
      const card = await cardOf(link.cardId);
      if (card && foldNumber(card.cardNumber) === wanted) found.push({ sku: link.sku, listingId: link.listingId });
    }
    return found.length === 1 ? { matches: 1, ebay: found[0] } : { matches: found.length };
  }
  const copies = await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_and_card", (q) => q.eq("ownerId", args.ownerId))
    .take(LISTED_SCAN_MAX + 1);
  if (copies.length > LISTED_SCAN_MAX) throw new Error("Too many copies to name a card by its number");
  const lists = new Map<string, boolean>();
  const listedBox = async (homeId: Id<"collectionContainers">) => {
    if (!lists.has(homeId)) {
      const home = await ctx.db.get(homeId);
      lists.set(homeId, home !== null && home.ownerId === args.ownerId && listsOnMarketplaces(home));
    }
    return lists.get(homeId) === true;
  };
  const byCard = new Map<Id<"cardChecklist">, ListingCopy[]>();
  for (const row of copies) {
    const cardId = ctx.db.normalizeId("cardChecklist", row.cardId);
    if (cardId === null) continue; // a private card is never listed
    const card = await cardOf(cardId);
    if (!card || foldNumber(card.cardNumber) !== wanted || (card.platformData?.bsc?.ref ?? null) === null) continue;
    if (!(await listedBox(row.homeId))) continue;
    const copy: ListingCopy = {
      copyId: row._id,
      homeId: row.homeId,
      ...(row.acquiredOn !== undefined ? { acquiredOn: row.acquiredOn } : {}),
      creationTime: row._creationTime,
      card: { kind: "catalog", id: cardId },
      homeIsBox: true,
      graded: row.grading !== undefined,
      quantity: row.quantity,
      ...(row.condition !== undefined && hasListingCondition(row.condition) ? { condition: row.condition } : {}),
      hasPhotos: false,
    };
    byCard.set(cardId, [...(byCard.get(cardId) ?? []), copy]);
  }
  const eras = new Map<string, BscEra | null>();
  const found: Array<{ cardId: string; condition: string; sku: string }> = [];
  for (const [cardId, group] of byCard) {
    const card = await cardOf(cardId);
    if (!card) continue;
    const era = await eraOfVariant(ctx, card.selectorOptionId, eras);
    const { targets } = foldBscTargets({ copies: group, era, commonPriceCents: null });
    for (const target of targets) {
      found.push({ cardId: card.platformData?.bsc?.ref as string, condition: target.bscCondition, sku: target.sku });
    }
  }
  return found.length === 1 ? { matches: 1, bsc: found[0] } : { matches: found.length };
}

/** The resolution as a query, for the testing actions (internal: reached only from them). */
export const listedCardForOrder = internalQuery({
  args: { ownerId: v.string(), platform: v.union(v.literal("ebay"), v.literal("bsc")), cardNumber: v.string() },
  returns: listedCardResolutionValidator,
  handler: async (ctx, args) => await resolveListedCard(ctx, args),
});

/** Throws on a `listedCardNumber` a spec could not have meant, before anything is read. */
function checkListedCardNumber(value: string, where: string): void {
  if (value.trim() === "" || value.length > LISTED_NUMBER_MAX || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${where}.listedCardNumber is blank, too long or has a control character`);
  }
}

/** The fixed refusal for a number that did not name exactly one of the caller's listings. */
function listedCardRefusal(where: string, platform: "ebay" | "bsc", matches: number): Error {
  const site = platform === "ebay" ? "eBay" : "BuySportsCards";
  return new Error(
    matches === 0
      ? `${where}: none of your cards with that number is listed on ${site}`
      : `${where}: more than one of your listings on ${site} has that number, so it names no one card`,
  );
}

/**
 * Add one order to the caller's fake seller order history, as a buyer's
 * purchase would, so the sales poll has something to find. An item may name
 * the card by `listedCardNumber` instead of the BSC ids (see
 * `fakeBscOrderRequestValidator`).
 */
export const addMyBscOrder = action({
  args: { order: fakeBscOrderRequestValidator },
  returns: v.object({ items: v.number() }),
  handler: async (ctx, args) => {
    const ns = await callerFakeBscNamespace(ctx);
    const request: FakeBscOrderRequest = args.order;
    if (request.items.length === 0 || request.items.length > MAX_FAKE_BSC_ORDER_ITEMS) {
      throw new Error(`An order carries between 1 and ${MAX_FAKE_BSC_ORDER_ITEMS} items`);
    }
    // Everything a spec could get wrong without a lookup is checked FIRST, so
    // a bad order costs no read: the same checks the resolved order gets, with
    // a stand-in for each item that names a number.
    checkFakeBscOrder({
      ...(request.orderNo !== undefined ? { orderNo: request.orderNo } : {}),
      ...(request.status !== undefined ? { status: request.status } : {}),
      ...(request.orderDateMs !== undefined ? { orderDateMs: request.orderDateMs } : {}),
      items: request.items.map((item) =>
        "listedCardNumber" in item
          ? {
              cardId: "x",
              condition: "x",
              quantity: item.quantity,
              ...(item.priceCents !== undefined ? { priceCents: item.priceCents } : {}),
            }
          : item,
      ),
    });
    for (const [i, item] of request.items.entries()) {
      if ("listedCardNumber" in item) checkListedCardNumber(item.listedCardNumber, `items[${i}]`);
    }
    // callerFakeBscNamespace passed, so the caller is signed in.
    const userId = (await getCurrentUserId(ctx)) as string;
    const items: FakeBscOrder["items"] = [];
    for (const [i, item] of request.items.entries()) {
      if (!("listedCardNumber" in item)) {
        items.push(item);
        continue;
      }
      const where = `items[${i}]`;
      const found = await ctx.runQuery(internal.testing.listedCardForOrder, {
        ownerId: userId,
        platform: "bsc",
        cardNumber: item.listedCardNumber,
      });
      if (found.matches !== 1 || !found.bsc) throw listedCardRefusal(where, "bsc", found.matches);
      items.push({
        cardId: found.bsc.cardId,
        condition: found.bsc.condition,
        sellerSku: found.bsc.sku,
        quantity: item.quantity,
        ...(item.priceCents !== undefined ? { priceCents: item.priceCents } : {}),
      });
    }
    const order: FakeBscOrder = {
      ...(request.orderNo !== undefined ? { orderNo: request.orderNo } : {}),
      ...(request.status !== undefined ? { status: request.status } : {}),
      ...(request.orderDateMs !== undefined ? { orderDateMs: request.orderDateMs } : {}),
      items,
    };
    checkFakeBscOrder(order);
    const done: FakeBscControlResult = await ctx.runAction(internal.fakeBsc.addOrder, { ns, order });
    requireFakeBscDone(done, "add the order");
    return { items: order.items.length };
  },
});

/**
 * Drop every fault rule on the caller's fake BSC account, and nothing else
 * (listings, photos and orders stay). The E2E suite's teardown for the rules
 * `setMyBscFaults` set; a spec's own `finally` cannot rely on the rules' TTL,
 * because a later spec on the same worker would meet whatever is left of it.
 */
export const clearMyBscFaults = action({
  args: {},
  returns: v.object({ cleared: v.boolean() }),
  handler: async (ctx) => {
    const ns = await callerFakeBscNamespace(ctx);
    const done: FakeBscControlResult = await ctx.runAction(internal.fakeBsc.setFaults, { ns, rules: [] });
    requireFakeBscDone(done, "clear the fault rules");
    return { cleared: true };
  },
});

/**
 * Clear the CALLER'S BSC call gate (`bscCallGate`: the breaker and its failure
 * run), so a spec that opened it, with a 429 or a run of 5xx or timeouts,
 * leaves it closed. NEO-628: on the fake the gate is per namespace, one per
 * test user, so this clears the row of the caller's own `ns:` key and nothing
 * else: a breaker spec in one shard cannot close or open another shard's gate.
 * `deleted` is 1 when the caller's gate had a row, else 0. Same locks as the
 * other controls: a testing deployment, a signed-in caller, the fake (no key
 * argument exists to spoof; the key is derived from the verified subject).
 */
export const clearBscCallGate = action({
  args: {},
  returns: v.object({ deleted: v.number() }),
  // Annotated: without it the action's type loops back through `internal` (TS7022).
  handler: async (ctx): Promise<{ deleted: number }> => {
    const ns = await callerFakeBscNamespace(ctx);
    const key = bscGateKey({ mode: "fake", fakeNs: ns });
    // A namespace always forms an `ns:` key; the guard keeps a malformed one
    // from ever asking to clear the deployment's own gate.
    if (key === BSC_GATE_DEPLOYMENT_KEY) return { deleted: 0 };
    const cleared: { deleted: number } = await ctx.runMutation(internal.bscCallGate.clearForTesting, { key });
    return cleared;
  },
});

/**
 * NEO-644 — cancel the background team lookups the CALLER queued on the
 * `bscTeamPool` lane, and nobody else's. The lane is one slot per deployment,
 * so a fault spec's cards (the 429 and stall specs queue up to ~30) would hold
 * it after the spec ends, in front of every other shard's per-card lookups.
 * The spec's own teardown calls this through the `/testing/bsc-fake?clear=lane`
 * hop. Items are matched on `queuedBy`, the verified Clerk subject (no argument
 * exists to name another user). An item already running finishes (see
 * `bscTeamPool.cancelQueuedBscTeamChecksFor`). Same locks as the other fake
 * BSC controls: a testing deployment, a signed-in caller, the fake.
 */
export const cancelMyBscTeamChecks = mutation({
  args: {},
  returns: v.object({ cancelled: v.number() }),
  handler: async (ctx): Promise<{ cancelled: number }> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Fake BuySportsCards controls are not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    if (!fakeBscNamespaceOf(userId)) {
      throw new Error("This deployment talks to the real BuySportsCards, so it takes no fake faults or orders");
    }
    return { cancelled: await cancelQueuedBscTeamChecksFor(ctx, userId) };
  },
});

// ── NEO-555: the fake eBay's test controls ────────────────────────────────
//
// What a spec sets up on its own fake eBay seller, and the poll it presses to
// see a sale. Same locks as the fake BSC controls above: they throw where
// `TESTING_RESET_SECRET` is unset, refuse an anonymous caller, act only on the
// caller's own namespace (derived from the verified Clerk subject; no
// namespace argument exists to spoof), and refuse a deployment whose eBay is
// not the fake (`ebayConfig()` is null or not `fake` there). Nothing secret
// passes through these arguments; the consent code `fakeEbayConsent` returns
// is a one-time code for the caller's own fake seller, worth nothing anywhere
// else.

/** Whether this deployment's eBay is the fake. `ebayConfig()` is only ever `fake` beside the testing flag and the fake BSC. */
export function fakeEbayMode(): boolean {
  return ebayConfig()?.environment === "fake";
}

/** The fake's two sellers: the main one every run starts as, and a second account to switch to. */
export const fakeEbaySellerValidator = v.literal("alt");
/** NEO-1124: which of eBay's notices to make. */
export const fakeEbayNoticeTopicValidator = v.union(
  v.literal("ORDER_CONFIRMATION"),
  v.literal("ITEM_MARKED_SHIPPED"),
);

const FAKE_EBAY_SKU_MAX = 50;
const FAKE_EBAY_TITLE_MAX = 80;
export const MAX_FAKE_EBAY_POLICIES = 10;
export const MAX_FAKE_EBAY_ORDER_LINES = 50;
export const MAX_FAKE_EBAY_ORDER_REFUNDS = 10;

/** One shipping policy a seller already has on the fake (NB never creates shipping policies). */
export const fakeEbayPolicyValidator = v.object({
  name: v.string(),
  costType: v.optional(v.union(v.literal("FLAT_RATE"), v.literal("CALCULATED"))),
  services: v.array(
    v.object({
      code: v.string(),
      costCents: v.optional(v.number()),
      freeShipping: v.optional(v.boolean()),
      carrier: v.optional(v.string()),
    }),
  ),
});
type FakeEbayPolicy = (typeof fakeEbayPolicyValidator)["type"];

/** One refund on an injected order (NEO-903), in the fake's own terms (CONTRACT.md, "Refunds"). */
export const fakeEbayRefundValidator = v.object({
  amountCents: v.number(),
  status: v.optional(v.union(v.literal("REFUNDED"), v.literal("PENDING"), v.literal("FAILED"))),
  /** 0-based position in the order's lines; absent is an order-level refund. */
  lineIndex: v.optional(v.number()),
});

/** One order a spec injects into its fake seller's history, in the fake's own terms (CONTRACT.md, "Orders"). */
export const fakeEbayOrderValidator = v.object({
  orderId: v.optional(v.string()),
  paymentStatus: v.optional(
    v.union(v.literal("PAID"), v.literal("PARTIALLY_REFUNDED"), v.literal("FULLY_REFUNDED"), v.literal("PENDING"), v.literal("FAILED")),
  ),
  fulfillmentStatus: v.optional(v.union(v.literal("NOT_STARTED"), v.literal("IN_PROGRESS"), v.literal("FULFILLED"))),
  cancelled: v.optional(v.boolean()),
  /** When the order was placed, epoch ms. The fake's clock when absent. */
  creationDateMs: v.optional(v.number()),
  lines: v.array(
    v.object({
      /** A SKU NB listed puts the sale on that listing; absent or unknown is a sale NB did not make. */
      sku: v.optional(v.string()),
      title: v.optional(v.string()),
      quantity: v.number(),
      priceCents: v.optional(v.number()),
      listingId: v.optional(v.string()),
    }),
  ),
  /** 0-10 refunds (NEO-903); absent leaves the order with none. */
  refunds: v.optional(v.array(fakeEbayRefundValidator)),
});
type FakeEbayOrder = (typeof fakeEbayOrderValidator)["type"];

/**
 * An order as a spec sends it (`addMyEbayOrder`): a line is the fake's own
 * (a SKU and listing id, or a title for a sale NB did not make), or
 * `listedCardNumber`, a card THIS caller lists on eBay named by its printed
 * number, which the server resolves to the live listing's SKU and listing id
 * (`listedCardForOrder`), exactly one.
 */
export const fakeEbayOrderRequestValidator = v.object({
  ...fakeEbayOrderValidator.fields,
  lines: v.array(
    v.union(
      fakeEbayOrderValidator.fields.lines.element,
      v.object({ listedCardNumber: v.string(), quantity: v.number(), priceCents: v.optional(v.number()) }),
    ),
  ),
});
type FakeEbayOrderRequest = (typeof fakeEbayOrderRequestValidator)["type"];

/** Throws on a policy list the fake would refuse; the fake never sees it. */
export function checkFakeEbayPolicies(policies: FakeEbayPolicy[]): void {
  if (policies.length < 1 || policies.length > MAX_FAKE_EBAY_POLICIES) {
    throw new Error(`Give between 1 and ${MAX_FAKE_EBAY_POLICIES} fulfillmentPolicies`);
  }
  const code = /^[A-Za-z0-9_]{1,64}$/;
  for (const [i, policy] of policies.entries()) {
    if (policy.name.length < 1 || policy.name.length > 64 || /[\u0000-\u001f\u007f]/.test(policy.name)) {
      throw new Error(`fulfillmentPolicies[${i}].name is blank, too long or has a control character`);
    }
    if (policy.services.length < 1 || policy.services.length > 5) {
      throw new Error(`fulfillmentPolicies[${i}].services must hold 1-5`);
    }
    for (const [j, service] of policy.services.entries()) {
      if (!code.test(service.code)) throw new Error(`fulfillmentPolicies[${i}].services[${j}].code is not a service code`);
      if (service.carrier !== undefined && !code.test(service.carrier)) {
        throw new Error(`fulfillmentPolicies[${i}].services[${j}].carrier is not a carrier code`);
      }
      if (!isWholeIn(service.costCents, 0, 100_000)) {
        throw new Error(`fulfillmentPolicies[${i}].services[${j}].costCents must be whole cents`);
      }
    }
  }
}

/** Throws on an order the fake would refuse. */
export function checkFakeEbayOrder(order: FakeEbayOrder): void {
  if (order.orderId !== undefined && !/^[0-9A-Za-z-]{1,64}$/.test(order.orderId)) throw new Error("orderId is not an eBay order id");
  if (order.creationDateMs !== undefined && !(Number.isFinite(order.creationDateMs) && order.creationDateMs > 0 && order.creationDateMs < 8.64e15)) {
    throw new Error("creationDateMs must be epoch milliseconds");
  }
  if (order.lines.length < 1 || order.lines.length > MAX_FAKE_EBAY_ORDER_LINES) {
    throw new Error(`An order carries between 1 and ${MAX_FAKE_EBAY_ORDER_LINES} lines`);
  }
  for (const [i, line] of order.lines.entries()) {
    if (line.sku !== undefined && (line.sku.length < 1 || line.sku.length > FAKE_EBAY_SKU_MAX)) throw new Error(`lines[${i}].sku is blank or too long`);
    if (line.title !== undefined && (line.title.length < 1 || line.title.length > FAKE_EBAY_TITLE_MAX || /[\u0000-\u001f\u007f]/.test(line.title))) {
      throw new Error(`lines[${i}].title is blank, too long or has a control character`);
    }
    if (!isWholeIn(line.quantity, 1, 1_000)) throw new Error(`lines[${i}].quantity must be a whole number from 1 to 1000`);
    if (!isWholeIn(line.priceCents, 0, 10_000_000)) throw new Error(`lines[${i}].priceCents must be whole cents`);
    if (line.listingId !== undefined && !/^\d{1,40}$/.test(line.listingId)) throw new Error(`lines[${i}].listingId must be digits`);
  }
  if (order.refunds !== undefined) {
    if (order.refunds.length > MAX_FAKE_EBAY_ORDER_REFUNDS) throw new Error(`An order carries between 0 and ${MAX_FAKE_EBAY_ORDER_REFUNDS} refunds`);
    for (const [i, refund] of order.refunds.entries()) {
      if (!isWholeIn(refund.amountCents, 1, 10_000_000)) throw new Error(`refunds[${i}].amountCents must be whole cents from 1 to 10000000`);
      if (refund.lineIndex !== undefined && !isWholeIn(refund.lineIndex, 0, order.lines.length - 1)) {
        throw new Error(`refunds[${i}].lineIndex must name one of the order's lines`);
      }
    }
  }
}

/**
 * Throws unless the fake did what was asked. Reads the control result
 * defensively (`fakeBsc` reports failure in its result, it never throws): a
 * failure, or a "skipped" from a module that found no fake to talk to, is a
 * failure here, because the caller already decided this deployment is on it.
 * The message names the fake's own reason (`detail`: its validation answer,
 * already bounded and stripped of control characters by `fakeBsc`, never a
 * key or token) when it sent one, else the transport's `error`: a spec tells
 * "that policy name is already held" from any other 409 by it.
 */
function requireFakeEbayDone(result: unknown, what: string): void {
  const r = (typeof result === "object" && result !== null ? result : {}) as {
    ok?: unknown;
    skipped?: unknown;
    error?: unknown;
    detail?: unknown;
    status?: unknown;
  };
  if (r.ok === false) {
    const reason = typeof r.detail === "string" && r.detail.length > 0 ? r.detail : typeof r.error === "string" ? r.error : "no answer";
    throw new Error(`Fake eBay did not ${what}: ${reason}${typeof r.status === "number" ? ` (${r.status})` : ""}`);
  }
  if (r.skipped === true) {
    throw new Error(`Fake eBay did not ${what}: this deployment has no fake eBay to talk to`);
  }
}

/**
 * The caller's namespace for a fake eBay call, after the testing locks.
 * Throws off a testing deployment, for an anonymous caller, and on a
 * deployment whose eBay is not the fake.
 */
async function callerFakeEbayNamespace(ctx: ActionCtx): Promise<{ userId: string; ns: string }> {
  if (!process.env.TESTING_RESET_SECRET) {
    throw new Error("Fake eBay controls are not enabled on this deployment");
  }
  const userId = await getCurrentUserId(ctx);
  if (!userId) {
    throw new Error("Not authenticated");
  }
  if (!fakeEbayMode()) {
    throw new Error("This deployment does not talk to the fake eBay, so it takes no fake sellers or orders");
  }
  return { userId, ns: fakeBscNamespaceFor(userId, process.env.CONVEX_CLOUD_URL) };
}

/**
 * Mint a one-time consent code for the caller's own fake eBay seller, as the
 * fake's consent screen does when the collector agrees. `seller: "alt"` is
 * the second account ("Agree as another eBay account"). The stand-in consent
 * page (`/testing/fake-ebay/authorize`) calls this; the code then rides back
 * to `/profile/ebay` exactly as eBay's would. `scope` (NEO-1124) is the
 * consent page's own `scope` query parameter, so the fake seller grants what
 * NB asked for.
 */
export const fakeEbayConsent = action({
  args: { seller: v.optional(fakeEbaySellerValidator), scope: v.optional(v.string()) },
  returns: v.object({ code: v.string() }),
  handler: async (ctx, args): Promise<{ code: string }> => {
    const { ns } = await callerFakeEbayNamespace(ctx);
    const minted: unknown = await ctx.runAction(internal.fakeBsc.ebayConsent, {
      ns,
      ...(args.seller !== undefined ? { seller: args.seller } : {}),
      ...(args.scope !== undefined ? { scope: args.scope } : {}),
    });
    requireFakeEbayDone(minted, "mint a consent code");
    const code = (minted as { code?: unknown }).code;
    if (typeof code !== "string" || code.length === 0) {
      throw new Error("Fake eBay did not mint a consent code: it sent none");
    }
    return { code };
  },
});

/**
 * NEO-1124 — put the caller's eBay connection on the consent of before shipped
 * notices: connects their fake seller again without the shipping scope, by the
 * ordinary code exchange, so the connection is unstamped and the eBay panel
 * offers its reconnect. `listing` as the credential seed's: false marks the
 * connection "not syncing"; anything else keeps it listing. `seller` must be
 * the one already connected (a reconnect takes no other account).
 */
export const putMyEbayOnOldConsent = action({
  args: { seller: v.optional(fakeEbaySellerValidator), listing: v.optional(v.boolean()) },
  returns: v.object({ connected: v.boolean() }),
  handler: async (ctx, args): Promise<{ connected: boolean }> => {
    const { userId, ns } = await callerFakeEbayNamespace(ctx);
    const minted: unknown = await ctx.runAction(internal.fakeBsc.ebayConsent, {
      ns,
      ...(args.seller !== undefined ? { seller: args.seller } : {}),
    });
    requireFakeEbayDone(minted, "mint a consent code");
    const code = (minted as { code?: unknown }).code;
    if (typeof code !== "string" || code.length === 0) {
      throw new Error("Fake eBay did not mint a consent code: it sent none");
    }
    const connected = await ctx.runAction(internal.credentials.connectEbay, {
      userId,
      code,
      listing: args.listing === false ? "testOff" : "save",
    });
    if (!connected.ok) throw new Error(`The old-consent connect failed: ${connected.error}`);
    return { connected: true };
  },
});

/**
 * Set up the caller's fake eBay seller: opt it into business policies and/or
 * give it the shipping policies a real seller already has (NB never creates
 * shipping policies). Listing policies imply the opt-in unless `optedIn` says
 * otherwise.
 */
export const setMyEbaySeller = action({
  args: {
    seller: v.optional(fakeEbaySellerValidator),
    optedIn: v.optional(v.boolean()),
    fulfillmentPolicies: v.optional(v.array(fakeEbayPolicyValidator)),
  },
  returns: v.object({ policies: v.number() }),
  handler: async (ctx, args): Promise<{ policies: number }> => {
    const { ns } = await callerFakeEbayNamespace(ctx);
    if (args.fulfillmentPolicies !== undefined) checkFakeEbayPolicies(args.fulfillmentPolicies);
    const done: unknown = await ctx.runAction(internal.fakeBsc.ebaySeller, {
      ns,
      ...(args.seller !== undefined ? { seller: args.seller } : {}),
      ...(args.optedIn !== undefined ? { optedIn: args.optedIn } : {}),
      ...(args.fulfillmentPolicies !== undefined ? { fulfillmentPolicies: args.fulfillmentPolicies } : {}),
    });
    requireFakeEbayDone(done, "set the seller up");
    return { policies: args.fulfillmentPolicies?.length ?? 0 };
  },
});

/**
 * Add one order to the caller's fake eBay seller history, as a buyer's
 * purchase would, so the sales poll has something to find. A line naming a SKU
 * NB listed is a sale of that listing; a line without one is a sale NB did not
 * make, shown with eBay's own title.
 */
export const addMyEbayOrder = action({
  args: { seller: v.optional(fakeEbaySellerValidator), order: fakeEbayOrderRequestValidator },
  returns: v.object({ lines: v.number() }),
  handler: async (ctx, args): Promise<{ lines: number }> => {
    const { ns, userId } = await callerFakeEbayNamespace(ctx);
    const request: FakeEbayOrderRequest = args.order;
    // Everything a spec could get wrong without a lookup is checked FIRST, so
    // a bad order costs no read: the same checks the resolved order gets, with
    // a stand-in for each line that names a number.
    checkFakeEbayOrder({
      ...request,
      lines: request.lines.map((line) =>
        "listedCardNumber" in line
          ? { title: "x", quantity: line.quantity, ...(line.priceCents !== undefined ? { priceCents: line.priceCents } : {}) }
          : line,
      ),
    });
    for (const [i, line] of request.lines.entries()) {
      if ("listedCardNumber" in line) checkListedCardNumber(line.listedCardNumber, `lines[${i}]`);
    }
    const lines: FakeEbayOrder["lines"] = [];
    for (const [i, line] of request.lines.entries()) {
      if (!("listedCardNumber" in line)) {
        lines.push(line);
        continue;
      }
      const where = `lines[${i}]`;
      const found = await ctx.runQuery(internal.testing.listedCardForOrder, {
        ownerId: userId,
        platform: "ebay",
        cardNumber: line.listedCardNumber,
      });
      if (found.matches !== 1 || !found.ebay) throw listedCardRefusal(where, "ebay", found.matches);
      lines.push({
        sku: found.ebay.sku,
        listingId: found.ebay.listingId,
        quantity: line.quantity,
        ...(line.priceCents !== undefined ? { priceCents: line.priceCents } : {}),
      });
    }
    const order: FakeEbayOrder = { ...request, lines };
    checkFakeEbayOrder(order);
    const done: unknown = await ctx.runAction(internal.fakeBsc.ebayOrders, {
      ns,
      ...(args.seller !== undefined ? { seller: args.seller } : {}),
      order,
    });
    requireFakeEbayDone(done, "add the order");
    return { lines: order.lines.length };
  },
});

/** What `readMyEbayItem` shows of one listed item. */
export interface MyEbayItemRead {
  packageType: string | null;
  weightOz: number | null;
  cardThickness: string | null;
}

/**
 * NEO-773 — what NB sent eBay for one of the caller's listed cards: the
 * inventory item's package type, its weight in ounces and the first value of
 * its "Card Thickness" aspect (null where it is absent). The card is named by
 * its printed number, resolved against the caller's own live eBay listings
 * (`resolveListedCard`), exactly one. Read-only, through the same eBay client
 * NB lists with. Locked like the other fake eBay controls; the fake eBay's own
 * namespace for the caller is the one the session reaches.
 */
export const readMyEbayItem = action({
  args: { cardNumber: v.string() },
  returns: v.object({
    packageType: v.union(v.string(), v.null()),
    weightOz: v.union(v.number(), v.null()),
    cardThickness: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args): Promise<MyEbayItemRead> => {
    const { userId } = await callerFakeEbayNamespace(ctx);
    checkListedCardNumber(args.cardNumber, "cardNumber");
    const found = await ctx.runQuery(internal.testing.listedCardForOrder, {
      ownerId: userId,
      platform: "ebay",
      cardNumber: args.cardNumber,
    });
    if (found.matches !== 1 || !found.ebay) throw listedCardRefusal("cardNumber", "ebay", found.matches);
    const opened = await openEbaySellerSession(ctx, userId);
    if (!opened.ok) throw new Error(`Could not open the eBay session: ${opened.failure.message}`);
    const read = await getInventoryItem(ctx, opened.value, found.ebay.sku);
    if (!read.ok) throw new Error(`Could not read the eBay item: ${read.failure.message}`);
    if (read.value === null) throw new Error("eBay has no item for that listing");
    const { packageType, weight, aspects } = read.value;
    return {
      packageType,
      weightOz: weight !== null && weight.unit === "OUNCE" ? weight.value : null,
      cardThickness: aspects["Card Thickness"]?.[0] ?? null,
    };
  },
});

// ── NEO-749: the fake MySlabs' test controls ───────────────────────────────
//
// What a spec does on its own fake MySlabs seller: connect it, read the slabs
// NB listed there, and mark one sold. Locked like the fake eBay controls above:
// each one is public only because the E2E test page must reach it, throws where
// `TESTING_RESET_SECRET` is unset (production) and for an anonymous caller,
// acts on the caller's own namespace (derived from the verified subject; there
// is no namespace argument to spoof), and refuses a deployment whose MySlabs is
// not the fake (`myslabsConfig()` is null or not `fake` there). The fake's
// client pair is a fixed public constant, so nothing secret passes through.

/** Whether this deployment's MySlabs is the fake. `myslabsConfig()` is only ever `fake` beside the testing flag and the fake BSC. */
export function fakeMyslabsMode(): boolean {
  return myslabsConfig()?.environment === "fake";
}

/** The sale events a spec may mark on a fake slab: MySlabs' own three words. */
export const fakeMyslabsEventValidator = v.union(
  v.literal("SOLD_PAYMENT_PENDING"),
  v.literal("PAYMENT_COMPLETE"),
  v.literal("NON_PAYMENT"),
);

/** A slab id as the fake issues them: a positive whole number, as text. */
const FAKE_MYSLABS_SLAB_ID = /^[1-9][0-9]{0,15}$/;

/** Throws the fake's own reason (`fakeBsc` bounds it and keeps keys out of it) when a control did not run. */
function requireFakeMyslabsDone(result: unknown, what: string): void {
  const r = (typeof result === "object" && result !== null ? result : {}) as {
    ok?: unknown;
    skipped?: unknown;
    error?: unknown;
    detail?: unknown;
    status?: unknown;
  };
  if (r.ok === false) {
    const reason = typeof r.detail === "string" && r.detail.length > 0 ? r.detail : typeof r.error === "string" ? r.error : "no answer";
    throw new Error(`Fake MySlabs did not ${what}: ${reason}${typeof r.status === "number" ? ` (${r.status})` : ""}`);
  }
  if (r.skipped === true) {
    throw new Error(`Fake MySlabs did not ${what}: this deployment has no fake MySlabs to talk to`);
  }
}

/** The caller's namespace for a fake MySlabs call, after the testing locks. */
async function callerFakeMyslabsNamespace(ctx: ActionCtx): Promise<{ userId: string; ns: string }> {
  if (!process.env.TESTING_RESET_SECRET) {
    throw new Error("Fake MySlabs controls are not enabled on this deployment");
  }
  const userId = await getCurrentUserId(ctx);
  if (!userId) {
    throw new Error("Not authenticated");
  }
  if (!fakeMyslabsMode()) {
    throw new Error("This deployment does not talk to the fake MySlabs, so it takes no fake sellers or slabs");
  }
  return { userId, ns: fakeBscNamespaceFor(userId, process.env.CONVEX_CLOUD_URL) };
}

/**
 * The caller's own fake MySlabs key, as a seller pastes it (base64 of
 * `client_id:client_secret`), for a spec that types it into the Credentials
 * panel. The fake's pair for the namespace is a fixed public constant.
 */
export const getMyFakeMyslabsKey = action({
  args: {},
  returns: v.object({ key: v.string() }),
  handler: async (ctx): Promise<{ key: string }> => {
    const { ns } = await callerFakeMyslabsNamespace(ctx);
    const minted: { key: string } = await ctx.runAction(internal.fakeBsc.myslabsClient, { ns });
    return minted;
  },
});

/**
 * Connect the caller's own fake MySlabs seller, as pasting its key in the
 * Credentials panel and pressing Save key does (`myslabsConnect.saveKey`):
 * the same connect, listing on, and the same drain kick.
 */
export const connectMyFakeMyslabsSeller = action({
  args: {},
  returns: v.object({ connected: v.literal(true) }),
  handler: async (ctx): Promise<{ connected: true }> => {
    const { userId, ns } = await callerFakeMyslabsNamespace(ctx);
    const minted: { key: string } = await ctx.runAction(internal.fakeBsc.myslabsClient, { ns });
    const result = await ctx.runAction(internal.credentials.connectMyslabs, {
      userId,
      key: minted.key,
      listing: "save",
    });
    if (!result.ok) throw new Error(`Fake MySlabs did not connect: ${result.error}`);
    await ctx.runMutation(internal.myslabsConnect.kickMyslabsDrain, { ownerId: userId });
    return { connected: true };
  },
});

/**
 * Move one of the caller's slabs on the fake MySlabs through a sale: sold and
 * awaiting payment, paid, or the buyer never paying. The fake answers 404 for
 * a slab that is not the caller's and 409 for a move that does not apply; both
 * throw here. NB sees it on its next sales poll (`pollMySalesNow`).
 */
export const markMyMyslabsSlab = action({
  args: { slabId: v.string(), event: fakeMyslabsEventValidator },
  returns: v.object({ slabId: v.string(), event: fakeMyslabsEventValidator }),
  handler: async (ctx, args): Promise<{ slabId: string; event: typeof args.event }> => {
    const { ns } = await callerFakeMyslabsNamespace(ctx);
    if (!FAKE_MYSLABS_SLAB_ID.test(args.slabId)) throw new Error("slabId must be a whole number");
    const done: unknown = await ctx.runAction(internal.fakeBsc.myslabsMark, {
      ns,
      slabId: Number(args.slabId),
      event: args.event,
    });
    requireFakeMyslabsDone(done, "mark the slab");
    return { slabId: args.slabId, event: args.event };
  },
});

/**
 * NEO-810 — ship one of the caller's fake BuySportsCards orders (READY_TO_SHIP
 * becomes SHIPPED) with a tracking number, so NB's next sales poll reads the
 * shipment off the status change. The order is named by `orderNo` (the one the
 * spec gave `addMyBscOrder`) or `orderId`, exactly one. The fake takes junk
 * tracking numbers on purpose: NB's own check (8-40 letters and digits) is what
 * a spec proves. Throws when the fake refuses (404 unknown order, 409 a status
 * that does not ship).
 */
export const shipMyBscOrder = action({
  args: {
    orderNo: v.optional(v.string()),
    orderId: v.optional(v.string()),
    trackingNumber: v.string(),
    shippedDateMs: v.optional(v.number()),
  },
  returns: v.object({ shipped: v.boolean() }),
  handler: async (ctx, args) => {
    const ns = await callerFakeBscNamespace(ctx);
    const done: FakeBscControlResult = await ctx.runAction(internal.fakeBsc.shipOrder, { ns, ...args });
    requireFakeBscDone(done, "ship the order");
    return { shipped: true };
  },
});

/**
 * NEO-810 — add one shipping fulfilment to one of the caller's fake eBay
 * orders (the `orderId` the spec gave `addMyEbayOrder`): the order becomes
 * FULFILLED and NB's next sales poll finds it modified, with a fulfilment to
 * read. `carrierCode` is eBay's own word ("USPS", "UPS", "FEDEX", "DHL", or
 * any other, which NB stores as "other").
 */
export const fulfilMyEbayOrder = action({
  args: {
    seller: v.optional(fakeEbaySellerValidator),
    orderId: v.string(),
    trackingNumber: v.string(),
    carrierCode: v.string(),
    shippedDateMs: v.optional(v.number()),
  },
  returns: v.object({ fulfilled: v.boolean() }),
  handler: async (ctx, args) => {
    const { ns } = await callerFakeEbayNamespace(ctx);
    const done: unknown = await ctx.runAction(internal.fakeBsc.ebayFulfillment, { ns, ...args });
    requireFakeEbayDone(done, "fulfil the order");
    return { fulfilled: true };
  },
});

/**
 * NEO-810 — set the tracking number on one of the caller's PAID fake MySlabs
 * slabs. MySlabs reports no carrier and no shipped date, so NB's page shows a
 * guessed carrier link and no date. The fake answers 404 for a slab that is not
 * the caller's and 409 for one that is not paid; both throw here.
 */
export const setMyMyslabsTracking = action({
  args: { slabId: v.string(), trackingNumber: v.string() },
  returns: v.object({ set: v.boolean() }),
  handler: async (ctx, args) => {
    const { ns } = await callerFakeMyslabsNamespace(ctx);
    if (!FAKE_MYSLABS_SLAB_ID.test(args.slabId)) throw new Error("slabId must be a whole number");
    const done: unknown = await ctx.runAction(internal.fakeBsc.myslabsTracking, {
      ns,
      slabId: Number(args.slabId),
      trackingNumber: args.trackingNumber,
    });
    requireFakeMyslabsDone(done, "set the tracking number");
    return { set: true };
  },
});

/**
 * Put the caller's fake MySlabs seller on vacation, or bring it back (NEO-819).
 * While it is on, the fake answers an empty list to the for-sale and no-status
 * reads of `GET my/slabs`, as MySlabs does for a seller on vacation. Off by
 * default; the fake's reset (a pass's seed) clears it, and a spec that turns it
 * on turns it off before it ends.
 */
export const setMyMyslabsVacation = action({
  args: { on: v.boolean() },
  returns: v.object({ on: v.boolean() }),
  handler: async (ctx, args): Promise<{ on: boolean }> => {
    const { ns } = await callerFakeMyslabsNamespace(ctx);
    const done: unknown = await ctx.runAction(internal.fakeBsc.myslabsVacation, { ns, on: args.on });
    requireFakeMyslabsDone(done, "set vacation mode");
    return { on: args.on };
  },
});

/**
 * The slabs on the caller's fake MySlabs seller, newest first (at most
 * `MAX_FAKE_MYSLABS_SLABS`): what NB listed there, for a spec to read.
 */
export const listMyMyslabsSlabs = action({
  args: {},
  returns: v.object({
    total: v.number(),
    slabs: v.array(
      v.object({
        id: v.string(),
        title: v.string(),
        status: v.string(),
        externalId: v.string(),
        priceCents: v.number(),
        shippingCents: v.number(),
        minimumOfferCents: v.optional(v.number()),
      }),
    ),
  }),
  handler: async (
    ctx,
  ): Promise<{
    total: number;
    slabs: Array<{
      id: string;
      title: string;
      status: string;
      externalId: string;
      priceCents: number;
      shippingCents: number;
      minimumOfferCents?: number;
    }>;
  }> => {
    const { ns } = await callerFakeMyslabsNamespace(ctx);
    const done = await ctx.runAction(internal.fakeBsc.myslabsSlabs, { ns });
    requireFakeMyslabsDone(done, "list the slabs");
    if (!done.ok) throw new Error("Fake MySlabs did not list the slabs: no answer");
    return { total: done.total, slabs: done.slabs.map((s) => ({ ...s, id: String(s.id) })) };
  },
});

/**
 * End one of the caller's slabs the way the collector would on MySlabs: the
 * adapter's own `DELETE /slabs/{id}` through the caller's own MySlabs seller
 * session (the one the listing drain uses), so the fake scopes it to the
 * caller's account and answers 404 for a slab that is not theirs (an
 * already-gone slab counts as ended). Throws when there is no connected
 * seller session or MySlabs refuses (403: sold or being paid for).
 */
export const endMyMyslabsSlab = action({
  args: { slabId: v.string() },
  returns: v.object({ slabId: v.string(), alreadyGone: v.boolean() }),
  handler: async (ctx, args): Promise<{ slabId: string; alreadyGone: boolean }> => {
    const { userId } = await callerFakeMyslabsNamespace(ctx);
    if (!FAKE_MYSLABS_SLAB_ID.test(args.slabId)) throw new Error("slabId must be a whole number");
    const opened = await openMyslabsSellerSession(ctx, userId);
    if (!opened.ok) throw new Error(`Fake MySlabs did not end the slab: ${opened.failure.kind}`);
    const ended = await deleteSlab(ctx, opened.value, args.slabId);
    if (!ended.ok) {
      const { kind, httpStatus, detail } = ended.failure;
      throw new Error(`Fake MySlabs did not end the slab: ${detail ?? kind}${httpStatus !== undefined ? ` (${httpStatus})` : ""}`);
    }
    return { slabId: args.slabId, alreadyGone: ended.value.alreadyGone };
  },
});

/**
 * Run the caller's sales poll now, for one marketplace, and answer when it has
 * finished, so a spec does not wait out the 15-minute cron. It is the cron's
 * own poll for the caller alone (`pollOwnerGuarded`, under the owner's poll
 * lease: a poll already running is waited out for up to 30 s, then this
 * throws "already running"); when the cron's poll lands first the orders are
 * already stored and this reads none new. A poll that
 * ended in an error throws, so the hop prints a failure rather than a count.
 * Refuses a deployment on the real marketplace it names.
 */
const POLL_NOW_WAIT_MS = 30_000;

/**
 * Why a poll on demand is refused for this platform on this deployment, or
 * null when it may run (the deployment talks to that platform's fake). A
 * switch: MySlabs (NEO-749) answers on its own mode and never reads BSC's or
 * eBay's.
 */
function pollOnDemandRefusal(platform: Doc<"marketplaceListingStates">["platform"]): string | null {
  switch (platform) {
    case "bsc":
      return fakeBscMode() ? null : "This deployment talks to the real BuySportsCards, so it takes no poll on demand";
    case "ebay":
      return fakeEbayMode() ? null : "This deployment does not talk to the fake eBay, so it takes no poll on demand";
    case "myslabs":
      return fakeMyslabsMode() ? null : "This deployment does not talk to the fake MySlabs, so it takes no poll on demand";
  }
}

export const pollMySalesNow = action({
  args: { platform: listingPlatformValidator },
  returns: v.object({ ordersRead: v.number(), ordersStored: v.number(), linesApplied: v.number() }),
  handler: async (ctx, args): Promise<{ ordersRead: number; ordersStored: number; linesApplied: number }> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("The sales poll control is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    const pollRefusal = pollOnDemandRefusal(args.platform);
    if (pollRefusal !== null) throw new Error(pollRefusal);
    // The cron's poll for the same owner may be running: wait for it (its
    // orders are then stored and this reads none new) rather than overlap it.
    const report = await pollOwnerGuarded(
      ctx,
      { ownerId: userId, platform: args.platform },
      { waitMs: POLL_NOW_WAIT_MS },
    );
    if (report === null) throw new Error("A sales check is already running; press again in a moment");
    if (report.error !== null) throw new Error(`The sales check failed: ${report.error}`);
    return { ordersRead: report.ordersRead, ordersStored: report.ordersStored, linesApplied: report.linesApplied };
  },
});

/** NEO-1118: the fake refuses a notice until the seller's subscription has landed. */
export const EBAY_ORDER_NOTICE_ATTEMPTS = 6;
export const EBAY_ORDER_NOTICE_RETRY_MS = 1_000;

/** How `sendMyEbayOrderNotice` waits between attempts; a test replaces `sleep`. */
export const ebayOrderNoticeClock = {
  sleep: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * NEO-1118 — eBay telling NB about one of the caller's fake orders: asks the
 * fake for the signed notice (`topic`, ORDER_CONFIRMATION when absent;
 * NEO-1124's ITEM_MARKED_SHIPPED needs the order fulfilled first,
 * `fulfilMyEbayOrder`) and POSTs that exact body,
 * with its `X-EBAY-SIGNATURE`, to this deployment's own order notice endpoint,
 * as eBay would. It never polls or nudges itself, so a spec that waits for the
 * sale afterwards proves the real path. Answers only the endpoint's status; the
 * endpoint also answers 200 to a notice it drops.
 *
 * The spec needs listing ON for eBay (seed with `listing: true`): a seller
 * seeded `testOff` is never nudged, though the endpoint still answers 200.
 *
 * It first subscribes the caller (`ensureOrderNotices`), because a seeded
 * connection, unlike Connect in the UI, schedules no subscription.
 */
export const sendMyEbayOrderNotice = action({
  args: { orderId: v.string(), topic: v.optional(fakeEbayNoticeTopicValidator) },
  returns: v.object({ status: v.number() }),
  handler: async (ctx, args): Promise<{ status: number }> => {
    const { ns, userId } = await callerFakeEbayNamespace(ctx);
    checkFakeEbayOrder({ orderId: args.orderId, lines: [{ quantity: 1 }] });
    const endpoint = ebaySiteEndpointUrl(EBAY_ORDER_NOTICE_ROUTE);
    if (endpoint === null) throw new Error("This deployment has no site URL to send an order notice to");

    const subscribed: string = await ctx.runAction(internal.ebayOrderNotices.ensureOrderNotices, { ownerId: userId });

    let made: unknown;
    for (let attempt = 1; ; attempt += 1) {
      made = await ctx.runAction(internal.fakeBsc.ebayOrderNotice, {
        ns,
        orderId: args.orderId,
        ...(args.topic !== undefined ? { topic: args.topic } : {}),
      });
      if ((made as { status?: unknown }).status !== 409) break;
      if (attempt >= EBAY_ORDER_NOTICE_ATTEMPTS) {
        throw new Error(
          args.topic === "ITEM_MARKED_SHIPPED"
            ? `The fake eBay would not make a shipped notice (subscribe: ${subscribed}): it needs a fulfilled order and a seller connected with the shipping scope`
            : `The fake eBay has no order notice subscription for this seller (subscribe: ${subscribed}); connect eBay, then send the notice again`,
        );
      }
      await ebayOrderNoticeClock.sleep(EBAY_ORDER_NOTICE_RETRY_MS);
    }
    requireFakeEbayDone(made, "make the order notice");
    const { body, signature } = made as { body: string; signature: string };
    // A fake without this topic answers an order notice, which would bring the
    // same poll and let a shipped spec pass on the wrong notice (NEO-1124).
    if (args.topic !== undefined && !body.includes(`"topic":"${args.topic}"`)) {
      throw new Error(`The fake eBay made another notice, not ${args.topic}: deploy a fake that has it`);
    }

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "x-ebay-signature": signature },
        body,
      });
    } catch {
      throw new Error("The order notice endpoint could not be reached");
    }
    return { status: response.status };
  },
});

/**
 * NEO-552 — the scripted reset's fake BSC step (`e2e-baseline.sh reset`):
 * clears every namespace this deployment owns on the fake (`<slug>-`), so
 * a new pass starts with no listings, photos, orders or faults from the last.
 * The fake keeps the catalogue misses (the recorder's to-do list) until they
 * are recorded.
 * Internal: reached only by `convex run` with deploy credentials, so the fake's
 * keys stay on the deployment and never touch the runner. A deployment that
 * talks to the real BSC has nothing to clear and says so.
 *
 * The BSC call breaker is not cleared here: the scripted reset clears it with
 * the rest of the deployment's tables (`selectorOptions.resetSetBuilderData`).
 */
export const resetFakeBscForDeploymentFromCli = internalAction({
  args: {},
  returns: v.object({ fake: v.boolean(), prefix: v.optional(v.string()) }),
  handler: async (ctx) => {
    if (!process.env.TESTING_RESET_SECRET || !fakeBscMode()) {
      return { fake: false };
    }
    const prefix = fakeBscPrefixFor(process.env.CONVEX_CLOUD_URL);
    const done: FakeBscControlResult = await ctx.runAction(internal.fakeBsc.resetPrefix, { prefix });
    requireFakeBscDone(done, "clear this deployment's accounts");
    return { fake: true, prefix };
  },
});

/** How many users one fake-session cleanup reads (a preview has a dozen). */
export const FAKE_BSC_CLEANUP_MAX_USERS = 200;

/**
 * NEO-552 — the users whose fake BSC sessions `credentials.deleteFakeSessionsFromCli`
 * deletes: every `userProfiles` row on this deployment, with or without a
 * saved BSC flag (a per-user reset can drop the flag while the session
 * stays). Only ids leave this query. Bounded; `truncated` says more exist.
 * Internal, and empty where the testing flag is unset (production).
 */
export const fakeBscCleanupUserIds = internalQuery({
  args: {},
  returns: v.object({ userIds: v.array(v.string()), truncated: v.boolean() }),
  handler: async (ctx) => {
    if (!process.env.TESTING_RESET_SECRET) return { userIds: [], truncated: false };
    const rows = await ctx.db.query("userProfiles").take(FAKE_BSC_CLEANUP_MAX_USERS + 1);
    const userIds = [...new Set(rows.slice(0, FAKE_BSC_CLEANUP_MAX_USERS).map((row) => row.userId))];
    return { userIds, truncated: rows.length > FAKE_BSC_CLEANUP_MAX_USERS };
  },
});

/**
 * Flag the caller's own credential entry as needing re-authentication (NEO-141).
 *
 * Exists solely so E2E can reach the new sixth panel state. That state is the
 * headline UX of NEO-141 — the thing that turns NEO-140's silent wipe into
 * something a user can understand and recover from — and it is otherwise
 * untestable end-to-end: `needsReauth` is set in exactly one place, when the
 * browser service answers `reauth_required`, which requires a session that
 * genuinely exists but is dead. No UI action produces it, and the only organic
 * route is waiting out a 24h BSC refresh token. Faking the assertion in a flow
 * would be worse than having no flow, so the hook is real instead.
 *
 * Safety, in the same shape as the other helpers in this file:
 *   - fails closed in production (`TESTING_RESET_SECRET` is unset there);
 *   - only ever touches the CALLER's own row — no userId argument exists;
 *   - sets a boolean that can do nothing worse than prompt a sign-in. It grants
 *     no access, reads no secret, and cannot delete a credential.
 */
export const markSiteNeedsReauth = mutation({
  args: { site: v.string() },
  returns: v.object({ updated: v.boolean() }),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test re-auth flagging is not enabled on this deployment");
    }

    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }

    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (!profile?.siteCredentials) {
      return { updated: false };
    }

    const entry = profile.siteCredentials.find((c) => c.site === args.site);
    if (!entry) {
      return { updated: false };
    }

    await ctx.db.patch(profile._id, {
      siteCredentials: profile.siteCredentials.map((c) =>
        c.site === args.site
          ? { ...c, needsReauth: true, needsReauthSince: Date.now() }
          : c,
      ),
    });
    return { updated: true };
  },
});

/** NEO-433: stands in for a drain run the platform killed: a real scheduled function that really fails. */
export const failLikeAKilledDrain = internalAction({
  args: {},
  returns: v.null(),
  handler: async () => {
    throw new Error("E2E fixture: a drain run the platform killed");
  },
});

/** The step a killed run's ledger shows as working: BSC's send, eBay's item upload, MySlabs' publish (NEO-749). */
function killedDrainStepKind(platform: Doc<"marketplaceListingStates">["platform"]): "send" | "items" | "publish" {
  switch (platform) {
    case "bsc":
      return "send";
    case "ebay":
      return "items";
    case "myslabs":
      return "publish";
  }
}

/** NEO-433: how long the killed run below reads as running, so an open status page sees it flip. */
const KILLED_DRAIN_TICK_MS = 3000;

/**
 * NEO-433 — the state a drain run the platform killed leaves behind, on the
 * CALLER's own row: the lease held and their newest sync record running, both
 * under one token and linked to a function that fails, with the real watcher
 * on it. A kill can't be produced on demand, and the real 100 s grace is far
 * past any spec's budget, so the watcher runs with no grace.
 *
 * Why this is safe as a public mutation: it throws where TESTING_RESET_SECRET
 * is unset (production), it takes no owner (only the caller's rows), and it
 * refuses while a real run holds the lease, so it never takes one from a run.
 * It touches no outbox row and sends nothing itself. A kick landing on the held
 * lease is honoured when the lease clears: a real drain, on the caller's row only.
 */
export const seedMyTestKilledDrain = mutation({
  args: { platform: listingPlatformValidator },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("The killed-drain fixture is not enabled on this deployment");
    }
    const ownerId = await getCurrentUserId(ctx);
    if (!ownerId) throw new Error("Not authenticated");
    const state = await ctx.db
      .query("marketplaceListingStates")
      .withIndex("by_owner_platform", (q) => q.eq("ownerId", ownerId).eq("platform", args.platform))
      .unique();
    if (!state) throw new Error("The killed-drain fixture needs a listing platform");
    const now = Date.now();
    if (state.drainLeaseToken !== undefined && (state.drainLeaseExpiresAt ?? 0) > now) {
      throw new Error("A drain is running; the killed-drain fixture never takes its lease");
    }
    const record = await ctx.db
      .query("marketplaceListingSyncs")
      .withIndex("by_owner_platform_run", (q) => q.eq("ownerId", ownerId).eq("platform", args.platform))
      .order("desc")
      .first();
    if (!record) throw new Error("The killed-drain fixture needs a set that has synced");
    const leaseToken = newToken();
    const fnId = await ctx.scheduler.runAfter(0, internal.testing.failLikeAKilledDrain, {});
    await ctx.db.patch(state._id, {
      drainLeaseToken: leaseToken,
      drainLeaseExpiresAt: now + DRAIN_LEASE_MS,
      drainLeaseFor: undefined,
      lastUpdated: now,
    });
    await ctx.db.patch(record._id, {
      status: "running",
      leaseToken,
      leaseExpiresAt: now + DRAIN_LEASE_MS,
      lastRunAt: now,
      progress: { runStartedAt: now, steps: [{ kind: killedDrainStepKind(args.platform), status: "working" }] },
      lastUpdated: now,
    });
    await ctx.scheduler.runAfter(KILLED_DRAIN_TICK_MS, internal.listingDrain.watchDrainRun, {
      ownerId,
      platform: args.platform,
      leaseToken,
      fnId,
      graceMs: 0,
      tickMs: KILLED_DRAIN_TICK_MS,
    });
    return null;
  },
});

/**
 * Materialise a "collecting" placeholder run owned by the CALLER, so an E2E flow
 * has something real to abort (NEO-170 admin operability).
 *
 * Exists for the same reason `markSiteNeedsReauth` does: the state the flow needs
 * to assert against is otherwise unreachable from the UI in test time. Reaching a
 * genuine collecting run means opening a scanner session and uploading an image
 * to GCS through a signed policy — a real object, a real `/process-entry`, and
 * minutes of Cloud Run work — none of which the abort flow is testing. What it
 * IS testing is that an admin can see another user's run and stop it, and that
 * needs precisely one row.
 *
 * Deliberately **not** a call to `startPlaceholderStream`, for two reasons. That
 * mutation enforces the per-user active-job cap, so a suite that left a run
 * behind would start failing its own fixture; and it belongs to the product
 * surface, which should not grow a test-only bypass. This writes the row it
 * needs directly, in the same shape `startPlaceholderStream` writes — including
 * the job prefix as `objectPath`, built with the shared helper rather than
 * hand-formatted, so the fixture cannot drift from the real thing.
 *
 * No images and no GCS: the row references a prefix under which nothing was ever
 * uploaded, which is exactly what an abandoned session looks like anyway.
 *
 * Safety, in the same shape as the other helpers in this file:
 *   - fails closed in production (`TESTING_RESET_SECRET` is unset there);
 *   - only ever creates a row owned by the CALLER — there is no userId argument
 *     to spoof, so it cannot be used to plant a job on someone else;
 *   - creates an EMPTY run. It enqueues nothing, so it spends no Vision or model
 *     budget, and the idle sweep closes it within the hour even if the flow that
 *     made it never aborts it.
 */
export const seedMyTestPlaceholderStream = mutation({
  args: {},
  returns: v.object({ jobId: v.string() }),
  handler: async (ctx) => {
    // Fail closed in production: the enabling flag is unset there.
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test placeholder seeding is not enabled on this deployment");
    }

    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    if (!CLERK_USER_ID_RE.test(userId)) {
      // Same check the real mint makes: this value becomes a literal object-path
      // segment, so refuse to build one from an unexpected shape even here.
      throw new Error("Unexpected user id shape");
    }

    const jobId = crypto.randomUUID();
    const now = Date.now();
    await ctx.db.insert("placeholderJobs", {
      jobId,
      userId,
      objectPath: placeholderJobPrefix(userId, jobId),
      createdAt: now,
      mode: "stream",
      status: "collecting",
      startedAt: now,
      totalImages: 0,
      processedImages: 0,
      failedImages: 0,
      rejectedEntries: 0,
      nextEntryIndex: 0,
      lastActivityAt: now,
    });

    return { jobId };
  },
});

/**
 * NEO-411 — a run holding one photo that never got read, for the spec that
 * proves a failed photo ends on screen and can be sent again.
 *
 * A photo the heavy service never answers is minutes of real spend and cannot
 * be made to happen on cue, so this writes the end state directly: an open
 * scanner run (the same row `seedMyTestPlaceholderStream` writes), one photo
 * marked failed with PHOTO_TIMED_OUT, and the intake run that shows it, homed
 * in the caller's Main. Nothing was uploaded under the photo's key, so Try
 * again sends it to the fast service, which answers "no such photo" at once
 * and the photo ends failed again: the real retry path, end to end, at no
 * model cost.
 *
 * Same safety as the seed above: fails closed in production, writes only rows
 * owned by the CALLER, and leaves an open run the idle sweep closes. Callers
 * cancel their active runs first (the page does), for the 2-active cap.
 */
export const seedMyTestFailedPhotoRun = mutation({
  args: {},
  returns: v.object({ runId: v.id("intakeRuns"), jobId: v.string(), originalName: v.string() }),
  handler: async (ctx) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test placeholder seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    if (!CLERK_USER_ID_RE.test(userId)) throw new Error("Unexpected user id shape");

    const jobId = crypto.randomUUID();
    const now = Date.now();
    const originalName = `never-read-${jobId.slice(0, 8)}.jpg`;
    await ctx.db.insert("placeholderJobs", {
      jobId,
      userId,
      objectPath: placeholderJobPrefix(userId, jobId),
      createdAt: now,
      mode: "stream",
      status: "collecting",
      startedAt: now,
      totalImages: 1,
      processedImages: 0,
      failedImages: 1,
      rejectedEntries: 0,
      nextEntryIndex: 1,
      lastActivityAt: now,
    });
    await ctx.db.insert("placeholderImages", {
      jobId,
      userId,
      entryIndex: 0,
      originalName,
      status: "failed",
      escalated: true,
      errorCode: "PHOTO_TIMED_OUT",
      errorDetail: "seeded for E2E: no answer from the heavy preprocess service",
      queuedAt: now,
      escalatedAt: now,
      heavyStartedAt: now,
      settledAt: now,
    });
    const homeId = await getOrCreateMain(ctx, userId);
    const runId = await ctx.db.insert("intakeRuns", {
      userId,
      jobId,
      homeId,
      createdAt: now,
      lastActivityAt: now,
    });
    return { runId, jobId, originalName };
  },
});

/**
 * NEO-481 — turn one of the caller's REAL, already-uploaded scans into a
 * failed photo, as a 502 or a timeout from `/process-entry` leaves it, so a
 * spec can prove "Crop by hand" rescues it live (read again, paired, matched).
 * Preprocess always falls back to some crop, so no fixture fails by itself.
 *
 * What it writes, and only that: the image row goes `failed` with
 * `PROCESS_ENTRY_FAILED` and a seeded detail, every field a read or an edit
 * wrote is cleared (identity, side, orientation, text count, hash, crop box,
 * edits), and the job's counters move one photo to failed. The scan's
 * `extracted/` original is left in GCS: that is what the hand crop renders
 * from. Pairing then re-runs (forced, so a finished batch re-pairs too), which
 * drops the photo from its pair, as a real failure would never have paired it;
 * the intake run's matches follow through the pairing writer.
 *
 * `file` is the photo's `originalName`, which must name exactly one photo of
 * the job. `jobId` is optional: without it, the caller's most recently active
 * job. Accepted on a photo already uploaded (`queued`, `processing` or
 * `done`); a work item still in flight then settles into a terminal row and
 * is ignored, as the pipeline ignores any late completion.
 *
 * Same safety as the seeds above: fails closed in production (no
 * TESTING_RESET_SECRET), signed in, and only the CALLER's own job and photo.
 * It writes no new rows, so whatever clears the job (the global E2E reset's
 * `resetPlaceholderJobsBatch`, or the upload page's cancel-first) clears it.
 */
export const failMyTestPlaceholderEntry = mutation({
  args: { file: v.string(), jobId: v.optional(v.string()) },
  returns: v.object({
    jobId: v.string(),
    entryIndex: v.number(),
    runId: v.union(v.id("intakeRuns"), v.null()),
  }),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test placeholder seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    if (!CLERK_USER_ID_RE.test(userId)) throw new Error("Unexpected user id shape");

    const job = args.jobId
      ? await ctx.db
          .query("placeholderJobs")
          .withIndex("by_job", (q) => q.eq("jobId", args.jobId as string))
          .unique()
      : await ctx.db
          .query("placeholderJobs")
          .withIndex("by_user", (q) => q.eq("userId", userId))
          .order("desc")
          .first();
    if (!job || job.userId !== userId) throw new Error("No batch of yours to fail a photo in");

    const named = (
      await ctx.db
        .query("placeholderImages")
        .withIndex("by_job_and_index", (q) => q.eq("jobId", job.jobId))
        .collect()
    ).filter((image) => image.originalName === args.file);
    if (named.length !== 1) {
      throw new Error(`Expected one photo named ${args.file} in this batch, found ${named.length}`);
    }
    const image = named[0];
    if (image.userId !== userId) throw new Error("No batch of yours to fail a photo in");
    if (image.status !== "queued" && image.status !== "processing" && image.status !== "done") {
      throw new Error(`Only an uploaded photo can be failed (this one is ${image.status})`);
    }

    const now = Date.now();
    await ctx.db.patch(image._id, {
      status: "failed",
      errorCode: "PROCESS_ENTRY_FAILED",
      errorDetail: "seeded for E2E: preprocess /process-entry answered 502",
      settledAt: now,
      workId: undefined,
      players: undefined,
      team: undefined,
      cardNumber: undefined,
      side: undefined,
      sideByUser: undefined,
      rotationDegrees: undefined,
      orientConfidence: undefined,
      textCount: undefined,
      croppedSource: undefined,
      dhash: undefined,
      outputExtension: undefined,
      pairStatus: undefined,
      edit: undefined,
      autoCrop: undefined,
      edits: undefined,
      pendingEdit: undefined,
    });
    await ctx.db.patch(job._id, {
      processedImages: Math.max(0, (job.processedImages ?? 0) - (image.status === "done" ? 1 : 0)),
      failedImages: (job.failedImages ?? 0) + 1,
      lastActivityAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.placeholderPairing.runPairing, {
      jobId: job.jobId,
      userId,
      final: false,
      force: true,
    });
    const run = await ctx.db
      .query("intakeRuns")
      .withIndex("by_job", (q) => q.eq("jobId", job.jobId))
      .first();
    return { jobId: job.jobId, entryIndex: image.entryIndex, runId: run?._id ?? null };
  },
});

/**
 * NEO-441 — a run holding four read photos that no pair claims, for the spec
 * that drives the Pairing & matching column's pair-by-hand button. Real photos pair
 * themselves, so a spec cannot keep two of them loose; this writes the state
 * after reading directly: an open scanner run, four photos `done` with nothing
 * read off them (no side, no number, no player) and no pair row. Nothing here
 * schedules `runPairing`, so nothing pairs them before the collector does.
 *
 * Same safety as the seeds above: fails closed in production, writes only rows
 * owned by the CALLER, spends no model budget, and leaves an open run the idle
 * sweep closes. Callers cancel their active runs first (the page does).
 *
 * NEO-943 — `matchingPair` adds one more card the matcher has not answered yet:
 * two more read photos (matching-front.jpg, matching-back.jpg) in one manual
 * pair, and no match row, so the Pairing & matching column holds both kinds of
 * tile at once. A real pair is matched within moments, so a spec cannot look at
 * one. The run is left as pairing leaves it (`matchScheduled`, the latch
 * `queueSync` reads), with nothing actually scheduled: later writes to the run
 * queue no match either, so the pair stays there until the run is discarded.
 */
const LOOSE_PHOTO_NAMES = ["loose-1.jpg", "loose-2.jpg", "loose-3.jpg", "loose-4.jpg"] as const;
const MATCHING_PAIR_NAMES = ["matching-front.jpg", "matching-back.jpg"] as const;

export const seedMyTestLoosePhotosRun = mutation({
  args: { matchingPair: v.optional(v.boolean()) },
  returns: v.object({ runId: v.id("intakeRuns") }),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test placeholder seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    if (!CLERK_USER_ID_RE.test(userId)) throw new Error("Unexpected user id shape");

    const names: string[] = [...LOOSE_PHOTO_NAMES, ...(args.matchingPair ? MATCHING_PAIR_NAMES : [])];
    const jobId = crypto.randomUUID();
    const now = Date.now();
    await ctx.db.insert("placeholderJobs", {
      jobId,
      userId,
      objectPath: placeholderJobPrefix(userId, jobId),
      createdAt: now,
      mode: "stream",
      status: "collecting",
      startedAt: now,
      totalImages: names.length,
      processedImages: names.length,
      failedImages: 0,
      rejectedEntries: 0,
      nextEntryIndex: names.length,
      lastActivityAt: now,
    });
    for (const [entryIndex, originalName] of names.entries()) {
      await ctx.db.insert("placeholderImages", {
        jobId,
        userId,
        entryIndex,
        originalName,
        status: "done",
        queuedAt: now,
        settledAt: now,
      });
    }
    if (args.matchingPair) {
      await ctx.db.insert("placeholderPairs", {
        jobId,
        userId,
        frontIndex: LOOSE_PHOTO_NAMES.length,
        backIndex: LOOSE_PHOTO_NAMES.length + 1,
        confidence: "side-only",
        mechanism: "manual",
        score: 0,
      });
    }
    const homeId = await getOrCreateMain(ctx, userId);
    const runId = await ctx.db.insert("intakeRuns", {
      userId,
      jobId,
      homeId,
      createdAt: now,
      lastActivityAt: now,
      ...(args.matchingPair ? { matchScheduled: true } : {}),
    });
    return { runId };
  },
});

/**
 * Set aside every open scan (a match row neither saved nor set aside) in the
 * caller's 20 newest intake runs, which is what `dashboard.intake` reads: the
 * In the Hopper section then has nothing to count. Owned rows only.
 */
async function setAsideOpenScans(ctx: MutationCtx, userId: string): Promise<number> {
  const runs = await ctx.db
    .query("intakeRuns")
    .withIndex("by_user_and_activity", (q) => q.eq("userId", userId))
    .order("desc")
    .take(20);
  let cleared = 0;
  for (const run of runs) {
    const rows = await ctx.db
      .query("intakeMatches")
      .withIndex("by_run", (q) => q.eq("runId", run._id))
      .take(200);
    for (const row of rows) {
      if (row.savedAt === undefined && row.setAside !== true) {
        await ctx.db.patch(row._id, { setAside: true });
        cleared += 1;
      }
    }
  }
  return cleared;
}

/**
 * NEO-464 — the other half of {@link seedMyTestHopperRun}: leave the caller's
 * hopper empty, for the dashboard spec that proves In the Hopper stays away
 * when nothing is in intake. The spec cannot rely on which specs ran on the
 * account before it, so it asks for the state it needs.
 *
 * Same safety as the seeds above: fails closed in production and touches only
 * rows owned by the CALLER.
 */
export const clearMyTestHopper = mutation({
  args: {},
  returns: v.object({ cleared: v.number() }),
  handler: async (ctx) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test placeholder seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    if (!CLERK_USER_ID_RE.test(userId)) throw new Error("Unexpected user id shape");
    return { cleared: await setAsideOpenScans(ctx, userId) };
  },
});

/**
 * NEO-464 — a run with one scan still open, for the spec that proves the
 * signed-in dashboard's In the Hopper section counts it and links the run to
 * the Add cards tab that finishes it. The hopper counts MATCH rows
 * (`dashboard.intake`; a photo still being processed has no row yet), so this
 * writes what a read pair leaves when nothing identified it: an open scanner
 * run, two photos `done`, one manual pair and one match row with no card
 * (band "none", reason "noMatch"), homed in the caller's Main. That is "1 scan
 * processing" on the dashboard and a run the Add cards tab can open. The
 * caller's earlier open scans are set aside first, so a repeat seeds one scan
 * again, not another.
 *
 * Same safety as the seeds above: fails closed in production, writes only rows
 * owned by the CALLER, spends no model budget, and leaves an open run the idle
 * sweep closes. Callers cancel their active runs first (the page does).
 */
export const seedMyTestHopperRun = mutation({
  args: {},
  returns: v.object({ runId: v.id("intakeRuns") }),
  handler: async (ctx) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test placeholder seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    if (!CLERK_USER_ID_RE.test(userId)) throw new Error("Unexpected user id shape");

    // Free the hopper first, like the page frees the active-run cap: the caller's
    // earlier open scans (an earlier call of this seed leaves one) are set aside,
    // so the dashboard counts exactly the scan written below.
    await setAsideOpenScans(ctx, userId);

    const jobId = crypto.randomUUID();
    const now = Date.now();
    await ctx.db.insert("placeholderJobs", {
      jobId,
      userId,
      objectPath: placeholderJobPrefix(userId, jobId),
      createdAt: now,
      mode: "stream",
      status: "collecting",
      startedAt: now,
      totalImages: 2,
      processedImages: 2,
      failedImages: 0,
      rejectedEntries: 0,
      nextEntryIndex: 2,
      lastActivityAt: now,
    });
    for (const entryIndex of [0, 1]) {
      await ctx.db.insert("placeholderImages", {
        jobId,
        userId,
        entryIndex,
        originalName: `hopper-${jobId.slice(0, 8)}-${entryIndex}.jpg`,
        status: "done",
        queuedAt: now,
        settledAt: now,
      });
    }
    const pairId = await ctx.db.insert("placeholderPairs", {
      jobId,
      userId,
      frontIndex: 0,
      backIndex: 1,
      confidence: "side-only",
      mechanism: "manual",
      score: 0,
    });
    const homeId = await getOrCreateMain(ctx, userId);
    const runId = await ctx.db.insert("intakeRuns", { userId, jobId, homeId, createdAt: now, lastActivityAt: now });
    await ctx.db.insert("intakeMatches", {
      runId,
      userId,
      pairId,
      frontIndex: 0,
      backIndex: 1,
      readKey: "hopper",
      confidence: 0,
      band: "none",
      reason: "noMatch",
      candidates: [],
      variations: [],
    });
    return { runId };
  },
});

/** Lines one {@link seedMyTestBoxLines} call writes at most. */
export const SEED_BOX_LINES_PER_CALL = 1000;

/**
 * NEO-815 — fill one of the CALLER's boxes with many lines, for the whole-box
 * specs (320 lines: every line on the desk; 5,001: past the auto-load cap, so
 * Dig deeper shows). One line per entry of `cardIds` (catalog cards, repeats
 * allowed: the lines are written whole, never folded), spread over the box's
 * rows, at most {@link SEED_BOX_LINES_PER_CALL} a call; a spec calls it again
 * to go higher. The box's stored count moves by exactly what was written
 * (when the box has one; an uncounted box stays uncounted, as every copy write
 * leaves it).
 *
 * Writes the rows and the count directly rather than through `addOne`: each
 * line there reads the card's other lines and queues the card for listing,
 * which a thousand-line fill must not do. Same safety as the seeds above:
 * fails closed in production, and touches only rows owned by the CALLER (the
 * box must be the caller's own, a refused id reads as not found).
 */
export const seedMyTestBoxLines = mutation({
  args: {
    containerId: v.string(),
    cardIds: v.array(v.string()),
    /**
     * NEO-815: leave the box's section rows unbuilt (a box that predates them),
     * so the big-box desk's "Sorting…" build runs when the spec opens it.
     */
    unbuilt: v.optional(v.literal(true)),
  },
  returns: v.object({ written: v.number() }),
  handler: async (ctx, args): Promise<{ written: number }> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test placeholder seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    if (!CLERK_USER_ID_RE.test(userId)) throw new Error("Unexpected user id shape");
    if (args.cardIds.length === 0) return { written: 0 };
    if (args.cardIds.length > SEED_BOX_LINES_PER_CALL) {
      throw new Error(`At most ${SEED_BOX_LINES_PER_CALL} lines per call`);
    }
    const homeId = ctx.db.normalizeId("collectionContainers", args.containerId);
    if (!homeId) throw new Error("That box isn't in your collection.");
    const home = await resolveHome(ctx, userId, homeId);
    if (home.kind !== "box") throw new Error("That is not a box.");

    const condition = await defaultConditionOf(ctx, userId);
    const now = Date.now();
    const places = new Map<string, ReturnType<typeof placeFields>>();
    let copies = 0;
    const changes: CountChange[] = [];
    for (const [i, raw] of args.cardIds.entries()) {
      const cardId = ctx.db.normalizeId("cardChecklist", raw);
      if (!cardId) throw new Error("That card isn't in the catalog.");
      let place = places.get(cardId);
      if (!place) {
        place = placeFields(await placeOfCopyCard(ctx, userId, cardId));
        places.set(cardId, place);
      }
      const slot = i % BOX_ROWS;
      await ctx.db.insert("collectionCopies", {
        ownerId: userId,
        cardId,
        ...place,
        homeId,
        slot,
        quantity: 1,
        condition,
        lastUpdated: now,
        filedAt: now,
        listedAt: now,
      });
      copies += 1;
      changes.push(
        changeOf({ cardId }, null, {
          homeId,
          quantity: 1,
          slot,
          setId: place.setId,
          variantId: place.variantId,
          at: undefined,
        }),
      );
    }
    // NEO-815: the box's section rows move with its lines, unless the spec wants them unbuilt.
    if (args.unbuilt) await ctx.db.patch(homeId, { sections: undefined });
    await moveSections(ctx, userId, changes);
    if (home.count) {
      await ctx.db.patch(homeId, {
        count: { copies: home.count.copies + copies, lines: home.count.lines + args.cardIds.length },
        lastUpdated: now,
      });
    }
    return { written: args.cardIds.length };
  },
});

/**
 * NEO-976 — put the CALLER back to "never asked" about sharing photos, for the
 * specs that drive the question (the per-account reset answers it "no").
 * Fails closed in production; touches only the caller's own profile.
 */
export const clearMyTestStockPhotoConsent = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (profile) await ctx.db.patch(profile._id, { stockPhotoConsent: undefined });
    return null;
  },
});

/**
 * NEO-815 — the whole-box specs' clean-up: take up to
 * {@link SEED_BOX_LINES_PER_CALL} lines out of one of the CALLER's boxes, and
 * move its stored count down by exactly what went. A spec that filled a box
 * with {@link seedMyTestBoxLines} calls it once per thousand lines it wrote, so
 * the box is empty again and its delete moves nothing into Unsorted (R7: a
 * 5,001-line Unsorted, or a 5,001-line box left on the shelf, would slow every
 * later spec on that worker and could reach a marketplace). Deleting a line
 * through the UI is one press a line; nothing there empties a box.
 *
 * Meant for seeded lines (no photos, nothing queued). Same safety as the seed:
 * fails closed in production, and touches only rows owned by the CALLER (a
 * foreign box id reads as not found).
 */
export const clearMyTestBoxLines = mutation({
  args: { containerId: v.string() },
  returns: v.object({ cleared: v.number() }),
  handler: async (ctx, args): Promise<{ cleared: number }> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test placeholder seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    if (!CLERK_USER_ID_RE.test(userId)) throw new Error("Unexpected user id shape");
    const homeId = ctx.db.normalizeId("collectionContainers", args.containerId);
    if (!homeId) throw new Error("That box isn't in your collection.");
    const home = await resolveHome(ctx, userId, homeId);
    if (home.kind !== "box") throw new Error("That is not a box.");

    const rows = await ctx.db
      .query("collectionCopies")
      .withIndex("by_owner_home_slot", (q) => q.eq("ownerId", userId).eq("homeId", homeId))
      .take(SEED_BOX_LINES_PER_CALL);
    let copies = 0;
    const changes: CountChange[] = [];
    for (const row of rows) {
      copies += row.quantity;
      await ctx.db.delete(row._id);
      changes.push(changeOf(row, counted(row), null));
    }
    // NEO-815: the box's section rows move with its lines.
    await moveSections(ctx, userId, changes);
    if (home.count && rows.length > 0) {
      await ctx.db.patch(homeId, {
        count: {
          copies: Math.max(0, home.count.copies - copies),
          lines: Math.max(0, home.count.lines - rows.length),
        },
        lastUpdated: Date.now(),
      });
    }
    return { cleared: rows.length };
  },
});

/**
 * NEO-844: the add gate, switched off for a seed. A card goes in a box only
 * with the owner's common price (`listingGate.ts`), and the photo-failure
 * fixture below mints a set of its own, which has none. The seed writes the end
 * state of a save, as `seedMyTestBoxLines` writes lines, so it bypasses the gate
 * explicitly rather than setting a price the spec never asked for.
 */
class SeedGate extends ListingGate {
  override async require(): Promise<void> {}
}

/**
 * NEO-427 — a run with one saved card whose scans failed to reach its copy, for
 * the spec that drives a Saved tile's failed states. A real attach can't be made
 * to fail on cue, so this writes the end state over a real copy.
 *
 * The card sits in its own `PhotoFixture-<id>` set under the real Baseball >
 * 2024 > Topps, and the copy in its own unlisted box, so nothing else on the
 * account sees it and nothing lists. No file was uploaded under the job, so Try
 * again on "error" runs the real path and comes back with the scans gone.
 *
 * Same safety as the seeds above: fails closed in production, writes only rows
 * owned by the CALLER (the set is per seed), and leaves an open run the idle
 * sweep closes. Callers cancel their active runs first (the page does).
 */
export const seedMyTestSavedPhotoFailureRun = mutation({
  args: { photoFailure: intakePhotoFailureValidator },
  returns: v.object({ runId: v.id("intakeRuns"), copyId: v.id("collectionCopies") }),
  handler: async (ctx, args): Promise<{ runId: Id<"intakeRuns">; copyId: Id<"collectionCopies"> }> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test placeholder seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    if (!CLERK_USER_ID_RE.test(userId)) throw new Error("Unexpected user id shape");

    const childNamed = async (level: "sport" | "year" | "manufacturer", value: string, parentId?: Id<"selectorOptions">) => {
      const rows = await ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) => q.eq("level", level).eq("parentId", parentId))
        .take(200);
      const row = rows.find((r) => r.value === value);
      if (!row) throw new Error(`This seed needs Baseball > 2024 > Topps on the deployment: no ${value}`);
      return row._id;
    };
    const sportId = await childNamed("sport", "Baseball");
    const yearId = await childNamed("year", "2024", sportId);
    const brandId = await childNamed("manufacturer", "Topps", yearId);

    const jobId = crypto.randomUUID();
    const now = Date.now();
    const minted = `PhotoFixture-${jobId.slice(0, 8)}`;
    // The Set Builder's own writers, so the set and card are born as the app
    // makes them. They are admin-gated, as every E2E account is.
    const setId = await ctx.runMutation(api.selectorOptions.addCustomSelectorOption, {
      level: "setName",
      value: minted,
      parentId: brandId,
    });
    const baseId = await ctx.runMutation(api.selectorOptions.addCustomSelectorOption, {
      level: "variantType",
      value: "Base",
      parentId: setId,
    });
    const cardId = await ctx.runMutation(api.selectorOptions.addCustomCard, {
      selectorOptionId: baseId,
      cardNumber: "1",
      cardName: "Testcard",
    });
    const homeId = await ctx.db.insert("collectionContainers", {
      ownerId: userId,
      kind: "box",
      name: minted,
      listedOnMarketplaces: false,
      sections: bornBuilt(),
      lastUpdated: now,
    });
    const { result, change } = await addOne(
      ctx,
      userId,
      cardId,
      { quantity: 1, homeId },
      await defaultConditionOf(ctx, userId),
      new SeedGate(ctx, userId),
      { keepsOwnLine: true },
    );
    await applyCopyChanges(ctx, userId, [change]);

    await ctx.db.insert("placeholderJobs", {
      jobId,
      userId,
      objectPath: placeholderJobPrefix(userId, jobId),
      createdAt: now,
      mode: "stream",
      status: "collecting",
      startedAt: now,
      totalImages: 2,
      processedImages: 2,
      failedImages: 0,
      rejectedEntries: 0,
      nextEntryIndex: 2,
      lastActivityAt: now,
    });
    for (const entryIndex of [0, 1]) {
      await ctx.db.insert("placeholderImages", {
        jobId,
        userId,
        entryIndex,
        originalName: `${minted}-${entryIndex}.jpg`,
        status: "done",
        queuedAt: now,
        settledAt: now,
      });
    }
    const pairId = await ctx.db.insert("placeholderPairs", {
      jobId,
      userId,
      frontIndex: 0,
      backIndex: 1,
      confidence: "side-only",
      mechanism: "manual",
      score: 0,
    });
    const runId = await ctx.db.insert("intakeRuns", { userId, jobId, homeId, createdAt: now, lastActivityAt: now });
    await ctx.db.insert("intakeMatches", {
      runId,
      userId,
      pairId,
      frontIndex: 0,
      backIndex: 1,
      readKey: "1",
      cardId,
      confidence: 97,
      band: "matched",
      reason: "numberAndPlayer",
      candidates: [cardId],
      variations: [],
      savedCopyId: result.copyId,
      savedQuantity: 1,
      savedAt: now,
      photos: "failed",
      photoFailure: args.photoFailure,
      photoAttempt: 1,
    });
    return { runId, copyId: result.copyId };
  },
});

// Server-side marketplace-credential seeding for E2E test isolation (NEO-29).
//
// Problem: the retired Maestro flows received real BSC/SportLots passwords via
// `-e` env, which Maestro serialized into its public CI debug artifacts. The
// rule that came out of it still holds for Playwright, whose traces, reports
// and logs are public CI artifacts too: the test user's credentials are seeded
// server-side from Convex env vars and never pass through the test runner.
//
// Same security posture as resetMyTestState: scoped to the CALLER (seeds only
// getCurrentUserId's own credentials), gated by presence of TESTING_RESET_SECRET
// (set on dev + preview only — fails closed in production), and reads the secret
// values exclusively from server env (DEV_*), never from client arguments. The
// returned summary is booleans only — no username/password/token is echoed.
const SEED_SITE_ENV: Record<string, { username: string; password: string }> = {
  buysportscards: { username: "DEV_BSC_USERNAME", password: "DEV_BSC_PASSWORD" },
  sportlots: { username: "DEV_SPORTLOTS_USERNAME", password: "DEV_SPORTLOTS_PASSWORD" },
};

/** One entry of {@link seedMyTestCredentials}' `seeded` array. */
type SeededSite = { site: string; stored: boolean; skipped?: boolean; reason?: string };

/**
 * NEO-489: the reason a listing-on BSC seed reports when its listing save
 * left the row dormant on a seller conflict (another NB owner already lists
 * from the same BSC seller account). Carries no id.
 */
export const SEED_BSC_SELLER_CONFLICT_REASON =
  "BuySportsCards listing not started (sellerConflict): this seller account already lists from another NeonBinder account.";

/**
 * NEO-483 — a listing-on BuySportsCards seed: exactly one store with listing
 * on (`credentials.storeTestCredentials`, a fresh password login), whatever
 * the saved session's state. That login reads BSC's seller profile, and
 * `credentials.runSiteLogin` saves the seller account when it answers; when
 * the read stalls the seed does not wait for it. Listing is set up all the
 * same, and the drain holds the queue (`listingDrain.claimDrain`,
 * `awaitingSeller`) until the spaced background read lands the account
 * (`bscSellerId`). Sync status says "Waiting on BuySportsCards…" meanwhile,
 * which the seller specs wait on.
 *
 * NEO-489: when the login did save the account, `listingSync.setUpListing`
 * checks one NB owner per seller account and can leave the row dormant on
 * `sellerConflict`. The row is read after the store
 * (`listingSync.listingSettings`); a conflict reports stored false with
 * {@link SEED_BSC_SELLER_CONFLICT_REASON}, so the seed hop names it instead of
 * a later step missing its "Listing your boxes" line. A conflict found later,
 * when the background read lands the account, shows on Sync status as "Seller
 * account in use".
 *
 * A failed store (`success: false` or a throw) reports that store's message,
 * fixed per-site product copy that never carries an id, password or token.
 */
async function seedBscListing(
  ctx: ActionCtx,
  args: { userId: string; username: string; password: string },
): Promise<SeededSite> {
  const site = "buysportscards";
  let stored: { success: boolean; message: string };
  try {
    stored = await ctx.runAction(internal.credentials.storeTestCredentials, {
      userId: args.userId,
      site,
      username: args.username,
      password: args.password,
      listing: true,
    });
  } catch (error) {
    stored = { success: false, message: error instanceof Error ? error.message : String(error) };
  }
  if (!stored.success) return { site, stored: false, reason: stored.message };
  const settings = await ctx.runQuery(api.listingSync.listingSettings, {});
  return settings.bsc.sellerConflict
    ? { site, stored: false, reason: SEED_BSC_SELLER_CONFLICT_REASON }
    : { site, stored: true };
}

export const seedMyTestCredentials = action({
  args: {
    sites: v.optional(v.array(v.string())),
    // NEO-370 Revision 5: whether the seeded marketplace sign-ins LIST (a
    // saved sign-in is listing: counts pushed, sales polled). Default false:
    // the suite's accounts carry the test marker
    // (`marketplaceListingStates.testListingOff`) so nothing reaches a real
    // marketplace unless a spec asks (`/testing/seed-credentials?listing=on`).
    // True clears the marker and starts listing as a collector's own save.
    listing: v.optional(v.boolean()),
  },
  returns: v.object({
    seeded: v.array(
      v.object({
        site: v.string(),
        stored: v.boolean(),
        skipped: v.optional(v.boolean()),
        // NEO-294: why a store failed, in the user-facing words
        // `saveCredentials` already chose (paused / site-side refusal /
        // no answer / refused credentials / lock contention). Present ONLY on
        // a failure, so the "callers assert the exact array" contract above
        // still holds for every passing path. /testing/seed-credentials
        // prints it, which puts the CLASS of failure on the CI screenshot
        // instead of a bare `=fail`.
        reason: v.optional(v.string()),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    // Fail closed in production: the enabling flag is unset there.
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test credential seeding is not enabled on this deployment");
    }

    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }

    // NEO-121 — `sites` is the seed SELECTOR, and one of the things a flow can
    // ask to be seeded is not a marketplace at all: the scan-visibility fixture
    // (see SCAN_FIXTURE_SELECTOR below). Pulled out before the loop so it never
    // falls through to the "no dev creds for this site" skip branch, and so a
    // flow that asks only for it pays for no marketplace logins.
    const requested = args.sites ?? ["buysportscards", "sportlots"];
    const wantsScanFixture = requested.includes(SCAN_FIXTURE_SELECTOR);
    const wantsEmptyScanFixture = requested.includes(EMPTY_SCAN_FIXTURE_SELECTOR);
    const wantsProblemScanFixture = requested.includes(PROBLEM_SCAN_FIXTURE_SELECTOR);
    const wantsPackingFixture = requested.includes(PACKING_FIXTURE_SELECTOR);
    const wantsLogoFixture = requested.includes(LOGO_FIXTURE_SELECTOR);
    const sites = requested.filter(
      (site) =>
        site !== SCAN_FIXTURE_SELECTOR &&
        site !== EMPTY_SCAN_FIXTURE_SELECTOR &&
        site !== PROBLEM_SCAN_FIXTURE_SELECTOR &&
        site !== PACKING_FIXTURE_SELECTOR &&
        site !== LOGO_FIXTURE_SELECTOR,
    );
    const seeded: SeededSite[] = [];

    if (wantsScanFixture) {
      const fixture: ScanFixtureResult = await ctx.runMutation(
        internal.testing.seedMyTestLabelScans,
        { userId },
      );
      seeded.push({ site: SCAN_FIXTURE_SELECTOR, stored: fixture.scans > 0 });
    }

    if (wantsEmptyScanFixture) {
      const emptyFixture: ScanFixtureResult = await ctx.runMutation(
        internal.testing.seedMyTestEmptyLabel,
        { userId },
      );
      seeded.push({ site: EMPTY_SCAN_FIXTURE_SELECTOR, stored: emptyFixture.applied });
    }

    if (wantsProblemScanFixture) {
      const problemFixture: ProblemScanFixtureResult = await ctx.runMutation(
        internal.testing.seedMyTestProblemLabels,
        { userId },
      );
      seeded.push({ site: PROBLEM_SCAN_FIXTURE_SELECTOR, stored: problemFixture.applied });
    }

    if (wantsPackingFixture) {
      const packingFixture: ScanFixtureResult = await ctx.runMutation(
        internal.testing.seedMyTestPackingLabel,
        { userId },
      );
      seeded.push({ site: PACKING_FIXTURE_SELECTOR, stored: packingFixture.applied });
    }

    // Last of the fixture options, so a flow that names `label-logo` beside
    // another one ends with the logo set.
    if (wantsLogoFixture) {
      await ctx.runMutation(internal.testing.seedMyTestLogoProfile, { userId });
      seeded.push({ site: LOGO_FIXTURE_SELECTOR, stored: true });
    }

    for (const site of sites) {
      // NEO-287 — a PAUSED marketplace is skipped FIRST, before the
      // `getSiteCredentials` metadata read below and before any
      // `saveCredentials` (a real marketplace login). Same shape as the
      // no-dev-creds skip so the seed flow needs no new branch; the paused
      // E2E branch asserts the paused UI instead of a stored session.
      if (isPlatformPaused(site)) {
        console.log(JSON.stringify({ msg: "seed_credentials_paused", site }));
        seeded.push({ site, stored: false, skipped: true });
        continue;
      }
      // NEO-415 — eBay signs in by OAuth, so the seed holds no password: it
      // connects with a refresh token minted out of band for the sandbox
      // seller (`DEV_EBAY_REFRESH_TOKEN`), through the browser service's
      // refresh-token grant (`credentials.connectEbay`, refused off testing
      // deployments and off the eBay sandbox, as the service refuses it in
      // production). One token exchange, no browser login, so it simply
      // reconnects every time. Skipped like any site with no dev secret.
      if (site === "ebay") {
        // NEO-555 — on a deployment wired to the fake eBay, the sign-in is the
        // caller's own fake seller: the fake mints a consent code for their
        // namespace and the connect spends it, the same grant the consent
        // screen's Agree gives. No refresh token and no real seller exist
        // there. The sandbox branch below stays for a deployment on the sandbox.
        if (fakeEbayMode()) {
          // NEO-1124: it asks for what Connect's consent URL asks for today.
          const askedShipped = ebayShippedNoticesOn();
          const minted: unknown = await ctx.runAction(internal.fakeBsc.ebayConsent, {
            ns: fakeBscNamespaceFor(userId, process.env.CONVEX_CLOUD_URL),
            scope: ebayConsentScope(askedShipped),
          });
          const code = (minted as { code?: unknown } | null)?.code;
          if (typeof code !== "string" || code.length === 0) {
            seeded.push({ site, stored: false, reason: "Fake eBay did not mint a consent code" });
            continue;
          }
          const connected = await ctx.runAction(internal.credentials.connectEbay, {
            userId,
            code,
            listing: args.listing === true ? "save" : "testOff",
            ...(askedShipped ? { askedShipped: true } : {}),
          });
          seeded.push({ site, stored: connected.ok, ...(connected.ok ? {} : { reason: connected.error }) });
          continue;
        }
        const refreshToken = process.env.DEV_EBAY_REFRESH_TOKEN;
        if (!refreshToken || !ebayConfigured() || ebayConfig()?.environment !== "sandbox") {
          seeded.push({ site, stored: false, skipped: true });
          continue;
        }
        const connected = await ctx.runAction(internal.credentials.connectEbay, {
          userId,
          refreshToken,
          listing: args.listing === true ? "save" : "testOff",
        });
        seeded.push({ site, stored: connected.ok, ...(connected.ok ? {} : { reason: connected.error }) });
        continue;
      }
      // NEO-749 — MySlabs signs in with one pasted key. On a deployment wired
      // to the fake MySlabs the key is the caller's own fake pair for their
      // namespace, connected as the Credentials panel's Save key does;
      // anywhere else there is no test key to seed, so it is skipped.
      if (site === "myslabs") {
        if (!fakeMyslabsMode()) {
          seeded.push({ site, stored: false, skipped: true });
          continue;
        }
        let key: string;
        try {
          const minted: { key: string } = await ctx.runAction(internal.fakeBsc.myslabsClient, {
            ns: fakeBscNamespaceFor(userId, process.env.CONVEX_CLOUD_URL),
          });
          key = minted.key;
        } catch {
          seeded.push({ site, stored: false, reason: "Fake MySlabs did not give a key" });
          continue;
        }
        const connected = await ctx.runAction(internal.credentials.connectMyslabs, {
          userId,
          key,
          listing: args.listing === true ? "save" : "testOff",
        });
        seeded.push({ site, stored: connected.ok, ...(connected.ok ? {} : { reason: connected.error }) });
        continue;
      }
      // NEO-552 — on a deployment wired to the fake BSC, the BSC sign-in is
      // the caller's own fake account (their namespace there) and the fake's
      // fixed password, never the DEV_BSC_* account: no real BSC credential
      // reaches the fake, and each test user gets state of their own. The rest
      // of the seed (the renewable-session skip, the listing branch) is the
      // same for both.
      const fakeBsc = site === "buysportscards" && fakeBscMode();
      const envKeys = SEED_SITE_ENV[site];
      const username = fakeBsc
        ? fakeBscUsernameFor(userId, process.env.CONVEX_CLOUD_URL)
        : envKeys
          ? process.env[envKeys.username]
          : undefined;
      const password = fakeBsc ? FAKE_BSC_PASSWORD : envKeys ? process.env[envKeys.password] : undefined;
      if (!username || !password) {
        // No dev creds configured for this site on this deployment — skip
        // rather than failing the whole seed call.
        seeded.push({ site, stored: false, skipped: true });
        continue;
      }

      // IDEMPOTENT, BUT SELF-HEALING: skip the re-store ONLY when the secret
      // already holds the correct (canonical env) username. Skipping matters
      // even more since NEO-141: `saveCredentials` is now connect-and-store, so
      // a re-store performs a REAL marketplace login (30-65s) rather than the
      // old cheap PUT. Since every flow routes its sign-in through
      // /testing/seed-credentials, re-storing on each flow would mean a login
      // per flow — the storm that intermittently 500s/400s under the browser
      // service's rate limiter (NEO-29 CI run 26577449109). Skipping when the
      // stored creds are correct keeps the warmed session intact so subsequent
      // flows reuse it.
      //
      // The original "skip whenever ANY secret exists" was too coarse: a worker
      // whose secret held a STALE username from a prior run was never refreshed,
      // so its warm logged in with the bad username and SportLots returned
      // "Not a valid Email Address" (NEO-29 run 26618163560, worker
      // user_3DPlQMAl…). Comparing the stored username to the env value lets us
      // overwrite a stale secret (which now re-logs-in with the correct
      // username and mints a fresh session) while still skipping — and
      // preserving the token — on the common, already-correct path.
      //
      // On the COMMON (already-correct) path we still never authenticate here:
      // a real login takes 30-65s and this action is awaited by the seed page
      // before it redirects, so warming here would blow past the flows'
      // post-redirect wait budget. Token warming is done where a flow can
      // afford it, by tapping "Test Credentials" (util-login-to-bsc /
      // util-login-to-sportlots); adapters also mint a token lazily via
      // getSiteToken on first fetch.
      const existing = await ctx.runAction(api.credentials.getSiteCredentials, {
        site,
      });
      // Marketplace usernames are emails (case-insensitive, no surrounding
      // whitespace). Compare normalized so benign casing/whitespace drift does
      // NOT trigger a needless re-store (which would wipe the warmed token and
      // reopen the storm). A genuine mismatch — or no secret at all — re-stores.
      const norm = (value: string) => value.trim().toLowerCase();
      const credsMatch = !!existing && norm(existing.username) === norm(username);

      // NEO-141: a matching username is no longer sufficient to skip. Sessions
      // now EXPIRE — a BSC refresh token lives 24h — and the seed is the only
      // place that still holds a password, so it is the only place that can
      // mint a new one.
      //
      // The failure this prevents: a worker idle over 24h keeps a correct
      // username but a dead refresh token. The old check skipped the re-store,
      // no fresh session was minted, and the first fetch came back
      // `reauth_required`. The panel then renders the re-auth card, which
      // deliberately does NOT offer "Test Credentials" — so every shared util
      // flow (`util-login-to-bsc`, `util-login-to-sportlots`, …) would hang on
      // its extendedWaitUntil for that label instead of failing fast. Idle
      // workers would go red on a timeout with no obvious cause.
      //
      // `sessionRenewable` is deliberately conservative: a browser revision
      // predating NEO-141 omits the field, which coerces to false and costs
      // one redundant sign-in. Cheap, and it never skips wrongly.
      const REAUTH_LEEWAY_MS = 10 * 60 * 1000;
      const sessionRenewable =
        !!existing &&
        (existing.hasRefreshToken
          ? typeof existing.refreshExpiresAt !== "number" ||
            existing.refreshExpiresAt > Date.now() + REAUTH_LEEWAY_MS
          : // No refresh token: only a live cached token (SportLots' 30-day
            // cookie) still counts as renewable-without-us.
            existing.hasToken &&
            (typeof existing.expiresAt !== "number" ||
              existing.expiresAt > Date.now() + REAUTH_LEEWAY_MS));

      // NEO-483: a listing-on BSC seed is exactly one store with listing on
      // (see seedBscListing), taking both branches below over. It no longer
      // waits for the seller account: the drain does.
      if (site === "buysportscards" && args.listing === true) {
        seeded.push(await seedBscListing(ctx, { userId, username, password }));
        continue;
      }

      if (credsMatch && sessionRenewable) {
        // Correct secret already present — ensure the flag (a prior
        // /testing/reset may have cleared the userProfile row while Secret
        // Manager kept the creds) and leave the stored token untouched.
        //
        // `needsReauth: false` is load-bearing, not tidiness. We have just
        // verified the stored session is renewable, so a lingering flag is
        // stale by definition. Without it the flag is STICKY on this path:
        // `reauthPatch(undefined)` returns `{}`, so re-seeding preserves it —
        // meaning a worker left flagged by an interrupted run stays flagged
        // through every later seed, and the re-auth card (which renders no
        // "Test Credentials" button) would keep failing the util flows on that
        // runner with no way to self-heal. Seeding is the suite's repair
        // mechanism; it has to actually repair.
        await ctx.runMutation(internal.userProfile.updateSiteCredentialStatus, {
          userId,
          site,
          hasCredentials: true,
          needsReauth: false,
          listing: args.listing === true ? "save" : "testOff",
        });
        seeded.push({ site, stored: true });
        continue;
      }

      // NEO-89: the store already updates hasCredentials server-side on
      // a successful store, so no separate follow-up mutation is needed here
      // (unlike the credsMatch branch above, which skips the store call
      // entirely and so must set the flag itself).
      //
      // NEO-370 Revision 5: through the internal store
      // (`credentials.storeTestCredentials`, the same connect-and-store as
      // `saveCredentials`) so the seed, not a collector's save, decides
      // whether the sign-in lists: the marker is written in the same mutation
      // as the credential flag, so nothing can start listing in between.
      const storeResult: { success: boolean; message: string } = await ctx.runAction(
        internal.credentials.storeTestCredentials,
        { userId, site, username, password, listing: args.listing === true },
      );

      // NEO-294: carry `saveCredentials`' own message through on a failure.
      // It is already product copy shown to real users (a fixed per-site
      // string — no username, password or token is interpolated into it), and
      // it is the only place that knows WHICH class of failure this was. On
      // success nothing is added, so the result shape is byte-identical to
      // before on every green path.
      seeded.push({
        site,
        stored: storeResult.success,
        ...(storeResult.success ? {} : { reason: storeResult.message }),
      });
    }

    // NEO-120 — EasyPost postage key.
    //
    // Handled outside the loop because EasyPost is not a marketplace: no login,
    // no token to warm, and deliberately absent from SUPPORTED_SITES (which
    // would leak it into listUserSites, the Credentials tab and the login
    // flows). It stores through postage.saveEasypostKey instead.
    //
    // **Configure a TEST key here, never a production one.** A production key
    // would buy real postage on every CI run. A test key prices labels and
    // returns fake ones, charging nothing — exactly what the E2E needs.
    //
    // Adds NOTHING to `seeded` when unset — deliberately, rather than reporting
    // a "skipped" entry. Every caller of this action asserts on the exact array
    // it gets back, so an unconditional extra element would change the result
    // of seeding on every deployment that has no EasyPost key. Silence when
    // unconfigured keeps this additive.
    //
    // NEO-121 — stores through the INTERNAL helper, not the public
    // `saveEasypostKey`, precisely because the public one now schedules webhook
    // registration (decision 8). Every preview seeds this same shared test key
    // for 8 worker users, so registering here would pile a webhook per preview
    // per worker onto one EasyPost test account — and `preview-cleanup.yml`
    // deletes the preview deployment, so nothing would ever unregister them.
    // The seed stores the key; only a real seller's save registers a hook.
    const easypostKey = process.env.DEV_EASYPOST_API_KEY;
    if (easypostKey) {
      const result = await ctx.runAction(internal.postage.storeEasypostKeyForUser, {
        userId,
        apiKey: easypostKey,
      });
      // NEO-604: carry the store's reason through on a failure, like the
      // marketplace loop above (the message holds an HTTP status, never the key).
      seeded.push({
        site: "easypost",
        stored: result.success,
        ...(result.success ? {} : { reason: result.message }),
      });
    }

    return { seeded };
  },
});

// ─── NEO-121 — the scan-visibility fixture ───────────────────────────────────
//
// WHY A FIXTURE AT ALL
// A purchase row with USPS scans on it cannot be reached from the UI in test
// time. Getting one for real means tapping "Buy & print" — which spends real
// money on a production key and ends in window.print(), whose native dialog
// wedges the runner — and then waiting three days for USPS to scan the letter.
// Neither is a thing an E2E run can do, so the row is written directly, in the
// exact shape the two real writers produce.
//
// WHY IT RIDES ON /testing/seed-credentials
// That page is the suite's one generic "seed something for the caller, then
// land on the destination" hop, and its `sites` query param is already the
// selector for WHAT to seed. Adding a fixture name to that selector costs no
// new route, no new page and no new entry in the router — one fewer moving
// part than a second seeding page that would do the same three things.
//
// WHY IT WRITES THROUGH THE REAL WRITERS
// It calls `internal.shipping.recordLabelPurchase` and then
// `internal.shipmentTracking.applyTrackerSnapshot` — the same two mutations a
// real purchase and a real `tracker.updated` webhook go through. So the stored
// row is sanitised, truncated, capped and monotonic-guarded exactly as
// production data is, and the E2E asserts against what the product would
// actually render rather than against a hand-built document that could drift.
//
// THE DATA IS A REAL LETTER. Every message, city and status below is copied
// from the production tracker Jason supplied on 2026-09-03 (Madison WI →
// Olympia WA, four scans over three days, terminal status `out_for_delivery`).
// The tracking code is a 31-digit IMb of the right SHAPE but a synthetic
// value, and the shipment/tracker ids are synthetic: nothing here names a real
// EasyPost object, so no flow can accidentally act on one.

/**
 * NEO-764 — the seller identity the buyer page shows. Gives the test user a
 * public profile with a fixed display name (no photo, so the page shows the
 * initial), so a spec can assert the store name. An existing profile keeps its
 * username and everything else; only its display name is set. A new profile's
 * username carries a short random suffix (never the Clerk user id), checked
 * against `by_username` and redrawn on a clash.
 */
const SCAN_FIXTURE_STORE_NAME = "Dugout Card Shop";

/**
 * NEO-810 — the shop logo each scan-fixture option files, set EXPLICITLY on
 * every call so no spec inherits another's: `label-scans`, `label-empty`,
 * `label-scans-problem` and `label-packing` clear it (the profile has no
 * photo); `label-logo` sets this fixed, tiny `data:image/png` (a 1x1 PNG, one
 * of the two sources `publicPhotoUrl` allows beside https).
 */
export const SCAN_FIXTURE_LOGO_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function ensureScanFixtureProfile(ctx: MutationCtx, userId: string, photoUrl?: string): Promise<void> {
  const existing = await ctx.db
    .query("publicProfiles")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
  const now = Date.now();
  if (existing) {
    if (
      existing.displayName !== SCAN_FIXTURE_STORE_NAME ||
      existing.photoUrl !== photoUrl ||
      existing.qrLogoUrl !== undefined
    ) {
      // `photoUrl: undefined` in a patch removes the field: the option's "no logo".
      // The QR logo is cleared too, so one run's leftover never prints on the next.
      await ctx.db.patch(existing._id, {
        displayName: SCAN_FIXTURE_STORE_NAME,
        photoUrl,
        qrLogoUrl: undefined,
        updatedAt: now,
      });
    }
    return;
  }
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let username = "";
  for (let attempt = 0; attempt < 8; attempt += 1) {
    let suffix = "";
    for (let i = 0; i < 8; i += 1) suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
    const candidate = `dugout-shop-${suffix}`;
    const taken = await ctx.db
      .query("publicProfiles")
      .withIndex("by_username", (q) => q.eq("username", candidate))
      .first();
    if (!taken) {
      username = candidate;
      break;
    }
  }
  if (username === "") throw new Error("could not find a free username for the scan fixture profile");
  await ctx.db.insert("publicProfiles", {
    userId,
    username,
    displayName: SCAN_FIXTURE_STORE_NAME,
    ...(photoUrl !== undefined ? { photoUrl } : {}),
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * The name a flow passes in `sites` to ask for the scan fixture.
 *
 * Deliberately hyphenated and not a marketplace name, so it can never collide
 * with a real entry in {@link SEED_SITE_ENV}.
 */
const SCAN_FIXTURE_SELECTOR = "label-scans";

/**
 * NEO-764 — an option on the scan fixture: a SECOND label row with a buyer
 * link and no scans (status `pre_transit`), so a spec can reach the buyer
 * page's no-scans state. `sites=label-scans,label-scans-empty` files both rows;
 * `sites=label-scans-empty` alone files only this one. Like the main selector
 * it is not a site and never triggers a marketplace login.
 */
const EMPTY_SCAN_FIXTURE_SELECTOR = "label-scans-empty";
const EMPTY_SCAN_FIXTURE_SHIPMENT_ID = "shp_e2escanfixture0000000000000002";
const EMPTY_SCAN_FIXTURE_TRACKER_ID = "trk_e2escanfixture0000000000000002";
/** 31 digits, distinct from the main fixture's so the two rows' tracking suffixes differ. */
const EMPTY_SCAN_FIXTURE_TRACKING_CODE = "0004012345678901234567890123499";
/** Distinct from {@link SCAN_FIXTURE_RECIPIENT} so a spec can tell the rows apart by heading. */
const EMPTY_SCAN_FIXTURE_RECIPIENT = "Scan Fixture Empty Buyer";

/**
 * NEO-764 — a third option on the scan fixture: TWO more label rows in a
 * problem state, so a spec can reach the buyer page's problem copy. One was
 * returned to sender (two scans), one failed (no scans).
 * `sites=label-scans-problem` files both, alone or beside the other selectors.
 * Not a site; never triggers a marketplace login. A spec reads each row's
 * buyer link off the seller's Label History, by recipient heading, exactly as
 * it does for the other two.
 */
const PROBLEM_SCAN_FIXTURE_SELECTOR = "label-scans-problem";
const RETURNED_SCAN_FIXTURE_SHIPMENT_ID = "shp_e2escanfixture0000000000000003";
const RETURNED_SCAN_FIXTURE_TRACKER_ID = "trk_e2escanfixture0000000000000003";
const RETURNED_SCAN_FIXTURE_TRACKING_CODE = "0004012345678901234567890123488";
const RETURNED_SCAN_FIXTURE_RECIPIENT = "Scan Fixture Returned Buyer";
const FAILED_SCAN_FIXTURE_SHIPMENT_ID = "shp_e2escanfixture0000000000000004";
const FAILED_SCAN_FIXTURE_TRACKER_ID = "trk_e2escanfixture0000000000000004";
const FAILED_SCAN_FIXTURE_TRACKING_CODE = "0004012345678901234567890123477";
const FAILED_SCAN_FIXTURE_RECIPIENT = "Scan Fixture Failed Buyer";

/**
 * NEO-800 — a fourth option on the scan fixture: ONE label row for the packing
 * list spec, with a buyer link and no scans (status `pre_transit`), addressed
 * to "Packing Fixture Buyer". The spec links an order to it through Label
 * History's "Edit orders" dialog (the order comes from
 * `seedMyTestPackingOrder`), then reads the buyer's packing list. Not a site;
 * never triggers a marketplace login.
 */
const PACKING_FIXTURE_SELECTOR = "label-packing";

/**
 * NEO-810 — a fifth option on the scan fixture: the "Dugout Card Shop" public
 * profile WITH a shop logo (`SCAN_FIXTURE_LOGO_URL`) and no label row, for the
 * order-sticker spec (the sticker's centre shows the logo). The other options
 * file the same profile with no logo. Not a site; never triggers a
 * marketplace login.
 */
const LOGO_FIXTURE_SELECTOR = "label-logo";
const PACKING_FIXTURE_SHIPMENT_ID = "shp_e2escanfixture0000000000000005";
const PACKING_FIXTURE_TRACKER_ID = "trk_e2escanfixture0000000000000005";
const PACKING_FIXTURE_TRACKING_CODE = "0004012345678901234567890123466";
const PACKING_FIXTURE_RECIPIENT = "Packing Fixture Buyer";

/**
 * Synthetic EasyPost identifiers. `by_shipment` on this id is what makes the
 * seed idempotent — a re-run finds the row it wrote last time instead of
 * filing a second one, so a worker account never accumulates fixture rows.
 */
const SCAN_FIXTURE_SHIPMENT_ID = "shp_e2escanfixture0000000000000001";
const SCAN_FIXTURE_TRACKER_ID = "trk_e2escanfixture0000000000000001";

/** 31 digits — an IMb, the shape a real First-Class letter carries. */
const SCAN_FIXTURE_TRACKING_CODE = "0004012345678901234567890123456";

/** EasyPost's public tracking page for the tracker. Rendered as a link. */
const SCAN_FIXTURE_PUBLIC_URL =
  "https://track.easypost.com/djE6dHJrX2ZpeHR1cmVfMDAx";

/**
 * The recipient the fixture row is addressed to.
 *
 * Distinct from every other name the suite types ("Jane Buyer", "Dana Reyes")
 * so a flow asserting on this row's heading cannot be satisfied by a row some
 * other flow left behind.
 */
const SCAN_FIXTURE_RECIPIENT = "Scan Fixture Buyer";

const HOUR_MS = 60 * 60 * 1000;

/**
 * File one label purchase for `userId` and apply a four-scan tracker snapshot
 * to it, so `/print/labels` has a row with a real scan history to render.
 *
 * Safety, in the same shape as the other helpers in this file:
 *   - `internalMutation` — unreachable from any client. The only caller is
 *     {@link seedMyTestCredentials}, which has already checked the enabling
 *     flag and derived `userId` from the verified Clerk subject. It is
 *     re-checked here anyway: this writes rows, and a write helper that trusts
 *     its caller's gate is one refactor away from being ungated.
 *   - fails closed in production (`TESTING_RESET_SECRET` is unset there);
 *   - writes ONLY through the two internal writers the feature itself uses, so
 *     it can create nothing the product could not create;
 *   - idempotent, and never deletes: a re-run re-applies the snapshot to the
 *     row it already wrote. Nothing existing is removed, so no other flow's
 *     state can be degraded by seeding this one.
 *
 * The scan times are relative to now (three days of history ending six hours
 * ago) rather than fixed instants, so the row always reads as a letter in the
 * mail this week and `updatedAt` is always strictly newer than what a previous
 * run stored — which is what lets the monotonic guard in
 * `applyTrackerSnapshot` accept the re-application instead of no-op'ing.
 */
export const seedMyTestLabelScans = internalMutation({
  args: { userId: v.string() },
  returns: v.object({
    purchaseId: v.id("labelPurchases"),
    scans: v.number(),
    applied: v.boolean(),
  }),
  handler: async (ctx, args): Promise<ScanFixtureResult> => {
    // Fail closed in production: the enabling flag is unset there.
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test scan seeding is not enabled on this deployment");
    }

    const now = Date.now();

    const findRow = async () =>
      await ctx.db
        .query("labelPurchases")
        .withIndex("by_shipment", (q) =>
          q.eq("easypostShipmentId", SCAN_FIXTURE_SHIPMENT_ID),
        )
        .filter((q) => q.eq(q.field("userId"), args.userId))
        .first();

    let row = await findRow();
    if (!row) {
      // The real purchase writer. No `tracker` argument: the snapshot is
      // applied below through the webhook's own mutation, which is the path
      // that actually has to work for this feature.
      await ctx.runMutation(internal.shipping.recordLabelPurchase, {
        userId: args.userId,
        easypostShipmentId: SCAN_FIXTURE_SHIPMENT_ID,
        trackingCode: SCAN_FIXTURE_TRACKING_CODE,
        // A real First-Class letter: 78¢, one ounce.
        costCents: 78,
        weightOz: 1,
        toAddress: {
          name: SCAN_FIXTURE_RECIPIENT,
          line1: "1 Capitol Way N",
          city: "Olympia",
          state: "WA",
          postalCode: "98501",
          country: "US",
        },
        // Never fetched: reprint calls `refreshLabelUrl` rather than opening
        // the stored URL, and no flow taps reprint. Stored because the field
        // is required and a row is never allowed to be empty.
        labelUrl: "https://easypost-files.invalid/e2e-scan-fixture-label.png",
      });
      row = await findRow();
      if (!row) {
        throw new Error("Scan fixture: purchase row was not written");
      }
    }
    // NEO-764: a fixture row filed before the buyer scan page existed has no
    // token. A worker account lives as long as its deployment, so top it up.
    if (row.scanPageToken === undefined) {
      await ctx.db.patch(row._id, { scanPageToken: newScanPageToken() });
    }
    await ensureScanFixtureProfile(ctx, args.userId);

    const scans = [
      {
        // The postmark. USPS's own wording, and the single most alarming
        // string in the timeline — the page glosses it, and the E2E asserts
        // the gloss.
        at: now - 72 * HOUR_MS,
        status: "pre_transit",
        message: "Origin Processing Cancellation of Postage",
        city: "MADISON",
        state: "WI",
        zip: "53703",
        country: "US",
      },
      {
        at: now - 61 * HOUR_MS,
        status: "in_transit",
        message: "Origin Primary Processing",
        city: "MILWAUKEE",
        state: "WI",
        zip: "53203",
        country: "US",
      },
      {
        at: now - 30 * HOUR_MS,
        status: "in_transit",
        message: "Destination MMP Processing",
        city: "TACOMA",
        state: "WA",
        zip: "98409",
        country: "US",
      },
      {
        // The finish line for a letter: the destination post office's
        // "Delivery" scan. Nothing ever confirms the mailbox.
        at: now - 6 * HOUR_MS,
        status: "out_for_delivery",
        message: "Delivery",
        city: "OLYMPIA",
        state: "WA",
        zip: "98501",
        country: "US",
      },
    ];

    const result: { applied: boolean; newScans: number } = await ctx.runMutation(
      internal.shipmentTracking.applyTrackerSnapshot,
      {
        purchaseId: row._id,
        userId: args.userId,
        snapshot: {
          trackerId: SCAN_FIXTURE_TRACKER_ID,
          status: "out_for_delivery",
          statusDetail: "out_for_delivery",
          updatedAt: now,
          lastScanAt: scans[scans.length - 1].at,
          estDeliveryAt: now - 6 * HOUR_MS,
          publicTrackingUrl: SCAN_FIXTURE_PUBLIC_URL,
          scans,
        },
      },
    );

    return {
      purchaseId: row._id,
      scans: scans.length,
      applied: result.applied,
    };
  },
});

/**
 * NEO-764: file the second scan fixture, a label bought and not yet scanned:
 * a buyer link, status `pre_transit`, no scans. Same safety as
 * {@link seedMyTestLabelScans} (internal, fails closed in production, writes
 * only through the product's own purchase writer, idempotent, never deletes).
 * `applied` is true once the row exists.
 */
export const seedMyTestEmptyLabel = internalMutation({
  args: { userId: v.string() },
  returns: v.object({
    purchaseId: v.id("labelPurchases"),
    scans: v.number(),
    applied: v.boolean(),
  }),
  handler: async (ctx, args): Promise<ScanFixtureResult> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test scan seeding is not enabled on this deployment");
    }

    const findRow = async () =>
      await ctx.db
        .query("labelPurchases")
        .withIndex("by_shipment", (q) => q.eq("easypostShipmentId", EMPTY_SCAN_FIXTURE_SHIPMENT_ID))
        .filter((q) => q.eq(q.field("userId"), args.userId))
        .first();

    let row = await findRow();
    if (!row) {
      await ctx.runMutation(internal.shipping.recordLabelPurchase, {
        userId: args.userId,
        easypostShipmentId: EMPTY_SCAN_FIXTURE_SHIPMENT_ID,
        trackingCode: EMPTY_SCAN_FIXTURE_TRACKING_CODE,
        costCents: 78,
        weightOz: 1,
        toAddress: {
          name: EMPTY_SCAN_FIXTURE_RECIPIENT,
          line1: "1 Capitol Way N",
          city: "Olympia",
          state: "WA",
          postalCode: "98501",
          country: "US",
        },
        labelUrl: "https://easypost-files.invalid/e2e-scan-fixture-empty-label.png",
        // The tracker EasyPost returns with a label nobody has scanned yet.
        tracker: {
          trackerId: EMPTY_SCAN_FIXTURE_TRACKER_ID,
          status: "pre_transit",
          updatedAt: Date.now(),
          scans: [],
        },
      });
      row = await findRow();
      if (!row) {
        throw new Error("Empty scan fixture: purchase row was not written");
      }
    }
    if (row.scanPageToken === undefined) {
      await ctx.db.patch(row._id, { scanPageToken: newScanPageToken() });
    }
    await ensureScanFixtureProfile(ctx, args.userId);
    return { purchaseId: row._id, scans: 0, applied: true };
  },
});

/**
 * NEO-764: file the problem-state scan fixtures: a letter returned to sender
 * (two scans: the Madison postmark, then the return scan) and a label whose
 * tracker failed (no scans). Same safety as {@link seedMyTestLabelScans}
 * (internal, fails closed in production, writes only through the product's own
 * purchase and tracker writers, idempotent, never deletes). Each row gets a
 * buyer link and the fixture seller's public profile. The returned row is
 * filed and then given its snapshot through the webhook's own mutation, like
 * the main fixture, so a re-seed re-applies it with fresh times; the failed
 * row carries its tracker at purchase, like the empty fixture. `applied` is
 * true once both rows exist.
 */
export const seedMyTestProblemLabels = internalMutation({
  args: { userId: v.string() },
  returns: v.object({
    purchaseIds: v.array(v.id("labelPurchases")),
    applied: v.boolean(),
  }),
  handler: async (ctx, args): Promise<ProblemScanFixtureResult> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test scan seeding is not enabled on this deployment");
    }

    const now = Date.now();

    const findRow = async (shipmentId: string) =>
      await ctx.db
        .query("labelPurchases")
        .withIndex("by_shipment", (q) => q.eq("easypostShipmentId", shipmentId))
        .filter((q) => q.eq(q.field("userId"), args.userId))
        .first();

    // --- returned to sender: the postmark, then the return scan ---------------
    let returned = await findRow(RETURNED_SCAN_FIXTURE_SHIPMENT_ID);
    if (!returned) {
      await ctx.runMutation(internal.shipping.recordLabelPurchase, {
        userId: args.userId,
        easypostShipmentId: RETURNED_SCAN_FIXTURE_SHIPMENT_ID,
        trackingCode: RETURNED_SCAN_FIXTURE_TRACKING_CODE,
        costCents: 78,
        weightOz: 1,
        toAddress: {
          name: RETURNED_SCAN_FIXTURE_RECIPIENT,
          line1: "1 Capitol Way N",
          city: "Olympia",
          state: "WA",
          postalCode: "98501",
          country: "US",
        },
        labelUrl: "https://easypost-files.invalid/e2e-scan-fixture-returned-label.png",
      });
      returned = await findRow(RETURNED_SCAN_FIXTURE_SHIPMENT_ID);
      if (!returned) {
        throw new Error("Returned scan fixture: purchase row was not written");
      }
    }
    if (returned.scanPageToken === undefined) {
      await ctx.db.patch(returned._id, { scanPageToken: newScanPageToken() });
    }

    const returnedScans = [
      {
        at: now - 72 * HOUR_MS,
        status: "pre_transit",
        message: "Origin Processing Cancellation of Postage",
        city: "MADISON",
        state: "WI",
        zip: "53703",
        country: "US",
      },
      {
        at: now - 24 * HOUR_MS,
        status: "return_to_sender",
        message: "Return to Sender",
        city: "OLYMPIA",
        state: "WA",
        zip: "98501",
        country: "US",
      },
    ];
    await ctx.runMutation(
      internal.shipmentTracking.applyTrackerSnapshot,
      {
        purchaseId: returned._id,
        userId: args.userId,
        snapshot: {
          trackerId: RETURNED_SCAN_FIXTURE_TRACKER_ID,
          status: "return_to_sender",
          statusDetail: "return_to_sender",
          updatedAt: now,
          lastScanAt: returnedScans[returnedScans.length - 1].at,
          publicTrackingUrl: SCAN_FIXTURE_PUBLIC_URL,
          scans: returnedScans,
        },
      },
    );

    // --- failed: a tracker that never scanned and is dead ---------------------
    let failed = await findRow(FAILED_SCAN_FIXTURE_SHIPMENT_ID);
    if (!failed) {
      await ctx.runMutation(internal.shipping.recordLabelPurchase, {
        userId: args.userId,
        easypostShipmentId: FAILED_SCAN_FIXTURE_SHIPMENT_ID,
        trackingCode: FAILED_SCAN_FIXTURE_TRACKING_CODE,
        costCents: 78,
        weightOz: 1,
        toAddress: {
          name: FAILED_SCAN_FIXTURE_RECIPIENT,
          line1: "1 Capitol Way N",
          city: "Olympia",
          state: "WA",
          postalCode: "98501",
          country: "US",
        },
        labelUrl: "https://easypost-files.invalid/e2e-scan-fixture-failed-label.png",
        tracker: {
          trackerId: FAILED_SCAN_FIXTURE_TRACKER_ID,
          status: "failure",
          updatedAt: Date.now(),
          scans: [],
        },
      });
      failed = await findRow(FAILED_SCAN_FIXTURE_SHIPMENT_ID);
      if (!failed) {
        throw new Error("Failed scan fixture: purchase row was not written");
      }
    }
    if (failed.scanPageToken === undefined) {
      await ctx.db.patch(failed._id, { scanPageToken: newScanPageToken() });
    }

    await ensureScanFixtureProfile(ctx, args.userId);
    return {
      purchaseIds: [returned._id, failed._id],
      applied: true,
    };
  },
});

/**
 * NEO-800: file the packing-list spec's label: "Packing Fixture Buyer", bought
 * and not yet scanned (a buyer link, status `pre_transit`, no scans), no order
 * on it. Same safety as {@link seedMyTestEmptyLabel} (internal, fails closed in
 * production, writes only through the product's own purchase writer,
 * idempotent by its shipment id, never deletes). `applied` is true once the
 * row exists.
 */
export const seedMyTestPackingLabel = internalMutation({
  args: { userId: v.string() },
  returns: v.object({
    purchaseId: v.id("labelPurchases"),
    scans: v.number(),
    applied: v.boolean(),
  }),
  handler: async (ctx, args): Promise<ScanFixtureResult> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test scan seeding is not enabled on this deployment");
    }

    const findRow = async () =>
      await ctx.db
        .query("labelPurchases")
        .withIndex("by_shipment", (q) => q.eq("easypostShipmentId", PACKING_FIXTURE_SHIPMENT_ID))
        .filter((q) => q.eq(q.field("userId"), args.userId))
        .first();

    let row = await findRow();
    if (!row) {
      await ctx.runMutation(internal.shipping.recordLabelPurchase, {
        userId: args.userId,
        easypostShipmentId: PACKING_FIXTURE_SHIPMENT_ID,
        trackingCode: PACKING_FIXTURE_TRACKING_CODE,
        costCents: 78,
        weightOz: 1,
        toAddress: {
          name: PACKING_FIXTURE_RECIPIENT,
          line1: "1 Capitol Way N",
          city: "Olympia",
          state: "WA",
          postalCode: "98501",
          country: "US",
        },
        labelUrl: "https://easypost-files.invalid/e2e-scan-fixture-packing-label.png",
        tracker: {
          trackerId: PACKING_FIXTURE_TRACKER_ID,
          status: "pre_transit",
          updatedAt: Date.now(),
          scans: [],
        },
      });
      row = await findRow();
      if (!row) {
        throw new Error("Packing scan fixture: purchase row was not written");
      }
    }
    if (row.scanPageToken === undefined) {
      await ctx.db.patch(row._id, { scanPageToken: newScanPageToken() });
    }
    await ensureScanFixtureProfile(ctx, args.userId);
    return { purchaseId: row._id, scans: 0, applied: true };
  },
});

/**
 * NEO-810: file the scan fixture's public profile with a shop logo
 * (`label-logo`). Same safety as {@link seedMyTestLabelScans} (internal, fails
 * closed in production, idempotent, never deletes); writes only the profile.
 */
export const seedMyTestLogoProfile = internalMutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test logo seeding is not enabled on this deployment");
    }
    await ensureScanFixtureProfile(ctx, args.userId, SCAN_FIXTURE_LOGO_URL);
    return null;
  },
});

/**
 * NEO-464: moves the caller's last dashboard open back past `VISIT_GAP_MS`, so
 * the next open starts a new visit and "N cards filed since your last visit"
 * can be proved live. Nothing else can produce it on demand: a new visit needs
 * thirty minutes away from the dashboard, which no spec can wait.
 *
 * The open lands `VISIT_GAP_MS` plus a second ago, so the next visit's "new"
 * starts there: everything filed in that window counts, which is why a spec
 * reads its own binder's spine, not an exact total. `sinceAt` is dropped (the
 * visit it belonged to is over).
 *
 * Safety, in the same shape as the other helpers in this file: fails closed in
 * production (`TESTING_RESET_SECRET` is unset there); touches only the CALLER's
 * own profile (no userId argument); and changes one timestamp that only decides
 * what the dashboard calls new. It grants nothing and deletes nothing.
 */
export const backdateMyDashboardVisit = mutation({
  args: {},
  returns: v.object({ backdated: v.boolean() }),
  handler: async (ctx) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test dashboard-visit backdating is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    const profile = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    // No open yet: the next one is a first visit whatever this does.
    if (!profile?.dashboardVisit) return { backdated: false };
    await ctx.db.patch(profile._id, {
      dashboardVisit: { seenAt: Date.now() - VISIT_GAP_MS - 1000 },
    });
    return { backdated: true };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// NEO-464 — what a sale and a sync problem look like on the dashboard
// ───────────────────────────────────────────────────────────────────────────

// The marks live in `lib/testSeedMarks` so the order poll can skip a seeded
// order without importing this file; the clear deletes only rows carrying them.
export { TEST_SALE_ORDER_PREFIX, TEST_SYNC_MARK, TEST_OUTBOX_SEQ };

/**
 * A sync record exactly as `seedMyTestSync` wrote it, untouched by any real
 * run since: marked, failed, and never claimed. A real run's claim
 * (`listingDrain.claimVariant`) sets `status: "running"`, a lease and a
 * `progress` ledger without clearing `lastError`, and a run that dies keeps
 * the mark under `status: "error"` with the ledger and any conditions it
 * pushed. Such a record is the drain's, so the seed never replaces it and the
 * clear never deletes it. The seed writes three shapes, all marked: a failed
 * set (`status: "error"`), a recovered one (`status: "idle"`, a later clean
 * run: the mark rides on `lastError`, which a real finish always clears) and
 * (NEO-536) a held one (`status: "idle"` with one card held back, the mark on
 * `lastError` likewise).
 */
function isUntouchedTestSyncRecord(record: Doc<"marketplaceListingSyncs">): boolean {
  return (
    (record.status === "error" || record.status === "idle") &&
    (record.lastError ?? "").startsWith(TEST_SYNC_MARK) &&
    record.leaseToken === undefined &&
    record.progress === undefined &&
    record.conditionsPushed.length === 0
  );
}

/**
 * The caller's copy the dashboard seeds name: the most recently touched line
 * of a catalog card in a box, else in any home, else null. A private card is
 * never one (it has no listing and no variant). Bounded: 200 lines.
 *
 * `variantFree` (the sync seed only): when given, the newest boxed copy whose
 * variant it accepts wins; with none among the 200 read, the pick is the one
 * made without it. A variant is asked once however many copies share it.
 */
async function seedCopyOf(
  ctx: MutationCtx,
  userId: string,
  variantFree?: (variantId: Id<"selectorOptions">) => Promise<boolean>,
): Promise<{ cardId: Id<"cardChecklist">; variantId: Id<"selectorOptions">; boxed: boolean } | null> {
  const rows = await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_and_lastUpdated", (q) => q.eq("ownerId", userId))
    .order("desc")
    .take(200);
  let fallback: { cardId: Id<"cardChecklist">; variantId: Id<"selectorOptions">; boxed: boolean } | null = null;
  let firstBoxed: { cardId: Id<"cardChecklist">; variantId: Id<"selectorOptions">; boxed: boolean } | null = null;
  const asked = new Map<Id<"selectorOptions">, boolean>();
  for (const row of rows) {
    const cardId = ctx.db.normalizeId("cardChecklist", row.cardId);
    if (!cardId || row.variantId === undefined) continue;
    const home = await ctx.db.get(row.homeId);
    if (home?.kind === "box") {
      const boxed = { cardId, variantId: row.variantId, boxed: true };
      if (!variantFree) return boxed;
      firstBoxed ??= boxed;
      let free = asked.get(row.variantId);
      if (free === undefined) {
        free = await variantFree(row.variantId);
        asked.set(row.variantId, free);
      }
      if (free) return boxed;
      continue;
    }
    fallback ??= { cardId, variantId: row.variantId, boxed: false };
  }
  return firstBoxed ?? fallback;
}

/**
 * The platforms the dashboard seeds write on, in the order they are tried. A
 * platform off the Sync status screens on this deployment (MySlabs, until it
 * is wired: `platformOnStatusScreens`) is left out of every seed: nothing there
 * would show it, and NB cannot list or poll there.
 */
const SEEDED_PLATFORMS = ["bsc", "ebay", "myslabs"] as const;

/**
 * The first platform where NB neither pushes the caller's counts nor polls
 * their orders (`listingOutbox.pushesCounts`, the one rule for both), so a
 * seeded order is not read by a poll while the seed is fresh. Null when the
 * caller lists on all of them.
 */
async function quietPlatformOf(ctx: MutationCtx, userId: string): Promise<"bsc" | "ebay" | "myslabs" | null> {
  for (const platform of SEEDED_PLATFORMS) {
    if (!platformOnStatusScreens(platform)) continue;
    const state = await listingStateOf(ctx, userId, platform);
    if (!state || !pushesCounts(state)) return platform;
  }
  return null;
}

/** The status word a seeded paid order waiting to ship carries on `platform` (BSC's READY_TO_SHIP; eBay's and MySlabs' PAID). */
function seededSaleStatus(platform: "bsc" | "ebay" | "myslabs"): string {
  switch (platform) {
    case "bsc":
      return "READY_TO_SHIP";
    case "ebay":
    case "myslabs":
      return "PAID";
  }
}

/**
 * NEO-774: a MySlabs link exactly as `seedMyTestSync` wrote it for a
 * `mayBeListed` hold, and never touched by the drain since: no slab id, status
 * `posting` (until the collector releases the hold) or `ended` (after), no
 * `lastPushedAt` or `pushed`, and `previousSlabIds` exactly `[TEST_SYNC_MARK]`
 * (no real slab has that id, so sale routing never matches it). The drain's
 * `recordMyslabsLinks` patches a row and keeps `previousSlabIds`, so the mark
 * alone does not show the row is still the seed's: any one of the other fields
 * set means the drain wrote it, and it is then a real link.
 */
function isSeededMyslabsLink(link: Doc<"myslabsListingLinks">): boolean {
  const previous = link.previousSlabIds ?? [];
  return (
    link.slabId === undefined &&
    (link.status === "posting" || link.status === "ended") &&
    link.lastPushedAt === undefined &&
    link.pushed === undefined &&
    previous.length === 1 &&
    previous[0] === TEST_SYNC_MARK
  );
}

/**
 * NEO-464: what a sale looks like on the dashboard, for the CALLER only.
 * Writes one paid order waiting to ship (`marketplaceSales`, status
 * READY_TO_SHIP on BuySportsCards; PAID on eBay and MySlabs) for the caller's most
 * recently touched boxed copy (else any catalog copy of theirs, else a line
 * NB could not tie to a card), so the sales section and Out the Door draw.
 * The copy is not lowered (`applied` is set so nothing ever applies it).
 * It sold yesterday; `soldToday` (NEO-853) dates it now instead, so the
 * dashboard's sales today counts it.
 *
 * No marketplace is called for it: the order goes on a platform NB does not
 * poll for the caller (`quietPlatformOf`; with both being polled it is
 * refused), and if the caller starts listing there later, the poll still
 * leaves it out (`listingSales.pollInput` drops every order whose `orderId`
 * carries `TEST_SALE_ORDER_PREFIX`), so it is never re-read by id. The same
 * prefix lets `clearMyTestDashboardSeeds` remove exactly what this wrote.
 *
 * Safety, in the same shape as the other helpers in this file: fails closed
 * in production (`TESTING_RESET_SECRET` is unset there); acts on the caller
 * only (no userId argument).
 */
export const seedMyTestSale = mutation({
  args: { soldToday: v.optional(v.boolean()) },
  returns: v.object({ platform: listingPlatformValidator, orderNo: v.string(), matched: v.boolean() }),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test sale seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    const platform = await quietPlatformOf(ctx, userId);
    if (!platform) {
      throw new Error("This account's orders are polled on every marketplace, so a test sale would be read as a real one.");
    }
    const copy = await seedCopyOf(ctx, userId);
    const now = Date.now();
    const token = newToken().slice(0, 8);
    const orderNo = `TEST-${token.toUpperCase()}`;
    await ctx.db.insert("marketplaceSales", {
      ownerId: userId,
      platform,
      orderId: `${TEST_SALE_ORDER_PREFIX}${token}`,
      orderNo,
      // Sold yesterday, so the row reads "1 day"; or just now, when asked.
      orderDate: args.soldToday === true ? now : now - 86_400_000,
      status: seededSaleStatus(platform),
      totals: { subtotalCents: 500, shippingCents: 100, totalCents: 600 },
      items: [
        {
          platformCardId: `${TEST_SALE_ORDER_PREFIX}${token}-1`,
          ...(copy ? { cardId: copy.cardId } : {}),
          condition: "Near Mint",
          quantity: 1,
          priceCents: 500,
          applied: true,
          appliedAt: now,
          ...(copy ? {} : { problem: "unmatched" as const }),
        },
      ],
      firstSeenAt: now,
      lastUpdated: now,
    });
    return { platform, orderNo, matched: copy !== null };
  },
});

/**
 * NEO-464: what the dashboard's sync status looks like, for the CALLER only,
 * on BuySportsCards, eBay and MySlabs (once the deployment is wired to it), each one reported on its
 * own. `pending`: one card queued for the next sync (`listingOutbox`, seq
 * `TEST_OUTBOX_SEQ`). `error`: one set whose last run failed and held a card
 * back (`marketplaceListingSyncs`, its sentences led by `TEST_SYNC_MARK`).
 * Both name the caller's most recently touched catalog copy (a boxed one
 * first); with none it is refused.
 *
 * Nothing it writes makes NB call a marketplace on its own account:
 * - the queued card goes only on a platform NB does not push for the caller
 *   (`pushesCounts`, as `quietPlatformOf`): a drain reads the queue and would
 *   list it. On a platform NB pushes, it is skipped and the result says so.
 *   It also needs a boxed copy (NB lists only boxed cards); with only a
 *   binder copy it is skipped with a note.
 * - the failed-set record is only a summary NB shows; no drain or cron acts on
 *   an `error` record, and the next real run of that set rewrites it. It
 *   never carries a `lastSuccessAt` and carries no conditions pushed, on any
 *   platform, so that next run treats it exactly like no record (a full
 *   read). A set that already has a record on a platform which is not this
 *   seed's own untouched record (`isUntouchedTestSyncRecord`: a real one, or
 *   a seeded one a real run has claimed) is left alone there: that platform
 *   is skipped with a note, the others still seeded.
 *
 * `recovered` (instead of `error`, never with it): the set's failure, then a
 * later clean sync, as the dashboard reads them: ONE record per set and
 * marketplace, so the later run is the record. It is written as an idle record
 * with a run time and no problems, no `lastSuccessAt` (so the next real run
 * still reads in full, as for a failed seed) and the mark on `lastError`. It
 * replaces a failed seed on the same set (the dashboard then shows the set no
 * more: it put itself right) and, like the failed seed, is left alone where a
 * real record stands, and cleared by the same clear.
 *
 * `held` (NEO-536, instead of `error` or `recovered`, never with them): the
 * set's last sync went through but held the card back for that reason, so
 * the dashboard lists it as holding a card back and, for a reason only the
 * admin team can fix, offers to report it. Written as an idle record (no
 * `lastSuccessAt`, the mark on `lastError` as for a recovered set) whose one
 * problem names the card with that reason; `rejected` and `missingAspect`
 * carry a marked detail. Replaced and left alone, and cleared, as the others.
 * `noLeague` (NEO-569) is written on eBay only: no other platform holds a
 * card back for its league, so the others get a note instead. Likewise
 * `graderNotTaken` (NEO-749) and `mayBeListed` (NEO-774) on MySlabs only, and
 * `sharedTitle` (NEO-979) on eBay and MySlabs: BuySportsCards counts copies as
 * one quantity, so it gets a note.
 *
 * `noShippingService` (NEO-762, only with `held: "rejected"`): the rejected
 * card's `detail` is eBay's no-shipping-service sentence exactly
 * (`EBAY_NO_SHIPPING_SERVICE_REFUSAL`, unmarked: the record's `lastError`
 * carries the mark the clear reads), so the collector sees what a real
 * refusal says. eBay only, as the sentence is eBay's; the others get a note.
 *
 * Safety as `seedMyTestSale`: production refuses it; caller only.
 */
export const seedMyTestSync = mutation({
  args: {
    pending: v.boolean(),
    error: v.boolean(),
    recovered: v.optional(v.boolean()),
    held: v.optional(listingProblemReasonValidator),
    noShippingService: v.optional(v.boolean()),
  },
  returns: v.object({
    platforms: v.array(
      v.object({
        platform: listingPlatformValidator,
        pending: v.boolean(),
        error: v.boolean(),
        recovered: v.optional(v.boolean()),
        held: v.optional(v.boolean()),
        note: v.optional(v.string()),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test sync seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    if (args.error && args.recovered) {
      throw new Error("Ask for a failed set or a recovered one: a recovered set is one a later sync put right.");
    }
    if (args.held !== undefined && (args.error || args.recovered)) {
      throw new Error("Ask for a held set on its own: it is one set's last sync, and so is a failed or recovered one.");
    }
    if (args.noShippingService && args.held !== "rejected") {
      throw new Error("A no-shipping-service refusal is a rejected card: ask for held: rejected with it.");
    }
    // `mayBeListed` is the one seed that also writes a link row, and the set it
    // names must be one with no real MySlabs record: every other seed keeps the
    // newest-copy pick it always had.
    const writesRecord = args.held === "mayBeListed";
    const recordPlatforms = SEEDED_PLATFORMS.filter((platform) => platform === "myslabs" && platformOnStatusScreens(platform));
    // A set that already has a real record is left alone, so this seed names the
    // newest boxed copy whose set has none; else the newest copy.
    const copy = await seedCopyOf(
      ctx,
      userId,
      writesRecord
        ? async (variantId) => {
            for (const platform of recordPlatforms) {
              const existing = await ctx.db
                .query("marketplaceListingSyncs")
                .withIndex("by_owner_variant_platform", (q) =>
                  q.eq("ownerId", userId).eq("variantId", variantId).eq("platform", platform),
                )
                .first();
              if (existing && !isUntouchedTestSyncRecord(existing)) return false;
            }
            return true;
          }
        : undefined,
    );
    if (!copy) {
      throw new Error("Add a card to a box first: the test sync names one of your cards.");
    }
    const now = Date.now();
    const platforms = [];
    for (const platform of SEEDED_PLATFORMS) {
      if (!platformOnStatusScreens(platform)) continue;
      const state = await listingStateOf(ctx, userId, platform);
      const pushes = state !== null && pushesCounts(state);
      const notes: string[] = [];
      let pending = false;
      let error = false;
      if (args.pending) {
        if (pushes) {
          notes.push("no queued card: NB lists this account here, so a real sync would pick it up");
        } else if (!copy.boxed) {
          notes.push("no queued card: your newest card is in a binder, and NB lists only boxed cards");
        } else {
          await ctx.db.insert("listingOutbox", {
            ownerId: userId,
            platform,
            cardId: copy.cardId,
            variantId: copy.variantId,
            seq: TEST_OUTBOX_SEQ,
            changedAt: now,
          });
          pending = true;
        }
      }
      let recovered = false;
      let held = false;
      // `graderNotTaken` and `mayBeListed` are MySlabs' holds, as `noLeague` is eBay's.
      const graderHold = args.held === "graderNotTaken" || args.held === "mayBeListed";
      const lostCreateHold = args.held === "mayBeListed";
      // NEO-979: BuySportsCards never holds a copy for its title.
      const titleHold = args.held === "sharedTitle";
      const heldElsewhere =
        ((args.held === "noLeague" || args.noShippingService) && platform !== "ebay") ||
        (graderHold && platform !== "myslabs") ||
        (titleHold && platform === "bsc");
      if (heldElsewhere) {
        notes.push(
          titleHold
            ? "no held set: BuySportsCards counts copies as one quantity"
            : lostCreateHold
              ? "no held set: only MySlabs holds a card back for a lost create"
              : graderHold
                ? "no held set: only MySlabs holds a graded card back for its grader"
                : args.noShippingService
                  ? "no held set: only eBay refuses a card for its shipping service"
                  : "no held set: only eBay holds a card back for its league",
        );
      }
      if (!heldElsewhere && (args.error || args.recovered || args.held !== undefined)) {
        const asked = args.held !== undefined ? "held set" : args.recovered ? "recovered set" : "failed set";
        const existing = await ctx.db
          .query("marketplaceListingSyncs")
          .withIndex("by_owner_variant_platform", (q) =>
            q.eq("ownerId", userId).eq("variantId", copy.variantId).eq("platform", platform),
          )
          .first();
        if (existing && !isUntouchedTestSyncRecord(existing)) {
          notes.push(
            (existing.lastError ?? "").startsWith(TEST_SYNC_MARK)
              ? `no ${asked}: a real sync has picked up the test record here`
              : `no ${asked}: that set already has a real sync record here`,
          );
        } else {
          const heldDetail =
            args.held === "rejected"
              ? args.noShippingService
                ? EBAY_NO_SHIPPING_SERVICE_REFUSAL
                : `${TEST_SYNC_MARK}The marketplace turned this card down.`
              : args.held === "missingAspect"
                ? `${TEST_SYNC_MARK}Year Manufactured`
                : undefined;
          const record =
            args.held !== undefined
              ? {
                  ownerId: userId,
                  variantId: copy.variantId,
                  platform,
                  status: "idle" as const,
                  lastRunAt: now - 5 * 60_000,
                  // The mark rides on `lastError` as on a recovered record, so the clear finds it.
                  lastError: `${TEST_SYNC_MARK}This set synced and held one card back.`,
                  problems: [
                    { cardId: copy.cardId, reason: args.held, ...(heldDetail !== undefined ? { detail: heldDetail } : {}) },
                  ],
                  problemsTotal: 1,
                  conditionsPushed: [],
                  lastUpdated: now,
                }
              : args.recovered
                ? {
                    ownerId: userId,
                    variantId: copy.variantId,
                    platform,
                    status: "idle" as const,
                    lastRunAt: now - 60_000,
                    // The mark stays on a finished-clean record so the clear finds it; a real finish clears `lastError`.
                    lastError: `${TEST_SYNC_MARK}A sync failed here once, and a later one went through.`,
                    problems: [],
                    problemsTotal: 0,
                    conditionsPushed: [],
                    lastUpdated: now,
                  }
                : {
                    ownerId: userId,
                    variantId: copy.variantId,
                    platform,
                    status: "error" as const,
                    lastRunAt: now - 10 * 60_000,
                    lastError: `${TEST_SYNC_MARK}The marketplace didn't answer, so this set didn't sync. NB tries again on the next sync.`,
                    problems: [{ cardId: copy.cardId, reason: "noPrice" as const, detail: `${TEST_SYNC_MARK}No price set.` }],
                    problemsTotal: 1,
                    conditionsPushed: [],
                    lastUpdated: now,
                  };
          // The hold's other half (`releaseMyslabsPosting` needs both): the
          // `posting` link the drain leaves when a create is never heard back,
          // built with the drain's own helpers. A link of the card's already
          // standing there that the seed did not write is a real one: left
          // alone, and no hold is written without it.
          let linkOk = true;
          if (lostCreateHold) {
            const target = { kind: "raw" as const, condition: myslabsConditionOf("Near Mint") };
            const listingKey = myslabsListingKey(target);
            const sku = listingKey === null ? null : buildMyslabsSku(await myslabsSkuOwnerPart(userId), copy.cardId, listingKey);
            const link =
              listingKey === null
                ? null
                : await ctx.db
                    .query("myslabsListingLinks")
                    .withIndex("by_owner_card_key", (q) => q.eq("ownerId", userId).eq("cardId", copy.cardId).eq("listingKey", listingKey))
                    .first();
            if (listingKey === null || sku === null) {
              linkOk = false;
              notes.push("no held set: NB could not build a SKU for the test link");
            } else if (link !== null && !isSeededMyslabsLink(link)) {
              linkOk = false;
              notes.push("no held set: that card already has a real MySlabs link");
            } else {
              const fresh = {
                ownerId: userId,
                cardId: copy.cardId,
                listingKey,
                target,
                sku,
                status: "posting" as const,
                previousSlabIds: [TEST_SYNC_MARK],
                lastUpdated: now,
              };
              if (link) await ctx.db.replace(link._id, fresh);
              else await ctx.db.insert("myslabsListingLinks", fresh);
            }
          }
          if (linkOk) {
            if (existing) await ctx.db.replace(existing._id, record);
            else await ctx.db.insert("marketplaceListingSyncs", record);
            if (args.held !== undefined) held = true;
            else if (args.recovered) recovered = true;
            else error = true;
          }
        }
      }
      platforms.push({
        platform,
        pending,
        error,
        ...(args.recovered ? { recovered } : {}),
        ...(args.held !== undefined ? { held } : {}),
        ...(notes.length > 0 ? { note: notes.join("; ") } : {}),
      });
    }
    return { platforms };
  },
});

/**
 * NEO-720 — finishes the caller's SEEDED sync records "now", as a real run's
 * `listingDrain.finishVariant` would, so a spec can walk a Mark-fixed request
 * to "landed" or "still held" without a drain (a seeded sync bypasses
 * `finishVariant`, so the seed calls the same settle helper itself). Acts on
 * the records `seedMyTestSync` wrote and no real one: a record is touched only
 * while `isUntouchedTestSyncRecord` holds, and keeps the mark on `lastError`,
 * so `clearMyTestDashboardSeeds` still removes it.
 *   clean   a finished clean run: idle, no problems. Settles.
 *   held    a finished run that still holds a card back: idle, the record's
 *           problems kept (or one card, with `held` as its reason, from the
 *           caller's newest copy when the record has none). Settles.
 *   failed  a failed run: error, the record's problems kept. Nothing settles.
 * `lastRunAt` is now, so the run counts as started after any earlier fix.
 * Safety as `seedMyTestSale`: production refuses it; caller only.
 */
export const seedMyTestSyncFinish = mutation({
  args: {
    outcome: v.union(v.literal("clean"), v.literal("held"), v.literal("failed")),
    held: v.optional(listingProblemReasonValidator),
    platform: v.optional(listingPlatformValidator),
  },
  returns: v.object({
    platforms: v.array(
      v.object({
        platform: listingPlatformValidator,
        finished: v.number(),
        note: v.optional(v.string()),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test sync seeding is not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    const now = Date.now();
    const platforms = [];
    for (const platform of args.platform ? [args.platform] : LISTING_PLATFORMS) {
      const records = await ctx.db
        .query("marketplaceListingSyncs")
        .withIndex("by_owner_platform_run", (q) => q.eq("ownerId", userId).eq("platform", platform))
        .order("desc")
        .take(200);
      let finished = 0;
      const notes: string[] = [];
      for (const record of records) {
        if (!isUntouchedTestSyncRecord(record)) continue;
        if (args.outcome === "failed") {
          await ctx.db.patch(record._id, {
            status: "error",
            lastRunAt: now,
            lastError: `${TEST_SYNC_MARK}The marketplace didn't answer, so this set didn't sync. NB tries again on the next sync.`,
            lastUpdated: now,
          });
        } else if (args.outcome === "clean") {
          await ctx.db.patch(record._id, {
            status: "idle",
            lastRunAt: now,
            lastError: `${TEST_SYNC_MARK}A later sync went through.`,
            problems: [],
            problemsTotal: 0,
            lastUpdated: now,
          });
        } else {
          let problems = record.problems;
          if (problems.length === 0) {
            const copy = await seedCopyOf(ctx, userId);
            if (!copy || copy.variantId !== record.variantId) {
              notes.push("no held card: the record names none and your newest copy is in another set");
              continue;
            }
            problems = [{ cardId: copy.cardId, reason: args.held ?? "noPrice" }];
          }
          await ctx.db.patch(record._id, {
            status: "idle",
            lastRunAt: now,
            lastError: `${TEST_SYNC_MARK}This set synced and held a card back.`,
            problems,
            problemsTotal: problems.length,
            lastUpdated: now,
          });
        }
        if (args.outcome !== "failed") {
          await settleAwaitingRequests(ctx, { ownerId: userId, variantId: record.variantId, platform });
        }
        finished += 1;
      }
      platforms.push({ platform, finished, ...(notes.length > 0 ? { note: notes.join("; ") } : {}) });
    }
    return { platforms };
  },
});

/**
 * NEO-464: removes what `seedMyTestSale` and `seedMyTestSync` wrote for the
 * CALLER, and nothing else: orders whose `orderId` carries
 * `TEST_SALE_ORDER_PREFIX`, queued cards at `TEST_OUTBOX_SEQ`, and sync
 * records still exactly as the seed wrote them (`isUntouchedTestSyncRecord`;
 * one a real run has claimed is the drain's and stays). Bounded reads (the
 * caller's newest 200 orders, 200 queued cards and 200 records per platform).
 * Safety as `seedMyTestSale`.
 */
export const clearMyTestDashboardSeeds = mutation({
  args: {},
  returns: v.object({ sales: v.number(), queued: v.number(), records: v.number() }),
  handler: async (ctx) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test dashboard seeds are not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) {
      throw new Error("Not authenticated");
    }
    const out = { sales: 0, queued: 0, records: 0 };
    const orders = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_owner_date", (q) => q.eq("ownerId", userId))
      .order("desc")
      .take(200);
    for (const order of orders) {
      if (!order.orderId.startsWith(TEST_SALE_ORDER_PREFIX)) continue;
      await ctx.db.delete(order._id);
      out.sales += 1;
    }
    for (const platform of LISTING_PLATFORMS) {
      const queued = await ctx.db
        .query("listingOutbox")
        .withIndex("by_owner_platform_changed", (q) => q.eq("ownerId", userId).eq("platform", platform))
        .take(200);
      for (const row of queued) {
        if (row.seq !== TEST_OUTBOX_SEQ) continue;
        await ctx.db.delete(row._id);
        out.queued += 1;
      }
      const records = await ctx.db
        .query("marketplaceListingSyncs")
        .withIndex("by_owner_platform_run", (q) => q.eq("ownerId", userId).eq("platform", platform))
        .take(200);
      for (const record of records) {
        if (!isUntouchedTestSyncRecord(record)) continue;
        await ctx.db.delete(record._id);
        out.records += 1;
      }
    }
    // NEO-774: the links `seedMyTestSync` wrote beside a `mayBeListed` hold
    // (`isSeededMyslabsLink`). A real link, or one the drain has written since,
    // stays. The caller's first 200 links.
    const links = await ctx.db
      .query("myslabsListingLinks")
      .withIndex("by_owner_card_key", (q) => q.eq("ownerId", userId))
      .take(200);
    for (const link of links) {
      if (isSeededMyslabsLink(link)) await ctx.db.delete(link._id);
    }
    return out;
  },
});

// ── NEO-787: the admin dashboard's usage counts, for the usage spec ────────

/**
 * The nightly count's fixed stand-in (`seedMyTestUsageSnapshot`): distinctive
 * numbers a spec can find on the page, and a `computedAt` that is a different
 * calendar day in UTC (Dec 10, 03:30) than in US Central (Dec 9, 9:30 PM CST),
 * which is the zone the dashboard shows it in.
 */
export const TEST_USAGE_SNAPSHOT = {
  computedAt: Date.UTC(2026, 11, 10, 3, 30),
  days: ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"],
  everyone: {
    users: { total: 7321, new7d: 12, partial: false, daily: [1, 0, 3, 2, 1, 4, 1] },
    collection: { total: 4412, new7d: 37, partial: false, daily: [5, 0, 12, 3, 8, 2, 7] },
    inventory: { total: 905, new7d: 11, partial: false, daily: [0, 2, 1, 0, 5, 3, 0] },
  },
  withoutAdmins: {
    users: { total: 7300, new7d: 10, partial: false, daily: [1, 0, 2, 2, 1, 3, 1] },
    collection: { total: 4300, new7d: 30, partial: false, daily: [4, 0, 10, 2, 6, 2, 6] },
    inventory: { total: 880, new7d: 8, partial: false, daily: [0, 2, 1, 0, 3, 2, 0] },
  },
};

/**
 * NEO-787: puts the dashboard's one `usageSnapshots` row in a known state for
 * the usage spec. `present: true` replaces whatever the table holds (the
 * nightly count, a stale seed) with `TEST_USAGE_SNAPSHOT`, so exactly one row
 * remains; `present: false` deletes every row, which is the "Counts arrive
 * after tonight's run." state. The snapshot is one global row, not the
 * caller's, so only an admin may write it, and the nightly run replaces it.
 * Safety as `seedMyTestSale`: production refuses it (no `TESTING_RESET_SECRET`
 * there).
 */
export const seedMyTestUsageSnapshot = mutation({
  args: { present: v.boolean() },
  returns: v.object({ present: v.boolean() }),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("The test usage snapshot is not enabled on this deployment");
    }
    await requireAdmin(ctx);
    const rows = await ctx.db.query("usageSnapshots").take(100);
    for (const row of rows) await ctx.db.delete(row._id);
    if (args.present) await ctx.db.insert("usageSnapshots", TEST_USAGE_SNAPSHOT);
    return { present: args.present };
  },
});

// ── NEO-500: a BuySportsCards order to pick, for the Pick List spec ────────

/** Lines one seeded order may name, and copies one line may sell. */
const PICK_SEED_MAX_CARDS = 20;
const PICK_SEED_MAX_QUANTITY = 10;
/** Boxes and box copies the seed looks through (a suite account holds a handful). */
const PICK_SEED_SCAN = 500;
/** Described unmatched lines (`listedLines`) one seeded order may carry. */
const PICK_SEED_MAX_LISTED = 3;
/** A pick line for a card with no BSC id carries this + the card's id as its `platformCardId`. */
const PICK_SEED_NO_REF_ID_PREFIX = "nb-test-pick-card-";
/** The spec-minted order number: one token, so it is also a safe id suffix. */
const PICK_SEED_ORDER_NO_RE = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * NEO-500 — a BuySportsCards order on the CALLER's account, recorded and
 * applied exactly as the order poll would, for the Pick List spec. Sales
 * cannot be made on cue (the seller accounts are shared, and a real BSC order
 * is a real buyer), so this builds the projected order the poll would have
 * stored and runs the poll's own two steps (`recordOrderCore`,
 * `applySaleLinesCore`) in this one mutation, skipping only the poll gate
 * (whether the account's listing state polls sales).
 *
 * The order: status READY_TO_SHIP, `orderId` = `TEST_SALE_ORDER_PREFIX` +
 * `orderNo` (so the poll never re-reads it from BSC), one line per
 * `cards` entry over the caller's box named `boxName`: the card in that box
 * with that card number (exactly one, or it refuses), its BSC card id from the
 * card's own `platformData.bsc.ref` (a card with none, rule 6, gets the test id
 * `nb-test-pick-card-<card id>` for the line, and the card holds it only for
 * the apply, then goes back to carrying no id), the BSC condition the box copy's NB
 * condition lists as, and the SKU NB would have pushed for (card, condition,
 * box). `badLine` adds one line whose SKU is not NB's ("Can't find it").
 * `listedLines` (NEO-509, at most `PICK_SEED_MAX_LISTED`) adds one more line
 * per entry that NB cannot match, whose description (`listed`) names a card
 * in the set of the order's first card: the sport row's name and its BSC
 * sport id (its `platformData.bsc` slot, so the store resolves NB's sport by
 * id as it would for a real order), the year row's name, the set as the Pick
 * List labels it (`${season} ${name}`), the given players, the given card
 * number, and variant "Base". A blank or absent `cardNumber` writes no
 * `cardNo` at all: a description with too little to file the line under a
 * set (it stays under "Can't find it" and still shows what BSC said). Each
 * line carries its own BSC card id and SKU (`nb-test-listed-card-<n>`,
 * `nb-test-listed-not-an-nb-sku-<n>`, n from 1), so the store keys them
 * apart.
 * Seeding an `orderNo` that exists records the stored order again as it is
 * (a retried hop applies nothing twice and does not look at the box again);
 * `ship` re-records it as SHIPPED, which takes it off the Pick List.
 *
 * Safety, in the same shape as the other seeds here:
 *   - fails closed in production (`TESTING_RESET_SECRET` is unset there);
 *   - only the CALLER's rows: their box, their copies, their sale (no owner
 *     argument to spoof);
 *   - calls no marketplace, and refuses outright while the caller pushes
 *     counts to any platform (`listsAnywhere`): the suite's accounts carry the
 *     test marker, so the copies it lowers queue nothing for a drain.
 */
export const seedMyTestPickOrder = mutation({
  args: {
    orderNo: v.string(),
    boxName: v.optional(v.string()),
    cards: v.optional(v.array(v.object({ cardNumber: v.string(), quantity: v.number() }))),
    badLine: v.optional(v.boolean()),
    listedLines: v.optional(v.array(v.object({ cardNumber: v.optional(v.string()), players: v.string() }))),
    ship: v.optional(v.boolean()),
  },
  returns: v.object({ saleId: v.id("marketplaceSales"), lines: v.number(), applied: v.number() }),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("The pick-order seed is not enabled on this deployment");
    }
    const ownerId = await getCurrentUserId(ctx);
    if (!ownerId) throw new Error("Not authenticated");
    if (!PICK_SEED_ORDER_NO_RE.test(args.orderNo)) throw new Error("orderNo must be one token (letters, digits, - or _)");
    if (await listsAnywhere(ctx, ownerId)) {
      throw new Error("The pick-order seed refuses an account that pushes to a marketplace");
    }
    const orderId = `${TEST_SALE_ORDER_PREFIX}${args.orderNo}`;
    const existing = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_owner_platform_order", (q) => q.eq("ownerId", ownerId).eq("platform", "bsc").eq("orderId", orderId))
      .unique();

    let order: ProjectedOrder;
    // Cards given a test BuySportsCards id for the apply, with the
    // `platformData` each held before, to put back after it.
    const stamped = new Map<Id<"cardChecklist">, Doc<"cardChecklist">["platformData"]>();
    if (args.ship && !existing) throw new Error(`No seeded order ${args.orderNo} to ship`);
    if (existing) {
      // Seeded before: record the stored order again (a retried hop, or
      // `ship`), never re-resolved from the box, whose copies it took.
      order = {
        orderId,
        orderNo: existing.orderNo,
        orderDate: existing.orderDate,
        status: args.ship ? "SHIPPED" : existing.status,
        totals: existing.totals,
        items: existing.items.map((item) => ({
          platformCardId: item.platformCardId,
          condition: item.condition,
          quantity: item.quantity,
          priceCents: item.priceCents,
          ...(item.sellerSku !== undefined ? { sellerSku: item.sellerSku } : {}),
          graded: false,
        })),
      };
    } else {
      const cards = args.cards ?? [];
      if (cards.length === 0 || cards.length > PICK_SEED_MAX_CARDS) {
        throw new Error(`cards must name 1-${PICK_SEED_MAX_CARDS} cards`);
      }
      const wantListed = args.listedLines ?? [];
      if (wantListed.length > PICK_SEED_MAX_LISTED) {
        throw new Error(`listedLines may name at most ${PICK_SEED_MAX_LISTED} lines`);
      }
      // Checked before anything is read: players are required, a card number
      // is optional (blank = none), and each present value is display text
      // within the bound the store keeps.
      const listedLines = wantListed.map((line, i): { players: string; cardNo?: string } => {
        const players = bscListedText(line.players, BSC_LISTED_BOUNDS.players);
        const rawNo = (line.cardNumber ?? "").trim();
        const cardNo = rawNo === "" ? undefined : bscListedText(rawNo, BSC_LISTED_BOUNDS.cardNo);
        if (players === null || cardNo === null) {
          throw new Error(`listedLines[${i}] needs players, and a card number only if any, within bounds`);
        }
        return { players, ...(cardNo !== undefined ? { cardNo } : {}) };
      });
      const boxName = (args.boxName ?? "").trim();
      const boxes = (
        await ctx.db
          .query("collectionContainers")
          .withIndex("by_owner_and_system", (q) => q.eq("ownerId", ownerId).eq("system", undefined))
          .take(PICK_SEED_SCAN)
      ).filter((c) => c.kind === "box" && c.name.trim() === boxName);
      if (boxes.length !== 1) throw new Error(`Expected exactly one box named "${boxName}", found ${boxes.length}`);
      const box = boxes[0];
      const copies = await ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_home_slot", (q) => q.eq("ownerId", ownerId).eq("homeId", box._id))
        .take(PICK_SEED_SCAN);
      const eras = new Map<string, BscEra | null>();
      const items: ProjectedOrder["items"] = [];
      let firstCard: Doc<"cardChecklist"> | null = null;
      for (const want of cards) {
        if (!Number.isInteger(want.quantity) || want.quantity < 1 || want.quantity > PICK_SEED_MAX_QUANTITY) {
          throw new Error(`quantity must be 1-${PICK_SEED_MAX_QUANTITY}`);
        }
        // The box's catalog cards with this number: exactly one.
        const matches = new Map<string, Doc<"cardChecklist">>();
        for (const copy of copies) {
          const cardId = ctx.db.normalizeId("cardChecklist", copy.cardId);
          if (!cardId || matches.has(cardId)) continue;
          const card = await ctx.db.get(cardId);
          if (card && card.cardNumber === want.cardNumber) matches.set(cardId, card);
        }
        if (matches.size !== 1) {
          throw new Error(`Expected one card #${want.cardNumber} in "${boxName}", found ${matches.size}`);
        }
        const card = [...matches.values()][0];
        firstCard ??= card;
        // A card with no BuySportsCards id is a row like any other (rule 6):
        // the line carries a test `platformCardId` in its place. The apply
        // step's id guard reads the card's own ref, so the card carries that
        // test id for the apply and is put back exactly as it was straight
        // after (one transaction; see `unstamp` below).
        let ref = card.platformData?.bsc?.ref;
        if (!ref) {
          ref = `${PICK_SEED_NO_REF_ID_PREFIX}${card._id}`;
          if (!stamped.has(card._id)) {
            stamped.set(card._id, card.platformData);
            await ctx.db.patch(card._id, {
              platformData: { ...card.platformData, bsc: { ...card.platformData?.bsc, ref } },
            });
          }
        }
        const copy = copies.find((c) => c.cardId === card._id && c.grading === undefined && c.condition !== undefined);
        if (!copy?.condition) throw new Error(`Card #${want.cardNumber} has no raw copy with a condition in "${boxName}"`);
        const era = await eraOfVariant(ctx, card.selectorOptionId, eras);
        if (era === null) throw new Error(`Card #${want.cardNumber} has no year to read its BSC era from`);
        const bscCondition = bscConditionFor(copy.condition, era);
        items.push({
          platformCardId: ref,
          condition: bscCondition,
          quantity: want.quantity,
          priceCents: 100,
          sellerSku: buildListingSku({ cardId: card._id, bscCondition, boxId: box._id }),
          graded: false,
        });
      }
      if (args.badLine) {
        items.push({
          platformCardId: "nb-test-unknown-card",
          condition: "near_mint",
          quantity: 1,
          priceCents: 100,
          sellerSku: "nb-test-not-an-nb-sku",
          graded: false,
        });
      }
      if (listedLines.length > 0 && firstCard) {
        const set = await new CatalogReader(ctx).setRef(firstCard.selectorOptionId);
        if (!set?.sport || !set.year) throw new Error(`Card #${firstCard.cardNumber} has no sport, year or set above it`);
        const sportRow = await ctx.db.get(set.sport._id);
        const platformSportId = sportRow ? slotIds(sportRow, "bsc")[0] : undefined;
        for (const [i, line] of listedLines.entries()) {
          items.push({
            platformCardId: `nb-test-listed-card-${i + 1}`,
            condition: "near_mint",
            quantity: 1,
            priceCents: 100,
            sellerSku: `nb-test-listed-not-an-nb-sku-${i + 1}`,
            graded: false,
            listed: {
              sport: set.sport.name,
              ...(platformSportId !== undefined ? { platformSportId } : {}),
              year: set.year.name,
              setName: `${set.season} ${set.name}`,
              players: line.players,
              ...(line.cardNo !== undefined ? { cardNo: line.cardNo } : {}),
              variant: "Base",
            },
          });
        }
      }
      const subtotalCents = items.reduce((sum, item) => sum + item.quantity * item.priceCents, 0);
      order = {
        orderId,
        orderNo: args.orderNo,
        orderDate: Date.now(),
        status: "READY_TO_SHIP",
        totals: { subtotalCents, totalCents: subtotalCents },
        items,
      };
    }

    const recorded = await recordOrderCore(ctx, { ownerId, platform: "bsc", order }, { skipPollGate: true });
    if (recorded.saleId === null) throw new Error("The order was not recorded");
    let applied = 0;
    for (let i = 0; i < recorded.toApply.length; i += SALE_ITEMS_PER_APPLY) {
      const r = await applySaleLinesCore(
        ctx,
        { ownerId, saleId: recorded.saleId, indexes: recorded.toApply.slice(i, i + SALE_ITEMS_PER_APPLY) },
        { skipPollGate: true },
      );
      applied += r.applied;
    }
    // `unstamp`: the cards that took a test id for the apply go back to what
    // they held, so the seed leaves no marketplace id on a card that had none.
    for (const [cardId, platformData] of stamped) await ctx.db.patch(cardId, { platformData });
    return { saleId: recorded.saleId, lines: order.items.length, applied };
  },
});

// ── NEO-800: a shipped BuySportsCards order to pack, for the packing list spec ─

/** The reference seed's set the packing order's cards are read from. */
const PACKING_SEED_SET = { season: "2024", name: "Topps Chrome" } as const;
/** Rows the packing seed looks through for the set and its variant rows. */
const PACKING_SEED_SCAN = 200;

/** The reference seed's set and its variant-type rows, exactly one set or it refuses. */
async function loadPackingSeedSet(ctx: MutationCtx) {
  // Exactly one set row of that name whose season matches.
  const reader = new CatalogReader(ctx);
  const named = (
    await ctx.db
      .query("selectorOptions")
      .withIndex("by_value", (q) => q.eq("value", PACKING_SEED_SET.name))
      .take(PACKING_SEED_SCAN)
  ).filter((row) => row.level === "setName");
  const sets = [];
  for (const row of named) {
    const ref = await reader.setRef(row._id);
    if (ref && ref.season === PACKING_SEED_SET.season) sets.push(ref);
  }
  if (sets.length !== 1) {
    throw new Error(`Expected exactly one ${PACKING_SEED_SET.season} ${PACKING_SEED_SET.name}, found ${sets.length}`);
  }
  const set = sets[0];
  const types = await ctx.db
    .query("selectorOptions")
    .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", set._id))
    .take(PACKING_SEED_SCAN);
  return { set, types };
}

/**
 * NEO-800 — a SHIPPED BuySportsCards order on the CALLER's account whose lines
 * name cards of the reference seed's 2024 Topps Chrome, for the buyer's packing
 * list spec. Unlike {@link seedMyTestPickOrder} it needs no box and takes no
 * copy: the order is written already applied (`applied: true`, no `from`, so
 * the packing list draws each card) and shipped, so it never reaches the Pick
 * List. Each `cards` entry is `{ cardNumber, quantity, insert? }`: the card
 * with that number on the set's Base, or, with `insert`, on that Insert row
 * (for example "Future Stars"); the set, the Base or insert row and the card
 * are each exactly one or it refuses. `listedLines` (at most
 * `PICK_SEED_MAX_LISTED`) adds one line per entry that NB has no card for and
 * that carries the sale's own words (year, set, players, optional card number,
 * variant "Base"), as a real order NB could not match would.
 * `heldCards` (NEO-816) adds one line per `{ cardId, quantity }` for a card of
 * the CALLER's own wherever it sits (a hand-made set, a parallel under an
 * insert): the caller must hold it, a copy line of theirs, or it refuses. An
 * order of `heldCards` alone reads nothing of the reference seed's set. Lines
 * come in the order: `cards`, `heldCards`, `listedLines`.
 *
 * The order: `orderId` = `TEST_SALE_ORDER_PREFIX` + `orderNo` (so the poll
 * never re-reads it), `orderNo` the spec's own token, status SHIPPED, $1.00 a
 * copy. Seeding an `orderNo` that exists changes nothing and returns it.
 * Linking it to a label is the seller's step in Label History.
 *
 * Safety, in the same shape as `seedMyTestPickOrder`: fails closed in
 * production (`TESTING_RESET_SECRET` is unset there); writes only the CALLER's
 * sale (no owner argument to spoof); calls no marketplace.
 */
export const seedMyTestPackingOrder = mutation({
  args: {
    orderNo: v.string(),
    cards: v.optional(
      v.array(v.object({ cardNumber: v.string(), quantity: v.number(), insert: v.optional(v.string()) })),
    ),
    listedLines: v.optional(v.array(v.object({ cardNumber: v.optional(v.string()), players: v.string() }))),
    heldCards: v.optional(v.array(v.object({ cardId: v.string(), quantity: v.number() }))),
    /**
     * NEO-810 — one shipment on the order, as a marketplace read would store it
     * (`marketplaceSales.shipments`). Ignored when the order already exists.
     */
    shipment: v.optional(saleShipmentValidator),
  },
  returns: v.object({ saleId: v.id("marketplaceSales"), lines: v.number() }),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("The packing-order seed is not enabled on this deployment");
    }
    if (args.shipment !== undefined && readTrackingNumber(args.shipment.trackingNumber) === null) {
      throw new Error("shipment.trackingNumber must be 8-40 letters and digits");
    }
    const ownerId = await getCurrentUserId(ctx);
    if (!ownerId) throw new Error("Not authenticated");
    if (!PICK_SEED_ORDER_NO_RE.test(args.orderNo)) throw new Error("orderNo must be one token (letters, digits, - or _)");

    const orderId = `${TEST_SALE_ORDER_PREFIX}${args.orderNo}`;
    const existing = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_owner_platform_order", (q) => q.eq("ownerId", ownerId).eq("platform", "bsc").eq("orderId", orderId))
      .unique();
    if (existing) return { saleId: existing._id, lines: existing.items.length };

    const cards = args.cards ?? [];
    const held = args.heldCards ?? [];
    const wantListed = args.listedLines ?? [];
    if (cards.length + held.length + wantListed.length === 0 || cards.length + held.length > PICK_SEED_MAX_CARDS) {
      throw new Error(`cards must name up to ${PICK_SEED_MAX_CARDS} cards, and the order needs at least one line`);
    }
    if (wantListed.length > PICK_SEED_MAX_LISTED) {
      throw new Error(`listedLines may name at most ${PICK_SEED_MAX_LISTED} lines`);
    }
    const listedLines = wantListed.map((line, i): { players: string; cardNo?: string } => {
      const players = bscListedText(line.players, BSC_LISTED_BOUNDS.players);
      const rawNo = (line.cardNumber ?? "").trim();
      const cardNo = rawNo === "" ? undefined : bscListedText(rawNo, BSC_LISTED_BOUNDS.cardNo);
      if (players === null || cardNo === null) {
        throw new Error(`listedLines[${i}] needs players, and a card number only if any, within bounds`);
      }
      return { players, ...(cardNo !== undefined ? { cardNo } : {}) };
    });

    // The seed's set is read only when a line needs it (a Base or Insert card
    // by number, or a described line); an order of `heldCards` alone does not.
    const seedSet = cards.length > 0 || listedLines.length > 0 ? await loadPackingSeedSet(ctx) : null;

    const now = Date.now();
    const items: Doc<"marketplaceSales">["items"] = [];
    for (const [i, want] of cards.entries()) {
      if (!Number.isInteger(want.quantity) || want.quantity < 1 || want.quantity > PICK_SEED_MAX_QUANTITY) {
        throw new Error(`quantity must be 1-${PICK_SEED_MAX_QUANTITY}`);
      }
      if (!seedSet) throw new Error("The packing seed's set was not read");
      const { types } = seedSet;
      // The row the card hangs off: the set's Base, or the named Insert row.
      let rows: Array<Id<"selectorOptions">>;
      if (want.insert === undefined) {
        rows = types.filter((type) => variantTypeKind(type) === "base").map((type) => type._id);
      } else {
        rows = [];
        for (const type of types.filter((row) => variantTypeKind(row) === "insert")) {
          const inserts = await ctx.db
            .query("selectorOptions")
            .withIndex("by_level_and_parent", (q) => q.eq("level", "insert").eq("parentId", type._id))
            .take(PACKING_SEED_SCAN);
          rows.push(...inserts.filter((row) => row.value === want.insert).map((row) => row._id));
        }
      }
      if (rows.length !== 1) {
        throw new Error(`Expected one ${want.insert ?? "Base"} row in the set, found ${rows.length}`);
      }
      const matches = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option_and_number", (q) => q.eq("selectorOptionId", rows[0]).eq("cardNumber", want.cardNumber))
        .take(2);
      if (matches.length !== 1) {
        throw new Error(`Expected one card #${want.cardNumber} on ${want.insert ?? "Base"}, found ${matches.length}`);
      }
      items.push({
        platformCardId: `nb-test-packing-card-${i + 1}`,
        cardId: matches[0]._id,
        condition: "near_mint",
        quantity: want.quantity,
        priceCents: 100,
        applied: true,
        appliedAt: now,
      });
    }
    // `heldCards`: cards of the CALLER's own, named by id wherever they sit in
    // any set (a hand-made one, a parallel under an insert). The caller must
    // hold the card, a copy line of theirs, or it refuses.
    for (const [i, want] of held.entries()) {
      if (!Number.isInteger(want.quantity) || want.quantity < 1 || want.quantity > PICK_SEED_MAX_QUANTITY) {
        throw new Error(`quantity must be 1-${PICK_SEED_MAX_QUANTITY}`);
      }
      const cardId = ctx.db.normalizeId("cardChecklist", want.cardId);
      const card = cardId ? await ctx.db.get(cardId) : null;
      const line = cardId
        ? await ctx.db
            .query("collectionCopies")
            .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ownerId).eq("cardId", cardId))
            .first()
        : null;
      if (!cardId || !card || !line) throw new Error(`heldCards[${i}] is not a card the caller holds`);
      items.push({
        platformCardId: `nb-test-packing-held-${i + 1}`,
        cardId,
        condition: "near_mint",
        quantity: want.quantity,
        priceCents: 100,
        applied: true,
        appliedAt: now,
      });
    }
    for (const [i, line] of listedLines.entries()) {
      if (!seedSet) throw new Error("The packing seed's set was not read");
      const { set } = seedSet;
      items.push({
        platformCardId: `nb-test-packing-listed-${i + 1}`,
        condition: "near_mint",
        quantity: 1,
        priceCents: 100,
        applied: false,
        problem: "unmatched",
        listed: {
          ...(set.year ? { year: set.year.name } : {}),
          setName: `${set.season} ${set.name}`,
          players: line.players,
          ...(line.cardNo !== undefined ? { cardNo: line.cardNo } : {}),
          variant: "Base",
        },
      });
    }

    const subtotalCents = items.reduce((sum, item) => sum + item.quantity * item.priceCents, 0);
    const saleId = await ctx.db.insert("marketplaceSales", {
      ownerId,
      platform: "bsc",
      orderId,
      orderNo: args.orderNo,
      orderDate: now,
      status: "SHIPPED",
      totals: { subtotalCents, totalCents: subtotalCents },
      items,
      firstSeenAt: now,
      lastUpdated: now,
      // NEO-810 — this direct insert never passes `recordOrderCore`, so it mints
      // the order's buyer-page token itself.
      trackPageToken: newScanPageToken(),
      ...(args.shipment !== undefined ? { shipments: [args.shipment] } : {}),
    });
    return { saleId, lines: items.length };
  },
});

// ── NEO-520: an eBay order NB didn't list, for the unmatched-sale spec ─────

/** Lines one seeded eBay order may carry, and copies one line may sell. */
const EBAY_SEED_MAX_LINES = 3;
const EBAY_SEED_MAX_QUANTITY = 10;

/**
 * A line's quantity, bounded in the validator: one of the whole numbers
 * 1..`EBAY_SEED_MAX_QUANTITY`, so a zero, fractional or huge quantity is
 * refused before the handler runs (typed `number` for the caller). The
 * line count and the title cannot be bounded by a Convex validator, so
 * `ebaySeedLinesProblem` checks them first thing in the handler.
 */
const ebaySeedQuantityValidator = v.union(
  ...Array.from({ length: EBAY_SEED_MAX_QUANTITY }, (_, i) => v.literal(i + 1)),
);

/**
 * Why `lines` is out of bounds, or null: at most `EBAY_SEED_MAX_LINES`
 * lines, each quantity a whole number 1..`EBAY_SEED_MAX_QUANTITY` (again,
 * beside the validator), each title one `ebayLineTitle` keeps (bounded,
 * no control or format character). Runs before any read, on every call that
 * names lines (a retry or `ship` included), so nothing unbounded goes
 * further. Whether a new order names at least one line is checked where the
 * order is built.
 */
function ebaySeedLinesProblem(lines: ReadonlyArray<{ title?: string; quantity: number }>): string | null {
  if (lines.length > EBAY_SEED_MAX_LINES) return `lines must name 1-${EBAY_SEED_MAX_LINES} lines`;
  for (let i = 0; i < lines.length; i += 1) {
    const { quantity, title } = lines[i];
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > EBAY_SEED_MAX_QUANTITY) {
      return `quantity must be 1-${EBAY_SEED_MAX_QUANTITY}`;
    }
    if (title !== undefined && ebayLineTitle(title) === null) return `lines[${i}].title is not a title NB would keep`;
  }
  return null;
}

/**
 * NEO-520 — an eBay order on the CALLER's account whose every line is one
 * NeonBinder didn't list (no NB SKU), recorded and applied exactly as the
 * order poll would, for the unmatched-sale spec. A real sandbox order can't
 * be made on cue, so this builds the raw Fulfillment `Order` the poll reads
 * and runs it through the poll's own path: `projectEbayOrder` (the real
 * projection, title bounds included) → `projectEbayOrderForRecord` (with no
 * date floor) → `recordOrderCore` → `applySaleLinesCore`, skipping only the
 * poll gate (whether the account's listing state polls sales).
 *
 * The order: PAID, NOT_STARTED, created now, `orderId` =
 * `TEST_SALE_ORDER_PREFIX` + `orderNo` (so the poll never re-reads it from
 * eBay; the order number shown is the spec's own token). One line per
 * `lines` entry (1-3): legacy item id `nb-test-item-<n>`, SKU
 * `nb-test-other-<n>` (not NB's, so the apply refuses it as unmatched and
 * touches no box), the given quantity at $1.00 each, and the given title (a
 * title the projection would drop is refused here instead, so the spec never
 * lands on the no-title words by accident; an absent title sends none). No
 * buyer, ship-to or any other buyer field is written.
 * Seeding an `orderNo` that exists records the stored order again as it is;
 * `ship` re-records it as FULFILLED, which takes it off the Pick List.
 *
 * Safety, in the same shape as `seedMyTestPickOrder`:
 *   - fails closed in production (`TESTING_RESET_SECRET` is unset there);
 *   - only the CALLER's rows (no owner argument to spoof);
 *   - calls no marketplace, and refuses outright while the caller pushes
 *     counts to any platform (`listsAnywhere`);
 *   - every argument is bounded before any read: the quantity in the
 *     validator, the order number, line count and titles first thing in the
 *     handler.
 */
export const seedMyTestEbayOrder = mutation({
  args: {
    orderNo: v.string(),
    lines: v.optional(v.array(v.object({ title: v.optional(v.string()), quantity: ebaySeedQuantityValidator }))),
    ship: v.optional(v.boolean()),
  },
  returns: v.object({ saleId: v.id("marketplaceSales"), lines: v.number(), applied: v.number() }),
  handler: async (ctx, args) => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("The eBay order seed is not enabled on this deployment");
    }
    const ownerId = await getCurrentUserId(ctx);
    if (!ownerId) throw new Error("Not authenticated");
    if (!PICK_SEED_ORDER_NO_RE.test(args.orderNo)) throw new Error("orderNo must be one token (letters, digits, - or _)");
    const linesProblem = args.lines !== undefined ? ebaySeedLinesProblem(args.lines) : null;
    if (linesProblem !== null) throw new Error(linesProblem);
    if (await listsAnywhere(ctx, ownerId)) {
      throw new Error("The eBay order seed refuses an account that pushes to a marketplace");
    }
    const orderId = `${TEST_SALE_ORDER_PREFIX}${args.orderNo}`;
    const existing = await ctx.db
      .query("marketplaceSales")
      .withIndex("by_owner_platform_order", (q) => q.eq("ownerId", ownerId).eq("platform", "ebay").eq("orderId", orderId))
      .unique();

    let order: ProjectedOrder;
    if (args.ship && !existing) throw new Error(`No seeded eBay order ${args.orderNo} to ship`);
    if (existing) {
      // Seeded before: record the stored order again (a retried hop, or `ship`).
      order = {
        orderId,
        orderNo: existing.orderNo,
        orderDate: existing.orderDate,
        status: args.ship ? "FULFILLED" : existing.status,
        totals: existing.totals,
        items: existing.items.map((item) => ({
          platformCardId: item.platformCardId,
          condition: item.condition,
          quantity: item.quantity,
          priceCents: item.priceCents,
          ...(item.sellerSku !== undefined ? { sellerSku: item.sellerSku } : {}),
          graded: false,
        })),
      };
    } else {
      // Bounded above (`ebaySeedLinesProblem`); a new order needs a line.
      const lines = args.lines ?? [];
      if (lines.length === 0) throw new Error(`lines must name 1-${EBAY_SEED_MAX_LINES} lines`);
      const lineItems = lines.map((line, i) => ({
        lineItemId: `nb-test-line-${i + 1}`,
        legacyItemId: `nb-test-item-${i + 1}`,
        sku: `nb-test-other-${i + 1}`,
        ...(line.title !== undefined ? { title: line.title } : {}),
        quantity: line.quantity,
        lineItemCost: { value: line.quantity.toFixed(2), currency: "USD" },
      }));
      const subtotal = lines.reduce((sum, line) => sum + line.quantity, 0).toFixed(2);
      const created = new Date().toISOString();
      const raw = {
        orderId,
        creationDate: created,
        lastModifiedDate: created,
        orderPaymentStatus: "PAID",
        orderFulfillmentStatus: "NOT_STARTED",
        pricingSummary: {
          priceSubtotal: { value: subtotal, currency: "USD" },
          total: { value: subtotal, currency: "USD" },
        },
        lineItems,
      };
      const projected = projectEbayOrder(raw);
      const recordable = projected ? projectEbayOrderForRecord(projected, { otherOrdersFrom: null }) : null;
      if (!recordable) throw new Error("The seeded eBay order did not project");
      // eBay shows the order id as its number; the spec reads its own token.
      order = { ...recordable, orderNo: args.orderNo };
    }

    const recorded = await recordOrderCore(ctx, { ownerId, platform: "ebay", order }, { skipPollGate: true });
    if (recorded.saleId === null) throw new Error("The order was not recorded");
    let applied = 0;
    for (let i = 0; i < recorded.toApply.length; i += SALE_ITEMS_PER_APPLY) {
      const r = await applySaleLinesCore(
        ctx,
        { ownerId, saleId: recorded.saleId, indexes: recorded.toApply.slice(i, i + SALE_ITEMS_PER_APPLY) },
        { skipPollGate: true },
      );
      applied += r.applied;
    }
    return { saleId: recorded.saleId, lines: order.items.length, applied };
  },
});

/**
 * NEO-677 — plant one MLB sync suggestion on a team or player the spec made, so
 * the review screens have something to show without waiting for the nightly
 * sync (which needs MLB's API and a prod-only flag).
 *
 * Targets are found by NAME, because a spec that made a row through the UI
 * does not know its id: a player by its name, a team by its full name
 * ("San Diego Padres"). Exactly one row must answer to it. Goes through
 * `upsertSuggestion`, the table's only writer, so the row is the one the sync
 * would raise (and a repeat is an update, not a second row).
 *
 * Safety, in the shape of the other seeds here: fails closed where
 * `TESTING_RESET_SECRET` is unset (production), and only an admin may call it.
 */
export const seedMyTestMlbSuggestion = mutation({
  args: {
    kind: v.union(
      v.literal("teamName"),
      v.literal("teamParentClub"),
      v.literal("playerName"),
      v.literal("playerBirthDate"),
      v.literal("playerIdentity"),
      v.literal("managerPlayingOverlap"),
    ),
    /** A player's name, or a team's full name. */
    targetName: v.string(),
    season: v.number(),
    mlbName: v.optional(v.string()),
    mlbLocation: v.optional(v.string()),
    mlbBirthDate: v.optional(v.string()),
    /** `teamParentClub`: the parent's full name; absent = MLB names none. */
    mlbParentTeamName: v.optional(v.string()),
    reason: v.optional(
      v.union(
        v.literal("nameTie"),
        v.literal("idHeldTwice"),
        v.literal("holdsOtherId"),
        v.literal("holderOutsideSport"),
      ),
    ),
    /** `playerIdentity`: the roster person's MLB id (server-side only). */
    mlbamId: v.optional(v.number()),
    /** `playerIdentity`: the other candidates, by name. */
    otherPlayerNames: v.optional(v.array(v.string())),
    /**
     * `playerIdentity`: the team the roster entry is on, by full name.
     * `managerPlayingOverlap` (NEO-678): the team he manages in `season`, which
     * must already carry a playing stint of his overlapping `season`.
     */
    rosterTeamName: v.optional(v.string()),
    /**
     * NEO-678, `playerIdentity`: where the person came from. `manager` = the
     * team above is the one he manages (approving writes a manager stint);
     * `coach` (NEO-858) = the team above is the one he coaches (approving
     * writes a coach stint); `draft` = a draft pick (approving writes no
     * stint). Absent = a roster. On `managerPlayingOverlap`, `coach` makes it
     * a coach overlap (the staff stint added is a coach stint and the question
     * carries role "coach"); any other value is a manager overlap.
     */
    source: v.optional(v.union(v.literal("manager"), v.literal("coach"), v.literal("draft"))),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("The MLB suggestion fixture is not enabled on this deployment");
    }
    await requireAdmin(ctx);
    // A fixture id lives in the synthetic range, so it can never be a real MLB person's.
    if (args.mlbamId !== undefined && (!Number.isSafeInteger(args.mlbamId) || args.mlbamId < 900000)) {
      throw new Error("The MLB suggestion fixture's MLB id must be 900000 or higher");
    }

    const playerNamed = async (name: string) => {
      const rows = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", normalizePlayerName(name)),
        )
        .take(2);
      if (rows.length !== 1) throw new Error("The MLB suggestion fixture needs exactly one player of that name");
      return rows[0];
    };
    const teamNamed = async (name: string) => {
      const rows = await ctx.db
        .query("teams")
        .withIndex("by_name_normalized", (q) => q.eq("nameNormalized", normalizeTeamName(name)))
        .take(2);
      if (rows.length !== 1) throw new Error("The MLB suggestion fixture needs exactly one team of that name");
      return rows[0];
    };

    let draft: MlbSyncSuggestionDraft;
    switch (args.kind) {
      case "teamName": {
        const team = await teamNamed(args.targetName);
        draft = {
          kind: "teamName",
          targetId: team._id,
          season: args.season,
          ...(args.mlbLocation !== undefined ? { mlbLocation: args.mlbLocation } : {}),
          mlbName: args.mlbName ?? "",
        };
        break;
      }
      case "teamParentClub": {
        const team = await teamNamed(args.targetName);
        const parent = args.mlbParentTeamName ? await teamNamed(args.mlbParentTeamName) : null;
        draft = {
          kind: "teamParentClub",
          targetId: team._id,
          season: args.season,
          ...(parent ? { mlbParentTeamId: parent._id } : {}),
        };
        break;
      }
      case "playerName": {
        const player = await playerNamed(args.targetName);
        draft = {
          kind: "playerName",
          targetId: player._id,
          season: args.season,
          mlbName: args.mlbName ?? "",
        };
        break;
      }
      case "playerBirthDate": {
        const player = await playerNamed(args.targetName);
        draft = {
          kind: "playerBirthDate",
          targetId: player._id,
          season: args.season,
          ...(args.mlbBirthDate !== undefined ? { mlbBirthDate: args.mlbBirthDate } : {}),
        };
        break;
      }
      case "playerIdentity": {
        const player = await playerNamed(args.targetName);
        const others = [];
        for (const name of args.otherPlayerNames ?? []) others.push((await playerNamed(name))._id);
        const rosterTeam = args.rosterTeamName ? await teamNamed(args.rosterTeamName) : null;
        draft = {
          kind: "playerIdentity",
          targetId: player._id,
          season: args.season,
          reason: args.reason ?? "nameTie",
          mlbamId: args.mlbamId ?? 900001,
          mlbName: args.mlbName ?? "",
          ...(args.mlbBirthDate !== undefined ? { mlbBirthDate: args.mlbBirthDate } : {}),
          otherPlayerIds: others,
          ...(rosterTeam ? { rosterTeamId: rosterTeam._id } : {}),
          ...(args.source !== undefined ? { source: args.source } : {}),
        };
        break;
      }
      case "managerPlayingOverlap": {
        // NEO-678: what the nightly leaves behind when it writes a manager
        // (NEO-858: or coach) stint beside a playing one: the staff stint (added here when the
        // player has none on that team for the season) and the question.
        const player = await playerNamed(args.targetName);
        // This case writes to the player, so it takes the same target check as
        // `seedMyTestMlbFields`: a player holding a real MLB id (below the
        // synthetic 900000 range) is real data, never a spec's own fixture.
        const heldMlbamId = player.externalIds?.mlbamId;
        if (heldMlbamId !== undefined && heldMlbamId < 900000) {
          throw new Error("The MLB suggestion fixture never writes to a player with a real MLB id");
        }
        if (!args.rosterTeamName) throw new Error("The MLB suggestion fixture needs the managed team");
        const team = await teamNamed(args.rosterTeamName);
        const career = player.teamYears ?? [];
        const playing = overlappingPlayingStints(career, team._id, args.season);
        if (playing.length === 0) {
          throw new Error("The MLB suggestion fixture needs a playing stint on that team in that season");
        }
        const staffRole = args.source === "coach" ? ("coach" as const) : ("manager" as const);
        if (!managesTeamInSeason(career, team._id, args.season, staffRole)) {
          await ctx.db.patch(player._id, {
            teamYears: sortTeamYears([
              ...career,
              { teamId: team._id, fromYear: args.season, toYear: args.season, role: staffRole },
            ]),
            lastUpdated: Date.now(),
          });
        }
        draft = {
          kind: "managerPlayingOverlap",
          targetId: player._id,
          season: args.season,
          teamId: team._id,
          ...(staffRole === "coach" ? { role: staffRole } : {}),
          playingStints: playing.map((s) => (s.fromYear !== undefined ? { fromYear: s.fromYear } : {})),
        };
        break;
      }
    }
    if ((await upsertSuggestion(ctx, draft)) === "invalid") {
      throw new Error("The MLB suggestion fixture was refused as not fit to store");
    }
    return null;
  },
});

/** NEO-772: a CFBD id at or above 9000000, a range no real athlete or coach holds. */
const FIXTURE_CFBD_ID_FLOOR = 9_000_000;
const isFixtureCfbdAthleteId = (x: string) => isCfbdAthleteId(x) && Number(x) >= FIXTURE_CFBD_ID_FLOOR;
const isFixtureCfbdCoachId = (x: string) => isCfbdCoachId(x) && Number(x) >= FIXTURE_CFBD_ID_FLOOR;
const isFixtureCfbdTeamId = (x: number) => isCfbdTeamId(x) && x >= FIXTURE_CFBD_ID_FLOOR;
/** NEO-827: an npb.jp id (a player's eight digits, a team's seven) starting "99", a range no real id uses. */
const isFixtureNpbPlayerId = (x: string) => isNpbPlayerId(x) && x.startsWith("99");
const isFixtureNpbTeamCode = (x: string) => isNpbTeamCode(x) && x.startsWith("99");
/**
 * NEO-1033: a cfl.ca id in a range no real one reaches: a player's is "99" and
 * six digits, a team's "99" and four. Real ids are shorter (the guards allow any
 * length up to these), so the length is checked with the prefix.
 */
const isFixtureCflPlayerId = (x: string) => isCflPlayerId(x) && /^99\d{6}$/.test(x);
const isFixtureCflTeamId = (x: string) => isCflTeamId(x) && /^99\d{4}$/.test(x);
/**
 * NEO-834: an ESPN basketball id (a player's or a coach's, and a team's) at or
 * above 9000000. Real ESPN athlete and coach ids run to about 5.5 million and
 * team ids to about 132052, so this range is never a real one.
 */
const FIXTURE_ESPN_BASKETBALL_ID_FLOOR = 9_000_000;
const isFixtureEspnLeagueId = (x: string) =>
  isEspnLeagueId(x) && Number(x) >= FIXTURE_ESPN_BASKETBALL_ID_FLOOR;
const isFixtureEspnTeamId = (x: string) =>
  isEspnTeamId(x) && Number(x) >= FIXTURE_ESPN_BASKETBALL_ID_FLOOR;
/** The basketball sources, each with the slot (or two, for the coach pass) its fixture row may carry. */
const BASKETBALL_FIXTURE_SLOTS = {
  hoopr: ["espnNbaAthleteId"],
  wehoop: ["espnWnbaAthleteId"],
  espnBasketball: ["espnNbaCoachId", "espnWnbaCoachId"],
  // NEO-835: the college basketball night's.
  hooprCollege: ["espnMcbbAthleteId"],
  wehoopCollege: ["espnWcbbAthleteId"],
  espnCollegeBasketball: ["espnMcbbCoachId", "espnWcbbCoachId"],
} as const satisfies Record<string, readonly PlayerSourceSlot[]>;
const BASKETBALL_PLAYER_SLOTS = [
  "espnNbaAthleteId",
  "espnWnbaAthleteId",
  "espnNbaCoachId",
  "espnWnbaCoachId",
  "espnMcbbAthleteId",
  "espnWcbbAthleteId",
  "espnMcbbCoachId",
  "espnWcbbCoachId",
] as const satisfies readonly PlayerSourceSlot[];
/**
 * What `seedMyTestFootballLinks`'s `basketball` reads and writes per league: the
 * two ids it needs, the roster pass, and the source whose season span the
 * planted stint has (a college season is `{season - 1, season}`, NEO-835).
 */
const BASKETBALL_FIXTURE_LEAGUES = {
  nba: { athlete: "espnNbaAthleteId", team: "espnNbaTeamId", pass: "nbaRosters", source: "hoopr" },
  wnba: { athlete: "espnWnbaAthleteId", team: "espnWnbaTeamId", pass: "wnbaRosters", source: "wehoop" },
  mcbb: {
    athlete: "espnMcbbAthleteId",
    team: "espnCollegeBasketballTeamId",
    pass: "mcbbRosters",
    source: "hooprCollege",
  },
  wcbb: {
    athlete: "espnWcbbAthleteId",
    team: "espnCollegeBasketballTeamId",
    pass: "wcbbRosters",
    source: "wehoopCollege",
  },
} as const;

/**
 * NEO-907: an NHL id inside a range no real one reaches. A real player id is
 * `8` and six digits that have so far stopped near 8485000, a coach id is a
 * small number, a team id is two digits or fewer. A fixture player id starts
 * "899", a fixture coach id is 900000 or more and a fixture team id is 900 or
 * more, so none can be a real person's or club's.
 */
const isFixtureNhlPlayerId = (x: string) => isNhlPlayerId(x) && x.startsWith("899");
const isFixtureNhlCoachId = (x: string) => isNhlCoachId(x) && Number(x) >= 900_000;
const isFixtureNhlTeamId = (x: string) => isNhlTeamId(x) && Number(x) >= 900;

/**
 * NEO-956: ESPN's soccer ids, men's and women's athlete slots. The fixture range
 * is the basketball one (`isFixtureEspnLeagueId` / `isFixtureEspnTeamId`): real
 * soccer athlete ids run to about 5.4 million and team ids to about 135000.
 */
const SOCCER_PLAYER_SLOTS = [
  "espnSoccerAthleteId",
  "espnWomensSoccerAthleteId",
] as const satisfies readonly PlayerSourceSlot[];
/** The league a fixture club is recorded under in `soccerSyncState`; no real slug. */
const FIXTURE_SOCCER_LEAGUE = "nb.fixture";
/** The newest fixture clubs one pass's row keeps, so reruns never grow it without end. */
const FIXTURE_SOCCER_CLUBS_MAX = 200;

/**
 * NEO-771 — plant one nflverse suggestion, the football twin of
 * `seedMyTestMlbSuggestion`: the row `upsertSuggestion` would store for the
 * nightly football sync (`syncSource: "nflverse"`), so the review specs can
 * show the "nflverse:" block without fetching nflverse.
 *
 *  - `playerIdentity`: a roster person (`gsisId`, the synthetic `00-009…`
 *    range only, so it can never be a real player's) or a head coach
 *    (`coach`, the games.csv string, with `source: "manager"`, the team and
 *    optionally the `weeks` he led).
 *  - `managerPlayingOverlap`: writes the head-coach stint beside the playing
 *    one, as the night would, then the question.
 *
 * NEO-772: `syncSource: "cfbd"` plants the college nightly's row instead. A
 * roster person is then keyed by `cfbdAthleteId` and a head coach by
 * `cfbdCoachId` (decimal text), both in the fixture range (9000000 or more),
 * and a coach question carries no `weeks` (CFBD gives none).
 *
 * NEO-827: `syncSource: "npb"` plants the npb.jp nightly's row. A roster person
 * is keyed by `npbPlayerId` (eight digits starting "99", the fixture range) and
 * the row carries no `weeks` and no coach key.
 *
 * NEO-834: `syncSource: "hoopr"` (the NBA roster night, `espnNbaAthleteId`),
 * `"wehoop"` (the WNBA roster night, `espnWnbaAthleteId`) or `"espnBasketball"`
 * (the coach pass, exactly one of `espnNbaCoachId` and `espnWnbaCoachId`, with
 * `source: "manager"` and the team, so approving writes the coach stint) plants
 * the basketball night's row. Each id is canonical decimal text of 9000000 or
 * more, a range no real ESPN athlete, coach or team id reaches; the row carries
 * no `weeks` and nothing football's, college's or npb's.
 *
 * NEO-835: `"hooprCollege"` (`espnMcbbAthleteId`), `"wehoopCollege"`
 * (`espnWcbbAthleteId`) and `"espnCollegeBasketball"` (exactly one of
 * `espnMcbbCoachId` and `espnWcbbCoachId`, with `source: "manager"`) plant the
 * college basketball night's row, on the same terms. `season` is the season's
 * ENDING year: 2026 reads as 2025 to 2026.
 *
 * NEO-907: `"nhl"` plants the NHL night's row. A roster person is keyed by
 * `nhlPlayerId` (`8` and six digits, starting "899"); a draft pick is the same
 * key with `source: "draft"` (no team, no stint); a head coach is keyed by
 * `nhlCoachId` (900000 or more) with `source: "manager"` and the team. The row
 * carries no `weeks`. `season` is the season's START year: 2026 reads as 2026-27.
 *
 * NEO-956: `"espnSoccer"` plants the soccer night's row, keyed by exactly one of
 * `espnSoccerAthleteId` (men) and `espnWomensSoccerAthleteId`, each 9000000 or
 * more. The night reads no managers, so the row takes no `source` and no
 * `weeks` and is never a `managerPlayingOverlap`. `season` is the season's START
 * year.
 *
 * NEO-1033: `"cfl"` plants the cfl.ca night's row. A roster person is keyed by
 * `cflPlayerId` ("99" and six digits, the fixture range); the row carries no
 * `weeks` and no coach key. `season` is the calendar year.
 *
 * Same locks as `seedMyTestMlbSuggestion`: fails closed where
 * `TESTING_RESET_SECRET` is unset (production), and only an admin may call it.
 */
export const seedMyTestFootballSuggestion = mutation({
  args: {
    kind: v.union(
      v.literal("playerName"),
      v.literal("playerBirthDate"),
      v.literal("playerIdentity"),
      v.literal("managerPlayingOverlap"),
    ),
    /** The player's name. */
    targetName: v.string(),
    season: v.number(),
    /** The name nflverse gives. */
    sourceName: v.optional(v.string()),
    sourceBirthDate: v.optional(v.string()),
    reason: v.optional(
      v.union(
        v.literal("nameTie"),
        v.literal("idHeldTwice"),
        v.literal("holdsOtherId"),
        v.literal("holderOutsideSport"),
      ),
    ),
    /** `playerIdentity`, a roster person: his gsis id (`00-009…` only). */
    gsisId: v.optional(v.string()),
    /** `playerIdentity`, a head coach: the games.csv coach string. */
    coach: v.optional(v.string()),
    /** NEO-772: which sync raised the row; absent = nflverse's. */
    syncSource: v.optional(
      v.union(
        v.literal("cfbd"),
        v.literal("npb"),
        v.literal("hoopr"),
        v.literal("wehoop"),
        v.literal("espnBasketball"),
        v.literal("hooprCollege"),
        v.literal("wehoopCollege"),
        v.literal("espnCollegeBasketball"),
        v.literal("nhl"),
        v.literal("espnSoccer"),
        v.literal("cfl"),
      ),
    ),
    /** NEO-956: `syncSource: "espnSoccer"`, `playerIdentity`: his men's soccer athlete id (9000000 or more). */
    espnSoccerAthleteId: v.optional(v.string()),
    /** NEO-956: `syncSource: "espnSoccer"`, `playerIdentity`: her women's soccer athlete id (9000000 or more). */
    espnWomensSoccerAthleteId: v.optional(v.string()),
    /** NEO-907: `syncSource: "nhl"`, `playerIdentity`, a roster person or draft pick: his NHL player id (`8` and six digits, starting "899"). */
    nhlPlayerId: v.optional(v.string()),
    /** NEO-907: `syncSource: "nhl"`, `playerIdentity`, a head coach: his NHL coach id (900000 or more). */
    nhlCoachId: v.optional(v.string()),
    /** NEO-834: `syncSource: "hoopr"`, `playerIdentity`: his NBA athlete id (9000000 or more). */
    espnNbaAthleteId: v.optional(v.string()),
    /** NEO-834: `syncSource: "wehoop"`, `playerIdentity`: his WNBA athlete id (9000000 or more). */
    espnWnbaAthleteId: v.optional(v.string()),
    /** NEO-834: `syncSource: "espnBasketball"`, `playerIdentity`, an NBA head coach: his ESPN coach id (9000000 or more). */
    espnNbaCoachId: v.optional(v.string()),
    /** NEO-834: `syncSource: "espnBasketball"`, `playerIdentity`, a WNBA head coach: his ESPN coach id (9000000 or more). */
    espnWnbaCoachId: v.optional(v.string()),
    /** NEO-835: `syncSource: "hooprCollege"`, `playerIdentity`: his men's college athlete id (9000000 or more). */
    espnMcbbAthleteId: v.optional(v.string()),
    /** NEO-835: `syncSource: "wehoopCollege"`, `playerIdentity`: her women's college athlete id (9000000 or more). */
    espnWcbbAthleteId: v.optional(v.string()),
    /** NEO-835: `syncSource: "espnCollegeBasketball"`, `playerIdentity`, a men's head coach: his ESPN coach id (9000000 or more). */
    espnMcbbCoachId: v.optional(v.string()),
    /** NEO-835: `syncSource: "espnCollegeBasketball"`, `playerIdentity`, a women's head coach: the ESPN coach id (9000000 or more). */
    espnWcbbCoachId: v.optional(v.string()),
    /** NEO-827: `syncSource: "npb"`, `playerIdentity`: his npb.jp player id (eight digits starting "99"). */
    npbPlayerId: v.optional(v.string()),
    /** NEO-1033: `syncSource: "cfl"`, `playerIdentity`: his cfl.ca player id ("99" and six digits). */
    cflPlayerId: v.optional(v.string()),
    /** `syncSource: "cfbd"`, `playerIdentity`, a roster person: his CFBD athlete id (9000000 or more). */
    cfbdAthleteId: v.optional(v.string()),
    /** `syncSource: "cfbd"`, `playerIdentity`, a head coach: his CFBD coach id (9000000 or more). */
    cfbdCoachId: v.optional(v.string()),
    otherPlayerNames: v.optional(v.array(v.string())),
    /** `playerIdentity`: the team, by full name. `managerPlayingOverlap`: the team he coaches. */
    rosterTeamName: v.optional(v.string()),
    /** `manager`: a head coach. NEO-907: `draft` (`syncSource: "nhl"` only): a draft pick, no team. */
    source: v.optional(v.union(v.literal("manager"), v.literal("draft"))),
    /** A coach question: the first and last week he led the team. */
    weeks: v.optional(v.object({ first: v.number(), last: v.number() })),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("The football suggestion fixture is not enabled on this deployment");
    }
    await requireAdmin(ctx);
    const isFixtureGsis = (x: string) => isGsisId(x) && x.startsWith("00-009");
    if (args.gsisId !== undefined && !isFixtureGsis(args.gsisId)) {
      throw new Error("The football suggestion fixture's gsis id must be in the 00-009 range");
    }
    if (args.coach !== undefined && !isNflverseCoachKey(args.coach)) {
      throw new Error("The football suggestion fixture's coach is not a coach key");
    }
    // NEO-772: a CFBD row takes CFBD's keys, in the fixture range, and no weeks.
    const isFixtureCfbd = args.syncSource === "cfbd";
    if (!isFixtureCfbd && (args.cfbdAthleteId !== undefined || args.cfbdCoachId !== undefined)) {
      throw new Error("The football suggestion fixture's CFBD ids need syncSource cfbd");
    }
    if (isFixtureCfbd && (args.gsisId !== undefined || args.coach !== undefined)) {
      throw new Error("The football suggestion fixture's CFBD row takes cfbdAthleteId or cfbdCoachId");
    }
    if (isFixtureCfbd && args.weeks !== undefined) {
      throw new Error("The football suggestion fixture's CFBD row has no weeks");
    }
    if (args.cfbdAthleteId !== undefined && !isFixtureCfbdAthleteId(args.cfbdAthleteId)) {
      throw new Error("The football suggestion fixture's CFBD athlete id must be 9000000 or higher");
    }
    if (args.cfbdCoachId !== undefined && !isFixtureCfbdCoachId(args.cfbdCoachId)) {
      throw new Error("The football suggestion fixture's CFBD coach id must be 9000000 or higher");
    }
    // NEO-827: an npb row takes npb.jp's player id, in the fixture range, and nothing football's.
    const isFixtureNpb = args.syncSource === "npb";
    if (!isFixtureNpb && args.npbPlayerId !== undefined) {
      throw new Error("The football suggestion fixture's npb.jp id needs syncSource npb");
    }
    if (
      isFixtureNpb &&
      (args.gsisId !== undefined ||
        args.coach !== undefined ||
        args.cfbdAthleteId !== undefined ||
        args.cfbdCoachId !== undefined ||
        args.weeks !== undefined)
    ) {
      throw new Error("The football suggestion fixture's npb row takes npbPlayerId only");
    }
    if (args.npbPlayerId !== undefined && !isFixtureNpbPlayerId(args.npbPlayerId)) {
      throw new Error("The football suggestion fixture's npb.jp player id must start with 99");
    }
    // NEO-1033: a cfl row takes cfl.ca's player id, in the fixture range, and nothing football's.
    const isFixtureCfl = args.syncSource === "cfl";
    if (!isFixtureCfl && args.cflPlayerId !== undefined) {
      throw new Error("The football suggestion fixture's cfl.ca id needs syncSource cfl");
    }
    if (
      isFixtureCfl &&
      (args.gsisId !== undefined ||
        args.coach !== undefined ||
        args.cfbdAthleteId !== undefined ||
        args.cfbdCoachId !== undefined ||
        args.weeks !== undefined)
    ) {
      throw new Error("The football suggestion fixture's cfl row takes cflPlayerId only");
    }
    if (args.cflPlayerId !== undefined && !isFixtureCflPlayerId(args.cflPlayerId)) {
      throw new Error("The football suggestion fixture's cfl.ca player id must be 99 and six digits");
    }
    // NEO-834: a basketball row takes its own slot's ESPN id, in the fixture range, and nothing else's.
    const basketballKeys = [
      ["espnNbaAthleteId", args.espnNbaAthleteId],
      ["espnWnbaAthleteId", args.espnWnbaAthleteId],
      ["espnNbaCoachId", args.espnNbaCoachId],
      ["espnWnbaCoachId", args.espnWnbaCoachId],
      ["espnMcbbAthleteId", args.espnMcbbAthleteId],
      ["espnWcbbAthleteId", args.espnWcbbAthleteId],
      ["espnMcbbCoachId", args.espnMcbbCoachId],
      ["espnWcbbCoachId", args.espnWcbbCoachId],
    ] as const;
    // NEO-907: an NHL row takes its own two keys, in the fixture range, and nothing else's.
    const isFixtureNhl = args.syncSource === "nhl";
    if (!isFixtureNhl && (args.nhlPlayerId !== undefined || args.nhlCoachId !== undefined)) {
      throw new Error("The football suggestion fixture's NHL ids need syncSource nhl");
    }
    if (!isFixtureNhl && args.source === "draft") {
      throw new Error("The football suggestion fixture's draft pick needs syncSource nhl");
    }
    if (
      isFixtureNhl &&
      (args.gsisId !== undefined ||
        args.coach !== undefined ||
        args.cfbdAthleteId !== undefined ||
        args.cfbdCoachId !== undefined ||
        args.npbPlayerId !== undefined ||
        args.weeks !== undefined ||
        basketballKeys.some(([, value]) => value !== undefined))
    ) {
      throw new Error("The football suggestion fixture's NHL row takes nhlPlayerId or nhlCoachId only");
    }
    if (args.nhlPlayerId !== undefined && !isFixtureNhlPlayerId(args.nhlPlayerId)) {
      throw new Error("The football suggestion fixture's NHL player id must start with 899");
    }
    if (args.nhlCoachId !== undefined && !isFixtureNhlCoachId(args.nhlCoachId)) {
      throw new Error("The football suggestion fixture's NHL coach id must be 900000 or higher");
    }
    // NEO-956: a soccer row takes its own two keys, in the fixture range, and nothing else's.
    const isFixtureSoccer = args.syncSource === "espnSoccer";
    const soccerKeys = [
      ["espnSoccerAthleteId", args.espnSoccerAthleteId],
      ["espnWomensSoccerAthleteId", args.espnWomensSoccerAthleteId],
    ] as const;
    const givenSoccer = soccerKeys.filter(([, value]) => value !== undefined);
    if (!isFixtureSoccer && givenSoccer.length > 0) {
      throw new Error("The football suggestion fixture's ESPN soccer ids need syncSource espnSoccer");
    }
    if (
      isFixtureSoccer &&
      (args.gsisId !== undefined ||
        args.coach !== undefined ||
        args.cfbdAthleteId !== undefined ||
        args.cfbdCoachId !== undefined ||
        args.npbPlayerId !== undefined ||
        args.weeks !== undefined ||
        args.source !== undefined ||
        args.kind === "managerPlayingOverlap" ||
        basketballKeys.some(([, value]) => value !== undefined))
    ) {
      throw new Error(
        "The football suggestion fixture's soccer row takes espnSoccerAthleteId or espnWomensSoccerAthleteId only",
      );
    }
    for (const [, value] of givenSoccer) {
      if (value !== undefined && !isFixtureEspnLeagueId(value)) {
        throw new Error("The football suggestion fixture's ESPN soccer id must be 9000000 or higher");
      }
    }
    const basketballSource =
      args.syncSource === undefined ||
      args.syncSource === "cfbd" ||
      args.syncSource === "npb" ||
      args.syncSource === "nhl" ||
      args.syncSource === "espnSoccer" ||
      args.syncSource === "cfl"
        ? null
        : args.syncSource;
    const givenBasketball = basketballKeys.filter(([, value]) => value !== undefined);
    if (basketballSource === null && givenBasketball.length > 0) {
      throw new Error(
        "The football suggestion fixture's ESPN basketball ids need syncSource hoopr, wehoop or espnBasketball (a college id: hooprCollege, wehoopCollege or espnCollegeBasketball)",
      );
    }
    if (basketballSource !== null) {
      if (
        args.gsisId !== undefined ||
        args.coach !== undefined ||
        args.cfbdAthleteId !== undefined ||
        args.cfbdCoachId !== undefined ||
        args.npbPlayerId !== undefined ||
        args.weeks !== undefined
      ) {
        throw new Error("The football suggestion fixture's basketball row takes its ESPN id only");
      }
      const allowed: readonly string[] = BASKETBALL_FIXTURE_SLOTS[basketballSource];
      if (givenBasketball.some(([slot]) => !allowed.includes(slot))) {
        throw new Error(
          `The football suggestion fixture's ${basketballSource} row takes ${allowed.join(" or ")} only`,
        );
      }
    }
    for (const [, value] of givenBasketball) {
      if (value !== undefined && !isFixtureEspnLeagueId(value)) {
        throw new Error("The football suggestion fixture's ESPN basketball id must be 9000000 or higher");
      }
    }

    const playerNamed = async (name: string) => {
      const rows = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", normalizePlayerName(name)),
        )
        .take(2);
      if (rows.length !== 1) throw new Error("The football suggestion fixture needs exactly one player of that name");
      return rows[0];
    };
    const teamNamed = async (name: string) => {
      const rows = await ctx.db
        .query("teams")
        .withIndex("by_name_normalized", (q) => q.eq("nameNormalized", normalizeTeamName(name)))
        .take(2);
      if (rows.length !== 1) throw new Error("The football suggestion fixture needs exactly one team of that name");
      return rows[0];
    };

    const syncSource =
      basketballSource ??
      (isFixtureSoccer
        ? ("espnSoccer" as const)
        : isFixtureNhl
        ? ("nhl" as const)
        : isFixtureNpb
          ? ("npb" as const)
          : isFixtureCfbd
            ? ("cfbd" as const)
            : isFixtureCfl
              ? ("cfl" as const)
              : ("nflverse" as const));
    let draft: MlbSyncSuggestionDraft;
    switch (args.kind) {
      case "playerName": {
        const player = await playerNamed(args.targetName);
        draft = { kind: "playerName", targetId: player._id, season: args.season, syncSource, mlbName: args.sourceName ?? "" };
        break;
      }
      case "playerBirthDate": {
        const player = await playerNamed(args.targetName);
        draft = {
          kind: "playerBirthDate",
          targetId: player._id,
          season: args.season,
          syncSource,
          ...(args.sourceBirthDate !== undefined ? { mlbBirthDate: args.sourceBirthDate } : {}),
        };
        break;
      }
      case "playerIdentity": {
        const personKeys =
          basketballSource !== null
            ? givenBasketball.map(([, value]) => value)
            : isFixtureSoccer
              ? givenSoccer.map(([, value]) => value)
            : isFixtureNhl
              ? [args.nhlPlayerId, args.nhlCoachId]
              : isFixtureNpb
              ? [args.npbPlayerId]
              : isFixtureCfl
              ? [args.cflPlayerId]
              : isFixtureCfbd
                ? [args.cfbdAthleteId, args.cfbdCoachId]
                : [args.gsisId, args.coach];
        if (personKeys.filter((key) => key !== undefined).length !== 1) {
          throw new Error(
            basketballSource !== null
              ? "The football suggestion fixture needs exactly one ESPN basketball id"
              : isFixtureSoccer
                ? "The football suggestion fixture needs exactly one of espnSoccerAthleteId and espnWomensSoccerAthleteId"
              : isFixtureNhl
                ? "The football suggestion fixture needs exactly one of nhlPlayerId and nhlCoachId"
                : isFixtureNpb
                ? "The football suggestion fixture needs npbPlayerId"
                : isFixtureCfl
                ? "The football suggestion fixture needs cflPlayerId"
                : isFixtureCfbd
                  ? "The football suggestion fixture needs exactly one of cfbdAthleteId and cfbdCoachId"
                  : "The football suggestion fixture needs exactly one of gsisId and coach",
          );
        }
        const player = await playerNamed(args.targetName);
        const others = [];
        for (const name of args.otherPlayerNames ?? []) others.push((await playerNamed(name))._id);
        const rosterTeam = args.rosterTeamName ? await teamNamed(args.rosterTeamName) : null;
        draft = {
          kind: "playerIdentity",
          targetId: player._id,
          season: args.season,
          syncSource,
          reason: args.reason ?? "nameTie",
          sourceId:
            givenBasketball.length === 1 && givenBasketball[0][1] !== undefined
              ? { slot: givenBasketball[0][0], value: givenBasketball[0][1] }
              : givenSoccer.length === 1 && givenSoccer[0][1] !== undefined
                ? { slot: givenSoccer[0][0], value: givenSoccer[0][1] }
              : args.nhlCoachId !== undefined
                ? { slot: "nhlCoachId", value: args.nhlCoachId }
                : args.nhlPlayerId !== undefined
                  ? { slot: "nhlPlayerId", value: args.nhlPlayerId }
                  : args.npbPlayerId !== undefined
                    ? { slot: "npbPlayerId", value: args.npbPlayerId }
                    : args.cflPlayerId !== undefined
                    ? { slot: "cflPlayerId", value: args.cflPlayerId }
                    : args.cfbdCoachId !== undefined
                      ? { slot: "cfbdCoachId", value: args.cfbdCoachId }
                      : args.cfbdAthleteId !== undefined
                        ? { slot: "cfbdAthleteId", value: args.cfbdAthleteId }
                        : args.coach !== undefined
                          ? { slot: "nflverseCoach", value: args.coach }
                          : { slot: "gsisId", value: args.gsisId as string },
          mlbName: args.sourceName ?? "",
          ...(args.sourceBirthDate !== undefined ? { mlbBirthDate: args.sourceBirthDate } : {}),
          otherPlayerIds: others,
          ...(rosterTeam ? { rosterTeamId: rosterTeam._id } : {}),
          ...(args.source !== undefined ? { source: args.source } : {}),
          ...(args.weeks !== undefined ? { weeks: args.weeks } : {}),
        };
        break;
      }
      case "managerPlayingOverlap": {
        const player = await playerNamed(args.targetName);
        // A player holding a real gsis id is real data, never a spec's own fixture.
        const heldIds = await sourceIdsOfPlayer(ctx, player._id);
        const heldGsis = heldIds.gsisId;
        if (heldGsis !== undefined && !isFixtureGsis(heldGsis)) {
          throw new Error("The football suggestion fixture never writes to a player with a real gsis id");
        }
        // The same for a real CFBD athlete id (NEO-772).
        if (heldValuesOf(heldIds.cfbdAthleteId).some((value) => !isFixtureCfbdAthleteId(value))) {
          throw new Error("The football suggestion fixture never writes to a player with a real CFBD athlete id");
        }
        const heldCfbdCoach = heldIds.cfbdCoachId;
        if (heldCfbdCoach !== undefined && !isFixtureCfbdCoachId(heldCfbdCoach)) {
          throw new Error("The football suggestion fixture never writes to a player with a real CFBD coach id");
        }
        // The same for a real npb.jp player id (NEO-827).
        const heldNpb = heldIds.npbPlayerId;
        if (heldNpb !== undefined && !isFixtureNpbPlayerId(heldNpb)) {
          throw new Error("The football suggestion fixture never writes to a player with a real npb.jp player id");
        }
        // The same for a real cfl.ca player id (NEO-1033).
        const heldCfl = heldIds.cflPlayerId;
        if (heldCfl !== undefined && !isFixtureCflPlayerId(heldCfl)) {
          throw new Error("The football suggestion fixture never writes to a player with a real cfl.ca player id");
        }
        // The same for a real ESPN basketball id (NEO-834).
        for (const slot of BASKETBALL_PLAYER_SLOTS) {
          if (heldValuesOf(heldIds[slot]).some((value) => !isFixtureEspnLeagueId(value))) {
            throw new Error("The football suggestion fixture never writes to a player with a real ESPN basketball id");
          }
        }
        // The same for a real NHL player or coach id (NEO-907).
        if (
          heldValuesOf(heldIds.nhlPlayerId).some((value) => !isFixtureNhlPlayerId(value)) ||
          heldValuesOf(heldIds.nhlCoachId).some((value) => !isFixtureNhlCoachId(value))
        ) {
          throw new Error("The football suggestion fixture never writes to a player with a real NHL id");
        }
        // The same for a real ESPN soccer id (NEO-956).
        for (const slot of SOCCER_PLAYER_SLOTS) {
          if (heldValuesOf(heldIds[slot]).some((value) => !isFixtureEspnLeagueId(value))) {
            throw new Error("The football suggestion fixture never writes to a player with a real ESPN soccer id");
          }
        }
        if (!args.rosterTeamName) throw new Error("The football suggestion fixture needs the coached team");
        const team = await teamNamed(args.rosterTeamName);
        const career = player.teamYears ?? [];
        const playing = overlappingPlayingStints(career, team._id, args.season);
        if (playing.length === 0) {
          throw new Error("The football suggestion fixture needs a playing stint on that team in that season");
        }
        if (!managesTeamInSeason(career, team._id, args.season)) {
          await ctx.db.patch(player._id, {
            teamYears: sortTeamYears([
              ...career,
              {
                teamId: team._id,
                fromYear: args.season - seasonSpanOfSource(syncSource),
                toYear: args.season,
                role: "manager" as const,
              },
            ]),
            lastUpdated: Date.now(),
          });
        }
        draft = {
          kind: "managerPlayingOverlap",
          targetId: player._id,
          season: args.season,
          syncSource,
          teamId: team._id,
          playingStints: playing.map((s) => (s.fromYear !== undefined ? { fromYear: s.fromYear } : {})),
        };
        break;
      }
    }
    if ((await upsertSuggestion(ctx, draft)) === "invalid") {
      throw new Error("The football suggestion fixture was refused as not fit to store");
    }
    return null;
  },
});

/**
 * NEO-771 — set (or, with an empty `label`, remove) what a managing stint is
 * called on the football sport row (`sportConfig.managingStintLabel`, "Head
 * coach"), so a spec can show the label where a career, the merge dialog or
 * an nflverse question prints it. The row is the one the football sync reads
 * (`findFootballSportId`); the spec never passes a sport id or name. The
 * operator's own path is the armed internal `setSportManagingStintLabel:run`.
 *
 * Same locks as `seedMyTestFootballSuggestion`: fails closed where
 * `TESTING_RESET_SECRET` is unset (production), and only an admin may call it.
 * Idempotent: a label the row already carries writes nothing.
 */
export const seedMyTestFootballStintLabel = mutation({
  args: {
    /** Trimmed; 1 to 40 characters, or empty to remove the key. */
    label: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("The football stint label fixture is not enabled on this deployment");
    }
    await requireAdmin(ctx);
    const label = args.label.trim();
    if (label.length > MAX_MANAGING_STINT_LABEL_LENGTH) {
      throw new Error(
        `The football stint label fixture takes at most ${MAX_MANAGING_STINT_LABEL_LENGTH} characters`,
      );
    }
    const sportId = await findFootballSportId(ctx);
    if (sportId === null) throw new Error("The football stint label fixture needs a football sport row");
    const row = await ctx.db.get(sportId);
    if (row === null) throw new Error("The football stint label fixture needs a football sport row");
    const before = row.sportConfig?.managingStintLabel;
    const after = label.length > 0 ? label : undefined;
    if (before === after) return null;
    const { managingStintLabel: _drop, ...rest } = row.sportConfig ?? {};
    await ctx.db.patch(row._id, {
      sportConfig: after === undefined ? rest : { ...rest, managingStintLabel: after },
      lastUpdated: Date.now(),
    });
    return null;
  },
});

/** A player's values in one source slot as a list (a many-value slot, NEO-822, already is one). */
const heldValuesOf = (held: string | string[] | undefined): string[] =>
  held === undefined ? [] : Array.isArray(held) ? held : [held];

/** A gsis id in the synthetic `00-009…` range, which no real NFL player holds. */
const isFixtureGsisId = (x: string) => isGsisId(x) && x.startsWith("00-009");
/** An ESPN athlete id at or above 9000000, a range no real athlete holds. */
const FIXTURE_ESPN_ATHLETE_ID_FLOOR = 9_000_000;
const isFixtureEspnAthleteId = (x: string) => isEspnAthleteId(x) && Number(x) >= FIXTURE_ESPN_ATHLETE_ID_FLOOR;
/** An nflverse team code starting "ZZ", which no real NFL club uses. */
const isFixtureNflverseTeam = (x: string) => isNflverseTeamCode(x) && x.startsWith("ZZ");

/**
 * NEO-771 — give a player the spec made its football links (a gsis id and/or
 * an ESPN athlete id, written through `lib/playerSourceIds`, the table's
 * owner), and/or a team the spec made its nflverse team code, so Player
 * Management's take-off control and an undo-link's stint list have something
 * to act on without the nightly football sync.
 *
 * Fixture values only: a gsis id in `00-009…`, an ESPN id of 9000000 or
 * more, a team code starting "ZZ". NEO-772: the same for the college ids, a
 * player's CFBD athlete id and coach id and a team's CFBD team id, each 9000000
 * or more. NEO-827: a player's npb.jp id (eight digits) and a team's npb.jp code
 * (seven digits), each starting "99". NEO-834: a player's ESPN basketball ids
 * (`espnNbaAthleteId`, `espnWnbaAthleteId`, `espnNbaCoachId`, `espnWnbaCoachId`)
 * and a team's (`espnNbaTeamId`, `espnWnbaTeamId`), each canonical decimal text
 * of 9000000 or more (real ESPN ids stop near 5.5 million, team ids near
 * 132052). With `basketball` (a league and an NB stint year) and both a player
 * and a team given an id in that league, the call also plants what Remove Sync
 * Links takes back: a playing stint on the team in that year, and that year as
 * `lastRun.season` of the league's roster pass (`basketballSyncState`
 * `nbaRosters` or `wnbaRosters`). NEO-835: the college ids are a player's
 * `espnMcbbAthleteId`, `espnWcbbAthleteId`, `espnMcbbCoachId` and
 * `espnWcbbCoachId` and a team's `espnCollegeBasketballTeamId` (men's and
 * women's both), same range; `basketball` with league `mcbb` or `wcbb` takes the
 * season's ENDING year and plants the stint `{season - 1, season}` and the
 * `mcbbRosters` or `wcbbRosters` pass. NEO-907: a player's `nhlPlayerId` (`8`
 * and six digits, starting "899") and `nhlCoachId` (900000 or more) and a
 * team's `nhlTeamId` (900 or more); `hockey` (an NB stint year, the season's
 * START year) with both a player `nhlPlayerId` and a team `nhlTeamId` plants
 * the playing stint `{season, season}` and that year as `lastRun.season` of the
 * `nhlRosters` pass (`hockeySyncState`). NEO-956: a player's
 * `espnSoccerAthleteId` (men) and `espnWomensSoccerAthleteId` and a team's
 * `espnSoccerTeamId`, each 9000000 or more; `soccer` (an NB stint year) with a
 * team id and exactly one of the two player ids plants the playing stint
 * `{season, season}` and records the team's club under that year in
 * `soccerSyncState.leagueSeasons` of that pass (`mensClubs` or `womensClubs`).
 * Soccer's years are per club, so a second call with another team and another
 * year gives one player clubs on two different seasons. NEO-1033: a
 * player's `cflPlayerId` ("99" and six digits) and a team's `cflTeamId` ("99" and four). Targets are
 * found by EXACT name (a
 * player's name, a team's full name) and exactly one row must answer. A row
 * already holding a real value in any of those slots (or a real MLB id) is
 * real data and is refused. A repeat replaces a fixture value; a fixture value
 * another row holds is refused. All checks run before the first write.
 *
 * Same locks as `seedMyTestFootballSuggestion`: fails closed where
 * `TESTING_RESET_SECRET` is unset (production), and only an admin may call it.
 */
export const seedMyTestFootballLinks = mutation({
  args: {
    player: v.optional(
      v.object({
        name: v.string(),
        /** `00-009…` only. */
        gsisId: v.optional(v.string()),
        /** Canonical decimal text, 9000000 or higher only. */
        espnAthleteId: v.optional(v.string()),
        /** NEO-772: CFBD athlete id, canonical decimal text, 9000000 or higher only. */
        cfbdAthleteId: v.optional(v.string()),
        /** NEO-772: CFBD head-coach id, canonical decimal text, 9000000 or higher only. */
        cfbdCoachId: v.optional(v.string()),
        /** NEO-827: npb.jp player id, eight digits starting "99" only. */
        npbPlayerId: v.optional(v.string()),
        /** NEO-1033: cfl.ca player id, "99" and six digits only. */
        cflPlayerId: v.optional(v.string()),
        /** NEO-834: ESPN basketball ids, canonical decimal text, 9000000 or higher only. */
        espnNbaAthleteId: v.optional(v.string()),
        espnWnbaAthleteId: v.optional(v.string()),
        espnNbaCoachId: v.optional(v.string()),
        espnWnbaCoachId: v.optional(v.string()),
        /** NEO-835: ESPN college basketball ids, same range. */
        espnMcbbAthleteId: v.optional(v.string()),
        espnWcbbAthleteId: v.optional(v.string()),
        espnMcbbCoachId: v.optional(v.string()),
        espnWcbbCoachId: v.optional(v.string()),
        /** NEO-907: NHL player id (`8` and six digits, starting "899") and head-coach id (900000 or higher) only. */
        nhlPlayerId: v.optional(v.string()),
        nhlCoachId: v.optional(v.string()),
        /** NEO-956: ESPN soccer athlete ids, men's and women's, 9000000 or higher only. */
        espnSoccerAthleteId: v.optional(v.string()),
        espnWomensSoccerAthleteId: v.optional(v.string()),
      }),
    ),
    team: v.optional(
      v.object({
        /** The team's full name. */
        name: v.string(),
        /** Two to four capitals starting "ZZ". */
        nflverseTeam: v.optional(v.string()),
        /** NEO-772: CFBD's team id, 9000000 or higher only. */
        cfbdTeamId: v.optional(v.number()),
        /** NEO-827: npb.jp's team code, seven digits starting "99" only. */
        npbTeamCode: v.optional(v.string()),
        /** NEO-1033: cfl.ca's team id, text, "99" and four digits only. */
        cflTeamId: v.optional(v.string()),
        /** NEO-834: ESPN's team id in each league, canonical decimal text, 9000000 or higher only. */
        espnNbaTeamId: v.optional(v.string()),
        espnWnbaTeamId: v.optional(v.string()),
        /** NEO-835: ESPN's college basketball team id, men's and women's both, same range. */
        espnCollegeBasketballTeamId: v.optional(v.string()),
        /** NEO-907: the NHL's team id, text, 900 or higher only. */
        nhlTeamId: v.optional(v.string()),
        /** NEO-956: ESPN's soccer team id, 9000000 or higher only. */
        espnSoccerTeamId: v.optional(v.string()),
      }),
    ),
    /**
     * NEO-834: also plant the playing stint (the `team`, `season`, one year) and the
     * league's roster pass `lastRun.season`. `season` is NB's stint year; for the
     * college leagues (NEO-835) the season's ending year, the stint starting the year before.
     */
    basketball: v.optional(
      v.object({
        league: v.union(v.literal("nba"), v.literal("wnba"), v.literal("mcbb"), v.literal("wcbb")),
        season: v.number(),
      }),
    ),
    /** NEO-907: also plant the NHL playing stint (the `team`, `season`, one year) and the `nhlRosters` pass `lastRun.season`. `season` is NB's stint year, the season's start year. */
    hockey: v.optional(v.object({ season: v.number() })),
    /** NEO-956: also plant the soccer playing stint (the `team`, `season`, one year) and record that year for the club. */
    soccer: v.optional(v.object({ season: v.number() })),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("The football links fixture is not enabled on this deployment");
    }
    await requireAdmin(ctx);
    const { player, team } = args;
    if (!player && !team) throw new Error("The football links fixture needs a player or a team");
    if (
      player &&
      player.gsisId === undefined &&
      player.espnAthleteId === undefined &&
      player.cfbdAthleteId === undefined &&
      player.cfbdCoachId === undefined &&
      player.npbPlayerId === undefined &&
      player.cflPlayerId === undefined &&
      player.nhlPlayerId === undefined &&
      player.nhlCoachId === undefined &&
      BASKETBALL_PLAYER_SLOTS.every((slot) => player[slot] === undefined) &&
      SOCCER_PLAYER_SLOTS.every((slot) => player[slot] === undefined)
    ) {
      throw new Error("The football links fixture needs a gsis id or an ESPN id for the player, or a college id");
    }
    if (player?.gsisId !== undefined && !isFixtureGsisId(player.gsisId)) {
      throw new Error("The football links fixture's gsis id must be in the 00-009 range");
    }
    if (player?.espnAthleteId !== undefined && !isFixtureEspnAthleteId(player.espnAthleteId)) {
      throw new Error("The football links fixture's ESPN id must be 9000000 or higher");
    }
    if (player?.cfbdAthleteId !== undefined && !isFixtureCfbdAthleteId(player.cfbdAthleteId)) {
      throw new Error("The football links fixture's CFBD athlete id must be 9000000 or higher");
    }
    if (player?.cfbdCoachId !== undefined && !isFixtureCfbdCoachId(player.cfbdCoachId)) {
      throw new Error("The football links fixture's CFBD coach id must be 9000000 or higher");
    }
    if (player?.npbPlayerId !== undefined && !isFixtureNpbPlayerId(player.npbPlayerId)) {
      throw new Error("The football links fixture's npb.jp player id must start with 99");
    }
    if (player?.cflPlayerId !== undefined && !isFixtureCflPlayerId(player.cflPlayerId)) {
      throw new Error("The football links fixture's cfl.ca player id must be 99 and six digits");
    }
    for (const slot of BASKETBALL_PLAYER_SLOTS) {
      const value = player?.[slot];
      if (value !== undefined && !isFixtureEspnLeagueId(value)) {
        throw new Error("The football links fixture's ESPN basketball id must be 9000000 or higher");
      }
    }
    if (player?.nhlPlayerId !== undefined && !isFixtureNhlPlayerId(player.nhlPlayerId)) {
      throw new Error("The football links fixture's NHL player id must start with 899");
    }
    if (player?.nhlCoachId !== undefined && !isFixtureNhlCoachId(player.nhlCoachId)) {
      throw new Error("The football links fixture's NHL coach id must be 900000 or higher");
    }
    for (const slot of SOCCER_PLAYER_SLOTS) {
      const value = player?.[slot];
      if (value !== undefined && !isFixtureEspnLeagueId(value)) {
        throw new Error("The football links fixture's ESPN soccer id must be 9000000 or higher");
      }
    }
    if (
      team &&
      team.nflverseTeam === undefined &&
      team.cfbdTeamId === undefined &&
      team.npbTeamCode === undefined &&
      team.cflTeamId === undefined &&
      team.espnNbaTeamId === undefined &&
      team.espnWnbaTeamId === undefined &&
      team.espnCollegeBasketballTeamId === undefined &&
      team.nhlTeamId === undefined &&
      team.espnSoccerTeamId === undefined
    ) {
      throw new Error("The football links fixture needs a team code or a CFBD team id for the team");
    }
    if (team?.nflverseTeam !== undefined && !isFixtureNflverseTeam(team.nflverseTeam)) {
      throw new Error("The football links fixture's team code must be capitals starting ZZ");
    }
    if (team?.cfbdTeamId !== undefined && !isFixtureCfbdTeamId(team.cfbdTeamId)) {
      throw new Error("The football links fixture's CFBD team id must be 9000000 or higher");
    }
    if (team?.npbTeamCode !== undefined && !isFixtureNpbTeamCode(team.npbTeamCode)) {
      throw new Error("The football links fixture's npb.jp team code must start with 99");
    }
    if (team?.cflTeamId !== undefined && !isFixtureCflTeamId(team.cflTeamId)) {
      throw new Error("The football links fixture's cfl.ca team id must be 99 and four digits");
    }
    for (const id of [team?.espnNbaTeamId, team?.espnWnbaTeamId, team?.espnCollegeBasketballTeamId]) {
      if (id !== undefined && !isFixtureEspnTeamId(id)) {
        throw new Error("The football links fixture's ESPN basketball team id must be 9000000 or higher");
      }
    }
    if (team?.nhlTeamId !== undefined && !isFixtureNhlTeamId(team.nhlTeamId)) {
      throw new Error("The football links fixture's NHL team id must be 900 or higher");
    }
    if (team?.espnSoccerTeamId !== undefined && !isFixtureEspnTeamId(team.espnSoccerTeamId)) {
      throw new Error("The football links fixture's ESPN soccer team id must be 9000000 or higher");
    }
    const { soccer } = args;
    if (soccer) {
      const given = SOCCER_PLAYER_SLOTS.filter((slot) => player?.[slot] !== undefined);
      if (given.length !== 1 || team?.espnSoccerTeamId === undefined) {
        throw new Error(
          "The football links fixture's soccer stint needs the team's ESPN soccer id and exactly one of the player's",
        );
      }
      if (!Number.isInteger(soccer.season) || soccer.season < 1900 || soccer.season > 2100) {
        throw new Error("The football links fixture's soccer season must be a year");
      }
    }
    const { hockey } = args;
    if (hockey) {
      if (player?.nhlPlayerId === undefined || team?.nhlTeamId === undefined) {
        throw new Error("The football links fixture's hockey stint needs the player's and the team's NHL id");
      }
      if (!Number.isInteger(hockey.season) || hockey.season < 1900 || hockey.season > 2100) {
        throw new Error("The football links fixture's hockey season must be a year");
      }
    }
    const { basketball } = args;
    if (basketball) {
      const league = BASKETBALL_FIXTURE_LEAGUES[basketball.league];
      const athleteId = player?.[league.athlete];
      const teamId = team?.[league.team];
      if (athleteId === undefined || teamId === undefined) {
        throw new Error(
          "The football links fixture's basketball stint needs the player's and the team's ESPN id in that league",
        );
      }
      if (!Number.isInteger(basketball.season) || basketball.season < 1900 || basketball.season > 2100) {
        throw new Error("The football links fixture's basketball season must be a year");
      }
    }

    // Everything is checked and resolved first; the writes come last.
    const links: Array<{ slot: PlayerSourceSlot; value: string }> = [];
    let playerRow: Doc<"players"> | null = null;
    if (player) {
      const rows = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", normalizePlayerName(player.name)),
        )
        .take(2);
      if (rows.length !== 1) throw new Error("The football links fixture needs exactly one player of that name");
      playerRow = rows[0];
      const heldMlbamId = playerRow.externalIds?.mlbamId;
      if (heldMlbamId !== undefined && heldMlbamId < 900000) {
        throw new Error("The football links fixture never writes to a player with a real MLB id");
      }
      const held = await sourceIdsOfPlayer(ctx, playerRow._id);
      if (
        (held.gsisId !== undefined && !isFixtureGsisId(held.gsisId)) ||
        (held.espnAthleteId !== undefined && !isFixtureEspnAthleteId(held.espnAthleteId)) ||
        heldValuesOf(held.cfbdAthleteId).some((value) => !isFixtureCfbdAthleteId(value)) ||
        (held.cfbdCoachId !== undefined && !isFixtureCfbdCoachId(held.cfbdCoachId)) ||
        (held.npbPlayerId !== undefined && !isFixtureNpbPlayerId(held.npbPlayerId)) ||
        (held.cflPlayerId !== undefined && !isFixtureCflPlayerId(held.cflPlayerId)) ||
        BASKETBALL_PLAYER_SLOTS.some((slot) =>
          heldValuesOf(held[slot]).some((value) => !isFixtureEspnLeagueId(value)),
        ) ||
        heldValuesOf(held.nhlPlayerId).some((value) => !isFixtureNhlPlayerId(value)) ||
        heldValuesOf(held.nhlCoachId).some((value) => !isFixtureNhlCoachId(value)) ||
        SOCCER_PLAYER_SLOTS.some((slot) =>
          heldValuesOf(held[slot]).some((value) => !isFixtureEspnLeagueId(value)),
        )
      ) {
        throw new Error("The football links fixture never writes to a player with a real football id");
      }
      if (player.gsisId !== undefined) links.push({ slot: "gsisId", value: player.gsisId });
      if (player.espnAthleteId !== undefined) links.push({ slot: "espnAthleteId", value: player.espnAthleteId });
      if (player.cfbdAthleteId !== undefined) links.push({ slot: "cfbdAthleteId", value: player.cfbdAthleteId });
      if (player.cfbdCoachId !== undefined) links.push({ slot: "cfbdCoachId", value: player.cfbdCoachId });
      if (player.npbPlayerId !== undefined) links.push({ slot: "npbPlayerId", value: player.npbPlayerId });
      if (player.cflPlayerId !== undefined) links.push({ slot: "cflPlayerId", value: player.cflPlayerId });
      for (const slot of BASKETBALL_PLAYER_SLOTS) {
        const value = player[slot];
        if (value !== undefined) links.push({ slot, value });
      }
      if (player.nhlPlayerId !== undefined) links.push({ slot: "nhlPlayerId", value: player.nhlPlayerId });
      if (player.nhlCoachId !== undefined) links.push({ slot: "nhlCoachId", value: player.nhlCoachId });
      for (const slot of SOCCER_PLAYER_SLOTS) {
        const value = player[slot];
        if (value !== undefined) links.push({ slot, value });
      }
      for (const link of links) {
        const holders = await playerIdsBySourceId(ctx, link.slot, link.value);
        if (holders.some((id) => id !== playerRow?._id)) {
          throw new Error("The football links fixture's id is already held by another player");
        }
      }
    }
    let teamRow: Doc<"teams"> | null = null;
    if (team) {
      const rows = await ctx.db
        .query("teams")
        .withIndex("by_name_normalized", (q) => q.eq("nameNormalized", normalizeTeamName(team.name)))
        .take(2);
      if (rows.length !== 1) throw new Error("The football links fixture needs exactly one team of that name");
      teamRow = rows[0];
      const heldMlbamId = teamRow.externalIds?.mlbamId;
      const heldCode = teamRow.externalIds?.nflverseTeam;
      const heldCfbdTeam = teamRow.externalIds?.cfbdTeamId;
      const heldNpbTeam = teamRow.externalIds?.npbTeamCode;
      const heldEspnTeams = [
        teamRow.externalIds?.espnNbaTeamId,
        teamRow.externalIds?.espnWnbaTeamId,
        teamRow.externalIds?.espnCollegeBasketballTeamId,
      ];
      const heldNhlTeam = teamRow.externalIds?.nhlTeamId;
      const heldSoccerTeam = teamRow.externalIds?.espnSoccerTeamId;
      const heldCflTeam = teamRow.externalIds?.cflTeamId;
      if (
        (heldMlbamId !== undefined && heldMlbamId < 900000) ||
        (heldNhlTeam !== undefined && !isFixtureNhlTeamId(heldNhlTeam)) ||
        (heldSoccerTeam !== undefined && !isFixtureEspnTeamId(heldSoccerTeam)) ||
        heldEspnTeams.some((id) => id !== undefined && !isFixtureEspnTeamId(id)) ||
        (heldCode !== undefined && !isFixtureNflverseTeam(heldCode)) ||
        (heldCfbdTeam !== undefined && !isFixtureCfbdTeamId(heldCfbdTeam)) ||
        (heldNpbTeam !== undefined && !isFixtureNpbTeamCode(heldNpbTeam)) ||
        (heldCflTeam !== undefined && !isFixtureCflTeamId(heldCflTeam))
      ) {
        throw new Error("The football links fixture never writes to a team with a real source id");
      }
      if (team.nflverseTeam !== undefined) {
        const nflverseTeam = team.nflverseTeam;
        const holders = await ctx.db
          .query("teams")
          .withIndex("by_nflverse_team", (q) => q.eq("externalIds.nflverseTeam", nflverseTeam))
          .take(2);
        if (holders.some((row) => row._id !== teamRow?._id)) {
          throw new Error("The football links fixture's team code is already held by another team");
        }
      }
      if (team.cfbdTeamId !== undefined) {
        const cfbdTeamId = team.cfbdTeamId;
        const holders = await ctx.db
          .query("teams")
          .withIndex("by_cfbd_team_id", (q) => q.eq("externalIds.cfbdTeamId", cfbdTeamId))
          .take(2);
        if (holders.some((row) => row._id !== teamRow?._id)) {
          throw new Error("The football links fixture's CFBD team id is already held by another team");
        }
      }
      if (team.npbTeamCode !== undefined) {
        const npbTeamCode = team.npbTeamCode;
        const holders = await ctx.db
          .query("teams")
          .withIndex("by_npb_team_code", (q) => q.eq("externalIds.npbTeamCode", npbTeamCode))
          .take(2);
        if (holders.some((row) => row._id !== teamRow?._id)) {
          throw new Error("The football links fixture's npb.jp team code is already held by another team");
        }
      }
      if (team.cflTeamId !== undefined) {
        const cflTeamId = team.cflTeamId;
        const holders = await ctx.db
          .query("teams")
          .withIndex("by_cfl_team_id", (q) => q.eq("externalIds.cflTeamId", cflTeamId))
          .take(2);
        if (holders.some((row) => row._id !== teamRow?._id)) {
          throw new Error("The football links fixture's cfl.ca team id is already held by another team");
        }
      }
      if (team.espnNbaTeamId !== undefined) {
        const espnNbaTeamId = team.espnNbaTeamId;
        const holders = await ctx.db
          .query("teams")
          .withIndex("by_espn_nba_team_id", (q) => q.eq("externalIds.espnNbaTeamId", espnNbaTeamId))
          .take(2);
        if (holders.some((row) => row._id !== teamRow?._id)) {
          throw new Error("The football links fixture's ESPN NBA team id is already held by another team");
        }
      }
      if (team.espnWnbaTeamId !== undefined) {
        const espnWnbaTeamId = team.espnWnbaTeamId;
        const holders = await ctx.db
          .query("teams")
          .withIndex("by_espn_wnba_team_id", (q) => q.eq("externalIds.espnWnbaTeamId", espnWnbaTeamId))
          .take(2);
        if (holders.some((row) => row._id !== teamRow?._id)) {
          throw new Error("The football links fixture's ESPN WNBA team id is already held by another team");
        }
      }
      if (team.nhlTeamId !== undefined) {
        const nhlTeamId = team.nhlTeamId;
        const holders = await ctx.db
          .query("teams")
          .withIndex("by_nhl_team_id", (q) => q.eq("externalIds.nhlTeamId", nhlTeamId))
          .take(2);
        if (holders.some((row) => row._id !== teamRow?._id)) {
          throw new Error("The football links fixture's NHL team id is already held by another team");
        }
      }
      if (team.espnSoccerTeamId !== undefined) {
        const espnSoccerTeamId = team.espnSoccerTeamId;
        const holders = await ctx.db
          .query("teams")
          .withIndex("by_espn_soccer_team_id", (q) => q.eq("externalIds.espnSoccerTeamId", espnSoccerTeamId))
          .take(2);
        if (holders.some((row) => row._id !== teamRow?._id)) {
          throw new Error("The football links fixture's ESPN soccer team id is already held by another team");
        }
      }
      if (team.espnCollegeBasketballTeamId !== undefined) {
        const collegeTeamId = team.espnCollegeBasketballTeamId;
        const holders = await ctx.db
          .query("teams")
          .withIndex("by_espn_college_basketball_team_id", (q) =>
            q.eq("externalIds.espnCollegeBasketballTeamId", collegeTeamId),
          )
          .take(2);
        if (holders.some((row) => row._id !== teamRow?._id)) {
          throw new Error(
            "The football links fixture's ESPN college basketball team id is already held by another team",
          );
        }
      }
    }

    if (playerRow) {
      const heldNow = await sourceIdsOfPlayer(ctx, playerRow._id);
      for (const link of links) {
        // Fixture values from an earlier run (a real one was refused above) are
        // replaced: unlink, then link. A many-value slot (NEO-822) would
        // otherwise keep them all and pile up across reruns.
        const before = heldValuesOf(heldNow[link.slot]);
        if (before.length > 0 && !(before.length === 1 && before[0] === link.value)) {
          await unlinkPlayerSourceId(ctx, playerRow._id, link.slot);
        }
        const result = await linkPlayerSourceId(ctx, playerRow._id, link.slot, link.value);
        if (result !== "linked" && result !== "alreadyLinked") {
          throw new Error(`The football links fixture could not link the player (${result})`);
        }
      }
    }
    if (
      teamRow &&
      team &&
      ((team.nflverseTeam !== undefined && teamRow.externalIds?.nflverseTeam !== team.nflverseTeam) ||
        (team.cfbdTeamId !== undefined && teamRow.externalIds?.cfbdTeamId !== team.cfbdTeamId) ||
        (team.npbTeamCode !== undefined && teamRow.externalIds?.npbTeamCode !== team.npbTeamCode) ||
        (team.cflTeamId !== undefined && teamRow.externalIds?.cflTeamId !== team.cflTeamId) ||
        (team.espnNbaTeamId !== undefined && teamRow.externalIds?.espnNbaTeamId !== team.espnNbaTeamId) ||
        (team.espnWnbaTeamId !== undefined && teamRow.externalIds?.espnWnbaTeamId !== team.espnWnbaTeamId) ||
        (team.espnCollegeBasketballTeamId !== undefined &&
          teamRow.externalIds?.espnCollegeBasketballTeamId !== team.espnCollegeBasketballTeamId) ||
        (team.nhlTeamId !== undefined && teamRow.externalIds?.nhlTeamId !== team.nhlTeamId) ||
        (team.espnSoccerTeamId !== undefined &&
          teamRow.externalIds?.espnSoccerTeamId !== team.espnSoccerTeamId))
    ) {
      await ctx.db.patch(teamRow._id, {
        externalIds: {
          ...teamRow.externalIds,
          ...(team.nflverseTeam !== undefined ? { nflverseTeam: team.nflverseTeam } : {}),
          ...(team.cfbdTeamId !== undefined ? { cfbdTeamId: team.cfbdTeamId } : {}),
          ...(team.npbTeamCode !== undefined ? { npbTeamCode: team.npbTeamCode } : {}),
          ...(team.cflTeamId !== undefined ? { cflTeamId: team.cflTeamId } : {}),
          ...(team.espnNbaTeamId !== undefined ? { espnNbaTeamId: team.espnNbaTeamId } : {}),
          ...(team.espnWnbaTeamId !== undefined ? { espnWnbaTeamId: team.espnWnbaTeamId } : {}),
          ...(team.espnCollegeBasketballTeamId !== undefined
            ? { espnCollegeBasketballTeamId: team.espnCollegeBasketballTeamId }
            : {}),
          ...(team.nhlTeamId !== undefined ? { nhlTeamId: team.nhlTeamId } : {}),
          ...(team.espnSoccerTeamId !== undefined ? { espnSoccerTeamId: team.espnSoccerTeamId } : {}),
        },
        lastUpdated: Date.now(),
      });
    }
    if (basketball && playerRow && teamRow) {
      // NEO-834: the synced stint, and the year the league's night last read.
      const { pass, source } = BASKETBALL_FIXTURE_LEAGUES[basketball.league];
      const span = seasonSpanOfSource(source);
      const fromYear = basketball.season - span;
      const career = playerRow.teamYears ?? [];
      const present = career.some(
        (s) =>
          s.teamId === teamRow._id &&
          s.role === undefined &&
          s.fromYear === fromYear &&
          s.toYear === basketball.season,
      );
      if (!present) {
        await ctx.db.patch(playerRow._id, {
          teamYears: sortTeamYears([
            ...career,
            { teamId: teamRow._id, fromYear, toYear: basketball.season },
          ]),
          lastUpdated: Date.now(),
        });
      }
      const state = await ctx.db
        .query("basketballSyncState")
        .withIndex("by_pass", (q) => q.eq("pass", pass))
        .first();
      const now = Date.now();
      const lastRun = {
        ...(state?.lastRun ?? {
          startedAt: now,
          finishedAt: now,
          outcome: "ok" as const,
          counts: { fetched: 0, created: 0, updated: 0, raised: 0, cleared: 0, failedFetches: 0 },
        }),
        season: basketball.season,
        // A college row's two season fields are always equal (`lib/basketballSync/state.ts`).
        ...(span > 0 ? { sourceSeason: basketball.season } : {}),
      };
      if (state === null) await ctx.db.insert("basketballSyncState", { pass, lastRun });
      else if (state.lastRun?.season !== basketball.season) await ctx.db.patch(state._id, { lastRun });
    }
    if (hockey && playerRow && teamRow) {
      // NEO-907: the synced stint, and the year the NHL night last read.
      const career = playerRow.teamYears ?? [];
      const present = career.some(
        (s) =>
          s.teamId === teamRow._id &&
          s.role === undefined &&
          s.fromYear === hockey.season &&
          s.toYear === hockey.season,
      );
      if (!present) {
        await ctx.db.patch(playerRow._id, {
          teamYears: sortTeamYears([
            ...career,
            { teamId: teamRow._id, fromYear: hockey.season, toYear: hockey.season },
          ]),
          lastUpdated: Date.now(),
        });
      }
      const state = await ctx.db
        .query("hockeySyncState")
        .withIndex("by_pass", (q) => q.eq("pass", "nhlRosters"))
        .first();
      const now = Date.now();
      const lastRun = {
        ...(state?.lastRun ?? {
          startedAt: now,
          finishedAt: now,
          outcome: "ok" as const,
          counts: { fetched: 0, created: 0, updated: 0, raised: 0, cleared: 0, failedFetches: 0 },
        }),
        season: hockey.season,
        sourceSeason: hockey.season + 1,
      };
      if (state === null) await ctx.db.insert("hockeySyncState", { pass: "nhlRosters", lastRun });
      else if (state.lastRun?.season !== hockey.season) await ctx.db.patch(state._id, { lastRun });
    }
    if (soccer && playerRow && teamRow && team?.espnSoccerTeamId !== undefined) {
      // NEO-956: the synced stint, and the year the club was last read under.
      const career = playerRow.teamYears ?? [];
      const present = career.some(
        (s) =>
          s.teamId === teamRow._id &&
          s.role === undefined &&
          s.fromYear === soccer.season &&
          s.toYear === soccer.season,
      );
      if (!present) {
        await ctx.db.patch(playerRow._id, {
          teamYears: sortTeamYears([
            ...career,
            { teamId: teamRow._id, fromYear: soccer.season, toYear: soccer.season },
          ]),
          lastUpdated: Date.now(),
        });
      }
      const pass = player?.espnSoccerAthleteId !== undefined ? "mensClubs" : "womensClubs";
      const state = await ctx.db
        .query("soccerSyncState")
        .withIndex("by_pass", (q) => q.eq("pass", pass))
        .first();
      const stored = state?.leagueSeasons ?? [];
      // Every stored club is "listed", so only this one club moves (`mergeLeagueSeasons`).
      const leagueSeasons = mergeLeagueSeasons(
        stored,
        [{ league: FIXTURE_SOCCER_LEAGUE, season: soccer.season, clubs: [team.espnSoccerTeamId] }],
        new Set(stored.flatMap((entry) => entry.clubs)),
      ).map((entry) =>
        entry.league === FIXTURE_SOCCER_LEAGUE
          ? { ...entry, clubs: entry.clubs.slice(-FIXTURE_SOCCER_CLUBS_MAX) }
          : entry,
      );
      if (state === null) await ctx.db.insert("soccerSyncState", { pass, leagueSeasons });
      else await ctx.db.patch(state._id, { leagueSeasons });
    }
    return null;
  },
});

/**
 * NEO-677 — plant the NEO-676 fields the MLB review screens read (a player's
 * birth date and MLB id, a team's parent clubs, a league's minor-league
 * classes, and NEO-1099's split season) on rows the spec made, so a suggestion has something to disagree
 * with and the panels have something to show. The nightly sync is the only
 * other writer, and it needs MLB's API.
 *
 * Every target is found by EXACT name and exactly one row must answer to it:
 * a player's name, a team's or parent's full name (a name the spec minted), a
 * league's name. All checks run before the first write, so a refusal leaves
 * nothing half-planted. A repeat replaces a birth date, birth year or fixture
 * MLB id (a player's or a team's), but never a real MLB id (below 900000) and never a parent-club or
 * class list that already holds entries: a spec sets those once, on rows it
 * made itself.
 *
 * Same locks as `seedMyTestMlbSuggestion`: fails closed where
 * `TESTING_RESET_SECRET` is unset (production), and only an admin may call it.
 */
export const seedMyTestMlbFields = mutation({
  args: {
    player: v.optional(
      v.object({
        name: v.string(),
        /** `YYYY-MM-DD`, through `assertBirthDate`. */
        birthDate: v.optional(v.string()),
        /** Only written when given; `birthDate` never derives it. */
        birthYear: v.optional(v.number()),
        /** 900000 or higher only, so it can never be a real MLB person's. */
        mlbamId: v.optional(v.number()),
      }),
    ),
    team: v.optional(
      v.object({
        name: v.string(),
        /** Only written when given (a spec may plant just the MLB id). */
        parentClubs: v.optional(
          v.array(
            v.object({
              /** The parent's full name. */
              parentTeamName: v.string(),
              fromYear: v.number(),
              toYear: v.optional(v.number()),
            }),
          ),
        ),
        /** 900000 or higher only, so it can never be a real MLB club's (NEO-701). */
        mlbamId: v.optional(v.number()),
      }),
    ),
    league: v.optional(
      v.object({
        name: v.string(),
        /** Only written when given. */
        minorLeagueClasses: v.optional(minorLeagueClassesValidator),
        /**
         * NEO-1099: the season spans two years ("2026-27"). Only written when
         * given; false takes it off. No screen writes it, so a spec plants it
         * on a league it made itself, never on one other specs share.
         */
        splitSeason: v.optional(v.boolean()),
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("The MLB fields fixture is not enabled on this deployment");
    }
    await requireAdmin(ctx);

    const playerNamed = async (name: string) => {
      const rows = await ctx.db
        .query("players")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", normalizePlayerName(name)),
        )
        .take(2);
      if (rows.length !== 1) throw new Error("The MLB fields fixture needs exactly one player of that name");
      return rows[0];
    };
    const teamNamed = async (name: string) => {
      const rows = await ctx.db
        .query("teams")
        .withIndex("by_name_normalized", (q) => q.eq("nameNormalized", normalizeTeamName(name)))
        .take(2);
      if (rows.length !== 1) throw new Error("The MLB fields fixture needs exactly one team of that name");
      return rows[0];
    };
    const leagueNamed = async (name: string) => {
      const rows = await ctx.db
        .query("leagues")
        .withIndex("by_name_normalized_and_sport_id", (q) =>
          q.eq("nameNormalized", normalizeLeagueName(name.trim())),
        )
        .take(2);
      if (rows.length !== 1) throw new Error("The MLB fields fixture needs exactly one league of that name");
      return rows[0];
    };

    // Everything is checked and resolved first; the writes come last.
    const { player, team, league } = args;
    let playerPatch: Doc<"players"> | null = null;
    const playerFields: { birthDate?: string; birthYear?: number; externalIds?: Doc<"players">["externalIds"] } = {};
    if (player) {
      playerPatch = await playerNamed(player.name);
      if (player.birthDate !== undefined) {
        assertBirthDate(player.birthDate);
        playerFields.birthDate = player.birthDate;
      }
      if (player.birthYear !== undefined) {
        if (
          !Number.isSafeInteger(player.birthYear) ||
          player.birthYear < MIN_BIRTH_YEAR ||
          player.birthYear > maxBirthYear()
        ) {
          throw new Error("The MLB fields fixture's birth year is out of range");
        }
        playerFields.birthYear = player.birthYear;
      }
      const heldMlbamId = playerPatch.externalIds?.mlbamId;
      if (heldMlbamId !== undefined && heldMlbamId < 900000) {
        throw new Error("The MLB fields fixture never replaces a real MLB id");
      }
      if (player.mlbamId !== undefined) {
        if (!Number.isSafeInteger(player.mlbamId) || player.mlbamId < 900000) {
          throw new Error("The MLB fields fixture's MLB id must be 900000 or higher");
        }
        playerFields.externalIds = { ...playerPatch.externalIds, mlbamId: player.mlbamId };
      }
    }
    let teamRow: Doc<"teams"> | null = null;
    let teamMlbamId: Doc<"teams">["externalIds"] | undefined;
    const parentClubs: { parentTeamId: Id<"teams">; fromYear: number; toYear?: number }[] = [];
    if (team) {
      const entries = team.parentClubs ?? [];
      if (entries.length > MAX_PARENT_CLUBS) {
        throw new Error(`The MLB fields fixture takes at most ${MAX_PARENT_CLUBS} parent clubs`);
      }
      teamRow = await teamNamed(team.name);
      if (team.parentClubs !== undefined && (teamRow.parentClubs?.length ?? 0) > 0) {
        throw new Error("The MLB fields fixture never replaces a parent-club list that already has entries");
      }
      if (team.mlbamId !== undefined) {
        const heldTeamMlbamId = teamRow.externalIds?.mlbamId;
        if (heldTeamMlbamId !== undefined && heldTeamMlbamId < 900000) {
          throw new Error("The MLB fields fixture never replaces a real MLB id");
        }
        if (!Number.isSafeInteger(team.mlbamId) || team.mlbamId < 900000) {
          throw new Error("The MLB fields fixture's MLB id must be 900000 or higher");
        }
        teamMlbamId = { ...teamRow.externalIds, mlbamId: team.mlbamId };
      }
      for (const entry of entries) {
        if (
          !Number.isSafeInteger(entry.fromYear) ||
          (entry.toYear !== undefined &&
            (!Number.isSafeInteger(entry.toYear) || entry.toYear < entry.fromYear))
        ) {
          throw new Error("The MLB fields fixture's parent-club years must be whole years, from before to");
        }
        const parent = await teamNamed(entry.parentTeamName);
        parentClubs.push({
          parentTeamId: parent._id,
          fromYear: entry.fromYear,
          ...(entry.toYear !== undefined ? { toYear: entry.toYear } : {}),
        });
      }
    }
    let leagueRow: Doc<"leagues"> | null = null;
    if (league) {
      const classes = league.minorLeagueClasses ?? [];
      if (classes.length > MAX_MINOR_LEAGUE_CLASSES) {
        throw new Error(`The MLB fields fixture takes at most ${MAX_MINOR_LEAGUE_CLASSES} class stretches`);
      }
      leagueRow = await leagueNamed(league.name);
      if (league.minorLeagueClasses !== undefined && (leagueRow.minorLeagueClasses?.length ?? 0) > 0) {
        throw new Error("The MLB fields fixture never replaces a class list that already has entries");
      }
      // Every spec on the deployment reads a product league's titles, so the flag goes only on a
      // league a spec made: one with no outside id that is not its sport's configured league.
      if (
        league.splitSeason !== undefined &&
        (Object.values(leagueRow.externalIds ?? {}).some((id) => id !== undefined) ||
          (await findDefaultLeagueId(ctx, leagueRow.sportId)) === leagueRow._id)
      ) {
        throw new Error("The MLB fields fixture never marks a real league's season");
      }
      for (const stretch of classes) {
        if (
          !Number.isSafeInteger(stretch.fromYear) ||
          (stretch.toYear !== undefined &&
            (!Number.isSafeInteger(stretch.toYear) || stretch.toYear < stretch.fromYear))
        ) {
          throw new Error("The MLB fields fixture's class years must be whole years, from before to");
        }
      }
    }

    const now = Date.now();
    if (playerPatch) await ctx.db.patch(playerPatch._id, { ...playerFields, lastUpdated: now });
    if (teamRow) {
      await ctx.db.patch(teamRow._id, {
        ...(team?.parentClubs !== undefined ? { parentClubs } : {}),
        ...(teamMlbamId !== undefined ? { externalIds: teamMlbamId } : {}),
        lastUpdated: now,
      });
    }
    if (leagueRow && league) {
      await ctx.db.patch(leagueRow._id, {
        ...(league.minorLeagueClasses !== undefined ? { minorLeagueClasses: league.minorLeagueClasses } : {}),
        // Stored as true or absent, as `backfillLeagueSeasonAndLevel` writes it.
        ...(league.splitSeason !== undefined ? { splitSeason: league.splitSeason ? true : undefined } : {}),
        lastUpdated: now,
      });
    }
    return null;
  },
});

// ── NEO-939: recorded card identification answers ───────────────────────────
//
// A spec stores one pair's answers (read, Haiku, Sonnet) and names that pair's
// front photo with the prefix it gets back; `adapters/preprocess.ts` then
// answers for that pair from the recording and calls no model. Every other pair
// is called as usual. Two locks: the deployment's `TESTING_RESET_SECRET`, and
// a recording this run stored and asked for by name.

/**
 * Store one pair's recorded answers. Put `filePrefix` at the START of the front
 * photo's file name before uploading it. Recorded version answers name a
 * version by its label.
 */
export const storeMyTestIntakeRecording = action({
  args: { recording: intakeRecordingValidator },
  returns: v.object({ filePrefix: v.string() }),
  handler: async (ctx, args): Promise<{ filePrefix: string }> => {
    if (!process.env.TESTING_RESET_SECRET) {
      throw new Error("Test recordings are not enabled on this deployment");
    }
    const userId = await getCurrentUserId(ctx);
    if (!userId) throw new Error("Not authenticated");
    const text = JSON.stringify(args.recording);
    const stored = parseIntakeRecording(text);
    if (!stored || !recordedReadResponse(stored)) {
      throw new Error("The recorded read is not one the service could answer");
    }
    const storageId = await ctx.storage.store(new Blob([text], { type: "application/json" }));
    return { filePrefix: intakeRecordingFilePrefix(storageId) };
  },
});

/** The recording one photo's file name asks for; null off a testing deployment. */
export const intakeRecordingIdFor = internalQuery({
  args: { userId: v.string(), jobId: v.string(), entryIndex: v.number() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args): Promise<string | null> => {
    if (!process.env.TESTING_RESET_SECRET) return null;
    const image = await ctx.db
      .query("placeholderImages")
      .withIndex("by_job_and_index", (q) => q.eq("jobId", args.jobId).eq("entryIndex", args.entryIndex))
      .first();
    if (!image || image.userId !== args.userId) return null;
    return intakeRecordingIdOf(image.originalName);
  },
});
