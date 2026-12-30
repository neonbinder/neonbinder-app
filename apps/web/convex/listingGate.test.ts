/**
 * NEO-370 / NEO-844 — the add gate, end to end in convex-test.
 *
 * NEO-844 (Jason): "a user should not be able to put a card in a box without a
 * price, that could mean a blank price on the card because then it would fall
 * through to the common price." So every door that puts a catalog card into a
 * BOX needs the owner's common price for that card's exact variant, whether or
 * not the owner syncs, whether or not the box lists, raw or graded; a price of
 * the copy's own does not stand in. NEO-975: the one door where it does is a
 * save from a photo intake run (`ownPriceStands`), and a run starts with no
 * common price. What stays free: a binder, the owner's private cards, lowering, removing, editing a copy without raising it, moving
 * out of a box, and a move from one box to another (which keeps NEO-370's rule).
 *
 * NEO-370: on top of that, a collector set up for syncing adding raw copies to
 * a LISTED box needs a condition (never held for a slab). That half is pinned
 * in `lib/listingReadiness.test.ts`: since NEO-380 every raw add takes the
 * collector's default condition, so only a line stored without one can lack it.
 *
 *   - `forHome`, the screens' subscribed read, sections one and two;
 *   - every door, with and without a common price: sections three on.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { PAUSED_PLATFORMS_ENV } from "./lib/marketplacePause";
import { COMMON_PRICE_ERROR, LISTING_GATE_ERROR, listingGateMessage, ListingGate } from "./listingGate";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_370_gate" };
const THEM = { subject: "collector_them_370_gate" };
const JOB = "job-gate-1";

let harnesses: Array<ReturnType<typeof convexTest>> = [];
afterEach(async () => {
  for (const t of harnesses) await drainScheduled(t);
  harnesses = [];
});

async function setup() {
  const t = convexTest(schema, modules);
  harnesses.push(t);
  const fx = await seedCollectionCatalog(t);
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" })).containerId;
  const binder = (await me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
  const inPerson = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Table box" }))
    .containerId;
  await t.run((ctx) => ctx.db.patch(inPerson, { listedOnMarketplaces: false }));
  await t.run((ctx) =>
    ctx.db.insert("placeholderJobs", {
      jobId: JOB,
      userId: ME.subject,
      objectPath: `placeholders/${ME.subject}/${JOB}/`,
      createdAt: 0,
      mode: "stream",
      status: "collecting",
    }),
  );
  return { t, fx, me, them: t.withIdentity(THEM), box, binder, inPerson };
}
type S = Awaited<ReturnType<typeof setup>>;

/** BSC syncing for ME: the state row a saved sign-in stamps. */
const syncOn = (s: S, extra: Record<string, unknown> = {}) =>
  s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingStates", {
      ownerId: ME.subject,
      platform: "bsc",
      listingStartedAt: 1,
      lastUpdated: 0,
      ...extra,
    }),
  );

const priceBase = (s: S, priceCents = 25) =>
  s.t.run((ctx) =>
    ctx.db.insert("variantCommonPrices", { ownerId: ME.subject, variantId: s.fx.baseId, priceCents, lastUpdated: 0 }),
  );

async function paused(body: () => Promise<void>) {
  const before = process.env[PAUSED_PLATFORMS_ENV];
  process.env[PAUSED_PLATFORMS_ENV] = "buysportscards";
  try {
    await body();
  } finally {
    if (before === undefined) delete process.env[PAUSED_PLATFORMS_ENV];
    else process.env[PAUSED_PLATFORMS_ENV] = before;
  }
}

const copies = (s: S) => s.t.run((ctx) => ctx.db.query("collectionCopies").collect());

const gateOf = (s: S, homeId: Id<"collectionContainers"> | string | undefined, variantId?: string) =>
  s.me.query(api.listingGate.forHome, {
    ...(homeId !== undefined ? { homeId } : {}),
    ...(variantId !== undefined ? { variantId } : {}),
  });

const raise = (s: S, homeId: Id<"collectionContainers">, quantity = 1) =>
  s.me.mutation(api.collectionInventory.setBoxQuantity, {
    cardId: s.fx.gooden1,
    boxId: homeId,
    quantity,
  });

/** The refusal as the screens show it. */
async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await p;
  } catch (error) {
    return (error as { data: { code: string; message: string } }).data;
  }
  throw new Error("expected a refusal");
}

const PRICE_WORDS = "Set a common price for this checklist first.";

