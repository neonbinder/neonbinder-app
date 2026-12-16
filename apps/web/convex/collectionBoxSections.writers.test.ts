/**
 * NEO-815 — the writer-parity matrix: every write path that moves a copy keeps
 * the box's section rows and its per-row totals equal to a recount
 * (`expectSectionsMatchRecount`). `collectionBoxSections.test.ts` pins the
 * basics (add, row move, box move, empty, the lazy build); this file covers
 * the rest: split and fold-back, box <-> binder, a quantity edit and its undo,
 * `restoreCopy`, `moveOntoCatalogCard` (through an approval), the set-shape
 * `moveCards` and its `repointMovedCardCopies` chain, the trade flag, the
 * seed and clear hops, a removed box, drift, and an unbuilt box too big to
 * recount. The sale path is in `collectionBoxSections.sale.test.ts`.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { expectSectionsMatchRecount, rowTotalsTruth, sectionsTruth } from "./collectionBoxSections.test-helpers";
import { moveCards } from "./setShapeMove";
import type { Id } from "./_generated/dataModel";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "user_writersmeaaaa" };
const ADMIN = { subject: "user_admin", role: "admin" };

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
  const me = t.withIdentity(ME);
  const admin = t.withIdentity(ADMIN);
  const ensured = await me.mutation(api.collectionContainers.ensureSystem, {});
  const boxA = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box A" })).containerId;
  const boxB = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box B" })).containerId;
  const binder = (await me.mutation(api.collectionContainers.create, { kind: "binder", name: "Binder" })).containerId;
  return { t, fx, me, admin, boxA, boxB, binder, mainId: ensured.mainId as Id<"collectionContainers"> };
}
type S = Awaited<ReturnType<typeof setup>>;

const add = (s: S, cardId: Id<"cardChecklist">, homeId: Id<"collectionContainers">, details: Record<string, unknown> = {}) =>
  s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, homeId, ...details } as never });
const match = (s: S) => expectSectionsMatchRecount(s.t, ME.subject);
const stateOf = async (s: S, id: Id<"collectionContainers">) =>
  (await s.t.run(async (ctx) => (await ctx.db.get(id))?.sections)) ?? null;

describe("writer parity: moves between lines and homes", () => {
  test("a split into another box, then back: the fold-back leaves one line and one section", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 1, quantity: 4 });
    const split = await s.me.mutation(api.collection.moveCopy, { copyId, toHomeId: s.boxB, quantity: 1, slot: 2 });
    await match(s);
    expect((await sectionsTruth(s.t, ME.subject, s.boxA)).stored).toEqual(
      expect.objectContaining({ [Object.keys((await sectionsTruth(s.t, ME.subject, s.boxA)).stored)[0]]: { lines: 1, copies: 3 } }),
    );
    // The split-off line goes back and folds into the line it came from.
    const movedId = (split as { copyId: Id<"collectionCopies"> }).copyId;
    await s.me.mutation(api.collection.moveCopy, { copyId: movedId, toHomeId: s.boxA, slot: 1 });
    await match(s);
    expect(Object.values((await sectionsTruth(s.t, ME.subject, s.boxA)).stored)).toEqual([{ lines: 1, copies: 4 }]);
    expect((await sectionsTruth(s.t, ME.subject, s.boxB)).stored).toEqual({});
  });

  test("a fold into a twin in another row of the same box moves both rows' totals", async () => {
    const s = await setup();
    const a = await add(s, s.fx.gooden1, s.boxA, { slot: 0, quantity: 2 });
    await add(s, s.fx.gooden1, s.boxA, { slot: 3, quantity: 1 });
    await s.me.mutation(api.collection.placeCopy, { copyId: a.copyId, slot: 3 });
    await match(s);
    const rows = await rowTotalsTruth(s.t, ME.subject, s.boxA);
    expect(rows.stored?.["row 0"]).toEqual({ lines: 0, copies: 0 });
    expect(rows.stored?.["row 3"]).toEqual({ lines: 1, copies: 3 });
  });

  test("box to binder and back: the box's sections follow, and the binder keeps none", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 2, quantity: 2 });
    await add(s, s.fx.strawberry2, s.boxA, { slot: 2 });
    await s.me.mutation(api.collection.moveCopy, { copyId, toHomeId: s.binder });
    await match(s);
    expect((await stateOf(s, s.binder))).toBeNull();
    expect(Object.values((await sectionsTruth(s.t, ME.subject, s.boxA)).stored)).toEqual([{ lines: 1, copies: 1 }]);
    await s.me.mutation(api.collection.moveCopy, { copyId, toHomeId: s.boxA, slot: 4 });
    await match(s);
    expect(Object.values((await sectionsTruth(s.t, ME.subject, s.boxA)).stored).map((n) => n.copies).sort()).toEqual([1, 2]);
  });

  test("the trade flag on and off changes no section and no total", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 1, quantity: 2 });
    await add(s, s.fx.strawberry2, s.boxA);
    const before = { sections: await sectionsTruth(s.t, ME.subject, s.boxA), state: await stateOf(s, s.boxA) };
    await s.me.mutation(api.collection.setTrade, { copyId, on: true });
    await match(s);
    expect({ sections: await sectionsTruth(s.t, ME.subject, s.boxA), state: await stateOf(s, s.boxA) }).toEqual(before);
    await s.me.mutation(api.collection.setTrade, { copyId, on: false });
    await match(s);
    expect({ sections: await sectionsTruth(s.t, ME.subject, s.boxA), state: await stateOf(s, s.boxA) }).toEqual(before);
  });
});

describe("writer parity: quantity edits, deletes and restores", () => {
  test("setBoxQuantity up, down and out, then its undo and the undo's redo", async () => {
    const s = await setup();
    const set = (quantity: number) =>
      s.me.mutation(api.collectionInventory.setBoxQuantity, { cardId: s.fx.gooden1, boxId: s.boxA, quantity });
    await set(4);
    await match(s);
    const lowered = await set(1);
    await match(s);
    const undone = await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: lowered.inverse });
    await match(s);
    expect(Object.values((await sectionsTruth(s.t, ME.subject, s.boxA)).stored)).toEqual([{ lines: 1, copies: 4 }]);
    // The undo's own inverse redoes it.
    await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: undone.inverse });
    await match(s);
    const out = await set(0);
    await match(s);
    expect((await sectionsTruth(s.t, ME.subject, s.boxA)).stored).toEqual({});
    await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: out.inverse });
    await match(s);
    expect(Object.values((await sectionsTruth(s.t, ME.subject, s.boxA)).stored)).toEqual([{ lines: 1, copies: 1 }]);
  });

  test("removeCopy, then restoreCopy puts the section back", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 3, quantity: 2 });
    await add(s, s.fx.strawberry2, s.boxA, { slot: 3 });
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId });
    await match(s);
    await s.me.mutation(api.collection.restoreCopy, { cardId: removed.cardId, details: removed.details as never });
    await match(s);
    // Both cards are Base in row 3: one section holds both lines.
    expect(Object.values((await sectionsTruth(s.t, ME.subject, s.boxA)).stored)).toEqual([{ lines: 2, copies: 3 }]);
  });

  test("restoring into a row where a twin now sits folds, and the sums still equal a recount", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 3 });
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId });
    await add(s, s.fx.gooden1, s.boxA, { slot: 3 });
    await s.me.mutation(api.collection.restoreCopy, { cardId: removed.cardId, details: removed.details as never });
    await match(s);
  });
});

describe("writer parity: a private card becomes a catalog card", () => {
  test("an approval re-points the copies and folds into a twin; the sections follow", async () => {
    const s = await setup();
    const { requestId, privateCardId } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      cardNumber: "#7",
      player: "Mike Piazza",
    });
    await s.me.mutation(api.collection.addLineItem, {
      cardId: privateCardId,
      details: { quantity: 3, homeId: s.boxA, slot: 1 } as never,
    });
    await s.me.mutation(api.collection.addLineItem, {
      cardId: privateCardId,
      details: { quantity: 1, homeId: s.boxA, slot: 2, condition: "Mint" } as never,
    });
    // A twin of the NB card already sits in row 1, so the first line folds into it.
    await add(s, s.fx.gooden1, s.boxA, { slot: 1 });
    await match(s);
    await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId: s.fx.gooden1 });
    await match(s);
    const stored = Object.values((await sectionsTruth(s.t, ME.subject, s.boxA)).stored);
    expect(stored.map((n) => n.copies).sort()).toEqual([1, 4]);
  });
});

describe("writer parity: a card moved to another variant", () => {
  test("moveCards re-points the copies in its own transaction and the sections follow", async () => {
    const s = await setup();
    await add(s, s.fx.gooden1, s.boxA, { slot: 1, quantity: 2 });
    await add(s, s.fx.gooden1, s.boxB, { quantity: 1 });
    await add(s, s.fx.strawberry2, s.boxA, { slot: 1 });
    await s.t.run(async (ctx) => {
      const card = await ctx.db.get(s.fx.gooden1);
      await moveCards(ctx, s.fx.goldId, [{ card: card!, slotMap: {} }], 1_700_000_000_000);
    });
    await drainScheduled(s.t);
    await match(s);
    const moved = await s.t.run(async (ctx) =>
      (await ctx.db.query("collectionCopies").collect()).filter((c) => c.cardId === s.fx.gooden1).map((c) => c.variantId),
    );
    expect(new Set(moved)).toEqual(new Set([s.fx.goldId]));
  });

  test("the repoint chain moves sections for a copy it re-points later", async () => {
    const s = await setup();
    await add(s, s.fx.futureStar, s.boxA, { slot: 0, quantity: 2 });
    await add(s, s.fx.futureStar, s.boxB);
    // The card moved by some path; its copies still name the old variant.
    await s.t.run((ctx) => ctx.db.patch(s.fx.futureStar, { selectorOptionId: s.fx.goldId }));
    await s.t.mutation(internal.setShapeMove.repointMovedCardCopies, { cardIds: [s.fx.futureStar], index: 0, cursor: null });
    await drainScheduled(s.t);
    await match(s);
    const keys = Object.keys((await sectionsTruth(s.t, ME.subject, s.boxA)).stored);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain(`variant=${s.fx.goldId}`);
  });
});

describe("writer parity: the spec seed and clear hops", () => {
  const withSecret = async (fn: () => Promise<void>) => {
    process.env.TESTING_RESET_SECRET = "test-enabled";
    try {
      await fn();
    } finally {
      delete process.env.TESTING_RESET_SECRET;
    }
  };

  test("seed then clear keeps a built box equal to a recount, and the box's totals with it", async () => {
    const s = await setup();
    await withSecret(async () => {
      await s.me.mutation(api.testing.seedMyTestBoxLines, {
        containerId: s.boxA,
        cardIds: [s.fx.gooden1, s.fx.gooden1, s.fx.strawberry2, s.fx.futureStar],
      });
      await match(s);
      expect((await stateOf(s, s.boxA))?.state).toBe("built");
      await s.me.mutation(api.testing.clearMyTestBoxLines, { containerId: s.boxA });
      await match(s);
      expect((await sectionsTruth(s.t, ME.subject, s.boxA)).stored).toEqual({});
    });
  });

  test("seeding with `unbuilt` leaves no state, and a later ensure builds it to a recount", async () => {
    const s = await setup();
    await withSecret(async () => {
      await s.me.mutation(api.testing.seedMyTestBoxLines, {
        containerId: s.boxA,
        cardIds: [s.fx.gooden1, s.fx.strawberry2],
        unbuilt: true,
      });
    });
    expect(await stateOf(s, s.boxA)).toBeNull();
    await s.me.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxA });
    await drainScheduled(s.t);
    await expectSectionsMatchRecount(s.t, ME.subject, { homeId: s.boxA });
  });
});

describe("writer parity: removal, drift and a box too big to recount", () => {
  test("removing a box drops its section rows and leaves the other box's alone", async () => {
    const s = await setup();
    await add(s, s.fx.gooden1, s.boxA, { slot: 1 });
    await add(s, s.fx.strawberry2, s.boxB, { slot: 1 });
    // A box must be empty to go.
    await s.me.mutation(api.collectionContainers.empty, { containerId: s.boxA });
    await s.me.mutation(api.collectionContainers.remove, { containerId: s.boxA });
    await drainScheduled(s.t);
    // `empty` moved Box A's line into Unsorted, a box that keeps its own rows.
    const left = await s.t.run(async (ctx) => (await ctx.db.query("collectionBoxSections").collect()).map((r) => r.homeId));
    expect(left).not.toContain(s.boxA);
    expect(left).toContain(s.boxB);
    await match(s);
  });

  test("a drift clears the state, and rebuild restores a recount", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 1 });
    await add(s, s.fx.strawberry2, s.boxA, { slot: 2 });
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("collectionBoxSections").collect()) await ctx.db.delete(row._id);
    });
    await s.me.mutation(api.collection.removeCopy, { copyId });
    expect(await stateOf(s, s.boxA)).toBeNull();
    // Unbuilt: a later write touches nothing, and the check skips an unbuilt box.
    await add(s, s.fx.futureStar, s.boxA);
    expect(await stateOf(s, s.boxA)).toBeNull();
    await s.me.mutation(api.collectionBoxSections.ensureBoxSections, { containerId: s.boxA, rebuild: true });
    await drainScheduled(s.t);
    await expectSectionsMatchRecount(s.t, ME.subject, { homeId: s.boxA });
    expect((await stateOf(s, s.boxA))?.state).toBe("built");
  });

  test("a drifted total (not just a row) also clears the state", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 1 });
    await s.t.run(async (ctx) => {
      const box = await ctx.db.get(s.boxA);
      const sections = box!.sections!;
      await ctx.db.patch(s.boxA, { sections: { ...sections, rows: sections.rows.map(() => ({ lines: 0, copies: 0 })) } });
    });
    await s.me.mutation(api.collection.removeCopy, { copyId });
    expect(await stateOf(s, s.boxA)).toBeNull();
  });

  test("an unbuilt box over 5,000 lines takes writes without a section row or a recount", async () => {
    const s = await setup();
    await s.t.run((ctx) => ctx.db.patch(s.boxA, { sections: undefined, count: { copies: 6000, lines: 6000 } }));
    const { copyId } = await add(s, s.fx.gooden1, s.boxA, { slot: 1 });
    await s.me.mutation(api.collection.placeCopy, { copyId, slot: 2 });
    await add(s, s.fx.gooden1, s.boxA, { slot: 3, quantity: 2 });
    await s.me.mutation(api.collection.removeCopy, { copyId });
    const box = await s.t.run((ctx) => ctx.db.get(s.boxA));
    expect(box?.sections).toBeUndefined();
    // The stored count moved by exactly the writes (no recount of 6,000 lines).
    expect(box?.count).toEqual({ copies: 6002, lines: 6001 });
    expect(await s.t.run((ctx) => ctx.db.query("collectionBoxSections").collect())).toEqual([]);
  });
});
