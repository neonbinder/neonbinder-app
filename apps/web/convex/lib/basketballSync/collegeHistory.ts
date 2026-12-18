/**
 * NEO-835 (D6) - the one-time college basketball history's pure half: the
 * working blob a run keeps in file storage, which school-seasons count, and the
 * plan (who each person is, what the run record lists).
 *
 * The same-player rule is not here: `resolveHistory` (`samePerson.ts`) decides,
 * and `resolveBothFiles` (`bothFiles.ts`) for a person in both genders' files.
 * Every season is the file's label L, the season's ending year.
 */
import type { CollegeGameRosterPair, CollegePlayerCoreRow } from "../../adapters/sportsdataverse";
import type { Id } from "../../_generated/dataModel";
import { rosterNameIsUsable } from "../../mlbSyncWrites";
import { normalizePlayerName } from "../../players";
import { applyUndatedFill, planUndatedFill, type StoredStint } from "../collegeSync/stints";
import { resolveBothFiles, type CollegeFile } from "./bothFiles";
import { COLLEGE_LEAGUE_PASSES } from "./college";
import type { CollegeBasketballLeague } from "./collegeRosterSource";
import { foldCareer, type BioRow, type CollegeGender, type IdHolders, type NbPro, type SchoolSeasonRow } from "./samePerson";
import { BASKETBALL_HISTORY_LISTED_MAX, type CollegeRosterHistory } from "./state";

// ---------------------------------------------------------------------------
// Which school-seasons count
// ---------------------------------------------------------------------------

/**
 * Schools that have left Division I, by ESPN id, with the label of their last
 * season in it. The load is every D1 roster player, so a later season is left
 * out and counted. A school on today's D1 list is not here and keeps them all.
 * Checked 2026-12-18 against the public D1 membership history and the schedules
 * in the files.
 */
export const FORMER_D1_LAST_LABEL: ReadonlyMap<string, number> = new Map([
  ["2598", 2026], // Saint Francis (PA)
  ["42", 2023], // Hartford
  ["2597", 2023], // St. Francis Brooklyn
  ["2113", 2011], // Centenary (LA)
  ["2542", 2019], // Savannah State
  ["2736", 2010], // Winston-Salem State
  ["3", 2006], // Birmingham-Southern
  ["2417", 2003], // Morris Brown
]);

// ---------------------------------------------------------------------------
// The working blob
// ---------------------------------------------------------------------------

type SeasonEntry = CollegeRosterHistory["seasons"][number];

/** The seasons left out at one school. `games` is the source's rows: a D1 school has far more than a visitor. */
export type SkippedSchool = {
  code: string;
  why: "not linked" | "left Division I";
  firstSeason: number;
  lastSeason: number;
  /** Player-seasons. */
  rows: number;
  games: number;
};

/** Tuples, because a men's load holds about 130,000 of them. `school` indexes `schools`. */
type RowTuple = [athleteId: string, label: number, school: number, games: number, jersey: string, name: string];
/** The newest value each field has had in any season's file: all that the rule reads. */
type BioTuple = [label: number, birthDate: string, birthCity: string, birthState: string, heightInches: number];

const BLOB_SHAPE = "college-basketball-history-2";

type FileRows = {
  schools: Array<{ code: string; teamId: Id<"teams"> }>;
  rows: RowTuple[];
  bios: Record<string, BioTuple>;
};

export type HistoryRows = FileRows & {
  shape: typeof BLOB_SHAPE;
  phase: "rows";
  /** One entry per season read, oldest first: a season is in the blob whole or not at all. */
  seasons: SeasonEntry[];
  skipped: SkippedSchool[];
  /** The other gender's file of the same seasons: read to find the people in both, never written from. */
  other: FileRows;
};

/** One person to write. `playerId` is the NB pro he is, of either gender's league. */
export type HistoryPerson = {
  athleteIds: string[];
  name: string;
  birthDate?: string;
  playerId?: Id<"players">;
  seasons: Array<{ label: number; teamId: Id<"teams"> }>;
};

export type HistoryReport = {
  counts: Record<string, number>;
  /** What an operator reads: one line per finding. */
  lines: string[];
  waiting: CollegeRosterHistory["waiting"];
  waitingTotal: number;
};

export type HistoryPlan = {
  shape: typeof BLOB_SHAPE;
  phase: "plan";
  seasons: SeasonEntry[];
  people: HistoryPerson[];
  report: HistoryReport;
};

export type HistoryBlob = HistoryRows | HistoryPlan;

export const emptyHistoryRows = (): HistoryRows => ({
  shape: BLOB_SHAPE,
  phase: "rows",
  seasons: [],
  schools: [],
  rows: [],
  bios: {},
  skipped: [],
  other: { schools: [], rows: [], bios: {} },
});

