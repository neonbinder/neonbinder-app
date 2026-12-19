/**
 * NEO-907 (H2): head-coach seasons from the NHL's per-franchise records, over
 * synthetic rows and synthetic coaching-history HTML (invented names).
 */
import { describe, expect, test } from "vitest";
import {
  MAX_HISTORY_CHARS,
  MAX_HISTORY_LINES,
  coachNameKey,
  coachStints,
  franchiseTeamIn,
  parseCoachingHistory,
  planCoachSeasons,
  settleCoachSeasons,
} from "./coachSeasons";
import type { NhlCoachFranchiseRecord, NhlFranchiseTeam } from "./types";

const rec = (over: Partial<NhlCoachFranchiseRecord>): NhlCoachFranchiseRecord => ({
  nhlCoachId: "1",
  nhlPlayerId: null,
  coachName: "Ann Sample",
  franchiseId: "10",
  startSeason: 2010,
  endSeason: 2012,
  seasons: 3,
  ...over,
});

const teams: NhlFranchiseTeam[] = [
  { franchiseId: "10", nhlTeamId: "7", firstSeason: 1967, lastSeason: null },
  { franchiseId: "20", nhlTeamId: "30", firstSeason: 1990, lastSeason: 2009 },
  { franchiseId: "20", nhlTeamId: "31", firstSeason: 2010, lastSeason: null },
];

const li = (...lines: string[]) =>
  `<ul class="striped-list">\r\n${lines.map((l) => `\t<li>${l}</li>`).join("\r\n")}\r\n</ul>`;

describe("settleCoachSeasons", () => {
  test("seasons equal to the span: every season in it", () => {
    expect(settleCoachSeasons(rec({}), undefined)).toEqual({ kind: "settled", seasons: [2010, 2011, 2012], via: "span" });
  });

  test("a span over the lockout is counted without 2004: 2003 to 2005 is two seasons", () => {
    expect(settleCoachSeasons(rec({ startSeason: 2003, endSeason: 2005, seasons: 2 }), undefined)).toEqual({
      kind: "settled",
      seasons: [2003, 2005],
      via: "span",
    });
    // A count that included the lockout year would be more than the seasons played.
    expect(settleCoachSeasons(rec({ startSeason: 2003, endSeason: 2005, seasons: 3 }), undefined)).toEqual({
      kind: "skipped",
      reason: "season-count",
    });
  });

  test("a gap is settled by the dated history when its count equals seasons", () => {
    const tenures = parseCoachingHistory(
      li(
        "Ann Sample: Oct. 4, 2010 &ndash; Nov. 30, 2010",
        "Ann Sample: Nov. 3, 2012 &ndash; Feb. 1, 2014",
      ),
      2026,
    );
    expect(settleCoachSeasons(rec({ startSeason: 2010, endSeason: 2013, seasons: 3 }), tenures)).toEqual({
      kind: "settled",
      seasons: [2010, 2012, 2013],
      via: "tenure",
    });
  });

  test("a dated history that gives the right count but other ends than the record is not used: the record is skipped", () => {
    // Three dated seasons (2011, 2012, 2013) inside a record that says 2010 to 2013.
    const tenures = parseCoachingHistory(li("Ann Sample: Oct. 4, 2011 &ndash; Feb. 1, 2014"), 2026);
    expect(settleCoachSeasons(rec({ startSeason: 2010, endSeason: 2013, seasons: 3 }), tenures)).toEqual({
      kind: "skipped",
      reason: "season-count",
    });
    // The last season is the one that differs.
    const early = parseCoachingHistory(li("Ann Sample: Oct. 4, 2010 &ndash; Feb. 1, 2013"), 2026);
    expect(settleCoachSeasons(rec({ startSeason: 2010, endSeason: 2013, seasons: 3 }), early)).toEqual({
      kind: "skipped",
      reason: "season-count",
    });
  });

  test("a history whose count differs is not used: two seasons are the endpoints, more are skipped", () => {
    const tenures = parseCoachingHistory(li("Ann Sample: Oct. 4, 2010 &ndash; Nov. 30, 2010"), 2026);
    expect(settleCoachSeasons(rec({ startSeason: 2010, endSeason: 2015, seasons: 2 }), tenures)).toEqual({
      kind: "settled",
      seasons: [2010, 2015],
      via: "endpoints",
    });
    expect(settleCoachSeasons(rec({ startSeason: 2010, endSeason: 2015, seasons: 3 }), tenures)).toEqual({
      kind: "skipped",
      reason: "season-count",
    });
    expect(settleCoachSeasons(rec({ startSeason: 2010, endSeason: 2015, seasons: 3 }), undefined)).toEqual({
      kind: "skipped",
      reason: "season-count",
    });
  });

  test("a coach the history does not name is a count of nothing", () => {
    const tenures = parseCoachingHistory(li("Somebody Else: Oct. 4, 2010 &ndash; Nov. 30, 2010"), 2026);
    expect(settleCoachSeasons(rec({ startSeason: 2010, endSeason: 2015, seasons: 4 }), tenures).kind).toBe("skipped");
  });

  test("records that cannot be true are invalid, not guessed", () => {
    for (const over of [
      { startSeason: 2012, endSeason: 2010 },
      { startSeason: 2004, endSeason: 2004, seasons: 1 },
      { seasons: 0 },
      { seasons: 2.5 },
      { startSeason: 1800, endSeason: 1801, seasons: 2 },
    ]) {
      expect(settleCoachSeasons(rec(over), undefined)).toEqual({ kind: "skipped", reason: "invalid-record" });
    }
    // more seasons than the span holds
    expect(settleCoachSeasons(rec({ seasons: 4 }), undefined)).toEqual({ kind: "skipped", reason: "season-count" });
  });
});

