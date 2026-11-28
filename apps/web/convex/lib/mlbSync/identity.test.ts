import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { identityDrafts, planPlayerLinks, type RosterLinkResult } from "./identity";

const p = (s: string) => s as Id<"players">;
const r = (over: Partial<RosterLinkResult> & { key: string }): RosterLinkResult => ({
  playerId: null,
  status: "would-create",
  ...over,
});

describe("planPlayerLinks (D8)", () => {
  test("would-adopt and adopted target their player; held with exactly one candidate adopts it", () => {
    const plan = planPlayerLinks([
      r({ key: "900101", status: "would-adopt", playerId: p("a") }),
      r({ key: "900102", status: "adopted", playerId: p("b") }),
      r({ key: "900103", status: "held", candidates: [{ id: p("c") }] }),
    ]);
    expect(plan.send).toEqual([
      { key: "900101", id: "a", how: "adopt" },
      { key: "900102", id: "b", how: "adopt" },
      { key: "900103", id: "c", how: "held" },
    ]);
    expect(plan.shared).toEqual([]);
  });

  test("held with two candidates and ambiguous are not sent; they are listed", () => {
    const plan = planPlayerLinks([
      r({ key: "1", status: "held", candidates: [{ id: p("a") }, { id: p("b") }] }),
      r({ key: "2", status: "ambiguous", candidates: [{ id: p("c") }, { id: p("d") }] }),
      r({ key: "3", status: "ambiguous" }),
    ]);
    expect(plan.send).toEqual([]);
    expect(plan.ambiguous).toEqual([
      { key: "1", candidates: ["a", "b"] },
      { key: "2", candidates: ["c", "d"] },
    ]);
  });

  test("two incoming people for one NB id that night: neither is sent", () => {
    const plan = planPlayerLinks([
      r({ key: "900101", status: "held", candidates: [{ id: p("x") }] }),
      r({ key: "900102", status: "would-adopt", playerId: p("x") }),
      r({ key: "900103", status: "would-adopt", playerId: p("y") }),
    ]);
    expect(plan.shared).toEqual([["x", ["900101", "900102"]]]);
    expect(plan.send).toEqual([{ key: "900103", id: "y", how: "adopt" }]);
  });

  test("would-create rows are noMatch (the roster pass creates them; the people pass never does)", () => {
    expect(planPlayerLinks([r({ key: "9" })]).noMatch).toEqual(["9"]);
  });
});

describe("identityDrafts", () => {
  const incoming = new Map([
    ["1", { mlbamId: 900101, mlbName: "Alden Quillfeather", mlbBirthDate: "1994-03-22", rosterTeamId: "t1" as Id<"teams"> }],
    ["2", { mlbamId: 900102, mlbName: "Barrett Moonwhistle" }],
  ]);

  test("an ambiguous key becomes a nameTie row, others listed; a shared key anchors on the shared player", () => {
    const plan = planPlayerLinks([
      r({ key: "1", status: "ambiguous", candidates: [{ id: p("b") }, { id: p("a") }] }),
      r({ key: "2", status: "would-adopt", playerId: p("z") }),
      r({ key: "3", status: "would-adopt", playerId: p("z") }),
    ]);
    const drafts = identityDrafts(plan, incoming, 2026);
    expect(drafts).toHaveLength(2); // key 3 has no incoming person: skipped
    expect(drafts[0]).toEqual({
      kind: "playerIdentity",
      targetId: "a",
      season: 2026,
      reason: "nameTie",
      mlbamId: 900101,
      mlbName: "Alden Quillfeather",
      mlbBirthDate: "1994-03-22",
      otherPlayerIds: ["b"],
      rosterTeamId: "t1",
    });
    expect(drafts[1]).toMatchObject({ targetId: "z", mlbamId: 900102, otherPlayerIds: [] });
    expect(drafts[1]).not.toHaveProperty("mlbBirthDate");
  });
});
