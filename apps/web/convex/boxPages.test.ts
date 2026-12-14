/**
 * NEO-815 — the big-box readers: `boxPages.boxSectionsState` /
 * `boxSectionList` / `boxSectionPage`, `collectionCatalog.boxSectionLabels`
 * and the visitor's twins in `publicCollection` (`boxSectionsState`,
 * `boxSectionList`, `boxSectionPage`, `boxSectionLabels`, `boxCopy`,
 * `startBoxSort`).
 *
 * The property that matters: a box paged through `boxSectionPage` comes back in
 * the order the small box draws it (the client's `boxRows` for a row, `setFlow`
 * for a box sorted by set), on a generated box with big and small variants, so
 * the merge and its frontier are exercised. Section rows are written by the
 * test's own recount (`buildSections`), so these tests do not depend on the
 * writer: its parity is pinned in the writer's own tests.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { SMALL_STREAM_LINES, BOX_PAGE_LINES, BOX_PAGE_LINES_FALLBACK, BOX_SECTION_LIST_PAGE, readBoxPage } from "./boxPages";
import { insertTestCard } from "../lib/testing/card-row";
import { compareCardNumbers } from "../lib/cards/card-number";
import { compareSectionWalks } from "../lib/collection/box-order";
import { boxRows } from "../app/collection/final/binders/model";
import { setFlow } from "../app/collection/final/binders/setFlow";
import type { Card, Copy, VariantKind } from "../app/collection/final/data/types";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_boxpages_me" };
const THEM = { subject: "collector_boxpages_them" };

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x297a2d39) >>> 0;
    return s / 0x100000000;
  };
}

type T = ReturnType<typeof convexTest>;
type VariantSpec = {
  kind: VariantKind;
  name: string | null;
  insertName: string | null;
  /** Catalog cards in it. */
  cards: number;
  /** Chance the collector holds a card. */
  held: number;
};
type SetSpec = { name: string; year: string; sport: string; variants: VariantSpec[] };

const SPECS: SetSpec[] = [
  {
    name: "Topps Chrome",
    year: "2024",
    sport: "Baseball",
    variants: [
      // Past SMALL_STREAM_LINES lines in the box: a big stream, walked through the catalog.
      { kind: "base", name: null, insertName: null, cards: 420, held: 0.9 },
      { kind: "parallel", name: "Gold Refractor", insertName: null, cards: 60, held: 0.7 },
      { kind: "insert", name: "Future Stars", insertName: null, cards: 40, held: 0.8 },
      { kind: "parallel", name: "Gold", insertName: "Future Stars", cards: 10, held: 1 },
    ],
  },
  {
    name: "Topps Chrome",
    year: "2023",
    sport: "Baseball",
    variants: [
      { kind: "base", name: null, insertName: null, cards: 60, held: 0.8 },
      { kind: "insert", name: "Stars", insertName: null, cards: 12, held: 1 },
    ],
  },
  {
    name: "Prizm",
    year: "2024",
    sport: "Basketball",
    variants: [
      { kind: "base", name: null, insertName: null, cards: 30, held: 0.9 },
      { kind: "parallel", name: "Silver", insertName: null, cards: 30, held: 0.5 },
    ],
  },
  {
    name: "Upper Deck",
    year: "1996",
    sport: "Hockey",
    variants: [{ kind: "base", name: null, insertName: null, cards: 14, held: 1 }],
  },
];

interface World {
  ownerId: string;
  boxId: Id<"collectionContainers">;
  slug: string;
  cards: Map<string, Card>;
  /** Client-side copies, in creation order. */
  copies: Copy[];
  /** card id -> sortOrder as the checklist stamped it. */
  variantOf: Map<string, string>;
}

