/**
 * NEO-379 — intake runs and the server-side matcher, end to end in
 * convex-test: a run over a placeholder job, pairs matched in the run's
 * variant as they change, a collector's pick that no sync overwrites, repeats
 * flagged, and every public function refusing another collector's run.
 *
 * The matching rules themselves are pinned in `lib/intakeMatch.test.ts`.
 */

import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import { pairCheckOf } from "./intakeIdentifyReads";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { insertTestCard } from "../lib/testing/card-row";
import { priceEveryVariant } from "../lib/testing/common-prices";
import { defaultConditionOf, lineAwaitingScans, MAX_INTAKE_PHOTO_ATTEMPTS } from "./collection";
import { intakeCheckPool } from "./intakeCheckPool";
import { intakePhotoPool } from "./intakePhotoPool";
import {
  INTAKE_ACTIVITY_TOUCH_MS,
  INTAKE_CHECK_CHUNK,
  INTAKE_GROUP_ANSWER_MAX,
  INTAKE_MATCH_CARDS_MAX,
  INTAKE_TILE_MAX,
  MAX_VERSION_CHOICE_CARDS,
  INTAKE_SETTLE_SCAN,
  INTAKE_STICKER_LINES_MAX,
  stickersStillToPrint,
  intakeRaiseTarget,
  isOpenMatchedRow,
  kickListingIfRunSettled,
  noteIntakePairsChanged,
} from "./intakeRuns";
import { MAX_INTAKE_CHECK_ATTEMPTS } from "./intakeIdentify";
import { MINT_AT_A_TIME } from "../app/collection/final/stickers/stickerPlan";
import { COMMON_PRICE_ERROR } from "./listingGate";

import { scheduledUsageEvents, usageEventEnvOff, usageEventEnvOn } from "../lib/testing/usage-events";

// NEO-787: the scheduled capture is read from the queue; never sent.
vi.mock("posthog-node", () => ({
  PostHog: class {
    capture() {}
    async shutdown() {}
  },
}));

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "user_intakeMe0001" };
const THEM = { subject: "user_intakeThem002" };
const JOB = "job-intake-1";

let harnesses: Array<ReturnType<typeof convexTest>> = [];
// The workpool cannot mount here, so the queues in front of a save's photos and
// of a pair's check stand in. The daily check allowance's component is real.
const enqueued = () => vi.mocked(intakePhotoPool.enqueueAction);
beforeEach(() => {
  vi.spyOn(intakePhotoPool, "enqueueAction").mockResolvedValue("work" as never);
  vi.spyOn(intakeCheckPool, "enqueueAction").mockResolvedValue("work" as never);
});
afterEach(async () => {
  for (const t of harnesses) {
    await drainScheduled(t);
    // A queued check arms its two-hour timer.
    await cancelScheduled(t as never);
  }
  harnesses = [];
  vi.restoreAllMocks();
});

interface Scan {
  number?: string;
  players?: string[];
}

/** The match row of a pair (the sync has made it by the time a test asks). */
async function matchOf(
  w: Awaited<ReturnType<typeof world>>,
  pairId: Id<"placeholderPairs">,
): Promise<Id<"intakeMatches">> {
  return await w.t.run(async (ctx) => {
    const row = await ctx.db
      .query("intakeMatches")
      .withIndex("by_pair", (q) => q.eq("pairId", pairId))
      .first();
    if (!row) throw new Error("no match row yet");
    return row._id;
  });
}

/**
 * A finished placeholder job of ME's with one manual pair per scan (front at
 * 2i, back at 2i+1), the catalog fixture, and a box of ME's. ME has a common
 * price on every set, so a box save has a price (NEO-481) in the tests whose
 * subject is something else; `unpriced` takes them away.
 */
async function world(scans: Scan[]) {
  const t = convexTest(schema, modules);
  rateLimiterTest.register(t, "rateLimiter");
  harnesses.push(t);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject);
  const ids = await t.run(async (ctx) => {
    await ctx.db.insert("placeholderJobs", {
      jobId: JOB,
      userId: ME.subject,
      objectPath: `placeholders/${ME.subject}/${JOB}/`,
      createdAt: 0,
      mode: "stream",
      status: "succeeded",
    });
    const pairIds: Id<"placeholderPairs">[] = [];
    for (const [i, scan] of scans.entries()) {
      for (const [k, side] of (["front", "back"] as const).entries()) {
        await ctx.db.insert("placeholderImages", {
          jobId: JOB,
          userId: ME.subject,
          entryIndex: 2 * i + k,
          originalName: `scan-${i}-${side}.jpg`,
          status: "done",
          side,
          players: side === "front" ? scan.players : undefined,
          cardNumber: side === "back" ? scan.number : undefined,
          pairStatus: "paired",
        });
      }
      pairIds.push(
        await ctx.db.insert("placeholderPairs", {
          jobId: JOB,
          userId: ME.subject,
          frontIndex: 2 * i,
          backIndex: 2 * i + 1,
          player: scan.players?.[0],
          cardNumber: scan.number,
          confidence: "side-only",
          mechanism: "manual",
          score: 0,
        }),
      );
    }
    const boxId = await ctx.db.insert("collectionContainers", {
      ownerId: ME.subject,
      kind: "box",
      name: "For sale",
      lastUpdated: 0,
    });
    const theirBoxId = await ctx.db.insert("collectionContainers", {
      ownerId: THEM.subject,
      kind: "box",
      name: "Their box",
      lastUpdated: 0,
    });
    return { pairIds, boxId, theirBoxId };
  });
  return { t, fx, ...ids, me: t.withIdentity(ME), them: t.withIdentity(THEM) };
}

async function startRun(
  w: Awaited<ReturnType<typeof world>>,
  variantId?: Id<"selectorOptions">,
) {
  const runId = await w.me.mutation(api.intakeRuns.createIntakeRun, {
    jobId: JOB,
    homeId: w.boxId,
    variantId,
    defaults: { condition: "Near Mint", costCents: 10, location: "  Shelf 2  " },
  });
  await drainScheduled(w.t);
  return runId;
}

/**
 * A run from before NEO-452: no set, inserted directly because `createIntakeRun`
 * no longer takes one. The sync is queued as the create would have.
 */
async function startLegacyRun(w: Awaited<ReturnType<typeof world>>) {
  const runId = await w.t.run(async (ctx) => {
    const id = await ctx.db.insert("intakeRuns", {
      userId: ME.subject,
      jobId: JOB,
      homeId: w.boxId,
      defaults: { condition: "Near Mint", costCents: 10, location: "Shelf 2" },
      createdAt: 0,
      lastActivityAt: 0,
    });
    await noteIntakePairsChanged(ctx, JOB);
    return id;
  });
  await drainScheduled(w.t);
  return runId;
}

/** ME's common prices, all gone: a box card then has only its own or the run's price. */
const unpriced = (w: Awaited<ReturnType<typeof world>>) =>
  w.t.run(async (ctx) => {
    for (const row of await ctx.db.query("variantCommonPrices").collect()) await ctx.db.delete(row._id);
  });

const byPair = async (
  w: Awaited<ReturnType<typeof world>>,
  runId: Id<"intakeRuns">,
) => {
  const rows = await w.me.query(api.intakeRuns.listIntakeMatches, { runId });
  return new Map(rows.map((r) => [r.pairId, r]));
};

/** Every line of a card, whoever's home it is in. */
const copiesOf = (w: Awaited<ReturnType<typeof world>>, cardId: Id<"cardChecklist">) =>
  w.t.run(async (ctx) =>
    (await ctx.db.query("collectionCopies").collect()).filter((c) => c.cardId === cardId),
  );

describe("matching a run's pairs", () => {
  test("each pair is matched in the run's variant, with variations and tiles", async () => {
    const w = await world([
      { number: "1", players: ["Doc Gooden"] },
      { number: "2", players: ["Darryl Strawberry"] },
      { number: "2", players: ["D. Strawberry"] },
      { number: "77", players: ["Nobody Known"] },
    ]);
    const runId = await startRun(w, w.fx.baseId);
    const rows = await byPair(w, runId);
    const [a, b, c, d] = w.pairIds.map((id) => rows.get(id)!);

    expect(a).toMatchObject({ cardId: w.fx.gooden1, band: "matched", reason: "numberAndPlayer" });
    expect(a.variations.map((v) => v._id)).toEqual([w.fx.gooden1Sliding]);
    expect(a.variations[0].variation).toBe("Sliding");
    expect(b).toMatchObject({ cardId: w.fx.strawberry2, band: "matched" });
    // The same card scanned again is in the earlier scan's tile (NEO-1073).
    expect(c).toMatchObject({ cardId: w.fx.strawberry2 });
    expect(b.tile).toMatchObject({ pairIds: [w.pairIds[1], w.pairIds[2]], copies: 2, canSplit: true });
    expect(c.tile).toBeUndefined();
    expect(d.tile).toBeUndefined();
    expect(d).toMatchObject({ band: "none", reason: "noMatch" });
    expect(d.cardId).toBeUndefined();
  });

  test("You have N here counts the copies in the run's home only", async () => {
    const w = await world([{ number: "2", players: ["Darryl Strawberry"] }]);
    await w.t.run(async (ctx) => {
      for (const [homeId, quantity] of [[w.boxId, 3], [w.boxId, 1]] as const) {
        await ctx.db.insert("collectionCopies", {
          ownerId: ME.subject,
          cardId: w.fx.strawberry2,
          homeId,
          quantity,
          lastUpdated: 0,
        });
      }
      const binder = await ctx.db.insert("collectionContainers", {
        ownerId: ME.subject,
        kind: "binder",
        name: "Elsewhere",
        lastUpdated: 0,
      });
      await ctx.db.insert("collectionCopies", {
        ownerId: ME.subject,
        cardId: w.fx.strawberry2,
        homeId: binder,
        quantity: 5,
        lastUpdated: 0,
      });
    });
    const runId = await startRun(w, w.fx.baseId);
    const rows = await byPair(w, runId);
    expect(rows.get(w.pairIds[0])!.haveHere).toBe(4);
  });

  test("an old run with no variant still opens: nothing is matched until one is pinned", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startLegacyRun(w);
    expect(await w.me.query(api.intakeRuns.getIntakeRun, { runId })).toMatchObject({ homeKind: "box" });
    let row = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(row).toMatchObject({ band: "none", reason: "noVariant" });

    await w.me.mutation(api.intakeRuns.setIntakeRunVariant, {
      runId,
      variantId: w.fx.baseId,
      pinned: true,
    });
    await drainScheduled(w.t);
    row = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(row).toMatchObject({ cardId: w.fx.gooden1, band: "matched" });
    const run = await w.me.query(api.intakeRuns.getIntakeRun, { runId });
    expect(run).toMatchObject({ variantName: "Base", variantTitle: "2024 Topps Chrome Base", variantPinned: true, homeKind: "box" });
    expect(run?.defaults).toMatchObject({ condition: "Near Mint", costCents: 10, location: "Shelf 2" });
  });

  test("NEO-975: a run's summary names its checklist by the full title too, from the set selector's parts", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.goldId);
    const names = { variantName: "Gold Refractor", variantTitle: "2024 Topps Chrome Gold Refractor" };
    expect(await w.me.query(api.intakeRuns.getIntakeRun, { runId })).toMatchObject(names);
    expect(await w.me.query(api.intakeRuns.listMyIntakeRuns, {})).toMatchObject([names]);

    // Gone from the catalog: no title to build, and the run still opens.
    await w.t.run(async (ctx) => await ctx.db.delete(w.fx.goldId));
    const orphaned = await w.me.query(api.intakeRuns.getIntakeRun, { runId });
    expect(orphaned).not.toBeNull();
    expect(orphaned?.variantName).toBeUndefined();
    expect(orphaned?.variantTitle).toBeUndefined();
  });

  test("free text defaults are trimmed when a run starts", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    const run = await w.me.query(api.intakeRuns.getIntakeRun, { runId });
    expect(run?.defaults).toMatchObject({ condition: "Near Mint", costCents: 10, location: "Shelf 2" });
  });

  test("a collector's pick survives a pair that changes; clearing it re-matches", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    await w.me.mutation(api.intakeRuns.pickIntakeCard, {
      runId,
      pairId: w.pairIds[0],
      cardId: w.fx.gooden1Sliding,
    });
    // A swap re-merges the pair's identity and notes the change.
    await w.me.mutation(api.placeholderPairing.swapPairSides, {
      jobId: JOB,
      frontIndex: 0,
      backIndex: 1,
    });
    await drainScheduled(w.t);
    let row = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(row).toMatchObject({ cardId: w.fx.gooden1Sliding, byUser: true, reason: "byUser" });

    await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: w.pairIds[0], cardId: null });
    await drainScheduled(w.t);
    row = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(row.byUser).toBeUndefined();
    expect(row.reason).not.toBe("byUser");
  });

  test("a pair that is gone takes its match with it", async () => {
    const w = await world([
      { number: "1", players: ["Doc Gooden"] },
      { number: "2", players: ["Darryl Strawberry"] },
    ]);
    const runId = await startRun(w, w.fx.baseId);
    await w.t.run(async (ctx) => {
      await ctx.db.delete(w.pairIds[0]);
      await noteIntakePairsChanged(ctx, JOB);
    });
    await drainScheduled(w.t);
    const rows = await byPair(w, runId);
    expect([...rows.keys()]).toEqual([w.pairIds[1]]);
  });

  test("a job with no run queues nothing when its pairs change", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    await w.me.mutation(api.placeholderPairing.swapPairSides, {
      jobId: JOB,
      frontIndex: 0,
      backIndex: 1,
    });
    const queued = await w.t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).map((f) => f.name),
    );
    expect(queued.filter((n) => n.includes("intakeRuns"))).toEqual([]);
  });

  test("one run per job: starting again returns the same run", async () => {
    const w = await world([{ number: "1" }]);
    const first = await startRun(w, w.fx.baseId);
    const again = await startRun(w, w.fx.baseId);
    expect(again).toBe(first);
    const runs = await w.me.query(api.intakeRuns.listMyIntakeRuns, {});
    expect(runs.map((r) => r._id)).toEqual([first]);
  });
});

describe("ownership", () => {
  test("another collector's job, home or run is refused", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    await expect(
      w.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: w.theirBoxId }),
    ).rejects.toThrow(/not found/);
    await expect(
      w.them.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: w.theirBoxId }),
    ).rejects.toThrow(/Job not found/);
    await expect(
      w.t.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: w.boxId }),
    ).rejects.toThrow(/Not authenticated/);

    const runId = await startRun(w, w.fx.baseId);
    expect(await w.them.query(api.intakeRuns.getIntakeRun, { runId })).toBeNull();
    expect(await w.them.query(api.intakeRuns.listIntakeMatches, { runId })).toEqual([]);
    expect(await w.them.query(api.intakeRuns.listMyIntakeRuns, {})).toEqual([]);
    expect(await w.t.query(api.intakeRuns.getIntakeRun, { runId })).toBeNull();
    await expect(
      w.them.mutation(api.intakeRuns.pickIntakeCard, {
        runId,
        pairId: w.pairIds[0],
        cardId: w.fx.gooden1,
      }),
    ).rejects.toThrow(/not found/);
    await expect(
      w.them.mutation(api.intakeRuns.setIntakeRunVariant, { runId, variantId: w.fx.baseId }),
    ).rejects.toThrow(/not found/);
    await expect(
      w.them.mutation(api.intakeRuns.setIntakeRunDefaults, { runId, defaults: {} }),
    ).rejects.toThrow(/not found/);
    await expect(
      w.them.mutation(api.intakeRuns.setIntakeRunHome, { runId, homeId: w.theirBoxId }),
    ).rejects.toThrow(/not found/);
    await expect(
      w.me.mutation(api.intakeRuns.setIntakeRunHome, { runId, homeId: w.theirBoxId }),
    ).rejects.toThrow(/not found/);
  });

  test("a run moves to another of the collector's boxes, never to a binder", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    const [otherBox, binder] = await w.t.run(async (ctx) => [
      await ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Row 2", lastUpdated: 0 }),
      await ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Rookies", lastUpdated: 0 }),
    ]);
    await w.me.mutation(api.intakeRuns.setIntakeRunHome, { runId, homeId: otherBox });
    expect((await w.me.query(api.intakeRuns.getIntakeRun, { runId }))?.homeName).toBe("Row 2");
    await expect(
      w.me.mutation(api.intakeRuns.setIntakeRunHome, { runId, homeId: binder }),
    ).rejects.toThrow(/Pick a box/);
  });

  test("a binder run is refused a box, and a run whose home is gone is not moved", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const [binder, otherBinder] = await w.t.run(async (ctx) => [
      await ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Rookies", lastUpdated: 0 }),
      await ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Stars", lastUpdated: 0 }),
    ]);
    const runId = await w.me.mutation(api.intakeRuns.createIntakeRun, {
      jobId: JOB,
      homeId: binder,
      variantId: w.fx.baseId,
    });
    await expect(
      w.me.mutation(api.intakeRuns.setIntakeRunHome, { runId, homeId: w.boxId }),
    ).rejects.toThrow(/Pick a binder/);
    await w.t.run(async (ctx) => ctx.db.delete(binder));
    await expect(
      w.me.mutation(api.intakeRuns.setIntakeRunHome, { runId, homeId: otherBinder }),
    ).rejects.toThrow(/gone/);
  });

  test("a variant with no cards, and a negative price, are refused", async () => {
    const w = await world([{ number: "1" }]);
    await expect(
      w.me.mutation(api.intakeRuns.createIntakeRun, {
        jobId: JOB,
        homeId: w.boxId,
        variantId: w.fx.setId,
      }),
    ).rejects.toThrow(/no cards/);
    await expect(
      w.me.mutation(api.intakeRuns.createIntakeRun, {
        jobId: JOB,
        homeId: w.boxId,
        variantId: w.fx.baseId,
        defaults: { minPriceCents: -5 },
      }),
    ).rejects.toThrow(/Default Price for Run/);
  });
});


describe("the collector's answers (NEO-382)", () => {
  test("after a move, the next save files into the new box", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    const row2 = await w.t.run(async (ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Row 2", lastUpdated: 0 }),
    );
    await w.me.mutation(api.intakeRuns.setIntakeRunHome, { runId, homeId: row2 });
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
    const copies = await copiesOf(w, w.fx.gooden1);
    expect(copies.map((c) => c.homeId)).toEqual([row2]);
  });

  test("a save files the copies with the run's defaults, once", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    const first = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      quantity: 2,
      details: { notes: "From the show" },
    });
    expect(first.alreadySaved).toBe(false);
    // A double click (or a retried request) adds nothing.
    const again = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      quantity: 2,
    });
    expect(again).toEqual({ copyId: first.copyId, alreadySaved: true });

    const copies = await copiesOf(w, w.fx.gooden1);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({
      homeId: w.boxId,
      quantity: 2,
      condition: "Near Mint",
      costCents: 10,
      location: "Shelf 2",
      notes: "From the show",
    });
    const row = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(row).toMatchObject({ savedCopyId: first.copyId, savedQuantity: 2, haveHere: 2 });
    // A saved card is not re-picked.
    await expect(
      w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: w.pairIds[0], cardId: null }),
    ).rejects.toThrow(/already saved/);
  });

  describe("NEO-939: a save puts the serial number on the copy", () => {
    test("the row's own, or the one the save names", async () => {
      const w = await world([
        { number: "1", players: ["Doc Gooden"] },
        { number: "2", players: ["Darryl Strawberry"] },
      ]);
      const runId = await startRun(w, w.fx.baseId);
      const rows = await byPair(w, runId);
      await w.t.run(async (ctx) => {
        for (const pairId of w.pairIds) await ctx.db.patch(rows.get(pairId)!._id, { serialNumber: "57/299" });
      });
      const save = async (pairId: Id<"placeholderPairs">, serialNumber?: string) => {
        const { copyId } = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
          runId,
          pairId,
          quantity: 1,
          ...(serialNumber !== undefined ? { serialNumber } : {}),
        });
        return await w.t.run(async (ctx) => (await ctx.db.get(copyId))!.serialNumber);
      };
      expect(await save(w.pairIds[0])).toBe("57/299");
      expect(await save(w.pairIds[1], "58/299")).toBe("58/299");
    });

    test("one the collector cleared is not saved, and then the count stands", async () => {
      const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
      const runId = await startRun(w, w.fx.baseId);
      const row = (await byPair(w, runId)).get(w.pairIds[0])!;
      await w.t.run((ctx) => ctx.db.patch(row._id, { serialNumber: "57/299" }));
      const args = { runId, pairId: w.pairIds[0], quantity: 2 };
      const { copyId } = await w.me.mutation(api.intakeRuns.saveIntakeMatch, { ...args, serialNumber: "" });
      const copy = await w.t.run(async (ctx) => (await ctx.db.get(copyId))!);
      expect(copy.quantity).toBe(2);
      expect(copy).not.toHaveProperty("serialNumber");
    });
  });

  test("NEO-427: a scanned save keeps its own line beside an identical one", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const twin = await w.t.run((ctx) =>
      ctx.db.insert("collectionCopies", {
        ownerId: ME.subject,
        cardId: w.fx.gooden1,
        homeId: w.boxId,
        quantity: 3,
        condition: "Near Mint",
        costCents: 10,
        location: "Shelf 2",
        lastUpdated: 0,
      }),
    );
    const runId = await startRun(w, w.fx.baseId);
    const saved = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      quantity: 1,
    });
    expect(saved.copyId).not.toBe(twin);
    const copies = await copiesOf(w, w.fx.gooden1);
    expect(copies.map((c) => c.quantity).sort()).toEqual([1, 3]);
    expect(copies.find((c) => c._id === twin)).toMatchObject({ quantity: 3 });
  });

  test("NEO-427: in a binder it takes the first open pocket, not its identical twin's", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.boxId, { kind: "binder" });
      await ctx.db.insert("collectionCopies", {
        ownerId: ME.subject,
        cardId: w.fx.gooden1,
        homeId: w.boxId,
        slot: 0,
        quantity: 3,
        condition: "Near Mint",
        costCents: 10,
        location: "Shelf 2",
        lastUpdated: 0,
      });
    });
    const runId = await startRun(w, w.fx.baseId);
    const { copyId } = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      quantity: 1,
    });
    expect(await w.t.run((ctx) => ctx.db.get(copyId))).toMatchObject({ quantity: 1, slot: 1 });
  });

  test("a double scan is one tile; a re-scan is split off and set aside", async () => {
    const w = await world([
      { number: "2", players: ["Darryl Strawberry"] },
      { number: "2", players: ["Darryl Strawberry"] },
    ]);
    const runId = await startRun(w, w.fx.baseId);
    const pairIds = w.pairIds;
    await w.me.mutation(api.intakeRuns.splitIntakeTile, { runId, pairId: pairIds[0], pairIds });
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: pairIds[1], setAside: true });
    await expect(
      w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: pairIds[1], quantity: 1 }),
    ).rejects.toThrow(/set aside/);
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: pairIds[0], quantity: 1 });
    expect((await copiesOf(w, w.fx.strawberry2)).reduce((n, c) => n + c.quantity, 0)).toBe(1);

    // Brought back, the mark is gone and it counts with its card again.
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: pairIds[1], setAside: false });
    const back = (await byPair(w, runId)).get(pairIds[1])!;
    expect(back.setAside).toBeUndefined();
    expect(back.repeatIsSecondCopy).toBeUndefined();
    expect(back.tile).toMatchObject({ pairIds: [pairIds[1]], canSplit: true });
  });

  test("a pair with no card, or a bad quantity, does not save", async () => {
    const w = await world([
      { number: "77", players: ["Nobody Known"] },
      { number: "1", players: ["Doc Gooden"] },
    ]);
    const runId = await startRun(w, w.fx.baseId);
    await expect(
      w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 }),
    ).rejects.toThrow(/Pick the card/);
    for (const quantity of [0, 1.5, 100_000]) {
      await expect(
        w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[1], quantity }),
      ).rejects.toThrow(/between 1/);
    }
  });

  test("the search finds the variant's cards by number, then by name", async () => {
    const w = await world([{ number: "1" }]);
    const runId = await startRun(w, w.fx.baseId);
    const byNumber = await w.me.query(api.intakeRuns.searchIntakeCards, { runId, q: "#002" });
    expect(byNumber.map((c) => c._id)).toEqual([w.fx.strawberry2]);
    const byName = await w.me.query(api.intakeRuns.searchIntakeCards, { runId, q: "gooden" });
    expect(byName.map((c) => c._id)).toEqual(expect.arrayContaining([w.fx.gooden1]));
    expect(await w.them.query(api.intakeRuns.searchIntakeCards, { runId, q: "1" })).toEqual([]);
  });

  test("a saved or set-aside card is never re-matched; \"Different Cards\" goes when the match moves", async () => {
    const w = await world([
      { number: "1", players: ["Doc Gooden"] },
      { number: "2", players: ["Darryl Strawberry"] },
      { number: "1", players: ["Doc Gooden"] },
    ]);
    const runId = await startRun(w, w.fx.baseId);
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
    await w.me.mutation(api.intakeRuns.splitIntakeTile, { runId, pairId: w.pairIds[2] });

    // A new variant re-matches every open card, and only those.
    await w.me.mutation(api.intakeRuns.setIntakeRunVariant, { runId, variantId: w.fx.goldId, pinned: true, matched: "again" });
    await drainScheduled(w.t);
    const rows = await byPair(w, runId);
    expect(rows.get(w.pairIds[0])).toMatchObject({ cardId: w.fx.gooden1, savedQuantity: 1 });
    expect(rows.get(w.pairIds[1])).toMatchObject({ cardId: w.fx.strawberry2, setAside: true });
    const moved = rows.get(w.pairIds[2])!;
    expect(moved.cardId).toBe(w.fx.gold1);
    expect(moved.repeatIsSecondCopy).toBeUndefined();

    // A saved card takes no more answers.
    await expect(
      w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[0], setAside: true }),
    ).rejects.toThrow(/already saved/);
    await expect(
      w.me.mutation(api.intakeRuns.splitIntakeTile, { runId, pairId: w.pairIds[0] }),
    ).rejects.toThrow(/already saved/);
  });

  test("a save takes up to 999 copies, and a per-card detail left out keeps the run's", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      quantity: 999,
      details: { condition: undefined, location: "Binder 4" },
    });
    const [copy] = await copiesOf(w, w.fx.gooden1);
    expect(copy).toMatchObject({ quantity: 999, condition: "Near Mint", location: "Binder 4" });
    const row = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(row.card).toMatchObject({ _id: w.fx.gooden1, cardNumber: "1" });
  });

  test("the search: an old run with no variant finds nothing, an empty search lists the variant, at most 8", async () => {
    const w = await world([{ number: "1" }, { number: "77", players: ["Nobody Known"] }]);
    const bare = await startLegacyRun(w);
    expect(await w.me.query(api.intakeRuns.searchIntakeCards, { runId: bare, q: "1" })).toEqual([]);
    expect((await byPair(w, bare)).get(w.pairIds[1])!.card).toBeNull();

    await w.me.mutation(api.intakeRuns.setIntakeRunVariant, { runId: bare, variantId: w.fx.baseId, pinned: true });
    const all = await w.me.query(api.intakeRuns.searchIntakeCards, { runId: bare, q: "  " });
    expect(all.map((c) => c._id)).toEqual(
      expect.arrayContaining([w.fx.gooden1, w.fx.strawberry2, w.fx.gooden1Sliding]),
    );
    await w.t.run(async (ctx) => {
      for (let i = 0; i < 12; i++) {
        await insertTestCard(ctx, {
          selectorOptionId: w.fx.baseId,
          cardNumber: `${100 + i}`,
          cardName: `Filler ${i}`,
          platformData: {},
          sortOrder: 100 + i,
          lastUpdated: 0,
        } as never);
      }
    });
    expect(await w.me.query(api.intakeRuns.searchIntakeCards, { runId: bare, q: "filler" })).toHaveLength(8);
  });

  test("another collector cannot save, answer or set aside", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    const pairId = w.pairIds[0];
    await expect(w.them.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId, quantity: 1 })).rejects.toThrow(/not found/);
    await expect(w.them.mutation(api.intakeRuns.splitIntakeTile, { runId, pairId })).rejects.toThrow(/not found/);
    await expect(w.them.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId, setAside: true })).rejects.toThrow(/not found/);
  });
});

