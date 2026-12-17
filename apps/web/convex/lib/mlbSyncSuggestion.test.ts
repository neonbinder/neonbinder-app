import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  MAX_IDENTITY_CANDIDATES,
  MLB_SYNC_ERROR_MAX,
  PLAYER_SUGGESTION_KINDS,
  TEAM_SUGGESTION_KINDS,
  capIdentityCandidates,
  isStorableSuggestion,
  managesTeamInSeason,
  mlbIdentityId,
  overlappingPlayingStints,
  roleOfSource,
  suggestionStillHolds,
  truncateSyncError,
  type LivePlayerForSuggestion,
  type LiveTeamForSuggestion,
  type MlbSyncSuggestion,
} from "./mlbSyncSuggestion";
import { normalizeEntityName } from "../../lib/entities/normalize-name";

// Invented names and ids only (NEO-677 L1: nothing from the live API).
const teamA = "teamA" as Id<"teams">;
const teamB = "teamB" as Id<"teams">;
const player1 = "player1" as Id<"players">;
const player2 = "player2" as Id<"players">;
const player3 = "player3" as Id<"players">;
const common = { season: 2026, updatedAt: 1 };

const team = (over: Partial<LiveTeamForSuggestion> = {}): LiveTeamForSuggestion => ({
  nameNormalized: normalizeEntityName("Harbor City Gulls"),
  ...over,
});
const player = (over: Partial<LivePlayerForSuggestion> = {}): LivePlayerForSuggestion => ({
  nameNormalized: normalizeEntityName("Zed Quillfeather"),
  ...over,
});

describe("kind lists", () => {
  test("team and player kinds partition the union", () => {
    expect([...TEAM_SUGGESTION_KINDS, ...PLAYER_SUGGESTION_KINDS].sort()).toEqual(
      [
        "managerPlayingOverlap",
        "playerBirthDate",
        "playerIdentity",
        "playerName",
        "teamName",
        "teamParentClub",
      ],
    );
  });
});

