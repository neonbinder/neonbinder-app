/**
 * NEO-779 (D6) — an NB card as a checklist row, and the ref pre-pass in front
 * of `matchPublishedChecklist` (which is unchanged and not re-tested here).
 */
import { describe, expect, test } from "vitest";
import { MAX_CLAIMED_CHIPS } from "./cardAttributes";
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

describe("nbCardChecklistRow: the card's tags as the row's chips (NEO-915)", () => {
  const rowOf = (attributes: string[]) => nbCardChecklistRow({ cardNumber: "1", cardName: "a", attributes }, []);

  test("a stored name tag is a chip beside the card-type chips, MGR is the manager claim and not a chip", () => {
    const row = rowOf(["HC", "LL", "MGR", "TA"]);
    expect(row.chips).toEqual(["LL", "HC", "TA"]);
    expect(row.manager).toBe(true);
  });

  test("RC, an unreadable token and a marker are not chips; a card with none has no chips key", () => {
    expect(rowOf(["RC", "SP", "unmatched-bsc", "n0pe"]).chips).toBeUndefined();
    expect("chips" in rowOf([])).toBe(false);
  });

  test("a card with more tags than the limit offers exactly the limit", () => {
    const tag = (i: number) => `T${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`;
    const many = Array.from({ length: MAX_CLAIMED_CHIPS + 5 }, (_, i) => tag(i));
    expect(rowOf(many.slice(0, MAX_CLAIMED_CHIPS)).chips).toHaveLength(MAX_CLAIMED_CHIPS);
    const over = rowOf(many).chips!;
    expect(over).toHaveLength(MAX_CLAIMED_CHIPS);
    expect(over).toEqual(many.slice(0, MAX_CLAIMED_CHIPS));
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

  // NEO-779 (P-B) — a stem link gives one NB card to several marketplace cards.
  test("NB 38 against BSC 38a and 38b: both cards unmatched, the NB card is left over (a tie for the operator)", () => {
    const stemRows = [
      { number: "38", players: ["Pete Alonso"], teams: [] },
      { number: "40", players: ["Spencer Steer"], teams: [] },
    ];
    const { result, refPaired } = matchAgainstNbCards(
      [fetched("38a", "Pete Alonso", "bsc-a"), fetched("38b", "Pete Alonso", "bsc-b")],
      stemRows,
      [{}, {}],
    );
    expect(result.matches).toEqual([]);
    expect(result.unmatchedCardIndices).toEqual([0, 1]);
    expect(result.unusedRowIndices).toContain(0);
    expect(result.tiedCardIndices).toEqual([0, 1]);
    expect(result.tiedRowIndices).toEqual([0]);
    expect(result.needsOperator).toBe(true);
    expect(refPaired.size).toBe(0);
  });

  test("an NB card that already holds a different ref on a side the fetched card carries is left alone", () => {
    const { result, refPaired } = matchAgainstNbCards(
      [fetched("1", "Elly De La Cruz", "bsc-other")],
      rows,
      [{ bsc: "bsc-original" }, {}],
    );
    expect(result.matches).toEqual([]);
    expect(result.unmatchedCardIndices).toEqual([0]);
    expect(result.unusedRowIndices).toEqual([0, 1]);
    expect(refPaired.size).toBe(0);
  });

  test("an NB card holding a ref on one side still takes a fetched card that carries only the other side", () => {
    const { result } = matchAgainstNbCards(
      [{ cardNumber: "1", cardName: "Elly De La Cruz", players: ["Elly De La Cruz"], platformData: { sportlots: { ref: "sl-1" } } }],
      rows,
      [{ bsc: "bsc-1" }, {}],
    );
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({ cardIndex: 0, rowIndex: 0 });
  });
});
