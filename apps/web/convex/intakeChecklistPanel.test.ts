/**
 * NEO-939 — the lists beside a wide-pick run: a box run's checklists and their
 * cards in stock inside the pick, a binder run's saved cards, and the
 * checklists still needing a common price. All of it the caller's own.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { insertTestCard } from "../lib/testing/card-row";
import {
  PANEL_COUNT_LINES,
  PANEL_PAGE_CHECKLISTS,
  PANEL_PAGE_SCAN,
  PANEL_PINNED_PAGE_LINES,
} from "./intakeChecklistPanel";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "user_panelMe000001" };
const THEM = { subject: "user_panelThem00002" };

type Scope = NonNullable<Doc<"intakeRuns">["scope"]>;
type Level = Doc<"selectorOptions">["level"];
type Home = Id<"collectionContainers">;

/**
 * The collection fixture (2024 Topps Chrome: Base, the insert Future Stars,
 * the parallel type's Gold Refractor), with a parallel under Future Stars, a
 * second sport, and ME's two boxes and binder beside THEM's box.
 */
async function world() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);

  const row = (level: Level, value: string, parentId?: Id<"selectorOptions">) =>
    t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        platformData: {},
        children: [],
        lastUpdated: 0,
        ...(parentId ? { parentId } : {}),
      } as never),
    ) as Promise<Id<"selectorOptions">>;

  const card = (variantId: Id<"selectorOptions">, cardNumber: string, cardName: string, sortOrder = 0) =>
    t.run((ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: variantId,
        cardNumber,
        cardName,
        platformData: {},
        sortOrder,
        lastUpdated: 0,
      } as never),
    ) as Promise<Id<"cardChecklist">>;

  const blueId = await row("parallel", "Blue", fx.futureStarsId);
  const blueCard = await card(blueId, "FS-1", "Doc Gooden");

  const footballId = await row("sport", "Football");
  const fbYear = await row("year", "2024", footballId);
  const fbMaker = await row("manufacturer", "Gridco", fbYear);
  const fbSet = await row("setName", "Gridco Prime", fbMaker);
  const fbBase = await row("variantType", "Base", fbSet);
  const fbCard = await card(fbBase, "1", "Pat Example");

  const home = (ownerId: string, kind: "box" | "binder", name: string) =>
    t.run((ctx) =>
      ctx.db.insert("collectionContainers", { ownerId, kind, name, lastUpdated: 0 }),
    ) as Promise<Home>;
  const boxId = await home(ME.subject, "box", "Sale box");
  const box2Id = await home(ME.subject, "box", "Show box");
  const binderId = await home(ME.subject, "binder", "Keepers");
  const theirBoxId = await home(THEM.subject, "box", "Their box");

  /** A copy line, placed by the card's own row and the set above it. */
  const copy = (
    cardId: Id<"cardChecklist">,
    homeId: Home,
    quantity = 1,
    ownerId: string = ME.subject,
  ) =>
    t.run(async (ctx) => {
      const variantId = (await ctx.db.get(cardId))!.selectorOptionId;
      let cursor: Id<"selectorOptions"> | undefined = variantId;
      let setId: Id<"selectorOptions"> | undefined;
      while (cursor) {
        const at: Doc<"selectorOptions"> | null = await ctx.db.get(cursor);
        if (at?.level === "setName") setId = at._id;
        cursor = at?.parentId;
      }
      return await ctx.db.insert("collectionCopies", {
        ownerId,
        cardId,
        variantId,
        setId,
        homeId,
        quantity,
        lastUpdated: 0,
      });
    });

  const run = (opts: { scope?: Scope; variantId?: Id<"selectorOptions">; homeId?: Home; userId?: string }) =>
    t.run((ctx) =>
      ctx.db.insert("intakeRuns", {
        userId: opts.userId ?? ME.subject,
        jobId: "job-panel",
        homeId: opts.homeId ?? boxId,
        ...(opts.scope ? { scope: opts.scope } : {}),
        ...(opts.variantId ? { variantId: opts.variantId } : {}),
        createdAt: 0,
        lastActivityAt: 0,
      }),
    ) as Promise<Id<"intakeRuns">>;

  let scans = 0;
  /** A match row of the run, as a check or a save leaves it. */
  const match = (runId: Id<"intakeRuns">, fields: Partial<Doc<"intakeMatches">>) => {
    const i = scans++;
    return t.run(async (ctx) => {
      const pairId = await ctx.db.insert("placeholderPairs", {
        jobId: "job-panel",
        userId: ME.subject,
        frontIndex: 2 * i,
        backIndex: 2 * i + 1,
        confidence: "side-only",
        mechanism: "manual",
        score: 0,
      });
      return await ctx.db.insert("intakeMatches", {
        runId,
        userId: ME.subject,
        pairId,
        frontIndex: 2 * i,
        backIndex: 2 * i + 1,
        readKey: String(i),
        confidence: 97,
        band: "matched",
        reason: "numberAndPlayer",
        candidates: [],
        variations: [],
        ...fields,
      });
    });
  };

  return {
    t, fx, row, card, copy, run, match, home,
    blueId, blueCard, footballId, fbSet, fbBase, fbCard,
    boxId, box2Id, binderId, theirBoxId,
    me: t.withIdentity(ME),
    them: t.withIdentity(THEM),
  };
}
type World = Awaited<ReturnType<typeof world>>;

