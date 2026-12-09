/**
 * NEO-765 — a box sorted by set: the walking order with dividers, and the
 * "Split evenly" dealing into rows. Pure logic, named `.test.tsx` so the
 * `app/` project collects it (no glob collects a `.test.ts` under `app/`).
 */
import { describe, expect, it } from "vitest";
import type { Card, Copy, VariantKind } from "../data/types";
import { flowRows, setFlow, type FlowTile } from "./setFlow";
import type { CardsById } from "./model";

function card(opts: {
  setId?: string;
  setName?: string;
  sport?: string;
  year?: number;
  number?: string;
  kind?: VariantKind;
  name?: string;
  insertName?: string;
  player?: string;
}): Card {
  const kind = opts.kind ?? "base";
  const year = opts.year ?? 2026;
  const setId = opts.setId ?? "s1";
  const variantId = `${setId}|${kind}|${opts.insertName ?? ""}|${opts.name ?? ""}`;
  return {
    id: `${variantId}|${opts.number ?? "1"}`,
    set: {
      id: setId,
      name: opts.setName ?? "Topps",
      season: String(year),
      year,
      brand: { id: "b", name: "Topps" },
      sport: { id: (opts.sport ?? "Baseball").toLowerCase(), name: opts.sport ?? "Baseball" },
    },
    variant: {
      id: variantId,
      kind,
      name: kind === "base" ? null : (opts.name ?? null),
      insertName: opts.insertName ?? null,
      printRun: null,
      order: 0,
      path: { typeId: "t", variantId: null, subVariantId: null },
      finish: { kind: "standard" },
    },
    cardNumber: opts.number ?? "1",
    players: [{ id: "p", name: opts.player ?? "Player" }],
    teams: [],
    printRun: null,
    unnumberedPrintRun: null,
    features: [],
    cardVariation: null,
    isVariation: false,
    sortOrder: 0,
    finish: { kind: "standard" },
  } as Card;
}

let n = 0;
function copyOf(c: Card, quantity = 1): Copy {
  n += 1;
  return { id: `c${n}`, cardId: c.id, homeId: "box", homeKind: "box", upForTrade: false, quantity } as Copy;
}

const byId = (cards: Card[]): CardsById => new Map(cards.map((c) => [c.id, c]));

/** A readable line per tile: the divider's label, or the card's number. */
function trace(copies: Copy[], cards: Card[]): string[] {
  const map = byId(cards);
  return setFlow(copies, map).map((t) => (t.kind === "divider" ? t.label : (map.get(t.copy.cardId)?.cardNumber ?? "?")));
}

describe("setFlow: Jason's sequence", () => {
  const ins = (insertName: string, name?: string) =>
    name ? card({ kind: "parallel", insertName, name, number: "1" }) : card({ kind: "insert", name: insertName, number: "1" });
  const cards = [
    card({}),
    ins("All Pro"),
    ins("All Pro", "Black"),
    ins("All Pro", "Holo"),
    ins("NAP"),
    ins("NAP", "Holo"),
    ins("NAP", "Silver"),
    ins("The Expansion"),
    ins("The Expansion", "Black"),
    ins("The Expansion", "Holo"),
    ins("The Expansion", "Orange"),
  ];

  it("walks Base / All Pro / All Pro Black / ... / The Expansion Orange, whatever order the copies arrive in", () => {
    const tiles = setFlow([...cards].reverse().map((c) => copyOf(c)), byId(cards));
    const dividers = tiles.filter((t): t is Extract<FlowTile, { kind: "divider" }> => t.kind === "divider").map((t) => t.text);
    expect(dividers).toEqual(["2026 Topps", "All Pro", "All Pro Black", "All Pro Holo", "NAP", "NAP Holo", "NAP Silver", "The Expansion", "The Expansion Black", "The Expansion Holo", "The Expansion Orange"]);
  });

  it("puts a base parallel between Base and the first insert", () => {
    const base = card({ number: "1" });
    const gold = card({ kind: "parallel", name: "Gold" });
    const insert = card({ kind: "insert", name: "Aardvark" });
    expect(trace([copyOf(insert), copyOf(gold), copyOf(base)], [base, gold, insert])).toEqual([
      "Set divider: 2026 Topps",
      "1",
      "Parallel divider: Gold",
      "1",
      "Insert divider: Aardvark",
      "1",
    ]);
  });

  it("files an insert parallel where its insert would sit when the insert has no copies", () => {
    const nap = card({ kind: "parallel", name: "Holo", insertName: "NAP" });
    const allPro = card({ kind: "insert", name: "All Pro" });
    const zed = card({ kind: "insert", name: "Zed" });
    expect(trace([copyOf(zed), copyOf(nap), copyOf(allPro)], [nap, allPro, zed]).filter((l) => l.includes("divider"))).toEqual([
      "Set divider: 2026 Topps",
      "Insert divider: All Pro",
      "Insert parallel divider: NAP Holo",
      "Insert divider: Zed",
    ]);
  });
});

