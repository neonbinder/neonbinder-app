/**
 * NEO-720 — one-time backfill: `syncReports` and `cardRequests` become
 * `requests` rows with `requestMessages` threads, and the private cards and
 * sets that name a `cardRequests` id are re-pointed at the new row.
 *
 * STUB (signatures committed first); the body lands in the next commit.
 */

import { ConvexError, v } from "convex/values";
import { internalAction, internalMutation } from "./_generated/server";

export const CONFIRM_TOKEN = "BACKFILL";
export const ENV_FLAG = "ALLOW_REQUESTS_BACKFILL";

const phaseValidator = v.union(
  v.literal("syncReports"),
  v.literal("cardRequests"),
  v.literal("privateSets"),
  v.literal("privateCards"),
);

export const run = internalMutation({
  args: { confirm: v.optional(v.literal("BACKFILL")), phase: v.optional(phaseValidator), cursor: v.optional(v.string()) },
  returns: v.object({
    armed: v.boolean(),
    refused: v.boolean(),
    phase: phaseValidator,
    scanned: v.number(),
    migrated: v.number(),
    merged: v.number(),
    alreadyMigrated: v.number(),
    repointed: v.number(),
    orphaned: v.number(),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async () => {
    throw new ConvexError("NEO-720 stub");
  },
});

export const verify = internalAction({
  args: {},
  returns: v.object({
    syncReportsUnmigrated: v.number(),
    cardRequestsUnmigrated: v.number(),
    privateCardsOnLegacy: v.number(),
    privateSetsOnLegacy: v.number(),
    mismatched: v.number(),
    targetGone: v.number(),
    merged: v.number(),
    syncReports: v.number(),
    cardRequests: v.number(),
  }),
  handler: async () => {
    throw new ConvexError("NEO-720 stub");
  },
});
