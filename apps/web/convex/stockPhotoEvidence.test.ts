/**
 * NEO-976 — what a stock photo made from a collector's photo says about its
 * version (`convex/stockPhotoEvidence.ts`), and what that decides: the order
 * the version check tries photos in, and which photos give a Base its border
 * numbers. The tiers are production's (NEO-939), pinned as they were there.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { commitEditedPhoto, reserveEditPhoto } from "./copyPhotos";
import { intakeCheckPool } from "./intakeCheckPool";
import { MATCH_REFERENCE_TIER as T, STOCK_REFERENCE_RANK as RANK } from "./schema";
import { referenceTier } from "./stockPhotoEvidence";
import {
  ME,
  consent,
  copyOf,
  landPhoto,
  savedPair,
  sharingWorld,
  startRun,
  type World,
} from "./stockPhotoSharing.test-helpers";

const BORDER = [50, 0, 0, 50, 0, 0, 50, 0, 0, 50, 0, 0];
const ADMIN = { subject: "user_stockAdmin001", role: "admin" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  queuedCards = [];
  ran.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Verdict = Partial<Pick<Doc<"intakeMatches">, "byUser" | "versionBand" | "decidedBy" | "cardId">>;
type Check = { border?: number[]; versions?: Id<"cardChecklist">[] };
type Photo = Id<"collectionCopyPhotos">;
type Stock = Id<"catalogCardPhotos">;

async function world() {
  const w = await sharingWorld();
  vi.mocked(intakeCheckPool.enqueueAction).mockImplementation((async (_ctx: unknown, _fn: unknown, args: unknown) => {
    queuedCards.push(...(args as { cardIds: Id<"cardChecklist">[] }).cardIds);
    return "work";
  }) as never);
  await consent(w, true);
  return { ...w, runId: await startRun(w), admin: w.t.withIdentity(ADMIN) };
}
type W = Awaited<ReturnType<typeof world>>;

/** A saved pair of `cardId` with its own scan on each side of its copy. */
async function scanned(w: W, cardId: Id<"cardChecklist">, verdict: Verdict = {}, check?: Check) {
  const { matchId, copyId } = await savedPair(w, w.runId, cardId);
  await w.t.run(async (ctx) => {
    await ctx.db.patch(matchId, verdict);
    if (check) await ctx.db.insert("intakePairChecks", { matchId, ...check });
  });
  return { matchId, copyId, front: await landPhoto(w, copyId, "front", true), back: await landPhoto(w, copyId, "back", true) };
}

/** The stock photo made from a copy photo, by the real render's two writes. */
async function made(
  w: W,
  copyPhotoId: Photo,
  cardId: Id<"cardChecklist">,
  { goesLive = true, source = "scan" as "scan" | "handPhoto" | "ownerLoad" } = {},
): Promise<Stock> {
  const started = (await w.t.mutation(internal.catalogPhotos.beginSharedRender, { copyPhotoId, cardId, source, offeredAt: Date.now() }))!;
  await w.t.mutation(internal.catalogPhotos.commitRender, {
    photoId: started.photoId,
    contentType: "image/jpeg",
    imageBytes: 120_000,
    thumbBytes: 18_000,
    width: 750,
    height: 1000,
    goesLive,
  });
  return started.photoId;
}

const stock = async (w: World, id: Stock) => (await w.t.run((ctx) => ctx.db.get(id)))!;
const said = async (w: World, id: Stock) => {
  const { fromScan, evidence, scanBorder } = await stock(w, id);
  return { fromScan, evidence, scanBorder };
};
const refOf = async (w: World, cardId: Id<"cardChecklist">) =>
  (await w.t.run((ctx) => ctx.db.query("stockReferences").collect())).find((r) => r.cardId === cardId) ?? null;
const approve = (w: W, ...photoIds: Stock[]) => w.admin.mutation(api.catalogPhotos.approvePhotos, { photoIds });
const borders = (w: World, excludeCardIds: Id<"cardChecklist">[] = []) =>
  w.t.query(internal.matchReferenceReads.baseBorders, { setId: w.fx.setId, excludeCardIds });
/** The cards put on the pool to be measured, and the top ups already run. */
let queuedCards: Id<"cardChecklist">[] = [];
const ran = new Set<string>();

