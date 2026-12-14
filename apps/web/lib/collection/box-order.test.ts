/**
 * NEO-815 — `box-order`, the port of the box's two orders. Each one is pinned
 * against the production code it was ported from, on generated cards: the
 * dealer order against `compareBoxCards`' pre-NEO-815 body (inline below, the
 * reference), the walk against `walkOrder.ts` and `setFlow`.
 */
import { describe, expect, it } from "vitest";
import { compareCardNumbers as labelsCompareCardNumbers, variantSortLabel as labelsVariantSortLabel } from "@/app/collection/final/data/labels";
import { compareBoxCards as clientCompareBoxCards } from "@/app/collection/final/binders/model";
import { setFlow } from "@/app/collection/final/binders/setFlow";
import {
  cardWalkKeys,
  compareKeys as walkCompareKeys,
  compareSetWalk as walkCompareSetWalk,
  compareVariantWalk as walkCompareVariantWalk,
  naturalCompare as walkNaturalCompare,
  variantName as walkVariantName,
  variantRole as walkVariantRole,
} from "@/app/collection/final/walkOrder";
import type { Card, Copy, VariantKind } from "@/app/collection/final/data/types";
import { compareCardNumbers } from "../cards/card-number";
import {
  BOX_KIND_ORDER,
  compareBoxCards,
  compareBoxSets,
  compareBoxStreamKeys,
  compareFlowKeys,
  compareKeys,
  compareSetWalk,
  compareVariantWalk,
  createBoxCardComparator,
  naturalCompare,
  setWalkOf,
  variantNameOf,
  variantRoleOf,
  variantSortLabel,
  variantWalkOf,
  type BoxStreamKey,
} from "./box-order";

/** A small deterministic generator, so a failure names its seed. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0;
    return s / 0x100000000;
  };
}

const NUMBERS = ["1", "2", "9", "10", "11", "11a", "11b", "12", "100", "FS-1", "FS-2", "FS-10", "CC-JA", "MIR-AJ", "NNO", "US150", "T206-1", "T206-10"];
const SETS = [
  { name: "Topps Chrome", year: 2024, sport: "Baseball" },
  { name: "Topps Chrome", year: 2023, sport: "Baseball" },
  { name: "Topps Heritage", year: 2024, sport: "Baseball" },
  { name: "Éclat Select", year: 2024, sport: "Basketball" },
  { name: "Upper Deck", year: 1996, sport: "Hockey" },
];
const VARIANTS: Array<{ kind: VariantKind; name: string | null; insertName: string | null; displayName?: string | null }> = [
  { kind: "base", name: null, insertName: null },
  { kind: "parallel", name: "Gold Refractor", insertName: null },
  { kind: "parallel", name: "Blue", insertName: null },
  { kind: "insert", name: "Future Stars", insertName: null },
  { kind: "insert", name: "Anime", insertName: null, displayName: "Anime Cards" },
  { kind: "parallel", name: "Anime Kanji", insertName: "Anime" },
  { kind: "parallel", name: "Gold", insertName: "Future Stars" },
  { kind: "other", name: "Promo", insertName: null },
];

function genCards(seed: number, n: number, numbers: readonly string[] = NUMBERS): Card[] {
  const next = rng(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)];
  const out: Card[] = [];
  for (let i = 0; i < n; i++) {
    const set = pick(SETS);
    const variant = pick(VARIANTS);
    const setId = `set-${set.year}-${set.name}`;
    out.push({
      id: `card-${seed}-${i}`,
      set: {
        id: setId,
        name: set.name,
        season: String(set.year),
        year: set.year,
        brand: { id: "b", name: "Topps" },
        sport: { id: set.sport.toLowerCase(), name: set.sport },
      },
      variant: {
        id: `${setId}|${variant.kind}|${variant.insertName ?? ""}|${variant.name ?? ""}`,
        kind: variant.kind,
        name: variant.name,
        insertName: variant.insertName,
        displayName: variant.displayName ?? null,
        insertDisplayName: null,
        printRun: null,
        order: 0,
        path: { typeId: "t", variantId: null, subVariantId: null },
        finish: { kind: "standard" },
      },
      cardNumber: pick(numbers),
      players: [{ id: "p", name: `Player ${Math.floor(next() * 6)}` }],
      teams: [],
      printRun: null,
      unnumberedPrintRun: null,
      features: [],
      cardVariation: next() < 0.15 ? "Sliding" : null,
      isVariation: false,
      sortOrder: 0,
      finish: { kind: "standard" },
    } as Card);
  }
  return out;
}

/** The body `binders/model.ts` `compareBoxCards` had before NEO-815, verbatim. */
function productionCompareBoxCards(a: Card, b: Card): number {
  if (a.set.id !== b.set.id) {
    return a.set.year - b.set.year || a.set.name.localeCompare(b.set.name) || a.set.id.localeCompare(b.set.id);
  }
  return (
    labelsCompareCardNumbers(a.cardNumber, b.cardNumber) ||
    (a.variant.id === b.variant.id
      ? 0
      : BOX_KIND_ORDER[a.variant.kind] - BOX_KIND_ORDER[b.variant.kind] ||
        a.variant.order - b.variant.order ||
        labelsVariantSortLabel(a.variant).localeCompare(labelsVariantSortLabel(b.variant))) ||
    Number(a.cardVariation !== null) - Number(b.cardVariation !== null)
  );
}

