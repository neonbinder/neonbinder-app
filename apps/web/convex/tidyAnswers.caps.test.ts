/**
 * NEO-924 — `tidyAnswers.answer` / `answerAs`: the admin gate, the caps and the
 * validator.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addTeam, printCard, seedTidyWorld } from "../lib/testing/tidy-world";
import { answersFor } from "./lib/tidyQuestions";
import { MAX_CARD_TEAMS } from "./features/cardAttention";
import { MAX_CARD_PLAYERS } from "./lib/splitPlayerNames";
import {
  ANSWERS_MAX,
  ANSWER_CARDS_MAX,
  ANSWER_PICK_NAMES_MAX,
  ANSWER_STINTS_MAX,
  ANSWER_TEAMS_MAX,
  answerValidator,
} from "./tidyAnswers";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_answers_admin", role: "admin" };
const MEMBER = { subject: "user_answers_member" };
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
    const cardId = await printCard(ctx, w, { number: "1", printed: [{ kind: "player", name: "Ana Test" }] });
    return { w, cardId };
  });
}

describe("answer", () => {
  test("an anonymous call and a signed-in non-admin are refused", async () => {
    const t = newT();
    const { w, cardId } = await world(t);
    const args = { setId: w.set, answers: [{ kind: "noTeam" as const, key: "k", cardIds: [cardId] }] };
    await expect(t.action(api.tidyAnswers.answer, args)).rejects.toThrow(/not authenticated/i);
    await expect(t.withIdentity(MEMBER).action(api.tidyAnswers.answer, args)).rejects.toThrow(/admin access required/i);
  });

  test("an admin's answers come back in order, echoing key and printed", async () => {
    const t = newT();
    const { w, cardId } = await world(t);
    const out = await t.withIdentity(ADMIN).action(api.tidyAnswers.answer, {
      setId: w.set,
      answers: [
        { kind: "notEntity", key: "player|ana test|s", printed: "Ana Test", sportId: w.sport, cardIds: [cardId] },
        { kind: "tag", key: "unknownTag|zz", token: "ZZ", chip: "Z", cardIds: [cardId] },
        { kind: "usePrintRun", key: "printRun|leaf", cardIds: [cardId] },
      ],
      dryRun: true,
    });
    expect(out.dryRun).toBe(true);
    expect(out.results.map((r) => [r.key, r.printed, r.status, r.reason])).toEqual([
      ["player|ana test|s", "Ana Test", "applied", undefined],
      ["unknownTag|zz", "ZZ", "applied", undefined],
      ["printRun|leaf", undefined, "refused", undefined],
    ]);
    expect(out.results[2].cards.refused).toEqual([{ cardId, reason: "This row has no Print run to use." }]);
  });

  test("more than ANSWERS_MAX answers is refused whole, never cut to the first 25", async () => {
    const t = newT();
    const { w, cardId } = await world(t);
    const answers = Array.from({ length: ANSWERS_MAX + 1 }, (_, i) => ({
      kind: "noTeam" as const,
      key: `k${i}`,
      cardIds: [cardId],
    }));
    await expect(t.withIdentity(ADMIN).action(api.tidyAnswers.answer, { setId: w.set, answers })).rejects.toThrow(
      /more than a call takes/,
    );
    const ok = await t.withIdentity(ADMIN).action(api.tidyAnswers.answer, { setId: w.set, answers: answers.slice(0, ANSWERS_MAX) });
    expect(ok.results).toHaveLength(ANSWERS_MAX);
  });

  test("an answer with no card, or more than ANSWER_CARDS_MAX, is refused and the rest still come back", async () => {
    const t = newT();
    const { w, cardId } = await world(t);
    const many = Array.from({ length: ANSWER_CARDS_MAX + 1 }, () => cardId);
    const out = await t.withIdentity(ADMIN).action(api.tidyAnswers.answer, {
      setId: w.set,
      answers: [
        { kind: "noTeam", key: "none", cardIds: [] },
        { kind: "noTeam", key: "many", cardIds: many },
        { kind: "noTeam", key: "edge", cardIds: many.slice(0, ANSWER_CARDS_MAX) },
      ],
    });
    expect(out.results.map((r) => [r.key, r.reason])).toEqual([
      ["none", "An answer needs at least one card."],
      ["many", `${ANSWER_CARDS_MAX + 1} cards is more than an answer takes; name at most ${ANSWER_CARDS_MAX}.`],
      ["edge", undefined],
    ]);
    expect(out.results[0].cards.refused).toEqual([]);
    // the same card named 200 times is one card
    expect(out.results[2]).toMatchObject({ status: "applied", cards: { applied: 1, refused: [] } });
  });

  test("a list past its cap refuses that answer whole and writes nothing; the answers around it still run", async () => {
    const t = newT();
    const { w, cardId } = await world(t);
    const snapshot = () =>
      t.run(async (ctx) => ({ players: await ctx.db.query("players").collect(), cards: await ctx.db.query("cardChecklist").collect() }));
    const before = await snapshot();
    const teams = await t.run(async (ctx) => {
      const ids = [];
      for (let i = 0; i < ANSWER_TEAMS_MAX + 1; i += 1) ids.push(await addTeam(ctx, w, `Place${i}`, `Team${i}`));
      return ids;
    });
    const out = await t.withIdentity(ADMIN).action(api.tidyAnswers.answer, {
      setId: w.set,
      answers: [
        { kind: "setTeams", key: "teams", teamIds: teams, cardIds: [cardId] },
        { kind: "setTeams", key: "teamsAtCap", teamIds: teams.slice(0, ANSWER_TEAMS_MAX), cardIds: [cardId] },
        {
          kind: "createPlayer", key: "stints", printed: "Ana Test", sportId: w.sport, cardIds: [cardId],
          stints: Array.from({ length: ANSWER_STINTS_MAX + 1 }, () => ({ teamId: teams[0], fromYear: 2000 })),
        },
        { kind: "pickSource", key: "pick", cardId, cardIds: [cardId], field: "players", value: Array.from({ length: ANSWER_PICK_NAMES_MAX + 1 }, (_, i) => `N${i}`) },
      ],
    });
    expect(out.results.map((r) => [r.key, r.status, r.reason])).toEqual([
      ["teams", "refused", `${ANSWER_TEAMS_MAX + 1} teams is more than a card carries; send at most ${ANSWER_TEAMS_MAX}.`],
      ["teamsAtCap", "applied", undefined],
      ["stints", "refused", `${ANSWER_STINTS_MAX + 1} stints is more than an answer takes; send at most ${ANSWER_STINTS_MAX}.`],
      ["pick", "refused", `${ANSWER_PICK_NAMES_MAX + 1} names is more than a value holds; send at most ${ANSWER_PICK_NAMES_MAX}.`],
    ]);
    // the over-cap answers named the card and were refused for it, never truncated to the cap
    expect(out.results[0].cards.refused.map((r) => r.cardId)).toEqual([cardId]);
    // the at-cap answer got past the cap and was written
    expect(out.results[1].reason ?? "").not.toMatch(/more than/);
    // nothing the refused answers named was written (the at-cap answer may have set the card's teams)
    expect((await snapshot()).players).toEqual(before.players);
    const card = await t.run((ctx) => ctx.db.get(cardId as Id<"cardChecklist">));
    expect(card?.pendingPlayerNames).toEqual(["Ana Test"]);
  });

  test("the list caps are the bounds a card carries: its teams and its players", () => {
    expect(ANSWER_TEAMS_MAX).toBe(MAX_CARD_TEAMS);
    expect(ANSWER_PICK_NAMES_MAX).toBe(MAX_CARD_PLAYERS);
  });

  test("a list exactly at its cap is not refused as too long: setTeams, stints, a players pick and a teams pick", async () => {
    const t = newT();
    const { w, cardId } = await world(t);
    const teams = await t.run(async (ctx) => {
      const ids = [];
      for (let i = 0; i < ANSWER_TEAMS_MAX; i += 1) ids.push(await addTeam(ctx, w, `Place${i}`, `Team${i}`));
      return ids;
    });
    const names = (n: number) => Array.from({ length: n }, (_, i) => `N${i}`);
    const out = await t.withIdentity(ADMIN).action(api.tidyAnswers.answer, {
      setId: w.set,
      answers: [
        { kind: "setTeams", key: "teams", teamIds: teams, cardIds: [cardId] },
        {
          kind: "createPlayer", key: "stints", printed: "Ana Test", sportId: w.sport, cardIds: [cardId],
          stints: Array.from({ length: ANSWER_STINTS_MAX }, () => ({ teamId: teams[0], fromYear: 2000 })),
        },
        { kind: "pickSource", key: "pickPlayers", cardId, cardIds: [cardId], field: "players", value: names(ANSWER_PICK_NAMES_MAX) },
        { kind: "pickSource", key: "pickTeams", cardId, cardIds: [cardId], field: "teams", value: names(ANSWER_TEAMS_MAX) },
      ],
    });
    for (const r of out.results) expect(r.reason ?? "", r.key).not.toMatch(/more than/);
    const over = await t.withIdentity(ADMIN).action(api.tidyAnswers.answer, {
      setId: w.set,
      answers: [
        { kind: "pickSource", key: "pickTeams", cardId, cardIds: [cardId], field: "teams", value: names(ANSWER_TEAMS_MAX + 1) },
      ],
    });
    expect(over.results[0]).toMatchObject({
      status: "refused",
      reason: `${ANSWER_TEAMS_MAX + 1} names is more than a value holds; send at most ${ANSWER_TEAMS_MAX}.`,
    });
  });

  test("the validator refuses an unknown kind and an answer with no cardIds", async () => {
    const t = newT();
    const { w, cardId } = await world(t);
    const call = (answers: unknown[]) =>
      t.withIdentity(ADMIN).action(api.tidyAnswers.answer, { setId: w.set, answers: answers as never });
    await expect(call([{ kind: "dropTeam", key: "k", cardIds: [cardId] }])).rejects.toThrow();
    await expect(call([{ kind: "noTeam", key: "k" }])).rejects.toThrow();
    // a createPlayer takes the printed name, not an optional one; sportId is required too
    await expect(call([{ kind: "createPlayer", key: "k", cardIds: [cardId] }])).rejects.toThrow();
  });

  test("a dry run leaves the card as it was", async () => {
    const t = newT();
    const { w, cardId } = await world(t);
    await t.withIdentity(ADMIN).action(api.tidyAnswers.answer, {
      setId: w.set,
      answers: [{ kind: "noTeam", key: "k", cardIds: [cardId] }],
      dryRun: true,
    });
    const card = await t.run((ctx) => ctx.db.get(cardId as Id<"cardChecklist">));
    expect(card?.pendingPlayerNames).toEqual(["Ana Test"]);
    expect(card?.teamNoneConfirmedAt).toBeUndefined();
  });
});

describe("answerAs", () => {
  test("an internal call answers for the user it is given, with the same caps", async () => {
    const t = newT();
    const { w, cardId } = await world(t);
    const out = await t.action(internal.tidyAnswers.answerAs, {
      userId: "user_mcp",
      setId: w.set,
      answers: [{ kind: "usePrintRun", key: "k", cardIds: [cardId] }],
    });
    expect(out.dryRun).toBe(false);
    expect(out.results[0]).toMatchObject({ key: "k", status: "refused" });
    expect(out.results[0].cards.refused).toEqual([{ cardId, reason: "This row has no Print run to use." }]);
  });
});

describe("answerValidator", () => {
  test("has one variant for each kind lib/tidyQuestions describes, and takes each field it lists", () => {
    const members = (answerValidator as unknown as {
      members: { fields: Record<string, { value?: string; isOptional: string }> }[];
    }).members;
    const validatorKinds = members.map((m) => m.fields.kind.value).sort();
    const kinds = [
      "playerName", "teamName", "noTeam", "sourcesDisagree", "needsName", "autograph", "titleOverLimit",
      "captionOverLimit", "careerGap", "titleCut", "variationOverLimit", "printRun", "unknownTag",
    ];
    const described = [...new Set(kinds.flatMap((k) => answersFor(k)))];
    expect(validatorKinds).toEqual([...new Set(described.map((a) => a.kind))].sort());
    for (const option of described) {
      const fields = members.find((m) => m.fields.kind.value === option.kind)!.fields;
      // `takes` lists the fields besides the question's key; "scope (row | card)" is the field `scope`.
      const listed = option.takes.map((t) => t.replace(/\?$/, "").replace(/ \(.*\)$/, "")).sort();
      expect(Object.keys(fields).filter((f) => f !== "kind" && f !== "key").sort()).toEqual(listed);
      for (const t of option.takes) {
        const name = t.replace(/\?$/, "").replace(/ \(.*\)$/, "");
        expect(fields[name].isOptional === "optional", `${option.kind}.${name}`).toBe(t.endsWith("?"));
      }
    }
  });
});
