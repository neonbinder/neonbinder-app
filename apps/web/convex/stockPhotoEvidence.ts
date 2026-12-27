/**
 * NEO-976 — what a collector's photo says about its version, worked out when a
 * stock photo is made from it (`catalogPhotos.commitRender`) and kept on that
 * stock photo (`catalogCardPhotos.evidence`, `scanBorder`, `fromScan`).
 *
 * The rules are NEO-939's, moved here from `matchReferences.ts` as they were:
 * how sure NB is that the scan shows its version (`MATCH_REFERENCE_TIER`), from
 * the pair that saved the copy (`intakeMatches.by_saved_copy`). Only the pair's
 * own front scan, or an edit of it, can earn a tier (`isPairScan`): a hand
 * upload, the pair's back scan and a copy with no intake pair get none. Then,
 * in this order:
 *
 * | Stored state | Tier |
 * |---|---|
 * | the photo's card is not the pair's card (the version was changed since) | collector |
 * | the pair was picked by the collector (`byUser`) | collector |
 * | no `versionBand`, its check weighed versions (a wide answer kept into one checklist) | keptMatched |
 * | no `versionBand` (a run on one checklist) | singleChecklist |
 * | `versionBand` likelyBase or checkThis | none |
 * | matched, `decidedBy` serial or printedName | printed |
 * | matched, anything else | keptMatched |
 *
 * A stock photo with no tier may still be live. It ranks last until an admin
 * approves it (`STOCK_REFERENCE_RANK`).
 */

