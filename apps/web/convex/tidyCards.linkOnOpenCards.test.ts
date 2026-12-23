/**
 * NEO-694 — `tidyCards.linkOnOpenCards`: `linkOnOpen` for a chunk of cards, and
 * the pending name a linked name on the same card already covers.
 *
 * The per-card rule is `linkOnOpen`'s own (`tidyCards.linkOnOpen.test.ts` pins
 * it), so these pin what the chunk adds: the answer per card, `skip` per card,
 * the read meter that ends a chunk early, and the numbers a 50-card chunk costs.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { syncPlayerAliases } from "./players";
import { LINK_ON_OPEN_CARDS_MAX, linkOnOpenCardsImpl } from "./tidyCards";
import { SETTLE_PAGE_READ_BUDGET } from "./tidyNames";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import {
  addPlayer,
  addTeam,
  printCard,
  seedTidyWorld,
  WORLD_NOW,
  type TidyWorld,
} from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_link_cards_admin", role: "admin" };
const MEMBER = { subject: "user_link_cards_member" };
type T = ReturnType<typeof convexTest>;
type Ctx = Parameters<Parameters<T["run"]>[0]>[0];

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
});

async function addAliased(ctx: Ctx, w: Parameters<typeof addPlayer>[1], name: string, aliases: string[]) {
  const id = await addPlayer(ctx, w, name, undefined, { aliases });
  await syncPlayerAliases(ctx, { playerId: id });
  return id;
}

const card = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));
const openCards = (t: T, cards: Array<{ cardId: Id<"cardChecklist">; skip?: string[] }>) =>
  t.withIdentity(ADMIN).mutation(api.tidyCards.linkOnOpenCards, { cards });

/** `ctx` with its `db` counting every call and every document a read returns. */
function metered(ctx: Ctx) {
  const tally = { ops: 0, docs: 0, reads: 0, writes: 0 };
  const WRITES = new Set(["insert", "patch", "replace", "delete"]);
  const wrap = (target: object, method?: string): object =>
    new Proxy(target, {
      get(obj, prop) {
        const value = (obj as Record<string | symbol, unknown>)[prop];
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          const out = (value as (...a: unknown[]) => unknown).apply(obj, args);
          const name = method ?? String(prop);
          if (out && typeof (out as Promise<unknown>).then === "function") {
            return (out as Promise<unknown>).then((r) => {
              tally.ops += 1;
              if (WRITES.has(name)) tally.writes += 1;
              else {
                tally.reads += 1;
                tally.docs += Array.isArray(r) ? r.length : r ? 1 : 0;
              }
              return r;
            });
          }
          if (out && typeof out === "object") return wrap(out, name === "query" ? "query" : name);
          return out;
        };
      },
    });
  return { ctx: { ...ctx, db: wrap(ctx.db) } as unknown as MutationCtx, tally };
}

