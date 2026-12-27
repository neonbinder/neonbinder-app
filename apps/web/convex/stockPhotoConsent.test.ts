/**
 * NEO-976 — `convex/stockPhotoConsent.ts`: the collector's answer, the Add
 * Cards question and its catch-up, turning sharing off, the operator's setter,
 * and who may call what.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { DROP_SHARES_PER_BATCH } from "./stockPhotoConsent";
import {
  ME,
  THEM,
  consent,
  landScan,
  offers,
  run,
  savedPair,
  sharingWorld,
  startRun,
  stockRow,
  stockRows,
  type World,
} from "./stockPhotoSharing.test-helpers";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const get = (w: World) => w.me.query(api.stockPhotoConsent.get, {});

describe("the answer", () => {
  test("never asked, then yes, then no; the rest of the profile stays", async () => {
    const w = await sharingWorld();
    await w.me.mutation(api.userProfile.setMinStickerPrice, { cents: 120 });
    expect(await get(w)).toBe("unasked");
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: true });
    expect(await get(w)).toBe("yes");
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: false });
    expect(await get(w)).toBe("no");
    expect(await w.me.query(api.userProfile.getMinStickerPrice, {})).toBe(120);
  });

  test("makes the profile row when there is none, one per collector", async () => {
    const w = await sharingWorld();
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: true });
    expect(await w.them.query(api.stockPhotoConsent.get, {})).toBe("unasked");
    expect(await w.t.run((ctx) => ctx.db.query("userProfiles").collect())).toHaveLength(1);
  });

  test("signed out reads nothing and writes nothing", async () => {
    const w = await sharingWorld();
    const runId = await startRun(w);
    expect(await w.t.query(api.stockPhotoConsent.get, {})).toBeNull();
    expect(await w.t.query(api.stockPhotoConsent.askForRun, { runId })).toBe(false);
    await expect(w.t.mutation(api.stockPhotoConsent.set, { allowed: true })).rejects.toThrow(/Not authenticated/);
    expect(await w.t.run((ctx) => ctx.db.query("userProfiles").collect())).toEqual([]);
  });

  test("another collector's run is refused, and nothing is written", async () => {
    const w = await sharingWorld();
    const runId = await startRun(w);
    await savedPair(w, runId, w.fx.gooden1);
    expect(await w.them.query(api.stockPhotoConsent.askForRun, { runId })).toBe(false);
    await expect(w.them.mutation(api.stockPhotoConsent.set, { allowed: true, runId })).rejects.toThrow(
      /run not found/,
    );
    expect(await w.them.query(api.stockPhotoConsent.get, {})).toBe("unasked");
  });
});

describe("whether to ask now", () => {
  const ask = async (w: World, runId: Parameters<typeof savedPair>[1]) =>
    await w.me.query(api.stockPhotoConsent.askForRun, { runId });

  test("yes once the run has saved a card missing a stock photo on a side", async () => {
    const w = await sharingWorld();
    const runId = await startRun(w);
    expect(await ask(w, runId)).toBe(false);
    await savedPair(w, runId, w.fx.gooden1);
    expect(await ask(w, runId)).toBe(true);
    await stockRow(w, { status: "live", side: "front" });
    expect(await ask(w, runId)).toBe(true);
    await stockRow(w, { status: "live", side: "back" });
    expect(await ask(w, runId)).toBe(false);
  });

  test("no when the only saved cards are graded, private or gone", async () => {
    const w = await sharingWorld();
    const runId = await startRun(w);
    const slab = { grading: { grader: "PSA" as const, grade: "10" } };
    await savedPair(w, runId, w.fx.gooden1, slab);
    expect(await ask(w, runId)).toBe(false);
    const gone = await savedPair(w, runId, w.fx.gooden1);
    await w.t.run((ctx) => ctx.db.delete(gone.copyId));
    expect(await ask(w, runId)).toBe(false);
    // A private card's copy: its id is not a catalog card's.
    const unlisted = await savedPair(w, runId, w.fx.gooden1);
    await w.t.run(async (ctx) => {
      const requestId = await ctx.db.insert("requests", {
        ownerId: ME.subject,
        kind: "card",
        state: "open",
        label: "Unlisted #1",
        openedAt: 0,
        activityAt: 0,
        messageCount: 0,
        collectorUnread: false,
        crewUnread: false,
        subject: {},
        detail: {},
        lastUpdated: 0,
      });
      const privateId = await ctx.db.insert("privateCards", {
        ownerId: ME.subject,
        requestId,
        cardNumber: "1",
        player: "Someone",
        lastUpdated: 0,
      });
      await ctx.db.patch(unlisted.copyId, { cardId: privateId });
    });
    expect(await ask(w, runId)).toBe(false);
    await savedPair(w, runId, w.fx.gooden1);
    expect(await ask(w, runId)).toBe(true);
  });

  test("yes for the ungraded line of a split save", async () => {
    const w = await sharingWorld();
    const runId = await startRun(w);
    await savedPair(w, runId, w.fx.gooden1, { split: true, grading: { grader: "PSA", grade: "9" } });
    expect(await ask(w, runId)).toBe(true);
  });

  test("never once answered", async () => {
    const w = await sharingWorld();
    const runId = await startRun(w);
    await savedPair(w, runId, w.fx.gooden1);
    await consent(w, false);
    expect(await ask(w, runId)).toBe(false);
    await consent(w, true);
    expect(await ask(w, runId)).toBe(false);
  });
});

describe("saying yes from a run", () => {
  /** A run with two saved cards whose scans landed before anyone was asked. */
  async function saved() {
    const w = await sharingWorld();
    const runId = await startRun(w);
    const matched = await savedPair(w, runId, w.fx.gooden1, { split: true });
    const picked = await savedPair(w, runId, w.fx.strawberry2, { byUser: true });
    const front = await landScan(w, matched.matchId, matched.copyId, "front");
    await landScan(w, matched.matchId, matched.restId!, "front");
    const other = await landScan(w, picked.matchId, picked.copyId, "back");
    await run(w);
    expect(offers()).toEqual([]);
    return { ...w, runId, matched, picked, front, other };
  }

  test("offers the saved cards, once per pair", async () => {
    const w = await saved();
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: true, runId: w.runId });
    await run(w);
    expect(offers()).toEqual([
      { copyPhotoId: w.front, cardId: w.fx.gooden1, source: "scan", goesLive: true },
      { copyPhotoId: w.other, cardId: w.fx.strawberry2, source: "scan", goesLive: false },
    ]);
  });

  test("a side that lands afterwards offers itself, and nothing twice", async () => {
    const w = await saved();
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: true, runId: w.runId });
    await run(w);
    await landScan(w, w.matched.matchId, w.matched.copyId, "back");
    await landScan(w, w.matched.matchId, w.matched.restId!, "back");
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: true, runId: w.runId });
    await run(w);
    expect(offers()).toHaveLength(3);
  });

  test("no offers nothing", async () => {
    const w = await saved();
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: false, runId: w.runId });
    await run(w);
    expect(offers()).toEqual([]);
  });

  test("yes away from a run offers nothing old", async () => {
    const w = await saved();
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: true });
    await run(w);
    expect(offers()).toEqual([]);
  });
});

