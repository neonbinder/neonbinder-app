/**
 * NEO-915 — a tag has a chip (title) and a name (description). Saved text is
 * never rewritten by the deploy, so every title and description PRODUCTION
 * wrote must still read as the builder's own after it:
 *
 *   - the thirteen card-type chips: out of the title, "Long (shown)." in the
 *     description (they are tags with a chip now);
 *   - a staff code (HC, PC ...): production read it as unknown (the raw token in
 *     the title, "Attribute: HC."), or as named / dropped when the table had a
 *     row; it is a tag with neither field now;
 *   - an old chip-alias row (HC read as CO);
 *   - each of these beside every older generation (NEO-693 ... NEO-904).
 *
 * The expected texts are NOT typed here. `generateListing.preNeo915.production
 * .json` holds what origin/main's real generator (`earlierBuildInputs`,
 * `assessListingTitle`, `generateListingDescription`, `buildEbayAspects`)
 * produced for each card below, captured by bundling main's own source; the
 * `source` key names the commit. Regenerate it the same way, never by hand.
 */
import { describe, expect, test } from "vitest";
import fixture from "./generateListing.preNeo915.production.json";
import {
  assessListingTitle,
  earlierBuildInputs,
  generateListingDescription,
  leftOutOfTitle,
  preNeo915Inputs,
  readsAsGeneratedDescription,
  titleAttributesOf,
  type ListingCardInputs,
} from "./generateListing";
import { listingInputsForCard } from "./listingInputs";
import { generatedTextForms } from "../storedCardTitle";
import { buildEbayAspects } from "../lib/ebayListing";
import {
  tagMapForTokens,
  tagMapFromRows,
  tagsInForce,
  type AttributeTagMap,
  type StoredAttributeTagMeaning,
} from "../lib/attributeTags";

type Scenario = (typeof fixture.scenarios)[number];
type Base = (typeof fixture.bases)["plain"] & { card: { baseAttributes?: string[]; notes?: string } };

const BASES = fixture.bases as unknown as Record<string, Base>;
const THIRTEEN = ["TC", "CL", "LL", "AS", "HL", "RB", "PS", "AW", "CO", "DP", "IR", "PB", "1ST"];

const rowsOf = (s: Scenario) =>
  s.rows.map((r) => ({
    token: r.token,
    meaning: r.meaning as unknown as StoredAttributeTagMeaning,
    lastUpdated: 1,
  }));

/** The vocabulary after the deploy: the same stored rows, read through the starting tags. */
const vocabularyOf = (s: Scenario): AttributeTagMap => tagMapFromRows(tagsInForce(rowsOf(s)));

function attributesOf(s: Scenario): string[] {
  return [...(BASES[s.base].card.baseAttributes ?? []), ...s.attributes];
}

/** The inputs the same card resolves to now, through the real boundary. */
function newInputs(s: Scenario, attributeTags: AttributeTagMap = vocabularyOf(s)): ListingCardInputs {
  const b = BASES[s.base];
  return listingInputsForCard(
    {
      cardNumber: b.card.cardNumber,
      attributes: attributesOf(s),
      ...(b.card.notes ? { notes: b.card.notes } : {}),
    },
    { ...(b.set as object), attributeTags } as never,
    b.names,
    b.features as Record<string, string>,
  );
}

const find = (id: string) => {
  const s = fixture.scenarios.find((x) => x.id === id);
  if (!s) throw new Error(`no scenario ${id}`);
  return s;
};

describe("the fixture is main's own output", () => {
  test("it names the commit it came from and holds every scenario", () => {
    expect(fixture.source).toMatch(/^origin\/main [0-9a-f]{7,}$/);
    expect(fixture.scenarios.length).toBeGreaterThan(50);
  });
});

describe("every text production wrote is still recognised as the builder's own", () => {
  test.each(fixture.scenarios.map((s) => [s.id, s] as const))(
    "%s: every title and description main's builds wrote (today's and each older one)",
    (_id, s) => {
      const forms = generatedTextForms(newInputs(s));
      for (const title of s.titles) expect(forms.titles, `title: ${title}`).toContain(title);
      for (const description of s.descriptions) {
        expect(forms.descriptions, `description: ${description}`).toContain(description);
      }
    },
  );

  test.each(fixture.scenarios.map((s) => [s.id, s] as const))(
    "%s: the description production wrote still reads as generated (Regenerate keeps refreshing it)",
    (_id, s) => {
      const notes = BASES[s.base].card.notes ?? "";
      for (const description of s.descriptions) {
        expect(readsAsGeneratedDescription(description, notes), description).toBe(true);
      }
    },
  );

  test("the forms are found even when only the chips changed (a rename of a tag the card carries)", () => {
    // A tag edited to a chip of its own after the deploy: the saved text still matches.
    const s = find("staff-unknown");
    const edited = tagMapFromRows([{ token: "HC", meaning: { chip: "HC", name: "Head Coach" } }]);
    const forms = generatedTextForms(newInputs(s, edited));
    expect(forms.titles).toContain(s.title);
    expect(forms.descriptions).toContain(s.description);
  });

  test("a hand-edited text is still none of the builder's", () => {
    const s = find("13-LL");
    const forms = generatedTextForms(newInputs(s));
    expect(forms.titles).not.toContain("2001 Chrome Ichiro #7 hand typed");
    expect(forms.descriptions).not.toContain(`${s.description}\nSee photos.`);
    expect(readsAsGeneratedDescription("2001 Chrome card of Ichiro, #7.\nLeague Leaders (see photos).")).toBe(false);
  });
});