describe("linkOnOpenCards", () => {
  test("links each card's waiting names by the linkOnOpen rule, saying which card each was on", async () => {
    const t = newT();
    const { a, b, plain, kim, soto } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const kim = await addAliased(ctx, w, "Kim Ha-Seong", ["Hye-Seong Kim"]);
      const soto = await addAliased(ctx, w, "Juan Soto", ["J. Soto"]);
      return {
        a: await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Hye-Seong Kim"] }),
        b: await printCard(ctx, w, { number: "2", pendingPlayerNames: ["J. Soto", "Nobody Atall"] }),
        plain: await printCard(ctx, w, { number: "3" }),
        kim,
        soto,
      };
    });
    const out = await openCards(t, [{ cardId: a }, { cardId: b }, { cardId: plain }]);
    expect(out).toEqual({
      linked: [
        { cardId: a, printed: "Hye-Seong Kim", player: "Kim Ha-Seong" },
        { cardId: b, printed: "J. Soto", player: "Juan Soto" },
      ],
      unvisited: [],
    });
    expect((await card(t, a))!.playerIds).toEqual([kim]);
    expect((await card(t, b))!.playerIds).toEqual([soto]);
    expect((await card(t, b))!.pendingPlayerNames).toEqual(["Nobody Atall"]);
    expect((await card(t, plain))!.lastUpdated).toBe(WORLD_NOW);
  });

  test("each card holds back its own skip names, however spelled", async () => {
    const t = newT();
    const { a, b } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addAliased(ctx, w, "Kim Ha-Seong", ["Hye-Seong Kim"]);
      return {
        a: await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Hye-Seong Kim"] }),
        b: await printCard(ctx, w, { number: "2", pendingPlayerNames: ["Hye-Seong Kim"] }),
      };
    });
    const out = await openCards(t, [{ cardId: a, skip: ["hye-seong KIM."] }, { cardId: b }]);
    expect(out.linked.map((l) => l.cardId)).toEqual([b]);
    expect((await card(t, a))!.pendingPlayerNames).toEqual(["Hye-Seong Kim"]);
    expect((await card(t, b))!.pendingPlayerNames).toBeUndefined();
  });

  test("a card that is gone, or has nothing waiting, is passed over", async () => {
    const t = newT();
    const { gone, plain, waiting } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addAliased(ctx, w, "Kim Ha-Seong", ["Hye-Seong Kim"]);
      const gone = await printCard(ctx, w, { number: "1" });
      await ctx.db.delete(gone);
      return {
        gone,
        plain: await printCard(ctx, w, { number: "2" }),
        waiting: await printCard(ctx, w, { number: "3", pendingPlayerNames: ["Hye-Seong Kim"] }),
      };
    });
    const out = await openCards(t, [{ cardId: gone }, { cardId: plain }, { cardId: waiting }]);
    expect(out.linked.map((l) => l.cardId)).toEqual([waiting]);
    expect(out.unvisited).toEqual([]);
  });

  test("refuses a member, more than 50 cards, and an over-long skip, and writes nothing", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addAliased(ctx, w, "Kim Ha-Seong", ["Hye-Seong Kim"]);
      return printCard(ctx, w, { number: "1", pendingPlayerNames: ["Hye-Seong Kim"] });
    });
    await expect(
      t.withIdentity(MEMBER).mutation(api.tidyCards.linkOnOpenCards, { cards: [{ cardId: id }] }),
    ).rejects.toThrow();
    await expect(
      openCards(t, Array.from({ length: LINK_ON_OPEN_CARDS_MAX + 1 }, () => ({ cardId: id }))),
    ).rejects.toThrow(/at most 50 cards/i);
    await expect(openCards(t, [{ cardId: id, skip: ["x".repeat(500)] }])).rejects.toThrow(/characters/i);
    expect((await card(t, id))!.pendingPlayerNames).toEqual(["Hye-Seong Kim"]);
  });

  test("a chunk that spends the read budget ends before the next card and hands back the rest, in order", async () => {
    const t = newT();
    const ids = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      // 20 names, each answered to by two players: every name is a question
      // (nothing links) and each costs the same-name lookup's reads.
      const names = Array.from({ length: 20 }, (_, i) => `Shared Name ${String.fromCharCode(97 + i)}`);
      for (const name of names) {
        await addPlayer(ctx, w, name, undefined, { birthYear: 1980 });
        await addPlayer(ctx, w, name, undefined, { birthYear: 1990 });
      }
      const out: Array<Id<"cardChecklist">> = [];
      for (let n = 1; n <= 50; n++) {
        out.push(await printCard(ctx, w, { number: String(n), pendingPlayerNames: names }));
      }
      return out;
    });
    const first = await t.run(async (ctx) => {
      const m = metered(ctx);
      const out = await linkOnOpenCardsImpl(m.ctx, "user_link_cards_admin", ids.map((cardId) => ({ cardId })));
      // The read meter ended the chunk well inside the ~900-operation comfortable band.
      expect(m.tally.ops).toBeLessThan(900);
      return out;
    });
    expect(first.unvisited.length).toBeGreaterThan(0);
    expect(first.unvisited.length).toBeLessThan(ids.length);
    // The cards not reached are the tail, in order; the ones reached were not skipped.
    expect(first.unvisited).toEqual(ids.slice(ids.length - first.unvisited.length));

    // A caller that feeds `unvisited` back covers every card, each exactly once.
    let queue = first.unvisited;
    let calls = 1;
    while (queue.length > 0) {
      const next = await openCards(t, queue.map((cardId) => ({ cardId })));
      expect(next.unvisited.length).toBeLessThan(queue.length);
      queue = next.unvisited;
      calls += 1;
    }
    expect(calls).toBeGreaterThan(1);
  });

  test("the first card always runs, however much it costs", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addAliased(ctx, w, "Kim Ha-Seong", ["Hye-Seong Kim"]);
      return printCard(ctx, w, { number: "1", pendingPlayerNames: ["Hye-Seong Kim"] });
    });
    const out = await openCards(t, [{ cardId: id }]);
    expect(out.linked).toHaveLength(1);
    expect(out.unvisited).toEqual([]);
  });

  test("measured: a 50-card chunk of one waiting name each, every one linked", async () => {
    const t = newT();
    const ids = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const out: Array<Id<"cardChecklist">> = [];
      for (let n = 1; n <= 50; n++) {
        await addAliased(ctx, w, `Player Number${String.fromCharCode(97 + (n % 26))}${n}`, [`Printed Alias ${n}`]);
        out.push(await printCard(ctx, w, { number: String(n), pendingPlayerNames: [`Printed Alias ${n}`] }));
      }
      return out;
    });
    const { out, tally } = await t.run(async (ctx) => {
      const m = metered(ctx);
      const out = await linkOnOpenCardsImpl(m.ctx, "user_link_cards_admin", ids.map((cardId) => ({ cardId })));
      return { out, tally: { ...m.tally } };
    });
    expect(out.linked).toHaveLength(50);
    expect(out.unvisited).toEqual([]);
    // Measured 825 operations (675 reads of 424 documents, 150 writes, 50 of them
    // NEO-939's match-key rows): inside the ~900 band.
    expect(tally.ops).toBeLessThan(900);
  });
});

