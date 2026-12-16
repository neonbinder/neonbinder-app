/**
 * NEO-738 — a manager stint counts exactly like a playing stint in every
 * career rule (Jason, 2026-12-05: "This is contradictory, are we not factoring
 * in manager stints? They should be treated the same as player.").
 *
 * `players.teamYears` can hold managing stints (`role: "manager"`, NEO-676).
 * For each rule below, a player's career holds a manager stint that the rule
 * must read as it reads a playing stint: a team held ONLY as a manager stint
 * is the team the career gives, covers the card's team, is on the card's
 * team, and its years are part of the span.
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
import { CONTEXT_MAX_STINTS_PER_PLAYER } from "./tidyCards";
import { newFillReadCache, planFillOnAnswer } from "./teamFillOnAnswer";
import { cardTeamKeysFor, computeCoverage, stintsWithKeys } from "./lib/careerCoverageFacts";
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
type Stint = { teamId: Id<"teams">; fromYear?: number; toYear?: number; role?: "manager" | "coach" };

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

const names = async (ctx: Ctx, ids: ReadonlyArray<Id<"teams">>) =>
  Promise.all(ids.map(async (id) => (await ctx.db.get(id))!.name));

describe("a manager stint counts like a playing stint", () => {
  /** The Mets are held only as a managing stint (2020-2026). */
  const managerOnly = (w: { mets: Id<"teams"> }): Stint[] => [
    { teamId: w.mets, fromYear: 2020, toYear: 2026, role: "manager" },
  ];
  /** Padres 2020-2026 played; Mets 2024 managed. A 2024 card sits in both windows. */
  const both = (w: { padres: Id<"teams">; mets: Id<"teams"> }): Stint[] => [
    { teamId: w.padres, fromYear: 2020, toYear: 2026 },
    { teamId: w.mets, fromYear: 2024, toYear: 2024, role: "manager" },
  ];

  test("the commit's career fill, and the answer-time fill, pick a team held only as a manager stint", async () => {
    const t = fresh();
    const world = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const player = await addPlayer(ctx, w.sport, "Ted Skipper", managerOnly(w));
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
    const result = await t.run(async (ctx) => {
      const card = (await ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", world.w.base))
        .first())!;
      const planned = await planFillOnAnswer(ctx, card, [world.player], newFillReadCache());
      return {
        committed: await names(ctx, card.teamOnCardIds ?? []),
        planned: planned ? { teams: await names(ctx, planned.teamIds), reason: planned.reason } : null,
      };
    });
    expect(result).toEqual({ committed: ["Mets"], planned: { teams: ["Mets"], reason: "career" } });
  });

  test("the wizard's team suggestions (answer and the years its chips print)", async () => {
    const t = fresh();
    const world = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const player = await addPlayer(ctx, w.sport, "Ted Skipper", managerOnly(w));
      return { w, player };
    });
    const result = await t.withIdentity(ADMIN).query(api.cardChecklist.teamSuggestionsForPreview, {
      selectorOptionId: world.w.base,
      players: [{ playerId: world.player }],
    });
    const [only] = result.players;
    const seen = await t.run(async (ctx) => ({
      answer: only.answer?.teams.map((team) => team.name) ?? [],
      stints: await Promise.all(
        (only.stints ?? []).map(async (s) => ({
          team: (await ctx.db.get(s.teamId))!.name,
          fromYear: s.fromYear,
          toYear: s.toYear,
        })),
      ),
    }));
    expect(seen.answer).toEqual(["New York Mets"]);
    expect(seen.stints).toEqual([{ team: "Mets", fromYear: 2020, toYear: 2026 }]);
  });

  test("the card context's stints (Tidy Up) hold the manager stint beside the playing one, labelled", async () => {
    const t = fresh();
    const cardId = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const player = await addPlayer(ctx, w.sport, "Ted Skipper", both(w));
      const id = await printCard(ctx, w, { number: "1" });
      await ctx.db.patch(id, { playerIds: [player] });
      return id;
    });
    const context = await t.withIdentity(ADMIN).query(api.tidyCards.cardContext, { cardId });
    const [player] = context!.players;
    expect(player.stints.map((s) => [s.teamName, s.fromYear, s.toYear, s.role])).toEqual([
      ["San Diego Padres", 2020, 2026, undefined],
      ["New York Mets", 2024, 2024, "manager"],
    ]);
    expect(player.stintsMore).toBe(false);
    expect(player).not.toHaveProperty("managerStints");
  });

  test("the card context caps playing and managing stints together, flags the rest, and keeps the manager label", async () => {
    const t = fresh();
    const over = CONTEXT_MAX_STINTS_PER_PLAYER + 4;
    const cardId = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      // Alternate playing (even index) and managing (odd index), one year each.
      const career: Stint[] = Array.from({ length: over }, (_, i) => ({
        teamId: i % 2 === 0 ? w.padres : w.mets,
        fromYear: 1990 + i,
        toYear: 1990 + i,
        ...(i % 2 === 1 ? { role: "manager" as const } : {}),
      }));
      const player = await addPlayer(ctx, w.sport, "Ted Skipper", career);
      const id = await printCard(ctx, w, { number: "1" });
      await ctx.db.patch(id, { playerIds: [player] });
      return id;
    });
    const context = await t.withIdentity(ADMIN).query(api.tidyCards.cardContext, { cardId });
    const [player] = context!.players;
    expect(player.stints).toHaveLength(CONTEXT_MAX_STINTS_PER_PLAYER);
    expect(player.stintsMore).toBe(true);
    const managers = player.stints.filter((s) => s.role === "manager");
    expect(managers).toHaveLength(CONTEXT_MAX_STINTS_PER_PLAYER / 2);
    expect(managers.every((s) => s.teamName === "New York Mets")).toBe(true);
    expect(player.stints.filter((s) => s.role === undefined)).toHaveLength(
      CONTEXT_MAX_STINTS_PER_PLAYER / 2,
    );
  });

  test("a same-name player's span and card-year narrowing: a manager year makes a man active", async () => {
    const t = fresh();
    const out = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      // The 1930 man played to 1960 and managed in 2024. The card is 2024.
      const old = await addPlayer(
        ctx,
        w.sport,
        "Bob Allen",
        [
          { teamId: w.padres, fromYear: 1950, toYear: 1960 },
          { teamId: w.mets, fromYear: 2024, toYear: 2024, role: "manager" },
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
      const narrowed = await narrowSameNamePlayersByCardYear(ctx, rows, { cardYear: 2024, currentYear: 2026 });
      const rendered = await buildExistingPlayerCandidatesForIds(ctx, [old, young], {
        name: "Bob Allen",
        cardYear: 2024,
        currentYear: 2026,
      });
      const birthOf = async (id: Id<"players"> | null) => (id ? (await ctx.db.get(id))!.birthYear : null);
      return {
        active: (await Promise.all(narrowed.activePlayerIds.map(birthOf))).sort(),
        rendered: rendered.map((r) => [r.birthYear, r.activeInSetYear ?? false]).sort(),
      };
    });
    expect(out.active).toEqual([1930, 1995]);
    expect(out.rendered).toEqual([
      [1930, true],
      [1995, true],
    ]);
  });

  test("the card's printed team: a manager stint on it is a stint on it, and the rivals that name it", async () => {
    const t = fresh();
    const out = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      // Both men played for the Padres through 2030; one managed the Mets in 2024.
      const first = await addPlayer(
        ctx,
        w.sport,
        "Bob Allen",
        [
          { teamId: w.padres, fromYear: 2000, toYear: 2030 },
          { teamId: w.mets, fromYear: 2024, toYear: 2024, role: "manager" },
        ],
        { birthYear: 1970 },
      );
      const second = await addPlayer(ctx, w.sport, "Bob Allen", [{ teamId: w.padres, fromYear: 2000, toYear: 2030 }], {
        birthYear: 1971,
      });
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
        picked: narrowed.playerId === first,
        onCardTeam: rendered.map((r) => [r.birthYear, r.onCardTeamInSetYear ?? false]),
      };
    });
    // Only the man who managed the Mets has a Mets stint, and a manager stint counts.
    expect(out.picked).toBe(true);
    expect(out.onCardTeam).toEqual([
      [1970, true],
      [1971, false],
    ]);
  });

  test("career coverage: a card's team held only as a manager stint is covered (the Tidy Up career check)", async () => {
    const t = fresh();
    const out = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const player = await addPlayer(ctx, w.sport, "Ted Skipper", both(w));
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
    expect(out).toEqual({ stints: 2, coversMets: true, coversPadres: true });
  });

  test("computeCoverage answers a non-MGR pair the same as an MGR pair when only a manager stint is on file", async () => {
    const t = fresh();
    const out = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const player = await addPlayer(ctx, w.sport, "Ted Skipper", managerOnly(w));
      const pairs = [
        { playerId: player, teamId: w.mets },
        { playerId: player, teamId: w.mets, role: "manager" as const },
        { playerId: player, teamId: w.padres },
      ];
      const result = await computeCoverage(ctx, { sportId: w.sport, setYear: 2024, pairs });
      return result.map((r) => r.covered);
    });
    expect(out).toEqual([true, true, false]);
  });

  test("the era a card's players settle between two team rows reads a manager stint", async () => {
    const t = fresh();
    const out = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      // Two rows of one franchise name; he managed only the second.
      const first = await addTeam(ctx, w, "Los Angeles", "Stars");
      const second = await addTeam(ctx, w, "Los Angeles", "Stars");
      const player = await addPlayer(ctx, w.sport, "Ted Skipper", [
        { teamId: second, fromYear: 2020, toYear: 2026, role: "manager" },
      ]);
      const rows = [(await ctx.db.get(first))!, (await ctx.db.get(second))!];
      const answer = await narrowTeamRowsByCardPlayers(ctx, rows, [[player]], 2024);
      return answer === first ? "first" : answer === second ? "second" : null;
    });
    expect(out).toBe("second");
  });

  test("the smart binder's 'played for' facts include a team he managed", async () => {
    const t = fresh();
    const out = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const player = await addPlayer(ctx, w.sport, "Ted Skipper", both(w));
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
      return (await names(ctx, [...facts.playedForIds] as Id<"teams">[])).sort();
    });
    expect(out).toEqual(["Mets", "Padres"]);
  });

  // Display, not a career rule: the picker's "who is this now" chips stay the
  // playing career, so the managing stint is left out of them.
  test("a player picker's chips leave the managing stint out (display, not a rule)", async () => {
    const t = fresh();
    await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addPlayer(ctx, w.sport, "Ted Skipper", both(w));
    });
    const hits = await t.withIdentity(ADMIN).query(api.players.search, { query: "Ted Skipper" });
    expect(hits.map((hit) => hit.stints.map((s) => [s.label, s.fromYear, s.toYear]).sort())).toEqual([
      [["San Diego Padres", 2020, 2026]],
    ]);
  });

  // NEO-858: a coaching stint is labelled and kept apart exactly as a managing one.
  test("a player picker's chips leave a coaching stint out too", async () => {
    const t = fresh();
    await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addPlayer(ctx, w.sport, "Ted Skipper", [
        { teamId: w.padres, fromYear: 2020, toYear: 2026 },
        { teamId: w.mets, fromYear: 2024, toYear: 2024, role: "coach" },
      ]);
    });
    const hits = await t.withIdentity(ADMIN).query(api.players.search, { query: "Ted Skipper" });
    expect(hits.map((hit) => hit.stints.map((s) => [s.label, s.fromYear, s.toYear]).sort())).toEqual([
      [["San Diego Padres", 2020, 2026]],
    ]);
  });

  test("a player query returns a coach stint, with its role, without throwing", async () => {
    const t = fresh();
    const { id, w } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const id = await addPlayer(ctx, w.sport, "Ted Skipper", [
        { teamId: w.mets, fromYear: 2024, toYear: 2024, role: "coach" },
      ]);
      return { id, w };
    });
    const row = await t.withIdentity(ADMIN).query(api.players.get, { id });
    expect(row?.teamYears).toEqual([{ teamId: w.mets, fromYear: 2024, toYear: 2024, role: "coach" }]);
  });
});
