/**
 * NEO-835 (U7) - the college history's pure half. Every person is invented; the
 * only real ids are two schools' public ESPN ids, which the cutoff is keyed on.
 */
import { describe, expect, test } from "vitest";
import type { CollegeGameRosterPair, CollegePlayerCoreRow } from "../../adapters/sportsdataverse";
import type { Id } from "../../_generated/dataModel";
import { normalizePlayerName } from "../../players";
import {
  addSeason,
  careerWithSeasons,
  emptyHistoryRows,
  FORMER_D1_LAST_LABEL,
  labelRanges,
  planHistory,
  splitByName,
  type HistoryPerson,
  type HistoryPro,
  type HistoryRows,
} from "./collegeHistory";
import { noSeasons, openHistoryFile, peopleLine, planFile, withSeason, type StagedRows } from "./historyFile";
import { BASKETBALL_HISTORY_LISTED_MAX } from "./state";

const team = (code: string) => `team-${code}` as Id<"teams">;
const HARTFORD = "42";
const NAME = "Dexter Quillfeather";

type Pair = { id: string; team: string; name?: string; jersey?: string; games?: number };
type Season = { label: number; pairs: Pair[]; core?: Array<Partial<CollegePlayerCoreRow> & { athleteId: string }> };

function load(seasons: Season[], linked = ["9000201", "9000202", HARTFORD]): HistoryRows {
  let blob = emptyHistoryRows();
  for (const { label, pairs, core = [] } of seasons) {
    blob = addSeason(blob, {
      label,
      pairs: pairs.map(
        (p): CollegeGameRosterPair => ({
          label,
          athleteId: p.id,
          teamId: p.team,
          fullName: p.name ?? NAME,
          gameRows: p.games ?? 20,
          ...(p.jersey ? { jersey: p.jersey } : {}),
        }),
      ),
      core: core.map((c) => ({ label, ...c })),
      linked: new Map(linked.map((c) => [c, team(c)])),
      unreadable: 0,
    });
  }
  return blob;
}

const bytesOf = async (file: Blob) => new Uint8Array(await file.arrayBuffer());
/** As a step reads it: through storage. */
const stored = async (season: HistoryRows, before: StagedRows = noSeasons()) =>
  openHistoryFile(await bytesOf(withSeason(before, season))) as StagedRows;

async function plan(blob: HistoryRows, pros: HistoryPro[] = [], rowsPerPart?: number, league: "mcbb" | "wcbb" = "mcbb") {
  const load = await stored(blob);
  const people: HistoryPerson[] = [];
  const report = planHistory(league, load, splitByName(league, load, pros, rowsPerPart), new Map(), (some) => void people.push(...some));
  return { people, report };
}
const pro = (over: Partial<HistoryPro> = {}): HistoryPro => ({
  playerId: "pro1",
  name: NAME,
  nameNormalized: "dexter quillfeather",
  league: "nba",
  athleteIds: [],
  collegeStints: [],
  ...over,
});

describe("addSeason", () => {
  test("keeps linked schools, counts the rest per school, and drops a name the loader would refuse", () => {
    const blob = load([
      { label: 2003, pairs: [{ id: "1", team: "9000201" }, { id: "2", team: "9000203", games: 2 }, { id: "3", team: "9000203" }] },
      { label: 2005, pairs: [{ id: "2", team: "9000203", games: 1 }, { id: "4", team: "9000201", name: "x".repeat(500) }] },
    ]);
    expect(blob.rows.map(([id, label]) => [id, label])).toEqual([["1", 2003]]);
    expect(blob.skipped).toEqual([
      { code: "9000203", why: "not linked", firstSeason: 2003, lastSeason: 2005, rows: 3, games: 23 },
    ]);
    expect(blob.seasons.map((s) => [s.season, s.rosterRows, s.teams, s.counts.unusableNames, s.counts.skippedPlayerSeasons])).toEqual([
      [2003, 1, 1, 0, 2],
      [2005, 0, 0, 1, 1],
    ]);
  });

  test("a former D1 school is read up to its last D1 season", () => {
    const last = FORMER_D1_LAST_LABEL.get(HARTFORD) as number;
    expect(last).toBe(2023);
    const pairs = [{ id: "1", team: HARTFORD }, { id: "1", team: "9000201" }];
    const blob = load([{ label: last, pairs }, { label: last + 1, pairs }]);
    expect(blob.rows.map(([, label, school]) => [label, blob.schools[school].code])).toEqual([
      [2023, HARTFORD],
      [2023, "9000201"],
      [2024, "9000201"],
    ]);
    expect(blob.skipped).toMatchObject([{ code: HARTFORD, why: "left Division I", firstSeason: 2024, rows: 1 }]);
  });

  test("the cutoff table is the reviewed one", () => {
    expect(Object.fromEntries(FORMER_D1_LAST_LABEL)).toEqual({
      "2598": 2026, "42": 2023, "2597": 2023, "2113": 2011, "2542": 2019, "2736": 2010, "3": 2006, "2417": 2003,
    });
  });

  test("a bio keeps, field by field, the newest file that fills it", () => {
    const blob = load([
      { label: 2003, pairs: [], core: [{ athleteId: "1", birthCity: "Mirrorfield", heightInches: 78 }, { athleteId: "2" }] },
      { label: 2004, pairs: [], core: [{ athleteId: "1", birthDate: "1984-02-03", heightInches: 79 }] },
    ]);
    expect(blob.bios).toEqual({ "1": [2004, "1984-02-03", "Mirrorfield", "", 79] });
  });
});