describe("suggestionStillHolds", () => {
  test("a missing target never holds, for every kind", () => {
    const rows: MlbSyncSuggestion[] = [
      { kind: "teamName", targetId: teamA, ...common, mlbName: "Gulls" },
      { kind: "teamParentClub", targetId: teamA, ...common },
      { kind: "playerName", targetId: player1, ...common, mlbName: "Z Q" },
      { kind: "playerBirthDate", targetId: player1, ...common },
      {
        kind: "playerIdentity",
        targetId: player1,
        ...common,
        reason: "nameTie",
        mlbamId: 900001,
        mlbName: "Z Q",
        otherPlayerIds: [],
      },
      {
        kind: "managerPlayingOverlap",
        targetId: player1,
        ...common,
        teamId: teamA,
        playingStints: [{ fromYear: 2026 }],
      },
    ];
    for (const row of rows) expect(suggestionStillHolds(row, null)).toBe(false);
  });

  describe("teamName", () => {
    const row: MlbSyncSuggestion = {
      kind: "teamName",
      targetId: teamA,
      ...common,
      mlbLocation: "Lakeshore",
      mlbName: "Gulls",
    };
    test("holds while MLB's full name differs from the name and every alias", () => {
      expect(suggestionStillHolds(row, team())).toBe(true);
      expect(suggestionStillHolds(row, team({ aliases: ["Other Name"] }))).toBe(true);
    });
    test("clears when the live name now equals it (token-sorted, folded)", () => {
      expect(
        suggestionStillHolds(row, team({ nameNormalized: normalizeEntityName("Gulls Lakeshore") })),
      ).toBe(false);
    });
    test("clears when an alias already answers to it", () => {
      expect(suggestionStillHolds(row, team({ aliases: ["Lakeshore Gulls"] }))).toBe(false);
    });
    test("a name with no location compares on the name alone", () => {
      const bare = { ...row, mlbLocation: undefined, mlbName: "Harbor City Gulls" };
      expect(suggestionStillHolds(bare, team())).toBe(false);
    });
  });

  describe("teamParentClub", () => {
    test("holds when the covering entry names a different parent", () => {
      const row: MlbSyncSuggestion = { kind: "teamParentClub", targetId: teamA, ...common, mlbParentTeamId: teamB };
      const live = team({ parentClubs: [{ parentTeamId: teamA, fromYear: 2020 }] });
      expect(suggestionStillHolds(row, live)).toBe(true);
    });
    test("clears when the covering entry already names MLB's parent", () => {
      const row: MlbSyncSuggestion = { kind: "teamParentClub", targetId: teamA, ...common, mlbParentTeamId: teamB };
      const live = team({ parentClubs: [{ parentTeamId: teamB, fromYear: 2020 }] });
      expect(suggestionStillHolds(row, live)).toBe(false);
    });
    test("an entry that does not cover the season is not the covering one", () => {
      const row: MlbSyncSuggestion = { kind: "teamParentClub", targetId: teamA, ...common, mlbParentTeamId: teamB };
      const live = team({
        parentClubs: [{ parentTeamId: teamB, fromYear: 2010, toYear: 2025 }],
      });
      // Nothing covers 2026, so the parent MLB names is not on file for it.
      expect(suggestionStillHolds(row, live)).toBe(true);
    });
    test("no MLB parent: holds only while NB still files one for the season", () => {
      const row: MlbSyncSuggestion = { kind: "teamParentClub", targetId: teamA, ...common };
      expect(
        suggestionStillHolds(row, team({ parentClubs: [{ parentTeamId: teamA, fromYear: 2020 }] })),
      ).toBe(true);
      expect(suggestionStillHolds(row, team())).toBe(false);
    });
  });

  describe("playerName", () => {
    const row: MlbSyncSuggestion = { kind: "playerName", targetId: player1, ...common, mlbName: "Zedd Quillfeather" };
    test("holds while the name differs and no alias matches", () => {
      expect(suggestionStillHolds(row, player())).toBe(true);
    });
    test("clears when the live name equals it", () => {
      expect(
        suggestionStillHolds(row, player({ nameNormalized: normalizeEntityName("Zedd Quillfeather") })),
      ).toBe(false);
    });
    test("clears when an alias matches", () => {
      expect(suggestionStillHolds(row, player({ aliases: ["Zedd Quillfeather"] }))).toBe(false);
    });
  });

  describe("playerBirthDate", () => {
    const withDate: MlbSyncSuggestion = {
      kind: "playerBirthDate",
      targetId: player1,
      ...common,
      mlbBirthDate: "1999-03-04",
    };
    test("with an MLB date: holds when the date differs", () => {
      expect(suggestionStillHolds(withDate, player({ birthDate: "1999-03-05", birthYear: 1999 }))).toBe(true);
    });
    test("with an MLB date: holds when the date matches but the year differs", () => {
      expect(suggestionStillHolds(withDate, player({ birthDate: "1999-03-04", birthYear: 1998 }))).toBe(true);
    });
    test("with an MLB date: clears when date and year both agree", () => {
      expect(suggestionStillHolds(withDate, player({ birthDate: "1999-03-04", birthYear: 1999 }))).toBe(false);
    });
    const without: MlbSyncSuggestion = { kind: "playerBirthDate", targetId: player1, ...common };
    test("without an MLB date: holds while the stored year contradicts the stored date", () => {
      expect(suggestionStillHolds(without, player({ birthDate: "1999-03-04", birthYear: 1998 }))).toBe(true);
    });
    test("without an MLB date: clears once they agree, or there is no date to contradict", () => {
      expect(suggestionStillHolds(without, player({ birthDate: "1999-03-04", birthYear: 1999 }))).toBe(false);
      expect(suggestionStillHolds(without, player({ birthYear: 1998 }))).toBe(false);
      expect(suggestionStillHolds(without, player({ birthDate: "1999-03-04" }))).toBe(false);
    });
  });

  describe("playerIdentity", () => {
    const base = {
      kind: "playerIdentity" as const,
      targetId: player1,
      ...common,
      mlbamId: 900001,
      mlbName: "Zed Quillfeather",
      otherPlayerIds: [player2],
    };
    test("idHeldTwice holds while two players carry the id", () => {
      const row: MlbSyncSuggestion = { ...base, reason: "idHeldTwice" };
      expect(suggestionStillHolds(row, player(), { mlbamHolderIds: [player1, player2] })).toBe(true);
      expect(suggestionStillHolds(row, player(), { mlbamHolderIds: [player1] })).toBe(false);
      expect(suggestionStillHolds(row, player())).toBe(false);
    });
    test("holdsOtherId holds while the target carries a different id", () => {
      const row: MlbSyncSuggestion = { ...base, reason: "holdsOtherId" };
      expect(suggestionStillHolds(row, player({ externalIds: { mlbamId: 900002 } }))).toBe(true);
      expect(suggestionStillHolds(row, player({ externalIds: { mlbamId: 900001 } }))).toBe(false);
      expect(suggestionStillHolds(row, player())).toBe(false);
    });
    test("holdsOtherId also needs nobody to hold the incoming id (the state that raised it)", () => {
      const row: MlbSyncSuggestion = { ...base, reason: "holdsOtherId" };
      const other = player({ externalIds: { mlbamId: 900002 } });
      expect(suggestionStillHolds(row, other, { mlbamHolderIds: [] })).toBe(true);
      // Somebody holds the incoming id now: the question that was asked is gone.
      expect(suggestionStillHolds(row, other, { mlbamHolderIds: [player3] })).toBe(false);
      expect(suggestionStillHolds(row, other, { mlbamHolderIds: [player1, player2] })).toBe(false);
    });
    test("holderOutsideSport holds while exactly the target holds the id and is outside the sport", () => {
      const row: MlbSyncSuggestion = { ...base, otherPlayerIds: [], reason: "holderOutsideSport" };
      const outside = { mlbamHolderIds: [player1], holderInSport: false };
      expect(suggestionStillHolds(row, player({ externalIds: { mlbamId: 900001 } }), outside)).toBe(true);
      // In the sport now, or unknown: nothing to ask.
      expect(suggestionStillHolds(row, player(), { mlbamHolderIds: [player1], holderInSport: true })).toBe(false);
      expect(suggestionStillHolds(row, player(), { mlbamHolderIds: [player1] })).toBe(false);
      // Two holders, or somebody else alone: a different question.
      expect(suggestionStillHolds(row, player(), { mlbamHolderIds: [player1, player2], holderInSport: false })).toBe(false);
      expect(suggestionStillHolds(row, player(), { mlbamHolderIds: [player2], holderInSport: false })).toBe(false);
      expect(suggestionStillHolds(row, player(), { holderInSport: false })).toBe(false);
    });
    test("nameTie holds only while nobody carries the id", () => {
      const row: MlbSyncSuggestion = { ...base, reason: "nameTie" };
      expect(suggestionStillHolds(row, player(), { mlbamHolderIds: [] })).toBe(true);
      expect(suggestionStillHolds(row, player())).toBe(true);
      expect(suggestionStillHolds(row, player(), { mlbamHolderIds: [player3] })).toBe(false);
    });
  });
});