describe("setFlow: sets", () => {
  it("orders sets by sport, then year newest first, then set name naturally", () => {
    const cards = [
      card({ setId: "f", sport: "Football", setName: "Prizm" }),
      card({ setId: "old", year: 2024, setName: "Topps" }),
      card({ setId: "t10", setName: "Topps 10" }),
      card({ setId: "t2", setName: "Topps 2" }),
      card({ setId: "b", setName: "Bowman" }),
    ];
    const tiles = setFlow(cards.map((c) => copyOf(c)), byId(cards));
    expect(tiles.filter((t) => t.kind === "divider").map((t) => (t as { key: string }).key)).toEqual(["set:b", "set:t2", "set:t10", "set:old", "set:f"]);
  });

  it("shows the set divider (the set's title, in the Base colour) even when the set has no base cards", () => {
    const insert = card({ kind: "insert", name: "Flyers" });
    const [first] = setFlow([copyOf(insert)], byId([insert]));
    expect(first).toMatchObject({ kind: "divider", role: "base", text: "2026 Topps", label: "Set divider: 2026 Topps", key: "set:s1" });
  });

  it("starts a new set divider on every set change and not between cards of one set", () => {
    const a = card({ setId: "a", setName: "A", number: "1" });
    const a2 = card({ setId: "a", setName: "A", number: "2" });
    const b = card({ setId: "b", setName: "B", number: "1" });
    expect(trace([copyOf(b), copyOf(a2), copyOf(a)], [a, a2, b])).toEqual(["Set divider: 2026 A", "1", "2", "Set divider: 2026 B", "1"]);
  });
});

describe("setFlow: cards inside a variant", () => {
  it("puts base cards in natural number order, BC-2 before BC-12, with no variant divider for Base", () => {
    const cards = ["BC-12", "BC-2", "BC-1"].map((number) => card({ number }));
    expect(trace(cards.map((c) => copyOf(c)), cards)).toEqual(["Set divider: 2026 Topps", "BC-1", "BC-2", "BC-12"]);
  });

  it("shows a variant divider only for a variant that has cards, once for all its cards", () => {
    const g1 = card({ kind: "parallel", name: "Gold", number: "2" });
    const g2 = card({ kind: "parallel", name: "Gold", number: "10" });
    expect(trace([copyOf(g2), copyOf(g1)], [g1, g2])).toEqual(["Set divider: 2026 Topps", "Parallel divider: Gold", "2", "10"]);
  });

  it("labels the dividers by role and carries the role", () => {
    const parallel = card({ kind: "parallel", name: "Gold" });
    const insert = card({ kind: "insert", name: "Flyers" });
    const ip = card({ kind: "parallel", name: "Gold", insertName: "Flyers" });
    const tiles = setFlow([copyOf(ip), copyOf(insert), copyOf(parallel)], byId([parallel, insert, ip]));
    const variants = tiles.filter((t) => t.kind === "divider").slice(1) as Extract<FlowTile, { kind: "divider" }>[];
    expect(variants.map((t) => [t.role, t.text, t.label])).toEqual([
      ["parallel", "Gold", "Parallel divider: Gold"],
      ["insert", "Flyers", "Insert divider: Flyers"],
      ["insertParallel", "Flyers Gold", "Insert parallel divider: Flyers Gold"],
    ]);
  });

  it("keeps two copies of one card together and breaks a card-number tie by player", () => {
    const x = card({ number: "5", player: "Zed" });
    const y = { ...card({ number: "5", player: "Abe" }), id: "other" };
    const flow = setFlow([copyOf(x), copyOf(y), copyOf(x)], byId([x, y]));
    const ids = flow.filter((t) => t.kind === "copy").map((t) => (t as { copy: Copy }).copy.cardId);
    expect(ids).toEqual(["other", x.id, x.id]);
  });
});

