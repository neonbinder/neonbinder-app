/**
 * NEO-743 / NEO-915 — the card-type chips (TC, CL, LL, AS, HL, RB, PS, AW, CO,
 * DP, IR, PB, 1ST) are starting tags: each has a chip (shown in the title, the
 * card's attributes) and a name (the description line, eBay Features). Jason,
 * 2026-12-19: "All Chips get added to the title of the card". Before NEO-915
 * they were code-table chips kept out of the title ("These should not show up
 * in the title, but in the details & description yes"); the text that was
 * written then is recognised in `generateListing.preNeo915.test.ts`. MGR stays
 * exactly as it is, in the title included.
 *
 * The chip is read through `titleAttributesOf`: the title tail, "Left out to
 * fit" and the preview all go through it.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  generateListingDescription,
  leftOutOfTitle,
  readsAsGeneratedDescription,
  titleAttributesOf,
  type ListingCardInputs,
} from "./generateListing";
import { listingInputsForCard } from "./listingInputs";
import { CARD_TYPE_CHIPS, attributeInTitle } from "../lib/cardAttributes";
import { startingTagMap } from "../lib/attributeTags";
import { buildEbayAspects } from "../lib/ebayListing";

const CARD_TYPE = CARD_TYPE_CHIPS;
const STARTING = startingTagMap();
/** The tags a stored card's chips resolve to: the starting tags, as a fresh deployment reads them. */
const tagged = (attributes: string[]) =>
  STARTING.filter((entry) => attributes.some((a) => a.toUpperCase() === entry.token));
const ichiro = { year: "2001", setName: "Chrome", cardNumber: "7", playerNames: ["Ichiro"] };
const lines = (inputs: Partial<ListingCardInputs>) =>
  generateListingDescription({ ...ichiro, ...inputs }).split("\n");

/** A card with these chips, and the starting tags that speak to them. */
const withTags = (otherAttributes: string[]): ListingCardInputs => ({
  ...ichiro,
  otherAttributes,
  attributeTags: tagged(otherAttributes),
});

describe("the card-type chips", () => {
  test("are the thirteen Jason named, each a starting tag with a chip and a name", () => {
    expect(CARD_TYPE.map((t) => t.token)).toEqual([
      "TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1ST",
    ]);
    for (const t of CARD_TYPE) {
      const meaning = STARTING.find((e) => e.token === t.token)?.meaning;
      expect(meaning, t.token).toEqual({ chip: t.shown, name: t.long });
    }
  });

  test.each(CARD_TYPE.map((t) => [t.token, t] as const))("%s is in the title, as its chip", (token, entry) => {
    const without = assessListingTitle({ ...ichiro });
    const withChip = assessListingTitle(withTags([token]));
    expect(without.title).toBe("2001 Chrome Ichiro #7");
    expect(withChip.title).toBe(`2001 Chrome Ichiro #7 ${entry.shown}`);
    expect(titleAttributesOf(withTags([token]))).toEqual([entry.shown]);
  });

  test.each(CARD_TYPE.map((t) => [t.token, t] as const))(
    "%s is the first thing a short title gives up, quietly: it is never left out of a title with room",
    (token, entry) => {
      const inputs = withTags([token]);
      expect(leftOutOfTitle(inputs, `2001 Chrome Ichiro #7 ${entry.shown}`)).not.toContain(entry.shown);
      // A title that gave it up lists it with the other chips, for the operator to read;
      // the decisions (Tidy Up, the cut-short flag) read the list without the chips.
      expect(leftOutOfTitle(inputs, "2001 Chrome Ichiro #7")).toContain(entry.shown);
      expect(leftOutOfTitle(inputs, "", { codes: false })).toEqual(
        leftOutOfTitle({ ...ichiro }, "", { codes: false }),
      );
    },
  );

  test.each(CARD_TYPE.map((t) => [t.token, t] as const))(
    "%s has its own description line, in place of the generic one",
    (token, entry) => {
      const line = `${entry.long} (${entry.shown}).`;
      const all = lines(withTags([token]));
      expect(all).toContain(line);
      expect(all.some((l) => l.startsWith("Attribute:"))).toBe(false);
      expect(readsAsGeneratedDescription(generateListingDescription(withTags([token])))).toBe(true);
    },
  );

  test("the lines read as the tags say, 1st in its own case", () => {
    expect(lines(withTags(["TC"]))).toContain("Team Card (TC).");
    expect(lines(withTags(["LL"]))).toContain("League Leaders (LL).");
    expect(lines(withTags(["1ST"]))).toContain("First Card (1st).");
    expect(lines(withTags(["IR"]))).toContain("Instant Replay (IR).");
    expect(lines(withTags(["PB"]))).toContain("Pro Bowl (PB).");
  });

  test("a card with chips of both kinds titles with each, in stored order", () => {
    const inputs = withTags(["ERR", "TC", "FY", "LL"]);
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7 ERR TC FY LL");
    const all = lines(inputs);
    for (const line of ["Error card (ERR).", "Team Card (TC).", "First Year (FY).", "League Leaders (LL)."]) {
      expect(all).toContain(line);
    }
  });

  test("eBay Features carries each one's name", () => {
    for (const t of CARD_TYPE) {
      const features = buildEbayAspects({
        cardNumber: "7",
        sport: "Baseball",
        playerNames: ["Ichiro"],
        attributes: [t.token],
        attributeTags: tagged([t.token]),
      }).Features;
      expect(features, t.token).toEqual([t.long]);
    }
  });

  test("end to end from a stored card's chips: in the title as chips, in the description as names", () => {
    const inputs = listingInputsForCard(
      { cardNumber: "7", attributes: ["TC", "LL", "RC"] } as Parameters<typeof listingInputsForCard>[0],
      { setNameValue: "Chrome", attributeTags: STARTING } as Parameters<typeof listingInputsForCard>[1],
      { playerNames: ["Ichiro"] },
      { season: "2001" },
    );
    expect(inputs.otherAttributes).toEqual(["TC", "LL"]);
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7 RC Rookie TC LL");
    expect(generateListingDescription(inputs).split("\n")).toEqual(
      expect.arrayContaining(["Team Card (TC).", "League Leaders (LL)."]),
    );
  });
});

