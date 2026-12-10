/**
 * NEO-779 (D6) — an NB card as a checklist row, and the ref pre-pass in front
 * of `matchPublishedChecklist` (which is unchanged and not re-tested here).
 */
import { describe, expect, test } from "vitest";
import { matchAgainstNbCards, nbCardChecklistRow } from "./nbCardChecklistRow";

const fetched = (cardNumber: string, name: string, ref: string) => ({
  cardNumber,
  cardName: name,
  players: [name],
  platformData: { bsc: { ref } },
});

describe("nbCardChecklistRow", () => {
  test("the printed names are the players; teams are deduped; a name-less card stands in by its own name", () => {
    expect(
      nbCardChecklistRow(
        {
          cardNumber: " 12 ",
          cardName: "Elly De La Cruz",
          playerLinks: [{ nameOnCard: "Elly De La Cruz" }],
          pendingTeamNames: ["cincinnati reds", "Louisville Bats"],
        },
        ["Cincinnati Reds"],
      ),
    ).toEqual({
      number: "12",
      players: ["Elly De La Cruz"],
      teams: ["Cincinnati Reds", "Louisville Bats"],
    });
    const named = nbCardChecklistRow({ cardNumber: "NNO", cardName: "Team Leaders" }, []);
    expect(named).toMatchObject({ players: [], cardName: "Team Leaders", noNumber: true });
  });

  test("a hand-added card reads its pending player names", () => {
    expect(
      nbCardChecklistRow({ cardNumber: "5", cardName: "x", pendingPlayerNames: ["Noelvi Marte"] }, []).players,
    ).toEqual(["Noelvi Marte"]);
  });

  test("no-team is claimed only when ruled and no team is named; RC and MGR are claims", () => {
    expect(nbCardChecklistRow({ cardNumber: "1", cardName: "a", teamNoneConfirmedAt: 1 }, []).noTeam).toBe(true);
    expect(nbCardChecklistRow({ cardNumber: "1", cardName: "a", teamNoneConfirmedAt: 1 }, ["Reds"]).noTeam).toBeUndefined();
    const row = nbCardChecklistRow({ cardNumber: "1", cardName: "a", attributes: ["RC", "MGR"] }, []);
    expect(row).toMatchObject({ rookie: true, manager: true });
  });
});

describe("matchAgainstNbCards", () => {
  const rows = [
    { number: "1", players: ["Elly De La Cruz"], teams: [] },
    { number: "2", players: ["Rhett Lowder"], teams: [] },
  ];

  test("an NB card holding the fetched card's ref pairs by ref whatever the name", () => {
    const { result, refPaired } = matchAgainstNbCards(
      [fetched("OV-9", "E. De La Cruz", "bsc-1")],
      rows,
      [{ bsc: "bsc-1" }, {}],
    );
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({ cardIndex: 0, rowIndex: 0, via: "number" });
    expect([...refPaired]).toEqual([0]);
    expect(result.unusedRowIndices).toEqual([1]);
  });

  test("two NB cards holding the same ref: no ref pair, the matcher decides", () => {
    const { refPaired } = matchAgainstNbCards(
      [fetched("1", "Elly De La Cruz", "bsc-1")],
      rows,
      [{ bsc: "bsc-1" }, { bsc: "bsc-1" }],
    );
    expect(refPaired.size).toBe(0);
  });

  test("two fetched cards on one NB card's ref: neither pairs by ref", () => {
    const { refPaired } = matchAgainstNbCards(
      [fetched("1", "A", "bsc-1"), fetched("2", "B", "bsc-1")],
      rows,
      [{ bsc: "bsc-1" }, {}],
    );
    expect(refPaired.size).toBe(0);
  });

  test("no refs: the result is the unchanged matcher's, indices intact", () => {
    const { result, refPaired } = matchAgainstNbCards([fetched("1", "Elly De La Cruz", "bsc-x")], rows, [{}, {}]);
    expect(refPaired.size).toBe(0);
    expect(result.matches[0]).toMatchObject({ cardIndex: 0, rowIndex: 0 });
    expect(result.unusedRowIndices).toEqual([1]);
  });
});
