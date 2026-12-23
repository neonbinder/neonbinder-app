/**
 * NEO-939 — reference scans (`matchReferences.ts`, `matchReferenceReads.ts`,
 * `matchReferenceActions.ts`): one row per photographed copy, kept in step with
 * it through every write that can change it; the tier each saved pair earns;
 * what a reader refuses; the admin's list and stop; and the armed backfill.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema, { MATCH_REFERENCE_TIER } from "./schema";
import { applyCopyChanges, changeOf, counted } from "./collection";
import { commitEditedPhoto, reserveEditPhoto, undoEditedPhoto } from "./copyPhotos";
import { moveOntoCatalogCard } from "./collectionRequests";
import { moveCards } from "./setShapeMove";
import {
  BACKFILL_CONFIRM_TOKEN,
  BACKFILL_ENV_FLAG,
  MOVED_REFERENCES_INLINE,
  referenceTier,
} from "./matchReferences";
import { readCheckReferences } from "./matchReferenceActions";
import { buildListingSku } from "./lib/listingSku";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import type { Doc, Id } from "./_generated/dataModel";

const BORDER = [50, 0, 0, 50, 0, 0, 50, 0, 0, 50, 0, 0];
const measured = vi.hoisted(() => ({ calls: [] as number[] }));

vi.mock("./adapters/preprocess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adapters/preprocess")>()),
  callBorderValues: async (_ctx: unknown, args: { image: Uint8Array }) => {
    measured.calls.push(args.image.byteLength);
    return { ok: true as const, value: [50, 0, 0, 50, 0, 0, 50, 0, 0, 50, 0, 0] };
  },
}));

vi.mock("./lib/r2", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/r2")>()),
  getObjectBytes: async () => ({ kind: "ok" as const, bytes: new ArrayBuffer(3) }),
  deleteObject: async () => {},
}));

/** convex-test ids carry no Convex checksum (`listingSales.test.ts`). */
vi.mock("./lib/listingSku", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/listingSku")>();
  return {
    ...actual,
    buildListingSku: (p: { cardId: string; boxId: string }) => `NB1-${p.cardId}-NM-${p.boxId}`,
    parseListingSku: (sku: string | null | undefined) => {
      const m = typeof sku === "string" ? /^NB1-([0-9A-Za-z]+)-NM-([0-9A-Za-z]+)$/.exec(sku) : null;
      return m ? { cardId: m[1], bscCondition: "near_mint" as const, boxId: m[2] } : null;
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "user_refownerme0001", email: "me@example.test", name: "Ref Owner" };
const ADMIN = { subject: "user_refadmin00001", role: "admin" };
const T = MATCH_REFERENCE_TIER;

beforeEach(() => {
  vi.useFakeTimers();
  measured.calls.length = 0;
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  vi.stubEnv("R2_ENDPOINT", "https://acct.r2.cloudflarestorage.com");
  vi.stubEnv("R2_BUCKET", "photos");
  vi.stubEnv("R2_ACCESS_KEY_ID", "AKIDEXAMPLE");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
});

const open: Array<ReturnType<typeof convexTest>> = [];
afterEach(async () => {
  for (const t of open.splice(0)) await cancelScheduled(t as never);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function setup() {
  const t = convexTest(schema, modules);
  open.push(t);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject);
  const me = t.withIdentity(ME);
  const admin = t.withIdentity(ADMIN);
  const { mainId } = await me.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
  return { t, fx, me, admin, box, mainId: mainId as Id<"collectionContainers"> };
}
type S = Awaited<ReturnType<typeof setup>>;

const add = async (s: S, cardId: Id<"cardChecklist">, details: Record<string, unknown> = {}) =>
  (await s.me.mutation(api.collection.addLineItem, { cardId, details: { quantity: 1, ...details } as never }))
    .copyId;

type Scan = { jobId: string; entryIndex: number };

/** Put a photo on a side the way the app does: reserve, then commit. */
async function photo(s: S, copyId: Id<"collectionCopies">, side: "front" | "back" = "front", scan?: Scan) {
  const { photoId } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
    ownerId: ME.subject,
    copyId,
    side,
    contentType: "image/jpeg",
    imageBytes: 100,
    thumbBytes: 10,
    ...(scan ? { source: "intake" as const, scan } : {}),
  });
  await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
  return photoId;
}

type PairFields = Partial<
  Pick<Doc<"intakeMatches">, "byUser" | "versionBand" | "decidedBy" | "cardId">
> & { border?: number[] };

let pairs = 0;
/** A saved intake pair naming `copyId`, as the intake save leaves it. Returns the front's scan. */
async function savedPair(
  s: S,
  copyId: Id<"collectionCopies">,
  cardId: Id<"cardChecklist">,
  fields: PairFields = {},
): Promise<Scan> {
  const n = ++pairs;
  const jobId = `job-${n}`;
  await s.t.run(async (ctx) => {
    const runId = await ctx.db.insert("intakeRuns", {
      userId: ME.subject,
      jobId,
      homeId: s.mainId,
      createdAt: 0,
      lastActivityAt: 0,
    });
    const pairId = await ctx.db.insert("placeholderPairs", {
      jobId,
      userId: ME.subject,
      frontIndex: 0,
      backIndex: 1,
      confidence: "exact",
      mechanism: "adjacency",
      score: 1,
    });
    const { border, ...rest } = fields;
    const matchId = await ctx.db.insert("intakeMatches", {
      runId,
      userId: ME.subject,
      pairId,
      frontIndex: 0,
      backIndex: 1,
      readKey: "k",
      cardId,
      confidence: 100,
      band: "matched",
      reason: "numberAndPlayer",
      candidates: [],
      variations: [],
      savedCopyId: copyId,
      savedAt: 1,
      savedQuantity: 1,
      ...rest,
    });
    if (border) await ctx.db.insert("intakePairChecks", { matchId, border });
  });
  return { jobId, entryIndex: 0 };
}

const refs = (s: S) => s.t.run((ctx) => ctx.db.query("matchReferences").collect());
const refOf = async (s: S, copyId: Id<"collectionCopies">) =>
  (await refs(s)).find((r) => r.copyId === copyId) ?? null;
const scheduled = async (s: S, name: string) =>
  (await s.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
    f.name.includes(name),
  );
const forCheck = (s: S, checklistIds: Id<"selectorOptions">[], excludeCardIds: Id<"cardChecklist">[] = []) =>
  s.t.query(internal.matchReferenceReads.referencesForCheck, { checklistIds, excludeCardIds });

describe("the tier a stored pair earns", () => {
  const card = "card-a" as Id<"cardChecklist">;
  const other = "card-b" as Id<"cardChecklist">;
  const scanned = { scan: { jobId: "j", entryIndex: 0 } };
  const wide = (versionBand: "matched" | "likelyBase" | "checkThis", decidedBy?: Doc<"intakeMatches">["decidedBy"]) => ({
    cardId: card,
    versionBand,
    decidedBy,
  });

  test.each([
    ["no pair, a hand upload", null, {}, T.collector],
    ["no pair, a scan", null, scanned, null],
    ["another card than the pair's", { cardId: other, versionBand: "likelyBase" as const }, scanned, T.collector],
    ["picked by the collector", { ...wide("likelyBase"), byUser: true }, scanned, T.collector],
    ["a run on one checklist", { cardId: card }, scanned, T.singleChecklist],
    ["Likely Base, kept", wide("likelyBase", "haiku"), scanned, null],
    ["Check this, not picked", wide("checkThis", "sonnet"), scanned, null],
    ["Matched by the serial", wide("matched", "serial"), scanned, T.printed],
    ["Matched by the printed name", wide("matched", "printedName"), scanned, T.printed],
    ["Matched, one version", wide("matched", "single"), scanned, T.keptMatched],
    ["Matched by Haiku", wide("matched", "haiku"), scanned, T.keptMatched],
    ["Matched by Sonnet", wide("matched", "sonnet"), scanned, T.keptMatched],
  ])("%s", (_name, pair, front, tier) => {
    expect(referenceTier(pair, card, front as never)).toBe(tier);
  });
});

describe("a copy's front photo", () => {
  test("a hand upload of the front makes one reference; the back makes none", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    await photo(s, copyId, "back");
    expect(await refs(s)).toEqual([]);
    const photoId = await photo(s, copyId);
    expect(await refs(s)).toEqual([
      expect.objectContaining({
        checklistId: s.fx.baseId,
        cardId: s.fx.gooden1,
        copyId,
        photoId,
        ownerId: ME.subject,
        tier: T.collector,
      }),
    ]);
    // A Base checklist with no numbers: one measurement queued.
    expect(await scheduled(s, "computeMatchReferenceBorders")).toHaveLength(1);
  });

  test("a scan saved from one checklist takes that tier and the check's border numbers", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    const scan = await savedPair(s, copyId, s.fx.gooden1, { border: BORDER });
    await photo(s, copyId, "front", scan);
    expect(await refOf(s, copyId)).toMatchObject({ tier: T.singleChecklist, border: BORDER });
    expect(await scheduled(s, "computeMatchReferenceBorders")).toEqual([]);
  });

  test("a kept Likely Base card never becomes a reference", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    const scan = await savedPair(s, copyId, s.fx.gooden1, { versionBand: "likelyBase", decidedBy: "haiku" });
    await photo(s, copyId, "front", scan);
    expect(await refs(s)).toEqual([]);
  });

  test("replacing the front points the row at the new photo and drops the old numbers", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    const scan = await savedPair(s, copyId, s.fx.gooden1, { border: BORDER });
    await photo(s, copyId, "front", scan);
    const photoId = await photo(s, copyId);
    const row = await refOf(s, copyId);
    expect(row).toMatchObject({ photoId, tier: T.singleChecklist });
    expect(row?.border).toBeUndefined();
  });

  test("swapping and removing sides keep it in step", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    await photo(s, copyId);
    const back = await photo(s, copyId, "back");
    await s.me.mutation(api.copyPhotos.swap, { copyId });
    expect(await refOf(s, copyId)).toMatchObject({ photoId: back });
    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "front" });
    expect(await refs(s)).toEqual([]);
  });

  test("a hand edit and its Undo move the row between the two photos", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    const original = await photo(s, copyId);
    const edited = await s.t.run(async (ctx) => {
      const live = (await ctx.db.get(original))!;
      const reserved = await reserveEditPhoto(ctx, {
        ownerId: ME.subject,
        copyId,
        side: "front",
        expectToken: live.token,
        pendingEdit: { turns: 1, crop: null, version: 1, status: "rendering", requestedAt: Date.now() },
      });
      await commitEditedPhoto(ctx, {
        ownerId: ME.subject,
        photoId: reserved.photoId,
        expectToken: live.token,
        contentType: "image/jpeg",
        imageBytes: 100,
        thumbBytes: 10,
      });
      return reserved.photoId;
    });
    expect(await refOf(s, copyId)).toMatchObject({ photoId: edited });
    await s.t.run((ctx) => undoEditedPhoto(ctx, { ownerId: ME.subject, copyId, photoId: edited }));
    expect(await refOf(s, copyId)).toMatchObject({ photoId: original });
  });
});

