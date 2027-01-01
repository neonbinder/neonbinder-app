/**
 * NEO-752 — `planNewParallelCards`: which of a collected parallel's marketplace
 * cards are new. Pure; plain fixtures in the style of `parallelCardLink.test.ts`.
 */

import { describe, expect, test } from "vitest";
import type { FetchedParallelCard } from "./parallelCardLink";
import {
  heldAsPrinted,
  pairLeftoverAcrossSides,
  planNewParallelCards,
  type ExistingParallelCard,
  type NewParallelCardsInput,
} from "./parallelNewCards";
import { STARTING_NAME_TAGS } from "../../lib/cards/staff-code-tokens";

/** A card already on the parallel, named by who is on it. */
function onParallel(
  opts: Partial<ExistingParallelCard> & { id: string; who: string },
): ExistingParallelCard {
  const { who, ...rest } = opts;
  return {
    cardNumber: "1",
    cardName: who,
    namesOnCard: [who],
    isTeamCard: false,
    isVariation: false,
    ...rest,
  };
}

/** A source (insert) card. */
function sourceCard(opts: { id: string; who: string; cardNumber: string }) {
  return onParallel(opts);
}

function onMarketplace(
  opts: Partial<FetchedParallelCard> & { ref: string; who: string },
): FetchedParallelCard {
  const { who, ...rest } = opts;
  return { cardNumber: "1", cardName: who, players: [who], ...rest };
}

function plan(input: Partial<NewParallelCardsInput>) {
  return planNewParallelCards({
    existing: [],
    source: [],
    fetched: {},
    prefixes: {},
    // NEO-915: the staff codes in force are required input.
    nameTags: STARTING_NAME_TAGS,
    ...input,
  });
}

describe("planNewParallelCards — a card the parallel lacks", () => {
  test("Hutchinson 142 against an existing Hutchinson and player Y 142 is born", () => {
    const hutchinson = onParallel({
      id: "p1",
      who: "Aidan Hutchinson",
      cardNumber: "141",
      bscRef: "b-141",
    });
    const y = onParallel({ id: "p2", who: "Player Y", cardNumber: "142", bscRef: "b-y" });
    const fetched = {
      bsc: [
        onMarketplace({ ref: "b-141", who: "Aidan Hutchinson", cardNumber: "141" }),
        onMarketplace({ ref: "b-y", who: "Player Y", cardNumber: "142" }),
        onMarketplace({ ref: "b-142", who: "Aidan Hutchinson", cardNumber: "142" }),
      ],
    };
    const result = plan({ existing: [hutchinson, y], fetched });
    expect(result.born).toEqual([{ cardNumber: "142", bsc: fetched.bsc[2] }]);
    expect(result.copies).toEqual([]);
    expect(result.ties.bsc).toEqual([]);
    expect(result.alreadyHere.bsc).toEqual([fetched.bsc[0], fetched.bsc[1]]);
  });

  test("it is still born when the existing cards hold no ref and nothing matches", () => {
    const existing = [onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "141" })];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-142", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    const result = plan({ existing, fetched });
    expect(result.born).toHaveLength(1);
    expect(result.alreadyHere.bsc).toEqual([]);
  });

  test("a ref a parallel card already holds is not new", () => {
    const existing = [
      onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "142", slRef: "sl-1" }),
    ];
    const fetched = {
      sportlots: [onMarketplace({ ref: "sl-1", who: "Aidan Hutchinson", cardNumber: "9" })],
    };
    const result = plan({ existing, fetched });
    expect(result.alreadyHere.sportlots).toEqual(fetched.sportlots);
    expect(result.born).toEqual([]);
    expect(result.copies).toEqual([]);
    expect(result.ties.sportlots).toEqual([]);
  });

  test("an unlinked existing card with the same key is not new, and is left untouched", () => {
    const existing = [onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "142" })];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-142", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    const result = plan({ existing, fetched });
    expect(result.alreadyHere.bsc).toEqual(fetched.bsc);
    expect(result.born).toEqual([]);
    expect(result.copies).toEqual([]);
    expect(result.ties.bsc).toEqual([]);
  });

  test("a card saved with a staff code is the same card once the code is on the list (NEO-915)", () => {
    const existing = [onParallel({ id: "p1", who: "Pat Smith TRAINR", cardNumber: "142" })];
    const fetched = { bsc: [onMarketplace({ ref: "b-142", who: "Pat Smith", cardNumber: "142" })] };
    const added = plan({ existing, fetched, nameTags: new Set([...STARTING_NAME_TAGS, "TRAINR"]) });
    expect(added.alreadyHere.bsc).toEqual(fetched.bsc);
    expect(added.born).toEqual([]);
    // Not on the list: the saved name differs, so the fetched card is new.
    const notAdded = plan({ existing, fetched });
    expect(notAdded.born).toHaveLength(1);
  });

  test("two candidates for one unlinked card are a tie, never given to the first", () => {
    const existing = [onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "142" })];
    const fetched = {
      bsc: [
        onMarketplace({ ref: "b-a", who: "Aidan Hutchinson", cardNumber: "142" }),
        onMarketplace({ ref: "b-b", who: "Aidan Hutchinson", cardNumber: "142" }),
      ],
    };
    const result = plan({ existing, fetched });
    expect(result.ties.bsc).toEqual(fetched.bsc);
    expect(result.alreadyHere.bsc).toEqual([]);
    expect(result.born).toEqual([]);
    expect(result.copies).toEqual([]);
  });

  test("a card two unlinked cards both want is a tie", () => {
    const existing = [
      onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "142" }),
      onParallel({ id: "p2", who: "Aidan Hutchinson", cardNumber: "142" }),
    ];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-a", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    const result = plan({ existing, fetched });
    expect(result.ties.bsc).toEqual(fetched.bsc);
    expect(result.born).toEqual([]);
  });

  test("a side that was not asked contributes nothing", () => {
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    const result = plan({ fetched });
    expect(result.born).toEqual([{ cardNumber: "142", bsc: fetched.bsc[0] }]);
    expect(result.alreadyHere.sportlots).toEqual([]);
    expect(result.ties.sportlots).toEqual([]);
  });
});

