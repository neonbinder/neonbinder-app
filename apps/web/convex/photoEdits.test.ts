/**
 * NEO-481 — hand photo edits (turn + crop), end to end through the actions:
 * which source a photo opens on, the reserve's guards and caps, the version
 * race, the asynchronous render and its commit (re-read by the first-read
 * rule, a failed photo rescued), an original that ages out mid-save writing
 * nothing, and a saved copy's edit replacing its live photo (and its Undo).
 *
 * The preprocess service and R2 are a stubbed `fetch`; the placeholder bucket
 * is a fake Storage client; every row is real.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import * as copyPhotos from "./copyPhotos";
import {
  MAX_COPY_PHOTO_EDITS_PER_HOUR,
  MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT,
  MAX_PHOTO_EDIT_RENDERS_PER_HOUR,
  PHOTO_AUTO_CROP_STALE_MS,
  PHOTO_EDIT_RENDER_STALE_MS,
  PHOTO_EDIT_TICKET_WINDOW_MS,
  PLACEHOLDER_MAX_IMAGE_EDITS,
} from "./lib/photoEdit";
import { PHOTO_EDIT_COPY } from "./photoEditRows";
import { heavyPreprocessPool } from "./placeholderHeavyPool";
import schema from "./schema";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const OWNER = "user_editOwner01";
const OTHER = "user_editOther02";
const JOB = "3f2504e0-4f89-11d3-9a0c-0305e82c3302";
const FRONT = 4;
const BACK = 5;

const padded = (i: number) => String(i).padStart(4, "0");
const PREFIX = `placeholders/${OWNER}/${JOB}`;
const extractedKey = (i: number, ext = "jpg") => `${PREFIX}/extracted/${padded(i)}.${ext}`;
const editKey = (i: number, version: number) => `${PREFIX}/output/edits/${padded(i)}/${version}.jpg`;
const editSizeKey = (i: number, version: number, size: "image" | "thumb") =>
  `${PREFIX}/output/edits/${padded(i)}/${version}/${size}.jpg`;

const jpeg = (label: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(label)]);

/** The placeholder bucket. */
let bucket: Map<string, Buffer>;

vi.mock("@google-cloud/storage", () => {
  class FakeFile {
    constructor(private name: string) {}
    async download(options: { start?: number; end?: number }) {
      const bytes = bucket.get(this.name);
      if (!bytes) throw Object.assign(new Error("No such object"), { code: 404 });
      return [bytes.subarray(options.start, options.end === undefined ? undefined : options.end + 1)];
    }
    async exists() {
      return [bucket.has(this.name)];
    }
    async getSignedUrl(options: { expires: number }) {
      signedExpiries.push(options.expires);
      return [`https://storage.example/${this.name}`];
    }
  }
  class FakeStorage {
    bucket() {
      return { file: (name: string) => new FakeFile(name) };
    }
  }
  return { Storage: FakeStorage };
});

type ScanRender = {
  job_id: string;
  user_id: string;
  entry_index: number;
  version: number;
  classify: boolean;
  edit: { turns: number; crop: null | Record<string, number> };
};

let scanRenders: ScanRender[];
let bytesRenders: Array<{ edit: unknown; imageBytes: number }>;
/** NEO-381 — each bytes render's `size` form field (null: none sent). */
let bytesRenderSizes: Array<FormDataEntryValue | null>;
let puts: Array<{ key: string; body: string }>;
let r2Gets: string[];
let warmups: number;
let signedExpiries: number[];
let onScanRender: (body: ScanRender) => Response;
/** NEO-988 — each `/auto-crop` call: which service, the photo's size, and any `baseline` field. */
let autoCrops: Array<{ service: "fast" | "heavy"; imageBytes: number; baseline: string | null }>;
let onAutoCrop: (service: "fast" | "heavy") => Response | Promise<Response>;
/** Runs before each R2 PUT is stored; a `Response` is answered in its place. */
let onPut: (key: string) => Promise<Response | void> | Response | void;

const BASELINE = { rotation_degrees: 90, confidence: 0.8, text_count: 12 };
const autoCropped = () =>
  json(200, {
    needs_escalation: false,
    baseline: null,
    outcome: "cropped",
    source: "stored",
    content_type: "image/jpeg",
    image: { width: 1600, height: 1200, size_bytes: 12, data_b64: jpeg("auto-image").toString("base64") },
    thumb: { width: 360, height: 270, size_bytes: 12, data_b64: jpeg("auto-thumb").toString("base64") },
  });
const autoAnswer = (outcome: "already_cropped" | "not_found") =>
  json(200, { needs_escalation: false, baseline: null, outcome, source: null, content_type: null, image: null, thumb: null });
const autoEscalate = () =>
  json(200, { needs_escalation: true, baseline: BASELINE, outcome: null, source: null, content_type: null, image: null, thumb: null });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The service's scan form: writes the render and its sizes, answers with the re-read. */
function renderOk(read: Record<string, unknown> = {}) {
  return (body: ScanRender) => {
    bucket.set(editKey(body.entry_index, body.version), jpeg("full"));
    bucket.set(editSizeKey(body.entry_index, body.version, "image"), jpeg(`image-v${body.version}`));
    bucket.set(editSizeKey(body.entry_index, body.version, "thumb"), jpeg(`thumb-v${body.version}`));
    const photo = (width: number) => ({ width, height: width, size_bytes: 10, data_b64: null });
    return json(200, {
      content_type: "image/jpeg",
      version: body.version,
      crop: photo(1000),
      image: photo(1600),
      thumb: photo(360),
      ...(body.classify ? { classified: true, ...read } : { classified: false, players: [] }),
    });
  };
}

beforeEach(() => {
  bucket = new Map([
    [extractedKey(FRONT), jpeg("original-front")],
    [extractedKey(BACK, "png"), Buffer.from("original-back")],
  ]);
  scanRenders = [];
  bytesRenders = [];
  bytesRenderSizes = [];
  puts = [];
  r2Gets = [];
  warmups = 0;
  signedExpiries = [];
  autoCrops = [];
  onAutoCrop = autoCropped;
  onPut = () => {};
  onScanRender = renderOk({
    players: ["Dwight Gooden"],
    team: "Mets",
    card_number: "7",
    side: "back",
    text_count: 3,
    dhash: "0123456789abcdef",
    orient_confidence: 0.9,
  });
  vi.stubEnv("GCS_PLACEHOLDER_BUCKET", "scans");
  vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS_B64", Buffer.from("{}").toString("base64"));
  vi.stubEnv("NEONBINDER_PREPROCESS_URL", "http://localhost:8081");
  vi.stubEnv("NEONBINDER_PREPROCESS_FAST_URL", "");
  vi.stubEnv("R2_ENDPOINT", "https://acct.r2.example");
  vi.stubEnv("R2_BUCKET", "photos");
  vi.stubEnv("R2_ACCESS_KEY_ID", "AKIDEXAMPLE");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", (async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname === "/warmup") {
      warmups += 1;
      return json(200, { status: "warm" });
    }
    if (url.pathname === "/auto-crop") {
      const form = await request.formData();
      const baseline = form.get("baseline");
      const service = url.port === "8082" ? "fast" : "heavy";
      autoCrops.push({
        service,
        imageBytes: (form.get("image") as Blob).size,
        baseline: baseline === null ? null : String(baseline),
      });
      return onAutoCrop(service);
    }
    if (url.pathname === "/render-edit") {
      if ((request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
        const form = await request.formData();
        const image = form.get("image") as Blob;
        bytesRenders.push({ edit: JSON.parse(String(form.get("edit"))), imageBytes: image.size });
        bytesRenderSizes.push(form.get("size"));
        return json(200, {
          image: { width: 1600, height: 1200, size_bytes: 15, data_b64: jpeg("edited-image").toString("base64") },
          thumb: { width: 360, height: 270, size_bytes: 15, data_b64: jpeg("edited-thumb").toString("base64") },
          content_type: "image/jpeg",
        });
      }
      const body = (await request.json()) as ScanRender;
      scanRenders.push(body);
      return onScanRender(body);
    }
    if (url.host === "acct.r2.example") {
      const key = decodeURIComponent(url.pathname.replace(/^\/photos\//, ""));
      if (request.method === "PUT") {
        const instead = await onPut(key);
        if (instead) return instead;
        puts.push({ key, body: await request.text() });
        return new Response(null, { status: 200 });
      }
      r2Gets.push(key);
      const body = jpeg("stored-photo");
      return new Response(body, { status: 200, headers: { "content-length": String(body.byteLength) } });
    }
    throw new Error(`unexpected fetch ${url.toString()}`);
  }) as unknown as typeof fetch);
});

