/**
 * NEO-848 — the pure checks of a player split: ids, years, managers, the pro
 * move. Teams are invented strings; nothing here touches a database.
 */
import { describe, expect, test } from "vitest";
import { planPlayerSplit, type SplitPlanInput, type SplitStint } from "./playerSplitPlan";

const LIMITS = { maxPeople: 3, maxStints: 64, minYear: 1869, maxYear: 2100 };

const input = (over: {
  currentStints?: SplitStint[];
  keepStints?: SplitStint[];
  personStints?: SplitStint[];
  current?: Partial<SplitPlanInput["current"]>;
  expect?: Partial<SplitPlanInput["expect"]>;
  people?: SplitPlanInput["people"];
}): SplitPlanInput => {
  const teamYears = over.currentStints ?? [{ teamId: "t1", fromYear: 2020, toYear: 2022 }];
  const current = {
    name: "Rowan Pike",
    aliases: [],
    cfbdIds: ["9201", "9202"],
    teamYears,
    otherSlots: [],
    hasExternalIds: false,
    factsSet: [],
    ...over.current,
  };
  return {
    current,
    expect: {
      name: current.name,
      aliases: current.aliases,
      cfbdIds: current.cfbdIds,
      teamYears,
      ...over.expect,
    },
    keep: { name: current.name, aliases: [], teamYears: over.keepStints ?? teamYears },
    people: over.people ?? [
      { name: "Rowan Pike", aliases: [], cfbdIds: ["9202"], teamYears: over.personStints ?? [] },
    ],
    limits: LIMITS,
  };
};

describe("planPlayerSplit: years", () => {
  test("a year may go to more than one person", () => {
    const reasons = planPlayerSplit(
      input({
        currentStints: [{ teamId: "t1", fromYear: 2020, toYear: 2022 }],
        keepStints: [{ teamId: "t1", fromYear: 2020, toYear: 2021 }],
        personStints: [{ teamId: "t1", fromYear: 2021, toYear: 2022 }],
      }),
    );
    expect(reasons).toEqual([]);
  });

  test("a closed stint joined to an open one that starts in its last year equals the open one", () => {
    const reasons = planPlayerSplit(
      input({
        currentStints: [{ teamId: "t1", fromYear: 2024 }],
        keepStints: [{ teamId: "t1", fromYear: 2024, toYear: 2026 }],
        personStints: [{ teamId: "t1", fromYear: 2026 }],
      }),
    );
    expect(reasons).toEqual([]);
  });

  test("a lost open end is refused", () => {
    const reasons = planPlayerSplit(
      input({
        currentStints: [{ teamId: "t1", fromYear: 2024 }],
        keepStints: [{ teamId: "t1", fromYear: 2024, toYear: 2026 }],
        personStints: [{ teamId: "t1", fromYear: 2026, toYear: 2026 }],
      }),
    );
    expect(reasons).toEqual(["Years would be lost: team t1: 2027 on."]);
  });

  test("an open end nobody had is refused as invented", () => {
    const reasons = planPlayerSplit(
      input({
        currentStints: [{ teamId: "t1", fromYear: 2024, toYear: 2026 }],
        keepStints: [{ teamId: "t1", fromYear: 2024, toYear: 2026 }],
        personStints: [{ teamId: "t1", fromYear: 2026 }],
      }),
    );
    expect(reasons).toEqual(["Years would be invented: team t1: 2027 on."]);
  });

  test("a lost year, an invented year and a stint at another team are each named", () => {
    const reasons = planPlayerSplit(
      input({
        currentStints: [{ teamId: "t1", fromYear: 2020, toYear: 2022 }],
        keepStints: [{ teamId: "t1", fromYear: 2020, toYear: 2020 }],
        personStints: [
          { teamId: "t1", fromYear: 2022, toYear: 2023 },
          { teamId: "t2", fromYear: 2021, toYear: 2021 },
        ],
      }),
    );
    expect(reasons).toEqual([
      "Years would be lost: team t1: 2021.",
      "Years would be invented: team t1: 2023; team t2: 2021.",
    ]);
  });

  test("undated compares as undated: an undated stint cannot become a dated one", () => {
    const same = planPlayerSplit(
      input({
        currentStints: [{ teamId: "t1" }],
        keepStints: [{ teamId: "t1" }],
        personStints: [{ teamId: "t1" }],
      }),
    );
    expect(same).toEqual([]);
    const dated = planPlayerSplit(
      input({
        currentStints: [{ teamId: "t1" }],
        keepStints: [{ teamId: "t1" }],
        personStints: [{ teamId: "t1", fromYear: 2021, toYear: 2021 }],
      }),
    );
    expect(dated).toEqual(["Years would be invented: team t1: 2021."]);
    const lost = planPlayerSplit(
      input({
        currentStints: [{ teamId: "t1" }],
        keepStints: [],
        personStints: [{ teamId: "t1", fromYear: 2021, toYear: 2021 }],
      }),
    );
    expect(lost).toEqual([
      "Years would be lost: team t1: undated.",
      "Years would be invented: team t1: 2021.",
    ]);
  });

  test("manager stints stay on the original as they are", () => {
    const stints: SplitStint[] = [
      { teamId: "t1", fromYear: 2020, toYear: 2022 },
      { teamId: "t1", fromYear: 2023, toYear: 2023, role: "manager" },
    ];
    expect(planPlayerSplit(input({ currentStints: stints, keepStints: stints }))).toEqual([]);
    expect(planPlayerSplit(input({ currentStints: stints, keepStints: [stints[0]] }))).toEqual([
      "The manager and coach stints must stay on the original exactly as they are.",
    ]);
  });

  // NEO-858: a coach stint stays with the original exactly as a manager stint does.
  test("coach stints stay on the original as they are", () => {
    const stints: SplitStint[] = [
      { teamId: "t1", fromYear: 2020, toYear: 2022 },
      { teamId: "t1", fromYear: 2023, toYear: 2023, role: "coach" },
    ];
    expect(planPlayerSplit(input({ currentStints: stints, keepStints: stints }))).toEqual([]);
    expect(planPlayerSplit(input({ currentStints: stints, keepStints: [stints[0]] }))).toEqual([
      "The manager and coach stints must stay on the original exactly as they are.",
    ]);
  });

  test("a coach stint and a playing stint of one team-year are two stints, not a repeat", () => {
    const stints: SplitStint[] = [
      { teamId: "t1", fromYear: 2023, toYear: 2023 },
      { teamId: "t1", fromYear: 2023, toYear: 2023, role: "coach" },
    ];
    expect(planPlayerSplit(input({ currentStints: stints, keepStints: stints }))).toEqual([]);
  });
});