const rowScope = (rowId: Id<"selectorOptions">): Scope => ({ kind: "row", rowId });
const first = (numItems = 100) => ({ numItems, cursor: null as string | null });

/** Every page of a paged read, and how many calls it took. */
async function drain<T>(
  read: (paginationOpts: ReturnType<typeof first>) => Promise<{
    page: T[];
    isDone: boolean;
    continueCursor: string;
    state: string;
  }>,
  numItems = 100,
) {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let calls = 1; calls < 200; calls++) {
    const out: Awaited<ReturnType<typeof read>> = await read({ numItems, cursor });
    items.push(...out.page);
    if (out.isDone) return { items, calls, state: out.state };
    cursor = out.continueCursor;
  }
  throw new Error("paging never finished");
}

const checklists = (w: World, runId: Id<"intakeRuns">, numItems = 100) =>
  drain((paginationOpts) => w.me.query(api.intakeChecklistPanel.stockChecklists, { runId, paginationOpts }), numItems);

/** The listed checklists' own rows, by variant id. */
async function listed(w: World, runId: Id<"intakeRuns">, numItems = 100) {
  const { items } = await checklists(w, runId, numItems);
  return items.map((c) => c.variant._id).sort();
}
const ids = (...list: Id<"selectorOptions">[]) => [...list].sort();

const section = (w: World, runId: Id<"intakeRuns">, variantId: Id<"selectorOptions">, numItems = 100) =>
  drain(
    (paginationOpts) =>
      w.me.query(api.intakeChecklistPanel.stockSectionCards, { runId, variantId, paginationOpts }),
    numItems,
  );

/** One card of each checklist of the fixture, in ME's box. */
async function stockAll(w: World) {
  await w.copy(w.fx.gooden1, w.boxId);
  await w.copy(w.fx.futureStar, w.boxId);
  await w.copy(w.blueCard, w.boxId);
  await w.copy(w.fx.gold1, w.box2Id);
  await w.copy(w.fbCard, w.boxId);
}

describe("who may read the panels", () => {
  test("signed out and another collector get nothing from any of the four", async () => {
    const w = await world();
    await w.copy(w.fx.gooden1, w.boxId);
    const boxRun = await w.run({ scope: { kind: "any" } });
    const binderRun = await w.run({ scope: { kind: "any" }, homeId: w.binderId });
    const line = await w.copy(w.fx.strawberry2, w.binderId);
    await w.match(binderRun, { cardId: w.fx.strawberry2, savedAt: 1, savedCopyId: line });
    await w.match(boxRun, { cardId: w.fx.gooden1 });
    const gone = { page: [], isDone: true, continueCursor: "", state: "gone" };
    for (const who of [w.t, w.them]) {
      const paginationOpts = first();
      expect(await who.query(api.intakeChecklistPanel.stockChecklists, { runId: boxRun, paginationOpts })).toEqual(gone);
      expect(
        await who.query(api.intakeChecklistPanel.stockSectionCards, { runId: boxRun, variantId: w.fx.baseId, paginationOpts }),
      ).toEqual(gone);
      expect(await who.query(api.intakeChecklistPanel.savedRunCards, { runId: binderRun, paginationOpts })).toEqual(gone);
      expect(await who.query(api.intakeChecklistPanel.runCommonPrices, { runId: boxRun, paginationOpts })).toEqual(gone);
    }
  });

  test("a single-checklist run is not a wide run, whichever home", async () => {
    const w = await world();
    await w.copy(w.fx.gooden1, w.boxId);
    const boxRun = await w.run({ variantId: w.fx.baseId });
    const binderRun = await w.run({ variantId: w.fx.baseId, homeId: w.binderId });
    const notWide = { page: [], isDone: true, continueCursor: "", state: "notWide" };
    const paginationOpts = first();
    expect(await w.me.query(api.intakeChecklistPanel.stockChecklists, { runId: boxRun, paginationOpts })).toEqual(notWide);
    expect(
      await w.me.query(api.intakeChecklistPanel.stockSectionCards, { runId: boxRun, variantId: w.fx.baseId, paginationOpts }),
    ).toEqual(notWide);
    expect(await w.me.query(api.intakeChecklistPanel.savedRunCards, { runId: binderRun, paginationOpts })).toEqual(notWide);
    expect(await w.me.query(api.intakeChecklistPanel.runCommonPrices, { runId: boxRun, paginationOpts })).toEqual(notWide);
  });

  test("box reads answer a binder run with nothing, and the reverse", async () => {
    const w = await world();
    const boxRun = await w.run({ scope: { kind: "any" } });
    const binderRun = await w.run({ scope: { kind: "any" }, homeId: w.binderId });
    const paginationOpts = first();
    const states = await Promise.all([
      w.me.query(api.intakeChecklistPanel.stockChecklists, { runId: binderRun, paginationOpts }),
      w.me.query(api.intakeChecklistPanel.stockSectionCards, { runId: binderRun, variantId: w.fx.baseId, paginationOpts }),
      w.me.query(api.intakeChecklistPanel.runCommonPrices, { runId: binderRun, paginationOpts }),
      w.me.query(api.intakeChecklistPanel.savedRunCards, { runId: boxRun, paginationOpts }),
    ]);
    for (const out of states) expect(out).toMatchObject({ page: [], isDone: true, state: "wrongHome" });
  });
});