describe("a copy removed, restored or sold away", () => {
  test("removing ends the reference; Undo brings it back at the tier its pair earned", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    const scan = await savedPair(s, copyId, s.fx.gooden1);
    await photo(s, copyId, "front", scan);
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId });
    expect(await refs(s)).toEqual([]);
    const restored = await s.me.mutation(api.collection.restoreCopy, removed);
    expect(await refOf(s, restored.copyId)).toMatchObject({ tier: T.singleChecklist });
  });

  test("Undo never turns a kept Likely Base card into a reference", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    const scan = await savedPair(s, copyId, s.fx.gooden1, { versionBand: "likelyBase" });
    await photo(s, copyId, "front", scan);
    const { removed } = await s.me.mutation(api.collection.removeCopy, { copyId });
    await s.me.mutation(api.collection.restoreCopy, removed);
    expect(await refs(s)).toEqual([]);
  });

  test("a sale that takes the line ends the reference", async () => {
    const s = await setup();
    await s.t.run((ctx) =>
      ctx.db.insert("marketplaceListingStates", {
        ownerId: ME.subject,
        platform: "bsc",
        listingStartedAt: 1,
        lastUpdated: 1,
      }),
    );
    const copyId = await add(s, s.fx.gooden1, { homeId: s.box, condition: "Near Mint" });
    await photo(s, copyId);
    expect(await refs(s)).toHaveLength(1);
    const r = await s.t.mutation(internal.listingSales.recordOrder, {
      ownerId: ME.subject,
      platform: "bsc",
      order: {
        orderId: "order-1",
        orderNo: "NO-1",
        orderDate: Date.now() + 1000,
        status: "READY_TO_SHIP",
        totals: { subtotalCents: 50 },
        items: [
          {
            platformCardId: "bsc-ref-1",
            condition: "near_mint",
            quantity: 1,
            priceCents: 25,
            sellerSku: buildListingSku({ cardId: s.fx.gooden1, bscCondition: "near_mint", boxId: s.box }),
            graded: false,
          },
        ],
      },
    });
    await s.t.mutation(internal.listingSales.applySaleItems, {
      ownerId: ME.subject,
      saleId: r.saleId!,
      indexes: r.toApply,
    });
    expect(await s.t.run((ctx) => ctx.db.get(copyId))).toBeNull();
    expect(await refs(s)).toEqual([]);
  });

  test("a private card filed onto a catalog card starts a reference", async () => {
    const s = await setup();
    const { privateCardId } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      cardNumber: "77",
      player: "Dwight Gooden",
    });
    const copyId = await add(s, privateCardId as never);
    await photo(s, copyId);
    expect(await refs(s)).toEqual([]);
    await s.t.run((ctx) => moveOntoCatalogCard(ctx, ME.subject, privateCardId, s.fx.gooden1));
    expect(await refOf(s, copyId)).toMatchObject({ cardId: s.fx.gooden1, tier: T.collector });
  });

  test("a line that leaves through applyCopyChanges is followed; one without photos costs nothing", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    await photo(s, copyId);
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.get(copyId))!;
      expect(changeOf(row, counted(row), null).photographedCopyId).toBe(copyId);
      expect("photographedCopyId" in changeOf({ ...row, hasPhotos: undefined }, counted(row), null)).toBe(false);
      await ctx.db.delete(copyId);
      await applyCopyChanges(ctx, ME.subject, [changeOf(row, counted(row), null)]);
    });
    expect(await refs(s)).toEqual([]);
  });
});

