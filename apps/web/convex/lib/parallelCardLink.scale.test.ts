/**
 * NEO-1107 — the linker's work stays in step with the size of its lists. A
 * build allows thousands of cards and links them several times inside one
 * action, so no path may compare every row with every card. Counted as keys
 * computed and fields read off the rows and cards, never as time.
 */

import { beforeEach, describe, expect, test, vi } from "vitest";
import { linkCardsToSide } from "./parallelCardLink";
import { collapseIdenticalRows } from "./identicalMarketplaceRows";
import { planNewParallelCards, withholdLeftoverSeenOnACopy } from "./parallelNewCards";
import { readParallelSourceList } from "./parallelSourceList";
import { STARTING_NAME_TAGS as nameTags } from "../../lib/cards/staff-code-tokens";

const work = vi.hoisted(() => ({ count: 0 }));

vi.mock("../../lib/cards/card-name", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/cards/card-name")>();
  return {
    ...actual,
    nameKey: (name: string) => {
      work.count++;
      return actual.nameKey(name);
    },
    playersKey: (names: string[]) => {
      work.count++;
      return actual.playersKey(names);
    },
  };
});

const SIZE = 2000;
/**
 * Work allowed per row or card handed in. Comparing each of one list with each
 * of the other costs at least `SIZE / 2` per item, several times this.
 */
const PER_ITEM = 200;

const counted = <T extends object>(value: T): T =>
  new Proxy(value, {
    get(target, property, receiver) {
      work.count++;
      return Reflect.get(target, property, receiver);
    },
  });

const word = (i: number): string =>
  [...String(i + 1)].map((digit) => "abcdefghij"[Number(digit)]).join("");
const name = (side: string, i: number): string => `${side}first${word(i)} ${side}last${word(i)}`;

const card = (side: string, i: number, over: Record<string, unknown> = {}) =>
  counted({
    id: `${side}${i}`,
    cardNumber: String(i + 1),
    cardName: name(side, i),
    namesOnCard: [name(side, i)],
    isTeamCard: false,
    isVariation: false,
    ...over,
  });
const row = (side: string, i: number, over: Record<string, unknown> = {}) =>
  counted({
    ref: `${side}r${i}`,
    cardNumber: String(i + 1),
    cardName: name(side, i),
    players: [name(side, i)],
    ...over,
  });
const many = <T>(make: (i: number) => T, size = SIZE): T[] =>
  Array.from({ length: size }, (_, i) => make(i));
const doubled = (side: string) =>
  many((i) => [row(side, i), row(side, i, { ref: `${side}x${i}` })]).flat();

function expectInStep(items: number) {
  expect(work.count).toBeGreaterThan(0);
  expect(work.count).toBeLessThan(PER_ITEM * items);
}

beforeEach(() => {
  work.count = 0;
});

describe("the linker's work at 2,000 by 2,000 (NEO-1107)", () => {
  test.each([
    ["numbered", {}],
    ["with no numbers", { cardNumber: "NNO" }],
  ])("no names in common, %s", (_, over) => {
    const result = linkCardsToSide(
      many((i) => card("nb", i, over)),
      many((i) => row("mk", i, over)),
      {},
      { nameTags },
    );
    expect(result.linked).toBe(0);
    expectInStep(2 * SIZE);
  });

  test("no names in common, each card listed under a third name", () => {
    const nb = many((i) =>
      card("nb", i, {
        asListed: { cardNumber: String(i + 1), cardName: name("ls", i), players: [name("ls", i)] },
      }),
    );
    linkCardsToSide(nb, many((i) => row("mk", i)), {}, { nameTags });
    expectInStep(2 * SIZE);
  });

  test("every row doubled", () => {
    const result = linkCardsToSide(many((i) => card("nb", i)), doubled("nb"), {}, { nameTags });
    expect(result.ambiguous).toBe(SIZE);
    expectInStep(3 * SIZE);
  });

  test("every row doubled, collapsed against the source's cards", () => {
    const result = collapseIdenticalRows(doubled("nb"), (r) => r, {
      parent: { cards: many((i) => card("nb", i)), nameTags },
    });
    expect(result.collapsed).toBe(SIZE);
    expectInStep(3 * SIZE);
  });

  test("new cards two source cards claim, beside cards already on the parallel", () => {
    // Every new card has two source cards, and the parallel holds other cards
    // the source has too, so each one is asked whether those claim it.
    const source = [
      ...many((i) => card("nb", i)),
      ...many((i) => card("nb", i, { id: `twin${i}` })),
      ...many((i) => card("ex", i, { cardNumber: `E${i}` })),
    ];
    const plan = planNewParallelCards({
      existing: many((i) => card("ex", i, { cardNumber: `E${i}`, bscRef: `held${i}` })),
      source,
      fetched: { bsc: many((i) => row("nb", i)) },
      prefixes: {},
      nameTags,
    });
    expect(plan.born).toHaveLength(SIZE);
    expectInStep(5 * SIZE);
  });

  test("source rows nobody holds, against source cards with no ref", () => {
    const read = readParallelSourceList(
      [row("nb", 0), ...many((i) => row("mk", i, { ref: `u${i}`, cardNumber: `U${i}` }))],
      [card("nb", 0, { id: "held", ref: "nbr0" }), ...many((i) => card("nb", i))],
      nameTags,
    );
    expect(read.leftOut).toHaveLength(SIZE);
    expectInStep(2 * SIZE);
  });

  test("leftover rows against copies with no link", () => {
    const result = withholdLeftoverSeenOnACopy(
      { bsc: many((i) => row("mk", i, { cardNumber: `U${i}` })), sportlots: [] },
      many((i) => ({
        card: card("nb", i),
        cardNumber: String(i + 1),
        linked: { bsc: false, sportlots: false },
      })),
      nameTags,
    );
    expect(result.kept.bsc).toHaveLength(SIZE);
    expectInStep(2 * SIZE);
  });
});
