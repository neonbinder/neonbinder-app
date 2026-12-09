/**
 * NEO-25: unit tests for the pure feature-derivation helpers. No Convex
 * runtime needed — these are plain functions over the ancestor-chain inputs
 * and card columns.
 */

import { describe, expect, test } from "vitest";
import {
  deriveSetLevelFeatures,
  deriveCardObservedFeatures,
  deriveBackfillFeatures,
  bornCardAttributes,
  stripCardTraitFeatures,
  eraForYear,
  inheritableFeatures,
  validateFeatureValue,
  parseCardThickness,
  normalizeFeatureValue,
  ERA_BUCKET_OPTIONS,
  RETIRED_FEATURE_KEYS,
} from "./features/deriveCardFeatures";

describe("deriveSetLevelFeatures", () => {
  test("modern Baseball base card derives the full set", () => {
    expect(
      deriveSetLevelFeatures({
        sport: "Baseball",
        year: "2024",
        manufacturer: "Topps",
        leafLevel: "variantType",
      }),
    ).toEqual({
      era: "Modern (1980-Now)",
      vintage: "false",
      season: "2024",
      manufacturer: "Topps",
      cardType: "Base",
      parallelName: "Base",
      isReprint: "false",
      autographed: "None",
      cardSize: "Standard",
      cardMaterial: "Card Stock",
      cardThickness: "20",
      language: "English",
      countryOfOrigin: "USA",
    });
  });

  test("NEO-569: no sport derives a league any more (a set's leagues are NB ids)", () => {
    for (const sport of ["Baseball", "Basketball", "Football", "Hockey", "Pokémon"]) {
      expect(deriveSetLevelFeatures({ sport })).not.toHaveProperty("league");
    }
  });

  test("NEO-569: inheritableFeatures drops the retired league key", () => {
    expect(RETIRED_FEATURE_KEYS.has("league")).toBe(true);
    expect(inheritableFeatures({ league: "MLB", era: "Modern (1980-Now)" })).toEqual({
      era: "Modern (1980-Now)",
    });
  });

  test("cardType from leaf level / metadata", () => {
    expect(deriveSetLevelFeatures({ leafLevel: "insert" }).cardType).toBe("Insert");
    expect(deriveSetLevelFeatures({ leafLevel: "parallel" }).cardType).toBe("Parallel");
    expect(
      deriveSetLevelFeatures({ leafLevel: "variantType", leafIsParallel: true })
        .cardType,
    ).toBe("Parallel");
    expect(deriveSetLevelFeatures({ leafLevel: "variantType" }).cardType).toBe("Base");
  });

  test("parallelName defaults to Base only at variantType level, never insert/parallel", () => {
    expect(
      deriveSetLevelFeatures({ leafLevel: "variantType" }).parallelName,
    ).toBe("Base");
    expect(
      deriveSetLevelFeatures({ leafLevel: "insert" }).parallelName,
    ).toBeUndefined();
    expect(
      deriveSetLevelFeatures({ leafLevel: "parallel" }).parallelName,
    ).toBeUndefined();
  });

  test("isReprint, autographed, cardSize, cardMaterial, language default unconditionally", () => {
    // No inputs at all — all still seed, matching the "unconditional on
    // every call" contract LEVEL_HEURISTIC_KEYS relies on to filter per level.
    const f = deriveSetLevelFeatures({});
    expect(f.isReprint).toBe("false");
    expect(f.autographed).toBe("None");
    expect(f.cardSize).toBe("Standard");
    expect(f.cardMaterial).toBe("Card Stock");
    expect(f.language).toBe("English");
  });

  test("season mirrors the year value verbatim, including season-style strings", () => {
    expect(deriveSetLevelFeatures({ year: "2024" }).season).toBe("2024");
    expect(deriveSetLevelFeatures({ year: "2023-24" }).season).toBe("2023-24");
    expect(deriveSetLevelFeatures({}).season).toBeUndefined();
  });

  test("season-style year parses the leading year", () => {
    const f = deriveSetLevelFeatures({ sport: "Hockey", year: "2023-24" });
    expect(f.era).toBe("Modern (1980-Now)");
    expect(f.vintage).toBe("false");
  });

  test("ignores a non-year value", () => {
    const f = deriveSetLevelFeatures({ year: "n/a" });
    expect(f.era).toBeUndefined();
    expect(f.vintage).toBeUndefined();
  });
});

