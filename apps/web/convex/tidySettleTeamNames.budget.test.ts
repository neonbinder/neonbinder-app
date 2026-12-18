/**
 * NEO-681 (security-auditor condition) — what the settle's player leg pays per
 * PAGE rather than per card: one team memo for the page, one read of a card's
 * team names, a memo of player names that reached fewer than two rows, and a
 * read budget that ends a page early and hands the unvisited cards back.
 *
 * None of it may change an answer: the same cards link to the same players
 * (`tidyPickSource.cardTeam.test.ts` pins the rule itself).
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import {
  addPlayer,
  addTeam,
  printCard,
  seedTidyWorld,
  type TidyWorld,
} from "../lib/testing/tidy-world";

const spy = vi.hoisted(() => ({
  sameNameKeys: [] as string[],
  madeCaches: [] as Array<{ reads: number }>,
  onTeamCaches: [] as unknown[],
  teamNameCalls: 0,
  budget: 600,
}));

vi.mock("./players", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./players")>();
  return {
    ...actual,
    namesakesForAutoLink: (...a: Parameters<typeof actual.namesakesForAutoLink>) => {
      spy.sameNameKeys.push(a[1]);
      return actual.namesakesForAutoLink(...a);
    },
    createCardYearTeamCache: (...a: Parameters<typeof actual.createCardYearTeamCache>) => {
      const cache = actual.createCardYearTeamCache(...a);
      spy.madeCaches.push(cache);
      return cache;
    },
    playersOnCardTeamInYear: (...a: Parameters<typeof actual.playersOnCardTeamInYear>) => {
      spy.onTeamCaches.push(a[2].teamCache);
      return actual.playersOnCardTeamInYear(...a);
    },
  };
});

vi.mock("./lib/cardTeamNames", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/cardTeamNames")>();
  return {
    ...actual,
    cardTeamNamesOf: (...a: Parameters<typeof actual.cardTeamNamesOf>) => {
      spy.teamNameCalls += 1;
      return actual.cardTeamNamesOf(...a);
    },
  };
});

// A getter, not a copy: the page reads the budget on every call.
vi.mock("./tidyNames", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./tidyNames")>();
  return {
    ...actual,
    get SETTLE_PAGE_READ_BUDGET() {
      return spy.budget;
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_settle_budget_admin", role: "admin" };
type T = ReturnType<typeof convexTest>;

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
beforeEach(() => {
  spy.sameNameKeys = [];
  spy.madeCaches = [];
  spy.onTeamCaches = [];
  spy.teamNameCalls = 0;
  spy.budget = 600;
});
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
});

const MUNCY = "Max Muncy";
const KIM = "Kim Ha-Seong";
const SMITH = "Will Smith";
const IN_2024 = { fromYear: 2020, toYear: 2026 };

const settle = (t: T, leafId: Id<"selectorOptions">) =>
  t.withIdentity(ADMIN).action(api.tidySettleTeamNames.settleTeamNames, { leafId });
const page = (t: T, leafId: Id<"selectorOptions">, cardIds: Array<Id<"cardChecklist">>) =>
  t.mutation(internal.tidySettleTeamNames.settleTeamNamesPage, {
    leafId,
    cardIds,
    userId: ADMIN.subject,
  });
const get = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));

/** Two Muncys (one on the Padres in 2024, one on the Mets) and `count` cards, each on the Padres and waiting on Muncy. */
async function muncyWorld(t: T, count: number, names: string[] = [MUNCY]) {
  return t.run(async (ctx) => {
    const w: TidyWorld = await seedTidyWorld(ctx);
    const onPadres = await addPlayer(ctx, w, MUNCY, [{ teamId: w.padres, ...IN_2024 }]);
    await addPlayer(ctx, w, MUNCY, [{ teamId: w.mets, ...IN_2024 }]);
    const smithOnPadres = await addPlayer(ctx, w, SMITH, [{ teamId: w.padres, ...IN_2024 }]);
    await addPlayer(ctx, w, SMITH, [{ teamId: w.mets, ...IN_2024 }]);
    const cards: Array<Id<"cardChecklist">> = [];
    for (let n = 1; n <= count; n++) {
      cards.push(
        await printCard(ctx, w, {
          number: String(n),
          pendingPlayerNames: names,
          extra: { teamOnCardIds: [w.padres] },
        }),
      );
    }
    return { w, onPadres, smithOnPadres, cards };
  });
}