/** The blob, read back; `null` when it is not this version's shape. */
export function parseHistoryBlob(text: string): HistoryBlob | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || (value as { shape?: unknown }).shape !== BLOB_SHAPE) return null;
  return value as HistoryBlob;
}

// ---------------------------------------------------------------------------
// Collect: one season into the blob
// ---------------------------------------------------------------------------

const nameIsUsable = (name: string): boolean => rosterNameIsUsable(name) && normalizePlayerName(name) !== "";

/**
 * `blob` with one season added. Only schools linked in NB are kept, and a
 * former D1 school only up to its last D1 season: the rest is dropped here,
 * before anybody is resolved, so a season outside Division I never decides who
 * is whom. Seasons are added oldest first.
 */
export function addSeason(
  blob: HistoryRows,
  season: {
    label: number;
    pairs: ReadonlyArray<CollegeGameRosterPair>;
    core: ReadonlyArray<CollegePlayerCoreRow>;
    linked: ReadonlyMap<string, Id<"teams">>;
    /** Rows of the two files nobody could read. */
    unreadable: number;
  },
): HistoryRows {
  const { label, linked } = season;
  const schools = [...blob.schools];
  const indexOf = new Map(schools.map((s, i) => [`${s.code}:${s.teamId}`, i]));
  const skipped = new Map(blob.skipped.map((s) => [`${s.code}:${s.why}`, { ...s }]));
  const rows: RowTuple[] = [];
  const teams = new Set<string>();
  let held = 0;
  let skippedSeasons = 0;
  for (const p of season.pairs) {
    if (!nameIsUsable(p.fullName)) {
      held += 1;
      continue;
    }
    const last = FORMER_D1_LAST_LABEL.get(p.teamId);
    const teamId = linked.get(p.teamId);
    const why = last !== undefined && label > last ? "left Division I" : teamId === undefined ? "not linked" : undefined;
    if (why !== undefined || teamId === undefined) {
      skippedSeasons += 1;
      const key = `${p.teamId}:${why}`;
      const seen = skipped.get(key);
      if (seen) {
        seen.firstSeason = Math.min(seen.firstSeason, label);
        seen.lastSeason = Math.max(seen.lastSeason, label);
        seen.rows += 1;
        seen.games += p.gameRows;
      } else {
        skipped.set(key, {
          code: p.teamId,
          why: why ?? "not linked",
          firstSeason: label,
          lastSeason: label,
          rows: 1,
          games: p.gameRows,
        });
      }
      continue;
    }
    const key = `${p.teamId}:${teamId}`;
    let school = indexOf.get(key);
    if (school === undefined) {
      school = schools.length;
      schools.push({ code: p.teamId, teamId });
      indexOf.set(key, school);
    }
    teams.add(p.teamId);
    rows.push([p.athleteId, label, school, p.gameRows, p.jersey ?? "", p.fullName]);
  }

  // The rule takes each field from the newest file that fills it, so one merged bio per id says the same.
  const bios = { ...blob.bios };
  for (const b of season.core) {
    if (!b.birthDate && !b.birthCity && !b.birthState && !b.heightInches) continue;
    const was = bios[b.athleteId] ?? [label, "", "", "", 0];
    bios[b.athleteId] = [
      label,
      b.birthDate || was[1],
      b.birthCity || was[2],
      b.birthState || was[3],
      b.heightInches || was[4],
    ];
  }

  return {
    ...blob,
    seasons: [
      ...blob.seasons,
      {
        season: label,
        outcome: "ok",
        rosterRows: rows.length,
        teams: teams.size,
        counts: { fetched: 2, unusableNames: held, unreadableRows: season.unreadable, skippedPlayerSeasons: skippedSeasons },
        failures: [],
      },
    ],
    schools,
    rows: [...blob.rows, ...rows],
    bios,
    skipped: [...skipped.values()],
  };
}

/** `blob` with one season of the other gender's file beside it, kept by the same rules. */
export function addOtherFile(blob: HistoryRows, season: Parameters<typeof addSeason>[1]): HistoryRows {
  const { schools, rows, bios } = addSeason({ ...emptyHistoryRows(), ...blob.other }, season);
  return { ...blob, other: { schools, rows, bios } };
}

// ---------------------------------------------------------------------------
// Resolve: the blob as people to write
// ---------------------------------------------------------------------------

/** An NB pro as the rule reads him, and the name he is listed under. */
export type HistoryPro = NbPro & { name: string };

