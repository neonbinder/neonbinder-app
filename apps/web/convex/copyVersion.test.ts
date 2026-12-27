/**
 * NEO-946 — Change version (`convex/copyVersion.ts`): a saved copy moves to
 * another version in the same set with its photos and details; tallies, box
 * sections and the listing queue follow on both cards; a box copy needs the
 * target checklist's common price; a plain copy folds into an identical line
 * and a one-of-a-kind one never does; a tie is never preselected; and nobody
 * moves another collector's copy.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { MAX_COPY_QUANTITY, MAX_LINES_PER_CARD, TOO_MANY_LINES } from "./collection";
import { MAX_VERSION_SEARCH_HITS } from "./copyVersion";
import { MAX_SAME_NUMBER } from "./collectionRequests";
import { expectSectionsMatchRecount } from "./collectionBoxSections.test-helpers";
import { insertTestCard } from "../lib/testing/card-row";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import type { Doc, Id } from "./_generated/dataModel";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "user_versionmeaaaa" };
const THEM = { subject: "user_versionthemaa" };

async function setup({ priced = true }: { priced?: boolean } = {}) {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  if (priced) await priceEveryVariant(t, ME.subject);
  const me = t.withIdentity(ME);
  const them = t.withIdentity(THEM);
  const { mainId } = await me.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
  const binder = (await me.mutation(api.collectionContainers.create, { kind: "binder", name: "Binder" })).containerId;
  return { t, fx, me, them, box, binder, mainId: mainId as Id<"collectionContainers"> };
}
type S = Awaited<ReturnType<typeof setup>>;

const add = (s: S, cardId: Id<"cardChecklist">, details: Record<string, unknown> = {}) =>
  s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, ...details } as never });
const move = (s: S, copyId: Id<"collectionCopies">, cardId: Id<"cardChecklist">, who = s.me) =>
  who.mutation(api.copyVersion.changeVersion, { copyId, cardId });
const rowOf = (s: S, copyId: Id<"collectionCopies">) => s.t.run((ctx) => ctx.db.get(copyId));
const lines = (s: S) =>
  s.t.run(async (ctx) => (await ctx.db.query("collectionCopies").collect()).filter((c) => c.ownerId === ME.subject));
const countOf = (s: S, id: Id<"collectionContainers">) => s.t.run(async (ctx) => (await ctx.db.get(id))?.count);
const priceOf = (s: S, variantId: Id<"selectorOptions">) =>
  s.t.run(async (ctx) => {
    await ctx.db.insert("variantCommonPrices", { ownerId: ME.subject, variantId, priceCents: 25, lastUpdated: 0 });
  });

/** A live front and back on the line, as `copyPhotos` leaves them. */
const addPhotos = (s: S, copyId: Id<"collectionCopies">) =>
  s.t.run(async (ctx) => {
    for (const side of ["front", "back"] as const) {
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: ME.subject,
        copyId,
        side,
        token: `token-${side}-${copyId}`,
        contentType: "image/webp",
        imageBytes: 100,
        thumbBytes: 10,
        status: "live",
        since: 1,
      });
    }
    await ctx.db.patch(copyId, { hasPhotos: true });
  });
const photosOf = (s: S, copyId: Id<"collectionCopies">) =>
  s.t.run(async (ctx) =>
    (await ctx.db.query("collectionCopyPhotos").collect()).filter((p) => p.copyId === copyId && p.status === "live"),
  );

/** More cards on the fixture's Gold Refractor checklist. */
const goldCard = (s: S, cardNumber: string, cardName: string, sortOrder = 1) =>
  s.t.run((ctx) =>
    insertTestCard(ctx, { selectorOptionId: s.fx.goldId, cardNumber, cardName, sortOrder, platformData: {}, lastUpdated: 0 }),
  );

