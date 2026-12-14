import { describe, expect, it } from "vitest";
import {
  parseScannedLink,
  priceCenterText,
  PRICE_STICKER_EC,
  STICKER_LINK_FORM,
  STICKER_TOKEN_RE,
  stickerUrl,
} from "./sticker-link";

/**
 * NEO-831 — the sticker link: its form is one constant, and the parser takes
 * either form on any host so stickers printed under one form survive a switch.
 * Expected strings for the constants' defaults are the only part the print test
 * can change.
 */

const TOKEN = "AbCdEfGhIjKl";

describe("the defaults the print test settles", () => {
  it("are the full link, and level Q", () => {
    expect(STICKER_LINK_FORM).toBe("full");
    expect(PRICE_STICKER_EC).toBe("Q");
    expect(stickerUrl("cards", TOKEN)).toBe(`https://neonbinder.io/u/cards/sale?sku=${TOKEN}`);
    expect(priceCenterText(25)).toBe("25");
  });
});

describe("parseScannedLink", () => {
  it("round-trips what stickerUrl writes", () => {
    expect(parseScannedLink(stickerUrl("cards", TOKEN))).toEqual({ kind: "sticker", token: TOKEN, username: "cards" });
  });

  it("reads the full form on any host", () => {
    expect(parseScannedLink(`https://preview.example.dev/u/slabs/sale?sku=${TOKEN}`)).toEqual({ kind: "sticker", token: TOKEN, username: "slabs" });
    expect(parseScannedLink(`http://localhost:3831/u/slabs/sale?sku=${TOKEN}&x=1`)).toEqual({ kind: "sticker", token: TOKEN, username: "slabs" });
  });

  it("reads the short form on any host, with no username", () => {
    expect(parseScannedLink(`https://neonbinder.io/s/${TOKEN}`)).toEqual({ kind: "sticker", token: TOKEN });
    expect(parseScannedLink(`https://other.example/s/${TOKEN}`)).toEqual({ kind: "sticker", token: TOKEN });
  });

  it("reads a sku on a sale-shaped path it does not recognise as the sticker, without a username", () => {
    expect(parseScannedLink(`https://neonbinder.io/anything?sku=${TOKEN}`)).toEqual({ kind: "sticker", token: TOKEN });
  });

  it("reads an amt link as the sale page's parseAmtFromUrl does", () => {
    expect(parseScannedLink("https://neonbinder.io/u/cards/sale?amt=12.5")).toEqual({ kind: "amt", dollars: 12.5 });
    expect(parseScannedLink("https://neonbinder.io/u/cards/sale?amt=7")).toEqual({ kind: "amt", dollars: 7 });
    expect(parseScannedLink("https://neonbinder.io/u/cards/sale?amt=3abc")).toEqual({ kind: "amt", dollars: 3 });
    expect(parseScannedLink("https://neonbinder.io/u/cards/sale?amt=0")).toBeNull();
    expect(parseScannedLink("https://neonbinder.io/u/cards/sale?amt=-4")).toBeNull();
    expect(parseScannedLink("https://neonbinder.io/u/cards/sale?amt=abc")).toBeNull();
    expect(parseScannedLink("https://neonbinder.io/u/cards/sale?amt=")).toBeNull();
  });

  it("is null for junk, a bare sale link, and a token of the wrong shape", () => {
    expect(parseScannedLink("")).toBeNull();
    expect(parseScannedLink("hello")).toBeNull();
    expect(parseScannedLink("https://neonbinder.io/u/cards/sale")).toBeNull();
    expect(parseScannedLink("https://neonbinder.io/s/short")).toBeNull();
    expect(parseScannedLink("https://neonbinder.io/s/AbCdEfGhIjKlM")).toBeNull();
    expect(parseScannedLink("https://neonbinder.io/u/cards/sale?sku=bad%20token")).toBeNull();
    expect(parseScannedLink("https://neonbinder.io/s/AbCdEfGhIj/Kl")).toBeNull();
  });

  it("takes a sticker over an amt when a link carries both", () => {
    expect(parseScannedLink(`https://neonbinder.io/u/cards/sale?sku=${TOKEN}&amt=5`)).toMatchObject({ kind: "sticker", token: TOKEN });
  });
});

describe("STICKER_TOKEN_RE", () => {
  it("is exactly 12 URL-safe characters", () => {
    expect(STICKER_TOKEN_RE.test("AbC_dEf-GhI1")).toBe(true);
    expect(STICKER_TOKEN_RE.test("AbC_dEf-GhI")).toBe(false);
    expect(STICKER_TOKEN_RE.test("AbC_dEf-GhI12")).toBe(false);
    expect(STICKER_TOKEN_RE.test("AbC dEf-GhI1")).toBe(false);
  });
});