describe("turning it off", () => {
  const statuses = async (w: World) => (await stockRows(w)).map((r) => `${r.addedBy === ME.subject ? "me" : "them"}:${r.status}:${r.source}`);

  test("deletes what is unpublished and keeps what is live", async () => {
    const w = await sharingWorld();
    await consent(w, true);
    for (const status of ["pending", "submitted", "failed"] as const) await stockRow(w, { status });
    await stockRow(w, { status: "submitted", source: "handPhoto" });
    await stockRow(w, { status: "live" });
    await stockRow(w, { status: "live", needsReview: undefined, side: "back" });
    await stockRow(w, { status: "submitted", source: "suggestion", needsReview: undefined });
    await stockRow(w, { status: "submitted", addedBy: THEM.subject });
    vi.advanceTimersByTime(5);
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: false });
    await run(w);
    expect((await statuses(w)).sort()).toEqual([
      "me:live:scan",
      "me:live:scan",
      "me:submitted:suggestion",
      "them:submitted:scan",
    ]);
  });

  test("a long queue is finished in the background", async () => {
    const w = await sharingWorld();
    for (let i = 0; i <= DROP_SHARES_PER_BATCH; i += 1) await stockRow(w);
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: false });
    expect(await stockRows(w)).toHaveLength(1);
    await run(w);
    expect(await stockRows(w)).toEqual([]);
  });

  test("no new offers", async () => {
    const w = await sharingWorld();
    await consent(w, true);
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: false });
    const pair = await savedPair(w, await startRun(w), w.fx.gooden1);
    await landScan(w, pair.matchId, pair.copyId, "front");
    await run(w);
    expect(offers()).toEqual([]);
  });
});

describe("setForOwner", () => {
  test("reports without writing until armed, and an armed no drops", async () => {
    const w = await sharingWorld();
    const args = { ownerId: ME.subject, allowed: true };
    expect(await w.t.mutation(internal.stockPhotoConsent.setForOwner, args)).toEqual({
      armed: false,
      hadProfile: false,
      before: "unasked",
      after: "unasked",
    });
    expect(await w.t.mutation(internal.stockPhotoConsent.setForOwner, { ...args, arm: true })).toEqual({
      armed: true,
      hadProfile: false,
      before: "unasked",
      after: "yes",
    });
    await stockRow(w);
    expect(await w.t.mutation(internal.stockPhotoConsent.setForOwner, { ...args, allowed: false, arm: true })).toMatchObject({
      hadProfile: true,
      before: "yes",
      after: "no",
    });
    expect(await stockRows(w)).toEqual([]);
  });
});