describe("NEO-370 — a settled box run kicks the collector's listing drain", () => {
  type W = Awaited<ReturnType<typeof world>>;
  /**
   * Listing started on BSC, and the photo session closed by the collector
   * ("Done adding photos"): the only close that may trigger a sync.
   */
  const listOn = async (w: W) => {
    // NEO-370: a syncing collector's box saves need a price (`listingGate`).
    await priceEveryVariant(w.t, ME.subject);
    await w.t.run(async (ctx) => {
      await ctx.db.insert("marketplaceListingStates", {
        ownerId: ME.subject,
        platform: "bsc",
        listingStartedAt: 1,
        lastUpdated: 0,
      });
      await ctx.db.insert("userProfiles", {
        userId: ME.subject,
        siteCredentials: [{ site: "buysportscards", hasCredentials: true }],
      } as never);
      const job = (await ctx.db.query("placeholderJobs").collect())[0];
      await ctx.db.patch(job._id, { streamClosedBy: "user" });
    });
  };
  const closedBy = (w: W, by: "user" | "idle" | undefined) =>
    w.t.run(async (ctx) => {
      const job = (await ctx.db.query("placeholderJobs").collect())[0];
      await ctx.db.patch(job._id, { streamClosedBy: by });
    });
  const drainsOf = async (w: W) =>
    (await w.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
      f.name.includes("drainOwner"),
    );
  /** Hold the scheduler's clock so a kicked drain stays pending (it would reach BSC). */
  async function held<T>(w: W, body: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      return await body();
    } finally {
      await cancelScheduled(w.t as never);
      vi.useRealTimers();
    }
  }
  const two = () => world([
    { number: "1", players: ["Doc Gooden"] },
    { number: "2", players: ["Darryl Strawberry"] },
  ]);
  /** The third scan is the same card as the first: "Different Cards", so each takes its own line. */
  const differentCards = (w: W, runId: Id<"intakeRuns">) =>
    w.me.mutation(api.intakeRuns.splitIntakeTile, {
      runId,
      pairId: w.pairIds[0],
      pairIds: [w.pairIds[0], w.pairIds[2]],
    });
  const three = () => world([
    { number: "1", players: ["Doc Gooden"] },
    { number: "2", players: ["Darryl Strawberry"] },
    { number: "1", players: ["Doc Gooden"] },
  ]);
  /** A save whose photos have landed, so the test below proves its own rule rather than NEO-427's hold. */
  const saveWithPhotos = async (w: W, runId: Id<"intakeRuns">, pairId: Id<"placeholderPairs">) => {
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId, quantity: 1 });
    await w.t.mutation(internal.intakeRuns.recordIntakePhotos, {
      matchId: await matchOf(w, pairId),
      photos: "attached",
    });
  };

  test("NEO-427: photos on their way hold the kick, and their report (either way) releases it", async () => {
    for (const photos of ["attached", "failed"] as const) {
      const w = await two();
      await listOn(w);
      const runId = await startRun(w, w.fx.baseId);
      await held(w, async () => {
        await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
        await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
        expect(await drainsOf(w)).toEqual([]);
        await w.t.mutation(internal.intakeRuns.recordIntakePhotos, {
          matchId: await matchOf(w, w.pairIds[0]),
          photos,
        });
        expect(await drainsOf(w)).toHaveLength(1);
      });
    }
  });

  test("NEO-427: a pair saved before photos came along (no state) holds nothing", async () => {
    const w = await two();
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
      const matchId = await matchOf(w, w.pairIds[0]);
      await w.t.run((ctx) => ctx.db.patch(matchId, { photos: undefined }));
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
      expect(await drainsOf(w)).toHaveLength(1);
    });
  });

  test("NEO-427: an attach that never reports stops holding once it times out", async () => {
    const w = await two();
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
      await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
      await w.t.mutation(internal.intakeRuns.expireIntakePhotoAttach, {
        matchId: await matchOf(w, w.pairIds[0]),
        attempt: 1,
      });
      expect(await drainsOf(w)).toHaveLength(1);
    });
  });

  test("NEO-427: with several saves pending, only the last report releases the kick", async () => {
    const w = await three();
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await differentCards(w, runId);
      const ids: Array<Id<"intakeMatches">> = [];
      for (const pairId of w.pairIds) {
        await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId, quantity: 1 });
        ids.push(await matchOf(w, pairId));
      }
      const report = (matchId: Id<"intakeMatches">, photos: "attached" | "failed") =>
        w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId, photos });
      await report(ids[2], "attached");
      await report(ids[0], "failed");
      expect(await drainsOf(w)).toEqual([]);
      await report(ids[1], "attached");
      expect(await drainsOf(w)).toHaveLength(1);
    });
  });

  test("NEO-427: a run whose only unsettled rows are failed still settles, and pre-existing rows hold nothing", async () => {
    const w = await three();
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await differentCards(w, runId);
      for (const pairId of w.pairIds) {
        await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId, quantity: 1 });
      }
      const [a, b, c] = await Promise.all(w.pairIds.map((pairId) => matchOf(w, pairId)));
      await w.t.run((ctx) => ctx.db.patch(a, { photos: undefined }));
      await w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId: b, photos: "failed", photoFailure: "scanGone" });
      expect(await drainsOf(w)).toEqual([]); // c is still pending
      await w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId: c, photos: "failed" });
      expect(await drainsOf(w)).toHaveLength(1);
    });
  });

  test("NEO-427: a retry back at pending holds a later kick", async () => {
    const w = await two();
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    const live = async () => (await drainsOf(w)).filter((f) => f.state.kind !== "canceled");
    await held(w, async () => {
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
      await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
      const matchId = await matchOf(w, w.pairIds[0]);
      await w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId, photos: "failed" });
      expect(await live()).toHaveLength(1);
      await cancelScheduled(w.t as never);
      expect(await live()).toEqual([]);
      await w.t.mutation(internal.intakeRuns.beginIntakePhotoRetry, { matchId, ownerId: ME.subject });
      // The set-aside undone and redone is another "answered" moment: the pending retry holds it.
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: false });
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
      expect(await live()).toEqual([]);
      await w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId, photos: "attached" });
      const row = await w.t.run((ctx) => ctx.db.get(matchId));
      expect(row?.photos).toBe("attached");
    });
  });

  test("the last pair answered (a set-aside) kicks one drain; the saves before it kick none", async () => {
    const w = await two();
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      expect(await drainsOf(w)).toEqual([]);
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
      const drains = await drainsOf(w);
      expect(drains.map((d) => d.args[0])).toEqual([{ ownerId: ME.subject, platform: "bsc", kickToken: expect.any(String) }]);
    });
  });

  test("the last pair saved kicks the drain", async () => {
    const w = await two();
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
      expect(await drainsOf(w)).toEqual([]);
      await saveWithPhotos(w, runId, w.pairIds[0]);
      expect(await drainsOf(w)).toHaveLength(1);
    });
  });

  test("photos still processing: every pair saved kicks nothing yet", async () => {
    const w = await two();
    await listOn(w);
    await w.t.run(async (ctx) => {
      const job = (await ctx.db.query("placeholderJobs").collect())[0];
      await ctx.db.patch(job._id, { status: "processing" });
    });
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await saveWithPhotos(w, runId, w.pairIds[1]);
      expect(await drainsOf(w)).toEqual([]);
    });
  });

  test("every pair answered while photos process: the job finishing kicks the drain", async () => {
    for (const finish of ["succeeded", "failed"] as const) {
      const w = await two();
      await listOn(w);
      await w.t.run(async (ctx) => {
        const job = (await ctx.db.query("placeholderJobs").collect())[0];
        await ctx.db.patch(job._id, { status: "processing" });
      });
      const runId = await startRun(w, w.fx.baseId);
      await held(w, async () => {
        await saveWithPhotos(w, runId, w.pairIds[0]);
        await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
        expect(await drainsOf(w)).toEqual([]);
        if (finish === "succeeded") {
          await w.t.mutation(internal.placeholderPipeline.markJobSucceeded, { jobId: JOB });
        } else {
          await w.t.mutation(internal.placeholderPipeline.markJobFailed, { jobId: JOB, errorCode: "TEST" });
        }
        expect((await drainsOf(w)).map((d) => d.args[0])).toEqual([{ ownerId: ME.subject, platform: "bsc", kickToken: expect.any(String) }]);
      });
    }
  });

  test("a job finishing with a pair still unanswered kicks nothing", async () => {
    const w = await two();
    await listOn(w);
    await w.t.run(async (ctx) => {
      const job = (await ctx.db.query("placeholderJobs").collect())[0];
      await ctx.db.patch(job._id, { status: "processing" });
    });
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await w.t.mutation(internal.placeholderPipeline.markJobSucceeded, { jobId: JOB });
      expect(await drainsOf(w)).toEqual([]);
    });
  });

  test("everything set aside (nothing saved) kicks nothing", async () => {
    const w = await two();
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[0], setAside: true });
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
      expect(await drainsOf(w)).toEqual([]);
    });
  });

  test("a binder run never kicks: the home is read first and a binder is not for sale", async () => {
    const w = await two();
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.boxId, { kind: "binder" });
    });
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await saveWithPhotos(w, runId, w.pairIds[1]);
      expect(await drainsOf(w)).toEqual([]);
    });
  });

  test("a job that already failed counts as finished: the last save kicks the drain", async () => {
    const w = await two();
    await listOn(w);
    await w.t.run(async (ctx) => {
      const job = (await ctx.db.query("placeholderJobs").collect())[0];
      await ctx.db.patch(job._id, { status: "failed" });
    });
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      expect(await drainsOf(w)).toEqual([]);
      await saveWithPhotos(w, runId, w.pairIds[1]);
      expect(await drainsOf(w)).toHaveLength(1);
    });
  });

  describe("the settle scan is bounded", () => {
    /** Pad the run with already-set-aside rows so it holds `total` match rows. */
    async function padTo(w: W, runId: Id<"intakeRuns">, total: number) {
      await w.t.run(async (ctx) => {
        const have = (await ctx.db.query("intakeMatches").withIndex("by_run", (q) => q.eq("runId", runId)).collect()).length;
        for (let i = have; i < total; i++) {
          await ctx.db.insert("intakeMatches", {
            runId,
            userId: ME.subject,
            pairId: w.pairIds[0],
            frontIndex: 1000 + 2 * i,
            backIndex: 1001 + 2 * i,
            readKey: `pad-${i}`,
            confidence: 0,
            band: "none",
            reason: "playerOnly",
            candidates: [],
            variations: [],
            setAside: true,
          });
        }
      });
    }

    test("a run of exactly INTAKE_SETTLE_SCAN rows still settles and kicks", async () => {
      const w = await two();
      await listOn(w);
      const runId = await startRun(w, w.fx.baseId);
      await padTo(w, runId, INTAKE_SETTLE_SCAN);
      await held(w, async () => {
        await saveWithPhotos(w, runId, w.pairIds[0]);
        await saveWithPhotos(w, runId, w.pairIds[1]);
        expect(await drainsOf(w)).toHaveLength(1);
      });
    });

    test("a run larger than INTAKE_SETTLE_SCAN is not checked on a save: no kick", async () => {
      const w = await two();
      await listOn(w);
      const runId = await startRun(w, w.fx.baseId);
      await padTo(w, runId, INTAKE_SETTLE_SCAN + 1);
      await held(w, async () => {
        await saveWithPhotos(w, runId, w.pairIds[0]);
        await saveWithPhotos(w, runId, w.pairIds[1]);
        expect(await drainsOf(w)).toEqual([]);
      });
    });
  });

  test("\"Different Cards\" kicks nothing; a raise, with no photo job, makes the settle check itself", async () => {
    const w = await world([
      { number: "1", players: ["Doc Gooden"] },
      { number: "2", players: ["Darryl Strawberry"] },
      { number: "2", players: ["Darryl Strawberry"] },
    ]);
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await saveWithPhotos(w, runId, w.pairIds[1]);
      expect(await drainsOf(w)).toEqual([]);
      const before = enqueued().mock.calls.length;
      await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[2], quantity: 1 });
      expect(enqueued().mock.calls.length).toBe(before);
      expect((await copiesOf(w, w.fx.strawberry2)).map((c) => c.quantity)).toEqual([2]);
      expect(await drainsOf(w)).toHaveLength(1);
    });
  });

  test("a second scan set aside settles the run and kicks", async () => {
    const w = await world([
      { number: "2", players: ["Darryl Strawberry"] },
      { number: "2", players: ["Darryl Strawberry"] },
    ]);
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
      expect(await drainsOf(w)).toHaveLength(1);
    });
  });

  test("bringing a set-aside pair back (setAside: false) kicks nothing, and the run is unsettled again", async () => {
    const w = await two();
    await listOn(w);
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: false });
      expect(await drainsOf(w)).toEqual([]);
      // The brought-back pair is open again: saving the other alone does not settle.
      await saveWithPhotos(w, runId, w.pairIds[0]);
      expect(await drainsOf(w)).toEqual([]);
    });
  });

  test("a session closed by the idle sweep never kicks, however settled the run", async () => {
    const w = await two();
    await listOn(w);
    await closedBy(w, "idle");
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await saveWithPhotos(w, runId, w.pairIds[1]);
      expect(await drainsOf(w)).toEqual([]);
    });
  });

  test("a finished job no one closed (an upload batch, or a session before this rule) never kicks", async () => {
    const w = await two();
    await listOn(w);
    await closedBy(w, undefined);
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await saveWithPhotos(w, runId, w.pairIds[1]);
      expect(await drainsOf(w)).toEqual([]);
    });
  });

  test("every pair answered while still collecting: Done adding photos closes the session and kicks", async () => {
    const w = await two();
    await listOn(w);
    await w.t.run(async (ctx) => {
      const job = (await ctx.db.query("placeholderJobs").collect())[0];
      await ctx.db.patch(job._id, {
        status: "collecting",
        streamClosedBy: undefined,
        totalImages: 4,
        processedImages: 4,
        failedImages: 0,
        lastActivityAt: Date.now(),
      });
    });
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[1], setAside: true });
      expect(await drainsOf(w)).toEqual([]);
      const closed = await w.me.mutation(api.placeholderStream.closePlaceholderStream, { jobId: JOB });
      expect(closed).toMatchObject({ closed: true, status: "succeeded" });
      const job = await w.t.run(async (ctx) => (await ctx.db.query("placeholderJobs").collect())[0]);
      expect(job.streamClosedBy).toBe("user");
      expect((await drainsOf(w)).map((d) => d.args[0])).toEqual([{ ownerId: ME.subject, platform: "bsc", kickToken: expect.any(String) }]);
    });
  });

  test("the idle sweep closing a settled session records it and kicks nothing", async () => {
    const w = await two();
    await listOn(w);
    await w.t.run(async (ctx) => {
      const job = (await ctx.db.query("placeholderJobs").collect())[0];
      await ctx.db.patch(job._id, {
        status: "collecting",
        streamClosedBy: undefined,
        totalImages: 4,
        processedImages: 4,
        failedImages: 0,
        lastActivityAt: 1,
      });
    });
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await saveWithPhotos(w, runId, w.pairIds[1]);
      expect(await w.t.mutation(internal.placeholderStream.sweepIdleStreams, {})).toMatchObject({ closed: 1 });
      const job = await w.t.run(async (ctx) => (await ctx.db.query("placeholderJobs").collect())[0]);
      expect(job.streamClosedBy).toBe("idle");
      expect(job.status).toBe("succeeded");
      expect(await drainsOf(w)).toEqual([]);
    });
  });

  test("an in-person box (not listed on marketplaces) never kicks", async () => {
    const w = await two();
    await listOn(w);
    await w.t.run((ctx) => ctx.db.patch(w.boxId, { listedOnMarketplaces: false }));
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await saveWithPhotos(w, runId, w.pairIds[1]);
      expect(await drainsOf(w)).toEqual([]);
    });
  });

  test("a collector not listing (no saved sign-in started it): the settled run schedules no drain", async () => {
    const w = await two();
    await listOn(w);
    await w.t.run(async (ctx) => {
      const state = (await ctx.db.query("marketplaceListingStates").collect())[0];
      await ctx.db.patch(state._id, { listingStartedAt: undefined });
    });
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await saveWithPhotos(w, runId, w.pairIds[1]);
      expect(await drainsOf(w)).toEqual([]);
    });
  });

  test("a collector who lists nowhere: the settled run schedules no drain", async () => {
    const w = await two();
    const runId = await startRun(w, w.fx.baseId);
    await held(w, async () => {
      await saveWithPhotos(w, runId, w.pairIds[0]);
      await saveWithPhotos(w, runId, w.pairIds[1]);
      expect(await drainsOf(w)).toEqual([]);
    });
  });
});

describe("NEO-427 — a save's photos", () => {
  type W = Awaited<ReturnType<typeof world>>;
  async function saved(w: W) {
    const runId = await startRun(w, w.fx.baseId);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      quantity: 1,
    });
    const matchId = await matchOf(w, w.pairIds[0]);
    return { runId, copyId, matchId };
  }
  const tile = async (w: W, runId: Id<"intakeRuns">) => {
    const rows = await w.me.query(api.intakeRuns.listIntakeMatches, { runId });
    const { photos, photoFailure } = rows[0];
    return { photos, photoFailure };
  };
  const fail = (w: W, matchId: Id<"intakeMatches">, photoFailure: "scanGone" | "unusable" | "error") =>
    w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId, photos: "failed", photoFailure });
  const live = (w: W, copyId: Id<"collectionCopies">, side: "front" | "back") =>
    w.t.run(async (ctx) => {
      await ctx.db.insert("collectionCopyPhotos", {
        ownerId: ME.subject,
        copyId,
        side,
        token: `${side}${"0".repeat(32 - side.length)}`,
        contentType: "image/jpeg",
        imageBytes: 1,
        thumbBytes: 1,
        status: "live",
        since: 0,
      });
      await ctx.db.patch(copyId, { hasPhotos: true });
    });
  const one = () => world([{ number: "1", players: ["Doc Gooden"] }]);
  const scheduledNames = async (w: W) =>
    (await w.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).map((f) => f.name);

  afterEach(async () => {
    for (const t of harnesses) await cancelScheduled(t as never);
    vi.useRealTimers();
  });

  test("a save goes pending and queues the attach and its timeout; saving again queues nothing", async () => {
    const w = await one();
    const { runId, copyId, matchId } = await saved(w);
    expect(await tile(w, runId)).toEqual({ photos: "pending", photoFailure: undefined });
    expect(enqueued()).toHaveBeenCalledTimes(1);
    expect(enqueued().mock.calls[0][2]).toEqual({ matchId });
    expect((await scheduledNames(w)).filter((n) => n.includes("attachIntakePhotos"))).toEqual([]);
    expect((await scheduledNames(w)).filter((n) => n.includes("expireIntakePhotoAttach"))).toHaveLength(1);
    const before = (await scheduledNames(w)).length;
    await expect(
      w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 }),
    ).resolves.toEqual({ copyId, alreadySaved: true });
    expect((await scheduledNames(w)).length).toBe(before);
    expect(enqueued()).toHaveBeenCalledTimes(1);
    expect(await w.t.query(internal.intakeRuns.intakePhotoWork, { matchId })).toEqual({
      ownerId: ME.subject,
      copyId,
      jobId: JOB,
      frontIndex: 0,
      backIndex: 1,
    });
    expect(await w.t.query(internal.intakeRuns.intakeRunSavedMatches, { runId })).toEqual([matchId]);
  });

  test("a row not saved yet has no photo work, and isn't among a run's saved rows", async () => {
    const w = await one();
    const runId = await startRun(w, w.fx.baseId);
    const matchId = await matchOf(w, w.pairIds[0]);
    expect(await w.t.query(internal.intakeRuns.intakePhotoWork, { matchId })).toBeNull();
    expect(await w.t.query(internal.intakeRuns.intakeRunSavedMatches, { runId })).toEqual([]);
  });

  test("a report sets the state; a late failure never takes back photos that landed", async () => {
    const w = await one();
    const { runId, matchId } = await saved(w);
    await fail(w, matchId, "scanGone");
    expect(await tile(w, runId)).toEqual({ photos: "failed", photoFailure: "scanGone" });
    await w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId, photos: "attached" });
    expect(await tile(w, runId)).toEqual({ photos: "attached", photoFailure: undefined });
    await fail(w, matchId, "error");
    expect(await tile(w, runId)).toEqual({ photos: "attached", photoFailure: undefined });
  });

  test("the timeout calls a pending attach failed, and leaves any other state alone", async () => {
    const w = await one();
    const { runId, matchId } = await saved(w);
    await w.t.mutation(internal.intakeRuns.expireIntakePhotoAttach, { matchId, attempt: 1 });
    expect(await tile(w, runId)).toEqual({ photos: "failed", photoFailure: "error" });
    await fail(w, matchId, "scanGone");
    await w.t.mutation(internal.intakeRuns.expireIntakePhotoAttach, { matchId, attempt: 1 });
    expect(await tile(w, runId)).toEqual({ photos: "failed", photoFailure: "scanGone" });
  });

  test("the timeout firing after the photos landed changes nothing, and a missing row is a no-op", async () => {
    const w = await one();
    const { runId, matchId } = await saved(w);
    await w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId, photos: "attached" });
    await w.t.mutation(internal.intakeRuns.expireIntakePhotoAttach, { matchId, attempt: 1 });
    expect(await tile(w, runId)).toEqual({ photos: "attached", photoFailure: undefined });
    await w.t.run((ctx) => ctx.db.delete(matchId));
    await expect(w.t.mutation(internal.intakeRuns.expireIntakePhotoAttach, { matchId, attempt: 1 })).resolves.toBeNull();
    await expect(
      w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId, photos: "attached" }),
    ).resolves.toBeNull();
  });

  test("Try again is refused on a row with no photo state, and on one still pending", async () => {
    const w = await one();
    const { matchId } = await saved(w);
    const retry = () => w.t.mutation(internal.intakeRuns.beginIntakePhotoRetry, { matchId, ownerId: ME.subject });
    await w.t.run((ctx) => ctx.db.patch(matchId, { photos: undefined }));
    await expect(retry()).rejects.toThrow(/on their way/);
    await w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId, photos: "attached" });
    await expect(retry()).rejects.toThrow(/on their way/);
  });

  test("Try again: only the owner's failed row, with its copy still there, goes back to pending", async () => {
    const w = await one();
    const { runId, copyId, matchId } = await saved(w);
    const retry = (ownerId: string) => w.t.mutation(internal.intakeRuns.beginIntakePhotoRetry, { matchId, ownerId });
    await expect(retry(ME.subject)).rejects.toThrow(/on their way/);
    await fail(w, matchId, "error");
    await expect(retry(THEM.subject)).rejects.toThrow(/isn't in this run/);
    const timeouts = async () => (await scheduledNames(w)).filter((n) => n.includes("expireIntakePhotoAttach")).length;
    const before = await timeouts();
    await retry(ME.subject);
    expect(await tile(w, runId)).toEqual({ photos: "pending", photoFailure: undefined });
    expect(await timeouts()).toBe(before + 1);
    expect(enqueued()).toHaveBeenCalledTimes(2);
    expect(enqueued().mock.calls[1][2]).toEqual({ matchId });
    await fail(w, matchId, "error");
    await w.t.run((ctx) => ctx.db.delete(copyId));
    await expect(retry(ME.subject)).rejects.toThrow(/left your collection/);
  });

  test("a stale timer does nothing: a Try again gets its full time", async () => {
    const w = await one();
    const { runId, matchId } = await saved(w);
    await fail(w, matchId, "error");
    await w.t.mutation(internal.intakeRuns.beginIntakePhotoRetry, { matchId, ownerId: ME.subject });
    await w.t.mutation(internal.intakeRuns.expireIntakePhotoAttach, { matchId, attempt: 1 });
    expect(await tile(w, runId)).toEqual({ photos: "pending", photoFailure: undefined });
    await w.t.mutation(internal.intakeRuns.expireIntakePhotoAttach, { matchId, attempt: 2 });
    expect(await tile(w, runId)).toEqual({ photos: "failed", photoFailure: "error" });
  });

  test("Try again is refused when it can't help, in words that say what to do", async () => {
    const w = await one();
    const { runId, matchId } = await saved(w);
    const retry = () => w.t.mutation(internal.intakeRuns.beginIntakePhotoRetry, { matchId, ownerId: ME.subject });
    const offered = async () => (await w.me.query(api.intakeRuns.listIntakeMatches, { runId }))[0].photoCanRetry;
    await fail(w, matchId, "scanGone");
    expect(await offered()).toBe(false);
    await expect(retry()).rejects.toThrow("Those scans aged out. Add a photo from the card instead.");
    await fail(w, matchId, "unusable");
    expect(await offered()).toBe(false);
    await expect(retry()).rejects.toThrow("Those scans won't cut it. Add a photo from the card instead.");
    expect(await tile(w, runId)).toEqual({ photos: "failed", photoFailure: "unusable" });
  });

  test("Try again runs out after its tries, the save's included", async () => {
    const w = await one();
    const { runId, matchId } = await saved(w);
    const offered = async () => (await w.me.query(api.intakeRuns.listIntakeMatches, { runId }))[0].photoCanRetry;
    for (let attempt = 1; attempt < MAX_INTAKE_PHOTO_ATTEMPTS; attempt++) {
      await fail(w, matchId, "error");
      expect(await offered()).toBe(true);
      await w.t.mutation(internal.intakeRuns.beginIntakePhotoRetry, { matchId, ownerId: ME.subject });
    }
    await fail(w, matchId, "error");
    expect(await offered()).toBe(false);
    await expect(
      w.t.mutation(internal.intakeRuns.beginIntakePhotoRetry, { matchId, ownerId: ME.subject }),
    ).rejects.toThrow(`We've tried these scans ${MAX_INTAKE_PHOTO_ATTEMPTS} times. Add a photo from the card instead.`);
    expect(enqueued()).toHaveBeenCalledTimes(MAX_INTAKE_PHOTO_ATTEMPTS);
  });

  test("a side the scan landed on stays done, so a photo taken off doesn't keep the tile asking", async () => {
    const w = await one();
    const { runId, copyId, matchId } = await saved(w);
    const side = (s: "front" | "back") => w.t.mutation(internal.intakeRuns.recordIntakePhotoSide, { matchId, side: s });
    await side("front");
    await side("front");
    expect((await w.t.run((ctx) => ctx.db.get(matchId)))?.photoSidesAttached).toEqual(["front"]);
    expect((await w.t.query(internal.intakeRuns.intakePhotoWork, { matchId }))?.photoSidesAttached).toEqual(["front"]);
    await fail(w, matchId, "error");
    // The front landed and was taken off; the back never came.
    expect(await tile(w, runId)).toEqual({ photos: "failed", photoFailure: "error" });
    await live(w, copyId, "back");
    expect(await tile(w, runId)).toEqual({ photos: "attached", photoFailure: undefined });
    await w.t.run((ctx) => ctx.db.delete(matchId));
    await expect(side("back")).resolves.toBeNull();
  });

  describe("a hand-added twin stays out of a line whose photos are due", () => {
    const addTwin = (w: W) =>
      w.me.mutation(api.collection.addLineItem, {
        cardId: w.fx.gooden1,
        details: { quantity: 1, condition: "Near Mint", costCents: 10, location: "Shelf 2", homeId: w.boxId },
      });
    const lines = async (w: W) =>
      (await w.t.run((ctx) => ctx.db.query("collectionCopies").collect())).map((c) => c.quantity).sort();

    test("while they're on their way", async () => {
      const w = await one();
      await saved(w);
      await addTwin(w);
      expect(await lines(w)).toEqual([1, 1]);
    });

    test("after a failure, with Try again left", async () => {
      const w = await one();
      const { matchId } = await saved(w);
      await fail(w, matchId, "error");
      await addTwin(w);
      expect(await lines(w)).toEqual([1, 1]);
    });

    test("in a binder it takes the next pocket, rather than being refused the line's", async () => {
      const w = await one();
      await w.t.run((ctx) => ctx.db.patch(w.boxId, { kind: "binder" }));
      const { copyId } = await saved(w);
      const { copyId: twin } = await addTwin(w);
      expect(twin).not.toBe(copyId);
      const [a, b] = await w.t.run(async (ctx) => [await ctx.db.get(copyId), await ctx.db.get(twin)]);
      expect(a).toMatchObject({ slot: 0, quantity: 1 });
      expect(b).toMatchObject({ slot: 1, quantity: 1 });
    });

    test("through the box's quantity field too", async () => {
      const w = await one();
      const { copyId } = await saved(w);
      const acquiredOn = "2026-01-01";
      await w.t.run(async (ctx) => {
        const condition = await defaultConditionOf(ctx as never, ME.subject);
        await ctx.db.patch(copyId, { condition, acquiredOn, costCents: undefined, location: undefined });
      });
      await w.me.mutation(api.collectionInventory.setBoxQuantity, {
        cardId: w.fx.gooden1,
        boxId: w.boxId,
        quantity: 2,
        acquiredOn,
      });
      expect(await lines(w)).toEqual([1, 1]);
    });

    test("a line whose photos landed (attached, none left on it) folds as a plain stack", async () => {
      const w = await one();
      const { copyId, matchId } = await saved(w);
      await w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId, photos: "attached" });
      const { copyId: twin } = await addTwin(w);
      expect(twin).toBe(copyId);
      expect(await lines(w)).toEqual([2]);
    });

    test("a hand line already there takes the twin; the scanned line is left out of the stack", async () => {
      const w = await one();
      const hand = await addTwin(w); // first, so it is the plain line
      const { copyId: scanned } = await saved(w);
      expect(scanned).not.toBe(hand.copyId);
      const { copyId: again } = await addTwin(w);
      expect(again).toBe(hand.copyId);
      const quantities = await w.t.run(async (ctx) => [
        (await ctx.db.get(hand.copyId))?.quantity,
        (await ctx.db.get(scanned))?.quantity,
      ]);
      expect(quantities).toEqual([2, 1]);
    });

    test("NEO-427 gap: moving a hand copy onto a line whose photos are due does not stack it there", async () => {
      const w = await one();
      const { copyId: scanned } = await saved(w);
      const other = await w.t.run((ctx) =>
        ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Second", lastUpdated: 0 }),
      );
      const { copyId: hand } = await w.me.mutation(api.collection.addLineItem, {
        cardId: w.fx.gooden1,
        details: { quantity: 1, condition: "Near Mint", costCents: 10, location: "Shelf 2", homeId: other },
      });
      await w.me.mutation(api.collection.moveCopy, { copyId: hand, toHomeId: w.boxId });
      expect(await lines(w)).toEqual([1, 1]);
      expect((await w.t.run((ctx) => ctx.db.get(scanned)))?.quantity).toBe(1);
    });

    test("NEO-427 gap: moving the scanned line itself onto an identical line elsewhere keeps its copy for the photos", async () => {
      const w = await one();
      const { copyId: scanned } = await saved(w);
      const other = await w.t.run((ctx) =>
        ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Second", lastUpdated: 0 }),
      );
      await w.me.mutation(api.collection.addLineItem, {
        cardId: w.fx.gooden1,
        details: { quantity: 1, condition: "Near Mint", costCents: 10, location: "Shelf 2", homeId: other },
      });
      await w.me.mutation(api.collection.moveCopy, { copyId: scanned, toHomeId: other });
      // The photos are still due on this copy: it must still be there for them.
      expect(await w.t.run((ctx) => ctx.db.get(scanned))).not.toBeNull();
    });

    test.each([
      ["aged-out scans", "scanGone"],
      ["unusable scans", "unusable"],
    ] as const)("Try again can't help %s, so the line folds again", async (_label, photoFailure) => {
      const w = await one();
      const { copyId, matchId } = await saved(w);
      await fail(w, matchId, photoFailure);
      const { copyId: twin } = await addTwin(w);
      expect(twin).toBe(copyId);
      expect(await lines(w)).toEqual([2]);
    });

    test("out of tries, the line folds again", async () => {
      const w = await one();
      const { copyId, matchId } = await saved(w);
      await w.t.run((ctx) => ctx.db.patch(matchId, { photos: "failed", photoFailure: "error", photoAttempt: MAX_INTAKE_PHOTO_ATTEMPTS }));
      expect(await w.t.run((ctx) => lineAwaitingScans(ctx, copyId))).toBe(false);
      const { copyId: twin } = await addTwin(w);
      expect(twin).toBe(copyId);
    });

    test("a moved binder line takes an open pocket, not its twin's", async () => {
      const w = await one();
      const { copyId: scanned } = await saved(w);
      const binder = await w.t.run((ctx) =>
        ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Second", lastUpdated: 0 }),
      );
      await w.me.mutation(api.collection.addLineItem, {
        cardId: w.fx.gooden1,
        details: { quantity: 1, condition: "Near Mint", costCents: 10, location: "Shelf 2", homeId: binder },
      });
      await w.me.mutation(api.collection.moveCopy, { copyId: scanned, toHomeId: binder });
      expect(await w.t.run((ctx) => ctx.db.get(scanned))).toMatchObject({ homeId: binder, slot: 1, quantity: 1 });
    });

    test("moving part of the line lets the part that leaves fold; the line stays", async () => {
      const w = await one();
      const { copyId: scanned } = await saved(w);
      await w.t.run((ctx) => ctx.db.patch(scanned, { quantity: 3 }));
      const other = await w.t.run((ctx) =>
        ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Second", lastUpdated: 0 }),
      );
      const row = await w.t.run((ctx) => ctx.db.get(scanned));
      const { copyId: hand } = await w.me.mutation(api.collection.addLineItem, {
        cardId: w.fx.gooden1,
        details: {
          quantity: 1,
          condition: row?.condition ?? "Near Mint",
          costCents: row?.costCents,
          location: row?.location,
          acquiredOn: row?.acquiredOn,
          homeId: other,
        },
      });
      await w.me.mutation(api.collection.moveCopy, { copyId: scanned, toHomeId: other, quantity: 2 });
      const [left, stack] = await w.t.run(async (ctx) => [await ctx.db.get(scanned), await ctx.db.get(hand)]);
      expect(left?.quantity).toBe(1);
      expect(stack?.quantity).toBe(3);
    });

    test("emptying a box never merges the line away, nor stacks onto one", async () => {
      const w = await one();
      const { copyId: scanned } = await saved(w);
      const unsorted = await w.t.run((ctx) =>
        ctx.db.insert("collectionContainers", {
          ownerId: ME.subject,
          kind: "box",
          name: "Unsorted",
          system: "unsorted",
          lastUpdated: 0,
        }),
      );
      const row = await w.t.run((ctx) => ctx.db.get(scanned));
      await w.me.mutation(api.collection.addLineItem, {
        cardId: w.fx.gooden1,
        details: {
          quantity: 1,
          condition: row?.condition ?? "Near Mint",
          costCents: row?.costCents,
          location: row?.location,
          acquiredOn: row?.acquiredOn,
          homeId: unsorted,
        },
      });
      await w.me.mutation(api.collectionContainers.empty, { containerId: w.boxId });
      expect(await w.t.run((ctx) => ctx.db.get(scanned))).toMatchObject({ homeId: unsorted, quantity: 1 });
      expect(await lines(w)).toEqual([1, 1]);
    });

    test("a line with no photo state folds as ever", async () => {
      const w = await one();
      const { copyId, matchId } = await saved(w);
      await w.t.run((ctx) => ctx.db.patch(matchId, { photos: undefined }));
      const { copyId: twin } = await addTwin(w);
      expect(twin).toBe(copyId);
      expect(await lines(w)).toEqual([2]);
    });
  });

  test("a failed tile stops asking when the copy leaves, or the collector makes it up by hand", async () => {
    const w = await one();
    const { runId, copyId, matchId } = await saved(w);
    // Aged-out scans asked for a photo: any one answers them.
    await fail(w, matchId, "scanGone");
    expect(await tile(w, runId)).toEqual({ photos: "failed", photoFailure: "scanGone" });
    await live(w, copyId, "back");
    expect(await tile(w, runId)).toEqual({ photos: "attached", photoFailure: undefined });
    // Try again asks for both sides: one is not enough.
    await fail(w, matchId, "error");
    expect(await tile(w, runId)).toEqual({ photos: "failed", photoFailure: "error" });
    await live(w, copyId, "front");
    expect(await tile(w, runId)).toEqual({ photos: "attached", photoFailure: undefined });
    await w.t.run(async (ctx) => {
      await ctx.db.delete(copyId);
    });
    expect(await tile(w, runId)).toEqual({ photos: undefined, photoFailure: undefined });
  });
});

