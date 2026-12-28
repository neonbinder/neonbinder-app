/**
 * NEO-272 — the title source chips, and the manufacturer row that must not
 * appear among them.
 *
 * `titleSourceChips` is a pure function, so it is tested as one: the two
 * component suites that render it (`TitleFixer.test.tsx`,
 * `CardDetailPanel.titleLimits.test.tsx`) pin what the chip ROW looks like in
 * each dialog, which is a different question from which chips a given set of
 * inputs produces and in what order. Ordering is the part with no natural home
 * over there — asserting fourteen chips through a rendered `<ul>` would test
 * the markup twice and the function once.
 *
 * The negative case is the point of the file. When NB has not identified a
 * set's brand, the set hangs off the marketplace's all-brands filter option —
 * a row that names no maker — the generator spends no title characters on it,
 * and the chips exist to tell an operator where the characters went. So a
 * Maker chip for one is a lie in the one place an operator goes to trust it.
 * It is suppressed off an NB flag on the row, never off the manufacturer's
 * name: that name is a marketplace filter label NB does not own and it decides
 * nothing (CLAUDE.md, product invariant 4), which is why nothing in this file
 * knows what such a row is called, and nothing in the module under test can be
 * made to care by renaming one.
 *
 * `.test.tsx`, not `.test.ts`: `vitest.include.mjs` collects components tests
 * as `components/ ** / *.test.tsx` only, and a `.test.ts` here would never run.
 * Same note as `baseRole.test.tsx`, same reason.
 */

import { describe, expect, it } from "vitest";

import { assessListingTitle, leftOutOfTitle } from "../../convex/features/generateListing";
import { chipShowsLabel, titleSourceChips } from "./useTitlePreview";

type PreviewInputs = Parameters<typeof titleSourceChips>[0];

/**
 * A preview carrying one of everything, so a suppressed chip shows up as a
 * hole in a known sequence rather than as a shorter list of unknown shape.
 */
function fullInputs(overrides: Partial<PreviewInputs> = {}): PreviewInputs {
  return {
    cardNumber: "300b",
    playerNames: ["Julio Rodriguez"],
    year: "2024",
    manufacturer: "Topps",
    setName: "Chrome",
    parallelName: "Refractor",
    isRookie: true,
    isRelic: true,
    autographed: "AUTO",
    shortPrint: "SSP",
    printRun: 199,
    cardVariation: "Wearing sunglasses",
    teamNames: ["Seattle Mariners"],
    sport: "Baseball",
    ...overrides,
  };
}

/** `["Year", "Maker", …]` — what the row reads like, left to right. */
const labels = (inputs: PreviewInputs): string[] =>
  titleSourceChips(inputs).map((c) => c.label);

/** `["Year:2024", …]` — labels AND values, for the unchanged-chips guard. */
const pairs = (inputs: PreviewInputs): string[] =>
  titleSourceChips(inputs).map((c) => `${c.label}:${c.value}`);

/** NEO-535 — the title's own order: the description (parallel included), then the card. */
const FULL_ORDER = [
  "Year",
  "Maker",
  "Set",
  "Parallel",
  "Player",
  "Number",
  "Auto",
  "Relic",
  "Print run",
  "Variation",
  "Rookie",
  "Short print",
  "Team",
  "Sport",
];

describe("titleSourceChips: a card with no number (NEO-1075)", () => {
  it.each(["NNO", "#NNO", "nno."])("has no Number chip for %s, as its title has none", (cardNumber) => {
    expect(labels(fullInputs({ cardNumber }))).toEqual(FULL_ORDER.filter((l) => l !== "Number"));
  });
});

