/**
 * NEO-360 — public share links: `convex/publicCollection.ts` (the anonymous
 * reads) and the owner's switches (`collectionContainers.ensureLink`,
 * `setSlug`, `setVisibility`, `publicProfile.setShelfVisibility`).
 *
 * The forbidden-key scan is the one that matters most: seed a copy with every
 * private field set, call every public query, and walk the JSON for any
 * forbidden key or any of those values.
 */

import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import type { Id } from "./_generated/dataModel";
import { MAX_PUBLIC_BOX_PAGE, MAX_PUBLIC_PAGE } from "./publicCollection";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };
const THEM = { subject: "collector_them_002" };
const PAGE = { numItems: 20, cursor: null };

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
  const me = t.withIdentity(ME);
  const them = t.withIdentity(THEM);
  await me.mutation(api.publicProfile.upsertPublicProfile, { username: "ace" });
  await them.mutation(api.publicProfile.upsertPublicProfile, { username: "deuce" });
  const system = await me.mutation(api.collectionContainers.ensureSystem, {});
  return { t, fx, me, them, anon: t, system };
}
type S = Awaited<ReturnType<typeof setup>>;

async function binder(s: S, name = "Ohtani rainbow", who: "me" | "them" = "me") {
  const caller = who === "me" ? s.me : s.them;
  const { containerId } = await caller.mutation(api.collectionContainers.create, { kind: "binder", name });
  const row = await s.t.run(async (ctx) => ctx.db.get(containerId));
  return { id: containerId, path: row!.slug!, row: row! };
}

const PRIVATE_VALUES = {
  costCents: 123_456,
  minPriceCents: 654_321,
  acquiredOn: "2019-04-01",
  location: "Closet shelf B",
  notes: "Paid too much, do not tell anyone",
  cert: "CERT-99887766",
  serialNumber: "07/99",
};
/** NEO-378 — a common price no public answer may carry. */
const COMMON_PRICE = 777_777;
const FORBIDDEN_KEYS = [
  "costCents",
  "minPriceCents",
  "priceCents",
  "acquiredOn",
  "location",
  "notes",
  "cert",
  "serialNumber",
  "homeId",
  "ownerId",
  "userId",
  "lastUpdated",
  "binderId",
];

/**
 * Walk everything for the private VALUES; walk the keys outside the card's
 * catalog data (a team's `location` is NB's "New York", not the copy's shelf).
 */