describe("seedMyTestSavedPhotoFailureRun (the E2E fixture)", () => {
  const before = process.env.TESTING_RESET_SECRET;
  afterEach(() => {
    if (before === undefined) delete process.env.TESTING_RESET_SECRET;
    else process.env.TESTING_RESET_SECRET = before;
  });
  const USER = { subject: "user_seedSavedPhotos01", role: "admin" };
  const catalog = async () => {
    const t = convexTest(schema, modules);
    rateLimiterTest.register(t, "rateLimiter");
    harnesses.push(t);
    await seedCollectionCatalog(t);
    return t;
  };

  test.each([
    ["scanGone", false],
    ["unusable", false],
    ["error", true],
  ] as const)("%s: a Saved tile over a real copy, in its own box and set", async (photoFailure, canRetry) => {
    process.env.TESTING_RESET_SECRET = "test-only";
    const t = await catalog();
    const me = t.withIdentity(USER);
    const { runId, copyId } = await me.mutation(api.testing.seedMyTestSavedPhotoFailureRun, { photoFailure });
    const [row] = await me.query(api.intakeRuns.listIntakeMatches, { runId });
    expect(row).toMatchObject({
      photos: "failed",
      photoFailure,
      photoCanRetry: canRetry,
      savedCopyId: copyId,
      savedQuantity: 1,
      card: { cardNumber: "1", cardName: "Testcard" },
    });
    const { copy, home, set } = await t.run(async (ctx) => {
      const copy = (await ctx.db.get(copyId))!;
      return { copy, home: await ctx.db.get(copy.homeId), set: await ctx.db.get(copy.setId as Id<"selectorOptions">) };
    });
    expect(copy).toMatchObject({ ownerId: USER.subject, quantity: 1 });
    expect(home).toMatchObject({ ownerId: USER.subject, kind: "box", listedOnMarketplaces: false });
    expect(set?.value).toBe(home?.name);
    expect(await me.query(api.intakeRuns.getIntakeRun, { runId })).not.toBeNull();
  });

  test("Try again on the error state runs the retry path", async () => {
    process.env.TESTING_RESET_SECRET = "test-only";
    const t = await catalog();
    const me = t.withIdentity(USER);
    const { runId } = await me.mutation(api.testing.seedMyTestSavedPhotoFailureRun, { photoFailure: "error" });
    const [row] = await me.query(api.intakeRuns.listIntakeMatches, { runId });
    await t.mutation(internal.intakeRuns.beginIntakePhotoRetry, { matchId: row._id, ownerId: USER.subject });
    expect((await me.query(api.intakeRuns.listIntakeMatches, { runId }))[0].photos).toBe("pending");
    expect(enqueued()).toHaveBeenCalledTimes(1);
    await cancelScheduled(t as never);
  });

  test("fails closed without the testing flag, refuses a signed-out caller, and needs the real chain", async () => {
    delete process.env.TESTING_RESET_SECRET;
    const t = await catalog();
    await expect(
      t.withIdentity(USER).mutation(api.testing.seedMyTestSavedPhotoFailureRun, { photoFailure: "error" }),
    ).rejects.toThrow(/not enabled on this deployment/i);
    process.env.TESTING_RESET_SECRET = "test-only";
    await expect(t.mutation(api.testing.seedMyTestSavedPhotoFailureRun, { photoFailure: "error" })).rejects.toThrow(
      /not authenticated/i,
    );
    const bare = convexTest(schema, modules);
    rateLimiterTest.register(bare, "rateLimiter");
    await expect(
      bare.withIdentity(USER).mutation(api.testing.seedMyTestSavedPhotoFailureRun, { photoFailure: "error" }),
    ).rejects.toThrow(/needs Baseball > 2024 > Topps/);
    expect(await t.run((ctx) => ctx.db.query("intakeMatches").collect())).toEqual([]);
  });
});

describe("the set builder reset", () => {
  test("drains intake matches and runs, matches first", async () => {
    const w = await world([
      { number: "1", players: ["Doc Gooden"] },
      { number: "2", players: ["Darryl Strawberry"] },
    ]);
    await startRun(w, w.fx.baseId);
    vi.stubEnv("ALLOW_RESET_SET_BUILDER_DATA", "true");
    try {
      const r = await w.t.mutation(internal.selectorOptions.resetIntakeRunsBatch, {});
      expect(r).toEqual({ deleted: 3, hasMore: false });
    } finally {
      vi.unstubAllEnvs();
    }
    const left = await w.t.run(async (ctx) => [
      ...(await ctx.db.query("intakeMatches").collect()),
      ...(await ctx.db.query("intakeRuns").collect()),
    ]);
    expect(left).toEqual([]);
  });
});

describe("NEO-452 — every new run starts with a set", () => {
  const runs = (w: Awaited<ReturnType<typeof world>>) =>
    w.t.run((ctx) => ctx.db.query("intakeRuns").collect());
  const refusal = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error("expected a refusal");
      },
      (error: { data?: unknown }) => error.data,
    );

  test("a new run with no variant is refused in words the screen can show, writing nothing", async () => {
    const w = await world([{ number: "1" }]);
    expect(
      await refusal(w.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: w.boxId })),
    ).toEqual({ code: "COLLECTION_INVALID", message: "Pick a set first: cards are matched in it." });
    expect(await runs(w)).toEqual([]);
  });

  test("a binder run is refused with no variant just the same", async () => {
    const w = await world([{ number: "1" }]);
    const binder = await w.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Rookies", lastUpdated: 0 }),
    );
    expect(await refusal(w.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: binder }))).toMatchObject({
      message: "Pick a set first: cards are matched in it.",
    });
  });

  test("a Min-priced run with no set is refused on the set, not on a price it can't look up", async () => {
    const w = await world([{ number: "1" }]);
    await w.t.run((ctx) =>
      ctx.db.insert("marketplaceListingStates", {
        ownerId: ME.subject,
        platform: "bsc",
        listingStartedAt: 1,
        lastUpdated: 0,
      }),
    );
    expect(
      await refusal(
        w.me.mutation(api.intakeRuns.createIntakeRun, {
          jobId: JOB,
          homeId: w.boxId,
          defaults: { condition: "Near Mint", minPriceCents: 75 },
        }),
      ),
    ).toMatchObject({ message: "Pick a set first: cards are matched in it." });
    expect(await runs(w)).toEqual([]);
  });

  test("a retry on a job that already has its run returns that run, even from a tab that sends no set", async () => {
    const w = await world([{ number: "1" }]);
    const first = await startRun(w, w.fx.baseId);
    const retry = await w.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: w.boxId });
    expect(retry).toBe(first);
    expect(await runs(w)).toHaveLength(1);
  });

  test("an old run with no set returns to a retry too, and stays without one", async () => {
    const w = await world([{ number: "1" }]);
    const old = await startLegacyRun(w);
    expect(await w.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: w.boxId })).toBe(old);
    expect((await runs(w))[0].variantId).toBeUndefined();
  });

  test("a retry naming a set that has since lost its cards still gets its run back", async () => {
    const w = await world([{ number: "1" }]);
    const first = await startRun(w, w.fx.baseId);
    await w.t.run(async (ctx) => {
      for (const card of await ctx.db.query("cardChecklist").collect()) await ctx.db.delete(card._id);
    });
    const retry = await w.me.mutation(api.intakeRuns.createIntakeRun, {
      jobId: JOB,
      homeId: w.boxId,
      variantId: w.fx.baseId,
    });
    expect(retry).toBe(first);
    expect(await runs(w)).toHaveLength(1);
    // A retry naming a set that left the catalog altogether gets it too.
    await w.t.run((ctx) => ctx.db.delete(w.fx.baseId));
    expect(
      await w.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: w.boxId, variantId: w.fx.baseId }),
    ).toBe(first);
  });

  test("a set with no cards is refused in readable words", async () => {
    const w = await world([{ number: "1" }]);
    expect(
      await refusal(
        w.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: w.boxId, variantId: w.fx.setId }),
      ),
    ).toEqual({
      code: "COLLECTION_INVALID",
      message: "That set has no cards to match against yet. Pick another one.",
    });
    expect(await runs(w)).toEqual([]);
  });

  test("a set that left the catalog while the tab sat open is refused in readable words", async () => {
    const w = await world([{ number: "1" }]);
    await w.t.run((ctx) => ctx.db.delete(w.fx.baseId));
    expect(
      await refusal(
        w.me.mutation(api.intakeRuns.createIntakeRun, { jobId: JOB, homeId: w.boxId, variantId: w.fx.baseId }),
      ),
    ).toEqual({
      code: "COLLECTION_NOT_FOUND",
      message: "That set isn't in the catalog any more. Pick another one.",
    });
    expect(await runs(w)).toEqual([]);
  });

  test("pinning a set on an old run with no cards is refused in the same words", async () => {
    const w = await world([{ number: "1" }]);
    const old = await startLegacyRun(w);
    expect(
      await refusal(
        w.me.mutation(api.intakeRuns.setIntakeRunVariant, { runId: old, variantId: w.fx.setId, pinned: true }),
      ),
    ).toMatchObject({ message: "That set has no cards to match against yet. Pick another one." });
  });
});

describe("NEO-370 — the listing gate on photo intake saves", () => {
  const syncOn = (w: Awaited<ReturnType<typeof world>>) =>
    w.t.run((ctx) =>
      ctx.db.insert("marketplaceListingStates", {
        ownerId: ME.subject,
        platform: "bsc",
        listingStartedAt: 1,
        lastUpdated: 0,
      }),
    );

  test("the run's price goes on the saved copy, so it lists at it", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    await syncOn(w);
    const runId = await w.me.mutation(api.intakeRuns.createIntakeRun, {
      jobId: JOB,
      homeId: w.boxId,
      variantId: w.fx.baseId,
      defaults: { condition: "Near Mint", minPriceCents: 75 },
    });
    await drainScheduled(w.t);
    const { copyId } = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      quantity: 1,
    });
    const copy = await w.t.run((ctx) => ctx.db.get(copyId));
    expect(copy).toMatchObject({ minPriceCents: 75, condition: "Near Mint", homeId: w.boxId });
  });

  test("a save into a listed box with no common price goes in on the run's price, or the card's own", async () => {
    const w = await world([
      { number: "1", players: ["Doc Gooden"] },
      { number: "2", players: ["Darryl Strawberry"] },
    ]);
    await syncOn(w);
    await unpriced(w);
    const runId = await w.me.mutation(api.intakeRuns.createIntakeRun, {
      jobId: JOB,
      homeId: w.boxId,
      variantId: w.fx.baseId,
      defaults: { minPriceCents: 75 },
    });
    await drainScheduled(w.t);
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[1],
      quantity: 1,
      details: { minPriceCents: 30 },
    });
    const copies = await w.t.run((ctx) => ctx.db.query("collectionCopies").collect());
    expect(copies.map((c) => c.minPriceCents).sort()).toEqual([30, 75]);
    expect(copies.map((c) => c.condition)).toEqual(["Excellent", "Excellent"]);
    expect(await w.t.run((ctx) => ctx.db.query("variantCommonPrices").collect())).toEqual([]);
  });
});

describe("NEO-844, NEO-975 — a card goes in a box with a price of its own, or its set's common price", () => {
  type W = Awaited<ReturnType<typeof world>>;
  const save = (w: W, runId: Id<"intakeRuns">, pairId: Id<"placeholderPairs">, minPriceCents?: number) =>
    w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId,
      quantity: 1,
      ...(minPriceCents !== undefined ? { details: { minPriceCents } } : {}),
    });
  const copies = (w: W) => w.t.run((ctx) => ctx.db.query("collectionCopies").collect());
  /** A box run with no Min price on a set with no common price; the collector syncs nowhere. */
  const bare = async (scans: Scan[] = [{ number: "1", players: ["Doc Gooden"] }]) => {
    const w = await world(scans);
    await unpriced(w);
    const runId = await startRun(w, w.fx.baseId);
    return { w, runId };
  };
  const commons = (w: W) => w.t.run((ctx) => ctx.db.query("variantCommonPrices").collect());
  const INTAKE_PRICE_WORDS = "Set a common price for this checklist, or price this card, first.";
  const refusedWith = async (p: Promise<unknown>) => {
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConvexError);
    return (err as ConvexError<{ code: string; message: string }>).data;
  };

  test("no common price: refused in the screen's words and code, writing nothing, though nothing syncs", async () => {
    const { w, runId } = await bare();
    expect(await refusedWith(save(w, runId, w.pairIds[0]))).toEqual({
      code: COMMON_PRICE_ERROR,
      message: INTAKE_PRICE_WORDS,
      variantId: w.fx.baseId,
    });
    expect(await copies(w)).toEqual([]);
    expect((await byPair(w, runId)).get(w.pairIds[0])?.savedAt).toBeUndefined();
  });

  test.each([0, 300])("NEO-975: the tile's own price of %i cents saves it, and writes no common price", async (cents) => {
    const { w, runId } = await bare();
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: w.pairIds[0], priceCents: cents });
    await save(w, runId, w.pairIds[0]);
    expect((await copies(w)).map((c) => c.minPriceCents)).toEqual([cents]);
    expect(await commons(w)).toEqual([]);
  });

  test.each([0, 30])("NEO-975: a price of %i cents passed with the save is enough on its own", async (cents) => {
    const { w, runId } = await bare();
    await save(w, runId, w.pairIds[0], cents);
    expect((await copies(w)).map((c) => c.minPriceCents)).toEqual([cents]);
    expect(await commons(w)).toEqual([]);
  });

  test.each([0, 150])("NEO-975: the run's Min price of %i cents alone saves it, as the copy's own", async (cents) => {
    const { w, runId } = await bare();
    await w.me.mutation(api.intakeRuns.setIntakeRunDefaults, { runId, defaults: { minPriceCents: cents } });
    await save(w, runId, w.pairIds[0]);
    expect((await copies(w)).map((c) => c.minPriceCents)).toEqual([cents]);
    expect(await commons(w)).toEqual([]);
  });

  test("NEO-975: a tile price typed and then cleared leaves no price, and the save is refused again", async () => {
    const { w, runId } = await bare();
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: w.pairIds[0], priceCents: 300 });
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: w.pairIds[0], priceCents: null });
    expect((await refusedWith(save(w, runId, w.pairIds[0]))).code).toBe(COMMON_PRICE_ERROR);
    expect(await copies(w)).toEqual([]);
  });

  test("a common price set after the refusal saves it, with nothing retyped, and the copy keeps none of its own", async () => {
    const { w, runId } = await bare();
    await expect(save(w, runId, w.pairIds[0])).rejects.toThrow(/Set a common price/);
    await priceEveryVariant(w.t, ME.subject, 40);
    await save(w, runId, w.pairIds[0]);
    // The copy lists at the common price; it is never written onto the copy.
    expect((await copies(w)).map((c) => c.minPriceCents)).toEqual([undefined]);
  });

  test("a common price of zero is a price", async () => {
    const { w, runId } = await bare();
    await priceEveryVariant(w.t, ME.subject, 0);
    await save(w, runId, w.pairIds[0]);
    expect(await copies(w)).toHaveLength(1);
  });

  test("only the card's own set's common price counts", async () => {
    const { w, runId } = await bare();
    await w.t.run((ctx) =>
      ctx.db.insert("variantCommonPrices", { ownerId: ME.subject, variantId: w.fx.goldId, priceCents: 40, lastUpdated: 0 }),
    );
    await expect(save(w, runId, w.pairIds[0])).rejects.toThrow(/Set a common price/);
  });

  test("another collector's common price never counts", async () => {
    const { w, runId } = await bare();
    await priceEveryVariant(w.t, THEM.subject, 40);
    await expect(save(w, runId, w.pairIds[0])).rejects.toThrow(/Set a common price/);
  });

  test("an in-person box is held to it too", async () => {
    const { w, runId } = await bare();
    await w.t.run((ctx) => ctx.db.patch(w.boxId, { listedOnMarketplaces: false }));
    await expect(save(w, runId, w.pairIds[0])).rejects.toThrow(/Set a common price/);
  });

  test("a binder card saves with no price at all", async () => {
    const { w, runId } = await bare();
    await w.t.run((ctx) => ctx.db.patch(w.boxId, { kind: "binder" }));
    await save(w, runId, w.pairIds[0]);
    expect(await copies(w)).toHaveLength(1);
  });

  test("Save all, one card at a time: the priced card saves and the other waits on a price", async () => {
    const { w, runId } = await bare([
      { number: "1", players: ["Doc Gooden"] },
      { number: "2", players: ["Darryl Strawberry"] },
    ]);
    const results = await Promise.allSettled([save(w, runId, w.pairIds[0], 200), save(w, runId, w.pairIds[1])]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    const rows = await byPair(w, runId);
    expect(rows.get(w.pairIds[0])?.savedAt).toBeDefined();
    expect(rows.get(w.pairIds[1])?.savedAt).toBeUndefined();
    expect((await copies(w)).map((c) => c.minPriceCents)).toEqual([200]);
  });
});

describe("NEO-481 — a box run tile's own price", () => {
  const priceOf = async (w: Awaited<ReturnType<typeof world>>, runId: Id<"intakeRuns">, pairId: Id<"placeholderPairs">) =>
    (await byPair(w, runId)).get(pairId)?.minPriceCents;
  const copyOf = (w: Awaited<ReturnType<typeof world>>, cardId: Id<"cardChecklist">) =>
    w.t.run(async (ctx) => (await ctx.db.query("collectionCopies").collect()).find((c) => c.cardId === cardId));

  test("a typed price is kept on the tile; blank, or the prefill, goes back to the default", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    await w.t.run((ctx) => ctx.db.patch(runId, { defaults: { minPriceCents: 150 } }));
    const pairId = w.pairIds[0];
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 400 });
    expect(await priceOf(w, runId, pairId)).toBe(400);
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: null });
    expect(await priceOf(w, runId, pairId)).toBeUndefined();
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 400 });
    // Typing the run's Min price back in is the default again, not a frozen copy of it.
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 150 });
    expect(await priceOf(w, runId, pairId)).toBeUndefined();
  });

  test("with no run price, the prefill is the common price, which is only ever read", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    await unpriced(w);
    await priceEveryVariant(w.t, ME.subject, 75);
    const commons = () => w.t.run((ctx) => ctx.db.query("variantCommonPrices").collect());
    const before = await commons();
    const pairId = w.pairIds[0];
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 75 });
    expect(await priceOf(w, runId, pairId)).toBeUndefined();
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 90 });
    expect(await priceOf(w, runId, pairId)).toBe(90);
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId, quantity: 1 });
    expect(await commons()).toEqual(before);
  });

  test("the save puts the tile's price on the copy; the details beat it, and it beats the run's", async () => {
    const w = await world([
      { number: "1", players: ["Doc Gooden"] },
      { number: "2", players: ["Darryl Strawberry"] },
    ]);
    const runId = await startRun(w, w.fx.baseId);
    await w.t.run((ctx) => ctx.db.patch(runId, { defaults: { minPriceCents: 150 } }));
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: w.pairIds[0], priceCents: 400 });
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: w.pairIds[1], priceCents: 500 });
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[1],
      quantity: 1,
      details: { minPriceCents: 650 },
    });
    expect((await copyOf(w, w.fx.gooden1))?.minPriceCents).toBe(400);
    expect((await copyOf(w, w.fx.strawberry2))?.minPriceCents).toBe(650);
  });

  test("a different card clears the tile's price; the same card keeps it", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    const pairId = w.pairIds[0];
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 400 });
    const matched = (await byPair(w, runId)).get(pairId)?.card?._id;
    await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId, cardId: matched! });
    expect(await priceOf(w, runId, pairId)).toBe(400);
    await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId, cardId: w.fx.strawberry2 });
    expect(await priceOf(w, runId, pairId)).toBeUndefined();
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 400 });
    await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId, cardId: null });
    await drainScheduled(w.t);
    expect(await priceOf(w, runId, pairId)).toBeUndefined();
  });

  test("a binder run takes no tile price, and a row price left on one is never applied", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    const pairId = w.pairIds[0];
    // A price written while the run's home was a box, then the home became a binder.
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 400 });
    await w.t.run((ctx) => ctx.db.patch(w.boxId, { kind: "binder" }));
    await expect(w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 500 })).rejects.toThrow(
      /in a box get a price/,
    );
    expect(await priceOf(w, runId, pairId)).toBe(400);
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId, quantity: 1 });
    expect((await copyOf(w, w.fx.gooden1))?.minPriceCents).toBeUndefined();
  });

  test("a binder run's copy carries no price: not the run's stored Min price, nor one passed with the save (NEO-931)", async () => {
    const w = await world([
      { number: "1", players: ["Doc Gooden"] },
      { number: "2", players: ["Darryl Strawberry"] },
    ]);
    const binder = await w.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "Keepers", lastUpdated: 0 }),
    );
    const runId = await w.me.mutation(api.intakeRuns.createIntakeRun, {
      jobId: JOB,
      homeId: binder,
      variantId: w.fx.baseId,
      defaults: { condition: "Near Mint", minPriceCents: 150 },
    });
    await drainScheduled(w.t);
    // The default is kept on the run; it is the save that leaves it off.
    expect((await w.t.run((ctx) => ctx.db.get(runId)))?.defaults?.minPriceCents).toBe(150);
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[1],
      quantity: 1,
      details: { minPriceCents: 650 },
    });
    for (const cardId of [w.fx.gooden1, w.fx.strawberry2]) {
      const copy = await copyOf(w, cardId);
      expect(copy).toMatchObject({ homeId: binder, condition: "Near Mint" });
      expect(copy?.minPriceCents).toBeUndefined();
    }
  });

  test("a binder run's tile price can still be cleared", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    const pairId = w.pairIds[0];
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 400 });
    await w.t.run((ctx) => ctx.db.patch(w.boxId, { kind: "binder" }));
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: null });
    expect(await priceOf(w, runId, pairId)).toBeUndefined();
  });

  test("a saved tile, a bad price, and another collector's run are refused", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    const pairId = w.pairIds[0];
    for (const priceCents of [-1, 1.5, Number.NaN]) {
      await expect(w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents })).rejects.toThrow(
        /dollar amount/,
      );
    }
    await expect(w.them.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 400 })).rejects.toThrow(
      /not found/,
    );
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId, quantity: 1 });
    await expect(w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents: 400 })).rejects.toThrow(
      /already saved/,
    );
  });
});

describe("usage events (NEO-787)", () => {
  beforeEach(usageEventEnvOn);
  afterEach(usageEventEnvOff);

  test("a new run sends intake_run_started once; the existing run sends none", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    await startRun(w, w.fx.baseId);
    await startRun(w, w.fx.baseId);
    const sent = await scheduledUsageEvents(w.t, "intake_run_started");
    expect(sent).toHaveLength(1);
    expect(sent[0].properties).toMatchObject({ side: "inventory" });
  });

  test("a save sends one card_added with the quantity; alreadySaved sends none", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 2 });
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 2 });
    const sent = await scheduledUsageEvents(w.t, "card_added");
    expect(sent).toHaveLength(1);
    expect(sent[0].properties).toMatchObject({ copies: 2, side: "inventory", source: "intake" });
  });
});

