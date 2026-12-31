/**
 * NEO-940 — `setUpTotals.fillOfferedTotals`: Build it fills each empty Total Cards with the offered
 * count, on the server (Jason, 2026-11-26: Total Cards "should be filled in for us"). It is the
 * Attributes grid's own fill, ported: the grid's rows in the grid's order, each row's count from its
 * checklist links else its marketplace fetch, the whole-set row offering the Base's count, every write
 * `setSelectorOptionFeature` with `onlyIfEmpty`.
 *
 * The parity test runs the server fill on one copy of a set and, on an identical copy, the browser's
 * sequence (one public `setSelectorOptionFeature` call per offered row, in the grid's order) and asks
 * for the same stored features on every row.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { attributesRowsOfSet, offeredTotalOf } from "./setUpTotals";
import { loadRowCardCounts } from "./lib/rowCardCounts";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo940_totals", role: "admin" };
const MEMBER = { subject: "member_neo940_totals" };
const NOW = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

async function seedSet(t: T) {
  return t.run(async (ctx) => {
    const row = async (
      level: "sport" | "year" | "setName" | "variantType" | "insert" | "parallel",
      value: string,
      parentId?: SO,
      extra: Record<string, unknown> = {},
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
        ...extra,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2026", sport);
    const set = await row("setName", "Chrome", year, { subtreeCardCount: 0 });
    const base = await row("variantType", "Base", set, { platformData: { bsc: { b1: "bsc-base" } } });
    const inserts = await row("variantType", "Inserts", set);
    const parallels = await row("variantType", "Parallels", set);
    // Inserts in the stored order Rookies, Aces; the grid reads them A to Z (Aces first).
    const rookies = await row("insert", "Rookies", inserts);
    const aces = await row("insert", "Aces", inserts);
    const refractor = await row("parallel", "Refractor", rookies);
    const gold = await row("insert", "Gold Foil", parallels, { platformData: { sportlots: { s1: "sl-gold" } } });
    await ctx.db.patch(set, { children: [base, inserts, parallels] });
    await ctx.db.patch(inserts, { children: [rookies, aces] });
    await ctx.db.patch(rookies, { children: [refractor] });
    await ctx.db.patch(parallels, { children: [gold] });
    return { set, base, inserts, parallels, rookies, aces, refractor, gold };
  });
}
type World = Awaited<ReturnType<typeof seedSet>>;

/** A ready checklist with one section per entry, each row linked to its section. */
async function checklistCounts(t: T, setId: SO, counts: Array<{ row: SO; cards: number }>) {
  await t.run(async (ctx) => {
    const checklistId = await ctx.db.insert("publishedChecklists", {
      setId,
      status: "ready",
      fileName: "checklist.csv",
      format: "csv",
      createdByUserId: ADMIN.subject,
      startedAt: NOW,
      lastActivityAt: NOW,
      finishedAt: NOW,
      sectionCount: counts.length,
      rowCount: counts.reduce((n, c) => n + c.cards, 0),
      byteSize: 1,
    });
    let ordinal = 0;
    for (const { row, cards } of counts) {
      const sectionKey = `section ${ordinal}`;
      await ctx.db.insert("publishedChecklistSections", {
        checklistId,
        ordinal,
        name: sectionKey,
        sectionKey,
        rowCount: cards,
        byteSize: 1,
        chunkCount: 0,
      });
      await ctx.db.insert("publishedChecklistLinks", {
        setId,
        selectorOptionId: row,
        sectionKey,
        createdAt: NOW,
        createdByUserId: ADMIN.subject,
      });
      ordinal += 1;
    }
  });
}

async function fetchLine(t: T, setId: SO, line: { side: "bsc" | "sportlots"; platformValue: string; rowCount: number }) {
  await t.run(async (ctx) => {
    await ctx.db.insert("marketplaceFetchCache", {
      setId,
      side: line.side,
      kind: "checklist",
      requestKey: `{"v":"${line.platformValue}"}`,
      domain: "deployment",
      platformValue: line.platformValue,
      status: "ok",
      generation: 0,
      rowCount: line.rowCount,
      createdByUserId: ADMIN.subject,
    });
  });
}