describe("changeVersion keeps the line", () => {
  test("its id, photos and every detail stay; only the card and checklist change", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, {
      homeId: s.box,
      slot: 2,
      grading: { grader: "PSA", grade: "9", cert: "12345678" },
      serialNumber: "07/50",
      condition: "Near Mint",
      costCents: 500,
      minPriceCents: 900,
      acquiredOn: "2026-01-02",
      location: "Shelf 3",
      notes: "pulled it myself",
      upForTrade: true,
    });
    await addPhotos(s, copyId);
    await s.t.run((ctx) => ctx.db.patch(copyId, { filedAt: 111, listedAt: 222 }));
    const before = (await rowOf(s, copyId))!;

    expect(await move(s, copyId, s.fx.gold1)).toEqual({ copyId, merged: false });

    const after = (await rowOf(s, copyId))!;
    expect(after).toEqual({
      ...before,
      cardId: s.fx.gold1,
      variantId: s.fx.goldId,
      setId: s.fx.setId,
      lastUpdated: after.lastUpdated,
    });
    expect((await photosOf(s, copyId)).map((p) => p.side).sort()).toEqual(["back", "front"]);
    expect(await lines(s)).toHaveLength(1);
  });

  test("a copy saved long ago, with no optional fields and no Add Cards run, moves", async () => {
    const s = await setup();
    const copyId = await s.t.run((ctx) =>
      ctx.db.insert("collectionCopies", {
        ownerId: ME.subject,
        cardId: s.fx.gooden1,
        variantId: s.fx.baseId,
        setId: s.fx.setId,
        homeId: s.mainId,
        quantity: 2,
        lastUpdated: 0,
      }),
    );
    expect(await move(s, copyId, s.fx.gold1)).toEqual({ copyId, merged: false });
    expect(await rowOf(s, copyId)).toMatchObject({ cardId: s.fx.gold1, variantId: s.fx.goldId, quantity: 2 });
  });

  test("a card within the same checklist is a move too", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1);
    await move(s, copyId, s.fx.strawberry2);
    expect(await rowOf(s, copyId)).toMatchObject({ cardId: s.fx.strawberry2, variantId: s.fx.baseId });
  });
});

describe("changeVersion moves both sides' numbers", () => {
  test("binder: the tally, the container and the set being built", async () => {
    const s = await setup();
    await s.me.mutation(api.collection.setBuilding, { setId: s.fx.setId, building: true });
    const a = await add(s, s.fx.gooden1, { quantity: 2 });
    await add(s, s.fx.gold1, { notes: "another" });
    const onBuild = () =>
      s.t.run(async (ctx) => (await ctx.db.query("collectionBuildingSets").collect())[0].cards);
    expect(await onBuild()).toBe(2);
    expect(await s.me.query(api.collection.summary, {})).toMatchObject({ copies: 3, lines: 2, distinctCards: 2 });
    const main = await countOf(s, s.mainId);

    // Onto a card already held on a line with different details: two lines, one card.
    await move(s, a.copyId, s.fx.gold1);
    expect(await s.me.query(api.collection.summary, {})).toMatchObject({ copies: 3, lines: 2, distinctCards: 1 });
    expect(await onBuild()).toBe(1);
    expect(await countOf(s, s.mainId)).toEqual(main);

    // And onto a card not held: two cards again.
    await move(s, a.copyId, s.fx.strawberry2);
    expect(await s.me.query(api.collection.summary, {})).toMatchObject({ distinctCards: 2 });
    expect(await onBuild()).toBe(2);
  });

  test("box: the section rows equal a recount", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, { homeId: s.box, slot: 1, quantity: 3 });
    await move(s, copyId, s.fx.gold1);
    await expectSectionsMatchRecount(s.t, ME.subject, { homeId: s.box });
    expect(await countOf(s, s.box)).toEqual({ copies: 3, lines: 1 });
  });

  test("a listed seller has both cards queued, each at its own checklist", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: ME.subject,
        platform: "bsc",
        listingStartedAt: 1,
        lastUpdated: 0,
      });
      for (const cardId of [s.fx.gooden1, s.fx.gold1]) {
        const card = (await ctx.db.get(cardId))!;
        await ctx.db.patch(cardId, {
          platformData: { ...card.platformData, bsc: { ref: `ref-${cardId}` } },
        } as never);
      }
    });
    const { copyId } = await add(s, s.fx.gooden1, { homeId: s.box });
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });

    await move(s, copyId, s.fx.gold1);

    const queued = await s.t.run((ctx) => ctx.db.query("listingOutbox").collect());
    expect(queued.map((r) => [r.cardId, r.variantId]).sort()).toEqual(
      [
        [s.fx.gooden1, s.fx.baseId],
        [s.fx.gold1, s.fx.goldId],
      ].sort(),
    );
  });
});