let harnesses: Array<ReturnType<typeof convexTest>> = [];
afterEach(async () => {
  for (const t of harnesses) {
    await drainScheduled(t);
    // NEO-988: an auto crop's deadline is scheduled minutes out; nothing drains it.
    await cancelScheduled(t);
  }
  harnesses = [];
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type ImageFields = Partial<Doc<"placeholderImages">>;
const DONE_FRONT: ImageFields = {
  status: "done",
  side: "front",
  players: ["Doc Gooden"],
  textCount: 5,
  rotationDegrees: 90,
  autoCrop: { cx: 500, cy: 700, w: 800, h: 1100, angle: 2, srcW: 1000, srcH: 1400 },
  settledAt: 1,
};
const DONE_BACK: ImageFields = { status: "done", side: "back", players: ["Doc Gooden"], textCount: 80, settledAt: 1 };

const EDIT = {
  turns: 1 as const,
  crop: { cx: 500, cy: 700, w: 600, h: 900, angle: -10, srcW: 1000, srcH: 1400 },
};

async function world(
  opts: {
    front?: ImageFields;
    job?: Partial<Doc<"placeholderJobs">>;
    match?: Partial<Doc<"intakeMatches">> | null;
  } = {},
) {
  const t = convexTest(schema, modules);
  harnesses.push(t);
  const fx = await seedCollectionCatalog(t);
  const front = { ...DONE_FRONT, ...opts.front };
  const ids = await t.run(async (ctx) => {
    await ctx.db.insert("placeholderJobs", {
      jobId: JOB,
      userId: OWNER,
      objectPath: `${PREFIX}/`,
      createdAt: 0,
      mode: "stream",
      status: "succeeded",
      totalImages: 2,
      processedImages: front.status === "failed" ? 1 : 2,
      failedImages: front.status === "failed" ? 1 : 0,
      ...opts.job,
    });
    const frontId = await ctx.db.insert("placeholderImages", {
      jobId: JOB,
      userId: OWNER,
      entryIndex: FRONT,
      originalName: "front.jpg",
      status: "done",
      ...front,
    });
    await ctx.db.insert("placeholderImages", {
      jobId: JOB,
      userId: OWNER,
      entryIndex: BACK,
      originalName: "back.png",
      status: "done",
      ...DONE_BACK,
    });
    const homeId = await ctx.db.insert("collectionContainers", {
      ownerId: OWNER,
      kind: "box",
      name: "For sale",
      lastUpdated: 0,
    });
    const runId = await ctx.db.insert("intakeRuns", {
      userId: OWNER,
      jobId: JOB,
      homeId,
      variantId: fx.baseId,
      createdAt: 0,
      lastActivityAt: 0,
    });
    const pairId = await ctx.db.insert("placeholderPairs", {
      jobId: JOB,
      userId: OWNER,
      frontIndex: FRONT,
      backIndex: BACK,
      confidence: "exact",
      mechanism: "adjacency",
      score: 1,
    });
    const matchId =
      opts.match === null
        ? null
        : await ctx.db.insert("intakeMatches", {
            runId,
            userId: OWNER,
            pairId,
            frontIndex: FRONT,
            backIndex: BACK,
            readKey: "x",
            confidence: 1,
            band: "matched",
            reason: "numberAndPlayer",
            candidates: [],
            variations: [],
            ...opts.match,
          });
    return { frontId, runId, pairId, matchId, homeId };
  });
  const me = t.withIdentity({ subject: OWNER });
  const image = () => t.run((ctx) => ctx.db.get(ids.frontId));
  const jobRow = () =>
    t.run((ctx) =>
      ctx.db
        .query("placeholderJobs")
        .withIndex("by_job", (q) => q.eq("jobId", JOB))
        .unique(),
    );
  return { t, fx, me, them: t.withIdentity({ subject: OTHER }), ...ids, image, jobRow };
}

const scanRef = { kind: "scan" as const, jobId: JOB, entryIndex: FRONT };

describe("photoEditSource: a scan", () => {
  test("a done scan whose original is there opens on the original, at today's output", async () => {
    const w = await world();
    const source = await w.me.action(api.photoEdits.photoEditSource, { ref: scanRef });
    expect(source.mode).toBe("original");
    expect(source.sourceUrl).toBe(`https://storage.example/${extractedKey(FRONT)}`);
    // rotationDegrees is counter-clockwise; 90 CCW opens as three clockwise quarter turns.
    expect(source.edit).toEqual({ turns: 3, crop: DONE_FRONT.autoCrop });
    expect(source.autoCrop).toEqual(DONE_FRONT.autoCrop);
    expect([source.srcW, source.srcH]).toEqual([1000, 1400]);
    expect(source.expectVersion).toBe(0);
    expect(source.editsLeft).toBe(PLACEHOLDER_MAX_IMAGE_EDITS);
  });

  test("view-only, with the reason, while still being read, once the original is gone, and once saved", async () => {
    const reading = await world({ front: { status: "processing" } });
    expect(await reading.me.action(api.photoEdits.photoEditSource, { ref: scanRef })).toMatchObject({
      mode: "viewOnly",
      reason: PHOTO_EDIT_COPY.stillReading,
    });

    const gone = await world();
    bucket.delete(extractedKey(FRONT));
    expect(await gone.me.action(api.photoEdits.photoEditSource, { ref: scanRef })).toMatchObject({
      mode: "viewOnly",
      reason: PHOTO_EDIT_COPY.scanGone,
    });

    const saved = await world({ match: { savedAt: 1 } });
    expect(await saved.me.action(api.photoEdits.photoEditSource, { ref: scanRef })).toMatchObject({
      mode: "viewOnly",
      reason: PHOTO_EDIT_COPY.savedPair,
    });
  });

  test("a scan with no auto crop opens at its own turn on the whole frame (crop by hand)", async () => {
    const w = await world({ front: { status: "failed", errorCode: "PROCESS_ENTRY_FAILED" } });
    await w.t.run((ctx) => ctx.db.patch(w.frontId, { autoCrop: undefined }));
    const source = await w.me.action(api.photoEdits.photoEditSource, { ref: scanRef });
    expect(source.mode).toBe("original");
    // rotationDegrees 90 (counter-clockwise) is three clockwise quarter turns, filled by the server.
    expect(source.edit).toEqual({ turns: 3, crop: null });
    expect(source.autoCrop).toBeUndefined();
    expect(source.srcW).toBeUndefined();
  });

  test("a scan with a hand edit opens on that edit, at its version", async () => {
    const w = await world();
    await w.t.run((ctx) => ctx.db.patch(w.frontId, { edit: { ...EDIT, version: 2, editedAt: 1 } }));
    const source = await w.me.action(api.photoEdits.photoEditSource, { ref: scanRef });
    expect(source.edit).toEqual(EDIT);
    expect(source.expectVersion).toBe(2);
  });

  test("a view-only answer still carries the opening edit", async () => {
    const saved = await world({ match: { savedAt: 1 } });
    expect(await saved.me.action(api.photoEdits.photoEditSource, { ref: scanRef })).toMatchObject({
      mode: "viewOnly",
      edit: { turns: 3, crop: DONE_FRONT.autoCrop },
    });

    const gone = await world({ front: { status: "failed", errorCode: "PROCESS_ENTRY_FAILED", rotationDegrees: 0 } });
    await gone.t.run((ctx) => ctx.db.patch(gone.frontId, { autoCrop: undefined }));
    bucket.delete(extractedKey(FRONT));
    expect(await gone.me.action(api.photoEdits.photoEditSource, { ref: scanRef })).toMatchObject({
      mode: "viewOnly",
      reason: PHOTO_EDIT_COPY.scanGone,
      edit: { turns: 0, crop: null },
    });
  });

  test("another collector's scan is not found, and its original is never looked at", async () => {
    const w = await world();
    await expect(w.them.action(api.photoEdits.photoEditSource, { ref: scanRef })).rejects.toThrow(/isn't in your batch/);
  });
});

describe("saveScanEdit: reserve, render, commit", () => {
  test("the save returns at once; the render re-reads and the commit writes the edit by the first-read rule", async () => {
    const w = await world();
    const { version } = await w.me.action(api.photoEdits.saveScanEdit, {
      jobId: JOB,
      entryIndex: FRONT,
      edit: EDIT,
      expectVersion: 0,
    });
    expect(version).toBe(1);
    await drainScheduled(w.t);

    expect(scanRenders).toEqual([
      {
        job_id: JOB,
        user_id: OWNER,
        entry_index: FRONT,
        version: 1,
        classify: true,
        edit: { turns: 1, crop: { cx: 500, cy: 700, w: 600, h: 900, angle: -10, src_w: 1000, src_h: 1400 } },
      },
    ]);
    const row = await w.image();
    expect(row?.edit).toMatchObject({ ...EDIT, version: 1 });
    expect(row?.pendingEdit).toBeUndefined();
    expect(row?.edits).toBe(1);
    // Identity is re-read...
    expect(row?.players).toEqual(["Dwight Gooden"]);
    expect(row?.team).toBe("Mets");
    expect(row?.cardNumber).toBe("7");
    // ...but a done photo's side and text count never move, and orientation is the edit's.
    expect(row?.side).toBe("front");
    expect(row?.textCount).toBe(5);
    expect(row?.rotationDegrees).toBe(90);
    // A field it never had is filled.
    expect(row?.dhash).toBe("0123456789abcdef");
  });

  test("the first save wins: a second save from the same opening is refused", async () => {
    const w = await world();
    await w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 });
    await drainScheduled(w.t);
    await expect(
      w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 }),
    ).rejects.toThrow(PHOTO_EDIT_COPY.changedElsewhere);
  });

  test("the per-scan cap counts reserves, and a crop past the frame is refused before anything", async () => {
    const w = await world({ front: { edits: PLACEHOLDER_MAX_IMAGE_EDITS } });
    await expect(
      w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 }),
    ).rejects.toThrow(PHOTO_EDIT_COPY.tooManyEdits);
    const fresh = await world();
    await expect(
      fresh.me.action(api.photoEdits.saveScanEdit, {
        jobId: JOB,
        entryIndex: FRONT,
        edit: { turns: 0, crop: { ...EDIT.crop, cx: 950 } },
        expectVersion: 0,
      }),
    ).rejects.toThrow(/past the edge/);
    expect((await fresh.image())?.edits).toBeUndefined();
    expect(scanRenders).toEqual([]);
  });

  test("a pair picked by hand is rendered without the paid re-read; a saved pair is refused", async () => {
    const byUser = await world({ match: { byUser: true } });
    await byUser.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 });
    await drainScheduled(byUser.t);
    expect(scanRenders.map((r) => r.classify)).toEqual([false]);
    expect((await byUser.image())?.players).toEqual(["Doc Gooden"]);

    const saved = await world({ match: { savedAt: 1 } });
    await expect(
      saved.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 }),
    ).rejects.toThrow(PHOTO_EDIT_COPY.savedPair);
  });

  test("a re-read that failed (classified false) renders but writes no read field", async () => {
    const w = await world();
    const render = renderOk();
    onScanRender = (body) => {
      render(body);
      return json(200, {
        content_type: "image/jpeg",
        version: body.version,
        image: { width: 1600, height: 1600, size_bytes: 1, data_b64: null },
        thumb: { width: 360, height: 360, size_bytes: 1, data_b64: null },
        classified: false,
        players: [],
        player: null,
        team: null,
        card_number: null,
        side: null,
      });
    };
    await w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 });
    await drainScheduled(w.t);
    const row = await w.image();
    expect(row?.edit?.version).toBe(1);
    expect(row?.players).toEqual(["Doc Gooden"]);
    expect(row?.side).toBe("front");
  });

  test("a version the service already rendered (409) is taken as done when its render is there", async () => {
    const w = await world();
    onScanRender = (body) => {
      renderOk()(body);
      return json(409, { error_code: "VERSION_EXISTS", detail: "this edit version is already rendered" });
    };
    await w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 });
    await drainScheduled(w.t);
    const row = await w.image();
    expect(row?.edit?.version).toBe(1);
    expect(row?.pendingEdit).toBeUndefined();
    expect(row?.players).toEqual(["Doc Gooden"]);
    expect(scanRenders).toHaveLength(1);
  });

  test("an edit the service refuses (422) fails without a retry, in plain words", async () => {
    const w = await world();
    onScanRender = () => json(422, { error_code: "EDIT_OUT_OF_FRAME", detail: "crop reaches outside the source" });
    await w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 });
    await drainScheduled(w.t);
    expect(scanRenders).toHaveLength(1);
    expect((await w.image())?.pendingEdit).toMatchObject({ status: "failed", error: PHOTO_EDIT_COPY.unusable });
  });

  test("an original that ages out mid-save writes nothing but the counter and the failure", async () => {
    const w = await world();
    onScanRender = () => json(404, { error_code: "ENTRY_NOT_FOUND", detail: "gone" });
    const before = await w.image();
    await w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 });
    await drainScheduled(w.t);
    const after = await w.image();
    expect(after?.edit).toBeUndefined();
    expect(after?.edits).toBe(1);
    expect(after?.pendingEdit).toMatchObject({ status: "failed", error: PHOTO_EDIT_COPY.scanGone, version: 1 });
    for (const field of ["status", "players", "team", "cardNumber", "side", "settledAt"] as const) {
      expect(after?.[field]).toEqual(before?.[field]);
    }
    // The failure shows on the subscription the tiles read, and Dismiss clears it.
    const listed = await w.me.query(api.placeholderPipeline.listPlaceholderImages, { jobId: JOB });
    expect(listed.find((i) => i.entryIndex === FRONT)?.pendingEdit?.status).toBe("failed");
    await w.me.action(api.photoEdits.dismissPhotoEditFailure, { ref: scanRef });
    expect((await w.image())?.pendingEdit).toBeUndefined();
  });

  test("a failed photo is rescued by a hand crop: done, the first read, and the job's counters move", async () => {
    const w = await world({
      front: {
        status: "failed",
        errorCode: "PROCESS_ENTRY_FAILED",
        errorDetail: "no card found",
        side: undefined,
        players: undefined,
        textCount: undefined,
        autoCrop: undefined,
      },
    });
    const source = await w.me.action(api.photoEdits.photoEditSource, { ref: scanRef });
    expect(source.mode).toBe("original");
    expect(source.edit?.crop).toBeNull();
    await w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 });
    await drainScheduled(w.t);
    const row = await w.image();
    expect(row?.status).toBe("done");
    expect(row?.errorCode).toBeUndefined();
    expect(row?.errorDetail).toBeUndefined();
    expect(row?.side).toBe("back");
    expect(row?.textCount).toBe(3);
    const job = await w.jobRow();
    expect([job?.processedImages, job?.failedImages]).toEqual([2, 0]);
  });

  test("a photo over the pixel ceiling opens view-only and cannot be saved", async () => {
    const w = await world({ front: { status: "failed", errorCode: "ENTRY_TOO_MANY_PIXELS" } });
    expect((await w.me.action(api.photoEdits.photoEditSource, { ref: scanRef })).mode).toBe("viewOnly");
    await expect(
      w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 }),
    ).rejects.toThrow(PHOTO_EDIT_COPY.tooBig);
  });
});