const totalsOf = async (t: T, w: World) =>
  t.run(async (ctx) => {
    const out: Record<string, string | undefined> = {};
    for (const [name, id] of Object.entries(w)) {
      out[name] = (await ctx.db.get(id))?.features?.totalCardCount;
    }
    return out;
  });
const setFeature = (t: T, id: SO, value: string) =>
  t.run(async (ctx) => ctx.db.patch(id, { features: { totalCardCount: value } }));
const fill = (t: T, setId: SO) => t.withIdentity(ADMIN).mutation(api.setUpTotals.fillOfferedTotals, { setId });

describe("the rows are the grid's rows, in the grid's order", () => {
  test("the whole set, the Base, the Base's parallels, then each insert A to Z with its parallels", async () => {
    const t = convexTest(schema, modules);
    const w = await seedSet(t);
    const read = await t.run((ctx) => attributesRowsOfSet(ctx, w.set));
    expect(read!.rows.map((r) => `${r.isSet ? "SET" : r.option.value}:${r.role}`)).toEqual([
      "SET:null",
      "Base:base",
      "Gold Foil:parallel",
      "Aces:insert",
      "Rookies:insert",
      "Refractor:insertParallel",
    ]);
  });

  test("a row that is not a set has no rows", async () => {
    const t = convexTest(schema, modules);
    const w = await seedSet(t);
    expect(await t.run((ctx) => attributesRowsOfSet(ctx, w.base))).toBeNull();
  });
});

describe("fillOfferedTotals", () => {
  test("writes each row's offered count where Total Cards is empty; the whole-set row offers the Base's", async () => {
    const t = convexTest(schema, modules);
    const w = await seedSet(t);
    await checklistCounts(t, w.set, [
      { row: w.base, cards: 100 },
      { row: w.aces, cards: 10 },
      { row: w.rookies, cards: 24 },
      { row: w.refractor, cards: 24 },
    ]);
    // The Base parallel has no checklist section: the marketplace's count stands in.
    await fetchLine(t, w.set, { side: "sportlots", platformValue: "sl-gold", rowCount: 7 });
    const result = await fill(t, w.set);
    expect(result).toEqual({ offered: 6 });
    expect(await totalsOf(t, w)).toMatchObject({
      set: "100",
      base: "100",
      gold: "7",
      aces: "10",
      rookies: "24",
      refractor: "24",
    });
  });

  test("never writes over a value, and a row with no count is left alone", async () => {
    const t = convexTest(schema, modules);
    const w = await seedSet(t);
    await checklistCounts(t, w.set, [
      { row: w.base, cards: 100 },
      { row: w.rookies, cards: 24 },
    ]);
    await setFeature(t, w.rookies, "10");
    await fill(t, w.set);
    const totals = await totalsOf(t, w);
    expect(totals.rookies).toBe("10");
    // Aces has no checklist link and no fetch line: unknown is never zero.
    expect(totals.aces).toBeUndefined();
  });

  test("no counts anywhere writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedSet(t);
    expect(await fill(t, w.set)).toEqual({ offered: 0 });
    expect(Object.values(await totalsOf(t, w)).every((v) => v === undefined)).toBe(true);
  });

  test("an id that is not a set writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seedSet(t);
    await checklistCounts(t, w.set, [{ row: w.base, cards: 100 }]);
    expect(await fill(t, w.base)).toEqual({ offered: 0 });
    expect(Object.values(await totalsOf(t, w)).every((v) => v === undefined)).toBe(true);
  });

  test("a second Build it changes nothing (everything offered is already filled)", async () => {
    const t = convexTest(schema, modules);
    const w = await seedSet(t);
    await checklistCounts(t, w.set, [
      { row: w.base, cards: 100 },
      { row: w.rookies, cards: 24 },
    ]);
    await fill(t, w.set);
    const once = await totalsOf(t, w);
    await fill(t, w.set);
    expect(await totalsOf(t, w)).toEqual(once);
  });

  test("parity: the stored result is the browser's sequence of onlyIfEmpty writes, rows in the grid's order", async () => {
    const server = convexTest(schema, modules);
    const browser = convexTest(schema, modules);
    const a = await seedSet(server);
    const b = await seedSet(browser);
    // Refractor's own count (30) differs from its insert's (24): each row takes its own offer.
    for (const [t, w] of [
      [server, a],
      [browser, b],
    ] as const) {
      await checklistCounts(t, w.set, [
        { row: w.base, cards: 100 },
        { row: w.aces, cards: 10 },
        { row: w.rookies, cards: 24 },
        { row: w.refractor, cards: 30 },
      ]);
      await fetchLine(t, w.set, { side: "sportlots", platformValue: "sl-gold", rowCount: 7 });
    }
    await fill(server, a.set);

    // The browser's loop: the grid's rows, each offered count, snapshot-empty rows only, one call each.
    const plan = await browser.run(async (ctx) => {
      const read = (await attributesRowsOfSet(ctx, b.set))!;
      const counts = await loadRowCardCounts(ctx, b.set, Date.now());
      return read.rows.flatMap((row) => {
        const count = offeredTotalOf(row, read.base, counts);
        if ((row.option.features?.totalCardCount ?? "") !== "" || count === undefined) return [];
        return [{ id: row.option._id, count }];
      });
    });
    for (const { id, count } of plan) {
      await browser.withIdentity(ADMIN).mutation(api.selectorOptions.setSelectorOptionFeature, {
        selectorOptionId: id,
        key: "totalCardCount",
        value: String(count),
        onlyIfEmpty: true,
      });
    }
    // Whatever the helper's follow-down does with a Total Cards write, it does it the same way in both.
    const names = Object.keys(a) as Array<keyof World>;
    const serverTotals = await totalsOf(server, a);
    const browserTotals = await totalsOf(browser, b);
    for (const name of names) expect(serverTotals[name]).toBe(browserTotals[name]);
    expect(serverTotals.refractor).toBe("30");
    expect(plan.length).toBeGreaterThan(0);
  });
});