describe("isStorableSuggestion", () => {
  test("rejects a team name past the cap and accepts one at it", () => {
    const at: MlbSyncSuggestion = { kind: "teamName", targetId: teamA, ...common, mlbName: "x".repeat(120) };
    const over: MlbSyncSuggestion = { ...at, mlbName: "x".repeat(121) };
    expect(isStorableSuggestion(at)).toBe(true);
    expect(isStorableSuggestion(over)).toBe(false);
  });
  test("rejects an empty or over-long player name", () => {
    const row: MlbSyncSuggestion = { kind: "playerName", targetId: player1, ...common, mlbName: "  " };
    expect(isStorableSuggestion(row)).toBe(false);
    expect(isStorableSuggestion({ ...row, mlbName: "x".repeat(121) })).toBe(false);
    expect(isStorableSuggestion({ ...row, mlbName: "Zed Quillfeather" })).toBe(true);
  });
  test("rejects a birth date that is not a real calendar date", () => {
    const row: MlbSyncSuggestion = { kind: "playerBirthDate", targetId: player1, ...common, mlbBirthDate: "1999-02-30" };
    expect(isStorableSuggestion(row)).toBe(false);
    expect(isStorableSuggestion({ ...row, mlbBirthDate: "1999-03-04" })).toBe(true);
    expect(isStorableSuggestion({ ...row, mlbBirthDate: undefined })).toBe(true);
  });
  test("an identity row's candidate list is capped", () => {
    const ids = Array.from({ length: MAX_IDENTITY_CANDIDATES + 4 }, (_, i) => `p${i}` as Id<"players">);
    const row: MlbSyncSuggestion = {
      kind: "playerIdentity",
      targetId: player1,
      ...common,
      reason: "nameTie",
      mlbamId: 900001,
      mlbName: "Zed Quillfeather",
      otherPlayerIds: ids,
    };
    expect(isStorableSuggestion(row)).toBe(false);
    expect(capIdentityCandidates(ids)).toHaveLength(MAX_IDENTITY_CANDIDATES);
    expect(isStorableSuggestion({ ...row, otherPlayerIds: capIdentityCandidates(ids) })).toBe(true);
  });
});