describe("commitScanEdit: re-checks what the reserve saw", () => {
  async function pending(w: Awaited<ReturnType<typeof world>>) {
    await w.t.run((ctx) =>
      ctx.db.patch(w.frontId, {
        edits: 1,
        pendingEdit: { ...EDIT, version: 1, requestedAt: Date.now(), status: "rendering" },
      }),
    );
  }

  test("a Try again or restart in between (status or settledAt moved) refuses and writes the failure", async () => {
    const w = await world();
    await pending(w);
    const refused = await w.t.mutation(internal.photoEditRows.commitScanEdit, {
      imageId: w.frontId,
      version: 1,
      expectVersion: 0,
      imageStatus: "done",
      settledAt: 999,
    });
    expect(refused).toBe(PHOTO_EDIT_COPY.restarted);
    const row = await w.image();
    expect(row?.edit).toBeUndefined();
    expect(row?.pendingEdit?.status).toBe("failed");
  });

  test("a pair saved after the reserve refuses the commit", async () => {
    const w = await world();
    await pending(w);
    await w.t.run((ctx) => ctx.db.patch(w.matchId!, { savedAt: 2 }));
    const refused = await w.t.mutation(internal.photoEditRows.commitScanEdit, {
      imageId: w.frontId,
      version: 1,
      expectVersion: 0,
      imageStatus: "done",
      settledAt: 1,
    });
    expect(refused).toBe(PHOTO_EDIT_COPY.savedWhileCropping);
    expect((await w.image())?.edit).toBeUndefined();
  });

  test("the download mint serves the edit's render once it is current", async () => {
    const w = await world();
    await w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 });
    await drainScheduled(w.t);
    const minted = await w.me.action(api.adapters.placeholderUploads.createPlaceholderImageDownloadUrl, {
      jobId: JOB,
      entryIndex: FRONT,
    });
    expect(minted.url).toBe(`https://storage.example/${editKey(FRONT, 1)}`);
    const listed = await w.me.query(api.placeholderPipeline.listPlaceholderImages, { jobId: JOB });
    expect(listed.find((i) => i.entryIndex === FRONT)).toMatchObject({ editVersion: 1, edits: 1 });
  });
});

async function copyWorld(opts: { scan?: boolean } = {}) {
  const w = await world({ match: null });
  const { copyId, photoId, token } = await w.t.run(async (ctx) => {
    const copyId = await ctx.db.insert("collectionCopies", {
      ownerId: OWNER,
      cardId: w.fx.gooden1,
      variantId: w.fx.baseId,
      setId: w.fx.setId,
      homeId: w.homeId,
      quantity: 1,
      hasPhotos: true,
      lastUpdated: 0,
    });
    const token = "b".repeat(32);
    const photoId = await ctx.db.insert("collectionCopyPhotos", {
      ownerId: OWNER,
      copyId,
      side: "front",
      token,
      contentType: "image/jpeg",
      imageBytes: 100,
      thumbBytes: 10,
      status: "live",
      since: 1,
      ...(opts.scan ? { source: "intake" as const, scan: { jobId: JOB, entryIndex: FRONT } } : {}),
    });
    return { copyId, photoId, token };
  });
  const rows = () => w.t.run((ctx) => ctx.db.query("collectionCopyPhotos").collect());
  return { ...w, copyId, photoId, token, rows };
}
const copyRef = (copyId: Id<"collectionCopies">) => ({ kind: "copy" as const, copyId, side: "front" as const });

describe("saved copies", () => {
  test("a copy photo's edit render sends no size field, so the service keeps the copy sizes (NEO-381)", async () => {
    const w = await copyWorld();
    await w.me.action(api.photoEdits.saveCopyPhotoEdit, {
      copyId: w.copyId,
      side: "front",
      edit: { turns: 1, crop: null },
      expectToken: w.token,
      mode: "stored",
    });
    await drainScheduled(w.t);
    expect(bytesRenders).toHaveLength(1);
    expect(bytesRenderSizes).toEqual([null]);
  });

  test("a hand photo opens on the stored image; its edit renders from the bytes and replaces the live photo", async () => {
    const w = await copyWorld();
    const source = await w.me.action(api.photoEdits.photoEditSource, { ref: copyRef(w.copyId) });
    expect(source).toMatchObject({ mode: "stored", expectToken: w.token, edit: { turns: 0, crop: null } });
    expect(source.sourceUrl).toMatch(new RegExp(`/copy-photo/${w.token}/image$`));

    const { photoId: editId } = await w.me.action(api.photoEdits.saveCopyPhotoEdit, {
      copyId: w.copyId,
      side: "front",
      edit: { turns: 1, crop: null },
      expectToken: w.token,
      mode: "stored",
    });
    // Until the render lands, the old photo is live and the reader says the edit is on its way.
    const during = await w.me.query(api.copyPhotos.photosOf, { copyIds: [w.copyId] });
    expect(during[0].front?.imageUrl).toMatch(w.token);
    await drainScheduled(w.t);

    expect(r2Gets).toEqual([`copy-photos/${w.token}/image.jpg`]);
    expect(bytesRenders).toEqual([{ edit: { turns: 1, crop: null }, imageBytes: jpeg("stored-photo").byteLength }]);
    const rows = await w.rows();
    const edited = rows.find((r) => r._id === editId)!;
    expect(edited).toMatchObject({ status: "live", source: "edit", side: "front", contentType: "image/jpeg" });
    expect(edited.pendingEdit).toBeUndefined();
    expect(rows.find((r) => r._id === w.photoId)?.status).toBe("replaced");
    expect(puts.map((p) => p.key).sort()).toEqual([`copy-photos/${edited.token}/image.jpg`, `copy-photos/${edited.token}/thumb.jpg`]);

    // Undo inside the hour puts the photo before it back.
    await w.me.action(api.photoEdits.undoCopyPhotoEdit, { copyId: w.copyId, photoId: editId });
    const undone = await w.rows();
    expect(undone.find((r) => r._id === w.photoId)?.status).toBe("live");
    expect(undone.find((r) => r._id === editId)?.status).toBe("replaced");
    // ...once.
    await expect(w.me.action(api.photoEdits.undoCopyPhotoEdit, { copyId: w.copyId, photoId: editId })).rejects.toThrow(
      /can't be undone/,
    );
  });

  test("a photo made from a live scan edits from its original, and the commit writes the scan's edit too", async () => {
    const w = await copyWorld({ scan: true });
    const source = await w.me.action(api.photoEdits.photoEditSource, { ref: copyRef(w.copyId) });
    expect(source).toMatchObject({ mode: "original", expectToken: w.token });
    await w.me.action(api.photoEdits.saveCopyPhotoEdit, {
      copyId: w.copyId,
      side: "front",
      edit: EDIT,
      expectToken: w.token,
      mode: "original",
    });
    await drainScheduled(w.t);
    expect(scanRenders.map((r) => [r.version, r.classify])).toEqual([[1, false]]);
    const image = await w.image();
    expect(image?.edit?.version).toBe(1);
    // Render only: no re-read on a saved copy's edit.
    expect(image?.players).toEqual(["Doc Gooden"]);
    const live = (await w.rows()).find((r) => r.status === "live")!;
    expect(live).toMatchObject({ source: "edit", scan: { jobId: JOB, entryIndex: FRONT } });
    expect(puts.find((p) => p.key.endsWith("image.jpg"))?.body).toBe(new TextDecoder().decode(jpeg("image-v1")));
  });

  test("an edit of a photo replaced since it was opened is refused before any render", async () => {
    const w = await copyWorld();
    await expect(
      w.me.action(api.photoEdits.saveCopyPhotoEdit, {
        copyId: w.copyId,
        side: "front",
        edit: { turns: 2, crop: null },
        expectToken: "c".repeat(32),
        mode: "stored",
      }),
    ).rejects.toThrow(/changed since you opened it/);
    expect(bytesRenders).toEqual([]);
  });

  test("the hourly edit cap counts edit rows only", async () => {
    const w = await copyWorld();
    await w.t.run(async (ctx) => {
      for (let i = 0; i < MAX_COPY_PHOTO_EDITS_PER_HOUR; i++) {
        await ctx.db.insert("collectionCopyPhotos", {
          ownerId: OWNER,
          copyId: w.copyId,
          side: "back",
          token: i.toString(16).padStart(32, "0"),
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
          status: "replaced",
          since: Date.now(),
          source: "edit",
        });
      }
    });
    await expect(
      w.me.action(api.photoEdits.saveCopyPhotoEdit, {
        copyId: w.copyId,
        side: "front",
        edit: { turns: 2, crop: null },
        expectToken: w.token,
        mode: "stored",
      }),
    ).rejects.toThrow(/photo edits for one hour/);
  });

  test("a client cannot finish an edit row through the hand-upload path", async () => {
    const w = await copyWorld();
    const { photoId } = await w.me.action(api.photoEdits.saveCopyPhotoEdit, {
      copyId: w.copyId,
      side: "front",
      edit: { turns: 2, crop: null },
      expectToken: w.token,
      mode: "stored",
    });
    expect(await w.t.query(internal.copyPhotos.pendingUpload, { ownerId: OWNER, photoId })).toBeNull();
    await drainScheduled(w.t);
  });
});

