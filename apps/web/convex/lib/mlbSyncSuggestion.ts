/**
 * NEO-677 — the nightly MLB sync's review suggestions, and the pure rule for
 * whether one still holds.
 *
 * A suggestion is something MLB says that an NB row does not: a renamed or
 * relocated club, a parent club that differs, a renamed player, a birth date
 * that disagrees with the stored year, or a roster person NB cannot place
 * with certainty. Nothing here writes NB data (CLAUDE.md, "NB owns the data"):
 * a row is a question for an operator, and approving or dismissing it deletes
 * it. Nothing remembers an answer (rule 9).
 *
 * One table, one discriminated union, so a new kind is a new member here and
 * the schema does not change. Rows carry the NB target id and MLB's value;
 * the display name of the target is read live, never copied.
 *
 * `mlbamId` on `playerIdentity` is SERVER-ONLY: a public query must project it
 * away (`convex/mlbSyncSuggestions.ts`), the way `toPublicPlayer` strips the
 * raw external ids.
 *
 * Pure: imported by `schema.ts`, so it may not import `_generated/server`.
 * Type-only `_generated/dataModel` imports are fine.
 */
import { v, type Infer } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { normalizeEntityName } from "../../lib/entities/normalize-name";
import { MAX_PLAYER_NAME_LENGTH } from "../../lib/players/name-limits";
import { teamFullName } from "../../lib/teams/team-name";
import { isBirthDate } from "./birthDate";
import {
  isPlayerSourceValue,
  playerSourceSlotValidator,
  syncSourceValidator,
} from "./sourceSlots";
import type { StintRole } from "../../lib/players/stint-role";

/** The most players one `playerIdentity` row may list as the other candidates. */
export const MAX_IDENTITY_CANDIDATES = 16;

/** The longest `lastRun.error` stored on `mlbSyncState` (truncate, never refuse). */
export const MLB_SYNC_ERROR_MAX = 500;

/**
 * Longest team full name a suggestion may carry. Hand-copied from
 * `teams.MAX_TEAM_NAME_LENGTH` (convex/teams.ts), which a pure module that
 * `schema.ts` imports cannot import. Keep in step.
 */
export const MAX_SUGGESTION_TEAM_NAME_LENGTH = 120;

const common = {
  season: v.number(),
  updatedAt: v.number(),
  // NEO-771: which sync raised it. Absent = MLB (every row before NEO-771).
  // On a non-MLB row the `mlb*` value fields (`mlbName`, `mlbLocation`,
  // `mlbBirthDate`) hold that SOURCE's value: they are named for the first
  // source, and a rename would be a field removal.
  syncSource: v.optional(syncSourceValidator),
};

const teamName = v.object({
  kind: v.literal("teamName"),
  targetId: v.id("teams"),
  ...common,
  mlbLocation: v.optional(v.string()),
  mlbName: v.string(),
});

const teamParentClub = v.object({
  kind: v.literal("teamParentClub"),
  targetId: v.id("teams"),
  ...common,
  mlbParentTeamId: v.optional(v.id("teams")),
});

const playerName = v.object({
  kind: v.literal("playerName"),
  targetId: v.id("players"),
  ...common,
  mlbName: v.string(),
});

const playerBirthDate = v.object({
  kind: v.literal("playerBirthDate"),
  targetId: v.id("players"),
  ...common,
  // Absent = an admin birthYear contradicts the stored birthDate (D10); there
  // is no MLB value to offer, only the disagreement to settle.
  mlbBirthDate: v.optional(v.string()),
});

