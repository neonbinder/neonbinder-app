/**
 * NEO-793 — `cardListedOn.forCard`: which sites one card is listed on, for the
 * Inventory panel. The decision rules are pinned in
 * `lib/collection/listed-on.test.ts`; this pins the reads that feed them: the
 * caller's own rows only, the BSC derivation's inputs (the card's BSC link,
 * copies in LISTED boxes, the set's sync record, the outbox row), and that
 * nothing about a listing but its state leaves the server.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_793" };
const THEM = { subject: "collector_them_793" };

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  return { t, fx, me: t.withIdentity(ME) };
}
type S = Awaited<ReturnType<typeof setup>>;

const read = (s: S, cardId: Id<"cardChecklist">) => s.me.query(api.cardListedOn.forCard, { cardId });

const ebayLink = (
  s: S,
  status: "draft" | "live" | "ended",
  opts: { owner?: string; cardId?: Id<"cardChecklist">; conditionCode?: "NM" | "EX" } = {},
) =>
  s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingLinks", {
      ownerId: opts.owner ?? ME.subject,
      platform: "ebay",
      cardId: opts.cardId ?? s.fx.gooden1,
      conditionCode: (opts.conditionCode ?? "NM") as never,
      sku: "NB2-secret-sku",
      listingId: "ebay-listing-secret",
      status,
      lastUpdated: 0,
    }),
  );

const myslabsLink = (
  s: S,
  status: "posting" | "live" | "pending" | "ended" | "sold",
  opts: { owner?: string; listingKey?: string } = {},
) =>
  s.t.run((ctx) =>
    ctx.db.insert("myslabsListingLinks", {
      ownerId: opts.owner ?? ME.subject,
      cardId: s.fx.gooden1,
      listingKey: opts.listingKey ?? "R-A",
      target: { kind: "raw", condition: "A" } as never,
      sku: "NB3-secret-sku",
      ...(status === "posting" ? {} : { slabId: "slab-secret-1" }),
      status,
      lastUpdated: 0,
    }),
  );

const outbox = (s: S, platform: "bsc" | "ebay" | "myslabs", opts: { owner?: string } = {}) =>
  s.t.run((ctx) =>
    ctx.db.insert("listingOutbox", {
      ownerId: opts.owner ?? ME.subject,
      platform,
      cardId: s.fx.gooden1,
      variantId: s.fx.baseId,
      seq: 1,
      changedAt: 1,
    }),
  );

const box = (s: S, listedOnMarketplaces?: boolean) =>
  s.t.run((ctx) =>
    ctx.db.insert("collectionContainers", {
      ownerId: ME.subject,
      kind: "box",
      name: "Box",
      ...(listedOnMarketplaces === undefined ? {} : { listedOnMarketplaces }),
      lastUpdated: 0,
    }),
  );

const copyIn = (s: S, homeId: Id<"collectionContainers">, quantity = 1) =>
  s.t.run((ctx) =>
    ctx.db.insert("collectionCopies", {
      ownerId: ME.subject,
      cardId: s.fx.gooden1,
      variantId: s.fx.baseId,
      setId: s.fx.setId,
      homeId,
      quantity,
      lastUpdated: 0,
    }),
  );

const bscRecord = (
  s: S,
  extra: { lastSuccessAt?: number; status?: "idle" | "running" | "error"; problems?: Array<{ cardId?: Id<"cardChecklist">; reason: "rejected" }>; problemsTotal?: number } = {},
) =>
  s.t.run((ctx) =>
    ctx.db.insert("marketplaceListingSyncs", {
      ownerId: ME.subject,
      variantId: s.fx.baseId,
      platform: "bsc",
      status: "idle",
      lastSuccessAt: 1000,
      problems: [],
      conditionsPushed: [],
      lastUpdated: 0,
      ...extra,
    }),
  );

describe("cardListedOn.forCard (NEO-793)", () => {
  test("a signed-out caller is refused", async () => {
    const s = await setup();
    await expect(s.t.query(api.cardListedOn.forCard, { cardId: s.fx.gooden1 })).rejects.toThrow(/Not authenticated/);
  });

  test("a card nothing was ever sent for is off on all three sites", async () => {
    const s = await setup();
    expect(await read(s, s.fx.gooden1)).toEqual({ bsc: "off", ebay: "off", myslabs: "off" });
  });

  test("eBay: a live link is listed, a draft is queued, an ended one is off, a pending row is queued", async () => {
    const s = await setup();
    const link = await ebayLink(s, "ended");
    expect((await read(s, s.fx.gooden1)).ebay).toBe("off");
    await outbox(s, "ebay");
    expect((await read(s, s.fx.gooden1)).ebay).toBe("queued");
    await s.t.run((ctx) => ctx.db.patch(link, { status: "draft" }));
    expect((await read(s, s.fx.gooden1)).ebay).toBe("queued");
    await s.t.run((ctx) => ctx.db.patch(link, { status: "live" }));
    // Live with a pending row (an edit to a listing that is up) stays listed.
    expect((await read(s, s.fx.gooden1)).ebay).toBe("listed");
  });

  test("eBay: one live condition bucket makes the card listed, whatever the others are", async () => {
    const s = await setup();
    await ebayLink(s, "ended", { conditionCode: "NM" });
    await ebayLink(s, "live", { conditionCode: "EX" });
    expect((await read(s, s.fx.gooden1)).ebay).toBe("listed");
  });

  test("MySlabs: live and pending are listed; posting with no pending row, ended and sold are off", async () => {
    const s = await setup();
    const link = await myslabsLink(s, "posting");
    expect((await read(s, s.fx.gooden1)).myslabs).toBe("off");
    for (const status of ["ended", "sold"] as const) {
      await s.t.run((ctx) => ctx.db.patch(link, { status }));
      expect((await read(s, s.fx.gooden1)).myslabs).toBe("off");
    }
    for (const status of ["live", "pending"] as const) {
      await s.t.run((ctx) => ctx.db.patch(link, { status }));
      expect((await read(s, s.fx.gooden1)).myslabs).toBe("listed");
    }
  });

  test("MySlabs: a pending row with nothing live is queued; with a live slab it stays listed", async () => {
    const s = await setup();
    const link = await myslabsLink(s, "sold");
    await outbox(s, "myslabs");
    expect((await read(s, s.fx.gooden1)).myslabs).toBe("queued");
    await s.t.run((ctx) => ctx.db.patch(link, { status: "live" }));
    expect((await read(s, s.fx.gooden1)).myslabs).toBe("listed");
  });

  test("another collector's links and rows never show on mine", async () => {
    const s = await setup();
    await ebayLink(s, "live", { owner: THEM.subject });
    await myslabsLink(s, "live", { owner: THEM.subject });
    await outbox(s, "bsc", { owner: THEM.subject });
    expect(await read(s, s.fx.gooden1)).toEqual({ bsc: "off", ebay: "off", myslabs: "off" });
  });

  test("BSC: a copy in a listed box, a clean sync record and no pending row is listed", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await bscRecord(s);
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
  });

  test("BSC: a box whose listed setting is on explicitly counts the same", async () => {
    const s = await setup();
    await copyIn(s, await box(s, true));
    await bscRecord(s);
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
  });

  test("BSC: a pending row with every other condition holding is queued", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await bscRecord(s);
    await outbox(s, "bsc");
    expect((await read(s, s.fx.gooden1)).bsc).toBe("queued");
  });

  test("BSC: copies only in an in-person box, or only in a binder, are off", async () => {
    const s = await setup();
    await copyIn(s, await box(s, false));
    await copyIn(
      s,
      await s.t.run((ctx) =>
        ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Binder", lastUpdated: 0 }),
      ),
    );
    await bscRecord(s);
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
  });

  test("BSC: a card with no copies is off", async () => {
    const s = await setup();
    await bscRecord(s);
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
  });

  test("BSC: a card with no BSC link is off", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await bscRecord(s);
    await s.t.run((ctx) => ctx.db.patch(s.fx.gooden1, { platformData: {} }));
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
  });

  test("BSC: no sync record, or one that never succeeded, with nothing pending is off", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
    const record = await bscRecord(s, { lastSuccessAt: undefined });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
    await s.t.run((ctx) => ctx.db.patch(record, { lastSuccessAt: 5 }));
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
  });

  test("BSC: a pending row is queued with no sync record, or one that never succeeded", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await outbox(s, "bsc");
    expect((await read(s, s.fx.gooden1)).bsc).toBe("queued");
    await bscRecord(s, { lastSuccessAt: undefined });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("queued");
  });

  test("BSC: a latest run that ended in an error is off despite lastSuccessAt, until a clean run", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    const record = await bscRecord(s, { status: "error" });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
    await s.t.run((ctx) => ctx.db.patch(record, { status: "idle" }));
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
  });

  test("BSC: a card the record names in its problems is off; another card's problem is not", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    const record = await bscRecord(s, {
      problems: [{ cardId: s.fx.strawberry2, reason: "rejected" }],
      problemsTotal: 1,
    });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
    await s.t.run((ctx) =>
      ctx.db.patch(record, { problems: [{ cardId: s.fx.gooden1, reason: "rejected" }], problemsTotal: 1 }),
    );
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
  });

  test("BSC: a problem list cut short of its true total cannot confirm an unnamed card: off", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await bscRecord(s, { problems: [{ cardId: s.fx.strawberry2, reason: "rejected" }], problemsTotal: 300 });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
  });

  test("only the three states come back, never an id, SKU or listing id", async () => {
    const s = await setup();
    await ebayLink(s, "live");
    await myslabsLink(s, "live");
    await copyIn(s, await box(s));
    await bscRecord(s);
    const out = await read(s, s.fx.gooden1);
    expect(out).toEqual({ bsc: "listed", ebay: "listed", myslabs: "listed" });
    const text = JSON.stringify(out);
    for (const secret of ["secret", "bsc-ref", "NB2", "NB3"]) expect(text).not.toContain(secret);
  });
});
