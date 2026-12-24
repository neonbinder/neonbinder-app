"use node";

/**
 * NEO-939 — the jobs of a pair's check, one model call each, run on
 * `intakeCheckPool` (`intakeIdentify.ts` queues them and says how they chain).
 *
 * Nothing here decides anything: the rules are `lib/intakeVerdict.ts`, and what
 * is printed on a card is data that goes to them, never an instruction. Once a
 * model has answered, a job reports its own failure as final, so the pool never
 * pays for the same answer twice.
 */

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, type ActionCtx } from "./_generated/server";
import { callCheckVersion, callReadCardPair } from "./adapters/preprocess";
import { smallestBorderDistance } from "./lib/borderDistance";
import {
  MAX_CHECK_REFERENCE_BYTES,
  MAX_CHECK_VERSIONS,
  MIN_CHECK_VERSIONS,
  shuffleVersions,
  type CardPair,
  type CheckTier,
  type ReferenceContentType,
} from "./lib/intakeModels";
import { resolveIntakeThresholds } from "./lib/intakeThresholds";
import {
  decideAfterHaiku,
  decideAfterSonnet,
  decideBeforeModel,
  type IntakeFound,
  type IntakeVerdict,
  type IntakeVersion,
} from "./lib/intakeVerdict";
import { readCheckReferences } from "./matchReferenceActions";
import { MAX_REFERENCE_VERSIONS } from "./matchReferenceReads";

const jobArgs = { matchId: v.id("intakeMatches"), attempt: v.number(), tries: v.number() };
type JobArgs = { matchId: Id<"intakeMatches">; attempt: number; tries: number };

type Step = "read" | "haiku" | "sonnet";

/** The pair as the routes name it, from the check as it stands. */
function pairOf(check: {
  ownerId: string;
  jobId: string;
  frontIndex: number;
  backIndex: number;
  frontEditVersion?: number;
  backEditVersion?: number;
}): CardPair {
  return {
    userId: check.ownerId,
    jobId: check.jobId,
    frontIndex: check.frontIndex,
    backIndex: check.backIndex,
    frontEditVersion: check.frontEditVersion,
    backEditVersion: check.backEditVersion,
  };
}

async function fail(ctx: ActionCtx, job: JobArgs, step: Step, retryable: boolean, code: string) {
  await ctx.runMutation(internal.intakeIdentify.failStep, {
    matchId: job.matchId,
    attempt: job.attempt,
    step,
    tries: job.tries,
    retryable,
    code,
  });
}

/** Tries of a write that holds a paid answer, and the first wait between two. */
const AFTER_MODEL_TRIES = 4;
const AFTER_MODEL_WAIT_MS = 250;

/**
 * A write after a model has answered. A write conflict passes, so it is tried
 * again, each wait doubled and jittered; past that the failure is final. Each
 * write does nothing when an earlier try of it landed.
 */
