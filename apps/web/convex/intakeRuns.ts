/**
 * NEO-379 — card intake runs and the matcher, server side, no UI.
 *
 * A run files one placeholder job's photos into one home (a binder or a box).
 * The placeholder pipeline already uploads, crops, reads and pairs the photos;
 * this module adds the step after pairing: match each pair to a card in the
 * run's variant (`lib/intakeMatch.ts` holds the rules) and keep the answer
 * where the intake screen can subscribe to it.
 *
 * Matching runs on the server as pairs change. Every placeholder writer that
 * adds, revises or removes a pair calls `noteIntakePairsChanged`, which queues
 * one `syncIntakeMatches` for the job's run (one index read and nothing else
 * when the job has no run, which is every non-intake job).
 *
 * NEO-382 adds what the intake screen writes: the save (reviewed scans become
 * copies in the run's home, once), setting a pair aside, and the card search
 * for "Wrong card? Find it". Nothing here saves on its own: every save is a
 * collector's click.
 *
 * NEO-1073: open scans of one card are one tile whose count goes up with each
 * (`intakeTiles`, derived when listed, nothing stored). A save takes a tile's
 * scans at once; one of a card the run already saved raises that line
 * (`intakeRaiseTarget`). "Different Cards" (`splitIntakeTile`) keeps the scans
 * apart. A numbered card or a raw 1 of 1 scanned twice is still asked about
 * (`intakeAsksRepeat`): "Second copy" or set it aside.
 *
 * NEO-370: a run that saves into a listed box syncs to the collector's
 * listing platforms once the collector pressed "Done adding photos" (the
 * stream was closed by them, `placeholderJobs.streamClosedBy === "user"`)
 * AND every column but Saved is clear: its photos are all processed (the job
 * finished) and every pair is saved or set aside. At that point the listing
 * drain runs (`kickListingIfRunSettled`). A run whose stream the idle sweep
 * closed, or that was left without Done, waits for the 15-minute cron.
 *
 * NEO-844, NEO-975: every save into a box needs a price (`listingGate.ts`): the
 * copy's own (the tile's, else the Default Price for Run), or the collector's common
 * price for the card's set. A run starts without either, and no save writes the
 * common price. NEO-370: a collector set up for syncing also needs a condition
 * for a listed box, to start a run and on every save.
 *
 * NEO-427: a save puts the pair's scans on the saved line, server side and
 * after the save commits (`intakePhotos.attachIntakePhotos`), on a line of its
 * own (`addOne`'s `keepsOwnLine`), so a scanned card in a listed box lists with
 * no further action. `intakeMatches.photos` carries the state to the tile, and
 * "pending" holds the listing kick so a settled run doesn't list ahead of its
 * photos. An attach that never reports is called failed after
 * `INTAKE_PHOTO_ATTACH_TIMEOUT_MS` (`expireIntakePhotoAttach`).
 *
 * NEO-452: every new run starts with a set, listed or not (`createIntakeRun`
 * refuses without one), and the screen holds photos in the browser until the
 * run is ready (`lib/listingReadiness.ts`, `intakeRunReadiness`). A run from
 * before that with no variant still opens: `noVariant`, `searchIntakeCards`'
 * empty answer and `setIntakeRunVariant` stay for it.
 *
 * NEO-795: the run's set is not part of a row's `readKey`, so changing it
 * re-matches nothing by itself. `setIntakeRunVariant` clears the key of the
 * rows to match again: unmatched ones always, matched unsaved ones only when
 * the collector answers "match them again". New pairs match in the current set.
 *
 * NEO-939: a run's pick may be above one checklist (`scope`: a catalog row at
 * any level, or "Any sport"), never with a `variantId`. Its pairs are not
 * matched here: the sync makes the rows and each pair's check
 * (`intakeIdentify.ts`) writes the answer, which the sync never overwrites. A
 * single-checklist run is matched here as before, and its pairs are also read
 * for the serial number. Checks are queued apart from the sync
 * (`queueRunIntakeChecks`), a chunk a transaction. A changed photo withdraws
 * what its check read and it is checked again.
 *
 * A check writes one row and queues no sync, so it doesn't write the run.
 * Neither does the collector's card pick.
 *
 * A wide run is read in two parts, so a finished check re-reads little and the
 * reads stay inside a query's limits: `listIntakeMatchRows` (the rows) and
 * `intakeMatchCards` (their cards, a batch of ids at a time).
 *
 * Not here yet: the common-price prompt (NEO-378).
 */

import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requireSignedIn, getCurrentUserId } from "./auth";
import {
  addOne,
  applyCopyChanges,
  canRetryIntakePhotos,
  cleanText,
  COLLECTION_ERRORS,
  defaultConditionOf,
  isPriceCents,
  MAX_COPY_QUANTITY,
  MAX_INTAKE_PHOTO_ATTEMPTS,
  cleanDetails,
  detailsOf,
  foldsInto,
  refuse,
} from "./collection";
import {
  intakeBandValidator,
  intakeCheckStateValidator,
  intakeDecidedByValidator,
  intakeDefaultsValidator,
  intakePhotoFailureValidator,
  intakePhotosValidator,
  intakeReasonValidator,
  intakeScopeValidator,
  intakeVersionBandValidator,
  intakeVersionReasonValidator,
  collectionContainerKindValidator,
} from "./schema";
import { photoUrlsOf } from "./copyPhotos";
import { sharesPhotos } from "./stockPhotoConsent";
import { intakePhotoPool } from "./intakePhotoPool";
import { kickOwnerDrains, listsOnMarketplaces } from "./listingOutbox";
import { ListingGate } from "./listingGate";
import { cardAddedEvents, intakeVersionActedEvent, recordUsageEvent } from "./usageEvents";
import { soldSearchUrlOf } from "./lib/priceGuide";
import { bornCardPrintRun } from "./features/deriveCardFeatures";
import { validPrintRun } from "./lib/variantPrintRun";
import {
  schedulePriceRead,
  schedulePriceReadsOnDefaults,
  schedulePriceReadsOnMatch,
} from "./lib/priceGuideWrites";
import {
  intakeBulkGroup,
  intakeLeastSure,
  intakeNamesFor,
  intakePrintedCount,
  intakeShownCheckState,
  intakeAsksRepeat,
  intakeSavedPairOwns,
  intakeTiles,
  matchIntakePair,
  normalizeIntakeCardNumber,
  type IntakeCandidate,
} from "./lib/intakeMatch";
import { canCopyBeNewSticker, StickerMemo, stickerMinimumCents } from "./lib/saleStickerResolve";
import {
  deleteIntakeCheck,
  forgetWideCheckNotes,
  intakeRetryRefusal,
  intakeWidePicksOn,
  invalidateIntakeChecks,
  lookWiderIntakeCheck,
  queueIntakeChecks,
  retryIntakeCheck,
} from "./intakeIdentify";
import { isWideCheck, pairCheckOf, versionLabel } from "./intakeIdentifyReads";
import { CatalogReader, setLabel } from "./lib/catalogView";
import { clampSearchQuery, SEARCH_QUERY_MAX_TOKENS } from "./lib/searchQueryClamp";
import { isEmptyTitleQuery, parseTitleQuery, searchTextFor, searchWords, titleMatches } from "./lib/titleQuery";
import { cardSubjectName } from "../lib/cards/unnamed-card";
import { typedDisplayName } from "./variantDisplayName";
import { variantTypeKind } from "./variantRole";
import { variantShownParts } from "../lib/collection/variant-words";

/** Pairs matched per sync before it re-queues itself for the rest. */
export const INTAKE_MATCH_CHUNK = 200;
/** NEO-1073 — scans one tile's save, split, pick or set-aside takes at most: a line's own cap. */
export const INTAKE_TILE_MAX = MAX_COPY_QUANTITY;
/** Recent runs listed at most. */
const MAX_RECENT_RUNS = 20;
/** Characters kept of a free-text default. */
const MAX_DEFAULT_TEXT = 500;

/** Variant ancestry walked for a `cardNumberPrefix` (variant → set). */
const MAX_PREFIX_HOPS = 4;

/** NEO-939 — pairs whose checks one transaction queues (about ten operations each). */
export const INTAKE_CHECK_CHUNK = 50;
/** NEO-939 — pairs one group answer takes per call, and the cards it may open. */
export const INTAKE_GROUP_ANSWER_MAX = 25;
const GROUP_ANSWER_CARD_READS = 800;
/** NEO-939 — cards the version choices of one pair open, at most. */
export const MAX_VERSION_CHOICE_CARDS = 500;
/** NEO-939 — search hits a wide pick's card search weighs (`collectionCatalog.SEARCH_SCAN`'s bound). */
const WIDE_SEARCH_SCAN = 256;
/** `collection.ts`'s limit on a copy's serial number. */
const MAX_SERIAL_CHARS = 20;
/** Rows walked from a version up to its set. */
const MAX_PICK_DEPTH = 16;
/** The levels whose rows hold cards. */
const CHECKLIST_LEVELS = new Set<Doc<"selectorOptions">["level"]>(["variantType", "insert", "parallel"]);
const ANY_SPORT_TITLE = "Any sport";

/** NEO-939 — cards one `intakeMatchCards` call describes, at most. */
export const INTAKE_MATCH_CARDS_MAX = 100;

/**
 * NEO-939 — how often the collector's own answers move a run's
 * `lastActivityAt`. The lists beside a run read the run, so a write on every
 * save would read them all again. Its readers (the recent runs list and the
 * dashboard's hopper) show it to the minute at finest.
 */
export const INTAKE_ACTIVITY_TOUCH_MS = 60_000;

/**
 * Match rows the settle check reads. A larger run is not checked on each
 * save (the 15-minute cron runs its drain).
 */
export const INTAKE_SETTLE_SCAN = 1000;

/** Job statuses after which no more photos arrive or get processed. */
const JOB_DONE = new Set(["succeeded", "failed"]);

/**
 * How long a save's photos may stay "pending" before they count as failed.
 * The clock starts at the save, so it has to outlast the queue: 500 cards at a
 * slow 30 seconds each, at `intakePhotoPool`'s prod width of 5, is 50 minutes
 * (about 5 when warm). An attach that was lost would otherwise spin on its tile
 * for good, and the listing drain doesn't wait on it past its next tick. A
 * timeout that beats a slow attach is corrected by that attach's own report.
 */
export const INTAKE_PHOTO_ATTACH_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * NEO-370: run the collector's listing drain once a listed-box run is
 * settled: the collector pressed "Done adding photos" (Jason, 2026-11-01:
 * that click means no more photos are coming, not "sync now"), the job
 * finished processing every photo, and every pair of the run is saved or set
 * aside (at least one saved), so every column but Saved is clear. NEO-427: and
 * no saved pair's photos are still on their way (a row saved before that
 * shipped has no `photos` and holds nothing). Called after each set-aside, after
 * a save that raises a line (NEO-1073: it queues no photos), when a save's
 * photos report (`recordIntakePhotos`), and when the job finishes.
 * Cheap until then: the home is read first (a binder or an in-person box stops
 * there), then the job, then the run's match rows (bounded). The kick itself
 * is a no-op when the collector lists nowhere or nothing is queued.
 */
export async function kickListingIfRunSettled(ctx: MutationCtx, run: Doc<"intakeRuns">): Promise<boolean> {
  const home = await ctx.db.get(run.homeId);
  if (!home || !listsOnMarketplaces(home)) return false;
  const job = await ctx.db
    .query("placeholderJobs")
    .withIndex("by_job", (q) => q.eq("jobId", run.jobId))
    .unique();
  if (!job || !JOB_DONE.has(job.status)) return false;
  // Only "Done adding photos" counts: never the idle sweep, never a run left open.
  if (job.streamClosedBy !== "user") return false;
  // Newest first, where an unanswered pair is likeliest: the walk ends at the
  // first row that holds the run open.
  const rows = ctx.db
    .query("intakeMatches")
    .withIndex("by_run", (q) => q.eq("runId", run._id))
    .order("desc");
  let read = 0;
  let saved = false;
  for await (const row of rows) {
    if (++read > INTAKE_SETTLE_SCAN) return false;
    // NEO-939: a pair still being checked is not answered.
    if (row.checkState === "pending") return false;
    if (row.savedAt === undefined && !row.setAside) return false;
    if (row.photos === "pending") return false;
    if (row.savedAt !== undefined) saved = true;
  }
  if (!saved) return false;
  await kickOwnerDrains(ctx, run.userId);
  return true;
}

/** The collector did something with the run (`INTAKE_ACTIVITY_TOUCH_MS`). */
async function touchRun(ctx: MutationCtx, run: Doc<"intakeRuns">): Promise<void> {
  const now = Date.now();
  if (now - run.lastActivityAt >= INTAKE_ACTIVITY_TOUCH_MS) await ctx.db.patch(run._id, { lastActivityAt: now });
}

async function ownedRun(
  ctx: QueryCtx,
  runId: Id<"intakeRuns">,
  userId: string,
): Promise<Doc<"intakeRuns"> | null> {
  const run = await ctx.db.get(runId);
  if (!run || run.userId !== userId) return null;
  return run;
}

async function requireOwnedRun(
  ctx: QueryCtx,
  runId: Id<"intakeRuns">,
): Promise<Doc<"intakeRuns">> {
  const userId = await requireSignedIn(ctx);
  const run = await ownedRun(ctx, runId, userId);
  if (!run) throw new Error("Intake run not found");
  return run;
}

/**
 * A variant to match in must exist and hold cards directly. A collector can
 * pick one with no cards, or one that left the catalog while the tab sat open,
 * so both refusals are `ConvexError`s: production Convex hides a plain `Error`'s
 * words from the client.
 */
async function requireVariant(
  ctx: QueryCtx,
  variantId: Id<"selectorOptions">,
): Promise<void> {
  const row = await ctx.db.get(variantId);
  if (!row) refuse(COLLECTION_ERRORS.notFound, "That set isn't in the catalog any more. Pick another one.");
  const card = await ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantId))
    .first();
  if (!card) refuse(COLLECTION_ERRORS.invalid, "That set has no cards to match against yet. Pick another one.");
}

type Scope = NonNullable<Doc<"intakeRuns">["scope"]>;

/** What a run is matched in: one checklist, or (NEO-939) a wider scope. */
type RunPick =
  | { variantId: Id<"selectorOptions">; scope?: undefined }
  | { scope: Scope; variantId?: undefined };

/**
 * NEO-939 — the collector's pick as a run stores it, refused when it can't be
 * one. A row pick that is one checklist (a card-bearing row with nothing under
 * it) is stored as `variantId`, so it matches as a single checklist does; an
 * insert with parallels stays a scope, the insert and its parallels. The
 * brand-unknown row is in no collector's selector (NEO-527), so it is no pick.
 */
async function resolveRunPick(
  ctx: QueryCtx,
  args: { variantId?: Id<"selectorOptions">; scope?: Scope },
): Promise<RunPick> {
  const { variantId, scope } = args;
  if (variantId && scope) {
    refuse(COLLECTION_ERRORS.invalid, "Pick one checklist or a wider pick, not both.");
  }
  if (scope) {
    if (!intakeWidePicksOn(process.env)) {
      refuse(COLLECTION_ERRORS.invalid, "Wider picks aren't switched on yet. Pick one checklist.");
    }
    if (scope.kind === "any") return { scope };
    const row = await ctx.db.get(scope.rowId);
    if (!row || (row.level === "manufacturer" && row.metadata?.isBrandUnknown === true)) {
      refuse(COLLECTION_ERRORS.notFound, "That set isn't in the catalog any more. Pick another one.");
    }
    if (!CHECKLIST_LEVELS.has(row.level)) return { scope };
    const beneath = await ctx.db
      .query("selectorOptions")
      .withIndex("by_parent", (q) => q.eq("parentId", row._id))
      .first();
    if (beneath) return { scope };
    await requireVariant(ctx, row._id);
    return { variantId: row._id };
  }
  if (!variantId) refuse(COLLECTION_ERRORS.invalid, "Pick a set first: cards are matched in it.");
  await requireVariant(ctx, variantId);
  return { variantId };
}

const sameScope = (a: Scope | undefined, b: Scope) =>
  a !== undefined && a.kind === b.kind && (a.kind === "any" || (b.kind === "row" && a.rowId === b.rowId));

/**
 * NEO-939 — a catalog row's title as the set selector reads it: a sport's
 * name, "2024 Baseball", "2024 Topps", "2024 Topps Chrome", and below a set
 * the set then the checklist ("2024 Topps Chrome Base"), an insert's parallel
 * after its insert, with any Display Name (NEO-816). Undefined for a row that
 * is gone.
 */
export async function rowTitle(reader: CatalogReader, rowId: Id<"selectorOptions">): Promise<string | undefined> {
  const row = await reader.row(rowId);
  const chain = await reader.chain(rowId);
  if (!row || !chain) return undefined;
  if (row.level === "sport") return row.value;
  const year = chain.get("year")?.value ?? "";
  if (row.level === "year") return `${row.value} ${chain.get("sport")?.value ?? ""}`.trim();
  if (row.level === "manufacturer") return `${year} ${row.value}`.trim();
  const set = await reader.setRef(rowId);
  if (!set) return row.value;
  const label = setLabel(set);
  if (row.level === "setName") return label;
  const shown = typedDisplayName(row) ?? row.value;
  const insert = row.level === "parallel" ? chain.get("insert") : undefined;
  if (!insert) return `${label} ${shown}`;
  const parts = variantShownParts({
    name: row.value,
    displayName: typedDisplayName(row),
    insertName: insert.value,
    insertDisplayName: typedDisplayName(insert),
  });
  return `${label} ${parts.insert ? `${parts.insert} ` : ""}${parts.parallel}`;
}