describe("a pending name the card's links already cover (NEO-694)", () => {
  const LINKED = "Wikelman González";
  const PENDING = "Wikelman Gonzalez";

  /** Two players answer to the name, so the pending spelling cannot link by itself. */
  async function linkedAndPending(ctx: Ctx, number: string) {
    const w = await seedTidyWorld(ctx);
    const first = await addPlayer(ctx, w, LINKED, undefined, { birthYear: 1980 });
    await addPlayer(ctx, w, LINKED, undefined, { birthYear: 1990 });
    const id = await printCard(ctx, w, {
      number,
      pendingPlayerNames: [PENDING],
      extra: { playerIds: [first], playerLinks: [{ playerId: first, nameOnCard: LINKED }] },
    });
    return { id, first };
  }

  test("linkOnOpen drops it, keeping the link and linking nothing", async () => {
    const t = newT();
    const { id, first } = await t.run((ctx) => linkedAndPending(ctx, "1"));
    expect(await t.withIdentity(ADMIN).mutation(api.tidyCards.linkOnOpen, { cardId: id })).toBeNull();
    const c = (await card(t, id))!;
    expect(c.pendingPlayerNames).toBeUndefined();
    expect(c.playerIds).toEqual([first]);
    expect(c.playerLinks).toEqual([{ playerId: first, nameOnCard: LINKED }]);
    expect(c.lastUpdated).toBeGreaterThan(WORLD_NOW);
  });

  test("linkOnOpenCards drops it the same way, and leaves a different name waiting", async () => {
    const t = newT();
    const { id, first } = await t.run(async (ctx) => {
      const out = await linkedAndPending(ctx, "1");
      await ctx.db.patch(out.id, { pendingPlayerNames: [PENDING, "Someone Else"] });
      return out;
    });
    const out = await openCards(t, [{ cardId: id }]);
    expect(out).toEqual({ linked: [], unvisited: [] });
    const c = (await card(t, id))!;
    expect(c.pendingPlayerNames).toEqual(["Someone Else"]);
    expect(c.playerLinks).toEqual([{ playerId: first, nameOnCard: LINKED }]);
  });
});