describe("the thirteen card-type chips", () => {
  test.each(THIRTEEN)("%s: the description line is the one production wrote", (token) => {
    const s = find(`13-${token}`);
    expect(generateListingDescription(newInputs(s))).toBe(s.description);
    const rich = find(`13-${token}-rich`);
    expect(generateListingDescription(newInputs(rich))).toBe(rich.description);
  });

  test.each(THIRTEEN)("%s: eBay Features sends what production sent", (token) => {
    const s = find(`13-${token}`);
    const inputs = newInputs(s);
    const aspects = buildEbayAspects({
      cardNumber: "7",
      sport: "Baseball",
      playerNames: ["Ichiro"],
      attributes: attributesOf(s),
      ...(inputs.attributeTags ? { attributeTags: inputs.attributeTags } : {}),
    });
    expect(aspects.Features).toEqual(s.features);
  });

  test.each(THIRTEEN)(
    "%s: a title that is full to 80 characters is main's title, the chip cut first",
    (token) => {
      const s = find(`13-${token}-full`);
      const inputs = newInputs(s);
      const title = assessListingTitle(inputs);
      expect(s.title).toHaveLength(80);
      expect(title.title).toBe(s.title);
      expect(title.fits).toBe(true);
      // The chip is cut quietly: nothing is left out, and Tidy Up is not asked.
      expect(title.tidyUp).toBeFalsy();
      // It was in the full title, so it is the first thing given up.
      const chip = inputs.attributeTags?.find((e) => e.token === token)?.meaning.chip;
      expect(chip).toBeTruthy();
      expect(titleAttributesOf(inputs)).toEqual([chip]);
    },
  );

  test.each(THIRTEEN)("%s: with room, the chip is in the title, where the other chips are", (token) => {
    const s = find(`13-${token}`);
    const inputs = newInputs(s);
    const chip = inputs.attributeTags?.find((e) => e.token === token)?.meaning.chip;
    expect(assessListingTitle(inputs).title).toBe(`${s.title} ${chip}`);
  });

  test("a chip beside others: ERR, then the chip, in stored order", () => {
    const s = find("mix-TC-LL-ERR");
    expect(assessListingTitle(newInputs(s)).title).toBe("2001 Chrome Ichiro #7 Baseball TC ERR LL");
  });
});

describe("a staff code (HC, PC ...)", () => {
  test("a starting staff code leaves the title; it was the raw token in production", () => {
    const s = find("staff-unknown");
    expect(s.title).toBe("2001 Chrome Ichiro #7 Baseball HC");
    expect(s.description).toContain("Attribute: HC.");
    const inputs = newInputs(s);
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7 Baseball");
    expect(generateListingDescription(inputs)).not.toContain("HC");
    expect(generatedTextForms(inputs).titles).toContain(s.title);
    expect(generatedTextForms(inputs).descriptions).toContain(s.description);
  });

  test("with a chip it is in the title and the saved text without it is still recognised", () => {
    const s = find("staff-unknown");
    const withChip = tagMapFromRows([{ token: "HC", meaning: { chip: "HC" } }]);
    const inputs = newInputs(s, withChip);
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7 Baseball HC");
    // chip only: nothing in the description
    expect(generateListingDescription(inputs)).not.toContain("HC");
    expect(generatedTextForms(inputs).descriptions).toContain(s.description);
  });
});