describe("planPlayerSplit: ids and the NFL move", () => {
  test("the original may not be left with no CFBD id", () => {
    const reasons = planPlayerSplit(
      input({
        people: [{ name: "Rowan Pike", aliases: [], cfbdIds: ["9201", "9202"], teamYears: [] }],
        keepStints: [],
        currentStints: [],
      }),
    );
    expect(reasons).toEqual(["The original would be left with no CFBD id."]);
  });

  const nfl = { gsisId: "00-9001", espnAthleteId: "9202" };
  const pro = (over: Partial<SplitPlanInput["people"][number]> = {}) => ({
    name: "Rowan Pike",
    aliases: [],
    cfbdIds: ["9202"],
    teamYears: [],
    pro: true as const,
    ...over,
  });

  test("an id equal to his ESPN id cannot move without pro", () => {
    const reasons = planPlayerSplit(
      input({ current: { espnAthleteId: "9202" }, expect: { espnAthleteId: "9202" } }),
    );
    expect(reasons).toEqual(["CFBD id 9202 is the player's own ESPN id; it stays with him."]);
  });

  test("a pro move takes the ESPN id's CFBD id, and needs the NFL ids in expect, unchanged", () => {
    const ok = planPlayerSplit(input({ current: nfl, expect: nfl, people: [pro()] }));
    expect(ok).toEqual([]);
    expect(planPlayerSplit(input({ current: nfl, people: [pro()] }))).toEqual([
      "The player's NFL ids are not what the plan expects.",
    ]);
    expect(
      planPlayerSplit(input({ current: nfl, expect: { ...nfl, gsisId: "00-9002" }, people: [pro()] })),
    ).toEqual(["The player's NFL ids are not what the plan expects."]);
  });

  test("a pro move is refused when his entry lacks the ESPN id's CFBD id", () => {
    const reasons = planPlayerSplit(
      input({ current: { ...nfl, cfbdIds: ["9201", "9202", "9203"] }, expect: nfl, people: [pro({ cfbdIds: ["9203"] })] }),
    );
    expect(reasons).toEqual(["A pro move must carry the CFBD id that is the original's ESPN id."]);
  });

  test("a pro move needs both NFL ids, one pro entry, and no other slot or external id", () => {
    expect(
      planPlayerSplit(input({ current: { espnAthleteId: "9202" }, expect: { espnAthleteId: "9202" }, people: [pro()] })),
    ).toContain("A pro move needs the original to hold both an NFL id and an ESPN id.");
    expect(
      planPlayerSplit(
        input({
          current: { ...nfl, cfbdIds: ["9201", "9202", "9203"] },
          expect: nfl,
          people: [pro(), pro({ cfbdIds: ["9203"] })],
        }),
      ),
    ).toContain("Only one person can take the NFL ids.");
    expect(
      planPlayerSplit(input({ current: { ...nfl, otherSlots: ["npbPlayerId"] }, expect: nfl, people: [pro()] })),
    ).toEqual(["The original also holds npbPlayerId; a split is refused."]);
    expect(
      planPlayerSplit(input({ current: { ...nfl, hasExternalIds: true }, expect: nfl, people: [pro()] })),
    ).toEqual(["The original holds external ids; a split is refused."]);
  });

  test("a pro move is refused when hall of fame, country, league or career years are set", () => {
    expect(
      planPlayerSplit(
        input({ current: { ...nfl, factsSet: ["hall of fame", "country"] }, expect: nfl, people: [pro()] }),
      ),
    ).toEqual(["A pro move is refused: the original has hall of fame, country set."]);
    // Without pro the same facts do not matter.
    expect(planPlayerSplit(input({ current: { factsSet: ["country"] } }))).toEqual([]);
  });

  test("every call checks the NFL ids and birth fields, pro or not; absent means none", () => {
    expect(planPlayerSplit(input({ current: nfl }))).toEqual([
      "The player's NFL ids are not what the plan expects.",
      "CFBD id 9202 is the player's own ESPN id; it stays with him.",
    ]);
    expect(planPlayerSplit(input({ current: { birthYear: 1999 } }))).toEqual([
      "The player's birth date or birth year is not what the plan expects.",
    ]);
    expect(planPlayerSplit(input({ expect: { birthDate: "1999-03-14" } }))).toEqual([
      "The player's birth date or birth year is not what the plan expects.",
    ]);
  });

  test("a pro move is refused when the birth fields changed", () => {
    expect(
      planPlayerSplit(
        input({ current: { ...nfl, birthDate: "1999-03-14", birthYear: 1999 }, expect: { ...nfl, birthYear: 1999 }, people: [pro()] }),
      ),
    ).toEqual(["The player's birth date or birth year is not what the plan expects."]);
  });
});

