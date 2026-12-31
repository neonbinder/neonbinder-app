/**
 * NEO-924 — a dry run goes through the real dispatcher (`applyAnswerPage`): every
 * write and every scheduled call the answer makes is rolled back by the thrown
 * `ConvexError({dryRunResult})`, and the action reads the result off the error.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld, stampGeneratedTitle } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_answers_dry_admin", role: "admin" };
type T = ReturnType<typeof convexTest>;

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
});

async function world(t: T) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    await ctx.db.patch(w.set, { children: [w.base, w.insert, w.parallel] });
    const player = await addPlayer(ctx, w, "Ana Test");
    const cardIds = [];
    for (const n of ["1", "2", "3"]) {
      const id = await printCard(ctx, w, { number: n, printed: [{ kind: "player", name: "Ana Test" }] });
      await stampGeneratedTitle(ctx, id);
      cardIds.push(id);
    }
    return { w, player, cardIds };
  });
}

const counts = (t: T) =>
  t.run(async (ctx) => ({
    cards: await ctx.db.query("cardChecklist").collect(),
    scheduled: (await ctx.db.system.query("_scheduled_functions").collect()).length,
  }));

describe("dry run through applyAnswerPage", () => {
  test("a link says what it would do and leaves the cards and the schedule as they were", async () => {
    const t = newT();
    const { w, player, cardIds } = await world(t);
    const before = await counts(t);
    const answers = [
      {
        kind: "linkPlayer" as const,
        key: "player|ana test|s",
        printed: "Ana Test",
        sportId: w.sport,
        playerId: player,
        cardIds,
      },
    ];
    const out = await t.withIdentity(ADMIN).action(api.tidyAnswers.answer, { setId: w.set, answers, dryRun: true });
    expect(out.dryRun).toBe(true);
    expect(out.results).toHaveLength(1);
    expect(out.results[0]).toMatchObject({
      key: "player|ana test|s",
      printed: "Ana Test",
      status: "applied",
      cards: { applied: 3, alreadySo: 0, refused: [] },
      previewed: { n: 3, of: 3 },
    });
    const after = await counts(t);
    expect(after).toEqual(before);
    expect(after.cards.every((c) => (c.pendingPlayerNames ?? []).length === 1 && !c.playerIds?.length)).toBe(true);

    // The control: the same answer without dryRun does write, so the rollback above is the dry run's own.
    const real = await t.withIdentity(ADMIN).action(api.tidyAnswers.answer, { setId: w.set, answers });
    expect(real.dryRun).toBe(false);
    expect(real.results[0]).toMatchObject({ status: "applied", cards: { applied: 3 } });
    expect(real.results[0].previewed).toBeUndefined();
    const written = await counts(t);
    expect(written.cards.every((c) => c.playerIds?.[0] === player && (c.pendingPlayerNames ?? []).length === 0)).toBe(true);
  });

  test("a title answer shows the card's title before and after, and writes neither", async () => {
    const t = newT();
    const { w, cardIds } = await world(t);
    const [cardId] = cardIds;
    const out = await t.action(internal.tidyAnswers.answerAs, {
      userId: "user_mcp",
      setId: w.set,
      dryRun: true,
      answers: [{ kind: "title", key: "titleOverLimit|c", cardId, title: "Ana Test\nRookie", cardIds: [cardId] }],
    });
    expect(out.results[0].status).toBe("applied");
    expect(out.results[0].titles).toEqual([
      expect.objectContaining({ cardId, after: "Ana Test Rookie", length: "Ana Test Rookie".length }),
    ]);
    const card = await t.run((ctx) => ctx.db.get(cardId));
    expect(card?.listingTitle).not.toBe("Ana Test Rookie");
    expect((await counts(t)).scheduled).toBe(0);
  });

  test("a set-name answer runs one page of its retitle chain inline, so the preview shows other cards' titles, then rolls it back", async () => {
    const t = newT();
    const { w, cardIds } = await world(t);
    const before = await counts(t);
    const out = await t.action(internal.tidyAnswers.answerAs, {
      userId: "user_mcp",
      setId: w.set,
      dryRun: true,
      answers: [
        {
          kind: "setNameInTitles",
          key: "titleCut|leaf",
          leafId: w.base,
          cardId: cardIds[0],
          listingShortName: "Chr",
          cardIds,
        },
      ],
    });
    expect(out.results[0], JSON.stringify(out.results[0])).toMatchObject({ status: "applied", previewed: { n: 3, of: 3 } });
    expect(out.results[0].scheduled).toBe(1);
    expect(await counts(t)).toEqual(before);
  });

  test("a row answer over more cards than its chain page says how many cards the preview covered, not how many were named", async () => {
    const t = newT();
    const { w, cardIds } = await world(t);
    const many = await t.run(async (ctx) => {
      const ids = [...cardIds];
      for (let n = 4; n <= 120; n += 1) ids.push(await printCard(ctx, w, { number: String(n) }));
      return ids;
    });
    const before = await counts(t);
    const out = await t.action(internal.tidyAnswers.answerAs, {
      userId: "user_mcp",
      setId: w.set,
      dryRun: true,
      answers: [
        { kind: "setNameInTitles", key: "titleCut|leaf", leafId: w.base, cardId: cardIds[0], listingShortName: "Chr", cardIds: many },
      ],
    });
    expect(out.results[0]).toMatchObject({ status: "applied", previewed: { n: 100, of: 120 }, scheduled: 1 });
    expect(await counts(t)).toEqual(before);
  });

  test("a dry run previews the first page only and says how many cards it tried", async () => {
    const t = newT();
    const { w, cardIds } = await world(t);
    const many = await t.run(async (ctx) => {
      const ids = [...cardIds];
      for (let n = 4; n <= 60; n += 1) {
        ids.push(await printCard(ctx, w, { number: String(n), printed: [{ kind: "player", name: "Ana Test" }] }));
      }
      return ids;
    });
    const out = await t.action(internal.tidyAnswers.answerAs, {
      userId: "user_mcp",
      setId: w.set,
      dryRun: true,
      answers: [{ kind: "notEntity", key: "player|ana test|s", printed: "Ana Test", sportId: w.sport, cardIds: many }],
    });
    expect(out.results[0].previewed).toEqual({ n: 50, of: 60 });
    expect(out.results[0].cards.applied).toBe(50);
    const rows = await t.run((ctx) => ctx.db.query("cardChecklist").collect());
    expect(rows.every((c) => (c.pendingPlayerNames ?? []).length === 1)).toBe(true);
  });
});