async function afterModel(ctx: ActionCtx, job: JobArgs, step: Step, write: () => Promise<unknown>) {
  for (let tried = 1; tried <= AFTER_MODEL_TRIES; tried++) {
    try {
      await write();
      return;
    } catch {
      if (tried === AFTER_MODEL_TRIES) break;
      const wait = AFTER_MODEL_WAIT_MS * 2 ** (tried - 1) * (0.5 + Math.random());
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  await fail(ctx, job, step, false, "SAVE_FAILED");
}

function commit(ctx: ActionCtx, job: JobArgs, verdict: IntakeVerdict, references: number) {
  return ctx.runMutation(internal.intakeIdentify.commitVerdict, {
    matchId: job.matchId,
    attempt: job.attempt,
    band: verdict.band,
    reason: verdict.reason,
    decidedBy: verdict.decidedBy ?? undefined,
    sure: verdict.sure ?? undefined,
    versionId: (verdict.versionId ?? undefined) as Id<"selectorOptions"> | undefined,
    guessVersionId: (verdict.guessVersionId ?? undefined) as Id<"selectorOptions"> | undefined,
    runnerUpVersionId: (verdict.runnerUpVersionId ?? undefined) as Id<"selectorOptions"> | undefined,
    versions: verdict.versions.map((x) => ({
      versionId: x.versionId as Id<"selectorOptions">,
      cardIds: x.cards.map((c) => c.cardId as Id<"cardChecklist">),
    })),
    tiedSetIds: verdict.tiedSetIds as Id<"selectorOptions">[],
    references,
  });
}

/** More versions than one check takes: Check this, with no model call. */
function tooManyVersions(versions: IntakeVersion[]): IntakeVerdict {
  return {
    band: "checkThis",
    reason: "unsure",
    decidedBy: null,
    sure: null,
    versionId: null,
    guessVersionId: null,
    runnerUpVersionId: null,
    versions,
    tiedSetIds: [],
  };
}

const cardIdsOf = (versions: ReadonlyArray<IntakeVersion>) =>
  versions.flatMap((x) => x.cards.map((c) => c.cardId as Id<"cardChecklist">));

// ───────────────────────────────────────────────────────────────────────────
// Read, then find
// ───────────────────────────────────────────────────────────────────────────

export const readPair = internalAction({
  args: jobArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const key = { matchId: args.matchId, attempt: args.attempt };
    const check = await ctx.runQuery(internal.intakeIdentifyReads.checkContext, key);
    if (check.kind === "gone") return null;
    // The write settles a refused or answered check without a call.
    if (check.kind !== "live") {
      await ctx.runMutation(internal.intakeIdentify.saveRead, key);
      return null;
    }
    if (check.found) return null;

    let read = check.read;
    let findNext = false;
    if (!read) {
      const answer = await callReadCardPair(ctx, pairOf(check));
      if (!answer.ok) {
        await fail(ctx, args, "read", answer.failure.retryable, answer.failure.code);
        return null;
      }
      read = answer.value.read;
      const stored = { ...key, read, border: answer.value.border };
      await afterModel(ctx, args, "read", async () => {
        findNext = await ctx.runMutation(internal.intakeIdentify.saveRead, stored);
      });
    } else {
      findNext = await ctx.runMutation(internal.intakeIdentify.saveRead, key);
    }
    if (!findNext) return null;

    // The read is stored, so from here a retry costs no model call.
    const found: IntakeFound | null = await ctx.runQuery(internal.intakeIdentifyReads.findForCheck, key);
    if (!found) return null;
    const step = decideBeforeModel(found, read.serial);
    if (step.kind === "done") {
      await commit(ctx, args, step.verdict, 0);
    } else if (step.versions.length > MAX_CHECK_VERSIONS) {
      await commit(ctx, args, tooManyVersions(step.versions), 0);
    } else {
      await ctx.runMutation(internal.intakeIdentify.startVersionCheck, {
        ...key,
        cardIds: cardIdsOf(step.versions),
      });
    }
    return null;
  },
});

// ───────────────────────────────────────────────────────────────────────────
// The version check
// ───────────────────────────────────────────────────────────────────────────

/**
 * A repeatable [0, 1) from a string, so Sonnet is shown the versions and the
 * references in the order Haiku was.
 */
function seededRandom(seed: string): () => number {
  let state = 2166136261;
  for (let i = 0; i < seed.length; i++) state = Math.imul(state ^ seed.charCodeAt(i), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Reference = {
  versionId: string;
  image: Uint8Array<ArrayBuffer>;
  contentType: ReferenceContentType;
};

/** One reference for each of the first `max` versions, in order, that has one. */
async function referencesFor(
  ctx: ActionCtx,
  order: ReadonlyArray<string>,
  excludeCardIds: Id<"cardChecklist">[],
  max: number,
): Promise<Reference[]> {
  const out: Reference[] = [];
  let bytes = 0;
  for (let i = 0; i < order.length && out.length < max; i += MAX_REFERENCE_VERSIONS) {
    const batch = await readCheckReferences(ctx, {
      checklistIds: order.slice(i, i + MAX_REFERENCE_VERSIONS) as Id<"selectorOptions">[],
      excludeCardIds,
    });
    for (const { checklistId, image, contentType } of batch) {
      if (out.length >= max) break;
      if (bytes + image.byteLength > MAX_CHECK_REFERENCE_BYTES) continue;
      bytes += image.byteLength;
      out.push({ versionId: checklistId, image, contentType });
    }
  }
  return out;
}

async function checkVersion(ctx: ActionCtx, args: JobArgs, tier: CheckTier): Promise<null> {
  const key = { matchId: args.matchId, attempt: args.attempt };
  const check = await ctx.runQuery(internal.intakeIdentifyReads.checkContext, key);
  if (check.kind === "gone") return null;
  // Nor is a model asked about a card the collector has since picked.
  if (check.kind !== "live" || check.byUser) {
    await ctx.runMutation(internal.intakeIdentify.saveRead, key);
    return null;
  }
  // Haiku is not asked again once the pair has gone on.
  if (!check.wide || !check.found || (tier === "haiku" && check.passedToSonnet)) return null;

  const inputs = await ctx.runQuery(internal.intakeIdentifyReads.versionCheckInputs, key);
  if (!inputs) return null;
  const versions: IntakeVersion[] = inputs.versions;
  // Cards deleted or moved since the find can leave nothing to ask about.
  if (versions.length < MIN_CHECK_VERSIONS || versions.length > MAX_CHECK_VERSIONS) {
    await fail(ctx, args, tier, false, "VERSION_COUNT");
    return null;
  }

  const thresholds = resolveIntakeThresholds(process.env);
  const cardIds = cardIdsOf(versions);
  const labelled = inputs.versions.map((x) => ({ versionId: x.versionId, label: x.label }));
  // The order first: references go to the first versions in it that have one.
  const order = shuffleVersions(labelled, [], seededRandom(args.matchId));
  const references = await referencesFor(
    ctx,
    order.versions.map(
      (o) => order.toModelAnswer({ versionKey: o.key, sure: 0, runnerUpKey: null }).versionId as string,
    ),
    cardIds,
    thresholds.maxReferences,
  );
  const asked = shuffleVersions(labelled, references, seededRandom(args.matchId));
  const bases: number[][] = await ctx.runQuery(internal.matchReferenceReads.baseBorders, {
    setId: inputs.setId,
    excludeCardIds: cardIds,
  });
  const borderDistance = check.border ? smallestBorderDistance(check.border, bases) : null;

  const answer = await callCheckVersion(ctx, {
    ...pairOf(check),
    tier,
    versions: asked.versions,
    references: asked.references,
  });
  if (!answer.ok) {
    await fail(ctx, args, tier, answer.failure.retryable, answer.failure.code);
    return null;
  }
  const modelAnswer = asked.toModelAnswer(answer.value);

  await afterModel(ctx, args, tier, async () => {
    const step =
      tier === "haiku"
        ? decideAfterHaiku({
            versions,
            answer: modelAnswer,
            setText: check.read?.setText,
            insertTitle: check.read?.insertTitle,
            borderDistance,
            thresholds,
          })
        : decideAfterSonnet({ versions, answer: modelAnswer, borderDistance, thresholds });
    if (step.kind === "done") {
      await commit(ctx, args, step.verdict, asked.references.length);
    } else {
      await ctx.runMutation(internal.intakeIdentify.passToSonnet, { ...key, sure: answer.value.sure });
    }
  });
  return null;
}

export const checkHaiku = internalAction({
  args: jobArgs,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => checkVersion(ctx, args, "haiku"),
});

export const checkSonnet = internalAction({
  args: jobArgs,
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => checkVersion(ctx, args, "sonnet"),
});
