/**
 * NEO-381 — a catalog card's stock photos (`convex/catalogPhotos.ts`): every
 * admin write is admin-only; an upload is held to 500-1000 px on its long
 * edge; a replacement or a remove waits an hour for Undo; a collector suggests
 * their own copy's photo (catalog card only, one open request per card, an
 * hourly cap); the crew approves (live, replacing the side) or declines
 * (rows and files gone); the sweep clears what was left; and a `submitted`
 * token is only ever handed to its submitter and admins.
 *
 * The background render (`photoEdits.renderCatalogPhoto`) is never run here:
 * `setTimeout` is faked so a scheduled job stays queued, the test reads the
 * queue, and its commit (`commitRender`) or failure (`failRender`) is driven
 * directly. R2 is reached only by the redirect and `finishUpload` cases,
 * through a stubbed `fetch`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import {
  CATALOG_PHOTO_COPY,
  MAX_CATALOG_SUGGESTIONS_PER_HOUR,
  MAX_CATALOG_UPLOADS_PER_HOUR,
  catalogSizeProblem,
} from "./catalogPhotos";
import {
  CARD_ROWS_CAP,
  CATALOG_PHOTO_HOLD_MS,
  catalogPhotoObjectKey,
  drainCatalogPhotos,
  dropUserSuggestions,
} from "./lib/catalogPhotoRows";
import { MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT, MAX_PHOTO_EDIT_RENDERS_PER_HOUR } from "./lib/photoEdit";
import { PHOTO_EDIT_COPY } from "./photoEditRows";
import { imageDimensions } from "./lib/imageDimensions";
import { removeCardRow } from "./cardRowDelete";
import { createCardCountLedger } from "./cardCounts";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };
const THEM = { subject: "collector_them_002" };
const ADMIN = { subject: "admin_003", role: "admin" };

type Row = Doc<"catalogCardPhotos">;
type Side = "front" | "back";

let instances: Array<ReturnType<typeof convexTest>> = [];

beforeEach(() => {
  // Scheduled jobs (the renders, the R2 deletes) stay queued: convex-test
  // starts them on setTimeout, and the tests read the queue instead.
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});

afterEach(async () => {
  for (const t of instances) await cancelScheduled(t as never);
  instances = [];
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup() {
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  const t = convexTest(schema, modules);
  instances.push(t);
  const fx = await seedCollectionCatalog(t);
  return { t, fx, me: t.withIdentity(ME), them: t.withIdentity(THEM), admin: t.withIdentity(ADMIN) };
}
type S = Awaited<ReturnType<typeof setup>>;

const rows = (s: S) => s.t.run(async (ctx) => await ctx.db.query("catalogCardPhotos").collect());
const rowOf = (s: S, id: Id<"catalogCardPhotos">) => s.t.run(async (ctx) => await ctx.db.get(id));
const scheduled = (s: S) =>
  s.t.run(async (ctx) => await ctx.db.system.query("_scheduled_functions").collect());
/** Every key a queued `copyPhotos.deleteObjects` was asked to delete. */
async function deletedKeys(s: S): Promise<string[]> {
  return (await scheduled(s))
    .filter((f) => f.name.includes("deleteObjects") && f.state.kind === "pending")
    .flatMap((f) => (f.args[0] as { keys: string[] }).keys);
}
const renders = async (s: S) => (await scheduled(s)).filter((f) => f.name.includes("renderCatalogPhoto"));

let tokenSeq = 0;
const newToken = () => (tokenSeq++).toString(16).padStart(32, "a");

/** A stock photo row written straight in. */
function insertStock(
  s: S,
  cardId: Id<"cardChecklist">,
  side: Side,
  over: Partial<Omit<Row, "_id" | "_creationTime">> = {},
) {
  return s.t.run(async (ctx) =>
    ctx.db.insert("catalogCardPhotos", {
      cardId,
      side,
      token: newToken(),
      contentType: "image/jpeg",
      imageBytes: 150_000,
      thumbBytes: 20_000,
      width: 700,
      height: 1000,
      status: "live",
      since: Date.now(),
      source: "upload",
      addedBy: ADMIN.subject,
      ...over,
    }),
  );
}

/** An admin upload's database halves (steps 1 and 3), no R2 between. */
async function upload(s: S, cardId: Id<"cardChecklist">, side: Side) {
  const { photoId } = await s.t.mutation(internal.catalogPhotos.reserveUpload, {
    adminId: ADMIN.subject,
    cardId,
    side,
    contentType: "image/jpeg",
    imageBytes: 150_000,
    thumbBytes: 20_000,
  });
  await s.t.mutation(internal.catalogPhotos.commitUpload, { adminId: ADMIN.subject, photoId, width: 700, height: 1000 });
  return photoId;
}

/** A copy of `cardId` the collector owns, with a live photo on each of `sides`. */
async function photographedCopy(
  s: S,
  cardId: string,
  sides: Side[] = ["front", "back"],
  who: { subject: string } = ME,
) {
  const caller = s.t.withIdentity(who);
  const { copyId } = await caller.mutation(api.collection.addLineItem, {
    cardId: cardId as Id<"cardChecklist">,
    details: { quantity: 1 },
  });
  for (const side of sides) {
    const { photoId } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
      ownerId: who.subject,
      copyId,
      side,
      contentType: "image/jpeg",
      imageBytes: 300_000,
      thumbBytes: 20_000,
    });
    await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: who.subject, photoId });
  }
  return copyId;
}

/** The render's report for a suggested row, as `renderCatalogPhoto` would send it. */
const rendered = (photoId: Id<"catalogCardPhotos">, width = 750, height = 1000) => ({
  photoId,
  contentType: "image/jpeg" as const,
  imageBytes: 120_000,
  thumbBytes: 18_000,
  width,
  height,
});

/** Suggest a copy and land every side's render: the request waits on the crew with `submitted` rows. */
async function suggestAndRender(s: S, copyId: Id<"collectionCopies">, who = s.me) {
  const { requestId } = await who.mutation(api.catalogPhotos.submit, { copyId });
  const mine = (await rows(s)).filter((r) => r.requestId === requestId);
  for (const row of mine) expect(await s.t.mutation(internal.catalogPhotos.commitRender, rendered(row._id))).toBe(true);
  return { requestId, photoIds: mine.map((r) => r._id) };
}

describe("admin-only writes", () => {
  test("every admin call refuses a collector, and an anonymous caller, and writes nothing", async () => {
    const s = await setup();
    const live = await insertStock(s, s.fx.gooden1, "front");
    const replaced = await insertStock(s, s.fx.gooden1, "back", { status: "replaced" });
    const copyId = await photographedCopy(s, s.fx.strawberry2);
    const { requestId } = await suggestAndRender(s, copyId);
    const before = await rows(s);
    const calls = [
      (c: typeof s.me) =>
        c.action(api.catalogPhotos.startUpload, {
          cardId: s.fx.gooden1,
          side: "front",
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
        }),
      (c: typeof s.me) => c.action(api.catalogPhotos.finishUpload, { photoId: live }),
      (c: typeof s.me) => c.mutation(api.catalogPhotos.remove, { cardId: s.fx.gooden1, side: "front" }),
      (c: typeof s.me) => c.mutation(api.catalogPhotos.undoRemove, { photoId: replaced }),
      (c: typeof s.me) => c.mutation(api.catalogPhotos.undoReplace, { photoId: live }),
      (c: typeof s.me) => c.mutation(api.catalogPhotos.swap, { cardId: s.fx.gooden1 }),
      (c: typeof s.me) => c.query(api.catalogPhotos.forCards, { cardIds: [s.fx.gooden1] }),
      (c: typeof s.me) => c.query(api.catalogPhotos.review, { requestId }),
      (c: typeof s.me) => c.mutation(api.catalogPhotos.approve, { requestId }),
      (c: typeof s.me) => c.mutation(api.catalogPhotos.decline, { requestId }),
    ];
    for (const call of calls) {
      await expect(call(s.me)).rejects.toThrow(/Admin access required/);
      await expect(call(s.t as never)).rejects.toThrow(/Not authenticated/);
    }
    expect(await rows(s)).toEqual(before);
  });

  test("the collector calls refuse an anonymous caller", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1);
    await expect(s.t.mutation(api.catalogPhotos.submit, { copyId })).rejects.toThrow(/Not authenticated/);
    await expect(s.t.query(api.catalogPhotos.mySuggestion, { cardId: s.fx.gooden1 })).rejects.toThrow(/Not authenticated/);
    expect(await rows(s)).toEqual([]);
  });
});

