/**
 * NEO-743 / NEO-915 — the card-tag vocabulary's effect on a listing, through the
 * one map resolved at the `listingInputsForCard` boundary:
 *
 *   | state            | title    | description     | eBay Features |
 *   | unknown          | raw      | "Attribute: X." | raw           |
 *   | name only        | out      | "Name (X)."     | the name      |
 *   | chip only        | the chip | no line         | the chip      |
 *   | chip and name    | the chip | "Name (X)."     | the name      |
 *   | neither (left out) | out    | no line         | nothing       |
 *
 * plus the Regenerate recogniser (`readsAsGeneratedDescription`) and the
 * attention check.
 */
import { describe, expect, test } from "vitest";
import {
  assessListingTitle,
  earlierBuildInputs,
  generateListingDescription,
  leftOutOfTitle,
  preNeo693Inputs,
  readsAsGeneratedDescription,
  titleAttributesOf,
  type ListingCardInputs,
} from "./generateListing";
import { listingInputsForCard, mergeCardFeatures, type ListingSetContext } from "./listingInputs";
import { deriveCardAttention, type AttentionCardRow } from "./cardAttention";
import { buildEbayAspects, ebayFeatureWords } from "../lib/ebayListing";
import { cardTraits } from "../lib/cardAttributes";
import { startingTagMap, tagMapFromRows, type AttributeTagMap } from "../lib/attributeTags";

const base = { year: "2001", setName: "Chrome", cardNumber: "7", playerNames: ["Ichiro"] };
const named = (name: string) => ({ name });
/** A tag with neither a chip nor a name: left out of listings. */
const dropped = {};
const vocabulary: AttributeTagMap = tagMapFromRows([
  { token: "XYZ", meaning: named("Cross Zone") },
  { token: "QQQ", meaning: dropped },
]);

/** The inputs a card with these chips resolves to, through the real boundary. */
function inputsFor(attributes: string[], set: Partial<ListingSetContext> = { attributeTags: vocabulary }) {
  return listingInputsForCard(
    { cardNumber: "7", attributes },
    { sportValue: "Baseball", setNameValue: "Chrome", ...set },
    { playerNames: ["Ichiro"] },
    { season: "2001" },
  );
}
const lines = (inputs: ListingCardInputs) => generateListingDescription(inputs).split("\n");

describe("the boundary resolves a card's own slice of the vocabulary", () => {
  test("a card carries entries only for its own chips that have a row", () => {
    expect(inputsFor(["xyz", "Foo"]).attributeTags).toEqual([
      { token: "XYZ", meaning: named("Cross Zone") },
    ]);
    expect(inputsFor(["Foo"]).attributeTags).toBeUndefined();
  });

  test("no vocabulary, or a card with no tag chip, builds exactly the inputs it did before", () => {
    expect(inputsFor(["Foo"], {})).toEqual(inputsFor(["Foo"], { attributeTags: [] }));
    expect("attributeTags" in inputsFor(["RC"])).toBe(false);
    expect(inputsFor(["XYZ"], {}).otherAttributes).toEqual(["XYZ"]);
  });

  test("preNeo693Inputs drops the slice with the chips it describes", () => {
    expect(preNeo693Inputs(inputsFor(["XYZ"])).attributeTags).toBeUndefined();
  });
});

describe("title", () => {
  test("unknown stays in, as production has it", () => {
    expect(assessListingTitle(inputsFor(["Foo"])).title).toBe(
      `${assessListingTitle(inputsFor([])).title} Foo`,
    );
    // And with no vocabulary at all, as before the table existed.
    expect(assessListingTitle(inputsFor(["Foo"], {})).title).toBe(
      assessListingTitle(inputsFor(["Foo"])).title,
    );
  });

  test("named and left-out tags are out", () => {
    const plain = assessListingTitle(inputsFor([])).title;
    expect(assessListingTitle(inputsFor(["XYZ"])).title).toBe(plain);
    expect(assessListingTitle(inputsFor(["QQQ"])).title).toBe(plain);
  });

  test("a card with a defined and an unknown tag keeps only the unknown one", () => {
    const inputs = inputsFor(["XYZ", "Foo", "QQQ"]);
    expect(titleAttributesOf(inputs)).toEqual(["Foo"]);
    expect(assessListingTitle(inputs).title.endsWith("Foo")).toBe(true);
  });

  test("a defined tag is not 'left out to fit' either", () => {
    const inputs = inputsFor(["XYZ", "QQQ"]);
    expect(leftOutOfTitle(inputs, "")).not.toContain("XYZ");
    expect(leftOutOfTitle(inputs, "")).not.toContain("QQQ");
  });

  test("a code chip is never touched by the vocabulary", () => {
    const hostile = tagMapFromRows([{ token: "FY", meaning: dropped }]);
    expect(assessListingTitle(inputsFor(["FY"], { attributeTags: hostile })).title).toContain("FY");
  });
});

