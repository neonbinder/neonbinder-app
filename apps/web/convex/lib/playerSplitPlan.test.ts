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
      "The manager stints must stay on the original exactly as they are.",
    ]);
  });
});

describe("planPlayerSplit: ids and the NFL move", () => {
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
    const reasons = planPlayerSplit(input({ current: { espnAthleteId: "9202" } }));
    expect(reasons).toEqual(["CFBD id 9202 is the player's own ESPN id; it stays with him."]);
  });

  test("a pro move takes the ESPN id's CFBD id, and needs the NFL ids in expect, unchanged", () => {
    const ok = planPlayerSplit(input({ current: nfl, expect: nfl, people: [pro()] }));
    expect(ok).toEqual([]);
    expect(planPlayerSplit(input({ current: nfl, people: [pro()] }))).toEqual([
      "A pro move needs the NFL id and ESPN id in expect.",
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
    ).toEqual(["A pro move is refused: the original also holds npbPlayerId."]);
    expect(
      planPlayerSplit(input({ current: { ...nfl, hasExternalIds: true }, expect: nfl, people: [pro()] })),
    ).toEqual(["A pro move is refused: the original holds external ids."]);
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
    expect(planPlayerSplit({ ...base, keep: { ...base.keep, aliases: many } })).toEqual([
      "The original's aliases are more than a player can hold.",
    ]);
    expect(
      planPlayerSplit({ ...base, people: [{ ...base.people[0], aliases: many }] }),
    ).toEqual(["Person 1's aliases are more than a player can hold."]);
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