describe("titleSourceChips — the Maker chip (NEO-272)", () => {
  it("shows the maker when it is a real manufacturer", () => {
    const chips = titleSourceChips(fullInputs({ manufacturerBrandUnknown: false }));

    expect(chips).toContainEqual({ label: "Maker", value: "Topps" });
    expect(chips.map((c) => c.label)).toEqual(FULL_ORDER);
  });

  it("omits the maker when NB has not identified the set's brand", () => {
    const chips = titleSourceChips(fullInputs({ manufacturerBrandUnknown: true }));

    expect(chips.some((c) => c.label === "Maker")).toBe(false);
    // And not merely blanked or emptied: the name must not reach the row by
    // any label, since the generator never put it in the title.
    expect(chips.some((c) => c.value === "Topps")).toBe(false);
  });

  it("suppresses ONLY the maker — every other chip keeps its order and value", () => {
    const real = fullInputs({ manufacturerBrandUnknown: false });
    const brandUnknown = fullInputs({ manufacturerBrandUnknown: true });

    expect(labels(brandUnknown)).toEqual(FULL_ORDER.filter((l) => l !== "Maker"));
    // The strongest form of "nothing else moved": the surviving chips are the
    // real-manufacturer row with exactly one entry removed, values included.
    expect(pairs(brandUnknown)).toEqual(pairs(real).filter((p) => !p.startsWith("Maker:")));
  });

  it("treats a preview that predates the flag as a real manufacturer", () => {
    // A browser holding this bundle can be reading an older deploy whose
    // `previewListingTitle` never returned the field. That preview's title DID
    // spend characters on its maker, so the chip belongs — and reading an
    // absent flag must not throw inside a modal dialog either way.
    const legacy = fullInputs();
    expect("manufacturerBrandUnknown" in legacy).toBe(false);

    expect(() => titleSourceChips(legacy)).not.toThrow();
    expect(titleSourceChips(legacy)).toContainEqual({ label: "Maker", value: "Topps" });
    expect(labels(legacy)).toEqual(FULL_ORDER);
  });

  it("renders no Maker chip when there is no manufacturer at all, flag or not", () => {
    // The pre-existing behaviour, restated so the new branch cannot be read as
    // the only way a Maker chip goes missing.
    for (const flag of [undefined, false, true]) {
      const chips = titleSourceChips(
        fullInputs({ manufacturer: undefined, manufacturerBrandUnknown: flag }),
      );
      expect(chips.some((c) => c.label === "Maker")).toBe(false);
      expect(chips.map((c) => c.label)).toEqual(FULL_ORDER.filter((l) => l !== "Maker"));
    }
  });

  it("keeps the flag out of the chips — it is a role, not a fact about the card", () => {
    // It never renders as a chip of its own under any label: the operator is
    // shown what the title was built from, not the reason a maker is missing.
    const chips = titleSourceChips(fullInputs({ manufacturerBrandUnknown: true }));
    expect(chips.every((c) => c.value !== "true")).toBe(true);
    expect(chips.length).toBe(FULL_ORDER.length - 1);
  });
});

describe("titleSourceChips — the insert and Set name in titles (NEO-335, NEO-535)", () => {
  it("an insert's name gets its own chip, right after the set", () => {
    expect(labels(fullInputs({ insertName: "Hologram" })).slice(0, 4)).toEqual([
      "Year",
      "Maker",
      "Set",
      "Insert",
    ]);
  });

  it("a box value the title USED replaces the whole description: year, maker, set, insert, parallel", () => {
    const inputs = fullInputs({
      manufacturer: "Upper Deck",
      setName: "Collector's Choice Extraordinarily Photographic Sapphire",
      insertName: "Hologram Heroes",
      setShortName: "Upper Deck Hologram",
    });
    const chips = pairs(inputs);
    expect(chips).toContain("Set name in titles:Upper Deck Hologram");
    expect(labels(inputs)[0]).toBe("Set name in titles");
    for (const gone of ["Year", "Maker", "Set", "Insert", "Parallel"]) {
      expect(labels(inputs)).not.toContain(gone);
    }
  });

  it("a box value the title did not need gets no chip; the full names keep theirs", () => {
    const inputs = fullInputs({
      playerNames: ["A"],
      setShortName: "Topps C",
      // A short title: everything fits whole, so the builder never reaches for it.
      cardVariation: undefined,
      teamNames: [],
      parallelName: undefined,
      printRun: undefined,
    });
    expect(labels(inputs)).toContain("Set");
    expect(labels(inputs)).not.toContain("Set name in titles");
  });

  describe("NEO-714: the print run that is not numbered", () => {
    it("is its own chip, valued 'PR 25812', right after Print run", () => {
      const chips = titleSourceChips(fullInputs({ unnumberedPrintRun: 25812 }));
      const at = chips.findIndex((c) => c.label === "Print run (not numbered)");
      expect(at).toBeGreaterThan(0);
      expect(chips[at].value).toBe("PR 25812");
      expect(chips[at - 1].label).toBe("Print run");
      expect(chips[at - 1].value).toBe("/199");
    });

    it("never turns the numbered chip into a PR or the reverse", () => {
      const only = pairs(fullInputs({ printRun: undefined, unnumberedPrintRun: 25812 }));
      expect(only).toContain("Print run (not numbered):PR 25812");
      expect(only.some((p) => p.startsWith("Print run:"))).toBe(false);
    });

    it("a card without one has no such chip", () => {
      expect(labels(fullInputs())).not.toContain("Print run (not numbered)");
    });
  });

  describe("NEO-535: a chip with no real value is not drawn", () => {
    it("a base card's 'Base' parallel gets no Parallel chip, in either case or number", () => {
      for (const parallelName of ["Base", "base", "Bases"]) {
        expect(labels(fullInputs({ parallelName, insertName: "Future Stars" }))).not.toContain(
          "Parallel",
        );
      }
      // A real parallel keeps its chip.
      expect(pairs(fullInputs({ parallelName: "Gold Refractor" }))).toContain(
        "Parallel:Gold Refractor",
      );
    });

    it("'None' is not an autograph and not a short print", () => {
      const inputs = fullInputs({ autographed: "None", shortPrint: "None" });
      expect(labels(inputs)).not.toContain("Auto");
      expect(labels(inputs)).not.toContain("Short print");
      expect(pairs(fullInputs({ autographed: "On Card" }))).toContain("Auto:On Card");
    });
  });
});

