/**
 * NEO-771 — the owner of `playerSourceIds`, a player's links to outside
 * sources' own ids (nflverse gsis id, ESPN athlete id, nflverse coach key).
 *
 * The one module that may read or write the table
 * (`playerSourceIds.pin.test.ts`); the E2E reset's drain is the only other
 * reader. These are ctx helpers, not registered functions: nothing here is
 * callable from a client, and no public function returns a value.
 *
 * Linkage only (invariant 2b): a slot is never displayed and no NB behaviour
 * keys on one. An attached link is never overwritten and never moved off its
 * player except by merge (invariant 5). The index is not unique, so every
 * insert checks for another holder first. A row whose player has been deleted
 * is treated as absent, and a mutation that meets one deletes it in passing.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isPlayerSourceValue, type PlayerSourceSlot } from "./sourceSlots";

/** Rows read for one player: a player holds at most one row per slot. */
const ROWS_PER_PLAYER = 16;

type Row = Doc<"playerSourceIds">;

async function rowsOfPlayer(
  ctx: QueryCtx | MutationCtx,
  playerId: Id<"players">,
): Promise<Row[]> {
  return await ctx.db
    .query("playerSourceIds")
    .withIndex("by_player_and_slot", (q) => q.eq("playerId", playerId))
    .take(ROWS_PER_PLAYER);
}

/**
 * Live players holding (slot, value): `.take(limit)` (default 2, so a second
 * holder is seen and becomes a question), rows whose player is gone skipped.
 */
export async function playerIdsBySourceId(
  ctx: QueryCtx | MutationCtx,
  slot: PlayerSourceSlot,
  value: string,
  limit = 2,
): Promise<Id<"players">[]> {
  const rows = await ctx.db
    .query("playerSourceIds")
    .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
    .take(limit);
  const live: Id<"players">[] = [];
  for (const row of rows) {
    if ((await ctx.db.get(row.playerId)) !== null) live.push(row.playerId);
  }
  return live;
}

/** One player's slots → value. */
export async function sourceIdsOfPlayer(
  ctx: QueryCtx | MutationCtx,
  playerId: Id<"players">,
): Promise<Partial<Record<PlayerSourceSlot, string>>> {
  const out: Partial<Record<PlayerSourceSlot, string>> = {};
  for (const row of await rowsOfPlayer(ctx, playerId)) {
    if (out[row.slot] === undefined) out[row.slot] = row.value;
  }
  return out;
}

export type LinkPlayerSourceIdResult =
  | "linked"
  | "alreadyLinked"
  | "heldByOther"
  | "playerHoldsOther"
  | "invalid";

/**
 * Attach a source id to a player. Never overwrites, never steals:
 *  - the value fails the slot's guard: `"invalid"`, nothing written;
 *  - the player already holds this value: `"alreadyLinked"`;
 *  - the player holds a different value in the slot: `"playerHoldsOther"`
 *    (the caller raises a question);
 *  - another live player holds the value: `"heldByOther"`;
 *  - otherwise the row is inserted: `"linked"`.
 */
export async function linkPlayerSourceId(
  ctx: MutationCtx,
  playerId: Id<"players">,
  slot: PlayerSourceSlot,
  value: string,
): Promise<LinkPlayerSourceIdResult> {
  if (!isPlayerSourceValue(slot, value)) return "invalid";

  const own = await ctx.db
    .query("playerSourceIds")
    .withIndex("by_player_and_slot", (q) => q.eq("playerId", playerId).eq("slot", slot))
    .take(ROWS_PER_PLAYER);
  if (own.some((row) => row.value === value)) return "alreadyLinked";
  if (own.length > 0) return "playerHoldsOther";

  const holders = await ctx.db
    .query("playerSourceIds")
    .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
    .take(2);
  let heldByOther = false;
  for (const row of holders) {
    if ((await ctx.db.get(row.playerId)) === null) {
      // A dangling pointer: its player is gone, so the row goes too.
      await ctx.db.delete(row._id);
      continue;
    }
    heldByOther = true;
  }
  if (heldByOther) return "heldByOther";

  await ctx.db.insert("playerSourceIds", { playerId, slot, value });
  return "linked";
}

/** Operator detach / undo-link (S5+): the player's rows in one slot deleted. Returns rows deleted. */
export async function unlinkPlayerSourceId(
  ctx: MutationCtx,
  playerId: Id<"players">,
  slot: PlayerSourceSlot,
): Promise<number> {
  const rows = await ctx.db
    .query("playerSourceIds")
    .withIndex("by_player_and_slot", (q) => q.eq("playerId", playerId).eq("slot", slot))
    .take(ROWS_PER_PLAYER);
  for (const row of rows) await ctx.db.delete(row._id);
  return rows.length;
}

/**
 * Merge, the plan: the slots where `from` and `to` both hold a value and the
 * values differ. Two ids naming two people are not a pick, so merge refuses
 * on any.
 */
export async function planMoveSourceIds(
  ctx: QueryCtx | MutationCtx,
  from: Id<"players">,
  to: Id<"players">,
): Promise<{ conflicts: PlayerSourceSlot[] }> {
  const fromIds = await sourceIdsOfPlayer(ctx, from);
  const toIds = await sourceIdsOfPlayer(ctx, to);
  const conflicts = (Object.keys(fromIds) as PlayerSourceSlot[])
    .filter((slot) => toIds[slot] !== undefined && toIds[slot] !== fromIds[slot])
    .sort();
  return { conflicts };
}

/**
 * Merge, the write: `from`'s rows move onto `to`. A row `to` already holds
 * with the same value is dropped as a duplicate. Call before `from` is
 * deleted. Throws (rolling the merge back) if `to` holds a different value in
 * a slot, which `planMoveSourceIds` refuses first. Returns rows moved.
 */
export async function movePlayerSourceIds(
  ctx: MutationCtx,
  from: Id<"players">,
  to: Id<"players">,
): Promise<number> {
  const fromRows = await rowsOfPlayer(ctx, from);
  if (fromRows.length === 0) return 0;
  const toIds = await sourceIdsOfPlayer(ctx, to);
  let moved = 0;
  for (const row of fromRows) {
    const held = toIds[row.slot];
    if (held === row.value) {
      await ctx.db.delete(row._id);
      continue;
    }
    if (held !== undefined) {
      throw new Error(`Both players hold a different ${row.slot}; the merge must refuse first.`);
    }
    await ctx.db.patch(row._id, { playerId: to });
    toIds[row.slot] = row.value;
    moved += 1;
  }
  return moved;
}
