/**
 * NEO-831 — the buyer's stack: what it keeps in localStorage, the re-scan cap,
 * undo, the cart id, and the total spread over every row.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  findOpenStack,
  formatDollars,
  offerTooLow,
  parseDollarsToCents,
  stackStorageKey,
  stackTotals,
  useSaleStack,
  type PricedRow,
} from "./useSaleStack";

const TOKEN_A = "AAAAAAAAAAAA";
const TOKEN_B = "BBBBBBBBBBBB";

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe("useSaleStack", () => {
  it("adds one per scan, newest on top, up to the quantity held", () => {
    const { result } = renderHook(() => useSaleStack("ace"));
    act(() => void result.current.addSticker(TOKEN_A, 2));
    act(() => void result.current.addSticker(TOKEN_B, 1));
    expect(result.current.rows.map((r) => r.kind === "sticker" && r.token)).toEqual([TOKEN_B, TOKEN_A]);

    let outcome = "";
    act(() => {
      outcome = result.current.addSticker(TOKEN_A, 2);
    });
    expect(outcome).toBe("added");
    expect(result.current.rows.find((r) => r.kind === "sticker" && r.token === TOKEN_A)).toMatchObject({ quantity: 2 });
    // At the quantity held a re-scan says so and adds nothing.
    act(() => {
      outcome = result.current.addSticker(TOKEN_A, 2);
    });
    expect(outcome).toBe("none_left");
    expect(result.current.rows.find((r) => r.kind === "sticker" && r.token === TOKEN_A)).toMatchObject({ quantity: 2 });
  });

  it("keeps the stack across a refresh and keeps the cart id until a new stack starts", () => {
    const first = renderHook(() => useSaleStack("ace"));
    act(() => void first.result.current.addSticker(TOKEN_A, 3));
    act(() => first.result.current.addExtra(500));
    const cartId = first.result.current.cartId;
    expect(cartId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    first.unmount();

    const again = renderHook(() => useSaleStack("ace"));
    expect(again.result.current.cartId).toBe(cartId);
    expect(again.result.current.rows).toHaveLength(2);

    act(() => again.result.current.startNew());
    expect(again.result.current.rows).toEqual([]);
    expect(again.result.current.cartId).not.toBe(cartId);
    expect(again.result.current.receipt).toBeNull();
    expect(again.result.current.changedCents).toBeNull();
  });

  it("keeps one stack per seller", () => {
    const ace = renderHook(() => useSaleStack("ace"));
    act(() => void ace.result.current.addSticker(TOKEN_A));
    const other = renderHook(() => useSaleStack("bo"));
    expect(other.result.current.rows).toEqual([]);
    expect(localStorage.getItem(stackStorageKey("bo"))).not.toBe(localStorage.getItem(stackStorageKey("ace")));
  });

  it("turns the running total from before the stack into one Extra row, once, and removes the old key", () => {
    localStorage.setItem("sale_total_ace", "12.5");
    const { result, unmount } = renderHook(() => useSaleStack("ace"));
    expect(result.current.rows).toEqual([{ kind: "extra", cents: 1250, id: expect.any(String) }]);
    expect(localStorage.getItem("sale_total_ace")).toBeNull();
    unmount();
    const again = renderHook(() => useSaleStack("ace"));
    expect(again.result.current.rows).toHaveLength(1);
  });

  it("removes a row and puts it back where it was on undo", () => {
    const { result } = renderHook(() => useSaleStack("ace"));
    act(() => void result.current.addSticker(TOKEN_A));
    act(() => void result.current.addSticker(TOKEN_B));
    act(() => result.current.addExtra(300));
    const order = result.current.rows.map((r) => (r.kind === "sticker" ? r.token : r.id));

    let removed: ReturnType<typeof result.current.removeRow> = null;
    act(() => {
      removed = result.current.removeRow(TOKEN_B);
    });
    expect(result.current.rows).toHaveLength(2);
    act(() => result.current.restoreRow(removed!.row, removed!.index));
    expect(result.current.rows.map((r) => (r.kind === "sticker" ? r.token : r.id))).toEqual(order);
    // A second undo adds nothing.
    act(() => result.current.restoreRow(removed!.row, removed!.index));
    expect(result.current.rows).toHaveLength(3);
  });

  it("stops at 25 cards", () => {
    const { result } = renderHook(() => useSaleStack("ace"));
    for (let i = 0; i < 25; i++) act(() => void result.current.addSticker(`T${String(i).padStart(11, "0")}`));
    let outcome = "";
    act(() => {
      outcome = result.current.addSticker("ZZZZZZZZZZZZ");
    });
    expect(outcome).toBe("full");
    expect(result.current.rows).toHaveLength(25);
  });

  it("writes the answer to the receipt of the same cart only", () => {
    const { result } = renderHook(() => useSaleStack("ace"));
    act(() => result.current.setReceipt({ cartId: result.current.cartId, method: "cash", cents: 500, lines: [], answer: "sending" }));
    act(() => result.current.setReceiptAnswer("some-other-cart", "paid"));
    expect(result.current.receipt?.answer).toBe("sending");
    act(() => result.current.setReceiptAnswer(result.current.cartId, "prices_changed"));
    expect(result.current.receipt?.answer).toBe("prices_changed");
  });

  it("a recorded sale starts the stack over: no rows, no changed total, a new cart; the receipt keeps the old one", () => {
    const { result } = renderHook(() => useSaleStack("ace"));
    act(() => void result.current.addSticker("AAAAAAAAAAAA"));
    act(() => result.current.setChangedCents(300));
    const was = result.current.cartId;
    act(() => result.current.setReceipt({ cartId: was, method: "cash", cents: 300, lines: [], answer: "sending" }));
    act(() => result.current.setReceiptAnswer(was, "pending", "ABC123"));
    expect(result.current.rows).toEqual([]);
    expect(result.current.changedCents).toBeNull();
    expect(result.current.cartId).not.toBe(was);
    expect(result.current.receipt).toMatchObject({ cartId: was, answer: "pending", orderNo: "ABC123" });
  });

  it("a refused or failed answer leaves the stack as it was, so the buyer can fix it", () => {
    const { result } = renderHook(() => useSaleStack("ace"));
    act(() => void result.current.addSticker("AAAAAAAAAAAA"));
    const was = result.current.cartId;
    act(() => result.current.setReceipt({ cartId: was, method: "cash", cents: 500, lines: [], answer: "sending" }));
    act(() => result.current.setReceiptAnswer(was, "failed"));
    expect(result.current.rows).toHaveLength(1);
    expect(result.current.cartId).toBe(was);
  });
});

describe("findOpenStack", () => {
  it("is the seller whose stored stack holds cards, the latest scan first; null when none does", () => {
    expect(findOpenStack()).toBeNull();
    const put = (name: string, rows: unknown[]) =>
      localStorage.setItem(stackStorageKey(name), JSON.stringify({ cartId: "c".repeat(22), changedCents: null, receipt: null, rows }));
    put("empty", []);
    expect(findOpenStack()).toBeNull();
    put("old", [{ kind: "sticker", token: "AAAAAAAAAAAA", quantity: 1, addedAt: 5 }]);
    put("new", [{ kind: "sticker", token: "BBBBBBBBBBBB", quantity: 1, addedAt: 9 }]);
    expect(findOpenStack()).toBe("new");
  });
});

const card = (key: string, dollars: number, quantity = 1): PricedRow => ({ key, sticker: true, listCents: dollars * 100, quantity });
const extra = (key: string, cents: number): PricedRow => ({ key, sticker: false, listCents: cents, quantity: 1 });

describe("stackTotals", () => {
  it("is the live list total when nothing was changed", () => {
    const t = stackTotals([card("a", 5, 2), card("b", 3)], null);
    expect(t).toMatchObject({ listCents: 1300, totalCents: 1300, changed: false, stickerAgreedCents: 1300, stickerListCents: 1300 });
    expect(t.rowCents).toEqual({ a: 1000, b: 300 });
  });

  it("spreads a lower total over every card and sums exactly", () => {
    const t = stackTotals([card("a", 5), card("b", 3)], 700);
    expect(t.changed).toBe(true);
    expect(t.totalCents).toBe(700);
    expect(t.rowCents.a + t.rowCents.b).toBe(700);
    expect(t.stickerAgreedCents).toBe(700);
  });

  it("spreads a higher total (no cap) up", () => {
    const t = stackTotals([card("a", 5), card("b", 5)], 2500);
    expect(t.rowCents).toEqual({ a: 1250, b: 1250 });
  });

  it("counts Extra rows as items, and sends only the cards' share", () => {
    const t = stackTotals([card("a", 5), extra("x", 500)], 800);
    expect(t.rowCents.a + t.rowCents.x).toBe(800);
    expect(t.stickerAgreedCents).toBe(t.rowCents.a);
    expect(t.stickerListCents).toBe(500);
  });

  it("falls back to the list total when a changed total would leave the cards under $1.00", () => {
    // $3 card + $1,000 extra, changed to $50: the card's share is under $1.
    const rows = [card("a", 3), extra("x", 100000)];
    expect(offerTooLow(rows, 5000)).toBe(true);
    const t = stackTotals(rows, 5000);
    expect(t.changed).toBe(false);
    expect(t.totalCents).toBe(100300);
  });

  it("refuses totals under $1.00 and treats the list total as not changed", () => {
    expect(offerTooLow([card("a", 5)], 99)).toBe(true);
    expect(stackTotals([card("a", 5)], 500).changed).toBe(false);
  });
});

describe("money words", () => {
  it("writes whole dollars without cents", () => {
    expect(formatDollars(3500)).toBe("$35");
    expect(formatDollars(3550)).toBe("$35.50");
    expect(formatDollars(299)).toBe("$2.99");
  });

  it("reads what a buyer types", () => {
    expect(parseDollarsToCents("12")).toBe(1200);
    expect(parseDollarsToCents("$12.5")).toBe(1250);
    expect(parseDollarsToCents("12.50")).toBe(1250);
    expect(parseDollarsToCents("abc")).toBeNull();
    expect(parseDollarsToCents("12.505")).toBeNull();
    expect(parseDollarsToCents("")).toBeNull();
  });
});