/**
 * NEO-1087 — the line a collector pastes into a search for comps: year, set,
 * variant and player ("2026 Stadium Club Lonestar Autographs Makai Lemon").
 * Jason, 2026-12-28: "Just year/set/variant (except base) and player name",
 * so no card number, variation or serial number, and the Base checklist adds
 * no word of its own. A card NB has no name for ("Card #38") goes by its
 * players' printed names. Each checklist is read once.
 */
function compsLineReader(reader: CatalogReader) {
  const sets = new Map<Id<"selectorOptions">, string | undefined>();
  return async (
    card: Pick<Doc<"cardChecklist">, "selectorOptionId" | "cardName" | "playerLinks">,
  ): Promise<string> => {
    const rowId = card.selectorOptionId;
    if (!sets.has(rowId)) {
      const row = await reader.row(rowId);
      if (row?.level === "variantType" && variantTypeKind(row) === "base") {
        const set = await reader.setRef(rowId);
        sets.set(rowId, set ? setLabel(set) : undefined);
      } else {
        sets.set(rowId, await rowTitle(reader, rowId));
      }
    }
    const printed = (card.playerLinks ?? []).map((link) => link.nameOnCard.trim()).filter(Boolean);
    return [sets.get(rowId), cardSubjectName(card) ?? printed.join(" / ")].filter(Boolean).join(" ");
  };
}

/**
 * A comps line and, unless it is empty, eBay's sold and completed listings
 * search for it (NEO-1098).
 */
function compsFieldsOf(compsLine: string): { compsLine: string; soldSearchUrl?: string } {
  if (!compsLine) return { compsLine };
  return { compsLine, soldSearchUrl: soldSearchUrlOf(compsLine) };
}

/**
 * A pick's title. A checklist picked with what is under it (an insert and its
 * parallels) says so, or it would read the same as that checklist picked alone.
 */
async function scopeTitle(ctx: QueryCtx, reader: CatalogReader, scope: Scope): Promise<string | undefined> {
  if (scope.kind === "any") return ANY_SPORT_TITLE;
  const title = await rowTitle(reader, scope.rowId);
  const row = await reader.row(scope.rowId);
  if (!title || !row || !CHECKLIST_LEVELS.has(row.level)) return title;
  const beneath = await ctx.db
    .query("selectorOptions")
    .withIndex("by_parent", (q) => q.eq("parentId", row._id))
    .first();
  if (!beneath) return title;
  // A row with no cards of its own is a step ("Parallels"), not a checklist.
  const card = await ctx.db
    .query("cardChecklist")
    .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", row._id))
    .first();
  return card ? `${title} and its parallels` : title;
}

/** The title of a scoped run's pick; the scanner script shows it. */
export async function intakeScopeTitle(ctx: QueryCtx, scope: Scope): Promise<string | undefined> {
  return await scopeTitle(ctx, new CatalogReader(ctx), scope);
}

/**
 * NEO-939 — where "Look in all" looks: the sport of a pick narrower than one,
 * for a pair whose card was not found inside it. Null otherwise; nothing looks
 * wider than a sport.
 */
async function widerThan(
  reader: CatalogReader,
  scope: Scope,
  versionReason: Doc<"intakeMatches">["versionReason"],
): Promise<{ scope: Scope; title: string } | null> {
  if (versionReason !== "notFound" || scope.kind === "any") return null;
  const sport = (await reader.chain(scope.rowId))?.get("sport");
  if (!sport || sport._id === scope.rowId) return null;
  return { scope: { kind: "row", rowId: sport._id }, title: sport.value };
}

/** NEO-939 — the set selector's ids down to a picked row, so `?run=` can reopen it. */
const pickPathValidator = v.object({
  sport: v.optional(v.id("selectorOptions")),
  year: v.optional(v.id("selectorOptions")),
  brand: v.optional(v.id("selectorOptions")),
  set: v.optional(v.id("selectorOptions")),
  type: v.optional(v.id("selectorOptions")),
  variant: v.optional(v.id("selectorOptions")),
  sub: v.optional(v.id("selectorOptions")),
});

const PICK_STEP = {
  sport: "sport",
  year: "year",
  manufacturer: "brand",
  setName: "set",
  variantType: "type",
  insert: "variant",
  parallel: "sub",
} as const;

async function pickPathOf(reader: CatalogReader, rowId: Id<"selectorOptions">) {
  const out: Partial<Record<(typeof PICK_STEP)[keyof typeof PICK_STEP], Id<"selectorOptions">>> = {};
  for (const row of (await reader.chain(rowId))?.values() ?? []) out[PICK_STEP[row.level]] = row._id;
  return out;
}

/** A Default Price for Run: whole cents, zero to the cap, by the copies' rule; else refused. */
function minPrice(n: number | undefined): number | undefined {
  if (n === undefined) return undefined;
  if (!isPriceCents(n)) refuse(COLLECTION_ERRORS.invalid, "Default Price for Run needs to be a dollar amount of zero or more.");
  return n;
}

function cleanDefaults(
  defaults: Doc<"intakeRuns">["defaults"],
): Doc<"intakeRuns">["defaults"] {
  if (!defaults) return undefined;
  const text = (s: string | undefined) => {
    const t = s?.trim();
    return t ? t.slice(0, MAX_DEFAULT_TEXT) : undefined;
  };
  const cents = (n: number | undefined, label: string) => {
    if (n === undefined) return undefined;
    if (!Number.isInteger(n) || n < 0) throw new Error(`${label} must be a whole number of cents, 0 or more`);
    return n;
  };
  return {
    condition: defaults.condition,
    grading: defaults.grading,
    costCents: cents(defaults.costCents, "Cost"),
    acquiredOn: text(defaults.acquiredOn),
    location: text(defaults.location),
    notes: text(defaults.notes),
    // NEO-370: the copies' own price rule (`isPriceCents`), so a run that
    // could never save is refused at its start, in the words a save would use.
    minPriceCents: minPrice(defaults.minPriceCents),
  };
}

/**
 * Queue a match sync for the job's intake run, if it has one. Called by every
 * placeholder writer that adds, revises or removes a pair. Cheap on purpose:
 * a job with no run costs one index read.
 */
export async function noteIntakePairsChanged(
  ctx: MutationCtx,
  jobId: string,
): Promise<void> {
  const run = await ctx.db
    .query("intakeRuns")
    .withIndex("by_job", (q) => q.eq("jobId", jobId))
    .first();
  if (!run) return;
  await queueSync(ctx, run);
}

/** A row the collector has answered: a copy stands on it, or a decision does. */
const answeredByCollector = (row: Doc<"intakeMatches">) => row.savedAt !== undefined || row.setAside === true;

/** NEO-446: the job's pairs a run has saved or set aside, which pairing must leave as they are. */
export async function pairIdsHeldByIntake(
  ctx: QueryCtx,
  jobId: string,
): Promise<Set<Id<"placeholderPairs">>> {
  const run = await ctx.db
    .query("intakeRuns")
    .withIndex("by_job", (q) => q.eq("jobId", jobId))
    .first();
  if (!run) return new Set();
  const rows = await ctx.db
    .query("intakeMatches")
    .withIndex("by_run", (q) => q.eq("runId", run._id))
    .collect();
  return new Set(rows.filter(answeredByCollector).map((row) => row.pairId));
}

/** The same question for one pair, asked inside a pairing write. */
export async function pairIsHeldByIntake(
  ctx: QueryCtx,
  pairId: Id<"placeholderPairs">,
): Promise<boolean> {
  const row = await ctx.db
    .query("intakeMatches")
    .withIndex("by_pair", (q) => q.eq("pairId", pairId))
    .first();
  return row !== null && answeredByCollector(row);
}

/**
 * NEO-370 — a placeholder job reached a terminal status (succeeded, failed
 * or cancelled). A run whose pairs were all answered before the job finished
 * (its last photo failed, say) settles now, so its saved box copies reach the
 * listing platforms without waiting for the 15-minute cron. Called by every
 * writer of a job's terminal status, in the same transaction, after the patch.
 */
export async function noteIntakeJobFinished(ctx: MutationCtx, jobId: string): Promise<boolean> {
  const run = await ctx.db
    .query("intakeRuns")
    .withIndex("by_job", (q) => q.eq("jobId", jobId))
    .first();
  if (!run) return false;
  return await kickListingIfRunSettled(ctx, run);
}

/** Whether the pairing has moved a pair's photos since its row last took them. */
const sidesMoved = (
  row: Pick<Doc<"intakeMatches">, "frontIndex" | "backIndex">,
  pair: Pick<Doc<"placeholderPairs">, "frontIndex" | "backIndex">,
) => row.frontIndex !== pair.frontIndex || row.backIndex !== pair.backIndex;

async function queueSync(ctx: MutationCtx, run: Doc<"intakeRuns">): Promise<void> {
  if (run.matchScheduled) return;
  await ctx.db.patch(run._id, { matchScheduled: true });
  await ctx.scheduler.runAfter(0, internal.intakeRuns.syncIntakeMatches, { runId: run._id });
}

// ---------------------------------------------------------------------------
// Public: runs
// ---------------------------------------------------------------------------

/**
 * Start a run over a placeholder job the caller owns, filing into a home the
 * caller owns. One run per job: asking again returns the existing run.
 *
 * NEO-452: a new run needs a set, wherever it files. `variantId` stays optional
 * on the wire so a tab left open from before gets these words, not an argument
 * validator error, and both set refusals come after the `existing` check so a
 * retry still gets its run back, whatever became of the set since.
 *
 * NEO-939: the pick may be `scope` instead (`resolveRunPick`), never both.
 */
export const createIntakeRun = mutation({
  args: {
    jobId: v.string(),
    homeId: v.id("collectionContainers"),
    variantId: v.optional(v.id("selectorOptions")),
    scope: v.optional(intakeScopeValidator),
    defaults: v.optional(intakeDefaultsValidator),
  },
  returns: v.id("intakeRuns"),
  handler: async (ctx, args) => {
    const userId = await requireSignedIn(ctx);
    const job = await ctx.db
      .query("placeholderJobs")
      .withIndex("by_job", (q) => q.eq("jobId", args.jobId))
      .unique();
    if (!job || job.userId !== userId) throw new Error("Job not found");
    const home = await ctx.db.get(args.homeId);
    if (!home || home.ownerId !== userId) throw new Error("Binder or box not found");

    const existing = await ctx.db
      .query("intakeRuns")
      .withIndex("by_job", (q) => q.eq("jobId", args.jobId))
      .first();
    if (existing) return existing._id;

    const pick = await resolveRunPick(ctx, args);

    // NEO-975: a run starts without a common price, whatever it picked: there
    // must be a card on screen to price, and each save holds the saved card's
    // price (`addOne`). The price of 0 here stands in for that, so only the
    // condition is asked for: when the collector syncs and the box lists
    // (`listingGate.ts`). A run into a binder is held to neither.
    const defaults = cleanDefaults(args.defaults);
    await new ListingGate(ctx, userId).require(home, {
      ownPriceCents: 0,
      graded: defaults?.grading !== undefined,
      condition: defaults?.condition ?? (await defaultConditionOf(ctx, userId)),
    });

    const now = Date.now();
    const runId = await ctx.db.insert("intakeRuns", {
      userId,
      jobId: args.jobId,
      homeId: args.homeId,
      ...pick,
      defaults,
      createdAt: now,
      lastActivityAt: now,
    });
    const run = await ctx.db.get(runId);
    if (run) await queueSync(ctx, run);
    // NEO-1098: a new run reads its checklist's prices; a wide one as its cards match.
    if (run?.variantId) await schedulePriceRead(ctx, run, run.variantId);
    await recordUsageEvent(ctx, {
      event: "intake_run_started",
      distinctId: userId,
      props: { side: home.kind === "box" ? "inventory" : "collection" },
    });
    return runId;
  },
});

const runSummaryValidator = v.object({
  _id: v.id("intakeRuns"),
  jobId: v.string(),
  homeId: v.id("collectionContainers"),
  homeName: v.string(),
  homeKind: collectionContainerKindValidator,
  variantId: v.optional(v.id("selectorOptions")),
  variantName: v.optional(v.string()),
  /** NEO-975 — the checklist's full title ("2024 Topps Chrome Base", `rowTitle`); `variantName` is its own name alone. */
  variantTitle: v.optional(v.string()),
  variantPinned: v.optional(v.boolean()),
  /** NEO-939 — a wide run's pick; absent on a single-checklist run. */
  scope: v.optional(intakeScopeValidator),
  /** NEO-939 — the wide pick's title ("2024 Baseball", "Any sport"). */
  pickTitle: v.optional(v.string()),
  /** NEO-939 — the selector ids down to a picked row (none for "Any sport"). */
  pickPath: v.optional(pickPathValidator),
  defaults: v.optional(intakeDefaultsValidator),
  createdAt: v.number(),
  lastActivityAt: v.number(),
});

/** `reader` is shared across a list, so runs in one set read its rows once. */
async function summarize(ctx: QueryCtx, reader: CatalogReader, run: Doc<"intakeRuns">) {
  const home = await ctx.db.get(run.homeId);
  if (!home) return null;
  const variant = run.variantId ? await reader.row(run.variantId) : null;
  const variantTitle = run.variantId ? await rowTitle(reader, run.variantId) : undefined;
  const pickTitle = run.scope ? await scopeTitle(ctx, reader, run.scope) : undefined;
  return {
    ...(run.scope ? { scope: run.scope } : {}),
    ...(pickTitle !== undefined ? { pickTitle } : {}),
    ...(run.scope?.kind === "row" ? { pickPath: await pickPathOf(reader, run.scope.rowId) } : {}),
    _id: run._id,
    jobId: run.jobId,
    homeId: run.homeId,
    homeName: home.name,
    homeKind: home.kind,
    variantId: run.variantId,
    variantName: variant?.value,
    ...(variantTitle !== undefined ? { variantTitle } : {}),
    variantPinned: run.variantPinned,
    defaults: run.defaults,
    createdAt: run.createdAt,
    lastActivityAt: run.lastActivityAt,
  };
}

/** One run, for `?run=`. Null when it is not the caller's (or is gone). */
export const getIntakeRun = query({
  args: { runId: v.id("intakeRuns") },
  returns: v.union(runSummaryValidator, v.null()),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return null;
    const run = await ownedRun(ctx, args.runId, userId);
    return run ? await summarize(ctx, new CatalogReader(ctx), run) : null;
  },
});

/** The caller's recent runs, newest activity first. */
export const listMyIntakeRuns = query({
  args: {},
  returns: v.array(runSummaryValidator),
  handler: async (ctx) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return [];
    const runs = await ctx.db
      .query("intakeRuns")
      .withIndex("by_user_and_activity", (q) => q.eq("userId", userId))
      .order("desc")
      .take(MAX_RECENT_RUNS);
    const reader = new CatalogReader(ctx);
    const out = [];
    for (const run of runs) {
      const s = await summarize(ctx, reader, run);
      if (s) out.push(s);
    }
    return out;
  },
});

/**
 * NEO-795: a row the collector has not saved, set aside or picked by hand that
 * still names a card (the Matched and "Check this" bands alike). A set change
 * asks the collector what to do with these before it touches them.
 */
export function isOpenMatchedRow(
  row: Pick<Doc<"intakeMatches">, "cardId" | "savedAt" | "setAside" | "byUser">,
): boolean {
  return row.cardId !== undefined && row.savedAt === undefined && !row.setAside && !row.byUser;
}

/**
 * Pick or pin the run's variant, or (NEO-939) its wider `scope`: one of the
 * two. A pair with no match is matched again in it. NEO-795: a pair that
 * already names a card is asked about first. With open matched pairs and no
 * `matched` answer this writes nothing and returns `{ choose: n }`; "keep"
 * leaves those matches as they are (the new set applies to new scans), "again"
 * matches them in the new set too. Saved, set-aside and hand-picked pairs are
 * never re-matched either way. NEO-939: going from a wide pick to one
 * checklist, the Matched pairs not matched again drop the wide check's verdict,
 * so each is saved in bulk by its `band`. A kept Likely Base or Check this
 * keeps its `versionBand` and is in no bulk save.
 */