describe("planNewParallelCards — a source card the parallel lacks", () => {
  test("a new card that pairs with a source card the parallel lacks is a copy", () => {
    const source = [sourceCard({ id: "s1", who: "Aidan Hutchinson", cardNumber: "142" })];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Aidan Hutchinson", cardNumber: "142" })],
      sportlots: [onMarketplace({ ref: "sl-1", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    const result = plan({ source, fetched });
    expect(result.copies).toEqual([
      { sourceCardId: "s1", bsc: fetched.bsc[0], sportlots: fetched.sportlots[0] },
    ]);
    expect(result.born).toEqual([]);
  });

  test("a source card whose key is already on the parallel is a tie, not a copy", () => {
    const existing = [
      onParallel({ id: "p1", who: "Player Y", cardNumber: "142", bscRef: "b-y" }),
    ];
    const source = [sourceCard({ id: "s1", who: "Player Y", cardNumber: "142" })];
    const fetched = {
      bsc: [
        onMarketplace({ ref: "b-y", who: "Player Y", cardNumber: "142" }),
        onMarketplace({ ref: "b-y2", who: "Player Y", cardNumber: "142" }),
      ],
    };
    const result = plan({ existing, source, fetched });
    expect(result.alreadyHere.bsc).toEqual([fetched.bsc[0]]);
    expect(result.ties.bsc).toEqual([fetched.bsc[1]]);
    expect(result.copies).toEqual([]);
    expect(result.born).toEqual([]);
  });

  // NEO-1107 — claimed by two and paired with neither: still a card of the
  // parallel, born as its own.
  test("two source cards that both claim a new card: it is born, copied from neither", () => {
    const source = [
      sourceCard({ id: "s1", who: "Aidan Hutchinson", cardNumber: "142" }),
      sourceCard({ id: "s2", who: "Aidan Hutchinson", cardNumber: "142" }),
    ];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    const result = plan({ source, fetched });
    expect(result.born).toEqual([{ cardNumber: "142", bsc: fetched.bsc[0] }]);
    expect(result.ties.bsc).toEqual([]);
    expect(result.copies).toEqual([]);
  });

  test("a contested card one claimant of which is already on the parallel stays a tie", () => {
    const existing = [onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "142" })];
    const source = [
      sourceCard({ id: "s1", who: "Aidan Hutchinson", cardNumber: "142" }),
      sourceCard({ id: "s2", who: "Aidan Hutchinson", cardNumber: "142" }),
    ];
    const fetched = {
      bsc: [
        onMarketplace({ ref: "b-1", who: "Aidan Hutchinson", cardNumber: "142" }),
        onMarketplace({ ref: "b-2", who: "Aidan Hutchinson", cardNumber: "142" }),
      ],
    };
    const result = plan({ existing, source, fetched });
    expect(result.ties.bsc).toEqual(fetched.bsc);
    expect(result.born).toEqual([]);
    expect(result.copies).toEqual([]);
  });

  test("a row the source left out is not born, unless the parallel's section lists it", () => {
    const row = onMarketplace({ ref: "b-9", who: "Player Out", cardNumber: "9" });
    const listed = onMarketplace({ ref: "src-9", who: "Player Out", cardNumber: "9" });
    const input = { fetched: { bsc: [row] }, sourceLeftOut: { bsc: [listed] } };
    const left = plan(input);
    expect(left.born).toEqual([]);
    expect(left.leftOut.bsc).toEqual([row]);
    const kept = plan({ ...input, listedBySection: new Set([row]) });
    expect(kept.born).toEqual([{ cardNumber: "9", bsc: row }]);
    expect(kept.leftOut.bsc).toEqual([]);
  });

  test("a copy numbered as the marketplace numbers the source card has no number of its own", () => {
    const source = [sourceCard({ id: "s1", who: "Player P", cardNumber: "38b" })];
    const asListed = onMarketplace({ ref: "src-1", who: "Player P", cardNumber: "38" });
    const fetched = { bsc: [onMarketplace({ ref: "b-1", who: "Player P", cardNumber: "38" })] };
    const result = plan({ source, fetched, sourceBySide: { bsc: [{ ...source[0], asListed }] } });
    expect(result.copies).toEqual([{ sourceCardId: "s1", bsc: fetched.bsc[0] }]);
  });

  test("38 and 250 never pair, to a source card or to an existing one", () => {
    const existing = [onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "38" })];
    const source = [sourceCard({ id: "s1", who: "Aidan Hutchinson", cardNumber: "38" })];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Aidan Hutchinson", cardNumber: "250" })],
    };
    const result = plan({ existing, source, fetched });
    expect(result.alreadyHere.bsc).toEqual([]);
    expect(result.copies).toEqual([]);
    expect(result.born).toEqual([{ cardNumber: "250", bsc: fetched.bsc[0] }]);
  });

  test("a number that differs from the source's only in the prefix pairs, and hands back the number it paired by", () => {
    const source = [sourceCard({ id: "s1", who: "Player P", cardNumber: "89B-1" })];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Player P", cardNumber: "89M-1" })],
    };
    const result = plan({ source, fetched });
    expect(result.copies).toEqual([
      { sourceCardId: "s1", bsc: fetched.bsc[0], prefixNumber: "89M-1" },
    ]);
    expect(result.born).toEqual([]);
  });

  test("a prefix-only difference also pairs with an unlinked card already on the parallel", () => {
    const existing = [onParallel({ id: "p1", who: "Player P", cardNumber: "89B-1" })];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Player P", cardNumber: "89M-1" })],
    };
    const result = plan({ existing, fetched });
    expect(result.alreadyHere.bsc).toEqual(fetched.bsc);
    expect(result.born).toEqual([]);
  });
});

