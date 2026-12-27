/**
 * NEO-976 — the one-time load of an owner's card photos as stock photos
 * (`stockPhotoLoad.ts`, `stockPhotoLoadActions.ts`): it runs only armed and
 * with the owner's consent; one copy per card, held before gone, both sides,
 * then oldest; a sold or removed copy's card from its sale line, else its
 * intake pair, never a guess; graded, private, excluded and rejected ones left
 * out; a second run writes nothing; a stopped run resumes; and the verify walk.
 *
 * The renders are the real `renderSharedPhoto`; R2 and preprocess are a stubbed
 * `fetch`. The border job's pool cannot mount under convex-test, so its enqueue
 * is spied.
 */

import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { intakeCheckPool } from "./intakeCheckPool";
import schema, { STOCK_REFERENCE_RANK } from "./schema";
import { LOAD_CONFIRM_TOKEN, LOAD_ENV_FLAG } from "./stockPhotoLoadActions";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const OWNER = "owner_of_photos_001";

type Side = "front" | "back";
type Copy = Id<"collectionCopies">;
type Card = Id<"cardChecklist">;

let instances: Array<ReturnType<typeof convexTest>> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});

afterEach(async () => {
  for (const t of instances) await cancelScheduled(t as never);
  instances = [];
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function jpegOf(width: number, height: number, bytes = 400): Uint8Array<ArrayBuffer> {
  const head = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0];
  const out = new Uint8Array(bytes);
  out.set(head);
  out.set([0xff, 0xd9], bytes - 2);
  return out;
}

async function setup({ consent = true }: { consent?: boolean } = {}) {
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  vi.stubEnv("R2_ENDPOINT", "https://acct.r2.example");
  vi.stubEnv("R2_BUCKET", "photos");
  vi.stubEnv("R2_ACCESS_KEY_ID", "AKIDEXAMPLE");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
  vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS_B64", Buffer.from("{}").toString("base64"));
  vi.stubEnv("NEONBINDER_PREPROCESS_URL", "http://localhost:8081");
  vi.stubEnv("NEONBINDER_PREPROCESS_FAST_URL", "");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(intakeCheckPool, "enqueueAction").mockResolvedValue("work" as never);

  /** Copy photo tokens whose stored file is under 500 px. */
  const small = new Set<string>();
  const log = { renders: 0, sourceReads: [] as string[], writes: 0 };
  const hooks: { onRender?: () => Promise<unknown>; renderStatus: number } = { renderStatus: 200 };
  vi.stubGlobal("fetch", (async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname === "/render-edit") {
      log.renders += 1;
      await hooks.onRender?.();
      if (hooks.renderStatus !== 200) return new Response("{}", { status: hooks.renderStatus });
      const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
      return new Response(
        JSON.stringify({
          image: { width: 700, height: 1000, size_bytes: 400, data_b64: b64(jpegOf(700, 1000)) },
          thumb: { width: 252, height: 360, size_bytes: 60, data_b64: b64(jpegOf(252, 360, 60)) },
          content_type: "image/jpeg",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.host === "acct.r2.example") {
      const key = decodeURIComponent(url.pathname.replace(/^\/photos\//, ""));
      if (request.method !== "GET") {
        log.writes += 1;
        return new Response(null, { status: request.method === "DELETE" ? 204 : 200 });
      }
      log.sourceReads.push(key);
      const token = key.split("/")[1];
      const body = small.has(token) ? jpegOf(300, 400) : jpegOf(1200, 1600);
      return new Response(body, { status: 200, headers: { "content-length": String(body.byteLength) } });
    }
    throw new Error(`unexpected fetch ${url.toString()}`);
  }) as unknown as typeof fetch);

  const t = convexTest(schema, modules);
  instances.push(t);
  rateLimiterTest.register(t, "rateLimiter");
  const fx = await seedCollectionCatalog(t);
  const homeId = await t.run(async (ctx) => {
    await ctx.db.insert("userProfiles", { userId: OWNER, stockPhotoConsent: { allowed: consent, at: 1 } });
    return await ctx.db.insert("collectionContainers", { ownerId: OWNER, kind: "box", name: "Box", lastUpdated: 0 });
  });
  return { t, fx, homeId, small, log, hooks };
}
type S = Awaited<ReturnType<typeof setup>>;

const addCopy = (s: S, cardId: string, over: Partial<Doc<"collectionCopies">> = {}) =>
  s.t.run((ctx) =>
    ctx.db.insert("collectionCopies", {
      ownerId: OWNER,
      cardId: cardId as Card,
      homeId: s.homeId,
      quantity: 1,
      lastUpdated: 0,
      ...over,
    }),
  );

let tokens = 0;
function addPhoto(s: S, copyId: Copy, side: Side, over: Partial<Doc<"collectionCopyPhotos">> = {}) {
  const token = (tokens++).toString(16).padStart(32, "d");
  return s.t.run((ctx) =>
    ctx.db.insert("collectionCopyPhotos", {
      ownerId: OWNER,
      copyId,
      side,
      token,
      contentType: "image/jpeg",
      imageBytes: 1000,
      thumbBytes: 100,
      status: "live",
      since: 1,
      ...over,
    }),
  );
}

/** A held copy of `cardId` with a photo on each of `sides`. */
async function photographed(s: S, cardId: Card, sides: Side[], over: Partial<Doc<"collectionCopies">> = {}) {
  const copyId = await addCopy(s, cardId, over);
  const photos: Partial<Record<Side, Id<"collectionCopyPhotos">>> = {};
  for (const side of sides) photos[side] = await addPhoto(s, copyId, side);
  return { copyId, photos };
}

/** The same, its line since removed. */
async function gone(s: S, sides: Side[] = ["front"]) {
  const copy = await photographed(s, s.fx.gooden1, sides);
  await s.t.run((ctx) => ctx.db.delete(copy.copyId));
  return copy;
}

let orders = 0;
const sold = (s: S, copyId: Copy, cardId: Card | undefined, from: { grading?: Doc<"collectionCopies">["grading"] } = {}) =>
  s.t.run((ctx) =>
    ctx.db.insert("marketplaceSales", {
      ownerId: OWNER,
      platform: "bsc",
      orderId: `order-${orders}`,
      orderNo: `no-${orders++}`,
      orderDate: 1,
      status: "paid",
      totals: {},
      items: [
        {
          platformCardId: "p",
          ...(cardId ? { cardId } : {}),
          condition: "near-mint",
          quantity: 1,
          priceCents: 100,
          applied: true,
          from: [
            {
              homeId: s.homeId,
              copyId,
              quantity: 1,
              ...(from.grading ? { grading: from.grading } : {}),
            },
          ],
        },
      ],
      firstSeenAt: 1,
      lastUpdated: 1,
    }),
  );

const paired = (
  s: S,
  copyId: Copy,
  cardId: Card,
  defaults?: Doc<"intakeRuns">["defaults"],
  verdict: Partial<Doc<"intakeMatches">> = {},
) =>
  s.t.run(async (ctx) => {
    const runId = await ctx.db.insert("intakeRuns", {
      userId: OWNER,
      jobId: "job-1",
      homeId: s.homeId,
      createdAt: 0,
      lastActivityAt: 0,
      ...(defaults ? { defaults } : {}),
    });
    const pairId = await ctx.db.insert("placeholderPairs", {
      jobId: "job-1",
      userId: OWNER,
      frontIndex: 0,
      backIndex: 1,
      confidence: "side-only",
      mechanism: "manual",
      score: 0,
    });
    await ctx.db.insert("intakeMatches", {
      runId,
      userId: OWNER,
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
      savedQuantity: 1,
      savedAt: 1,
      ...verdict,
    });
  });

const graded = { grader: "PSA", grade: "10" } as unknown as NonNullable<Doc<"collectionCopies">["grading"]>;

type LoadArgs = {
  excludeCopyIds?: Copy[];
  pageSize?: number;
  resume?: unknown;
};

const dryRun = (s: S, args: LoadArgs = {}) =>
  s.t.action(internal.stockPhotoLoadActions.loadOwnerStockPhotos, { ownerId: OWNER, ...args } as never);

function load(s: S, args: LoadArgs = {}) {
  vi.stubEnv(LOAD_ENV_FLAG, "1");
  return s.t.action(internal.stockPhotoLoadActions.loadOwnerStockPhotos, {
    ownerId: OWNER,
    confirm: LOAD_CONFIRM_TOKEN,
    ...args,
  } as never);
}

const verify = (s: S, excludeCopyIds: Copy[] = []) =>
  s.t.action(internal.stockPhotoLoadActions.verifyOwnerStockLoad, { ownerId: OWNER, excludeCopyIds });

const stockRows = (s: S) => s.t.run((ctx) => ctx.db.query("catalogCardPhotos").collect());

/** The source photos loaded, as `card:side` to photo id. */
async function loaded(s: S) {
  return new Map((await stockRows(s)).map((r) => [`${r.cardId}:${r.side}`, r.copyPhotoId]));
}

describe("what refuses a run", () => {
  test("an owner who has not said yes: nothing is read, rendered or written", async () => {
    const s = await setup({ consent: false });
    await photographed(s, s.fx.gooden1, ["front"]);
    for (const out of [await dryRun(s), await load(s)]) {
      expect(out).toMatchObject({ armed: false, complete: false, plan: { photos: 0 } });
      expect(out.message).toMatch(/^Refused: this owner has not said yes/);
    }
    expect(await stockRows(s)).toEqual([]);
    expect(s.log).toMatchObject({ renders: 0, sourceReads: [], writes: 0 });
  });

  test("confirm without the flag, and the flag without confirm", async () => {
    const s = await setup();
    await photographed(s, s.fx.gooden1, ["front"]);
    const unflagged = await s.t.action(internal.stockPhotoLoadActions.loadOwnerStockPhotos, {
      ownerId: OWNER,
      confirm: LOAD_CONFIRM_TOKEN,
    });
    expect(unflagged.message).toContain(`set ${LOAD_ENV_FLAG}=1`);
    vi.stubEnv(LOAD_ENV_FLAG, "1");
    const unconfirmed = await dryRun(s);
    expect(unconfirmed).toMatchObject({ armed: false, complete: true, plan: { sidesToLoad: 1 } });
    expect(await stockRows(s)).toEqual([]);
    expect(s.log).toMatchObject({ renders: 0, writes: 0 });
  });
});

describe("which photo is loaded", () => {
  test("held before gone, then both sides, then the oldest, both sides from one copy", async () => {
    const s = await setup();
    // Gooden: the gone copy is older and has both sides, the held one only one.
    const old = await gone(s, ["front", "back"]);
    await sold(s, old.copyId, s.fx.gooden1);
    const held = await photographed(s, s.fx.gooden1, ["front", "back"]);
    // Strawberry: an older one-sided copy loses to a newer two-sided one.
    await photographed(s, s.fx.strawberry2, ["front"]);
    const both = await photographed(s, s.fx.strawberry2, ["front", "back"]);
    // Gold: of two alike, the older.
    const first = await photographed(s, s.fx.gold1, ["front"]);
    await photographed(s, s.fx.gold1, ["front"]);

    const out = await load(s);
    expect(out).toMatchObject({
      armed: true,
      complete: true,
      plan: { cards: 3, sidesToLoad: 5, goneBySale: 1, extraCopies: 3 },
      run: { loaded: 5, failed: 0, dropped: {} },
    });
    expect(await loaded(s)).toEqual(
      new Map([
        [`${s.fx.gooden1}:front`, held.photos.front],
        [`${s.fx.gooden1}:back`, held.photos.back],
        [`${s.fx.strawberry2}:front`, both.photos.front],
        [`${s.fx.strawberry2}:back`, both.photos.back],
        [`${s.fx.gold1}:front`, first.photos.front],
      ]),
    );
    for (const row of await stockRows(s)) {
      expect(row).toMatchObject({ status: "live", source: "ownerLoad", needsReview: true, addedBy: OWNER });
    }
  });

  test("a one-sided winner leaves the other side to the next copy", async () => {
    const s = await setup();
    const front = await photographed(s, s.fx.gooden1, ["front"]);
    const back = await gone(s, ["back"]);
    await sold(s, back.copyId, s.fx.gooden1);
    expect((await load(s)).plan).toMatchObject({ sidesToLoad: 2, extraCopies: 0 });
    expect(await loaded(s)).toEqual(
      new Map([
        [`${s.fx.gooden1}:front`, front.photos.front],
        [`${s.fx.gooden1}:back`, back.photos.back],
      ]),
    );
  });
});

describe("which of several copies", () => {
  /** A copy whose front is its pair's own scan, so the pair's verdict is its tier. */
  async function scanned(s: S, cardId: Card, verdict: Partial<Doc<"intakeMatches">>, sides: Side[] = ["front"]) {
    const copy = await photographed(s, cardId, sides);
    await paired(s, copy.copyId, cardId, undefined, verdict);
    await s.t.run((ctx) =>
      ctx.db.patch(copy.photos.front!, { source: "intake", scan: { jobId: "job-1", entryIndex: 0 } }),
    );
    return copy;
  }
  const printed = { versionBand: "matched" as const, decidedBy: "serial" as const };

  test("one that can go live before one that must wait, whatever its sides or age", async () => {
    const s = await setup();
    const byPair = await gone(s, ["front", "back"]);
    await paired(s, byPair.copyId, s.fx.gooden1);
    const bySale = await gone(s);
    await sold(s, bySale.copyId, s.fx.gooden1);
    expect((await load(s)).run).toMatchObject({ loaded: 1, waiting: 1 });
    const rows = await stockRows(s);
    expect(rows.map((r) => [r.side, r.status, r.copyPhotoId]).sort()).toEqual([
      ["back", "submitted", byPair.photos.back],
      ["front", "live", bySale.photos.front],
    ]);
  });

  test("the surest front before both sides and age; the back from the next copy", async () => {
    const s = await setup();
    const byHand = await photographed(s, s.fx.gooden1, ["front", "back"]);
    await scanned(s, s.fx.gooden1, {});
    const surest = await scanned(s, s.fx.gooden1, printed);
    await load(s);
    expect(await loaded(s)).toEqual(
      new Map([
        [`${s.fx.gooden1}:front`, surest.photos.front],
        [`${s.fx.gooden1}:back`, byHand.photos.back],
      ]),
    );
    expect((await verify(s)).counts).toMatchObject({ missingSides: 0 });
  });

  test("a held copy still comes before a surer gone one", async () => {
    const s = await setup();
    const sale = await scanned(s, s.fx.gooden1, printed);
    await s.t.run((ctx) => ctx.db.delete(sale.copyId));
    await sold(s, sale.copyId, s.fx.gooden1);
    const held = await photographed(s, s.fx.gooden1, ["front"]);
    await load(s);
    expect(await loaded(s)).toEqual(new Map([[`${s.fx.gooden1}:front`, held.photos.front]]));
  });
});

describe("the order of the load", () => {
  test("oldest photo first, whatever the cards' ids, and a stopped load goes on from there", async () => {
    const s = await setup();
    const cards = [s.fx.gooden1, s.fx.strawberry2, s.fx.gooden1Sliding].sort().reverse();
    for (const cardId of cards) await photographed(s, cardId, ["front"]);
    let out = await load(s, { pageSize: 1 });
    while (!out.complete) out = await load(s, { pageSize: 1, resume: out.resume });
    const refs = await s.t.run((ctx) => ctx.db.query("stockReferences").collect());
    expect(refs.map((r) => r.cardId)).toEqual(cards);
  });

  test("the surest scan is tried first, not the last one loaded", async () => {
    const s = await setup();
    const scan = async (cardId: Card, verdict: Partial<Doc<"intakeMatches">>) => {
      const { copyId, photos } = await photographed(s, cardId, ["front"]);
      await paired(s, copyId, cardId, undefined, verdict);
      await s.t.run((ctx) =>
        ctx.db.patch(photos.front!, { source: "intake", scan: { jobId: "job-1", entryIndex: 0 } }),
      );
    };
    await scan(s.fx.gooden1, { versionBand: "matched", decidedBy: "serial" });
    await scan(s.fx.strawberry2, {});
    // Newest, and by hand: nothing says how its version was decided.
    await photographed(s, s.fx.gooden1Sliding, ["front"]);
    await load(s);
    const refs = await s.t.run((ctx) =>
      ctx.db
        .query("stockReferences")
        .withIndex("by_checklist", (q) => q.eq("checklistId", s.fx.baseId))
        .order("desc")
        .collect(),
    );
    expect(refs.map((r) => [r.cardId, r.rank])).toEqual([
      [s.fx.gooden1, STOCK_REFERENCE_RANK.printed],
      [s.fx.strawberry2, STOCK_REFERENCE_RANK.singleChecklist],
      [s.fx.gooden1Sliding, STOCK_REFERENCE_RANK.unsure],
    ]);
  });
});

describe("a copy whose line is gone", () => {
  test("its sale line's card before its pair's, and a pair's when no sale names it", async () => {
    const s = await setup();
    const bySale = await gone(s);
    await sold(s, bySale.copyId, s.fx.strawberry2);
    await paired(s, bySale.copyId, s.fx.gooden1);
    const byPair = await gone(s);
    await paired(s, byPair.copyId, s.fx.gold1);

    const out = await load(s);
    expect(out.plan).toMatchObject({
      goneBySale: 1,
      goneByPair: 1,
      gradeUnknown: 1,
      goneNotFound: 0,
      goneTied: 0,
      sidesToLoad: 2,
      sidesToWait: 1,
    });
    expect(out.run).toMatchObject({ loaded: 1, waiting: 1, failed: 0 });
    expect(await loaded(s)).toEqual(
      new Map([
        [`${s.fx.strawberry2}:front`, bySale.photos.front],
        [`${s.fx.gold1}:front`, byPair.photos.front],
      ]),
    );
  });

  test("found only by its pair, it waits for an admin, and a second run leaves it waiting", async () => {
    const s = await setup();
    const copy = await gone(s, ["front", "back"]);
    await paired(s, copy.copyId, s.fx.gold1);
    expect((await dryRun(s)).plan).toMatchObject({ goneByPair: 1, gradeUnknown: 1, sidesToLoad: 2, sidesToWait: 2 });
    await load(s);
    const before = await stockRows(s);
    expect(before.map((r) => [r.status, r.needsReview, r.source])).toEqual([
      ["submitted", true, "ownerLoad"],
      ["submitted", true, "ownerLoad"],
    ]);
    expect(await s.t.run((ctx) => ctx.db.query("stockReferences").collect())).toEqual([]);
    expect((await load(s)).plan).toMatchObject({ sidesToLoad: 0, alreadyWaiting: 2 });
    expect(await stockRows(s)).toEqual(before);
    expect((await verify(s)).counts).toMatchObject({ missingSides: 0 });
  });

  test("a sale line that names no card says it was not graded, but the pair still waits", async () => {
    const s = await setup();
    const copy = await gone(s);
    await sold(s, copy.copyId, undefined);
    await paired(s, copy.copyId, s.fx.gold1);
    expect((await load(s)).plan).toMatchObject({ goneByPair: 1, gradeUnknown: 0, sidesToWait: 1 });
    expect(await stockRows(s)).toMatchObject([{ status: "submitted" }]);
  });

  test("two cards, or none, is skipped and reported, never guessed", async () => {
    const s = await setup();
    const twoSales = await gone(s);
    await sold(s, twoSales.copyId, s.fx.gooden1);
    await sold(s, twoSales.copyId, s.fx.strawberry2);
    const twoPairs = await gone(s);
    await paired(s, twoPairs.copyId, s.fx.gooden1);
    await paired(s, twoPairs.copyId, s.fx.strawberry2);
    const nothing = await gone(s);

    const out = await load(s);
    expect(out.plan).toMatchObject({ goneTied: 2, goneNotFound: 1, sidesToLoad: 0 });
    expect(out.planSamples).toEqual(
      expect.arrayContaining([
        { kind: "goneTied", id: twoSales.copyId },
        { kind: "goneTied", id: twoPairs.copyId },
        { kind: "goneNotFound", id: nothing.copyId },
      ]),
    );
    expect(await stockRows(s)).toEqual([]);
  });
});

describe("what is left out", () => {
  test("graded (held, sold or saved so), private, excluded and rejected ones", async () => {
    const s = await setup();
    await photographed(s, s.fx.gooden1, ["front"], { grading: graded });
    const soldSlab = await gone(s);
    await sold(s, soldSlab.copyId, s.fx.strawberry2, { grading: graded });
    const savedSlab = await gone(s);
    await paired(s, savedSlab.copyId, s.fx.gold1, { grading: graded });

    const privateId = await s.t.run(async (ctx) => {
      const requestId = await ctx.db.insert("requests", {
        ownerId: OWNER,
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
      });
      return await ctx.db.insert("privateCards", {
        ownerId: OWNER,
        requestId,
        cardNumber: "9",
        player: "Someone",
        lastUpdated: 0,
      });
    });
    await photographed(s, privateId as unknown as Card, ["front"]);

    const excluded = await photographed(s, s.fx.strawberry2, ["front"]);
    const rejected = await addCopy(s, s.fx.gooden1Sliding);
    await addPhoto(s, rejected, "front", { stockRejected: true });
    // Not live: not a photo of the copy any more.
    await addPhoto(s, rejected, "back", { status: "replaced" });

    const out = await load(s, { excludeCopyIds: [excluded.copyId] });
    expect(out.plan).toMatchObject({
      photos: 6,
      rejectedPhotos: 1,
      gradedCopies: 3,
      privateCopies: 1,
      excludedCopies: 1,
      sidesToLoad: 0,
    });
    expect(s.log).toMatchObject({ renders: 0, writes: 0 });
    expect(await stockRows(s)).toEqual([]);
  });

  test("a source under 500 px is counted, not rendered, and leaves no row", async () => {
    const s = await setup();
    const copy = await photographed(s, s.fx.gooden1, ["front", "back"]);
    const token = await s.t.run(async (ctx) => (await ctx.db.get(copy.photos.front!))!.token);
    s.small.add(token);
    const dry = await dryRun(s);
    expect(dry).toMatchObject({ plan: { sidesToLoad: 2, sourceBytes: 2000 }, run: { tooSmall: 1, loaded: 0 } });
    const out = await load(s);
    expect(out.run).toMatchObject({ tooSmall: 1, loaded: 1, failed: 0 });
    expect((await stockRows(s)).map((r) => [r.side, r.status])).toEqual([["back", "live"]]);
    expect(out.run.samples).toContainEqual({ kind: "tooSmall", id: copy.copyId, side: "front" });
  });

  test("numbered copies and cards are loaded and counted", async () => {
    const s = await setup();
    await photographed(s, s.fx.gooden1, ["front"], { serialNumber: "12/50" });
    await photographed(s, s.fx.strawberry2, ["front"]);
    await s.t.run((ctx) => ctx.db.patch(s.fx.strawberry2, { printRun: 50 }));
    expect((await load(s)).plan).toMatchObject({ numberedSides: 2, sidesToLoad: 2 });
    expect(await stockRows(s)).toHaveLength(2);
  });
});

describe("running it again", () => {
  test("a second run renders and writes nothing", async () => {
    const s = await setup();
    await photographed(s, s.fx.gooden1, ["front", "back"]);
    await load(s);
    const before = await stockRows(s);
    const { renders, writes } = s.log;
    const again = await load(s);
    expect(again).toMatchObject({ plan: { sidesToLoad: 0, covered: 2 }, run: { loaded: 0 } });
    expect(await stockRows(s)).toEqual(before);
    expect(s.log).toMatchObject({ renders, writes });
  });

  test("a run stopped part way resumes after its last card", async () => {
    const s = await setup();
    await photographed(s, s.fx.gooden1, ["front"]);
    await photographed(s, s.fx.strawberry2, ["front"]);
    await photographed(s, s.fx.gold1, ["front"]);
    let out = await load(s, { pageSize: 1 });
    expect(out).toMatchObject({ complete: false, run: { cards: 1, loaded: 1 } });
    expect(await stockRows(s)).toHaveLength(1);
    let calls = 1;
    while (!out.complete) {
      out = await load(s, { pageSize: 1, resume: out.resume });
      calls++;
    }
    expect(calls).toBe(3);
    expect(out.run).toMatchObject({ cards: 3, loaded: 3 });
    expect(await stockRows(s)).toHaveLength(3);
    expect(s.log.renders).toBe(3);
  });

  /** Three cards, one walked, and the answer to resume from. */
  async function stoppedAfterOne(run: typeof load, excludeCopyIds: (copies: Copy[]) => Copy[]) {
    const s = await setup();
    const copies: Copy[] = [];
    for (const cardId of [s.fx.gooden1, s.fx.strawberry2, s.fx.gold1]) {
      copies.push((await photographed(s, cardId, ["front"])).copyId);
    }
    // Two more, never to be loaded.
    for (const cardId of [s.fx.gooden1Sliding, s.fx.gooden1Sliding]) {
      copies.push((await photographed(s, cardId, ["front"])).copyId);
    }
    const excluded = excludeCopyIds(copies);
    const out = await run(s, { pageSize: 1, excludeCopyIds: excluded });
    expect(out).toMatchObject({ complete: false, run: { cards: 1 } });
    return { s, excluded, out };
  }
  const lastTwo = (copies: Copy[]) => copies.slice(3);

  test("resume without one of its exclusions, or for another owner, is refused and writes nothing", async () => {
    const { s, excluded, out } = await stoppedAfterOne(load, lastTwo);
    const before = await stockRows(s);
    const { renders, writes } = s.log;
    for (const [args, changed] of [
      [{ excludeCopyIds: [excluded[0]] }, "excludeCopyIds"],
      [{}, "excludeCopyIds"],
      [{ excludeCopyIds: excluded, ownerId: "someone_else" }, "ownerId"],
    ] as const) {
      const again = await load(s, { ...args, resume: out.resume } as LoadArgs);
      expect(again).toMatchObject({ armed: false, complete: false, resume: out.resume });
      expect(again.message).toContain(`Refused: resume is from a different run: ${changed} changed.`);
      expect(again.message).toContain("Nothing was written.");
    }
    expect(await stockRows(s)).toEqual(before);
    expect(s.log).toMatchObject({ renders, writes });
  });

  test("a dry run's resume in an armed run is refused, and an armed one's in a dry run", async () => {
    const dry = await stoppedAfterOne(dryRun, lastTwo);
    const armed = await load(dry.s, { excludeCopyIds: dry.excluded, resume: dry.out.resume });
    expect(armed.message).toContain("Refused: resume is from a different run: confirm (armed or dry run) changed.");
    expect(await stockRows(dry.s)).toEqual([]);
    expect(dry.s.log).toMatchObject({ renders: 0, writes: 0 });

    const live = await stoppedAfterOne(load, lastTwo);
    vi.stubEnv(LOAD_ENV_FLAG, "");
    const walked = await dryRun(live.s, { excludeCopyIds: live.excluded, resume: live.out.resume });
    expect(walked.message).toContain("confirm (armed or dry run) changed");
  });

  test("the same exclusions in another order resume, to the end", async () => {
    const stopped = await stoppedAfterOne(load, lastTwo);
    const { s } = stopped;
    let { out } = stopped;
    const reordered = [...stopped.excluded].reverse();
    while (!out.complete) out = await load(s, { pageSize: 1, excludeCopyIds: reordered, resume: out.resume });
    expect(out.run).toMatchObject({ cards: 3, loaded: 3 });
    expect(await stockRows(s)).toHaveLength(3);
  });

  test("a dropped render says why, and a refused one is failed", async () => {
    const s = await setup();
    await photographed(s, s.fx.gooden1, ["front"]);
    s.hooks.onRender = () =>
      s.t.run(async (ctx) => {
        const profile = (await ctx.db.query("userProfiles").first())!;
        await ctx.db.patch(profile._id, { stockPhotoConsent: { allowed: false, at: 2 } });
      });
    expect((await load(s)).run).toMatchObject({ loaded: 0, failed: 0, dropped: { noConsent: 1 } });

    s.hooks.onRender = undefined;
    s.hooks.renderStatus = 422;
    await s.t.run(async (ctx) => {
      const profile = (await ctx.db.query("userProfiles").first())!;
      await ctx.db.patch(profile._id, { stockPhotoConsent: { allowed: true, at: 3 } });
    });
    expect((await load(s)).run).toMatchObject({ loaded: 0, failed: 1 });
  });
});

describe("verify", () => {
  test("eligible sides with no stock photo, until they are loaded", async () => {
    const s = await setup();
    await photographed(s, s.fx.gooden1, ["front", "back"]);
    const before = await verify(s);
    expect(before).toMatchObject({ complete: true, counts: { missingSides: 2, wrongCard: 0 } });
    expect(await stockRows(s)).toEqual([]);
    await load(s);
    expect((await verify(s)).counts).toEqual({
      missingSides: 0,
      tooSmall: 0,
      unreadable: 0,
      excludedWithStock: 0,
      wrongCard: 0,
      onUnplacedCopy: 0,
    });
  });

  test("an excluded copy that has a stock photo, and a stock photo on the wrong card", async () => {
    const s = await setup();
    const held = await photographed(s, s.fx.gooden1, ["front"]);
    const sale = await gone(s);
    await sold(s, sale.copyId, s.fx.strawberry2);
    await load(s);
    await s.t.run((ctx) => ctx.db.patch(held.copyId, { cardId: s.fx.gold1 }));

    const out = await verify(s, [sale.copyId]);
    expect(out.counts).toMatchObject({ excludedWithStock: 1, wrongCard: 1, missingSides: 1 });
    expect(out.samples).toEqual(
      expect.arrayContaining([
        { kind: "excludedWithStock", id: sale.copyId },
        { kind: "wrongCard", id: s.fx.gooden1 },
      ]),
    );
  });
});

describe("resuming the verify walk", () => {
  test("goes on with the same arguments, and is refused with others", async () => {
    const s = await setup();
    const excluded: Copy[] = [];
    for (const cardId of [s.fx.gooden1, s.fx.strawberry2]) {
      await photographed(s, cardId, ["front"]);
    }
    for (const cardId of [s.fx.gold1, s.fx.gold1]) {
      excluded.push((await photographed(s, cardId, ["front"])).copyId);
    }
    const walk = (excludeCopyIds: Copy[], resume?: unknown, ownerId = OWNER) =>
      s.t.action(internal.stockPhotoLoadActions.verifyOwnerStockLoad, {
        ownerId,
        excludeCopyIds,
        pageSize: 1,
        ...(resume ? { resume } : {}),
      } as never);

    const first = await walk(excluded);
    expect(first).toMatchObject({ complete: false, counts: { missingSides: 1 } });
    await expect(walk([excluded[0]], first.resume)).rejects.toThrow("excludeCopyIds changed");
    await expect(walk(excluded, first.resume, "someone_else")).rejects.toThrow("ownerId changed");
    const last = await walk([...excluded].reverse(), first.resume);
    expect(last).toMatchObject({ complete: true, counts: { missingSides: 2 } });
  });
});

describe("the owner's answer", () => {
  test("turned off and on again just before the load: it loads", async () => {
    const s = await setup();
    await photographed(s, s.fx.gooden1, ["front"]);
    await s.t.run(async (ctx) => {
      const profile = (await ctx.db.query("userProfiles").first())!;
      await ctx.db.patch(profile._id, { stockPhotoConsent: { allowed: true, at: Date.now() } });
    });
    expect((await load(s)).run).toMatchObject({ loaded: 1, dropped: {} });
  });
});
