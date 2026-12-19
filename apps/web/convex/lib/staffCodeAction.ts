/**
 * NEO-915 — an action's one read of the staff codes. An action has no `ctx.db`,
 * so it asks `internal.staffCodes.codesInForce` (the table, or the starting
 * codes while it is empty) ONCE and hands the set to every name it parses,
 * never one read per name or card. A mutation reads `loadStaffCodes`
 * (`./staffCodeStore`) directly.
 */

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import type { StaffCodeSet } from "../../lib/cards/staff-code-tokens";

export async function readStaffCodesForAction(ctx: Pick<ActionCtx, "runQuery">): Promise<StaffCodeSet> {
  return new Set(await ctx.runQuery(internal.staffCodes.codesInForce, {}));
}
