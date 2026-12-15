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
  slotTwinKeys,
  type TwinAnchorPlayer,
  type CollegeBridgeHolder,
  type CollegeIncomingPerson,
  type RosterLinkResult,
} from "./identity";

const p = (s: string) => s as Id<"players">;
const tm = (s: string) => s as Id<"teams">;
const S = 2025;

describe("slotTwinKeys (NEO-806, later nights)", () => {
  const dexter = (hasNflId: boolean): TwinAnchorPlayer => ({
    nameNormalized: normalizePlayerName("Dexter Quillfeather"),
    hasNflId,
  });
  const slotRow: RosterLinkResult = { key: "A1", playerId: p("x"), status: "would-adopt", matchedBy: "cfbdAthleteId" };
  const create: RosterLinkResult = { key: "T1", playerId: null, status: "would-create" };
  const names = new Map([
    ["A1", "Dexter Quillfeather"],
    ["T1", "Dexter Quillfeather"],
  ]);

  test("a would-create row named like the one slot-found NFL-id player is a twin", () => {
    expect([...slotTwinKeys([slotRow, create], names, new Map([[p("x"), dexter(true)]]))]).toEqual(["T1"]);
  });

  test("the anchor may be the bridged row too", () => {
    const bridged: RosterLinkResult = { ...slotRow, matchedBy: "decision" };
    expect([...slotTwinKeys([bridged, create], names, new Map([[p("x"), dexter(false)]]))]).toEqual(["T1"]);
  });

  test("a slot-found player with no NFL id anchors nothing", () => {
    expect(slotTwinKeys([slotRow, create], names, new Map([[p("x"), dexter(false)]])).size).toBe(0);
  });

  test("two anchor rows on one player anchor nothing", () => {
    const second: RosterLinkResult = { key: "A2", playerId: p("x"), status: "would-adopt", matchedBy: "decision" };
    expect(slotTwinKeys([slotRow, second, create], names, new Map([[p("x"), dexter(true)]])).size).toBe(0);
  });

  test("a different name is not a twin; a name that fits two anchors is not either", () => {
    const other = new Map([["T1", "Corbin Hatherley"]]);
    expect(slotTwinKeys([slotRow, create], other, new Map([[p("x"), dexter(true)]])).size).toBe(0);
    const y: RosterLinkResult = { key: "A2", playerId: p("y"), status: "would-adopt", matchedBy: "cfbdAthleteId" };
    const both = new Map([
      [p("x"), dexter(true)],
      [p("y"), dexter(true)],
    ]);
    expect(slotTwinKeys([slotRow, y, create], names, both).size).toBe(0);
  });

  test("an anchor whose alias is the twin's name makes the row a twin", () => {
    const aliased: TwinAnchorPlayer = {
      nameNormalized: normalizePlayerName("Dex Quillfeather"),
      aliases: ["Dexter Quillfeather"],
      hasNflId: true,
    };
    expect([...slotTwinKeys([slotRow, create], names, new Map([[p("x"), aliased]]))]).toEqual(["T1"]);
  });

  test("a would-create row with no name on hand is kept, not a twin", () => {
    expect(slotTwinKeys([slotRow, create], new Map(), new Map([[p("x"), dexter(true)]])).size).toBe(0);
  });

  test("only a row the loader would create is a twin: a name adopt of another player stays", () => {
    const adopt: RosterLinkResult = { key: "T1", playerId: p("z"), status: "would-adopt", matchedBy: "name" };
    expect(slotTwinKeys([slotRow, adopt], names, new Map([[p("x"), dexter(true)]])).size).toBe(0);
  });
});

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

  describe("NEO-846: rows found by their own CFBD id are settled", () => {
    const slot = (key: string): RosterLinkResult => ({
      key,
      playerId: p("x"),
      status: "would-adopt",
      matchedBy: "cfbdAthleteId",
    });

    test("two ids of one player on one roster: both sent, nothing shared", () => {
      const plan = planCollegePlayerLinks([slot("S1"), slot("S2")]);
      expect(plan.send).toEqual([
        { key: "S1", id: "x", how: "adopt" },
        { key: "S2", id: "x", how: "adopt" },
      ]);
      expect(plan.shared).toEqual([]);
    });

    test("a row that reached the same player by name is still asked about, alone", () => {
      const plan = planCollegePlayerLinks([
        slot("S1"),
        { key: "N1", playerId: p("x"), status: "would-adopt", matchedBy: "name" },
      ]);
      expect(plan.send).toEqual([{ key: "S1", id: "x", how: "adopt" }]);
      expect(plan.shared).toEqual([[p("x"), ["N1"]]]);
    });

    test("the night's shared list does not hold back a row found by its own id", () => {
      const plan = planCollegePlayerLinks([slot("S1")], new Set(["x"]));
      expect(plan.send).toEqual([{ key: "S1", id: "x", how: "adopt" }]);
      expect(plan.shared).toEqual([]);
    });
  });

  describe("NEO-806: a bridged row and its name-found twin", () => {
    const bridged: RosterLinkResult = { key: "B1", playerId: p("x"), status: "would-adopt", matchedBy: "decision" };

    test("the twin (held, one candidate) is left out: the bridged row links, no question, no create", () => {
      const plan = planCollegePlayerLinks([
        bridged,
        { key: "T1", playerId: null, status: "held", candidates: [{ id: p("x") }] },
      ]);
      expect(plan.send).toEqual([{ key: "B1", id: "x", how: "adopt" }]);
      expect(plan.shared).toEqual([]);
      expect(plan.ambiguous).toEqual([]);
      expect(plan.noMatch).toEqual([]);
      expect(plan.targets).toEqual([{ key: "B1", id: "x" }]);
      const incoming = new Map<string, CollegeIncomingPerson>([
        ["B1", { sourceId: { slot: "cfbdAthleteId", value: "B1" }, mlbName: "Alden Marsfield", rosterTeamId: tm("npl") }],
        ["T1", { sourceId: { slot: "cfbdAthleteId", value: "T1" }, mlbName: "Alden Marsfield", rosterTeamId: tm("npl") }],
      ]);
      expect(collegeIdentityDrafts(plan, incoming, S)).toEqual([]);
    });

    test("a twin the loader reports as a name adopt is left out too, several twins alike", () => {
      const plan = planCollegePlayerLinks([
        bridged,
        { key: "T1", playerId: p("x"), status: "would-adopt", matchedBy: "name" },
        { key: "T2", playerId: p("x"), status: "would-adopt", matchedBy: "alias" },
      ]);
      expect(plan.send).toEqual([{ key: "B1", id: "x", how: "adopt" }]);
      expect(plan.shared).toEqual([]);
    });

    test("the bridged row is still blocked by the night's shared list; the twin stays out either way", () => {
      const plan = planCollegePlayerLinks(
        [bridged, { key: "T1", playerId: null, status: "held", candidates: [{ id: p("x") }] }],
        new Set(["x"]),
      );
      expect(plan.send).toEqual([]);
      expect(plan.shared).toEqual([[p("x"), ["B1"]]]);
    });

    test("two name matches on one player are still a question for both", () => {
      const plan = planCollegePlayerLinks([
        { key: "A", playerId: null, status: "held", candidates: [{ id: p("x") }] },
        { key: "B", playerId: p("x"), status: "would-adopt", matchedBy: "name" },
      ]);
      expect(plan.send).toEqual([]);
      expect(plan.shared).toEqual([[p("x"), ["A", "B"]]]);
    });

    test("two bridged rows on one player are still a question for both", () => {
      const plan = planCollegePlayerLinks([
        bridged,
        { key: "B2", playerId: p("x"), status: "would-adopt", matchedBy: "decision" },
      ]);
      expect(plan.send).toEqual([]);
      expect(plan.shared).toEqual([[p("x"), ["B1", "B2"]]]);
    });

    test("a bridged row and a name twin beside a slot-linked row stay a shared target; the slot-linked row is settled (NEO-846)", () => {
      const plan = planCollegePlayerLinks([
        bridged,
        { key: "T1", playerId: null, status: "held", candidates: [{ id: p("x") }] },
        { key: "S1", playerId: p("x"), status: "would-adopt", matchedBy: "cfbdAthleteId" },
      ]);
      expect(plan.shared).toHaveLength(1);
      expect(plan.shared[0][1].sort()).toEqual(["B1", "T1"]);
      expect(plan.send).toEqual([{ key: "S1", id: "x", how: "adopt" }]);
    });

    test("a name match on a different player is untouched", () => {
      const plan = planCollegePlayerLinks([
        bridged,
        { key: "T1", playerId: null, status: "held", candidates: [{ id: p("y") }] },
      ]);
      expect(plan.send).toEqual([
        { key: "B1", id: "x", how: "adopt" },
        { key: "T1", id: "y", how: "held" },
      ]);
    });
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
