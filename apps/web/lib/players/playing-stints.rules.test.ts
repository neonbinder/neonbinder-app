/**
 * NEO-678 — the pure playing-career rules ignore a managing stint.
 *
 * Each case compares a career with one playing stint to the same career plus a
 * manager stint that would change the answer if it counted. The database-backed
 * rules are in `convex/playingStintsRules.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { careerSpan, spanCoversCardYear } from "./career-span";
import { rankCareerTeams } from "./player-description";
import { pickDefaultTeamYear, playingStints } from "./team-tenure";

const NOW = 2026;
type Stint = { teamId: string; fromYear?: number; toYear?: number; role?: "manager" };

const playing: Stint[] = [{ teamId: "padres", fromYear: 1990, toYear: 1999 }];
const manager: Stint = { teamId: "mets", fromYear: 2020, toYear: 2026, role: "manager" };
const withManager: Stint[] = [...playing, manager];

describe("playingStints", () => {
  it("keeps a stint with no role and drops a manager stint", () => {
    expect(playingStints(withManager)).toEqual(playing);
  });

  it("is an empty list for no career, and for a career of only managing stints", () => {
    expect(playingStints(undefined)).toEqual([]);
    expect(playingStints([manager])).toEqual([]);
  });

  it("returns a new array and leaves its input alone", () => {
    const input = [...withManager];
    const out = playingStints(input);
    expect(out).not.toBe(input);
    expect(input).toEqual(withManager);
  });

  it("keeps the caller's own stint type", () => {
    const [only] = playingStints([{ teamId: "x", fromYear: 1, extra: true }]);
    expect(only.extra).toBe(true);
  });
});

describe("a manager stint changes no pure playing rule", () => {
  it("the spine label's default team", () => {
    const alone = pickDefaultTeamYear(playing, NOW);
    expect(alone?.teamId).toBe("padres");
    // The manager stint is the longest and most recent: it would win unfiltered.
    expect(pickDefaultTeamYear(withManager, NOW)).toEqual(alone);
    expect(pickDefaultTeamYear([manager], NOW)).toBeNull();
  });

  it("the ranked career a candidate's description reads", () => {
    const alone = rankCareerTeams(playing, NOW);
    expect(alone.map((team) => team.teamId)).toEqual(["padres"]);
    expect(rankCareerTeams(withManager, NOW)).toEqual(alone);
    expect(rankCareerTeams([manager], NOW)).toEqual([]);
  });

  it("the career span the card-year narrowing reads", () => {
    const alone = careerSpan(playingStints(playing), NOW);
    expect(alone).toEqual({ fromYear: 1990, toYear: 1999 });
    expect(careerSpan(playingStints(withManager), NOW)).toEqual(alone);
    // A 2024 card is outside the playing span, with or without the manager stint.
    expect(spanCoversCardYear(careerSpan(playingStints(withManager), NOW), 2024)).toBe(false);
  });
});
