/**
 * NEO-677 — the nightly teams pass as pure rules: an API team -> the NB
 * league/team inputs a creation would send, and, given the NB era rows that
 * already hold the team's MLB id, what the night does with it.
 *
 * Ported from the one-time pass (NEO-676 `build.mjs`): `splitClub` over
 * `lib/teams/team-name.ts`, the usable-team filter (Negro Leagues excluded by
 * licence), the AL/NL fold, and the league and team row building. The pass built
 * history; this reads ONE season, so a created team starts at that season.
 *
 * Detection per team (D5, BC3, P1):
 *  - no NB row holds the id         -> `new` (create it; its roster may run)
 *  - a row's name or alias matches  -> `present` (+ parent-club check)
 *  - rows exist, none matches       -> `renamed`: a `teamName` suggestion on the
 *    current era; its roster WAITS until the operator answers (BC3)
 *  - several rows match, none picks -> `ambiguous`: nothing written, roster skipped
 *
 * Nothing here writes; a suggestion draft is a question for an operator and is
 * checked with the same `suggestionStillHolds` the nightly re-verify uses.
 *
 * Pure and env-free.
 */
import type { Id } from "../../_generated/dataModel";
import { eraCoversYear } from "../../../lib/teams/team-era";
import { splitTeamName } from "../../../lib/teams/team-name";
import type { MinorLeagueClass } from "../leagueClass";
import {
  suggestionStillHolds,
  type LiveTeamForSuggestion,
  type MlbSyncSuggestion,
} from "../mlbSyncSuggestion";
import type { MlbApiTeam } from "./apiTypes";
import {
  normName,
  resolveParents,
  type ParentEntry,
  type ParentEra,
} from "./parents";
import {
  MAJOR_LEAGUE_IDS,
  MLB_LEAGUE_IDS,
  MLB_SPORTS,
  NEGRO_LEAGUE_RE,
  WBC_LEAGUE_IDS,
  nbLeagueName,
  type MlbSportInfo,
} from "./sports";

// ---------------------------------------------------------------------------
// Location / Name
// ---------------------------------------------------------------------------

export type SplitHow =
  | "prefix"
  | "spanish"
  | "whole-name"
  | "unsplit-spanish-ambiguous"
  | "unsplit-spanish-no-hint"
  | "unsplit-no-hint";

export type ClubSplit = { location?: string; name: string; how: SplitHow };

/**
 * Production's splitter cuts the API's full club name at a Location prefix. The
 * API `teamName` is the nickname hint: when the full name ends with it,
 * everything before is the Location. A Spanish "Nickname de Place" name puts
 * the place last, so the nickname hint is the front of the name and the Place
 * follows "de / del / de la / de los / de las". Nothing is guessed without a
 * hint: a name no hint fits stays whole in Name. `locationName` is never read.
 */
const SPANISH_CONNECTOR = /^(de los|de las|de la|del|de) (.+)$/i;
const ANY_CONNECTOR = / (de los|de las|de la|del|de) /i;

export function splitClubOnce(apiName: string, teamName: string | undefined): ClubSplit {
  const full = apiName.trim().replace(/\s+/g, " ");
  const nick = teamName?.trim().replace(/\s+/g, " ");
  if (nick && full.length > nick.length && full.toLowerCase().endsWith(" " + nick.toLowerCase())) {
    const s = splitTeamName(full, full.slice(0, full.length - nick.length - 1));
    if (s) return { ...s, how: "prefix" };
  }
  if (nick && full.toLowerCase().startsWith(nick.toLowerCase() + " ")) {
    const rest = full.slice(nick.length + 1);
    const m = SPANISH_CONNECTOR.exec(rest);
    // A second connector in the place ("Aguila de Veracruz") means the hint
    // stops short of the real nickname: not decidable here.
    if (m && !ANY_CONNECTOR.test(" " + m[2] + " ")) {
      return { location: m[2].trim(), name: full.slice(0, nick.length), how: "spanish" };
    }
    if (m) return { name: full, how: "unsplit-spanish-ambiguous" };
  }
  if (nick && nick.toLowerCase() === full.toLowerCase()) return { name: full, how: "whole-name" };
  return {
    name: full,
    how: ANY_CONNECTOR.test(full) ? "unsplit-spanish-no-hint" : "unsplit-no-hint",
  };
}