describe("admin upload", () => {
  test("an upload goes live on its side; a second replaces it, the first kept as replaced", async () => {
    const s = await setup();
    const first = await upload(s, s.fx.gooden1, "front");
    const second = await upload(s, s.fx.gooden1, "front");
    expect((await rowOf(s, first))?.status).toBe("replaced");
    expect(await rowOf(s, second)).toMatchObject({ status: "live", replacesPhotoId: first, width: 700, height: 1000 });
    const [entry] = await s.admin.query(api.catalogPhotos.forCards, { cardIds: [s.fx.gooden1] });
    expect(entry.front?.photoId).toBe(second);
    expect(entry.back).toBeUndefined();
  });

  test("past the hourly upload cap the next reserve is refused", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_CATALOG_UPLOADS_PER_HOUR; i++) {
        await ctx.db.insert("catalogCardPhotos", {
          cardId: s.fx.gooden1,
          side: "front",
          token: `cap${i}`,
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
          status: "pending",
          since: Date.now(),
          source: "upload",
          addedBy: ADMIN.subject,
        });
      }
    });
    await expect(upload(s, s.fx.gooden1, "back")).rejects.toThrow(/a lot of stock photos/);
  });

  test("an upload on a gone card, or oversize files, is refused", async () => {
    const s = await setup();
    await s.t.run((ctx) => ctx.db.delete(s.fx.strawberry2));
    await expect(upload(s, s.fx.strawberry2, "front")).rejects.toThrow(/isn't in the catalog anymore/);
    await expect(
      s.t.mutation(internal.catalogPhotos.reserveUpload, {
        adminId: ADMIN.subject,
        cardId: s.fx.gooden1,
        side: "front",
        contentType: "image/jpeg",
        imageBytes: 50 * 1024 * 1024,
        thumbBytes: 1,
      }),
    ).rejects.toThrow(/too big/);
  });

  test("another admin can't commit someone else's pending upload", async () => {
    const s = await setup();
    const { photoId } = await s.t.mutation(internal.catalogPhotos.reserveUpload, {
      adminId: ADMIN.subject,
      cardId: s.fx.gooden1,
      side: "front",
      contentType: "image/jpeg",
      imageBytes: 1,
      thumbBytes: 1,
    });
    await expect(
      s.t.mutation(internal.catalogPhotos.commitUpload, { adminId: "other_admin", photoId, width: 700, height: 1000 }),
    ).rejects.toThrow(/ran out of time/);
    expect((await rowOf(s, photoId))?.status).toBe("pending");
  });

  test("catalogSizeProblem: 500 to 1000 px on the long edge, inclusive", () => {
    expect(catalogSizeProblem({ width: 1000, height: 700 })).toBeNull();
    expect(catalogSizeProblem({ width: 300, height: 500 })).toBeNull();
    expect(catalogSizeProblem({ width: 1001, height: 700 })).toBe(CATALOG_PHOTO_COPY.tooLarge);
    expect(catalogSizeProblem({ width: 400, height: 499 })).toBe(CATALOG_PHOTO_COPY.tooSmall);
  });

  test("ADVERSARIAL: an extended (VP8X) WebP declaring a 1001 px canvas is read as such and refused", () => {
    const le24 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff];
    const ascii = (t: string) => [...t].map((c) => c.charCodeAt(0));
    const payload = [0x10, 0, 0, 0, ...le24(1001 - 1), ...le24(700 - 1)];
    const extra = [...ascii("ICCP"), 12, 0, 0, 0, ...new Array(12).fill(0)];
    const body = [...ascii("WEBP"), ...ascii("VP8X"), payload.length, 0, 0, 0, ...payload, ...extra];
    const bytes = Uint8Array.from([...ascii("RIFF"), body.length & 0xff, body.length >> 8, 0, 0, ...body]);
    const size = imageDimensions(bytes);
    expect(size).toEqual({ format: "webp", width: 1001, height: 700 });
    expect(catalogSizeProblem(size!)).toBe(CATALOG_PHOTO_COPY.tooLarge);
  });
});

describe("finishUpload reads the stored header (R2 stubbed)", () => {
  const R2_ENV = {
    R2_ENDPOINT: "https://acct.r2.cloudflarestorage.com",
    R2_BUCKET: "photos",
    R2_ACCESS_KEY_ID: "AKIDEXAMPLE",
    R2_SECRET_ACCESS_KEY: "secret",
  };

  /** A baseline JPEG header for `width` x `height`, padded to `bytes`. */
  function jpegOf(width: number, height: number, bytes = 400): Uint8Array {
    const head = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0];
    const out = new Uint8Array(bytes);
    out.set(head);
    out.set([0xff, 0xd9], bytes - 2);
    return out;
  }

  async function finishWith(
    image: Uint8Array,
    declaredType = "image/jpeg",
    thumbBytes: Uint8Array = jpegOf(257, 360, 60),
    /** The thumb GET's status (its HEAD still answers 200). */
    thumbGetStatus = 200,
  ) {
    for (const [k, val] of Object.entries(R2_ENV)) vi.stubEnv(k, val);
    const s = await setup();
    const thumb = thumbBytes.byteLength;
    const { photoId } = await s.t.mutation(internal.catalogPhotos.reserveUpload, {
      adminId: ADMIN.subject,
      cardId: s.fx.gooden1,
      side: "front",
      contentType: "image/jpeg",
      imageBytes: image.byteLength,
      thumbBytes: thumb,
    });
    const methods: string[] = [];
    vi.stubGlobal("fetch", (async (input: Request | string, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      methods.push(request.method);
      const isThumb = new URL(request.url).pathname.includes("/thumb.");
      const length = isThumb ? thumb : image.byteLength;
      if (request.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-length": String(length), "content-type": declaredType } });
      }
      if (isThumb && thumbGetStatus !== 200) return new Response(null, { status: thumbGetStatus });
      return new Response(isThumb ? thumbBytes : image, {
        status: 200,
        headers: { "content-length": String(length), "content-type": declaredType },
      });
    }) as unknown as typeof fetch);
    const result = await s.admin.action(api.catalogPhotos.finishUpload, { photoId }).then(
      () => null,
      (e: unknown) => e,
    );
    return { s, photoId, result, methods };
  }

  test("a 1000 px photo goes live with its measured size", async () => {
    const { s, photoId, result, methods } = await finishWith(jpegOf(700, 1000));
    expect(result).toBeNull();
    expect(methods.sort()).toEqual(["GET", "GET", "HEAD", "HEAD"]);
    expect(await rowOf(s, photoId)).toMatchObject({ status: "live", width: 700, height: 1000 });
  });

  test("over 1000 px on the long edge is refused, and the row stays pending", async () => {
    const { s, photoId, result } = await finishWith(jpegOf(1001, 700));
    expect(String(result)).toContain("bigger than a stock photo takes");
    expect((await rowOf(s, photoId))?.status).toBe("pending");
  });

  test("under 500 px on the long edge is refused, and the row stays pending", async () => {
    const { s, photoId, result } = await finishWith(jpegOf(499, 350));
    expect(String(result)).toContain("too small for a stock photo");
    expect((await rowOf(s, photoId))?.status).toBe("pending");
  });

  test("bytes that aren't a readable JPEG are refused as unreadable", async () => {
    const { s, photoId, result } = await finishWith(new Uint8Array(400).fill(7));
    expect(String(result)).toContain("couldn't read that photo");
    expect((await rowOf(s, photoId))?.status).toBe("pending");
  });

  test("a thumb over 360 px on its long edge is refused, and the row stays pending", async () => {
    const { s, photoId, result } = await finishWith(jpegOf(700, 1000), "image/jpeg", jpegOf(300, 361, 60));
    expect(String(result)).toContain("bigger than a stock photo takes");
    expect((await rowOf(s, photoId))?.status).toBe("pending");
  });

  test("a thumb that isn't a readable JPEG is refused as unreadable", async () => {
    const { s, photoId, result } = await finishWith(jpegOf(700, 1000), "image/jpeg", new Uint8Array(60).fill(7));
    expect(String(result)).toContain("couldn't read that photo");
    expect((await rowOf(s, photoId))?.status).toBe("pending");
  });

  test("a thumb in another format than the photo (a WebP header under a JPEG) is refused as unreadable", async () => {
    const le24 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff];
    const ascii = (t: string) => [...t].map((c) => c.charCodeAt(0));
    const payload = [0, 0, 0, 0, ...le24(252 - 1), ...le24(360 - 1)];
    const body = [...ascii("WEBP"), ...ascii("VP8X"), payload.length, 0, 0, 0, ...payload];
    const webpThumb = Uint8Array.from([...ascii("RIFF"), body.length & 0xff, body.length >> 8, 0, 0, ...body]);
    expect(imageDimensions(webpThumb)).toEqual({ format: "webp", width: 252, height: 360 });
    const { s, photoId, result } = await finishWith(jpegOf(700, 1000), "image/jpeg", webpThumb);
    expect(String(result)).toContain("couldn't read that photo");
    expect((await rowOf(s, photoId))?.status).toBe("pending");
  });

  test("a thumb that can't be read back from R2 is refused as not uploaded", async () => {
    const { s, photoId, result } = await finishWith(jpegOf(700, 1000), "image/jpeg", jpegOf(257, 360, 60), 404);
    expect(String(result)).toContain("didn't finish uploading");
    expect((await rowOf(s, photoId))?.status).toBe("pending");
  });

  test("a thumb exactly 360 px on its long edge is taken", async () => {
    const { s, photoId, result } = await finishWith(jpegOf(700, 1000), "image/jpeg", jpegOf(360, 252, 60));
    expect(result).toBeNull();
    expect((await rowOf(s, photoId))?.status).toBe("live");
  });

  test("a stored type that isn't the signed one is refused before the bytes are read", async () => {
    const { s, photoId, result, methods } = await finishWith(jpegOf(700, 1000), "image/png");
    expect(String(result)).toContain("didn't finish uploading");
    expect(methods).not.toContain("GET");
    expect((await rowOf(s, photoId))?.status).toBe("pending");
  });
});

