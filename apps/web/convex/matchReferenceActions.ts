"use node";

/**
 * NEO-939 / NEO-976 — the parts of the references that need bytes: reading a
 * photo for the version check and measuring a Base photo's border colour. Also
 * the two armed walks: the repair of the stock references and the drain of the
 * old private rows. `stockReferences` rows are written by `stockReferences.ts`
 * only.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { callBorderValues } from "./adapters/preprocess";
import { MAX_COPY_PHOTO_BYTES } from "./copyPhotos";
import { getObjectBytes, r2Config } from "./lib/r2";
import {
  armedBy,
  BACKFILL_CONFIRM_TOKEN,
  BACKFILL_ENV_FLAG,
  backfillCountsFields,
  backfillPhaseValidator,
  DRAIN_CONFIRM_TOKEN,
  DRAIN_ENV_FLAG,
  LEGACY_REFERENCES_ENV,
  referencesFromPrivateScans,
  type BackfillPage,
} from "./matchReferences";
import { BORDERS_PER_JOB } from "./stockReferences";

/** A stored photo's bytes, or null. */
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

/** Measure one card's Base stock photo. "skipped" when it wants no numbers. */
export async function measureStockBorder(
  ctx: ActionCtx,
  cardId: Id<"cardChecklist">,
): Promise<"done" | "skipped" | "failed"> {
  try {
    const target: {
      photoId: Id<"catalogCardPhotos">;
      key: string;
      contentType: "image/jpeg" | "image/webp";
    } | null = await ctx.runQuery(internal.stockReferences.stockBorderTarget, { cardId });
    if (!target) return "skipped";
    const image = await photoBytes(target.key);
    if (!image) return "failed";
    const border = await callBorderValues(ctx, { image, contentType: target.contentType });
    if (!border.ok) {
      console.warn(`[stockReferences] border values failed (code ${border.failure.code})`);
      return "failed";
    }
    const saved: boolean = await ctx.runMutation(internal.stockReferences.saveStockBorder, {
      cardId,
      photoId: target.photoId,
      border: border.value,
    });
    return saved ? "done" : "skipped";
  } catch {
    // Never the error's words: a storage error's can carry the object's URL.
    console.warn("[stockReferences] border values failed");
    return "failed";
  }
}

/**
 * A job on `intakeCheckPool`, queued by `stockReferences` for Base photos with
 * no numbers: at most `BORDERS_PER_JOB`, one call at a time.
 */
export const computeStockReferenceBorders = internalAction({
  args: { cardIds: v.array(v.id("cardChecklist")) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    for (const cardId of args.cardIds.slice(0, BORDERS_PER_JOB)) await measureStockBorder(ctx, cardId);
    return null;
  },
});

/** A call stops after the first page that lands past this; re-run to resume. */
const TIME_BUDGET_MS = 150_000;

/**
 * Repair the stock references: write the missing or disagreeing ones, clear the
 * dead ones and measure missing Base border numbers. A DRY RUN unless armed:
 * set `ALLOW_MATCH_REFERENCE_BACKFILL=1` on the deployment and pass
 * `{"confirm":"BACKFILL"}`; remove the flag after. Resume with `phase` and
 * `cursor` until `complete`. Idempotent.
 */
