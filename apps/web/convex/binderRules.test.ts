/**
 * NEO-362 — smart binders (`convex/binderRules.ts`) and a binder's settings
 * (`collectionContainers.setSettings`, `setRule`, `relayPockets`): a rule
 * names NB ids only, Find cards never moves anything on its own, a decline
 * can be taken back, empty slots stand for the cards a binder still needs,
 * and a visitor sees them only when the owner shares them.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema, { collectionRuleValidator } from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";
import { priceEveryVariant } from "../lib/testing/common-prices";
import type { Id } from "./_generated/dataModel";
import {
  FITS_WRITE_CONCURRENCY,
  FITS_WRITE_PAGE,
  FactReader,
  MAX_CANDIDATES,
  MAX_MATCH_CARDS, MAX_SUGGEST_CARDS,
  binderNeeds,
} from "./binderRules";
import { CatalogReader } from "./lib/catalogView";
import { setCardSecondaryPlayers } from "./cardSecondaryPlayers";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_me_001" };
const THEM = { subject: "collector_them_002" };
const ADMIN = { subject: "user_admin", role: "admin" };

/**
 * NEO-401: a smart binder's fits are computed by a SCHEDULED mutation
 * (`recomputeFits`), so every test runs on fake timers and `settle` drains
 * the scheduler before an empty-slots read.
 */
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function setup() {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  await priceEveryVariant(t, ME.subject); // NEO-844: a box takes a card only with its common price
  return { t, fx, me: t.withIdentity(ME), them: t.withIdentity(THEM) };
}
type S = Awaited<ReturnType<typeof setup>>;

const settle = (s: S) => s.t.finishAllScheduledFunctions(vi.runAllTimers);

const fitsOf = (s: S, binderId: Id<"collectionContainers">) =>
  s.t.run(async (ctx) =>
    ctx.db
      .query("collectionBinderFits")
      .withIndex("by_binder_order", (q) => q.eq("binderId", binderId))
      .collect(),
  );
const fitsStateOf = (s: S, binderId: Id<"collectionContainers">) =>
  s.t.run(async (ctx) =>
    ctx.db
      .query("collectionBinderFitsState")
      .withIndex("by_binder", (q) => q.eq("binderId", binderId))
      .unique(),
  );

const goodenRule = (s: S) => ({
  version: 1 as const,
  match: "all" as const,
  terms: [{ test: { kind: "player" as const, playerIds: [s.fx.goodenId] } }],
});

const smartBinder = async (s: S, rule: typeof collectionRuleValidator.type = goodenRule(s)) =>
  (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Doc", rule })).containerId;

const findAll = (s: S, containerId: Id<"collectionContainers">) =>
  s.me.query(api.binderRules.findCards, { containerId, paginationOpts: { numItems: 100, cursor: null } });

describe("a smart binder's rule", () => {
  test("is stored as ids and named for the cover; a binder with one is still a binder you file in", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    const listed = (await s.me.query(api.collectionContainers.list, {})).find((c) => c._id === id)!;
    expect(listed.rule).toEqual(goodenRule(s));
    expect(listed.ruleNames).toContainEqual({ id: s.fx.goodenId, name: "Dwight Gooden" });
    // It keeps pockets like any binder: a card added to it gets one.
    const { copyId } = await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.strawberry2,
      details: { homeId: id, quantity: 1 },
    });
    const row = await s.t.run(async (ctx) => ctx.db.get(copyId as Id<"collectionCopies">));
    expect(row?.slot).toBe(0);
  });

  test('names a set as its cards\' titles do: brand once, never "Topps Topps Chrome"', async () => {
    const s = await setup();
    // A set whose name doesn't carry its brand, beside the fixture's
    // "Topps Chrome": the brand is put in front once, never twice (NEO-527).
    const cosmicId = await s.t.run(async (ctx) => {
      const id = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Cosmic",
        platformData: {},
        isCustom: false,
        children: [],
        parentId: s.fx.toppsId,
        lastUpdated: 1_700_000_000_000,
      } as never);
      const topps = await ctx.db.get(s.fx.toppsId);
      await ctx.db.patch(s.fx.toppsId, { children: [...(topps?.children ?? []), id] });
      return id;
    });
    const rule = {
      version: 1 as const,
      match: "any" as const,
      terms: [{ test: { kind: "set" as const, setIds: [s.fx.setId, cosmicId] } }],
    };
    const id = await smartBinder(s, rule);
    const listed = (await s.me.query(api.collectionContainers.list, {})).find((c) => c._id === id)!;
    const named = Object.fromEntries((listed.ruleNames ?? []).map((n) => [n.id, n.name]));
    expect(named[s.fx.setId]).toBe("2024 Topps Chrome");
    expect(named[cosmicId]).toBe("2024 Topps Cosmic");
  });

  test("refuses a rule with nothing to include, a wrong kind of id, and Main", async () => {
    const s = await setup();
    await expect(
      s.me.mutation(api.collectionContainers.create, {
        kind: "binder",
        name: "Not",
        rule: { version: 1, match: "all", terms: [{ negate: true, test: { kind: "hallOfFame" } }] },
      }),
    ).rejects.toThrow(/what to include/);
    await expect(
      s.me.mutation(api.collectionContainers.create, {
        kind: "binder",
        name: "Wrong",
        rule: { version: 1, match: "all", terms: [{ test: { kind: "set", setIds: [s.fx.sportId] } }] },
      }),
    ).rejects.toThrow();
    const { mainId } = await s.me.mutation(api.collectionContainers.ensureSystem, {});
    await expect(
      s.me.mutation(api.collectionContainers.setRule, { containerId: mainId, rule: goodenRule(s) }),
    ).rejects.toThrow();
  });

  test.each([
    [
      "player",
      "players",
      (s: S) => ({ test: { kind: "player" as const, playerIds: [s.fx.goodenId] } }),
      (s: S) => s.fx.goodenId as Id<"players">,
      "One of the rule's players isn't in Neon Binder anymore. Pick them again.",
    ],
    [
      "team",
      "teams",
      (s: S) => ({ test: { kind: "team" as const, teamIds: [s.fx.metsId] } }),
      (s: S) => s.fx.metsId as Id<"teams">,
      "One of the rule's teams isn't in Neon Binder anymore. Pick it again.",
    ],
    [
      "brand",
      "selectorOptions",
      (s: S) => ({ test: { kind: "brand" as const, brandIds: [s.fx.toppsId] } }),
      (s: S) => s.fx.toppsId as Id<"selectorOptions">,
      "One of the rule's brands isn't in Neon Binder anymore. Pick it again.",
    ],
  ])("refuses a rule that names a deleted %s, in the collector's words", async (_kind, _table, term, doomed, message) => {
    const s = await setup();
    const rule = { version: 1 as const, match: "all" as const, terms: [term(s)] };
    await s.t.run(async (ctx) => ctx.db.delete(doomed(s) as never));
    await expect(s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Gone", rule })).rejects.toThrow(message);
  });

  test("matchingCards says which cards fit, for the Checklists filter and outside-the-rule marks", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    const fits = await s.me.query(api.binderRules.matchingCards, {
      containerId: id,
      cardIds: [s.fx.gooden1, s.fx.strawberry2, s.fx.futureStar],
    });
    expect(fits.sort()).toEqual([s.fx.gooden1, s.fx.futureStar].sort());
  });

  test("not, numbered and rookie lines", async () => {
    const s = await setup();
    const id = await smartBinder(s, {
      version: 1,
      match: "all",
      terms: [
        { test: { kind: "player", playerIds: [s.fx.goodenId] } },
        { negate: true, test: { kind: "printRun", max: 99 } },
        { test: { kind: "feature", feature: "RC" } },
      ],
    });
    const fits = await s.me.query(api.binderRules.matchingCards, {
      containerId: id,
      cardIds: [s.fx.gooden1, s.fx.gold1, s.fx.futureStar],
    });
    // gold1 is /50 (left out); only #1 is a rookie card.
    expect(fits).toEqual([s.fx.gooden1]);
  });
});

describe("a tag mapped to RC (NEO-743, Jason 2026-12-08)", () => {
  test("the RC smart binder matches a card carrying the mapped tag, as it does a stored RC", async () => {
    const s = await setup();
    const id = await smartBinder(s, {
      version: 1,
      match: "all",
      terms: [{ test: { kind: "feature", feature: "RC" } }],
    });
    await s.t.run((ctx) => ctx.db.patch(s.fx.strawberry2, { attributes: ["ROO"] }));
    const ask = () =>
      s.me.query(api.binderRules.matchingCards, {
        containerId: id,
        cardIds: [s.fx.gooden1, s.fx.strawberry2],
      });
    // Unknown tag: only the stored RC fits.
    expect(await ask()).toEqual([s.fx.gooden1]);
    await s.t.run((ctx) =>
      ctx.db.insert("attributeTags", { token: "ROO", meaning: { kind: "chip", chip: "RC" }, lastUpdated: Date.now() }),
    );
    expect((await ask()).sort()).toEqual([s.fx.gooden1, s.fx.strawberry2].sort());
  });
});

describe("Find cards", () => {
  test("lists copies that fit anywhere else, never moves them, and a decline can be taken back", async () => {
    const s = await setup();
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 3 } });
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.strawberry2 });
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.futureStar });
    const id = await smartBinder(s);

    const first = await findAll(s, id);
    expect(first.page.map((c) => c.cardId).sort()).toEqual([s.fx.gooden1, s.fx.futureStar].sort());
    const here = await s.me.query(api.collection.copiesInContainer, {
      containerId: id,
      paginationOpts: { numItems: 50, cursor: null },
    });
    expect(here.page).toHaveLength(0);

    // Add one of the three: the rest stay where they were.
    const stack = first.page.find((c) => c.cardId === s.fx.gooden1)!;
    await s.me.mutation(api.collection.moveCopy, { copyId: stack._id, toHomeId: id, quantity: 1 });
    // NEO-925: the binder wants one copy by default, so the other two are no
    // longer offered; with more than one copy on, they are.
    expect((await findAll(s, id)).page.map((c) => c.cardId)).not.toContain(s.fx.gooden1);
    await s.me.mutation(api.collectionContainers.setSettings, { containerId: id, extraCopies: true });
    const after = await findAll(s, id);
    expect(after.page.find((c) => c.cardId === s.fx.gooden1)?.quantity).toBe(2);

    await s.me.mutation(api.binderRules.decline, { containerId: id, cardId: s.fx.futureStar });
    expect((await findAll(s, id)).page.map((c) => c.cardId)).not.toContain(s.fx.futureStar);
    const declined = await s.me.query(api.binderRules.declined, { containerId: id });
    expect(declined.map((d) => d.cardId)).toEqual([s.fx.futureStar]);

    await s.me.mutation(api.binderRules.undecline, { containerId: id, cardId: s.fx.futureStar });
    expect((await findAll(s, id)).page.map((c) => c.cardId)).toContain(s.fx.futureStar);
  });

  test("taking the rule off forgets its declines; another collector sees nothing", async () => {
    const s = await setup();
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.futureStar });
    const id = await smartBinder(s);
    await s.me.mutation(api.binderRules.decline, { containerId: id, cardId: s.fx.futureStar });
    expect(await s.them.query(api.binderRules.declined, { containerId: id })).toEqual([]);
    expect((await s.them.query(api.binderRules.findCards, { containerId: id, paginationOpts: { numItems: 10, cursor: null } })).page).toEqual([]);
    await expect(
      s.them.mutation(api.binderRules.decline, { containerId: id, cardId: s.fx.gooden1 }),
    ).rejects.toThrow();

    const { previous } = await s.me.mutation(api.collectionContainers.setRule, { containerId: id, rule: null });
    expect(previous).toEqual(goodenRule(s));
    const rows = await s.t.run(async (ctx) => ctx.db.query("collectionBinderDeclines").collect());
    expect(rows).toHaveLength(0);
  });
});