describe("NEO-795 — changing the set asks before it re-matches matched cards", () => {
  type W = Awaited<ReturnType<typeof world>>;
  const runOf = (w: W, runId: Id<"intakeRuns">) => w.t.run((ctx) => ctx.db.get(runId));
  const rowOf = (w: W, pairId: Id<"placeholderPairs">) =>
    w.t.run(async (ctx) =>
      ctx.db.query("intakeMatches").withIndex("by_pair", (q) => q.eq("pairId", pairId)).first(),
    );
  const setTo = (w: W, runId: Id<"intakeRuns">, variantId: Id<"selectorOptions">, matched?: "keep" | "again") =>
    w.me.mutation(api.intakeRuns.setIntakeRunVariant, { runId, variantId, pinned: true, matched });
  /** A pair added to the job after the run began, as a later scan would be. */
  const addPair = (w: W, i: number, scan: Scan) =>
    w.t.run(async (ctx) => {
      for (const [k, side] of (["front", "back"] as const).entries()) {
        await ctx.db.insert("placeholderImages", {
          jobId: JOB,
          userId: ME.subject,
          entryIndex: 2 * i + k,
          originalName: `scan-${i}-${side}.jpg`,
          status: "done",
          side,
          players: side === "front" ? scan.players : undefined,
          cardNumber: side === "back" ? scan.number : undefined,
          pairStatus: "paired",
        });
      }
      const id = await ctx.db.insert("placeholderPairs", {
        jobId: JOB,
        userId: ME.subject,
        frontIndex: 2 * i,
        backIndex: 2 * i + 1,
        player: scan.players?.[0],
        cardNumber: scan.number,
        confidence: "side-only",
        mechanism: "manual",
        score: 0,
      });
      await noteIntakePairsChanged(ctx, JOB);
      return id;
    });
  /** Gold has only #1; base has #1 and #2. So pair 0 matches in both, pair 1 only in base. */
  const goldRun = async () => {
    const w = await world([
      { number: "1", players: ["Doc Gooden"] },
      { number: "2", players: ["Darryl Strawberry"] },
    ]);
    const runId = await startRun(w, w.fx.goldId);
    return { w, runId };
  };

  test("open matched cards and no answer: it asks how many and writes nothing", async () => {
    const { w, runId } = await goldRun();
    const before = await byPair(w, runId);
    expect(before.get(w.pairIds[0])).toMatchObject({ cardId: w.fx.gold1 });
    const rowsBefore = await w.t.run((ctx) => ctx.db.query("intakeMatches").collect());

    expect(await setTo(w, runId, w.fx.baseId)).toEqual({ choose: 1 });
    await drainScheduled(w.t);

    expect((await runOf(w, runId))?.variantId).toBe(w.fx.goldId);
    expect(await w.t.run((ctx) => ctx.db.query("intakeMatches").collect())).toEqual(rowsBefore);
  });

  test("keep: the matched card stays in the old set, the unmatched one is matched in the new", async () => {
    const { w, runId } = await goldRun();
    expect(await setTo(w, runId, w.fx.baseId, "keep")).toBeNull();
    await drainScheduled(w.t);

    expect((await runOf(w, runId))?.variantId).toBe(w.fx.baseId);
    const rows = await byPair(w, runId);
    expect(rows.get(w.pairIds[0])).toMatchObject({ cardId: w.fx.gold1 });
    expect(rows.get(w.pairIds[1])).toMatchObject({ cardId: w.fx.strawberry2 });
  });

  test("NEO-1087 — the comps line is year, set, variant and player: no Base, number or variation", async () => {
    const { w, runId } = await goldRun();
    await w.t.run((ctx) => ctx.db.patch(w.fx.gold1, { cardVariation: "Sliding" }));
    const goldLine = "2024 Topps Chrome Gold Refractor Dwight Gooden";
    expect((await byPair(w, runId)).get(w.pairIds[0])?.compsLine).toBe(goldLine);

    await setTo(w, runId, w.fx.baseId, "keep");
    await drainScheduled(w.t);

    // The kept card keeps its own set; the Base card's line has no "Base".
    const rows = await byPair(w, runId);
    expect(rows.get(w.pairIds[0])).toMatchObject({ cardId: w.fx.gold1, compsLine: goldLine });
    expect(rows.get(w.pairIds[1])).toMatchObject({
      cardId: w.fx.strawberry2,
      compsLine: "2024 Topps Chrome Darryl Strawberry",
    });

    // NB's stand-in for a missing name is a number, so it stays out: the card's
    // printed players say who it is, or nobody does.
    const lineOf = async (patch: Partial<Doc<"cardChecklist">>) => {
      await w.t.run((ctx) => ctx.db.patch(w.fx.strawberry2, patch));
      return (await byPair(w, runId)).get(w.pairIds[1])?.compsLine;
    };
    const playerId = await w.t.run(async (ctx) => (await ctx.db.query("players").first())?._id);
    expect(await lineOf({ cardName: "Card #2", playerLinks: undefined })).toBe("2024 Topps Chrome");
    expect(playerId).toBeDefined();
    expect(await lineOf({ playerLinks: [{ playerId: playerId!, nameOnCard: "Straw" }] })).toBe("2024 Topps Chrome Straw");
  });

  test("NEO-1098 — a sold-listings search goes with the comps line, encoded, and not with an empty one", async () => {
    const { w, runId } = await goldRun();
    const search = (words: string) => `https://www.ebay.com/sch/i.html?_nkw=${words}&LH_Sold=1&LH_Complete=1`;
    const both = async () => {
      const listed = (await byPair(w, runId)).get(w.pairIds[0])!;
      const [card] = await w.me.query(api.intakeRuns.intakeMatchCards, { homeId: w.boxId, cardIds: [w.fx.gold1] });
      return [listed, card];
    };
    for (const read of await both()) {
      expect(read.soldSearchUrl).toBe(search("2024+Topps+Chrome+Gold+Refractor+Dwight+Gooden"));
    }

    // Characters that would end or split a query are carried as words.
    await w.t.run((ctx) => ctx.db.patch(w.fx.gold1, { cardName: "A&B #1/50 = 100% +?" }));
    for (const read of await both()) {
      const url = new URL(read.soldSearchUrl!);
      expect([...url.searchParams.keys()]).toEqual(["_nkw", "LH_Sold", "LH_Complete"]);
      expect(url.searchParams.get("_nkw")).toBe(read.compsLine);
      expect(url.hash).toBe("");
    }

    // No set and no name to search for: no line, so no search.
    await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get(w.fx.goldId))!;
      const gone = await ctx.db.insert("selectorOptions", row);
      await ctx.db.delete(gone);
      await ctx.db.patch(w.fx.gold1, { selectorOptionId: gone, cardName: "Card #1", playerLinks: undefined });
    });
    for (const read of await both()) {
      expect(read.compsLine).toBe("");
      expect(read).not.toHaveProperty("soldSearchUrl");
    }
  });

  test("keep: a pair added afterwards is matched in the new set", async () => {
    const { w, runId } = await goldRun();
    await setTo(w, runId, w.fx.baseId, "keep");
    await drainScheduled(w.t);
    const added = await addPair(w, 2, { number: "1", players: ["Doc Gooden"] });
    await drainScheduled(w.t);
    expect((await byPair(w, runId)).get(added)).toMatchObject({ cardId: w.fx.gooden1 });
  });

  test("keep: a later sync does not re-match the kept card", async () => {
    const { w, runId } = await goldRun();
    await setTo(w, runId, w.fx.baseId, "keep");
    await drainScheduled(w.t);
    await addPair(w, 2, { number: "77", players: ["Nobody Known"] });
    await drainScheduled(w.t);
    expect((await byPair(w, runId)).get(w.pairIds[0])).toMatchObject({ cardId: w.fx.gold1 });
  });

  test("keep: saving the kept card files the copy on the old set's card", async () => {
    const { w, runId } = await goldRun();
    await setTo(w, runId, w.fx.baseId, "keep");
    await drainScheduled(w.t);
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
    expect(await copiesOf(w, w.fx.gold1)).toHaveLength(1);
    expect(await copiesOf(w, w.fx.gooden1)).toHaveLength(0);
  });

  test("again: every open card is matched afresh in the new set", async () => {
    const { w, runId } = await goldRun();
    expect(await setTo(w, runId, w.fx.baseId, "again")).toBeNull();
    await drainScheduled(w.t);
    const rows = await byPair(w, runId);
    expect(rows.get(w.pairIds[0])).toMatchObject({ cardId: w.fx.gooden1 });
    expect(rows.get(w.pairIds[1])).toMatchObject({ cardId: w.fx.strawberry2 });
  });

  test("a set change by itself re-matches nothing: a kept row keeps its key", async () => {
    const { w, runId } = await goldRun();
    const before = (await rowOf(w, w.pairIds[0]))?.readKey;
    expect(before).toBeTruthy();
    await setTo(w, runId, w.fx.baseId, "keep");
    await drainScheduled(w.t);
    expect((await rowOf(w, w.pairIds[0]))?.readKey).toBe(before);
  });

  test("isOpenMatchedRow counts a card that is neither saved, set aside nor picked", () => {
    expect(isOpenMatchedRow({ cardId: "c" as Id<"cardChecklist"> })).toBe(true);
    expect(isOpenMatchedRow({})).toBe(false);
    expect(isOpenMatchedRow({ cardId: "c" as Id<"cardChecklist">, savedAt: 1 })).toBe(false);
    expect(isOpenMatchedRow({ cardId: "c" as Id<"cardChecklist">, setAside: true })).toBe(false);
    expect(isOpenMatchedRow({ cardId: "c" as Id<"cardChecklist">, byUser: true })).toBe(false);
  });

  for (const mode of [undefined, "keep", "again"] as const) {
    test(`a picked, saved or set-aside card is untouched and never counted (${mode ?? "no answer"})`, async () => {
      const w = await world([
        { number: "1", players: ["Doc Gooden"] },
        { number: "2", players: ["Darryl Strawberry"] },
        { number: "1", players: ["Doc Gooden"] },
      ]);
      const runId = await startRun(w, w.fx.goldId);
      await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
      await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: w.pairIds[1], cardId: w.fx.gold1 });
      await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[2], setAside: true });
      await drainScheduled(w.t);
      const before = await w.t.run((ctx) => ctx.db.query("intakeMatches").collect());

      expect(await setTo(w, runId, w.fx.baseId, mode)).toBeNull();
      await drainScheduled(w.t);

      expect((await runOf(w, runId))?.variantId).toBe(w.fx.baseId);
      expect(await w.t.run((ctx) => ctx.db.query("intakeMatches").collect())).toEqual(before);
    });
  }

  test("choosing the same set again changes nothing and asks nothing", async () => {
    const { w, runId } = await goldRun();
    const before = await w.t.run((ctx) => ctx.db.query("intakeMatches").collect());
    await drainScheduled(w.t);
    expect((await runOf(w, runId))?.matchScheduled).not.toBe(true);
    expect(await setTo(w, runId, w.fx.goldId)).toBeNull();
    // A sync is queued on every call, as it was before NEO-795.
    expect((await runOf(w, runId))?.matchScheduled).toBe(true);
    await drainScheduled(w.t);
    expect(await w.t.run((ctx) => ctx.db.query("intakeMatches").collect())).toEqual(before);
  });

  test("an old run with no set picks one without being asked", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startLegacyRun(w);
    expect(await setTo(w, runId, w.fx.baseId)).toBeNull();
    await drainScheduled(w.t);
    expect((await byPair(w, runId)).get(w.pairIds[0])).toMatchObject({ cardId: w.fx.gooden1 });
  });

  test("another collector is refused before any count is given", async () => {
    const { w, runId } = await goldRun();
    await expect(
      w.them.mutation(api.intakeRuns.setIntakeRunVariant, { runId, variantId: w.fx.baseId, pinned: true }),
    ).rejects.toThrow(/not found/);
  });
});

describe("NEO-925: saving into a smart binder (a Fits tap)", () => {
  const binderOf = (w: Awaited<ReturnType<typeof world>>, ownerId: string, name: string, extra: Record<string, unknown> = {}) =>
    w.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId, kind: "binder", name, lastUpdated: 0, ...extra } as never),
    );
  const linesOf = (w: Awaited<ReturnType<typeof world>>) =>
    w.t.run(async (ctx) =>
      ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ME.subject).eq("cardId", w.fx.gooden1))
        .collect(),
    );

  test("files the card in the binder with no price, the box's common-price lock aside, and says where", async () => {
    const w = await world([{ number: "1", players: ["Doc Gooden"] }]);
    const runId = await startRun(w, w.fx.baseId);
    const doc = await binderOf(w, ME.subject, "Doc");
    await w.t.run((ctx) => ctx.db.patch(runId, { defaults: { condition: "Near Mint", minPriceCents: 500 } }));
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: w.pairIds[0], priceCents: 300 });
    // No common price: a save into the box would be refused. Into a binder it is not.
    await unpriced(w);
    const saved = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      quantity: 1,
      details: { minPriceCents: 700 },
      homeId: doc,
    });
    expect(saved.alreadySaved).toBe(false);
    const copy = await w.t.run((ctx) => ctx.db.get(saved.copyId));
    expect(copy).toMatchObject({ homeId: doc, quantity: 1, condition: "Near Mint" });
    expect(copy?.minPriceCents).toBeUndefined();
    const row = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(row).toMatchObject({ savedCopyId: saved.copyId, savedHomeId: doc, savedHomeName: "Doc" });

    // Idempotent: a second tap returns the first save and adds nothing.
    const again = await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1, homeId: doc });
    expect(again).toEqual({ copyId: saved.copyId, alreadySaved: true });
    expect(await linesOf(w)).toHaveLength(1);

    // The binder deleted: the row still says it went elsewhere, with no name.
    await w.t.run((ctx) => ctx.db.delete(doc));
    const gone = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(gone.savedHomeId).toBe(doc);
    expect(gone.savedHomeName).toBeUndefined();
  });

  test("the run's own home is a plain save; a box, the Want List and another collector's binder are refused", async () => {
    const w = await world([
      { number: "1", players: ["Doc Gooden"] },
      { number: "2", players: ["Darryl Strawberry"] },
    ]);
    const runId = await startRun(w, w.fx.baseId);
    const otherBox = await w.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Other", lastUpdated: 0 }),
    );
    const want = await binderOf(w, ME.subject, "Want List", { system: "want" });
    const theirs = await binderOf(w, THEM.subject, "Theirs");
    const save = (homeId: Id<"collectionContainers">) =>
      w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1, homeId });
    await expect(save(otherBox)).rejects.toThrow(/only be filed straight into one of your binders/);
    await expect(save(want)).rejects.toThrow(/only be filed straight into one of your binders/);
    await expect(save(theirs)).rejects.toThrow(/isn't in your collection/);
    expect(await linesOf(w)).toHaveLength(0);

    const plain = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      quantity: 1,
      homeId: w.boxId,
    });
    expect(await w.t.run((ctx) => ctx.db.get(plain.copyId))).toMatchObject({ homeId: w.boxId });
    const row = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(row.savedHomeId).toBeUndefined();
    expect(row.savedHomeName).toBeUndefined();
  });
});

describe("NEO-974: a Fits save of more than one takes one copy", () => {
  type W = Awaited<ReturnType<typeof world>>;
  const binderOf = (w: W, name: string) =>
    w.t.run((ctx) => ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name, lastUpdated: 0 }));
  const allLines = (w: W) =>
    w.t.run(async (ctx) =>
      (await ctx.db.query("collectionCopies").collect()).map((c) => ({
        _id: c._id,
        homeId: c.homeId,
        quantity: c.quantity,
        minPriceCents: c.minPriceCents,
        condition: c.condition,
        costCents: c.costCents,
        location: c.location,
      })),
    );
  const rowOf = async (w: W) => {
    const matchId = await matchOf(w, w.pairIds[0]);
    return await w.t.run(async (ctx) => ctx.db.get(matchId));
  };
  const one = () => world([{ number: "1", players: ["Doc Gooden"] }]);
  const file = (w: W, runId: Id<"intakeRuns">, homeId: Id<"collectionContainers">, quantity = 3, extra = {}) =>
    w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity, homeId, ...extra });

  afterEach(async () => {
    for (const t of harnesses) await cancelScheduled(t as never);
    vi.useRealTimers();
  });

  test("a box run: one copy in the binder with no price, the rest in the box as a Save would put them", async () => {
    const w = await one();
    const runId = await startRun(w, w.fx.baseId);
    const doc = await binderOf(w, "Doc");
    await w.t.run((ctx) => ctx.db.patch(runId, { defaults: { condition: "Near Mint", costCents: 10, location: "Shelf 2", minPriceCents: 500 } }));
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: w.pairIds[0], priceCents: 300 });
    const saved = await file(w, runId, doc);
    const lines = await allLines(w);
    expect(lines).toHaveLength(2);
    const binderLine = lines.find((l) => l.homeId === doc)!;
    const boxLine = lines.find((l) => l.homeId === w.boxId)!;
    expect(saved).toEqual({ copyId: binderLine._id, alreadySaved: false });
    expect(binderLine).toMatchObject({ quantity: 1, condition: "Near Mint", costCents: 10, location: "Shelf 2" });
    expect(binderLine.minPriceCents).toBeUndefined();
    expect(boxLine).toMatchObject({ quantity: 2, minPriceCents: 300, condition: "Near Mint", costCents: 10, location: "Shelf 2" });
    const row = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(row).toMatchObject({
      savedCopyId: binderLine._id,
      savedQuantity: 1,
      savedHomeId: doc,
      savedHomeName: "Doc",
      savedRestCopyId: boxLine._id,
      savedRestQuantity: 2,
      savedRestHomeName: "For sale",
    });
    expect((await rowOf(w))?.savedRestHomeId).toBe(w.boxId);

    // Idempotent: a second tap adds nothing to either home.
    await expect(file(w, runId, doc)).resolves.toEqual({ copyId: binderLine._id, alreadySaved: true });
    await expect(
      w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 3 }),
    ).resolves.toEqual({ copyId: binderLine._id, alreadySaved: true });
    expect(await allLines(w)).toEqual(lines);
  });

  test("the box's share takes the run's Min price when the card has none of its own", async () => {
    const w = await one();
    const runId = await startRun(w, w.fx.baseId);
    const doc = await binderOf(w, "Doc");
    await w.t.run((ctx) => ctx.db.patch(runId, { defaults: { minPriceCents: 500 } }));
    await file(w, runId, doc, 2);
    const lines = await allLines(w);
    expect(lines.find((l) => l.homeId === doc)?.minPriceCents).toBeUndefined();
    expect(lines.find((l) => l.homeId === w.boxId)).toMatchObject({ quantity: 1, minPriceCents: 500 });
  });

  // NEO-975 on a split: the box's share stands on its own price, as a Save's would.
  const pricedAt = (lines: Awaited<ReturnType<typeof allLines>>) => lines.map((l) => [l.homeId, l.quantity, l.minPriceCents]);

  test.each([0, 300])("NEO-975: with no common price, the tile's price of %i cents saves both lines", async (cents) => {
    const w = await one();
    const runId = await startRun(w, w.fx.baseId);
    const doc = await binderOf(w, "Doc");
    await unpriced(w);
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: w.pairIds[0], priceCents: cents });
    await file(w, runId, doc);
    const lines = await allLines(w);
    expect(lines).toHaveLength(2);
    expect(pricedAt(lines)).toEqual(
      expect.arrayContaining([
        [doc, 1, undefined],
        [w.boxId, 2, cents],
      ]),
    );
    expect(await w.t.run((ctx) => ctx.db.query("variantCommonPrices").collect())).toEqual([]);
  });

  test.each([0, 150])("NEO-975: with no common price, the run's Min price of %i cents alone saves both lines", async (cents) => {
    const w = await one();
    const runId = await startRun(w, w.fx.baseId);
    const doc = await binderOf(w, "Doc");
    await unpriced(w);
    await w.me.mutation(api.intakeRuns.setIntakeRunDefaults, { runId, defaults: { minPriceCents: cents } });
    await file(w, runId, doc);
    const lines = await allLines(w);
    expect(lines).toHaveLength(2);
    expect(pricedAt(lines)).toEqual(
      expect.arrayContaining([
        [doc, 1, undefined],
        [w.boxId, 2, cents],
      ]),
    );
  });

  test("a binder run: one copy in the other binder, the rest in the run's, no price on either", async () => {
    const w = await one();
    const runId = await startRun(w, w.fx.baseId);
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.boxId, { kind: "binder" });
      await ctx.db.patch(runId, { defaults: { minPriceCents: 500 } });
    });
    await unpriced(w);
    const doc = await binderOf(w, "Doc");
    await file(w, runId, doc);
    const lines = await allLines(w);
    expect(lines.map((l) => [l.homeId, l.quantity, l.minPriceCents])).toEqual(
      expect.arrayContaining([
        [doc, 1, undefined],
        [w.boxId, 2, undefined],
      ]),
    );
    expect(lines).toHaveLength(2);
    expect((await byPair(w, runId)).get(w.pairIds[0])).toMatchObject({ savedQuantity: 1, savedRestQuantity: 2 });
  });

  test("a cert is one of a kind: a split is refused as one line of it would be, and nothing is saved", async () => {
    const w = await one();
    const runId = await startRun(w, w.fx.baseId);
    const doc = await binderOf(w, "Doc");
    const details = { grading: { grader: "PSA" as const, grade: "10", cert: "12345678" } };
    for (const quantity of [2, 3]) {
      await expect(file(w, runId, doc, quantity, { details })).rejects.toThrow(
        "A card with a cert or serial number is one of a kind, so its quantity is 1.",
      );
    }
    expect(await allLines(w)).toEqual([]);
    expect((await rowOf(w))?.savedAt ?? null).toBeNull();
    expect(enqueued()).not.toHaveBeenCalled();
    // One copy of it still files.
    await file(w, runId, doc, 1, { details });
    expect((await allLines(w)).map((l) => [l.homeId, l.quantity])).toEqual([[doc, 1]]);
  });

  test("a price passed with the save goes on the box's line and not the binder's", async () => {
    const w = await one();
    const runId = await startRun(w, w.fx.baseId);
    const doc = await binderOf(w, "Doc");
    // NEO-975: no common price either, so the passed price alone saves both lines.
    await unpriced(w);
    await file(w, runId, doc, 3, { details: { minPriceCents: 700 } });
    const lines = await allLines(w);
    expect(lines).toHaveLength(2);
    expect(lines.find((l) => l.homeId === w.boxId)?.minPriceCents).toBe(700);
    expect(lines.find((l) => l.homeId === doc)?.minPriceCents).toBeUndefined();
  });

  describe("what a split save sets going", () => {
    const counted = (w: W, id: Id<"collectionContainers">) =>
      w.t.run((ctx) => ctx.db.patch(id, { count: { copies: 0, lines: 0 } }));
    /** Main with a kept tally, so the tally and counts move by the save's changes and are never recounted. */
    const mainOf = (w: W) =>
      w.t.run((ctx) =>
        ctx.db.insert("collectionContainers", {
          ownerId: ME.subject,
          kind: "binder",
          system: "main",
          name: "Main",
          lastUpdated: 0,
          tally: { copies: 0, lines: 0, cards: 0 },
          tallyScope: "collection",
          count: { copies: 0, lines: 0 },
        }),
      );
    const get = (w: W, id: Id<"collectionContainers">) => w.t.run((ctx) => ctx.db.get(id));
    const queued = (w: W) =>
      w.t.run(async (ctx) => (await ctx.db.query("listingOutbox").collect()).map((r) => [r.cardId, r.platform, r.seq]));

    beforeEach(usageEventEnvOn);
    afterEach(usageEventEnvOff);

    test("a box run: each side's card_added, both homes' counts, and the box copies queued to list, once", async () => {
      const w = await one();
      const runId = await startRun(w, w.fx.baseId);
      const doc = await binderOf(w, "Doc");
      await counted(w, doc);
      await counted(w, w.boxId);
      const main = await mainOf(w);
      await w.t.run((ctx) =>
        ctx.db.insert("marketplaceListingStates", {
          ownerId: ME.subject,
          platform: "bsc",
          listingStartedAt: 1,
          lastUpdated: 0,
        }),
      );
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      await file(w, runId, doc);
      const after = async () => {
        const sent = await scheduledUsageEvents(w.t, "card_added");
        expect(sent.map((e) => [e.properties?.side, e.properties?.copies]).sort()).toEqual([
          ["collection", 1],
          ["inventory", 2],
        ]);
        expect((await get(w, w.boxId))?.count).toEqual({ copies: 2, lines: 1 });
        expect((await get(w, doc))?.count).toEqual({ copies: 1, lines: 1 });
        expect((await get(w, main))?.tally).toEqual({ copies: 1, lines: 1, cards: 1 });
        expect(await queued(w)).toEqual([[w.fx.gooden1, "bsc", 1]]);
      };
      await after();
      await file(w, runId, doc);
      await after();
    });

    test("a binder run: the collection tally rises by every copy and both lines, once", async () => {
      const w = await one();
      const runId = await startRun(w, w.fx.baseId);
      await w.t.run((ctx) => ctx.db.patch(w.boxId, { kind: "binder" }));
      const doc = await binderOf(w, "Doc");
      await counted(w, doc);
      await counted(w, w.boxId);
      const main = await mainOf(w);
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      await file(w, runId, doc);
      await file(w, runId, doc);
      expect((await get(w, main))?.tally).toEqual({ copies: 3, lines: 2, cards: 1 });
      expect((await get(w, w.boxId))?.count).toEqual({ copies: 2, lines: 1 });
      expect((await get(w, doc))?.count).toEqual({ copies: 1, lines: 1 });
      const sent = await scheduledUsageEvents(w.t, "card_added");
      expect(sent.map((e) => [e.properties?.side, e.properties?.copies])).toEqual([["collection", 3]]);
      expect(await queued(w)).toEqual([]);
    });
  });

  test("one copy is as before: all of it in the binder, no second line", async () => {
    const w = await one();
    const runId = await startRun(w, w.fx.baseId);
    const doc = await binderOf(w, "Doc");
    await unpriced(w);
    await file(w, runId, doc, 1);
    expect((await allLines(w)).map((l) => [l.homeId, l.quantity])).toEqual([[doc, 1]]);
    const row = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(row.savedRestCopyId).toBeUndefined();
    expect(row.savedRestQuantity).toBeUndefined();
    expect(row.savedPhotoCopyId).toBeUndefined();
  });

  test("a serial number is one copy, so nothing is split off", async () => {
    const w = await one();
    const runId = await startRun(w, w.fx.baseId);
    const doc = await binderOf(w, "Doc");
    await file(w, runId, doc, 3, { serialNumber: "12/99" });
    expect((await allLines(w)).map((l) => [l.homeId, l.quantity])).toEqual([[doc, 1]]);
    expect((await rowOf(w))?.savedRestCopyId).toBeUndefined();
  });

  test("the box's share refused for a common price saves nothing at all", async () => {
    const w = await one();
    const runId = await startRun(w, w.fx.baseId);
    const doc = await binderOf(w, "Doc");
    await unpriced(w);
    // NEO-975: neither a price of its own nor a common price, so a Save's refusal.
    const err = await file(w, runId, doc).catch((e: unknown) => e);
    expect((err as ConvexError<{ code: string; message: string }>).data).toEqual({
      code: COMMON_PRICE_ERROR,
      message: "Set a common price for this checklist, or price this card, first.",
      variantId: w.fx.baseId,
    });
    expect(await allLines(w)).toEqual([]);
    const row = await rowOf(w);
    expect(row?.savedAt ?? null).toBeNull();
    expect(row?.savedCopyId ?? null).toBeNull();
    expect(row?.savedRestCopyId ?? null).toBeNull();
    expect(row?.photos ?? null).toBeNull();
    expect(enqueued()).not.toHaveBeenCalled();
    expect((await w.t.run((ctx) => ctx.db.get(runId)))?.homeId).toBe(w.boxId);
  });

  describe("its two lines and their photos", () => {
    async function split(w: W) {
      const runId = await startRun(w, w.fx.baseId);
      const doc = await binderOf(w, "Doc");
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      const { copyId } = await file(w, runId, doc);
      const matchId = await matchOf(w, w.pairIds[0]);
      const restId = (await w.t.run((ctx) => ctx.db.get(matchId)))!.savedRestCopyId!;
      return { runId, doc, matchId, binderId: copyId, restId };
    }
    const lineOf = (w: W, copyId: Id<"collectionCopies">) => w.t.run((ctx) => lineAwaitingScans(ctx, copyId));
    const tile = async (w: W, runId: Id<"intakeRuns">) => (await byPair(w, runId)).get(w.pairIds[0])!;
    const live = (w: W, copyId: Id<"collectionCopies">, side: "front" | "back") =>
      w.t.run(async (ctx) => {
        await ctx.db.insert("collectionCopyPhotos", {
          ownerId: ME.subject,
          copyId,
          side,
          token: `${side}${copyId}`.padEnd(32, "0").slice(0, 32),
          contentType: "image/jpeg",
          imageBytes: 1,
          thumbBytes: 1,
          status: "live",
          since: 0,
        });
        await ctx.db.patch(copyId, { hasPhotos: true });
      });
    const fail = (w: W, matchId: Id<"intakeMatches">, photoFailure: "scanGone" | "error") =>
      w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId, photos: "failed", photoFailure });

    test("one attach is queued for the pair, its work naming both lines", async () => {
      const w = await one();
      const { matchId, binderId, restId } = await split(w);
      expect(enqueued()).toHaveBeenCalledTimes(1);
      expect(await w.t.query(internal.intakeRuns.intakePhotoWork, { matchId })).toMatchObject({
        copyId: binderId,
        rest: { copyId: restId },
      });
    });

    test("neither line folds while the photos are due, and both do once they're in", async () => {
      const w = await one();
      const { matchId, binderId, restId } = await split(w);
      expect(await lineOf(w, binderId)).toBe(true);
      expect(await lineOf(w, restId)).toBe(true);
      await fail(w, matchId, "error");
      expect(await lineOf(w, restId)).toBe(true);
      await w.t.mutation(internal.intakeRuns.recordIntakePhotos, { matchId, photos: "attached" });
      expect(await lineOf(w, binderId)).toBe(false);
      expect(await lineOf(w, restId)).toBe(false);
    });

    test("the tile's one line is the run home's while it stands, else the binder's", async () => {
      const w = await one();
      const { runId, binderId, restId } = await split(w);
      expect((await tile(w, runId)).savedPhotoCopyId).toBe(restId);
      await w.t.run((ctx) => ctx.db.delete(binderId));
      expect((await tile(w, runId)).savedPhotoCopyId).toBe(restId);
    });

    test("the run home's line removed leaves the binder's as the tile's one line", async () => {
      const w = await one();
      const { runId, binderId, restId } = await split(w);
      await w.t.run((ctx) => ctx.db.delete(restId));
      expect((await tile(w, runId)).savedPhotoCopyId).toBe(binderId);
    });

    test("a side landed on a line this save didn't make records nothing", async () => {
      const w = await one();
      const { matchId, doc } = await split(w);
      const other = await w.t.run((ctx) =>
        ctx.db.insert("collectionCopies", {
          ownerId: ME.subject,
          cardId: w.fx.gooden1,
          homeId: doc,
          quantity: 1,
          lastUpdated: 0,
        }),
      );
      await w.t.mutation(internal.intakeRuns.recordIntakePhotoSide, { matchId, side: "front", copyId: other });
      const row = await rowOf(w);
      expect(row?.photoSidesAttached).toBeUndefined();
      expect(row?.savedRestPhotoSides).toBeUndefined();
    });

    test("each line records the sides landed on it", async () => {
      const w = await one();
      const { matchId, restId, binderId } = await split(w);
      await w.t.mutation(internal.intakeRuns.recordIntakePhotoSide, { matchId, side: "front", copyId: restId });
      await w.t.mutation(internal.intakeRuns.recordIntakePhotoSide, { matchId, side: "back", copyId: binderId });
      const row = await rowOf(w);
      expect(row?.savedRestPhotoSides).toEqual(["front"]);
      expect(row?.photoSidesAttached).toEqual(["back"]);
    });

    test("a failed tile asks until each line has a photo, and names the one still short", async () => {
      const w = await one();
      const { runId, matchId, binderId, restId } = await split(w);
      await fail(w, matchId, "scanGone");
      expect(await tile(w, runId)).toMatchObject({ photos: "failed", photoAskCopyId: binderId });
      await live(w, binderId, "front");
      expect(await tile(w, runId)).toMatchObject({ photos: "failed", photoAskCopyId: restId });
      await live(w, restId, "front");
      expect((await tile(w, runId)).photos).toBe("attached");
    });

    test("one line removed leaves the other to answer for, and Try again still runs", async () => {
      const w = await one();
      const { runId, matchId, binderId, restId } = await split(w);
      await fail(w, matchId, "error");
      await w.t.run((ctx) => ctx.db.delete(binderId));
      expect(await tile(w, runId)).toMatchObject({ photos: "failed", photoAskCopyId: restId });
      await w.t.mutation(internal.intakeRuns.beginIntakePhotoRetry, { matchId, ownerId: ME.subject });
      expect((await tile(w, runId)).photos).toBe("pending");
      await fail(w, matchId, "error");
      await w.t.run((ctx) => ctx.db.delete(restId));
      expect((await tile(w, runId)).photos).toBeUndefined();
      await expect(
        w.t.mutation(internal.intakeRuns.beginIntakePhotoRetry, { matchId, ownerId: ME.subject }),
      ).rejects.toThrow(/left your collection/);
    });
  });
});

