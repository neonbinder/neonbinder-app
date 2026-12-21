/**
 * NEO-335 — the pure per-player team suggestion, tier by tier. The database
 * test (../cardChecklist.teamSuggestionsForPreview.test.ts) proves the WIRING
 * (which cards are read, the admin gate, the caps); this file pins the
 * DECISIONS so a rewording of one tier cannot quietly change what the others
 * mean.
 *
 * Replaces NEO-279's planner tests: the set-wide "Fill teams" plan was retired
 * with NEO-335 and only the tiers survive.
 */

import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  careerTeamVerdict,
  idSetKey,
  stintCoversWindow,
  suggestTeamsForPlayer,
  teamPreferenceRank,
  type SuggestionCard,
  type SuggestionPlayer,
  type TeamPreferenceRank,
} from "./teamFill";

const NODE = "node_insert" as Id<"selectorOptions">;
const PARENT = "node_parent" as Id<"selectorOptions">;
const BASE = "node_base" as Id<"selectorOptions">;
const OTHER = "node_other_insert" as Id<"selectorOptions">;
const P1 = "player_1" as Id<"players">;
const P2 = "player_2" as Id<"players">;
const T1 = "team_1" as Id<"teams">;
const T2 = "team_2" as Id<"teams">;
const T3 = "team_3" as Id<"teams">;

const CURRENT_YEAR = 2026;

function card(
  selectorOptionId: Id<"selectorOptions">,
  playerIds: Array<Id<"players">>,
  teamOnCardIds?: Array<Id<"teams">>,
): SuggestionCard {
  return { selectorOptionId, playerIds, ...(teamOnCardIds ? { teamOnCardIds } : {}) };
}

type Input = Parameters<typeof suggestTeamsForPlayer>[0];

function suggest(overrides: Partial<Input> = {}) {
  return suggestTeamsForPlayer({
    playerId: P1,
    player: undefined,
    cards: [],
    nodeId: NODE,
    parallelOfNodeId: null,
    baseNodeId: null,
    year: undefined,
    currentYear: CURRENT_YEAR,
    maxCandidates: 6,
    ...overrides,
  });
}

const career = (...stints: Array<[Id<"teams">, number, number?]>): SuggestionPlayer => ({
  teamYears: stints.map(([teamId, fromYear, toYear]) => ({
    teamId,
    fromYear,
    ...(toYear !== undefined ? { toYear } : {}),
  })),
});

describe("idSetKey", () => {
  test("order- and duplicate-insensitive", () => {
    expect(idSetKey(["b", "a", "b"])).toBe(idSetKey(["a", "b"]));
    expect(idSetKey([])).toBe("");
  });
});

describe("suggestTeamsForPlayer — nothing to go on", () => {
  test("no cards, no player row → no answer, no candidates", () => {
    expect(suggest()).toEqual({ answer: null, candidates: [] });
  });

  test("a player with no stints and no year → no answer, no candidates", () => {
    expect(suggest({ player: { teamYears: [] } })).toEqual({ answer: null, candidates: [] });
  });
});

describe("suggestTeamsForPlayer — sameNode", () => {
  test("one team set on the player's solo cards under the node is the answer", () => {
    const result = suggest({
      cards: [card(NODE, [P1], [T1]), card(NODE, [P1], [T1])],
      // A career that would say something else is outranked by the set itself.
      player: career([T2, 2000]),
    });
    expect(result).toEqual({ answer: { tier: "sameNode", teamIds: [T1] }, candidates: [] });
  });

  test("a combo card is not a solo card's evidence", () => {
    const result = suggest({ cards: [card(NODE, [P1, P2], [T1])] });
    expect(result.answer).toBeNull();
  });

  test("a dual-auto of one player twice is still a solo card", () => {
    const result = suggest({ cards: [card(NODE, [P1, P1], [T1])] });
    expect(result.answer).toEqual({ tier: "sameNode", teamIds: [T1] });
  });

  test("a teamless card is no evidence", () => {
    const result = suggest({
      year: 1990,
      cards: [card(NODE, [P1], [])],
      player: career([T2, 1990]),
    });
    expect(result.answer).toEqual({ tier: "oneTeamInWindow", teamIds: [T2] });
  });

  test("two different team sets STOP the search: candidates, never a pick", () => {
    const result = suggest({
      cards: [card(NODE, [P1], [T1]), card(NODE, [P1], [T2])],
      // A one-team window would answer — it must not outvote two printed cards.
      year: 1990,
      player: career([T3, 1990]),
    });
    expect(result.answer).toBeNull();
    expect(new Set(result.candidates)).toEqual(new Set([T1, T2]));
  });

  test("another insert's cards are never evidence", () => {
    const result = suggest({ cards: [card(OTHER, [P1], [T1])] });
    expect(result).toEqual({ answer: null, candidates: [] });
  });
});