describe("description", () => {
  test("unknown is production's line, unchanged", () => {
    expect(lines(inputsFor(["Foo"]))).toContain("Attribute: Foo.");
  });

  test("named says 'Name (TOKEN).' with the token as the table has it", () => {
    const all = lines(inputsFor(["xyz"]));
    expect(all).toContain("Cross Zone (XYZ).");
    expect(all.some((l) => l.startsWith("Attribute:"))).toBe(false);
  });

  test("dropped has no line at all", () => {
    const all = lines(inputsFor(["QQQ"]));
    expect(all.join("\n")).not.toContain("QQQ");
    expect(all).toEqual(lines(inputsFor([])));
  });

  test("lines keep the chips' order among the other chips", () => {
    const all = lines(inputsFor(["FY", "XYZ", "Foo", "QQQ"]));
    expect(all.filter((l) => /\(XYZ\)|FY|Foo/.test(l))).toEqual([
      "First Year (FY).",
      "Cross Zone (XYZ).",
      "Attribute: Foo.",
    ]);
  });
});

describe("readsAsGeneratedDescription", () => {
  test("every state's generated description still reads as generated", () => {
    for (const chips of [["Foo"], ["XYZ"], ["QQQ"], ["XYZ", "Foo", "QQQ"], ["1ST"]]) {
      expect(readsAsGeneratedDescription(generateListingDescription(inputsFor(chips))), chips.join()).toBe(true);
    }
  });

  test("a named name that carries a full stop inside reads as generated", () => {
    const tags = tagMapFromRows([{ token: "XYZ", meaning: named("Jr. Edition") }]);
    expect(readsAsGeneratedDescription(generateListingDescription(inputsFor(["XYZ"], { attributeTags: tags })))).toBe(true);
  });

  test("a hand-written line of another shape is not generated", () => {
    const generated = generateListingDescription(inputsFor(["XYZ"]));
    for (const typed of [
      "Mint condition, ships fast.",
      "Cross Zone (XYZ)",
      "Cross Zone (XYZ). Great card.",
      "(XYZ).",
      " (XYZ).",
      `${"x".repeat(41)} (XYZ).`,
      `Cross Zone (${"X".repeat(33)}).`,
    ]) {
      expect(readsAsGeneratedDescription(`${generated}\n${typed}`), typed).toBe(false);
    }
  });

  test("an operator's bracketed note is not a generated line; a generated token line is (NEO-743 S2)", () => {
    const opening = generateListingDescription(inputsFor([]));
    for (const typed of ["Great condition (see photos).", "Centered well (60/40)."]) {
      expect(readsAsGeneratedDescription(`${opening}\n${typed}`), typed).toBe(false);
    }
    expect(readsAsGeneratedDescription(`${opening}\nHall of Fame Patch (HOFP).`)).toBe(true);
  });

  test("a long run of near-misses is rejected quickly (bounded, no backtracking blow-up)", () => {
    const generated = generateListingDescription(inputsFor([]));
    const nasty = `${"a ".repeat(400)}(${"(".repeat(400)}`;
    const start = Date.now();
    expect(readsAsGeneratedDescription(`${generated}\n${nasty}`)).toBe(false);
    expect(Date.now() - start).toBeLessThan(200);
  });
});