describe("remove, undo and swap", () => {
  test("remove takes the side off at once, and undoRemove brings it back within the hour", async () => {
    const s = await setup();
    const photoId = await upload(s, s.fx.gooden1, "front");
    expect(await s.admin.mutation(api.catalogPhotos.remove, { cardId: s.fx.gooden1, side: "front" })).toEqual({ photoId });
    expect((await rowOf(s, photoId))?.status).toBe("replaced");
    expect(await s.admin.query(api.catalogPhotos.forCards, { cardIds: [s.fx.gooden1] })).toEqual([]);
    expect(await s.me.query(api.copyPhotos.cardPhotos, { cardIds: [s.fx.gooden1] })).toEqual([]);
    await s.admin.mutation(api.catalogPhotos.undoRemove, { photoId });
    expect((await rowOf(s, photoId))?.status).toBe("live");
  });

  test("remove on an empty side is a quiet null", async () => {
    const s = await setup();
    expect(await s.admin.mutation(api.catalogPhotos.remove, { cardId: s.fx.gooden1, side: "back" })).toBeNull();
  });

  test("undoRemove is refused once the side has a new photo", async () => {
    const s = await setup();
    const photoId = await upload(s, s.fx.gooden1, "front");
    await s.admin.mutation(api.catalogPhotos.remove, { cardId: s.fx.gooden1, side: "front" });
    await upload(s, s.fx.gooden1, "front");
    await expect(s.admin.mutation(api.catalogPhotos.undoRemove, { photoId })).rejects.toThrow(/new photo now/);
  });

  test("undoRemove is refused once the sweep has taken the row (past the hour)", async () => {
    const s = await setup();
    const photoId = await insertStock(s, s.fx.gooden1, "front", { status: "replaced", since: Date.now() - CATALOG_PHOTO_HOLD_MS - 1 });
    await s.t.mutation(internal.catalogPhotos.sweepCatalogPhotos, {});
    await expect(s.admin.mutation(api.catalogPhotos.undoRemove, { photoId })).rejects.toThrow(/can't be undone/);
  });

  test("undoRemove is refused past the hour even before the sweep runs, and the row is left as it was", async () => {
    const s = await setup();
    const since = Date.now() - CATALOG_PHOTO_HOLD_MS - 1000;
    const photoId = await insertStock(s, s.fx.gooden1, "front", { status: "replaced", since });
    await expect(s.admin.mutation(api.catalogPhotos.undoRemove, { photoId })).rejects.toThrow(CATALOG_PHOTO_COPY.cantUndo);
    expect(await rowOf(s, photoId)).toMatchObject({ status: "replaced", since });
  });

  test("undoRemove still works near the end of the hour", async () => {
    const s = await setup();
    const photoId = await insertStock(s, s.fx.gooden1, "front", { status: "replaced", since: Date.now() - CATALOG_PHOTO_HOLD_MS + 60_000 });
    await s.admin.mutation(api.catalogPhotos.undoRemove, { photoId });
    expect((await rowOf(s, photoId))?.status).toBe("live");
  });

  test("undoReplace is refused once the replaced photo is past the hour, even before the sweep; nothing moves", async () => {
    const s = await setup();
    const first = await upload(s, s.fx.gooden1, "front");
    const second = await upload(s, s.fx.gooden1, "front");
    await s.t.run((ctx) => ctx.db.patch(first, { since: Date.now() - CATALOG_PHOTO_HOLD_MS - 1000 }));
    await expect(s.admin.mutation(api.catalogPhotos.undoReplace, { photoId: second })).rejects.toThrow(CATALOG_PHOTO_COPY.cantUndo);
    expect((await rowOf(s, first))?.status).toBe("replaced");
    expect(await rowOf(s, second)).toMatchObject({ status: "live", replacesPhotoId: first });
  });

  test("undoReplace puts the replaced photo back and retires the new one; it runs once", async () => {
    const s = await setup();
    const first = await upload(s, s.fx.gooden1, "front");
    const second = await upload(s, s.fx.gooden1, "front");
    await s.admin.mutation(api.catalogPhotos.undoReplace, { photoId: second });
    expect((await rowOf(s, first))?.status).toBe("live");
    const retired = await rowOf(s, second);
    expect(retired?.status).toBe("replaced");
    expect(retired?.replacesPhotoId).toBeUndefined();
    await expect(s.admin.mutation(api.catalogPhotos.undoReplace, { photoId: second })).rejects.toThrow(/can't be undone/);
  });

  test("undoReplace after a swap lands the old photo on the side the new one sits on now", async () => {
    const s = await setup();
    const first = await upload(s, s.fx.gooden1, "front");
    const second = await upload(s, s.fx.gooden1, "front");
    await s.admin.mutation(api.catalogPhotos.swap, { cardId: s.fx.gooden1 });
    await s.admin.mutation(api.catalogPhotos.undoReplace, { photoId: second });
    expect(await rowOf(s, first)).toMatchObject({ status: "live", side: "back" });
  });

  test("undoReplace is refused once the replaced row was swept", async () => {
    const s = await setup();
    const first = await upload(s, s.fx.gooden1, "front");
    const second = await upload(s, s.fx.gooden1, "front");
    await s.t.run((ctx) => ctx.db.patch(first, { since: Date.now() - CATALOG_PHOTO_HOLD_MS - 1 }));
    await s.t.mutation(internal.catalogPhotos.sweepCatalogPhotos, {});
    await expect(s.admin.mutation(api.catalogPhotos.undoReplace, { photoId: second })).rejects.toThrow(/can't be undone/);
    expect((await rowOf(s, second))?.status).toBe("live");
  });

  test("swap trades front and back; one side alone moves to the other", async () => {
    const s = await setup();
    const front = await upload(s, s.fx.gooden1, "front");
    const back = await upload(s, s.fx.gooden1, "back");
    await s.admin.mutation(api.catalogPhotos.swap, { cardId: s.fx.gooden1 });
    expect([(await rowOf(s, front))?.side, (await rowOf(s, back))?.side]).toEqual(["back", "front"]);
    const lone = await upload(s, s.fx.strawberry2, "front");
    await s.admin.mutation(api.catalogPhotos.swap, { cardId: s.fx.strawberry2 });
    expect((await rowOf(s, lone))?.side).toBe("back");
  });

  test("swap leaves replaced and submitted rows where they are", async () => {
    const s = await setup();
    const replaced = await insertStock(s, s.fx.gooden1, "front", { status: "replaced" });
    const submitted = await insertStock(s, s.fx.gooden1, "front", { status: "submitted", source: "suggestion" });
    await s.admin.mutation(api.catalogPhotos.swap, { cardId: s.fx.gooden1 });
    expect([(await rowOf(s, replaced))?.side, (await rowOf(s, submitted))?.side]).toEqual(["front", "front"]);
  });
});

describe("submit", () => {
  test("opens a photo request, front first, and queues one render per side from the copy's photo", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1);
    const { requestId } = await s.me.mutation(api.catalogPhotos.submit, { copyId, note: "Clean scan" });
    const request = await s.t.run((ctx) => ctx.db.get(requestId));
    expect(request).toMatchObject({ kind: "photo", ownerId: ME.subject, state: "open", subject: { cardId: s.fx.gooden1 }, detail: { sides: ["front", "back"] } });
    const mine = await rows(s);
    expect(mine.map((r) => [r.side, r.status, r.source, r.requestId])).toEqual([
      ["front", "pending", "suggestion", requestId],
      ["back", "pending", "suggestion", requestId],
    ]);
    const queued = await renders(s);
    expect(queued).toHaveLength(2);
    expect(queued.map((f) => (f.args[0] as { from: { kind: string } }).from.kind)).toEqual(["copy", "copy"]);
    expect(await s.me.query(api.catalogPhotos.mySuggestion, { cardId: s.fx.gooden1 })).toEqual({ requestId });
  });

  test("`sides` picks one side", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1);
    const { requestId } = await s.me.mutation(api.catalogPhotos.submit, { copyId, sides: ["back"] });
    expect((await rows(s)).map((r) => r.side)).toEqual(["back"]);
    expect((await s.t.run((ctx) => ctx.db.get(requestId)))?.detail).toEqual({ sides: ["back"] });
  });

  test("only the owner's own copy: another collector's copy is refused, and nothing is written", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1);
    await expect(s.them.mutation(api.catalogPhotos.submit, { copyId })).rejects.toThrow(/isn't in your collection/);
    expect(await rows(s)).toEqual([]);
    expect(await s.t.run((ctx) => ctx.db.query("requests").collect())).toEqual([]);
  });

  test("a private card's copy is refused: only catalog cards take a stock photo", async () => {
    const s = await setup();
    const { privateCardId } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      cardNumber: "7",
      player: "Mike Piazza",
    });
    const copyId = await photographedCopy(s, privateCardId);
    const before = await s.t.run((ctx) => ctx.db.query("requests").collect());
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId })).rejects.toThrow(/Only cards in the catalog/);
    expect(await rows(s)).toEqual([]);
    expect(await s.t.run((ctx) => ctx.db.query("requests").collect())).toEqual(before);
    // The Suggest button's read: a private card id is "no suggestion", not a throw.
    expect(await s.me.query(api.catalogPhotos.mySuggestion, { cardId: privateCardId })).toBeNull();
  });

  test("a copy with no photo (or none on the asked side) is refused", async () => {
    const s = await setup();
    const bare = await photographedCopy(s, s.fx.gooden1, []);
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId: bare })).rejects.toThrow(/Add a photo of your copy first/);
    const frontOnly = await photographedCopy(s, s.fx.strawberry2, ["front"]);
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId: frontOnly, sides: ["back"] })).rejects.toThrow(
      /Add a photo of your copy first/,
    );
    expect(await rows(s)).toEqual([]);
  });

  test("a removed (replaced) copy photo doesn't count as a photo", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1, ["front"]);
    await s.me.mutation(api.copyPhotos.remove, { copyId, side: "front" });
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId })).rejects.toThrow(/Add a photo of your copy first/);
  });

  test("one open request per collector and card, even from a second copy; another collector may still suggest", async () => {
    const s = await setup();
    const a = await photographedCopy(s, s.fx.gooden1);
    const b = await photographedCopy(s, s.fx.gooden1);
    await s.me.mutation(api.catalogPhotos.submit, { copyId: a });
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId: b })).rejects.toThrow(/already suggested/);
    const theirs = await photographedCopy(s, s.fx.gooden1, ["front"], THEM);
    await expect(s.them.mutation(api.catalogPhotos.submit, { copyId: theirs })).resolves.toEqual({
      requestId: expect.any(String),
    });
  });

  test("after a decline the collector may suggest again", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1);
    const { requestId } = await suggestAndRender(s, copyId);
    await s.admin.mutation(api.catalogPhotos.decline, { requestId });
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId })).resolves.toBeTruthy();
  });

  test("allowed when the card already has a stock photo", async () => {
    const s = await setup();
    await upload(s, s.fx.gooden1, "front");
    const copyId = await photographedCopy(s, s.fx.gooden1);
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId })).resolves.toBeTruthy();
  });

  test(`the hourly cap is ${MAX_CATALOG_SUGGESTIONS_PER_HOUR} sides: a two-sided suggestion that would pass it is refused whole`, async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_CATALOG_SUGGESTIONS_PER_HOUR - 1; i++) {
        await ctx.db.insert("catalogCardPhotos", {
          cardId: s.fx.strawberry2,
          side: "front",
          token: `cap${i}`,
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
          status: "submitted",
          since: Date.now(),
          source: "suggestion",
          addedBy: ME.subject,
        });
      }
    });
    const copyId = await photographedCopy(s, s.fx.gooden1);
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId })).rejects.toThrow(/a lot of photo suggestions/);
    expect(await s.t.run((ctx) => ctx.db.query("requests").collect())).toEqual([]);
    // One side still fits.
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId, sides: ["front"] })).resolves.toBeTruthy();
  });

  test("the cap is per collector and per source: another's suggestions and an admin's uploads don't count", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_CATALOG_SUGGESTIONS_PER_HOUR; i++) {
        for (const [addedBy, source] of [
          [THEM.subject, "suggestion"],
          [ME.subject, "upload"],
        ] as const) {
          await ctx.db.insert("catalogCardPhotos", {
            cardId: s.fx.strawberry2,
            side: "front",
            token: `${source}${addedBy}${i}`,
            contentType: "image/jpeg",
            imageBytes: 1,
            thumbBytes: 1,
            status: "pending",
            since: Date.now(),
            source,
            addedBy,
          });
        }
      }
    });
    const copyId = await photographedCopy(s, s.fx.gooden1);
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId })).resolves.toBeTruthy();
  });
});

