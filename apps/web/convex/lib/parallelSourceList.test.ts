/** NEO-1107 — the source's own list: each card's row, and what it left out. */

import { describe, expect, test } from "vitest";
import { leftoversLeftOutOnSource, readParallelSourceList } from "./parallelSourceList";
import type { FetchedParallelCard } from "./parallelCardLink";
import { STARTING_NAME_TAGS } from "../../lib/cards/staff-code-tokens";

const row = (ref: string, cardNumber: string, who: string): FetchedParallelCard => ({
  ref,
  cardNumber,
  cardName: who,
  players: [who],
});

const card = (id: string, cardNumber: string, who: string, ref?: string) => ({
  id,
  cardNumber,
  cardName: who,
  namesOnCard: [who],
  isTeamCard: false,
  isVariation: false,
  ...(ref ? { ref } : {}),
});

describe("readParallelSourceList", () => {
  test("gives each card its row and lists what no card holds, once", () => {
    const rows = [
      row("a", "1", "Player A"),
      row("a2", "1", "Player A"), // identical to a held row: not left out
      row("b", "2", "Player B"),
      row("b2", "2", "Player B"), // left out twice: one row
    ];
    const got = readParallelSourceList(
      rows,
      [card("c1", "1", "Player A", "a"), card("c2", "9", "Player Z")],
      STARTING_NAME_TAGS,
    );
    expect(got.rowByCardId.get("c1")).toBe(rows[0]);
    expect(got.rowByCardId.has("c2")).toBe(false);
    expect(got.leftOut).toEqual([rows[2]]);
  });

  test("a ref listed on two different rows names no one row", () => {
    const got = readParallelSourceList(
      [row("a", "1", "Player A"), row("a", "2", "Player B")],
      [card("c1", "1", "Player A", "a")],
      STARTING_NAME_TAGS,
    );
    expect(got.rowByCardId.size).toBe(0);
  });
});

describe("leftoversLeftOutOnSource", () => {
  const options = { nameTags: STARTING_NAME_TAGS };

  test("finds the parallel's row for a left-out card, exactly one each way", () => {
    const leftOut = [row("p", "7", "Player G")];
    const leftovers = [row("x", "7", "Player G"), row("y", "8", "Player H")];
    expect([...leftoversLeftOutOnSource(leftovers, leftOut, options)]).toEqual([leftovers[0]]);
  });

  test("two leftover rows for one left-out card is no match", () => {
    const leftovers = [row("x", "7", "Player G"), row("y", "7", "Player G")];
    expect(leftoversLeftOutOnSource(leftovers, [row("p", "7", "Player G")], options).size).toBe(0);
  });
});

describe("leftoversLeftOutOnSource — no name tier on partial lists (NEO-1107)", () => {
  test("a left-out TT-MT does not leave out the parallel's own 250 of the same player", () => {
    const leftovers = [row("x", "250", "Player A")];
    const got = leftoversLeftOutOnSource(leftovers, [row("p", "TT-MT", "Player A")], {
      nameTags: STARTING_NAME_TAGS,
    });
    expect(got.size).toBe(0);
  });
});