describe("a box run's checklists in stock", () => {
  test("any sport lists every boxed checklist, with its title path and counts", async () => {
    const w = await world();
    await stockAll(w);
    await w.copy(w.fx.gooden1, w.box2Id, 3);
    await w.copy(w.fx.strawberry2, w.boxId, 2);
    const { items } = await checklists(w, await w.run({ scope: { kind: "any" } }));
    expect(items.map((c) => c.variant._id).sort()).toEqual(
      ids(w.fx.baseId, w.fx.futureStarsId, w.blueId, w.fx.goldId, w.fbBase),
    );
    expect(items.find((c) => c.variant._id === w.fx.baseId)).toMatchObject({
      set: { name: "Topps Chrome", season: "2024", sport: { name: "Baseball" }, manufacturer: { name: "Topps" } },
      variant: { name: "Base", kind: "base" },
      cards: 2,
      copies: 6,
      countCapped: false,
    });
    expect(items.find((c) => c.variant._id === w.blueId)).toMatchObject({
      variant: { name: "Blue", insert: { name: "Future Stars" } },
      cards: 1,
      copies: 1,
    });
  });

  test("each kind of pick keeps what is under it", async () => {
    const w = await world();
    await stockAll(w);
    const chrome = ids(w.fx.baseId, w.fx.futureStarsId, w.blueId, w.fx.goldId);
    const under = async (rowId: Id<"selectorOptions">) => listed(w, await w.run({ scope: rowScope(rowId) }));
    expect(await under(w.fx.sportId)).toEqual(chrome);
    expect(await under(w.fx.yearId)).toEqual(chrome);
    expect(await under(w.fx.toppsId)).toEqual(chrome);
    expect(await under(w.fx.setId)).toEqual(chrome);
    expect(await under(w.footballId)).toEqual([w.fbBase]);
    expect(await under(w.fbSet)).toEqual([w.fbBase]);
    // An insert is itself and its parallels.
    expect(await under(w.fx.futureStarsId)).toEqual(ids(w.fx.futureStarsId, w.blueId));
    expect(await under(w.fx.insertsTypeId)).toEqual(ids(w.fx.futureStarsId, w.blueId));
    expect(await under(w.blueId)).toEqual([w.blueId]);
    expect(await under(w.fx.set86Id)).toEqual([]);
  });

  test("binder lines, sold or removed lines, private cards and other owners are not stock", async () => {
    const w = await world();
    await w.copy(w.fx.gooden1, w.binderId);
    await w.copy(w.fx.futureStar, w.theirBoxId, 1, THEM.subject);
    const sold = await w.copy(w.fx.gold1, w.boxId);
    await w.t.run((ctx) => ctx.db.delete(sold));
    // The collector's own private card: a box line with no set or variant.
    await w.me.mutation(api.collectionRequests.requestCard, {
      setId: w.fx.setId,
      variantId: w.fx.baseId,
      cardNumber: "#7",
      player: "Pat Example",
    });
    await w.t.run(async (ctx) => {
      const mine = (await ctx.db.query("privateCards").first())!;
      await ctx.db.insert("collectionCopies", {
        ownerId: ME.subject,
        cardId: mine._id,
        homeId: w.boxId,
        quantity: 1,
        lastUpdated: 0,
      });
    });
    await w.copy(w.fbCard, w.boxId);
    expect(await listed(w, await w.run({ scope: { kind: "any" } }))).toEqual([w.fbBase]);
  });

  test("a collector with no box has nothing", async () => {
    const w = await world();
    await w.copy(w.fx.gooden1, w.binderId);
    await w.t.run(async (ctx) => {
      await ctx.db.delete(w.boxId);
      await ctx.db.delete(w.box2Id);
      await ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "box", name: "Gone soon", lastUpdated: 0 });
    });
    const [only] = await w.t.run((ctx) =>
      ctx.db
        .query("collectionContainers")
        .withIndex("by_owner_and_system", (q) => q.eq("ownerId", ME.subject))
        .filter((q) => q.eq(q.field("kind"), "box"))
        .collect(),
    );
    const runId = await w.run({ scope: { kind: "any" }, homeId: only._id });
    expect(await checklists(w, runId)).toEqual({ items: [], calls: 1, state: "ok" });
  });

  test("pages hold the number asked and repeat nothing", async () => {
    const w = await world();
    await stockAll(w);
    const runId = await w.run({ scope: { kind: "any" } });
    const one = await w.me.query(api.intakeChecklistPanel.stockChecklists, { runId, paginationOpts: first(2) });
    expect(one.page).toHaveLength(2);
    expect(one.isDone).toBe(false);
    const all = await checklists(w, runId, 2);
    expect(new Set(all.items.map((c) => c.variant._id)).size).toBe(5);
    expect(all.items).toHaveLength(5);
  });

  test("a pinned page takes in a checklist stocked inside it since", async () => {
    const w = await world();
    await w.copy(w.fx.gooden1, w.boxId);
    await w.copy(w.fx.gold1, w.boxId);
    await w.copy(w.fbCard, w.boxId);
    const runId = await w.run({ scope: { kind: "any" } });
    const read = (paginationOpts: ReturnType<typeof first> & { endCursor?: string }) =>
      w.me.query(api.intakeChecklistPanel.stockChecklists, { runId, paginationOpts });
    const page1 = await read(first(3));
    const pinned = { ...first(3), endCursor: page1.continueCursor };
    await w.copy(w.fx.futureStar, w.boxId);
    const again = await read(pinned);
    expect(again.page.map((c) => c.variant._id)).toContain(w.fx.futureStarsId);
    const rest = await read({ numItems: 10, cursor: again.continueCursor });
    const seen = [...again.page, ...rest.page].map((c) => c.variant._id);
    expect(seen.sort()).toEqual(ids(w.fx.baseId, w.fx.futureStarsId, w.fx.goldId, w.fbBase));
    expect(again.continueCursor).toBe(page1.continueCursor);
  });

  test("a page ends on the lines it read, and past the cap the counts are at least", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      for (let i = 0; i < PANEL_COUNT_LINES + 1; i++) {
        await ctx.db.insert("collectionCopies", {
          ownerId: ME.subject,
          cardId: w.fx.gooden1,
          variantId: w.fx.baseId,
          setId: w.fx.setId,
          homeId: i % 2 === 0 ? w.boxId : w.box2Id,
          quantity: 1,
          lastUpdated: 0,
        });
      }
    });
    await w.copy(w.fx.gold1, w.boxId);
    const runId = await w.run({ scope: rowScope(w.fx.setId) });
    const page1 = await w.me.query(api.intakeChecklistPanel.stockChecklists, { runId, paginationOpts: first() });
    expect(page1.page).toHaveLength(1);
    expect(page1.isDone).toBe(false);
    expect(page1.page[0]).toMatchObject({ cards: 1, copies: PANEL_COUNT_LINES, countCapped: true });
    expect(await listed(w, runId)).toEqual(ids(w.fx.baseId, w.fx.goldId));
  });

  test("a pinned page grown past its lines asks to be split, and the halves hold it all", async () => {
    const w = await world();
    await w.copy(w.fx.gooden1, w.boxId);
    await w.copy(w.fx.futureStar, w.boxId);
    await w.copy(w.fx.gold1, w.boxId);
    await w.copy(w.fbCard, w.boxId);
    const runId = await w.run({ scope: { kind: "any" } });
    type Opts = ReturnType<typeof first> & { endCursor?: string };
    const read = (paginationOpts: Opts) =>
      w.me.query(api.intakeChecklistPanel.stockChecklists, { runId, paginationOpts });
    const before = await read(first());
    expect(before.isDone).toBe(true);
    const pinned = { ...first(), endCursor: before.continueCursor };
    // Every checklist grows past the lines counted for one.
    for (const cardId of [w.fx.gooden1, w.fx.futureStar, w.fx.gold1, w.fbCard]) {
      await w.t.run(async (ctx) => {
        const line = (await ctx.db
          .query("collectionCopies")
          .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ME.subject).eq("cardId", cardId))
          .first())!;
        const { _id, _creationTime, ...fields } = line;
        void _id;
        void _creationTime;
        for (let i = 0; i < PANEL_COUNT_LINES + 1; i++) await ctx.db.insert("collectionCopies", fields);
      });
    }
    expect(4 * (PANEL_COUNT_LINES + 1)).toBeGreaterThan(PANEL_PINNED_PAGE_LINES);
    const grown = await read(pinned);
    expect(grown.pageStatus).toBe("SplitRequired");
    expect(grown.continueCursor).toBe(before.continueCursor);
    const halves = [
      await read({ ...first(), endCursor: grown.splitCursor! }),
      await read({ numItems: 100, cursor: grown.splitCursor!, endCursor: grown.continueCursor }),
    ];
    const seen = halves.flatMap((h) => h.page.map((c) => c.variant._id));
    for (const half of halves) expect(half.pageStatus).not.toBe("SplitRequired");
    expect(seen.sort()).toEqual(ids(w.fx.baseId, w.fx.futureStarsId, w.fx.goldId, w.fbBase));
  });

  test("one checklist read again on its own, after a save", async () => {
    const w = await world();
    const line = await w.copy(w.fx.gooden1, w.boxId, 2);
    await w.copy(w.fx.strawberry2, w.box2Id);
    const runId = await w.run({ scope: rowScope(w.fx.setId) });
    const one = (variantId: string) =>
      w.me.query(api.intakeChecklistPanel.stockChecklist, { runId, variantId });
    const { items } = await checklists(w, runId);
    expect(await one(w.fx.baseId)).toEqual({ state: "ok", entry: items[0] });
    expect((await one(w.fx.baseId)).entry).toMatchObject({ cards: 2, copies: 3 });
    // Outside the pick, not a row, or nothing boxed left.
    expect(await one(w.fbBase)).toEqual({ state: "ok", entry: null });
    expect(await one("nonsense")).toEqual({ state: "ok", entry: null });
    await w.t.run(async (ctx) => {
      await ctx.db.delete(line);
    });
    expect((await one(w.fx.baseId)).entry).toMatchObject({ cards: 1, copies: 1 });
    expect(await one(w.fx.futureStarsId)).toEqual({ state: "ok", entry: null });
  });

  test("many checklists outside the pick come back as empty pages, not one big read", async () => {
    const w = await world();
    for (let i = 0; i < PANEL_PAGE_SCAN + PANEL_PAGE_CHECKLISTS; i++) {
      const variantId = await w.row("variantType", "Base", w.fbSet);
      await w.copy(await w.card(variantId, String(i), "Pat Example"), w.boxId);
    }
    const runId = await w.run({ scope: rowScope(w.fx.sportId) });
    const none = await checklists(w, runId);
    expect(none.items).toEqual([]);
    expect(none.calls).toBeGreaterThan(1);
    await w.copy(w.fx.gooden1, w.boxId);
    expect(await listed(w, runId)).toEqual([w.fx.baseId]);
  });

  test("another collector's cursor reaches nothing of theirs", async () => {
    const w = await world();
    await w.copy(w.fx.gooden1, w.boxId);
    await w.copy(w.fbCard, w.boxId);
    await w.copy(w.fx.gold1, w.theirBoxId, 1, THEM.subject);
    await w.copy(w.fx.futureStar, w.theirBoxId, 1, THEM.subject);
    const theirs = await w.run({ scope: { kind: "any" }, userId: THEM.subject, homeId: w.theirBoxId });
    const mine = await w.run({ scope: { kind: "any" } });
    const their = await w.them.query(api.intakeChecklistPanel.stockChecklists, {
      runId: theirs,
      paginationOpts: first(1),
    });
    const crossed = await w.me.query(api.intakeChecklistPanel.stockChecklists, {
      runId: mine,
      paginationOpts: { numItems: 100, cursor: their.continueCursor },
    });
    for (const entry of crossed.page) expect([w.fx.baseId, w.fbBase]).toContain(entry.variant._id);
  });
});