describe("forHome: what a screen needs to hold an add", () => {
  test("no listing state: nothing lists, but a box still asks for the common price", async () => {
    const s = await setup();
    expect(await gateOf(s, s.box, s.fx.baseId)).toEqual({
      syncing: false,
      applies: false,
      commonPriceRequired: true,
      commonPriceCents: null,
      variantHasCards: true,
    });
    await priceBase(s, 40);
    expect(await gateOf(s, s.box, s.fx.baseId)).toEqual({
      syncing: false,
      applies: false,
      commonPriceRequired: true,
      commonPriceCents: 40,
      variantHasCards: true,
    });
    await raise(s, s.box, 2);
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.strawberry2, homeId: s.box });
    expect((await copies(s)).reduce((n, c) => n + c.quantity, 0)).toBe(3);
  });

  test("syncing into a listed box: the condition rule applies too, and the common price is read for the variant", async () => {
    const s = await setup();
    await syncOn(s);
    expect(await gateOf(s, s.box, s.fx.baseId)).toEqual({
      syncing: true,
      applies: true,
      commonPriceRequired: true,
      commonPriceCents: null,
      variantHasCards: true,
    });
    await priceBase(s, 0);
    expect(await gateOf(s, s.box, s.fx.baseId)).toMatchObject({ applies: true, commonPriceRequired: true, commonPriceCents: 0 });
  });

  test("the E2E test marker holds the owner off the listing rule, not the price", async () => {
    const s = await setup();
    await syncOn(s, { testListingOff: true });
    expect(await gateOf(s, s.box, s.fx.baseId)).toMatchObject({ syncing: false, applies: false, commonPriceRequired: true });
    await priceBase(s);
    await raise(s, s.box);
  });

  test("a dormant row (a removed sign-in, a seller conflict) is not syncing", async () => {
    const s = await setup();
    await syncOn(s, { dormant: "noCredentials" });
    expect(await gateOf(s, s.box, s.fx.baseId)).toMatchObject({ syncing: false, applies: false, commonPriceRequired: true });
  });

  test("a platform NB paused for everyone: nothing lists, and a priced add goes through", async () => {
    const s = await setup();
    await syncOn(s);
    await priceBase(s);
    await paused(async () => {
      expect(await gateOf(s, s.box, s.fx.baseId)).toMatchObject({ syncing: false, applies: false, commonPriceRequired: true });
      await raise(s, s.box);
    });
    expect(await copies(s)).toHaveLength(1);
  });

  test("an in-person box never lists but still needs the price; a binder needs neither", async () => {
    const s = await setup();
    await syncOn(s);
    await priceBase(s, 25);
    expect(await gateOf(s, s.binder, s.fx.baseId)).toEqual({
      syncing: true,
      applies: false,
      commonPriceRequired: false,
      commonPriceCents: null,
      variantHasCards: true,
    });
    expect(await gateOf(s, s.inPerson, s.fx.baseId)).toEqual({
      syncing: true,
      applies: false,
      commonPriceRequired: true,
      commonPriceCents: 25,
      variantHasCards: true,
    });
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1, homeId: s.binder });
    await raise(s, s.inPerson, 3);
    expect((await copies(s)).reduce((n, c) => n + c.quantity, 0)).toBe(4);
  });

  test("no home, a junk id, or someone else's box reads as no gate", async () => {
    const s = await setup();
    await syncOn(s);
    await priceBase(s);
    const theirs = await s.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: THEM.subject, kind: "box", name: "Theirs", lastUpdated: 0 }),
    );
    for (const homeId of [undefined, "not-an-id", theirs]) {
      expect(await gateOf(s, homeId, s.fx.baseId)).toEqual({
        syncing: true,
        applies: false,
        commonPriceRequired: false,
        commonPriceCents: null,
        variantHasCards: true,
      });
    }
  });

  test("a common price on another variant is not this variant's price", async () => {
    const s = await setup();
    await s.t.run((ctx) =>
      ctx.db.insert("variantCommonPrices", { ownerId: ME.subject, variantId: s.fx.futureStarsId, priceCents: 25, lastUpdated: 0 }),
    );
    expect(await gateOf(s, s.box, s.fx.baseId)).toMatchObject({ commonPriceRequired: true, commonPriceCents: null });
  });

  test("variantHasCards (NEO-452): true with no variant, true for a set with cards, false for one without or for a junk id", async () => {
    const s = await setup();
    await syncOn(s);
    expect(await gateOf(s, s.box)).toMatchObject({ variantHasCards: true, commonPriceCents: null });
    expect(await gateOf(s, s.box, s.fx.baseId)).toMatchObject({ variantHasCards: true });
    expect(await gateOf(s, s.box, s.fx.setId)).toMatchObject({ variantHasCards: false });
    expect(await gateOf(s, s.box, "not-a-variant-id")).toMatchObject({ variantHasCards: false, commonPriceCents: null });
    // A real id of another table is not a variant either.
    expect(await gateOf(s, s.box, s.box)).toMatchObject({ variantHasCards: false });
  });

  test("variantHasCards is answered for a binder, an unknown home, and a collector who doesn't sync", async () => {
    const s = await setup();
    expect(await gateOf(s, s.box, s.fx.setId)).toEqual({
      syncing: false,
      applies: false,
      commonPriceRequired: true,
      commonPriceCents: null,
      variantHasCards: false,
    });
    expect(await gateOf(s, undefined, s.fx.baseId)).toMatchObject({ variantHasCards: true });
    await syncOn(s);
    expect(await gateOf(s, s.binder, s.fx.setId)).toEqual({
      syncing: true,
      applies: false,
      commonPriceRequired: false,
      commonPriceCents: null,
      variantHasCards: false,
    });
    expect(await gateOf(s, "not-an-id", s.fx.setId)).toMatchObject({ applies: false, variantHasCards: false });
    expect(await gateOf(s, s.box, s.fx.setId)).toEqual({
      syncing: true,
      applies: true,
      commonPriceRequired: true,
      commonPriceCents: null,
      variantHasCards: false,
    });
  });

  test("forHome is signed-in only", async () => {
    const s = await setup();
    await expect(s.t.query(api.listingGate.forHome, {})).rejects.toThrow(/Not authenticated/);
  });
});