/** The catalog, one box of lines over it, and the section rows a recount says. */
async function makeWorld(
  t: T,
  seed: number,
  opts: { cardNumbers?: string[]; extraLines?: number; crowdRow?: number } = {},
): Promise<World> {
  const next = rng(seed);
  const me = t.withIdentity(ME);
  const { containerId: boxId } = await me.mutation(api.collectionContainers.create, { kind: "box", name: "Big box" });
  const made = await t.run(async (ctx) => {
    const NOW = 1_700_000_000_000;
    const row = async (level: Doc<"selectorOptions">["level"], value: string, parentId?: Id<"selectorOptions">, extra: Record<string, unknown> = {}) => {
      const id = await ctx.db.insert("selectorOptions", {
        level,
        value,
        platformData: {},
        isCustom: false,
        children: [],
        ...(parentId ? { parentId } : {}),
        lastUpdated: NOW,
        ...extra,
      } as never);
      return id;
    };
    const sports = new Map<string, Id<"selectorOptions">>();
    const cards = new Map<string, Card>();
    const copies: Copy[] = [];
    const variantOf = new Map<string, string>();
    const container = (await ctx.db.get(boxId))!;
    const ownerId = container.ownerId;
    let copyN = 0;
    for (const spec of SPECS) {
      let sportId = sports.get(spec.sport);
      if (!sportId) {
        sportId = await row("sport", spec.sport, undefined, { hasCards: true });
        sports.set(spec.sport, sportId);
      }
      const yearId = await row("year", spec.year, sportId, { hasCards: true });
      const brandId = await row("manufacturer", "Topps", yearId, { hasCards: true });
      const setId = await row("setName", spec.name, brandId);
      const types = new Map<string, Id<"selectorOptions">>();
      const typeOf = async (title: string) => {
        let id = types.get(title);
        if (!id) {
          id = await row("variantType", title, setId, { cardCount: 1 });
          types.set(title, id);
        }
        return id;
      };
      const inserts = new Map<string, Id<"selectorOptions">>();
      for (const v of spec.variants) {
        let variantId: Id<"selectorOptions">;
        if (v.kind === "base") variantId = await typeOf("Base");
        else if (v.kind === "insert") {
          variantId = await row("insert", v.name!, await typeOf("Inserts"), { cardCount: 1 });
          inserts.set(v.name!, variantId);
        } else if (v.insertName) {
          variantId = await row("parallel", v.name!, inserts.get(v.insertName)!, { cardCount: 1 });
        } else variantId = await row("insert", v.name!, await typeOf("Parallels"), { cardCount: 1 });

        // The checklist's own order: numbers sorted with the checklist's comparator.
        const pool = opts.cardNumbers ?? [];
        const numbers: string[] = [];
        for (let i = 0; i < v.cards; i++) numbers.push(pool.length ? pool[i % pool.length] + (i >= pool.length ? `-${i}` : "") : String(i * 3 + 1 + Math.floor(next() * 3)));
        // Shuffle insertion order so creation time is not the number order.
        const shuffled = numbers.map((n) => ({ n, r: next() })).sort((a, b) => a.r - b.r).map((x) => x.n);
        const byNumber = [...new Set(shuffled)].sort(compareCardNumbers);
        const sortOf = new Map(byNumber.map((n, i) => [n, i]));
        const variantRef = {
          id: variantId as string,
          kind: v.kind,
          name: v.kind === "base" ? null : v.name,
          insertName: v.insertName,
          displayName: null,
          insertDisplayName: null,
          printRun: null,
          order: 0,
          path: { typeId: "t", variantId: null, subVariantId: null },
          finish: { kind: "standard" as const },
        };
        const setRef = {
          id: setId as string,
          name: spec.name,
          season: spec.year,
          year: Number.parseInt(spec.year, 10),
          brand: { id: "b", name: "Topps" },
          sport: { id: sportId as string, name: spec.sport },
        };
        for (const n of [...new Set(shuffled)]) {
          const cardId = await insertTestCard(ctx, {
            selectorOptionId: variantId,
            cardNumber: n,
            cardName: n,
            playerIds: [],
            platformData: {},
            isCustom: false,
            sortOrder: sortOf.get(n)!,
            lastUpdated: 0,
          } as never);
          variantOf.set(cardId, variantId);
          cards.set(cardId, {
            id: cardId,
            set: setRef,
            variant: variantRef,
            cardNumber: n,
            players: [],
            teams: [],
            printRun: null,
            unnumberedPrintRun: null,
            features: [],
            cardVariation: null,
            isVariation: false,
            sortOrder: sortOf.get(n)!,
            finish: { kind: "standard" },
          } as Card);
          if (next() > v.held) continue;
          const lines = next() < 0.1 ? 2 : 1;
          for (let k = 0; k < lines; k++) {
            const drawn = next() < 0.12 ? undefined : Math.floor(next() * 5);
            // `crowdRow`: the first set's Base all in one row, past SMALL_STREAM_LINES there (a big stream in row mode).
            const slot = opts.crowdRow !== undefined && spec === SPECS[0] && v === spec.variants[0] ? opts.crowdRow : drawn;
            const copyId = await ctx.db.insert("collectionCopies", {
              ownerId,
              cardId,
              setId,
              variantId,
              homeId: boxId,
              ...(slot !== undefined ? { slot } : {}),
              quantity: 1 + Math.floor(next() * 3),
              // A second line of a card differs by condition, as a real second line does.
              ...(k === 1 ? { condition: "Near Mint" as const } : {}),
              lastUpdated: NOW,
            } as never);
            copies.push({ id: copyId, cardId, homeId: boxId, quantity: 1, ...(slot !== undefined ? { slot } : {}) } as unknown as Copy);
            copyN += 1;
          }
        }
      }
    }
    void copyN;
    await writeSections(ctx, ownerId, boxId);
    const slug = (await ctx.db.get(boxId))!.slug ?? "";
    // Only plain values cross `t.run`: the maps are rebuilt on this side.
    return { ownerId, boxId, slug, cards: [...cards.values()], copies, variantOf: [...variantOf.entries()] };
  });
  return {
    ownerId: made.ownerId,
    boxId: made.boxId,
    slug: made.slug,
    cards: new Map(made.cards.map((c) => [c.id as string, c])),
    copies: made.copies,
    variantOf: new Map(made.variantOf),
  };
}

/** What a recount of the box says, written as the section rows, and the box marked built. */
async function writeSections(
  ctx: { db: import("convex/server").GenericDatabaseWriter<import("convex/server").DataModelFromSchemaDefinition<typeof schema>> },
  ownerId: string,
  homeId: Id<"collectionContainers">,
) {
  const lines = await ctx.db.query("collectionCopies").withIndex("by_owner_home_slot", (q) => q.eq("ownerId", ownerId).eq("homeId", homeId)).collect();
  const old = await ctx.db.query("collectionBoxSections").withIndex("by_owner_home_slot_set_variant", (q) => q.eq("ownerId", ownerId).eq("homeId", homeId)).collect();
  for (const o of old) await ctx.db.delete(o._id);
  const counts = new Map<string, { slot?: number; setId?: Id<"selectorOptions">; variantId?: Id<"selectorOptions">; lines: number; copies: number }>();
  for (const l of lines) {
    const key = `${l.slot ?? ""}|${l.setId ?? ""}|${l.variantId ?? ""}`;
    const entry = counts.get(key) ?? { slot: l.slot, setId: l.setId, variantId: l.variantId, lines: 0, copies: 0 };
    entry.lines += 1;
    entry.copies += l.quantity;
    counts.set(key, entry);
  }
  for (const c of counts.values()) {
    await ctx.db.insert("collectionBoxSections", {
      ownerId,
      homeId,
      ...(c.slot !== undefined ? { slot: c.slot } : {}),
      ...(c.setId ? { setId: c.setId } : {}),
      ...(c.variantId ? { variantId: c.variantId } : {}),
      lines: c.lines,
      copies: c.copies,
      lastUpdated: 0,
    });
  }
  const rows = Array.from({ length: 5 }, () => ({ lines: 0, copies: 0 }));
  const unplaced = { lines: 0, copies: 0 };
  for (const l of lines) {
    const at = l.slot === undefined ? unplaced : rows[l.slot];
    at.lines += 1;
    at.copies += l.quantity;
  }
  const version = ((await ctx.db.get(homeId))!.sections?.version ?? 0) + 1;
  await ctx.db.patch(homeId, {
    sections: { state: "built", rows, unplaced, version },
    count: { lines: lines.length, copies: lines.reduce((n, l) => n + l.quantity, 0) },
  });
}

