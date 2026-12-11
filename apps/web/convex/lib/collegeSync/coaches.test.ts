/**
 * NEO-772 (C3): college head coaches (D17, D19): identity by the cfbdCoachId
 * slot, a question for any name candidate (never an adopt), a create
 * otherwise, and production's manager stint.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { isStorableSuggestion } from "../mlbSyncSuggestion";
import { decideCollegeCoachIdentity, planCollegeCoachStint } from "./coaches";
import type { CollegeCoachEntry } from "./rows";

const p = (s: string) => s as Id<"players">;
const tm = (s: string) => s as Id<"teams">;
const S = 2025;

const entry = (coachId: number, name: string, cfbdTeamId = 9000103): CollegeCoachEntry => ({
  coachId,
  coachKey: String(coachId),
  name,
  cfbdTeamId,
  games: 12,
});
const tumbleweed = entry(9200004, "Hollis Tumbleweed");

describe("decideCollegeCoachIdentity", () => {
  test("the cfbdCoachId slot finds him: linked, even when a same-name player exists", () => {
    expect(
      decideCollegeCoachIdentity(tumbleweed, { slotHolders: [p("coach")], nameCandidates: [p("nfl"), p("qb")] }, S, tm("crg")),
    ).toEqual({ kind: "linked", playerId: "coach" });
  });

  test("a name candidate (a coach named like an NFL coach) is a question, never an automatic link, a lone candidate included", () => {
    const d = decideCollegeCoachIdentity(tumbleweed, { slotHolders: [], nameCandidates: [p("nfl")] }, S, tm("crg"));
    expect(d.kind).toBe("ask");
    if (d.kind !== "ask") return;
    expect(d.draft).toEqual({
      kind: "playerIdentity",
      targetId: "nfl",
      season: S,
      reason: "nameTie",
      mlbName: "Hollis Tumbleweed",
      otherPlayerIds: [],
      rosterTeamId: "crg",
      source: "manager",
      syncSource: "cfbd",
      sourceId: { slot: "cfbdCoachId", value: "9200004" },
    });
    // A CFBD coach question carries no weeks (team and season only).
    expect(d.draft).not.toHaveProperty("weeks");
    expect(isStorableSuggestion({ ...d.draft, updatedAt: 0 })).toBe(true);
  });

  test("several name candidates: one question, anchored on the lowest id", () => {
    const d = decideCollegeCoachIdentity(tumbleweed, { slotHolders: [], nameCandidates: [p("b"), p("a")] }, S);
    expect(d).toMatchObject({ kind: "ask", draft: { targetId: "a", otherPlayerIds: ["b"] } });
  });

  test("two players hold the coach id: idHeldTwice, keyed by the id", () => {
    const d = decideCollegeCoachIdentity(tumbleweed, { slotHolders: [p("h2"), p("h1")], nameCandidates: [] }, S);
    expect(d).toMatchObject({
      kind: "ask",
      draft: { reason: "idHeldTwice", targetId: "h1", otherPlayerIds: ["h2"], sourceId: { slot: "cfbdCoachId", value: "9200004" } },
    });
  });

  test("a candidate already holding a different cfbdCoachId: holdsOtherId", () => {
    const d = decideCollegeCoachIdentity(
      tumbleweed,
      { slotHolders: [], nameCandidates: [p("a")], holdsOtherCoachKey: new Set([p("a")]) },
      S,
    );
    expect(d).toMatchObject({ kind: "ask", draft: { reason: "holdsOtherId" } });
  });

  test("no slot holder and no candidate: create", () => {
    expect(decideCollegeCoachIdentity(entry(9200005, "Mavis Stonebrook"), { slotHolders: [], nameCandidates: [] }, S)).toEqual({
      kind: "create",
    });
  });
});

describe("planCollegeCoachStint", () => {
  const T = tm("crg");
  test("a new season on a team he never coached is a new manager stint", () => {
    expect(planCollegeCoachStint([], T, S)).toEqual({
      kind: "new",
      stint: { teamId: T, fromYear: S, toYear: S, role: "manager" },
    });
  });
  test("his last season on the team extends the manager stint", () => {
    expect(planCollegeCoachStint([{ teamId: T, fromYear: 2024, toYear: 2024, role: "manager" }], T, S)).toEqual({
      kind: "extend",
      index: 0,
      toYear: S,
    });
  });
  test("a playing stint on the team never extends into a manager stint", () => {
    expect(planCollegeCoachStint([{ teamId: T, fromYear: 2024, toYear: 2024 }], T, S)).toMatchObject({ kind: "new" });
  });
  test("a season already held is present", () => {
    expect(planCollegeCoachStint([{ teamId: T, fromYear: S, toYear: S, role: "manager" }], T, S)).toEqual({
      kind: "present",
    });
  });
});
