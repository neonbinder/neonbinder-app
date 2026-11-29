/**
 * NEO-681 (Jason: "If the card has a team and there is one and only one match to
 * a player we should consider it a perfect match and not show the card in Tidy
 * Up") — the card-team leg of `tidyPickSource.resolveName`, and the three ways
 * it links a post-build card: `linkOnOpen` (the walk opens the card), the
 * `pickSourceValue` pick, and the settle on read (`settleTeamNames`).
 *
 * The test is production's build-time rule 4 (`playersOnCardTeamInYear`: a stint
 * on the card's linked team covering the set's year), unchanged. It links with
 * no note, like rule 4.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { resolveName } from "./tidyPickSource";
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

const ADMIN = { subject: "user_card_team_admin", role: "admin" };
type T = ReturnType<typeof convexTest>;

const live: T[] = [];
const newT = () => {
  const t = convexTest(schema, modules);
  live.push(t);
  return t;
};
afterEach(async () => {
  for (const t of live.splice(0)) await cancelScheduled(t);
});

const MUNCY = "Max Muncy";
/** The set is 2024 (`seedTidyWorld`). */
const IN_2024 = { fromYear: 2020, toYear: 2026 };

const get = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));
const open = (t: T, cardId: Id<"cardChecklist">, skip?: string[]) =>
  t.withIdentity(ADMIN).mutation(api.tidyCards.linkOnOpen, { cardId, ...(skip ? { skip } : {}) });
const settle = (t: T, leafId: Id<"selectorOptions">) =>
  t.withIdentity(ADMIN).action(api.tidySettleTeamNames.settleTeamNames, { leafId });

/** Two Max Muncys: one on the Padres in 2024, one on the Mets. */
async function twoMuncys(ctx: Parameters<Parameters<T["run"]>[0]>[0], w: TidyWorld) {
  const onPadres = await addPlayer(ctx, w, MUNCY, [{ teamId: w.padres, ...IN_2024 }]);
  const onMets = await addPlayer(ctx, w, MUNCY, [{ teamId: w.mets, ...IN_2024 }]);
  return { onPadres, onMets };
}

