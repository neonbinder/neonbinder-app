/**
 * NEO-693 — a card's chips are the one record of its traits, and the title and
 * the description say them. Jason, 2026-11-29:
 *
 *   - Q1: Reprint right after the number, never cut; Case Hit after SP, cut
 *     just before SP; a description line each.
 *   - Q2: every other chip (ERR, UER, FY ...) closes the title, as
 *     stored, and goes first (a quiet cut: step 1, before Base); each shows in
 *     the description as an attribute. EXCH is the exception on an
 *     autographed card (Jason, 2026-11-29: "EXCH sticks with AUTO"): it sits
 *     right after AUTO and is cut with it. Without AU it is an ordinary code.
 *     The cut codes are listed as left out to fit, and still send the card
 *     nowhere.
 *   - Q3: Prospect is a chip with a "Prospect Card." line, never in the title.
 *   - AU gives AUTO with or without a format.
 *   - The variation's cut steps (3, 16, 22) are in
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

/** As `atFullLength`, the set name keeping `words` (a word the title says). */
function atFullLengthSaying(
  words: string,
  inputs: ListingCardInputs,
  fullLength: number,
): ListingCardInputs {
  const build = (pad: string) => ({ ...inputs, setName: `${words} ${pad}` });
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

  // NEO-746 (Jason, 2026-12-06: "Case Hit should not be where it is"): Case Hit
  // and SP never send a card to Tidy Up. NEO-1099: Case Hit is step 14, SP
  // step 19, RELIC step 24.
  test("Case Hit goes first (step 14), then SP (19), and RELIC (24) after them, only RELIC Tidy Up", () => {
    // No number on this card, so the number (step 18) is not what goes first.
    const inputs = {
      year: "2001",
      cardNumber: "",
      playerNames: ["Ichiro"],
      isCaseHit: true,
      shortPrint: "SP",
      isRelic: true,
    };
    // Over by a little: only Case Hit goes (step 14).
    const a = assessListingTitle(atFullLength(inputs, 80 + " Case Hit".length));
    expect(a.title).not.toContain("Case Hit");
    expect(a.title).toContain(" SP");
    expect(a.dropped).toEqual(["Case Hit"]);
    expect(a.tidyUp).toBe(false);
    // Over by more: SP goes next. NEO-746: SP/SSP moved from after RELIC to
    // step 19. It was RELIC cut and SP kept.
    const b = assessListingTitle(atFullLength(inputs, 80 + " Case Hit SP".length));
    expect(b.title).not.toMatch(/Case Hit|\bSP\b/);
    expect(b.title).toMatch(/ Ichiro RELIC$/);
    expect(b.dropped).toEqual(["Case Hit", "SP"]);
    expect(b.tidyUp).toBe(false);
    // Over by more still: RELIC goes last of the three, and that is Tidy Up.
    const c = assessListingTitle(atFullLength(inputs, 80 + " Case Hit SP RELIC".length));
    expect(c.title).toMatch(/ Ichiro$/);
    expect(c.dropped).toEqual(["Case Hit", "SP", "RELIC"]);
    expect(c.tidyUp).toBe(true);
    expect(c.tidyUpSteps).toEqual([24]);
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

  test("as stored, after the sport, ERR UER FY and the rest; EXCH too when the card has no AU", () => {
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

  test("step 1, quiet: last token first, one at a time, no Tidy Up, no box text", () => {
    const inputs = { ...base, otherAttributes: ["UER", "ERR", "FY"] };
    const full = assessListingTitle(inputs).title;
    expect(full).toBe("2001 Chrome Ichiro #7 UER ERR FY");
    const padded = (extra: number) => assessListingTitle(atFullLength(inputs, 80 + extra));
    const one = padded(" FY".length);
    expect(one.title).toMatch(/Ichiro #7 UER ERR$/);
    const two = padded(" FY ERR".length);
    expect(two.title).toMatch(/Ichiro #7 UER$/);
    const three = padded(" FY ERR UER".length);
    expect(three.title).toMatch(/Ichiro #7$/);
    for (const a of [one, two, three]) {
      // The assessment's own list drives the box text and the cut-short flag.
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
        otherAttributes: ["FY"],
      },
      80 + " FY".length,
    );
    const a = assessListingTitle(inputs);
    expect(a.title).toContain("Base");
    expect(a.title).not.toContain("FY");
  });

  test("refilled last: a shorter chip comes back where a longer, more valuable token cannot", () => {
    // 80 + 4 with a "Rookie" (step 10) and a "UER": after steps 1 and 10 the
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

describe("EXCH sticks with AUTO (Jason, 2026-11-29)", () => {
  const base = { ...ichiro, setName: "Chrome", isAutograph: true };

  test("EXCH sits right after AUTO, ahead of RELIC, the run and RC; the other codes stay last", () => {
    expect(
      assessListingTitle({
        ...base,
        isRelic: true,
        printRun: 10,
        isRookie: true,
        otherAttributes: ["UER", "EXCH", "FY"],
      }).title,
    ).toBe("2001 Chrome Ichiro #7 AUTO EXCH RELIC /10 RC Rookie UER FY");
  });

  test("a title never says AUTO without EXCH, at any length", () => {
    const inputs = { ...base, otherAttributes: ["EXCH"] };
    const seen = new Set<string>();
    for (let length = 70; length <= 110; length++) {
      const a = assessListingTitle(atFullLength(inputs, length));
      const auto = /\bAUTO\b/.test(a.title);
      const exch = /\bEXCH\b/.test(a.title);
      expect(auto, `${length}: ${a.title}`).toBe(exch);
      seen.add(`${auto}`);
    }
    // Both outcomes occurred: the pair fits, and the pair is gone.
    expect([...seen].sort()).toEqual(["false", "true"]);
  });

  test("short, 90 and 95 characters", () => {
    const inputs = { ...base, otherAttributes: ["EXCH"] };
    const short = assessListingTitle(inputs);
    expect(short.title).toBe("2001 Chrome Ichiro #7 AUTO EXCH");
    expect(short.tidyUp).toBe(false);
    // 90: the number goes first (step 20), then AUTO with EXCH (step 27).
    const mid = assessListingTitle(atFullLength(inputs, 90));
    expect(mid.title).not.toMatch(/AUTO|EXCH/);
    expect(mid.tidyUp).toBe(true);
    const long = assessListingTitle(atFullLength(inputs, 95));
    expect(long.title).not.toMatch(/AUTO|EXCH/);
  });

  test("the other codes are cut first: at one over, UER goes and the pair stays", () => {
    const inputs = { ...base, otherAttributes: ["EXCH", "UER"] };
    const a = assessListingTitle(atFullLength(inputs, 80 + " UER".length));
    expect(a.title).toMatch(/Ichiro #7 AUTO EXCH$/);
    expect(a.tidyUp).toBe(false);
  });

  test("at exactly 81 the \"#\" goes before the pair does", () => {
    const a = assessListingTitle(atFullLength({ ...base, otherAttributes: ["EXCH"] }, 81));
    expect(a.title).toMatch(/Ichiro 7 AUTO EXCH$/);
  });

  test("a repeat AUTO (the title says autograph) is cut at step 4 and EXCH with it", () => {
    const inputs = atFullLengthSaying(
      "Autographs",
      { ...ichiro, isAutograph: true, otherAttributes: ["EXCH"] },
      85,
    );
    const a = assessListingTitle(inputs);
    expect(a.title).not.toMatch(/\bAUTO\b|EXCH/);
    expect(a.title).toContain("#7");
    expect(a.tidyUp).toBe(false);
  });

  // NEO-1099: "Signature" no longer moves AUTO ahead: the pair is step 26,
  // after the number (18) and RC (20).
  test("a title that says Signature cuts the pair no sooner: after the number (18) and RC (20), step 26", () => {
    const card = { ...ichiro, isAutograph: true, isRookie: true, otherAttributes: ["EXCH"] };
    const at = (n: number) => assessListingTitle(atFullLengthSaying("Signature", card, n));
    const number = at(90);
    expect(number.dropped).toEqual(["#7"]);
    expect(number.title).toMatch(/Ichiro AUTO EXCH RC$/);
    const rookie = at(92);
    expect(rookie.dropped).toEqual(["#7", "RC"]);
    expect(rookie.title).toMatch(/Ichiro AUTO EXCH$/);
    // At 100 the pair goes too, and RC comes back into its room.
    const a = at(100);
    expect(a.title).toMatch(/Ichiro RC$/);
    expect(a.dropped).toEqual(["#7", "AUTO"]);
    expect(a.tidyUpSteps).toEqual([18, 26]);
  });

  test("EXCH on a card without AU is an ordinary end-of-title code: step 1, cut first, listed, no Tidy Up", () => {
    const solo = { ...ichiro, setName: "Chrome", isRookie: true, otherAttributes: ["EXCH"] };
    expect(assessListingTitle(solo).title).toBe("2001 Chrome Ichiro #7 RC Rookie EXCH");
    // One over: EXCH goes before anything else (RC stays), with no Tidy Up.
    const inputs = atFullLength(solo, 80 + " EXCH".length);
    const a = assessListingTitle(inputs);
    expect(a.title).toMatch(/Ichiro #7 RC Rookie$/);
    expect(a.title).not.toContain("EXCH");
    expect(a.tidyUp).toBe(false);
    expect(a.dropped).toEqual([]);
    expect(leftOutOfTitle(inputs, a.title)).toEqual(["EXCH"]);
    expect(leftOutOfTitle(inputs, a.title, { codes: false })).toEqual([]);
    // Far over: it is never the last thing to go (step 27 is AUTO's).
    const long = assessListingTitle(atFullLength(solo, 97));
    expect(long.title).not.toContain("EXCH");
  });

  test("EXCH does not sit with AUTO when the card is not autographed, and sits last when it is cut with nothing else", () => {
    const withUer = { ...ichiro, setName: "Chrome", otherAttributes: ["EXCH", "UER"] };
    expect(assessListingTitle(withUer).title).toBe("2001 Chrome Ichiro #7 EXCH UER");
    // The last chip goes first (UER), then EXCH.
    const a = assessListingTitle(atFullLength(withUer, 80 + " UER".length));
    expect(a.title).toMatch(/Ichiro #7 EXCH$/);
    const b = assessListingTitle(atFullLength(withUer, 80 + " EXCH UER".length));
    expect(b.title).not.toMatch(/EXCH|UER/);
    expect(b.tidyUp).toBe(false);
  });

  test("the description and eBay are as before: its own line", () => {
    const text = generateListingDescription({ ...base, otherAttributes: ["EXCH"] });
    expect(text.split("\n")).toContain("Exchange card (EXCH).");
  });
});

describe("Left out to fit lists what was cut quietly (Jason, 2026-11-29: \"List them\")", () => {
  const withBox = {
    ...ichiro,
    setName: "Chrome",
    setShortName: "Chr",
    otherAttributes: ["UER", "FY"],
  };

  test("a row-0 code the title lost is listed, in stored order", () => {
    const inputs = atFullLength(withBox, 80 + " FY UER".length);
    const a = assessListingTitle(inputs);
    expect(a.title).not.toMatch(/UER|FY/);
    expect(leftOutOfTitle(inputs, a.title)).toEqual(["UER", "FY"]);
    const one = assessListingTitle(atFullLength(withBox, 80 + " FY".length));
    expect(leftOutOfTitle(atFullLength(withBox, 80 + " FY".length), one.title)).toEqual(["FY"]);
  });

  test("a code the text carries is not listed (case and edge punctuation folded)", () => {
    expect(leftOutOfTitle(withBox, "2001 Chrome Ichiro #7 UER, fy")).toEqual([]);
  });

  test("it does not send the card to Tidy Up, flag it, or take the box text", () => {
    const inputs = atFullLength(withBox, 80 + " FY UER".length);
    const a = assessListingTitle(inputs);
    expect(a.tidyUp).toBe(false);
    expect(a.coreFits).toBe(true);
    expect(a.shortNameUsed).toBeUndefined();
    // The assessment's own list (it drives the cut-short flag) is untouched.
    expect(a.dropped).toEqual([]);
    expect(leftOutOfTitle(inputs, a.title, { codes: false })).toEqual([]);
  });

  test("a real cut still takes the box text, and the codes ride on the line", () => {
    const inputs = atFullLength({ ...withBox, teamNames: ["Seattle Mariners"] }, 120);
    const a = assessListingTitle(inputs);
    expect(a.shortNameUsed).toBe(true);
  });

  test("the variation's name, lost at step 21, is listed (and the card goes to Tidy Up)", () => {
    // NEO-711: step 21 comes after the number (20). At 89 the number
    // alone now fits, so the card is 90: the number goes, step 21 fits, and
    // the number comes back without its "#". It was 89, "Ichiro #7 Variation".
    const inputs = atFullLength({ ...ichiro, setName: "Chrome", cardVariation: "Sliding", isVariation: true }, 90);
    const a = assessListingTitle(inputs);
    expect(a.title).toMatch(/Ichiro 7 Variation$/);
    expect(a.tidyUp).toBe(true);
    expect(leftOutOfTitle(inputs, a.title)).toEqual(["Sliding"]);
  });

  test("the name lost at step 26 (\"VAR\" left) is listed", () => {
    const inputs = atFullLength({ ...ichiro, setName: "Chrome", cardVariation: "Sliding", isVariation: true }, 100);
    const a = assessListingTitle(inputs);
    expect(a.title).toMatch(/VAR$/);
    expect(leftOutOfTitle(inputs, a.title)).toContain("Sliding");
  });

  test("a code cut with AUTO (EXCH, step 4) is listed too; AUTO itself is a repeat and is not", () => {
    const inputs = atFullLengthSaying(
      "Autographs",
      { ...ichiro, isAutograph: true, otherAttributes: ["EXCH"] },
      85,
    );
    const a = assessListingTitle(inputs);
    expect(leftOutOfTitle(inputs, a.title)).toEqual(["EXCH"]);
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