import type { Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { BORDER_VALUE_COUNT } from "./lib/borderDistance";
import { MATCH_REFERENCE_TIER, type matchReferenceTierValidator } from "./schema";

export type MatchReferenceTier = Infer<typeof matchReferenceTierValidator>;

type PhotoRow = Doc<"collectionCopyPhotos">;
type MatchRow = Doc<"intakeMatches">;
/** The line a photo is on. It may be gone (sold), so it is known by its photo. */
type SavedLine = { _id: Id<"collectionCopies">; ownerId: string };

/** Runs of one job, and pairs of one run, read to find a restored copy's pair. */
const RECOVERY_RUNS = 5;
const RECOVERY_PAIRS = 1000;

/** Whether a copy photo came off an Add Cards scan (a hand edit of one included). */
export function isScanPhoto(photo: Pick<PhotoRow, "source" | "scan">): boolean {
  // `source` alone: a scan saved before photos named theirs (NEO-481).
  return photo.source === "intake" || photo.scan !== undefined;
}

/** One job's saved pairs, as far as this call has read them. */
type JobPairs = {
  runIds: Array<Id<"intakeRuns">>;
  /** The run being read, the last `_creationTime` read in it and how many. */
  run: number;
  after: number;
  read: number;
  /** The first saved pair seen for each scanned entry. */
  byEntry: Map<number, MatchRow>;
};

/** Keyed on `ctx.db`, which is one per function call: nothing outlives it. */
const jobPairsOfCall = new WeakMap<object, Map<string, JobPairs>>();

/** The saved pair of the owner's job that scanned this entry, read no further than that. */
async function pairOfScan(
  ctx: Pick<QueryCtx, "db">,
  ownerId: string,
  scan: NonNullable<PhotoRow["scan"]>,
): Promise<MatchRow | null> {
  let jobs = jobPairsOfCall.get(ctx.db);
  if (!jobs) jobPairsOfCall.set(ctx.db, (jobs = new Map()));
  const key = JSON.stringify([ownerId, scan.jobId]);
  let job = jobs.get(key);
  if (!job) {
    const runs = await ctx.db
      .query("intakeRuns")
      .withIndex("by_job", (q) => q.eq("jobId", scan.jobId))
      .take(RECOVERY_RUNS);
    const runIds = runs.filter((run) => run.userId === ownerId).map((run) => run._id);
    jobs.set(key, (job = { runIds, run: 0, after: 0, read: 0, byEntry: new Map() }));
  }
  const known = job.byEntry.get(scan.entryIndex);
  if (known) return known;
  while (job.run < job.runIds.length) {
    const runId = job.runIds[job.run];
    const after = job.after;
    const rows = ctx.db
      .query("intakeMatches")
      .withIndex("by_run", (q) => q.eq("runId", runId).gt("_creationTime", after));
    for await (const pair of rows) {
      job.after = pair._creationTime;
      job.read++;
      if (pair.savedCopyId !== undefined) {
        for (const entry of [pair.frontIndex, pair.backIndex]) {
          if (!job.byEntry.has(entry)) job.byEntry.set(entry, pair);
        }
      }
      const found = job.byEntry.get(scan.entryIndex);
      if (found) return found;
      if (job.read >= RECOVERY_PAIRS) break;
    }
    job.run++;
    job.after = 0;
    job.read = 0;
  }
  return null;
}

/**
 * The intake pair that saved the copy. A line put back by an Undo is a new row
 * the pair does not name, so a scan's photo leads back to it through the job
 * and entry it was made from.
 *
 * NEO-974 — a split save puts one pair's scans on two lines. One scan is one
 * reference: `savedCopyId`'s line holds it, so while that line stands the run
 * home's line (or one Undo put back) is given no pair.
 */
async function intakeOf(
  ctx: Pick<QueryCtx, "db">,
  copy: SavedLine,
  front: PhotoRow,
): Promise<MatchRow | null> {
  const saved = await ctx.db
    .query("intakeMatches")
    .withIndex("by_saved_copy", (q) => q.eq("savedCopyId", copy._id))
    .first();
  if (saved) return saved;
  const pair =
    (await ctx.db
      .query("intakeMatches")
      .withIndex("by_saved_rest_copy", (q) => q.eq("savedRestCopyId", copy._id))
      .first()) ?? (front.scan ? await pairOfScan(ctx, copy.ownerId, front.scan) : null);
  if (pair?.savedRestCopyId && pair.savedCopyId && (await ctx.db.get(pair.savedCopyId))) return null;
  return pair;
}

/** Whether a front photo is the pair's own front scan, or an edit of it (an edit keeps `scan`). */
function isPairScan(pair: Pick<MatchRow, "frontIndex">, front: Pick<PhotoRow, "scan">): boolean {
  return front.scan !== undefined && front.scan.entryIndex === pair.frontIndex;
}

/** The tier table in the header. Null: not a reference. */
export function referenceTier(
  pair: Pick<MatchRow, "cardId" | "byUser" | "versionBand" | "decidedBy" | "frontIndex"> | null,
  cardId: Id<"cardChecklist">,
  front: Pick<PhotoRow, "scan">,
  /** The pair's check weighed versions (`wideCheckDecided`). */
  wideDecided = false,
): MatchReferenceTier | null {
  if (!pair || !isPairScan(pair, front)) return null;
  if (pair.cardId !== cardId || pair.byUser) return MATCH_REFERENCE_TIER.collector;
  if (pair.versionBand === undefined) {
    // Narrowing to one checklist clears a Matched pair's band, not its check.
    return wideDecided ? MATCH_REFERENCE_TIER.keptMatched : MATCH_REFERENCE_TIER.singleChecklist;
  }
  if (pair.versionBand !== "matched") return null;
  return pair.decidedBy === "serial" || pair.decidedBy === "printedName"
    ? MATCH_REFERENCE_TIER.printed
    : MATCH_REFERENCE_TIER.keptMatched;
}

/** Whether a wide check decided the pair's card: only one weighs versions. */
async function wideCheckDecided(ctx: Pick<QueryCtx, "db">, pair: MatchRow | null): Promise<boolean> {
  if (!pair || pair.versionBand !== undefined || pair.byUser) return false;
  const check = await ctx.db
    .query("intakePairChecks")
    .withIndex("by_match", (q) => q.eq("matchId", pair._id))
    .first();
  return check?.versions !== undefined;
}

/**
 * The border numbers the pair's check measured, when the front photo is that
 * very scan: not swapped to the back scan, hand edited or uploaded.
 */
async function checkedBorder(
  ctx: Pick<QueryCtx, "db">,
  pair: MatchRow | null,
  front: PhotoRow,
): Promise<number[] | undefined> {
  if (!pair || front.source !== "intake" || front.scan?.entryIndex !== pair.frontIndex) return undefined;
  const check = await ctx.db
    .query("intakePairChecks")
    .withIndex("by_match", (q) => q.eq("matchId", pair._id))
    .first();
  return check?.border?.length === BORDER_VALUE_COUNT ? check.border : undefined;
}

/** What a stock photo made from this copy photo for this card keeps about it. */
export async function stockPhotoEvidence(
  ctx: Pick<QueryCtx, "db">,
  photo: PhotoRow,
  cardId: Id<"cardChecklist">,
): Promise<Pick<Doc<"catalogCardPhotos">, "fromScan" | "evidence" | "scanBorder">> {
  if (!isScanPhoto(photo)) return {};
  const pair = await intakeOf(ctx, { _id: photo.copyId, ownerId: photo.ownerId }, photo);
  const tier = referenceTier(pair, cardId, photo, await wideCheckDecided(ctx, pair));
  const border = await checkedBorder(ctx, pair, photo);
  return {
    fromScan: true,
    ...(tier !== null ? { evidence: tier } : {}),
    ...(border ? { scanBorder: border } : {}),
  };
}
