/**
 * NEO-738 — a managing stint counts exactly like a playing one in every pure
 * career rule (Jason, 2026-12-05: "They should be treated the same as
 * player"). The database-backed rules are in
 * `convex/managerStintsCountRules.test.ts`.
 */

import { describe, expect, it } from "vitest";
import { careerSpan, spanCoversCardYear } from "./career-span";
import { rankCareerTeams } from "./player-description";
import { pickDefaultTeamYear } from "./team-tenure";

const NOW = 2026;
type Stint = { teamId: string; fromYear?: number; toYear?: number; role?: "manager" };

const playing: Stint[] = [{ teamId: "padres", fromYear: 1990, toYear: 1999 }];
const manager: Stint = { teamId: "mets", fromYear: 2020, toYear: 2026, role: "manager" };
const withManager: Stint[] = [...playing, manager];

describe("a manager stint counts in every pure career rule", () => {
  it("the spine label's default team is the longest tenure, managing years included", () => {
    expect(pickDefaultTeamYear(playing, NOW)?.teamId).toBe("padres");
    // Padres 1990-1999 (9 years) still beats Mets 2020-2026 (6 years)...
    expect(pickDefaultTeamYear(withManager, NOW)?.teamId).toBe("padres");
    // ...until the managing stint is the longer one.
    const longManager: Stint = { teamId: "mets", fromYear: 2000, toYear: 2026, role: "manager" };
    expect(pickDefaultTeamYear([...playing, longManager], NOW)?.teamId).toBe("mets");
  });

  it("a career of only managing stints still has a default team", () => {
    expect(pickDefaultTeamYear([manager], NOW)?.teamId).toBe("mets");
  });

  it("the ranked career a candidate's description reads lists the managed team", () => {
    expect(rankCareerTeams(playing, NOW).map((team) => team.teamId)).toEqual(["padres"]);
    expect(rankCareerTeams(withManager, NOW).map((team) => team.teamId).sort()).toEqual(["mets", "padres"]);
    expect(rankCareerTeams([manager], NOW).map((team) => team.teamId)).toEqual(["mets"]);
  });

  it("the career span the card-year narrowing reads reaches the managing years", () => {
    expect(careerSpan(playing, NOW)).toEqual({ fromYear: 1990, toYear: 1999 });
    const span = careerSpan(withManager, NOW);
    expect(span).toEqual({ fromYear: 1990, toYear: 2026 });
    expect(spanCoversCardYear(span, 2024)).toBe(true);
    expect(spanCoversCardYear(careerSpan(playing, NOW), 2024)).toBe(false);
  });
});