describe("linkOnOpenCards: a name that does not fit what the call has left (NEO-873)", () => {
  const IN_2024 = { fromYear: 2020, toYear: 2026 };
  const HEAVY = ["Alan Heavy", "Bert Heavy"];

  /**
   * Two heavy names (ten namesakes active in 2024, nine on 50 clubs of their
   * own and one on the Padres: ~450 team reads a name, against the 768 one
   * transaction's team cache holds, so the second cannot be read whole beside
   * the first), plus a cheap name (two Muncys, one a Padre).
   */
  async function world(t: T) {
    return t.run(async (ctx) => {
      const w: TidyWorld = await seedTidyWorld(ctx);
      const onPadres: Record<string, Id<"players">> = {};
      for (const name of HEAVY) {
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
      onPadres["Max Muncy"] = await addPlayer(ctx, w, "Max Muncy", [{ teamId: w.padres, ...IN_2024 }]);
      await addPlayer(ctx, w, "Max Muncy", [{ teamId: w.mets, ...IN_2024 }]);
      const on = { teamOnCardIds: [w.padres] };
      const mk = (number: string, names: string[]) =>
        printCard(ctx, w, { number, pendingPlayerNames: names, extra: on });
      const ids = {
        heavyA: await mk("1", ["Alan Heavy"]),
        heavyB: await mk("2", ["Bert Heavy"]),
        both: await mk("3", HEAVY),
        muncy1: await mk("4", ["Max Muncy"]),
        muncy2: await mk("5", ["Max Muncy"]),
      };
      return { w, onPadres, ids };
    });
  }

  test("a heavy name on a later card ends the call there: that card and the rest come back unvisited", async () => {
    const t = newT();
    const { ids, onPadres } = await world(t);

    const out = await openCards(t, [{ cardId: ids.heavyA }, { cardId: ids.heavyB }, { cardId: ids.muncy1 }]);

    expect(out.unvisited).toEqual([ids.heavyB, ids.muncy1]);
    expect((await card(t, ids.heavyA))!.playerIds).toEqual([onPadres["Alan Heavy"]]);
    // The deferred card is left whole, still waiting; the one after it was never touched.
    expect((await card(t, ids.heavyB))!.playerIds).toBeUndefined();
    expect((await card(t, ids.heavyB))!.pendingPlayerNames).toEqual(["Bert Heavy"]);
    expect((await card(t, ids.muncy1))!.pendingPlayerNames).toEqual(["Max Muncy"]);
  });

  test("the next call, on a fresh cache, links the name the same player the card's team names", async () => {
    const t = newT();
    const { ids, onPadres } = await world(t);
    const first = await openCards(t, [{ cardId: ids.heavyA }, { cardId: ids.heavyB }, { cardId: ids.muncy1 }]);

    const second = await openCards(t, first.unvisited.map((cardId) => ({ cardId })));

    expect(second.unvisited).toEqual([]);
    expect((await card(t, ids.heavyB))!.playerIds).toEqual([onPadres["Bert Heavy"]]);
    expect((await card(t, ids.heavyB))!.pendingPlayerNames).toBeUndefined();
    expect((await card(t, ids.muncy1))!.playerIds).toEqual([onPadres["Max Muncy"]]);
  });

  test("a deferral on the first card hands nothing back, and is asked again by the next call", async () => {
    const t = newT();
    const { ids, onPadres } = await world(t);

    // One card, two heavy names: the second cannot be read whole beside the first.
    const out = await openCards(t, [{ cardId: ids.both }]);

    expect(out.unvisited).toEqual([]);
    const after = (await card(t, ids.both))!;
    expect(after.playerIds).toEqual([onPadres["Alan Heavy"]]);
    expect(after.pendingPlayerNames).toEqual(["Bert Heavy"]);

    // The walk's next open of the card links it.
    expect(await openCards(t, [{ cardId: ids.both }])).toEqual({ linked: [], unvisited: [] });
    const done = (await card(t, ids.both))!;
    expect(done.playerIds).toEqual([onPadres["Alan Heavy"], onPadres["Bert Heavy"]]);
    expect(done.pendingPlayerNames).toBeUndefined();
  });

  test("a deferral on the first card does not end the call at the second: later cards are all visited", async () => {
    const t = newT();
    const { ids, onPadres } = await world(t);

    const out = await openCards(t, [{ cardId: ids.both }, { cardId: ids.muncy1 }, { cardId: ids.muncy2 }]);

    expect(out.unvisited).toEqual([]);
    expect((await card(t, ids.muncy1))!.playerIds).toEqual([onPadres["Max Muncy"]]);
    expect((await card(t, ids.muncy2))!.playerIds).toEqual([onPadres["Max Muncy"]]);
  });
});