/**
 * Every door that puts a catalog card into a box, as one table: the same
 * refusal (COMMON_PRICE_NEEDED, nothing written) whether the owner syncs or
 * not, into a listed box or an in-person one.
 */
const WHERE: Array<{ name: string; sync: boolean; home: "box" | "inPerson" }> = [
  { name: "a collector who syncs, into a listed box", sync: true, home: "box" },
  { name: "a collector who syncs, into an in-person box", sync: true, home: "inPerson" },
  { name: "a collector who syncs nowhere, into a box", sync: false, home: "box" },
  { name: "a collector who syncs nowhere, into an in-person box", sync: false, home: "inPerson" },
];

const unprice = (s: S) =>
  s.t.run(async (ctx) => {
    for (const row of await ctx.db.query("variantCommonPrices").collect()) await ctx.db.delete(row._id);
  });

/** Stocked while priced, then the price taken away: a line that is in a box and whose set has no common price now. */
async function stocked(s: S, homeId: Id<"collectionContainers">, quantity = 2) {
  await priceBase(s);
  await raise(s, homeId, quantity);
  await unprice(s);
  return (await copies(s)).find((c) => c.homeId === homeId)!;
}

describe.each(WHERE)("the doors, $name", ({ sync, home }) => {
  const homeOf = (s: S) => (home === "box" ? s.box : s.inPerson);
  const begin = async () => {
    const s = await setup();
    if (sync) await syncOn(s);
    return s;
  };
  const refused = async (s: S, p: Promise<unknown>) => {
    const out = await refusal(p);
    expect(out).toEqual({ code: COMMON_PRICE_ERROR, message: PRICE_WORDS });
    expect(await copies(s)).toEqual(await before.get(s));
  };
  const before = new WeakMap<S, unknown>();
  const watch = async (s: S) => void before.set(s, await copies(s));

  test("Have, a range and a line item are refused with no common price, writing nothing", async () => {
    const s = await begin();
    await watch(s);
    await refused(s, s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1, homeId: homeOf(s) }));
    await refused(s, s.me.mutation(api.collection.addHaves, { cardIds: [s.fx.gooden1, s.fx.strawberry2], homeId: homeOf(s) }));
    await refused(
      s,
      s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, homeId: homeOf(s) } }),
    );
    await priceBase(s);
    await s.me.mutation(api.collection.addHaves, { cardIds: [s.fx.gooden1, s.fx.strawberry2], homeId: homeOf(s) });
    expect(await copies(s)).toHaveLength(2);
  });

  test("a price of the copy's own does not stand in, zero included", async () => {
    const s = await begin();
    await watch(s);
    for (const minPriceCents of [0, 500]) {
      await refused(
        s,
        s.me.mutation(api.collection.addLineItem, {
          cardId: s.fx.gooden1,
          details: { quantity: 1, homeId: homeOf(s), minPriceCents },
        }),
      );
    }
  });

  test("a graded copy needs the common price too, and a common price of zero is a price", async () => {
    const s = await begin();
    await watch(s);
    const graded = { quantity: 1, homeId: homeOf(s), grading: { grader: "PSA", grade: "9" } };
    await refused(s, s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: graded }));
    await priceBase(s, 0);
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: graded });
    expect(await copies(s)).toHaveLength(1);
  });

  test("a quick count raise is refused; a lower never is", async () => {
    const s = await begin();
    const line = await stocked(s, homeOf(s), 2);
    await watch(s);
    await refused(s, raise(s, homeOf(s), 3));
    await raise(s, homeOf(s), 1);
    expect((await copies(s)).map((c) => c._id === line._id && c.quantity)).toContain(1);
    await raise(s, homeOf(s), 0);
    expect(await copies(s)).toEqual([]);
  });

  /**
   * An Undo keeps origin/main's gate exactly (NEO-844): cards boxed before the
   * common price rule may have none, so only that requirement is skipped. What
   * is left is NEO-370's: a syncing owner putting cards into a LISTED box needs
   * a price of the copy's own or the common price.
   */
  const undoHeld = sync && home === "box";
  const heldWords = {
    code: LISTING_GATE_ERROR,
    message: listingGateMessage("Show box", { needsPrice: true, needsCondition: false }),
  };

  test("an Undo of a removal puts the line back with no common price; a fresh add is still refused", async () => {
    const s = await begin();
    const line = await stocked(s, homeOf(s), 1);
    const gone = await s.me.mutation(api.collection.removeCopy, { copyId: line._id });
    expect(await copies(s)).toEqual([]);
    await watch(s);
    await refused(s, s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, homeId: homeOf(s) } }));
    if (undoHeld) {
      // As on main: a syncing owner, a listed box, no price of its own and no common price.
      expect(await refusal(s.me.mutation(api.collection.restoreCopy, gone.removed))).toEqual(heldWords);
      expect(await copies(s)).toEqual([]);
      await s.me.mutation(api.collection.restoreCopy, {
        ...gone.removed,
        details: { ...gone.removed.details, minPriceCents: 40 },
      });
    } else {
      await s.me.mutation(api.collection.restoreCopy, gone.removed);
    }
    expect(await copies(s)).toHaveLength(1);
    expect(await s.t.run((ctx) => ctx.db.query("variantCommonPrices").collect())).toEqual([]);
  });

  test("an Undo of a lowered count restores or raises a line with no common price (a forged inverse too); a fresh raise is refused", async () => {
    const s = await begin();
    await stocked(s, homeOf(s), 2);
    const lowered = await raise(s, homeOf(s), 1); // lowering is free
    const emptied = await raise(s, homeOf(s), 0);
    await watch(s);
    await refused(s, raise(s, homeOf(s), 3));
    const forged = { cardId: s.fx.gooden1, boxId: homeOf(s), steps: [{ op: "restore" as const, quantity: 5 }] };
    if (undoHeld) {
      expect(await refusal(s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: lowered.inverse }))).toEqual(heldWords);
      expect(await refusal(s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: forged }))).toEqual(heldWords);
      expect(await copies(s)).toEqual([]);
      await priceBase(s);
      await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: emptied.inverse });
      await unprice(s);
    } else {
      await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: emptied.inverse });
      await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: forged });
    }
    expect((await copies(s)).length).toBeGreaterThan(0);
    // The inverse of a raise is a lower: it goes with no price anywhere.
    await priceBase(s);
    const raised = await raise(s, homeOf(s), 9);
    await unprice(s);
    await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: raised.inverse });
    expect(await s.t.run((ctx) => ctx.db.query("variantCommonPrices").collect())).toEqual([]);
  });

  test("NEO-975: a photo intake run into the box starts with no common price, and writes none", async () => {
    const s = await begin();
    await s.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: homeOf(s), variantId: s.fx.baseId });
    expect(await s.t.run((ctx) => ctx.db.query("intakeRuns").collect())).toHaveLength(1);
    expect(await s.t.run((ctx) => ctx.db.query("variantCommonPrices").collect())).toEqual([]);
  });

  // Every other public door that adds into a box. `addHave` and `addHaves` take no price; an Undo
  // is not an add. `fileAs` and `changeVersion` are pinned beside their own fixtures.
  test("NEO-975: only an intake save takes a price of the copy's own: a new line, a raise and a move in are still refused", async () => {
    const s = await begin();
    const line = await stocked(s, homeOf(s), 1);
    await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.strawberry2,
      details: { quantity: 1, homeId: s.binder, minPriceCents: 500 },
    });
    const inBinder = (await copies(s)).find((c) => c.homeId === s.binder)!;
    for (const minPriceCents of [0, 500]) {
      await s.t.run((ctx) => ctx.db.patch(line._id, { minPriceCents }));
      await watch(s);
      await refused(
        s,
        s.me.mutation(api.collection.addLineItem, {
          cardId: s.fx.gooden1,
          details: { quantity: 1, homeId: homeOf(s), minPriceCents },
        }),
      );
      await refused(
        s,
        s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 2, minPriceCents } }),
      );
      await refused(s, raise(s, homeOf(s), 2));
      await refused(
        s,
        s.me.mutation(api.collection.moveCopy, { copyId: inBinder._id, toHomeId: homeOf(s), minPriceCents }),
      );
      await refused(s, s.me.mutation(api.collection.moveCopy, { copyId: inBinder._id, toHomeId: homeOf(s) }));
    }
  });

  test("a binder card sold into the box (Sell) needs the common price, whatever price the sale names", async () => {
    const s = await begin();
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1, homeId: s.binder });
    const [row] = await copies(s);
    await watch(s);
    for (const minPriceCents of [undefined, 0, 40]) {
      await refused(
        s,
        s.me.mutation(api.collection.moveCopy, {
          copyId: row._id,
          toHomeId: homeOf(s),
          ...(minPriceCents !== undefined ? { minPriceCents } : {}),
        }),
      );
    }
    await priceBase(s);
    await s.me.mutation(api.collection.moveCopy, { copyId: row._id, toHomeId: homeOf(s), minPriceCents: 40 });
    expect((await copies(s))[0]).toMatchObject({ homeId: homeOf(s), minPriceCents: 40 });
    // The sale never writes the common price.
    expect(await s.t.run((ctx) => ctx.db.query("variantCommonPrices").collect())).toHaveLength(1);
  });

  test("a graded binder card moved into the box needs it too", async () => {
    const s = await begin();
    await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: { quantity: 1, homeId: s.binder, grading: { grader: "PSA", grade: "9" } },
    });
    const [row] = await copies(s);
    await watch(s);
    await refused(s, s.me.mutation(api.collection.moveCopy, { copyId: row._id, toHomeId: homeOf(s) }));
  });

  test("editing a copy: raising its quantity is an add (refused), a plain edit and a lower are not", async () => {
    const s = await begin();
    const line = await stocked(s, homeOf(s), 3);
    await watch(s);
    await refused(s, s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 4 } }));
    // A plain edit (the notes, the same quantity) and a lower go through with no price at all.
    await s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 3, notes: "corner ding" } });
    await s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 2, notes: "corner ding" } });
    expect((await copies(s))[0]).toMatchObject({ quantity: 2, notes: "corner ding" });
    await priceBase(s);
    await s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 5, notes: "corner ding" } });
    expect((await copies(s))[0].quantity).toBe(5);
  });

  test("raising a graded copy's quantity is refused too", async () => {
    const s = await begin();
    await priceBase(s);
    const { copyId } = await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: { quantity: 1, homeId: homeOf(s), grading: { grader: "PSA", grade: "9" } },
    });
    await unprice(s);
    await watch(s);
    await refused(
      s,
      s.me.mutation(api.collection.updateCopy, {
        copyId,
        details: { quantity: 2, grading: { grader: "PSA", grade: "9" } },
      }),
    );
  });

  test("NEO-975: removing a boxed copy's own price with no common price is refused, zero included, and nothing changes", async () => {
    const s = await begin();
    const line = await stocked(s, homeOf(s), 1);
    for (const minPriceCents of [0, 500]) {
      await s.t.run((ctx) => ctx.db.patch(line._id, { minPriceCents }));
      await watch(s);
      await refused(s, s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 1 } }));
      await refused(
        s,
        s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 1, notes: "corner ding" } }),
      );
    }
    await priceBase(s);
    await s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 1 } });
    expect((await copies(s))[0].minPriceCents).toBeUndefined();
  });

  test("NEO-975: removing a graded boxed copy's own price is refused too", async () => {
    const s = await begin();
    await priceBase(s);
    const grading = { grader: "PSA", grade: "9" };
    const { copyId } = await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: { quantity: 1, homeId: homeOf(s), grading, minPriceCents: 500 },
    });
    await unprice(s);
    await watch(s);
    await refused(s, s.me.mutation(api.collection.updateCopy, { copyId, details: { quantity: 1, grading } }));
  });

  test("NEO-975: with no common price a boxed copy's own price still changes, to zero too, and a line that never had one is still edited", async () => {
    const s = await begin();
    const line = await stocked(s, homeOf(s), 1);
    await s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 1, notes: "corner ding" } });
    expect((await copies(s))[0]).toMatchObject({ notes: "corner ding" });
    for (const minPriceCents of [900, 500, 0]) {
      await s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 1, minPriceCents } });
      expect((await copies(s))[0].minPriceCents).toBe(minPriceCents);
    }
  });

  test("NEO-975: an Undo of an edit that first priced a boxed copy takes the price off again with no common price", async () => {
    const s = await begin();
    const line = await stocked(s, homeOf(s), 1);
    const priced = await s.me.mutation(api.collection.updateCopy, {
      copyId: line._id,
      details: { quantity: 1, minPriceCents: 500 },
    });
    await s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: priced.previous, undo: true });
    expect((await copies(s))[0].minPriceCents).toBeUndefined();
  });

  test("an Undo of an edit that lowered a quantity raises it again with no common price; a fresh raise is refused", async () => {
    const s = await begin();
    const line = await stocked(s, homeOf(s), 3);
    const lowered = await s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 2 } });
    await watch(s);
    await refused(s, s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: lowered.previous }));
    // The flag is the client's undo alone; main held no raise on an edit, syncing or not.
    await s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: lowered.previous, undo: true });
    expect((await copies(s))[0].quantity).toBe(3);
    expect(await s.t.run((ctx) => ctx.db.query("variantCommonPrices").collect())).toEqual([]);
  });

  test("an Undo of Take off sale puts the card back in the box with no common price; a fresh move in is refused", async () => {
    const s = await begin();
    const line = await stocked(s, homeOf(s), 1);
    await s.t.run((ctx) => ctx.db.patch(line._id, { minPriceCents: 40 }));
    const off = await s.me.mutation(api.collection.moveCopy, { copyId: line._id, toHomeId: s.binder });
    expect(off.from.minPriceCents).toBe(40);
    await watch(s);
    const back = { copyId: off.copyId, toHomeId: homeOf(s), minPriceCents: off.from.minPriceCents };
    await refused(s, s.me.mutation(api.collection.moveCopy, back));
    // The card's own price counts on an undo, as on main, so even a syncing owner's listed box takes it.
    await s.me.mutation(api.collection.moveCopy, { ...back, undo: true });
    expect((await copies(s))[0]).toMatchObject({ homeId: homeOf(s), minPriceCents: 40 });
  });

  test("an Undo of Take off sale for a card with no price of its own is held only as on main (syncing, listed box)", async () => {
    const s = await begin();
    const line = await stocked(s, homeOf(s), 1);
    const off = await s.me.mutation(api.collection.moveCopy, { copyId: line._id, toHomeId: s.binder });
    await watch(s);
    await refused(s, s.me.mutation(api.collection.moveCopy, { copyId: off.copyId, toHomeId: homeOf(s) }));
    const undo = s.me.mutation(api.collection.moveCopy, { copyId: off.copyId, toHomeId: homeOf(s), undo: true });
    if (undoHeld) {
      expect(await refusal(undo)).toEqual(heldWords);
      expect((await copies(s))[0].homeId).toBe(s.binder);
    } else {
      await undo;
      expect((await copies(s))[0].homeId).toBe(homeOf(s));
    }
  });

  test("taking cards out is never held: removing, moving to a binder, and moving to another box", async () => {
    const s = await begin();
    // Out of a listed box into another listed one, or between in-person boxes: neither is held.
    const other = (await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Back stock" })).containerId;
    if (home === "inPerson") await s.t.run((ctx) => ctx.db.patch(other, { listedOnMarketplaces: false }));
    await stocked(s, homeOf(s), 3);
    const [line] = await copies(s);
    await s.me.mutation(api.collection.moveCopy, { copyId: line._id, toHomeId: other });
    const moved = (await copies(s)).find((c) => c.homeId === other)!;
    await s.me.mutation(api.collection.moveCopy, { copyId: moved._id, toHomeId: s.binder });
    const inBinder = (await copies(s))[0];
    expect(inBinder.homeId).toBe(s.binder);
    await s.me.mutation(api.collection.removeCopy, { copyId: inBinder._id });
    expect(await copies(s)).toEqual([]);
  });
});

