/**
 * NEO-765 — the shared walk order: set step, variant step, and the card
 * facts both read. Pure logic, named `.test.tsx` so the `app/` project
 * collects it (no glob collects a `.test.ts` under `app/`).
 */
import { describe, expect, it } from "vitest";
import type { Card, VariantKind } from "./data/types";
import {
  cardWalkKeys,
  compareSetWalk,
  compareVariantWalk,
  compareYears,
  naturalCompare,
  TITLE_OTHER_SPORT,
  variantName,
  variantRole,
  variantSortName,
  type SetWalk,
  type VariantWalk,
} from "./walkOrder";

function card(opts: {
  setId?: string;
  setName?: string;
  sport?: string;
  year?: number;
  number?: string;
  kind?: VariantKind;
  name?: string;
  insertName?: string;
  displayName?: string;
  insertDisplayName?: string;
}): Card {
  const kind = opts.kind ?? "base";
  const year = opts.year ?? 2026;
  return {
    id: `${opts.setId ?? "s1"}|${kind}|${opts.insertName ?? ""}|${opts.name ?? ""}|${opts.number ?? "1"}`,
    set: {
      id: opts.setId ?? "s1",
      name: opts.setName ?? "Topps",
      season: String(year),
      year,
      brand: { id: "b", name: "Topps" },
      sport: { id: (opts.sport ?? "Baseball").toLowerCase(), name: opts.sport ?? "Baseball" },
    },
    variant: {
      id: "v",
      kind,
      name: kind === "base" ? null : (opts.name ?? null),
      insertName: opts.insertName ?? null,
      displayName: opts.displayName ?? null,
      insertDisplayName: opts.insertDisplayName ?? null,
      printRun: null,
      order: 0,
      path: { typeId: "t", variantId: null, subVariantId: null },
      finish: { kind: "standard" },
    },
    cardNumber: opts.number ?? "1",
    players: [{ id: "p", name: "Player" }],
    teams: [],
    printRun: null,
    unnumberedPrintRun: null,
    features: [],
    cardVariation: null,
    isVariation: false,
    sortOrder: 0,
    finish: { kind: "standard" },
  } as Card;
}

/** Jason's sequence (2026-12-08), as NB variants of one set. */
const JASON_SEQUENCE = [
  "Base",
  "All Pro",
  "All Pro Black",
  "All Pro Holo",
  "NAP",
  "NAP Holo",
  "NAP Silver",
  "The Expansion",
  "The Expansion Black",
  "The Expansion Holo",
  "The Expansion Orange",
];

/** The cards of that sequence: All Pro and NAP are inserts, "Black" and the rest their parallels. */
function jasonCards(): Card[] {
  const ins = (insertName: string, name?: string) =>
    name ? card({ kind: "parallel", insertName, name }) : card({ kind: "insert", name: insertName });
  return [
    card({}),
    ins("All Pro"),
    ins("All Pro", "Black"),
    ins("All Pro", "Holo"),
    ins("NAP"),
    ins("NAP", "Holo"),
    ins("NAP", "Silver"),
    ins("The Expansion"),
    ins("The Expansion", "Black"),
    ins("The Expansion", "Holo"),
    ins("The Expansion", "Orange"),
  ];
}

const walkOf = (c: Card) => cardWalkKeys(c);
const compareCards = (a: Card, b: Card) => compareSetWalk(walkOf(a), walkOf(b)) || compareVariantWalk(walkOf(a), walkOf(b));
const nameOf = (c: Card) => variantName(c) ?? "Base";

