/**
 * NEO-645 — the order Tidy Up walks in, and the sitting's memory.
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
  lookupsFinished,
  nextCardId,
  pickNextCard,
  previousCardId,
  resetSitting,
  saveSitting,
  tallyText,
  walkOrder,
  withoutCard,
  withPassed,
  withShown,
  type WalkRow,
} from "./walk-order";
import { deriveCardAttention, liveAttentionFor, needsTidyUp } from "../card-attention";
import type { AttributeTagMap } from "../../../convex/lib/attributeTags";

/** A card with a team and a pending player name: pink for the name. */
const pinkName = (id: string, cardNumber: string, extra: Partial<WalkRow> = {}): WalkRow => ({
  _id: id,
  cardNumber,
  teamOnCardIds: ["team"],
  pendingPlayerNames: [`Name ${id}`],
  ...extra,
});

/** A card with a team and nothing pending: not in the walk. */
const tidy = (id: string, cardNumber: string): WalkRow => ({
  _id: id,
  cardNumber,
  teamOnCardIds: ["team"],
  playerIds: ["p"],
});

describe("walkOrder", () => {
  it("holds only the cards that need a person", () => {
    const rows = [pinkName("a", "1"), tidy("b", "2"), pinkName("c", "3")];
    expect(walkOrder(rows).map((e) => e.row._id)).toEqual(["a", "c"]);
  });

  it("agrees with the attention rule the badge and the pill use", () => {
    const rows = [pinkName("a", "1"), tidy("b", "2")];
    const walked = new Set(walkOrder(rows).map((e) => e.row._id));
    for (const row of rows) {
      expect(walked.has(row._id)).toBe(deriveCardAttention(row).level !== "none");
    }
  });

  describe("a card whose Print run differs from its row's (NEO-710)", () => {
    const runCard = (id: string, cardNumber: string, extra: Partial<WalkRow> = {}): WalkRow => ({
      ...tidy(id, cardNumber),
      selectorOptionId: "leaf",
      printRun: 50,
      ...extra,
    });

    it("joins the walk, blue, when it is a home card", () => {
      const walked = walkOrder([runCard("a", "1")], undefined, undefined, { leafId: "leaf", printRun: 99 });
      expect(walked.map((e) => e.row._id)).toEqual(["a"]);
      expect(walked[0].attention.level).toBe("check");
    });

    it("leaves out a guest, a card at the row's run, and every card when the row has no default", () => {
      const leaf = { leafId: "leaf", printRun: 99 };
      expect(walkOrder([runCard("a", "1", { selectorOptionId: "elsewhere" })], undefined, undefined, leaf)).toEqual([]);
      expect(walkOrder([runCard("a", "1", { printRun: 99 })], undefined, undefined, leaf)).toEqual([]);
      expect(
        walkOrder([runCard("a", "1")], undefined, undefined, { leafId: "leaf", printRun: undefined }),
      ).toEqual([]);
      expect(walkOrder([runCard("a", "1")])).toEqual([]);
    });
  });

  describe("a card carrying an unknown tag (NEO-743)", () => {
    const tagCard = (id: string, cardNumber: string, attributes: string[]): WalkRow => ({
      ...tidy(id, cardNumber),
      selectorOptionId: "leaf",
      attributes,
    });
    const leaf = (knownTags?: AttributeTagMap) => ({ leafId: "leaf", printRun: undefined, knownTags });

    it("joins the walk, blue, once the vocabulary is read and has no word for the tag", () => {
      const walked = walkOrder([tagCard("a", "1", ["BKS"])], undefined, undefined, leaf([]));
      expect(walked.map((e) => e.row._id)).toEqual(["a"]);
      expect(walked[0].attention.level).toBe("check");
    });

    it("stays out while the vocabulary is unread, once it names or drops the tag, and when the chips are all known", () => {
      const rows = [tagCard("a", "1", ["BKS"])];
      expect(walkOrder(rows, undefined, undefined, leaf(undefined))).toEqual([]);
      expect(
        walkOrder(rows, undefined, undefined, leaf([{ token: "BKS", meaning: { kind: "named", name: "Black Star" } }])),
      ).toEqual([]);
      expect(walkOrder(rows, undefined, undefined, leaf([{ token: "BKS", meaning: { kind: "dropped" } }]))).toEqual([]);
      expect(walkOrder([tagCard("b", "2", ["RC", "RELIC"])], undefined, undefined, leaf([]))).toEqual([]);
    });

    it("agrees with the pill's count (needsTidyUp over liveAttentionFor) for every vocabulary state", () => {
      const rows = [tagCard("a", "1", ["BKS"]), tagCard("b", "2", ["ZZ"]), tagCard("c", "3", ["RC"]), tidy("d", "4")];
      const vocabularies: Array<AttributeTagMap | undefined> = [
        undefined,
        [],
        [{ token: "BKS", meaning: { kind: "dropped" } }],
        [
          { token: "BKS", meaning: { kind: "named", name: "Black Star" } },
          { token: "ZZ", meaning: { kind: "dropped" } },
        ],
      ];
      for (const known of vocabularies) {
        const pill = rows.filter((r) => needsTidyUp(r, liveAttentionFor(r, "leaf", undefined, undefined, undefined, known)));
        const walked = walkOrder(rows, undefined, undefined, leaf(known));
        expect(walked.map((e) => e.row._id).sort()).toEqual(pill.map((r) => r._id).sort());
      }
    });
  });

  describe("a cut title the row's Drop Team / Drop Number settings release (NEO-711)", () => {
    const TITLE = "2024 Topps Chrome #1 Mike Trout";
    const cutCard = (id: string, cardNumber: string, extra: Partial<WalkRow> = {}): WalkRow => ({
      ...tidy(id, cardNumber),
      selectorOptionId: "leaf",
      listingTitle: TITLE,
      listingTitleTruncated: true,
      listingTitleCutReason: {
        title: TITLE,
        cut: { team: true, number: false },
        releasedBy: { team: true, number: false, both: true },
      },
      ...extra,
    });
    const leaf = (team: boolean, number: boolean) => ({
      leafId: "leaf",
      printRun: undefined,
      titleDrops: { team, number },
    });

    it("waits with the setting off, and leaves the walk with it on", () => {
      expect(walkOrder([cutCard("a", "1")], undefined, undefined, leaf(false, false)).map((e) => e.row._id)).toEqual([
        "a",
      ]);
      expect(walkOrder([cutCard("a", "1")], undefined, undefined, leaf(true, false))).toEqual([]);
      // The other setting does not reach it.
      expect(walkOrder([cutCard("a", "1")], undefined, undefined, leaf(false, true))).toHaveLength(1);
    });

    it("never releases a guest, or a walk handed no settings", () => {
      expect(
        walkOrder([cutCard("a", "1", { selectorOptionId: "elsewhere" })], undefined, undefined, leaf(true, true)),
      ).toHaveLength(1);
      expect(walkOrder([cutCard("a", "1")], undefined, undefined, { leafId: "leaf", printRun: undefined })).toHaveLength(1);
      expect(walkOrder([cutCard("a", "1")])).toHaveLength(1);
    });
  });

  it("sorts card numbers naturally", () => {
    const rows = [pinkName("a", "USC10"), pinkName("b", "USC2"), pinkName("c", "USC1")];
    expect(walkOrder(rows).map((e) => e.row.cardNumber)).toEqual(["USC1", "USC2", "USC10"]);
  });

  it("puts a card still waiting on the automatic team lookup after the ready ones", () => {
    const waiting: WalkRow = {
      _id: "w",
      cardNumber: "1",
      pendingPlayerNames: ["X"],
      platformData: { bsc: { ref: "r" } },
    };
    const order = walkOrder([waiting, pinkName("r", "2")]);
    expect(order.map((e) => e.row._id)).toEqual(["r", "w"]);
  });

  it("orders by the leaf's rank between readiness and number", () => {
    const rows = [pinkName("a", "1"), pinkName("b", "2")];
    const order = walkOrder(rows, new Map(), (row) => (row._id === "b" ? 0 : 1));
    expect(order.map((e) => e.row._id)).toEqual(["b", "a"]);
  });

  it("a single-player card the career does not cover is in the walk, blue, only while the live gap holds", () => {
    const linked: WalkRow = { ...tidy("g", "1") };
    expect(walkOrder([linked])).toEqual([]);
    const gaps = new Map([["g", [{ playerId: "p", teamId: "team" }]]]);
    const withGap = walkOrder([linked], gaps);
    expect(withGap.map((e) => e.row._id)).toEqual(["g"]);
    expect(withGap[0].attention.level).toBe("check");
    // The data clears (a stint was added elsewhere): the card leaves the walk, nothing remembered.
    expect(walkOrder([linked], new Map())).toEqual([]);
  });

  it("never reads a marketplace value: a card is in the walk by its own data", () => {
    const row = pinkName("a", "1", { platformData: { sportlots: { ref: "x" } } });
    expect(walkOrder([row])).toHaveLength(1);
  });
});

describe("lookupsFinished", () => {
  it("is true when nothing is pending the automatic team lookup", () => {
    expect(lookupsFinished(pinkName("a", "1"))).toBe(true);
  });

  it("is false for a card still waiting on the automatic team lookup", () => {
    const row: WalkRow = { _id: "w", cardNumber: "1", pendingPlayerNames: ["X"], platformData: { bsc: { ref: "r" } } };
    expect(lookupsFinished(row)).toBe(false);
  });

  it("a name's own lookup (it runs when the card opens) never holds a card back", () => {
    const row: WalkRow = { _id: "a", cardNumber: "1", pendingTeamNames: ["Padres"] };
    expect(lookupsFinished(row)).toBe(true);
  });
});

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
