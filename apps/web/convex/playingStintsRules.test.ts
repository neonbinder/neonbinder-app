/**
 * NEO-678 — a manager stint changes no playing-career rule.
 *
 * `players.teamYears` can hold managing stints (`role: "manager"`, NEO-676).
 * Every rule that reads a career reads `playingStints(...)`. For each rule
 * below, two fresh deployments are built: a player carrying ONE playing stint,
 * and the same player carrying that stint plus a manager stint that would
 * change the answer if the rule counted it (a second team in the card's year
 * window, a career that reaches the card's year, a stint on the card's team).
 * The rule's output must be identical, and must equal the stated answer so a
 * test that passes because nothing happened cannot pass.
 *
 * `lib/players/playing-stints-pin.test.ts` fails when a new unfiltered read of
 * `teamYears` appears, so the rules not listed here (the spine label default,
 * the binder's career lines) cannot gain one unnoticed; the pure rules are in
 * `lib/players/playing-stints.rules.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { printCard, seedTidyWorld, WORLD_NOW, addTeam } from "../lib/testing/tidy-world";
import { normalizeEntityName } from "../lib/entities/normalize-name";
import { insertTestCard } from "../lib/testing/card-row";
import { FactReader } from "./binderRules";
import { newFillReadCache, planFillOnAnswer } from "./teamFillOnAnswer";
import { cardTeamKeysFor, stintsWithKeys } from "./lib/careerCoverageFacts";
import { careerCoversCardTeam } from "./lib/careerCoverage";
import { narrowTeamRowsByCardPlayers } from "./lib/teamRow";
import {
  buildExistingPlayerCandidatesForIds,
  narrowSameNamePlayersByCardYear,
} from "./players";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_playing_stints_rules", role: "admin" };
type T = ReturnType<typeof convexTest>;
type Ctx = Pick<MutationCtx, "db">;
type Stint = { teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: "manager" };

beforeEach(() => {
  vi.stubGlobal("fetch", (async (url: string | URL) => {
    throw new Error(`this test file must not reach the network: ${String(url)}`);
  }) as unknown as typeof fetch);
});
const live: T[] = [];
afterEach(async () => {
  for (const t of live.splice(0)) {
    await drainScheduled(t);
    await cancelScheduled(t);
  }
  vi.unstubAllGlobals();
});

function fresh(): T {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
}

function addPlayer(
  ctx: Ctx,
  sport: Id<"selectorOptions">,
  name: string,
  teamYears: Stint[] | undefined,
  extra: Partial<Doc<"players">> = {},
) {
  return ctx.db.insert("players", {
    name,
    nameNormalized: normalizeEntityName(name),
    sportId: sport,
    ...(teamYears ? { teamYears } : {}),
    lastUpdated: WORLD_NOW,
    ...extra,
  });
}

/** Runs `scenario` in a fresh deployment, once without and once with the manager stint. */
async function bothWays<R>(
  scenario: (t: T, withManager: boolean) => Promise<R>,
): Promise<{ alone: R; both: R }> {
  const alone = await scenario(fresh(), false);
  const both = await scenario(fresh(), true);
  return { alone, both };
}

const names = async (ctx: Ctx, ids: ReadonlyArray<Id<"teams">>) =>
  Promise.all(ids.map(async (id) => (await ctx.db.get(id))!.name));