export const backfillStockReferences = internalAction({
  args: {
    confirm: v.optional(v.string()),
    phase: v.optional(backfillPhaseValidator),
    cursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    armed: v.boolean(),
    message: v.string(),
    complete: v.boolean(),
    phase: v.optional(backfillPhaseValidator),
    cursor: v.optional(v.string()),
    ...backfillCountsFields,
    bordersComputed: v.number(),
    bordersFailed: v.number(),
  }),
  handler: async (ctx, args) => {
    const intendsToWrite = args.confirm === BACKFILL_CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !armedBy(BACKFILL_ENV_FLAG);
    const armed = intendsToWrite && !refusedForFlag;
    const startedAt = Date.now();
    const totals = {
      scanned: 0,
      inserted: 0,
      updated: 0,
      removed: 0,
      bordersNeeded: 0,
      bordersComputed: 0,
      bordersFailed: 0,
    };
    let phase: "photos" | "references" = args.phase ?? "photos";
    let cursor: string | null = args.cursor ?? null;
    let complete = false;
    while (!complete) {
      const page: BackfillPage = await ctx.runMutation(internal.matchReferences.backfillStockReferencesPage, {
        phase,
        cursor,
        apply: armed,
        ...(args.pageSize === undefined ? {} : { pageSize: args.pageSize }),
      });
      totals.scanned += page.scanned;
      totals.inserted += page.inserted;
      totals.updated += page.updated;
      totals.removed += page.removed;
      totals.bordersNeeded += page.bordersNeeded;
      if (armed) {
        for (const cardId of page.borderCardIds) {
          const outcome = await measureStockBorder(ctx, cardId);
          if (outcome === "done") totals.bordersComputed++;
          if (outcome === "failed") totals.bordersFailed++;
        }
      }
      cursor = page.continueCursor;
      if (page.isDone) {
        if (phase === "photos") {
          phase = "references";
          cursor = null;
        } else {
          complete = true;
        }
      }
      if (Date.now() - startedAt >= TIME_BUDGET_MS) break;
    }
    // One audit line: counts and flags only.
    console.log(JSON.stringify({ msg: "backfill_stock_references", armed, refusedForFlag, complete, ...totals }));
    return {
      armed,
      message: refusedForFlag
        ? `Refused: set ${BACKFILL_ENV_FLAG}=1 on this deployment, re-run, and remove it afterwards. Nothing was written.`
        : armed
          ? "Applied. Run the verify walk to confirm."
          : `Dry run: nothing written. Arm with ${BACKFILL_ENV_FLAG}=1 and re-run with {"confirm":"${BACKFILL_CONFIRM_TOKEN}"}.`,
      complete,
      ...(complete ? {} : { phase, ...(cursor === null ? {} : { cursor }) }),
      ...totals,
    };
  },
});

/**
 * Delete the old private reference rows (`matchReferences`). A DRY RUN unless
 * armed: set `ALLOW_MATCH_REFERENCE_DRAIN=1` on the deployment and pass
 * `{"confirm":"DRAIN"}`; remove the flag after. Refused while
 * `MATCH_REFERENCES_LEGACY` is "true", when the check still reads them.
 * Resume by running it again (a dry run takes `cursor`) until `complete`.
 */
export const drainMatchReferences = internalAction({
  args: {
    confirm: v.optional(v.string()),
    cursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    armed: v.boolean(),
    message: v.string(),
    complete: v.boolean(),
    cursor: v.optional(v.string()),
    found: v.number(),
    deleted: v.number(),
  }),
  handler: async (ctx, args) => {
    const intendsToWrite = args.confirm === DRAIN_CONFIRM_TOKEN;
    const refusedForSwitch = intendsToWrite && referencesFromPrivateScans();
    const refusedForFlag = intendsToWrite && !armedBy(DRAIN_ENV_FLAG);
    const armed = intendsToWrite && !refusedForSwitch && !refusedForFlag;
    const refused = refusedForSwitch || refusedForFlag;
    const startedAt = Date.now();
    let found = 0;
    let cursor: string | null = args.cursor ?? null;
    let complete = false;
    // A refused run reads nothing.
    while (!refused && !complete) {
      const page: { found: number; isDone: boolean; continueCursor: string } = await ctx.runMutation(
        internal.matchReferences.drainMatchReferencesPage,
        { apply: armed, cursor, ...(args.pageSize === undefined ? {} : { pageSize: args.pageSize }) },
      );
      found += page.found;
      cursor = armed ? null : page.continueCursor;
      complete = page.isDone;
      if (Date.now() - startedAt >= TIME_BUDGET_MS) break;
    }
    const deleted = armed ? found : 0;
    console.log(
      JSON.stringify({ msg: "drain_match_references", armed, refusedForFlag, refusedForSwitch, complete, found, deleted }),
    );
    return {
      armed,
      message: refusedForSwitch
        ? `Refused: ${LEGACY_REFERENCES_ENV} is on, so the check still reads these rows. Nothing was deleted.`
        : refusedForFlag
          ? `Refused: set ${DRAIN_ENV_FLAG}=1 on this deployment, re-run, and remove it afterwards. Nothing was deleted.`
          : armed
            ? "Applied."
            : `Dry run: nothing deleted. Arm with ${DRAIN_ENV_FLAG}=1 and re-run with {"confirm":"${DRAIN_CONFIRM_TOKEN}"}.`,
      complete,
      ...(complete || cursor === null ? {} : { cursor }),
      found,
      deleted,
    };
  },
});