type Section = { slot: number | null; setId: string | null; variantId: string | null; lines: number; copies: number };

/** Every page of a box's section list, read the way the desk reads it on demand. */
async function listSections(caller: ReturnType<T["withIdentity"]>, boxId: string): Promise<{ sections: Section[]; pages: number; version: number | null }> {
  const sections: Section[] = [];
  let cursor: string | null = null;
  let version: number | null = null;
  for (let pages = 1; pages < 50; pages++) {
    const page: Awaited<ReturnType<typeof caller.query<typeof api.boxPages.boxSectionList>>> = await caller.query(api.boxPages.boxSectionList, { containerId: boxId, cursor });
    if (!page) throw new Error("not the caller's box");
    if (pages > 1) expect(page.version).toBe(version);
    version = page.version;
    sections.push(...page.sections);
    if (page.done) return { sections, pages, version };
    cursor = page.cursor;
  }
  throw new Error("never finished");
}

type PileArg = { kind: "row"; slot: number | null } | { kind: "section"; setId: string | null; variantId: string | null };

/** Every page of a pile, concatenated; the copy ids and how many pages it took. */
async function readPile(
  caller: ReturnType<T["withIdentity"]>,
  boxId: string,
  pile: PileArg,
  numItems: number,
  fromSet?: string,
): Promise<{ ids: string[]; cardIds: string[]; pages: number; sizes: number[] }> {
  const ids: string[] = [];
  const cardIds: string[] = [];
  const sizes: number[] = [];
  let cursor: string | null = null;
  let pages = 0;
  for (; pages < 400; ) {
    const page: Awaited<ReturnType<typeof caller.query<typeof api.boxPages.boxSectionPage>>> = await caller.query(api.boxPages.boxSectionPage, {
      containerId: boxId,
      pile,
      cursor,
      numItems,
      ...(fromSet && pages === 0 ? { fromSet } : {}),
    });
    pages += 1;
    ids.push(...page.copies.map((c) => c._id as string));
    cardIds.push(...page.copies.map((c) => c.cardId as string));
    sizes.push(page.copies.length);
    if (page.done) return { ids, cardIds, pages, sizes };
    expect(page.cursor).not.toBeNull();
    cursor = page.cursor;
  }
  throw new Error("never finished");
}

const slotsOf = [0, 1, 2, 3, 4, null] as const;

/** The client's rows over the world's copies (production's `boxRows`), as copy ids. */
function clientRows(world: World, cut?: (card: Card) => boolean): Record<string, string[]> {
  const { rows, unsorted } = boxRows(world.copies, world.cards);
  const pick = (list: Copy[]) => list.filter((c) => !cut || cut(world.cards.get(c.cardId)!)).map((c) => c.id as string);
  return { "0": pick(rows[0]), "1": pick(rows[1]), "2": pick(rows[2]), "3": pick(rows[3]), "4": pick(rows[4]), none: pick(unsorted) };
}

