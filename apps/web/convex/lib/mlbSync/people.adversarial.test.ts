import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { planBirthDate, planName, planPerson } from "./people";

const id = "p1" as Id<"players">;
const live = (over: Record<string, unknown> = {}) => ({
  id,
  nameNormalized: "alden quillfeather",
  ...over,
});

describe("planBirthDate", () => {
  test("a stored date that differs is a suggestion, never a fill", () => {
    expect(planBirthDate(live({ birthDate: "1994-03-22", birthYear: 1994 }), "1995-01-01", 2026).kind).toBe("suggest");
  });
  test("a stored year that disagrees with MLB's date is a suggestion, and the year stays", () => {
    expect(planBirthDate(live({ birthYear: 1990 }), "1994-03-22", 2026).kind).toBe("suggest");
  });
  test("a malformed MLB date is no opinion", () => {
    expect(planBirthDate(live(), "1994-3-22", 2026)).toEqual({ kind: "none" });
    expect(planBirthDate(live(), undefined, 2026)).toEqual({ kind: "none" });
  });
});

describe("planName", () => {
  test("a name that is an alias is already known: no suggestion; a blank name is none", () => {
    expect(planName(live({ aliases: ["Al Quillfeather"] }), "Al Quillfeather", 2026)).toBeNull();
    expect(planName(live(), "   ", 2026)).toBeNull();
  });
  test("accent and case differences alone are not a rename", () => {
    expect(planName(live(), "ALDEN QUILLFEATHER", 2026)).toBeNull();
  });
  test("planPerson raises a name and a birth date independently", () => {
    const out = planPerson(live({ birthDate: "1990-01-01", birthYear: 1990 }), { id: 900101, fullName: "Alden Quillfeathers", birthDate: "1991-01-01" }, 2026);
    expect(out.name).toMatchObject({ kind: "playerName", mlbName: "Alden Quillfeathers" });
    expect(out.birth.kind).toBe("suggest");
  });
});
