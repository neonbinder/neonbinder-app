import { describe, expect, it } from "vitest";
import {
  COPY_PHOTO_TOKEN_PLACEHOLDER,
  REDACTED,
  cutCodePoints,
  redactMarketplaceText,
  redactSensitive,
} from "./redactMarketplaceText";

const codePoints = (s: string) => Array.from(s).length;

describe("redactMarketplaceText", () => {
  it.each([undefined, null, 42, {}, ["a"], true])("returns null for non-string input %j", (raw) => {
    expect(redactMarketplaceText(raw, 20)).toBeNull();
  });

  it("returns null for an empty string", () => {
    expect(redactMarketplaceText("", 20)).toBeNull();
  });

  it("returns null for whitespace-only text", () => {
    expect(redactMarketplaceText(" \n\t  ", 20)).toBeNull();
  });

  it("returns null when only lone surrogates are left after redaction", () => {
    expect(redactMarketplaceText("𐀀".slice(0, 1), 20)).toBeNull();
  });

  it("keeps a string of exactly max code points whole", () => {
    const text = "a".repeat(10);
    expect(redactMarketplaceText(text, 10)).toBe(text);
  });

  it("cuts a string of max + 1 code points to max, ending in an ellipsis", () => {
    const out = redactMarketplaceText("a".repeat(11), 10);
    expect(out).toBe(`${"a".repeat(9)}…`);
    expect(codePoints(out as string)).toBe(10);
  });

  it("counts astral characters as one code point at the boundary", () => {
    const whole = "😀".repeat(10);
    expect(redactMarketplaceText(whole, 10)).toBe(whole);
    const out = redactMarketplaceText("😀".repeat(11), 10) as string;
    expect(out).toBe(`${"😀".repeat(9)}…`);
    expect(codePoints(out)).toBe(10);
  });

  it("collapses whitespace runs and trims", () => {
    expect(redactMarketplaceText("  too   many\n\nspaces  ", 50)).toBe("too many spaces");
  });
});

describe("redactSensitive", () => {
  it("replaces an email address, a 5+ digit run and a copy-photo token, and keeps a field path", () => {
    const out = redactSensitive(
      "mail a@b.com zip 12345 copy-photo/" +
        "ab".repeat(16) +
        " DomesticItemShippingService[0].shippingService",
    );
    expect(out).toContain(`mail ${REDACTED} zip ${REDACTED}`);
    expect(out).toContain(`copy-photo/${COPY_PHOTO_TOKEN_PLACEHOLDER}`);
    expect(out).not.toContain("abab");
    expect(out).toContain("DomesticItemShippingService[0].shippingService");
  });

  it("leaves 4-digit numbers alone", () => {
    expect(redactSensitive("code 1234")).toBe("code 1234");
  });
});

describe("cutCodePoints", () => {
  it("cuts by code points and never splits a surrogate pair", () => {
    expect(cutCodePoints("😀😀😀", 2)).toBe("😀😀");
    expect(cutCodePoints("abc", 5)).toBe("abc");
  });
});
