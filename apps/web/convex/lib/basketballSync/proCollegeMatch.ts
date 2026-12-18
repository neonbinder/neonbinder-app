/**
 * NEO-835 (D6) - the pro nights' half of the same-player rule. A drafted player
 * is normally found by his college ESPN id (the id bridge). When only the NAME
 * finds a player, and he holds a college id that is not this person's, the name
 * is not enough: the two are one person only by the plan's proofs, read from
 * the roster row and NB's own rows. No proof means the operator is asked.
 *
 * A player with no college id is not judged here at all.
 */
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { normalizePlayerName } from "../../players";
import { datableBirthYear } from "../../mlbSyncWrites";
import { sourceIdsOfPlayer } from "../playerSourceIds";
import type { ManyValueSlot } from "../sourceSlots";
import type { BasketballLeague } from "./leagues";
import { readBasketballCareer } from "./nbCareer";
import { proEvidence } from "./samePersonEvidence";

/** The slot a league's players hold their college ids in: the pro night's id bridge. */
export const COLLEGE_SLOT_OF = {
  nba: "espnMcbbAthleteId",
  wnba: "espnWcbbAthleteId",
} as const satisfies Record<BasketballLeague, ManyValueSlot>;

/** The seasons a dated college stint covers, by label: `{2023, 2026}` is 2024, 2025 and 2026. */
export function seasonsOf(stint: { school: string; fromYear?: number; toYear?: number }) {
  const { school, fromYear, toYear } = stint;
  if (fromYear === undefined || toYear === undefined) return [];
  if (fromYear === toYear) return [{ label: toYear, school }];
  return Array.from({ length: toYear - fromYear }, (_, i) => ({ label: fromYear + 1 + i, school }));
}

/**
 * May a league's roster row link, by name alone, to `playerId`? Yes when he
 * holds no college id, or when a proof of `proEvidence` says the two are one
 * person. `season` is the row's stint year: NB holds nobody by the row's id, so
 * it is the first pro year NB would give him, unless the player found already
 * played in the league.
 */
export async function nameMatchMayLink(
  ctx: MutationCtx,
  league: BasketballLeague,
  sportId: Id<"selectorOptions">,
  row: { key: string; fullName: string; birthDate?: string },
  playerId: Id<"players">,
  season: number,
): Promise<boolean> {
  const ids = await sourceIdsOfPlayer(ctx, playerId);
  const athleteIds = ids[COLLEGE_SLOT_OF[league]];
  const otherGender = ids[COLLEGE_SLOT_OF[league === "nba" ? "wnba" : "nba"]];
  if (athleteIds === undefined && otherGender === undefined) return true;
  // A woman's college id says nothing for an NBA row, nor a man's for a WNBA one.
  if (athleteIds === undefined) return false;

  const player = await ctx.db.get(playerId);
  if (!player) return false;
  const rowYear = datableBirthYear(row.birthDate);
  // The plan lets the birth year stand for the date when NB holds only the year.
  const sameBirth =
    player.birthDate !== undefined
      ? player.birthDate === row.birthDate
      : player.birthYear !== undefined && player.birthYear === rowYear;
  const career = await readBasketballCareer(ctx, player, sportId);
  const seasons = career.collegeStints.flatMap(seasonsOf).sort((a, b) => a.label - b.label);
  if (seasons.length === 0) return sameBirth;

  const evidence = proEvidence(
    {
      gender: league === "nba" ? "men" : "women",
      athleteIds,
      // The loader has just matched the row to this name or to one of its aliases.
      name: row.fullName,
      seasons,
      ...(player.birthDate !== undefined ? { birthDate: player.birthDate } : {}),
    },
    {
      playerId,
      nameNormalized: normalizePlayerName(row.fullName),
      league,
      athleteIds: [row.key],
      ...(rowYear !== undefined ? { birthDate: row.birthDate } : {}),
      ...(career.pro[league] === undefined ? { firstYear: season } : {}),
      collegeStints: [],
    },
  );
  return evidence.kind === "proven" || (evidence.kind === "unproven" && sameBirth);
}