export const setIntakeRunVariant = mutation({
  args: {
    runId: v.id("intakeRuns"),
    variantId: v.optional(v.id("selectorOptions")),
    scope: v.optional(intakeScopeValidator),
    /** True for "these are all from <set>", chosen mid-run. */
    pinned: v.optional(v.boolean()),
    /** The collector's answer when the run has matched, unsaved pairs. */
    matched: v.optional(v.union(v.literal("keep"), v.literal("again"))),
  },
  returns: v.union(v.null(), v.object({ choose: v.number() })),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const pick = await resolveRunPick(ctx, args);
    const same = pick.scope ? sameScope(run.scope, pick.scope) : run.variantId === pick.variantId;
    if (same) {
      await ctx.db.patch(run._id, {
        variantPinned: args.pinned ? true : undefined,
        lastActivityAt: Date.now(),
      });
      await queueSync(ctx, run);
      return null;
    }
    const rows = await ctx.db
      .query("intakeMatches")
      .withIndex("by_run", (q) => q.eq("runId", run._id))
      .collect();
    const open = rows.filter(isOpenMatchedRow).length;
    if (open > 0 && args.matched === undefined) return { choose: open };

    const moved = { variantId: pick.variantId, scope: pick.scope };
    await ctx.db.patch(run._id, {
      ...moved,
      variantPinned: args.pinned ? true : undefined,
      lastActivityAt: Date.now(),
      // NEO-939: a narrowed run's rows may still carry the wide check's notes, which
      // the sync and a bring-back clear by this.
      ...(run.scope !== undefined ? { wasWide: true } : {}),
    });
    // NEO-939: whether a wide pick is on either side, so checks must be redone.
    const wide = run.scope !== undefined || pick.scope !== undefined;
    // Into one checklist from a wide pick: what is kept drops the wide verdict.
    const narrowed = wide && pick.variantId !== undefined;
    // The variant is not part of a row's readKey (NEO-795), so clear the keys of
    // the rows that match again: every unmatched one, and the matched ones too
    // when the collector asked for it. Clearing makes the sync match them afresh.
    for (const row of rows) {
      if (row.savedAt !== undefined) continue;
      const redo = !row.setAside && !row.byUser && (row.cardId === undefined || args.matched === "again");
      if (!redo) {
        if (!wide) continue;
        // A set-aside pair is not matched again, so if brought back it is a kept one.
        // A kept Likely Base or Check this keeps its verdict: NB was not sure of it.
        const verdict =
          narrowed &&
          row.versionBand !== "likelyBase" &&
          row.versionBand !== "checkThis" &&
          [row.versionBand, row.versionReason, row.decidedBy, row.groupKey].some((x) => x !== undefined);
        // A pair's own "Look in all" goes with the old pick, and a match kept
        // into a wide run is not checked again for it.
        const keptForWide = pick.scope !== undefined && !row.byUser && !row.setAside;
        const looked = row.scope !== undefined && !row.setAside;
        if (keptForWide || looked || verdict) {
          await ctx.db.patch(row._id, {
            ...(looked || keptForWide ? { scope: undefined } : {}),
            ...(keptForWide ? { checkState: "done" as const } : {}),
            ...(verdict
              ? { versionBand: undefined, versionReason: undefined, decidedBy: undefined, groupKey: undefined }
              : {}),
          });
        }
        continue;
      }
      if (!wide) {
        await ctx.db.patch(row._id, { readKey: editMarkOf(row.readKey) });
        continue;
      }
      // One write a row: the queue reads the stored read again and clears the
      // rest of what the old pick's check weighed.
      await ctx.db.patch(row._id, {
        ...WITHDRAWN_CHECK,
        scope: undefined,
        ...(pick.scope ? noCardFields(row) : { readKey: editMarkOf(row.readKey) }),
      });
    }
    await queueSync(ctx, { ...run, ...moved });
    return null;
  },
});

/** Replace the run's batch defaults. */
export const setIntakeRunDefaults = mutation({
  args: { runId: v.id("intakeRuns"), defaults: intakeDefaultsValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const defaults = cleanDefaults(args.defaults);
    await ctx.db.patch(run._id, {
      defaults,
      lastActivityAt: Date.now(),
    });
    // NEO-1098: a new condition reads its own prices. Only schedules.
    await schedulePriceReadsOnDefaults(ctx, run, defaults);
    return null;
  },
});

/**
 * Move a run to another binder or box the caller owns, on the same side (a
 * binder run stays among binders, a box run among boxes). Cards already saved
 * stay where they went; the next save files into the new home.
 */
export const setIntakeRunHome = mutation({
  args: { runId: v.id("intakeRuns"), homeId: v.id("collectionContainers") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const home = await ctx.db.get(args.homeId);
    if (!home || home.ownerId !== run.userId) throw new Error("Binder or box not found");
    const current = await ctx.db.get(run.homeId);
    // A run whose home is gone has no side left to keep; it is closed, not moved.
    if (!current) throw new Error("This run's binder or box is gone; start a new run");
    if (current.kind !== home.kind) {
      throw new Error(current.kind === "box" ? "Pick a box for this run" : "Pick a binder for this run");
    }
    if (home._id !== run.homeId) {
      await ctx.db.patch(run._id, { homeId: home._id, lastActivityAt: Date.now() });
    }
    return null;
  },
});

// ---------------------------------------------------------------------------
// Public: matches
// ---------------------------------------------------------------------------

/** NEO-1073 — a tile's scans and what saving it would do. */
const tileValidator = v.object({
  /** Every scan in it, the lead (the earliest made) first. What a save of it sends. */
  pairIds: v.array(v.id("placeholderPairs")),
  /** Copies a save adds unless the collector changes the count: one a scan. */
  copies: v.number(),
  /** Saving would put two scans on one line: offer "Different Cards". */
  canSplit: v.boolean(),
  /** Saving would raise a line the run already saved. */
  raises: v.boolean(),
  /**
   * The one repeat still asked about (`intakeAsksRepeat`): "Second copy" or set
   * it aside. The save is refused until then.
   */
  asksRepeat: v.optional(v.boolean()),
  /** The least sure scan, whose band and reason the tile shows. */
  bandPairId: v.id("placeholderPairs"),
  /**
   * The price of the saved line a save would raise with no price typed, when it
   * has one: what the tile prefills and a typed price is compared with. Given
   * even while a scan's own price would take a new line instead.
   */
  linePriceCents: v.optional(v.number()),
});

const cardSummaryValidator = v.object({
  _id: v.id("cardChecklist"),
  cardNumber: v.string(),
  cardName: v.string(),
  variation: v.optional(v.string()),
});

/** What a match row says of itself, whichever way it is listed. */
const matchStateFields = {
  _id: v.id("intakeMatches"),
  pairId: v.id("placeholderPairs"),
  frontIndex: v.number(),
  backIndex: v.number(),
  cardId: v.optional(v.id("cardChecklist")),
  confidence: v.number(),
  band: intakeBandValidator,
  reason: intakeReasonValidator,
  byUser: v.optional(v.boolean()),
  /** NEO-1073 — "Different Cards" was pressed on the tile this scan was in. */
  repeatIsSecondCopy: v.optional(v.boolean()),
  /** NEO-382 — set aside ("Reject card"); not saved, not counted. */
  setAside: v.optional(v.boolean()),
  /** NEO-382 — saved: the line and how many copies went on it. */
  savedCopyId: v.optional(v.id("collectionCopies")),
  savedQuantity: v.optional(v.number()),
  savedAt: v.optional(v.number()),
  /** NEO-427 — the pair's scans on their way onto the saved line, and why they failed. */
  photos: v.optional(intakePhotosValidator),
  photoFailure: v.optional(intakePhotoFailureValidator),
  /** True while Try again can still help a failed row. */
  photoCanRetry: v.optional(v.boolean()),
  /** NEO-481 — this tile's own price (box runs), cents; absent = the run's default. */
  minPriceCents: v.optional(v.number()),
  /**
   * NEO-925 — saved into a binder other than the run's home (a "Fits" tap):
   * that binder's id and name. Absent for a save into the run's home, and
   * the name absent too once that binder is deleted.
   */
  savedHomeId: v.optional(v.id("collectionContainers")),
  savedHomeName: v.optional(v.string()),
  /**
   * NEO-974 — a "Fits" save of more than one copy: `savedCopyId` and
   * `savedQuantity` are the one copy in that binder, and these the line with
   * the rest in the run's home, and that home's name (absent once deleted).
   * All three absent on every other save.
   */
  savedRestCopyId: v.optional(v.id("collectionCopies")),
  savedRestQuantity: v.optional(v.number()),
  savedRestHomeName: v.optional(v.string()),
  /**
   * NEO-974 — a split save only: the one line the saved tile shows, opens and
   * edits the photos of. The run home's line while it stands (it is the one
   * that lists for sale), else the binder's.
   */
  savedPhotoCopyId: v.optional(v.id("collectionCopies")),
  /** NEO-974 — a failed split row: the line still short of a photo. */
  photoAskCopyId: v.optional(v.id("collectionCopies")),
  /** NEO-939 — the serial number the save puts on the copy; "" once cleared. */
  serialNumber: v.optional(v.string()),
  /** NEO-939 — "pending" while the pair is being read or checked, or waiting to be. */
  checkState: v.optional(intakeCheckStateValidator),
  /** NEO-939 — a wide run's answer, why, and what settled it. */
  versionBand: v.optional(intakeVersionBandValidator),
  versionReason: v.optional(intakeVersionReasonValidator),
  decidedBy: v.optional(intakeDecidedByValidator),
  /** NEO-939 — Check this pairs with one set and version list share it. */
  groupKey: v.optional(v.string()),
  /**
   * NEO-939 — which bulk save takes this pair (`intakeBulkGroup`). NEO-1073:
   * on a tile's lead row, set only when every scan of the tile has the same
   * one; never set on its other scans.
   */
  bulkGroup: v.optional(v.union(v.literal("matched"), v.literal("likelyBase"))),
  /**
   * NEO-1073 — on the lead row of each tile (`intakeTiles`), a tile of one scan
   * included. An open row with a card and no `tile` is in another row's
   * `tile.pairIds` and is not shown on its own.
   */
  tile: v.optional(tileValidator),
  /**
   * NEO-939 — whether to offer Try again (`retryIntakeMatchCheck`): a wide
   * run's pair whose check failed, was capped or couldn't finish its lookup,
   * with a try left.
   */
  canRetry: v.boolean(),
  /**
   * NEO-939, wide runs — where "Look in all" would look for a pair whose card
   * was not found. `anySport` is always false: it stops at the sport.
   */
  lookWider: v.optional(v.object({ title: v.string(), anySport: v.boolean() })),
};

const matchRowValidator = v.object({
  ...matchStateFields,
  candidates: v.array(cardSummaryValidator),
  variations: v.array(cardSummaryValidator),
  /** The proposed card, whatever list it came from. */
  card: v.union(cardSummaryValidator, v.null()),
  /** Copies of the proposed card already in the run's home ("You have N here"). */
  haveHere: v.number(),
  /** NEO-939, wide runs — the proposed card's checklist and its title. */
  checklistId: v.optional(v.id("selectorOptions")),
  cardTitle: v.optional(v.string()),
  /** NEO-1098 — the proposed card, or its checklist, has a print run (`asksForSerial`). */
  hasPrintRun: v.boolean(),
  /** NEO-1087 — the line to copy to search for the proposed card's comps. */
  compsLine: v.optional(v.string()),
  /** NEO-1098 — the sold-listings search for `compsLine`; absent when it is empty. */
  soldSearchUrl: v.optional(v.string()),
});

/**
 * NEO-974 — the copy lines a saved pair made, each with the sides its scans have
 * landed on: the line `savedCopyId` names and, for a split "Fits" save, the run
 * home's line.
 */
function savedLines(
  row: Doc<"intakeMatches">,
): Array<{ copyId: Id<"collectionCopies">; photoSidesAttached?: Array<"front" | "back"> }> {
  if (!row.savedCopyId) return [];
  return [
    { copyId: row.savedCopyId, photoSidesAttached: row.photoSidesAttached },
    ...(row.savedRestCopyId
      ? [{ copyId: row.savedRestCopyId, photoSidesAttached: row.savedRestPhotoSides }]
      : []),
  ];
}

/** NEO-974 — the saved lines still in the collection, with their copies. */
async function standingLines(ctx: Pick<QueryCtx, "db">, row: Doc<"intakeMatches">) {
  const lines = [];
  for (const line of savedLines(row)) {
    const copy = await ctx.db.get(line.copyId);
    if (copy) lines.push({ ...line, copy });
  }
  return lines;
}

/**
 * A row's photo state as its tile should say it. A failed attach stops asking
 * once there is nothing left to ask for: the copy left the collection (plain
 * Saved), or the collector made it up by hand (attached). With no Try again
 * left the tile asks for a photo, so any photo answers it; Try again asks for
 * both sides, and a side a scan landed on counts even if the collector has
 * since taken it off. NEO-974: a split save asks this of each line still in the
 * collection, and names one still short. Reads only for failed rows.
 */
async function photoStateOf(
  ctx: QueryCtx,
  row: Doc<"intakeMatches">,
): Promise<
  Pick<Doc<"intakeMatches">, "photos" | "photoFailure"> & {
    photoCanRetry?: boolean;
    photoAskCopyId?: Id<"collectionCopies">;
  }
> {
  const { photos, photoFailure } = row;
  if (photos !== "failed" || !row.savedCopyId) return { photos, photoFailure };
  const lines = await standingLines(ctx, row);
  if (lines.length === 0) return {};
  const canRetry = canRetryIntakePhotos(row);
  for (const line of lines) {
    const { front, back } = await photoUrlsOf(ctx, line.copy);
    const landed = (side: "front" | "back") => line.photoSidesAttached?.includes(side);
    const madeUp = canRetry ? (front || landed("front")) && (back || landed("back")) : front || back;
    if (!madeUp) {
      return {
        photos,
        photoFailure,
        photoCanRetry: canRetry,
        ...(row.savedRestCopyId ? { photoAskCopyId: line.copyId } : {}),
      };
    }
  }
  return { photos: "attached" };
}

/** The run's match rows in scan order. */
async function runMatchRows(ctx: QueryCtx, runId: Id<"intakeRuns">): Promise<Doc<"intakeMatches">[]> {
  const rows = await ctx.db
    .query("intakeMatches")
    .withIndex("by_run", (q) => q.eq("runId", runId))
    .collect();
  return rows.sort((a, b) => a.frontIndex - b.frontIndex);
}

/**
 * NEO-1073 — the collector's own price for a tile: its first scan's that has
 * one, in the order the rows were made. `rows` are in that order.
 */
function tileOwnPrice(rows: ReadonlyArray<Pick<Doc<"intakeMatches">, "minPriceCents">>): number | undefined {
  return rows.find((row) => row.minPriceCents !== undefined)?.minPriceCents;
}

/** What one line of an intake save is made of, before it is checked (`cleanDetails`). */
function intakeCopyDetails(
  run: Doc<"intakeRuns">,
  home: Pick<Doc<"collectionContainers">, "kind"> | null,
  line: {
    homeId: Id<"collectionContainers">;
    quantity: number;
    rowPriceCents?: number;
    overrides?: Partial<NonNullable<Doc<"intakeRuns">["defaults"]>>;
    serialNumber?: string;
  },
) {
  // A tile's own price is a box run's only: a binder holds no cards for sale,
  // so a row price left on a binder run's tile (one moved, or written before
  // the run moved) is never applied.
  const inBox = line.homeId === run.homeId && home?.kind === "box";
  const rowPrice = line.rowPriceCents !== undefined && inBox ? { minPriceCents: line.rowPriceCents } : {};
  const d = cleanDefaults({ ...run.defaults, ...rowPrice, ...line.overrides }) ?? {};
  // NEO-925, NEO-931: into a binder (the run's own or another), no price applies at all.
  if (!inBox) delete d.minPriceCents;
  return {
    quantity: line.quantity,
    condition: d.condition,
    grading: d.grading,
    costCents: d.costCents,
    acquiredOn: d.acquiredOn,
    location: d.location,
    notes: d.notes,
    serialNumber: line.serialNumber,
    ...(d.minPriceCents !== undefined ? { minPriceCents: d.minPriceCents } : {}),
    homeId: line.homeId,
  };
}

/**
 * NEO-1073 — the line a save of one tile would raise, or null for a new line.
 * The one check behind a tile's `canSplit` and `linePriceCents`, the price it
 * prefills, and the save itself.
 *
 * It is the newest line the run saved of this card that stands in the run's
 * home (a split "Fits" save's line is its home one), and only if a copy saved
 * now would fold into it (`foldsInto`), photos and pocket aside. With no price
 * of the collector's own, a box run takes the line's. A tile "Different Cards"
 * was pressed on raises nothing, and neither does a numbered card or a raw 1 of
 * 1. A line that `adding` more copies would take past `MAX_COPY_QUANTITY` is
 * left alone.
 *
 * `members` are the tile's scans in the order they were made; `cardRows` every
 * row of the run naming their card.
 */
export async function intakeRaiseTarget(
  ctx: Pick<QueryCtx, "db">,
  run: Doc<"intakeRuns">,
  tile: {
    home: Doc<"collectionContainers"> | null;
    defaultCondition: Awaited<ReturnType<typeof defaultConditionOf>>;
    members: ReadonlyArray<Doc<"intakeMatches">>;
    cardRows: ReadonlyArray<Doc<"intakeMatches">>;
    /** The copies the save would add. */
    adding: number;
    serialNumber?: string;
    overrides?: Partial<NonNullable<Doc<"intakeRuns">["defaults"]>>;
  },
): Promise<{ row: Doc<"intakeMatches">; copy: Doc<"collectionCopies">; minPriceCents: number | undefined } | null> {
  const { home, members } = tile;
  const cardId = members[0]?.cardId;
  if (!cardId || !home || members.some((row) => row.repeatIsSecondCopy)) return null;
  // One of a kind: no line it could go on, so none is read.
  if (tile.serialNumber?.trim()) return null;
  const saved = tile.cardRows
    .filter((row) => row.savedAt !== undefined && row.savedCopyId !== undefined)
    .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
  for (const row of saved) {
    const copy = await ctx.db.get((row.savedRestCopyId ?? row.savedCopyId)!);
    // Moved, gone or made another card's: not a line of this card in this home.
    if (!copy || copy.ownerId !== run.userId || copy.homeId !== run.homeId || copy.cardId !== cardId) continue;
    const rowPriceCents = tileOwnPrice(members);
    let next;
    try {
      next = cleanDetails(
        intakeCopyDetails(run, home, {
          homeId: run.homeId,
          quantity: 1,
          rowPriceCents,
          overrides: tile.overrides,
          serialNumber: tile.serialNumber,
        }),
        tile.defaultCondition,
      );
    } catch (e) {
      // Details no save would take: the save says why.
      if (e instanceof ConvexError) return null;
      throw e;
    }
    if (next.grading === undefined && (await ctx.db.get(cardId))?.printRun === 1) return null;
    const ownPrice = tile.overrides?.minPriceCents ?? rowPriceCents;
    const minPriceCents =
      home.kind === "box" && ownPrice === undefined && copy.minPriceCents !== undefined
        ? copy.minPriceCents
        : next.minPriceCents;
    const fits = foldsInto(
      { ...detailsOf(copy), slot: undefined },
      { ...next, minPriceCents, homeId: run.homeId, slot: undefined },
    );
    return fits && copy.quantity + tile.adding <= MAX_COPY_QUANTITY ? { row, copy, minPriceCents } : null;
  }
  return null;
}