const ids = (cards: readonly Card[]) => cards.map((c) => c.id);

describe("dealer order (compareBoxCards)", () => {
  it("the client's compareBoxCards sorts exactly as production did, on generated cards", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const cards = genCards(seed, 400);
      // Same comparator, same input order, same stable sort.
      expect(ids([...cards].sort(clientCompareBoxCards))).toEqual(ids([...cards].sort(productionCompareBoxCards)));
    }
  });

  it("the port with the production number comparator is the production order", () => {
    const port = createBoxCardComparator(labelsCompareCardNumbers);
    for (const seed of [6, 7, 8]) {
      const cards = genCards(seed, 400);
      expect(ids([...cards].sort(port))).toEqual(ids([...cards].sort(productionCompareBoxCards)));
    }
  });

  it("the checklist's number comparator orders the same as the client's on ordinary numbers", () => {
    const ordinary = ["1", "2", "9", "10", "11", "11a", "11b", "12", "100", "FS-1", "FS-2", "FS-10", "CC-JA", "MIR-AJ", "US150"];
    for (const seed of [9, 10, 11]) {
      const cards = genCards(seed, 400, ordinary);
      expect(ids([...cards].sort(compareBoxCards))).toEqual(ids([...cards].sort(productionCompareBoxCards)));
    }
  });

  it("the two number comparators part only at the edges the plan names", () => {
    expect(compareCardNumbers("FS-1", "FS-01")).toBeLessThan(0);
    expect(labelsCompareCardNumbers("FS-10", "FS-2")).toBeGreaterThan(0);
    expect(compareCardNumbers("FS-10", "FS-2")).toBeGreaterThan(0);
  });

  it("variantSortLabel is the client's, kind by kind", () => {
    for (const v of VARIANTS) {
      const variant = { kind: v.kind, name: v.name, insertName: v.insertName };
      expect(variantSortLabel(variant)).toBe(labelsVariantSortLabel(variant));
    }
  });

  it("sets order by year, then name, then id", () => {
    expect(compareBoxSets({ id: "a", year: 2023, name: "Z" }, { id: "b", year: 2024, name: "A" })).toBeLessThan(0);
    expect(compareBoxSets({ id: "a", year: 2024, name: "A" }, { id: "b", year: 2024, name: "B" })).toBeLessThan(0);
    expect(compareBoxSets({ id: "a", year: 2024, name: "A" }, { id: "b", year: 2024, name: "A" })).toBeLessThan(0);
  });
});

