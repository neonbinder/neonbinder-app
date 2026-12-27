import { describe, expect, test } from "vitest";
import { encodeId } from "./convexIdCodec";
import {
  EBAY_ASPECT_VALUE_MAX,
  EBAY_DESCRIPTOR_VALUE,
  EBAY_DEFAULT_CARD_WEIGHT_OZ,
  EBAY_DESCRIPTION_MAX,
  EBAY_ENVELOPE_PACKAGE,
  EBAY_ESE_CARRIER,
  EBAY_ESE_SERVICE_CODE,
  EBAY_MAX_CARD_WEIGHT_OZ,
  EBAY_MAILER_PACKAGE,
  EBAY_MAILER_WEIGHT_OZ,
  EBAY_ORDER_STATUSES,
  EBAY_SKU_MAX,
  EBAY_THICK_CARD_OVER_PT,
  assignEbaySkus,
  buildEbayCopySku,
  buildEbaySharedSku,
  ebaySkuCondition,
  parseEbayCopySku,
  type EbaySkuLink,
  buildEbayAspects,
  buildEbaySku,
  centsToEbayValue,
  contentFingerprint,
  ebayBucketOf,
  ebayGroundAdvantageService,
  ebayLeagueMissing,
  ebayLeagueValue,
  ebayOrderDisposition,
  ebayOrderStatus,
  ebayEnvelopePackage,
  ebayPackageFor,
  ebayServiceNames,
  ebayServiceTakesCalculated,
  ebayServiceCarrier,
  EBAY_USPS_CARRIER_FALLBACK,
  ebaySetupMissing,
  ebayStatusDisposition,
  ebayValueToCents,
  foldEbayTargets,
  fulfillmentSlotFor,
  isFinalEbayStatus,
  isValidCardWeightOz,
  missingRequiredAspects,
  nbConditionsOfBucket,
  ordersModifiedSinceFilter,
  parseEbaySku,
  policyFitness,
  projectEbayOrder,
  readEbayShippingFulfillments,
  readCategoryAspects,
  readFulfillmentPolicies,
  readReturnPolicies,
  ebayListingText,
  ebayLineTitle,
  EBAY_ORDER_MAX_LINES,
  LISTED_TITLE_MAX,
  type EbayListingCopy,
} from "./ebayListing";
import type { NbCondition } from "./bscConditions";

const bytes = (seed: number) => Uint8Array.from({ length: 16 }, (_, i) => (seed * 31 + i * 7) & 0xff);
const cardId = (seed: number) => encodeId(10005, bytes(seed));

const ALL_CONDITIONS: NbCondition[] = ["Mint", "Near Mint", "Excellent", "Very Good", "Good", "Poor"];

describe("eBay SKU (NEO-415)", () => {
  test("build then parse round-trips the card id and bucket", () => {
    const id = cardId(1);
    const sku = buildEbaySku(id, "VG");
    expect(sku).toBe(`NB2-${id}-VG`);
    expect(parseEbaySku(sku)).toEqual({ cardId: id, conditionCode: "VG" });
  });

  test("a SKU stays inside eBay's 50 character cap", () => {
    expect(buildEbaySku(cardId(2), "NM").length).toBeLessThanOrEqual(EBAY_SKU_MAX);
  });

  test("build throws on a string that is not a Convex id", () => {
    expect(() => buildEbaySku("not-an-id", "NM")).toThrow(/not a Convex id/);
  });

  test("parse trims surrounding whitespace", () => {
    const id = cardId(3);
    expect(parseEbaySku(`  NB2-${id}-PR \n`)?.conditionCode).toBe("PR");
  });

  test.each([
    ["undefined", undefined],
    ["null", null],
    ["empty", ""],
    ["BSC NB1 SKU", `NB1-${cardId(4)}-NM`],
    ["seller typed", "MY-CARD-001"],
    ["unknown bucket", `NB2-${cardId(4)}-XX`],
    ["lowercase bucket", `NB2-${cardId(4)}-nm`],
    ["too long", `NB2-${cardId(4)}-NM-${"x".repeat(40)}`],
    ["right shape but not a real id", `NB2-${"a".repeat(32)}-NM`],
  ])("parse rejects a foreign SKU: %s", (_label, sku) => {
    expect(parseEbaySku(sku as string | null | undefined)).toBeNull();
  });
});

describe("condition buckets (NEO-415)", () => {
  test.each([
    ["Mint", "NM"],
    ["Near Mint", "NM"],
    ["Excellent", "EX"],
    ["Very Good", "VG"],
    ["Good", "VG"],
    ["Poor", "PR"],
  ] as const)("%s lists in bucket %s", (condition, bucket) => {
    expect(ebayBucketOf(condition)).toBe(bucket);
  });

  test("every bucket has a Card Condition descriptor id", () => {
    expect(EBAY_DESCRIPTOR_VALUE).toEqual({ NM: "400010", EX: "400011", VG: "400012", PR: "400013" });
    for (const c of ALL_CONDITIONS) expect(EBAY_DESCRIPTOR_VALUE[ebayBucketOf(c)]).toMatch(/^40001\d$/);
  });

  test("nbConditionsOfBucket lists every condition folded into the bucket and nothing else", () => {
    expect(nbConditionsOfBucket("NM").sort()).toEqual(["Mint", "Near Mint"]);
    expect(nbConditionsOfBucket("VG").sort()).toEqual(["Good", "Very Good"]);
    expect(nbConditionsOfBucket("EX")).toEqual(["Excellent"]);
    expect(nbConditionsOfBucket("PR")).toEqual(["Poor"]);
    expect(nbConditionsOfBucket("ZZ")).toEqual([]);
  });
});

