/**
 * NEO-773 — Copy to Cards, the pure rules (`features/cardFeatureResolution.ts`): which
 * attributes are copied, and what one card (or one row beneath) becomes.
 * Replace semantics (Jason, 2026-12-09): a value the row holds replaces the
 * card's own; one it does not hold leaves the card alone.
 */

import { describe, expect, test } from "vitest";
import {
  resolvedCardPatch,
  resolvedCardKeys,
  cardResolutionSource,
  resolvedTraitKeys,
  copyToRowFeatures,
  type CardResolutionSource,
} from "./cardFeatureResolution";

const source = (over: Partial<CardResolutionSource> = {}): CardResolutionSource => ({
  features: {},
  traits: {},
  ...over,
});

describe("resolvedCardKeys", () => {
  test("is what the panel shows, minus node-only, retired and trait keys", () => {
    expect(resolvedCardKeys({ level: "insert", sport: "Baseball" })).toEqual([
      "era",
      "vintage",
      "season",
      "releaseDate",
      "totalCardCount",
      "autographed",
      "countryOfOrigin",
      "cardSize",
      "cardMaterial",
      "cardThickness",
      "language",
      "eventTournament",
      "conventionEvent",
    ]);
  });

  test("never the keys a card must not take from a row", () => {
    const keys = resolvedCardKeys({ level: "setName" });
    for (const never of [
      "parallelName",
      "signedBy",
      "cardType",
      "manufacturer",
      "autographFormat",
      "defaultPrintRun",
      "league",
      "shortPrint",
      "isReprint",
      "isCaseHit",
      "isProspect",
      "isRelic",
      "isRookie",
    ]) {
      expect(keys).not.toContain(never);
    }
  });

  test("the trait toggles are their own list", () => {
    expect(resolvedTraitKeys({ level: "insert" })).toEqual([
      "shortPrint",
      "isReprint",
      "isCaseHit",
      "isProspect",
      "isRelic",
    ]);
  });
});

describe("cardResolutionSource", () => {
  test("holds only the copied keys the row stores a value for", () => {
    expect(
      cardResolutionSource(
        {
          level: "insert",
          features: {
            era: "Modern (1980-Now)",
            season: "",
            parallelName: "Base",
            signedBy: "Someone",
            cardType: "Insert",
            autographFormat: "On Card",
            isReprint: "false",
            shortPrint: "SSP",
          },
        },
        "Baseball",
      ),
    ).toEqual({
      features: { era: "Modern (1980-Now)" },
      traits: { isReprint: "false", shortPrint: "SSP" },
    });
  });

  test("the default Print run is read as a new card reads it, on rows cards hang from only", () => {
    const features = { defaultPrintRun: "99" };
    expect(cardResolutionSource({ level: "insert", features }).printRun).toBe(99);
    expect(cardResolutionSource({ level: "parallel", features }).printRun).toBe(99);
    expect(cardResolutionSource({ level: "variantType", features }).printRun).toBe(99);
    expect(cardResolutionSource({ level: "setName", features }).printRun).toBeUndefined();
    expect(
      cardResolutionSource({ level: "insert", features: { defaultPrintRun: "lots" } }).printRun,
    ).toBeUndefined();
    expect(cardResolutionSource({ level: "insert", features: {} }).printRun).toBeUndefined();
  });
});

describe("resolvedCardPatch: plain attributes", () => {
  test("a held value replaces the card's own; one the row does not hold is left alone", () => {
    const patch = resolvedCardPatch(
      { features: { era: "Vintage (1970-79)", cardSize: "Standard", signedBy: "Keep Me" } },
      source({ features: { era: "Modern (1980-Now)", cardThickness: "35" } }),
    );
    expect(patch).toEqual({
      features: {
        era: "Modern (1980-Now)",
        cardThickness: "35",
        cardSize: "Standard",
        signedBy: "Keep Me",
      },
    });
  });

  test("a card already carrying every value is null: already matched", () => {
    expect(
      resolvedCardPatch({ features: { era: "Modern (1980-Now)", cardSize: "x" } }, source({ features: { era: "Modern (1980-Now)" } })),
    ).toBeNull();
    expect(resolvedCardPatch({}, source())).toBeNull();
  });

  test("a value is copied as stored: an old Card Thickness \"20pt\" does not throw", () => {
    expect(resolvedCardPatch({}, source({ features: { cardThickness: "20pt" } }))).toEqual({
      features: { cardThickness: "20pt" },
    });
  });

  test("an AU card whose row names a format keeps its Autographed", () => {
    const row = source({ features: { autographed: "None", era: "Modern (1980-Now)" } });
    expect(
      resolvedCardPatch({ attributes: ["AU"], features: { autographed: "On Card" } }, row, "On Card"),
    ).toEqual({ features: { autographed: "On Card", era: "Modern (1980-Now)" } });
    // A card without AU takes the row's value, format or not.
    expect(
      resolvedCardPatch({ attributes: [], features: { autographed: "On Card" } }, row, "On Card")?.features
        ?.autographed,
    ).toBe("None");
    // AU with no format on the row says nothing, so the row's value applies.
    expect(
      resolvedCardPatch({ attributes: ["AU"], features: { autographed: "On Card" } }, row)?.features
        ?.autographed,
    ).toBe("None");
  });
});