describe("a binder and a private card are never held", () => {
  test("a binder takes cards with no common price, syncing or not, and so does Main", async () => {
    const s = await setup();
    await syncOn(s);
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1, homeId: s.binder });
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.strawberry2 });
    await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: { quantity: 2, homeId: s.binder, grading: { grader: "PSA", grade: "9" } },
    });
    const [line] = await copies(s);
    await s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 5 } });
    expect((await copies(s)).reduce((n, c) => n + c.quantity, 0)).toBe(8);
    await s.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: s.binder, variantId: s.fx.baseId });
  });

  test("a copy of the owner's own private card goes into a box with no price: it has no variant, so no common price", async () => {
    const s = await setup();
    const { privateCardId } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      cardNumber: "#9",
      player: "Home-made",
    });
    await s.me.mutation(api.collection.addHave, { cardId: privateCardId, homeId: s.box });
    const [row] = await copies(s);
    await s.me.mutation(api.collection.updateCopy, { copyId: row._id, details: { quantity: 3 } });
    expect((await copies(s))[0]).toMatchObject({ homeId: s.box, quantity: 3 });
    // NEO-975: nor is taking its own price off again.
    await s.me.mutation(api.collection.updateCopy, { copyId: row._id, details: { quantity: 3, minPriceCents: 500 } });
    await s.me.mutation(api.collection.updateCopy, { copyId: row._id, details: { quantity: 3 } });
    expect((await copies(s))[0].minPriceCents).toBeUndefined();
  });

  test("NEO-975: a binder card's own price comes off with no common price", async () => {
    const s = await setup();
    await syncOn(s);
    const { copyId } = await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: { quantity: 1, homeId: s.binder, minPriceCents: 500 },
    });
    await s.me.mutation(api.collection.updateCopy, { copyId, details: { quantity: 1 } });
    expect((await copies(s))[0].minPriceCents).toBeUndefined();
  });
});