describe("NEO-939 — a pick wider than one checklist", () => {
  beforeEach(() => vi.stubEnv("INTAKE_WIDE_PICKS_ENABLED", "true"));
  afterEach(() => vi.unstubAllEnvs());

  type World = Awaited<ReturnType<typeof world>>;
  type Scope = { kind: "any" } | { kind: "row"; rowId: Id<"selectorOptions"> };

  const scans = [
    { number: "2", players: ["Darryl Strawberry"] },
    { number: "1", players: ["Doc Gooden"] },
  ];

  async function startWide(w: World, scope: Scope = { kind: "row", rowId: w.fx.setId }, homeId = w.boxId) {
    const runId = await w.me.mutation(api.intakeRuns.createIntakeRun, {
      jobId: JOB,
      homeId,
      scope,
      defaults: { condition: "Near Mint" },
    });
    await drainScheduled(w.t);
    return runId;
  }

  const rowsOf = (w: World) => w.t.run(async (ctx) => await ctx.db.query("intakeMatches").collect());
  const rowOf = async (w: World, i: number) => await w.t.run(async (ctx) => await matchRow(ctx, w.pairIds[i]));
  const matchRow = async (ctx: MutationCtx, pairId: Id<"placeholderPairs">) =>
    (await ctx.db
      .query("intakeMatches")
      .withIndex("by_pair", (q) => q.eq("pairId", pairId))
      .first())!;

  /** A finished check on pair `i`, as `commitVerdict` leaves the row. */
  const verdict = async (
    w: World,
    i: number,
    args: {
      band: "matched" | "likelyBase" | "checkThis";
      versions: Array<{ versionId: Id<"selectorOptions">; cardIds: Id<"cardChecklist">[] }>;
      versionId?: Id<"selectorOptions">;
      guessVersionId?: Id<"selectorOptions">;
    },
  ) => {
    const row = await rowOf(w, i);
    await w.t.mutation(internal.intakeIdentify.commitVerdict, {
      matchId: row._id,
      attempt: row.checkAttempt!,
      reason: args.band === "checkThis" ? "unsure" : "confident",
      tiedSetIds: [],
      references: 0,
      ...args,
    });
    await drainScheduled(w.t);
  };

  test("refused while wide picks are off, and never both a set and a scope", async () => {
    const w = await world(scans);
    const create = (extra: { variantId?: Id<"selectorOptions">; scope?: Scope }) =>
      w.me.mutation(api.intakeRuns.createIntakeRun, {
        jobId: JOB,
        homeId: w.boxId,
        defaults: { condition: "Near Mint" },
        ...extra,
      });
    await expect(create({ variantId: w.fx.baseId, scope: { kind: "any" } })).rejects.toThrow(/not both/);
    vi.stubEnv("INTAKE_WIDE_PICKS_ENABLED", "false");
    await expect(create({ scope: { kind: "any" } })).rejects.toThrow(/switched on/);
    expect(await w.t.run(async (ctx) => await ctx.db.query("intakeRuns").collect())).toEqual([]);
  });

  test("the run says its pick, and a pick of one checklist is a single-checklist run", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    const summary = await w.me.query(api.intakeRuns.getIntakeRun, { runId });
    expect(summary).toMatchObject({
      scope: { kind: "row", rowId: w.fx.setId },
      pickTitle: "2024 Topps Chrome",
      pickPath: { sport: w.fx.sportId, year: w.fx.yearId, brand: w.fx.toppsId, set: w.fx.setId },
    });
    expect(summary?.variantId).toBeUndefined();

    const titleOf = async (scope: Scope) => {
      await w.me.mutation(api.intakeRuns.setIntakeRunVariant, { runId, scope });
      await drainScheduled(w.t);
      return await w.me.query(api.intakeRuns.getIntakeRun, { runId });
    };
    const row = (rowId: Id<"selectorOptions">): Scope => ({ kind: "row", rowId });
    expect((await titleOf(row(w.fx.sportId)))?.pickTitle).toBe("Baseball");
    expect((await titleOf(row(w.fx.yearId)))?.pickTitle).toBe("2024 Baseball");
    expect((await titleOf(row(w.fx.toppsId)))?.pickTitle).toBe("2024 Topps");
    expect((await titleOf(row(w.fx.parallelsTypeId)))?.pickTitle).toBe("2024 Topps Chrome Parallels");
    expect(await titleOf({ kind: "any" })).toMatchObject({ pickTitle: "Any sport" });

    const only = await titleOf(row(w.fx.goldId));
    expect(only).toMatchObject({
      variantId: w.fx.goldId,
      variantName: "Gold Refractor",
      variantTitle: "2024 Topps Chrome Gold Refractor",
    });
    expect(only?.scope).toBeUndefined();

    // Once it has a row beneath, the same pick is it and its parallels, and reads apart from it alone.
    await w.t.run(async (ctx) => {
      const gold = (await ctx.db.get(w.fx.goldId))!;
      const { _id, _creationTime, children: _children, ...rest } = gold;
      await ctx.db.insert("selectorOptions", { ...rest, level: "parallel", parentId: w.fx.goldId, value: "Shimmer" });
    });
    // The single-checklist run above has matched its scans: match them again in the wider pick.
    await w.me.mutation(api.intakeRuns.setIntakeRunVariant, { runId, scope: row(w.fx.goldId), matched: "again" });
    await drainScheduled(w.t);
    expect((await titleOf(row(w.fx.goldId)))?.pickTitle).toBe("2024 Topps Chrome Gold Refractor and its parallels");
    // A step with no cards of its own says nothing of parallels.
    expect((await titleOf(row(w.fx.parallelsTypeId)))?.pickTitle).toBe("2024 Topps Chrome Parallels");
  });

  test("NEO-975: a wide run's card saves on a price of its own, with no common price", async () => {
    const w = await world(scans);
    await unpriced(w);
    const runId = await startWide(w);
    await verdict(w, 0, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: w.pairIds[0], priceCents: 0 });
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
    const copies = await w.t.run((ctx) => ctx.db.query("collectionCopies").collect());
    expect(copies.map((c) => c.minPriceCents)).toEqual([0]);
    expect(await w.t.run((ctx) => ctx.db.query("variantCommonPrices").collect())).toEqual([]);
  });

  test("a wide box run starts with no common price; each save holds the saved card's", async () => {
    const w = await world(scans);
    await unpriced(w);
    const runId = await startWide(w);
    await verdict(w, 0, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    await expect(
      w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 }),
    ).rejects.toThrow(/Set a common price for this checklist, or price this card, first\./);
    await priceEveryVariant(w.t, ME.subject);
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
  });

  test("NEO-1098: a wide run's prices are queued for the checklists its cards turn out to be on", async () => {
    const w = await world(scans);
    await listOnBsc(w);
    const runId = await startWide(w);
    expect(await priceQueue(w)).toEqual([]);
    await verdict(w, 0, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    // NB's verdict queues it by itself: a late card gets no match sync after it.
    expect(await priceQueue(w)).toEqual([[w.fx.baseId, "near_mint"]]);
    // And the sync queues it too.
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("priceGuideChecklists").collect()) await ctx.db.delete(row._id);
    });
    await w.t.mutation(internal.intakeRuns.syncIntakeMatches, { runId });
    await drainScheduled(w.t);
    expect(await priceQueue(w)).toEqual([[w.fx.baseId, "near_mint"]]);
  });

  test("NEO-1098: a verdict queues its card's checklist, one that names no card queues nothing", async () => {
    const w = await world(scans);
    await listOnBsc(w);
    await startWide(w);
    // Two cards of a number are a tie: no card is named, so nothing is read.
    await verdict(w, 0, {
      band: "checkThis",
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.gooden1, w.fx.gooden1Sliding] }],
    });
    expect(await priceQueue(w)).toEqual([]);
    await verdict(w, 1, {
      band: "likelyBase",
      versionId: w.fx.goldId,
      versions: [{ versionId: w.fx.goldId, cardIds: [w.fx.gold1] }],
    });
    expect((await priceQueue(w)).map(([checklistId]) => checklistId)).toEqual([w.fx.goldId]);
  });

  test("NEO-1098: a graded wide run's verdict queues nothing", async () => {
    const w = await world(scans);
    await listOnBsc(w);
    await w.me.mutation(api.intakeRuns.createIntakeRun, {
      jobId: JOB,
      homeId: w.boxId,
      scope: { kind: "row", rowId: w.fx.setId },
      defaults: { grading: { grader: "PSA", grade: "10" } },
    });
    await drainScheduled(w.t);
    await verdict(w, 0, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    expect((await rowOf(w, 0)).cardId).toBe(w.fx.strawberry2);
    expect(await priceQueue(w)).toEqual([]);
  });

  const forgetPriceQueue = (w: World) =>
    w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("priceGuideChecklists").collect()) await ctx.db.delete(row._id);
    });

  test("NEO-1098: a collector's pick in a wide run queues that card's checklist, a cleared one queues nothing", async () => {
    const w = await world(scans);
    await listOnBsc(w);
    const runId = await startWide(w);
    await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: w.pairIds[0], cardId: w.fx.gold1 });
    await drainScheduled(w.t);
    expect(await priceQueue(w)).toEqual([[w.fx.goldId, "near_mint"]]);

    await forgetPriceQueue(w);
    await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: w.pairIds[0], cardId: null });
    await drainScheduled(w.t);
    expect(await priceQueue(w)).toEqual([]);
  });

  test("NEO-1098: a group answer queues the version's checklist", async () => {
    const w = await world(fourScans);
    await listOnBsc(w);
    const runId = await startWide(w);
    const asked = {
      band: "checkThis" as const,
      versions: [
        { versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] },
        { versionId: w.fx.goldId, cardIds: [w.fx.gold1] },
      ],
    };
    await verdict(w, 0, asked);
    await verdict(w, 2, asked);
    // NB named no card, so nothing has asked for a price yet.
    expect(await priceQueue(w)).toEqual([]);
    const groupKey = (await rowOf(w, 0)).groupKey!;
    await w.me.mutation(api.intakeRuns.answerIntakeVersionGroup, { runId, groupKey, versionId: w.fx.goldId });
    await drainScheduled(w.t);
    expect(await priceQueue(w)).toEqual([[w.fx.goldId, "near_mint"]]);
  });

  test("NEO-1098: a graded wide run's picks queue nothing", async () => {
    const w = await world(scans);
    await listOnBsc(w);
    const runId = await w.me.mutation(api.intakeRuns.createIntakeRun, {
      jobId: JOB,
      homeId: w.boxId,
      scope: { kind: "row", rowId: w.fx.setId },
      defaults: { grading: { grader: "PSA", grade: "10" } },
    });
    await drainScheduled(w.t);
    await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: w.pairIds[0], cardId: w.fx.gold1 });
    await drainScheduled(w.t);
    expect(await priceQueue(w)).toEqual([]);
  });

  test("NEO-1098: a wide run's new condition asks for the prices of the checklists its cards are on", async () => {
    const w = await world(scans);
    await listOnBsc(w);
    const runId = await startWide(w);
    await verdict(w, 0, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    await drainScheduled(w.t);
    await forgetPriceQueue(w);
    await w.me.mutation(api.intakeRuns.setIntakeRunDefaults, { runId, defaults: { condition: "Poor" } });
    await drainScheduled(w.t);
    expect(await priceQueue(w)).toEqual([[w.fx.baseId, "poor"]]);
  });

  test("rows are made with no card, queued, and their verdict is never re-matched", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    for (const row of await rowsOf(w)) {
      expect(row).toMatchObject({ band: "none", reason: "noMatch", checkState: "pending", checkAttempt: 1 });
      expect(row.cardId).toBeUndefined();
    }
    expect(vi.mocked(intakeCheckPool.enqueueAction)).toHaveBeenCalledTimes(2);

    await verdict(w, 1, {
      band: "likelyBase",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.gooden1] }],
    });
    // The read of the pair changes: the sync leaves the check's answer alone.
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.pairIds[1], { cardNumber: "77" });
      await noteIntakePairsChanged(ctx, JOB);
    });
    await drainScheduled(w.t);
    expect(await rowOf(w, 1)).toMatchObject({
      cardId: w.fx.gooden1,
      versionBand: "likelyBase",
      reason: "numberShared",
      checkState: "done",
    });
    const listed = (await byPair(w, runId)).get(w.pairIds[1])!;
    expect(listed).toMatchObject({
      bulkGroup: "likelyBase",
      checklistId: w.fx.baseId,
      cardTitle: "2024 Topps Chrome Base",
      compsLine: "2024 Topps Chrome Doc Gooden",
    });
    expect(listed.lookWider).toBeUndefined();
  });

  test("a changed photo withdraws the answer and the serial its read filled", async () => {
    const w = await world(scans);
    await startWide(w);
    await verdict(w, 0, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    await w.t.run(async (ctx) => {
      const row = await matchRow(ctx, w.pairIds[0]);
      await ctx.db.patch(row._id, { serialNumber: "12/50" });
      const check = (await ctx.db
        .query("intakePairChecks")
        .withIndex("by_match", (q) => q.eq("matchId", row._id))
        .first())!;
      await ctx.db.patch(check._id, { read: { names: [], serial: "12/50" } });
      const image = (await ctx.db
        .query("placeholderImages")
        .withIndex("by_job_and_index", (q) => q.eq("jobId", JOB).eq("entryIndex", 0))
        .first())!;
      await ctx.db.patch(image._id, { edit: { turns: 1, crop: null, version: 1, editedAt: 1 } as never });
      await noteIntakePairsChanged(ctx, JOB);
    });
    await drainScheduled(w.t);
    const row = await rowOf(w, 0);
    expect(row).toMatchObject({ band: "none", reason: "noMatch", checkState: "pending", checkAttempt: 2 });
    expect(row.cardId).toBeUndefined();
    expect(row.versionBand).toBeUndefined();
    expect(row.serialNumber).toBeUndefined();
  });

  test("a run with a check still running is not settled; a save withdraws it", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    const settled = () =>
      w.t.run(async (ctx) => await kickListingIfRunSettled(ctx, (await ctx.db.get(runId))!));
    await w.t.run(async (ctx) => {
      const job = (await ctx.db.query("placeholderJobs").first())!;
      await ctx.db.patch(job._id, { streamClosedBy: "user" });
      for (const row of await ctx.db.query("intakeMatches").collect()) {
        await ctx.db.patch(row._id, { savedAt: 1, checkState: "pending" });
      }
    });
    expect(await settled()).toBe(false);
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("intakeMatches").collect()) {
        await ctx.db.patch(row._id, { checkState: "done" });
      }
    });
    expect(await settled()).toBe(true);
    await w.t.run(async (ctx) => {
      const row = await matchRow(ctx, w.pairIds[0]);
      await ctx.db.patch(row._id, { savedAt: undefined, checkState: "pending" });
    });
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[0], setAside: true });
    expect((await rowOf(w, 0)).checkState).toBeUndefined();
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[0], setAside: false });
    await drainScheduled(w.t);
    expect((await rowOf(w, 0)).checkState).toBe("pending");
  });

  test("saving a Check this guess writes it as the collector's pick, with the serial", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    await verdict(w, 0, {
      band: "checkThis",
      guessVersionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    const { copyId } = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      quantity: 1,
      serialNumber: " 4/25 ",
    });
    const row = await rowOf(w, 0);
    expect(row).toMatchObject({ byUser: true, reason: "byUser", band: "matched", serialNumber: "4/25" });
    expect(row.versionBand).toBeUndefined();
    expect(row.decidedBy).toBeUndefined();
    expect(await w.t.run(async (ctx) => (await ctx.db.get(copyId))?.serialNumber)).toBe("4/25");
  });

  test("a cleared serial stays cleared; an over-long one is refused", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    const set = (serialNumber: string) =>
      w.me.mutation(api.intakeRuns.setIntakeMatchSerial, { runId, pairId: w.pairIds[0], serialNumber });
    await set(" 7/99 ");
    expect((await rowOf(w, 0)).serialNumber).toBe("7/99");
    await set("  ");
    expect((await rowOf(w, 0)).serialNumber).toBe("");
    await expect(set("1".repeat(21))).rejects.toThrow(/serial number is too long/);
  });

  test("a pick of another card is the collector's, and counts once as changed", async () => {
    usageEventEnvOn();
    const w = await world(scans);
    const runId = await startWide(w);
    await verdict(w, 1, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.gooden1] }],
    });
    const pick = () =>
      w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: w.pairIds[1], cardId: w.fx.gold1 });
    await pick();
    await pick();
    const row = await rowOf(w, 1);
    expect(row).toMatchObject({ cardId: w.fx.gold1, byUser: true });
    expect(row.versionBand).toBeUndefined();
    expect(row.groupKey).toBeUndefined();
    const sent = await scheduledUsageEvents(w.t, "intake_version_acted");
    expect(sent.map((e) => e.properties)).toEqual([
      expect.objectContaining({ action: "changed", band: "matched", cards: 1 }),
    ]);
    usageEventEnvOff();
  });

  /** A finished check on pair `i` that found no card inside where it looked. */
  const notFound = async (w: World, i: number) => {
    const row = await rowOf(w, i);
    await w.t.mutation(internal.intakeIdentify.commitVerdict, {
      matchId: row._id,
      attempt: row.checkAttempt!,
      band: "checkThis",
      reason: "notFound",
      versions: [],
      tiedSetIds: [],
      references: 0,
    });
    await drainScheduled(w.t);
  };

  test("Look in all goes to the pick's sport, only for a card not found, and no wider", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    const look = (i = 0) =>
      w.me.mutation(api.intakeRuns.lookInAllForIntakeMatch, { runId, pairId: w.pairIds[i] });
    const offered = async (i = 0) => (await byPair(w, runId)).get(w.pairIds[i])!.lookWider;

    expect(await look()).toBe("notNeeded");
    await notFound(w, 0);
    expect(await offered()).toEqual({ title: "Baseball", anySport: false });
    expect(await look()).toBe("queued");
    expect((await rowOf(w, 0)).scope).toEqual({ kind: "row", rowId: w.fx.sportId });

    await notFound(w, 0);
    expect(await offered()).toBeUndefined();
    expect(await look()).toBe("notNeeded");

    // Any other Check this offers nothing.
    await verdict(w, 1, {
      band: "checkThis",
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.gooden1, w.fx.gooden1Sliding] }],
    });
    expect(await offered(1)).toBeUndefined();
    expect(await look(1)).toBe("notNeeded");
  });

  test("a pick of a whole sport, or any sport, has nowhere wider", async () => {
    for (const scope of ["sport", "any"] as const) {
      const w = await world(scans);
      const runId = await startWide(
        w,
        scope === "any" ? { kind: "any" } : { kind: "row", rowId: w.fx.sportId },
      );
      await notFound(w, 0);
      expect((await byPair(w, runId)).get(w.pairIds[0])!.lookWider).toBeUndefined();
      expect(
        await w.me.mutation(api.intakeRuns.lookInAllForIntakeMatch, { runId, pairId: w.pairIds[0] }),
      ).toBe("notNeeded");
    }
  });

  /** Each listed row's tile, as scan indexes: the lead's list, null for a row in another's or in none. */
  const tiles = async (w: World, runId: Id<"intakeRuns">) => {
    const rows = await byPair(w, runId);
    return w.pairIds.map((id) => rows.get(id)?.tile?.pairIds.map((p) => w.pairIds.indexOf(p)) ?? null);
  };
  const syncsScheduled = (w: World) =>
    w.t.run(
      async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter((job) =>
          job.name.includes("syncIntakeMatches"),
        ).length,
    );
  const fourScans = [...scans, ...scans];

  test("a pair still being checked is in no tile; a later one that answers first leads until it lands", async () => {
    const w = await world(fourScans);
    const runId = await startWide(w);
    const strawberry = {
      band: "matched" as const,
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    };
    await verdict(w, 2, strawberry);
    expect(await tiles(w, runId)).toEqual([null, null, [2], null]);
    const syncs = await syncsScheduled(w);
    // The earlier scan lands late. The rows were made in scan order, so it leads.
    await verdict(w, 0, strawberry);
    expect(await tiles(w, runId)).toEqual([[0, 2], null, null, null]);
    expect(await syncsScheduled(w)).toBe(syncs);
    expect((await byPair(w, runId)).get(w.pairIds[0])!.bulkGroup).toBe("matched");
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      pairIds: [w.pairIds[0], w.pairIds[2]],
      quantity: 2,
    });
    expect((await copiesOf(w, w.fx.strawberry2)).map((c) => c.quantity)).toEqual([2]);
    await verdict(w, 1, strawberry);
    expect(await tiles(w, runId)).toEqual([null, [1], null, null]);
    expect((await byPair(w, runId)).get(w.pairIds[1])!.tile).toMatchObject({ canSplit: true });
  });

  test("a group answer that names one card makes one tile", async () => {
    const w = await world(fourScans);
    const runId = await startWide(w);
    const gold = { versionId: w.fx.goldId, cardIds: [w.fx.gold1] };
    const asked = {
      band: "checkThis" as const,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }, gold],
    };
    await verdict(w, 0, asked);
    await verdict(w, 2, asked);
    const groupKey = (await rowOf(w, 0)).groupKey!;
    const syncs = await syncsScheduled(w);
    expect(
      await w.me.mutation(api.intakeRuns.answerIntakeVersionGroup, { runId, groupKey, versionId: w.fx.baseId }),
    ).toEqual({ answered: 2, left: 0, next: null });
    expect(await syncsScheduled(w)).toBe(syncs);
    expect(await tiles(w, runId)).toEqual([[0, 2], null, null, null]);
  });

  test("the collector's writes move the run's last activity at most once a minute", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    const activity = () => w.t.run(async (ctx) => (await ctx.db.get(runId))!.lastActivityAt);
    const serial = () =>
      w.me.mutation(api.intakeRuns.setIntakeMatchSerial, { runId, pairId: w.pairIds[0], serialNumber: "1/5" });
    const before = await activity();
    await serial();
    expect(await activity()).toBe(before);
    await w.t.run(async (ctx) => {
      await ctx.db.patch(runId, { lastActivityAt: before - INTAKE_ACTIVITY_TOUCH_MS });
    });
    await serial();
    expect(await activity()).toBeGreaterThanOrEqual(before);
  });

  test("the settle check stops at the first pair that holds the run open", async () => {
    const w = await world(Array.from({ length: 40 }, () => ({ number: "2" })));
    const runId = await startWide(w);
    await w.t.run(async (ctx) => {
      const job = (await ctx.db.query("placeholderJobs").first())!;
      await ctx.db.patch(job._id, { streamClosedBy: "user" });
    });
    const read = await w.t.run(async (ctx) => {
      const run = (await ctx.db.get(runId))!;
      const before = (await ctx.meta.getTransactionMetrics()).documentsRead.used;
      expect(await kickListingIfRunSettled(ctx, run)).toBe(false);
      return (await ctx.meta.getTransactionMetrics()).documentsRead.used - before;
    });
    expect(read).toBeLessThan(10);
  });

  /** The rows and their cards, put back together as `listIntakeMatches` gives them. */
  async function inTwoReads(w: World, runId: Id<"intakeRuns">) {
    const rows = await w.me.query(api.intakeRuns.listIntakeMatchRows, { runId });
    const cardIds = [
      ...new Set(
        rows.flatMap((r) => [...(r.cardId ? [r.cardId] : []), ...r.candidateIds, ...r.variationIds]),
      ),
    ];
    const cards = await w.me.query(api.intakeRuns.intakeMatchCards, { homeId: w.boxId, cardIds });
    const byId = new Map(cards.map((c) => [c._id, c]));
    const summary = (id: Id<"cardChecklist">) => {
      const card = byId.get(id);
      if (!card) return null;
      const { _id, cardNumber, cardName, variation } = card;
      return { _id, cardNumber, cardName, ...(variation !== undefined ? { variation } : {}) };
    };
    const list = (ids: Id<"cardChecklist">[]) => ids.map(summary).filter((c) => c !== null);
    return rows.map(({ candidateIds, variationIds, ...row }) => {
      const card = row.cardId ? byId.get(row.cardId) : undefined;
      return {
        ...row,
        candidates: list(candidateIds),
        variations: list(variationIds),
        card: row.cardId ? summary(row.cardId) : null,
        haveHere: card?.haveHere ?? 0,
        hasPrintRun: card?.hasPrintRun ?? false,
        ...(card
          ? {
              checklistId: card.checklistId,
              cardTitle: card.title,
              compsLine: card.compsLine,
              soldSearchUrl: card.soldSearchUrl,
            }
          : {}),
      };
    });
  }

  test("the rows and their cards read apart say what the one list does", async () => {
    const w = await world(fourScans);
    const runId = await startWide(w);
    await verdict(w, 0, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 2 });
    await verdict(w, 1, {
      band: "checkThis",
      guessVersionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.gooden1, w.fx.gooden1Sliding] }],
    });
    await notFound(w, 2);
    const whole = await w.me.query(api.intakeRuns.listIntakeMatches, { runId });
    expect(whole[0].haveHere).toBe(2);
    expect(await inTwoReads(w, runId)).toEqual(whole);

    // The rows query reads no card, however many rows name one.
    const ranges = await w.me.run(async (ctx) => {
      await ctx.runQuery(api.intakeRuns.listIntakeMatchRows, { runId });
      return (await ctx.meta.getTransactionMetrics()).databaseQueries.used;
    });
    expect(ranges).toBeLessThan(10);
  });

  test("NEO-1098: a card says it has a print run from itself, its checklist's default or the run its checklist shows", async () => {
    const w = await world(fourScans);
    const runId = await startWide(w);
    await verdict(w, 0, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    // Read through both queries: the tile's one list, and the wide run's card read.
    const answer = async () => {
      const [card] = await w.me.query(api.intakeRuns.intakeMatchCards, { homeId: w.boxId, cardIds: [w.fx.strawberry2] });
      const [row] = await w.me.query(api.intakeRuns.listIntakeMatches, { runId });
      expect(row.hasPrintRun).toBe(card.hasPrintRun);
      return card.hasPrintRun;
    };
    const set = (card: { printRun?: number }, checklist: { printRun?: number; features?: Record<string, string> }) =>
      w.me.run(async (ctx) => {
        await ctx.db.patch(w.fx.strawberry2, { printRun: undefined, ...card });
        const id = (await ctx.db.get(w.fx.strawberry2))!.selectorOptionId;
        await ctx.db.patch(id, { printRun: undefined, features: undefined, ...checklist });
      });

    await set({}, {});
    expect(await answer()).toBe(false);
    await set({ printRun: 99 }, {});
    expect(await answer()).toBe(true);
    await set({}, { features: { defaultPrintRun: "25" } });
    expect(await answer()).toBe(true);
    await set({}, { printRun: 5 });
    expect(await answer()).toBe(true);
    // A stored default that is no number reads as none.
    await set({}, { features: { defaultPrintRun: "lots" } });
    expect(await answer()).toBe(false);
  });

  test("the rows and cards reads show nothing to anyone else, and cap one batch", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    await verdict(w, 0, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
    const args = { homeId: w.boxId, cardIds: [w.fx.strawberry2, w.fx.strawberry2] };
    expect(await w.t.query(api.intakeRuns.listIntakeMatchRows, { runId })).toEqual([]);
    expect(await w.them.query(api.intakeRuns.listIntakeMatchRows, { runId })).toEqual([]);
    expect(await w.t.query(api.intakeRuns.intakeMatchCards, args)).toEqual([]);
    expect(await w.me.query(api.intakeRuns.intakeMatchCards, args)).toEqual([
      expect.objectContaining({ _id: w.fx.strawberry2, haveHere: 1, title: "2024 Topps Chrome Base" }),
    ]);
    // Someone else naming my home is told nothing about my copies.
    expect((await w.them.query(api.intakeRuns.intakeMatchCards, args))[0].haveHere).toBe(0);
    await expect(
      w.me.query(api.intakeRuns.intakeMatchCards, {
        homeId: w.boxId,
        cardIds: Array.from({ length: INTAKE_MATCH_CARDS_MAX + 1 }, () => w.fx.strawberry2),
      }),
    ).rejects.toThrow(ConvexError);
  });

  test("a single-checklist row waits for its read from the moment it is made", async () => {
    vi.useFakeTimers();
    try {
      const w = await world(scans);
      const runId = await w.t.run(async (ctx) =>
        ctx.db.insert("intakeRuns", {
          userId: ME.subject,
          jobId: JOB,
          homeId: w.boxId,
          variantId: w.fx.baseId,
          defaults: { condition: "Near Mint" },
          createdAt: 0,
          lastActivityAt: 0,
        }),
      );
      await w.t.mutation(internal.intakeRuns.syncIntakeMatches, { runId });
      const made = await rowOf(w, 0);
      expect(made).toMatchObject({ band: "matched", checkAttempt: 0 });
      expect(made.checkState).toBeUndefined();
      const listed = async () => (await byPair(w, runId)).get(w.pairIds[0])!;
      expect(await listed()).toMatchObject({ checkState: "pending" });
      expect((await listed()).bulkGroup).toBeUndefined();

      // A row from before this carries no attempt, and never waits.
      await w.t.run(async (ctx) => {
        await ctx.db.patch(made._id, { checkAttempt: undefined });
      });
      expect((await listed()).checkState).toBeUndefined();
      expect((await listed()).bulkGroup).toBe("matched");

      await w.t.finishAllScheduledFunctions(vi.runAllTimers);
    } finally {
      vi.useRealTimers();
    }
  });

  test("keeping matches in one checklist drops a Matched verdict; a kept Likely Base or Check this keeps its band", async () => {
    const w = await world(fourScans);
    const runId = await startWide(w);
    await verdict(w, 0, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    await verdict(w, 1, {
      band: "likelyBase",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.gooden1] }],
    });
    await verdict(w, 2, {
      band: "checkThis",
      guessVersionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
    });
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[2], setAside: true });
    await w.me.mutation(api.intakeRuns.setIntakeRunVariant, {
      runId,
      variantId: w.fx.baseId,
      matched: "keep",
    });
    await drainScheduled(w.t);
    const matched = await rowOf(w, 0);
    expect(matched.versionBand).toBeUndefined();
    expect(matched.versionReason).toBeUndefined();
    expect(matched.decidedBy).toBeUndefined();
    expect(matched.groupKey).toBeUndefined();
    expect((await rowOf(w, 1)).versionBand).toBe("likelyBase");
    expect((await rowOf(w, 2)).versionBand).toBe("checkThis");
    expect((await rowOf(w, 2)).setAside).toBe(true);
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[2], setAside: false });
    await drainScheduled(w.t);

    // NEO-1073: the brought-back Check this is in pair 0's tile, so no bulk save takes it.
    const together = (await byPair(w, runId)).get(w.pairIds[0])!;
    expect(together.tile).toMatchObject({ pairIds: [w.pairIds[0], w.pairIds[2]], bandPairId: w.pairIds[2] });
    expect(together.bulkGroup).toBeUndefined();
    await w.me.mutation(api.intakeRuns.splitIntakeTile, {
      runId,
      pairId: w.pairIds[0],
      pairIds: [w.pairIds[0], w.pairIds[2]],
    });

    const listed = await byPair(w, runId);
    expect(listed.get(w.pairIds[0])).toMatchObject({ band: "matched", bulkGroup: "matched" });
    // Neither kept one is in a bulk save on a single checklist.
    expect(listed.get(w.pairIds[1])).toMatchObject({ cardId: w.fx.gooden1 });
    expect(listed.get(w.pairIds[1])!.bulkGroup).toBeUndefined();
    expect(listed.get(w.pairIds[2])!.bulkGroup).toBeUndefined();
    // Nor has a kept one a wide lookup to run again: retrying would throw its card away.
    await w.t.run(async (ctx) => {
      await ctx.db.patch((await matchRow(ctx, w.pairIds[1]))._id, { checkState: "done", versionReason: "lookupFailed" });
    });
    expect(await w.me.mutation(api.intakeRuns.retryIntakeMatchCheck, { runId, pairId: w.pairIds[1] })).toBe("notNeeded");
    expect((await rowOf(w, 1)).cardId).toBe(w.fx.gooden1);

    // Saving a kept one is the collector's own pick; saving a Matched one is not.
    for (const i of [0, 1]) {
      await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[i], quantity: 1 });
    }
    expect((await rowOf(w, 0)).byUser).toBeUndefined();
    expect((await rowOf(w, 1)).byUser).toBe(true);
  });

  test("Try again queues a failed check", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    const retry = () => w.me.mutation(api.intakeRuns.retryIntakeMatchCheck, { runId, pairId: w.pairIds[0] });
    expect(await retry()).toBe("notNeeded");
    await w.t.run(async (ctx) => {
      await ctx.db.patch((await matchRow(ctx, w.pairIds[0]))._id, { checkState: "failed" });
    });
    expect(await retry()).toBe("queued");
  });

  test("one answer for a group picks each pair's card of that version, and no tie", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    const gold = { versionId: w.fx.goldId, cardIds: [w.fx.gold1] };
    await verdict(w, 0, {
      band: "checkThis",
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }, gold],
    });
    await verdict(w, 1, {
      band: "checkThis",
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.gooden1, w.fx.gooden1Sliding] }, gold],
    });
    const groupKey = (await rowOf(w, 0)).groupKey!;
    expect((await rowOf(w, 1)).groupKey).toBe(groupKey);

    expect(
      await w.me.query(api.intakeRuns.intakeVersionChoices, { runId, pairId: w.pairIds[1] }),
    ).toMatchObject({
      versions: [
        { versionId: w.fx.baseId, label: "Base", cards: [{ _id: w.fx.gooden1 }, { _id: w.fx.gooden1Sliding }] },
        { versionId: w.fx.goldId, cards: [{ _id: w.fx.gold1 }] },
      ],
      tiedSets: [],
      truncated: false,
    });

    const answer = await w.me.mutation(api.intakeRuns.answerIntakeVersionGroup, {
      runId,
      groupKey,
      versionId: w.fx.baseId,
    });
    expect(answer).toEqual({ answered: 1, left: 1, next: null });
    expect(await rowOf(w, 0)).toMatchObject({ cardId: w.fx.strawberry2, byUser: true });
    expect((await rowOf(w, 0)).groupKey).toBeUndefined();
    expect(await rowOf(w, 1)).toMatchObject({ versionBand: "checkThis", groupKey });
  });

  test("a group bigger than one call takes is answered 25 at a time, the next call settling the rest", async () => {
    const w = await world(Array.from({ length: INTAKE_GROUP_ANSWER_MAX + 1 }, () => ({ number: "2" })));
    const runId = await startWide(w);
    for (const i of w.pairIds.keys()) {
      await verdict(w, i, {
        band: "checkThis",
        versions: [
          { versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] },
          { versionId: w.fx.goldId, cardIds: [w.fx.gold1] },
        ],
      });
    }
    const groupKey = (await rowOf(w, 0)).groupKey!;
    const answer = (after?: number) =>
      w.me.mutation(api.intakeRuns.answerIntakeVersionGroup, { runId, groupKey, versionId: w.fx.baseId, after });
    const lastRow = () => rowOf(w, INTAKE_GROUP_ANSWER_MAX);

    const first = await answer();
    expect(first).toMatchObject({ answered: INTAKE_GROUP_ANSWER_MAX, left: 0 });
    expect(first.next).not.toBeNull();
    expect((await lastRow()).byUser).toBeUndefined();

    expect(await answer(first.next!)).toEqual({ answered: 1, left: 0, next: null });
    expect(await lastRow()).toMatchObject({ cardId: w.fx.strawberry2, byUser: true });
  });

  test("a pair with more candidate cards than one read opens says its version list is cut short", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    const cardIds = await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...card } = (await ctx.db.get(w.fx.gold1))!;
      const ids = [_id];
      while (ids.length <= MAX_VERSION_CHOICE_CARDS) ids.push(await ctx.db.insert("cardChecklist", card));
      return ids;
    });
    await verdict(w, 0, { band: "checkThis", versions: [{ versionId: w.fx.goldId, cardIds }] });
    const choices = await w.me.query(api.intakeRuns.intakeVersionChoices, { runId, pairId: w.pairIds[0] });
    expect(choices?.truncated).toBe(true);
    expect(choices?.versions[0].cards).toHaveLength(MAX_VERSION_CHOICE_CARDS);
  });

  test("the card search stays inside the pick and says each card's checklist", async () => {
    const w = await world(scans);
    const runId = await startWide(w, { kind: "row", rowId: w.fx.parallelsTypeId });
    const search = (q: string) => w.me.query(api.intakeRuns.searchIntakeCards, { runId, q });
    expect(await search("gooden")).toEqual([
      expect.objectContaining({ _id: w.fx.gold1, title: "2024 Topps Chrome Gold Refractor" }),
    ]);
    expect(await search("strawberry")).toEqual([]);
    expect(await search("  ")).toEqual([]);
    await w.me.mutation(api.intakeRuns.setIntakeRunVariant, { runId, scope: { kind: "any" } });
    expect((await search("gooden")).length).toBeGreaterThan(1);
  });

  test("switching to one checklist matches the open pairs in it, and back again", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    await w.me.mutation(api.intakeRuns.setIntakeRunVariant, { runId, variantId: w.fx.baseId });
    await drainScheduled(w.t);
    expect(await rowOf(w, 0)).toMatchObject({ cardId: w.fx.strawberry2, reason: "numberAndPlayer" });
    expect((await w.me.query(api.intakeRuns.getIntakeRun, { runId }))?.scope).toBeUndefined();

    expect(
      await w.me.mutation(api.intakeRuns.setIntakeRunVariant, { runId, scope: { kind: "any" } }),
    ).toEqual({ choose: 2 });
    await w.me.mutation(api.intakeRuns.setIntakeRunVariant, {
      runId,
      scope: { kind: "any" },
      matched: "again",
    });
    await drainScheduled(w.t);
    const row = await rowOf(w, 0);
    expect(row).toMatchObject({ band: "none", reason: "noMatch", checkState: "pending" });
    expect(row.cardId).toBeUndefined();
  });

  test("a single-checklist run matches as before and queues the read", async () => {
    const w = await world(scans);
    await startRun(w, w.fx.baseId);
    expect(await rowOf(w, 0)).toMatchObject({
      cardId: w.fx.strawberry2,
      band: "matched",
      reason: "numberAndPlayer",
      checkState: "pending",
    });
    expect(await rowOf(w, 1)).toMatchObject({ cardId: w.fx.gooden1, checkState: "pending" });
  });

  test("checks are queued a chunk at a time until every pair has one", async () => {
    const w = await world(Array.from({ length: INTAKE_CHECK_CHUNK + 5 }, () => ({ number: "2" })));
    await startWide(w);
    const rows = await rowsOf(w);
    expect(rows).toHaveLength(INTAKE_CHECK_CHUNK + 5);
    expect(rows.every((r) => r.checkState === "pending")).toBe(true);
  });

  const narrow = (w: World, runId: Id<"intakeRuns">, matched: "keep" | "again" = "keep") =>
    w.me.mutation(api.intakeRuns.setIntakeRunVariant, { runId, variantId: w.fx.baseId, matched });
  const twice = [
    { number: "2", players: ["Darryl Strawberry"] },
    { number: "2", players: ["Darryl Strawberry"] },
  ];

  test.each([
    ["keep", "checked while wide"],
    ["again", "checked while wide"],
    ["keep", "with no card while wide"],
    ["again", "with no card while wide"],
  ] as const)(
    "narrowing with %s: a pair %s raises the line a later scan's save made",
    async (mode, before) => {
      const w = await world(twice);
      const runId = await startWide(w);
      const matched = (i: number) =>
        verdict(w, i, {
          band: "matched",
          versionId: w.fx.baseId,
          versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
        });
      // The later scan is checked and saved first.
      await matched(1);
      await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[1], quantity: 1 });
      if (before === "checked while wide") await matched(0);
      else expect((await rowOf(w, 0)).cardId).toBeUndefined();

      await narrow(w, runId, mode);
      await drainScheduled(w.t);

      expect((await w.t.run((ctx) => ctx.db.get(runId)))?.wasWide).toBe(true);
      expect(await rowOf(w, 0)).toMatchObject({ cardId: w.fx.strawberry2 });
      expect((await byPair(w, runId)).get(w.pairIds[0])!.tile).toMatchObject({
        pairIds: [w.pairIds[0]],
        canSplit: true,
      });
      await w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });
      expect((await copiesOf(w, w.fx.strawberry2)).map((c) => c.quantity)).toEqual([2]);
    },
  );

  test("a hand-picked pair whose check narrowing left unanswered is queued, not left waiting", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: w.pairIds[0], cardId: w.fx.strawberry2 });
    await narrow(w, runId);
    // Before the sync: already waiting, so it is in no bulk save.
    expect((await rowOf(w, 0)).checkState).toBeUndefined();
    expect((await byPair(w, runId)).get(w.pairIds[0])).toMatchObject({ checkState: "pending" });
    expect((await byPair(w, runId)).get(w.pairIds[0])?.bulkGroup).toBeUndefined();

    await drainScheduled(w.t);
    expect(await rowOf(w, 0)).toMatchObject({ byUser: true, checkState: "pending", checkAttempt: 2 });
  });

  test("a pair swapped while set aside is queued when it is brought back", async () => {
    const w = await world(scans);
    const runId = await startRun(w, w.fx.baseId);
    const aside = (setAside: boolean) =>
      w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[0], setAside });
    await aside(true);
    await w.me.mutation(api.placeholderPairing.swapPairSides, { jobId: JOB, frontIndex: 0, backIndex: 1 });
    await drainScheduled(w.t);
    expect(await rowOf(w, 0)).toMatchObject({ frontIndex: 0, setAside: true });

    await aside(false);
    expect((await byPair(w, runId)).get(w.pairIds[0])).toMatchObject({ checkState: "pending" });
    await drainScheduled(w.t);
    expect(await rowOf(w, 0)).toMatchObject({ frontIndex: 1, backIndex: 0, checkState: "pending", checkAttempt: 2 });
  });

  test("a hand-picked card swapped mid-read keeps the pick and is read again on the new sides", async () => {
    const w = await world(scans);
    const runId = await startRun(w, w.fx.baseId);
    await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: w.pairIds[0], cardId: w.fx.gooden1 });
    await w.me.mutation(api.placeholderPairing.swapPairSides, { jobId: JOB, frontIndex: 0, backIndex: 1 });
    await drainScheduled(w.t);

    expect(await rowOf(w, 0)).toMatchObject({
      cardId: w.fx.gooden1,
      byUser: true,
      frontIndex: 1,
      backIndex: 0,
      checkState: "pending",
      checkAttempt: 2,
    });
  });

  test("a card with a serial number saves as one copy, whatever quantity was sent", async () => {
    const w = await world(scans);
    const runId = await startRun(w, w.fx.baseId);
    await w.me.mutation(api.intakeRuns.setIntakeMatchSerial, { runId, pairId: w.pairIds[0], serialNumber: "12/50" });
    const save = async (pairId: Id<"placeholderPairs">, serialNumber?: string) => {
      const { copyId } = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
        runId,
        pairId,
        quantity: 3,
        ...(serialNumber !== undefined ? { serialNumber } : {}),
      });
      return (await w.t.run((ctx) => ctx.db.get(copyId)))!;
    };
    expect(await save(w.pairIds[0])).toMatchObject({ quantity: 1, serialNumber: "12/50" });
    expect(await rowOf(w, 0)).toMatchObject({ savedQuantity: 1 });
    // No serial: the quantity is the collector's.
    expect(await save(w.pairIds[1], "")).toMatchObject({ quantity: 3 });
  });

  test("canRetry is what Try again accepts on a wide run, and never set on one checklist", async () => {
    const w = await world(scans);
    const runId = await startWide(w);
    const fail = async () => {
      const row = await rowOf(w, 0);
      await w.t.mutation(internal.intakeIdentify.failStep, {
        matchId: row._id,
        attempt: row.checkAttempt!,
        step: "read",
        tries: 1,
        retryable: false,
        code: "X",
      });
    };
    const canRetry = async () => {
      const listedRow = (await byPair(w, runId)).get(w.pairIds[0])!;
      const rows = await w.me.query(api.intakeRuns.listIntakeMatchRows, { runId });
      expect(rows.find((r) => r.pairId === w.pairIds[0])?.canRetry).toBe(listedRow.canRetry);
      return listedRow.canRetry;
    };
    const retry = () => w.me.mutation(api.intakeRuns.retryIntakeMatchCheck, { runId, pairId: w.pairIds[0] });

    expect(await canRetry()).toBe(false);
    await fail();
    expect(await canRetry()).toBe(true);
    expect(await retry()).toBe("queued");
    expect(await canRetry()).toBe(false);

    await fail();
    await w.t.run(async (ctx) => {
      await ctx.db.patch((await matchRow(ctx, w.pairIds[0]))._id, { checkAttempt: MAX_INTAKE_CHECK_ATTEMPTS });
    });
    expect(await canRetry()).toBe(false);
    expect(await retry()).toBe("limit");

    await narrow(w, runId);
    await drainScheduled(w.t);
    await w.t.run(async (ctx) => {
      await ctx.db.patch((await matchRow(ctx, w.pairIds[0]))._id, { checkState: "failed", checkAttempt: 1 });
    });
    expect(await canRetry()).toBe(false);
  });

  /** A hand edit of one photo, as the edit's own write notes it. */
  const editPhoto = (w: World, entryIndex: number, read: { players?: string[]; cardNumber?: string } = {}) =>
    w.t.run(async (ctx) => {
      const image = (await ctx.db
        .query("placeholderImages")
        .withIndex("by_job_and_index", (q) => q.eq("jobId", JOB).eq("entryIndex", entryIndex))
        .first())!;
      await ctx.db.patch(image._id, {
        ...read,
        edit: { turns: 1, crop: null, version: 1, editedAt: 1 } as never,
      });
      await noteIntakePairsChanged(ctx, JOB);
    });

  test.each([
    ["kept", "keep", false, true],
    // The one-checklist matcher answered it again.
    ["matched again", "again", false, false],
    // New photos take the check's notes with them, so its card goes too: the matcher answers.
    ["kept, then its photo edited", "keep", true, false],
  ] as const)("a wide Matched pair %s on narrowing saves its card, and its scan is no reference", async (_name, mode, edited, keeps) => {
    const w = await world(scans);
    const runId = await startWide(w);
    // Not the card the one-checklist matcher gives scan 0, so the two answers read apart.
    await verdict(w, 0, {
      band: "matched",
      versionId: w.fx.baseId,
      versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.gooden1] }],
    });
    await narrow(w, runId, mode);
    await drainScheduled(w.t);
    if (edited) {
      await editPhoto(w, 0);
      await drainScheduled(w.t);
    }
    const card = keeps ? w.fx.gooden1 : w.fx.strawberry2;
    expect((await rowOf(w, 0)).cardId).toBe(card);
    const { copyId } = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: w.pairIds[0],
      quantity: 1,
    });
    const { photoId } = await w.t.mutation(internal.copyPhotos.reserveUpload, {
      ownerId: ME.subject,
      copyId,
      side: "front",
      contentType: "image/jpeg",
      imageBytes: 100,
      thumbBytes: 10,
      source: "intake",
      scan: { jobId: JOB, entryIndex: 0 },
    });
    await w.t.mutation(internal.copyPhotos.commitUpload, { ownerId: ME.subject, photoId });

    // NEO-976: a private scan is never a reference.
    const refs = await w.t.run((ctx) => ctx.db.query("stockReferences").collect());
    expect(refs).toEqual([]);
  });

  /** The pair's read comes back: one checklist's check ends there. */
  const finishRead = async (w: World, i: number, border?: number[]) => {
    const row = await rowOf(w, i);
    await w.t.mutation(internal.intakeIdentify.saveRead, {
      matchId: row._id,
      attempt: row.checkAttempt!,
      read: { names: [] },
      border,
    });
  };
  const aside = (w: World, runId: Id<"intakeRuns">, setAside: boolean) =>
    w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: w.pairIds[0], setAside });
  const swap = async (w: World) => {
    await w.me.mutation(api.placeholderPairing.swapPairSides, { jobId: JOB, frontIndex: 0, backIndex: 1 });
    await drainScheduled(w.t);
  };
  const checksQueued = () => vi.mocked(intakeCheckPool.enqueueAction).mock.calls.length;
  const save = (w: World, runId: Id<"intakeRuns">) =>
    w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: w.pairIds[0], quantity: 1 });

  /** What the photo attach reads for pair 0: the sides the copy's scans are cut from. */
  const attachedSides = async (w: World) => {
    const matchId = (await rowOf(w, 0))._id;
    return await w.t.query(internal.intakeRuns.intakePhotoWork, { matchId });
  };
  const pickCard = (w: World, runId: Id<"intakeRuns">) =>
    w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: w.pairIds[0], cardId: w.fx.gooden1 });

  describe("a save takes its pair's sides as they are now", () => {
    test("a hand-picked row the sync passed over, its sides stale, saves with the pair's", async () => {
      const w = await world(scans);
      const runId = await startRun(w, w.fx.baseId);
      await pickCard(w, runId);
      // As stored before the sync took hand-picked rows: no check, old sides, nothing queued.
      await w.t.run(async (ctx) => {
        await ctx.db.patch(w.pairIds[0], { frontIndex: 1, backIndex: 0 });
        await ctx.db.patch((await matchRow(ctx, w.pairIds[0]))._id, {
          checkState: undefined,
          checkAttempt: undefined,
        });
      });

      const { copyId } = await save(w, runId);
      expect(await rowOf(w, 0)).toMatchObject({ savedCopyId: copyId, frontIndex: 1, backIndex: 0 });
      expect(await attachedSides(w)).toMatchObject({ copyId, frontIndex: 1, backIndex: 0 });
    });

    test("swapped, then saved before the sync, on a row already read", async () => {
      const w = await world(scans);
      const runId = await startRun(w, w.fx.baseId);
      await finishRead(w, 0, Array.from({ length: 12 }, (_, i) => i));
      await w.me.mutation(api.placeholderPairing.swapPairSides, { jobId: JOB, frontIndex: 0, backIndex: 1 });
      expect(await rowOf(w, 0)).toMatchObject({ frontIndex: 0, checkState: "done" });
      const matchId = (await rowOf(w, 0))._id;
      const checkOf = () => w.t.run((ctx) => pairCheckOf(ctx, matchId));
      expect((await checkOf())?.border).toHaveLength(12);

      const { copyId } = await save(w, runId);
      // The border was measured off the photo that is now the back; what was read stays.
      expect((await checkOf())?.border).toBeUndefined();
      expect((await checkOf())?.read).toEqual({ names: [] });
      await drainScheduled(w.t);
      expect(await rowOf(w, 0)).toMatchObject({ savedCopyId: copyId, frontIndex: 1, backIndex: 0 });
      expect(await attachedSides(w)).toMatchObject({ frontIndex: 1, backIndex: 0 });
    });

    test("its front edited, then saved before the sync: the old crop's border goes", async () => {
      const w = await world(scans);
      const runId = await startRun(w, w.fx.baseId);
      await finishRead(w, 0, Array.from({ length: 12 }, (_, i) => i));
      const matchId = (await rowOf(w, 0))._id;
      const checkOf = () => w.t.run((ctx) => pairCheckOf(ctx, matchId));
      await editPhoto(w, 0);
      expect((await checkOf())?.border).toHaveLength(12);

      await save(w, runId);
      expect((await checkOf())?.border).toBeUndefined();
      expect((await checkOf())?.read).toEqual({ names: [] });
    });

    test("untouched, then saved: its border stays", async () => {
      const w = await world(scans);
      const runId = await startRun(w, w.fx.baseId);
      await finishRead(w, 0, Array.from({ length: 12 }, (_, i) => i));
      const matchId = (await rowOf(w, 0))._id;
      await save(w, runId);
      expect((await w.t.run((ctx) => pairCheckOf(ctx, matchId)))?.border).toHaveLength(12);
    });

    test.each([
      ["saved at once", false],
      ["saved after its sync", true],
    ])("an old run with no pick, swapped while set aside and brought back, %s", async (_name, synced) => {
      const w = await world(scans);
      const runId = await startLegacyRun(w);
      // Not yet picked, so the sync leaves it alone while it is aside.
      await aside(w, runId, true);
      await swap(w);
      expect(await rowOf(w, 0)).toMatchObject({ frontIndex: 0, setAside: true });
      const queued = checksQueued();
      await aside(w, runId, false);
      if (synced) {
        await drainScheduled(w.t);
        expect(await rowOf(w, 0)).toMatchObject({ frontIndex: 1, backIndex: 0 });
      }

      await pickCard(w, runId);
      await save(w, runId);
      expect(await attachedSides(w)).toMatchObject({ frontIndex: 1, backIndex: 0 });
      await drainScheduled(w.t);
      expect(checksQueued()).toBe(queued);
    });
  });

  describe("a pair brought back from set aside", () => {
    test("read, then swapped while aside: it waits for the sync, which takes its new sides", async () => {
      const w = await world(scans);
      const runId = await startRun(w, w.fx.baseId);
      await finishRead(w, 0);
      await aside(w, runId, true);
      await swap(w);
      expect(await rowOf(w, 0)).toMatchObject({ frontIndex: 0, backIndex: 1, checkState: "done" });

      await aside(w, runId, false);
      // Before the sync: waiting, and in no bulk save.
      const listed = (await byPair(w, runId)).get(w.pairIds[0])!;
      expect(listed).toMatchObject({ checkState: "pending" });
      expect(listed.bulkGroup).toBeUndefined();

      await drainScheduled(w.t);
      expect(await rowOf(w, 0)).toMatchObject({
        cardId: w.fx.strawberry2,
        frontIndex: 1,
        backIndex: 0,
        checkState: "pending",
        checkAttempt: 2,
      });
      await save(w, runId);
      expect(await rowOf(w, 0)).toMatchObject({ frontIndex: 1, backIndex: 0 });
    });

    test("edited to a different read while aside: one checklist matches it again", async () => {
      const w = await world(scans);
      const runId = await startRun(w, w.fx.baseId);
      await finishRead(w, 0);
      await aside(w, runId, true);
      await w.t.run(async (ctx) => {
        await ctx.db.patch(w.pairIds[0], { player: "Doc Gooden", cardNumber: "1" });
      });
      await editPhoto(w, 0, { players: ["Doc Gooden"] });
      await editPhoto(w, 1, { cardNumber: "1" });
      await drainScheduled(w.t);
      expect((await rowOf(w, 0)).cardId).toBe(w.fx.strawberry2);

      await aside(w, runId, false);
      await drainScheduled(w.t);
      expect((await rowOf(w, 0)).cardId).toBe(w.fx.gooden1);
    });

    test("a hand-picked card stays through a swap made while aside", async () => {
      const w = await world(scans);
      const runId = await startRun(w, w.fx.baseId);
      await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: w.pairIds[0], cardId: w.fx.gooden1 });
      await finishRead(w, 0);
      await aside(w, runId, true);
      await swap(w);
      await aside(w, runId, false);
      await drainScheduled(w.t);
      expect(await rowOf(w, 0)).toMatchObject({ cardId: w.fx.gooden1, byUser: true, frontIndex: 1, backIndex: 0 });
    });

    test("nothing changed: its card and read stand, and no check is queued", async () => {
      const w = await world(scans);
      const runId = await startRun(w, w.fx.baseId);
      await finishRead(w, 0);
      const before = await rowOf(w, 0);
      const queued = checksQueued();
      await aside(w, runId, true);
      await aside(w, runId, false);
      expect((await byPair(w, runId)).get(w.pairIds[0])).toMatchObject({ checkState: "done", bulkGroup: "matched" });
      await drainScheduled(w.t);
      expect(await rowOf(w, 0)).toEqual(before);
      expect(checksQueued()).toBe(queued);
    });

    test("nothing changed on a wide run: the check's answer stands, unpaid for twice", async () => {
      const w = await world(scans);
      const runId = await startWide(w);
      await verdict(w, 0, {
        band: "matched",
        versionId: w.fx.baseId,
        versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.strawberry2] }],
      });
      const before = await rowOf(w, 0);
      const queued = checksQueued();
      await aside(w, runId, true);
      await aside(w, runId, false);
      await drainScheduled(w.t);
      expect(await rowOf(w, 0)).toEqual(before);
      expect(checksQueued()).toBe(queued);
    });

    test("kept on narrowing, then edited while aside: the one checklist answers it", async () => {
      const w = await world(scans);
      const runId = await startWide(w);
      await verdict(w, 0, {
        band: "matched",
        versionId: w.fx.baseId,
        versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.gooden1] }],
      });
      await narrow(w, runId);
      await drainScheduled(w.t);
      await aside(w, runId, true);
      await editPhoto(w, 0);
      await drainScheduled(w.t);
      // Still aside: nothing is matched yet.
      expect((await rowOf(w, 0)).cardId).toBe(w.fx.gooden1);

      await aside(w, runId, false);
      await drainScheduled(w.t);
      expect((await rowOf(w, 0)).cardId).toBe(w.fx.strawberry2);
    });

    test("a check's card, edited while aside, can't be saved before the sync answers it again", async () => {
      const w = await world(scans);
      const runId = await startWide(w);
      await verdict(w, 0, {
        band: "matched",
        versionId: w.fx.baseId,
        versions: [{ versionId: w.fx.baseId, cardIds: [w.fx.gooden1] }],
      });
      await narrow(w, runId);
      await drainScheduled(w.t);
      await aside(w, runId, true);
      await editPhoto(w, 0);
      await drainScheduled(w.t);

      await aside(w, runId, false);
      await expect(save(w, runId)).rejects.toThrow(/Pick the card first/);

      await drainScheduled(w.t);
      expect((await rowOf(w, 0)).cardId).toBe(w.fx.strawberry2);
      await save(w, runId);
    });

    test("set aside before its check, then narrowed: the one checklist answers it", async () => {
      const w = await world(scans);
      const runId = await startWide(w);
      await aside(w, runId, true);
      await narrow(w, runId);
      await drainScheduled(w.t);
      expect((await rowOf(w, 0)).cardId).toBeUndefined();

      await aside(w, runId, false);
      await drainScheduled(w.t);
      expect((await rowOf(w, 0)).cardId).toBe(w.fx.strawberry2);
    });
  });
});