describe("Change version", () => {
  test("a copy with no intake pair and no stored border moves to the new version at the collector tier", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gold1);
    await photo(s, copyId);
    const before = (await refOf(s, copyId))!;
    expect(await scheduled(s, "computeMatchReferenceBorders")).toEqual([]);
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gooden1 });
    const after = (await refOf(s, copyId))!;
    expect(after).toMatchObject({ checklistId: s.fx.baseId, cardId: s.fx.gooden1, tier: T.collector });
    expect(after._id).not.toBe(before._id);
    expect(await refs(s)).toHaveLength(1);
    // Now on the Base, its numbers are measured.
    await s.t.action(internal.matchReferenceActions.computeMatchReferenceBorders, { copyIds: [copyId] });
    expect((await refOf(s, copyId))?.border).toEqual(BORDER);
    expect(measured.calls).toEqual([3]);
  });

  test("a kept Likely Base card becomes a reference for the version the collector picked, and stays one", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    const scan = await savedPair(s, copyId, s.fx.gooden1, { versionBand: "likelyBase" });
    await photo(s, copyId, "front", scan);
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gold1 });
    expect(await refOf(s, copyId)).toMatchObject({ checklistId: s.fx.goldId, tier: T.collector });
    // Back again: the collector's word, not the pair's old band.
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gooden1 });
    expect(await refOf(s, copyId)).toMatchObject({ checklistId: s.fx.baseId, tier: T.collector });
  });

  test("records the version-changed event", async () => {
    const s = await setup();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const copyId = await add(s, s.fx.gold1);
    await s.me.mutation(api.copyVersion.changeVersion, { copyId, cardId: s.fx.gooden1 });
    expect(log.mock.calls.some(([line]) => String(line).includes("copy_version_changed"))).toBe(true);
    log.mockRestore();
  });
});

