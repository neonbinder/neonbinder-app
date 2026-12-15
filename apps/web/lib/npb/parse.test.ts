/**
 * NEO-827: the npb.jp page readers, on SYNTHETIC pages. They copy the
 * structure the readers rely on (ids, classes, table shapes) with invented
 * names and ids; no npb.jp page or real player data is in this repo.
 */
import { describe, expect, test } from "vitest";
import {
  MAX_HTML_CHARS,
  parseAllIndex,
  parseDottedDate,
  parseEnDate,
  parseEnglishName,
  parseJaDate,
  parsePlayerEn,
  parsePlayerJa,
  parseRoster,
  parseYearTeamList,
} from "./parse";

const indexPage = (links: string): string =>
  `<html><body><div id="pl_ly_result"><div id="y1950"><h5>1950</h5><ul>${links}</ul></div></div></body></html>`;
const indexLink = (year: number, code: string, label: string): string =>
  `<li><a href="/bis/players/search/yearly/${year}/${code}/">${label}</a></li>`;

const unit = (id: string, name: string, extra = ""): string => `
  <a href="/bis/players/${id}.html" class="player_unit_1 ${extra}">
    <div><dl><dd class="name">
        ${name}
    </dd><dd class="note">1950</dd></dl></div>
  </a>`;
const listPage = (units: string): string =>
  `<html><body><nav><a href="/bis/players/99999999.html">menu</a></nav>
   <section id="pl_result_list"><h4>list</h4><div class="three_column_player">${units}</div></section>
   <footer><a href="/bis/players/88888888.html" class="player_unit_1">footer</a></footer></body></html>`;

const statRow = (year: string, team: string): string => `
  <tr class="registerStats">
    <td class="year">
        ${year}
    </td>
    <td class="team">${team}</td>
    <td>10</td><td>20</td>
  </tr>`;
const jaPage = (opts: {
  name?: string;
  kana?: string;
  birth?: string | null;
  rows?: string;
}): string => `<html><body>
  <div id="pc_v_wrap"><div id="pc_v_name"><ul>
    <li id="pc_v_no">7</li>
    <li id="pc_v_name">${opts.name ?? "山川　太郎"}        </li>
    <li id="pc_v_kana">${opts.kana ?? "やまかわ・たろう"}</li>
  </ul></div></div>
  <section id="pc_bio"><table>
    <tr><th>ポジション</th><td>投手</td></tr>
    ${opts.birth === null ? "" : `<tr><th>生年月日</th><td>${opts.birth ?? "1924年4月15日"}</td></tr>`}
  </table></section>
  <table id="tablefix_b"><thead><tr><th class="year">年度</th><th class="team">所属球団</th></tr></thead>
  <tbody>${opts.rows ?? statRow("1947", "太　陽") + statRow("1948", "大　陽")}
  <tr class="registerStats"><td class="year"></td><td class="team">通　算</td></tr></tbody></table>
</body></html>`;

const enPage = (name: string, born: string | null): string => `<html><body>
  <ul><li id="pc_v_no">20</li><li id="pc_v_name">${name}</li></ul>
  <section id="pc_bio"><table>
    <tr><th>Position</th><td>Pitcher</td></tr>
    ${born === null ? "" : `<tr><th>Born</th><td>${born}</td></tr>`}
  </table></section></body></html>`;

const rosterRow = (id: string, name: string, born: string): string =>
  `<tr class="rosterPlayer"><td>31</td><td class="rosterRegister"><a href="/bis/eng/players/${id}.html">${name}</a></td><td>${born}</td><td>175</td></tr>`;
const rosterPage = (rows: string, h2 = "2026 Roster"): string =>
  `<html><body><h1>Example League Office</h1><table><tr><td class="tenametitle"><h1>Example Foxes</h1></td></tr><tr><td class="tenamesubtitle"><h2>${h2}</h2></td></tr></table><table>${rows}</table></body></html>`;

