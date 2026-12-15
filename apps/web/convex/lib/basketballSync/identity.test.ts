/**
 * NEO-834 (A4): basketball roster identity and people rules, over the league's
 * own slot. The rules are football's (production's), so these pin only the
 * translation at the boundary.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { planNflPlayerLinks, type RosterLinkResult } from "../footballSync/identity";
import { normalizePlayerName } from "../../players";
import { planBasketballPlayerLinks } from "./identity";
import { planBasketballPerson } from "./people";
import type { LivePlayer } from "../footballSync/people";

const p = (s: string) => s as Id<"players">;

describe("planBasketballPlayerLinks", () => {
  const rows = (slot: string): RosterLinkResult[] => [
    { key: "9000001", playerId: p("a"), status: "adopted", matchedBy: slot },
    { key: "9000002", playerId: null, status: "would-create" },
    { key: "9000003", playerId: p("b"), status: "adopted", matchedBy: "name" },
  ];

  test("a row found by the league's own athlete slot is football's 'found by his own id'", () => {
    expect(planBasketballPlayerLinks("espnNbaAthleteId", rows("espnNbaAthleteId"))).toEqual(
      planNflPlayerLinks(rows("gsisId")),
    );
    expect(planBasketballPlayerLinks("espnWnbaAthleteId", rows("espnWnbaAthleteId"))).toEqual(
      planNflPlayerLinks(rows("gsisId")),
    );
  });

  test("the other league's slot name is not his own id", () => {
    const own = planBasketballPlayerLinks("espnNbaAthleteId", rows("espnNbaAthleteId"));
    const other = planBasketballPlayerLinks("espnWnbaAthleteId", rows("espnNbaAthleteId"));
    expect(other).not.toEqual(own);
  });

  test("two keys aimed at one player are a shared target: none is sent", () => {
    const plan = planBasketballPlayerLinks("espnWnbaAthleteId", [
      { key: "9000001", playerId: p("a"), status: "adopted", matchedBy: "espnWnbaAthleteId" },
      { key: "9000002", playerId: p("a"), status: "adopted", matchedBy: "espnWnbaAthleteId" },
    ]);
    expect(plan.send).toEqual([]);
    expect(plan.shared).toEqual([[p("a"), ["9000001", "9000002"]]]);
  });
});

describe("planBasketballPerson", () => {
  const live: LivePlayer = {
    id: p("a"),
    name: "Corwin Ashbell",
    nameNormalized: normalizePlayerName("Corwin Ashbell"),
    birthDate: "2001-03-15",
  } as LivePlayer;

  test("a birth date that disagrees and a name NB does not know are stamped with the league's source", () => {
    for (const source of ["hoopr", "wehoop"] as const) {
      const plan = planBasketballPerson(source)(live, { fullName: "Corwin Ashbel", birthDate: "2001-03-14" }, 2026);
      expect(plan.birth.kind).toBe("suggest");
      if (plan.birth.kind === "suggest") expect(plan.birth.draft.syncSource).toBe(source);
      expect(plan.name?.syncSource).toBe(source);
    }
  });

  test("a missing birth date fills nothing and asks nothing", () => {
    const plan = planBasketballPerson("hoopr")(live, { fullName: "Corwin Ashbell" }, 2026);
    expect(plan.birth.kind).toBe("none");
    expect(plan.name).toBeNull();
  });
});