describe("settleTeamNamesPage: a player name that reached fewer than two rows is asked once", () => {
  test("a lone name and a name nobody answers to are looked up once per page; a tied name per card", async () => {
    const t = newT();
    const { w, cards } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addPlayer(ctx, w, KIM);
      await addPlayer(ctx, w, MUNCY, [{ teamId: w.padres, ...IN_2024 }]);
      await addPlayer(ctx, w, MUNCY, [{ teamId: w.mets, ...IN_2024 }]);
      const cards: Array<Id<"cardChecklist">> = [];
      for (let n = 1; n <= 3; n++) {
        cards.push(
          await printCard(ctx, w, {
            number: String(n),
            pendingPlayerNames: [KIM, "Nobody Atall", MUNCY],
            extra: { teamOnCardIds: [w.padres] },
          }),
        );
      }
      return { w, cards };
    });

    await page(t, w.base, cards);

    const asked = (name: string) =>
      spy.sameNameKeys.filter((k) => k === normalizeEntityName(name)).length;
    // One holder (NEO-680's, left to the walk) and none: one lookup for the page.
    expect(asked(KIM)).toBe(1);
    expect(asked("Nobody Atall")).toBe(1);
    // Two holders: the card's team decides, so each card asks.
    expect(asked(MUNCY)).toBe(3);
    // The memo changed no answer: the lone and unknown names still wait on every card.
    for (const id of cards) {
      expect((await get(t, id))!.pendingPlayerNames).toEqual([KIM, "Nobody Atall"]);
    }
  });
});

describe("settleTeamNamesPage: one team memo for the page", () => {
  test("every card of a page reads teams through the same cache, and each team is read once", async () => {
    const t = newT();
    const { w, cards, onPadres } = await muncyWorld(t, 3);

    expect(await page(t, w.base, cards)).toEqual({ linked: 3 });

    expect(spy.onTeamCaches).toHaveLength(3);
    expect(new Set(spy.onTeamCaches).size).toBe(1);
    expect(spy.madeCaches).toHaveLength(1);
    expect(spy.onTeamCaches[0]).toBe(spy.madeCaches[0]);
    // The Padres and the Mets: two documents for three cards.
    expect(spy.madeCaches[0].reads).toBe(2);
    for (const id of cards) expect((await get(t, id))!.playerIds).toEqual([onPadres]);
  });

  test("a second page starts from a cache of its own", async () => {
    const t = newT();
    const { w, cards } = await muncyWorld(t, 2);
    await page(t, w.base, [cards[0]]);
    await page(t, w.base, [cards[1]]);
    expect(spy.madeCaches).toHaveLength(2);
    expect(spy.onTeamCaches[0]).not.toBe(spy.onTeamCaches[1]);
  });

  test("the card's team names are read once for the card, however many names it waits on", async () => {
    const t = newT();
    const { w, cards, onPadres, smithOnPadres } = await muncyWorld(t, 2, [MUNCY, SMITH]);

    expect(await page(t, w.base, cards)).toEqual({ linked: 4 });

    expect(spy.teamNameCalls).toBe(2);
    for (const id of cards) {
      expect((await get(t, id))!.playerIds).toEqual([onPadres, smithOnPadres]);
    }
  });
});

