/**
 * NEO-693 — a card's chips are the one record of its traits, and the title and
 * the description say them. Jason, 2026-11-29:
 *
 *   - Q1: Reprint right after the number, never cut; Case Hit after SP, cut
 *     just before SP; a description line each.
 *   - Q2: every other chip (ERR, UER, EXCH, FY ...) closes the title, as
 *     stored, and goes first (a quiet cut: row 0, before Base); each shows in
 *     the description as an attribute.
 *   - Q3: Prospect is a chip with a "Prospect Card." line, never in the title.
 *   - AU gives AUTO with or without a format.
 *   - The variation's cut rows (1.5, 11.5, 17.5) are in
 *     `generateListing.titleLevels.test.ts`.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  generateListingDescription,
  leftOutOfTitle,
  preNeo693Inputs,
  readsAsGeneratedDescription,
  type ListingCardInputs,
} from "./generateListing";
import { LISTING_TITLE_MAX } from "./listingLimits";

const ichiro = { year: "2001", cardNumber: "7", playerNames: ["Ichiro"] };

/** Pads the set name so the FULL (uncut) title is exactly `fullLength`. */
function atFullLength(inputs: ListingCardInputs, fullLength: number): ListingCardInputs {
  const build = (pad: string) => ({ ...inputs, setName: pad });
  const base = assessListingTitle(build("S")).title;
  return build("S".padEnd(1 + fullLength - base.length, "x"));
}

describe("AU gives AUTO with or without a format", () => {
  test("no format known: AUTO in the title, one plain line in the description", () => {
    const inputs = { ...ichiro, setName: "Chrome", isAutograph: true };
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7 AUTO");
    expect(generateListingDescription(inputs).split("\n")).toContain("Autographed (AUTO).");
  });

  test("a format adds to the line", () => {
    const inputs = { ...ichiro, setName: "Chrome", isAutograph: true, autographed: "On Card" };
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7 AUTO");
    expect(generateListingDescription(inputs).split("\n")).toContain("Autographed (AUTO), On Card.");
  });

  test("\"None\" is no format, and no format alone is no autograph", () => {
    const none = { ...ichiro, setName: "Chrome", isAutograph: true, autographed: "None" };
    expect(generateListingDescription(none).split("\n")).toContain("Autographed (AUTO).");
    expect(assessListingTitle({ ...ichiro, setName: "Chrome" }).title).toBe("2001 Chrome Ichiro #7");
  });

  test("a caller with only the format still reads as autographed", () => {
    expect(assessListingTitle({ ...ichiro, setName: "Chrome", autographed: "Sticker/Label" }).title).toBe(
      "2001 Chrome Ichiro #7 AUTO",
    );
  });
});

describe("Reprint and Case Hit (Jason, Q1)", () => {
  const base = { ...ichiro, setName: "Chrome" };

  test("Reprint follows the number, ahead of AUTO; Case Hit follows SP, ahead of the team", () => {
    const title = assessListingTitle({
      ...base,
      isReprint: true,
      isCaseHit: true,
      isAutograph: true,
      isRookie: true,
      shortPrint: "SP",
      teamNames: ["Seattle Mariners"],
    }).title;
    expect(title).toBe("2001 Chrome Ichiro #7 Reprint AUTO RC SP Case Hit Seattle Mariners Rookie");
  });

  test("Reprint is never cut: it stays after the number, and after the players once the number goes", () => {
    const a = assessListingTitle(
      atFullLength({ ...ichiro, isReprint: true, isRookie: true, shortPrint: "SP" }, 150),
    );
    expect(a.title).toContain("Reprint");
    expect(a.title).toMatch(/ Reprint$| Reprint /);
    const noNumber = assessListingTitle(
      atFullLength({ ...ichiro, isReprint: true, teamNames: ["Seattle Mariners"] }, 150),
    );
    expect(noNumber.title).toMatch(/Ichiro Reprint$/);
    expect(noNumber.dropped).toContain("#7");
    expect(noNumber.dropped).not.toContain("Reprint");
  });

  test("Case Hit goes just before SP, and both go before RELIC", () => {
    // No number on this card, so the number (row 13) is not what goes first.
    const inputs = {
      year: "2001",
      cardNumber: "",
      playerNames: ["Ichiro"],
      isCaseHit: true,
      shortPrint: "SP",
      isRelic: true,
    };
    // Over by a little: only Case Hit goes (row 15.5).
    const a = assessListingTitle(atFullLength(inputs, 80 + " Case Hit".length));
    expect(a.title).not.toContain("Case Hit");
    expect(a.title).toContain(" SP");
    expect(a.dropped).toEqual(["Case Hit"]);
    expect(a.tidyUp).toBe(true);
    // Over by more: SP goes next (row 16).
    const b = assessListingTitle(atFullLength(inputs, 80 + " Case Hit SP".length));
    expect(b.title).not.toMatch(/Case Hit|\bSP\b/);
    expect(b.title).toContain("RELIC");
    expect(b.dropped).toEqual(["Case Hit", "SP"]);
  });

  test("a title left without them lists them as left out; one that says them does not", () => {
    const inputs = { ...base, isReprint: true, isCaseHit: true };
    expect(leftOutOfTitle(inputs, "2001 Chrome Ichiro #7")).toEqual(["Reprint", "Case Hit"]);
    expect(leftOutOfTitle(inputs, "2001 Chrome Ichiro #7 Reprint Case Hit")).toEqual([]);
  });

  test("a description line each", () => {
    const lines = generateListingDescription({ ...base, isReprint: true, isCaseHit: true }).split("\n");
    expect(lines).toContain("Reprint Card.");
    expect(lines).toContain("Case Hit Card.");
  });
});