describe("suggestTeamsForPlayer — parallelOf and baseSet", () => {
  test("a parallel reads the node it copies", () => {
    const result = suggest({
      parallelOfNodeId: PARENT,
      cards: [card(PARENT, [P1], [T2])],
    });
    expect(result.answer).toEqual({ tier: "parallelOf", teamIds: [T2] });
  });

  test("sameNode outranks parallelOf", () => {
    const result = suggest({
      parallelOfNodeId: PARENT,
      cards: [card(NODE, [P1], [T1]), card(PARENT, [P1], [T2])],
    });
    expect(result.answer?.tier).toBe("sameNode");
  });

  test("the base set answers when the node has nothing", () => {
    const result = suggest({ baseNodeId: BASE, cards: [card(BASE, [P1], [T3])] });
    expect(result.answer).toEqual({ tier: "baseSet", teamIds: [T3] });
  });

  test("the base set is skipped when the node IS the base", () => {
    const result = suggest({
      nodeId: BASE,
      baseNodeId: BASE,
      cards: [card(BASE, [P1], [T1]), card(BASE, [P1], [T2])],
    });
    // sameNode saw the disagreement; baseSet is not consulted a second time.
    expect(result.answer).toBeNull();
    expect(new Set(result.candidates)).toEqual(new Set([T1, T2]));
  });

  test("an ambiguous base stops before the career tiers", () => {
    const result = suggest({
      baseNodeId: BASE,
      cards: [card(BASE, [P1], [T1]), card(BASE, [P1], [T2])],
      player: career([T1, 1990]),
    });
    expect(result.answer).toBeNull();
  });

  test("a multi-team set on one card is one answer, kept whole", () => {
    const result = suggest({ cards: [card(NODE, [P1], [T1, T2]), card(NODE, [P1], [T2, T1])] });
    expect(result.answer?.tier).toBe("sameNode");
    expect(new Set(result.answer?.teamIds)).toEqual(new Set([T1, T2]));
  });
});