describe("dates and names", () => {
  test("Japanese dates", () => {
    expect(parseJaDate("1924年4月15日")).toBe("1924-04-15");
    expect(parseJaDate("２００１年２月９日")).toBe("2001-02-09");
    expect(parseJaDate("1924年4月")).toBeNull();
    expect(parseJaDate("1923年2月29日")).toBeNull();
    expect(parseJaDate("2000年2月29日")).toBe("2000-02-29");
    expect(parseJaDate("")).toBeNull();
  });

  test("English dates, full and abbreviated months", () => {
    expect(parseEnDate("November 3, 1992")).toBe("1992-11-03");
    expect(parseEnDate("Jul. 2, 1999")).toBe("1999-07-02");
    expect(parseEnDate("Sept. 9, 1980")).toBe("1980-09-09");
    expect(parseEnDate("May 31, 1970")).toBe("1970-05-31");
    expect(parseEnDate("Foo 3, 1992")).toBeNull();
    expect(parseEnDate("Apr. 31, 1992")).toBeNull();
    expect(parseEnDate("1992")).toBeNull();
  });

  test("dotted dates", () => {
    expect(parseDottedDate("1979.03.20")).toBe("1979-03-20");
    expect(parseDottedDate("1979.13.20")).toBeNull();
  });

  test("a generational suffix between family and given", () => {
    expect(parseEnglishName("Tester, Jr., Alex")).toEqual({ family: "Tester", given: "Alex", name: "Alex Tester Jr.", suffix: "Jr." });
    expect(parseEnglishName("Tester, III, Alex")?.name).toBe("Alex Tester III");
    expect(parseEnglishName("Tester, sr, Alex")?.name).toBe("Alex Tester sr");
    expect(parseEnglishName("Tester, IV, Alex")?.suffix).toBe("IV");
    expect(parseEnglishName("Tester, II , Alex")?.name).toBe("Alex Tester II");
    // Any other three-part name, or a suffix with an empty part, still refuses.
    expect(parseEnglishName("Tester, Junior, Alex")).toBeNull();
    expect(parseEnglishName("Tester, V, Alex")).toBeNull();
    expect(parseEnglishName("Tester, Jr.,")).toBeNull();
    expect(parseEnglishName("Tester, , Alex")).toBeNull();
    // Without a given name a lone suffix is still not a name.
    expect(parseEnglishName("Tester, Jr.")).toEqual({ family: "Tester", given: "Jr.", name: "Jr. Tester" });
  });

  test("English names", () => {
    expect(parseEnglishName("Yamakawa, Taro")).toEqual({ family: "Yamakawa", given: "Taro", name: "Taro Yamakawa" });
    expect(parseEnglishName("Kuro")).toEqual({ family: "Kuro", given: null, name: "Kuro" });
    expect(parseEnglishName("O'Neil, Jo-Ann")?.name).toBe("Jo-Ann O'Neil");
    expect(parseEnglishName("A, B, C")).toBeNull();
    expect(parseEnglishName("A, B, C, D")).toBeNull();
    expect(parseEnglishName("<b>Evil</b>, X")).toBeNull();
    expect(parseEnglishName("Name1, X")).toBeNull();
    expect(parseEnglishName("")).toBeNull();
    expect(parseEnglishName("A".repeat(81))).toBeNull();
  });
});

describe("parseAllIndex", () => {
  test("year x franchise entries, repeated links once", () => {
    const html = indexPage(
      indexLink(1950, "1950001", "テスト狐") + indexLink(1950, "1950002", "試験狸") + indexLink(1950, "1950001", "テスト狐"),
    );
    expect(parseAllIndex(html)).toEqual([
      { year: 1950, code: "1950001", label: "テスト狐" },
      { year: 1950, code: "1950002", label: "試験狸" },
    ]);
  });

  test("another page, no links, or too large is null", () => {
    expect(parseAllIndex("<html><body>nothing</body></html>")).toBeNull();
    expect(parseAllIndex(indexPage(""))).toBeNull();
    expect(parseAllIndex(indexPage('<li><a href="/bis/players/search/yearly/1950/12/">x</a></li>'))).toBeNull();
    expect(parseAllIndex(indexPage(indexLink(1950, "1950001", "x")) + " ".repeat(MAX_HTML_CHARS))).toBeNull();
  });
});

