/**
 * NEO-924 — `tidyAnswers.answer` / `answerAs` / `applyAnswerPage`: each of the
 * 19 answer kinds writes what Tidy Up's own tile writes (checked against the
 * tile's public mutation on a twin world), says `alreadySo` on a repeat, and
 * refuses a card it cannot answer without touching it. The caps and the admin
 * gate are in `tidyAnswers.caps.test.ts`, the dry-run rollback in
 * `tidyAnswers.dryRun.test.ts`, the result shapes in `lib/tidyAnswerResults.test.ts`.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import {
  addPlayer,
  printCard,
  seedTidyWorld,
  stampGeneratedTitle,
  WORLD_NOW,
  type TidyWorld,
} from "../lib/testing/tidy-world";
import { addTeam } from "../lib/testing/tidy-world";
import { insertTestCard } from "../lib/testing/card-row";

// Lets one test make a production write throw a plain Error (a bug, not a refusal); passes through otherwise.
const boom = vi.hoisted(() => ({ cardIds: [] as string[] }));
vi.mock("./tidyCards", async (importOriginal) => {
  const original = await importOriginal<typeof import("./tidyCards")>();
  return {
    ...original,
    usePrintRunImpl: (...args: Parameters<typeof original.usePrintRunImpl>) => {
      if (boom.cardIds.includes(args[1].cardId)) throw new Error("db exploded");
      return original.usePrintRunImpl(...args);
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_answers_main_admin", role: "admin" };
type T = ReturnType<typeof convexTest>;
type Ctx = Parameters<Parameters<T["run"]>[0]>[0];
type Card = Id<"cardChecklist">;

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
  vi.useRealTimers();
  vi.restoreAllMocks();
  boom.cardIds = [];
});

/** Seeds the tidy world with its leaves under the set, then whatever the test needs. */
async function seed<X>(t: T, setup: (ctx: Ctx, w: TidyWorld) => Promise<X>) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    await ctx.db.patch(w.set, { children: [w.base, w.insert, w.parallel] });
    return { w, ...(await setup(ctx, w)) };
  });
}

/** The answers, through the internal action, acting as the admin the tile's mutation acts as. */
const answer = (t: T, setId: Id<"selectorOptions">, answers: unknown[], dryRun?: true) =>
  t.action(internal.tidyAnswers.answerAs, {
    userId: ADMIN.subject,
    setId,
    answers: answers as never,
    ...(dryRun ? { dryRun } : {}),
  });
const one = async (t: T, setId: Id<"selectorOptions">, a: unknown) => (await answer(t, setId, [a])).results[0];
const admin = (t: T) => t.withIdentity(ADMIN);
const get = (t: T, id: Card) => t.run((ctx) => ctx.db.get(id));

/** A doc without what a clock or a run id writes, so two worlds can be compared. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => k !== "_creationTime")
        .map(([k, v]) => [k, /(At|Updated)$/.test(k) && typeof v === "number" ? "<time>" : stable(v)]),
    );
  }
  return value;
}
async function world(t: T) {
  await drainScheduled(t);
  return t.run(async (ctx) => {
    const out: Record<string, unknown[]> = {};
    for (const table of ["cardChecklist", "players", "selectorOptions", "attributeTags"] as const) {
      out[table] = (await ctx.db.query(table).collect()).map(stable);
    }
    return out;
  });
}

/**
 * The same fixture twice. One world is answered through `answerAs`, the other
 * through the tile's own mutation(s); the two must end identical.
 */
async function twin<X extends { w: TidyWorld }>(
  setup: (ctx: Ctx, w: TidyWorld) => Promise<Omit<X, "w">>,
  viaAnswer: (t: T, f: X) => Promise<unknown>,
  viaTile: (t: T, f: X) => Promise<unknown>,
) {
  const a = newT();
  const b = newT();
  const fa = (await seed(a, setup)) as unknown as X;
  const fb = (await seed(b, setup)) as unknown as X;
  const result = await viaAnswer(a, fa);
  await viaTile(b, fb);
  const [worldA, worldB] = [await world(a), await world(b)];
  return { result, worldA, worldB, fa, fb };
}

const pendingCards = (ctx: Ctx, w: TidyWorld, names: string[], n = 3) =>
  Promise.all(
    Array.from({ length: n }, (_, i) =>
      printCard(ctx, w, { number: String(i + 1), pendingPlayerNames: names }),
    ),
  );

/** A card linked to `playerId` under `name`. */
const linkedCard = (ctx: Ctx, w: TidyWorld, number: string, playerId: Id<"players">, name: string, extra = {}) =>
  printCard(ctx, w, {
    number,
    extra: { playerIds: [playerId], playerLinks: [{ playerId, nameOnCard: name }], ...extra },
  });

/** A second set in the same sport, with a base checklist and one card. */
async function cardInAnotherSet(ctx: Ctx, w: TidyWorld) {
  const set2 = await ctx.db.insert("selectorOptions", {
    level: "setName", value: "Heritage", parentId: w.brand, platformData: {}, children: [], lastUpdated: WORLD_NOW,
  });
  const base2 = await ctx.db.insert("selectorOptions", {
    level: "variantType", value: "Base", parentId: set2, platformData: {}, children: [], lastUpdated: WORLD_NOW,
  });
  await ctx.db.patch(set2, { children: [base2] });
  return printCard(ctx, { base: base2 }, { number: "9", pendingPlayerNames: ["Ana Test"] });
}

const ANA = "Ana Test";
const BO = "Bo Other";

// ─── names ─────────────────────────────────────────────────────────────────

