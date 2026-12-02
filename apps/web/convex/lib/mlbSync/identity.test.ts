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

  test("an ambiguous row with exactly one candidate is a question too (P19), a held one still adopts", () => {
    const plan = planPlayerLinks([
      r({ key: "1", status: "ambiguous", candidates: [{ id: p("a") }] }),
      r({ key: "2", status: "held", candidates: [{ id: p("b") }] }),
      r({ key: "3", status: "ambiguous" }),
    ]);
    expect(plan.ambiguous).toEqual([{ key: "1", candidates: ["a"] }]);
    expect(plan.send).toEqual([{ key: "2", id: "b", how: "held" }]);
  });

  test("the night's shared ids (A2) send even a lone key to an operator, none adopted", () => {
    const results = [
      r({ key: "900101", status: "would-adopt", playerId: p("x") }),
      r({ key: "900102", status: "would-adopt", playerId: p("y") }),
    ];
    expect(planPlayerLinks(results).send).toHaveLength(2);
    const plan = planPlayerLinks(results, new Set(["x"]));
    expect(plan.shared).toEqual([["x", ["900101"]]]);
    expect(plan.send).toEqual([{ key: "900102", id: "y", how: "adopt" }]);
  });

  test("an id-linked key is still blocked by the night's shared ids, not by the standing tie list (NEO-679)", () => {
    const results = [
      r({ key: "900101", status: "adopted", playerId: p("x"), matchedBy: "mlbamId" }),
      r({ key: "900102", status: "would-adopt", playerId: p("y") }),
    ];
    const night = planPlayerLinks(results, new Set(["x"]));
    expect(night.shared).toEqual([["x", ["900101"]]]);
    expect(night.send).toEqual([{ key: "900102", id: "y", how: "adopt" }]);
    const standing = planPlayerLinks(results, new Set(), new Set(["x", "y"]));
    expect(standing.shared).toEqual([["y", ["900102"]]]);
    expect(standing.send).toEqual([{ key: "900101", id: "x", how: "adopt" }]);
  });

  test("targets list every newly linked player, not a person already linked by his MLB id (A2)", () => {
    const plan = planPlayerLinks([
      r({ key: "1", status: "would-adopt", playerId: p("a"), matchedBy: "name" }),
      r({ key: "2", status: "adopted", playerId: p("b"), matchedBy: "mlbamId" }),
      r({ key: "3", status: "held", candidates: [{ id: p("c") }] }),
      r({ key: "4", status: "would-create" }),
    ]);
    expect(plan.targets).toEqual([
      { key: "1", id: "a" },
      { key: "3", id: "c" },
    ]);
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
    // A roster person carries no source.
    expect(drafts[0]).not.toHaveProperty("source");
  });

  test("a manager or a draft pick carries where he came from; a draft pick has no team (NEO-678)", () => {
    const plan = planPlayerLinks([
      r({ key: "1", status: "ambiguous", candidates: [{ id: p("a") }, { id: p("b") }] }),
      r({ key: "2", status: "ambiguous", candidates: [{ id: p("c") }, { id: p("d") }] }),
    ]);
    const drafts = identityDrafts(
      plan,
      new Map([
        ["1", { mlbamId: 900201, mlbName: "Wendell Brightwater", rosterTeamId: "t1" as Id<"teams">, source: "manager" as const }],
        ["2", { mlbamId: 900202, mlbName: "Ferris Lakemont", source: "draft" as const }],
      ]),
      2026,
    );
    expect(drafts[0]).toMatchObject({ source: "manager", rosterTeamId: "t1" });
    expect(drafts[1]).toMatchObject({ source: "draft" });
    expect(drafts[1]).not.toHaveProperty("rosterTeamId");
  });
});