describe("played for (NEO-362)", () => {
  test("a card that shows the player on the team fits, even with no stints on file", async () => {
    const s = await setup();
    const id = await smartBinder(s, {
      version: 1,
      match: "all",
      terms: [{ test: { kind: "playedFor", teamIds: [s.fx.metsId] } }],
    });
    const fits = await s.me.query(api.binderRules.matchingCards, {
      containerId: id,
      cardIds: [s.fx.gooden1, s.fx.strawberry2],
    });
    expect(fits).toEqual([s.fx.gooden1, s.fx.strawberry2]);
    const other = await smartBinder(s, {
      version: 1,
      match: "all",
      terms: [{ test: { kind: "playedFor", teamIds: [s.fx.exposId] } }],
    });
    expect(await s.me.query(api.binderRules.matchingCards, { containerId: other, cardIds: [s.fx.gooden1] })).toEqual([]);
  });
});

describe("empty slots", () => {
  test("a smart binder's needs are the rule's cards it lacks, marked when held in another binder", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    // NEO-401: until the scheduled recompute lands there are no slots yet —
    // and no catalog walk inside the read.
    expect(await s.me.query(api.binderRules.needs, { containerId: id })).toEqual({
      needs: [],
      supported: true,
      truncated: false,
      pending: true,
    });
    await settle(s);
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { homeId: id, quantity: 1 } });
    const before = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(before.supported).toBe(true);
    const ids = before.needs.map((n) => n.card._id);
    expect(ids).not.toContain(s.fx.gooden1);
    expect(ids).toContain(s.fx.futureStar);
    expect(before.needs.find((n) => n.card._id === s.fx.futureStar)?.held).toBe(false);
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.futureStar });
    const after = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(after.needs.find((n) => n.card._id === s.fx.futureStar)?.held).toBe(true);
  });

  test("a parallel shows no empty slots until the smart binder holds a card of it", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    const first = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(first.needs.map((n) => n.card._id)).not.toContain(s.fx.gold1);
    // The stored fits leave the parallel out too: nothing of it is kept
    // until the binder holds a card of it.
    expect((await fitsOf(s, id)).map((f) => f.cardId)).not.toContain(s.fx.gold1);
    // Holding a Gold Refractor opens the parallel's checklist: its gaps show.
    const gold = await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = (await ctx.db.get(s.fx.gold1))!;
      const id = await ctx.db.insert("cardChecklist", { ...rest, cardNumber: "99" });
      await ctx.db.insert("cardPlayerLinks", { cardChecklistId: id, playerId: s.fx.goodenId, sportId: s.fx.sportId });
      return id;
    });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gold1, details: { homeId: id, quantity: 1 } });
    // The arrival of a parallel the binder did not hold is the one write
    // that schedules a recompute (`binderFits.noteArrivals`).
    expect((await fitsOf(s, id)).map((f) => f.cardId)).not.toContain(gold);
    await settle(s);
    const after = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(after.needs.map((n) => n.card._id)).toContain(gold);
    // ...and once the binder no longer holds any of it, its gaps hide again
    // live, without waiting for a recompute.
    const copies = await s.me.query(api.collection.copiesOf, { cardId: s.fx.gold1 });
    for (const copy of copies) await s.me.mutation(api.collection.removeCopy, { copyId: copy._id });
    const hidden = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(hidden.needs.map((n) => n.card._id)).not.toContain(gold);
  });

  test("a stored slot reads its card live: an edit shows at once and a deleted card is no slot (NEO-401)", async () => {
    const s = await setup();
    const admin = s.t.withIdentity(ADMIN);
    const id = await smartBinder(s);
    await settle(s);
    expect((await fitsOf(s, id)).map((f) => f.cardId)).toContain(s.fx.futureStar);
    // The slot shows the card as it is now, the same view the catalog shows.
    await s.t.run((ctx) => ctx.db.patch(s.fx.futureStar, { cardName: "Renamed in Set Builder" }));
    const need = (await s.me.query(api.binderRules.needs, { containerId: id })).needs.find(
      (n) => n.card._id === s.fx.futureStar,
    );
    const live = await s.t.run(async (ctx) => new CatalogReader(ctx).cardWithPath((await ctx.db.get(s.fx.futureStar))!));
    expect(need?.card).toEqual(live);
    expect(need?.card.cardName).toBe("Renamed in Set Builder");
    // Deleted before any recompute: the stored row is still there, the slot is not.
    await admin.mutation(api.selectorOptions.deleteCard, { id: s.fx.futureStar });
    const after = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(after.needs.map((n) => n.card._id)).not.toContain(s.fx.futureStar);
    expect(after.needs.length).toBeGreaterThan(0);
  });

  test("the held mark follows every copy write: add, move to a box and back, remove, and only on the other binder's rows (NEO-401)", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    const twin = await smartBinder(s);
    await settle(s);
    const heldIn = async (binderId: Id<"collectionContainers">) =>
      (await fitsOf(s, binderId)).find((f) => f.cardId === s.fx.futureStar)?.held;
    const shownHeld = async (binderId: Id<"collectionContainers">) =>
      (await s.me.query(api.binderRules.needs, { containerId: binderId })).needs.find(
        (n) => n.card._id === s.fx.futureStar,
      )?.held;
    expect(await heldIn(id)).toBe(false);

    // A copy in a plain binder marks both smart binders' slots.
    const keepers = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Keepers" })).containerId;
    const box = (await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
    const added = await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.futureStar,
      details: { homeId: keepers, quantity: 1 },
    });
    expect(await heldIn(id)).toBe(true);
    expect(await heldIn(twin)).toBe(true);
    expect(await shownHeld(id)).toBe(true);

    // To a box: in no binder, so unmarked. Back to a binder: marked again.
    await s.me.mutation(api.collection.moveCopy, { copyId: added.copyId as Id<"collectionCopies">, toHomeId: box });
    expect(await heldIn(id)).toBe(false);
    expect(await shownHeld(id)).toBe(false);
    const inBox = await s.t.run((ctx) =>
      ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ME.subject).eq("cardId", s.fx.futureStar))
        .first(),
    );
    await s.me.mutation(api.collection.moveCopy, { copyId: inBox!._id, toHomeId: keepers });
    expect(await heldIn(id)).toBe(true);

    // Into one smart binder: that binder has the card (no slot); the twin's
    // row is marked held, as the card is in a binder other than the twin.
    const inKeepers = await s.t.run((ctx) =>
      ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ME.subject).eq("cardId", s.fx.futureStar))
        .first(),
    );
    await s.me.mutation(api.collection.moveCopy, { copyId: inKeepers!._id, toHomeId: id });
    expect(await heldIn(id)).toBe(false);
    expect(await heldIn(twin)).toBe(true);
    expect((await s.me.query(api.binderRules.needs, { containerId: id })).needs.map((n) => n.card._id)).not.toContain(
      s.fx.futureStar,
    );

    // Removed: unmarked everywhere.
    const inId = await s.t.run((ctx) =>
      ctx.db
        .query("collectionCopies")
        .withIndex("by_owner_and_card", (q) => q.eq("ownerId", ME.subject).eq("cardId", s.fx.futureStar))
        .first(),
    );
    await s.me.mutation(api.collection.removeCopy, { copyId: inId!._id });
    expect(await heldIn(twin)).toBe(false);
  });

  test("a public read never learns the held mark, and a row stored before the mark existed reads it live (NEO-401)", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    const keepers = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Keepers" })).containerId;
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.futureStar, details: { homeId: keepers, quantity: 1 } });
    expect((await fitsOf(s, id)).find((f) => f.cardId === s.fx.futureStar)?.held).toBe(true);
    const publicNeeds = await s.t.run(async (ctx) => binderNeeds(ctx, (await ctx.db.get(id))!, null));
    expect(publicNeeds.needs.find((n) => n.card._id === s.fx.futureStar)?.held).toBe(false);

    // An old row with no mark: the owner's read works it out live.
    const row = (await fitsOf(s, id)).find((f) => f.cardId === s.fx.futureStar)!;
    await s.t.run((ctx) => ctx.db.patch(row._id, { held: undefined }));
    expect(
      (await s.me.query(api.binderRules.needs, { containerId: id })).needs.find((n) => n.card._id === s.fx.futureStar)
        ?.held,
    ).toBe(true);
  });

  test("the stored fits follow the rule: saved, changed, taken off, and gone with the binder (NEO-401)", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    const stored = await fitsOf(s, id);
    expect(stored.map((f) => f.cardId)).toEqual(expect.arrayContaining([s.fx.gooden1, s.fx.futureStar]));
    expect(stored.map((f) => f.order)).toEqual(stored.map((_, i) => i));
    expect(await fitsStateOf(s, id)).toMatchObject({ supported: true, complete: true, count: stored.length });

    // A rule with no way into the catalog stores nothing and says so.
    await s.me.mutation(api.collectionContainers.setRule, {
      containerId: id,
      rule: { version: 1, match: "all", terms: [{ test: { kind: "hallOfFame" } }] },
    });
    // Until the recompute lands the old rule's rows stand, flagged pending:
    // the save itself wrote nothing heavy.
    expect((await fitsOf(s, id)).length).toBe(stored.length);
    expect(await s.me.query(api.binderRules.needs, { containerId: id })).toMatchObject({ pending: true });
    await settle(s);
    expect(await fitsOf(s, id)).toEqual([]);
    expect(await fitsStateOf(s, id)).toMatchObject({ supported: false, count: 0 });
    expect(await s.me.query(api.binderRules.needs, { containerId: id })).toMatchObject({
      supported: false,
      needs: [],
      pending: false,
    });

    // Back to a rule that fits: rows return. Taking the rule off removes them.
    await s.me.mutation(api.collectionContainers.setRule, { containerId: id, rule: goodenRule(s) });
    await settle(s);
    expect((await fitsOf(s, id)).length).toBe(stored.length);
    await s.me.mutation(api.collectionContainers.setRule, { containerId: id, rule: null });
    await settle(s);
    expect(await fitsOf(s, id)).toEqual([]);
    expect(await fitsStateOf(s, id)).toBeNull();

    // Deleting a smart binder takes its fits with it.
    const other = await smartBinder(s);
    await settle(s);
    expect((await fitsOf(s, other)).length).toBeGreaterThan(0);
    await s.me.mutation(api.collectionContainers.remove, { containerId: other });
    await settle(s);
    expect(await fitsOf(s, other)).toEqual([]);
    expect(await fitsStateOf(s, other)).toBeNull();
  });

  test("only a parallel the binder did not hold schedules a recompute; a base card or a private card never does (NEO-401)", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    const stamp = () => fitsStateOf(s, id).then((st) => st!.computedAt);
    const before = await stamp();
    vi.advanceTimersByTime(1000);

    // A base card arriving: nothing stored changes, so nothing is scheduled.
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { homeId: id, quantity: 1 } });
    await settle(s);
    expect(await stamp()).toBe(before);

    // A private card (NEO-361) is in no catalog set: the hook steps over it.
    const { privateCardId } = await s.me.mutation(api.collectionRequests.requestCard, {
      setId: s.fx.setId,
      variantId: s.fx.baseId,
      cardNumber: "#7",
      player: "Mike Piazza",
    });
    await s.me.mutation(api.collection.addLineItem, { cardId: privateCardId, details: { homeId: id, quantity: 1 } });
    await settle(s);
    expect(await stamp()).toBe(before);

    // The first card of a parallel the binder did not hold DOES recompute;
    // a second card of the same parallel does not.
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gold1, details: { homeId: id, quantity: 1 } });
    await settle(s);
    const afterGold = await stamp();
    expect(afterGold).toBeGreaterThan(before);
    vi.advanceTimersByTime(1000);
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gold1, details: { homeId: id, quantity: 1, condition: "Mint" } });
    await settle(s);
    expect(await stamp()).toBe(afterGold);
  });

  test("recomputing on an unchanged catalog rewrites nothing: same rows, same order (NEO-401)", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    const first = await fitsOf(s, id);
    expect(first.length).toBeGreaterThan(1);
    await s.t.action(internal.binderRules.recomputeFits, { binderId: id });
    const second = await fitsOf(s, id);
    expect(second.map((f) => [f._id, f.order, f.cardId])).toEqual(first.map((f) => [f._id, f.order, f.cardId]));
    expect((await fitsStateOf(s, id))?.count).toBe(first.length);
  });

  test("a nightly pass with more due than one batch hands on to another pass (NEO-401)", async () => {
    const s = await setup();
    // 101 aged state rows, each for a binder that has no rule any more: the
    // recompute of each simply removes its state, which is how we can see
    // that every one of them was reached.
    const aged = Date.now() - 25 * 60 * 60 * 1000;
    await s.t.run(async (ctx) => {
      for (let i = 0; i < 101; i += 1) {
        const binderId = await ctx.db.insert("collectionContainers", {
          ownerId: ME.subject,
          kind: "binder",
          name: `Plain ${i}`,
          lastUpdated: aged,
        });
        await ctx.db.insert("collectionBinderFitsState", {
          ownerId: ME.subject,
          binderId,
          computedAt: aged,
          supported: true,
          complete: true,
          count: 0,
        });
      }
    });
    expect(await s.t.mutation(internal.binderRules.refreshStaleFits, {})).toEqual({ scheduled: 100, more: true });
    // The scheduled hundred are stamped, so the hand-on pass sees only the one left.
    const left = await s.t.run(async (ctx) =>
      ctx.db
        .query("collectionBinderFitsState")
        .withIndex("by_computed", (q) => q.lt("computedAt", Date.now() - 20 * 60 * 60 * 1000))
        .collect(),
    );
    expect(left.length).toBe(1);
    await settle(s);
    expect(await s.t.run(async (ctx) => ctx.db.query("collectionBinderFitsState").collect())).toEqual([]);
  });

  test("the nightly refresh slots in a card added to the catalog after the rule was saved (NEO-401)", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    const before = (await fitsOf(s, id)).length;
    // A new Gooden card appears in the catalog; the stored fits do not know it.
    const fresh = await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = (await ctx.db.get(s.fx.gooden1))!;
      const cardId = await ctx.db.insert("cardChecklist", { ...rest, cardNumber: "777" });
      await ctx.db.insert("cardPlayerLinks", { cardChecklistId: cardId, playerId: s.fx.goodenId, sportId: s.fx.sportId });
      return cardId;
    });
    expect((await s.me.query(api.binderRules.needs, { containerId: id })).needs.map((n) => n.card._id)).not.toContain(fresh);

    // Fits computed less than a day ago are not due; aged ones are.
    expect(await s.t.mutation(internal.binderRules.refreshStaleFits, {})).toEqual({ scheduled: 0, more: false });
    await s.t.run(async (ctx) => {
      const state = (await ctx.db
        .query("collectionBinderFitsState")
        .withIndex("by_binder", (q) => q.eq("binderId", id))
        .unique())!;
      await ctx.db.patch(state._id, { computedAt: Date.now() - 25 * 60 * 60 * 1000 });
    });
    expect(await s.t.mutation(internal.binderRules.refreshStaleFits, {})).toEqual({ scheduled: 1, more: false });
    await settle(s);
    const after = await fitsOf(s, id);
    expect(after.length).toBe(before + 1);
    expect(after.map((f) => f.cardId)).toContain(fresh);
    expect((await s.me.query(api.binderRules.needs, { containerId: id })).needs.map((n) => n.card._id)).toContain(fresh);
  });

  test("a plain binder's needs are the regular cards of the checklists it holds", async () => {
    const s = await setup();
    const id = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Chrome" })).containerId;
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { homeId: id, quantity: 1 } });
    const { needs } = await s.me.query(api.binderRules.needs, { containerId: id });
    // Base's other regular card; never the Sliding variation.
    expect(needs.map((n) => n.card._id)).toEqual([s.fx.strawberry2]);
  });
});