describe("parseYearTeamList", () => {
  test("player ids in page order, only inside the list section", () => {
    const html = listPage(unit("11111111", "山川　太郎", "old_player") + unit("22222222", "海野　次郎") + unit("11111111", "山川　太郎"));
    expect(parseYearTeamList(html)).toEqual(["11111111", "22222222"]);
  });

  test("an empty list is an answer; a page with no list section is not", () => {
    expect(parseYearTeamList(listPage(""))).toEqual([]);
    expect(parseYearTeamList("<html><body>error</body></html>")).toBeNull();
  });
});

describe("parsePlayerJa", () => {
  test("kanji, kana, birth date and the year/team rows", () => {
    const p = parsePlayerJa(jaPage({}));
    expect(p).toEqual({
      kanji: "山川　太郎",
      kana: "やまかわ・たろう",
      registeredKana: null,
      romajiName: null,
      birthDate: "1924-04-15",
      birthDateRaw: "1924年4月15日",
      stints: [
        { year: 1947, team: "太陽" },
        { year: 1948, team: "大陽" },
      ],
    });
  });

  test("a batting and a pitching table do not double a season", () => {
    const rows = statRow("2021", "テスト") + statRow("2022", "テスト") + statRow("2021", "テスト") + statRow("2022", "テスト");
    expect(parsePlayerJa(jaPage({ rows }))?.stints).toEqual([
      { year: 2021, team: "テスト" },
      { year: 2022, team: "テスト" },
    ]);
  });

  test("the same year with two clubs keeps both", () => {
    const rows = statRow("1952", "甲") + statRow("1952", "乙");
    expect(parsePlayerJa(jaPage({ rows }))?.stints).toEqual([
      { year: 1952, team: "甲" },
      { year: 1952, team: "乙" },
    ]);
  });

  test("a foreign player's kana field holds romaji, returned raw and apart from kana", () => {
    const p = parsePlayerJa(jaPage({ name: "Ａ．テスト", kana: "ALEX TESTER" }));
    expect(p?.kana).toBeNull();
    expect(p?.romajiName).toBe("ALEX TESTER");
    expect(p?.kanji).toBe("Ａ．テスト");
  });

  test("a registered name with the Latin name in brackets reads the Latin; the katakana is ignored", () => {
    for (const kana of [
      "クイル・フェラント　(QUILL FERRENT)",
      "クイル・フェラント　（QUILL FERRENT）",
      "クイル・フェラント(QUILL FERRENT)",
      "クイル・フェラント （QUILL FERRENT)",
    ]) {
      const p = parsePlayerJa(jaPage({ kana }));
      expect(p).toMatchObject({ kana: null, registeredKana: null, romajiName: "QUILL FERRENT" });
    }
  });

  test("full-width Latin in the registered part, and a period in the Latin name", () => {
    const p = parsePlayerJa(jaPage({ kana: "Ｑ・J・フェラント (Q.J. FERRENT)" }));
    expect(p).toMatchObject({ kana: null, registeredKana: null, romajiName: "Q.J. FERRENT" });
  });

  test("a hiragana registered name with the real name's kana in brackets", () => {
    for (const kana of ["くいる（ふぇらんと・くいる）", "くいる(ふぇらんと・くいる)", "くいる　（ふぇらんと・くいる）"]) {
      expect(parsePlayerJa(jaPage({ kana }))).toMatchObject({
        kana: "ふぇらんと・くいる",
        registeredKana: "くいる",
        romajiName: null,
      });
    }
  });

  test("an empty registered name is no registered kana; a non-kana one is none either", () => {
    expect(parsePlayerJa(jaPage({ kana: "（ふぇらんと・くいる）" }))).toMatchObject({
      kana: "ふぇらんと・くいる",
      registeredKana: null,
    });
    expect(parsePlayerJa(jaPage({ kana: "Ｑ（ふぇらんと・くいる）" }))).toMatchObject({
      kana: "ふぇらんと・くいる",
      registeredKana: null,
    });
  });

  test("a bracket whose inside is neither kana nor Latin is null, as is a quoted nickname or an empty reading", () => {
    expect(parsePlayerJa(jaPage({ kana: "くいる（１２３）" }))).toBeNull();
    expect(parsePlayerJa(jaPage({ kana: "くいる（）" }))).toBeNull();
    expect(parsePlayerJa(jaPage({ kana: "くいる（フェラント 2）" }))).toBeNull();
    expect(parsePlayerJa(jaPage({ kana: "“QUILL”ALEX FERRENT" }))).toBeNull();
    expect(parsePlayerJa(jaPage({ kana: "" }))).toBeNull();
  });

  test("a reading with no bracket keeps registeredKana null", () => {
    expect(parsePlayerJa(jaPage({}))?.registeredKana).toBeNull();
    expect(parsePlayerJa(jaPage({ kana: "ALEX TESTER" }))?.registeredKana).toBeNull();
  });

  test("a blank birth cell is null, an unreadable one is kept as text", () => {
    expect(parsePlayerJa(jaPage({ birth: "" }))).toMatchObject({ birthDate: null, birthDateRaw: "" });
    expect(parsePlayerJa(jaPage({ birth: "1924年4月" }))).toMatchObject({ birthDate: null, birthDateRaw: "1924年4月" });
  });

  test("an unknown shape is null", () => {
    expect(parsePlayerJa("<html></html>")).toBeNull();
    expect(parsePlayerJa(jaPage({ kana: "?!" }))).toBeNull();
    expect(parsePlayerJa(jaPage({ kana: "１２３" }))).toBeNull();
    expect(parsePlayerJa(jaPage({ birth: null }))).toBeNull();
    expect(parsePlayerJa(jaPage({}) + " ".repeat(MAX_HTML_CHARS))).toBeNull();
  });

  test("more rows than a career can have is null", () => {
    const rows = Array.from({ length: 250 }, (_, i) => statRow(String(1800 + i), `T${i}`)).join("");
    expect(parsePlayerJa(jaPage({ rows }))).toBeNull();
  });
});