describe("settleTeamNamesPage: the read budget ends a page, never an answer", () => {
  test("with room, one page settles every card and hands nothing back", async () => {
    const t = newT();
    const { w, cards } = await muncyWorld(t, 4);
    expect(await page(t, w.base, cards)).toEqual({ linked: 4 });
  });

  test("a spent budget ends the page after the card in hand and returns the rest, in order", async () => {
    const t = newT();
    spy.budget = 1;
    const { w, cards, onPadres } = await muncyWorld(t, 4);

    const out = await page(t, w.base, cards);

    expect(out).toEqual({ linked: 1, unvisited: cards.slice(1) });
    expect((await get(t, cards[0]))!.playerIds).toEqual([onPadres]);
    // Not visited, not touched: the next page walks them as if first in line.
    for (const id of cards.slice(1)) {
      expect((await get(t, id))!.playerIds).toBeUndefined();
      expect((await get(t, id))!.pendingPlayerNames).toEqual([MUNCY]);
    }
  });

  test("the action runs the handed-back cards through further pages and links what a roomy page would", async () => {
    const roomy = newT();
    const tight = newT();
    const a = await muncyWorld(roomy, 4);
    const b = await muncyWorld(tight, 4);

    expect(await settle(roomy, a.w.base)).toEqual({ linked: 4 });
    spy.budget = 1;
    const before = spy.madeCaches.length;
    expect(await settle(tight, b.w.base)).toEqual({ linked: 4 });
    // One page per card, each from a cache of its own.
    expect(spy.madeCaches.length - before).toBe(4);

    for (let i = 0; i < 4; i++) {
      const left = (await get(roomy, a.cards[i]))!;
      const right = (await get(tight, b.cards[i]))!;
      expect(right.playerIds).toEqual([b.onPadres]);
      expect(right.playerIds?.length).toBe(left.playerIds?.length);
      expect(right.pendingPlayerNames).toEqual(left.pendingPlayerNames);
      expect(right.listingTitle).toEqual(left.listingTitle);
    }
  });
});

describe("settleTeamNamesPage: a name that does not fit what the page has left (NEO-873)", () => {
  /**
   * Two heavy names, each with ten namesakes active in 2024: nine on 50 clubs
   * of their own and one on the Padres, so the card's team settles each name
   * once its whole field is read (~450 team reads a name). One page's cache
   * holds 768, so the second name cannot be read whole beside the first.
   */
  async function heavyWorld() {
    const t = newT();
    spy.budget = 1_000_000;
    const world = await t.run(async (ctx) => {
      const w: TidyWorld = await seedTidyWorld(ctx);
      const onPadres: Record<string, Id<"players">> = {};
      for (const name of ["Alan Heavy", "Bert Heavy"]) {
        onPadres[name] = await addPlayer(ctx, w, name, [{ teamId: w.padres, ...IN_2024 }]);
        for (let p = 0; p < 9; p++) {
          const stints: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }> = [];
          for (let c = 0; c < 50; c++) {
            stints.push({
              teamId: await addTeam(ctx, w, `${name} ${p} City ${c}`, `${name} ${p} Club ${c}`),
              ...IN_2024,
            });
          }
          await addPlayer(ctx, w, name, stints);
        }
      }
      const cards = [
        await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Alan Heavy"], extra: { teamOnCardIds: [w.padres] } }),
        await printCard(ctx, w, { number: "2", pendingPlayerNames: ["Bert Heavy"], extra: { teamOnCardIds: [w.padres] } }),
      ];
      return { w, cards, onPadres };
    });
    return { t, ...world };
  }

  test("the page ends, the card in hand comes back unvisited, and its name is still waiting, unlinked", async () => {
    const { t, w, cards, onPadres } = await heavyWorld();

    const out = await page(t, w.base, cards);

    expect(out).toEqual({ linked: 1, unvisited: [cards[1]] });
    expect((await get(t, cards[0]))!.playerIds).toEqual([onPadres["Alan Heavy"]]);
    expect((await get(t, cards[1]))!.playerIds).toBeUndefined();
    expect((await get(t, cards[1]))!.pendingPlayerNames).toEqual(["Bert Heavy"]);
  });

  test("the action's next page, on a fresh cache, links the deferred name to the one the card's team names", async () => {
    const { t, w, cards, onPadres } = await heavyWorld();

    expect(await settle(t, w.base)).toEqual({ linked: 2 });

    expect((await get(t, cards[1]))!.playerIds).toEqual([onPadres["Bert Heavy"]]);
  });

  test("the first card of a page is never ended by it: a deferral there hands nothing back", async () => {
    const { t, w, cards, onPadres } = await heavyWorld();

    // Walked alone, the heavy name is the first to read teams on a fresh cache.
    const out = await page(t, w.base, [cards[1]]);

    expect(out).toEqual({ linked: 1 });
    expect((await get(t, cards[1]))!.playerIds).toEqual([onPadres["Bert Heavy"]]);
  });
});