describe("boxSectionPage: row mode reads in the order the small box is drawn", () => {
  test("every row, paged by 200, by 37 and by 1, equals the client's boxRows on a generated box", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 7);
    expect(world.copies.length).toBeGreaterThan(SMALL_STREAM_LINES * 2);
    const me = t.withIdentity(ME);
    const expected = clientRows(world);
    for (const slot of slotsOf) {
      const want = expected[slot === null ? "none" : String(slot)];
      const full = await readPile(me, world.boxId, { kind: "row", slot }, 200);
      expect(full.ids).toEqual(want);
      expect(Math.max(...full.sizes)).toBeLessThanOrEqual(BOX_PAGE_LINES + 2);
      const odd = await readPile(me, world.boxId, { kind: "row", slot }, 37);
      expect(odd.ids).toEqual(want);
      expect(odd.pages).toBeGreaterThanOrEqual(full.pages);
      expect(Math.max(...odd.sizes)).toBeLessThanOrEqual(39);
    }
    // One row, a line at a time: the cursor alone carries the place.
    const slow = await readPile(me, world.boxId, { kind: "row", slot: 2 }, 1);
    expect(slow.ids).toEqual(expected["2"]);
  }, 300_000);

  test("a row holding more than SMALL_STREAM_LINES of one variant walks it through the catalog, and still equals boxRows", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 19, { crowdRow: 2 });
    const me = t.withIdentity(ME);
    const crowded = world.copies.filter((c) => c.slot === 2 && world.cards.get(c.cardId)!.variant.kind === "base" && world.cards.get(c.cardId)!.set.year === 2024);
    expect(crowded.length).toBeGreaterThan(SMALL_STREAM_LINES);
    const expected = clientRows(world);
    for (const slot of slotsOf) {
      const want = expected[slot === null ? "none" : String(slot)];
      expect((await readPile(me, world.boxId, { kind: "row", slot }, 200)).ids).toEqual(want);
      expect((await readPile(me, world.boxId, { kind: "row", slot }, 37)).ids).toEqual(want);
    }
  }, 300_000);

  test("a pile's lines are exactly what its section rows count", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 11);
    const me = t.withIdentity(ME);
    const state = await me.query(api.boxPages.boxSectionsState, { containerId: world.boxId });
    expect(state?.state).toBe("built");
    if (state?.state !== "built") return;
    const sections = await listSections(me, world.boxId);
    expect(state.rows.map((r) => r.slot)).toEqual([0, 1, 2, 3, 4, null]);
    for (const slot of slotsOf) {
      const counted = sections.sections.filter((s) => s.slot === slot).reduce((n, s) => n + s.lines, 0);
      const read = await readPile(me, world.boxId, { kind: "row", slot }, 200);
      expect(read.ids).toHaveLength(counted);
      // The subscribed totals say the same, from the box document alone.
      expect(state.rows.find((r) => r.slot === slot)!.lines).toBe(counted);
    }
  }, 300_000);

  test("fromSet starts a row at that set and reads to the end", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 13);
    const me = t.withIdentity(ME);
    const want = clientRows(world);
    const sets = [...new Set([...world.cards.values()].map((c) => c.set.id))];
    for (const setId of sets) {
      const setCard = [...world.cards.values()].find((c) => c.set.id === setId)!;
      // The client's row from this set on.
      const key = (c: Card) => c.set;
      const startsAt = (ids: string[]) => {
        const at = ids.findIndex((id) => {
          const card = world.cards.get(world.copies.find((c) => c.id === id)!.cardId)!;
          return key(card).id === setId;
        });
        return at < 0 ? [] : ids.slice(at);
      };
      const row = await readPile(me, world.boxId, { kind: "row", slot: 1 }, 200, setId);
      expect(row.ids).toEqual(startsAt(want["1"]));
      expect(setCard.set.id).toBe(setId);
    }
  }, 300_000);

  test("private cards come after every NB set, in both modes, and are listed as own card ids", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 17);
    const me = t.withIdentity(ME);
    const firstCard = [...world.cards.values()][0];
    const privateCardIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const asked = await me.mutation(api.collectionRequests.requestCard, {
        setId: firstCard.set.id,
        variantId: firstCard.variant.id,
        cardNumber: `#9${i}`,
        player: `Own ${i}`,
      });
      privateCardIds.push(asked.privateCardId);
    }
    const privateIds = await t.run(async (ctx) => {
      const out: string[] = [];
      for (const cardId of privateCardIds) {
        const copyId = await ctx.db.insert("collectionCopies", {
          ownerId: world.ownerId,
          cardId: cardId as Id<"privateCards">,
          homeId: world.boxId,
          slot: 1,
          quantity: 1,
          lastUpdated: 0,
        } as never);
        out.push(copyId);
      }
      await writeSections(ctx, world.ownerId, world.boxId);
      return out;
    });
    const row = await readPile(me, world.boxId, { kind: "row", slot: 1 }, 200);
    const tail = row.ids.slice(-3);
    expect(tail).toEqual(privateIds);
    const first = await me.query(api.boxPages.boxSectionPage, { containerId: world.boxId, pile: { kind: "row", slot: 1 }, cursor: null, numItems: 10_000 });
    expect(first.copies.length).toBeLessThanOrEqual(BOX_PAGE_LINES + 2);
    const sectionPile = await readPile(me, world.boxId, { kind: "section", setId: null, variantId: null }, 200);
    // The private section is every row's private lines: slot 1's three.
    expect(sectionPile.ids).toEqual(privateIds);
    const own = await me.query(api.boxPages.boxSectionPage, { containerId: world.boxId, pile: { kind: "section", setId: null, variantId: null }, cursor: null, numItems: 200 });
    expect(own.ownCardIds).toHaveLength(3);
    expect(own.cards).toEqual([]);
  }, 300_000);

  test("a variation sorts after its regular card (the checklist's own order) and a same-number pair is never lost", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity(ME);
    const { containerId: boxId } = await me.mutation(api.collectionContainers.create, { kind: "box", name: "Pair" });
    const ids = await t.run(async (ctx) => {
      const owner = (await ctx.db.get(boxId))!.ownerId;
      const row = (level: string, value: string, parentId?: Id<"selectorOptions">) =>
        ctx.db.insert("selectorOptions", { level, value, platformData: {}, isCustom: false, children: [], ...(parentId ? { parentId } : {}), lastUpdated: 0 } as never);
      const sport = await row("sport", "Baseball");
      const year = await row("year", "2024", sport);
      const brand = await row("manufacturer", "Topps", year);
      const set = await row("setName", "Pair Set", brand);
      const base = await row("variantType", "Base", set);
      const mk = async (n: string, sortOrder: number, variation?: string) =>
        insertTestCard(ctx, { selectorOptionId: base, cardNumber: n, cardName: n, playerIds: [], platformData: {}, isCustom: false, sortOrder, lastUpdated: 0, ...(variation ? { cardVariation: variation } : {}) } as never);
      const c1 = await mk("1", 0);
      const c1v = await mk("1", 1, "Sliding");
      const c2 = await mk("2", 2);
      const lines: string[] = [];
      for (const cardId of [c2, c1v, c1]) {
        lines.push(await ctx.db.insert("collectionCopies", { ownerId: owner, cardId, setId: set, variantId: base, homeId: boxId, slot: 0, quantity: 1, lastUpdated: 0 } as never));
      }
      await writeSections(ctx, owner, boxId);
      return { c1, c1v, c2 };
    });
    const read = await readPile(me, boxId, { kind: "row", slot: 0 }, 200);
    const page = await me.query(api.boxPages.boxSectionPage, { containerId: boxId, pile: { kind: "row", slot: 0 }, cursor: null, numItems: 200 });
    expect(page.copies.map((c) => c.cardId)).toEqual([ids.c1, ids.c1v, ids.c2]);
    expect(read.ids).toHaveLength(3);
  });
});

/**
 * A row of `sets` sets, one Base variant, one card and one line each, all in
 * row `slot`. The names are drawn out of creation order, so the order a row is
 * read in (year, name) is not the order the section rows sit in the index.
 */
