import { describe, expect, test } from "vitest";
import {
  withNumberedChip,
  ATTRIBUTE_TOKENS,
  CARD_TRAIT_FEATURE_KEYS,
  CARD_TYPE_CHIP_TOKENS,
  CARD_TYPE_CHIPS,
  ERROR_DETAIL_TOKENS,
  attributeLongForm,
  attributeShownText,
  attributesFromNodeDefaults,
  cardTraits,
  cardTypeLongForm,
  chipAliasOf,
  hasAttribute,
  isBuiltInChipText,
  isCodeAttributeToken,
  withoutAttribute,
  withoutParallelOwnedTraitChips,
} from "./cardAttributes";

describe("token table", () => {
  test("shown text and long forms", () => {
    expect(ATTRIBUTE_TOKENS.map((t) => t.token)).toEqual([
      "RC",
      "AU",
      "RELIC",
      "SP",
      "SSP",
      "NUM",
      "REPRINT",
      "CASEHIT",
      "PROSPECT",
      "MGR",
      "VAR",
      "ERR",
      "UER",
      "EXCH",
      "FY",
    ]);
    expect(attributeShownText("REPRINT")).toBe("Reprint");
    expect(attributeShownText("casehit")).toBe("Case Hit");
    expect(attributeShownText("PROSPECT")).toBe("Prospect");
    expect(attributeShownText("IA")).toBe("IA");
    expect(attributeLongForm("VAR")).toBe("Variation");
    expect(attributeLongForm("err")).toBe("Error card");
    expect(attributeLongForm("UER")).toBe("Uncorrected error");
    expect(attributeLongForm("EXCH")).toBe("Exchange card");
    expect(attributeLongForm("FY")).toBe("First Year");
    expect(attributeLongForm("RC")).toBeUndefined();
  });

  test("constants", () => {
    expect(ERROR_DETAIL_TOKENS).toEqual(["ERR", "UER"]);
    expect(CARD_TRAIT_FEATURE_KEYS).toEqual([
      "shortPrint",
      "isRookie",
      "isRelic",
      "isReprint",
      "isCaseHit",
      "isProspect",
    ]);
  });
});

describe("card-type chips (NEO-743, NEO-915: starting tags, no longer code chips)", () => {
  const WORDS: Array<[string, string, string]> = [
    ["TC", "TC", "Team Card"],
    ["CL", "CL", "Checklist"],
    ["LL", "LL", "League Leaders"],
    ["AS", "AS", "All-Star"],
    ["HL", "HL", "Highlight"],
    ["RB", "RB", "Record Breaker"],
    ["PS", "PS", "Postseason"],
    ["AW", "AW", "Award Winner"],
    ["CO", "CO", "Coach"],
    ["DP", "DP", "Draft Pick"],
    ["IR", "IR", "Instant Replay"],
    ["PB", "PB", "Pro Bowl"],
    ["1ST", "1st", "First Card"],
  ];

  test("the fixed 13 keep today's words and order for the binder rules and the collection", () => {
    expect(CARD_TYPE_CHIP_TOKENS).toEqual(WORDS.map(([token]) => token));
    expect(CARD_TYPE_CHIPS.map((t) => [t.token, t.shown, t.long])).toEqual(WORDS);
  });

  test.each(WORDS)("%s is shown %s and its card-type word is %s", (token, shown, long) => {
    expect(attributeShownText(token)).toBe(shown);
    expect(attributeShownText(token.toLowerCase())).toBe(shown);
    expect(cardTypeLongForm(token)).toBe(long);
    expect(cardTypeLongForm(` ${token.toLowerCase()} `)).toBe(long);
  });

  test("they are not code chips: the Tags list owns them, so the code table never claims them", () => {
    for (const [token] of WORDS) {
      expect(isCodeAttributeToken(token)).toBe(false);
      expect(ATTRIBUTE_TOKENS.some((t) => t.token === token)).toBe(false);
      // The table's own long form is gone, so an unknown (forgotten) one never reads as a card type.
      expect(attributeLongForm(token)).toBeUndefined();
    }
    expect(cardTypeLongForm("HC")).toBeUndefined();
    expect(cardTypeLongForm("MGR")).toBeUndefined();
  });

  test("MGR is shown text only: no long form", () => {
    expect(attributeShownText("MGR")).toBe("MGR");
    expect(attributeLongForm("MGR")).toBeUndefined();
  });

  test("they land in `other` as the tokens stored", () => {
    expect(cardTraits({ attributes: ["TC", "LL", "1ST"] }).other).toEqual(["TC", "LL", "1ST"]);
  });
});

