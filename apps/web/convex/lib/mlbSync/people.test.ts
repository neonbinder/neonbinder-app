import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { normalizeEntityName } from "../../../lib/entities/normalize-name";
import { suggestionStillHolds } from "../mlbSyncSuggestion";
import people from "./__fixtures__/people.json";
import { planBirthDate, planName, planPerson, type LivePlayer } from "./people";

const S = 2026;
const live = (over: Partial<LivePlayer> & { name?: string } = {}): LivePlayer => {
  const { name = "Alden Quillfeather", ...rest } = over;
  return { id: "p1" as Id<"players">, nameNormalized: normalizeEntityName(name), ...rest };
};

describe("planBirthDate (D7)", () => {
  test("no NB date, no NB year: fill both", () => {
    expect(planBirthDate(live(), "1994-03-22", S)).toEqual({ kind: "fill", birthDate: "1994-03-22", birthYear: 1994 });
  });
  test("no NB date, NB year agrees: fill the date only; the year is never rewritten", () => {
    expect(planBirthDate(live({ birthYear: 1994 }), "1994-03-22", S)).toEqual({ kind: "fill", birthDate: "1994-03-22" });
  });
  test("no NB date, NB year differs: a suggestion, nothing filled", () => {
    const plan = planBirthDate(live({ birthYear: 1993 }), "1994-03-22", S);
    expect(plan).toEqual({
      kind: "suggest",
      draft: { kind: "playerBirthDate", targetId: "p1", season: S, mlbBirthDate: "1994-03-22" },
    });
  });
  test("NB date differs: a suggestion; the same date: nothing (a rerun is quiet)", () => {
    expect(planBirthDate(live({ birthDate: "1994-03-23", birthYear: 1994 }), "1994-03-22", S).kind).toBe("suggest");
    expect(planBirthDate(live({ birthDate: "1994-03-22", birthYear: 1994 }), "1994-03-22", S).kind).toBe("none");
  });
  test("a missing or invalid MLB date does nothing", () => {
    expect(planBirthDate(live(), undefined, S).kind).toBe("none");
    expect(planBirthDate(live(), "1994-02-30", S).kind).toBe("none");
  });
  test("a raised suggestion still holds by the re-verify rule; a filled one would not", () => {
    const l = live({ birthYear: 1993 });
    const plan = planBirthDate(l, "1994-03-22", S);
    if (plan.kind !== "suggest") throw new Error("expected a suggestion");
    expect(suggestionStillHolds({ ...plan.draft, updatedAt: 0 }, l)).toBe(true);
  });
});

describe("planName (D6)", () => {
  test("MLB's use-name differs from the NB name: a suggestion", () => {
    expect(planName(live({ name: "Dorian Ashgrove" }), "Dorie Ashgrove", S)).toEqual({
      kind: "playerName",
      targetId: "p1",
      season: S,
      mlbName: "Dorie Ashgrove",
    });
  });
  test("the same name (any ordering or accent the key folds): none", () => {
    expect(planName(live({ name: "Alden Quillfeather" }), "alden  Quillfeather", S)).toBeNull();
    expect(planName(live({ name: "José Peña" }), "Jose Pena", S)).toBeNull();
  });
  test("an alias that normalizes equal: none", () => {
    expect(planName(live({ name: "Dorian Ashgrove", aliases: ["Dorie Ashgrove"] }), "Dorie Ashgrove", S)).toBeNull();
  });
  test("empty or over-long names raise nothing", () => {
    expect(planName(live(), "   ", S)).toBeNull();
    expect(planName(live(), undefined, S)).toBeNull();
    expect(planName(live(), "x".repeat(500), S)).toBeNull();
  });
});

describe("planPerson over the fixture people", () => {
  test("a rerun over players NB already matches is all quiet", () => {
    for (const person of people.people) {
      const l = live({
        name: person.fullName,
        ...(person.birthDate ? { birthDate: person.birthDate, birthYear: Number(person.birthDate.slice(0, 4)) } : {}),
      });
      const plan = planPerson(l, person, S);
      expect(plan.birth.kind).toBe("none");
      expect(plan.name).toBeNull();
    }
  });
  test("a rename plus a missing date", () => {
    const plan = planPerson(live({ name: "Dorian Ashgrove" }), people.people[1], S);
    expect(plan.name?.mlbName).toBe("Dorie Ashgrove");
    expect(plan.birth).toEqual({ kind: "fill", birthDate: "2002-02-28", birthYear: 2002 });
  });
});
