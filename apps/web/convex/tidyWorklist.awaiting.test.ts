/**
 * NEO-1147 — names waiting for the automatic team lookup: counted, listed on
 * request, answerable before the lookup ends, and the finished lookup leaves the
 * answer as it is. Synthetic names only.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addPlayer, printCard, seedTidyWorld } from "../lib/testing/tidy-world";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_awaiting_admin", role: "admin" };
type T = ReturnType<typeof convexTest>;

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A card BSC listed whose team lookup has not ended: it waits, whatever names are pending. */
const WAITING = { platformData: { bsc: { ref: "ref" } } };

async function world(t: T) {
  return t.run(async (ctx) => {
    const w = await seedTidyWorld(ctx);
    await ctx.db.patch(w.set, { children: [w.base, w.insert, w.parallel] });
    const player = await addPlayer(ctx, w, "Wally Waits", [{ teamId: w.padres, fromYear: 2020, toYear: 2025 }]);
    const card = (number: string, names: string[], extra: Record<string, unknown> = WAITING) =>
      printCard(ctx, w, { number, pendingPlayerNames: names, extra });
    const one = await card("1", ["Wally Waits"]);
    const two = await card("2", ["Wally Waits", "Nora Notyet"]);
    // Not waiting: a team is on it.
    const ready = await card("3", ["Rudy Ready"], { teamOnCardIds: [w.mets] });
    return { ...w, player, one, two, ready };
  });
}

const worklist = (t: T, setId: Id<"selectorOptions">, extra: Record<string, unknown> = {}) =>
  t.withIdentity(ADMIN).action(api.tidyWorklist.setWorklist, { setId, ...extra });

const cardOf = (t: T, id: Id<"cardChecklist">) => t.run(async (ctx) => (await ctx.db.get(id))!);

const finishLookup = (t: T, cardChecklistId: Id<"cardChecklist">) =>
  t.mutation(internal.cardChecklist.applyBscTeamResolution, {
    cardChecklistId,
    rawTeamName: "New York Mets",
    teamNames: ["New York Mets"],
  });

describe("names waiting for a lookup", () => {
  test("they are counted once each, set-wide and per row, and not asked", async () => {
    const t = newT();
    const w = await world(t);
    const out = await worklist(t, w.set);
    expect(out.counts).toMatchObject({ awaitingTeamLookup: 2, namesAwaitingLookup: 2 });
    expect(out.leaves.find((l) => l.leafId === w.base)).toMatchObject({ namesAwaitingLookup: 2 });
    expect(out.leaves.find((l) => l.leafId === w.insert)).toMatchObject({ namesAwaitingLookup: 0 });
    expect(out.questions.map((q) => q.printed)).toEqual(["Rudy Ready"]);

    const attention = await t.withIdentity(ADMIN).query(api.tidyAttention.leafAttention, { leafId: w.base });
    expect(attention.namesAwaitingLookup).toBe(2);
  });

  test("includeWaiting lists their questions, marked awaiting", async () => {
    const t = newT();
    const w = await world(t);
    const out = await worklist(t, w.set, { includeWaiting: true });
    expect(out.questions.map((q) => [q.printed, q.awaiting ?? false, q.cards.map((c) => c.awaiting ?? false)])).toEqual([
      ["Wally Waits", true, [true, true]],
      ["Nora Notyet", true, [true]],
      ["Rudy Ready", false, [false]],
    ]);
    // The counts are the same either way.
    expect(out.counts).toMatchObject({ awaitingTeamLookup: 2, namesAwaitingLookup: 2, fix: 3 });
  });

  test("a link, a new player and a not-a-player are accepted before the lookup ends, and survive it", async () => {
    const t = newT();
    const w = await world(t);
    const out = await worklist(t, w.set, { includeWaiting: true });
    const question = (printed: string) => out.questions.find((q) => q.printed === printed)!;
    const base = (printed: string) => ({
      key: question(printed).key,
      printed,
      sportId: w.sport,
      cardIds: question(printed).cards.map((c) => c.cardId as Id<"cardChecklist">),
    });

    const linked = await t.action(internal.tidyAnswers.answerAs, {
      userId: ADMIN.subject,
      setId: w.set,
      answers: [{ kind: "linkPlayer", ...base("Wally Waits"), playerId: w.player }],
    });
    expect(linked.results[0].cards).toMatchObject({ applied: 2, refused: [] });
    const made = await t.action(internal.tidyAnswers.answerAs, {
      userId: ADMIN.subject,
      setId: w.set,
      answers: [{ kind: "createPlayer", ...base("Nora Notyet") }],
    });
    expect(made.results[0].cards).toMatchObject({ applied: 1, refused: [] });
    // Neither lookup has ended.
    expect((await cardOf(t, w.two)).teamCheckDoneAt).toBeUndefined();
    const before = await cardOf(t, w.two);
    expect(before.pendingPlayerNames ?? []).toEqual([]);

    await finishLookup(t, w.one);
    await finishLookup(t, w.two);

    const one = await cardOf(t, w.one);
    const two = await cardOf(t, w.two);
    expect(one.playerIds).toEqual([w.player]);
    expect(one.pendingPlayerNames ?? []).toEqual([]);
    expect(two.playerIds).toEqual(before.playerIds);
    expect(two.playerLinks).toEqual(before.playerLinks);
    expect(two.pendingPlayerNames ?? []).toEqual([]);
    expect(two.teamCheckDoneAt).toBeDefined();
  });

  test("a not-a-player answer stays after the lookup gives up", async () => {
    const t = newT();
    const w = await world(t);
    const out = await worklist(t, w.set, { includeWaiting: true });
    const nora = out.questions.find((q) => q.printed === "Nora Notyet")!;
    const answered = await t.action(internal.tidyAnswers.answerAs, {
      userId: ADMIN.subject,
      setId: w.set,
      answers: [
        {
          kind: "notEntity",
          key: nora.key,
          printed: "Nora Notyet",
          sportId: w.sport,
          cardIds: [w.two],
        },
      ],
    });
    expect(answered.results[0].cards).toMatchObject({ applied: 1, refused: [] });
    await t.mutation(internal.bscTeamCheck.markBscTeamCheckGivenUp, { cardChecklistId: w.two });
    expect((await cardOf(t, w.two)).pendingPlayerNames).toEqual(["Wally Waits"]);
  });
});
