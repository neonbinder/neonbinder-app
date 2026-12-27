/**
 * NEO-361 — card and set requests (`convex/collectionRequests.ts`): a request
 * makes a private card the collector can own at once; an approval moves
 * their copies onto the NB card; a decline leaves it theirs; a withdraw
 * deletes it with every copy; a set approval matches only on an exactly-one
 * card number; and nobody else ever reads or files another collector's
 * private card.
 */

import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { MAX_PHOTO_UPLOADS_PER_HOUR, PHOTO_UPLOAD_TTL_MS, stockPhotoConsentLine } from "./collectionRequests";
import { MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT, MAX_PHOTO_EDIT_RENDERS_PER_HOUR } from "./lib/photoEdit";
import { PHOTO_EDIT_COPY } from "./photoEditRows";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { insertTestCard } from "../lib/testing/card-row";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { CATALOG_PHOTO_COPY, MAX_CATALOG_CARD_REQUEST_PHOTOS_PER_HOUR, stockPhotoFailedLine, stockPhotoMadeLine } from "./catalogPhotos";
import type { Id } from "./_generated/dataModel";

/**
 * A stored upload with a content type. Real Convex records the POST's
 * Content-Type; convex-test's storage records none, so it is written onto the
 * system row here.
 */
async function storePhoto(s: { t: ReturnType<typeof convexTest> }, contentType: string): Promise<Id<"_storage">> {
  return await s.t.run(async (ctx) => {
    const id = await ctx.storage.store(new Blob([contentType], { type: contentType }));
    await (ctx.db as unknown as { patch: (id: Id<"_storage">, v: object) => Promise<void> }).patch(id, { contentType });
    return id;
  });
}

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };
const THEM = { subject: "collector_them_002" };
const ADMIN = { subject: "user_admin", role: "admin" };

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  return { t, fx, me: t.withIdentity(ME), them: t.withIdentity(THEM), admin: t.withIdentity(ADMIN) };
}
type S = Awaited<ReturnType<typeof setup>>;

/** A card request for #7 "Mike Piazza" in the fixture's Topps Chrome Base. */
const askBase = (s: S, extra: Record<string, unknown> = {}, who = s.me) =>
  who.mutation(api.collectionRequests.requestCard, {
    setId: s.fx.setId,
    variantId: s.fx.baseId,
    cardNumber: "#7",
    player: "Mike Piazza",
    ...extra,
  });

const copies = (s: S, ownerId = ME.subject) =>
  s.t.run(async (ctx) =>
    (await ctx.db.query("collectionCopies").collect()).filter((c) => c.ownerId === ownerId),
  );

const tallyOf = (s: S, who = s.me) => who.query(api.collection.summary, {});

describe("auth", () => {
  test("collector functions refuse a signed-out caller", async () => {
    const s = await setup();
    await expect(s.t.query(api.collectionRequests.mine, {})).rejects.toThrow(/Not authenticated/);
    await expect(askBase(s, {}, s.t as never)).rejects.toThrow(/Not authenticated/);
    await expect(s.t.mutation(api.collectionRequests.generateUploadUrl, {})).rejects.toThrow(
      /Not authenticated/,
    );
  });

  test("review functions are admin-only", async () => {
    const s = await setup();
    const { requestId } = await askBase(s);
    await expect(s.me.query(api.requests.queue, { view: "open" })).rejects.toThrow(/Admin access required/);
    await expect(s.me.query(api.requests.crewOpenCounts, {})).rejects.toThrow(/Admin access required/);
    await expect(s.me.query(api.collectionRequests.review, { requestId })).rejects.toThrow(/Admin access required/);
    await expect(
      s.me.mutation(api.collectionRequests.approveCard, { requestId, cardId: s.fx.gooden1 }),
    ).rejects.toThrow(/Admin access required/);
    await expect(s.me.mutation(api.collectionRequests.decline, { requestId })).rejects.toThrow(
      /Admin access required/,
    );
  });
});