describe("one checklist's cards in stock", () => {
  test("each card once with all its box lines, never a binder's, however small the pages", async () => {
    const w = await world();
    await w.copy(w.fx.gooden1, w.binderId, 9);
    const a = await w.copy(w.fx.gooden1, w.boxId, 1);
    await w.copy(w.fx.strawberry2, w.boxId, 2);
    const b = await w.copy(w.fx.gooden1, w.box2Id, 4);
    await w.copy(w.fx.gold1, w.boxId);
    const runId = await w.run({ scope: { kind: "any" } });
    for (const numItems of [1, 100]) {
      const { items } = await section(w, runId, w.fx.baseId, numItems);
      expect(items.map((i) => i.card._id).sort()).toEqual([w.fx.gooden1, w.fx.strawberry2].sort());
      const gooden = items.find((i) => i.card._id === w.fx.gooden1)!;
      expect(gooden.copies.map((c) => c._id)).toEqual([a, b]);
      expect(gooden.card).toMatchObject({
        cardNumber: "1",
        set: { name: "Topps Chrome" },
        variant: { name: "Base" },
      });
    }
  });

  test("a card with no box line left is gone", async () => {
    const w = await world();
    const sold = await w.copy(w.fx.gooden1, w.boxId);
    await w.copy(w.fx.gooden1, w.binderId);
    await w.copy(w.fx.strawberry2, w.boxId);
    await w.t.run((ctx) => ctx.db.delete(sold));
    const { items } = await section(w, await w.run({ scope: { kind: "any" } }), w.fx.baseId);
    expect(items.map((i) => i.card._id)).toEqual([w.fx.strawberry2]);
  });

  test("a checklist outside the pick, or a bad id, is empty", async () => {
    const w = await world();
    await stockAll(w);
    const runId = await w.run({ scope: rowScope(w.fx.futureStarsId) });
    expect((await section(w, runId, w.fx.futureStarsId)).items).toHaveLength(1);
    expect((await section(w, runId, w.blueId)).items).toHaveLength(1);
    for (const outside of [w.fx.baseId, w.fx.goldId, w.fbBase, "nope" as Id<"selectorOptions">]) {
      expect(await section(w, runId, outside)).toMatchObject({ items: [], state: "ok" });
    }
  });
});

