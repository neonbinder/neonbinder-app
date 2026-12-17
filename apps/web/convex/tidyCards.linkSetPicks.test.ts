/**
 * NEO-862 — `tidyCards.linkSetPicks`: a name the set already linked to exactly
 * one player is linked on the later cards, in this group or another, unless the
 * card's own team says another same-name player.
 *
 * The per-name rule under it (`linkOnOpen`) is pinned by
 * `tidyCards.linkOnOpen.test.ts` and the chunk's paging by
 * `tidyCards.linkOnOpenCards.test.ts`; these pin what the set pick adds. Every
 * fixture is two same-name players, because a lone match or a team-settled one
 * never reaches the pick.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { PLAYER_AMBIGUITY_SCAN_LIMIT, syncPlayerAliases } from "./players";
import { LINK_ON_OPEN_CARDS_MAX, linkOnOpenCardsImpl } from "./tidyCards";
import { MAX_TIDY_NAME_LENGTH } from "./tidyNames";
import { SET_HISTORY_MAX_NODES } from "./setHistory";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { MAX_CARD_PLAYERS } from "./lib/splitPlayerNames";
import {
  addPlayer,
  printCard,
  seedTidyWorld,
  WORLD_NOW,
  type TidyWorld,
} from "../lib/testing/tidy-world";

// A seam on the history scan so a test can hand back an incomplete scan that still
// carries names (the real one returns none), to prove the guard itself.
const scanOverride = vi.hoisted(() => ({
  mode: null as null | "incomplete",
}));
vi.mock("./setHistory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./setHistory")>();
  return {
    ...actual,
    scanSetHistory: async (...args: Parameters<typeof actual.scanSetHistory>) => {
      const real = await actual.scanSetHistory(...args);
      return scanOverride.mode === "incomplete" ? { ...real, complete: false } : real;
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_set_pick_admin", role: "admin" };
const MEMBER = { subject: "user_set_pick_member" };
type T = ReturnType<typeof convexTest>;
type Ctx = Parameters<Parameters<T["run"]>[0]>[0];
type Sel = Id<"selectorOptions">;

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  scanOverride.mode = null;
  for (const t of live.splice(0)) await cancelScheduled(t);
  vi.restoreAllMocks();
});

const card = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));
/**
 * Calls the action as the admin. A card with no `names` is allowed every name it has waiting (what
 * the walk sends when nothing was taken back); `names: []` is passed through as an empty allow-list.
 */
const run = async (
  t: T,
  leafId: Sel,
  cards: Array<{ cardId: Id<"cardChecklist">; names?: string[] }>,
) => {
  const full = await t.run(async (ctx) => {
    const out: Array<{ cardId: Id<"cardChecklist">; names: string[] }> = [];
    for (const c of cards) {
      out.push({
        cardId: c.cardId,
        names: c.names ?? (await ctx.db.get(c.cardId))?.pendingPlayerNames ?? [],
      });
    }
    return out;
  });
  return t.withIdentity(ADMIN).action(api.tidyCards.linkSetPicks, { leafId, cards: full });
};

/** A committed card of the set: the name is already linked, which is what the set's history reads. */
const answered = (
  ctx: Ctx,
  w: TidyWorld,
  leaf: Sel,
  number: string,
  printed: string,
  playerId: Id<"players">,
) =>
  printCard(ctx, w, {
    leaf,
    number,
    extra: { playerIds: [playerId], playerLinks: [{ playerId, nameOnCard: printed }] },
  });

/** A card with the name still waiting; `team` is a printed team (a claim, not a link). */
const waiting = (
  ctx: Ctx,
  w: TidyWorld,
  number: string,
  names: string[],
  opts: { leaf?: Sel; team?: string; teamIds?: Id<"teams">[] } = {},
) =>
  printCard(ctx, w, {
    ...(opts.leaf ? { leaf: opts.leaf } : {}),
    number,
    pendingPlayerNames: names,
    ...(opts.team ? { pendingTeamNames: [opts.team] } : {}),
    ...(opts.teamIds ? { extra: { teamOnCardIds: opts.teamIds } } : {}),
  });

const PADRES = "San Diego Padres";
const METS = "New York Mets";

/** Two Bo Jacksons, one on the Padres and one on the Mets for the set's year. */
async function bos(ctx: Ctx, w: TidyWorld) {
  const padresBo = await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.padres, fromYear: 2020, toYear: 2025 }]);
  const metsBo = await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.mets, fromYear: 2020, toYear: 2025 }]);
  return { padresBo, metsBo };
}

