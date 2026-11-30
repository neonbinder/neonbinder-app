/**
 * NEO-693 — the collector's trait words are read from a card's chips through
 * `cardTraits`, never from the `isRookie` / `isRelic` columns or trait feature
 * keys.
 */

import { describe, expect, test } from "vitest";
import { cardFeatures } from "./catalogView";
import type { Doc } from "../_generated/dataModel";

const card = (fields: Partial<Doc<"cardChecklist">>) => fields as Doc<"cardChecklist">;

describe("cardFeatures reads the chips (NEO-693)", () => {
  test("RC, AU, RELIC and SP/SSP come from attributes, in the collector's order", () => {
    expect(cardFeatures(card({ attributes: ["SSP", "RELIC", "AU", "RC", "platform-attr"] }))).toEqual([
      "RC",
      "AU",
      "Relic",
      "SP",
    ]);
    expect(cardFeatures(card({ attributes: ["sp"] }))).toEqual(["SP"]);
  });

  test("a column or a trait feature key says nothing any more", () => {
    expect(
      cardFeatures(
        card({
          isRookie: true,
          isRelic: true,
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