describe("eraForYear (eBay-standard buckets)", () => {
  test.each([
    [1930, "Pre-WWII (Pre-1942)"],
    [1941, "Pre-WWII (Pre-1942)"],
    [1942, "Post-WWII (1942-69)"],
    [1969, "Post-WWII (1942-69)"],
    [1970, "Vintage (1970-79)"],
    [1979, "Vintage (1970-79)"],
    [1980, "Modern (1980-Now)"],
    [2024, "Modern (1980-Now)"],
  ])("%i → %s", (year, expected) => {
    expect(eraForYear(year)).toBe(expected);
  });

  test("vintage flag flips at 1979/1980", () => {
    expect(deriveSetLevelFeatures({ year: "1979" }).vintage).toBe("true");
    expect(deriveSetLevelFeatures({ year: "1980" }).vintage).toBe("false");
  });

  test("ERA_BUCKET_OPTIONS has exactly the 4 known bucket strings", () => {
    expect(ERA_BUCKET_OPTIONS).toEqual([
      "Pre-WWII (Pre-1942)",
      "Post-WWII (1942-69)",
      "Vintage (1970-79)",
      "Modern (1980-Now)",
    ]);
  });
});

describe("parseCardThickness (NEO-773)", () => {
  test.each([
    ["20", 20],
    ["20pt", 20],
    ["35 PT", 35],
    [" 100 ", 100],
    ["", undefined],
    ["thick", undefined],
    ["20.5", undefined],
    ["0", undefined],
    [undefined, undefined],
  ])("%j -> %j", (input, expected) => {
    expect(parseCardThickness(input)).toBe(expected);
  });
});

describe("normalizeFeatureValue (NEO-773)", () => {
  test.each([
    ["cardThickness", "35", "35"],
    ["cardThickness", "35pt", "35"],
    ["cardThickness", "35 pt", "35"],
    ["cardThickness", " 35 PT ", "35"],
    ["cardThickness", "035", "35"],
    // Not a thickness: passed through, so `validateFeatureValue` refuses it.
    ["cardThickness", "0", "0"],
    ["cardThickness", "0pt", "0pt"],
    ["cardThickness", "2.5", "2.5"],
    ["cardThickness", "thick", "thick"],
    // Every other key is left as typed.
    ["cardSize", "35pt", "35pt"],
    ["era", "Modern (1980-Now)", "Modern (1980-Now)"],
    ["defaultPrintRun", "99", "99"],
  ])("%s %j -> %j", (key, input, expected) => {
    expect(normalizeFeatureValue(key, input)).toBe(expected);
  });

  test("what it passes through for a non-thickness is still refused by the validator", () => {
    expect(() => validateFeatureValue("cardThickness", normalizeFeatureValue("cardThickness", "0"))).toThrow();
    expect(() => validateFeatureValue("cardThickness", normalizeFeatureValue("cardThickness", "35pt"))).not.toThrow();
  });
});

describe("validateFeatureValue (NEO-72/73 server-side guard)", () => {
  test("accepts every ERA_BUCKET_OPTIONS value", () => {
    for (const era of ERA_BUCKET_OPTIONS) {
      expect(() => validateFeatureValue("era", era)).not.toThrow();
    }
  });

  test("rejects an off-list era value", () => {
    expect(() => validateFeatureValue("era", "Junk Wax")).toThrow();
  });

  test("NEO-345: autographFormat accepts exactly the two formats", () => {
    expect(() => validateFeatureValue("autographFormat", "On Card")).not.toThrow();
    expect(() => validateFeatureValue("autographFormat", "Sticker/Label")).not.toThrow();
    for (const bad of ["None", "Unknown", "on card", "Sticker", ""]) {
      expect(() => validateFeatureValue("autographFormat", bad)).toThrow(
        /Invalid autographFormat/,
      );
    }
  });

  test("NEO-773: cardThickness accepts plain whole-number digits only", () => {
    for (const ok of ["35", "20", "1"]) {
      expect(() => validateFeatureValue("cardThickness", ok)).not.toThrow();
    }
    for (const bad of ["35pt", "abc", "0", "20.5", " 35"]) {
      expect(() => validateFeatureValue("cardThickness", bad)).toThrow(
        /Invalid cardThickness/,
      );
    }
  });

  test("is a no-op for every other key, even nonsense values", () => {
    expect(() => validateFeatureValue("manufacturer", "anything")).not.toThrow();
    expect(() => validateFeatureValue("isReprint", "true")).not.toThrow();
  });
});