describe("a move from one box to another keeps NEO-370's rule", () => {
  test("between listed boxes nothing is held, with no common price and no price of its own", async () => {
    const s = await setup();
    await syncOn(s);
    const other = (await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Back stock" })).containerId;
    const line = await stocked(s, s.box, 1);
    await s.me.mutation(api.collection.moveCopy, { copyId: line._id, toHomeId: other });
    expect((await copies(s))[0].homeId).toBe(other);
  });

  test("out of an in-person box into a listed one, a syncing owner needs the copy's own price or the common price", async () => {
    const s = await setup();
    await syncOn(s);
    const line = await stocked(s, s.inPerson, 1);
    const refused = await refusal(s.me.mutation(api.collection.moveCopy, { copyId: line._id, toHomeId: s.box }));
    expect(refused).toEqual({
      code: LISTING_GATE_ERROR,
      message: listingGateMessage("Show box", { needsPrice: true, needsCondition: false }),
    });
    expect(refused.message).toBe(
      "Show box sells on your marketplaces, so cards going in need a price first. Set a common price for the checklist, or give the card a price of its own.",
    );
    expect((await copies(s))[0].homeId).toBe(s.inPerson);
    await s.me.mutation(api.collection.moveCopy, { copyId: line._id, toHomeId: s.box, minPriceCents: 10 });
    expect((await copies(s))[0]).toMatchObject({ homeId: s.box, minPriceCents: 10 });
  });

  test("a missing condition still holds that move when the move brings a price", async () => {
    const s = await setup();
    await syncOn(s);
    const line = await stocked(s, s.inPerson, 1);
    await s.t.run((ctx) => ctx.db.patch(line._id, { condition: undefined }));
    expect(
      await refusal(s.me.mutation(api.collection.moveCopy, { copyId: line._id, toHomeId: s.box, minPriceCents: 40 })),
    ).toEqual({
      code: LISTING_GATE_ERROR,
      message: listingGateMessage("Show box", { needsPrice: false, needsCondition: true }),
    });
  });

  test("a slab out of an in-person box into a listed one is never held; neither is any move for a collector who syncs nowhere", async () => {
    const s = await setup();
    await priceBase(s);
    await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.strawberry2,
      details: { quantity: 1, homeId: s.inPerson, grading: { grader: "PSA", grade: "9" } },
    });
    await raise(s, s.inPerson, 1);
    await unprice(s);
    await syncOn(s);
    const all = await copies(s);
    await s.me.mutation(api.collection.moveCopy, { copyId: all.find((c) => c.grading)!._id, toHomeId: s.box });
    expect((await copies(s)).find((c) => c.grading)?.homeId).toBe(s.box);
  });
});

