/**
 * NEO-835 - college basketball's descriptions for the shared write paths, one
 * per ESPN college league: rosters (`applyCollegeRows`) and head coaches
 * (`applyCoachRows`). Men and women share a school row and its one ESPN team
 * id, and nothing else: each league has its own person slots, its own questions
 * and its own pro league.
 *
 * Every season here is the file's label L; its stint is `{L-1, L}`.
 */
import type { CollegeBasketballLeague } from "../../adapters/sportsdataverse";
import type { CandidateDrop } from "../../bulkLoad";
import { datableBirthYear } from "../../mlbSyncWrites";
import type { CollegeRosterSource } from "../sourceCollegeWrites";
import type { CoachSource } from "../sourceRosterWrites";
import { seasonSpanOfSource, type PlayerSourceSlot, type SyncSource } from "../sourceSlots";
import { planBasketballPlayerLinks } from "./identity";
import { LEAGUE_FACTS, type BasketballLeague } from "./leagues";
import { basketballSportId, BASKETBALL_SYNC_SPORT } from "./sportRow";

export type { CollegeBasketballLeague } from "../../adapters/sportsdataverse";

export const COLLEGE_BASKETBALL_LEAGUES: ReadonlyArray<CollegeBasketballLeague> = ["mcbb", "wcbb"];

export type CollegeLeagueFacts = {
  rosterSlot: PlayerSourceSlot;
  coachSlot: PlayerSourceSlot;
  rosterSource: SyncSource;
  /** The pro league this league's players go on to. */
  proLeague: BasketballLeague;
  /** The gender a row is NOT: a same-name candidate of it is set aside (D7). */
  otherGender: CandidateDrop;
};

export const COLLEGE_LEAGUE_FACTS: Record<CollegeBasketballLeague, CollegeLeagueFacts> = {
  mcbb: {
    rosterSlot: "espnMcbbAthleteId",
    coachSlot: "espnMcbbCoachId",
    rosterSource: "hooprCollege",
    proLeague: "nba",
    otherGender: "womensBasketball",
  },
  wcbb: {
    rosterSlot: "espnWcbbAthleteId",
    coachSlot: "espnWcbbCoachId",
    rosterSource: "wehoopCollege",
    proLeague: "wnba",
    otherGender: "mensBasketball",
  },
};

export const otherCollegeLeague = (league: CollegeBasketballLeague): CollegeBasketballLeague =>
  league === "mcbb" ? "wcbb" : "mcbb";

/** The slots that mark a player as an NBA or WNBA one: he gets no college id, whichever file his row is in. */
export const PRO_ATHLETE_SLOTS: ReadonlyArray<PlayerSourceSlot> = [LEAGUE_FACTS.nba.rosterSlot, LEAGUE_FACTS.wnba.rosterSlot];

/** A college league's roster description; `TeamCode` is the school's `espnCollegeBasketballTeamId`. */
export function collegeBasketballRosterSource(league: CollegeBasketballLeague): CollegeRosterSource<string> {
  const f = COLLEGE_LEAGUE_FACTS[league];
  const span = seasonSpanOfSource(f.rosterSource);
  return {
    sport: BASKETBALL_SYNC_SPORT,
    sportId: basketballSportId,
    syncSource: f.rosterSource,
    rosterSlot: f.rosterSlot,
    newPeople: { by: "decision", proSlots: PRO_ATHLETE_SLOTS },
    span,
    notCreatedCount: "skippedNotD1",
    loaderRow: (row, teamCode, teamId, season) => {
      const birthYear = datableBirthYear(row.birthDate);
      return {
        key: row.key,
        name: row.name,
        ...(birthYear !== undefined ? { birthYear, birthDate: row.birthDate } : {}),
        sourceId: { slot: f.rosterSlot, value: row.key },
        sourceTeamIds: { slot: "espnCollegeBasketballTeamId", values: [teamCode] },
        candidateDrop: f.otherGender,
        stints: [{ teamId, fromYear: season - span, toYear: season }],
      };
    },
  };
}

/** A college league's head-coach description. */
export function collegeBasketballCoachSource(league: CollegeBasketballLeague): CoachSource {
  const f = COLLEGE_LEAGUE_FACTS[league];
  return {
    sport: BASKETBALL_SYNC_SPORT,
    sportId: basketballSportId,
    syncSource: "espnCollegeBasketball",
    coachSlot: f.coachSlot,
    span: seasonSpanOfSource("espnCollegeBasketball"),
    planLinks: (results, nightShared) => planBasketballPlayerLinks(f.coachSlot, results, nightShared),
  };
}
