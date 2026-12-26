import { describe, expect, it } from "vitest";
import { lineNames, lineSummary, lineWhat } from "./lineItems";

/** NEO-979 — a copy's title add-on says which of two alike it is. */
describe("a line with a title add-on", () => {
  const copy = (listingLabel?: string) => ({ quantity: 1, condition: "Excellent" as const, listingLabel });

  it("says the words after the grade and serial", () => {
    expect(lineWhat({ ...copy("FOX silver dress"), serialNumber: "1/1" })).toBe("Raw, Excellent · 1/1 · FOX silver dress");
    expect(lineSummary(copy("FOX silver dress"))).toBe("Raw, Excellent · FOX silver dress");
  });

  it("names two lines apart by their words, with no line number", () => {
    expect(lineNames([copy("FOX silver dress"), copy("GQ white dress")])).toEqual([
      "Raw, Excellent, FOX silver dress",
      "Raw, Excellent, GQ white dress",
    ]);
  });
});