describe("linkPlayer", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => {
    const ana = await addPlayer(ctx, w, ANA);
    return { ana, cards: await pendingCards(ctx, w, [ANA]) };
  };
  const link = (f: { w: TidyWorld; ana: Id<"players">; cards: Card[] }) => ({
    kind: "linkPlayer" as const, key: "player|ana test|s", printed: ANA, sportId: f.w.sport, playerId: f.ana, cardIds: f.cards,
  });

  test("applies to every waiting card and ends as the tile's answer plus Apply to all does", async () => {
    type F = { w: TidyWorld; ana: Id<"players">; cards: Card[] };
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, link(f)),
      async (t, f) => {
        await admin(t).mutation(api.tidyNames.answerName, {
          cardId: f.cards[0], kind: "player", name: ANA, sportId: f.w.sport, answer: { kind: "linkPlayer", playerId: f.ana },
        });
        await admin(t).action(api.tidyNames.applyNameToAll, {
          cardId: f.cards[0], kind: "player", name: ANA, answer: { kind: "linkPlayer", playerId: f.ana },
        });
      },
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 3, alreadySo: 0, refused: [] } });
    expect(worldA).toEqual(worldB);
  });

  test("the cards are linked in the database", async () => {
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, link(f));
    for (const id of f.cards) {
      const c = (await get(t, id))!;
      expect(c.playerIds).toEqual([f.ana]);
      expect(c.playerLinks).toEqual([{ playerId: f.ana, nameOnCard: ANA }]);
      expect(c.pendingPlayerNames ?? []).toEqual([]);
    }
  });

  test.each([
    ["a zero-width space", "Ana\u200b Test"],
    ["a variation selector", "Ana\ufe0f Test"],
    ["a Hangul filler", "Ana\u3164 Test"],
    // Read as whitespace by the name key, so the stripped echo "AnaTest" only matches once both sides are stripped.
    ["a line separator", "Ana\u2028Test"],
  ])("a stored name with %s is answered by its stripped form", async (_label, stored) => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const ana = await addPlayer(ctx, w, ANA);
      return { ana, cards: await pendingCards(ctx, w, [stored]) };
    });
    // What the MCP shows an agent is the stripped name; that is what comes back.
    const echoed = stored.replace(/[\u200b\ufe0f\u3164\u2028]/g, "");
    expect(echoed).not.toBe(stored);
    const out = await one(t, f.w.set, { ...link(f), printed: echoed });
    expect(out).toMatchObject({ status: "applied", cards: { applied: 3, alreadySo: 0, refused: [] } });
    for (const id of f.cards) {
      const c = (await get(t, id))!;
      expect(c.playerIds).toEqual([f.ana]);
      expect(c.playerLinks).toEqual([{ playerId: f.ana, nameOnCard: stored }]);
      expect(c.pendingPlayerNames ?? []).toEqual([]);
    }
    // And the stripped echo again is a repeat.
    expect(await one(t, f.w.set, { ...link(f), printed: echoed })).toMatchObject({ status: "alreadySo" });
  });

  test("an answer that matches a card as printed never reads the stripped spelling: a stored name that only matches once stripped stays refused", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const ana = await addPlayer(ctx, w, ANA);
      const cards = await pendingCards(ctx, w, ["AnaTest"]);
      // The name key reads the line separator as a space, so this is "ana test"; stripped it is "anatest".
      const hidden = await printCard(ctx, w, { number: "7", pendingPlayerNames: ["Ana\u2028Test"] });
      return { w, ana, cards, hidden };
    });
    const before = await get(t, f.hidden);
    const out = await one(t, f.w.set, { ...link(f), printed: "AnaTest", cardIds: [...f.cards, f.hidden] });
    expect(out.status).toBe("partial");
    expect(out.cards.applied).toBe(3);
    expect(out.cards.refused).toEqual([{ cardId: f.hidden, reason: "That name isn't on this card." }]);
    expect(await get(t, f.hidden)).toEqual(before);
  });

  test("a repeat is alreadySo on every card and writes nothing", async () => {
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, link(f));
    const before = await world(t);
    const again = await one(t, f.w.set, link(f));
    expect(again).toMatchObject({ status: "alreadySo", cards: { applied: 0, alreadySo: 3, refused: [] } });
    expect(await world(t)).toEqual(before);
  });

  test("a card linked to someone else, and a card without the name, are refused and left as they were", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const base = await setup(ctx, w);
      const bo = await addPlayer(ctx, w, BO);
      const taken = await linkedCard(ctx, w, "4", bo, ANA);
      const none = await printCard(ctx, w, { number: "5", pendingPlayerNames: ["Somebody Else"] });
      return { ...base, bo, taken, none };
    });
    const before = [await get(t, f.taken), await get(t, f.none)];
    const out = await one(t, f.w.set, { ...link(f), cardIds: [...f.cards, f.taken, f.none] });
    expect(out.status).toBe("partial");
    expect(out.cards.applied).toBe(3);
    expect(out.cards.refused).toEqual([
      { cardId: f.taken, reason: `This card is already linked to ${BO}.` },
      { cardId: f.none, reason: "That name isn't on this card." },
    ]);
    expect([await get(t, f.taken), await get(t, f.none)]).toEqual(before);
  });

  test("a player from another sport is refused as the tile refuses it", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const hockey = await ctx.db.insert("selectorOptions", {
        level: "sport", value: "Hockey", platformData: {}, children: [], lastUpdated: WORLD_NOW,
      });
      const puck = await addPlayer(ctx, { sport: hockey }, "Unrelated Puck");
      return { puck, cards: await pendingCards(ctx, w, [ANA], 2) };
    });
    const out = await one(t, f.w.set, { kind: "linkPlayer", key: "k", printed: ANA, sportId: f.w.sport, playerId: f.puck, cardIds: f.cards });
    expect(out).toMatchObject({ status: "refused", cards: { applied: 0 } });
    expect(out.cards.refused.map((r) => r.reason)).toEqual(["That player isn't in this sport.", "That player isn't in this sport."]);
    expect((await get(t, f.cards[0]))!.pendingPlayerNames).toEqual([ANA]);
  });

  test("a head card the write refuses rolls the whole page back and refuses every card of it, the already-linked one included", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const hockey = await ctx.db.insert("selectorOptions", {
        level: "sport", value: "Hockey", platformData: {}, children: [], lastUpdated: WORLD_NOW,
      });
      const puck = await addPlayer(ctx, { sport: hockey }, "Unrelated Puck");
      const linked = await linkedCard(ctx, w, "1", puck, ANA);
      const waiting = await printCard(ctx, w, { number: "2", pendingPlayerNames: [ANA] });
      return { puck, linked, waiting };
    });
    const before = await world(t);
    const out = await one(t, f.w.set, { kind: "linkPlayer", key: "k", printed: ANA, sportId: f.w.sport, playerId: f.puck, saveAsAlias: true, cardIds: [f.linked, f.waiting] });
    expect(out).toMatchObject({ status: "refused", cards: { applied: 0, alreadySo: 0 } });
    expect(out.cards.refused).toEqual([
      { cardId: f.linked, reason: "That player isn't in this sport." },
      { cardId: f.waiting, reason: "That player isn't in this sport." },
    ]);
    expect(await world(t)).toEqual(before);
  });

  describe("an offered player who plays another sport and answers to the name only through the set's history", () => {
    /** The history is a card on another checklist of this set, linked to the player under the printed name. */
    const setupHistory = (withHistory: boolean) => async (ctx: Ctx, w: TidyWorld) => {
      const hoops = await ctx.db.insert("selectorOptions", {
        level: "sport", value: "Basketball", platformData: {}, children: [], lastUpdated: WORLD_NOW,
      });
      const earvin = await addPlayer(ctx, { sport: hoops }, "Earvin Johnson");
      if (withHistory) {
        // Two players in the history make the name a choice (one alone would be an automatic link),
        // so the lookup offers both and the pick needs the history proof.
        const other = await addPlayer(ctx, { sport: hoops }, "Other Johnson");
        for (const [number, playerId] of [["H1", earvin], ["H2", other]] as const) {
          await insertTestCard(ctx, {
            selectorOptionId: w.insert, cardNumber: number, cardName: "Earlier", platformData: {}, sortOrder: 0, lastUpdated: 1,
            playerIds: [playerId], playerLinks: [{ playerId, nameOnCard: "Magic Johnson" }],
          });
        }
      }
      const cards = await Promise.all(
        [1, 2, 3].map((n) => printCard(ctx, w, { number: String(n), printed: [{ kind: "player", name: "Magic Johnson" }] })),
      );
      return { earvin, cards };
    };
    const link = (f: { w: TidyWorld; earvin: Id<"players">; cards: Card[] }) => ({
      kind: "linkPlayer", key: "k", printed: "Magic Johnson", sportId: f.w.sport, playerId: f.earvin, cardIds: f.cards,
    });

    test("the history proof runs first, as answerOfferedName runs it, and every card links", async () => {
      const t = newT();
      const f = await seed(t, setupHistory(true));
      const out = await one(t, f.w.set, link(f));
      expect(out).toMatchObject({ status: "applied", cards: { applied: 3, refused: [] } });
      const cards = await Promise.all(f.cards.map((id) => get(t, id)));
      expect(cards.map((c) => c!.playerIds)).toEqual(Array(3).fill([f.earvin]));
    });

    test("a foreign card named first does not stand in for the set: the proof is read from the first card in the set", async () => {
      const t = newT();
      const f = await seed(t, async (ctx, w) => ({ ...(await setupHistory(true)(ctx, w)), foreign: await cardInAnotherSet(ctx, w) }));
      const foreignBefore = await get(t, f.foreign);
      const out = await one(t, f.w.set, { ...link(f), cardIds: [f.foreign, ...f.cards] });
      expect(out).toMatchObject({ status: "partial", cards: { applied: 3, refused: [{ cardId: f.foreign, reason: "That card isn't in this set." }] } });
      expect(await get(t, f.foreign)).toEqual(foreignBefore);
    });

    test("a proof read for one checklist is not applied to a head card on another: the ordinary sport check runs", async () => {
      const t = newT();
      const f = await seed(t, async (ctx, w) => {
        const base = await setupHistory(true)(ctx, w);
        const other = (await ctx.db.query("players").collect()).find((p) => p.name === "Other Johnson")!._id;
        // The first card named sits on the base checklist and is taken by another player; the card that waits is on the parallel's.
        const taken = await linkedCard(ctx, w, "4", other, "Magic Johnson");
        const elsewhere = await printCard(ctx, w, { leaf: w.parallel, number: "5", printed: [{ kind: "player", name: "Magic Johnson" }] });
        return { ...base, taken, elsewhere };
      });
      const out = await one(t, f.w.set, { ...link(f), cardIds: [f.taken, f.elsewhere] });
      expect(out.cards.applied).toBe(0);
      expect(out.cards.refused.map((r) => r.reason)).toEqual(Array(2).fill("That player isn't in this sport."));
      expect((await get(t, f.elsewhere))!.playerIds).toBeUndefined();
    });

    test("without that history the same pick is refused by the sport check, cards untouched", async () => {
      const t = newT();
      const f = await seed(t, setupHistory(false));
      const out = await one(t, f.w.set, link(f));
      expect(out.status).toBe("refused");
      expect(out.cards.refused.map((r) => r.reason)).toEqual(Array(3).fill("That player isn't in this sport."));
      expect((await get(t, f.cards[0]))!.playerIds).toBeUndefined();
    });
  });
});

