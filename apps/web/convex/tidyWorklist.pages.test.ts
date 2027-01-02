/**
 * NEO-1086 / NEO-1148 / NEO-1094 — `setWorklist` a page at a time: the page
 * bounds, a walk that reaches every question once, the listing options, and keys
 * an answer can echo. Synthetic names only.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld, type TidyWorld } from "../lib/testing/tidy-world";
import { WORKLIST_PAGE_BYTES_MAX, WORKLIST_PAGE_CARDS_MAX } from "./tidyWorklist";
import { QUESTION_KEY_MAX, questionKey } from "./lib/tidyQuestions";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_pages_admin", role: "admin" };
type T = ReturnType<typeof convexTest>;
type Sel = Id<"selectorOptions">;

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

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const word = (i: number) => `${LETTERS[Math.floor(i / 26) % 26]}${LETTERS[i % 26]}`;

/**
 * Three leaves. Base: ten cards, each its own name plus a second question on
 * three of them, and one name every card of every leaf shares.
 */
async function world(t: T) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    await ctx.db.patch(w.set, { children: [w.base, w.insert, w.parallel] });
    const team = { teamOnCardIds: [w.padres] };
    const leaves: Array<[Sel, number]> = [
      [w.base, 10],
      [w.insert, 4],
      [w.parallel, 3],
    ];
    let n = 0;
    for (const [leaf, count] of leaves) {
      for (let i = 0; i < count; i += 1, n += 1) {
        await printCard(ctx, w, {
          leaf,
          number: String(i + 1),
          pendingPlayerNames: ["Shared Name", `Solo ${word(n)}`, ...(i % 4 === 0 ? [`Extra ${word(n)}`] : [])],
          extra: team,
        });
      }
    }
    // A blue card: its one question is not must-fix.
    await printCard(ctx, w, {
      number: "99",
      extra: { teamOnCardIds: [w.padres], cardName: "Checklist", cardVariation: "v".repeat(200) },
    });
    return w;
  });
}

type Page = Awaited<ReturnType<typeof page>>;
const page = (t: T, setId: Sel, extra: Record<string, unknown> = {}) =>
  t.action(internal.tidyWorklist.setWorklistAs, { userId: ADMIN.subject, setId, ...extra });

async function walk(t: T, w: TidyWorld, extra: Record<string, unknown>, between?: (p: Page) => Promise<void>) {
  const pages: Page[] = [];
  let cursor: string | undefined;
  for (;;) {
    const out = await page(t, w.set, { ...extra, ...(cursor ? { cursor } : {}) });
    pages.push(out);
    if (out.complete) break;
    expect(out.continueCursor!.length).toBeLessThanOrEqual(200);
    // Every page makes progress: a question listed, or a further cursor.
    expect(out.questions.length > 0 || out.continueCursor !== cursor).toBe(true);
    cursor = out.continueCursor!;
    if (between) await between(out);
    expect(pages.length).toBeLessThan(80);
  }
  return pages;
}

/** Every (question, card) a walk listed. */
const pairs = (pages: Page[]) =>
  pages.flatMap((p) => p.questions.flatMap((q) => q.cards.map((c) => `${q.key}#${c.cardId}`)));

const everyPair = async (t: T, w: TidyWorld) => pairs([await page(t, w.set)]).sort();

