/**
 * NEO-726 — `planPlayerMerge`, what merging one player row into another does
 * to the KEPT row (pure; the database half is `playerMerge.test.ts`).
 *
 * Pinned: the kept value wins field by field and a value only the merged-away
 * row has moves; two different MLB ids, or two different Wikidata ids, refuse
 * (the MLB id is never printed); stints are a union keyed `(team, fromYear ?? undated, role ??
 * player)` with the kept stint winning a match whole; the merged-away home
 * sport and extras become kept extras; the merged-away NAME becomes an alias
 * (Jason, Q1, 2026-12-03); each cap refuses in the plan, not at write time;
 * the fingerprint moves with every mergeable fact and holds no MLB id value.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  MAX_PLAYER_ALIASES,
  MAX_PLAYER_EXTRA_SPORTS,
  MAX_PLAYER_TEAM_YEARS,
} from "../players";
import {
  MERGE_DIFFERENT_MLB,
  MERGE_DIFFERENT_WIKIDATA,
  mergeDifferentSourceId,
  mergeStintKey,
  planPlayerMerge,
  type MergePlayer,
} from "./playerMergePlan";

const sport = (s: string) => `sport_${s}` as unknown as Id<"selectorOptions">;
const team = (s: string) => `team_${s}` as unknown as Id<"teams">;
const HOME = sport("home");

const player = (over: Partial<MergePlayer> & { _id: string }): MergePlayer =>
  ({
    name: "Enrique Bradfield Jr.",
    sportId: HOME,
    ...over,
    _id: over._id as unknown as Id<"players">,
  }) as MergePlayer;

const keep = (over: Partial<MergePlayer> = {}) => player({ _id: "keep", ...over });
const away = (over: Partial<MergePlayer> = {}) => player({ _id: "away", ...over });

describe("planPlayerMerge: country, career years and league (NEO-792)", () => {
  const atp = "league_atp" as unknown as Id<"leagues">;
  const wta = "league_wta" as unknown as Id<"leagues">;

  test("the kept value wins where both hold one; a difference is a conflict line, an equal value is not", () => {
    const plan = planPlayerMerge(
      keep({ country: "Spain", careerYears: { from: 2001, to: 2022 }, leagueId: atp }),
      away({ country: "Mallorca", careerYears: { from: 2002, to: 2022 }, leagueId: wta }),
      [],
      [],
      undefined,
      new Map([
        [atp as string, "ATP"],
        [wta as string, "WTA"],
      ]),
    );
    expect(plan.result).toMatchObject({
      country: "Spain",
      careerYears: { from: 2001, to: 2022 },
      leagueId: atp,
    });
    expect(plan.moved).toMatchObject({ country: false, careerYears: false, leagueId: false });
    expect(plan.conflicts).toEqual([
      { field: "Country", kept: "Spain", dropped: "Mallorca" },
      { field: "Career years", kept: "2001-2022", dropped: "2002-2022" },
      { field: "League", kept: "ATP", dropped: "WTA" },
    ]);

    const same = { country: "Spain", careerYears: { from: 2001 }, leagueId: atp };
    expect(planPlayerMerge(keep(same), away(same), [], []).conflicts).toEqual([]);
  });

  test("a value only the merged-away row has moves, with no conflict line", () => {
    const plan = planPlayerMerge(
      keep(),
      away({ country: "Spain", careerYears: { to: 2022 }, leagueId: atp }),
      [],
      [],
      undefined,
      new Map([[atp as string, "ATP"]]),
      new Map([[atp as string, HOME as string]]),
    );
    expect(plan.result).toMatchObject({ country: "Spain", careerYears: { to: 2022 }, leagueId: atp });
    expect(plan.moved).toMatchObject({ country: true, careerYears: true, leagueId: true });
    expect(plan.conflicts).toEqual([]);
  });

  test("a league outside the kept row's home sport does not move; it is a conflict line", () => {
    const plan = planPlayerMerge(
      keep(),
      away({ leagueId: atp }),
      [],
      [],
      undefined,
      new Map([[atp as string, "ATP"]]),
      new Map([[atp as string, sport("other") as string]]),
    );
    expect(plan.result.leagueId).toBeUndefined();
    expect(plan.moved.leagueId).toBe(false);
    expect(plan.conflicts).toEqual([{ field: "League", kept: "None", dropped: "ATP" }]);
    // A league the plan was not told the sport of cannot be shown to fit.
    expect(planPlayerMerge(keep(), away({ leagueId: atp }), [], []).moved.leagueId).toBe(false);
  });

  test("the fingerprint changes when any of the three changes", () => {
    const base = planPlayerMerge(keep(), away(), [], []).fingerprint;
    for (const over of [
      { country: "Spain" },
      { careerYears: { from: 2001 } },
      { leagueId: atp },
    ] as Array<Partial<MergePlayer>>) {
      expect(planPlayerMerge(keep(over), away(), [], []).fingerprint).not.toBe(base);
      expect(planPlayerMerge(keep(), away(over), [], []).fingerprint).not.toBe(base);
    }
  });
});

describe("planPlayerMerge: short caption name (NEO-856)", () => {
  test("the kept value wins where both hold one; a difference is a conflict line, an equal value is not", () => {
    const plan = planPlayerMerge(keep({ shortCaptionName: "PCA" }), away({ shortCaptionName: "PC-A" }), [], []);
    expect(plan.result.shortCaptionName).toBe("PCA");
    expect(plan.moved.shortCaptionName).toBe(false);
    expect(plan.conflicts).toEqual([{ field: "Short caption name", kept: "PCA", dropped: "PC-A" }]);
    expect(
      planPlayerMerge(keep({ shortCaptionName: "PCA" }), away({ shortCaptionName: "PCA" }), [], []).conflicts,
    ).toEqual([]);
  });

  test("a value only the merged-away row has moves, with no conflict line", () => {
    const plan = planPlayerMerge(keep(), away({ shortCaptionName: "PCA" }), [], []);
    expect(plan.result.shortCaptionName).toBe("PCA");
    expect(plan.moved.shortCaptionName).toBe(true);
    expect(plan.conflicts).toEqual([]);
  });

  test("a value only the kept row has stays, and nothing moves", () => {
    const plan = planPlayerMerge(keep({ shortCaptionName: "PCA" }), away(), [], []);
    expect(plan.result.shortCaptionName).toBe("PCA");
    expect(plan.moved.shortCaptionName).toBe(false);
  });

  test("the fingerprint changes when either row's value changes", () => {
    const base = planPlayerMerge(keep(), away(), [], []).fingerprint;
    expect(planPlayerMerge(keep({ shortCaptionName: "PCA" }), away(), [], []).fingerprint).not.toBe(base);
    expect(planPlayerMerge(keep(), away({ shortCaptionName: "PCA" }), [], []).fingerprint).not.toBe(base);
  });
});

describe("planPlayerMerge: scalar facts", () => {
  test("the kept value wins where both rows hold one, and each difference is a conflict line", () => {
    const plan = planPlayerMerge(
      keep({ birthYear: 2001, birthDate: "2001-05-01", isHallOfFame: false, externalIds: { wikidataId: "Q1" } }),
      away({ birthYear: 2002, birthDate: "2002-05-01", isHallOfFame: true, externalIds: { wikidataId: "Q1" } }),
      [],
      [],
    );
    expect(plan.result).toMatchObject({
      birthYear: 2001,
      birthDate: "2001-05-01",
      isHallOfFame: false,
      wikidataId: "Q1",
    });
    expect(plan.moved).toEqual({
      birthYear: false,
      birthDate: false,
      country: false,
      shortCaptionName: false,
      careerYears: false,
      leagueId: false,
      isHallOfFame: false,
      wikidataId: false,
      mlbamId: false,
    });
    expect(plan.conflicts.map((c) => c.field)).toEqual([
      "Birth year",
      "Birth date",
      "Hall of Fame",
    ]);
    expect(plan.conflicts[0]).toEqual({ field: "Birth year", kept: "2001", dropped: "2002" });
    expect(plan.conflicts[2]).toEqual({ field: "Hall of Fame", kept: "No", dropped: "Yes" });
  });

  test("a value only the merged-away row has moves to the kept row, with no conflict line", () => {
    const plan = planPlayerMerge(
      keep(),
      away({ birthYear: 2001, birthDate: "2001-05-01", isHallOfFame: true, externalIds: { wikidataId: "Q2", mlbamId: 7 } }),
      [],
      [],
    );
    expect(plan.result).toMatchObject({
      birthYear: 2001,
      birthDate: "2001-05-01",
      isHallOfFame: true,
      wikidataId: "Q2",
      mlbamId: 7,
    });
    expect(plan.moved).toEqual({
      birthYear: true,
      birthDate: true,
      country: false,
      shortCaptionName: false,
      careerYears: false,
      leagueId: false,
      isHallOfFame: true,
      wikidataId: true,
      mlbamId: true,
    });
    expect(plan.conflicts).toEqual([]);
  });

  test("equal values are neither moved nor a conflict", () => {
    const both = { birthYear: 2001, externalIds: { wikidataId: "Q1", mlbamId: 5 } };
    const plan = planPlayerMerge(keep(both), away(both), [], []);
    expect(plan.conflicts).toEqual([]);
    expect(plan.moved.birthYear).toBe(false);
    expect(plan.moved.mlbamId).toBe(false);
  });

  test("two different MLB ids refuse, and no line or fingerprint carries either id", () => {
    const plan = planPlayerMerge(
      keep({ externalIds: { mlbamId: 111222 } }),
      away({ externalIds: { mlbamId: 333444 } }),
      [],
      [],
    );
    expect(plan.refusal).toBe(MERGE_DIFFERENT_MLB);
    expect(plan.refusal).toContain("Remove Sync Links on that player first");
    expect(plan.conflicts).toEqual([]);
    const text = JSON.stringify([plan.refusal, plan.conflicts, plan.fingerprint]);
    expect(text).not.toContain("111222");
    expect(text).not.toContain("333444");
  });

  test("two different Wikidata ids refuse; the same id does not", () => {
    const plan = planPlayerMerge(
      keep({ externalIds: { wikidataId: "Q1" } }),
      away({ externalIds: { wikidataId: "Q2" } }),
      [],
      [],
    );
    expect(plan.refusal).toBe(MERGE_DIFFERENT_WIKIDATA);
    expect(plan.refusal).toContain("Remove Sync Links on that player first");
    expect(
      planPlayerMerge(
        keep({ externalIds: { wikidataId: "Q1" } }),
        away({ externalIds: { wikidataId: "Q1" } }),
        [],
        [],
      ).refusal,
    ).toBeUndefined();
  });

  test("both ids differing give both lines", () => {
    const plan = planPlayerMerge(
      keep({ externalIds: { mlbamId: 1, wikidataId: "Q1" } }),
      away({ externalIds: { mlbamId: 2, wikidataId: "Q2" } }),
      [],
      [],
    );
    expect(plan.refusal).toBe(`${MERGE_DIFFERENT_MLB} ${MERGE_DIFFERENT_WIKIDATA}`);
  });

  test("an id only one side holds is never a refusal, and still moves", () => {
    const fromAway = planPlayerMerge(keep(), away({ externalIds: { mlbamId: 7, wikidataId: "Q2" } }), [], []);
    expect(fromAway.refusal).toBeUndefined();
    expect(fromAway.moved).toMatchObject({ mlbamId: true, wikidataId: true });
    const onlyKept = planPlayerMerge(keep({ externalIds: { mlbamId: 7, wikidataId: "Q2" } }), away(), [], []);
    expect(onlyKept.refusal).toBeUndefined();
  });

  test("a merged-away row with only the kept row linked to MLB moves nothing", () => {
    const plan = planPlayerMerge(keep({ externalIds: { mlbamId: 9 } }), away(), [], []);
    expect(plan.result.mlbamId).toBe(9);
    expect(plan.moved.mlbamId).toBe(false);
  });
});

describe("planPlayerMerge: differs", () => {
  test("names compare by the normalized player-name key; sports by home sport", () => {
    const base = { name: "Enrique Bradfield Jr." };
    expect(planPlayerMerge(keep(base), away(base), [], []).differs).toEqual({ names: false, sports: false });
    expect(
      planPlayerMerge(keep(base), away({ name: "ENRIQUE  Bradfield Jr." }), [], []).differs.names,
    ).toBe(false);
    expect(planPlayerMerge(keep(base), away({ name: "Bassel Jradi" }), [], []).differs).toEqual({
      names: true,
      sports: false,
    });
    expect(planPlayerMerge(keep(base), away({ sportId: sport("other") }), [], []).differs).toEqual({
      names: false,
      sports: true,
    });
    expect(
      planPlayerMerge(keep(base), away({ name: "Bassel Jradi", sportId: sport("other") }), [], []).differs,
    ).toEqual({ names: true, sports: true });
  });

  test("differing names or sports never refuse", () => {
    expect(
      planPlayerMerge(keep(), away({ name: "Bassel Jradi", sportId: sport("other") }), [], []).refusal,
    ).toBeUndefined();
  });
});

describe("planPlayerMerge: stints", () => {
  const padres = team("padres");
  const mets = team("mets");

  test("the union: a stint the merged-away row alone has is added, sorted with the rest", () => {
    const plan = planPlayerMerge(
      keep({ teamYears: [{ teamId: padres, fromYear: 2024, toYear: 2025 }] }),
      away({ teamYears: [{ teamId: mets, fromYear: 2022, toYear: 2023 }] }),
      [],
      [],
    );
    expect(plan.addedStints).toEqual([{ teamId: mets, fromYear: 2022, toYear: 2023 }]);
    expect(plan.result.teamYears.map((s) => s.teamId)).toEqual([mets, padres]);
  });

  test("a matching stint keeps the kept row's, toYear included", () => {
    const plan = planPlayerMerge(
      keep({ teamYears: [{ teamId: padres, fromYear: 2024, toYear: 2025 }] }),
      away({ teamYears: [{ teamId: padres, fromYear: 2024, toYear: 2030 }] }),
      [],
      [],
    );
    expect(plan.addedStints).toEqual([]);
    expect(plan.result.teamYears).toEqual([{ teamId: padres, fromYear: 2024, toYear: 2025 }]);
  });

  test("an undated stint and a dated one on the same team are different stints", () => {
    const plan = planPlayerMerge(
      keep({ teamYears: [{ teamId: padres }] }),
      away({ teamYears: [{ teamId: padres, fromYear: 2024 }] }),
      [],
      [],
    );
    expect(plan.addedStints).toEqual([{ teamId: padres, fromYear: 2024 }]);
  });

  test("two undated stints on one team are one stint", () => {
    const plan = planPlayerMerge(
      keep({ teamYears: [{ teamId: padres }] }),
      away({ teamYears: [{ teamId: padres }] }),
      [],
      [],
    );
    expect(plan.addedStints).toEqual([]);
    expect(plan.result.teamYears).toHaveLength(1);
  });

  test("a managing stint and a playing stint on the same team and year are different stints", () => {
    const plan = planPlayerMerge(
      keep({ teamYears: [{ teamId: padres, fromYear: 2024 }] }),
      away({ teamYears: [{ teamId: padres, fromYear: 2024, role: "manager" }] }),
      [],
      [],
    );
    expect(plan.addedStints).toEqual([{ teamId: padres, fromYear: 2024, role: "manager" }]);
    expect(plan.result.teamYears).toHaveLength(2);
  });

  test("the stint key reads a missing role as player and a missing year as undated", () => {
    expect(mergeStintKey({ teamId: padres })).toBe(`${padres}|undated|player`);
    expect(mergeStintKey({ teamId: padres, fromYear: 2020, role: "manager" })).toBe(`${padres}|2020|manager`);
  });

  test("the same stint listed twice on the merged-away row is added once", () => {
    const stint = { teamId: mets, fromYear: 2022 };
    const plan = planPlayerMerge(keep(), away({ teamYears: [stint, stint] }), [], []);
    expect(plan.addedStints).toHaveLength(1);
  });

  const stints = (n: number, from = 1900) =>
    Array.from({ length: n }, (_, i) => ({ teamId: team(`t${from}_${i}`), fromYear: from + i }));

  test("exactly the stint cap together is allowed", () => {
    const plan = planPlayerMerge(
      keep({ teamYears: stints(MAX_PLAYER_TEAM_YEARS - 1, 1900) }),
      away({ teamYears: stints(1, 2100) }),
      [],
      [],
    );
    expect(plan.refusal).toBeUndefined();
    expect(plan.result.teamYears).toHaveLength(MAX_PLAYER_TEAM_YEARS);
  });

  test("one stint over the cap together is refused, naming the counts but no team", () => {
    const plan = planPlayerMerge(
      keep({ teamYears: stints(MAX_PLAYER_TEAM_YEARS, 1900) }),
      away({ teamYears: stints(1, 2100) }),
      [],
      [],
    );
    expect(plan.refusal).toContain(String(MAX_PLAYER_TEAM_YEARS + 1));
    expect(plan.refusal).toContain(String(MAX_PLAYER_TEAM_YEARS));
  });
});

describe("planPlayerMerge: sports", () => {
  const football = sport("football");
  const hockey = sport("hockey");
  const golf = sport("golf");

  test("the merged-away home sport becomes a kept extra; the kept home stays", () => {
    const plan = planPlayerMerge(keep(), away({ sportId: football }), [], []);
    expect(plan.result.extraSportIds).toEqual([football]);
    expect(plan.addedSportIds).toEqual([football]);
  });

  test("the merged-away extras join, minus the kept home sport and any the kept row already holds", () => {
    const plan = planPlayerMerge(keep(), away({ sportId: football }), [hockey], [HOME, hockey, golf]);
    expect(plan.result.extraSportIds).toEqual([hockey, football, golf]);
    expect(plan.addedSportIds).toEqual([football, golf]);
  });

  test("two rows in the same home sport add no extra", () => {
    const plan = planPlayerMerge(keep(), away(), [], []);
    expect(plan.result.extraSportIds).toEqual([]);
    expect(plan.addedSportIds).toEqual([]);
  });

  test("the extra-sport cap together is allowed; one more is refused", () => {
    const extras = Array.from({ length: MAX_PLAYER_EXTRA_SPORTS }, (_, i) => sport(`x${i}`));
    const ok = planPlayerMerge(keep(), away(), extras, []);
    expect(ok.refusal).toBeUndefined();
    const over = planPlayerMerge(keep(), away({ sportId: football }), extras, []);
    expect(over.refusal).toContain(String(MAX_PLAYER_EXTRA_SPORTS + 1));
  });
});

describe("planPlayerMerge: aliases", () => {
  test("the merged-away name becomes an alias when the names differ", () => {
    const plan = planPlayerMerge(
      keep({ name: "Enrique Bradfield Jr." }),
      away({ name: "Enrique Bradfield" }),
      [],
      [],
    );
    expect(plan.result.aliases).toEqual(["Enrique Bradfield"]);
    expect(plan.addedAliases).toEqual(["Enrique Bradfield"]);
  });

  test("the same name adds no alias for it", () => {
    const plan = planPlayerMerge(keep(), away(), [], []);
    expect(plan.result.aliases).toEqual([]);
    expect(plan.addedAliases).toEqual([]);
  });

  test("a name that differs only by case or punctuation is the kept name, not an alias", () => {
    const plan = planPlayerMerge(keep({ name: "Enrique Bradfield Jr." }), away({ name: "enrique bradfield jr" }), [], []);
    expect(plan.result.aliases).toEqual([]);
  });

  test("both rows' aliases are united, an alias in both once, the kept order first", () => {
    const plan = planPlayerMerge(
      keep({ aliases: ["Quique", "E. Bradfield"] }),
      away({ name: "Enrique Bradfield", aliases: ["quique", "Henry"] }),
      [],
      [],
    );
    expect(plan.result.aliases).toEqual(["Quique", "E. Bradfield", "Henry", "Enrique Bradfield"]);
    expect(plan.addedAliases).toEqual(["Henry", "Enrique Bradfield"]);
  });

  test("an alias of the merged-away row that equals the kept name is dropped", () => {
    const plan = planPlayerMerge(keep(), away({ name: "Someone Else", aliases: ["Enrique Bradfield Jr."] }), [], []);
    expect(plan.result.aliases).toEqual(["Someone Else"]);
  });

  const names = (n: number, p: string) => Array.from({ length: n }, (_, i) => `${p} ${String.fromCharCode(97 + (i % 26))}${"x".repeat(Math.floor(i / 26))}`);

  test("the alias cap counts distinct names after de-duplication, so repeats do not refuse", () => {
    const shared = names(MAX_PLAYER_ALIASES - 1, "Shared");
    const plan = planPlayerMerge(
      keep({ aliases: shared }),
      away({ name: shared[0], aliases: shared }),
      [],
      [],
    );
    expect(plan.refusal).toBeUndefined();
    expect(plan.result.aliases).toHaveLength(MAX_PLAYER_ALIASES - 1);
  });

  test("a merged-away row at the alias cap whose own name repeats one of them is not refused", () => {
    const shared = names(MAX_PLAYER_ALIASES, "Shared");
    const plan = planPlayerMerge(keep({ aliases: shared }), away({ name: shared[0], aliases: shared }), [], []);
    expect(plan.refusal).toBeUndefined();
  });

  test("more than the alias cap of distinct names together is refused, and the kept aliases stay as they were", () => {
    const own = names(MAX_PLAYER_ALIASES, "Own");
    const plan = planPlayerMerge(keep({ aliases: own }), away({ name: "Brand New Name" }), [], []);
    expect(plan.refusal).toContain(String(MAX_PLAYER_ALIASES + 1));
    expect(plan.result.aliases).toEqual(own);
  });

  test("exactly the alias cap together is allowed", () => {
    const own = names(MAX_PLAYER_ALIASES - 1, "Own");
    const plan = planPlayerMerge(keep({ aliases: own }), away({ name: "Brand New Name" }), [], []);
    expect(plan.refusal).toBeUndefined();
    expect(plan.result.aliases).toHaveLength(MAX_PLAYER_ALIASES);
  });
});

describe("planPlayerMerge: fingerprint", () => {
  const base = () => planPlayerMerge(keep({ birthYear: 2001 }), away({ birthYear: 2002 }), [], []).fingerprint;

  test("the same two rows give the same fingerprint", () => {
    expect(base()).toBe(base());
  });

  test.each([
    ["kept birth year", () => planPlayerMerge(keep({ birthYear: 2000 }), away({ birthYear: 2002 }), [], [])],
    ["merged-away birth year", () => planPlayerMerge(keep({ birthYear: 2001 }), away({ birthYear: 2003 }), [], [])],
    ["merged-away name", () => planPlayerMerge(keep({ birthYear: 2001 }), away({ birthYear: 2002, name: "Other" }), [], [])],
    ["merged-away alias", () => planPlayerMerge(keep({ birthYear: 2001 }), away({ birthYear: 2002, aliases: ["A"] }), [], [])],
    ["merged-away stint", () => planPlayerMerge(keep({ birthYear: 2001 }), away({ birthYear: 2002, teamYears: [{ teamId: team("a") }] }), [], [])],
    ["merged-away extra sport", () => planPlayerMerge(keep({ birthYear: 2001 }), away({ birthYear: 2002 }), [], [sport("golf")])],
    ["the kept row's MLB link", () => planPlayerMerge(keep({ birthYear: 2001, externalIds: { mlbamId: 1 } }), away({ birthYear: 2002 }), [], [])],
  ])("it changes when %s changes", (_label, build) => {
    expect(build().fingerprint).not.toBe(base());
  });

  test("it changes when the MLB id changes only if the link itself appears or goes (a different id is the same fact)", () => {
    const a = planPlayerMerge(keep({ externalIds: { mlbamId: 1 } }), away(), [], []).fingerprint;
    const b = planPlayerMerge(keep({ externalIds: { mlbamId: 2 } }), away(), [], []).fingerprint;
    expect(a).toBe(b);
    expect(a).not.toMatch(/mlbamId/);
  });

  test("extra-sport order does not change it", () => {
    const a = planPlayerMerge(keep(), away(), [sport("a"), sport("b")], []).fingerprint;
    const b = planPlayerMerge(keep(), away(), [sport("b"), sport("a")], []).fingerprint;
    expect(a).toBe(b);
  });

  test("swapping which row is kept gives a different fingerprint", () => {
    const k = keep({ birthYear: 2001 });
    const a = away({ birthYear: 2002 });
    expect(planPlayerMerge(k, a, [], []).fingerprint).not.toBe(planPlayerMerge(a, k, [], []).fingerprint);
  });
});

describe("planPlayerMerge: NEO-771 outside-source ids", () => {
  test("no ids passed reads as none on either side (the plan as before)", () => {
    expect(planPlayerMerge(keep(), away(), [], []).refusal).toBeUndefined();
  });

  test("different values in one slot refuse, naming the slot in words, never the values", () => {
    const plan = planPlayerMerge(keep(), away(), [], [], {
      keep: { gsisId: "00-0091234", nflverseCoach: "Coach One" },
      merge: { gsisId: "00-0095678", nflverseCoach: "Coach Two" },
    });
    expect(plan.refusal).toBe(
      [mergeDifferentSourceId("gsisId"), mergeDifferentSourceId("nflverseCoach")].join(" "),
    );
    expect(plan.refusal).toMatch(/NFL player ids/);
    expect(plan.refusal).toMatch(/NFL coach links/);
    expect(JSON.stringify(plan)).not.toMatch(/00-009|Coach One|Coach Two/);
  });

  test("an MLB refusal and a source refusal are both said", () => {
    const plan = planPlayerMerge(
      keep({ externalIds: { mlbamId: 1 } }),
      away({ externalIds: { mlbamId: 2 } }),
      [],
      [],
      { keep: { espnAthleteId: "11" }, merge: { espnAthleteId: "12" } },
    );
    expect(plan.refusal).toBe(`${MERGE_DIFFERENT_MLB} ${mergeDifferentSourceId("espnAthleteId")}`);
  });

  test("an equal value, or a slot only one side holds, does not refuse", () => {
    const plan = planPlayerMerge(keep(), away(), [], [], {
      keep: { gsisId: "00-0091234" },
      merge: { gsisId: "00-0091234", espnAthleteId: "11" },
    });
    expect(plan.refusal).toBeUndefined();
  });

  test("NEO-822: two different CFBD athlete ids do not refuse; two different gsis ids still do", () => {
    const cfbd = planPlayerMerge(keep(), away(), [], [], {
      keep: { cfbdAthleteId: ["4431611"] },
      merge: { cfbdAthleteId: ["4431612", "4431613"] },
    });
    expect(cfbd.refusal).toBeUndefined();
    const both = planPlayerMerge(keep(), away(), [], [], {
      keep: { cfbdAthleteId: ["4431611"], gsisId: "00-0091234" },
      merge: { cfbdAthleteId: ["4431612"], gsisId: "00-0095678" },
    });
    expect(both.refusal).toBe(mergeDifferentSourceId("gsisId"));
    // One-value slots beside it: the college coach id still refuses.
    const coach = planPlayerMerge(keep(), away(), [], [], {
      keep: { cfbdCoachId: "12" },
      merge: { cfbdCoachId: "13" },
    });
    expect(coach.refusal).toBe(mergeDifferentSourceId("cfbdCoachId"));
  });

  test.each(["espnMcbbAthleteId", "espnWcbbAthleteId"] as const)(
    "NEO-835: two different %s values do not refuse",
    (slot) => {
      const plan = planPlayerMerge(keep(), away(), [], [], {
        keep: { [slot]: ["9300001"] },
        merge: { [slot]: ["9300002", "9300003"] },
      });
      expect(plan.refusal).toBeUndefined();
    },
  );

  test.each(["espnMcbbCoachId", "espnWcbbCoachId"] as const)(
    "NEO-835: two different %s values refuse",
    (slot) => {
      const plan = planPlayerMerge(keep(), away(), [], [], {
        keep: { [slot]: "9300" },
        merge: { [slot]: "9301" },
      });
      expect(plan.refusal).toBe(mergeDifferentSourceId(slot));
    },
  );

  test.each([
    ["nhlPlayerId", "8999001", "8999002"],
    ["nhlCoachId", "901", "902"],
  ] as const)("NEO-907: two different %s values refuse", (slot, a, b) => {
    const plan = planPlayerMerge(keep(), away(), [], [], { keep: { [slot]: a }, merge: { [slot]: b } });
    expect(plan.refusal).toBe(mergeDifferentSourceId(slot));
  });

  test("the fingerprint moves with the linked slots and holds no value", () => {
    const none = planPlayerMerge(keep(), away(), [], []).fingerprint;
    const linked = planPlayerMerge(keep(), away(), [], [], {
      keep: {},
      merge: { gsisId: "00-0091234" },
    }).fingerprint;
    const otherValue = planPlayerMerge(keep(), away(), [], [], {
      keep: {},
      merge: { gsisId: "00-0095678" },
    }).fingerprint;
    expect(linked).not.toBe(none);
    expect(linked).toBe(otherValue);
    expect(linked).not.toMatch(/00-009/);
    expect(linked).toMatch(/gsisId/);
  });
});
