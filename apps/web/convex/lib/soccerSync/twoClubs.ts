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
 * A person held once stays held until every club recorded for him has been read
 * again in one night (`carryHeld`), so one failed request does not release him.
 * That record is what ESPN listed, kept on `soccerSyncState.heldPeople`; no
 * operator answered anything.
 *
 * Both records ride in the carry between steps: arrays only (Convex caps an
 * object at 1024 keys), and a club's ids as one string.
 *
 * Pure and env-free.
 */
import { MAX_PLAYER_NAME_LENGTH } from "../../../lib/players/name-limits";
import { SOCCER_HELD_CLUBS_MAX, SOCCER_HELD_MAX, type SoccerHeldPerson, type SoccerSyncPass } from "./state";

type Club = { teamId: string; name: string };

/** One club's athlete ids seen there first, comma-joined. */
export type SeenRoster = Club & { pass: SoccerSyncPass; ids: string };

export type TwoClubPerson = {
  pass: SoccerSyncPass;
  athleteId: string;
  name: string;
  clubs: Club[];
  /** Held from an earlier night; tonight's rosters do not show him on two clubs. */
  kept?: true;
};

/** ESPN's athlete name, cut to the length NB stores and never mid-character. */
const clipName = (name: string): string => name.slice(0, MAX_PLAYER_NAME_LENGTH).replace(/\p{Cs}/gu, "");

/**
 * Add the rosters one league gave the night. `seen` and `held` are appended to;
 * `seen` gets an entry for every roster, so it is also the list of clubs read.
 */
export function noteRosters(
  seen: SeenRoster[],
  held: TwoClubPerson[],
  pass: SoccerSyncPass,
  rosters: ReadonlyArray<{ club: Club; players: ReadonlyArray<{ athleteId: string; fullName: string }> }>,
): void {
  const firstClub = new Map<string, Club>();
  for (const roster of seen) {
    if (roster.pass !== pass) continue;
    for (const id of roster.ids ? roster.ids.split(",") : []) firstClub.set(id, roster);
  }
  const byId = new Map(held.filter((p) => p.pass === pass).map((p) => [p.athleteId, p]));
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
          name: clipName(player.fullName),
          clubs: [{ teamId: first.teamId, name: first.name }],
        };
        byId.set(player.athleteId, person);
        held.push(person);
      }
      if (!person.clubs.some((c) => c.teamId === teamId)) person.clubs.push({ teamId, name });
    }
    seen.push({ pass, teamId, name, ids: fresh.join(",") });
  }
}

/**
 * Who one pass holds tonight: the people `found` on two clubs, and the people
 * `stored` from earlier nights for whom a recorded club was not read tonight.
 * Stored people come first, so the storage cap drops the newest.
 */
export function carryHeld(
  pass: SoccerSyncPass,
  stored: ReadonlyArray<SoccerHeldPerson>,
  found: ReadonlyArray<TwoClubPerson>,
  seen: ReadonlyArray<SeenRoster>,
): TwoClubPerson[] {
  const read = new Set(seen.filter((s) => s.pass === pass).map((s) => s.teamId));
  const tonight = new Map(found.filter((p) => p.pass === pass).map((p) => [p.athleteId, p]));
  const held: TwoClubPerson[] = [];
  for (const before of stored) {
    const unread = before.clubs.filter((c) => !read.has(c.teamId));
    const person = tonight.get(before.athleteId);
    if (person) {
      tonight.delete(before.athleteId);
      held.push({ ...person, clubs: [...person.clubs, ...unread] });
    } else if (unread.length > 0) {
      held.push({ pass, ...before, kept: true });
    }
  }
  held.push(...tonight.values());
  return held;
}

/** One pass's list as `soccerSyncState.heldPeople` stores it, within its bounds. */
export function toStoredHeld(pass: SoccerSyncPass, held: ReadonlyArray<TwoClubPerson>): SoccerHeldPerson[] {
  return held
    .filter((p) => p.pass === pass)
    .slice(0, SOCCER_HELD_MAX)
    .map(({ athleteId, name, clubs }) => ({ athleteId, name, clubs: clubs.slice(0, SOCCER_HELD_CLUBS_MAX) }));
}