describe("identityDrafts: the reason is what the live rows say (P19)", () => {
  const incoming = new Map([["1", { mlbamId: 900101, mlbName: "Alden Quillfeather" }]]);
  const ambiguous = (candidates: string[]) =>
    planPlayerLinks([r({ key: "1", status: "ambiguous", candidates: candidates.map((id) => ({ id: p(id) })) })]);

  test("two players hold the incoming id: idHeldTwice, the holders are the choices", () => {
    const [d] = identityDrafts(ambiguous(["a", "b"]), incoming, 2026, {
      holders: new Map([["1", [p("h2"), p("h1")]]]),
    });
    expect(d).toMatchObject({ reason: "idHeldTwice", targetId: "h1", otherPlayerIds: ["h2"], mlbamId: 900101 });
  });

  test("one player holds it and neither fact applies: no row", () => {
    expect(
      identityDrafts(ambiguous(["a"]), incoming, 2026, { holders: new Map([["1", [p("a")]]]) }),
    ).toEqual([]);
  });

  test("one player holds it outside the sport: holderOutsideSport on him alone", () => {
    const [d, ...rest] = identityDrafts(ambiguous(["a"]), incoming, 2026, {
      holders: new Map([["1", [p("a")]]]),
      holderOutsideSport: new Set(["1"]),
    });
    expect(rest).toEqual([]);
    expect(d).toMatchObject({
      kind: "playerIdentity",
      reason: "holderOutsideSport",
      targetId: "a",
      otherPlayerIds: [],
      mlbamId: 900101,
    });
  });

  test("one player holds it with a contradicting birth year: the existing playerBirthDate kind, carrying MLB's date", () => {
    const withDate = new Map([["1", { mlbamId: 900101, mlbName: "Alden Quillfeather", mlbBirthDate: "1990-05-05" }]]);
    const drafts = identityDrafts(ambiguous(["a"]), withDate, 2026, {
      holders: new Map([["1", [p("a")]]]),
      holderBirthYearContradicts: new Set(["1"]),
    });
    expect(drafts).toEqual([
      { kind: "playerBirthDate", targetId: "a", season: 2026, mlbBirthDate: "1990-05-05" },
    ]);
  });

  test("outside the sport AND a contradicting year: both rows are raised (G2)", () => {
    const withDate = new Map([["1", { mlbamId: 900101, mlbName: "Alden Quillfeather", mlbBirthDate: "1990-05-05" }]]);
    const drafts = identityDrafts(ambiguous(["a"]), withDate, 2026, {
      holders: new Map([["1", [p("a")]]]),
      holderOutsideSport: new Set(["1"]),
      holderBirthYearContradicts: new Set(["1"]),
    });
    expect(drafts.map((d) => d.kind).sort()).toEqual(["playerBirthDate", "playerIdentity"]);
    expect(drafts.find((d) => d.kind === "playerBirthDate")).toEqual({
      kind: "playerBirthDate",
      targetId: "a",
      season: 2026,
      mlbBirthDate: "1990-05-05",
    });
    expect(drafts.find((d) => d.kind === "playerIdentity")).toMatchObject({
      reason: "holderOutsideSport",
      targetId: "a",
      otherPlayerIds: [],
    });
  });

  test("nobody holds it and the lone candidate carries another MLB id: holdsOtherId", () => {
    const [d] = identityDrafts(ambiguous(["a"]), incoming, 2026, {
      holders: new Map([["1", []]]),
      holdsOtherId: new Map([["1", new Set([p("a")])]]),
    });
    expect(d).toMatchObject({ reason: "holdsOtherId", targetId: "a", otherPlayerIds: [] });
  });

  test("nobody holds it and the lone candidate is a near name: nameTie", () => {
    const [d] = identityDrafts(ambiguous(["a"]), incoming, 2026, { holders: new Map([["1", []]]) });
    expect(d).toMatchObject({ reason: "nameTie", targetId: "a" });
  });

  test("several candidates, none holding the id: nameTie, even when one carries another id", () => {
    const [d] = identityDrafts(ambiguous(["a", "b"]), incoming, 2026, {
      holders: new Map([["1", []]]),
      holdsOtherId: new Map([["1", new Set([p("a")])]]),
    });
    expect(d).toMatchObject({ reason: "nameTie", targetId: "a", otherPlayerIds: ["b"] });
  });
});
