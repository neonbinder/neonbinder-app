/**
 * NEO-939 — the check of one scanned pair: read it, find the card, work out the
 * version, and write the answer on the pair's match row. This module holds the
 * entry points the intake run calls and every write; the reads are
 * `intakeIdentifyReads.ts` and the queued jobs `intakeIdentifyActions.ts`.
 *
 * THE CHAIN, on `intakeCheckPool`, one model call a job:
 *
 *   read    the printed facts (skipped when already stored), then, on a wide
 *           run, the find and every rule that needs no model
 *   haiku   when several versions are left
 *   sonnet  when Haiku's answer met no bar
 *
 * `checkState`: absent = never checked, or withdrawn; "pending" = in the chain;
 * "done"; "failed"; "capped". `checkAttempt` goes up each time a check is
 * queued, so a job from an earlier try does nothing.
 *
 * A run on one checklist only reads (the serial number and the border): its
 * match, band and reason are the single-checklist matcher's and are never
 * touched here.
 *
 * STUCK CHECKS: a job that fails or crashes comes back through
 * `onCheckJobDone` and is tried again a bounded number of times; one that never
 * comes back is failed by `expireIntakeChecks`, as a saved pair's photos are
 * (`intakeRuns.expireIntakePhotoAttach`). A late answer still lands.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, query, type MutationCtx } from "./_generated/server";
import { getCurrentUserId } from "./auth";
import { takeIntakeChecks } from "./intakeCheckLimits";
import { intakeCheckPool } from "./intakeCheckPool";
import { isWideCheck, loadIntakeCheck, pairCheckOf } from "./intakeIdentifyReads";
import { INTAKE_MAX_CANDIDATES, intakeRepeatChanges, intakeSavedPairOwns } from "./lib/intakeMatch";
import { resolveIntakeThresholds } from "./lib/intakeThresholds";
import { parseSerial } from "./lib/intakeVerdict";
import { findSetForSelectorOption } from "./lib/selectorAncestry";
import {
  intakeDecidedByValidator,
  intakePairReadValidator,
  intakeVersionBandValidator,
  intakeVersionReasonValidator,
} from "./schema";
import { intakeCheckStoppedEvent, intakeVersionShownEvent, type IntakePickLevel } from "./usageEvents";

/** Times one pair may be queued for a check; past it, the pair is "capped". */
export const MAX_INTAKE_CHECK_ATTEMPTS = 10;
/** Times one job of the chain is run before the check fails. */
export const INTAKE_CHECK_STEP_TRIES = 4;
/** Wait before a job's second try; doubles from there. */
export const INTAKE_CHECK_BACKOFF_MS = 5_000;
/**
 * How long a check may stay "pending" before it counts as failed. The clock
 * starts at the queue, so it has to outlast a big run behind the pool.
 */
export const INTAKE_CHECK_TIMEOUT_MS = 2 * 60 * 60 * 1000;
/** Pairs one call may queue: the intake sync's chunk. */
export const INTAKE_CHECK_QUEUE_MAX = 200;
/** `collection.ts`'s limit on a copy's serial number. */
const MAX_SERIAL_CHARS = 20;
/** Variations offered with a card, as `intakeRuns.pickIntakeCard` offers them. */
const MAX_VARIATIONS = 50;

const stepValidator = v.union(v.literal("read"), v.literal("haiku"), v.literal("sonnet"));
type CheckStep = "read" | "haiku" | "sonnet";

// ───────────────────────────────────────────────────────────────────────────
// The wide-pick switch
// ───────────────────────────────────────────────────────────────────────────

/** Whether a collector may pick above a single checklist on this deployment. */
export function intakeWidePicksOn(env: Readonly<Record<string, string | undefined>>): boolean {
  // Test deployments always have it, so the specs run while production is off.
  return resolveIntakeThresholds(env).widePicksEnabled || !!env.TESTING_RESET_SECRET;
}

export const widePicksAvailable = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    if (!(await getCurrentUserId(ctx))) return false;
    return intakeWidePicksOn(process.env);
  },
});

// ───────────────────────────────────────────────────────────────────────────
// What a row holds
// ───────────────────────────────────────────────────────────────────────────

