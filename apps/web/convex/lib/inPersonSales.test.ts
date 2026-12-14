/**
 * NEO-831 — the pure rules of an in-person sale: the whole-dollar price (D3),
 * the spread of an agreed total over every copy (A6), the lowering order
 * (in-person boxes first) and the shapes and limits.
 */
import { describe, expect, test } from "vitest";
import {
  CART_ID_RE,
  MAX_COPIES_PER_CART,
  MAX_OPEN_PENDING,
  MAX_STICKERS_PER_CART,
  PENDING_TTL_MS,
  STICKER_TOKEN_RE,
  IN_PERSON_SALE_STATUS,
  chooseInPersonCopies,
  foldUnitCents,
  inPersonDisposition,
  spreadAgreedCents,
  wholeDollarCents,
  type InPersonCopy,
} from "./inPersonSales";

const sum = (rows: number[][]) => rows.flat().reduce((a, b) => a + b, 0);

describe("wholeDollarCents (D3)", () => {
  test("rounds to the nearest dollar, half up", () => {
    expect(wholeDollarCents(249)).toBe(200);
    expect(wholeDollarCents(250)).toBe(300);
    expect(wholeDollarCents(299)).toBe(300);
    expect(wholeDollarCents(349)).toBe(300);
    expect(wholeDollarCents(350)).toBe(400);
    expect(wholeDollarCents(500)).toBe(500);
  });

  test("a dollar is the minimum: $0.99 shows as $1, and so does $0.01 and $0", () => {
    expect(wholeDollarCents(99)).toBe(100);
    expect(wholeDollarCents(49)).toBe(100);
    expect(wholeDollarCents(1)).toBe(100);
    expect(wholeDollarCents(0)).toBe(100);
  });
});

describe("status words and limits", () => {
  test("only a confirmed (PAID) sale lowers copies", () => {
    expect(IN_PERSON_SALE_STATUS).toEqual({ pending: "PENDING", paid: "PAID" });
    expect(inPersonDisposition("PAID")).toBe("sale");
    expect(inPersonDisposition("PENDING")).toBe("unknown");
    expect(inPersonDisposition("SHIPPED")).toBe("unknown");
    expect(inPersonDisposition("")).toBe("unknown");
  });

  test("the limits are the ones the design states", () => {
    expect(MAX_STICKERS_PER_CART).toBe(25);
    expect(MAX_COPIES_PER_CART).toBe(100);
    expect(MAX_OPEN_PENDING).toBe(20);
    expect(PENDING_TTL_MS).toBe(86_400_000);
  });

  test("a cart id is 22 base64url characters and a token 12", () => {
    expect(CART_ID_RE.test("A".repeat(22))).toBe(true);
    expect(CART_ID_RE.test("A".repeat(21))).toBe(false);
    expect(CART_ID_RE.test(`${"A".repeat(21)}+`)).toBe(false);
    expect(STICKER_TOKEN_RE.test("abcDEF012-_x")).toBe(true);
    expect(STICKER_TOKEN_RE.test("abcDEF012-_")).toBe(false);
    expect(STICKER_TOKEN_RE.test("abcDEF012-_xy")).toBe(false);
    expect(STICKER_TOKEN_RE.test("abcDEF012 _x")).toBe(false);
  });
});

