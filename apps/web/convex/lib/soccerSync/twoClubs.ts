/**
 * NEO-956 - a person ESPN lists on two clubs' rosters at once. ESPN sometimes
 * gives two namesakes one athlete id, so writing what such a row says can put a
 * player at a club he never played for, again every night. The night writes
 * nothing for him and names him, with his clubs, for research.
 *
 * The plan reads every roster before the night's first write, so it is where
 * two clubs are seen; the apply is handed the answer. A club is its ESPN team
 * id, so one club in two competitions is one club. Men's and women's ids are
 * separate.
 *
 * Both records ride in the carry between steps: arrays only (Convex caps an
 * object at 1024 keys), and a club's ids as one string.
 *
 * Pure and env-free.
 */
import type { SoccerSyncPass } from "./state";

type Club = { teamId: string; name: string };

/** One club's athlete ids seen there first, comma-joined. */
export type SeenRoster = Club & { pass: SoccerSyncPass; ids: string };

export type TwoClubPerson = {
  pass: SoccerSyncPass;
  athleteId: string;
  name: string;
  clubs: Club[];
};

/**
 * Add the rosters one league gave the night. `seen` and `held` are appended to;
 * the answer is how many people are newly on two clubs.
 */
export function noteRosters(
  seen: SeenRoster[],
  held: TwoClubPerson[],
  pass: SoccerSyncPass,
  rosters: ReadonlyArray<{ club: Club; players: ReadonlyArray<{ athleteId: string; fullName: string }> }>,
): number {
  const firstClub = new Map<string, Club>();
  for (const roster of seen) {
    if (roster.pass !== pass) continue;
    for (const id of roster.ids.split(",")) firstClub.set(id, roster);
  }
  const byId = new Map(held.filter((p) => p.pass === pass).map((p) => [p.athleteId, p]));
  let added = 0;
  for (const { club, players } of rosters) {
    const { teamId, name } = club;
    const fresh: string[] = [];
    for (const player of players) {
      const first = firstClub.get(player.athleteId);
      if (!first) {
        firstClub.set(player.athleteId, { teamId, name });
        fresh.push(player.athleteId);
        continue;
      }
      if (first.teamId === teamId) continue;
      let person = byId.get(player.athleteId);
      if (!person) {
        person = {
          pass,
          athleteId: player.athleteId,
          name: player.fullName,
          clubs: [{ teamId: first.teamId, name: first.name }],
        };
        byId.set(player.athleteId, person);
        held.push(person);
        added += 1;
      }
      if (!person.clubs.some((c) => c.teamId === teamId)) person.clubs.push({ teamId, name });
    }
    if (fresh.length > 0) seen.push({ pass, teamId, name, ids: fresh.join(",") });
  }
  return added;
}
