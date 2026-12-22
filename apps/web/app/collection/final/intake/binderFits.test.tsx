/**
 * NEO-925 — when the Add cards screen asks which smart binders a card fits:
 * each card once, in batches the server takes, kept by card until a copy of
 * it is saved (asked again, the last answer shown meanwhile) or the shelf
 * changes. (`.test.tsx`: under app/ only those are
 * collected.)
 */

import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { MAX_SUGGEST_CARDS } from "@/lib/collection/binder-rule";
import { batchesOf, cardsToAsk, fitsScope, useBinderFits, type FitsAnswer, type FitsReader } from "./binderFits";

const id = (n: number) => `card${n}` as Id<"cardChecklist">;
const ids = (ns: number[]) => ns.map(id);
const ROOKIES = { id: "b1" as Id<"collectionContainers">, name: "Rookies" };
const DOLPHINS = { id: "b2" as Id<"collectionContainers">, name: "Dolphins" };

/** A reader that answers every card with `binders`, and a promise per call to hold or release. */
function reader(binders = [ROOKIES]) {
  const calls: {
    cardIds: Id<"cardChecklist">[];
    /** Answers every card with `binders` (or this call's own). */
    resolve: (own?: typeof binders) => void;
    reject: () => void;
  }[] = [];
  const read = vi.fn<FitsReader>(
    (cardIds) =>
      new Promise<FitsAnswer>((resolve, reject) => {
        calls.push({
          cardIds,
          resolve: (own = binders) => resolve(cardIds.map((cardId) => ({ cardId, binders: own }))),
          reject: () => reject(new Error("offline")),
        });
      }),
  );
  return { read, calls };
}

describe("cardsToAsk", () => {
  it("keeps the rows that have a card, each card once, in order", () => {
    expect(cardsToAsk([{ cardId: id(2) }, { cardId: null }, { cardId: id(1) }, { cardId: id(2) }, {}])).toEqual(ids([2, 1]));
  });
});

describe("batchesOf", () => {
  it("cuts at the server's limit", () => {
    const many = Array.from({ length: MAX_SUGGEST_CARDS * 2 + 1 }, (_, i) => i);
    expect(batchesOf(many).map((b) => b.length)).toEqual([MAX_SUGGEST_CARDS, MAX_SUGGEST_CARDS, 1]);
    expect(batchesOf([])).toEqual([]);
  });
});

describe("fitsScope", () => {
  const smart = { id: "b1", name: "Rookies", smartRule: { combine: "all" as const, terms: [] } };
  it("is null while the shelf loads, or with no smart binder but the run's home", () => {
    expect(fitsScope(undefined, "home")).toBeNull();
    expect(fitsScope([{ id: "b9", name: "Plain" }], "home")).toBeNull();
    expect(fitsScope([{ ...smart, id: "home" }], "home")).toBeNull();
  });
  it("changes with the home, a binder's name, rule or settings", () => {
    const base = fitsScope([smart], "home");
    expect(base).not.toBeNull();
    expect(fitsScope([smart], "home")).toBe(base);
    expect(fitsScope([smart], "other")).not.toBe(base);
    expect(fitsScope([{ ...smart, name: "Rooks" }], "home")).not.toBe(base);
    expect(fitsScope([{ ...smart, smartRule: { combine: "any" as const, terms: [] } }], "home")).not.toBe(base);
    expect(fitsScope([{ ...smart, settings: { emptySlots: true } }], "home")).not.toBe(base);
  });
});