describe("resolveName: the card's own team settles a name two players answer to", () => {
  const resolve = (t: T, cardId: Id<"cardChecklist">, setYear: number | undefined) =>
    t.run(async (ctx) => {
      const card = (await ctx.db.get(cardId)) as Doc<"cardChecklist">;
      return resolveName(ctx as unknown as MutationCtx, card, "player", MUNCY, setYear);
    });

  test("exactly one on the card's team that year links, via the card's team", async () => {
    const t = newT();
    const { id, onPadres } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const { onPadres } = await twoMuncys(ctx, w);
      const id = await printCard(ctx, w, {
        number: "1",
        pendingPlayerNames: [MUNCY],
        extra: { teamOnCardIds: [w.padres] },
      });
      return { id, onPadres };
    });
    expect(await resolve(t, id, 2024)).toEqual({
      state: "playerLink",
      playerId: onPadres,
      via: "cardTeam",
    });
  });

  test("both on the card's team stays waiting", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addPlayer(ctx, w, MUNCY, [{ teamId: w.padres, ...IN_2024 }]);
      await addPlayer(ctx, w, MUNCY, [{ teamId: w.padres, ...IN_2024 }]);
      return printCard(ctx, w, { number: "1", pendingPlayerNames: [MUNCY], extra: { teamOnCardIds: [w.padres] } });
    });
    expect(await resolve(t, id, 2024)).toEqual({ state: "pending" });
  });

  test("neither on the card's team stays waiting", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await twoMuncys(ctx, w);
      const elsewhere = await addTeam(ctx, w, "Boston", "Red Sox");
      return printCard(ctx, w, { number: "1", pendingPlayerNames: [MUNCY], extra: { teamOnCardIds: [elsewhere] } });
    });
    expect(await resolve(t, id, 2024)).toEqual({ state: "pending" });
  });

  test("a card with no linked team stays waiting", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await twoMuncys(ctx, w);
      return printCard(ctx, w, { number: "1", pendingPlayerNames: [MUNCY] });
    });
    expect(await resolve(t, id, 2024)).toEqual({ state: "pending" });
  });

  test("a team the card only printed (still waiting) is not the card's team", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await twoMuncys(ctx, w);
      return printCard(ctx, w, {
        number: "1",
        printed: [
          { kind: "player", name: MUNCY },
          { kind: "team", name: "San Diego Padres" },
        ],
      });
    });
    expect(await resolve(t, id, 2024)).toEqual({ state: "pending" });
  });

  test("no set year stays waiting", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await twoMuncys(ctx, w);
      return printCard(ctx, w, { number: "1", pendingPlayerNames: [MUNCY], extra: { teamOnCardIds: [w.padres] } });
    });
    expect(await resolve(t, id, undefined)).toEqual({ state: "pending" });
  });

  test("a stint that does not cover the set's year, or is undated, does not count", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await addPlayer(ctx, w, MUNCY, [{ teamId: w.padres, fromYear: 2010, toYear: 2015 }]);
      await addPlayer(ctx, w, MUNCY, [{ teamId: w.padres }]);
      return printCard(ctx, w, { number: "1", pendingPlayerNames: [MUNCY], extra: { teamOnCardIds: [w.padres] } });
    });
    expect(await resolve(t, id, 2024)).toEqual({ state: "pending" });
  });

  test("a blown team-read allowance names nobody, so the name waits", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      // The first candidate's career spends rule 4's whole allowance (8 teams) on other clubs.
      const stints: Array<{ teamId: Id<"teams">; fromYear: number; toYear: number }> = [];
      for (let i = 0; i < 9; i++) {
        stints.push({ teamId: await addTeam(ctx, w, `City ${i}`, `Club ${i}`), ...IN_2024 });
      }
      await addPlayer(ctx, w, MUNCY, stints);
      await addPlayer(ctx, w, MUNCY, [{ teamId: w.padres, ...IN_2024 }]);
      return printCard(ctx, w, { number: "1", pendingPlayerNames: [MUNCY], extra: { teamOnCardIds: [w.padres] } });
    });
    expect(await resolve(t, id, 2024)).toEqual({ state: "pending" });
  });

  test("one player who answers to the name still links as before", async () => {
    const t = newT();
    const { id, only } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const only = await addPlayer(ctx, w, MUNCY);
      return { id: await printCard(ctx, w, { number: "1", pendingPlayerNames: [MUNCY] }), only };
    });
    expect(await resolve(t, id, undefined)).toEqual({ state: "playerLink", playerId: only, via: "lone" });
  });
});

describe("linkOnOpen: the card's team links a two-holder name, with no note", () => {
  test("links the Muncy on the card's team, says nothing, and respects skip", async () => {
    const t = newT();
    const { id, skipped, onPadres } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const { onPadres } = await twoMuncys(ctx, w);
      const extra = { teamOnCardIds: [w.padres] };
      return {
        id: await printCard(ctx, w, { number: "1", pendingPlayerNames: [MUNCY], extra }),
        skipped: await printCard(ctx, w, { number: "2", pendingPlayerNames: [MUNCY], extra }),
        onPadres,
      };
    });
    // No "Linked …" sentence: the walk's note is for NEO-680's lone match only.
    expect(await open(t, id)).toBeNull();
    const c = (await get(t, id))!;
    expect(c.playerIds).toEqual([onPadres]);
    expect(c.playerLinks).toEqual([{ playerId: onPadres, nameOnCard: MUNCY }]);
    expect(c.pendingPlayerNames).toBeUndefined();
    expect(c.lastUpdated).toBeGreaterThan(WORLD_NOW);

    // A name the operator took back (Edit) stays waiting.
    await open(t, skipped, ["max muncy"]);
    expect((await get(t, skipped))!.pendingPlayerNames).toEqual([MUNCY]);
    expect((await get(t, skipped))!.playerIds).toBeUndefined();
  });

  test("a lone alias match beside it still gets its note", async () => {
    const t = newT();
    const id = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await twoMuncys(ctx, w);
      await addPlayer(ctx, w, "Kim Ha-Seong");
      return printCard(ctx, w, {
        number: "1",
        pendingPlayerNames: [MUNCY, "Kim Ha-Seong"],
        extra: { teamOnCardIds: [w.padres] },
      });
    });
    expect(await open(t, id)).toEqual([{ printed: "Kim Ha-Seong", player: "Kim Ha-Seong" }]);
    expect((await get(t, id))!.pendingPlayerNames).toBeUndefined();
  });
});

