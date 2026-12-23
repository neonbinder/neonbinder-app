"use node";

/**
 * NEO-939 — the parts of the reference scans that need bytes: reading a scan
 * for the version check, measuring a Base scan's border colour, and the armed
 * backfill. Rows are written by `matchReferences.ts` only.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { callBorderValues } from "./adapters/preprocess";
import { MAX_COPY_PHOTO_BYTES } from "./copyPhotos";
import { getObjectBytes, r2Config } from "./lib/r2";
import {
  BACKFILL_CONFIRM_TOKEN,
  BACKFILL_ENV_FLAG,
  backfillArmed,
  backfillCountsFields,
  type BackfillPage,
} from "./matchReferences";

/** A stored copy photo's bytes, or null. */
async function photoBytes(key: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const config = r2Config();
  if (!config) return null;
  const read = await getObjectBytes(config, key, { maxBytes: MAX_COPY_PHOTO_BYTES });
  return read.kind === "ok" && read.bytes.byteLength > 0 ? new Uint8Array(read.bytes) : null;
}

/**
 * The version check's references with their bytes: the best one per checklist
 * (`matchReferenceReads.referencesForCheck`), for `shuffleVersions`. One that
 * can't be read is left out; the check runs without it.
 */
export async function readCheckReferences(
  ctx: ActionCtx,
  args: { checklistIds: Id<"selectorOptions">[]; excludeCardIds: Id<"cardChecklist">[] },
): Promise<
  Array<{ checklistId: Id<"selectorOptions">; image: Uint8Array<ArrayBuffer>; contentType: "image/jpeg" | "image/webp" }>
> {
  const found: Array<{ checklistId: Id<"selectorOptions">; key: string; contentType: "image/jpeg" | "image/webp" }> =
    await ctx.runQuery(internal.matchReferenceReads.referencesForCheck, args);
  const read = await Promise.all(
    found.map(async ({ checklistId, key, contentType }) => {
      const image = await photoBytes(key);
      return image ? [{ checklistId, image, contentType }] : [];
    }),
  );
  return read.flat();
}

/** Measure one copy's Base scan. "skipped" when it wants no numbers. */
async function measure(ctx: ActionCtx, copyId: Id<"collectionCopies">): Promise<"done" | "skipped" | "failed"> {
  try {
    const target: {
      photoId: Id<"collectionCopyPhotos">;
      key: string;
      contentType: "image/jpeg" | "image/webp";
    } | null = await ctx.runQuery(internal.matchReferences.borderTarget, { copyId });
    if (!target) return "skipped";
    const image = await photoBytes(target.key);
    if (!image) return "failed";
    const border = await callBorderValues(ctx, { image, contentType: target.contentType });
    if (!border.ok) {
      console.warn(`[matchReferences] border values failed (code ${border.failure.code})`);
      return "failed";
    }
    const saved: boolean = await ctx.runMutation(internal.matchReferences.saveBorder, {
      copyId,
      photoId: target.photoId,
      border: border.value,
    });
    return saved ? "done" : "skipped";
  } catch {
    // Never the error's words: a storage error's can carry the object's URL.
    console.warn("[matchReferences] border values failed");
    return "failed";
  }
}

/** Scans one `computeMatchReferenceBorders` run measures before it hands on. */
const BORDERS_PER_RUN = 20;

/** Scheduled by the writer for Base scans with no numbers. One call at a time. */
export const computeMatchReferenceBorders = internalAction({
  args: { copyIds: v.array(v.id("collectionCopies")) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    for (const copyId of args.copyIds.slice(0, BORDERS_PER_RUN)) await measure(ctx, copyId);
    if (args.copyIds.length > BORDERS_PER_RUN) {
      await ctx.scheduler.runAfter(0, internal.matchReferenceActions.computeMatchReferenceBorders, {
        copyIds: args.copyIds.slice(BORDERS_PER_RUN),
      });
    }
    return null;
  },
});

/** A call stops after the first page that lands past this; re-run to resume. */
const TIME_BUDGET_MS = 150_000;

/**
 * Fill `matchReferences` for copies photographed before it existed, oldest
 * photo first. A DRY RUN unless armed: set `ALLOW_MATCH_REFERENCE_BACKFILL=1`
 * on the deployment and pass `{"confirm":"BACKFILL"}`; remove the flag after.
 *
 * `excludeCopyIds` get no row and are counted; pass them on every call. Resume
 * with `cursor` until `complete`. Missing Base border numbers are measured one
 * at a time between pages. Idempotent: a second run inserts nothing, and picks
 * up any measurement that failed.
 */
export const backfillMatchReferences = internalAction({
  args: {
    confirm: v.optional(v.string()),
    cursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
    excludeCopyIds: v.optional(v.array(v.id("collectionCopies"))),
  },
  returns: v.object({
    armed: v.boolean(),
    message: v.string(),
    complete: v.boolean(),
    cursor: v.optional(v.string()),
    ...backfillCountsFields,
    bordersComputed: v.number(),
    bordersFailed: v.number(),
  }),
  handler: async (ctx, args) => {
    const intendsToWrite = args.confirm === BACKFILL_CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !backfillArmed();
    const armed = intendsToWrite && !refusedForFlag;
    const startedAt = Date.now();
    const totals = {
      scanned: 0,
      fronts: 0,
      excluded: 0,
      inserted: 0,
      updated: 0,
      removed: 0,
      unchanged: 0,
      notEligible: 0,
      bordersNeeded: 0,
      bordersComputed: 0,
      bordersFailed: 0,
    };
    let cursor: string | null = args.cursor ?? null;
    let complete = false;
    while (!complete) {
      const page: BackfillPage = await ctx.runMutation(internal.matchReferences.backfillMatchReferencesPage, {
        cursor,
        apply: armed,
        excludeCopyIds: args.excludeCopyIds ?? [],
        ...(args.pageSize === undefined ? {} : { pageSize: args.pageSize }),
      });
      totals.scanned += page.scanned;
      totals.fronts += page.fronts;
      totals.excluded += page.excluded;
      totals.inserted += page.inserted;
      totals.updated += page.updated;
      totals.removed += page.removed;
      totals.unchanged += page.unchanged;
      totals.notEligible += page.notEligible;
      totals.bordersNeeded += page.bordersNeeded;
      if (armed) {
        for (const copyId of page.borderCopyIds) {
          const outcome = await measure(ctx, copyId);
          if (outcome === "done") totals.bordersComputed++;
          if (outcome === "failed") totals.bordersFailed++;
        }
      }
      cursor = page.continueCursor;
      complete = page.isDone;
      if (Date.now() - startedAt >= TIME_BUDGET_MS) break;
    }
    // One audit line: counts and flags only.
    console.log(JSON.stringify({ msg: "backfill_match_references", armed, refusedForFlag, complete, ...totals }));
    return {
      armed,
      message: refusedForFlag
        ? `Refused: set ${BACKFILL_ENV_FLAG}=1 on this deployment, re-run, and remove it afterwards. Nothing was written.`
        : armed
          ? "Applied. Run the verify walk to confirm."
          : `Dry run: nothing written. Arm with ${BACKFILL_ENV_FLAG}=1 and re-run with {"confirm":"${BACKFILL_CONFIRM_TOKEN}"}.`,
      complete,
      ...(complete || cursor === null ? {} : { cursor }),
      ...totals,
    };
  },
});