describe("changeVersion refreshes listing photos", () => {
  /** A seller whose two cards carry a BSC id, with nothing queued yet. */
  const listed = async (from: "box" | "binder", photos: boolean) => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: ME.subject,
        platform: "bsc",
        listingStartedAt: 1,
        lastUpdated: 0,
      });
      for (const cardId of [s.fx.gooden1, s.fx.gold1]) {
        const card = (await ctx.db.get(cardId))!;
        await ctx.db.patch(cardId, {
          platformData: { ...card.platformData, bsc: { ref: `ref-${cardId}` } },
        } as never);
      }
    });
    const { copyId } = await add(s, s.fx.gooden1, { homeId: s[from] });
    if (photos) await addPhotos(s, copyId);
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
    await move(s, copyId, s.fx.gold1);
    const queued = await s.t.run((ctx) => ctx.db.query("listingOutbox").collect());
    return { s, queued: queued.map((r) => [r.cardId, r.refreshPhotos]).sort() };
  };

  test("a photographed copy in a listed box flags both cards", async () => {
    const { s, queued } = await listed("box", true);
    expect(queued).toEqual(
      [
        [s.fx.gooden1, true],
        [s.fx.gold1, true],
      ].sort(),
    );
  });

  test("a copy without photos flags neither", async () => {
    const { s, queued } = await listed("box", false);
    expect(queued).toEqual(
      [
        [s.fx.gooden1, undefined],
        [s.fx.gold1, undefined],
      ].sort(),
    );
  });

  test("a home that doesn't list queues nothing", async () => {
    const { queued } = await listed("binder", true);
    expect(queued).toEqual([]);
  });

  // NEO-973: a binder copy that boxed copies with no photo may be using.
  test.each([
    ["the card it left", "gooden1"],
    ["the card it joined", "gold1"],
  ] as const)("a binder lender queues %s, with no photo refresh, when a boxed copy there has no photo", async (_name, boxedCard) => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1, { homeId: s.binder, condition: "Near Mint" });
    await addPhotos(s, copyId);
    await add(s, s.fx[boxedCard], { homeId: s.box, condition: "Near Mint" });
    await s.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: ME.subject,
        platform: "ebay",
        listingStartedAt: 1,
        lastUpdated: 0,
      });
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
    await move(s, copyId, s.fx.gold1);
    const queued = await s.t.run((ctx) => ctx.db.query("listingOutbox").collect());
    expect(queued.map((r) => [r.cardId, r.refreshPhotos])).toEqual([[s.fx[boxedCard], undefined]]);
  });
});

describe("changeVersion and the common price", () => {
  test("a box copy needs the target checklist's common price, and nothing changes without it", async () => {
    const s = await setup({ priced: false });
    await priceOf(s, s.fx.baseId);
    const { copyId } = await add(s, s.fx.gooden1, { homeId: s.box, minPriceCents: 900 });
    await expect(move(s, copyId, s.fx.gold1)).rejects.toThrow(
      /COMMON_PRICE_NEEDED.*Set a common price for this checklist first\./,
    );
    expect(await rowOf(s, copyId)).toMatchObject({ cardId: s.fx.gooden1, variantId: s.fx.baseId });

    await priceOf(s, s.fx.goldId);
    await move(s, copyId, s.fx.gold1);
    expect(await rowOf(s, copyId)).toMatchObject({ cardId: s.fx.gold1 });
  });

  test("a binder copy needs none", async () => {
    const s = await setup({ priced: false });
    const { copyId } = await add(s, s.fx.gooden1, { homeId: s.binder });
    await move(s, copyId, s.fx.gold1);
    expect(await rowOf(s, copyId)).toMatchObject({ cardId: s.fx.gold1 });
  });
});