describe("buildEbayAspects (NEO-415)", () => {
  const base = { cardNumber: "12", sport: "Baseball", playerNames: ["Ken Griffey Jr."], teamNames: ["Mariners"] };

  test("maps NB facts to eBay's aspect names", () => {
    const a = buildEbayAspects({
      ...base,
      season: "1989",
      manufacturer: "Upper Deck",
      setName: "Baseball",
      insertName: "Star Rookies",
      parallelName: "Gold",
    });
    expect(a).toMatchObject({
      Sport: ["Baseball"],
      "Player/Athlete": ["Ken Griffey Jr."],
      Team: ["Mariners"],
      Manufacturer: ["Upper Deck"],
      Set: ["1989 Baseball"],
      Season: ["1989"],
      "Year Manufactured": ["1989"],
      "Card Number": ["12"],
      "Parallel/Variety": ["Gold"],
      "Insert Set": ["Star Rookies"],
      Type: ["Sports Trading Card"],
      Graded: ["No"],
      Autographed: ["No"],
    });
  });

  test("a two-year season is a Season but not a Year Manufactured", () => {
    const a = buildEbayAspects({ ...base, season: "2021-22" });
    expect(a.Season).toEqual(["2021-22"]);
    expect(a["Year Manufactured"]).toBeUndefined();
  });

  test("missing data leaves the aspect out rather than empty", () => {
    const a = buildEbayAspects({ cardNumber: "7" });
    expect(Object.keys(a).sort()).toEqual(["Autographed", "Card Number", "Graded", "Type"]);
  });

  test("a value over 65 characters is dropped, not cut", () => {
    const long = "x".repeat(EBAY_ASPECT_VALUE_MAX + 1);
    const exact = "y".repeat(EBAY_ASPECT_VALUE_MAX);
    const a = buildEbayAspects({ ...base, playerNames: [long, exact] });
    expect(a["Player/Athlete"]).toEqual([exact]);
    expect(buildEbayAspects({ ...base, playerNames: [long] })["Player/Athlete"]).toBeUndefined();
  });

  test("the category's own aspect maxLength lowers the cap", () => {
    const a = buildEbayAspects({ ...base, teamNames: ["Mariners"] }, new Map([["Team", 5]]));
    expect(a.Team).toBeUndefined();
  });

  test("duplicate values collapse and a list is capped at 30", () => {
    const names = Array.from({ length: 40 }, (_, i) => `P${i}`);
    expect(buildEbayAspects({ ...base, playerNames: [...names, "P0"] })["Player/Athlete"]).toHaveLength(30);
    expect(buildEbayAspects({ ...base, playerNames: ["A", "A", " A "] })["Player/Athlete"]).toEqual(["A"]);
  });

  test("a base parallel is not sent as a Parallel/Variety", () => {
    expect(buildEbayAspects({ ...base, parallelName: "Base" })["Parallel/Variety"]).toBeUndefined();
  });

  test("an all-brands manufacturer is not sent as a Manufacturer", () => {
    expect(buildEbayAspects({ ...base, manufacturer: "All Brands", manufacturerBrandUnknown: true }).Manufacturer).toBeUndefined();
  });

  describe("Features carries every attribute (NEO-693)", () => {
    const features = (f: Partial<Parameters<typeof buildEbayAspects>[0]>) => buildEbayAspects({ ...base, ...f }).Features;

    test("rookie and short print lead, as production sends them", () => {
      expect(features({ attributes: ["SSP", "RC"] })).toEqual(["Rookie", "Short Print"]);
      expect(features({ attributes: ["SP"] })).toEqual(["Short Print"]);
      expect(features({ attributes: ["SP", "SSP"] })).toEqual(["Short Print"]);
    });

    test("no chips, no Features", () => {
      expect(features({})).toBeUndefined();
      expect(features({ attributes: [] })).toBeUndefined();
    });

    test("the columns and trait feature keys are not read", () => {
      expect(
        features({ isRookie: true, shortPrint: "SSP", isRelic: true } as unknown as Partial<Parameters<typeof buildEbayAspects>[0]>),
      ).toBeUndefined();
    });

    test("relic, reprint, case hit and prospect go as their words", () => {
      expect(features({ attributes: ["PROSPECT", "CASEHIT", "REPRINT", "RELIC"] })).toEqual([
        "Relic",
        "Reprint",
        "Case Hit",
        "Prospect",
      ]);
    });

    test("error, uncorrected error, exchange and first year go as their long words", () => {
      expect(features({ attributes: ["ERR", "UER", "EXCH", "FY"] })).toEqual([
        "Error",
        "Uncorrected Error",
        "Exchange",
        "First Year",
      ]);
    });

    test("any other chip goes as stored, once", () => {
      expect(features({ attributes: ["IA", "ia", "Jersey Number"] })).toEqual(["IA", "Jersey Number"]);
    });

    test("unmatched-*, raw print-run tokens and NUM never go", () => {
      expect(features({ attributes: ["unmatched-bsc", "unmatched-sl", "SN25", "1/1", "NUM", "AU"] })).toBeUndefined();
      expect(features({ attributes: ["NUM", "SN10", "RC"] })).toEqual(["Rookie"]);
    });

    test("a variation by chip, by name or by link says Variation, once", () => {
      expect(features({ attributes: ["VAR"] })).toEqual(["Variation"]);
      expect(features({ cardVariation: "Sliding" })).toEqual(["Variation"]);
      expect(features({ variationOfCardId: "abc123" })).toEqual(["Variation"]);
      expect(features({ attributes: ["VAR"], cardVariation: "Sliding", variationOfCardId: "abc123" })).toEqual(["Variation"]);
    });

    test("a blank variation name is not a variation", () => {
      expect(features({ cardVariation: "   " })).toBeUndefined();
    });

    test("a stable order: rookie, short print, the named traits, variation, then the rest as stored", () => {
      expect(features({ attributes: ["FY", "RELIC", "VAR", "SP", "AU", "RC", "ERR", "REPRINT"] })).toEqual([
        "Rookie",
        "Short Print",
        "Relic",
        "Reprint",
        "Variation",
        "First Year",
        "Error",
      ]);
    });

    test("the Features aspect's own max length drops a word that is too long, never cuts it", () => {
      const a = buildEbayAspects({ ...base, attributes: ["RC", "UER"] }, new Map([["Features", 6]]));
      expect(a.Features).toEqual(["Rookie"]);
    });
  });

  describe("Autographed follows the AU chip (NEO-693 D7)", () => {
    test("AU with a format: Yes and the format", () => {
      const onCard = buildEbayAspects({ ...base, attributes: ["AU"], autographed: "On Card" });
      expect(onCard.Autographed).toEqual(["Yes"]);
      expect(onCard["Autograph Format"]).toEqual(["On Card"]);
      const sticker = buildEbayAspects({ ...base, attributes: ["AU"], autographed: "Sticker/Label" });
      expect(sticker.Autographed).toEqual(["Yes"]);
      expect(sticker["Autograph Format"]).toEqual(["Sticker"]);
    });

    test("AU with a non-standard value: Yes and Sticker, as production sent it", () => {
      const a = buildEbayAspects({ ...base, attributes: ["AU"], autographed: "Maybe" });
      expect(a.Autographed).toEqual(["Yes"]);
      expect(a["Autograph Format"]).toEqual(["Sticker"]);
    });

    test("AU with no format, or an unanswered one: Yes and no format", () => {
      for (const autographed of [undefined, "None"]) {
        const a = buildEbayAspects({ ...base, attributes: ["AU"], ...(autographed ? { autographed } : {}) });
        expect(a.Autographed).toEqual(["Yes"]);
        expect(a["Autograph Format"]).toBeUndefined();
      }
    });

    test("no AU chip: No, and a stored format alone sends nothing", () => {
      const a = buildEbayAspects({ ...base, attributes: ["RC"], autographed: "On Card" });
      expect(a.Autographed).toEqual(["No"]);
      expect(a["Autograph Format"]).toBeUndefined();
    });

    test("AU is not a Features word", () => {
      expect(buildEbayAspects({ ...base, attributes: ["AU"], autographed: "On Card" }).Features).toBeUndefined();
    });
  });

  test("print run is sent only as a positive integer", () => {
    expect(buildEbayAspects({ ...base, printRun: 99 })["Print Run"]).toEqual(["99"]);
    expect(buildEbayAspects({ ...base, printRun: 0 })["Print Run"]).toBeUndefined();
    expect(buildEbayAspects({ ...base, printRun: 2.5 })["Print Run"]).toBeUndefined();
  });

  // NEO-773: "we need to ensure we are sending "20pt" to ebay as that is how they need the value."
  test.each([
    ["35", ["35pt"]],
    ["35pt", ["35pt"]],
    ["35 PT", ["35pt"]],
    ["20", ["20pt"]],
  ])("Card Thickness %j goes as %j", (cardThickness, expected) => {
    expect(buildEbayAspects({ ...base, cardThickness })["Card Thickness"]).toEqual(expected);
  });

  test.each([undefined, "", "thick", "0", "0pt", "3.5", "35mm"])("no Card Thickness aspect when %j does not parse", (cardThickness) => {
    expect("Card Thickness" in buildEbayAspects({ ...base, ...(cardThickness !== undefined ? { cardThickness } : {}) })).toBe(false);
  });
});

describe("League (NEO-569)", () => {
  const base = { cardNumber: "12", sport: "Baseball" };

  test("the card's league goes as the League aspect, verbatim", () => {
    expect(buildEbayAspects({ ...base, league: "MLB" }).League).toEqual(["MLB"]);
    expect(buildEbayAspects({ ...base, league: "  NCAA  " }).League).toEqual(["NCAA"]);
  });

  test("no league leaves the aspect out; a blank one too", () => {
    expect(buildEbayAspects(base).League).toBeUndefined();
    expect(buildEbayAspects({ ...base, league: "  " }).League).toBeUndefined();
  });

  test("a league over the category's own cap is dropped, never cut", () => {
    const caps = new Map([["League", 3]]);
    expect(buildEbayAspects({ ...base, league: "NCAA" }, caps).League).toBeUndefined();
    expect(buildEbayAspects({ ...base, league: "MLB" }, caps).League).toEqual(["MLB"]);
  });

  test("ebayLeagueValue: the abbreviation, else the name; a blank part is absent; no row is no value", () => {
    expect(ebayLeagueValue({ name: "Major League Baseball", abbreviation: "MLB" })).toBe("MLB");
    expect(ebayLeagueValue({ name: "Pacific Coast League" })).toBe("Pacific Coast League");
    expect(ebayLeagueValue({ name: "Pacific Coast League", abbreviation: "  " })).toBe("Pacific Coast League");
    expect(ebayLeagueValue({ name: " ", abbreviation: undefined })).toBeUndefined();
    expect(ebayLeagueValue(null)).toBeUndefined();
    expect(ebayLeagueValue(undefined)).toBeUndefined();
  });

  test("ebayLeagueMissing: only when the sport has leagues and the card has none", () => {
    const team = { sportIsTeamless: false };
    expect(ebayLeagueMissing({ league: undefined, sportHasLeagues: true, ...team })).toBe(true);
    expect(ebayLeagueMissing({ league: "  ", sportHasLeagues: true, ...team })).toBe(true);
    expect(ebayLeagueMissing({ league: "MLB", sportHasLeagues: true, ...team })).toBe(false);
    // A sport with no leagues at all lists without the aspect, as before NEO-569.
    expect(ebayLeagueMissing({ league: undefined, sportHasLeagues: false, ...team })).toBe(false);
  });

  test("ebayLeagueMissing: a teamless sport lists without a League (NEO-792)", () => {
    expect(ebayLeagueMissing({ league: undefined, sportHasLeagues: true, sportIsTeamless: true })).toBe(false);
    expect(ebayLeagueMissing({ league: "ATP", sportHasLeagues: true, sportIsTeamless: true })).toBe(false);
    expect(ebayLeagueMissing({ league: undefined, sportHasLeagues: true, sportIsTeamless: false })).toBe(true);
  });

  test("adding the League aspect changes a listing's content fingerprint (each live listing is re-sent once)", () => {
    const before = buildEbayAspects(base);
    const after = buildEbayAspects({ ...base, league: "MLB" });
    expect(contentFingerprint({ aspects: before })).not.toBe(contentFingerprint({ aspects: after }));
  });
});

describe("required aspects (NEO-415)", () => {
  test("missingRequiredAspects names the required aspects that are empty or absent", () => {
    expect(missingRequiredAspects({ Sport: ["Baseball"], Team: [] }, ["Sport", "Team", "Set"])).toEqual(["Team", "Set"]);
    expect(missingRequiredAspects({ Sport: ["Baseball"] }, ["Sport"])).toEqual([]);
  });

  test("readCategoryAspects reads required names and max lengths, skipping junk", () => {
    const out = readCategoryAspects({
      aspects: [
        { localizedAspectName: "Sport", aspectConstraint: { aspectRequired: true, aspectMaxLength: 30 } },
        { localizedAspectName: "Team", aspectConstraint: {} },
        { localizedAspectName: "x".repeat(101), aspectConstraint: { aspectRequired: true } },
        "junk",
        { aspectConstraint: { aspectRequired: true } },
      ],
    });
    expect(out.required).toEqual(["Sport"]);
    expect([...out.maxLengths]).toEqual([["Sport", 30]]);
  });

  test("readCategoryAspects survives a body that is not an object", () => {
    expect(readCategoryAspects(null)).toEqual({ required: [], maxLengths: new Map() });
    expect(readCategoryAspects({ aspects: "no" }).required).toEqual([]);
  });
});

