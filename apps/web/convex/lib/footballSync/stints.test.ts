/**
 * NEO-771 (S4): the football stint rules (D3, D4) over the synthetic roster
 * fixtures: a team change between seasons, and a CUT closing an open stint.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { getSeasonRoster } from "../../adapters/nflverse";
import { classifyStint, cutsFrom, planCut, type StoredStint } from "./stints";

const fixture = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8");

async function rosterRows(season: number) {
  const r = await getSeasonRoster(season, {
    fetch: (async () => new Response(fixture(`roster_${season}.csv`))) as typeof fetch,
  });
  if (!r.ok) throw new Error(r.error);
  return r.data.rows;
}

const team = (code: string) => `team-${code}` as Id<"teams">;

describe("a season roster row adds or extends a stint (D3)", () => {
  test("team change between seasons: ARI 2025 then ATL 2026 are two stints", async () => {
    const r2025 = (await rosterRows(2025)).find((r) => r.gsisId === "00-0090001");
    const r2026 = (await rosterRows(2026)).find((r) => r.gsisId === "00-0090001");
    expect([r2025?.team, r2026?.team]).toEqual(["ARI", "ATL"]);

    let career: StoredStint[] = [];
    const first = classifyStint(career, { teamId: team("ARI"), season: 2025 });
    expect(first).toEqual({ kind: "new", stint: { teamId: team("ARI"), fromYear: 2025, toYear: 2025 } });
    if (first.kind === "new") career = [first.stint];

    const second = classifyStint(career, { teamId: team("ATL"), season: 2026 });
    expect(second).toEqual({ kind: "new", stint: { teamId: team("ATL"), fromYear: 2026, toYear: 2026 } });
  });

  test("the same team the next season extends; a rerun of the night adds nothing", async () => {
    const rows = await rosterRows(2026);
    const row = rows.find((r) => r.gsisId === "00-0090003");
    expect(row?.team).toBe("CHI");
    const career: StoredStint[] = [{ teamId: team("CHI"), fromYear: 2023, toYear: 2025 }];
    expect(classifyStint(career, { teamId: team("CHI"), season: 2026 })).toEqual({
      kind: "extend",
      index: 0,
      toYear: 2026,
    });
    expect(
      classifyStint([{ teamId: team("CHI"), fromYear: 2023, toYear: 2026 }], { teamId: team("CHI"), season: 2026 }),
    ).toEqual({ kind: "present" });
  });

  test("a non-ACT status still counts (DEV, RES)", async () => {
    const rows = await rosterRows(2025);
    expect(rows.filter((r) => r.status !== "ACT").map((r) => r.status).sort()).toEqual(["DEV", "RES"]);
    for (const r of rows.filter((x) => x.status !== "ACT")) {
      expect(classifyStint([], { teamId: team(r.team), season: 2025 }).kind).toBe("new");
    }
  });
});

describe("a CUT closes an open stint (D4)", () => {
  test("cutsFrom keeps the CUT rows only, one per player and team", async () => {
    const rows = await rosterRows(2026);
    expect(cutsFrom(rows)).toEqual([{ gsisId: "00-0090002", team: "BAL" }]);
    expect(cutsFrom([...rows, ...rows])).toHaveLength(1);
    // A player absent from the file (00-0090011, CUT only in players.csv) is no cut.
    expect(cutsFrom(rows).some((c) => c.gsisId === "00-0090011")).toBe(false);
  });

  test("an OPEN stint on the cutting team ends at S; the CUT row's own season is present first", () => {
    const career: StoredStint[] = [
      { teamId: team("BAL"), fromYear: 2021 },
      { teamId: team("ARI"), fromYear: 2018, toYear: 2020 },
    ];
    expect(classifyStint(career, { teamId: team("BAL"), season: 2026 })).toEqual({ kind: "present" });
    expect(planCut(career, { teamId: team("BAL"), season: 2026 })).toEqual([{ index: 0, toYear: 2026 }]);
  });

  test("closed stints, coach stints, undated stints and other teams are untouched", () => {
    const career: StoredStint[] = [
      { teamId: team("BAL"), fromYear: 2021, toYear: 2025 },
      { teamId: team("BAL"), fromYear: 2026, role: "manager" },
      { teamId: team("BAL") },
      { teamId: team("ARI"), fromYear: 2024 },
    ];
    expect(planCut(career, { teamId: team("BAL"), season: 2026 })).toEqual([]);
  });

  test("a stint opened after S never ends before it started", () => {
    expect(planCut([{ teamId: team("BAL"), fromYear: 2027 }], { teamId: team("BAL"), season: 2026 })).toEqual([
      { index: 0, toYear: 2027 },
    ]);
  });
});