describe("isBuiltInChipText (NEO-915)", () => {
  test("every chip NeonBinder prints itself is built in, whatever the case", () => {
    for (const text of ["SP", "sp", " SSP ", "AU", "AUTO", "auto", "#'d", "#'D", "NUM", "VAR", "ERR", "UER", "EXCH", "FY", "MGR", "RC", "RELIC", "SN", "SN25", "1/1", "UNMATCHED-X", "Reprint", "Case Hit"]) {
      expect(isBuiltInChipText(text), text).toBe(true);
    }
  });

  test("the card-type chips and any other text are not built in", () => {
    for (const text of ["TC", "LL", "1st", "CO", "HC", "ASR", "FBC", "X", "ab", "A B", "1ST"]) {
      expect(isBuiltInChipText(text), text).toBe(false);
    }
  });
});

describe("hasAttribute", () => {
  test("is case-insensitive and tolerates a missing list", () => {
    expect(hasAttribute(["rc", "Au"], "RC")).toBe(true);
    expect(hasAttribute(["rc", "Au"], "au")).toBe(true);
    expect(hasAttribute(["RC"], "AU")).toBe(false);
    expect(hasAttribute(undefined, "AU")).toBe(false);
    expect(hasAttribute(null, "AU")).toBe(false);
  });
});

describe("a stored bare SN (NEO-743: reads as the NUM chip)", () => {
  test("hasAttribute NUM is true for SN in any case, and SN25 is not it", () => {
    expect(hasAttribute(["SN"], "NUM")).toBe(true);
    expect(hasAttribute(["rc", " sn "], "num")).toBe(true);
    expect(hasAttribute(["SN25"], "NUM")).toBe(false);
    expect(hasAttribute(["SN"], "AU")).toBe(false);
  });

  test("cardTraits reads it exactly as NUM: numbered, nothing in other", () => {
    expect(cardTraits({ attributes: ["SN"] })).toEqual(cardTraits({ attributes: ["NUM"] }));
    expect(cardTraits({ attributes: ["AU", "sn"] })).toEqual(
      cardTraits({ attributes: ["AU", "NUM"] }),
    );
    expect(cardTraits({ attributes: ["SN"] }).numbered).toBe(true);
    expect(cardTraits({ attributes: ["SN"] }).other).toEqual([]);
  });

  test("is a code token, never an unknown tag", () => {
    expect(isCodeAttributeToken("SN")).toBe(true);
    expect(isCodeAttributeToken(" sn ")).toBe(true);
  });

  test("withoutAttribute NUM removes the SN too, other chips stay in order", () => {
    expect(withoutAttribute(["RC", "SN", "NUM", "AU"], "NUM")).toEqual(["RC", "AU"]);
    expect(withoutAttribute(["RC", "SN"], "RC")).toEqual(["SN"]);
    expect(withoutAttribute(["SN25", "NUM"], "NUM")).toEqual(["SN25"]);
  });
});