describe("policy fitness (NEO-415)", () => {
  const policy = (domestic: Array<{ code: string; costCents: number | null; free: boolean }>) => ({ id: "p", name: "n", domestic });

  test("ESE-only fits under $20 and is flagged eseOnly", () => {
    const f = policyFitness(policy([{ code: "US_eBayStandardEnvelope", costCents: 100, free: false }]));
    expect(f).toMatchObject({ eseFit: true, eseOnly: true, freeShipping: false, summary: "Standard Envelope, $1.00" });
  });

  test("ESE plus a parcel service is a fit and not ESE-only", () => {
    const f = policyFitness(
      policy([
        { code: "US_eBayStandardEnvelope", costCents: 100, free: false },
        { code: "USPSGroundAdvantage", costCents: 450, free: false },
      ]),
    );
    expect(f).toMatchObject({ eseFit: true, eseOnly: false });
  });

  test("NB's own Envelope or Tracked policy (both calculated) fits under $20 and is allowed for $20+ too (not envelope-only)", () => {
    const f = policyFitness(
      policy([
        { code: "US_eBayStandardEnvelope", costCents: null, free: false },
        { code: "USPSParcel", costCents: null, free: false },
      ]),
      new Map([["USPSParcel", "USPS Ground Advantage"]]),
    );
    expect(f).toEqual({
      eseFit: true,
      eseOnly: false,
      freeShipping: false,
      summary: "Standard Envelope, eBay's rate by weight; USPS Ground Advantage, eBay's rate by weight",
    });
  });

  test("a free service marks the policy free, by flag or by a zero cost", () => {
    expect(policyFitness(policy([{ code: "USPSGroundAdvantage", costCents: null, free: true }])).freeShipping).toBe(true);
    expect(policyFitness(policy([{ code: "USPSGroundAdvantage", costCents: 0, free: false }])).freeShipping).toBe(true);
  });

  test("the summary names each service by eBay's own name, never its code; calculated reads as eBay's rate by weight", () => {
    const names = ebayServiceNames([
      { code: "USPSParcel", description: "USPS Ground Advantage" },
      { code: "USPSPriority", description: null },
      { code: "Blank", description: "   " },
    ]);
    const f = policyFitness(
      policy([
        { code: "US_eBayStandardEnvelope", costCents: null, free: false },
        { code: "USPSParcel", costCents: null, free: false },
        { code: "USPSPriority", costCents: 950, free: false },
        { code: "Blank", costCents: 0, free: false },
      ]),
      names,
    );
    expect(f.summary).toBe(
      "Standard Envelope, eBay's rate by weight; USPS Ground Advantage, eBay's rate by weight; eBay shipping, $9.50; eBay shipping, free",
    );
    expect(f.summary).not.toMatch(/USPSParcel|USPSPriority|Blank/);
    // No metadata at all: still no code.
    expect(policyFitness(policy([{ code: "USPSParcel", costCents: null, free: true }])).summary).toBe("eBay shipping, free");
  });

  test("a policy with no domestic service is neither ESE-fit nor ESE-only", () => {
    const f = policyFitness(policy([]));
    expect(f).toMatchObject({ eseFit: false, eseOnly: false, freeShipping: false, summary: "No domestic shipping" });
  });

  test("readFulfillmentPolicies keeps only DOMESTIC services and skips unreadable entries", () => {
    const out = readFulfillmentPolicies({
      fulfillmentPolicies: [
        {
          fulfillmentPolicyId: "1",
          name: "Cards",
          shippingOptions: [
            { optionType: "DOMESTIC", shippingServices: [{ shippingServiceCode: "A", shippingCost: { value: "1.5" } }] },
            { optionType: "INTERNATIONAL", shippingServices: [{ shippingServiceCode: "B" }] },
          ],
        },
        { name: "no id" },
      ],
    });
    expect(out).toEqual([{ id: "1", name: "Cards", domestic: [{ code: "A", costCents: 150, free: false }] }]);
  });

  test("readReturnPolicies summarises accepted and refused returns", () => {
    const out = readReturnPolicies({
      returnPolicies: [
        { returnPolicyId: "r1", name: "30", returnsAccepted: true, returnPeriod: { value: 30, unit: "DAY" }, returnShippingCostPayer: "SELLER" },
        { returnPolicyId: "r2", name: "None", returnsAccepted: false },
      ],
    });
    expect(out.map((p) => p.summary)).toEqual(["30 days, you pay return shipping", "No returns"]);
  });
});