describe("saved copies: listings are queued at the commit, never at the reserve", () => {
  /** The owner lists on both platforms; gooden1 carries a BSC ref, and eBay lists any catalog card. */
  const listEverywhere = (w: Awaited<ReturnType<typeof copyWorld>>) =>
    w.t.run(async (ctx) => {
      for (const platform of ["bsc", "ebay"] as const) {
        await ctx.db.insert("marketplaceListingStates", { ownerId: OWNER, platform, listingStartedAt: 1, lastUpdated: 0 });
      }
    });
  const outbox = (w: Awaited<ReturnType<typeof copyWorld>>) =>
    w.t.run(async (ctx) => await ctx.db.query("listingOutbox").collect());
  /** The rows as a drain would see them: one per platform, for the copy's card, flagged for a photo refresh. */
  const flagged = (w: Awaited<ReturnType<typeof copyWorld>>) =>
    [
      { platform: "bsc", cardId: w.fx.gooden1, refreshPhotos: true },
      { platform: "ebay", cardId: w.fx.gooden1, refreshPhotos: true },
    ];
  const byPlatform = (rows: Array<Doc<"listingOutbox">>) =>
    [...rows]
      .sort((a, b) => a.platform.localeCompare(b.platform))
      .map((r) => ({ platform: r.platform, cardId: r.cardId, refreshPhotos: r.refreshPhotos }));
  /** A listed copy with nothing queued yet. */
  async function listedCopy(opts: { scan?: boolean } = {}) {
    const w = await copyWorld(opts);
    await listEverywhere(w);
    expect(await outbox(w)).toEqual([]);
    return w;
  }
  const save = (w: Awaited<ReturnType<typeof copyWorld>>, mode: "stored" | "original" = "stored") =>
    w.me.action(api.photoEdits.saveCopyPhotoEdit, {
      copyId: w.copyId,
      side: "front",
      edit: { turns: 1, crop: null },
      expectToken: w.token,
      mode,
    });

  test("the reserve queues nothing: the outbox stays empty until the render lands", async () => {
    const w = await listedCopy();
    const { photoId } = await save(w);
    expect((await w.rows()).find((r) => r._id === photoId)?.status).toBe("pending");
    expect(await outbox(w)).toEqual([]);
    await drainScheduled(w.t);
  });

  test("the commit queues one row per platform, flagged for a photo refresh", async () => {
    const w = await listedCopy();
    const { photoId } = await save(w);
    await drainScheduled(w.t);
    expect((await w.rows()).find((r) => r._id === photoId)?.status).toBe("live");
    expect(byPlatform(await outbox(w))).toEqual(flagged(w));
  });

  test("a render that fails queues nothing: the live photo never changed", async () => {
    const w = await listedCopy({ scan: true });
    onScanRender = () => json(422, { error_code: "EDIT_OUT_OF_FRAME", detail: "crop reaches outside the source" });
    const { photoId } = await save(w, "original");
    await drainScheduled(w.t);
    const edited = (await w.rows()).find((r) => r._id === photoId)!;
    expect(edited.status).toBe("pending");
    expect(edited.pendingEdit?.status).toBe("failed");
    expect((await w.rows()).find((r) => r._id === w.photoId)?.status).toBe("live");
    expect(await outbox(w)).toEqual([]);
  });

  test("Undo flags the rows for a refresh again, after a drain took the commit's", async () => {
    const w = await listedCopy();
    const { photoId } = await save(w);
    await drainScheduled(w.t);
    // The drain listed the edit and deleted its rows.
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("listingOutbox").collect()) await ctx.db.delete(row._id);
    });
    await w.me.action(api.photoEdits.undoCopyPhotoEdit, { copyId: w.copyId, photoId });
    expect((await w.rows()).find((r) => r._id === w.photoId)?.status).toBe("live");
    expect(byPlatform(await outbox(w))).toEqual(flagged(w));
  });

  // NEO-973: a binder copy that a boxed copy with no photo is using.
  test("a lender's edit queues the card, with no photo refresh, when a boxed copy of it has no photo", async () => {
    const w = await copyWorld();
    const binderId = (await w.me.mutation(api.collectionContainers.create, { kind: "binder", name: "PC" })).containerId;
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.copyId, { homeId: binderId, condition: "Near Mint" });
      await ctx.db.insert("collectionCopies", {
        ownerId: OWNER,
        cardId: w.fx.gooden1,
        variantId: w.fx.baseId,
        setId: w.fx.setId,
        homeId: w.homeId,
        quantity: 2,
        condition: "Near Mint",
        lastUpdated: 0,
      });
    });
    await listEverywhere(w);
    await save(w);
    await drainScheduled(w.t);
    expect(byPlatform(await outbox(w))).toEqual(flagged(w).map((row) => ({ ...row, refreshPhotos: undefined })));
  });

  test("a binder copy's edit lands and queues nothing", async () => {
    const w = await copyWorld();
    await w.t.run((ctx) => ctx.db.patch(w.homeId, { kind: "binder" }));
    await listEverywhere(w);
    const { photoId } = await save(w);
    await drainScheduled(w.t);
    expect((await w.rows()).find((r) => r._id === photoId)?.status).toBe("live");
    expect(await outbox(w)).toEqual([]);
    await w.me.action(api.photoEdits.undoCopyPhotoEdit, { copyId: w.copyId, photoId });
    expect(await outbox(w)).toEqual([]);
  });
});

describe("security C1: render tickets hold each collector to a rate and an in-flight count", () => {
  const tickets = (w: Awaited<ReturnType<typeof world>>) =>
    w.t.run((ctx) => ctx.db.query("photoEditTickets").collect());
  const seedTickets = (w: Awaited<ReturnType<typeof world>>, n: number, fields: { ageMs: number; settled?: boolean; ownerId?: string }) =>
    w.t.run(async (ctx) => {
      const now = Date.now();
      for (let i = 0; i < n; i++) {
        await ctx.db.insert("photoEditTickets", {
          ownerId: fields.ownerId ?? OWNER,
          createdAt: now - fields.ageMs,
          ...(fields.settled ? { settledAt: now } : {}),
        });
      }
    });
  const saveScan = (w: Awaited<ReturnType<typeof world>>) =>
    w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 });

  test("a save takes a ticket; the commit settles it", async () => {
    const w = await world();
    await saveScan(w);
    const [taken] = await tickets(w);
    expect(taken).toMatchObject({ ownerId: OWNER });
    expect(taken.settledAt).toBeUndefined();
    await drainScheduled(w.t);
    expect((await tickets(w))[0].settledAt).toBeGreaterThan(0);
  });

  test("a failed render settles its ticket too", async () => {
    const w = await world();
    onScanRender = () => json(422, { error_code: "INVALID_EDIT", detail: "x" });
    await saveScan(w);
    await drainScheduled(w.t);
    expect((await tickets(w))[0].settledAt).toBeGreaterThan(0);
  });

  test("an hour's worth of renders refuses the next save, scan or copy, and writes nothing", async () => {
    const w = await world();
    await seedTickets(w, MAX_PHOTO_EDIT_RENDERS_PER_HOUR, { ageMs: 10 * 60 * 1000, settled: true });
    await expect(saveScan(w)).rejects.toThrow(PHOTO_EDIT_COPY.tooManyRenders);
    expect((await w.image())?.edits).toBeUndefined();
    expect(await tickets(w)).toHaveLength(MAX_PHOTO_EDIT_RENDERS_PER_HOUR);
    expect(scanRenders).toEqual([]);

    const c = await copyWorld();
    await seedTickets(c, MAX_PHOTO_EDIT_RENDERS_PER_HOUR, { ageMs: 10 * 60 * 1000, settled: true });
    await expect(
      c.me.action(api.photoEdits.saveCopyPhotoEdit, {
        copyId: c.copyId,
        side: "front",
        edit: { turns: 2, crop: null },
        expectToken: c.token,
        mode: "stored",
      }),
    ).rejects.toThrow(PHOTO_EDIT_COPY.tooManyRenders);
    expect(await c.rows()).toHaveLength(1);
  });

  test("tickets older than the hour, and another collector's, do not count", async () => {
    const w = await world();
    await seedTickets(w, MAX_PHOTO_EDIT_RENDERS_PER_HOUR, { ageMs: PHOTO_EDIT_TICKET_WINDOW_MS + 1000, settled: true });
    await seedTickets(w, MAX_PHOTO_EDIT_RENDERS_PER_HOUR, { ageMs: 1000, settled: true, ownerId: OTHER });
    await expect(saveScan(w)).resolves.toEqual({ version: 1 });
  });

  test("too many renders in flight refuses the next; stale or settled ones don't hold it", async () => {
    const w = await world();
    await seedTickets(w, MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT, { ageMs: 1000 });
    await expect(saveScan(w)).rejects.toThrow(PHOTO_EDIT_COPY.tooManyInFlight);
    expect((await w.image())?.pendingEdit).toBeUndefined();

    const stale = await world();
    await seedTickets(stale, MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT, { ageMs: PHOTO_EDIT_RENDER_STALE_MS + 1000 });
    await seedTickets(stale, MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT, { ageMs: 1000, settled: true });
    await expect(saveScan(stale)).resolves.toEqual({ version: 1 });

    const c = await copyWorld();
    await seedTickets(c, MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT, { ageMs: 1000 });
    await expect(
      c.me.action(api.photoEdits.saveCopyPhotoEdit, {
        copyId: c.copyId,
        side: "front",
        edit: { turns: 2, crop: null },
        expectToken: c.token,
        mode: "stored",
      }),
    ).rejects.toThrow(PHOTO_EDIT_COPY.tooManyInFlight);
  });

  test("the hourly sweep drops tickets older than the hour, and only those", async () => {
    const w = await world();
    await seedTickets(w, 3, { ageMs: PHOTO_EDIT_TICKET_WINDOW_MS + 1000, settled: true });
    await seedTickets(w, 2, { ageMs: 1000 });
    await w.t.mutation(internal.photoEditRows.sweepPhotoEditTickets, {});
    expect(await tickets(w)).toHaveLength(2);
  });
});

describe("security C3: another collector's photos", () => {
  test("saving a scan edit is refused and writes nothing", async () => {
    const w = await world();
    await expect(
      w.them.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 }),
    ).rejects.toThrow(/isn't in your batch/);
    const row = await w.image();
    expect(row?.edits).toBeUndefined();
    expect(row?.pendingEdit).toBeUndefined();
    expect(await w.t.run((ctx) => ctx.db.query("photoEditTickets").collect())).toEqual([]);
  });

  test.each(["stored", "original"] as const)("saving a copy edit (%s) is refused and writes nothing", async (mode) => {
    const w = await copyWorld({ scan: true });
    await expect(
      w.them.action(api.photoEdits.saveCopyPhotoEdit, {
        copyId: w.copyId,
        side: "front",
        edit: EDIT,
        expectToken: w.token,
        mode,
      }),
    ).rejects.toThrow(/isn't in your collection/);
    expect(await w.rows()).toHaveLength(1);
    expect((await w.image())?.edits).toBeUndefined();
    expect(await w.t.run((ctx) => ctx.db.query("photoEditTickets").collect())).toEqual([]);
    await drainScheduled(w.t);
    expect(scanRenders).toEqual([]);
    expect(bytesRenders).toEqual([]);
  });

  test("an Undo of their edit is refused and nothing moves", async () => {
    const w = await copyWorld();
    const { photoId } = await w.me.action(api.photoEdits.saveCopyPhotoEdit, {
      copyId: w.copyId,
      side: "front",
      edit: { turns: 1, crop: null },
      expectToken: w.token,
      mode: "stored",
    });
    await drainScheduled(w.t);
    const before = await w.rows();
    await expect(w.them.action(api.photoEdits.undoCopyPhotoEdit, { copyId: w.copyId, photoId })).rejects.toThrow(
      /isn't in your collection/,
    );
    expect(await w.rows()).toEqual(before);
  });

  test("dismissing their failures (scan or copy) clears nothing", async () => {
    const w = await copyWorld();
    const failed = { ...EDIT, version: 1, requestedAt: 1, status: "failed" as const, error: "x" };
    const editRowId = await w.t.run(async (ctx) => {
      await ctx.db.patch(w.frontId, { edits: 1, pendingEdit: failed });
      return await ctx.db.insert("collectionCopyPhotos", {
        ownerId: OWNER,
        copyId: w.copyId,
        side: "front",
        token: "d".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 0,
        thumbBytes: 0,
        status: "pending",
        since: Date.now(),
        source: "edit",
        pendingEdit: { ...failed, version: 0 },
      });
    });
    await w.them.action(api.photoEdits.dismissPhotoEditFailure, { ref: scanRef });
    await w.them.action(api.photoEdits.dismissPhotoEditFailure, { ref: copyRef(w.copyId) });
    expect((await w.image())?.pendingEdit?.status).toBe("failed");
    expect((await w.t.run((ctx) => ctx.db.get(editRowId)))?.pendingEdit?.status).toBe("failed");
  });

  test("opening their copy's photo shows nothing of it", async () => {
    const w = await copyWorld({ scan: true });
    const source = await w.them.action(api.photoEdits.photoEditSource, { ref: copyRef(w.copyId) });
    expect(source.mode).toBe("viewOnly");
    expect(source.sourceUrl).toBeUndefined();
    expect(source.expectToken).toBeUndefined();
    expect(source.edit).toBeUndefined();
    expect(signedExpiries).toEqual([]);
  });
});

