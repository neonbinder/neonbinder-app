/**
 * NEO-645 — the order Tidy Up walks in. (NEO-906: moved with the code to
 * `convex/lib/tidyWalkOrder.ts`; the sitting's tests stay beside `walk-order.ts`.)
 */
import { describe, expect, it } from "vitest";
import { deriveCardAttention } from "../features/cardAttention";
import { liveAttentionFor, needsTidyUp } from "../features/cardAttentionLive";
import type { AttributeTagMap } from "./attributeTags";
import { lookupsFinished, walkOrder, type WalkRow } from "./tidyWalkOrder";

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

  // NEO-1086: pink first only when asked, so a walk opened from "2 to fix" starts with them.
  it("keeps the leaf rank and the number's order unless fixFirst is asked for", () => {
    const blue: WalkRow = { ...tidy("blue", "1"), selectorOptionId: "leaf", printRun: 50 };
    const rows = [pinkName("pink", "9"), blue];
    const leaf = { leafId: "leaf", printRun: 99 };
    const ids = (order: ReturnType<typeof walkOrder>) => order.map((e) => e.row._id);
    expect(ids(walkOrder(rows, undefined, undefined, leaf))).toEqual(["blue", "pink"]);
    expect(ids(walkOrder(rows, undefined, undefined, leaf, { fixFirst: false }))).toEqual(["blue", "pink"]);
  });

  it("with fixFirst, puts the to-fix cards before the to-check ones, ahead of the leaf rank and the number", () => {
    // A team and nothing pending, with a Print run that differs from the row's: blue.
    const blue: WalkRow = { ...tidy("blue", "1"), selectorOptionId: "leaf", printRun: 50 };
    const rows = [blue, pinkName("pink", "9")];
    const order = walkOrder(rows, undefined, (row) => (row._id === "blue" ? 0 : 1), { leafId: "leaf", printRun: 99 }, { fixFirst: true });
    expect(order.map((e) => [e.row._id, e.attention.level])).toEqual([
      ["pink", "fix"],
      ["blue", "check"],
    ]);
  });

  it("with fixFirst, moves a card behind the pink ones once it turns blue", () => {
    const named: WalkRow = { ...pinkName("a", "1"), selectorOptionId: "leaf", printRun: 50 };
    const leaf = { leafId: "leaf", printRun: 99 };
    const ids = (rows: WalkRow[]) =>
      walkOrder(rows, undefined, undefined, leaf, { fixFirst: true }).map((e) => e.row._id);
    expect(ids([named, pinkName("b", "2")])).toEqual(["a", "b"]);
    expect(ids([{ ...named, pendingPlayerNames: [], playerIds: ["p"] }, pinkName("b", "2")])).toEqual(["b", "a"]);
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