describe("titleSourceChips — chips are the card's traits (NEO-693)", () => {
  it("AU with no format still draws an AUTO chip", () => {
    const inputs = fullInputs({ isAutograph: true, autographed: "None" });
    expect(pairs(inputs)).toContain("Auto:AUTO");
  });

  it("AU with a format says the format", () => {
    const inputs = fullInputs({ isAutograph: true, autographed: "On Card" });
    expect(pairs(inputs)).toContain("Auto:On Card");
  });

  it("Reprint follows the number; Case Hit follows the short print", () => {
    const order = labels(fullInputs({ isReprint: true, isCaseHit: true }));
    expect(order.indexOf("Reprint")).toBe(order.indexOf("Number") + 1);
    expect(order.indexOf("Case hit")).toBe(order.indexOf("Short print") + 1);
  });

  it("a variation with no name still draws a Variation chip", () => {
    const inputs = fullInputs({ cardVariation: undefined, isVariation: true });
    expect(pairs(inputs)).toContain("Variation:Variation");
    expect(pairs(fullInputs({ isVariation: true }))).toContain(
      "Variation:Wearing sunglasses",
    );
  });

  it("every other chip closes the row, one each, as stored", () => {
    const chips = pairs(fullInputs({ otherAttributes: ["UER", "EXCH"] }));
    expect(chips.slice(-2)).toEqual(["Attribute:UER", "Attribute:EXCH"]);
  });

  it("a tag with a chip is built into the title as the chip, once however many tags share it (NEO-915)", () => {
    const attributeTags = [
      { token: "TC", meaning: { chip: "TC", name: "Team Card" } },
      { token: "LL", meaning: { chip: "LL", name: "League Leaders" } },
      { token: "LEAD", meaning: { chip: "ll" } },
      { token: "1ST", meaning: { chip: "1st", name: "First Card" } },
    ];
    const chips = pairs(
      fullInputs({ otherAttributes: ["UER", "TC", "LL", "LEAD", "1ST", "MGR"], attributeTags }),
    );
    expect(chips.slice(-5)).toEqual([
      "Attribute:UER",
      "Attribute:TC",
      "Attribute:LL",
      "Attribute:1st",
      "Attribute:MGR",
    ]);
  });

  it("a chip the vocabulary does not define is the raw token, as the title builds it (NEO-915)", () => {
    const chips = pairs(fullInputs({ otherAttributes: ["TC"], attributeTags: [] }));
    expect(chips.slice(-1)).toEqual(["Attribute:TC"]);
  });

  it("Prospect is never a title chip", () => {
    expect(labels(fullInputs({ isProspect: true }))).not.toContain("Prospect");
  });
});

describe("chipShowsLabel — no doubled label and value (NEO-693)", () => {
  it("drops the label when the value is the same word, whatever its case", () => {
    expect(chipShowsLabel({ label: "Variation", value: "Variation" })).toBe(false);
    expect(chipShowsLabel({ label: "Auto", value: "AUTO" })).toBe(false);
    expect(chipShowsLabel({ label: "Relic", value: "RELIC" })).toBe(false);
  });

  it("keeps the label when the value says something else", () => {
    expect(chipShowsLabel({ label: "Variation", value: "Sliding" })).toBe(true);
    expect(chipShowsLabel({ label: "Auto", value: "On Card" })).toBe(true);
    expect(chipShowsLabel({ label: "Player", value: "Ichiro" })).toBe(true);
  });
});

