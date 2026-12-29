/** NEO-956 - who is on two clubs' rosters at once. Every name and id is invented. */
import { describe, expect, test } from "vitest";
import { noteRosters, type SeenRoster, type TwoClubPerson } from "./twoClubs";

const roster = (teamId: string, ...athleteIds: string[]) => ({
  club: { teamId, name: `Club ${teamId}` },
  players: athleteIds.map((athleteId) => ({ athleteId, fullName: `Invented ${athleteId}` })),
});

describe("noteRosters", () => {
  test("two clubs across two calls; a third is added; the same club again is not a second", () => {
    const seen: SeenRoster[] = [];
    const held: TwoClubPerson[] = [];
    expect(noteRosters(seen, held, "mensClubs", [roster("1", "10", "11")])).toBe(0);
    expect(noteRosters(seen, held, "mensClubs", [roster("1", "10", "11"), roster("2", "10")])).toBe(1);
    expect(noteRosters(seen, held, "mensClubs", [roster("3", "10"), roster("2", "10")])).toBe(0);
    expect(held).toEqual([
      {
        pass: "mensClubs",
        athleteId: "10",
        name: "Invented 10",
        clubs: [
          { teamId: "1", name: "Club 1" },
          { teamId: "2", name: "Club 2" },
          { teamId: "3", name: "Club 3" },
        ],
      },
    ]);
  });

  test("the passes do not see each other's ids", () => {
    const seen: SeenRoster[] = [];
    const held: TwoClubPerson[] = [];
    noteRosters(seen, held, "mensClubs", [roster("1", "10")]);
    expect(noteRosters(seen, held, "womensClubs", [roster("2", "10")])).toBe(0);
    expect(held).toEqual([]);
  });
});
