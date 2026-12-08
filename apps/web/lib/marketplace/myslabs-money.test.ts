import { describe, expect, it } from "vitest";
import { centsToField, dollarsWords, parseDollars, parsePercent } from "./myslabs-money";

describe("parseDollars", () => {
  it.each([
    ["10", 1000],
    ["$10", 1000],
    [" 10 ", 1000],
    ["12.5", 1250],
    ["12.50", 1250],
    ["0.99", 99],
    [".5", 50],
    ["0", 0],
    ["1,250", 125000],
  ])("%j is %i cents", (text, cents) => expect(parseDollars(text)).toBe(cents));

  it.each(["", "  ", "$", ".", "abc", "-5", "1.234", "1.2.3", "10 dollars", "1e3"])("%j is not an amount", (text) =>
    expect(parseDollars(text)).toBeNull(),
  );

  it("refuses an amount too big to be whole cents", () => expect(parseDollars("9".repeat(30))).toBeNull());
});

describe("saying cents", () => {
  it("a whole dollar has no cents, anything else has two places", () => {
    expect(centsToField(1000)).toBe("10");
    expect(centsToField(0)).toBe("0");
    expect(centsToField(1250)).toBe("12.50");
    expect(centsToField(99)).toBe("0.99");
    expect(dollarsWords(1000)).toBe("$10");
    expect(dollarsWords(1250)).toBe("$12.50");
  });
});

describe("parsePercent", () => {
  it.each([
    ["70", 70],
    ["70%", 70],
    [" 70 % ", 70],
    ["1", 1],
    ["100", 100],
  ])("%j is %i", (text, percent) => expect(parsePercent(text)).toBe(percent));

  it.each(["", " ", "%", "0", "101", "1000", "70.5", "-5", "abc", "7 0"])("%j is not a minimum offer", (text) =>
    expect(parsePercent(text)).toBeNull(),
  );
});