describe("planNewParallelCards — a number ending (NEO-917)", () => {
  test("a source card whose number the marketplace extends with letters is a copy under the marketplace's number", () => {
    const source = [sourceCard({ id: "s1", who: "Player P", cardNumber: "SSSb1-AB" })];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Player P", cardNumber: "SSSb1-ABA" })],
    };
    const result = plan({ source, fetched });
    expect(result.copies).toEqual([
      { sourceCardId: "s1", bsc: fetched.bsc[0], prefixNumber: "SSSb1-ABA" },
    ]);
    expect(result.born).toEqual([]);
  });

  test("an extended number of a different player is born, not paired", () => {
    const source = [sourceCard({ id: "s1", who: "Player P", cardNumber: "SSSb1-PM" })];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Player Q", cardNumber: "SSSb1-PMA" })],
    };
    const result = plan({ source, fetched });
    expect(result.copies).toEqual([]);
    expect(result.born).toEqual([{ cardNumber: "SSSb1-PMA", bsc: fetched.bsc[0] }]);
  });

  test("two candidates for one source card are a tie, not new cards", () => {
    const source = [sourceCard({ id: "s1", who: "Player P", cardNumber: "SSSb1-AB" })];
    const fetched = {
      bsc: [
        onMarketplace({ ref: "b-a", who: "Player P", cardNumber: "SSSb1-ABA" }),
        onMarketplace({ ref: "b-x", who: "Player P", cardNumber: "SSSb1-ABX" }),
      ],
    };
    const result = plan({ source, fetched });
    expect(result.copies).toEqual([]);
    expect(result.born).toEqual([]);
    expect(result.ties.bsc).toEqual(fetched.bsc);
  });
});