describe("createPlayer", () => {
  const NEW = "Zed Newname";
  const setup = async (ctx: Ctx, w: TidyWorld) => ({ cards: await pendingCards(ctx, w, [NEW]) });
  type F = { w: TidyWorld; cards: Card[] };
  const create = (f: F, extra = {}) => ({
    kind: "createPlayer" as const, key: "player|zed newname|s", printed: NEW, sportId: f.w.sport, cardIds: f.cards, ...extra,
  });

  test("makes the player once, links every card, and ends as the tile's Add as new player plus Apply to all does", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, create(f)),
      async (t, f) => {
        const { playerId } = await admin(t).mutation(api.tidyNames.createPlayer, {
          cardId: f.cards[0], name: NEW, sportId: f.w.sport,
        });
        await admin(t).action(api.tidyNames.applyNameToAll, {
          cardId: f.cards[0], kind: "player", name: NEW, answer: { kind: "linkPlayer", playerId },
        });
      },
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 3 }, player: { name: NEW } });
    expect(worldA).toEqual(worldB);
  });

  test.each([
    ["a zero-width space", "Zed\u200b Newname"],
    ["a line separator", "Zed\u2028Newname"],
  ])("a stored name with %s is created from its stripped form", async (_label, stored) => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ cards: await pendingCards(ctx, w, [stored]) }));
    // What the MCP shows an agent is the stripped name; that is what comes back.
    const echoed = stored.replace(/[\u200b\u2028]/g, "");
    expect(echoed).not.toBe(stored);
    const out = await one(t, f.w.set, create(f, { printed: echoed }));
    expect(out).toMatchObject({ status: "applied", cards: { applied: 3, refused: [] } });
    const players = await t.run((ctx) => ctx.db.query("players").collect());
    expect(players).toHaveLength(1);
    for (const id of f.cards) {
      const c = (await get(t, id))!;
      expect(c.playerIds).toEqual([players[0]._id]);
      expect(c.playerLinks).toEqual([{ playerId: players[0]._id, nameOnCard: stored }]);
      expect(c.pendingPlayerNames ?? []).toEqual([]);
    }
  });

  test("the new player is named as the question printed it, when the card stores the same name under another spelling", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ cards: await pendingCards(ctx, w, ["Jose Ramirez"]) }));
    const out = await one(t, f.w.set, create(f, { printed: "José Ramírez" }));
    expect(out).toMatchObject({ status: "applied", cards: { applied: 3, refused: [] }, player: { name: "José Ramírez" } });
    const players = await t.run((ctx) => ctx.db.query("players").collect());
    expect(players.map((p) => p.name)).toEqual(["José Ramírez"]);
    for (const id of f.cards) {
      expect((await get(t, id))!.playerLinks).toEqual([{ playerId: players[0]._id, nameOnCard: "Jose Ramirez" }]);
    }
  });

  test("an echo that carries an invisible character the stored name lacks is read stripped, only once as printed matches nothing", async () => {
    const t = newT();
    const f = await seed(t, setup);
    const out = await one(t, f.w.set, create(f, { printed: "Zed\u200b Newname" }));
    expect(out).toMatchObject({ status: "applied", cards: { applied: 3, refused: [] } });
    const players = await t.run((ctx) => ctx.db.query("players").collect());
    expect(players).toHaveLength(1);
    for (const id of f.cards) expect((await get(t, id))!.playerLinks).toEqual([{ playerId: players[0]._id, nameOnCard: NEW }]);
  });

  test("a stint given with the answer lands on the new player and is shown in the result", async () => {
    const t = newT();
    const f = await seed(t, setup);
    const out = await one(t, f.w.set, create(f, { stints: [{ teamId: f.w.padres, fromYear: 2020, toYear: 2022 }] }));
    expect(out.player).toEqual({ name: NEW, career: [{ teamName: "San Diego Padres", fromYear: 2020, toYear: 2022 }] });
    const players = await t.run((ctx) => ctx.db.query("players").collect());
    expect(players.map((p) => p.teamYears)).toEqual([[{ teamId: f.w.padres, fromYear: 2020, toYear: 2022 }]]);
  });

  test("a repeat refuses the linked cards, says whose they are, and makes no second player", async () => {
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, create(f));
    const again = await one(t, f.w.set, create(f));
    expect(again.status).toBe("refused");
    expect(again.cards.refused.map((r) => r.reason)).toEqual(Array(3).fill(`This card is already linked to ${NEW}.`));
    expect(await t.run(async (ctx) => (await ctx.db.query("players").collect()).length)).toBe(1);
  });

  test("a card without the name is refused, and no player is made for it", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ cards: [await printCard(ctx, w, { number: "1", pendingPlayerNames: ["Somebody Else"] })] }));
    const out = await one(t, f.w.set, create(f));
    expect(out).toMatchObject({ status: "refused", cards: { applied: 0, refused: [{ reason: "That name isn't on this card." }] } });
    expect(await t.run((ctx) => ctx.db.query("players").collect())).toEqual([]);
  });

  test("past 50 cards the second page links to the player the first made, not a second one", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ cards: await pendingCards(ctx, w, [NEW], 60) }));
    const out = await one(t, f.w.set, create(f));
    expect(out).toMatchObject({ status: "applied", cards: { applied: 60, refused: [] } });
    const players = await t.run((ctx) => ctx.db.query("players").collect());
    expect(players).toHaveLength(1);
    const cards = await Promise.all(f.cards.map((id) => get(t, id)));
    expect(cards.every((c) => c!.playerIds?.[0] === players[0]._id && !(c!.pendingPlayerNames ?? []).length)).toBe(true);
  });
});

describe("notEntity", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => ({ cards: await pendingCards(ctx, w, ["Checklist Header"]) });
  type F = { w: TidyWorld; cards: Card[] };
  const not = (f: F, cardIds = f.cards) => ({
    kind: "notEntity" as const, key: "player|checklist header|s", printed: "Checklist Header", sportId: f.w.sport, cardIds,
  });

  test("takes the name off every card and ends as the tile's Not a player plus Apply to all does", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, not(f)),
      async (t, f) => {
        await admin(t).mutation(api.tidyNames.answerName, {
          cardId: f.cards[0], kind: "player", name: "Checklist Header", sportId: f.w.sport, answer: { kind: "notEntity" },
        });
        await admin(t).action(api.tidyNames.applyNameToAll, {
          cardId: f.cards[0], kind: "player", name: "Checklist Header", answer: { kind: "notEntity" },
        });
      },
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 3 } });
    expect(worldA).toEqual(worldB);
  });

  test("a repeat is alreadySo, and a card linked to a player is refused untouched", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const base = await setup(ctx, w);
      const bo = await addPlayer(ctx, w, BO);
      return { ...base, bo, taken: await linkedCard(ctx, w, "4", bo, "Checklist Header") };
    });
    await one(t, f.w.set, not(f));
    const taken = await get(t, f.taken);
    const again = await one(t, f.w.set, not(f, [...f.cards, f.taken]));
    expect(again.status).toBe("partial");
    expect(again.cards).toMatchObject({ applied: 0, alreadySo: 3, refused: [{ cardId: f.taken, reason: `This card is already linked to ${BO}.` }] });
    expect(await get(t, f.taken)).toEqual(taken);
  });
});

describe("linkTeam", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => ({
    cards: await Promise.all(
      [1, 2, 3].map((n) => printCard(ctx, w, { number: String(n), printed: [{ kind: "team", name: "Padres" }] })),
    ),
  });
  type F = { w: TidyWorld; cards: Card[] };
  const link = (f: F, cardIds = f.cards) => ({
    kind: "linkTeam" as const, key: "team|padres|s", printed: "Padres", sportId: f.w.sport, teamId: f.w.padres, cardIds,
  });

  test("links the team on every card and ends as the tile's team answer plus Apply to all does", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, link(f)),
      async (t, f) => {
        await admin(t).mutation(api.tidyNames.answerName, {
          cardId: f.cards[0], kind: "team", name: "Padres", sportId: f.w.sport, answer: { kind: "linkTeam", teamId: f.w.padres },
        });
        await admin(t).action(api.tidyNames.applyNameToAll, {
          cardId: f.cards[0], kind: "team", name: "Padres", answer: { kind: "linkTeam", teamId: f.w.padres },
        });
      },
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 3 } });
    expect(worldA).toEqual(worldB);
  });

  test("a repeat is alreadySo, and a card that never printed the team is refused", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const base = await setup(ctx, w);
      return { ...base, none: await printCard(ctx, w, { number: "4", printed: [{ kind: "team", name: "Mets" }] }) };
    });
    await one(t, f.w.set, link(f));
    const none = await get(t, f.none);
    const again = await one(t, f.w.set, link(f, [...f.cards, f.none]));
    expect(again.cards).toMatchObject({ applied: 0, alreadySo: 3, refused: [{ cardId: f.none, reason: "That name isn't on this card." }] });
    expect(await get(t, f.none)).toEqual(none);
  });

  test("a team from another sport is refused", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const hockey = await ctx.db.insert("selectorOptions", {
        level: "sport", value: "Hockey", platformData: {}, children: [], lastUpdated: WORLD_NOW,
      });
      return { ...(await setup(ctx, w)), flames: await addTeam(ctx, { sport: hockey }, "Calgary", "Flames") };
    });
    const before = await world(t);
    const out = await one(t, f.w.set, { ...link(f), teamId: f.flames, saveAsAlias: true });
    expect(out.status).toBe("refused");
    expect(out.cards.refused[0].reason).toBe("That team isn't in this sport.");
    // the throw rolls the page back: no alias is left on the team
    expect(await world(t)).toEqual(before);
  });
});

describe("editNames", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => {
    const ana = await addPlayer(ctx, w, ANA);
    return { ana, cards: await pendingCards(ctx, w, ["Leaders"], 2) };
  };
  type F = { w: TidyWorld; ana: Id<"players">; cards: Card[] };
  const edit = (f: F, text = `${ANA} / Nobody Atall`) => ({
    kind: "editNames" as const, key: "needsName|c", cardId: f.cards[0], text, cardIds: [f.cards[0]],
  });

  test("rewrites the card's names as the tile's edit does", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, edit(f)),
      (t, f) => admin(t).mutation(api.tidyEditNames.editCardNames, { cardId: f.cards[0], text: `${ANA} / Nobody Atall` }),
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 1 } });
    expect(worldA).toEqual(worldB);
  });

  test("a repeat is alreadySo: the names the card shows already read as the text, so nothing is written", async () => {
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, edit(f));
    const before = await world(t);
    const again = await one(t, f.w.set, edit(f));
    expect(again).toMatchObject({ status: "alreadySo", cards: { applied: 0, alreadySo: 1, refused: [] } });
    expect(await world(t)).toEqual(before);
  });

  test("text the tile would trim is compared and written trimmed: padded text against the stored names is alreadySo and writes nothing", async () => {
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, edit(f));
    const before = await world(t);
    const padded = await one(t, f.w.set, edit(f, ` ${ANA} / Nobody Atall\n`));
    expect(padded).toMatchObject({ status: "alreadySo", cards: { applied: 0, alreadySo: 1, refused: [] } });
    expect(await world(t)).toEqual(before);
  });

  test("padded text with a line break is written as the tile submits it (one line, trimmed)", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, edit(f, `  ${ANA} /\nNobody Atall \n`)),
      (t, f) => admin(t).mutation(api.tidyEditNames.editCardNames, { cardId: f.cards[0], text: `${ANA} / Nobody Atall` }),
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 1 } });
    expect(worldA).toEqual(worldB);
  });

  test("another card named in cardIds is refused, untouched; text that is no name is refused", async () => {
    const t = newT();
    const f = await seed(t, setup);
    const other = await get(t, f.cards[1]);
    const out = await one(t, f.w.set, { ...edit(f), cardIds: f.cards });
    expect(out.cards.refused).toEqual([{ cardId: f.cards[1], reason: "This answer is for the card named in cardId only." }]);
    expect(await get(t, f.cards[1])).toEqual(other);
    const blank = await one(t, f.w.set, edit(f, "   "));
    expect(blank).toMatchObject({ status: "refused", cards: { applied: 0 } });
  });
});

// ─── teams ─────────────────────────────────────────────────────────────────

