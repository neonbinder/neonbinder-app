/**
 * NEO-906 — `tidyAttention.leafAttention`: the server's counts for one leaf equal
 * what the web computed from the same rows (`LeafAttentionProbe`'s pink count and
 * `blocksParallelBuild`, `TidyRunCountProbe`'s `walkOrder(...).length`), over a
 * leaf with a guest card, a card waiting on the automatic team lookup, a card a
 * waiting name can settle, and a single-player card with a career gap.
 */
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { LEAF_ATTENTION_MAX_CARDS } from "./tidyAttention";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { insertTestCard } from "../lib/testing/card-row";
import {
  blocksParallelBuild,
  deriveCardAttention,
  isAwaitingTeamLookup,
  titleDropsOf,
} from "./features/cardAttention";
import { leafDefaultPrintRun } from "./features/cardAttentionLive";
import { careerGapPairs, careerGapsByCardFrom } from "./lib/careerGapPairs";
import { cardWaitsOnSettle } from "./lib/settleWaiting";
import { tagMapFromRows } from "./lib/attributeTags";
import { walkOrder } from "./lib/tidyWalkOrder";

// The cap counts the walk's entries, and 4,000 seeded cards would only slow the
// suite, so one test swaps in a walk of the length it needs. Everything else
// runs the real `walkOrder`: `walkLength.n` is undefined outside that test.
const walkLength = vi.hoisted(() => ({ n: undefined as number | undefined, row: undefined as unknown }));
vi.mock("./lib/tidyWalkOrder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/tidyWalkOrder")>();
  return {
    ...actual,
    walkOrder: ((...args: Parameters<typeof actual.walkOrder>) => {
      if (walkLength.n === undefined) return actual.walkOrder(...args);
      return Array.from({ length: walkLength.n }, () => ({
        row: walkLength.row,
        attention: { level: "fix", items: [] },
        ready: true,
      }));
    }) as typeof actual.walkOrder,
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_leaf_attention_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_leaf_attention_001",
  role: "admin",
};
const MEMBER = {
  subject: "member_leaf_attention_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|member_leaf_attention_001",
};

type T = ReturnType<typeof convexTest>;

async function seed(t: T) {
  return t.run(async (ctx) => {
    const now = Date.now();
    const node = (
      level: "sport" | "year" | "setName" | "variantType",
      value: string,
      parentId?: Id<"selectorOptions">,
      extra: Record<string, unknown> = {},
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        platformData: {},
        children: [],
        lastUpdated: now,
        ...(parentId ? { parentId } : {}),
        ...extra,
      } as never);
    const sportId = await node("sport", "Baseball", undefined, { sportConfig: { skuCode: "BB", league: "MLB" } });
    const yearId = await node("year", "1990", sportId);
    const setId = await node("setName", "Topps", yearId);
    const leafId = await node("variantType", "Base", setId);
    const otherLeafId = await node("variantType", "Insert", setId);
    const padres = await ctx.db.insert("teams", {
      location: "San Diego",
      name: "Padres",
      nameNormalized: normalizeTeamName("San Diego Padres"),
      sportId,
      lastUpdated: now,
    });
    const player = (name: string, teamYears?: Array<{ teamId: Id<"teams">; fromYear?: number; toYear?: number }>) =>
      ctx.db.insert("players", {
        name,
        nameNormalized: normalizePlayerName(name),
        sportId,
        ...(teamYears ? { teamYears } : {}),
        lastUpdated: now,
      });
    const covered = await player("Tony Gwynn", [{ teamId: padres, fromYear: 1982, toYear: 2001 }]);
    const noCareer = await player("Nobody Career");
    const lookup = await player("Waiting Lookup", [{ teamId: padres, fromYear: 1980 }]);
    const card = (
      selectorOptionId: Id<"selectorOptions">,
      cardNumber: string,
      extra: Record<string, unknown> = {},
    ) =>
      insertTestCard(ctx, {
        selectorOptionId,
        cardNumber,
        cardName: `Card ${cardNumber}`,
        platformData: {},
        sortOrder: 0,
        lastUpdated: now,
        ...extra,
      } as never);
    const cards = {
      // Nothing linked: pink.
      pink: await card(leafId, "1"),
      // Linked player, no team, still on the BSC lane: waiting, not pink.
      waiting: await card(leafId, "2", {
        playerIds: [lookup],
        platformData: { bsc: { ref: "bsc-2", src: "b0" } },
      }),
      // One player, a team no stint covers in 1990: blue only with the live gap read.
      gap: await card(leafId, "3", { playerIds: [noCareer], teamOnCardIds: [padres] }),
      // One player, a team the career covers.
      clean: await card(leafId, "4", { playerIds: [covered], teamOnCardIds: [padres] }),
      // A team name waiting beside a linked player: the server can settle it.
      settle: await card(leafId, "5", { playerIds: [covered], pendingTeamNames: ["SD Padres"] }),
    };
    // A guest: its home is the other leaf (no player linked: pink), cross-listed into `leafId`.
    const guest = await card(otherLeafId, "10");
    await ctx.db.insert("cardCrossListings", {
      cardChecklistId: guest,
      selectorOptionId: leafId,
      lastUpdated: now,
    });
    return { leafId, otherLeafId, cards: { ...cards, guest } };
  });
}