/** Run the top ups the writers have scheduled, and say what they queued. */
async function asked(w: World) {
  const due = await w.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  for (const f of due) {
    if (!f.name.includes("topUpBaseSample") || ran.has(f._id) || f.scheduledTime > Date.now()) continue;
    ran.add(f._id);
    await w.t.mutation(internal.stockReferences.topUpBaseSample, f.args[0] as never);
  }
  return queuedCards;
}

/** The order the check would try the Base's photos in, as their cards. */
async function order(w: W) {
  const cards: Id<"cardChecklist">[] = [];
  for (;;) {
    const [found] = await w.t.query(internal.matchReferenceReads.referencesForCheck, {
      checklistIds: [w.fx.baseId],
      excludeCardIds: cards,
    });
    if (!found) return cards;
    const token = found.key.split("/")[1];
    const row = await w.t.run((ctx) =>
      ctx.db
        .query("catalogCardPhotos")
        .withIndex("by_token", (q) => q.eq("token", token))
        .unique(),
    );
    cards.push(row!.cardId);
  }
}

/** One more Base card. */
const baseCard = (w: World, cardNumber: string) =>
  w.t.run(async (ctx) => {
    const { _id, _creationTime, ...fields } = (await ctx.db.get(w.fx.gooden1))!;
    return await ctx.db.insert("cardChecklist", { ...fields, cardNumber });
  });

describe("the tier a stored pair earns", () => {
  const card = "card-a" as Id<"cardChecklist">;
  const other = "card-b" as Id<"cardChecklist">;
  const ownScan = { scan: { jobId: "j", entryIndex: 0 } };
  const backScan = { scan: { jobId: "j", entryIndex: 1 } };
  const one = { cardId: card, frontIndex: 0 };
  const wide = (versionBand: "matched" | "likelyBase" | "checkThis", decidedBy?: Doc<"intakeMatches">["decidedBy"]) => ({
    ...one,
    versionBand,
    decidedBy,
  });

  // Production's own table (`matchReferences.test.ts` before NEO-976).
  test.each([
    ["no pair, a hand upload", null, {}, null],
    ["no pair, a scan", null, ownScan, null],
    ["a hand upload on a serial-proven pair", wide("matched", "serial"), {}, null],
    ["a hand upload the collector picked the version of", { ...one, byUser: true }, {}, null],
    ["the pair's back scan on the front", wide("matched", "serial"), backScan, null],
    ["another card than the pair's", { ...one, cardId: other, versionBand: "likelyBase" as const }, ownScan, T.collector],
    ["picked by the collector", { ...wide("likelyBase"), byUser: true }, ownScan, T.collector],
    ["a run on one checklist", one, ownScan, T.singleChecklist],
    ["a wide answer kept into one checklist", one, ownScan, T.keptMatched, true],
    ["Likely Base, kept", wide("likelyBase", "haiku"), ownScan, null],
    ["Check this, not picked", wide("checkThis", "sonnet"), ownScan, null],
    ["Matched by the serial", wide("matched", "serial"), ownScan, T.printed],
    ["Matched by the printed name", wide("matched", "printedName"), ownScan, T.printed],
    ["Matched, one version", wide("matched", "single"), ownScan, T.keptMatched],
    ["Matched by Haiku", wide("matched", "haiku"), ownScan, T.keptMatched],
    ["Matched by Sonnet", wide("matched", "sonnet"), ownScan, T.keptMatched],
  ])("%s", (_name, pair, front, tier, wideDecided?: boolean) => {
    expect(referenceTier(pair, card, front as never, wideDecided)).toBe(tier);
  });
});