describe("useBinderFits", () => {
  it("asks for every card at once, in batches the server takes, and answers each by card", async () => {
    const { read, calls } = reader();
    const cards = Array.from({ length: MAX_SUGGEST_CARDS + 2 }, (_, i) => id(i));
    const { result } = renderHook(() => useBinderFits({ cardIds: cards, read, scope: "s" }));
    expect(calls.map((c) => c.cardIds.length)).toEqual([MAX_SUGGEST_CARDS, 2]);
    expect(result.current.fitsOf(id(0))).toBeUndefined();
    await act(async () => calls[1].resolve());
    expect(result.current.fitsOf(id(MAX_SUGGEST_CARDS))).toEqual([ROOKIES]);
    expect(result.current.fitsOf(id(0))).toBeUndefined();
    await act(async () => calls[0].resolve());
    expect(result.current.fitsOf(id(0))).toEqual([ROOKIES]);
  });

  it("a card the answer leaves out fits nothing", async () => {
    const read = vi.fn<FitsReader>(() => Promise.resolve([]));
    const { result } = renderHook(() => useBinderFits({ cardIds: ids([1]), read, scope: "s" }));
    await waitFor(() => expect(result.current.fitsOf(id(1))).toEqual([]));
  });

  it("never asks again for a card answered or being asked; a new card is asked alone", async () => {
    const { read, calls } = reader();
    const { rerender, result } = renderHook(({ cardIds }) => useBinderFits({ cardIds, read, scope: "s" }), {
      initialProps: { cardIds: ids([1]) },
    });
    rerender({ cardIds: ids([1]) });
    expect(read).toHaveBeenCalledTimes(1);
    rerender({ cardIds: ids([1, 2]) });
    expect(calls.map((c) => c.cardIds)).toEqual([ids([1]), ids([2])]);
    await act(async () => calls.forEach((c) => c.resolve()));
    rerender({ cardIds: ids([2, 1]) });
    expect(read).toHaveBeenCalledTimes(2);
    expect(result.current.fitsOf(id(2))).toEqual([ROOKIES]);
  });

  it("asks nothing with no reader or no scope", () => {
    const { read } = reader();
    renderHook(() => useBinderFits({ cardIds: ids([1]), read: null, scope: "s" }));
    renderHook(() => useBinderFits({ cardIds: ids([1]), read, scope: null }));
    expect(read).not.toHaveBeenCalled();
  });

  it("forget asks again, showing the last answer until the new one lands; an answer already on its way is dropped", async () => {
    const { read, calls } = reader();
    const { result } = renderHook(() => useBinderFits({ cardIds: ids([1]), read, scope: "s" }));
    await act(async () => calls[0].resolve());
    expect(result.current.fitsOf(id(1))).toEqual([ROOKIES]);
    act(() => result.current.forget(id(1)));
    expect(calls).toHaveLength(2);
    // Never undefined mid-read, so the card's Fits buttons stay mounted.
    expect(result.current.fitsOf(id(1))).toEqual([ROOKIES]);
    // Forgotten again while the second read is out: its answer no longer counts.
    act(() => result.current.forget(id(1)));
    expect(calls).toHaveLength(3);
    await act(async () => calls[1].resolve([DOLPHINS]));
    expect(result.current.fitsOf(id(1))).toEqual([ROOKIES]);
    await act(async () => calls[2].resolve([]));
    expect(result.current.fitsOf(id(1))).toEqual([]);
  });

  it("forget while the first read is out asks again; the card has no answer until it lands", async () => {
    const { read, calls } = reader();
    const { result } = renderHook(() => useBinderFits({ cardIds: ids([1]), read, scope: "s" }));
    act(() => result.current.forget(id(1)));
    expect(calls.map((c) => c.cardIds)).toEqual([ids([1]), ids([1])]);
    await act(async () => calls[0].resolve());
    expect(result.current.fitsOf(id(1))).toBeUndefined();
    await act(async () => calls[1].resolve([DOLPHINS]));
    expect(result.current.fitsOf(id(1))).toEqual([DOLPHINS]);
  });

  it("a failed re-read keeps the last answer shown, and asks again with the next change", async () => {
    const { read, calls } = reader();
    const { result, rerender } = renderHook(({ cardIds }) => useBinderFits({ cardIds, read, scope: "s" }), {
      initialProps: { cardIds: ids([1]) },
    });
    await act(async () => calls[0].resolve());
    act(() => result.current.forget(id(1)));
    await act(async () => calls[1].reject());
    expect(result.current.fitsOf(id(1))).toEqual([ROOKIES]);
    expect(calls).toHaveLength(2);
    rerender({ cardIds: ids([1, 2]) });
    expect(calls.map((c) => c.cardIds)).toEqual([ids([1]), ids([1]), ids([1, 2])]);
    await act(async () => calls[2].resolve([DOLPHINS]));
    expect(result.current.fitsOf(id(1))).toEqual([DOLPHINS]);
  });

  it("a failed read keeps nothing and is asked again with the next change", async () => {
    const { read, calls } = reader();
    const { result, rerender } = renderHook(({ cardIds }) => useBinderFits({ cardIds, read, scope: "s" }), {
      initialProps: { cardIds: ids([1]) },
    });
    await act(async () => calls[0].reject());
    expect(result.current.fitsOf(id(1))).toBeUndefined();
    expect(calls).toHaveLength(1);
    rerender({ cardIds: ids([1, 2]) });
    expect(calls.map((c) => c.cardIds)).toEqual([ids([1]), ids([1, 2])]);
  });

  it("pending: a card on a tile with its read out and no answer yet; never a card not asked or a forgotten one", async () => {
    const { read, calls } = reader();
    const { result, rerender } = renderHook(({ r }) => useBinderFits({ cardIds: ids([1]), read: r, scope: "s" }), {
      initialProps: { r: read as FitsReader | null },
    });
    expect(result.current.pendingOf(id(1))).toBe(true);
    expect(result.current.pendingOf(id(2))).toBe(false);
    expect(result.current.pendingOf(null)).toBe(false);
    await act(async () => calls[0].resolve([]));
    // An empty answer is an answer: nothing pending, nothing shown.
    expect(result.current.pendingOf(id(1))).toBe(false);
    expect(result.current.fitsOf(id(1))).toEqual([]);
    // Forgotten: its last answer stays shown while it is asked again, so it is not pending.
    act(() => result.current.forget(id(1)));
    expect(calls).toHaveLength(2);
    expect(result.current.pendingOf(id(1))).toBe(false);
    // Nothing to ask with (signed out, no smart binder): never pending.
    rerender({ r: null });
    expect(result.current.pendingOf(id(1))).toBe(false);
  });

  it("pending ends when a read fails, and starts over with the answer to the next ask", async () => {
    const { read, calls } = reader();
    const { result, rerender } = renderHook(({ cardIds }) => useBinderFits({ cardIds, read, scope: "s" }), {
      initialProps: { cardIds: ids([1]) },
    });
    expect(result.current.pendingOf(id(1))).toBe(true);
    await act(async () => calls[0].reject());
    expect(result.current.pendingOf(id(1))).toBe(false);
    rerender({ cardIds: ids([1, 2]) });
    expect(result.current.pendingOf(id(2))).toBe(true);
    await act(async () => calls[1].resolve());
    expect(result.current.pendingOf(id(1))).toBe(false);
    expect(result.current.fitsOf(id(1))).toEqual([ROOKIES]);
  });

  it("a new scope starts over, and an answer for the old scope is dropped", async () => {
    const { read, calls } = reader();
    const { result, rerender } = renderHook(({ scope }) => useBinderFits({ cardIds: ids([1]), read, scope }), {
      initialProps: { scope: "a" },
    });
    await act(async () => calls[0].resolve());
    expect(result.current.fitsOf(id(1))).toEqual([ROOKIES]);
    rerender({ scope: "b" });
    expect(result.current.fitsOf(id(1))).toBeUndefined();
    expect(calls).toHaveLength(2);
    rerender({ scope: "c" });
    expect(calls).toHaveLength(3);
    await act(async () => calls[1].resolve());
    expect(result.current.fitsOf(id(1))).toBeUndefined();
    await act(async () => calls[2].resolve());
    expect(result.current.fitsOf(id(1))).toEqual([ROOKIES]);
  });
});