describe("cardTraits", () => {
  test("a bare card has no traits", () => {
    expect(cardTraits({})).toEqual({
      autograph: false,
      rookie: false,
      relic: false,
      reprint: false,
      caseHit: false,
      prospect: false,
      numbered: false,
      variation: { isVariation: false },
      other: [],
    });
  });

  test("reads every trait from the chips", () => {
    const t = cardTraits({
      attributes: ["rc", "RELIC", "NUM", "Reprint", "CASEHIT", "PROSPECT", "AU", "SP"],
    });
    expect(t).toMatchObject({
      autograph: true,
      rookie: true,
      relic: true,
      shortPrint: "SP",
      reprint: true,
      caseHit: true,
      prospect: true,
      numbered: true,
      other: [],
    });
  });

  test("SSP wins over SP", () => {
    expect(cardTraits({ attributes: ["SP", "SSP"] }).shortPrint).toBe("SSP");
    expect(cardTraits({ attributes: ["SSP"] }).shortPrint).toBe("SSP");
    expect(cardTraits({ attributes: ["RC"] }).shortPrint).toBeUndefined();
  });

  test("a feature never makes a trait; only the chips do", () => {
    const t = cardTraits({
      attributes: [],
      features: { shortPrint: "SP", isRookie: "true", isRelic: "true", isReprint: "true" },
    });
    expect(t.rookie).toBe(false);
    expect(t.relic).toBe(false);
    expect(t.reprint).toBe(false);
    expect(t.shortPrint).toBeUndefined();
  });

  describe("autograph format", () => {
    test("only while AU is on and the feature is a format", () => {
      expect(
        cardTraits({ attributes: ["AU"], features: { autographed: "On Card" } })
          .autographFormat,
      ).toBe("On Card");
      expect(
        cardTraits({ attributes: ["AU"], features: { autographed: "Sticker/Label" } })
          .autographFormat,
      ).toBe("Sticker/Label");
    });
    test("a non-standard value is carried, as production printed it", () => {
      expect(
        cardTraits({ attributes: ["AU"], features: { autographed: "Cut" } })
          .autographFormat,
      ).toBe("Cut");
    });
    test("None or missing is unanswered", () => {
      for (const autographed of ["None", "", "  "]) {
        const t = cardTraits({ attributes: ["AU"], features: { autographed } });
        expect(t.autograph).toBe(true);
        expect("autographFormat" in t).toBe(false);
      }
      expect("autographFormat" in cardTraits({ attributes: ["AU"] })).toBe(false);
    });
    test("a format without AU is ignored", () => {
      const t = cardTraits({ attributes: ["RC"], features: { autographed: "On Card" } });
      expect(t.autograph).toBe(false);
      expect("autographFormat" in t).toBe(false);
    });
  });

  describe("variation", () => {
    test("VAR chip alone flags a nameless variation", () => {
      expect(cardTraits({ attributes: ["VAR"] }).variation).toEqual({ isVariation: true });
    });
    test("a cardVariation name flags it and is the name", () => {
      expect(cardTraits({ cardVariation: "  Sliding " }).variation).toEqual({
        isVariation: true,
        name: "Sliding",
      });
    });
    test("a blank name is no variation", () => {
      expect(cardTraits({ cardVariation: "   " }).variation).toEqual({
        isVariation: false,
      });
    });
    test("a variationOfCardId link flags it", () => {
      expect(cardTraits({ variationOfCardId: "abc" }).variation).toEqual({
        isVariation: true,
      });
    });
    test("the chip and the name together keep the name", () => {
      expect(
        cardTraits({ attributes: ["var"], cardVariation: "Sliding" }).variation,
      ).toEqual({ isVariation: true, name: "Sliding" });
    });
    test("VAR is never in other", () => {
      expect(cardTraits({ attributes: ["VAR", "IA"] }).other).toEqual(["IA"]);
    });
  });

  describe("error", () => {
    test("detail only while ERR or UER is on", () => {
      expect(cardTraits({ cardError: "wrong birth year" }).error).toBeUndefined();
      expect(cardTraits({ attributes: ["UER"], cardError: " wrong birth year " }).error).toEqual({
        token: "UER",
        detail: "wrong birth year",
      });
      expect(cardTraits({ attributes: ["err"], cardError: "typo" }).error).toEqual({
        token: "ERR",
        detail: "typo",
      });
    });
    test("chip without detail", () => {
      expect(cardTraits({ attributes: ["ERR"] }).error).toEqual({ token: "ERR" });
      expect(cardTraits({ attributes: ["ERR"], cardError: "  " }).error).toEqual({
        token: "ERR",
      });
    });
    test("ERR and UER stay in other for the title tail", () => {
      expect(cardTraits({ attributes: ["UER", "ERR"] }).other).toEqual(["UER", "ERR"]);
    });
  });

  describe("other", () => {
    test("everything not named, in stored order, case-insensitive dedupe", () => {
      const t = cardTraits({
        attributes: ["RC", "IA", "exch", "EXCH", "FY", "ia", "AU"],
      });
      expect(t.other).toEqual(["IA", "exch", "FY"]);
    });
    test("drops unmatched-* and raw SN<n>", () => {
      const t = cardTraits({
        attributes: ["NUM", "SN10", "sn 25", "unmatched-bsc", "Unmatched-SL", "HC"],
      });
      expect(t.other).toEqual(["HC"]);
    });
    test("drops a raw 1/1 print run, whatever its spacing (NEO-693)", () => {
      const t = cardTraits({ attributes: ["NUM", "1/1", " 1 / 1 ", "SN99", "FY"] });
      expect(t.other).toEqual(["FY"]);
    });
    test("drops blanks", () => {
      expect(cardTraits({ attributes: ["", "  ", "PC"] }).other).toEqual(["PC"]);
    });
  });
});

