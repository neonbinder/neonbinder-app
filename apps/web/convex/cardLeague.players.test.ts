/**
 * NEO-792 — a card with no team takes the league its players share.
 *
 * Covers the pure rule, insert, the player-set seam (`syncCardPlayerLinks`),
 * the set cascade, `recomputePlayerCards`, and the card panel's blank reason
 * for a teamless sport. Team sports stay as they were: players without a league
 * change nothing.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { deriveCardLeagueId, settledCardLeagueId, newCardLeagueCache } from "./cardLeague";
import { syncCardPlayerLinks } from "./cardPlayerLinks";
import { newNameWriteCache, writeNameChange } from "./tidyCardWrites";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_admin", role: "admin" };
const NOW = 1_700_000_000_000;
type T = ReturnType<typeof convexTest>;
type SelId = Id<"selectorOptions">;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("deriveCardLeagueId — the player rule (no team)", () => {
  test("players share exactly one league → that league, over the set's", () => {
    expect(
      deriveCardLeagueId({ teamLeagueIds: [], setLeagueIds: ["x"], playerLeagueIds: ["atp", "atp"] }),
    ).toBe("atp");
  });
  test("players in two leagues → none, never the set's", () => {
    expect(
      deriveCardLeagueId({ teamLeagueIds: [], setLeagueIds: ["x"], playerLeagueIds: ["atp", "wta"] }),
    ).toBeUndefined();
  });
  test("no player carries a league → today's set rule", () => {
    expect(deriveCardLeagueId({ teamLeagueIds: [], setLeagueIds: ["x"], playerLeagueIds: [] })).toBe("x");
    expect(deriveCardLeagueId({ teamLeagueIds: [], setLeagueIds: ["x"] })).toBe("x");
    expect(deriveCardLeagueId({ teamLeagueIds: [], setLeagueIds: [], playerLeagueIds: [] })).toBeUndefined();
  });
  test("a card with teams never asks its players", () => {
    expect(
      deriveCardLeagueId({ teamLeagueIds: ["mlb"], setLeagueIds: [], playerLeagueIds: ["atp"] }),
    ).toBe("mlb");
    expect(
      deriveCardLeagueId({ teamLeagueIds: [null], setLeagueIds: [], playerLeagueIds: ["atp"] }),
    ).toBeUndefined();
  });
});

async function seed(t: T) {
  return t.run(async (ctx) => {
    const row = (
      level: "sport" | "year" | "manufacturer" | "setName" | "variantType",
      value: string,
      parentId?: SelId,
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const tennis = await row("sport", "Tennis");
    await ctx.db.patch(tennis, { teamlessSport: { setAt: NOW, setByUserId: "user_admin" } });
    const baseball = await row("sport", "Baseball");
    const buildSet = async (sport: SelId) => {
      const year = await row("year", "2024", sport);
      const brand = await row("manufacturer", "Topps", year);
      const set = await row("setName", "Chrome", brand);
      const base = await row("variantType", "Base", set);
      await ctx.db.patch(set, { children: [base] });
      return { set, base };
    };
    const tennisSet = await buildSet(tennis);
    const baseballSet = await buildSet(baseball);
    const league = (name: string, sportId: SelId) =>
      ctx.db.insert("leagues", {
        level: "major",
        name,
        nameNormalized: name.toLowerCase(),
        sportId,
        lastUpdated: NOW,
      });
    const atp = await league("ATP", tennis);
    const wta = await league("WTA", tennis);
    const itf = await league("ITF", tennis);
    const mlb = await league("Major League Baseball", baseball);
    const player = (name: string, sportId: SelId, leagueId?: Id<"leagues">) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: name.toLowerCase(),
        sportId,
        ...(leagueId ? { leagueId } : {}),
        lastUpdated: NOW,
      });
    const federer = await player("Roger Federer", tennis, atp);
    const nadal = await player("Rafael Nadal", tennis, atp);
    const graf = await player("Steffi Graf", tennis, wta);
    const unknown = await player("Some Qualifier", tennis);
    const slugger = await player("Big Slugger", baseball);
    return {
      tennis, baseball, tennisSet: tennisSet.set, tennisBase: tennisSet.base,
      baseballSet: baseballSet.set, baseballBase: baseballSet.base,
      atp, wta, itf, mlb, federer, nadal, graf, unknown, slugger,
    };
  });
}

const leagueOf = (t: T, id: Id<"cardChecklist">) =>
  t.run(async (ctx) => (await ctx.db.get(id))?.leagueId ?? null);

async function addCard(t: T, selectorOptionId: SelId, playerIds: Array<Id<"players">>) {
  return t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
    selectorOptionId,
    cardNumber: String(Math.random()).slice(2, 8),
    cardName: "Card",
    playerIds,
  });
}

describe("a card is born with its players' league", () => {
  test("one shared league, two leagues, none", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    expect(await leagueOf(t, await addCard(t, s.tennisBase, [s.federer]))).toBe(s.atp);
    expect(await leagueOf(t, await addCard(t, s.tennisBase, [s.federer, s.nadal]))).toBe(s.atp);
    expect(await leagueOf(t, await addCard(t, s.tennisBase, [s.federer, s.graf]))).toBeNull();
    // One league-less player beside a carrier does not hold the league back.
    expect(await leagueOf(t, await addCard(t, s.tennisBase, [s.federer, s.unknown]))).toBe(s.atp);
    // No player carries one: today's set rule (a one-league set).
    await t.run((ctx) => ctx.db.patch(s.tennisSet, { leagueIds: [s.itf] }));
    expect(await leagueOf(t, await addCard(t, s.tennisBase, [s.unknown]))).toBe(s.itf);
  });
});

describe("the player set changes (syncCardPlayerLinks)", () => {
  test("a teamless card follows its players; a card whose players carry no league keeps an admin's pick", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const admin = t.withIdentity(ADMIN);
    const card = await addCard(t, s.tennisBase, [s.unknown]);
    expect(await leagueOf(t, card)).toBeNull();
    await admin.mutation(api.selectorOptions.updateCard, { id: card, leagueId: s.itf });

    // A swap between two league-less players: the pick survives.
    const other = await t.run((ctx) =>
      ctx.db.insert("players", { name: "Another Qualifier", nameNormalized: "another qualifier", sportId: s.tennis, lastUpdated: NOW }),
    );
    await t.run(async (ctx) => {
      await ctx.db.patch(card, { playerIds: [other] });
      await syncCardPlayerLinks(ctx, card, [other], s.tennis);
    });
    expect(await leagueOf(t, card)).toBe(s.itf);

    // A player with a league joins: the card takes it.
    await t.run(async (ctx) => {
      await ctx.db.patch(card, { playerIds: [other, s.graf] });
      await syncCardPlayerLinks(ctx, card, [other, s.graf], s.tennis);
    });
    expect(await leagueOf(t, card)).toBe(s.wta);

    // Players in two leagues: blank.
    await t.run(async (ctx) => {
      await ctx.db.patch(card, { playerIds: [s.graf, s.federer] });
      await syncCardPlayerLinks(ctx, card, [s.graf, s.federer], s.tennis);
    });
    expect(await leagueOf(t, card)).toBeNull();

    // The carrier leaves: back to the set rule (no league on the set).
    await t.run(async (ctx) => {
      await ctx.db.patch(card, { playerIds: [other] });
      await syncCardPlayerLinks(ctx, card, [other], s.tennis);
    });
    expect(await leagueOf(t, card)).toBeNull();
  });

  test("a card with a team is never touched", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const team = await t.run((ctx) =>
      ctx.db.insert("teams", { name: "Nine", nameNormalized: "nine", sportId: s.baseball, leagueId: s.mlb, lastUpdated: NOW }),
    );
    const card = await t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
      selectorOptionId: s.baseballBase,
      cardNumber: "1",
      cardName: "C",
      teamOnCardIds: [team],
    });
    expect(await leagueOf(t, card)).toBe(s.mlb);
    await t.run(async (ctx) => {
      await ctx.db.patch(card, { playerIds: [s.federer] });
      await syncCardPlayerLinks(ctx, card, [s.federer], s.baseball);
    });
    expect(await leagueOf(t, card)).toBe(s.mlb);
  });
});

describe("settle parity: players without a league change nothing", () => {
  test("settledCardLeagueId answers the set rule; syncCardPlayerLinks patches nothing", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run((ctx) => ctx.db.patch(s.baseballSet, { leagueIds: [s.mlb] }));
    const card = await addCard(t, s.baseballBase, [s.slugger]);
    expect(await leagueOf(t, card)).toBe(s.mlb);
    await t.run(async (ctx) => {
      const doc = (await ctx.db.get(card))!;
      expect(await settledCardLeagueId(ctx, doc, [], newCardLeagueCache())).toBe(s.mlb);
    });
    // An admin's different pick survives a player change among league-less players.
    await t.run((ctx) => ctx.db.patch(card, { leagueId: undefined }));
    await t.run(async (ctx) => {
      await syncCardPlayerLinks(ctx, card, [], s.baseball);
    });
    expect(await leagueOf(t, card)).toBeNull();
  });
});

describe("the set cascade keeps a player-derived league", () => {
  test("a teamless card whose players carry a league is not moved to the set's", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const admin = t.withIdentity(ADMIN);
    const derived = await addCard(t, s.tennisBase, [s.federer]);
    const plain = await addCard(t, s.tennisBase, [s.unknown]);
    // A card left blank whose player carries a league (cleared by hand): the
    // cascade lets the player decide, not the set.
    const cleared = await addCard(t, s.tennisBase, [s.graf]);
    await t.run((ctx) => ctx.db.patch(cleared, { leagueId: undefined }));
    expect(await leagueOf(t, derived)).toBe(s.atp);
    expect(await leagueOf(t, plain)).toBeNull();

    await admin.mutation(api.selectorOptions.setSelectorOptionLeagues, {
      selectorOptionId: s.tennisSet,
      leagueIds: [s.itf],
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await leagueOf(t, derived)).toBe(s.atp);
    expect(await leagueOf(t, plain)).toBe(s.itf);
    expect(await leagueOf(t, cleared)).toBe(s.wta);
  });
});

describe("the set cascade spends its card budget on player reads too", () => {
  test("a teamless set larger than one page is walked in several runs, every card still settled", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    // 120 cards x 3 players none of which has been read yet: a page costs the
    // card plus its players, so one run cannot reach every card.
    const players = await t.run(async (ctx) => {
      const ids: Array<Id<"players">> = [];
      for (let i = 0; i < 360; i++) {
        ids.push(
          await ctx.db.insert("players", {
            name: `Qualifier ${i}`,
            nameNormalized: `qualifier ${i}`,
            sportId: s.tennis,
            leagueId: s.atp,
            lastUpdated: NOW,
          }),
        );
      }
      return ids;
    });
    const cards: Array<Id<"cardChecklist">> = [];
    for (let i = 0; i < 120; i++) {
      cards.push(await addCard(t, s.tennisBase, players.slice(i * 3, i * 3 + 3)));
    }
    await t.run(async (ctx) => {
      for (const id of cards) await ctx.db.patch(id, { leagueId: undefined });
    });
    const settled = async () => {
      let n = 0;
      for (const id of cards) if ((await leagueOf(t, id)) === s.atp) n++;
      return n;
    };

    await t.mutation(internal.cardLeague.cascadeSetLeagues, { rootId: s.tennisSet, nextLeagueId: s.itf });
    const afterOneRun = await settled();
    expect(afterOneRun).toBeGreaterThan(0);
    expect(afterOneRun).toBeLessThan(cards.length);

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await settled()).toBe(cards.length);
  });
});

describe("recomputePlayerCards", () => {
  test("a card follows when it has no team and its league is absent or the player's previous one; an admin's other pick stays", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const admin = t.withIdentity(ADMIN);
    const player = s.unknown;
    const absent = await addCard(t, s.tennisBase, [player]);
    const previous = await addCard(t, s.tennisBase, [player]);
    const picked = await addCard(t, s.tennisBase, [player]);
    await t.run((ctx) => ctx.db.patch(previous, { leagueId: s.atp }));
    await admin.mutation(api.selectorOptions.updateCard, { id: picked, leagueId: s.itf });

    await t.run((ctx) => ctx.db.patch(player, { leagueId: s.wta }));
    await t.mutation(internal.cardLeague.recomputePlayerCards, {
      playerId: player,
      previousLeagueId: s.atp,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await leagueOf(t, absent)).toBe(s.wta);
    expect(await leagueOf(t, previous)).toBe(s.wta);
    expect(await leagueOf(t, picked)).toBe(s.itf);
  });

  // Two league-less players on one teamless card, plus the helper that gives a
  // player a league and runs the recompute the way the loader's schedule does.
  async function twoPlayerCard() {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const [a, b] = await t.run(async (ctx) => {
      const mk = (name: string) =>
        ctx.db.insert("players", {
          name,
          nameNormalized: name.toLowerCase(),
          sportId: s.tennis,
          lastUpdated: NOW,
        });
      return [await mk("Pair One"), await mk("Pair Two")] as const;
    });
    const card = await addCard(t, s.tennisBase, [a, b]);
    const gain = async (playerId: Id<"players">, leagueId: Id<"leagues">) => {
      const previousLeagueId = await t.run(async (ctx) => {
        const previous = (await ctx.db.get(playerId))?.leagueId;
        await ctx.db.patch(playerId, { leagueId });
        return previous;
      });
      await t.mutation(internal.cardLeague.recomputePlayerCards, {
        playerId,
        ...(previousLeagueId ? { previousLeagueId } : {}),
      });
    };
    return { t, s, a, b, card, gain };
  }

  test("two players gaining ATP then WTA in sequence leave the card blank", async () => {
    const { t, s, a, b, card, gain } = await twoPlayerCard();
    await gain(a, s.atp);
    expect(await leagueOf(t, card)).toBe(s.atp);
    await gain(b, s.wta);
    expect(await leagueOf(t, card)).toBeNull();
  });

  test("the same pair in the reverse order (WTA then ATP) leaves the card blank", async () => {
    const { t, s, a, b, card, gain } = await twoPlayerCard();
    await gain(b, s.wta);
    expect(await leagueOf(t, card)).toBe(s.wta);
    await gain(a, s.atp);
    expect(await leagueOf(t, card)).toBeNull();
  });

  test("a single player gaining ATP gives the card ATP", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const card = await addCard(t, s.tennisBase, [s.unknown]);
    expect(await leagueOf(t, card)).toBeNull();
    await t.run((ctx) => ctx.db.patch(s.unknown, { leagueId: s.atp }));
    await t.mutation(internal.cardLeague.recomputePlayerCards, { playerId: s.unknown });
    expect(await leagueOf(t, card)).toBe(s.atp);
  });

  test("an admin's pick of a league no player carries (ITF) survives a player league change", async () => {
    const { t, s, a, card, gain } = await twoPlayerCard();
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, { id: card, leagueId: s.itf });
    await gain(a, s.atp);
    expect(await leagueOf(t, card)).toBe(s.itf);
    // A later change to the other player leaves it too: ITF is still carried by nobody.
    await t.run((ctx) => ctx.db.patch(a, { leagueId: s.wta }));
    await t.mutation(internal.cardLeague.recomputePlayerCards, { playerId: a, previousLeagueId: s.atp });
    expect(await leagueOf(t, card)).toBe(s.itf);
  });

  test("an admin's pick of a league one of the players carries is re-derived: with a second league among them the card goes blank", async () => {
    const { t, s, a, b, card, gain } = await twoPlayerCard();
    await gain(a, s.atp);
    // The admin picks ATP (a carries it). b then gains WTA: ATP is a league a
    // player on the card carries, so the card follows, and the full rule over
    // both players (ATP + WTA) leaves it blank. The pick does not survive.
    await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, { id: card, leagueId: s.atp });
    await gain(b, s.wta);
    expect(await leagueOf(t, card)).toBeNull();
  });

  test("a card with a team is left alone, and a player on no card schedules nothing", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const team = await t.run((ctx) =>
      ctx.db.insert("teams", { name: "Nine", nameNormalized: "nine", sportId: s.baseball, lastUpdated: NOW }),
    );
    const card = await t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
      selectorOptionId: s.baseballBase,
      cardNumber: "1",
      cardName: "C",
      teamOnCardIds: [team],
      playerIds: [s.slugger],
    });
    expect(await leagueOf(t, card)).toBeNull();
    await t.run(async (ctx) => {
      await syncCardPlayerLinks(ctx, card, [s.slugger], s.baseball);
      await ctx.db.patch(s.slugger, { leagueId: s.mlb });
    });
    await t.mutation(internal.cardLeague.recomputePlayerCards, { playerId: s.slugger });
    expect(await leagueOf(t, card)).toBeNull();

    await t.run(async (ctx) => {
      const { schedulePlayerLeagueRecompute } = await import("./cardLeague");
      await schedulePlayerLeagueRecompute(ctx, s.federer, undefined);
    });
    const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.filter((f) => f.name.includes("recomputePlayerCards"))).toEqual([]);
  });

  test("schedulePlayerLeagueRecompute schedules once a card carries the player", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await addCard(t, s.tennisBase, [s.federer]);
    await t.run(async (ctx) => {
      const { schedulePlayerLeagueRecompute } = await import("./cardLeague");
      await schedulePlayerLeagueRecompute(ctx, s.federer, s.atp);
    });
    const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.filter((f) => f.name.includes("recomputePlayerCards"))).toHaveLength(1);
  });
});

describe("cardLeagueOptions.blankReason", () => {
  test("null for a card in a teamless sport, still noTeam in a team sport", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const admin = t.withIdentity(ADMIN);
    const tennisCard = await addCard(t, s.tennisBase, [s.unknown]);
    const baseballCard = await addCard(t, s.baseballBase, [s.slugger]);
    expect((await admin.query(api.cardLeague.cardLeagueOptions, { cardId: tennisCard })).blankReason).toBeNull();
    expect((await admin.query(api.cardLeague.cardLeagueOptions, { cardId: baseballCard })).blankReason).toBe("noTeam");
  });
});

describe("a tidy write settles the league from the card's NEW players", () => {
  test("a tidy that changes the players and clears the team leaves the card with the new players' league", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const team = await t.run((ctx) =>
      ctx.db.insert("teams", { name: "Wizards", nameNormalized: "wizards", sportId: s.tennis, leagueId: s.wta, lastUpdated: NOW }),
    );
    const card = await t.withIdentity(ADMIN).mutation(api.selectorOptions.addCustomCard, {
      selectorOptionId: s.tennisBase,
      cardNumber: "7",
      cardName: "C",
      playerIds: [s.unknown],
      teamOnCardIds: [team],
    });
    expect(await leagueOf(t, card)).toBe(s.wta);

    await t.run(async (ctx) => {
      const row = (await ctx.db.get(card))!;
      await writeNameChange(
        ctx,
        row,
        {
          playerIds: [s.federer],
          playerLinks: [{ playerId: s.federer, nameOnCard: "Roger Federer" }],
          pendingPlayerNames: [],
          teamOnCardIds: [],
          pendingTeamNames: [],
        },
        newNameWriteCache(ctx),
        "user_admin",
      );
    });

    expect(await leagueOf(t, card)).toBe(s.atp);
  });
});

describe("a repair is not a player change", () => {
  test("the player-links backfill on a teamless card keeps the admin's league pick", async () => {
    vi.stubEnv("ALLOW_CARD_PLAYER_LINKS_BACKFILL", "true");
    try {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      const card = await addCard(t, s.tennisBase, [s.federer]);
      await t.withIdentity(ADMIN).mutation(api.selectorOptions.updateCard, { id: card, leagueId: s.itf });
      // The card's own players are right; the index rows are what went missing.
      await t.run(async (ctx) => {
        const rows = await ctx.db
          .query("cardPlayerLinks")
          .withIndex("by_card", (q) => q.eq("cardChecklistId", card))
          .collect();
        for (const row of rows) await ctx.db.delete(row._id);
      });
      expect(await leagueOf(t, card)).toBe(s.itf);

      const out = await t.mutation(internal.cardPlayerLinks.backfillCardPlayerLinksPage, {
        cursor: null,
        apply: true,
      });
      expect(out.rowsInserted).toBe(1);
      expect(await leagueOf(t, card)).toBe(s.itf);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