async function makeCrowdedRow(t: T, sets: number, slot: number): Promise<World> {
  const next = rng(91);
  const me = t.withIdentity(ME);
  const { containerId: boxId } = await me.mutation(api.collectionContainers.create, { kind: "box", name: "Crowded box" });
  const made = await t.run(async (ctx) => {
    const NOW = 1_700_000_000_000;
    const row = async (level: Doc<"selectorOptions">["level"], value: string, parentId?: Id<"selectorOptions">, extra: Record<string, unknown> = {}) =>
      await ctx.db.insert("selectorOptions", {
        level,
        value,
        platformData: {},
        isCustom: false,
        children: [],
        ...(parentId ? { parentId } : {}),
        lastUpdated: NOW,
        ...extra,
      } as never);
    const ownerId = (await ctx.db.get(boxId))!.ownerId;
    const sportId = await row("sport", "Baseball", undefined, { hasCards: true });
    const years = new Map<string, Id<"selectorOptions">>();
    const cards: Card[] = [];
    const copies: Copy[] = [];
    const order = Array.from({ length: sets }, (_, i) => ({ i, r: next() })).sort((a, b) => a.r - b.r).map((x) => x.i);
    for (const i of order) {
      const year = String(2000 + (i % 3));
      let yearId = years.get(year);
      if (!yearId) {
        yearId = await row("year", year, sportId, { hasCards: true });
        years.set(year, yearId);
      }
      const name = `Crowd ${String(i).padStart(5, "0")}`;
      const setId = await row("setName", name, yearId);
      const variantId = await row("variantType", "Base", setId, { cardCount: 1 });
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: variantId,
        cardNumber: "1",
        cardName: "1",
        playerIds: [],
        platformData: {},
        isCustom: false,
        sortOrder: 0,
        lastUpdated: 0,
      } as never);
      cards.push({
        id: cardId,
        set: { id: setId as string, name, season: year, year: Number.parseInt(year, 10), brand: { id: "b", name: "Topps" }, sport: { id: sportId as string, name: "Baseball" } },
        variant: {
          id: variantId as string,
          kind: "base",
          name: null,
          insertName: null,
          displayName: null,
          insertDisplayName: null,
          printRun: null,
          order: 0,
          path: { typeId: "t", variantId: null, subVariantId: null },
          finish: { kind: "standard" as const },
        },
        cardNumber: "1",
        players: [],
        teams: [],
        printRun: null,
        unnumberedPrintRun: null,
        features: [],
        cardVariation: null,
        isVariation: false,
        sortOrder: 0,
        finish: { kind: "standard" },
      } as unknown as Card);
      const copyId = await ctx.db.insert("collectionCopies", { ownerId, cardId, setId, variantId, homeId: boxId, slot, quantity: 1, lastUpdated: NOW } as never);
      copies.push({ id: copyId, cardId, homeId: boxId, quantity: 1, slot } as unknown as Copy);
    }
    await writeSections(ctx, ownerId, boxId);
    return { ownerId, slug: (await ctx.db.get(boxId))!.slug ?? "", cards, copies };
  });
  return {
    ownerId: made.ownerId,
    boxId,
    slug: made.slug,
    cards: new Map(made.cards.map((c) => [c.id as string, c])),
    copies: made.copies,
    variantOf: new Map(),
  };
}

describe("boxSectionPage: a row with more section rows than a read takes leaves no set out", () => {
  test("a row of 3,100 sets (past the old 3,000-row read) pages every line exactly once, in boxRows order", async () => {
    const t = convexTest(schema, modules);
    const world = await makeCrowdedRow(t, 3100, 1);
    const me = t.withIdentity(ME);
    const sections = await listSections(me, world.boxId);
    expect(sections.sections.filter((s) => s.slot === 1)).toHaveLength(3100);
    const want = clientRows(world)["1"];
    expect(want).toHaveLength(3100);
    const read = await readPile(me, world.boxId, { kind: "row", slot: 1 }, 200);
    expect(new Set(read.ids).size).toBe(read.ids.length);
    expect(read.ids).toHaveLength(3100);
    expect(read.ids).toEqual(want);
  }, 600_000);

  test("reading a row's sections a few at a time, whatever the chunk, gives the same pages as boxRows", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 7);
    const want = clientRows(world);
    for (const chunk of [0, 1, 2, 3, 5, 1000]) {
      for (const slot of [2, null] as const) {
        const ids: string[] = [];
        let cursor: string | null = null;
        for (let pages = 0; pages < 400; pages++) {
          const at: string | null = cursor;
          const page = await t.run(async (ctx) => {
            const home = (await ctx.db.get(world.boxId))!;
            return await readBoxPage(ctx, home, { pile: { kind: "row", slot }, cursor: at, numItems: 37 }, BOX_PAGE_LINES, undefined, chunk);
          });
          ids.push(...page.groups.flatMap((g) => g.copies.map((c) => c._id as string)));
          if (page.done) break;
          cursor = page.cursor;
        }
        expect(ids).toEqual(want[slot === null ? "none" : String(slot)]);
      }
    }
  }, 300_000);
});

describe("boxSectionPage: section mode reads one variant in the box's flow order", () => {
  test("sections in walk order, each paged, equal setFlow's copy order on a generated box", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 23);
    const me = t.withIdentity(ME);
    const sections = await listSections(me, world.boxId);
    // Sections across rows, one per (set, variant), ordered by the walk keys the labels carry.
    const variants = [...new Set(sections.sections.filter((s) => s.variantId).map((s) => s.variantId as string))];
    const labels = await me.query(api.collectionCatalog.boxSectionLabels, { variantIds: variants });
    expect(labels).toHaveLength(variants.length);
    const ordered = [...labels].sort((a, b) =>
      compareSectionWalks(
        { walk: a.walk as never, variantId: a.variantId },
        { walk: b.walk as never, variantId: b.variantId },
      ),
    );
    const sectionOf = (variantId: string) => sections.sections.find((s) => s.variantId === variantId)!;
    const got: string[] = [];
    for (const label of ordered) {
      const s = sectionOf(label.variantId);
      const read = await readPile(me, world.boxId, { kind: "section", setId: s.setId, variantId: s.variantId }, 200);
      got.push(...read.cardIds);
    }
    const want = setFlow(world.copies, world.cards)
      .filter((tile) => tile.kind === "copy")
      .map((tile) => (tile.kind === "copy" ? (tile.copy.cardId as string) : ""));
    expect(got).toEqual(want);
  }, 300_000);

  test("a section's lines are the variant's, across every row, and it pages to its end by 19", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 29);
    const me = t.withIdentity(ME);
    const sections = await listSections(me, world.boxId);
    const big = [...new Map(sections.sections.filter((s) => s.variantId).map((s) => [s.variantId, s])).values()];
    for (const s of big.slice(0, 6)) {
      const counted = sections.sections.filter((x) => x.variantId === s.variantId).reduce((n, x) => n + x.lines, 0);
      const read = await readPile(me, world.boxId, { kind: "section", setId: s.setId, variantId: s.variantId }, 19);
      expect(read.ids).toHaveLength(counted);
      const sorted = read.cardIds.map((id) => world.cards.get(id)!.sortOrder);
      expect([...sorted].sort((a, b) => a - b)).toEqual(sorted);
    }
  }, 300_000);
});

