/**
 * NEO-933 — the build panel's running count ("60 cards so far"):
 * `getParallelCountStart` and `countParallelCardsSince`, read the way the
 * panel reads them (a window at a time, re-run on every page the build saves).
 * What each real build mode counts is pinned beside that mode:
 * `parallelChecklistBuild.test.ts` (rebuild) and `.addNew.test.ts`.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import {
  BORN_CARDS_PER_PAGE,
  INSERT_COPIES_PER_PAGE,
  PARALLEL_COUNT_WINDOW,
} from "./parallelChecklistBuild";
import { insertTestCard } from "../lib/testing/card-row";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo933",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo933",
  role: "admin",
};
const SENTINEL = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type RowId = Id<"selectorOptions">;

async function seedParallel(t: T): Promise<{ parallel: RowId; other: RowId }> {
  return t.run(async (ctx) => {
    const row = { platformData: {}, children: [], lastUpdated: SENTINEL };
    const sport = await ctx.db.insert("selectorOptions", { ...row, level: "sport", value: "Baseball" });
    const insert = await ctx.db.insert("selectorOptions", { ...row, level: "insert", value: "Anime", parentId: sport });
    const under = { ...row, level: "parallel" as const, parentId: insert };
    return {
      parallel: await ctx.db.insert("selectorOptions", { ...under, value: "Kanji" }),
      other: await ctx.db.insert("selectorOptions", { ...under, value: "Gold" }),
    };
  });
}

/** One saved page: `n` cards in one transaction. */
const savePage = (t: T, selectorOptionId: RowId, n: number) =>
  t.run(async (ctx) => {
    for (let i = 0; i < n; i++) {
      await insertTestCard(ctx, {
        selectorOptionId,
        cardNumber: String(i + 1),
        cardName: `Player ${i + 1}`,
        platformData: {},
        sortOrder: i,
        lastUpdated: SENTINEL,
      });
    }
  });

const startOf = async (t: T, parallelId: RowId) =>
  (
    await t
      .withIdentity(ADMIN)
      .query(api.parallelChecklistBuild.getParallelCountStart, { parallelId })
  ).after;
const windowOf = (t: T, parallelId: RowId, after: number) =>
  t
    .withIdentity(ADMIN)
    .query(api.parallelChecklistBuild.countParallelCardsSince, { parallelId, after });

/** The panel's reader: re-run after each save, moving on past a full window. */
function panelReader(t: T, parallelId: RowId, start: number) {
  let base = 0;
  let after = start;
  const seen = { cardsRead: 0, runs: 0 };
  const read = async (): Promise<number> => {
    for (;;) {
      const answer = await windowOf(t, parallelId, after);
      seen.runs++;
      seen.cardsRead += answer.count;
      if (answer.next === null) return base + answer.count;
      base += answer.count;
      after = answer.next;
    }
  };
  return { read, seen };
}

describe("the running count (NEO-933)", () => {
  test("an empty parallel starts at 0 and counts only its own cards", async () => {
    const t = convexTest(schema, modules);
    const { parallel, other } = await seedParallel(t);
    await savePage(t, other, 3);

    expect(await startOf(t, parallel)).toBe(0);
    expect(await windowOf(t, parallel, 0)).toEqual({ count: 0, next: null });
    await savePage(t, parallel, 1);
    expect(await windowOf(t, parallel, 0)).toEqual({ count: 1, next: null });
  });

  test("a parallel that already holds cards starts after the newest of them", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await seedParallel(t);
    await savePage(t, parallel, 12);

    const after = await startOf(t, parallel);
    expect(after).toBeGreaterThan(0);
    expect(await windowOf(t, parallel, after)).toEqual({ count: 0, next: null });
    await savePage(t, parallel, 4);
    expect(await windowOf(t, parallel, after)).toEqual({ count: 4, next: null });
  });

  test("a parallel that is gone counts nothing rather than throwing", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await seedParallel(t);
    await t.run((ctx) => ctx.db.delete(parallel));
    expect(await startOf(t, parallel)).toBe(0);
    expect(await windowOf(t, parallel, 0)).toEqual({ count: 0, next: null });
  });

  test("185 cards saved 10 at a time: every step is exact, and each card is read about 3 times", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await seedParallel(t);
    const { read, seen } = panelReader(t, parallel, await startOf(t, parallel));

    const steps: number[] = [];
    for (let saved = 0; saved < 185; saved += BORN_CARDS_PER_PAGE) {
      await savePage(t, parallel, Math.min(BORN_CARDS_PER_PAGE, 185 - saved));
      steps.push(await read());
    }

    expect(steps).toEqual([...Array.from({ length: 18 }, (_, i) => (i + 1) * 10), 185]);
    // 3 full windows (10+20+30+40+50 each) and 10+20+30+35, over 19 saves
    // plus the 3 moves to the next window.
    expect(seen).toEqual({ cardsRead: 545, runs: 22 });
  });

  test("a page of 150 copies is counted in three windows, each card read once", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await seedParallel(t);
    const { read, seen } = panelReader(t, parallel, 0);
    await savePage(t, parallel, INSERT_COPIES_PER_PAGE);

    expect(await read()).toBe(150);
    expect(seen).toEqual({ cardsRead: 150, runs: 4 });
  });

  test("one read never looks past its window, however many cards are there", async () => {
    // Enforced by the transaction itself: one document over and it throws. (The
    // seed's own transactions are under the same cap, so its pages are small.)
    const t = convexTest({
      schema,
      modules,
      transactionLimits: { documentsRead: PARALLEL_COUNT_WINDOW },
    });
    const { parallel } = await seedParallel(t);
    for (let i = 0; i < 10; i++) await savePage(t, parallel, 10);

    const first = await windowOf(t, parallel, 0);
    expect(first.count).toBe(PARALLEL_COUNT_WINDOW);
    expect(first.next).not.toBeNull();
    // The newest card only, however many are under it.
    expect(await startOf(t, parallel)).toBeGreaterThan(first.next!);
  });
});
