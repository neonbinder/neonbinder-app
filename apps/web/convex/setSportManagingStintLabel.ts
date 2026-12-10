/**
 * NEO-771 — set (or remove) `sportConfig.managingStintLabel` on ONE existing
 * sport row, by id: what a stint with `role: "manager"` is called on that
 * sport's careers ("Head coach" on football, Jason 2026-12-09).
 *
 * `convex/sportConfig.ts` carries the default for sport rows created from now
 * on; a row that already exists keeps its own config (the NEO-96 backfill
 * fires only on a row with no `sportConfig` at all), so this reaches the rows
 * that predate it. It takes the sport row's ID, so nothing is keyed on a
 * sport's name.
 *
 * ## Operator command
 *
 *   # 1. dry run: reports the label before and after, writes nothing
 *   npx convex run setSportManagingStintLabel:run '{"sportId":"<id>","label":"Head coach"}'
 *
 *   # 2. arm the deployment, run for real, disarm
 *   npx convex env set ALLOW_SELECTOR_BACKFILL 1
 *   npx convex run setSportManagingStintLabel:run '{"sportId":"<id>","label":"Head coach","confirm":"SET_LABEL"}'
 *   npx convex env remove ALLOW_SELECTOR_BACKFILL
 *
 * Two independent arming steps, the project rule for a scripted admin task
 * (see `backfillVariantFacetAndBaseRole.ts`): `confirm: "SET_LABEL"` per
 * invocation, `ALLOW_SELECTOR_BACKFILL` per deployment. An armed invocation on
 * an unarmed deployment is refused in the report, not thrown. An empty label
 * (after trimming) with both arms removes the key. Idempotent: a run that
 * would change nothing writes nothing.
 *
 * Internal only: unreachable from any client, so no `requireAdmin`.
 */
import { ConvexError, v } from "convex/values";
import { internalMutation } from "./_generated/server";

const ENV_FLAG = "ALLOW_SELECTOR_BACKFILL";
const CONFIRM_TOKEN = "SET_LABEL";

/** The longest label a sport row may carry. */
export const MAX_MANAGING_STINT_LABEL_LENGTH = 40;

function deploymentIsArmed(): boolean {
  const value = process.env[ENV_FLAG];
  return value === "1" || value === "true";
}

const NOT_ARMED_MESSAGE =
  `Refused: this deployment is not armed. Set ${ENV_FLAG}=1 on it ` +
  `(npx convex env set ${ENV_FLAG} 1), re-run, and remove the flag afterwards. ` +
  `Nothing was written; the report below is what an armed run would have done.`;

const DRY_RUN_MESSAGE =
  `Dry run: nothing written. Arm with ${ENV_FLAG}=1 on the deployment and ` +
  `re-run with {"confirm":"${CONFIRM_TOKEN}"} to apply.`;

const APPLIED_MESSAGE = "Applied. Re-run to confirm the steady state.";
const UNCHANGED_MESSAGE = "Nothing to change: the row already carries that label.";

export const run = internalMutation({
  args: {
    sportId: v.id("selectorOptions"),
    /** Trimmed; 1 to 40 characters, or empty to remove the key. */
    label: v.string(),
    /** `"SET_LABEL"` states the intent to write; anything else is a dry run. */
    confirm: v.optional(v.string()),
  },
  returns: v.object({
    /** True only when both arms were present and the write applied. */
    armed: v.boolean(),
    message: v.string(),
    /** The label on the row before the run (null = none). */
    before: v.union(v.string(), v.null()),
    /** The label the row carries after an armed run (null = none). */
    after: v.union(v.string(), v.null()),
    /** Whether the run changes (or, dry, would change) the row. */
    changes: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.sportId);
    if (row === null) throw new ConvexError("No row has that id.");
    if (row.level !== "sport") throw new ConvexError("That row is not a sport.");

    const label = args.label.trim();
    if (label.length > MAX_MANAGING_STINT_LABEL_LENGTH) {
      throw new ConvexError(
        `The label is longer than ${MAX_MANAGING_STINT_LABEL_LENGTH} characters.`,
      );
    }

    const before = row.sportConfig?.managingStintLabel ?? null;
    const after = label.length > 0 ? label : null;
    const changes = before !== after;

    const intendsToWrite = args.confirm === CONFIRM_TOKEN;
    const refusedForFlag = intendsToWrite && !deploymentIsArmed();
    const armed = intendsToWrite && !refusedForFlag;

    if (armed && changes) {
      const { managingStintLabel: _drop, ...rest } = row.sportConfig ?? {};
      await ctx.db.patch(row._id, {
        sportConfig: after === null ? rest : { ...rest, managingStintLabel: after },
        lastUpdated: Date.now(),
      });
    }

    // One audit line: the armed flags and whether it changed, no row content.
    console.log(
      JSON.stringify({ msg: "set_sport_managing_stint_label", armed, refusedForFlag, changes }),
    );

    return {
      armed,
      message: refusedForFlag
        ? NOT_ARMED_MESSAGE
        : !armed
          ? DRY_RUN_MESSAGE
          : changes
            ? APPLIED_MESSAGE
            : UNCHANGED_MESSAGE,
      before,
      after,
      changes,
    };
  },
});
