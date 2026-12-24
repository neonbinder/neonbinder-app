/**
 * NEO-939 — `cardMatchKeys`: the player-and-number index follows every card
 * write, and its backfill and verify walk. The write sites themselves are
 * pinned by `cardMatchKeys.pin.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  MOVED_CARDS_INLINE,
  planCardMatchKeys,
  syncCardMatchKeys,
  type CardMatchKeyFacts,
} from "./cardMatchKeys";
import { moveCards } from "./setShapeMove";
import { normalizePlayerName } from "./players";
import { insertTestCard } from "../lib/testing/card-row";
import { cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type RowId = Id<"selectorOptions">;

const ADMIN = { subject: "admin_card_match_keys", role: "admin" };
const NOW = 1_700_000_000_000;

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  delete process.env.ALLOW_CARD_MATCH_KEYS_BACKFILL;
  for (const t of live.splice(0)) await cancelScheduled(t);
});

type World = Awaited<ReturnType<typeof world>>;

async function world(t: T) {
  return t.run(async (ctx) => {
    const row = (level: Doc<"selectorOptions">["level"], value: string, parentId?: RowId) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2026", sport);
    const brand = await row("manufacturer", "Topps", year);
    const set = await row("setName", "Chrome", brand);
    const base = await row("variantType", "Base", set);
    const otherSet = await row("setName", "Heritage", brand);
    const otherBase = await row("variantType", "Base", otherSet);
    const player = (name: string) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId: sport,
        lastUpdated: NOW,
      });
    return {
      sport,
      set,
      base,
      otherSet,
      otherBase,
      ann: await player("Ann Example"),
      bo: await player("Bo Sample"),
    };
  });
}

/** A card written straight to the table, as a row from before the index. */
async function rawCard(
  t: T,
  leaf: RowId,
  cardNumber: string,
  playerIds?: Array<Id<"players">>,
): Promise<Id<"cardChecklist">> {
  return t.run((ctx) =>
    insertTestCard(ctx, {
      selectorOptionId: leaf,
      cardNumber,
      cardName: `Card ${cardNumber}`,
      platformData: {},
      sortOrder: 0,
      lastUpdated: NOW,
      ...(playerIds ? { playerIds } : {}),
    }),
  );
}

const add = (t: T, w: World, cardNumber: string, playerIds?: Array<Id<"players">>) =>
  t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
    selectorOptionId: w.base,
    cardNumber,
    cardName: `Card ${cardNumber}`,
    ...(playerIds ? { playerIds } : {}),
  });

const allKeys = (t: T) => t.run((ctx) => ctx.db.query("cardMatchKeys").collect());
const keysOf = (t: T, cardId: Id<"cardChecklist">) =>
  t.run((ctx) =>
    ctx.db
      .query("cardMatchKeys")
      .withIndex("by_card", (q) => q.eq("cardId", cardId))
      .collect(),
  );

const armed = <R>(run: () => Promise<R>): Promise<R> => {
  process.env.ALLOW_CARD_MATCH_KEYS_BACKFILL = "1";
  return run().finally(() => {
    delete process.env.ALLOW_CARD_MATCH_KEYS_BACKFILL;
  });
};

