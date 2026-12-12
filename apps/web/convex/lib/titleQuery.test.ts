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

  // The catalog search is `index recall ∩ titleMatches`; a pair is "found" when both accept it.
  const found = (description: string, raw: string) =>
    indexWouldRecall(description, q(raw)) && titleMatches(description, q(raw));

  test("real description shapes: a suffix with a dot (Jr.)", () => {
    const jr = "2024 Topps Chrome #68 Ronald Acuña Jr. Braves";
    expect(found(jr, "jr")).toBe(true);
    expect(found(jr, "jr.")).toBe(true);
    expect(found(jr, "acuña jr")).toBe(true);
    expect(found(jr, "ronald jr. braves")).toBe(true);
    expect(found(jr, "j")).toBe(true); // last word, a prefix of "jr"
    expect(found(jr, "jr chrome")).toBe(true);
    expect(found(jr, "jrx")).toBe(false);
  });

  test("real description shapes: a number with its hash (#68)", () => {
    const d = "2024 Topps Chrome #68 Ronald Acuña Jr. Braves";
    expect(found(d, "#68")).toBe(true);
    expect(found(d, "68")).toBe(true);
    expect(found(d, "6")).toBe(true); // last word, a prefix of "68"
    expect(found(d, "#69")).toBe(false);
    // A word that is only inside another number is a substring, not a word: titleMatches would take it, the index never recalls it.
    expect(found("2024 Topps Chrome #168 Ken Griffey", "68")).toBe(false);
  });

  test("real description shapes: a hyphenated number (OV-ANFI)", () => {
    const d = "2024 Topps Chrome #OV-ANFI Anfernee Simons Overtime";
    expect(found(d, "ov-anfi")).toBe(true);
    expect(found(d, "#ov-anfi")).toBe(true);
    expect(found(d, "ov")).toBe(true);
    expect(found(d, "anfi")).toBe(true); // last word, a prefix of "anfi"
    expect(found(d, "ov-an")).toBe(true);
    expect(found(d, "ov-xyz")).toBe(false);
  });

  test("real description shapes: accents are not folded, as in the catalog", () => {
    const nfc = "2024 Topps Chrome #12 José Ramirez Guardians";
    expect(found(nfc, "jose")).toBe(false);
    expect(found(nfc, "josé")).toBe(true);
    expect(found(nfc, "jos")).toBe(true);
    // Decomposed (NFD) text reads as the letters then a mark: `titleMatches` (a substring of the
    // folded text, as in the catalog) takes "jose", and the mark is not a word character.
    const nfd = "2024 Topps Chrome #12 Jose\u0301 Ramirez Guardians";
    expect(titleMatches(nfd, q("jose"))).toBe(true);
    expect(found(nfd, "jose")).toBe(true);
    expect(found(nfd, "josé")).toBe(false);
  });
});