/** What the web computed before NEO-906, from the rows the Set Builder reads. */
async function clientFormulas(t: T, leafId: Id<"selectorOptions">) {
  const asAdmin = t.withIdentity(ADMIN);
  const rows = await asAdmin.query(api.selectorOptions.getCardChecklist, { selectorOptionId: leafId });
  const pairs = careerGapPairs(rows);
  const held = pairs.length > 0 ? await asAdmin.query(api.careerCoverage.careerGaps, { pairs }) : [];
  const gaps = careerGapsByCardFrom(rows, held);
  const leaf = await asAdmin.query(api.selectorOptions.getSelectorOptionById, { id: leafId });
  const knownTags = tagMapFromRows(await asAdmin.query(api.attributeTags.list, {}));
  const drops = leaf ? titleDropsOf(leaf.metadata) : undefined;
  return {
    rows,
    probe: {
      total: rows.length,
      pink: rows.filter((c) => deriveCardAttention(c).level === "fix").length,
      blocking: rows.some((c) => blocksParallelBuild(c)),
    },
    walkLive: walkOrder(rows, gaps, undefined, {
      leafId: leafId as string,
      printRun: leafDefaultPrintRun(leaf?.features),
      titleDrops: drops,
      knownTags,
    }),
    walkRowsOnly: walkOrder(rows).length,
    awaiting: rows.filter((c) => isAwaitingTeamLookup(c)).length,
    settle: rows.filter(cardWaitsOnSettle).length,
    gaps,
  };
}