describe("settleTeamNamesPage: a deferral is per card (NEO-873)", () => {
  /**
   * Two heavy names on one card (the second cannot be read whole beside the
   * first, ~450 team reads a name against 768), then cheap cards (two Muncys,
   * one a Padre) behind it.
   */
  async function worldWithHeavyFirstCard() {
    const t = newT();
    spy.budget = 1_000_000;
    const world = await t.run(async (ctx) => {
      const w: TidyWorld = await seedTidyWorld(ctx);
      const onPadres: Record<string, Id<"players">> = {};
      for (const name of ["Alan Heavy", "Bert Heavy"]) {
        onPadres[name] = await addPlayer(ctx, w, name, [{ teamId: w.padres, ...IN_2024 }]);
        for (let p = 0; p < 9; p++) {
          const stints: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }> = [];
          for (let c = 0; c < 50; c++) {
            stints.push({
              teamId: await addTeam(ctx, w, `${name} ${p} City ${c}`, `${name} ${p} Club ${c}`),
              ...IN_2024,
            });
          }
          await addPlayer(ctx, w, name, stints);
        }
      }
      onPadres[MUNCY] = await addPlayer(ctx, w, MUNCY, [{ teamId: w.padres, ...IN_2024 }]);
      await addPlayer(ctx, w, MUNCY, [{ teamId: w.mets, ...IN_2024 }]);
      const on = { teamOnCardIds: [w.padres] };
      const cards = [
        await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Alan Heavy", "Bert Heavy"], extra: on }),
        await printCard(ctx, w, { number: "2", pendingPlayerNames: [MUNCY], extra: on }),
        await printCard(ctx, w, { number: "3", pendingPlayerNames: [MUNCY], extra: on }),
      ];
      return { w, cards, onPadres };
    });
    return { t, ...world };
  }

  test("a deferral on the first card does not end the page at the second: every later card is settled", async () => {
    const { t, w, cards, onPadres } = await worldWithHeavyFirstCard();

    const out = await page(t, w.base, cards);

    // Card 0 links Alan and leaves Bert waiting; cards 1 and 2 link Muncy. Nothing handed back.
    expect(out).toEqual({ linked: 3 });
    expect((await get(t, cards[0]))!.playerIds).toEqual([onPadres["Alan Heavy"]]);
    expect((await get(t, cards[0]))!.pendingPlayerNames).toEqual(["Bert Heavy"]);
    expect((await get(t, cards[1]))!.playerIds).toEqual([onPadres[MUNCY]]);
    expect((await get(t, cards[2]))!.playerIds).toEqual([onPadres[MUNCY]]);
  });

  test("the first card's deferred name is linked by the next page, from a fresh cache", async () => {
    const { t, w, cards, onPadres } = await worldWithHeavyFirstCard();
    await page(t, w.base, cards);

    expect(await page(t, w.base, [cards[0]])).toEqual({ linked: 1 });

    expect((await get(t, cards[0]))!.playerIds).toEqual([
      onPadres["Alan Heavy"],
      onPadres["Bert Heavy"],
    ]);
  });
});