describe("the server's merge key", () => {
  const key = (over: Partial<BoxStreamKey>): BoxStreamKey => ({
    cardNumber: "1",
    kindRank: 0,
    order: 0,
    label: "Base",
    variantId: "v1",
    sortOrder: 0,
    created: 0,
    ...over,
  });

  it("number first, then the variant's rank, then the checklist's own order", () => {
    expect(compareBoxStreamKeys(key({ cardNumber: "2" }), key({ cardNumber: "10", kindRank: 0 }))).toBeLessThan(0);
    expect(compareBoxStreamKeys(key({ kindRank: 0 }), key({ kindRank: 2, variantId: "v2", label: "Gold" }))).toBeLessThan(0);
    expect(compareBoxStreamKeys(key({ sortOrder: 1 }), key({ sortOrder: 2 }))).toBeLessThan(0);
    expect(compareBoxStreamKeys(key({ created: 1 }), key({ created: 2 }))).toBeLessThan(0);
  });

  it("agrees with the dealer order on cards of different variants and numbers", () => {
    const cards = genCards(21, 300, ["1", "2", "9", "10", "11", "11a", "12", "FS-1", "FS-2", "FS-10"]);
    // One set: the merge key only ever orders cards of one set, in one row.
    const one = cards.filter((c) => c.set.id === cards[0].set.id);
    const keyed = one.map((card, i) => ({
      card,
      key: {
        cardNumber: card.cardNumber,
        kindRank: BOX_KIND_ORDER[card.variant.kind],
        order: 0,
        label: variantSortLabel(card.variant),
        variantId: card.variant.id,
        // The checklist stamps a variant's own order from its numbers (no variations here: those tie).
        sortOrder: 0,
        created: i,
      } satisfies BoxStreamKey,
    }));
    // Equal once variations are out: the variation flag only ever decides a same-variant tie,
    // where the big box follows the checklist's own order (the accepted deviation).
    const noVariations = one.filter((c) => c.cardVariation === null);
    const keyedNoVar = keyed.filter((k) => k.card.cardVariation === null);
    expect([...keyedNoVar].sort((a, b) => compareBoxStreamKeys(a.key, b.key)).map((k) => k.card.cardNumber + "|" + k.card.variant.id)).toEqual(
      [...noVariations].sort(compareBoxCards).map((c) => c.cardNumber + "|" + c.variant.id),
    );
    expect(noVariations.length).toBeGreaterThan(20);
  });
});

describe("the walk (walkOrder, setFlow)", () => {
  it("variantRole, variantName and the walk keys equal walkOrder's, on every variant", () => {
    for (const card of genCards(31, 200)) {
      expect(variantRoleOf(card.variant)).toBe(walkVariantRole(card));
      expect(variantNameOf(card.variant)).toBe(walkVariantName(card));
      const mine = { ...setWalkOf(card.set), ...variantWalkOf(card.variant) };
      expect(mine).toEqual(cardWalkKeys(card));
    }
  });

  it("the walk comparators equal walkOrder's on generated pairs", () => {
    const cards = genCards(32, 120);
    for (let i = 0; i < cards.length - 1; i++) {
      const a = cardWalkKeys(cards[i]);
      const b = cardWalkKeys(cards[i + 1]);
      expect(compareSetWalk(a, b)).toBe(walkCompareSetWalk(a, b));
      expect(compareVariantWalk(a, b)).toBe(walkCompareVariantWalk(a, b));
    }
    for (const [x, y] of [["BC-2", "BC-12"], ["12", "12a"], ["12a", "US150"], ["a", "B"]]) {
      expect(naturalCompare(x, y)).toBe(walkNaturalCompare(x, y));
      expect(compareKeys(x, y)).toBe(walkCompareKeys(x, y));
    }
  });

  it("the flow key sorts copies exactly as setFlow lists them", () => {
    for (const seed of [41, 42, 43]) {
      const cards = genCards(seed, 250);
      const copies: Copy[] = cards.map((card, i) => ({ id: `copy-${String(i).padStart(4, "0")}`, cardId: card.id, quantity: 1 }) as Copy);
      const byId = new Map(cards.map((c) => [c.id, c]));
      const flow = setFlow(copies, byId)
        .filter((t) => t.kind === "copy")
        .map((t) => (t.kind === "copy" ? t.copy.id : ""));
      const keyed = copies.map((copy) => {
        const card = byId.get(copy.cardId)!;
        return {
          id: copy.id,
          key: {
            walk: cardWalkKeys(card),
            variantId: card.variant.id,
            cardNumber: card.cardNumber,
            players: card.players.map((p) => p.name).join(" / "),
            copyId: copy.id,
          },
        };
      });
      const sorted = keyed.sort((a, b) => compareFlowKeys(a.key, b.key)).map((k) => k.id);
      expect(sorted).toEqual(flow);
    }
  });
});
