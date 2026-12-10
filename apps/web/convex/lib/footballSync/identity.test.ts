/**
 * NEO-771 (S4): football roster identity (D5) over the synthetic roster
 * fixture: production's link plan and identity questions, keyed by the gsis
 * slot and stamped with the source.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { isStorableSuggestion } from "../mlbSyncSuggestion";
import { getSeasonRoster } from "../../adapters/nflverse";
import type { NflverseRosterRow } from "./apiTypes";
import {
  nflIdentityDrafts,
  planNflPlayerLinks,
  type NflIncomingPerson,
  type RosterLinkResult,
} from "./identity";

const fixture = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8");

async function rosterRows(season: number) {
  const r = await getSeasonRoster(season, {
    fetch: (async () => new Response(fixture(`roster_${season}.csv`))) as typeof fetch,
  });
  if (!r.ok) throw new Error(r.error);
  return r.data.rows;
}

const S = 2026;
const p = (s: string) => s as Id<"players">;
const incoming = (rows: ReadonlyArray<NflverseRosterRow>): Map<string, NflIncomingPerson> =>
  new Map(
    rows.map((r) => [
      r.gsisId,
      {
        sourceId: { slot: "gsisId", value: r.gsisId },
        mlbName: r.fullName,
        ...(r.birthDate ? { mlbBirthDate: r.birthDate } : {}),
      },
    ]),
  );

describe("planNflPlayerLinks", () => {
  test("a person the loader found by his gsis slot is his own player: not a new target, never blocked by a standing tie", () => {
    const plan = planNflPlayerLinks(
      [
        { key: "00-0090001", playerId: p("dex"), status: "would-adopt", matchedBy: "gsisId" },
        { key: "00-0090008", playerId: p("per"), status: "would-adopt", matchedBy: "name" },
      ],
      new Set(),
      new Set(["dex", "per"]),
    );
    expect(plan.targets).toEqual([{ key: "00-0090008", id: "per" }]);
    expect(plan.send).toEqual([{ key: "00-0090001", id: "dex", how: "adopt" }]);
  });

  test("no espn_id: the person still links by his gsis id, and nothing reads a blank id", async () => {
    const orville = (await rosterRows(S)).find((r) => r.gsisId === "00-0090003");
    expect(orville?.espnId).toBeUndefined();
    const plan = planNflPlayerLinks([
      { key: "00-0090003", playerId: p("orv"), status: "adopted", matchedBy: "gsisId" },
    ]);
    expect(plan.send).toEqual([{ key: "00-0090003", id: "orv", how: "adopt" }]);
    expect(plan.targets).toEqual([]);
  });

  test("same display name, two people: both aiming at one NB player means neither is sent", async () => {
    const twins = (await rosterRows(S)).filter((r) => r.fullName === "Rupert Glimmerstone");
    expect(twins.map((r) => r.gsisId)).toEqual(["00-0090005", "00-0090006"]);
    const results: RosterLinkResult[] = twins.map((r) => ({
      key: r.gsisId,
      playerId: p("rupert"),
      status: "would-adopt",
      matchedBy: "name",
    }));
    const plan = planNflPlayerLinks(results);
    expect(plan.send).toEqual([]);
    expect(plan.shared).toEqual([["rupert", ["00-0090005", "00-0090006"]]]);

    const drafts = nflIdentityDrafts(plan, incoming(twins), S);
    expect(drafts).toEqual([
      {
        kind: "playerIdentity",
        targetId: "rupert",
        season: S,
        reason: "nameTie",
        mlbName: "Rupert Glimmerstone",
        mlbBirthDate: "1996-07-02",
        otherPlayerIds: [],
        syncSource: "nflverse",
        sourceId: { slot: "gsisId", value: "00-0090005" },
      },
      {
        kind: "playerIdentity",
        targetId: "rupert",
        season: S,
        reason: "nameTie",
        mlbName: "Rupert Glimmerstone",
        mlbBirthDate: "2001-11-19",
        otherPlayerIds: [],
        syncSource: "nflverse",
        sourceId: { slot: "gsisId", value: "00-0090006" },
      },
    ]);
    for (const d of drafts) expect(isStorableSuggestion({ ...d, updatedAt: 0 })).toBe(true);
  });
});

describe("nflIdentityDrafts: production's reasons, keyed by the slot", () => {
  const rows: NflverseRosterRow[] = [
    { season: S, team: "LA", status: "ACT", fullName: "Rupert Glimmerstone", gsisId: "00-0090006", birthDate: "2001-11-19" },
  ];
  const plan = (candidates: Id<"players">[]) => ({
    send: [],
    shared: [],
    noMatch: [],
    ambiguous: [{ key: "00-0090006", candidates }],
    targets: [],
  });

  test("several candidates: a nameTie anchored on the lowest id, the rest ride along; never an mlbamId", () => {
    const [d] = nflIdentityDrafts(plan([p("b"), p("a")]), incoming(rows), S);
    expect(d).toMatchObject({ kind: "playerIdentity", targetId: "a", otherPlayerIds: ["b"], reason: "nameTie" });
    expect(d).not.toHaveProperty("mlbamId");
  });

  test("two players hold the gsis id: idHeldTwice between the holders", () => {
    const [d] = nflIdentityDrafts(plan([p("c")]), incoming(rows), S, {
      holders: new Map([["00-0090006", [p("h2"), p("h1")]]]),
    });
    expect(d).toMatchObject({ reason: "idHeldTwice", targetId: "h1", otherPlayerIds: ["h2"] });
  });

  test("the lone candidate holds a different gsis id: holdsOtherId", () => {
    const [d] = nflIdentityDrafts(plan([p("a")]), incoming(rows), S, {
      holdsOtherId: new Map([["00-0090006", new Set([p("a")])]]),
    });
    expect(d).toMatchObject({ reason: "holdsOtherId", sourceId: { slot: "gsisId", value: "00-0090006" } });
  });

  test("one holder whose birth year contradicts: a playerBirthDate question on him, stamped nflverse", () => {
    const drafts = nflIdentityDrafts(plan([p("a")]), incoming(rows), S, {
      holders: new Map([["00-0090006", [p("h")]]]),
      holderBirthYearContradicts: new Set(["00-0090006"]),
    });
    expect(drafts).toEqual([
      { kind: "playerBirthDate", targetId: "h", season: S, mlbBirthDate: "2001-11-19", syncSource: "nflverse" },
    ]);
  });
});