/** The first hint that splits wins; none splits -> the first hint's (unsplit) answer. */
export function splitClub(apiName: string, hints: ReadonlyArray<string | undefined>): ClubSplit {
  let first: ClubSplit | undefined;
  for (const h of hints) {
    const r = splitClubOnce(apiName, h);
    first ??= r;
    if (r.how === "prefix" || r.how === "spanish") return r;
  }
  return first ?? splitClubOnce(apiName, undefined);
}

// ---------------------------------------------------------------------------
// API team -> NB inputs
// ---------------------------------------------------------------------------

/** What a creation of this team would send (`loadTeams` row), for one season. */
export type MlbTeamInput = {
  mlbamId: number;
  sportId: number;
  season: number;
  active: boolean;
  /** The API's full club name, trimmed. */
  apiName: string;
  location?: string;
  name: string;
  splitHow: SplitHow;
  /** `[apiName]` when it reads differently from `location + name` (a Spanish split). */
  aliases?: string[];
  /** NB league name (AL/NL fold into the MLB league); absent = the record has no league. */
  leagueName?: string;
  /** The API league id (103/104 for both halves of MLB). */
  leagueMlbamId?: number;
  /** An MLB club of this response, per P1: absent, 11 and any id that is not a sport-1 team are dropped. */
  parentMlbId?: number;
  /** That club's API name this season (its NB era is the one whose name is it). */
  parentName?: string;
  /**
   * The response names a parent (not absent, not 11) that is no sport-1 club in
   * it: MLB names a parent we cannot resolve, so the night has no opinion on
   * this team's parent (P22). Absent/11 is "MLB names none", which is an opinion.
   */
  parentUnknown?: true;
  /** Open from the season it is first seen. */
  yearsActive: { from: number };
};

/** A league a creation would send. AL/NL never get one (they are NB's MLB league). */
export type MlbLeagueInput = {
  mlbamId: number;
  name: string;
  level: Exclude<MlbSportInfo["level"], "international">;
  yearsActive: { from: number };
  minorLeagueClasses?: Array<{ class: MinorLeagueClass; fromYear: number }>;
};

export type MapTeamsResult = {
  teams: MlbTeamInput[];
  leagues: MlbLeagueInput[];
  /** Team ids left out: a Negro League record, or a sport this sync does not know. */
  excluded: number[];
  /** `parentOrgId`s (not 11, the Commissioner's office: no parent) that are no sport-1 team in the response. */
  droppedParentIds: number[];
  /** Teams whose name no hint split (the whole name stays in Name). */
  unsplit: Array<{ mlbamId: number; apiName: string; how: SplitHow }>;
};

/** The sport order the one-time pass resolved a league's level by. */
const SPORT_ORDER = [1, 11, 12, 13, 14, 15, 5442, 16, 17, 23];
const sportRank = (sportId: number): number => {
  const i = SPORT_ORDER.indexOf(sportId);
  return i < 0 ? SPORT_ORDER.length : i;
};

/** The pass's usable-team filter: Negro Leagues out (licence), unknown sports out, sportId 51 only in the WBC leagues. */
function isUsableTeam(t: MlbApiTeam): boolean {
  if (t.sportId === undefined || !MLB_SPORTS[t.sportId]) return false;
  const notMajor =
    t.sportId === 1 && t.leagueId !== undefined && !MAJOR_LEAGUE_IDS.has(t.leagueId);
  if (notMajor) return false;
  // NEO-679: sportId 51 lists exhibition, collegiate and league-less sides too;
  // only the WBC and its qualifiers are read.
  if (t.sportId === 51 && !(t.leagueId !== undefined && WBC_LEAGUE_IDS.has(t.leagueId))) {
    return false;
  }
  if (NEGRO_LEAGUE_RE.test(t.leagueName ?? "") || NEGRO_LEAGUE_RE.test(t.name)) return false;
  return true;
}