/** A tile's scans as if none had a price of its own: what its line's price is asked with. */
const unpriced = (members: ReadonlyArray<Doc<"intakeMatches">>) =>
  members.map((member) => ({ ...member, minPriceCents: undefined }));

/**
 * NEO-1073 — `tile` and `bulkGroup` for each row that is in a tile, by pair id;
 * a tile's other scans map to neither. Reads a card only when it could change
 * the answer: two or more open scans of it, or a line of it to raise.
 */
async function intakeTileFields(
  ctx: QueryCtx,
  run: Doc<"intakeRuns">,
  rows: ReadonlyArray<Doc<"intakeMatches">>,
) {
  const wide = run.variantId === undefined && run.scope !== undefined;
  const open = new Map<Id<"cardChecklist">, number>();
  const byCard = new Map<Id<"cardChecklist">, Doc<"intakeMatches">[]>();
  for (const row of rows) {
    if (!row.cardId) continue;
    const group = byCard.get(row.cardId);
    if (group) group.push(row);
    else byCard.set(row.cardId, [row]);
    if (row.savedAt === undefined && !row.setAside) open.set(row.cardId, (open.get(row.cardId) ?? 0) + 1);
  }
  /** Raw 1 of 1s scanned more than once: a tile a scan, and asked about. */
  const ownLine = new Set<Id<"cardChecklist">>();
  if (run.defaults?.grading === undefined) {
    for (const cardId of open.keys()) {
      const scans = byCard.get(cardId)!.filter((row) => !row.setAside).length;
      if (scans > 1 && (await ctx.db.get(cardId))?.printRun === 1) ownLine.add(cardId);
    }
  }
  const savedOwns = intakeSavedPairOwns(run);

  const fields = new Map<
    Id<"placeholderPairs">,
    { tile?: Infer<typeof tileValidator>; bulkGroup?: "matched" | "likelyBase" }
  >();
  const tiles = intakeTiles(rows, { wide, ownLine: (cardId) => ownLine.has(cardId) });
  if (tiles.length === 0) return fields;
  const home = await ctx.db.get(run.homeId);
  const defaultCondition = await defaultConditionOf(ctx, run.userId);
  for (const members of tiles) {
    const [lead, ...others] = members;
    const target = {
      home,
      defaultCondition,
      members,
      cardRows: byCard.get(lead.cardId!) ?? [],
      adding: members.length,
      serialNumber: lead.serialNumber,
    };
    const raise = await intakeRaiseTarget(ctx, run, target);
    // A typed price of its own can't hide the line's: clearing it goes back there.
    const line =
      tileOwnPrice(members) === undefined
        ? raise
        : await intakeRaiseTarget(ctx, run, { ...target, members: unpriced(members) });
    const groups = members.map((row) =>
      intakeBulkGroup({ ...row, checkState: intakeShownCheckState(row, wide) }, run.variantId !== undefined),
    );
    // A scan asked about is always a tile of its own (numbered, or a 1 of 1).
    const asksRepeat =
      members.length === 1 &&
      intakeAsksRepeat(lead, target.cardRows, { oneOfOne: ownLine.has(lead.cardId!), savedOwns });
    const bulkGroup =
      !asksRepeat && groups.every((group) => group === groups[0]) ? (groups[0] ?? undefined) : undefined;
    fields.set(lead.pairId, {
      tile: {
        pairIds: members.map((row) => row.pairId),
        copies: members.length,
        canSplit: members.length > 1 || raise !== null,
        raises: raise !== null,
        ...(asksRepeat ? { asksRepeat } : {}),
        bandPairId: intakeLeastSure([lead, ...others]).pairId,
        ...(line?.copy.minPriceCents !== undefined ? { linePriceCents: line.copy.minPriceCents } : {}),
      },
      bulkGroup,
    });
    for (const row of others) fields.set(row.pairId, {});
  }
  return fields;
}

/** `matchStateFields` for each row of one run. `tiles` is `intakeTileFields` of its rows. */
function matchStateReader(
  ctx: QueryCtx,
  run: Doc<"intakeRuns">,
  tiles: Awaited<ReturnType<typeof intakeTileFields>>,
) {
  const wideRun = run.variantId === undefined && run.scope !== undefined;
  const reader = new CatalogReader(ctx);
  const wider = new Map<string, Awaited<ReturnType<typeof widerThan>>>();
  const lookWiderOf = async (row: Doc<"intakeMatches">) => {
    if (!wideRun || row.savedAt !== undefined || row.setAside || row.byUser) return {};
    const scope = row.scope ?? run.scope;
    if (!scope || row.versionReason !== "notFound") return {};
    const key = scope.kind === "any" ? "any" : scope.rowId;
    if (!wider.has(key)) wider.set(key, await widerThan(reader, scope, row.versionReason));
    const next = wider.get(key);
    return next ? { lookWider: { title: next.title, anySport: false } } : {};
  };
  const homeNames = new Map<string, string | null>();
  const savedHomeName = async (id: Id<"collectionContainers">) => {
    if (!homeNames.has(id)) homeNames.set(id, (await ctx.db.get(id))?.name ?? null);
    return homeNames.get(id) ?? undefined;
  };
  return async (row: Doc<"intakeMatches">) => {
    const checkState = intakeShownCheckState(row, wideRun);
    return {
      _id: row._id,
      pairId: row.pairId,
      frontIndex: row.frontIndex,
      backIndex: row.backIndex,
      cardId: row.cardId,
      confidence: row.confidence,
      band: row.band,
      reason: row.reason,
      byUser: row.byUser,
      repeatIsSecondCopy: row.repeatIsSecondCopy,
      setAside: row.setAside,
      savedCopyId: row.savedCopyId,
      savedQuantity: row.savedQuantity,
      savedAt: row.savedAt,
      ...(await photoStateOf(ctx, row)),
      minPriceCents: row.minPriceCents,
      ...(row.savedHomeId
        ? { savedHomeId: row.savedHomeId, savedHomeName: await savedHomeName(row.savedHomeId) }
        : {}),
      ...(row.savedRestCopyId
        ? {
            savedRestCopyId: row.savedRestCopyId,
            savedRestQuantity: row.savedRestQuantity,
            savedRestHomeName: row.savedRestHomeId ? await savedHomeName(row.savedRestHomeId) : undefined,
            savedPhotoCopyId: (await ctx.db.get(row.savedRestCopyId)) ? row.savedRestCopyId : row.savedCopyId,
          }
        : {}),
      serialNumber: row.serialNumber,
      checkState,
      versionBand: row.versionBand,
      versionReason: row.versionReason,
      decidedBy: row.decidedBy,
      groupKey: row.groupKey,
      // A row in no tile (no card, saved, set aside or being checked) is in no bulk save.
      ...tiles.get(row.pairId),
      // A single checklist's failed read only leaves the serial box empty.
      canRetry: wideRun && intakeRetryRefusal(run, row) === null,
      ...(await lookWiderOf(row)),
    };
  };
}

/**
 * NEO-1098 — the card has a print run: the one a new card would be born with
 * (`bornCardPrintRun`: its own, else its checklist's default), or the one its
 * checklist shows (NEO-616, `selectorOptions.printRun`).
 */
async function hasPrintRun(reader: CatalogReader, card: Doc<"cardChecklist">): Promise<boolean> {
  const at = await reader.row(card.selectorOptionId);
  return (
    validPrintRun(bornCardPrintRun(card.printRun, at?.features)) !== undefined ||
    validPrintRun(at?.printRun) !== undefined
  );
}

function cardSummaryOf(c: Doc<"cardChecklist">) {
  return { _id: c._id, cardNumber: c.cardNumber, cardName: c.cardName, variation: c.cardVariation };
}

/** Copies of a card the collector has in one home. */
async function copiesInHome(
  ctx: QueryCtx,
  userId: string,
  homeId: Id<"collectionContainers">,
  cardId: Id<"cardChecklist">,
): Promise<number> {
  const copies = await ctx.db
    .query("collectionCopies")
    .withIndex("by_owner_and_card", (q) => q.eq("ownerId", userId).eq("cardId", cardId))
    .collect();
  return copies.filter((c) => c.homeId === homeId).reduce((sum, c) => sum + c.quantity, 0);
}

/**
 * The run's matches, in scan order, with the cards they name. Empty when the
 * run is not the caller's. For a single-checklist run; a wide run of many sets
 * reads `listIntakeMatchRows` and `intakeMatchCards` instead, as this one
 * would not stay inside a query's limits.
 */
export const listIntakeMatches = query({
  args: { runId: v.id("intakeRuns") },
  returns: v.array(matchRowValidator),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return [];
    const run = await ownedRun(ctx, args.runId, userId);
    if (!run) return [];
    const rows = await runMatchRows(ctx, run._id);

    const cardCache = new Map<string, Doc<"cardChecklist"> | null>();
    const cardDoc = async (id: Id<"cardChecklist">) => {
      if (!cardCache.has(id)) cardCache.set(id, await ctx.db.get(id));
      return cardCache.get(id) ?? null;
    };
    const card = async (id: Id<"cardChecklist">) => {
      const c = await cardDoc(id);
      return c ? cardSummaryOf(c) : null;
    };
    // NEO-939: titles, for a wide run only.
    const wideRun = run.variantId === undefined && run.scope !== undefined;
    const reader = new CatalogReader(ctx);
    const titles = new Map<Id<"selectorOptions">, string | undefined>();
    const titleOf = async (rowId: Id<"selectorOptions">) => {
      if (!titles.has(rowId)) titles.set(rowId, await rowTitle(reader, rowId));
      return titles.get(rowId);
    };
    const wideFields = async (row: Doc<"intakeMatches">) => {
      if (!wideRun) return {};
      const checklistId = row.cardId ? (await cardDoc(row.cardId))?.selectorOptionId : undefined;
      const cardTitle = checklistId ? await titleOf(checklistId) : undefined;
      return {
        ...(checklistId ? { checklistId } : {}),
        ...(cardTitle !== undefined ? { cardTitle } : {}),
      };
    };
    const compsLine = compsLineReader(reader);
    const compsFields = async (row: Doc<"intakeMatches">) => {
      const c = row.cardId ? await cardDoc(row.cardId) : null;
      return c ? compsFieldsOf(await compsLine(c)) : {};
    };
    const printRunOf = async (row: Doc<"intakeMatches">) => {
      const c = row.cardId ? await cardDoc(row.cardId) : null;
      return c ? await hasPrintRun(reader, c) : false;
    };
    const many = async (ids: Id<"cardChecklist">[]) => {
      const out = [];
      for (const id of ids) {
        const c = await card(id);
        if (c) out.push(c);
      }
      return out;
    };
    const haveCache = new Map<string, number>();
    const haveHere = async (cardId: Id<"cardChecklist">) => {
      const hit = haveCache.get(cardId);
      if (hit !== undefined) return hit;
      const n = await copiesInHome(ctx, userId, run.homeId, cardId);
      haveCache.set(cardId, n);
      return n;
    };

    const stateOf = matchStateReader(ctx, run, await intakeTileFields(ctx, run, rows));
    const out = [];
    for (const row of rows) {
      out.push({
        ...(await stateOf(row)),
        candidates: await many(row.candidates),
        variations: await many(row.variations),
        card: row.cardId ? await card(row.cardId) : null,
        haveHere: row.cardId ? await haveHere(row.cardId) : 0,
        ...(await wideFields(row)),
        ...(await compsFields(row)),
        hasPrintRun: await printRunOf(row),
      });
    }
    return out;
  },
});

/**
 * NEO-939 — the run's matches, in scan order, naming their cards by id only:
 * what a screen subscribes to on a wide run. `intakeMatchCards` describes the
 * ids. Empty when the run is not the caller's. NEO-1073: for `tile` it does
 * open a card, and its saved lines, where they can change the answer
 * (`intakeTileFields`).
 */
export const listIntakeMatchRows = query({
  args: { runId: v.id("intakeRuns") },
  returns: v.array(
    v.object({
      ...matchStateFields,
      candidateIds: v.array(v.id("cardChecklist")),
      variationIds: v.array(v.id("cardChecklist")),
    }),
  ),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return [];
    const run = await ownedRun(ctx, args.runId, userId);
    if (!run) return [];
    const rows = await runMatchRows(ctx, run._id);
    const stateOf = matchStateReader(ctx, run, await intakeTileFields(ctx, run, rows));
    const out = [];
    for (const row of rows) {
      out.push({
        ...(await stateOf(row)),
        candidateIds: row.candidates,
        variationIds: row.variations,
      });
    }
    return out;
  },
});

/**
 * NEO-939 — the cards a run's rows name: each one's number and name, its
 * checklist and title, and how many of it the caller has in `homeId` (the
 * run's home). Takes ids and not the run, so a new scan or a check reads none
 * of it again. A card that is gone is left out; signed out gets nothing.
 */