describe("setFlow: unloaded cards", () => {
  it("skips a copy whose card is not loaded, and adds no divider for it", () => {
    const loaded = card({ number: "1" });
    const ghost = card({ setId: "ghost", number: "1" });
    expect(trace([copyOf(ghost), copyOf(loaded)], [loaded])).toEqual(["Set divider: 2026 Topps", "1"]);
    expect(setFlow([copyOf(ghost)], byId([]))).toEqual([]);
  });
});

describe("flowRows: Split evenly", () => {
  const copyTile = (quantity = 1): FlowTile => ({ kind: "copy", copy: copyOf(card({}), quantity) });
  const divider = (): FlowTile => ({ kind: "divider", key: "d", role: "base", text: "t", label: "l" });
  const sizes = (rows: FlowTile[][]) => rows.map((r) => r.length);

  it("deals perRow = ceil(units / 5) units to each row, the last row taking the rest", () => {
    const rows = flowRows(Array.from({ length: 11 }, () => copyTile()));
    // ceil(11 / 5) = 3
    expect(sizes(rows)).toEqual([3, 3, 3, 2, 0]);
  });

  it("counts a divider as one unit and a stack as its quantity", () => {
    // 1 + 4 + 1 + 4 = 10 units, perRow 2: a divider and its 4-stack fill a row past 2 units.
    const rows = flowRows([divider(), copyTile(4), divider(), copyTile(4)]);
    expect(sizes(rows)).toEqual([2, 2, 0, 0, 0]);
  });

  it("never splits a stack, even one bigger than a row", () => {
    const big = copyTile(20);
    const rows = flowRows([copyTile(), big, copyTile()]);
    expect(rows.flat()).toContain(big);
    expect(rows.filter((r) => r.includes(big))).toHaveLength(1);
  });

  it("gives a small box one tile per row and leaves the rest empty, always 5 rows", () => {
    const rows = flowRows([copyTile(), copyTile(), copyTile()]);
    expect(rows).toHaveLength(5);
    expect(sizes(rows)).toEqual([1, 1, 1, 0, 0]);
  });

  it("keeps a divider with the card it heads, even at a row boundary", () => {
    // 4 stacks + 1 divider = 5 units over 2 rows, perRow 3. Dealt tile by tile the
    // divider would end row 1 (3 units held) with its card on row 2.
    const [a, b, head, c] = [copyTile(), copyTile(), copyTile(), copyTile()];
    const div = divider();
    const rows = flowRows([a, b, div, head, c], 2);
    expect(rows).toEqual([[a, b, div, head], [c]]);
  });

  it("deals a run of dividers together with the first card after it", () => {
    const [a, head, x] = [copyTile(), copyTile(), copyTile()];
    const [d1, d2] = [divider(), divider()];
    // 5 units over 2 rows, perRow 3: a, d1, d2 would fill row 1 and strand head.
    expect(flowRows([a, d1, d2, head, x], 2)).toEqual([[a, d1, d2, head], [x]]);
  });

  it("returns 5 empty rows for no tiles", () => {
    expect(flowRows([])).toEqual([[], [], [], [], []]);
  });

  it("keeps every tile in order across the rows", () => {
    const tiles = Array.from({ length: 13 }, () => copyTile());
    expect(flowRows(tiles).flat()).toEqual(tiles);
  });

  it("deals into the number of rows asked for", () => {
    const rows = flowRows(Array.from({ length: 6 }, () => copyTile()), 2);
    expect(sizes(rows)).toEqual([3, 3]);
  });
});