describe("deriveCardObservedFeatures", () => {
  // NEO-693: a trait is a chip. The observed features carry the parallel name
  // and the autograph format and never a trait key, whatever the card holds.
  test("a variation names the parallel; typed trait flags emit no feature", () => {
    expect(
      deriveCardObservedFeatures({
        isRookie: true,
        isRelic: true,
        cardVariation: "Gold Refractor",
      }),
    ).toEqual({ parallelName: "Gold Refractor" });
  });

  // NEO-345: an autograph's FORMAT is NB data on the leaf, never a
  // marketplace's wording. These replace the old "autographType maps to
  // On Card / Sticker" rules, which turned SportLots' literal "Unknown" into
  // "On Card" — a guess presented as a fact.
  describe("autographed (NEO-345: the leaf's format, never a marketplace's)", () => {
    test.each(["Unknown", "On-Card", "Sticker", "Sticker Auto", "Cut"])(
      "a marketplace autographType (%s) derives no autographed, AU or not",
      (autographType) => {
        expect(deriveCardObservedFeatures({ autographType })).toEqual({});
        expect(
          deriveCardObservedFeatures({ autographType, attributes: ["AU"] }),
        ).toEqual({});
      },
    );

    test.each(["On Card", "Sticker/Label"] as const)(
      "AU + the leaf's format %s -> autographed is that format",
      (autographFormat) => {
        expect(
          deriveCardObservedFeatures({ attributes: ["AU"], autographFormat })
            .autographed,
        ).toBe(autographFormat);
      },
    );

    test("the leaf's format wins over any marketplace autographType", () => {
      expect(
        deriveCardObservedFeatures({
          attributes: ["AU"],
          autographType: "On-Card",
          autographFormat: "Sticker/Label",
        }).autographed,
      ).toBe("Sticker/Label");
    });

    test("AU without a format says nothing (the inherited None stands)", () => {
      expect(deriveCardObservedFeatures({ attributes: ["AU"] })).toEqual({});
    });

    test("a format on a card WITHOUT AU marks nothing", () => {
      expect(
        deriveCardObservedFeatures({ attributes: ["RC"], autographFormat: "On Card" }),
      ).toEqual({});
    });

    test("an AU token is read case-folded", () => {
      expect(
        deriveCardObservedFeatures({ attributes: [" au "], autographFormat: "On Card" })
          .autographed,
      ).toBe("On Card");
    });

    test("a format outside the closed vocabulary is ignored", () => {
      for (const autographFormat of ["Cut", "on card", "", "None"]) {
        expect(
          deriveCardObservedFeatures({ attributes: ["AU"], autographFormat }),
        ).toEqual({});
      }
    });
  });

  test("chips emit no trait feature key (NEO-693)", () => {
    expect(
      deriveCardObservedFeatures({ attributes: ["RC", "RELIC", "SP", "SSP", "PROSPECT"] }),
    ).toEqual({});
  });

  test("empty card yields no observed features", () => {
    expect(deriveCardObservedFeatures({})).toEqual({});
  });

  test("short print chips emit no shortPrint feature (NEO-693)", () => {
    for (const attributes of [["SP"], ["SSP"], ["SP", "SSP"], ["RC"]]) {
      expect(deriveCardObservedFeatures({ attributes })).toEqual({});
    }
  });
});

describe("deriveBackfillFeatures (gap-fill, existing wins)", () => {
  test("fills missing keys but preserves operator overrides", () => {
    const result = deriveBackfillFeatures(
      { sport: "Baseball", year: "2024", manufacturer: "Topps", leafLevel: "variantType" },
      { attributes: ["RC"] },
      // Operator previously overrode cardType; a stale trait key rides along.
      { cardType: "Short Print", isRookie: "true" },
    );
    expect(result).not.toHaveProperty("league"); // NEO-569: retired, never filled
    expect(result.era).toBe("Modern (1980-Now)"); // gap-filled
    expect(result.cardType).toBe("Short Print"); // override preserved, NOT "Base"
    // NEO-693: a card's features never carry a trait key, not even a stale one.
    expect(result).not.toHaveProperty("isRookie");
    expect(result).not.toHaveProperty("isReprint");
  });

  test("idempotent — re-running over the result is a no-op", () => {
    const inputs = [
      { sport: "Baseball", year: "1975", manufacturer: "Topps", leafLevel: "variantType" as const },
      { attributes: [] as string[] },
    ] as const;
    const first = deriveBackfillFeatures(inputs[0], inputs[1], undefined);
    const second = deriveBackfillFeatures(inputs[0], inputs[1], first);
    expect(second).toEqual(first);
    expect(first.vintage).toBe("true");
    expect(first.era).toBe("Vintage (1970-79)");
  });
});