describe("the preview's inputs keep the card-tag vocabulary (NEO-743)", () => {
  const tagged = (attributeTags?: PreviewInputs["attributeTags"]) =>
    pairs(fullInputs({ otherAttributes: ["BKS", "ZZ"], ...(attributeTags ? { attributeTags } : {}) }));

  it("an unknown tag stays a chip, as it always was", () => {
    expect(tagged().filter((p) => p.endsWith(":BKS") || p.endsWith(":ZZ")).length).toBe(2);
  });

  it("a tag with a name only and a tag with neither leave the chips", () => {
    const rows = tagged([
      { token: "BKS", meaning: { name: "Black Star" } },
      { token: "ZZ", meaning: {} },
    ]);
    expect(rows.some((p) => p.endsWith(":BKS") || p.endsWith(":ZZ"))).toBe(false);
  });

  it("a tag with a chip says the chip, not the tag's own text", () => {
    const rows = tagged([
      { token: "BKS", meaning: { chip: "BS", name: "Black Star" } },
      { token: "ZZ", meaning: { chip: "BS" } },
    ]);
    expect(rows.filter((p) => p.startsWith("Attribute:"))).toEqual(["Attribute:BS"]);
  });
});

describe("titleSourceChips — a named card reads like its title (NEO-742)", () => {
  const playerChips = (inputs: PreviewInputs) =>
    titleSourceChips(inputs)
      .filter((c) => c.label === "Player")
      .map((c) => c.value);

  it("a name with extra information is one Card name chip and no Player chip", () => {
    const chips = titleSourceChips(
      fullInputs({ playerNames: ["Kip X"], subjectName: "Carl Bodureau" }),
    );

    expect(chips.filter((c) => c.label === "Card name")).toEqual([
      { label: "Card name", value: "Carl Bodureau" },
    ]);
    expect(chips.some((c) => c.label === "Player")).toBe(false);
    expect(chips.some((c) => c.value === "Kip X")).toBe(false);
    // It sits where the players did.
    expect(chips.map((c) => c.label)).toEqual(
      FULL_ORDER.map((l) => (l === "Player" ? "Card name" : l)),
    );
  });

  it("a name that says more than the players is whole, whatever the players are", () => {
    const chips = titleSourceChips(
      fullInputs({ playerNames: ["Pete Rose"], subjectName: "Pete Rose MGR" }),
    );

    expect(chips).toContainEqual({ label: "Card name", value: "Pete Rose MGR" });
    expect(playerChips(fullInputs({ playerNames: ["Pete Rose"], subjectName: "Pete Rose MGR" }))).toEqual([]);
  });

  it("a people-only name is Player chips for the parts the title prints, not the NB names", () => {
    const inputs = fullInputs({
      playerNames: ["Dwight Gooden", "Darryl Strawberry"],
      printedPlayerNames: ["Doc Gooden", "Straw"],
      subjectName: "Doc Gooden & Straw",
    });

    expect(playerChips(inputs)).toEqual(["Doc Gooden", "Straw"]);
    expect(titleSourceChips(inputs).some((c) => c.label === "Card name")).toBe(false);
  });

  it("every people-only part is a chip, in card order, even one the length cut drops", () => {
    const inputs = fullInputs({
      playerNames: ["Gunnar Henderson", "Ken Griffey Jr.", "Julio Rodriguez", "Pete Alonso"],
      subjectName:
        "Gunnar Henderson & Ken Griffey Jr. & Julio Rodriguez & Pete Alonso",
      setName: "Topps Chrome Update Series Rainbow Foil Edition Extra Long",
      cardVariation: "Wearing sunglasses and a very long variation description here",
    });

    // Every part keeps its chip, in card order; one the cut drops also shows
    // in the left-out pills, as on main.
    expect(playerChips(inputs)).toEqual(inputs.subjectName!.split(" & "));
    expect(leftOutOfTitle(inputs, assessListingTitle(inputs).title).length).toBeGreaterThan(0);
  });

  it("no card name gives the players, in today's order", () => {
    const noName = fullInputs({ playerNames: ["A One", "B Two"] });
    expect(labels(noName)).toEqual(
      FULL_ORDER.flatMap((l) => (l === "Player" ? ["Player", "Player"] : [l])),
    );
    expect(playerChips(noName)).toEqual(["A One", "B Two"]);
    // A placeholder is no name.
    const placeholder = fullInputs({ playerNames: ["A One"], subjectName: "Card #4" });
    expect(labels(placeholder)).toEqual(FULL_ORDER);
    expect(playerChips(placeholder)).toEqual(["A One"]);
  });
});
