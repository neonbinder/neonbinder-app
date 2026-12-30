import { describe, expect, it } from "vitest";
import { asksForSerial } from "./serialAsk";

/** NEO-1098 — which Add Cards tiles ask for a serial number. */
describe("asksForSerial", () => {
  it("asks for a print run, or a serial read or typed, cleared included", () => {
    expect(asksForSerial({ hasPrintRun: true })).toBe(true);
    expect(asksForSerial({ serialNumber: "12/99", hasPrintRun: false })).toBe(true);
    expect(asksForSerial({ serialNumber: "" })).toBe(true);
    expect(asksForSerial({ hasPrintRun: false })).toBe(false);
    expect(asksForSerial({})).toBe(false);
  });
});