describe("changeVersion folds as production does", () => {
  test("a plain copy joins an identical line in the same box row", async () => {
    const s = await setup();
    const twin = await add(s, s.fx.gold1, { homeId: s.box, slot: 0, quantity: 2 });
    const { copyId } = await add(s, s.fx.gooden1, { homeId: s.box, slot: 0 });
    expect(await move(s, copyId, s.fx.gold1)).toEqual({ copyId: twin.copyId, merged: true });
    expect(await lines(s)).toEqual([expect.objectContaining({ _id: twin.copyId, quantity: 3 })]);
    await expectSectionsMatchRecount(s.t, ME.subject, { homeId: s.box });
    expect(await countOf(s, s.box)).toEqual({ copies: 3, lines: 1 });
  });

  test("in a binder it joins the twin's pocket and frees its own", async () => {
    const s = await setup();
    // The moving card sits in the first pocket, its twin in the second.
    const { copyId } = await add(s, s.fx.gooden1, { homeId: s.binder });
    const twin = await add(s, s.fx.gold1, { homeId: s.binder });
    expect(await move(s, copyId, s.fx.gold1)).toEqual({ copyId: twin.copyId, merged: true });
    const next = await add(s, s.fx.strawberry2, { homeId: s.binder });
    expect((await rowOf(s, next.copyId))?.slot).toBe(0);
  });

  test("the merged line keeps the newer addedAt and listedAt", async () => {
    const s = await setup();
    const twin = await add(s, s.fx.gold1, { homeId: s.box, slot: 0 });
    const { copyId } = await add(s, s.fx.gooden1, { homeId: s.box, slot: 0 });
    await s.t.run(async (ctx) => {
      await ctx.db.patch(twin.copyId, { addedAt: 500, listedAt: 100 });
      await ctx.db.patch(copyId, { addedAt: 400, listedAt: 900 });
    });
    await move(s, copyId, s.fx.gold1);
    expect(await rowOf(s, twin.copyId)).toMatchObject({ quantity: 2, addedAt: 500, listedAt: 900 });
  });

  const stays = async (
    mark: (s: S, copyId: Id<"collectionCopies">) => Promise<unknown>,
    which: "moving" | "twin",
    details: Record<string, unknown> = {},
  ) => {
    const s = await setup();
    const twin = await add(s, s.fx.gold1, { homeId: s.box, slot: 0, ...(which === "twin" ? details : {}) });
    const { copyId } = await add(s, s.fx.gooden1, { homeId: s.box, slot: 0, ...(which === "moving" ? details : {}) });
    await mark(s, which === "moving" ? copyId : twin.copyId);
    expect(await move(s, copyId, s.fx.gold1)).toEqual({ copyId, merged: false });
    expect(await lines(s)).toHaveLength(2);
    return { s, copyId };
  };

  test("a serial number never folds, either way", async () => {
    const { s, copyId } = await stays(async () => {}, "moving", { serialNumber: "3/50" });
    expect(await rowOf(s, copyId)).toMatchObject({ cardId: s.fx.gold1, serialNumber: "3/50" });
    await stays(async () => {}, "twin", { serialNumber: "3/50" });
  });

  test("photos never fold, either way", async () => {
    const { s, copyId } = await stays((s, id) => addPhotos(s, id), "moving");
    expect(await photosOf(s, copyId)).toHaveLength(2);
    await stays((s, id) => addPhotos(s, id), "twin");
  });

  test("a line whose Add Cards photos are still due stays itself", async () => {
    await stays(
      (s, copyId) =>
        s.t.run(async (ctx) => {
          const runId = await ctx.db.insert("intakeRuns", {
            userId: ME.subject,
            jobId: "job",
            homeId: s.box,
            createdAt: 0,
            lastActivityAt: 0,
          });
          const pairId = await ctx.db.insert("placeholderPairs", {
            jobId: "job",
            userId: ME.subject,
            frontIndex: 0,
            backIndex: 1,
            confidence: "exact",
            mechanism: "adjacency",
            score: 1,
          });
          await ctx.db.insert("intakeMatches", {
            runId,
            userId: ME.subject,
            pairId,
            frontIndex: 0,
            backIndex: 1,
            readKey: "",
            confidence: 1,
            band: "matched",
            reason: "numberAndPlayer",
            candidates: [],
            variations: [],
            savedCopyId: copyId,
            photos: "pending",
          });
        }),
      "moving",
    );
  });

  describe("a graded copy with a cert", () => {
    const grading = (cert?: string) => ({ grading: { grader: "PSA", grade: "9", ...(cert ? { cert } : {}) } });
    const slabs = async (moving?: string, twinCert?: string) => {
      const s = await setup();
      const twin = await add(s, s.fx.gold1, { homeId: s.box, slot: 0, ...grading(twinCert) });
      const { copyId } = await add(s, s.fx.gooden1, { homeId: s.box, slot: 0, ...grading(moving) });
      const moved = await move(s, copyId, s.fx.gold1);
      return { s, copyId, twinId: twin.copyId, moved };
    };

    test("control: the same grade with no cert on either folds", async () => {
      const { twinId, moved } = await slabs();
      expect(moved).toEqual({ copyId: twinId, merged: true });
    });

    test.each([
      ["only the moving copy has one", "11111111", undefined],
      ["only the line already there has one", undefined, "11111111"],
      ["both have their own", "11111111", "22222222"],
      ["both carry the same number", "11111111", "11111111"],
    ])("never folds when %s", async (_why, moving, twinCert) => {
      const { s, copyId, moved } = await slabs(moving, twinCert);
      expect(moved).toEqual({ copyId, merged: false });
      const after = await lines(s);
      expect(after.map((c) => [c.cardId, c.quantity])).toEqual([
        [s.fx.gold1, 1],
        [s.fx.gold1, 1],
      ]);
      expect((await rowOf(s, copyId))?.grading?.cert).toBe(moving);
    });
  });

  test("a stack that would pass the copy limit stays its own line", async () => {
    await stays(async () => {}, "twin", { quantity: MAX_COPY_QUANTITY });
  });

  test("a card with no room for another line refuses, and nothing moves", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1);
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_LINES_PER_CARD; i++) {
        await ctx.db.insert("collectionCopies", {
          ownerId: ME.subject,
          cardId: s.fx.gold1,
          variantId: s.fx.goldId,
          setId: s.fx.setId,
          homeId: s.mainId,
          quantity: 1,
          notes: `n${i}`,
          slot: 10 + i,
          lastUpdated: 0,
        });
      }
    });
    await expect(move(s, copyId, s.fx.gold1)).rejects.toThrow(TOO_MANY_LINES);
    expect(await rowOf(s, copyId)).toMatchObject({ cardId: s.fx.gooden1 });
  });
});

