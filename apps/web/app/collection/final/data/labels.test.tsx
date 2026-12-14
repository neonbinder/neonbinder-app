import { describe, expect, it } from "vitest";
import {
  cardHeadline,
  cardLabel,
  cardSubject,
  compareCards,
  LIVERY_FALLBACK,
  playerInitials,
  setAndVariant,
  setWhereLabel,
  shortCardName,
  teamTextColor,
  variantLabel,
  variantSortLabel,
} from "./labels";
import type { Card, VariantRef } from "./types";

/**
 * NEO-358 — card names over the hydrated view model, including the shapes
 * only the real catalog has: a sub-parallel under an insert, a variant type
 * of no kind, a card NB knows no player or team for.
 */

const SET = { id: "s", name: "Topps Chrome", season: "2024", year: 2024, brand: { id: "b", name: "Topps" }, sport: { id: "sp", name: "Baseball" } };

function variant(over: Partial<VariantRef>): VariantRef {
  return {
    id: "v",
    kind: "base",
    name: null,
    insertName: null,
    displayName: null,
    insertDisplayName: null,
    printRun: null,
    order: 0,
    path: { typeId: "t", variantId: null, subVariantId: null },
    finish: { kind: "standard" },
    ...over,
  };
}

function card(over: Partial<Card> = {}): Card {
  return {
    id: "c",
    set: SET,
    variant: variant({}),
    cardNumber: "1",
    players: [{ id: "p", name: "Shohei Ohtani" }],
    teams: [{ id: "t", name: "Dodgers", location: "Los Angeles", primary: "#005A9C", secondary: "#EF3E42" }],
    printRun: null,
    unnumberedPrintRun: null,
    features: [],
    cardVariation: null,
    isVariation: false,
    sortOrder: 0,
    finish: { kind: "standard" },
    ...over,
  };
}

describe("cardLabel", () => {
  it("names a base card by set, number, player and team", () => {
    expect(cardLabel(card())).toBe("2024 Topps Chrome #1 Shohei Ohtani, Dodgers");
  });

  it("puts an insert in the set's name, and a parallel with its run after the team", () => {
    expect(cardLabel(card({ variant: variant({ kind: "insert", name: "Future Stars" }) }))).toBe(
      "2024 Topps Chrome Future Stars #1 Shohei Ohtani, Dodgers",
    );
    expect(cardLabel(card({ printRun: 50, variant: variant({ kind: "parallel", name: "Gold Refractor" }) }))).toBe(
      "2024 Topps Chrome #1 Shohei Ohtani, Dodgers, Gold Refractor /50",
    );
  });

  it("reads a sub-parallel under its insert", () => {
    const sub = card({ variant: variant({ kind: "parallel", name: "Refractor", insertName: "Future Stars" }) });
    expect(cardLabel(sub)).toBe("2024 Topps Chrome Future Stars #1 Shohei Ohtani, Dodgers, Refractor");
    expect(variantLabel(sub.variant)).toBe("Future Stars Refractor");
    expect(setAndVariant(sub)).toBe("2024 Topps Chrome Future Stars Refractor");
  });

  it("shows a Display Name in place of the full name (NEO-816)", () => {
    const insert = card({ variant: variant({ kind: "insert", name: "Future Stars Autographs", displayName: "Future Stars" }) });
    expect(cardLabel(insert)).toBe("2024 Topps Chrome Future Stars #1 Shohei Ohtani, Dodgers");
    const parallel = card({
      printRun: 50,
      variant: variant({ kind: "parallel", name: "Gold Refractor", displayName: "Gold" }),
    });
    expect(cardLabel(parallel)).toBe("2024 Topps Chrome #1 Shohei Ohtani, Dodgers, Gold /50");
    const sub = card({
      variant: variant({
        kind: "parallel",
        name: "Refractor",
        displayName: "Prism",
        insertName: "Future Stars",
        insertDisplayName: "Stars",
      }),
    });
    expect(cardLabel(sub)).toBe("2024 Topps Chrome Stars #1 Shohei Ohtani, Dodgers, Prism");
    expect(variantLabel(sub.variant)).toBe("Stars Prism");
    expect(setAndVariant(sub)).toBe("2024 Topps Chrome Stars Prism");
  });

  it("does not say the insert twice when the parallel's name opens with the insert's whole name (NEO-816)", () => {
    const anime = card({ variant: variant({ kind: "parallel", name: "Anime Kanji", insertName: "Anime" }) });
    expect(variantLabel(anime.variant)).toBe("Anime Kanji");
    expect(cardLabel(anime)).toBe("2024 Topps Chrome #1 Shohei Ohtani, Dodgers, Anime Kanji");
    expect(setAndVariant(anime)).toBe("2024 Topps Chrome Anime Kanji");
  });

  it("keeps the real prod pair doubled (NEO-816, whole-name rule)", () => {
    const insertName = "1991 Topps Baseball 35th Anniversary (Series One)";
    const name = '1991 Topps Baseball 35th Anniversary"The Real One" (Series One)';
    const real = card({ variant: variant({ kind: "parallel", name, insertName }) });
    expect(variantLabel(real.variant)).toBe(`${insertName} ${name}`);
  });

  it("reads a variant type of no kind like an insert", () => {
    expect(cardLabel(card({ variant: variant({ kind: "other", name: "Promo" }) }))).toBe(
      "2024 Topps Chrome Promo #1 Shohei Ohtani, Dodgers",
    );
  });

  it("leaves out a player or team NB does not know, rather than a blank", () => {
    expect(cardLabel(card({ players: [], teams: [] }))).toBe("2024 Topps Chrome #1");
    expect(shortCardName(card({ players: [], cardVariation: "Sliding" }))).toBe("#1, Sliding variation");
  });
});

