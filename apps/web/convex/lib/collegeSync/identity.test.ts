/**
 * NEO-772 (C3): college player identity (D8): the link plan over the loader's
 * preview rows, the questions it raises stamped "cfbd", and the id bridge,
 * over the C0 fixtures' ids and names.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { namesAgree } from "../../footballSyncWrites";
import { normalizePlayerName } from "../../players";
import { isStorableSuggestion } from "../mlbSyncSuggestion";
import {
  collegeIdentityDrafts,
  decideCollegeBridge,
  planCollegePlayerLinks,
  type CollegeBridgeHolder,
  type CollegeIncomingPerson,
  type RosterLinkResult,
} from "./identity";

const p = (s: string) => s as Id<"players">;
const tm = (s: string) => s as Id<"teams">;
const S = 2025;

describe("planCollegePlayerLinks", () => {
  test("a person the loader found by his cfbdAthleteId slot is his own player: not a target, never blocked by a standing tie", () => {
    const plan = planCollegePlayerLinks(
      [
        { key: "9100010", playerId: p("rowan"), status: "would-adopt", matchedBy: "cfbdAthleteId" },
        { key: "9100030", playerId: p("orville"), status: "would-adopt", matchedBy: "name" },
      ],
      new Set(),
      new Set(["rowan", "orville"]),
    );
    expect(plan.targets).toEqual([{ key: "9100030", id: "orville" }]);
    expect(plan.send).toEqual([{ key: "9100010", id: "rowan", how: "adopt" }]);
  });

  test("a lone fitting candidate (CFBD has no birth year, so the loader holds him) becomes an adopt", () => {
    const plan = planCollegePlayerLinks([
      { key: "9100030", playerId: null, status: "held", candidates: [{ id: p("orville") }] },
    ]);
    expect(plan.send).toEqual([{ key: "9100030", id: "orville", how: "held" }]);
    expect(plan.ambiguous).toEqual([]);
  });

  test("the five-way same-name tie never adopts by name: each person is a question", () => {
    const results: RosterLinkResult[] = ["9100001", "9100002", "9100003", "9100004", "9100005"].map((key) => ({
      key,
      playerId: null,
      status: "ambiguous",
      candidates: [{ id: p("a1") }, { id: p("a2") }],
    }));
    const plan = planCollegePlayerLinks(results);
    expect(plan.send).toEqual([]);
    expect(plan.ambiguous).toHaveLength(5);
  });

  test("two incoming people aiming at one NB player: neither is sent", () => {
    const plan = planCollegePlayerLinks([
      { key: "A", playerId: p("x"), status: "would-adopt", matchedBy: "name" },
      { key: "B", playerId: p("x"), status: "would-adopt", matchedBy: "name" },
    ]);
    expect(plan.send).toEqual([]);
    expect(plan.shared).toEqual([[p("x"), ["A", "B"]]]);
  });

  test("a would-create row is a no-match, for the writer to create when his team creates people", () => {
    const plan = planCollegePlayerLinks([{ key: "9100060", playerId: null, status: "would-create" }]);
    expect(plan.noMatch).toEqual(["9100060"]);
  });
});

describe("collegeIdentityDrafts", () => {
  const incoming = (cfbdId: string, name: string): Map<string, CollegeIncomingPerson> =>
    new Map([[cfbdId, { sourceId: { slot: "cfbdAthleteId", value: cfbdId }, mlbName: name, rosterTeamId: tm("npl") }]]);

  test("a tie is a nameTie question anchored on the lowest id, stamped cfbd and keyed by the cfbdAthleteId", () => {
    const plan = planCollegePlayerLinks([
      { key: "9100001", playerId: null, status: "ambiguous", candidates: [{ id: p("b") }, { id: p("a") }] },
    ]);
    const drafts = collegeIdentityDrafts(plan, incoming("9100001", "Alden Marsfield"), S);
    expect(drafts).toEqual([
      {
        kind: "playerIdentity",
        targetId: "a",
        season: S,
        reason: "nameTie",
        mlbName: "Alden Marsfield",
        otherPlayerIds: ["b"],
        rosterTeamId: "npl",
        syncSource: "cfbd",
        sourceId: { slot: "cfbdAthleteId", value: "9100001" },
      },
    ]);
    for (const d of drafts) expect(isStorableSuggestion({ ...d, updatedAt: 0 })).toBe(true);
  });

  test("two players hold the CFBD id: idHeldTwice between the holders", () => {
    const plan = planCollegePlayerLinks([
      { key: "9100001", playerId: null, status: "held", candidates: [{ id: p("a") }, { id: p("c") }] },
    ]);
    const [d] = collegeIdentityDrafts(plan, incoming("9100001", "Alden Marsfield"), S, {
      holders: new Map([["9100001", [p("h2"), p("h1")]]]),
    });
    expect(d).toMatchObject({ reason: "idHeldTwice", targetId: "h1", otherPlayerIds: ["h2"], syncSource: "cfbd" });
  });

  test("the lone candidate holds another CFBD id: holdsOtherId", () => {
    const plan = planCollegePlayerLinks([
      { key: "9100001", playerId: null, status: "ambiguous", candidates: [{ id: p("a") }] },
    ]);
    const [d] = collegeIdentityDrafts(plan, incoming("9100001", "Alden Marsfield"), S, {
      holdsOtherId: new Map([["9100001", new Set([p("a")])]]),
    });
    expect(d).toMatchObject({ reason: "holdsOtherId", syncSource: "cfbd" });
  });
});

describe("namesAgree", () => {
  const holder = (name: string, aliases?: string[]) => ({
    nameNormalized: normalizePlayerName(name),
    ...(aliases ? { aliases } : {}),
  });
  test("the normalised name, or an alias", () => {
    expect(namesAgree("Dexter Quillfeather", holder("Dexter Quillfeather"))).toBe(true);
    expect(namesAgree("dexter  quillfeather", holder("Dexter Quillfeather"))).toBe(true);
    expect(namesAgree("Dex Quillfeather", holder("Dexter Quillfeather", ["Dex Quillfeather"]))).toBe(true);
    expect(namesAgree("Tobias Wrenfield", holder("Tobias Fennimore"))).toBe(false);
  });
  test("a name that cannot be normalised never agrees", () => {
    expect(namesAgree("   ", holder("Dexter Quillfeather"))).toBe(false);
  });
});

describe("decideCollegeBridge (D8 step 2)", () => {
  const holder = (name: string, outsideFootball = false): CollegeBridgeHolder => ({
    id: p("h"),
    nameNormalized: normalizePlayerName(name),
    outsideFootball,
  });
  const decide = (holders: CollegeBridgeHolder[], name = "Dexter Quillfeather") =>
    decideCollegeBridge({ row: { cfbdId: "9000001", name }, holders, season: S, teamId: tm("npl") });

  test("the id is an NB player's espnAthleteId and the names agree: adopt", () => {
    expect(decide([holder("Dexter Quillfeather")])).toEqual({ kind: "adopt", playerId: "h" });
  });

  test("the same id with a different name (Wrenfield against Fennimore): a nameTie question, never an adopt", () => {
    const d = decide([holder("Tobias Fennimore")], "Tobias Wrenfield");
    expect(d.kind).toBe("ask");
    if (d.kind !== "ask") return;
    expect(d.draft).toEqual({
      kind: "playerIdentity",
      targetId: "h",
      season: S,
      syncSource: "cfbd",
      reason: "nameTie",
      sourceId: { slot: "cfbdAthleteId", value: "9000001" },
      mlbName: "Tobias Wrenfield",
      otherPlayerIds: [],
      rosterTeamId: "npl",
    });
    expect(isStorableSuggestion({ ...d.draft, updatedAt: 0 })).toBe(true);
  });

  test("a holder outside football is asked about, keyed by the id he holds, even when the names agree", () => {
    const d = decide([holder("Dexter Quillfeather", true)]);
    expect(d).toMatchObject({
      kind: "ask",
      draft: { reason: "holderOutsideSport", sourceId: { slot: "espnAthleteId", value: "9000001" } },
    });
    if (d.kind === "ask") expect(isStorableSuggestion({ ...d.draft, updatedAt: 0 })).toBe(true);
  });

  test("no holder, or two, is not a bridge", () => {
    expect(decide([])).toEqual({ kind: "none" });
    expect(decide([holder("Dexter Quillfeather"), holder("Dexter Quillfeather")])).toEqual({ kind: "none" });
  });

  test("a name that cannot be normalised never adopts on the id alone: the holder is asked about", () => {
    const d = decide([holder("Dexter Quillfeather")], "   ");
    expect(d.kind).toBe("ask");
  });

  test("an alias that agrees adopts; an alias that does not, asks", () => {
    const aliased: CollegeBridgeHolder = {
      id: p("h"),
      nameNormalized: normalizePlayerName("Dex Quill"),
      aliases: ["Dexter Quillfeather"],
      outsideFootball: false,
    };
    expect(decide([aliased])).toEqual({ kind: "adopt", playerId: "h" });
    expect(decide([{ ...aliased, aliases: ["Someone Else"] }]).kind).toBe("ask");
  });

  test("a different first name on the same id is a question, whatever the surname", () => {
    expect(decide([holder("Dexter Quillfeather")], "Dexton Quillfeather").kind).toBe("ask");
  });
});