describe("price to shipping slot and floor (NEO-415)", () => {
  test.each([
    [1999, "under20"],
    [2000, "twentyPlus"],
    [2001, "twentyPlus"],
  ] as const)("%i cents uses the %s slot", (cents, slot) => {
    expect(fulfillmentSlotFor(cents)).toBe(slot);
  });

  test("the raw-card packages are Jason's: a 6 x 4 x 1 in letter at 1 oz by default, a 6 oz packaged bubble mailer", () => {
    expect(EBAY_DEFAULT_CARD_WEIGHT_OZ).toBe(1);
    expect(EBAY_MAILER_WEIGHT_OZ).toBe(6);
    // The letter his working production listings carry (Trading API: Letter, 6 x 4 x 1 in, whole-inch thickness).
    expect(EBAY_ENVELOPE_PACKAGE).toEqual({
      packageType: "LETTER",
      weight: { value: 1, unit: "OUNCE" },
      dimensions: { length: 6, width: 4, height: 1, unit: "INCH" },
    });
    expect(EBAY_MAILER_PACKAGE).toEqual({
      packageType: "PACKAGE_THICK_ENVELOPE",
      weight: { value: 6, unit: "OUNCE" },
      dimensions: { length: 10, width: 6, height: 1, unit: "INCH" },
    });
  });

  test("a card weight is a whole 1, 2 or 3 oz: Standard Envelope tops out at 3 oz", () => {
    expect(EBAY_MAX_CARD_WEIGHT_OZ).toBe(3);
    for (const ok of [1, 2, 3]) expect(isValidCardWeightOz(ok)).toBe(true);
    for (const bad of [0, 4, 16, 1.5, 2.0001, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(isValidCardWeightOz(bad)).toBe(false);
  });

  test.each([
    [99, EBAY_ENVELOPE_PACKAGE],
    [1999, EBAY_ENVELOPE_PACKAGE],
    [2000, EBAY_MAILER_PACKAGE],
    [250000, EBAY_MAILER_PACKAGE],
  ] as const)("%i cents ships in the package of its slot", (cents, pkg) => {
    expect(ebayPackageFor(cents)).toEqual(pkg);
    expect(ebayPackageFor(cents).packageType === "PACKAGE_THICK_ENVELOPE").toBe(fulfillmentSlotFor(cents) === "twentyPlus");
  });

  test("under $20 the letter weighs the collector's card weight; $20 and up the mailer stays 6 oz", () => {
    expect(ebayPackageFor(1999, 3)).toEqual({ ...EBAY_ENVELOPE_PACKAGE, weight: { value: 3, unit: "OUNCE" } });
    expect(ebayPackageFor(99, 2).weight).toEqual({ value: 2, unit: "OUNCE" });
    expect(ebayPackageFor(2000, 3)).toEqual(EBAY_MAILER_PACKAGE);
    // A weight NB would never store reads as the default rather than reaching eBay.
    for (const bad of [0, 4, 1.5, Number.NaN]) expect(ebayPackageFor(99, bad)).toEqual(EBAY_ENVELOPE_PACKAGE);
    expect(ebayEnvelopePackage(3).dimensions).toEqual(EBAY_ENVELOPE_PACKAGE.dimensions);
  });

  describe("NEO-773: a card thicker than 20pt under $20 weighs the larger of its card weight and 3 oz", () => {
    const letter = (oz: number) => ({ ...EBAY_ENVELOPE_PACKAGE, weight: { value: oz, unit: "OUNCE" } });

    test("the threshold is 20pt, strictly more", () => {
      expect(EBAY_THICK_CARD_OVER_PT).toBe(20);
    });

    test.each([
      // [price cents, card weight, thickness, expected package]
      ...[1, 2, 3].flatMap((w) =>
        [undefined, 20].map((pt) => [1999, w, pt, letter(w)] as const),
      ),
      ...[1, 2, 3].flatMap((w) => [21, 35].map((pt) => [1999, w, pt, letter(3)] as const)),
      ...[1, 2, 3].flatMap((w) =>
        [undefined, 20, 21, 35].map((pt) => [2000, w, pt, EBAY_MAILER_PACKAGE] as const),
      ),
    ])("%i cents, card weight %i oz, thickness %s pt", (cents, weight, pt, expected) => {
      expect(ebayPackageFor(cents, weight, pt)).toEqual(expected);
    });

    test("an unusable card weight reads as the default, then the thickness lifts it", () => {
      expect(ebayPackageFor(99, 0, 35)).toEqual(letter(3));
      expect(ebayPackageFor(99, 4, 20)).toEqual(EBAY_ENVELOPE_PACKAGE);
    });

    test("the fingerprint changes when a card's thickness crosses 20pt", () => {
      const content = (pkg: unknown) => contentFingerprint({ text: { title: "t", description: "d" }, package: pkg });
      expect(content(ebayPackageFor(99, 1, 35))).not.toBe(content(ebayPackageFor(99, 1, 20)));
      expect(content(ebayPackageFor(99, 3, 35))).toBe(content(ebayPackageFor(99, 3, 20)));
    });
  });

  test("the item fingerprint changes when the card weight changes the package", () => {
    const content = (pkg: unknown) => contentFingerprint({ text: { title: "t", description: "d" }, package: pkg });
    expect(content(ebayPackageFor(99, 1))).not.toBe(content(ebayPackageFor(99, 3)));
    expect(content(ebayPackageFor(99, 2))).toBe(content(ebayPackageFor(99, 2)));
    // $20 and up ignores the card weight, so it changes nothing there.
    expect(content(ebayPackageFor(2500, 1))).toBe(content(ebayPackageFor(2500, 3)));
  });

  test("NEO-798: a $20+ item's fingerprint differs from the refused PADDED_BAGS one, so live items are resent", () => {
    const content = (pkg: unknown) => contentFingerprint({ text: { title: "t", description: "d" }, package: pkg });
    const refused = { ...ebayPackageFor(2500), packageType: "PADDED_BAGS" };
    expect(content(ebayPackageFor(2500))).not.toBe(content(refused));
    expect(ebayPackageFor(2500).packageType).toBe("PACKAGE_THICK_ENVELOPE");
  });

  test("a calculated rate is refused when eBay does not list the service, or lists its cost types without CALCULATED", () => {
    const svc = (costTypes: string[]) => [{ code: EBAY_ESE_SERVICE_CODE, costTypes }];
    expect(ebayServiceTakesCalculated(svc(["CALCULATED", "FLAT"]), EBAY_ESE_SERVICE_CODE)).toBe(true);
    expect(ebayServiceTakesCalculated(svc(["flat_rate", "calculated"]), EBAY_ESE_SERVICE_CODE)).toBe(true);
    expect(ebayServiceTakesCalculated(svc(["FLAT_RATE"]), EBAY_ESE_SERVICE_CODE)).toBe(false);
    expect(ebayServiceTakesCalculated(svc(["FLAT_RATE", "FREIGHT"]), EBAY_ESE_SERVICE_CODE)).toBe(false);
    // Listed without cost types: eBay decides when the policy is made.
    expect(ebayServiceTakesCalculated(svc([]), EBAY_ESE_SERVICE_CODE)).toBe(true);
    // Not listed: NB cannot verify the service exists, so it is never asked for.
    expect(ebayServiceTakesCalculated([], EBAY_ESE_SERVICE_CODE)).toBe(false);
    expect(ebayServiceTakesCalculated(svc(["CALCULATED"]), "USPSGroundAdvantage")).toBe(false);
  });

  test("a service's carrier code is eBay's metadata value for that exact code, else the fallback", () => {
    const services = [
      { code: EBAY_ESE_SERVICE_CODE, carrier: "eBay Send" },
      { code: "USPSParcel", carrier: " USPS " },
      { code: "NoCarrier", carrier: null },
      { code: "Blank", carrier: "  " },
    ];
    expect(ebayServiceCarrier(services, EBAY_ESE_SERVICE_CODE, "FALLBACK")).toBe("eBay Send");
    expect(ebayServiceCarrier(services, "USPSParcel", "FALLBACK")).toBe("USPS");
    expect(ebayServiceCarrier(services, "NoCarrier", "FALLBACK")).toBe("FALLBACK");
    expect(ebayServiceCarrier(services, "Blank", "FALLBACK")).toBe("FALLBACK");
    expect(ebayServiceCarrier(services, "Missing", "FALLBACK")).toBe("FALLBACK");
    expect(ebayServiceCarrier(services, "usps_parcel", "FALLBACK")).toBe("FALLBACK");
    expect(EBAY_USPS_CARRIER_FALLBACK).toBe("USPS");
    // The envelope's carrier is fixed, as eBay documents it, never read from the metadata.
    expect(EBAY_ESE_CARRIER).toBe("USPS");
  });

  const copy = (over: Partial<EbayListingCopy> = {}): EbayListingCopy => ({
    copyId: "copy1" as never,
    homeId: "box1" as never,
    cardId: cardId(9) as never,
    homeIsBox: true,
    graded: false,
    quantity: 1,
    condition: "Near Mint",
    minPriceCents: 500,
    hasPhotos: true,
    creationTime: 1_000,
    ...over,
  });

  test("a price under the $0.99 floor is raised to it; zero too", () => {
    for (const p of [0, 50, 98]) {
      const { targets } = foldEbayTargets({ copies: [copy({ minPriceCents: p })], commonPriceCents: null });
      expect(targets[0].priceCents).toBe(99);
    }
  });

  test("$0.99 stays $0.99 and the highest floor wins", () => {
    const { targets } = foldEbayTargets({
      copies: [copy({ copyId: "a" as never, minPriceCents: 99 }), copy({ copyId: "b" as never, minPriceCents: 2000 })],
      commonPriceCents: null,
    });
    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ quantity: 2, priceCents: 2000 });
  });

  test("copies with no own price fall back to the common price", () => {
    const { targets } = foldEbayTargets({ copies: [copy({ minPriceCents: undefined })], commonPriceCents: 750 });
    expect(targets[0].priceCents).toBe(750);
  });

  test("no price anywhere gives a target with a null price (the drain holds it noPrice)", () => {
    const { targets } = foldEbayTargets({ copies: [copy({ minPriceCents: undefined })], commonPriceCents: null });
    expect(targets[0].priceCents).toBeNull();
  });

  test("Mint and Near Mint fold into one listing; Good and Very Good fold into another", () => {
    const { targets } = foldEbayTargets({
      copies: [
        copy({ copyId: "a" as never, condition: "Mint" }),
        copy({ copyId: "b" as never, condition: "Near Mint", quantity: 2 }),
        copy({ copyId: "c" as never, condition: "Good" }),
        copy({ copyId: "d" as never, condition: "Very Good" }),
      ],
      commonPriceCents: null,
    });
    expect(targets.map((t) => [t.conditionCode, t.quantity]).sort()).toEqual([
      ["NM", 3],
      ["VG", 2],
    ]);
  });

  test("copies outside a listed box are ignored entirely", () => {
    const out = foldEbayTargets({ copies: [copy({ homeIsBox: false, graded: true })], commonPriceCents: null });
    expect(out).toEqual({ targets: [], holds: [] });
  });

  test("graded and condition-less copies are held back, once per card and reason", () => {
    const { targets, holds } = foldEbayTargets({
      copies: [
        copy({ copyId: "a" as never, graded: true }),
        copy({ copyId: "b" as never, graded: true }),
        copy({ copyId: "c" as never, condition: undefined }),
      ],
      commonPriceCents: null,
    });
    expect(targets).toEqual([]);
    expect(holds.map((h) => h.reason)).toEqual(["graded", "noCondition"]);
  });

  test("the oldest copy with photos supplies them, not the oldest copy", () => {
    const { targets } = foldEbayTargets({
      copies: [
        copy({ copyId: "newest" as never, creationTime: 9_000_000_000, hasPhotos: true }),
        copy({ copyId: "middle" as never, creationTime: 5_000_000_000, hasPhotos: true }),
        copy({ copyId: "old" as never, creationTime: 0, hasPhotos: false }),
      ],
      commonPriceCents: null,
    });
    expect(targets[0].photoCopyId).toBe("middle");
    expect(targets[0].quantity).toBe(3);
  });

  test("a group with no photo on any copy has no photo copy", () => {
    const { targets } = foldEbayTargets({
      copies: [copy({ copyId: "a" as never, hasPhotos: false }), copy({ copyId: "b" as never, hasPhotos: false })],
      commonPriceCents: null,
    });
    expect(targets[0].photoCopyId).toBeNull();
  });

  test("a photo on a copy in another condition doesn't count for this group", () => {
    const { targets } = foldEbayTargets({
      copies: [
        copy({ copyId: "nm" as never, condition: "Near Mint", hasPhotos: false }),
        copy({ copyId: "good" as never, condition: "Good", hasPhotos: true }),
      ],
      commonPriceCents: null,
    });
    expect(targets.map((t) => t.photoCopyId).sort()).toEqual(["good", null].sort());
  });

  test("a boxed photo wins over an older binder copy; a zero-quantity copy never supplies one", () => {
    const { targets } = foldEbayTargets({
      copies: [
        copy({ copyId: "empty" as never, creationTime: 0, quantity: 0, hasPhotos: true }),
        copy({ copyId: "binder" as never, creationTime: 1, homeIsBox: false, hasPhotos: true }),
        copy({ copyId: "live" as never, creationTime: 9_000_000_000, hasPhotos: true }),
      ],
      commonPriceCents: null,
    });
    expect(targets[0].photoCopyId).toBe("live");
  });

  // NEO-973: the lender supplies the photos and nothing else.
  const boxedBare = () => copy({ copyId: "boxed" as never, quantity: 2, hasPhotos: false, minPriceCents: 500 });
  const lender = (over: Partial<EbayListingCopy> = {}) =>
    copy({ copyId: "binder" as never, homeIsBox: false, hasPhotos: true, creationTime: 1, minPriceCents: 9999, ...over });

  test("boxed copies with no photo use a binder copy's, and nothing else of it", () => {
    const without = foldEbayTargets({ copies: [boxedBare()], commonPriceCents: null });
    const withLender = foldEbayTargets({ copies: [boxedBare(), lender({ quantity: 7 })], commonPriceCents: null });
    expect(withLender.targets).toEqual([{ ...without.targets[0], photoCopyId: "binder" }]);
    expect(withLender.holds).toEqual(without.holds);
    expect(withLender.targets[0]).toMatchObject({ quantity: 2, priceCents: 500 });
  });

  test("a lender needs the exact condition; the same bucket isn't enough, nor is a slab, no condition or no whole copy", () => {
    const photoOf = (over: Partial<EbayListingCopy>) =>
      foldEbayTargets({ copies: [boxedBare(), lender(over)], commonPriceCents: null }).targets[0].photoCopyId;
    expect(photoOf({})).toBe("binder");
    expect(photoOf({ condition: "Mint" })).toBeNull();
    expect(photoOf({ condition: "Excellent" })).toBeNull();
    expect(photoOf({ graded: true })).toBeNull();
    expect(photoOf({ condition: undefined })).toBeNull();
    expect(photoOf({ quantity: 0 })).toBeNull();
    expect(photoOf({ hasPhotos: false })).toBeNull();
    expect(photoOf({ cardId: cardId(8) as never })).toBeNull();
  });

  test("boxed Near Mint and boxed Mint share a bucket, so a Mint lender serves it", () => {
    const boxedMint = copy({ copyId: "boxedMint" as never, condition: "Mint", hasPhotos: false, minPriceCents: 500 });
    const { targets } = foldEbayTargets({
      copies: [boxedBare(), boxedMint, lender({ condition: "Mint" })],
      commonPriceCents: null,
    });
    expect(targets.map((t) => t.photoCopyId)).toEqual(["binder"]);
  });

  test("two lenders: the oldest supplies them", () => {
    const { targets } = foldEbayTargets({
      copies: [
        boxedBare(),
        lender({ copyId: "newer" as never, creationTime: 9_000_000_000 }),
        lender({ copyId: "older" as never, creationTime: 1_000 }),
      ],
      commonPriceCents: null,
    });
    expect(targets[0].photoCopyId).toBe("older");
  });

  test("a binder copy alone makes no target and no hold", () => {
    expect(foldEbayTargets({ copies: [lender()], commonPriceCents: null })).toEqual({ targets: [], holds: [] });
  });

  test("two photo copies of one age day: the earlier created, then the lower id, supplies them", () => {
    const day = 5 * 86_400_000;
    const pick = (copies: Array<[string, number]>) =>
      foldEbayTargets({
        copies: copies.map(([id, creationTime]) => copy({ copyId: id as never, creationTime, hasPhotos: true })),
        commonPriceCents: null,
      }).targets[0].photoCopyId;
    expect(pick([["b", day + 10], ["a", day + 20]])).toBe("b");
    expect(pick([["b", day + 10], ["a", day + 10]])).toBe("a");
    expect(pick([["a", day + 10], ["b", day + 10]])).toBe("a");
  });

  test("zero or fractional quantities are skipped", () => {
    const { targets } = foldEbayTargets({
      copies: [copy({ quantity: 0 }), copy({ quantity: 1.5 })],
      commonPriceCents: null,
    });
    expect(targets).toEqual([]);
  });
});

