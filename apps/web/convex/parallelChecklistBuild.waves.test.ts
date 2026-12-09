/**
 * NEO-756 — the list, the mode query and the block-check page read their
 * per-card lookups 16 at a time instead of one at a time. Every answer must be
 * the one-at-a-time loop's (origin/main). Each case here is computed twice: as
 * a literal worked out by hand from main's loop, and by `mainList` /
 * `mainPage`, a small sequential reference over the same rows that copies
 * main's loops.
 */

import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  BLOCKED_CROSS_LISTED,
  BLOCKED_SCANS,
  LIST_BLOCK_OVERREAD_BUDGET,
} from "./parallelChecklistBuild";
import { insertTestCard, testCardSport } from "../lib/testing/card-row";
import { teamRowFields } from "./lib/teamRow";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo756",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo756",
  role: "admin",
};
const SENTINEL = 1_700_000_000_000;

// Counts the stock-photo lookups, through the real implementation.
const photoLookups = vi.hoisted(() => ({ count: 0 }));
vi.mock("./lib/catalogPhotoRows", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/catalogPhotoRows")>();
  return {
    ...actual,
    hasLiveCatalogPhoto: ((...args: Parameters<typeof actual.hasLiveCatalogPhoto>) => {
      photoLookups.count++;
      return actual.hasLiveCatalogPhoto(...args);
    }) as typeof actual.hasLiveCatalogPhoto,
  };
});
// Counts the collector lookups, through the real implementation.
const collectorLookups = vi.hoisted(() => ({ count: 0 }));
vi.mock("./cardRowDelete", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cardRowDelete")>();
  return {
    ...actual,
    cardIsCollected: ((...args: Parameters<typeof actual.cardIsCollected>) => {
      collectorLookups.count++;
      return actual.cardIsCollected(...args);
    }) as typeof actual.cardIsCollected,
  };
});
beforeEach(() => {
  photoLookups.count = 0;
  collectorLookups.count = 0;
});

// A few thousand cards in one test: a larger read limit keeps every sample in play.
const makeT = () =>
  convexTest({ schema, modules, transactionLimits: { bytesRead: 256 * 1024 * 1024 } });
type T = ReturnType<typeof makeT>;