describe("a card moved to another row", () => {
  test("the reference follows its copy, and a Base destination asks for numbers", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gold1);
    await photo(s, copyId);
    await s.t.run(async (ctx) => {
      const card = (await ctx.db.get(s.fx.gold1))!;
      await moveCards(ctx, s.fx.baseId, [{ card, slotMap: {} }], Date.now());
    });
    expect(await refOf(s, copyId)).toMatchObject({ checklistId: s.fx.baseId, tier: T.collector });
    expect(await scheduled(s, "computeMatchReferenceBorders")).toHaveLength(1);
  });

  test("copies left for the deferred chain are followed by it", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gold1);
    await photo(s, copyId);
    // As the move leaves it: the card moved, the copy not yet re-pointed.
    await s.t.run((ctx) => ctx.db.patch(s.fx.gold1, { selectorOptionId: s.fx.baseId }));
    expect(await forCheck(s, [s.fx.goldId])).toEqual([]);
    await s.t.mutation(internal.setShapeMove.repointMovedCardCopies, {
      cardIds: [s.fx.gold1],
      index: 0,
      cursor: null,
    });
    expect(await refOf(s, copyId)).toMatchObject({ checklistId: s.fx.baseId });
  });

  test("a big move hands the references to a scheduled page", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gold1);
    await photo(s, copyId);
    await s.t.run((ctx) => ctx.db.patch(copyId, { variantId: s.fx.baseId }));
    await s.t.mutation(internal.matchReferences.followMatchReferenceMoves, {
      copyIds: Array.from({ length: MOVED_REFERENCES_INLINE + 1 }, () => copyId),
      index: 0,
    });
    expect(await refOf(s, copyId)).toMatchObject({ checklistId: s.fx.baseId });
  });
});