describe("planNewParallelCards — a source card already on the parallel takes no ending (NEO-917)", () => {
  test("the parallel holds S-AB Trout linked and the marketplace also lists S-ABA Trout: S-ABA is born", () => {
    const existing = [
      onParallel({ id: "p1", who: "Mike Trout", cardNumber: "S-AB", bscRef: "b-ab" }),
    ];
    const source = [sourceCard({ id: "s1", who: "Mike Trout", cardNumber: "S-AB" })];
    const fetched = {
      bsc: [
        onMarketplace({ ref: "b-ab", who: "Mike Trout", cardNumber: "S-AB" }),
        onMarketplace({ ref: "b-aba", who: "Mike Trout", cardNumber: "S-ABA" }),
      ],
    };
    const result = plan({ existing, source, fetched });
    expect(result.ties.bsc).toEqual([]);
    expect(result.copies).toEqual([]);
    expect(result.born).toEqual([{ cardNumber: "S-ABA", bsc: fetched.bsc[1] }]);
  });

  test("a source card NOT on the parallel still takes the ending: S-ABA is its copy", () => {
    const source = [sourceCard({ id: "s1", who: "Mike Trout", cardNumber: "S-AB" })];
    const fetched = { bsc: [onMarketplace({ ref: "b-aba", who: "Mike Trout", cardNumber: "S-ABA" })] };
    const result = plan({ source, fetched });
    expect(result.copies).toEqual([{ sourceCardId: "s1", bsc: fetched.bsc[0], prefixNumber: "S-ABA" }]);
    expect(result.born).toEqual([]);
  });
});

