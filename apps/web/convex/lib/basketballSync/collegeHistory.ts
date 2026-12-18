/**
 * NEO-835 (D6) - the one-time college basketball history's pure half: what a run
 * gathers season by season, which school-seasons count, and the plan (who each
 * person is, what the run record lists). `historyFile.ts` is how it is stored.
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
import { compareIds } from "./samePersonRecords";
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
// What a run gathers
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
export type RowTuple = [athleteId: string, label: number, school: number, games: number, jersey: string, name: string];
/** The newest value each field has had in any season's file: all that the rule reads. */
export type BioTuple = [label: number, birthDate: string, birthCity: string, birthState: string, heightInches: number];

type FileRows = {
  schools: Array<{ code: string; teamId: Id<"teams"> }>;
  rows: RowTuple[];
  bios: Record<string, BioTuple>;
};

export type HistoryRows = FileRows & {
  /** One entry per season read, oldest first: a season is here whole or not at all. */
  seasons: SeasonEntry[];
  skipped: SkippedSchool[];
  /** The other gender's file of the same seasons: read to find the people in both, never written from. */
  other: FileRows;
};

type BothFiles<T> = [mine: T, theirs: T];

/** A whole load, read a season at a time and as often as asked: it is never in memory at once. */
export type HistoryLoad = {
  /** Everything but the rows and bios, which are empty here. */
  head: HistoryRows;
  rows(): Iterable<BothFiles<RowTuple[]>>;
  bios(): Iterable<BothFiles<Record<string, BioTuple>>>;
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

export const emptyHistoryRows = (): HistoryRows => ({
  seasons: [],
  schools: [],
  rows: [],
  bios: {},
  skipped: [],
  other: { schools: [], rows: [], bios: {} },
});

// ---------------------------------------------------------------------------
// Collect: one season
// ---------------------------------------------------------------------------

/** The rule takes each field from the newest file that fills it, so one merged bio per id says the same. */
export const mergeBio = (was: BioTuple | undefined, now: BioTuple): BioTuple =>
  was ? [now[0], now[1] || was[1], now[2] || was[2], now[3] || was[3], now[4] || was[4]] : now;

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

  const bios = { ...blob.bios };
  for (const b of season.core) {
    if (!b.birthDate && !b.birthCity && !b.birthState && !b.heightInches) continue;
    const now: BioTuple = [label, b.birthDate ?? "", b.birthCity ?? "", b.birthState ?? "", b.heightInches ?? 0];
    bios[b.athleteId] = mergeBio(bios[b.athleteId], now);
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
// Resolve: the rows as people to write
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

/**
 * The most rows the rule is given at once. It builds several objects per row, so
 * this, and not the size of the load, bounds its memory. Each part reads the
 * load through once more, so a much smaller one costs time. A men's load is
 * 131,000 rows, and the most common name has 34.
 */
export const HISTORY_ROWS_PER_PART = 20_000;

/** The load split into parts the rule can be given one at a time (`splitByName`). */
export type HistoryParts = {
  /** The part each athlete id is in. An id of the other file that nobody in this one could be is in none. */
  partOf: BothFiles<Map<string, number>>;
  pros: HistoryPro[][];
  /** Each gender's ids under a pro's name: the only ones whose NB holder the plan has to know. */
  besidePros: Record<CollegeBasketballLeague, string[]>;
};

/**
 * Parts with the same answers as the whole load at once. The rule only ever
 * compares people who share a name, or a pro with the people of his names and of
 * his own ids, so ids and pros joined by those stay together. Most of the other
 * file is in no part: it shares no name with this one.
 */
export function splitByName(
  league: CollegeBasketballLeague,
  load: HistoryLoad,
  pros: ReadonlyArray<HistoryPro>,
  rowsPerPart = HISTORY_ROWS_PER_PART,
): HistoryParts {
  /** Each name points at another of its group; the group's root points at itself. */
  const parent: number[] = [];
  const rowsOf: number[] = [];
  const indexOf = new Map<string, number>();
  const nameAt = (normalized: string): number => {
    let at = indexOf.get(normalized);
    if (at === undefined) {
      at = parent.push(parent.length) - 1;
      rowsOf.push(0);
      indexOf.set(normalized, at);
    }
    return at;
  };
  const rootOf = (at: number): number => {
    while (parent[at] !== at) at = parent[at] = parent[parent[at]];
    return at;
  };
  const join = (a: number, b: number) => void (parent[rootOf(a)] = rootOf(b));

  const namesOfPro = pros.map((p) => [p.nameNormalized, ...(p.aliases ?? []).map(normalizePlayerName)].map(nameAt));
  const isProName = new Set(namesOfPro.flat());
  const files = [0, 1].map(() => ({ nameOf: new Map<string, number>(), besidePros: new Set<string>() }));
  for (const season of load.rows()) {
    season.forEach((rows, i) => {
      const { nameOf, besidePros } = files[i];
      for (const [athleteId, , , , , name] of rows) {
        const at = nameAt(normalizePlayerName(name));
        rowsOf[at] += 1;
        if (isProName.has(at)) besidePros.add(athleteId);
        // An id's rows can spell his name several ways, and any of them may become his.
        const first = nameOf.get(athleteId);
        if (first === undefined) nameOf.set(athleteId, at);
        else if (first !== at) join(first, at);
      }
    });
  }
  pros.forEach((pro, i) => {
    const [own, ...more] = namesOfPro[i];
    const ofHisIds = pro.athleteIds.flatMap((id) => files.map((f) => f.nameOf.get(id)).filter((at) => at !== undefined));
    for (const at of [...more, ...ofHisIds]) join(own, at);
  });

  const size = new Map<number, number>();
  rowsOf.forEach((n, at) => size.set(rootOf(at), (size.get(rootOf(at)) ?? 0) + n));
  const partOfName = new Map<number, number>();
  const parts: HistoryPro[][] = [];
  let held = 0;
  const [mine, theirs] = files.map(({ nameOf }, i) => {
    const partOf = new Map<string, number>();
    for (const [athleteId, at] of nameOf) {
      const root = rootOf(at);
      let part = partOfName.get(root);
      if (part === undefined) {
        if (i === 1) continue;
        const n = size.get(root) ?? 0;
        if (parts.length === 0 || held + n > rowsPerPart) {
          parts.push([]);
          held = 0;
        }
        held += n;
        part = parts.length - 1;
        partOfName.set(root, part);
      }
      partOf.set(athleteId, part);
    }
    return partOf;
  });
  pros.forEach((pro, i) => {
    const part = partOfName.get(rootOf(namesOfPro[i][0]));
    if (part !== undefined) parts[part].push(pro);
  });
  const [his, hers] = [mine, theirs].map((partOf, i) => [...files[i].besidePros].filter((id) => partOf.has(id)));
  return {
    partOf: [mine, theirs],
    pros: parts,
    besidePros: league === "mcbb" ? { mcbb: his, wcbb: hers } : { mcbb: hers, wcbb: his },
  };
}

/** One part's rows of both files, and one merged bio for each id it has one of. */
function readPart(load: HistoryLoad, partOf: HistoryParts["partOf"], part: number): BothFiles<FileRows> {
  const files: BothFiles<FileRows> = [
    { schools: load.head.schools, rows: [], bios: {} },
    { schools: load.head.other.schools, rows: [], bios: {} },
  ];
  for (const season of load.rows()) {
    season.forEach((rows, i) => {
      for (const row of rows) if (partOf[i].get(row[0]) === part) files[i].rows.push(row);
    });
  }
  for (const season of load.bios()) {
    season.forEach((bios, i) => {
      const held = files[i].bios;
      for (const [id, bio] of Object.entries(bios)) if (partOf[i].get(id) === part) held[id] = mergeBio(held[id], bio);
    });
  }
  return files;
}

/** The record's lists, in the order it gives them. Within one, the lowest college id first. */
const LISTS = ["unproven", "spare", "held elsewhere", "shared id", "left out", "stray", "other stint"] as const;

/**
 * Who everybody is (`resolveBothFiles`, over every season and every pro, a part
 * at a time): each part's people go to `onPeople`, and what the record lists
 * comes back. The parts hold both pro leagues' players; `holders` are the NB
 * players who hold the ids of `besidePros`.
 */
export function planHistory(
  league: CollegeBasketballLeague,
  load: HistoryLoad,
  parts: HistoryParts,
  holders: IdHolders,
  onPeople: (people: HistoryPerson[]) => void,
): HistoryReport {
  const { gender } = COLLEGE_LEAGUE_PASSES[league];
  const proOf = new Map(parts.pros.flat().map((p) => [p.playerId, p]));
  const proName = (playerId: string) => `${proOf.get(playerId)?.name ?? "?"} (${playerId})`;
  const places = (seasons: ReadonlyArray<{ label: number; school: string }>) =>
    seasons.map((s) => `${s.label} at ${s.school}`).join(", ");

  const counts: Record<string, number> = {
    people: 0,
    idsFolded: 0,
    prosProven: 0,
    prosWithNoSeason: 0,
    unprovenPros: 0,
    spareCollegeIds: 0,
    sharedIdsOtherName: 0,
    inBothFiles: 0,
    leftOutOtherFile: 0,
    idsOnAnotherPlayer: 0,
    straySeasons: 0,
    contradictingStints: 0,
    schoolsNotLinked: 0,
    seasonsAfterLeavingD1: 0,
  };
  const found: Array<{ list: number; athleteId: string; line: string }> = [];
  const note = (list: (typeof LISTS)[number], athleteId: string, line: string) =>
    void found.push({ list: LISTS.indexOf(list), athleteId, line });
  parts.pros.forEach((pros, part) => {
    const [mine, theirs] = readPart(load, parts.partOf, part);
    const teamOf = new Map(
      mine.rows.map(([, label, school]) => [`${label}:${mine.schools[school].code}`, mine.schools[school].teamId]),
    );
    const resolved = resolveBothFiles({
      mine: fileOf(gender, mine),
      theirs: fileOf(gender === "men" ? "women" : "men", theirs),
      pros,
      holders,
    });
    const people: HistoryPerson[] = [];
    const personOf = new Map(resolved.people.flatMap((p) => p.athleteIds.map((id) => [id, p] as const)));
    const strayOf = new Map(resolved.strayCollegeSeasons.map((s) => [s.athleteIds[0], s.seasons]));
    const whoIs = (athleteIds: ReadonlyArray<string>) =>
      `${personOf.get(athleteIds[0])?.name ?? "?"}, college ${athleteIds.join("+")}`;

    add(counts, "people", resolved.people.length);
    add(counts, "idsFolded", personOf.size - resolved.people.length);
    add(counts, "unprovenPros", resolved.unprovenPros.length);
    add(counts, "spareCollegeIds", resolved.spareIds.length);
    add(counts, "sharedIdsOtherName", resolved.sharedIdOtherName.length);
    add(counts, "inBothFiles", resolved.inBothFiles);
    add(counts, "leftOutOtherFile", resolved.leftOut.length);
    add(counts, "idsOnAnotherPlayer", resolved.heldElsewhere.length);
    for (const u of resolved.unprovenPros) {
      const labels = labelRanges(personOf.get(u.athleteIds[0])?.seasons.map((s) => s.label) ?? []);
      note("unproven", u.athleteIds[0], `Unproven pro (${u.why}): ${whoIs(u.athleteIds)}, ${labels}, beside ${u.playerIds.map(proName).join(", ")}`);
    }
    for (const s of resolved.spareIds) {
      note("spare", s.athleteIds[0], `Second college id of a pro (${s.proof}): ${whoIs(s.athleteIds)}, added to ${proName(s.playerId)}`);
    }
    for (const h of resolved.heldElsewhere) {
      note(
        "held elsewhere",
        h.athleteIds[0],
        `Already on another player: ${h.name}, college ${h.athleteIds.join("+")}, is on NB player ${h.heldBy.join(", ")}; ` +
          `the proof that he is ${proName(h.playerId)} is not used`,
      );
    }
    for (const s of resolved.sharedIdOtherName) {
      note("shared id", s.athleteId, `Shared id, other name: ${whoIs([s.athleteId])}, and NB's ${proName(s.playerId)}`);
    }
    for (const l of resolved.leftOut) {
      note(
        "left out",
        l.athleteIds[0],
        `Left out, ${l.by}: ${l.name}, college ${l.athleteIds.join("+")}, ${places(l.seasons)}; the same id and name is ` +
          (l.playerId ? proName(l.playerId) : `in the ${gender === "men" ? "women's" : "men's"} file`),
      );
    }
    for (const s of resolved.strayCollegeSeasons) {
      add(counts, "straySeasons", s.seasons.length);
      note("stray", s.athleteIds[0], `Stray college season, not written: ${whoIs(s.athleteIds)}, ${places(s.seasons)}, for ${proName(s.playerId)}`);
    }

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
          note(
            "other stint",
            p.athleteIds[0],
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
    onPeople(people);
  });
  found.sort((a, b) => a.list - b.list || compareIds(a.athleteId, b.athleteId));
  const lines = found.map((f) => f.line);

  const bySize = [...load.head.skipped].sort((a, b) => b.games - a.games || a.code.localeCompare(b.code));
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
