/**
 * NEO-907 (H2): hockey people rules. The person rules are production's, so
 * these pin the stamping; the draft rules are D6, the port of MLB's draftStep.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { normalizePlayerName } from "../../players";
import { draftYearToRead, planDraftees, planHockeyPerson, type LivePlayer } from "./people";
import type { NhlDraftPick } from "./types";

describe("planHockeyPerson", () => {
  const live = {
    id: "a" as Id<"players">,
    name: "Corwin Ashbell",
    nameNormalized: normalizePlayerName("Corwin Ashbell"),
    birthDate: "2001-03-15",
  } as LivePlayer;

  test("a birth date that disagrees and a name NB does not know are stamped with the source", () => {
    const plan = planHockeyPerson("hoopr")(live, { fullName: "Corwin Ashbel", birthDate: "2001-03-14" }, 2026);
    expect(plan.birth.kind).toBe("suggest");
    if (plan.birth.kind === "suggest") expect(plan.birth.draft.syncSource).toBe("hoopr");
    expect(plan.name?.syncSource).toBe("hoopr");
  });

  test("a missing birth date fills nothing and asks nothing", () => {
    const plan = planHockeyPerson("hoopr")(live, { fullName: "Corwin Ashbell" }, 2026);
    expect(plan).toEqual({ birth: { kind: "none" }, name: null });
  });
});

describe("draftYearToRead", () => {
  test("the current calendar year", () => {
    expect(draftYearToRead(new Date("2026-06-27T12:00:00Z"))).toBe(2026);
    expect(draftYearToRead(new Date("2027-01-02T00:00:00Z"))).toBe(2027);
  });
});

describe("planDraftees (D6)", () => {
  const pick = (over: Partial<NhlDraftPick>): NhlDraftPick => ({
    nhlPlayerId: "8490001",
    fullName: "Rowan Pickett",
    birthDate: "2008-04-02",
    draftYear: 2026,
    overallPick: 1,
    ...over,
  });

  test("this year's picks become rows with no stint and an empty career", () => {
    const plan = planDraftees([pick({}), pick({ nhlPlayerId: "8490002", fullName: "Sloane Ridley", birthDate: null, overallPick: 2 })], 2026);
    expect(plan.rows).toEqual([
      { nhlPlayerId: "8490001", fullName: "Rowan Pickett", birthDate: "2008-04-02", careerTeamIds: [] },
      { nhlPlayerId: "8490002", fullName: "Sloane Ridley", careerTeamIds: [] },
    ]);
    expect(plan).toMatchObject({ otherYear: 0, noId: 0, held: 0 });
    for (const row of plan.rows) expect(row).not.toHaveProperty("stints");
  });

  test("a pick of another year is not read", () => {
    const plan = planDraftees([pick({ draftYear: 2025 }), pick({ draftYear: 2027, nhlPlayerId: "8490003" })], 2026);
    expect(plan.rows).toEqual([]);
    expect(plan.otherYear).toBe(2);
  });

  test("a pick with no id is skipped and counted", () => {
    const plan = planDraftees([pick({ nhlPlayerId: null }), pick({ nhlPlayerId: "" })], 2026);
    expect(plan.rows).toEqual([]);
    expect(plan.noId).toBe(2);
  });

  test("an id listed twice is read once; an unusable name is held, not created", () => {
    const plan = planDraftees(
      [pick({}), pick({ overallPick: 9 }), pick({ nhlPlayerId: "8490004", fullName: "   " }), pick({ nhlPlayerId: "8490005", fullName: "x".repeat(121) })],
      2026,
    );
    expect(plan.rows.map((r) => r.nhlPlayerId)).toEqual(["8490001"]);
    expect(plan.held).toBe(2);
  });

  test("an empty draft is no rows", () => {
    expect(planDraftees([], 2026)).toEqual({ rows: [], otherYear: 0, noId: 0, held: 0 });
  });
});
