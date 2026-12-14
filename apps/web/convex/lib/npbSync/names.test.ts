import { describe, expect, test } from "vitest";
import { nameFromJaPage, titleCaseRomaji } from "./names";

describe("titleCaseRomaji", () => {
  test("a printed upper-case Latin name is title-cased, mark by mark", () => {
    expect(titleCaseRomaji("ALEX FIXTURE")).toBe("Alex Fixture");
    expect(titleCaseRomaji("  MARY-ANN   O'FIXTURE ")).toBe("Mary-Ann O'Fixture");
    expect(titleCaseRomaji("A. FIXTURE JR.")).toBe("A. Fixture Jr.");
  });

  test("anything that is not a plain Latin name is refused", () => {
    for (const bad of ["", "   ", "アレックス", "ALEX 2", "ALEX_FIXTURE", "<B>ALEX</B>", "X".repeat(81)]) {
      expect(titleCaseRomaji(bad)).toBeNull();
    }
  });
});

describe("nameFromJaPage", () => {
  test("a foreign player's printed romaji wins, with no aliases", () => {
    expect(nameFromJaPage({ romajiName: "ALEX FIXTURE", kana: null })).toEqual({ name: "Alex Fixture", aliases: [] });
  });

  test("kana is romanized family-first to NB's Given Family, with the long-vowel spellings as aliases", () => {
    const named = nameFromJaPage({ romajiName: null, kana: "さとう・たろう" });
    expect(named?.name).toBe("Taro Sato");
    expect(named?.aliases).toContain("Tarou Satou");
    expect(named?.aliases).not.toContain("Taro Sato");
  });

  test("a page with neither, or with a name that will not romanize, is null", () => {
    expect(nameFromJaPage({ romajiName: null, kana: null })).toBeNull();
    expect(nameFromJaPage({ romajiName: null, kana: "バース" })).toBeNull();
    expect(nameFromJaPage({ romajiName: "バース", kana: null })).toBeNull();
  });
});
