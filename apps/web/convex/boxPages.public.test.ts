/**
 * NEO-815 audit — two properties of the visitor's big-box readers (`publicCollection`):
 *
 *   - N1: `boxSectionLabels` answers only for a variant the box holds a line of, so a visitor cannot use a public box
 *     to walk the rest of the catalog.
 *   - N2: the cursor `boxSectionPage` hands back never carries the creation time of a private line (when the
 *     collector added a card of their own); it is sealed, and the pages are the same lines in the same order.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_publictwin_me" };
const THEM = { subject: "collector_publictwin_them" };

async function publicWorld() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  await me.mutation(api.publicProfile.upsertPublicProfile, { username: "ace815" });
  const { containerId: boxId } = await me.mutation(api.collectionContainers.create, { kind: "box", name: "Public box" });
  await me.mutation(api.collectionContainers.setVisibility, { containerId: boxId, visibility: "public" });
  const path = (await t.run(async (ctx) => (await ctx.db.get(boxId))!.slug))!;
  return { t, fx, me, boxId, path };
}

describe("N1: boxSectionLabels answers only for a variant this box holds a line of", () => {
  test("a variant the box has no line of, another collector's variant and a junk id read as nothing", async () => {
    const { t, fx, me, boxId, path } = await publicWorld();
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1, homeId: boxId, slot: 1 } as never });
    // Another collector holds a Future Stars line, in a box of their own: not this box's.
    const them = t.withIdentity(THEM);
    await them.mutation(api.collectionContainers.ensureSystem, {});
    const theirs = (await them.mutation(api.collectionContainers.create, { kind: "box", name: "Theirs" })).containerId;
    await them.mutation(api.collection.addLineItem, { cardId: fx.futureStar, details: { quantity: 1, homeId: theirs } as never });

    const asked = [fx.baseId, fx.futureStarsId, fx.goldId, fx.setId, "junk"] as string[];
    const labels = await t.query(api.publicCollection.boxSectionLabels, { username: "ace815", path, variantIds: asked });
    expect(labels.map((l) => l.variantId)).toEqual([fx.baseId]);

    // The same ids read as labels once the box holds a line of each (the control: nothing else filtered them).
    await me.mutation(api.collection.addLineItem, { cardId: fx.futureStar, details: { quantity: 1, homeId: boxId } as never });
    await me.mutation(api.collection.addLineItem, { cardId: fx.gold1, details: { quantity: 1, homeId: boxId, slot: 3 } as never });
    const all = await t.query(api.publicCollection.boxSectionLabels, { username: "ace815", path, variantIds: asked });
    expect(all.map((l) => l.variantId)).toEqual([fx.baseId, fx.futureStarsId, fx.goldId]);
  });

  test("a private box and an unknown user still answer nothing, and the 200-id cap holds", async () => {
    const { t, fx, me, boxId, path } = await publicWorld();
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1, homeId: boxId } as never });
    expect(await t.query(api.publicCollection.boxSectionLabels, { username: "nobody815", path, variantIds: [fx.baseId] })).toEqual([]);
    await expect(
      t.query(api.publicCollection.boxSectionLabels, { username: "ace815", path, variantIds: Array.from({ length: 201 }, () => "x") }),
    ).rejects.toThrow(/At most 200/);
    await me.mutation(api.collectionContainers.setVisibility, { containerId: boxId, visibility: "private" });
    expect(await t.query(api.publicCollection.boxSectionLabels, { username: "ace815", path, variantIds: [fx.baseId] })).toEqual([]);
  });
});

describe("N2: a visitor's cursor into the private lines hides their creation time", () => {
  /** A box with `n` private lines in Row 2, after one catalog line. The private section rows are written as the writer would. */
  async function withPrivateLines(n: number) {
    const w = await publicWorld();
    await w.me.mutation(api.collection.addLineItem, { cardId: w.fx.gooden1, details: { quantity: 1, homeId: w.boxId, slot: 2 } as never });
    const times: number[] = [];
    for (let i = 0; i < n; i++) {
      const asked = await w.me.mutation(api.collectionRequests.requestCard, {
        setId: w.fx.setId,
        variantId: w.fx.baseId,
        cardNumber: `#9${i}`,
        player: `Own ${i}`,
      });
      const copyId = await w.t.run(async (ctx) => {
        const owner = (await ctx.db.get(w.boxId))!.ownerId;
        return await ctx.db.insert("collectionCopies", {
          ownerId: owner,
          cardId: asked.privateCardId as Id<"privateCards">,
          homeId: w.boxId,
          slot: 2,
          quantity: 1,
          lastUpdated: 0,
        } as never);
      });
      times.push((await w.t.run(async (ctx) => (await ctx.db.get(copyId))!))._creationTime);
    }
    await w.t.run(async (ctx) => {
      const owner = (await ctx.db.get(w.boxId))!.ownerId;
      await ctx.db.insert("collectionBoxSections", { ownerId: owner, homeId: w.boxId, slot: 2, lines: n, copies: n, lastUpdated: 0 });
    });
    return { ...w, times };
  }

  type Page = { copies: Array<{ key: string }>; cursor: string | null; done: boolean };
  async function readAll(t: ReturnType<typeof convexTest>, path: string, pile: { kind: "row"; slot: number } | { kind: "section"; setId: null; variantId: null }, numItems: number) {
    const keys: string[] = [];
    const cursors: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 60; i++) {
      const page: Page = await t.query(api.publicCollection.boxSectionPage, { username: "ace815", path, pile, cursor, numItems });
      keys.push(...page.copies.map((c) => c.key));
      if (page.done) return { keys, cursors };
      cursors.push(page.cursor!);
      cursor = page.cursor;
    }
    throw new Error("never finished");
  }

  test("a row's pages carry no creation time in any cursor, and read the same lines in the same order as one big page", async () => {
    const { t, path, times } = await withPrivateLines(7);
    const whole = await readAll(t, path, { kind: "row", slot: 2 }, 200);
    const small = await readAll(t, path, { kind: "row", slot: 2 }, 2);
    expect(whole.keys).toHaveLength(8);
    expect(small.keys).toEqual(whole.keys);
    expect(new Set(small.keys).size).toBe(8);
    // The page that ends inside the private lines hands back a cursor: none of them holds a time, in any form.
    expect(small.cursors.length).toBeGreaterThan(2);
    for (const cursor of small.cursors) {
      expect(cursor).not.toMatch(/"c"/);
      for (const time of times) {
        expect(cursor).not.toContain(String(time));
        expect(cursor).not.toContain(String(Math.floor(time)));
      }
    }
  });

  test("a section of the private lines pages the same way", async () => {
    const { t, path, times } = await withPrivateLines(5);
    const pile = { kind: "section", setId: null, variantId: null } as const;
    const whole = await readAll(t, path, pile, 200);
    const small = await readAll(t, path, pile, 2);
    expect(whole.keys).toHaveLength(5);
    expect(small.keys).toEqual(whole.keys);
    expect(small.cursors.length).toBe(2);
    for (const cursor of small.cursors) {
      expect(cursor).not.toMatch(/"c"/);
      for (const time of times) expect(cursor).not.toContain(String(time));
    }
  });

  test("a cursor that is not this box's sealed one starts the private lines over, and the owner's own cursor is unchanged", async () => {
    const { t, me, boxId, path, times } = await withPrivateLines(4);
    const pile = { kind: "section", setId: null, variantId: null } as const;
    const first: Page = await t.query(api.publicCollection.boxSectionPage, { username: "ace815", path, pile, cursor: null, numItems: 2 });
    const garbage: Page = await t.query(api.publicCollection.boxSectionPage, {
      username: "ace815",
      path,
      pile,
      cursor: JSON.stringify({ k: "not-sealed" }),
      numItems: 2,
    });
    expect(garbage.copies.map((c) => c.key)).toEqual(first.copies.map((c) => c.key));
    // A raw time in the old field is not read from a visitor either.
    const forged: Page = await t.query(api.publicCollection.boxSectionPage, {
      username: "ace815",
      path,
      pile,
      cursor: JSON.stringify({ c: times[1] }),
      numItems: 2,
    });
    expect(forged.copies.map((c) => c.key)).toEqual(first.copies.map((c) => c.key));
    // The collector's own cursor is their own timestamp, as before.
    const own = await me.query(api.boxPages.boxSectionPage, { containerId: boxId, pile, cursor: null, numItems: 2 });
    expect(JSON.parse(own.cursor!)).toEqual({ c: times[1] });
  });
});
