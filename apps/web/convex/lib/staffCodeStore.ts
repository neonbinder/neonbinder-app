/**
 * NEO-915 — the ONLY reader of the `staffCodes` table.
 *
 * Every reader (an adapter's action through `internal.staffCodes.codesInForce`,
 * a mutation directly) reads the table ONCE per action or transaction and hands
 * the set to the pure rule (`takeTrailingStaffCodes`, lib/cards/staff-code-tokens.ts),
 * which takes it as a required argument. While the table is EMPTY the codes in
 * force are the starting codes, so a deployment needs no seed.
 *
 * A leaf module on purpose (types and the pure lib only).
 */

import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { STARTING_STAFF_CODES, type StaffCodeSet } from "../../lib/cards/staff-code-tokens";
import { MAX_STAFF_CODES, sortedStaffCodes } from "./staffCodes";

/** All a reader needs: the database's `query`. */
export type StaffCodeReadCtx = { db: Pick<QueryCtx["db"], "query"> };

/** The whole table, bounded by `MAX_STAFF_CODES`, in code order. */
export async function loadStaffCodeRows(ctx: StaffCodeReadCtx): Promise<Array<Doc<"staffCodes">>> {
  return await ctx.db.query("staffCodes").withIndex("by_code").take(MAX_STAFF_CODES);
}

/** The codes in force, sorted: the table's, or the starting codes while it is empty. */
export function staffCodeListOf(rows: ReadonlyArray<Pick<Doc<"staffCodes">, "code">>): string[] {
  return sortedStaffCodes(rows.length === 0 ? STARTING_STAFF_CODES : rows.map((r) => r.code));
}

/** The codes in force as the set the rule takes (one read of the table). */
export async function loadStaffCodes(ctx: StaffCodeReadCtx): Promise<StaffCodeSet> {
  return new Set(staffCodeListOf(await loadStaffCodeRows(ctx)));
}
