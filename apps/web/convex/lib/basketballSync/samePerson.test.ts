/**
 * NEO-835 (D6): the same-player evidence rule. Every name, id, school and date
 * here is invented.
 */
import { describe, expect, test } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { normalizePlayerName } from "../../players";
import type { StoredStint } from "../mlbSync/stints";
import {
  collegeEvidence,
  collegeRecords,
  decideNewPerson,
  foldCareer,
  proEvidence,
  resolveHistory,
  type BioRow,
  type CollegePerson,
  type CollegeRecord,
  type Namesake,
  type NbPro,
  type SchoolSeasonRow,
} from "./samePerson";

const NAME = "Dexter Quillfeather";

type Who = Partial<Omit<BioRow, "label">> & { name?: string };
/** One id: its seasons as `[label, school, jersey?, rows?]`, and one bio on the last of them. */
function id(athleteId: string, seasons: Array<[number, string, string?, number?]>, who: Who = {}) {
  const { name = NAME, gender = "men", ...bio } = who;
  const rows: SchoolSeasonRow[] = seasons.map(([label, school, jersey, games = 20]) => ({
    gender, athleteId, name, label, school, rows: games, ...(jersey ? { jersey } : {}),
  }));
  const bios: BioRow[] = [{ gender, athleteId, label: seasons[seasons.length - 1][0], ...bio }];
  return { rows, bios };
}
type Source = ReturnType<typeof id>;

const record = (s: Source): CollegeRecord => collegeRecords(s.rows, s.bios)[0];
const evidence = (a: Source, b: Source) => {
  const there = collegeEvidence(record(a), record(b));
  expect(collegeEvidence(record(b), record(a))).toEqual(there);
  return there;
};
const load = (sources: Source[], pros: NbPro[] = []) => ({
  rows: sources.flatMap((s) => s.rows),
  bios: sources.flatMap((s) => s.bios),
  pros,
});
/** Each person as his ids, joined. */
const idsOf = (sources: Source[]) => resolveHistory(load(sources)).people.map((p) => p.athleteIds.join("+"));

const proven = (by: string) => ({ kind: "proven", by });
const ruledOut = (by: string) => ({ kind: "ruled-out", by });
const UNPROVEN = { kind: "unproven" };

describe("cleaning", () => {
  test("a birth date counts only when it makes him 16 to 30 in his first season", () => {
    const born = (birthDate: string) => record(id("1", [[2005, "a"], [2006, "a"]], { birthDate })).birthDate;
    expect(born("2004-10-07")).toBeUndefined();
    expect(born("1990-01-01")).toBeUndefined();
    expect(born("1989-01-01")).toBe("1989-01-01");
    expect(born("1975-01-01")).toBe("1975-01-01");
    expect(born("1974-12-31")).toBeUndefined();
    expect(born("1985-02-30")).toBeUndefined();
  });

  test("a game under another school is dropped, and a tie keeps both", () => {
    const schools = (a: number, b: number) =>
      record(id("1", [[2010, "a", "4", a], [2010, "b", "5", b]])).seasons.map((s) => s.school);
    expect(schools(25, 2)).toEqual(["a"]);
    expect(schools(3, 3)).toEqual(["a", "b"]);
  });

  test("a dropped school neither rules out nor proves", () => {
    const strayed = id("1", [[2010, "a", "4", 25], [2010, "b", "5", 1]]);
    expect(evidence(strayed, id("2", [[2010, "a", "9"]]))).toEqual(UNPROVEN);
    expect(evidence(strayed, id("2", [[2010, "b", "5"]]))).toEqual(ruledOut("two schools in one season"));
  });

  test("each field is the newest filled one, and the name is the usual one", () => {
    const seasons = id("1", [[2010, "a"], [2011, "a"], [2012, "a"]]);
    seasons.rows[0].name = "Dex Quillfeather";
    const bio = (label: number, over: Partial<BioRow>): BioRow => ({ gender: "men", athleteId: "1", label, ...over });
    const got = collegeRecords(seasons.rows, [
      bio(2011, { birthCity: "St. Wren", birthState: "ZZ", heightInches: 77 }),
      bio(2010, { birthCity: "Elsewhere", birthDate: "1991-05-05" }),
      bio(2012, { heightInches: 78 }),
    ]);
    expect(got).toEqual([
      expect.objectContaining({
        name: NAME, birthDate: "1991-05-05", birthCity: "st wren", birthState: "zz", heightInches: 78,
      }),
    ]);
  });
});