export const intakeMatchCards = query({
  args: { homeId: v.id("collectionContainers"), cardIds: v.array(v.id("cardChecklist")) },
  returns: v.array(
    v.object({
      ...cardSummaryValidator.fields,
      checklistId: v.id("selectorOptions"),
      title: v.optional(v.string()),
      /** NEO-1087 — the line to copy to search for the card's comps. */
      compsLine: v.string(),
      /** NEO-1098 — the sold-listings search for `compsLine`; absent when it is empty. */
      soldSearchUrl: v.optional(v.string()),
      /** NEO-1098 — the card, or its checklist, has a print run (`asksForSerial`). */
      hasPrintRun: v.boolean(),
      haveHere: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return [];
    if (args.cardIds.length > INTAKE_MATCH_CARDS_MAX) {
      refuse(COLLECTION_ERRORS.limit, `Ask for at most ${INTAKE_MATCH_CARDS_MAX} cards at once.`);
    }
    const reader = new CatalogReader(ctx);
    const titles = new Map<Id<"selectorOptions">, string | undefined>();
    const compsLine = compsLineReader(reader);
    const out = [];
    for (const cardId of new Set(args.cardIds)) {
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      const checklistId = card.selectorOptionId;
      if (!titles.has(checklistId)) titles.set(checklistId, await rowTitle(reader, checklistId));
      const title = titles.get(checklistId);
      out.push({
        ...cardSummaryOf(card),
        checklistId,
        ...(title !== undefined ? { title } : {}),
        ...compsFieldsOf(await compsLine(card)),
        hasPrintRun: await hasPrintRun(reader, card),
        // Only the caller's own copies are counted, whatever home is named.
        haveHere: await copiesInHome(ctx, userId, args.homeId, cardId),
      });
    }
    return out;
  },
});

/**
 * NEO-1073 — the scans one write of a tile acts on: `pairIds`, or `pairId`
 * alone. Several must be distinct, hold `pairId` and all still name its card in
 * this run, so a tile whose scans have changed is refused whole. `members` are
 * in the order their rows were made; `cardRows` is every row of the run naming
 * the card.
 */
async function requireTileRows(
  ctx: QueryCtx,
  run: Doc<"intakeRuns">,
  pairId: Id<"placeholderPairs">,
  pairIds: Id<"placeholderPairs">[] | undefined,
) {
  const lead = await requireRunRow(ctx, run, pairId);
  const ids = pairIds ?? [pairId];
  if (ids.length > INTAKE_TILE_MAX) {
    refuse(COLLECTION_ERRORS.limit, `That's more than ${INTAKE_TILE_MAX} scans at once.`);
  }
  const wanted = new Set(ids);
  if (wanted.size !== ids.length || !wanted.has(pairId)) refuse(COLLECTION_ERRORS.invalid, TILE_CHANGED);
  const cardId = lead.cardId;
  const cardRows = cardId
    ? await ctx.db
        .query("intakeMatches")
        .withIndex("by_run_and_card", (q) => q.eq("runId", run._id).eq("cardId", cardId))
        .collect()
    : [];
  const members = wanted.size === 1 ? [lead] : cardRows.filter((row) => wanted.has(row.pairId));
  if (members.length !== wanted.size) refuse(COLLECTION_ERRORS.invalid, TILE_CHANGED);
  return { lead, members, cardRows };
}

/** NEO-1073 — a save of a repeat not answered yet (`intakeAsksRepeat`). */
const REPEAT_UNANSWERED = "This card is already in this run. Say whether it's a second copy first.";

/** NEO-1073 — a tile's scans are no longer the ones the screen showed. */
const TILE_CHANGED = "Those scans got shuffled! Take another look and try again.";

/** NEO-939 — one usage event per band for the wide verdicts the collector acted on. */
async function tileVersionActedEvents(
  ctx: MutationCtx,
  ownerId: string,
  action: "kept" | "changed" | "set_aside",
  rows: ReadonlyArray<Doc<"intakeMatches">>,
): Promise<void> {
  for (const band of ["matched", "likelyBase", "checkThis"] as const) {
    const cards = rows.filter((row) => row.versionBand === band && !row.byUser).length;
    await intakeVersionActedEvent(ctx, ownerId, { action, band, cards });
  }
}

/**
 * The collector picks the card for a pair (a candidate, a variation, or one
 * found by search), or clears the pick with `cardId: null` so the matcher
 * answers again. A pick is never overwritten by a later sync. NEO-1073:
 * `pairIds` is every scan of the tile, all picked together.
 */
export const pickIntakeCard = mutation({
  args: {
    runId: v.id("intakeRuns"),
    pairId: v.id("placeholderPairs"),
    pairIds: v.optional(v.array(v.id("placeholderPairs"))),
    cardId: v.union(v.id("cardChecklist"), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const { members } = await requireTileRows(ctx, run, args.pairId, args.pairIds);
    if (members.some((row) => row.savedAt !== undefined)) throw new Error("That card is already saved");

    if (args.cardId === null) {
      for (const row of members) {
        // Clearing the readKey makes the next sync match it afresh. NEO-481: a
        // tile's price was for the card it named, so a clear drops it.
        // NEO-939: a wide pair is checked again instead, inside its scope.
        await ctx.db.patch(
          row._id,
          isWideCheck(run, row)
            ? { byUser: undefined, ...WITHDRAWN_CHECK, ...noCardFields(row), minPriceCents: undefined }
            : { byUser: undefined, readKey: editMarkOf(row.readKey), minPriceCents: undefined },
        );
      }
      await queueSync(ctx, run);
    } else {
      const card = await ctx.db.get(args.cardId);
      if (!card) throw new Error("Card not found");
      const variations = await variationIdsOf(ctx, card);
      for (const row of members) {
        await applyCollectorPick(ctx, row, card, variations);
        // NEO-939: a pick during a wide check drops the check. One checklist's
        // read carries on: it still fills the serial number.
        if (row.checkState === "pending" && isWideCheck(run, row)) {
          await ctx.db.patch(row._id, { checkState: undefined });
        }
      }
      // NEO-1098: a wide run's pick can name a checklist no verdict or match
      // sync has asked about. Only schedules.
      await schedulePriceRead(ctx, run, card.selectorOptionId);
      // NEO-939: the pick answers a wide pair's check: kept when it is the card
      // NB proposed, changed otherwise. Counted once, as the band goes with it.
      await tileVersionActedEvents(ctx, run.userId, "kept", members.filter((row) => row.cardId === card._id));
      await tileVersionActedEvents(ctx, run.userId, "changed", members.filter((row) => row.cardId !== card._id));
    }
    await touchRun(ctx, run);
    return null;
  },
});

/** A collector's own pick leaves no NB verdict on the row. */
const COLLECTOR_PICK = {
  confidence: 100,
  band: "matched" as const,
  reason: "byUser" as const,
  byUser: true,
  versionBand: undefined,
  versionReason: undefined,
  decidedBy: undefined,
  groupKey: undefined,
};

async function variationIdsOf(ctx: QueryCtx, card: Doc<"cardChecklist">): Promise<Id<"cardChecklist">[]> {
  const variations = await ctx.db
    .query("cardChecklist")
    .withIndex("by_variation_parent", (q) => q.eq("variationOfCardId", card._id))
    .take(50);
  return variations.map((c) => c._id);
}

/** Write the collector's pick of `card` on a row, with the card's variations. */
async function applyCollectorPick(
  ctx: MutationCtx,
  row: Doc<"intakeMatches">,
  card: Doc<"cardChecklist">,
  variations: Id<"cardChecklist">[],
): Promise<void> {
  await ctx.db.patch(row._id, {
    ...COLLECTOR_PICK,
    cardId: card._id,
    variations,
    // NEO-481, NEO-1073: a price set for one card never carries over to
    // another, and neither does "Different Cards".
    ...(row.cardId !== card._id ? { repeatIsSecondCopy: undefined, minPriceCents: undefined } : {}),
  });
}

/** NEO-939 — the check's answer taken back, so the pair can be checked again. */
const WITHDRAWN_CHECK = {
  checkState: undefined,
  versionBand: undefined,
  versionReason: undefined,
  decidedBy: undefined,
  groupKey: undefined,
};

/** NEO-939 — a wide pair with no card yet. A tile's price was its card's. */
function noCardFields(row: Doc<"intakeMatches">) {
  return {
    cardId: undefined,
    confidence: 0,
    band: "none" as const,
    reason: "noMatch" as const,
    candidates: [],
    variations: [],
    ...(row.cardId ? { repeatIsSecondCopy: undefined, minPriceCents: undefined } : {}),
  };
}

// ---------------------------------------------------------------------------
// Public: the collector's answers (NEO-382)
// ---------------------------------------------------------------------------

/** Cards the "Wrong card? Find it" search returns at most. */
const MAX_SEARCH_HITS = 8;
/** A ceiling on the cards one search reads; a variant's checklist is far smaller. */
export const MAX_SEARCH_SCAN = 5000;

/**
 * The cards of one checklist that `q` names: its number first, then the name
 * containing it, each in the order given. Blank `q` is every card. The one
 * in-checklist card search (the intake screen's, and NEO-946's Change version).
 */
export function searchChecklistCards<C extends Pick<Doc<"cardChecklist">, "cardNumber" | "cardName">>(
  cards: ReadonlyArray<C>,
  q: string,
): C[] {
  const needle = q.trim().slice(0, 100);
  const number = needle ? normalizeIntakeCardNumber(needle) : "";
  const words = needle.toLowerCase();
  const byNumber = [];
  const byName = [];
  for (const c of cards) {
    if (!needle || normalizeIntakeCardNumber(c.cardNumber) === number) byNumber.push(c);
    else if (c.cardName.toLowerCase().includes(words)) byName.push(c);
  }
  return [...byNumber, ...byName];
}

async function requireRunRow(
  ctx: QueryCtx,
  run: Doc<"intakeRuns">,
  pairId: Id<"placeholderPairs">,
): Promise<Doc<"intakeMatches">> {
  const row = await ctx.db
    .query("intakeMatches")
    .withIndex("by_pair", (q) => q.eq("pairId", pairId))
    .first();
  if (!row || row.runId !== run._id) throw new Error("Card not found in this run");
  return row;
}

/**
 * NEO-1073 — the line a saved row's copies are on, for a retry: its own, or
 * (saved at 0, on no line of its own) that of the row saved in the same write.
 */
function intakeSavedLine(
  row: Doc<"intakeMatches">,
  cardRows: ReadonlyArray<Doc<"intakeMatches">>,
): Id<"collectionCopies"> | undefined {
  if (row.savedCopyId) return row.savedCopyId;
  const lines = cardRows
    .filter((other) => other.savedCopyId !== undefined)
    .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
  const line = lines.find((other) => other.savedAt === row.savedAt) ?? lines[0];
  return line ? (line.savedRestCopyId ?? line.savedCopyId) : undefined;
}

/**
 * Save one reviewed tile: `quantity` new copies of its card go in the run's
 * home (NEO-974: or are split with another binder, below) with the run's
 * defaults, overridden by `details`.
 *
 * NEO-1073 — `pairIds` is every scan the tile showed (`pairId` alone when left
 * out), saved in this one write or not at all: a scan saved, set aside,
 * picked anew or split off ("Different Cards") since refuses the lot. `pairId` is the lead: its row holds the
 * line, the whole count and the photos. The others are saved at 0 with no line
 * of their own, and their scans go nowhere (one photo set, with a quantity).
 *
 * When the run already saved this card and the line still matches
 * (`intakeRaiseTarget`), the copies go on that line instead: the row that made
 * it counts them and moves to now, and every scan sent is saved at 0.
 * Otherwise they take a new line of their own (NEO-427: they are the copies in
 * these scans, so they never fold into an identical line). The lead's scans
 * follow in the background and the save never waits on them; a failed attach
 * leaves the saved copies as they are.
 *
 * Idempotent: a second save of saved scans (a double click, a retried request)
 * returns the first save's line and adds nothing.
 *
 * NEO-844, NEO-975: into a box, a copy goes in with a price of its own (the one
 * passed, the tile's first scan with one, the line's when it raises one, or the
 * Default Price for Run; zero is a price) or the common price for its set. With
 * neither it is refused with `COMMON_PRICE_NEEDED` (`listingGate.ts`, through
 * `addOne`), before anything is written. No save writes the common price. This
 * is the one save door: Enter, y, "Save", "Save this card" and "Save N
 * matched" all come here, one tile per call.
 *
 * NEO-925 — `homeId` files the card in another of the caller's binders (a
 * "Fits" tap on a smart binder) instead of the run's home: never a box, the
 * Want List or Up for Trade. A binder holds no cards for sale, so no price
 * goes on that copy (no tile price, no run Default Price for Run) and the common-price
 * gate never applies to it. NEO-931: the same holds for the run's own binder:
 * only a save into a box carries a price, whatever the run's defaults or
 * `details` say. The row remembers where the card went
 * (`savedHomeId`). The same `homeId` as the run's home is a plain save.
 *
 * NEO-974 — a "Fits" tap takes one copy only. With more than one to save, one
 * goes in that binder and the rest go in the run's home, as a plain save of
 * that many would put them (its own line, the run's defaults, and when it is a
 * box NEO-975's rule above: the price passed, the tile's or the run's Min
 * price, else the common price). The binder's
 * copy settings don't change this. Both happen or neither: a refused box part
 * throws, so nothing is written. `savedCopyId` is the binder's line and the
 * `savedRest` fields the run home's; the lead's scans go on both. A "Fits" save
 * never raises a line.
 *
 * NEO-939 — the copy's scans are the pair's two sides as they stand now,
 * swapped or not, whatever the sync has got to.
 *
 * NEO-1073 — a repeat still to be answered (`intakeAsksRepeat`: a serial number
 * an earlier scan of the card has too, sent or on the row, or a raw 1 of 1) is
 * refused.
 *
 * NEO-939 — a serial number (blank = none) goes on the copy. It is one of a
 * kind, so with one, one copy is saved, whatever `quantity` was sent, and it is
 * saved on its own: with several `pairIds` it is refused (NEO-1073).
 * Saving a wide run's "Check this" pair, or a Likely Base or Check this kept
 * into a single checklist, is the collector confirming NB's guess, so the row
 * is written as their pick.
 */
export const saveIntakeMatch = mutation({
  args: {
    runId: v.id("intakeRuns"),
    pairId: v.id("placeholderPairs"),
    pairIds: v.optional(v.array(v.id("placeholderPairs"))),
    quantity: v.number(),
    details: v.optional(intakeDefaultsValidator),
    /** NEO-939 — this card's serial number; left out, the row's own. */
    serialNumber: v.optional(v.string()),
    homeId: v.optional(v.id("collectionContainers")),
  },
  returns: v.object({ copyId: v.id("collectionCopies"), alreadySaved: v.boolean() }),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const tile = await requireTileRows(ctx, run, args.pairId, args.pairIds);
    const several = tile.members.length > 1;
    const saved = tile.members.filter((m) => m.savedAt !== undefined);
    if (saved.length === tile.members.length) {
      const copyId = intakeSavedLine(tile.lead, tile.cardRows);
      if (!copyId) throw new Error("That card is already saved");
      return { copyId, alreadySaved: true };
    }
    if (saved.length > 0) refuse(COLLECTION_ERRORS.invalid, TILE_CHANGED);
    // NEO-1073: no tile holds two scans marked "Different Cards", so a save
    // sending two is a screen from before the split. It would merge them.
    if (tile.members.filter((m) => m.repeatIsSecondCopy).length > 1) refuse(COLLECTION_ERRORS.invalid, TILE_CHANGED);
    if (tile.members.some((m) => m.setAside)) {
      if (several) refuse(COLLECTION_ERRORS.invalid, TILE_CHANGED);
      throw new Error("That card was set aside. Bring it back to save it.");
    }
    // NEO-939: the sides were swapped and the row hasn't taken them. Only a swap
    // rewrites a pair's indexes (`swapPairSides`), so these are the same two
    // photos, and each goes on the side of the copy the pair now says.
    let row = tile.lead;
    const members: Doc<"intakeMatches">[] = [];
    let leadMoved = false;
    for (let member of tile.members) {
      const pair = await ctx.db.get(member.pairId);
      if (!pair && several) refuse(COLLECTION_ERRORS.invalid, TILE_CHANGED);
      if (pair && sidesMoved(member, pair)) {
        const sides = { frontIndex: pair.frontIndex, backIndex: pair.backIndex };
        await ctx.db.patch(member._id, sides);
        member = { ...member, ...sides };
        if (member._id === row._id) leadMoved = true;
      }
      if (member._id === row._id) row = member;
      members.push(member);
    }
    // Its border was measured off the photo that is now the back, or off a
    // front edited since.
    const check = await pairCheckOf(ctx, row._id);
    if (check?.border) {
      const [front, back] = [await imagePlayers(ctx, run.jobId, row.frontIndex), await imagePlayers(ctx, run.jobId, row.backIndex)];
      const edited = editMark(front.editVersion, back.editVersion) !== editMarkOf(row.readKey);
      if (leadMoved || edited) await ctx.db.patch(check._id, { border: undefined });
    }
    if (!row.cardId) throw new Error("Pick the card first");
    const cardId = row.cardId;
    if (!Number.isInteger(args.quantity) || args.quantity < 1 || args.quantity > MAX_COPY_QUANTITY) {
      throw new Error(`Add between 1 and ${MAX_COPY_QUANTITY} copies`);
    }

    // NEO-925: another of the caller's own binders, checked before anything is written.
    let targetId = run.homeId;
    if (args.homeId !== undefined && args.homeId !== run.homeId) {
      const target = await ctx.db.get(args.homeId);
      if (!target || target.ownerId !== run.userId) {
        refuse(COLLECTION_ERRORS.notFound, "That binder isn't in your collection.");
      }
      if (target.kind !== "binder" || target.system === "want" || target.system === "trade") {
        refuse(COLLECTION_ERRORS.invalid, "A card can only be filed straight into one of your binders from here.");
      }
      targetId = target._id;
    }
    const elsewhere = targetId !== run.homeId;

    // NEO-939: a card with a serial number is one copy (`collection.cleanDetails`
    // refuses more), whichever client counted.
    const serialNumber = args.serialNumber ?? row.serialNumber;
    // NEO-1073: and one scan. A number read off another scan of the tile is that
    // scan's own, so the save would lose it.
    if (several && (serialNumber?.trim() || members.some((m) => m._id !== row._id && m.serialNumber?.trim()))) {
      refuse(COLLECTION_ERRORS.invalid, "A numbered card is one of a kind, so save it on its own.");
    }
    const quantity = serialNumber?.trim() ? 1 : args.quantity;
    // NEO-974: filed elsewhere, that binder takes one copy and the run's home the rest.
    const binderQuantity = elsewhere ? 1 : quantity;
    const restQuantity = quantity - binderQuantity;

    // A per-card field overrides the run's; one the card leaves out keeps it.
    // NEO-481: the price is, in order, the one passed in `details`, the
    // tile's own (`setIntakeMatchPrice`), then the Default Price for Run.
    const overrides = Object.fromEntries(
      Object.entries(args.details ?? {}).filter(([, value]) => value !== undefined),
    );
    // NEO-1073: the screen holds such a card; a number typed just now is caught here.
    const oneOfOne =
      (overrides.grading ?? run.defaults?.grading) === undefined && (await ctx.db.get(cardId))?.printRun === 1;
    const savedOwns = intakeSavedPairOwns(run);
    const unanswered = members.some((m) =>
      intakeAsksRepeat(m, tile.cardRows, {
        oneOfOne,
        savedOwns,
        serialNumber: m._id === row._id ? serialNumber : m.serialNumber,
      }),
    );
    if (unanswered) refuse(COLLECTION_ERRORS.invalid, REPEAT_UNANSWERED);

    const home = await ctx.db.get(run.homeId);
    const defaultCondition = await defaultConditionOf(ctx, run.userId);
    const gate = new ListingGate(ctx, run.userId);
    const rowPriceCents = tileOwnPrice(members);
    const detailsFor = (homeId: Id<"collectionContainers">, copies: number) =>
      intakeCopyDetails(run, home, { homeId, quantity: copies, rowPriceCents, overrides, serialNumber });
    // NEO-975: the copy's price (NEO-378's `minPriceCents`, the Default Price for Run
    // included) gets it into a box by itself. With none, `addOne` refuses a save
    // into a box with no common price for the card's variant, and the throw
    // undoes anything this save wrote before it (`listingGate.ts`).
    const addLine = (homeId: Id<"collectionContainers">, copies: number, minPriceCents?: number) =>
      addOne(
        ctx,
        run.userId,
        cardId,
        { ...detailsFor(homeId, copies), ...(minPriceCents !== undefined ? { minPriceCents } : {}) },
        defaultCondition,
        gate,
        { keepsOwnLine: true, ownPriceStands: true },
      );

    const now = Date.now();
    // What saving settles on every scan of the tile.
    const settled = (m: Doc<"intakeMatches">) => ({
      // NEO-939: the verdict is settled in this write, before the photos make
      // a reference of it. A saved pair's check is no longer wanted.
      ...(!m.byUser &&
      (m.versionBand === "checkThis" || (run.variantId !== undefined && m.versionBand !== undefined))
        ? COLLECTOR_PICK
        : {}),
      ...(m.checkState === "pending" ? { checkState: undefined } : {}),
      ...(m._id === row._id && args.serialNumber !== undefined
        ? { serialNumber: cleanSerial(args.serialNumber) }
        : {}),
    });
    const finish = async () => {
      await tileVersionActedEvents(ctx, run.userId, "kept", members);
      await touchRun(ctx, run);
    };

    const target = { home, defaultCondition, cardRows: tile.cardRows, serialNumber, overrides };
    const raise = elsewhere ? null : await intakeRaiseTarget(ctx, run, { ...target, members, adding: quantity });
    if (raise) {
      const { change } = await addOne(
        ctx,
        run.userId,
        cardId,
        {
          ...detailsFor(run.homeId, quantity),
          ...(raise.minPriceCents !== undefined ? { minPriceCents: raise.minPriceCents } : {}),
        },
        defaultCondition,
        gate,
        { ownPriceStands: true, raises: raise.copy._id },
      );
      await applyCopyChanges(ctx, run.userId, [change]);
      await cardAddedEvents(ctx, run.userId, [change], "intake");
      await ctx.db.patch(raise.row._id, {
        // NEO-974: a split save's line in the run's home is its "rest" one.
        ...(raise.row.savedRestCopyId
          ? { savedRestQuantity: (raise.row.savedRestQuantity ?? 0) + quantity }
          : { savedQuantity: (raise.row.savedQuantity ?? 0) + quantity }),
        savedAt: now,
      });
      for (const m of members) {
        await ctx.db.patch(m._id, { savedQuantity: 0, savedAt: now, ...settled(m) });
      }
      await finish();
      // No photo job is pending, so nothing else would make the settle check.
      await kickListingIfRunSettled(ctx, run);
      return { copyId: raise.copy._id, alreadySaved: false };
    }

    // NEO-1073: copies going on a new line in a box with no price of the card's
    // own take the line's price the tile showed: the rest of a Fits tap, and a
    // typed count too big for that line.
    const shown =
      home?.kind === "box" && (overrides.minPriceCents ?? rowPriceCents) === undefined
        ? await intakeRaiseTarget(ctx, run, { ...target, members: unpriced(members), adding: members.length })
        : null;
    const shownPrice = shown?.copy.minPriceCents;

    // NEO-974: a cert is one of a kind, and a split would hand it to two lines
    // that each pass on their own. The whole count is checked first, as one
    // line of it would be.
    if (restQuantity > 0) cleanDetails(detailsFor(targetId, quantity), defaultCondition);
    const { result, change } = await addLine(targetId, binderQuantity, elsewhere ? undefined : shownPrice);
    const rest = restQuantity > 0 ? await addLine(run.homeId, restQuantity, shownPrice) : null;
    const changes = rest ? [change, rest.change] : [change];
    await applyCopyChanges(ctx, run.userId, changes);
    await cardAddedEvents(ctx, run.userId, changes, "intake");

    for (const m of members) {
      if (m._id === row._id) continue;
      await ctx.db.patch(m._id, { savedQuantity: 0, savedAt: now, ...settled(m) });
    }
    await ctx.db.patch(row._id, {
      savedCopyId: result.copyId,
      savedQuantity: binderQuantity,
      savedAt: now,
      ...(elsewhere ? { savedHomeId: targetId } : {}),
      ...(rest
        ? {
            savedRestCopyId: rest.result.copyId,
            savedRestQuantity: restQuantity,
            savedRestHomeId: run.homeId,
          }
        : {}),
      photos: "pending",
      photoAttempt: 1,
      ...settled(row),
    });
    await finish();
    // The run can't settle on this save: its photos are pending. Their report
    // (`recordIntakePhotos`) makes the settle check.
    await queueIntakePhotoAttach(ctx, row._id, 1);
    return { copyId: result.copyId, alreadySaved: false };
  },
});

/**
 * NEO-1102 — a box run's saved lines that still have price stickers to print:
 * the copies the run put on each line less those printed. Three never count,
 * each judged live by where the line is now (`canCopyBeNewSticker`): one that
 * no longer exists, one not in one of the owner's boxes (the binder line of a
 * "Fits" save until it is moved into a box, or a line moved to a binder since),
 * and one `saleStickers.mint` would hold back as under the seller's minimum
 * price. Every other reason a sticker can't print leaves the line here, so the
 * print says it. `anyPrinted`: a sticker of this run has printed. Only
 * unprinted lines are read; a binder run has none to read.
 */
export async function stickersStillToPrint(
  ctx: QueryCtx,
  run: Doc<"intakeRuns">,
): Promise<{ anyPrinted: boolean; lines: { copyId: Id<"collectionCopies">; unprinted: number; saved: number }[] }> {
  const lines: { copyId: Id<"collectionCopies">; unprinted: number; saved: number }[] = [];
  let anyPrinted = false;
  const home = await ctx.db.get(run.homeId);
  if (home?.kind !== "box") return { anyPrinted, lines };
  const rows = await runMatchRows(ctx, run._id);
  const minimumCents = await stickerMinimumCents(ctx, run.userId);
  const memo = new StickerMemo();
  const add = async (copyId: Id<"collectionCopies">, saved: number, printed: number) => {
    const unprinted = saved - printed;
    if (unprinted <= 0) return;
    if (!(await canCopyBeNewSticker(ctx, run.userId, copyId, minimumCents, memo))) return;
    lines.push({ copyId, unprinted, saved });
  };
  for (const row of rows) {
    if ((row.savedPrintedQuantity ?? 0) > 0 || (row.savedRestPrintedQuantity ?? 0) > 0) anyPrinted = true;
    if (row.savedCopyId) await add(row.savedCopyId, row.savedQuantity ?? 1, row.savedPrintedQuantity ?? 0);
    if (row.savedRestCopyId) await add(row.savedRestCopyId, row.savedRestQuantity ?? 1, row.savedRestPrintedQuantity ?? 0);
  }
  return { anyPrinted, lines };
}

/** NEO-1102 — `stickersStillToPrint` for the caller's own run; nothing for anyone else's. */
export const listIntakeStickersToPrint = query({
  args: { runId: v.id("intakeRuns") },
  returns: v.object({
    anyPrinted: v.boolean(),
    lines: v.array(v.object({ copyId: v.id("collectionCopies"), unprinted: v.number(), saved: v.number() })),
  }),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    const run = userId ? await ownedRun(ctx, args.runId, userId) : null;
    if (!run) return { anyPrinted: false, lines: [] };
    return await stickersStillToPrint(ctx, run);
  },
});

/** NEO-1102 — the most lines one `recordIntakeStickerPrint` takes: what `saleStickers.mint` prints at once. */
export const INTAKE_STICKER_LINES_MAX = 200;

/**
 * NEO-1102 — price stickers of this run's saved lines went to the printer.
 * `printed` is how many the line has had in all once this print is counted
 * (never how many to add), so a repeat or a late retry changes nothing: the
 * row keeps the larger number, never past the copies the run put on the line.
 * A line the run didn't save is passed over.
 */
export const recordIntakeStickerPrint = mutation({
  args: {
    runId: v.id("intakeRuns"),
    lines: v.array(v.object({ copyId: v.id("collectionCopies"), printed: v.number() })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    if (args.lines.length > INTAKE_STICKER_LINES_MAX) {
      refuse(COLLECTION_ERRORS.limit, `Record at most ${INTAKE_STICKER_LINES_MAX} lines at once.`);
    }
    for (const { copyId, printed } of args.lines) {
      if (!Number.isInteger(printed) || printed < 0) {
        refuse(COLLECTION_ERRORS.invalid, "A sticker count is a whole number.");
      }
      const own = await ctx.db
        .query("intakeMatches")
        .withIndex("by_saved_copy", (q) => q.eq("savedCopyId", copyId))
        .filter((q) => q.eq(q.field("runId"), run._id))
        .first();
      if (own) {
        const count = intakePrintedCount(own.savedPrintedQuantity, printed, own.savedQuantity);
        if (count !== own.savedPrintedQuantity) await ctx.db.patch(own._id, { savedPrintedQuantity: count });
        continue;
      }
      const rest = await ctx.db
        .query("intakeMatches")
        .withIndex("by_saved_rest_copy", (q) => q.eq("savedRestCopyId", copyId))
        .filter((q) => q.eq(q.field("runId"), run._id))
        .first();
      if (rest) {
        const count = intakePrintedCount(rest.savedRestPrintedQuantity, printed, rest.savedRestQuantity);
        if (count !== rest.savedRestPrintedQuantity) await ctx.db.patch(rest._id, { savedRestPrintedQuantity: count });
      }
    }
    return null;
  },
});

/**
 * NEO-481 — the collector's own price for one tile of a box run, in cents.
 * `null` (a blank field) goes back to the default, and so does a price equal
 * to the default the tile was prefilled with: the price of the line a save
 * would raise (NEO-1073), else the Default Price for Run, else the collector's common
 * price for the run's set. Writing that number down would
 * freeze today's default onto this one card. Only ever this row's
 * `minPriceCents`, which the save puts on the copy; a common price is never
 * written here. A saved row is refused: its price lives on the copy now.
 */
export const setIntakeMatchPrice = mutation({
  args: {
    runId: v.id("intakeRuns"),
    pairId: v.id("placeholderPairs"),
    priceCents: v.union(v.number(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const row = await requireRunRow(ctx, run, args.pairId);
    if (row.savedAt !== undefined) {
      refuse(COLLECTION_ERRORS.invalid, "That card is already saved. Change its price on the card.");
    }
    const home = args.priceCents !== null ? await ctx.db.get(run.homeId) : null;
    if (args.priceCents !== null && home?.kind !== "box") {
      refuse(COLLECTION_ERRORS.invalid, "Only cards going in a box get a price here.");
    }
    if (args.priceCents !== null && !isPriceCents(args.priceCents)) {
      refuse(COLLECTION_ERRORS.invalid, "Price needs to be a dollar amount of zero or more.");
    }
    let next: number | undefined = args.priceCents ?? undefined;
    if (next !== undefined && next === (await intakePricePrefill(ctx, run, row))) next = undefined;
    if (row.minPriceCents !== next) await ctx.db.patch(row._id, { minPriceCents: next });
    await touchRun(ctx, run);
    return null;
  },
});

/** NEO-1073 — the price of the line a save of this row's tile would raise, with none typed. */
async function intakeLinePrice(
  ctx: QueryCtx,
  run: Doc<"intakeRuns">,
  row: Doc<"intakeMatches">,
): Promise<number | undefined> {
  const cardId = row.cardId;
  if (!cardId) return undefined;
  const cardRows = await ctx.db
    .query("intakeMatches")
    .withIndex("by_run_and_card", (q) => q.eq("runId", run._id).eq("cardId", cardId))
    .collect();
  const ownLine = run.defaults?.grading === undefined && (await ctx.db.get(cardId))?.printRun === 1;
  const wide = run.variantId === undefined && run.scope !== undefined;
  const members = intakeTiles(cardRows, { wide, ownLine: () => ownLine }).find((tile) =>
    tile.some((member) => member._id === row._id),
  );
  if (!members) return undefined;
  const raise = await intakeRaiseTarget(ctx, run, {
    home: await ctx.db.get(run.homeId),
    defaultCondition: await defaultConditionOf(ctx, run.userId),
    members: unpriced(members),
    cardRows,
    adding: members.length,
    serialNumber: row.serialNumber,
  });
  return raise?.copy.minPriceCents;
}

/**
 * The price a box run's tile shows before the collector types one: the line's
 * a save would raise (NEO-1073), else the Default Price for Run, else their common
 * price for the run's set (NEO-939: on a wide run, for the tile's card's
 * checklist). Read only.
 */
async function intakePricePrefill(
  ctx: QueryCtx,
  run: Doc<"intakeRuns">,
  row: Doc<"intakeMatches">,
): Promise<number | undefined> {
  const linePrice = await intakeLinePrice(ctx, run, row);
  if (linePrice !== undefined) return linePrice;
  if (run.defaults?.minPriceCents !== undefined) return run.defaults.minPriceCents;
  const variantId =
    run.variantId ?? (run.scope && row.cardId ? (await ctx.db.get(row.cardId))?.selectorOptionId : undefined);
  if (!variantId) return undefined;
  const common = await ctx.db
    .query("variantCommonPrices")
    .withIndex("by_owner_and_variant", (q) => q.eq("ownerId", run.userId).eq("variantId", variantId))
    .unique();
  return common?.priceCents;
}

/**
 * NEO-1073 — "Different Cards": the scans of one tile are not copies of one
 * card after all. Each becomes a tile of its own and saves on its own line.
 * The mark is on every scan, the lead included, so none of them raises a line;
 * it goes when a scan's card changes or it is brought back from set aside.
 * Pressing it again changes nothing.
 */
export const splitIntakeTile = mutation({
  args: {
    runId: v.id("intakeRuns"),
    pairId: v.id("placeholderPairs"),
    pairIds: v.optional(v.array(v.id("placeholderPairs"))),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const { lead, members } = await requireTileRows(ctx, run, args.pairId, args.pairIds);
    if (members.some((row) => row.savedAt !== undefined)) throw new Error("That card is already saved");
    if (members.some((row) => row.setAside)) refuse(COLLECTION_ERRORS.invalid, TILE_CHANGED);
    if (!lead.cardId) throw new Error("Pick the card first");
    for (const row of members) await ctx.db.patch(row._id, { repeatIsSecondCopy: true });
    await touchRun(ctx, run);
    return null;
  },
});

/** Set unsaved rows aside. NEO-939: a check still running is no longer wanted. */
async function setRowsAside(
  ctx: MutationCtx,
  run: Doc<"intakeRuns">,
  rows: ReadonlyArray<Doc<"intakeMatches">>,
): Promise<void> {
  for (const row of rows) {
    await ctx.db.patch(row._id, {
      setAside: true,
      ...(row.checkState === "pending" ? { checkState: undefined } : {}),
    });
  }
  await tileVersionActedEvents(ctx, run.userId, "set_aside", rows.filter((row) => !row.setAside));
}

/**
 * Set a pair aside ("Reject card"), or bring it back with `setAside: false`.
 * NEO-1073: `pairIds` is every scan of the tile, all moved together.
 */
export const setIntakeMatchAside = mutation({
  args: {
    runId: v.id("intakeRuns"),
    pairId: v.id("placeholderPairs"),
    pairIds: v.optional(v.array(v.id("placeholderPairs"))),
    setAside: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const { members } = await requireTileRows(ctx, run, args.pairId, args.pairIds);
    if (members.some((row) => row.savedAt !== undefined)) throw new Error("That card is already saved");
    if (args.setAside) await setRowsAside(ctx, run, members);
    else {
      let anyBack = false;
      for (const row of members) {
        // NEO-939: the sync passes over set-aside pairs, so it takes up what
        // changed meanwhile now, and queues a check the set-aside dropped.
        const back = row.setAside === true;
        anyBack ||= back;
        const pair = back ? await ctx.db.get(row.pairId) : null;
        await ctx.db.patch(row._id, {
          setAside: undefined,
          // NEO-1073: brought back, it is counted with its card's scans again.
          repeatIsSecondCopy: undefined,
          // Sides swapped meanwhile: the pair waits, out of bulk save, for its new read.
          ...(pair && sidesMoved(row, pair) ? { checkState: undefined } : {}),
          // Never matched, and the run since narrowed to one checklist, which
          // matches every other unmatched pair again: this one too.
          ...(back && run.variantId && run.wasWide && !row.byUser && row.cardId === undefined
            ? { readKey: editMarkOf(row.readKey) }
            : {}),
          // A check's card whose photos were edited meanwhile (the sync left the
          // key with no read): it is no card until the sync answers again.
          ...(back && !row.byUser && editMarkOf(row.readKey) === row.readKey ? noCardFields(row) : {}),
        });
      }
      if (anyBack) await queueSync(ctx, run);
    }
    await touchRun(ctx, run);
    if (args.setAside) await kickListingIfRunSettled(ctx, run);
    return null;
  },
});

/**
 * NEO-446: set a loose photo aside, or bring it back with `setAside: false`. For
 * a side whose partner never made it in, or a photo that failed and won't read:
 * neither can leave the Pairing column any other way, and either would hold the
 * run open for good.
 *
 * Only a photo the pipeline has finished with, in no pair. The pairs are read
 * here as well as `pairStatus` because a run stores a pair and stamps its images
 * in separate transactions (see `manuallyPairPlaceholderImages`).
 *
 * Touches no counter on the job, so it cannot change how the job is judged. And
 * no listing kick: `kickListingIfRunSettled` reads match rows, so a loose photo
 * was never what it was waiting on.
 *
 * Setting aside schedules no re-pair: nothing was waiting on this photo, and the
 * next run leaves it out anyway. Bringing back does, forced so it works on a
 * finished job, as a corrected identity does: the photo is eligible again now.
 */
export const setIntakePhotoAside = mutation({
  args: {
    runId: v.id("intakeRuns"),
    entryIndex: v.number(),
    setAside: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const image = await ctx.db
      .query("placeholderImages")
      .withIndex("by_job_and_index", (q) =>
        q.eq("jobId", run.jobId).eq("entryIndex", args.entryIndex),
      )
      .unique();
    if (!image || image.userId !== run.userId) throw new Error("Photo not found in this run");
    if (args.setAside) {
      if (image.status !== "done" && image.status !== "failed") {
        throw new Error("That photo is still being read");
      }
      const pairs = await ctx.db
        .query("placeholderPairs")
        .withIndex("by_job", (q) => q.eq("jobId", run.jobId))
        .collect();
      const inAPair = pairs.some(
        (pair) => pair.frontIndex === args.entryIndex || pair.backIndex === args.entryIndex,
      );
      if (inAPair || image.pairStatus === "paired") {
        throw new Error("That photo is in a pair. Unpair it first.");
      }
    }
    // A double press: nothing to write, and no second re-pair.
    if ((image.setAside === true) === args.setAside) return null;
    await ctx.db.patch(image._id, { setAside: args.setAside ? true : undefined });
    await touchRun(ctx, run);
    if (!args.setAside && image.status === "done") {
      await ctx.scheduler.runAfter(0, internal.placeholderPairing.runPairing, {
        jobId: run.jobId,
        userId: run.userId,
        final: false,
        force: true,
      });
    }
    return null;
  },
});

/**
 * NEO-939 — the card search of a wide pick: the listing description index
 * (`collectionCatalog.search`'s rule: every word typed, quoted text verbatim),
 * kept to the pick, a number typed first. The pick's own words are searched
 * too, so its cards rank inside the bounded hits; they are never required.
 */
async function searchScopeCards(ctx: QueryCtx, scope: Scope, q: string) {
  const raw = clampSearchQuery(q);
  const parsed = parseTitleQuery(raw);
  if (isEmptyTitleQuery(parsed)) return [];
  const reader = new CatalogReader(ctx);
  const picked = scope.kind === "row" ? await reader.row(scope.rowId) : null;
  if (scope.kind === "row" && !picked) return [];
  const sportId = picked ? (await reader.chain(picked._id))?.get("sport")?._id : undefined;
  const typed = searchTextFor(parsed);
  const room = Math.max(0, SEARCH_QUERY_MAX_TOKENS - searchWords(typed).length);
  const around = picked ? searchWords((await rowTitle(reader, picked._id)) ?? "").slice(0, room) : [];
  const text = [...around, typed].join(" ");
  const hits = await ctx.db
    .query("cardChecklist")
    .withSearchIndex("search_listing_description", (s) => {
      const found = s.search("listingDescription", text);
      return sportId ? found.eq("sportId", sportId) : found;
    })
    .take(WIDE_SEARCH_SCAN);
  const number = normalizeIntakeCardNumber(raw.trim());
  const matches = hits.filter((c) => titleMatches(c.listingDescription ?? "", parsed));
  const byNumber = matches.filter((c) => normalizeIntakeCardNumber(c.cardNumber) === number);
  const ordered = [...byNumber, ...matches.filter((c) => !byNumber.includes(c))];
  const out = [];
  for (const c of ordered) {
    if (out.length >= MAX_SEARCH_HITS) break;
    if (picked) {
      const chain = await reader.chain(c.selectorOptionId);
      if (chain?.get(picked.level)?._id !== picked._id) continue;
    }
    const title = await rowTitle(reader, c.selectorOptionId);
    out.push({
      _id: c._id,
      cardNumber: c.cardNumber,
      cardName: c.cardName,
      variation: c.cardVariation,
      ...(title !== undefined ? { title } : {}),
    });
  }
  return out;
}

/**
 * "Wrong card? Find it": the run's variant's cards whose number is `q`, or
 * whose name holds it, number hits first. NEO-939: a wide run searches its
 * pick (`searchScopeCards`) and each hit says its checklist. Empty when the
 * run has neither.
 */
export const searchIntakeCards = query({
  args: { runId: v.id("intakeRuns"), q: v.string() },
  returns: v.array(v.object({ ...cardSummaryValidator.fields, title: v.optional(v.string()) })),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return [];
    const run = await ownedRun(ctx, args.runId, userId);
    if (!run) return [];
    if (!run.variantId) return run.scope ? await searchScopeCards(ctx, run.scope, args.q) : [];
    const variantId = run.variantId;
    const cards = await ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantId))
      .take(MAX_SEARCH_SCAN);
    return searchChecklistCards(cards, args.q)
      .slice(0, MAX_SEARCH_HITS)
      .map((c) => ({ _id: c._id, cardNumber: c.cardNumber, cardName: c.cardName, variation: c.cardVariation }));
  },
});

// ---------------------------------------------------------------------------
// Public: checks and versions (NEO-939)
// ---------------------------------------------------------------------------

/** A serial as a row keeps it: trimmed, "" once cleared; too long is refused. */
function cleanSerial(raw: string): string {
  return cleanText(raw, MAX_SERIAL_CHARS, "serial number") ?? "";
}

/**
 * The collector's serial number for one unsaved pair; blank clears it, and a
 * later read leaves a cleared one alone. The save puts it on the copy.
 */
export const setIntakeMatchSerial = mutation({
  args: { runId: v.id("intakeRuns"), pairId: v.id("placeholderPairs"), serialNumber: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const row = await requireRunRow(ctx, run, args.pairId);
    if (row.savedAt !== undefined) {
      refuse(COLLECTION_ERRORS.invalid, "That card is already saved. Change its serial number on the card.");
    }
    await ctx.db.patch(row._id, { serialNumber: cleanSerial(args.serialNumber) });
    await touchRun(ctx, run);
    return null;
  },
});

/** `intakeIdentify.IntakeCheckRequest`. */
const checkRequestValidator = v.union(
  v.literal("queued"),
  v.literal("settled"),
  v.literal("capped"),
  v.literal("limit"),
  v.literal("notNeeded"),
);

/** Try again, for a pair whose check failed, was capped or couldn't finish its lookup. */
export const retryIntakeMatchCheck = mutation({
  args: { runId: v.id("intakeRuns"), pairId: v.id("placeholderPairs") },
  returns: checkRequestValidator,
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    await requireRunRow(ctx, run, args.pairId);
    const result = await retryIntakeCheck(ctx, run, args.pairId);
    await touchRun(ctx, run);
    return result;
  },
});

