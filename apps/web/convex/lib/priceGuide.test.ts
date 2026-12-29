/**
 * NEO-1098 — the pure half of price guidance: the suggested common price, what
 * one condition sheet says about a checklist's cards, and the log line.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../_generated/dataModel";
import { narrowBscSheet, type NbVariantCard } from "./bscSheetPlan";
import {
  logSheetPrices,
  PRICE_SUGGESTION_MIN_CARDS,
  sheetPriceValues,
  suggestedPriceCents,
  suggestedPriceOffer,
} from "./priceGuide";

const cardId = (n: number) => `card${n}` as Id<"cardChecklist">;
const nbCard = (n: number, bscRef: string | null): NbVariantCard => ({
  cardId: cardId(n),
  cardNumber: String(n),
  bscRef,
});

const sheet = (rows: Array<{ ref: string; condition?: string; extra?: Record<string, unknown> }>) =>
  narrowBscSheet(
    rows.map((r) => ({
      productType: "raw",
      cardId: r.ref,
      price: "0",
      condition: r.condition ?? "near_mint",
      availableQuantity: 0,
      card: { id: r.ref, cardNo: "1" },
      ...r.extra,
    })),
  ).rows;

afterEach(() => vi.restoreAllMocks());

describe("suggestedPriceCents", () => {
  const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  test("nothing under ten cards with a value", () => {
    expect(PRICE_SUGGESTION_MIN_CARDS).toBe(10);
    expect(suggestedPriceCents([])).toBeUndefined();
    expect(suggestedPriceCents(range(9))).toBeUndefined();
    expect(suggestedPriceCents(range(10))).toBeDefined();
  });

  test("an even count averages the middle two, rounded; an odd count takes the middle", () => {
    expect(suggestedPriceCents(range(10))).toBe(6); // (5 + 6) / 2 = 5.5
    expect(suggestedPriceCents(range(11))).toBe(6);
    expect(suggestedPriceCents([25, 25, 25, 25, 25, 27, 27, 27, 27, 27])).toBe(26);
  });

  test("sorts by number, and one dear card does not drag it", () => {
    const values = [9, 100_000, 10, 8, 7, 6, 5, 4, 3, 2, 1];
    expect(suggestedPriceCents(values)).toBe(6);
    expect(values[1]).toBe(100_000); // the input is left as it was
  });
});

describe("sheetPriceValues", () => {
  test("one value per card whose ref has exactly one row, with only the prices BSC sent", () => {
    const rows = sheet([
      { ref: "a", extra: { lastSoldPrice: 13.5, leastPriceForType: 0.46 } },
      { ref: "b", extra: { lastSoldPrice: 0.25 } },
      { ref: "c" },
      { ref: "other", extra: { lastSoldPrice: 1 } },
    ]);
    const cards = [nbCard(1, "a"), nbCard(2, "b"), nbCard(3, "c"), nbCard(4, "absent"), nbCard(5, null)];
    expect(sheetPriceValues({ rows, cards, condition: "near_mint" })).toEqual({
      values: [
        { cardId: cardId(1), lastSoldCents: 1350, lowestListedCents: 46 },
        { cardId: cardId(2), lastSoldCents: 25 },
        { cardId: cardId(3) },
      ],
      counts: { rows: 4, withLastSold: 3, withLowestListed: 1 },
    });
  });

  test("a zero price is counted as no value, and still passed on so a save can clear the stored one", () => {
    const rows = sheet([{ ref: "a", extra: { lastSoldPrice: 0, leastPriceForType: 0 } }]);
    expect(sheetPriceValues({ rows, cards: [nbCard(1, "a")], condition: "near_mint" })).toEqual({
      values: [{ cardId: cardId(1), lastSoldCents: 0, lowestListedCents: 0 }],
      counts: { rows: 1, withLastSold: 0, withLowestListed: 0 },
    });
  });

  test("reads only its own condition's raw rows", () => {
    const rows = sheet([
      { ref: "a", condition: "excellent", extra: { lastSoldPrice: 9 } },
      { ref: "a", extra: { lastSoldPrice: 1, productType: "graded" } },
      { ref: "a", extra: { lastSoldPrice: 2 } },
    ]);
    const { values, counts } = sheetPriceValues({ rows, cards: [nbCard(1, "a")], condition: "near_mint" });
    expect(values).toEqual([{ cardId: cardId(1), lastSoldCents: 200 }]);
    expect(counts.rows).toBe(1);
  });

  test("a duplicate sheet row and a ref two NB cards share are left out", () => {
    const rows = sheet([
      { ref: "dup", extra: { lastSoldPrice: 1 } },
      { ref: "dup", extra: { lastSoldPrice: 2 } },
      { ref: "shared", extra: { lastSoldPrice: 3 } },
      { ref: "fine", extra: { lastSoldPrice: 4 } },
    ]);
    const cards = [nbCard(1, "dup"), nbCard(2, "shared"), nbCard(3, "shared"), nbCard(4, "fine")];
    expect(sheetPriceValues({ rows, cards, condition: "near_mint" }).values).toEqual([
      { cardId: cardId(4), lastSoldCents: 400 },
    ]);
  });
});

describe("logSheetPrices", () => {
  test("one structured line of counts and the path: no ids, no prices", () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    const rows = sheet([
      { ref: "ref-secret", extra: { lastSoldPrice: 4321, leastPriceForType: 8765 } },
      { ref: "ref-zero", extra: { lastSoldPrice: 0 } },
    ]);
    const { counts } = sheetPriceValues({ rows, cards: [nbCard(1, "ref-secret")], condition: "near_mint" });
    logSheetPrices("drain", counts);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      msg: "price_guide_sheet",
      platform: "bsc",
      operation: "saveSheetPrices",
      path: "drain",
      rows: 2,
      withLastSold: 1,
      withLowestListed: 1,
    });
    for (const secret of ["ref-secret", "card1", "4321", "432100", "8765", "876500"]) {
      expect(lines[0]).not.toContain(secret);
    }
  });
});

describe("suggestedPriceOffer", () => {
  test("nothing for the price set, the line alone for a quick price, else the line and a button", () => {
    expect(suggestedPriceOffer(35, 35)).toBe("none");
    expect(suggestedPriceOffer(25, 25)).toBe("none");
    for (const quick of [18, 25, 99]) {
      expect(suggestedPriceOffer(quick, null)).toBe("line");
      expect(suggestedPriceOffer(quick, 50)).toBe("line");
    }
    expect(suggestedPriceOffer(35, null)).toBe("button");
    expect(suggestedPriceOffer(35, 18)).toBe("button");
    // A price of 0 is a price set, not a missing one.
    expect(suggestedPriceOffer(35, 0)).toBe("button");
  });
});
