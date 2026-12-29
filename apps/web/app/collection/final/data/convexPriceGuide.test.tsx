import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { MAX_PRICE_CARDS_READ } from "@/convex/lib/priceGuide";
import { CONVEX_PRICE_GUIDE } from "./convexPriceGuide";
import type { CardPricesAsk } from "./store";

/** NEO-1098 — the signed-in price guidance reads: batched, and steady as the page changes. */
type Requests = Record<string, { args: Record<string, unknown> }>;
let answer: (args: Record<string, unknown>) => unknown;
const asked: Requests[] = [];

vi.mock("convex/react", () => ({
  useQueries: (requests: Requests) => {
    asked.push(requests);
    return Object.fromEntries(Object.entries(requests).map(([name, { args }]) => [name, answer(args)]));
  },
}));

// As the server does: a graded entry gets no row, and no row says graded.
const sold = (args: Record<string, unknown>) =>
  (args.cards as { cardId: string; condition?: string; graded?: boolean }[])
    .filter((card) => !card.graded)
    .map((card) => ({ ...card, lastSoldCents: 46 }));

beforeEach(() => {
  asked.length = 0;
  answer = sold;
});
afterEach(cleanup);

const hook = (asks: readonly CardPricesAsk[]) =>
  renderHook((now: readonly CardPricesAsk[]) => CONVEX_PRICE_GUIDE.useCardPrices(now), { initialProps: asks });

describe("useCardPrices", () => {
  it("asks each card once, in pages the server takes, and keys answers by card and condition", () => {
    const asks: CardPricesAsk[] = Array.from({ length: MAX_PRICE_CARDS_READ + 1 }, (_, i) => ({ cardId: `c${i}` }));
    const { result } = hook([...asks, { cardId: "c0" }, { cardId: "c0", condition: "Good" }]);
    const pages = Object.values(asked.at(-1)!).map((r) => (r.args.cards as unknown[]).length);
    expect(pages).toEqual([MAX_PRICE_CARDS_READ, 2]);
    expect(result.current.get("c0|")).toEqual({ lastSoldCents: 46, lowestListedCents: undefined });
    expect(result.current.get("c0|Good")).toBeDefined();
  });

  it("passes graded to the server, and keeps a graded ask apart from a raw one", () => {
    const { result } = hook([
      { cardId: "c1", condition: "Good" },
      { cardId: "c1", condition: "Good", graded: true },
      { cardId: "c2", graded: true },
      { cardId: "c3", graded: false },
    ]);
    expect(Object.values(asked.at(-1)!)[0].args.cards).toEqual([
      { cardId: "c1", condition: "Good" },
      { cardId: "c1", condition: "Good", graded: true },
      { cardId: "c2", graded: true },
      { cardId: "c3" },
    ]);
    expect([...result.current.keys()]).toEqual(["c1|Good", "c3|"]);
  });

  it("asks nothing for an empty list", () => {
    hook([]);
    expect(asked.at(-1)).toEqual({});
  });

  it("keeps a value up while a changed page is read, and drops one an answer leaves out", () => {
    const { result, rerender } = hook([{ cardId: "c1" }]);
    answer = () => undefined;
    rerender([{ cardId: "c1" }, { cardId: "c2" }]);
    expect(result.current.has("c1|")).toBe(true);
    expect(result.current.has("c2|")).toBe(false);
    answer = () => [];
    rerender([{ cardId: "c1" }, { cardId: "c2" }]);
    expect(result.current.size).toBe(0);
  });

  it("shows nothing, and throws nothing, when the read fails", () => {
    answer = () => new Error("boom");
    const { result } = hook([{ cardId: "c1" }]);
    expect(result.current.size).toBe(0);
  });
});

describe("useSuggestedPrices", () => {
  it("answers cents and what to offer by checklist, leaving out one with no suggestion", () => {
    answer = () => [{ checklistId: "base", suggestedCents: 35, offer: "button", readAt: 1 }];
    const { result, rerender } = renderHook(() => CONVEX_PRICE_GUIDE.useSuggestedPrices(["base", "gold"]));
    expect([...result.current]).toEqual([["base", { suggestedCents: 35, offer: "button" }]]);
    expect(Object.values(asked.at(-1)!)[0].args).toEqual({ checklistIds: ["base", "gold"] });
    // The offer alone changing is a change.
    answer = () => [{ checklistId: "base", suggestedCents: 35, offer: "none", readAt: 1 }];
    rerender();
    expect(result.current.get("base")).toEqual({ suggestedCents: 35, offer: "none" });
  });
});