export function mapApiTeams(teams: readonly MlbApiTeam[], season: number): MapTeamsResult {
  const excluded: number[] = [];
  const usable: MlbApiTeam[] = [];
  for (const t of teams) {
    if (isUsableTeam(t)) usable.push(t);
    else excluded.push(t.id);
  }
  // Parents: an MLB club in this response only.
  const mlbClubs = new Map<number, string>();
  for (const t of usable) if (t.sportId === 1) mlbClubs.set(t.id, t.name.trim());

  const droppedParentIds: number[] = [];
  const unsplit: MapTeamsResult["unsplit"] = [];
  const out: MlbTeamInput[] = [];
  for (const t of usable) {
    const apiName = t.name.trim();
    const split = splitClub(apiName, [t.teamName]);
    if (split.how.startsWith("unsplit")) {
      unsplit.push({ mlbamId: t.id, apiName, how: split.how });
    }
    const joined = [split.location, split.name].filter(Boolean).join(" ");
    const aliased =
      normName(apiName) !== normName(joined) ? { aliases: [apiName] } : {};
    let parentMlbId: number | undefined;
    let parentUnknown = false;
    if (t.parentOrgId && t.parentOrgId !== 11) {
      if (mlbClubs.has(t.parentOrgId)) parentMlbId = t.parentOrgId;
      else {
        droppedParentIds.push(t.parentOrgId);
        parentUnknown = true;
      }
    }
    const leagueName = nbLeagueName({ id: t.leagueId, name: t.leagueName });
    out.push({
      mlbamId: t.id,
      sportId: t.sportId as number,
      season,
      active: t.active !== false,
      apiName,
      ...(split.location ? { location: split.location } : {}),
      name: split.name,
      splitHow: split.how,
      ...aliased,
      ...(leagueName ? { leagueName } : {}),
      ...(t.leagueId ? { leagueMlbamId: t.leagueId } : {}),
      ...(parentMlbId !== undefined
        ? { parentMlbId, parentName: mlbClubs.get(parentMlbId) as string }
        : {}),
      ...(parentUnknown ? { parentUnknown: true as const } : {}),
      yearsActive: { from: season },
    });
  }

  // Leagues: one per API league id, none for AL/NL (NB's MLB row) or the WBC (NB's WBC row), its level
  // from the first sport (in the pass's order) it appears under, and, for a
  // minor league, EVERY class it was seen in this season (build.mjs
  // `mergeClasses`: one range per class; a league in two classes in one season
  // is the pass's `league-in-two-classes-same-season`, both ranges emitted).
  const byLeague = new Map<number, { name: string; sportIds: Set<number> }>();
  for (const t of usable) {
    if (
      !t.leagueId ||
      MLB_LEAGUE_IDS.has(t.leagueId) ||
      WBC_LEAGUE_IDS.has(t.leagueId) ||
      t.sportId === undefined
    )
      continue;
    const seen = byLeague.get(t.leagueId) ?? { name: "", sportIds: new Set<number>() };
    const first = [...seen.sportIds].sort((a, b) => sportRank(a) - sportRank(b))[0];
    if (first === undefined || sportRank(t.sportId) < sportRank(first)) {
      seen.name = t.leagueName ?? "";
    }
    seen.sportIds.add(t.sportId);
    byLeague.set(t.leagueId, seen);
  }
  const leagues: MlbLeagueInput[] = [];
  for (const [mlbamId, l] of [...byLeague.entries()].sort((a, b) => a[0] - b[0])) {
    if (!l.name.trim()) continue;
    const ranked = [...l.sportIds].sort((a, b) => sportRank(a) - sportRank(b));
    const sport = MLB_SPORTS[ranked[0]];
    const classes =
      sport.level === "minor"
        ? ranked
            .filter((id) => MLB_SPORTS[id].level === "minor" && MLB_SPORTS[id].cls)
            .map((id) => MLB_SPORTS[id].cls as MinorLeagueClass)
        : [];
    leagues.push({
      mlbamId,
      name: l.name.trim(),
      // sportId 51 ("international") leagues are never listed here: the WBC ones
      // fold into NB's own league and `isUsableTeam` drops the rest.
      level: sport.level as MlbLeagueInput["level"],
      yearsActive: { from: season },
      ...(classes.length > 0
        ? { minorLeagueClasses: classes.map((cls) => ({ class: cls, fromYear: season })) }
        : {}),
    });
  }
  return { teams: out, leagues, excluded, droppedParentIds, unsplit };
}

