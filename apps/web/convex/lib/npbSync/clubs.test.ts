import { describe, expect, test } from "vitest";
import { NPB_CLUBS, npbClubsAreWellFormed, sameClubName } from "./clubs";

describe("NPB_CLUBS", () => {
  test("twelve clubs, one roster letter and one seven-digit code each", () => {
    expect(NPB_CLUBS).toHaveLength(12);
    expect(npbClubsAreWellFormed()).toBe(true);
  });

  test("a malformed list is caught", () => {
    expect(npbClubsAreWellFormed(NPB_CLUBS.slice(1))).toBe(false);
    expect(npbClubsAreWellFormed(NPB_CLUBS.map((c, i) => (i === 1 ? { ...c, code: NPB_CLUBS[0].code } : c)))).toBe(false);
    expect(npbClubsAreWellFormed(NPB_CLUBS.map((c, i) => (i === 1 ? { ...c, code: "19470" } : c)))).toBe(false);
    expect(npbClubsAreWellFormed(NPB_CLUBS.map((c, i) => (i === 1 ? { ...c, letter: "G" } : c)))).toBe(false);
  });
});

describe("sameClubName", () => {
  test("whitespace is collapsed, nothing else is forgiven", () => {
    const club = NPB_CLUBS[0];
    expect(sameClubName(club.name, club)).toBe(true);
    expect(sameClubName(`  ${club.name.replace(" ", "   ")} `, club)).toBe(true);
    expect(sameClubName(club.name.toUpperCase(), club)).toBe(false);
    expect(sameClubName("Yomiuri Giants 2", club)).toBe(false);
  });
});