describe("planHistory", () => {
  test("a season after a school left Division I can't join two people", async () => {
    const seasons = (school: string): Season[] => [
      { label: 2023, pairs: [{ id: "1", team: school }] },
      { label: 2024, pairs: [{ id: "2", team: school }] },
      { label: 2025, pairs: [{ id: "2", team: "9000202" }] },
    ];
    // One school, the next season: one person. Without the later season, nothing says so.
    expect((await plan(load(seasons("9000201")))).people.map((p) => p.athleteIds)).toEqual([["1", "2"]]);
    expect((await plan(load(seasons(HARTFORD)))).people.map((p) => p.athleteIds)).toEqual([["1"], ["2"]]);
  });

  test("someone seen only where no season counts is nobody", async () => {
    const { people, report } = await plan(load([{ label: 2024, pairs: [{ id: "1", team: HARTFORD }, { id: "2", team: "9000203" }] }]));
    expect(people).toEqual([]);
    expect(report.counts).toMatchObject({ people: 0, schoolsNotLinked: 1, seasonsAfterLeavingD1: 1 });
    expect(report.lines).toEqual([
      "Left Division I after 2023: school 42, seasons 2024-2024 skipped, 1 player-seasons",
    ]);
    expect(report.waiting).toEqual([
      { espnTeamId: "9000203", team: "ESPN college team 9000203, 20 game rows", firstSeason: 2024, lastSeason: 2024, rows: 1 },
    ]);
  });

  test("a pro with no season left is not in the plan, and his stray seasons are listed", async () => {
    const blob = load([{ label: 2012, pairs: [{ id: "77", team: "9000201" }] }]);
    const { people, report } = await plan(blob, [pro({ athleteIds: ["77"], firstYear: 2005 })]);
    expect(people).toEqual([]);
    expect(report.counts).toMatchObject({ people: 1, prosProven: 1, prosByOwnId: 1, prosWithNoSeason: 1, straySeasons: 1 });
    expect(report.lines).toEqual([
      `Stray college season, not written: ${NAME}, college 77, 2012 at 9000201, for ${NAME} (pro1)`,
    ]);
  });

  test("a pro's second college id is one person with him, counted and listed", async () => {
    const blob = load([
      { label: 2004, pairs: [{ id: "77", team: "9000201" }, { id: "78", team: "9000201" }], core: [{ athleteId: "77", birthDate: "1984-03-14" }] },
    ]);
    const { people, report } = await plan(blob, [
      pro({ birthDate: "1984-03-14", firstYear: 2004, collegeStints: [{ school: "9000201", fromYear: 2003, toYear: 2004 }] }),
    ]);
    expect(people).toMatchObject([
      { athleteIds: ["77", "78"], playerId: "pro1", seasons: [{ label: 2004, teamId: team("9000201") }] },
    ]);
    expect(report.counts).toMatchObject({ people: 1, prosProven: 1, spareCollegeIds: 1, unprovenPros: 0 });
    expect(report.lines).toEqual([
      `Second college id of a pro (college stint): ${NAME}, college 78, added to ${NAME} (pro1)`,
    ]);
  });

  test("an NB stint at a school the files don't give a proven pro is listed; one they do is not", async () => {
    const blob = load([{ label: 2004, pairs: [{ id: "77", team: "9000201" }] }]);
    const { people, report } = await plan(blob, [
      pro({
        athleteIds: ["77"],
        firstYear: 2004,
        collegeStints: [{ school: "9000201", fromYear: 2003, toYear: 2004 }, { school: "9000299", fromYear: 2000, toYear: 2001 }],
      }),
    ]);
    expect(people).toMatchObject([{ playerId: "pro1", seasons: [{ label: 2004, teamId: team("9000201") }] }]);
    expect(report.counts.contradictingStints).toBe(1);
    expect(report.lines).toEqual([
      `NB stint at another school: ${NAME} (pro1) has 9000299 2000-2001; the files have 2004 at 9000201`,
    ]);
  });

  test("a pro's id on a college person of another name is listed, and links nobody", async () => {
    const blob = load([{ label: 2004, pairs: [{ id: "77", team: "9000201", name: "Dex Quillfeather" }] }]);
    const { people, report } = await plan(blob, [pro({ athleteIds: ["77"], firstYear: 2005 })]);
    expect(people).toEqual([
      { athleteIds: ["77"], name: "Dex Quillfeather", seasons: [{ label: 2004, teamId: team("9000201") }] },
    ]);
    expect(report.counts).toMatchObject({ prosProven: 0, sharedIdsOtherName: 1 });
    expect(report.lines).toEqual([`Shared id, other name: Dex Quillfeather, college 77, and NB's ${NAME} (pro1)`]);
  });

  test("an unlinked school is listed up to the cap, the most games first, and all are counted", async () => {
    const pairs = Array.from({ length: BASKETBALL_HISTORY_LISTED_MAX + 5 }, (_, i) => ({ id: String(i + 1), team: String(9500001 + i), games: i + 1 }));
    const { report } = await plan(load([{ label: 2004, pairs }]));
    expect(report.waitingTotal).toBe(BASKETBALL_HISTORY_LISTED_MAX + 5);
    expect(report.waiting).toHaveLength(BASKETBALL_HISTORY_LISTED_MAX);
    expect(report.waiting[0].espnTeamId).toBe(String(9500001 + BASKETBALL_HISTORY_LISTED_MAX + 4));
  });
});

