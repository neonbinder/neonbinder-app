import { describe, expect, test } from "vitest";
import { isCflTeamId } from "../sourceSlots";
import { CFL_CLUBS } from "./clubs";

describe("CFL_CLUBS", () => {
  test("the nine clubs, by cfl.ca team id", () => {
    expect(CFL_CLUBS.map((c) => c.teamId)).toEqual(["1", "6", "7", "8", "11", "13", "17", "19", "20"]);
  });

  test("every id passes the team id guard, and no id or name is repeated", () => {
    expect(CFL_CLUBS.every((c) => isCflTeamId(c.teamId))).toBe(true);
    expect(new Set(CFL_CLUBS.map((c) => c.teamId)).size).toBe(CFL_CLUBS.length);
    expect(new Set(CFL_CLUBS.map((c) => c.name)).size).toBe(CFL_CLUBS.length);
    expect(CFL_CLUBS.every((c) => c.name !== "" && c.name.trim() === c.name)).toBe(true);
  });
});