describe("security notes", () => {
  test("N1: the original's signed URL lives 15 minutes", async () => {
    const w = await world();
    const before = Date.now();
    await w.me.action(api.photoEdits.photoEditSource, { ref: scanRef });
    expect(signedExpiries).toHaveLength(1);
    expect(signedExpiries[0] - before).toBeLessThanOrEqual(15 * 60 * 1000 + 1000);
    expect(signedExpiries[0] - before).toBeGreaterThan(14 * 60 * 1000);
  });

  test("N2: the renderer warm-up is debounced deployment-wide", async () => {
    const w = await world();
    const c = await copyWorld();
    await w.me.action(api.photoEdits.photoEditSource, { ref: scanRef });
    await w.me.action(api.photoEdits.photoEditSource, { ref: scanRef });
    await drainScheduled(w.t);
    expect(warmups).toBe(1);
    // A view-only open never warms.
    await c.them.action(api.photoEdits.photoEditSource, { ref: copyRef(c.copyId) });
    await drainScheduled(c.t);
    expect(warmups).toBe(1);
  });

  test("N3: a landed edit points at the photo it replaced; Undo clears it, so it can't toggle", async () => {
    const w = await copyWorld();
    const { photoId } = await w.me.action(api.photoEdits.saveCopyPhotoEdit, {
      copyId: w.copyId,
      side: "front",
      edit: { turns: 1, crop: null },
      expectToken: w.token,
      mode: "stored",
    });
    await drainScheduled(w.t);
    const edited = () => w.t.run((ctx) => ctx.db.get(photoId));
    expect((await edited())?.replacesPhotoId).toBe(w.photoId);
    await w.me.action(api.photoEdits.undoCopyPhotoEdit, { copyId: w.copyId, photoId });
    expect((await edited())?.replacesPhotoId).toBeUndefined();
    // Even if it came back live by another path, with no pointer it can't be undone.
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.photoId, { status: "replaced" });
      await ctx.db.patch(photoId, { status: "live" });
    });
    await expect(w.me.action(api.photoEdits.undoCopyPhotoEdit, { copyId: w.copyId, photoId })).rejects.toThrow(
      /can't be undone/,
    );
  });

  test("N6: a copy render checks the scan's key parts before touching the bucket or the service", async () => {
    const w = await copyWorld({ scan: true });
    const { photoId } = await w.t.run(async (ctx) => {
      const id = await ctx.db.insert("collectionCopyPhotos", {
        ownerId: OWNER,
        copyId: w.copyId,
        side: "front",
        token: "e".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 0,
        thumbBytes: 0,
        status: "pending",
        since: Date.now(),
        source: "edit",
        pendingEdit: { ...EDIT, version: 1, requestedAt: Date.now(), status: "rendering" as const },
      });
      return { photoId: id };
    });
    await w.t.action(internal.photoEdits.renderCopyEdit, {
      ownerId: OWNER,
      photoId,
      token: "e".repeat(32),
      expectToken: w.token,
      liveContentType: "image/jpeg",
      edit: EDIT,
      scan: {
        imageId: w.frontId,
        jobId: "../../other-user",
        entryIndex: FRONT,
        version: 1,
        expectVersion: 0,
        imageStatus: "done",
      },
    });
    expect(scanRenders).toEqual([]);
    expect(puts).toEqual([]);
    expect((await w.t.run((ctx) => ctx.db.get(photoId)))?.pendingEdit?.status).toBe("failed");
  });
});

describe("NEO-481 test hook: failMyTestPlaceholderEntry", () => {
  const failFront = (w: Awaited<ReturnType<typeof world>>, as: "me" | "them" = "me") =>
    w[as].mutation(api.testing.failMyTestPlaceholderEntry, { file: "front.jpg" });

  test("refused outside a testing deployment, and when signed out, writing nothing", async () => {
    const w = await world();
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(failFront(w)).rejects.toThrow(/not enabled on this deployment/);
    vi.stubEnv("TESTING_RESET_SECRET", "on");
    await expect(w.t.mutation(api.testing.failMyTestPlaceholderEntry, { file: "front.jpg" })).rejects.toThrow(
      /Not authenticated/,
    );
    expect((await w.image())?.status).toBe("done");
  });

  test("another collector's photo is refused, by job or by their newest batch", async () => {
    const w = await world();
    vi.stubEnv("TESTING_RESET_SECRET", "on");
    await expect(failFront(w, "them")).rejects.toThrow(/No batch of yours/);
    await expect(
      w.them.mutation(api.testing.failMyTestPlaceholderEntry, { file: "front.jpg", jobId: JOB }),
    ).rejects.toThrow(/No batch of yours/);
    expect((await w.image())?.status).toBe("done");
    expect((await w.jobRow())?.failedImages).toBe(0);
  });

  test("a name that matches no photo, or one not uploaded yet, is refused", async () => {
    const w = await world({ front: { status: "awaiting_upload" } });
    vi.stubEnv("TESTING_RESET_SECRET", "on");
    await expect(w.me.mutation(api.testing.failMyTestPlaceholderEntry, { file: "nope.jpg" })).rejects.toThrow(
      /found 0/,
    );
    await expect(failFront(w)).rejects.toThrow(/Only an uploaded photo/);
  });

  test("leaves the photo failed as a 502 would, and a hand crop then rescues it", async () => {
    const w = await world();
    vi.stubEnv("TESTING_RESET_SECRET", "on");
    const failed = await failFront(w);
    expect(failed).toMatchObject({ jobId: JOB, entryIndex: FRONT, runId: expect.any(String) });
    const row = await w.image();
    expect(row).toMatchObject({ status: "failed", errorCode: "PROCESS_ENTRY_FAILED" });
    for (const field of ["players", "side", "textCount", "rotationDegrees", "autoCrop", "dhash", "edit", "edits"] as const) {
      expect(row?.[field]).toBeUndefined();
    }
    expect([(await w.jobRow())?.processedImages, (await w.jobRow())?.failedImages]).toEqual([1, 1]);
    // Pairing re-runs and drops it from its pair, as a real failure never paired.
    await drainScheduled(w.t);
    const pairs = await w.t.run((ctx) => ctx.db.query("placeholderPairs").collect());
    expect(pairs.filter((p) => p.frontIndex === FRONT || p.backIndex === FRONT)).toEqual([]);
    // The original stays: the viewer opens on it, for a crop by hand.
    expect(bucket.has(extractedKey(FRONT))).toBe(true);
    const source = await w.me.action(api.photoEdits.photoEditSource, { ref: scanRef });
    expect(source).toMatchObject({ mode: "original", edit: { turns: 0, crop: null } });

    await w.me.action(api.photoEdits.saveScanEdit, { jobId: JOB, entryIndex: FRONT, edit: EDIT, expectVersion: 0 });
    await drainScheduled(w.t);
    const rescued = await w.image();
    expect(rescued).toMatchObject({ status: "done", players: ["Dwight Gooden"], side: "back", edit: { version: 1 } });
    expect([(await w.jobRow())?.processedImages, (await w.jobRow())?.failedImages]).toEqual([2, 0]);
  });
});

describe("NEO-381 renderCatalogPhoto: a failed render leaves no files behind", () => {
  /** A baseline JPEG header for `width` x `height`, padded to `bytes`. */
  function jpegOf(width: number, height: number, bytes = 400): Uint8Array {
    const head = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0];
    const out = new Uint8Array(bytes);
    out.set(head);
    out.set([0xff, 0xd9], bytes - 2);
    return out;
  }

  /**
   * A suggested side waiting on its render (a ticket in its owner's name), and
   * a fetch that answers `/render-edit` with a 700 x 1000 catalog photo and
   * fails R2 PUTs whose key matches `failPut`. Everything else goes to the
   * file's own stub.
   */
  async function catalogRender(failPut: RegExp | null) {
    const t = convexTest(schema, modules);
    harnesses.push(t);
    const fx = await seedCollectionCatalog(t);
    const token = "c".repeat(32);
    const { photoId, ticketId } = await t.run(async (ctx) => ({
      photoId: await ctx.db.insert("catalogCardPhotos", {
        cardId: fx.gooden1,
        side: "front",
        token,
        contentType: "image/jpeg",
        imageBytes: 0,
        thumbBytes: 0,
        status: "pending",
        since: Date.now(),
        source: "suggestion",
        addedBy: OWNER,
      }),
      ticketId: await ctx.db.insert("photoEditTickets", { ownerId: OWNER, createdAt: Date.now() }),
    }));
    const deletes: string[] = [];
    const sizes: Array<FormDataEntryValue | null> = [];
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", (async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname === "/render-edit") {
        sizes.push((await request.formData()).get("size"));
        const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
        return json(200, {
          image: { width: 700, height: 1000, size_bytes: 400, data_b64: b64(jpegOf(700, 1000)) },
          thumb: { width: 252, height: 360, size_bytes: 60, data_b64: b64(jpegOf(252, 360, 60)) },
          content_type: "image/jpeg",
        });
      }
      if (url.host === "acct.r2.example") {
        const key = decodeURIComponent(url.pathname.replace(/^\/photos\//, ""));
        if (request.method === "DELETE") {
          deletes.push(key);
          return new Response(null, { status: 204 });
        }
        // 403, not a 5xx: the signing client retries a 5xx with backoff.
        if (request.method === "PUT" && failPut?.test(key)) return new Response(null, { status: 403 });
      }
      return base(request);
    }) as unknown as typeof fetch);
    const run = () =>
      t.action(internal.photoEdits.renderCatalogPhoto, {
        photoId,
        token,
        purpose: "add",
        from: { kind: "copy", token: "d".repeat(32), contentType: "image/jpeg" },
        ticketId,
      });
    return { t, photoId, ticketId, token, deletes, sizes, run };
  }

  test("one file's write fails: both keys it wrote are deleted, the row is failed and its ticket settled", async () => {
    const r = await catalogRender(/\/thumb\./);
    await r.run();
    const keys = [`catalog-photos/${r.token}/image.jpg`, `catalog-photos/${r.token}/thumb.jpg`];
    expect(puts.map((p) => p.key)).toEqual([keys[0]]);
    expect([...r.deletes].sort()).toEqual(keys);
    expect((await r.t.run((ctx) => ctx.db.get(r.photoId)))?.status).toBe("failed");
    expect((await r.t.run((ctx) => ctx.db.get(r.ticketId)))?.settledAt).toBeGreaterThan(0);
  });

  test("a render that lands deletes nothing: the row is submitted with the files' size, and the ticket settled", async () => {
    const r = await catalogRender(null);
    await r.run();
    expect(r.deletes).toEqual([]);
    expect(await r.t.run((ctx) => ctx.db.get(r.photoId))).toMatchObject({
      status: "submitted",
      contentType: "image/jpeg",
      width: 700,
      height: 1000,
    });
    expect((await r.t.run((ctx) => ctx.db.get(r.ticketId)))?.settledAt).toBeGreaterThan(0);
  });

  test("a stock photo render asks the service for the catalog size", async () => {
    const r = await catalogRender(null);
    await r.run();
    expect(r.sizes).toEqual(["catalog"]);
  });
});