describe("resolvedCardPatch: trait toggles replace the chips", () => {
  test("\"on\" puts the chip a new card would get on the card", () => {
    expect(
      resolvedCardPatch(
        { attributes: ["RC"] },
        source({
          traits: {
            shortPrint: "SSP",
            isReprint: "true",
            isCaseHit: "true",
            isProspect: "true",
            isRelic: "true",
          },
        }),
      ),
    ).toEqual({ attributes: ["RC", "SSP", "REPRINT", "CASEHIT", "PROSPECT", "RELIC"] });
  });

  test("\"off\" takes the chip off, whatever its case, and keeps the rest in order", () => {
    expect(
      resolvedCardPatch(
        { attributes: ["RC", "reprint", "SP", "CASEHIT", "AU"] },
        source({ traits: { isReprint: "false", shortPrint: "None", isCaseHit: "true" } }),
      ),
    ).toEqual({ attributes: ["RC", "CASEHIT", "AU"] });
  });

  test("Short Print on swaps the other short print chip", () => {
    expect(
      resolvedCardPatch({ attributes: ["SP"] }, source({ traits: { shortPrint: "SSP" } })),
    ).toEqual({ attributes: ["SSP"] });
    expect(
      resolvedCardPatch({ attributes: ["SSP"] }, source({ traits: { shortPrint: "SP" } })),
    ).toEqual({ attributes: ["SP"] });
  });

  test("a toggle the row does not hold leaves the card's chip alone", () => {
    expect(
      resolvedCardPatch({ attributes: ["SP", "REPRINT", "RELIC"] }, source({ traits: { isCaseHit: "true" } })),
    ).toEqual({ attributes: ["SP", "REPRINT", "RELIC", "CASEHIT"] });
    expect(resolvedCardPatch({ attributes: ["SP", "REPRINT"] }, source())).toBeNull();
  });

  test("a chip already on, or an \"off\" with nothing to remove, is already matched", () => {
    expect(
      resolvedCardPatch({ attributes: ["REPRINT"] }, source({ traits: { isReprint: "true", isRelic: "false" } })),
    ).toBeNull();
  });

  test("a trait is never written as a feature", () => {
    const patch = resolvedCardPatch({}, source({ traits: { isReprint: "true" } }));
    expect(patch).toEqual({ attributes: ["REPRINT"] });
  });
});

describe("resolvedCardPatch: Print run", () => {
  test("the row's default overwrites the card's run", () => {
    expect(resolvedCardPatch({ printRun: 25 }, source({ printRun: 99 }))).toEqual({ printRun: 99 });
    expect(resolvedCardPatch({}, source({ printRun: 99 }))).toEqual({ printRun: 99 });
  });

  test("the same run is matched; no row run leaves the card's run alone", () => {
    expect(resolvedCardPatch({ printRun: 99 }, source({ printRun: 99 }))).toBeNull();
    expect(resolvedCardPatch({ printRun: 25 }, source())).toBeNull();
  });
});

describe("copyToRowFeatures: the rows below follow", () => {
  test("the held keys and toggles are laid over the row's own; its node-only keys stay", () => {
    expect(
      copyToRowFeatures(
        { era: "Vintage (1970-79)", autographFormat: "On Card", defaultPrintRun: "10", cardSize: "x" },
        source({
          features: { era: "Modern (1980-Now)", cardThickness: "35" },
          traits: { isReprint: "false" },
          printRun: 99,
        }),
      ),
    ).toEqual({
      era: "Modern (1980-Now)",
      autographFormat: "On Card",
      defaultPrintRun: "10",
      cardSize: "x",
      cardThickness: "35",
      isReprint: "false",
    });
  });

  test("null when the row already carries every value", () => {
    expect(
      copyToRowFeatures({ era: "Modern (1980-Now)", isReprint: "false" }, source({ features: { era: "Modern (1980-Now)" }, traits: { isReprint: "false" } })),
    ).toBeNull();
    expect(copyToRowFeatures(undefined, source())).toBeNull();
  });
});