describe("money helpers (NEO-415)", () => {
  test("centsToEbayValue pads cents", () => {
    expect(centsToEbayValue(99)).toBe("0.99");
    expect(centsToEbayValue(2000)).toBe("20.00");
    expect(centsToEbayValue(1205)).toBe("12.05");
  });

  test("ebayValueToCents reads decimals and refuses anything else", () => {
    expect(ebayValueToCents("12.5")).toBe(1250);
    expect(ebayValueToCents("0.99")).toBe(99);
    expect(ebayValueToCents("7")).toBe(700);
    expect(ebayValueToCents("-1.00")).toBe(-100);
    expect(ebayValueToCents("1.234")).toBeNull();
    expect(ebayValueToCents("abc")).toBeNull();
    expect(ebayValueToCents(12)).toBeNull();
  });

  test("ebayListingText sends the trimmed title and falls back to the title for a blank description", () => {
    expect(ebayListingText({ listingTitle: "  2021 Topps #1 Mike Trout  ", listingDescription: "  " })).toEqual({
      ok: true,
      text: { title: "2021 Topps #1 Mike Trout", description: "2021 Topps #1 Mike Trout" },
    });
    expect(ebayListingText({ listingTitle: "T", listingDescription: " Desc " })).toEqual({
      ok: true,
      text: { title: "T", description: "Desc" },
    });
  });

  test("NEO-535: a title of exactly 80 characters (after trimming) goes as it is", () => {
    const title = `2026 Leaf Metal 1991 Gold Prospects Autographs Prismatic Silver Aiva Arquette /5`;
    expect(title).toHaveLength(80);
    const out = ebayListingText({ listingTitle: `  ${title}  ` });
    expect(out).toEqual({ ok: true, text: { title, description: title } });
  });

  test("NEO-535: a title over 80 is refused, never cut (the print run at its end survives)", () => {
    // Worked example 5 from the plan: 88 characters after every cut, stored flagged.
    const title = "2024 Topps Chrome Update All-Star Game Dual Autographs Gold Refractor Ohtani & Trout /50";
    expect(title.length).toBeGreaterThan(80);
    expect(ebayListingText({ listingTitle: title })).toEqual({ ok: false, reason: "titleTooLong", titleLength: title.length });
    expect(ebayListingText({ listingTitle: `${"t".repeat(80)}1` })).toEqual({ ok: false, reason: "titleTooLong", titleLength: 81 });
    // Surrounding spaces are not counted.
    expect(ebayListingText({ listingTitle: ` ${"t".repeat(80)} ` })).toMatchObject({ ok: true });
  });

  test("NEO-773: the description goes as HTML — escaped, one fact per line as <br>", () => {
    const out = ebayListingText({
      listingTitle: "T",
      listingDescription: `Card of Mays & Mantle.\nPrint run: <100\nNotes:\n"Rare" it's\r\nfine`,
    });
    expect(out).toEqual({
      ok: true,
      text: {
        title: "T",
        description:
          "Card of Mays &amp; Mantle.<br>Print run: &lt;100<br>Notes:<br>&quot;Rare&quot; it&#39;s<br>fine",
      },
    });
    // The title is plain text and goes as it is; the blank-description fallback is HTML like any other.
    expect(ebayListingText({ listingTitle: "Mays & Mantle" })).toEqual({
      ok: true,
      text: { title: "Mays & Mantle", description: "Mays &amp; Mantle" },
    });
  });

  test("NEO-773: the cap is on the escaped text and never cuts an entity or a tag", () => {
    for (const unit of ["&", "<", "\n", '"']) {
      const out = ebayListingText({ listingTitle: "T", listingDescription: `a${unit.repeat(EBAY_DESCRIPTION_MAX)}` });
      const sent = out.ok ? out.text.description : "";
      expect(sent.length).toBeLessThanOrEqual(EBAY_DESCRIPTION_MAX);
      // Whole units only: stripping every complete one leaves nothing behind.
      expect(sent.replace(/&amp;|&lt;|&quot;|<br>/g, "")).toBe("a");
    }
  });

  test("the description is still capped to eBay's limit", () => {
    const out = ebayListingText({ listingTitle: "T", listingDescription: "d".repeat(EBAY_DESCRIPTION_MAX + 10) });
    expect(out.ok && out.text.description).toHaveLength(EBAY_DESCRIPTION_MAX);
  });

  test("contentFingerprint ignores key order and changes with content", () => {
    expect(contentFingerprint({ a: 1, b: [1, 2] })).toBe(contentFingerprint({ b: [1, 2], a: 1 }));
    expect(contentFingerprint({ a: 1 })).not.toBe(contentFingerprint({ a: 2 }));
  });
});

describe("order disposition and status (NEO-415)", () => {
  test.each([
    [{ paymentStatus: "PAID" }, "sale"],
    [{ paymentStatus: "PARTIALLY_REFUNDED" }, "sale"],
    [{ paymentStatus: "FULLY_REFUNDED" }, "cancelled"],
    [{ paymentStatus: "PAID", cancelState: "CANCELED" }, "cancelled"],
    [{ paymentStatus: "PENDING" }, "unknown"],
    [{ paymentStatus: "FAILED" }, "unknown"],
    [{}, "unknown"],
  ] as const)("disposition %j is %s", (facts, expected) => {
    expect(ebayOrderDisposition(facts)).toBe(expected);
  });

  test("a cancellation still being decided is not a cancellation", () => {
    expect(ebayOrderDisposition({ paymentStatus: "PAID", cancelState: "IN_PROGRESS" })).toBe("sale");
  });

  test("status prefers cancel, then refund or unpaid, then fulfillment, then PAID, then PENDING", () => {
    expect(ebayOrderStatus({ cancelState: "CANCELED", paymentStatus: "PAID", fulfillmentStatus: "FULFILLED" })).toBe("CANCELED");
    expect(ebayOrderStatus({ paymentStatus: "FULLY_REFUNDED", fulfillmentStatus: "FULFILLED" })).toBe("FULLY_REFUNDED");
    expect(ebayOrderStatus({ paymentStatus: "PARTIALLY_REFUNDED" })).toBe("PARTIALLY_REFUNDED");
    // NEO-903: only a shipped partial refund gets its own word; the rest are unchanged.
    expect(ebayOrderStatus({ paymentStatus: "PARTIALLY_REFUNDED", fulfillmentStatus: "FULFILLED" })).toBe("PARTIALLY_REFUNDED_FULFILLED");
    expect(ebayOrderStatus({ paymentStatus: "PARTIALLY_REFUNDED", fulfillmentStatus: "IN_PROGRESS" })).toBe("PARTIALLY_REFUNDED");
    expect(ebayOrderStatus({ paymentStatus: "PARTIALLY_REFUNDED", fulfillmentStatus: "NOT_STARTED" })).toBe("PARTIALLY_REFUNDED");
    expect(ebayOrderStatus({ cancelState: "CANCELED", paymentStatus: "PARTIALLY_REFUNDED", fulfillmentStatus: "FULFILLED" })).toBe("CANCELED");
    expect(ebayOrderStatus({ paymentStatus: "FULLY_REFUNDED", fulfillmentStatus: "FULFILLED" })).toBe("FULLY_REFUNDED");
    expect(ebayOrderStatus({ paymentStatus: "PAID", fulfillmentStatus: "IN_PROGRESS" })).toBe("IN_PROGRESS");
    expect(ebayOrderStatus({ paymentStatus: "PAID", fulfillmentStatus: "WEIRD" })).toBe("PAID");
    expect(ebayOrderStatus({})).toBe("PENDING");
  });

  test("every status NB can store is a member of EBAY_ORDER_STATUSES and has a stored disposition", () => {
    const facts = [
      {},
      { paymentStatus: "PAID" },
      { paymentStatus: "PENDING" },
      { paymentStatus: "FAILED" },
      { paymentStatus: "PARTIALLY_REFUNDED" },
      { paymentStatus: "FULLY_REFUNDED" },
      { cancelState: "CANCELED" },
      { paymentStatus: "PAID", fulfillmentStatus: "NOT_STARTED" },
      { paymentStatus: "PAID", fulfillmentStatus: "FULFILLED" },
      { paymentStatus: "PARTIALLY_REFUNDED", fulfillmentStatus: "FULFILLED" },
    ];
    for (const f of facts) {
      const status = ebayOrderStatus(f);
      expect(EBAY_ORDER_STATUSES).toContain(status);
      // Stored disposition must agree with the live one for every payment state.
      if (f.cancelState === "CANCELED" || f.paymentStatus === "FULLY_REFUNDED") {
        expect(ebayStatusDisposition(status)).toBe("cancelled");
      }
    }
  });

  test("ebayStatusDisposition: paid and fulfillment words sell; unknown words wait", () => {
    for (const s of ["PAID", "NOT_STARTED", "IN_PROGRESS", "FULFILLED", "PARTIALLY_REFUNDED", "PARTIALLY_REFUNDED_FULFILLED"]) {
      expect(ebayStatusDisposition(s)).toBe("sale");
    }
    for (const s of ["CANCELED", "FULLY_REFUNDED"]) expect(ebayStatusDisposition(s)).toBe("cancelled");
    for (const s of ["PENDING", "FAILED", "SOMETHING"]) expect(ebayStatusDisposition(s)).toBe("unknown");
  });

  test("final statuses stop re-reads", () => {
    expect(["FULFILLED", "PARTIALLY_REFUNDED_FULFILLED", "CANCELED", "FULLY_REFUNDED"].every(isFinalEbayStatus)).toBe(true);
    expect(["PAID", "PENDING", "IN_PROGRESS", "PARTIALLY_REFUNDED"].some(isFinalEbayStatus)).toBe(false);
  });
});

