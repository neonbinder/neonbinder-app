import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { Auth, Scheduler } from "convex/server";
import { mutation } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { getCurrentUserIdentity, isAdminRole } from "./auth";
import { deploymentName, shouldCaptureAdapterEvents } from "./observability";
import type { IntakeDecider, IntakeVerdictBand } from "./lib/intakeVerdict";

/**
 * NEO-787: named feature events for the PostHog daily-usage dashboard.
 *
 * Server-side only, through this one helper. A scheduled capture
 * (`runAfter(0, …)`, never awaited) sends the event with the account id as the
 * distinctId and `$set.is_admin` from the caller's Clerk role (a person
 * property, so the dashboard can leave admins out). Production only: the
 * PostHog project is shared with dev and previews, and E2E deployments set
 * `TESTING_RESET_SECRET`. Never throws.
 *
 * Properties carry names of features and counts only: no names, emails,
 * addresses, card or set names.
 */

/** What the helper needs: any mutation or action ctx has both. */
export type UsageCtx = { scheduler: Scheduler; auth: Auth };

export type UsageProps = Record<string, string | number | boolean>;

export type UsageEventInput = {
  event: string;
  /** Owner id for background callers with no identity. Omit to use the caller's. */
  distinctId?: string;
  props?: UsageProps;
};

export async function recordUsageEvent(
  ctx: UsageCtx,
  input: UsageEventInput,
): Promise<void> {
  try {
    const identity = await getCurrentUserIdentity(ctx);
    const distinctId = input.distinctId ?? identity?.userId;
    if (!distinctId) return;
    const deployment = deploymentName();
    const properties: Record<string, unknown> = { ...(input.props ?? {}), deployment };
    // Only the caller's own events say whether the caller is an admin. Sent as
    // `set`, not `$set`: Convex refuses a `$`-prefixed field in an argument, so
    // `posthog.captureEvent` turns it into the `$set` person property.
    const set =
      identity && identity.userId === distinctId ? { is_admin: isAdminRole(identity.role) } : undefined;
    // Synchronous, before any await past this point, so it lands even if
    // PostHog is misconfigured (the fallback channel).
    console.log(JSON.stringify({ msg: "usage_event", event: input.event, ...input.props, deployment }));
    if (!process.env.POSTHOG_API_KEY || !shouldCaptureAdapterEvents()) return;
    await ctx.scheduler.runAfter(0, internal.posthog.captureEvent, {
      distinctId,
      event: input.event,
      properties,
      ...(set ? { set } : {}),
    });
  } catch {
    // telemetry never fails a write
  }
}

type CopyChange = {
  before: { homeId: Id<"collectionContainers">; quantity: number } | null;
  after: { homeId: Id<"collectionContainers">; quantity: number } | null;
};

export type CardAddedSource = "have" | "pasted_range" | "details" | "box_quantity" | "intake";

/**
 * `card_added`: one event per side whose copies grew, from the `CountChange[]`
 * a write already hands to `applyCopyChanges`. A pasted range is one event.
 * Call after the write succeeds.
 */
export async function cardAddedEvents(
  ctx: MutationCtx,
  ownerId: string,
  changes: ReadonlyArray<CopyChange>,
  source: CardAddedSource,
): Promise<void> {
  try {
    const net: Record<"collection" | "inventory", number> = { collection: 0, inventory: 0 };
    const kinds = new Map<string, "collection" | "inventory" | null>();
    const sideOf = async (homeId: Id<"collectionContainers">) => {
      if (!kinds.has(homeId)) {
        const row = await ctx.db.get(homeId);
        kinds.set(
          homeId,
          !row || row.ownerId !== ownerId ? null : row.kind === "box" ? "inventory" : "collection",
        );
      }
      return kinds.get(homeId) ?? null;
    };
    for (const { before, after } of changes) {
      for (const [row, sign] of [
        [before, -1],
        [after, 1],
      ] as const) {
        if (!row) continue;
        const side = await sideOf(row.homeId);
        if (side) net[side] += sign * row.quantity;
      }
    }
    for (const side of ["collection", "inventory"] as const) {
      if (net[side] > 0) {
        await recordUsageEvent(ctx, {
          event: "card_added",
          distinctId: ownerId,
          props: { copies: net[side], side, source },
        });
      }
    }
  } catch {
    // telemetry never fails a write
  }
}

// ─── NEO-939: matching a card above one checklist ───────────────────────────
//
// Feature words and counts only: no card, set or player name, and no id. The
// hit rate of a band is changed over kept plus changed, summing `cards`. Each
// schedules its capture and never runs it inline, and none throws.

/** Where a wide run looks: a catalog row's level, or "Any sport". */
export type IntakePickLevel = Doc<"selectorOptions">["level"] | "any";

/** `intake_version_shown`: one pair's answer reached the collector. */
export async function intakeVersionShownEvent(
  ctx: UsageCtx,
  ownerId: string,
  shown: {
    band: IntakeVerdictBand;
    decidedBy: IntakeDecider | null;
    pickLevel: IntakePickLevel;
    /** Reference scans sent with the check. */
    references: number;
  },
): Promise<void> {
  await recordUsageEvent(ctx, {
    event: "intake_version_shown",
    distinctId: ownerId,
    props: {
      band: shown.band,
      decided_by: shown.decidedBy ?? "none",
      pick_level: shown.pickLevel,
      references: shown.references,
    },
  });
}

/** `intake_version_acted`: what the collector did with `cards` answers of one band. */
export async function intakeVersionActedEvent(
  ctx: UsageCtx,
  ownerId: string,
  acted: { action: "kept" | "changed" | "set_aside"; band: IntakeVerdictBand; cards: number },
): Promise<void> {
  if (acted.cards < 1) return;
  await recordUsageEvent(ctx, {
    event: "intake_version_acted",
    distinctId: ownerId,
    props: { action: acted.action, band: acted.band, cards: acted.cards },
  });
}

/** `intake_check_stopped`: `cards` got no answer, from a failure or a daily limit. */
export async function intakeCheckStoppedEvent(
  ctx: UsageCtx,
  ownerId: string,
  stopped: { outcome: "failed" | "capped"; cards: number },
): Promise<void> {
  if (stopped.cards < 1) return;
  await recordUsageEvent(ctx, {
    event: "intake_check_stopped",
    distinctId: ownerId,
    props: { outcome: stopped.outcome, cards: stopped.cards },
  });
}

/** `copy_version_changed`: a saved copy was moved to another version. */
export async function copyVersionChangedEvent(ctx: UsageCtx, ownerId: string): Promise<void> {
  await recordUsageEvent(ctx, { event: "copy_version_changed", distinctId: ownerId });
}

/** Events only the browser can see. Everything else is sent from the write itself. */
export const record = mutation({
  args: {
    event: v.union(v.literal("sign_up"), v.literal("spine_printed"), v.literal("label_printed")),
    kind: v.optional(v.union(v.literal("address"), v.literal("reprint"), v.literal("blackout"))),
    labels: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const identity = await getCurrentUserIdentity(ctx);
    if (!identity) throw new ConvexError("Not authenticated");
    const props: UsageProps = {};
    if (args.event === "label_printed" && args.kind) props.kind = args.kind;
    if (args.event === "spine_printed") {
      if (args.labels !== undefined) {
        if (!Number.isInteger(args.labels) || args.labels < 1 || args.labels > 200) {
          throw new ConvexError("labels must be a whole number from 1 to 200");
        }
        props.labels = args.labels;
      }
    }
    await recordUsageEvent(ctx, { event: args.event, props });
    return null;
  },
});