describe("the college rule", () => {
  // Two schools, a season apart: nothing about the seasons proves or rules out.
  const early = (who?: Who) => id("1", [[2010, "a", "4"]], who);
  const late = (who?: Who) => id("2", [[2012, "b", "4"]], who);

  test("an equal birth date alone proves", () => {
    const birthDate = "1991-05-05";
    expect(evidence(early({ birthDate }), late({ birthDate }))).toEqual(proven("birth date"));
  });

  test("an equal city and state prove, with heights within 2 inches or blank", () => {
    const at = (heightInches?: number, birthState?: string, birthCity = "St. Wren") =>
      ({ birthCity, birthState, heightInches });
    expect(evidence(early(at(76, "ZZ")), late(at(78, "ZZ", "St Wren")))).toEqual(proven("birthplace"));
    expect(evidence(early(at(76, "ZZ")), late(at(undefined, "ZZ")))).toEqual(proven("birthplace"));
    expect(evidence(early(at(76, "ZZ")), late(at(79, "ZZ")))).toEqual(UNPROVEN);
    expect(evidence(early(at(76, "ZZ")), late(at(76, "YY")))).toEqual(UNPROVEN);
    // A foreign city has no state on either side.
    expect(evidence(early(at(76)), late(at(76)))).toEqual(proven("birthplace"));
  });

  test("the same school the season after proves; a gap or another school does not", () => {
    const first = id("1", [[2009, "a"], [2010, "a"]]);
    expect(evidence(first, id("2", [[2011, "a"], [2012, "a"]]))).toEqual(proven("next season, same school"));
    expect(evidence(first, id("2", [[2012, "a"]]))).toEqual(UNPROVEN);
    expect(evidence(first, id("2", [[2011, "b"]]))).toEqual(UNPROVEN);
  });

  test("the same season, school and jersey prove; the season and school alone do not", () => {
    expect(evidence(early(), id("2", [[2010, "a", "4"]]))).toEqual(proven("same season, school and jersey"));
    expect(evidence(early(), id("2", [[2010, "a", "5"]]))).toEqual(UNPROVEN);
    expect(evidence(early(), id("2", [[2010, "a"]]))).toEqual(UNPROVEN);
  });

  test("a state, a height or a jersey alone proves nothing", () => {
    expect(evidence(early({ birthState: "ZZ" }), late({ birthState: "ZZ" }))).toEqual(UNPROVEN);
    expect(evidence(early({ heightInches: 76 }), late({ heightInches: 76 }))).toEqual(UNPROVEN);
    expect(evidence(early(), late())).toEqual(UNPROVEN);
  });

  test("a blank field neither proves nor rules out", () => {
    const full = { birthDate: "1991-05-05", birthCity: "St. Wren", birthState: "ZZ", heightInches: 76 };
    expect(evidence(early(full), late())).toEqual(UNPROVEN);
    expect(evidence(id("1", [[2010, "a"]], full), id("2", [[2011, "a"]]))).toEqual(proven("next season, same school"));
  });

  const home = { birthCity: "St. Wren", birthState: "ZZ", heightInches: 76 };
  test("different birth dates beat every other proof", () => {
    const a = { ...home, birthDate: "1991-05-05" };
    const b = { ...home, birthDate: "1991-05-06" };
    expect(evidence(id("1", [[2010, "a", "4"]], a), id("2", [[2010, "a", "4"]], b))).toEqual(ruledOut("birth dates differ"));
    expect(evidence(id("1", [[2010, "a"]], a), id("2", [[2011, "a"]], b))).toEqual(ruledOut("birth dates differ"));
  });

  test("two schools in one season beat every proof", () => {
    const who = { ...home, birthDate: "1991-05-05" };
    expect(evidence(id("1", [[2010, "a"], [2011, "a"]], who), id("2", [[2011, "b"], [2012, "b"]], who))).toEqual(
      ruledOut("two schools in one season"),
    );
  });

  test("one season at the same school does not excuse another at two schools", () => {
    const who = { birthDate: "1991-05-05" };
    expect(evidence(id("1", [[2010, "a"], [2011, "a"]], who), id("2", [[2010, "a"], [2011, "b"]], who))).toEqual(
      ruledOut("two schools in one season"),
    );
  });

  test("more than 7 seasons together beats every proof", () => {
    const who = { ...home, birthDate: "1991-05-05" };
    expect(evidence(id("1", [[2010, "a"]], who), id("2", [[2016, "b"]], who))).toEqual(proven("birth date"));
    expect(evidence(id("1", [[2010, "a"]], who), id("2", [[2017, "b"]], who))).toEqual(ruledOut("too many seasons"));
  });

  test("a man and a woman are never one person", () => {
    const who = { ...home, birthDate: "1991-05-05" };
    expect(evidence(early(who), late({ ...who, gender: "women" }))).toEqual(ruledOut("other gender"));
    expect(idsOf([early(who), late({ ...who, gender: "women" })])).toEqual(["1", "2"]);
  });
});

describe("the whole load: grouping", () => {
  const born = (day: string) => ({ birthDate: `1991-05-${day}` });

  test("proofs chain three ids into one person, seasons merged", () => {
    const sources = [
      id("11", [[2010, "a"]], born("05")),
      id("12", [[2011, "a"]]),
      id("13", [[2012, "b"], [2013, "b"]], { ...born("05"), name: "Dexter  Quillfeather" }),
    ];
    const { people } = resolveHistory(load(sources));
    expect(people).toEqual([
      {
        gender: "men",
        athleteIds: ["11", "12", "13"],
        name: "Dexter  Quillfeather",
        birthDate: "1991-05-05",
        seasons: [
          { label: 2010, school: "a" },
          { label: 2011, school: "a" },
          { label: 2012, school: "b" },
          { label: 2013, school: "b" },
        ],
      },
    ]);
  });

  test("a chain in which two ids are ruled out joins nobody", () => {
    // 12 follows 11 and is followed by 13, whose birth date is not 11's.
    const sources = [id("11", [[2010, "a"]], born("05")), id("12", [[2011, "a"]]), id("13", [[2012, "a"]], born("06"))];
    expect(idsOf(sources)).toEqual(["11", "12", "13"]);
    expect(idsOf(sources.slice(0, 2))).toEqual(["11+12"]);
  });

  test("unproven namesakes and other names stay apart", () => {
    expect(
      idsOf([id("11", [[2010, "a"]]), id("12", [[2012, "b"]]), id("13", [[2011, "a"]], { name: "Tobias Wrenfield" })]),
    ).toEqual(["11", "12", "13"]);
  });

  test("the answer does not depend on input order", () => {
    const sources = [
      id("11", [[2010, "a", "4"], [2010, "b", "4"]], born("05")),
      id("12", [[2011, "a"], [2012, "a"]]),
      id("9", [[2013, "b"]], born("05")),
      id("14", [[2014, "c"]], born("09")),
      id("15", [[2014, "c", "3"]], { gender: "women", ...born("09") }),
    ];
    const pros = [pro({ playerId: "p1", firstYear: 2013 }), pro({ playerId: "p2", birthYear: 1991, firstYear: 2014 })];
    const forward = load(sources, pros);
    const backward = {
      rows: [...forward.rows].reverse(),
      bios: [...forward.bios].reverse(),
      pros: [...pros].reverse(),
    };
    expect(resolveHistory(backward)).toEqual(resolveHistory(forward));
  });
});