describe("one card read again on its own", () => {
  test("a box card as its section lists it, and null once nothing of it is boxed", async () => {
    const w = await world();
    const line = await w.copy(w.fx.gooden1, w.boxId, 1);
    await w.copy(w.fx.gooden1, w.box2Id, 4);
    await w.copy(w.fx.gooden1, w.binderId, 9);
    const runId = await w.run({ scope: rowScope(w.fx.setId) });
    const one = (cardId: string) => w.me.query(api.intakeChecklistPanel.stockCard, { runId, cardId });
    const { items } = await section(w, runId, w.fx.baseId);
    expect(await one(w.fx.gooden1)).toEqual({ state: "ok", row: items[0] });
    expect(items[0].copies[0]._id).toBe(line);
    expect(await one(w.fbCard)).toEqual({ state: "ok", row: null });
    expect(await one("nonsense")).toEqual({ state: "ok", row: null });
    expect(await one(w.fx.strawberry2)).toEqual({ state: "ok", row: null });
  });

  test("a binder pair as the saved list gives it", async () => {
    const w = await world();
    const runId = await w.run({ scope: { kind: "any" }, homeId: w.binderId });
    const line = await w.copy(w.fx.gooden1, w.binderId, 2);
    const saved = await w.match(runId, { cardId: w.fx.gooden1, savedAt: 1, savedCopyId: line });
    const open = await w.match(runId, { cardId: w.fx.strawberry2 });
    const pairOf = (matchId: Id<"intakeMatches">) => w.t.run(async (ctx) => (await ctx.db.get(matchId))!.pairId);
    const one = async (matchId: Id<"intakeMatches">) =>
      w.me.query(api.intakeChecklistPanel.savedRunCard, { runId, pairId: await pairOf(matchId) });
    const { items } = await drain((paginationOpts) =>
      w.me.query(api.intakeChecklistPanel.savedRunCards, { runId, paginationOpts }),
    );
    expect(await one(saved)).toEqual({ state: "ok", row: items[0] });
    expect(await one(open)).toEqual({ state: "ok", row: null });
    // Another run of mine does not answer for this pair.
    const other = await w.run({ scope: { kind: "any" }, homeId: w.binderId });
    expect(
      await w.me.query(api.intakeChecklistPanel.savedRunCard, { runId: other, pairId: await pairOf(saved) }),
    ).toEqual({ state: "ok", row: null });
  });
});

