import { describe, expect, it } from "vitest";
import { parallelRepeatsInsert, variantShownParts, variantWords } from "./variant-words";

describe("variantWords", () => {
  it("reads a Base type as base with no name", () => {
    expect(variantWords({ level: "variantType", kind: "base", name: "Base", insertName: null })).toEqual({
      kind: "base",
      name: null,
      insertName: null,
      displayName: null,
      insertDisplayName: null,
    });
  });

  it("keeps a variant type of no kind as 'other', with its own name", () => {
    expect(variantWords({ level: "variantType", kind: null, name: "Promo", insertName: null })).toEqual({
      kind: "other",
      name: "Promo",
      insertName: null,
      displayName: null,
      insertDisplayName: null,
    });
  });

  it("reads an insert-level row by its type's kind", () => {
    expect(variantWords({ level: "insert", kind: "insert", name: "Future Stars", insertName: null }).kind).toBe("insert");
    expect(variantWords({ level: "insert", kind: "parallel", name: "Gold", insertName: null }).kind).toBe("parallel");
    expect(variantWords({ level: "insert", kind: null, name: "Odd", insertName: null }).kind).toBe("other");
  });

  it("reads a parallel-level row as a parallel of its insert", () => {
    expect(variantWords({ level: "parallel", kind: "insert", name: "Gold", insertName: "Pennant Flyers" })).toEqual({
      kind: "parallel",
      name: "Gold",
      insertName: "Pennant Flyers",
      displayName: null,
      insertDisplayName: null,
    });
  });

  it("passes the Display Names through (NEO-816), and never on a variant type", () => {
    expect(
      variantWords({
        level: "parallel",
        kind: "insert",
        name: "Anime Red Refractors",
        insertName: "Anime",
        displayName: "Red",
        insertDisplayName: "Anime Kanji",
      }),
    ).toMatchObject({ displayName: "Red", insertDisplayName: "Anime Kanji" });
    expect(
      variantWords({ level: "insert", kind: "insert", name: "Anime", insertName: null, displayName: "Kanji" }),
    ).toMatchObject({ displayName: "Kanji", insertDisplayName: null });
    expect(
      variantWords({ level: "variantType", kind: "insert", name: "Inserts", insertName: null, displayName: "x" }),
    ).toMatchObject({ displayName: null, insertDisplayName: null });
  });
});

describe("parallelRepeatsInsert", () => {
  it("is true when the parallel opens with the insert's whole name", () => {
    expect(parallelRepeatsInsert("Anime", "Anime Kanji")).toBe(true);
    expect(parallelRepeatsInsert("Anime", "Anime")).toBe(true);
  });

  it("is false when only a leading word is shared", () => {
    expect(parallelRepeatsInsert("Gold Prospects", "Gold Refractor")).toBe(false);
  });

  it("is false when the parallel is shorter than the insert, or the insert has no words", () => {
    expect(parallelRepeatsInsert("Anime Kanji", "Anime")).toBe(false);
    expect(parallelRepeatsInsert("", "Anime")).toBe(false);
    expect(parallelRepeatsInsert("  ()  ", "Anime")).toBe(false);
  });

  it("folds case, a plural s and the autograph spellings the way production does", () => {
    expect(parallelRepeatsInsert("Gold Prospects", "gold PROSPECT Refractor")).toBe(true);
    expect(parallelRepeatsInsert("Chrome Autographs", "Chrome Auto Gold")).toBe(true);
  });

  it("splits at punctuation, so a missing space before a quote still tokenises", () => {
    expect(parallelRepeatsInsert("Anime", 'Anime"Kanji"')).toBe(true);
    expect(parallelRepeatsInsert('Anime "Kanji"', 'Anime"Kanji" Red')).toBe(true);
    expect(parallelRepeatsInsert("Anime", "Animated Kanji")).toBe(false);
  });

  it("is whole name only: a trailing (...) on the insert is not stripped (Jason, 2026-12-13)", () => {
    // A representative of the prod case: the insert carries "(Series One)",
    // the parallel says the first words of it, then more, then "(Series One)".
    expect(parallelRepeatsInsert("35th Anniversary (Series One)", "35th Anniversary Chrome (Series One)")).toBe(false);
    expect(parallelRepeatsInsert("35th Anniversary (Series One)", "35th Anniversary (Series One) Gold")).toBe(true);
  });
});

describe("variantShownParts", () => {
  it("shows the insert and the parallel by full name when no Display Name was typed", () => {
    expect(variantShownParts({ name: "Gold Refractor", insertName: "Gold Prospects" })).toEqual({
      insert: "Gold Prospects",
      parallel: "Gold Refractor",
    });
  });

  it("drops the insert when the parallel opens with the insert's whole full name", () => {
    expect(variantShownParts({ name: "Anime Kanji", insertName: "Anime" })).toEqual({
      insert: null,
      parallel: "Anime Kanji",
    });
  });

  it("leaves the prod example doubled under the whole-name rule", () => {
    expect(
      variantShownParts({
        name: "35th Anniversary Chrome (Series One)",
        insertName: "35th Anniversary (Series One)",
      }),
    ).toEqual({ insert: "35th Anniversary (Series One)", parallel: "35th Anniversary Chrome (Series One)" });
  });

  it("keeps the real prod pair doubled: no space before the quote, and the insert's \"(Series One)\" is not stripped first", () => {
    const insertName = "1991 Topps Baseball 35th Anniversary (Series One)";
    const name = '1991 Topps Baseball 35th Anniversary"The Real One" (Series One)';
    expect(parallelRepeatsInsert(insertName, name)).toBe(false);
    expect(variantShownParts({ name, insertName })).toEqual({ insert: insertName, parallel: name });
  });

  it("shows a Display Name in place of the full name, on either part", () => {
    expect(
      variantShownParts({
        name: "Gold Refractor",
        displayName: "Gold",
        insertName: "Gold Prospects",
        insertDisplayName: "Prospects",
      }),
    ).toEqual({ insert: "Prospects", parallel: "Gold" });
  });

  it("drops the insert when the parallel's shown name opens with the insert's Display Name", () => {
    expect(
      variantShownParts({
        name: "35th Anniversary Chrome (Series One)",
        insertName: "35th Anniversary (Series One)",
        insertDisplayName: "35th Anniversary",
      }),
    ).toEqual({ insert: null, parallel: "35th Anniversary Chrome (Series One)" });
  });

  it("checks the parallel's SHOWN name: a typed Display Name can end the repeat", () => {
    expect(
      variantShownParts({
        name: "Anime Kanji",
        displayName: "Kanji",
        insertName: "Anime",
      }),
    ).toEqual({ insert: "Anime", parallel: "Kanji" });
  });

  it("has no insert for a row that sits under none", () => {
    expect(variantShownParts({ name: "Anime", displayName: "Kanji" })).toEqual({ insert: null, parallel: "Kanji" });
    expect(variantShownParts({ name: "Anime", insertName: null })).toEqual({ insert: null, parallel: "Anime" });
  });
});
