/**
 * NEO-714 (Jason, 2026-12-01: "We do want to fill in ebay since it is a known
 * print run"): `buildEbayAspects` fills Print Run from `unnumberedPrintRun`
 * only when the card has no serial /N; a /N always wins.
 */
import { describe, expect, test } from "vitest";
import { buildEbayAspects } from "./ebayListing";

const base = { cardNumber: "12", sport: "Baseball" };

describe("buildEbayAspects - Print Run from an unnumbered print run (NEO-714)", () => {
  test("a serial /N only fills Print Run with it", () => {
    expect(buildEbayAspects({ ...base, printRun: 99 })["Print Run"]).toEqual(["99"]);
  });

  test("an unnumbered print run only fills Print Run with it", () => {
    expect(buildEbayAspects({ ...base, unnumberedPrintRun: 25812 })["Print Run"]).toEqual(["25812"]);
  });

  test("both: the /N wins", () => {
    expect(
      buildEbayAspects({ ...base, printRun: 99, unnumberedPrintRun: 25812 })["Print Run"],
    ).toEqual(["99"]);
  });

  test("neither leaves the aspect out", () => {
    expect(buildEbayAspects({ ...base })["Print Run"]).toBeUndefined();
  });

  test.each([0, -3, 1.5, NaN])("an unusable unnumbered run %j is left out", (n) => {
    expect(buildEbayAspects({ ...base, unnumberedPrintRun: n })["Print Run"]).toBeUndefined();
  });

  test("an unusable /N does not block a good unnumbered run", () => {
    expect(
      buildEbayAspects({ ...base, printRun: 0, unnumberedPrintRun: 500 })["Print Run"],
    ).toEqual(["500"]);
  });
});