describe("linkSetPicks: carrying a pick", () => {
  test("links a two-holder name picked once in another group of the set", async () => {
    const t = newT();
    const { w, p, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      return { w, p, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    await run(t, w.base, [{ cardId: target }]);
    const row = await card(t, target);
    expect(row!.playerIds).toEqual([p.padresBo]);
    expect(row!.playerLinks).toEqual([{ playerId: p.padresBo, nameOnCard: "Bo Jackson" }]);
    expect(row!.pendingPlayerNames).toBeUndefined();
  });

  test("links the same name on another card of the same group", async () => {
    const t = newT();
    const { w, p, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.base, "1", "Bo Jackson", p.metsBo);
      return { w, p, target: await waiting(ctx, w, "2", ["Bo Jackson"], { leaf: w.base }) };
    });
    await run(t, w.base, [{ cardId: target }]);
    expect((await card(t, target))!.playerIds).toEqual([p.metsBo]);
  });

  test("a pick in the base group carries into a parallel leaf of the set", async () => {
    const t = newT();
    const { w, p, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.base, "1", "Bo Jackson", p.padresBo);
      return { w, p, target: await waiting(ctx, w, "1", ["Bo Jackson"], { leaf: w.parallel }) };
    });
    await run(t, w.parallel, [{ cardId: target }]);
    expect((await card(t, target))!.playerIds).toEqual([p.padresBo]);
  });

  test("a set that linked the name to two players asks", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      await answered(ctx, w, w.parallel, "2", "Bo Jackson", p.metsBo);
      return { w, target: await waiting(ctx, w, "3", ["Bo Jackson"]) };
    });
    await run(t, w.base, [{ cardId: target }]);
    const row = await card(t, target);
    expect(row!.pendingPlayerNames).toEqual(["Bo Jackson"]);
    expect(row!.playerIds ?? []).toEqual([]);
  });

  test("nothing links when the only holder was taken back (an empty history)", async () => {
    const t = newT();
    const { w, a, b } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await bos(ctx, w);
      // The operator's Edit put the name back to waiting on the one card that held it.
      const a = await waiting(ctx, w, "1", ["Bo Jackson"], { leaf: w.insert });
      return { w, a, b: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    await run(t, w.base, [{ cardId: b }]);
    expect((await card(t, a))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
    expect((await card(t, b))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
  });

  test("a scan that hits a cap writes nothing", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      // More nodes under the set than the history scan will read.
      for (let i = 0; i < SET_HISTORY_MAX_NODES; i++) {
        await ctx.db.insert("selectorOptions", {
          level: "variantType",
          value: `Filler ${i}`,
          parentId: w.set,
          platformData: {},
          children: [],
          lastUpdated: WORLD_NOW,
        });
      }
      return { w, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    await run(t, w.base, [{ cardId: target }]);
    const row = await card(t, target);
    expect(row!.pendingPlayerNames).toEqual(["Bo Jackson"]);
    expect(row!.lastUpdated).toBe(WORLD_NOW);
  }, 60_000);
});

describe("linkSetPicks: the complete-history guard", () => {
  test("an incomplete scan links nothing even when it names a single player", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      return { w, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    scanOverride.mode = "incomplete";
    expect(await run(t, w.base, [{ cardId: target }])).toEqual({ linked: [], wrote: false });
    expect((await card(t, target))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
  });
});

describe("linkSetPicks: the card's team", () => {
  test("Bo Jackson, the Padres Bo picked: a Padres card links, a Mets card asks", async () => {
    const t = newT();
    const { w, p, onPadres, onMets } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      return {
        w,
        p,
        onPadres: await waiting(ctx, w, "2", ["Bo Jackson"], { team: PADRES }),
        onMets: await waiting(ctx, w, "3", ["Bo Jackson"], { team: METS }),
      };
    });
    await run(t, w.base, [{ cardId: onPadres }, { cardId: onMets }]);
    expect((await card(t, onPadres))!.playerIds).toEqual([p.padresBo]);
    expect((await card(t, onMets))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
    expect((await card(t, onMets))!.playerIds ?? []).toEqual([]);
  });

  test("Bo Jackson, the Mets Bo picked (the other order): a Mets card links, a Padres card asks", async () => {
    const t = newT();
    const { w, p, onPadres, onMets } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.metsBo);
      return {
        w,
        p,
        onPadres: await waiting(ctx, w, "2", ["Bo Jackson"], { team: PADRES }),
        onMets: await waiting(ctx, w, "3", ["Bo Jackson"], { team: METS }),
      };
    });
    await run(t, w.base, [{ cardId: onPadres }, { cardId: onMets }]);
    expect((await card(t, onMets))!.playerIds).toEqual([p.metsBo]);
    expect((await card(t, onPadres))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
  });

  test("once both Bos are answered, a third card asks on either team", async () => {
    const t = newT();
    const { w, third } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      await answered(ctx, w, w.insert, "2", "Bo Jackson", p.metsBo);
      return {
        w,
        third: [
          await waiting(ctx, w, "3", ["Bo Jackson"], { team: PADRES }),
          await waiting(ctx, w, "4", ["Bo Jackson"], { team: METS }),
          await waiting(ctx, w, "5", ["Bo Jackson"]),
        ],
      };
    });
    await run(t, w.base, third.map((cardId) => ({ cardId })));
    for (const id of third) expect((await card(t, id))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
  });

  test("a picked player with no stints is held back when a rival covers the card's team", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const noStints = await addPlayer(ctx, w, "Bo Jackson");
      await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.padres, fromYear: 2020, toYear: 2025 }]);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", noStints);
      return { w, target: await waiting(ctx, w, "2", ["Bo Jackson"], { team: PADRES }) };
    });
    await run(t, w.base, [{ cardId: target }]);
    expect((await card(t, target))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
  });

  test("a picked player with no stints still links when no rival covers the card's team", async () => {
    const t = newT();
    const { w, noStints, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const noStints = await addPlayer(ctx, w, "Bo Jackson");
      await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.mets, fromYear: 2020, toYear: 2025 }]);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", noStints);
      return { w, noStints, target: await waiting(ctx, w, "2", ["Bo Jackson"], { team: PADRES }) };
    });
    await run(t, w.base, [{ cardId: target }]);
    expect((await card(t, target))!.playerIds).toEqual([noStints]);
  });

  test("a card with no team takes the pick", async () => {
    const t = newT();
    const { w, p, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.metsBo);
      return { w, p, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    await run(t, w.base, [{ cardId: target }]);
    expect((await card(t, target))!.playerIds).toEqual([p.metsBo]);
  });

  test("two teams: the pick stands when it covers either, and is held back when only a rival covers one", async () => {
    const t = newT();
    const { w, p, either, rivalOnly } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      const either = await printCard(ctx, w, {
        number: "2",
        pendingPlayerNames: ["Bo Jackson"],
        pendingTeamNames: [METS, PADRES],
      });
      // Padres Bo is picked; this card names the Mets and a team nobody covers.
      const rivalOnly = await printCard(ctx, w, {
        number: "3",
        pendingPlayerNames: ["Bo Jackson"],
        pendingTeamNames: [METS, "Nowhere Nobodies"],
      });
      return { w, p, either, rivalOnly };
    });
    await run(t, w.base, [{ cardId: either }, { cardId: rivalOnly }]);
    expect((await card(t, either))!.playerIds).toEqual([p.padresBo]);
    expect((await card(t, rivalOnly))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
  });

  test("a stint that began after the set's year does not cover; with no set year every stint does", async () => {
    const t = newT();
    const dated = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const late = await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.padres, fromYear: 2030 }]);
      await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.padres, fromYear: 2020, toYear: 2025 }]);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", late);
      return { w, target: await waiting(ctx, w, "2", ["Bo Jackson"], { team: PADRES }) };
    });
    await run(t, dated.w.base, [{ cardId: dated.target }]);
    expect((await card(t, dated.target))!.pendingPlayerNames).toEqual(["Bo Jackson"]);

    const undated = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx, { year: "Unknown" });
      const late = await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.padres, fromYear: 2030 }]);
      await addPlayer(ctx, w, "Bo Jackson", [{ teamId: w.padres, fromYear: 2020, toYear: 2025 }]);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", late);
      return { w, late, target: await waiting(ctx, w, "2", ["Bo Jackson"], { team: PADRES }) };
    });
    await run(t, undated.w.base, [{ cardId: undated.target }]);
    expect((await card(t, undated.target))!.playerIds).toEqual([undated.late]);
  });

  test("a same-name list at its cap holds the pick back, one short of it does not", async () => {
    const t = newT();
    const make = async (count: number) =>
      t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        const picked = await addPlayer(ctx, w, "Bo Jackson");
        for (let i = 1; i < count; i++) await addPlayer(ctx, w, "Bo Jackson");
        await answered(ctx, w, w.insert, "1", "Bo Jackson", picked);
        return { w, picked, target: await waiting(ctx, w, "2", ["Bo Jackson"], { team: PADRES }) };
      });
    const atCap = await make(PLAYER_AMBIGUITY_SCAN_LIMIT);
    await run(t, atCap.w.base, [{ cardId: atCap.target }]);
    expect((await card(t, atCap.target))!.pendingPlayerNames).toEqual(["Bo Jackson"]);

    const below = await make(PLAYER_AMBIGUITY_SCAN_LIMIT - 1);
    await run(t, below.w.base, [{ cardId: below.target }]);
    expect((await card(t, below.target))!.playerIds).toEqual([below.picked]);
  });
});

