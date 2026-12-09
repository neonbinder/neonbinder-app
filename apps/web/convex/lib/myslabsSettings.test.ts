import { describe, expect, test } from "vitest";
import {
  MYSLABS_DEFAULT_MINIMUM_OFFER_PERCENT,
  isValidMyslabsPercent,
  myslabsSettingsOf,
} from "./myslabsSettings";

describe("the minimum offer percent setting", () => {
  test("absent is 70, on no row and on a row that never set it", () => {
    expect(MYSLABS_DEFAULT_MINIMUM_OFFER_PERCENT).toBe(70);
    expect(myslabsSettingsOf(null).minimumOfferPercent).toBe(70);
    expect(myslabsSettingsOf({ minimumCents: 500 }).minimumOfferPercent).toBe(70);
  });

  test("a saved percent wins over the default", () => {
    expect(myslabsSettingsOf({ minimumOfferPercent: 85 }).minimumOfferPercent).toBe(85);
  });

  test.each([1, 50, 70, 99, 100])("%s is valid", (percent) => {
    expect(isValidMyslabsPercent(percent)).toBe(true);
  });

  test.each([0, -1, 101, 70.5, Number.NaN, Number.POSITIVE_INFINITY])("%s is refused", (percent) => {
    expect(isValidMyslabsPercent(percent)).toBe(false);
  });
});