describe("what a stock photo keeps from the photo it was made from", () => {
  test("the pair's own front scan: its tier and the border its check measured; its back, neither", async () => {
    const w = await world();
    const pair = await scanned(w, w.fx.gooden1, { versionBand: "matched", decidedBy: "serial" }, { border: BORDER });
    expect(await said(w, await made(w, pair.front, w.fx.gooden1))).toEqual({
      fromScan: true,
      evidence: T.printed,
      scanBorder: BORDER,
    });
    expect(await said(w, await made(w, pair.back, w.fx.gooden1))).toEqual({ fromScan: true });
  });

  test("a wide answer kept into one checklist is read from the pair's check", async () => {
    const w = await world();
    const pair = await scanned(w, w.fx.gooden1, {}, { versions: [w.fx.gooden1, w.fx.gold1] });
    expect((await said(w, await made(w, pair.front, w.fx.gooden1))).evidence).toBe(T.keptMatched);
  });

  test("a hand photo, and a scan saved before photos named theirs", async () => {
    const w = await world();
    const hand = await landPhoto(w, await copyOf(w, w.fx.gooden1), "front");
    expect(await said(w, await made(w, hand, w.fx.gooden1, { source: "handPhoto" }))).toEqual({});
    const pair = await scanned(w, w.fx.strawberry2, {}, { border: BORDER });
    await w.t.run((ctx) => ctx.db.patch(pair.front, { scan: undefined }));
    expect(await said(w, await made(w, pair.front, w.fx.strawberry2))).toEqual({ fromScan: true });
  });

  test("a scan turned by hand keeps its tier, not the numbers measured before the turn", async () => {
    const w = await world();
    const pair = await scanned(w, w.fx.gooden1, {}, { border: BORDER });
    const edited = await w.t.run(async (ctx) => {
      const { token } = (await ctx.db.get(pair.front))!;
      const { photoId } = await reserveEditPhoto(ctx, {
        ownerId: ME.subject,
        copyId: pair.copyId,
        side: "front",
        expectToken: token,
        pendingEdit: { turns: 1, crop: null, version: 0, requestedAt: Date.now(), status: "rendering" },
      });
      await commitEditedPhoto(ctx, {
        ownerId: ME.subject,
        photoId,
        expectToken: token,
        contentType: "image/jpeg",
        imageBytes: 100,
        thumbBytes: 10,
      });
      return photoId;
    });
    expect(await said(w, await made(w, edited, w.fx.gooden1))).toEqual({ fromScan: true, evidence: T.singleChecklist });
  });

  test("an auto-cropped scan keeps its tier too, not the numbers measured before the crop", async () => {
    const w = await world();
    const pair = await scanned(w, w.fx.gooden1, {}, { border: BORDER });
    const edited = await w.t.run(async (ctx) => {
      const { token } = (await ctx.db.get(pair.front))!;
      const { photoId } = await reserveEditPhoto(ctx, {
        ownerId: ME.subject,
        copyId: pair.copyId,
        side: "front",
        expectToken: token,
        pendingEdit: { auto: true, turns: 0, crop: null, version: 0, requestedAt: Date.now(), status: "rendering" },
      });
      await commitEditedPhoto(ctx, {
        ownerId: ME.subject,
        photoId,
        expectToken: token,
        contentType: "image/jpeg",
        imageBytes: 100,
        thumbBytes: 10,
      });
      return photoId;
    });
    expect(await said(w, await made(w, edited, w.fx.gooden1))).toEqual({ fromScan: true, evidence: T.singleChecklist });
  });

  test("a sold copy's scan still earns its tier; one put back by Undo finds its pair by the scan", async () => {
    const w = await world();
    const sold = await scanned(w, w.fx.gooden1, { versionBand: "matched", decidedBy: "printedName" });
    await w.t.run((ctx) => ctx.db.delete(sold.copyId));
    expect((await said(w, await made(w, sold.front, w.fx.gooden1, { source: "ownerLoad" }))).evidence).toBe(T.printed);

    const undone = await world();
    const pair = await scanned(undone, undone.fx.gooden1, { versionBand: "matched", decidedBy: "serial" });
    const { removed } = await undone.me.mutation(api.collection.removeCopy, { copyId: pair.copyId });
    await undone.me.mutation(api.collection.restoreCopy, removed);
    expect((await said(undone, await made(undone, pair.front, undone.fx.gooden1))).evidence).toBe(T.printed);
  });

  test("a split save is one scan: the run home's line earns nothing while the binder's stands", async () => {
    const w = await world();
    const split = await savedPair(w, w.runId, w.fx.gooden1, { split: true });
    const rest = await landPhoto(w, split.restId!, "front", true);
    expect(await said(w, await made(w, rest, w.fx.gooden1))).toEqual({ fromScan: true });
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("catalogCardPhotos").collect()) await ctx.db.delete(row._id);
      await ctx.db.delete(split.copyId);
    });
    expect((await said(w, await made(w, rest, w.fx.gooden1))).evidence).toBe(T.singleChecklist);
  });
});