describe("linkSetPicks: today's answer comes first", () => {
  test("a lone match stands even when the set linked the name to someone else", async () => {
    const t = newT();
    const { w, lone, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const lone = await addPlayer(ctx, w, "Hye-Seong Kim", undefined, { aliases: ["Kim H"] });
      await syncPlayerAliases(ctx, { playerId: lone });
      const other = await addPlayer(ctx, w, "Someone Else");
      await answered(ctx, w, w.insert, "1", "Kim H", other);
      return { w, lone, target: await waiting(ctx, w, "2", ["Kim H"]) };
    });
    const { linked: notes } = await run(t, w.base, [{ cardId: target }]);
    expect((await card(t, target))!.playerIds).toEqual([lone]);
    expect(notes).toEqual([{ cardId: target, printed: "Kim H", player: "Hye-Seong Kim" }]);
  });

  test("a match the card's linked team settles stands even when the set linked the other player", async () => {
    const t = newT();
    const { w, p, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      return { w, p, target: await waiting(ctx, w, "2", ["Bo Jackson"], { teamIds: [w.mets] }) };
    });
    await run(t, w.base, [{ cardId: target }]);
    expect((await card(t, target))!.playerIds).toEqual([p.metsBo]);
  });

  test("returns only the lone matches: a set pick is silent", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      const lone = await addPlayer(ctx, w, "Hye-Seong Kim", undefined, { aliases: ["Kim H"] });
      await syncPlayerAliases(ctx, { playerId: lone });
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      return { w, target: await waiting(ctx, w, "2", ["Bo Jackson", "Kim H"]) };
    });
    const { linked: notes } = await run(t, w.base, [{ cardId: target }]);
    expect(notes).toEqual([{ cardId: target, printed: "Kim H", player: "Hye-Seong Kim" }]);
    expect((await card(t, target))!.pendingPlayerNames).toBeUndefined();
  });
});

