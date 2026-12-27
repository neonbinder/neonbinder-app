import { beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { ConvexError } from "convex/values";
import { DEMO_COMMON_PRICE, DemoRefusal, demoOps, demoVariantId, initialCollectionState, useDemoCollectionState } from "./store";
import { sets } from "../prototypes/_shared/data";
import { priceText } from "./CardDetail";
import type { Copy } from "./data/types";
import { DemoCollectionProvider, demoCard } from "./data/demoStore";
import { commonPriceRefusalVariant, isCommonPriceInUseRefusal, useCollectionActions, useCommonPrices } from "./data/store";

/** NEO-378 — the demo's common prices, and how a line reads its floor. */
describe("demoOps.setCommonPrice", () => {
  it("sets, changes and clears a variant's price, each time handing back the one it replaced", () => {
    let state = initialCollectionState();
    let r = demoOps.setCommonPrice(state, "v1", 0.25);
    expect(r.result).toBeNull();
    state = r.state;
    expect(state.commonPrices?.v1).toBe(0.25);
    r = demoOps.setCommonPrice(state, "v1", 0.18);
    expect(r.result).toBe(0.25);
    state = r.state;
    r = demoOps.setCommonPrice(state, "v1", null);
    expect(r.result).toBe(0.18);
    expect(r.state.commonPrices).not.toHaveProperty("v1");
  });

  it("refuses a price that is not dollars to the cent", () => {
    const state = initialCollectionState();
    expect(() => demoOps.setCommonPrice(state, "v1", -1)).toThrow(DemoRefusal);
    expect(() => demoOps.setCommonPrice(state, "v1", 0.255)).toThrow(DemoRefusal);
    // Float dollars that are whole cents are fine.
    expect(demoOps.setCommonPrice(state, "v1", 0.29).state.commonPrices?.v1).toBe(0.29);
  });
});

/** NEO-844 — every demo checklist starts at 25¢, so the + works at once. */
describe("the demo's seeded common prices", () => {
  const KEY = "nb-test-common-prices";
  beforeEach(() => window.sessionStorage.clear());

  it("gives every fixture checklist 25¢, derived from the fixture's own variants", () => {
    const prices = initialCollectionState().commonPrices!;
    const ids = sets.flatMap((set) => set.variants.map((sv) => demoVariantId(set.id, sv.path)));
    expect(ids.length).toBeGreaterThan(3);
    expect(Object.keys(prices).sort()).toEqual([...new Set(ids)].sort());
    expect(Object.values(prices).every((p) => p === DEMO_COMMON_PRICE && p === 0.25)).toBe(true);
  });

  it("loads a saved state that predates prices with the same default", () => {
    const { commonPrices: _none, ...old } = initialCollectionState();
    window.sessionStorage.setItem(KEY, JSON.stringify(old));
    const { result } = renderHook(() => useDemoCollectionState(KEY));
    expect(result.current.state.commonPrices).toEqual(initialCollectionState().commonPrices);
  });

  it("keeps a saved map as the visitor left it: a price they set, one they cleared, even an empty map", () => {
    const seeded = initialCollectionState();
    const [first, second] = Object.keys(seeded.commonPrices!);
    const kept = { ...seeded, commonPrices: { [first]: 0.99 } };
    window.sessionStorage.setItem(KEY, JSON.stringify(kept));
    let { result, unmount } = renderHook(() => useDemoCollectionState(KEY));
    expect(result.current.state.commonPrices).toEqual({ [first]: 0.99 });
    expect(result.current.state.commonPrices).not.toHaveProperty(second);
    unmount();
    window.sessionStorage.setItem(KEY, JSON.stringify({ ...seeded, commonPrices: {} }));
    ({ result, unmount } = renderHook(() => useDemoCollectionState(KEY)));
    expect(result.current.state.commonPrices).toEqual({});
    unmount();
  });

  it("a cleared price stays cleared across a write", () => {
    const seeded = initialCollectionState();
    const id = Object.keys(seeded.commonPrices!)[0];
    const cleared = demoOps.setCommonPrice(seeded, id, null).state;
    expect(cleared.commonPrices).not.toHaveProperty(id);
    expect(Object.keys(cleared.commonPrices!)).toHaveLength(Object.keys(seeded.commonPrices!).length - 1);
  });
});

describe("priceText", () => {
  const line = (patch: Partial<Copy>): Copy => ({
    id: "c1",
    cardId: "k1",
    homeId: "box1",
    homeKind: "box",
    upForTrade: false,
    quantity: 1,
    acquiredAt: "",
    notes: "",
    ...patch,
  });

  it("names a box line's own floor first, else the common price", () => {
    expect(priceText(line({ minPrice: 0.5 }), 0.25)).toBe("$0.50");
    expect(priceText(line({}), 0.25)).toBe("$0.25, common");
    expect(priceText(line({}), null)).toBeNull();
  });

  it("says nothing for a binder line", () => {
    expect(priceText(line({ homeKind: "binder", minPrice: 0.5 }), 0.25)).toBeNull();
  });
});

/**
 * NEO-844 — the demo refuses a clear the way the server does: not while a
 * card of the checklist is in a box. A binder copy never counts.
 */
describe("the demo store's setCommonPrice (clearing needs no cards in a box)", () => {
  beforeEach(() => window.sessionStorage.clear());
  const wrapper = ({ children }: { children: ReactNode }) => <DemoCollectionProvider>{children}</DemoCollectionProvider>;

  function variantsByHome() {
    const state = initialCollectionState();
    const kinds = new Map(state.containers.map((c) => [c.id, c.kind]));
    const boxed = new Set<string>();
    const binders = new Set<string>();
    for (const c of state.copies) {
      const id = demoCard(c.cardId)?.variant.id;
      if (id) (kinds.get(c.homeId) === "box" ? boxed : binders).add(id);
    }
    return { boxed: [...boxed][0], binderOnly: [...binders].find((id) => !boxed.has(id)) };
  }

  it("refuses to clear a checklist with a card in a box, says why, and keeps the price", async () => {
    const { boxed } = variantsByHome();
    expect(boxed).toBeTruthy();
    const { result } = renderHook(() => ({ w: useCollectionActions(), p: useCommonPrices([boxed]) }), { wrapper });
    const failure = await result.current.w.setCommonPrice(boxed, null).then(
      () => null,
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(DemoRefusal);
    expect(isCommonPriceInUseRefusal(failure)).toBe(true);
    expect((failure as DemoRefusal).message).toBe(
      "Cards from this checklist are still in your boxes, so it needs a price. Change it instead.",
    );
    expect(result.current.p?.[boxed]).toBe(0.25);
    // Changing it is fine, and so is its undo.
    let undo: () => Promise<void> = async () => {};
    await act(async () => {
      undo = (await result.current.w.setCommonPrice(boxed, 0)).undo;
    });
    expect(result.current.p?.[boxed]).toBe(0);
    await act(async () => undo());
    expect(result.current.p?.[boxed]).toBe(0.25);
  });

  it("clears a checklist whose cards are all in binders, and the undo of that clear puts it back", async () => {
    const { binderOnly } = variantsByHome();
    expect(binderOnly).toBeTruthy();
    const { result } = renderHook(() => ({ w: useCollectionActions(), p: useCommonPrices([binderOnly!]) }), { wrapper });
    let undo: () => Promise<void> = async () => {};
    await act(async () => {
      undo = (await result.current.w.setCommonPrice(binderOnly!, null)).undo;
    });
    expect(result.current.p?.[binderOnly!]).toBeUndefined();
    await act(async () => undo());
    expect(result.current.p?.[binderOnly!]).toBe(0.25);
  });
});

/** NEO-975 — the checklist a refused photo intake save names, read off the real error shape. */
describe("commonPriceRefusalVariant", () => {
  it("returns the id the refusal carries", () => {
    const refusal = new ConvexError({ code: "COMMON_PRICE_NEEDED", message: "Set a common price.", variantId: "v1" });
    expect(commonPriceRefusalVariant(refusal)).toBe("v1");
  });

  it.each([
    ["no data", new Error("Nope.")],
    ["no error at all", null],
    ["string data", new ConvexError("Nope.")],
    ["data with no variantId", new ConvexError({ code: "COMMON_PRICE_NEEDED", message: "Nope." })],
    ["a variantId that is not a string", new ConvexError({ code: "COMMON_PRICE_NEEDED", variantId: 7 })],
  ])("answers nothing for %s", (_name, error) => {
    expect(commonPriceRefusalVariant(error)).toBeUndefined();
  });
});