describe("setWorklist pages", () => {
  test("the page bounds are the named ones", () => {
    expect(WORKLIST_PAGE_CARDS_MAX).toBe(6000);
    expect(WORKLIST_PAGE_BYTES_MAX).toBe(2 * 1024 * 1024);
  });

  test.each([
    ["one question", { questionsMax: 1 }],
    ["a few questions", { questionsMax: 4 }],
    ["the byte bound", { pageBytesMax: 1 }],
    ["a larger byte bound", { pageBytesMax: 6000 }],
    ["the card bound", { pageCardsMax: 1 }],
    ["cards and questions", { pageCardsMax: 12, questionsMax: 3 }],
  ])("bounded by %s, a walk lists every question and card exactly once", async (_name, bounds) => {
    const t = newT();
    const w = await world(t);
    const all = await everyPair(t, w);
    const pages = await walk(t, w, bounds);
    expect(pages.length).toBeGreaterThan(1);
    const seen = pairs(pages);
    expect(seen.length).toBe(new Set(seen).size);
    expect([...seen].sort()).toEqual(all);
    if ("questionsMax" in bounds) {
      for (const p of pages) expect(p.questions.length).toBeLessThanOrEqual(bounds.questionsMax as number);
    }
  });

  test("answering a page's questions before asking for the next skips none", async () => {
    const t = newT();
    const w = await world(t);
    const all = await everyPair(t, w);
    const pages = await walk(t, w, { questionsMax: 3 }, async (out) => {
      await t.run(async (ctx) => {
        for (const q of out.questions) {
          if (q.kind !== "playerName") continue;
          for (const c of q.cards) {
            const id = ctx.db.normalizeId("cardChecklist", c.cardId)!;
            const card = (await ctx.db.get(id))!;
            await ctx.db.patch(id, {
              pendingPlayerNames: (card.pendingPlayerNames ?? []).filter((n) => n !== q.printed),
            });
          }
        }
      });
    });
    const seen = new Set(pairs(pages));
    expect(all.filter((pair) => !seen.has(pair))).toEqual([]);
  });

  test("the card bound stops a page before the leaf that would pass it, by its stored count", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(w.base, { cardCount: 11 });
      await ctx.db.patch(w.insert, { cardCount: 4 });
      await ctx.db.patch(w.parallel, { cardCount: 3 });
    });
    const first = await page(t, w.set, { pageCardsMax: 15 });
    expect(first.leaves.map((l) => l.leafId)).toEqual([w.base, w.insert]);
    expect(first.counts).toMatchObject({ leaves: 2, leavesTotal: 3, cards: 15 });
    expect(first.continueCursor).toBe(w.insert);
  });

  test("countsOnly lists nothing, mustFix lists the pink ones, and withLeaves false leaves the rows out", async () => {
    const t = newT();
    const w = await world(t);
    const whole = await page(t, w.set);
    const blue = whole.questions.filter((q) => q.level === "check");
    expect(blue.length).toBeGreaterThan(0);

    const counts = await page(t, w.set, { countsOnly: true });
    expect(counts.questions).toEqual([]);
    expect(counts.counts).toEqual(whole.counts);
    expect(counts.leaves).toEqual(whole.leaves);
    expect(counts.complete).toBe(true);

    const pink = await page(t, w.set, { mustFix: true });
    expect(pink.questions.map((q) => q.key)).toEqual(
      whole.questions.filter((q) => q.level === "fix").map((q) => q.key),
    );
    expect(pink.counts).toEqual({ ...whole.counts, questions: whole.counts.questions - blue.length });

    const bare = await page(t, w.set, { withLeaves: false });
    expect(bare.leaves).toEqual([]);
    expect(bare.counts).toEqual(whole.counts);
    expect(bare.questions.map((q) => q.key)).toEqual(whole.questions.map((q) => q.key));

    const row = await t
      .withIdentity(ADMIN)
      .action(api.tidyWorklist.setWorklist, { setId: w.set, leafIds: [w.insert] });
    expect(row.leaves.map((l) => l.leafId)).toEqual([w.insert]);
    expect(row.counts).toMatchObject({ leaves: 1, leavesTotal: 1, cards: 4 });
  });

  test("a card asking more questions than a cursor remembers is finished on one page", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      await printCard(ctx, w, {
        number: "1000",
        pendingPlayerNames: Array.from({ length: 60 }, (_, i) => `Crowd ${word(i)}`),
        extra: { teamOnCardIds: [w.padres] },
      });
    });
    const all = await everyPair(t, w);
    const pages = await walk(t, w, { questionsMax: 1 });
    expect(Math.max(...pages.map((p) => p.questions.length))).toBe(60 - 16);
    const seen = pairs(pages);
    expect(seen.length).toBe(new Set(seen).size);
    expect([...seen].sort()).toEqual(all);
  });

  test("the card number a cursor carries may hold its separator", async () => {
    const t = newT();
    const w = await world(t);
    await t.run(async (ctx) => {
      for (const [i, number] of ["~1~", "~2~"].entries()) {
        await printCard(ctx, w, { number, pendingPlayerNames: [`Tilde ${word(i)}`], extra: { teamOnCardIds: [w.padres] } });
      }
    });
    const all = await everyPair(t, w);
    const seen = pairs(await walk(t, w, { questionsMax: 1 }));
    expect([...seen].sort()).toEqual(all);
  });
});

describe("question keys (NEO-1094)", () => {
  test("a key of 300 or less is as it was; a longer one is shortened the same way every time", () => {
    const short = "k".repeat(QUESTION_KEY_MAX);
    expect(questionKey(short)).toBe(short);
    const long = `${short}x`;
    expect(questionKey(long)).toHaveLength(QUESTION_KEY_MAX);
    expect(questionKey(long)).toBe(questionKey(long));
    expect(questionKey(long)).not.toBe(questionKey(`${short}y`));
    // Never half a surrogate pair.
    const pair = `${"k".repeat(QUESTION_KEY_MAX - 14)}${"\u{1F600}".repeat(20)}`;
    expect(questionKey(pair)).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  test("an over-long key comes back from the worklist short enough, and an answer echoes it", async () => {
    const t = newT();
    const w = await world(t);
    // A teamless line: its key holds every player on it and the listed team name.
    const card = await t.run(async (ctx) => {
      const player = await addPlayer(ctx, w, "Lena Line", []);
      return printCard(ctx, w, { number: "501", extra: { playerIds: [player], bscTeamName: "t".repeat(400) } });
    });
    const out = await page(t, w.set);
    expect(out.questions.every((q) => q.key.length <= QUESTION_KEY_MAX)).toBe(true);
    const question = out.questions.find((q) => q.kind === "noTeam")!;
    expect(question.key).toHaveLength(QUESTION_KEY_MAX);
    const answered = await t.action(internal.tidyAnswers.answerAs, {
      userId: ADMIN.subject,
      setId: w.set,
      answers: [{ kind: "noTeam", key: question.key, cardIds: [card] }],
    });
    expect(answered.results[0]).toMatchObject({ key: question.key, cards: { applied: 1, refused: [] } });
  });
});