/** The leagues of `mapApiTeams` that no NB league holds by MLB id yet. */
export function newLeagueInputs(
  leagues: readonly MlbLeagueInput[],
  nbLeagueMlbamIds: ReadonlySet<number>,
): MlbLeagueInput[] {
  return leagues.filter((l) => !nbLeagueMlbamIds.has(l.mlbamId));
}

// ---------------------------------------------------------------------------
// Detection against the NB era rows
// ---------------------------------------------------------------------------

/** An NB team row holding the MLB id (one per name era), as detection reads it. */
export type NbTeamEra = {
  id: Id<"teams">;
  name: string;
  location?: string;
  nameNormalized: string;
  aliases?: ReadonlyArray<string>;
  yearsActive?: { from: number; to?: number };
  parentClubs?: ReadonlyArray<ParentEntry>;
  /** The NB league the row is in: its name, and MLB's id for it when it has one. */
  league?: { name: string; mlbamId?: number };
};

type DraftOf<K extends MlbSyncSuggestion["kind"]> = Omit<
  Extract<MlbSyncSuggestion, { kind: K }>,
  "updatedAt"
>;
/** A suggestion row before the writer stamps `updatedAt`. */
export type TeamSuggestionDraft = DraftOf<"teamName"> | DraftOf<"teamParentClub">;

export type TeamDetection =
  | { state: "new"; input: MlbTeamInput; rosterWaits: false }
  | {
      state: "present";
      eraId: Id<"teams">;
      rosterWaits: false;
      suggestions: TeamSuggestionDraft[];
      /** Parent-year gap-fill: the row's whole `parentClubs` afterwards. */
      parentFill?: { teamId: Id<"teams">; parentClubs: ParentEntry[] };
      /**
       * R1b: the era of this name ended before the season and no other era
       * covers it, so it is the same team still playing: its `yearsActive`
       * becomes open (`{ from }`, no `to`).
       */
      extend?: { teamId: Id<"teams">; yearsActive: { from: number } };
    }
  | {
      state: "renamed";
      targetId: Id<"teams">;
      rosterWaits: true;
      suggestions: TeamSuggestionDraft[];
    }
  | { state: "ambiguous"; eraIds: Id<"teams">[]; rosterWaits: true };

const asLive = (era: NbTeamEra): LiveTeamForSuggestion => ({
  nameNormalized: era.nameNormalized,
  ...(era.aliases ? { aliases: era.aliases } : {}),
  ...(era.parentClubs ? { parentClubs: era.parentClubs } : {}),
});

/** Does MLB's name for the team (split or whole) read as this NB row's own name or alias? */
export function eraAnswersToName(era: NbTeamEra, input: MlbTeamInput): boolean {
  const base = { kind: "teamName" as const, targetId: era.id, season: input.season, updatedAt: 0 };
  const joined = suggestionStillHolds(
    {
      ...base,
      mlbName: input.name,
      ...(input.location ? { mlbLocation: input.location } : {}),
    },
    asLive(era),
  );
  if (!joined) return true;
  // The API's own full name (a Spanish split reads differently joined).
  return !suggestionStillHolds({ ...base, mlbName: input.apiName }, asLive(era));
}

