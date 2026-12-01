/**
 * NEO-710 — a row's default Print run (`features.defaultPrintRun`): a node-only
 * key, validated as a whole number from 1 to 1,000,000, and read for a NEW card
 * through the one helper `bornCardPrintRun`.
 */

import { describe, expect, test } from "vitest";
import {
  bornCardPrintRun,
  inheritableFeatures,
  NODE_ONLY_FEATURE_KEYS,
  validateFeatureValue,
} from "./deriveCardFeatures";

describe("defaultPrintRun is node-only", () => {
  test("it is listed with the node-only keys", () => {
    expect(NODE_ONLY_FEATURE_KEYS.has("defaultPrintRun")).toBe(true);
  });

  test("inheritableFeatures drops it and keeps the rest", () => {
    expect(inheritableFeatures({ defaultPrintRun: "99", year: "2024" })).toEqual({
      year: "2024",
    });
  });
});

describe("validateFeatureValue — defaultPrintRun", () => {
  test.each(["1", "99", "1000000"])("accepts %s", (value) => {
    expect(() => validateFeatureValue("defaultPrintRun", value)).not.toThrow();
  });

  test.each(["0", "-1", "2.5", "abc", "1000001", " 5", "5 ", "1e3", "0099x"])(
    "refuses %s",
    (value) => {
      expect(() => validateFeatureValue("defaultPrintRun", value)).toThrow(
        /Invalid defaultPrintRun/,
      );
    },
  );

  test("another key is not affected", () => {
    expect(() => validateFeatureValue("year", "0")).not.toThrow();
  });
});

describe("bornCardPrintRun", () => {
  test("the card's own run wins over the row's", () => {
    expect(bornCardPrintRun(50, { defaultPrintRun: "99" })).toBe(50);
  });

  test("a card with none takes the row's", () => {
    expect(bornCardPrintRun(undefined, { defaultPrintRun: "99" })).toBe(99);
  });

  test("neither gives undefined", () => {
    expect(bornCardPrintRun(undefined, {})).toBeUndefined();
    expect(bornCardPrintRun(undefined, undefined)).toBeUndefined();
  });

  test("a malformed stored default gives undefined", () => {
    for (const bad of ["", "abc", "0", "-3", "2.5", "1000001"]) {
      expect(bornCardPrintRun(undefined, { defaultPrintRun: bad })).toBeUndefined();
    }
  });

  test("a card's own run is kept even when the stored default is malformed", () => {
    expect(bornCardPrintRun(7, { defaultPrintRun: "abc" })).toBe(7);
  });
});