describe("parseCoachingHistory", () => {
  const seasonsOf = (html: string, name: string, last = 2026) =>
    [...(parseCoachingHistory(html, last).get(coachNameKey(name)) ?? [])].sort((a, b) => a - b);

  test("a hire in the summer starts next season; a firing in the summer ends the last one", () => {
    expect(seasonsOf(li("Cy Test: June 10, 2015 &ndash; Aug. 1, 2016"), "Cy Test")).toEqual([2015]);
    expect(seasonsOf(li("Cy Test: Oct. 10, 2015 &ndash; Apr. 12, 2016"), "Cy Test")).toEqual([2015]);
    expect(seasonsOf(li("Cy Test: Jan. 10, 2016 &ndash; Feb. 1, 2016"), "Cy Test")).toEqual([2015]);
  });

  test("Present runs to the last season given", () => {
    expect(seasonsOf(li("Cy Test: Feb. 10, 2022&nbsp;&ndash; Present"), "Cy Test", 2024)).toEqual([2021, 2022, 2023, 2024]);
  });

  test("a date with no year takes the other date's; a start after the end is the year before", () => {
    expect(seasonsOf(li("Cy Test: Oct. 11&nbsp;&ndash; Dec. 11, 1979"), "Cy Test")).toEqual([1979]);
    expect(seasonsOf(li("Cy Test: Dec. 14&nbsp;&ndash; Feb. 2, 1980"), "Cy Test")).toEqual([1979]);
    expect(seasonsOf(li("Cy Test: Oct. 20, 1995"), "Cy Test")).toEqual([1995]);
    expect(seasonsOf(li("Cy Test: Oct. 5-12, 1999"), "Cy Test")).toEqual([1999]);
  });

  test("two tenures of one name add; co-coaches share; accents and case fold", () => {
    const html = li(
      "Dee Fault and Eve Rest: Oct. 4, 2000 &ndash; Dec. 1, 2000",
      "D&eacute;e Fault: Oct. 4, 2003 &ndash; Dec. 1, 2003",
    );
    expect(seasonsOf(html, "Dee Fault")).toEqual([2000, 2003]);
    expect(seasonsOf(html, "EVE REST")).toEqual([2000]);
  });

  test("a span over the lockout year gives no 2004", () => {
    expect(seasonsOf(li("Cy Test: Oct. 4, 2002 &ndash; Apr. 1, 2006"), "Cy Test")).toEqual([2002, 2003, 2005]);
  });

  test("footnotes, notes and lines with no readable dates are ignored", () => {
    const html = li(
      "* Interim coaches are listed",
      "^ A note about a thing",
      "No colon here",
      "Cy Test: sometime in the fall",
      "Cy Test: Smarch 40, 2001 &ndash; Present",
      "Cy Test: Oct. 4, 2010 &ndash; Dec. 1, 2010 (co-coach)",
    );
    expect(seasonsOf(html, "Cy Test")).toEqual([2010]);
  });

  test("markup in a line is stripped to text; script text is only text, so its line is not a tenure", () => {
    const ok = li('<a href="javascript:alert(1)">Cy Test</a>: <b>Oct. 4, 2010</b> &ndash; <span>Dec. 1, 2010</span>');
    expect(seasonsOf(ok, "Cy Test")).toEqual([2010]);
    const hostile = li("Cy Test: Oct. 4, 2010 &ndash; <script>x()</script>Dec. 1, 2010");
    expect(seasonsOf(hostile, "Cy Test")).toEqual([]);
  });

  test("bounded: too long a page, too many lines, a line too long, an unclosed tag", () => {
    expect(parseCoachingHistory(" ".repeat(MAX_HISTORY_CHARS + 1) + li("Cy Test: Oct. 4, 2010 &ndash; Dec. 1, 2010"), 2026).size).toBe(0);
    const many = li(...Array.from({ length: MAX_HISTORY_LINES + 50 }, (_, i) => `Coach${String.fromCharCode(97 + (i % 26))}${i}: Oct. 4, 2010 &ndash; Dec. 1, 2010`));
    expect(parseCoachingHistory(many, 2026).size).toBe(MAX_HISTORY_LINES);
    const long = li(`Cy Test: Oct. 4, 2010 &ndash; Dec. 1, 2010 ${"x".repeat(1000)}`);
    expect(parseCoachingHistory(long, 2026).size).toBe(0);
    expect(parseCoachingHistory("<li>Cy Test: Oct. 4, 2010 &ndash; Dec. 1, 2010", 2026).size).toBe(1);
    expect(parseCoachingHistory("<li <li <li " + "<".repeat(5000), 2026).size).toBe(0);
    expect(parseCoachingHistory("", 2026).size).toBe(0);
  });

  test("a numeric entity out of range or a surrogate reads as nothing, not an error", () => {
    expect(() => parseCoachingHistory(li("Cy &#99999999; Test: &#xD800; Oct. 4, 2010"), 2026)).not.toThrow();
  });
});