describe("the order photos are tried in", () => {
  test("reviewed, then the tiers, then the unsure; newest within one; approval goes to the top", async () => {
    const w = await world();
    const card = async (n: string, verdict: Verdict, check?: Check) => {
      const cardId = await baseCard(w, n);
      return { cardId, id: await made(w, (await scanned(w, cardId, verdict, check)).front, cardId) };
    };
    // Made best first, so newest-first alone would turn the order round.
    const printed = await card("901", { versionBand: "matched", decidedBy: "serial" });
    const collector = await card("902", { byUser: true });
    const single = await card("903", {});
    const kept = await card("904", { versionBand: "matched", decidedBy: "haiku" });
    const newerKept = await card("905", { versionBand: "matched", decidedBy: "single" });
    const likelyBase = await card("906", { versionBand: "likelyBase" });
    const handCard = await baseCard(w, "907");
    const hand = await made(w, await landPhoto(w, await copyOf(w, handCard), "front"), handCard, { source: "ownerLoad" });
    const tiered = [printed, collector, single, newerKept, kept].map((c) => c.cardId);
    expect(await order(w)).toEqual([...tiered, handCard, likelyBase.cardId]);
    expect((await refOf(w, handCard))?.rank).toBe(RANK.unsure);

    // An unsure photo is never chosen while a tiered one can be; approved, it is first.
    await approve(w, likelyBase.id);
    expect(await order(w)).toEqual([likelyBase.cardId, ...tiered, handCard]);
    await approve(w, hand);
    expect((await order(w)).slice(0, 2).sort()).toEqual([likelyBase.cardId, handCard].sort());
  });

  test("the tier stays through a swap, a removal and an admin's edit, and their undos", async () => {
    const w = await world();
    const cardId = w.fx.gooden1;
    const pair = await scanned(w, cardId, { versionBand: "matched", decidedBy: "serial" }, { border: BORDER });
    const front = await made(w, pair.front, cardId);
    const back = await made(w, pair.back, cardId);
    const row = async () => {
      await asked(w);
      const ref = await refOf(w, cardId);
      return ref && { photoId: ref.photoId, rank: ref.rank, border: ref.border };
    };
    const earned = { photoId: front, rank: RANK.printed, border: BORDER };
    expect(await row()).toEqual(earned);

    // The back scan on the front earned nothing; swapped back, the front's tier is there.
    await w.admin.mutation(api.catalogPhotos.swap, { cardId });
    expect(await row()).toEqual({ photoId: back, rank: RANK.unsure });
    await w.admin.mutation(api.catalogPhotos.swap, { cardId });
    expect(await row()).toEqual(earned);

    await w.admin.mutation(api.catalogPhotos.remove, { cardId, side: "front" });
    expect(await row()).toBeNull();
    await w.admin.mutation(api.catalogPhotos.undoRemove, { photoId: front });
    expect(await row()).toEqual(earned);

    const edited = await w.t.run((ctx) =>
      ctx.db.insert("catalogCardPhotos", {
        cardId,
        side: "front",
        token: "e".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 0,
        thumbBytes: 0,
        status: "pending",
        since: Date.now(),
        source: "edit",
        addedBy: ADMIN.subject,
        pendingEdit: { turns: 1, crop: null, version: 0, requestedAt: Date.now(), status: "rendering" },
      }),
    );
    await w.t.mutation(internal.photoEditRows.commitCatalogEdit, {
      photoId: edited,
      expectToken: (await stock(w, front)).token,
      contentType: "image/jpeg",
      imageBytes: 100,
      thumbBytes: 10,
      width: 750,
      height: 1000,
    });
    // An admin made the edit, so it is reviewed. Its own picture is measured afresh.
    expect(await said(w, edited)).toEqual({ fromScan: true, evidence: T.printed });
    expect(await row()).toEqual({ photoId: edited, rank: RANK.reviewed });
    expect(await asked(w)).toEqual([cardId]);
    await w.admin.mutation(api.catalogPhotos.undoReplace, { photoId: edited });
    expect(await row()).toEqual(earned);
  });
});