describe("binder settings", () => {
  test("save, put back with null, and refuse a box", async () => {
    const s = await setup();
    const id = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Sorted" })).containerId;
    const first = await s.me.mutation(api.collectionContainers.setSettings, { containerId: id, sort: "player", emptySlots: true });
    expect(first.previous).toEqual({});
    const listed = (await s.me.query(api.collectionContainers.list, {})).find((c) => c._id === id)!;
    expect(listed.settings).toEqual({ sort: "player", emptySlots: true });
    const back = await s.me.mutation(api.collectionContainers.setSettings, { containerId: id, sort: null });
    expect(back.previous).toEqual({ sort: "player", emptySlots: true });
    const box = (await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
    await expect(
      s.me.mutation(api.collectionContainers.setSettings, { containerId: box, sort: "team" }),
    ).rejects.toThrow();
    await expect(
      s.them.mutation(api.collectionContainers.setSettings, { containerId: id, sort: "team" }),
    ).rejects.toThrow();
  });

  test("relayPockets writes every line's pocket once, and refuses a layout that misses one", async () => {
    const s = await setup();
    const id = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Lay" })).containerId;
    const a = await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { homeId: id, quantity: 1 } });
    const b = await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.strawberry2, details: { homeId: id, quantity: 1 } });
    const aId = a.copyId as Id<"collectionCopies">;
    const bId = b.copyId as Id<"collectionCopies">;
    await expect(
      s.me.mutation(api.collectionContainers.relayPockets, { containerId: id, slots: [{ copyId: aId, slot: 4 }] }),
    ).rejects.toThrow();
    await expect(
      s.me.mutation(api.collectionContainers.relayPockets, {
        containerId: id,
        slots: [
          { copyId: aId, slot: 4 },
          { copyId: bId, slot: 4 },
        ],
      }),
    ).rejects.toThrow();
    const { previous } = await s.me.mutation(api.collectionContainers.relayPockets, {
      containerId: id,
      slots: [
        { copyId: aId, slot: 10 },
        { copyId: bId, slot: 2 },
      ],
    });
    expect(previous.sort((x, y) => x.slot - y.slot)).toEqual([
      { copyId: aId, slot: 0 },
      { copyId: bId, slot: 1 },
    ]);
    const rows = await s.t.run(async (ctx) => Promise.all([ctx.db.get(aId), ctx.db.get(bId)]));
    expect(rows.map((r) => r?.slot)).toEqual([10, 2]);
  });
});

describe("brandsOfSport", () => {
  test("groups a brand's rows across years under its NB name", async () => {
    const s = await setup();
    const brands = await s.me.query(api.binderRules.brandsOfSport, { sportId: s.fx.sportId });
    expect(brands).toHaveLength(1);
    expect(brands[0].name).toBe("Topps");
    expect([...brands[0].ids].sort()).toEqual([s.fx.toppsId, s.fx.topps86Id].sort());
  });
});

/**
 * NEO-527 (Jason, 2026-11-12: "a user should never see unknown outside of the
 * admin screen") — the year's brand-unknown row, by its flag and never its
 * name, is not a brand a rule can pick, and a set rule's words leave it out.
 */
describe("NEO-527: the brand-unknown row in the rule builder", () => {
  async function withUnknownBrand(s: S) {
    return s.t.run(async (ctx) => {
      const unknownId = await ctx.db.insert("selectorOptions", {
        level: "manufacturer",
        value: "Unknown",
        platformData: {},
        isCustom: false,
        children: [],
        parentId: s.fx.yearId,
        lastUpdated: 1,
        hasCards: true,
        metadata: { isBrandUnknown: true },
      } as never);
      const setId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Bowman",
        platformData: {},
        isCustom: false,
        children: [],
        parentId: unknownId,
        lastUpdated: 1,
      } as never);
      return { unknownId, setId };
    });
  }

  test("brandsOfSport never offers it", async () => {
    const s = await setup();
    await withUnknownBrand(s);
    const brands = await s.me.query(api.binderRules.brandsOfSport, { sportId: s.fx.sportId });
    expect(brands.map((b) => b.name)).toEqual(["Topps"]);
  });

  test("a set rule names the set without it; a real brand's set keeps its brand", async () => {
    const s = await setup();
    const { setId } = await withUnknownBrand(s);
    const id = await smartBinder(s, {
      version: 1,
      match: "any",
      terms: [{ test: { kind: "set", setIds: [setId, s.fx.setId] } }],
    });
    const listed = (await s.me.query(api.collectionContainers.list, {})).find((c) => c._id === id)!;
    expect(listed.ruleNames).toContainEqual({ id: setId, name: "2024 Bowman" });
    expect(listed.ruleNames).toContainEqual({ id: s.fx.setId, name: "2024 Topps Chrome" });
    expect(JSON.stringify(listed.ruleNames)).not.toMatch(/unknown/i);
  });
});

/**
 * NEO-410 — a smart binder is never left waiting for its empty slots. In CI
 * one `writeFitsPage` never finished ("too many system operations"), nothing
 * retried it, and the binder stayed pending forever. These fail the write on
 * purpose and check every road out ends in stored fits or a visible "failed".
 */