describe("a binder run's saved cards", () => {
  test("only what this run saved and still holds in a binder, with its binder lines", async () => {
    const w = await world();
    const runId = await w.run({ scope: rowScope(w.fx.sportId), homeId: w.binderId });
    const otherRun = await w.run({ scope: rowScope(w.fx.sportId), homeId: w.binderId });

    const older = await w.copy(w.fx.gooden1, w.binderId, 1);
    await w.copy(w.fx.gooden1, w.boxId, 5);
    const saved = await w.copy(w.fx.gooden1, w.binderId, 1);
    const second = await w.copy(w.fx.gooden1, w.binderId, 1);
    const removed = await w.copy(w.fx.strawberry2, w.binderId);
    await w.t.run((ctx) => ctx.db.delete(removed));
    const boxed = await w.copy(w.fx.gold1, w.boxId);
    const elsewhereRun = await w.copy(w.fx.futureStar, w.binderId);
    await w.copy(w.fbCard, w.binderId);

    await w.match(runId, { cardId: w.fx.gooden1, savedAt: 1, savedCopyId: saved });
    await w.match(runId, { cardId: w.fx.gooden1, savedAt: 2, savedCopyId: second });
    await w.match(runId, { cardId: w.fx.strawberry2, savedAt: 3, savedCopyId: removed });
    await w.match(runId, { cardId: w.fx.gold1, savedAt: 4, savedCopyId: boxed });
    await w.match(runId, { cardId: w.blueCard });
    await w.match(otherRun, { cardId: w.fx.futureStar, savedAt: 5, savedCopyId: elsewhereRun });

    const read = (paginationOpts: ReturnType<typeof first>) =>
      w.me.query(api.intakeChecklistPanel.savedRunCards, { runId, paginationOpts });
    const { items } = await drain(read);
    expect(items.map((i) => i.card._id)).toEqual([w.fx.gooden1]);
    expect(items[0].copies.map((c) => c._id).sort()).toEqual([older, saved, second].sort());
    expect(items[0].card.variant).toMatchObject({ _id: w.fx.baseId });

    // Across pages the same card can come again: the client keys by card.
    const paged = await drain(read, 1);
    expect(new Set(paged.items.map((i) => i.card._id))).toEqual(new Set([w.fx.gooden1]));
  });

  test("NEO-974: a split save shows while either of its two lines is in a binder", async () => {
    const w = await world();
    const runId = await w.run({ scope: rowScope(w.fx.sportId), homeId: w.binderId });
    const filed = await w.copy(w.fx.gooden1, w.binderId, 1);
    const rest = await w.copy(w.fx.gooden1, w.binderId, 2);
    await w.match(runId, { cardId: w.fx.gooden1, savedAt: 1, savedCopyId: filed, savedRestCopyId: rest });
    const read = () => w.me.query(api.intakeChecklistPanel.savedRunCards, { runId, paginationOpts: first() });
    expect((await read()).page.map((i) => i.card._id)).toEqual([w.fx.gooden1]);
    await w.t.run((ctx) => ctx.db.delete(filed));
    const out = await read();
    expect(out.page.map((i) => i.card._id)).toEqual([w.fx.gooden1]);
    expect(out.page[0].copies.map((c) => c._id)).toEqual([rest]);
    await w.t.run((ctx) => ctx.db.delete(rest));
    expect((await read()).page).toEqual([]);
  });

  test("a saved line whose version changed shows as the card it is now", async () => {
    const w = await world();
    const runId = await w.run({ scope: { kind: "any" }, homeId: w.binderId });
    const saved = await w.copy(w.fx.gooden1, w.binderId);
    await w.match(runId, { cardId: w.fx.gooden1, savedAt: 1, savedCopyId: saved });
    await w.t.run((ctx) => ctx.db.patch(saved, { cardId: w.fx.gold1, variantId: w.fx.goldId }));
    const out = await w.me.query(api.intakeChecklistPanel.savedRunCards, { runId, paginationOpts: first() });
    expect(out.page.map((i) => i.card._id)).toEqual([w.fx.gold1]);
  });
});