/**
 * "Look in all <sport>": check one pair of a wide run again in its pick's whole
 * sport. Only for a pair whose card was not found inside a pick narrower than a
 * sport (`widerThan`); any other is "notNeeded".
 */
export const lookInAllForIntakeMatch = mutation({
  args: { runId: v.id("intakeRuns"), pairId: v.id("placeholderPairs") },
  returns: checkRequestValidator,
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const row = await requireRunRow(ctx, run, args.pairId);
    const scope = row.scope ?? run.scope;
    if (run.variantId !== undefined || !scope) return "notNeeded";
    const next = await widerThan(new CatalogReader(ctx), scope, row.versionReason);
    if (!next) return "notNeeded";
    const result = await lookWiderIntakeCheck(ctx, run, args.pairId, next.scope);
    await touchRun(ctx, run);
    return result;
  },
});

/**
 * One version chosen for every "Check this" pair of the run that shares a
 * `groupKey`, written as each card's own pick, each still changeable. A pair
 * in which that version holds not exactly one of its candidate cards stays for
 * the collector (`left`). Nothing about the answer is stored. A call takes a
 * bounded number of pairs: while `next` is not null, call again with `after:
 * next`.
 */
export const answerIntakeVersionGroup = mutation({
  args: {
    runId: v.id("intakeRuns"),
    groupKey: v.string(),
    versionId: v.id("selectorOptions"),
    after: v.optional(v.number()),
  },
  returns: v.object({ answered: v.number(), left: v.number(), next: v.union(v.number(), v.null()) }),
  handler: async (ctx, args) => {
    const run = await requireOwnedRun(ctx, args.runId);
    const rows = await ctx.db
      .query("intakeMatches")
      .withIndex("by_run_and_group", (q) => q.eq("runId", run._id).eq("groupKey", args.groupKey))
      .collect();
    const group = rows
      .filter(
        (row) =>
          row.versionBand === "checkThis" &&
          row.savedAt === undefined &&
          !row.setAside &&
          !row.byUser &&
          row.frontIndex > (args.after ?? -1),
      )
      .sort((a, b) => a.frontIndex - b.frontIndex);

    const acted = { kept: 0, changed: 0 };
    let left = 0;
    let taken = 0;
    let cardReads = 0;
    let next: number | null = null;
    for (const [i, row] of group.entries()) {
      const stored = await pairCheckOf(ctx, row._id);
      const inVersion: Doc<"cardChecklist">[] = [];
      for (const cardId of stored?.versions ?? []) {
        cardReads += 1;
        const card = await ctx.db.get(cardId);
        if (card?.selectorOptionId === args.versionId) inVersion.push(card);
      }
      // Never the first of two.
      if (inVersion.length === 1) {
        await applyCollectorPick(ctx, row, inVersion[0], await variationIdsOf(ctx, inVersion[0]));
        acted[row.cardId === inVersion[0]._id ? "kept" : "changed"] += 1;
      } else {
        left += 1;
      }
      taken += 1;
      const full = taken >= INTAKE_GROUP_ANSWER_MAX || cardReads >= GROUP_ANSWER_CARD_READS;
      if (full && i + 1 < group.length) {
        next = row.frontIndex;
        break;
      }
    }

    for (const action of ["kept", "changed"] as const) {
      await intakeVersionActedEvent(ctx, run.userId, { action, band: "checkThis", cards: acted[action] });
    }
    const answered = acted.kept + acted.changed;
    if (answered > 0) {
      await touchRun(ctx, run);
      // NEO-1098: every card answered here is on the version's checklist.
      await schedulePriceRead(ctx, run, args.versionId);
    }
    return { answered, left, next };
  },
});