/** A `ctx` whose writes are counted. */
function countingWrites(ctx: MutationCtx) {
  const writes: string[] = [];
  const db = new Proxy(ctx.db, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (["insert", "patch", "replace", "delete"].includes(String(property))) {
          writes.push(String(property));
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { ctx: { ...ctx, db } as MutationCtx, writes };
}

describe("planCardMatchKeys", () => {
  const id = <K>(value: string) => value as unknown as K;
  const card: CardMatchKeyFacts = {
    _id: id("card1"),
    cardNumber: "bcp-121",
    selectorOptionId: id("row"),
    sportId: id("sport"),
    playerIds: [id("p1"), id("p1"), id("p2")],
  };

  test("one row per player, cut as a read number is", () => {
    const plan = planCardMatchKeys([], card, id("set"));
    expect(plan.toDelete).toEqual([]);
    expect(plan.toPatch).toEqual([]);
    expect(plan.toInsert.map((row) => row.playerId)).toEqual(["p1", "p2"]);
    expect(plan.toInsert[0]).toMatchObject({
      cardId: "card1",
      numberKey: "BCP121",
      numberTail: "121",
      numberPrefix: "BCP",
      checklistId: "row",
      setId: "set",
      sportId: "sport",
    });
  });

  test("a second row for one player goes; a disagreeing row is patched", () => {
    const row = planCardMatchKeys([], card, id("set")).toInsert[0];
    const existing = [
      { ...row, _id: id<Id<"cardMatchKeys">>("k1"), _creationTime: 1, numberKey: "OLD" },
      { ...row, _id: id<Id<"cardMatchKeys">>("k2"), _creationTime: 2 },
    ];
    const plan = planCardMatchKeys(existing, card, id("set"));
    expect(plan.toDelete).toEqual(["k2"]);
    expect(plan.toPatch.map((p) => [p.id, p.fields.numberKey])).toEqual([["k1", "BCP121"]]);
    expect(plan.toInsert.map((r) => r.playerId)).toEqual(["p2"]);
  });

  test("no set above the row: no rows", () => {
    const row = planCardMatchKeys([], card, id("set")).toInsert[0];
    const existing = [{ ...row, _id: id<Id<"cardMatchKeys">>("k1"), _creationTime: 1 }];
    expect(planCardMatchKeys(existing, card, undefined)).toEqual({
      toInsert: [],
      toPatch: [],
      toDelete: ["k1"],
    });
  });
});

describe("the write sites", () => {
  test("a card born with players has a row for each", async () => {
    const t = newT();
    const w = await world(t);
    const cardId = await add(t, w, "BCP-121", [w.ann, w.bo]);
    const rows = await keysOf(t, cardId);
    expect(rows.map((r) => r.playerId).sort()).toEqual([w.ann, w.bo].sort());
    expect(rows[0]).toMatchObject({
      numberKey: "BCP121",
      numberTail: "121",
      numberPrefix: "BCP",
      checklistId: w.base,
      setId: w.set,
      sportId: w.sport,
    });
  });

  test("a card with no linked player has no rows", async () => {
    const t = newT();
    const w = await world(t);
    await add(t, w, "7");
    expect(await allKeys(t)).toEqual([]);
  });

  test("the checklist commit keys the cards it inserts and re-keys an accepted player", async () => {
    const t = newT();
    const w = await world(t);
    const wire = {
      cardNumber: "US-27",
      cardName: "Card US-27",
      platformData: {},
      sortOrder: 0,
      teamNames: [],
    };
    const commit = (card: Record<string, unknown>) =>
      t.mutation(internal.selectorOptions.commitCardChecklistChunk, {
        selectorOptionId: w.base,
        sportValue: "Baseball",
        setNameValue: "Chrome",
        cards: [card as never],
      });
    await commit({
      ...wire,
      playerNames: ["Ann Example"],
      playerIds: [w.ann],
      playerLinks: [{ playerId: w.ann, nameOnCard: "Ann Example" }],
    });
    const born = await allKeys(t);
    expect(born).toHaveLength(1);
    expect(born[0]).toMatchObject({ playerId: w.ann, numberKey: "US27", setId: w.set });

    const stored = (await t.run((ctx) => ctx.db.get(born[0].cardId)))!;
    await commit({
      ...wire,
      playerNames: ["Bo Sample"],
      playerIds: [w.bo],
      playerLinks: [{ playerId: w.bo, nameOnCard: "Bo Sample" }],
      existingId: stored._id,
      applyFields: ["playerIds"],
      baseVersion: stored.lastUpdated,
    });
    expect((await keysOf(t, stored._id)).map((r) => r.playerId)).toEqual([w.bo]);
  });

  test("a number edit re-cuts the keys in place", async () => {
    const t = newT();
    const w = await world(t);
    const cardId = await add(t, w, "27", [w.ann]);
    const [before] = await keysOf(t, cardId);
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, {
      id: cardId,
      cardNumber: "RC 27a",
    });
    const rows = await keysOf(t, cardId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      _id: before._id,
      numberKey: "RC27A",
      numberTail: "27A",
      numberPrefix: "RC",
    });
  });

  test("adding and removing players adds and removes rows", async () => {
    const t = newT();
    const w = await world(t);
    const cardId = await add(t, w, "1", [w.ann]);
    const as = t.withIdentity(ADMIN);
    await as.mutation(api.selectorOptions.updateCard, { id: cardId, playerIds: [w.ann, w.bo] });
    expect((await keysOf(t, cardId)).map((r) => r.playerId).sort()).toEqual([w.ann, w.bo].sort());
    await as.mutation(api.selectorOptions.updateCard, { id: cardId, playerIds: [] });
    expect(await keysOf(t, cardId)).toEqual([]);
  });

  test("merging a player moves the rows to the player kept", async () => {
    const t = newT();
    const w = await world(t);
    const cardId = await add(t, w, "1", [w.bo]);
    const as = t.withIdentity(ADMIN);
    const preview = await as.query(api.playerMerge.mergePreview, { keepId: w.ann, mergeId: w.bo });
    expect(preview).not.toBeNull();
    await as.mutation(api.playerMerge.mergeStep, {
      keepId: w.ann,
      mergeId: w.bo,
      fingerprint: preview!.fingerprint,
      phase: "cards",
      cursor: null,
    });
    expect((await keysOf(t, cardId)).map((r) => r.playerId)).toEqual([w.ann]);
  });

  test("deleting a card deletes its rows", async () => {
    const t = newT();
    const w = await world(t);
    const cardId = await add(t, w, "1", [w.ann, w.bo]);
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.deleteCard, { id: cardId });
    expect(await allKeys(t)).toEqual([]);
  });

  test("a move to another set re-points the rows", async () => {
    const t = newT();
    const w = await world(t);
    const cardId = await add(t, w, "1", [w.ann]);
    await t.run(async (ctx) => {
      const card = (await ctx.db.get(cardId))!;
      await moveCards(ctx, w.otherBase, [{ card, slotMap: {} }], NOW);
    });
    expect(await keysOf(t, cardId)).toMatchObject([
      { checklistId: w.otherBase, setId: w.otherSet },
    ]);
  });

  test("a move past the inline limit re-keys in the scheduled chain", async () => {
    vi.useFakeTimers();
    const t = newT();
    const w = await world(t);
    const count = MOVED_CARDS_INLINE + 5;
    await t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        const cardId = await insertTestCard(ctx, {
          selectorOptionId: w.base,
          cardNumber: String(i + 1),
          cardName: "Card",
          platformData: {},
          sortOrder: i,
          lastUpdated: NOW,
          playerIds: [w.ann],
        });
        await syncCardMatchKeys(ctx, (await ctx.db.get(cardId))!, { fresh: true });
      }
      const cards = await ctx.db.query("cardChecklist").collect();
      await moveCards(
        ctx,
        w.otherBase,
        cards.map((card) => ({ card, slotMap: {} })),
        NOW,
      );
    });
    expect((await allKeys(t)).every((r) => r.checklistId === w.base)).toBe(true);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const rows = await allKeys(t);
    expect(rows).toHaveLength(count);
    expect(rows.every((r) => r.checklistId === w.otherBase && r.setId === w.otherSet)).toBe(true);
  }, 60_000);

  test("a sync with nothing changed writes nothing", async () => {
    const t = newT();
    const w = await world(t);
    const cardId = await add(t, w, "BCP-1", [w.ann, w.bo]);
    const writes = await t.run(async (ctx) => {
      const counted = countingWrites(ctx);
      await syncCardMatchKeys(counted.ctx, (await ctx.db.get(cardId))!);
      return counted.writes;
    });
    expect(writes).toEqual([]);
  });
});

