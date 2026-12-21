/**
 * NEO-743 (existing text is never rewritten) — a title and description the
 * generator wrote on main, before the card-type chips (TC, LL ...) and the tag
 * vocabulary, are still the builder's own: `generatedTextForms` recognises
 * them, a set rename refreshes them (`retitleForSetName`) and a parallel carry
 * does not read them as a hand edit (`carriedTitleRest`). A real hand edit is
 * none of those.
 *
 * The stored text below is what origin/main's generator built for this card:
 * every other chip closes the title in stored order, and each has an
 * "Attribute: TOKEN." line in the description.
 *
 * NEO-915: TC is a tag with a chip (TC) and a name (Team Card) now, so today's
 * title says it too (as its chip, where main said it) and the description names
 * it ("Team Card (TC)."). The text main wrote is still recognised.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  earlierBuildInputs,
  generateListingDescription,
  leftOutOfTitle,
  preNeo742Inputs,
  preNeo743Inputs,
  titleAttributesOf,
  type ListingCardInputs,
} from "./generateListing";
import { carriedTitleRest } from "./carriedTitle";
import { retitleForSetName } from "./setNameInTitles";
import { generatedTextForms } from "../storedCardTitle";

const CARD: ListingCardInputs = {
  cardNumber: "537",
  teamNames: ["Cincinnati Reds"],
  year: "1991",
  manufacturer: "Upper Deck",
  setName: "Update Series",
  playerNames: ["Pete Rose"],
  printedPlayerNames: ["Pete Rose"],
  subjectName: "Pete Rose",
  otherAttributes: ["TC", "XYZ"],
  attributeTags: [{ token: "TC", meaning: { chip: "TC", name: "Team Card" } }],
};

// What origin/main built for the card (a Team Card chip and an unknown tag).
const MAIN = {
  title: "1991 Upper Deck Update Series Pete Rose #537 Cincinnati Reds TC XYZ",
  description:
    "1991 Upper Deck Update Series card of Pete Rose, #537.\nAttribute: TC.\nAttribute: XYZ.\nTeam: Cincinnati Reds.",
};

describe("a title and description main generated for a card-type chip are still the generator's own", () => {
  test("today's build says the chip in the title as main did, and names it in the description", () => {
    expect(assessListingTitle(CARD).title).toBe(MAIN.title);
    expect(generateListingDescription(CARD)).not.toBe(MAIN.description);
    expect(generateListingDescription(CARD)).toContain("Team Card (TC).");
  });

  test("preNeo743Inputs builds exactly what main did, and drops the vocabulary", () => {
    const withTags: ListingCardInputs = {
      ...CARD,
      attributeTags: [{ token: "XYZ", meaning: { name: "Cross Zone" } }],
    };
    const pre = preNeo743Inputs(withTags);
    expect(pre.preNeo743).toBe(true);
    expect(pre.attributeTags).toBeUndefined();
    expect(assessListingTitle(pre).title).toBe(MAIN.title);
    expect(generateListingDescription(pre)).toBe(MAIN.description);
  });

  test("generatedTextForms recognises both, with and without a cameo line", () => {
    const forms = generatedTextForms(CARD);
    expect(forms.titles).toContain(MAIN.title);
    expect(forms.descriptions).toContain(MAIN.description);
    expect(generatedTextForms(CARD, { cameoNames: [] }).descriptions).toContain(MAIN.description);
  });

  test("it is also recognised under NEO-742's older title rule, and without duplicates", () => {
    const forms = generatedTextForms(CARD);
    expect(forms.titles).toContain(assessListingTitle(preNeo742Inputs(preNeo743Inputs(CARD))).title);
    expect(new Set(forms.titles).size).toBe(forms.titles.length);
    expect(new Set(forms.descriptions).size).toBe(forms.descriptions.length);
    expect(earlierBuildInputs(CARD).some((b) => b.preNeo743 === true && b.preNeo742 === true)).toBe(true);
  });

  test("the pre-743 build lists every chip in the title tail, TC first; today's lists a tag by its chip", () => {
    const pre = preNeo743Inputs(CARD);
    expect(titleAttributesOf(pre)).toEqual(["TC", "XYZ"]);
    expect(titleAttributesOf(CARD)).toEqual(["TC", "XYZ"]);
    expect(titleAttributesOf({ ...CARD, attributeTags: [{ token: "TC", meaning: { name: "Team Card" } }] })).toEqual(["XYZ"]);
    expect(leftOutOfTitle(pre, MAIN.title.replace(" TC XYZ", "")).join(" ")).toContain("TC");
  });

  test("a hand edit is still none of the generator's forms", () => {
    const forms = generatedTextForms(CARD);
    expect(forms.titles).not.toContain(`${MAIN.title} nice`);
    expect(forms.titles).not.toContain("Pete Rose Reds TC");
    expect(forms.descriptions).not.toContain(`${MAIN.description}\nMint.`);
  });

  test("a set rename refreshes it to today's title", () => {
    // The unknown tag has since been named, so today's title is not the stored one.
    const inputsAfter = {
      ...CARD,
      setShortName: "UPD",
      attributeTags: [...(CARD.attributeTags ?? []), { token: "XYZ", meaning: { name: "Cross Zone" } }],
    };
    const out = retitleForSetName({
      storedTitle: MAIN.title,
      inputsAfter,
      oldShortName: undefined,
      newShortName: "UPD",
    });
    expect(out.kind).toBe("generated");
    if (out.kind !== "generated") return;
    expect(out.title).toBe(assessListingTitle(inputsAfter).title);
    expect(out.title).not.toContain("XYZ");
  });

  test("a set rename leaves a real hand edit alone", () => {
    const out = retitleForSetName({
      storedTitle: `Wow ${MAIN.title}`,
      inputsAfter: { ...CARD, setShortName: "UPD" },
      oldShortName: undefined,
      newShortName: "UPD",
    });
    expect(out.kind).toBe("leave");
  });

  test("a parallel carry does not read it as a hand edit, and still reads a real one as one", () => {
    expect(
      carriedTitleRest({ sourceTitle: MAIN.title, sourceFlagged: false, sourceInputs: CARD }),
    ).toBeUndefined();
    expect(
      carriedTitleRest({ sourceTitle: `${MAIN.title} Signed`, sourceFlagged: false, sourceInputs: CARD }),
    ).toBeDefined();
  });
});