describe("linkSetPicks: which names are reached", () => {
  test("a pick reached through an alias of the player the set linked", async () => {
    const t = newT();
    const { w, picked, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const picked = await addPlayer(ctx, w, "Hye-Seong Kim", undefined, { aliases: ["Hyeseong Kim"] });
      const rival = await addPlayer(ctx, w, "Ha-Seong Kim", undefined, { aliases: ["Hyeseong Kim"] });
      await syncPlayerAliases(ctx, { playerId: picked });
      await syncPlayerAliases(ctx, { playerId: rival });
      await answered(ctx, w, w.insert, "1", "Hye-Seong Kim", picked);
      return { w, picked, target: await waiting(ctx, w, "2", ["Hyeseong Kim"]) };
    });
    await run(t, w.base, [{ cardId: target }]);
    expect((await card(t, target))!.playerIds).toEqual([picked]);
  });

  test("a pick reached by a printed name the player does not answer to", async () => {
    const t = newT();
    const { w, picked, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const picked = await addPlayer(ctx, w, "Hye-Seong Kim");
      await answered(ctx, w, w.insert, "1", "Kimmy H", picked);
      return { w, picked, target: await waiting(ctx, w, "2", ["Kimmy H"]) };
    });
    await run(t, w.base, [{ cardId: target }]);
    expect((await card(t, target))!.playerLinks).toEqual([{ playerId: picked, nameOnCard: "Kimmy H" }]);
  });

  test("a player of another sport links without adding a sport to the card", async () => {
    const t = newT();
    const { w, foreign, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const football = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Football",
        platformData: {},
        children: [],
        lastUpdated: WORLD_NOW,
      });
      const foreign = await addPlayer(ctx, { sport: football }, "Bo Jackson");
      await answered(ctx, w, w.insert, "1", "Bo Jackson", foreign);
      return { w, foreign, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    const before = (await card(t, target))!;
    await run(t, w.base, [{ cardId: target }]);
    const row = (await card(t, target))!;
    expect(row.playerIds).toEqual([foreign]);
    expect(row.sportId).toBe(before.sportId);
    expect(Object.keys(row).filter((k) => !(k in before))).toEqual(
      expect.not.arrayContaining(["sportIds", "additionalSportIds"]),
    );
  });

  test("a player deleted since the set linked him is not linked", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const gone = await addPlayer(ctx, w, "Bo Jackson");
      await answered(ctx, w, w.insert, "1", "Bo Jackson", gone);
      // Two live namesakes remain, so the name is still a question without the pick.
      await addPlayer(ctx, w, "Bo Jackson");
      await addPlayer(ctx, w, "Bo Jackson");
      await ctx.db.delete(gone);
      return { w, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    await run(t, w.base, [{ cardId: target }]);
    expect((await card(t, target))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
  });

  test("a two-player card keeps its printed order whichever name has a pick", async () => {
    const t = newT();
    const { w, bo, other, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      const a = await addPlayer(ctx, w, "Sam Twin");
      await addPlayer(ctx, w, "Sam Twin");
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      await answered(ctx, w, w.insert, "2", "Sam Twin", a);
      return { w, bo: p.padresBo, other: a, target: await waiting(ctx, w, "3", ["Sam Twin", "Bo Jackson"]) };
    });
    await run(t, w.base, [{ cardId: target }]);
    const row = (await card(t, target))!;
    expect(row.playerLinks!.map((l) => l.nameOnCard)).toEqual(["Sam Twin", "Bo Jackson"]);
    expect(row.playerIds).toEqual([other, bo]);
  });

  test("a card already at the player cap is left as it is", async () => {
    const t = newT();
    const { w, target, linked } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      const others = await Promise.all(
        Array.from({ length: MAX_CARD_PLAYERS }, (_, i) => addPlayer(ctx, w, `Filler Player ${i}`)),
      );
      const target = await printCard(ctx, w, {
        number: "2",
        pendingPlayerNames: ["Bo Jackson"],
        extra: {
          playerIds: others,
          playerLinks: others.map((playerId, i) => ({ playerId, nameOnCard: `Filler Player ${i}` })),
        },
      });
      return { w, target, linked: others };
    });
    await run(t, w.base, [{ cardId: target }]);
    const row = (await card(t, target))!;
    expect(row.playerIds).toEqual(linked);
    expect(row.pendingPlayerNames).toEqual(["Bo Jackson"]);
  });
});