// NEO-335 Phase 2 (C2) — REWRITTEN. Phase 1 had two career tiers: a year-blind
// "one-team career" (oneTeamCareer) and "one stint in the set year"
// (oneStintInYear). Jason replaced both with ONE window rule: exactly one team
// covering [setYear - 1, setYear]. The year-blind shortcut pre-filled a pro
// team on a college-uniform draft card, and a retired legend's one team on a
// modern insert; both now come back unselected.
describe("suggestTeamsForPlayer — career window", () => {
  test("exactly one team in the window answers", () => {
    const result = suggest({ year: 1985, player: career([T1, 1975, 1982], [T2, 1983, 1990]) });
    expect(result).toEqual({ answer: { tier: "oneTeamInWindow", teamIds: [T2] }, candidates: [] });
  });

  test("zero teams in the window (a retired legend) → no pre-fill, whole career, longest stint first", () => {
    const result = suggest({
      year: 2026,
      player: career([T1, 1914, 1919], [T2, 1920, 1934], [T3, 1935, 1935]),
    });
    expect(result.answer).toBeNull();
    expect(result.candidates).toEqual([T2, T1, T3]);
  });

  test("a legend with ONE career team and no set league gets no pre-fill", () => {
    const result = suggest({ year: 2026, player: career([T1, 1962, 1975], [T1, 1977, 1980]) });
    expect(result).toEqual({ answer: null, candidates: [T1] });
  });

  test("no set year → no window, no pre-fill, the career as candidates", () => {
    const result = suggest({ player: career([T1, 1962, 1975]) });
    expect(result).toEqual({ answer: null, candidates: [T1] });
  });

  test("two teams in the window (a trade) → no pre-fill, both as candidates", () => {
    const result = suggest({
      year: 1990,
      player: career([T1, 1985, 1990], [T2, 1990, 1993], [T3, 1994, 1996]),
    });
    expect(result.answer).toBeNull();
    expect(result.candidates).toEqual([T1, T2]);
  });

  test("setYear-1 edge: a stint that ENDED the year before the set still covers it (offseason trade is a tie)", () => {
    // 2026 Series 1 shows the 2025 team; the new team signed for 2026.
    const result = suggest({ year: 2026, player: career([T1, 2019, 2025], [T2, 2026]) });
    expect(result.answer).toBeNull();
    expect(new Set(result.candidates)).toEqual(new Set([T1, T2]));
  });

  test("setYear-1 edge: a stint that ended two years before is outside the window", () => {
    const result = suggest({ year: 2026, player: career([T1, 2019, 2024], [T2, 2025]) });
    expect(result.answer).toEqual({ tier: "oneTeamInWindow", teamIds: [T2] });
  });

  test("a stint starting AFTER the set year never covers it (a card shows the past, never the future)", () => {
    const result = suggest({ year: 2020, player: career([T1, 2015, 2020], [T2, 2021]) });
    expect(result.answer).toEqual({ tier: "oneTeamInWindow", teamIds: [T1] });
  });

  test("an open stint is a current team, even for a set dated past this year", () => {
    const result = suggest({ year: CURRENT_YEAR + 1, player: career([T1, 2010, 2019], [T2, 2020]) });
    expect(result.answer).toEqual({ tier: "oneTeamInWindow", teamIds: [T2] });
  });

  test("candidates are capped", () => {
    const result = suggest({
      year: 2026,
      maxCandidates: 2,
      player: career([T1, 1960, 1961], [T2, 1962, 1963], [T3, 1964, 1965]),
    });
    expect(result.candidates).toHaveLength(2);
  });

  test("a one-team-window answer carries no candidates", () => {
    const result = suggest({ year: 1990, player: career([T1, 1990]) });
    expect(result.candidates).toEqual([]);
  });
});

/** Ranks by team, for `rankOf`. */
const ranked =
  (ranks: Partial<Record<string, TeamPreferenceRank>>) =>
  (teamId: string): TeamPreferenceRank =>
    ranks[teamId] ?? 2;

describe("suggestTeamsForPlayer — league preference (C2b) only breaks a window tie", () => {
  const T4 = "team_4" as Id<"teams">;

  test("same league beats same level beats other, as the ORDER of a tie that stays a tie", () => {
    // Two at rank 0 → still a tie: never a pick. Order: rank, then years.
    const result = suggest({
      year: 2000,
      player: career([T1, 1999, 2000], [T2, 1995, 2000], [T3, 1998, 2001], [T4, 2000, 2000]),
      rankOf: ranked({ [T1]: 1, [T2]: 0, [T3]: 0, [T4]: 2 }),
    });
    expect(result.answer).toBeNull();
    expect(result.candidates).toEqual([T2, T3, T1, T4]);
  });

  test("exactly one same-league team in a tie is the pre-fill; the rest stay offered", () => {
    const result = suggest({
      year: 2000,
      player: career([T1, 1999, 2000], [T2, 2000]),
      rankOf: ranked({ [T1]: 1, [T2]: 0 }),
    });
    expect(result).toEqual({
      answer: { tier: "preferredInWindow", teamIds: [T2] },
      candidates: [T1],
    });
  });

  test("same level breaks a tie when no team is in the set's own league", () => {
    const result = suggest({
      year: 2000,
      player: career([T1, 1999, 2000], [T2, 2000]),
      rankOf: ranked({ [T1]: 2, [T2]: 1 }),
    });
    expect(result.answer).toEqual({ tier: "preferredInWindow", teamIds: [T2] });
  });

  test("all 'other' is no preference: the tie stays unselected", () => {
    const result = suggest({
      year: 2000,
      player: career([T1, 1999, 2000], [T2, 2000]),
      rankOf: ranked({}),
    });
    expect(result.answer).toBeNull();
  });

  test("a college card in a pro set: a one-team window pre-fills the college team — preference never outvotes it", () => {
    const COLLEGE = T1;
    const PRO = T2;
    const result = suggest({
      year: 2021,
      player: career([COLLEGE, 2019, 2021], [PRO, 2023]),
      rankOf: ranked({ [PRO]: 0, [COLLEGE]: 2 }),
    });
    expect(result).toEqual({ answer: { tier: "oneTeamInWindow", teamIds: [COLLEGE] }, candidates: [] });
  });

  test("a college card in a pro set the draft year: the pro team is preferred, the college team stays offered", () => {
    const COLLEGE = T1;
    const PRO = T2;
    const result = suggest({
      year: 2023,
      player: career([COLLEGE, 2019, 2022], [PRO, 2023]),
      rankOf: ranked({ [PRO]: 0, [COLLEGE]: 2 }),
    });
    expect(result.answer).toEqual({ tier: "preferredInWindow", teamIds: [PRO] });
    expect(result.candidates).toEqual([COLLEGE]);
  });

  test("C8 prospect: the major-league org ranks above the affiliates he played for that year", () => {
    const ORG = T1;
    const AAA = T2;
    const AA = T3;
    const result = suggest({
      year: 2026,
      player: career([AA, 2024, 2025], [ORG, 2024], [AAA, 2025, 2026]),
      rankOf: ranked({ [ORG]: 0 }),
    });
    expect(result.answer).toEqual({ tier: "preferredInWindow", teamIds: [ORG] });
    // The affiliates are not hidden: longest stint first.
    expect(result.candidates).toEqual([AA, AAA]);
  });

  test("C8 legend: career unselected, preference first, then longest stint first", () => {
    const result = suggest({
      year: 2026,
      player: career([T1, 1950, 1951], [T2, 1952, 1965], [T3, 1966, 1970]),
      rankOf: ranked({ [T1]: 0, [T2]: 0 }),
    });
    expect(result.answer).toBeNull();
    expect(result.candidates).toEqual([T2, T1, T3]);
  });

  test("a stored tier is never re-ranked into a pick", () => {
    const result = suggest({
      year: 2000,
      cards: [card(NODE, [P1], [T1]), card(NODE, [P1], [T2])],
      player: career([T1, 2000], [T2, 2000]),
      rankOf: ranked({ [T1]: 0 }),
    });
    expect(result.answer).toBeNull();
  });
});

