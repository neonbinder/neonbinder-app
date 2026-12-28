/**
 * NEO-793 — `cardListedOn.forCard`: which sites one card is listed on, for the
 * Inventory panel. The decision rules are pinned in
 * `lib/collection/listed-on.test.ts`; this pins the reads that feed them: the
 * caller's own rows only, the BSC derivation's inputs (the card's BSC link,
 * copies in LISTED boxes, the set's sync record, the outbox row), and that
 * nothing about a listing but its state leaves the server.
 */
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { DUPLICATE_SHEET_ROW_DETAIL } from "./listingDrain";

// eBay's fold builds a SKU, whose check of the card id refuses convex-test's ids
// (`listingDrainEbay.test.ts` relaxes it the same way).
vi.mock("./lib/convexIdCodec", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/convexIdCodec")>();
  return { ...actual, tableNumberOf: (id: string) => (/^\d+[A-Za-z]+$/.test(id) ? 1 : null) };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_793" };
const THEM = { subject: "collector_them_793" };

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  // The owner's BSC sign-in is syncing (`pushesCounts`): the BSC chip reads nothing otherwise.
  const bscState = await t.run((ctx) =>
    ctx.db.insert("marketplaceListingStates", {
      ownerId: ME.subject,
      platform: "bsc",
      listingStartedAt: 1,
      lastUpdated: 0,
    }),
  );
  return { t, fx, me: t.withIdentity(ME), bscState };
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

type CopyCondition = "Mint" | "Near Mint" | "Excellent" | "Very Good" | "Good" | "Poor";

/** A copy line; a raw Near Mint one unless told otherwise (the drain pushes a conditioned, non-graded copy). */
const copyIn = (
  s: S,
  homeId: Id<"collectionContainers">,
  opts: { quantity?: number; condition?: CopyCondition | null; graded?: boolean } = {},
) =>
  s.t.run((ctx) =>
    ctx.db.insert("collectionCopies", {
      ownerId: ME.subject,
      cardId: s.fx.gooden1,
      variantId: s.fx.baseId,
      setId: s.fx.setId,
      homeId,
      quantity: opts.quantity ?? 1,
      ...(opts.condition === null ? {} : { condition: opts.condition ?? "Near Mint" }),
      ...(opts.graded ? { grading: { grader: "PSA" as const, grade: "9" } } : {}),
      lastUpdated: 0,
    }),
  );

const bscRecord = (
  s: S,
  extra: { lastSuccessAt?: number; status?: "idle" | "running" | "error"; problems?: Array<{
      cardId?: Id<"cardChecklist">;
      platformCardId?: string;
      reason: "rejected" | "noPrice" | "notOnSheet" | "graded" | "noCondition" | "sharedLink";
      detail?: string;
    }>; problemsTotal?: number } = {},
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

  test("eBay: a live link is listed, an ended one is off, a pending row is queued", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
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

  test("eBay: a draft left by a refused publish (no pending row) is off; with a pending row it is queued", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await ebayLink(s, "draft");
    expect((await read(s, s.fx.gooden1)).ebay).toBe("off");
    await outbox(s, "ebay");
    expect((await read(s, s.fx.gooden1)).ebay).toBe("queued");
  });

  test("eBay: one live condition bucket makes the card listed, whatever the others are", async () => {
    const s = await setup();
    await ebayLink(s, "ended", { conditionCode: "NM" });
    await ebayLink(s, "live", { conditionCode: "EX" });
    expect((await read(s, s.fx.gooden1)).ebay).toBe("listed");
  });

  test("MySlabs: only live is listed; posting, pending (also set for a sold slab), ended and sold are off", async () => {
    const s = await setup();
    const link = await myslabsLink(s, "posting");
    expect((await read(s, s.fx.gooden1)).myslabs).toBe("off");
    for (const status of ["pending", "ended", "sold"] as const) {
      await s.t.run((ctx) => ctx.db.patch(link, { status }));
      expect((await read(s, s.fx.gooden1)).myslabs).toBe("off");
    }
    await s.t.run((ctx) => ctx.db.patch(link, { status: "live" }));
    expect((await read(s, s.fx.gooden1)).myslabs).toBe("listed");
  });

  test("MySlabs: a pending row with nothing live is queued; with a live slab it stays listed", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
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

  test("BSC (W1): a duplicate_sheet_row, stored with only the card's own BSC ref and no card id, is off", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    const ref = (await s.t.run((ctx) => ctx.db.get(s.fx.gooden1)))!.platformData!.bsc!.ref!;
    const record = await bscRecord(s, { problems: [{ platformCardId: "someone-elses-ref", reason: "rejected" }], problemsTotal: 1 });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
    await s.t.run((ctx) =>
      ctx.db.patch(record, {
        problems: [{ platformCardId: ref, reason: "rejected", detail: DUPLICATE_SHEET_ROW_DETAIL }],
      }),
    );
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
  });

  test("BSC (D1): a rejected zero put (own ref, no card id) does not count against a pushable condition", async () => {
    const s = await setup();
    const home = await box(s);
    await copyIn(s, home, { condition: "Near Mint" });
    await copyIn(s, home, { condition: "Excellent" });
    const ref = (await s.t.run((ctx) => ctx.db.get(s.fx.gooden1)))!.platformData!.bsc!.ref!;
    await bscRecord(s, {
      problems: [
        { cardId: s.fx.gooden1, platformCardId: ref, reason: "noPrice" },
        { platformCardId: ref, reason: "rejected", detail: "NeonBinder sent 0, but the listing didn't take it." },
      ],
      problemsTotal: 2,
    });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
  });

  test("BSC: graded and condition-less copies are never pushed, so they are off alone and ignored beside a raw copy", async () => {
    const s = await setup();
    const home = await box(s);
    await bscRecord(s);
    await copyIn(s, home, { graded: true });
    await copyIn(s, home, { condition: null });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
    await outbox(s, "bsc");
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
    await copyIn(s, home, { condition: "Excellent" });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("queued");
  });

  test("BSC: a variant whose year gives no era lists nothing", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await bscRecord(s);
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
    await s.t.run((ctx) => ctx.db.patch(s.fx.yearId, { value: "unknown" }));
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
  });

  test("BSC: a problem on one condition does not blank the conditions the drain pushed", async () => {
    const s = await setup();
    const home = await box(s);
    await copyIn(s, home, { condition: "Near Mint" });
    await copyIn(s, home, { condition: "Mint" }); // folds into the same BSC condition in the modern era
    await bscRecord(s, { problems: [{ cardId: s.fx.gooden1, reason: "noPrice" }], problemsTotal: 1 });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
    await copyIn(s, home, { condition: "Excellent" });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
  });

  test("BSC: graded and no-condition problems, and a photo refresh that gave up, leave the pushed stock listed", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    const gaveUp = "NeonBinder couldn't send this card's new photo after several tries. Edit or replace the photo to try again.";
    await bscRecord(s, {
      problems: [
        { cardId: s.fx.gooden1, reason: "graded" },
        { cardId: s.fx.gooden1, reason: "noCondition" },
        { cardId: s.fx.gooden1, reason: "rejected", detail: gaveUp },
      ],
      problemsTotal: 3,
    });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
  });

  test("BSC: a shared BSC id blocks the card whole", async () => {
    const s = await setup();
    const home = await box(s);
    await copyIn(s, home, { condition: "Near Mint" });
    await copyIn(s, home, { condition: "Excellent" });
    await bscRecord(s, { problems: [{ cardId: s.fx.gooden1, reason: "sharedLink" }], problemsTotal: 1 });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
  });

  test("BSC: a problem list cut short of its true total cannot confirm an unnamed card: off", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await bscRecord(s, { problems: [{ cardId: s.fx.strawberry2, reason: "rejected" }], problemsTotal: 300 });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
  });

  test("BSC: an owner whose BSC sign-in is not syncing reads off, with a clean record or a pending row", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await bscRecord(s);
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
    // Each way the state row stops pushing counts (`pushesCounts`).
    const notSyncing = [
      { listingStartedAt: undefined },
      { testListingOff: true },
      { dormant: "noCredentials" as const },
      { dormant: "sellerConflict" as const },
    ];
    for (const patch of notSyncing) {
      await s.t.run((ctx) =>
        ctx.db.replace(s.bscState, {
          ownerId: ME.subject,
          platform: "bsc",
          listingStartedAt: 1,
          lastUpdated: 0,
          ...patch,
        }),
      );
      expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
      await outbox(s, "bsc");
      expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
      await s.t.run(async (ctx) => {
        for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
      });
    }
    // Syncing again (the sign-in saved): the record that was left behind reads listed again.
    await s.t.run((ctx) =>
      ctx.db.replace(s.bscState, { ownerId: ME.subject, platform: "bsc", listingStartedAt: 2, lastUpdated: 0 }),
    );
    expect((await read(s, s.fx.gooden1)).bsc).toBe("listed");
  });

  test("BSC: an owner with no BSC state row at all reads off", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await bscRecord(s);
    await s.t.run((ctx) => ctx.db.delete(s.bscState));
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
  });

  test("BSC: another owner's syncing state row does not make mine sync", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await bscRecord(s);
    await s.t.run(async (ctx) => {
      await ctx.db.delete(s.bscState);
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: THEM.subject,
        platform: "bsc",
        listingStartedAt: 1,
        lastUpdated: 0,
      });
    });
    expect((await read(s, s.fx.gooden1)).bsc).toBe("off");
  });

  test("eBay and MySlabs: a live link stays listed, and a pending row stays queued, while that site's syncing is off", async () => {
    const s = await setup();
    await copyIn(s, await box(s));
    await s.t.run(async (ctx) => {
      for (const platform of ["ebay", "myslabs"] as const) {
        await ctx.db.insert("marketplaceListingStates", {
          ownerId: ME.subject,
          platform,
          testListingOff: true,
          lastUpdated: 0,
        });
      }
    });
    const eLink = await ebayLink(s, "live");
    const mLink = await myslabsLink(s, "live");
    expect(await read(s, s.fx.gooden1)).toEqual({ bsc: "off", ebay: "listed", myslabs: "listed" });
    await s.t.run(async (ctx) => {
      await ctx.db.patch(eLink, { status: "ended" });
      await ctx.db.patch(mLink, { status: "ended" });
    });
    await outbox(s, "ebay");
    await outbox(s, "myslabs");
    expect(await read(s, s.fx.gooden1)).toEqual({ bsc: "off", ebay: "queued", myslabs: "queued" });
  });

  describe("NEO-982: a pending row with no copy left to list reads off on eBay and MySlabs", () => {
    /** As "I took it down" leaves a card: the link ended, the card queued for the next Sync. */
    async function takenDown() {
      const s = await setup();
      await ebayLink(s, "ended");
      await myslabsLink(s, "ended");
      await outbox(s, "ebay");
      await outbox(s, "myslabs");
      return s;
    }
    const sites = async (s: S) => {
      const { ebay, myslabs } = await read(s, s.fx.gooden1);
      return { ebay, myslabs };
    };
    const OFF = { ebay: "off", myslabs: "off" };
    const QUEUED = { ebay: "queued", myslabs: "queued" };

    test("no copies at all", async () => {
      const s = await takenDown();
      expect(await sites(s)).toEqual(OFF);
    });

    test("copies only in a binder, in an in-person box, or counted 0", async () => {
      const s = await takenDown();
      await copyIn(
        s,
        await s.t.run((ctx) =>
          ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Binder", lastUpdated: 0 }),
        ),
      );
      await copyIn(s, await box(s, false));
      await copyIn(s, await box(s), { quantity: 0 });
      expect(await sites(s)).toEqual(OFF);
    });

    test("a copy waiting in a listed box is queued on both, price and photo or not", async () => {
      const s = await takenDown();
      await copyIn(s, await box(s));
      expect(await sites(s)).toEqual(QUEUED);
    });

    test("a graded copy waits for MySlabs only: eBay lists no graded copy", async () => {
      const s = await takenDown();
      await copyIn(s, await box(s), { graded: true });
      expect(await sites(s)).toEqual({ ebay: "off", myslabs: "queued" });
    });

    test("a raw copy with no condition is listed by neither", async () => {
      const s = await takenDown();
      await copyIn(s, await box(s), { condition: null });
      expect(await sites(s)).toEqual(OFF);
    });

    test("more lines than are read: NB cannot say there is none, so it stays queued", async () => {
      const s = await takenDown();
      const inPerson = await box(s, false);
      for (let i = 0; i < 40; i += 1) await copyIn(s, inPerson);
      expect(await sites(s)).toEqual(QUEUED);
    });

    test("a listing still up says listed with nothing left to list", async () => {
      const s = await takenDown();
      await ebayLink(s, "live", { conditionCode: "EX" });
      await myslabsLink(s, "live", { listingKey: "R-B" });
      expect(await sites(s)).toEqual({ ebay: "listed", myslabs: "listed" });
    });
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

describe("cardListedOn.titleFacts (NEO-979)", () => {
  test("carries the card's title, print run and sport, and null once the card is deleted", async () => {
    const s = await setup();
    const facts = () => s.me.query(api.cardListedOn.titleFacts, { cardId: s.fx.gooden1 });
    await s.t.run((ctx) => ctx.db.patch(s.fx.gooden1, { printRun: 1 }));
    expect(await facts()).toEqual({ listingTitle: "2024 Topps Chrome #1 Doc Gooden Mets", printRun: 1, sport: "Baseball" });
    await s.t.run((ctx) => ctx.db.patch(s.fx.gooden1, { printRun: undefined }));
    expect(await facts()).not.toHaveProperty("printRun");
    await s.t.run((ctx) => ctx.db.delete(s.fx.gooden1));
    expect(await facts()).toBeNull();
  });
});

describe("cardListedOn.sharedTitleCopy (NEO-979)", () => {
  type Problem = {
    cardId?: Id<"cardChecklist">;
    copyId?: Id<"collectionCopies">;
    reason: "sharedTitle" | "noPrice" | "noPhoto";
    detail?: string;
  };
  const record = (s: S, platform: "ebay" | "myslabs", problems: Problem[]) =>
    s.t.run((ctx) =>
      ctx.db.insert("marketplaceListingSyncs", {
        ownerId: ME.subject,
        variantId: s.fx.baseId,
        platform,
        status: "idle",
        problems,
        conditionsPushed: [],
        lastUpdated: 0,
      }),
    );
  const held = (s: S, platform: "ebay" | "myslabs", cardId = s.fx.gooden1) =>
    s.me.query(api.cardListedOn.sharedTitleCopy, { cardId, platform });

  test("names this card's held copy, past its other holds and other cards', for the platform asked", async () => {
    const s = await setup();
    const home = await box(s);
    const [a, b, c] = [await copyIn(s, home), await copyIn(s, home), await copyIn(s, home)];
    await record(s, "ebay", [
      { cardId: s.fx.gooden1, copyId: a, reason: "noPrice" },
      { cardId: s.fx.strawberry10, copyId: b, reason: "sharedTitle" },
      { cardId: s.fx.gooden1, reason: "sharedTitle" },
      { cardId: s.fx.gooden1, copyId: c, reason: "sharedTitle" },
    ]);
    expect(await held(s, "ebay")).toBe(c);
    expect(await held(s, "myslabs")).toBeNull();
  });

  test("NEO-973: names the copy held for the reason asked, a photo or a price as well as a title", async () => {
    const s = await setup();
    const home = await box(s);
    const [a, b, c] = [await copyIn(s, home), await copyIn(s, home), await copyIn(s, home)];
    await record(s, "ebay", [
      { cardId: s.fx.strawberry10, copyId: a, reason: "noPhoto" },
      { cardId: s.fx.gooden1, reason: "noPhoto" },
      { cardId: s.fx.gooden1, copyId: a, reason: "sharedTitle" },
      { cardId: s.fx.gooden1, copyId: b, reason: "noPhoto" },
      { cardId: s.fx.gooden1, copyId: c, reason: "noPrice" },
    ]);
    const asked = (reason?: "sharedTitle" | "noPhoto" | "noPrice") =>
      s.me.query(api.cardListedOn.sharedTitleCopy, { cardId: s.fx.gooden1, platform: "ebay", ...(reason ? { reason } : {}) });
    expect(await asked("noPhoto")).toBe(b);
    expect(await asked("noPrice")).toBe(c);
    expect(await asked("sharedTitle")).toBe(a);
    // A client that asks no reason is asking for the title, as before.
    expect(await asked()).toBe(a);
  });

  test("skips a line holding two copies, which needs splitting, not words", async () => {
    const s = await setup();
    const home = await box(s);
    const [pair, words] = [await copyIn(s, home), await copyIn(s, home)];
    await record(s, "ebay", [
      { cardId: s.fx.gooden1, copyId: pair, reason: "sharedTitle", detail: "stackedOneOfOne" },
      { cardId: s.fx.gooden1, copyId: words, reason: "sharedTitle" },
    ]);
    await record(s, "myslabs", [{ cardId: s.fx.gooden1, copyId: pair, reason: "sharedTitle", detail: "stackedNumbered" }]);
    expect(await held(s, "ebay")).toBe(words);
    expect(await held(s, "myslabs")).toBeNull();
  });

  test("is null when the record holds nothing for its title, and for a deleted card", async () => {
    const s = await setup();
    const copy = await copyIn(s, await box(s));
    await record(s, "myslabs", [{ cardId: s.fx.gooden1, copyId: copy, reason: "noPrice" }]);
    expect(await held(s, "myslabs")).toBeNull();
    await s.t.run((ctx) => ctx.db.delete(s.fx.gooden1));
    expect(await held(s, "myslabs")).toBeNull();
  });
});
