/**
 * NEO-710 — the SPA seam for the blue "print run" item: the leaf's default read
 * through the one `bornCardPrintRun` reading, and the home-cards-only rule.
 */
import { describe, expect, it } from "vitest";
import {
  deriveCardAttention,
  leafDefaultPrintRun,
  liveAttentionFor,
  needsTidyUp,
  tidyItemLabel,
} from "./card-attention";

const tidyCard = {
  _id: "c1",
  cardNumber: "1",
  playerIds: ["p"],
  teamOnCardIds: ["t"],
  selectorOptionId: "leaf",
  printRun: 50,
};

describe("leafDefaultPrintRun", () => {
  it("reads the row's default, and nothing when it has none or it is malformed", () => {
    expect(leafDefaultPrintRun({ defaultPrintRun: "99" })).toBe(99);
    expect(leafDefaultPrintRun({})).toBeUndefined();
    expect(leafDefaultPrintRun(undefined)).toBeUndefined();
    expect(leafDefaultPrintRun({ defaultPrintRun: "abc" })).toBeUndefined();
    expect(leafDefaultPrintRun({ defaultPrintRun: "0" })).toBeUndefined();
  });
});

describe("liveAttentionFor", () => {
  it("hands a home card the row's run and a guest nothing", () => {
    expect(liveAttentionFor({ selectorOptionId: "leaf" }, "leaf", undefined, 99).rowPrintRun).toBe(99);
    expect(liveAttentionFor({ selectorOptionId: "other" }, "leaf", undefined, 99).rowPrintRun).toBeUndefined();
    expect(liveAttentionFor({}, "leaf", undefined, 99).rowPrintRun).toBeUndefined();
  });

  it("hands a home card the row's Drop Team / Drop Number settings and a guest none (NEO-711)", () => {
    const drops = { team: true, number: false };
    expect(liveAttentionFor({ selectorOptionId: "leaf" }, "leaf", undefined, undefined, drops).titleDrops).toBe(drops);
    expect(liveAttentionFor({ selectorOptionId: "other" }, "leaf", undefined, undefined, drops).titleDrops).toBeUndefined();
    expect(liveAttentionFor({}, "leaf", undefined, undefined, drops).titleDrops).toBeUndefined();
    expect(liveAttentionFor({ selectorOptionId: "leaf" }, "leaf", undefined, 99).titleDrops).toBeUndefined();
  });

  it("carries the career gaps through", () => {
    const gaps = [{ playerId: "p", teamId: "t" }];
    expect(liveAttentionFor({ selectorOptionId: "leaf" }, "leaf", gaps, undefined).careerGaps).toBe(gaps);
  });
});

describe("the print run item through the SPA seam", () => {
  it("is blue for a home card, and the card joins the walk", () => {
    const live = liveAttentionFor(tidyCard, "leaf", undefined, 99);
    const attention = deriveCardAttention(tidyCard, live);
    expect(attention.level).toBe("check");
    expect(attention.items).toEqual([{ level: "check", kind: "printRun", set: 99, card: [50] }]);
    expect(needsTidyUp(tidyCard, live)).toBe(true);
  });

  it("is not raised for a guest, or when the row has no default", () => {
    expect(needsTidyUp(tidyCard, liveAttentionFor({ selectorOptionId: "x" }, "leaf", undefined, 99))).toBe(false);
    expect(needsTidyUp(tidyCard, liveAttentionFor(tidyCard, "leaf", undefined, undefined))).toBe(false);
  });

  it("has its own badge words", () => {
    expect(tidyItemLabel({ kind: "printRun" })).toBe("print run differs from the set's");
  });
});