// Jason, NEO-335 Phase 2: a legend's career pre-fills only through the set's
// own league (rank 0). The window still comes first. Jason, 2026-12-21,
// NEO-922: it is ONE rank-0 team that pre-fills, whatever other teams the
// career holds: "A one-club NHL legend on an NHL set still gets his team filled
// in, whatever he did in the minors. Baseball players with minor-league years
// get it too." The other teams stay as unselected candidates.
describe("suggestTeamsForPlayer — legends (oneTeamCareerInLeague)", () => {
  const bench = career([T1, 1967, 1983]);

  test("Bench and the Reds on a set in the Reds' league → pre-filled", () => {
    const result = suggest({ year: 2026, player: bench, rankOf: ranked({ [T1]: 0 }) });
    expect(result).toEqual({
      answer: { tier: "oneTeamCareerInLeague", teamIds: [T1] },
      candidates: [],
    });
  });

  test("the same on a set with no year (no window at all) → pre-filled", () => {
    const result = suggest({ player: bench, rankOf: ranked({ [T1]: 0 }) });
    expect(result.answer?.tier).toBe("oneTeamCareerInLeague");
  });

  test("a set at the same level but another league (rank 1), e.g. a college set (rank 2) → no pre-fill", () => {
    expect(suggest({ year: 2026, player: bench, rankOf: ranked({ [T1]: 1 }) }).answer).toBeNull();
    expect(suggest({ year: 2026, player: bench, rankOf: ranked({ [T1]: 2 }) }).answer).toBeNull();
  });

  test("no set league (nothing ranked) → no pre-fill", () => {
    expect(suggest({ year: 2026, player: bench }).answer).toBeNull();
  });

  test("a multi-team legend with ONE team in the set's league pre-fills it (NEO-922)", () => {
    const result = suggest({
      year: 2026,
      player: career([T1, 1914, 1919], [T2, 1920, 1934]),
      rankOf: ranked({ [T1]: 0, [T2]: 1 }),
    });
    expect(result.answer).toEqual({ tier: "oneTeamCareerInLeague", teamIds: [T1] });
    expect(result.candidates).toEqual([T2]);
  });

  test("NHL + AHL + junior career on an NHL set: the NHL team pre-fills, the rest stay choices", () => {
    const NHL = T1;
    const AHL = T2;
    const JUNIOR = T3;
    const result = suggest({
      year: 2026,
      player: career([JUNIOR, 1988, 1990], [AHL, 1991, 1992], [NHL, 1992, 2005]),
      rankOf: ranked({ [NHL]: 0, [AHL]: 1, [JUNIOR]: 2 }),
    });
    expect(result.answer).toEqual({ tier: "oneTeamCareerInLeague", teamIds: [NHL] });
    // Rank, then longest stint first.
    expect(result.candidates).toEqual([AHL, JUNIOR]);
  });

  test("two teams in the set's league → no pre-fill, whole career unselected", () => {
    const result = suggest({
      year: 2026,
      player: career([T1, 1914, 1919], [T2, 1920, 1934], [T3, 1935, 1936]),
      rankOf: ranked({ [T1]: 0, [T2]: 0, [T3]: 1 }),
    });
    expect(result.answer).toBeNull();
    expect(result.candidates).toEqual([T2, T1, T3]);
  });

  test("no set league (nothing ranked) on a multi-team career → no pre-fill", () => {
    const result = suggest({ year: 2026, player: career([T1, 1990, 1995], [T2, 1996, 2005]) });
    expect(result.answer).toBeNull();
    expect(result.candidates).toEqual([T2, T1]);
  });

  test("several teams, set year BEFORE the in-league team's first stint → no pre-fill, whole career offered", () => {
    // Nothing covers 1980; the in-league team starts in 1990.
    const result = suggest({
      year: 1980,
      player: career([T1, 1990, 2000], [T2, 2001, 2003]),
      rankOf: ranked({ [T1]: 0, [T2]: 2 }),
    });
    expect(result.answer).toBeNull();
    expect(result.candidates).toEqual([T1, T2]);
  });

  test("several teams, set year AFTER the in-league team's first stint (retired) → pre-fills", () => {
    const result = suggest({
      year: 2010,
      player: career([T2, 1985, 1989], [T1, 1990, 2000]),
      rankOf: ranked({ [T1]: 0, [T2]: 2 }),
    });
    expect(result.answer).toEqual({ tier: "oneTeamCareerInLeague", teamIds: [T1] });
    expect(result.candidates).toEqual([T2]);
  });

  test("several teams, no set year → pre-fills", () => {
    const result = suggest({
      player: career([T1, 1990, 2000], [T2, 2001, 2003]),
      rankOf: ranked({ [T1]: 0, [T2]: 2 }),
    });
    expect(result.answer).toEqual({ tier: "oneTeamCareerInLeague", teamIds: [T1] });
  });

  test("several teams, the year before the in-league team started → no pre-fill", () => {
    const player = career([T1, 1990, 2000], [T2, 2005, 2008]);
    const rankOf = ranked({ [T1]: 0, [T2]: 2 });
    expect(suggest({ year: 1989, player, rankOf }).answer).toBeNull();
    // The first year itself is a window hit, not this rule.
    expect(suggest({ year: 1990, player, rankOf }).answer).toEqual({ tier: "oneTeamInWindow", teamIds: [T1] });
  });

  test("several teams, a gap year after the in-league team started → pre-fills, as a one-team career does", () => {
    const result = suggest({
      year: 1998,
      player: career([T1, 1990, 1995], [T2, 2001, 2010]),
      rankOf: ranked({ [T1]: 0, [T2]: 2 }),
    });
    expect(result.answer).toEqual({ tier: "oneTeamCareerInLeague", teamIds: [T1] });
    expect(result.candidates).toEqual([T2]);
  });

  test("a ONE-team career before its start is unchanged: still pre-fills", () => {
    const result = suggest({
      year: 1980,
      player: career([T1, 1990, 2000]),
      rankOf: ranked({ [T1]: 0 }),
    });
    expect(result).toEqual({
      answer: { tier: "oneTeamCareerInLeague", teamIds: [T1] },
      candidates: [],
    });
  });

  test("a window hit takes precedence over the legend rule", () => {
    // The in-league team is outside the window; the window's team answers.
    const result = suggest({
      year: 1990,
      player: career([T1, 1980, 1985], [T2, 1989, 1990]),
      rankOf: ranked({ [T1]: 0 }),
    });
    expect(result.answer).toEqual({ tier: "oneTeamInWindow", teamIds: [T2] });
  });
});