function pro(over: Partial<NbPro> = {}): NbPro {
  return {
    playerId: "p1",
    nameNormalized: normalizePlayerName(NAME),
    league: "nba",
    athleteIds: [],
    firstYear: 2020,
    collegeStints: [],
    ...over,
  };
}

describe("the pro rule", () => {
  const person = (over: Partial<CollegePerson> = {}): CollegePerson => ({
    gender: "men",
    athleteIds: ["11", "12"],
    name: NAME,
    seasons: [{ label: 2011, school: "a" }, { label: 2012, school: "a" }],
    birthDate: "1991-05-05",
    ...over,
  });
  const undatedPerson = person({ birthDate: undefined });

  test("tier 1: his own id is one of the person's", () => {
    expect(proEvidence(person(), pro({ athleteIds: ["12"] }))).toEqual(proven("own id"));
  });

  test("tier 2: the birth date, or the year when NB holds only that", () => {
    expect(proEvidence(person(), pro({ birthDate: "1991-05-05" }))).toEqual(proven("birth date"));
    expect(proEvidence(person(), pro({ birthDate: "1991-05-06", birthYear: 1991 }))).toEqual(UNPROVEN);
    expect(proEvidence(person(), pro({ birthYear: 1991 }))).toEqual(proven("birth date"));
    expect(proEvidence(undatedPerson, pro({ birthYear: 1991 }))).toEqual(UNPROVEN);
    expect(proEvidence(undatedPerson, pro({ birthDate: "1991-05-05" }))).toEqual(UNPROVEN);
  });

  test("tier 3: a dated college stint at his school in those years", () => {
    const stint = (school: string, fromYear?: number, toYear?: number) =>
      proEvidence(undatedPerson, pro({ collegeStints: [{ school, fromYear, toYear }] }));
    expect(stint("a", 2010, 2012)).toEqual(proven("college stint"));
    expect(stint("a", 2010)).toEqual(proven("college stint"));
    expect(stint("a", 2004, 2008)).toEqual(UNPROVEN);
    expect(stint("b", 2010, 2012)).toEqual(UNPROVEN);
    expect(stint("a")).toEqual(UNPROVEN);
  });

  test("tier 3: a stint's first season is labelled the year after it starts, unless it is that one year", () => {
    const last = { ...undatedPerson, seasons: [{ label: 2012, school: "a" }] };
    const stint = (fromYear: number, toYear?: number) =>
      proEvidence(last, pro({ collegeStints: [{ school: "a", fromYear, toYear }] }));
    for (const years of [[2012, 2014], [2012], [2009, 2011]] as const) expect(stint(...years)).toEqual(UNPROVEN);
    for (const years of [[2011, 2013], [2011], [2011, 2012], [2012, 2012]] as const) {
      expect(stint(...years)).toEqual(proven("college stint"));
    }
  });

  test("tier 4: the first pro year is the last college label, unless his stints are elsewhere", () => {
    expect(proEvidence(undatedPerson, pro({ firstYear: 2012 }))).toEqual(proven("first pro year"));
    expect(proEvidence(undatedPerson, pro({ firstYear: 2013 }))).toEqual(UNPROVEN);
    expect(proEvidence(undatedPerson, pro({ firstYear: undefined }))).toEqual(UNPROVEN);
    const stints = (school: string) => pro({ firstYear: 2012, collegeStints: [{ school }] });
    expect(proEvidence(undatedPerson, stints("a"))).toEqual(proven("first pro year"));
    expect(proEvidence(undatedPerson, stints("b"))).toEqual(UNPROVEN);
  });

  test("two equal whole birth dates beat the first pro year; a year alone, or another rule-out, does not yield", () => {
    const late = { birthDate: "1991-05-05", firstYear: 2011 };
    expect(proEvidence(person(), pro(late))).toEqual(proven("birth date"));
    expect(proEvidence(person(), pro({ birthYear: 1991, firstYear: 2011 }))).toEqual(
      ruledOut("college after first pro year"),
    );
    expect(proEvidence(person(), pro({ birthDate: "1991-05-06", firstYear: 2011 }))).toEqual(
      ruledOut("college after first pro year"),
    );
    expect(proEvidence(undatedPerson, pro({ firstYear: 2011 }))).toEqual(ruledOut("college after first pro year"));
    expect(proEvidence(person(), pro({ ...late, league: "wnba" }))).toEqual(ruledOut("other league"));
    expect(proEvidence(person(), pro({ ...late, nameNormalized: "tobias wrenfield" }))).toEqual(ruledOut("names differ"));
  });

  test("the rule-outs beat every weaker proof, and never his own id", () => {
    const every = { birthYear: 1991, collegeStints: [{ school: "a", fromYear: 2010, toYear: 2012 }] };
    const late = pro({ ...every, firstYear: 2011 });
    const older = pro({ ...every, birthDate: "1990-05-05", firstYear: 2012 });
    expect(proEvidence(person(), late)).toEqual(ruledOut("college after first pro year"));
    expect(proEvidence(person(), older)).toEqual(ruledOut("birth years differ"));
    expect(proEvidence(person(), pro({ ...older, birthDate: undefined, birthYear: 1990 }))).toEqual(
      ruledOut("birth years differ"),
    );
    expect(proEvidence(person(), { ...late, athleteIds: ["12"] })).toEqual(proven("own id"));
    expect(proEvidence(person(), { ...older, athleteIds: ["12"] })).toEqual(proven("own id"));
  });

  test("his own id under another name proves nothing", () => {
    const other = pro({ athleteIds: ["12"], birthDate: "1991-05-05", nameNormalized: "tobias wrenfield" });
    expect(proEvidence(person(), other)).toEqual(ruledOut("names differ"));
  });

  test("a man never matches a WNBA player, nor a woman an NBA one", () => {
    const own = { athleteIds: ["12"], birthDate: "1991-05-05" };
    expect(proEvidence(person(), pro({ ...own, league: "wnba" }))).toEqual(ruledOut("other league"));
    expect(proEvidence(person({ gender: "women" }), pro(own))).toEqual(ruledOut("other league"));
    expect(proEvidence(person({ gender: "women" }), pro({ ...own, league: "wnba" }))).toEqual(proven("own id"));
  });
});