describe("a recompute that fails (NEO-410)", () => {
  const TIMEOUT = "Your request timed out performing too many system operations.";
  const failWrites = async (times: number) => {
    const mod = await import("./binderRules");
    // convex-test runs a nested mutation through its `_handler`.
    const write = mod.writeFitsPage as unknown as { _handler: (...args: unknown[]) => Promise<unknown> };
    const spy = vi.spyOn(write, "_handler");
    for (let i = 0; i < times; i++) spy.mockRejectedValueOnce(new Error(TIMEOUT));
    return spy;
  };
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const slots = (s: S, containerId: Id<"collectionContainers">) =>
    s.me.query(api.binderRules.needs, { containerId });

  test("tries again on its own and ends with every fit stored, nothing pending", async () => {
    const s = await setup();
    const reference = await smartBinder(s);
    await settle(s);
    const expected = (await fitsOf(s, reference)).map((f) => f.cardId);
    expect(expected.length).toBeGreaterThan(1);

    const spy = await failWrites(1);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await smartBinder(s);
    await settle(s);
    expect(spy.mock.calls.length).toBeGreaterThan(1); // it ran again after the failure
    expect((await fitsOf(s, id)).map((f) => f.cardId)).toEqual(expected);
    const state = await fitsStateOf(s, id);
    expect(state?.pending).toBeUndefined();
    expect(state?.failed).toBeUndefined();
    expect(state?.pendingSince).toBeUndefined();
    const read = await slots(s, id);
    expect(read.pending).toBe(false);
    expect(read.failed).toBeUndefined();
  });

  test("gives up visibly after its last retry, and Try again fills the slots", async () => {
    const s = await setup();
    await failWrites(5);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await smartBinder(s);
    await settle(s);
    expect(errors).toHaveBeenCalledTimes(5);
    const state = await fitsStateOf(s, id);
    expect(state?.pending).toBeUndefined();
    expect(state?.failed).toBe(true);
    const read = await slots(s, id);
    expect(read.pending).toBe(false);
    expect(read.failed).toBe(true);

    // "Try again" (the write works now): pending at once, then filled. A
    // second tap while it is pending schedules nothing more.
    const writes = await failWrites(0);
    writes.mockClear();
    await s.me.mutation(api.binderRules.retryFits, { containerId: id });
    expect((await slots(s, id)).pending).toBe(true);
    await s.me.mutation(api.binderRules.retryFits, { containerId: id });
    await settle(s);
    expect(writes).toHaveBeenCalledTimes(1); // one recompute, one page
    expect((await fitsOf(s, id)).length).toBeGreaterThan(1);
    const after = await fitsStateOf(s, id);
    // On a binder that is fine, Try again does nothing at all.
    await s.me.mutation(api.binderRules.retryFits, { containerId: id });
    expect((await fitsStateOf(s, id))?.pending).toBeUndefined();
    expect(after?.failed).toBeUndefined();
    expect(after?.pending).toBeUndefined();
    expect((await slots(s, id)).failed).toBeUndefined();
  });

  /** NEO-925 — 130 more cards in the fixture's set: three pages of `FITS_WRITE_PAGE`. */
  const setRule = (s: S) => ({
    version: 1 as const,
    match: "all" as const,
    terms: [{ test: { kind: "set" as const, setIds: [s.fx.setId] } }],
  });
  const manyCards = async (s: S, count = 130) => {
    await s.t.run(async (ctx) => {
      for (let i = 0; i < count; i += 1) {
        await ctx.db.insert("cardChecklist", {
          selectorOptionId: s.fx.baseId,
          cardNumber: `M${i}`,
          cardName: `Many ${i}`,
          listingTitle: `Many ${i}`,
          platformData: {},
          sportId: s.fx.sportId,
          isCustom: false,
          sortOrder: 1000 + i,
          lastUpdated: 0,
        } as never);
      }
    });
  };

  test("a recompute over several pages stores every row once, in catalogue order (NEO-925)", async () => {
    const s = await setup();
    await manyCards(s);
    const id = await smartBinder(s, setRule(s));
    const writes = await failWrites(0);
    await settle(s);
    const plan = (await s.t.query(internal.binderRules.planFits, { binderId: id }))!;
    expect(plan.wanted.length).toBeGreaterThan(2 * FITS_WRITE_PAGE);
    expect(writes).toHaveBeenCalledTimes(Math.ceil(plan.wanted.length / FITS_WRITE_PAGE));
    const rows = await fitsOf(s, id);
    expect(rows.map((r) => r.cardId)).toEqual(plan.wanted.map((w) => w.cardId));
    expect(rows.map((r) => r.order)).toEqual(plan.wanted.map((_, i) => i));
    expect(new Set(rows.map((r) => r.cardId as string)).size).toBe(rows.length);
    const state = await fitsStateOf(s, id);
    expect(state).toMatchObject({ count: plan.wanted.length });
    expect(state?.pending).toBeUndefined();
    expect(state?.failed).toBeUndefined();
  });

  test("a later page that fails is retried: every row stored once, nothing pending (NEO-925)", async () => {
    const s = await setup();
    await manyCards(s);
    const mod = await import("./binderRules");
    const write = mod.writeFitsPage as unknown as {
      _handler: (ctx: unknown, args: { startOrder: number }) => Promise<unknown>;
    };
    const original = write._handler;
    let failedOnce = false;
    const spy = vi.spyOn(write, "_handler").mockImplementation(async (ctx, args) => {
      if (args.startOrder === 2 * FITS_WRITE_PAGE && !failedOnce) {
        failedOnce = true;
        throw new Error(TIMEOUT);
      }
      return original(ctx, args);
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await smartBinder(s, setRule(s));
    await settle(s);
    expect(failedOnce).toBe(true);
    expect(errors).toHaveBeenCalledTimes(1);
    const plan = (await s.t.query(internal.binderRules.planFits, { binderId: id }))!;
    const pages = Math.ceil(plan.wanted.length / FITS_WRITE_PAGE);
    expect(spy.mock.calls.length).toBeGreaterThan(pages); // the whole run went again
    const rows = await fitsOf(s, id);
    expect(rows.map((r) => r.cardId)).toEqual(plan.wanted.map((w) => w.cardId));
    expect(new Set(rows.map((r) => r.cardId as string)).size).toBe(rows.length);
    expect(new Set(rows.map((r) => r.generation)).size).toBe(1);
    const state = await fitsStateOf(s, id);
    expect(state).toMatchObject({ count: plan.wanted.length });
    expect(state?.pending).toBeUndefined();
    expect(state?.failed).toBeUndefined();
    expect((await slots(s, id)).pending).toBe(false);
  });

  test("pages are written in parallel, never more than FITS_WRITE_CONCURRENCY at once (NEO-925)", async () => {
    const s = await setup();
    await manyCards(s, 400);
    const mod = await import("./binderRules");
    // convex-test runs top-level mutations one after another, so overlap shows
    // only at the call: count the page mutations the action has asked for and
    // not yet had back, through the ctx it is handed.
    const recompute = mod.recomputeFits as unknown as {
      _handler: (ctx: { runMutation: (ref: unknown, args: unknown) => Promise<unknown> }, args: unknown) => Promise<unknown>;
    };
    const original = recompute._handler;
    let inFlight = 0;
    let peak = 0;
    vi.spyOn(recompute, "_handler").mockImplementation((ctx, args) =>
      original(
        {
          ...ctx,
          runMutation: async (ref: unknown, mutationArgs: unknown) => {
            const page = (mutationArgs as { rows?: unknown }).rows !== undefined;
            if (page) {
              inFlight += 1;
              peak = Math.max(peak, inFlight);
            }
            try {
              return await ctx.runMutation(ref, mutationArgs);
            } finally {
              if (page) inFlight -= 1;
            }
          },
        },
        args,
      ),
    );
    const id = await smartBinder(s, setRule(s));
    await settle(s);
    const plan = (await s.t.query(internal.binderRules.planFits, { binderId: id }))!;
    expect(Math.ceil(plan.wanted.length / FITS_WRITE_PAGE)).toBeGreaterThan(FITS_WRITE_CONCURRENCY);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(FITS_WRITE_CONCURRENCY);
    expect(await fitsOf(s, id)).toHaveLength(plan.wanted.length);
  });

  test("after a page fails no page past those already in flight starts (NEO-925)", async () => {
    const s = await setup();
    await manyCards(s, 400);
    const mod = await import("./binderRules");
    const write = mod.writeFitsPage as unknown as {
      _handler: (ctx: unknown, args: { startOrder: number }) => Promise<unknown>;
    };
    const original = write._handler;
    const started: number[] = [];
    vi.spyOn(write, "_handler").mockImplementation(async (ctx, args) => {
      started.push(args.startOrder);
      // The first page fails on every attempt; the others are writing already.
      if (args.startOrder === 0) throw new Error(TIMEOUT);
      return original(ctx, args);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await smartBinder(s, setRule(s));
    await settle(s);
    const plan = (await s.t.query(internal.binderRules.planFits, { binderId: id }))!;
    expect(Math.ceil(plan.wanted.length / FITS_WRITE_PAGE)).toBeGreaterThan(FITS_WRITE_CONCURRENCY);
    expect(started.length).toBeGreaterThan(0);
    // Only the pages of the first lanes ever began: 0, one page, two pages, ...
    expect(Math.max(...started)).toBeLessThan(FITS_WRITE_CONCURRENCY * FITS_WRITE_PAGE);
    expect((await fitsStateOf(s, id))?.failed).toBe(true);
  });

  test("Try again is the owner's alone", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    await expect(s.them.mutation(api.binderRules.retryFits, { containerId: id })).rejects.toThrow();
  });

  test("a binder left pending (a recompute Convex never finished) is re-queued by the sweep", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    const fresh = await smartBinder(s, {
      version: 1,
      match: "all",
      terms: [{ test: { kind: "player", playerIds: [s.fx.goodenId] } }],
    });
    await settle(s);
    // A third binder that is fine (no pendingSince at all): never swept.
    const settled = await smartBinder(s);
    await settle(s);
    // Simulate a dropped recompute: pending, long ago, rows gone; and a
    // second binder that only just went pending, which the sweep leaves be.
    const now = Date.now();
    await s.t.run(async (ctx) => {
      for (const row of await ctx.db
        .query("collectionBinderFits")
        .withIndex("by_binder_order", (q) => q.eq("binderId", id))
        .collect())
        await ctx.db.delete(row._id);
      const stuck = await ctx.db
        .query("collectionBinderFitsState")
        .withIndex("by_binder", (q) => q.eq("binderId", id))
        .unique();
      await ctx.db.patch(stuck!._id, { pending: true, pendingSince: now - 21 * 60 * 1000 });
      const recent = await ctx.db
        .query("collectionBinderFitsState")
        .withIndex("by_binder", (q) => q.eq("binderId", fresh))
        .unique();
      await ctx.db.patch(recent!._id, { pending: true, pendingSince: now });
    });
    expect(await s.t.mutation(internal.binderRules.requeueStuckFits, {})).toEqual({ requeued: 1 });
    await settle(s);
    expect((await fitsOf(s, id)).length).toBeGreaterThan(1);
    expect((await fitsStateOf(s, id))?.pending).toBeUndefined();
    expect((await fitsStateOf(s, fresh))?.pending).toBe(true);
    expect((await fitsStateOf(s, settled))?.pending).toBeUndefined();
  });

  test("overlapping recomputes: an older run landing late changes nothing a newer one stored", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    const before = await fitsOf(s, id);
    // Run A claims a generation, then stalls; run C claims after it and finishes.
    const older = await s.t.mutation(internal.binderRules.claimFitsGeneration, { binderId: id });
    await s.t.action(internal.binderRules.recomputeFits, { binderId: id });
    const done = await fitsStateOf(s, id);
    expect(done!.generation).toBeGreaterThan(older);
    const rows = await fitsOf(s, id);
    // A wakes up: writes one page (a subset) and finishes. Nothing moves.
    await s.t.mutation(internal.binderRules.writeFitsPage, {
      binderId: id,
      ownerId: ME.subject,
      generation: older,
      startOrder: 0,
      rows: [{ cardId: rows[0].cardId, variantId: rows[0].variantId }],
    });
    await s.t.mutation(internal.binderRules.finishFits, {
      binderId: id,
      ownerId: ME.subject,
      generation: older,
      supported: true,
      complete: true,
      count: 1,
    });
    const after = await fitsOf(s, id);
    expect(after.map((f) => [f._id, f.order, f.generation])).toEqual(rows.map((f) => [f._id, f.order, f.generation]));
    expect(after.map((f) => f.cardId)).toEqual(before.map((f) => f.cardId));
    expect(await fitsStateOf(s, id)).toMatchObject({ generation: done!.generation, count: done!.count });
  });

  test("a stale chain never marks failed: not over a newer save, not over good fits", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    const good = await fitsStateOf(s, id);
    // A nightly-style recompute (no pending spell) that fails every time
    // leaves the binder's good fits alone: no `failed`, no "Try again".
    await failWrites(5);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await s.t.action(internal.binderRules.recomputeFits, { binderId: id });
    await settle(s);
    expect((await fitsStateOf(s, id))?.failed).toBeUndefined();
    expect((await fitsOf(s, id)).length).toBe(good!.count);
    // An old spell's give-up after a newer save started another spell.
    await s.t.run(async (ctx) => {
      const st = await ctx.db
        .query("collectionBinderFitsState")
        .withIndex("by_binder", (q) => q.eq("binderId", id))
        .unique();
      await ctx.db.patch(st!._id, { pending: true, pendingSince: 2_000 });
    });
    await s.t.mutation(internal.binderRules.markFitsFailed, { binderId: id, since: 1_000 });
    expect(await fitsStateOf(s, id)).toMatchObject({ pending: true, pendingSince: 2_000 });
    expect((await fitsStateOf(s, id))?.failed).toBeUndefined();
  });
});