describe("projectEbayOrder (NEO-415)", () => {
  const order = (over: Record<string, unknown> = {}) => ({
    orderId: "27-12345-67890",
    creationDate: "2026-10-30T15:01:06.541Z",
    lastModifiedDate: "2026-10-31T10:00:00.000Z",
    orderPaymentStatus: "PAID",
    orderFulfillmentStatus: "NOT_STARTED",
    pricingSummary: { priceSubtotal: { value: "30.00" }, deliveryCost: { value: "1.00" }, total: { value: "31.00" } },
    totalMarketplaceFee: { value: "4.00" },
    lineItems: [{ legacyItemId: "123456", sku: "NB2-x-NM", quantity: 2, lineItemCost: { value: "30.00" } }],
    buyer: { username: "secretbuyer" },
    fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: "Hidden Person" } } }],
    ...over,
  });

  test("projects ids, dates, totals and lines with the unit price per copy", () => {
    const p = projectEbayOrder(order());
    expect(p).toMatchObject({
      orderId: "27-12345-67890",
      orderNo: "27-12345-67890",
      orderDate: Date.UTC(2026, 9, 30, 15, 1, 6, 541),
      lastModified: Date.UTC(2026, 9, 31, 10),
      status: "NOT_STARTED",
      disposition: "sale",
      totals: { subtotalCents: 3000, shippingCents: 100, feesCents: 400, totalCents: 3100 },
    });
    expect(p?.lines).toEqual([{ legacyItemId: "123456", sku: "NB2-x-NM", quantity: 2, unitPriceCents: 1500, title: null }]);
  });

  test("NEO-810: counts fulfillmentHrefs and keeps none of the URLs", () => {
    expect(projectEbayOrder(order())?.fulfillmentHrefCount).toBe(0);
    const p = projectEbayOrder(order({ fulfillmentHrefs: ["https://elsewhere.invalid/a", "https://elsewhere.invalid/b", 7, null] }));
    expect(p?.fulfillmentHrefCount).toBe(2);
    expect(JSON.stringify(p)).not.toContain("elsewhere.invalid");
    expect(projectEbayOrder(order({ fulfillmentHrefs: "nope" }))?.fulfillmentHrefCount).toBe(0);
  });

  test("never carries buyer or ship-to data", () => {
    const text = JSON.stringify(projectEbayOrder(order()));
    expect(text).not.toContain("secretbuyer");
    expect(text).not.toContain("Hidden Person");
  });

  test("a cancelled order projects as cancelled", () => {
    const p = projectEbayOrder(order({ cancelStatus: { cancelState: "CANCELED" } }));
    expect(p).toMatchObject({ status: "CANCELED", disposition: "cancelled" });
  });

  test("a refunded order projects as cancelled", () => {
    expect(projectEbayOrder(order({ orderPaymentStatus: "FULLY_REFUNDED" }))?.disposition).toBe("cancelled");
  });

  test("NEO-903: a partly refunded shipped order projects as its own sale status", () => {
    const p = projectEbayOrder(order({ orderPaymentStatus: "PARTIALLY_REFUNDED", orderFulfillmentStatus: "FULFILLED" }));
    expect(p).toMatchObject({ status: "PARTIALLY_REFUNDED_FULFILLED", disposition: "sale" });
  });

  describe("NEO-903: refundedCents", () => {
    const pay = (refunds: unknown) => ({ paymentSummary: { refunds } });
    const refundedOf = (over: Record<string, unknown>) => projectEbayOrder(order(over))?.totals;

    test("none: the field is omitted and the total is untouched", () => {
      expect(refundedOf({})).not.toHaveProperty("refundedCents");
      expect(refundedOf(pay([]))).not.toHaveProperty("refundedCents");
      expect(refundedOf(pay("nope"))).not.toHaveProperty("refundedCents");
    });

    test("an order-level REFUNDED entry counts; eBay's total is not lowered", () => {
      const totals = refundedOf(pay([{ refundId: "r1", refundStatus: "REFUNDED", amount: { value: "0.98" } }]));
      expect(totals).toMatchObject({ refundedCents: 98, totalCents: 3100 });
    });

    test("several REFUNDED entries add up", () => {
      const totals = refundedOf(
        pay([
          { refundId: "r1", refundStatus: "REFUNDED", amount: { value: "0.98" } },
          { refundId: "r2", refundStatus: "REFUNDED", amount: { value: "2.00" } },
        ]),
      );
      expect(totals?.refundedCents).toBe(298);
    });

    test("PENDING and FAILED refunds do not count, and with nothing counted the field is omitted", () => {
      const totals = refundedOf(
        pay([
          { refundId: "r1", refundStatus: "PENDING", amount: { value: "5.00" } },
          { refundId: "r2", refundStatus: "FAILED", amount: { value: "6.00" } },
        ]),
      );
      expect(totals).not.toHaveProperty("refundedCents");
      const mixed = refundedOf(
        pay([
          { refundId: "r1", refundStatus: "PENDING", amount: { value: "5.00" } },
          { refundId: "r2", refundStatus: "REFUNDED", amount: { value: "1.00" } },
        ]),
      );
      expect(mixed?.refundedCents).toBe(100);
    });

    test("a line-only refund counts", () => {
      const totals = refundedOf({
        lineItems: [{ legacyItemId: "1", quantity: 1, lineItemCost: { value: "30.00" }, refunds: [{ refundId: "L1", amount: { value: "0.98" } }] }],
      });
      expect(totals?.refundedCents).toBe(98);
    });

    test("the same refund id at order and line level counts once", () => {
      const totals = refundedOf({
        ...pay([{ refundId: "r1", refundStatus: "REFUNDED", amount: { value: "0.98" } }]),
        lineItems: [{ legacyItemId: "1", quantity: 1, lineItemCost: { value: "30.00" }, refunds: [{ refundId: "r1", amount: { value: "0.98" } }] }],
      });
      expect(totals?.refundedCents).toBe(98);
    });

    test("a line refund with a different id adds to the order-level one", () => {
      const totals = refundedOf({
        ...pay([{ refundId: "r1", refundStatus: "REFUNDED", amount: { value: "0.98" } }]),
        lineItems: [{ legacyItemId: "1", quantity: 1, lineItemCost: { value: "30.00" }, refunds: [{ refundId: "L2", amount: { value: "1.00" } }] }],
      });
      expect(totals?.refundedCents).toBe(198);
    });

    test("a line refund repeating a PENDING order-level id is the same refund and does not count", () => {
      const totals = refundedOf({
        ...pay([{ refundId: "r1", refundStatus: "PENDING", amount: { value: "0.98" } }]),
        lineItems: [{ legacyItemId: "1", quantity: 1, lineItemCost: { value: "30.00" }, refunds: [{ refundId: "r1", amount: { value: "0.98" } }] }],
      });
      expect(totals).not.toHaveProperty("refundedCents");
    });

    test("an entry with an unreadable amount is skipped", () => {
      const totals = refundedOf(pay([{ refundId: "r1", refundStatus: "REFUNDED", amount: { value: "x" } }, { refundStatus: "REFUNDED" }]));
      expect(totals).not.toHaveProperty("refundedCents");
    });
  });

  test("unit price rounds a cost that does not divide evenly", () => {
    const p = projectEbayOrder(order({ lineItems: [{ legacyItemId: "1", quantity: 3, lineItemCost: { value: "10.00" } }] }));
    expect(p?.lines[0].unitPriceCents).toBe(333);
  });

  test("lines with a bad quantity, cost or item id are dropped", () => {
    const p = projectEbayOrder(
      order({
        lineItems: [
          { legacyItemId: "1", quantity: 0, lineItemCost: { value: "1.00" } },
          { legacyItemId: "2", quantity: 1.5, lineItemCost: { value: "1.00" } },
          { legacyItemId: "3", quantity: 1, lineItemCost: { value: "x" } },
          { quantity: 1, lineItemCost: { value: "1.00" } },
          { legacyItemId: "ok", quantity: 1, lineItemCost: { value: "1.00" } },
        ],
      }),
    );
    expect(p?.lines.map((l) => l.legacyItemId)).toEqual(["ok"]);
  });

  test("an order without an id or a readable date is null", () => {
    expect(projectEbayOrder(order({ orderId: undefined }))).toBeNull();
    expect(projectEbayOrder(order({ creationDate: "yesterday" }))).toBeNull();
    expect(projectEbayOrder(null)).toBeNull();
    expect(projectEbayOrder([])).toBeNull();
  });

  test("a missing lastModifiedDate falls back to the creation date", () => {
    const p = projectEbayOrder(order({ lastModifiedDate: undefined }));
    expect(p?.lastModified).toBe(p?.orderDate);
  });

  describe("line titles and unreadable lines (NEO-520)", () => {
    /** A line copied from the shape of a real Fulfillment getOrders `lineItems[]` entry. */
    const realLine = () => ({
      lineItemId: "10064392097327",
      legacyItemId: "110554812345",
      sku: "MY-OWN-SKU-7",
      title: "2024 Topps Chrome #205 Some Player RC Rookie",
      lineItemCost: { value: "4.99", currency: "USD" },
      quantity: 1,
      soldFormat: "FIXED_PRICE",
      listingMarketplaceId: "EBAY_US",
      purchaseMarketplaceId: "EBAY_US",
      lineItemFulfillmentStatus: "NOT_STARTED",
      total: { value: "4.99", currency: "USD" },
      deliveryCost: { shippingCost: { value: "0.00", currency: "USD" } },
      appliedPromotions: [],
      taxes: [],
      properties: { buyerProtection: true },
      lineItemFulfillmentInstructions: { minEstimatedDeliveryDate: "2026-11-14T08:00:00.000Z", shipByDate: "2026-11-13T07:00:00.000Z" },
    });

    test("reads the line's title from a real getOrders line and nothing else of it", () => {
      const p = projectEbayOrder(order({ lineItems: [realLine()] }));
      expect(p?.lines).toEqual([
        { legacyItemId: "110554812345", sku: "MY-OWN-SKU-7", quantity: 1, unitPriceCents: 499, title: "2024 Topps Chrome #205 Some Player RC Rookie" },
      ]);
      expect(p?.unreadableLines).toBe(0);
    });

    test("never carries a buyer key even with a title present", () => {
      const text = JSON.stringify(projectEbayOrder(order({ lineItems: [realLine()] })));
      for (const word of ["secretbuyer", "Hidden Person", "buyer"]) expect(text).not.toContain(word);
    });

    test("trims a title; a missing, blank or non-string title is null", () => {
      const lines = [
        { ...realLine(), legacyItemId: "1", title: "  padded title  " },
        { ...realLine(), legacyItemId: "2", title: undefined },
        { ...realLine(), legacyItemId: "3", title: "   " },
        { ...realLine(), legacyItemId: "4", title: 42 },
      ];
      const p = projectEbayOrder(order({ lineItems: lines }));
      expect(p?.lines.map((l) => l.title)).toEqual(["padded title", null, null, null]);
    });

    test("a title with a control or invisible format character is dropped to null, the line kept", () => {
      const lines = ["bad\u0000title", "bad\ntitle", "zero\u200bwidth"].map((title, i) => ({ ...realLine(), legacyItemId: String(i + 1), title }));
      const p = projectEbayOrder(order({ lineItems: lines }));
      expect(p?.lines.map((l) => l.title)).toEqual([null, null, null]);
      expect(p?.lines).toHaveLength(3);
    });

    test("a title hiding U+034F, U+061C or U+180E is dropped, inside or at either edge", () => {
      for (const ch of ["\u034f", "\u061c", "\u180e"]) {
        for (const title of [`Some${ch} Player`, `${ch}Some Player`, `Some Player${ch}`]) {
          expect(ebayLineTitle(title)).toBeNull();
        }
      }
    });

    test("a title is kept at exactly the bound and dropped, never cut, one past it", () => {
      const atBound = "a".repeat(LISTED_TITLE_MAX);
      const past = "a".repeat(LISTED_TITLE_MAX + 1);
      expect(ebayLineTitle(atBound)).toBe(atBound);
      expect(ebayLineTitle(past)).toBeNull();
      const p = projectEbayOrder(order({ lineItems: [{ ...realLine(), title: past }] }));
      expect(p?.lines[0].title).toBeNull();
    });

    test("counts every line it drops: not an object, no item id, bad quantity, bad cost", () => {
      const p = projectEbayOrder(
        order({
          lineItems: [
            "not a line",
            null,
            { ...realLine(), legacyItemId: undefined },
            { ...realLine(), quantity: 0 },
            { ...realLine(), lineItemCost: { value: "x" } },
            realLine(),
          ],
        }),
      );
      expect(p?.lines).toHaveLength(1);
      expect(p?.unreadableLines).toBe(5);
    });

    test("lines past the per-order cap count as unreadable", () => {
      const lineItems = Array.from({ length: EBAY_ORDER_MAX_LINES + 3 }, (_, i) => ({ ...realLine(), legacyItemId: `i${i}` }));
      const p = projectEbayOrder(order({ lineItems }));
      expect(p?.lines).toHaveLength(EBAY_ORDER_MAX_LINES);
      expect(p?.unreadableLines).toBe(3);
    });

    test("an order with no lineItems array has zero lines and zero unreadable", () => {
      const p = projectEbayOrder(order({ lineItems: undefined }));
      expect(p).toMatchObject({ lines: [], unreadableLines: 0 });
    });
  });

  test("ordersModifiedSinceFilter is eBay's lastmodifieddate range in UTC", () => {
    expect(ordersModifiedSinceFilter(Date.UTC(2026, 0, 2, 3, 4, 5))).toBe("lastmodifieddate:[2026-01-02T03:04:05.000Z..]");
  });
});

