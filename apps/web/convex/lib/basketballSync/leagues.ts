/**
 * NEO-834 (A4) - the one league table of the basketball night: for each ESPN
 * league, the slots its people and teams are stored in, the sync source its
 * questions are stamped with, and the ops-state pass that records it. Every
 * ESPN basketball id is scoped to its league (a player id 91 is two different
 * people in the NBA and the WNBA), so nothing in the night reads a slot without
 * naming its league.
 *
 * Pure and env-free.
 */
import type { BasketballLeague } from "../../adapters/sportsdataverse";
import type { PlayerSourceSlot, SyncSource } from "../sourceSlots";
import type { BasketballTeamSlot } from "./proWorld";
import type { BasketballSyncPass } from "./state";

export type { BasketballLeague } from "../../adapters/sportsdataverse";

export const BASKETBALL_LEAGUES: ReadonlyArray<BasketballLeague> = ["nba", "wnba"];

export type LeagueFacts = {
  /** The slot a roster person's ESPN athlete id lives in. */
  rosterSlot: PlayerSourceSlot;
  /** The slot a head coach's ESPN coach id lives in. */
  coachSlot: PlayerSourceSlot;
  /** The slot on `teams.externalIds` holding the league's ESPN team id. */
  teamSlot: BasketballTeamSlot;
  /** What a roster question is stamped with (the release file's own source). */
  rosterSource: SyncSource;
  rosterPass: Extract<BasketballSyncPass, "nbaRosters" | "wnbaRosters">;
  coachPass: Extract<BasketballSyncPass, "nbaCoaches" | "wnbaCoaches">;
  /** How the league's id reads in an operator-facing line. */
  label: string;
};

export const LEAGUE_FACTS: Record<BasketballLeague, LeagueFacts> = {
  nba: {
    rosterSlot: "espnNbaAthleteId",
    coachSlot: "espnNbaCoachId",
    teamSlot: "espnNbaTeamId",
    rosterSource: "hoopr",
    rosterPass: "nbaRosters",
    coachPass: "nbaCoaches",
    label: "NBA",
  },
  wnba: {
    rosterSlot: "espnWnbaAthleteId",
    coachSlot: "espnWnbaCoachId",
    teamSlot: "espnWnbaTeamId",
    rosterSource: "wehoop",
    rosterPass: "wnbaRosters",
    coachPass: "wnbaCoaches",
    label: "WNBA",
  },
};

/** What both leagues' head-coach questions are stamped with. */
export const BASKETBALL_COACH_SOURCE: SyncSource = "espnBasketball";

/**
 * A source key scoped by its slot. The plan phase carries creates, questions
 * and link targets across steps as bare keys, and an ESPN id repeats across
 * leagues (and between a player and a coach), so the writer scopes what it
 * returns and strips the scope off what it is handed back.
 */
export const scopeKey = (slot: PlayerSourceSlot, key: string): string => `${slot}:${key}`;

/** The keys in `scoped` that belong to `slot`, bare. */
export function keysInSlot(slot: PlayerSourceSlot, scoped: ReadonlyArray<string> | undefined): string[] {
  const prefix = `${slot}:`;
  return (scoped ?? []).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
}