describe("backfillFitsState (NEO-410)", () => {
  test("schedules only smart binders the sweep cannot see: no state row, or pending with no pendingSince", async () => {
    const s = await setup();
    const fine = await smartBinder(s);
    const noRow = await smartBinder(s);
    const unstamped = await smartBinder(s);
    await settle(s);
    await s.t.run(async (ctx) => {
      const row = (id: Id<"collectionContainers">) =>
        ctx.db
          .query("collectionBinderFitsState")
          .withIndex("by_binder", (q) => q.eq("binderId", id))
          .unique();
      await ctx.db.delete((await row(noRow))!._id);
      await ctx.db.patch((await row(unstamped))!._id, { pending: true });
    });
    // Dry run: counts, writes nothing.
    const dry = await s.t.mutation(internal.backfillFitsState.run, {});
    expect(dry).toMatchObject({ armed: false, missing: 1, unstamped: 1, isDone: true });
    expect(await fitsStateOf(s, noRow)).toBeNull();
    // Armed: both computed; the settled binder untouched.
    const fineBefore = await fitsStateOf(s, fine);
    await s.t.mutation(internal.backfillFitsState.run, { arm: true });
    await settle(s);
    expect((await fitsStateOf(s, noRow))?.pending).toBeUndefined();
    expect((await fitsOf(s, noRow)).length).toBeGreaterThan(1);
    expect((await fitsStateOf(s, unstamped))?.pending).toBeUndefined();
    expect((await fitsStateOf(s, fine))?.computedAt).toBe(fineBefore?.computedAt);
  });
});