describe("ebaySetupMissing (NEO-415)", () => {
  test("null settings lack everything, in page order", () => {
    expect(ebaySetupMissing(null)).toEqual(["location", "shippingUnder20", "shipping20Plus", "payment", "returns"]);
  });

  test("a location without a merchant key still counts as missing", () => {
    expect(
      ebaySetupMissing({
        fulfillmentPolicyUnder20Id: "a",
        fulfillmentPolicy20PlusId: "b",
        paymentPolicyId: "c",
        returnPolicyId: "d",
        location: { postalCode: "1" },
      }),
    ).toEqual(["location"]);
  });

  test("complete settings lack nothing", () => {
    expect(
      ebaySetupMissing({
        fulfillmentPolicyUnder20Id: "a",
        fulfillmentPolicy20PlusId: "b",
        paymentPolicyId: "c",
        returnPolicyId: "d",
        merchantLocationKey: "k",
        location: {},
      }),
    ).toEqual([]);
  });
});

describe("ebayGroundAdvantageService: eBay's Ground Advantage code, read from its metadata (NEO-415)", () => {
  const svc = (code: string, description: string | null, over: Partial<{ carrier: string | null; international: boolean; validForSelling: boolean }> = {}) => ({
    code,
    description,
    carrier: "USPS" as string | null,
    international: false,
    validForSelling: true,
    ...over,
  });

  test("a code that names it wins (separators and case ignored)", () => {
    expect(ebayGroundAdvantageService([svc("USPSPriority", "USPS Priority Mail"), svc("USPSGroundAdvantage", null)])?.code).toBe("USPSGroundAdvantage");
    expect(ebayGroundAdvantageService([svc("US_USPS_Ground_Advantage", null)])?.code).toBe("US_USPS_Ground_Advantage");
  });

  test("no code names it: eBay's name for it decides (the code eBay kept from before the rename)", () => {
    const list = [svc("USPSPriority", "USPS Priority Mail"), svc("USPSParcel", "USPS Ground Advantage"), svc("USPSMedia", "USPS Media Mail")];
    expect(ebayGroundAdvantageService(list)?.code).toBe("USPSParcel");
  });

  test("the name match ignores case, trademark marks and a trailing note", () => {
    expect(ebayGroundAdvantageService([svc("USPSParcel", "USPS Ground Advantage™ (2 to 5 business days)")])?.code).toBe("USPSParcel");
    expect(ebayGroundAdvantageService([svc("USPSParcel", "usps ground advantage")])?.code).toBe("USPSParcel");
  });

  test("an exact name beats a longer one that also says it", () => {
    const list = [svc("USPSGACubic", "USPS Ground Advantage Cubic"), svc("USPSParcel", "USPS Ground Advantage")];
    expect(ebayGroundAdvantageService(list)?.code).toBe("USPSParcel");
  });

  test("only a longer name says it: taken when exactly one does and USPS is the carrier or in the name", () => {
    expect(ebayGroundAdvantageService([svc("X1", "Ground Advantage (USPS)", { carrier: null })])?.code).toBe("X1");
    expect(ebayGroundAdvantageService([svc("X1", "Ground Advantage Economy", { carrier: "USPS" })])?.code).toBe("X1");
    expect(ebayGroundAdvantageService([svc("X1", "Ground Advantage Economy", { carrier: "UPS" })])).toBeNull();
  });

  test("international and not-valid-for-selling services never count", () => {
    expect(ebayGroundAdvantageService([svc("USPSGroundAdvantage", null, { international: true })])).toBeNull();
    expect(ebayGroundAdvantageService([svc("USPSParcel", "USPS Ground Advantage", { validForSelling: false })])).toBeNull();
  });

  test("several codes name it: a USPS-prefixed one is preferred, then eBay's name decides among them", () => {
    expect(ebayGroundAdvantageService([svc("EBAYGroundAdvantage", null), svc("USPSGroundAdvantage", null)])?.code).toBe("USPSGroundAdvantage");
    const two = [svc("USPSGroundAdvantageCubic", "USPS Ground Advantage Cubic"), svc("USPSGroundAdvantage", "USPS Ground Advantage")];
    expect(ebayGroundAdvantageService(two)?.code).toBe("USPSGroundAdvantage");
  });

  test("a tie is never given to the first candidate", () => {
    expect(ebayGroundAdvantageService([svc("A", "USPS Ground Advantage"), svc("B", "USPS Ground Advantage")])).toBeNull();
    expect(ebayGroundAdvantageService([svc("USPSGroundAdvantage1", null), svc("USPSGroundAdvantage2", null)])).toBeNull();
    expect(ebayGroundAdvantageService([svc("A", "USPS Ground Advantage Plus"), svc("B", "USPS Ground Advantage Cubic")])).toBeNull();
  });

  test("nothing that says Ground Advantage: null", () => {
    expect(ebayGroundAdvantageService([svc("USPSPriority", "USPS Priority Mail"), svc("USPSFirstClass", "USPS First Class Mail")])).toBeNull();
    expect(ebayGroundAdvantageService([])).toBeNull();
  });
});