/**
 * The versions one pair of a wide run could be, with each one's candidate
 * cards, the model's second choice, and the sets on a tie. Read when a
 * collector opens a pair or answers a group; `listIntakeMatches` leaves them
 * out. Null when the run or pair is not the caller's.
 */
export const intakeVersionChoices = query({
  args: { runId: v.id("intakeRuns"), pairId: v.id("placeholderPairs") },
  returns: v.union(
    v.null(),
    v.object({
      versions: v.array(
        v.object({
          versionId: v.id("selectorOptions"),
          label: v.string(),
          cards: v.array(cardSummaryValidator),
        }),
      ),
      runnerUpVersionId: v.optional(v.id("selectorOptions")),
      tiedSets: v.array(v.object({ setId: v.id("selectorOptions"), title: v.string() })),
      /** There are more candidate cards than are listed. */
      truncated: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const userId = await getCurrentUserId(ctx);
    if (!userId) return null;
    const run = await ownedRun(ctx, args.runId, userId);
    if (!run) return null;
    const row = await ctx.db
      .query("intakeMatches")
      .withIndex("by_pair", (q) => q.eq("pairId", args.pairId))
      .first();
    if (!row || row.runId !== run._id) return null;
    const empty = { versions: [], tiedSets: [], truncated: false };
    if (run.variantId !== undefined) return empty;
    const stored = await pairCheckOf(ctx, row._id);
    if (!stored) return empty;

    const reader = new CatalogReader(ctx);
    const cardIds = stored.versions ?? [];
    const byVersion = new Map<Id<"selectorOptions">, Doc<"cardChecklist">[]>();
    for (const cardId of cardIds.slice(0, MAX_VERSION_CHOICE_CARDS)) {
      const card = await ctx.db.get(cardId);
      if (!card) continue;
      const held = byVersion.get(card.selectorOptionId);
      if (held) held.push(card);
      else byVersion.set(card.selectorOptionId, [card]);
    }
    const versions = [];
    for (const [versionId, cards] of byVersion) {
      const titles: string[] = [];
      let at = await reader.row(versionId);
      const printRun = at?.printRun;
      for (let hop = 0; at && at.level !== "setName" && hop < MAX_PICK_DEPTH; hop++) {
        titles.unshift(at.value);
        at = at.parentId ? await reader.row(at.parentId) : null;
      }
      if (titles.length === 0) continue;
      versions.push({
        versionId,
        label: versionLabel(titles, printRun),
        cards: cards.map((c) => ({
          _id: c._id,
          cardNumber: c.cardNumber,
          cardName: c.cardName,
          variation: c.cardVariation,
        })),
      });
    }
    versions.sort((a, b) => a.label.localeCompare(b.label));
    const tiedSets = [];
    for (const setId of stored.tiedSetIds ?? []) {
      const title = await rowTitle(reader, setId);
      if (title !== undefined) tiedSets.push({ setId, title });
    }
    return {
      versions,
      ...(stored.runnerUpChecklistId ? { runnerUpVersionId: stored.runnerUpChecklistId } : {}),
      tiedSets,
      truncated: cardIds.length > MAX_VERSION_CHOICE_CARDS,
    };
  },
});

// ---------------------------------------------------------------------------
// Internal: a saved pair's photos (NEO-427, `intakePhotos.ts` drives these)
// ---------------------------------------------------------------------------

/** What attaching a saved pair's photos needs. Null when it has nowhere to go. */
export const intakePhotoWork = internalQuery({
  args: { matchId: v.id("intakeMatches") },
  returns: v.union(
    v.null(),
    v.object({
      ownerId: v.string(),
      copyId: v.id("collectionCopies"),
      jobId: v.string(),
      frontIndex: v.number(),
      backIndex: v.number(),
      photoSidesAttached: v.optional(v.array(v.union(v.literal("front"), v.literal("back")))),
      /** NEO-974 — a split save's run-home line, which takes the same scans. */
      rest: v.optional(
        v.object({
          copyId: v.id("collectionCopies"),
          photoSidesAttached: v.optional(v.array(v.union(v.literal("front"), v.literal("back")))),
        }),
      ),
      /**
       * NEO-481 — each side's current hand edit version, read when the attach
       * runs: an edit committed before the save is carried onto the line.
       */
      frontEditVersion: v.optional(v.number()),
      backEditVersion: v.optional(v.number()),
    }),
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.matchId);
    if (!row?.savedCopyId) return null;
    const run = await ctx.db.get(row.runId);
    if (!run) return null;
    const editVersion = async (entryIndex: number) => {
      const image = await ctx.db
        .query("placeholderImages")
        .withIndex("by_job_and_index", (q) => q.eq("jobId", run.jobId).eq("entryIndex", entryIndex))
        .unique();
      return image?.edit?.version;
    };
    return {
      ownerId: row.userId,
      copyId: row.savedCopyId,
      jobId: run.jobId,
      frontIndex: row.frontIndex,
      backIndex: row.backIndex,
      photoSidesAttached: row.photoSidesAttached,
      ...(row.savedRestCopyId
        ? { rest: { copyId: row.savedRestCopyId, photoSidesAttached: row.savedRestPhotoSides } }
        : {}),
      frontEditVersion: await editVersion(row.frontIndex),
      backEditVersion: await editVersion(row.backIndex),
    };
  },
});

/** Queue one attempt at a saved pair's photos, with the timeout that clears it if it is lost. */
async function queueIntakePhotoAttach(
  ctx: MutationCtx,
  matchId: Id<"intakeMatches">,
  attempt: number,
): Promise<void> {
  await intakePhotoPool.enqueueAction(ctx, internal.intakePhotos.attachIntakePhotos, { matchId });
  await ctx.scheduler.runAfter(INTAKE_PHOTO_ATTACH_TIMEOUT_MS, internal.intakeRuns.expireIntakePhotoAttach, {
    matchId,
    attempt,
  });
}

/**
 * One side's scan landed on the copy. Try again won't bring that side back if the
 * collector takes it off. A copy removed while its sides were in flight has nothing
 * landed on it (`commitUpload` drops the photo and says nothing), so that refuses and
 * the side counts as failed.
 *
 * NEO-976: a side that newly lands is offered as a stock photo, once per pair
 * even when a split save puts it on two copies. The offer is its own scheduled
 * transaction, so an attach never fails because of it.
 */
export const recordIntakePhotoSide = internalMutation({
  args: {
    matchId: v.id("intakeMatches"),
    side: v.union(v.literal("front"), v.literal("back")),
    /** NEO-974 — the line the scan landed on; left out, `savedCopyId`'s. */
    copyId: v.optional(v.id("collectionCopies")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.matchId);
    if (!row) return null;
    // NEO-974: a line this row didn't save records nothing.
    if (args.copyId !== undefined && args.copyId !== row.savedCopyId && args.copyId !== row.savedRestCopyId) return null;
    const onRest = args.copyId !== undefined && args.copyId === row.savedRestCopyId;
    const copyId = onRest ? row.savedRestCopyId : row.savedCopyId;
    if (!copyId || !(await ctx.db.get(copyId))) {
      refuse(COLLECTION_ERRORS.notFound, "That card left your collection, so its photos have nowhere to go.");
    }
    const field = onRest ? "savedRestPhotoSides" : "photoSidesAttached";
    const landed = row[field] ?? [];
    if (landed.includes(args.side)) return null;
    await ctx.db.patch(row._id, { [field]: [...landed, args.side] });
    // NEO-976: already landed on the split's other line, which still stands: offered then.
    const otherId = onRest ? row.savedCopyId : row.savedRestCopyId;
    const otherLanded = onRest ? row.photoSidesAttached : row.savedRestPhotoSides;
    if (otherLanded?.includes(args.side) && otherId && (await ctx.db.get(otherId))) return null;
    if (await sharesPhotos(ctx, row.userId)) {
      await ctx.scheduler.runAfter(0, internal.stockPhotoOffers.offerScanSides, {
        items: [{ matchId: row._id, side: args.side }],
        offeredAt: Date.now(),
      });
    }
    return null;
  },
});

/** NEO-974 — which of a saved pair's lines are still in the collection. */
export const intakeStandingLines = internalQuery({
  args: { matchId: v.id("intakeMatches") },
  returns: v.array(v.id("collectionCopies")),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.matchId);
    return row ? (await standingLines(ctx, row)).map((line) => line.copyId) : [];
  },
});