describe("variantRole and variantName", () => {
  it("reads NB's variant kind, an insert's parallel as an insert parallel, a kind-less variant as an insert", () => {
    expect(variantRole(card({}))).toBe("base");
    expect(variantRole(card({ kind: "parallel", name: "Gold" }))).toBe("parallel");
    expect(variantRole(card({ kind: "insert", name: "Flyers" }))).toBe("insert");
    expect(variantRole(card({ kind: "parallel", name: "Gold", insertName: "Flyers" }))).toBe("insertParallel");
    expect(variantRole(card({ kind: "other", name: "Promo" }))).toBe("insert");
  });

  it("names an insert parallel by its insert and its own name, and Base by nothing", () => {
    expect(variantName(card({}))).toBeNull();
    expect(variantName(card({ kind: "parallel", name: "Gold", insertName: "Flyers" }))).toBe("Flyers Gold");
    expect(variantName(card({ kind: "insert", name: "Flyers" }))).toBe("Flyers");
  });
});

describe("variantName with a Display Name (NEO-816)", () => {
  it("shows the Display Name in place of the full name, and leaves the sort name on full names", () => {
    const gold = card({ kind: "parallel", name: "Gold Refractor", displayName: "Gold", insertName: "Flyers", insertDisplayName: "Pennant" });
    expect(variantName(gold)).toBe("Pennant Gold");
    expect(variantSortName(gold)).toBe("Flyers Gold Refractor");
    expect(variantName(card({ kind: "insert", name: "Flyers Autographs", displayName: "Flyers" }))).toBe("Flyers");
  });

  it("does not repeat an insert the parallel's name already opens with, but keeps it in the sort name", () => {
    const kanji = card({ kind: "parallel", name: "Anime Kanji", insertName: "Anime" });
    expect(variantName(kanji)).toBe("Anime Kanji");
    expect(variantSortName(kanji)).toBe("Anime Anime Kanji");
  });

  it("keeps the real prod pair doubled", () => {
    const insertName = "1991 Topps Baseball 35th Anniversary (Series One)";
    const name = '1991 Topps Baseball 35th Anniversary"The Real One" (Series One)';
    expect(variantName(card({ kind: "parallel", name, insertName }))).toBe(`${insertName} ${name}`);
  });

  it("walks in the same order with or without a Display Name", () => {
    const rows = [
      { name: "Alpha", displayName: "Zulu" },
      { name: "Bravo", displayName: "Alpha" },
      { name: "Charlie", displayName: undefined },
    ];
    const withNames = rows.map((r) => card({ kind: "insert", ...r }));
    const without = rows.map((r) => card({ kind: "insert", name: r.name }));
    const order = (cards: Card[]) => [...cards].sort(compareCards).map((c) => c.variant.name);
    expect(order(withNames.reverse())).toEqual(order(without));
    expect(order(withNames)).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(cardWalkKeys(withNames[0]).variantName).toBe(variantSortName(withNames[0]));
  });
});

describe("compareYears", () => {
  it("puts the newest year first and a missing year last", () => {
    expect([2024, null, 2026, 2025].sort(compareYears)).toEqual([2026, 2025, 2024, null]);
  });
});

describe("compareSetWalk", () => {
  const set = (over: Partial<SetWalk> = {}): SetWalk => ({
    sportKey: "baseball",
    sportName: "Baseball",
    year: 2026,
    setName: "Topps",
    setRank: 0,
    setKey: "s1",
    ...over,
  });

  it("orders by sport, then year newest first, then set name naturally", () => {
    const sets = [
      set({ sportKey: "football", sportName: "Football", setKey: "f" }),
      set({ year: 2024, setKey: "old" }),
      set({ setName: "Topps 10", setKey: "t10" }),
      set({ setName: "Topps 2", setKey: "t2" }),
      set({ setName: "Bowman", setKey: "b" }),
    ];
    expect(sets.sort(compareSetWalk).map((s) => s.setKey)).toEqual(["b", "t2", "t10", "old", "f"]);
  });

  it("walks the title rows no sport was found for last, and a listing's own set after the same-named NB set", () => {
    const other = set({ sportKey: TITLE_OTHER_SPORT, sportName: "Aaa", setKey: "o" });
    const own = set({ setRank: 1, setKey: "a" });
    const nb = set({ setKey: "z" });
    expect([other, own, nb].sort(compareSetWalk).map((s) => s.setKey)).toEqual(["z", "a", "o"]);
  });

  it("walks a sport's title-derived sets after its NB sets", () => {
    const title = set({ fromTitle: true, year: 2030, setKey: "t" });
    const nb = set({ setKey: "n" });
    expect([title, nb].sort(compareSetWalk).map((s) => s.setKey)).toEqual(["n", "t"]);
  });

  it("tells two sets with the same name and year apart by key, and ties only on the same key", () => {
    expect(compareSetWalk(set({ setKey: "a" }), set({ setKey: "b" }))).toBeLessThan(0);
    expect(compareSetWalk(set(), set())).toBe(0);
  });
});