/** Is MLB's name for the team this NB row's own (primary) name, not merely one of its aliases? */
function eraIsNamed(era: NbTeamEra, input: MlbTeamInput): boolean {
  const own: LiveTeamForSuggestion = { nameNormalized: era.nameNormalized };
  const base = { kind: "teamName" as const, targetId: era.id, season: input.season, updatedAt: 0 };
  const joined = !suggestionStillHolds(
    {
      ...base,
      mlbName: input.name,
      ...(input.location ? { mlbLocation: input.location } : {}),
    },
    own,
  );
  return joined || !suggestionStillHolds({ ...base, mlbName: input.apiName }, own);
}

/**
 * Is this NB era in the league MLB lists the team under? By the league's MLB id
 * when both sides have one, else by the league's name (AL and NL fold into
 * NB's one MLB league, which carries no MLB id of its own). An era with no
 * league is in none.
 */
export function eraInLeague(era: NbTeamEra, input: MlbTeamInput): boolean {
  if (!era.league) return false;
  if (era.league.mlbamId !== undefined && input.leagueMlbamId !== undefined) {
    // NEO-679: the WBC qualifiers (159) fold into the WBC (160), the one NB league row.
    const fold = (id: number): number => (WBC_LEAGUE_IDS.has(id) ? 160 : id);
    return fold(era.league.mlbamId) === fold(input.leagueMlbamId);
  }
  return input.leagueName !== undefined && normName(era.league.name) === normName(input.leagueName);
}

/** The era a rename is raised against: the open era with the latest start, else the latest to end. */
function currentEra(eras: readonly NbTeamEra[]): NbTeamEra {
  const rank = (e: NbTeamEra): [number, number] => [
    e.yearsActive?.to === undefined ? 1 : 0,
    e.yearsActive?.to ?? e.yearsActive?.from ?? 0,
  ];
  return [...eras].sort((a, b) => {
    const [ao, at] = rank(a);
    const [bo, bt] = rank(b);
    if (ao !== bo) return bo - ao;
    if (at !== bt) return bt - at;
    const af = a.yearsActive?.from ?? 0;
    const bf = b.yearsActive?.from ?? 0;
    return bf - af || String(a.id).localeCompare(String(b.id));
  })[0];
}

const covers = (e: ParentEntry, year: number): boolean =>
  e.fromYear <= year && (e.toYear === undefined || e.toYear >= year);

/**
 * The parent-club question for a present team, in season `input.season`:
 *  - MLB's parent resolves to an NB club and the row has a covering entry for
 *    another club (or MLB names none and the row has one) -> a suggestion;
 *  - the row has no entry covering the season -> a gap-fill of `{S, S}` (or an
 *    extension of the same club's entry that ended the season before);
 *  - the covering entry already names that club -> nothing.
 * A parent MLB names that no NB era resolves (`unresolved`) is no opinion.
 */
