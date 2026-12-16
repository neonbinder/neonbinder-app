/**
 * NEO-815 audit — two properties of the visitor's big-box readers (`publicCollection`):
 *
 *   - N1: `boxSectionLabels` answers only for a variant the box holds a line of, so a visitor cannot use a public box
 *     to walk the rest of the catalog.
 *   - N2: the cursor `boxSectionPage` hands back never carries the creation time of a private line (when the
 *     collector added a card of their own); it holds the id of the last line read instead, taken back only if it is a
 *     private line of this box (and this row), and the pages are the same lines in the same order.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_publictwin_me" };
const THEM = { subject: "collector_publictwin_them" };

async function publicWorld() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
  await priceEveryVariant(t, THEM.subject);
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

describe("N2: a visitor's cursor into the private lines hides their creation time and is checked on the way back", () => {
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

  test("the cursor holds the id of the last private line read, and resumes after it", async () => {
    const { t, boxId, path } = await withPrivateLines(4);
    const privateIds = await privateCopyIds(t, boxId);
    expect(privateIds).toHaveLength(4);
    const section = { kind: "section", setId: null, variantId: null } as const;
    const first: Page = await t.query(api.publicCollection.boxSectionPage, { username: "ace815", path, pile: section, cursor: null, numItems: 2 });
    expect(JSON.parse(first.cursor!)).toEqual({ l: privateIds[1] });
    const second: Page = await t.query(api.publicCollection.boxSectionPage, { username: "ace815", path, pile: section, cursor: first.cursor, numItems: 2 });
    expect(second.copies).toHaveLength(2);
    expect(second.copies.map((c) => c.key)).not.toEqual(first.copies.map((c) => c.key));
    // A row's cursor says it is past the sets too.
    const row: Page = await t.query(api.publicCollection.boxSectionPage, { username: "ace815", path, pile: { kind: "row", slot: 2 }, cursor: null, numItems: 3 });
    expect(JSON.parse(row.cursor!)).toEqual({ s: "~", l: privateIds[1] });
  });

  /** The private lines' copy ids of a box, oldest first. */
  async function privateCopyIds(t: ReturnType<typeof convexTest>, boxId: Id<"collectionContainers">): Promise<string[]> {
    return await t.run(async (ctx) => {
      const rows = await ctx.db.query("collectionCopies").collect();
      return rows.filter((r) => r.homeId === boxId && r.setId === undefined && r.variantId === undefined).map((r) => r._id as string);
    });
  }

  /** One more private line, as the writer would leave it, in `homeId` at `slot`, owned by whoever owns the box. */
  async function addPrivateLine(
    w: Awaited<ReturnType<typeof withPrivateLines>>,
    who: ReturnType<ReturnType<typeof convexTest>["withIdentity"]>,
    homeId: Id<"collectionContainers">,
    slot: number,
    tag: string,
  ): Promise<string> {
    const asked = await who.mutation(api.collectionRequests.requestCard, {
      setId: w.fx.setId,
      variantId: w.fx.baseId,
      cardNumber: `#${tag}`,
      player: `Foreign ${tag}`,
    });
    return await w.t.run(async (ctx) => {
      const owner = (await ctx.db.get(homeId))!.ownerId;
      return (await ctx.db.insert("collectionCopies", {
        ownerId: owner,
        cardId: asked.privateCardId as Id<"privateCards">,
        homeId,
        slot,
        quantity: 1,
        lastUpdated: 0,
      } as never)) as string;
    });
  }

  test("a copy id that is not a private line of this box and row starts the private lines over, with no error and no line skipped", async () => {
    const w = await withPrivateLines(4);
    const { t, me, fx, boxId, path } = w;
    const row = { kind: "row", slot: 2 } as const;
    const section = { kind: "section", setId: null, variantId: null } as const;
    const read = async (pile: typeof row | typeof section, cursor: string | null): Promise<string[]> =>
      (await t.query(api.publicCollection.boxSectionPage, { username: "ace815", path, pile, cursor, numItems: 200 })).copies.map((c) => c.key);

    // A copy in another box of the same collector, a private line in another row of this box, and another collector's box.
    const other = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Other box" })).containerId;
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1, homeId: other, slot: 2 } as never });
    const fromOtherBox = await addPrivateLine(w, me, other, 2, "70");
    const fromOtherSlot = await addPrivateLine(w, me, boxId, 3, "71");
    const them = t.withIdentity(THEM);
    await them.mutation(api.collectionContainers.ensureSystem, {});
    const theirs = (await them.mutation(api.collectionContainers.create, { kind: "box", name: "Theirs" })).containerId;
    const fromOtherOwner = await addPrivateLine(w, them, theirs, 2, "72");
    // A catalog line of this very box: not a private line.
    const catalogLine = await t.run(async (ctx) => {
      const rows = await ctx.db.query("collectionCopies").collect();
      return rows.find((r) => r.homeId === boxId && r.setId !== undefined)!._id as string;
    });

    // The from-zero reads these must equal: the row's four private lines, and the section's five (every row's).
    const zeroRow = await read(row, JSON.stringify({ s: "~" }));
    const zeroSection = await read(section, null);
    expect(zeroRow).toHaveLength(4);
    expect(zeroSection).toHaveLength(5);

    for (const l of [fromOtherBox, fromOtherSlot, catalogLine, fromOtherOwner, "not-an-id", ""]) {
      expect(await read(row, JSON.stringify({ s: "~", l }))).toEqual(zeroRow);
    }
    // A section reads every row's private lines, so another row's line is one of its own; the rest are not.
    for (const l of [fromOtherBox, catalogLine, fromOtherOwner, "not-an-id", ""]) {
      expect(await read(section, JSON.stringify({ l }))).toEqual(zeroSection);
    }
    expect(await read(section, JSON.stringify({ l: fromOtherSlot }))).toEqual([]);
    // Not a string.
    expect(await read(row, JSON.stringify({ s: "~", l: 7 }))).toEqual(zeroRow);
    expect(await read(section, JSON.stringify({ l: { $: "x" } }))).toEqual(zeroSection);
  });

  test("a real cursor replayed on a different box starts that box's private lines over", async () => {
    const w = await withPrivateLines(4);
    const { t, me, fx, path } = w;
    const section = { kind: "section", setId: null, variantId: null } as const;
    const otherId = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Replay box" })).containerId;
    await me.mutation(api.collectionContainers.setVisibility, { containerId: otherId, visibility: "public" });
    await me.mutation(api.collection.addLineItem, { cardId: fx.gooden1, details: { quantity: 1, homeId: otherId, slot: 2 } as never });
    for (const tag of ["80", "81", "82"]) await addPrivateLine(w, me, otherId, 2, tag);
    const otherPath = (await t.run(async (ctx) => (await ctx.db.get(otherId))!.slug))!;
    expect(otherPath).not.toBe(path);
    // This box's later lines are newer than every line of the other box, so a time carried over would read nothing there.
    await addPrivateLine(w, me, w.boxId, 2, "83");
    await addPrivateLine(w, me, w.boxId, 2, "84");
    const first: Page = await t.query(api.publicCollection.boxSectionPage, { username: "ace815", path, pile: section, cursor: null, numItems: 5 });
    expect(first.cursor).not.toBeNull();

    const read = async (cursor: string | null) =>
      (await t.query(api.publicCollection.boxSectionPage, { username: "ace815", path: otherPath, pile: section, cursor, numItems: 200 })).copies.map((c) => c.key);
    const zero = await read(null);
    expect(zero).toHaveLength(3);
    expect(await read(first.cursor)).toEqual(zero);
  });

  test("a pile of more than 200 private lines pages through every line once, across the 200-line read", async () => {
    const w = await withPrivateLines(1);
    const { t, boxId, path } = w;
    const asked = await w.me.mutation(api.collectionRequests.requestCard, {
      setId: w.fx.setId,
      variantId: w.fx.baseId,
      cardNumber: "#990",
      player: "Many",
    });
    await t.run(async (ctx) => {
      const owner = (await ctx.db.get(boxId))!.ownerId;
      for (let i = 0; i < 230; i++) {
        await ctx.db.insert("collectionCopies", {
          ownerId: owner,
          cardId: asked.privateCardId as Id<"privateCards">,
          homeId: boxId,
          slot: 2,
          quantity: 1,
          lastUpdated: 0,
        } as never);
      }
    });
    const section = { kind: "section", setId: null, variantId: null } as const;
    const keys: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    for (; pages < 10; pages++) {
      const page: Page = await t.query(api.publicCollection.boxSectionPage, { username: "ace815", path, pile: section, cursor, numItems: 100 });
      keys.push(...page.copies.map((c) => c.key));
      if (page.done) break;
      cursor = page.cursor;
    }
    expect(keys).toHaveLength(231);
    expect(new Set(keys).size).toBe(231);
    expect(pages).toBeGreaterThanOrEqual(2);
  });

  test("a legacy sealed field and a raw time are not read from a visitor, and the owner's own cursor is unchanged", async () => {
    const { t, me, boxId, path, times } = await withPrivateLines(4);
    const pile = { kind: "section", setId: null, variantId: null } as const;
    const first: Page = await t.query(api.publicCollection.boxSectionPage, { username: "ace815", path, pile, cursor: null, numItems: 2 });
    for (const cursor of [JSON.stringify({ k: "not-sealed" }), JSON.stringify({ c: times[1] })]) {
      const page: Page = await t.query(api.publicCollection.boxSectionPage, { username: "ace815", path, pile, cursor, numItems: 2 });
      expect(page.copies.map((c) => c.key)).toEqual(first.copies.map((c) => c.key));
    }
    // The collector's own cursor is their own timestamp, as before.
    const own = await me.query(api.boxPages.boxSectionPage, { containerId: boxId, pile, cursor: null, numItems: 2 });
    expect(JSON.parse(own.cursor!)).toEqual({ c: times[1] });
  });
});