/** Write how an attach ended, then let the run settle if this was its last. */
async function settleIntakePhotos(
  ctx: MutationCtx,
  row: Doc<"intakeMatches">,
  photos: "attached" | "failed",
  photoFailure: Doc<"intakeMatches">["photoFailure"],
): Promise<void> {
  // A late failure never takes back photos that did land (a retry racing the
  // attach before it, or the timeout's guess).
  if (row.photos === "attached" && photos === "failed") return;
  await ctx.db.patch(row._id, {
    photos,
    photoFailure: photos === "failed" ? (photoFailure ?? "error") : undefined,
  });
  const run = await ctx.db.get(row.runId);
  if (run) await kickListingIfRunSettled(ctx, run);
}

/** An attach's report. Sets the row's state and makes the settle check. */
export const recordIntakePhotos = internalMutation({
  args: {
    matchId: v.id("intakeMatches"),
    photos: v.union(v.literal("attached"), v.literal("failed")),
    photoFailure: v.optional(intakePhotoFailureValidator),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.matchId);
    if (row) await settleIntakePhotos(ctx, row, args.photos, args.photoFailure);
    return null;
  },
});

/**
 * An attach that never reported: its tile offers Try again, and the run
 * settles. A timer from an earlier attempt does nothing, so a Try again gets
 * its full time.
 */
export const expireIntakePhotoAttach = internalMutation({
  args: { matchId: v.id("intakeMatches"), attempt: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.matchId);
    if (row?.photos === "pending" && row.photoAttempt === args.attempt) {
      await settleIntakePhotos(ctx, row, "failed", "error");
    }
    return null;
  },
});

/** Try again: the caller's failed row goes back to pending and joins the queue. */
export const beginIntakePhotoRetry = internalMutation({
  args: { matchId: v.id("intakeMatches"), ownerId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.matchId);
    if (!row || row.userId !== args.ownerId) {
      refuse(COLLECTION_ERRORS.notFound, "That card isn't in this run anymore.");
    }
    if (row.photos !== "failed") {
      refuse(COLLECTION_ERRORS.invalid, "Those photos are already in, or on their way.");
    }
    if (row.photoFailure === "scanGone") {
      refuse(COLLECTION_ERRORS.invalid, "Those scans aged out. Add a photo from the card instead.");
    }
    if (row.photoFailure === "unusable") {
      refuse(COLLECTION_ERRORS.invalid, "Those scans won't cut it. Add a photo from the card instead.");
    }
    const tried = row.photoAttempt ?? 1;
    if (tried >= MAX_INTAKE_PHOTO_ATTEMPTS) {
      refuse(COLLECTION_ERRORS.limit, `We've tried these scans ${tried} times. Add a photo from the card instead.`);
    }
    // NEO-974: one line of a split gone still leaves the other to try for.
    if ((await standingLines(ctx, row)).length === 0) {
      refuse(COLLECTION_ERRORS.notFound, "That card left your collection, so its photos have nowhere to go.");
    }
    const attempt = tried + 1;
    await ctx.db.patch(row._id, { photos: "pending", photoFailure: undefined, photoAttempt: attempt });
    await queueIntakePhotoAttach(ctx, row._id, attempt);
    return null;
  },
});

/** A run's saved rows, for putting photos on a run saved before NEO-427. Bounded. */
export const intakeRunSavedMatches = internalQuery({
  args: { runId: v.id("intakeRuns") },
  returns: v.array(v.id("intakeMatches")),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("intakeMatches")
      .withIndex("by_run", (q) => q.eq("runId", args.runId))
      .take(INTAKE_SETTLE_SCAN);
    return rows.filter((row) => row.savedCopyId !== undefined).map((row) => row._id);
  },
});

// ---------------------------------------------------------------------------
// Internal: the sync
// ---------------------------------------------------------------------------

async function variantPrefix(
  ctx: QueryCtx,
  variantId: Id<"selectorOptions">,
): Promise<string | null> {
  let id: Id<"selectorOptions"> | undefined = variantId;
  for (let hop = 0; id && hop < MAX_PREFIX_HOPS; hop++) {
    const row: Doc<"selectorOptions"> | null = await ctx.db.get(id);
    if (!row) return null;
    const prefix = row.metadata?.cardNumberPrefix;
    if (prefix) return prefix;
    if (row.level === "setName") return null;
    id = row.parentId;
  }
  return null;
}

async function imagePlayers(
  ctx: QueryCtx,
  jobId: string,
  entryIndex: number,
): Promise<{ players: string[]; team?: string; cardNumber?: string; editVersion?: number }> {
  const image = await ctx.db
    .query("placeholderImages")
    .withIndex("by_job_and_index", (q) => q.eq("jobId", jobId).eq("entryIndex", entryIndex))
    .first();
  return {
    players: image?.players ?? [],
    team: image?.team,
    cardNumber: image?.cardNumber,
    editVersion: image?.edit?.version,
  };
}

/*
 * NEO-939 — a hand edit changes a photo without changing its pair, so a row's
 * `readKey` ends with each side's edit version when either has one. The rest is
 * the read the matcher compares, as before.
 */
const EDIT_MARK = /\|edit:\d*,\d*$/;

function editMark(front: number | undefined, back: number | undefined): string {
  return front === undefined && back === undefined ? "" : `|edit:${front ?? ""},${back ?? ""}`;
}

function editMarkOf(readKey: string): string {
  return EDIT_MARK.exec(readKey)?.[0] ?? "";
}

/**
 * A pair's photos changed: take back what its check read and weighed. A serial
 * number the old read filled goes too, so the new read can fill it; one the
 * collector typed or cleared stays.
 *
 * `checkChose`: the card was a wide check's, not the collector's. On a row
 * narrowed with "keep", `versions` is all that says so and it goes here, so the
 * caller must have the pair matched again.
 */
async function withdrawForNewPhotos(
  ctx: MutationCtx,
  run: Doc<"intakeRuns">,
  row: Doc<"intakeMatches">,
): Promise<{ row: Doc<"intakeMatches">; checkChose: boolean }> {
  const check = await pairCheckOf(ctx, row._id);
  const read = check?.read;
  const checkChose = check?.versions !== undefined && !row.byUser;
  if (row.serialNumber && read?.serial?.trim() === row.serialNumber) {
    await ctx.db.patch(row._id, { serialNumber: undefined });
  }
  await invalidateIntakeChecks(ctx, run, "images", [row.pairId]);
  return { row: (await ctx.db.get(row._id)) ?? row, checkChose };
}

/**
 * The rows with no check yet that are due one, in scan order: every unsaved row
 * of a run with a pick, bar set-aside ones, a wide pair the collector picked,
 * and a row whose photos the pairing has since moved.
 */
function rowsWantingCheck(
  run: Doc<"intakeRuns">,
  rows: ReadonlyArray<Doc<"intakeMatches">>,
  pairs: ReadonlyArray<Doc<"placeholderPairs">>,
): Array<Id<"placeholderPairs">> {
  if (run.variantId === undefined && run.scope === undefined) return [];
  const byId = new Map(pairs.map((p) => [p._id, p]));
  return rows
    .filter((row) => {
      const pair = byId.get(row.pairId);
      return (
        pair !== undefined &&
        row.savedAt === undefined &&
        !row.setAside &&
        row.checkState === undefined &&
        !(row.byUser && isWideCheck(run, row)) &&
        row.frontIndex === pair.frontIndex &&
        row.backIndex === pair.backIndex
      );
    })
    .sort((a, b) => a.frontIndex - b.frontIndex)
    .map((row) => row.pairId);
}

async function scheduleCheckQueue(ctx: MutationCtx, runId: Id<"intakeRuns">): Promise<void> {
  await ctx.scheduler.runAfter(0, internal.intakeRuns.queueRunIntakeChecks, { runId });
}

/**
 * NEO-939 — queue the checks a run is due, `INTAKE_CHECK_CHUNK` a transaction,
 * apart from the sync so a chunk of matching never carries a chunk of queueing.
 * Safe to run more than once.
 */
export const queueRunIntakeChecks = internalMutation({
  args: { runId: v.id("intakeRuns") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return null;
    const pairs = await ctx.db
      .query("placeholderPairs")
      .withIndex("by_job", (q) => q.eq("jobId", run.jobId))
      .collect();
    const rows = await ctx.db
      .query("intakeMatches")
      .withIndex("by_run", (q) => q.eq("runId", run._id))
      .collect();
    const due = rowsWantingCheck(run, rows, pairs);
    if (due.length === 0) return null;
    const done = await queueIntakeChecks(ctx, run, due.slice(0, INTAKE_CHECK_CHUNK));
    // A chunk that did nothing would find itself again for ever.
    if (due.length > INTAKE_CHECK_CHUNK && done.queued + done.capped + done.settled > 0) {
      await scheduleCheckQueue(ctx, run._id);
    }
    return null;
  },
});

/**
 * Bring the run's match rows in line with the job's pairs: drop unsaved rows whose
 * pair is gone and match new pairs and pairs that read differently (never one
 * the collector picked). At most `INTAKE_MATCH_CHUNK`
 * pairs are matched per call; the rest re-queue.
 *
 * NEO-939: a wide run's rows are made here with no card and their answers are
 * never touched here. A changed photo withdraws the pair's check, and rows due
 * a check are queued for one.
 */
export const syncIntakeMatches = internalMutation({
  args: { runId: v.id("intakeRuns") },
  returns: v.object({ matched: v.number(), removed: v.number(), more: v.boolean() }),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run) return { matched: 0, removed: 0, more: false };
    await ctx.db.patch(run._id, { matchScheduled: undefined });

    const pairs = await ctx.db
      .query("placeholderPairs")
      .withIndex("by_job", (q) => q.eq("jobId", run.jobId))
      .collect();
    const rows = await ctx.db
      .query("intakeMatches")
      .withIndex("by_run", (q) => q.eq("runId", run._id))
      .collect();

    const pairIds = new Set(pairs.map((p) => p._id));
    let removed = 0;
    for (const row of rows) {
      // NEO-446: never a saved row. It is the run's only record of the copy it
      // made, and pairing no longer takes such a pair away, so its pair being gone
      // means someone split it on purpose (`unpairPlaceholderImages` doesn't refuse).
      if (!pairIds.has(row.pairId) && row.savedAt === undefined) {
        await deleteIntakeCheck(ctx, row._id);
        await ctx.db.delete(row._id);
        removed += 1;
      }
    }
    const byPair = new Map(
      rows.filter((r) => pairIds.has(r.pairId)).map((r) => [r.pairId, r]),
    );

    let cards: IntakeCandidate[] | null = null;
    let prefix: string | null = null;
    const loadCards = async () => {
      if (cards || !run.variantId) return cards ?? [];
      const variantId = run.variantId;
      const rowsInVariant = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantId))
        .collect();
      cards = rowsInVariant.map((c) => ({
        id: c._id,
        cardNumber: c.cardNumber,
        names: intakeNamesFor(c.cardName, c.playerLinks),
        team: c.team ?? null,
        variationOf: c.variationOfCardId ?? null,
      }));
      prefix = await variantPrefix(ctx, variantId);
      return cards;
    };

    const wide = run.variantId === undefined && run.scope !== undefined;
    let matched = 0;
    let more = false;
    const ordered = [...pairs].sort((a, b) => a.frontIndex - b.frontIndex);
    for (const pair of ordered) {
      const existing = byPair.get(pair._id);
      // The collector's word stands: a pick, a save or a set-aside is never re-matched.
      if (existing?.savedAt !== undefined) continue;
      if (existing?.byUser || existing?.setAside) {
        // NEO-939: an edited photo still withdraws what its check read, and so
        // do a picked card's sides moving: the pick stays, on the new photos.
        const moved =
          existing.byUser === true &&
          (existing.frontIndex !== pair.frontIndex || existing.backIndex !== pair.backIndex);
        const sides = moved ? pair : existing;
        const front = await imagePlayers(ctx, run.jobId, sides.frontIndex);
        const back = await imagePlayers(ctx, run.jobId, sides.backIndex);
        const mark = editMark(front.editVersion, back.editVersion);
        const held = editMarkOf(existing.readKey);
        if (moved || mark !== held) {
          const withdrawn = await withdrawForNewPhotos(ctx, run, existing);
          // A check's card on a set-aside pair: with no read in its key, the
          // sync matches it again once it is brought back.
          const readPart = withdrawn.checkChose ? "" : existing.readKey.slice(0, existing.readKey.length - held.length);
          const patch = { frontIndex: sides.frontIndex, backIndex: sides.backIndex, readKey: readPart + mark };
          await ctx.db.patch(existing._id, patch);
          byPair.set(pair._id, { ...withdrawn.row, ...patch });
        }
        continue;
      }
      const front = await imagePlayers(ctx, run.jobId, pair.frontIndex);
      const back = await imagePlayers(ctx, run.jobId, pair.backIndex);
      const players = [
        ...(pair.player ? [pair.player] : []),
        ...front.players,
        ...back.players,
      ].filter((p, i, all) => all.indexOf(p) === i);
      const read = {
        cardNumber: pair.cardNumber ?? back.cardNumber ?? front.cardNumber ?? null,
        players,
        team: pair.team ?? front.team ?? back.team ?? null,
      };
      const readPart = JSON.stringify([
        pair.frontIndex,
        pair.backIndex,
        read.cardNumber,
        read.players,
        read.team,
      ]);
      const mark = editMark(front.editVersion, back.editVersion);
      const readKey = readPart + mark;
      if (existing && existing.readKey === readKey) continue;
      if (matched >= INTAKE_MATCH_CHUNK) {
        more = true;
        break;
      }

      // NEO-939: new photos take back what the check read of the old ones.
      const newPhotos =
        existing !== undefined &&
        (existing.frontIndex !== pair.frontIndex ||
          existing.backIndex !== pair.backIndex ||
          editMarkOf(existing.readKey) !== mark);
      const withdrawn = newPhotos ? await withdrawForNewPhotos(ctx, run, existing) : null;
      const current = withdrawn ? withdrawn.row : existing;
      if (withdrawn) byPair.set(pair._id, withdrawn.row);
      const sides = { frontIndex: pair.frontIndex, backIndex: pair.backIndex, readKey };

      // NEO-939: a wide pair's answer is its check's, never this sync's.
      if (wide) {
        if (current) {
          await ctx.db.patch(current._id, sides);
          byPair.set(pair._id, { ...current, ...sides });
        } else {
          const id = await ctx.db.insert("intakeMatches", {
            runId: run._id,
            userId: run.userId,
            pairId: pair._id,
            ...sides,
            confidence: 0,
            band: "none",
            reason: "noMatch",
            candidates: [],
            variations: [],
            checkAttempt: 0,
          });
          const inserted = await ctx.db.get(id);
          if (inserted) byPair.set(pair._id, inserted);
        }
        matched += 1;
        continue;
      }

      // An edit that changed nothing the matcher reads keeps its answer, unless
      // that answer was a check's, withdrawn just now.
      const reread = !existing || existing.readKey.slice(0, existing.readKey.length - editMarkOf(existing.readKey).length) !== readPart;
      if (current && !reread && !withdrawn?.checkChose && existing?.versionBand === undefined) {
        await ctx.db.patch(current._id, { readKey });
        byPair.set(pair._id, { ...current, readKey });
        continue;
      }

      if (current && run.wasWide) await forgetWideCheckNotes(ctx, current._id);
      const answer = run.variantId
        ? matchIntakePair(read, await loadCards(), prefix)
        : null;
      const fields = {
        frontIndex: pair.frontIndex,
        backIndex: pair.backIndex,
        readKey,
        cardId: (answer?.cardId ?? undefined) as Id<"cardChecklist"> | undefined,
        confidence: answer?.confidence ?? 0,
        band: answer?.band ?? ("none" as const),
        reason: answer?.reason ?? ("noVariant" as const),
        candidates: (answer?.candidates ?? []) as Id<"cardChecklist">[],
        variations: (answer?.variations ?? []) as Id<"cardChecklist">[],
      };
      if (current) {
        // A different card drops "Different Cards" (NEO-1073) and (NEO-481) the
        // tile's own price: both were about the card the row named.
        const patch = {
          // NEO-939: a re-match leaves no verdict from a wide pick behind.
          versionBand: undefined,
          versionReason: undefined,
          decidedBy: undefined,
          groupKey: undefined,
          ...(current.cardId === fields.cardId
            ? fields
            : { ...fields, repeatIsSecondCopy: undefined, minPriceCents: undefined }),
        };
        await ctx.db.patch(current._id, patch);
        byPair.set(pair._id, { ...current, ...patch });
      } else {
        const id = await ctx.db.insert("intakeMatches", {
          runId: run._id,
          userId: run.userId,
          pairId: pair._id,
          ...fields,
          // NEO-939: waiting for its read from the start (`intakeShownCheckState`).
          ...(run.variantId ? { checkAttempt: 0 } : {}),
        });
        const inserted = await ctx.db.get(id);
        if (inserted) byPair.set(pair._id, inserted);
      }
      matched += 1;
    }

    if (matched > 0 || removed > 0) {
      await ctx.db.patch(run._id, { lastActivityAt: Date.now() });
    }
    if (more) {
      const fresh = await ctx.db.get(run._id);
      if (fresh) await queueSync(ctx, fresh);
    } else if (rowsWantingCheck(run, [...byPair.values()], pairs).length > 0) {
      await scheduleCheckQueue(ctx, run._id);
    }
    // NEO-1098: the prices of every checklist this run has matched a card in.
    if (!more) await schedulePriceReadsOnMatch(ctx, run, [...byPair.values()]);
    return { matched, removed, more };
  },
});
