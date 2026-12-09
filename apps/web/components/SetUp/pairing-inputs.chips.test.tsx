/**
 * NEO-743 - Match Cards' operator link carries a checklist row's card-type
 * chips to the server and the server's `claimedChips` answer back onto the
 * card, on the Set Up route (`CardChecklist` keeps its own copy of this pair;
 * `leaf-build.parity.test.tsx` pins the two together).
 */
import { describe, expect, test, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { resolveChecklistPairs } from "./pairing-inputs";

describe("resolveChecklistPairs: card-type chips", () => {
  test("the row's chips go out, and the answer's claimedChips come back keyed by the card", async () => {
    const action = vi.fn(async () => [{ claimedChips: ["LL", "CL"] }, {}]);
    const resolve = resolveChecklistPairs({ action } as never, "variant" as unknown as Id<"selectorOptions">);

    const answers = await resolve([
      {
        cardKey: "a",
        card: { cardNumber: "202", players: ["Nolan Ryan"], teams: [] },
        row: { number: "202", players: ["Nolan Ryan"], teams: [], chips: ["LL", "CL"] },
      },
      {
        cardKey: "b",
        card: { cardNumber: "203", players: ["Other"], teams: [] },
        row: { number: "203", players: ["Other"], teams: [] },
      },
    ]);

    const sent = (action.mock.calls[0] as unknown as [unknown, { pairs: Array<{ row: object }> }])[1].pairs;
    expect(sent[0].row).toMatchObject({ chips: ["LL", "CL"] });
    expect(sent[1].row).not.toHaveProperty("chips");
    expect(answers).toEqual([{ cardKey: "a", claimedChips: ["LL", "CL"] }, { cardKey: "b" }]);
  });
});