describe("careerTeamVerdict — keyed by anything (the browser keys by chip)", () => {
  test("string keys, years summed across stints with the same team", () => {
    const verdict = careerTeamVerdict({
      stints: [
        { key: "name:a", fromYear: 1990, toYear: 1991 },
        { key: "name:b", fromYear: 1992, toYear: 1996 },
        { key: "name:a", fromYear: 1997, toYear: 2001 },
      ],
      year: 2020,
      currentYear: CURRENT_YEAR,
    });
    // a: 2 + 5 = 7 years; b: 5.
    expect(verdict).toEqual({ answer: null, candidates: ["name:a", "name:b"] });
  });

  test("stintCoversWindow", () => {
    expect(stintCoversWindow({ fromYear: 2020, toYear: 2024 }, 2025)).toBe(true);
    expect(stintCoversWindow({ fromYear: 2020, toYear: 2023 }, 2025)).toBe(false);
    expect(stintCoversWindow({ fromYear: 2026 }, 2025)).toBe(false);
    expect(stintCoversWindow({ fromYear: 2000 }, 2025)).toBe(true);
  });
});

describe("teamPreferenceRank", () => {
  const set = { leagueIds: ["league_mlb"], levels: ["major"] };

  test("same league 0, same level 1, anything else 2", () => {
    expect(teamPreferenceRank({ leagueId: "league_mlb", leagueLevel: "major" }, set)).toBe(0);
    expect(teamPreferenceRank({ leagueId: "league_npb", leagueLevel: "major" }, set)).toBe(1);
    expect(teamPreferenceRank({ leagueId: "league_il", leagueLevel: "minor" }, set)).toBe(2);
    expect(teamPreferenceRank({ leagueId: "league_ncaa", leagueLevel: "college" }, set)).toBe(2);
  });

  test("no league on the team, no set league, or an unclassified set league → only an id can match", () => {
    expect(teamPreferenceRank({}, set)).toBe(2);
    expect(teamPreferenceRank({ leagueId: "league_mlb" }, null)).toBe(2);
    expect(
      teamPreferenceRank({ leagueId: "x", leagueLevel: "major" }, { leagueIds: ["y"], levels: [null] }),
    ).toBe(2);
    expect(teamPreferenceRank({ leagueId: "y" }, { leagueIds: ["y"], levels: [null] })).toBe(0);
    expect(teamPreferenceRank({ leagueId: "y" }, { leagueIds: [], levels: [] })).toBe(2);
  });

  test("NEO-569: any of the set's leagues — by id, then by any of their levels", () => {
    const multi = { leagueIds: ["league_mlb", "league_ncaa"], levels: ["major", "college"] };
    expect(teamPreferenceRank({ leagueId: "league_ncaa", leagueLevel: "college" }, multi)).toBe(0);
    expect(teamPreferenceRank({ leagueId: "league_mlb", leagueLevel: "major" }, multi)).toBe(0);
    expect(teamPreferenceRank({ leagueId: "league_npb", leagueLevel: "major" }, multi)).toBe(1);
    expect(teamPreferenceRank({ leagueId: "league_juco", leagueLevel: "college" }, multi)).toBe(1);
    expect(teamPreferenceRank({ leagueId: "league_il", leagueLevel: "minor" }, multi)).toBe(2);
  });
});

