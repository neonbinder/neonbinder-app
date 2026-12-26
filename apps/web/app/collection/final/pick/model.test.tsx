/**
 * NEO-500 — the Pick List's pure rules: the walking order, merging, the
 * groups, the filters and the box walk. Pure logic, named `.test.tsx` so the
 * `app/` project collects it.
 */
import { describe, expect, it } from "vitest";
import type { Card, VariantKind } from "../data/types";
import { sportHue } from "./colours";
import { DEMO_PICK_BOXES, DEMO_PICK_LINES } from "./demoPickStore";
import {
  boxStops,
  boxWalk,
  CANT_FIND_STOP,
  buildSections,
  cardFacts,
  compareBoxes,
  compareDefault,
  copiesLeft,
  distinctOrders,
  filterRows,
  isPulled,
  listedTitle,
  listedSetFor,
  listedVariant,
  mergeLines,
  naturalCompare,
  NOT_IN_BOX_STOP,
  parseListingTitle,
  rowFacts,
  setSections,
  setsOnList,
  SORT_KEYS,
  sortRows,
  titleParses,
  variantBreaks,
  variantName,
  variantRole,
  variantTag,
  type PickRow,
} from "./model";
import type { ListedCard, PickBox, PickOrder, SaleLine } from "./types";

const EBAY_1: PickOrder = { id: "o1", venue: "eBay", number: "12-3456" };
const BSC_1: PickOrder = { id: "o2", venue: "BSC", number: "88213" };