describe("requestCard", () => {
  test("makes a waiting request and the collector's private card, number without its #", async () => {
    const s = await setup();
    const { requestId, privateCardId } = await askBase(s, { notes: "  gold foil  ", searched: "piazza 7" });
    const mine = await s.me.query(api.collectionRequests.mine, {});
    expect(mine).toEqual([
      expect.objectContaining({
        _id: requestId,
        kind: "card",
        status: "waiting",
        label: "2024 Topps Chrome #7 Mike Piazza",
        privateCardId,
        copies: 0,
        cards: 1,
      }),
    ]);
    const [card] = await s.me.query(api.collectionRequests.privateCards, { ids: [privateCardId] });
    expect(card).toMatchObject({
      _id: privateCardId,
      status: "waiting",
      cardNumber: "7",
      player: "Mike Piazza",
      set: expect.objectContaining({ _id: s.fx.setId, name: "Topps Chrome" }),
      variant: expect.objectContaining({ _id: s.fx.baseId, kind: "base" }),
      privateSet: null,
    });
    const request = await s.t.run((ctx) => ctx.db.get(requestId));
    expect(request).toMatchObject({ kind: "card", state: "open", subject: { privateCardId }, detail: { searched: "piazza 7" } });
    // The note is the thread's first message, from the collector.
    const thread = await s.me.query(api.requests.thread, { id: requestId });
    expect(thread?.messages.map((m) => [m.from, m.body])).toEqual([["collector", "gold foil"]]);
  });

  test("a checklist that isn't listed is typed, and lands in the label", async () => {
    const s = await setup();
    await askBase(s, { variantId: undefined, variantName: "Atomic Refractor" });
    const [mine] = await s.me.query(api.collectionRequests.mine, {});
    expect(mine.label).toBe("2024 Topps Chrome Atomic Refractor #7 Mike Piazza");
  });

  test("refuses a missing set, number, player or checklist, and a checklist from another set", async () => {
    const s = await setup();
    await expect(askBase(s, { setId: s.fx.baseId })).rejects.toThrow(/isn't in the catalog/);
    await expect(askBase(s, { cardNumber: " # " })).rejects.toThrow(/Add the card number/);
    await expect(askBase(s, { player: "  " })).rejects.toThrow(/Add the player/);
    await expect(askBase(s, { variantId: undefined })).rejects.toThrow(/Pick the checklist/);
    await expect(askBase(s, { setId: s.fx.set86Id })).rejects.toThrow(/isn't in this set/);
    expect(await s.t.run((ctx) => ctx.db.query("requests").collect())).toEqual([]);
    expect(await s.t.run((ctx) => ctx.db.query("privateCards").collect())).toEqual([]);
  });

  test("a photo must have finished uploading, and the owner reads it back", async () => {
    const s = await setup();
    const png = await storePhoto(s, "image/png");
    const gone = await s.t.run(async (ctx) => {
      const id = await ctx.storage.store(new Blob(["y"]));
      await ctx.storage.delete(id);
      return id;
    });
    await expect(askBase(s, { frontImageId: gone })).rejects.toThrow(/didn't finish uploading/);
    const { privateCardId } = await askBase(s, { frontImageId: png });
    const [card] = await s.me.query(api.collectionRequests.privateCards, { ids: [privateCardId] });
    expect(card?.frontImageUrl).toEqual(expect.any(String));
    // One photo, one card: a reused id (someone else's, say) is refused.
    await expect(askBase(s, { cardNumber: "2", backImageId: png })).rejects.toThrow(/already on a card/);
  });

  test("a photo must be a photo type: never SVG, never untyped", async () => {
    const s = await setup();
    const svg = await storePhoto(s, "image/svg+xml");
    const untyped = await s.t.run((ctx) => ctx.storage.store(new Blob(["x"])));
    await expect(askBase(s, { frontImageId: svg })).rejects.toThrow(/isn't a photo/);
    await expect(askBase(s, { frontImageId: untyped })).rejects.toThrow(/isn't a photo/);
    expect(await s.t.run((ctx) => ctx.db.query("privateCards").collect())).toEqual([]);
  });

  test("upload URLs are capped per hour, and the sweep clears unattached photos and old tickets", async () => {
    vi.useFakeTimers();
    try {
      const s = await setup();
      for (let i = 0; i < MAX_PHOTO_UPLOADS_PER_HOUR; i++) {
        await s.me.mutation(api.collectionRequests.generateUploadUrl, {});
      }
      await expect(s.me.mutation(api.collectionRequests.generateUploadUrl, {})).rejects.toThrow(/a lot of photos/);
      // Someone else's hour is their own.
      await expect(s.them.mutation(api.collectionRequests.generateUploadUrl, {})).resolves.toEqual(expect.any(String));

      const kept = await storePhoto(s, "image/png");
      const orphan = await storePhoto(s, "image/png");
      await askBase(s, { frontImageId: kept });
      vi.advanceTimersByTime(PHOTO_UPLOAD_TTL_MS + 1000);
      const swept = await s.t.mutation(internal.collectionRequests.sweepPhotoUploads, {});
      expect(swept).toEqual({ tickets: MAX_PHOTO_UPLOADS_PER_HOUR + 1, photos: 1 });
      expect(await s.t.run((ctx) => ctx.db.system.get(orphan))).toBeNull();
      expect(await s.t.run((ctx) => ctx.db.system.get(kept))).not.toBeNull();
      // A new hour, new URLs.
      await expect(s.me.mutation(api.collectionRequests.generateUploadUrl, {})).resolves.toEqual(expect.any(String));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("owning a private card", () => {
  test("files copies at once, outside every checklist and set count", async () => {
    const s = await setup();
    const { privateCardId } = await askBase(s);
    await s.me.mutation(api.collection.addHave, { cardId: privateCardId });
    await s.me.mutation(api.collection.addHave, { cardId: privateCardId });
    const [row] = await copies(s);
    expect(row).toMatchObject({ cardId: privateCardId, quantity: 2 });
    expect(row.variantId).toBeUndefined();
    expect(row.setId).toBeUndefined();
    expect(await tallyOf(s)).toMatchObject({ copies: 2, lines: 1, distinctCards: 1 });
    expect(await s.me.query(api.collection.copiesOf, { cardId: privateCardId })).toHaveLength(1);
    const completion = await s.me.query(api.collection.setCompletion, { setId: s.fx.setId });
    expect(completion.owned).toBe(0);
    expect(await s.me.query(api.collection.copiesInVariant, { variantId: s.fx.baseId })).toEqual([]);
  });

  test("another collector can neither read nor file it", async () => {
    const s = await setup();
    const { privateCardId, requestId } = await askBase(s);
    await expect(s.them.mutation(api.collection.addHave, { cardId: privateCardId })).rejects.toThrow(
      /isn't in your collection/,
    );
    expect(await s.them.query(api.collectionRequests.privateCards, { ids: [privateCardId] })).toEqual([null]);
    expect(await s.them.query(api.collection.copiesOf, { cardId: privateCardId })).toEqual([]);
    expect(await s.them.query(api.collectionRequests.mine, {})).toEqual([]);
    await expect(s.them.mutation(api.collectionRequests.withdraw, { requestId })).rejects.toThrow(
      /isn't one of yours/,
    );
  });
});

describe("decline", () => {
  test("leaves the card theirs, with the admin's note", async () => {
    const s = await setup();
    const { requestId, privateCardId } = await askBase(s);
    await s.admin.mutation(api.collectionRequests.decline, { requestId, note: "Not a licensed issue" });
    const [mine] = await s.me.query(api.collectionRequests.mine, {});
    expect(mine).toMatchObject({ status: "declined" });
    // The decision is a crew message that closes the request: the collector reads the note on the thread.
    const thread = await s.me.query(api.requests.thread, { id: requestId });
    expect(thread?.request).toMatchObject({ state: "closed", resolution: "declined", closedBy: "crew", unread: true });
    expect(thread?.messages.at(-1)).toMatchObject({ from: "crew", event: "closed", resolution: "declined", body: "Not a licensed issue" });
    await s.me.mutation(api.collection.addHave, { cardId: privateCardId });
    const [card] = await s.me.query(api.collectionRequests.privateCards, { ids: [privateCardId] });
    expect(card?.status).toBe("declined");
    expect(await copies(s)).toHaveLength(1);
    await expect(s.admin.mutation(api.collectionRequests.decline, { requestId })).rejects.toThrow(
      /isn't waiting/,
    );
  });
});

describe("NEO-720: the collector closing and reopening their own request", () => {
  test("a collector close reads Closed, never declined, on every status this module derives; the crew's Declined view lists crew declines only", async () => {
    const s = await setup();
    const { requestId, privateCardId } = await askBase(s);
    await s.me.mutation(api.requests.close, { id: requestId });
    const [mine] = await s.me.query(api.collectionRequests.mine, {});
    expect(mine).toMatchObject({ _id: requestId, status: "closed" });
    const [card] = await s.me.query(api.collectionRequests.privateCards, { ids: [privateCardId] });
    expect(card?.status).toBe("closed");
    expect((await s.admin.query(api.collectionRequests.review, { requestId }))?.status).toBe("closed");
    expect((await s.admin.query(api.collectionRequests.review, { requestId }))?.privateCard?.status).toBe("closed");
    const row = await s.t.run((ctx) => ctx.db.get(requestId));
    expect(row).toMatchObject({ state: "closed", closedBy: "collector" });
    expect(row?.resolution).toBeUndefined();
    // Not waiting, not declined: the crew's queues name neither.
    expect((await s.admin.query(api.requests.queue, { view: "open" })).rows).toHaveLength(0);
    expect((await s.admin.query(api.requests.queue, { view: "closed", resolution: "declined" })).rows).toHaveLength(0);
    expect(await s.admin.query(api.requests.crewOpenCounts, {})).toEqual({ open: 0, more: false });

    // A crew decline on another request still lists there.
    const other = await askBase(s, {}, s.them);
    await s.admin.mutation(api.collectionRequests.decline, { requestId: other.requestId });
    const declined = (await s.admin.query(api.requests.queue, { view: "closed", resolution: "declined" })).rows;
    expect(declined.map((q) => q._id)).toEqual([other.requestId]);
    expect(declined[0].resolution).toBe("declined");
  });

  test("a reopened card request stays in the crew's open queue and count, whatever its earlier resolution", async () => {
    const s = await setup();
    const declined = await askBase(s);
    const added = await askBase(s, { cardNumber: "#8", player: "Someone Else" });
    await s.admin.mutation(api.collectionRequests.decline, { requestId: declined.requestId });
    await s.admin.mutation(api.collectionRequests.approveCard, { requestId: added.requestId, cardId: s.fx.gooden1 });
    expect(await s.admin.query(api.requests.crewOpenCounts, {})).toEqual({ open: 0, more: false });

    await s.me.mutation(api.requests.reply, { id: declined.requestId, body: "Any news?" });
    await s.me.mutation(api.requests.reply, { id: added.requestId, body: "It's not the right card." });

    const { rows } = await s.admin.query(api.requests.queue, { view: "open" });
    // Open again: the earlier resolution rides along ("reopened, was added"), and the row says the collector wrote last.
    expect(rows.map((q) => [q._id, q.state, q.resolution])).toEqual([
      [declined.requestId, "open", "declined"],
      [added.requestId, "open", "added"],
    ]);
    expect(rows.map((q) => q.note)).toEqual(["Any news?", "It's not the right card."]);
    expect(await s.admin.query(api.requests.crewOpenCounts, {})).toEqual({ open: 2, more: false });
    // Open again, so neither is in the closed views.
    expect((await s.admin.query(api.requests.queue, { view: "closed", resolution: "declined" })).rows).toHaveLength(0);
    expect((await s.admin.query(api.requests.queue, { view: "closed", resolution: "added" })).rows).toHaveLength(0);
  });
});

describe("approveCard", () => {
  test("moves every copy onto the NB card in place and drops the private card", async () => {
    const s = await setup();
    const binderId = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" }))
      .containerId;
    const { requestId, privateCardId } = await askBase(s);
    const { copyId } = await s.me.mutation(api.collection.addLineItem, {
      cardId: privateCardId,
      details: { quantity: 1, homeId: binderId, slot: 4, condition: "Mint" },
    });
    await s.me.mutation(api.collection.setTrade, { copyId, on: true });
    const newCard = await s.t.run((ctx) =>
      insertTestCard(ctx, { selectorOptionId: s.fx.baseId, cardNumber: "7", cardName: "Mike Piazza", platformData: {}, sortOrder: 9, lastUpdated: 1 }),
    );
    expect(
      await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId: newCard, note: "Added!" }),
    ).toEqual({ moved: 1 });
    const [row] = await copies(s);
    expect(row).toMatchObject({
      _id: copyId,
      cardId: newCard,
      variantId: s.fx.baseId,
      setId: s.fx.setId,
      homeId: binderId,
      slot: 4,
      upForTrade: true,
      condition: "Mint",
    });
    expect(await s.t.run((ctx) => ctx.db.get(privateCardId))).toBeNull();
    const [mine] = await s.me.query(api.collectionRequests.mine, {});
    expect(mine).toMatchObject({ status: "added", addedCardId: newCard, cards: 0 });
    const thread = await s.me.query(api.requests.thread, { id: requestId });
    expect(thread?.request).toMatchObject({ state: "closed", resolution: "added", subject: {}, detail: { addedCardId: newCard } });
    expect(thread?.messages.at(-1)).toMatchObject({ from: "crew", event: "closed", resolution: "added", body: "Added!" });
    expect(await tallyOf(s)).toMatchObject({ copies: 1, lines: 1, distinctCards: 1 });
    const completion = await s.me.query(api.collection.setCompletion, { setId: s.fx.setId });
    expect(completion.ownedAll).toBe(1);
  });

  test("folds into an identical line of a card they already held, into its pocket (NEO-359)", async () => {
    const s = await setup();
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1, acquiredOn: "2024-01-02" });
    const { requestId, privateCardId } = await askBase(s, { cardNumber: "1", player: "Doc Gooden" });
    await s.me.mutation(api.collection.addHave, { cardId: privateCardId, acquiredOn: "2024-01-02" });
    expect(await tallyOf(s)).toMatchObject({ copies: 2, lines: 2, distinctCards: 2 });
    const before = await copies(s);
    const held = before.find((row) => row.cardId === s.fx.gooden1)!;
    expect(before.find((row) => row.cardId === privateCardId)?.slot).not.toBe(held.slot);
    await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId: s.fx.gooden1 });
    const rows = await copies(s);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ cardId: s.fx.gooden1, quantity: 2, slot: held.slot });
    expect(await tallyOf(s)).toMatchObject({ copies: 2, lines: 1, distinctCards: 1 });
  });

  test("a copy kept in a box counts on the inventory side only, and joins the NB card on approval (NEO-364)", async () => {
    const s = await setup();
    const boxId = (await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Box A" })).containerId;
    const { requestId, privateCardId } = await askBase(s);
    await s.me.mutation(api.collection.addLineItem, {
      cardId: privateCardId,
      details: { quantity: 3, homeId: boxId },
    });
    // The collection tally is binders only; the box keeps its own count.
    expect(await tallyOf(s)).toMatchObject({ copies: 0, lines: 0, distinctCards: 0 });
    const box = async () =>
      (await s.me.query(api.collectionContainers.list, {})).find((c) => c._id === boxId);
    expect((await box())?.count).toMatchObject({ copies: 3, lines: 1 });
    // The Inventory list is of catalog cards: the private one is not listed.
    expect((await s.me.query(api.collectionInventory.inventoryCards, {})).items).toEqual([]);
    await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId: s.fx.gooden1 });
    const listed = (await s.me.query(api.collectionInventory.inventoryCards, {})).items;
    expect(listed.map((i) => [i.cardId, i.quantity])).toEqual([[s.fx.gooden1, 3]]);
    expect((await box())?.count).toMatchObject({ copies: 3, lines: 1 });
    expect(await tallyOf(s)).toMatchObject({ copies: 0, lines: 0, distinctCards: 0 });
  });

  test("lines folding into the collector's NB line keep the newer addedAt and listedAt", async () => {
    const s = await setup();
    const { requestId, privateCardId } = await askBase(s);
    const { mainId } = await s.me.mutation(api.collectionContainers.ensureSystem, {});
    const line = (cardId: string, stamps: { addedAt: number; listedAt: number }) =>
      s.t.run((ctx) =>
        ctx.db.insert("collectionCopies", {
          ownerId: ME.subject,
          cardId: cardId as Id<"cardChecklist">,
          homeId: mainId as Id<"collectionContainers">,
          quantity: 1,
          lastUpdated: 0,
          ...stamps,
        }),
      );
    const held = await line(s.fx.gooden1, { addedAt: 100, listedAt: 100 });
    // Two private lines: the second is older than the first but newer than the NB line.
    await line(privateCardId, { addedAt: 300, listedAt: 100 });
    await line(privateCardId, { addedAt: 200, listedAt: 250 });

    await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId: s.fx.gooden1 });

    expect(await copies(s)).toEqual([
      expect.objectContaining({ _id: held, quantity: 3, addedAt: 300, listedAt: 250 }),
    ]);
  });

  test("refuses a set request and an already added one", async () => {
    const s = await setup();
    const { requestId } = await askBase(s);
    await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId: s.fx.gooden1 });
    await expect(
      s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId: s.fx.gooden1 }),
    ).rejects.toThrow(/already added/);
    const set = await s.me.mutation(api.collectionRequests.requestSet, {
      sportId: s.fx.sportId, year: "1952", brand: "Bowman", name: "Bowman",
    });
    await expect(
      s.admin.mutation(api.collectionRequests.approveCard, { requestId: set.requestId, cardId: s.fx.gooden1 }),
    ).rejects.toThrow(/set request/);
  });
});