describe("compareVariantWalk: Jason's sequence", () => {
  it("walks Base, All Pro, All Pro Black, All Pro Holo, NAP, NAP Holo, NAP Silver, The Expansion, ... whatever order it arrives in", () => {
    const reversed = [...jasonCards()].reverse();
    expect(reversed.sort(compareCards).map(nameOf)).toEqual(JASON_SEQUENCE);
    const rotated = [...jasonCards().slice(5), ...jasonCards().slice(0, 5)];
    expect(rotated.sort(compareCards).map(nameOf)).toEqual(JASON_SEQUENCE);
  });

  it("puts base parallels between Base and the first insert", () => {
    const cards = [
      card({ kind: "insert", name: "Aardvark" }),
      card({ kind: "parallel", name: "Gold" }),
      card({}),
      card({ kind: "parallel", name: "Blue" }),
      card({ kind: "parallel", name: "Zebra", insertName: "Aardvark" }),
    ];
    expect(cards.sort(compareCards).map(nameOf)).toEqual(["Base", "Blue", "Gold", "Aardvark", "Aardvark Zebra"]);
  });

  it("files an insert parallel under its insert even when the insert has no rows", () => {
    const cards = [
      card({ kind: "parallel", name: "Black", insertName: "NAP" }),
      card({ kind: "insert", name: "Zed" }),
      card({ kind: "parallel", name: "Holo", insertName: "All Pro" }),
      card({ kind: "insert", name: "Mid" }),
    ];
    expect(cards.sort(compareCards).map(nameOf)).toEqual(["All Pro Holo", "Mid", "NAP Black", "Zed"]);
  });

  it("orders names naturally, case-blind", () => {
    const cards = [card({ kind: "parallel", name: "Gold 10" }), card({ kind: "parallel", name: "gold 2" })];
    expect(cards.sort(compareCards).map(nameOf)).toEqual(["gold 2", "Gold 10"]);
  });
});

describe("compareVariantWalk: listing rows", () => {
  const walk = (over: Partial<VariantWalk>): VariantWalk => ({
    role: null,
    variantWord: null,
    variantGroup: "",
    variantSub: 0,
    variantName: null,
    ...over,
  });

  it("walks a no-role row right after Base and before the first parallel", () => {
    const base = walk({ role: "base" });
    const noRole = walk({ role: null });
    const parallel = walk({ role: "parallel", variantGroup: "Gold", variantName: "Gold" });
    expect([parallel, noRole, base].sort(compareVariantWalk)).toEqual([base, noRole, parallel]);
  });

  it("orders no-role rows by their variant word", () => {
    const sp = walk({ variantWord: "SP" });
    const variation = walk({ variantWord: "Variation" });
    expect([variation, sp].sort(compareVariantWalk)).toEqual([sp, variation]);
  });

  it("keeps a listing's insert as its own group, before the insert's parallels", () => {
    const insert = walk({ role: "insert", variantGroup: "Flyers", variantName: "Flyers" });
    const parallel = walk({ role: "insertParallel", variantGroup: "Flyers", variantSub: 1, variantName: "Flyers Gold" });
    expect([parallel, insert].sort(compareVariantWalk)).toEqual([insert, parallel]);
  });
});