describe("NEO-528: cameos (also-pictured players) in a smart binder", () => {
  /** Strawberry's #2 pictures Gooden too, through the one writer. */
  const giveCameo = (s: S) =>
    s.t.run(async (ctx) => {
      const card = (await ctx.db.get(s.fx.strawberry2))!;
      await setCardSecondaryPlayers(ctx, card, [s.fx.goodenId]);
    });
  const withCameos = (s: S) => ({ ...goodenRule(s), secondaryPlayers: true as const });

  test("off by default: a card Gooden is only pictured on never fits", async () => {
    const s = await setup();
    await giveCameo(s);
    const id = await smartBinder(s);
    await settle(s);
    expect((await fitsOf(s, id)).map((f) => f.cardId)).not.toContain(s.fx.strawberry2);
    expect(
      await s.me.query(api.binderRules.ruleFits, { containerId: id, cardIds: [s.fx.gooden1, s.fx.strawberry2] }),
    ).toEqual([{ cardId: s.fx.gooden1 }]);
  });

  test("on, the walk reaches the card through the cameo index, and the fit, the slot and the read are marked", async () => {
    const s = await setup();
    await giveCameo(s);
    const id = await smartBinder(s, withCameos(s));
    await settle(s);
    const fits = await fitsOf(s, id);
    const cameo = fits.find((f) => f.cardId === s.fx.strawberry2);
    // Strawberry's card is in no Gooden `cardPlayerLinks` row: only the
    // cameo index could have brought it into the walk.
    expect(cameo?.secondary).toBe(true);
    expect(fits.find((f) => f.cardId === s.fx.gooden1)?.secondary).toBeUndefined();

    expect(
      await s.me.query(api.binderRules.ruleFits, { containerId: id, cardIds: [s.fx.gooden1, s.fx.strawberry2, s.fx.gold1] }),
    ).toEqual([{ cardId: s.fx.gooden1 }, { cardId: s.fx.strawberry2, secondary: true }, { cardId: s.fx.gold1 }]);
    // The older read still answers, without the mark.
    expect(
      await s.me.query(api.binderRules.matchingCards, { containerId: id, cardIds: [s.fx.gooden1, s.fx.strawberry2] }),
    ).toEqual([s.fx.gooden1, s.fx.strawberry2]);

    const needs = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(needs.needs.find((n) => n.card._id === s.fx.strawberry2)?.secondary).toBe(true);
    expect(needs.needs.find((n) => n.card._id === s.fx.gooden1)?.secondary).toBeUndefined();
    // The slot's card names who is pictured.
    expect(needs.needs.find((n) => n.card._id === s.fx.strawberry2)?.card.secondaryPlayers).toEqual([
      { _id: s.fx.goodenId, name: "Dwight Gooden" },
    ]);
  });

  test("Find cards marks a copy that fits only as a cameo", async () => {
    const s = await setup();
    await giveCameo(s);
    const id = await smartBinder(s, withCameos(s));
    await s.me.mutation(api.collection.addHaves, { cardIds: [s.fx.strawberry2, s.fx.gooden1] });
    const page = await findAll(s, id);
    const byCard = new Map(page.page.map((c) => [c.cardId, c]));
    expect(byCard.get(s.fx.strawberry2)?.secondary).toBe(true);
    expect(byCard.get(s.fx.gooden1)?.secondary).toBeUndefined();
  });

  test("a cameo that becomes the card's own player loses the mark on the next recompute", async () => {
    const s = await setup();
    await giveCameo(s);
    const id = await smartBinder(s, withCameos(s));
    await settle(s);
    expect((await fitsOf(s, id)).find((f) => f.cardId === s.fx.strawberry2)?.secondary).toBe(true);

    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.fx.strawberry2, {
        playerIds: [s.fx.strawberryId, s.fx.goodenId],
        playerLinks: [
          { playerId: s.fx.strawberryId, nameOnCard: "Darryl Strawberry" },
          { playerId: s.fx.goodenId, nameOnCard: "Dwight Gooden" },
        ],
      });
    });
    await s.t.action(internal.binderRules.recomputeFits, { binderId: id });
    const row = (await fitsOf(s, id)).find((f) => f.cardId === s.fx.strawberry2);
    expect(row).toBeDefined();
    expect(row?.secondary).toBeUndefined();
  });

  test("turning the option off drops the cameo fit", async () => {
    const s = await setup();
    await giveCameo(s);
    const id = await smartBinder(s, withCameos(s));
    await settle(s);
    await s.me.mutation(api.collectionContainers.setRule, { containerId: id, rule: goodenRule(s) });
    await settle(s);
    expect((await fitsOf(s, id)).map((f) => f.cardId)).not.toContain(s.fx.strawberry2);
  });

  test("cleanRule keeps the option on a rule with a positive player or Hall of Fame line, and drops it elsewhere", async () => {
    const s = await setup();
    const stored = async (rule: typeof collectionRuleValidator.type) => {
      const id = await smartBinder(s, rule);
      return (await s.me.query(api.collectionContainers.list, {})).find((c) => c._id === id)!.rule;
    };
    expect(await stored(withCameos(s))).toEqual(withCameos(s));
    expect(
      await stored({ version: 1, match: "all", terms: [{ test: { kind: "hallOfFame" } }], secondaryPlayers: true }),
    ).toEqual({ version: 1, match: "all", terms: [{ test: { kind: "hallOfFame" } }], secondaryPlayers: true });
    // A set rule, and one whose only player line is turned around: nothing to widen.
    const setOnly = { version: 1 as const, match: "all" as const, terms: [{ test: { kind: "set" as const, setIds: [s.fx.setId] } }] };
    expect(await stored({ ...setOnly, secondaryPlayers: true })).toEqual(setOnly);
    const notGooden = {
      version: 1 as const,
      match: "all" as const,
      terms: [
        { test: { kind: "set" as const, setIds: [s.fx.setId] } },
        { negate: true as const, test: { kind: "player" as const, playerIds: [s.fx.goodenId] } },
      ],
    };
    expect(await stored({ ...notGooden, secondaryPlayers: true })).toEqual(notGooden);
  });

  test("a negated player line keeps a card he is only pictured on", async () => {
    const s = await setup();
    await giveCameo(s);
    const id = await smartBinder(s, {
      version: 1,
      match: "all",
      terms: [
        { test: { kind: "set", setIds: [s.fx.setId] } },
        { negate: true, test: { kind: "player", playerIds: [s.fx.goodenId] } },
      ],
      secondaryPlayers: true,
    });
    expect(
      await s.me.query(api.binderRules.ruleFits, { containerId: id, cardIds: [s.fx.gooden1, s.fx.strawberry2] }),
    ).toEqual([{ cardId: s.fx.strawberry2 }]);
  });

  test("another collector asking about my cameo binder learns nothing, and past 200 ids is refused", async () => {
    const s = await setup();
    await giveCameo(s);
    const id = await smartBinder(s, withCameos(s));
    const cardIds = [s.fx.gooden1, s.fx.strawberry2];
    // The owner's binder does take both, one as a cameo.
    expect(await s.me.query(api.binderRules.ruleFits, { containerId: id, cardIds })).toEqual([
      { cardId: s.fx.gooden1 },
      { cardId: s.fx.strawberry2, secondary: true },
    ]);
    expect(await s.them.query(api.binderRules.ruleFits, { containerId: id, cardIds })).toEqual([]);
    expect(await s.them.query(api.binderRules.matchingCards, { containerId: id, cardIds })).toEqual([]);

    const tooMany = Array.from({ length: MAX_MATCH_CARDS + 1 }, () => s.fx.strawberry2 as string);
    await expect(s.me.query(api.binderRules.ruleFits, { containerId: id, cardIds: tooMany })).rejects.toThrow(
      /At most 200 cards/,
    );
    await expect(s.me.query(api.binderRules.matchingCards, { containerId: id, cardIds: tooMany })).rejects.toThrow(
      /At most 200 cards/,
    );
    // Exactly the cap is fine.
    expect(
      await s.me.query(api.binderRules.ruleFits, { containerId: id, cardIds: tooMany.slice(1) }),
    ).toHaveLength(MAX_MATCH_CARDS);
  });

  test("a binder without the cameo option never reads the card's cameo players", async () => {
    const s = await setup();
    await giveCameo(s);
    const read = (cameos: boolean) =>
      s.t.run(async (ctx) => {
        const gets: string[] = [];
        const db = new Proxy(ctx.db, {
          get(target, prop) {
            const value = Reflect.get(target, prop, target) as unknown;
            if (prop === "get") {
              return async (...args: unknown[]) => {
                gets.push(String(args[args.length - 1]));
                return (value as (...a: unknown[]) => unknown).apply(target, args);
              };
            }
            return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
          },
        });
        const card = (await ctx.db.get(s.fx.strawberry2))!;
        const facts = await new FactReader({ ...ctx, db } as never).facts(card, { cameos });
        return { gets, secondary: [...(facts.secondaryPlayerIds ?? [])] };
      });
    const off = await read(false);
    expect(off.secondary).toEqual([]);
    expect(off.gets).not.toContain(s.fx.goodenId);
    // The control: on, the same card reads Gooden and reports him.
    const on = await read(true);
    expect(on.secondary).toEqual([s.fx.goodenId]);
    expect(on.gets).toContain(s.fx.goodenId);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// NEO-925 — show every parallel, more than one copy, owned cards, Add cards
// ───────────────────────────────────────────────────────────────────────────

describe("NEO-925 parallels: a display rule and a binder setting", () => {
  /** A second Gold Refractor of Gooden, which the collector does not own. */
  const goldTwin = (s: S) =>
    s.t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = (await ctx.db.get(s.fx.gold1))!;
      const id = await ctx.db.insert("cardChecklist", { ...rest, cardNumber: "99" });
      await ctx.db.insert("cardPlayerLinks", { cardChecklistId: id, playerId: s.fx.goodenId, sportId: s.fx.sportId });
      return id;
    });
  const box = async (s: S) =>
    (await s.me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
  const slots = async (s: S, id: Id<"collectionContainers">) =>
    (await s.me.query(api.binderRules.needs, { containerId: id })).needs.map((n) => n.card._id);

  test("with show every parallel on, a parallel the binder holds none of shows its gaps; off, they hide again", async () => {
    const s = await setup();
    const twin = await goldTwin(s);
    const id = await smartBinder(s);
    await settle(s);
    expect(await slots(s, id)).not.toContain(s.fx.gold1);

    await s.me.mutation(api.collectionContainers.setSettings, { containerId: id, allParallels: true });
    // The stored set changes, so the slots say they are refreshing.
    expect(await s.me.query(api.binderRules.needs, { containerId: id })).toMatchObject({ pending: true });
    await settle(s);
    expect(await slots(s, id)).toEqual(expect.arrayContaining([s.fx.gold1, twin]));
    expect((await fitsOf(s, id)).map((f) => f.cardId)).toEqual(expect.arrayContaining([s.fx.gold1, twin]));

    await s.me.mutation(api.collectionContainers.setSettings, { containerId: id, allParallels: null });
    await settle(s);
    expect(await slots(s, id)).not.toContain(s.fx.gold1);
    expect((await fitsOf(s, id)).map((f) => f.cardId)).not.toContain(twin);
  });

  /** 905 more cards of the rule's player, stored: past the 900-slot cap. */
  const overCap = async (s: S, id: Id<"collectionContainers">) => {
    await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = (await ctx.db.get(s.fx.gooden1))!;
      for (let i = 0; i < 905; i += 1) {
        const card = await ctx.db.insert("cardChecklist", { ...rest, cardNumber: `X${i}` });
        await ctx.db.insert("cardPlayerLinks", { cardChecklistId: card, playerId: s.fx.goodenId, sportId: s.fx.sportId });
      }
    });
    await s.t.action(internal.binderRules.recomputeFits, { binderId: id });
    await settle(s);
  };

  test("past the slot cap the read still says how many slots there are", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    const before = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(before.truncated).toBe(false);
    expect(before.total).toBeUndefined();
    const base = before.needs.length;
    // 905 more cards of the rule's player: past the 900-slot cap.
    await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...rest } = (await ctx.db.get(s.fx.gooden1))!;
      for (let i = 0; i < 905; i += 1) {
        const card = await ctx.db.insert("cardChecklist", { ...rest, cardNumber: `X${i}` });
        await ctx.db.insert("cardPlayerLinks", { cardChecklistId: card, playerId: s.fx.goodenId, sportId: s.fx.sportId });
      }
    });
    await s.t.action(internal.binderRules.recomputeFits, { binderId: id });
    await settle(s);
    const cut = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(cut.truncated).toBe(true);
    expect(cut.needs).toHaveLength(900);
    expect(cut.total).toBe(base + 905);
    expect(cut.secondaryTotal).toBe(0);
    // A card filed here is no longer a slot: the count follows.
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { homeId: id, quantity: 1 } });
    const filed = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(filed.total).toBe(base + 905 - 1);
  });

  test("past the cap with the stored walk incomplete, the read is cut and gives no total", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    await overCap(s, id);
    await s.t.run(async (ctx) => {
      const state = await ctx.db
        .query("collectionBinderFitsState")
        .withIndex("by_binder", (q) => q.eq("binderId", id))
        .unique();
      await ctx.db.patch(state!._id, { complete: false });
    });
    const cut = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(cut.truncated).toBe(true);
    expect(cut.needs).toHaveLength(900);
    expect(cut.total).toBeUndefined();
    expect(cut.secondaryTotal).toBeUndefined();
  });

  test("with MAX_CANDIDATES stored rows (the read stopped short), the read gives no total", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    await overCap(s, id);
    await s.t.run(async (ctx) => {
      const rows = await ctx.db
        .query("collectionBinderFits")
        .withIndex("by_binder_order", (q) => q.eq("binderId", id))
        .collect();
      const { _id, _creationTime, ...last } = rows.at(-1)!;
      for (let i = rows.length; i < MAX_CANDIDATES; i += 1) await ctx.db.insert("collectionBinderFits", { ...last, order: i });
    });
    const cut = await s.me.query(api.binderRules.needs, { containerId: id });
    expect(cut.truncated).toBe(true);
    expect(cut.total).toBeUndefined();
    expect(cut.secondaryTotal).toBeUndefined();
  });

  test("an owned parallel card in a box is stored (owned, not held) but never drawn as a slot; unowned ones are not stored", async () => {
    const s = await setup();
    const twin = await goldTwin(s);
    const boxId = await box(s);
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gold1, details: { homeId: boxId, quantity: 1 } });
    const id = await smartBinder(s);
    await settle(s);
    const fits = await fitsOf(s, id);
    const gold = fits.find((f) => f.cardId === s.fx.gold1);
    expect(gold).toMatchObject({ held: false, owned: true });
    expect(fits.map((f) => f.cardId)).not.toContain(twin);
    // The base cards still come first: the parallel keeps its walk place.
    expect(fits.at(-1)?.cardId).toBe(s.fx.gold1);
    expect(fits.map((f) => f.order)).toEqual(fits.map((_, i) => i));
    expect(await slots(s, id)).not.toContain(s.fx.gold1);
  });

  test("a new copy of a parallel card is stored at once in each smart binder it fits, without a recompute", async () => {
    const s = await setup();
    const gooden = await smartBinder(s);
    const straw = await smartBinder(s, {
      version: 1,
      match: "all",
      terms: [{ test: { kind: "player", playerIds: [s.fx.strawberryId] } }],
    });
    const every = await smartBinder(s);
    await s.me.mutation(api.collectionContainers.setSettings, { containerId: every, allParallels: true });
    await settle(s);
    const stored = (await fitsOf(s, every)).find((f) => f.cardId === s.fx.gold1)!;
    const computed = (await fitsStateOf(s, gooden))!.computedAt;
    const lastOrder = Math.max(...(await fitsOf(s, gooden)).map((f) => f.order));
    vi.advanceTimersByTime(1000);

    const boxId = await box(s);
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gold1, details: { homeId: boxId, quantity: 1 } });
    await settle(s);

    const row = (await fitsOf(s, gooden)).find((f) => f.cardId === s.fx.gold1);
    expect(row).toMatchObject({ held: false, owned: true, order: lastOrder + 1 });
    expect((await fitsStateOf(s, gooden))!.computedAt).toBe(computed);
    // Not Strawberry's: his rule doesn't take it in.
    expect((await fitsOf(s, straw)).map((f) => f.cardId)).not.toContain(s.fx.gold1);
    // The binder that stores every parallel already had it: same row, no twin.
    const again = (await fitsOf(s, every)).filter((f) => f.cardId === s.fx.gold1);
    expect(again.map((f) => f._id)).toEqual([stored._id]);
    expect(again[0]).toMatchObject({ owned: true });
  });

  test("fitOwnedCards stores nothing for a variation, a binder never computed or one whose rule has no way in", async () => {
    const s = await setup();
    const unsupported = await smartBinder(s, { version: 1, match: "all", terms: [{ test: { kind: "hallOfFame" } }] });
    const id = await smartBinder(s);
    await settle(s);
    await s.t.run((ctx) => ctx.db.patch(s.fx.gooden1Sliding, { selectorOptionId: s.fx.goldId }));
    const pairs = await s.t.query(internal.binderRules.pickOwnedFits, {
      ownerId: ME.subject,
      cardIds: [s.fx.gooden1Sliding, s.fx.gold1],
    });
    expect(pairs).toEqual([{ binderId: id, cardId: s.fx.gold1, variantId: s.fx.goldId }]);
    expect(pairs.map((p) => p.binderId)).not.toContain(unsupported);
  });

  test("an owned-only parallel row does not count as held: the first copy filed in the binder still recomputes", async () => {
    const s = await setup();
    const twin = await goldTwin(s);
    const boxId = await box(s);
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gold1, details: { homeId: boxId, quantity: 1 } });
    const id = await smartBinder(s);
    await settle(s);
    expect((await fitsOf(s, id)).map((f) => f.cardId)).toContain(s.fx.gold1);
    const before = (await fitsStateOf(s, id))!.computedAt;
    vi.advanceTimersByTime(1000);

    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gold1, details: { homeId: id, quantity: 1, condition: "Mint" } });
    await settle(s);
    expect((await fitsStateOf(s, id))!.computedAt).toBeGreaterThan(before);
    expect(await slots(s, id)).toContain(twin);
  });

  test("with show every parallel on, a parallel's first card never recomputes: it is all stored already", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await s.me.mutation(api.collectionContainers.setSettings, { containerId: id, allParallels: true });
    await settle(s);
    const before = (await fitsStateOf(s, id))!.computedAt;
    vi.advanceTimersByTime(1000);
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gold1, details: { homeId: id, quantity: 1 } });
    await settle(s);
    expect((await fitsStateOf(s, id))!.computedAt).toBe(before);
  });

  test("homeMarks: a box copy is owned but not held, a binder copy both, a copy Up for Trade counts, this binder's own neither", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    const boxId = await box(s);
    const keepers = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Keepers" })).containerId;
    const marks = (cardId: Id<"cardChecklist">) =>
      s.t.run(async (ctx) => (await import("./binderFits")).homeMarks(ctx, ME.subject)(cardId, id));
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { homeId: boxId, quantity: 1 } });
    expect(await marks(s.fx.gooden1)).toEqual({ held: false, owned: true });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.strawberry2, details: { homeId: keepers, quantity: 1 } });
    expect(await marks(s.fx.strawberry2)).toEqual({ held: true, owned: true });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.futureStar, details: { homeId: id, quantity: 1 } });
    expect(await marks(s.fx.futureStar)).toEqual({ held: false, owned: false });
    await s.me.mutation(api.collection.addLineItem, {
      cardId: s.fx.gold1,
      details: { homeId: boxId, quantity: 1, upForTrade: true },
    });
    expect(await marks(s.fx.gold1)).toEqual({ held: false, owned: true });
  });

  test("setSettings recomputes a smart binder's fits only when show every parallel changes", async () => {
    const s = await setup();
    const id = await smartBinder(s);
    await settle(s);
    await s.me.mutation(api.collectionContainers.setSettings, { containerId: id, extraCopies: true });
    expect((await fitsStateOf(s, id))?.pending).toBeUndefined();
    await s.me.mutation(api.collectionContainers.setSettings, { containerId: id, allParallels: true });
    expect((await fitsStateOf(s, id))?.pending).toBe(true);
    await settle(s);
    // Saying it again changes nothing.
    await s.me.mutation(api.collectionContainers.setSettings, { containerId: id, allParallels: true });
    expect((await fitsStateOf(s, id))?.pending).toBeUndefined();
    // A plain binder takes both settings and has no fits to recompute.
    const plain = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Plain" })).containerId;
    const { previous } = await s.me.mutation(api.collectionContainers.setSettings, {
      containerId: plain,
      allParallels: true,
      extraCopies: true,
    });
    expect(previous).toEqual({});
    expect(await fitsStateOf(s, plain)).toBeNull();
    const listed = (await s.me.query(api.collectionContainers.list, {})).find((c) => c._id === plain)!;
    expect(listed.settings).toEqual({ allParallels: true, extraCopies: true });
  });
});