/** `2007-2010, 2012`. */
export function labelRanges(labels: Iterable<number>): string {
  const sorted = [...new Set(labels)].sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  for (const label of sorted) {
    const last = out[out.length - 1];
    if (last && last[1] === label - 1) last[1] = label;
    else out.push([label, label]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(", ");
}

const add = (counts: Record<string, number>, key: string, n = 1) => void (counts[key] = (counts[key] ?? 0) + n);

/** One gender's tuples as the rule reads them. */
function fileOf(gender: CollegeGender, { schools, rows, bios }: FileRows): CollegeFile {
  return {
    rows: rows.map(
      ([athleteId, label, school, games, jersey, name]): SchoolSeasonRow => ({
        gender,
        athleteId,
        name,
        label,
        school: schools[school].code,
        rows: games,
        ...(jersey ? { jersey } : {}),
      }),
    ),
    bios: Object.entries(bios).map(
      ([athleteId, [label, birthDate, birthCity, birthState, heightInches]]): BioRow => ({
        gender,
        athleteId,
        label,
        ...(birthDate ? { birthDate } : {}),
        ...(birthCity ? { birthCity } : {}),
        ...(birthState ? { birthState } : {}),
        ...(heightInches ? { heightInches } : {}),
      }),
    ),
  };
}

/** Each gender's ids under a pro's name: the only ones whose NB holder the plan has to know. */
export function idsBesidePros(
  league: CollegeBasketballLeague,
  blob: HistoryRows,
  pros: ReadonlyArray<HistoryPro>,
): Record<CollegeBasketballLeague, string[]> {
  const proNames = new Set(pros.flatMap((p) => [p.nameNormalized, ...(p.aliases ?? []).map(normalizePlayerName)]));
  const idsIn = ({ rows }: FileRows) => [
    ...new Set(rows.flatMap(([id, , , , , name]) => (proNames.has(normalizePlayerName(name)) ? [id] : []))),
  ];
  const [mine, theirs] = [idsIn(blob), idsIn(blob.other)];
  return league === "mcbb" ? { mcbb: mine, wcbb: theirs } : { mcbb: theirs, wcbb: mine };
}

/**
 * Who everybody is (`resolveBothFiles`, over every season and every pro at once),
 * and what the record lists. `pros` holds both pro leagues' players, `holders`
 * the NB players who hold the ids of `idsBesidePros`.
 */
export function planHistory(
  league: CollegeBasketballLeague,
  blob: HistoryRows,
  pros: ReadonlyArray<HistoryPro>,
  holders: IdHolders = new Map(),
): HistoryPlan {
  const { gender } = COLLEGE_LEAGUE_PASSES[league];
  const teamOf = new Map(
    blob.rows.map(([, label, school]) => [`${label}:${blob.schools[school].code}`, blob.schools[school].teamId]),
  );
  const resolved = resolveBothFiles({
    mine: fileOf(gender, blob),
    theirs: fileOf(gender === "men" ? "women" : "men", blob.other),
    pros,
    holders,
  });

  const proOf = new Map(pros.map((p) => [p.playerId, p]));
  const personOf = new Map(resolved.people.flatMap((p) => p.athleteIds.map((id) => [id, p] as const)));
  const strayOf = new Map(resolved.strayCollegeSeasons.map((s) => [s.athleteIds[0], s.seasons]));
  const proName = (playerId: string) => `${proOf.get(playerId)?.name ?? "?"} (${playerId})`;
  const whoIs = (athleteIds: ReadonlyArray<string>) =>
    `${personOf.get(athleteIds[0])?.name ?? "?"}, college ${athleteIds.join("+")}`;
  const places = (seasons: ReadonlyArray<{ label: number; school: string }>) =>
    seasons.map((s) => `${s.label} at ${s.school}`).join(", ");

  const counts: Record<string, number> = {
    people: resolved.people.length,
    idsFolded: personOf.size - resolved.people.length,
    prosProven: 0,
    prosWithNoSeason: 0,
    unprovenPros: resolved.unprovenPros.length,
    spareCollegeIds: resolved.spareIds.length,
    sharedIdsOtherName: resolved.sharedIdOtherName.length,
    inBothFiles: resolved.inBothFiles,
    leftOutOtherFile: resolved.leftOut.length,
    idsOnAnotherPlayer: resolved.heldElsewhere.length,
    straySeasons: 0,
    contradictingStints: 0,
    schoolsNotLinked: 0,
    seasonsAfterLeavingD1: 0,
  };
  const lines: string[] = [];
  for (const u of resolved.unprovenPros) {
    const labels = labelRanges(personOf.get(u.athleteIds[0])?.seasons.map((s) => s.label) ?? []);
    lines.push(`Unproven pro (${u.why}): ${whoIs(u.athleteIds)}, ${labels}, beside ${u.playerIds.map(proName).join(", ")}`);
  }
  for (const s of resolved.spareIds) {
    lines.push(`Second college id of a pro (${s.proof}): ${whoIs(s.athleteIds)}, added to ${proName(s.playerId)}`);
  }
  for (const h of resolved.heldElsewhere) {
    lines.push(
      `Already on another player: ${h.name}, college ${h.athleteIds.join("+")}, is on NB player ${h.heldBy.join(", ")}; ` +
        `the proof that he is ${proName(h.playerId)} is not used`,
    );
  }
  for (const s of resolved.sharedIdOtherName) {
    lines.push(`Shared id, other name: ${whoIs([s.athleteId])}, and NB's ${proName(s.playerId)}`);
  }
  for (const l of resolved.leftOut) {
    lines.push(
      `Left out, ${l.by}: ${l.name}, college ${l.athleteIds.join("+")}, ${places(l.seasons)}; the same id and name is ` +
        (l.playerId ? proName(l.playerId) : `in the ${gender === "men" ? "women's" : "men's"} file`),
    );
  }
  for (const s of resolved.strayCollegeSeasons) {
    add(counts, "straySeasons", s.seasons.length);
    lines.push(`Stray college season, not written: ${whoIs(s.athleteIds)}, ${places(s.seasons)}, for ${proName(s.playerId)}`);
  }

  const people: HistoryPerson[] = [];
  for (const p of resolved.people) {
    const playerId = p.pro?.playerId ?? p.otherFilePro;
    if (p.otherFilePro !== undefined) {
      add(counts, "prosOfOtherGender");
      if (p.seasons.length === 0) continue;
    }
    if (p.pro) {
      const pro = p.pro.playerId;
      add(counts, "prosProven");
      // "own id" counts under `prosByOwnId`.
      add(counts, `prosBy${p.pro.proof.replace(/(?:^| )(\w)/g, (_, c: string) => c.toUpperCase())}`);
      const his = new Set([...p.seasons, ...(strayOf.get(p.athleteIds[0]) ?? [])].map((s) => s.school));
      for (const stint of proOf.get(pro)?.collegeStints ?? []) {
        if (his.has(stint.school)) continue;
        add(counts, "contradictingStints");
        const years = stint.fromYear === undefined ? "undated" : `${stint.fromYear}-${stint.toYear ?? ""}`;
        lines.push(
          `NB stint at another school: ${proName(pro)} has ${stint.school} ${years}; the files have ${places(p.seasons) || "none"}`,
        );
      }
      if (p.seasons.length === 0) {
        add(counts, "prosWithNoSeason");
        continue;
      }
    }
    people.push({
      athleteIds: [...p.athleteIds],
      name: p.name,
      ...(p.birthDate ? { birthDate: p.birthDate } : {}),
      ...(playerId ? { playerId: playerId as Id<"players"> } : {}),
      seasons: p.seasons.map((s) => ({
        label: s.label,
        teamId: teamOf.get(`${s.label}:${s.school}`) as Id<"teams">,
      })),
    });
  }

  const bySize = [...blob.skipped].sort((a, b) => b.games - a.games || a.code.localeCompare(b.code));
  const unlinked = bySize.filter((s) => s.why === "not linked");
  for (const s of bySize) {
    if (s.why === "not linked") continue;
    add(counts, "seasonsAfterLeavingD1", s.rows);
    lines.push(
      `Left Division I after ${FORMER_D1_LAST_LABEL.get(s.code)}: school ${s.code}, seasons ${s.firstSeason}-${s.lastSeason} skipped, ${s.rows} player-seasons`,
    );
  }
  counts.schoolsNotLinked = unlinked.length;
  return {
    shape: BLOB_SHAPE,
    phase: "plan",
    seasons: blob.seasons,
    people,
    report: {
      counts,
      lines,
      // Most games first, so a D1 school that should have been linked is at the top.
      waiting: unlinked.slice(0, BASKETBALL_HISTORY_LISTED_MAX).map((s) => ({
        espnTeamId: s.code,
        team: `ESPN college team ${s.code}, ${s.games} game rows`,
        firstSeason: s.firstSeason,
        lastSeason: s.lastSeason,
        rows: s.rows,
      })),
      waitingTotal: unlinked.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Write: one person's career
// ---------------------------------------------------------------------------

/**
 * `career` with a person's seasons in it, exactly as the nightly would leave it
 * had it read them in order: a school's one undated stint gets the first season
 * (`planUndatedFill`), every other season goes through the two-year stint rule
 * (`foldCareer`). The same career back when it already holds them all.
 */
export function careerWithSeasons(
  career: ReadonlyArray<StoredStint>,
  seasons: ReadonlyArray<{ label: number; teamId: Id<"teams"> }>,
): StoredStint[] {
  let next = [...career];
  for (const { label, teamId } of [...seasons].sort((a, b) => a.label - b.label)) {
    const fill = planUndatedFill(next, { teamId, season: label, span: 1 });
    next =
      (fill && applyUndatedFill(next, fill, { teamId })) ??
      foldCareer(next, [{ label, school: teamId }], () => teamId).career;
  }
  return next;
}