describe("setTeams", () => {
  /** Cards of one player line, none with a team. */
  const setup = async (ctx: Ctx, w: TidyWorld, n = 3) => {
    const ana = await addPlayer(ctx, w, ANA);
    const cards: Card[] = [];
    for (let i = 1; i <= n; i += 1) cards.push(await linkedCard(ctx, w, String(i), ana, ANA));
    return { ana, cards };
  };
  type F = { w: TidyWorld; ana: Id<"players">; cards: Card[] };
  const set = (f: F, cardIds = f.cards, teamIds = [f.w.padres]) => ({ kind: "setTeams" as const, key: "noTeam|c", teamIds, cardIds });

  test("gives every card the team and ends as the tile's team answer plus Apply to the line does", async () => {
    const { result, worldA, worldB } = await twin<F>(
      (ctx, w) => setup(ctx, w),
      (t, f) => one(t, f.w.set, set(f)),
      async (t, f) => {
        await admin(t).mutation(api.selectorOptions.updateCard, { id: f.cards[0], teamOnCardIds: [f.w.padres], regenerateListing: true });
        await admin(t).mutation(api.tidyCards.applyTeamToPlayerCards, {
          sourceCardId: f.cards[0], teamIds: [f.w.padres], cardIds: f.cards.slice(1),
        });
      },
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 3, refused: [] } });
    expect(worldA).toEqual(worldB);
  });

  test("a repeat is alreadySo on every card", async () => {
    const t = newT();
    const f = await seed(t, (ctx, w) => setup(ctx, w));
    await one(t, f.w.set, set(f));
    const before = await world(t);
    const again = await one(t, f.w.set, set(f));
    expect(again).toMatchObject({ status: "alreadySo", cards: { applied: 0, alreadySo: 3 } });
    expect(await world(t)).toEqual(before);
  });

  test("a card that already has another team is refused, names it and keeps it", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const base = await setup(ctx, w);
      return { ...base, metsCard: await linkedCard(ctx, w, "4", base.ana, ANA, { teamOnCardIds: [w.mets] }) };
    });
    const out = await one(t, f.w.set, set(f, [...f.cards, f.metsCard]));
    expect(out.status).toBe("partial");
    expect(out.cards.applied).toBe(3);
    expect(out.cards.refused).toEqual([{ cardId: f.metsCard, reason: "This card is already linked to New York Mets." }]);
    expect((await get(t, f.metsCard))!.teamOnCardIds).toEqual([f.w.mets]);
  });

  test("past 50 cards the second page copies from the card the first gave the team", async () => {
    const t = newT();
    const f = await seed(t, (ctx, w) => setup(ctx, w, 60));
    const out = await one(t, f.w.set, set(f));
    expect(out).toMatchObject({ status: "applied", cards: { applied: 60, refused: [] } });
    const cards = await Promise.all(f.cards.map((id) => get(t, id)));
    expect(cards.every((c) => c!.teamOnCardIds?.[0] === f.w.padres)).toBe(true);
  });
});

describe("noTeam", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => {
    const ana = await addPlayer(ctx, w, ANA);
    const cards: Card[] = [];
    for (const n of ["1", "2", "3"]) cards.push(await linkedCard(ctx, w, n, ana, ANA));
    return { ana, cards };
  };
  type F = { w: TidyWorld; ana: Id<"players">; cards: Card[] };

  test("confirms No Team on every card as the tile's button does", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, { kind: "noTeam", key: "noTeam|c", cardIds: f.cards }),
      async (t, f) => {
        for (const cardId of f.cards) await admin(t).mutation(api.cardChecklist.confirmCardNoTeam, { cardId, regenerateListing: true });
      },
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 3 } });
    expect(worldA).toEqual(worldB);
  });

  test("a repeat is alreadySo and does not re-stamp; a card with a team is refused untouched", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const base = await setup(ctx, w);
      return { ...base, teamed: await linkedCard(ctx, w, "4", base.ana, ANA, { teamOnCardIds: [w.padres] }) };
    });
    await one(t, f.w.set, { kind: "noTeam", key: "k", cardIds: f.cards });
    const stamped = await get(t, f.cards[0]);
    const teamed = await get(t, f.teamed);
    const again = await one(t, f.w.set, { kind: "noTeam", key: "k", cardIds: [...f.cards, f.teamed] });
    expect(again.cards).toMatchObject({ applied: 0, alreadySo: 3, refused: [{ cardId: f.teamed, reason: "This card is already linked to San Diego Padres." }] });
    expect(await get(t, f.cards[0])).toEqual(stamped);
    expect(await get(t, f.teamed)).toEqual(teamed);
  });
});

// NEO-1109 — the answers a team name takes besides linking.
describe("a team name that is no team", () => {
  const TEXT = "All Star Team";
  const setup = async (ctx: Ctx, w: TidyWorld) => ({
    cards: await Promise.all(
      [1, 2, 3].map((n) =>
        printCard(ctx, w, {
          number: String(n),
          pendingTeamNames: [TEXT, "Mets"],
          extra: { teamOnCardIds: [w.padres] },
        }),
      ),
    ),
  });
  type F = { w: TidyWorld; cards: Card[] };
  const notATeam = (f: F, cardIds = f.cards) => ({
    kind: "notEntity" as const, key: "team|all star team|s", printed: TEXT, sportId: f.w.sport, cardIds,
  });

  test("Not a team drops that name only and ends as the tile's button plus Apply to all does", async () => {
    const { result, worldA, worldB, fa } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, notATeam(f)),
      async (t, f) => {
        await admin(t).mutation(api.tidyNames.answerName, {
          cardId: f.cards[0], kind: "team", name: TEXT, sportId: f.w.sport, answer: { kind: "notEntity" },
        });
        await admin(t).action(api.tidyNames.applyNameToAll, {
          cardId: f.cards[0], kind: "team", name: TEXT, answer: { kind: "notEntity" },
        });
      },
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 3, alreadySo: 0, refused: [] } });
    expect(worldA).toEqual(worldB);
    for (const card of worldA.cardChecklist as Doc<"cardChecklist">[]) {
      expect(card.pendingTeamNames).toEqual(["Mets"]);
      expect(card.teamOnCardIds).toEqual([fa.w.padres]);
    }
  });

  test.each(["Team|all star team|s", "teams|all star team|s", "all star team", ""])(
    "a key that is neither a team's nor a player's (%j) is refused, the text still waiting",
    async (key) => {
      const t = newT();
      const f = await seed(t, setup);
      const before = await world(t);
      const out = await one(t, f.w.set, { ...notATeam(f), key });
      expect(out.cards).toMatchObject({ applied: 0, alreadySo: 0 });
      expect(out.cards.refused.map((r) => r.cardId)).toEqual(f.cards);
      expect(await world(t)).toEqual(before);
    },
  );

  test("a repeat is alreadySo and writes nothing", async () => {
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, notATeam(f));
    const before = await world(t);
    const again = await one(t, f.w.set, notATeam(f));
    expect(again).toMatchObject({ status: "alreadySo", cards: { applied: 0, alreadySo: 3, refused: [] } });
    expect(await world(t)).toEqual(before);
  });

  test("the preview says what the answer then does, and writes nothing", async () => {
    const t = newT();
    const f = await seed(t, setup);
    const before = await world(t);
    const preview = (await answer(t, f.w.set, [notATeam(f)], true)).results[0];
    expect(await world(t)).toEqual(before);
    const real = await one(t, f.w.set, notATeam(f));
    expect(preview.cards).toEqual(real.cards);
    expect(preview.status).toBe(real.status);
    expect(preview.titles).toEqual(real.titles);
  });

  test("a player Not a player for the same words leaves the team text alone", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({
      card: await printCard(ctx, w, { number: "1", pendingPlayerNames: [TEXT], pendingTeamNames: [TEXT] }),
    }));
    await one(t, f.w.set, {
      kind: "notEntity", key: "player|all star team|s", printed: TEXT, sportId: f.w.sport, cardIds: [f.card],
    });
    const card = (await get(t, f.card))!;
    expect(card.pendingPlayerNames).toBeUndefined();
    expect(card.pendingTeamNames).toEqual([TEXT]);
  });

  test.each([
    ["not yet stamped", undefined],
    ["already stamped", 1_700_000_000_000],
  ])("No Team on a card %s clears the text; preview and apply agree; a repeat is alreadySo", async (_label, stamp) => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({
      card: await printCard(ctx, w, {
        number: "1",
        pendingTeamNames: [TEXT],
        extra: { listingTitle: `Stale ${TEXT}`, ...(stamp ? { teamNoneConfirmedAt: stamp } : {}) },
      }),
    }));
    const noTeam = { kind: "noTeam" as const, key: "team|all star team|s", cardIds: [f.card] };
    const before = await get(t, f.card);
    const preview = (await answer(t, f.w.set, [noTeam], true)).results[0];
    expect(await get(t, f.card)).toEqual(before);

    const real = await one(t, f.w.set, noTeam);
    expect(real).toMatchObject({ status: "applied", cards: { applied: 1, alreadySo: 0, refused: [] } });
    expect(preview.cards).toEqual(real.cards);
    expect(preview.titles).toEqual(real.titles);
    const card = (await get(t, f.card))!;
    expect(card.pendingTeamNames).toBeUndefined();
    expect(card.teamNoneConfirmedAt).toBeDefined();
    expect(card.listingTitle).not.toContain(TEXT);

    const again = await one(t, f.w.set, noTeam);
    expect(again.cards).toMatchObject({ applied: 0, alreadySo: 1, refused: [] });
  });
});

// ─── sources, names and text ───────────────────────────────────────────────

