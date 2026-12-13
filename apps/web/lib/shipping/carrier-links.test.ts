import { describe, expect, test } from "vitest";
import { carrierLabel, carrierTrackingUrl, guessCarrier, resolveCarrier } from "./carrier-links";

describe("guessCarrier", () => {
  test.each([
    ["USPS IMpb 22 digits", "9400111899223197428490", "usps"],
    ["USPS 91 prefix, 20 digits", "91001118992231974284", "usps"],
    ["USPS 95 prefix, 22 digits", "9500111899223197428490", "usps"],
    ["USPS behind a ZIP routing prefix", "420981019400111899223197428490", "usps"],
    ["USPS behind a ZIP+4 routing prefix", "4209810112349400111899223197428490", "usps"],
    ["USPS S10 form", "EA123456789US", "usps"],
    ["UPS", "1Z999AA10123456784", "ups"],
    ["FedEx Express, 12 digits", "123456789012", "fedex"],
    ["FedEx Ground, 15 digits", "123456789012345", "fedex"],
    ["FedEx 96 + 20 digits", "9612345678901234567890", "fedex"],
    ["DHL Express, 10 digits", "1234567890", "dhl"],
  ])("%s", (_name, number, carrier) => {
    expect(guessCarrier(number)).toBe(carrier);
  });

  test("lowercase and spaces are read as the same number", () => {
    expect(guessCarrier("1z 999aa1 0123456784")).toBe("ups");
    expect(guessCarrier("9400 1118 9922 3197 4284 90")).toBe("usps");
    expect(guessCarrier("ea123456789us")).toBe("usps");
  });

  test.each([
    ["too short", "12345"],
    ["a 11-digit number", "12345678901"],
    ["a 13-digit number", "1234567890123"],
    ["a UPS number a character short", "1Z999AA1012345678"],
    ["96 prefix a digit short", "961234567890123456789"],
    ["letters only", "ABCDEFGHIJ"],
    ["empty", ""],
  ])("%s has no carrier", (_name, number) => {
    expect(guessCarrier(number)).toBeUndefined();
  });
});

describe("resolveCarrier", () => {
  test("a stored carrier wins over the shape", () => {
    expect(resolveCarrier("fedex", "1Z999AA10123456784")).toBe("fedex");
  });

  test("a stored `other` is never guessed over", () => {
    expect(resolveCarrier("other", "1Z999AA10123456784")).toBeUndefined();
  });

  test("no stored carrier falls back to the guess", () => {
    expect(resolveCarrier(undefined, "1Z999AA10123456784")).toBe("ups");
    expect(resolveCarrier(undefined, "ABCDEFGH12")).toBeUndefined();
  });
});

describe("carrierTrackingUrl", () => {
  test.each([
    ["usps", "9400111899223197428490", "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223197428490"],
    ["ups", "1Z999AA10123456784", "https://www.ups.com/track?tracknum=1Z999AA10123456784"],
    ["fedex", "123456789012", "https://www.fedex.com/fedextrack/?trknbr=123456789012"],
    [
      "dhl",
      "1234567890",
      "https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id=1234567890",
    ],
  ] as const)("%s", (carrier, number, url) => {
    expect(carrierTrackingUrl(carrier, number)).toBe(url);
  });

  test("the number is encoded into the query, never trusted", () => {
    expect(carrierTrackingUrl("ups", "1z 99&x=1")).toBe("https://www.ups.com/track?tracknum=1Z99%26X%3D1");
  });
});

describe("carrierLabel", () => {
  test("names each carrier", () => {
    expect(["usps", "ups", "fedex", "dhl"].map((c) => carrierLabel(c as "usps"))).toEqual([
      "USPS",
      "UPS",
      "FedEx",
      "DHL",
    ]);
  });
});