describe("inheritableFeatures (NEO-345)", () => {
  test("drops node-only keys, keeps the rest, never mutates the input", () => {
    const parent = { season: "2026", autographed: "None", autographFormat: "On Card" };
    expect(inheritableFeatures(parent)).toEqual({ season: "2026", autographed: "None" });
    expect(parent.autographFormat).toBe("On Card");
  });

  test("undefined is an empty map", () => {
    expect(inheritableFeatures(undefined)).toEqual({});
  });
});

// NEO-693: a trait is a chip; features never carry it, and a new card records
// the traits it is born with (typed flags, a checklist variation, its leaf's
// defaults) as chips.
describe("stripCardTraitFeatures (NEO-693)", () => {
  test("drops every trait key, keeps the rest, never mutates the input", () => {
    const input = {
      shortPrint: "SP",
      isRookie: "true",
      isRelic: "true",
      isReprint: "false",
      isCaseHit: "true",
      isProspect: "true",
      autographed: "On Card",
      signedBy: "A. Player",
      season: "2026",
    };
    expect(stripCardTraitFeatures(input)).toEqual({
      autographed: "On Card",
      signedBy: "A. Player",
      season: "2026",
    });
    expect(input.shortPrint).toBe("SP");
    expect(stripCardTraitFeatures(undefined)).toEqual({});
  });
});

describe("bornCardAttributes (NEO-693)", () => {
  test("typed flags become chips after the card's own, de-duped case-insensitively", () => {
    expect(
      bornCardAttributes({
        attributes: ["au", "RC"],
        isRookie: true,
        isRelic: true,
        isProspect: true,
      }),
    ).toEqual(["au", "RC", "RELIC", "PROSPECT"]);
  });

  test("NEO-715: a checklist's manager claim is born as MGR, and a rookie claim as the one RC chip", () => {
    expect(bornCardAttributes({ isManager: true })).toEqual(["MGR"]);
    expect(bornCardAttributes({ isRookie: true, isManager: true })).toEqual(["RC", "MGR"]);
    // The marketplace's own chips, in any case, are not doubled.
    expect(bornCardAttributes({ attributes: ["rc", "mgr"], isRookie: true, isManager: true })).toEqual([
      "rc",
      "mgr",
    ]);
    // A parallel copy keeps its source's chips only, whatever a claim says.
    expect(bornCardAttributes({ attributes: ["SP"], isManager: false })).toEqual(["SP"]);
  });

  test("false or absent flags add nothing", () => {
    expect(bornCardAttributes({ isRookie: false, isProspect: false })).toEqual([]);
    expect(bornCardAttributes({})).toEqual([]);
  });

  test("a checklist variation row is born with VAR, named or not; a BSC VAR is not doubled", () => {
    expect(bornCardAttributes({ isVariation: true })).toEqual(["VAR"]);
    expect(bornCardAttributes({ attributes: ["VAR", "SP"], isVariation: true })).toEqual([
      "VAR",
      "SP",
    ]);
  });

  test("the leaf's trait defaults become chips; a 'false' default adds none", () => {
    expect(
      bornCardAttributes({
        attributes: ["RC"],
        inheritedFeatures: {
          shortPrint: "SSP",
          isReprint: "true",
          isCaseHit: "false",
          isProspect: "true",
          isRookie: "true",
          isRelic: "true",
        },
      }),
    ).toEqual(["RC", "SSP", "REPRINT", "PROSPECT", "RELIC"]);
    expect(bornCardAttributes({ inheritedFeatures: { isReprint: "false" } })).toEqual([]);
  });

  test("a parallel copy keeps its source's chips only, never the leaf's defaults", () => {
    expect(
      bornCardAttributes({
        attributes: ["AU"],
        isRookie: true,
        inheritedFeatures: { shortPrint: "SP", isReprint: "true" },
        copy: true,
      }),
    ).toEqual(["AU", "RC"]);
  });
});
