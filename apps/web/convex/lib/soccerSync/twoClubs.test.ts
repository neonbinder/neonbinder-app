/** NEO-956 - who is on two clubs' rosters at once. Every name and id is invented. */
import { describe, expect, test } from "vitest";
import { SOCCER_HELD_CLUBS_MAX, SOCCER_HELD_MAX } from "./state";
import { carryHeld, noteRosters, toStoredHeld, type SeenRoster, type TwoClubPerson } from "./twoClubs";

const roster = (teamId: string, ...athleteIds: string[]) => ({
  club: { teamId, name: `Club ${teamId}` },
  players: athleteIds.map((athleteId) => ({ athleteId, fullName: `Invented ${athleteId}` })),
});

describe("noteRosters", () => {
  test("two clubs across two calls; a third is added; the same club again is not a second", () => {
    const seen: SeenRoster[] = [];
    const held: TwoClubPerson[] = [];
    noteRosters(seen, held, "mensClubs", [roster("1", "10", "11")]);
    noteRosters(seen, held, "mensClubs", [roster("1", "10", "11"), roster("2", "10")]);
    noteRosters(seen, held, "mensClubs", [roster("3", "10"), roster("2", "10")]);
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
    noteRosters(seen, held, "womensClubs", [roster("2", "10")]);
    expect(held).toEqual([]);
  });

  test("the same id held in both passes gives two records", () => {
    const seen: SeenRoster[] = [];
    const held: TwoClubPerson[] = [];
    noteRosters(seen, held, "mensClubs", [roster("1", "10"), roster("2", "10")]);
    noteRosters(seen, held, "womensClubs", [roster("3", "10"), roster("4", "10")]);
    expect(held.map((p) => [p.pass, p.athleteId, p.clubs.map((c) => c.teamId)])).toEqual([
      ["mensClubs", "10", ["1", "2"]],
      ["womensClubs", "10", ["3", "4"]],
    ]);
  });

  test.each([
    ["a long name is cut to the stored length", "a".repeat(130), "a".repeat(120)],
    ["a cut through a surrogate pair leaves no half", `${"a".repeat(119)}\u{1F600}`, "a".repeat(119)],
  ])("%s", (_label, fullName, stored) => {
    const seen: SeenRoster[] = [];
    const held: TwoClubPerson[] = [];
    for (const teamId of ["1", "2"]) {
      noteRosters(seen, held, "mensClubs", [
        { club: { teamId, name: `Club ${teamId}` }, players: [{ athleteId: "10", fullName }] },
      ]);
    }
    expect(held.map((p) => p.name)).toEqual([stored]);
  });
});

const club = (teamId: string) => ({ teamId, name: `Club ${teamId}` });
const person = (athleteId: string, ...teamIds: string[]) => ({
  athleteId,
  name: `Invented ${athleteId}`,
  clubs: teamIds.map(club),
});
const readClubs = (...teamIds: string[]): SeenRoster[] =>
  teamIds.map((teamId) => ({ pass: "mensClubs", ...club(teamId), ids: "" }));

describe("carryHeld", () => {
  test("a stored person is kept while a recorded club is unread, and released when all are read", () => {
    const stored = [person("10", "1", "2")];
    expect(carryHeld("mensClubs", stored, [], readClubs("1"))).toEqual([
      { pass: "mensClubs", ...stored[0], kept: true },
    ]);
    expect(carryHeld("mensClubs", stored, [], readClubs("1", "2"))).toEqual([]);
  });

  test("found again, he records tonight's clubs and the recorded ones still unread", () => {
    const found: TwoClubPerson[] = [{ pass: "mensClubs", ...person("10", "1", "3") }];
    expect(carryHeld("mensClubs", [person("10", "1", "2")], found, readClubs("1", "3"))).toEqual([
      { pass: "mensClubs", ...person("10", "1", "3", "2") },
    ]);
    expect(carryHeld("mensClubs", [person("10", "1", "2")], found, readClubs("1", "2", "3"))).toEqual(found);
  });

  test("the other pass's clubs and people are not read for this one", () => {
    const found: TwoClubPerson[] = [{ pass: "womensClubs", ...person("10", "1", "2") }];
    expect(carryHeld("mensClubs", [], found, [])).toEqual([]);
    const otherPass: SeenRoster[] = [{ pass: "womensClubs", ...club("1"), ids: "" }];
    expect(carryHeld("mensClubs", [person("10", "1")], [], otherPass)).toHaveLength(1);
  });

  test("what is stored is bounded, people held before first", () => {
    const stored = [person("1", "1", "2")];
    const found: TwoClubPerson[] = Array.from({ length: SOCCER_HELD_MAX }, (_, i) => ({
      pass: "mensClubs" as const,
      ...person(String(100 + i), "3", "4", "5", "6", "7", "8", "9"),
    }));
    const out = toStoredHeld("mensClubs", carryHeld("mensClubs", stored, found, readClubs("3")));
    expect(out).toHaveLength(SOCCER_HELD_MAX);
    expect(out[0]).toEqual(stored[0]);
    expect(out[1].clubs).toHaveLength(SOCCER_HELD_CLUBS_MAX);
  });
});
