/** NEO-835 (U6) - the night's pure half: the blob's shape check and the decisions across one night's new ids. */
import { describe, expect, test } from "vitest";
import type { CollegeRosterRow } from "../../adapters/sportsdataverse";
import type { Id } from "../../_generated/dataModel";
import { decideNewIds, needsOlderBios, parseStagedNight, type NamesakeFacts, type NamesakeFactsRead } from "./college";

const L = 2027;
const NAME = "Dexter Quillfeather";
const row = (athleteId: string, over: Partial<CollegeRosterRow> = {}): CollegeRosterRow => ({
  label: L, athleteId, teamId: "9000201", fullName: NAME, ...over,
});
const held = (n: number, over: Partial<NamesakeFacts> = {}): NamesakeFacts => ({
  playerId: `p${n}` as Id<"players">,
  name: NAME,
  nameNormalized: "dexter quillfeather",
  collegeIds: [],
  collegeStints: [],
  ...over,
});
const decide = (rows: CollegeRosterRow[], read: NamesakeFactsRead, newIds = rows.map((r) => r.athleteId)) =>
  decideNewIds({
    league: "mcbb",
    label: L,
    file: new Map(rows.map((r) => [r.athleteId, r])),
    newIds,
    namesakes: new Map([[NAME, read]]),
    olderBios: [],
  });

describe("parseStagedNight", () => {
  test.each(["", "{}", "null", JSON.stringify({ shape: "another", mcbb: {}, wcbb: {} })])("refuses %j", (text) => {
    expect(parseStagedNight(text)).toBeNull();
  });
});

describe("decideNewIds", () => {
  test("more namesakes than NB compares is the operator's, never a create", () => {
    const out = decide([row("1")], { namesakes: [held(2), held(1)], overflow: true });
    expect(out.rows.get("1")?.decision).toMatchObject({ kind: "undecided", candidates: expect.arrayContaining(["p1", "p2"]) });
  });

  test("a player with stints and no college id is compared on them", () => {
    const at = (toYear: number) => held(1, { collegeStints: [{ school: "9000201", fromYear: toYear - 1, toYear }] });
    expect(decide([row("1")], { namesakes: [at(L - 1)], overflow: false }).rows.get("1")?.decision).toEqual({ kind: "linked", playerId: "p1" });
    expect(decide([row("1")], { namesakes: [at(2010)], overflow: false }).rows.get("1")?.decision).toEqual({ kind: "create" });
  });

  test("a namesake NB knows nothing about is asked about", () => {
    expect(decide([row("1")], { namesakes: [held(1)], overflow: false }).rows.get("1")?.decision).toEqual({ kind: "undecided", candidates: ["p1"] });
  });

  test("three ids of one person are one row carrying the other two", () => {
    const out = decide(["1", "2", "3"].map((id) => row(id, { birthDate: "2006-03-14" })), { namesakes: [], overflow: false });
    expect([...out.rows]).toEqual([["1", { birthDate: "2006-03-14", decision: { kind: "create" }, alsoIds: ["2", "3"] }]]);
  });

  test("a birth date that cannot be his is not sent", () => {
    const out = decide([row("1", { birthDate: "2025-01-01" })], { namesakes: [], overflow: false });
    expect(out.rows.get("1")).toEqual({ decision: { kind: "create" } });
  });

  test("a name nobody looked up is an error, never a create", () => {
    expect(() =>
      decideNewIds({ league: "mcbb", label: L, file: new Map([["1", row("1")]]), newIds: ["1"], namesakes: new Map(), olderBios: [] }),
    ).toThrow("was not looked up");
  });
});

test("needsOlderBios: only a namesake holding a college id, and never past the limit", () => {
  const withId = held(1, { collegeIds: ["9"] });
  expect(needsOlderBios({ namesakes: [held(1)], overflow: false })).toBe(false);
  expect(needsOlderBios({ namesakes: [withId], overflow: false })).toBe(true);
  expect(needsOlderBios({ namesakes: [withId], overflow: true })).toBe(false);
});