describe("what a reader refuses", () => {
  /** Two Base cards with a reference each; `gooden1` is the collector's tier, `strawberry2` a single-checklist scan. */
  async function twoRefs() {
    const s = await setup();
    const first = await add(s, s.fx.gooden1);
    await photo(s, first);
    const second = await add(s, s.fx.strawberry2);
    const scan = await savedPair(s, second, s.fx.strawberry2);
    await photo(s, second, "front", scan);
    const keyOf = async (copyId: Id<"collectionCopies">) => {
      const row = (await refOf(s, copyId))!;
      const front = (await s.t.run((ctx) => ctx.db.get(row.photoId)))!;
      return `copy-photos/${front.token}/image.jpg`;
    };
    return { s, first, second, keys: [await keyOf(first), await keyOf(second)] };
  }

  test("the highest tier wins, and the card being checked is skipped", async () => {
    const { s, keys } = await twoRefs();
    expect(await forCheck(s, [s.fx.baseId, s.fx.goldId])).toEqual([
      { checklistId: s.fx.baseId, key: keys[0], contentType: "image/jpeg" },
    ]);
    expect(await forCheck(s, [s.fx.baseId], [s.fx.gooden1])).toEqual([
      { checklistId: s.fx.baseId, key: keys[1], contentType: "image/jpeg" },
    ]);
    expect(await forCheck(s, [s.fx.baseId], [s.fx.gooden1, s.fx.strawberry2])).toEqual([]);
  });

  test.each([
    ["the copy gone", async (s: S, id: Id<"collectionCopies">) => s.t.run((ctx) => ctx.db.delete(id))],
    [
      "the copy on another card",
      async (s: S, id: Id<"collectionCopies">) => s.t.run((ctx) => ctx.db.patch(id, { cardId: s.fx.gold1 })),
    ],
    [
      "the copy on another version",
      async (s: S, id: Id<"collectionCopies">) => s.t.run((ctx) => ctx.db.patch(id, { variantId: s.fx.goldId })),
    ],
    [
      "the card moved",
      async (s: S) => s.t.run((ctx) => ctx.db.patch(s.fx.gooden1, { selectorOptionId: s.fx.goldId })),
    ],
    [
      "the photo replaced",
      async (s: S, id: Id<"collectionCopies">) =>
        s.t.run(async (ctx) => {
          const row = (await ctx.db.query("matchReferences").collect()).find((r) => r.copyId === id)!;
          await ctx.db.patch(row.photoId, { status: "replaced" });
        }),
    ],
    [
      "the photo now the back",
      async (s: S, id: Id<"collectionCopies">) =>
        s.t.run(async (ctx) => {
          const row = (await ctx.db.query("matchReferences").collect()).find((r) => r.copyId === id)!;
          await ctx.db.patch(row.photoId, { side: "back" });
        }),
    ],
  ])("a row with %s, even before it is cleaned up", async (_name, breakIt) => {
    const { s, first, keys } = await twoRefs();
    await breakIt(s, first);
    expect((await forCheck(s, [s.fx.baseId])).map((r) => r.key)).toEqual([keys[1]]);
  });

  test("the checks get bytes, never a key or an owner", async () => {
    const { s } = await twoRefs();
    const ctx = { runQuery: (ref: never, args: never) => s.t.query(ref, args) };
    const got = await readCheckReferences(ctx as never, { checklistIds: [s.fx.baseId], excludeCardIds: [] });
    expect(got).toEqual([{ checklistId: s.fx.baseId, image: new Uint8Array(3), contentType: "image/jpeg" }]);
  });

  test("Base border numbers: measured scans of other cards only", async () => {
    const { s, first } = await twoRefs();
    await s.t.action(internal.matchReferenceActions.computeMatchReferenceBorders, { copyIds: [first] });
    const borders = (excludeCardIds: Id<"cardChecklist">[]) =>
      s.t.query(internal.matchReferenceReads.baseBorders, { setId: s.fx.setId, excludeCardIds });
    expect(await borders([])).toEqual([BORDER]);
    expect(await borders([s.fx.gooden1])).toEqual([]);
  });

  test("a border measured for a photo since replaced is not kept", async () => {
    const s = await setup();
    const copyId = await add(s, s.fx.gooden1);
    const old = await photo(s, copyId);
    await photo(s, copyId);
    expect(
      await s.t.mutation(internal.matchReferences.saveBorder, { copyId, photoId: old, border: BORDER }),
    ).toBe(false);
    expect((await refOf(s, copyId))?.border).toBeUndefined();
  });

  test("a stopped checklist gives nothing until it is resumed", async () => {
    const { s, first } = await twoRefs();
    await s.t.action(internal.matchReferenceActions.computeMatchReferenceBorders, { copyIds: [first] });
    const borders = () =>
      s.t.query(internal.matchReferenceReads.baseBorders, { setId: s.fx.setId, excludeCardIds: [] });
    await s.admin.mutation(api.matchReferences.stopChecklistReferences, { checklistId: s.fx.baseId });
    await s.admin.mutation(api.matchReferences.stopChecklistReferences, { checklistId: s.fx.baseId });
    expect(await s.t.run((ctx) => ctx.db.query("matchReferenceStops").collect())).toHaveLength(1);
    expect(await forCheck(s, [s.fx.baseId])).toEqual([]);
    expect(await borders()).toEqual([]);
    expect(
      await s.admin.query(api.matchReferences.checklistReferenceSummary, { checklistId: s.fx.baseId }),
    ).toMatchObject({ total: 2, stoppedAt: expect.any(Number) });
    await s.admin.mutation(api.matchReferences.resumeChecklistReferences, { checklistId: s.fx.baseId });
    expect(await forCheck(s, [s.fx.baseId])).toHaveLength(1);
    expect(await borders()).toHaveLength(1);
  });
});