test("careerWithSeasons: dates the one undated stint, then extends it; what is held comes back the same", () => {
  const a = team("a");
  const seasons = [2006, 2004, 2005, 2008].map((label) => ({ label, teamId: a }));
  const career = careerWithSeasons([{ teamId: a }], seasons);
  expect(career).toEqual([{ teamId: a, fromYear: 2003, toYear: 2006 }, { teamId: a, fromYear: 2007, toYear: 2008 }]);
  expect(careerWithSeasons(career, seasons)).toEqual(career);
  const coach = { teamId: a, role: "manager" as const };
  expect(careerWithSeasons([coach], seasons.slice(0, 1))).toEqual([coach, { teamId: a, fromYear: 2005, toYear: 2006 }]);
});

test("labelRanges", () => {
  expect(labelRanges([2005, 2003, 2004, 2007, 2007])).toBe("2003-2005, 2007");
});

describe("the load in parts", () => {
  /** 300 invented people over two seasons: every third shares a name with the one before him. */
  const many = (): Season[] => {
    const pairs = Array.from({ length: 300 }, (_, i) => ({
      id: String(1000 + i),
      team: i % 2 ? "9000201" : "9000202",
      name: `Invented Person${String.fromCharCode(97 + (Math.floor(i / 3) % 26))}${String.fromCharCode(97 + Math.floor(i / 78))}`,
    }));
    return [{ label: 2004, pairs }, { label: 2005, pairs }];
  };

  test("the rule is never given more than the bound, and answers as it does for the load at once", async () => {
    const blob = load(many());
    const pros = [pro({ playerId: "pro2", name: "Invented Personaa", nameNormalized: "invented personaa", athleteIds: ["1150"], firstYear: 2005 })];
    const { partOf, pros: parts } = splitByName("mcbb", await stored(blob), pros, 50);
    const rowsIn = parts.map((_, part) => blob.rows.filter(([id]) => partOf[0].get(id) === part).length);
    expect(rowsIn.reduce((a, b) => a + b)).toBe(600);
    expect(rowsIn.length).toBeGreaterThan(10);
    expect(Math.max(...rowsIn)).toBeLessThanOrEqual(50);

    const whole = await plan(blob, pros, Infinity);
    const inParts = await plan(blob, pros, 50);
    const byId = (people: HistoryPerson[]) => [...people].sort((a, b) => Number(a.athleteIds[0]) - Number(b.athleteIds[0]));
    expect(byId(inParts.people)).toEqual(byId(whole.people));
    expect(inParts.report).toEqual(whole.report);
  });

  test("the record's lines are in one order whatever part they come from: by list, then the lowest id", async () => {
    // Each person is a part of his own, in the file's order: 200, 30, 100, 4.
    const blob = load([
      {
        label: 2012,
        pairs: [
          { id: "200", team: "9000201", name: "Amos Thistledown" },
          { id: "30", team: "9000201", name: "Rowan Pettibone" },
          { id: "100", team: "9000201", name: "Dex Quillfeather" },
          { id: "4", team: "9000201", name: "Barnaby Wickett" },
        ],
      },
    ]);
    const named = (playerId: string, name: string, id: string, firstYear: number) =>
      pro({ playerId, name, nameNormalized: normalizePlayerName(name), athleteIds: [id], firstYear });
    const pros = [
      named("p200", "Amos Thistledown", "200", 2005),
      named("p30", "Rowan Pettibone", "30", 2005),
      named("p100", NAME, "100", 2013),
      named("p4", "Barnaby Wickett", "4", 2005),
    ];
    expect(splitByName("mcbb", await stored(blob), pros, 1).pros.map((part) => part.map((p) => p.playerId))).toEqual([["p200"], ["p30"], ["p100"], ["p4"]]);
    const { report } = await plan(blob, pros, 1);
    expect(report.lines.map((line) => line.replace(/ (?:and|2012).*/, ""))).toEqual([
      "Shared id, other name: Dex Quillfeather, college 100,",
      "Stray college season, not written: Barnaby Wickett, college 4,",
      "Stray college season, not written: Rowan Pettibone, college 30,",
      "Stray college season, not written: Amos Thistledown, college 200,",
    ]);
  });

  /** Both genders' files: for each invented name, one of the ways the two files can meet. */
  const bothFiles = () => {
    const labels = [2004, 2005, 2006];
    const empty = () => labels.map((label): Season => ({ label, pairs: [], core: [] }));
    const seasons = { men: empty(), women: empty() };
    const row = (gender: "men" | "women", label: number, id: string, name: string, birthDate?: string) => {
      const season = seasons[gender][label - 2004];
      season.pairs.push({ id, name, team: "9000201" });
      if (birthDate) season.core?.push({ athleteId: id, birthDate });
    };
    const pros: HistoryPro[] = [];
    for (let i = 0; i < 48; i++) {
      const name = `Invented Person${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`;
      const id = String(1000 + i);
      const isPro = (league: "nba" | "wnba") =>
        pros.push(pro({ playerId: `pro${i}`, name, nameNormalized: normalizePlayerName(name), league, athleteIds: [id], firstYear: 2005 }));
      switch (i % 6) {
        case 0: // One career over the two files, the birth date in the women's only.
          row("men", 2004, id, name);
          row("women", 2005, id, name, "1984-03-14");
          break;
        case 1: // Two people by their birth dates; the side with fewer seasons is the stray.
          row("men", 2004, id, name, "1984-03-14");
          for (const label of i % 12 === 1 ? labels : []) row("women", label, id, name, "1985-01-02");
          if (i % 12 !== 1) {
            row("men", 2005, id, name);
            row("women", 2004, id, name, "1985-01-02");
          }
          break;
        case 2: // One id, two names.
          row("men", 2004, id, name);
          row("women", 2004, id, `${name}son`);
          break;
        case 3: // His id changed between seasons; hers is her own.
          row("men", 2004, id, name);
          row("men", 2005, String(2000 + i), name);
          row("women", 2006, String(3000 + i), name);
          break;
        case 4: // An NBA player with a season in each file, and a stray one in the women's.
          row("men", 2004, id, name);
          row("women", 2005, id, name);
          row("women", 2006, id, name);
          isPro("nba");
          break;
        default: // A WNBA player under her own id in the men's file.
          row("women", 2004, id, name);
          row("men", 2005, id, name);
          row("men", 2006, id, name);
          isPro("wnba");
      }
    }
    return { men: load(seasons.men), women: load(seasons.women), pros };
  };

  test.each(["mcbb", "wcbb"] as const)("%s: with both genders' files, the plan in parts is the plan of the load at once", async (league) => {
    const { men, women, pros } = bothFiles();
    const [mine, other] = league === "mcbb" ? [men, women] : [women, men];
    const blob = { ...mine, other };
    const whole = await plan(blob, pros, Infinity, league);
    // The load holds what the two files have to be read together for.
    expect(whole.report.counts).toMatchObject({ inBothFiles: 24, leftOutOtherFile: 4, prosByOwnId: 8, prosOfOtherGender: 8, straySeasons: 8 });
    expect(whole.people.filter((p) => p.birthDate === "1984-03-14").length).toBeGreaterThanOrEqual(8);

    const { partOf, pros: parts } = splitByName(league, await stored(blob), pros, 5);
    expect(parts.length).toBeGreaterThan(10);
    expect(new Set(partOf[1].values()).size).toBeGreaterThan(10);
    const inParts = await plan(blob, pros, 5, league);
    const byId = (people: HistoryPerson[]) => [...people].sort((a, b) => Number(a.athleteIds[0]) - Number(b.athleteIds[0]));
    expect(byId(inParts.people)).toEqual(byId(whole.people));
    expect(inParts.report).toEqual(whole.report);
  });

  test("everyone the rule could compare is in one part: an id's other spelling, a pro's alias, his own id", async () => {
    const blob = load([
      { label: 2004, pairs: [{ id: "1", team: "9000201", name: "Dex Quill" }, { id: "2", team: "9000201", name: "Far Away" }] },
      { label: 2005, pairs: [{ id: "1", team: "9000201" }, { id: "3", team: "9000201", name: "Quill Feather" }, { id: "4", team: "9000201", name: "Other Name" }] },
    ]);
    const { partOf: [mine], pros } = splitByName("mcbb", await stored(blob), [pro({ aliases: ["Quill Feather"], athleteIds: ["4"] })], 1);
    expect([mine.get("3"), mine.get("4")]).toEqual([mine.get("1"), mine.get("1")]);
    expect(mine.get("2")).not.toBe(mine.get("1"));
    expect(pros[mine.get("1") as number]).toHaveLength(1);
  });

  test("the other file's people no one here could be are never loaded, nor asked about", async () => {
    const blob = load([{ label: 2004, pairs: [{ id: "1", team: "9000201" }] }]);
    const others = load([{ label: 2004, pairs: [{ id: "8", team: "9000201" }, { id: "9", team: "9000201", name: "Nobody Here" }] }]);
    const parts = splitByName("mcbb", await stored({ ...blob, other: others }), [pro(), pro({ playerId: "pro3", name: "Nobody Here", nameNormalized: normalizePlayerName("Nobody Here") })]);
    expect([...parts.partOf[1].keys()]).toEqual(["8"]);
    expect(parts.besidePros).toEqual({ mcbb: ["1"], wcbb: ["8"] });
  });
});

