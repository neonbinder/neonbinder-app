/**
 * NEO-907 (H2): hockey identity. The link rule is production's, so the first
 * block pins only the translation of the NHL player slot; the second is D4,
 * the coach-to-player bridge.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { normalizePlayerName } from "../../players";
import type { CoachIdentitySource } from "../footballSync/coaches";
import { planNflPlayerLinks, type RosterLinkResult } from "../footballSync/identity";
import { isStorableSuggestion } from "../mlbSyncSuggestion";
import {
  decideNhlCoachBridge,
  NHL_COACH_SLOT,
  NHL_PLAYER_SLOT,
  planHockeyPlayerLinks,
  type CoachBridgeHolder,
} from "./identity";

const p = (s: string) => s as Id<"players">;
const team = "team1" as Id<"teams">;

describe("planHockeyPlayerLinks", () => {
  const rows = (slot: string): RosterLinkResult[] => [
    { key: "8990001", playerId: p("a"), status: "adopted", matchedBy: slot },
    { key: "8990002", playerId: null, status: "would-create" },
    { key: "8990003", playerId: p("b"), status: "adopted", matchedBy: "name" },
  ];

  test("a row found by the NHL player slot is football's 'found by his own id'", () => {
    expect(planHockeyPlayerLinks(NHL_PLAYER_SLOT, rows(NHL_PLAYER_SLOT))).toEqual(planNflPlayerLinks(rows("gsisId")));
  });

  test("another slot's name is not his own id", () => {
    expect(planHockeyPlayerLinks(NHL_PLAYER_SLOT, rows("espnAthleteId"))).not.toEqual(
      planHockeyPlayerLinks(NHL_PLAYER_SLOT, rows(NHL_PLAYER_SLOT)),
    );
  });

  test("two keys aimed at one player are a shared target: none is sent", () => {
    const plan = planHockeyPlayerLinks(NHL_PLAYER_SLOT, [
      { key: "8990001", playerId: p("a"), status: "adopted", matchedBy: "name" },
      { key: "8990002", playerId: p("a"), status: "adopted", matchedBy: "name" },
    ]);
    expect(plan.send).toEqual([]);
    expect(plan.shared).toEqual([[p("a"), ["8990001", "8990002"]]]);
  });
});

describe("decideNhlCoachBridge (D4)", () => {
  const source: CoachIdentitySource = { slot: NHL_COACH_SLOT, syncSource: "nhl" };
  const holder = (id: string, name: string, aliases?: string[]): CoachBridgeHolder => ({
    id: p(id),
    nameNormalized: normalizePlayerName(name),
    ...(aliases ? { aliases } : {}),
  });
  const coach = (over: Partial<{ nhlPlayerId: string | null; fullName: string; birthDate: string | null }> = {}) => ({
    nhlCoachId: "5001",
    nhlPlayerId: "8990001" as string | null,
    fullName: "Corwin Ashbell",
    ...over,
  });
  const decide = (holders: CoachBridgeHolder[], c = coach()) =>
    decideNhlCoachBridge({ coach: c, holders, season: 2026, teamId: team, source });

  test("a holder whose name agrees (or whose alias does) is the coach", () => {
    expect(decide([holder("a", "Corwin Ashbell")])).toEqual({ kind: "adopt", playerId: "a" });
    expect(decide([holder("a", "Cory Ashbell", ["Corwin Ashbell"])])).toEqual({ kind: "adopt", playerId: "a" });
    expect(decide([holder("a", "corwin  ASHBELL")]).kind).toBe("adopt");
  });

  test("a holder whose name disagrees is a question on him, never an adopt", () => {
    const out = decide([holder("a", "Tobias Fennimore")], coach({ birthDate: "1970-02-03" }));
    expect(out).toEqual({
      kind: "ask",
      draft: {
        kind: "playerIdentity",
        targetId: "a",
        season: 2026,
        syncSource: "nhl",
        reason: "nameTie",
        sourceId: { slot: "nhlCoachId", value: "5001" },
        mlbName: "Corwin Ashbell",
        mlbBirthDate: "1970-02-03",
        otherPlayerIds: [],
        rosterTeamId: team,
        source: "manager",
      },
    });
    if (out.kind === "ask") expect(isStorableSuggestion({ ...out.draft, updatedAt: 0 })).toBe(true);
  });

  test("two holders of the id are a question on the lowest, the other listed, even when both names agree", () => {
    const out = decide([holder("b", "Corwin Ashbell"), holder("a", "Corwin Ashbell")]);
    expect(out).toMatchObject({ kind: "ask", draft: { targetId: "a", otherPlayerIds: ["b"], reason: "nameTie" } });
    if (out.kind === "ask") expect(isStorableSuggestion({ ...out.draft, updatedAt: 0 })).toBe(true);
  });

  test("a holder outside hockey is a question keyed by the id he holds, whatever his name; never an adopt", () => {
    const out = (name: string) =>
      decide([{ ...holder("a", name), outsideSport: true }], coach({ birthDate: "1970-02-03" }));
    for (const name of ["Corwin Ashbell", "Tobias Fennimore"]) {
      const asked = out(name);
      expect(asked).toEqual({
        kind: "ask",
        draft: {
          kind: "playerIdentity",
          targetId: "a",
          season: 2026,
          syncSource: "nhl",
          reason: "holderOutsideSport",
          sourceId: { slot: NHL_PLAYER_SLOT, value: "8990001" },
          mlbName: "Corwin Ashbell",
          mlbBirthDate: "1970-02-03",
          otherPlayerIds: [],
          rosterTeamId: team,
          source: "manager",
        },
      });
      if (asked.kind === "ask") expect(isStorableSuggestion({ ...asked.draft, updatedAt: 0 })).toBe(true);
    }
  });

  test("a holder marked in the sport, or not marked, is judged by his name alone", () => {
    expect(decide([{ ...holder("a", "Corwin Ashbell"), outsideSport: false }]).kind).toBe("adopt");
    expect(decide([{ ...holder("a", "Tobias Fennimore"), outsideSport: false }])).toMatchObject({
      kind: "ask",
      draft: { reason: "nameTie", sourceId: { slot: NHL_COACH_SLOT, value: "5001" } },
    });
  });

  test("two holders are a nameTie even when one is outside hockey", () => {
    const out = decide([holder("b", "Corwin Ashbell"), { ...holder("a", "Corwin Ashbell"), outsideSport: true }]);
    expect(out).toMatchObject({ kind: "ask", draft: { reason: "nameTie", targetId: "a", otherPlayerIds: ["b"] } });
  });

  test("no player id on the record, or nobody holding it, leaves the coach to the ordinary rules", () => {
    expect(decide([holder("a", "Corwin Ashbell")], coach({ nhlPlayerId: null }))).toEqual({ kind: "none" });
    expect(decide([])).toEqual({ kind: "none" });
  });

  test("a birth date that is not a real date is not carried", () => {
    const out = decide([holder("a", "Tobias Fennimore")], coach({ birthDate: "1970-13-45" }));
    expect(out.kind === "ask" && out.draft.mlbBirthDate).toBeFalsy();
  });

  test("the slot names", () => {
    expect([NHL_PLAYER_SLOT, NHL_COACH_SLOT]).toEqual(["nhlPlayerId", "nhlCoachId"]);
  });
});