describe("the whole load: pros", () => {
  const pros = (sources: Source[], nb: NbPro[]) => {
    const r = resolveHistory(load(sources, nb));
    return { ...r, links: Object.fromEntries(r.people.map((p) => [p.athleteIds.join("+"), p.pro])) };
  };
  const senior = id("11", [[2012, "a"]], { birthDate: "1991-05-05" });
  // A namesake at another school, unproven against him: no shared season, no birth date.
  const namesake = id("12", [[2014, "b"]]);

  test("a weaker proof loses to a stronger one, and the loser is listed", () => {
    const r = pros([senior, namesake], [pro({ athleteIds: ["11"], firstYear: 2014 })]);
    expect(r.links).toEqual({ "11": { playerId: "p1", proof: "own id" }, "12": undefined });
    expect(r.unprovenPros).toEqual([{ gender: "men", athleteIds: ["12"], playerIds: ["p1"], why: "contested" }]);
  });

  test("a person takes the pro his strongest proof names", () => {
    const r = pros([senior], [pro({ playerId: "p1", firstYear: 2012 }), pro({ playerId: "p2", birthYear: 1991 })]);
    expect(r.links).toEqual({ "11": { playerId: "p2", proof: "birth date" } });
    expect(r.unprovenPros).toEqual([]);
  });

  test("linked by an equal whole birth date, a season after he turned pro is left out and listed", () => {
    const back = id("11", [[2011, "a"], [2012, "a"], [2014, "b", "", 1]], { birthDate: "1991-05-05" });
    const r = pros([back], [pro({ birthDate: "1991-05-05", firstYear: 2012 })]);
    expect(r.people).toMatchObject([
      { pro: { playerId: "p1", proof: "birth date" }, seasons: [{ label: 2011, school: "a" }, { label: 2012, school: "a" }] },
    ]);
    expect(r.strayCollegeSeasons).toMatchObject([{ playerId: "p1", seasons: [{ label: 2014, school: "b" }] }]);
    expect(r.unprovenPros).toEqual([]);
  });

  describe("two ids with his whole birth date, one with a season after his first pro year", () => {
    const him = { birthDate: "1991-05-05" };
    const nb = pro({ ...him, firstYear: 2012 });
    const second = [{ gender: "men", athleteIds: ["12"], playerIds: ["p1"], why: "contested" }];

    test.each([
      ["too many seasons", id("11", [[2009, "a"], [2012, "a"]], him), id("12", [[2016, "a", "", 1]], him)],
      ["two schools in one season", id("11", [[2011, "a"], [2012, "a"]], him), id("12", [[2012, "b"], [2013, "b"]], him)],
    ])("the one without it is him (%s)", (why, early, late) => {
      expect(evidence(early, late)).toEqual(ruledOut(why));
      const r = pros([early, late], [nb]);
      expect(r.links).toEqual({ "11": { playerId: "p1", proof: "birth date" }, "12": undefined });
      expect(r.spareIds).toEqual([]);
      expect(r.unprovenPros).toEqual(second);
      expect(r.strayCollegeSeasons).toEqual([]);
    });

    test("two without it, or two with it, are still a tie", () => {
      const at = (i: string, label: number, school: string) => id(i, [[label, school]], him);
      for (const label of [2012, 2014]) {
        const r = pros([at("11", label, "a"), at("12", label, "b")], [nb]);
        expect(r.links).toEqual({ "11": undefined, "12": undefined });
        expect(r.unprovenPros).toHaveLength(2);
      }
    });
  });

  describe("a college id NB holds on a player", () => {
    const nb = pro({ athleteIds: ["77"], firstYear: 2012 });
    const heldOn = (playerId: string, nameNormalized = nb.nameNormalized) => [{ playerId, nameNormalized }];
    const planned = (sources: Source[], held: Record<string, ReturnType<typeof heldOn>>, with_ = nb) => {
      const holders = new Map(Object.entries(held).map(([i, h]) => [`men:${i}`, h]));
      const r = resolveHistory({ ...load(sources, [with_]), holders });
      return {
        ...r,
        who: Object.fromEntries(r.people.map((p) => [p.athleteIds.join("+"), p.pro?.playerId ?? p.heldBy?.join(",")])),
        lines: r.heldElsewhere.map((h) => `${h.athleteIds.join("+")} on ${h.heldBy.join(",")}, not ${h.playerId}`),
      };
    };
    const main = id("11", [[2010, "a"], [2011, "a"], [2012, "a"]]);
    const inside = id("12", [[2011, "a"]]);
    /** As the first run leaves him. */
    const written = { ...nb, collegeStints: [{ school: "a", fromYear: 2009, toYear: 2012 }] };

    test("is that player: the pro's written years never prove it, and the pro's own id still matches", () => {
      expect(planned([main, inside], {}).who).toEqual({ "11": "p1", "12": undefined });
      const r = planned([main, inside], { "12": heldOn("other") }, written);
      expect(r.who).toEqual({ "11": "p1", "12": "other" });
      expect(r.lines).toEqual(["12 on other, not p1"]);
      expect([r.spareIds, r.unprovenPros]).toEqual([[], []]);
    });

    test("does not compete for the pro, even with as good a proof", () => {
      const rival = id("12", [[2012, "b"]]);
      expect(planned([main, rival], {}).who).toEqual({ "11": undefined, "12": undefined });
      expect(planned([main, rival], { "12": heldOn("other") }).who).toEqual({ "11": "p1", "12": "other" });
    });

    test("on the pro himself, or on a player of another name, changes nothing", () => {
      for (const held of [heldOn("p1"), heldOn("other", "tobias wrenfield")]) {
        const r = planned([main], { "11": held });
        expect(r.who).toEqual({ "11": "p1" });
        expect(r.lines).toEqual([]);
      }
    });

    test("an id the college rule joins to it goes to the same player, unless it is the pro's by itself", () => {
      const him = { birthDate: "1991-05-05" };
      const [held, joined] = [id("11", [[2010, "a"]], him), id("77", [[2011, "a"]], him)];
      expect(evidence(held, joined)).toEqual(proven("birth date"));
      const stranger = planned([held, joined], { "11": heldOn("other") }, pro({ athleteIds: ["78"], firstYear: 2015 }));
      expect(stranger.who).toEqual({ "11+77": "other" });
      expect(stranger.people[0].seasons.map((s) => s.label)).toEqual([2010, 2011]);
      expect(stranger.unprovenPros).toMatchObject([{ athleteIds: ["11", "77"], playerIds: ["p1"], why: "no proof" }]);
      expect(planned([held, joined], { "11": heldOn("other") }).who).toEqual({ "11": "other", "77": "p1" });
    });
  });

  describe("a second college id of a pro already matched", () => {
    const him = { birthDate: "1991-05-05" };
    const matched = id("11", [[2011, "a", "4"], [2012, "a", "4"]], him);
    const nb = pro({ ...him, firstYear: 2012, collegeStints: [{ school: "a", fromYear: 2009, toYear: 2012 }] });
    const unproven = (...ids: string[]) =>
      ids.map((i) => ({ gender: "men", athleteIds: [i], playerIds: ["p1"], why: "contested" }));

    test("its own proof adds its seasons to the pro, and makes nobody", () => {
      // No birth date, no jersey and no next season: the college rule can't join it to 11.
      const spare = id("12", [[2010, "a"], [2011, "a"]]);
      expect(evidence(matched, spare)).toEqual(UNPROVEN);
      const r = pros([matched, spare], [nb]);
      expect(r.people).toEqual([
        {
          gender: "men",
          athleteIds: ["11", "12"],
          name: NAME,
          ...him,
          seasons: [2010, 2011, 2012].map((label) => ({ label, school: "a" })),
          pro: { playerId: "p1", proof: "birth date" },
        },
      ]);
      expect(r.spareIds).toEqual([{ gender: "men", athleteIds: ["12"], playerId: "p1", proof: "college stint" }]);
      expect(r.unprovenPros).toEqual([]);
    });

    test("his first pro year proves it at the matched person's school, and not at another", () => {
      const bare = pro({ ...him, firstYear: 2012 });
      expect(pros([matched, id("12", [[2012, "a"]])], [bare]).spareIds).toMatchObject([{ proof: "first pro year" }]);
      const earlier = id("11", [[2010, "a"], [2011, "a"]], him);
      const r = pros([earlier, id("12", [[2012, "b"]])], [bare]);
      expect(r.spareIds).toEqual([]);
      expect(r.people).toHaveLength(2);
      expect(r.unprovenPros).toEqual(unproven("12"));
    });

    test("one the college rule tells apart from the person matched stays his own person, listed", () => {
      const wide = { ...nb, collegeStints: [...nb.collegeStints, { school: "b", fromYear: 2009, toYear: 2012 }] };
      for (const other of [id("12", [[2012, "b"]]), id("12", [[2012, "a"]], { birthDate: "1991-09-09" })]) {
        const r = pros([matched, other], [wide]);
        expect(r.spareIds).toEqual([]);
        expect(r.links["12"]).toBeUndefined();
        expect(r.people).toHaveLength(2);
        expect(r.unprovenPros).toEqual(unproven("12"));
      }
    });

    describe("is refused when anything it carries disagrees", () => {
      const facts = { birthCity: "St. Wren", birthState: "ZZ", heightInches: 76 };
      const first = id("11", [[2011, "a", "4"], [2012, "a", "4"]], { ...him, ...facts });
      const undated = id("11", [[2011, "a", "4"], [2012, "a", "4"]], facts);
      // No jersey and no birthplace: only NB's stint proves it. The college rule leaves it UNPROVEN.
      const spare = (who: Who = {}, jersey?: string, school = "a") => id("12", [[2010, school], [2011, "a", jersey]], who);
      const refused = (a: Source, b: Source, by = nb) => {
        expect(evidence(a, b)).toEqual(UNPROVEN);
        const r = pros([a, b], [by]);
        expect(r.links).toMatchObject({ "11": { playerId: "p1" }, "12": undefined });
        expect(r.spareIds).toEqual([]);
        expect(r.unprovenPros).toEqual(unproven("12"));
      };
      const joins = (a: Source, b: Source, by = nb) => {
        const r = pros([a, b], [by]);
        expect(Object.keys(r.links)).toEqual(["11+12"]);
        expect(r.spareIds).toMatchObject([{ athleteIds: ["12"], playerId: "p1" }]);
        expect(r.unprovenPros).toEqual([]);
      };

      test("a birthplace", () => {
        refused(first, spare({ birthCity: "Elsewhere", birthState: "ZZ" }));
        refused(first, spare({ birthCity: "St. Wren", birthState: "YY" }));
        refused(first, spare({ birthState: "YY" }));
        joins(first, spare({ birthState: "ZZ" }));
      });

      test("a height, by more than 2 inches", () => {
        refused(first, spare({ heightInches: 79 }));
        joins(first, spare({ heightInches: 78 }));
      });

      test("a jersey in one season at one school", () => {
        refused(first, spare({}, "5"));
        // Another season's jersey is no matter.
        joins(first, id("12", [[2010, "a", "5"], [2011, "a"]]));
      });

      test("the pro's birth date, though the year is his and the person matched has none", () => {
        const own = { ...nb, athleteIds: ["11"] };
        refused(undated, spare({ birthDate: "1991-05-06" }), own);
        joins(undated, spare({ birthDate: "1991-05-05" }), own);
      });

      test("a school neither has, unless the whole birth dates are equal", () => {
        const own = { ...nb, athleteIds: ["11"] };
        refused(undated, spare({}, undefined, "c"), own);
        joins(undated, spare(him, undefined, "c"), own);
        joins(undated, spare({}, undefined, "c"), { ...own, collegeStints: [...nb.collegeStints, { school: "c" }] });
      });

      test("and a birth year alone proves nothing", () => {
        const year = pro({ birthYear: 1991, firstYear: 2014, athleteIds: ["11"] });
        refused(undated, spare(him), year);
        joins(undated, spare(him), { ...year, birthDate: "1991-05-05" });
      });
    });

    test("two that can't both be him join nobody", () => {
      const spares = [
        id("12", [[2010, "a"]], { birthCity: "St. Wren" }),
        id("13", [[2010, "b"]], { birthCity: "Elsewhere" }),
      ];
      const wide = { ...nb, collegeStints: [...nb.collegeStints, { school: "b", fromYear: 2009, toYear: 2012 }] };
      const later = id("11", [[2012, "a", "4"]], him);
      expect(pros([later, spares[0]], [wide]).spareIds).toHaveLength(1);
      expect(pros([later, spares[1]], [wide]).spareIds).toHaveLength(1);
      const r = pros([later, ...spares], [wide]);
      expect(r.spareIds).toEqual([]);
      expect(r.unprovenPros).toEqual(unproven("12", "13"));
    });
  });

  test("two people claiming one pro on one proof level: neither, both listed", () => {
    const twin = id("13", [[2012, "b"]], { birthDate: "1991-09-09" });
    const r = pros([senior, twin], [pro({ birthYear: 1991 })]);
    expect(r.links).toEqual({ "11": undefined, "13": undefined });
    expect(r.unprovenPros.map((u) => [u.athleteIds, u.why])).toEqual([[["11"], "contested"], [["13"], "contested"]]);
  });

  test("two pros proven equally link nobody", () => {
    const r = pros([senior], [pro({ playerId: "p2", birthYear: 1991 }), pro({ playerId: "p1", birthYear: 1991 })]);
    expect(r.links).toEqual({ "11": undefined });
    expect(r.unprovenPros).toEqual([{ gender: "men", athleteIds: ["11"], playerIds: ["p1", "p2"], why: "contested" }]);
  });

  test("no proof is listed; a ruled-out pro is not", () => {
    expect(pros([namesake], [pro()]).unprovenPros).toEqual([
      { gender: "men", athleteIds: ["12"], playerIds: ["p1"], why: "no proof" },
    ]);
    expect(pros([namesake], [pro({ firstYear: 2013 })]).unprovenPros).toEqual([]);
  });

  test("a pro is found by an alias", () => {
    const r = pros([senior], [pro({ nameNormalized: "quill the", aliases: [NAME], birthYear: 1991 })]);
    expect(r.links).toEqual({ "11": { playerId: "p1", proof: "birth date" } });
  });

  test("linked by his own id, stray seasons after the first pro year are left out and listed", () => {
    const strayed = id("11", [[2011, "a"], [2012, "a"], [2013, "a"], [2015, "b"]]);
    const r = pros([strayed], [pro({ athleteIds: ["11"], firstYear: 2012 })]);
    // 2012 is the season 2011-12, so it is his last in college; 2012-13 starts in his first pro year.
    expect(r.people).toMatchObject([
      { pro: { proof: "own id" }, seasons: [{ label: 2011, school: "a" }, { label: 2012, school: "a" }] },
    ]);
    expect(r.strayCollegeSeasons).toEqual([
      { gender: "men", athleteIds: ["11"], playerId: "p1", seasons: [{ label: 2013, school: "a" }, { label: 2015, school: "b" }] },
    ]);
  });

  test("a pro whose college seasons are all stray is linked with none", () => {
    const r = pros([senior], [pro({ athleteIds: ["11"], firstYear: 2010 })]);
    expect(r.people).toMatchObject([{ pro: { playerId: "p1" }, seasons: [] }]);
    expect(r.strayCollegeSeasons).toHaveLength(1);
  });

  test("a person linked by a weaker proof, or to no pro, keeps every season", () => {
    const r = pros([senior, namesake], [pro({ birthYear: 1991, firstYear: 2012 })]);
    expect(r.links["11"]).toEqual({ playerId: "p1", proof: "birth date" });
    expect(r.people.map((p) => p.seasons.length)).toEqual([1, 1]);
    expect(r.strayCollegeSeasons).toEqual([]);
  });

  describe("a shared id under another name is never linked", () => {
    const listed = (source: Source, nb: Partial<NbPro>) => {
      const r = pros([source], [pro({ athleteIds: [source.rows[0].athleteId], ...nb })]);
      expect(r.people.map((p) => p.pro)).toEqual([undefined]);
      return r.sharedIdOtherName;
    };
    const dated = (name: string) => ({ nameNormalized: normalizePlayerName(name) });
    const him = [{ gender: "men", athleteId: "11", playerId: "p1" }];
    const blank = id("12", [[2012, "a"]]);

    test("listed when the birth years agree, whatever the names", () => {
      expect(listed(senior, { ...dated("Tobias Wrenfield"), birthYear: 1991 })).toEqual(him);
      expect(listed(senior, { ...dated("Dex Quillfeather"), birthYear: 1990 })).toEqual([]);
    });

    test("with a birth year blank, listed when the names share a word and the careers fit", () => {
      const him12 = [{ ...him[0], athleteId: "12" }];
      expect(listed(blank, { ...dated("Dex Quillfeather"), birthYear: 1991 })).toEqual(him12);
      expect(listed(blank, dated("Dex Quillfeather"))).toEqual(him12);
      expect(listed(blank, dated("Tobias Wrenfield"))).toEqual([]);
      expect(listed(blank, { ...dated("Dex Quillfeather"), firstYear: 2011 })).toEqual([]);
    });
  });

  test("the same id number in the other league is another person", () => {
    const r = pros([senior], [pro({ league: "wnba", athleteIds: ["11"], birthYear: 1991 })]);
    expect(r).toMatchObject({ links: { "11": undefined }, unprovenPros: [], sharedIdOtherName: [] });
  });
});