function parentCheck(
  era: NbTeamEra,
  input: MlbTeamInput,
  erasByMlbId: ReadonlyMap<number, readonly ParentEra[]>,
): { suggestion?: DraftOf<"teamParentClub">; fill?: ParentEntry[] } {
  const season = input.season;
  const covering = (era.parentClubs ?? []).filter((c) => covers(c, season));
  // A parent the response names but does not carry: unknown, never "none".
  if (input.parentUnknown) return {};
  if (input.parentMlbId === undefined) {
    return covering.length > 0
      ? { suggestion: { kind: "teamParentClub", targetId: era.id, season } }
      : {};
  }
  const { entries } = resolveParents(
    [
      {
        parentMlbId: input.parentMlbId,
        ...(input.parentName ? { parentName: input.parentName } : {}),
        fromYear: season,
        toYear: season,
      },
    ],
    erasByMlbId,
    season,
  );
  const parentTeamId = entries[0]?.parentTeamId;
  if (parentTeamId === undefined) return {};
  if (covering.some((c) => c.parentTeamId === parentTeamId)) return {};
  if (covering.length > 0) {
    return {
      suggestion: { kind: "teamParentClub", targetId: era.id, season, mlbParentTeamId: parentTeamId },
    };
  }
  const existing = era.parentClubs ?? [];
  const extendAt = existing.findIndex(
    (c) => c.parentTeamId === parentTeamId && c.toYear === season - 1,
  );
  const next: ParentEntry[] =
    extendAt >= 0
      ? existing.map((c, i) => (i === extendAt ? { ...c, toYear: season } : { ...c }))
      : [...existing.map((c) => ({ ...c })), { parentTeamId, fromYear: season, toYear: season }];
  return { fill: next };
}

/**
 * What the night does with one API team, given the NB era rows that hold its
 * MLB id (`eras`, possibly empty) and the NB era rows of every MLB club by MLB
 * id (`parentErasByMlbId`, for the parent check).
 */
export function detectTeam(
  input: MlbTeamInput,
  eras: readonly NbTeamEra[],
  parentErasByMlbId: ReadonlyMap<number, readonly ParentEra[]>,
): TeamDetection {
  if (eras.length === 0) return { state: "new", input, rosterWaits: false };
  const renamedOn = (target: NbTeamEra): TeamDetection => {
    const draft: DraftOf<"teamName"> = {
      kind: "teamName",
      targetId: target.id,
      season: input.season,
      ...(input.location ? { mlbLocation: input.location } : {}),
      mlbName: input.name,
    };
    return { state: "renamed", targetId: target.id, rosterWaits: true, suggestions: [draft] };
  };
  const matching = eras.filter((e) => eraAnswersToName(e, input));
  if (matching.length === 0) return renamedOn(currentEra(eras));
  // The season decides among the eras that answer to the name, a lone one
  // included: a stint is never written into an era that ended before it.
  let covering = matching.filter((e) => eraCoversYear(e.yearsActive, input.season));
  let extend: { teamId: Id<"teams">; yearsActive: { from: number } } | undefined;
  if (covering.length === 0 && matching.length === 1) {
    // The only era that answers ended before the season. Another era of the id
    // that covers it is the live row under an older name: the name changed.
    const live = eras.filter((e) => eraCoversYear(e.yearsActive, input.season));
    if (live.length > 0) return renamedOn(currentEra(live));
    // No other era covers it: the same name, still playing (R1b). Its years
    // open, and it is the era the night works with.
    const only = matching[0];
    const years = only.yearsActive;
    if (eraIsNamed(only, input) && years && years.to !== undefined && years.to < input.season) {
      covering = [only];
      extend = { teamId: only.id, yearsActive: { from: years.from } };
    }
  }
  // Several eras of one name answer for the season (the same name in two
  // leagues): the league MLB lists the team in tells them apart (R1a). Exactly
  // one in that league is the row; none or several stays a question.
  if (covering.length > 1) {
    const inLeague = covering.filter((e) => eraInLeague(e, input));
    if (inLeague.length === 1) covering = inLeague;
  }
  if (covering.length !== 1) {
    return { state: "ambiguous", eraIds: matching.map((e) => e.id), rosterWaits: true };
  }
  const era = covering[0];
  const parent = parentCheck(era, input, parentErasByMlbId);
  return {
    state: "present",
    eraId: era.id,
    rosterWaits: false,
    suggestions: parent.suggestion ? [parent.suggestion] : [],
    ...(parent.fill ? { parentFill: { teamId: era.id, parentClubs: parent.fill } } : {}),
    ...(extend ? { extend } : {}),
  };
}
