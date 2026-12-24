import { describe, expect, test } from "vitest";
import {
  findLookupNames,
  findTextQueries,
  normalizeFindName,
  numberKey,
  numberPrefix,
  numberTail,
  playerAnswersName,
  rankIntakeFind,
  readYears,
  roundShare,
  scoreCardNumber,
  wordSet,
  type IntakeFindHit,
} from "./intakeFind";

describe("names", () => {
  test("normalising strips accents and punctuation without adding spaces", () => {
    expect(normalizeFindName("  Ronald Acuña Jr. ")).toBe("ronald acuna jr");
    expect(normalizeFindName("Jean-Luc O'Test")).toBe("jeanluc otest");
    expect(normalizeFindName("Jean–Luc O’Test")).toBe("jeanluc otest");
    expect(normalizeFindName(null)).toBe("");
  });

  test("the first four read names are taken, then the short ones are skipped", () => {
    expect(
      findLookupNames(["", "Al", "Bo Diaz", null, "C.", "Dee Day", "Eve Six"]),
    ).toEqual(["Bo Diaz", "Dee Day"]);
  });

  test("a player answers by name or alias, as a string or a row", () => {
    const player = { name: "José Test", aliases: ["Joey Test", { name: "J. Test" }] };
    expect(playerAnswersName("jose test", player)).toBe(true);
    expect(playerAnswersName("Joey Test", player)).toBe(true);
    expect(playerAnswersName("J Test", player)).toBe(true);
    expect(playerAnswersName("Jose Testa", player)).toBe(false);
  });

  test("the text fallback asks for name and number, three names at most", () => {
    expect(findTextQueries(["A B", "", "C", "D E", "F G"], "BCV-38")).toEqual([
      "A B BCV-38",
      "C BCV-38",
      "D E BCV-38",
    ]);
    expect(findTextQueries(["A B"], null)).toEqual(["A B "]);
  });
});

describe("card numbers", () => {
  test("key, tail and prefix", () => {
    expect(numberKey("bcv-38 a")).toBe("BCV38A");
    expect(numberTail("bcv-38a")).toBe("38A");
    expect(numberTail("US 12")).toBe("12");
    expect(numberPrefix("smlb-27")).toBe("SMLB");
    expect(numberPrefix("27")).toBe("");
  });

  test("the same full key scores 2", () => {
    expect(scoreCardNumber("BCV38", "BCV-38")).toBe(2);
    expect(scoreCardNumber("bcv-38", "BCV-38")).toBe(2);
  });

  test("BCV-38 read against 38 agrees without its prefix, both ways", () => {
    expect(scoreCardNumber("BCV-38", "38")).toBe(1);
    expect(scoreCardNumber("38", "BCV-38")).toBe(1);
  });

  test("two different letter prefixes are refused", () => {
    expect(scoreCardNumber("SMLB-27", "HFA-27")).toBe(0);
  });

  test("a different tail, or no number read, scores nothing", () => {
    expect(scoreCardNumber("38", "38a")).toBe(0);
    expect(scoreCardNumber(null, "38")).toBe(0);
  });
});

describe("words, years and shares", () => {
  test("words are a-z and digit runs, with accents left to split them", () => {
    expect([...wordSet("Pokémon Base-Set 2026")]).toEqual([
      "pok",
      "mon",
      "base",
      "set",
      "2026",
    ]);
  });

  test("years are four-digit runs", () => {
    expect(readYears("© 2025 and 2026")).toEqual(["2025", "2026"]);
    expect(readYears(2026)).toEqual(["2026"]);
    expect(readYears(null)).toEqual([]);
  });

  // Golden: Python round(n / d, 2).
  test.each([
    [1, 8, 0.12],
    [3, 8, 0.38],
    [5, 8, 0.62],
    [7, 8, 0.88],
    [1, 3, 0.33],
    [2, 3, 0.67],
    [1, 6, 0.17],
  ])("%i of %i rounds to %f", (n, d, want) => {
    expect(roundShare(n / d)).toBe(want);
  });
});

/** [versionId, setId, score] rows against a table of sets. */
function hits(
  sets: Record<string, [name: string, year: string]>,
  rows: Array<[string, string, 1 | 2]>,
): IntakeFindHit[] {
  return rows.map(([versionId, setId, score], i) => ({
    cardId: `card${i}`,
    versionId,
    setId,
    setName: sets[setId][0],
    setYear: sets[setId][1],
    score,
  }));
}

