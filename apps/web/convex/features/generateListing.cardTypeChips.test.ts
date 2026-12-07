/**
 * NEO-743 — the card-type chips (TC, CL, LL, AS, HL, RB, PS, AW, CO, DP, 1ST)
 * are details and description only. Jason: "These should not show up in the
 * title, but in the details & description yes". MGR stays exactly as it is,
 * in the title included.
 *
 * One `inTitle: false` flag in `ATTRIBUTE_TOKENS` is the whole rule: the title
 * tail, "Left out to fit" and the preview all read it through
 * `titleAttributesOf`.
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
import { ATTRIBUTE_TOKENS, attributeInTitle } from "../lib/cardAttributes";
import { buildEbayAspects } from "../lib/ebayListing";

const CARD_TYPE = ATTRIBUTE_TOKENS.filter((t) => t.inTitle === false);
const ichiro = { year: "2001", setName: "Chrome", cardNumber: "7", playerNames: ["Ichiro"] };
const lines = (inputs: Partial<ListingCardInputs>) =>
  generateListingDescription({ ...ichiro, ...inputs }).split("\n");

describe("the card-type chips", () => {
  test("are the thirteen Jason named, each with a long form", () => {
    expect(CARD_TYPE.map((t) => t.token)).toEqual([
      "TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1ST",
    ]);
    for (const t of CARD_TYPE) expect(t.long, t.token).toBeTruthy();
  });

  test.each(CARD_TYPE.map((t) => [t.token, t] as const))("%s is never in the title", (token) => {
    const without = assessListingTitle({ ...ichiro });
    const withChip = assessListingTitle({ ...ichiro, otherAttributes: [token] });
    expect(withChip.title).toBe(without.title);
    expect(withChip.title).toBe("2001 Chrome Ichiro #7");
  });

  test.each(CARD_TYPE.map((t) => [t.token, t] as const))(
    "%s is never left out of the title, however short the title is",
    (token) => {
      const inputs = { ...ichiro, otherAttributes: [token] };
      expect(leftOutOfTitle(inputs, "")).not.toContain(token);
      expect(leftOutOfTitle(inputs, "", { codes: false })).toEqual(
        leftOutOfTitle({ ...ichiro }, "", { codes: false }),
      );
      expect(titleAttributesOf(inputs)).toEqual([]);
    },
  );

  test.each(CARD_TYPE.map((t) => [t.token, t] as const))(
    "%s has its own description line, in place of the generic one",
    (token, entry) => {
      const line = `${entry.long} (${entry.shown}).`;
      const all = lines({ otherAttributes: [token] });
      expect(all).toContain(line);
      expect(all.some((l) => l.startsWith("Attribute:"))).toBe(false);
      expect(readsAsGeneratedDescription(generateListingDescription({ ...ichiro, otherAttributes: [token] }))).toBe(true);
    },
  );

  test("the lines read as the table says, 1st in its own case", () => {
    expect(lines({ otherAttributes: ["TC"] })).toContain("Team Card (TC).");
    expect(lines({ otherAttributes: ["LL"] })).toContain("League Leaders (LL).");
    expect(lines({ otherAttributes: ["1ST"] })).toContain("First Card (1st).");
    expect(lines({ otherAttributes: ["IR"] })).toContain("Instant Replay (IR).");
    expect(lines({ otherAttributes: ["PB"] })).toContain("Pro Bowl (PB).");
  });

  test("a card with chips of both kinds titles with the old ones only", () => {
    const inputs = { ...ichiro, otherAttributes: ["ERR", "TC", "FY", "LL"] };
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7 ERR FY");
    const all = lines({ ...inputs });
    for (const line of ["Error card (ERR).", "Team Card (TC).", "First Year (FY).", "League Leaders (LL)."]) {
      expect(all).toContain(line);
    }
  });

  test("eBay Features carries each one's long form", () => {
    for (const t of CARD_TYPE) {
      const features = buildEbayAspects({
        cardNumber: "7",
        sport: "Baseball",
        playerNames: ["Ichiro"],
        attributes: [t.token],
      }).Features;
      expect(features, t.token).toEqual([t.long]);
    }
  });

  test("end to end from a stored card's chips: not in the title, in the description", () => {
    const inputs = listingInputsForCard(
      { cardNumber: "7", attributes: ["TC", "LL", "RC"] } as Parameters<typeof listingInputsForCard>[0],
      { setNameValue: "Chrome" } as Parameters<typeof listingInputsForCard>[1],
      { playerNames: ["Ichiro"] },
      { season: "2001" },
    );
    expect(inputs.otherAttributes).toEqual(["TC", "LL"]);
    expect(assessListingTitle(inputs).title).toBe(
      assessListingTitle({ ...inputs, otherAttributes: undefined }).title,
    );
    expect(assessListingTitle(inputs).title).not.toMatch(/\b(TC|LL)\b/);
    expect(generateListingDescription(inputs).split("\n")).toEqual(
      expect.arrayContaining(["Team Card (TC).", "League Leaders (LL)."]),
    );
  });
});

describe("a card BSC already built with the raw IR and PB tokens (NEO-743)", () => {
  test("keeps them out of the title and puts them in the description", () => {
    const inputs = listingInputsForCard(
      { cardNumber: "7", attributes: ["IR", "PB", "RC"] } as Parameters<typeof listingInputsForCard>[0],
      { setNameValue: "Chrome" } as Parameters<typeof listingInputsForCard>[1],
      { playerNames: ["Ichiro"] },
      { season: "2001" },
    );
    expect(inputs.otherAttributes).toEqual(["IR", "PB"]);
    expect(assessListingTitle(inputs).title).toBe(
      assessListingTitle({ ...inputs, otherAttributes: undefined }).title,
    );
    expect(assessListingTitle(inputs).title).not.toMatch(/\b(IR|PB)\b/);
    expect(generateListingDescription(inputs).split("\n")).toEqual(
      expect.arrayContaining(["Instant Replay (IR).", "Pro Bowl (PB)."]),
    );
  });
});

describe("eBay Features from a stored card (NEO-743)", () => {
  test("a card with TC and LL: Features holds both long forms, the title holds neither", () => {
    const card = { cardNumber: "7", attributes: ["TC", "LL", "RC"] } as Parameters<typeof listingInputsForCard>[0];
    const inputs = listingInputsForCard(
      card,
      { setNameValue: "Chrome" } as Parameters<typeof listingInputsForCard>[1],
      { playerNames: ["Ichiro"] },
      { season: "2001" },
    );
    const aspects = buildEbayAspects({
      cardNumber: "7",
      sport: "Baseball",
      playerNames: ["Ichiro"],
      attributes: card.attributes,
    });
    expect(aspects.Features).toEqual(["Rookie", "Team Card", "League Leaders"]);
    const title = assessListingTitle(inputs).title;
    expect(title).not.toMatch(/Team Card|League Leaders|\b(TC|LL)\b/);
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

  test("an unknown token is still in the title", () => {
    expect(attributeInTitle("ZZ")).toBe(true);
    expect(titleAttributesOf({ otherAttributes: ["ZZ", "TC", "FY"] })).toEqual(["ZZ", "FY"]);
  });
});
