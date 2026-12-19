/**
 * NEO-681 — which cards the settle can act on. (NEO-906: moved with the code
 * from `use-settle-team-names.test.tsx`.)
 */
import { describe, expect, it } from "vitest";
import { cardWaitsOnSettle, type SettleCardFacts } from "./settleWaiting";

const muncy: SettleCardFacts = { pendingPlayerNames: ["Max Muncy"], teamOnCardIds: ["t1"] };

describe("cardWaitsOnSettle", () => {
  it("is a waiting team name, or a waiting player name beside a linked team", () => {
    expect(cardWaitsOnSettle({ pendingTeamNames: ["LA Angels"] })).toBe(true);
    expect(cardWaitsOnSettle(muncy)).toBe(true);
    expect(cardWaitsOnSettle({ pendingPlayerNames: ["Max Muncy"] })).toBe(false);
    expect(cardWaitsOnSettle({ teamOnCardIds: ["t1"] })).toBe(false);
    expect(cardWaitsOnSettle({})).toBe(false);
  });
});