const playerIdentity = v.object({
  kind: v.literal("playerIdentity"),
  targetId: v.id("players"),
  ...common,
  reason: v.union(
    v.literal("nameTie"),
    v.literal("idHeldTwice"),
    v.literal("holdsOtherId"),
    // The one player holding the MLB id is outside the sport: asked about, never moved.
    v.literal("holderOutsideSport"),
  ),
  // SERVER-ONLY: never projected into a public return. MLB rows: required in
  // practice (`isStorableSuggestion`). NEO-771: optional in the validator
  // because a non-MLB row has none.
  mlbamId: v.optional(v.number()),
  // NEO-771, SERVER-ONLY, never projected: the source person's key for a
  // non-MLB row: { slot: "gsisId", value: "00-0033873" } for a roster person,
  // { slot: "nflverseCoach", value: "Bill Callahan" } for a coach.
  sourceId: v.optional(v.object({ slot: playerSourceSlotValidator, value: v.string() })),
  mlbName: v.string(),
  mlbBirthDate: v.optional(v.string()),
  otherPlayerIds: v.array(v.id("players")),
  rosterTeamId: v.optional(v.id("teams")),
  // NEO-678: where the person came from. Absent = a roster (every row before
  // NEO-678). `manager` = a coach roster's manager (approving writes a manager
  // stint); `draft` = a draft pick (approving writes no stint).
  source: v.optional(v.union(v.literal("manager"), v.literal("coach"), v.literal("draft"))),
  // NEO-771 (D18): a coach question's first and last PLAYED week in `season`
  // on `rosterTeamId`. Shown, never stored as a stint (stints are seasons).
  weeks: v.optional(v.object({ first: v.number(), last: v.number() })),
});

/**
 * NEO-678 — the nightly wrote a manager stint for `season` on `teamId`, and the
 * player already holds a PLAYING stint on that team that overlaps the season
 * (undated, or `fromYear <= season` and no `toYear` or `toYear >= season`).
 * Likely a playing stint entered by hand to stand in for a manager stint
 * (Jason, 2026-12-01). One row per player and team. `playingStints` names the
 * overlapping stints by `fromYear` (absent = undated) as they were at raise
 * time; the screen and approve read the live career.
 *
 * NEO-858: `role` is "coach" when the staff stint written was a coach's; absent
 * means a manager's (every row before NEO-858), so one fact has one spelling.
 * A manager and a coach stint of one player on one team and season share this
 * one row; the last write wins.
 */
const managerPlayingOverlap = v.object({
  kind: v.literal("managerPlayingOverlap"),
  targetId: v.id("players"),
  ...common,
  teamId: v.id("teams"),
  role: v.optional(v.literal("coach")),
  playingStints: v.array(v.object({ fromYear: v.optional(v.number()) })),
});

export const mlbSyncSuggestionValidator = v.union(
  teamName,
  teamParentClub,
  playerName,
  playerBirthDate,
  playerIdentity,
  managerPlayingOverlap,
);

export type MlbSyncSuggestion = Infer<typeof mlbSyncSuggestionValidator>;
export type MlbSyncSuggestionKind = MlbSyncSuggestion["kind"];

export const TEAM_SUGGESTION_KINDS = ["teamName", "teamParentClub"] as const;
export const PLAYER_SUGGESTION_KINDS = [
  "playerName",
  "playerBirthDate",
  "playerIdentity",
  "managerPlayingOverlap",
] as const;

/** The three passes the nightly run is made of (`mlbSyncState.pass`). */
export const mlbSyncPassValidator = v.union(
  v.literal("teams"),
  v.literal("rosters"),
  v.literal("people"),
);

export type MlbSyncPass = Infer<typeof mlbSyncPassValidator>;

/**
 * NEO-679 — what `mlbSyncState.pass` may hold: the nightly's three passes and
 * the one-time history run's own row. Kept apart from `mlbSyncPassValidator`
 * so the nightly's `Record<MlbSyncPass, ...>` shapes stay three keys.
 */
export const mlbSyncStatePassValidator = v.union(
  v.literal("teams"),
  v.literal("rosters"),
  v.literal("people"),
  v.literal("history"),
);

export type MlbSyncStatePass = Infer<typeof mlbSyncStatePassValidator>;

/** The most skipped team-seasons the history run record lists (the total is kept beside it). */
export const MLB_HISTORY_SKIPPED_MAX = 300;
/** The most failure messages the history run record keeps per season. */
export const MLB_HISTORY_SEASON_FAILURES_MAX = 3;

/**
 * NEO-679 — the history run's record, on its own `mlbSyncState` row
 * (`pass: "history"`) beside `lastRun`. `cursor` is the last season the run
 * finished; a stopped run resumes at `cursor + 1`. `skipped` lists the
 * team-seasons whose rosters were not read (a club whose NB row is missing,
 * renamed, ambiguous or still extending), capped at `MLB_HISTORY_SKIPPED_MAX`;
 * `skippedTotal` is the uncapped count.
 */