describe("boxSectionsState and boxSectionList: the subscribed read is the box alone; the list pages on demand", () => {
  test("the subscribed state reads one document however many section rows the box has, and the list pages through them all", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity(ME);
    const { containerId: boxId } = await me.mutation(api.collectionContainers.create, { kind: "box", name: "Wide" });
    // More section rows than one list page holds (ids only: the list never reads the lines).
    const total = BOX_SECTION_LIST_PAGE + 250;
    await t.run(async (ctx) => {
      const ownerId = (await ctx.db.get(boxId))!.ownerId;
      const parent = await ctx.db.insert("selectorOptions", { level: "setName", value: "S", platformData: {}, isCustom: false, children: [], lastUpdated: 0 } as never);
      for (let i = 0; i < total; i++) {
        const variantId = await ctx.db.insert("selectorOptions", { level: "insert", value: `V${i}`, parentId: parent, platformData: {}, isCustom: false, children: [], lastUpdated: 0 } as never);
        await ctx.db.insert("collectionBoxSections", { ownerId, homeId: boxId, slot: i % 5, setId: parent, variantId, lines: 1, copies: 1, lastUpdated: 0 });
      }
    });
    // The subscribed read answers from the box document: rows written behind its back do not show,
    // so it never read them (its sums are the writer's, pinned by expectSectionsMatchRecount).
    const state = await me.query(api.boxPages.boxSectionsState, { containerId: boxId });
    const zero = { lines: 0, copies: 0 };
    expect(state).toEqual({
      state: "built",
      rows: [0, 1, 2, 3, 4].map((slot) => ({ slot, ...zero })).concat([{ slot: null as never, ...zero }]),
      version: 0,
    });
    const listed = await listSections(me, boxId);
    expect(listed.pages).toBe(2);
    expect(listed.sections).toHaveLength(total);
    expect(new Set(listed.sections.map((s) => s.variantId)).size).toBe(total);
  });

  test("version moves with a write to the box's lines, so the desk knows to read the list again", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 71);
    const me = t.withIdentity(ME);
    const before = await me.query(api.boxPages.boxSectionsState, { containerId: world.boxId });
    if (before?.state !== "built") throw new Error("not built");
    const line = world.copies.find((c) => c.slot === 0)!;
    await me.mutation(api.collection.placeCopy, { copyId: line.id as Id<"collectionCopies">, slot: 3 });
    const after = await me.query(api.boxPages.boxSectionsState, { containerId: world.boxId });
    if (after?.state !== "built") throw new Error("not built");
    expect(after.version).toBeGreaterThan(before.version);
    const rowOf = (s: typeof before, slot: number) => s.rows.find((r) => r.slot === slot)!;
    expect(rowOf(after, 0).lines).toBe(rowOf(before, 0).lines - 1);
    expect(rowOf(after, 3).lines).toBe(rowOf(before, 3).lines + 1);
    expect((await listSections(me, world.boxId)).version).toBe(after.version);
  }, 300_000);
});

describe("collectionCatalog.boxSectionLabels", () => {
  test("a Display Name stands in for the full name in the divider text, and the walk keys carry the full names", async () => {
    const t = convexTest(schema, modules);
    const me = t.withIdentity(ME);
    const ids = await t.run(async (ctx) => {
      const row = (level: string, value: string, parentId?: Id<"selectorOptions">, extra: Record<string, unknown> = {}) =>
        ctx.db.insert("selectorOptions", { level, value, platformData: {}, isCustom: false, children: [], ...(parentId ? { parentId } : {}), lastUpdated: 0, ...extra } as never);
      const sport = await row("sport", "Baseball");
      const year = await row("year", "1996-97", sport);
      const brand = await row("manufacturer", "Topps", year);
      const set = await row("setName", "Chrome", brand, { features: { season: "1996-97" } });
      const base = await row("variantType", "Base", set);
      const inserts = await row("variantType", "Inserts", set);
      const anime = await row("insert", "Anime Series One", inserts, { metadata: { displayName: "Anime" } });
      const kanji = await row("parallel", "Anime Series One Kanji", anime, { metadata: { displayName: "Anime Kanji" } });
      return { base, anime, kanji, set };
    });
    const labels = await me.query(api.collectionCatalog.boxSectionLabels, { variantIds: [ids.base, ids.anime, ids.kanji] });
    expect(labels.map((l) => l.role)).toEqual(["base", "insert", "insertParallel"]);
    expect(labels.map((l) => l.variantText)).toEqual([null, "Anime", "Anime Kanji"]);
    expect(labels.every((l) => l.setText === "1996-97 Chrome")).toBe(true);
    // The order keys read NB's full names, never a Display Name.
    expect(labels[1].walk.variantName).toBe("Anime Series One");
    expect(labels[2].walk).toMatchObject({ variantGroup: "Anime Series One", variantSub: 1, variantName: "Anime Series One Anime Series One Kanji", year: 1996, setKey: ids.set });
  });
});