describe("NEO-1073 — repeat scans raise the count", () => {
  type W = Awaited<ReturnType<typeof world>>;
  type Pair = Id<"placeholderPairs">;
  const gooden = { number: "1", players: ["Doc Gooden"] };
  const strawberry = { number: "2", players: ["Darryl Strawberry"] };
  /** A run of the given scans, all matched on the Base checklist. */
  async function run(scanned: Scan[], defaults: Record<string, unknown> = {}) {
    const w = await world(scanned);
    const runId = await startRun(w, w.fx.baseId);
    if (Object.keys(defaults).length > 0) {
      await w.me.mutation(api.intakeRuns.setIntakeRunDefaults, {
        runId,
        defaults: { condition: "Near Mint", costCents: 10, ...defaults },
      });
    }
    return { w, runId, p: w.pairIds };
  }
  const listed = async (w: W, runId: Id<"intakeRuns">, pairId: Pair) => (await byPair(w, runId)).get(pairId)!;
  const save = (w: W, runId: Id<"intakeRuns">, pairIds: Pair[], quantity = pairIds.length, more: Record<string, unknown> = {}) =>
    w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: pairIds[0], pairIds, quantity, ...more });
  const split = (w: W, runId: Id<"intakeRuns">, pairIds: Pair[]) =>
    w.me.mutation(api.intakeRuns.splitIntakeTile, { runId, pairId: pairIds[0], pairIds });
  const stored = (w: W, pairId: Pair) =>
    w.t.run(async (ctx) =>
      (await ctx.db.query("intakeMatches").withIndex("by_pair", (q) => q.eq("pairId", pairId)).first())!,
    );
  const quantities = async (w: W) => (await copiesOf(w, w.fx.strawberry2)).map((c) => c.quantity);
  /** Every pair's serial read has answered: until then none is in a bulk save. */
  const readsDone = (w: W) =>
    w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("intakeMatches").collect()) {
        await ctx.db.patch(row._id, { checkState: "done" });
      }
    });
  /** As if `pairId`'s save were long ago: saves in one test can share a millisecond. */
  const savedLongAgo = async (w: W, pairId: Pair) => {
    const row = await stored(w, pairId);
    await w.t.run((ctx) => ctx.db.patch(row._id, { savedAt: 1 }));
  };
  const photoJobs = () => enqueued().mock.calls.length;
  /** No two rows ever name one line: three readers take the first that does. */
  const linesNamed = async (w: W) => {
    const named = (await w.t.run((ctx) => ctx.db.query("intakeMatches").collect()))
      .map((r) => r.savedCopyId)
      .filter((id) => id !== undefined);
    expect(new Set(named).size).toBe(named.length);
    return named.length;
  };

  test("a tile's save is one line: the lead holds it, the count and the one photo job", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, strawberry]);
    expect((await listed(w, runId, p[0])).tile).toEqual({
      pairIds: p,
      copies: 3,
      canSplit: true,
      raises: false,
      bandPairId: p[0],
    });
    const jobs = photoJobs();
    // The lead is whichever scan the screen drew: here the second.
    const saved = await w.me.mutation(api.intakeRuns.saveIntakeMatch, {
      runId,
      pairId: p[1],
      pairIds: p,
      quantity: 3,
    });
    expect(saved.alreadySaved).toBe(false);
    expect(await quantities(w)).toEqual([3]);
    expect(photoJobs()).toBe(jobs + 1);
    expect(await stored(w, p[1])).toMatchObject({ savedCopyId: saved.copyId, savedQuantity: 3, photos: "pending" });
    for (const pairId of [p[0], p[2]]) {
      const row = await stored(w, pairId);
      expect(row).toMatchObject({ savedQuantity: 0, savedAt: (await stored(w, p[1])).savedAt });
      expect(row.savedCopyId).toBeUndefined();
      expect(row.photos).toBeUndefined();
    }
    expect(await linesNamed(w)).toBe(1);
  });

  test("retrying a save adds nothing, the tile's or the raise's", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, strawberry, strawberry]);
    const first = await save(w, runId, [p[0], p[1]]);
    expect(await save(w, runId, [p[0], p[1]])).toEqual({ copyId: first.copyId, alreadySaved: true });
    // One of the other scans, as an old screen would send it.
    expect(await save(w, runId, [p[1]])).toEqual({ copyId: first.copyId, alreadySaved: true });
    const raised = await save(w, runId, [p[2], p[3]]);
    expect(raised).toEqual({ copyId: first.copyId, alreadySaved: false });
    expect(await save(w, runId, [p[2], p[3]])).toEqual({ copyId: first.copyId, alreadySaved: true });
    expect(await quantities(w)).toEqual([4]);
  });

  test("a save is refused whole when a scan was saved, set aside or re-picked since", async () => {
    const changed = async (change: (w: W, runId: Id<"intakeRuns">, p: Pair[]) => Promise<unknown>) => {
      const { w, runId, p } = await run([strawberry, strawberry]);
      await change(w, runId, p);
      const before = await quantities(w);
      await expect(save(w, runId, p)).rejects.toThrow(/shuffled/);
      expect(await quantities(w)).toEqual(before);
      expect((await stored(w, p[0])).savedAt).toBeUndefined();
    };
    await changed((w, runId, p) => save(w, runId, [p[1]]));
    await changed((w, runId, p) =>
      w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: p[1], setAside: true }),
    );
    await changed((w, runId, p) =>
      w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: p[1], cardId: w.fx.gooden1 }),
    );
    await changed((w, _runId, p) => w.t.run((ctx) => ctx.db.delete(p[1])));
  });

  test("a stale save just after \"Different Cards\" is refused, not merged", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, strawberry]);
    await split(w, runId, p);
    await expect(save(w, runId, p)).rejects.toThrow(/shuffled/);
    await expect(save(w, runId, [p[0], p[1]])).rejects.toThrow(/shuffled/);
    expect(await quantities(w)).toEqual([]);
    for (const pairId of p) expect((await stored(w, pairId)).savedAt).toBeUndefined();
    // Each scan still saves on its own.
    await save(w, runId, [p[0]]);
    expect(await quantities(w)).toEqual([1]);
  });

  test("a non-lead scan whose sides were swapped since takes them on save, and the lead keeps the line", async () => {
    const { w, runId, p } = await run([strawberry, strawberry]);
    const before = await stored(w, p[1]);
    await w.me.mutation(api.placeholderPairing.swapPairSides, {
      jobId: JOB,
      frontIndex: before.frontIndex,
      backIndex: before.backIndex,
    });

    const saved = await save(w, runId, p, 2);

    expect(await stored(w, p[1])).toMatchObject({
      frontIndex: before.backIndex,
      backIndex: before.frontIndex,
      savedQuantity: 0,
    });
    expect((await stored(w, p[1])).savedCopyId).toBeUndefined();
    expect(await stored(w, p[0])).toMatchObject({ savedCopyId: saved.copyId, savedQuantity: 2 });
    expect(await quantities(w)).toEqual([2]);
  });

  test("a save listing a non-lead scan whose pair is gone is refused and writes nothing", async () => {
    const { w, runId, p } = await run([strawberry, strawberry]);
    await w.t.run((ctx) => ctx.db.delete(p[1]));

    await expect(save(w, runId, p, 2)).rejects.toThrow("Those scans got shuffled!");

    expect(await quantities(w)).toEqual([]);
    for (const pairId of p) expect((await stored(w, pairId)).savedAt).toBeUndefined();
  });

  test("\"Different Cards\" with a set-aside scan among them is refused and marks no scan", async () => {
    const { w, runId, p } = await run([strawberry, strawberry]);
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: p[1], setAside: true });

    await expect(split(w, runId, p)).rejects.toThrow("Those scans got shuffled!");

    for (const pairId of p) expect((await stored(w, pairId)).repeatIsSecondCopy).toBeUndefined();
  });

  test("\"Different Cards\" on a scan with no card is refused and marks no scan", async () => {
    const { w, runId, p } = await run([{ number: "77", players: ["Nobody Known"] }]);

    await expect(split(w, runId, [p[0]])).rejects.toThrow("Pick the card first");

    expect((await stored(w, p[0])).repeatIsSecondCopy).toBeUndefined();
  });

  test("the scans sent are distinct, this run's, of one card, holding the lead and no more than a line takes", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, gooden]);
    const send = (pairId: Pair, pairIds: Pair[]) =>
      w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId, pairIds, quantity: 2 });
    await expect(send(p[0], [p[0], p[0]])).rejects.toThrow(/shuffled/);
    await expect(send(p[0], [p[1]])).rejects.toThrow(/shuffled/);
    await expect(send(p[0], [])).rejects.toThrow(/shuffled/);
    await expect(send(p[0], [p[0], p[2]])).rejects.toThrow(/shuffled/);
    await expect(send(p[0], Array<Pair>(INTAKE_TILE_MAX + 1).fill(p[0]))).rejects.toThrow(/more than 999/);
    // A pair of another run.
    const foreign = await w.t.run(async (ctx) => {
      const pairId = await ctx.db.insert("placeholderPairs", {
        jobId: "job-other",
        userId: ME.subject,
        frontIndex: 0,
        backIndex: 1,
        confidence: "side-only",
        mechanism: "manual",
        score: 0,
      });
      const otherRun = await ctx.db.insert("intakeRuns", {
        userId: ME.subject,
        jobId: "job-other",
        homeId: w.boxId,
        createdAt: 0,
        lastActivityAt: 0,
      });
      const row = (await ctx.db.query("intakeMatches").withIndex("by_pair", (q) => q.eq("pairId", p[1])).first())!;
      const { _id, _creationTime, ...rest } = row;
      void _id;
      void _creationTime;
      await ctx.db.insert("intakeMatches", { ...rest, runId: otherRun, pairId });
      return pairId;
    });
    await expect(send(p[0], [p[0], foreign])).rejects.toThrow(/shuffled/);
    expect(await quantities(w)).toEqual([]);
  });

  test("another collector can't save, split, pick or set aside a tile", async () => {
    const { w, runId, p } = await run([strawberry, strawberry]);
    const tile = { runId, pairId: p[0], pairIds: p };
    for (const write of [
      () => w.them.mutation(api.intakeRuns.saveIntakeMatch, { ...tile, quantity: 2 }),
      () => w.them.mutation(api.intakeRuns.splitIntakeTile, tile),
      () => w.them.mutation(api.intakeRuns.pickIntakeCard, { ...tile, cardId: w.fx.gooden1 }),
      () => w.them.mutation(api.intakeRuns.setIntakeMatchAside, { ...tile, setAside: true }),
    ]) {
      await expect(write()).rejects.toThrow(/not found/);
    }
  });

  test("a saved card scanned again raises its line, and the row that made it counts them", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, strawberry]);
    const first = await save(w, runId, [p[0]]);
    await savedLongAgo(w, p[0]);
    expect((await listed(w, runId, p[1])).tile).toEqual({
      pairIds: [p[1], p[2]],
      copies: 2,
      canSplit: true,
      raises: true,
      bandPairId: p[1],
    });
    expect((await listed(w, runId, p[1])).haveHere).toBe(1);
    const jobs = photoJobs();
    expect(await save(w, runId, [p[1], p[2]])).toEqual({ copyId: first.copyId, alreadySaved: false });
    expect(await quantities(w)).toEqual([3]);
    // No photo job for a raise, though the line's own are still pending.
    expect(photoJobs()).toBe(jobs);
    const original = await stored(w, p[0]);
    expect(original).toMatchObject({ savedQuantity: 3, savedCopyId: first.copyId, photos: "pending" });
    expect(original.savedAt).toBeGreaterThan(1);
    for (const pairId of [p[1], p[2]]) {
      const row = await stored(w, pairId);
      expect(row).toMatchObject({ savedQuantity: 0, savedAt: original.savedAt });
      expect(row.savedCopyId).toBeUndefined();
    }
    expect(await linesNamed(w)).toBe(1);
  });

  test("a lone scan of a saved card offers the split, and split it takes its own line", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, strawberry]);
    await save(w, runId, [p[0]]);
    expect((await listed(w, runId, p[1])).tile).toMatchObject({ pairIds: [p[1], p[2]] });
    await readsDone(w);
    expect((await listed(w, runId, p[1])).bulkGroup).toBe("matched");
    await split(w, runId, [p[1], p[2]]);
    for (const pairId of [p[1], p[2]]) {
      expect((await listed(w, runId, pairId)).tile).toMatchObject({ pairIds: [pairId], canSplit: false });
      expect((await listed(w, runId, pairId)).bulkGroup).toBe("matched");
    }
    // Pressed again, nothing changes.
    await split(w, runId, [p[1]]);
    await save(w, runId, [p[1]]);
    await save(w, runId, [p[2]]);
    expect(await quantities(w)).toEqual([1, 1, 1]);
    expect(await linesNamed(w)).toBe(3);
  });

  test("an unmarked scan after a split joins the first tile of that card, and raises nothing", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, strawberry]);
    await save(w, runId, [p[0]]);
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: p[2], setAside: true });
    await split(w, runId, [p[1]]);
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: p[2], setAside: false });
    expect((await listed(w, runId, p[1])).tile).toMatchObject({ pairIds: [p[1], p[2]], canSplit: true });
    await save(w, runId, [p[1], p[2]]);
    expect(await quantities(w)).toEqual([1, 2]);
  });

  test.each([
    ["moved", async (w: W, copyId: Id<"collectionCopies">) => {
      const other = await w.t.run((ctx) =>
        ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Row 2", lastUpdated: 0 }),
      );
      await w.t.run((ctx) => ctx.db.patch(copyId, { homeId: other }));
    }],
    ["deleted", async (w: W, copyId: Id<"collectionCopies">) => w.t.run((ctx) => ctx.db.delete(copyId))],
    ["re-versioned", async (w: W, copyId: Id<"collectionCopies">) =>
      w.t.run((ctx) => ctx.db.patch(copyId, { cardId: w.fx.gooden1 }))],
    ["graded", async (w: W, copyId: Id<"collectionCopies">) =>
      w.t.run((ctx) => ctx.db.patch(copyId, { grading: { grader: "PSA", grade: "10" }, condition: undefined }))],
    ["edited", async (w: W, copyId: Id<"collectionCopies">) =>
      w.t.run((ctx) => ctx.db.patch(copyId, { location: "Shelf 9" }))],
  ] as const)("a line since %s is left alone: the scan takes a new line", async (_name, change) => {
    const { w, runId, p } = await run([strawberry, strawberry]);
    const first = await save(w, runId, [p[0]]);
    await change(w, first.copyId);
    expect((await listed(w, runId, p[1])).tile).toMatchObject({ canSplit: false });
    const next = await save(w, runId, [p[1]]);
    expect(next.copyId).not.toBe(first.copyId);
    expect(await stored(w, p[1])).toMatchObject({ savedCopyId: next.copyId, savedQuantity: 1, photos: "pending" });
  });

  test("a line with photos or another row of the box still raises", async () => {
    const { w, runId, p } = await run([strawberry, strawberry]);
    const first = await save(w, runId, [p[0]]);
    await w.t.run((ctx) => ctx.db.patch(first.copyId, { hasPhotos: true, slot: 3 }));
    expect(await save(w, runId, [p[1]])).toEqual({ copyId: first.copyId, alreadySaved: false });
    expect(await w.t.run((ctx) => ctx.db.get(first.copyId))).toMatchObject({ quantity: 2, slot: 3 });
  });

  test("a raise past 999 starts a new line", async () => {
    const { w, runId, p } = await run([strawberry, strawberry]);
    await save(w, runId, [p[0]], 999);
    await save(w, runId, [p[1]]);
    expect(await quantities(w)).toEqual([999, 1]);
  });

  test("the tile prefills the line's price; the same price raises it, another takes a new line", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, strawberry, strawberry, strawberry], { minPriceCents: 100 });
    const price = (pairId: Pair, priceCents: number | null) =>
      w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId, priceCents });
    await price(p[0], 500);
    const first = await save(w, runId, [p[0]]);
    expect((await listed(w, runId, p[1])).tile).toMatchObject({ linePriceCents: 500, canSplit: true });
    // Untouched: it goes on the line at the line's price, not the run's.
    expect((await save(w, runId, [p[1]])).copyId).toBe(first.copyId);
    // The line's own price, typed: nothing of its own to keep.
    await price(p[2], 500);
    expect((await stored(w, p[2])).minPriceCents).toBeUndefined();
    // The run's Min price, typed over the line's: a different price, so it is kept.
    await price(p[2], 100);
    expect((await stored(w, p[2])).minPriceCents).toBe(100);
    // Its own price takes a new line, and the line's price is still given.
    expect((await listed(w, runId, p[2])).tile).toMatchObject({
      canSplit: true,
      pairIds: [p[2], p[3], p[4]],
      linePriceCents: 500,
    });
    await savedLongAgo(w, p[0]);
    const second = await save(w, runId, [p[2]]);
    expect(second.copyId).not.toBe(first.copyId);
    await w.t.run(async (ctx) => {
      const row = (await ctx.db.query("intakeMatches").withIndex("by_pair", (q) => q.eq("pairId", p[2])).first())!;
      await ctx.db.patch(row._id, { savedAt: 2 });
    });
    // A price sent with the save counts the same way.
    const third = await save(w, runId, [p[3]], 1, { details: { minPriceCents: 700 } });
    expect(third.copyId).not.toBe(second.copyId);
    // The newest line now.
    expect((await listed(w, runId, p[4])).tile).toMatchObject({ linePriceCents: 700 });
    expect((await copiesOf(w, w.fx.strawberry2)).map((c) => [c.quantity, c.minPriceCents])).toEqual([
      [2, 500],
      [1, 100],
      [1, 700],
    ]);
  });

  /** A $1.00 line, a $0.25 run Min price, and the card scanned again at its own $0.50. */
  async function ownOverALine() {
    const made = await run([strawberry, strawberry], { minPriceCents: 25 });
    const { w, runId, p } = made;
    const price = (priceCents: number | null) =>
      w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: p[1], priceCents });
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: p[0], priceCents: 100 });
    await save(w, runId, [p[0]]);
    await price(50);
    const tile = async () => (await listed(w, runId, p[1])).tile!;
    expect(await tile()).toMatchObject({ canSplit: false, linePriceCents: 100 });
    const lines = async () => (await copiesOf(w, w.fx.strawberry2)).map((c) => [c.quantity, c.minPriceCents]);
    return { ...made, price, tile, lines };
  }

  test("the run's price typed over its own is kept, and saves a new line at it", async () => {
    const { w, runId, p, price, tile, lines } = await ownOverALine();
    await price(25);
    expect((await stored(w, p[1])).minPriceCents).toBe(25);
    expect(await tile()).toMatchObject({ canSplit: false, linePriceCents: 100 });
    await save(w, runId, [p[1]]);
    expect(await lines()).toEqual([
      [1, 100],
      [1, 25],
    ]);
  });

  test("its own price cleared goes back to the line's, and raises it", async () => {
    const { w, runId, p, price, tile, lines } = await ownOverALine();
    await price(null);
    expect((await stored(w, p[1])).minPriceCents).toBeUndefined();
    expect(await tile()).toMatchObject({ canSplit: true, linePriceCents: 100 });
    await save(w, runId, [p[1]]);
    expect(await lines()).toEqual([[2, 100]]);
  });

  test("a tile's price is its first scan's that has one", async () => {
    const { w, runId, p } = await run([gooden, strawberry]);
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: p[1], priceCents: 300 });
    // Picked onto one card, the two tiles become one.
    await w.me.mutation(api.intakeRuns.pickIntakeCard, { runId, pairId: p[0], cardId: w.fx.strawberry2 });
    await save(w, runId, p);
    expect((await copiesOf(w, w.fx.strawberry2)).map((c) => [c.quantity, c.minPriceCents])).toEqual([[2, 300]]);
  });

  test("a serial number covers one scan: the others stay, and it saves on its own", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, strawberry]);
    // Read off the second scan: it leaves the tile.
    await w.me.mutation(api.intakeRuns.setIntakeMatchSerial, { runId, pairId: p[1], serialNumber: "3/50" });
    expect((await listed(w, runId, p[0])).tile).toMatchObject({ pairIds: [p[0], p[2]] });
    expect((await listed(w, runId, p[1])).tile).toMatchObject({ pairIds: [p[1]], canSplit: false });
    await expect(save(w, runId, p)).rejects.toThrow(/one of a kind/);
    await expect(save(w, runId, [p[0], p[2]], 2, { serialNumber: "1/50" })).rejects.toThrow(/one of a kind/);
    expect(await quantities(w)).toEqual([]);
    // Typed on the merged tile: the lead alone, one copy.
    await save(w, runId, [p[0]], 2, { serialNumber: "1/50" });
    expect(await quantities(w)).toEqual([1]);
    expect((await listed(w, runId, p[2])).tile).toMatchObject({ pairIds: [p[2]], canSplit: false });
    await save(w, runId, [p[1]]);
    await save(w, runId, [p[2]]);
    expect(await quantities(w)).toEqual([1, 1, 1]);
  });

  test("a raw 1 of 1 is a tile a scan and never raised", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, strawberry]);
    await w.t.run((ctx) => ctx.db.patch(w.fx.strawberry2, { printRun: 1 }));
    for (const pairId of p) {
      expect((await listed(w, runId, pairId)).tile).toMatchObject({ pairIds: [pairId], canSplit: false });
    }
    await save(w, runId, [p[0]]);
    expect((await listed(w, runId, p[1])).tile).toMatchObject({ canSplit: false, asksRepeat: true });
    // "Second copy".
    await split(w, runId, [p[1]]);
    await save(w, runId, [p[1]]);
    expect(await quantities(w)).toEqual([1, 1]);
  });

  test("a Fits tap takes one for the binder and the rest on a new home line; its home line is raised later", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, strawberry, strawberry, strawberry]);
    const binder = await w.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "PC", lastUpdated: 0 }),
    );
    const home = await save(w, runId, [p[0]]);
    await savedLongAgo(w, p[0]);
    const filed = await save(w, runId, [p[1], p[2]], 2, { homeId: binder });
    expect(filed.copyId).not.toBe(home.copyId);
    const row = await stored(w, p[1]);
    expect(row).toMatchObject({ savedQuantity: 1, savedRestQuantity: 1, savedHomeId: binder });
    // It never raises: the home has two lines now.
    expect((await copiesOf(w, w.fx.strawberry2)).filter((c) => c.homeId === w.boxId)).toHaveLength(2);
    expect((await stored(w, p[2])).savedCopyId).toBeUndefined();
    expect(await save(w, runId, [p[1], p[2]], 2, { homeId: binder })).toEqual({ copyId: filed.copyId, alreadySaved: true });
    // The split's home line is the newest: it is the one raised.
    expect(await save(w, runId, [p[3], p[4]])).toEqual({ copyId: row.savedRestCopyId, alreadySaved: false });
    expect(await stored(w, p[1])).toMatchObject({ savedQuantity: 1, savedRestQuantity: 3 });
    expect(await save(w, runId, [p[3], p[4]])).toEqual({ copyId: row.savedRestCopyId, alreadySaved: true });
  });

  test("a tile shows its least sure scan's band, and is in a bulk save only when every scan is", async () => {
    const { w, runId, p } = await run([strawberry, strawberry]);
    await readsDone(w);
    expect((await listed(w, runId, p[0])).bulkGroup).toBe("matched");
    const row = await stored(w, p[1]);
    await w.t.run((ctx) => ctx.db.patch(row._id, { band: "check" }));
    const lead = await listed(w, runId, p[0]);
    expect(lead.tile!.bandPairId).toBe(p[1]);
    expect(lead.bulkGroup).toBeUndefined();
    expect((await listed(w, runId, p[1])).bulkGroup).toBeUndefined();
  });

  test("pick, matcher again and set aside act on every scan of the tile", async () => {
    const { w, runId, p } = await run([strawberry, strawberry]);
    const tile = { runId, pairId: p[0], pairIds: p };
    await split(w, runId, [p[0]]);
    await w.me.mutation(api.intakeRuns.pickIntakeCard, { ...tile, cardId: w.fx.gooden1 });
    for (const pairId of p) {
      const row = await stored(w, pairId);
      expect(row).toMatchObject({ cardId: w.fx.gooden1, byUser: true });
      // A new card drops the mark: it was about the old one.
      expect(row.repeatIsSecondCopy).toBeUndefined();
    }
    await w.me.mutation(api.intakeRuns.pickIntakeCard, { ...tile, cardId: null });
    await drainScheduled(w.t);
    for (const pairId of p) expect(await stored(w, pairId)).toMatchObject({ cardId: w.fx.strawberry2 });
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { ...tile, setAside: true });
    for (const pairId of p) expect((await stored(w, pairId)).setAside).toBe(true);
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { ...tile, setAside: false });
    expect((await listed(w, runId, p[0])).tile).toMatchObject({ pairIds: p });
  });

  test("rows answered before this shipped merge, and the old flag is neither read nor listed", async () => {
    const { w, runId, p } = await run([strawberry, strawberry, strawberry]);
    await w.t.run(async (ctx) => {
      const rows = await ctx.db.query("intakeMatches").collect();
      const of = (i: number) => rows.find((r) => r.pairId === p[i])!;
      // One answered "second copy", one never answered.
      await ctx.db.patch(of(1)._id, { repeatOfPairId: p[0], repeatIsSecondCopy: true });
      await ctx.db.patch(of(2)._id, { repeatOfPairId: p[0] });
    });
    const lead = await listed(w, runId, p[0]);
    expect(lead.tile).toMatchObject({ pairIds: p, copies: 3, canSplit: true });
    expect(lead).not.toHaveProperty("repeatOfPairId");
    await save(w, runId, p);
    expect(await quantities(w)).toEqual([3]);
  });

  test("a tile is on the lead row of the ids-only list too", async () => {
    const { w, runId, p } = await run([strawberry, strawberry]);
    await save(w, runId, [p[0]]);
    const rows = await w.me.query(api.intakeRuns.listIntakeMatchRows, { runId });
    expect(rows.find((r) => r.pairId === p[1])!.tile).toEqual({
      pairIds: [p[1]],
      copies: 1,
      canSplit: true,
      raises: true,
      bandPairId: p[1],
    });
    expect(rows.find((r) => r.pairId === p[0])!.tile).toBeUndefined();
  });
});

