/**
 * NEO-989 — when a player's birth date is settled.
 *
 * Two linked sources can each give a player a different birth date, so taking
 * one's answer only made the other ask the next night. Jason, 2026-12-27: "if
 * a player is linked to two or more sources and already has a full birth date,
 * no sync asks about it again. This covers every sport."
 *
 * For such a player no dated `playerBirthDate` question is raised or holds
 * (`mlbSyncSuggestions.ts`), and a birth year that differs no longer holds the
 * loader row found by his source id (`bulkLoad.loadRosterPlayers`). Nothing is
 * stored: the answer is read from the player and his links each time. A
 * Wikidata id is not a sync source.
 */
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { isBirthDate } from "./birthDate";
import { sourceIdsOfPlayer } from "./playerSourceIds";
import { PLAYER_SLOT_PROVIDER, type LinkProvider, type PlayerSourceSlot } from "./sourceSlots";

/** A full birth date, and links from two or more providers. */
export async function isBirthDateSettled(
  ctx: Pick<QueryCtx, "db">,
  player: Doc<"players">,
): Promise<boolean> {
  if (!isBirthDate(player.birthDate)) return false;
  const providers = new Set<LinkProvider>();
  if (player.externalIds?.mlbamId !== undefined) providers.add("mlb");
  const slots = Object.keys(await sourceIdsOfPlayer(ctx as QueryCtx, player._id)) as PlayerSourceSlot[];
  for (const slot of slots) providers.add(PLAYER_SLOT_PROVIDER[slot]);
  return providers.size >= 2;
}