describe("submit: render tickets (the cap survives a withdraw or a close)", () => {
  const tickets = (s: S) => s.t.run((ctx) => ctx.db.query("photoEditTickets").collect());
  /** The ticket the queued render of `photoId` carries. */
  const ticketOf = async (s: S, photoId: Id<"catalogCardPhotos">) =>
    ((await renders(s)).find((f) => (f.args[0] as { photoId: string }).photoId === photoId)!.args[0] as {
      ticketId: Id<"photoEditTickets">;
    }).ticketId;

  test("each side takes a ticket in the collector's name, carried to its render", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1);
    await s.me.mutation(api.catalogPhotos.submit, { copyId });
    const taken = await tickets(s);
    expect(taken.map((t) => [t.ownerId, t.settledAt])).toEqual([
      [ME.subject, undefined],
      [ME.subject, undefined],
    ]);
    const carried = (await renders(s)).map((f) => (f.args[0] as { ticketId?: string }).ticketId);
    expect(carried.sort()).toEqual(taken.map((t) => t._id).sort());
  });

  test("the render's commit settles its ticket, and so does a commit for a withdrawn row", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1, ["front"]);
    const { requestId } = await s.me.mutation(api.catalogPhotos.submit, { copyId });
    const [row] = await rows(s);
    const ticketId = await ticketOf(s, row._id);
    await s.me.mutation(api.catalogPhotos.withdraw, { requestId });
    expect(await s.t.mutation(internal.catalogPhotos.commitRender, { ...rendered(row._id), ticketId })).toBe(false);
    expect((await tickets(s))[0].settledAt).toEqual(expect.any(Number));
  });

  test("a submit -> withdraw loop, each render landing, hits the hourly render cap though no row is left", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1, ["front"]);
    for (let i = 0; i < MAX_PHOTO_EDIT_RENDERS_PER_HOUR; i++) {
      const { requestId } = await s.me.mutation(api.catalogPhotos.submit, { copyId });
      const [row] = await rows(s);
      const ticketId = await ticketOf(s, row._id);
      await s.me.mutation(api.catalogPhotos.withdraw, { requestId });
      await s.t.mutation(internal.catalogPhotos.commitRender, { ...rendered(row._id), ticketId });
    }
    // The row-counted suggestion cap sees nothing: every row went with its withdraw.
    expect(await rows(s)).toEqual([]);
    const refused = await s.me.mutation(api.catalogPhotos.submit, { copyId }).catch((e: unknown) => e);
    // In a photo's words, never a photo edit's.
    expect(String(refused)).toContain("You've sent a lot of photos this hour. Try again in a bit.");
    expect(String(refused)).not.toContain(PHOTO_EDIT_COPY.tooManyRenders);
    expect(await rows(s)).toEqual([]);
    expect(await tickets(s)).toHaveLength(MAX_PHOTO_EDIT_RENDERS_PER_HOUR);
  });

  test("withdrawn or closed suggestions whose renders haven't landed hit the in-flight cap; nothing is written", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1, ["front"]);
    for (let i = 0; i < MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT; i++) {
      const { requestId } = await s.me.mutation(api.catalogPhotos.submit, { copyId });
      if (i % 2 === 0) await s.me.mutation(api.catalogPhotos.withdraw, { requestId });
      else await s.me.mutation(api.requests.close, { id: requestId });
    }
    expect(await rows(s)).toEqual([]);
    const requestsBefore = await s.t.run((ctx) => ctx.db.query("requests").collect());
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId })).rejects.toThrow(
      CATALOG_PHOTO_COPY.ticketCap.tooManyInFlight,
    );
    expect(await rows(s)).toEqual([]);
    expect(await s.t.run((ctx) => ctx.db.query("requests").collect())).toEqual(requestsBefore);
  });

  test("a two-sided suggestion that would take the last ticket and one more is refused whole", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT - 1; i++) {
        await ctx.db.insert("photoEditTickets", { ownerId: ME.subject, createdAt: Date.now() });
      }
    });
    const copyId = await photographedCopy(s, s.fx.gooden1);
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId })).rejects.toThrow(
      CATALOG_PHOTO_COPY.ticketCap.tooManyInFlight,
    );
    expect(await rows(s)).toEqual([]);
    expect(await tickets(s)).toHaveLength(MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT - 1);
    expect(await s.t.run((ctx) => ctx.db.query("requests").collect())).toEqual([]);
  });

  test("another person's tickets don't count against the collector", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      for (let i = 0; i < MAX_PHOTO_EDIT_RENDERS_PER_HOUR; i++) {
        await ctx.db.insert("photoEditTickets", { ownerId: THEM.subject, createdAt: Date.now() });
      }
    });
    const copyId = await photographedCopy(s, s.fx.gooden1);
    await expect(s.me.mutation(api.catalogPhotos.submit, { copyId })).resolves.toBeTruthy();
  });

  test("a suggested row's placeholder type is JPEG (what the render writes), whatever the copy photo was", async () => {
    const s = await setup();
    const { copyId } = await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 1 } });
    const { photoId } = await s.t.mutation(internal.copyPhotos.reserveUpload, {
      ownerId: ME.subject,
      copyId,
      side: "front",
      contentType: "image/webp",
      imageBytes: 300_000,
      thumbBytes: 20_000,
    });
    await s.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });
    await s.me.mutation(api.catalogPhotos.submit, { copyId });
    const [row] = await rows(s);
    expect(row.contentType).toBe("image/jpeg");
    const [render] = await renders(s);
    expect((render.args[0] as { from: { contentType: string } }).from.contentType).toBe("image/webp");
  });
});