describe("a manager stint changes no playing rule", () => {
  /** Padres 2020-2026 played; Mets 2024 managed. A 2024 card sits in both windows. */
  const career = (w: { padres: Id<"teams">; mets: Id<"teams"> }, withManager: boolean): Stint[] => [
    { teamId: w.padres, fromYear: 2020, toYear: 2026 },
    ...(withManager ? [{ teamId: w.mets, fromYear: 2024, toYear: 2024, role: "manager" as const }] : []),
  ];

  test("the commit's career fill, and the answer-time fill", async () => {
    const { alone, both } = await bothWays(async (t, withManager) => {
      const world = await t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        const player = await addPlayer(ctx, w.sport, "Ted Skipper", career(w, withManager));
        return { w, player };
      });
      await t.withIdentity(ADMIN).action(api.selectorOptions.commitCardChecklist, {
        selectorOptionId: world.w.base,
        sportId: world.w.sport,
        cards: [
          {
            cardNumber: "1",
            cardName: "Ted Skipper",
            team: undefined,
            teams: [],
            players: ["Ted Skipper"],
            attributes: [],
            isRookie: false,
            isRelic: false,
            printRun: undefined,
            autographType: undefined,
            cardVariation: undefined,
            platformData: { bsc: { ref: "ref-1" } },
            unmatched: undefined,
          },
        ] as never,
      });
      return t.run(async (ctx) => {
        const card = (await ctx.db
          .query("cardChecklist")
          .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", world.w.base))
          .first())!;
        const planned = await planFillOnAnswer(ctx, card, [world.player], newFillReadCache());
        return {
          committed: await names(ctx, card.teamOnCardIds ?? []),
          planned: planned
            ? { teams: await names(ctx, planned.teamIds), reason: planned.reason }
            : null,
        };
      });
    });
    expect(alone).toEqual({ committed: ["Padres"], planned: { teams: ["Padres"], reason: "career" } });
    expect(both).toEqual(alone);
  });

  test("the wizard's team suggestions (answer and the years its chips print)", async () => {
    const { alone, both } = await bothWays(async (t, withManager) => {
      const world = await t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        const player = await addPlayer(ctx, w.sport, "Ted Skipper", career(w, withManager));
        return { w, player };
      });
      const result = await t.withIdentity(ADMIN).query(api.cardChecklist.teamSuggestionsForPreview, {
        selectorOptionId: world.w.base,
        players: [{ playerId: world.player }],
      });
      const [only] = result.players;
      return t.run(async (ctx) => ({
        tier: only.answer?.tier ?? null,
        answer: only.answer?.teams.map((team) => team.name) ?? [],
        candidates: only.candidates.map((team) => team.name),
        stints: await Promise.all(
          (only.stints ?? []).map(async (s) => ({
            team: (await ctx.db.get(s.teamId))!.name,
            fromYear: s.fromYear,
            toYear: s.toYear,
          })),
        ),
      }));
    });
    expect(alone.answer).toEqual(["San Diego Padres"]);
    expect(alone.stints).toEqual([{ team: "Padres", fromYear: 2020, toYear: 2026 }]);
    expect(both).toEqual(alone);
  });

  test("the card context's stints (Tidy Up)", async () => {
    const { alone, both } = await bothWays(async (t, withManager) => {
      const cardId = await t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        const player = await addPlayer(ctx, w.sport, "Ted Skipper", career(w, withManager));
        const id = await printCard(ctx, w, { number: "1" });
        await ctx.db.patch(id, { playerIds: [player] });
        return id;
      });
      const context = await t.withIdentity(ADMIN).query(api.tidyCards.cardContext, { cardId });
      return {
        stints: context!.players.map((p) => p.stints.map((s) => [s.teamName, s.fromYear, s.toYear])),
        more: context!.players.map((p) => p.stintsMore),
      };
    });
    expect(alone.stints).toEqual([[["San Diego Padres", 2020, 2026]]]);
    expect(both).toEqual(alone);
  });

  test("the card context carries the manager stint apart, for the career row's chips only", async () => {
    const t = fresh();
    const cardId = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const player = await addPlayer(ctx, w.sport, "Ted Skipper", career(w, true));
      const id = await printCard(ctx, w, { number: "1" });
      await ctx.db.patch(id, { playerIds: [player] });
      return id;
    });
    const context = await t.withIdentity(ADMIN).query(api.tidyCards.cardContext, { cardId });
    const [player] = context!.players;
    expect(player.stints.map((s) => s.teamName)).toEqual(["San Diego Padres"]);
    expect(player.managerStints?.map((s) => [s.teamName, s.fromYear, s.toYear])).toEqual([
      ["New York Mets", 2024, 2024],
    ]);
    expect(player.managerStintsMore).toBeUndefined();
  });

  test("the card context has no managerStints for a playing-only career", async () => {
    const t = fresh();
    const cardId = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const player = await addPlayer(ctx, w.sport, "Ted Skipper", career(w, false));
      const id = await printCard(ctx, w, { number: "1" });
      await ctx.db.patch(id, { playerIds: [player] });
      return id;
    });
    const context = await t.withIdentity(ADMIN).query(api.tidyCards.cardContext, { cardId });
    expect(context!.players[0]).not.toHaveProperty("managerStints");
  });

  test("a same-name player's span and card-year narrowing (a manager year makes no one 'active')", async () => {
    const { alone, both } = await bothWays(async (t, withManager) => {
      return t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        // The 1930 man played to 1960 and managed in 2024. The card is 2024.
        const old = await addPlayer(
          ctx,
          w.sport,
          "Bob Allen",
          [
            { teamId: w.padres, fromYear: 1950, toYear: 1960 },
            ...(withManager
              ? [{ teamId: w.mets, fromYear: 2024, toYear: 2024, role: "manager" as const }]
              : []),
          ],
          { birthYear: 1930 },
        );
        const young = await addPlayer(
          ctx,
          w.sport,
          "Bob Allen",
          [{ teamId: w.mets, fromYear: 2018, toYear: 2030 }],
          { birthYear: 1995 },
        );
        const rows = [(await ctx.db.get(old))!, (await ctx.db.get(young))!];
        const narrowed = await narrowSameNamePlayersByCardYear(ctx, rows, {
          cardYear: 2024,
          currentYear: 2026,
        });
        const rendered = await buildExistingPlayerCandidatesForIds(ctx, [old, young], {
          name: "Bob Allen",
          cardYear: 2024,
          currentYear: 2026,
        });
        const birthOf = async (id: Id<"players"> | null) => (id ? (await ctx.db.get(id))!.birthYear : null);
        return {
          picked: await birthOf(narrowed.playerId),
          active: await Promise.all(narrowed.activePlayerIds.map(birthOf)),
          rendered: rendered.map((r) => ({
            birthYear: r.birthYear,
            careerSummary: r.careerSummary,
            activeInSetYear: r.activeInSetYear ?? false,
          })),
        };
      });
    });
    expect(alone.picked).toBe(1995);
    expect(alone.rendered.find((r) => r.birthYear === 1930)?.activeInSetYear).toBe(false);
    expect(both).toEqual(alone);
  });

  test("the card's printed team: a stint on it, and the rivals that name it (rules 4 and 6)", async () => {
    const { alone, both } = await bothWays(async (t, withManager) => {
      return t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        // Both men played for the Padres through 2030; one managed the Mets in 2024.
        const first = await addPlayer(
          ctx,
          w.sport,
          "Bob Allen",
          [
            { teamId: w.padres, fromYear: 2000, toYear: 2030 },
            ...(withManager
              ? [{ teamId: w.mets, fromYear: 2024, toYear: 2024, role: "manager" as const }]
              : []),
          ],
          { birthYear: 1970 },
        );
        const second = await addPlayer(ctx, w.sport, "Bob Allen", [
          { teamId: w.padres, fromYear: 2000, toYear: 2030 },
        ], { birthYear: 1971 });
        const rows = [(await ctx.db.get(first))!, (await ctx.db.get(second))!];
        const narrowed = await narrowSameNamePlayersByCardYear(ctx, rows, {
          cardYear: 2024,
          cardTeamNames: ["Mets"],
          currentYear: 2026,
          sportId: w.sport,
        });
        const rendered = await buildExistingPlayerCandidatesForIds(ctx, [first, second], {
          name: "Bob Allen",
          cardYear: 2024,
          currentYear: 2026,
          cardTeamNames: ["Mets"],
        });
        return {
          picked: narrowed.playerId,
          onCardTeam: rendered.map((r) => [r.birthYear, r.onCardTeamInSetYear ?? false]),
        };
      });
    });
    // Nobody played for the Mets, so the card's team decides nothing.
    expect(alone.picked).toBeNull();
    expect(alone.onCardTeam).toEqual([
      [1970, false],
      [1971, false],
    ]);
    expect(both).toEqual(alone);
  });

  test("career coverage of a card's team", async () => {
    const { alone, both } = await bothWays(async (t, withManager) => {
      return t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        const player = await addPlayer(ctx, w.sport, "Ted Skipper", career(w, withManager));
        const doc = (await ctx.db.get(player))!;
        const memo = new Map();
        const stints = await stintsWithKeys(ctx, doc.teamYears, memo);
        const mets = await cardTeamKeysFor(ctx, w.sport, { teamId: w.mets }, memo);
        const padres = await cardTeamKeysFor(ctx, w.sport, { teamId: w.padres }, memo);
        return {
          stints: stints.length,
          coversMets: careerCoversCardTeam(stints, mets, 2024),
          coversPadres: careerCoversCardTeam(stints, padres, 2024),
        };
      });
    });
    expect(alone).toEqual({ stints: 1, coversMets: false, coversPadres: true });
    expect(both).toEqual(alone);
  });

  test("the era a card's players settle between two team rows", async () => {
    const { alone, both } = await bothWays(async (t, withManager) => {
      return t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        // Two rows of one franchise name; he played for the first and managed the second.
        const first = await addTeam(ctx, w, "Los Angeles", "Stars");
        const second = await addTeam(ctx, w, "Los Angeles", "Stars");
        const player = await addPlayer(ctx, w.sport, "Ted Skipper", [
          { teamId: first, fromYear: 2020, toYear: 2026 },
          ...(withManager
            ? [{ teamId: second, fromYear: 2024, toYear: 2024, role: "manager" as const }]
            : []),
        ]);
        const rows = [(await ctx.db.get(first))!, (await ctx.db.get(second))!];
        const answer = await narrowTeamRowsByCardPlayers(ctx, rows, [[player]], 2024);
        return answer === first ? "first" : answer === second ? "second" : null;
      });
    });
    expect(alone).toBe("first");
    expect(both).toBe(alone);
  });

  test("the smart binder's 'played for' facts", async () => {
    const { alone, both } = await bothWays(async (t, withManager) => {
      return t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        const player = await addPlayer(ctx, w.sport, "Ted Skipper", career(w, withManager));
        const cardId = await insertTestCard(ctx, {
          selectorOptionId: w.base,
          cardNumber: "1",
          cardName: "Card",
          platformData: {},
          sortOrder: 1,
          lastUpdated: WORLD_NOW,
          playerIds: [player],
        } as never);
        const card = (await ctx.db.get(cardId))!;
        const facts = await new FactReader(ctx).facts(card, { cameos: false });
        return names(ctx, [...facts.playedForIds] as Id<"teams">[]);
      });
    });
    expect(alone).toEqual(["Padres"]);
    expect(both).toEqual(alone);
  });

  test("a player picker's chips (the stints a search result shows)", async () => {
    const { alone, both } = await bothWays(async (t, withManager) => {
      await t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        await addPlayer(ctx, w.sport, "Ted Skipper", career(w, withManager));
      });
      const hits = await t.withIdentity(ADMIN).query(api.players.search, { query: "Ted Skipper" });
      return hits.map((hit) => hit.stints.map((s) => [s.label, s.fromYear, s.toYear]));
    });
    expect(alone).toEqual([[["San Diego Padres", 2020, 2026]]]);
    expect(both).toEqual(alone);
  });
});
