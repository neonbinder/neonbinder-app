import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { Card } from "../data/types";

/**
 * NEO-815 — `useCardMap` keeps the last map for the same view while a later
 * page's cards are being read, so a box that pages in never drops back to
 * "Lifting the lid…". The store's `useCards` is the stand-in: what it answers
 * is the test's to say.
 */
const store = vi.hoisted(() => ({ cards: undefined as unknown }));

vi.mock("../data/store", () => ({
  useCards: () => store.cards,
  useContainerCopies: () => undefined,
  useEntityCards: () => undefined,
  useTeam: () => undefined,
}));

import { useCardMap } from "./hooks";

const card = (id: string) => ({ id }) as unknown as Card;

afterEach(() => {
  cleanup();
  store.cards = undefined;
});

describe("useCardMap", () => {
  it("is the map of the cards it has been given", () => {
    store.cards = [card("a"), null, card("b")];
    const { result } = renderHook(() => useCardMap(["a", "gone", "b"]));
    expect([...result.current!.keys()]).toEqual(["a", "b"]);
  });

  it("is undefined while loading when it was never asked to hold", () => {
    store.cards = [card("a")];
    const { result, rerender } = renderHook(({ ids }: { ids: string[] }) => useCardMap(ids), { initialProps: { ids: ["a"] } });
    expect(result.current).toBeDefined();
    store.cards = undefined;
    rerender({ ids: ["a", "b"] });
    expect(result.current).toBeUndefined();
  });

  it("keeps the last map for the same view while the next page's cards load, then swaps in the new one", () => {
    store.cards = [card("a")];
    const { result, rerender } = renderHook(({ ids }: { ids: string[] }) => useCardMap(ids, "box:1"), {
      initialProps: { ids: ["a"] },
    });
    const before = result.current;
    expect([...before!.keys()]).toEqual(["a"]);
    store.cards = undefined;
    rerender({ ids: ["a", "b"] });
    // Never a blink to undefined: the box stays drawn on what it had.
    expect(result.current).toBe(before);
    store.cards = [card("a"), card("b")];
    rerender({ ids: ["a", "b"] });
    expect([...result.current!.keys()]).toEqual(["a", "b"]);
  });

  it("does not carry one view's cards over to another", () => {
    store.cards = [card("a")];
    const { result, rerender } = renderHook(({ ids, view }: { ids: string[]; view: string }) => useCardMap(ids, view), {
      initialProps: { ids: ["a"], view: "box:1" },
    });
    expect(result.current).toBeDefined();
    store.cards = undefined;
    rerender({ ids: ["z"], view: "box:2" });
    expect(result.current).toBeUndefined();
  });

  it("says nothing while there is nothing to read (a null list), whatever it held", () => {
    store.cards = [card("a")];
    const { result, rerender } = renderHook(({ ids }: { ids: string[] | null }) => useCardMap(ids, "box:1"), {
      initialProps: { ids: ["a"] as string[] | null },
    });
    expect(result.current).toBeDefined();
    store.cards = undefined;
    rerender({ ids: null });
    expect(result.current).toBeUndefined();
  });
});