describe("pickSource", () => {
  const entry = {
    field: "players" as const,
    values: [
      { value: ["Aaron Judge"], sources: ["bsc"] },
      { value: ["Juan Soto"], sources: ["sportlots"] },
    ],
  };
  const setup = async (ctx: Ctx, w: TidyWorld) => {
    const judge = await addPlayer(ctx, w, "Aaron Judge");
    return {
      judge,
      open: await printCard(ctx, w, { number: "1", extra: { sourceDisagreements: [entry] } }),
      settled: await printCard(ctx, w, { number: "2", pendingPlayerNames: ["Aaron Judge"] }),
    };
  };
  type F = { w: TidyWorld; judge: Id<"players">; open: Card; settled: Card };
  const pick = (f: F, cardIds = [f.open]) => ({
    kind: "pickSource" as const, key: "sourcesDisagree|c", cardId: f.open, field: "players" as const, value: ["Aaron Judge"], cardIds,
  });

  test("picks the source's value as the tile's pick does", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, pick(f)),
      (t, f) => admin(t).mutation(api.tidyCards.pickSourceValue, { cardId: f.open, field: "players", value: ["Aaron Judge"] }),
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 1 } });
    expect(worldA).toEqual(worldB);
  });

  test("a repeat, and a card that has no disagreement left, are alreadySo", async () => {
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, pick(f));
    const before = await world(t);
    const again = await one(t, f.w.set, pick(f));
    expect(again).toMatchObject({ status: "alreadySo", cards: { alreadySo: 1 } });
    expect(await world(t)).toEqual(before);
  });

  test("a value the sources never gave is refused and the disagreement stays", async () => {
    const t = newT();
    const f = await seed(t, setup);
    const out = await one(t, f.w.set, { ...pick(f), value: ["Somebody Else"] });
    expect(out).toMatchObject({ status: "refused", cards: { refused: [{ cardId: f.open, reason: "That isn't one of the values the sources gave." }] } });
    expect((await get(t, f.open))!.sourceDisagreements).toEqual([entry]);
  });

  // NEO-1020 — with no disagreement open, the value is read, not assumed.
  const REFUSAL = "The sources don't disagree on this card. Use card_edit to change it.";
  const closed = async (ctx: Ctx, w: TidyWorld) => {
    const judge = await addPlayer(ctx, w, "Aaron Judge");
    const soto = await addPlayer(ctx, w, "Juan Soto");
    return {
      teamed: await printCard(ctx, w, { number: "1", extra: { teamOnCardIds: [w.padres, w.mets] } }),
      players: await printCard(ctx, w, {
        number: "2",
        pendingPlayerNames: ["Waiting Person"],
        extra: {
          playerIds: [judge, soto],
          playerLinks: [
            { playerId: judge, nameOnCard: "A. Judge" },
            { playerId: soto, nameOnCard: "Juan Soto" },
          ],
        },
      }),
      stamped: await printCard(ctx, w, { number: "3", extra: { teamNoneConfirmedAt: 1 } }),
      bare: await printCard(ctx, w, { number: "4" }),
    };
  };
  const ask = async (cardKey: "teamed" | "players" | "stamped" | "bare", field: "players" | "teams", value: string[]) => {
    const t = newT();
    const f = await seed(t, closed);
    const cardId = f[cardKey];
    const before = await world(t);
    const out = await one(t, f.w.set, { kind: "pickSource", key: "k", cardId, cardIds: [cardId], field, value });
    expect(await world(t)).toEqual(before);
    return out;
  };

  test.each([
    ["the card's own teams, in any order", "teamed", "teams", ["New York Mets", "San Diego Padres"]],
    ["players as printed or as NB spells them", "players", "players", ["Juan Soto", "Waiting Person", "Aaron Judge"]],
    ["players as the card prints them", "players", "players", ["a. judge", "juan soto", "waiting person"]],
    ["no team on a card stamped No Team", "stamped", "teams", []],
  ] as const)("%s is alreadySo", async (_label, card, field, value) => {
    expect(await ask(card, field, [...value])).toMatchObject({ status: "alreadySo", cards: { alreadySo: 1 } });
  });

  test.each([
    ["a made-up team", "teamed", "teams", ["Gotham Knights"]],
    ["one of the card's two teams", "teamed", "teams", ["San Diego Padres"]],
    ["a player short", "players", "players", ["Aaron Judge", "Juan Soto"]],
    ["no team on a card nobody ruled on", "bare", "teams", []],
  ] as const)("%s is refused", async (_label, card, field, value) => {
    const out = await ask(card, field, [...value]);
    expect(out).toMatchObject({ status: "refused" });
    expect(out.cards.refused).toMatchObject([{ reason: REFUSAL }]);
  });
});

describe("cardName", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => ({ cards: [await printCard(ctx, w, { number: "1" }), await printCard(ctx, w, { number: "2" })] });
  type F = { w: TidyWorld; cards: Card[] };
  const name = (f: F, text = "Team Card") => ({ kind: "cardName" as const, key: "needsName|c", cardId: f.cards[0], name: text, cardIds: [f.cards[0]] });

  test("names the card as the tile's save does, and a repeat is alreadySo", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, name(f)),
      (t, f) => admin(t).mutation(api.selectorOptions.updateCard, { id: f.cards[0], cardName: "Team Card", regenerateListing: true }),
    );
    expect(result.status).toBe("applied");
    expect(worldA).toEqual(worldB);
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, name(f));
    expect(await one(t, f.w.set, name(f, "  Team   Card "))).toMatchObject({ status: "alreadySo" });
  });

  test("a blank or placeholder name is refused and the card keeps its name; another card in cardIds is refused", async () => {
    const t = newT();
    const f = await seed(t, setup);
    const before = await get(t, f.cards[0]);
    const out = await one(t, f.w.set, name(f, "  "));
    expect(out).toMatchObject({ status: "refused", cards: { refused: [{ reason: "Type what this card is, like Checklist or Team Card." }] } });
    expect(await get(t, f.cards[0])).toEqual(before);
    const two = await one(t, f.w.set, { ...name(f), cardIds: f.cards });
    expect(two.cards.refused).toEqual([{ cardId: f.cards[1], reason: "This answer is for the card named in cardId only." }]);
  });
});

describe("title, caption, variation", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => {
    const card = await printCard(ctx, w, { number: "1", printed: [{ kind: "player", name: ANA }] });
    await stampGeneratedTitle(ctx, card);
    return { card };
  };
  type F = { w: TidyWorld; card: Card };

  test.each([
    ["title", { title: "Ana Test\nRookie" }, { listingTitle: "Ana Test Rookie" }, (c: Doc<"cardChecklist">) => c.listingTitle],
    ["caption", { caption: "Ana Test" }, { stickerCaption: "Ana Test" }, (c: Doc<"cardChecklist">) => c.stickerCaption],
    ["variation", { variation: "Gold" }, { cardVariation: "Gold", regenerateListing: true as const }, (c: Doc<"cardChecklist">) => c.cardVariation],
  ] as const)("%s: writes as the tile's save does, and a repeat is alreadySo", async (kind, fields, tile, read) => {
    const mk = (f: F) => ({ kind, key: `${kind}|c`, cardId: f.card, cardIds: [f.card], ...fields });
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, mk(f)),
      (t, f) => admin(t).mutation(api.selectorOptions.updateCard, { id: f.card, ...tile } as never),
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 1 } });
    expect(worldA).toEqual(worldB);
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, mk(f));
    expect(read((await get(t, f.card))!)).toBeTruthy();
    expect(await one(t, f.w.set, mk(f))).toMatchObject({ status: "alreadySo", cards: { alreadySo: 1 } });
  });

  test("a title answer shows the title before and after", async () => {
    const t = newT();
    const f = await seed(t, setup);
    const before = (await get(t, f.card))!.listingTitle;
    const out = await one(t, f.w.set, { kind: "title", key: "k", cardId: f.card, title: "Short", cardIds: [f.card] });
    expect(out.titles).toEqual([{ cardId: f.card, before, after: "Short", length: 5 }]);
  });

  test("each is for its cardId only: another listed card is refused and untouched", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ ...(await setup(ctx, w)), other: await printCard(ctx, w, { number: "2" }) }));
    const other = await get(t, f.other);
    for (const a of [
      { kind: "title", title: "X" },
      { kind: "caption", caption: "X" },
      { kind: "variation", variation: "X" },
    ]) {
      const out = await one(t, f.w.set, { ...a, key: "k", cardId: f.card, cardIds: [f.card, f.other] });
      expect(out.cards.refused).toEqual([{ cardId: f.other, reason: "This answer is for the card named in cardId only." }]);
    }
    expect(await get(t, f.other)).toEqual(other);
  });
});

// ─── autograph, set name, tags, print run ──────────────────────────────────

