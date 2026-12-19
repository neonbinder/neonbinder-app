/**
 * NEO-817 — the newest id wins, for every nightly sync.
 *
 * A source sometimes gives a person a second id (a former player becomes a
 * coach; a respelled coach key; a new athlete id). NB's row holds the old one,
 * so the incoming row finds one same-name player who holds ANOTHER id in that
 * slot and the sync asks about him every night. Jason, 2026-12-19: "I'd rather
 * have the newest id stored so that we correctly pick up any updates, like
 * changing teams." and "This rule should apply across all syncs", players and
 * coaches both.
 *
 * `takeNewestIds` is the one place the rule lives. A nightly writer calls it
 * with the rows of ONE team group, BEFORE its open-question leave-alone, and
 * leaves every returned person alone for the rest of that night (his held id
 * is now the incoming one, nothing is asked, nothing else on him changes; the
 * old id is stored nowhere). It swaps one person's id when ALL hold:
 *
 *  1. `fetchedIds` is given: the team's whole id list as the adapter returned
 *     it that night (adapters drop unnamed or unreadable rows first). Only
 *     nightlies pass it; absent, nothing swaps (history runs, drafts).
 *  2. No live player holds the incoming id.
 *  3. `sameNamePlayers` (production's own read; aliases count) finds exactly
 *     one player in the sport.
 *  4. He holds a different value in this single-value slot.
 *  5. His birth year does not conflict with the row's (blocks only when both
 *     are known and differ).
 *  6. He already has a stint on `teamId`, in `role`, covering `season`:
 *     `classifyStint` says `present` (or `classifySeasonSpan` when `span` is
 *     given). An undated stint, and an open one, count as covering.
 *  7. His held id is not in `fetchedIds` (both ids on the team that night is
 *     two people, so the sync asks).
 *  8. The row's `bridgeId`, if any, is not held in a bridge slot by a
 *     DIFFERENT player.
 *  9. No other row of the call would take the same player. If one does,
 *     neither swaps. `tiedIds` widens this from the call to the whole team:
 *     when two or more DIFFERENT fetched ids on the team carry one normalised
 *     name, none of them is swapped in (`tiedIdsOf`, worked out by the sender
 *     from the team's fetched rows, so a chunk boundary never hides it).
 * 10. The man is not one the loader would drop as too young (NEO-725,
 *     `ruledOutAtSeason`) at `ageSeason`, the season of the stint the loader
 *     writes; a writer whose loader applies no such filter omits it.
 *
 * Nothing else is checked. The old id being on a DIFFERENT team that night
 * does not block it (Jason named only the same team). A plan (`write: false`)
 * decides identically and writes nothing; its caller counts the returned set.
 *
 * Cost: nothing at all without `fetchedIds`; otherwise one holder read per
 * row, and the name, career and held-id reads only for a row nobody holds.
 *
 * ## Usage (a `playerSourceIds` slot)
 *
 *     const swapped = await takeNewestIds(ctx, {
 *       write,
 *       sportId,
 *       fetchedIds: rowsOfThisTeam.map((r) => r.athleteId), // undefined = off
 *       tiedIds: tiedIdsOf(rowsOfThisTeam.map((r) => ({ id: r.athleteId, name: r.name }))),
 *       access: sourceIdAccess("espnAthleteId"),
 *       people: rows.map((r) => ({ key: r.athleteId, name: r.name, birthYear: r.birthYear })),
 *       teamId,
 *       season,
 *       ageSeason: season, // the season the loader's stint starts in
 *       role,            // undefined = a playing stint; "manager" | "coach"
 *     });
 *     // for each row: if (swapped.has(row.athleteId)) { leave him alone; count it }
 *
 * `key` is the row's own id in the slot (the one nobody holds). A slot whose
 * ids are not strings is stringified by the caller and unstringified by its
 * `access` (see `mlbSyncWrites.ts`).
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { rowPlayerName } from "../bulkLoad";
import { sameNamePlayers } from "../players";
import { ruledOutAtSeason } from "../../lib/players/stint-age";
import type { StintRole } from "../../lib/players/stint-role";
import { classifySeasonSpan, type SeasonSpan } from "./collegeSync/seasonSpan";
import { classifyStint } from "./mlbSync/stints";
import {
  playerIdsBySourceId,
  replacePlayerSourceId,
  sourceIdsOfPlayer,
} from "./playerSourceIds";
import { playerSlotHoldsMany, type PlayerSourceSlot } from "./sourceSlots";

/** How a slot's ids are read and replaced: one implementation per storage. */
export type NewestIdAccess = {
  /** Live players holding `id` (at most two are needed; an empty list = nobody). */
  holders(ctx: QueryCtx | MutationCtx, id: string): Promise<Id<"players">[]>;
  /** The one value this player holds in the slot; undefined when none (or not exactly one). */
  heldBy(ctx: QueryCtx | MutationCtx, player: Doc<"players">): Promise<string | undefined>;
  /** Put `to` where `from` was on this player; false when refused (nothing written). */
  replace(
    ctx: MutationCtx,
    player: Doc<"players">,
    from: string,
    to: string,
  ): Promise<boolean>;
};