describe("NEO-1104: the lists under the other variant types", () => {
  test("Total Cards is offered and filled on a Mail-In list", async () => {
    const t = convexTest(schema, modules);
    const w = await seedSet(t);
    const redemption = await t.run(async (ctx) => {
      const mailIn = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Mail-In",
        parentId: w.set,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      const list = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Redemption",
        parentId: mailIn,
        platformData: { bsc: { b1: "bsc-redemption" } },
        children: [],
        lastUpdated: NOW,
      });
      await ctx.db.patch(w.set, { children: [w.base, w.inserts, w.parallels, mailIn] });
      return list;
    });
    await fetchLine(t, w.set, { side: "bsc", platformValue: "bsc-redemption", rowCount: 9 });
    expect(await fill(t, w.set)).toEqual({ offered: 1 });
    expect((await t.run((ctx) => ctx.db.get(redemption)))?.features?.totalCardCount).toBe("9");
  });
});

describe("who may fill", () => {
  test("a signed-out caller and a member are refused, and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seedSet(t);
    await checklistCounts(t, w.set, [{ row: w.base, cards: 100 }]);
    await expect(t.mutation(api.setUpTotals.fillOfferedTotals, { setId: w.set })).rejects.toThrow(/Not authenticated/);
    await expect(
      t.withIdentity(MEMBER).mutation(api.setUpTotals.fillOfferedTotals, { setId: w.set }),
    ).rejects.toThrow(/admin access required/i);
    expect(Object.values(await totalsOf(t, w)).every((v) => v === undefined)).toBe(true);
  });

  test("the caller sends a set id and nothing else: no number reaches a row from the client", async () => {
    const t = convexTest(schema, modules);
    const w = await seedSet(t);
    await checklistCounts(t, w.set, [{ row: w.base, cards: 100 }]);
    await expect(
      t.withIdentity(ADMIN).mutation(api.setUpTotals.fillOfferedTotals, { setId: w.set, count: 5 } as never),
    ).rejects.toThrow();
  });
});
