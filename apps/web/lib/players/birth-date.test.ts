import { describe, expect, it } from "vitest";
import { birthDateYear, formatBirthDate } from "./birth-date";

describe("formatBirthDate", () => {
  it("writes the date for people", () => {
    expect(formatBirthDate("1994-05-04")).toBe("May 4, 1994");
    expect(formatBirthDate("1969-12-31")).toBe("December 31, 1969");
  });
  it("returns null for anything that is not an ISO date", () => {
    expect(formatBirthDate("May 4, 1994")).toBeNull();
    expect(formatBirthDate("1994-13-01")).toBeNull();
    expect(formatBirthDate("")).toBeNull();
  });
});

describe("birthDateYear", () => {
  it("reads the year", () => {
    expect(birthDateYear("1994-05-04")).toBe(1994);
    expect(birthDateYear("nope")).toBeNull();
  });
});