/** One incoming row. `key` is its id in the slot; `bridgeId` is its id in another source's slot, when it has one. */
export type NewestIdPerson = {
  key: string;
  name: string;
  birthYear?: number;
  bridgeId?: string;
};

export type NewestIdInput = {
  /** False for a plan: decide the same, write nothing. */
  write: boolean;
  sportId: Id<"selectorOptions">;
  /** The team's whole id list as the adapter returned it tonight. Undefined = the rule is off. */
  fetchedIds: ReadonlySet<string> | ReadonlyArray<string> | undefined;
  /** Ids the team's fetched rows share a normalised name across (`tiedIdsOf`): none of them is swapped in. */
  tiedIds?: ReadonlySet<string> | ReadonlyArray<string>;
  /** The season the loader's stint for these rows starts in (its NEO-725 age rule reads it). Absent = no age check. */
  ageSeason?: number;
  access: NewestIdAccess;
  people: ReadonlyArray<NewestIdPerson>;
  /** Slots a row's `bridgeId` is read in (the sync's own `bridgeSlots`). */
  bridgeSlots?: ReadonlyArray<PlayerSourceSlot>;
  /** Null (a plan for a team the apply creates first) = the rule is off. */
  teamId: Id<"teams"> | null;
  season: number;
  /** Years a season starts before its label (college basketball coaches: 1). Absent = production's one-year rule. */
  span?: SeasonSpan;
  /** Absent = a playing stint. */
  role?: StintRole;
};

/**
 * The keys of the people who take the newest id (in a plan, who would). Decides
 * every row first, drops any player chosen twice, then writes.
 */
export async function takeNewestIds(
  ctx: MutationCtx,
  input: NewestIdInput,
): Promise<Set<string>> {
  const swapped = new Set<string>();
  const { fetchedIds, teamId } = input;
  if (fetchedIds === undefined || teamId === null || input.people.length === 0) return swapped;
  const fetched = fetchedIds instanceof Set ? fetchedIds : new Set(fetchedIds);
  const tied = input.tiedIds instanceof Set ? input.tiedIds : new Set(input.tiedIds ?? []);

  const chosen = new Map<string, { player: Doc<"players">; from: string }>();
  const byPlayer = new Map<Id<"players">, string[]>();
  const seen = new Set<string>();
  for (const person of input.people) {
    if (seen.has(person.key)) continue;
    seen.add(person.key);
    if (tied.has(person.key)) continue;
    const pick = await decide(ctx, input, fetched, teamId, person);
    if (pick === null) continue;
    chosen.set(person.key, pick);
    byPlayer.set(pick.player._id, [...(byPlayer.get(pick.player._id) ?? []), person.key]);
  }

  for (const [key, pick] of chosen) {
    // 9: two rows that would take one player: neither does.
    if ((byPlayer.get(pick.player._id) ?? []).length > 1) continue;
    if (!input.write) {
      swapped.add(key);
      continue;
    }
    if (await input.access.replace(ctx, pick.player, pick.from, key)) swapped.add(key);
  }
  return swapped;
}

