/**
 * NEO-976 — `convex/stockPhotoConsent.ts`: the collector's answer, the Add
 * Cards question and its catch-up, turning sharing off, the operator's setter,
 * and who may call what.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { DELETED_UPLOADER } from "./lib/publishedChecklistSections";
import { CONSENT_ENV_FLAG, DROP_SHARES_PER_BATCH, FORGET_SHARER_PER_RUN } from "./stockPhotoConsent";
import {
  ME,
  THEM,
  consent,
  copyOf,
  landPhoto,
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
  vi.unstubAllEnvs();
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

  test("a yes after a no offers nothing already saved: only the first answer does", async () => {
    const w = await saved();
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: false, runId: w.runId });
    await w.me.mutation(api.stockPhotoConsent.set, { allowed: true, runId: w.runId });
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
  const setFor = (w: World, over: { ownerId?: string; allowed?: boolean; arm?: boolean } = {}) =>
    w.t.mutation(internal.stockPhotoConsent.setForOwner, { ownerId: ME.subject, allowed: true, ...over });

  test("reports without writing until armed, and an armed no drops", async () => {
    vi.stubEnv(CONSENT_ENV_FLAG, "1");
    const w = await sharingWorld();
    await w.me.mutation(api.userProfile.setMinStickerPrice, { cents: 120 });
    expect(await setFor(w)).toEqual({ armed: false, before: "unasked", after: "unasked" });
    expect(await setFor(w, { arm: true })).toEqual({ armed: true, before: "unasked", after: "yes" });
    await stockRow(w);
    expect(await setFor(w, { allowed: false, arm: true })).toEqual({ armed: true, before: "yes", after: "no" });
    expect(await stockRows(w)).toEqual([]);
  });

  test("armed, refused without the deployment's flag", async () => {
    const w = await sharingWorld();
    await consent(w, false);
    for (const flag of ["", "0", "yes"]) {
      vi.stubEnv(CONSENT_ENV_FLAG, flag);
      await expect(setFor(w, { arm: true })).rejects.toThrow(CONSENT_ENV_FLAG);
    }
    expect(await get(w)).toBe("no");
  });

  test("an id with no profile is refused, armed or not, and none is made", async () => {
    vi.stubEnv(CONSENT_ENV_FLAG, "1");
    const w = await sharingWorld();
    await expect(setFor(w)).rejects.toThrow(/no profile/);
    await expect(setFor(w, { arm: true })).rejects.toThrow(/no profile/);
    expect(await w.t.run((ctx) => ctx.db.query("userProfiles").collect())).toEqual([]);
  });
});

describe("forgetSharer", () => {
  const forget = (w: World, userId: string = ME.subject) =>
    w.t.mutation(internal.stockPhotoConsent.forgetSharer, { userId });

  test("deletes what was never published, with its files, and takes the person off the rest", async () => {
    const w = await sharingWorld();
    const copyId = await copyOf(w, w.fx.gooden1);
    const copyPhotoId = await landPhoto(w, copyId, "front");
    const mine = { sharedBy: ME.subject, copyId, copyPhotoId };
    for (const status of ["pending", "submitted", "failed"] as const) await stockRow(w, { ...mine, status });
    const live = await stockRow(w, { ...mine, status: "live" });
    const replaced = await stockRow(w, { ...mine, status: "replaced" });
    const edited = await stockRow(w, {
      ...mine,
      status: "live",
      side: "back",
      source: "edit",
      addedBy: "user_admin",
      needsReview: undefined,
    });
    const theirs = await stockRow(w, { addedBy: THEM.subject, sharedBy: THEM.subject });
    const theirsBefore = await w.t.run((ctx) => ctx.db.get(theirs));

    expect(await forget(w)).toEqual({ deleted: 3, anonymised: 3, more: false });
    const left = await stockRows(w);
    expect(left.map((r) => [r._id, r.addedBy, r.status])).toEqual([
      [live, DELETED_UPLOADER, "live"],
      [replaced, DELETED_UPLOADER, "replaced"],
      [edited, "user_admin", "live"],
      [theirs, THEM.subject, "submitted"],
    ]);
    for (const row of left.slice(0, 3)) {
      expect([row.sharedBy, row.copyId, row.copyPhotoId]).toEqual([undefined, undefined, undefined]);
    }
    expect(JSON.stringify(left)).not.toContain(ME.subject);
    expect(left[3]).toEqual(theirsBefore);
    const deletes = (await w.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) =>
      f.name.includes("deleteObjects"),
    );
    expect(deletes.flatMap((f) => (f.args[0] as { keys: string[] }).keys)).toHaveLength(6);
    expect(await forget(w)).toEqual({ deleted: 0, anonymised: 0, more: false });
  });

  test("a photo shared and then edited by an admin, by the real writers, is found", async () => {
    const w = await sharingWorld();
    await consent(w, true);
    const copyPhotoId = await landPhoto(w, await copyOf(w, w.fx.gooden1), "front");
    const size = { contentType: "image/jpeg" as const, imageBytes: 100, thumbBytes: 10, width: 750, height: 1000 };
    const made = (await w.t.mutation(internal.catalogPhotos.beginSharedRender, {
      copyPhotoId,
      cardId: w.fx.gooden1,
      source: "handPhoto",
    }))!;
    await w.t.mutation(internal.catalogPhotos.commitRender, { photoId: made.photoId, ...size, goesLive: true });
    const edit = await stockRow(w, {
      status: "pending",
      source: "edit",
      addedBy: "user_admin",
      needsReview: undefined,
      pendingEdit: { turns: 1, crop: null, version: 0, requestedAt: 1, status: "rendering" },
    });
    await w.t.mutation(internal.photoEditRows.commitCatalogEdit, { photoId: edit, expectToken: made.token, ...size });
    expect(await forget(w)).toEqual({ deleted: 0, anonymised: 2, more: false });
    expect(JSON.stringify(await stockRows(w))).not.toContain(ME.subject);
    expect((await stockRows(w)).map((r) => r.status)).toEqual(["replaced", "live"]);
  });

  test("a long list is finished in the background", async () => {
    const w = await sharingWorld();
    for (let i = 0; i <= FORGET_SHARER_PER_RUN; i += 1) {
      await stockRow(w, { sharedBy: ME.subject, ...(i % 2 ? { status: "live" as const } : {}) });
    }
    expect(await forget(w)).toMatchObject({ more: true });
    await run(w);
    const left = await stockRows(w);
    expect(left).toHaveLength(FORGET_SHARER_PER_RUN / 2);
    expect(left.every((r) => r.addedBy === DELETED_UPLOADER && r.sharedBy === undefined)).toBe(true);
  });

  test("anything but a user id is refused; nothing and the marker itself are no-ops", async () => {
    const w = await sharingWorld();
    await stockRow(w, { sharedBy: ME.subject });
    for (const id of [` ${ME.subject}`, "admin_1"]) await expect(forget(w, id)).rejects.toThrow(/Not a user id/);
    for (const id of ["", DELETED_UPLOADER]) {
      expect(await forget(w, id)).toEqual({ deleted: 0, anonymised: 0, more: false });
    }
    expect(await stockRows(w)).toHaveLength(1);
  });
});