describe("changeVersion refuses", () => {
  test("another collector's copy, and the reads show them nothing", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1);
    await expect(move(s, copyId, s.fx.gold1, s.them)).rejects.toThrow(/That copy isn't in your collection\./);
    expect(await s.them.query(api.copyVersion.versions, { copyId })).toBeNull();
    expect(await s.them.query(api.copyVersion.targetCard, { copyId, variantId: s.fx.goldId })).toBeNull();
    expect(await s.them.query(api.copyVersion.searchCards, { copyId, variantId: s.fx.goldId, q: "" })).toBeNull();
    expect(await rowOf(s, copyId)).toMatchObject({ cardId: s.fx.gooden1 });
  });

  test("the card it is already on, and a card from another set", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1);
    await expect(move(s, copyId, s.fx.gooden1)).rejects.toThrow(/It's already filed there\. Pick another version\./);
    const elsewhere = await s.t.run(async (ctx) => {
      const baseId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: s.fx.set86Id,
        platformData: {},
        children: [],
        lastUpdated: 0,
      });
      return await insertTestCard(ctx, {
        selectorOptionId: baseId,
        cardNumber: "1",
        cardName: "Someone Else",
        sortOrder: 0,
        platformData: {},
        lastUpdated: 0,
      });
    });
    await expect(move(s, copyId, elsewhere)).rejects.toThrow(/Pick a card from that set\./);
  });

  test("a card or a copy that no longer exists", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1);
    const gone = await goldCard(s, "9", "Gone");
    await s.t.run((ctx) => ctx.db.delete(gone));
    await expect(move(s, copyId, gone)).rejects.toThrow(/That card isn't in the catalog anymore\./);
    await s.me.mutation(api.collection.removeCopy, { copyId });
    await expect(move(s, copyId, s.fx.gold1)).rejects.toThrow(/That copy isn't in your collection\./);
    expect(await s.me.query(api.copyVersion.versions, { copyId })).toBeNull();
  });

  test("a copy whose card has left the catalog: no reads, and the move says so", async () => {
    const s = await setup();
    const source = await goldCard(s, "1", "Soon Gone");
    const { copyId } = await add(s, source);
    await s.t.run((ctx) => ctx.db.delete(source));
    expect(await s.me.query(api.copyVersion.versions, { copyId })).toBeNull();
    expect(await s.me.query(api.copyVersion.targetCard, { copyId, variantId: s.fx.goldId })).toBeNull();
    expect(await s.me.query(api.copyVersion.searchCards, { copyId, variantId: s.fx.goldId, q: "" })).toBeNull();
    await expect(move(s, copyId, s.fx.gold1)).rejects.toThrow(/That card isn't in the catalog anymore\./);
    expect(await rowOf(s, copyId)).toMatchObject({ cardId: source });
  });

  test("a copy of the collector's own private card", async () => {
    const s = await setup();
    await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      cardNumber: "7",
      player: "Mike Piazza",
    });
    const privateCardId = await s.t.run(async (ctx) => (await ctx.db.query("privateCards").collect())[0]._id);
    const { copyId } = await add(s, privateCardId as unknown as Id<"cardChecklist">);
    await expect(move(s, copyId, s.fx.gold1)).rejects.toThrow(
      /That card isn't in the catalog yet\. You can change its version once it is\./,
    );
    expect(await s.me.query(api.copyVersion.versions, { copyId })).toBeNull();
  });
});