describe("withdraw", () => {
  test("deletes the request, the private card and every copy, and the tally follows", async () => {
    const s = await setup();
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.gooden1 });
    const { requestId, privateCardId } = await askBase(s);
    await s.me.mutation(api.collection.addHave, { cardId: privateCardId });
    await s.me.mutation(api.collection.addHave, { cardId: privateCardId });
    const [mine] = await s.me.query(api.collectionRequests.mine, {});
    expect(mine.copies).toBe(2);
    expect(await s.me.mutation(api.collectionRequests.withdraw, { requestId })).toEqual({ copies: 2, cards: 1 });
    expect(await s.me.query(api.collectionRequests.mine, {})).toEqual([]);
    expect(await s.t.run((ctx) => ctx.db.get(privateCardId))).toBeNull();
    expect((await copies(s)).map((c) => c.cardId)).toEqual([s.fx.gooden1]);
    expect(await tallyOf(s)).toMatchObject({ copies: 1, lines: 1, distinctCards: 1 });
  });

  test("withdrawing deletes the photos of the private card's copies, with their objects", async () => {
    const s = await setup();
    const { requestId, privateCardId } = await askBase(s);
    await s.me.mutation(api.collection.addHave, { cardId: privateCardId });
    const [copy] = await copies(s);
    const { photoId } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
      ownerId: ME.subject,
      copyId: copy._id,
      side: "front",
      contentType: "image/jpeg",
      imageBytes: 10,
      thumbBytes: 10,
    });
    await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
    await s.me.mutation(api.collectionRequests.withdraw, { requestId });
    expect(await s.t.run((ctx) => ctx.db.query("collectionCopyPhotos").collect())).toEqual([]);
    const scheduled = await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.flatMap((f) => (f.args[0] as { keys?: string[] }).keys ?? [])).toHaveLength(2);
  });

  test("an added request has nothing to withdraw", async () => {
    const s = await setup();
    const { requestId } = await askBase(s);
    await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId: s.fx.gooden1 });
    await expect(s.me.mutation(api.collectionRequests.withdraw, { requestId })).rejects.toThrow(
      /nothing to withdraw/,
    );
  });
});

