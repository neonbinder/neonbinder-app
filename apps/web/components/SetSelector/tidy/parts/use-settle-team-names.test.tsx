/**
 * NEO-681 — `useSettleLeafOnRead`: the leaf's waiting names are settled once when
 * its cards are first read and once each time its walk closes, never while the
 * walk is open, and only when a card is waiting (a team name, or a player name
 * beside a linked team).
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../../../convex/_generated/dataModel";
import { cardWaitsOnSettle, useSettleLeafOnRead, type SettleCardFacts } from "./use-settle-team-names";

const hoisted = vi.hoisted(() => ({ calls: [] as unknown[], fail: false }));

vi.mock("convex/react", () => ({
  useAction: () => (args: unknown) => {
    hoisted.calls.push(args);
    return hoisted.fail ? Promise.reject(new Error("offline")) : Promise.resolve({ linked: 0 });
  },
}));

const LEAF = "leaf1" as Id<"selectorOptions">;
const muncy: SettleCardFacts = { pendingPlayerNames: ["Max Muncy"], teamOnCardIds: ["t1"] };

beforeEach(() => {
  hoisted.calls = [];
  hoisted.fail = false;
});

describe("cardWaitsOnSettle", () => {
  it("is a waiting team name, or a waiting player name beside a linked team", () => {
    expect(cardWaitsOnSettle({ pendingTeamNames: ["LA Angels"] })).toBe(true);
    expect(cardWaitsOnSettle(muncy)).toBe(true);
    expect(cardWaitsOnSettle({ pendingPlayerNames: ["Max Muncy"] })).toBe(false);
    expect(cardWaitsOnSettle({ teamOnCardIds: ["t1"] })).toBe(false);
    expect(cardWaitsOnSettle({})).toBe(false);
  });
});

describe("useSettleLeafOnRead", () => {
  it("asks once on the first read of a leaf with a waiting card, not again as the cards change", () => {
    const { rerender } = renderHook(
      ({ cards }: { cards: SettleCardFacts[] | undefined }) => useSettleLeafOnRead(LEAF, cards, false, false),
      { initialProps: { cards: undefined as SettleCardFacts[] | undefined } },
    );
    expect(hoisted.calls).toEqual([]);
    rerender({ cards: [muncy, {}] });
    expect(hoisted.calls).toEqual([{ leafId: "leaf1" }]);
    rerender({ cards: [{ ...muncy, pendingPlayerNames: ["Max Muncy Jr"] }] });
    expect(hoisted.calls).toHaveLength(1);
  });

  it("does not fire while the walk is open, and fires once more when it closes", () => {
    const { rerender } = renderHook(
      ({ paused }: { paused: boolean }) => useSettleLeafOnRead(LEAF, [muncy], paused, false),
      { initialProps: { paused: true } },
    );
    expect(hoisted.calls).toEqual([]);
    rerender({ paused: false });
    expect(hoisted.calls).toHaveLength(1);
    rerender({ paused: false });
    expect(hoisted.calls).toHaveLength(1);
    rerender({ paused: true });
    rerender({ paused: false });
    expect(hoisted.calls).toHaveLength(2);
  });

  it("asks nothing when no card waits, and a refusal is swallowed", async () => {
    renderHook(() => useSettleLeafOnRead(LEAF, [{ pendingPlayerNames: ["Max Muncy"] }, {}], false, false));
    expect(hoisted.calls).toEqual([]);
    hoisted.fail = true;
    renderHook(() => useSettleLeafOnRead(LEAF, [muncy], false, false));
    await Promise.resolve();
    expect(hoisted.calls).toHaveLength(1);
  });

  it("NEO-626: held through the first read asks nothing, and one settle runs when the hold lifts", () => {
    const { rerender } = renderHook(
      ({ held }: { held: boolean }) => useSettleLeafOnRead(LEAF, [muncy], false, held),
      { initialProps: { held: true } },
    );
    expect(hoisted.calls).toEqual([]);
    rerender({ held: true });
    expect(hoisted.calls).toEqual([]);
    rerender({ held: false });
    expect(hoisted.calls).toEqual([{ leafId: "leaf1" }]);
    rerender({ held: false });
    expect(hoisted.calls).toHaveLength(1);
  });

  it("NEO-626: a hold does not re-arm or spend the due settle, so a leaf already settled gets no second one", () => {
    const { rerender } = renderHook(
      ({ held }: { held: boolean }) => useSettleLeafOnRead(LEAF, [muncy], false, held),
      { initialProps: { held: false } },
    );
    expect(hoisted.calls).toHaveLength(1);
    rerender({ held: true });
    rerender({ held: false });
    expect(hoisted.calls).toHaveLength(1);
  });
  it("NEO-626: a walk that opens and closes while held still re-arms, and the release runs exactly one settle", () => {
    const { rerender } = renderHook(
      ({ paused, held }: { paused: boolean; held: boolean }) => useSettleLeafOnRead(LEAF, [muncy], paused, held),
      { initialProps: { paused: false, held: false } },
    );
    expect(hoisted.calls).toHaveLength(1);
    rerender({ paused: true, held: true });
    rerender({ paused: false, held: true });
    expect(hoisted.calls).toHaveLength(1);
    rerender({ paused: false, held: false });
    expect(hoisted.calls).toHaveLength(2);
    rerender({ paused: false, held: false });
    expect(hoisted.calls).toHaveLength(2);
  });
});
