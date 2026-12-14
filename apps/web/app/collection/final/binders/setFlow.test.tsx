/**
 * NEO-765 — a box sorted by set: the walking order with dividers, and the
 * dealing into rows, a divider's section kept whole. Pure logic, named `.test.tsx` so the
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
  displayName?: string;
  insertDisplayName?: string;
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
      displayName: opts.displayName ?? null,
      insertDisplayName: opts.insertDisplayName ?? null,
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

describe("setFlow: Display Names (NEO-816)", () => {
  it("shows a Display Name on the divider, and files the section by the full name", () => {
    const zulu = card({ kind: "insert", name: "Alpha", displayName: "Zulu" });
    const bravo = card({ kind: "insert", name: "Bravo", displayName: "Alpha" });
    const gold = card({ kind: "parallel", name: "Gold Refractor", displayName: "Gold", insertName: "Alpha", insertDisplayName: "Zulu" });
    const withNames = trace([copyOf(bravo), copyOf(gold), copyOf(zulu)], [zulu, bravo, gold]).filter((l) => l.includes("divider"));
    expect(withNames).toEqual(["Set divider: 2026 Topps", "Insert divider: Zulu", "Insert parallel divider: Zulu Gold", "Insert divider: Alpha"]);
    // Same order as the full names alone (Alpha, Alpha Gold Refractor, Bravo).
    const plain = [card({ kind: "insert", name: "Alpha" }), card({ kind: "insert", name: "Bravo" }), card({ kind: "parallel", name: "Gold Refractor", insertName: "Alpha" })];
    expect(trace(plain.map((c) => copyOf(c)), plain).filter((l) => l.includes("divider"))).toEqual([
      "Set divider: 2026 Topps",
      "Insert divider: Alpha",
      "Insert parallel divider: Alpha Gold Refractor",
      "Insert divider: Bravo",
    ]);
  });

  it("does not repeat the insert on a parallel divider that already says it", () => {
    const anime = card({ kind: "insert", name: "Anime" });
    const kanji = card({ kind: "parallel", name: "Anime Kanji", insertName: "Anime" });
    expect(trace([copyOf(anime), copyOf(kanji)], [anime, kanji]).filter((l) => l.includes("divider"))).toEqual([
      "Set divider: 2026 Topps",
      "Insert divider: Anime",
      "Insert parallel divider: Anime Kanji",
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

describe("flowRows: sections stay whole, balance within that", () => {
  const copyTile = (quantity = 1): FlowTile => ({ kind: "copy", copy: copyOf(card({}), quantity) });
  const divider = (): FlowTile => ({ kind: "divider", key: "d", role: "base", text: "t", label: "l" });
  /** A section: its divider then `n` single-copy tiles. */
  const section = (n: number): FlowTile[] => [divider(), ...Array.from({ length: n }, () => copyTile())];
  const units = (rows: FlowTile[][]) => rows.map((r) => r.reduce((sum, t) => sum + (t.kind === "divider" ? 1 : t.copy.quantity), 0));

  it("never splits a section across rows, a divider and all its cards share one", () => {
    // Even units would cut the first section (6 units) in two; it stays whole.
    const [a, b, c] = [section(5), section(1), section(1)];
    const rows = flowRows([...a, ...b, ...c], 2);
    expect(rows).toEqual([a, [...b, ...c]]);
  });

  it("keeps a run of dividers with the cards after it as one section", () => {
    const [d1, d2, head, x] = [divider(), divider(), copyTile(), copyTile()];
    const a = copyTile();
    expect(flowRows([a, d1, d2, head, x], 2)).toEqual([[a], [d1, d2, head, x]]);
  });

  it("stands dividers with no cards after them as a section of their own", () => {
    const [a, d1, d2] = [copyTile(), divider(), divider()];
    expect(flowRows([a, d1, d2], 2)).toEqual([[a], [d1, d2]]);
  });

  it("leans towards balance: the largest row is as small as the sections allow", () => {
    // Units 3, 3, 3, 3 over 3 rows: any split has a 6-unit row, and 6 is the least.
    const rows = flowRows([...section(2), ...section(2), ...section(2), ...section(2)], 3);
    expect(Math.max(...units(rows))).toBe(6);
    // Units 4, 2, 2, 4 over 2 rows: 6 / 6 beats 4 / 8 and 8 / 4.
    const balanced = flowRows([...section(3), ...section(1), ...section(1), ...section(3)], 2);
    expect(units(balanced)).toEqual([6, 6]);
  });

  it("breaks a tie on the largest row toward the most even rows", () => {
    // Units 2, 2, 2, 2 over 3 rows: every split holds 4 at most; 4 / 2 / 2 is the
    // most even (4 / 4 / 0 is not).
    const rows = flowRows([...section(1), ...section(1), ...section(1), ...section(1)], 3);
    expect(units(rows)).toEqual([4, 2, 2]);
    // Units 6, 2, 2 over 5 rows: one section per row, none empty while another holds two.
    const [a, b, c] = [section(5), section(1), section(1)];
    expect(flowRows([...a, ...b, ...c])).toEqual([a, b, c, [], []]);
  });

  it("deals the Show box's sections (4, 10, 2, 3, 2, 5, 4 units) 4 / 10 / 7 / 5 / 4", () => {
    // The fullest row is 10 (the 10-unit section alone); of the ways to hold the other five
    // sections in three rows, 7 / 5 / 4 and 5 / 7 / 4 tie on evenness, and the front takes 7.
    const sizes = [3, 9, 1, 2, 1, 4, 3];
    const tiles = sizes.flatMap((n) => section(n));
    expect(units(flowRows(tiles))).toEqual([4, 10, 7, 5, 4]);
  });

  it("fills the earlier rows first when evenness ties", () => {
    // Units 2, 2, 2 over 2 rows: 4 / 2 and 2 / 4 are equally even, the earlier row takes two.
    const [a, b, c] = [section(1), section(1), section(1)];
    expect(flowRows([...a, ...b, ...c], 2)).toEqual([[...a, ...b], c]);
  });

  it("keeps a section bigger than an even share whole and lets its row stack", () => {
    const [big, s1, s2] = [section(10), section(1), section(1)];
    const rows = flowRows([...big, ...s1, ...s2], 5);
    expect(rows[0]).toEqual(big);
    expect(rows.flat()).toEqual([...big, ...s1, ...s2]);
    expect(units(rows)[0]).toBe(11);
  });

  it("counts a divider as one unit and a stack as its quantity", () => {
    // Sections of 5, 5 and 2 units over 2 rows: 5 / 7 (a stack counted as one tile would give 2 / 4).
    const rows = flowRows([divider(), copyTile(4), divider(), copyTile(4), divider(), copyTile(1)], 2);
    expect(units(rows)).toEqual([5, 7]);
  });

  it("never splits a stack, even one bigger than a row", () => {
    const big = copyTile(20);
    const rows = flowRows([copyTile(), big, copyTile()]);
    expect(rows.filter((r) => r.includes(big))).toHaveLength(1);
  });

  it("leaves rows empty when there are fewer sections than rows, always 5 rows", () => {
    const [a, b] = [section(2), section(3)];
    const rows = flowRows([...a, ...b]);
    expect(rows).toEqual([a, b, [], [], []]);
  });

  it("returns 5 empty rows for no tiles, and as many rows as asked for", () => {
    expect(flowRows([])).toEqual([[], [], [], [], []]);
    expect(flowRows([], 2)).toEqual([[], []]);
  });

  /** Every way to cut the sections into at most `rows` contiguous groups, as the group sizes in units. */
  const allSplits = (sizes: number[], rows: number): number[][] => {
    const out: number[][] = [];
    const walk = (from: number, groups: number[]) => {
      if (from === sizes.length) return void out.push(groups);
      if (groups.length === rows) return;
      let held = 0;
      for (let end = from; end < sizes.length; end++) {
        held += sizes[end];
        walk(end + 1, [...groups, held]);
      }
    };
    walk(0, []);
    return out;
  };
  /** The smallest fullest row, then the smallest sum of squares, then the earlier rows fuller. */
  const bruteForce = (sizes: number[], rows: number): number[] => {
    const squares = (v: number[]) => v.reduce((n, u) => n + u * u, 0);
    const pad = (v: number[]) => [...v, ...Array<number>(rows - v.length).fill(0)];
    let best: number[] | undefined;
    for (const split of allSplits(sizes, rows)) {
      const [a, b] = [pad(split), best && pad(best)];
      if (!b) {
        best = split;
        continue;
      }
      const [ma, mb] = [Math.max(...a), Math.max(...b)];
      if (ma !== mb ? ma < mb : squares(a) !== squares(b) ? squares(a) < squares(b) : a.some((x, i) => x !== b[i] && x > b[i] && a.slice(0, i).every((y, j) => y === b[j]))) best = split;
    }
    return pad(best ?? []);
  };
  /** A seeded generator, so a failure names the sizes that broke it and reruns the same. */
  const seeded = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  it("matches a brute force over every split: smallest fullest row, then smallest squares, front first", () => {
    const next = seeded(805);
    for (let trial = 0; trial < 400; trial++) {
      const count = 1 + Math.floor(next() * 8);
      const rows = 1 + Math.floor(next() * 5);
      // A section of `size` units is a divider plus size-1 copies; with no copy it would join the next section.
      const sizes = Array.from({ length: count }, () => 2 + Math.floor(next() * 9));
      const tiles = sizes.flatMap((size) => section(size - 1));
      const dealt = flowRows(tiles, rows);
      expect(units(dealt), `sections ${sizes.join(",")} over ${rows} rows`).toEqual(bruteForce(sizes, rows));
      expect(dealt.flat()).toEqual(tiles);
    }
  });

  it("deals 1,000 sections in order, loses nothing and holds no more than the least cap allows", () => {
    const next = seeded(1000);
    const sizes = Array.from({ length: 1000 }, () => 2 + Math.floor(next() * 12));
    const tiles = sizes.flatMap((size) => section(size - 1));
    const dealt = flowRows(tiles, 5);
    expect(dealt).toHaveLength(5);
    expect(dealt.flat()).toEqual(tiles);
    // The least cap: the smallest one the sections fit in within 5 rows, by the greedy deal.
    const fits = (cap: number) => {
      let rowsUsed = 1;
      let held = 0;
      for (const u of sizes) {
        if (held + u > cap) {
          rowsUsed += 1;
          held = 0;
        }
        held += u;
      }
      return rowsUsed <= 5;
    };
    let cap = Math.max(...sizes);
    while (!fits(cap)) cap += 1;
    expect(Math.max(...units(dealt))).toBe(cap);
  });

  // The invariant behind BoxDesk's whole-row fallback: a piled card in a sorted row with no divider before it
  // (useBoxStack's `onSection` undefined) spreads the whole row. That is unreachable, because no section is ever
  // split, so every non-empty row flowRows returns starts with a divider (setFlow always opens with one).
  const startsWithDivider = (rows: FlowTile[][]) => rows.filter((r) => r.length > 0).every((r) => r[0].kind === "divider");

  it("starts every non-empty row with a divider, so a piled card always has a section before it", () => {
    const [d1, d2, head, x, d3] = [divider(), divider(), copyTile(), copyTile(4), divider()];
    const fixtures: [FlowTile[], number][] = [
      [[...section(2), ...section(2), ...section(2), ...section(2)], 3],
      [[...section(3), ...section(1), ...section(1), ...section(3)], 2],
      [[d1, d2, head, x, d3], 2],
      [[...section(0), ...section(0), ...section(0)], 2],
      [[...section(5), ...section(1), ...section(1)], 5],
      [[...section(0), ...section(7), ...section(2), ...section(5), ...section(1)], 5],
    ];
    for (const [tiles, rows] of fixtures) expect(startsWithDivider(flowRows(tiles, rows))).toBe(true);
  });

  it("starts every non-empty row with a divider across the seeded cases", () => {
    const next = seeded(805);
    for (let trial = 0; trial < 400; trial++) {
      const count = 1 + Math.floor(next() * 8);
      const rows = 1 + Math.floor(next() * 5);
      const tiles = Array.from({ length: count }, () => 2 + Math.floor(next() * 9)).flatMap((size) => section(size - 1));
      expect(startsWithDivider(flowRows(tiles, rows)), `trial ${trial}`).toBe(true);
    }
  });

  it("starts every non-empty row with a divider across 1,000 sections", () => {
    const next = seeded(1000);
    const tiles = Array.from({ length: 1000 }, () => 2 + Math.floor(next() * 12)).flatMap((size) => section(size - 1));
    expect(startsWithDivider(flowRows(tiles, 5))).toBe(true);
  });

  it("keeps every tile in order across the rows", () => {
    const tiles = [...section(4), ...section(0), ...section(7), ...section(2), ...section(5), ...section(1)];
    expect(flowRows(tiles).flat()).toEqual(tiles);
  });
});