describe("set requests", () => {
  async function askSet(s: S) {
    const { requestId, privateSetId } = await s.me.mutation(api.collectionRequests.requestSet, {
      sportId: s.fx.sportId,
      year: "1986",
      brand: "Topps",
      name: "Topps Traded",
      notes: "Checklist: tradingcarddb",
    });
    const add = (cardNumber: string, player: string) =>
      s.me.mutation(api.collectionRequests.addPrivateCard, {
        privateSetId, variantName: "Base", cardNumber, player,
      });
    return { requestId, privateSetId, add };
  }

  test("a requested set takes private cards the collector can own", async () => {
    const s = await setup();
    const { privateSetId, add } = await askSet(s);
    const { privateCardId } = await add("11T", "Barry Bonds");
    await s.me.mutation(api.collection.addHave, { cardId: privateCardId });
    expect(await s.me.query(api.collectionRequests.mySets, {})).toEqual([
      expect.objectContaining({ _id: privateSetId, year: "1986", brand: "Topps", name: "Topps Traded" }),
    ]);
    const cards = await s.me.query(api.collectionRequests.privateSetCards, { privateSetId });
    expect(cards).toEqual([expect.objectContaining({ cardNumber: "11T", variantName: "Base", set: null })]);
    expect(await s.them.query(api.collectionRequests.privateSetCards, { privateSetId })).toEqual([]);
    await expect(
      s.them.mutation(api.collectionRequests.addPrivateCard, {
        privateSetId, variantName: "Base", cardNumber: "1", player: "x",
      }),
    ).rejects.toThrow(/isn't one you asked for/);
  });

  test("approval moves only exactly-one-number matches; the rest are the collector's to file", async () => {
    const s = await setup();
    const { requestId, privateSetId, add } = await askSet(s);
    const bonds = await add("11T", "Barry Bonds");
    const canseco = await add("20T", "Jose Canseco");
    await s.me.mutation(api.collection.addHave, { cardId: bonds.privateCardId });
    await s.me.mutation(api.collection.addHave, { cardId: canseco.privateCardId });
    // The admin builds the set: Base with 11T and 20T, and a Tiffany parallel with 20T again.
    const built = await s.t.run(async (ctx) => {
      const base = await ctx.db.insert("selectorOptions", {
        level: "variantType", value: "Base", parentId: s.fx.set86Id, platformData: {}, children: [], lastUpdated: 1,
      } as never);
      const parType = await ctx.db.insert("selectorOptions", {
        level: "variantType", value: "Parallels", parentId: s.fx.set86Id, platformData: {}, children: [], lastUpdated: 1,
      } as never);
      const tiffany = await ctx.db.insert("selectorOptions", {
        level: "insert", value: "Tiffany", parentId: parType, platformData: {}, children: [], lastUpdated: 1,
      } as never);
      const b11 = await insertTestCard(ctx, { selectorOptionId: base as Id<"selectorOptions">, cardNumber: "11T", cardName: "Barry Bonds", platformData: {}, sortOrder: 9, lastUpdated: 1 });
      const b20 = await insertTestCard(ctx, { selectorOptionId: base as Id<"selectorOptions">, cardNumber: "20T", cardName: "Jose Canseco", platformData: {}, sortOrder: 9, lastUpdated: 1 });
      await insertTestCard(ctx, { selectorOptionId: tiffany as Id<"selectorOptions">, cardNumber: "20T", cardName: "Jose Canseco", platformData: {}, sortOrder: 9, lastUpdated: 1 });
      return { b11, b20 };
    });
    expect(
      await s.admin.mutation(api.collectionRequests.approveSet, { requestId, setId: s.fx.set86Id }),
    ).toEqual({ matched: 1, left: 1 });
    const rows = await copies(s);
    expect(rows.map((r) => r.cardId).sort()).toEqual([built.b11, canseco.privateCardId].sort());
    const [mine] = await s.me.query(api.collectionRequests.mine, {});
    expect(mine).toMatchObject({ status: "added", addedSetId: s.fx.set86Id, privateSetId, cards: 1 });
    // A requested set that is NB's now takes no more private cards.
    await expect(add("30T", "Wally Joyner")).rejects.toThrow(/in the catalog now/);
    // The collector files the ambiguous one themselves, from the two 20Ts.
    const candidates = await s.me.query(api.collectionRequests.fileCandidates, { privateCardId: canseco.privateCardId });
    expect(candidates.map((c) => c.cardNumber)).toEqual(["20T", "20T"]);
    expect(candidates.map((c) => c._id)).toContain(built.b20);
    expect(await s.them.query(api.collectionRequests.fileCandidates, { privateCardId: canseco.privateCardId })).toEqual([]);
    await expect(
      s.me.mutation(api.collectionRequests.fileAs, { privateCardId: canseco.privateCardId, cardId: s.fx.gooden1 }),
    ).rejects.toThrow(/Pick a card from that set/);
    await expect(
      s.them.mutation(api.collectionRequests.fileAs, { privateCardId: canseco.privateCardId, cardId: built.b20 }),
    ).rejects.toThrow(/isn't one of yours/);
    expect(
      await s.me.mutation(api.collectionRequests.fileAs, { privateCardId: canseco.privateCardId, cardId: built.b20 }),
    ).toEqual({ moved: 1 });
    expect((await copies(s)).map((r) => r.cardId).sort()).toEqual([built.b11, built.b20].sort());
    expect(await s.t.run((ctx) => ctx.db.get(privateSetId))).toBeNull();
    const [after] = await s.me.query(api.collectionRequests.mine, {});
    expect(after.privateSetId).toBeUndefined();
    expect(await tallyOf(s)).toMatchObject({ copies: 2, lines: 2, distinctCards: 2 });
  });

  test("withdrawing a set deletes every private card in it and their copies", async () => {
    const s = await setup();
    const { requestId, privateSetId, add } = await askSet(s);
    const a = await add("1T", "A");
    await add("2T", "B");
    await s.me.mutation(api.collection.addHave, { cardId: a.privateCardId });
    expect(await s.me.mutation(api.collectionRequests.withdraw, { requestId })).toEqual({ copies: 1, cards: 2 });
    expect(await s.t.run((ctx) => ctx.db.get(privateSetId))).toBeNull();
    expect(await s.t.run((ctx) => ctx.db.query("privateCards").collect())).toEqual([]);
    expect(await copies(s)).toEqual([]);
  });
});

describe("NEO-973: a big set approval stops short of the transaction's index range limit", () => {
  const CARDS = 200;

  test("every card photographed and reaching a photoless boxed copy: the rest stay private", async () => {
    // `transactionLimits: true` enforces Convex's 4,096 index ranges per transaction.
    const t = convexTest({ schema, modules, transactionLimits: true });
    const fx = await seedCollectionCatalog(t);
    const me = t.withIdentity(ME);
    const admin = t.withIdentity(ADMIN);
    const { requestId, privateSetId } = await me.mutation(api.collectionRequests.requestSet, {
      sportId: fx.sportId, year: "1986", brand: "Topps", name: "Topps Traded", notes: "Checklist: tradingcarddb",
    });
    const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Dime box" })).containerId;
    const binder = (await me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    await t.run(async (ctx) => {
      const base = (await ctx.db.insert("selectorOptions", {
        level: "variantType", value: "Base", parentId: fx.set86Id, platformData: {}, children: [], lastUpdated: 1,
      } as never)) as Id<"selectorOptions">;
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: ME.subject, platform: "ebay", listingStartedAt: 1, lastUpdated: 0,
      });
      const line = { ownerId: ME.subject, quantity: 1, condition: "Near Mint" as const, addedAt: 1, lastUpdated: 1 };
      for (let i = 1; i <= CARDS; i += 1) {
        const cardNumber = `${i}T`;
        const cardId = await insertTestCard(ctx, {
          selectorOptionId: base, cardNumber, cardName: `Player ${i}`, platformData: {}, sortOrder: i, lastUpdated: 1,
        });
        const privateCardId = await ctx.db.insert("privateCards", {
          ownerId: ME.subject, requestId, privateSetId, variantName: "Base", cardNumber, player: `Player ${i}`, lastUpdated: 1,
        });
        await ctx.db.insert("collectionCopies", { ...line, cardId: privateCardId, homeId: binder, hasPhotos: true });
        await ctx.db.insert("collectionCopies", {
          ...line, cardId, variantId: base, setId: fx.set86Id, homeId: box,
        });
      }
    });

    const { matched, left } = await admin.mutation(api.collectionRequests.approveSet, {
      requestId, setId: fx.set86Id,
    });
    expect(matched + left).toBe(CARDS);
    expect(matched).toBeGreaterThan(50);
    expect(left).toBeGreaterThan(0);
    const after = await t.run(async (ctx) => ({
      privateCards: await ctx.db.query("privateCards").collect(),
      copies: await ctx.db.query("collectionCopies").collect(),
      queued: await ctx.db.query("listingOutbox").collect(),
      set: await ctx.db.get(privateSetId),
    }));
    const stillPrivate = new Set<string>(after.privateCards.map((c) => c._id));
    expect(stillPrivate.size).toBe(left);
    expect(after.copies.filter((c) => stillPrivate.has(c.cardId) && c.homeId === binder)).toHaveLength(left);
    expect(after.queued).toHaveLength(matched);
    expect(after.set).not.toBeNull();
  }, 30_000);
});

describe("filing a private card into a catalog card with copies in a box (NEO-844)", () => {
  /** A requested 1986 set the crew built with two 20T cards (Base and a Tiffany parallel), and a 11T. */
  async function setUp86() {
    const s = await setup();
    const { requestId, privateSetId } = await s.me.mutation(api.collectionRequests.requestSet, {
      sportId: s.fx.sportId, year: "1986", brand: "Topps", name: "Topps Traded", notes: "Checklist: tradingcarddb",
    });
    const add = (cardNumber: string, player: string) =>
      s.me.mutation(api.collectionRequests.addPrivateCard, { privateSetId, variantName: "Base", cardNumber, player });
    const canseco = await add("20T", "Jose Canseco");
    const bonds = await add("11T", "Barry Bonds");
    const built = await s.t.run(async (ctx) => {
      const base = await ctx.db.insert("selectorOptions", {
        level: "variantType", value: "Base", parentId: s.fx.set86Id, platformData: {}, children: [], lastUpdated: 1,
      } as never);
      const parType = await ctx.db.insert("selectorOptions", {
        level: "variantType", value: "Parallels", parentId: s.fx.set86Id, platformData: {}, children: [], lastUpdated: 1,
      } as never);
      const tiffany = await ctx.db.insert("selectorOptions", {
        level: "insert", value: "Tiffany", parentId: parType, platformData: {}, children: [], lastUpdated: 1,
      } as never);
      const row = (selectorOptionId: Id<"selectorOptions">, cardNumber: string, cardName: string) =>
        insertTestCard(ctx, { selectorOptionId, cardNumber, cardName, platformData: {}, sortOrder: 9, lastUpdated: 1 });
      return {
        baseId: base as Id<"selectorOptions">,
        b11: await row(base as Id<"selectorOptions">, "11T", "Barry Bonds"),
        b20: await row(base as Id<"selectorOptions">, "20T", "Jose Canseco"),
        t20: await row(tiffany as Id<"selectorOptions">, "20T", "Jose Canseco"),
        tiffanyId: tiffany as Id<"selectorOptions">,
      };
    });
    const box = (await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Dime box" })).containerId;
    const binder = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    const price = (variantId: Id<"selectorOptions">, priceCents = 25) =>
      s.t.run((ctx) => ctx.db.insert("variantCommonPrices", { ownerId: ME.subject, variantId, priceCents, lastUpdated: 0 }));
    return { s, requestId, canseco, bonds, built, box, binder, price };
  }

  test("a line in a box holds the filing until the common price of the target's variant is set", async () => {
    const { s, canseco, built, box, price } = await setUp86();
    await s.me.mutation(api.collection.addHave, { cardId: canseco.privateCardId, homeId: box });
    await s.admin.mutation(api.collectionRequests.approveSet, {
      requestId: (await s.me.query(api.collectionRequests.mine, {}))[0]._id,
      setId: s.fx.set86Id,
    });
    const file = (cardId: Id<"cardChecklist">) =>
      s.me.mutation(api.collectionRequests.fileAs, { privateCardId: canseco.privateCardId, cardId });
    await expect(file(built.b20)).rejects.toMatchObject({ data: { code: "COMMON_PRICE_NEEDED" } });
    // A price on another variant is no price for this one.
    await price(built.tiffanyId);
    await expect(file(built.b20)).rejects.toMatchObject({ data: { code: "COMMON_PRICE_NEEDED" } });
    // Refused whole: the copy is still the private card's, the private card is still there.
    expect((await copies(s)).map((r) => r.cardId)).toEqual([canseco.privateCardId]);
    expect(await s.t.run((ctx) => ctx.db.get(canseco.privateCardId))).not.toBeNull();
    await price(built.baseId, 0);
    expect(await file(built.b20)).toEqual({ moved: 1 });
    expect((await copies(s)).map((r) => [r.cardId, r.homeId])).toEqual([[built.b20, box]]);
  });

  test("NEO-975: a boxed line's own price does not stand in for the common price when filing it", async () => {
    const { s, canseco, built, box } = await setUp86();
    await s.me.mutation(api.collection.addLineItem, {
      cardId: canseco.privateCardId,
      details: { quantity: 1, homeId: box, minPriceCents: 500 },
    });
    await s.admin.mutation(api.collectionRequests.approveSet, {
      requestId: (await s.me.query(api.collectionRequests.mine, {}))[0]._id,
      setId: s.fx.set86Id,
    });
    await expect(
      s.me.mutation(api.collectionRequests.fileAs, { privateCardId: canseco.privateCardId, cardId: built.b20 }),
    ).rejects.toMatchObject({ data: { code: "COMMON_PRICE_NEEDED" } });
    expect((await copies(s)).map((r) => [r.cardId, r.minPriceCents])).toEqual([[canseco.privateCardId, 500]]);
  });

  test("a line only in a binder is never held", async () => {
    const { s, canseco, built, binder } = await setUp86();
    await s.me.mutation(api.collection.addHave, { cardId: canseco.privateCardId, homeId: binder });
    await s.admin.mutation(api.collectionRequests.approveSet, {
      requestId: (await s.me.query(api.collectionRequests.mine, {}))[0]._id,
      setId: s.fx.set86Id,
    });
    expect(
      await s.me.mutation(api.collectionRequests.fileAs, { privateCardId: canseco.privateCardId, cardId: built.b20 }),
    ).toEqual({ moved: 1 });
    expect((await copies(s)).map((r) => [r.cardId, r.homeId])).toEqual([[built.b20, binder]]);
  });

  test("one box line among binder lines holds the filing of all of them", async () => {
    const { s, canseco, built, box, binder } = await setUp86();
    await s.me.mutation(api.collection.addHave, { cardId: canseco.privateCardId, homeId: binder });
    await s.me.mutation(api.collection.addHave, { cardId: canseco.privateCardId, homeId: box });
    await s.admin.mutation(api.collectionRequests.approveSet, {
      requestId: (await s.me.query(api.collectionRequests.mine, {}))[0]._id,
      setId: s.fx.set86Id,
    });
    await expect(
      s.me.mutation(api.collectionRequests.fileAs, { privateCardId: canseco.privateCardId, cardId: built.b20 }),
    ).rejects.toMatchObject({ data: { code: "COMMON_PRICE_NEEDED" } });
    expect((await copies(s)).map((r) => r.cardId)).toEqual([canseco.privateCardId, canseco.privateCardId]);
  });

  // NEO-973: photographed binder lines that arrive on a card may be the only photos its boxed copies have.
  test.each([
    ["has no photo", false, 1],
    ["has its own photo", true, 0],
  ] as const)("filing a photographed binder line queues the card when its boxed copy %s", async (_name, photos, queued) => {
    const { s, canseco, built, box, binder, price } = await setUp86();
    await price(built.baseId);
    const boxed = await s.me.mutation(api.collection.addHave, { cardId: built.b20, homeId: box });
    const lender = await s.me.mutation(api.collection.addHave, { cardId: canseco.privateCardId, homeId: binder });
    await s.t.run(async (ctx) => {
      await ctx.db.patch(boxed.copyId, { condition: "Near Mint", ...(photos ? { hasPhotos: true as const } : {}) });
      await ctx.db.patch(lender.copyId, { condition: "Near Mint", hasPhotos: true });
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: ME.subject,
        platform: "ebay",
        listingStartedAt: 1,
        lastUpdated: 0,
      });
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
    await s.admin.mutation(api.collectionRequests.approveSet, {
      requestId: (await s.me.query(api.collectionRequests.mine, {}))[0]._id,
      setId: s.fx.set86Id,
    });
    // 20T is on two checklists, so the approval leaves it for the collector to file.
    await s.me.mutation(api.collectionRequests.fileAs, { privateCardId: canseco.privateCardId, cardId: built.b20 });
    const rows = await s.t.run((ctx) => ctx.db.query("listingOutbox").collect());
    expect(rows.map((r) => [r.cardId, r.refreshPhotos])).toEqual(queued ? [[built.b20, undefined]] : []);
  });

  test("the crew's approvals are not held by the collector's missing price", async () => {
    const { s, requestId, bonds, box } = await setUp86();
    await s.me.mutation(api.collection.addHave, { cardId: bonds.privateCardId, homeId: box });
    // 11T names exactly one card: approveSet moves the boxed copy with no common price set.
    expect(await s.admin.mutation(api.collectionRequests.approveSet, { requestId, setId: s.fx.set86Id })).toEqual({
      matched: 1,
      left: 1,
    });
    const [row] = await copies(s);
    expect(row).toMatchObject({ homeId: box });
    expect(row.cardId).not.toBe(bonds.privateCardId);
  });

  test("approveCard moves a boxed copy with no common price set", async () => {
    const s = await setup();
    const box = (await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Dime box" })).containerId;
    const { requestId, privateCardId } = await askBase(s);
    await s.me.mutation(api.collection.addHave, { cardId: privateCardId, homeId: box });
    expect(
      await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId: s.fx.gooden1 }),
    ).toEqual({ moved: 1 });
    expect((await copies(s)).map((r) => [r.cardId, r.homeId])).toEqual([[s.fx.gooden1, box]]);
  });
});

describe("review", () => {
  test("lists the queue oldest first and flags NB cards that already carry the number", async () => {
    const s = await setup();
    const first = await askBase(s, { cardNumber: "1", player: "Doc Gooden", variantId: undefined, variantName: "Atomic" });
    const second = await askBase(s, {}, s.them);
    const queue = (await s.admin.query(api.requests.queue, { view: "open" })).rows;
    expect(queue.map((q) => q._id)).toEqual([first.requestId, second.requestId]);
    // No collector id on a crew row.
    expect(queue.every((q) => !("ownerId" in q))).toBe(true);
    expect(await s.admin.query(api.requests.crewOpenCounts, {})).toEqual({ open: 2, more: false });
    const review = await s.admin.query(api.collectionRequests.review, { requestId: first.requestId });
    expect(review?.sameNumber.map((c) => c._id).sort()).toEqual(
      [s.fx.gooden1, s.fx.gooden1Sliding, s.fx.gold1].sort(),
    );
    expect(review?.privateCard).toMatchObject({ cardNumber: "1", variantName: "Atomic" });
    await s.admin.mutation(api.collectionRequests.decline, { requestId: first.requestId });
    expect(await s.admin.query(api.requests.crewOpenCounts, {})).toEqual({ open: 1, more: false });
    expect((await s.admin.query(api.requests.queue, { view: "closed", resolution: "declined" })).rows).toHaveLength(1);
  });
  // NEO-536 — /admin/card-requests?open=<id> hands the URL's id straight to review; a pasted, cut or
  // hand-typed one must read as "not there", never throw (the page would fall to its error boundary).
  test("review: a malformed id, or another table's id, reads as not there rather than throwing", async () => {
    const s = await setup();
    const reportId = await s.t.run((ctx) =>
      ctx.db.insert("requests", {
        ownerId: ME.subject,
        kind: "sync",
        state: "open",
        label: "x",
        openedAt: 1,
        activityAt: 1,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        lastUpdated: 0,
        subject: { variantId: s.fx.baseId, platform: "bsc" },
        detail: { cards: [], heldBack: 1 },
      }),
    );
    for (const requestId of ["", " ", "not-an-id", "%00", "j57".repeat(40), reportId]) {
      expect(await s.admin.query(api.collectionRequests.review, { requestId })).toBeNull();
    }
  });
});

describe("NEO-720: a decision is a crew message that closes the thread", () => {
  test("approveCard closes with resolution added and the note as a crew message the collector has unread; no note posts a bodyless close", async () => {
    const s = await setup();
    const withNote = await askBase(s);
    const noNote = await askBase(s, { cardNumber: "#8", player: "Someone Else" });
    await s.admin.mutation(api.collectionRequests.approveCard, { requestId: withNote.requestId, cardId: s.fx.gooden1, note: "  Added as #1.  " });
    await s.admin.mutation(api.collectionRequests.approveCard, { requestId: noNote.requestId, cardId: s.fx.gooden1 });

    const a = await s.me.query(api.requests.thread, { id: withNote.requestId });
    expect(a?.request).toMatchObject({ state: "closed", resolution: "added", closedBy: "crew", unread: true });
    expect(a?.messages.at(-1)).toMatchObject({ from: "crew", event: "closed", resolution: "added", body: "Added as #1." });
    const b = await s.me.query(api.requests.thread, { id: noNote.requestId });
    expect(b?.request).toMatchObject({ state: "closed", resolution: "added", unread: false });
    expect(b?.messages.at(-1)?.body).toBeUndefined();
    expect(JSON.stringify([a, b])).not.toContain(ADMIN.subject);
  });

  test("approveSet closes the same way, and a decision on an already closed request is made in place, with no reopen between", async () => {
    const s = await setup();
    const { requestId } = await s.me.mutation(api.collectionRequests.requestSet, { sportId: s.fx.sportId, year: "1986", brand: "Topps", name: "Topps Traded" });
    await s.admin.mutation(api.collectionRequests.decline, { requestId, note: "Not yet." });
    await s.admin.mutation(api.collectionRequests.approveSet, { requestId, setId: s.fx.setId, note: "Changed our minds." });
    const thread = await s.me.query(api.requests.thread, { id: requestId });
    expect(thread?.request).toMatchObject({ state: "closed", resolution: "added" });
    expect(thread?.messages.map((m) => [m.from, m.event, m.resolution, m.body])).toEqual([
      ["crew", "closed", "declined", "Not yet."],
      ["crew", "closed", "added", "Changed our minds."],
    ]);
  });
});

describe("NEO-720: refusals that read a gone or foreign request the same way", () => {
  /** Deletes the request row and hands back its id, the way a cleared request reads. */
  const deleteRequest = async (s: S, requestId: Id<"requests">) => {
    await s.t.run((ctx) => ctx.db.delete(requestId));
  };
  /** A real sync request (a different kind of row in the same table). */
  const syncRequest = (s: S) =>
    s.t.run((ctx) =>
      ctx.db.insert("requests", {
        ownerId: ME.subject,
        kind: "sync",
        state: "open",
        label: "x",
        openedAt: 1,
        activityAt: 1,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        lastUpdated: 0,
        subject: { variantId: s.fx.baseId, platform: "bsc" },
        detail: { cards: [], heldBack: 1 },
      }),
    );

  test("an admin decline or approveCard of a deleted request is refused as not there", async () => {
    const s = await setup();
    const { requestId } = await askBase(s);
    await deleteRequest(s, requestId);
    await expect(s.admin.mutation(api.collectionRequests.decline, { requestId })).rejects.toThrow(
      /isn't there anymore/,
    );
    await expect(
      s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId: s.fx.gooden1 }),
    ).rejects.toThrow(/isn't there anymore/);
  });

  test("an admin decline or approveCard of a sync request is refused as not there", async () => {
    const s = await setup();
    const requestId = await syncRequest(s);
    const before = await s.t.run((ctx) => ctx.db.get(requestId));
    await expect(s.admin.mutation(api.collectionRequests.decline, { requestId })).rejects.toThrow(
      /isn't there anymore/,
    );
    await expect(
      s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId: s.fx.gooden1 }),
    ).rejects.toThrow(/isn't there anymore/);
    expect(await s.t.run((ctx) => ctx.db.get(requestId))).toEqual(before);
  });

  test("the owner withdrawing their own sync request is refused and the row is left untouched", async () => {
    const s = await setup();
    const requestId = await syncRequest(s);
    const before = await s.t.run((ctx) => ctx.db.get(requestId));
    expect(before).not.toBeNull();
    await expect(s.me.mutation(api.collectionRequests.withdraw, { requestId })).rejects.toThrow(
      /isn't one of yours/,
    );
    expect(await s.t.run((ctx) => ctx.db.get(requestId))).toEqual(before);
  });

  test("withdrawing a deleted request is refused with the same data as another collector's request", async () => {
    const s = await setup();
    const { requestId } = await askBase(s);
    const foreign = await s.them.mutation(api.collectionRequests.withdraw, { requestId }).catch((e) => e);
    await deleteRequest(s, requestId);
    const gone = await s.me.mutation(api.collectionRequests.withdraw, { requestId }).catch((e) => e);
    expect(String(gone)).toMatch(/isn't one of yours/);
    expect(String(foreign)).toMatch(/isn't one of yours/);
    expect(gone.data).toBeDefined();
    expect(gone.data).toEqual(foreign.data);
  });

  test("reading a private card whose request row is gone returns the card and does not throw", async () => {
    const s = await setup();
    const { requestId, privateCardId } = await askBase(s);
    await deleteRequest(s, requestId);
    const [card] = await s.me.query(api.collectionRequests.privateCards, { ids: [privateCardId] });
    expect(card).toMatchObject({ cardNumber: "7", player: "Mike Piazza" });
    // Current behaviour: a request that is gone reads as declined.
    expect(card?.status).toBe("declined");
  });
});

describe("NEO-381: approveCard's \"Also use as the stock photo\"", () => {
  /** A card request carrying a front and a back photo, and the NB card it will be approved onto. */
  async function photographedRequest(s: S) {
    const front = await storePhoto(s, "image/jpeg");
    const back = await storePhoto(s, "image/png");
    const { requestId, privateCardId } = await askBase(s, { frontImageId: front, backImageId: back });
    const cardId = await s.t.run((ctx) =>
      insertTestCard(ctx, { selectorOptionId: s.fx.baseId, cardNumber: "7", cardName: "Mike Piazza", platformData: {}, sortOrder: 9, lastUpdated: 1 }),
    );
    return { requestId, privateCardId, cardId, front, back };
  }
  const stored = (s: S, id: Id<"_storage">) => s.t.run((ctx) => ctx.db.system.get(id));
  const stockRows = (s: S) => s.t.run((ctx) => ctx.db.query("catalogCardPhotos").collect());

  test("without the choice, approval is as before: the private photos are deleted and no stock photo is made", async () => {
    const s = await setup();
    const { requestId, privateCardId, cardId, front, back } = await photographedRequest(s);
    expect(await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId })).toEqual({ moved: 0 });
    expect(await s.t.run((ctx) => ctx.db.get(privateCardId))).toBeNull();
    expect(await stored(s, front)).toBeNull();
    expect(await stored(s, back)).toBeNull();
    expect(await stockRows(s)).toEqual([]);
  });

  test("useAsStockPhoto false is the same as leaving it out", async () => {
    const s = await setup();
    const { requestId, cardId, front } = await photographedRequest(s);
    expect(await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId, useAsStockPhoto: false })).toEqual({
      moved: 0,
    });
    expect(await stored(s, front)).toBeNull();
    expect(await stockRows(s)).toEqual([]);
  });

  test("with the choice, each photo becomes a pending stock row on the NB card, its upload kept for the render", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const s = await setup();
      const { requestId, privateCardId, cardId, front, back } = await photographedRequest(s);
      expect(
        await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId, useAsStockPhoto: true }),
      ).toEqual({ moved: 0, stockPhotos: 2 });
      expect(await s.t.run((ctx) => ctx.db.get(privateCardId))).toBeNull();
      expect(await stored(s, front)).not.toBeNull();
      expect(await stored(s, back)).not.toBeNull();
      const rows = await stockRows(s);
      expect(rows.map((r) => [r.cardId, r.side, r.status, r.source, r.addedBy, r.fromStorageId])).toEqual([
        [cardId, "front", "pending", "cardRequest", ADMIN.subject, front],
        [cardId, "back", "pending", "cardRequest", ADMIN.subject, back],
      ]);
      const renders = (await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
        f.name.includes("renderCatalogPhoto"),
      );
      expect(renders.map((f) => (f.args[0] as { from: { kind: string } }).from.kind)).toEqual(["storage", "storage"]);
      // The request-photo sweep leaves an upload a render still reads.
      vi.setSystemTime(Date.now() + PHOTO_UPLOAD_TTL_MS + 1000);
      await s.t.mutation(internal.collectionRequests.sweepPhotoUploads, {});
      expect(await stored(s, front)).not.toBeNull();
      // The render lands: the side goes live and the upload goes.
      await s.t.mutation(internal.catalogPhotos.commitRender, {
        photoId: rows[0]._id,
        contentType: "image/jpeg",
        imageBytes: 1000,
        thumbBytes: 100,
        width: 700,
        height: 1000,
      });
      const landed = (await stockRows(s))[0];
      expect(landed.status).toBe("live");
      expect(landed.fromStorageId).toBeUndefined();
      expect(await stored(s, front)).toBeNull();
      // A failed render drops its upload too.
      await s.t.mutation(internal.catalogPhotos.failRender, { photoId: rows[1]._id });
      expect(await stored(s, back)).toBeNull();
      await cancelScheduled(s.t as never);
    } finally {
      vi.useRealTimers();
    }
  });

  test("with the choice on a request that has no photos, approval is as before", async () => {
    const s = await setup();
    const { requestId } = await askBase(s);
    const cardId = await s.t.run((ctx) =>
      insertTestCard(ctx, { selectorOptionId: s.fx.baseId, cardNumber: "7", cardName: "Mike Piazza", platformData: {}, sortOrder: 9, lastUpdated: 1 }),
    );
    expect(await s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId, useAsStockPhoto: true })).toEqual({
      moved: 0,
      stockPhotos: 0,
    });
    expect(await stockRows(s)).toEqual([]);
  });

  /** Approve with the choice on, with renders kept queued (fake setTimeout); returns what the run left. */
  async function approveWithPhotos(s: S, note?: string) {
    const { requestId, cardId } = await photographedRequest(s);
    const out = await s.admin.mutation(api.collectionRequests.approveCard, {
      requestId,
      cardId,
      useAsStockPhoto: true,
      ...(note !== undefined ? { note } : {}),
    });
    return { requestId, cardId, out };
  }
  const tickets = (s: S) => s.t.run((ctx) => ctx.db.query("photoEditTickets").collect());
  const lastMessage = async (s: S, requestId: Id<"requests">) =>
    (await s.t.run((ctx) => ctx.db.query("requestMessages").collect())).filter((m) => m.requestId === requestId).at(-1);

  test("each queued photo takes one render ticket in the admin's name, carried to its render", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const s = await setup();
      const { out } = await approveWithPhotos(s);
      expect(out.stockPhotos).toBe(2);
      const taken = await tickets(s);
      expect(taken.map((t) => [t.ownerId, t.settledAt])).toEqual([
        [ADMIN.subject, undefined],
        [ADMIN.subject, undefined],
      ]);
      const renders = (await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
        f.name.includes("renderCatalogPhoto"),
      );
      expect(renders.map((f) => (f.args[0] as { ticketId?: string }).ticketId).sort()).toEqual(taken.map((t) => t._id).sort());
      await cancelScheduled(s.t as never);
    } finally {
      vi.useRealTimers();
    }
  });

  test("the render's commit, or its failure, settles its ticket", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const s = await setup();
      await approveWithPhotos(s);
      const rows = await stockRows(s);
      const renders = (await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
        f.name.includes("renderCatalogPhoto"),
      );
      const ticketOf = (photoId: string) =>
        (renders.find((f) => (f.args[0] as { photoId: string }).photoId === photoId)!.args[0] as { ticketId: Id<"photoEditTickets"> })
          .ticketId;
      await s.t.mutation(internal.catalogPhotos.commitRender, {
        photoId: rows[0]._id,
        contentType: "image/jpeg",
        imageBytes: 1000,
        thumbBytes: 100,
        width: 700,
        height: 1000,
        ticketId: ticketOf(rows[0]._id),
      });
      await s.t.mutation(internal.catalogPhotos.failRender, { photoId: rows[1]._id, ticketId: ticketOf(rows[1]._id) });
      for (const t of await tickets(s)) expect(t.settledAt).toEqual(expect.any(Number));
      await cancelScheduled(s.t as never);
    } finally {
      vi.useRealTimers();
    }
  });

  test("with the admin's renders already in flight, the whole approval is refused and nothing moves", async () => {
    const s = await setup();
    const { requestId, privateCardId, cardId, front } = await photographedRequest(s);
    // Three unsettled tickets: the second photo's would be the fifth in flight.
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT - 1; i++) {
        await ctx.db.insert("photoEditTickets", { ownerId: ADMIN.subject, createdAt: Date.now() });
      }
    });
    await expect(
      s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId, useAsStockPhoto: true }),
    ).rejects.toThrow(CATALOG_PHOTO_COPY.ticketCap.tooManyInFlight);
    expect(await s.t.run((ctx) => ctx.db.get(privateCardId))).not.toBeNull();
    expect(await stored(s, front)).not.toBeNull();
    expect(await stockRows(s)).toEqual([]);
    expect(await tickets(s)).toHaveLength(MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT - 1);
    expect((await s.t.run((ctx) => ctx.db.get(requestId)))?.state).toBe("open");
  });

  test("an admin past an hour's renders is refused in a photo's words, not a photo edit's; nothing moves", async () => {
    const s = await setup();
    const { requestId, privateCardId, cardId } = await photographedRequest(s);
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_PHOTO_EDIT_RENDERS_PER_HOUR; i++) {
        await ctx.db.insert("photoEditTickets", { ownerId: ADMIN.subject, createdAt: Date.now() - 10 * 60 * 1000, settledAt: Date.now() });
      }
    });
    const refused = await s.admin
      .mutation(api.collectionRequests.approveCard, { requestId, cardId, useAsStockPhoto: true })
      .catch((e: unknown) => e);
    expect(String(refused)).toContain("You've sent a lot of photos this hour. Try again in a bit.");
    expect(String(refused)).not.toContain(PHOTO_EDIT_COPY.tooManyRenders);
    expect(await s.t.run((ctx) => ctx.db.get(privateCardId))).not.toBeNull();
    expect(await stockRows(s)).toEqual([]);
  });

  test("the decision message tells the collector their photos are being made into the stock photo, after the crew's note", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const s = await setup();
      const { requestId } = await approveWithPhotos(s, "Added, thanks!");
      expect(await lastMessage(s, requestId)).toMatchObject({
        event: "closed",
        resolution: "added",
        body: "Added, thanks!\n\nYour photos are being made into this card's stock photo for everyone.",
      });
      await cancelScheduled(s.t as never);
    } finally {
      vi.useRealTimers();
    }
  });

  test("with no crew note, the consent line is the whole message", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const s = await setup();
      const { requestId } = await approveWithPhotos(s);
      expect((await lastMessage(s, requestId))?.body).toBe(stockPhotoConsentLine(2));
      await cancelScheduled(s.t as never);
    } finally {
      vi.useRealTimers();
    }
  });

  test("one side queued: the consent line is singular", () => {
    expect(stockPhotoConsentLine(1)).toBe("Your photo is being made into this card's stock photo for everyone.");
  });

  const rendered = (photoId: Id<"catalogCardPhotos">) => ({
    photoId,
    contentType: "image/jpeg" as const,
    imageBytes: 1000,
    thumbBytes: 100,
    width: 700,
    height: 1000,
  });
  const messagesOf = async (s: S, requestId: Id<"requests">) =>
    (await s.t.run((ctx) => ctx.db.query("requestMessages").collect())).filter((m) => m.requestId === requestId);

  test("once every side has rendered, the thread hears how it came out, once, and the request stays closed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const s = await setup();
      const { requestId } = await approveWithPhotos(s);
      const rows = await stockRows(s);
      expect(rows.map((r) => r.requestId)).toEqual([requestId, requestId]);
      const before = (await messagesOf(s, requestId)).length;
      await s.t.mutation(internal.catalogPhotos.commitRender, rendered(rows[0]._id));
      // The other side is still being made: nothing yet.
      expect(await messagesOf(s, requestId)).toHaveLength(before);
      await s.t.mutation(internal.catalogPhotos.failRender, { photoId: rows[1]._id });
      const after = await messagesOf(s, requestId);
      expect(after).toHaveLength(before + 1);
      expect(after.at(-1)).toMatchObject({ from: "crew", authorId: ADMIN.subject, body: stockPhotoMadeLine(1) });
      expect(after.at(-1)?.event).toBeUndefined();
      const request = await s.t.run((ctx) => ctx.db.get(requestId));
      expect(request).toMatchObject({ state: "closed", resolution: "added", collectorUnread: true });
      await cancelScheduled(s.t as never);
    } finally {
      vi.useRealTimers();
    }
  });

  test("both sides made: the thread says the photos are the stock photo now", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const s = await setup();
      const { requestId } = await approveWithPhotos(s);
      for (const row of await stockRows(s)) await s.t.mutation(internal.catalogPhotos.commitRender, rendered(row._id));
      expect((await lastMessage(s, requestId))?.body).toBe("Your photos are now this card's stock photo.");
      await cancelScheduled(s.t as never);
    } finally {
      vi.useRealTimers();
    }
  });

  test("every side failed: the thread says it didn't come out and the card keeps its current picture", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const s = await setup();
      const { requestId } = await approveWithPhotos(s);
      for (const row of await stockRows(s)) await s.t.mutation(internal.catalogPhotos.failRender, { photoId: row._id });
      expect((await lastMessage(s, requestId))?.body).toBe(stockPhotoFailedLine(2));
      expect(stockPhotoFailedLine(1)).toBe(
        "Your photo didn't come out as a stock photo, so the card keeps its current picture for now.",
      );
      expect((await s.t.run((ctx) => ctx.db.get(requestId)))?.state).toBe("closed");
      await cancelScheduled(s.t as never);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a render that settles after its request is gone posts nothing and still lands", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const s = await setup();
      const { requestId } = await approveWithPhotos(s);
      const rows = await stockRows(s);
      await s.t.run(async (ctx) => {
        for (const m of await ctx.db.query("requestMessages").collect()) await ctx.db.delete(m._id);
        await ctx.db.delete(requestId);
      });
      for (const row of rows) await s.t.mutation(internal.catalogPhotos.commitRender, rendered(row._id));
      expect((await stockRows(s)).map((r) => r.status)).toEqual(["live", "live"]);
      expect(await s.t.run((ctx) => ctx.db.query("requestMessages").collect())).toEqual([]);
      await cancelScheduled(s.t as never);
    } finally {
      vi.useRealTimers();
    }
  });

  test("no consent line when no stock photo was queued: choice off, or a request with no photos", async () => {
    const s = await setup();
    const off = await photographedRequest(s);
    await s.admin.mutation(api.collectionRequests.approveCard, { requestId: off.requestId, cardId: off.cardId, note: "Added" });
    expect((await lastMessage(s, off.requestId))?.body).toBe("Added");
    const bare = await askBase(s, {}, s.them);
    const cardId = await s.t.run((ctx) =>
      insertTestCard(ctx, { selectorOptionId: s.fx.baseId, cardNumber: "8", cardName: "Gary Carter", platformData: {}, sortOrder: 10, lastUpdated: 1 }),
    );
    expect(
      await s.admin.mutation(api.collectionRequests.approveCard, { requestId: bare.requestId, cardId, useAsStockPhoto: true, note: "Added" }),
    ).toMatchObject({ stockPhotos: 0 });
    expect((await lastMessage(s, bare.requestId))?.body).toBe("Added");
    const all = await s.t.run((ctx) => ctx.db.query("requestMessages").collect());
    expect(JSON.stringify(all)).not.toContain("stock photo");
  });

  test("past the admin's hourly cap the whole approval is refused and nothing moves", async () => {
    const s = await setup();
    const { requestId, privateCardId, cardId, front } = await photographedRequest(s);
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_CATALOG_CARD_REQUEST_PHOTOS_PER_HOUR - 1; i++) {
        await ctx.db.insert("catalogCardPhotos", {
          cardId,
          side: "front",
          token: `cap${i}`,
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
          status: "replaced",
          since: Date.now(),
          source: "cardRequest",
          addedBy: ADMIN.subject,
        });
      }
    });
    await expect(
      s.admin.mutation(api.collectionRequests.approveCard, { requestId, cardId, useAsStockPhoto: true }),
    ).rejects.toThrow(/a lot of stock photos/);
    expect(await s.t.run((ctx) => ctx.db.get(privateCardId))).not.toBeNull();
    expect(await stored(s, front)).not.toBeNull();
    expect((await s.t.run((ctx) => ctx.db.get(requestId)))?.state).toBe("open");
  });
});