describe("spreadAgreedCents (A6)", () => {
  test("with no offer every unit is its list price", () => {
    const rows = [
      { listCents: 500, quantity: 2 },
      { listCents: 300, quantity: 1 },
    ];
    expect(spreadAgreedCents(rows, 1300)).toEqual([[500, 500], [300]]);
  });

  test("an offer sums exactly, down: the cents land on the largest remainders", () => {
    // 5 + 3 = 8 list, agreed 7: exact 4.375 and 2.625 dollars.
    const out = spreadAgreedCents(
      [
        { listCents: 500, quantity: 1 },
        { listCents: 300, quantity: 1 },
      ],
      700,
    );
    expect(sum(out)).toBe(700);
    expect(out).toEqual([[438], [262]]);
  });

  test("extras spread up: the difference goes across every item, in proportion", () => {
    const out = spreadAgreedCents(
      [
        { listCents: 500, quantity: 1 },
        { listCents: 500, quantity: 1 },
      ],
      1100,
    );
    expect(out).toEqual([[550], [550]]);
    expect(sum(spreadAgreedCents([{ listCents: 300, quantity: 3 }], 1000))).toBe(1000);
  });

  test("always sums exactly, whatever the total", () => {
    const rows = [
      { listCents: 100, quantity: 3 },
      { listCents: 700, quantity: 2 },
      { listCents: 1300, quantity: 1 },
    ];
    for (const agreed of [100, 101, 999, 1234, 2000, 2717, 5000, 123_457]) {
      expect(sum(spreadAgreedCents(rows, agreed))).toBe(agreed);
    }
  });

  test("a tie in the remainders goes to the earlier row, then the earlier unit", () => {
    // Three equal units, agreed 1000: 333 each and one leftover cent, to the first unit.
    expect(spreadAgreedCents([{ listCents: 300, quantity: 3 }], 1000)).toEqual([[334, 333, 333]]);
    // Two equal rows, agreed 301: the leftover cent goes to the first row.
    expect(
      spreadAgreedCents(
        [
          { listCents: 100, quantity: 1 },
          { listCents: 100, quantity: 1 },
        ],
        301,
      ),
    ).toEqual([[151], [150]]);
  });

  test("an Extra unit takes its share like a card", () => {
    // A $5 card and a $5 Extra row, offer $9: the Extra unit gives up 50 cents too.
    const out = spreadAgreedCents(
      [
        { listCents: 500, quantity: 1 },
        { listCents: 500, quantity: 1 },
      ],
      900,
    );
    expect(out).toEqual([[450], [450]]);
  });

  test("two lines from one sticker: its units differ by one cent at most", () => {
    const [units] = spreadAgreedCents([{ listCents: 300, quantity: 3 }], 1000);
    expect(foldUnitCents(units)).toEqual([
      { priceCents: 334, quantity: 1 },
      { priceCents: 333, quantity: 2 },
    ]);
    // Every line times its quantity adds back to the agreed total.
    expect(foldUnitCents(units).reduce((n, l) => n + l.priceCents * l.quantity, 0)).toBe(1000);
  });

  test("with no offer a sticker is one line", () => {
    const [units] = spreadAgreedCents([{ listCents: 500, quantity: 4 }], 2000);
    expect(foldUnitCents(units)).toEqual([{ priceCents: 500, quantity: 4 }]);
  });

  test("refuses what the callers have already validated", () => {
    expect(() => spreadAgreedCents([{ listCents: 500, quantity: 1 }], -1)).toThrow();
    expect(() => spreadAgreedCents([{ listCents: 500, quantity: 1 }], 1.5)).toThrow();
    expect(() => spreadAgreedCents([{ listCents: 0, quantity: 1 }], 100)).toThrow();
    expect(() => spreadAgreedCents([{ listCents: 500, quantity: 0 }], 100)).toThrow();
    expect(spreadAgreedCents([], 0)).toEqual([]);
  });
});

describe("chooseInPersonCopies (the lowering order)", () => {
  const copy = (copyId: string, over: Partial<InPersonCopy>): InPersonCopy => ({
    copyId,
    homeId: `home-${copyId}`,
    creationTime: 1_700_000_000_000,
    quantity: 1,
    inPersonBox: false,
    ...over,
  });

  test("an in-person box goes before an older listed box", () => {
    const { decrements, shortfall } = chooseInPersonCopies(
      [
        copy("listedOld", { acquiredOn: "2020-01-01" }),
        copy("inPersonNew", { acquiredOn: "2026-01-01", inPersonBox: true }),
      ],
      1,
    );
    expect(decrements).toEqual([{ copyId: "inPersonNew", by: 1 }]);
    expect(shortfall).toBe(0);
  });

  test("then oldest first, spilling over copies and reporting what NB did not hold", () => {
    const { decrements, shortfall } = chooseInPersonCopies(
      [
        copy("b", { acquiredOn: "2024-01-01", quantity: 2 }),
        copy("a", { acquiredOn: "2023-01-01", quantity: 1 }),
        copy("zero", { quantity: 0 }),
      ],
      5,
    );
    expect(decrements).toEqual([
      { copyId: "a", by: 1 },
      { copyId: "b", by: 2 },
    ]);
    expect(shortfall).toBe(2);
  });

  test("nothing sold lowers nothing", () => {
    expect(chooseInPersonCopies([copy("a", {})], 0)).toEqual({ decrements: [], shortfall: 0 });
  });
});
