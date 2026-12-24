/**
 * NEO-939 — a scanned pair's check, end to end (`intakeIdentify.ts`,
 * `intakeIdentifyReads.ts`, `intakeIdentifyActions.ts`), with the preprocess
 * adapter mocked at its boundary.
 *
 * convex-test cannot mount the workpool, so `enqueueAction` is captured and
 * `drain` runs each job as the pool would: the action, then its `onComplete`.
 */

import { convexTest } from "convex-test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { syncCardMatchKeys } from "./cardMatchKeys";
import {
  deleteIntakeCheck,
  INTAKE_CHECK_STEP_TRIES,
  INTAKE_CHECK_TIMEOUT_MS,
  INTAKE_CHECK_QUEUE_MAX,
  intakeWidePicksOn,
  invalidateIntakeChecks,
  lookWiderIntakeCheck,
  MAX_INTAKE_CHECK_ATTEMPTS,
  queueIntakeChecks,
  retryIntakeCheck,
} from "./intakeIdentify";
import { FIND_HEADROOM, findIntakeCard, versionLabel } from "./intakeIdentifyReads";
import { intakeCheckPool } from "./intakeCheckPool";
import { insertTestCard } from "../lib/testing/card-row";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  check: vi.fn(),
  shown: vi.fn(),
  stopped: vi.fn(),
}));

vi.mock("./adapters/preprocess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adapters/preprocess")>()),
  callReadCardPair: (_ctx: unknown, pair: unknown) => mocks.read(pair),
  callCheckVersion: (_ctx: unknown, args: unknown) => mocks.check(args),
}));

vi.mock("./usageEvents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./usageEvents")>()),
  intakeVersionShownEvent: (_ctx: unknown, ownerId: string, shown: unknown) => mocks.shown(ownerId, shown),
  intakeCheckStoppedEvent: (_ctx: unknown, ownerId: string, stopped: unknown) => mocks.stopped(ownerId, stopped),
}));

vi.mock("./lib/r2", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./lib/r2")>()),
  getObjectBytes: async () => ({ kind: "ok" as const, bytes: new ArrayBuffer(3) }),
  deleteObject: async () => {},
}));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "user_identifyMe001" };
const THEM = "user_identifyThem01";
const JOB = "job-identify";
const NOW = 1_700_000_000_000;
const BORDER = [50, 0, 0, 50, 0, 0, 50, 0, 0, 50, 0, 0];
const FAR_BORDER = [90, 0, 0, 90, 0, 0, 90, 0, 0, 90, 0, 0];

type T = ReturnType<typeof convexTest>;
type RowId = Id<"selectorOptions">;
type Level = Doc<"selectorOptions">["level"];

// ── the pool ───────────────────────────────────────────────────────────────

type Queued = {
  fn: Parameters<T["action"]>[0];
  args: { matchId: Id<"intakeMatches">; attempt: number; tries: number };
  onComplete: Parameters<T["mutation"]>[0];
  context: { step: "read" | "haiku" | "sonnet"; tries: number };
  runAfter?: number;
};
let jobs: Queued[] = [];
let ran: Array<{ step: string; tries: number; runAfter?: number }> = [];

async function runNext(t: T) {
  const job = jobs.shift()!;
  ran.push({ step: job.context.step, tries: job.args.tries, runAfter: job.runAfter });
  let result: unknown = { kind: "success", returnValue: null };
  try {
    await t.action(job.fn, job.args as never);
  } catch (err) {
    result = { kind: "failed", error: String(err) };
  }
  await t.mutation(job.onComplete, { workId: "work", context: job.context, result } as never);
}

async function drain(t: T) {
  for (let i = 0; jobs.length > 0; i++) {
    if (i > 50) throw new Error("the chain does not end");
    await runNext(t);
  }
}

const steps = () => ran.map((r) => r.step);

// ── the world ──────────────────────────────────────────────────────────────

const harnesses: T[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  jobs = [];
  ran = [];
  for (const mock of Object.values(mocks)) mock.mockReset();
  vi.spyOn(intakeCheckPool, "enqueueAction").mockImplementation((async (
    _ctx: unknown,
    fn: unknown,
    args: unknown,
    options: unknown,
  ) => {
    jobs.push({ fn, args, ...(options as object) } as Queued);
    return "work";
  }) as never);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("R2_ENDPOINT", "https://acct.r2.cloudflarestorage.com");
  vi.stubEnv("R2_BUCKET", "photos");
  vi.stubEnv("R2_ACCESS_KEY_ID", "AKIDEXAMPLE");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
});