describe("each list names its checklist as a match tile does", () => {
  test("in stock, one checklist again, saved in the run and its common price", async () => {
    const w = await world();
    await stockAll(w);
    const boxRun = await w.run({ scope: { kind: "any" } });
    const { items } = await checklists(w, boxRun);
    const titles = Object.fromEntries(items.map((c) => [c.variant._id, c.title]));
    expect(titles[w.fx.baseId]).toBe("2024 Topps Chrome Base");
    expect(titles[w.fx.goldId]).toBe("2024 Topps Chrome Gold Refractor");
    const again = await w.me.query(api.intakeChecklistPanel.stockChecklist, { runId: boxRun, variantId: w.fx.baseId });
    expect(again.entry?.title).toBe("2024 Topps Chrome Base");

    await w.match(boxRun, { cardId: w.fx.gooden1 });
    const prices = await w.me.query(api.intakeChecklistPanel.runCommonPrices, {
      runId: boxRun,
      paginationOpts: first(),
    });
    expect(prices.page.map((p) => p.title)).toEqual(["2024 Topps Chrome Base"]);

    const binderRun = await w.run({ scope: { kind: "any" }, homeId: w.binderId });
    const line = await w.copy(w.fx.gooden1, w.binderId);
    const matchId = await w.match(binderRun, { cardId: w.fx.gooden1, savedAt: 1, savedCopyId: line });
    const saved = await w.me.query(api.intakeChecklistPanel.savedRunCards, {
      runId: binderRun,
      paginationOpts: first(),
    });
    expect(saved.page.map((r) => r.title)).toEqual(["2024 Topps Chrome Base"]);
    const pairId = await w.t.run(async (ctx) => (await ctx.db.get(matchId))!.pairId);
    const one = await w.me.query(api.intakeChecklistPanel.savedRunCard, { runId: binderRun, pairId });
    expect(one.row?.title).toBe("2024 Topps Chrome Base");
  });
});

