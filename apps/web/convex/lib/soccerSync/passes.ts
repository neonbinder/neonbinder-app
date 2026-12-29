/**
 * NEO-956 - what the two soccer passes differ by. ESPN's soccer athlete ids are
 * kept in one slot for men and one for women, and a row of one gender sets the
 * other gender's players aside (`candidateDrop`). Which gender a league is comes
 * from `ESPN_SOCCER_LEAGUES`, never from ESPN's `gender` field.
 *
 * Pure and env-free.
 */
import type { CandidateDrop } from "../../bulkLoad";
import type { PlayerSourceSlot, SyncSource } from "../sourceSlots";
import type { SoccerSyncPass } from "./state";

export const SOCCER_SYNC_SOURCE = "espnSoccer" satisfies SyncSource;

export type SoccerPassFacts = {
  /** The slot a roster person's ESPN athlete id lives in. */
  rosterSlot: PlayerSourceSlot;
  /** The same-name players the loader sets aside: the other gender's. */
  candidateDrop: CandidateDrop;
};

export const SOCCER_PASS_FACTS: Record<SoccerSyncPass, SoccerPassFacts> = {
  mensClubs: { rosterSlot: "espnSoccerAthleteId", candidateDrop: "womensSoccer" },
  womensClubs: { rosterSlot: "espnWomensSoccerAthleteId", candidateDrop: "mensSoccer" },
};

export const soccerPassOf = (gender: "men" | "women"): SoccerSyncPass =>
  gender === "men" ? "mensClubs" : "womensClubs";