describe("renders", () => {
  test("a suggestion's render lands it as submitted, with its size", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1, ["front"]);
    const { photoIds } = await suggestAndRender(s, copyId);
    expect(await rowOf(s, photoIds[0])).toMatchObject({ status: "submitted", width: 750, height: 1000, imageBytes: 120_000 });
  });

  test("a render for a withdrawn suggestion is told to drop its files", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1, ["front"]);
    const { requestId } = await s.me.mutation(api.catalogPhotos.submit, { copyId });
    const [row] = await rows(s);
    await s.me.mutation(api.catalogPhotos.withdraw, { requestId });
    expect(await s.t.mutation(internal.catalogPhotos.commitRender, rendered(row._id))).toBe(false);
  });

  test("a failed render marks the row failed; approve drops it and takes the side that rendered", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1);
    const { requestId } = await s.me.mutation(api.catalogPhotos.submit, { copyId });
    const [front, back] = await rows(s);
    await s.t.mutation(internal.catalogPhotos.commitRender, rendered(front._id));
    await s.t.mutation(internal.catalogPhotos.failRender, { photoId: back._id });
    expect((await rowOf(s, back._id))?.status).toBe("failed");
    expect(await s.admin.mutation(api.catalogPhotos.approve, { requestId })).toEqual({ sides: 1 });
    expect((await rowOf(s, front._id))?.status).toBe("live");
    expect(await rowOf(s, back._id)).toBeNull();
  });
});

describe("approve", () => {
  test("each submitted side goes live, the side's old stock photo kept as replaced, and the request closes as added", async () => {
    const s = await setup();
    const old = await upload(s, s.fx.gooden1, "front");
    const copyId = await photographedCopy(s, s.fx.gooden1);
    const { requestId, photoIds } = await suggestAndRender(s, copyId);
    expect(await s.admin.mutation(api.catalogPhotos.approve, { requestId, note: "Thanks!" })).toEqual({ sides: 2 });
    expect(await rowOf(s, photoIds[0])).toMatchObject({ status: "live", side: "front", replacesPhotoId: old });
    expect((await rowOf(s, photoIds[1]))?.status).toBe("live");
    expect((await rowOf(s, old))?.status).toBe("replaced");
    const request = await s.t.run((ctx) => ctx.db.get(requestId));
    expect(request).toMatchObject({ state: "closed", resolution: "added" });
    const thread = await s.me.query(api.requests.thread, { id: requestId });
    expect(thread?.messages.at(-1)).toMatchObject({ from: "crew", event: "closed", resolution: "added", body: "Thanks!" });
    // The undo of an approval is the admin's undoReplace.
    await s.admin.mutation(api.catalogPhotos.undoReplace, { photoId: photoIds[0] });
    expect((await rowOf(s, old))?.status).toBe("live");
  });

  test("refused while a side is still rendering (stillMaking), and nothing goes live", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1);
    const { requestId } = await s.me.mutation(api.catalogPhotos.submit, { copyId });
    const [front] = await rows(s);
    await s.t.mutation(internal.catalogPhotos.commitRender, rendered(front._id));
    await expect(s.admin.mutation(api.catalogPhotos.approve, { requestId })).rejects.toThrow(/still being made/);
    expect((await rows(s)).map((r) => r.status).sort()).toEqual(["pending", "submitted"]);
    expect((await s.t.run((ctx) => ctx.db.get(requestId)))?.state).toBe("open");
  });

  test("refused when every side failed (nothingToApprove)", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1, ["front"]);
    const { requestId } = await s.me.mutation(api.catalogPhotos.submit, { copyId });
    const [front] = await rows(s);
    await s.t.mutation(internal.catalogPhotos.failRender, { photoId: front._id });
    await expect(s.admin.mutation(api.catalogPhotos.approve, { requestId })).rejects.toThrow(/no photo left to approve/);
    expect((await s.t.run((ctx) => ctx.db.get(requestId)))?.state).toBe("open");
  });

  test("refused a second time (alreadyAdded)", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1, ["front"]);
    const { requestId } = await suggestAndRender(s, copyId);
    await s.admin.mutation(api.catalogPhotos.approve, { requestId });
    await expect(s.admin.mutation(api.catalogPhotos.approve, { requestId })).rejects.toThrow(/stock photo now/);
  });

  test("refused for another kind of request, or a gone card", async () => {
    const s = await setup();
    const { requestId: cardRequest } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      cardNumber: "7",
      player: "Mike Piazza",
    });
    await expect(s.admin.mutation(api.catalogPhotos.approve, { requestId: cardRequest })).rejects.toThrow(/isn't there anymore/);
    const copyId = await photographedCopy(s, s.fx.strawberry2, ["front"]);
    const { requestId } = await suggestAndRender(s, copyId);
    await s.t.run(async (ctx) => {
      await ctx.db.delete((await ctx.db.query("collectionCopies").collect()).find((c) => c._id === copyId)!._id);
      await ctx.db.delete(s.fx.strawberry2);
    });
    await expect(s.admin.mutation(api.catalogPhotos.approve, { requestId })).rejects.toThrow(/isn't in the catalog anymore/);
  });
});