describe("pickSourceValue: a picked two-holder name links on the same rule", () => {
  test("a name picked from the sources links to the one on the card's team", async () => {
    const t = newT();
    const { id, onPadres } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const { onPadres } = await twoMuncys(ctx, w);
      const id = await printCard(ctx, w, {
        number: "1",
        extra: {
          teamOnCardIds: [w.padres],
          sourceDisagreements: [
            {
              field: "players",
              values: [
                { value: [MUNCY], sources: ["bsc"] },
                { value: ["Max Muncy Jr"], sources: ["sportlots"] },
              ],
            },
          ],
        },
      });
      return { id, onPadres };
    });
    await t.withIdentity(ADMIN).mutation(api.tidyCards.pickSourceValue, {
      cardId: id,
      field: "players",
      value: [MUNCY],
    });
    const c = (await get(t, id))!;
    expect(c.playerIds).toEqual([onPadres]);
    expect(c.pendingPlayerNames).toBeUndefined();
  });
});

describe("settleTeamNames: the settle on read links by the card's team, and only that", () => {
  test("links the Muncy on the card's team; a lone alias match waits for the walk; a second run writes nothing", async () => {
    const t = newT();
    const { w, byTeam, lone, onPadres } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const { onPadres } = await twoMuncys(ctx, w);
      await addPlayer(ctx, w, "Kim Ha-Seong");
      const extra = { teamOnCardIds: [w.padres] };
      return {
        w,
        onPadres,
        byTeam: await printCard(ctx, w, { number: "1", pendingPlayerNames: [MUNCY], extra }),
        lone: await printCard(ctx, w, { number: "2", pendingPlayerNames: ["Kim Ha-Seong"], extra }),
      };
    });
    expect(await settle(t, w.base)).toEqual({ linked: 1 });
    expect((await get(t, byTeam))!.playerIds).toEqual([onPadres]);
    expect((await get(t, byTeam))!.pendingPlayerNames).toBeUndefined();
    // NEO-680's lone match links when the walk opens the card, with its note.
    expect((await get(t, lone))!.pendingPlayerNames).toEqual(["Kim Ha-Seong"]);
    expect((await get(t, lone))!.playerIds).toBeUndefined();

    const after = await get(t, byTeam);
    expect(await settle(t, w.base)).toEqual({ linked: 0 });
    expect(await get(t, byTeam)).toEqual(after);
  });

  test("leaves alone a card with no linked team, a card nothing waits on, and one answered since the scan", async () => {
    const t = newT();
    const { w, noTeam, plain } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      await twoMuncys(ctx, w);
      return {
        w,
        noTeam: await printCard(ctx, w, { number: "1", pendingPlayerNames: [MUNCY] }),
        plain: await printCard(ctx, w, { number: "2", extra: { teamOnCardIds: [w.padres] } }),
      };
    });
    const before = { noTeam: await get(t, noTeam), plain: await get(t, plain) };
    expect(await settle(t, w.base)).toEqual({ linked: 0 });
    expect(await get(t, noTeam)).toEqual(before.noTeam);
    expect(await get(t, plain)).toEqual(before.plain);

    // A card the scan listed that was answered before the page ran: re-read, nothing waits, nothing written.
    const out = await t.mutation(internal.tidySettleTeamNames.settleTeamNamesPage, {
      leafId: w.base,
      cardIds: [plain],
      userId: "user_card_team_admin",
    });
    expect(out).toEqual({ linked: 0 });
    expect(await get(t, plain)).toEqual(before.plain);
  });

  test("the scan lists a card holding a waiting player name beside a linked team", async () => {
    const t = newT();
    const { w, listed } = await t.run(async (ctx) => {
      const w = await seedTidyWorld(ctx);
      const listed = await printCard(ctx, w, {
        number: "1",
        pendingPlayerNames: [MUNCY],
        extra: { teamOnCardIds: [w.padres] },
      });
      await printCard(ctx, w, { number: "2", pendingPlayerNames: [MUNCY] });
      await printCard(ctx, w, { number: "3", extra: { teamOnCardIds: [w.padres] } });
      return { w, listed };
    });
    const page = await t.query(internal.tidySettleTeamNames.pagePendingTeamCards, {
      leafId: w.base,
      cursor: null,
    });
    expect(page.cardIds).toEqual([listed]);
  });
});
