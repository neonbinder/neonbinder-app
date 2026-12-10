/**
 * NEO-771 (S4): NFL head coaches from games.csv (D17, D18), driven by the
 * synthetic games fixture: an interim swap, postseason games, an unplayed
 * future game naming a projected coach, and a coach whose name is a player's.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { isStorableSuggestion } from "../mlbSyncSuggestion";
import { getGames } from "../../adapters/nflverse";
import {
  coachTeamSeasons,
  decideCoachIdentity,
  isPlayedGame,
  planCoachStint,
  type CoachTeamSeason,
} from "./coaches";

const fixture = (name: string): string =>
  fs.readFileSync(path.join(__dirname, "__fixtures__", name), "utf8");

async function games() {
  const r = await getGames({ fetch: (async () => new Response(fixture("games.csv"))) as typeof fetch });
  if (!r.ok) throw new Error(r.error);
  return r.data.rows;
}

const p = (s: string) => s as Id<"players">;
const t = (s: string) => s as Id<"teams">;
const find = (entries: CoachTeamSeason[], coach: string, team: string, season: number) =>
  entries.find((e) => e.coach === coach && e.team === team && e.season === season);

describe("coachTeamSeasons", () => {
  test("interim swap: both ARI 2025 coaches get the team-season, split at weeks 5 and 6", async () => {
    const { entries } = coachTeamSeasons(await games());
    expect(find(entries, "Barnaby Thistlewood", "ARI", 2025)).toEqual({
      coach: "Barnaby Thistlewood",
      team: "ARI",
      season: 2025,
      firstWeek: 1,
      lastWeek: 5,
      games: 3,
    });
    expect(find(entries, "Cornelius Ashgrove", "ARI", 2025)).toMatchObject({ firstWeek: 6 });
  });

  test("postseason games count, every type: the interim coach's last week is the Super Bowl", async () => {
    const { entries } = coachTeamSeasons(await games());
    expect(find(entries, "Cornelius Ashgrove", "ARI", 2025)).toMatchObject({ lastWeek: 22, games: 5 });
    // BAL's coach appears in a REG game and the WC game.
    expect(find(entries, "Hollis Tumbleweed", "BAL", 2025)).toMatchObject({ firstWeek: 6, lastWeek: 19, games: 2 });
  });

  test("an unplayed future game counts for nothing: the projected coach gets no season, nobody's last week moves", async () => {
    const all = await games();
    expect(all.filter((g) => !isPlayedGame(g)).map((g) => g.gameId)).toEqual([
      "2026_14_ARI_ATL",
      "2026_14_BAL_LV",
    ]);
    const { entries, gamesRead } = coachTeamSeasons(all);
    expect(gamesRead).toBe(10);
    expect(entries.some((e) => e.coach === "Ottoline Brightwater")).toBe(false);
    expect(find(entries, "Cornelius Ashgrove", "ARI", 2026)).toMatchObject({ firstWeek: 1, lastWeek: 1, games: 1 });
    expect(find(entries, "Hollis Tumbleweed", "BAL", 2026)).toMatchObject({ lastWeek: 13 });
    expect(entries.some((e) => e.team === "LV" && e.season === 2026)).toBe(false);
  });

  test("a coach is read from whichever column his team is in; one entry per coach, team and season", async () => {
    const { entries } = coachTeamSeasons(await games());
    const keys = entries.map((e) => `${e.season}|${e.team}|${e.coach}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(find(entries, "Barnaby Thistlewood", "ARI", 2025)?.games).toBe(3);
  });

  test("the season option limits the read; a blank or unusable coach on a played game is skipped and counted", async () => {
    const all = await games();
    const only2026 = coachTeamSeasons(all, { season: 2026 });
    expect(only2026.gamesRead).toBe(2);
    expect(new Set(only2026.entries.map((e) => e.season))).toEqual(new Set([2026]));
    const [g] = all;
    const odd = coachTeamSeasons([{ ...g, homeCoach: undefined, awayCoach: " Padded" }]);
    expect(odd).toEqual({ entries: [], gamesRead: 1, skipped: 2 });
  });
});

describe("decideCoachIdentity (D18)", () => {
  const entry: CoachTeamSeason = {
    coach: "Hollis Tumbleweed",
    team: "BAL",
    season: 2025,
    firstWeek: 6,
    lastWeek: 19,
    games: 2,
  };

  test("the slot holds the string: that one person", () => {
    expect(decideCoachIdentity(entry, { slotHolders: [p("coach")], nameCandidates: [p("player")] })).toEqual({
      kind: "linked",
      playerId: "coach",
    });
  });

  test("coach/player name collision: a lone name candidate is a question, never a link", () => {
    const out = decideCoachIdentity(entry, { slotHolders: [], nameCandidates: [p("hollis-lb")] }, t("bal"));
    expect(out).toEqual({
      kind: "ask",
      draft: {
        kind: "playerIdentity",
        targetId: "hollis-lb",
        season: 2025,
        reason: "nameTie",
        mlbName: "Hollis Tumbleweed",
        otherPlayerIds: [],
        rosterTeamId: "bal",
        source: "manager",
        syncSource: "nflverse",
        sourceId: { slot: "nflverseCoach", value: "Hollis Tumbleweed" },
        weeks: { first: 6, last: 19 },
      },
    });
    if (out.kind === "ask") expect(isStorableSuggestion({ ...out.draft, updatedAt: 0 })).toBe(true);
  });

  test("several name candidates: one question listing them all", () => {
    const out = decideCoachIdentity(entry, { slotHolders: [], nameCandidates: [p("b"), p("a")] });
    expect(out).toMatchObject({ kind: "ask", draft: { targetId: "a", otherPlayerIds: ["b"], reason: "nameTie" } });
  });

  test("the lone candidate already holds another coach key: holdsOtherId", () => {
    const out = decideCoachIdentity(entry, {
      slotHolders: [],
      nameCandidates: [p("a")],
      holdsOtherCoachKey: new Set([p("a")]),
    });
    expect(out).toMatchObject({ kind: "ask", draft: { reason: "holdsOtherId" } });
  });

  test("two people hold the slot value: idHeldTwice between them, whatever the name says", () => {
    const out = decideCoachIdentity(entry, { slotHolders: [p("y"), p("x")], nameCandidates: [p("z")] });
    expect(out).toMatchObject({ kind: "ask", draft: { reason: "idHeldTwice", targetId: "x", otherPlayerIds: ["y"] } });
  });

  test("no holder and no name candidate: create", () => {
    expect(decideCoachIdentity(entry, { slotHolders: [], nameCandidates: [] })).toEqual({ kind: "create" });
  });
});

describe("planCoachStint (D17)", () => {
  test("a {S,S} manager stint, extended only from a manager stint, never from a playing one", () => {
    const BAL = t("bal");
    expect(planCoachStint([], BAL, 2025)).toEqual({
      kind: "new",
      stint: { teamId: BAL, fromYear: 2025, toYear: 2025, role: "manager" },
    });
    expect(planCoachStint([{ teamId: BAL, fromYear: 2020, toYear: 2024 }], BAL, 2025).kind).toBe("new");
    expect(planCoachStint([{ teamId: BAL, fromYear: 2024, toYear: 2024, role: "manager" }], BAL, 2025)).toEqual({
      kind: "extend",
      index: 0,
      toYear: 2025,
    });
  });
});