describe("access and edges", () => {
  test("signed-out callers are refused; another collector's box and a bad id read as nothing", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 31);
    const them = t.withIdentity(THEM);
    await expect(t.query(api.boxPages.boxSectionsState, { containerId: world.boxId })).rejects.toThrow(/Not authenticated/);
    await expect(t.query(api.boxPages.boxSectionList, { containerId: world.boxId, cursor: null })).rejects.toThrow(/Not authenticated/);
    await expect(
      t.query(api.boxPages.boxSectionPage, { containerId: world.boxId, pile: { kind: "row", slot: 0 }, cursor: null, numItems: 10 }),
    ).rejects.toThrow(/Not authenticated/);
    expect(await them.query(api.boxPages.boxSectionsState, { containerId: world.boxId })).toBeNull();
    expect(await them.query(api.boxPages.boxSectionList, { containerId: world.boxId, cursor: null })).toBeNull();
    const foreign = await them.query(api.boxPages.boxSectionPage, { containerId: world.boxId, pile: { kind: "row", slot: 0 }, cursor: null, numItems: 10 });
    expect(foreign).toEqual({ copies: [], cards: [], ownCardIds: [], cursor: null, done: true });
    const me = t.withIdentity(ME);
    expect(await me.query(api.boxPages.boxSectionsState, { containerId: "nope" })).toBeNull();
    expect(await me.query(api.boxPages.boxSectionList, { containerId: "nope", cursor: null })).toBeNull();
    const bad = await me.query(api.boxPages.boxSectionPage, { containerId: "nope", pile: { kind: "row", slot: 0 }, cursor: null, numItems: 10 });
    expect(bad.done).toBe(true);
    await expect(t.query(api.collectionCatalog.boxSectionLabels, { variantIds: [] })).rejects.toThrow(/Not authenticated/);
  });

  test("a box whose sections are not built reads as an empty finished page, and says it is absent or building", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 37);
    const me = t.withIdentity(ME);
    await t.run(async (ctx) => ctx.db.patch(world.boxId, { sections: undefined }));
    expect(await me.query(api.boxPages.boxSectionsState, { containerId: world.boxId })).toEqual({ state: "absent" });
    expect(await me.query(api.boxPages.boxSectionList, { containerId: world.boxId, cursor: null })).toEqual({
      sections: [],
      version: null,
      cursor: null,
      done: true,
    });
    const empty = await me.query(api.boxPages.boxSectionPage, { containerId: world.boxId, pile: { kind: "row", slot: 0 }, cursor: null, numItems: 10 });
    expect(empty.done).toBe(true);
    expect(empty.copies).toEqual([]);
    // Mid-build, the walk has counted every line (its sums are the recount's).
    await t.run(async (ctx) => {
      await writeSections(ctx, world.ownerId, world.boxId);
      const built = (await ctx.db.get(world.boxId))!.sections!;
      await ctx.db.patch(world.boxId, {
        sections: { ...built, state: "building", token: "x", phase: "walk", slot: 1, time: 0, lastTime: Date.now() },
      });
    });
    const building = await me.query(api.boxPages.boxSectionsState, { containerId: world.boxId });
    expect(building?.state).toBe("building");
    if (building?.state === "building") {
      expect(building.totalLines).toBe(world.copies.length);
      expect(building.sortedLines).toBe(world.copies.length);
    }
  });

  test("numItems is clamped: zero and negatives give one line, a huge ask is capped, junk cursors start over", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 41);
    const me = t.withIdentity(ME);
    for (const numItems of [0, -4, Number.NaN]) {
      const page = await me.query(api.boxPages.boxSectionPage, { containerId: world.boxId, pile: { kind: "row", slot: 0 }, cursor: null, numItems });
      expect(page.copies.length).toBeGreaterThanOrEqual(1);
      expect(page.copies.length).toBeLessThanOrEqual(3);
    }
    const huge = await me.query(api.boxPages.boxSectionPage, { containerId: world.boxId, pile: { kind: "row", slot: 0 }, cursor: null, numItems: 1_000_000 });
    expect(huge.copies.length).toBeLessThanOrEqual(BOX_PAGE_LINES + 2);
    const junk = await me.query(api.boxPages.boxSectionPage, { containerId: world.boxId, pile: { kind: "row", slot: 0 }, cursor: "not json", numItems: 5 });
    expect(junk.copies.length).toBeGreaterThan(0);
    expect(BOX_PAGE_LINES_FALLBACK).toBeLessThan(BOX_PAGE_LINES);
  }, 300_000);

  test("a card moved out of a row between pages is neither doubled nor skipped for the rest", async () => {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, 43);
    const me = t.withIdentity(ME);
    const first = await me.query(api.boxPages.boxSectionPage, { containerId: world.boxId, pile: { kind: "row", slot: 3 }, cursor: null, numItems: 60 });
    expect(first.done).toBe(false);
    const all = await readPile(me, world.boxId, { kind: "row", slot: 3 }, 60);
    // Take a line from the later part of the row out of it, then read on from the first cursor.
    const victim = all.ids[all.ids.length - 5];
    await t.run(async (ctx) => {
      const row = await ctx.db.get(victim as Id<"collectionCopies">);
      await ctx.db.patch(row!._id, { slot: 0 });
      await writeSections(ctx, world.ownerId, world.boxId);
    });
    const rest: string[] = [];
    let cursor: string | null = first.cursor;
    for (let i = 0; i < 200 && cursor; i++) {
      const page: Awaited<ReturnType<typeof me.query<typeof api.boxPages.boxSectionPage>>> = await me.query(api.boxPages.boxSectionPage, { containerId: world.boxId, pile: { kind: "row", slot: 3 }, cursor, numItems: 60 });
      rest.push(...page.copies.map((c) => c._id as string));
      cursor = page.done ? null : page.cursor;
    }
    const seen = [...first.copies.map((c) => c._id as string), ...rest];
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual(all.ids.filter((id) => id !== victim));
  }, 300_000);
});