describe("attributesFromNodeDefaults", () => {
  test("no defaults, no chips", () => {
    expect(attributesFromNodeDefaults(undefined)).toEqual([]);
    expect(attributesFromNodeDefaults({})).toEqual([]);
    expect(
      attributesFromNodeDefaults({
        shortPrint: "None",
        isReprint: "false",
        isCaseHit: "false",
        isProspect: "false",
        isRookie: "false",
        isRelic: "false",
        autographed: "On Card",
      }),
    ).toEqual([]);
  });
  test("each default becomes its chip, in a fixed order", () => {
    expect(
      attributesFromNodeDefaults({
        isRelic: "true",
        isRookie: "true",
        isProspect: "true",
        isCaseHit: "true",
        isReprint: "true",
        shortPrint: "SSP",
      }),
    ).toEqual(["SSP", "REPRINT", "CASEHIT", "PROSPECT", "RC", "RELIC"]);
    expect(attributesFromNodeDefaults({ shortPrint: "SP" })).toEqual(["SP"]);
  });
});

describe("withoutParallelOwnedTraitChips", () => {
  test("a parallel that owns Short Print / Reprint / Case Hit / Prospect drops the source's chip", () => {
    expect(
      withoutParallelOwnedTraitChips(
        ["SP", "REPRINT", "CASEHIT", "PROSPECT", "ERR"],
        { shortPrint: "SP", isReprint: "true", isCaseHit: "true", isProspect: "true" },
        { shortPrint: "None", isReprint: "false", isCaseHit: "false", isProspect: "false" },
      ),
    ).toEqual(["ERR"]);
    // SSP goes with SP: one trait.
    expect(
      withoutParallelOwnedTraitChips(["SSP"], { shortPrint: "SSP" }, { shortPrint: "None" }),
    ).toEqual([]);
  });

  test("a parallel's Rookie / Relic default never changes a copy's RC / RELIC (production copied the columns)", () => {
    expect(
      withoutParallelOwnedTraitChips(
        ["RC", "RELIC"],
        { isRookie: "true", isRelic: "true" },
        { isRookie: "false", isRelic: "false" },
      ),
    ).toEqual(["RC", "RELIC"]);
    expect(
      withoutParallelOwnedTraitChips(["RC", "RELIC"], {}, { isRookie: "true", isRelic: "true" }),
    ).toEqual(["RC", "RELIC"]);
  });

  test("a trait the parallel does not own, or owns at the insert's own value, is kept", () => {
    expect(
      withoutParallelOwnedTraitChips(["SP", "REPRINT"], { shortPrint: "SP" }, { shortPrint: "SP" }),
    ).toEqual(["SP", "REPRINT"]);
  });
});

