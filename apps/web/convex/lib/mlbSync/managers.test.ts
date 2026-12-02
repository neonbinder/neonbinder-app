import { describe, expect, test } from "vitest";
import type { MlbCoachEntry } from "./apiTypes";
import coachRosters from "./__fixtures__/roster-coach.json";
import { MANAGER_JOB_CODES, pickManagers } from "./managers";

const row = (personId: number, jobId: string, extra: Partial<MlbCoachEntry> = {}): MlbCoachEntry => ({
  personId,
  fullName: `Person ${personId}`,
  jobId,
  ...extra,
});

describe("pickManagers (NEO-678)", () => {
  test("one constant holds the manager job codes: Manager and Interim Manager (Jason, 2026-12-01)", () => {
    expect([...MANAGER_JOB_CODES]).toEqual(["MNGR", "NTRM"]);
  });

  test("keeps MNGR and NTRM rows; skips ASSM and every other coach code", () => {
    const rows = [
      row(1, "MNGR"),
      row(2, "COAB"),
      row(3, "ASSM"),
      row(4, "COAP"),
      row(5, "NTRM"),
      row(6, "COAT"),
      row(7, "COA1"),
      row(8, "COAC"),
    ];
    expect(pickManagers(rows).map((m) => m.personId)).toEqual([1, 5]);
  });

  test("a code is matched exactly: a lower-case or longer code is not a manager", () => {
    expect(pickManagers([row(1, "mngr"), row(2, "MNGRX"), row(3, "")])).toEqual([]);
  });

  test("dedupes by person id: a repeated row (one 1960 club listed its manager twice) keeps the first", () => {
    const first = row(1, "MNGR", { fullName: "First Row" });
    const again = row(1, "MNGR", { fullName: "Second Row" });
    expect(pickManagers([first, row(9, "COAB"), again])).toEqual([first]);
  });

  test("a person on the roster as both manager and interim manager is one manager", () => {
    expect(pickManagers([row(1, "NTRM"), row(1, "MNGR")]).map((m) => [m.personId, m.jobId])).toEqual([[1, "NTRM"]]);
  });

  test("two managers in one season (manager and a replacement) are both kept, in roster order", () => {
    expect(pickManagers([row(2, "NTRM"), row(1, "MNGR")]).map((m) => m.personId)).toEqual([2, 1]);
  });

  test("an empty roster has no managers", () => {
    expect(pickManagers([])).toEqual([]);
  });

  test("over the synthetic coach fixture: the manager once and the interim manager, not the associate manager or coaches", () => {
    const fixture = coachRosters["900001"].roster.map((r) => ({
      personId: r.person.id,
      fullName: r.person.fullName,
      jobId: r.jobId,
    }));
    expect(pickManagers(fixture).map((m) => [m.personId, m.jobId])).toEqual([
      [910201, "MNGR"],
      [910205, "NTRM"],
    ]);
  });

  test("does not mutate its input", () => {
    const rows = [row(1, "MNGR"), row(1, "MNGR"), row(2, "COAB")];
    const copy = structuredClone(rows);
    pickManagers(rows);
    expect(rows).toEqual(copy);
  });
});
