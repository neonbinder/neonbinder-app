import { describe, expect, test } from "vitest";
import { indexWouldRecall, parseTitleQuery, searchTextFor, titleMatches } from "./titleQuery";

describe("parseTitleQuery", () => {
  test("unquoted words are terms, quoted text is a phrase", () => {
    expect(parseTitleQuery('Gooden  "Topps   Chrome" mets')).toEqual({
      terms: ["gooden", "mets"],
      phrases: ["topps chrome"],
    });
  });

  test("curly quotes work, and an unbalanced quote runs to the end", () => {
    expect(parseTitleQuery("“Gold Refractor” 1")).toEqual({
      terms: ["1"],
      phrases: ["gold refractor"],
    });
    expect(parseTitleQuery('gooden "chrome refr')).toEqual({
      terms: ["gooden"],
      phrases: ["chrome refr"],
    });
  });

  test("empty quotes and blank text are nothing", () => {
    expect(parseTitleQuery('  ""  ')).toEqual({ terms: [], phrases: [] });
  });

  test("the search text carries every word", () => {
    expect(searchTextFor(parseTitleQuery('a "b c"'))).toBe("a b c");
  });
});

describe("titleMatches", () => {
  const title = "2024 Topps Chrome #1 Dwight Gooden Mets";

  test("terms match anywhere, in any order, case-insensitively", () => {
    expect(titleMatches(title, parseTitleQuery("mets GOODEN 2024"))).toBe(true);
    expect(titleMatches(title, parseTitleQuery("mets yankees"))).toBe(false);
  });

  test("a phrase must appear verbatim", () => {
    expect(titleMatches(title, parseTitleQuery('"dwight gooden"'))).toBe(true);
    expect(titleMatches(title, parseTitleQuery('"gooden dwight"'))).toBe(false);
  });
});

describe("indexWouldRecall (NEO-794)", () => {
  const desc = "2024 Topps Chrome #12 Brandon Lowe Rays RC";
  const q = (raw: string) => parseTitleQuery(raw);

  test("the last word is a prefix: lowe finds Brandon Lowe, not Flowers", () => {
    expect(indexWouldRecall(desc, q("lowe"))).toBe(true);
    expect(indexWouldRecall(desc, q("low"))).toBe(true);
    expect(indexWouldRecall("2024 Topps Chrome #7 Freddie Flowers", q("lowe"))).toBe(false);
  });

  test("an earlier word must be a whole word, not a prefix", () => {
    expect(indexWouldRecall(desc, q("bran chrome"))).toBe(true); // chrome is whole
    expect(indexWouldRecall(desc, q("bran xyz"))).toBe(false);
  });

  test("a whole-word hit on any query word recalls (OR), before titleMatches narrows", () => {
    expect(indexWouldRecall(desc, q("chrome zzz"))).toBe(true);
    expect(titleMatches(desc, q("chrome zzz"))).toBe(false);
  });

  test("words split on punctuation like the index: #12 and Rays/RC", () => {
    expect(indexWouldRecall(desc, q("12"))).toBe(true);
    expect(indexWouldRecall("Gold Refractor /50 Mets", q("50"))).toBe(true);
  });

  test("quoted words count as query words", () => {
    expect(indexWouldRecall(desc, q('"topps chrome"'))).toBe(true);
  });

  test("an empty query or description recalls nothing", () => {
    expect(indexWouldRecall(desc, q("  "))).toBe(false);
    expect(indexWouldRecall("", q("lowe"))).toBe(false);
  });
});
