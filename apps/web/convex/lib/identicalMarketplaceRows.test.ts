/** NEO-1107 — rows equal in everything but the ref become one. */

import { describe, expect, test } from "vitest";
import { collapseIdenticalRows, type IdenticalRow } from "./identicalMarketplaceRows";
import type { FetchedParallelCard, LinkableNbCard } from "./parallelCardLink";
import { STARTING_NAME_TAGS } from "../../lib/cards/staff-code-tokens";

const row = (ref: string, over: Partial<FetchedParallelCard> = {}): FetchedParallelCard => ({
  ref,
  cardNumber: "1",
  cardName: "Player A",
  players: ["Player A"],
  ...over,
});
const card = (id: string): LinkableNbCard => ({
  id,
  cardNumber: "1",
  cardName: "Player A",
  namesOnCard: ["Player A"],
  isTeamCard: false,
  isVariation: false,
});
const collapse = (
  rows: FetchedParallelCard[],
  options: Parameters<typeof collapseIdenticalRows>[2] = {},
) => collapseIdenticalRows(rows, (r) => r, options);
const refs = (rows: FetchedParallelCard[]) => rows.map((r) => r.ref);

describe("collapseIdenticalRows", () => {
  test("keeps the lowest ref and counts the rest", () => {
    const got = collapse([row("b"), row("x", { cardNumber: "2" }), row("a")]);
    expect(refs(got.rows)).toEqual(["x", "a"]);
    expect(got.collapsed).toBe(1);
  });

  test("keeps a held ref, and every held ref when several are", () => {
    expect(refs(collapse([row("a"), row("b")], { heldRefs: new Set(["b"]) }).rows)).toEqual(["b"]);
    expect(
      refs(collapse([row("a"), row("b"), row("c")], { heldRefs: new Set(["b", "c"]) }).rows),
    ).toEqual(["b", "c"]);
  });

  test.each<[string, Partial<IdenticalRow>]>([
    ["set", { setId: "other" }],
    ["number case", { cardNumber: "1A" }],
    ["name", { cardName: "Player B" }],
    ["players", { players: ["Player B"] }],
    ["variation flag", { isVariation: true }],
    ["variation name", { cardVariation: "Image" }],
    ["teams", { teams: ["Town"] }],
    ["print run", { printRun: 5 }],
    ["unnumbered run", { unnumberedPrintRun: 5 }],
    ["attributes", { attributes: ["BTS"] }],
    ["name tags", { nameTags: ["HC"] }],
    ["SportLots ref", { sportlotsRef: "12" }],
    ["card error", { cardError: "wrong birth year" }],
    ["autograph type", { autographType: "Unknown" }],
  ])("one differing field (%s) keeps both", (_, over) => {
    expect(collapse([row("a", { cardNumber: "1a" }), row("b", { cardNumber: "1a", ...over })]).collapsed).toBe(0);
  });

  test("rows with no number never collapse", () => {
    for (const cardNumber of ["NNO", ""]) {
      expect(collapse([row("a", { cardNumber }), row("b", { cardNumber })]).collapsed).toBe(0);
    }
  });

  test("two source cards claiming that key keep the rows apart; one does not", () => {
    const parent = (cards: LinkableNbCard[]) => ({ parent: { cards, nameTags: STARTING_NAME_TAGS } });
    expect(collapse([row("a"), row("b")], parent([card("p"), card("q")])).collapsed).toBe(0);
    expect(collapse([row("a"), row("b")], parent([card("p")])).collapsed).toBe(1);
  });

  test("reads any row shape, and leaves a row with no ref alone", () => {
    const rows = [
      { platformRef: "b", cardNumber: "1", cardName: "A" },
      { platformRef: "a", cardNumber: "1", cardName: "A" },
      { cardNumber: "1", cardName: "A" },
    ];
    const got = collapseIdenticalRows(rows, (r) => ({ ...r, ref: r.platformRef }));
    expect(got.rows).toEqual([rows[1], rows[2]]);
  });
});