describe("NEO-925 Find cards and the more-than-one-copy setting", () => {
  test("off (the default) leaves out every copy of a card already filed here; on offers them", async () => {
    const s = await setup();
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { quantity: 2 } });
    await s.me.mutation(api.collection.addHave, { cardId: s.fx.futureStar });
    const id = await smartBinder(s);
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { homeId: id, quantity: 1, condition: "Mint" } });
    expect((await findAll(s, id)).page.map((c) => c.cardId)).toEqual([s.fx.futureStar]);
    await s.me.mutation(api.collectionContainers.setSettings, { containerId: id, extraCopies: true });
    expect((await findAll(s, id)).page.map((c) => c.cardId).sort()).toEqual([s.fx.gooden1, s.fx.futureStar].sort());
  });
});

describe("NEO-925 smartBindersFor (Add cards' Fits)", () => {
  const ask = (s: S, cardIds: Array<Id<"cardChecklist">>, exceptHomeId?: Id<"collectionContainers">) =>
    s.me.query(api.binderRules.smartBindersFor, { cardIds, ...(exceptHomeId ? { exceptHomeId } : {}) });
  const named = async (s: S, name: string, rule: typeof collectionRuleValidator.type) =>
    (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name, rule })).containerId;
  const setRule = (s: S) => ({
    version: 1 as const,
    match: "all" as const,
    terms: [{ test: { kind: "set" as const, setIds: [s.fx.setId] } }],
  });

  test("lists every smart binder a card fits, by name, a variation included", async () => {
    const s = await setup();
    const doc = await named(s, "Doc", goodenRule(s));
    const chrome = await named(s, "Chrome", setRule(s));
    await named(s, "Darryl", { version: 1, match: "all", terms: [{ test: { kind: "player", playerIds: [s.fx.strawberryId] } }] });
    await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Plain" });
    expect(await ask(s, [s.fx.gooden1, s.fx.gooden1Sliding, s.fx.gooden1])).toEqual([
      { cardId: s.fx.gooden1, binders: [{ id: chrome, name: "Chrome" }, { id: doc, name: "Doc" }] },
      { cardId: s.fx.gooden1Sliding, binders: [{ id: chrome, name: "Chrome" }, { id: doc, name: "Doc" }] },
    ]);
  });

  test("sorts a card's binders by name, case-insensitive, whatever order they were made", async () => {
    const s = await setup();
    const yankees = await named(s, "Yankees PC", setRule(s));
    const set2024 = await named(s, "2024 Set", setRule(s));
    const bronx = await named(s, "bronx", setRule(s));
    expect(await ask(s, [s.fx.gooden1])).toEqual([
      {
        cardId: s.fx.gooden1,
        binders: [
          { id: set2024, name: "2024 Set" },
          { id: bronx, name: "bronx" },
          { id: yankees, name: "Yankees PC" },
        ],
      },
    ]);
  });

  test("leaves out the run's home, a declined card, and a binder holding a copy unless it takes more than one", async () => {
    const s = await setup();
    const doc = await named(s, "Doc", goodenRule(s));
    const chrome = await named(s, "Chrome", setRule(s));
    const third = await named(s, "Third", setRule(s));
    expect((await ask(s, [s.fx.gooden1], chrome))[0].binders.map((b) => b.id)).toEqual([doc, third]);

    await s.me.mutation(api.binderRules.decline, { containerId: third, cardId: s.fx.gooden1 });
    await s.me.mutation(api.collection.addLineItem, { cardId: s.fx.gooden1, details: { homeId: doc, quantity: 1 } });
    expect((await ask(s, [s.fx.gooden1]))[0].binders.map((b) => b.id)).toEqual([chrome]);

    await s.me.mutation(api.collectionContainers.setSettings, { containerId: doc, extraCopies: true });
    expect((await ask(s, [s.fx.gooden1]))[0].binders.map((b) => b.id)).toEqual([chrome, doc]);
  });

  test("marks a cameo fit; never lists another collector's binders; refuses too many cards", async () => {
    const s = await setup();
    await s.t.run(async (ctx) => {
      const card = (await ctx.db.get(s.fx.strawberry2))!;
      await setCardSecondaryPlayers(ctx, card, [s.fx.goodenId]);
    });
    const cameo = await named(s, "Doc", { ...goodenRule(s), secondaryPlayers: true });
    expect(await ask(s, [s.fx.strawberry2])).toEqual([
      { cardId: s.fx.strawberry2, binders: [{ id: cameo, name: "Doc", secondary: true }] },
    ]);
    expect(await s.them.query(api.binderRules.smartBindersFor, { cardIds: [s.fx.strawberry2] })).toEqual([
      { cardId: s.fx.strawberry2, binders: [] },
    ]);
    await expect(ask(s, Array.from({ length: MAX_SUGGEST_CARDS + 1 }, () => s.fx.gooden1))).rejects.toThrow(
      `At most ${MAX_SUGGEST_CARDS} cards per call.`,
    );
  });

  test("a signed-out caller is refused", async () => {
    const s = await setup();
    await expect(s.t.query(api.binderRules.smartBindersFor, { cardIds: [s.fx.gooden1] })).rejects.toThrow();
  });
});

describe("NEO-925 insertOwnedFit", () => {
  test("writes only into the owner's own smart binder", async () => {
    const s = await setup();
    const theirs = (await s.them.mutation(api.collectionContainers.create, { kind: "binder", name: "Doc", rule: goodenRule(s) }))
      .containerId;
    const mine = await smartBinder(s);
    const plain = (await s.me.mutation(api.collectionContainers.create, { kind: "binder", name: "Plain" })).containerId;
    await settle(s);
    expect((await fitsStateOf(s, theirs))?.supported).toBe(true);
    const pair = { cardId: s.fx.gold1, variantId: s.fx.goldId };
    const stored = async (binderId: Id<"collectionContainers">) =>
      (await fitsOf(s, binderId)).filter((row) => row.cardId === s.fx.gold1);

    // Another collector's binder, named with my owner id: nothing written.
    await s.t.mutation(internal.binderRules.insertOwnedFit, { ownerId: ME.subject, binderId: theirs, ...pair });
    expect(await stored(theirs)).toEqual([]);
    // A binder with no rule takes no fits row.
    await s.t.mutation(internal.binderRules.insertOwnedFit, { ownerId: ME.subject, binderId: plain, ...pair });
    expect(await stored(plain)).toEqual([]);
    // My own smart binder does.
    await s.t.mutation(internal.binderRules.insertOwnedFit, { ownerId: ME.subject, binderId: mine, ...pair });
    expect((await stored(mine)).map((row) => row.ownerId)).toEqual([ME.subject]);
  });
});

describe("NEO-925 smartBindersFor at scale", () => {
  /**
   * The worst read `smartBindersFor` serves: `MAX_SUGGEST_CARDS` cards, each
   * fitting all `MAX_CONTAINERS` of the caller's smart binders, under
   * Convex's real per-transaction limits (`transactionLimits: true`: 4,096
   * index ranges, 32,000 documents). Asking about declines pair by pair (as
   * the first build did) is 10,000 index ranges here and trips the limit;
   * the caller's declines are read once instead. Measured on this fixture
   * (2026-12-21, `getTransactionMetrics`): 108 index ranges and 558
   * documents, with 301 declines on the shelf.
   */
  test("50 cards against 200 smart binders stays inside Convex's limits, declines and copies still left out", async () => {
    const t = convexTest({ schema, modules, transactionLimits: true });
    const fx = await seedCollectionCatalog(t);
    await priceEveryVariant(t, ME.subject);
    const me = t.withIdentity(ME);
    const rule = { version: 1 as const, match: "all" as const, terms: [{ test: { kind: "set" as const, setIds: [fx.setId] } }] };
    const { binders, cards } = await t.run(async (ctx) => {
      const binders: Array<Id<"collectionContainers">> = [];
      for (let i = 0; i < 200; i += 1) {
        binders.push(await ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: `B${String(i).padStart(3, "0")}`, rule, lastUpdated: 0 }));
      }
      const cards: Array<Id<"cardChecklist">> = [];
      for (let i = 0; i < MAX_SUGGEST_CARDS; i += 1) {
        cards.push(
          await ctx.db.insert("cardChecklist", {
            selectorOptionId: fx.baseId,
            cardNumber: `S${i}`,
            cardName: `Scan ${i}`,
            listingTitle: `Scan ${i}`,
            platformData: {},
            sportId: fx.sportId,
            isCustom: false,
            sortOrder: 100 + i,
            playerIds: [fx.goodenId],
            lastUpdated: 0,
          } as never),
        );
      }
      // A few hundred declines elsewhere, and the one that counts.
      for (let i = 0; i < 300; i += 1) {
        await ctx.db.insert("collectionBinderDeclines", { ownerId: ME.subject, binderId: binders[i % 200], cardId: fx.gooden1, declinedAt: i });
      }
      await ctx.db.insert("collectionBinderDeclines", { ownerId: ME.subject, binderId: binders[0], cardId: cards[0], declinedAt: 1 });
      return { binders, cards };
    });
    await me.mutation(api.collection.addLineItem, { cardId: cards[1], details: { homeId: binders[1], quantity: 1 } });

    const answer = await me.query(api.binderRules.smartBindersFor, { cardIds: cards });
    expect(answer).toHaveLength(MAX_SUGGEST_CARDS);
    expect(answer[0].binders.map((b) => b.id)).toEqual(binders.slice(1));
    expect(answer[1].binders.map((b) => b.id)).toEqual([binders[0], ...binders.slice(2)]);
    expect(answer[2].binders).toHaveLength(200);
  });
});