describe("readEbayShippingFulfillments (NEO-810)", () => {
  const f = (over: Record<string, unknown> = {}) => ({
    fulfillmentId: "F1",
    shipmentTrackingNumber: "9400111899223197428490",
    shippingCarrierCode: "USPS",
    shippedDate: "2026-12-10T15:30:00.000Z",
    lineItems: [{ lineItemId: "1", quantity: 1 }],
    ...over,
  });

  test("number, carrier and date; the line items and ids stay out", () => {
    expect(readEbayShippingFulfillments({ fulfillments: [f()], total: 1 })).toEqual([
      { trackingNumber: "9400111899223197428490", carrier: "usps", shippedAt: Date.UTC(2026, 11, 10, 15, 30) },
    ]);
  });

  test("carrier codes are case-folded to usps/ups/fedex/dhl; any other code is other; none is no carrier", () => {
    const read = (code: unknown) => readEbayShippingFulfillments({ fulfillments: [f({ shippingCarrierCode: code })] })?.[0].carrier;
    expect(["usps", "Ups", "FEDEX", "dHl", " ups "].map(read)).toEqual(["usps", "ups", "fedex", "dhl", "ups"]);
    expect(["FEDEX_GROUND", "ONTRAC", "OTHER", "x"].map(read)).toEqual(["other", "other", "other", "other"]);
    expect([undefined, null, "", "  ", 5].map(read)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  test("a missing or unreadable date leaves the date off; a bad number drops the fulfilment", () => {
    expect(readEbayShippingFulfillments({ fulfillments: [f({ shippedDate: undefined })] })?.[0]).toEqual({ trackingNumber: "9400111899223197428490", carrier: "usps" });
    expect(readEbayShippingFulfillments({ fulfillments: [f({ shippedDate: "soon" })] })?.[0]).not.toHaveProperty("shippedAt");
    for (const bad of [undefined, null, "", "1234567", "has space 1234", "x".repeat(41), 123456789, "ABC-12345678"]) {
      expect(readEbayShippingFulfillments({ fulfillments: [f({ shipmentTrackingNumber: bad })] })).toBeUndefined();
    }
  });

  test("anything that is not the documented shape is none, never a throw; none is absent, not an empty list", () => {
    for (const odd of [undefined, null, 5, "x", [], {}, { fulfillments: null }, { fulfillments: {} }, { fulfillments: [] }, { fulfillments: [null, "x", 3] }]) {
      expect(readEbayShippingFulfillments(odd)).toBeUndefined();
    }
  });

  test("at most 5, in order", () => {
    const list = Array.from({ length: 9 }, (_, i) => f({ shipmentTrackingNumber: `TRACK00000${i}` }));
    expect(readEbayShippingFulfillments({ fulfillments: list })?.map((s) => s.trackingNumber)).toEqual(
      ["TRACK000000", "TRACK000001", "TRACK000002", "TRACK000003", "TRACK000004"],
    );
  });
});

describe("a distinct copy's own listing (NEO-979)", () => {
  const copyId = (seed: number) => encodeId(10003, bytes(seed + 40));
  const card = cardId(70) as never;
  let n = 0;
  const copy = (over: Partial<EbayListingCopy> & { id?: number } = {}): EbayListingCopy => {
    n += 1;
    const { id = n, ...rest } = over;
    return {
      copyId: copyId(id) as never,
      homeId: "box" as never,
      cardId: card,
      homeIsBox: true,
      graded: false,
      quantity: 1,
      condition: "Near Mint",
      minPriceCents: 500,
      hasPhotos: true,
      creationTime: 1000 + n,
      ...rest,
    };
  };
  const fold = (copies: EbayListingCopy[], commonPriceCents: number | null = null) =>
    foldEbayTargets({ copies, commonPriceCents });

  test("a copy SKU is NB3 keyed by the copy, parses back, and never reads as a card SKU", () => {
    const sku = buildEbayCopySku(copyId(1), "EX");
    expect(sku).toBe(`NB3-${copyId(1)}-EX`);
    expect(sku.length).toBeLessThanOrEqual(EBAY_SKU_MAX);
    expect(parseEbayCopySku(sku)).toEqual({ copyId: copyId(1), conditionCode: "EX" });
    expect(parseEbaySku(sku)).toBeNull();
    expect(ebaySkuCondition(sku)).toBe("EX");
  });

  test("the shared second key is NB4 and still parses as the card", () => {
    const sku = buildEbaySharedSku(card, "NM");
    expect(sku).toBe(`NB4-${card}-NM`);
    expect(parseEbaySku(sku)).toEqual({ cardId: card, conditionCode: "NM" });
    expect(ebaySkuCondition(sku)).toBe("NM");
  });

  test("a MySlabs-shaped NB3 SKU, a card id that is not an id and a BSC SKU are not copy SKUs", () => {
    expect(parseEbayCopySku(`NB3-0a1b2c3d-${card}-R-A`)).toBeNull();
    expect(parseEbayCopySku(`NB3-${"a".repeat(32)}-NM`)).toBeNull();
    expect(parseEbayCopySku(null)).toBeNull();
    expect(ebaySkuCondition(`NB1-${card}-NM-${card}`)).toBeNull();
    expect(() => buildEbayCopySku("nope", "NM")).toThrow(/not a Convex id/);
  });

  test("each distinct copy is a listing of one with its own price and photos, even when its line holds more", () => {
    const a = copy({ distinct: true, quantity: 3, minPriceCents: 700, serialNumber: "1/1" });
    const b = copy({ distinct: true, minPriceCents: 900, hasPhotos: false, listingLabel: "silver" });
    const { targets } = fold([a, b]);
    expect(targets.map((t) => [t.sku, t.quantity, t.priceCents, t.photoCopyId])).toEqual([
      [`NB3-${a.copyId}-NM`, 1, 700, a.copyId],
      [`NB3-${b.copyId}-NM`, 1, 900, null],
    ]);
    expect(targets[0].copy).toEqual({ copyId: a.copyId, serialNumber: "1/1" });
    expect(targets[1].copy).toEqual({ copyId: b.copyId, listingLabel: "silver" });
  });

  test("an ordinary copy still counts in with its twins beside a distinct one", () => {
    const d = copy({ distinct: true, minPriceCents: 9000 });
    const p1 = copy({ quantity: 2 });
    const p2 = copy({ quantity: 1 });
    const { targets } = fold([d, p1, p2]);
    expect(targets.map((t) => [t.sku, t.quantity, t.priceCents])).toEqual([
      [`NB2-${card}-NM`, 3, 500],
      [`NB3-${d.copyId}-NM`, 1, 9000],
    ]);
    expect(targets[0].copy).toBeUndefined();
  });

  test("distinct listings come out oldest first whatever order the copies arrived in", () => {
    const young = copy({ distinct: true, acquiredOn: "2026-05-01" });
    const old = copy({ distinct: true, acquiredOn: "2021-05-01" });
    expect(fold([young, old]).targets.map((t) => t.copy?.copyId)).toEqual([old.copyId, young.copyId]);
  });

  test("identical copies on one distinct line list one and are reported, per copy", () => {
    const a = copy({ distinct: true, quantity: 2 });
    const b = copy({ distinct: true, quantity: 3 });
    expect(fold([a, b]).holds).toEqual([
      { cardId: card, reason: "sharedTitle", detail: "stackedOneOfOne", conditionCode: "NM", copyId: a.copyId },
      { cardId: card, reason: "sharedTitle", detail: "stackedOneOfOne", conditionCode: "NM", copyId: b.copyId },
    ]);
    const numbered = copy({ distinct: true, quantity: 2, serialNumber: "12/50" });
    expect(fold([numbered]).holds.map((h) => h.detail)).toEqual(["stackedNumbered"]);
    // A serial written on a copy of a 1/1 is still a 1/1's.
    const written = copy({ distinct: true, quantity: 2, serialNumber: "1/1", oneOfOne: true });
    expect(fold([written]).holds.map((h) => h.detail)).toEqual(["stackedOneOfOne"]);
  });

  test("a distinct copy takes the common price as its floor, never under eBay's minimum", () => {
    const d = copy({ distinct: true, minPriceCents: undefined });
    expect(fold([d], 50).targets[0].priceCents).toBe(99);
    expect(fold([d], null).targets[0].priceCents).toBeNull();
  });

  test("a distinct copy with no condition is held, not listed", () => {
    const { targets, holds } = fold([copy({ distinct: true, condition: undefined })]);
    expect(targets).toEqual([]);
    expect(holds).toEqual([{ cardId: card, reason: "noCondition" }]);
  });

  test("a distinct copy outside a listed box never lists", () => {
    expect(fold([copy({ distinct: true, homeIsBox: false })]).targets).toEqual([]);
  });

  describe("handing on the card's existing NB2 listing", () => {
    const cardSku = `NB2-${card}-NM`;
    const link = (over: Partial<EbaySkuLink> = {}): EbaySkuLink => ({ status: "live", copyId: null, images: [], ...over });
    const assign = (
      copies: EbayListingCopy[],
      existing: EbaySkuLink | null,
      photos: Record<string, string[]> = {},
    ) => {
      const { targets } = fold(copies);
      assignEbaySkus({
        targets,
        linkOf: (sku) => (sku === cardSku ? existing : null),
        photoKeysOf: (id) => photos[id] ?? [],
        copies,
      });
      return targets.map((t) => [t.copy?.copyId ?? "shared", t.sku]);
    };

    test("with no listing made yet, every SKU stays as folded", () => {
      const d = copy({ distinct: true });
      const p = copy();
      expect(assign([d, p], null)).toEqual([["shared", cardSku], [d.copyId, `NB3-${d.copyId}-NM`]]);
    });
    test("only distinct copies left on a live listing: the pictured one takes NB2", () => {
      const a = copy({ distinct: true, acquiredOn: "2020-01-01" });
      const b = copy({ distinct: true, acquiredOn: "2026-01-01" });
      expect(assign([a, b], link({ images: [{ photoToken: "key-b" }] }), { [b.copyId]: ["key-b"] })).toEqual([
        [a.copyId, `NB3-${a.copyId}-NM`],
        [b.copyId, cardSku],
      ]);
    });
    test("an ended NB2 listing is not handed on", () => {
      const a = copy({ distinct: true });
      expect(assign([a], link({ status: "ended" }))).toEqual([[a.copyId, `NB3-${a.copyId}-NM`]]);
    });
    test("a draft NB2 listing counts as out: it may be up although NB never recorded the publish", () => {
      const a = copy({ distinct: true });
      expect(assign([a], link({ status: "draft" }))).toEqual([[a.copyId, cardSku]]);
    });
    test("ordinary copies with no photo leave the listing to the distinct copy and move to NB4", () => {
      const a = copy({ distinct: true });
      const p = copy({ hasPhotos: false });
      expect(assign([a, p], link())).toEqual([["shared", `NB4-${card}-NM`], [a.copyId, cardSku]]);
    });
    test("a copy whose own listing is live keeps it, although NB2 names it", () => {
      const a = copy({ distinct: true });
      const { targets } = fold([a]);
      assignEbaySkus({
        targets,
        linkOf: (sku) => (sku === cardSku ? link({ status: "ended", copyId: a.copyId }) : link()),
        photoKeysOf: () => [],
        copies: [a],
      });
      expect(targets.map((t) => t.sku)).toEqual([`NB3-${a.copyId}-NM`]);
    });
    test("an owned NB2 goes back to its owner, and ordinary copies take NB4", () => {
      const a = copy({ distinct: true });
      const p = copy();
      expect(assign([a, p], link({ copyId: a.copyId }))).toEqual([["shared", `NB4-${card}-NM`], [a.copyId, cardSku]]);
    });
    test("ordinary copies keep NB2 while the listing has no owner", () => {
      const a = copy({ distinct: true });
      const p = copy();
      expect(assign([a, p], link())).toEqual([["shared", cardSku], [a.copyId, `NB3-${a.copyId}-NM`]]);
    });
    test("each condition bucket hands on its own listing only", () => {
      const nm = copy({ distinct: true });
      const ex = copy({ distinct: true, condition: "Excellent" });
      expect(assign([nm, ex], link())).toEqual([
        [nm.copyId, cardSku],
        [ex.copyId, `NB3-${ex.copyId}-EX`],
      ]);
    });
  });
});