describe("the condition rule, unchanged (NEO-370, NEO-380)", () => {
  test("a priced quick count passes and writes the collector's default condition, whichever it is", async () => {
    const s = await setup();
    await syncOn(s);
    await priceBase(s);
    await raise(s, s.box, 1);
    expect((await copies(s)).map((c) => c.condition)).toEqual(["Excellent"]);
    await s.me.mutation(api.userProfile.setDefaultCondition, { condition: "Near Mint" });
    await s.me.mutation(api.collectionInventory.setBoxQuantity, {
      cardId: s.fx.strawberry2,
      boxId: s.box,
      quantity: 1,
    });
    expect((await copies(s)).map((c) => c.condition).sort()).toEqual(["Excellent", "Near Mint"]);
  });

  test("a priced photo intake run passes with no condition of its own: the collector's default stands in", async () => {
    const s = await setup();
    await syncOn(s);
    await priceBase(s);
    await s.me.mutation(api.userProfile.setDefaultCondition, { condition: "Near Mint" });
    const runId = await s.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: s.box, variantId: s.fx.baseId });
    expect(await s.me.query(api.intakeRuns.getIntakeRun, { runId })).not.toBeNull();
  });

  test("NEO-431: a raise onto a photo line is judged on that line's condition: none is refused, its own stacks", async () => {
    const s = await setup();
    await priceBase(s);
    await raise(s, s.box, 1);
    const [line] = await copies(s);
    const { photoId } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
      ownerId: ME.subject,
      copyId: line._id,
      side: "front",
      contentType: "image/jpeg",
      imageBytes: 1,
      thumbBytes: 1,
    });
    await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
    await syncOn(s);
    await raise(s, s.box, 2);
    expect((await copies(s)).map((c) => c.quantity)).toEqual([2]);
    // A line from before every add carried a condition: only the condition is missing.
    await s.t.run((ctx) => ctx.db.patch(line._id, { condition: undefined }));
    expect(await refusal(raise(s, s.box, 3))).toEqual({
      code: LISTING_GATE_ERROR,
      message: listingGateMessage("Show box", { needsPrice: false, needsCondition: true }),
    });
    expect((await copies(s)).map((c) => c.quantity)).toEqual([2]);
    // Both missing: the refusal says both, under the common price's code.
    await unprice(s);
    expect(await refusal(raise(s, s.box, 3))).toEqual({
      code: COMMON_PRICE_ERROR,
      message: "Set a common price for this checklist and give the card a condition first.",
    });
    // A collector who syncs nowhere is never held for a condition.
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("marketplaceListingStates").collect()) await ctx.db.delete(row._id);
    });
    await priceBase(s);
    await raise(s, s.box, 3);
    expect((await copies(s)).map((c) => c.quantity)).toEqual([3]);
  });

  test("NEO-975: where the copy's own price stands in, the condition is still asked, and the refusal names the set", async () => {
    const s = await setup();
    await syncOn(s);
    const attempt = (ownPriceCents: number | undefined, condition: string | undefined) =>
      s.t.run(async (ctx) => {
        const home = (await ctx.db.get(s.box))!;
        await new ListingGate(ctx, ME.subject).require(
          home,
          { variantId: s.fx.baseId, graded: false, condition, ownPriceCents },
          { ownPriceStands: true },
        );
      });
    expect(await refusal(attempt(50, undefined))).toEqual({
      code: LISTING_GATE_ERROR,
      message: listingGateMessage("Show box", { needsPrice: false, needsCondition: true }),
    });
    expect(await refusal(attempt(undefined, "Excellent"))).toEqual({
      code: COMMON_PRICE_ERROR,
      message: "Set a common price for this checklist, or price this card, first.",
      variantId: s.fx.baseId,
    });
    expect(await refusal(attempt(undefined, undefined))).toEqual({
      code: COMMON_PRICE_ERROR,
      message: "Set a common price for this checklist or price this card, and give the card a condition first.",
      variantId: s.fx.baseId,
    });
    await attempt(0, "Excellent");
  });

  test("a raise on an edit never asks for a condition: only the price", async () => {
    const s = await setup();
    await syncOn(s);
    const line = await stocked(s, s.box, 1);
    await s.t.run((ctx) => ctx.db.patch(line._id, { condition: undefined }));
    await priceBase(s);
    await s.me.mutation(api.collection.updateCopy, { copyId: line._id, details: { quantity: 2 } });
    expect((await copies(s))[0].quantity).toBe(2);
  });

  test("an undo that puts a photo line back is held as on main with the price gone (syncing), and passes with it set", async () => {
    const s = await setup();
    await priceBase(s);
    await raise(s, s.box, 1);
    const [line] = await copies(s);
    const { photoId } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
      ownerId: ME.subject,
      copyId: line._id,
      side: "front",
      contentType: "image/jpeg",
      imageBytes: 1,
      thumbBytes: 1,
    });
    await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
    const zero = await raise(s, s.box, 0);
    expect(await copies(s)).toEqual([]);
    await unprice(s);
    await syncOn(s);
    // Held as on main (a syncing owner, a listed box, no price): nothing comes back, and the photo keeps waiting for a later Undo.
    expect((await refusal(s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: zero.inverse }))).code).toBe(
      LISTING_GATE_ERROR,
    );
    expect(await copies(s)).toEqual([]);
    expect((await s.t.run((ctx) => ctx.db.get(photoId)))?.status).toBe("detached");
    await priceBase(s);
    await s.me.mutation(api.collectionInventory.undoBoxQuantity, { inverse: zero.inverse });
    expect((await copies(s)).map((c) => [c.quantity, c.hasPhotos])).toEqual([[1, true]]);
    expect((await s.t.run((ctx) => ctx.db.get(photoId)))?.status).toBe("live");
  });
});

describe("a photo intake run's start", () => {
  test("a run with no set is refused on the set first, even with the price in place", async () => {
    const s = await setup();
    await priceBase(s);
    for (const defaults of [undefined, { minPriceCents: 50 }]) {
      await expect(
        s.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: s.box, defaults }),
      ).rejects.toThrow(/Pick a set first: cards are matched in it\./);
    }
  });

  test("a Min price that is not a price is refused at its start", async () => {
    const s = await setup();
    for (const minPriceCents of [1.5, -1, Number.MAX_SAFE_INTEGER]) {
      const refused = await refusal(
        s.me.mutation(api.intakeRuns.createIntakeRun, {
          jobId: JOB,
          homeId: s.binder,
          variantId: s.fx.baseId,
          defaults: { minPriceCents },
        }),
      );
      expect(refused.message).toBe("Default Price for Run needs to be a dollar amount of zero or more.");
    }
    expect(await s.t.run((ctx) => ctx.db.query("intakeRuns").collect())).toEqual([]);
  });
});