describe("careerTeamVerdict — NEO-569 undated stints", () => {
  type K = "wake" | "duke" | "mets";
  const rank = (inLeague: ReadonlyArray<K>) => (key: K): TeamPreferenceRank =>
    inLeague.includes(key) ? 0 : 2;

  test("one team, undated, in the set's leagues → it covers every year (pre-filled)", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      rankOf: rank(["wake"]),
      setHasLeagues: true,
    });
    expect(verdict.answer?.key).toBe("wake");
  });

  test("two undated teams in the set's leagues → both ignored", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }, { key: "duke" }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      rankOf: rank(["wake", "duke"]),
      setHasLeagues: true,
    });
    expect(verdict.answer).toBeNull();
    expect(verdict.candidates).toEqual([]);
  });

  test("the undated team is the one in scope, a dated team outside the leagues beside it → the undated one counts", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }, { key: "mets", fromYear: 2030 }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      rankOf: rank(["wake"]),
      setHasLeagues: true,
    });
    expect(verdict.answer?.key).toBe("wake");
  });

  test("the one team in scope also has a dated stint → its undated stint is ignored", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }, { key: "wake", fromYear: 2020, toYear: 2021 }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      rankOf: rank(["wake"]),
      setHasLeagues: true,
    });
    // Out of window: only the legend rule could pick it, from the dated stint.
    expect(verdict.answer?.key).toBe("wake");
    const inWindow = careerTeamVerdict<K>({
      stints: [{ key: "wake" }, { key: "wake", fromYear: 2020, toYear: 2021 }, { key: "duke", fromYear: 2025 }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      rankOf: rank(["wake", "duke"]),
      setHasLeagues: true,
    });
    expect(inWindow.answer?.key).toBe("duke");
  });

  test("an undated out-of-league stint beside a dated in-league one is ignored, the in-league team still pre-fills (NEO-922)", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [
        { key: "wake", fromYear: 1990, toYear: 2000 },
        { key: "mets" },
      ],
      year: 2026,
      currentYear: CURRENT_YEAR,
      rankOf: rank(["wake"]),
      setHasLeagues: true,
    });
    expect(verdict).toEqual({
      answer: { tier: "oneTeamCareerInLeague", key: "wake" },
      candidates: [],
    });
  });

  test("an undated in-league stint beside dated others: the window rule answers with a year, this one without (NEO-922)", () => {
    const base = {
      stints: [{ key: "duke" }, { key: "wake", fromYear: 1990, toYear: 2000 }] satisfies { key: K; fromYear?: number; toYear?: number }[],
      currentYear: CURRENT_YEAR,
      rankOf: rank(["duke"]),
      setHasLeagues: true,
    };
    expect(careerTeamVerdict<K>({ ...base, year: 2026 }).answer).toEqual({ tier: "oneTeamInWindow", key: "duke" });
    expect(careerTeamVerdict<K>(base).answer).toEqual({ tier: "oneTeamCareerInLeague", key: "duke" });
  });

  test("an undated team outside the set's leagues never decides the card", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      rankOf: rank([]),
      setHasLeagues: true,
    });
    expect(verdict.answer).toBeNull();
    expect(verdict.candidates).toEqual([]);
  });

  test("a set with no league: the one team of the whole career, undated, covers every year", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      setHasLeagues: false,
    });
    expect(verdict.answer?.key).toBe("wake");
  });

  test("a set with no league and two career teams: the undated one is ignored", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }, { key: "mets", fromYear: 2025 }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      setHasLeagues: false,
    });
    expect(verdict.answer?.key).toBe("mets");
    expect(verdict.candidates).not.toContain("wake");
  });
});

