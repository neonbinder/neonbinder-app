import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  brandedSetName,
  generateListingTitle,
  generateListingDescription,
  earlierBuildInputs,
  leftOutOfTitle,
  preNeo1099Inputs,
  readsAsGeneratedDescription,
  rookieAsRc,
  titleSurnames,
  titleDescription,
  withoutFirstName,
  type ListingCardInputs,
} from "./generateListing";
import { LISTING_DESCRIPTION_MAX, LISTING_TITLE_MAX } from "./listingLimits";

describe("generateListingTitle", () => {
  test("full base card gets core tokens + RC", () => {
    const title = generateListingTitle({
      cardNumber: "50",
      playerNames: ["Elly De La Cruz"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
      parallelName: "Base",
      isRookie: true,
    });
    // NEO-101 (Jason, 2026-09-02): titles now PACK. `Rookie` is appended as a
    // second spelling behind `RC` — a third of sold rookie listings carry both
    // words, and an unused character is a search term thrown away.
    // NEO-609 (Jason, 2026-11-18): "Base" IS in the full title; it is the
    // first word cut, and nothing here needs a cut.
    expect(title).toBe("2024 Topps Chrome Base Elly De La Cruz #50 RC Rookie");
    expect(title.length).toBeLessThanOrEqual(80);
  });

  test("parallel name included when not Base, as part of the description before the players", () => {
    // NEO-535: the parallel is part of the description, not the optional tail.
    const title = generateListingTitle({
      cardNumber: "50",
      playerNames: ["Elly De La Cruz"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
      parallelName: "Gold Refractor",
      printRun: 50,
    });
    expect(title).toBe(
      "2024 Topps Chrome Gold Refractor Elly De La Cruz #50 /50",
    );
  });

  test("autographed, relic, and short print all append", () => {
    const title = generateListingTitle({
      cardNumber: "1",
      playerNames: ["Mike Trout"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Update",
      autographed: "On Card",
      isRelic: true,
      shortPrint: "SSP",
    });
    expect(title).toContain("AUTO");
    expect(title).toContain("RELIC");
    expect(title).toContain("SSP");
  });

  test("multiple players joined with &", () => {
    const title = generateListingTitle({
      cardNumber: "1",
      playerNames: ["Mike Trout", "Shohei Ohtani"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
    });
    expect(title).toBe("2024 Topps Chrome Mike Trout & Shohei Ohtani #1");
  });

  test("no players still produces a valid title", () => {
    const title = generateListingTitle({
      cardNumber: "1",
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
    });
    expect(title).toBe("2024 Topps Chrome #1");
  });

  test("a description too long for the cap: every cut is made, then STOP — description, surname and /N stay whole", () => {
    // NEO-535 replaced "the card number is never dropped, the prefix is cut to
    // fit" with the opposite: the number is cut (step 20), and description words
    // are never cut, so an over-long description leaves the title over the cap
    // for the operator to fix in the Card titles dialog.
    const a = assessListingTitle({
      cardNumber: "1",
      playerNames: ["A Very Long Player Name Indeed Jones Jr"],
      year: "2024",
      manufacturer: "Topps Chrome Update Series Baseball",
      setName: "Extremely Long Insert Set Name Here",
      parallelName: "Gold Refractor",
      isRookie: true,
      autographed: "On Card",
      isRelic: true,
      shortPrint: "SSP",
      printRun: 25,
    });
    // NEO-711 (2026-12-01): step 13 drops the "Jr" (the generational suffix
    // is not the surname), and the title is still over, so it stays out.
    expect(a.title).toBe(
      "2024 Topps Chrome Update Series Baseball Extremely Long Insert Set Name Here Gold Refractor Very Long Player Name Indeed Jones /25",
    );
    expect(a.fits).toBe(false);
    expect(a.title.length).toBeGreaterThan(LISTING_TITLE_MAX);
    expect(a.firstNameLost).toBe(true);
    expect(a.coreFits).toBe(false);
    // Every cuttable token is out, in "Left out to fit" order.
    expect(a.dropped).toEqual(["#1", "A", "SSP", "RC", "RELIC", "AUTO"]);
  });

  test("setName matching manufacturer is not duplicated (e.g. Topps flagship base product)", () => {
    const title = generateListingTitle({
      cardNumber: "2",
      playerNames: ["Daulton Varsho"],
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps",
    });
    expect(title).toBe("2026 Topps Daulton Varsho #2");
    expect(title).not.toContain("Topps Topps");
  });

  test("setName carrying manufacturer as a prefix word is not duplicated (e.g. Topps Heritage)", () => {
    const title = generateListingTitle({
      cardNumber: "390",
      playerNames: ["Colson Montgomery"],
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps Heritage",
    });
    expect(title).toBe("2026 Topps Heritage Colson Montgomery #390");
    expect(title).not.toContain("Topps Topps");
  });

  test("setName sharing a prefix that is NOT a whole word is left alone", () => {
    const title = generateListingTitle({
      cardNumber: "1",
      year: "2024",
      manufacturer: "Topps",
      setName: "Toppsmania",
    });
    expect(title).toBe("2024 Topps Toppsmania #1");
  });

  test("a player name too long for the cap: only the number and the first word go, never a mid-name cut or an ellipsis", () => {
    // NEO-535 retired the hard cap: a surname is never cut, so the title is
    // returned over the cap (`fits: false`) rather than sliced.
    const a = assessListingTitle({
      cardNumber: "99999",
      playerNames: [
        "An Absurdly Long Player Full Name That Alone Exceeds The Entire Title Budget",
      ],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
    });
    expect(a.title).not.toContain("…");
    expect(a.title).toBe(
      "2024 Topps Chrome Absurdly Long Player Full Name That Alone Exceeds The Entire Title Budget",
    );
    expect(a.fits).toBe(false);
    expect(a.dropped).toEqual(["#99999", "An"]);
  });
});

// ===========================================================================
// NEO-101 — the cap, the new token priority, and the assessment
// ===========================================================================

describe("assessListingTitle (NEO-101)", () => {
  const BASE = {
    cardNumber: "50",
    playerNames: ["Elly De La Cruz"],
    year: "2024",
    manufacturer: "Topps",
    setName: "Chrome",
  };

  test("reports the title, that the core fit, and nothing dropped, for a card that fits easily", () => {
    expect(assessListingTitle({ ...BASE, isRookie: true })).toEqual({
      title: "2024 Topps Chrome Elly De La Cruz #50 RC Rookie",
      fits: true,
      firstNameLost: false,
      tidyUp: false,
      // NEO-711: the assessment also lists the Tidy Up steps still out.
      tidyUpSteps: [],
      coreFits: true,
      dropped: [],
    });
  });

  test("generateListingTitle is exactly assessListingTitle's title", () => {
    const inputs = { ...BASE, isRookie: true, autographed: "On Card" };
    expect(generateListingTitle(inputs)).toBe(assessListingTitle(inputs).title);
  });

  test("cardVariation goes into the title VERBATIM, not parsed (NEO-693: after \"Variation:\", quietly \"VAR:\" when over)", () => {
    // The `;`-separated shape some rows carry is an artefact of how the string
    // was authored, not a schema. Splitting on it would be re-introducing the
    // marketplace vocabulary NEO-189 removed.
    const { title } = assessListingTitle({
      ...BASE,
      cardVariation: "Image Variation; Wearing sunglasses",
    });
    // NEO-1099: a name that says "Variation" takes no label; it is kept as typed.
    expect(title).toBe(
      "2024 Topps Chrome Elly De La Cruz #50 Image Variation; Wearing sunglasses",
    );
    // NEO-693: a labelled line over 80 is read "VAR: <name>" (the quiet step 4).
    expect(
      assessListingTitle({ ...BASE, cardVariation: "Image Picture; Wearing sunglasses" }).title,
    ).toBe("2024 Topps Chrome Elly De La Cruz #50 VAR: Image Picture; Wearing sunglasses");
    // Room for the full word: "Variation: <name>" verbatim.
    expect(
      assessListingTitle({ ...BASE, cardVariation: "Image; Wearing sunglasses" }).title,
    ).toBe("2024 Topps Chrome Elly De La Cruz #50 Variation: Image; Wearing sunglasses");
  });

  test("tokens come out in the NEO-535 layout order", () => {
    // Jason, 2026-11-13: <description> <players> #<num> AUTO RELIC /<N>
    // <variation> RC SP|SSP <teams> Rookie <sport>. The parallel ("Gold") is
    // part of the description, before the players.
    const { title, dropped } = assessListingTitle({
      cardNumber: "1",
      playerNames: ["A Player"],
      year: "2024",
      autographed: "On Card",
      isRelic: true,
      parallelName: "Gold",
      printRun: 25,
      cardVariation: "Action",
      isRookie: true,
      shortPrint: "SSP",
      teamNames: ["Reds"],
      sport: "Baseball",
    });
    // NEO-693: "Variation: Action" would make this 82 characters, so the quiet
    // step 3 reads it "VAR: Action"; nothing is left out.
    expect(title).toBe(
      "2024 Gold A Player #1 AUTO RELIC /25 VAR: Action RC SSP Reds Rookie Baseball",
    );
    expect(dropped).toEqual([]);
    expect(title.length).toBeLessThanOrEqual(LISTING_TITLE_MAX);
  });

  test("a parallelName that IS the cardVariation is not printed twice", () => {
    // Not a contrived case: `deriveCardObservedFeatures` copies a card's
    // `cardVariation` into `features.parallelName` (NEO-189), so both insert
    // call sites hand the generator the same string in two fields. Before the
    // de-dup this titled as "... #300b Image Variation Image Variation".
    const { title, dropped } = assessListingTitle({
      cardNumber: "300b",
      playerNames: ["Julio Rodriguez"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
      parallelName: "Image Variation",
      cardVariation: "Image Variation",
    });
    expect(title).toBe("2024 Topps Chrome Julio Rodriguez #300b Image Variation");
    // A duplicate is not "dropped" — it is right there in the title.
    expect(dropped).toEqual([]);
  });

  test("de-duplication ignores case and surrounding whitespace", () => {
    // A parallel that IS the variation (NEO-189 copy) is said once, as the
    // variation, whatever its casing or padding.
    const { title } = assessListingTitle({
      cardNumber: "1",
      parallelName: "  Gold Refractor ",
      cardVariation: "gold refractor",
    });
    expect(title).toBe("#1 Variation: gold refractor");
    expect(title.toLowerCase().split("gold refractor")).toHaveLength(2);
  });

  test('parallelName "Base" is a token in any casing (NEO-609), said as the row spells it', () => {
    for (const parallelName of ["Base", "base", "  BASE  "]) {
      expect(assessListingTitle({ ...BASE, parallelName }).title).toBe(
        `2024 Topps Chrome ${parallelName.trim()} Elly De La Cruz #50`,
      );
    }
  });

  test("the cut list, not token length, decides what goes: a long parallel name outlasts RC and SP", () => {
    // NEO-535 cuts in a fixed order and the refill puts a cut token back only
    // where it still fits. So a long (never cut) parallel name stays while the
    // number, the first name, SP and RC go, and none of those comes back
    // because none fits. (A variation's name is no longer never-cut, NEO-693:
    // see the next test.)
    const longVariation = "A Preposterously Long Photo Variation Description";
    const a = assessListingTitle({
      ...BASE,
      parallelName: longVariation,
      isRookie: true,
      shortPrint: "SP",
    });
    expect(a.title).toBe(
      "2024 Topps Chrome A Preposterously Long Photo Variation Description De La Cruz",
    );
    expect(a.fits).toBe(true);
    expect(a.firstNameLost).toBe(true);
    expect(a.coreFits).toBe(false);
    expect(a.dropped).toEqual(["#50", "Elly", "SP", "RC"]);
    // Each one left out really would not fit back in.
    for (const token of a.dropped) {
      expect(a.title.length + 1 + token.length).toBeGreaterThan(LISTING_TITLE_MAX);
    }
  });

  test("NEO-693: a long variation name gives way to \"Variation\" before a number, first name, SP or RC goes", () => {
    const longVariation = "A Preposterously Long Photo Variation Description";
    const a = assessListingTitle({
      ...BASE,
      cardVariation: longVariation,
      isRookie: true,
      shortPrint: "SP",
    });
    // Step 3 makes it "VAR: ..." (still over); NEO-746: SP (16) and RC (17)
    // are cut, then the number (20), step 21 makes it "Variation" and that
    // alone fits, and the refill brings SP, RC, the number and "Rookie" back,
    // so the title keeps everything else.
    expect(a.title).toBe("2024 Topps Chrome Elly De La Cruz #50 Variation RC SP Rookie");
    expect(a.fits).toBe(true);
    expect(a.firstNameLost).toBe(false);
    expect(a.tidyUp).toBe(true);
    expect(a.coreFits).toBe(false);
    expect(a.dropped).toEqual([longVariation]);
  });

  test("an over-cap title is never cut mid-word or with an ellipsis: whole words of the source only", () => {
    // NEO-535 retired the word-boundary core cut: nothing of the description
    // or a surname is cut, so every word in the title is a word of the source.
    const a = assessListingTitle({
      cardNumber: "7",
      playerNames: ["Wenceslaus Bartholomew Fitzwilliam-Harrington III"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome Sapphire Edition Refractor Selections",
    });
    expect(a.fits).toBe(false);
    expect(a.title).not.toContain("…");
    // NEO-711 (2026-12-01): step 13 drops the generational suffix "III".
    expect(a.title).toBe(
      "2024 Topps Chrome Sapphire Edition Refractor Selections Bartholomew Fitzwilliam-Harrington",
    );
    const source = new Set(
      "2024 Topps Chrome Sapphire Edition Refractor Selections Wenceslaus Bartholomew Fitzwilliam-Harrington III".split(
        " ",
      ),
    );
    for (const word of a.title.split(" ")) expect(source.has(word)).toBe(true);
  });

  test("a single unbroken name longer than the cap is kept whole, never sliced", () => {
    // NEO-535 retired the hard-slice fallback. A one-word name has no first
    // name to cut, so only the number goes and the title stays over the cap.
    const name = "X".repeat(120);
    const a = assessListingTitle({ cardNumber: "1", playerNames: [name] });
    expect(a.title).toBe(name);
    expect(a.fits).toBe(false);
    expect(a.dropped).toEqual(["#1"]);
  });

  test("astral characters are never split: nothing slices a title, so no orphaned surrogate half", () => {
    const unbroken = "\u{1F600}".repeat(60); // 120 code units, zero spaces
    const { title, fits } = assessListingTitle({ cardNumber: "1", playerNames: [unbroken] });
    expect(fits).toBe(false);
    expect(title).toBe(unbroken);
    for (const ch of title) {
      const cp = ch.codePointAt(0)!;
      expect(cp < 0xd800 || cp > 0xdfff).toBe(true);
    }
    const roundTripped = new TextDecoder().decode(new TextEncoder().encode(title));
    expect(roundTripped).toBe(title);
  });

  test("a multi-player title never strands a ' & ': players are kept whole and the number is what goes", () => {
    const cardNumber = "9".repeat(64);
    const a = assessListingTitle({ cardNumber, playerNames: ["Aaron Judge", "Ohtani"] });
    expect(a.title).toBe("Aaron Judge & Ohtani");
    expect(a.title).not.toMatch(/&\s*$/);
    expect(a.fits).toBe(true);
    expect(a.dropped).toEqual([`#${cardNumber}`]);
  });

  test("degenerate player names made only of '&' terminate and keep the never-blank title", () => {
    // Not a real card; pins that the loop terminates on input with nothing
    // to cut but the number.
    // NEO-535: a name repeated on one card is said once (`distinctNames`),
    // so five "&" players are one, and a 70-digit number still fits beside it.
    const cardNumber = "9".repeat(70);
    const a = assessListingTitle({ cardNumber, playerNames: ["&", "&", "&", "&", "&"] });
    expect(a.title).toBe(`& #${cardNumber}`);
    expect(a.dropped).toEqual([]);
    const long = "9".repeat(80);
    const b = assessListingTitle({ cardNumber: long, playerNames: ["&", "&"] });
    // Over the cap with it: the number is the cut (step 20), never the title.
    expect(b.title).toBe("&");
    expect(b.dropped).toEqual([`#${long}`]);
  });

  test("team names are appended verbatim, in stored order, and never abbreviated", () => {
    // ~50% of sold listings name the team (Jason's two-sample research,
    // 2026-09-02). Verbatim matters: a buyer types the name as it is printed,
    // so "Seattle Mariners" must not become "SEA" or "Mariners".
    const { title, dropped } = assessListingTitle({
      cardNumber: "12",
      playerNames: ["Julio Rodriguez"],
      year: "2024",
      manufacturer: "Topps",
      teamNames: ["Seattle Mariners"],
      sport: "Baseball",
    });
    expect(title).toBe("2024 Topps Julio Rodriguez #12 Seattle Mariners Baseball");
    expect(dropped).toEqual([]);
  });

  test("a multi-team card names every team it fits, in stored order", () => {
    const { title } = assessListingTitle({
      cardNumber: "1",
      year: "2024",
      teamNames: ["Tigres del Licey", "Aguilas Cibaenas"],
    });
    expect(title).toBe("2024 #1 Tigres del Licey Aguilas Cibaenas");
  });

  test('"Rookie" rides behind RC, and only when the card is a rookie', () => {
    const rookie = assessListingTitle({
      cardNumber: "1",
      year: "2024",
      isRookie: true,
    });
    expect(rookie.title).toBe("2024 #1 RC Rookie");
    // Order matters: RC is the token that must survive if only one fits.
    expect(rookie.title.indexOf("RC")).toBeLessThan(rookie.title.indexOf("Rookie"));

    const notRookie = assessListingTitle({ cardNumber: "1", year: "2024" });
    expect(notRookie.title).toBe("2024 #1");
    expect(notRookie.title).not.toContain("Rookie");
  });

  test('a team name that already contains the sport swallows the sport token', () => {
    // "Oregon Ducks baseball" ⊃ "Baseball". Word-level, case-insensitive — and
    // NOT reported as dropped, because the word is right there in the title.
    const { title, dropped } = assessListingTitle({
      cardNumber: "5",
      year: "2024",
      teamNames: ["Oregon Ducks baseball"],
      sport: "Baseball",
    });
    expect(title).toBe("2024 #5 Oregon Ducks baseball");
    expect(dropped).toEqual([]);
  });

  test("a token repeating a word already in the CORE is skipped", () => {
    // The core carries "Topps" via the set name; a parallel that repeats it
    // spends five characters saying nothing new.
    const { title } = assessListingTitle({
      cardNumber: "1",
      year: "2024",
      manufacturer: "Topps",
      setName: "Topps Chrome",
      parallelName: "Topps Chrome",
    });
    expect(title).toBe("2024 Topps Chrome #1");
  });

  test("RC and Rookie are NOT collapsed into each other", () => {
    // Different words, and carrying both is what real sold listings do — the
    // de-dup is word-level, not concept-level, precisely so this survives.
    const { title } = assessListingTitle({ cardNumber: "1", isRookie: true });
    expect(title).toBe("#1 RC Rookie");
  });

  test("the same team listed twice is named once", () => {
    const { title } = assessListingTitle({
      cardNumber: "1",
      year: "2024",
      teamNames: ["Seattle Mariners", "Seattle Mariners"],
    });
    expect(title).toBe("2024 #1 Seattle Mariners");
  });

  test("a typical base card now PACKS toward the cap instead of stopping at ~34", () => {
    // The defect this whole change answers: NB's real titles averaged 34
    // characters against a sold-listing mean of 70, which is half the
    // searchable surface of the listing left blank. A perfectly ordinary base
    // card — year, set, one player, number, parallel, one team, sport — must
    // now land in the band real sellers use.
    const { title, coreFits, dropped } = assessListingTitle({
      cardNumber: "150",
      playerNames: ["Bobby Witt Jr"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
      parallelName: "Refractor",
      teamNames: ["Kansas City Royals"],
      sport: "Baseball",
    });
    expect(coreFits).toBe(true);
    expect(dropped).toEqual([]);
    expect(title).toBe(
      "2024 Topps Chrome Refractor Bobby Witt Jr #150 Kansas City Royals Baseball",
    );
    expect(title.length).toBeGreaterThanOrEqual(60);
    expect(title.length).toBeLessThanOrEqual(LISTING_TITLE_MAX);
  });

  test("no optional tokens present means nothing dropped and nothing invented", () => {
    expect(assessListingTitle({ cardNumber: "9" })).toEqual({
      title: "#9",
      fits: true,
      firstNameLost: false,
      tidyUp: false,
      // NEO-711: the assessment also lists the Tidy Up steps still out.
      tidyUpSteps: [],
      coreFits: true,
      dropped: [],
    });
  });
});

describe("generateListingTitle invariants — fuzz (NEO-101)", () => {
  // A deterministic PRNG, so a failure is reproducible from the seed printed
  // in the assertion message rather than being a Heisenbug in CI.
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const WORDS = [
    "Chrome",
    "Sapphire",
    "Update",
    "Heritage",
    "Refractor",
    "Superfractor",
    "Rodriguez",
    "Fitzwilliam-Harrington",
    "Elly",
    "De",
    "La",
    "Cruz",
    "Extraordinarily",
    "Photographic",
    "Variation",
  ];

  // Every input is drawn here, from one seed in one order, and checked a slice
  // at a time: all of them in one test ran close to the time limit.
  const rand = mulberry32(20260902);
  const pick = <T,>(list: T[]): T => list[Math.floor(rand() * list.length)];
  const words = (n: number) => Array.from({ length: n }, () => pick(WORDS)).join(" ");
  const fuzzed = Array.from({ length: 2000 }, () => {
      // Card numbers stay within real-world shape (BSC/SportLots numbers are a
      // handful of characters; sku.ts already caps its own copy at 10).
      const cardNumber = `${Math.floor(rand() * 100000)}${
        rand() < 0.25 ? pick(["a", "b", "c", "SP"]) : ""
      }`;
      const inputs = {
        cardNumber,
        // Long multi-player lists — a League Leaders / rookie-combo card.
        playerNames:
          rand() < 0.15
            ? undefined
            : Array.from({ length: 1 + Math.floor(rand() * 4) }, () =>
                words(1 + Math.floor(rand() * 4)),
              ),
        year: rand() < 0.1 ? undefined : String(1950 + Math.floor(rand() * 80)),
        manufacturer: rand() < 0.1 ? undefined : words(1 + Math.floor(rand() * 5)),
        // Long set / insert names.
        setName: rand() < 0.1 ? undefined : words(1 + Math.floor(rand() * 8)),
        parallelName: rand() < 0.4 ? "Base" : words(1 + Math.floor(rand() * 5)),
        isRookie: rand() < 0.5,
        isRelic: rand() < 0.3,
        autographed: rand() < 0.3 ? "On Card" : "None",
        shortPrint: pick(["None", "SP", "SSP"]),
        // Huge print runs, including ones that are themselves long strings.
        printRun:
          rand() < 0.5 ? undefined : Math.floor(rand() * 10 ** (1 + Math.floor(rand() * 12))),
        // Long variation strings.
        cardVariation: rand() < 0.5 ? undefined : words(1 + Math.floor(rand() * 10)),
        // NEO-101 fill tokens: several long team names, and a sport that
        // sometimes duplicates a word already inside one of them.
        teamNames:
          rand() < 0.3
            ? undefined
            : Array.from({ length: 1 + Math.floor(rand() * 4) }, () =>
                words(1 + Math.floor(rand() * 4)),
              ),
        sport: rand() < 0.3 ? undefined : pick(WORDS),
        // NEO-335: long insert names in the description, and NEO-535 box
        // text standing in for the whole description (capped at 80).
        insertName: rand() < 0.5 ? undefined : words(1 + Math.floor(rand() * 6)),
        setShortName: rand() < 0.5 ? undefined : words(1 + Math.floor(rand() * 4)).slice(0, 80),
        // NEO-335: the "Parallel" label rides on the parallel role.
        parallelIsRole: rand() < 0.5,
      };

    return inputs;
  });
  const SLICE = 500;

  test.each([0, 500, 1000, 1500])("for any inputs (from %i): fits is the length test, and nothing that is never cut is cut", (from) => {
    for (const inputs of fuzzed.slice(from, from + SLICE)) {
      const { cardNumber } = inputs;
      const a = assessListingTitle(inputs);
      const { title, dropped } = a;
      const context = JSON.stringify(inputs);
      const titleWords = new Set(title.split(" "));

      expect(a.fits, context).toBe(title.length <= LISTING_TITLE_MAX);
      expect(title, context).not.toContain("…");
      expect(title, context).not.toMatch(/\s{2}/);
      expect(title.trim(), context).toBe(title);
      // Never cut: the description (or, when used, the box text verbatim at
      // the start), every player's surname part, and /N.
      if (a.shortNameUsed) {
        expect(title.startsWith(inputs.setShortName!.trim()), context).toBe(true);
      } else {
        // The fuzz vocabulary has no "Rookie", so step 11 never rewrites a word.
        for (const word of titleDescription(inputs).split(" ").filter(Boolean)) {
          expect(titleWords.has(word), `${context} :: description word ${word}`).toBe(true);
        }
      }
      for (const name of inputs.playerNames ?? []) {
        const kept = withoutFirstName(name) ?? name;
        expect(title.includes(kept), `${context} :: surname ${kept}`).toBe(true);
      }
      if (inputs.printRun) {
        expect(titleWords.has(`/${inputs.printRun}`), context).toBe(true);
      }
      // The card number is in the title (with or without its "#"), or it is
      // reported as left out.
      expect(
        titleWords.has(`#${cardNumber}`) || titleWords.has(cardNumber) || dropped.includes(`#${cardNumber}`),
        context,
      ).toBe(true);
      // A token left out of a title that fits really would not have fitted
      // back in: the refill only ever adds characters.
      if (a.fits) {
        for (const token of dropped) {
          const cost = token === `#${cardNumber}` ? cardNumber.length : token.length;
          expect(title.length + 1 + cost, `${context} :: dropped ${token}`).toBeGreaterThan(
            LISTING_TITLE_MAX,
          );
        }
      }
      expect(a.coreFits, context).toBe(!a.tidyUp && !a.shortNameUsed);
      // A first name lost is a Tidy Up cut (step 24), never the other way round.
      if (a.firstNameLost) expect(a.tidyUp, context).toBe(true);
    }
  });
});

describe("generateListingDescription", () => {
  test("full facts compose a multi-sentence description", () => {
    const desc = generateListingDescription({
      cardNumber: "50",
      playerNames: ["Elly De La Cruz"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
      parallelName: "Gold Refractor",
      isRookie: true,
      autographed: "On Card",
      isRelic: true,
      shortPrint: "SSP",
      printRun: 50,
    });
    // NEO-535: every fact, in its long form and the short form collectors
    // type, so collector search on the description finds either.
    expect(desc.split("\n")).toEqual([
      "2024 Topps Chrome Gold Refractor card of Elly De La Cruz, #50.",
      "Parallel: Gold Refractor.",
      "Serial numbered to 50 (/50).",
      "Autographed (AUTO), On Card.",
      "Includes a memorabilia relic piece (RELIC).",
      "Rookie Card (RC).",
      "Super Short Print (SSP).",
    ]);
  });

  test("each fact renders on its own line rather than one run-on paragraph", () => {
    const desc = generateListingDescription({
      cardNumber: "50",
      playerNames: ["Elly De La Cruz"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
      isRookie: true,
      autographed: "On Card",
    });
    expect(desc.split("\n")).toEqual([
      "2024 Topps Chrome card of Elly De La Cruz, #50.",
      "Autographed (AUTO), On Card.",
      "Rookie Card (RC).",
    ]);
  });

  test("base card with no special attributes gets a minimal description", () => {
    const desc = generateListingDescription({
      cardNumber: "1",
      playerNames: ["Mike Trout"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
      parallelName: "Base",
    });
    expect(desc).toBe("2024 Topps Chrome card of Mike Trout, #1.");
  });

  test("no ancestor data at all still produces a sane sentence", () => {
    expect(generateListingDescription({ cardNumber: "1" })).toBe(
      "Card #1.",
    );
    expect(
      generateListingDescription({
        cardNumber: "1",
        playerNames: ["Mike Trout"],
      }),
    ).toBe("Card #1 of Mike Trout.");
  });

  test("setName matching manufacturer is not duplicated (e.g. Topps flagship base product)", () => {
    const desc = generateListingDescription({
      cardNumber: "2",
      playerNames: ["Daulton Varsho"],
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps",
    });
    expect(desc).toBe("2026 Topps card of Daulton Varsho, #2.");
    expect(desc).not.toContain("Topps Topps");
  });

  test("setName carrying manufacturer as a prefix word is not duplicated (e.g. Topps Heritage)", () => {
    const desc = generateListingDescription({
      cardNumber: "390",
      playerNames: ["Colson Montgomery"],
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps Heritage",
    });
    expect(desc).toBe("2026 Topps Heritage card of Colson Montgomery, #390.");
    expect(desc).not.toContain("Topps Topps");
  });

  test("NEO-101: cardVariation gets its own line, verbatim and uncapped", () => {
    const desc = generateListingDescription({
      cardNumber: "300b",
      playerNames: ["Julio Rodriguez"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
      cardVariation: "Image Variation; Wearing sunglasses",
      shortPrint: "SP",
    });
    expect(desc.split("\n")).toEqual([
      "2024 Topps Chrome card of Julio Rodriguez, #300b.",
      "Variation: Image Variation; Wearing sunglasses.",
      "Short Print (SP).",
    ]);
  });

  test("NEO-101: a variation that already ends in a full stop does not get a second one", () => {
    const desc = generateListingDescription({
      cardNumber: "1",
      cardVariation: "Bat on shoulder.",
    });
    expect(desc).toContain("Variation: Bat on shoulder.");
    expect(desc).not.toContain("shoulder..");
  });

  test("NEO-101: a variation far too long for the title still states itself in full here", () => {
    // The description has no cap (eBay takes ~500k of HTML), so unlike the
    // title nothing is dropped — this is where the dropped token goes.
    const variation = "A ".repeat(60) + "Variation";
    const desc = generateListingDescription({ cardNumber: "1", cardVariation: variation });
    expect(desc).toContain(variation);
    // The 129-character variation alone is over the cap. NEO-693: it reads
    // "VAR: ..." (step 3, still over), then "Variation" (step 21: that alone
    // fits), and the name is what the title left out.
    const a = assessListingTitle({ cardNumber: "1", cardVariation: variation });
    expect(a.title).toBe("#1 Variation");
    expect(a.fits).toBe(true);
    expect(a.dropped).toEqual([variation]);
  });

  test("NEO-101: teams get their own line, named in full", () => {
    const desc = generateListingDescription({
      cardNumber: "12",
      playerNames: ["Julio Rodriguez"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
      teamNames: ["Seattle Mariners"],
      isRookie: true,
    });
    expect(desc.split("\n")).toEqual([
      "2024 Topps Chrome card of Julio Rodriguez, #12.",
      "Rookie Card (RC).",
      "Team: Seattle Mariners.",
    ]);
  });

  test("NEO-101: a multi-team card lists every team, uncapped", () => {
    // The description has no cap, so unlike the title nothing here competes
    // for room — a team the title had to drop still states itself in full.
    const desc = generateListingDescription({
      cardNumber: "1",
      teamNames: ["Tigres del Licey", "Aguilas Cibaenas", "Estrellas Orientales"],
    });
    expect(desc).toContain(
      "Team: Tigres del Licey, Aguilas Cibaenas, Estrellas Orientales.",
    );
  });

  test("NEO-101: no teams means no Team line at all", () => {
    const desc = generateListingDescription({ cardNumber: "1", teamNames: [] });
    expect(desc).not.toContain("Team:");
  });

  test("autographed None does not add an autograph sentence", () => {
    const desc = generateListingDescription({
      cardNumber: "1",
      autographed: "None",
    });
    expect(desc).not.toContain("Autographed");
  });
});

// ===========================================================================
// NEO-272 — a set whose brand NB has not identified
// ===========================================================================

/**
 * `syncSetsAcrossManufacturers` files a BSC set under the marketplace's
 * all-brands FILTER OPTION — "show all cards from all brands", carried on the
 * brand axis as a `manufacturer` row — whenever the set name prefix-matches no
 * real brand. That row names no brand, so its name says nothing about the card
 * and must never reach a listing. It is identified by
 * `manufacturerBrandUnknown`, an NB ROLE resolved from the ancestor row's
 * `metadata.isBrandUnknown`, NEVER by comparing the name.
 *
 * The name comparison is the thing this ticket removes: the name is a
 * marketplace filter label NB does not own, so keying on it would be NB
 * behaviour driven by a marketplace value (product invariant 4) — and it would
 * miss a renamed row besides.
 *
 * The fixture below deliberately KEEPS the name in `manufacturer` while
 * setting the flag. A generator that passed these tests by ignoring the flag
 * and matching the string would be caught by
 * `an unflagged manufacturer named "All Brands" is still a brand`.
 */
describe("a set whose brand NB has not identified (NEO-272)", () => {
  const BUCKET = {
    cardNumber: "12",
    playerNames: ["Chris Grassie"],
    year: "1995",
    manufacturer: "All Brands",
    setName: "Roanoke Express ECHL",
  };

  test("a flagged manufacturer is omitted from the title entirely", () => {
    const title = generateListingTitle({
      ...BUCKET,
      manufacturerBrandUnknown: true,
    });
    expect(title).toBe("1995 Roanoke Express ECHL Chris Grassie #12");
    expect(title).not.toContain("All Brands");
  });

  test("omitting it leaves no dangling separator and no double space", () => {
    // The failure this guards is an empty token surviving the join — a title
    // reading "1995  Roanoke ..." or "1995 - Roanoke ...". The generator never
    // produces a manufacturer token at all for a flagged row, which is what
    // makes `filter(Boolean).join(" ")` a complete answer.
    const title = generateListingTitle({
      ...BUCKET,
      manufacturerBrandUnknown: true,
    });
    expect(title).not.toMatch(/\s{2}/);
    expect(title.trim()).toBe(title);
    // Same check with every other core part absent, so nothing else is
    // covering for the missing token.
    const bare = generateListingTitle({
      cardNumber: "12",
      manufacturer: "All Brands",
      manufacturerBrandUnknown: true,
      setName: "Roanoke Express ECHL",
    });
    expect(bare).toBe("Roanoke Express ECHL #12");
    expect(bare).not.toMatch(/\s{2}/);
  });

  test('an unflagged manufacturer named "All Brands" is still a brand', () => {
    // The regression guard, and the reason the flag is read instead of the
    // name. A row that carries no brand-unknown role is an ordinary
    // manufacturer whatever it happens to be called.
    const title = generateListingTitle(BUCKET);
    expect(title).toBe("1995 All Brands Roanoke Express ECHL Chris Grassie #12");
    // …and an explicit `false` reads the same as absent.
    expect(
      generateListingTitle({ ...BUCKET, manufacturerBrandUnknown: false }),
    ).toBe(title);
  });

  test("the freed characters are genuinely available to the title", () => {
    // "All Brands" plus its separator is 11 characters. With it, the title is
    // 84 characters and loses the card number (step 20); without it the
    // same card fits whole, number included. The characters it reclaimed were
    // spent on a word that told a buyer nothing.
    // NEO-693: a parallel's name stands in for the 29 characters, because a
    // variation's name is cut (steps 3, 16, 22) and would change the title.
    const parallelName = "Image Variation Sunglasses On";
    expect(parallelName).toHaveLength(29);

    const withBucket = assessListingTitle({ ...BUCKET, parallelName });
    expect(withBucket.dropped).toEqual(["#12"]);
    expect(withBucket.title).toBe(
      "1995 All Brands Roanoke Express ECHL Image Variation Sunglasses On Chris Grassie",
    );

    const withoutBucket = assessListingTitle({
      ...BUCKET,
      parallelName,
      manufacturerBrandUnknown: true,
    });
    expect(withoutBucket.dropped).toEqual([]);
    expect(withoutBucket.title).toBe(
      "1995 Roanoke Express ECHL Image Variation Sunglasses On Chris Grassie #12",
    );
    expect(withoutBucket.title.length).toBeLessThanOrEqual(LISTING_TITLE_MAX);
    expect(withoutBucket.coreFits).toBe(true);
  });

  test("the description omits it too — one helper serves both", () => {
    const desc = generateListingDescription({
      ...BUCKET,
      manufacturerBrandUnknown: true,
      isRookie: true,
    });
    expect(desc.split("\n")).toEqual([
      "1995 Roanoke Express ECHL card of Chris Grassie, #12.",
      "Rookie Card (RC).",
    ]);
    expect(desc).not.toContain("All Brands");
    // Unflagged, the same inputs still name it.
    expect(generateListingDescription({ ...BUCKET, isRookie: true })).toContain(
      "1995 All Brands Roanoke Express ECHL card of Chris Grassie, #12.",
    );
  });

  test("a setName starting with the flagged manufacturer keeps the setName whole", () => {
    // The `startsWithWord` collapse branch needs a truthy manufacturer, so a
    // flagged row never reaches it. The result has to be the same either way:
    // the set name is a display value in its own right and is emitted verbatim,
    // never stripped of a prefix that happens to match the dropped row's name.
    const flagged = generateListingTitle({
      cardNumber: "7",
      year: "1995",
      manufacturer: "All Brands",
      manufacturerBrandUnknown: true,
      setName: "All Brands Showcase",
      playerNames: ["Chris Grassie"],
    });
    expect(flagged).toBe("1995 All Brands Showcase Chris Grassie #7");
    expect(flagged).not.toMatch(/\s{2}/);
    // Unflagged, the collapse still does its job: the word is not doubled.
    const unflagged = generateListingTitle({
      cardNumber: "7",
      year: "1995",
      manufacturer: "All Brands",
      setName: "All Brands Showcase",
      playerNames: ["Chris Grassie"],
    });
    expect(unflagged).toBe("1995 All Brands Showcase Chris Grassie #7");
  });

  test("a flagged manufacturer with no setName leaves only year, players and number", () => {
    const title = generateListingTitle({
      cardNumber: "3",
      year: "1995",
      manufacturer: "All Brands",
      manufacturerBrandUnknown: true,
      playerNames: ["Chris Grassie"],
    });
    expect(title).toBe("1995 Chris Grassie #3");
    expect(title).not.toMatch(/\s{2}/);
  });
});

describe("NEO-335 — the insert's name is set identity", () => {
  const score: ListingCardInputs = {
    cardNumber: "5",
    year: "1996",
    manufacturer: "Score",
    setName: "Score",
    playerNames: ["Ken Griffey Jr."],
  };

  test("joins the core after the set name and before the players", () => {
    expect(generateListingTitle({ ...score, insertName: "Dugout Collection" })).toBe(
      "1996 Score Dugout Collection Insert Ken Griffey Jr. #5",
    );
  });

  test("no insert name: the title is exactly what it was", () => {
    expect(generateListingTitle(score)).toBe("1996 Score Ken Griffey Jr. #5");
  });

  test("an insert named after its set collapses into it, like a set named after its maker", () => {
    expect(
      generateListingTitle({
        ...score,
        manufacturer: "Topps",
        setName: "Topps Chrome",
        insertName: "Topps Chrome Refractor",
      }),
    ).toBe("1996 Topps Chrome Refractor Insert Ken Griffey Jr. #5");
    expect(
      generateListingTitle({
        ...score,
        manufacturer: "Upper Deck",
        setName: "Collector's Choice",
        insertName: "Collector's Choice Silver Signature",
      }),
    ).toBe("1996 Upper Deck Collector's Choice Silver Signature Insert Ken Griffey Jr. #5");
  });

  // NEO-1099 (ruling 12): printed when it fits without costing anything else.
  test("an insert whose every word the set already says is printed when it fits", () => {
    expect(
      generateListingTitle({ ...score, manufacturer: "Topps", setName: "Topps Chrome", insertName: "Chrome" }),
    ).toBe("1996 Topps Chrome Chrome Insert Ken Griffey Jr. #5");
  });

  test("never cut: a long insert stays whole and the title STOPs over the cap (flagged)", () => {
    const a = assessListingTitle({
      ...score,
      insertName: "Extraordinarily Photographic Superfractor Heritage Refractor Update",
      playerNames: ["Fitzwilliam-Harrington Rodriguez"],
    });
    expect(a.title).toBe(
      "1996 Score Extraordinarily Photographic Superfractor Heritage Refractor Update Rodriguez",
    );
    expect(a.fits).toBe(false);
    expect(a.coreFits).toBe(false);
    // The "Insert" label, the number and the first name went; none is a
    // description word.
    expect(a.dropped).toEqual(["#5", "Fitzwilliam-Harrington"]);
  });

  test("the description names the insert too, in full, and ignores the box", () => {
    expect(
      generateListingDescription({ ...score, insertName: "Dugout Collection", setShortName: "Score DC" }),
    ).toBe("1996 Score Dugout Collection card of Ken Griffey Jr., #5.\nInsert: Dugout Collection.");
  });
});

describe("NEO-535 — the box (\"Set name in titles\") replaces the whole description, only when needed", () => {
  // 1990 Upper Deck Collector's Choice, Hologram insert, a card whose
  // builder title is over the cap after every cut.
  const long: ListingCardInputs = {
    cardNumber: "H12",
    year: "1990",
    manufacturer: "Upper Deck",
    setName: "Upper Deck Collector's Choice",
    insertName: "Hologram Heroes Extraordinarily Photographic",
    playerNames: ["Fitzwilliam-Harrington Rodriguez"],
    setShortName: "1990 Upper Deck Hologram",
  };
  // Fits once the number and Elly's first name go; the box keeps both.
  const losesFirstName: ListingCardInputs = {
    cardNumber: "1",
    year: "2024",
    manufacturer: "Topps",
    setName: "Topps Chrome Sapphire",
    insertName: "Debut Patch Autographs",
    playerNames: ["Elly De La Cruz"],
    autographed: "On Card",
    isRelic: true,
    isRookie: true,
    printRun: 99,
    // NEO-693: a variation's name is cut (step 26) before a first name, so
    // the 15 characters this fixture spends are a parallel level's, never cut.
    parallelName: "Image Variation",
    setShortName: "Topps Debut",
  };
  // Fits with full names, but a real token (the team) is still left out.
  // NEO-711: with "Rookie Debut Patch Autographs" trims 1 and 6 ("#",
  // "Autographs" -> "Autograph") now make the builder's title fit with the
  // team in, so the insert carries an "II" the trims cannot take back.
  const dropsTeamOnly: ListingCardInputs = {
    cardNumber: "RD-12",
    year: "2024",
    manufacturer: "Topps",
    setName: "Topps Chrome",
    insertName: "Rookie Debut Patch Autographs II",
    playerNames: ["Elly De La Cruz"],
    autographed: "On Card",
    isRookie: true,
    teamNames: ["Cincinnati Reds"],
    setShortName: "Topps RDPA",
  };

  test("the fixtures are what they claim", () => {
    const noBox = (i: ListingCardInputs) => assessListingTitle({ ...i, setShortName: undefined });
    expect(noBox(long).fits).toBe(false);
    expect(noBox(losesFirstName).fits).toBe(true);
    expect(noBox(losesFirstName).firstNameLost).toBe(true);
    expect(noBox(losesFirstName).dropped).toEqual(["#1", "Elly", "RC", "RELIC"]);
    expect(noBox(dropsTeamOnly).firstNameLost).toBe(false);
    expect(noBox(dropsTeamOnly).dropped).toEqual(["Cincinnati Reds"]);
  });

  test("(a) a title over the cap after every cut is built from the box, verbatim", () => {
    expect(assessListingTitle(long)).toEqual({
      title: "1990 Upper Deck Hologram Fitzwilliam-Harrington Rodriguez #H12",
      fits: true,
      firstNameLost: false,
      dropped: [],
      shortNameUsed: true,
      tidyUp: false,
      // NEO-711: the assessment also lists the Tidy Up steps still out.
      tidyUpSteps: [],
      coreFits: false,
    });
  });

  test("(b) a title that lost a first name is built from the box when the box keeps it", () => {
    const a = assessListingTitle(losesFirstName);
    expect(a.shortNameUsed).toBe(true);
    expect(a.title).toBe("Topps Debut Elly De La Cruz #1 AUTO RELIC /99 RC Rookie");
    expect(a.firstNameLost).toBe(false);
    // Born flagged, so the card is on the Card titles step.
    expect(a.coreFits).toBe(false);
  });

  test("NEO-618: a title that fits but left a real token out (the team) is built from the box when the box fits", () => {
    const a = assessListingTitle(dropsTeamOnly);
    // NEO-609: a whole team cut (step 19) is a Tidy Up cut; NEO-618: so the
    // box applies, here with room for the team the builder had to drop.
    expect(a.shortNameUsed).toBe(true);
    expect(a.title).toBe("Topps RDPA Elly De La Cruz #RD-12 AUTO RC Cincinnati Reds Rookie");
    expect(a.tidyUp).toBe(false);
    // Built from the box: still born flagged, so the card is on the Card titles step.
    expect(a.coreFits).toBe(false);
  });

  test("a title that fits with nothing Tidy Up cut ignores the box", () => {
    const fits: ListingCardInputs = {
      cardNumber: "5",
      year: "1996",
      manufacturer: "Score",
      setName: "Score",
      playerNames: ["Ken Griffey Jr."],
      setShortName: "Score 96",
    };
    const a = assessListingTitle(fits);
    expect(a.shortNameUsed).toBeUndefined();
    expect(a.tidyUp).toBe(false);
    expect(a.coreFits).toBe(true);
    expect(a.title).toBe("1996 Score Ken Griffey Jr. #5");
  });

  test("nothing is prepended to the box: not the year, not the maker", () => {
    const a = assessListingTitle({ ...long, setShortName: "CC Hologram" });
    expect(a.title).toBe("CC Hologram Fitzwilliam-Harrington Rodriguez #H12");
  });

  test("a brand NB has not identified is never put back by the box", () => {
    const a = assessListingTitle({
      ...long,
      manufacturer: "All Brands",
      manufacturerBrandUnknown: true,
      setShortName: "CC Hologram",
    });
    expect(a.title).toBe("CC Hologram Fitzwilliam-Harrington Rodriguez #H12");
    expect(a.title).not.toContain("All Brands");
  });

  test("a blank short name is no short name", () => {
    expect(assessListingTitle({ ...long, setShortName: "   " })).toEqual(
      assessListingTitle({ ...long, setShortName: undefined }),
    );
  });
});

describe("NEO-335 — the \"Insert\" and \"Parallel\" labels (steps 7 and 8)", () => {
  const score: ListingCardInputs = {
    cardNumber: "5",
    year: "1996",
    manufacturer: "Score",
    setName: "Score",
    playerNames: ["Ken Griffey Jr."],
  };
  const both: ListingCardInputs = {
    ...score,
    insertName: "Dugout Collection",
    parallelName: "Gold",
    parallelIsRole: true,
  };

  test("each label follows the name it labels, inside the description", () => {
    expect(assessListingTitle(both)).toEqual({
      title: "1996 Score Dugout Collection Insert Gold Parallel Ken Griffey Jr. #5",
      fits: true,
      firstNameLost: false,
      tidyUp: false,
      // NEO-711: the assessment also lists the Tidy Up steps still out.
      tidyUpSteps: [],
      coreFits: true,
      dropped: [],
    });
    expect(generateListingTitle({ ...score, insertName: "Dugout Collection" })).toBe(
      "1996 Score Dugout Collection Insert Ken Griffey Jr. #5",
    );
    expect(generateListingTitle({ ...score, parallelName: "Gold", parallelIsRole: true })).toBe(
      "1996 Score Gold Parallel Ken Griffey Jr. #5",
    );
  });

  test("\"Parallel\" only on the parallel ROLE, never on a parallel name alone", () => {
    // A base card whose features name a parallel (or a copied variation)
    // carries no role: no label.
    expect(generateListingTitle({ ...score, parallelName: "Gold" })).toBe(
      "1996 Score Gold Ken Griffey Jr. #5",
    );
    expect(
      generateListingTitle({ ...score, parallelName: "Gold", parallelIsRole: false }),
    ).toBe("1996 Score Gold Ken Griffey Jr. #5");
    // A "Base" parallel name is no parallel: it is the Base word (NEO-609:
    // said in the full title, cut first), and it is never labelled "Parallel".
    expect(generateListingTitle({ ...score, parallelName: "Base", parallelIsRole: true })).toBe(
      "1996 Score Base Ken Griffey Jr. #5",
    );
  });

  test("a name that already ends with the word is not labelled twice", () => {
    expect(generateListingTitle({ ...score, insertName: "Gold Insert" })).toBe(
      "1996 Score Gold Insert Ken Griffey Jr. #5",
    );
    expect(generateListingTitle({ ...score, insertName: "Hot Inserts" })).toBe(
      "1996 Score Hot Inserts Ken Griffey Jr. #5",
    );
    expect(
      generateListingTitle({ ...score, parallelName: "Prizm Parallel", parallelIsRole: true }),
    ).toBe("1996 Score Prizm Parallel Ken Griffey Jr. #5");
    // A word that merely ends in the letters is not the word.
    expect(generateListingTitle({ ...score, insertName: "Reinsert" })).toBe(
      "1996 Score Reinsert Insert Ken Griffey Jr. #5",
    );
  });

  test("a parallel token that is really the card's variation is not called a parallel", () => {
    expect(
      generateListingTitle({
        ...score,
        parallelName: "Image Variation",
        cardVariation: "Image Variation",
        parallelIsRole: true,
      }),
    ).toBe("1996 Score Ken Griffey Jr. #5 Image Variation");
  });

  // NEO-711 (2026-12-01) — was "the trims come before Insert: the team and
  // both labels keep their room": with "Jr" a trim they fit; now "Jr" is step
  // 13, after the labels, so "Insert" goes.
  test("the trims come before \"Insert\" and do not fit: \"Insert\" goes, \"Parallel\" and the team stay, and no label is ever reported", () => {
    const a = assessListingTitle({ ...both, teamNames: ["Seattle Mariners"] });
    // Before step 7 ("Insert") the trims are tried: "#" (1) and the periods
    // (2) free 2, not enough, so "Insert" goes and the title fits.
    expect(a.title).toBe(
      "1996 Score Dugout Collection Gold Parallel Ken Griffey Jr. #5 Seattle Mariners",
    );
    expect(a.dropped).toEqual([]);
  });

  test("\"Parallel\" is the second: both labels go before a team does", () => {
    const a = assessListingTitle({ ...both, teamNames: ["Seattle Mariners Clubhouse"] });
    // NEO-711 (2026-12-01): the trims ("#", periods) free 2, not enough; "Insert"
    // (step 7) and then "Parallel" (step 8) go, before step 13 would take the
    // "Jr". (With "Jr" a trim, "Parallel" stayed.)
    expect(a.title).toBe("1996 Score Dugout Collection Gold Ken Griffey Jr. #5 Seattle Mariners Clubhouse");
    expect(a.dropped).toEqual([]);
  });

  test("a label does not come back when it would need a trim (NEO-1099, ruling 13)", () => {
    // One word shorter than the case above: "Insert" would fit with the "#"
    // off (NEO-713 put it back so), and filler never costs that.
    const a = assessListingTitle({ ...both, teamNames: ["Seattle Mariners Club"] });
    expect(a.title).toBe("1996 Score Dugout Collection Gold Ken Griffey Jr. #5 Seattle Mariners Club");
    expect(a.dropped).toEqual([]);
  });

  test("the labels go before the sport", () => {
    const a = assessListingTitle({ ...both, teamNames: ["Seattle Mariners"], sport: "Baseball" });
    expect(a.title).toBe(
      "1996 Score Dugout Collection Gold Ken Griffey Jr. #5 Seattle Mariners Baseball",
    );
    expect(a.dropped).toEqual([]);
  });

  test("no labels beside the box: the box is the operator's text, used as typed", () => {
    const a = assessListingTitle({
      ...both,
      insertName: "Extraordinarily Photographic Superfractor Heritage Refractor Update",
      playerNames: ["Fitzwilliam-Harrington Rodriguez"],
      setShortName: "1996 Score EPS",
    });
    expect(a.shortNameUsed).toBe(true);
    expect(a.title).toBe("1996 Score EPS Fitzwilliam-Harrington Rodriguez #5");
  });

  test("losing only the labels never switches to the box", () => {
    const a = assessListingTitle({
      ...both,
      teamNames: ["Seattle Mariners Club"],
      setShortName: "Score DC",
    });
    expect(a.dropped).toEqual([]);
    expect(a.shortNameUsed).toBeUndefined();
    expect(a.title).toContain("Dugout Collection");
  });

  test("the description carries no labels", () => {
    expect(generateListingDescription(both)).toBe(
      "1996 Score Dugout Collection Gold card of Ken Griffey Jr., #5.\nInsert: Dugout Collection.\nParallel: Gold.",
    );
  });

  test("a base card's title is byte-identical: no role, no label", () => {
    expect(
      generateListingTitle({
        cardNumber: "50",
        playerNames: ["Elly De La Cruz"],
        year: "2024",
        manufacturer: "Topps",
        setName: "Chrome",
        parallelName: "Base",
        isRookie: true,
        teamNames: ["Cincinnati Reds"],
        sport: "Baseball",
      }),
    ).toBe("2024 Topps Chrome Base Elly De La Cruz #50 RC Cincinnati Reds Rookie Baseball");
  });
});

describe("NEO-535 — \"Rookie\" → \"RC\" in an insert's name is step 11", () => {
  const debut: ListingCardInputs = {
    cardNumber: "RD-12",
    year: "2024",
    manufacturer: "Topps",
    setName: "Topps Chrome",
    insertName: "Rookie Debut Patch Autographs",
    playerNames: ["Elly De La Cruz"],
    autographed: "On Card",
    isRookie: true,
  };

  test("the old builder's exact replacement: first occurrence, case-sensitive, no word boundary", () => {
    expect(rookieAsRc("Rookie Debut")).toBe("RC Debut");
    expect(rookieAsRc("Rookie Rookie")).toBe("RC Rookie");
    expect(rookieAsRc("Rookies Club")).toBe("RCs Club");
    expect(rookieAsRc("rookie debut")).toBe("rookie debut");
    expect(rookieAsRc("Future Stars")).toBe("Future Stars");
  });

  test("a title that fits once the repeats and labels go keeps the printed name", () => {
    // AUTO is a repeat of "Autographs" (step 4) and goes first; RC repeats
    // "Rookie" and is not needed out. Step 11 is never reached.
    expect(assessListingTitle(debut).title).toBe(
      "2024 Topps Chrome Rookie Debut Patch Autographs Insert Elly De La Cruz #RD-12 RC",
    );
    expect(
      assessListingTitle({ ...debut, isRelic: true, printRun: 99 }).title,
    ).toBe("2024 Topps Chrome Rookie Debut Patch Autographs Elly De La Cruz #RD-12 RELIC /99");
  });

  test("not tried until the whole team has gone, so the printed name stays beside it", () => {
    // NEO-1099 (NEO-1042): "Rookie" -> "RC" is step 17, after the whole team
    // (16). The team going leaves room, and "Rookie" is never swapped.
    const a = assessListingTitle({ ...debut, teamNames: ["Cincinnati Reds"] });
    expect(a.title).toBe(
      "2024 Topps Chrome Rookie Debut Patch Autographs Insert Elly De La Cruz #RD-12",
    );
    expect(a.dropped).toEqual(["Cincinnati Reds"]);
  });

  test("kept on a title still over the cap: four characters back, and never reported", () => {
    const a = assessListingTitle({
      ...debut,
      insertName: "Rookie Debut Patch Autographs Sapphire Platinum Anniversary Edition",
    });
    expect(a.fits).toBe(false);
    expect(a.title).toBe(
      "2024 Topps Chrome RC Debut Patch Autographs Sapphire Platinum Anniversary Edition De La Cruz",
    );
    expect(a.dropped).toEqual(["#RD-12", "Elly"]);
  });

  test("kept when the variation still has to come down", () => {
    const a = assessListingTitle({
      ...debut,
      isRelic: true,
      printRun: 99,
      cardVariation: "Gold Glove",
    });
    // NEO-693: the variation reads "VAR: Gold Glove" (step 3). NEO-711: after
    // the number (step 20), "VAR: Gold Glove" -> "Variation" (step 21) alone
    // fits, and it now comes before RELIC (step 25), so RELIC stays and the
    // name goes. It was "... Elly De La Cruz /99 VAR: Gold Glove" with RELIC
    // left out.
    expect(a.title).toBe(
      "2024 Topps Chrome RC Debut Patch Autographs Elly De La Cruz RELIC /99 Variation",
    );
    expect(a.dropped).toEqual(["#RD-12", "Gold Glove"]);
  });

  test("never touches a name without \"Rookie\", nor the description", () => {
    const fresh = assessListingTitle({
      ...debut,
      insertName: "Freshman Debut Patch Autographs",
      isRelic: true,
      printRun: 99,
    });
    // NEO-1099: the number (18) goes before the RC chip (20); the name is whole
    // (there is no "Rookie" in it to swap for "RC").
    expect(fresh.title).toBe(
      "2024 Topps Chrome Freshman Debut Patch Autographs Elly De La Cruz RELIC /99 RC",
    );
    expect(generateListingDescription({ ...debut, isRelic: true, printRun: 99 })).toContain(
      "Rookie Debut Patch Autographs",
    );
  });
});

describe("brandedSetName (NEO-464) — the set as its cards' titles name it", () => {
  test("puts the brand before a set name that does not start with it", () => {
    expect(brandedSetName({ manufacturer: "Topps", setName: "Finest" })).toBe("Topps Finest");
  });

  test("keeps a set name that already leads with its brand, as a whole word", () => {
    expect(brandedSetName({ manufacturer: "Topps", setName: "Topps Chrome" })).toBe("Topps Chrome");
    expect(brandedSetName({ manufacturer: "Score", setName: "Score" })).toBe("Score");
    expect(brandedSetName({ manufacturer: "Pro", setName: "Pro Set" })).toBe("Pro Set");
    expect(brandedSetName({ manufacturer: "Pro", setName: "Prospects" })).toBe("Pro Prospects");
  });

  test("names the set alone when NB has no brand, or has not identified it", () => {
    expect(brandedSetName({ manufacturer: "", setName: "Finest" })).toBe("Finest");
    expect(brandedSetName({ setName: "Finest" })).toBe("Finest");
    expect(brandedSetName({ manufacturer: "Any Brand", manufacturerBrandUnknown: true, setName: "Finest" })).toBe("Finest");
  });

  test("is the words the title puts after the year", () => {
    const title = generateListingTitle({
      cardNumber: "1",
      year: "1993",
      manufacturer: "Topps",
      setName: "Finest",
      parallelName: "Base",
    });
    expect(title.startsWith(`1993 ${brandedSetName({ manufacturer: "Topps", setName: "Finest" })} `)).toBe(true);
  });
});

describe("NEO-535 leftOutOfTitle: a team the title already names is not left out", () => {
  const card = (teamNames: string[], sport = "Baseball"): ListingCardInputs => ({
    cardNumber: "17",
    playerNames: ["Shohei Ohtani"],
    year: "2024",
    manufacturer: "Topps",
    setName: "Topps",
    teamNames,
    sport,
  });

  test("the nickname in the box text counts ('…Dodgers Japan Edition')", () => {
    const text = "2024 Topps Dodgers Japan Edition Shohei Ohtani #17";
    expect(leftOutOfTitle(card(["Los Angeles Dodgers"]), text)).not.toContain(
      "Los Angeles Dodgers",
    );
  });

  test("a case or edge-punctuation difference still counts", () => {
    expect(
      leftOutOfTitle(card(["Los Angeles Dodgers"]), "2024 Topps DODGERS, Shohei Ohtani #17"),
    ).not.toContain("Los Angeles Dodgers");
  });

  // NEO-665 — no plural fold: a parallel's "Red" is not the Reds.
  test("a singular word does not say the plural nickname", () => {
    expect(
      leftOutOfTitle(card(["Los Angeles Dodgers"]), "2024 Topps DODGER Stadium Shohei Ohtani #17"),
    ).toContain("Los Angeles Dodgers");
  });

  test("Prismatic Red does not say the Cincinnati Reds", () => {
    const inputs: ListingCardInputs = {
      cardNumber: "DD-11",
      playerNames: ["George Foster", "Tony Perez"],
      year: "2026",
      manufacturer: "Pro Set",
      setName: "Metal",
      teamNames: ["Cincinnati Reds"],
      sport: "Baseball",
    };
    expect(
      leftOutOfTitle(
        inputs,
        "2026 Pro Set Metal Dugout Duos Prismatic Red George Foster & Tony Perez #DD-11",
      ),
    ).toContain("Cincinnati Reds");
    expect(
      leftOutOfTitle(
        inputs,
        "2026 Pro Set Metal Dugout Duos Prismatic Red George Foster & Tony Perez #DD-11 Reds",
      ),
    ).not.toContain("Cincinnati Reds");
    expect(
      leftOutOfTitle(
        inputs,
        "2026 Pro Set Metal Dugout Duos Prismatic Red George Foster & Tony Perez #DD-11 Cincinnati Reds",
      ),
    ).not.toContain("Cincinnati Reds");
  });

  test("a split team's nickname is still said by its exact words ('Red Sox')", () => {
    const inputs: ListingCardInputs = {
      ...card(["Boston Red Sox"]),
      teamSplits: [{ location: "Boston", name: "Red Sox" }],
    };
    expect(leftOutOfTitle(inputs, "2024 Topps Red Sox Shohei Ohtani #17")).not.toContain(
      "Boston Red Sox",
    );
    expect(leftOutOfTitle(inputs, "2024 Topps Red Shohei Ohtani #17")).toContain("Boston Red Sox");
    // No split on the row: the last word, "Sox", is the nickname.
    expect(
      leftOutOfTitle(card(["Boston Red Sox"]), "2024 Topps Sox Shohei Ohtani #17"),
    ).not.toContain("Boston Red Sox");
  });

  test("a team the title does not name is still listed", () => {
    expect(leftOutOfTitle(card(["Los Angeles Dodgers"]), "2024 Topps Shohei Ohtani #17")).toContain(
      "Los Angeles Dodgers",
    );
  });

  test("a trailing sport word is set aside: 'Oregon Ducks baseball' reads 'Ducks'", () => {
    expect(
      leftOutOfTitle(card(["Oregon Ducks baseball"]), "2024 Topps Ducks Shohei Ohtani #17"),
    ).not.toContain("Oregon Ducks baseball");
    // The sport word alone never names the team.
    expect(
      leftOutOfTitle(card(["Oregon Ducks baseball"]), "2024 Topps Shohei Ohtani #17 Baseball"),
    ).toContain("Oregon Ducks baseball");
  });

  test("a one-word team is named only whole", () => {
    expect(leftOutOfTitle(card(["Brazil"]), "2024 Topps Brazil Shohei Ohtani #17")).not.toContain(
      "Brazil",
    );
    expect(leftOutOfTitle(card(["Brazil"]), "2024 Topps Shohei Ohtani #17")).toContain("Brazil");
  });
});

describe("NEO-535 readsAsGeneratedDescription", () => {
  const full: ListingCardInputs = {
    cardNumber: "85",
    playerNames: ["Vladimir Guerrero Jr."],
    year: "2019",
    manufacturer: "Topps",
    setName: "Topps Chrome Update",
    insertName: "Rookie Debut",
    parallelName: "Gold Refractor",
    isRookie: true,
    isRelic: true,
    autographed: "On Card",
    shortPrint: "SSP",
    printRun: 50,
    cardVariation: "Batting Helmet",
    teamNames: ["Toronto Blue Jays"],
    sport: "Baseball",
  };

  test("the generator's own output reads as the generator's, for full and sparse facts", () => {
    const cases: ListingCardInputs[] = [
      full,
      { cardNumber: "1" },
      { cardNumber: "" },
      { cardNumber: "7", playerNames: ["Mike Trout"] },
      { cardNumber: "7", year: "2011", setName: "Topps Update" },
      { ...full, shortPrint: "SP", printRun: undefined, cardVariation: "Sliding." },
      { ...full, playerNames: ["Shohei Ohtani", "Mike Trout"], teamNames: ["A", "B"] },
    ];
    for (const inputs of cases) {
      const text = generateListingDescription(inputs);
      expect(readsAsGeneratedDescription(text), text).toBe(true);
    }
  });

  test("an operator's own words do not", () => {
    const generated = generateListingDescription(full);
    expect(readsAsGeneratedDescription("Mint condition. Ships in a top loader.")).toBe(false);
    expect(readsAsGeneratedDescription(`${generated}\nSharp corners, great centering.`)).toBe(false);
    expect(readsAsGeneratedDescription(`${generated}\n\nShips fast.`)).toBe(false);
    expect(readsAsGeneratedDescription(`Pulled this myself!\n${generated}`)).toBe(false);
    expect(readsAsGeneratedDescription("")).toBe(false);
  });

  test("text past the description cap is refused before any line is read", () => {
    // Both read as the builder's shape; only the length tells them apart.
    const atCap = `${"A".repeat(LISTING_DESCRIPTION_MAX - " card.".length)} card.`;
    expect(atCap.length).toBe(LISTING_DESCRIPTION_MAX);
    expect(readsAsGeneratedDescription(atCap)).toBe(true);
    expect(readsAsGeneratedDescription(`A${atCap}`)).toBe(false);
    expect(readsAsGeneratedDescription(`${"Rookie Card (RC).\n".repeat(100_000)}`)).toBe(false);
  });
});

describe("NEO-535 — a parallel's leading insert words are said once", () => {
  const BOWMAN: ListingCardInputs = {
    cardNumber: "BA-3",
    playerNames: ["Takashi Murakami"],
    year: "2026",
    manufacturer: "Bowman",
    setName: "Bowman",
    insertName: "Anime",
    parallelName: "Anime Red Refractors",
    parallelIsRole: true,
    sport: "Baseball",
  };

  test("Anime + Anime Red Refractors reads Anime Red Refractors", () => {
    expect(titleDescription(BOWMAN)).toBe("2026 Bowman Anime Red Refractors");
    expect(assessListingTitle(BOWMAN).title.startsWith("2026 Bowman Anime Red Refractors Parallel")).toBe(true);
  });

  test("TRItanium Prismatic White + TRItanium Red Flood reads TRItanium Prismatic White Red Flood", () => {
    expect(
      titleDescription({
        ...BOWMAN,
        year: "2025",
        manufacturer: "Topps",
        setName: "Topps Chrome",
        insertName: "TRItanium Prismatic White",
        parallelName: "TRItanium Red Flood",
      }),
    ).toBe("2025 Topps Chrome TRItanium Prismatic White Red Flood");
  });

  test("a parallel that is all insert words is not said again", () => {
    expect(titleDescription({ ...BOWMAN, parallelName: "Anime" })).toBe("2026 Bowman Anime");
  });

  test("the long description keeps the parallel's full name and says the insert once", () => {
    const lines = generateListingDescription(BOWMAN).split("\n");
    expect(lines[0]).toBe("2026 Bowman Anime Red Refractors card of Takashi Murakami, #BA-3.");
    expect(lines).toContain("Insert: Anime.");
    expect(lines).toContain("Parallel: Anime Red Refractors.");
  });

  test("a parallel named exactly as its insert opens the description once", () => {
    const lines = generateListingDescription({ ...BOWMAN, parallelName: "Anime" }).split("\n");
    expect(lines[0]).toBe("2026 Bowman Anime card of Takashi Murakami, #BA-3.");
    expect(lines).toContain("Insert: Anime.");
    expect(lines).toContain("Parallel: Anime.");
  });

  test("a parallel that only shares a leading word keeps both names whole", () => {
    const lines = generateListingDescription({
      ...BOWMAN,
      insertName: "Gold Prospects",
      parallelName: "Gold Refractor",
    }).split("\n");
    expect(lines[0]).toBe(
      "2026 Bowman Gold Prospects Gold Refractor card of Takashi Murakami, #BA-3.",
    );
    expect(lines).toContain("Insert: Gold Prospects.");
    expect(lines).toContain("Parallel: Gold Refractor.");
  });

  test("the long description keeps TRItanium's full parallel name too", () => {
    const text = generateListingDescription({
      ...BOWMAN,
      year: "2025",
      manufacturer: "Topps",
      setName: "Topps Chrome",
      insertName: "TRItanium Prismatic White",
      parallelName: "TRItanium Red Flood",
    });
    expect(text.split("\n")[0]).toBe(
      "2025 Topps Chrome TRItanium Prismatic White TRItanium Red Flood card of Takashi Murakami, #BA-3.",
    );
    expect(text).toContain("Parallel: TRItanium Red Flood.");
  });

  test("a parallel that shares no leading word is untouched", () => {
    expect(titleDescription({ ...BOWMAN, parallelName: "Red Refractors" })).toBe(
      "2026 Bowman Anime Red Refractors",
    );
    expect(titleDescription({ ...BOWMAN, parallelName: "Red Anime Refractors" })).toBe(
      "2026 Bowman Anime Red Anime Refractors",
    );
  });

  test("NEO-616: the parallel is trimmed against the insert's own name, not its maker-stripped text", () => {
    // The insert says "1989 Base" once the maker words are stripped, which
    // shares only "1989" with the parallel; the shared words are the insert's
    // own ("1989 Pro Set Base"). No doubled "Base".
    const proSet: ListingCardInputs = {
      cardNumber: "89B-1",
      playerNames: ["Joe Montana"],
      year: "2026",
      manufacturer: "Pro Set",
      setName: "Pro Set Metal",
      titleLevels: [
        { name: "1989 Pro Set Base", typeName: "Insert" },
        { name: "1989 Pro Set Base Prismatic Blue", typeName: "Parallel" },
      ],
      sport: "Football",
    };
    expect(titleDescription(proSet)).toBe("2026 Pro Set Metal 1989 Base Prismatic Blue");
  });

  test("NEO-616: the insert's type name stays when the parallel shares only maker and year words", () => {
    // "Pro Set Rookies" says "Rookies" once the maker is stripped. The parallel
    // "Pro Set Gold" trims against the insert's own name down to "Gold", but
    // the words it dropped ("Pro Set") were maker words `above.text` had
    // already dropped, not words the insert says: the insert keeps "Insert".
    const rookies: ListingCardInputs = {
      cardNumber: "R-1",
      playerNames: ["Joe Montana"],
      year: "2026",
      manufacturer: "Pro Set",
      setName: "Pro Set Metal",
      titleLevels: [
        { name: "Pro Set Rookies", typeName: "Insert" },
        { name: "Pro Set Gold", typeName: "Parallel" },
      ],
      sport: "Football",
    };
    expect(generateListingTitle(rookies)).toBe(
      "2026 Pro Set Metal Rookies Insert Gold Parallel Joe Montana #R-1 Football",
    );
  });

  test("NEO-616: the Pro Set Base shape still reads once, no doubled Base, in the full title", () => {
    const proSet: ListingCardInputs = {
      cardNumber: "89B-1",
      playerNames: ["Joe Montana"],
      year: "2026",
      manufacturer: "Pro Set",
      setName: "Pro Set Metal",
      titleLevels: [
        { name: "1989 Pro Set Base", typeName: "Insert" },
        { name: "1989 Pro Set Base Prismatic Blue", typeName: "Parallel" },
      ],
      sport: "Football",
    };
    const title = generateListingTitle(proSet);
    // NEO-1099 (ruling 12, "before 'Parallel'"): the held-back "Pro Set" takes
    // the place of the other row's filler.
    expect(title).toBe("2026 Pro Set Metal 1989 Pro Set Base Prismatic Blue Joe Montana #89B-1 Football");
    expect(title).not.toMatch(/Base\s+Base/);
  });

  test("NEO-616: words the trim folds together still read as one name (Autographs / Autograph Gold), as on main", () => {
    const autos: ListingCardInputs = {
      cardNumber: "A-1",
      playerNames: ["Joe Montana"],
      year: "2026",
      manufacturer: "Pro Set",
      setName: "Pro Set Metal",
      titleLevels: [
        { name: "Autographs", typeName: "Insert" },
        { name: "Autograph Gold", typeName: "Parallel" },
      ],
      sport: "Football",
    };
    expect(generateListingTitle(autos)).not.toContain("Insert");
  });

  test("NEO-616: an insert the set name already says still yields its type name to the parallel, as on main", () => {
    const prospects: ListingCardInputs = {
      cardNumber: "BCP-1",
      playerNames: ["Joe Montana"],
      year: "2026",
      manufacturer: "Bowman",
      setName: "Bowman Chrome Prospects",
      titleLevels: [
        { name: "Chrome Prospects", typeName: "Insert" },
        { name: "Chrome Prospects Gold", typeName: "Parallel" },
      ],
      sport: "Baseball",
    };
    expect(generateListingTitle(prospects)).not.toContain("Insert");
  });
});

describe("NEO-528 — the description names the card's cameos", () => {
  const profiles = {
    cardNumber: "TP-1",
    year: "2026",
    manufacturer: "Topps",
    setName: "Profiles",
    playerNames: ["Shohei Ohtani"],
    teamNames: ["Los Angeles Dodgers"],
  };

  test("one cameo: its own line, right after the team, without a doubled full stop", () => {
    expect(generateListingDescription(profiles, { cameoNames: ["Ken Griffey Jr."] })).toBe(
      "2026 Topps Profiles card of Shohei Ohtani, #TP-1.\nTeam: Los Angeles Dodgers.\nCameo: Ken Griffey Jr.",
    );
  });

  test("several cameos: plural, in the order given", () => {
    const desc = generateListingDescription(
      { ...profiles, isRookie: true },
      { cameoNames: ["Mookie Betts", "Freddie Freeman"] },
    );
    // NEO-535's line order: the RC line comes before the team.
    expect(desc.split("\n")).toEqual([
      "2026 Topps Profiles card of Shohei Ohtani, #TP-1.",
      "Rookie Card (RC).",
      "Team: Los Angeles Dodgers.",
      "Cameos: Mookie Betts, Freddie Freeman.",
    ]);
  });

  test("none (absent, empty or blank names): no cameo line, the description unchanged", () => {
    const plain = generateListingDescription(profiles);
    expect(plain).not.toMatch(/Cameo/);
    expect(generateListingDescription(profiles, { cameoNames: [] })).toBe(plain);
    expect(generateListingDescription(profiles, { cameoNames: ["  "] })).toBe(plain);
  });

  test("a card with no team still states its cameo after the identity line", () => {
    expect(
      generateListingDescription({ ...profiles, teamNames: [] }, { cameoNames: ["Ken Griffey Jr."] }),
    ).toBe("2026 Topps Profiles card of Shohei Ohtani, #TP-1.\nCameo: Ken Griffey Jr.");
  });

  test("a description with a cameo line still reads as the builder's (Regenerate rebuilds it)", () => {
    const one = generateListingDescription(profiles, { cameoNames: ["Ken Griffey Jr."] });
    const two = generateListingDescription(profiles, { cameoNames: ["Mookie Betts", "Freddie Freeman"] });
    expect(readsAsGeneratedDescription(one)).toBe(true);
    expect(readsAsGeneratedDescription(two)).toBe(true);
  });

  test("cameos ride in the inputs: the title and assessment take one argument and name them from it", () => {
    expect(generateListingTitle.length).toBe(1);
    expect(assessListingTitle.length).toBe(1);
    const inputs: ListingCardInputs = {
      year: "2024",
      manufacturer: "Topps",
      setName: "Chrome",
      cardNumber: "17",
      playerNames: ["Shohei Ohtani"],
      cameoNames: ["Ken Griffey Jr."],
    };
    expect(generateListingTitle(inputs)).toBe("2024 Topps Chrome Shohei Ohtani & Ken Griffey Jr. #17");
    expect(generateListingTitle({ ...inputs, cameoNames: undefined })).toBe("2024 Topps Chrome Shohei Ohtani #17");
  });
});

describe("NEO-528 + NEO-535 — cameos in the title: named while there is room, dropped at step 14", () => {
  // NEO-711 (Jason, 2026-11-30): cameos move from before the sport to just
  // above the Tidy Up line: the quiet steps and the small trims all go before
  // them. NEO-711 (Jason, 2026-12-01: "Cameo goes into Tidy Up now"): they
  // are step 14, the first step below the line, after step 13 (the names'
  // generational suffixes).
  const base: ListingCardInputs = {
    cardNumber: "17",
    year: "2024",
    manufacturer: "Topps",
    setName: "Chrome",
    playerNames: ["Shohei Ohtani"],
    teamNames: ["Los Angeles Dodgers"],
    isRookie: true,
    sport: "Baseball",
  };
  const plain = assessListingTitle(base);
  /** A two-word name exactly `length` characters long. */
  const nameOf = (length: number, first = "Ken") => `${first} ${"G".repeat(length - first.length - 1)}`;

  test("the baseline card fits with every token, so any loss below is the cameo's", () => {
    expect(plain.fits).toBe(true);
    expect(plain.dropped).toEqual([]);
    expect(plain.title).toContain("Baseball");
    expect(plain.title).toContain("Shohei Ohtani #17");
  });

  test("a title that fits with its cameo keeps it, after the card's own player", () => {
    const a = assessListingTitle({ ...base, cameoNames: ["Ken Griffey Jr."], teamNames: [], sport: undefined });
    expect(a.title).toBe("2024 Topps Chrome Shohei Ohtani & Ken Griffey Jr. #17 RC Rookie");
    expect(a.fits).toBe(true);
    expect(a.dropped).toEqual([]);
    expect(a.coreFits).toBe(true);
  });

  test("over the limit by 3 with a cameo: the trims make room and the cameo stays", () => {
    const cameo = nameOf(80 - plain.title.length);
    const a = assessListingTitle({ ...base, cameoNames: [cameo] });
    // Over the cap with it: plain + " & " + the name is 83 characters.
    expect(plain.title.length + 3 + cameo.length).toBeGreaterThan(81);
    // NEO-711: before step 1 the trims "#" (1) and " & " -> ", " -> " "
    // (3, 4) bring it to 80, so nothing is cut. It was the plain title with
    // the cameo left out.
    expect(a.title).toBe("2024 Topps Chrome Shohei Ohtani Ken GG 17 RC Los Angeles Dodgers Rookie Baseball");
    expect(a.fits).toBe(true);
    expect(a.dropped).toEqual([]);
    expect(a.firstNameLost).toBe(false);
    expect(a.coreFits).toBe(true);
  });

  test("the sport goes before the cameo (step 9 before step 14)", () => {
    // A cameo long enough that the sport alone makes room for it.
    const cameo = nameOf("Baseball".length - 3 + 80 - plain.title.length);
    const a = assessListingTitle({ ...base, cameoNames: [cameo] });
    // NEO-711: the sport (step 9) now goes before the cameo (step 14). It
    // was the plain title with the cameo left out and the sport kept.
    expect(a.title).toBe("2024 Topps Chrome Shohei Ohtani & Ken GGGGGGG #17 RC Los Angeles Dodgers Rookie");
    expect(a.title).not.toContain("Baseball");
    expect(a.title).toContain("Los Angeles Dodgers");
    expect(a.dropped).toEqual([]);
  });

  test("several cameos: the trims and the second Rookie make room for both", () => {
    const first = "Ken Griffey Jr.";
    const last = nameOf(30, "Zed");
    const a = assessListingTitle({ ...base, sport: undefined, teamNames: [], cameoNames: [first, last] });
    // NEO-711: the second Rookie (step 10) and "Jr." (step 13, a trim until
    // 2026-12-01) go, and the trims ("#", " & " -> " ") fit both cameos. It
    // was "... Shohei Ohtani & Ken Griffey Jr. #17 ..." with the last cameo
    // left out. A dropped suffix is never listed as left out.
    expect(a.title).toBe(`2024 Topps Chrome Shohei Ohtani Ken Griffey ${last} 17 RC`);
    expect(a.dropped).toEqual([]);
  });

  test("the no-loss cuts go before a cameo: the Parallel label, then the cameo keeps its place", () => {
    const card: ListingCardInputs = {
      ...base,
      teamNames: [],
      sport: undefined,
      parallelName: "Gold Refractor",
      parallelIsRole: true,
    };
    const labelled = assessListingTitle(card).title;
    expect(labelled).toContain("Gold Refractor Parallel");
    // Exactly the label's room over the cap: the label goes, the cameo stays.
    const cameo = nameOf(80 - labelled.length - 3 + " Parallel".length);
    const a = assessListingTitle({ ...card, cameoNames: [cameo] });
    expect(a.title).not.toContain("Parallel");
    expect(a.title).toContain(`Shohei Ohtani & ${cameo} #17`);
    expect(a.fits).toBe(true);
  });

  test("at exactly 81 with a cameo the \"#\" (trim 1) goes before any step, and the cameo stays", () => {
    const card = { ...base, teamNames: [] };
    const short = assessListingTitle(card).title;
    const cameo = nameOf(81 - short.length - 3);
    expect(cameo.length).toBeGreaterThan(10);
    const a = assessListingTitle({ ...card, cameoNames: [cameo] });
    // NEO-711: the "#" is trim 1, tried before step 1; 81 -> 80. It was the
    // title without the cameo (then step 7) and with "#17".
    expect(a.title).toBe(`2024 Topps Chrome Shohei Ohtani & ${cameo} 17 RC Rookie Baseball`);
    expect(a.title.length).toBe(80);
    expect(a.dropped).toEqual([]);
    expect(a.tidyUp).toBe(false);
  });

  test("a cameo who is also the card's player is said once", () => {
    const a = assessListingTitle({ ...base, cameoNames: ["shohei ohtani"] });
    expect(a.title).toBe(plain.title);
    expect(a.dropped).toEqual([]);
  });

  test("the description still names a cameo the title had to drop", () => {
    // NEO-711: a cameo 3 over is now kept by the trims, so this one is long
    // enough that step 14 has to drop it.
    const cameo = nameOf(40);
    const inputs = { ...base, cameoNames: [cameo] };
    expect(assessListingTitle(inputs).title).not.toContain(cameo);
    expect(generateListingDescription(inputs).split("\n")).toContain(`Cameo: ${cameo}.`);
  });
});

/**
 * NEO-606 (Jason): "first drop city before dropping full team name. So 'New
 * York Yankees' would become 'Yankees' and if that still doesn't fit then it
 * would be dropped. This is the only change that should be made to the actual
 * logic." The split comes from the team row (`teamSplits`), never from taking
 * a name apart; a team without one can only be dropped whole, as before.
 */
describe("NEO-606 a team gives up its location before it goes", () => {
  /**
   * A card whose title WITHOUT any team is exactly `length` characters:
   * "2024 Topps <filler> Shohei Ohtani #17" is 29 + the filler's length.
   */
  const card = (length: number, extra: Partial<ListingCardInputs> = {}): ListingCardInputs => ({
    cardNumber: "17",
    playerNames: ["Shohei Ohtani"],
    year: "2024",
    manufacturer: "Topps",
    setName: "Q".repeat(length - 29),
    ...extra,
  });
  const NY = { location: "New York", name: "Yankees" };
  const BOS = { location: "Boston", name: "Red Sox" };
  const LA = { location: "LA", name: "Giants" };
  // The number is "#17" or, with the "#" trimmed (NEO-713), a bare "17".
  const teamOnly = (title: string) => title.replace(/^.* Ohtani #?17(?: |$)/, "").trim();

  test("a title that fits keeps the whole team", () => {
    const a = assessListingTitle(card(63, { teamNames: ["New York Yankees"], teamSplits: [NY] }));
    expect(a.title.length).toBe(80);
    expect(teamOnly(a.title)).toBe("New York Yankees");
    expect(a.dropped).toEqual([]);
  });

  test("the city goes first: 'New York Yankees' becomes 'Yankees'", () => {
    const a = assessListingTitle(card(66, { teamNames: ["New York Yankees"], teamSplits: [NY] }));
    expect(teamOnly(a.title)).toBe("Yankees");
    expect(a.title).toContain("#17 Yankees");
    expect(a.fits).toBe(true);
    // The title still names the team, so nothing about it is left out.
    expect(a.dropped).toEqual([]);
  });

  test("the same card without a split drops the team whole, as before", () => {
    const a = assessListingTitle(card(66, { teamNames: ["New York Yankees"] }));
    expect(a.title.endsWith("#17")).toBe(true);
    expect(a.dropped).toEqual(["New York Yankees"]);
  });

  test("the nickname alone is as long as the title may be", () => {
    const a = assessListingTitle(card(72, { teamNames: ["New York Yankees"], teamSplits: [NY] }));
    expect(a.title.length).toBe(80);
    expect(teamOnly(a.title)).toBe("Yankees");
    expect(a.dropped).toEqual([]);
  });

  test("the team goes only when its nickname still does not fit", () => {
    const a = assessListingTitle(card(74, { teamNames: ["New York Yankees"], teamSplits: [NY] }));
    expect(a.title.endsWith("#17")).toBe(true);
    expect(a.title).not.toContain("Yankees");
    expect(a.dropped).toEqual(["New York Yankees"]);
  });

  test("the '#' (trim 1) is tried before every cut, the city cut included", () => {
    // Cutting the city lands on 81: the '#' goes (trim 1) and the nickname stays.
    const a = assessListingTitle(card(73, { teamNames: ["New York Yankees"], teamSplits: [NY] }));
    expect(a.title.endsWith("Ohtani 17 Yankees")).toBe(true);
    expect(a.title.length).toBe(80);
  });

  test("at 81 the '#' (trim 1) goes before the city (step 12); at 82 the city goes", () => {
    // NEO-711: the "#" is the first small trim, tried before every step, so
    // at exactly 81 it alone goes and the city stays. It was the city cut
    // (old row 11), 72 characters, "#17 Yankees".
    const at81 = assessListingTitle(card(64, { teamNames: ["New York Yankees"], teamSplits: [NY] }));
    expect(at81.title.length).toBe(80);
    expect(at81.title.endsWith("Ohtani 17 New York Yankees")).toBe(true);
    expect(at81.dropped).toEqual([]);
    expect(at81.tidyUp).toBe(false);
    const at82 = assessListingTitle(card(65, { teamNames: ["New York Yankees"], teamSplits: [NY] }));
    expect(at82.title.endsWith("#17 Yankees")).toBe(true);
    expect(at82.title.length).toBe(73);
  });

  test("a split for a team the card does not have (a No Team set) adds nothing", () => {
    const a = assessListingTitle(card(70, { teamNames: [], teamSplits: [NY] }));
    expect(a.title.endsWith("#17")).toBe(true);
    expect(a.title).not.toContain("Yankees");
    expect(a.dropped).toEqual([]);
  });

  test("a location repeated inside the nickname is cut once and the nickname stays whole", () => {
    // Row: location "Texas", name "Texas Rangers" → full name "Texas Texas Rangers".
    const a = assessListingTitle(
      card(62, {
        teamNames: ["Texas Texas Rangers"],
        teamSplits: [{ location: "Texas", name: "Texas Rangers" }],
      }),
    );
    expect(teamOnly(a.title)).toBe("Texas Rangers");
  });

  test("a split that names another team gives this one nothing to cut", () => {
    const a = assessListingTitle(card(66, { teamNames: ["New York Yankees"], teamSplits: [BOS] }));
    expect(a.title.endsWith("#17")).toBe(true);
    expect(a.dropped).toEqual(["New York Yankees"]);
  });

  test("a split with no location or no nickname gives nothing to cut", () => {
    for (const split of [
      { location: "", name: "Yankees" },
      { location: "  ", name: "Yankees" },
      { location: "New York", name: "" },
    ]) {
      const a = assessListingTitle(card(66, { teamNames: ["New York Yankees"], teamSplits: [split] }));
      expect(a.title.endsWith("#17")).toBe(true);
    }
  });

  test("a team with no location (no split) is only ever dropped whole", () => {
    const fits = assessListingTitle(card(66, { teamNames: ["Athletics"], teamSplits: [NY] }));
    expect(teamOnly(fits.title)).toBe("Athletics");
    const over = assessListingTitle(card(75, { teamNames: ["Athletics"], teamSplits: [NY] }));
    expect(over.title.endsWith("#17")).toBe(true);
    expect(over.dropped).toEqual(["Athletics"]);
  });

  test("the splits can ride in any order, and a team is found by its whole name", () => {
    const a = assessListingTitle(
      card(50, { teamNames: ["Boston Red Sox", "New York Yankees"], teamSplits: [NY, BOS] }),
    );
    // The last team (New York) loses its city first, wherever its split sits.
    expect(teamOnly(a.title)).toBe("Boston Red Sox Yankees");
  });

  describe("several teams", () => {
    const two = (length: number, splits = [NY, BOS]) =>
      assessListingTitle(
        card(length, { teamNames: ["New York Yankees", "Boston Red Sox"], teamSplits: splits }),
      );

    test("every city is cut, last team first, before any team is", () => {
      // 75 with the last team's city gone: only "Boston" went.
      const first = two(50);
      expect(first.title.length).toBe(75);
      expect(teamOnly(first.title)).toBe("New York Yankees Red Sox");
      // Both cities gone, and both teams are still named.
      const both = two(64);
      expect(teamOnly(both.title)).toBe("Yankees Red Sox");
      expect(both.dropped).toEqual([]);
    });

    test("then the teams go, last first, as nicknames", () => {
      const a = two(70);
      expect(teamOnly(a.title)).toBe("Yankees");
      expect(a.dropped).toEqual(["Boston Red Sox"]);
      const none = two(78);
      expect(teamOnly(none.title)).toBe("");
      expect(none.dropped).toEqual(["Boston Red Sox", "New York Yankees"]);
    });

    test("a team with no split keeps its place in the order and is dropped whole", () => {
      const a = assessListingTitle(
        card(50, { teamNames: ["New York Yankees", "Tigres del Licey"], teamSplits: [NY] }),
      );
      // "Tigres del Licey" has nothing to cut; the Yankees lose their city.
      expect(teamOnly(a.title)).toBe("Yankees Tigres del Licey");
      const over = assessListingTitle(
        card(65, { teamNames: ["New York Yankees", "Tigres del Licey"], teamSplits: [NY] }),
      );
      // The city goes, then the last team (whole) before the first team's nickname.
      expect(teamOnly(over.title)).toBe("Yankees");
      expect(over.dropped).toEqual(["Tigres del Licey"]);
      // NEO-713: one character less over and the "#" trim leaves room for the
      // city; the last team is still the one that goes, whole.
      const trimmed = assessListingTitle(
        card(64, { teamNames: ["New York Yankees", "Tigres del Licey"], teamSplits: [NY] }),
      );
      expect(teamOnly(trimmed.title)).toBe("New York Yankees");
      expect(trimmed.dropped).toEqual(["Tigres del Licey"]);
    });

    test("the refill puts a city back where it fits again", () => {
      // Both cities and then Boston's whole team are cut; once Red Sox is out
      // there is room for LA's two letters, and "LA Giants" comes back whole.
      const a = assessListingTitle(
        card(67, { teamNames: ["LA Giants", "Boston Red Sox"], teamSplits: [LA, BOS] }),
      );
      expect(teamOnly(a.title)).toBe("LA Giants");
      expect(a.dropped).toEqual(["Boston Red Sox"]);
      // Without the room it stays a nickname.
      const tight = assessListingTitle(
        card(72, { teamNames: ["LA Giants", "Boston Red Sox"], teamSplits: [LA, BOS] }),
      );
      expect(teamOnly(tight.title)).toBe("Giants");
      // NEO-713: one character less and the "#" trim makes the room.
      const trimmed = assessListingTitle(
        card(71, { teamNames: ["LA Giants", "Boston Red Sox"], teamSplits: [LA, BOS] }),
      );
      expect(teamOnly(trimmed.title)).toBe("LA Giants");
    });

    test("an earlier team's city is offered back before a later one's", () => {
      // Cut: Boston's city, New York's city; refilled earliest team first.
      const a = two(57);
      expect(a.title.length).toBe(80);
      expect(teamOnly(a.title)).toBe("Yankees Boston Red Sox");
    });
  });

  test("nothing else about the drop order moves", () => {
    // The city is cut before the team, and the team before the card number.
    const a = assessListingTitle(card(82, { teamNames: ["New York Yankees"], teamSplits: [NY] }));
    expect(a.dropped).toEqual(["New York Yankees", "#17"]);
    expect(a.title.length).toBe(78);
    // NEO-711: the sport (step 9), the city (step 12) and "Jr." (step 13) go
    // before the cameo (step 14), and the trims then keep the cameo. It was the
    // cameo and the sport cut, "#17 New York Yankees". NEO-713: the fewest
    // characters (one join, " & " -> " ", saves 2) rather than the "#" and a
    // ", " join (two instances).
    const cameo = assessListingTitle(
      card(60, {
        cameoNames: ["Ken Griffey Jr."],
        sport: "Baseball",
        teamNames: ["New York Yankees"],
        teamSplits: [NY],
      }),
    );
    expect(cameo.title).toContain("Shohei Ohtani Ken Griffey #17 Yankees");
    expect(cameo.title.endsWith("Ohtani Ken Griffey #17 Yankees")).toBe(true);
    expect(cameo.dropped).toEqual([]);
  });

  describe("a team the variation already says (latent)", () => {
    const withVariation = (length: number, splits: typeof NY[]) =>
      assessListingTitle(
        card(length, {
          cardVariation: "New York Yankees Logo",
          teamNames: ["New York Yankees"],
          teamSplits: splits,
        }),
      );

    test("stays out while the variation says it, whole or as \"VAR:\"", () => {
      // The variation says the team, so the team is not added after it, whole
      // or as its nickname (NEO-693: the name reads "VAR: ..." here, step 3).
      const a = withVariation(50, [NY]);
      expect(a.title.endsWith("#17 VAR: New York Yankees Logo")).toBe(true);
      expect(a.title.split("Yankees")).toHaveLength(2);
      expect(a.dropped).toEqual([]);
      // The same card without a split reads the same.
      expect(withVariation(50, []).title).toBe(a.title);
    });

    test("comes back once the variation is cut to \"Variation\" (NEO-693, step 21)", () => {
      // What the variation said is no longer said: the team returns, as its
      // nickname where its row is split, and the cut name is left out.
      const a = withVariation(60, [NY]);
      expect(a.title.endsWith("#17 Variation Yankees")).toBe(true);
      expect(a.dropped).toEqual(["New York Yankees Logo"]);
      const whole = withVariation(60, []);
      expect(whole.title.endsWith("#17 Variation")).toBe(true);
      expect(whole.dropped).toEqual(["New York Yankees", "New York Yankees Logo"]);
    });
  });

  describe("a nickname the title already says is not said twice", () => {
    const NYG = { location: "New York", name: "Giants" };
    const SFG = { location: "San Francisco", name: "Giants" };
    const twoGiants = (length: number, splits = [NYG, SFG]) =>
      assessListingTitle(
        card(length, { teamNames: ["New York Giants", "San Francisco Giants"], teamSplits: splits }),
      );

    test("two teams that share a nickname say it once", () => {
      // The last team's city goes first; its "Giants" is already in "New York Giants".
      const a = twoGiants(48);
      expect(teamOnly(a.title)).toBe("New York Giants");
      expect(a.title).not.toMatch(/Giants.*Giants/);
      // Both cities gone: one "Giants".
      const both = twoGiants(68);
      expect(teamOnly(both.title)).toBe("Giants");
      // Nothing is listed as left out while a word of the title names the team.
      expect(a.dropped).toEqual([]);
      expect(both.dropped).toEqual([]);
    });

    test("whole names still print as before when they fit", () => {
      expect(teamOnly(twoGiants(36).title)).toBe("New York Giants San Francisco Giants");
    });

    test("without splits the teams are cut whole, as before", () => {
      const a = twoGiants(48, []);
      expect(teamOnly(a.title)).toBe("New York Giants");
    });

    test("a variation that says the nickname covers the shrunk team", () => {
      const withVariation = (length: number, splits: typeof NY[]) =>
        assessListingTitle(
          card(length, {
            cardVariation: "Yankees",
            teamNames: ["New York Yankees"],
            teamSplits: splits,
          }),
        );
      const a = withVariation(58, [NY]);
      expect(a.title.endsWith("#17 Variation: Yankees")).toBe(true);
      expect(a.title).not.toMatch(/Yankees.*Yankees/);
      expect(a.dropped).toEqual([]);
      // It is the title a card with no split would get.
      expect(withVariation(58, []).title).toBe(a.title);
      // With room, the whole team is still said (the variation is not the team).
      expect(withVariation(40, [NY]).title.endsWith("#17 Variation: Yankees New York Yankees")).toBe(
        true,
      );
    });
  });

  describe("leftOutOfTitle reads the split", () => {
    const cardOf = (teamNames: string[], teamSplits: ListingCardInputs["teamSplits"]): ListingCardInputs => ({
      cardNumber: "17",
      playerNames: ["Shohei Ohtani"],
      year: "2024",
      manufacturer: "Topps",
      setName: "Topps",
      teamNames,
      teamSplits,
      sport: "Baseball",
    });

    test("a team named by its nickname is not left out; a team named by nothing is", () => {
      const inputs = cardOf(["New York Yankees"], [NY]);
      expect(leftOutOfTitle(inputs, "2024 Topps Shohei Ohtani #17 Yankees")).toEqual([]);
      expect(leftOutOfTitle(inputs, "2024 Topps Shohei Ohtani #17")).toEqual(["New York Yankees"]);
    });

    test("a word of another team's name does not say a split team ('Sox')", () => {
      const WHITE = { location: "Chicago", name: "White Sox" };
      const inputs = cardOf(["Boston Red Sox", "Chicago White Sox"], [BOS, WHITE]);
      // Without the split, "Sox" alone would have said both teams.
      expect(leftOutOfTitle(inputs, "2024 Topps Shohei Ohtani #17 White Sox")).toEqual([
        "Boston Red Sox",
      ]);
      expect(
        leftOutOfTitle(cardOf(["Boston Red Sox", "Chicago White Sox"], undefined), "2024 Topps Shohei Ohtani #17 White Sox"),
      ).toEqual([]);
    });

    test("a split nickname with a trailing sport word is said by the nickname alone", () => {
      const DUCKS = { location: "Oregon", name: "Ducks baseball" };
      const inputs = cardOf(["Oregon Ducks baseball"], [DUCKS]);
      expect(leftOutOfTitle(inputs, "2024 Topps Ducks Shohei Ohtani #17")).toEqual([]);
    });
  });
});

describe("NEO-831 titleSurnames: the last names a sticker caption says", () => {
  const of = (playerNames: string[]): ListingCardInputs => ({
    cardNumber: "17",
    playerNames,
    year: "2024",
    manufacturer: "Topps",
    setName: "Topps",
    teamNames: [],
    sport: "Baseball",
  });

  test("one player gives that player's surname", () => {
    expect(titleSurnames(of(["Shohei Ohtani"]))).toEqual(["Ohtani"]);
  });

  test("two players give two surnames, in order", () => {
    expect(titleSurnames(of(["Shohei Ohtani", "Mike Trout"]))).toEqual(["Ohtani", "Trout"]);
  });

  test("a hyphenated surname stays whole", () => {
    expect(titleSurnames(of(["Mary Smith-Jones"]))).toEqual(["Smith-Jones"]);
  });

  test("a generational suffix is dropped", () => {
    expect(titleSurnames(of(["Ken Griffey Jr."]))).toEqual(["Griffey"]);
  });
});

// NEO-1099 (ruling 7; Jason: "it should generate 2026-27 and drop the 27 if it
// doesn't fit within our specifications").
describe("a split season", () => {
  const lebron: ListingCardInputs = {
    year: "2026",
    manufacturer: "Topps",
    setName: "Topps Flagship",
    splitSeason: true,
    titleLevels: [{ name: "Base", base: true }],
    playerNames: ["LeBron James"],
    cardNumber: "239",
    sport: "Basketball",
    teamNames: ["Los Angeles Lakers"],
    teamSplits: [{ location: "Los Angeles", name: "Lakers" }],
  };

  test("the title says both years, and nothing reads the year as left out", () => {
    const a = assessListingTitle(lebron);
    expect(a.title).toBe("2026-27 Topps Flagship Base LeBron James #239 Los Angeles Lakers Basketball");
    expect(a.dropped).toEqual([]);
    expect(leftOutOfTitle(lebron, a.title)).toEqual([]);
    expect(titleDescription(lebron)).toBe("2026-27 Topps Flagship");
    expect(generateListingTitle({ ...lebron, year: "1999" })).toMatch(/^1999-00 Topps /);
  });

  test("a long title falls back to the one year, quietly", () => {
    const long: ListingCardInputs = {
      ...lebron,
      titleLevels: [{ name: "Chrome Orange Sparkle Refractor", typeName: "Parallels" }],
      playerNames: ["Shai Gilgeous-Alexander"],
      printRun: 25,
    };
    const a = assessListingTitle(long);
    expect(a.title).toBe(
      "2026 Topps Flagship Chrome Orange Sparkle Refractor Shai Gilgeous-Alexander /25",
    );
    // Step 3 is neither a Tidy Up step nor a word anyone is shown as left out.
    expect(a.tidyUpSteps).toEqual([16, 18]);
    expect(leftOutOfTitle(long, a.title)).toEqual(["Los Angeles Lakers", "#239"]);
  });

  test("the season's end goes at step 3, before a team's location or the sport", () => {
    const celtic: ListingCardInputs = {
      ...lebron,
      setName: "Topps Chrome",
      titleLevels: undefined,
      playerNames: ["Bo " + "x".repeat(29)],
      cardNumber: "7",
      teamNames: ["Boston Celtics"],
      teamSplits: [{ location: "Boston", name: "Celtics" }],
    };
    expect(generateListingTitle(celtic)).toBe(
      `2026 Topps Chrome Bo ${"x".repeat(29)} #7 Boston Celtics Basketball`,
    );
  });

  test("the season's end goes (step 3) before \"Variation:\" shortens (step 4)", () => {
    const player = "Bo " + "x".repeat(37);
    const varied: ListingCardInputs = {
      year: "2026",
      manufacturer: "Topps",
      setName: "Topps Chrome",
      splitSeason: true,
      playerNames: [player],
      cardNumber: "7",
      cardVariation: "Sliding",
    };
    expect(generateListingTitle(varied)).toBe(
      `2026 Topps Chrome ${player} #7 Variation: Sliding`,
    );
  });

  test("a saved set name is used as typed", () => {
    const boxed: ListingCardInputs = {
      ...lebron,
      setShortName: "2026 Saved Name",
      titleLevels: [{ name: "Chrome Orange Sparkle Refractor Wave Prismatic", typeName: "Parallels" }],
      printRun: 25,
    };
    const a = assessListingTitle(boxed);
    expect(a.shortNameUsed).toBe(true);
    expect(a.title).toMatch(/^2026 Saved Name LeBron James /);
  });

  test("the old build knows none of it, so its titles stay the builder's own", () => {
    const old = preNeo1099Inputs(lebron);
    expect(old.splitSeason).toBeUndefined();
    const written = "2026 Topps Flagship Base LeBron James #239 Los Angeles Lakers Basketball";
    expect(generateListingTitle(old)).toBe(written);
    expect(earlierBuildInputs(lebron).map((i) => generateListingTitle(i))).toContain(written);
  });
});

// NEO-1099 (ruling 5): a high school team shortens to its school, like a college.
describe("a high school team", () => {
  const lawrence: ListingCardInputs = {
    year: "2026",
    manufacturer: "Leaf",
    setName: "Leaf Optichrome",
    sport: "Football",
    titleLevels: [{ name: "Gold Wave", typeName: "Parallels" }],
    playerNames: ["Neimann Lawrence"],
    cardNumber: "BA-NL1",
    teamNames: ["American Heritage Patriots"],
    teamSplits: [{ location: "American Heritage", name: "Patriots", highSchool: true }],
  };

  test("keeps the school and drops the mascot", () => {
    const a = assessListingTitle(lawrence);
    expect(a.title).toBe("2026 Leaf Optichrome Gold Wave Neimann Lawrence #BA-NL1 American Heritage");
    expect(a.dropped).toEqual([]);
  });

  test("the old build kept the mascot", () => {
    const old = preNeo1099Inputs(lawrence);
    expect(old.teamSplits).toEqual([{ location: "American Heritage", name: "Patriots" }]);
    expect(generateListingTitle(old)).toBe(
      "2026 Leaf Optichrome Gold Wave Neimann Lawrence #BA-NL1 Patriots Football",
    );
  });
});
