import { v } from "convex/values";

/**
 * NEO-858 — the one validator for a career stint's role: "manager" or "coach",
 * with an absent role meaning a playing stint. Wrap it in `v.optional(...)` at
 * the use site. Pure and import-light so a validator module can load it with no
 * cycle (the type lives in `lib/players/stint-role.ts`).
 */
export const stintRoleValidator = v.union(v.literal("manager"), v.literal("coach"));