describe("careerTeamVerdict — NEO-569 undated stints, adversarial", () => {
  type K = "wake" | "duke" | "mets";
  const rank = (inLeague: ReadonlyArray<K>) => (key: K): TeamPreferenceRank =>
    inLeague.includes(key) ? 0 : 2;

  test("one undated team in scope, a dated out-of-scope team in the window: the in-scope team wins on preference", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }, { key: "mets", fromYear: 2025 }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      rankOf: rank(["wake"]),
      setHasLeagues: true,
    });
    expect(verdict.answer?.key).toBe("wake");
  });

  test("two teams in scope, one dated one undated: the undated one is ignored", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }, { key: "duke", fromYear: 2025 }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      rankOf: rank(["wake", "duke"]),
      setHasLeagues: true,
    });
    expect(verdict.answer?.key).toBe("duke");
    expect(verdict.candidates).not.toContain("wake");
  });

  test("setHasLeagues true with no rankOf: nothing is in scope, so an undated stint is ignored", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      setHasLeagues: true,
    });
    expect(verdict.answer).toBeNull();
    expect(verdict.candidates).toEqual([]);
  });

  test("two undated stints of the one in-scope team still cover every year (no dated stint)", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }, { key: "wake" }],
      year: 1990,
      currentYear: CURRENT_YEAR,
      rankOf: rank(["wake"]),
      setHasLeagues: true,
    });
    expect(verdict.answer?.key).toBe("wake");
  });

  test("an undated team ranked 1 (same level, not the set's league) is not in scope", () => {
    const verdict = careerTeamVerdict<K>({
      stints: [{ key: "wake" }],
      year: 2025,
      currentYear: CURRENT_YEAR,
      rankOf: () => 1,
      setHasLeagues: true,
    });
    expect(verdict.answer).toBeNull();
  });
});