describe("NEO-1073 — the repeats still asked about, and the line's price", () => {
  type W = Awaited<ReturnType<typeof world>>;
  type Pair = Id<"placeholderPairs">;
  const strawberry = { number: "2", players: ["Darryl Strawberry"] };
  async function run(scans: number, defaults: Record<string, unknown> = {}) {
    const w = await world(Array<Scan>(scans).fill(strawberry));
    const runId = await startRun(w, w.fx.baseId);
    if (Object.keys(defaults).length > 0) {
      await w.me.mutation(api.intakeRuns.setIntakeRunDefaults, {
        runId,
        defaults: { condition: "Near Mint", costCents: 10, ...defaults },
      });
    }
    // Every pair's serial read has answered, so a bulk save could take it.
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("intakeMatches").collect()) {
        await ctx.db.patch(row._id, { checkState: "done" });
      }
    });
    return { w, runId, p: w.pairIds };
  }
  const listed = async (w: W, runId: Id<"intakeRuns">, pairId: Pair) => (await byPair(w, runId)).get(pairId)!;
  const save = (w: W, runId: Id<"intakeRuns">, pairIds: Pair[], quantity = pairIds.length, more: Record<string, unknown> = {}) =>
    w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId: pairIds[0], pairIds, quantity, ...more });
  const serial = (w: W, runId: Id<"intakeRuns">, pairId: Pair, serialNumber: string) =>
    w.me.mutation(api.intakeRuns.setIntakeMatchSerial, { runId, pairId, serialNumber });
  const oneOfOne = (w: W) => w.t.run((ctx) => ctx.db.patch(w.fx.strawberry2, { printRun: 1 }));
  const asked = async (w: W, runId: Id<"intakeRuns">, pairId: Pair) => (await listed(w, runId, pairId)).tile!.asksRepeat ?? false;
  const quantities = async (w: W) => (await copiesOf(w, w.fx.strawberry2)).map((c) => c.quantity);
  const binderOf = (w: W) =>
    w.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "PC", lastUpdated: 0 }),
    );
  const UNANSWERED = /already in this run\. Say whether it's a second copy first/;

  test("a serial an earlier open scan has too is asked about, held from a bulk save and refused", async () => {
    const { w, runId, p } = await run(3);
    await serial(w, runId, p[0], "3/50");
    await serial(w, runId, p[1], " 3/50 ");
    await serial(w, runId, p[2], "4/50");
    expect(await asked(w, runId, p[0])).toBe(false);
    expect(await asked(w, runId, p[1])).toBe(true);
    // Another number is another copy: no question.
    expect(await asked(w, runId, p[2])).toBe(false);
    const held = await listed(w, runId, p[1]);
    expect(held.tile).toMatchObject({ pairIds: [p[1]], canSplit: false, raises: false });
    expect(held.bulkGroup).toBeUndefined();
    expect((await listed(w, runId, p[2])).bulkGroup).toBe("matched");
    await expect(save(w, runId, [p[1]])).rejects.toThrow(UNANSWERED);
    expect(await quantities(w)).toEqual([]);
  });

  test("a serial an earlier SAVED scan has is asked about, and \"Second copy\" answers it", async () => {
    const { w, runId, p } = await run(2);
    await serial(w, runId, p[0], "3/50");
    await save(w, runId, [p[0]]);
    await serial(w, runId, p[1], "3/50");
    expect(await asked(w, runId, p[1])).toBe(true);
    await w.me.mutation(api.intakeRuns.splitIntakeTile, { runId, pairId: p[1] });
    expect(await asked(w, runId, p[1])).toBe(false);
    expect((await listed(w, runId, p[1])).bulkGroup).toBe("matched");
    await save(w, runId, [p[1]]);
    expect(await quantities(w)).toEqual([1, 1]);
  });

  test("a serial typed with the save that equals an earlier one is refused, and nothing is written", async () => {
    const { w, runId, p } = await run(3);
    await serial(w, runId, p[0], "3/50");
    await save(w, runId, [p[0]]);
    // Typed on the merged tile: it goes alone, and is caught.
    await expect(save(w, runId, [p[1]], 1, { serialNumber: "3/50" })).rejects.toThrow(UNANSWERED);
    expect(await quantities(w)).toEqual([1]);
    await save(w, runId, [p[1]], 1, { serialNumber: "5/50" });
    expect(await quantities(w)).toEqual([1, 1]);
  });

  test("a repeat scan of a raw 1 of 1 is asked about; brought back it asks again", async () => {
    const { w, runId, p } = await run(2);
    await oneOfOne(w);
    expect(await asked(w, runId, p[0])).toBe(false);
    expect(await asked(w, runId, p[1])).toBe(true);
    expect((await listed(w, runId, p[1])).bulkGroup).toBeUndefined();
    await expect(save(w, runId, [p[1]])).rejects.toThrow(UNANSWERED);
    await save(w, runId, [p[0]]);
    expect(await asked(w, runId, p[1])).toBe(true);
    await w.me.mutation(api.intakeRuns.splitIntakeTile, { runId, pairId: p[1] });
    expect(await asked(w, runId, p[1])).toBe(false);
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: p[1], setAside: true });
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: p[1], setAside: false });
    expect(await asked(w, runId, p[1])).toBe(true);
  });

  test("a set-aside scan is not in the run, so nothing repeats it", async () => {
    const { w, runId, p } = await run(2);
    await oneOfOne(w);
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: p[0], setAside: true });
    expect(await asked(w, runId, p[1])).toBe(false);
    await save(w, runId, [p[1]]);
    expect(await quantities(w)).toEqual([1]);
  });

  test("a graded 1 of 1 is not a raw one", async () => {
    const { w, runId, p } = await run(2, { grading: { grader: "PSA", grade: "10" } });
    await oneOfOne(w);
    expect((await listed(w, runId, p[0])).tile).toMatchObject({ pairIds: p });
    expect(await asked(w, runId, p[0])).toBe(false);
  });

  /** A $3.00 line saved from the first scan, the run's Min price $0.25. */
  async function aLine(scans: number) {
    const made = await run(scans, { minPriceCents: 25 });
    const { w, runId, p } = made;
    await w.me.mutation(api.intakeRuns.setIntakeMatchPrice, { runId, pairId: p[0], priceCents: 300 });
    const first = await save(w, runId, [p[0]]);
    const lines = async () =>
      (await copiesOf(w, w.fx.strawberry2)).map((c) => [c.homeId === w.boxId ? "box" : "binder", c.quantity, c.minPriceCents]);
    return { ...made, first, lines };
  }

  test("a Fits save of several prices the home's copies at the line price the tile showed", async () => {
    const { w, runId, p, lines } = await aLine(3);
    expect((await listed(w, runId, p[1])).tile).toMatchObject({ linePriceCents: 300 });
    await save(w, runId, [p[1], p[2]], 2, { homeId: await binderOf(w) });
    expect(await lines()).toEqual([
      ["box", 1, 300],
      ["binder", 1, undefined],
      ["box", 1, 300],
    ]);
  });

  test("a Fits save with a price of the card's own keeps it", async () => {
    const { w, runId, p, lines } = await aLine(3);
    await save(w, runId, [p[1], p[2]], 2, { homeId: await binderOf(w), details: { minPriceCents: 700 } });
    expect((await lines())[2]).toEqual(["box", 1, 700]);
  });

  test("a raise that would pass 999 starts a new line at the price shown, and the tile offers no split", async () => {
    const { w, runId, p, first, lines } = await aLine(3);
    await w.t.run((ctx) => ctx.db.patch(first.copyId, { quantity: 999 }));
    const tile = (await listed(w, runId, p[1])).tile!;
    expect(tile).toMatchObject({ pairIds: [p[1], p[2]], canSplit: true, raises: false });
    expect(tile.linePriceCents).toBeUndefined();
    const next = await save(w, runId, [p[1], p[2]]);
    expect(next.copyId).not.toBe(first.copyId);
    expect(await lines()).toEqual([
      ["box", 999, 300],
      ["box", 2, 25],
    ]);
  });

  test("a lone scan of a full line is no split, and a typed count that overfills takes the shown price", async () => {
    const { w, runId, p, first, lines } = await aLine(3);
    await w.t.run((ctx) => ctx.db.patch(first.copyId, { quantity: 999 }));
    await w.me.mutation(api.intakeRuns.setIntakeMatchAside, { runId, pairId: p[2], setAside: true });
    expect((await listed(w, runId, p[1])).tile).toMatchObject({ canSplit: false, raises: false });
    await w.t.run((ctx) => ctx.db.patch(first.copyId, { quantity: 990 }));
    expect((await listed(w, runId, p[1])).tile).toMatchObject({ raises: true, linePriceCents: 300 });
    await save(w, runId, [p[1]], 20);
    expect(await lines()).toEqual([
      ["box", 990, 300],
      ["box", 20, 300],
    ]);
  });

  test("a numbered tile reads no saved line", async () => {
    const get = vi.fn();
    const row = { cardId: "card" } as never;
    await expect(
      intakeRaiseTarget(
        { db: { get } } as never,
        {} as never,
        {
          home: { kind: "box" } as never,
          defaultCondition: undefined as never,
          members: [row],
          cardRows: [{ cardId: "card", savedAt: 1, savedCopyId: "copy" } as never],
          adding: 1,
          serialNumber: "3/50",
        },
      ),
    ).resolves.toBeNull();
    expect(get).not.toHaveBeenCalled();
  });
});