describe("autographFormat", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => ({
    cards: await Promise.all(
      [1, 2, 3].map((n) => printCard(ctx, w, { number: String(n), extra: { attributes: ["AU"] } })),
    ),
  });
  type F = { w: TidyWorld; cards: Card[] };

  test("card scope: sets the format on each card as the tile's feature write does; a repeat is alreadySo", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, { kind: "autographFormat", key: "autograph|c", format: "On Card", scope: "card", cardIds: f.cards }),
      async (t, f) => {
        for (const id of f.cards) {
          await admin(t).mutation(api.selectorOptions.setCardFeature, {
            cardChecklistId: id, key: "autographed", value: "On Card", regenerateListing: true,
          });
        }
      },
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 3 } });
    expect(worldA).toEqual(worldB);
    const t = newT();
    const f = await seed(t, setup);
    const a = { kind: "autographFormat", key: "k", format: "On Card", scope: "card", cardIds: f.cards };
    await one(t, f.w.set, a);
    expect(await one(t, f.w.set, a)).toMatchObject({ status: "alreadySo", cards: { alreadySo: 3 } });
  });

  test("row scope: writes the row's format once and its cascade formats the cards; a repeat is alreadySo", async () => {
    // The cascade is a scheduled action; it needs the real clock to run.
    vi.useRealTimers();
    const { result, worldA, worldB } = await twin<F>(
      setup,
      async (t, f) => {
        const out = await one(t, f.w.set, { kind: "autographFormat", key: "k", format: "Sticker/Label", scope: "row", cardIds: f.cards });
        await drainScheduled(t);
        return out;
      },
      (t, f) => admin(t).mutation(api.autographFormat.setAutographFormat, { selectorOptionId: f.w.base, value: "Sticker/Label", regenerateListing: true }),
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 3 } });
    expect(worldA).toEqual(worldB);
    // not vacuous: the cascade formatted the cards in both worlds
    expect((worldA.cardChecklist as Doc<"cardChecklist">[]).map((c) => c.features?.autographed)).toEqual(Array(3).fill("Sticker/Label"));
    const t = newT();
    const f = await seed(t, setup);
    const a = { kind: "autographFormat", key: "k", format: "Sticker/Label", scope: "row", cardIds: f.cards };
    await one(t, f.w.set, a);
    await drainScheduled(t);
    expect((await get(t, f.cards[0]))!.features?.autographed).toBe("Sticker/Label");
    expect(await one(t, f.w.set, a)).toMatchObject({ status: "alreadySo", cards: { alreadySo: 3 } });
  });

  test("a real row run reports the cascade it scheduled, as its dry run does", async () => {
    const real = newT();
    const fr = await seed(real, setup);
    const out = await one(real, fr.w.set, { kind: "autographFormat", key: "k", format: "On Card", scope: "row", cardIds: fr.cards });
    expect(out).toMatchObject({ status: "applied", scheduled: 1 });
    const dry = newT();
    const fd = await seed(dry, setup);
    const preview = (await answer(dry, fd.w.set, [{ kind: "autographFormat", key: "k", format: "On Card", scope: "row", cardIds: fd.cards }], true)).results[0];
    expect(preview.scheduled).toBe(1);
  });

  test("a row answer whose cards sit in two checklists is refused whole and writes nothing", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({
      ...(await setup(ctx, w)),
      inInsert: await printCard(ctx, w, { leaf: w.insert, number: "7", extra: { attributes: ["AU"] } }),
    }));
    const before = await world(t);
    const out = await one(t, f.w.set, { kind: "autographFormat", key: "k", format: "On Card", scope: "row", cardIds: [...f.cards, f.inInsert] });
    expect(out.status).toBe("refused");
    expect(out.cards.refused).toHaveLength(4);
    expect(new Set(out.cards.refused.map((r) => r.reason))).toEqual(new Set(["A row's format is for the cards of one row; name one row's cards."]));
    expect(await world(t)).toEqual(before);
  });
});

describe("setNameInTitles", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => {
    const ana = await addPlayer(ctx, w, ANA);
    const cards: Card[] = [];
    for (const n of ["1", "2", "3"]) {
      const id = await linkedCard(ctx, w, n, ana, ANA);
      await stampGeneratedTitle(ctx, id);
      cards.push(id);
    }
    return { cards };
  };
  type F = { w: TidyWorld; cards: Card[] };
  const set = (f: F, name = "Chr") => ({
    kind: "setNameInTitles" as const, key: "titleCut|leaf", leafId: f.w.base, cardId: f.cards[0], listingShortName: name, cardIds: f.cards,
  });

  test("saves the short name as the tile's Save does and schedules its retitle chain", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, set(f)),
      (t, f) => admin(t).mutation(api.tidyCards.applySetNameToTitles, { leafId: f.w.base, cardId: f.cards[0], listingShortName: "Chr", regenerateListing: true }),
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 3 }, scheduled: 1 });
    expect(worldA).toEqual(worldB);
  });

  test("a repeat is alreadySo and schedules nothing; a blank name is refused", async () => {
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, set(f));
    await drainScheduled(t);
    const again = await one(t, f.w.set, set(f));
    expect(again).toMatchObject({ status: "alreadySo", cards: { alreadySo: 3 } });
    expect(again.scheduled).toBeUndefined();
    const blank = await one(t, f.w.set, set(f, "  "));
    expect(blank).toMatchObject({ status: "refused", cards: { refused: [{ reason: "Type the set name for titles." }, {}, {}] } });
  });

  test("a cardId from another checklist of the set is refused as the tile refuses it", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ ...(await setup(ctx, w)), elsewhere: await printCard(ctx, w, { leaf: w.insert, number: "8" }) }));
    const out = await one(t, f.w.set, { ...set(f), cardId: f.elsewhere, cardIds: [f.cards[0], f.elsewhere] });
    expect(out.cards.refused).toEqual([
      { cardId: f.cards[0], reason: "That card isn't in this checklist." },
      { cardId: f.elsewhere, reason: "That card isn't in this checklist." },
    ]);
    expect(out.status).toBe("refused");
  });

  test("a leafId that is no checklist of the named cards is refused, and the foreign leaf and card are left alone", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const base = await setup(ctx, w);
      const foreign = await cardInAnotherSet(ctx, w);
      return { ...base, foreign, foreignLeaf: (await ctx.db.get(foreign))!.selectorOptionId };
    });
    const before = await world(t);
    const leafBefore = await t.run((ctx) => ctx.db.get(f.foreignLeaf));
    const out = await one(t, f.w.set, {
      ...set(f), leafId: f.foreignLeaf, cardId: f.foreign, cardIds: [...f.cards, f.foreign],
    });
    expect(out.status).toBe("refused");
    expect(out.cards.applied).toBe(0);
    expect(out.scheduled).toBeUndefined();
    expect(await t.run((ctx) => ctx.db.get(f.foreignLeaf))).toEqual(leafBefore);
    expect(await world(t)).toEqual(before);
    expect(await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).length)).toBe(0);
  });

  test("an own leafId with a foreign cardId is refused whole, own cards untouched, nothing scheduled", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ ...(await setup(ctx, w)), foreign: await cardInAnotherSet(ctx, w) }));
    const before = await world(t);
    const out = await one(t, f.w.set, { ...set(f), cardId: f.foreign, cardIds: [...f.cards, f.foreign] });
    expect(out).toMatchObject({ status: "refused", cards: { applied: 0 } });
    expect(out.cards.refused.map((r) => r.cardId).sort()).toEqual([...f.cards, f.foreign].sort());
    expect(await world(t)).toEqual(before);
    expect(await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).length)).toBe(0);
  });
});

describe("setNameInTitles leafId", () => {
  test("an own cardId with a leafId that is no checklist of the cards named is refused whole: nothing scheduled, world unchanged", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const ana = await addPlayer(ctx, w, ANA);
      const cards: Card[] = [];
      for (const n of ["1", "2"]) {
        const id = await linkedCard(ctx, w, n, ana, ANA);
        await stampGeneratedTitle(ctx, id);
        cards.push(id);
      }
      const foreign = await cardInAnotherSet(ctx, w);
      return { cards, foreignLeaf: (await ctx.db.get(foreign))!.selectorOptionId };
    });
    const before = await world(t);
    const leafBefore = await t.run((ctx) => ctx.db.get(f.foreignLeaf));
    for (const leafId of [f.foreignLeaf, f.w.insert]) {
      const out = await one(t, f.w.set, {
        kind: "setNameInTitles", key: "k", leafId, cardId: f.cards[0], listingShortName: "Chr", cardIds: f.cards,
      });
      expect(out.status).toBe("refused");
      expect(out.cards.applied).toBe(0);
      expect(out.cards.refused).toEqual(
        f.cards.map((cardId) => ({ cardId, reason: "leafId has to be the checklist of one of the cards named here." })),
      );
      expect(out.scheduled).toBeUndefined();
    }
    expect(await t.run((ctx) => ctx.db.get(f.foreignLeaf))).toEqual(leafBefore);
    expect(await world(t)).toEqual(before);
    expect(await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).length)).toBe(0);
  });
});

describe("tag", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => {
    const card = await printCard(ctx, w, { number: "1", extra: { attributes: ["ZZ"] } });
    await stampGeneratedTitle(ctx, card);
    return { card };
  };
  type F = { w: TidyWorld; card: Card };
  const tag = (f: F) => ({ kind: "tag" as const, key: "unknownTag|zz", token: "ZZ", chip: "ZZ", name: "Zig Zag", cardId: f.card, cardIds: [f.card] });

  test("saves the tag's meaning as the tile's Save does", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, tag(f)),
      (t, f) => admin(t).mutation(api.attributeTags.save, { token: "ZZ", chip: "ZZ", name: "Zig Zag", cardId: f.card }),
    );
    expect(result).toMatchObject({ status: "applied", printed: "ZZ", cards: { applied: 1 } });
    expect(worldA).toEqual(worldB);
    expect(worldA.attributeTags).toHaveLength(1);
  });

  test("a repeat is alreadySo; a token NeonBinder already knows is refused", async () => {
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, tag(f));
    await drainScheduled(t);
    expect(await one(t, f.w.set, tag(f))).toMatchObject({ status: "alreadySo" });
    const known = await one(t, f.w.set, { ...tag(f), token: "RC" });
    expect(known).toMatchObject({ status: "refused", cards: { refused: [{ reason: "NeonBinder already knows that tag, so it can't be renamed." }] } });
  });

  test("a cardId from another set is refused whole: the foreign card and the tag list are untouched, nothing is scheduled", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const base = await setup(ctx, w);
      const foreign = await cardInAnotherSet(ctx, w);
      await ctx.db.patch(foreign, { attributes: ["ZZ"] });
      return { ...base, foreign };
    });
    const foreignBefore = await get(t, f.foreign);
    const before = await world(t);
    const out = await one(t, f.w.set, { ...tag(f), cardId: f.foreign, cardIds: [f.card, f.foreign] });
    expect(out.status).toBe("refused");
    expect(out.cards.applied).toBe(0);
    expect(out.cards.refused).toEqual([{ cardId: f.card, reason: "The card named in cardId isn't in this set." }, { cardId: f.foreign, reason: "That card isn't in this set." }]);
    expect(out.scheduled).toBeUndefined();
    expect(await get(t, f.foreign)).toEqual(foreignBefore);
    expect(await world(t)).toEqual(before);
    expect((await world(t)).attributeTags).toHaveLength(0);
    expect(await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).length)).toBe(0);
  });
});