describe("a tag whose chip is RC in the vocabulary (NEO-743, NEO-915: RC keeps its alias)", () => {
  const tags = [
    { token: "HC", meaning: { chip: "CO", name: "Coach" } },
    { token: "ROO", meaning: { chip: "RC" } },
    { token: "ROK", meaning: { chip: "rc" } },
    { token: "NAME", meaning: { name: "A name" } },
    { token: "NONE", meaning: {} },
  ];

  test("chipAliasOf answers RC for a tag whose chip is RC, and nothing else", () => {
    expect(chipAliasOf(tags, "ROO")).toBe("RC");
    expect(chipAliasOf(tags, " roo ")).toBe("RC");
    // The chip text is compared ignoring case.
    expect(chipAliasOf(tags, "ROK")).toBe("RC");
    // Every other chip is the tag's own: HC keeps being HC.
    expect(chipAliasOf(tags, "HC")).toBeUndefined();
    expect(chipAliasOf(tags, "NAME")).toBeUndefined();
    expect(chipAliasOf(tags, "NONE")).toBeUndefined();
    expect(chipAliasOf(tags, "Foo")).toBeUndefined();
    expect(chipAliasOf(undefined, "ROO")).toBeUndefined();
    expect(chipAliasOf([], "ROO")).toBeUndefined();
    // A code token is never an alias, whatever a row says.
    expect(chipAliasOf([{ token: "AU", meaning: { chip: "RC" } }], "AU")).toBeUndefined();
  });

  test("hasAttribute counts a token with the chip RC as RC, only when given the map", () => {
    expect(hasAttribute(["ROO"], "RC", tags)).toBe(true);
    expect(hasAttribute(["ROO"], "RC")).toBe(false);
    // A tag with another chip is not an alias of it.
    expect(hasAttribute(["HC"], "CO", tags)).toBe(false);
  });

  test("a token with the chip RC is a rookie, and leaves `other`, only given the map (NEO-743)", () => {
    const asTag = cardTraits({ attributes: ["Foo", "ROO"] }, tags);
    const stored = cardTraits({ attributes: ["Foo", "RC"] });
    expect(asTag).toEqual(stored);
    expect(asTag.rookie).toBe(true);
    expect(asTag.other).toEqual(["Foo"]);
    expect(cardTraits({ attributes: ["ROO"] }).rookie).toBe(false);
    expect(cardTraits({ attributes: ["ROO"] }).other).toEqual(["ROO"]);
    // Both on the card: one rookie, nothing left over.
    expect(cardTraits({ attributes: ["RC", "roo"] }, tags)).toEqual(cardTraits({ attributes: ["RC"] }));
  });

  test("withoutAttribute(RC) removes a token with the chip RC too", () => {
    expect(withoutAttribute(["ROO", "RC", "Foo"], "RC", tags)).toEqual(["Foo"]);
    expect(withoutAttribute(["ROO", "Foo"], "RC")).toEqual(["ROO", "Foo"]);
  });

  test("cardTraits.other keeps every other stored token, so HC stays HC", () => {
    expect(cardTraits({ attributes: ["Foo", "HC"] }, tags).other).toEqual(["Foo", "HC"]);
    expect(cardTraits({ attributes: ["CO", "HC"] }, tags).other).toEqual(["CO", "HC"]);
    expect(cardTraits({ attributes: ["HC"] }).other).toEqual(["HC"]);
    expect(withoutAttribute(["RC", "HC", "CO", "Foo"], "CO", tags)).toEqual(["RC", "HC", "Foo"]);
  });
});

describe("withNumberedChip (NEO-1107)", () => {
  test("adds NUM for a print run or a numbered row, and keeps the rest in order", () => {
    expect(withNumberedChip(["RC", "BTS"], { printRun: 10 })).toEqual(["RC", "BTS", "NUM"]);
    expect(withNumberedChip(["RC"], { rowAttributes: ["NUM"] })).toEqual(["RC", "NUM"]);
    expect(withNumberedChip(["RC"], { rowAttributes: ["SN"] })).toEqual(["RC", "NUM"]);
    expect(withNumberedChip(["NUM", "RC"], { printRun: 1 })).toEqual(["NUM", "RC"]);
  });

  test("removes a carried NUM when the card is not numbered", () => {
    expect(withNumberedChip(["RC", "NUM", "BTS"], { rowAttributes: ["SP"] })).toEqual(["RC", "BTS"]);
    expect(withNumberedChip(["SN", "RC"], {})).toEqual(["RC"]);
  });
});