describe("a recognised form costs nothing for a card with no affected tag", () => {
  test("a card with no other chip, or only ones that read as they did, adds no build", () => {
    const none = { year: "2001", setName: "Chrome", cardNumber: "7", playerNames: ["Ichiro"] };
    expect(preNeo915Inputs(none)).toEqual([]);
    expect(earlierBuildInputs(none)).toHaveLength(earlierBuildInputs({ ...none, otherAttributes: [] }).length);
    const named = {
      ...none,
      otherAttributes: ["MAS", "ERR", "ZZ"],
      attributeTags: [{ token: "MAS", meaning: { name: "Mascot" } }],
    };
    expect(preNeo915Inputs(named)).toEqual([]);
    expect(earlierBuildInputs(named)).toEqual(earlierBuildInputs({ ...named }));
  });

  test("a card with an affected tag adds forms; a tag with neither field reads as left out and as unknown", () => {
    const inputs: ListingCardInputs = {
      year: "2001",
      setName: "Chrome",
      cardNumber: "7",
      playerNames: ["Ichiro"],
      otherAttributes: ["HC", "PC"],
      attributeTags: [
        { token: "HC", meaning: {} },
        { token: "PC", meaning: {} },
      ],
    };
    const forms = preNeo915Inputs(inputs);
    // each of the two read as left out or as unknown, less the way both read now
    expect(forms.map((f) => f.otherAttributes)).toHaveLength(3);
    expect(forms.map((f) => assessListingTitle(f).title).sort()).toEqual([
      "2001 Chrome Ichiro #7 HC",
      "2001 Chrome Ichiro #7 HC PC",
      "2001 Chrome Ichiro #7 PC",
    ]);
  });

  test("past sixteen readings the chips read all one way, then all the other", () => {
    const tokens = Array.from({ length: 6 }, (_, i) => `Z${i}`);
    const inputs: ListingCardInputs = {
      year: "2001",
      setName: "Chrome",
      cardNumber: "7",
      playerNames: ["Ichiro"],
      otherAttributes: tokens,
      attributeTags: tokens.map((token) => ({ token, meaning: {} })),
    };
    expect(preNeo915Inputs(inputs)).toHaveLength(1);
  });
});

describe("two tags with one chip show it once", () => {
  const tags = tagMapFromRows([
    { token: "HC", meaning: { chip: "CO", name: "Head Coach" } },
    { token: "AC", meaning: { chip: "co", name: "Assistant Coach" } },
    { token: "ST", meaning: { chip: "SC" } },
  ]);
  const inputs: ListingCardInputs = {
    year: "2001",
    setName: "Chrome",
    cardNumber: "7",
    playerNames: ["Ichiro"],
    otherAttributes: ["HC", "ST", "AC", "ZZ"],
    attributeTags: tagMapForTokens(tags, ["HC", "ST", "AC", "ZZ"]),
  };

  test("the chip is said once, where its first tag stands; an unknown token stays raw", () => {
    expect(titleAttributesOf(inputs)).toEqual(["CO", "SC", "ZZ"]);
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7 CO SC ZZ");
  });

  test("each name still has its description line", () => {
    const lines = generateListingDescription(inputs).split("\n");
    expect(lines).toContain("Head Coach (HC).");
    expect(lines).toContain("Assistant Coach (AC).");
    expect(lines.some((l) => l.includes("(ST)"))).toBe(false);
    expect(lines).toContain("Attribute: ZZ.");
  });
});

describe("a chip with a space", () => {
  const inputs: ListingCardInputs = {
    year: "2001",
    setName: "Chrome",
    cardNumber: "7",
    playerNames: ["Ichiro"],
    otherAttributes: ["AB"],
    attributeTags: [{ token: "AB", meaning: { chip: "A B" } }],
  };

  test("it is one chip in the title, and the left-out line finds it as a phrase", () => {
    expect(assessListingTitle(inputs).title).toBe("2001 Chrome Ichiro #7 A B");
    expect(leftOutOfTitle(inputs, "2001 Chrome Ichiro #7 A B")).not.toContain("A B");
    expect(leftOutOfTitle(inputs, "2001 Chrome Ichiro #7")).toContain("A B");
  });
});

describe("the description line a name prints", () => {
  test("a name prints as Name (TOKEN). and a chip with no name prints nothing", () => {
    const inputs: ListingCardInputs = {
      year: "2001",
      setName: "Chrome",
      cardNumber: "7",
      playerNames: ["Ichiro"],
      otherAttributes: ["HC", "1ST", "PC"],
      attributeTags: [
        { token: "HC", meaning: { chip: "HC", name: "Head Coach" } },
        { token: "1ST", meaning: { chip: "1st", name: "First Card" } },
        { token: "PC", meaning: { chip: "PC" } },
      ],
    };
    const text = generateListingDescription(inputs);
    expect(text.split("\n")).toEqual(
      expect.arrayContaining(["Head Coach (HC).", "First Card (1st)."]),
    );
    expect(text).not.toContain("PC");
    expect(readsAsGeneratedDescription(text)).toBe(true);
  });

  test("readsAsGeneratedDescription takes (1st) after any name, and still refuses lower case brackets that are text", () => {
    const head = "2001 Chrome card of Ichiro, #7.";
    expect(readsAsGeneratedDescription(`${head}\nFirst Card (1st).`)).toBe(true);
    expect(readsAsGeneratedDescription(`${head}\nOpening Day Card (1st).`)).toBe(true);
    expect(readsAsGeneratedDescription(`${head}\nFirst Card (2nd).`)).toBe(false);
    expect(readsAsGeneratedDescription(`${head}\nFirst Card (see photos).`)).toBe(false);
  });
});