/** Two cards with no rows, one with a stale row, one with a row it should not have. */
async function seedDrift(t: T, w: World) {
  const missing = await rawCard(t, w.base, "BCP-1", [w.ann]);
  const missingOther = await rawCard(t, w.base, "2", [w.bo]);
  const stale = await rawCard(t, w.base, "3", [w.ann]);
  const extra = await rawCard(t, w.base, "4");
  await t.run(async (ctx) => {
    const fields = { numberPrefix: "", checklistId: w.base, setId: w.set, sportId: w.sport };
    await ctx.db.insert("cardMatchKeys", {
      ...fields,
      cardId: stale,
      playerId: w.ann,
      numberKey: "99",
      numberTail: "99",
    });
    await ctx.db.insert("cardMatchKeys", {
      ...fields,
      cardId: extra,
      playerId: w.bo,
      numberKey: "4",
      numberTail: "4",
    });
  });
  return { missing, missingOther, stale, extra };
}

describe("backfillCardMatchKeys", () => {
  test("a dry run reports the plan and writes nothing", async () => {
    const t = newT();
    const w = await world(t);
    await seedDrift(t, w);
    const before = await allKeys(t);
    const report = await t.action(internal.cardMatchKeys.backfillCardMatchKeys, {});
    expect(report).toMatchObject({
      armed: false,
      complete: true,
      scanned: 4,
      cardsChanged: 4,
      rowsInserted: 2,
      rowsUpdated: 1,
      rowsDeleted: 1,
    });
    expect(await allKeys(t)).toEqual(before);
  });

  test("the confirm token alone does not arm it", async () => {
    const t = newT();
    const w = await world(t);
    await seedDrift(t, w);
    const report = await t.action(internal.cardMatchKeys.backfillCardMatchKeys, {
      confirm: "BACKFILL",
    });
    expect(report.armed).toBe(false);
    expect(report.message).toMatch(/not armed/);
    expect(await allKeys(t)).toHaveLength(2);
    await expect(
      t.mutation(internal.cardMatchKeys.backfillCardMatchKeysPage, { cursor: null, apply: true }),
    ).rejects.toThrow(/not armed/);
  });

  test("armed, it fills and repairs, and a second run reports zeros", async () => {
    const t = newT();
    const w = await world(t);
    await seedDrift(t, w);
    const run = () =>
      armed(() => t.action(internal.cardMatchKeys.backfillCardMatchKeys, { confirm: "BACKFILL" }));
    expect((await run()).cardsChanged).toBe(4);
    expect((await allKeys(t)).map((r) => r.numberKey).sort()).toEqual(["2", "3", "BCP1"]);
    expect(await run()).toMatchObject({
      cardsChanged: 0,
      rowsInserted: 0,
      rowsUpdated: 0,
      rowsDeleted: 0,
    });
  });

  test("stops on the time budget and resumes from the cursor", async () => {
    const t = newT();
    const w = await world(t);
    for (let i = 1; i <= 3; i++) await rawCard(t, w.base, String(i), [w.ann]);
    let now = NOW;
    vi.spyOn(Date, "now").mockImplementation(() => (now += 200_000));
    const run = (cursor?: string) =>
      armed(() =>
        t.action(internal.cardMatchKeys.backfillCardMatchKeys, {
          confirm: "BACKFILL",
          pageSize: 2,
          ...(cursor ? { cursor } : {}),
        }),
      );
    const first = await run();
    expect(first).toMatchObject({ complete: false, scanned: 2, rowsInserted: 2 });
    const second = await run(first.cursor);
    expect(second).toMatchObject({ complete: true, scanned: 1, rowsInserted: 1 });
    expect(await allKeys(t)).toHaveLength(3);
  });
});

