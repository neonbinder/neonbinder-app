import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { normalizePlayerName } from "../../players";
import { planCflPerson } from "./people";

const live = {
  id: "p1" as Id<"players">,
  nameNormalized: normalizePlayerName("Quill Ferrent"),
  birthDate: "1999-03-14",
  birthYear: 1999,
};

describe("planCflPerson", () => {
  test("a different birth date and a name NB does not know are CFL's questions", () => {
    const plan = planCflPerson(live, { fullName: "Quill Ferrant", birthDate: "1999-03-15" }, 2027);
    expect(plan.birth).toMatchObject({ kind: "suggest", draft: { kind: "playerBirthDate", syncSource: "cfl" } });
    expect(plan.name).toMatchObject({ kind: "playerName", syncSource: "cfl", mlbName: "Quill Ferrant" });
  });

  test("the same name and date ask nothing", () => {
    const plan = planCflPerson(live, { fullName: "Quill Ferrent", birthDate: "1999-03-14" }, 2027);
    expect(plan.birth.kind).not.toBe("suggest");
    expect(plan.name).toBeNull();
  });
});
