/**
 * NEO-915 — the staff-code table, for Admin -> Staff Codes.
 *
 * Jason, 2026-12-18: "add MGR to the list"; "oh I thought this was in a table and
 * had a screen to edit it?" NEO-871 takes a trailing run of staff codes off a
 * name ("Brett Kennedy PC", "Jacoby Dale HC / TA"); the codes are these rows.
 *
 * The admin API works by CODE STRING, never a row id: while the table is EMPTY
 * the codes in force are the starting codes (`STARTING_STAFF_CODES`), which have
 * no rows to name. The first add or remove writes the starting codes to the table
 * in its own transaction and then applies the change. The last code cannot be
 * removed, so an edit never leaves the table empty.
 *
 * Every public function is `requireAdmin`. A card saved with a code in its name
 * keeps it: nothing here rewrites a card.
 */

import { ConvexError, v } from "convex/values";
import { internalQuery, mutation, query } from "./_generated/server";
import { requireAdmin } from "./auth";
import { STARTING_STAFF_CODES } from "../lib/cards/staff-code-tokens";
import {
  MAX_STAFF_CODES,
  STAFF_CODE_LAST_MESSAGE,
  STAFF_CODES_FULL_MESSAGE,
  normalizeNewStaffCode,
  staffCodeHeldMessage,
  staffCodeKey,
} from "./lib/staffCodes";
import { loadStaffCodeRows, staffCodeListOf } from "./lib/staffCodeStore";

/** Every code in force, sorted. */
export const list = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    return staffCodeListOf(await loadStaffCodeRows(ctx));
  },
});

/**
 * The codes in force, for an action to read once (an action has no `ctx.db`).
 * Internal: an adapter's action calls it, never a client.
 */
export const codesInForce = internalQuery({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => staffCodeListOf(await loadStaffCodeRows(ctx)),
});

export const add = mutation({
  args: { code: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const typed = normalizeNewStaffCode(args.code);
    if (!typed.ok) throw new ConvexError(typed.message);
    const rows = await loadStaffCodeRows(ctx);
    const inForce = staffCodeListOf(rows);
    if (inForce.includes(typed.code)) throw new ConvexError(staffCodeHeldMessage(typed.code));
    if (inForce.length >= MAX_STAFF_CODES) throw new ConvexError(STAFF_CODES_FULL_MESSAGE);
    const lastUpdated = Date.now();
    // An empty table is the starting codes: write them, then the new one.
    if (rows.length === 0) {
      for (const code of STARTING_STAFF_CODES) await ctx.db.insert("staffCodes", { code, lastUpdated });
    }
    await ctx.db.insert("staffCodes", { code: typed.code, lastUpdated });
    return null;
  },
});

export const remove = mutation({
  args: { code: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const code = staffCodeKey(args.code);
    const rows = await loadStaffCodeRows(ctx);
    const inForce = staffCodeListOf(rows);
    // Already gone (a second press, or another tab): nothing to do, and nothing written.
    if (!inForce.includes(code)) return null;
    if (inForce.length <= 1) throw new ConvexError(STAFF_CODE_LAST_MESSAGE);
    if (rows.length === 0) {
      // The starting codes, written without the one removed.
      const lastUpdated = Date.now();
      for (const kept of STARTING_STAFF_CODES) {
        if (kept !== code) await ctx.db.insert("staffCodes", { code: kept, lastUpdated });
      }
      return null;
    }
    for (const row of rows) {
      if (row.code === code) await ctx.db.delete(row._id);
    }
    return null;
  },
});