type Row = Doc<"intakeMatches">;
type Run = Doc<"intakeRuns">;

const WITHDRAWN = {
  checkState: undefined,
  versionBand: undefined,
  versionReason: undefined,
  decidedBy: undefined,
  groupKey: undefined,
} as const;

/** No card, in the words an older screen reads. A tile's price is its card's. */
function noCard(row: Row) {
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

/** The serial number a read gives a copy, when it is one (`parseSerial`). */
function serialOf(read: Doc<"intakePairChecks">["read"]): string | undefined {
  const serial = read?.serial?.trim();
  return serial && serial.length <= MAX_SERIAL_CHARS && parseSerial(serial) ? serial : undefined;
}

/** Fill the row's serial from the read, unless it has been filled or cleared. */
async function fillSerial(ctx: MutationCtx, row: Row, read: Doc<"intakePairChecks">["read"]) {
  const serial = serialOf(read);
  if (row.serialNumber === undefined && serial) await ctx.db.patch(row._id, { serialNumber: serial });
}

/** Forget what an earlier try weighed; `keepRead` while the photos are the same. */
async function clearCheckWork(
  ctx: MutationCtx,
  stored: Doc<"intakePairChecks">,
  keepRead: boolean,
): Promise<void> {
  if (!keepRead) {
    await ctx.db.delete(stored._id);
    return;
  }
  await ctx.db.patch(stored._id, {
    versions: undefined,
    tiedSetIds: undefined,
    sure: undefined,
    runnerUpChecklistId: undefined,
  });
}

// ───────────────────────────────────────────────────────────────────────────
// Repeat flags
//
// A check writes one row at a time, so it flags repeats itself, in the same
// transaction, and queues no sync of the whole run.
// ───────────────────────────────────────────────────────────────────────────

/**
 * Write the flags `rows` of `run` should carry. A "second copy" answer was
 * about the old repeat.
 */
export async function writeRepeatFlags(ctx: MutationCtx, rows: ReadonlyArray<Row>, run: Run | null): Promise<void> {
  const savedOwns = !!run && intakeSavedPairOwns(run);
  for (const { row, repeatOfPairId, keepAnswer } of intakeRepeatChanges(rows, savedOwns)) {
    await ctx.db.patch(row._id, { repeatOfPairId, ...(keepAnswer ? {} : { repeatIsSecondCopy: undefined }) });
  }
}

/**
 * Flag the repeats of these cards, as the sync would: it reads only the rows
 * that name each one, and like the sync leaves out a row whose pair is gone.
 */
export async function reflagCardRepeats(
  ctx: MutationCtx,
  runId: Id<"intakeRuns">,
  cardIds: Iterable<Id<"cardChecklist"> | undefined>,
): Promise<void> {
  const run = await ctx.db.get(runId);
  for (const cardId of new Set(cardIds)) {
    if (!cardId) continue;
    const rows = await ctx.db
      .query("intakeMatches")
      .withIndex("by_run_and_card", (q) => q.eq("runId", runId).eq("cardId", cardId))
      .collect();
    const paired: Row[] = [];
    for (const row of rows) if (await ctx.db.get(row.pairId)) paired.push(row);
    await writeRepeatFlags(ctx, paired, run);
  }
}

/**
 * One row's card went from `before.cardId` to `cardId` (undefined: none). Call
 * after the write, with the row as it was.
 */
export async function reflagRepeats(
  ctx: MutationCtx,
  before: Row,
  cardId: Id<"cardChecklist"> | undefined,
): Promise<void> {
  if (before.cardId === cardId) return;
  // With no card it repeats nothing.
  if (!cardId && before.repeatOfPairId && (await ctx.db.get(before.pairId))) {
    await ctx.db.patch(before._id, { repeatOfPairId: undefined, repeatIsSecondCopy: undefined });
  }
  await reflagCardRepeats(ctx, before.runId, [before.cardId, cardId]);
}

/** A check that will not finish. A wide pair becomes Check this. */
async function stopCheck(ctx: MutationCtx, row: Row, wide: boolean, outcome: "failed" | "capped") {
  await ctx.db.patch(row._id, {
    checkState: outcome,
    ...(wide && !row.byUser
      ? {
          versionBand: "checkThis" as const,
          // "lookupFailed" is the one Try again is offered on.
          versionReason: outcome === "failed" ? ("lookupFailed" as const) : undefined,
          decidedBy: undefined,
          groupKey: undefined,
          ...noCard(row),
        }
      : {}),
  });
  if (wide && !row.byUser) await reflagRepeats(ctx, row, undefined);
}

/** Stop a pending check as failed, and say so once. */
async function failCheck(ctx: MutationCtx, row: Row, wide: boolean, code: string): Promise<void> {
  if (row.checkState !== "pending") return;
  await stopCheck(ctx, row, wide, "failed");
  console.warn(JSON.stringify({ msg: "intake_check_failed", code }));
  await intakeCheckStoppedEvent(ctx, row.userId, { outcome: "failed", cards: 1 });
}

// ───────────────────────────────────────────────────────────────────────────
// Entry points for the intake run (plain functions, called in its mutations)
// ───────────────────────────────────────────────────────────────────────────

/**
 * What a request for one pair's check came to. "settled": the stored read
 * answered it with no new call. "limit": this pair has used all its tries.
 */
export type IntakeCheckRequest = "queued" | "settled" | "capped" | "limit" | "notNeeded";

async function enqueueStep(
  ctx: MutationCtx,
  step: CheckStep,
  matchId: Id<"intakeMatches">,
  attempt: number,
  tries: number,
  runAfter?: number,
): Promise<void> {
  const jobs = {
    read: internal.intakeIdentifyActions.readPair,
    haiku: internal.intakeIdentifyActions.checkHaiku,
    sonnet: internal.intakeIdentifyActions.checkSonnet,
  };
  await intakeCheckPool.enqueueAction(
    ctx,
    jobs[step],
    { matchId, attempt, tries },
    {
      onComplete: internal.intakeIdentify.onCheckJobDone,
      context: { matchId, attempt, step, tries },
      ...(runAfter !== undefined ? { runAfter } : {}),
    },
  );
}

async function runRow(ctx: MutationCtx, run: Run, pairId: Id<"placeholderPairs">): Promise<Row | null> {
  const row = await ctx.db
    .query("intakeMatches")
    .withIndex("by_pair", (q) => q.eq("pairId", pairId))
    .first();
  return row && row.runId === run._id && row.userId === run.userId ? row : null;
}

/**
 * Queue the checks of a run's pairs that have none: new rows and withdrawn
 * ones. Safe to call again with the same pairs. Saved and set-aside pairs are
 * left alone, and on a wide run so is one whose card the collector picked.
 *
 * Today's allowance is taken once for the whole call; the pairs it does not
 * cover are "capped". The match rows must exist already.
 */
export async function queueIntakeChecks(
  ctx: MutationCtx,
  run: Run,
  pairIds: ReadonlyArray<Id<"placeholderPairs">>,
): Promise<{ queued: number; capped: number; settled: number }> {
  if (pairIds.length > INTAKE_CHECK_QUEUE_MAX) {
    throw new Error(`Queue at most ${INTAKE_CHECK_QUEUE_MAX} card checks at once`);
  }
  let settled = 0;
  const underCap: Array<{ row: Row; wide: boolean; stored: Doc<"intakePairChecks"> | null }> = [];
  const overCap: typeof underCap = [];
  for (const pairId of new Set(pairIds)) {
    const row = await runRow(ctx, run, pairId);
    if (!row || row.savedAt !== undefined || row.setAside || row.checkState !== undefined) continue;
    const wide = isWideCheck(run, row);
    if (wide && row.byUser) continue;
    const stored = await pairCheckOf(ctx, row._id);
    // One checklist wants only the read, and it has it.
    if (!wide && stored?.read) {
      await fillSerial(ctx, row, stored.read);
      await ctx.db.patch(row._id, { checkState: "done" });
      settled += 1;
      continue;
    }
    ((row.checkAttempt ?? 0) < MAX_INTAKE_CHECK_ATTEMPTS ? underCap : overCap).push({ row, wide, stored });
  }

  const granted = underCap.length > 0 ? await takeIntakeChecks(ctx, run.userId, underCap.length) : 0;
  const checks: Array<{ matchId: Id<"intakeMatches">; attempt: number }> = [];
  for (const { row, stored } of underCap.slice(0, granted)) {
    const attempt = (row.checkAttempt ?? 0) + 1;
    await ctx.db.patch(row._id, { checkState: "pending", checkAttempt: attempt });
    if (stored) await clearCheckWork(ctx, stored, true);
    await enqueueStep(ctx, "read", row._id, attempt, 1);
    checks.push({ matchId: row._id, attempt });
  }
  if (checks.length > 0) {
    await ctx.scheduler.runAfter(INTAKE_CHECK_TIMEOUT_MS, internal.intakeIdentify.expireIntakeChecks, {
      checks,
    });
  }

  const capped = [...underCap.slice(granted), ...overCap];
  for (const { row, wide } of capped) await stopCheck(ctx, row, wide, "capped");
  if (capped.length > 0) {
    await intakeCheckStoppedEvent(ctx, run.userId, { outcome: "capped", cards: capped.length });
  }
  return { queued: checks.length, capped: capped.length, settled };
}

/** Withdraw the row's check and queue it again. */
async function requeue(ctx: MutationCtx, run: Run, row: Row): Promise<IntakeCheckRequest> {
  const clears = row.versionBand !== undefined && !row.byUser;
  await ctx.db.patch(row._id, { ...WITHDRAWN, ...(clears ? noCard(row) : {}) });
  if (clears) await reflagRepeats(ctx, row, undefined);
  const result = await queueIntakeChecks(ctx, run, [row.pairId]);
  if (result.queued) return "queued";
  if (result.settled) return "settled";
  return result.capped ? "capped" : "notNeeded";
}

/**
 * Why Try again would do nothing for this row, or null when it would queue the
 * check: the one rule `retryIntakeCheck` and a listed row's `canRetry` share.
 */
export function intakeRetryRefusal(run: Run, row: Row): "notNeeded" | "limit" | null {
  if (row.savedAt !== undefined || row.setAside) return "notNeeded";
  const stopped =
    row.checkState === "failed" ||
    row.checkState === "capped" ||
    // A kept wide verdict on a single checklist has no lookup to run again.
    (row.checkState === "done" && row.versionReason === "lookupFailed" && isWideCheck(run, row));
  if (!stopped || (isWideCheck(run, row) && row.byUser)) return "notNeeded";
  return (row.checkAttempt ?? 0) >= MAX_INTAKE_CHECK_ATTEMPTS ? "limit" : null;
}

/**
 * Try again, for a pair whose check failed, was capped, or could not finish
 * its lookup. The stored read is used again.
 */
export async function retryIntakeCheck(
  ctx: MutationCtx,
  run: Run,
  pairId: Id<"placeholderPairs">,
): Promise<IntakeCheckRequest> {
  const row = await runRow(ctx, run, pairId);
  if (!row) return "notNeeded";
  return intakeRetryRefusal(run, row) ?? (await requeue(ctx, run, row));
}

/**
 * "Look in all <sport>": check one pair of a wide run again, inside `scope`
 * instead of the run's pick. The stored read is used again.
 */
export async function lookWiderIntakeCheck(
  ctx: MutationCtx,
  run: Run,
  pairId: Id<"placeholderPairs">,
  scope: NonNullable<Run["scope"]>,
): Promise<IntakeCheckRequest> {
  if (run.variantId !== undefined || run.scope === undefined) return "notNeeded";
  const row = await runRow(ctx, run, pairId);
  if (!row || row.savedAt !== undefined || row.setAside || row.byUser) return "notNeeded";
  if (scope.kind === "row" && !(await ctx.db.get(scope.rowId))) return "notNeeded";
  if ((row.checkAttempt ?? 0) >= MAX_INTAKE_CHECK_ATTEMPTS) return "limit";
  await ctx.db.patch(row._id, { scope });
  return await requeue(ctx, run, { ...row, scope });
}

/**
 * Take back what the checks of a run said, because the photos ("images") or
 * the run's pick ("pick") changed. Jobs in flight then do nothing. Saved pairs
 * are left alone. `pairIds` left out means every pair of the run.
 *
 * "images" forgets the read too; "pick" keeps it and drops each pair's own
 * "Look in all". Nothing is queued: call `queueIntakeChecks` after.
 */
export async function invalidateIntakeChecks(
  ctx: MutationCtx,
  run: Run,
  why: "images" | "pick",
  pairIds?: ReadonlyArray<Id<"placeholderPairs">>,
): Promise<number> {
  const rows = pairIds
    ? await Promise.all([...new Set(pairIds)].map((pairId) => runRow(ctx, run, pairId)))
    : await ctx.db
        .query("intakeMatches")
        .withIndex("by_run", (q) => q.eq("runId", run._id))
        .collect();
  let invalidated = 0;
  for (const row of rows) {
    if (!row || row.savedAt !== undefined) continue;
    await ctx.db.patch(row._id, {
      ...WITHDRAWN,
      ...(row.versionBand !== undefined && !row.byUser ? noCard(row) : {}),
      ...(why === "pick" ? { scope: undefined } : {}),
    });
    const stored = await pairCheckOf(ctx, row._id);
    if (stored) await clearCheckWork(ctx, stored, why === "pick");
    invalidated += 1;
  }
  return invalidated;
}

/**
 * For a single checklist matching a pair again: what a wide check weighed no
 * longer stands behind the row's answer (`stockPhotoEvidence` reads it). The read
 * stays.
 */
export async function forgetWideCheckNotes(ctx: MutationCtx, matchId: Id<"intakeMatches">): Promise<void> {
  const stored = await pairCheckOf(ctx, matchId);
  if (stored?.versions !== undefined) await clearCheckWork(ctx, stored, true);
}

/** For whatever deletes a match row: its check notes go with it. */
export async function deleteIntakeCheck(ctx: MutationCtx, matchId: Id<"intakeMatches">): Promise<void> {
  const stored = await pairCheckOf(ctx, matchId);
  if (stored) await ctx.db.delete(stored._id);
}

// ───────────────────────────────────────────────────────────────────────────
// The chain's writes
// ───────────────────────────────────────────────────────────────────────────

/**
 * The check a job's write may act on. A refused or answered one is dealt with
 * here, so a job that finds either just makes one of these writes.
 */
async function liveCheck(ctx: MutationCtx, matchId: Id<"intakeMatches">, attempt: number) {
  const check = await loadIntakeCheck(ctx, matchId, attempt);
  if (check.kind === "refused") await failCheck(ctx, check.row, check.wide, "OWNER");
  // Withdrawn, so a pair brought back from set aside is checked again.
  if (check.kind === "answered") await ctx.db.patch(matchId, { checkState: undefined });
  return check.kind === "live" ? check : null;
}

/**
 * Store the read (left out when it is stored already), fill the serial number,
 * and say whether the find should run. A single checklist ends here.
 */
export const saveRead = internalMutation({
  args: {
    matchId: v.id("intakeMatches"),
    attempt: v.number(),
    read: v.optional(intakePairReadValidator),
    border: v.optional(v.array(v.number())),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const check = await liveCheck(ctx, args.matchId, args.attempt);
    if (!check) return false;
    let read = args.read;
    const stored = await pairCheckOf(ctx, args.matchId);
    if (read) {
      const fields = { read, border: args.border };
      if (stored) await ctx.db.patch(stored._id, fields);
      else await ctx.db.insert("intakePairChecks", { matchId: args.matchId, ...fields });
    } else {
      read = stored?.read;
    }
    await fillSerial(ctx, check.row, read);
    if (!check.wide) {
      await ctx.db.patch(args.matchId, { checkState: "done" });
      return false;
    }
    // The collector's pick stands; no model is asked about it.
    if (check.row.byUser) {
      await ctx.db.patch(args.matchId, { checkState: undefined });
      return false;
    }
    return true;
  },
});

/** Several versions are left: keep them and ask Haiku. */
export const startVersionCheck = internalMutation({
  args: {
    matchId: v.id("intakeMatches"),
    attempt: v.number(),
    cardIds: v.array(v.id("cardChecklist")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const check = await liveCheck(ctx, args.matchId, args.attempt);
    if (!check) return null;
    const stored = await pairCheckOf(ctx, args.matchId);
    // Applied already: one chain per try.
    if (!stored || stored.versions !== undefined) return null;
    await ctx.db.patch(stored._id, { versions: args.cardIds });
    await enqueueStep(ctx, "haiku", args.matchId, args.attempt, 1);
    return null;
  },
});

/** Haiku's answer met no bar: ask Sonnet. */
export const passToSonnet = internalMutation({
  args: { matchId: v.id("intakeMatches"), attempt: v.number(), sure: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const check = await liveCheck(ctx, args.matchId, args.attempt);
    if (!check) return null;
    const stored = await pairCheckOf(ctx, args.matchId);
    if (!stored || stored.sure !== undefined) return null;
    await ctx.db.patch(stored._id, { sure: args.sure });
    await enqueueStep(ctx, "sonnet", args.matchId, args.attempt, 1);
    return null;
  },
});

/** A short digest of a set and its version list; the ids never leave as one. */
async function groupKeyOf(setId: string, versionIds: ReadonlyArray<string>): Promise<string> {
  const text = [setId, ...[...versionIds].sort()].join("|");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Write a wide pair's verdict, if its check is still wanted. */
export const commitVerdict = internalMutation({
  args: {
    matchId: v.id("intakeMatches"),
    attempt: v.number(),
    band: intakeVersionBandValidator,
    reason: intakeVersionReasonValidator,
    decidedBy: v.optional(intakeDecidedByValidator),
    sure: v.optional(v.number()),
    versionId: v.optional(v.id("selectorOptions")),
    guessVersionId: v.optional(v.id("selectorOptions")),
    runnerUpVersionId: v.optional(v.id("selectorOptions")),
    versions: v.array(
      v.object({ versionId: v.id("selectorOptions"), cardIds: v.array(v.id("cardChecklist")) }),
    ),
    tiedSetIds: v.array(v.id("selectorOptions")),
    /** Reference scans sent with the deciding check. */
    references: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const check = await liveCheck(ctx, args.matchId, args.attempt);
    if (!check || !check.wide) return null;
    const { row, run } = check;
    if (row.byUser) {
      await ctx.db.patch(row._id, { checkState: undefined });
      return null;
    }

    const chosenId = args.versionId ?? args.guessVersionId;
    const held: Id<"cardChecklist">[] = [];
    for (const cardId of args.versions.find((x) => x.versionId === chosenId)?.cardIds ?? []) {
      if (await ctx.db.get(cardId)) held.push(cardId);
    }
    // Two cards of one number in the version are a tie, and a tie is the
    // collector's to break: never the first of them.
    const card = held.length === 1 ? held[0] : undefined;
    const undecided = args.band !== "checkThis" && !card;
    const band = undecided ? ("checkThis" as const) : args.band;
    const variations = card
      ? await ctx.db
          .query("cardChecklist")
          .withIndex("by_variation_parent", (q) => q.eq("variationOfCardId", card))
          .take(MAX_VARIATIONS)
      : [];

    const versionIds = args.versions.map((x) => x.versionId);
    // Only a choice between versions can be asked once for several pairs.
    let groupKey: string | undefined;
    if (band === "checkThis" && versionIds.length > 1) {
      const setId = await findSetForSelectorOption(ctx, versionIds[0]);
      if (setId) groupKey = await groupKeyOf(setId, versionIds);
    }

    // `band`, `reason` and `confidence` are what a screen from before wide
    // picks reads.
    const legacy = !card
      ? { confidence: 0, band: "none" as const, reason: "noMatch" as const }
      : band === "matched"
        ? { confidence: args.sure ?? 100, band: "matched" as const, reason: "numberAndPlayer" as const }
        : { confidence: args.sure ?? 0, band: "check" as const, reason: "numberShared" as const };

    await ctx.db.patch(row._id, {
      checkState: "done",
      versionBand: band,
      versionReason: undecided ? "unsure" : args.reason,
      decidedBy: undecided ? undefined : args.decidedBy,
      groupKey,
      cardId: card,
      ...legacy,
      candidates: card ? [card] : held.slice(0, INTAKE_MAX_CANDIDATES),
      variations: variations.map((c) => c._id),
      // A different card asks the repeat question again and drops the price.
      ...(row.cardId !== card ? { repeatIsSecondCopy: undefined, minPriceCents: undefined } : {}),
    });

    const stored = await pairCheckOf(ctx, row._id);
    const notes = {
      versions: args.versions.flatMap((x) => x.cardIds),
      tiedSetIds: args.tiedSetIds.length > 0 ? args.tiedSetIds : undefined,
      sure: args.sure,
      runnerUpChecklistId: args.runnerUpVersionId,
    };
    if (stored) await ctx.db.patch(stored._id, notes);
    else await ctx.db.insert("intakePairChecks", { matchId: row._id, ...notes });

    // A second pair of one card is flagged a repeat before anything can save it.
    await reflagRepeats(ctx, row, card);

    const scope = row.scope ?? run.scope;
    const pickLevel: IntakePickLevel =
      scope?.kind === "row" ? ((await ctx.db.get(scope.rowId))?.level ?? "any") : "any";
    await intakeVersionShownEvent(ctx, row.userId, {
      band,
      decidedBy: undecided ? null : (args.decidedBy ?? null),
      pickLevel,
      references: args.references,
    });
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Failures
// ───────────────────────────────────────────────────────────────────────────

async function failedStep(
  ctx: MutationCtx,
  job: {
    matchId: Id<"intakeMatches">;
    attempt: number;
    step: CheckStep;
    tries: number;
    retryable: boolean;
    code: string;
  },
): Promise<void> {
  const check = await liveCheck(ctx, job.matchId, job.attempt);
  if (!check || check.row.checkState !== "pending") return;
  if (job.retryable && job.tries < INTAKE_CHECK_STEP_TRIES) {
    await enqueueStep(
      ctx,
      job.step,
      job.matchId,
      job.attempt,
      job.tries + 1,
      INTAKE_CHECK_BACKOFF_MS * 2 ** (job.tries - 1),
    );
    return;
  }
  await failCheck(ctx, check.row, check.wide, job.code);
}

/** A job's own report that its call gave no answer. */
export const failStep = internalMutation({
  args: {
    matchId: v.id("intakeMatches"),
    attempt: v.number(),
    step: stepValidator,
    tries: v.number(),
    retryable: v.boolean(),
    code: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await failedStep(ctx, args);
    return null;
  },
});

/**
 * A job the pool saw throw, time out or be canceled. It may be run again: a
 * job catches its own failures once a model has answered, and a stored read is
 * not made twice.
 */
export const onCheckJobDone = intakeCheckPool.defineOnComplete({
  context: v.object({
    matchId: v.id("intakeMatches"),
    attempt: v.number(),
    step: stepValidator,
    tries: v.number(),
  }),
  handler: async (ctx: MutationCtx, { context, result }) => {
    if (result.kind === "success") return;
    await failedStep(ctx, { ...context, retryable: true, code: "JOB_FAILED" });
  },
});

/** Checks queued together that never finished. A later try's are left alone. */
export const expireIntakeChecks = internalMutation({
  args: { checks: v.array(v.object({ matchId: v.id("intakeMatches"), attempt: v.number() })) },
  returns: v.null(),
  handler: async (ctx, args) => {
    for (const { matchId, attempt } of args.checks) {
      const row = await ctx.db.get(matchId);
      if (!row || row.checkAttempt !== attempt || row.checkState !== "pending") continue;
      const run = await ctx.db.get(row.runId);
      if (!run) continue;
      if (row.savedAt !== undefined || row.setAside) {
        await ctx.db.patch(row._id, { checkState: undefined });
        continue;
      }
      await failCheck(ctx, row, isWideCheck(run, row), "TIMED_OUT");
    }
    return null;
  },
});