describe("parsePlayerEn", () => {
  test("name in NB order and the Born date", () => {
    expect(parsePlayerEn(enPage("Yamakawa, Taro", "November 3, 1992"))).toEqual({
      name: { family: "Yamakawa", given: "Taro", name: "Taro Yamakawa" },
      birthDate: "1992-11-03",
    });
  });

  test("a blank Born is null; a missing Born row or name is a refusal", () => {
    expect(parsePlayerEn(enPage("Yamakawa, Taro", ""))?.birthDate).toBeNull();
    expect(parsePlayerEn(enPage("Yamakawa, Taro", null))).toBeNull();
    expect(parsePlayerEn(enPage("", "May 5, 1990"))).toBeNull();
    expect(parsePlayerEn("<html></html>")).toBeNull();
  });
});

describe("parseRoster", () => {
  test("club, season, ids, names and dates", () => {
    const html = rosterPage(rosterRow("33333333", "Yamakawa, Taro", "Jul. 2, 1999") + rosterRow("44444444", "Umino, Jiro", "Feb. 1, 1993"));
    expect(parseRoster(html)).toEqual({
      season: 2026,
      teamName: "Example Foxes",
      players: [
        { id: "33333333", name: { family: "Yamakawa", given: "Taro", name: "Taro Yamakawa" }, birthDate: "1999-07-02" },
        { id: "44444444", name: { family: "Umino", given: "Jiro", name: "Jiro Umino" }, birthDate: "1993-02-01" },
      ],
    });
  });

  test("a row with a generational suffix parses and does not refuse the club", () => {
    const html = rosterPage(rosterRow("33333333", "Yamakawa, Taro", "Jul. 2, 1999") + rosterRow("55555555", "Tester, Jr., Alex", "Mar. 3, 1998"));
    expect(parseRoster(html)?.players).toEqual([
      { id: "33333333", name: { family: "Yamakawa", given: "Taro", name: "Taro Yamakawa" }, birthDate: "1999-07-02" },
      { id: "55555555", name: { family: "Tester", given: "Alex", name: "Alex Tester Jr.", suffix: "Jr." }, birthDate: "1998-03-03" },
    ]);
  });

  test("no heading, no season, no players or an unreadable name is null", () => {
    expect(parseRoster("<html></html>")).toBeNull();
    expect(parseRoster(rosterPage(rosterRow("33333333", "Yamakawa, Taro", "Jul. 2, 1999"), "Roster"))).toBeNull();
    expect(parseRoster(rosterPage(""))).toBeNull();
    expect(parseRoster(rosterPage(rosterRow("33333333", "", "Jul. 2, 1999")))).toBeNull();
  });
});