describe("decline and withdraw", () => {
  test("decline deletes the rows now, schedules their files' delete, and closes as declined with the note", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1);
    const { requestId } = await suggestAndRender(s, copyId);
    const tokens = (await rows(s)).map((r) => r.token);
    await s.admin.mutation(api.catalogPhotos.decline, { requestId, note: "Too blurry" });
    expect(await rows(s)).toEqual([]);
    const keys = await deletedKeys(s);
    for (const token of tokens) {
      expect(keys).toContain(catalogPhotoObjectKey(token, "image", "image/jpeg"));
      expect(keys).toContain(catalogPhotoObjectKey(token, "thumb", "image/jpeg"));
    }
    expect(await s.t.run((ctx) => ctx.db.get(requestId))).toMatchObject({ state: "closed", resolution: "declined" });
    const thread = await s.me.query(api.requests.thread, { id: requestId });
    expect(thread?.messages.at(-1)).toMatchObject({ resolution: "declined", body: "Too blurry" });
  });

  test("decline is refused once approved, and leaves the live photo alone", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1, ["front"]);
    const { requestId, photoIds } = await suggestAndRender(s, copyId);
    await s.admin.mutation(api.catalogPhotos.approve, { requestId });
    await expect(s.admin.mutation(api.catalogPhotos.decline, { requestId })).rejects.toThrow(/isn't waiting anymore/);
    expect((await rowOf(s, photoIds[0]))?.status).toBe("live");
  });

  test("withdraw deletes the rows (pending ones too), their files, the request and its thread", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1);
    const { requestId } = await s.me.mutation(api.catalogPhotos.submit, { copyId, note: "hi" });
    const tokens = (await rows(s)).map((r) => r.token);
    await s.me.mutation(api.catalogPhotos.withdraw, { requestId });
    expect(await rows(s)).toEqual([]);
    expect(await s.t.run((ctx) => ctx.db.get(requestId))).toBeNull();
    expect(await s.t.run((ctx) => ctx.db.query("requestMessages").collect())).toEqual([]);
    const keys = await deletedKeys(s);
    for (const token of tokens) expect(keys).toContain(catalogPhotoObjectKey(token, "image", "image/jpeg"));
  });

  test("withdraw is the owner's only, and refused once approved", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.gooden1, ["front"]);
    const { requestId, photoIds } = await suggestAndRender(s, copyId);
    await expect(s.them.mutation(api.catalogPhotos.withdraw, { requestId })).rejects.toThrow(/isn't one of yours/);
    await s.admin.mutation(api.catalogPhotos.approve, { requestId });
    await expect(s.me.mutation(api.catalogPhotos.withdraw, { requestId })).rejects.toThrow(/nothing to withdraw/);
    expect((await rowOf(s, photoIds[0]))?.status).toBe("live");
  });
});

describe("the sweep", () => {
  const OLD = () => Date.now() - CATALOG_PHOTO_HOLD_MS - 1;

  test("deletes pending, replaced and failed rows over an hour old, with their files; live and fresh rows stay", async () => {
    const s = await setup();
    const stale = {
      pending: await insertStock(s, s.fx.gooden1, "front", { status: "pending", since: OLD() }),
      replaced: await insertStock(s, s.fx.gooden1, "front", { status: "replaced", since: OLD() }),
      failed: await insertStock(s, s.fx.gooden1, "back", { status: "failed", since: OLD(), source: "suggestion" }),
    };
    const keep = [
      await insertStock(s, s.fx.gooden1, "front", { status: "live", since: OLD() }),
      await insertStock(s, s.fx.gooden1, "back", { status: "replaced" }),
      await insertStock(s, s.fx.strawberry2, "front", { status: "pending" }),
      await insertStock(s, s.fx.strawberry2, "back", { status: "failed" }),
    ];
    expect(await s.t.mutation(internal.catalogPhotos.sweepCatalogPhotos, {})).toEqual({
      pending: 1,
      replaced: 1,
      failed: 1,
      orphaned: 0,
    });
    for (const id of Object.values(stale)) expect(await rowOf(s, id)).toBeNull();
    for (const id of keep) expect(await rowOf(s, id)).not.toBeNull();
    expect(await deletedKeys(s)).toHaveLength(6);
  });

  test("deletes submitted rows whose request is gone or closed, and keeps those of an open request", async () => {
    const s = await setup();
    const open = await suggestAndRender(s, await photographedCopy(s, s.fx.gooden1, ["front"]));
    const closed = await suggestAndRender(s, await photographedCopy(s, s.fx.strawberry2, ["front"]));
    // A close by a path that didn't clean up after itself: written straight in.
    await s.t.run((ctx) => ctx.db.patch(closed.requestId, { state: "closed" }));
    const noRequest = await insertStock(s, s.fx.gooden1, "back", { status: "submitted", source: "suggestion" });
    const swept = await s.t.mutation(internal.catalogPhotos.sweepCatalogPhotos, {});
    expect(swept.orphaned).toBe(2);
    expect((await rowOf(s, open.photoIds[0]))?.status).toBe("submitted");
    expect(await rowOf(s, closed.photoIds[0])).toBeNull();
    expect(await rowOf(s, noRequest)).toBeNull();
  });

  test("deletes a submitted row whose card is gone, even with its request still open, with its files", async () => {
    const s = await setup();
    const keep = await suggestAndRender(s, await photographedCopy(s, s.fx.gooden1, ["front"]));
    const gone = await suggestAndRender(s, await photographedCopy(s, s.fx.strawberry2, ["front"]));
    const token = (await rowOf(s, gone.photoIds[0]))!.token;
    await s.t.run((ctx) => ctx.db.delete(s.fx.strawberry2));
    expect((await s.t.run((ctx) => ctx.db.get(gone.requestId)))?.state).toBe("open");
    const swept = await s.t.mutation(internal.catalogPhotos.sweepCatalogPhotos, {});
    expect(swept.orphaned).toBe(1);
    expect(await rowOf(s, gone.photoIds[0])).toBeNull();
    expect((await rowOf(s, keep.photoIds[0]))?.status).toBe("submitted");
    expect(await deletedKeys(s)).toContain(catalogPhotoObjectKey(token, "image", "image/jpeg"));
  });

  test("a stale pending card-request row takes its upload with it", async () => {
    const s = await setup();
    const storageId = await s.t.run((ctx) => ctx.storage.store(new Blob(["x"], { type: "image/jpeg" })));
    await insertStock(s, s.fx.gooden1, "front", { status: "pending", since: OLD(), source: "cardRequest", fromStorageId: storageId });
    await s.t.mutation(internal.catalogPhotos.sweepCatalogPhotos, {});
    expect(await s.t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
  });

  test("the hourly copy-photo sweep schedules this one", async () => {
    const s = await setup();
    await s.t.mutation(internal.copyPhotos.sweepCopyPhotos, {});
    expect((await scheduled(s)).map((f) => f.name)).toContain("catalogPhotos:sweepCatalogPhotos");
  });
});

describe("who is handed which token", () => {
  const R2_ENV = {
    R2_ENDPOINT: "https://acct.r2.cloudflarestorage.com",
    R2_BUCKET: "photos",
    R2_ACCESS_KEY_ID: "AKIDEXAMPLE",
    R2_SECRET_ACCESS_KEY: "secret",
  };

  test("a submitted suggestion's token reaches its submitter and admins only, never another collector or a signed-out read", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.strawberry2, ["front"]);
    const { requestId, photoIds } = await suggestAndRender(s, copyId);
    const token = (await rowOf(s, photoIds[0]))!.token;
    // The submitter's thread and the crew's review carry it.
    const mine = await s.me.query(api.catalogPhotos.suggestion, { requestId });
    expect(mine?.sides[0].imageUrl).toContain(token);
    const review = await s.admin.query(api.catalogPhotos.review, { requestId });
    expect(review?.sides[0].thumbUrl).toContain(token);
    // Nobody else's read does.
    expect(await s.them.query(api.catalogPhotos.suggestion, { requestId })).toBeNull();
    expect(await s.them.query(api.catalogPhotos.mySuggestion, { cardId: s.fx.strawberry2 })).toBeNull();
    const reads = [
      await s.them.query(api.copyPhotos.cardPhotos, { cardIds: [s.fx.strawberry2] }),
      await s.t.query(api.copyPhotos.cardPhotos, { cardIds: [s.fx.strawberry2] }),
      await s.admin.query(api.catalogPhotos.forCards, { cardIds: [s.fx.strawberry2] }),
    ];
    for (const read of reads) expect(JSON.stringify(read)).not.toContain(token);
    // ...nor the submitter's own card face: it isn't the card's photo yet.
    const myFace = await s.me.query(api.copyPhotos.cardPhotos, { cardIds: [s.fx.strawberry2] });
    expect(JSON.stringify(myFace)).not.toContain(token);
  });

  test("once approved the token is the card's, shown to anyone", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.strawberry2, ["front"]);
    const { requestId, photoIds } = await suggestAndRender(s, copyId);
    await s.admin.mutation(api.catalogPhotos.approve, { requestId });
    const token = (await rowOf(s, photoIds[0]))!.token;
    const [signedOut] = await s.t.query(api.copyPhotos.cardPhotos, { cardIds: [s.fx.strawberry2] });
    expect(signedOut).toMatchObject({ source: "catalog" });
    expect(signedOut.front?.imageUrl).toContain(token);
  });

  test("a declined suggestion's thread no longer shows the photo", async () => {
    const s = await setup();
    const copyId = await photographedCopy(s, s.fx.strawberry2, ["front"]);
    const { requestId } = await suggestAndRender(s, copyId);
    await s.admin.mutation(api.catalogPhotos.decline, { requestId });
    expect(await s.me.query(api.catalogPhotos.suggestion, { requestId })).toMatchObject({ status: "declined", sides: [] });
  });

  test("the redirect serves live and submitted tokens, 404 for pending, replaced, failed, unknown and malformed", async () => {
    for (const [k, val] of Object.entries(R2_ENV)) vi.stubEnv(k, val);
    const s = await setup();
    const tokenOf = async (status: Row["status"]) => (await rowOf(s, await insertStock(s, s.fx.gooden1, "front", { status })))!.token;
    const served = { live: await tokenOf("live"), submitted: await tokenOf("submitted") };
    const refused = {
      pending: await tokenOf("pending"),
      replaced: await tokenOf("replaced"),
      failed: await tokenOf("failed"),
      unknown: "f".repeat(32),
    };
    for (const token of Object.values(served)) {
      const res = await s.t.fetch(`/catalog-photo/${token}/thumb`, { method: "GET" });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toContain(`catalog-photos/${token}/thumb.jpg`);
    }
    for (const token of Object.values(refused)) {
      expect((await s.t.fetch(`/catalog-photo/${token}/image`, { method: "GET" })).status).toBe(404);
    }
    for (const path of [
      `/catalog-photo/${served.live}/full`,
      `/catalog-photo/${served.live.toUpperCase()}/image`,
      `/catalog-photo/${served.live}/image/extra`,
      "/catalog-photo/../x/image",
    ]) {
      expect((await s.t.fetch(path, { method: "GET" })).status).toBe(404);
    }
  });

  test("forCards is capped, and leaves out a card with no photo", async () => {
    const s = await setup();
    await upload(s, s.fx.gooden1, "back");
    const out = await s.admin.query(api.catalogPhotos.forCards, { cardIds: [s.fx.gooden1, s.fx.strawberry2, s.fx.gooden1] });
    expect(out.map((e) => e.cardId)).toEqual([s.fx.gooden1]);
    await expect(
      s.admin.query(api.catalogPhotos.forCards, { cardIds: new Array(101).fill(s.fx.gooden1) }),
    ).rejects.toThrow(/at most 100 cards/);
  });

  test("review and suggestion read a bad id, or another kind's, as null", async () => {
    const s = await setup();
    const { requestId: cardRequest } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      cardNumber: "7",
      player: "Mike Piazza",
    });
    expect(await s.admin.query(api.catalogPhotos.review, { requestId: "nope" })).toBeNull();
    expect(await s.admin.query(api.catalogPhotos.review, { requestId: cardRequest })).toBeNull();
    expect(await s.me.query(api.catalogPhotos.suggestion, { requestId: cardRequest })).toBeNull();
  });
});