describe("eBay Features", () => {
  const traits = (attrs: string[]) => cardTraits({ attributes: attrs });
  const tags = (attrs: string[]) => inputsFor(attrs).attributeTags;

  test("unknown goes raw, named goes as its name, dropped goes nowhere", () => {
    expect(ebayFeatureWords(traits(["Foo"]), tags(["Foo"]))).toEqual(["Foo"]);
    expect(ebayFeatureWords(traits(["XYZ"]), tags(["XYZ"]))).toEqual(["Cross Zone"]);
    expect(ebayFeatureWords(traits(["QQQ"]), tags(["QQQ"]))).toEqual([]);
    expect(ebayFeatureWords(traits(["XYZ", "QQQ", "Foo", "RC"]), tags(["XYZ", "QQQ", "Foo"]))).toEqual([
      "Rookie",
      "Cross Zone",
      "Foo",
    ]);
  });

  test("with no vocabulary a tag reads as it always did", () => {
    expect(ebayFeatureWords(traits(["XYZ"]))).toEqual(["XYZ"]);
  });

  test("buildEbayAspects carries the vocabulary into Features", () => {
    const aspects = buildEbayAspects({
      cardNumber: "7",
      attributes: ["XYZ", "QQQ", "Foo"],
      attributeTags: tags(["XYZ", "QQQ", "Foo"]),
    });
    expect(aspects.Features).toEqual(["Cross Zone", "Foo"]);
  });
});