describe("linkSetPicks: whose cards", () => {
  test("a card of another set, and a guest card listed into this set, ask as before", async () => {
    const t = newT();
    const { w, elsewhere, guest, ours } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      const otherSet = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Heritage",
        parentId: w.brand,
        platformData: {},
        children: [],
        lastUpdated: WORLD_NOW,
      });
      const otherBase = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        parentId: otherSet,
        platformData: {},
        children: [],
        lastUpdated: WORLD_NOW,
      });
      const elsewhere = await waiting(ctx, w, "7", ["Bo Jackson"], { leaf: otherBase });
      const guest = await waiting(ctx, w, "8", ["Bo Jackson"], { leaf: otherBase });
      await ctx.db.insert("cardCrossListings", {
        cardChecklistId: guest,
        selectorOptionId: w.insert,
        lastUpdated: WORLD_NOW,
      });
      return { w, elsewhere, guest, ours: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    const before = await card(t, guest);
    await run(t, w.base, [{ cardId: elsewhere }, { cardId: guest }, { cardId: ours }]);
    expect((await card(t, elsewhere))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
    expect(await card(t, guest)).toEqual(before);
    expect((await card(t, ours))!.pendingPlayerNames).toBeUndefined();
  });

  test("refuses a member and more than 50 cards, and writes nothing", async () => {
    const t = newT();
    const { w, id } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      return { w, id: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    await expect(
      t.withIdentity(MEMBER).action(api.tidyCards.linkSetPicks, { leafId: w.base, cards: [{ cardId: id, names: ["Bo Jackson"] }] }),
    ).rejects.toThrow();
    await expect(
      run(t, w.base, Array.from({ length: LINK_ON_OPEN_CARDS_MAX + 1 }, () => ({ cardId: id }))),
    ).rejects.toThrow(/at most 50 cards/i);
    expect((await card(t, id))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
  });
});

