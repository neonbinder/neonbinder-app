/**
 * NEO-773 — the description's attribute lines and its Notes block
 * (`generateListingDescription`, `readsAsGeneratedDescription`,
 * `preNeo773Inputs`, `generatedTextForms`).
 */
import { describe, expect, test } from "vitest";
import {
  earlierBuildInputs,
  generateListingDescription,
  preNeo1099Inputs,
  preNeo773Inputs,
  readsAsGeneratedDescription,
  type ListingCardInputs,
} from "./generateListing";
import { describedFeatureFacts } from "./deriveCardFeatures";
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
  sport: "Baseball",
};

const withFeatures = (features: Record<string, string>, over: Partial<ListingCardInputs> = {}): ListingCardInputs => ({
  ...CARD,
  describedFeatures: describedFeatureFacts(features),
  ...over,
});

const linesOf = (inputs: ListingCardInputs) => generateListingDescription(inputs).split("\n");

describe("a card at every default builds exactly the text it did before NEO-773", () => {
  test("defaults add no line", () => {
    const plain = generateListingDescription(CARD);
    const atDefaults = generateListingDescription(
      withFeatures({
        cardSize: "standard",
        cardMaterial: "Card Stock",
        cardThickness: "20",
        language: "English",
        countryOfOrigin: "USA",
      }),
    );
    expect(atDefaults).toBe(plain);
    expect(plain).toContain("Sport: Baseball.");
    expect(plain).not.toContain("Notes:");
  });
});

describe("each non-default fact has its own line", () => {
  test.each([
    [{ cardThickness: "35" }, "Card thickness: 35pt."],
    [{ cardThickness: "35pt" }, "Card thickness: 35pt."],
    [{ cardThickness: "21" }, "Card thickness: 21pt."],
    [{ cardSize: "Mini" }, "Card size: Mini."],
    [{ cardMaterial: "Metal" }, "Material: Metal."],
    [{ language: "Spanish" }, "Language: Spanish."],
    [{ countryOfOrigin: "Japan" }, "Country of origin: Japan."],
    [{ signedBy: "Pete Rose" }, "Signed by: Pete Rose."],
    [{ eventTournament: "World Series" }, "Event/Tournament: World Series."],
    [{ conventionEvent: "National" }, "Convention/Event: National."],
  ])("%j gives %j", (features, line) => {
    expect(linesOf(withFeatures(features))).toContain(line);
  });

  test("a value that already ends in a full stop is not given a second one", () => {
    expect(linesOf(withFeatures({ signedBy: "Ken Griffey Jr." }))).toContain("Signed by: Ken Griffey Jr.");
  });

  test("thickness 20 and an unparseable thickness give no line", () => {
    expect(generateListingDescription(withFeatures({ cardThickness: "20" }))).not.toContain("thickness");
    expect(generateListingDescription(withFeatures({ cardThickness: "thick" }))).not.toContain("thickness");
  });
});

describe("line order", () => {
  test("after Sport, in the features list's order, with Notes last", () => {
    const lines = linesOf(
      withFeatures(
        {
          conventionEvent: "National",
          eventTournament: "World Series",
          language: "Spanish",
          cardThickness: "35",
          cardMaterial: "Metal",
          cardSize: "Mini",
          countryOfOrigin: "Japan",
          signedBy: "Someone",
        },
        { notes: "Corner ding" },
      ),
    );
    const at = (line: string) => lines.indexOf(line);
    const order = [
      "Sport: Baseball.",
      "Signed by: Someone.",
      "Country of origin: Japan.",
      "Card size: Mini.",
      "Material: Metal.",
      "Card thickness: 35pt.",
      "Language: Spanish.",
      "Event/Tournament: World Series.",
      "Convention/Event: National.",
      "Notes:",
      "Corner ding",
    ];
    for (const line of order) expect(at(line), line).toBeGreaterThan(-1);
    expect(order.map(at)).toEqual([...order.map(at)].sort((a, b) => a - b));
    expect(lines[lines.length - 1]).toBe("Corner ding");
  });
});

describe("the Notes block", () => {
  test("a note follows a Notes: line, verbatim, with no full stop added", () => {
    const text = generateListingDescription({ ...CARD, notes: "Corner ding" });
    expect(text.endsWith("\nNotes:\nCorner ding")).toBe(true);
  });

  test("a multi-line note keeps its line breaks and its blank line", () => {
    const note = "First line\n\nThird line after a blank";
    const text = generateListingDescription({ ...CARD, notes: note });
    expect(text.endsWith(`\nNotes:\n${note}`)).toBe(true);
  });

  test("the block stays last even with feature lines before it", () => {
    const text = generateListingDescription(withFeatures({ cardSize: "Mini" }, { notes: "a\nb" }));
    expect(text.indexOf("Card size: Mini.")).toBeLessThan(text.indexOf("Notes:"));
    expect(text.endsWith("Notes:\na\nb")).toBe(true);
  });

  test("an empty or whitespace-only note gives no block", () => {
    expect(generateListingDescription({ ...CARD, notes: "" })).not.toContain("Notes:");
    expect(generateListingDescription({ ...CARD, notes: "  \n " })).not.toContain("Notes:");
  });
});

