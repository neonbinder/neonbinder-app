/**
 * NEO-771 (S4): nflverse team codes -> NB era rows (D7), driven by the codes
 * in the synthetic roster fixtures.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { getSeasonRoster } from "../../adapters/nflverse";
import { detectNflTeam, detectNflTeams, type NflTeamEra } from "./teams";

const fixture = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8");

async function rosterRows(season: number) {
  const r = await getSeasonRoster(season, {
    fetch: (async () => new Response(fixture(`roster_${season}.csv`))) as typeof fetch,
  });
  if (!r.ok) throw new Error(r.error);
  return r.data.rows;
}

const id = (s: string) => s as Id<"teams">;

describe("detectNflTeam", () => {
  test("one era covering the season is present", () => {
    expect(detectNflTeam("CHI", 2026, [{ id: id("chi"), yearsActive: { from: 1922 } }])).toEqual({
      state: "present",
      code: "CHI",
      eraId: id("chi"),
      rosterWaits: false,
    });
  });

  test("an undated era is never excluded: it answers for any season", () => {
    expect(detectNflTeam("ATL", 2026, [{ id: id("atl") }]).state).toBe("present");
  });

  test("a code no NB row holds is unknown and its rows wait (no question)", () => {
    expect(detectNflTeam("LV", 2026, [])).toEqual({ state: "unknown", code: "LV", rosterWaits: true });
  });

  test("the season picks among a code's eras", () => {
    const eras: NflTeamEra[] = [
      { id: id("stl"), yearsActive: { from: 1995, to: 2015 } },
      { id: id("la"), yearsActive: { from: 2016 } },
    ];
    expect(detectNflTeam("LA", 2010, eras)).toMatchObject({ state: "present", eraId: id("stl") });
    expect(detectNflTeam("LA", 2026, eras)).toMatchObject({ state: "present", eraId: id("la") });
  });

  test("two eras both covering the season, or a lone era ended before it, is ambiguous", () => {
    expect(
      detectNflTeam("DAL", 2026, [
        { id: id("a"), yearsActive: { from: 1960 } },
        { id: id("b") },
      ]),
    ).toEqual({ state: "ambiguous", code: "DAL", eraIds: [id("a"), id("b")], rosterWaits: true });
    expect(detectNflTeam("OAK", 2026, [{ id: id("oak"), yearsActive: { from: 1995, to: 2019 } }]).state).toBe(
      "ambiguous",
    );
  });
});

describe("detectNflTeams over a season roster", () => {
  test("every code once; the unlinked ones listed, sorted", async () => {
    const rows = await rosterRows(2026);
    const linked = new Map<string, NflTeamEra[]>([
      ["ARI", [{ id: id("ari"), yearsActive: { from: 1994 } }]],
      ["ATL", [{ id: id("atl"), yearsActive: { from: 1966 } }]],
      ["CHI", [{ id: id("chi"), yearsActive: { from: 1922 } }]],
      ["DAL", [{ id: id("dal"), yearsActive: { from: 1960 } }]],
    ]);
    const { byCode, unknown } = detectNflTeams(
      rows.map((r) => r.team),
      2026,
      linked,
    );
    expect([...byCode.keys()].sort()).toEqual(["ARI", "ATL", "BAL", "CHI", "DAL", "LA", "LV"]);
    expect(unknown).toEqual(["BAL", "LA", "LV"]);
    expect(byCode.get("ATL")).toMatchObject({ state: "present", eraId: id("atl") });
  });
});