describe("NEO-771: an identity row's source key", () => {
  const mlbRow: MlbSyncSuggestion = {
    kind: "playerIdentity",
    targetId: player1,
    ...common,
    reason: "nameTie",
    mlbamId: 900001,
    mlbName: "Zed Quillfeather",
    otherPlayerIds: [],
  };
  const { mlbamId: _mlb, ...noKey } = mlbRow;
  const footballRow: MlbSyncSuggestion = {
    ...noKey,
    syncSource: "nflverse",
    sourceId: { slot: "gsisId", value: "00-0091234" },
  };

  test("an MLB row is unchanged: mlbamId, no syncSource", () => {
    expect(isStorableSuggestion(mlbRow)).toBe(true);
    expect(mlbIdentityId(mlbRow)).toBe(900001);
  });

  test("a football row holds a sourceId and no mlbamId", () => {
    expect(isStorableSuggestion(footballRow)).toBe(true);
    expect(mlbIdentityId(footballRow)).toBeUndefined();
  });

  test("both keys present is refused", () => {
    expect(isStorableSuggestion({ ...footballRow, mlbamId: 900001 })).toBe(false);
    expect(isStorableSuggestion({ ...mlbRow, sourceId: { slot: "gsisId", value: "00-0091234" } })).toBe(
      false,
    );
  });

  test("neither key present is refused", () => {
    expect(isStorableSuggestion(noKey as MlbSyncSuggestion)).toBe(false);
    const { sourceId: _s, ...footballNoKey } = footballRow as Extract<
      MlbSyncSuggestion,
      { kind: "playerIdentity" }
    >;
    expect(isStorableSuggestion(footballNoKey)).toBe(false);
  });

  test("syncSource without sourceId is refused, even with an mlbamId", () => {
    expect(isStorableSuggestion({ ...mlbRow, syncSource: "nflverse" })).toBe(false);
  });

  test("a value that fails its slot's guard is refused", () => {
    expect(
      isStorableSuggestion({ ...footballRow, sourceId: { slot: "gsisId", value: "0033873" } }),
    ).toBe(false);
    expect(
      isStorableSuggestion({ ...footballRow, sourceId: { slot: "nflverseCoach", value: " Bill Callahan" } }),
    ).toBe(false);
    expect(
      isStorableSuggestion({ ...footballRow, sourceId: { slot: "nflverseCoach", value: "Bill Callahan" } }),
    ).toBe(true);
  });

  test("weeks only on a manager row, 1 <= first <= last <= 30", () => {
    const coach: MlbSyncSuggestion = {
      ...footballRow,
      sourceId: { slot: "nflverseCoach", value: "Bill Callahan" },
      source: "manager",
      weeks: { first: 1, last: 17 },
    };
    expect(isStorableSuggestion(coach)).toBe(true);
    expect(isStorableSuggestion({ ...coach, weeks: { first: 1, last: 30 } })).toBe(true);
    expect(isStorableSuggestion({ ...coach, weeks: { first: 0, last: 3 } })).toBe(false);
    expect(isStorableSuggestion({ ...coach, weeks: { first: 5, last: 4 } })).toBe(false);
    expect(isStorableSuggestion({ ...coach, weeks: { first: 1, last: 31 } })).toBe(false);
    expect(isStorableSuggestion({ ...coach, source: undefined })).toBe(false);
    expect(isStorableSuggestion({ ...coach, source: "draft" })).toBe(false);
  });
});

describe("truncateSyncError", () => {
  test("cuts to the stored limit and leaves short text alone", () => {
    expect(truncateSyncError("boom")).toBe("boom");
    expect(truncateSyncError("x".repeat(MLB_SYNC_ERROR_MAX + 50))).toHaveLength(MLB_SYNC_ERROR_MAX);
  });
});