describe("NEO-381: photo suggestions in the admin queue", () => {
  let at = 1_700_000_000_000;
  /** A photo suggestion on Gooden #1 written straight in; `closed` decides it. */
  const photoRequest = (s: S, ownerId: string, closed?: "added" | "declined") =>
    s.t.run((ctx) => {
      const when = (at += 1000);
      return ctx.db.insert("requests", {
        ownerId,
        label: `${ownerId} photo`,
        state: closed ? "closed" : "open",
        ...(closed ? { resolution: closed, closedAt: when, closedBy: "crew" as const } : {}),
        openedAt: when,
        activityAt: when,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        lastUpdated: when,
        kind: "photo",
        subject: { cardId: s.fx.gooden1 },
        detail: { sides: ["front"] },
      });
    });

  test("an open photo suggestion waits in the queue beside card requests, with hasPhotos", async () => {
    const s = await setup();
    const { requestId } = await askBase(s);
    const photo = await photoRequest(s, THEM.subject);
    const queue = (await s.admin.query(api.requests.queue, { view: "open" })).rows;
    expect(queue.map((q) => q._id)).toEqual(expect.arrayContaining([requestId, photo]));
    expect(queue.find((q) => q._id === photo)).toMatchObject({
      kind: "photo",
      state: "open",
      label: `${THEM.subject} photo`,
      hasPhotos: true,
    });
    // A card request without photos still says so.
    expect(queue.find((q) => q._id === requestId)?.hasPhotos).toBe(false);
  });

  test("a card request with a private card photo reads hasPhotos on the crew's open list", async () => {
    const s = await setup();
    const png = await storePhoto(s, "image/png");
    const withPhoto = await askBase(s, { frontImageId: png });
    const without = await askBase(s, { cardNumber: "2", player: "Someone Else" });
    const { rows } = await s.admin.query(api.requests.queue, { view: "open", kind: "catalog" });
    expect(rows.find((q) => q._id === withPhoto.requestId)?.hasPhotos).toBe(true);
    expect(rows.find((q) => q._id === without.requestId)?.hasPhotos).toBe(false);
  });

  test("a decided photo suggestion lists under its decision and not as open", async () => {
    const s = await setup();
    const added = await photoRequest(s, ME.subject, "added");
    const declined = await photoRequest(s, THEM.subject, "declined");
    expect((await s.admin.query(api.requests.queue, { view: "open" })).rows).toEqual([]);
    expect(await s.admin.query(api.requests.crewOpenCounts, {})).toEqual({ open: 0, more: false });
    const addedQueue = (await s.admin.query(api.requests.queue, { view: "closed", resolution: "added" })).rows;
    expect(addedQueue.map((q) => [q._id, q.kind, q.resolution])).toEqual([[added, "photo", "added"]]);
    const declinedQueue = (await s.admin.query(api.requests.queue, { view: "closed", resolution: "declined" })).rows;
    expect(declinedQueue.map((q) => [q._id, q.kind, q.resolution])).toEqual([[declined, "photo", "declined"]]);
  });
});