describe("a card BSC already built with the raw IR and PB tokens (NEO-743)", () => {
  test("puts them in the title as chips and in the description as names", () => {
    const inputs = listingInputsForCard(
      { cardNumber: "7", attributes: ["IR", "PB", "RC"] } as Parameters<typeof listingInputsForCard>[0],
      { setNameValue: "Chrome", attributeTags: STARTING } as Parameters<typeof listingInputsForCard>[1],
      { playerNames: ["Ichiro"] },
      { season: "2001" },
    );
    expect(inputs.otherAttributes).toEqual(["IR", "PB"]);
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7 RC Rookie IR PB");
    expect(generateListingDescription(inputs).split("\n")).toEqual(
      expect.arrayContaining(["Instant Replay (IR).", "Pro Bowl (PB)."]),
    );
  });
});

describe("eBay Features from a stored card (NEO-743)", () => {
  test("a card with TC and LL: Features holds both names, the title both chips", () => {
    const card = { cardNumber: "7", attributes: ["TC", "LL", "RC"] } as Parameters<typeof listingInputsForCard>[0];
    const inputs = listingInputsForCard(
      card,
      { setNameValue: "Chrome", attributeTags: STARTING } as Parameters<typeof listingInputsForCard>[1],
      { playerNames: ["Ichiro"] },
      { season: "2001" },
    );
    const aspects = buildEbayAspects({
      cardNumber: "7",
      sport: "Baseball",
      playerNames: ["Ichiro"],
      attributes: card.attributes,
      attributeTags: inputs.attributeTags,
    });
    expect(aspects.Features).toEqual(["Rookie", "Team Card", "League Leaders"]);
    const title = assessListingTitle(inputs).title;
    expect(title).toMatch(/\bTC LL$/);
    expect(title).not.toMatch(/Team Card|League Leaders/);
  });
});

describe("what did not change", () => {
  test("MGR is shown text only: in the title as stored, \"Attribute: MGR.\" in the description", () => {
    expect(attributeInTitle("MGR")).toBe(true);
    expect(assessListingTitle({ ...ichiro, otherAttributes: ["MGR"] }).title).toBe("2001 Chrome Ichiro #7 MGR");
    expect(lines({ otherAttributes: ["MGR"] })).toContain("Attribute: MGR.");
    expect(leftOutOfTitle({ ...ichiro, otherAttributes: ["MGR"] }, "2001 Chrome Ichiro #7")).toContain("MGR");
    expect(
      buildEbayAspects({ cardNumber: "7", sport: "Baseball", playerNames: ["Ichiro"], attributes: ["MGR"] }).Features,
    ).toEqual(["MGR"]);
  });

  test.each(["ASR", "FBC", "IA", "unmatched-bsc"])(
    "a raw %s keeps its title and its generic description line",
    (raw) => {
      expect(attributeInTitle(raw)).toBe(true);
      expect(assessListingTitle({ ...ichiro, otherAttributes: [raw] }).title).toBe(`2001 Chrome Ichiro #7 ${raw}`);
      expect(lines({ otherAttributes: [raw] })).toContain(`Attribute: ${raw}.`);
      expect(leftOutOfTitle({ ...ichiro, otherAttributes: [raw] }, "2001 Chrome Ichiro #7")).toContain(raw);
    },
  );

  test("ERR, UER, EXCH and FY keep their title words, lines and eBay words", () => {
    const all = ["ERR", "UER", "EXCH", "FY"];
    expect(assessListingTitle({ ...ichiro, otherAttributes: all }).title).toBe(
      "2001 Chrome Ichiro #7 ERR UER EXCH FY",
    );
    const d = lines({ otherAttributes: all });
    for (const line of ["Error card (ERR).", "Uncorrected error (UER).", "Exchange card (EXCH).", "First Year (FY)."]) {
      expect(d).toContain(line);
    }
    expect(
      buildEbayAspects({ cardNumber: "7", sport: "Baseball", playerNames: ["Ichiro"], attributes: all }).Features,
    ).toEqual(["Error", "Uncorrected Error", "Exchange", "First Year"]);
  });

  test("an unknown token is still in the title, as stored", () => {
    expect(attributeInTitle("ZZ")).toBe(true);
    expect(titleAttributesOf({ otherAttributes: ["ZZ", "TC", "FY"] })).toEqual(["ZZ", "TC", "FY"]);
    expect(titleAttributesOf(withTags(["ZZ", "TC", "FY"]))).toEqual(["ZZ", "TC", "FY"]);
  });
});
