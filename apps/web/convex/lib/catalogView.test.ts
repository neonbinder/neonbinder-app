/**
 * NEO-693 — the collector's trait words are read from a card's chips through
 * `cardTraits`, never from the `isRookie` / `isRelic` columns or trait feature
 * keys.
 */

import { describe, expect, test } from "vitest";
import { RULE_FEATURES } from "../../lib/collection/binder-rule";
import { cardFeatureValidator, cardFeatures, nameMismatch } from "./catalogView";
import type { Doc } from "../_generated/dataModel";

const card = (fields: Partial<Doc<"cardChecklist">>) => fields as Doc<"cardChecklist">;

describe("cardFeatures reads the chips (NEO-693)", () => {
  test("RC, AU, RELIC and SP/SSP come from attributes, in the collector's order", () => {
    expect(cardFeatures(card({ attributes: ["SSP", "RELIC", "AU", "RC", "platform-attr"] }))).toEqual([
      "RC",
      "AU",
      "Relic",
      "SP",
      "SSP",
    ]);
    expect(cardFeatures(card({ attributes: ["sp"] }))).toEqual(["SP"]);
  });

  test("a trait feature key says nothing any more", () => {
    expect(
      cardFeatures(
        card({
          features: { isRookie: "true", isRelic: "true", shortPrint: "SP", autographed: "On Card" },
        }),
      ),
    ).toEqual([]);
  });

  test("AU is the chip, with or without a format", () => {
    expect(cardFeatures(card({ attributes: ["AU"], features: { autographed: "None" } }))).toEqual(["AU"]);
    expect(cardFeatures(card({ attributes: ["AU"], features: { autographed: "On Card" } }))).toEqual(["AU"]);
  });

  test("no chips, no traits", () => {
    expect(cardFeatures(card({}))).toEqual([]);
    expect(cardFeatures(card({ attributes: [] }))).toEqual([]);
  });
});

describe("cardFeatures reads every chip (NEO-743)", () => {
  test("SP alone is SP; SSP is both SP and SSP", () => {
    expect(cardFeatures(card({ attributes: ["SP"] }))).toEqual(["SP"]);
    expect(cardFeatures(card({ attributes: ["SSP"] }))).toEqual(["SP", "SSP"]);
  });

  test("every chip maps to its own key, in the picker's order", () => {
    const chips = ["1st", "pb", "ir", "dp", "CO", "AW", "PS", "RB", "HL", "AS", "LL", "CL", "TC", "REPRINT", "CASEHIT", "FY", "UER", "ERR", "VAR", "MGR", "PROSPECT"];
    expect(cardFeatures(card({ attributes: chips }))).toEqual([
      "PROSPECT",
      "MGR",
      "VAR",
      "ERR",
      "UER",
      "FY",
      "CASEHIT",
      "REPRINT",
      "TC",
      "CL",
      "LL",
      "AS",
      "HL",
      "RB",
      "PS",
      "AW",
      "CO",
      "DP",
      "IR",
      "PB",
      "1ST",
    ]);
  });

  test("a chip the binder has no line for (EXCH, NUM, unmatched) says nothing", () => {
    expect(cardFeatures(card({ attributes: ["EXCH", "NUM", "unmatched-bsc", "SN25"] }))).toEqual([]);
  });

  test("VAR is a variation however the card says so: the chip, a name, or a link", () => {
    expect(cardFeatures(card({ attributes: ["VAR"] }))).toEqual(["VAR"]);
    expect(cardFeatures(card({ cardVariation: "Sliding" }))).toEqual(["VAR"]);
    expect(cardFeatures(card({ cardVariation: "  " }))).toEqual([]);
    expect(
      cardFeatures(card({ variationOfCardId: "k17abc" as Doc<"cardChecklist">["variationOfCardId"] })),
    ).toEqual(["VAR"]);
  });

  test("ERR and UER are each read from their own chip", () => {
    expect(cardFeatures(card({ attributes: ["UER"] }))).toEqual(["UER"]);
    expect(cardFeatures(card({ attributes: ["ERR", "UER"] }))).toEqual(["ERR", "UER"]);
  });

  test("the validator accepts exactly the keys a rule line can name", () => {
    const literals = cardFeatureValidator.members.map((m) => (m as { value: string }).value);
    expect([...literals].sort()).toEqual([...RULE_FEATURES].sort());
  });
});