describe("which photos give a Base its border numbers", () => {
  test("the check's own numbers are used as they are; a tiered scan with none is measured", async () => {
    const w = await world();
    const known = await scanned(w, w.fx.gooden1, {}, { border: BORDER });
    await made(w, known.front, w.fx.gooden1);
    expect(await asked(w)).toEqual([]);
    expect(await borders(w)).toEqual([BORDER]);
    const plain = await scanned(w, w.fx.strawberry2);
    await made(w, plain.front, w.fx.strawberry2);
    expect(await asked(w)).toEqual([w.fx.strawberry2]);
  });

  test.each([
    ["with the check's numbers", { border: BORDER }, []],
    ["with none", undefined, ["measured"]],
  ])("an unsure Base front gives none until it is approved, %s", async (_name, check, measured) => {
    const w = await world();
    const cardId = w.fx.gooden1;
    const pair = await scanned(w, cardId, { versionBand: "likelyBase", decidedBy: "haiku" }, check);
    const id = await made(w, pair.front, cardId);
    expect(await refOf(w, cardId)).toMatchObject({ rank: RANK.unsure });
    expect(await borders(w)).toEqual([]);
    expect(await asked(w)).toEqual([]);
    expect(await w.t.query(internal.stockReferences.stockBorderTarget, { cardId })).toBeNull();
    // Nor does a measurement already on its way.
    expect(await w.t.mutation(internal.stockReferences.saveStockBorder, { cardId, photoId: id, border: BORDER })).toBe(false);

    await approve(w, id);
    expect(await asked(w)).toEqual(measured.map(() => cardId));
    if (measured.length > 0) {
      expect(await w.t.query(internal.stockReferences.stockBorderTarget, { cardId })).toMatchObject({ photoId: id });
      await w.t.mutation(internal.stockReferences.saveStockBorder, { cardId, photoId: id, border: BORDER });
    }
    expect(await borders(w)).toEqual([BORDER]);
  });

  test("a scan from before photos named theirs counts once reviewed", async () => {
    const w = await world();
    const cardId = w.fx.gooden1;
    const pair = await scanned(w, cardId);
    await w.t.run((ctx) => ctx.db.patch(pair.front, { scan: undefined }));
    const id = await made(w, pair.front, cardId, { source: "ownerLoad" });
    expect(await asked(w)).toEqual([]);
    await approve(w, id);
    expect(await asked(w)).toEqual([cardId]);
  });

  test("a photo waiting for an admin is measured when it is approved", async () => {
    const w = await world();
    const pair = await scanned(w, w.fx.gooden1, { byUser: true });
    const id = await made(w, pair.front, w.fx.gooden1, { goesLive: false });
    expect(await asked(w)).toEqual([]);
    await approve(w, id);
    expect(await asked(w)).toEqual([w.fx.gooden1]);
  });

  test.each(["handPhoto", "suggestion", "cardRequest", "upload", "edit"] as const)(
    "never a %s that is not off a scan, reviewed or not",
    async (source) => {
      const w = await world();
      const cardId = w.fx.gooden1;
      const id = await w.t.run((ctx) =>
        ctx.db.insert("catalogCardPhotos", {
          cardId,
          side: "front",
          token: "f".repeat(32),
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
          status: "submitted",
          since: 1,
          source,
          addedBy: ADMIN.subject,
        }),
      );
      for (const needsReview of [true as const, undefined]) {
        await w.t.run((ctx) => ctx.db.patch(id, { status: "live", needsReview }));
        await w.t.mutation(internal.stockReferences.followStockPhotoMoves, { cardIds: [cardId], index: 0 });
        expect(await refOf(w, cardId)).toMatchObject({ photoId: id });
      }
      expect(await asked(w)).toEqual([]);
      expect(await w.t.query(internal.stockReferences.stockBorderTarget, { cardId })).toBeNull();
      expect(await w.t.mutation(internal.stockReferences.saveStockBorder, { cardId, photoId: id, border: BORDER })).toBe(false);
    },
  );

  test("reviewed photos with no numbers do not crowd out the ones that have them", async () => {
    const w = await world();
    const pair = await scanned(w, w.fx.gooden1, {}, { border: BORDER });
    await made(w, pair.front, w.fx.gooden1);
    await asked(w);
    await w.t.run(async (ctx) => {
      const photoId = (await ctx.db.query("catalogCardPhotos").first())!._id;
      for (let i = 0; i < 120; i++) {
        await ctx.db.insert("stockReferences", {
          checklistId: w.fx.baseId,
          cardId: w.fx.strawberry2,
          photoId,
          rank: RANK.reviewed,
        });
      }
    });
    expect(await borders(w)).toEqual([BORDER]);
  });
});

