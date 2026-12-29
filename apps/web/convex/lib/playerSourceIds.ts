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
 * player except by merge (invariant 5), or by `replacePlayerSourceId`, the
 * nightly's newest-id swap (NEO-817), which changes the value on the SAME
 * player and only when the caller's rule has already decided it. The index is not unique, so every
 * insert checks for another holder first. A row whose player has been deleted
 * is treated as absent, and a mutation that meets one deletes it in passing.
 */
import type { PaginationResult } from "convex/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  isPlayerSourceValue,
  playerSlotHoldsMany,
  type PlayerSourceIdMap,
  type PlayerSourceSlot,
} from "./sourceSlots";

type Row = Doc<"playerSourceIds">;

async function rowsOfPlayer(
  ctx: QueryCtx | MutationCtx,
  playerId: Id<"players">,
): Promise<Row[]> {
  return await ctx.db
    .query("playerSourceIds")
    .withIndex("by_player_and_slot", (q) => q.eq("playerId", playerId))
    .collect();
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

/**
 * NEO-956 - `playerIdsBySourceId` handing back the player rows it reads anyway,
 * so a caller that needs the row does not read it a second time: two reads for
 * the usual one holder.
 */
export async function playersBySourceId(
  ctx: QueryCtx | MutationCtx,
  slot: PlayerSourceSlot,
  value: string,
  limit = 2,
): Promise<Doc<"players">[]> {
  const rows = await ctx.db
    .query("playerSourceIds")
    .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", value))
    .take(limit);
  const live: Doc<"players">[] = [];
  for (const row of rows) {
    const player = await ctx.db.get(row.playerId);
    if (player !== null) live.push(player);
  }
  return live;
}

/** One page of the players holding any id in `slot`, as the rows name them: a player may be gone, or on it twice. */
export async function pagePlayerIdsInSlot(
  ctx: QueryCtx | MutationCtx,
  slot: PlayerSourceSlot,
  cursor: string | null,
  numItems: number,
): Promise<PaginationResult<Id<"players">>> {
  const read = await ctx.db
    .query("playerSourceIds")
    .withIndex("by_slot_and_value", (q) => q.eq("slot", slot))
    .paginate({ cursor, numItems });
  return { ...read, page: read.page.map((row) => row.playerId) };
}

/**
 * One player's slots → value; a many-value slot (`playerSlotHoldsMany`)
 * lists every value it holds.
 */
export async function sourceIdsOfPlayer(
  ctx: QueryCtx | MutationCtx,
  playerId: Id<"players">,
): Promise<PlayerSourceIdMap> {
  const out: PlayerSourceIdMap = {};
  for (const { slot, value } of await rowsOfPlayer(ctx, playerId)) {
    if (playerSlotHoldsMany(slot)) {
      const held = out[slot];
      if (held === undefined) out[slot] = [value];
      else if (!held.includes(value)) held.push(value);
    } else if (out[slot] === undefined) {
      out[slot] = value;
    }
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
 *    (the caller raises a question), except a many-value slot (NEO-822), which
 *    takes the new value alongside the old;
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
    .collect();
  if (own.some((row) => row.value === value)) return "alreadyLinked";
  if (own.length > 0 && !playerSlotHoldsMany(slot)) return "playerHoldsOther";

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

export type ReplacePlayerSourceIdResult =
  | "replaced"
  | "invalid"
  | "manyValueSlot"
  | "notHeld"
  | "heldByOther";

/**
 * NEO-817 — the newest id: the player's one value in a single-value slot
 * becomes `to`, on the same player. The caller (`lib/newestId.ts`) has already
 * decided it is the same person; this only refuses what would break linkage:
 *  - `to` fails the slot's guard, or equals `from`: `"invalid"`;
 *  - a many-value slot (NEO-822): `"manyValueSlot"` (it keeps every value);
 *  - the player does not hold exactly `from` in the slot: `"notHeld"`;
 *  - another live player holds `to`: `"heldByOther"`.
 * Otherwise his row's value is rewritten and `"replaced"` is returned. The old
 * value is stored nowhere.
 */
export async function replacePlayerSourceId(
  ctx: MutationCtx,
  playerId: Id<"players">,
  slot: PlayerSourceSlot,
  from: string,
  to: string,
): Promise<ReplacePlayerSourceIdResult> {
  if (!isPlayerSourceValue(slot, to) || from === to) return "invalid";
  if (playerSlotHoldsMany(slot)) return "manyValueSlot";

  const own = await ctx.db
    .query("playerSourceIds")
    .withIndex("by_player_and_slot", (q) => q.eq("playerId", playerId).eq("slot", slot))
    .collect();
  if (own.length !== 1 || own[0].value !== from) return "notHeld";

  const holders = await ctx.db
    .query("playerSourceIds")
    .withIndex("by_slot_and_value", (q) => q.eq("slot", slot).eq("value", to))
    .take(2);
  for (const row of holders) {
    if ((await ctx.db.get(row.playerId)) === null) {
      // A dangling pointer: its player is gone, so the row goes too.
      await ctx.db.delete(row._id);
      continue;
    }
    return "heldByOther";
  }

  await ctx.db.patch(own[0]._id, { value: to });
  return "replaced";
}

/** Operator detach / undo-link (S5+): every one of the player's rows in one slot deleted. Returns rows deleted. */
export async function unlinkPlayerSourceId(
  ctx: MutationCtx,
  playerId: Id<"players">,
  slot: PlayerSourceSlot,
): Promise<number> {
  const rows = await ctx.db
    .query("playerSourceIds")
    .withIndex("by_player_and_slot", (q) => q.eq("playerId", playerId).eq("slot", slot))
    .collect();
  for (const row of rows) await ctx.db.delete(row._id);
  return rows.length;
}

/**
 * NEO-848 — the player split: one value of a slot taken off one player, the
 * rest of the slot left alone (`unlinkPlayerSourceId` takes the whole slot).
 * Returns rows deleted: 0 when the player does not hold that value.
 */
export async function unlinkPlayerSourceValue(
  ctx: MutationCtx,
  playerId: Id<"players">,
  slot: PlayerSourceSlot,
  value: string,
): Promise<number> {
  const rows = await ctx.db
    .query("playerSourceIds")
    .withIndex("by_player_and_slot", (q) => q.eq("playerId", playerId).eq("slot", slot))
    .collect();
  let deleted = 0;
  for (const row of rows) {
    if (row.value !== value) continue;
    await ctx.db.delete(row._id);
    deleted += 1;
  }
  return deleted;
}

/**
 * Merge, the plan: the slots where `from` and `to` both hold a value and the
 * values differ. Two ids naming two people are not a pick, so merge refuses
 * on any. A many-value slot (NEO-822) never conflicts: its values are all
 * kept.
 */
export async function planMoveSourceIds(
  ctx: QueryCtx | MutationCtx,
  from: Id<"players">,
  to: Id<"players">,
): Promise<{ conflicts: PlayerSourceSlot[] }> {
  const fromIds = await sourceIdsOfPlayer(ctx, from);
  const toIds = await sourceIdsOfPlayer(ctx, to);
  const conflicts = (Object.keys(fromIds) as PlayerSourceSlot[])
    .filter((slot) => {
      if (playerSlotHoldsMany(slot)) return false;
      return toIds[slot] !== undefined && toIds[slot] !== fromIds[slot];
    })
    .sort();
  return { conflicts };
}

/**
 * Merge, the write: `from`'s rows move onto `to`. A row `to` already holds
 * with the same value is dropped as a duplicate. Call before `from` is
 * deleted. Throws (rolling the merge back) if `to` holds a different value in
 * a one-value slot, which `planMoveSourceIds` refuses first; a many-value slot
 * (NEO-822) moves each value. Returns rows moved.
 */
export async function movePlayerSourceIds(
  ctx: MutationCtx,
  from: Id<"players">,
  to: Id<"players">,
): Promise<number> {
  const fromRows = await rowsOfPlayer(ctx, from);
  if (fromRows.length === 0) return 0;
  const held = new Map<PlayerSourceSlot, Set<string>>();
  for (const row of await rowsOfPlayer(ctx, to)) {
    const values = held.get(row.slot) ?? new Set<string>();
    values.add(row.value);
    held.set(row.slot, values);
  }
  let moved = 0;
  for (const row of fromRows) {
    const values = held.get(row.slot);
    if (values?.has(row.value)) {
      await ctx.db.delete(row._id);
      continue;
    }
    if (values !== undefined && values.size > 0 && !playerSlotHoldsMany(row.slot)) {
      throw new Error(`Both players hold a different ${row.slot}; the merge must refuse first.`);
    }
    await ctx.db.patch(row._id, { playerId: to });
    held.set(row.slot, (values ?? new Set<string>()).add(row.value));
    moved += 1;
  }
  return moved;
}