const read = (
  setText: string | null,
  copyrightYear: string | null = "2026",
  insertTitle: string | null = null,
) => ({ setText, insertTitle, copyrightYear });

// Every expected set below is what the locked Python `found` returned for the
// same synthetic input.
describe("ranking", () => {
  const found = (
    sets: Record<string, [string, string]>,
    rows: Array<[string, string, 1 | 2]>,
    r: ReturnType<typeof read>,
  ) => rankIntakeFind(r, hits(sets, rows));

  test("nothing found", () => {
    expect(rankIntakeFind(read("Alpha"), [])).toEqual({ kind: "notFound" });
  });

  test("the year outranks the number score", () => {
    expect(
      found(
        { A: ["Alpha Chrome", "2025"], B: ["Alpha Chrome", "2026"] },
        [["a", "A", 2], ["b", "B", 1]],
        read("Alpha Chrome", "(c) 2026 Co"),
      ),
    ).toMatchObject({ kind: "found", setId: "B" });
  });

  test("a season year row counts by its first four digits", () => {
    expect(
      found(
        { A: ["Alpha", "2025-26"], B: ["Alpha", "2024-25"] },
        [["a", "A", 1], ["b", "B", 2]],
        read("Alpha", "2025"),
      ),
    ).toMatchObject({ setId: "A" });
  });

  test("the share of the set's words outranks the number score", () => {
    expect(
      found(
        { A: ["Alpha Chrome", "2026"], B: ["Alpha Chrome Heritage", "2026"] },
        [["a", "A", 1], ["b", "B", 2]],
        read("Alpha Chrome"),
      ),
    ).toMatchObject({ setId: "A" });
  });

  test("the insert title counts toward the set's words", () => {
    expect(
      found(
        { A: ["Alpha", "2026"], B: ["Alpha Chrome", "2026"] },
        [["a", "A", 2], ["b", "B", 1]],
        read("Alpha", "2026", "Chrome"),
      ),
    ).toMatchObject({ setId: "A" });
    expect(
      found(
        { A: ["Bravo", "2026"], B: ["Alpha Chrome", "2026"] },
        [["a", "A", 2], ["b", "B", 1]],
        read("Alpha", "2026", "Chrome"),
      ),
    ).toMatchObject({ setId: "B" });
  });

  test("an exact number beats a tail match between equal sets", () => {
    expect(
      found(
        { A: ["Alpha", "2026"], B: ["Bravo", "2026"] },
        [["a", "A", 1], ["b", "B", 2]],
        read("Alpha Bravo"),
      ),
    ).toMatchObject({ setId: "B" });
  });

  test("fewer set words missing breaks an equal share", () => {
    expect(
      found(
        { A: ["Alpha Zulu", "2026"], B: ["Alpha Bravo Yankee Xray", "2026"] },
        [["a", "A", 1], ["b", "B", 1]],
        read("Alpha Bravo", null),
      ),
    ).toMatchObject({ setId: "A" });
  });

  test("an eighth rounds to even, so 1 of 8 ties 3 of 25", () => {
    const others = Array.from({ length: 22 }, (_, i) => `z${i}`).join(" ");
    expect(
      found(
        { A: ["q4 n1 n2 n3 n4 n5 n6 n7", "2026"], B: [`w0 w1 w2 ${others}`, "2026"] },
        [["a", "A", 1], ["b", "B", 2]],
        read("q4 w0 w1 w2"),
      ),
    ).toMatchObject({ setId: "B" });
  });

  test("a tie lists the sets and picks none", () => {
    expect(
      found(
        { A: ["Alpha", "2026"], B: ["Bravo", "2026"] },
        [["a", "A", 2], ["b", "B", 2]],
        read("Alpha Bravo"),
      ),
    ).toEqual({ kind: "tie", setIds: ["A", "B"] });
  });

  test("the leading set's versions at its best number score, sorted", () => {
    expect(
      found(
        { A: ["Alpha", "2026"] },
        [["v3", "A", 2], ["v1", "A", 2], ["v2", "A", 1], ["v1", "A", 2]],
        read("Alpha"),
      ),
    ).toEqual({
      kind: "found",
      setId: "A",
      versions: [
        { versionId: "v1", cardIds: ["card1", "card3"] },
        { versionId: "v3", cardIds: ["card0"] },
      ],
    });
  });
});
