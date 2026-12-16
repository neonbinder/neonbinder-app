import { describe, expect, test } from "vitest";
import type { MlbCoachEntry } from "./apiTypes";
import coachRosters from "./__fixtures__/roster-coach.json";
import { MANAGER_JOB_CODES, pickCoaches, pickManagers } from "./managers";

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

  test("keeps MNGR and NTRM rows; leaves ASSM and every other coach code to pickCoaches", () => {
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

describe("pickCoaches (NEO-858)", () => {
  const fixtureRows = () =>
    coachRosters["900001"].roster.map((r) => ({
      personId: r.person.id,
      fullName: r.person.fullName,
      jobId: r.jobId,
    }));

  test("keeps every row whose code is not a manager code: ASSM and a code never seen before included", () => {
    const rows = [
      row(1, "MNGR"),
      row(2, "COAB"),
      row(3, "ASSM"),
      row(4, "NTRM"),
      row(5, "ZZZZ"),
      row(6, "mngr"),
      row(7, ""),
    ];
    expect(pickCoaches(rows).map((c) => c.personId)).toEqual([2, 3, 5, 6, 7]);
  });

  test("is exactly what pickManagers leaves: together they cover a roster once with no row in both", () => {
    const rows = [row(1, "MNGR"), row(2, "COAB"), row(3, "NTRM"), row(4, "ASSM"), row(5, "COAT")];
    const managers = pickManagers(rows).map((m) => m.personId);
    const coaches = pickCoaches(rows).map((c) => c.personId);
    expect([...managers, ...coaches].sort()).toEqual([1, 2, 3, 4, 5]);
    expect(managers.filter((id) => coaches.includes(id))).toEqual([]);
  });

  test("dedupes by person id: two coach rows of one person (bench and pitching) keep the first, in roster order", () => {
    const first = row(2, "COAB", { fullName: "First Row" });
    const again = row(2, "COAP", { fullName: "Second Row" });
    expect(pickCoaches([row(1, "MNGR"), first, row(3, "COAT"), again]).map((c) => [c.personId, c.jobId])).toEqual([
      [2, "COAB"],
      [3, "COAT"],
    ]);
  });

  test("a person who is both manager and coach on one roster is in both lists, one row each", () => {
    const rows = [row(1, "MNGR"), row(1, "COAB"), row(1, "COAP")];
    expect(pickManagers(rows).map((m) => m.jobId)).toEqual(["MNGR"]);
    expect(pickCoaches(rows).map((c) => c.jobId)).toEqual(["COAB"]);
  });

  test("an empty roster has no coaches", () => {
    expect(pickCoaches([])).toEqual([]);
  });

  test("over the synthetic coach fixture: the associate manager and every coach once, not the managers", () => {
    expect(pickCoaches(fixtureRows()).map((c) => [c.personId, c.jobId])).toEqual([
      [910202, "COAB"],
      [910203, "ASSM"],
      [910204, "COAP"],
    ]);
  });

  test("does not mutate its input", () => {
    const rows = [row(1, "MNGR"), row(2, "COAB"), row(2, "COAB")];
    const copy = structuredClone(rows);
    pickCoaches(rows);
    expect(rows).toEqual(copy);
  });
});