describe("the admin's view", () => {
  const firstPage = { numItems: 10, cursor: null };

  test("lists live references best first, with the card and no owner", async () => {
    const s = await setup();
    const scanned = await add(s, s.fx.strawberry2);
    const scan = await savedPair(s, scanned, s.fx.strawberry2);
    await photo(s, scanned, "front", scan);
    const hand = await add(s, s.fx.gooden1);
    await photo(s, hand);

    const list = await s.admin.query(api.matchReferences.listChecklistReferences, {
      checklistId: s.fx.baseId,
      paginationOpts: firstPage,
    });
    expect(list.page.map((r) => [r.card.cardNumber, r.tier])).toEqual([
      ["1", T.collector],
      ["2", T.singleChecklist],
    ]);
    expect(list.page[0].thumbUrl).toContain("/copy-photo/");
    const summary = await s.admin.query(api.matchReferences.checklistReferenceSummary, {
      checklistId: s.fx.baseId,
    });
    expect(summary).toMatchObject({
      total: 2,
      truncated: false,
      byTier: { printed: 0, collector: 1, singleChecklist: 1, keptMatched: 0 },
      stoppedAt: null,
    });
    const sent = JSON.stringify([list, summary]);
    for (const secret of [ME.subject, ME.email, ME.name, "ownerId", "copyId"]) expect(sent).not.toContain(secret);
  });

  test("a bad id is an empty page and a null summary", async () => {
    const s = await setup();
    expect(
      await s.admin.query(api.matchReferences.listChecklistReferences, {
        checklistId: "nope",
        paginationOpts: firstPage,
      }),
    ).toMatchObject({ page: [], isDone: true });
    expect(await s.admin.query(api.matchReferences.checklistReferenceSummary, { checklistId: "nope" })).toBeNull();
  });
});

