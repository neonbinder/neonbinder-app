/** NEO-835 - one person in both college files: the pure rule. Every person, school and id is invented. */
import { describe, expect, test } from "vitest";
import { resolveBothFiles, type CollegeFile } from "./bothFiles";
import { collegeRuleOut, type NbPro } from "./samePerson";
import type { CollegeGender, SchoolSeasonRow } from "./samePersonRecords";

const NAME = "Juniper Kestrelby";
type Seen = { id?: string; name?: string; label: number; school?: string; games?: number; born?: string };

function file(gender: CollegeGender, seen: Seen[]): CollegeFile {
  return {
    rows: seen.map(({ id = "1", name = NAME, label, school = "A", games = 20 }): SchoolSeasonRow => ({
      gender, athleteId: id, name, label, school, rows: games,
    })),
    bios: seen.flatMap(({ id = "1", label, born }) => (born ? [{ gender, athleteId: id, label, birthDate: born }] : [])),
  };
}
const pro = (over: Partial<NbPro> = {}): NbPro => ({
  playerId: "pro1", nameNormalized: "juniper kestrelby", league: "wnba", athleteIds: ["1"], collegeStints: [], ...over,
});
/** Both loads' answers, so each test says what either order gives. */
const both = (men: Seen[], women: Seen[], pros: NbPro[] = []) => {
  const [m, w] = [file("men", men), file("women", women)];
  return { men: resolveBothFiles({ mine: m, theirs: w, pros }), women: resolveBothFiles({ mine: w, theirs: m, pros }) };
};

describe("who is left out", () => {
  test("the side with fewer seasons, in either file", () => {
    const real = [{ label: 2010 }, { label: 2011 }];
    const one = both([{ label: 2010, school: "B" }], real);
    expect(one.men).toMatchObject({ people: [], leftOut: [{ athleteIds: ["1"], by: "two schools in one season" }], inBothFiles: 1 });
    expect(one.women).toMatchObject({ people: [{ athleteIds: ["1"] }], leftOut: [] });
    const other = both(real, [{ label: 2010, school: "B" }]);
    expect([other.men.leftOut.length, other.women.leftOut.length]).toEqual([0, 1]);
  });

  test("as many seasons: the one with fewer games; as many games too: both", () => {
    const at = (school: string, games: number): Seen[] => [{ label: 2010, school, games }];
    const fewer = both(at("A", 33), at("B", 1));
    expect([fewer.men.leftOut.length, fewer.women.leftOut.length]).toEqual([0, 1]);
    const tie = both(at("A", 5), at("B", 5));
    expect([tie.men.leftOut.length, tie.women.leftOut.length]).toEqual([1, 1]);
  });

  test("by each college rule-out, and nothing else", () => {
    const by = (man: Seen, ...woman: Seen[]) => both([man], woman).men.leftOut.map((l) => l.by);
    expect(by({ label: 2010, born: "1990-01-01" }, { label: 2010, born: "1991-01-01" }, { label: 2011 })).toEqual(["birth dates differ"]);
    expect(by({ label: 2010 }, { label: 2016 }, { label: 2017 })).toEqual(["too many seasons"]);
    expect(by({ label: 2010 }, { label: 2015 }, { label: 2016 })).toEqual([]);
    expect(by({ label: 2010, school: "B" }, { label: 2011 }, { label: 2012 })).toEqual([]);
  });

  test("never for an id under another name, or a name under another id", () => {
    for (const man of [{ name: "Dexter Quillfeather" }, { id: "2" }]) {
      const { men, women } = both([{ label: 2010, school: "B", ...man }], [{ label: 2010 }, { label: 2011 }]);
      expect(men).toMatchObject({ people: [{ athleteIds: [man.id ?? "1"] }], leftOut: [], inBothFiles: 0 });
      expect(women.people).toHaveLength(1);
    }
  });
});