describe("readsAsGeneratedDescription with the new lines", () => {
  const full = generateListingDescription(
    withFeatures(
      {
        signedBy: "Someone",
        countryOfOrigin: "Japan",
        cardSize: "Mini",
        cardMaterial: "Metal",
        cardThickness: "35",
        language: "Spanish",
        eventTournament: "World Series",
        conventionEvent: "National",
      },
      { notes: "Corner ding\n\nSecond paragraph: no full stop" },
    ),
  );

  test("output with every line and a multi-line note reads as generated", () => {
    expect(readsAsGeneratedDescription(full)).toBe(true);
  });

  test("a Notes block followed by text is generated, whatever the text looks like", () => {
    const text = generateListingDescription({ ...CARD, notes: "free text, no shape at all" });
    expect(readsAsGeneratedDescription(text)).toBe(true);
  });

  test("NEO-773 security: given the card's notes, a Notes block must equal them (trimmed)", () => {
    const text = generateListingDescription({ ...CARD, notes: "Corner ding\n\nSecond" });
    expect(readsAsGeneratedDescription(text, "Corner ding\n\nSecond")).toBe(true);
    expect(readsAsGeneratedDescription(text, "  Corner ding\n\nSecond \n")).toBe(true);
    expect(readsAsGeneratedDescription(text, "Something else")).toBe(false);
    expect(readsAsGeneratedDescription(text, "")).toBe(false);
    // No notes on the card: a description without a Notes block is unaffected.
    expect(readsAsGeneratedDescription(generateListingDescription(CARD), "")).toBe(true);
  });

  test("Notes: followed by nothing, or only blanks, is not", () => {
    const base = generateListingDescription(CARD);
    expect(readsAsGeneratedDescription(`${base}\nNotes:`)).toBe(false);
    expect(readsAsGeneratedDescription(`${base}\nNotes:\n`)).toBe(false);
    expect(readsAsGeneratedDescription(`${base}\nNotes:\n  \n\t`)).toBe(false);
  });

  test("a stray non-fact line before Notes is not", () => {
    const base = generateListingDescription(CARD);
    expect(readsAsGeneratedDescription(`${base}\nMint, ships fast\nNotes:\nhello`)).toBe(false);
  });

  test("a note that itself says Notes: still reads as generated", () => {
    const text = generateListingDescription({ ...CARD, notes: "Notes:\nmore" });
    expect(readsAsGeneratedDescription(text)).toBe(true);
  });
});

describe("the form before NEO-773", () => {
  const card = withFeatures({ cardThickness: "35", cardSize: "Mini" }, { notes: "Corner ding" });

  test("preNeo773Inputs drops the facts and the notes, and nothing else", () => {
    const pre = preNeo773Inputs(card);
    expect(pre.describedFeatures).toBeUndefined();
    expect(pre.notes).toBeUndefined();
    expect(pre.playerNames).toEqual(card.playerNames);
    expect(generateListingDescription(pre)).toBe(generateListingDescription(CARD));
  });

  test("generatedTextForms recognises the pre-ship text, and today's new text, for a card with a size and notes", () => {
    const forms = generatedTextForms(card).descriptions;
    expect(forms).toContain(generateListingDescription(CARD));
    expect(forms).toContain(generateListingDescription(card));
    expect(new Set(forms).size).toBe(forms.length);
  });

  test("every build before NEO-773 is built without the new lines", () => {
    const builds = earlierBuildInputs(card);
    // NEO-1099: the one build since NEO-773 is today's facts under the old
    // title rules, and it keeps them.
    const since = builds.filter((b) => b.describedFeatures !== undefined || b.notes !== undefined);
    expect(since).toEqual([preNeo1099Inputs(card)]);
    expect(builds.length).toBeGreaterThan(since.length);
  });

  test("a pre-NEO-693 form on a card with non-default facts is still recognised", () => {
    const withChip: ListingCardInputs = { ...card, otherAttributes: ["XYZ"] };
    const oldest = generateListingDescription(earlierBuildInputs(withChip)[1]);
    expect(oldest).not.toContain("Card thickness");
    expect(generatedTextForms(withChip).descriptions).toContain(oldest);
  });
});
