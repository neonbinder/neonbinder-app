import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { IDS } from "./ids";

/**
 * NEO-681 — the players and teams the demo's Tidy Up cards point at. Invented
 * players, real franchises. The stints (`teamYears`) are the evidence Tidy Up
 * reads: a player with one team in the card's window pre-fills that team, a
 * player traded mid-year shows both, each with the years the player was there.
 */

export type TeamDoc = FunctionReturnType<typeof api.teams.getManyByIds>[number];
export type PlayerStint = { teamId: Id<"teams">; fromYear?: number; toYear?: number };

export interface PlayerRow {
  id: Id<"players">;
  name: string;
  stints: PlayerStint[];
}

const tid = (slug: string) => `tm_${slug}` as Id<"teams">;
const pid = (slug: string) => `pl_${slug}` as Id<"players">;

const team = (slug: string, location: string, name: string, from: number): TeamDoc => ({
  _id: tid(slug),
  _creationTime: 1_780_000_000_000,
  lastUpdated: 1_780_000_000_000,
  name,
  location,
  nameNormalized: `${location} ${name}`.toLowerCase().split(" ").sort().join(" "),
  sportId: IDS.sport,
  yearsActive: { from },
});

export const TEAMS: readonly TeamDoc[] = [
  team("padres", "San Diego", "Padres", 1969),
  team("mets", "New York", "Mets", 1962),
  team("cubs", "Chicago", "Cubs", 1876),
  team("dodgers", "Los Angeles", "Dodgers", 1958),
  team("guardians", "Cleveland", "Guardians", 2022),
];

export const TEAM_BY_ID = new Map<string, TeamDoc>(TEAMS.map((t) => [t._id as string, t]));

const stint = (slug: string, fromYear: number, toYear?: number): PlayerStint => ({
  teamId: tid(slug),
  fromYear,
  ...(toYear ? { toYear } : {}),
});

/** Name, then stints. Slugs are the card seeds' keys. */
export const PLAYERS: readonly PlayerRow[] = [
  { id: pid("whitlock"), name: "Luther Whitlock", stints: [stint("padres", 2023)] },
  { id: pid("granger"), name: "Everett Granger", stints: [stint("mets", 2021, 2025), stint("cubs", 2025)] },
  { id: pid("valenzuela"), name: "Silas Valenzuela", stints: [stint("dodgers", 2022)] },
  { id: pid("ferreira"), name: "Leif Ferreira", stints: [stint("guardians", 2022, 2024), stint("padres", 2025)] },
  { id: pid("fairweather"), name: "Jun Fairweather", stints: [stint("cubs", 2020, 2023), stint("mets", 2024)] },
  { id: pid("rutherford"), name: "Hollis Rutherford", stints: [stint("dodgers", 2019)] },
];

export const PLAYER_BY_ID = new Map<string, PlayerRow>(PLAYERS.map((p) => [p.id as string, p]));
export const playerId = pid;
export const teamId = tid;
