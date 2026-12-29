/** NEO-956: the record of which season each soccer club was last read under. */
import { describe, expect, test } from "vitest";
import { mergeLeagueSeasons } from "./state";

const entry = (league: string, season: number, ...clubs: string[]) => ({ league, season, clubs });

describe("mergeLeagueSeasons", () => {
  test("tonight's league replaces its entries; an unread league keeps its own", () => {
    expect(
      mergeLeagueSeasons(
        [entry("eng.1", 2025, "1", "2"), entry("bra.1", 2026, "9")],
        [entry("eng.1", 2026, "1", "3")],
        new Set(["1", "3"]),
      ),
    ).toEqual([entry("bra.1", 2026, "9"), entry("eng.1", 2026, "1", "3")]);
  });

  test("a club listed tonight but not read keeps what is stored, also in a replaced league", () => {
    expect(
      mergeLeagueSeasons([entry("eng.1", 2025, "1", "2")], [entry("eng.1", 2026, "1")], new Set(["1", "2"])),
    ).toEqual([entry("eng.1", 2025, "2"), entry("eng.1", 2026, "1")]);
  });

  test("a club that moved league is in one entry only", () => {
    expect(
      mergeLeagueSeasons([entry("eng.2", 2025, "1", "2")], [entry("eng.1", 2026, "1")], new Set(["1", "2"])),
    ).toEqual([entry("eng.2", 2025, "2"), entry("eng.1", 2026, "1")]);
  });

  test("nothing read tonight changes nothing", () => {
    const stored = [entry("eng.1", 2025, "1")];
    expect(mergeLeagueSeasons(stored, [], new Set(["1"]))).toEqual(stored);
  });
});