describe("linkSetPicks: the page budget", () => {
  /** `ctx` counting every db call, as `tidyCards.linkOnOpenCards.test.ts` does. */
  function metered(ctx: MutationCtx) {
    const tally = { ops: 0 };
    const wrap = (target: object): object =>
      new Proxy(target, {
        get(obj, prop) {
          const value = (obj as Record<string | symbol, unknown>)[prop];
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            const out = (value as (...a: unknown[]) => unknown).apply(obj, args);
            if (out && typeof (out as Promise<unknown>).then === "function") {
              return (out as Promise<unknown>).then((r) => {
                tally.ops += 1;
                return r;
              });
            }
            return out && typeof out === "object" ? wrap(out) : out;
          };
        },
      });
    return { ctx: { ...ctx, db: wrap(ctx.db) } as unknown as MutationCtx, tally };
  }

  test("50 cards with 20 picked names each stop inside the budget and hand back the rest in order", async () => {
    const t = newT();
    const { w, ids, picks } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const names = Array.from({ length: 20 }, (_, i) => `Shared Name ${String.fromCharCode(97 + i)}`);
      const picks: Array<{ key: string; playerId: Id<"players"> }> = [];
      for (const name of names) {
        const a = await addPlayer(ctx, w, name, undefined, { birthYear: 1980 });
        await addPlayer(ctx, w, name, undefined, { birthYear: 1990 });
        picks.push({ key: name.toLowerCase(), playerId: a });
      }
      const ids: Array<Id<"cardChecklist">> = [];
      for (let n = 1; n <= 50; n++) {
        ids.push(await waiting(ctx, w, String(n), names, { team: PADRES }));
      }
      return { w, ids, picks };
    });
    const first = await t.run(async (ctx) => {
      const m = metered(ctx);
      const out = await linkOnOpenCardsImpl(
        m.ctx,
        "user_set_pick_admin",
        ids.map((cardId) => ({ cardId })),
        { setId: w.set, setPicks: new Map(picks.map((p) => [p.key, p.playerId])) },
      );
      expect(m.tally.ops).toBeLessThan(900);
      return out;
    });
    expect(first.unvisited.length).toBeGreaterThan(0);
    expect(first.unvisited.length).toBeLessThan(ids.length);
    expect(first.unvisited).toEqual(ids.slice(ids.length - first.unvisited.length));
  }, 60_000);
});

