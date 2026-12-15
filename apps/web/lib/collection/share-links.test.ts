import { describe, expect, it } from "vitest";
import {
  CARD_PARAM,
  OF_PARAM,
  PAGE_PARAM,
  PROFILE_OPEN_PARAM,
  SLUG_MAX_CHARS,
  binderHref,
  boxHref,
  cleanSlug,
  freeSlug,
  isSlug,
  parseProfileOpen,
  profileOpenValue,
  suggestSlug,
} from "./share-links";

describe("share links (NEO-360)", () => {
  it("suggests a readable part from a binder's name, always valid", () => {
    expect(suggestSlug("Ohtani Rainbow!")).toBe("ohtani-rainbow");
    expect(suggestSlug("'96 Contenders")).toBe("96-contenders");
    expect(suggestSlug("Café & Crème")).toBe("cafe-and-creme");
    expect(suggestSlug("!!!")).toBe("binder");
    expect(suggestSlug("PC")).toBe("pc-binder");
    const long = suggestSlug("word ".repeat(30));
    expect(long.length).toBeLessThanOrEqual(SLUG_MAX_CHARS);
    expect(cleanSlug(long)).toBe(long);
  });

  it("cleans what the collector typed, and refuses rather than rewrites", () => {
    expect(cleanSlug("  Shohei Gold ")).toBe("shohei-gold");
    expect(cleanSlug("my_binder")).toBe("my-binder");
    for (const bad of ["ab", "a--b", "-ab", "ab-", "no/slash", "émoji", "a".repeat(51)]) {
      expect(cleanSlug(bad)).toBeNull();
    }
  });

  it("finds the first free link name, still within the length", () => {
    expect(freeSlug("tb-binder", new Set())).toBe("tb-binder");
    expect(freeSlug("tb-binder", new Set(["tb-binder", "tb-binder-2"]))).toBe("tb-binder-3");
    const long = "a".repeat(SLUG_MAX_CHARS);
    const next = freeSlug(long, new Set([long]));
    expect(next.length).toBeLessThanOrEqual(SLUG_MAX_CHARS);
    expect(next.endsWith("-2")).toBe(true);
    expect(isSlug(next)).toBe(true);
  });

  it("builds a plain path, and knows a well-formed link name", () => {
    expect(binderHref("ace", "ohtani-rainbow")).toBe("/u/ace/binders/ohtani-rainbow");
    expect(boxHref("ace", "dime-box")).toBe("/u/ace/boxes/dime-box");
    expect(isSlug("ohtani-rainbow")).toBe(true);
    for (const bad of ["ab", "Ohtani", "-ab", "a--b", "x".repeat(SLUG_MAX_CHARS + 1)]) {
      expect(isSlug(bad)).toBe(false);
    }
  });
});

describe("the profile's open value (NEO-829)", () => {
  it("names the search param and the view params an open binder keeps", () => {
    expect([PROFILE_OPEN_PARAM, CARD_PARAM, OF_PARAM, PAGE_PARAM]).toEqual(["open", "card", "of", "page"]);
  });

  it("writes a binder or box as kind.slug and a shelf as its kind", () => {
    expect(profileOpenValue({ kind: "binder", slug: "ohtani-rainbow" })).toBe("binder.ohtani-rainbow");
    expect(profileOpenValue({ kind: "box", slug: "show-box" })).toBe("box.show-box");
    expect(profileOpenValue({ kind: "up-for-trade" })).toBe("up-for-trade");
    expect(profileOpenValue({ kind: "want-list" })).toBe("want-list");
  });

  it("reads back what it wrote", () => {
    for (const open of [
      { kind: "binder", slug: "ohtani-rainbow" },
      { kind: "box", slug: "show-box-k7f3q2" },
      { kind: "up-for-trade" },
      { kind: "want-list" },
    ] as const) {
      expect(parseProfileOpen(profileOpenValue(open))).toEqual(open);
    }
  });

  it("reads nothing from an empty or missing value", () => {
    expect(parseProfileOpen(null)).toBeNull();
    expect(parseProfileOpen(undefined)).toBeNull();
    expect(parseProfileOpen("")).toBeNull();
  });

  it("refuses an unknown kind, a missing slug and a slug that is not one", () => {
    for (const bad of [
      "shelf.show-box",
      "binder",
      "binder.",
      "box.ab",
      "binder.Not-Lower",
      "binder.a--b",
      "binder.no/slash",
      "binder.a.b",
      "up-for-trade.extra",
      "want-list.x",
      "for-sale",
      "Up-For-Trade",
      ".show-box",
    ]) {
      expect(parseProfileOpen(bad), bad).toBeNull();
    }
  });
});