function scan(value: unknown, path: string, hits: string[], forbiddenValues: string[], inCard = false) {
  if (value === null || value === undefined) return;
  if (typeof value === "string" || typeof value === "number") {
    if (forbiddenValues.includes(String(value))) hits.push(`${path} = ${String(value)}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => scan(item, `${path}[${i}]`, hits, forbiddenValues, inCard));
    return;
  }
  if (typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      if (!inCard && FORBIDDEN_KEYS.includes(key)) hits.push(`${path}.${key}`);
      scan(inner, `${path}.${key}`, hits, forbiddenValues, inCard || key === "card");
    }
  }
}

describe("the forbidden-key scan", () => {
  test("no public query carries a private field, its value, a copy id or the owner's subject", async () => {
    const s = await setup();
    const b = await binder(s);
    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" });
    const details = {
      quantity: 1,
      condition: "Near Mint" as const,
      grading: { grader: "PSA" as const, grade: "10", cert: PRIVATE_VALUES.cert },
      serialNumber: PRIVATE_VALUES.serialNumber,
      costCents: PRIVATE_VALUES.costCents,
      minPriceCents: PRIVATE_VALUES.minPriceCents,
      acquiredOn: PRIVATE_VALUES.acquiredOn,
      location: PRIVATE_VALUES.location,
      notes: PRIVATE_VALUES.notes,
      upForTrade: true,
    };
    const inBinder = await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: { ...details, homeId: b.id, slot: 4 },
    });
    const inBox = await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.strawberry2,
      details: { ...details, homeId: box },
    });
    // NEO-378 — the owner's common price for the for-sale card's variant is private too.
    const boxCopy = await s.t.run(async (ctx) => ctx.db.get(inBox.copyId));
    await s.me.mutation(api.commonPrices.set, { variantId: boxCopy!.variantId!, priceCents: COMMON_PRICE });
    await s.me.mutation(api.collectionWants.set, { cardId: s.fx.gooden1, binderId: b.id, on: true });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: s.system.wantId, visibility: "public" });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: box, visibility: "public" });
    const boxPath = (await s.t.run(async (ctx) => ctx.db.get(box)))!.slug!;
    // NEO-804 — the box's own owner-only settings are set, so a leak would show.
    await s.me.mutation(api.collectionContainers.setContainerListed, { containerId: box, listed: false });
    await s.me.mutation(api.collectionContainers.setBoxSort, { containerId: box, on: true });

    const answers = {
      binder: await s.anon.query(api.publicCollection.binder, { username: "ace", path: b.path }),
      binderCopies: await s.anon.query(api.publicCollection.binderCopies, { username: "ace", path: b.path, paginationOpts: PAGE }),
      wantList: await s.anon.query(api.publicCollection.wantList, { username: "ace", paginationOpts: PAGE }),
      trade: await s.anon.query(api.publicCollection.trade, { username: "ace", paginationOpts: PAGE }),
      forSale: await s.anon.query(api.publicCollection.forSale, { username: "ace", paginationOpts: PAGE }),
      box: await s.anon.query(api.publicCollection.box, { username: "ace", path: boxPath }),
      boxCopies: await s.anon.query(api.publicCollection.boxCopies, { username: "ace", path: boxPath, paginationOpts: PAGE }),
      shelves: await s.anon.query(api.publicCollection.shelves, { username: "ace" }),
      shelfWant: await s.anon.query(api.publicCollection.shelf, { username: "ace", shelf: "want" }),
      shelfTrade: await s.anon.query(api.publicCollection.shelf, { username: "ace", shelf: "trade" }),
      shelfSale: await s.anon.query(api.publicCollection.shelf, { username: "ace", shelf: "forSale" }),
      profile: await s.anon.query(api.publicProfile.getPublicProfileByUsername, { username: "ace" }),
    };
    // Something to scan: each list really answered.
    expect(answers.binderCopies.page).toHaveLength(1);
    expect(answers.wantList.page).toHaveLength(1);
    expect(answers.trade.page).toHaveLength(2);
    expect(answers.forSale.page).toHaveLength(1);
    expect(answers.box).not.toBeNull();
    expect(answers.boxCopies.page).toHaveLength(1);
    expect(answers.shelves?.boxes).toHaveLength(1);
    expect(answers.binderCopies.page[0]).toMatchObject({
      condition: "Near Mint",
      grading: { grader: "PSA", grade: "10" },
      slot: 4,
      upForTrade: true,
    });

    const hits: string[] = [];
    const forbiddenValues = [
      ...Object.values(PRIVATE_VALUES).map(String),
      String(COMMON_PRICE),
      ME.subject,
      inBinder.copyId,
      inBox.copyId,
      b.id,
      box,
    ];
    scan(answers, "answers", hits, forbiddenValues);
    expect(hits).toEqual([]);
  });
});

describe("NEO-367 catalog card notes", () => {
  test("a public binder carries the catalog card's Notes, never the copy's", async () => {
    const s = await setup();
    const b = await binder(s);
    await s.t.run(async (ctx) => ctx.db.patch(s.fx.gooden1, { notes: "Short print, about 1:120 packs" }));
    await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: { quantity: 1, homeId: b.id, slot: 1, notes: PRIVATE_VALUES.notes },
    });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    const { page } = await s.anon.query(api.publicCollection.binderCopies, { username: "ace", path: b.path, paginationOpts: PAGE });
    expect(page).toHaveLength(1);
    expect(page[0].card?.notes).toBe("Short print, about 1:120 packs");
    expect(page[0]).not.toHaveProperty("notes");
    expect(JSON.stringify(page)).not.toContain(PRIVATE_VALUES.notes);
  });
});

describe("NEO-527 the brand-unknown row", () => {
  test("a public binder's card names the set but never that row: its brand comes back blank", async () => {
    const s = await setup();
    const b = await binder(s);
    // The operator's name for the row; only the flag says what it is.
    await s.t.run(async (ctx) =>
      ctx.db.patch(s.fx.toppsId, { value: "Zzz Unknown Brand", metadata: { isBrandUnknown: true } } as never),
    );
    await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: { quantity: 1, homeId: b.id, slot: 1 },
    });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    const { page } = await s.anon.query(api.publicCollection.binderCopies, { username: "ace", path: b.path, paginationOpts: PAGE });
    expect(page).toHaveLength(1);
    const set = page[0].card?.set;
    expect(set?.name).toBe("Topps Chrome");
    expect(set?.manufacturer).toEqual({ _id: s.fx.toppsId, name: "" });
    expect(set?.manufacturerBrandUnknown).toBe(true);
    expect(JSON.stringify(page)).not.toContain("Zzz Unknown Brand");
  });
});

describe("defaults", () => {
  test("a new binder and the Want List read as not found until switched public", async () => {
    const s = await setup();
    const b = await binder(s);
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, homeId: b.id } });
    await s.me.mutation(api.collectionWants.set, { cardId: s.fx.gooden1, on: true });
    expect(await s.anon.query(api.publicCollection.binder, { username: "ace", path: b.path })).toBeNull();
    expect((await s.anon.query(api.publicCollection.binderCopies, { username: "ace", path: b.path, paginationOpts: PAGE })).page).toEqual([]);
    expect(await s.anon.query(api.publicCollection.shelf, { username: "ace", shelf: "want" })).toBeNull();
    expect((await s.anon.query(api.publicCollection.wantList, { username: "ace", paginationOpts: PAGE })).page).toEqual([]);

    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: s.system.wantId, visibility: "public" });
    expect(await s.anon.query(api.publicCollection.binder, { username: "ace", path: b.path })).toMatchObject({
      name: "Ohtani rainbow",
      count: { copies: 1, lines: 1 },
    });
    expect((await s.anon.query(api.publicCollection.wantList, { username: "ace", paginationOpts: PAGE })).page).toHaveLength(1);

    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "private" });
    expect(await s.anon.query(api.publicCollection.binder, { username: "ace", path: b.path })).toBeNull();
  });

  test("Up for Trade and for-sale read as public until switched private", async () => {
    const s = await setup();
    const { copyId } = await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1 } });
    await s.me.mutation(api.collection.setTrade, { copyId, on: true });
    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.strawberry2, details: { quantity: 2, homeId: box } });

    expect((await s.anon.query(api.publicCollection.trade, { username: "ace", paginationOpts: PAGE })).page).toHaveLength(1);
    expect((await s.anon.query(api.publicCollection.forSale, { username: "ace", paginationOpts: PAGE })).page).toHaveLength(1);
    expect(await s.anon.query(api.publicCollection.shelves, { username: "ace" })).toEqual({
      binders: [],
      boxes: [],
      wantList: false,
      trade: true,
      forSale: true,
    });

    await s.me.mutation(api.publicProfile.setShelfVisibility, { shelf: "trade", private: true });
    await s.me.mutation(api.publicProfile.setShelfVisibility, { shelf: "forSale", private: true });
    expect(await s.anon.query(api.publicCollection.shelf, { username: "ace", shelf: "trade" })).toBeNull();
    expect((await s.anon.query(api.publicCollection.trade, { username: "ace", paginationOpts: PAGE })).page).toEqual([]);
    expect((await s.anon.query(api.publicCollection.forSale, { username: "ace", paginationOpts: PAGE })).page).toEqual([]);
    expect(await s.anon.query(api.publicCollection.shelves, { username: "ace" })).toEqual({
      binders: [],
      boxes: [],
      wantList: false,
      trade: false,
      forSale: false,
    });

    await s.me.mutation(api.publicProfile.setShelfVisibility, { shelf: "trade", private: false });
    expect((await s.anon.query(api.publicCollection.trade, { username: "ace", paginationOpts: PAGE })).page).toHaveLength(1);
  });

  test("the shelf switches never reach the public profile", async () => {
    const s = await setup();
    await s.me.mutation(api.publicProfile.setShelfVisibility, { shelf: "trade", private: true });
    const profile = await s.anon.query(api.publicProfile.getPublicProfileByUsername, { username: "ace" });
    expect(profile).not.toBeNull();
    expect(Object.keys(profile!)).not.toContain("tradePrivate");
    const mine = await s.me.query(api.publicProfile.getMyPublicProfile, {});
    expect(mine?.tradePrivate).toBe(true);
  });

  test("the Print QR logo never reaches the public profile, and the anonymous read still answers (NEO-810)", async () => {
    const s = await setup();
    await s.me.mutation(api.publicProfile.upsertPublicProfile, {
      username: "ace",
      qrLogoUrl: "https://example.com/qr-logo.png",
    });
    const profile = await s.anon.query(api.publicProfile.getPublicProfileByUsername, { username: "ace" });
    expect(profile).not.toBeNull();
    expect(Object.keys(profile!)).not.toContain("qrLogoUrl");
    const mine = await s.me.query(api.publicProfile.getMyPublicProfile, {});
    expect(mine?.qrLogoUrl).toBe("https://example.com/qr-logo.png");
  });
});

describe("Main, boxes and the system shelves", () => {
  test("Main can't be made public, and a hand-written public Main still reads as not found", async () => {
    const s = await setup();
    const main = s.system.mainId;
    await expect(
      s.me.mutation(api.collectionContainers.setVisibility, { containerId: main, visibility: "public" }),
    ).rejects.toThrow(/Main is never shared/);
    await expect(s.me.mutation(api.collectionContainers.setSlug, { containerId: main, slug: "main-stuff" })).rejects.toThrow(
      /Main is never shared/,
    );
    await expect(s.me.mutation(api.collectionContainers.ensureLink, { containerId: main })).rejects.toThrow();
    await s.t.run(async (ctx) => ctx.db.patch(main, { slug: "main", visibility: "public" }));
    expect(await s.anon.query(api.publicCollection.binder, { username: "ace", path: "main" })).toBeNull();
  });

  test("a box takes visibility; Unsorted and Up for Trade refuse it", async () => {
    const s = await setup();
    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" });
    const row = await s.t.run(async (ctx) => ctx.db.get(box));
    // NEO-804 — a box is born with a link name and starts private, like a binder.
    expect(row?.slug).toBe("show-box");
    expect(row?.visibility).toBeUndefined();
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: box, visibility: "public" });
    expect((await s.t.run(async (ctx) => ctx.db.get(box)))?.visibility).toBe("public");
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: box, visibility: "private" });
    expect((await s.t.run(async (ctx) => ctx.db.get(box)))?.visibility).toBeUndefined();

    const unsorted = s.system.unsortedId;
    for (const call of [
      () => s.me.mutation(api.collectionContainers.setVisibility, { containerId: unsorted, visibility: "public" }),
      () => s.me.mutation(api.collectionContainers.setSlug, { containerId: unsorted, slug: "unsorted-stuff" }),
      () => s.me.mutation(api.collectionContainers.ensureLink, { containerId: unsorted }),
    ]) {
      await expect(call()).rejects.toThrow(/Unsorted doesn't get a link of its own/);
    }
    await expect(
      s.me.mutation(api.collectionContainers.setVisibility, { containerId: s.system.tradeId, visibility: "public" }),
    ).rejects.toThrow(/Up for Trade's switch/);
    const after = await s.t.run(async (ctx) => ctx.db.get(unsorted));
    expect(after?.slug).toBeUndefined();
    expect(after?.visibility).toBeUndefined();
  });

  test("a private box, Unsorted and a box link asked as a binder all read as not found", async () => {
    const s = await setup();
    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, homeId: box } });
    const ask = async (path: string) => ({
      header: await s.anon.query(api.publicCollection.box, { username: "ace", path }),
      copies: (await s.anon.query(api.publicCollection.boxCopies, { username: "ace", path, paginationOpts: PAGE })).page,
    });
    // Private: not found, header and copies alike.
    expect(await ask("show-box")).toEqual({ header: null, copies: [] });

    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: box, visibility: "public" });
    expect((await ask("show-box")).header).not.toBeNull();
    expect((await ask("show-box")).copies).toHaveLength(1);
    // The box's link read as a binder is the same null; `binder` and `binderCopies` refuse a box.
    expect(await s.anon.query(api.publicCollection.binder, { username: "ace", path: "show-box" })).toBeNull();
    expect(
      (await s.anon.query(api.publicCollection.binderCopies, { username: "ace", path: "show-box", paginationOpts: PAGE })).page,
    ).toEqual([]);
    // A binder's link read as a box is the same null too.
    const b = await binder(s);
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    expect(await ask(b.path)).toEqual({ header: null, copies: [] });

    // Unsorted, even hand-written public with a link name, is never a box page.
    await s.t.run(async (ctx) => ctx.db.patch(s.system.unsortedId, { slug: "unsorted", visibility: "public" }));
    expect(await ask("unsorted")).toEqual({ header: null, copies: [] });
    // Nor is Up for Trade or the Want List.
    await s.t.run(async (ctx) => ctx.db.patch(s.system.tradeId, { slug: "up-for-trade-x", visibility: "public" }));
    expect(await ask("up-for-trade-x")).toEqual({ header: null, copies: [] });
    // Main hand-written public: not found as a box either.
    await s.t.run(async (ctx) => ctx.db.patch(s.system.mainId, { slug: "main", visibility: "public" }));
    expect(await ask("main")).toEqual({ header: null, copies: [] });
  });

  test("a public box's header is the allowlist only, and its copies follow the page rules", async () => {
    const s = await setup();
    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, {
      kind: "box",
      name: "Show box",
      description: "Dime box finds",
    });
    await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: {
        quantity: 2,
        homeId: box,
        upForTrade: true,
        notes: PRIVATE_VALUES.notes,
        costCents: PRIVATE_VALUES.costCents,
        minPriceCents: PRIVATE_VALUES.minPriceCents,
      },
    });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: box, visibility: "public" });
    expect(await s.anon.query(api.publicCollection.box, { username: "ace", path: "show-box" })).toEqual({
      name: "Show box",
      description: "Dime box finds",
      count: { copies: 2, lines: 1 },
    });

    // The owner-only settings never leave.
    await s.me.mutation(api.collectionContainers.setContainerListed, { containerId: box, listed: false });
    await s.me.mutation(api.collectionContainers.setBoxSort, { containerId: box, on: true });
    // A label is the owner's too: the box header never carries it.
    await s.t.run(async (ctx) => ctx.db.patch(box, { label: { background: "#112233", text: "#ffffff", fontId: "mono" } }));
    const header = await s.anon.query(api.publicCollection.box, { username: "ace", path: "show-box" });
    expect(header).toEqual({
      name: "Show box",
      description: "Dime box finds",
      count: { copies: 2, lines: 1 },
      sortBySet: true,
    });
    expect(Object.keys(header!).sort()).toEqual(["count", "description", "name", "sortBySet"]);

    const { page } = await s.anon.query(api.publicCollection.boxCopies, { username: "ace", path: "show-box", paginationOpts: PAGE });
    expect(page).toHaveLength(1);
    // The whole page is for sale, so no flag says so; the copy carries the allowlist only.
    expect(page[0]).not.toHaveProperty("forSale");
    expect(page[0]).toMatchObject({ quantity: 2, upForTrade: true });
    expect(JSON.stringify(page)).not.toContain(PRIVATE_VALUES.notes);
    expect(JSON.stringify(page)).not.toContain(String(PRIVATE_VALUES.costCents));
    expect(JSON.stringify(page)).not.toContain(String(PRIVATE_VALUES.minPriceCents));

    // The Trade flag follows the Up for Trade switch.
    await s.me.mutation(api.publicProfile.setShelfVisibility, { shelf: "trade", private: true });
    const closed = await s.anon.query(api.publicCollection.boxCopies, { username: "ace", path: "show-box", paginationOpts: PAGE });
    expect(Object.keys(closed.page[0])).not.toContain("upForTrade");

    // The box's own switch rules its link, whatever the for-sale switch says.
    await s.me.mutation(api.publicProfile.setShelfVisibility, { shelf: "forSale", private: true });
    expect(await s.anon.query(api.publicCollection.box, { username: "ace", path: "show-box" })).not.toBeNull();
    expect(
      (await s.anon.query(api.publicCollection.boxCopies, { username: "ace", path: "show-box", paginationOpts: PAGE })).page,
    ).toHaveLength(1);
  });

  test("a box's name leaves only through its own public page, never through trade or for-sale", async () => {
    const s = await setup();
    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Secret box name" });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, homeId: box, upForTrade: true } });
    const lists = async () =>
      JSON.stringify([
        await s.anon.query(api.publicCollection.trade, { username: "ace", paginationOpts: PAGE }),
        await s.anon.query(api.publicCollection.forSale, { username: "ace", paginationOpts: PAGE }),
        await s.anon.query(api.publicCollection.shelf, { username: "ace", shelf: "forSale" }),
      ]);
    expect(await lists()).not.toContain("Secret box name");
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: box, visibility: "public" });
    expect(await lists()).not.toContain("Secret box name");
    expect(await lists()).not.toContain("secret-box-name");
  });

  test("another collector's box under my username reads as not found", async () => {
    const s = await setup();
    const { containerId } = await s.them.mutation(api.collectionContainers.create, { kind: "box", name: "Their box" });
    await s.them.mutation(api.collectionContainers.setVisibility, { containerId, visibility: "public" });
    expect(await s.anon.query(api.publicCollection.box, { username: "deuce", path: "their-box" })).not.toBeNull();
    expect(await s.anon.query(api.publicCollection.box, { username: "ace", path: "their-box" })).toBeNull();
    expect(
      (await s.anon.query(api.publicCollection.boxCopies, { username: "ace", path: "their-box", paginationOpts: PAGE })).page,
    ).toEqual([]);
  });

  test("boxCopies caps a page at the box page size (NEO-815, past the 60 of every other list) and pages to the end", async () => {
    const s = await setup();
    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Big box" });
    const cardIds = await s.t.run(async (ctx) => {
      const ids: Id<"cardChecklist">[] = [];
      const base = await ctx.db.get(s.fx.gooden1);
      for (let i = 0; i < MAX_PUBLIC_BOX_PAGE + 5; i++) {
        const { _id: _ignored, _creationTime: _c, ...rest } = base!;
        ids.push(await ctx.db.insert("cardChecklist", { ...rest, cardNumber: `P${i}`, sortOrder: 1000 + i }));
      }
      return ids;
    });
    for (const cardId of cardIds) {
      await s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, homeId: box } });
    }
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: box, visibility: "public" });
    const first = await s.anon.query(api.publicCollection.boxCopies, {
      username: "ace",
      path: "big-box",
      paginationOpts: { numItems: 10_000, cursor: null },
    });
    expect(MAX_PUBLIC_BOX_PAGE).toBeGreaterThan(MAX_PUBLIC_PAGE);
    expect(first.page).toHaveLength(MAX_PUBLIC_BOX_PAGE);
    expect(first.isDone).toBe(false);
    const rest = await s.anon.query(api.publicCollection.boxCopies, {
      username: "ace",
      path: "big-box",
      paginationOpts: { numItems: 10_000, cursor: first.continueCursor },
    });
    expect(rest.page).toHaveLength(5);
  });

  test("an absent stored count on a public box reads as null, never a recount", async () => {
    const s = await setup();
    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, homeId: box } });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: box, visibility: "public" });
    await s.t.run(async (ctx) => ctx.db.patch(box, { count: undefined }));
    expect((await s.anon.query(api.publicCollection.box, { username: "ace", path: "show-box" }))?.count).toBeNull();
    expect((await s.t.run(async (ctx) => ctx.db.get(box)))?.count).toBeUndefined();
  });
});

describe("NEO-804: the profile lists public boxes", () => {
  test("a public box is listed beside public binders, by name; a private box, Unsorted and Up for Trade are not", async () => {
    const s = await setup();
    const zed = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Zed box" });
    const ace = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Ace box" });
    await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Private box" });
    const pub = await binder(s, "Public binder");
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, homeId: ace.containerId } });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.strawberry2, details: { quantity: 1, homeId: s.system.unsortedId } });
    for (const id of [zed.containerId, ace.containerId]) {
      await s.me.mutation(api.collectionContainers.setVisibility, { containerId: id, visibility: "public" });
    }
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: pub.id, visibility: "public" });
    // Hand-written public Unsorted and Up for Trade rows are still never listed.
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.system.unsortedId, { slug: "unsorted", visibility: "public" });
      await ctx.db.patch(s.system.tradeId, { slug: "up-for-trade-x", visibility: "public" });
    });

    const shelves = await s.anon.query(api.publicCollection.shelves, { username: "ace" });
    expect(shelves?.boxes).toEqual([
      { name: "Ace box", slug: "ace-box", count: { copies: 1, lines: 1 } },
      { name: "Zed box", slug: "zed-box", count: { copies: 0, lines: 0 } },
    ]);
    expect(shelves?.binders.map((b) => b.name)).toEqual(["Public binder"]);
    expect(JSON.stringify(shelves)).not.toContain("Private box");
    expect(JSON.stringify(shelves)).not.toContain("Unsorted");
    expect(JSON.stringify(shelves)).not.toContain("Up for Trade");
  });

  test("a box listing carries name, link name and count only, and follows its own switch not for-sale's", async () => {
    const s = await setup();
    const { containerId } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId, visibility: "public" });
    await s.me.mutation(api.publicProfile.setShelfVisibility, { shelf: "forSale", private: true });
    const shelves = await s.anon.query(api.publicCollection.shelves, { username: "ace" });
    expect(shelves?.forSale).toBe(false);
    expect(shelves?.boxes).toHaveLength(1);
    expect(Object.keys(shelves!.boxes[0]).sort()).toEqual(["count", "name", "slug"]);

    await s.me.mutation(api.collectionContainers.setVisibility, { containerId, visibility: "private" });
    expect((await s.anon.query(api.publicCollection.shelves, { username: "ace" }))?.boxes).toEqual([]);
  });

  test("another collector's public box is not on my profile", async () => {
    const s = await setup();
    const { containerId } = await s.them.mutation(api.collectionContainers.create, { kind: "box", name: "Their box" });
    await s.them.mutation(api.collectionContainers.setVisibility, { containerId, visibility: "public" });
    expect((await s.anon.query(api.publicCollection.shelves, { username: "ace" }))?.boxes).toEqual([]);
    expect((await s.anon.query(api.publicCollection.shelves, { username: "deuce" }))?.boxes).toHaveLength(1);
  });
});

describe("guessing", () => {
  test("a wrong link name, private, missing, unknown user and garbage all read the same null", async () => {
    const s = await setup();
    const pub = await binder(s, "Ohtani rainbow");
    const priv = await binder(s, "Secret stash");
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: pub.id, visibility: "public" });
    const probes = [
      { username: "ace", path: "ohtani-rainbows" },
      { username: "ace", path: priv.path },
      { username: "ace", path: "nothing-here" },
      { username: "nobody", path: pub.path },
      { username: "ace", path: "Ohtani-Rainbow" },
      { username: "ACE", path: pub.path },
      { username: "ace", path: "x".repeat(500) },
    ];
    for (const probe of probes) {
      expect(await s.anon.query(api.publicCollection.binder, probe)).toBeNull();
    }
    expect(await s.anon.query(api.publicCollection.binder, { username: "ace", path: pub.path })).not.toBeNull();
  });

  test("another collector's binder under my username reads as not found", async () => {
    const s = await setup();
    const theirs = await binder(s, "Their binder", "them");
    await s.them.mutation(api.collectionContainers.setVisibility, { containerId: theirs.id, visibility: "public" });
    expect(await s.anon.query(api.publicCollection.binder, { username: "deuce", path: theirs.path })).not.toBeNull();
    expect(await s.anon.query(api.publicCollection.binder, { username: "ace", path: theirs.path })).toBeNull();
  });
});

describe("counts and paging", () => {
  test("an absent stored count reads as null, never a recount", async () => {
    const s = await setup();
    const b = await binder(s);
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, homeId: b.id } });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    await s.t.run(async (ctx) => ctx.db.patch(b.id, { count: undefined }));
    const header = await s.anon.query(api.publicCollection.binder, { username: "ace", path: b.path });
    expect(header?.count).toBeNull();
    const row = await s.t.run(async (ctx) => ctx.db.get(b.id));
    expect(row?.count).toBeUndefined();
  });

  test(`a page holds at most ${MAX_PUBLIC_PAGE} lines whatever the client asks`, async () => {
    const s = await setup();
    const b = await binder(s);
    const cardIds = await s.t.run(async (ctx) => {
      const ids: Id<"cardChecklist">[] = [];
      const base = await ctx.db.get(s.fx.gooden1);
      for (let i = 0; i < MAX_PUBLIC_PAGE + 5; i++) {
        const { _id: _ignored, _creationTime: _c, ...rest } = base!;
        ids.push(await ctx.db.insert("cardChecklist", { ...rest, cardNumber: `P${i}`, sortOrder: 1000 + i }));
      }
      return ids;
    });
    for (const cardId of cardIds) {
      await s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, homeId: b.id } });
    }
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    const first = await s.anon.query(api.publicCollection.binderCopies, {
      username: "ace",
      path: b.path,
      paginationOpts: { numItems: 10_000, cursor: null },
    });
    expect(first.page).toHaveLength(MAX_PUBLIC_PAGE);
    expect(first.isDone).toBe(false);
    const rest = await s.anon.query(api.publicCollection.binderCopies, {
      username: "ace",
      path: b.path,
      paginationOpts: { numItems: 10_000, cursor: first.continueCursor },
    });
    expect(rest.page).toHaveLength(5);
  });

  test("for-sale walks box by box to the end", async () => {
    const s = await setup();
    const { containerId: a } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "A" });
    const { containerId: b } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "B" });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, homeId: a } });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.strawberry2, details: { quantity: 1, homeId: b } });
    const seen: number[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 6; i++) {
      const page: { page: unknown[]; isDone: boolean; continueCursor: string } = await s.anon.query(
        api.publicCollection.forSale,
        { username: "ace", paginationOpts: { numItems: 5, cursor } },
      );
      seen.push(page.page.length);
      // The cursor names a box by its place, never its id.
      expect(page.continueCursor).not.toContain(a);
      expect(page.continueCursor).not.toContain(b);
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    expect(seen.reduce((x, y) => x + y, 0)).toBe(2);
    // A forged place past the last box reads as the end.
    const forged = await s.anon.query(api.publicCollection.forSale, {
      username: "ace",
      paginationOpts: { numItems: 5, cursor: "7|" },
    });
    expect(forged.page).toEqual([]);
  });
});

describe("what the shelves say", () => {
  test("the Want List carries cards only; Up for Trade marks box copies for sale without naming the box", async () => {
    const s = await setup();
    const b = await binder(s);
    await s.me.mutation(api.collectionWants.set, { cardId: s.fx.gooden1, binderId: b.id, on: true });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: s.system.wantId, visibility: "public" });
    const wants = await s.anon.query(api.publicCollection.wantList, { username: "ace", paginationOpts: PAGE });
    expect(Object.keys(wants.page[0]).sort()).toEqual(["card", "key"]);

    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Secret box name" });
    await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.strawberry2,
      details: { quantity: 1, homeId: box, upForTrade: true },
    });
    const trade = await s.anon.query(api.publicCollection.trade, { username: "ace", paginationOpts: PAGE });
    expect(trade.page[0].forSale).toBe(true);
    expect(JSON.stringify(trade)).not.toContain("Secret box name");

    // For-sale switched private: Up for Trade stops saying which cards are for sale.
    await s.me.mutation(api.publicProfile.setShelfVisibility, { shelf: "forSale", private: true });
    const hidden = await s.anon.query(api.publicCollection.trade, { username: "ace", paginationOpts: PAGE });
    expect(hidden.page[0].forSale).toBeUndefined();
  });

  test("Up for Trade switched private: no public list says which copies are on it (NEO-444)", async () => {
    const s = await setup();
    const b = await binder(s);
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" });
    await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gooden1,
      details: { quantity: 1, homeId: b.id, upForTrade: true },
    });
    await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.strawberry2,
      details: { quantity: 1, homeId: box, upForTrade: true },
    });
    const lists = async () => ({
      binder: (await s.anon.query(api.publicCollection.binderCopies, { username: "ace", path: b.path, paginationOpts: PAGE })).page,
      forSale: (await s.anon.query(api.publicCollection.forSale, { username: "ace", paginationOpts: PAGE })).page,
    });

    const open = await lists();
    expect(open.binder.map((c) => c.upForTrade)).toEqual([true]);
    expect(open.forSale.map((c) => c.upForTrade)).toEqual([true]);

    await s.me.mutation(api.publicProfile.setShelfVisibility, { shelf: "trade", private: true });
    const closed = await lists();
    // The copies stay on their own public pages; only the flag goes, and it goes as a key.
    expect(closed.binder).toHaveLength(1);
    expect(closed.forSale).toHaveLength(1);
    for (const copy of [...closed.binder, ...closed.forSale]) expect(Object.keys(copy)).not.toContain("upForTrade");

    await s.me.mutation(api.publicProfile.setShelfVisibility, { shelf: "trade", private: false });
    expect((await lists()).binder.map((c) => c.upForTrade)).toEqual([true]);
  });
});

describe("unlisted cards (NEO-361)", () => {
  test("a collector's own card shows as unlisted: number, player and set, never its notes, photos or request", async () => {
    const s = await setup();
    const b = await binder(s);
    const photo = await s.t.run(async (ctx) => ctx.storage.store(new Blob(["front"], { type: "image/jpeg" })));
    const { privateCardId } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantName: "Gold Foil",
      cardNumber: "77",
      player: "Rookie Nobody",
      notes: PRIVATE_VALUES.notes,
    });
    await s.t.run(async (ctx) => ctx.db.patch(privateCardId, { frontImageId: photo }));
    await s.me.mutation(api.collection.addLineItem, {
      cardId: privateCardId,
      details: { quantity: 2, homeId: b.id, slot: 0, condition: "Mint" },
    });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    const { page } = await s.anon.query(api.publicCollection.binderCopies, { username: "ace", path: b.path, paginationOpts: PAGE });
    expect(page).toHaveLength(1);
    expect(page[0].card).toBeUndefined();
    expect(page[0]).toMatchObject({
      quantity: 2,
      condition: "Mint",
      unlisted: { cardNumber: "77", player: "Rookie Nobody", variantName: "Gold Foil", variant: null, requestedSet: null },
    });
    expect(page[0].unlisted?.set?._id).toBe(s.fx.setId);
    const json = JSON.stringify(page);
    for (const leak of [privateCardId, photo, PRIVATE_VALUES.notes, "requestId", "Url"]) expect(json).not.toContain(leak);
  });
});

describe("links", () => {
  test("a new binder is born with a plain link name; a rename keeps it; a twin name gets -2", async () => {
    const s = await setup();
    const b = await binder(s, "Ohtani Rainbow!");
    expect(b.row.slug).toBe("ohtani-rainbow");
    const twin = await binder(s, "Ohtani rainbow");
    expect(twin.row.slug).toBe("ohtani-rainbow-2");
    const theirs = await binder(s, "Ohtani rainbow", "them");
    expect(theirs.row.slug).toBe("ohtani-rainbow");
    await s.me.mutation(api.collectionContainers.update, { containerId: b.id, name: "Shohei" });
    const after = await s.t.run(async (ctx) => ctx.db.get(b.id));
    expect(after?.slug).toBe(b.row.slug);
  });

  test("setSlug checks the format, refuses a name another binder uses, and kills the old link", async () => {
    const s = await setup();
    const b = await binder(s);
    const other = await binder(s, "Gold stuff");
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    for (const bad of ["ab", "has--double", "-edge", "émoji✨", "a".repeat(51), "UPPER/slash"]) {
      await expect(s.me.mutation(api.collectionContainers.setSlug, { containerId: b.id, slug: bad })).rejects.toThrow(
        /lowercase letters/,
      );
    }
    await expect(
      s.me.mutation(api.collectionContainers.setSlug, { containerId: b.id, slug: other.path }),
    ).rejects.toThrow(/already uses/);
    // Its own name is never "taken".
    await s.me.mutation(api.collectionContainers.setSlug, { containerId: b.id, slug: "ohtani-rainbow" });
    const { link, previous } = await s.me.mutation(api.collectionContainers.setSlug, {
      containerId: b.id,
      slug: "  Shohei Gold ",
    });
    expect(link.slug).toBe("shohei-gold");
    expect(previous).toBe("ohtani-rainbow");
    expect(await s.anon.query(api.publicCollection.binder, { username: "ace", path: b.path })).toBeNull();
    expect(await s.anon.query(api.publicCollection.binder, { username: "ace", path: "shohei-gold" })).not.toBeNull();
  });

  test("the profile's shelf lists public binders only, by name", async () => {
    const s = await setup();
    const zed = await binder(s, "Zed binder");
    const ace = await binder(s, "Ace binder");
    await binder(s, "Private stash");
    for (const b of [zed, ace]) {
      await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    }
    const shelves = await s.anon.query(api.publicCollection.shelves, { username: "ace" });
    expect(shelves?.binders).toEqual([
      { name: "Ace binder", slug: "ace-binder", count: { copies: 0, lines: 0 } },
      { name: "Zed binder", slug: "zed-binder", count: { copies: 0, lines: 0 } },
    ]);
  });

  test("a box shares the binders' link-name namespace: twin names get -2, setSlug refuses either kind's name", async () => {
    const s = await setup();
    const b = await binder(s, "Ohtani rainbow");
    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Ohtani rainbow" });
    expect((await s.t.run(async (ctx) => ctx.db.get(box)))?.slug).toBe("ohtani-rainbow-2");
    await expect(s.me.mutation(api.collectionContainers.setSlug, { containerId: box, slug: b.path })).rejects.toThrow(
      /Another of your binders or boxes already uses ohtani-rainbow\./,
    );
    await expect(
      s.me.mutation(api.collectionContainers.setSlug, { containerId: b.id, slug: "ohtani-rainbow-2" }),
    ).rejects.toThrow(/Another of your binders or boxes already uses ohtani-rainbow-2\./);
    // Another collector's names never count.
    const theirs = await s.them.mutation(api.collectionContainers.create, { kind: "box", name: "Ohtani rainbow" });
    expect((await s.t.run(async (ctx) => ctx.db.get(theirs.containerId)))?.slug).toBe("ohtani-rainbow");
    // A rename keeps the box's link; setSlug moves it and kills the old one.
    await s.me.mutation(api.collectionContainers.update, { containerId: box, name: "Shohei box" });
    expect((await s.t.run(async (ctx) => ctx.db.get(box)))?.slug).toBe("ohtani-rainbow-2");
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: box, visibility: "public" });
    const { link, previous } = await s.me.mutation(api.collectionContainers.setSlug, { containerId: box, slug: "Shohei Box" });
    expect(link.slug).toBe("shohei-box");
    expect(previous).toBe("ohtani-rainbow-2");
    expect(await s.anon.query(api.publicCollection.box, { username: "ace", path: "ohtani-rainbow-2" })).toBeNull();
    expect(await s.anon.query(api.publicCollection.box, { username: "ace", path: "shohei-box" })).not.toBeNull();
  });

  test("ensureLink and setVisibility mint a link for a box made before NEO-804, once", async () => {
    const s = await setup();
    const insertOld = async (name: string) =>
      await s.t.run(async (ctx) =>
        ctx.db.insert("collectionContainers", {
          ownerId: ME.subject,
          kind: "box",
          name,
          count: { copies: 0, lines: 0 },
          lastUpdated: 0,
        }),
      );
    const old = await insertOld("Dime Box");
    const a = await s.me.mutation(api.collectionContainers.ensureLink, { containerId: old });
    const b = await s.me.mutation(api.collectionContainers.ensureLink, { containerId: old });
    expect(a.slug).toBe("dime-box");
    expect(b).toEqual(a);

    const other = await insertOld("Quarter Box");
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: other, visibility: "public" });
    expect(await s.t.run(async (ctx) => ctx.db.get(other))).toMatchObject({ slug: "quarter-box", visibility: "public" });
  });

  test("ensureLink mints a link for a binder made before NEO-360, once", async () => {
    const s = await setup();
    const old = await s.t.run(async (ctx) =>
      ctx.db.insert("collectionContainers", {
        ownerId: ME.subject,
        kind: "binder",
        name: "'96 Contenders",
        count: { copies: 0, lines: 0 },
        lastUpdated: 0,
      }),
    );
    const a = await s.me.mutation(api.collectionContainers.ensureLink, { containerId: old });
    const b = await s.me.mutation(api.collectionContainers.ensureLink, { containerId: old });
    expect(a.slug).toBe("96-contenders");
    expect(b).toEqual(a);
  });
});

describe("the switches are the owner's", () => {
  test("setVisibility, setSlug, ensureLink and setShelfVisibility refuse signed-out callers and other collectors' rows", async () => {
    const s = await setup();
    const b = await binder(s);
    const { containerId: box } = await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Show box" });
    const anonCalls = [
      () => s.anon.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" }),
      () => s.anon.mutation(api.collectionContainers.setSlug, { containerId: b.id, slug: "mine-now" }),
      () => s.anon.mutation(api.collectionContainers.ensureLink, { containerId: b.id }),
      () => s.anon.mutation(api.collectionContainers.setVisibility, { containerId: box, visibility: "public" }),
      () => s.anon.mutation(api.publicProfile.setShelfVisibility, { shelf: "trade", private: true }),
    ];
    for (const call of anonCalls) await expect(call()).rejects.toThrow(/Not authenticated/);
    const theirCalls = [
      () => s.them.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" }),
      () => s.them.mutation(api.collectionContainers.setSlug, { containerId: b.id, slug: "mine-now" }),
      () => s.them.mutation(api.collectionContainers.ensureLink, { containerId: b.id }),
      () => s.them.mutation(api.collectionContainers.setVisibility, { containerId: box, visibility: "public" }),
      () => s.them.mutation(api.collectionContainers.setSlug, { containerId: box, slug: "mine-now" }),
      () => s.them.mutation(api.collectionContainers.ensureLink, { containerId: box }),
    ];
    for (const call of theirCalls) await expect(call()).rejects.toThrow(/isn't in your collection/);
    const row = await s.t.run(async (ctx) => ctx.db.get(b.id));
    expect(row).toMatchObject({ slug: b.row.slug });
    expect(row?.visibility).toBeUndefined();
    const boxRow = await s.t.run(async (ctx) => ctx.db.get(box));
    expect(boxRow).toMatchObject({ slug: "show-box" });
    expect(boxRow?.visibility).toBeUndefined();
  });

  test("setShelfVisibility needs a public name first", async () => {
    const s = await setup();
    const fresh = s.t.withIdentity({ subject: "no_profile_yet" });
    await expect(fresh.mutation(api.publicProfile.setShelfVisibility, { shelf: "trade", private: true })).rejects.toThrow(
      /public name/,
    );
  });
});

describe("NEO-362: a binder's layout and shared empty slots", () => {
  test("a visitor gets the sort, and the empty slots only once the owner shares them", async () => {
    const s = await setup();
    const b = await binder(s, "Chrome");
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, homeId: b.id } });
    const read = () => s.anon.query(api.publicCollection.binder, { username: "ace", path: b.path });
    const needs = () => s.anon.query(api.publicCollection.binderNeeds, { username: "ace", path: b.path });

    expect((await read())?.layout).toBeUndefined();
    await s.me.mutation(api.collectionContainers.setSettings, { containerId: b.id, sort: "checklist", emptySlots: true });
    expect((await read())?.layout).toEqual({ sort: "checklist", emptySlots: false, smart: false });
    expect((await needs()).needs).toEqual([]);

    await s.me.mutation(api.collectionContainers.setSettings, { containerId: b.id, publicEmptySlots: true });
    expect((await read())?.layout).toEqual({ sort: "checklist", emptySlots: true, smart: false });
    const shared = await needs();
    expect(shared.needs.map((n) => n.card._id)).toEqual([s.fx.strawberry2]);
    // A visitor never learns whether the owner has the card somewhere else.
    expect(shared.needs.every((n) => n.held === false)).toBe(true);
  });

  test("a private binder's empty slots stay private", async () => {
    const s = await setup();
    const b = await binder(s, "Private");
    await s.me.mutation(api.collectionContainers.setSettings, {
      containerId: b.id,
      sort: "checklist",
      emptySlots: true,
      publicEmptySlots: true,
    });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1, homeId: b.id } });
    expect((await s.anon.query(api.publicCollection.binderNeeds, { username: "ace", path: b.path })).needs).toEqual([]);
  });
});

describe("NEO-377 copy photos on public pages", () => {
  test("a public copy carries its live photos; a pending one and a copy with none carry nothing", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
    const s = await setup();
    const b = await binder(s);
    const add = async (cardId: typeof s.fx.gooden1, slot: number) =>
      (await s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, homeId: b.id, slot } })).copyId;
    const shot = await add(s.fx.gooden1, 1);
    const plain = await add(s.fx.strawberry2, 2);
    const reserve = (copyId: typeof shot, side: "front" | "back") =>
      s.t.mutation(internal.copyPhotos.reserveUpload, {
        ownerId: ME.subject,
        copyId,
        side,
        contentType: "image/jpeg",
        imageBytes: 10,
        thumbBytes: 10,
      });
    const { photoId } = await reserve(shot, "front");
    await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
    await reserve(shot, "back"); // never finished: stays pending
    await reserve(plain, "front");
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });

    const { page } = await s.anon.query(api.publicCollection.binderCopies, { username: "ace", path: b.path, paginationOpts: PAGE });
    const bySlot = new Map(page.map((row) => [row.slot, row]));
    expect(bySlot.get(1)?.photos?.front?.thumbUrl).toMatch(/^https:\/\/example\.convex\.site\/copy-photo\/[0-9a-f]{32}\/thumb$/);
    expect(bySlot.get(1)?.photos?.back).toBeUndefined();
    expect(bySlot.get(2)).not.toHaveProperty("photos");
    vi.unstubAllEnvs();
  });
});

describe("NEO-381: a catalog card's stock photo on public pages", () => {
  const stock = (s: S, cardId: Id<"cardChecklist">, side: "front" | "back", status: "live" | "submitted" | "replaced" = "live") =>
    s.t.run((ctx) =>
      ctx.db.insert("catalogCardPhotos", {
        cardId,
        side,
        token: `${side}${status}${cardId}`.replace(/[^0-9a-z]/g, "").padEnd(32, "d").slice(0, 32),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status,
        since: Date.now(),
        source: "suggestion",
        addedBy: THEM.subject,
      }),
    );

  async function publicBinder(s: S) {
    const b = await binder(s);
    const add = async (cardId: Id<"cardChecklist">, slot: number) =>
      (await s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, homeId: b.id, slot } })).copyId;
    return { b, add };
  }
  const read = async (s: S, path: string) => {
    const { page } = await s.anon.query(api.publicCollection.binderCopies, { username: "ace", path, paginationOpts: PAGE });
    return new Map(page.map((row) => [row.slot, row]));
  };

  test("a copy with no photo of its own shows the card's live stock photo, marked catalog", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
    const s = await setup();
    const { b, add } = await publicBinder(s);
    await add(s.fx.gooden1, 1);
    await stock(s, s.fx.gooden1, "front");
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    const row = (await read(s, b.path)).get(1);
    expect(row?.photos?.source).toBe("catalog");
    expect(row?.photos?.front?.thumbUrl).toMatch(/^https:\/\/example\.convex\.site\/catalog-photo\/[0-9a-z]{32}\/thumb$/);
    expect(row?.photos?.back).toBeUndefined();
    vi.unstubAllEnvs();
  });

  test("a copy with a photo of its own keeps it: the stock photo never covers it, even on the other side", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
    const s = await setup();
    const { b, add } = await publicBinder(s);
    const copyId = await add(s.fx.gooden1, 1);
    await stock(s, s.fx.gooden1, "front");
    await stock(s, s.fx.gooden1, "back");
    const { photoId } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
      ownerId: ME.subject,
      copyId,
      side: "back",
      contentType: "image/jpeg",
      imageBytes: 10,
      thumbBytes: 10,
    });
    await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    const row = (await read(s, b.path)).get(1);
    expect(row?.photos?.source).toBe("own");
    expect(row?.photos?.front).toBeUndefined();
    expect(row?.photos?.back?.thumbUrl).toContain("/copy-photo/");
    vi.unstubAllEnvs();
  });

  test("a submitted or replaced stock row never shows; no stock at all leaves photos off", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
    const s = await setup();
    const { b, add } = await publicBinder(s);
    await add(s.fx.gooden1, 1);
    await add(s.fx.strawberry2, 2);
    await stock(s, s.fx.gooden1, "front", "submitted");
    await stock(s, s.fx.gooden1, "back", "replaced");
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    const rows = await read(s, b.path);
    expect(rows.get(1)).not.toHaveProperty("photos");
    expect(rows.get(2)).not.toHaveProperty("photos");
    vi.unstubAllEnvs();
  });

  test("a private (requested) card's copy takes no stock photo", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
    const s = await setup();
    const { b } = await publicBinder(s);
    const { privateCardId } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      cardNumber: "1",
      player: "Doc Gooden",
    });
    await stock(s, s.fx.gooden1, "front");
    await s.me.mutation(api.collection.addLineItem, { cardId: privateCardId, details: { quantity: 1, homeId: b.id, slot: 0 } });
    await s.me.mutation(api.collectionContainers.setVisibility, { containerId: b.id, visibility: "public" });
    expect((await read(s, b.path)).get(0)).not.toHaveProperty("photos");
    vi.unstubAllEnvs();
  });
});
