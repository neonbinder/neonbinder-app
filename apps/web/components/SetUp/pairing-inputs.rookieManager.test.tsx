/**
 * NEO-715 — Match Cards' operator link carries a checklist row's rookie and
 * manager claims to the server and the server's answer back onto the card.
 */
import { describe, expect, test, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { resolveChecklistPairs } from "./pairing-inputs";

describe("resolveChecklistPairs: rookie and manager claims", () => {
  test("the row's claims go out, and the answer's isRookie / isManager come back keyed by the card", async () => {
    const action = vi.fn(async () => [{ isRookie: true as const, isManager: true as const }, {}]);
    const resolve = resolveChecklistPairs({ action } as never, "variant" as unknown as Id<"selectorOptions">);

    const answers = await resolve([
      {
        cardKey: "a",
        card: { cardNumber: "104", players: ["Ryuta Inagawa"], teams: [] },
        row: { number: "104", players: ["Ryuta Inagawa"], teams: [], rookie: true, manager: true },
      },
      {
        cardKey: "b",
        card: { cardNumber: "105", players: ["Other"], teams: [] },
        row: { number: "105", players: ["Other"], teams: [] },
      },
    ]);

    const sent = (action.mock.calls[0] as unknown as [unknown, { pairs: Array<{ row: object }> }])[1].pairs;
    expect(sent[0].row).toMatchObject({ rookie: true, manager: true });
    expect(sent[1].row).not.toHaveProperty("rookie");
    expect(sent[1].row).not.toHaveProperty("manager");
    expect(answers).toEqual([
      { cardKey: "a", isRookie: true, isManager: true },
      { cardKey: "b" },
    ]);
  });
});