describe("usePrintRun", () => {
  const setup = (run?: string) => async (ctx: Ctx, w: TidyWorld) => {
    if (run) await ctx.db.patch(w.base, { features: { defaultPrintRun: run } });
    return { cards: [await printCard(ctx, w, { number: "1", extra: { printRun: 10 } }), await printCard(ctx, w, { number: "2" })] };
  };
  type F = { w: TidyWorld; cards: Card[] };

  test("sets each card's run to the row's as the tile's Use does; a repeat is alreadySo", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup("99"),
      (t, f) => one(t, f.w.set, { kind: "usePrintRun", key: "printRun|leaf", cardIds: f.cards }),
      async (t, f) => {
        for (const cardId of f.cards) await admin(t).mutation(api.tidyCards.usePrintRun, { cardId });
      },
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 2 } });
    expect(worldA).toEqual(worldB);
    const t = newT();
    const f = await seed(t, setup("99"));
    const a = { kind: "usePrintRun", key: "k", cardIds: f.cards };
    await one(t, f.w.set, a);
    expect((await get(t, f.cards[0]))!.printRun).toBe(99);
    expect(await one(t, f.w.set, a)).toMatchObject({ status: "alreadySo", cards: { alreadySo: 2 } });
  });

  test("a row with no default run is refused for every card", async () => {
    const t = newT();
    const f = await seed(t, setup());
    const out = await one(t, f.w.set, { kind: "usePrintRun", key: "k", cardIds: f.cards });
    expect(out.status).toBe("refused");
    expect(out.cards.refused.map((r) => r.reason)).toEqual(Array(2).fill("This row has no Print run to use."));
  });
});

// ─── the career ────────────────────────────────────────────────────────────

describe("addStint", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => {
    const ana = await addPlayer(ctx, w, ANA);
    return { ana, cards: [await linkedCard(ctx, w, "1", ana, ANA), await linkedCard(ctx, w, "2", ana, ANA)] };
  };
  type F = { w: TidyWorld; ana: Id<"players">; cards: Card[] };
  const stint = (f: F, extra = {}) => ({
    kind: "addStint" as const, key: "careerGap|c", playerId: f.ana, teamId: f.w.padres, fromYear: 2020, toYear: 2022, cardIds: f.cards, ...extra,
  });

  test("adds the stint once for the row as the tile's Add stint does; a repeat is alreadySo", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, stint(f)),
      (t, f) => admin(t).mutation(api.players.addStint, { playerId: f.ana, teamId: f.w.padres, fromYear: 2020, toYear: 2022 }),
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 2 } });
    expect(worldA).toEqual(worldB);
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, stint(f));
    expect((await t.run((ctx) => ctx.db.get(f.ana)))!.teamYears).toHaveLength(1);
    expect(await one(t, f.w.set, stint(f))).toMatchObject({ status: "alreadySo", cards: { alreadySo: 2 } });
    expect((await t.run((ctx) => ctx.db.get(f.ana)))!.teamYears).toHaveLength(1);
  });

  test("a stint the career cannot hold is refused for every card and writes nothing", async () => {
    const t = newT();
    const f = await seed(t, setup);
    const out = await one(t, f.w.set, stint(f, { fromYear: 1700, toYear: undefined }));
    expect(out.status).toBe("refused");
    expect((await t.run((ctx) => ctx.db.get(f.ana)))!.teamYears ?? []).toEqual([]);
  });
});

describe("addToCareer", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => {
    const ana = await addPlayer(ctx, w, ANA);
    return { ana, card: await linkedCard(ctx, w, "1", ana, ANA, { teamOnCardIds: [w.padres] }), bare: await linkedCard(ctx, w, "2", ana, ANA) };
  };
  type F = { w: TidyWorld; ana: Id<"players">; card: Card; bare: Card };
  const add = (f: F, cardId = f.card) => ({
    kind: "addToCareer" as const, key: "careerGap|c", cardId, playerId: f.ana, teamId: f.w.padres, cardIds: [cardId],
  });

  test("adds the card's gap as the tile's Add to career does; a repeat is alreadySo", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, add(f)),
      (t, f) => admin(t).mutation(api.tidyCards.saveCard, { cardId: f.card, gaps: [{ playerId: f.ana, teamId: f.w.padres }] }),
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 1 } });
    expect(worldA).toEqual(worldB);
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, add(f));
    expect((await t.run((ctx) => ctx.db.get(f.ana)))!.teamYears).toHaveLength(1);
    expect(await one(t, f.w.set, add(f))).toMatchObject({ status: "alreadySo" });
  });

  test("a player row that is gone is refused, and the card is untouched", async () => {
    const t = newT();
    const f = await seed(t, setup);
    await t.run((ctx) => ctx.db.delete(f.ana));
    const before = await get(t, f.card);
    expect(await one(t, f.w.set, add(f))).toMatchObject({
      status: "refused",
      cards: { applied: 0, alreadySo: 0, refused: [{ cardId: f.card, reason: "That player is gone." }] },
    });
    expect(await get(t, f.card)).toEqual(before);
  });

  test("a team that is not a gap on the card is refused, not called alreadySo, and writes nothing", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ ...(await setup(ctx, w)), mets: await addTeam(ctx, w, "New York", "Mets") }));
    const before = await world(t);
    const out = await one(t, f.w.set, { ...add(f), teamId: f.mets });
    expect(out).toMatchObject({
      status: "refused",
      cards: { applied: 0, alreadySo: 0, refused: [{ cardId: f.card, reason: "That gap isn't open on this card." }] },
    });
    expect(await world(t)).toEqual(before);
  });

  test("a card carrying MGR whose career already holds the manager pair is alreadySo, and nothing is written", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const ana = await addPlayer(ctx, w, ANA, [{ teamId: w.padres, fromYear: 2020, toYear: 2021, role: "manager" }] as never);
      return { ana, card: await linkedCard(ctx, w, "1", ana, ANA, { teamOnCardIds: [w.padres], attributes: ["MGR"] }) };
    });
    const before = await world(t);
    const out = await one(t, f.w.set, add({ ...f, bare: f.card } as F));
    expect(out).toMatchObject({ status: "alreadySo", cards: { applied: 0, alreadySo: 1, refused: [] } });
    expect(await world(t)).toEqual(before);
  });

  test("a card with no team on it (a pink card) is refused with the tile's sentence and writes nothing", async () => {
    const t = newT();
    const f = await seed(t, setup);
    const before = await world(t);
    expect(await one(t, f.w.set, add(f, f.bare))).toMatchObject({
      status: "refused",
      cards: { refused: [{ cardId: f.bare, reason: "Fix the pink items first." }] },
    });
    expect(await world(t)).toEqual(before);
  });
});

describe("relink", () => {
  const setup = async (ctx: Ctx, w: TidyWorld) => {
    const ana = await addPlayer(ctx, w, ANA);
    const bo = await addPlayer(ctx, w, BO);
    const cy = await addPlayer(ctx, w, "Cy Third");
    const card = await printCard(ctx, w, { number: "1", extra: { playerIds: [ana], playerLinks: [{ playerId: ana, nameOnCard: ANA }] } });
    await stampGeneratedTitle(ctx, card);
    return { ana, bo, cy, card };
  };
  type F = { w: TidyWorld; ana: Id<"players">; bo: Id<"players">; cy: Id<"players">; card: Card };
  const relink = (f: F, from = f.ana, to = f.bo) => ({
    kind: "relink" as const, key: "careerGap|c", cardId: f.card, fromPlayerId: from, toPlayerId: to, cardIds: [f.card],
  });

  test("moves the card to the other player as the tile's player edit does; a repeat is alreadySo", async () => {
    const { result, worldA, worldB } = await twin<F>(
      setup,
      (t, f) => one(t, f.w.set, relink(f)),
      (t, f) => admin(t).mutation(api.selectorOptions.updateCard, { id: f.card, playerIds: [f.bo], regenerateListing: true }),
    );
    expect(result).toMatchObject({ status: "applied", cards: { applied: 1 } });
    expect(worldA).toEqual(worldB);
    const t = newT();
    const f = await seed(t, setup);
    await one(t, f.w.set, relink(f));
    expect((await get(t, f.card))!.playerIds).toEqual([f.bo]);
    expect(await one(t, f.w.set, relink(f))).toMatchObject({ status: "alreadySo" });
  });

  test("a fromPlayerId that is not on the card is refused, names them, and the card is untouched", async () => {
    const t = newT();
    const f = await seed(t, setup);
    const before = await get(t, f.card);
    const out = await one(t, f.w.set, relink(f, f.cy, f.bo));
    expect(out).toMatchObject({ status: "refused", cards: { refused: [{ cardId: f.card, reason: "Cy Third isn't on this card." }] } });
    expect(await get(t, f.card)).toEqual(before);
  });
});

// ─── what no kind may do ───────────────────────────────────────────────────