describe("cardFeatures matches a card-type rule by the token or by a tag's chip text (NEO-743, NEO-915)", () => {
  const tags = [
    { token: "HC", meaning: { chip: "CO", name: "Coach" } },
    // The starting tag's chip was renamed on the Tags page: the rule still sees LL by its token.
    { token: "LL", meaning: { chip: "LEAD", name: "League Leaders" } },
    // A tag an admin added whose chip reads as a card type.
    { token: "TEAMCD", meaning: { chip: "tc" } },
    { token: "NAMEONLY", meaning: { name: "A name" } },
  ];

  test("a tag with the chip CO is a CO card, only given the vocabulary", () => {
    expect(cardFeatures(card({ attributes: ["HC"] }), tags)).toEqual(["CO"]);
    expect(cardFeatures(card({ attributes: ["HC"] }), tags)).toEqual(cardFeatures(card({ attributes: ["CO"] })));
    expect(cardFeatures(card({ attributes: ["HC"] }))).toEqual([]);
    expect(cardFeatures(card({ attributes: ["RC", "HC", "co"] }), tags)).toEqual(["RC", "CO"]);
  });

  test("a stored token is a card type whatever its tag's chip says: a rule survives an edit", () => {
    expect(cardFeatures(card({ attributes: ["LL"] }), tags)).toEqual(["LL"]);
    expect(cardFeatures(card({ attributes: ["LL"] }))).toEqual(["LL"]);
    expect(cardFeatures(card({ attributes: ["1ST", "TC", "pb"] }))).toEqual(["TC", "PB", "1ST"]);
  });

  test("a chip text is compared ignoring case, and a name alone is no chip", () => {
    expect(cardFeatures(card({ attributes: ["TEAMCD"] }), tags)).toEqual(["TC"]);
    expect(cardFeatures(card({ attributes: ["NAMEONLY"] }), tags)).toEqual([]);
  });
});

describe("cardFeatures reads a tag mapped to RC as RC (NEO-743, Jason 2026-12-08)", () => {
  const tags = [{ token: "ROO", meaning: { chip: "RC" } }];

  test("a rookie rule and the Features list see it, only given the vocabulary", () => {
    expect(cardFeatures(card({ attributes: ["ROO"] }), tags)).toEqual(["RC"]);
    expect(cardFeatures(card({ attributes: ["ROO"] }), tags)).toEqual(cardFeatures(card({ attributes: ["RC"] })));
    expect(cardFeatures(card({ attributes: ["ROO"] }))).toEqual([]);
  });
});

describe("nameMismatch", () => {
  const card = (...players: string[]) => ({ players: players.map((name) => ({ name })) });

  test("accents, hyphens, case and link order agree", () => {
    expect(nameMismatch(card("José Ramírez"), card("Jose Ramirez"))).toBeNull();
    expect(nameMismatch(card("Shin-Soo Choo"), card("shin soo choo"))).toBeNull();
    expect(nameMismatch(card("Dan Marino", "Mark Duper"), card("Mark Duper", "Dan Marino"))).toBeNull();
    const cameos = (...names: string[]) => ({ players: [], secondaryPlayers: card(...names).players });
    expect(nameMismatch(cameos("A One", "B Two"), cameos("B Two", "A One"))).toBeNull();
    expect(nameMismatch(card("Dolphins Leaders"), { players: [], cardName: "Dolphins Leaders " })).toBeNull();
  });

  test("a doubled space inside a name agrees", () => {
    expect(nameMismatch(card("Ken  Griffey   Jr."), card("Ken Griffey Jr."))).toBeNull();
    expect(nameMismatch(card("Smith - Jones"), card("Smith-Jones"))).toBeNull();
    expect(nameMismatch(card("Ken  Griffey", "Barry Bonds"), card("Barry  Bonds", "Ken Griffey"))).toBeNull();
    expect(nameMismatch({ players: [], cardName: "Dolphins  Leaders" }, { players: [], cardName: "Dolphins Leaders" })).toBeNull();
  });

  test("different subjects are given as each card reads", () => {
    expect(nameMismatch(card("Dan Marino", "Mark Duper"), card("Dan Marino"))).toEqual({
      yours: "Dan Marino / Mark Duper",
      theirs: "Dan Marino",
    });
    expect(nameMismatch(card("Dan Marino"), card())).toEqual({ yours: "Dan Marino", theirs: "" });
  });
});