describe("NEO-925 smartBindersFor past MAX_DECLINES", () => {
  /**
   * Past `MAX_DECLINES` declines the one-shot read gives up and the reader
   * asks per card. Pair by pair that is 50 cards x 200 binders = 10,000
   * index ranges (over Convex's 4,096); one `by_owner_card` range per card
   * keeps it to the card count. Run under the real per-transaction limits
   * (`transactionLimits: true`). Measured on this fixture (2026-12-21,
   * `getTransactionMetrics`): 158 index ranges and 4,459 documents.
   */
  test("50 cards against 200 smart binders with 2,201 declines still answers right inside Convex's limits", async () => {
    const t = convexTest({ schema, modules, transactionLimits: true });
    const fx = await seedCollectionCatalog(t);
    await priceEveryVariant(t, ME.subject);
    const me = t.withIdentity(ME);
    const rule = { version: 1 as const, match: "all" as const, terms: [{ test: { kind: "set" as const, setIds: [fx.setId] } }] };
    const { binders, cards } = await t.run(async (ctx) => {
      const binders: Array<Id<"collectionContainers">> = [];
      for (let i = 0; i < 200; i += 1) {
        binders.push(await ctx.db.insert("collectionContainers", { ownerId: ME.subject, kind: "binder", name: `B${String(i).padStart(3, "0")}`, rule, lastUpdated: 0 }));
      }
      const cards: Array<Id<"cardChecklist">> = [];
      for (let i = 0; i < MAX_SUGGEST_CARDS; i += 1) {
        cards.push(
          await ctx.db.insert("cardChecklist", {
            selectorOptionId: fx.baseId,
            cardNumber: `S${i}`,
            cardName: `Scan ${i}`,
            listingTitle: `Scan ${i}`,
            platformData: {},
            sportId: fx.sportId,
            isCustom: false,
            sortOrder: 100 + i,
            playerIds: [fx.goodenId],
            lastUpdated: 0,
          } as never),
        );
      }
      // The first eleven cards declined in every binder (2,200), one more
      // declined in a single binder: 2,201, one past the one-shot read.
      for (let c = 0; c < 11; c += 1) {
        for (let b = 0; b < 200; b += 1) {
          await ctx.db.insert("collectionBinderDeclines", { ownerId: ME.subject, binderId: binders[b], cardId: cards[c], declinedAt: b });
        }
      }
      await ctx.db.insert("collectionBinderDeclines", { ownerId: ME.subject, binderId: binders[5], cardId: cards[12], declinedAt: 1 });
      // Another collector's decline never reaches the answer.
      await ctx.db.insert("collectionBinderDeclines", { ownerId: THEM.subject, binderId: binders[6], cardId: cards[13], declinedAt: 1 });
      return { binders, cards };
    });
    await me.mutation(api.collection.addLineItem, { cardId: cards[11], details: { homeId: binders[1], quantity: 1 } });

    const answer = await me.query(api.binderRules.smartBindersFor, { cardIds: cards });
    expect(answer).toHaveLength(MAX_SUGGEST_CARDS);
    for (let c = 0; c < 11; c += 1) expect(answer[c].binders).toEqual([]);
    expect(answer[11].binders.map((b) => b.id)).toEqual([binders[0], ...binders.slice(2)]);
    expect(answer[12].binders.map((b) => b.id)).toEqual(binders.filter((_, i) => i !== 5));
    expect(answer[13].binders.map((b) => b.id)).toEqual(binders);
    expect(answer[14].binders).toHaveLength(200);
  });
});

describe("NEO-925 planFits at the cap", () => {
  /**
   * A brand rule at `MAX_CANDIDATES` scale: 3,998 regular cards in three
   * variants (one variant reads at most `MAX_VARIANT_CARDS`, 2,000) across
   * 1,000 players, and a Gold Refractor parallel of five cards, one of them
   * owned in a box. Run under Convex's real per-transaction limits
   * (`transactionLimits: true`: 4,096 index ranges, 32,000 documents).
   * Measured on this fixture (2026-12-21, `getTransactionMetrics`): about
   * 1,040 index ranges and 5,030 documents either way, the 1,000 player
   * reads most of the ranges. The set walk's card rows are reused, so the
   * plan reads no card twice; re-reading each candidate (as before NEO-925)
   * adds ~4,000 ranges and trips the 4,096 limit here.
   */
  test("deferred parallels keep their place but go first at the cap, and the plan stays inside Convex's limits", async () => {
    const t = convexTest({ schema, modules, transactionLimits: true });
    const fx = await seedCollectionCatalog(t);
    await priceEveryVariant(t, ME.subject);
    const me = t.withIdentity(ME);
    const golds = await t.run(async (ctx) => {
      const players: Array<Id<"players">> = [];
      for (let i = 0; i < 1000; i += 1) {
        players.push(
          await ctx.db.insert("players", { name: `P${i}`, nameNormalized: `p${i}`, sportId: fx.sportId, lastUpdated: 0 }),
        );
      }
      const rookies = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Rookies",
        platformData: {},
        isCustom: false,
        children: [],
        parentId: fx.insertsTypeId,
        lastUpdated: 0,
      } as never);
      const insertCard = (variantId: Id<"selectorOptions">, i: number) =>
        ctx.db.insert("cardChecklist", {
          selectorOptionId: variantId,
          cardNumber: `C${i}`,
          cardName: `Card ${i}`,
          listingTitle: `Card ${i}`,
          platformData: {},
          sportId: fx.sportId,
          isCustom: false,
          sortOrder: 10 + i,
          playerIds: [players[i % players.length]],
          lastUpdated: 0,
        } as never);
      // With the fixture's four: 1,993 base, 1,991 Future Stars, 14 Rookies.
      for (let i = 0; i < 3994; i += 1) {
        await insertCard(i < 1990 ? fx.baseId : i < 3980 ? fx.futureStarsId : rookies, i);
      }
      const extra = [];
      for (let i = 0; i < 4; i += 1) extra.push(await insertCard(fx.goldId, 5000 + i));
      return [fx.gold1, ...extra];
    });
    const boxId = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
    await me.mutation(api.collection.addLineItem, { cardId: fx.gold1, details: { homeId: boxId, quantity: 1 } });
    const binderId = (
      await me.mutation(api.collectionContainers.create, {
        kind: "binder",
        name: "Topps",
        rule: { version: 1, match: "all", terms: [{ test: { kind: "brand", brandIds: [fx.toppsId] } }] },
      })
    ).containerId;
    const regular = 3998 - 1; // every regular card but the fixture's variation

    // Room for the one owned Gold: it is stored, after every regular card.
    const owned = (await t.query(internal.binderRules.planFits, { binderId }))!;
    expect(owned.complete).toBe(true);
    expect(owned.wanted.map((w) => w.cardId)).toEqual(expect.arrayContaining([fx.gold1]));
    expect(owned.wanted.map((w) => w.cardId)).not.toContain(golds[1]);
    expect(owned.wanted.at(-1)?.cardId).toBe(fx.gold1);

    // Show every parallel: five Golds, room for two. The last three go, the
    // regular cards all stay, and the plan says it is cut short.
    await t.run((ctx) => ctx.db.patch(binderId, { settings: { allParallels: true } }));
    const all = (await t.query(internal.binderRules.planFits, { binderId }))!;
    expect(all.complete).toBe(false);
    const gold = all.wanted.filter((w) => w.variantId === fx.goldId).map((w) => w.cardId);
    expect(gold).toHaveLength(2);
    expect(all.wanted.length).toBe(regular + 2);
    expect(all.wanted.slice(-2).map((w) => w.variantId)).toEqual([fx.goldId, fx.goldId]);
  });

  test("with every parallel off, owned parallel cards past the cap are dropped without cutting the binder short", async () => {
    const t = convexTest({ schema, modules, transactionLimits: true });
    const fx = await seedCollectionCatalog(t);
    await priceEveryVariant(t, ME.subject);
    const me = t.withIdentity(ME);
    const golds = await t.run(async (ctx) => {
      const insertCard = (variantId: Id<"selectorOptions">, i: number) =>
        ctx.db.insert("cardChecklist", {
          selectorOptionId: variantId,
          cardNumber: `C${i}`,
          cardName: `Card ${i}`,
          listingTitle: `Card ${i}`,
          platformData: {},
          sportId: fx.sportId,
          isCustom: false,
          sortOrder: 10 + i,
          lastUpdated: 0,
        } as never);
      const rookies = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Rookies",
        platformData: {},
        isCustom: false,
        children: [],
        parentId: fx.insertsTypeId,
        lastUpdated: 0,
      } as never);
      // With the fixture's four: 1,993 base, 1,991 Future Stars, 14 Rookies; room for two Golds.
      for (let i = 0; i < 3994; i += 1) await insertCard(i < 1990 ? fx.baseId : i < 3980 ? fx.futureStarsId : rookies, i);
      const extra = [];
      for (let i = 0; i < 4; i += 1) extra.push(await insertCard(fx.goldId, 5000 + i));
      return [fx.gold1, ...extra];
    });
    const boxId = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
    for (const cardId of golds) {
      await me.mutation(api.collection.addLineItem, { cardId, details: { homeId: boxId, quantity: 1 } });
    }
    const binderId = (
      await me.mutation(api.collectionContainers.create, {
        kind: "binder",
        name: "Topps",
        rule: { version: 1, match: "all", terms: [{ test: { kind: "brand", brandIds: [fx.toppsId] } }] },
      })
    ).containerId;
    const plan = (await t.query(internal.binderRules.planFits, { binderId }))!;
    // Every card the binder shows is in; the owned Golds are a bonus, so the plan is whole.
    expect(plan.complete).toBe(true);
    expect(plan.wanted.filter((w) => w.variantId === fx.goldId)).toHaveLength(2);
    expect(plan.wanted.length).toBe(3998 - 1 + 2);
  });

  test("a regular card past the cap still stops the walk; the owned parallel behind it is never reached", async () => {
    const t = convexTest({ schema, modules, transactionLimits: true });
    const fx = await seedCollectionCatalog(t);
    await priceEveryVariant(t, ME.subject);
    const me = t.withIdentity(ME);
    await t.run(async (ctx) => {
      const rookies = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Rookies",
        platformData: {},
        isCustom: false,
        children: [],
        parentId: fx.insertsTypeId,
        lastUpdated: 0,
      } as never);
      for (let i = 0; i < 4100; i += 1) {
        await ctx.db.insert("cardChecklist", {
          selectorOptionId: i < 1990 ? fx.baseId : i < 3980 ? fx.futureStarsId : rookies,
          cardNumber: `C${i}`,
          cardName: `Card ${i}`,
          listingTitle: `Card ${i}`,
          platformData: {},
          sportId: fx.sportId,
          isCustom: false,
          sortOrder: 10 + i,
          lastUpdated: 0,
        } as never);
      }
    });
    // 1,993 base, 1,991 Future Stars, 120 Rookies: the cap stops the walk in Rookies.
    await t.run(async (ctx) => {
      for (let i = 0; i < 100; i += 1) {
        await ctx.db.insert("cardChecklist", {
          selectorOptionId: fx.goldId,
          cardNumber: `G${i}`,
          cardName: `Gold ${i}`,
          listingTitle: `Gold ${i}`,
          platformData: {},
          sportId: fx.sportId,
          isCustom: false,
          sortOrder: 9000 + i,
          lastUpdated: 0,
        } as never);
      }
    });
    const boxId = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box" })).containerId;
    await me.mutation(api.collection.addLineItem, { cardId: fx.gold1, details: { homeId: boxId, quantity: 1 } });
    const binderId = (
      await me.mutation(api.collectionContainers.create, {
        kind: "binder",
        name: "Topps",
        rule: { version: 1, match: "all", terms: [{ test: { kind: "brand", brandIds: [fx.toppsId] } }] },
      })
    ).containerId;
    const plan = (await t.query(internal.binderRules.planFits, { binderId }))!;
    expect(plan.complete).toBe(false);
    expect(plan.wanted.map((w) => w.cardId)).not.toContain(fx.gold1);
  });
});