describe("the set and the card list", () => {
  test("a card from another set is refused for every kind of page and left alone", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ foreign: await cardInAnotherSet(ctx, w), mine: (await pendingCards(ctx, w, [ANA], 1))[0], ana: await addPlayer(ctx, w, ANA) }));
    const before = await get(t, f.foreign);
    const reason = "That card isn't in this set.";
    const answers = [
      { kind: "linkPlayer", key: "a", printed: ANA, sportId: f.w.sport, playerId: f.ana, cardIds: [f.foreign] },
      { kind: "noTeam", key: "b", cardIds: [f.foreign] },
      { kind: "title", key: "c", cardId: f.foreign, title: "X", cardIds: [f.foreign] },
      { kind: "autographFormat", key: "d", format: "On Card", scope: "row", cardIds: [f.foreign] },
      { kind: "setNameInTitles", key: "e", leafId: f.w.base, cardId: f.foreign, listingShortName: "X", cardIds: [f.foreign] },
    ];
    const { results } = await answer(t, f.w.set, answers);
    for (const r of results) {
      expect(r.status, r.key).toBe("refused");
      expect(r.cards.refused, r.key).toEqual([{ cardId: f.foreign, reason }]);
    }
    expect(await get(t, f.foreign)).toEqual(before);
  });

  test("a foreign card named beside a good one is refused alone; the good card is answered", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ foreign: await cardInAnotherSet(ctx, w), mine: (await pendingCards(ctx, w, [ANA], 1))[0], ana: await addPlayer(ctx, w, ANA) }));
    const out = await one(t, f.w.set, { kind: "linkPlayer", key: "a", printed: ANA, sportId: f.w.sport, playerId: f.ana, cardIds: [f.mine, f.foreign] });
    expect(out).toMatchObject({ status: "partial", cards: { applied: 1, refused: [{ cardId: f.foreign }] } });
    expect((await get(t, f.mine))!.playerIds).toEqual([f.ana]);
  });

  test("a cardId that is not in cardIds is refused whole, for every kind that carries one", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const ana = await addPlayer(ctx, w, ANA);
      const [a, b] = await pendingCards(ctx, w, [ANA], 2);
      return { ana, a, b };
    });
    const before = await world(t);
    const carriers = [
      { kind: "editNames", text: "X" },
      { kind: "pickSource", field: "players", value: [] },
      { kind: "cardName", name: "Team Card" },
      { kind: "title", title: "X" },
      { kind: "caption", caption: "X" },
      { kind: "variation", variation: "X" },
      { kind: "setNameInTitles", leafId: f.w.base, listingShortName: "X" },
      { kind: "addToCareer", playerId: f.ana, teamId: f.w.padres },
      { kind: "relink", fromPlayerId: f.ana, toPlayerId: f.ana },
    ];
    const { results } = await answer(
      t,
      f.w.set,
      carriers.map((c) => ({ ...c, key: c.kind, cardId: f.a, cardIds: [f.b] })),
    );
    for (const r of results) {
      expect(r, r.key).toMatchObject({ status: "refused", reason: "cardId has to be one of the cards named in cardIds." });
    }
    expect(await world(t)).toEqual(before);
  });

  test("a one-card answer over several pages: its in-set cardId on page 1 is answered, the page-2 cards get the not-this-card sentence", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ cards: await pendingCards(ctx, w, [ANA], 60) }));
    const out = await one(t, f.w.set, { kind: "title", key: "k", cardId: f.cards[0], title: "Short", cardIds: f.cards });
    expect(out.status).toBe("partial");
    expect(out.cards.applied).toBe(1);
    expect(out.cards.refused).toHaveLength(59);
    expect(new Set(out.cards.refused.map((r) => r.reason))).toEqual(new Set(["This answer is for the card named in cardId only."]));
    expect((await get(t, f.cards[0]))!.listingTitle).toBe("Short");
  });

  test("a one-card answer whose cardId is a foreign card on page 2 writes nothing: page 2 says the card isn't in the set, page 1 is not-this-card", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => ({ cards: await pendingCards(ctx, w, [ANA], 59), foreign: await cardInAnotherSet(ctx, w) }));
    const before = await world(t);
    const cardIds = [...f.cards, f.foreign];
    const out = await one(t, f.w.set, { kind: "title", key: "k", cardId: f.foreign, title: "Short", cardIds });
    expect(out.cards.applied).toBe(0);
    expect(out.cards.refused).toHaveLength(60);
    const reasonOf = (id: Card) => out.cards.refused.find((r) => r.cardId === id)!.reason;
    expect(reasonOf(f.cards[0])).toBe("This answer is for the card named in cardId only.");
    expect(reasonOf(f.foreign)).toBe("That card isn't in this set.");
    expect(await world(t)).toEqual(before);
  });

  test("a page of all-foreign cards is refused without a throw for a row autograph, a set name and a tag: nothing scheduled, nothing written", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const foreign = await cardInAnotherSet(ctx, w);
      await ctx.db.patch(foreign, { attributes: ["ZZ"] });
      return { foreign };
    });
    const before = await world(t);
    const reason = "That card isn't in this set.";
    const { results } = await answer(t, f.w.set, [
      { kind: "autographFormat", key: "au", format: "On Card", scope: "row", cardIds: [f.foreign] },
      { kind: "setNameInTitles", key: "sn", leafId: f.w.base, cardId: f.foreign, listingShortName: "Chr", cardIds: [f.foreign] },
      { kind: "tag", key: "tg", token: "ZZ", chip: "ZZ", name: "Zig Zag", cardIds: [f.foreign] },
      { kind: "tag", key: "tg2", token: "ZZ", chip: "ZZ", name: "Zig Zag", cardId: f.foreign, cardIds: [f.foreign] },
    ]);
    for (const r of results) {
      expect(r.status, r.key).toBe("refused");
      expect(r.cards.refused, r.key).toEqual([{ cardId: f.foreign, reason }]);
      expect(r.scheduled, r.key).toBeUndefined();
    }
    expect(await world(t)).toEqual(before);
    expect(await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).length)).toBe(0);
  });

  test("a card that is gone is refused with the refresh sentence", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const [card] = await pendingCards(ctx, w, [ANA], 1);
      await ctx.db.delete(card);
      return { card };
    });
    const out = await one(t, f.w.set, { kind: "noTeam", key: "k", cardIds: [f.card] });
    expect(out.cards.refused).toEqual([{ cardId: f.card, reason: "That card is gone. Refresh and try again." }]);
  });
});

describe("pages that fail", () => {
  test("a page that throws a plain Error refuses only its own cards, writes nothing, and later answers still run", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      await ctx.db.patch(w.base, { features: { defaultPrintRun: "99" } });
      return { card: await printCard(ctx, w, { number: "1" }), third: await printCard(ctx, w, { number: "99" }) };
    });
    boom.cardIds = [f.card];
    const { results } = await answer(t, f.w.set, [
      { kind: "usePrintRun", key: "boom", cardIds: [f.card] },
      { kind: "usePrintRun", key: "later", cardIds: [f.third] },
    ]);
    expect(results[0]).toMatchObject({
      key: "boom",
      status: "refused",
      cards: { applied: 0, refused: [{ cardId: f.card, reason: "That didn't save. Try again." }] },
    });
    expect(results[1]).toMatchObject({ key: "later", status: "applied", cards: { applied: 1 } });
    expect((await get(t, f.card))!.printRun).toBeUndefined();
    expect((await get(t, f.third))!.printRun).toBe(99);
  });

  test("when page 1 throws, its 50 cards are refused and rolled back, and page 2 still runs", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      await ctx.db.patch(w.base, { features: { defaultPrintRun: "99" } });
      return { cards: await pendingCards(ctx, w, [ANA], 60) };
    });
    boom.cardIds = [f.cards[49]]; // the last card of page 1: the 49 before it are written, then the page throws
    const out = await one(t, f.w.set, { kind: "usePrintRun", key: "k", cardIds: f.cards });
    expect(out.status).toBe("partial");
    expect(out.cards.applied).toBe(10);
    expect(out.cards.refused).toHaveLength(50);
    const printRuns = await Promise.all(f.cards.map(async (id) => (await get(t, id))!.printRun));
    expect(printRuns.slice(0, 50)).toEqual(Array(50).fill(undefined));
    expect(printRuns.slice(50)).toEqual(Array(10).fill(99));
  });
});

describe("dryRun leaves every table as it was", () => {
  const snapshot = async (t: T) =>
    t.run(async (ctx) => {
      const out: Record<string, unknown> = {};
      for (const table of ["cardChecklist", "players", "selectorOptions", "attributeTags", "teams", "tidyLookups"] as const) {
        out[table] = await ctx.db.query(table).collect();
      }
      out._scheduled_functions = (await ctx.db.system.query("_scheduled_functions").collect()).map((s) => s._id);
      return out;
    });

  test("a per-card kind (title) and a row kind (setNameInTitles) change nothing and still return titles", async () => {
    const t = newT();
    const f = await seed(t, async (ctx, w) => {
      const ana = await addPlayer(ctx, w, ANA);
      const cards: Card[] = [];
      for (const n of ["1", "2", "3"]) {
        const id = await linkedCard(ctx, w, n, ana, ANA);
        await stampGeneratedTitle(ctx, id);
        cards.push(id);
      }
      return { cards };
    });
    const before = await snapshot(t);
    const { results } = await answer(
      t,
      f.w.set,
      [
        { kind: "title", key: "t", cardId: f.cards[0], title: "Short One", cardIds: [f.cards[0]] },
        { kind: "setNameInTitles", key: "s", leafId: f.w.base, cardId: f.cards[0], listingShortName: "Chr", cardIds: f.cards },
      ],
      true,
    );
    expect(results[0]).toMatchObject({ status: "applied", titles: [{ cardId: f.cards[0], after: "Short One", length: 9 }] });
    expect(results[1]).toMatchObject({ status: "applied", previewed: { n: 3, of: 3 } });
    expect(results[1].scheduled).toBe(1);
    expect(await snapshot(t)).toEqual(before);
  });
});
