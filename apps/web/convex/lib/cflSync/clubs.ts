/**
 * NEO-1033 — the nine clubs the nightly reads, one cfl.ca roster call each
 * (`adapters/cfl.ts`). Pure.
 *
 * `teamId` is cfl.ca's `team_id`, as text: the value the club's NB team rows
 * carry in `teams.externalIds.cflTeamId`. `name` is for the night's notes only.
 * The feed's team object states no name, so there is nothing to compare it
 * with, and no rule reads it: a club that renames gets its new name here in a
 * PR.
 */

export type CflClub = {
  /** cfl.ca's `team_id`. */
  teamId: string;
  /** The club's name, for notes. */
  name: string;
};

export const CFL_CLUBS: ReadonlyArray<CflClub> = [
  { teamId: "1", name: "BC Lions" },
  { teamId: "6", name: "Calgary Stampeders" },
  { teamId: "7", name: "Edmonton Elks" },
  { teamId: "8", name: "Hamilton Tiger-Cats" },
  { teamId: "11", name: "Montreal Alouettes" },
  { teamId: "13", name: "Ottawa Redblacks" },
  { teamId: "17", name: "Saskatchewan Roughriders" },
  { teamId: "19", name: "Toronto Argonauts" },
  { teamId: "20", name: "Winnipeg Blue Bombers" },
];
