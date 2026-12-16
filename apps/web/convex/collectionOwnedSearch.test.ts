/**
 * NEO-794 — `collectionOwnedSearch.ownedMatches`: a search finds every card
 * the caller holds that matches, wherever it ranks in the catalog, by the
 * catalog search's own matching, on the side asked for.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import type { Id } from "./_generated/dataModel";
import { MAX_OWNED_SEARCH_PAGE_LINES } from "./collectionOwnedSearch";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };
const THEM = { subject: "collector_them_002" };

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
  const me = t.withIdentity(ME);
  const them = t.withIdentity(THEM);
  const sys = await me.mutation(api.collectionContainers.ensureSystem, {});
  const binder = (await me.mutation(api.collectionContainers.create, { kind: "binder", name: "Binder" })).containerId;
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
  const add = (cardId: Id<"cardChecklist">, homeId: Id<"collectionContainers">, who = me) =>
    who.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, homeId } as never });
  return { t, fx, me, them, sys, binder, box, add };
}
type S = Awaited<ReturnType<typeof setup>>;

type Side = "collection" | "inventory" | "any";
const find = (s: S, q: string, side: Side, numItems = 100, cursor: string | null = null) =>
  s.me.query(api.collectionOwnedSearch.ownedMatches, { q, side, paginationOpts: { numItems, cursor } });

async function readAll(s: S, q: string, side: Side, numItems: number) {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 100; i++) {
    const r: Awaited<ReturnType<typeof find>> = await find(s, q, side, numItems, cursor);
    ids.push(...r.page.map((m) => m.cardId as string));
    if (r.isDone) return ids;
    cursor = r.continueCursor;
  }
  throw new Error("never finished");
}

describe("ownedMatches", () => {
  test("refuses a signed-out caller", async () => {
    const s = await setup();
    await expect(
      s.t.query(api.collectionOwnedSearch.ownedMatches, { q: "gooden", side: "any", paginationOpts: { numItems: 5, cursor: null } }),
    ).rejects.toThrow(/Not authenticated/);
  });

  test("an owned card is found even when the catalog search's page does not hold it", async () => {
    const s = await setup();
    await s.add(s.fx.futureStar, s.box);
    // The catalog's page of 1 for "chrome" is some other card; the owned one is still found.
    const catalog = await s.me.query(api.collectionCatalog.search, { q: "chrome", limit: 1 });
    expect(catalog.cards).toHaveLength(1);
    expect(catalog.truncated).toBe(true);
    expect(catalog.cards[0]._id).not.toBe(s.fx.futureStar);
    const r = await find(s, "chrome", "inventory");
    expect(r.page.map((m) => m.cardId)).toEqual([s.fx.futureStar]);
  });

  test("matches as the catalog does: every term, last word a prefix, never a mid-word substring", async () => {
    const s = await setup();
    await s.add(s.fx.gooden1, s.binder);
    await s.add(s.fx.strawberry2, s.binder);
    const ids = async (q: string) => (await find(s, q, "collection")).page.map((m) => m.cardId);
    expect(await ids("gooden mets")).toEqual([s.fx.gooden1]);
    expect(await ids("straw")).toEqual([s.fx.strawberry2]);
    expect(await ids("ooden")).toEqual([]); // substring of a word, not a prefix
    expect(await ids("gooden yankees")).toEqual([]);
    expect(await ids('"topps chrome" rc')).toEqual([s.fx.strawberry2]);
  });

  test("a card with no description is never found", async () => {
    const s = await setup();
    await s.t.run((ctx) => ctx.db.patch(s.fx.gooden1, { listingDescription: undefined }));
    await s.add(s.fx.gooden1, s.binder);
    expect((await find(s, "gooden", "any")).page).toEqual([]);
  });

  test("each side finds its own copies; any finds both", async () => {
    const s = await setup();
    await s.add(s.fx.gooden1, s.binder); // binder
    await s.add(s.fx.strawberry2, s.box); // box
    await s.add(s.fx.gold1, s.sys.mainId); // Main = collection
    await s.add(s.fx.futureStar, s.sys.unsortedId); // Unsorted = inventory
    const ids = async (side: Side) => new Set((await find(s, "chrome", side)).page.map((m) => m.cardId));
    expect(await ids("collection")).toEqual(new Set([s.fx.gooden1, s.fx.gold1]));
    expect(await ids("inventory")).toEqual(new Set([s.fx.strawberry2, s.fx.futureStar]));
    expect(await ids("any")).toEqual(new Set([s.fx.gooden1, s.fx.strawberry2, s.fx.gold1, s.fx.futureStar]));
  });

  test("a card on both sides is listed on each, and a binder copy is not in the inventory search", async () => {
    const s = await setup();
    await s.add(s.fx.gooden1, s.binder);
    expect((await find(s, "gooden", "inventory")).page).toEqual([]);
    await s.add(s.fx.gooden1, s.box);
    expect((await find(s, "gooden", "inventory")).page.map((m) => m.cardId)).toEqual([s.fx.gooden1]);
    expect((await find(s, "gooden", "any")).page.map((m) => m.cardId)).toEqual([s.fx.gooden1]);
  });

  test("another collector's copies are never returned", async () => {
    const s = await setup();
    const theirBinder = (await s.them.mutation(api.collectionContainers.create, { kind: "binder", name: "Theirs" })).containerId;
    await s.add(s.fx.gooden1, theirBinder, s.them);
    expect((await find(s, "gooden", "any")).page).toEqual([]);
    const theirs = await s.them.query(api.collectionOwnedSearch.ownedMatches, {
      q: "gooden", side: "any", paginationOpts: { numItems: 10, cursor: null },
    });
    expect(theirs.page.map((m) => m.cardId)).toEqual([s.fx.gooden1]);
  });

  test("a private card is never returned", async () => {
    const s = await setup();
    const { privateCardId } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId, variantId: s.fx.baseId, cardNumber: "#7", player: "Mike Piazza",
    });
    await s.me.mutation(api.collection.addLineItem, {
      cardId: privateCardId, details: { quantity: 1, homeId: s.binder } as never,
    });
    await s.add(s.fx.gooden1, s.binder);
    expect((await find(s, "piazza", "any")).page).toEqual([]);
    expect((await find(s, "gooden", "any")).page.map((m) => m.cardId)).toEqual([s.fx.gooden1]);
  });

  test("pages chain to the end, newest touched first, each card once", async () => {
    const s = await setup();
    for (const id of [s.fx.gooden1, s.fx.strawberry2, s.fx.gooden1Sliding, s.fx.futureStar, s.fx.gold1]) {
      await s.add(id, s.binder);
    }
    const first = await find(s, "chrome", "collection", 2);
    expect(first.isDone).toBe(false);
    expect(first.page.length).toBeLessThanOrEqual(2);
    const all = await readAll(s, "chrome", "collection", 2);
    expect(all).toEqual([s.fx.gold1, s.fx.futureStar, s.fx.gooden1Sliding, s.fx.strawberry2, s.fx.gooden1]);
    expect(new Set(all).size).toBe(all.length);
  });

  test("an oversized page is clamped, not refused", async () => {
    const s = await setup();
    await s.add(s.fx.gooden1, s.binder);
    const r = await find(s, "gooden", "any", 100_000);
    expect(r.page.map((m) => m.cardId)).toEqual([s.fx.gooden1]);
  });

  test("a copy whose home no longer exists (no side) is skipped", async () => {
    const s = await setup();
    const gone = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Gone" })).containerId;
    await s.add(s.fx.gooden1, gone);
    await s.add(s.fx.strawberry2, s.binder);
    // The line outlives its home (nothing here deletes it): it has no side, so it is not found.
    await s.t.run((ctx) => ctx.db.delete(gone));
    expect((await find(s, "chrome", "any")).page.map((m) => m.cardId)).toEqual([s.fx.strawberry2]);
    expect((await find(s, "chrome", "collection")).page.map((m) => m.cardId)).toEqual([s.fx.strawberry2]);
  });

  test("a card with lines on two pages is listed on both (the caller de-duplicates)", async () => {
    const s = await setup();
    await s.add(s.fx.gooden1, s.binder);
    await s.add(s.fx.strawberry2, s.binder);
    await s.add(s.fx.gooden1, s.box); // a second line of the same card, the newest
    const first = await find(s, "chrome", "any", 1);
    expect(first.page.map((m) => m.cardId)).toEqual([s.fx.gooden1]);
    const all = await readAll(s, "chrome", "any", 1);
    expect(all).toEqual([s.fx.gooden1, s.fx.strawberry2, s.fx.gooden1]);
    expect(new Set(all)).toEqual(new Set([s.fx.gooden1, s.fx.strawberry2]));
  });

  test("a client endCursor cannot widen a page past the rows-read cap", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_OWNED_SEARCH_PAGE_LINES * 2 + 50; i++) {
        await ctx.db.insert("collectionCopies", {
          ownerId: ME.subject, cardId: s.fx.gooden1, variantId: s.fx.baseId, setId: s.fx.setId,
          homeId: s.binder, quantity: 1, notes: `n${i}`, lastUpdated: i,
        });
      }
    });
    const one = await find(s, "gooden", "collection", MAX_OWNED_SEARCH_PAGE_LINES);
    const two = await find(s, "gooden", "collection", MAX_OWNED_SEARCH_PAGE_LINES, one.continueCursor);
    expect(two.isDone).toBe(false);
    // Asking for "everything up to" a cursor 400 lines in stops short: the page is split.
    const widened = await s.me.query(api.collectionOwnedSearch.ownedMatches, {
      q: "gooden",
      side: "collection",
      paginationOpts: { numItems: 5, cursor: null, endCursor: two.continueCursor },
    });
    expect(widened.pageStatus).toBe("SplitRequired");
    expect(widened.continueCursor).not.toBe(two.continueCursor);
  }, 60_000);

  test("a query under two characters, or only quotes, returns an empty finished page", async () => {
    const s = await setup();
    await s.add(s.fx.gooden1, s.binder);
    for (const q of ["g", " ", "", '""']) {
      const r = await find(s, q, "any");
      expect(r.page).toEqual([]);
      expect(r.isDone).toBe(true);
    }
  });
});
