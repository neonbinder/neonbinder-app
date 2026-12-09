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

// NEO-743 — the unknown-tag check through the SPA seam: `knownTags` undefined
// raises nothing, [] and a list enable it, and the pill, badge, walk and search
// all read the one answer.
describe("the unknown tag item through the SPA seam", () => {
  const tagged = { ...tidyCard, printRun: undefined, attributes: ["BKS", "RC", "SIGNED"] };
  const named = { token: "BKS", meaning: { kind: "named" as const, name: "Black Star" } };
  const dropped = { token: "SIGNED", meaning: { kind: "dropped" as const } };

  it("raises nothing while the vocabulary is unread (undefined)", () => {
    const live = liveAttentionFor(tagged, "leaf", undefined, undefined, undefined, undefined);
    expect(deriveCardAttention(tagged, live).items.some((i) => i.kind === "unknownTag")).toBe(false);
    expect(needsTidyUp(tagged, live)).toBe(false);
  });

  it("an empty vocabulary is an answer: every non-code chip is unknown (blue, never blocking)", () => {
    const live = liveAttentionFor(tagged, "leaf", undefined, undefined, undefined, []);
    const attention = deriveCardAttention(tagged, live);
    const item = attention.items.find((i) => i.kind === "unknownTag");
    expect(item).toEqual({ level: "check", kind: "unknownTag", tokens: ["BKS", "SIGNED"] });
    expect(attention.level).toBe("check");
    expect(needsTidyUp(tagged, live)).toBe(true);
  });

  it("names and drops settle a token; the card leaves the walk when none is left", () => {
    const some = deriveCardAttention(tagged, liveAttentionFor(tagged, "leaf", undefined, undefined, undefined, [named]));
    expect(some.items.find((i) => i.kind === "unknownTag")).toEqual({
      level: "check",
      kind: "unknownTag",
      tokens: ["SIGNED"],
    });
    const all = liveAttentionFor(tagged, "leaf", undefined, undefined, undefined, [named, dropped]);
    expect(needsTidyUp(tagged, all)).toBe(false);
  });

  it("is global: a guest card reads the vocabulary like a home one", () => {
    const guest = { ...tagged, selectorOptionId: "other" };
    expect(liveAttentionFor(guest, "leaf", undefined, undefined, undefined, []).knownTags).toEqual([]);
    expect(needsTidyUp(guest, liveAttentionFor(guest, "leaf", undefined, undefined, undefined, []))).toBe(true);
  });

  it("has its own badge words", () => {
    expect(tidyItemLabel({ kind: "unknownTag" })).toBe("a card tag needs naming or dropping");
  });
});