describe("a box run's common prices", () => {
  const listed = async (w: World, runId: Id<"intakeRuns">, numItems = 100) => {
    const { items } = await drain(
      (paginationOpts) => w.me.query(api.intakeChecklistPanel.runCommonPrices, { runId, paginationOpts }),
      numItems,
    );
    const counts = new Map<string, number>();
    for (const item of items) counts.set(item.variantId, (counts.get(item.variantId) ?? 0) + item.cards);
    const prices = new Map<string, number | null>(items.map((item) => [item.variantId, item.priceCents]));
    return { items, counts: Object.fromEntries(counts), prices: Object.fromEntries(prices) };
  };

  test("the unsaved matches' checklists, priced or not", async () => {
    const w = await world();
    const runId = await w.run({ scope: { kind: "any" } });
    await w.match(runId, { cardId: w.fx.gooden1 });
    await w.match(runId, { cardId: w.fx.strawberry2 });
    await w.match(runId, { cardId: w.fx.futureStar, band: "check", versionBand: "checkThis" });
    await w.match(runId, { cardId: w.fx.gold1 });
    await w.match(runId, { cardId: w.blueCard, setAside: true });
    await w.match(runId, { cardId: w.fbCard, savedAt: 1 });
    await w.match(runId, { band: "none", reason: "noMatch" });
    await w.t.run((ctx) =>
      ctx.db.insert("variantCommonPrices", {
        ownerId: ME.subject,
        variantId: w.fx.goldId,
        priceCents: 0,
        lastUpdated: 0,
      }),
    );

    const before = await listed(w, runId);
    expect(before.counts).toEqual({ [w.fx.baseId]: 2, [w.fx.futureStarsId]: 1, [w.fx.goldId]: 1 });
    // A price of nothing is a price: only an unset one is null.
    expect(before.prices).toEqual({ [w.fx.baseId]: null, [w.fx.futureStarsId]: null, [w.fx.goldId]: 0 });
    expect(before.items.find((i) => i.variantId === w.fx.baseId)).toMatchObject({
      set: { name: "Topps Chrome" },
      variant: { name: "Base" },
    });
    expect((await listed(w, runId, 1)).counts).toEqual(before.counts);

    await w.me.mutation(api.commonPrices.set, { variantId: w.fx.baseId, priceCents: 25 });
    expect((await listed(w, runId)).prices).toEqual({
      [w.fx.baseId]: 25,
      [w.fx.futureStarsId]: null,
      [w.fx.goldId]: 0,
    });
  });

  test("another collector's price does not stand in", async () => {
    const w = await world();
    const runId = await w.run({ scope: { kind: "any" } });
    await w.match(runId, { cardId: w.fx.gooden1 });
    await w.them.mutation(api.commonPrices.set, { variantId: w.fx.baseId, priceCents: 25 });
    expect((await listed(w, runId)).prices).toEqual({ [w.fx.baseId]: null });
  });
});

describe("one checklist's common price line", () => {
  const line = (w: World, variantId: string, who = w.me) =>
    who.query(api.intakeChecklistPanel.checklistCommonPrice, { variantId });

  test("names it as a match tile does, with the caller's own price or none", async () => {
    const w = await world();
    expect(await line(w, w.fx.baseId)).toMatchObject({
      variantId: w.fx.baseId,
      title: "2024 Topps Chrome Base",
      set: { name: "Topps Chrome" },
      variant: { name: "Base" },
      priceCents: null,
    });
    await w.them.mutation(api.commonPrices.set, { variantId: w.fx.baseId, priceCents: 99 });
    expect((await line(w, w.fx.baseId))?.priceCents).toBeNull();
    await w.me.mutation(api.commonPrices.set, { variantId: w.fx.baseId, priceCents: 25 });
    expect((await line(w, w.fx.baseId))?.priceCents).toBe(25);
    expect((await line(w, w.fx.baseId, w.them))?.priceCents).toBe(99);
  });

  test("nothing signed out, or for an id that is no checklist", async () => {
    const w = await world();
    expect(await w.t.query(api.intakeChecklistPanel.checklistCommonPrice, { variantId: w.fx.baseId })).toBeNull();
    expect(await line(w, "nonsense")).toBeNull();
    expect(await line(w, w.boxId)).toBeNull();
    const sport = await w.t.run(async (ctx) =>
      (await ctx.db.query("selectorOptions").collect()).find((row) => row.level === "sport")!._id,
    );
    expect(await line(w, sport)).toBeNull();
  });
});