describe("planPlayerSplit: limits and shapes", () => {
  const same = (stints: SplitStint[], over: Parameters<typeof input>[0] = {}) =>
    planPlayerSplit(input({ currentStints: stints, keepStints: stints, ...over }));
  const run = (n: number): SplitStint[] =>
    Array.from({ length: n }, (_, i) => ({ teamId: "t1", fromYear: 1900 + i * 2, toYear: 1900 + i * 2 }));

  test("exactly maxStints stints pass", () => {
    expect(same(run(LIMITS.maxStints))).toEqual([]);
  });

  test("one over maxStints is refused with the count", () => {
    expect(same(run(LIMITS.maxStints + 1))).toEqual([
      `The original has ${LIMITS.maxStints + 1} stints; the limit is ${LIMITS.maxStints}.`,
    ]);
  });

  test("a person's stint list is held to the same limit", () => {
    const reasons = planPlayerSplit(
      input({
        currentStints: run(LIMITS.maxStints + 1),
        keepStints: [],
        personStints: run(LIMITS.maxStints + 1),
      }),
    );
    expect(reasons).toContain(`Person 1 has ${LIMITS.maxStints + 1} stints; the limit is ${LIMITS.maxStints}.`);
  });

  test("two stints with one team and start year are a duplicate identity", () => {
    expect(
      same([
        { teamId: "t1", fromYear: 2020, toYear: 2021 },
        { teamId: "t1", fromYear: 2020, toYear: 2022 },
      ]),
    ).toEqual(["The original lists a stint twice (team t1, 2020)."]);
  });

  test("two undated stints at one team are a duplicate identity", () => {
    expect(same([{ teamId: "t1" }, { teamId: "t1" }])).toEqual([
      "The original lists a stint twice (team t1, undated).",
    ]);
  });

  test("an end year with no start year is refused", () => {
    expect(same([{ teamId: "t1", toYear: 2021 }])).toEqual([
      "The original has a stint with an end year and no start year.",
    ]);
  });

  test("the boundary years pass", () => {
    expect(same([{ teamId: "t1", fromYear: LIMITS.minYear, toYear: LIMITS.maxYear }])).toEqual([]);
  });

  test.each([
    ["a start year below the minimum", { teamId: "t1", fromYear: LIMITS.minYear - 1, toYear: 2000 }],
    ["a start year above the maximum", { teamId: "t1", fromYear: LIMITS.maxYear + 1 }],
    ["an end year above the maximum", { teamId: "t1", fromYear: 2000, toYear: LIMITS.maxYear + 1 }],
  ])("%s is outside the years", (_name, stint) => {
    expect(same([stint])).toContain(
      `The original has a stint outside whole years ${LIMITS.minYear}-${LIMITS.maxYear} (team t1).`,
    );
  });

  test("an end year before the start year is refused", () => {
    expect(same([{ teamId: "t1", fromYear: 2022, toYear: 2020 }])).toContain(
      "The original has a stint that ends before it starts (team t1).",
    );
  });

  test.each([
    ["a fractional start year", { teamId: "t1", fromYear: 2020.5, toYear: 2022 }],
    ["a fractional end year", { teamId: "t1", fromYear: 2020, toYear: 2021.5 }],
    ["a NaN start year", { teamId: "t1", fromYear: Number.NaN }],
  ])("%s is not a whole year", (_name, stint) => {
    expect(same([stint])).toContain(
      `The original has a stint outside whole years ${LIMITS.minYear}-${LIMITS.maxYear} (team t1).`,
    );
  });

  test("an alias list longer than a player can hold is refused, for the original and for a person", () => {
    const many = Array.from({ length: 33 }, (_, i) => `Alias Number${String.fromCharCode(97 + (i % 26))}${i}`);
    const base = input({});
    expect(planPlayerSplit({ ...base, keep: { ...base.keep, aliases: many } })).toContain(
      "The original's aliases are more than a player can hold.",
    );
    expect(
      planPlayerSplit({ ...base, people: [{ ...base.people[0], aliases: many }] }),
    ).toContain("Person 1's aliases are more than a player can hold.");
  });

  test("a person with a blank name is refused", () => {
    const base = input({});
    expect(planPlayerSplit({ ...base, people: [{ ...base.people[0], name: "   " }] })).toEqual([
      "Person 1 has no name.",
    ]);
  });

  test("three people pass and four are refused", () => {
    const five = ["9201", "9202", "9203", "9204", "9205"];
    const person = (id: string) => ({ name: "Rowan Pike", aliases: [], cfbdIds: [id], teamYears: [] });
    const three = input({ current: { cfbdIds: five }, people: ["9202", "9203", "9204"].map(person) });
    expect(planPlayerSplit(three)).toEqual([]);
    const four = input({ current: { cfbdIds: five }, people: ["9202", "9203", "9204", "9205"].map(person) });
    expect(planPlayerSplit(four)).toEqual(["A split needs 1 to 3 new people; the plan has 4."]);
  });
});