describe("pairLeftoverAcrossSides (NEO-917, step 4 shared with the rebuild)", () => {
  test("is the plan's own step 4: an exactly-one pair is one card, the rest stay one-sided", () => {
    const bsc = [
      onMarketplace({ ref: "b-1", who: "Player P", cardNumber: "10" }),
      onMarketplace({ ref: "b-2", who: "Player Q", cardNumber: "11" }),
    ];
    const sportlots = [onMarketplace({ ref: "s-1", who: "Player P", cardNumber: "10" })];
    const { born, ties } = pairLeftoverAcrossSides({ bsc, sportlots }, undefined, STARTING_NAME_TAGS);
    expect(born).toEqual([
      { cardNumber: "10", bsc: bsc[0], sportlots: sportlots[0] },
      { cardNumber: "11", bsc: bsc[1] },
    ]);
    expect(ties).toEqual({ bsc: [], sportlots: [] });
  });

  test("a rival across sides is a tie on both, never given to the first", () => {
    const bsc = [onMarketplace({ ref: "b-1", who: "Player P", cardNumber: "10" })];
    const sportlots = [
      onMarketplace({ ref: "s-1", who: "Player P", cardNumber: "10" }),
      onMarketplace({ ref: "s-2", who: "Player P", cardNumber: "10" }),
    ];
    const { born, ties } = pairLeftoverAcrossSides({ bsc, sportlots }, undefined, STARTING_NAME_TAGS);
    expect(born).toEqual([]);
    expect(ties.bsc).toEqual(bsc);
    expect(ties.sportlots).toEqual(sportlots);
  });
});