describe("one new id, at night", () => {
  const incoming = record(id("20", [[2012, "a", "4"]], { birthDate: "1991-05-05" }));
  const nb = (playerId: string, over: Partial<Namesake> = {}): Namesake => ({
    playerId, nameNormalized: normalizePlayerName(NAME), ...over,
  });
  const college = (s: Source): Partial<Namesake> => ({ college: [record(s)] });
  const asPro = (over: Partial<NbPro>): Partial<Namesake> => ({ pro: pro(over) });

  test("no namesake, or only ruled-out ones: create", () => {
    expect(decideNewPerson(incoming, [])).toEqual({ kind: "create" });
    expect(
      decideNewPerson(incoming, [
        nb("p1", college(id("1", [[2012, "b"]]))),
        nb("p2", asPro({ firstYear: 2005 })),
        nb("p3", asPro({ league: "wnba", birthYear: 1991 })),
        nb("p4", { nameNormalized: "tobias wrenfield" }),
      ]),
    ).toEqual({ kind: "create" });
  });

  test("a college proof links, and says which", () => {
    const held = nb("p1", college(id("1", [[2011, "a"]])));
    const other = nb("p2", college(id("2", [[2012, "b"]])));
    expect(decideNewPerson(incoming, [other, held])).toEqual({
      kind: "linked", playerId: "p1", proof: "next season, same school", seasons: [{ label: 2012, school: "a" }], stray: [],
    });
  });

  test("one ruled-out id of a player beats a proof on another of his ids", () => {
    const held = nb("p1", { college: [record(id("1", [[2011, "a"]])), record(id("2", [[2010, "b"]], { birthDate: "1990-01-01" }))] });
    expect(decideNewPerson(incoming, [held])).toEqual({ kind: "create" });
  });

  test("the pro rule comes first, strongest proof first", () => {
    const school = nb("p1", college(id("1", [[2011, "a"]])));
    const drafted = nb("p2", asPro({ firstYear: 2012 }));
    const born = nb("p3", asPro({ birthYear: 1991 }));
    expect(decideNewPerson(incoming, [school, drafted])).toMatchObject({ kind: "linked", playerId: "p2", proof: "first pro year" });
    expect(decideNewPerson(incoming, [school, drafted, born])).toMatchObject({ kind: "linked", playerId: "p3", proof: "birth date" });
  });

  test("a pro who also holds a college id is ruled out by either side", () => {
    const held = nb("p1", { ...asPro({ birthYear: 1991 }), ...college(id("1", [[2012, "b"]])) });
    expect(decideNewPerson(incoming, [held])).toEqual({ kind: "create" });
  });

  test("a pro's own id beats the rule-outs of both rules, and a stray season is handed back", () => {
    const held = nb("p1", {
      ...asPro({ athleteIds: ["20"], birthYear: 1990, firstYear: 2011 }),
      ...college(id("1", [[2012, "b"]])),
    });
    expect(decideNewPerson(incoming, [held, nb("p2")])).toEqual({
      kind: "linked", playerId: "p1", proof: "own id", seasons: [], stray: [{ label: 2012, school: "a" }],
    });
  });

  test("an equal whole birth date finds the pro whatever his first pro year, and not past the college rule", () => {
    const late = asPro({ birthDate: "1991-05-05", firstYear: 2011 });
    expect(decideNewPerson(incoming, [nb("p1", late)])).toEqual({
      kind: "linked", playerId: "p1", proof: "birth date", seasons: [], stray: [{ label: 2012, school: "a" }],
    });
    expect(decideNewPerson(incoming, [nb("p1", { ...late, ...college(id("1", [[2012, "b"]])) })])).toEqual({ kind: "create" });
  });

  test("a namesake left standing is a question; one with no facts stands", () => {
    const far = nb("p2", college(id("1", [[2010, "b"]])));
    const gone = nb("p3", college(id("2", [[2012, "b"]])));
    expect(decideNewPerson(incoming, [far, nb("p1"), gone])).toEqual({ kind: "undecided", candidates: ["p1", "p2"] });
  });

  test("two proven equally are a question between those two", () => {
    const a = nb("p1", college(id("1", [[2011, "a"]])));
    const b = nb("p2", college(id("2", [[2010, "b"]], { birthDate: "1991-05-05" })));
    expect(decideNewPerson(incoming, [b, nb("p3"), a])).toEqual({ kind: "undecided", candidates: ["p1", "p2"] });
    const born = (playerId: string) => nb(playerId, asPro({ birthYear: 1991 }));
    expect(decideNewPerson(incoming, [born("p2"), born("p1"), a])).toEqual({ kind: "undecided", candidates: ["p1", "p2"] });
  });
});