/** Rules 2 to 8 for one row; null when any fails. */
async function decide(
  ctx: MutationCtx,
  input: NewestIdInput,
  fetched: ReadonlySet<string>,
  teamId: Id<"teams">,
  person: NewestIdPerson,
): Promise<{ player: Doc<"players">; from: string } | null> {
  const { access, sportId } = input;
  // 2
  if ((await access.holders(ctx, person.key)).length > 0) return null;
  // 3: the loader's own name reading; a name it would refuse is the normal path's to report.
  let nameNormalized: string;
  try {
    nameNormalized = rowPlayerName(person.name, person.key).nameNormalized;
  } catch {
    return null;
  }
  const named = await sameNamePlayers(ctx, nameNormalized, sportId);
  if (named.length !== 1) return null;
  const player = named[0];
  // 10: the loader drops a namesake too young at the stint's season and creates a new player.
  if (input.ageSeason !== undefined && ruledOutAtSeason(player.birthYear, input.ageSeason)) return null;
  // 4
  const held = await access.heldBy(ctx, player);
  if (held === undefined || held === person.key) return null;
  // 5
  if (
    player.birthYear !== undefined &&
    person.birthYear !== undefined &&
    player.birthYear !== person.birthYear
  ) {
    return null;
  }
  // 7
  if (fetched.has(held)) return null;
  // 6
  const career = player.teamYears ?? [];
  const cls =
    input.span === undefined
      ? classifyStint(career, {
          teamId,
          season: input.season,
          ...(input.role !== undefined ? { role: input.role } : {}),
        })
      : classifySeasonSpan(career, {
          teamId,
          label: input.season,
          span: input.span,
          ...(input.role !== undefined ? { role: input.role } : {}),
        });
  if (cls.kind !== "present") return null;
  // 8
  if (person.bridgeId !== undefined) {
    for (const slot of input.bridgeSlots ?? []) {
      const owners = await playerIdsBySourceId(ctx, slot, person.bridgeId);
      if (owners.some((id) => id !== player._id)) return null;
    }
  }
  return { player, from: held };
}

/**
 * The fetched ids that share a normalised name with another DIFFERENT fetched id
 * (production's player-name normaliser). One person listed twice under one id is
 * not a tie; a name the loader would refuse is no name.
 */
export function tiedIdsOf(rows: ReadonlyArray<{ id: string; name: string }>): string[] {
  const byName = new Map<string, Set<string>>();
  for (const row of rows) {
    let normalized: string;
    try {
      normalized = rowPlayerName(row.name, row.id).nameNormalized;
    } catch {
      continue;
    }
    const ids = byName.get(normalized) ?? new Set<string>();
    ids.add(row.id);
    byName.set(normalized, ids);
  }
  return [...byName.values()].filter((ids) => ids.size > 1).flatMap((ids) => [...ids]);
}

/** `NewestIdAccess` over one single-value `playerSourceIds` slot. A many-value slot is a programming error. */
export function sourceIdAccess(slot: PlayerSourceSlot): NewestIdAccess {
  if (playerSlotHoldsMany(slot)) {
    throw new Error(`The newest id is for single-value slots; ${slot} holds many.`);
  }
  return {
    holders: (ctx, id) => playerIdsBySourceId(ctx, slot, id),
    heldBy: async (ctx, player) => {
      const value = (await sourceIdsOfPlayer(ctx, player._id))[slot];
      return typeof value === "string" ? value : undefined;
    },
    replace: async (ctx, player, from, to) =>
      (await replacePlayerSourceId(ctx, player._id, slot, from, to)) === "replaced",
  };
}