async function seedInsert(t: T) {
  return t.run(async (ctx) => {
    const sport = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: { bsc: { b0: "baseball" }, sportlots: { s0: "BB" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const year = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: "2024",
      parentId: sport,
      platformData: { bsc: { b0: "2024" }, sportlots: { s0: "2024" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const setName = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Bowman",
      parentId: year,
      platformData: { bsc: { b0: "bowman" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const variantType = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Insert",
      parentId: setName,
      platformData: { bsc: { b0: "insert" } },
      platformFacets: { bsc: { b0: "variant" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const insert = await ctx.db.insert("selectorOptions", {
      level: "insert",
      value: "Anime",
      parentId: variantType,
      platformData: { bsc: { b0: "anime" }, sportlots: { s0: "SL-INSERT-1" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    await ctx.db.patch(variantType, { children: [insert] });
    return insert;
  });
}

async function seedParallel(t: T, insert: Id<"selectorOptions">, value: string) {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("selectorOptions", {
      level: "parallel",
      value,
      parentId: insert,
      platformData: { bsc: { b0: `bsc-${value}` }, sportlots: { s0: `SL-${value}` } },
      platformFacets: { bsc: { b0: "variantName" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    const parent = (await ctx.db.get(insert))!;
    await ctx.db.patch(insert, { children: [...(parent.children ?? []), id] });
    return id;
  });
}

async function neutralTeam(ctx: Pick<MutationCtx, "db">, selectorOptionId: Id<"selectorOptions">) {
  const sportId = await testCardSport(ctx, selectorOptionId);
  const existing = (await ctx.db.query("teams").collect()).find(
    (team) => team.sportId === sportId && team.name === "Neutrals",
  );
  if (existing) return existing._id;
  return ctx.db.insert("teams", {
    ...teamRowFields({ location: "Neutral", name: "Neutrals" }),
    sportId,
    lastUpdated: SENTINEL,
  });
}

/** `count` cards on a parallel, in order (index i is `ids[i]`). */
async function seedCards(
  t: T,
  parallel: Id<"selectorOptions">,
  count: number,
  extra: (index: number) => Partial<Doc<"cardChecklist">> = () => ({}),
) {
  return t.run(async (ctx) => {
    const team = await neutralTeam(ctx, parallel);
    const ids: Array<Id<"cardChecklist">> = [];
    for (let i = 0; i < count; i++) {
      ids.push(
        await insertTestCard(ctx, {
          selectorOptionId: parallel,
          platformData: {},
          teamOnCardIds: [team],
          sortOrder: i,
          lastUpdated: SENTINEL,
          cardNumber: String(i + 1),
          cardName: `Player ${i + 1}`,
          ...extra(i),
        }),
      );
    }
    return ids;
  });
}

const collect = (t: T, cardId: Id<"cardChecklist">) =>
  t.run(async (ctx) => {
    const card = (await ctx.db.get(cardId))!;
    const home = await ctx.db.insert("collectionContainers", {
      ownerId: "collector_1",
      kind: "binder",
      system: "main",
      name: "Main",
      lastUpdated: SENTINEL,
    });
    await ctx.db.insert("collectionCopies", {
      ownerId: "collector_1",
      cardId,
      variantId: card.selectorOptionId,
      setId: card.selectorOptionId,
      homeId: home,
      quantity: 1,
      lastUpdated: SENTINEL,
    });
  });
const crossList = (t: T, insert: Id<"selectorOptions">, cardId: Id<"cardChecklist">) =>
  t.run((ctx) =>
    ctx.db.insert("cardCrossListings", {
      cardChecklistId: cardId,
      selectorOptionId: insert,
      lastUpdated: SENTINEL,
    }),
  );
const photo = (t: T, cardId: Id<"cardChecklist">) =>
  t.run((ctx) =>
    ctx.db.insert("catalogCardPhotos", {
      cardId,
      side: "front",
      token: "a".repeat(32),
      contentType: "image/jpeg",
      imageBytes: 1,
      thumbBytes: 1,
      status: "live",
      since: 1,
      source: "upload",
      addedBy: "admin",
    }),
  );
const SCAN = { imageUrls: { front: "https://example.invalid/front.jpg" } };

// ---------------------------------------------------------------------------
// The one-at-a-time reference: origin/main's loops, over the same rows.
// ---------------------------------------------------------------------------

type Verdict = { id: Id<"selectorOptions">; blocked?: string; addOnly?: true };

async function mainList(t: T, parallels: Array<Id<"selectorOptions">>): Promise<Verdict[]> {
  return t.run(async (ctx) => {
    let cardBudget = 4000;
    let lookupBudget = 1000;
    const out: Verdict[] = [];
    for (const id of parallels) {
      const cards = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", id))
        .take(Math.max(1, Math.min(200, cardBudget)));
      cardBudget -= cards.length;
      let scanned = cards.some((c) => c.imageUrls?.front || c.imageUrls?.back);
      if (!scanned) {
        let looked = 0;
        for (const card of cards) {
          if (looked >= lookupBudget) break;
          looked++;
          const live = await ctx.db
            .query("catalogCardPhotos")
            .withIndex("by_card_and_status", (q) => q.eq("cardId", card._id).eq("status", "live"))
            .first();
          if (live) {
            scanned = true;
            break;
          }
        }
        lookupBudget -= looked;
      }
      let crossListed = false;
      let addOnly = false;
      for (const card of cards) {
        if (lookupBudget <= 0) break;
        lookupBudget--;
        if (
          !crossListed &&
          (await ctx.db
            .query("cardCrossListings")
            .withIndex("by_card", (q) => q.eq("cardChecklistId", card._id))
            .first())
        ) {
          crossListed = true;
        }
        if (
          await ctx.db
            .query("collectionCopies")
            .withIndex("by_card", (q) => q.eq("cardId", card._id))
            .first()
        ) {
          addOnly = true;
          break;
        }
      }
      out.push({
        id,
        ...(!addOnly && scanned
          ? { blocked: BLOCKED_SCANS }
          : !addOnly && crossListed
            ? { blocked: BLOCKED_CROSS_LISTED }
            : {}),
        ...(addOnly ? { addOnly: true as const } : {}),
      });
    }
    return out;
  });
}

async function actualList(t: T, insert: Id<"selectorOptions">): Promise<Verdict[]> {
  const result = await t
    .withIdentity(ADMIN)
    .query(api.parallelChecklistBuild.getParallelsForBuild, { insertId: insert });
  return result.parallels.map((p) => ({
    id: p._id,
    ...(p.blocked ? { blocked: p.blocked } : {}),
    ...(p.addOnly ? { addOnly: true as const } : {}),
  }));
}

/** Asserts the list's verdicts equal the hand-worked literal AND the sequential reference. */
async function expectList(
  t: T,
  insert: Id<"selectorOptions">,
  parallels: Array<Id<"selectorOptions">>,
  literal: Array<{ blocked?: string; addOnly?: true }>,
) {
  const actual = await actualList(t, insert);
  expect(actual).toEqual(parallels.map((id, i) => ({ id, ...literal[i] })));
  expect(actual).toEqual(await mainList(t, parallels));
}

describe("getParallelsForBuild answers as the one-at-a-time loop did (NEO-756)", () => {
  test.each([0, 15, 16, 17])("a collected card at index %i makes the parallel addOnly, with no block", async (at) => {
    const t = makeT();
    const insert = await seedInsert(t);
    const p = await seedParallel(t, insert, "P");
    const ids = await seedCards(t, p, 40);
    await collect(t, ids[at]);
    await expectList(t, insert, [p], [{ addOnly: true }]);
  });

  test("no collected card: no addOnly and no block", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const p = await seedParallel(t, insert, "P");
    await seedCards(t, p, 40);
    await expectList(t, insert, [p], [{}]);
  });

  test("scans on one card and a cross-listing on another: scans is the block", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const p = await seedParallel(t, insert, "P");
    const ids = await seedCards(t, p, 40);
    await photo(t, ids[17]);
    await crossList(t, insert, ids[3]);
    await expectList(t, insert, [p], [{ blocked: BLOCKED_SCANS }]);
  });

  test("a cross-listing alone is the block", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const p = await seedParallel(t, insert, "P");
    const ids = await seedCards(t, p, 40);
    await crossList(t, insert, ids[30]);
    await expectList(t, insert, [p], [{ blocked: BLOCKED_CROSS_LISTED }]);
  });

  test("scans and a cross-listing on the same card: scans wins", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const p = await seedParallel(t, insert, "P");
    const ids = await seedCards(t, p, 40);
    await crossList(t, insert, ids[5]);
    await t.run((ctx) => ctx.db.patch(ids[5], SCAN));
    await expectList(t, insert, [p], [{ blocked: BLOCKED_SCANS }]);
  });

  test("a cross-listed card, then a collected card past the first wave: addOnly beats the cross-listing", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const p = await seedParallel(t, insert, "P");
    const ids = await seedCards(t, p, 40);
    await crossList(t, insert, ids[2]);
    await collect(t, ids[20]);
    await expectList(t, insert, [p], [{ addOnly: true }]);
  });

  test("a collected card with scans and a cross-listing on other cards: addOnly, no block", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const p = await seedParallel(t, insert, "P");
    const ids = await seedCards(t, p, 40);
    await t.run((ctx) => ctx.db.patch(ids[9], SCAN));
    await photo(t, ids[1]);
    await crossList(t, insert, ids[0]);
    await collect(t, ids[5]);
    await expectList(t, insert, [p], [{ addOnly: true }]);
  });

  test("a cross-listing on a card AFTER the first collected one changes nothing", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const p = await seedParallel(t, insert, "P");
    const ids = await seedCards(t, p, 40);
    await collect(t, ids[4]);
    await crossList(t, insert, ids[8]);
    await expectList(t, insert, [p], [{ addOnly: true }]);
  });

  test("a parallel holds only the 200 cards sampled: a collected card at 199 counts, one at 200 does not", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const inside = await seedParallel(t, insert, "Inside");
    const outside = await seedParallel(t, insert, "Outside");
    const a = await seedCards(t, inside, 201);
    const b = await seedCards(t, outside, 201);
    await collect(t, a[199]);
    await collect(t, b[200]);
    await crossList(t, insert, b[201 - 1]);
    // Outside: the 201st card is never read, so neither its owner nor its cross-listing shows.
    await expectList(t, insert, [inside, outside], [{ addOnly: true }, {}]);
  });

  test("the lookup budget ends at the same card: 141 lookups left decide a collected card at 140 versus 141", async () => {
    for (const [at, literal] of [
      [140, { addOnly: true as const }],
      [141, { blocked: BLOCKED_SCANS }],
    ] as const) {
      const t = makeT();
      const insert = await seedInsert(t);
      const ps: Array<Id<"selectorOptions">> = [];
      for (const name of ["A1", "A2", "A3", "A4"]) ps.push(await seedParallel(t, insert, name));
      // A1, A2: 200 photo lookups + 200 cross/collector lookups each: 400 apiece, 200 left.
      await seedCards(t, ps[0], 200);
      await seedCards(t, ps[1], 200);
      // A3: photo at 17 spends 18; collected at 40 spends 41: 141 left.
      const a3 = await seedCards(t, ps[2], 200);
      // A second match in the same wave must not move the charge (first match wins).
      await photo(t, a3[17]);
      await photo(t, a3[20]);
      await collect(t, a3[40]);
      await collect(t, a3[43]);
      // A4: a scan on the card itself spends no photo lookup; the 141 left reach cards 0..140.
      const a4 = await seedCards(t, ps[3], 200, (i) => (i === 0 ? SCAN : {}));
      await collect(t, a4[at]);
      await expectList(t, insert, ps, [{}, {}, { addOnly: true }, literal]);
    }
  }, 120_000);

  test("an exhausted lookup budget leaves blocked unset, though the card is cross-listed and pictured", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const ps: Array<Id<"selectorOptions">> = [];
    for (const name of ["A1", "A2", "A3", "A4"]) ps.push(await seedParallel(t, insert, name));
    for (const id of ps.slice(0, 2)) await seedCards(t, id, 200);
    // A3 spends the last 200 on photo lookups (none found).
    await seedCards(t, ps[2], 200);
    const a4 = await seedCards(t, ps[3], 10);
    await photo(t, a4[0]);
    await crossList(t, insert, a4[0]);
    await expectList(t, insert, ps, [{}, {}, {}, {}]);
  }, 120_000);

  test("the transaction-wide over-read cap drops the width to 1, with the same answers", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const ps: Array<Id<"selectorOptions">> = [];
    for (let i = 0; i < 20; i++) {
      const p = await seedParallel(t, insert, `P${i}`);
      ps.push(p);
      const ids = await seedCards(t, p, 16);
      await photo(t, ids[0]);
    }
    photoLookups.count = 0;
    await expectList(t, insert, ps, ps.map(() => ({ blocked: BLOCKED_SCANS })));
    // 17 parallels read a full wave (16) and overread 15 each = 255 of the 256;
    // the 18th still has 1 left, reads 16 and overdraws; the last two read 1 each.
    expect(LIST_BLOCK_OVERREAD_BUDGET).toBe(256);
    expect(photoLookups.count).toBe(18 * 16 + 2);
  });

  test("the over-read cap also bounds the collector lookups: same answers, 18 full waves then one read each", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const ps: Array<Id<"selectorOptions">> = [];
    for (let i = 0; i < 20; i++) {
      const p = await seedParallel(t, insert, `P${i}`);
      ps.push(p);
      const ids = await seedCards(t, p, 16);
      await collect(t, ids[0]);
    }
    collectorLookups.count = 0;
    const actual = await actualList(t, insert);
    expect(actual).toEqual(ps.map((id) => ({ id, addOnly: true })));
    // Each parallel overreads 15; 17 spend 255 of 256, the 18th reads 16 and overdraws,
    // the last two read one card each.
    expect(collectorLookups.count).toBe(18 * 16 + 2);
  });

  test("a live photo at index 17 reads two waves (32 lookups), at index 0 one wave (16)", async () => {
    for (const [at, reads] of [
      [0, 16],
      [17, 32],
    ] as const) {
      const t = makeT();
      const insert = await seedInsert(t);
      const p = await seedParallel(t, insert, "P");
      const ids = await seedCards(t, p, 40);
      await photo(t, ids[at]);
      photoLookups.count = 0;
      const actual = await actualList(t, insert);
      expect(actual).toEqual([{ id: p, blocked: BLOCKED_SCANS }]);
      expect(photoLookups.count).toBe(reads);
    }
  });
});

describe("getParallelBuildMode answers as the one-at-a-time loop did (NEO-756)", () => {
  const mode = (t: T, id: Id<"selectorOptions">) =>
    t.withIdentity(ADMIN).query(api.parallelChecklistBuild.getParallelBuildMode, { parallelId: id });

  test.each([0, 15, 16, 17, 39])("a collected card at index %i: addOnly", async (at) => {
    const t = makeT();
    const insert = await seedInsert(t);
    const p = await seedParallel(t, insert, "P");
    const ids = await seedCards(t, p, 40);
    await collect(t, ids[at]);
    expect(await mode(t, p)).toEqual({ addOnly: true });
  });

  test("two collected cards: still addOnly; none: not", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const p = await seedParallel(t, insert, "P");
    const q = await seedParallel(t, insert, "Q");
    const ids = await seedCards(t, p, 40);
    await seedCards(t, q, 40);
    await collect(t, ids[7]);
    await collect(t, ids[30]);
    expect(await mode(t, p)).toEqual({ addOnly: true });
    expect(await mode(t, q)).toEqual({ addOnly: false });
  });

  test("the 200th card counts; the 201st is outside the sample", async () => {
    const t = makeT();
    const insert = await seedInsert(t);
    const inside = await seedParallel(t, insert, "In");
    const outside = await seedParallel(t, insert, "Out");
    const a = await seedCards(t, inside, 201);
    const b = await seedCards(t, outside, 201);
    await collect(t, a[199]);
    await collect(t, b[200]);
    expect(await mode(t, inside)).toEqual({ addOnly: true });
    expect(await mode(t, outside)).toEqual({ addOnly: false });
  });
});

describe("checkParallelBuildBlocksPage answers as the one-at-a-time loop did (NEO-756)", () => {
  type Page = { blockedReason?: string; collected: boolean; cards: number; linked: { bsc: number; sportlots: number } };

  /** Main's loop over the page's rows. */
  async function mainPage(t: T, parallel: Id<"selectorOptions">): Promise<Page> {
    return t.run(async (ctx) => {
      const cards = await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", parallel))
        .collect();
      const linked = { bsc: 0, sportlots: 0 };
      let blockedReason: string | undefined;
      let collected = false;
      for (const card of cards) {
        if (card.platformData?.bsc?.ref) linked.bsc++;
        if (card.platformData?.sportlots?.ref) linked.sportlots++;
        if (collected) continue;
        if (!blockedReason) {
          const live = await ctx.db
            .query("catalogCardPhotos")
            .withIndex("by_card_and_status", (q) => q.eq("cardId", card._id).eq("status", "live"))
            .first();
          if (card.imageUrls?.front || card.imageUrls?.back || live) blockedReason = BLOCKED_SCANS;
          else if (
            await ctx.db
              .query("cardCrossListings")
              .withIndex("by_card", (q) => q.eq("cardChecklistId", card._id))
              .first()
          ) {
            blockedReason = BLOCKED_CROSS_LISTED;
          }
        }
        if (
          await ctx.db
            .query("collectionCopies")
            .withIndex("by_card", (q) => q.eq("cardId", card._id))
            .first()
        ) {
          collected = true;
        }
      }
      return { ...(blockedReason ? { blockedReason } : {}), collected, cards: cards.length, linked };
    });
  }

  async function expectPage(t: T, parallel: Id<"selectorOptions">, literal: Partial<Page>) {
    const got = await t.run((ctx) =>
      ctx.runQuery(internal.parallelChecklistBuild.checkParallelBuildBlocksPage, { parallelId: parallel, cursor: null }),
    );
    const { isDone, continueCursor, ...page } = got;
    void isDone;
    void continueCursor;
    expect(page).toMatchObject(literal);
    expect(page).toEqual(await mainPage(t, parallel));
  }

  const linkedAfter = (from: number) => (i: number) =>
    i >= from ? { platformData: { bsc: { ref: `b${i}`, src: "b0" }, sportlots: { ref: `s${i}`, src: "s0" } } } : {};

  async function setup(count = 40, extra?: (i: number) => Partial<Doc<"cardChecklist">>) {
    const t = makeT();
    const insert = await seedInsert(t);
    const p = await seedParallel(t, insert, "P");
    const ids = await seedCards(t, p, count, extra);
    return { t, insert, p, ids };
  }

  test.each([0, 15, 16, 17])("a collected card at index %i: collected, every card still counted as linked", async (at) => {
    const { t, p, ids } = await setup(40, linkedAfter(0));
    await collect(t, ids[at]);
    await expectPage(t, p, { collected: true, cards: 40, linked: { bsc: 40, sportlots: 40 } });
  });

  test("scans on a card after the first collected one do not set blockedReason", async () => {
    const { t, p, ids } = await setup();
    await collect(t, ids[2]);
    await photo(t, ids[18]);
    await t.run((ctx) => ctx.db.patch(ids[5], SCAN));
    await expectPage(t, p, { collected: true });
    const got = await t.run((ctx) =>
      ctx.runQuery(internal.parallelChecklistBuild.checkParallelBuildBlocksPage, { parallelId: p, cursor: null }),
    );
    expect(got.blockedReason).toBeUndefined();
  });

  test("a cross-listing after the first collected card does not set blockedReason", async () => {
    const { t, insert, p, ids } = await setup();
    await collect(t, ids[16]);
    await crossList(t, insert, ids[17]);
    await expectPage(t, p, { collected: true });
    expect(
      (await t.run((ctx) =>
        ctx.runQuery(internal.parallelChecklistBuild.checkParallelBuildBlocksPage, { parallelId: p, cursor: null }),
      )).blockedReason,
    ).toBeUndefined();
  });

  test("scans on the collected card itself still set blockedReason", async () => {
    const { t, p, ids } = await setup();
    await t.run((ctx) => ctx.db.patch(ids[3], SCAN));
    await collect(t, ids[3]);
    await expectPage(t, p, { blockedReason: BLOCKED_SCANS, collected: true });
  });

  test("a cross-listing before scans: the first card with a reason decides, so cross-listed", async () => {
    const { t, insert, p, ids } = await setup();
    await crossList(t, insert, ids[1]);
    await t.run((ctx) => ctx.db.patch(ids[20], SCAN));
    await expectPage(t, p, { blockedReason: BLOCKED_CROSS_LISTED, collected: false });
  });

  test("scans before a cross-listing: scans", async () => {
    const { t, insert, p, ids } = await setup();
    await photo(t, ids[1]);
    await crossList(t, insert, ids[20]);
    await expectPage(t, p, { blockedReason: BLOCKED_SCANS, collected: false });
  });

  test("scans and a cross-listing on one card: scans preferred on that card", async () => {
    const { t, insert, p, ids } = await setup();
    await crossList(t, insert, ids[6]);
    await photo(t, ids[6]);
    await expectPage(t, p, { blockedReason: BLOCKED_SCANS });
  });

  test("a clean page: nothing blocked, nothing collected", async () => {
    const { t, p } = await setup(40, linkedAfter(30));
    await expectPage(t, p, { collected: false, cards: 40, linked: { bsc: 10, sportlots: 10 } });
  });
});