describe("linkSetPicks: the allow-list and what it reports", () => {
  test("a name outside `names` stays waiting while another links", async () => {
    const t = newT();
    const { w, p, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      const a = await addPlayer(ctx, w, "Sam Twin");
      await addPlayer(ctx, w, "Sam Twin");
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      await answered(ctx, w, w.insert, "2", "Sam Twin", a);
      return { w, p, target: await waiting(ctx, w, "3", ["Bo Jackson", "Sam Twin"]) };
    });
    const out = await run(t, w.base, [{ cardId: target, names: ["Bo Jackson"] }]);
    const row = (await card(t, target))!;
    expect(row.playerIds).toEqual([p.padresBo]);
    expect(row.pendingPlayerNames).toEqual(["Sam Twin"]);
    expect(out.wrote).toBe(true);
  });

  test("an allow-listed name is matched by its normalised key, not its exact spelling", async () => {
    const t = newT();
    const { w, p, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      return { w, p, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    await run(t, w.base, [{ cardId: target, names: ["bo  JACKSON"] }]);
    expect((await card(t, target))!.playerIds).toEqual([p.padresBo]);
  });

  test("an empty `names` scans and writes nothing", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      return { w, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    const logs = vi.mocked(console.log);
    logs.mockClear();
    expect(await run(t, w.base, [{ cardId: target, names: [] }])).toEqual({ linked: [], wrote: false });
    expect((await card(t, target))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
    expect(logs.mock.calls.some((c) => String(c[0]).includes("set_pick_scan"))).toBe(false);
  });

  test("a name the card no longer has waiting is not a reason to scan", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      return { w, target: await waiting(ctx, w, "2", ["Someone Else"]) };
    });
    const logs = vi.mocked(console.log);
    logs.mockClear();
    await run(t, w.base, [{ cardId: target, names: ["Bo Jackson"] }]);
    expect(logs.mock.calls.some((c) => String(c[0]).includes("set_pick_scan"))).toBe(false);
  });

  test("more than MAX_CARD_PLAYERS names on a card is refused before anything is written", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      return { w, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    const names = Array.from({ length: MAX_CARD_PLAYERS + 1 }, (_, i) => `Name ${i}`);
    await expect(run(t, w.base, [{ cardId: target, names }])).rejects.toThrow();
    expect((await card(t, target))!.pendingPlayerNames).toEqual(["Bo Jackson"]);
  });

  test("a name longer than MAX_TIDY_NAME_LENGTH is refused", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return { w, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    await expect(run(t, w.base, [{ cardId: target, names: ["x".repeat(MAX_TIDY_NAME_LENGTH + 1)] }])).rejects.toThrow(
      /characters/i,
    );
  });

  test("a name of exactly MAX_TIDY_NAME_LENGTH characters is accepted", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      return { w, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
    });
    await expect(
      run(t, w.base, [{ cardId: target, names: ["x".repeat(MAX_TIDY_NAME_LENGTH)] }]),
    ).resolves.toEqual({ linked: [], wrote: false });
  });

  test("`wrote` is true when a set pick linked a name and false when none did", async () => {
    const t = newT();
    const { w, linkable, unlinkable } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      await addPlayer(ctx, w, "Nobody Known");
      await addPlayer(ctx, w, "Nobody Known");
      return {
        w,
        linkable: await waiting(ctx, w, "2", ["Bo Jackson"]),
        unlinkable: await waiting(ctx, w, "3", ["Nobody Known"]),
      };
    });
    expect((await run(t, w.base, [{ cardId: unlinkable }])).wrote).toBe(false);
    expect((await run(t, w.base, [{ cardId: linkable }])).wrote).toBe(true);
  });

  test("`wrote` is true for a lone match alone, and the note comes back", async () => {
    const t = newT();
    const { w, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      const lone = await addPlayer(ctx, w, "Hye-Seong Kim", undefined, { aliases: ["Kim H"] });
      await syncPlayerAliases(ctx, { playerId: lone });
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      return { w, target: await waiting(ctx, w, "2", ["Bo Jackson", "Kim H"]) };
    });
    const out = await run(t, w.base, [{ cardId: target }]);
    expect(out.wrote).toBe(true);
    expect(out.linked).toEqual([{ cardId: target, printed: "Kim H", player: "Hye-Seong Kim" }]);
  });
});

describe("linkSetPicks: the picked player is already on the card", () => {
  test("Griffey Jr. linked, \"Ken Griffey\" waiting: the name stays waiting and nothing is written", async () => {
    const t = newT();
    const { w, jr, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const jr = await addPlayer(ctx, w, "Ken Griffey Jr.");
      await addPlayer(ctx, w, "Ken Griffey");
      await addPlayer(ctx, w, "Ken Griffey");
      await answered(ctx, w, w.insert, "1", "Ken Griffey", jr);
      const target = await printCard(ctx, w, {
        number: "2",
        pendingPlayerNames: ["Ken Griffey"],
        extra: { playerIds: [jr], playerLinks: [{ playerId: jr, nameOnCard: "Ken Griffey Jr." }] },
      });
      return { w, jr, target };
    });
    const out = await run(t, w.base, [{ cardId: target }]);
    const row = (await card(t, target))!;
    expect(row.playerIds).toEqual([jr]);
    expect(row.playerLinks).toEqual([{ playerId: jr, nameOnCard: "Ken Griffey Jr." }]);
    expect(row.pendingPlayerNames).toEqual(["Ken Griffey"]);
    expect(out).toEqual({ linked: [], wrote: false });
  });
});

