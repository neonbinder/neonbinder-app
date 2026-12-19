/**
 * NEO-907 (H2): which NB row an NHL team id means in a season (D8).
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { detectNhlTeam, detectNhlTeams, nhlTeamRowOf, type NhlTeamEra } from "./world";

const t = (s: string) => s as Id<"teams">;

// Id 24: two rows, the earlier name closed when the club changed it.
const ducks: NhlTeamEra[] = [
  { id: t("mighty"), yearsActive: { from: 1993, to: 2005 } },
  { id: t("ducks"), yearsActive: { from: 2006 } },
];
// Id 16: the same shape.
const hawks: NhlTeamEra[] = [
  { id: t("blackHawks"), yearsActive: { from: 1926, to: 1985 } },
  { id: t("blackhawks"), yearsActive: { from: 1986 } },
];

describe("detectNhlTeam", () => {
  test("two rows on one id: the season picks the row", () => {
    expect(nhlTeamRowOf(detectNhlTeam("24", 2005, ducks))).toBe("mighty");
    expect(nhlTeamRowOf(detectNhlTeam("24", 2006, ducks))).toBe("ducks");
    expect(nhlTeamRowOf(detectNhlTeam("16", 1985, hawks))).toBe("blackHawks");
    expect(nhlTeamRowOf(detectNhlTeam("16", 1986, hawks))).toBe("blackhawks");
  });

  test("a season no row covers waits as ambiguous, and nothing is picked", () => {
    const d = detectNhlTeam("24", 1990, ducks);
    expect(d).toEqual({ state: "ambiguous", code: "24", eraIds: [t("mighty"), t("ducks")], rosterWaits: true });
    expect(nhlTeamRowOf(d)).toBeNull();
  });

  test("two rows that both cover the season wait as ambiguous", () => {
    const overlap: NhlTeamEra[] = [
      { id: t("a"), yearsActive: { from: 2000 } },
      { id: t("b"), yearsActive: { from: 2010 } },
    ];
    expect(detectNhlTeam("9", 2015, overlap).state).toBe("ambiguous");
  });

  test("no row holding the id is unknown and waits; a lone undated row is the row", () => {
    expect(detectNhlTeam("99", 2026, [])).toEqual({ state: "unknown", code: "99", rosterWaits: true });
    expect(nhlTeamRowOf(detectNhlTeam("7", 2026, [{ id: t("only") }]))).toBe("only");
  });
});

describe("detectNhlTeams", () => {
  test("each id once; unknown and ambiguous ids are listed sorted as waiting", () => {
    const { byId, waiting } = detectNhlTeams(["24", "16", "24", "99", "5"], 1990, new Map([
      ["24", ducks],
      ["16", hawks],
      ["5", [{ id: t("pens"), yearsActive: { from: 1967 } }]],
    ]));
    expect([...byId.keys()]).toEqual(["24", "16", "99", "5"]);
    expect(nhlTeamRowOf(byId.get("16") as never)).toBe("blackhawks");
    expect(waiting).toEqual(["24", "99"]);
  });
});