/** A seller NB lists on BSC for, so a price read is queued; with no sign-in saved, nothing reads it. */
async function listOnBsc(w: Awaited<ReturnType<typeof world>>) {
  await w.t.run((ctx) =>
    ctx.db.insert("marketplaceListingStates", {
      ownerId: ME.subject,
      platform: "bsc",
      listingStartedAt: 1,
      lastUpdated: 1,
    }),
  );
}

const priceQueue = (w: Awaited<ReturnType<typeof world>>) =>
  w.t.run(async (ctx) =>
    (await ctx.db.query("priceGuideChecklists").collect()).map((r) => [r.checklistId, r.conditionKey]),
  );

describe("NEO-1098 — an Add Cards run queues a price read", () => {
  test("starting a run in one checklist queues that checklist, under the run's condition", async () => {
    const w = await world([{ number: "2", players: ["Darryl Strawberry"] }]);
    await listOnBsc(w);
    await startRun(w, w.fx.baseId);
    expect(await priceQueue(w)).toEqual([[w.fx.baseId, "near_mint"]]);
  });

  test("a graded run reads nothing, at the start or as its cards match", async () => {
    const w = await world([{ number: "2", players: ["Darryl Strawberry"] }]);
    await listOnBsc(w);
    const runId = await w.me.mutation(api.intakeRuns.createIntakeRun, {
      jobId: JOB,
      homeId: w.boxId,
      variantId: w.fx.baseId,
      defaults: { grading: { grader: "PSA", grade: "10" } },
    });
    await drainScheduled(w.t);
    await w.t.mutation(internal.intakeRuns.syncIntakeMatches, { runId });
    await drainScheduled(w.t);
    expect(await priceQueue(w)).toEqual([]);
  });

  const setDefaults = async (
    w: Awaited<ReturnType<typeof world>>,
    runId: Id<"intakeRuns">,
    defaults: Doc<"intakeRuns">["defaults"] & object,
  ) => {
    await w.me.mutation(api.intakeRuns.setIntakeRunDefaults, { runId, defaults });
    await drainScheduled(w.t);
  };

  test("a changed condition queues the run's checklist in it; a change to anything else queues nothing", async () => {
    const w = await world([{ number: "2", players: ["Darryl Strawberry"] }]);
    await listOnBsc(w);
    const runId = await startRun(w, w.fx.baseId);
    await drainScheduled(w.t);
    await setDefaults(w, runId, { condition: "Near Mint", notes: "from the shoebox", costCents: 5 });
    expect(await priceQueue(w)).toEqual([[w.fx.baseId, "near_mint"]]);
    await setDefaults(w, runId, { condition: "Poor" });
    expect(await priceQueue(w)).toEqual([
      [w.fx.baseId, "near_mint"],
      [w.fx.baseId, "poor"],
    ]);
  });

  test("graded to raw queues a read; raw to graded queues nothing", async () => {
    const w = await world([{ number: "2", players: ["Darryl Strawberry"] }]);
    await listOnBsc(w);
    const runId = await startRun(w, w.fx.baseId);
    await drainScheduled(w.t);
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("priceGuideChecklists").collect()) await ctx.db.delete(row._id);
    });
    await setDefaults(w, runId, { condition: "Near Mint", grading: { grader: "PSA", grade: "10" } });
    expect(await priceQueue(w)).toEqual([]);
    await setDefaults(w, runId, { condition: "Near Mint" });
    expect(await priceQueue(w)).toEqual([[w.fx.baseId, "near_mint"]]);
  });

  test.each([
    ["tried but never read since the run started", "triedAt", true],
    ["read since the run started", "readAt", false],
  ] as const)("a condition %s: queued again on a change to it = %s", async (_name, stamp, queued) => {
    const w = await world([{ number: "2", players: ["Darryl Strawberry"] }]);
    await listOnBsc(w);
    const runId = await startRun(w, w.fx.baseId);
    await drainScheduled(w.t);
    const rowId = await w.t.run(async (ctx) => {
      await ctx.db.patch(runId, { createdAt: Date.now() - 60 * 60 * 1000 });
      return ctx.db.insert("priceGuideChecklists", {
        ownerId: ME.subject,
        source: "bsc",
        checklistId: w.fx.baseId,
        conditionKey: "poor",
        [stamp]: Date.now() - 10 * 60 * 1000,
      });
    });
    await setDefaults(w, runId, { condition: "Poor" });
    expect((await w.t.run((ctx) => ctx.db.get(rowId)))?.queuedAt !== undefined).toBe(queued);
  });

  test("with no listing sign-in there is nothing queued, and the run starts as ever", async () => {
    const w = await world([{ number: "2", players: ["Darryl Strawberry"] }]);
    const runId = await startRun(w, w.fx.baseId);
    expect((await byPair(w, runId)).size).toBe(1);
    expect(await priceQueue(w)).toEqual([]);
  });
});

describe("NEO-1102 — the stickers a run has printed", () => {
  type W = Awaited<ReturnType<typeof world>>;
  const strawberry = { number: "2", players: ["Darryl Strawberry"] };
  async function run(scans: number) {
    const w = await world(Array.from({ length: scans }, () => strawberry));
    const runId = await startRun(w, w.fx.baseId);
    return { w, runId, p: w.pairIds };
  }
  const save = (w: W, runId: Id<"intakeRuns">, pairId: Id<"placeholderPairs">, quantity: number, extra = {}) =>
    w.me.mutation(api.intakeRuns.saveIntakeMatch, { runId, pairId, quantity, ...extra });
  const record = (w: W, runId: Id<"intakeRuns">, copyId: Id<"collectionCopies">, printed: number) =>
    w.me.mutation(api.intakeRuns.recordIntakeStickerPrint, { runId, lines: [{ copyId, printed }] });
  const tile = async (w: W, _runId: Id<"intakeRuns">, pairId: Id<"placeholderPairs">) =>
    await w.t.run(async (ctx) => (await ctx.db.query("intakeMatches").collect()).find((row) => row.pairId === pairId)!);
  const left = (w: W, runId: Id<"intakeRuns">) => w.me.query(api.intakeRuns.listIntakeStickersToPrint, { runId });
  const price = (w: W, copyId: Id<"collectionCopies">, minPriceCents: number | undefined) =>
    w.t.run((ctx) => ctx.db.patch(copyId, { minPriceCents }));
  const newBinder = (w: W) =>
    w.t.run((ctx) => ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "PC", lastUpdated: 0 }));
  // Over the 90 cent minimum, so a line saved with it is one that can print.
  const PRICED = { details: { minPriceCents: 500 } };

  afterEach(async () => {
    for (const t of harnesses) await cancelScheduled(t as never);
    vi.useRealTimers();
  });

  test("a saved line starts unprinted, and leaves the list once its copies are recorded", async () => {
    const { w, runId, p } = await run(1);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 3, PRICED);
    expect((await tile(w, runId, p[0])).savedPrintedQuantity).toBeUndefined();
    expect(await left(w, runId)).toEqual({ anyPrinted: false, lines: [{ copyId, unprinted: 3, saved: 3 }] });
    await record(w, runId, copyId, 1);
    expect(await left(w, runId)).toEqual({ anyPrinted: true, lines: [{ copyId, unprinted: 2, saved: 3 }] });
    await record(w, runId, copyId, 3);
    expect((await tile(w, runId, p[0])).savedPrintedQuantity).toBe(3);
    expect(await left(w, runId)).toEqual({ anyPrinted: true, lines: [] });
  });

  test("a copy under the minimum is not new until it is repriced to the minimum or over", async () => {
    const { w, runId, p } = await run(1);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    // The fixture's common price is 25 cents, under the 90 cent default.
    const { copyId } = await save(w, runId, p[0], 1);
    expect(await left(w, runId)).toEqual({ anyPrinted: false, lines: [] });
    await w.t.run((ctx) =>
      ctx.db.insert("publicProfiles", { userId: ME.subject, username: "slugger", createdAt: 0, updatedAt: 0 } as never),
    );
    const refusal = async () =>
      (await w.me.mutation(api.saleStickers.mint, { copyIds: [copyId], applyMinimum: true })).stickers[0];
    expect(await refusal()).toMatchObject({ refusal: "under_minimum" });
    await price(w, copyId, 89);
    expect((await left(w, runId)).lines).toEqual([]);
    await price(w, copyId, 90);
    expect((await left(w, runId)).lines).toEqual([{ copyId, unprinted: 1, saved: 1 }]);
    expect(await refusal()).toMatchObject({ token: expect.any(String) });
  });

  test("the minimum is the seller's own, and a card's other box line can lift a copy over it", async () => {
    const { w, runId, p } = await run(1);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 1, PRICED);
    await w.t.run((ctx) => ctx.db.insert("userProfiles", { userId: ME.subject, minStickerPriceCents: 1000 } as never));
    expect((await left(w, runId)).lines).toEqual([]);
    // Another line of the same card, in another box: the sticker prices at the higher of the two.
    await w.t.run(async (ctx) => {
      const { _id, _creationTime, ...copy } = (await ctx.db.get(copyId))!;
      const box = await ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Table", lastUpdated: 0 });
      await ctx.db.insert("collectionCopies", { ...copy, homeId: box, minPriceCents: 1500 });
    });
    expect((await left(w, runId)).lines).toEqual([{ copyId, unprinted: 1, saved: 1 }]);
  });

  test("a mix lists only the lines that can be new, and a line with no price still counts", async () => {
    const { w, runId, p } = await run(3);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    // A serial number keeps each of these on a line of its own.
    const dear = await save(w, runId, p[0], 1, { serialNumber: "1/99", details: { minPriceCents: 500 } });
    const cheap = await save(w, runId, p[1], 1, { serialNumber: "2/99" });
    expect(cheap.copyId).not.toBe(dear.copyId);
    // Raw copies of one card share a sticker, so the cheap one is lifted by the dear one.
    expect((await left(w, runId)).lines.map((l) => l.copyId)).toEqual([dear.copyId, cheap.copyId]);
    await price(w, dear.copyId, 50);
    expect((await left(w, runId)).lines).toEqual([]);
    // A slab is its own sticker: its own price alone decides it.
    await w.t.run((ctx) => ctx.db.patch(cheap.copyId, { grading: { grader: "PSA", grade: "10", cert: "123" }, minPriceCents: 500 }));
    expect((await left(w, runId)).lines).toEqual([{ copyId: cheap.copyId, unprinted: 1, saved: 1 }]);
    // No price anywhere is the print's to say, so the line is still listed.
    await price(w, dear.copyId, undefined);
    await w.t.run(async (ctx) => {
      for (const row of await ctx.db.query("variantCommonPrices").collect()) await ctx.db.delete(row._id);
    });
    expect((await left(w, runId)).lines.map((l) => l.copyId)).toEqual([dear.copyId, cheap.copyId]);
  });

  test("a Fits save's binder line is never new; a split save's other line still is", async () => {
    const { w, runId, p } = await run(1);
    const binder = await newBinder(w);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    await save(w, runId, p[0], 3, { homeId: binder, ...PRICED });
    const restId = (await tile(w, runId, p[0])).savedRestCopyId!;
    await price(w, restId, 500);
    expect(await left(w, runId)).toEqual({ anyPrinted: false, lines: [{ copyId: restId, unprinted: 2, saved: 2 }] });
  });

  test("a whole Fits save into a binder leaves nothing to print", async () => {
    const { w, runId, p } = await run(1);
    const binder = await newBinder(w);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    await save(w, runId, p[0], 1, { homeId: binder, ...PRICED });
    expect(await left(w, runId)).toEqual({ anyPrinted: false, lines: [] });
  });

  const move = (w: W, copyId: Id<"collectionCopies">, toHomeId: Id<"collectionContainers">) =>
    w.me.mutation(api.collection.moveCopy, { copyId, toHomeId });

  test("a line moved to a binder after saving is not new, and is again once it is back in a box", async () => {
    const { w, runId, p } = await run(1);
    const binder = await newBinder(w);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 2, PRICED);
    const box = (await w.t.run((ctx) => ctx.db.get(runId)))!.homeId;
    const inBinder = await move(w, copyId, binder);
    // The same line, now in the binder.
    expect(inBinder.copyId).toBe(copyId);
    expect(await left(w, runId)).toEqual({ anyPrinted: false, lines: [] });
    await w.me.mutation(api.collection.moveCopy, { copyId, toHomeId: box, minPriceCents: 500 });
    expect((await left(w, runId)).lines).toEqual([{ copyId, unprinted: 2, saved: 2 }]);
  });

  test("a Fits copy moved into a box is new", async () => {
    const { w, runId, p } = await run(1);
    const binder = await newBinder(w);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 1, { homeId: binder, ...PRICED });
    const otherBox = await w.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Table", lastUpdated: 0 }),
    );
    expect((await left(w, runId)).lines).toEqual([]);
    await w.me.mutation(api.collection.moveCopy, { copyId, toHomeId: otherBox, minPriceCents: 500 });
    expect((await left(w, runId)).lines).toEqual([{ copyId, unprinted: 1, saved: 1 }]);
  });

  test("a split save's two lines are each judged by where they are now", async () => {
    const { w, runId, p } = await run(1);
    const binder = await newBinder(w);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 3, { homeId: binder, ...PRICED });
    const restId = (await tile(w, runId, p[0])).savedRestCopyId!;
    await price(w, restId, 500);
    const box = (await w.t.run((ctx) => ctx.db.get(runId)))!.homeId;
    // They swap places: the Fits copy into the box, the box line into the binder.
    await w.t.run(async (ctx) => {
      await ctx.db.patch(copyId, { homeId: box, minPriceCents: 500 });
      await ctx.db.patch(restId, { homeId: binder });
    });
    expect((await left(w, runId)).lines).toEqual([{ copyId, unprinted: 1, saved: 1 }]);
  });

  test("a line that is gone is not new", async () => {
    const { w, runId, p } = await run(1);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 1, PRICED);
    await w.me.mutation(api.collection.removeCopy, { copyId });
    expect(await left(w, runId)).toEqual({ anyPrinted: false, lines: [] });
  });

  test("a slab with no cert in a box is still listed, and not from a binder", async () => {
    const { w, runId, p } = await run(1);
    const binder = await newBinder(w);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 1, PRICED);
    await w.t.run((ctx) => ctx.db.patch(copyId, { grading: { grader: "PSA", grade: "10" } }));
    expect((await left(w, runId)).lines.map((l) => l.copyId)).toEqual([copyId]);
    await w.t.run((ctx) => ctx.db.patch(copyId, { homeId: binder }));
    expect((await left(w, runId)).lines).toEqual([]);
  });

  test("a binder run, another collector and nobody get nothing", async () => {
    const { w, runId, p } = await run(1);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 1, PRICED);
    const none = { anyPrinted: false, lines: [] };
    expect(await w.them.query(api.intakeRuns.listIntakeStickersToPrint, { runId })).toEqual(none);
    expect(await w.t.query(api.intakeRuns.listIntakeStickersToPrint, { runId })).toEqual(none);
    expect((await left(w, runId)).lines.map((l) => l.copyId)).toEqual([copyId]);
    const binder = await newBinder(w);
    await w.t.run((ctx) => ctx.db.patch(runId, { homeId: binder }));
    expect(await left(w, runId)).toEqual(none);
  });

  test("200 unprinted cards at the minimum or over are answered from a few hundred documents", async () => {
    const { w, runId, p } = await run(1);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 1, PRICED);
    await w.t.run(async (ctx) => {
      const { _id: _m, _creationTime: _mt, ...row } = (await ctx.db.query("intakeMatches").first())!;
      const { _id: _c, _creationTime: _ct, ...copy } = (await ctx.db.get(copyId))!;
      const { _id: _d, _creationTime: _dt, ...card } = (await ctx.db.get(row.cardId!))!;
      for (let i = 0; i < 199; i++) {
        const cardId = await ctx.db.insert("cardChecklist", card);
        const savedCopyId = await ctx.db.insert("collectionCopies", { ...copy, cardId });
        await ctx.db.insert("intakeMatches", { ...row, cardId, savedCopyId });
      }
    });
    const reads = () =>
      w.t.run(async (ctx) => {
        const doc = (await ctx.db.get(runId))!;
        const before = (await ctx.meta.getTransactionMetrics()).documentsRead.used;
        const { lines } = await stickersStillToPrint(ctx, doc);
        const used = (await ctx.meta.getTransactionMetrics()).documentsRead.used - before;
        return { lines: lines.length, used };
      });
    const priced = await reads();
    expect(priced.lines).toBe(200);
    expect(priced.used).toBeLessThan(450);
    // Every one under the minimum: each card's lines are read too.
    await w.t.run(async (ctx) => {
      for (const c of await ctx.db.query("collectionCopies").collect()) await ctx.db.patch(c._id, { minPriceCents: 10 });
    });
    const under = await reads();
    expect(under.lines).toBe(0);
    expect(under.used).toBeLessThan(650);
  }, 60_000);

  test("the count only goes up, a repeat changes nothing, and never passes the copies saved", async () => {
    const { w, runId, p } = await run(1);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 3);
    await record(w, runId, copyId, 2);
    await record(w, runId, copyId, 2);
    expect((await tile(w, runId, p[0])).savedPrintedQuantity).toBe(2);
    await record(w, runId, copyId, 1);
    expect((await tile(w, runId, p[0])).savedPrintedQuantity).toBe(2);
    await record(w, runId, copyId, 99);
    expect((await tile(w, runId, p[0])).savedPrintedQuantity).toBe(3);
  });

  test("a repeat scan raising the line leaves only the new copy to print", async () => {
    const { w, runId, p } = await run(2);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 1);
    await record(w, runId, copyId, 1);
    expect((await save(w, runId, p[1], 1)).copyId).toBe(copyId);
    expect(await tile(w, runId, p[0])).toMatchObject({ savedQuantity: 2, savedPrintedQuantity: 1 });
    // What printed before the raise arriving again takes nothing off.
    await record(w, runId, copyId, 1);
    expect(await tile(w, runId, p[0])).toMatchObject({ savedQuantity: 2, savedPrintedQuantity: 1 });
  });

  test("a split save's two lines each keep their own count", async () => {
    const { w, runId, p } = await run(1);
    const binder = await w.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "PC", lastUpdated: 0 }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 3, { homeId: binder });
    const restId = (await tile(w, runId, p[0])).savedRestCopyId!;
    await record(w, runId, restId, 2);
    const half = await tile(w, runId, p[0]);
    expect(half.savedRestPrintedQuantity).toBe(2);
    expect(half.savedPrintedQuantity).toBeUndefined();
    await w.me.mutation(api.intakeRuns.recordIntakeStickerPrint, {
      runId,
      lines: [
        { copyId, printed: 5 },
        { copyId: restId, printed: 9 },
      ],
    });
    expect(await tile(w, runId, p[0])).toMatchObject({ savedPrintedQuantity: 1, savedRestPrintedQuantity: 2 });
  });

  test("another collector, or nobody, records nothing", async () => {
    const { w, runId, p } = await run(1);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 1);
    const args = { runId, lines: [{ copyId, printed: 1 }] };
    await expect(w.them.mutation(api.intakeRuns.recordIntakeStickerPrint, args)).rejects.toThrow(/Intake run not found/);
    await expect(w.t.mutation(api.intakeRuns.recordIntakeStickerPrint, args)).rejects.toThrow(/Not authenticated/);
    expect((await tile(w, runId, p[0])).savedPrintedQuantity).toBeUndefined();
  });

  test("the screen records in batches the mutation takes, and exactly that many lines are accepted", async () => {
    expect(MINT_AT_A_TIME).toBe(INTAKE_STICKER_LINES_MAX);
    const { w, runId, p } = await run(1);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 1);
    await w.me.mutation(api.intakeRuns.recordIntakeStickerPrint, {
      runId,
      lines: Array.from({ length: INTAKE_STICKER_LINES_MAX }, () => ({ copyId, printed: 1 })),
    });
    expect((await tile(w, runId, p[0])).savedPrintedQuantity).toBe(1);
  });

  test("a split save's rest line is left unchanged by another run's record", async () => {
    const { w, runId, p } = await run(1);
    const binder = await w.t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: "PC", lastUpdated: 0 }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    await save(w, runId, p[0], 3, { homeId: binder });
    const restId = (await tile(w, runId, p[0])).savedRestCopyId!;
    const otherRunId = await w.t.run((ctx) =>
      ctx.db.insert("intakeRuns", { userId: ME.subject, jobId: "job-other", homeId: w.boxId, createdAt: 0, lastActivityAt: 0 }),
    );
    await record(w, otherRunId, restId, 2);
    expect((await tile(w, runId, p[0])).savedRestPrintedQuantity).toBeUndefined();
  });

  test("a line of another run is passed over; a bad count or too many lines is refused", async () => {
    const { w, runId, p } = await run(1);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { copyId } = await save(w, runId, p[0], 2);
    const otherRunId = await w.t.run((ctx) =>
      ctx.db.insert("intakeRuns", { userId: ME.subject, jobId: "job-other", homeId: w.boxId, createdAt: 0, lastActivityAt: 0 }),
    );
    await record(w, otherRunId, copyId, 2);
    expect((await tile(w, runId, p[0])).savedPrintedQuantity).toBeUndefined();
    for (const printed of [-1, 1.5, Number.NaN]) {
      await expect(record(w, runId, copyId, printed)).rejects.toThrow(/whole number/);
    }
    await expect(
      w.me.mutation(api.intakeRuns.recordIntakeStickerPrint, {
        runId,
        lines: Array.from({ length: INTAKE_STICKER_LINES_MAX + 1 }, () => ({ copyId, printed: 1 })),
      }),
    ).rejects.toThrow(/at most 200/);
    expect((await tile(w, runId, p[0])).savedPrintedQuantity).toBeUndefined();
  });
});