describe("planPlayerSplit: aliases", () => {
  const withAliases = (
    current: string[],
    keep: string[],
    people: string[][],
    names: { keep?: string; people?: string[] } = {},
  ) => {
    const base = input({ current: { aliases: current, cfbdIds: ["9201", "9202", "9203"] } });
    return planPlayerSplit({
      ...base,
      keep: { ...base.keep, name: names.keep ?? base.keep.name, aliases: keep },
      people: people.map((aliases, i) => ({
        name: names.people?.[i] ?? "Rowan Pike",
        aliases,
        cfbdIds: [["9202", "9203"][i]],
        teamYears: [],
      })),
    });
  };

  test("an alias may stay or move, in any spelling that keys the same", () => {
    expect(withAliases(["R. Pike", "Ro Pike"], ["r pike"], [["RO PIKE"]])).toEqual([]);
  });

  test("an alias that nobody holds after the split is lost", () => {
    expect(withAliases(["R. Pike", "Ro Pike"], ["R. Pike"], [[]])).toEqual(["Aliases would be lost: Ro Pike."]);
  });

  test("an alias that was never his is added", () => {
    expect(withAliases(["R. Pike"], ["R. Pike", "Rowdy Pike"], [[]])).toEqual([
      "Aliases would be added: Rowdy Pike.",
    ]);
  });

  test("today's name, or a resulting person's name, may be an alias", () => {
    expect(withAliases([], ["Rowan Pike Jr"], [[]], { keep: "Rowan Pike" })).toEqual([
      "Aliases would be added: Rowan Pike Jr.",
    ]);
    expect(withAliases([], ["Rowan Pike Jr"], [["Rowan Pike"]], { people: ["Rowan Pike Jr"] })).toEqual([]);
  });
});
