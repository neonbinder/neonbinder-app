import { describe, expect, it } from "vitest";
import { serialWarning } from "./serial-odd";

const NOT_A_SERIAL = "That doesn't look like a serial number. Check the card.";

describe("serialWarning (NEO-939)", () => {
  it.each(["", "   ", "12/99", "1/1", "99/99", "012/099", "01/1", " 12/99 ", "12 / 99", "12/ 99", "12 /99"])(
    "says nothing for %j",
    (value) => {
      expect(serialWarning(value)).toBeNull();
    },
  );

  it.each([
    ["120/99", "120/99"],
    ["2/1", "2/1"],
    [" 100 / 99 ", "100 / 99"],
    ["0100/99", "0100/99"],
  ])("says %j is higher than its print run", (value, said) => {
    expect(serialWarning(value)).toBe(`${said} is higher than its print run. Check the card.`);
  });

  it.each([
    "12",
    "/99",
    "12/",
    "12/99/1",
    "a/99",
    "12/9a",
    "#12/99",
    "12 of 99",
    "1 2/99",
    "12-99",
    "-1/99",
    "1.5/99",
    "0/99",
    "5/0",
    "0/0",
    "00/99",
  ])("says %j doesn't look like one", (value) => {
    expect(serialWarning(value)).toBe(NOT_A_SERIAL);
  });
});