describe("a card's delete takes its stock photos (cardRowDelete.removeCardRow)", () => {
  test("every row of the card, any status, with its files; another card's rows stay", async () => {
    const s = await setup();
    const mine = [
      await insertStock(s, s.fx.strawberry2, "front"),
      await insertStock(s, s.fx.strawberry2, "front", { status: "replaced" }),
      await insertStock(s, s.fx.strawberry2, "back", { status: "submitted", source: "suggestion" }),
      await insertStock(s, s.fx.strawberry2, "back", { status: "pending", source: "edit" }),
      await insertStock(s, s.fx.strawberry2, "back", { status: "failed", source: "suggestion" }),
    ];
    const other = await insertStock(s, s.fx.gooden1, "front");
    const removed = await s.t.run(async (ctx) => {
      const card = (await ctx.db.get(s.fx.strawberry2))!;
      return await removeCardRow(ctx as never, card, createCardCountLedger());
    });
    expect([...removed.catalogPhotoIds].sort()).toEqual([...mine].sort());
    for (const id of mine) expect(await rowOf(s, id)).toBeNull();
    expect(await rowOf(s, other)).not.toBeNull();
    expect(await deletedKeys(s)).toHaveLength(10);
  });

  /** `n` replaced rows on strawberry2, written straight in. */
  const manyRows = (s: S, n: number) =>
    s.t.run(async (ctx) => {
      for (let i = 0; i < n; i++) {
        await ctx.db.insert("catalogCardPhotos", {
          cardId: s.fx.strawberry2,
          side: "front",
          token: newToken(),
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
          status: "replaced",
          since: Date.now(),
          source: "upload",
          addedBy: ADMIN.subject,
        });
      }
    });
  const sweepsQueued = async (s: S) =>
    (await scheduled(s)).filter((f) => f.name === "catalogPhotos:sweepPhotosOfDeletedCard" && f.state.kind === "pending");
  const removeStrawberry = (s: S) =>
    s.t.run(async (ctx) => removeCardRow(ctx as never, (await ctx.db.get(s.fx.strawberry2))!, createCardCountLedger()));
  const cardRows = async (s: S) => (await rows(s)).filter((r) => r.cardId === s.fx.strawberry2);

  test(`exactly ${CARD_ROWS_CAP} rows all go in the delete, with no continuation`, async () => {
    const s = await setup();
    await manyRows(s, CARD_ROWS_CAP);
    const removed = await removeStrawberry(s);
    expect(removed.catalogPhotoIds).toHaveLength(CARD_ROWS_CAP);
    expect(removed.catalogPhotoSweepScheduled).toBe(false);
    expect(await cardRows(s)).toEqual([]);
    expect(await sweepsQueued(s)).toEqual([]);
  });

  test(`past ${CARD_ROWS_CAP} rows the rest go by a continuation that pages itself until none are left`, async () => {
    const s = await setup();
    await manyRows(s, 2 * CARD_ROWS_CAP + 1);
    const other = await insertStock(s, s.fx.gooden1, "front");
    const removed = await removeStrawberry(s);
    expect(removed.catalogPhotoIds).toHaveLength(CARD_ROWS_CAP);
    expect(removed.catalogPhotoSweepScheduled).toBe(true);
    expect(await cardRows(s)).toHaveLength(CARD_ROWS_CAP + 1);
    const [first] = await sweepsQueued(s);
    expect(first.args[0]).toEqual({ cardId: s.fx.strawberry2 });
    // Run each page by hand, as the scheduler would.
    await s.t.mutation(internal.catalogPhotos.sweepPhotosOfDeletedCard, { cardId: s.fx.strawberry2 });
    expect(await cardRows(s)).toHaveLength(1);
    expect(await sweepsQueued(s)).toHaveLength(2);
    await s.t.mutation(internal.catalogPhotos.sweepPhotosOfDeletedCard, { cardId: s.fx.strawberry2 });
    expect(await cardRows(s)).toEqual([]);
    expect(await sweepsQueued(s)).toHaveLength(2);
    expect(await rowOf(s, other)).not.toBeNull();
    // Every row's two files were queued for delete.
    expect(await deletedKeys(s)).toHaveLength(2 * (2 * CARD_ROWS_CAP + 1));
  });

  test("a card with no stock photo schedules no file delete", async () => {
    const s = await setup();
    const removed = await s.t.run(async (ctx) => {
      const card = (await ctx.db.get(s.fx.strawberry2))!;
      return await removeCardRow(ctx as never, card, createCardCountLedger());
    });
    expect(removed.catalogPhotoIds).toEqual([]);
    expect(await deletedKeys(s)).toEqual([]);
  });
});