describe("seasons to stints", () => {
  const teamIdOf = (school: string) => (school === "unlinked" ? undefined : (`team-${school}` as Id<"teams">));
  const stint = (school: string, fromYear?: number, toYear?: number): StoredStint => ({
    teamId: `team-${school}` as Id<"teams">,
    ...(fromYear !== undefined ? { fromYear } : {}),
    ...(toYear !== undefined ? { toYear } : {}),
  });
  const seasons = (...at: Array<[number, string]>) => at.map(([label, school]) => ({ label, school }));
  const fold = (career: StoredStint[], ...at: Array<[number, string]>) => foldCareer(career, seasons(...at), teamIdOf);

  test("consecutive seasons are one stint from the first season's start; a transfer overlaps by a year", () => {
    expect(fold([], [2011, "b"], [2009, "a"], [2008, "a"], [2012, "b"])).toEqual({
      career: [stint("a", 2007, 2009), stint("b", 2010, 2012)],
      unlinked: [],
    });
    expect(fold([], [2019, "a"], [2020, "b"]).career).toEqual([stint("a", 2018, 2019), stint("b", 2019, 2020)]);
  });

  test("a year away starts another stint, and filling it bridges the two", () => {
    const gap = [stint("a", 2007, 2008), stint("a", 2009, 2010)];
    expect(fold([], [2008, "a"], [2010, "a"]).career).toEqual(gap);
    expect(fold(gap, [2009, "a"]).career).toEqual([stint("a", 2007, 2010)]);
  });

  test("a career NB holds is filled, extended both ways and never changed in place", () => {
    const held = [stint("a", 2009, 2010), stint("nba", 2012, 2015)];
    const before = structuredClone(held);
    expect(fold(held, [2009, "a"], [2010, "a"], [2011, "a"]).career).toEqual([stint("a", 2008, 2011), stint("nba", 2012, 2015)]);
    expect(held).toEqual(before);
    expect(fold([stint("a", 2007, 2012)], [2009, "a"]).career).toEqual([stint("a", 2007, 2012)]);
  });

  test("an unlinked school's seasons come back; an undated stint counts as present", () => {
    expect(fold([stint("a")], [2009, "a"], [2010, "unlinked"])).toEqual({
      career: [stint("a")],
      unlinked: seasons([2010, "unlinked"]),
    });
  });
});
