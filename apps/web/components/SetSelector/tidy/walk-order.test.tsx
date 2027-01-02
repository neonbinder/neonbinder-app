/**
 * NEO-645 — the sitting's memory. (NEO-906: the walk order's tests moved with it to
 * `convex/lib/tidyWalkOrder.test.ts`.)
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  EMPTY_SITTING,
  cardsLeft,
  cardsLeftText,
  cardsSkipped,
  cardsStillToCheck,
  cardsSkippedText,
  cardsTallyText,
  loadSitting,
  nextCardId,
  pickNextCard,
  previousCardId,
  resetSitting,
  saveSitting,
  tallyText,
  withoutCard,
  withPassed,
  withShown,
} from "./walk-order";

describe("the sitting", () => {
  const order = ["a", "b", "c"].map((id) => ({ row: { _id: id } }));

  it("offers the first card not yet passed, never the current one", () => {
    expect(nextCardId(order, EMPTY_SITTING, null)).toBe("a");
    expect(nextCardId(order, EMPTY_SITTING, "a")).toBe("b");
    expect(nextCardId(order, withPassed(EMPTY_SITTING, "a"), "b")).toBe("c");
  });

  it("answers null when every card has been passed or is the current one", () => {
    const sitting = withPassed(withPassed(EMPTY_SITTING, "a"), "b");
    expect(nextCardId(order, sitting, "c")).toBeNull();
  });

  it("counts cards left (the current one included)", () => {
    expect(cardsLeft(order, withPassed(EMPTY_SITTING, "a"))).toBe(2);
  });

  it("B20: passed cards are tallied by their LIVE level, pink as skipped and blue as still to check", () => {
    const live = [
      { row: { _id: "pink" }, attention: { level: "fix" } },
      { row: { _id: "blue" }, attention: { level: "check" } },
      { row: { _id: "open" }, attention: { level: "fix" } },
    ];
    const sitting = withPassed(withPassed(EMPTY_SITTING, "pink"), "blue");
    expect(cardsSkipped(live, sitting)).toBe(1);
    expect(cardsStillToCheck(live, sitting)).toBe(1);
  });

  it("does not count a passed card that was fixed (it left the order)", () => {
    const sitting = withPassed(EMPTY_SITTING, "z");
    expect(cardsSkipped([], sitting)).toBe(0);
    expect(cardsStillToCheck([], sitting)).toBe(0);
  });

  it("walks the trail back one card at a time", () => {
    let s = withShown(EMPTY_SITTING, "a");
    s = withShown(s, "b");
    s = withShown(s, "c");
    expect(previousCardId(s, "c")).toBe("b");
    s = withShown(s, "b");
    expect(s.trail).toEqual(["a", "b"]);
    expect(previousCardId(s, "b")).toBe("a");
    expect(previousCardId(s, "a")).toBeNull();
  });

  it("answers the last card shown when asked from the end screen", () => {
    const s = withShown(withShown(EMPTY_SITTING, "a"), "b");
    expect(previousCardId(s, null)).toBe("b");
  });

  it("withoutCard drops a deleted card from what was passed, shown and reviewed, so Back skips it", () => {
    const sitting = { passed: ["a", "b"], trail: ["a", "b", "c"], reviewing: ["b"] };
    const gone = withoutCard(sitting, "b");
    expect(gone).toEqual({ passed: ["a"], trail: ["a", "c"], reviewing: [] });
    expect(previousCardId(gone, "c")).toBe("a");
    // Nothing to drop: the same lists.
    expect(withoutCard(gone, "b").passed).toBe(gone.passed);
  });

  it("returns the same sitting when nothing changed", () => {
    const s = withShown(EMPTY_SITTING, "a");
    expect(withShown(s, "a")).toBe(s);
    const p = withPassed(s, "a");
    expect(withPassed(p, "a")).toBe(p);
  });
});

describe("words", () => {
  it("says cards left in the singular and plural", () => {
    expect(cardsLeftText(31)).toBe("31 cards left");
    expect(cardsLeftText(1)).toBe("1 card left");
    expect(cardsLeftText(0)).toBe("No cards left");
  });

  it("says cards skipped", () => {
    expect(cardsSkippedText(6)).toBe("6 cards skipped, not ready to list");
    expect(cardsSkippedText(1)).toBe("1 card skipped, not ready to list");
    expect(cardsTallyText(9, 2)).toBe("9 cards fixed, 2 skipped.");
    expect(cardsTallyText(1, 1)).toBe("1 card fixed, 1 skipped.");
    expect(cardsTallyText(0, 6)).toBe("0 cards fixed, 6 skipped.");
    // Nothing skipped earns the sign-off; a sitting that fixed nothing does not.
    expect(cardsTallyText(9, 0)).toBe("9 cards fixed, 0 skipped. Totally rad.");
    expect(cardsTallyText(0, 0)).toBe("0 cards fixed, 0 skipped.");
  });

  it("tallies pink and blue, leaving out a zero half", () => {
    const attention = (fix: number, check: number) => ({
      level: fix ? ("fix" as const) : check ? ("check" as const) : ("none" as const),
      items: [
        ...Array.from({ length: fix }, () => ({ level: "fix" as const, kind: "noTeam" as const })),
        ...Array.from({ length: check }, (_, i) => ({
          level: "check" as const,
          kind: "titleCut" as const,
          key: `k${i}`,
        })),
      ],
    });
    expect(tallyText(attention(3, 1))).toBe("3 to fix · 1 to check");
    expect(tallyText(attention(2, 0))).toBe("2 to fix");
    expect(tallyText(attention(0, 2))).toBe("2 to check");
    expect(tallyText(attention(0, 0))).toBe("");
  });
});

describe("sessionStorage", () => {
  beforeEach(() => window.sessionStorage.clear());

  it("round-trips a sitting per leaf", () => {
    saveSitting("leaf1", { passed: ["a"], trail: ["a", "b"], reviewing: ["a"] });
    expect(loadSitting("leaf1")).toEqual({ passed: ["a"], trail: ["a", "b"], reviewing: ["a"] });
    expect(loadSitting("leaf2")).toEqual(EMPTY_SITTING);
  });

  it("keeps a sitting's to-fix-first order across a refresh, and reads nothing else as it (NEO-1086)", () => {
    saveSitting("leaf1", { ...EMPTY_SITTING, fixFirst: true });
    expect(loadSitting("leaf1")).toEqual({ ...EMPTY_SITTING, fixFirst: true });
    window.sessionStorage.setItem("nb:tidy-walk:leaf1", JSON.stringify({ passed: [], fixFirst: "yes" }));
    expect(loadSitting("leaf1")).toEqual(EMPTY_SITTING);
  });

  it("reads a sitting saved before reviews were kept as not reviewing", () => {
    window.sessionStorage.setItem("nb:tidy-walk:leaf1", JSON.stringify({ passed: ["a"], trail: ["a"] }));
    expect(loadSitting("leaf1")).toEqual({ passed: ["a"], trail: ["a"], reviewing: [] });
  });

  it("starts a new sitting empty", () => {
    saveSitting("leaf1", { passed: ["a"], trail: ["a"], reviewing: [] });
    resetSitting("leaf1");
    expect(loadSitting("leaf1")).toEqual(EMPTY_SITTING);
  });

  it("reads garbage as an empty sitting", () => {
    window.sessionStorage.setItem("nb:tidy-walk:leaf1", "{not json");
    expect(loadSitting("leaf1")).toEqual(EMPTY_SITTING);
    window.sessionStorage.setItem("nb:tidy-walk:leaf1", JSON.stringify({ passed: [1], trail: "x" }));
    expect(loadSitting("leaf1")).toEqual(EMPTY_SITTING);
  });
});

describe("pickNextCard (NEO-694)", () => {
  const order = [{ row: { _id: "a" } }, { row: { _id: "b" } }, { row: { _id: "c" } }];

  it("is nextCardId when nothing holds the card", () => {
    expect(pickNextCard(order, EMPTY_SITTING, "a", () => null)).toEqual({ kind: "card", id: "b" });
    expect(pickNextCard(order, withPassed(EMPTY_SITTING, "b"), "a", () => null)).toEqual({ kind: "card", id: "c" });
  });

  it("picks the card it would show, flagged held, when that card is being resolved", () => {
    expect(pickNextCard(order, EMPTY_SITTING, "a", (id) => (id === "b" ? "resolving" : null))).toEqual({
      kind: "held",
      id: "b",
      hold: "resolving",
    });
    expect(pickNextCard(order, EMPTY_SITTING, "a", (id) => (id === "b" ? "check" : null))).toMatchObject({
      kind: "held",
      hold: "check",
    });
  });

  it("a card further down held, or the current one, does not stop the pick", () => {
    expect(pickNextCard(order, EMPTY_SITTING, "a", (id) => (id === "c" || id === "a" ? "linking" : null))).toEqual({
      kind: "card",
      id: "b",
    });
  });

  it("ends the walk when no card is left, whatever is held", () => {
    const passed = withPassed(withPassed(EMPTY_SITTING, "b"), "c");
    expect(pickNextCard(order, passed, "a", () => "linking")).toEqual({ kind: "end" });
  });

  it("re-picked once the held card has left the order, it is simply the next one", () => {
    const left = order.filter((e) => e.row._id !== "b");
    expect(pickNextCard(left, EMPTY_SITTING, "a", () => null)).toEqual({ kind: "card", id: "c" });
  });
});