describe("NEO-988: auto crop", () => {
  const BACK_TOKEN = "d".repeat(32);

  // Two services, so a call says which one it went to.
  beforeEach(() => {
    vi.stubEnv("NEONBINDER_PREPROCESS_FAST_URL", "http://localhost:8082");
  });

  async function autoWorld(sides: Array<"front" | "back"> = ["front"]) {
    const w = await copyWorld();
    await w.t.run(async (ctx) => {
      if (!sides.includes("front")) await ctx.db.delete(w.photoId);
      if (sides.includes("back")) {
        await ctx.db.insert("collectionCopyPhotos", {
          ownerId: OWNER,
          copyId: w.copyId,
          side: "back",
          token: BACK_TOKEN,
          contentType: "image/jpeg",
          imageBytes: 100,
          thumbBytes: 10,
          status: "live",
          since: 1,
        });
      }
    });
    const press = () => w.me.action(api.photoEdits.autoCropCopyPhotos, { copyId: w.copyId });
    const read = async () => (await w.me.query(api.copyPhotos.photosOf, { copyIds: [w.copyId] }))[0];
    const tickets = () => w.t.run((ctx) => ctx.db.query("photoEditTickets").collect());
    /** Make the in-flight edit and its ticket look `ms` old. */
    const age = (ms: number) =>
      w.t.run(async (ctx) => {
        for (const row of await ctx.db.query("collectionCopyPhotos").collect()) {
          if (!row.pendingEdit) continue;
          await ctx.db.patch(row._id, { pendingEdit: { ...row.pendingEdit, requestedAt: Date.now() - ms } });
        }
        for (const ticket of await ctx.db.query("photoEditTickets").collect()) {
          await ctx.db.patch(ticket._id, { createdAt: Date.now() - ms });
        }
      });
    return { ...w, press, read, tickets, age };
  }

  /** The heavy pool's component isn't registered here: catch the enqueue and run it by hand. */
  function catchHeavy() {
    const queued: Array<{ args: Record<string, unknown>; context: Record<string, unknown> }> = [];
    vi.spyOn(heavyPreprocessPool, "enqueueAction").mockImplementation((async (
      _ctx: unknown,
      _fn: unknown,
      args: Record<string, unknown>,
      options: { context: Record<string, unknown> },
    ) => {
      queued.push({ args, context: options.context });
      return "work-1";
    }) as never);
    return queued;
  }
  const runHeavy = (t: ReturnType<typeof convexTest>, args: Record<string, unknown>) =>
    t.action(internal.photoEdits.autoCropCopyHeavy, args as never);
  const heavyDone = (t: ReturnType<typeof convexTest>, context: Record<string, unknown>, kind: "success" | "failed") =>
    t.mutation(internal.photoEditRows.onHeavyAutoCropComplete, {
      workId: "work-1",
      context,
      result: kind === "success" ? { kind, returnValue: null } : { kind, error: "preprocess HTTP 503" },
    } as never);

  test("both sides: returns at once, crops each from the stored photo and lands like a hand edit, with Undo", async () => {
    const w = await autoWorld(["front", "back"]);
    const { edits } = await w.press();
    expect(edits.map((e) => e.side)).toEqual(["front", "back"]);
    const during = await w.read();
    expect(during.edits?.map((e) => [e.side, e.status, e.auto, e.turns, e.crop])).toEqual([
      ["front", "rendering", true, 0, null],
      ["back", "rendering", true, 0, null],
    ]);
    await drainScheduled(w.t);

    expect(autoCrops.map((c) => [c.service, c.baseline])).toEqual([
      ["fast", null],
      ["fast", null],
    ]);
    expect([...r2Gets].sort()).toEqual([`copy-photos/${w.token}/image.jpg`, `copy-photos/${BACK_TOKEN}/image.jpg`]);
    expect(scanRenders).toEqual([]);
    expect(puts).toHaveLength(4);
    const rows = await w.rows();
    for (const edit of edits) {
      expect(rows.find((r) => r._id === edit.photoId)).toMatchObject({ status: "live", source: "edit", side: edit.side });
    }
    expect(rows.filter((r) => r.status === "replaced")).toHaveLength(2);
    expect((await w.read()).edits).toBeUndefined();
    expect((await w.tickets()).map((t) => [t.auto, t.settledAt !== undefined])).toEqual([
      [true, true],
      [true, true],
    ]);

    await w.me.action(api.photoEdits.undoCopyPhotoEdit, { copyId: w.copyId, photoId: edits[1].photoId });
    expect((await w.rows()).find((r) => r.token === BACK_TOKEN)?.status).toBe("live");
  });

  test("one side: only the side with a photo", async () => {
    const w = await autoWorld(["back"]);
    const { edits } = await w.press();
    expect(edits.map((e) => e.side)).toEqual(["back"]);
    await drainScheduled(w.t);
    expect(autoCrops).toHaveLength(1);
    expect((await w.rows()).find((r) => r._id === edits[0].photoId)?.status).toBe("live");
  });

  test("a photo from a scan is cropped from the stored image, never the scan's original", async () => {
    const w = await copyWorld({ scan: true });
    await w.me.action(api.photoEdits.autoCropCopyPhotos, { copyId: w.copyId });
    await drainScheduled(w.t);
    expect(r2Gets).toEqual([`copy-photos/${w.token}/image.jpg`]);
    expect(scanRenders).toEqual([]);
    expect((await w.image())?.edits).toBeUndefined();
  });

  test("another collector's copy, a copy with no photo, and a side still rendering are refused, writing nothing", async () => {
    const w = await autoWorld(["front", "back"]);
    await expect(w.them.action(api.photoEdits.autoCropCopyPhotos, { copyId: w.copyId })).rejects.toThrow(
      /isn't in your collection/,
    );
    expect(await w.tickets()).toEqual([]);
    expect(await w.rows()).toHaveLength(2);

    // The back is mid hand edit: neither side starts.
    await w.me.action(api.photoEdits.saveCopyPhotoEdit, {
      copyId: w.copyId,
      side: "back",
      edit: { turns: 1, crop: null },
      expectToken: BACK_TOKEN,
      mode: "stored",
    });
    await expect(w.press()).rejects.toThrow(/still being made/);
    expect(await w.tickets()).toHaveLength(1);
    expect(await w.rows()).toHaveLength(3);

    const empty = await autoWorld([]);
    await expect(empty.press()).rejects.toThrow(/no photo on this copy/);
  });

  test("the in-flight limit refuses both sides together", async () => {
    const w = await autoWorld(["front", "back"]);
    await w.t.run(async (ctx) => {
      for (let i = 0; i < MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT - 1; i++) {
        await ctx.db.insert("photoEditTickets", { ownerId: OWNER, createdAt: Date.now() });
      }
    });
    await expect(w.press()).rejects.toThrow(PHOTO_EDIT_COPY.tooManyInFlight);
    expect(await w.rows()).toHaveLength(2);
    expect(await w.tickets()).toHaveLength(MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT - 1);
  });

  test.each([
    ["already_cropped", PHOTO_EDIT_COPY.alreadyCropped],
    ["not_found", PHOTO_EDIT_COPY.edgesNotFound],
  ] as const)("%s fails the row in words and leaves the photo alone; pressing again retries", async (outcome, words) => {
    onAutoCrop = () => autoAnswer(outcome);
    const w = await autoWorld();
    await w.press();
    await drainScheduled(w.t);
    expect(puts).toEqual([]);
    expect((await w.read()).edits).toMatchObject([{ side: "front", status: "failed", auto: true, error: words }]);
    expect((await w.read()).front?.imageUrl).toMatch(w.token);
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);

    onAutoCrop = autoCropped;
    await w.press();
    await drainScheduled(w.t);
    // The old note is gone for good, not just hidden behind the newer edit.
    expect((await w.read()).edits).toBeUndefined();
  });

  test("a hand edit after a failed auto crop supersedes its note", async () => {
    onAutoCrop = () => autoAnswer("not_found");
    const w = await autoWorld();
    await w.press();
    await drainScheduled(w.t);
    await w.me.action(api.photoEdits.saveCopyPhotoEdit, {
      copyId: w.copyId,
      side: "front",
      edit: { turns: 1, crop: null },
      expectToken: w.token,
      mode: "stored",
    });
    await drainScheduled(w.t);
    expect((await w.read()).edits).toBeUndefined();
  });

  test.each([
    ["a photo it can't read", 422, "IMAGE_UNDECODABLE", PHOTO_EDIT_COPY.autoCropUnusable],
    // 409: a failure that is not the photo's fault, and one the caller doesn't repeat.
    ["an upstream failure", 409, "SOMETHING", PHOTO_EDIT_COPY.autoCropFailed],
  ])("%s settles the ticket and the row", async (_what, status, code, words) => {
    onAutoCrop = () => json(status, { error_code: code, detail: "x" });
    const w = await autoWorld();
    await w.press();
    await drainScheduled(w.t);
    expect((await w.read()).edits).toMatchObject([{ status: "failed", error: words }]);
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);
  });

  test("a declined card goes to the heavy pool with its baseline, and lands from there", async () => {
    const queued = catchHeavy();
    onAutoCrop = (service) => (service === "fast" ? autoEscalate() : autoCropped());
    const w = await autoWorld();
    const { edits } = await w.press();
    await drainScheduled(w.t);
    expect(queued).toHaveLength(1);
    expect(queued[0].args).toMatchObject({ photoId: edits[0].photoId, baseline: JSON.stringify(BASELINE) });
    expect((await w.read()).edits).toMatchObject([{ status: "rendering", auto: true }]);

    await runHeavy(w.t, queued[0].args);
    await heavyDone(w.t, queued[0].context, "success");
    expect(autoCrops.map((c) => [c.service, c.baseline])).toEqual([
      ["fast", null],
      ["heavy", JSON.stringify(BASELINE)],
    ]);
    expect((await w.rows()).find((r) => r._id === edits[0].photoId)?.status).toBe("live");
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);
  });

  test("a transient heavy failure is left to the pool; its last one settles the ticket and the row", async () => {
    const queued = catchHeavy();
    onAutoCrop = (service) => (service === "fast" ? autoEscalate() : json(502, { error_code: "UPSTREAM", detail: "x" }));
    const w = await autoWorld();
    await w.press();
    await drainScheduled(w.t);
    await expect(runHeavy(w.t, queued[0].args)).rejects.toThrow(/502/);
    expect(autoCrops.filter((c) => c.service === "heavy")).toHaveLength(1);
    expect((await w.read()).edits).toMatchObject([{ status: "rendering" }]);
    await heavyDone(w.t, queued[0].context, "failed");
    expect((await w.read()).edits).toMatchObject([{ status: "failed", error: PHOTO_EDIT_COPY.autoCropFailed }]);
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);
  });

  test("a heavy refusal of the photo is final at once", async () => {
    const queued = catchHeavy();
    onAutoCrop = (service) =>
      service === "fast" ? autoEscalate() : json(422, { error_code: "PHOTO_TOO_LARGE", detail: "x" });
    const w = await autoWorld();
    await w.press();
    await drainScheduled(w.t);
    await runHeavy(w.t, queued[0].args);
    expect((await w.read()).edits).toMatchObject([{ status: "failed", error: PHOTO_EDIT_COPY.autoCropUnusable }]);
  });

  test("an auto edit stays in flight past the hand edit's window, until its own", async () => {
    catchHeavy();
    onAutoCrop = () => autoEscalate();
    const w = await autoWorld();
    await w.press();
    await drainScheduled(w.t);
    const hand = () =>
      w.me.action(api.photoEdits.saveCopyPhotoEdit, {
        copyId: w.copyId,
        side: "front",
        edit: { turns: 1, crop: null },
        expectToken: w.token,
        mode: "stored",
      });

    await w.age(PHOTO_EDIT_RENDER_STALE_MS + 1000);
    await expect(hand()).rejects.toThrow(/still being made/);
    await expect(w.press()).rejects.toThrow(/still being made/);
    const source = await w.me.action(api.photoEdits.photoEditSource, { ref: copyRef(w.copyId) });
    expect(source.reason).toBe(PHOTO_EDIT_COPY.stillRendering);
    // Its ticket is still one of those in flight.
    const other = await w.t.run(async (ctx) => {
      for (let i = 0; i < MAX_PHOTO_EDIT_RENDERS_IN_FLIGHT - 1; i++) {
        await ctx.db.insert("photoEditTickets", { ownerId: OWNER, createdAt: Date.now() });
      }
      const copyId = await ctx.db.insert("collectionCopies", {
        ownerId: OWNER,
        cardId: w.fx.gooden1,
        variantId: w.fx.baseId,
        setId: w.fx.setId,
        homeId: w.homeId,
        quantity: 1,
        hasPhotos: true,
        lastUpdated: 0,
      });
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: OWNER,
        copyId,
        side: "front",
        token: "e".repeat(32),
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: 1,
      });
      return copyId;
    });
    await expect(w.me.action(api.photoEdits.autoCropCopyPhotos, { copyId: other })).rejects.toThrow(
      PHOTO_EDIT_COPY.tooManyInFlight,
    );

    await w.age(PHOTO_AUTO_CROP_STALE_MS + 1000);
    await expect(hand()).resolves.toHaveProperty("photoId");
  });

  test("the deadline fails a lost job, frees the button, and a late crop is dropped", async () => {
    const queued = catchHeavy();
    onAutoCrop = (service) => (service === "fast" ? autoEscalate() : autoCropped());
    const w = await autoWorld();
    const { edits } = await w.press();
    await drainScheduled(w.t);
    const scheduled = await w.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const deadline = scheduled.find((f) => f.name.includes("expireAutoCrop"))!;
    expect(deadline.scheduledTime - deadline._creationTime).toBeGreaterThan(PHOTO_AUTO_CROP_STALE_MS - 5000);

    const ticketId = queued[0].args.ticketId as Id<"photoEditTickets">;
    await w.t.mutation(internal.photoEditRows.expireAutoCrop, { photoId: edits[0].photoId, ticketId });
    expect((await w.read()).edits).toMatchObject([{ status: "failed", error: PHOTO_EDIT_COPY.autoCropFailed }]);
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);

    // A retry the pool still holds calls nothing and writes nothing.
    await runHeavy(w.t, queued[0].args);
    expect(autoCrops).toHaveLength(1);
    expect(puts).toEqual([]);
    expect((await w.rows()).find((r) => r._id === w.photoId)?.status).toBe("live");
    onAutoCrop = autoCropped;
    await expect(w.press()).resolves.toHaveProperty("edits");
  });

  test("a photo replaced while the files go up: the old crop never goes live, and its row says the photo changed", async () => {
    const queued = catchHeavy();
    onAutoCrop = (service) => (service === "fast" ? autoEscalate() : autoCropped());
    const w = await autoWorld();
    const { edits } = await w.press();
    await drainScheduled(w.t);
    let fresh: Id<"collectionCopyPhotos"> | undefined;
    onPut = async (key) => {
      if (!key.endsWith("image.jpg")) return;
      fresh = await w.t.run(async (ctx) => {
        await ctx.db.patch(w.photoId, { status: "replaced", since: Date.now() });
        return await ctx.db.insert("collectionCopyPhotos", {
          ownerId: OWNER,
          copyId: w.copyId,
          side: "front",
          token: "f".repeat(32),
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
          status: "live",
          since: Date.now(),
        });
      });
    };
    await runHeavy(w.t, queued[0].args);
    // Past the early guard: the crop was paid for and its files went up.
    expect(puts).toHaveLength(2);
    const rows = await w.rows();
    expect(rows.find((r) => r._id === fresh)?.status).toBe("live");
    expect(rows.find((r) => r._id === edits[0].photoId)).toMatchObject({
      status: "pending",
      pendingEdit: { status: "failed", error: expect.stringContaining("This photo changed") },
    });
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);
  });

  /** Time passes at once, so `withRetry`'s 2 s and 8 s waits take no test time. */
  function skipRetryWaits() {
    const real = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", (fn: () => void, ms?: number) => real(fn, ms === 2_000 || ms === 8_000 ? 0 : ms));
  }
  const logged = () => vi.mocked(console.warn).mock.calls.map((c) => c.join(" "));
  const unavailable = () => json(502, { error_code: "UPSTREAM_FAILED", detail: "http://internal.example/secret" });
  /** Press with FAST declining, so the HEAVY job is in hand. */
  async function queuedWorld(sides: Array<"front" | "back"> = ["front"]) {
    const queued = catchHeavy();
    onAutoCrop = (service) => (service === "fast" ? autoEscalate() : autoCropped());
    const w = await autoWorld(sides);
    const { edits } = await w.press();
    await drainScheduled(w.t);
    return { ...w, queued, edits };
  }
  /** A collector's new photo on the front, through the real commit. */
  async function replaceFront(w: Awaited<ReturnType<typeof autoWorld>>) {
    const { photoId, token } = await w.t.mutation(internal.copyPhotos.reserveUpload, {
      ownerId: OWNER,
      copyId: w.copyId,
      side: "front",
      contentType: "image/jpeg",
      imageBytes: 10,
      thumbBytes: 5,
    });
    await w.t.mutation(internal.copyPhotos.commitUpload, { ownerId: OWNER, photoId });
    return { photoId, token };
  }

  test.each([
    ["declines", autoEscalate],
    ["answers out of shape", () => json(200, { needs_escalation: false, outcome: "sideways" })],
  ])("a HEAVY service that %s is paid once: final, never retried", async (_what, answer) => {
    const { queued, ...w } = await queuedWorld();
    onAutoCrop = () => answer();
    await expect(runHeavy(w.t, queued[0].args)).resolves.toBeNull();
    expect(autoCrops.filter((c) => c.service === "heavy")).toHaveLength(1);
    expect((await w.read()).edits).toMatchObject([{ status: "failed", error: PHOTO_EDIT_COPY.autoCropFailed }]);
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);
  });

  test("a FAST answer out of shape is not asked for again", async () => {
    onAutoCrop = () => json(200, { needs_escalation: false, outcome: "sideways" });
    const w = await autoWorld();
    await w.press();
    await drainScheduled(w.t);
    expect(autoCrops).toHaveLength(1);
    expect((await w.read()).edits).toMatchObject([{ status: "failed" }]);
  });

  test("FAST 502s are retried, then said in words and logged by code and status alone", async () => {
    skipRetryWaits();
    onAutoCrop = unavailable;
    const w = await autoWorld();
    await w.press();
    await drainScheduled(w.t);
    expect(autoCrops).toHaveLength(3);
    expect((await w.read()).edits).toMatchObject([{ status: "failed", error: PHOTO_EDIT_COPY.autoCropFailed }]);
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);
    expect(logged().join("\n")).toContain("UPSTREAM_FAILED (HTTP 502)");
    expect(logged().join("\n")).not.toContain("internal.example");
  });

  test("a PUT that fails once is sent again, without a second crop", async () => {
    skipRetryWaits();
    let failures = 1;
    onPut = () => (failures-- > 0 ? new Response("no", { status: 403 }) : undefined);
    const { queued, edits, ...w } = await queuedWorld();
    await runHeavy(w.t, queued[0].args);
    expect(autoCrops.filter((c) => c.service === "heavy")).toHaveLength(1);
    expect((await w.rows()).find((r) => r._id === edits[0].photoId)?.status).toBe("live");
  });

  test("PUTs that keep failing fail the row and do not throw, so the pool pays for nothing more", async () => {
    skipRetryWaits();
    onPut = () => new Response("no", { status: 403 });
    const { queued, ...w } = await queuedWorld();
    await expect(runHeavy(w.t, queued[0].args)).resolves.toBeNull();
    expect(autoCrops.filter((c) => c.service === "heavy")).toHaveLength(1);
    expect((await w.read()).edits).toMatchObject([{ status: "failed", error: PHOTO_EDIT_COPY.autoCropFailed }]);
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);
    expect(logged().join("\n")).toContain("no code (HTTP 403)");
  });

  test("a deadline that passes while the files go up: the late crop is not committed", async () => {
    const { queued, edits, ...w } = await queuedWorld();
    const ticketId = queued[0].args.ticketId as Id<"photoEditTickets">;
    onPut = async (key) => {
      if (key.endsWith("image.jpg")) {
        await w.t.mutation(internal.photoEditRows.expireAutoCrop, { photoId: edits[0].photoId, ticketId });
      }
    };
    await runHeavy(w.t, queued[0].args);
    const rows = await w.rows();
    expect(rows.find((r) => r._id === w.photoId)?.status).toBe("live");
    expect(rows.find((r) => r._id === edits[0].photoId)).toMatchObject({
      status: "pending",
      pendingEdit: { status: "failed", error: PHOTO_EDIT_COPY.autoCropFailed },
    });
  });

  test.each([
    ["a 502", undefined, "auto crop: UPSTREAM_FAILED (HTTP 502)"],
    ["a timeout", Object.assign(new Error("internal.example"), { name: "TimeoutError" }), "auto crop: no code (HTTP none, timeout)"],
    ["a cut network", new TypeError("connect http://internal.example/secret"), "auto crop: no code (HTTP none, network)"],
  ])("%s from HEAVY is rethrown for the pool as code and status alone", async (_what, thrown, words) => {
    const { queued, ...w } = await queuedWorld();
    onAutoCrop = () => {
      if (thrown) throw thrown;
      return unavailable();
    };
    const err = await runHeavy(w.t, queued[0].args).catch((e: unknown) => e);
    expect((err as Error).message).toBe(words);
    expect(logged().join("\n")).not.toContain("internal.example");
    expect((await w.read()).edits).toMatchObject([{ status: "rendering" }]);
  });

  test("a commit that throws on HEAVY: the action resolves, one paid crop, the row failed, the ticket settled", async () => {
    const { queued, ...w } = await queuedWorld();
    vi.spyOn(copyPhotos, "commitEditedPhoto").mockRejectedValue(new Error("write conflict"));
    await expect(runHeavy(w.t, queued[0].args)).resolves.toBeNull();
    expect(autoCrops.filter((c) => c.service === "heavy")).toHaveLength(1);
    expect((await w.read()).edits).toMatchObject([{ status: "failed", error: PHOTO_EDIT_COPY.autoCropFailed }]);
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);
  });

  test("the failure write throwing on a HEAVY decline: the action still resolves, so nothing is paid for again", async () => {
    const { queued, ...w } = await queuedWorld();
    onAutoCrop = () => autoEscalate();
    const fail = vi.spyOn(copyPhotos, "failEditedPhoto").mockRejectedValue(new Error("write conflict"));
    await expect(runHeavy(w.t, queued[0].args)).resolves.toBeNull();
    expect(fail).toHaveBeenCalled();
    expect(autoCrops.filter((c) => c.service === "heavy")).toHaveLength(1);
  });

  test("a deadline that passes while the crop is being made: nothing is uploaded", async () => {
    const { queued, edits, ...w } = await queuedWorld();
    const ticketId = queued[0].args.ticketId as Id<"photoEditTickets">;
    onAutoCrop = async () => {
      await w.t.mutation(internal.photoEditRows.expireAutoCrop, { photoId: edits[0].photoId, ticketId });
      return autoCropped();
    };
    await runHeavy(w.t, queued[0].args);
    expect(puts).toEqual([]);
    expect((await w.read()).edits).toMatchObject([{ status: "failed", error: PHOTO_EDIT_COPY.autoCropFailed }]);
  });

  test("a non-service heavy failure is rethrown with nothing of its message", async () => {
    const { queued, ...w } = await queuedWorld();
    const read = globalThis.fetch;
    vi.stubGlobal("fetch", (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("acct.r2.example")) throw new Error(`connect failed: ${url}`);
      return read(input, init);
    }) as typeof fetch);
    const err = await runHeavy(w.t, queued[0].args).catch((e: unknown) => e);
    expect((err as Error).message).toContain("auto crop: no code (HTTP none)");
    expect((err as Error).message).not.toContain("acct.r2.example");
    expect(logged().join("\n")).not.toContain("acct.r2.example");
    expect((await w.read()).edits).toMatchObject([{ status: "rendering" }]);
  });

  test("with R2 not set up, the row fails at once and nothing is paid for", async () => {
    vi.stubEnv("R2_BUCKET", "");
    const w = await autoWorld();
    await w.press();
    await drainScheduled(w.t);
    expect(autoCrops).toEqual([]);
    expect((await w.read()).edits).toMatchObject([{ status: "failed", error: PHOTO_EDIT_COPY.autoCropFailed }]);
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);
  });

  test("a photo gone before the job runs: no paid call, the changed words, the ticket settled", async () => {
    const w = await autoWorld();
    await w.press();
    await w.t.run((ctx) => ctx.db.patch(w.photoId, { token: "f".repeat(32) }));
    await drainScheduled(w.t);
    expect(autoCrops).toEqual([]);
    expect((await w.read()).edits).toMatchObject([
      { status: "failed", error: expect.stringContaining("This photo changed") },
    ]);
    expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);
  });

  test("a photo gone while FAST was thinking is never queued for HEAVY", async () => {
    const queued = catchHeavy();
    const w = await autoWorld();
    onAutoCrop = () => autoEscalate();
    const { edits } = await w.press();
    await drainScheduled(w.t);
    await w.t.run((ctx) => ctx.db.patch(w.photoId, { token: "f".repeat(32) }));
    const before = queued.length;
    await w.t.mutation(internal.photoEditRows.enqueueHeavyAutoCrop, queued[0].args as never);
    expect(queued).toHaveLength(before);
    expect((await w.rows()).find((r) => r._id === edits[0].photoId)?.pendingEdit?.status).toBe("failed");
  });

  test.each(["replaced", "removed"])(
    "a photo %s mid-crop: no note, nothing holds the new one, and the old job pays for nothing",
    async (how) => {
      const { queued, ...w } = await queuedWorld();
      if (how === "removed") await w.me.mutation(api.copyPhotos.remove, { copyId: w.copyId, side: "front" });
      const fresh = await replaceFront(w);
      expect((await w.read()).edits).toBeUndefined();
      const source = await w.me.action(api.photoEdits.photoEditSource, { ref: copyRef(w.copyId) });
      expect(source.mode).toBe("stored");
      await runHeavy(w.t, queued[0].args);
      expect(autoCrops).toHaveLength(1);
      expect((await w.tickets())[0].settledAt).toBeGreaterThan(0);
      expect((await w.rows()).find((r) => r._id === fresh.photoId)?.status).toBe("live");
      await expect(w.press()).resolves.toHaveProperty("edits");
    },
  );

  test.each(["replaced", "removed"])("a failed note goes when its side's photo is %s", async (how) => {
    onAutoCrop = () => autoAnswer("not_found");
    const w = await autoWorld(["front", "back"]);
    await w.press();
    await drainScheduled(w.t);
    if (how === "removed") await w.me.mutation(api.copyPhotos.remove, { copyId: w.copyId, side: "front" });
    else await replaceFront(w);
    expect((await w.read()).edits?.map((e) => e.side)).toEqual(["back"]);
  });

  test("a swap carries the Auto crop's chip and note to the side the photo went to; a hand edit's stays", async () => {
    const queued = catchHeavy();
    onAutoCrop = () => autoEscalate();
    const w = await autoWorld();
    const { edits } = await w.press();
    await drainScheduled(w.t);
    await w.me.mutation(api.copyPhotos.swap, { copyId: w.copyId });
    expect((await w.read()).edits).toMatchObject([{ side: "back", status: "rendering", photoId: edits[0].photoId }]);
    await w.t.mutation(internal.photoEditRows.failCopyEdit, {
      photoId: edits[0].photoId,
      error: PHOTO_EDIT_COPY.edgesNotFound,
      ticketId: queued[0].args.ticketId as Id<"photoEditTickets">,
    });
    await w.me.mutation(api.copyPhotos.swap, { copyId: w.copyId });
    expect((await w.read()).edits).toMatchObject([{ side: "front", status: "failed" }]);

    // A hand edit's row keeps the side it was made on, as before.
    const hand = await w.me.action(api.photoEdits.saveCopyPhotoEdit, {
      copyId: w.copyId,
      side: "front",
      edit: { turns: 1, crop: null },
      expectToken: w.token,
      mode: "stored",
    });
    await w.me.mutation(api.copyPhotos.swap, { copyId: w.copyId });
    expect((await w.rows()).find((r) => r._id === hand.photoId)?.side).toBe("front");
  });

  test("an auto crop's row keeps the scan for storedOnly: it and later hand edits start from the crop; Undo brings the original back", async () => {
    const w = await copyWorld({ scan: true });
    const open = () => w.me.action(api.photoEdits.photoEditSource, { ref: copyRef(w.copyId) });
    const live = async () => (await w.rows()).find((r) => r.status === "live")!;
    const save = (expectToken: string, mode: "original" | "stored") =>
      w.me.action(api.photoEdits.saveCopyPhotoEdit, {
        copyId: w.copyId,
        side: "front",
        edit: { turns: 1, crop: null },
        expectToken,
        mode,
      });
    const storedOnly = { jobId: JOB, entryIndex: FRONT, storedOnly: true };
    expect((await open()).mode).toBe("original");
    const { edits } = await w.me.action(api.photoEdits.autoCropCopyPhotos, { copyId: w.copyId });
    await drainScheduled(w.t);
    expect((await live()).scan).toEqual(storedOnly);
    expect((await open()).mode).toBe("stored");
    await expect(save((await live()).token, "original")).rejects.toThrow(PHOTO_EDIT_COPY.scanGone);
    expect((await w.image())?.edits).toBeUndefined();

    // A hand edit of the crop carries the mark on.
    const hand = await save((await live()).token, "stored");
    await drainScheduled(w.t);
    expect((await live())._id).toBe(hand.photoId);
    expect((await live()).scan).toEqual(storedOnly);
    expect((await open()).mode).toBe("stored");

    await w.me.action(api.photoEdits.undoCopyPhotoEdit, { copyId: w.copyId, photoId: hand.photoId });
    await w.me.action(api.photoEdits.undoCopyPhotoEdit, { copyId: w.copyId, photoId: edits[0].photoId });
    expect((await live()).scan).toEqual({ jobId: JOB, entryIndex: FRONT });
    expect((await open()).mode).toBe("original");
  });

  test("the owner's read names each side's live row: a landed crop is its edit's", async () => {
    const w = await autoWorld(["front", "back"]);
    expect([(await w.read()).front?.photoId, (await w.read()).back?.photoId]).toEqual([w.photoId, expect.any(String)]);
    const { edits } = await w.press();
    await drainScheduled(w.t);
    expect([(await w.read()).front?.photoId, (await w.read()).back?.photoId]).toEqual(edits.map((e) => e.photoId));
  });

  test("more than 20 old failed rows never hide the newest crop", async () => {
    catchHeavy();
    onAutoCrop = () => autoEscalate();
    const w = await autoWorld();
    await w.t.run(async (ctx) => {
      for (let i = 0; i < 25; i++) {
        await ctx.db.insert("collectionCopyPhotos", {
          ownerId: OWNER,
          copyId: w.copyId,
          side: "front",
          token: String(i).padStart(32, "0"),
          contentType: "image/jpeg",
          imageBytes: 0,
          thumbBytes: 0,
          status: "pending",
          since: 1,
          source: "edit",
          pendingEdit: { turns: 1, crop: null, version: 0, requestedAt: 1, status: "failed", error: "old" },
        });
      }
    });
    const { edits } = await w.press();
    await drainScheduled(w.t);
    expect((await w.read()).edits).toMatchObject([{ photoId: edits[0].photoId, status: "rendering" }]);
    const source = await w.me.action(api.photoEdits.photoEditSource, { ref: copyRef(w.copyId) });
    expect(source.reason).toBe(PHOTO_EDIT_COPY.stillRendering);
  });

  test("the words that also show inside the viewer read right there too", () => {
    expect(PHOTO_EDIT_COPY.edgesNotFound).toBe("We couldn't find the card's edges. You can crop it by hand.");
    expect(PHOTO_EDIT_COPY.autoCropUnusable).toBe("We couldn't auto crop this photo. You can crop it by hand.");
  });
});