describe("linkSetPicks: an open teams disagreement", () => {
  const teamsDisagree = {
    field: "teams",
    values: [
      { value: ["San Diego Padres"], sources: ["bsc"] },
      { value: ["New York Mets"], sources: ["checklist"] },
    ],
  };

  test("asks while the card's teams sources disagree, and links once the entry is settled", async () => {
    const t = newT();
    const { w, p, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      const target = await printCard(ctx, w, {
        number: "2",
        pendingPlayerNames: ["Bo Jackson"],
        extra: { sourceDisagreements: [teamsDisagree] },
      });
      return { w, p, target };
    });
    expect(await run(t, w.base, [{ cardId: target }])).toEqual({ linked: [], wrote: false });
    expect((await card(t, target))!.pendingPlayerNames).toEqual(["Bo Jackson"]);

    await t.run((ctx) => ctx.db.patch(target, { sourceDisagreements: undefined }));
    const out = await run(t, w.base, [{ cardId: target }]);
    expect(out.wrote).toBe(true);
    expect((await card(t, target))!.playerIds).toEqual([p.padresBo]);
  });

  test("a disagreement on players, not teams, does not hold the pick back", async () => {
    const t = newT();
    const { w, p, target } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const p = await bos(ctx, w);
      await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
      const target = await printCard(ctx, w, {
        number: "2",
        pendingPlayerNames: ["Bo Jackson"],
        extra: { sourceDisagreements: [{ ...teamsDisagree, field: "players" }] },
      });
      return { w, p, target };
    });
    await run(t, w.base, [{ cardId: target }]);
    expect((await card(t, target))!.playerIds).toEqual([p.padresBo]);
  });
});

describe("linkSetPicks: a failure on a later page", () => {
  test("keeps the earlier page's notes and `wrote`, and leaves the unvisited cards waiting", async () => {
    const tidyCards = await import("./tidyCards");
    const page = tidyCards.linkSetPicksPage as unknown as {
      _handler: (...a: unknown[]) => Promise<unknown>;
    };
    const original = page._handler;
    let calls = 0;
    page._handler = async (...a: unknown[]) => {
      calls += 1;
      if (calls >= 2) throw new Error("page two failed");
      return original(...a);
    };
    try {
      const t = newT();
      const { w, ids } = await t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        const lone = await addPlayer(ctx, w, "Hye-Seong Kim", undefined, { aliases: ["Kim H"] });
        await syncPlayerAliases(ctx, { playerId: lone });
        const names = Array.from({ length: 19 }, (_, i) => `Shared Name ${String.fromCharCode(97 + i)}`);
        for (const [i, name] of names.entries()) {
          const a = await addPlayer(ctx, w, name, undefined, { birthYear: 1980 });
          await addPlayer(ctx, w, name, undefined, { birthYear: 1990 });
          await answered(ctx, w, w.insert, String(100 + i), name, a);
        }
        const ids: Array<Id<"cardChecklist">> = [];
        for (let n = 1; n <= 50; n++) {
          ids.push(await waiting(ctx, w, String(n), [...names, "Kim H"], { team: PADRES }));
        }
        return { w, ids };
      });
      const out = await run(t, w.base, ids.map((cardId) => ({ cardId })));
      expect(calls).toBe(2);
      expect(out.wrote).toBe(true);
      expect(out.linked.length).toBeGreaterThan(0);
      expect(out.linked.length).toBeLessThan(ids.length);
      const rows = await Promise.all(ids.map((id) => card(t, id)));
      const done = rows.filter((r) => r!.pendingPlayerNames === undefined).length;
      expect(done).toBe(out.linked.length);
      expect(rows.some((r) => r!.pendingPlayerNames !== undefined)).toBe(true);
      // One line says the scan stopped short: the leaf, how many cards were not reached,
      // and the error's name only (never its message).
      const lines = vi
        .mocked(console.log)
        .mock.calls.map((c) => String(c[0]))
        .filter((line) => line.includes("set_pick_page_failed"));
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toEqual({
        msg: "set_pick_page_failed",
        selectorOptionId: w.base,
        cardsNotReached: rows.filter((r) => r!.pendingPlayerNames !== undefined).length,
        error: "Error",
      });
      expect(lines[0]).not.toContain("page two failed");
    } finally {
      page._handler = original;
    }
  }, 60_000);

  test("a failure on the first page is thrown, not swallowed", async () => {
    const tidyCards = await import("./tidyCards");
    const page = tidyCards.linkSetPicksPage as unknown as {
      _handler: (...a: unknown[]) => Promise<unknown>;
    };
    const original = page._handler;
    page._handler = async () => {
      throw new Error("page one failed");
    };
    try {
      const t = newT();
      const { w, target } = await t.run(async (ctx) => {
        const w = await seedTidyWorld(ctx);
        const p = await bos(ctx, w);
        await answered(ctx, w, w.insert, "1", "Bo Jackson", p.padresBo);
        return { w, target: await waiting(ctx, w, "2", ["Bo Jackson"]) };
      });
      await expect(run(t, w.base, [{ cardId: target }])).rejects.toThrow();
    } finally {
      page._handler = original;
    }
  });
});