describe("cardSubject and cardHeadline (NEO-528)", () => {
  const marino = { id: "dm", name: "Dan Marino" };
  const duper = { id: "md", name: "Mark Duper" };

  it("leads with the players whenever the card has any, own name and cameos aside", () => {
    const c = card({ cardName: "Ohtani Rookie Stars", secondaryPlayers: [marino] });
    expect(cardSubject(c)).toBe("Shohei Ohtani");
    expect(cardHeadline(c)).toBe(cardLabel(c));
  });

  it("names a card with no player by its own name", () => {
    const c = card({ players: [], cardName: "  Dolphins Leaders ", secondaryPlayers: [marino] });
    expect(cardSubject(c)).toBe("Dolphins Leaders");
    expect(cardHeadline(c)).toBe("2024 Topps Chrome #1 Dolphins Leaders, Dodgers");
  });

  it("with no player and no name, says who is pictured", () => {
    expect(cardSubject(card({ players: [], secondaryPlayers: [marino] }))).toBe("With Dan Marino");
    expect(cardSubject(card({ players: [], cardName: " ", secondaryPlayers: [marino, duper] }))).toBe(
      "With Dan Marino and Mark Duper",
    );
    expect(
      cardHeadline(card({ players: [], teams: [], secondaryPlayers: [marino], variant: variant({ kind: "base" }) })),
    ).toBe("2024 Topps Chrome #1 With Dan Marino");
  });

  it("is empty when nothing is known, and the accessible label is unchanged by any of it", () => {
    const bare = card({ players: [], teams: [] });
    expect(cardSubject(bare)).toBe("");
    expect(cardHeadline(bare)).toBe("2024 Topps Chrome #1");
    const cameoOnly = card({ players: [], teams: [], cardName: "Dolphins Leaders", secondaryPlayers: [marino] });
    expect(cardLabel(cameoOnly)).toBe("2024 Topps Chrome #1");
    expect(shortCardName(cameoOnly)).toBe("#1");
  });
});

describe("compareCards", () => {
  it("orders Base, inserts, parallels, then the checklist's own order, the variation last", () => {
    const base2 = card({ id: "b2", cardNumber: "2", sortOrder: 1 });
    const base13b = card({ id: "b13", cardNumber: "13", sortOrder: 2, cardVariation: "Sliding", isVariation: true });
    const base13 = card({ id: "b13r", cardNumber: "13", sortOrder: 2 });
    const insert = card({ id: "i", variant: variant({ id: "vi", kind: "insert", name: "Future Stars" }) });
    const gold = card({ id: "g", variant: variant({ id: "vg", kind: "parallel", name: "Gold" }) });
    const promo = card({ id: "p", variant: variant({ id: "vp", kind: "other", name: "Promo" }) });
    const sorted = [promo, gold, base13b, insert, base13, base2].sort(compareCards).map((c) => c.id);
    expect(sorted).toEqual(["b2", "b13r", "b13", "i", "g", "p"]);
  });
});

describe("compareCards with a Display Name (NEO-816)", () => {
  it("sorts on full names, so a Display Name never moves a variant", () => {
    const a = card({ id: "a", variant: variant({ id: "va", kind: "insert", name: "Alpha", displayName: "Zulu" }) });
    const b = card({ id: "b", variant: variant({ id: "vb", kind: "insert", name: "Bravo", displayName: "Yankee" }) });
    expect([b, a].sort(compareCards).map((c) => c.id)).toEqual(["a", "b"]);
    expect(variantSortLabel(a.variant)).toBe("Alpha");
    expect(variantSortLabel(variant({ kind: "parallel", name: "Gold", displayName: "G", insertName: "Flyers", insertDisplayName: "F" }))).toBe(
      "Flyers Gold",
    );
  });
});

describe("livery and initials", () => {
  it("falls back to the label ink for a team with no colours", () => {
    expect(teamTextColor({}, "#0F172A")).toBe(LIVERY_FALLBACK);
    expect(teamTextColor(undefined)).toBe(LIVERY_FALLBACK);
  });

  it("drops suffixes and survives an empty name", () => {
    expect(playerInitials("Ken Griffey Jr.")).toBe("KG");
    expect(playerInitials("")).toBe("?");
  });
});

/**
 * NEO-527 (Jason, 2026-11-12: "a user should never see unknown outside of the
 * admin screen") — the "Sport, Brand" line under a set (the wall, a board,
 * Start building a set) leaves out the year's brand-unknown row, by its flag.
 */
describe("setWhereLabel", () => {
  it("names the sport and the brand", () => {
    expect(setWhereLabel(SET)).toBe("Baseball, Topps");
  });

  it("leaves the brand-unknown row out, whatever it is called", () => {
    expect(setWhereLabel({ ...SET, brand: { id: "u", name: "Unknown" }, brandUnknown: true })).toBe("Baseball");
    expect(setWhereLabel({ ...SET, brand: { id: "u", name: "" }, brandUnknown: true })).toBe("Baseball");
  });

  it("leaves out a blank part rather than a dangling comma", () => {
    expect(setWhereLabel({ ...SET, brand: { id: "", name: "" } })).toBe("Baseball");
    expect(setWhereLabel({ ...SET, sport: { id: "", name: "" } })).toBe("Topps");
  });
});