describe("the picker", () => {
  const names = (v: { variants: Array<{ name: string }> } | null) => v?.variants.map((x) => x.name);

  test("lists the set's checklists that hold cards, the current one marked, with print runs", async () => {
    const s = await setup();
    await s.t.run((ctx) => ctx.db.patch(s.fx.goldId, { printRun: 50 }));
    const { copyId } = await add(s, s.fx.gooden1);
    const got = await s.me.query(api.copyVersion.versions, { copyId });
    // The empty "Inserts" and "Parallels" type rows are not versions.
    expect(names(got)).toEqual(["Base", "Future Stars", "Gold Refractor"]);
    expect(got?.set.name).toBe("Topps Chrome");
    expect(got?.card._id).toBe(s.fx.gooden1);
    expect(got?.variants.map((v) => [v.current, v.kind, v.printRun])).toEqual([
      [true, "base", undefined],
      [false, "insert", undefined],
      [false, "parallel", 50],
    ]);
    expect(got?.truncated).toBe(false);
  });

  test("a set with over 100 checklists lists them all", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < 120; i++) {
        await ctx.db.insert("selectorOptions", {
          level: "insert",
          value: `Parallel ${i}`,
          parentId: s.fx.parallelsTypeId,
          platformData: {},
          children: [],
          cardCount: 1,
          lastUpdated: 0,
        });
      }
    });
    const { copyId } = await add(s, s.fx.gooden1);
    const got = await s.me.query(api.copyVersion.versions, { copyId });
    expect(got?.variants).toHaveLength(123);
    expect(got?.truncated).toBe(false);
  });

  const target = async (s: S, from: Id<"cardChecklist">, variantId: Id<"selectorOptions">) => {
    const { copyId } = await add(s, from);
    return await s.me.query(api.copyVersion.targetCard, { copyId, variantId });
  };

  test("preselects the one card with the same number", async () => {
    const s = await setup();
    const got = await target(s, s.fx.gooden1, s.fx.goldId);
    expect(got?.match?._id).toBe(s.fx.gold1);
    expect(got?.sameNumber.map((c) => c._id)).toEqual([s.fx.gold1]);
  });

  test("preselects nothing when none or several share the number", async () => {
    const s = await setup();
    const none = await target(s, s.fx.strawberry2, s.fx.goldId);
    expect(none).toEqual({ match: null, sameNumber: [], moreSameNumber: false });
    const other = await goldCard(s, "1", "Another One");
    const several = await target(s, s.fx.gooden1, s.fx.goldId);
    expect(several?.match).toBeNull();
    expect(several?.sameNumber.map((c) => c._id).sort()).toEqual([s.fx.gold1, other].sort());
  });

  test("never preselects the card the copy is already on", async () => {
    const s = await setup();
    const got = await target(s, s.fx.strawberry2, s.fx.baseId);
    expect(got?.match).toBeNull();
    expect(got?.sameNumber.map((c) => c._id)).toEqual([s.fx.strawberry2]);
  });

  test("answers nothing for a checklist outside the set, or a row that is not one", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1);
    for (const variantId of [s.fx.setId, s.fx.set86Id, "nope"]) {
      expect(await s.me.query(api.copyVersion.targetCard, { copyId, variantId })).toBeNull();
      expect(await s.me.query(api.copyVersion.searchCards, { copyId, variantId, q: "" })).toBeNull();
    }
  });

  test("a card-bearing checklist of another set is refused, even holding the same number", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1);
    // A real checklist with cards, so only the set it belongs to can turn it away.
    const otherBaseId = await s.t.run(async (ctx) => {
      const baseId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: s.fx.set86Id,
        platformData: {},
        children: [],
        cardCount: 1,
        lastUpdated: 0,
      });
      await insertTestCard(ctx, {
        selectorOptionId: baseId,
        cardNumber: "1",
        cardName: "Dwight Gooden",
        sortOrder: 0,
        platformData: {},
        lastUpdated: 0,
      });
      return baseId;
    });
    const args = { copyId, variantId: otherBaseId };
    expect(await s.me.query(api.copyVersion.targetCard, args)).toBeNull();
    expect(await s.me.query(api.copyVersion.searchCards, { ...args, q: "" })).toBeNull();
  });

  test.each([
    [MAX_SAME_NUMBER, false],
    [MAX_SAME_NUMBER + 1, true],
  ])("with %i cards at the number, preselects none and says whether more were left out", async (total, more) => {
    const s = await setup();
    // The fixture's Gold checklist already holds one #1.
    for (let i = 1; i < total; i++) await goldCard(s, "1", `Player ${i}`, i);
    const got = await target(s, s.fx.gooden1, s.fx.goldId);
    expect(got?.match).toBeNull();
    expect(got?.sameNumber).toHaveLength(MAX_SAME_NUMBER);
    expect(got?.moreSameNumber).toBe(more);
  });

  test("lists a parallel of an insert with both names and both Display Names", async () => {
    const s = await setup();
    const parallelId = await s.t.run(async (ctx) => {
      await ctx.db.patch(s.fx.futureStarsId, { metadata: { displayName: "Stars" } });
      return await ctx.db.insert("selectorOptions", {
        level: "parallel",
        value: "Gold",
        parentId: s.fx.futureStarsId,
        metadata: { displayName: "Gold Foil" },
        platformData: {},
        children: [],
        cardCount: 1,
        lastUpdated: 0,
      });
    });
    const { copyId } = await add(s, s.fx.gooden1);
    const got = await s.me.query(api.copyVersion.versions, { copyId });
    expect(got?.variants.find((v) => v._id === parallelId)).toMatchObject({
      level: "parallel",
      name: "Gold",
      displayName: "Gold Foil",
      insert: { _id: s.fx.futureStarsId, name: "Future Stars" },
      parallel: { _id: parallelId, name: "Gold" },
      insertDisplayName: "Stars",
      current: false,
    });
  });

  test("searches a checklist by number then name, and lists it in order when blank", async () => {
    const s = await setup();
    const late = await goldCard(s, "12", "Zed Player", 5);
    const early = await goldCard(s, "30", "Number 12 Fan", 2);
    const { copyId } = await add(s, s.fx.gooden1);
    const search = async (q: string) =>
      (await s.me.query(api.copyVersion.searchCards, { copyId, variantId: s.fx.goldId, q }))?.cards.map((c) => c._id);
    expect(await search("#12")).toEqual([late]);
    expect(await search("12")).toEqual([late, early]);
    expect(await search("zed")).toEqual([late]);
    expect(await search("")).toEqual([s.fx.gold1, early, late]);
    expect(await search("nobody")).toEqual([]);
  });

  test("returns at most the search limit, and says there is more", async () => {
    const s = await setup();
    for (let i = 0; i < MAX_VERSION_SEARCH_HITS; i++) await goldCard(s, `${100 + i}`, "Filler", i + 1);
    const { copyId } = await add(s, s.fx.gooden1);
    const got = await s.me.query(api.copyVersion.searchCards, { copyId, variantId: s.fx.goldId, q: "" });
    expect(got?.cards).toHaveLength(MAX_VERSION_SEARCH_HITS);
    expect(got?.truncated).toBe(true);
  });

  test("a blank search is the first page in order, truncated only past the limit", async () => {
    const s = await setup();
    const ids = [s.fx.gold1];
    for (let i = 1; i < MAX_VERSION_SEARCH_HITS; i++) ids.push(await goldCard(s, `${100 + i}`, "Filler", i + 1));
    const { copyId } = await add(s, s.fx.gooden1);
    const blank = async (q: string) => {
      const got = await s.me.query(api.copyVersion.searchCards, { copyId, variantId: s.fx.goldId, q });
      return { ids: got?.cards.map((c) => c._id), truncated: got?.truncated };
    };
    // Exactly the limit: the whole checklist, nothing left out.
    expect(await blank("")).toEqual({ ids, truncated: false });

    for (let i = 0; i < 3; i++) await goldCard(s, `${500 + i}`, "Past the page", 1000 + i);
    expect(await blank("")).toEqual({ ids, truncated: true });
    expect(await blank("   ")).toEqual({ ids, truncated: true });
    // A typed search still reads past the first page.
    expect((await blank("past the page")).ids).toHaveLength(3);
  });

  test("says when an offered card names someone else, and only then", async () => {
    const s = await setup();
    const { copyId } = await add(s, s.fx.gooden1);
    const mine = (await s.t.run((ctx) => ctx.db.get(s.fx.gooden1)))!;
    const stranger = await goldCard(s, mine.cardNumber, "Somebody Else");
    const args = { copyId, variantId: s.fx.goldId };
    const got = await s.me.query(api.copyVersion.targetCard, args);
    const found = await s.me.query(api.copyVersion.searchCards, { ...args, q: "" });
    for (const cards of [got!.sameNumber, found!.cards]) {
      expect(cards.find((c) => c._id === s.fx.gold1)!.nameMismatch).toBeNull();
      expect(cards.find((c) => c._id === stranger)!.nameMismatch).toEqual({
        yours: "Dwight Gooden",
        theirs: "Somebody Else",
      });
    }
  });
});