describe("NEO-381: the request-photo sweep and a stock photo render's upload", () => {
  /** A pending "Request a card" stock row on Gooden #1 that reads `fromStorageId`. */
  const pendingStockRow = (s: S, fromStorageId: Id<"_storage">) =>
    s.t.run((ctx) =>
      ctx.db.insert("catalogCardPhotos", {
        cardId: s.fx.gooden1,
        side: "front",
        token: "f".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 0,
        thumbBytes: 0,
        status: "pending",
        since: Date.now(),
        source: "cardRequest",
        addedBy: ADMIN.subject,
        fromStorageId,
      }),
    );
  const stored = (s: S, id: Id<"_storage">) => s.t.run((ctx) => ctx.db.system.get(id));

  test("a stale upload a pending stock row still renders from survives the sweep", async () => {
    vi.useFakeTimers();
    try {
      const s = await setup();
      const upload = await storePhoto(s, "image/jpeg");
      await pendingStockRow(s, upload);
      vi.advanceTimersByTime(PHOTO_UPLOAD_TTL_MS + 1000);
      expect(await s.t.mutation(internal.collectionRequests.sweepPhotoUploads, {})).toEqual({ tickets: 0, photos: 0 });
      expect(await stored(s, upload)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("the same stale upload with no pending stock row reading it is deleted", async () => {
    vi.useFakeTimers();
    try {
      const s = await setup();
      const upload = await storePhoto(s, "image/jpeg");
      vi.advanceTimersByTime(PHOTO_UPLOAD_TTL_MS + 1000);
      expect(await s.t.mutation(internal.collectionRequests.sweepPhotoUploads, {})).toEqual({ tickets: 0, photos: 1 });
      expect(await stored(s, upload)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("a stock row that is no longer pending does not hold its old upload", async () => {
    vi.useFakeTimers();
    try {
      const s = await setup();
      const upload = await storePhoto(s, "image/jpeg");
      const row = await pendingStockRow(s, upload);
      await s.t.run((ctx) => ctx.db.patch(row, { status: "failed" }));
      vi.advanceTimersByTime(PHOTO_UPLOAD_TTL_MS + 1000);
      expect(await s.t.mutation(internal.collectionRequests.sweepPhotoUploads, {})).toEqual({ tickets: 0, photos: 1 });
      expect(await stored(s, upload)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