describe("franchiseTeamIn", () => {
  test("the team a franchise played under that season; none or two rows is null", () => {
    expect(franchiseTeamIn(teams, "20", 2009)).toBe("30");
    expect(franchiseTeamIn(teams, "20", 2010)).toBe("31");
    expect(franchiseTeamIn(teams, "20", 1989)).toBeNull();
    expect(franchiseTeamIn(teams, "99", 2000)).toBeNull();
    const overlap = [...teams, { franchiseId: "10", nhlTeamId: "8", firstSeason: 2000, lastSeason: null }];
    expect(franchiseTeamIn(overlap, "10", 2005)).toBeNull();
  });
});

describe("planCoachSeasons", () => {
  test("every record to its coached seasons on the team of the season, sorted", () => {
    const plan = planCoachSeasons({
      records: [
        rec({ nhlCoachId: "2", coachName: "Bo Two", franchiseId: "20", startSeason: 2009, endSeason: 2010, seasons: 2, nhlPlayerId: "8990001" }),
        rec({}),
      ],
      histories: [],
      franchiseTeams: teams,
      lastSeason: 2026,
    });
    expect(plan.coached.map((c) => [c.season, c.nhlTeamId, c.nhlCoachId, c.via])).toEqual([
      [2009, "30", "2", "span"],
      [2010, "7", "1", "span"],
      [2010, "31", "2", "span"],
      [2011, "7", "1", "span"],
      [2012, "7", "1", "span"],
    ]);
    expect(plan.coached.find((c) => c.nhlCoachId === "2")?.nhlPlayerId).toBe("8990001");
    expect(plan.counts).toEqual({
      records: 2,
      coaches: 2,
      coachedSeasons: 5,
      bySpan: 2,
      byTenure: 0,
      byEndpoints: 0,
      skipped: 0,
    });
  });

  test("a gap is settled from its own franchise's history; another franchise's page is not read", () => {
    const plan = planCoachSeasons({
      records: [rec({ startSeason: 2010, endSeason: 2013, seasons: 3 })],
      histories: [
        { franchiseId: "20", html: li("Ann Sample: Oct. 4, 2010 &ndash; Apr. 1, 2014") },
        {
          franchiseId: "10",
          html: li("Ann Sample: Oct. 4, 2010 &ndash; Nov. 30, 2010", "Ann Sample: Nov. 3, 2012 &ndash; Feb. 1, 2014"),
        },
      ],
      franchiseTeams: teams,
      lastSeason: 2026,
    });
    expect(plan.coached.map((c) => c.season)).toEqual([2010, 2012, 2013]);
    expect(plan.counts).toMatchObject({ byTenure: 1, skipped: 0 });
  });

  test("a record that cannot be settled is skipped and listed, and his other franchise still counts", () => {
    const plan = planCoachSeasons({
      records: [
        rec({ nhlCoachId: "9", coachName: "Gus Maroon", startSeason: 1924, endSeason: 1933, seasons: 7, franchiseId: "10" }),
        rec({ nhlCoachId: "9", coachName: "Gus Maroon", startSeason: 2010, endSeason: 2011, seasons: 2, franchiseId: "20" }),
      ],
      histories: [],
      franchiseTeams: teams,
      lastSeason: 2026,
    });
    expect(plan.skipped).toEqual([
      {
        nhlCoachId: "9",
        coachName: "Gus Maroon",
        franchiseId: "10",
        startSeason: 1924,
        endSeason: 1933,
        seasons: 7,
        reason: "season-count",
      },
    ]);
    expect(plan.coached.map((c) => c.season)).toEqual([2010, 2011]);
    expect(plan.counts.coaches).toBe(1);
  });

  test("a record that ends after the newest season is invalid before any span is expanded", () => {
    // 99989999 is the season id the source would give: start year 9998.
    const plan = planCoachSeasons({
      records: [rec({ startSeason: 2010, endSeason: 9998, seasons: 3 }), rec({ nhlCoachId: "2", endSeason: 2027, seasons: 18, startSeason: 2010 })],
      histories: [{ franchiseId: "10", html: li("Ann Sample: Oct. 4, 2010 &ndash; Present") }],
      franchiseTeams: teams,
      lastSeason: 2026,
    });
    expect(plan.coached).toEqual([]);
    expect(plan.skipped.map((x) => x.reason)).toEqual(["invalid-record", "invalid-record"]);
    expect(plan.counts).toMatchObject({ bySpan: 0, byTenure: 0, byEndpoints: 0, skipped: 2 });
  });

  test("a record that ends in the newest season is still read", () => {
    const plan = planCoachSeasons({
      records: [rec({ startSeason: 2025, endSeason: 2026, seasons: 2 })],
      histories: [],
      franchiseTeams: teams,
      lastSeason: 2026,
    });
    expect(plan.coached.map((c) => c.season)).toEqual([2025, 2026]);
  });

  test("a season no single team row of the franchise covers skips the whole record, naming the season", () => {
    const plan = planCoachSeasons({
      records: [rec({ franchiseId: "20", startSeason: 1989, endSeason: 1990, seasons: 2 })],
      histories: [],
      franchiseTeams: teams,
      lastSeason: 2026,
    });
    expect(plan.coached).toEqual([]);
    expect(plan.skipped).toMatchObject([{ reason: "no-team", detail: "season 1989" }]);
  });

  test("a hostile history never settles a record it does not match, and never throws", () => {
    const plan = planCoachSeasons({
      records: [rec({ startSeason: 2010, endSeason: 2020, seasons: 5 })],
      histories: [{ franchiseId: "10", html: "<li>".repeat(100000) }],
      franchiseTeams: teams,
      lastSeason: 2026,
    });
    expect(plan.skipped).toHaveLength(1);
  });

  test("the same coach, team and season is written once", () => {
    const plan = planCoachSeasons({ records: [rec({}), rec({})], histories: [], franchiseTeams: teams, lastSeason: 2026 });
    expect(plan.coached).toHaveLength(3);
  });
});