describe("the resets (lib/catalogPhotoRows)", () => {
  const stored = (s: S, id: Id<"_storage">) => s.t.run((ctx) => ctx.db.system.get(id));
  const tokenOf = async (s: S, id: Id<"catalogCardPhotos">) => (await rowOf(s, id))!.token;

  describe("dropUserSuggestions (the per-account test reset)", () => {
    test("removes the user's suggestions not taken into the catalog, with their files", async () => {
      const s = await setup();
      const upload = await s.t.run((ctx) => ctx.storage.store(new Blob(["x"], { type: "image/jpeg" })));
      const gone = [
        await insertStock(s, s.fx.gooden1, "front", { source: "suggestion", addedBy: ME.subject, status: "submitted" }),
        await insertStock(s, s.fx.gooden1, "back", { source: "suggestion", addedBy: ME.subject, status: "pending", fromStorageId: upload }),
        await insertStock(s, s.fx.strawberry2, "front", { source: "suggestion", addedBy: ME.subject, status: "failed" }),
        await insertStock(s, s.fx.strawberry2, "back", { source: "suggestion", addedBy: ME.subject, status: "replaced" }),
      ];
      const tokens = await Promise.all(gone.map((id) => tokenOf(s, id)));
      const dropped = await s.t.run((ctx) => dropUserSuggestions(ctx as never, ME.subject));
      expect(dropped).toBe(4);
      for (const id of gone) expect(await rowOf(s, id)).toBeNull();
      expect(await stored(s, upload)).toBeNull();
      const keys = await deletedKeys(s);
      for (const token of tokens) {
        expect(keys).toContain(catalogPhotoObjectKey(token, "image", "image/jpeg"));
        expect(keys).toContain(catalogPhotoObjectKey(token, "thumb", "image/jpeg"));
      }
    });

    test("keeps the user's approved (live) suggestion, other users' suggestions and the user's other sources", async () => {
      const s = await setup();
      const live = await insertStock(s, s.fx.gooden1, "front", { source: "suggestion", addedBy: ME.subject, status: "live" });
      const theirs = await insertStock(s, s.fx.gooden1, "back", { source: "suggestion", addedBy: THEM.subject, status: "submitted" });
      const ownUpload = await insertStock(s, s.fx.strawberry2, "front", { source: "upload", addedBy: ME.subject, status: "replaced" });
      const dropped = await s.t.run((ctx) => dropUserSuggestions(ctx as never, ME.subject));
      expect(dropped).toBe(0);
      for (const id of [live, theirs, ownUpload]) expect(await rowOf(s, id)).not.toBeNull();
      expect(await deletedKeys(s)).toEqual([]);
    });

    test("the per-account reset (testing.resetMyTestStateRows) runs it", async () => {
      const s = await setup();
      const mine = await insertStock(s, s.fx.gooden1, "front", { source: "suggestion", addedBy: ME.subject, status: "submitted" });
      const live = await insertStock(s, s.fx.gooden1, "back", { source: "suggestion", addedBy: ME.subject, status: "live" });
      const theirs = await insertStock(s, s.fx.strawberry2, "front", { source: "suggestion", addedBy: THEM.subject, status: "submitted" });
      vi.stubEnv("TESTING_RESET_SECRET", "test-secret");
      await s.t.mutation(internal.testing.resetMyTestStateRows, { userId: ME.subject });
      expect(await rowOf(s, mine)).toBeNull();
      expect(await rowOf(s, live)).not.toBeNull();
      expect(await rowOf(s, theirs)).not.toBeNull();
    });
  });

  describe("drainCatalogPhotos and selectorOptions.resetCatalogCardPhotosBatch (the global reset)", () => {
    /** `selectorOptions.ts`'s private `RESET_BATCH_SIZE`, pinned by its consequence below. */
    const RESET_BATCH = 500;
    const many = (s: S, n: number, over: Partial<Omit<Row, "_id" | "_creationTime">> = {}) =>
      s.t.run(async (ctx) => {
        for (let i = 0; i < n; i++) {
          await ctx.db.insert("catalogCardPhotos", {
            cardId: i % 2 === 0 ? s.fx.gooden1 : s.fx.strawberry2,
            side: "front",
            token: newToken(),
            contentType: "image/jpeg",
            imageBytes: 1,
            thumbBytes: 1,
            status: (["live", "pending", "submitted", "replaced", "failed"] as const)[i % 5],
            since: Date.now(),
            source: "upload",
            addedBy: ADMIN.subject,
            ...over,
          });
        }
      });
    const drain = (s: S, batch: number) =>
      s.t.run((ctx) => drainCatalogPhotos(ctx as never, batch));
    const resetBatch = (s: S) => s.t.mutation(internal.selectorOptions.resetCatalogCardPhotosBatch, {});

    test("drainCatalogPhotos deletes one batch of rows, any status, and queues their files", async () => {
      const s = await setup();
      await many(s, 7);
      expect(await drain(s, 5)).toBe(5);
      expect(await rows(s)).toHaveLength(2);
      expect(await deletedKeys(s)).toHaveLength(10);
      expect(await drain(s, 5)).toBe(2);
      expect(await rows(s)).toEqual([]);
      expect(await drain(s, 5)).toBe(0);
      expect(await deletedKeys(s)).toHaveLength(14);
    });

    test("drainCatalogPhotos deletes the upload a pending card-request row still held", async () => {
      const s = await setup();
      const upload = await s.t.run((ctx) => ctx.storage.store(new Blob(["x"], { type: "image/jpeg" })));
      await insertStock(s, s.fx.gooden1, "front", { status: "pending", source: "cardRequest", fromStorageId: upload });
      expect(await drain(s, 5)).toBe(1);
      expect(await stored(s, upload)).toBeNull();
    });

    test("the reset batch refuses on an unarmed deployment and deletes nothing", async () => {
      const s = await setup();
      await many(s, 1);
      await expect(resetBatch(s)).rejects.toThrow(/not armed/);
      expect(await rows(s)).toHaveLength(1);
    });

    test(`the reset batch with ${RESET_BATCH - 1} rows deletes them all and says no more`, async () => {
      const s = await setup();
      vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
      await many(s, RESET_BATCH - 1);
      expect(await resetBatch(s)).toEqual({ deleted: RESET_BATCH - 1, hasMore: false });
      expect(await rows(s)).toEqual([]);
      expect(await deletedKeys(s)).toHaveLength(2 * (RESET_BATCH - 1));
    });

    test(`the reset batch with exactly ${RESET_BATCH} rows takes them all and asks once more; that pass is empty`, async () => {
      const s = await setup();
      vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
      await many(s, RESET_BATCH);
      expect(await resetBatch(s)).toEqual({ deleted: RESET_BATCH, hasMore: true });
      expect(await rows(s)).toEqual([]);
      expect(await resetBatch(s)).toEqual({ deleted: 0, hasMore: false });
    });

    test(`the reset batch with ${RESET_BATCH + 1} rows leaves one for the next pass`, async () => {
      const s = await setup();
      vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
      await many(s, RESET_BATCH + 1);
      expect(await resetBatch(s)).toEqual({ deleted: RESET_BATCH, hasMore: true });
      expect(await rows(s)).toHaveLength(1);
      expect(await resetBatch(s)).toEqual({ deleted: 1, hasMore: false });
      expect(await rows(s)).toEqual([]);
      expect(await deletedKeys(s)).toHaveLength(2 * (RESET_BATCH + 1));
    });
  });
});