describe("bounded regexes: every window is capped, so a page of openers with no closers cannot scan without limit", () => {
  // Deterministic, no clock: a row whose gap is just over a cap is refused, the same
  // row with the gap inside the cap parses. An unbounded window would read both.
  const name = `<ul><li id="pc_v_name">Ferrent, Quill</li></ul>`;
  const bio = (th: string, label: string, gap: string, td: string, cell: string): string =>
    `<html><body>${name}<table><tr><th${th}>${label}</th>${gap}<td${td}>${cell}</td></tr></table></body></html>`;
  const pad = (n: number): string => " x".repeat(n / 2);
  const born = "Jul. 2, 1999";

  test("a bio row inside every window parses", () => {
    expect(parsePlayerEn(bio(pad(400), "Born", " ".repeat(400), pad(400), born))?.birthDate).toBe("1999-07-02");
    expect(parsePlayerEn(bio("", "Born", "", "", "x".repeat(1900) + born))).not.toBeNull();
  });

  test.each([
    ["th attributes", bio(pad(600), "Born", "", "", born)],
    ["the th label", bio("", "Born" + " ".repeat(600), "", "", born)],
    ["the gap between th and td", bio("", "Born", " ".repeat(600), "", born)],
    ["td attributes", bio("", "Born", "", pad(600), born)],
    ["the td content", bio("", "Born", "", "", born + "z".repeat(2100))],
  ])("a bio row with %s past its window is not read", (_label, html) => {
    expect(parsePlayerEn(html)).toBeNull();
  });

  const rosterOf = (a: string, anchor: string, mid: string, td: string, cell: string): string =>
    rosterPage(
      `<tr><td class="rosterRegister"${a}><a href="/bis/eng/players/99000001.html"${anchor}>Yamakawa, Taro</a>${mid}</td><td${td}>${cell}</td></tr>`,
    );

  test("a roster row inside every window parses", () => {
    expect(parseRoster(rosterOf(pad(400), pad(400), " ".repeat(400), pad(400), "Jul. 2, 1999"))?.players).toHaveLength(1);
  });

  test.each([
    ["the cell attributes", rosterOf(pad(600), "", "", "", "Jul. 2, 1999")],
    ["the anchor attributes", rosterOf("", pad(600), "", "", "Jul. 2, 1999")],
    ["the gap before the next cell", rosterOf("", "", " ".repeat(600), "", "Jul. 2, 1999")],
    ["the next cell attributes", rosterOf("", "", "", pad(600), "Jul. 2, 1999")],
    ["the next cell content", rosterOf("", "", "", "", "Jul. 2, 1999" + "z".repeat(2100))],
  ])("a roster row with %s past its window is not read", (_label, html) => {
    expect(parseRoster(html)).toBeNull();
  });

  test("a page of unclosed th openers is refused", () => {
    // Small on purpose: the caps, pinned above, are what keep a full-size page linear.
    const html = `<html><body>${name}${"<th ".repeat(5000)}</body></html>`;
    expect(parsePlayerEn(html)).toBeNull();
  });
});