// NEO-678 — a manager stint the nightly wrote beside a playing stint.
describe("managerPlayingOverlap", () => {
  const S = 2026;
  const mgr = { teamId: teamA, fromYear: S, toYear: S, role: "manager" as const };

  test("a playing stint overlaps when undated, or it starts by the season and has not ended before it", () => {
    const career = [
      { teamId: teamA },
      { teamId: teamA, fromYear: S, toYear: S },
      { teamId: teamA, fromYear: 2020 },
      { teamId: teamA, fromYear: 2020, toYear: S + 1 },
      { teamId: teamA, fromYear: 2020, toYear: S - 1 },
      { teamId: teamA, fromYear: S + 1 },
      { teamId: teamB, fromYear: S, toYear: S },
      mgr,
    ];
    expect(overlappingPlayingStints(career, teamA, S)).toEqual(career.slice(0, 4));
  });

  test("only a manager stint on that team covering the season manages it", () => {
    expect(managesTeamInSeason([mgr], teamA, S)).toBe(true);
    expect(managesTeamInSeason([mgr], teamB, S)).toBe(false);
    expect(managesTeamInSeason([mgr], teamA, S + 1)).toBe(false);
    expect(managesTeamInSeason([{ teamId: teamA, fromYear: S, toYear: S }], teamA, S)).toBe(false);
  });

  const row: MlbSyncSuggestion = {
    kind: "managerPlayingOverlap",
    targetId: player1,
    ...common,
    teamId: teamA,
    playingStints: [{ fromYear: S }],
  };

  test("holds while both the manager stint and an overlapping playing stint are on the career", () => {
    const playing = { teamId: teamA, fromYear: S, toYear: S };
    expect(suggestionStillHolds(row, player({ teamYears: [playing, mgr] }))).toBe(true);
    // The playing stint removed, or moved off the season.
    expect(suggestionStillHolds(row, player({ teamYears: [mgr] }))).toBe(false);
    expect(
      suggestionStillHolds(row, player({ teamYears: [{ ...playing, fromYear: 2019, toYear: 2020 }, mgr] })),
    ).toBe(false);
    // The manager stint removed.
    expect(suggestionStillHolds(row, player({ teamYears: [playing] }))).toBe(false);
    expect(suggestionStillHolds(row, player())).toBe(false);
  });

  test("is storable only with at least one playing stint named", () => {
    expect(isStorableSuggestion(row)).toBe(true);
    expect(isStorableSuggestion({ ...row, playingStints: [] })).toBe(false);
  });
});

describe("coach overlap and roleOfSource (NEO-858)", () => {
  const S = 2026;
  const mgr = { teamId: teamA, fromYear: S, toYear: S, role: "manager" as const };
  const coach = { teamId: teamA, fromYear: S, toYear: S, role: "coach" as const };
  const playing = { teamId: teamA, fromYear: S, toYear: S };
  const coachRow: MlbSyncSuggestion = {
    kind: "managerPlayingOverlap",
    targetId: player1,
    ...common,
    teamId: teamA,
    role: "coach",
    playingStints: [{ fromYear: S }],
  };
  const managerRow: MlbSyncSuggestion = { ...coachRow, role: undefined } as MlbSyncSuggestion;

  test("a staff stint is looked for by role: the manager default is unchanged, a coach is its own", () => {
    expect(managesTeamInSeason([coach], teamA, S)).toBe(false);
    expect(managesTeamInSeason([coach], teamA, S, "coach")).toBe(true);
    expect(managesTeamInSeason([mgr], teamA, S, "coach")).toBe(false);
    expect(managesTeamInSeason([mgr], teamA, S, "manager")).toBe(true);
    expect(managesTeamInSeason([coach], teamB, S, "coach")).toBe(false);
    expect(managesTeamInSeason([coach], teamA, S + 1, "coach")).toBe(false);
  });

  test("a coach question holds while a coach stint and a playing stint are on the career, and not for a manager stint", () => {
    expect(suggestionStillHolds(coachRow, player({ teamYears: [playing, coach] }))).toBe(true);
    // The coach stint removed: a manager stint does not keep a coach question.
    expect(suggestionStillHolds(coachRow, player({ teamYears: [playing, mgr] }))).toBe(false);
    expect(suggestionStillHolds(coachRow, player({ teamYears: [playing] }))).toBe(false);
    // The playing stint removed.
    expect(suggestionStillHolds(coachRow, player({ teamYears: [coach] }))).toBe(false);
    // A manager question (no role) is not kept by a coach stint either.
    expect(suggestionStillHolds(managerRow, player({ teamYears: [playing, coach] }))).toBe(false);
    expect(suggestionStillHolds(managerRow, player({ teamYears: [playing, mgr] }))).toBe(true);
  });

  test("a coach stint is no playing stint to overlap", () => {
    expect(overlappingPlayingStints([coach, mgr], teamA, S)).toEqual([]);
  });

  test("a coach question is storable, and roleOfSource names the role an identity source writes", () => {
    expect(isStorableSuggestion(coachRow)).toBe(true);
    expect(roleOfSource("manager")).toBe("manager");
    expect(roleOfSource("coach")).toBe("coach");
    expect(roleOfSource("draft")).toBeUndefined();
    expect(roleOfSource(undefined)).toBeUndefined();
  });
});