export const mlbSyncHistoryValidator = v.object({
  runId: v.string(),
  fromSeason: v.number(),
  toSeason: v.number(),
  sports: v.array(v.number()),
  dryRun: v.boolean(),
  loadStartedAt: v.number(),
  cursor: v.optional(v.number()),
  /** The run reached its last season (or stopped; `lastRun.outcome` says which). */
  done: v.boolean(),
  seasons: v.array(
    v.object({
      season: v.number(),
      outcome: v.union(v.literal("ok"), v.literal("partial"), v.literal("failed")),
      teamsRead: v.number(),
      teamsSkipped: v.number(),
      /** What the season's rosters pass counted (a dry run: planned; a real run: applied). */
      counts: v.record(v.string(), v.number()),
      failures: v.array(v.string()),
    }),
  ),
  skipped: v.array(
    v.object({
      season: v.number(),
      sportId: v.number(),
      mlbamId: v.number(),
      name: v.string(),
      reason: v.string(),
    }),
  ),
  skippedTotal: v.number(),
});

export type MlbSyncHistory = Infer<typeof mlbSyncHistoryValidator>;

/** The most failure messages `lastRun.detail` keeps per pass. */
export const MLB_SYNC_DETAIL_FAILURES_MAX = 25;

/**
 * What one pass's last run left on `mlbSyncState` (the operator's read, and
 * the transactions read's own cursor). `counts` through `detail.counts` are the
 * pass's full per-kind counters (`COUNT_KEYS`), which `counts` folds together.
 */
export const mlbSyncLastRunValidator = v.object({
  startedAt: v.number(),
  finishedAt: v.optional(v.number()),
  outcome: v.optional(v.union(v.literal("ok"), v.literal("partial"), v.literal("failed"))),
  counts: v.object({
    fetched: v.number(),
    created: v.number(),
    updated: v.number(),
    raised: v.number(),
    cleared: v.number(),
    failedFetches: v.number(),
  }),
  error: v.optional(v.string()),
  detail: v.optional(
    v.object({
      /** Every counter of the pass, by name. */
      counts: v.record(v.string(), v.number()),
      /** The pass's failure messages, each cut to `MLB_SYNC_ERROR_MAX`, at most `MLB_SYNC_DETAIL_FAILURES_MAX`. */
      failures: v.array(v.string()),
      dryRun: v.optional(v.boolean()),
      /**
       * A real night only: what the plan phase counted for this pass, beside
       * `counts` (what the apply phase did), so the two can be read together.
       */
      planCounts: v.optional(v.record(v.string(), v.number())),
    }),
  ),
});

/**
 * NEO-771 — the MLB person id a `playerIdentity` row asks about, or
 * `undefined` for a row another source raised. Every MLB path skips a row
 * without one: it is not MLB's question.
 */
export function mlbIdentityId(row: {
  mlbamId?: number;
  syncSource?: string;
}): number | undefined {
  return row.syncSource === undefined ? row.mlbamId : undefined;
}

/** Truncate a run's error text to what `mlbSyncState.lastRun.error` keeps. */
export function truncateSyncError(message: string): string {
  return message.length <= MLB_SYNC_ERROR_MAX
    ? message
    : message.slice(0, MLB_SYNC_ERROR_MAX);
}

/** The candidate list, cut to `MAX_IDENTITY_CANDIDATES` (a cap, not a refusal). */
export function capIdentityCandidates<T>(ids: ReadonlyArray<T>): T[] {
  return ids.slice(0, MAX_IDENTITY_CANDIDATES);
}

/**
 * Whether a row's strings and list are fit to store: names within the caps
 * teams and players are already held to, birth dates real calendar dates, the
 * candidate list within `MAX_IDENTITY_CANDIDATES`. A writer drops (or skips)
 * a suggestion that fails this rather than storing a value the admin writers
 * would refuse on approve.
 */
