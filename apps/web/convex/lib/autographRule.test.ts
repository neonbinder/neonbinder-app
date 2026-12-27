/**
 * NEO-978 — a known autograph type (On Card, Sticker/Label) always means the
 * card is signed; AU with no known type waits for an answer; AU taken off
 * clears the type.
 */
import { describe, expect, test } from "vitest";
import { autographChipMissing, autographTypeMissing, chipWriteInStep, withAutographChip } from "./autographRule";

describe("autographRule", () => {
  test.each(["On Card", "Sticker/Label"])("%s adds AU once", (type) => {
    expect(withAutographChip(["RC"], type)).toEqual(["RC", "AU"]);
    expect(withAutographChip(["au"], type)).toEqual(["au"]);
    expect(withAutographChip(undefined, type)).toEqual(["AU"]);
  });

  test.each([undefined, "None", "", "Yes"])("%s is not a known type and adds nothing", (type) => {
    expect(withAutographChip(["RC"], type)).toEqual(["RC"]);
    const features = type === undefined ? undefined : { autographed: type };
    expect(autographChipMissing({ attributes: ["RC"], features })).toBe(false);
    expect(autographTypeMissing({ attributes: ["AU"], features })).toBe(true);
    expect(autographTypeMissing({ attributes: ["RC"], features })).toBe(false);
  });

  test("a type with no chip is missing its chip, and a complete card is missing nothing", () => {
    expect(autographChipMissing({ features: { autographed: "On Card" } })).toBe(true);
    const whole = { attributes: ["AU"], features: { autographed: "On Card" } };
    expect([autographChipMissing(whole), autographTypeMissing(whole)]).toEqual([false, false]);
  });

  test("taking AU off clears the type and only the type", () => {
    const stored = { attributes: ["AU", "RC"], features: { autographed: "On Card", signedBy: "A", era: "Modern" } };
    expect(chipWriteInStep(stored, ["RC"])).toEqual({ attributes: ["RC"], features: { signedBy: "A", era: "Modern" } });
    expect(stored.features.autographed).toBe("On Card");
  });

  test("another chip write keeps the type, and puts a missing AU on", () => {
    const features = { autographed: "Sticker/Label" };
    expect(chipWriteInStep({ attributes: ["AU"], features }, ["AU", "SP"])).toEqual({ attributes: ["AU", "SP"] });
    expect(chipWriteInStep({ attributes: ["RC"], features }, ["RC", "SP"])).toEqual({ attributes: ["RC", "SP", "AU"] });
    expect(chipWriteInStep({ attributes: ["AU"] }, [])).toEqual({ attributes: [] });
  });
});