describe("attention: unknownTag", () => {
  const row = (attributes: string[]): AttentionCardRow => ({
    playerIds: ["p1"],
    teamOnCardIds: ["t1"],
    platformData: {},
    listingTitle: "2024 Topps #1 Mike Trout",
    attributes,
  });
  const items = (attributes: string[], knownTags?: AttributeTagMap) =>
    deriveCardAttention(row(attributes), { knownTags }).items;

  test("a chip nothing defines is a blue check carrying the chips as stored", () => {
    const got = deriveCardAttention(row(["Foo", "xyz", "bar"]), { knownTags: vocabulary });
    expect(got.items).toEqual([{ level: "check", kind: "unknownTag", tokens: ["Foo", "bar"] }]);
    expect(got.level).toBe("check");
  });

  test("a named or left-out tag, a code chip and a print run raise nothing", () => {
    expect(items(["XYZ", "QQQ", "RC", "FY", "UNMATCHED-1", "SN25", "1/1"], vocabulary)).toEqual([]);
  });

  test("a card-type chip is a tag now: known when the list has it, unknown when it was forgotten", () => {
    expect(items(["TC"], startingTagMap())).toEqual([]);
    expect(items(["TC"], [])).toEqual([{ level: "check", kind: "unknownTag", tokens: ["TC"] }]);
  });

  test("with no vocabulary read, nothing is raised: missing data is not a claim", () => {
    expect(items(["Foo"], undefined)).toEqual([]);
    expect(deriveCardAttention(row(["Foo"])).items).toEqual([]);
  });

  test("an empty vocabulary that WAS read leaves a foreign chip unknown", () => {
    expect(items(["Foo"], [])).toEqual([{ level: "check", kind: "unknownTag", tokens: ["Foo"] }]);
  });

  test("never pink: it does not hold the parallels back and sits before the title items", () => {
    const got = deriveCardAttention(
      { ...row(["Foo"]), listingTitleTruncated: true },
      { knownTags: [] },
    );
    expect(got.items.map((i) => i.kind)).toEqual(["unknownTag", "titleCut"]);
    expect(got.items.every((i) => i.level === "check")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// NEO-915 (Jason, 2026-12-19: "If a tag has a chip then we show it in the
// attributes under that chip ... If a tag has a name then it is printed in the
// description. All Chips get added to the title") — a tag with a chip and a name
// ---------------------------------------------------------------------------

describe("a tag with a chip and a name", () => {
  const hc: AttributeTagMap = tagMapFromRows([
    { token: "HC", meaning: { chip: "CO", name: "Head Coach" } },
    { token: "XYZ", meaning: named("Cross Zone") },
    { token: "NN", meaning: { chip: "NN" } },
  ]);
  const withMap = { attributeTags: hc };

  test("the card keeps its stored token; the chip is in the title, the name in the description", () => {
    const viaTag = inputsFor(["HC"], withMap);
    expect(viaTag.otherAttributes).toEqual(["HC"]);
    expect(viaTag.attributeTags).toEqual([{ token: "HC", meaning: { chip: "CO", name: "Head Coach" } }]);
    expect(assessListingTitle(viaTag).title).toBe(`${assessListingTitle(inputsFor([])).title} CO`);
    const all = lines(viaTag);
    expect(all).toContain("Head Coach (HC).");
    expect(all.some((l) => l.startsWith("Attribute:"))).toBe(false);
    expect(readsAsGeneratedDescription(generateListingDescription(viaTag), viaTag)).toBe(true);
  });

  test("a chip with no name has no description line; a name with no chip has no title text", () => {
    const chipOnly = inputsFor(["NN"], withMap);
    expect(assessListingTitle(chipOnly).title.endsWith(" NN")).toBe(true);
    expect(lines(chipOnly)).toEqual(lines(inputsFor([])));
    const nameOnly = inputsFor(["XYZ"], withMap);
    expect(assessListingTitle(nameOnly).title).toBe(assessListingTitle(inputsFor([])).title);
  });

  test("without the row the tag is unknown again, as production reads it", () => {
    const unknown = inputsFor(["HC"], { attributeTags: [] });
    expect(generateListingDescription(unknown)).toContain("Attribute: HC.");
    expect(assessListingTitle(unknown).title).toContain("HC");
  });

  test("eBay Features says the name, else the chip", () => {
    const facts = { ...base, attributes: ["HC", "NN"] };
    const viaTag = buildEbayAspects({ ...facts, attributeTags: inputsFor(["HC", "NN"], withMap).attributeTags });
    expect(viaTag.Features).toEqual(["Head Coach", "NN"]);
    expect(buildEbayAspects(facts).Features).toEqual(["HC", "NN"]);
  });

  test("cardTraits keeps every token but one whose chip is RC; no map, no change", () => {
    expect(cardTraits({ attributes: ["HC", "co"] }, hc).other).toEqual(["HC", "co"]);
    expect(cardTraits({ attributes: ["HC"] }).other).toEqual(["HC"]);
  });
});

describe("a tag mapped to RC reads exactly as a stored RC (Jason, 2026-12-08)", () => {
  const rooToRc: AttributeTagMap = tagMapFromRows([{ token: "ROO", meaning: { chip: "RC" } }]);
  const withMap = { attributeTags: rooToRc };

  test("title and description are identical to a card stored with RC", () => {
    const viaTag = inputsFor(["ROO"], withMap);
    const stored = inputsFor(["RC"], withMap);
    expect(viaTag.isRookie).toBe(true);
    expect(viaTag).toEqual(stored);
    expect(assessListingTitle(viaTag)).toEqual(assessListingTitle(stored));
    expect(assessListingTitle(viaTag).title).toMatch(/\bRC\b/);
    expect(assessListingTitle(viaTag).title).not.toContain("ROO");
    expect(generateListingDescription(viaTag)).toBe(generateListingDescription(stored));
    expect(generateListingDescription(viaTag)).toContain("Rookie Card (RC).");
    expect(generateListingDescription(viaTag)).not.toContain("ROO");
    expect(readsAsGeneratedDescription(generateListingDescription(viaTag), viaTag)).toBe(true);
  });

  test("without the row the tag is unknown again, as production reads it", () => {
    const unknown = inputsFor(["ROO"], { attributeTags: [] });
    expect(unknown.isRookie).toBeUndefined();
    expect(generateListingDescription(unknown)).toContain("Attribute: ROO.");
  });

  test("a card holding both reads one rookie", () => {
    expect(inputsFor(["RC", "roo"], withMap)).toEqual(inputsFor(["RC"], withMap));
  });

  test("eBay Features says Rookie, as a stored RC does", () => {
    const viaTag = buildEbayAspects({
      ...base,
      attributes: ["ROO"],
      attributeTags: [{ token: "ROO", meaning: { chip: "RC" } }],
    });
    const stored = buildEbayAspects({ ...base, attributes: ["RC"] });
    expect(viaTag.Features).toEqual(["Rookie"]);
    expect(viaTag.Features).toEqual(stored.Features);
    expect(buildEbayAspects({ ...base, attributes: ["ROO"] }).Features).toEqual(["ROO"]);
  });

  test("the features a new card is born with are the same (deriveCardFeatures)", () => {
    const set = { sportValue: "Baseball", setNameValue: "Chrome", attributeTags: rooToRc };
    const merged = (attributes: string[]) =>
      mergeCardFeatures({ cardNumber: "7", attributes }, set);
    expect(merged(["ROO"])).toEqual(merged(["RC"]));
  });
});

describe("a tag mapped to RC that has a name (NEO-915)", () => {
  // Jason, 2026-12-19: "If a tag has a name then it is printed in the description."
  const rookieOfYear: AttributeTagMap = tagMapFromRows([
    { token: "ROO", meaning: { chip: "RC", name: "Rookie of the Year" } },
    { token: "XYZ", meaning: named("Cross Zone") },
  ]);
  const withName = { attributeTags: rookieOfYear };
  const unnamed: AttributeTagMap = tagMapFromRows([{ token: "ROO", meaning: { chip: "RC" } }]);

  test("it is the rookie trait and its name line follows the rookie wording", () => {
    const inputs = inputsFor(["ROO"], withName);
    expect(inputs.isRookie).toBe(true);
    expect(inputs.otherAttributes).toBeUndefined();
    expect(lines(inputs)).toEqual([
      "2001 Chrome card of Ichiro, #7.",
      "Rookie Card (RC).",
      "Rookie of the Year (ROO).",
      "Sport: Baseball.",
    ]);
    expect(assessListingTitle(inputs).title).toBe(assessListingTitle(inputsFor(["RC"], withName)).title);
    expect(readsAsGeneratedDescription(generateListingDescription(inputs))).toBe(true);
  });

  test("among other named tags it keeps its place after the rookie wording", () => {
    expect(lines(inputsFor(["XYZ", "ROO"], withName))).toEqual([
      "2001 Chrome card of Ichiro, #7.",
      "Rookie Card (RC).",
      "Rookie of the Year (ROO).",
      "Cross Zone (XYZ).",
      "Sport: Baseball.",
    ]);
  });

  test("a card holding RC as well reads one rookie line and the name", () => {
    expect(lines(inputsFor(["RC", "ROO"], withName)).filter((l) => l.startsWith("Rookie Card"))).toEqual([
      "Rookie Card (RC).",
    ]);
    expect(lines(inputsFor(["RC", "ROO"], withName))).toContain("Rookie of the Year (ROO).");
  });

  test("an RC tag without a name, and the plain RC chip, read exactly as before", () => {
    const stored = inputsFor(["RC"], { attributeTags: unnamed });
    const viaTag = inputsFor(["ROO"], { attributeTags: unnamed });
    expect(viaTag).toEqual(stored);
    expect(lines(viaTag)).toEqual(["2001 Chrome card of Ichiro, #7.", "Rookie Card (RC).", "Sport: Baseball."]);
    expect(lines(inputsFor(["RC"], withName))).toEqual(["2001 Chrome card of Ichiro, #7.", "Rookie Card (RC).", "Sport: Baseball."]);
  });

  test("a description written before the name was printed is still recognised as the builder's", () => {
    const inputs = inputsFor(["ROO"], withName);
    const before = "2001 Chrome card of Ichiro, #7.\nRookie Card (RC).\nSport: Baseball.";
    const forms = [inputs, ...earlierBuildInputs(inputs)].map((form) => generateListingDescription(form));
    expect(forms).toContain(before);
    expect(forms[0]).not.toBe(before);
    // Every earlier form of a card with no RC tag is unchanged by this.
    const plain = inputsFor(["XYZ"], withName);
    expect(earlierBuildInputs(plain).length).toBeGreaterThan(0);
  });

  test("eBay Features carries Rookie and the name, never RC", () => {
    const features = buildEbayAspects({
      ...base,
      sport: "Baseball",
      attributes: ["ROO"],
      attributeTags: [{ token: "ROO", meaning: { chip: "RC", name: "Rookie of the Year" } }],
    }).Features;
    expect(features).toEqual(["Rookie", "Rookie of the Year"]);
    expect(
      buildEbayAspects({
        ...base,
        sport: "Baseball",
        attributes: ["ROO"],
        attributeTags: [{ token: "ROO", meaning: { chip: "RC" } }],
      }).Features,
    ).toEqual(["Rookie"]);
  });
});