describe("Prospect (Jason, Q3): a description line, never in the title", () => {
  const inputs = { ...ichiro, setName: "Chrome", isProspect: true };
  test("title unchanged", () => {
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7");
    expect(leftOutOfTitle(inputs, "2001 Chrome Ichiro #7")).toEqual([]);
  });
  test("\"Prospect Card.\"", () => {
    expect(generateListingDescription(inputs).split("\n")).toContain("Prospect Card.");
  });
});

describe("the other chips close the title and go first (Jason, Q2)", () => {
  const base = { ...ichiro, setName: "Chrome" };

  test("as stored, after the sport, ERR UER EXCH FY and the rest", () => {
    expect(
      assessListingTitle({
        ...base,
        isRookie: true,
        teamNames: ["Seattle Mariners"],
        sport: "Baseball",
        otherAttributes: ["UER", "ERR", "EXCH", "FY", "IA"],
      }).title,
    ).toBe("2001 Chrome Ichiro #7 RC Seattle Mariners Rookie Baseball UER ERR EXCH FY IA");
  });

  test("row 0, quiet: last token first, one at a time, no Tidy Up, never left out", () => {
    const inputs = { ...base, otherAttributes: ["UER", "EXCH", "FY"] };
    const full = assessListingTitle(inputs).title;
    expect(full).toBe("2001 Chrome Ichiro #7 UER EXCH FY");
    const padded = (extra: number) => assessListingTitle(atFullLength(inputs, 80 + extra));
    const one = padded(" FY".length);
    expect(one.title).toMatch(/Ichiro #7 UER EXCH$/);
    const two = padded(" FY EXCH".length);
    expect(two.title).toMatch(/Ichiro #7 UER$/);
    const three = padded(" FY EXCH UER".length);
    expect(three.title).toMatch(/Ichiro #7$/);
    for (const a of [one, two, three]) {
      expect(a.dropped).toEqual([]);
      expect(a.tidyUp).toBe(false);
      expect(a.coreFits).toBe(true);
    }
  });

  test("a chip cut before Base: the Base word stays while a chip can go instead", () => {
    const inputs = atFullLength(
      {
        ...ichiro,
        titleLevels: [{ name: "Base", base: true }],
        otherAttributes: ["EXCH"],
      },
      80 + " EXCH".length,
    );
    const a = assessListingTitle(inputs);
    expect(a.title).toContain("Base");
    expect(a.title).not.toContain("EXCH");
  });

  test("refilled last: a shorter chip comes back where a longer, more valuable token cannot", () => {
    // 80 + 4 with a "Rookie" (row 9) and a "UER": after row 0 and row 9 the
    // title fits; the refill offers Rookie first (it does not fit), then UER.
    const inputs = atFullLength(
      { ...ichiro, isRookie: true, teamNames: ["Seattle Mariners"], otherAttributes: ["UER"] },
      95,
    );
    const a = assessListingTitle(inputs);
    expect(a.title.length).toBeLessThanOrEqual(LISTING_TITLE_MAX);
    expect(a.dropped).not.toContain("UER");
  });
});

describe("description lines for every other chip (Jason, Q2)", () => {
  const lines = (inputs: Partial<ListingCardInputs>) =>
    generateListingDescription({ ...ichiro, setName: "Chrome", ...inputs }).split("\n");

  test("ERR and UER carry their detail; the chip is not printed again from the other list", () => {
    const err = lines({ otherAttributes: ["ERR"], cardError: "Name misspelled" });
    expect(err).toContain("Error card (ERR): Name misspelled.");
    expect(err.filter((l) => /ERR/.test(l))).toHaveLength(1);
    const uer = lines({ otherAttributes: ["UER"], cardError: "Wrong birth year." });
    expect(uer).toContain("Uncorrected error (UER): Wrong birth year.");
    expect(uer.filter((l) => /UER/.test(l))).toHaveLength(1);
  });

  test("with no detail, the label alone", () => {
    expect(lines({ otherAttributes: ["ERR"] })).toContain("Error card (ERR).");
    expect(lines({ otherAttributes: ["UER"], cardError: "  " })).toContain("Uncorrected error (UER).");
  });

  test("a second error chip gets the label alone; the detail belongs to the first", () => {
    const both = lines({ otherAttributes: ["UER", "ERR"], cardError: "Wrong year" });
    expect(both).toContain("Uncorrected error (UER): Wrong year.");
    expect(both).toContain("Error card (ERR).");
  });

  test("EXCH, FY and any other chip", () => {
    const all = lines({ otherAttributes: ["EXCH", "FY", "IA"] });
    expect(all).toContain("Exchange card (EXCH).");
    expect(all).toContain("First Year (FY).");
    expect(all).toContain("Attribute: IA.");
  });

  test("the lines sit after Short Print and before the team", () => {
    const all = lines({
      shortPrint: "SP",
      isCaseHit: true,
      isProspect: true,
      otherAttributes: ["FY"],
      teamNames: ["Seattle Mariners"],
    });
    const at = (needle: string) => all.findIndex((l) => l.includes(needle));
    expect(at("Short Print")).toBeLessThan(at("Case Hit"));
    expect(at("Case Hit")).toBeLessThan(at("Prospect"));
    expect(at("Prospect")).toBeLessThan(at("First Year"));
    expect(at("First Year")).toBeLessThan(at("Team:"));
  });

  test("every line reads back as the builder's own", () => {
    const text = generateListingDescription({
      ...ichiro,
      setName: "Chrome",
      isAutograph: true,
      isRookie: true,
      isRelic: true,
      shortPrint: "SSP",
      isReprint: true,
      isCaseHit: true,
      isProspect: true,
      isVariation: true,
      otherAttributes: ["ERR", "UER", "EXCH", "FY", "IA"],
      cardError: "Name misspelled",
      teamNames: ["Seattle Mariners"],
    });
    expect(readsAsGeneratedDescription(text)).toBe(true);
    for (const withName of [{}, { cardVariation: "Sliding" }]) {
      expect(
        readsAsGeneratedDescription(
          generateListingDescription({ ...ichiro, isAutograph: true, isVariation: true, ...withName }),
        ),
      ).toBe(true);
    }
  });
});

describe("a variation's description line (Jason, 2026-11-29)", () => {
  const lines = (inputs: Partial<ListingCardInputs>) =>
    generateListingDescription({ ...ichiro, setName: "Chrome", ...inputs }).split("\n");

  test("\"Variation: Sliding.\" with a name, \"Variation.\" without one", () => {
    expect(lines({ cardVariation: "Sliding" })).toContain("Variation: Sliding.");
    expect(lines({ isVariation: true })).toContain("Variation.");
    expect(lines({ isVariation: true, cardVariation: "  " })).toContain("Variation.");
    expect(lines({})).not.toContain("Variation.");
  });

  test("a name that ends in a full stop gets no second one", () => {
    expect(lines({ cardVariation: "Jr." })).toContain("Variation: Jr.");
  });
});

describe("a variation name the title already says (production's \"already said\")", () => {
  test("reads \"Variation\" alone, never the name twice", () => {
    const inputs: ListingCardInputs = {
      ...ichiro,
      setName: "Chrome Sliding",
      cardVariation: "Sliding",
      isVariation: true,
    };
    const title = assessListingTitle(inputs).title;
    expect(title).toBe("2001 Chrome Sliding Ichiro #7 Variation");
  });

  test("a name the title does not say keeps \"Variation: name\"", () => {
    const inputs: ListingCardInputs = { ...ichiro, cardVariation: "Sliding", isVariation: true };
    expect(assessListingTitle(inputs).title).toContain("Variation: Sliding");
  });
});

describe("preNeo693Inputs: what the builder wrote before the chips were the record", () => {
  test("the variation reads verbatim and is never cut; the Base word stays", () => {
    const inputs: ListingCardInputs = {
      ...ichiro,
      setName: "Chrome",
      titleLevels: [{ name: "Base", base: true }],
      cardVariation: "Sliding",
      isVariation: true,
    };
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7 Variation: Sliding");
    expect(assessListingTitle(preNeo693Inputs(inputs)).title).toBe(
      "2001 Chrome Base Ichiro #7 Sliding",
    );
  });

  test("the traits that had no text of their own say nothing", () => {
    const inputs: ListingCardInputs = {
      ...ichiro,
      setName: "Chrome",
      isReprint: true,
      isCaseHit: true,
      isProspect: true,
      isVariation: true,
      isAutograph: true,
      otherAttributes: ["UER", "FY"],
      cardError: "x",
    };
    const old = preNeo693Inputs(inputs);
    expect(assessListingTitle(old).title).toBe("2001 Chrome Ichiro #7");
    expect(generateListingDescription(old).split("\n")).toEqual([
      "2001 Chrome card of Ichiro, #7.",
    ]);
  });

  test("an autograph with a format, and a named variation, are said as before", () => {
    const old = preNeo693Inputs({
      ...ichiro,
      setName: "Chrome",
      isAutograph: true,
      autographed: "On Card",
      cardVariation: "Sliding",
    });
    expect(assessListingTitle(old).title).toBe("2001 Chrome Ichiro #7 AUTO Sliding");
    expect(generateListingDescription(old).split("\n")).toEqual([
      "2001 Chrome card of Ichiro, #7.",
      "Variation: Sliding.",
      "Autographed (AUTO), On Card.",
    ]);
  });
});