afterEach(async () => {
  for (const t of harnesses.splice(0)) await cancelScheduled(t as never);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function world(limits?: { databaseQueries?: number; documentsRead?: number }) {
  const t = limits
    ? convexTest({ schema, modules, transactionLimits: limits })
    : convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  harnesses.push(t);
  const ids = await t.run(async (ctx) => {
    const row = (level: Level, value: string, parentId?: RowId, extra: { printRun?: number } = {}) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
        ...extra,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2026", sport);
    const bowman = await row("manufacturer", "Bowman", year);
    const set = await row("setName", "Bowman Draft", bowman);
    const base = await row("variantType", "Base", set);
    const insertsType = await row("variantType", "Inserts", set);
    const insert = await row("insert", "Dawn of Glory", insertsType);
    const insertGold = await row("parallel", "Gold", insert, { printRun: 50 });
    const parallelsType = await row("variantType", "Parallels", set);
    const blue = await row("insert", "Blue", parallelsType, { printRun: 150 });

    // Another set of the same year and brand, another year, another sport.
    const chrome = await row("setName", "Bowman Chrome", bowman);
    const chromeBase = await row("variantType", "Base", chrome);
    const year25 = await row("year", "2025", sport);
    const topps = await row("manufacturer", "Topps", year25);
    const heritage = await row("setName", "Heritage", topps);
    const heritageBase = await row("variantType", "Base", heritage);
    const football = await row("sport", "Football");
    const footballYear = await row("year", "2026", football);
    const panini = await row("manufacturer", "Panini", footballYear);
    const prizm = await row("setName", "Prizm", panini);
    const prizmBase = await row("variantType", "Base", prizm);

    const player = (name: string, sportId: RowId, aliases?: string[]) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: name.toLowerCase(),
        sportId,
        ...(aliases ? { aliases } : {}),
        lastUpdated: NOW,
      });
    const josh = await player("Josh Testerson", sport, ["Joshua Testerson"]);
    const other = await player("Sam Sample", sport);

    const main = await ctx.db.insert("collectionContainers", {
      ownerId: ME.subject,
      kind: "binder",
      name: "Main",
      lastUpdated: 0,
    });
    await ctx.db.insert("placeholderJobs", {
      jobId: JOB,
      userId: ME.subject,
      objectPath: `placeholders/${ME.subject}/${JOB}/`,
      createdAt: 0,
      mode: "stream",
      status: "succeeded",
      totalImages: 2,
      processedImages: 2,
      failedImages: 0,
    });
    return {
      sport, year, bowman, set, base, insertsType, insert, insertGold, parallelsType, blue,
      chrome, chromeBase, year25, topps, heritage, heritageBase, football, prizm, prizmBase,
      josh, other, main,
    };
  });

  async function card(
    rowId: RowId,
    cardNumber: string,
    opts: { players?: Id<"players">[]; printRun?: number; description?: string; variationOf?: Id<"cardChecklist"> } = {},
  ) {
    return t.run(async (ctx) => {
      const cardId = await insertTestCard(ctx, {
        selectorOptionId: rowId,
        cardNumber,
        cardName: "Josh Testerson",
        platformData: {},
        sortOrder: 0,
        lastUpdated: NOW,
        playerIds: opts.players ?? [ids.josh],
        ...(opts.printRun ? { printRun: opts.printRun } : {}),
        ...(opts.description ? { listingDescription: opts.description } : {}),
        ...(opts.variationOf ? { variationOfCardId: opts.variationOf } : {}),
      });
      await syncCardMatchKeys(ctx, (await ctx.db.get(cardId))!, { fresh: true });
      return cardId;
    });
  }

  let nextIndex = 0;
  /** A run over the pick given; `variantId` for a single checklist. */
  async function run(pick: { scope?: Doc<"intakeRuns">["scope"]; variantId?: RowId } = { scope: { kind: "row", rowId: ids.set } }) {
    return t.run(async (ctx) => {
      const id = await ctx.db.insert("intakeRuns", {
        userId: ME.subject,
        jobId: JOB,
        homeId: ids.main,
        createdAt: 0,
        lastActivityAt: 0,
        ...pick,
      });
      return (await ctx.db.get(id))!;
    });
  }

  /** One scanned pair and its match row, as the sync leaves them. */
  async function pair(intakeRun: Doc<"intakeRuns">, fields: Partial<Doc<"intakeMatches">> = {}, owner = ME.subject) {
    const frontIndex = nextIndex++;
    const backIndex = nextIndex++;
    return t.run(async (ctx) => {
      for (const entryIndex of [frontIndex, backIndex]) {
        await ctx.db.insert("placeholderImages", {
          jobId: JOB,
          userId: owner,
          entryIndex,
          originalName: `scan-${entryIndex}.jpg`,
          status: "done",
        });
      }
      const pairId = await ctx.db.insert("placeholderPairs", {
        jobId: JOB,
        userId: ME.subject,
        frontIndex,
        backIndex,
        confidence: "exact",
        mechanism: "adjacency",
        score: 1,
      });
      const matchId = await ctx.db.insert("intakeMatches", {
        runId: intakeRun._id,
        userId: ME.subject,
        pairId,
        frontIndex,
        backIndex,
        readKey: "",
        confidence: 0,
        band: "none",
        reason: "noVariant",
        candidates: [],
        variations: [],
        ...fields,
      });
      return { pairId, matchId, frontIndex, backIndex };
    });
  }

  const queue = (intakeRun: Doc<"intakeRuns">, ...pairs: Array<{ pairId: Id<"placeholderPairs"> }>) =>
    t.run((ctx) => queueIntakeChecks(ctx, intakeRun, pairs.map((p) => p.pairId)));
  const row = (p: { matchId: Id<"intakeMatches"> }) => t.run(async (ctx) => (await ctx.db.get(p.matchId))!);
  const notes = (p: { matchId: Id<"intakeMatches"> }) =>
    t.run((ctx) =>
      ctx.db
        .query("intakePairChecks")
        .withIndex("by_match", (q) => q.eq("matchId", p.matchId))
        .unique(),
    );
  /** A live front scan of another card, filed under `checklistId`. */
  async function reference(checklistId: RowId, cardNumber: string, border?: number[]) {
    const cardId = await card(checklistId, cardNumber, { players: [ids.other] });
    await t.run(async (ctx) => {
      const copyId = await ctx.db.insert("collectionCopies", {
        ownerId: THEM,
        homeId: ids.main,
        cardId,
        variantId: checklistId,
        setId: ids.set,
        quantity: 1,
        lastUpdated: 0,
      });
      const photoId = await ctx.db.insert("collectionCopyPhotos", {
        copyId,
        ownerId: THEM,
        side: "front",
        status: "live",
        since: 0,
        token: `token-${checklistId}-${cardNumber}`,
        contentType: "image/jpeg",
        imageBytes: 100,
        thumbBytes: 10,
      });
      await ctx.db.insert("matchReferences", {
        checklistId,
        cardId,
        copyId,
        photoId,
        ownerId: THEM,
        tier: 1,
        ...(border ? { border } : {}),
      });
    });
  }

  return { t, ids, card, run, pair, queue, row, notes, reference };
}

type World = Awaited<ReturnType<typeof world>>;

const readAs = (read: Partial<NonNullable<Doc<"intakePairChecks">["read"]>> = {}, border = BORDER) =>
  mocks.read.mockResolvedValue({
    ok: true,
    value: {
      read: {
        cardNumber: "BD-12",
        names: ["Josh Testerson"],
        copyrightYear: "2026",
        setText: "Bowman Draft",
        ...read,
      },
      border,
    },
  });

