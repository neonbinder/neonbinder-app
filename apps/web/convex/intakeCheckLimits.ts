/**
 * NEO-939 — how many cards may be checked in a day: per collector, and across
 * the deployment. A check costs a model call, and the preprocess service has no
 * limit of its own.
 *
 * Both are fixed windows of one UTC day in the `@convex-dev/rate-limiter`
 * component's own tables; nothing of ours stores a counter. The limits are
 * passed inline from `lib/intakeThresholds.ts`; a day already started keeps
 * what is left of it. The deployment count is sharded when it is large, and so
 * approximate.
 */

import { DAY, RateLimiter } from "@convex-dev/rate-limiter";
import { components } from "./_generated/api";
import type { MutationCtx } from "./_generated/server";
import { resolveIntakeThresholds, type IntakeThresholds } from "./lib/intakeThresholds";

const limiter = new RateLimiter(components.rateLimiter);

const OWNER_LIMIT = "intakeCardChecksOwner";
const DEPLOYMENT_LIMIT = "intakeCardChecksAll";
const MAX_DEPLOYMENT_SHARDS = 10;
/** A shard under this many tokens a day would refuse chunks it should take. */
const TOKENS_PER_SHARD = 500;

type Take = (count: number) => Promise<boolean>;

/**
 * As many of `wanted` as the limit still holds. The limiter takes all or
 * nothing, so a refused take is asked for again at half the size.
 */
async function takeUpTo(take: Take, wanted: number, largestTake: number): Promise<number> {
  let granted = 0;
  let step = Math.min(wanted, largestTake);
  while (step >= 1 && granted < wanted) {
    const count = Math.min(step, wanted - granted);
    if (await take(count)) granted += count;
    else step = Math.floor(count / 2);
  }
  return granted;
}

/**
 * Take today's allowance for up to `wanted` cards and return how many may be
 * checked (0 to `wanted`); the rest are "capped". Call once per sync chunk, in
 * the mutation that queues the checks.
 */
export async function takeIntakeChecks(
  ctx: MutationCtx,
  ownerId: string,
  wanted: number,
  thresholds: Pick<IntakeThresholds, "cardsPerOwnerPerDay" | "cardsPerDay"> = resolveIntakeThresholds(process.env),
): Promise<number> {
  const count = Number.isFinite(wanted) ? Math.max(0, Math.floor(wanted)) : 0;
  const { cardsPerOwnerPerDay: perOwner, cardsPerDay: perDeployment } = thresholds;
  // A limit of 0 is off; the component is never asked about an empty window.
  if (count === 0 || perOwner <= 0 || perDeployment <= 0) return 0;

  const window = { kind: "fixed window", period: DAY, start: 0 } as const;
  const owner = { key: ownerId, config: { ...window, rate: perOwner } };
  const shards = Math.min(MAX_DEPLOYMENT_SHARDS, Math.max(1, Math.floor(perDeployment / TOKENS_PER_SHARD)));
  const all = { config: { ...window, rate: perDeployment, shards } };
  // The component refuses, with a throw, one take larger than about two shards.
  const largest = shards < 3 ? perDeployment : Math.floor(perDeployment / (shards / 2));

  const fromOwner = await takeUpTo(
    async (n) => (await limiter.limit(ctx, OWNER_LIMIT, { ...owner, count: n })).ok,
    count,
    perOwner,
  );
  if (fromOwner === 0) return 0;
  const granted = await takeUpTo(
    async (n) => (await limiter.limit(ctx, DEPLOYMENT_LIMIT, { ...all, count: n })).ok,
    fromOwner,
    largest,
  );
  // The collector only spends what was granted in the end.
  if (granted < fromOwner) {
    await limiter.credit(ctx, OWNER_LIMIT, { ...owner, count: fromOwner - granted });
  }
  return granted;
}