describe("planNewParallelCards — across sides", () => {
  test("an exactly-one pair across sides is one card holding both links", () => {
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Aidan Hutchinson", cardNumber: "142" })],
      sportlots: [onMarketplace({ ref: "sl-1", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    const result = plan({ fetched });
    expect(result.born).toEqual([
      { cardNumber: "142", bsc: fetched.bsc[0], sportlots: fetched.sportlots[0] },
    ]);
    expect(result.ties).toEqual({ bsc: [], sportlots: [] });
  });

  test("a rival on the other side is a tie on both sides, never given to the first", () => {
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Aidan Hutchinson", cardNumber: "142" })],
      sportlots: [
        onMarketplace({ ref: "sl-1", who: "Aidan Hutchinson", cardNumber: "142" }),
        onMarketplace({ ref: "sl-2", who: "Aidan Hutchinson", cardNumber: "142" }),
      ],
    };
    const result = plan({ fetched });
    expect(result.born).toEqual([]);
    expect(result.ties.bsc).toEqual(fetched.bsc);
    expect(result.ties.sportlots).toEqual(fetched.sportlots);
  });

  test("cards with nothing to pair stay one-sided", () => {
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Aidan Hutchinson", cardNumber: "142" })],
      sportlots: [onMarketplace({ ref: "sl-1", who: "Player Y", cardNumber: "7" })],
    };
    const result = plan({ fetched });
    expect(result.born).toEqual([
      { cardNumber: "142", bsc: fetched.bsc[0] },
      { cardNumber: "7", sportlots: fetched.sportlots[0] },
    ]);
  });

  test("a born number is the marketplace's as given, the lettered one across sides (the commit's, never prefix-stripped)", () => {
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Aidan Hutchinson", cardNumber: " CH-142 " })],
      sportlots: [onMarketplace({ ref: "sl-1", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    const result = plan({ fetched, prefixes: { parallel: "CH-" } });
    expect(result.born).toEqual([
      { cardNumber: "CH-142", bsc: fetched.bsc[0], sportlots: fetched.sportlots[0] },
    ]);
  });

  test("a born number from one side is that side's, trimmed, prefix kept", () => {
    const fetched = {
      sportlots: [onMarketplace({ ref: "sl-1", who: "Aidan Hutchinson", cardNumber: " CH-142" })],
    };
    const result = plan({ fetched, prefixes: { parallel: "CH-" } });
    expect(result.born).toEqual([{ cardNumber: "CH-142", sportlots: fetched.sportlots[0] }]);
  });

  test("both sides paired a copy by prefix: the prefix number is the one NB prefers", () => {
    const source = [sourceCard({ id: "s1", who: "Player P", cardNumber: "89B-1" })];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Player P", cardNumber: "89M-1" })],
      sportlots: [onMarketplace({ ref: "sl-1", who: "Player P", cardNumber: "89M-1" })],
    };
    expect(plan({ source, fetched }).copies).toEqual([
      {
        sourceCardId: "s1",
        bsc: fetched.bsc[0],
        sportlots: fetched.sportlots[0],
        prefixNumber: "89M-1",
      },
    ]);
  });

  test("a source copy on one side and a source copy on the other are one copy", () => {
    const source = [sourceCard({ id: "s1", who: "Aidan Hutchinson", cardNumber: "142" })];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-1", who: "Aidan Hutchinson", cardNumber: "142" })],
      sportlots: [onMarketplace({ ref: "sl-1", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    expect(plan({ source, fetched }).copies).toHaveLength(1);
  });
});

describe("planNewParallelCards — attach (NEO-779, step 2's pairs)", () => {
  test("a card pairing exactly once with a card holding no ref on that side is attached", () => {
    const existing = [onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "142" })];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-142", who: "Aidan Hutchinson", cardNumber: "142" })],
      sportlots: [onMarketplace({ ref: "sl-142", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    const result = plan({ existing, fetched });
    expect(result.attach).toEqual([
      { cardId: "p1", side: "bsc", card: fetched.bsc[0] },
      { cardId: "p1", side: "sportlots", card: fetched.sportlots[0] },
    ]);
    expect(result.born).toEqual([]);
    expect(result.copies).toEqual([]);
  });

  test("only the side the card holds no ref on is attached", () => {
    const existing = [
      onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "142", slRef: "sl-142" }),
    ];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-142", who: "Aidan Hutchinson", cardNumber: "142" })],
      sportlots: [onMarketplace({ ref: "sl-142", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    const result = plan({ existing, fetched });
    expect(result.attach).toEqual([{ cardId: "p1", side: "bsc", card: fetched.bsc[0] }]);
  });

  test("a ref the card holds is never replaced: a different listing for it attaches nowhere", () => {
    const existing = [
      onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "142", bscRef: "b-old" }),
    ];
    const fetched = {
      bsc: [onMarketplace({ ref: "b-new", who: "Aidan Hutchinson", cardNumber: "142" })],
    };
    expect(plan({ existing, fetched }).attach).toEqual([]);
  });

  test("a tie attaches nothing, either way round", () => {
    const two = [
      onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "142" }),
      onParallel({ id: "p2", who: "Aidan Hutchinson", cardNumber: "142" }),
    ];
    const one = [onMarketplace({ ref: "b-a", who: "Aidan Hutchinson", cardNumber: "142" })];
    expect(plan({ existing: two, fetched: { bsc: one } }).attach).toEqual([]);

    const single = [onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "142" })];
    const rivals = [
      onMarketplace({ ref: "b-a", who: "Aidan Hutchinson", cardNumber: "142" }),
      onMarketplace({ ref: "b-b", who: "Aidan Hutchinson", cardNumber: "142" }),
    ];
    expect(plan({ existing: single, fetched: { bsc: rivals } }).attach).toEqual([]);
  });

  test("a ref a parallel card already holds, and a card nothing claims, attach nothing", () => {
    const existing = [
      onParallel({ id: "p1", who: "Aidan Hutchinson", cardNumber: "142", bscRef: "b-142" }),
    ];
    const fetched = {
      bsc: [
        onMarketplace({ ref: "b-142", who: "Aidan Hutchinson", cardNumber: "142" }),
        onMarketplace({ ref: "b-9", who: "Someone Else", cardNumber: "9" }),
      ],
    };
    const result = plan({ existing, fetched });
    expect(result.attach).toEqual([]);
    expect(result.born).toHaveLength(1);
  });
});

describe("planNewParallelCards — a partial list is never matched by name alone (NEO-1107)", () => {
  test("a new HL-9 is born, never put on the parallel's unlinked 22", () => {
    const linked = onParallel({ id: "p1", who: "Player A", cardNumber: "TT-A", bscRef: "b-a" });
    const unlinked = onParallel({ id: "p2", who: "Player A", cardNumber: "22" });
    const source = [
      sourceCard({ id: "s1", who: "Player A", cardNumber: "TT-A" }),
      sourceCard({ id: "s2", who: "Player A", cardNumber: "22" }),
    ];
    const fetched = {
      bsc: [
        onMarketplace({ ref: "b-a", who: "Player A", cardNumber: "TT-A" }),
        onMarketplace({ ref: "b-hl", who: "Player A", cardNumber: "HL-9" }),
      ],
    };
    const result = plan({ existing: [linked, unlinked], source, fetched });
    expect(result.attach).toEqual([]);
    expect(result.born).toEqual([{ cardNumber: "HL-9", bsc: fetched.bsc[1] }]);
  });

  test("a new TT-MT beside the parallel's 22 is built, not a tie", () => {
    const existing = [onParallel({ id: "p1", who: "Player A", cardNumber: "22", bscRef: "b-22" })];
    const source = [sourceCard({ id: "s1", who: "Player A", cardNumber: "22" })];
    const fetched = {
      bsc: [
        onMarketplace({ ref: "b-22", who: "Player A", cardNumber: "22" }),
        onMarketplace({ ref: "b-tt", who: "Player A", cardNumber: "TT-MT" }),
      ],
    };
    const result = plan({ existing, source, fetched });
    expect(result.ties.bsc).toEqual([]);
    expect(result.born).toEqual([{ cardNumber: "TT-MT", bsc: fetched.bsc[1] }]);
  });

  test("cross-side leftovers of two number kinds are two cards", () => {
    const bsc = [onMarketplace({ ref: "b", who: "Player A", cardNumber: "DOM-AB" })];
    const sportlots = [onMarketplace({ ref: "s", who: "Player A", cardNumber: "22" })];
    const { born } = pairLeftoverAcrossSides({ bsc, sportlots }, undefined, STARTING_NAME_TAGS);
    expect(born).toEqual([
      { cardNumber: "DOM-AB", bsc: bsc[0] },
      { cardNumber: "22", sportlots: sportlots[0] },
    ]);
  });
});

describe("planNewParallelCards — variation names across sources (NEO-1107)", () => {
  const photo = { isVariation: true, cardVariation: "Photo Variation" };
  const image = { isVariation: true, cardVariation: "Image Variation" };

  test("the parallel's own unlinked 38b takes BSC's differently named 38b", () => {
    const existing = [onParallel({ id: "p1", who: "Player A", cardNumber: "38b", ...photo })];
    const fetched = { bsc: [onMarketplace({ ref: "b", who: "Player A", cardNumber: "38b", ...image })] };
    const result = plan({ existing, fetched });
    expect(result.alreadyHere.bsc).toEqual(fetched.bsc);
    expect(result.born).toEqual([]);
    expect(result.ties.bsc).toEqual([]);
  });

  test("a source card with no ref on the side takes a differently named row", () => {
    const source = [onParallel({ id: "s1", who: "Player A", cardNumber: "38b", ...photo })];
    const fetched = { bsc: [onMarketplace({ ref: "b", who: "Player A", cardNumber: "38b", ...image })] };
    const result = plan({ source, fetched });
    expect(result.copies).toEqual([{ sourceCardId: "s1", bsc: fetched.bsc[0] }]);
    expect(result.born).toEqual([]);
  });

  test("a source card holding a ref on the side does not", () => {
    const source = [onParallel({ id: "s1", who: "Player A", cardNumber: "38b", ...photo })];
    const fetched = { bsc: [onMarketplace({ ref: "b", who: "Player A", cardNumber: "38b", ...image })] };
    const result = plan({ source, fetched, sourceRefs: { bsc: new Set(["s1"]) } });
    expect(result.copies).toEqual([]);
  });

  test("BSC's and SportLots' differently named 38b are one card with both links", () => {
    const bsc = [onMarketplace({ ref: "b", who: "Player A", cardNumber: "38b", ...photo })];
    const sportlots = [onMarketplace({ ref: "s", who: "Player A", cardNumber: "38b", ...image })];
    const { born } = pairLeftoverAcrossSides({ bsc, sportlots }, undefined, STARTING_NAME_TAGS);
    expect(born).toEqual([{ cardNumber: "38b", bsc: bsc[0], sportlots: sportlots[0] }]);
  });
});

describe("heldAsPrinted — a lettered card reads as its source printed it (NEO-1107)", () => {
  const card = (cardNumber: string, extra: Record<string, unknown> = {}) => ({
    ...onParallel({ id: "p1", who: "Aaron Able", cardNumber, isVariation: true }),
    ...extra,
  });
  const parent = (cardNumber: string) =>
    onParallel({ id: `s-${cardNumber}`, who: "Aaron Able", cardNumber });
  const read = (
    held: ReturnType<typeof card>,
    parents = [parent("401")],
    prefixes: { source?: string; parallel?: string } = {},
  ) => heldAsPrinted([held], parents, prefixes)[0].cardNumber;

  test.each<[string, Record<string, string>, string]>([
    ["401b", { bsc: "401" }, "401"],
    ["401b", { sportlots: "401" }, "401"],
    ["401b", { checklist: "401" }, "401"],
    ["BCP-12b", { bsc: "BCP-12" }, "BCP-12"],
    ["US12b", { checklist: "US12" }, "US12"],
    ["T88-12b", { sportlots: "T88-12" }, "T88-12"],
    // The marketplaces' number NB prefers, before the checklist's.
    ["401c", { bsc: "401", sportlots: "401", checklist: "401c" }, "401"],
    ["CH-401b", { bsc: "401", sportlots: "CH-401", checklist: "CH-401" }, "CH-401"],
  ])("%s holding %o reads as %s", (stored, sourceNumbers, expected) => {
    expect(read(card(stored, { sourceNumbers }))).toBe(expected);
  });

  test("the stored number does not change", () => {
    const held = card("401b", { sourceNumbers: { bsc: "401" } });
    read(held);
    expect(held.cardNumber).toBe("401b");
  });

  test.each<[string, ReturnType<typeof card>, ReturnType<typeof parent>[]]>([
    ["holds no source numbers", card("401b"), [parent("401")]],
    [
      "is not a variation",
      card("401b", { isVariation: false, sourceNumbers: { bsc: "401" } }),
      [parent("401")],
    ],
    [
      "is on a number the parent has",
      card("401b", { sourceNumbers: { bsc: "401" } }),
      [parent("401"), parent("401b")],
    ],
    [
      "is no printed number plus letters",
      card("402b", { sourceNumbers: { bsc: "401", sportlots: "402b" } }),
      [parent("401")],
    ],
    ["adds more than letters", card("4012", { sourceNumbers: { bsc: "401" } }), [parent("401")]],
  ])("a card that %s reads as stored", (_name, held, parents) => {
    expect(read(held, parents)).toBe(held.cardNumber);
  });

  test("the parent's number is matched with each side's set prefix off", () => {
    const held = card("PAR-401b", { sourceNumbers: { bsc: "PAR-401" } });
    const prefixes = { source: "SRC-", parallel: "PAR-" };
    expect(read(held, [parent("SRC-401")], prefixes)).toBe("PAR-401");
    expect(read(held, [parent("SRC-401b")], prefixes)).toBe("PAR-401b");
  });

  test("a row of the printed number pairs with the card, and its letter is its own card's", () => {
    const row = (ref: string, cardNumber: string) =>
      onMarketplace({
        ref,
        who: "Aaron Able",
        cardNumber,
        isVariation: true,
        cardVariation: "Image Variation",
      });
    const held = card("401b", {
      cardVariation: "Image Variation",
      sourceNumbers: { bsc: "401" },
    });
    const fetched = { sportlots: [row("o-i", "401"), row("o-b", "401b")] };

    const result = plan({
      existing: heldAsPrinted([held], [parent("401")], {}),
      source: [parent("401")],
      fetched,
    });

    expect(result.attach).toEqual([{ cardId: "p1", side: "sportlots", card: fetched.sportlots[0] }]);
    expect(result.born).toEqual([{ cardNumber: "401b", sportlots: fetched.sportlots[1] }]);
    expect(result.ties.sportlots).toEqual([]);
  });
});