/** The model picks the version whose label is `label`, at `sure`. */
function modelSays(...answers: Array<{ label: string | null; sure: number; runnerUp?: string }>) {
  for (const answer of answers) {
    mocks.check.mockImplementationOnce((args: { versions: Array<{ key: string; label: string }> }) => {
      const key = (label: string | null | undefined) => args.versions.find((o) => o.label === label)?.key ?? null;
      return { ok: true, value: { versionKey: key(answer.label), sure: answer.sure, runnerUpKey: key(answer.runnerUp) } };
    });
  }
}

/** The same card in Base, the insert and the blue parallel. */
async function threeVersions(w: World) {
  return {
    base: await w.card(w.ids.base, "BD-12"),
    insert: await w.card(w.ids.insert, "BD-12"),
    blue: await w.card(w.ids.blue, "BD-12"),
  };
}

async function checked(w: World, pick?: Parameters<World["run"]>[0], fields?: Partial<Doc<"intakeMatches">>) {
  const run = await w.run(pick);
  const pair = await w.pair(run, fields);
  await w.queue(run, pair);
  await drain(w.t);
  return { run, pair, row: await w.row(pair), notes: await w.notes(pair) };
}

// ───────────────────────────────────────────────────────────────────────────

describe("Matched", () => {
  test("one version: no model call, serial and band written, the shown event sent", async () => {
    const w = await world();
    const cardId = await w.card(w.ids.base, "BD-12");
    readAs({ serial: " 7/99 " });
    const { row, notes } = await checked(w);

    expect(steps()).toEqual(["read"]);
    expect(mocks.check).not.toHaveBeenCalled();
    expect(row).toMatchObject({
      checkState: "done",
      checkAttempt: 1,
      versionBand: "matched",
      versionReason: "singleVersion",
      decidedBy: "single",
      cardId,
      band: "matched",
      reason: "numberAndPlayer",
      confidence: 100,
      candidates: [cardId],
      serialNumber: "7/99",
    });
    expect(row.groupKey).toBeUndefined();
    expect(notes).toMatchObject({ border: BORDER, versions: [cardId] });
    expect(mocks.shown).toHaveBeenCalledWith(ME.subject, {
      band: "matched",
      decidedBy: "single",
      pickLevel: "setName",
      references: 0,
    });
  });

  test("by the serial's print run", async () => {
    const w = await world();
    const cards = await threeVersions(w);
    await w.t.run((ctx) => ctx.db.patch(cards.base, { printRun: 499 }));
    await w.t.run((ctx) => ctx.db.patch(cards.insert, { printRun: 25 }));
    readAs({ serial: "3/150" });
    const { row } = await checked(w);

    expect(mocks.check).not.toHaveBeenCalled();
    expect(row).toMatchObject({ versionBand: "matched", decidedBy: "serial", cardId: cards.blue });
  });

  test("by the insert name printed, when Haiku says Base", async () => {
    const w = await world();
    const cards = await threeVersions(w);
    readAs({ insertTitle: "Dawn of Glory" });
    modelSays({ label: "Base", sure: 40 });
    const { row } = await checked(w);

    expect(steps()).toEqual(["read", "haiku"]);
    expect(row).toMatchObject({
      versionBand: "matched",
      versionReason: "printedName",
      decidedBy: "printedName",
      cardId: cards.insert,
      confidence: 100,
    });
  });

  test("by Haiku, shown labels as the locked run built them and a reference of another card", async () => {
    const w = await world();
    const cards = await threeVersions(w);
    await w.reference(w.ids.blue, "BD-99");
    readAs();
    modelSays({ label: "Parallels > Blue (numbered /150)", sure: 91, runnerUp: "Base" });
    const { row, notes } = await checked(w);

    const [asked] = mocks.check.mock.calls[0];
    expect(asked.tier).toBe("haiku");
    expect(asked.versions.map((o: { label: string }) => o.label).sort()).toEqual([
      "Base",
      "Inserts > Dawn of Glory",
      "Parallels > Blue (numbered /150)",
    ]);
    expect(asked.references).toHaveLength(1);
    expect(asked.references[0].key).toBe(
      asked.versions.find((o: { label: string }) => o.label.startsWith("Parallels")).key,
    );
    expect(row).toMatchObject({
      versionBand: "matched",
      versionReason: "confident",
      decidedBy: "haiku",
      confidence: 91,
      cardId: cards.blue,
    });
    expect(notes).toMatchObject({ sure: 91, runnerUpChecklistId: w.ids.base });
    expect(mocks.shown).toHaveBeenCalledWith(ME.subject, expect.objectContaining({ references: 1 }));
  });

  test("by Sonnet, shown the same versions and references in the same order", async () => {
    const w = await world();
    const cards = await threeVersions(w);
    await w.reference(w.ids.blue, "BD-99");
    await w.reference(w.ids.insert, "BD-98");
    readAs();
    modelSays({ label: "Inserts > Dawn of Glory", sure: 50 }, { label: "Inserts > Dawn of Glory", sure: 85 });
    const { row, notes } = await checked(w);

    expect(steps()).toEqual(["read", "haiku", "sonnet"]);
    const [[haiku], [sonnet]] = mocks.check.mock.calls;
    expect(sonnet.tier).toBe("sonnet");
    expect(sonnet.versions).toEqual(haiku.versions);
    expect(sonnet.references).toEqual(haiku.references);
    expect(row).toMatchObject({ versionBand: "matched", decidedBy: "sonnet", cardId: cards.insert });
    expect(notes?.sure).toBe(85);
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  test("an edited side sends its edit version", async () => {
    const w = await world();
    await w.card(w.ids.base, "BD-12");
    readAs();
    const run = await w.run();
    const pair = await w.pair(run);
    await w.t.run(async (ctx) => {
      const front = await ctx.db
        .query("placeholderImages")
        .withIndex("by_job_and_index", (q) => q.eq("jobId", JOB).eq("entryIndex", pair.frontIndex))
        .unique();
      await ctx.db.patch(front!._id, { edit: { turns: 1, crop: null, version: 3, editedAt: 0 } });
    });
    await w.queue(run, pair);
    await drain(w.t);

    expect(mocks.read).toHaveBeenCalledWith(
      expect.objectContaining({ userId: ME.subject, jobId: JOB, frontEditVersion: 3, backEditVersion: undefined }),
    );
  });
});

describe("Likely Base", () => {
  test("Haiku says Base between the two bars, with the border agreeing", async () => {
    const w = await world();
    const cards = await threeVersions(w);
    await w.reference(w.ids.base, "BD-99", BORDER);
    readAs();
    modelSays({ label: "Base", sure: 70 });
    const { row } = await checked(w);

    expect(row).toMatchObject({
      versionBand: "likelyBase",
      versionReason: "baseLessSure",
      cardId: cards.base,
      band: "check",
      reason: "numberShared",
      confidence: 70,
    });
  });

  test("a border that disagrees with the set's Base scan asks Sonnet instead", async () => {
    const w = await world();
    await threeVersions(w);
    await w.reference(w.ids.base, "BD-99", FAR_BORDER);
    readAs();
    modelSays({ label: "Base", sure: 99 }, { label: "Base", sure: 90 });
    const { row } = await checked(w);

    expect(steps()).toEqual(["read", "haiku", "sonnet"]);
    expect(row).toMatchObject({ versionBand: "matched", decidedBy: "sonnet" });
  });
});

describe("Check this", () => {
  test("Sonnet unsure: the best guess is the card, and pairs of the same versions share a group", async () => {
    const w = await world();
    const cards = await threeVersions(w);
    readAs();
    modelSays(
      { label: "Base", sure: 40 },
      { label: "Parallels > Blue (numbered /150)", sure: 84 },
      { label: null, sure: 0 },
      { label: null, sure: 0 },
    );
    const run = await w.run();
    const [a, b] = [await w.pair(run), await w.pair(run)];
    await w.queue(run, a);
    await drain(w.t);
    await w.queue(run, b);
    await drain(w.t);

    const [first, second] = [await w.row(a), await w.row(b)];
    expect(first).toMatchObject({
      versionBand: "checkThis",
      versionReason: "unsure",
      decidedBy: "sonnet",
      cardId: cards.blue,
      band: "check",
      confidence: 84,
    });
    expect(second).toMatchObject({ versionBand: "checkThis", band: "none", reason: "noMatch" });
    expect(second.cardId).toBeUndefined();
    expect(first.groupKey).toMatch(/^[0-9a-f]{16}$/);
    expect(second.groupKey).toBe(first.groupKey);

    // Another version list of the same set is another group.
    await w.card(w.ids.base, "BD-13");
    await w.card(w.ids.blue, "BD-13");
    readAs({ cardNumber: "BD-13" });
    modelSays({ label: null, sure: 0 }, { label: null, sure: 0 });
    const c = await w.pair(run);
    await w.queue(run, c);
    await drain(w.t);
    expect((await w.row(c)).groupKey).toBeDefined();
    expect((await w.row(c)).groupKey).not.toBe(first.groupKey);
  });

  test("two cards of one number in the chosen version: never the first of them", async () => {
    const w = await world();
    const one = await w.card(w.ids.base, "BD-12");
    const two = await w.card(w.ids.base, "BD-12");
    readAs();
    const { row } = await checked(w);

    expect(row).toMatchObject({ versionBand: "checkThis", versionReason: "unsure", band: "none" });
    expect(row.cardId).toBeUndefined();
    expect(row.decidedBy).toBeUndefined();
    expect([...row.candidates].sort()).toEqual([one, two].sort());
  });

  test("a chosen version's variations are offered with its card", async () => {
    const w = await world();
    const cardId = await w.card(w.ids.base, "BD-12");
    const variation = await w.card(w.ids.base, "BD-12b", { variationOf: cardId });
    readAs();
    const { row } = await checked(w);

    expect(row.cardId).toBe(cardId);
    expect(row.variations).toEqual([variation]);
  });

  test("nothing inside the pick", async () => {
    const w = await world();
    await w.card(w.ids.heritageBase, "BD-12");
    readAs();
    const { row } = await checked(w);

    expect(row).toMatchObject({ checkState: "done", versionBand: "checkThis", versionReason: "notFound" });
    expect(row.cardId).toBeUndefined();
  });

  test("two sets tie: both listed, neither picked", async () => {
    const w = await world();
    await w.card(w.ids.base, "BD-12");
    await w.card(w.ids.chromeBase, "BD-12");
    readAs({ setText: "Bowman" });
    const { row, notes } = await checked(w, { scope: { kind: "row", rowId: w.ids.bowman } });

    expect(row).toMatchObject({ versionBand: "checkThis", versionReason: "tie" });
    expect(row.groupKey).toBeUndefined();
    expect([...(notes?.tiedSetIds ?? [])].sort()).toEqual([w.ids.set, w.ids.chrome].sort());
  });

  test("a serial no version has", async () => {
    const w = await world();
    const cards = await threeVersions(w);
    await w.t.run((ctx) => ctx.db.patch(cards.base, { printRun: 499 }));
    await w.t.run((ctx) => ctx.db.patch(cards.insert, { printRun: 25 }));
    readAs({ serial: "1/10" });
    const { row } = await checked(w);

    expect(mocks.check).not.toHaveBeenCalled();
    expect(row).toMatchObject({ versionBand: "checkThis", versionReason: "serialDisagrees" });
    expect(row.groupKey).toBeDefined();
  });

  test("a serial that leaves one version of unknown run keeps it only as a guess", async () => {
    const w = await world();
    const base = await w.card(w.ids.base, "BD-12");
    await w.card(w.ids.blue, "BD-12");
    readAs({ serial: "1/10" });
    const { row } = await checked(w);

    expect(row).toMatchObject({ versionBand: "checkThis", versionReason: "serialUnconfirmed", cardId: base });
  });

  test("more than 150 versions: no model call", async () => {
    const w = await world();
    for (let i = 0; i < 151; i++) {
      const rowId = await w.t.run((ctx) =>
        ctx.db.insert("selectorOptions", {
          level: "insert",
          value: `Colour ${i}`,
          parentId: w.ids.parallelsType,
          platformData: {},
          children: [],
          lastUpdated: NOW,
        }),
      );
      await w.card(rowId, "BD-12");
    }
    readAs();
    const { row, notes } = await checked(w);

    expect(steps()).toEqual(["read"]);
    expect(mocks.check).not.toHaveBeenCalled();
    expect(row).toMatchObject({ versionBand: "checkThis", versionReason: "unsure" });
    expect(notes?.versions).toHaveLength(151);
  });

  test("a find that overflows its bound is lookupFailed, never a cut-off ranking", async () => {
    const w = await world();
    const cardId = await w.card(w.ids.base, "BD-12");
    await w.t.run(async (ctx) => {
      const key = (await ctx.db.query("cardMatchKeys").collect())[0];
      const { _id, _creationTime, ...fields } = key;
      void _id;
      void _creationTime;
      for (let i = 0; i < 2000; i++) await ctx.db.insert("cardMatchKeys", { ...fields, cardId });
    });
    readAs();
    const { row } = await checked(w);

    expect(row).toMatchObject({ checkState: "done", versionBand: "checkThis", versionReason: "lookupFailed" });
    expect(row.cardId).toBeUndefined();
  });
});

describe("the find", () => {
  const find = (w: World, scope: NonNullable<Doc<"intakeRuns">["scope"]>, read: object = {}) =>
    w.t.run((ctx) =>
      findIntakeCard(
        ctx,
        { cardNumber: "BD-12", names: ["Josh Testerson"], copyrightYear: "2026", setText: "Bowman Draft", ...read },
        scope,
      ),
    );
  const versionsOf = (found: Awaited<ReturnType<typeof find>>) =>
    found.kind === "found" ? found.versions.map((x) => x.versionId).sort() : found.kind;

  test("every level of a pick, and any sport", async () => {
    const w = await world();
    const { ids } = w;
    await threeVersions(w);
    await w.card(ids.insertGold, "BD-12");
    await w.card(ids.prizmBase, "BD-12");
    const at = (rowId: RowId) => find(w, { kind: "row", rowId }).then(versionsOf);
    const all = [ids.base, ids.insert, ids.insertGold, ids.blue].sort();

    for (const rowId of [ids.sport, ids.year, ids.bowman, ids.set]) expect(await at(rowId)).toEqual(all);
    expect(await at(ids.base)).toEqual([ids.base]);
    expect(await at(ids.insertsType)).toEqual([ids.insert, ids.insertGold].sort());
    // An insert is the insert and its parallels.
    expect(await at(ids.insert)).toEqual([ids.insert, ids.insertGold].sort());
    expect(await at(ids.insertGold)).toEqual([ids.insertGold]);
    expect(await at(ids.football)).toEqual([ids.prizmBase]);
    expect(await at(ids.year25)).toBe("notFound");
    expect(await at(ids.topps)).toBe("notFound");
    // Any sport: the set whose name is in the read wording leads.
    expect(await find(w, { kind: "any" }).then(versionsOf)).toEqual(all);
    expect(await find(w, { kind: "any" }, { setText: "Prizm" }).then(versionsOf)).toEqual([ids.prizmBase]);
  });

  test("by full key however it is punctuated, by tail, and by alias", async () => {
    const w = await world();
    await w.card(w.ids.base, "BCP-121");
    const scope = { kind: "row" as const, rowId: w.ids.set };

    expect(await find(w, scope, { cardNumber: "BCP121" }).then(versionsOf)).toEqual([w.ids.base]);
    expect(await find(w, scope, { cardNumber: "121" }).then(versionsOf)).toEqual([w.ids.base]);
    expect(await find(w, scope, { cardNumber: "HFA-121" }).then(versionsOf)).toBe("notFound");
    expect(await find(w, scope, { cardNumber: "BCP-121", names: ["Joshua Testerson Josh"] }).then(versionsOf)).toBe(
      "notFound",
    );
  });

  test("duplicate key rows give one card", async () => {
    const w = await world();
    const cardId = await w.card(w.ids.base, "BD-12");
    await w.t.run(async (ctx) => {
      const key = (await ctx.db.query("cardMatchKeys").collect())[0];
      const { _id, _creationTime, ...fields } = key;
      void _id;
      void _creationTime;
      await ctx.db.insert("cardMatchKeys", fields);
    });
    const found = await find(w, { kind: "row", rowId: w.ids.set });

    expect(found.kind === "found" && found.versions[0].cards).toEqual([{ cardId }]);
  });

  test("the text search, only when no player's card was found", async () => {
    const w = await world();
    const { ids } = w;
    await w.card(ids.base, "BD-12", { players: [], description: "Unlinked Person BD-12" });
    await w.card(ids.prizmBase, "BD-12", { players: [], description: "Unlinked Person BD-12" });
    const scope = { kind: "row" as const, rowId: ids.set };
    const read = { names: ["Unlinked Person"] };

    expect(await find(w, scope, read).then(versionsOf)).toEqual([ids.base]);
    expect(await find(w, scope, { ...read, cardNumber: "77" }).then(versionsOf)).toBe("notFound");
    // Any sport searches without a sport.
    expect(await find(w, { kind: "any" }, { ...read, setText: "Prizm" }).then(versionsOf)).toEqual([ids.prizmBase]);

    await w.card(ids.blue, "BD-12");
    expect(await find(w, scope, { names: ["Josh Testerson"] }).then(versionsOf)).toEqual([ids.blue]);
  });

  test("near one of the query's limits it is lookupFailed, never a failed query", async () => {
    // Forty versions of one card: well inside every bound of the find itself.
    const fill = async (w: World) => {
      for (let i = 0; i < 40; i++) {
        const rowId = await w.t.run((ctx) =>
          ctx.db.insert("selectorOptions", {
            level: "insert",
            value: `Colour ${i}`,
            parentId: w.ids.parallelsType,
            platformData: {},
            children: [],
            lastUpdated: NOW,
          }),
        );
        await w.card(rowId, "BD-12");
      }
    };
    const inside = async (limits?: Parameters<typeof world>[0]) => {
      const w = await world(limits);
      await fill(w);
      const found = await find(w, { kind: "row", rowId: w.ids.set });
      return found.kind === "found" ? found.versions.length : found.kind;
    };

    expect(await inside()).toBe(40);
    expect(await inside({ databaseQueries: FIND_HEADROOM.databaseQueries + 120 })).toBe(40);
    expect(await inside({ databaseQueries: FIND_HEADROOM.databaseQueries + 60 })).toBe("lookupFailed");
    expect(await inside({ documentsRead: FIND_HEADROOM.documentsRead + 100 })).toBe("lookupFailed");
  });

  test("a label is one line of at most 300 characters", () => {
    expect(versionLabel(["Inserts", "Line\nBreak"], 5)).toBe("Inserts > Line Break (numbered /5)");
    expect([...versionLabel(["x".repeat(400)], undefined)]).toHaveLength(300);
  });
});

describe("a run on one checklist", () => {
  test("only reads: serial and border, never the match", async () => {
    const w = await world();
    const cardId = await w.card(w.ids.base, "BD-12");
    readAs({ serial: "12/50" });
    const matched = { cardId, confidence: 77, band: "check" as const, reason: "playerOnly" as const };
    const { run, row, notes } = await checked(w, { variantId: w.ids.base }, { ...matched, byUser: true });

    expect(steps()).toEqual(["read"]);
    expect(row).toMatchObject({ ...matched, checkState: "done", serialNumber: "12/50" });
    expect(row.versionBand).toBeUndefined();
    expect(notes).toMatchObject({ border: BORDER });
    expect(notes?.versions).toBeUndefined();
    expect(mocks.shown).not.toHaveBeenCalled();

    // Withdrawn for a pick change, it is settled from the stored read.
    await w.t.run((ctx) => invalidateIntakeChecks(ctx, run, "pick"));
    const pairId = row.pairId;
    expect(await w.queue(run, { pairId })).toEqual({ queued: 0, capped: 0, settled: 1 });
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  test("a serial the collector cleared stays cleared", async () => {
    const w = await world();
    readAs({ serial: "12/50" });
    const { row } = await checked(w, { variantId: w.ids.base }, { serialNumber: "" });

    expect(row.serialNumber).toBe("");
  });

  test("text that is not a serial fills nothing", async () => {
    const w = await world();
    readAs({ serial: "Production Run: 125" });
    const { row } = await checked(w, { variantId: w.ids.base });

    expect(row.serialNumber).toBeUndefined();
  });

  test("a failed read is silent but for checkState and the stopped event", async () => {
    const w = await world();
    mocks.read.mockResolvedValue({ ok: false, failure: { code: "INVALID_IDENTIFIER", retryable: false } });
    const { row } = await checked(w, { variantId: w.ids.base }, { band: "matched", reason: "numberOnly", confidence: 90 });

    expect(row).toMatchObject({ checkState: "failed", band: "matched", reason: "numberOnly", confidence: 90 });
    expect(row.versionBand).toBeUndefined();
    expect(mocks.stopped).toHaveBeenCalledWith(ME.subject, { outcome: "failed", cards: 1 });
  });
});

describe("what a result never overwrites", () => {
  test("a job from an earlier try does nothing", async () => {
    const w = await world();
    await threeVersions(w);
    readAs();
    const run = await w.run();
    const pair = await w.pair(run);
    await w.queue(run, pair);
    await runNext(w.t); // read
    const haiku = jobs.shift()!;
    await w.t.run((ctx) => invalidateIntakeChecks(ctx, run, "images", [pair.pairId]));
    expect(await w.notes(pair)).toBeNull();
    await w.queue(run, pair);
    jobs.unshift(haiku);
    await runNext(w.t);

    expect(mocks.check).not.toHaveBeenCalled();
    expect(await w.row(pair)).toMatchObject({ checkState: "pending", checkAttempt: 2 });
  });

  test.each([
    ["saved", { savedAt: 1 }],
    ["set aside", { setAside: true }],
    ["picked by the collector", { byUser: true }],
  ])("a row %s while the model was asked", async (_name, answer) => {
    const w = await world();
    const cards = await threeVersions(w);
    readAs();
    const run = await w.run();
    const pair = await w.pair(run);
    await w.queue(run, pair);
    await runNext(w.t);
    mocks.check.mockImplementationOnce(async (args: { versions: Array<{ key: string }> }) => {
      await w.t.run((ctx) =>
        ctx.db.patch(pair.matchId, { ...answer, cardId: cards.insert, band: "matched", reason: "byUser" }),
      );
      return { ok: true, value: { versionKey: args.versions[0].key, sure: 99, runnerUpKey: null } };
    });
    await drain(w.t);

    const row = await w.row(pair);
    expect(row).toMatchObject({ ...answer, cardId: cards.insert, reason: "byUser" });
    expect(row.versionBand).toBeUndefined();
    expect(row.checkState).toBeUndefined();
  });

  test("a saved or set-aside pair is never queued", async () => {
    const w = await world();
    const run = await w.run();
    const pairs = [await w.pair(run, { savedAt: 1 }), await w.pair(run, { setAside: true }), await w.pair(run, { byUser: true })];

    expect(await w.queue(run, ...pairs)).toEqual({ queued: 0, capped: 0, settled: 0 });
  });

  test("one call takes at most a sync chunk of pairs", async () => {
    const w = await world();
    const run = await w.run();
    const { pairId } = await w.pair(run);

    await expect(w.queue(run, ...Array.from({ length: 201 }, () => ({ pairId })))).rejects.toThrow(/at most 200/);
  });

  test("queueing the same pairs again adds nothing", async () => {
    const w = await world();
    const run = await w.run();
    const pair = await w.pair(run);
    expect((await w.queue(run, pair)).queued).toBe(1);
    expect((await w.queue(run, pair)).queued).toBe(0);
    expect(jobs).toHaveLength(1);
  });
});

describe("ownership", () => {
  test("another collector's side: failed, and nothing is read", async () => {
    const w = await world();
    const run = await w.run();
    const pair = await w.pair(run, {}, THEM);
    await w.queue(run, pair);
    await drain(w.t);

    expect(mocks.read).not.toHaveBeenCalled();
    expect(await w.row(pair)).toMatchObject({ checkState: "failed", versionBand: "checkThis" });
  });

  test("a job that is not the run owner's: nothing is asked", async () => {
    const w = await world();
    const run = await w.run();
    const pair = await w.pair(run);
    await w.queue(run, pair);
    await w.t.run(async (ctx) => {
      const job = await ctx.db.query("placeholderJobs").first();
      await ctx.db.patch(job!._id, { userId: THEM });
    });
    await drain(w.t);

    expect(mocks.read).not.toHaveBeenCalled();
    expect((await w.row(pair)).checkState).toBe("failed");
  });

  test("another run's pair is not queued", async () => {
    const w = await world();
    const mine = await w.run();
    const theirs = await w.t.run(async (ctx) => {
      const id = await ctx.db.insert("intakeRuns", { ...stripped(mine), userId: THEM });
      return (await ctx.db.get(id))!;
    });
    const pair = await w.pair(mine);

    expect((await w.queue(theirs, pair)).queued).toBe(0);
  });
});

function stripped(run: Doc<"intakeRuns">) {
  const { _id, _creationTime, ...fields } = run;
  void _id;
  void _creationTime;
  return fields;
}

describe("failures and caps", () => {
  test("queueing more pairs than one call takes is refused before anything is queued", async () => {
    const w = await world();
    const run = await w.run();
    const p = await w.pair(run);
    const many = (n: number) => Array.from({ length: n }, () => p);

    await expect(w.queue(run, ...many(INTAKE_CHECK_QUEUE_MAX + 1))).rejects.toThrow(
      `Queue at most ${INTAKE_CHECK_QUEUE_MAX} card checks at once`,
    );
    expect((await w.row(p)).checkState).toBeUndefined();
    expect((await w.queue(run, ...many(INTAKE_CHECK_QUEUE_MAX))).queued).toBe(1);
  });

  const busy = { ok: false, failure: { code: "HTTP_503", retryable: true } };

  test("a retryable failure backs off and gives up after its tries", async () => {
    const w = await world();
    mocks.read.mockResolvedValue(busy);
    const { row } = await checked(w);

    expect(mocks.read).toHaveBeenCalledTimes(INTAKE_CHECK_STEP_TRIES);
    expect(ran.map((r) => r.runAfter)).toEqual([undefined, 5_000, 10_000, 20_000]);
    expect(row).toMatchObject({ checkState: "failed", versionBand: "checkThis", versionReason: "lookupFailed" });
    expect(mocks.stopped).toHaveBeenCalledTimes(1);
  });

  test("retrying a model step repeats no earlier call", async () => {
    const w = await world();
    await threeVersions(w);
    readAs();
    mocks.check.mockResolvedValueOnce({ ok: false, failure: { code: "HTTP_502", retryable: true } });
    modelSays({ label: "Base", sure: 40 });
    mocks.check.mockResolvedValueOnce(busy);
    modelSays({ label: "Base", sure: 90 });
    const { row } = await checked(w);

    expect(steps()).toEqual(["read", "haiku", "haiku", "sonnet", "sonnet"]);
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.check.mock.calls.map(([a]) => a.tier)).toEqual(["haiku", "haiku", "sonnet", "sonnet"]);
    expect(row.checkState).toBe("done");
  });

  test("a job that throws comes back through onComplete, and a stored read is not made again", async () => {
    const w = await world();
    await w.card(w.ids.base, "BD-12");
    readAs();
    const run = await w.run();
    const pair = await w.pair(run);
    await w.queue(run, pair);
    const job = jobs[0];
    await w.t.mutation(internal.intakeIdentify.saveRead, {
      matchId: pair.matchId,
      attempt: 1,
      read: { names: ["Josh Testerson"], cardNumber: "BD-12" },
      border: BORDER,
    });
    jobs = [];
    await w.t.mutation(job.onComplete, { workId: "w", context: job.context, result: { kind: "failed", error: "x" } } as never);
    await drain(w.t);

    expect(mocks.read).not.toHaveBeenCalled();
    expect((await w.row(pair)).versionBand).toBe("matched");
  });

  /** `drain`, moving the clock through the waits between tries of a write. */
  async function drainThroughWaits(t: T) {
    let done = false;
    const run = drain(t).then(() => {
      done = true;
    });
    while (!done) await vi.advanceTimersByTimeAsync(250);
    await run;
  }

  test("a write of a paid answer is tried again before it is a failure", async () => {
    const conflict = () => {
      throw new Error("write conflict");
    };
    for (const [failures, state] of [
      [3, "done"],
      [4, "failed"],
    ] as const) {
      const w = await world();
      await w.card(w.ids.base, "BD-12");
      mocks.read.mockReset();
      mocks.shown.mockReset();
      readAs();
      for (let i = 0; i < failures; i++) mocks.shown.mockImplementationOnce(conflict);
      const run = await w.run();
      const pair = await w.pair(run);
      await w.queue(run, pair);
      await drainThroughWaits(w.t);

      expect(mocks.read).toHaveBeenCalledTimes(1);
      expect(mocks.shown).toHaveBeenCalledTimes(4);
      expect((await w.row(pair)).checkState).toBe(state);
    }
  });

  test("Try again after a failure", async () => {
    const w = await world();
    const cardId = await w.card(w.ids.base, "BD-12");
    mocks.read.mockResolvedValueOnce({ ok: false, failure: { code: "HTTP_400", retryable: false } });
    const { run, pair } = await checked(w);
    readAs();

    expect(await w.t.run((ctx) => retryIntakeCheck(ctx, run, pair.pairId))).toBe("queued");
    await drain(w.t);
    expect(await w.row(pair)).toMatchObject({ checkState: "done", checkAttempt: 2, cardId });
    expect(await w.t.run((ctx) => retryIntakeCheck(ctx, run, pair.pairId))).toBe("notNeeded");
  });

  test("a pair out of tries", async () => {
    const w = await world();
    const run = await w.run();
    const pair = await w.pair(run, { checkState: "failed", checkAttempt: MAX_INTAKE_CHECK_ATTEMPTS });
    const withdrawn = await w.pair(run, { checkAttempt: MAX_INTAKE_CHECK_ATTEMPTS });

    expect(await w.t.run((ctx) => retryIntakeCheck(ctx, run, pair.pairId))).toBe("limit");
    expect((await w.queue(run, withdrawn)).capped).toBe(1);
    expect((await w.row(withdrawn)).checkState).toBe("capped");
  });

  test("past the day's allowance the rest of a chunk is capped", async () => {
    vi.stubEnv("INTAKE_CARDS_PER_OWNER_PER_DAY", "1");
    const w = await world();
    const run = await w.run();
    const [a, b, c] = [await w.pair(run), await w.pair(run), await w.pair(run)];

    expect(await w.queue(run, a, b, c)).toEqual({ queued: 1, capped: 2, settled: 0 });
    expect(await w.row(b)).toMatchObject({ checkState: "capped", versionBand: "checkThis", band: "none" });
    expect((await w.row(b)).versionReason).toBeUndefined();
    expect(mocks.stopped).toHaveBeenCalledWith(ME.subject, { outcome: "capped", cards: 2 });
    expect(jobs).toHaveLength(1);
  });

  test("a check nothing ever answers is failed by the timer, and a late answer still lands", async () => {
    const w = await world();
    const cardId = await w.card(w.ids.base, "BD-12");
    readAs();
    const run = await w.run();
    const pair = await w.pair(run);
    await w.queue(run, pair);

    vi.advanceTimersByTime(INTAKE_CHECK_TIMEOUT_MS + 1);
    await w.t.finishInProgressScheduledFunctions();
    expect(await w.row(pair)).toMatchObject({ checkState: "failed", versionReason: "lookupFailed" });

    await drain(w.t);
    expect(await w.row(pair)).toMatchObject({ checkState: "done", cardId });
  });

  test("an earlier try's timer leaves a newer check alone", async () => {
    const w = await world();
    const run = await w.run();
    const pair = await w.pair(run);
    await w.queue(run, pair);
    await w.t.run((ctx) => invalidateIntakeChecks(ctx, run, "images"));
    await w.queue(run, pair);
    await w.t.mutation(internal.intakeIdentify.expireIntakeChecks, {
      checks: [{ matchId: pair.matchId, attempt: 1 }],
    });

    expect((await w.row(pair)).checkState).toBe("pending");
  });
});

describe("looking wider and withdrawing", () => {
  test("Look in all uses the stored read, inside the new scope", async () => {
    const w = await world();
    const cardId = await w.card(w.ids.heritageBase, "BD-12");
    readAs();
    const { run, pair } = await checked(w);

    const wider = { kind: "row" as const, rowId: w.ids.sport };
    expect(await w.t.run((ctx) => lookWiderIntakeCheck(ctx, run, pair.pairId, wider))).toBe("queued");
    await drain(w.t);
    expect(await w.row(pair)).toMatchObject({ scope: wider, cardId, versionBand: "matched" });
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  test("a single checklist has nowhere wider to look", async () => {
    const w = await world();
    const run = await w.run({ variantId: w.ids.base });
    const pair = await w.pair(run);

    expect(await w.t.run((ctx) => lookWiderIntakeCheck(ctx, run, pair.pairId, { kind: "any" }))).toBe("notNeeded");
  });

  test("a pick change takes back the verdict and the pair's own scope, keeping the read", async () => {
    const w = await world();
    await w.card(w.ids.base, "BD-12");
    readAs();
    const { run, pair } = await checked(w);
    await w.t.run((ctx) => ctx.db.patch(pair.matchId, { scope: { kind: "any" }, minPriceCents: 500 }));

    expect(await w.t.run((ctx) => invalidateIntakeChecks(ctx, run, "pick"))).toBe(1);
    const row = await w.row(pair);
    expect(row).toMatchObject({ band: "none", reason: "noMatch", candidates: [] });
    for (const key of ["cardId", "checkState", "versionBand", "decidedBy", "scope", "minPriceCents"] as const) {
      expect(row[key]).toBeUndefined();
    }
    expect((await w.notes(pair))?.read).toBeDefined();
    expect((await w.notes(pair))?.versions).toBeUndefined();

    await w.t.run((ctx) => deleteIntakeCheck(ctx, pair.matchId));
    expect(await w.notes(pair)).toBeNull();
  });
});

describe("the wide-pick switch", () => {
  test("on by setting or on a testing deployment, off otherwise", () => {
    expect(intakeWidePicksOn({})).toBe(false);
    expect(intakeWidePicksOn({ INTAKE_WIDE_PICKS_ENABLED: "true" })).toBe(true);
    expect(intakeWidePicksOn({ TESTING_RESET_SECRET: "x" })).toBe(true);
  });

  test("the query answers a signed-out caller false", async () => {
    const w = await world();
    vi.stubEnv("TESTING_RESET_SECRET", "x");

    expect(await w.t.query(api.intakeIdentify.widePicksAvailable, {})).toBe(false);
    expect(await w.t.withIdentity(ME).query(api.intakeIdentify.widePicksAvailable, {})).toBe(true);
  });
});