describe("tidyAttention.leafAttention", () => {
  test("without live reads, the counts are the Set Up row's probe formulas", async () => {
    const t = convexTest(schema, modules);
    const { leafId, cards } = await seed(t);
    const client = await clientFormulas(t, leafId);
    const out = await t.withIdentity(ADMIN).query(api.tidyAttention.leafAttention, { leafId });

    // Home cards, then the guest the leaf lists.
    expect(client.rows.map((r) => r._id)).toContain(cards.guest);
    expect(out.total).toBe(client.probe.total);
    expect(out.total).toBe(6);
    expect(out.fix).toBe(client.probe.pink);
    expect(out.fix).toBeGreaterThanOrEqual(2); // the bare card and the guest
    expect(out.blocking).toBe(client.probe.blocking);
    expect(out.blocking).toBe(true);
    expect(out.walk).toBe(client.walkRowsOnly);
    expect(out.awaitingTeamLookup).toBe(client.awaiting);
    expect(out.awaitingTeamLookup).toBe(1);
    expect(out.settleWaiting).toBe(client.settle);
    expect(out.settleWaiting).toBe(1);
    expect(out.cards).toBeUndefined();
  });

  test("a card waiting on the team lookup is not pink, but is counted and holds the parallels", async () => {
    const t = convexTest(schema, modules);
    const { leafId, cards } = await seed(t);
    const out = await t
      .withIdentity(ADMIN)
      .query(api.tidyAttention.leafAttention, { leafId, cards: true });
    const waiting = out.cards?.find((c) => c.cardId === cards.waiting);
    // Not pink; it sorts after the cards whose lookups finished, if it is in the walk at all.
    expect(waiting?.level).not.toBe("fix");
    expect(out.awaitingTeamLookup).toBe(1);
    const pinkIds = out.cards?.filter((c) => c.level === "fix").map((c) => c.cardId);
    expect(pinkIds).toContain(cards.pink);
    expect(pinkIds).toContain(cards.guest);
  });

  test("with live reads, walk is walkOrder over the live gaps, and a career gap makes its card blue", async () => {
    const t = convexTest(schema, modules);
    const { leafId, cards } = await seed(t);
    const client = await clientFormulas(t, leafId);
    const asAdmin = t.withIdentity(ADMIN);
    const rowsOnly = await asAdmin.query(api.tidyAttention.leafAttention, { leafId });
    const out = await asAdmin.query(api.tidyAttention.leafAttention, { leafId, live: true, cards: true });

    expect(client.gaps.has(cards.gap as string)).toBe(true);
    expect(client.gaps.has(cards.clean as string)).toBe(false);
    expect(out.walk).toBe(client.walkLive.length);
    expect(out.walk).toBe(rowsOnly.walk + 1);
    expect(out.fix + out.check).toBe(out.walk);
    expect(out.fix).toBe(client.walkLive.filter((e) => e.attention.level === "fix").length);
    // The pink count the Set Up row shows does not read live data, and is unchanged by it.
    expect(rowsOnly.fix).toBe(client.probe.pink);
    expect(out.blocking).toBe(client.probe.blocking);
    // The projection is the walk, in walk order.
    expect(out.cards?.map((c) => c.cardId)).toEqual(client.walkLive.map((e) => e.row._id));
    const gap = out.cards?.find((c) => c.cardId === cards.gap);
    expect(gap?.level).toBe("check");
    expect(gap?.kinds).toContain("careerGap");
    expect(gap?.ready).toBe(true);
    expect(out.cards?.find((c) => c.cardId === cards.waiting)?.ready ?? false).toBe(false);
  });

  test("a guest card is read like a home card (and a leaf with no cards counts none)", async () => {
    const t = convexTest(schema, modules);
    const { leafId, otherLeafId } = await seed(t);
    const asAdmin = t.withIdentity(ADMIN);
    const guestHost = await asAdmin.query(api.tidyAttention.leafAttention, { leafId });
    const home = await asAdmin.query(api.tidyAttention.leafAttention, { leafId: otherLeafId });
    expect(home.total).toBe(1);
    expect(home.fix).toBe(1);
    expect(guestHost.total).toBe(6);
    const empty = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Empty",
        platformData: {},
        children: [],
        lastUpdated: Date.now(),
      } as never),
    );
    expect(await asAdmin.query(api.tidyAttention.leafAttention, { leafId: empty, live: true })).toEqual({
      total: 0,
      fix: 0,
      check: 0,
      walk: 0,
      blocking: false,
      awaitingTeamLookup: 0,
      settleWaiting: 0,
      namesAwaitingLookup: 0,
    });
  });

  test("settleWaiting also counts a player name waiting beside a linked team, and not one without", async () => {
    const t = convexTest(schema, modules);
    const { leafId } = await seed(t);
    const asAdmin = t.withIdentity(ADMIN);
    const before = await asAdmin.query(api.tidyAttention.leafAttention, { leafId });
    await t.run(async (ctx) => {
      const team = (await ctx.db.query("teams").first())!._id;
      for (const [cardNumber, teamOnCardIds] of [["20", [team]], ["21", []]] as const) {
        await insertTestCard(ctx, {
          selectorOptionId: leafId,
          cardNumber,
          cardName: `Card ${cardNumber}`,
          platformData: {},
          sortOrder: 0,
          lastUpdated: Date.now(),
          pendingPlayerNames: ["Max Muncy"],
          teamOnCardIds: [...teamOnCardIds],
        });
      }
    });
    const after = await asAdmin.query(api.tidyAttention.leafAttention, { leafId });
    expect(after.settleWaiting).toBe(before.settleWaiting + 1);
    expect(after.total).toBe(before.total + 2);
  });

  test("refuses a caller who is not an admin", async () => {
    const t = convexTest(schema, modules);
    const { leafId } = await seed(t);
    await expect(t.query(api.tidyAttention.leafAttention, { leafId })).rejects.toThrow();
    await expect(
      t.withIdentity(MEMBER).query(api.tidyAttention.leafAttention, { leafId }),
    ).rejects.toThrow(/admin/i);
  });

  describe("the card list cap", () => {
    async function withWalkOf(n: number, run: () => Promise<void>) {
      walkLength.n = n;
      try {
        await run();
      } finally {
        walkLength.n = undefined;
      }
    }
    const ask = (t: T, leafId: Id<"selectorOptions">, args: { cards?: boolean }) =>
      t.withIdentity(ADMIN).query(api.tidyAttention.leafAttention, { leafId, ...args });

    test("the cap is 4,000", () => {
      expect(LEAF_ATTENTION_MAX_CARDS).toBe(4000);
    });

    test("a card list over the cap is refused with the limit in the message", async () => {
      const t = convexTest(schema, modules);
      const { leafId, cards } = await seed(t);
      walkLength.row = { _id: cards.pink };
      await withWalkOf(4001, async () => {
        await expect(ask(t, leafId, { cards: true })).rejects.toThrow(
          "leafAttention: 4001 cards need attention, over the 4000-card limit",
        );
      });
    });

    test("a count-only call on the same over-cap leaf still answers", async () => {
      const t = convexTest(schema, modules);
      const { leafId, cards } = await seed(t);
      walkLength.row = { _id: cards.pink };
      await withWalkOf(4001, async () => {
        const out = await ask(t, leafId, {});
        expect(out.walk).toBe(4001);
        expect(out.total).toBe(6);
        expect(out.cards).toBeUndefined();
      });
    });

    test("a card list at exactly the cap is answered in full", async () => {
      const t = convexTest(schema, modules);
      const { leafId, cards } = await seed(t);
      walkLength.row = { _id: cards.pink };
      await withWalkOf(4000, async () => {
        const out = await ask(t, leafId, { cards: true });
        expect(out.walk).toBe(4000);
        expect(out.cards).toHaveLength(4000);
      });
    });
  });
});