describe("public twins", () => {
  async function publicBox(seed: number) {
    const t = convexTest(schema, modules);
    const world = await makeWorld(t, seed);
    const me = t.withIdentity(ME);
    await me.mutation(api.publicProfile.upsertPublicProfile, { username: "ace" });
    await me.mutation(api.collectionContainers.setVisibility, { containerId: world.boxId, visibility: "public" });
    const path = (await t.run(async (ctx) => (await ctx.db.get(world.boxId))!.slug))!;
    return { t, world, me, path };
  }

  test("a visitor's pages are the owner's lines in the owner's order, with no ids to leak", async () => {
    const { t, world, me, path } = await publicBox(47);
    const sections = await t.query(api.publicCollection.boxSectionsState, { username: "ace", path });
    expect(sections?.state).toBe("built");
    const list = await t.query(api.publicCollection.boxSectionList, { username: "ace", path, cursor: null });
    expect(list?.sections.length).toBeGreaterThan(0);
    expect(list?.version).toBe(sections?.state === "built" ? sections.version : -1);
    const ownerRow = await readPile(me, world.boxId, { kind: "row", slot: 2 }, 200);
    const keys: string[] = [];
    let cursor: string | null = null;
    let sawCards = 0;
    for (let i = 0; i < 100; i++) {
      const page: { copies: Array<{ key: string; card?: { _id: string } }>; cursor: string | null; done: boolean } = await t.query(api.publicCollection.boxSectionPage, {
        username: "ace",
        path,
        pile: { kind: "row", slot: 2 },
        cursor,
        numItems: 200,
      });
      keys.push(...page.copies.map((c) => c.key));
      sawCards += page.copies.filter((c) => c.card).length;
      if (page.done) break;
      cursor = page.cursor;
    }
    expect(keys).toHaveLength(ownerRow.ids.length);
    expect(sawCards).toBe(keys.length);
    expect(new Set(keys).size).toBe(keys.length);
    const json = JSON.stringify([sections, list, await t.query(api.publicCollection.boxSectionPage, { username: "ace", path, pile: { kind: "row", slot: 2 }, cursor: null, numItems: 50 })]);
    for (const forbidden of ['"ownerId"', '"homeId"', '"userId"', world.ownerId, world.boxId as string, '"costCents"', '"notes"']) {
      expect(json).not.toContain(forbidden);
    }
  }, 300_000);

  test("a private box, a wrong path, a missing user and a malformed path all answer the same nothing", async () => {
    const { t, world, me, path } = await publicBox(53);
    await me.mutation(api.collectionContainers.setVisibility, { containerId: world.boxId, visibility: "private" });
    for (const args of [
      { username: "ace", path },
      { username: "ace", path: "no-such-box" },
      { username: "nobody", path },
      { username: "ace", path: "NOT A SLUG!!" },
    ]) {
      expect(await t.query(api.publicCollection.boxSectionsState, args)).toBeNull();
      expect(await t.query(api.publicCollection.boxSectionList, { ...args, cursor: null })).toBeNull();
      const page = await t.query(api.publicCollection.boxSectionPage, { ...args, pile: { kind: "row", slot: 0 }, cursor: null, numItems: 10 });
      expect(page).toEqual({ copies: [], cursor: null, done: true });
      expect(await t.query(api.publicCollection.boxSectionLabels, { ...args, variantIds: [] })).toEqual([]);
      expect(await t.query(api.publicCollection.boxCopy, { ...args, cardId: "x", key: "y" })).toBeNull();
      await t.mutation(api.publicCollection.startBoxSort, args);
    }
    // A foreign collector's box is never read through someone else's path.
    const them = t.withIdentity(THEM);
    await them.mutation(api.publicProfile.upsertPublicProfile, { username: "deuce" });
    expect(await t.query(api.publicCollection.boxSectionsState, { username: "deuce", path })).toBeNull();
  }, 300_000);

  test("boxCopy finds a line from its card id and key, only in this box", async () => {
    const { t, world, path } = await publicBox(59);
    const page = await t.query(api.publicCollection.boxSectionPage, { username: "ace", path, pile: { kind: "row", slot: 0 }, cursor: null, numItems: 5 });
    const line = page.copies[2];
    expect(line.card).toBeDefined();
    const found = await t.query(api.publicCollection.boxCopy, { username: "ace", path, cardId: line.card!._id, key: line.key });
    expect(found?.key).toBe(line.key);
    expect(found?.card?._id).toBe(line.card!._id);
    // A wrong key, a bad id and a card that is not in this box.
    expect(await t.query(api.publicCollection.boxCopy, { username: "ace", path, cardId: line.card!._id, key: "zzz" })).toBeNull();
    expect(await t.query(api.publicCollection.boxCopy, { username: "ace", path, cardId: "junk", key: line.key })).toBeNull();
    const other = [...world.cards.keys()].find((id) => !world.copies.some((c) => c.cardId === id))!;
    expect(await t.query(api.publicCollection.boxCopy, { username: "ace", path, cardId: other, key: line.key })).toBeNull();
  }, 300_000);

  test("labels carry the walk keys, public catalog data only", async () => {
    const { t, world, path } = await publicBox(61);
    const variants = [...new Set(world.variantOf.values())].slice(0, 8);
    const labels = await t.query(api.publicCollection.boxSectionLabels, { username: "ace", path, variantIds: [...variants, "junk"] });
    expect(labels.map((l) => l.variantId)).toEqual(variants);
    const base = labels.find((l) => l.role === "base")!;
    expect(base.variantText).toBeNull();
    expect(base.setText).toMatch(/^\d{4}(-\d\d)? /);
    expect(JSON.stringify(labels)).not.toMatch(/ownerId|platformData|isCustom/);
    await expect(t.query(api.publicCollection.boxSectionLabels, { username: "ace", path, variantIds: Array.from({ length: 201 }, () => "x") })).rejects.toThrow(/At most 200/);
  });

  test("startBoxSort builds a big public box's sections once, and leaves a small, a built and a private box alone", async () => {
    const { t, world, me, path } = await publicBox(67);
    const stateOf = async () => (await t.run(async (ctx) => (await ctx.db.get(world.boxId))!.sections))?.state ?? null;
    // Built: nothing to do.
    await t.mutation(api.publicCollection.startBoxSort, { username: "ace", path });
    expect(await stateOf()).toBe("built");
    // Absent but small (the stored count is at or under the threshold): left alone.
    await t.run(async (ctx) => ctx.db.patch(world.boxId, { sections: undefined, count: { lines: 1500, copies: 1500 } }));
    await t.mutation(api.publicCollection.startBoxSort, { username: "ace", path });
    expect(await stateOf()).toBeNull();
    // Absent and big: the build starts (the first step runs inline, the box is small, so it ends built).
    await t.run(async (ctx) => ctx.db.patch(world.boxId, { count: { lines: 2001, copies: 2001 } }));
    await t.mutation(api.publicCollection.startBoxSort, { username: "ace", path });
    expect(["building", "built"]).toContain(await stateOf());
    // Private: a visitor cannot start anything.
    await t.run(async (ctx) => ctx.db.patch(world.boxId, { sections: undefined }));
    await me.mutation(api.collectionContainers.setVisibility, { containerId: world.boxId, visibility: "private" });
    await t.mutation(api.publicCollection.startBoxSort, { username: "ace", path });
    expect(await stateOf()).toBeNull();
  });
});
