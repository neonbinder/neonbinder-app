/**
 * NEO-831 — the sticker caption item through the SPA seam. Only a caption over
 * 20 characters is a walk item (pink, "captionOverLimit"); 16 to 20 is a blue
 * note on the Caption tile and never adds the card to the walk.
 */
import { describe, expect, it } from "vitest";
import { deriveCardAttention, liveAttentionFor, needsTidyUp, tidyItemLabel } from "./card-attention";

const card = {
  _id: "c1",
  cardNumber: "1",
  playerIds: ["p"],
  teamOnCardIds: ["t"],
  selectorOptionId: "leaf",
};

describe("the caption item through the SPA seam", () => {
  it("is pink over 20 characters, and the card joins the walk", () => {
    const row = { ...card, stickerCaption: "x".repeat(21) };
    const live = liveAttentionFor(row, "leaf", undefined, undefined);
    expect(deriveCardAttention(row, live).items).toEqual([
      { level: "fix", kind: "captionOverLimit", length: 21 },
    ]);
    expect(needsTidyUp(row, live)).toBe(true);
  });

  it("is no item at 16 to 20 characters, or with no caption", () => {
    for (const stickerCaption of ["x".repeat(16), "x".repeat(20), undefined]) {
      const row = { ...card, stickerCaption };
      expect(needsTidyUp(row, liveAttentionFor(row, "leaf", undefined, undefined))).toBe(false);
    }
  });

  it("has its own badge words", () => {
    expect(tidyItemLabel({ kind: "captionOverLimit" })).toBe("caption is over the 20-character limit");
  });
});