export function isStorableSuggestion(row: MlbSyncSuggestion): boolean {
  switch (row.kind) {
    case "teamName": {
      const full = teamFullName({ name: row.mlbName, location: row.mlbLocation });
      return (
        row.mlbName.trim().length > 0 &&
        full.length <= MAX_SUGGESTION_TEAM_NAME_LENGTH
      );
    }
    case "teamParentClub":
      return true;
    case "playerName":
      return (
        row.mlbName.trim().length > 0 &&
        row.mlbName.length <= MAX_PLAYER_NAME_LENGTH
      );
    case "playerBirthDate":
      return row.mlbBirthDate === undefined || isBirthDate(row.mlbBirthDate);
    case "playerIdentity": {
      // NEO-771: exactly one person key: `mlbamId` on an MLB row (no
      // `syncSource`), `sourceId` on any other source's row.
      const keyFits =
        row.syncSource === undefined
          ? row.mlbamId !== undefined && row.sourceId === undefined
          : row.sourceId !== undefined &&
            row.mlbamId === undefined &&
            isPlayerSourceValue(row.sourceId.slot, row.sourceId.value);
      const weeksFit =
        row.weeks === undefined ||
        (row.source === "manager" &&
          1 <= row.weeks.first &&
          row.weeks.first <= row.weeks.last &&
          row.weeks.last <= 30);
      return (
        keyFits &&
        weeksFit &&
        row.mlbName.trim().length > 0 &&
        row.mlbName.length <= MAX_PLAYER_NAME_LENGTH &&
        (row.mlbBirthDate === undefined || isBirthDate(row.mlbBirthDate)) &&
        row.otherPlayerIds.length <= MAX_IDENTITY_CANDIDATES
      );
    }
    case "managerPlayingOverlap":
      return row.playingStints.length > 0;
  }
}

/**
 * NEO-858 — the role the stint an approved identity question writes carries:
 * a manager's or a coach's. A roster entry (absent) is a playing stint and a
 * draft pick writes none, so both are no role.
 */
export function roleOfSource(
  source: "manager" | "coach" | "draft" | undefined,
): StintRole | undefined {
  return source === "manager" || source === "coach" ? source : undefined;
}

/** A stint as `players.teamYears` stores it, for the overlap rule. */
export type CareerStintForSuggestion = {
  teamId: Id<"teams">;
  fromYear?: number;
  toYear?: number;
  role?: StintRole;
};

/** Does the stint cover `season`? Undated covers every season. */
function coversSeason(stint: CareerStintForSuggestion, season: number): boolean {
  if (stint.fromYear === undefined) return true;
  return stint.fromYear <= season && (stint.toYear === undefined || stint.toYear >= season);
}

/**
 * NEO-678 — the player's PLAYING stints (no role) on `teamId` that overlap
 * `season`: undated, or `fromYear <= season` and no `toYear` or
 * `toYear >= season`. Manager stints and other teams never count.
 */
export function overlappingPlayingStints<S extends CareerStintForSuggestion>(
  career: ReadonlyArray<S>,
  teamId: Id<"teams">,
  season: number,
): S[] {
  return career.filter(
    (s) => s.teamId === teamId && s.role === undefined && coversSeason(s, season),
  );
}

/**
 * NEO-678 — does the player hold a manager stint on `teamId` covering `season`?
 * NEO-858: `role` is the staff stint to look for, the question's own (default
 * manager); a coach question is held by a coach stint.
 */
export function managesTeamInSeason(
  career: ReadonlyArray<CareerStintForSuggestion>,
  teamId: Id<"teams">,
  season: number,
  role: StintRole = "manager",
): boolean {
  return career.some(
    (s) => s.teamId === teamId && s.role === role && coversSeason(s, season),
  );
}

/** What `suggestionStillHolds` reads of a live team row. */
export type LiveTeamForSuggestion = {
  nameNormalized: string;
  aliases?: ReadonlyArray<string>;
  parentClubs?: ReadonlyArray<{
    parentTeamId: Id<"teams">;
    fromYear: number;
    toYear?: number;
  }>;
};

