import { describe, expect, test } from "vitest";
import {
  classifyAgainstEndState,
  diffTitles,
  linkedElsewhereReason,
  mergePageResults,
  refusedResult,
  resultFromCards,
  statusOf,
  tallyCards,
  type AnswerResult,
} from "./tidyAnswerResults";

describe("classifyAgainstEndState", () => {
  test("a card already in the end state is already so", () => {
    expect(classifyAgainstEndState({ cardId: "c1", inEndState: true })).toEqual({ cardId: "c1", outcome: "alreadySo" });
  });
  test("a card on someone else is refused, naming who", () => {
    expect(classifyAgainstEndState({ cardId: "c2", inEndState: false, linkedTo: "Ana Test" })).toEqual({
      cardId: "c2",
      outcome: "refused",
      reason: linkedElsewhereReason("Ana Test"),
    });
    expect(linkedElsewhereReason("Ana Test")).toContain("Ana Test");
  });
  test("end state wins over a link (it is already the answer)", () => {
    expect(classifyAgainstEndState({ cardId: "c3", inEndState: true, linkedTo: "Ana Test" })?.outcome).toBe("alreadySo");
  });
  test("a card with neither is for the write", () => {
    expect(classifyAgainstEndState({ cardId: "c4", inEndState: false })).toBeNull();
  });
});

describe("tallyCards and statusOf", () => {
  test("counts and keeps refusals in order", () => {
    const cards = tallyCards([
      { cardId: "a", outcome: "applied" },
      { cardId: "b", outcome: "alreadySo" },
      { cardId: "c", outcome: "refused", reason: "x" },
      { cardId: "d", outcome: "applied" },
      { cardId: "e", outcome: "refused", reason: "y" },
    ]);
    expect(cards).toEqual({
      applied: 2,
      alreadySo: 1,
      refused: [
        { cardId: "c", reason: "x" },
        { cardId: "e", reason: "y" },
      ],
    });
  });
  test("status from counts", () => {
    const r = [{ cardId: "x", reason: "r" }];
    expect(statusOf({ applied: 2, alreadySo: 0, refused: [] })).toBe("applied");
    expect(statusOf({ applied: 2, alreadySo: 3, refused: [] })).toBe("applied");
    expect(statusOf({ applied: 0, alreadySo: 3, refused: [] })).toBe("alreadySo");
    expect(statusOf({ applied: 0, alreadySo: 0, refused: r })).toBe("refused");
    expect(statusOf({ applied: 1, alreadySo: 0, refused: r })).toBe("partial");
    expect(statusOf({ applied: 0, alreadySo: 1, refused: r })).toBe("partial");
    expect(statusOf({ applied: 0, alreadySo: 0, refused: [] })).toBe("refused");
  });
});

describe("resultFromCards and refusedResult", () => {
  test("carries only what is set", () => {
    const r = resultFromCards({ key: "k" }, { applied: 1, alreadySo: 0, refused: [] });
    expect(r).toEqual({ key: "k", status: "applied", cards: { applied: 1, alreadySo: 0, refused: [] }, titles: [] });
    expect("printed" in r).toBe(false);
    expect("scheduled" in r).toBe(false);
  });
  test("a whole refusal lists every card with the reason", () => {
    expect(refusedResult({ key: "k", printed: "A B" }, "not built", ["c1", "c2"])).toEqual({
      key: "k",
      printed: "A B",
      status: "refused",
      reason: "not built",
      cards: {
        applied: 0,
        alreadySo: 0,
        refused: [
          { cardId: "c1", reason: "not built" },
          { cardId: "c2", reason: "not built" },
        ],
      },
      titles: [],
    });
  });
});

describe("mergePageResults", () => {
  const page = (over: Partial<AnswerResult> & { cards: AnswerResult["cards"] }): AnswerResult => ({
    key: "k",
    status: statusOf(over.cards),
    titles: [],
    ...over,
  });

  test("sums counts, joins refusals and titles, recomputes the status", () => {
    const merged = mergePageResults("k", [
      page({
        printed: "A B",
        cards: { applied: 50, alreadySo: 0, refused: [] },
        titles: [{ cardId: "a", before: "x", after: "y", length: 1 }],
        scheduled: 1,
        previewed: { n: 50, of: 50 },
        player: { name: "A B", career: [] },
      }),
      page({
        cards: { applied: 0, alreadySo: 2, refused: [{ cardId: "z", reason: "r" }] },
        titles: [{ cardId: "b", before: "", after: "yy", length: 2 }],
        scheduled: 2,
        previewed: { n: 3, of: 3 },
        player: { name: "other", career: [] },
      }),
    ]);
    expect(merged.status).toBe("partial");
    expect(merged.printed).toBe("A B");
    expect(merged.cards).toEqual({ applied: 50, alreadySo: 2, refused: [{ cardId: "z", reason: "r" }] });
    expect(merged.titles.map((t) => t.cardId)).toEqual(["a", "b"]);
    expect(merged.scheduled).toBe(3);
    expect(merged.previewed).toEqual({ n: 53, of: 53 });
    expect(merged.player?.name).toBe("A B");
    expect(merged.reason).toBeUndefined();
  });

  test("a whole refusal keeps the first reason", () => {
    const merged = mergePageResults("k", [
      page({ reason: "first", cards: { applied: 0, alreadySo: 0, refused: [{ cardId: "a", reason: "first" }] } }),
      page({ reason: "second", cards: { applied: 0, alreadySo: 0, refused: [{ cardId: "b", reason: "second" }] } }),
    ]);
    expect(merged.status).toBe("refused");
    expect(merged.reason).toBe("first");
    expect(merged.cards.refused).toHaveLength(2);
  });

  test("every page already so stays already so; no pages is a refusal", () => {
    expect(
      mergePageResults("k", [page({ cards: { applied: 0, alreadySo: 4, refused: [] } })]).status,
    ).toBe("alreadySo");
    expect(mergePageResults("k", []).status).toBe("refused");
  });
});

describe("diffTitles", () => {
  test("lists changed titles in the after order, length of the new one; a card with no before was untitled", () => {
    const before = new Map([
      ["a", "Same"],
      ["b", "Old"],
    ]);
    const after = new Map([
      ["c", "New one"],
      ["a", "Same"],
      ["b", "Newer"],
    ]);
    expect(diffTitles(before, after)).toEqual([
      { cardId: "c", before: "", after: "New one", length: 7 },
      { cardId: "b", before: "Old", after: "Newer", length: 5 },
    ]);
  });
  test("nothing changed is empty", () => {
    expect(diffTitles(new Map([["a", "x"]]), new Map([["a", "x"]]))).toEqual([]);
  });
});