describe("a pro of the other gender's league", () => {
  test("gets the college seasons, and the later ones are listed", () => {
    const { men } = both([{ label: 2010 }, { label: 2011 }], [], [pro({ firstYear: 2010 })]);
    expect(men.people).toMatchObject([{ otherFilePro: "pro1", seasons: [{ label: 2010, school: "A" }] }]);
    expect(men.strayCollegeSeasons).toMatchObject([{ playerId: "pro1", seasons: [{ label: 2011 }] }]);
  });

  test("is told apart by NB's own facts, and by what her own file gives her", () => {
    const row: Seen[] = [{ label: 2010, born: "1990-01-01" }];
    expect(both(row, [], [pro({ birthDate: "1991-01-01" })]).men.leftOut).toMatchObject([{ by: "birth dates differ", playerId: "pro1" }]);
    const elsewhere = pro({ collegeStints: [{ school: "B", fromYear: 2008, toYear: 2011 }] });
    expect(both(row, [], [elsewhere]).men.leftOut).toMatchObject([{ by: "two schools in one season" }]);
    expect(both(row, [{ label: 2010, school: "B" }], [pro()]).men.leftOut).toMatchObject([{ by: "two schools in one season" }]);
  });

  test.each([
    ["birth date", { birthDate: "1990-01-01" }],
    ["college stint", { firstYear: 2014, collegeStints: [{ school: "A", fromYear: 2009, toYear: 2011 }] }],
    ["first pro year", { firstYear: 2011 }],
  ] as const)("is who a row is when the women's file matched her by %s, with no pro id or another one", (proof, facts) => {
    for (const athleteIds of [[], ["9"]]) {
      const her = [{ label: 2010, born: "1990-01-01" }, { label: 2011 }];
      const { men, women } = both([{ label: 2010 }], her, [pro({ athleteIds, ...facts, collegeStints: [...(facts.collegeStints ?? [])] })]);
      expect(women.people).toMatchObject([{ pro: { playerId: "pro1", proof } }]);
      expect(men).toMatchObject({ people: [{ otherFilePro: "pro1", seasons: [{ label: 2010 }] }], leftOut: [], inBothFiles: 1 });
    }
  });

  test("is not who a row is when its id is already on another NB player", () => {
    const mine = file("men", [{ label: 2010 }]);
    const holders = new Map([["men:1", [{ playerId: "other", nameNormalized: "juniper kestrelby" }]]]);
    const r = resolveBothFiles({ mine, theirs: file("women", []), pros: [pro()], holders });
    expect(r.people).toMatchObject([{ athleteIds: ["1"], heldBy: ["other"] }]);
    expect(r.people[0].otherFilePro).toBeUndefined();
    expect(r.heldElsewhere).toEqual([{ athleteIds: ["1"], name: NAME, playerId: "pro1", heldBy: ["other"] }]);
  });

  test("is not a same-name pro with another id: that person is made, and the gender guard stands", () => {
    const { men } = both([{ label: 2010 }], [], [pro({ athleteIds: ["9"] })]);
    expect(men.people).toEqual([expect.not.objectContaining({ otherFilePro: expect.anything() })]);
    expect(men.unprovenPros).toEqual([]);
  });

  test("her second college id is proven by the stray row's school, whichever file is loaded first", () => {
    const her = [{ id: "2", label: 2009 }, { id: "2", label: 2010 }];
    const seasons = (stints: NbPro["collegeStints"]) =>
      both([{ label: 2010 }], her, [pro({ firstYear: 2012, collegeStints: stints })]).women.people.map((p) => p.pro);
    expect(seasons([])).toEqual([{ playerId: "pro1", proof: "college stint" }]);
    // As NB holds it once the men's file is in.
    expect(seasons([{ school: "A", fromYear: 2009, toYear: 2010 }])).toEqual(seasons([]));
  });
});

test("no pro beside him is listed for someone left out", () => {
  const nba = pro({ playerId: "pro2", league: "nba", athleteIds: ["9"] });
  const { men } = both([{ label: 2010, school: "B" }], [{ label: 2010 }, { label: 2011 }], [nba]);
  expect(men).toMatchObject({ people: [], unprovenPros: [] });
});

test("whichever file has the birth date, both loads give it to the player they make", () => {
  const { men, women } = both([{ label: 2010 }], [{ label: 2010, born: "1990-01-01" }]);
  expect([men.people[0].birthDate, women.people[0].birthDate]).toEqual(["1990-01-01", "1990-01-01"]);
});

test("collegeRuleOut: no seasons on a side rules nothing out but a birth date", () => {
  const some = { birthDate: "1990-01-01", seasons: [{ label: 2010, school: "A" }] };
  expect(collegeRuleOut({ seasons: [] }, some)).toBeUndefined();
  expect(collegeRuleOut({ birthDate: "1991-01-01", seasons: [] }, some)).toBe("birth dates differ");
});