/** What `suggestionStillHolds` reads of a live player row. */
export type LivePlayerForSuggestion = {
  nameNormalized: string;
  aliases?: ReadonlyArray<string>;
  birthDate?: string;
  birthYear?: number;
  externalIds?: { mlbamId?: number };
  /** `managerPlayingOverlap` only: the live career. */
  teamYears?: ReadonlyArray<CareerStintForSuggestion>;
};

/** Facts a row's liveness needs beyond its target row. */
export type SuggestionExtras = {
  /**
   * Every player the `by_mlbam_id` index returns for the row's `mlbamId`
   * (`playerIdentity` only). Absent reads as no holders.
   */
  mlbamHolderIds?: ReadonlyArray<Id<"players">>;
  /**
   * Whether the target belongs to the MLB sport (`holderOutsideSport` only; the
   * caller computes it for that reason alone). Absent reads as unknown, which
   * never holds.
   */
  holderInSport?: boolean;
};

const yearOf = (isoDate: string): number => Number(isoDate.slice(0, 4));

function nameDiffers(
  candidateFullName: string,
  live: { nameNormalized: string; aliases?: ReadonlyArray<string> },
): boolean {
  const key = normalizeEntityName(candidateFullName);
  if (key === live.nameNormalized) return false;
  return !(live.aliases ?? []).some((a) => normalizeEntityName(a) === key);
}

/**
 * Does this suggestion still describe a real difference between MLB and NB?
 * The nightly re-verify sweep deletes a row for which this is `false`; so does
 * a pass that re-reads the whole scope. A missing target (`null`) never holds.
 *
 * `row.kind` selects which live shape is read; a caller passes the team row
 * for a team kind and the player row for a player kind.
 */
export function suggestionStillHolds(
  row: MlbSyncSuggestion,
  liveTarget: LiveTeamForSuggestion | LivePlayerForSuggestion | null,
  extras: SuggestionExtras = {},
): boolean {
  if (liveTarget === null) return false;
  switch (row.kind) {
    case "teamName": {
      const live = liveTarget as LiveTeamForSuggestion;
      return nameDiffers(
        teamFullName({ name: row.mlbName, location: row.mlbLocation }),
        live,
      );
    }
    case "teamParentClub": {
      const live = liveTarget as LiveTeamForSuggestion;
      const covering = (live.parentClubs ?? []).filter(
        (c) => c.fromYear <= row.season && (c.toYear === undefined || c.toYear >= row.season),
      );
      return row.mlbParentTeamId === undefined
        ? covering.length > 0
        : !covering.some((c) => c.parentTeamId === row.mlbParentTeamId);
    }
    case "playerName": {
      const live = liveTarget as LivePlayerForSuggestion;
      return nameDiffers(row.mlbName, live);
    }
    case "playerBirthDate": {
      const live = liveTarget as LivePlayerForSuggestion;
      if (row.mlbBirthDate !== undefined) {
        return (
          live.birthDate !== row.mlbBirthDate ||
          yearOf(row.mlbBirthDate) !== live.birthYear
        );
      }
      return (
        live.birthDate !== undefined &&
        live.birthYear !== undefined &&
        live.birthYear !== yearOf(live.birthDate)
      );
    }
    case "playerIdentity": {
      const live = liveTarget as LivePlayerForSuggestion;
      const holders = extras.mlbamHolderIds ?? [];
      switch (row.reason) {
        case "idHeldTwice":
          return holders.length >= 2;
        case "holdsOtherId":
          // Raised when NOBODY held the incoming id and the lone candidate was
          // linked to a different person; it stands only while both still hold.
          return (
            holders.length === 0 &&
            live.externalIds?.mlbamId !== undefined &&
            live.externalIds.mlbamId !== row.mlbamId
          );
        case "nameTie":
          return holders.length === 0;
        case "holderOutsideSport":
          return (
            holders.length === 1 &&
            holders[0] === row.targetId &&
            extras.holderInSport === false
          );
      }
    }
    // NEO-678: holds while both sides of the overlap are still on the career.
    case "managerPlayingOverlap": {
      const career = (liveTarget as LivePlayerForSuggestion).teamYears ?? [];
      return (
        managesTeamInSeason(career, row.teamId, row.season, row.role ?? "manager") &&
        overlappingPlayingStints(career, row.teamId, row.season).length > 0
      );
    }
  }
}