describe("verifyCardMatchKeys", () => {
  async function seedFaults(t: T, w: World) {
    const drift = await seedDrift(t, w);
    // A row whose card is gone.
    const gone = await rawCard(t, w.base, "5", [w.ann]);
    await t.run(async (ctx) => {
      await syncCardMatchKeys(ctx, (await ctx.db.get(gone))!, { fresh: true });
      await ctx.db.delete(gone);
    });
    // Three of one player's cards numbered "7": the biggest group.
    for (const number of ["A-7", "B-7", "C-7"]) await add(t, w, number, [w.bo]);
    return { ...drift, gone };
  }

  test("finds planted faults and the largest group, writing nothing", async () => {
    const t = newT();
    const w = await world(t);
    const faults = await seedFaults(t, w);
    const before = await allKeys(t);
    const report = await t.action(internal.cardMatchKeys.verifyCardMatchKeys, {});
    expect(report).toMatchObject({
      complete: true,
      cardsScanned: 7,
      rowsScanned: 6,
      missing: 2,
      extra: 2,
      stale: 1,
      largestGroup: { playerId: w.bo, numberTail: "7", count: 3 },
    });
    expect(report.samples.missing.sort()).toEqual([faults.missing, faults.missingOther].sort());
    expect(report.samples.stale).toEqual([faults.stale]);
    expect(report.samples.extra.sort()).toEqual([faults.extra, faults.gone].sort());
    expect(await allKeys(t)).toEqual(before);
  });

  test("resumes across calls, carrying the totals and a group split over pages", async () => {
    const t = newT();
    const w = await world(t);
    await seedFaults(t, w);
    const whole = await t.action(internal.cardMatchKeys.verifyCardMatchKeys, {});
    let now = NOW;
    vi.spyOn(Date, "now").mockImplementation(() => (now += 200_000));
    let report = await t.action(internal.cardMatchKeys.verifyCardMatchKeys, { pageSize: 2 });
    let calls = 1;
    while (!report.complete) {
      report = await t.action(internal.cardMatchKeys.verifyCardMatchKeys, {
        pageSize: 2,
        resume: report.resume,
      });
      calls += 1;
      expect(calls).toBeLessThan(20);
    }
    expect(calls).toBeGreaterThan(2);
    expect(report).toEqual(whole);
  });

  test("a clean table reports nothing", async () => {
    const t = newT();
    const w = await world(t);
    await add(t, w, "1", [w.ann]);
    expect(await t.action(internal.cardMatchKeys.verifyCardMatchKeys, {})).toMatchObject({
      complete: true,
      missing: 0,
      extra: 0,
      stale: 0,
    });
  });
});