describe("the stored file", () => {
  test("a season is added in front of the old lines, which are not read; a bio merges across them", async () => {
    const season = (before: StagedRows, label: number, athleteId: string, core: Partial<CollegePlayerCoreRow>) =>
      addSeason(before.head, {
        label,
        pairs: [{ label, athleteId, teamId: "9000201", fullName: "José Núñez-Łuk", gameRows: 3 }],
        core: [{ label, athleteId, ...core }],
        linked: new Map([["9000201", team("9000201")]]),
        unreadable: 0,
      });
    const one = await stored(season(noSeasons(), 2004, "1", { birthDate: "1984-03-14" }));
    const added = season(one, 2005, "1", { birthCity: "Mirrorfield" });
    // What a step holds is the season it read, however many came before.
    expect(added.rows).toHaveLength(1);
    const two = await stored(added, one);
    expect(two.head.seasons.map((s) => s.season)).toEqual([2004, 2005]);
    expect([two.head.rows, two.head.bios]).toEqual([[], {}]);
    expect([...two.rows()].map(([mine]) => mine.map((r) => r[1]))).toEqual([[2004], [2005]]);

    const people: HistoryPerson[] = [];
    planHistory("mcbb", two, splitByName("mcbb", two, []), new Map(), (some) => void people.push(...some));
    expect(people).toMatchObject([{ name: "José Núñez-Łuk", birthDate: "1984-03-14", seasons: [{ label: 2004 }, { label: 2005 }] }]);
  });

  test("a plan comes back whole, its people in order", async () => {
    const { people, report } = await plan(load([{ label: 2004, pairs: [{ id: "1", team: "9000201" }, { id: "2", team: "9000202", name: "Rowan Pettibone" }] }]));
    const back = openHistoryFile(await bytesOf(planFile(report, people.map((p) => peopleLine([p])))));
    expect(back?.phase === "plan" && [back.report, back.people()]).toEqual([report, people]);
  });

  test("one of another shape is not read", () => {
    for (const text of ["{}", "{}\n", "not json", "not json\n", ""]) expect(openHistoryFile(new TextEncoder().encode(text))).toBeNull();
  });
});