describe("coachStints", () => {
  const plan = (records: NhlCoachFranchiseRecord[]) =>
    planCoachSeasons({ records, histories: [], franchiseTeams: teams, lastSeason: 2026 });

  test("the same club in 2003 and 2005 is one unbroken stint (the lockout is no break)", () => {
    const { coached } = plan([rec({ startSeason: 2003, endSeason: 2005, seasons: 2 })]);
    expect(coached.map((c) => c.season)).toEqual([2003, 2005]);
    expect(coachStints(coached)).toEqual([{ nhlCoachId: "1", nhlTeamId: "7", fromYear: 2003, toYear: 2005 }]);
  });

  test("a missing season, or another team, is a new stint", () => {
    const gap = plan([rec({ startSeason: 2003, endSeason: 2006, seasons: 2 })]);
    expect(coachStints(gap.coached).map((s) => [s.fromYear, s.toYear])).toEqual([
      [2003, 2003],
      [2006, 2006],
    ]);
    const moved = plan([rec({ franchiseId: "20", startSeason: 2009, endSeason: 2010, seasons: 2 })]);
    expect(coachStints(moved.coached).map((s) => [s.nhlTeamId, s.fromYear, s.toYear])).toEqual([
      ["30", 2009, 2009],
      ["31", 2010, 2010],
    ]);
  });
});