describe("the backfill", () => {
  /** Three photographed copies from before the table existed, and one photo-less. */
  async function before() {
    const s = await setup();
    const hand = await add(s, s.fx.gooden1);
    await photo(s, hand, "back");
    await photo(s, hand);
    const scanned = await add(s, s.fx.strawberry2);
    const scan = await savedPair(s, scanned, s.fx.strawberry2, { border: BORDER });
    await photo(s, scanned, "front", scan);
    const held = await add(s, s.fx.gold1);
    await photo(s, held);
    await add(s, s.fx.futureStar);
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db.query("matchReferences").collect()) await ctx.db.delete(row._id);
    });
    await cancelScheduled(s.t as never);
    return { s, hand, scanned, held };
  }
  const run = (s: S, args: Record<string, unknown>) =>
    s.t.action(internal.matchReferenceActions.backfillMatchReferences, args as never);

  test("is a dry run unless armed, and refuses the token without the flag", async () => {
    const { s, held } = await before();
    const dry = await run(s, { excludeCopyIds: [held] });
    expect(dry).toMatchObject({ armed: false, complete: true, fronts: 3, excluded: 1, inserted: 2, bordersNeeded: 1 });
    expect(await run(s, { confirm: BACKFILL_CONFIRM_TOKEN })).toMatchObject({ armed: false });
    expect(await refs(s)).toEqual([]);
    expect(measured.calls).toEqual([]);
  });

  test("armed, it resumes page by page, leaves the excluded copy alone and measures Base scans", async () => {
    const { s, hand, scanned, held } = await before();
    vi.stubEnv(BACKFILL_ENV_FLAG, "1");
    const done = await run(s, { confirm: BACKFILL_CONFIRM_TOKEN, pageSize: 1, excludeCopyIds: [held] });
    expect(done).toMatchObject({
      armed: true,
      complete: true,
      excluded: 1,
      inserted: 2,
      bordersComputed: 1,
      bordersFailed: 0,
    });
    // Oldest photo first.
    expect((await refs(s)).map((r) => [r.copyId, r.tier])).toEqual([
      [hand, T.collector],
      [scanned, T.singleChecklist],
    ]);
    expect((await refOf(s, hand))?.border).toEqual(BORDER);
    expect(await run(s, { confirm: BACKFILL_CONFIRM_TOKEN, excludeCopyIds: [held] })).toMatchObject({
      inserted: 0,
      unchanged: 2,
      bordersNeeded: 0,
    });
  });

  test("a resume cursor picks up where a call stopped", async () => {
    const { s } = await before();
    const first = await s.t.mutation(internal.matchReferences.backfillMatchReferencesPage, {
      cursor: null,
      apply: false,
      pageSize: 2,
      excludeCopyIds: [],
    });
    expect(first.isDone).toBe(false);
    const rest = await run(s, { cursor: first.continueCursor });
    expect(first.fronts + rest.fronts).toBe(3);
  });

  test("verify counts what is missing and what is dead, and writes nothing", async () => {
    const { s, hand, held } = await before();
    const verify = () => s.t.action(internal.matchReferences.verifyMatchReferences, { excludeCopyIds: [held] });
    expect((await verify()).state.counts).toMatchObject({ missing: 2, dead: 0 });
    expect(await refs(s)).toEqual([]);
    vi.stubEnv(BACKFILL_ENV_FLAG, "1");
    await run(s, { confirm: BACKFILL_CONFIRM_TOKEN, excludeCopyIds: [held] });
    expect((await verify()).state.counts).toEqual({
      missing: 0,
      stale: 0,
      ineligible: 0,
      dead: 0,
      missingBorder: 0,
      excludedWithReference: 0,
    });
    await s.t.run((ctx) => ctx.db.delete(hand));
    expect((await verify()).state).toMatchObject({ counts: { dead: 1 }, samples: [{ kind: "dead", copyId: hand }] });
  });
});

describe("who may ask", () => {
  test.each([
    ["anonymous", null, /Not authenticated/],
    ["a signed-in collector", ME, /Admin access required/],
  ])("%s is refused by all four admin functions", async (_name, identity, message) => {
    const s = await setup();
    const caller = identity ? s.t.withIdentity(identity) : s.t;
    const checklistId = s.fx.baseId;
    await expect(
      caller.query(api.matchReferences.listChecklistReferences, {
        checklistId,
        paginationOpts: { numItems: 1, cursor: null },
      }),
    ).rejects.toThrow(message);
    await expect(caller.query(api.matchReferences.checklistReferenceSummary, { checklistId })).rejects.toThrow(message);
    await expect(caller.mutation(api.matchReferences.stopChecklistReferences, { checklistId })).rejects.toThrow(message);
    await expect(caller.mutation(api.matchReferences.resumeChecklistReferences, { checklistId })).rejects.toThrow(message);
    expect(await s.t.run((ctx) => ctx.db.query("matchReferenceStops").collect())).toEqual([]);
  });
});