function card(opts: {
  id?: string;
  setId?: string;
  setName?: string;
  sport?: string;
  season?: string;
  number: string;
  player?: string;
  kind?: VariantKind;
  name?: string;
  insertName?: string;
  displayName?: string;
  insertDisplayName?: string;
}): Card {
  const season = opts.season ?? "2026";
  const setId = opts.setId ?? "s1";
  const kind = opts.kind ?? "base";
  return {
    id: opts.id ?? `${setId}|${kind}|${opts.insertName ?? ""}|${opts.name ?? ""}|${opts.number}`,
    set: {
      id: setId,
      name: opts.setName ?? "Topps",
      season,
      year: Number.parseInt(season, 10),
      brand: { id: "b", name: "Topps" },
      sport: { id: (opts.sport ?? "Baseball").toLowerCase(), name: opts.sport ?? "Baseball" },
    },
    variant: {
      id: "v",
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
    cardNumber: opts.number,
    players: [{ id: "p", name: opts.player ?? "Player" }],
    teams: [],
    printRun: null,
    unnumberedPrintRun: null,
    features: [],
    cardVariation: null,
    isVariation: false,
    sortOrder: 0,
    finish: { kind: "standard" },
  };
}

let n = 0;
function line(c: Card | null, extra: Partial<SaleLine> = {}): SaleLine {
  n += 1;
  return { id: `l${n}`, card: c, sportCode: "BB", listingTitle: "", quantity: 1, condition: "NM", order: EBAY_1, ...extra };
}

const numbers = (rows: PickRow[]) => rows.map((r) => r.card?.cardNumber);

describe("naturalCompare", () => {
  it("orders card numbers the way they print", () => {
    const sorted = ["US150", "12a", "BC-12", "2", "BC-2", "12", "100"].sort(naturalCompare);
    expect(sorted).toEqual(["2", "12", "12a", "100", "BC-2", "BC-12", "US150"]);
  });
});

describe("variantRole", () => {
  it("reads NB's variant kind, with a parallel under an insert as an insert parallel", () => {
    expect(variantRole(card({ number: "1" }))).toBe("base");
    expect(variantRole(card({ number: "1", kind: "parallel", name: "Gold" }))).toBe("parallel");
    expect(variantRole(card({ number: "1", kind: "insert", name: "Flyers" }))).toBe("insert");
    expect(variantRole(card({ number: "1", kind: "parallel", name: "Gold", insertName: "Flyers" }))).toBe("insertParallel");
    expect(variantRole(card({ number: "1", kind: "other", name: "Promo" }))).toBe("insert");
  });
});

describe("the default order", () => {
  it("is sport, year newest first, set, variant type, variant name, then card number", () => {
    const rows = mergeLines([
      line(card({ sport: "Football", number: "1" })),
      line(card({ season: "2024", number: "1", setId: "old" })),
      line(card({ number: "9", kind: "insert", name: "Flyers" })),
      line(card({ number: "3", kind: "parallel", name: "Gold", insertName: "Flyers" })),
      line(card({ number: "8", kind: "parallel", name: "Silver" })),
      line(card({ number: "7", kind: "parallel", name: "Gold" })),
      line(card({ number: "12" })),
      line(card({ number: "2" })),
    ]);
    expect(numbers(sortRows(rows, null))).toEqual(["2", "12", "7", "8", "9", "3", "1", "1"]);
    const sorted = sortRows(rows, null);
    expect(sorted[6].card?.set.year).toBe(2024);
    expect(sorted[7].card?.set.sport.name).toBe("Football");
  });

  it("files a season under its start year", () => {
    const rows = mergeLines([
      line(card({ season: "2023-24", setId: "a", number: "1" })),
      line(card({ season: "2024", setId: "b", number: "1" })),
      line(card({ season: "2022-23", setId: "c", number: "1" })),
    ]);
    expect(sortRows(rows, null).map((r) => r.card?.set.season)).toEqual(["2024", "2023-24", "2022-23"]);
  });

  it("never assumes a card number is unique: a tie falls through to the player", () => {
    const rows = mergeLines([line(card({ id: "x", number: "13", player: "Zed" })), line(card({ id: "y", number: "13", player: "Abe" }))]);
    expect(sortRows(rows, null).map((r) => r.card?.players[0].name)).toEqual(["Abe", "Zed"]);
  });

  it("sorts by a column, ties falling back to the default order", () => {
    const rows = mergeLines([
      line(card({ number: "5" }), { quantity: 2 }),
      line(card({ number: "1" })),
      line(card({ number: "3" }), { quantity: 2 }),
    ]);
    expect(numbers(sortRows(rows, "qty", "desc"))).toEqual(["3", "5", "1"]);
    expect(numbers(sortRows(rows, "number", "desc"))).toEqual(["5", "3", "1"]);
  });
});

describe("mergeLines", () => {
  const skenes = card({ number: "150", player: "Paul Skenes" });

  it("merges the same card in the same condition across orders into one row", () => {
    const rows = mergeLines([line(skenes, { order: BSC_1 }), line(skenes, { order: EBAY_1 })]);
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBe(2);
    expect(rows[0].orders.map((o) => o.number)).toEqual(["88213", "12-3456"]);
  });

  it("keeps a different condition, serial, slab or a line with no card apart", () => {
    const rows = mergeLines([
      line(skenes),
      line(skenes, { condition: "EX" }),
      line(skenes, { serial: "1/99" }),
      line(skenes, { serial: "2/99" }),
      line(skenes, { grade: { grader: "PSA", grade: "10", cert: "1" } }),
      line(skenes, { grade: { grader: "PSA", grade: "10", cert: "2" } }),
      line(null, { listingTitle: "a" }),
      line(null, { listingTitle: "a" }),
    ]);
    expect(rows).toHaveLength(8);
  });

  it("keeps two copies with different title add-ons apart, and finds one by its words (NEO-979)", () => {
    const rows = mergeLines([line(skenes, { label: "FOX backdrop" }), line(skenes, { label: "GQ backdrop" })]);
    expect(rows.map((r) => [r.label, r.quantity])).toEqual([
      ["FOX backdrop", 1],
      ["GQ backdrop", 1],
    ]);
    expect(filterRows(rows, { text: "gq" }).map((r) => r.label)).toEqual(["GQ backdrop"]);
  });

  it("keeps a new sale apart from the ones the pull began with", () => {
    expect(mergeLines([line(skenes), line(skenes, { isNew: true })])).toHaveLength(2);
  });

  it("adds up shortfalls and carries Last ones", () => {
    const [row] = mergeLines([line(skenes, { short: 1 }), line(skenes, { lastOnes: true, order: BSC_1 })]);
    expect(row.short).toBe(1);
    expect(row.lastOnes).toBe(true);
  });

  it("a merged row is pulled once every line in it is", () => {
    const a = line(skenes);
    const b = line(skenes, { order: BSC_1 });
    const [row] = mergeLines([a, b]);
    expect(isPulled(row, new Set([a.id]))).toBe(false);
    expect(isPulled(row, new Set([a.id, b.id]))).toBe(true);
    expect(copiesLeft([row], new Set([a.id]))).toBe(1);
  });
});

describe("filters", () => {
  const rows = mergeLines([
    line(card({ number: "1", player: "Paul Skenes" })),
    line(card({ number: "2" }), { grade: { grader: "PSA", grade: "10", cert: "9" } }),
    line(card({ number: "3" }), { serial: "4/5", order: BSC_1 }),
    line(card({ number: "4", kind: "insert", name: "Flyers" })),
  ]);

  it("narrows to slabs, numbered cards, an order, a type or a word", () => {
    expect(numbers(filterRows(rows, { slabs: true }))).toEqual(["2"]);
    expect(numbers(filterRows(rows, { numbered: true }))).toEqual(["3"]);
    expect(numbers(filterRows(rows, { order: "o2" }))).toEqual(["3"]);
    expect(numbers(filterRows(rows, { variant: "insert" }))).toEqual(["4"]);
    expect(numbers(filterRows(rows, { text: "skenes" }))).toEqual(["1"]);
    expect(numbers(filterRows(rows, { condition: "Graded" }))).toEqual(["2"]);
  });
});

describe("buildSections", () => {
  const lines = [
    line(card({ setId: "a", setName: "Alpha", number: "1" })),
    line(card({ setId: "a", setName: "Alpha", number: "2" }), { order: BSC_1 }),
    line(card({ setId: "b", setName: "Beta", number: "1" })),
    line(null, { listingTitle: "mystery", problem: "No such set" }),
    line(card({ setId: "a", setName: "Alpha", number: "3" }), { isNew: true }),
  ];

  it("puts Can't find it on top, one section per set, and new sales at the bottom", () => {
    const s = buildSections(lines, {}, { sort: null, dir: "asc", groupByOrder: false });
    expect(s.map((x) => x.kind)).toEqual(["cantFind", "set", "set", "new"]);
    expect(s[1].kind === "set" && s[1].title).toBe("2026 Alpha");
  });

  it("is one flat run when sorted by a column other than the set", () => {
    const s = buildSections(lines, {}, { sort: "number", dir: "asc", groupByOrder: false });
    expect(s.map((x) => x.kind)).toEqual(["cantFind", "flat", "new"]);
  });

  it("groups by order, each order with its own lines", () => {
    const s = buildSections(lines, {}, { sort: null, dir: "asc", groupByOrder: true });
    expect(s.map((x) => (x.kind === "order" ? x.order.number : x.kind))).toEqual(["88213", "12-3456"]);
  });
});

describe("By the Box", () => {
  const boxes: PickBox[] = [
    { id: "u", name: "Unsorted", unsorted: true },
    { id: "b10", name: "Box 10" },
    { id: "b2", name: "Box 2" },
    { id: "empty", name: "Box 1" },
    { id: "y", name: "2026 Baseball" },
  ];

  it("orders boxes naturally by name, Unsorted last", () => {
    expect([...boxes].sort(compareBoxes).map((b) => b.name)).toEqual(["2026 Baseball", "Box 1", "Box 2", "Box 10", "Unsorted"]);
  });

  it("skips empty boxes, files a line with no box under Unsorted and leaves out lines with no card", () => {
    const stops = boxWalk(
      [
        line(card({ number: "1" }), { spot: { boxId: "b10" } }),
        line(card({ number: "2" }), { spot: { boxId: "b2" } }),
        line(card({ number: "3" })),
        line(card({ number: "4" }), { spot: { boxId: "gone" } }),
        line(null, { listingTitle: "x" }),
      ],
      boxes,
    );
    expect(stops.map((s) => s.box.name)).toEqual(["Box 2", "Box 10", "Unsorted"]);
    expect(numbers(stops[2].rows)).toEqual(["3", "4"]);
  });

  it("walks a box in slot order when it has slots, else the default order", () => {
    const [stop] = boxWalk(
      [
        line(card({ number: "1" }), { spot: { boxId: "b2", slot: 9 } }),
        line(card({ number: "2" }), { spot: { boxId: "b2" } }),
        line(card({ number: "3" }), { spot: { boxId: "b2", slot: 2 } }),
      ],
      boxes,
    );
    expect(numbers(stop.rows)).toEqual(["3", "1", "2"]);
  });

  it("keeps the same card in two boxes as two rows", () => {
    const c = card({ number: "1" });
    const stops = boxWalk([line(c, { spot: { boxId: "b2" } }), line(c, { spot: { boxId: "b10" } })], boxes);
    expect(stops.map((s) => s.rows.length)).toEqual([1, 1]);
  });

  it("ends the walk on Can't find it, after every box, holding the sales with no card", () => {
    const stops = boxStops(
      [line(null, { listingTitle: "mystery lot" }), line(card({ number: "1" }), { spot: { boxId: "b2" } })],
      boxes,
    );
    expect(stops.map((s) => [s.box.id, Boolean(s.cantFind)])).toEqual([
      ["b2", false],
      [CANT_FIND_STOP, true],
    ]);
    expect(stops[1].rows.map((r) => r.listingTitle)).toEqual(["mystery lot"]);
  });

  it("adds no Can't find it stop when every sale has a card", () => {
    const stops = boxStops([line(card({ number: "1" }), { spot: { boxId: "b2" } })], boxes);
    expect(stops.some((s) => s.cantFind)).toBe(false);
  });
});

describe("divider colours", () => {
  it("key on NB's sport code, never the name; anything else is the black divider", () => {
    expect(["BB", "fb", "BK", "HK", null, "SO"].map(sportHue)).toEqual(["baseball", "football", "basketball", "hockey", "other", "other"]);
  });
});

describe("the demo fixture", () => {
  it("covers what the demo is meant to show", () => {
    const rows = mergeLines(DEMO_PICK_LINES);
    expect(DEMO_PICK_LINES.length).toBeGreaterThanOrEqual(25);
    expect(rows.some((r) => r.orders.length === 2 && r.quantity === 2)).toBe(true);
    expect(rows.some((r) => r.lastOnes)).toBe(true);
    expect(rows.some((r) => r.short === 1)).toBe(true);
    expect(rows.filter((r) => !r.card).length).toBeGreaterThanOrEqual(1);
    expect(rows.some((r) => r.isNew)).toBe(true);
    expect(rows.filter((r) => r.grade).length).toBeGreaterThanOrEqual(2);
    expect(rows.filter((r) => r.serial).length).toBeGreaterThanOrEqual(2);
    expect(new Set(rows.map((r) => r.card && variantRole(r.card)))).toEqual(new Set(["base", "parallel", "insert", "insertParallel", null]));
    expect(new Set(DEMO_PICK_LINES.map((l) => sportHue(l.sportCode)))).toEqual(new Set(["baseball", "football", "basketball", "hockey", "other"]));
    const stops = boxWalk(DEMO_PICK_LINES, DEMO_PICK_BOXES);
    expect(stops.map((s) => s.box.name)).toEqual(["2026 Baseball", "Box 2", "Box 10", "Slabs", "Unsorted"]);
  });
});

describe("NEO-509: a sale filed by its listing's words", () => {
  const listed = (over: Partial<ListedCard> = {}): ListedCard => ({
    sportName: "Baseball",
    year: 2026,
    season: "2026",
    setName: "Topps",
    players: "Listed Player",
    cardNumber: "5",
    role: "base",
    ...over,
  });
  const stray = (l: ListedCard | undefined, extra: Partial<SaleLine> = {}) =>
    line(null, { order: BSC_1, listingTitle: "a listing", sportCode: null, ...(l ? { listed: l } : {}), ...extra });

  it("joins the one NB set with its sport, year and name, between that set's numbers", () => {
    const s = buildSections(
      [line(card({ number: "3" })), line(card({ number: "9" })), stray(listed({ setName: "2026 TOPPS" }))],
      {},
      { sort: null, dir: "asc", groupByOrder: false },
    );
    expect(s.map((x) => x.kind)).toEqual(["set"]);
    expect(s[0].rows.map((r) => rowFacts(r)?.cardNumber)).toEqual(["3", "5", "9"]);
    expect(s[0].rows[1].card).toBeNull();
    // It wears the set's colour.
    expect(s[0].rows[1].sportCode).toBe("BB");
  });

  it("gets its own divider, after NB's of the same name, when no single NB set fits", () => {
    const two = [
      line(card({ number: "1", setId: "a" })),
      line(card({ number: "2", setId: "b" })),
      stray(listed()),
    ];
    const s = buildSections(two, {}, { sort: null, dir: "asc", groupByOrder: false });
    expect(s.map((x) => (x.kind === "set" ? x.title : x.kind))).toEqual(["2026 Topps", "2026 Topps", "2026 Topps"]);
    expect(s[2].rows[0].card).toBeNull();
    // Its heading reads apart from NB's two of the same text (an sr-only word); NB's never do.
    expect(s.map((x) => (x.kind === "set" ? Boolean(x.unmatchedTwin) : null))).toEqual([false, false, true]);
    const other = buildSections([line(card({ number: "1" })), stray(listed({ setName: "Bowman" }))], {}, {
      sort: null,
      dir: "asc",
      groupByOrder: false,
    });
    expect(other.map((x) => (x.kind === "set" ? x.title : x.kind))).toEqual(["2026 Bowman", "2026 Topps"]);
    // A title no NB divider shares needs no word.
    expect(other.some((x) => x.kind === "set" && x.unmatchedTwin)).toBe(false);
  });

  it("wears NB's sport colour on its own divider when the store resolved its sport, and black only when it did not", () => {
    const resolved = buildSections([stray(listed({ sportId: "sp-bb", sportCode: "BB", setName: "Bowman" }))], {}, {
      sort: null,
      dir: "asc",
      groupByOrder: false,
    });
    expect(resolved[0].kind === "set" && resolved[0].sportCode).toBe("BB");
    expect(sportHue(resolved[0].kind === "set" ? resolved[0].sportCode : null)).toBe("baseball");
    // A listing-only sport word is never matched to NB's colour by its name.
    const word = buildSections([stray(listed({ setName: "Bowman" }))], {}, { sort: null, dir: "asc", groupByOrder: false });
    expect(sportHue(word[0].kind === "set" ? word[0].sportCode : null)).toBe("other");
  });

  it("keeps every variant word the listing gives, and shows a role only when its word is one", () => {
    const facts = (l: ListedCard) => rowFacts(mergeLines([stray(l)])[0]);
    // Base said Base: the Base chip, and a name it gives kept.
    expect(facts(listed({ role: "base", variantName: "Photo Variation" }))).toMatchObject({
      role: "base",
      variantWord: null,
      variantName: "Photo Variation",
    });
    // A word NB does not file by: shown as that word, never read as Base.
    expect(facts(listed({ role: undefined, variantWord: "Variation" }))).toMatchObject({ role: null, variantWord: "Variation", variantName: null });
    // With a name too: both, still no role.
    expect(facts(listed({ role: undefined, variantWord: "SP", variantName: "Image" }))).toMatchObject({ role: null, variantWord: "SP", variantName: "Image" });
    // No variant named: no role at all (no "base" default).
    expect(facts(listed({ role: undefined }))).toMatchObject({ role: null, variantWord: null, variantName: null });
    // A name that only repeats the role or the word is not written twice.
    expect(listedVariant(listed({ role: "base", variantName: "Base" }))).toEqual({ word: null, name: null });
    expect(listedVariant(listed({ role: "insert", variantName: "Inserts" }))).toEqual({ word: null, name: null });
    expect(listedVariant(listed({ role: undefined, variantWord: "Promo", variantName: "promo" }))).toEqual({ word: "Promo", name: null });
  });

  it("walks a row with no role after Base and before the parallels and inserts", () => {
    const s = buildSections(
      [
        stray(listed({ cardNumber: "1", role: "insert", variantName: "Throwback" })),
        stray(listed({ cardNumber: "1", role: "parallel", variantName: "Gold" })),
        stray(listed({ cardNumber: "1", role: undefined, variantWord: "Variation" })),
        stray(listed({ cardNumber: "1", role: undefined })),
        stray(listed({ cardNumber: "1", role: "base" })),
      ],
      {},
      { sort: null, dir: "asc", groupByOrder: false },
    );
    expect(s[0].rows.map((r) => [rowFacts(r)?.role, rowFacts(r)?.variantWord ?? rowFacts(r)?.variantName ?? null])).toEqual([
      ["base", null],
      [null, null],
      [null, "Variation"],
      ["parallel", "Gold"],
      ["insert", "Throwback"],
    ]);
  });

  it("titles a listing as a seller finds it in a box: set, insert or parallel, number, then players", () => {
    expect(
      listedTitle({ season: "2021", year: 2021, setName: "Score", players: "Justin Fields", cardNumber: "TB2", role: "insert", variantName: "1991 Throwback" }),
    ).toBe("2021 Score 1991 Throwback #TB2 · Justin Fields");
    // Base is not written, and a "Base" name never writes "Base" either.
    expect(listedTitle({ season: "2024", setName: "Score", players: "Malik Nabers", cardNumber: "302", role: "base", variantName: "Base" })).toBe(
      "2024 Score #302 · Malik Nabers",
    );
    // A word NB does not file by is written; a name that already holds it is written once.
    expect(listedTitle({ season: "2024", setName: "Score", cardNumber: "302", variantWord: "Variation" })).toBe("2024 Score Variation #302");
    expect(listedTitle({ season: "2024", setName: "Score", cardNumber: "302", variantWord: "Variation", variantName: "Photo Variation" })).toBe(
      "2024 Score Photo Variation #302",
    );
    expect(listedTitle({ season: "2024", setName: "Score", cardNumber: "302", variantWord: "SP", variantName: "Photo" })).toBe("2024 Score SP Photo #302");
    // An Insert with no name says Insert; a set already led by its season is not doubled.
    expect(listedTitle({ season: "2024", setName: "2024 Topps Chrome", cardNumber: "9", role: "insert" })).toBe("2024 Topps Chrome Insert #9");
    // Only players: just the players. Nothing: empty.
    expect(listedTitle({ players: "Someone" })).toBe("Someone");
    expect(listedTitle({})).toBe("");
  });

  it("stays in Can't find it when it says too little; By the Box walks the described ones as Not in a box, by set, before Can't find it", () => {
    const lines = [
      line(card({ number: "1" }), { spot: { boxId: "b1" } }),
      stray(listed({ cardNumber: undefined })),
      stray(listed({ year: undefined })),
      stray(listed()),
    ];
    const s = buildSections(lines, {}, { sort: null, dir: "asc", groupByOrder: false });
    expect(s.map((x) => [x.kind, x.rows.length])).toEqual([
      ["cantFind", 2],
      ["set", 2],
    ]);
    const stops = boxStops(lines, [{ id: "b1", name: "Box 1" }]);
    expect(stops.map((x) => [x.box.id, x.box.name, x.rows.length])).toEqual([
      ["b1", "Box 1", 1],
      [NOT_IN_BOX_STOP, "Not in a box", 1],
      [CANT_FIND_STOP, "Can't find it", 2],
    ]);
    expect(stops[1].notInBox).toBe(true);
    expect(stops[2].cantFind).toBe(true);
    // Not in a box keeps the list's walking order and its set dividers (joined to NB's set here).
    expect(setSections(stops[1].rows).map((x) => x.title)).toEqual(["2026 Topps"]);
    // Only described sales: none of the stops comes up empty.
    expect(boxStops([stray(listed())], []).map((x) => x.box.id)).toEqual([NOT_IN_BOX_STOP]);
    expect(boxStops([stray(undefined)], []).map((x) => x.box.id)).toEqual([CANT_FIND_STOP]);
  });

  it("walks Not in a box by set across several sets, in the list's order", () => {
    const lines = [
      line(card({ number: "1" }), { spot: { boxId: "b1" } }),
      stray(listed({ setName: "Bowman", cardNumber: "7" })),
      stray(listed({ cardNumber: "9" })),
      stray(listed({ setName: "Bowman", cardNumber: "2" })),
    ];
    const notInBox = boxStops(lines, [{ id: "b1", name: "Box 1" }]).find((x) => x.notInBox)!;
    expect(setSections(notInBox.rows).map((x) => [x.title, x.rows.map((r) => rowFacts(r)?.cardNumber)])).toEqual([
      ["2026 Bowman", ["2", "7"]],
      ["2026 Topps", ["9"]],
    ]);
  });

  it("filters and finds by its facts", () => {
    const rows = mergeLines([line(card({ number: "1" })), stray(listed({ role: "insert", variantName: "1991 Throwback" }))]);
    expect(filterRows(rows, { variant: "insert" })).toHaveLength(1);
    expect(filterRows(rows, { text: "throwback" })).toHaveLength(1);
    expect(filterRows(rows, { text: "not in neon binder" })).toHaveLength(1);
    expect(filterRows(rows, { text: "unmatched" })).toHaveLength(0);
    expect(filterRows(rows, { sport: "baseball", year: "2026" })).toHaveLength(2);
    // Only not in NB: every sale NB has no card for, described or not.
    const withStray = mergeLines([line(card({ number: "1" })), stray(listed()), stray(undefined)]);
    expect(filterRows(withStray, { notInNb: true }).map((r) => r.card)).toEqual([null, null]);
    // Its own variant word finds it.
    expect(filterRows(mergeLines([stray(listed({ role: undefined, variantWord: "Variation" }))]), { text: "variation" })).toHaveLength(1);
  });

  it("sorts transitively over any mix of cards, joined, own-divider and undescribed sales", () => {
    const rows = mergeLines([
      line(card({ number: "3" })),
      line(card({ number: "3", kind: "insert", name: "NAP" })),
      line(card({ number: "3", kind: "parallel", name: "Holo", insertName: "NAP" })),
      line(card({ number: "3", kind: "parallel", name: "Black", insertName: "All Pro" })),
      stray(listed({ cardNumber: "3", role: "insertParallel", variantName: "NAP Holo" })),
      line(card({ number: "4", setId: "s2", setName: "Bowman" })),
      line(card({ number: "4", setId: "s3", setName: "Bowman" })),
      line(card({ number: "1", sport: "Football", season: "2024" })),
      stray(listed({ cardNumber: "2" })),
      stray(listed({ setName: "Bowman", cardNumber: "1" })),
      stray(listed({ setName: "Chrome", cardNumber: "1", role: "parallel", variantName: "Gold" })),
      stray(listed({ setName: "Chrome", cardNumber: "1", role: undefined, variantWord: "SP" })),
      stray(listed({ setName: "Chrome", cardNumber: "1", role: undefined })),
      stray(listed({ setName: "Chrome", cardNumber: "1", role: "base", variantName: "Photo" })),
      stray(listed({ sportName: "football", year: 2024, setName: "Topps", cardNumber: "0" })),
      stray(listed({ sportName: "Hockey", year: 2023, season: "2023-24", setName: "Upper Deck", cardNumber: "9" })),
      stray(undefined),
      stray(listed({ setName: undefined })),
    ]);
    const sign = (x: number) => Math.sign(x);
    for (const a of rows) {
      expect(compareDefault(a, a)).toBe(0);
      for (const b of rows) {
        expect(sign(compareDefault(a, b)) + sign(compareDefault(b, a))).toBe(0);
        for (const c of rows) {
          if (compareDefault(a, b) <= 0 && compareDefault(b, c) <= 0) expect(compareDefault(a, c)).toBeLessThanOrEqual(0);
        }
      }
    }
  });
});

describe("NEO-765: Jason's walk inside a set", () => {
  const ins = (insertName: string, name?: string) =>
    name ? card({ number: "1", kind: "parallel", insertName, name }) : card({ number: "1", kind: "insert", name: insertName });
  const sequence = [
    card({ number: "1" }),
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
  const names = (rows: PickRow[]) => rows.map((r) => (r.card ? (variantName(r.card) ?? "Base") : "?"));
  const expected = ["Base", "All Pro", "All Pro Black", "All Pro Holo", "NAP", "NAP Holo", "NAP Silver", "The Expansion", "The Expansion Black", "The Expansion Holo", "The Expansion Orange"];

  it("walks Base / All Pro / All Pro Black / ... / The Expansion Orange in the Pick List, whatever order it arrives in", () => {
    const rows = mergeLines([...sequence].reverse().map((c) => line(c)));
    expect(names(sortRows(rows, null))).toEqual(expected);
  });

  it("follows the same order when sorted by the set column and in By the Box", () => {
    const rows = mergeLines([...sequence].reverse().map((c) => line(c, { spot: { boxId: "b" } })));
    expect(names(sortRows(rows, "set"))).toEqual(expected);
    const [stop] = boxWalk(
      [...sequence].reverse().map((c) => line(c, { spot: { boxId: "b" } })),
      [{ id: "b", name: "Box" }],
    );
    expect(names(stop.rows)).toEqual(expected);
  });

  it("sorts a descending set column in exactly the reverse order", () => {
    const rows = mergeLines(sequence.map((c) => line(c)));
    expect(names(sortRows(rows, "set", "desc"))).toEqual([...expected].reverse());
  });

  it("puts base parallels between Base and the first insert", () => {
    const rows = mergeLines([
      line(card({ number: "1", kind: "insert", name: "Aardvark" })),
      line(card({ number: "1", kind: "parallel", name: "Gold" })),
      line(card({ number: "1" })),
    ]);
    expect(names(sortRows(rows, null))).toEqual(["Base", "Gold", "Aardvark"]);
  });

  it("files an insert parallel where its insert would sit when the insert has no rows", () => {
    const rows = mergeLines([
      line(card({ number: "1", kind: "insert", name: "Zed" })),
      line(ins("NAP", "Holo")),
      line(card({ number: "1", kind: "insert", name: "All Pro" })),
    ]);
    expect(names(sortRows(rows, null))).toEqual(["All Pro", "NAP Holo", "Zed"]);
  });

  it("keeps a listing with no role right after Base, before the parallels and inserts", () => {
    const rows = mergeLines([
      line(card({ number: "1", kind: "parallel", name: "Gold" })),
      line(card({ number: "1", kind: "insert", name: "Flyers" })),
      line(card({ number: "1" })),
      line(null, { sportCode: null, listed: { sportName: "Baseball", year: 2026, season: "2026", setName: "Topps", cardNumber: "1", variantWord: "SP" } }),
    ]);
    expect(sortRows(rows, null).map((r) => (r.card ? (variantName(r.card) ?? "Base") : "listing"))).toEqual(["Base", "listing", "Gold", "Flyers"]);
  });

  it("walks a listing's own insert parallel after the listing's insert, by its variant name", () => {
    const listed = (variantName: string, role: "insert" | "parallel"): ListedCard => ({
      sportName: "Baseball",
      year: 2026,
      season: "2026",
      setName: "Topps",
      cardNumber: "1",
      role,
      variantName,
    });
    const rows = mergeLines([
      line(null, { sportCode: null, listed: listed("Zed", "insert") }),
      line(null, { sportCode: null, listed: listed("Gold", "parallel") }),
      line(null, { sportCode: null, listed: listed("Flyers", "insert") }),
    ]);
    expect(sortRows(rows, null).map((r) => rowFacts(r)?.variantName)).toEqual(["Gold", "Flyers", "Zed"]);
  });
});

describe("NEO-522: the variant tag", () => {
  const tagOf = (c: Card) => variantTag(rowFacts(mergeLines([line(c)])[0])!);

  it("names the variant itself, the kind read out only when the name does not say it", () => {
    expect(tagOf(card({ number: "1" }))).toEqual({ text: "Base", role: "base", kind: null });
    expect(tagOf(card({ number: "1", kind: "insert", name: "Wicked Power" }))).toEqual({ text: "Wicked Power", role: "insert", kind: "Insert" });
    expect(tagOf(card({ number: "1", kind: "parallel", name: "Gold" }))).toEqual({ text: "Gold", role: "parallel", kind: "Parallel" });
    expect(tagOf(card({ number: "1", kind: "parallel", name: "Red", insertName: "8 Bit Ballers" }))).toEqual({
      text: "8 Bit Ballers Red",
      role: "insertParallel",
      kind: "Insert parallel",
    });
  });

  it("tags a Display Name in place of the full name, and drops an insert the parallel already says (NEO-816)", () => {
    expect(tagOf(card({ number: "1", kind: "insert", name: "Wicked Power Autographs", displayName: "Wicked Power" }))).toEqual({
      text: "Wicked Power",
      role: "insert",
      kind: "Insert",
    });
    expect(tagOf(card({ number: "1", kind: "parallel", name: "Anime Kanji", insertName: "Anime" }))?.text).toBe("Anime Kanji");
    const insertName = "1991 Topps Baseball 35th Anniversary (Series One)";
    const name = '1991 Topps Baseball 35th Anniversary"The Real One" (Series One)';
    expect(tagOf(card({ number: "1", kind: "parallel", name, insertName }))?.text).toBe(`${insertName} ${name}`);
  });

  it("sorts and groups on full names whatever Display Names say (NEO-816)", () => {
    const zulu = card({ number: "1", kind: "insert", name: "Alpha", displayName: "Zulu" });
    const alpha = card({ number: "1", kind: "insert", name: "Bravo", displayName: "Alpha" });
    const rows = mergeLines([line(alpha), line(zulu)]);
    expect(sortRows(rows, null).map((r) => rowFacts(r)?.variantName)).toEqual(["Alpha", "Bravo"]);
    expect(sortRows(rows, null).map((r) => variantTag(rowFacts(r)!)?.text)).toEqual(["Zulu", "Alpha"]);
  });

  it("says the kind when the variant has no name, and never twice", () => {
    expect(tagOf(card({ number: "1", kind: "insert" }))).toEqual({ text: "Insert", role: "insert", kind: null });
  });

  it("joins a listing's word to its name once, plain when NB files by neither", () => {
    const facts = (listed: ListedCard) => rowFacts(mergeLines([line(null, { sportCode: null, listed })])[0])!;
    const base = { sportName: "Football", year: 2024, season: "2024", setName: "Score", cardNumber: "302" };
    expect(variantTag(facts({ ...base, variantWord: "Variation", variantName: "Photo" }))).toEqual({ text: "Variation Photo", role: null, kind: null });
    expect(variantTag(facts({ ...base, variantWord: "Variation", variantName: "Photo Variation" }))).toEqual({
      text: "Photo Variation",
      role: null,
      kind: null,
    });
    expect(variantTag(facts({ ...base, role: "insert", variantName: "1991 Throwback" }))).toEqual({
      text: "1991 Throwback",
      role: "insert",
      kind: "Insert",
    });
    expect(variantTag(facts({ ...base, role: "base" }))).toEqual({ text: "Base", role: "base", kind: null });
    // A listing that names no variant gets no tag: NB never guesses one.
    expect(variantTag(facts(base))).toBeNull();
  });
});

describe("NEO-522: where the variant changes", () => {
  const rowsOf = (...cards: Card[]) => sortRows(mergeLines(cards.map((c) => line(c))), null);

  it("marks the last row of each variant's run with the next variant's role", () => {
    const rows = rowsOf(
      card({ number: "1" }),
      card({ number: "2" }),
      card({ number: "3", kind: "parallel", name: "Gold" }),
      card({ number: "4", kind: "insert", name: "Flyers" }),
      card({ number: "5", kind: "insert", name: "Power" }),
      card({ number: "6", kind: "insert", name: "Power" }),
      card({ number: "7", kind: "parallel", name: "Red", insertName: "Power" }),
    );
    expect(variantBreaks(rows)).toEqual([undefined, "parallel", "insert", "insert", undefined, "insertParallel", undefined]);
  });

  it("tells two inserts of the same colour apart by name", () => {
    const rows = rowsOf(card({ number: "N43-1", kind: "insert", name: "N43" }), card({ number: "WP-1", kind: "insert", name: "Wicked Power" }));
    expect(variantBreaks(rows)).toEqual(["insert", undefined]);
  });

  it("gives a run of no role a neutral break, and none to a row with nothing to file by", () => {
    const listed = { sportName: "Baseball", year: 2026, season: "2026", setName: "Topps", cardNumber: "9", variantWord: "SP" };
    const rows = sortRows(mergeLines([line(card({ number: "1" })), line(null, { listed })]), null);
    expect(variantBreaks(rows)).toEqual([null, undefined]);
    expect(variantBreaks(mergeLines([line(null), line(null)]))).toEqual([undefined, undefined]);
  });
});

describe("NEO-509: which NB set a listing joins", () => {
  const nb = (over: Parameters<typeof card>[0]) => line(card(over), { sportCode: "BB" });
  const listed = (over: Partial<ListedCard> = {}): ListedCard => ({
    sportName: "Baseball",
    year: 2026,
    season: "2026",
    setName: "Topps",
    cardNumber: "5",
    role: "base",
    ...over,
  });
  const stray = (l: ListedCard) => line(null, { order: BSC_1, listingTitle: "a listing", sportCode: null, listed: l });
  const joins = (lines: SaleLine[], l: ListedCard) => listedSetFor(l, setsOnList(lines))?.set.id ?? null;

  it("joins by NB's sport id, even when the listing writes the sport's name in another case", () => {
    const lines = [nb({ number: "1", sport: "BASEBALL" })];
    // The card factory ids a sport by its lowercased name.
    expect(joins(lines, listed({ sportId: "baseball", sportName: "Baseball" }))).toBe("s1");
    expect(joins(lines, listed({ sportId: "baseball", sportName: "baseball" }))).toBe("s1");
    // No id at all: the name, folded.
    expect(joins(lines, listed({ sportName: "baseBALL" }))).toBe("s1");
  });

  it("does not join a different sport id that happens to share the name: it gets its own divider", () => {
    const lines = [nb({ number: "1" })];
    expect(joins(lines, listed({ sportId: "some-other-sport-row" }))).toBeNull();
    const s = buildSections([...lines, stray(listed({ sportId: "some-other-sport-row" }))], {}, { sort: null, dir: "asc", groupByOrder: false });
    expect(s.map((x) => x.kind === "set" && [x.title, x.rows.length])).toEqual([
      ["2026 Topps", 1],
      ["2026 Topps", 1],
    ]);
    expect(s.map((x) => x.kind === "set" && Boolean(x.unmatchedTwin))).toEqual([false, true]);
  });

  it("does not join the same name in another year; it files under its own year", () => {
    const lines = [nb({ number: "1", season: "2025" })];
    expect(joins(lines, listed({ year: 2026, season: "2026" }))).toBeNull();
    expect(joins(lines, listed({ year: 2025, season: "2025" }))).toBe("s1");
    const s = buildSections([...lines, stray(listed())], {}, { sort: null, dir: "asc", groupByOrder: false });
    // Newest year first.
    expect(s.map((x) => x.kind === "set" && x.title)).toEqual(["2026 Topps", "2025 Topps"]);
  });

  it("joins a season by the set's start year, and a set name with its season in front", () => {
    const lines = [nb({ number: "1", season: "2023-24", setName: "Prizm" })];
    expect(joins(lines, listed({ year: 2023, season: "2023-24", setName: "2023-24 Prizm" }))).toBe("s1");
    expect(joins(lines, listed({ year: 2023, season: "2023-24", setName: "Prizm" }))).toBe("s1");
  });

  it("does not join on a part of the name: Topps is not Topps Chrome", () => {
    const lines = [nb({ number: "1", setName: "Topps Chrome" })];
    expect(joins(lines, listed({ setName: "Topps" }))).toBeNull();
    expect(joins(lines, listed({ setName: "Chrome" }))).toBeNull();
  });

  it("never joins when two NB sets fit, and a sale that matches no card joins nothing", () => {
    const two = [nb({ number: "1", setId: "a" }), nb({ number: "1", setId: "b" })];
    expect(joins(two, listed())).toBeNull();
    expect(joins([stray(listed())], listed())).toBeNull();
  });
});

describe("NEO-520: a listing named only by its own title", () => {
  const titled = (title: string, over: Partial<ListedCard> = {}): ListedCard => ({ title, ...over });

  it("a listing with no card words is named by its title, trimmed", () => {
    expect(listedTitle(titled("  2024 Topps Chrome #205 Some Player RC  "))).toBe("2024 Topps Chrome #205 Some Player RC");
    expect(listedTitle(titled("   "))).toBe("");
  });

  it("card words win over the title; the title is never mixed in", () => {
    expect(listedTitle(titled("Whole lot of cards", { season: "2021", year: 2021, setName: "Score", cardNumber: "5" }))).toBe("2021 Score #5");
    expect(listedTitle(titled("Whole lot of cards", { players: "Someone" }))).toBe("Someone");
  });

  it("a title-only line files by its title (NEO-590), however much it reads like a set, and never joins an NB set", () => {
    const nb = line(card({ setId: "a", setName: "Topps Chrome", sport: "Baseball", season: "2024", number: "205" }));
    const only = line(null, { order: EBAY_1, listingTitle: "2024 Topps Chrome #205 Some Player", sportCode: null, listed: titled("2024 Topps Chrome #205 Some Player") });
    const sections = buildSections([nb, only], {}, { sort: null, dir: "asc", groupByOrder: false });
    expect(sections.find((x) => x.kind === "cantFind")).toBeUndefined();
    const [set, other] = sections.filter((x) => x.kind === "set");
    expect(set.rows).toHaveLength(1);
    expect(other.title).toBe("Sales Neon Binder didn't list");
    expect(other.rows).toHaveLength(1);
    expect(other.rows[0].card).toBeNull();
    expect(rowFacts(other.rows[0])).toMatchObject({ sportName: "Other", year: 2024, setName: "Topps Chrome", cardNumber: "205", fromTitle: true });
    expect(listedSetFor(only.listed!, setsOnList([nb, only]))).toBeNull();
  });
});

describe("NEO-509: the variant words a listing gives", () => {
  const listed = (over: Partial<ListedCard> = {}): ListedCard => ({
    sportName: "Football",
    year: 2024,
    season: "2024",
    setName: "Score",
    cardNumber: "302",
    ...over,
  });

  it("writes Photo Variation once however the word and the name come", () => {
    const written = (l: Partial<ListedCard>) => listedTitle(listed(l));
    expect(written({ variantWord: "Variation", variantName: "Photo Variation" })).toBe("2024 Score Photo Variation #302");
    expect(written({ variantWord: "variation", variantName: "Photo Variation" })).toBe("2024 Score Photo Variation #302");
    expect(written({ variantWord: "Variation", variantName: "Variation" })).toBe("2024 Score Variation #302");
    expect(written({ variantWord: "Variation" })).toBe("2024 Score Variation #302");
    expect(written({ variantName: "Photo Variation" })).toBe("2024 Score Photo Variation #302");
    expect(written({ role: "base", variantName: "Photo Variation" })).toBe("2024 Score Photo Variation #302");
  });

  it("keeps Variation, SP and Promo whatever the name, and never writes Base for a listing that did not say it", () => {
    for (const word of ["Variation", "SP", "Promo"]) {
      const title = listedTitle(listed({ variantWord: word, variantName: "Gold" }));
      expect(title).toBe(`2024 Score ${word} Gold #302`);
      const facts = rowFacts(mergeLines([line(null, { sportCode: null, listed: listed({ variantWord: word }) })])[0])!;
      expect(facts.role).toBeNull();
      expect(facts.variantWord).toBe(word);
    }
    expect(listedTitle(listed())).not.toMatch(/base/i);
    expect(rowFacts(mergeLines([line(null, { sportCode: null, listed: listed() })])[0])?.role).toBeNull();
  });

  // NEO-509 (found in the adversarial pass): the word collapses into the name only when the name
  // says it as whole words, never as a substring of another word ("SP" inside "Special").
  it("keeps a short word when the name only contains it inside another word", () => {
    // The word is the seller's clue; "Special" does not say SP.
    expect(listedTitle(listed({ variantWord: "SP", variantName: "Gold Special" }))).toBe("2024 Score SP Gold Special #302");
    expect(listedTitle(listed({ variantWord: "SP", variantName: "Gold SPX" }))).toBe("2024 Score SP Gold SPX #302");
    expect(listedTitle(listed({ variantWord: "Promo", variantName: "Promotional Gold" }))).toBe("2024 Score Promo Promotional Gold #302");
  });

  it("collapses a word the name says as whole words, multi-word words and punctuation included", () => {
    const written = (l: Partial<ListedCard>) => listedTitle(listed(l));
    expect(written({ variantWord: "SP", variantName: "Gold SP" })).toBe("2024 Score Gold SP #302");
    expect(written({ variantWord: "sp", variantName: "SP Photo" })).toBe("2024 Score SP Photo #302");
    expect(written({ variantWord: "SP", variantName: "Gold (SP)" })).toBe("2024 Score Gold (SP) #302");
    expect(written({ variantWord: "Photo Variation", variantName: "Gold  photo   variation" })).toBe("2024 Score Gold  photo   variation #302");
    expect(written({ variantWord: "Photo Variation", variantName: "Photo Variations" })).toBe(
      "2024 Score Photo Variation Photo Variations #302",
    );
    expect(written({ variantWord: "1/1", variantName: "Gold 1/1" })).toBe("2024 Score Gold 1/1 #302");
  });

  it("a blank word or name is no word", () => {
    expect(listedVariant(listed({ variantWord: "  ", variantName: " \t " }))).toEqual({ word: null, name: null });
    expect(listedTitle(listed({ variantWord: " ", variantName: "" }))).toBe("2024 Score #302");
  });
});

describe("NEO-509: sale lines that say too little, or oddly", () => {
  const listed = (over: Partial<ListedCard> = {}): ListedCard => ({
    sportName: "Football",
    year: 2024,
    season: "2024",
    setName: "Score",
    cardNumber: "302",
    role: "base",
    ...over,
  });
  const stray = (l: ListedCard) => line(null, { order: BSC_1, listingTitle: "a listing", sportCode: null, listed: l });
  const facts = (l: ListedCard) => rowFacts(mergeLines([stray(l)])[0]);

  it.each([
    ["no year", { year: undefined }],
    ["a year before 1800", { year: 1799 }],
    ["a year after 2100", { year: 2101 }],
    ["a year that is not whole", { year: 2024.5 }],
    ["a year that is NaN", { year: Number.NaN }],
    ["no set", { setName: undefined }],
    ["a blank set", { setName: "   " }],
    ["no number", { cardNumber: undefined }],
    ["a blank number", { cardNumber: "  " }],
    ["no sport", { sportName: undefined }],
    ["a blank sport", { sportName: " " }],
  ] as Array<[string, Partial<ListedCard>]>)("%s: stays out of the walk", (_name, over) => {
    expect(facts(listed(over))).toBeNull();
  });

  it("a year at the edges files", () => {
    expect(facts(listed({ year: 1800, season: "1800" }))?.year).toBe(1800);
    expect(facts(listed({ year: 2100, season: "2100" }))?.year).toBe(2100);
  });

  it("By the Box splits the described from the rest exactly as the list does, whatever mix of order and newness", () => {
    const lines = [
      stray(listed({ cardNumber: "1" })),
      stray(listed({ cardNumber: undefined })),
      stray(listed({ cardNumber: "2" })),
      line(null, { listingTitle: "x", sportCode: null }),
    ];
    lines[0] = { ...lines[0], isNew: true };
    const stops = boxStops(lines, []);
    expect(stops.map((x) => [x.box.id, x.rows.length])).toEqual([
      [NOT_IN_BOX_STOP, 2],
      [CANT_FIND_STOP, 2],
    ]);
    const sections = buildSections(lines, {}, { sort: null, dir: "asc", groupByOrder: false });
    // The list files the described rows too (the new one with the new sales), the same four rows in all.
    expect(sections.flatMap((x) => x.rows).length).toBe(4);
    expect(sections.find((x) => x.kind === "cantFind")?.rows.length).toBe(2);
    expect(sections.find((x) => x.kind === "new")?.rows.length).toBe(1);
  });

  it("Can't find it and Not in a box together hold every sale NB has no card for, and none of the matched", () => {
    const lines = [line(card({ number: "1" }), { spot: { boxId: "b1" } }), stray(listed()), stray(listed({ year: undefined }))];
    const stops = boxStops(lines, [{ id: "b1", name: "Box 1" }]);
    const strays = stops.filter((x) => x.notInBox || x.cantFind).flatMap((x) => x.rows);
    expect(strays.every((r) => r.card === null)).toBe(true);
    expect(strays).toHaveLength(2);
    expect(stops.find((x) => x.box.id === "b1")?.rows.every((r) => r.card !== null)).toBe(true);
  });

  it("the Only not in NB filter keeps a described sale and one that says nothing, and drops the matched, in any search", () => {
    const rows = mergeLines([line(card({ number: "1" })), stray(listed()), stray(listed({ year: undefined })), stray(listed({ players: "Zed" }))]);
    expect(filterRows(rows, { notInNb: true })).toHaveLength(3);
    expect(filterRows(rows, { notInNb: true, text: "zed" })).toHaveLength(1);
    expect(filterRows(rows, { notInNb: true, sport: "sport:football" })).toHaveLength(2);
    expect(filterRows(rows, {})).toHaveLength(4);
    const sections = buildSections([line(card({ number: "1" })), stray(listed()), stray(listed({ year: undefined }))], { notInNb: true }, {
      sort: null,
      dir: "asc",
      groupByOrder: false,
    });
    expect(sections.flatMap((x) => x.rows).every((r) => r.card === null)).toBe(true);
    expect(sections.map((x) => x.kind)).toEqual(["cantFind", "set"]);
  });
});

describe("NEO-509: one total order over cards and listings", () => {
  // A deterministic generator: every combination that could tie or cross.
  function mix(): SaleLine[] {
    const out: SaleLine[] = [];
    const listed = (over: Partial<ListedCard>): ListedCard => ({
      sportName: "Baseball",
      year: 2026,
      season: "2026",
      setName: "Topps",
      cardNumber: "5",
      ...over,
    });
    for (const number of ["1", "10", "2", "TB2"]) out.push(line(card({ number })));
    out.push(line(card({ number: "1", setId: "s2", setName: "topps" })));
    out.push(line(card({ number: "1", sport: "Football", season: "2025" })));
    out.push(line(card({ number: "7", kind: "insert", insertName: "Throwback", name: "Throwback" })));
    out.push(line(card({ number: "7", kind: "parallel", name: "Gold" })));
    for (const role of [undefined, "base", "parallel", "insert"] as const) {
      for (const variantWord of [undefined, "SP", "Variation"]) {
        for (const setName of ["Topps", "TOPPS", "Bowman"]) {
          out.push(
            line(null, {
              sportCode: null,
              listed: listed({ role, variantWord, setName, cardNumber: variantWord ? "5" : "6", variantName: role && role !== "base" ? "Gold" : undefined }),
            }),
          );
        }
      }
    }
    out.push(line(null, { listed: listed({ sportId: "baseball", sportName: "BASEBALL", sportCode: "BB" }) }));
    out.push(line(null, { listed: listed({ sportId: "x", sportName: "Baseball" }) }));
    out.push(line(null, { listed: listed({ year: 2025, season: "2025-26" }) }));
    out.push(line(null, { listed: listed({ year: undefined }) }));
    out.push(line(null, { listed: undefined }));
    return out;
  }

  it("is transitive and antisymmetric over the whole mix", () => {
    const rows = mergeLines(mix());
    const sign = Math.sign;
    for (const a of rows) {
      expect(compareDefault(a, a)).toBe(0);
      for (const b of rows) {
        expect(sign(compareDefault(a, b)) + sign(compareDefault(b, a))).toBe(0);
        if (a !== b) expect(compareDefault(a, b)).not.toBe(0);
        for (const c of rows) {
          if (compareDefault(a, b) <= 0 && compareDefault(b, c) <= 0) expect(compareDefault(a, c)).toBeLessThanOrEqual(0);
        }
      }
    }
  });

  it.each([null, ...SORT_KEYS])("sorting by %s gives the same order whatever order the rows arrive in", (key) => {
    const rows = mergeLines(mix());
    const ids = (r: PickRow[]) => r.map((x) => x.key);
    for (const dir of ["asc", "desc"] as const) {
      const expected = ids(sortRows(rows, key, dir));
      // A fixed set of shuffles (a linear congruential generator, so no flake).
      let seed = 12345;
      const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      for (let round = 0; round < 12; round += 1) {
        const shuffled = [...rows].sort(() => next() - 0.5);
        expect(ids(sortRows(shuffled, key, dir))).toEqual(expected);
      }
    }
  });

  it("keeps every set's rows together in the walk, whatever mix it sorts", () => {
    const sections = buildSections(mix(), {}, { sort: null, dir: "asc", groupByOrder: false }).filter((x) => x.kind === "set");
    const keys = sections.map((x) => x.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("NEO-590: parseListingTitle", () => {
  it("reads a leading year, the set words, and the # token", () => {
    expect(parseListingTitle("2023 Panini Prizm #12 Justin Herbert")).toEqual({ year: 2023, cardNumber: "12", setText: "Panini Prizm" });
  });

  it("files a season under its start year, hyphen or slash", () => {
    expect(parseListingTitle("2023-24 Hoops #5 Someone")).toMatchObject({ year: 2023, setText: "Hoops", cardNumber: "5" });
    expect(parseListingTitle("2023/24 Hoops #5")).toMatchObject({ year: 2023, setText: "Hoops" });
    expect(parseListingTitle("2023/2024 Hoops")).toMatchObject({ year: 2023, setText: "Hoops" });
    // eBay sellers paste an en dash as often as a hyphen.
    expect(parseListingTitle("2023\u201324 Hoops #5")).toMatchObject({ year: 2023, setText: "Hoops", cardNumber: "5" });
  });

  it("keeps a lettered card number whole and trims its trailing punctuation", () => {
    expect(parseListingTitle("2021 Score #RC-12, Justin Fields").cardNumber).toBe("RC-12");
    expect(parseListingTitle("2021 Score # 7 Fields").cardNumber).toBe("7");
  });

  it("a title with no # has an empty card number and the rest as set words", () => {
    expect(parseListingTitle("2020 Topps Update Mike Trout")).toEqual({ year: 2020, cardNumber: "", setText: "Topps Update Mike Trout" });
  });

  it("a title that opens with no year has no year and keeps its whole text", () => {
    expect(parseListingTitle("Topps Chrome #205 Some Player")).toEqual({ year: null, cardNumber: "205", setText: "Topps Chrome" });
  });

  it("skips one leading grader and grade, so a graded slab parses like the raw card", () => {
    const slab = { year: 2018, cardNumber: "280", setText: "Prizm Luka Doncic" };
    expect(parseListingTitle("PSA 10 2018 Prizm Luka Doncic #280")).toEqual(slab);
    expect(parseListingTitle("BGS 9.5 2018 Prizm Luka Doncic #280")).toEqual(slab);
    expect(parseListingTitle("SGC 10 2018 Prizm Luka Doncic #280")).toEqual(slab);
    expect(parseListingTitle("CGC 9 2018 Prizm Luka Doncic #280")).toEqual(slab);
    expect(parseListingTitle("BVG 8 2018 Prizm Luka Doncic #280")).toEqual(slab);
    expect(parseListingTitle("psa 10 2018 Prizm Luka Doncic #280")).toEqual(slab);
    expect(parseListingTitle("PSA10 2018 Prizm Luka Doncic #280")).toEqual(slab);
    expect(parseListingTitle("PSA 10 2023-24 Hoops #5")).toMatchObject({ year: 2023, setText: "Hoops", cardNumber: "5" });
    expect(titleParses("PSA 10 2018 Prizm Luka Doncic #280")).toBe(true);
  });

  it("a slab with no year after its grade does not parse and keeps its whole text, grader included", () => {
    expect(parseListingTitle("PSA 10 Topps Chrome #205 Some Player")).toEqual({
      year: null,
      cardNumber: "205",
      setText: "PSA 10 Topps Chrome",
    });
    expect(parseListingTitle("PSA 10 Kansas City Chiefs Hoodie XL")).toEqual({
      year: null,
      cardNumber: "",
      setText: "PSA 10 Kansas City Chiefs Hoodie XL",
    });
    expect(titleParses("PSA 10 Kansas City Chiefs Hoodie XL")).toBe(false);
    expect(titleParses("PSA 10")).toBe(false);
  });

  it("only one grader+grade pair is skipped, and a year is never taken for a grade", () => {
    expect(parseListingTitle("PSA 10 BGS 9.5 2018 Prizm")).toMatchObject({ year: null });
    expect(parseListingTitle("PSA 2018 Prizm Luka Doncic #280")).toMatchObject({ year: null });
    expect(parseListingTitle("PSA 100 2018 Prizm")).toMatchObject({ year: null });
    expect(parseListingTitle("Graded PSA 10 2018 Prizm")).toMatchObject({ year: null });
  });

  it("a year that is no year (out of range, glued to letters) is not one", () => {
    expect(parseListingTitle("1799 Relic").year).toBeNull();
    expect(parseListingTitle("2021a Relic").year).toBeNull();
    expect(parseListingTitle("21 Relic").year).toBeNull();
  });

  it("collapses whitespace and survives clothing, lot and empty text", () => {
    expect(parseListingTitle("  2022   Bowman \t #7  ")).toEqual({ year: 2022, cardNumber: "7", setText: "Bowman" });
    expect(parseListingTitle("Vintage binder lot of 50")).toEqual({ year: null, cardNumber: "", setText: "Vintage binder lot of 50" });
    expect(parseListingTitle("Mens XL Baseball Jersey #99")).toEqual({ year: null, cardNumber: "99", setText: "Mens XL Baseball Jersey" });
    expect(parseListingTitle("")).toEqual({ year: null, cardNumber: "", setText: "" });
    expect(parseListingTitle("   ")).toEqual({ year: null, cardNumber: "", setText: "" });
  });

  it("a lone year and a bare # do not throw", () => {
    expect(parseListingTitle("2023")).toEqual({ year: 2023, cardNumber: "", setText: "" });
    expect(parseListingTitle("2023 Topps #")).toEqual({ year: 2023, cardNumber: "", setText: "Topps" });
    expect(parseListingTitle("2023 Topps #...")).toMatchObject({ cardNumber: "" });
  });

  it("odd punctuation and accents stay in the set words untouched", () => {
    expect(parseListingTitle("2019 Topps Chrome Sapphire O'Neal Jr. Ramírez #3")).toEqual({
      year: 2019,
      cardNumber: "3",
      setText: "Topps Chrome Sapphire O'Neal Jr. Ramírez",
    });
  });
});

describe("NEO-590: filing a card-less sale by its title", () => {
  const titled = (title: string, sport?: { id: string; name: string; code: string | null } | null): ListedCard => ({
    title,
    ...(sport !== undefined ? { titleSport: sport } : {}),
  });
  const FOOTBALL = { id: "sp-fb", name: "Football", code: "FB" };
  const HOCKEY = { id: "sp-hk", name: "Hockey", code: "HK" };
  const title = (t: string, sport?: typeof FOOTBALL | null) => line(null, { order: EBAY_1, listingTitle: t, sportCode: null, listed: titled(t, sport) });
  const defaults = { sort: null, dir: "asc", groupByOrder: false } as const;

  it("files a sport's title rows in a sport section behind the Sales NB didn't list divider, not under Can't find it", () => {
    const sections = buildSections([title("2023 Prizm #4 A Player", FOOTBALL)], {}, defaults);
    expect(sections.map((s) => s.kind)).toEqual(["set"]);
    expect(sections[0]).toMatchObject({ kind: "set", sportName: "Football", sportCode: "FB", title: "Sales Neon Binder didn't list" });
  });

  it("an untitled sale (and a card-worded listing is not one) stays in Can't find it", () => {
    const sections = buildSections([line(null, { order: EBAY_1, listingTitle: "Unmatched sale", sportCode: null })], {}, defaults);
    expect(sections.map((s) => s.kind)).toEqual(["cantFind"]);
  });

  it("a title with no sport found files under Other", () => {
    const facts = rowFacts(mergeLines([title("Mystery lot", null)])[0]);
    expect(facts).toMatchObject({ sportName: "Other", sportKey: "title:other", year: null, fromTitle: true, sportCode: null });
  });

  it("NEO-590: a title with no leading year files under Other even when the server named an NB team or sport", () => {
    // The store never asks for such a title; a stray answer must not file it under a sport either.
    for (const t of ["Kansas City Chiefs Hoodie XL", "Topps Chrome #205 Patrick Mahomes", "PSA 10 Prizm Justin Herbert", "Lot of 50 football cards"]) {
      const facts = rowFacts(mergeLines([title(t, FOOTBALL)])[0]);
      expect(facts).toMatchObject({ sportName: "Other", sportKey: "title:other", sportCode: null, fromTitle: true });
    }
  });

  it("NEO-590: a graded slab's title (grader and grade, then the year) files under the named sport", () => {
    const facts = rowFacts(mergeLines([title("PSA 10 2023 Panini Prizm #12 Justin Herbert", FOOTBALL)])[0]);
    expect(facts).toMatchObject({ sportName: "Football", sportKey: "sp-fb", sportCode: "FB", year: 2023, setName: "Panini Prizm", cardNumber: "12", fromTitle: true });
  });

  it("NEO-590: a year-led title with a named player files under that sport", () => {
    const facts = rowFacts(mergeLines([title("2023 Panini Prizm #12 Justin Herbert", FOOTBALL)])[0]);
    expect(facts).toMatchObject({ sportName: "Football", sportKey: "sp-fb", sportCode: "FB", year: 2023, setName: "Panini Prizm", cardNumber: "12", fromTitle: true });
  });

  it("NEO-590: a hoodie among sports titles sits in Other, last", () => {
    const sections = buildSections([title("Kansas City Chiefs Hoodie XL", FOOTBALL), title("2024 Prizm #1 A Player", FOOTBALL)], {}, defaults);
    expect(sections.map((s) => s.kind === "set" && s.sportName)).toEqual(["Football", "Other"]);
  });

  it("walks Other last, whatever the sports' names are", () => {
    const rows = mergeLines([title("2020 Zed lot", null), title("2020 A thing", HOCKEY), title("2020 Another", FOOTBALL)]);
    expect(sortRows(rows, null).map((r) => rowFacts(r)!.sportName)).toEqual(["Football", "Hockey", "Other"]);
  });

  it("walks a sport's NB set rows before its title rows, even when the title is newer", () => {
    const nb = line(card({ sport: "Football", season: "2001", number: "1", setId: "old" }));
    const rows = mergeLines([title("2024 Prizm #1 New", FOOTBALL), nb]);
    const sorted = sortRows(rows, null);
    expect(sorted.map((r) => Boolean(r.card))).toEqual([true, false]);
  });

  it("walks title rows newest year first, rows with no year last, then by set text", () => {
    const rows = mergeLines([
      title("Zebra #1", null),
      title("2021 Select #1", FOOTBALL),
      title("2024 Prizm #1", FOOTBALL),
      title("Absolutely #1", null),
      title("2024 Mosaic #1", FOOTBALL),
    ]);
    expect(sortRows(rows, null).map((r) => r.listingTitle)).toEqual([
      "2024 Mosaic #1",
      "2024 Prizm #1",
      "2021 Select #1",
      "Absolutely #1",
      "Zebra #1",
    ]);
  });

  it("is a total order: two title rows compare consistently both ways", () => {
    const [a, b] = mergeLines([title("2024 Prizm #1", FOOTBALL), title("2024 Prizm #2", FOOTBALL)]);
    expect(Math.sign(compareDefault(a, b))).toBe(-Math.sign(compareDefault(b, a)));
  });

  it("a title naming an NB set on the list never joins that set's divider", () => {
    const nb = line(card({ setId: "a", setName: "Topps Chrome", sport: "Football", season: "2024", number: "205" }));
    const only = title("2024 Topps Chrome #205 Some Player", FOOTBALL);
    const sections = buildSections([nb, only], {}, defaults).filter((s) => s.kind === "set");
    expect(sections.map((s) => [s.title, s.rows.length])).toEqual([
      ["2024 Topps Chrome", 1],
      ["Sales Neon Binder didn't list", 1],
    ]);
    expect(sections[0].rows[0].card).not.toBeNull();
  });

  it("title rows of one sport share one divider, other sports get their own", () => {
    const sections = buildSections([title("2024 A #1", FOOTBALL), title("2023 B #1", FOOTBALL), title("2024 C #1", HOCKEY)], {}, defaults);
    expect(sections.map((s) => s.kind === "set" && [s.sportName, s.rows.length])).toEqual([["Football", 2], ["Hockey", 1]]);
  });

  it("boxStops puts title rows under Not in a box, in walking order, and leaves Can't find it for the untitled", () => {
    const stops = boxStops(
      [title("2021 B #1", FOOTBALL), title("2024 A #1", FOOTBALL), line(null, { listingTitle: "Unmatched sale", sportCode: null })],
      [],
    );
    expect(stops.map((s) => s.box.id)).toEqual([NOT_IN_BOX_STOP, CANT_FIND_STOP]);
    expect(stops[0].rows.map((r) => r.listingTitle)).toEqual(["2024 A #1", "2021 B #1"]);
  });

  it("cardFacts is null for a title row and the facts for a card", () => {
    const rows = mergeLines([title("2024 A #1", FOOTBALL), line(card({ number: "1" }))]);
    const [t, c] = [rows.find((r) => !r.card)!, rows.find((r) => r.card)!];
    expect(cardFacts(t)).toBeNull();
    expect(cardFacts(c)).not.toBeNull();
    expect(rowFacts(t)).not.toBeNull();
  });

  it("filtering by text finds a title row by its set words and gives its empty number no '#'", () => {
    const rows = mergeLines([title("2024 Prizm Zork", FOOTBALL)]);
    expect(filterRows(rows, { text: "zork" })).toHaveLength(1);
    expect(filterRows(rows, { text: "#" })).toHaveLength(0);
  });
});

describe("NEO-810: distinctOrders", () => {
  const o = (id: string, venue: string, number: string): PickOrder => ({ id, venue, number });
  const on = (order: PickOrder) => line(null, { order });

  it("lists each order once, by id, in the natural order of its label", () => {
    const orders = distinctOrders([
      on(o("e10", "eBay", "12-10")),
      on(o("b1", "BSC", "88213")),
      on(o("e2", "eBay", "12-2")),
      on(o("e10", "eBay", "12-10")),
      on(o("b1", "BSC", "88213")),
    ]);
    expect(orders.map((x) => x.id)).toEqual(["b1", "e2", "e10"]);
  });

  it("is empty for an empty list", () => {
    expect(distinctOrders([])).toEqual([]);
  });
});
