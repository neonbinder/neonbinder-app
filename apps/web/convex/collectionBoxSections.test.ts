/**
 * NEO-815 — a box's section rows stay equal to a recount of its lines across
 * the basic write paths. The full writer matrix (fold, split, binder crossings,
 * `moveOntoCatalogCard`, the `moveCards` re-point, a build with writes on both
 * sides of the cursor) is the unit-test brief's; this pins the helper itself.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { expectSectionsMatchRecount, sectionsTruth } from "./collectionBoxSections.test-helpers";
import type { Id } from "./_generated/dataModel";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const boxA = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box A" })).containerId;
  const boxB = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box B" })).containerId;
  return { t, fx, me, boxA, boxB };
}
type S = Awaited<ReturnType<typeof setup>>;

const add = (s: S, cardId: Id<"cardChecklist">, homeId: Id<"collectionContainers">, details: Record<string, unknown> = {}) =>
  s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, homeId, ...details } as never });
const match = (s: S) => expectSectionsMatchRecount(s.t, ME.subject);

describe("collectionBoxSections: the writer keeps the rows equal to a recount", () => {
  test("a new box is born built, and empty", async () => {
    const s = await setup();
    const states = await s.t.run(async (ctx) =>
      (await ctx.db.query("collectionContainers").collect()).filter((c) => c.kind === "box").map((c) => c.sections),
    );
    expect(states.length).toBeGreaterThan(0);
    const zero = { lines: 0, copies: 0 };
    for (const state of states) {
      expect(state).toEqual({ state: "built", rows: [zero, zero, zero, zero, zero], unplaced: zero, version: 0 });
    }
    await match(s);
  });

  test("adds: different variants and rows land in their own sections, a fold adds to one", async () => {
    const s = await setup();
    await add(s, s.fx.gooden1, s.boxA, { slot: 0 });
    await add(s, s.fx.gooden1, s.boxA, { slot: 0 });
    await add(s, s.fx.strawberry2, s.boxA, { slot: 2 });
    await add(s, s.fx.futureStar, s.boxA);
    await match(s);
    const { stored } = await sectionsTruth(s.t, ME.subject, s.boxA);
    expect(Object.keys(stored)).toHaveLength(3);
    expect(Object.values(stored).map((n) => n.copies).sort()).toEqual([1, 1, 2]);
  });

  test("a row move: the line leaves its row's section and joins the new row's", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 1 });
    await add(s, s.fx.strawberry2, s.boxA, { slot: 3, quantity: 2 });
    await s.me.mutation(api.collection.placeCopy, { copyId, slot: 3 });
    await match(s);
    // Onto a twin: the line folds in and its own section goes.
    await add(s, s.fx.gooden1, s.boxA, { slot: 4 });
    await s.me.mutation(api.collection.placeCopy, { copyId, slot: 4 });
    await match(s);
    const twin = await add(s, s.fx.futureStar, s.boxA, { slot: 0 });
    await s.me.mutation(api.collection.placeCopy, { copyId: twin.copyId, slot: null });
    await match(s);
  });

  test("a box move: the line leaves one box's sections and joins the other's", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 1, quantity: 3 });
    await s.me.mutation(api.collection.moveCopy, { copyId, toHomeId: s.boxB });
    await match(s);
    // A part of a stack split off into the other box.
    const again = await add(s, s.fx.strawberry2, s.boxA, { quantity: 4 });
    await s.me.mutation(api.collection.moveCopy, { copyId: again.copyId, toHomeId: s.boxB, quantity: 1 });
    await match(s);
    expect((await sectionsTruth(s.t, ME.subject, s.boxA)).stored).not.toEqual({});
  });

  test("lowering, then taking the last copy: the row goes with its last line", async () => {
    const s = await setup();
    await s.me.mutation(api.collectionInventory.setBoxQuantity, { cardId: s.fx.gooden1, boxId: s.boxA, quantity: 5 });
    await s.me.mutation(api.collectionInventory.setBoxQuantity, { cardId: s.fx.gooden1, boxId: s.boxA, quantity: 2 });
    await match(s);
    const line = await s.t.run(async (ctx) => (await ctx.db.query("collectionCopies").collect())[0]);
    await s.me.mutation(api.collection.removeCopy, { copyId: line._id });
    await match(s);
    expect((await sectionsTruth(s.t, ME.subject, s.boxA)).stored).toEqual({});
  });

  test("emptying a box into Unsorted moves every line's section with it", async () => {
    const s = await setup();
    await add(s, s.fx.gooden1, s.boxA, { slot: 0 });
    await add(s, s.fx.strawberry2, s.boxA, { slot: 4 });
    await s.me.mutation(api.collectionContainers.empty, { containerId: s.boxA });
    await match(s);
    expect((await sectionsTruth(s.t, ME.subject, s.boxA)).stored).toEqual({});
    const unsorted = await s.t.run(async (ctx) =>
      (await ctx.db.query("collectionContainers").collect()).find((c) => c.system === "unsorted"),
    );
    // Both lines are Base, in no row now: one section holding both.
    expect(Object.values((await sectionsTruth(s.t, ME.subject, unsorted!._id)).stored)).toEqual([{ lines: 2, copies: 2 }]);
  });

  test("the box's own per-row sums and version move with every write that moves a section row, and only then", async () => {
    const s = await setup();
    const stateOf = async (id: Id<"collectionContainers">) => (await s.t.run(async (ctx) => (await ctx.db.get(id))?.sections))!;
    const v0 = (await stateOf(s.boxA)).version;
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 1, quantity: 2 });
    const v1 = await stateOf(s.boxA);
    expect(v1.version).toBe(v0 + 1);
    expect(v1.rows[1]).toEqual({ lines: 1, copies: 2 });
    // A row move inside the box: the box's count stays, its sums and version move.
    await s.me.mutation(api.collection.placeCopy, { copyId, slot: 4 });
    const v2 = await stateOf(s.boxA);
    expect(v2.version).toBe(v1.version + 1);
    expect(v2.rows[1]).toEqual({ lines: 0, copies: 0 });
    expect(v2.rows[4]).toEqual({ lines: 1, copies: 2 });
    await match(s);
    // Into no row, then out to the other box: both boxes' sums follow.
    await s.me.mutation(api.collection.placeCopy, { copyId, slot: null });
    expect((await stateOf(s.boxA)).unplaced).toEqual({ lines: 1, copies: 2 });
    const b0 = (await stateOf(s.boxB)).version;
    await s.me.mutation(api.collection.moveCopy, { copyId, toHomeId: s.boxB });
    expect((await stateOf(s.boxA)).unplaced).toEqual({ lines: 0, copies: 0 });
    expect((await stateOf(s.boxB)).version).toBe(b0 + 1);
    await match(s);
    // A write that moves no count (a note) leaves the version alone.
    const before = (await stateOf(s.boxB)).version;
    await s.me.mutation(api.collection.updateCopy, { copyId, details: { quantity: 2, homeId: s.boxB, notes: "corner ding" } as never });
    expect((await stateOf(s.boxB)).version).toBe(before);
    await match(s);
  });

  test("a drifted row clears the state instead of going negative", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 1 });
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("collectionBoxSections").collect()) await ctx.db.delete(row._id);
    });
    await s.me.mutation(api.collection.removeCopy, { copyId });
    const state = await s.t.run(async (ctx) => (await ctx.db.get(s.boxA))?.sections ?? null);
    expect(state).toBeNull();
  });
});

describe("collectionBoxSections: the lazy build", () => {
  /** 1,200 lines: 200 in no row and 200 in each of rows 0-4, over three variants, in an UNBUILT box. */
  async function bigUnbuilt(s: S) {
    await s.t.run(async (ctx) => {
      const cards = [s.fx.gooden1, s.fx.strawberry2, s.fx.futureStar];
      const picked = await Promise.all(cards.map((id) => ctx.db.get(id)));
      const now = Date.now();
      let i = 0;
      for (const slot of [undefined, 0, 1, 2, 3, 4]) {
        for (let n = 0; n < 200; n++, i++) {
          const card = picked[i % 3]!;
          const variantId = card.selectorOptionId;
          const variant = await ctx.db.get(variantId);
          let up = variant;
          while (up && up.level !== "setName") up = up.parentId ? await ctx.db.get(up.parentId) : null;
          await ctx.db.insert("collectionCopies", {
            ownerId: ME.subject,
            cardId: card._id,
            variantId,
            setId: up!._id,
            homeId: s.boxA,
            ...(slot !== undefined ? { slot } : {}),
            quantity: 1 + (i % 2),
            condition: "Near Mint",
            lastUpdated: now,
          });
        }
      }
      await ctx.db.patch(s.boxA, { sections: undefined, count: { copies: 1800, lines: 1200 } });
    });
  }
  const copiesAt = (s: S, slot: number | undefined) =>
    s.t.run(async (ctx) =>
      (await ctx.db.query("collectionCopies").collect()).filter((c) => c.homeId === s.boxA && c.slot === slot),
    );

  test("ensureBoxSections builds an unbuilt box across steps, and is idempotent", async () => {
    const s = await setup();
    await bigUnbuilt(s);
    await s.me.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxA });
    const mid = await s.t.run(async (ctx) => (await ctx.db.get(s.boxA))?.sections);
    expect(mid?.state).toBe("building");
    // A second call while the chain is alive starts nothing.
    await s.me.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxA });
    await drainScheduled(s.t);
    const done = await s.t.run(async (ctx) => (await ctx.db.get(s.boxA))?.sections);
    expect(done).toMatchObject({ state: "built" });
    await expectSectionsMatchRecount(s.t, ME.subject, { homeId: s.boxA });
    await s.me.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxA });
    await drainScheduled(s.t);
    await expectSectionsMatchRecount(s.t, ME.subject, { homeId: s.boxA });
  });

  test("writes during the build count only behind the cursor, on both sides of a move", async () => {
    const s = await setup();
    await bigUnbuilt(s);
    await s.me.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxA });
    const cursor = await s.t.run(async (ctx) => (await ctx.db.get(s.boxA))?.sections);
    expect(cursor).toMatchObject({ state: "building", phase: "walk", slot: 3 });
    // Behind and ahead adds.
    // (A card not among the 1,200, whose own lines are under the per-card cap.)
    await add(s, s.fx.gold1, s.boxA, { slot: 0 });
    await add(s, s.fx.gold1, s.boxA, { slot: 4 });
    // Ahead -> behind, and behind -> ahead.
    const ahead = (await copiesAt(s, 4))[0];
    const behind = (await copiesAt(s, 0))[0];
    await s.me.mutation(api.collection.placeCopy, { copyId: ahead._id, slot: 0 });
    await s.me.mutation(api.collection.placeCopy, { copyId: behind._id, slot: 4 });
    // Deletes on each side.
    await s.me.mutation(api.collection.removeCopy, { copyId: (await copiesAt(s, 2))[0]._id });
    await s.me.mutation(api.collection.removeCopy, { copyId: (await copiesAt(s, 4))[1]._id });
    await drainScheduled(s.t);
    expect((await s.t.run(async (ctx) => (await ctx.db.get(s.boxA))?.sections)) ?? null).toMatchObject({ state: "built" });
    await expectSectionsMatchRecount(s.t, ME.subject, { homeId: s.boxA });
  });

  test("rebuild throws the rows away and counts again; a stale row is cleared first", async () => {
    const s = await setup();
    await add(s, s.fx.gooden1, s.boxA, { slot: 1 });
    await s.t.run(async (ctx) => {
      await ctx.db.insert("collectionBoxSections", {
        ownerId: ME.subject,
        homeId: s.boxA,
        slot: 3,
        lines: 9,
        copies: 9,
        lastUpdated: 1,
      });
    });
    await s.me.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxA, rebuild: true });
    await drainScheduled(s.t);
    await expectSectionsMatchRecount(s.t, ME.subject, { homeId: s.boxA });
  });

  test("a box that is not the caller's reads as not found", async () => {
    const s = await setup();
    await expect(
      s.t.withIdentity({ subject: "collector_them_002" }).mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxA }),
    ).rejects.toThrow(/isn't in your collection/);
  });
});
