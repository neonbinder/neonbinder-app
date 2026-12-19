/**
 * NEO-871 - a minor-league staff card prints a role code after the name ("Brett
 * Kennedy PC", "Jacoby Dale HC / TA", "Caitlin Haworth MP / N"). Both marketplaces
 * take the run off before the name is split into people, so BSC and SportLots
 * agree on the card's name and its people and raise no conflict.
 *
 * Runs both REAL adapter actions end to end, with only `fetch` and the
 * credentials layer stubbed, as `sportlots.teamCard.test.ts` does.
 *
 * Lives at the convex/ ROOT for the import.meta.glob reason documented at the
 * top of `convex/sportlots.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { conflictingNames, conflictingPlayers } from "../lib/cards/card-name";
import type { Doc, Id } from "./_generated/dataModel";
import { careerGapPairs } from "./lib/careerGapPairs";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { drainScheduled, cancelScheduled } from "../lib/testing/drain-scheduled";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_user_871",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_user_871",
  name: "Admin",
  role: "admin",
};

/** The credentials layer is not under test — hand each adapter a token. */
vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  const getSiteToken = internalAction({
    args: { site: v.string() },
    returns: v.any(),
    handler: async (_ctx, { site }: { site: string }) => ({
      token: `test-${site}-token`,
    }),
  });
  return {
    ...actual,
    getSiteToken,
    // NEO-605: the BSC adapter reads the token by calling this directly,
    // not through `runAction(getSiteToken)`; the same stub answers both.
    siteTokenForCurrentUser: (ctx: unknown, site: string) =>
      (getSiteToken as unknown as { _handler: (c: unknown, a: { site: string }) => unknown })._handler(ctx, { site }),
    authenticateBsc: internalAction({
      args: { userId: v.optional(v.string()), tokenRefused: v.optional(v.boolean()) },
      returns: v.any(),
      handler: async () => ({ success: true }),
    }),
    authenticateSportlots: internalAction({
      args: {},
      returns: v.any(),
      handler: async () => ({ success: true }),
    }),
  };
});

// Warm the mocked module once, before any test runs. The adapters import
// "./credentials" and convex-test's function loader imports it too, and when
// those two first imports overlap (a BSC and a SportLots side fetched together)
// vitest builds the async factory twice, and one importer can fall through to
// the REAL module, so the adapter reads a real token and the sync ends in
// "error". Vitest's own mocker says this does not work for concurrent imports.
// Awaiting it here caches the mocked module before anything can race.
await import("./credentials");

afterEach(() => {
  vi.unstubAllGlobals();
});

/** One card per case: what each marketplace prints for the same staff card. */
const CASES = [
  { cardNumber: "1", bsc: "Brett Kennedy PC", sl: "Brett Kennedy PC", name: "Brett Kennedy", players: ["Brett Kennedy"], codes: ["PC"] },
  { cardNumber: "2", bsc: "Jacoby Dale HC / TA", sl: "Jacoby Dale HC / TA", name: "Jacoby Dale", players: ["Jacoby Dale"], codes: ["HC", "TA"] },
  { cardNumber: "3", bsc: "Caitlin Haworth MP / N", sl: "Caitlin Haworth MP / N", name: "Caitlin Haworth", players: ["Caitlin Haworth"], codes: ["MP", "N"] },
  { cardNumber: "4", bsc: "Brian Pozos CO", sl: "Brian Pozos CO", name: "Brian Pozos", players: ["Brian Pozos"], codes: ["CO"] },
  {
    cardNumber: "5",
    bsc: "Jose Caceres / Brett Kennedy PC",
    sl: "Jose Caceres / Brett Kennedy PC",
    name: "Jose Caceres / Brett Kennedy",
    players: ["Jose Caceres", "Brett Kennedy"],
    codes: ["PC"],
  },
] as const;

type StubRow = {
  cardNumber: string;
  bsc: string;
  sl: string;
  /** BSC's `playerAttribute` for the row, when it has one. */
  bscAttribute?: string;
};

function stubBothMarketplaces(rows: ReadonlyArray<StubRow> = CASES): void {
  const bscRows = rows.map((row) => ({
    id: `bsc-${row.cardNumber}`,
    cardNo: row.cardNumber,
    players: row.bsc,
    setName: "topps",
    ...(row.bscAttribute ? { playerAttribute: row.bscAttribute } : {}),
  }));
  const slHtml = `<table>${rows
    .map(
      (row) =>
        `<tr><td class="smallleft">${row.cardNumber}</td><td class="smallleft">${row.sl}</td></tr>`,
    )
    .join("")}</table>`;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request) => {
      const href = String(url instanceof Request ? url.url : url);
      if (href.includes("sportlots")) {
        return new Response(slHtml, { status: 200, headers: { "Content-Type": "text/html" } });
      }
      return new Response(JSON.stringify(bscRows), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
}

type AdapterCard = {
  cardNumber: string;
  cardName: string;
  players?: string[];
  teams?: string[];
  attributes?: string[];
  chips?: string[];
  platformRef?: unknown;
};

async function fetchBoth(rows: ReadonlyArray<StubRow> = CASES): Promise<{
  bsc: Map<string, AdapterCard>;
  sl: Map<string, AdapterCard>;
}> {
  stubBothMarketplaces(rows);
  const asAdmin = convexTest(schema, modules).withIdentity(ADMIN);
  const bscResult = await asAdmin.action(api.adapters.buysportscards.fetchBscChecklist, {
    parentFilters: { sport: "Baseball", year: "2025", setName: "Topps" },
    facetFilters: { sport: ["baseball"], year: ["2025"], setName: ["topps"], variant: ["base"] },
  });
  const slResult = await asAdmin.action(api.adapters.sportlots.fetchSportLotsChecklist, {
    parentFilters: { sport: "Baseball", year: "2025", setName: "Topps" },
    platformFilters: { variantType: "12345" },
  });
  expect(bscResult.success).toBe(true);
  expect(slResult.success).toBe(true);
  const byNumber = (cards: AdapterCard[]) => new Map(cards.map((card) => [card.cardNumber, card]));
  return { bsc: byNumber(bscResult.cards), sl: byNumber(slResult.cards) };
}

describe("a staff card's role codes come off the name on both marketplaces (NEO-871)", () => {
  test("name and players agree, and no code stands as a person", async () => {
    const { bsc, sl } = await fetchBoth();
    for (const row of CASES) {
      const b = bsc.get(row.cardNumber)!;
      const s = sl.get(row.cardNumber)!;
      expect(b.players, `BSC #${row.cardNumber}`).toEqual(row.players);
      expect(s.players, `SportLots #${row.cardNumber}`).toEqual(row.players);
      expect(s.cardName, `SportLots #${row.cardNumber} name`).toBe(row.name);
      // The stored link is an identity key: it keeps the text SportLots sent.
      expect(s.platformRef, `SportLots #${row.cardNumber} ref`).toBe(row.sl);
      expect(conflictingNames(b.cardName, s.cardName), `#${row.cardNumber} name`).toBeUndefined();
      expect(conflictingPlayers(b.players, s.players), `#${row.cardNumber} players`).toBeUndefined();
    }
  });

  // NEO-915 (Jason, 2026-12-19: "we should store them all"): the codes come off the
  // name and are kept, in the card's attributes, on both marketplaces.
  test("the codes taken off the name are stored in the card's attributes on both marketplaces", async () => {
    const { bsc, sl } = await fetchBoth();
    for (const row of CASES) {
      expect(bsc.get(row.cardNumber)!.attributes, `BSC #${row.cardNumber}`).toEqual(row.codes);
      expect(sl.get(row.cardNumber)!.attributes, `SportLots #${row.cardNumber}`).toEqual(row.codes);
    }
  });
});

// ---------------------------------------------------------------------------
// NEO-915: from the fetched card to the stored one, through the real commit.
// ---------------------------------------------------------------------------

const CUBS = "Chicago Cubs";

/** What each marketplace prints for the same staff card, and what the stored card must hold. */
const STORED = [
  { cardNumber: "1", bsc: "Jacoby Dale HC / TA", sl: "Jacoby Dale HC / TA", name: "Jacoby Dale", attributes: ["HC", "TA"], manager: false },
  { cardNumber: "2", bsc: "Brian Pozos CO", sl: "Brian Pozos CO", name: "Brian Pozos", attributes: ["CO"], manager: false },
  { cardNumber: "3", bsc: "Pete Rose MGR", sl: "Pete Rose MGR", name: "Pete Rose", attributes: ["MGR"], manager: true },
  // The staff codes sit beside the row's own RC and SP, on each side's own spelling of them.
  { cardNumber: "4", bsc: "Pat Hall HC", sl: "Pat Hall RC SP HC", bscAttribute: "RC, SP", name: "Pat Hall", attributes: ["RC", "SP", "HC"], manager: false },
] as const;

async function seedLeaf(t: ReturnType<typeof convexTest>, set: string) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      sportConfig: { skuCode: "BB", league: "MLB" },
      platformData: {},
      children: [],
      lastUpdated: Date.now(),
    });
    const setNameId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: set,
      platformData: {},
      features: { manufacturer: "Topps", season: "2025" },
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    const leafId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: {},
      features: { manufacturer: "Topps", season: "2025" },
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
    await ctx.db.insert("teams", {
      location: "Chicago",
      name: "Cubs",
      nameNormalized: normalizeTeamName(CUBS),
      sportId,
      yearsActive: { from: 1876 },
      lastUpdated: Date.now(),
    });
    // The players are known to NB, so the commit links them (a new one waits for the operator).
    for (const row of STORED) {
      await ctx.db.insert("players", {
        name: row.name,
        nameNormalized: normalizePlayerName(row.name),
        sportId,
        lastUpdated: Date.now(),
      });
    }
    return { sportId, leafId };
  });
}

/** Commit a side's fetched cards as the wizard hands them on, and read the stored cards back. */
async function commitSide(
  t: ReturnType<typeof convexTest>,
  side: "bsc" | "sportlots",
  fetched: Map<string, AdapterCard>,
): Promise<Map<string, Doc<"cardChecklist">>> {
  const { sportId, leafId } = await seedLeaf(t, side === "bsc" ? "Topps BSC" : "Topps SL");
  await t.withIdentity(ADMIN).action(api.selectorOptions.commitCardChecklist, {
    selectorOptionId: leafId as Id<"selectorOptions">,
    sportId: sportId as Id<"selectorOptions">,
    cards: STORED.map((row) => {
      const card = fetched.get(row.cardNumber)!;
      return {
        cardNumber: card.cardNumber,
        cardName: card.cardName,
        teams: [CUBS],
        players: card.players ?? [],
        ...(card.attributes ? { attributes: card.attributes } : {}),
        platformData: { [side]: { ref: String(card.platformRef) } },
      };
    }),
  });
  await drainScheduled(t);
  await cancelScheduled(t);
  const stored = await t.run((ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId as Id<"selectorOptions">))
      .collect(),
  );
  return new Map(stored.map((card) => [card.cardNumber, card]));
}

describe("the codes taken off a marketplace name are stored on the created card (NEO-915)", () => {
  test.each([["bsc"], ["sportlots"]] as const)("a %s-born card holds the codes and the clean name", async (side) => {
    const { bsc, sl } = await fetchBoth(STORED);
    const t = convexTest(schema, modules);
    const cards = await commitSide(t, side, side === "bsc" ? bsc : sl);
    for (const row of STORED) {
      const card = cards.get(row.cardNumber)!;
      // Same set of tags whichever marketplace the card came from; RC / SP spelling is each side's own.
      expect([...(card.attributes ?? [])].sort(), `${side} #${row.cardNumber}`).toEqual([...row.attributes].sort());
      expect(card.playerLinks?.map((link) => link.nameOnCard), `${side} #${row.cardNumber} name`).toEqual([row.name]);
      const players = await t.run(async (ctx) => Promise.all((card.playerIds ?? []).map((id) => ctx.db.get(id))));
      expect(players.map((p) => p?.name)).toEqual([row.name]);
    }
  });

  test.each([["bsc"], ["sportlots"]] as const)(
    "a %s-born MGR card asks the manager career question, and the others the player one",
    async (side) => {
      const { bsc, sl } = await fetchBoth(STORED);
      const t = convexTest(schema, modules);
      const cards = await commitSide(t, side, side === "bsc" ? bsc : sl);
      for (const row of STORED) {
        const card = cards.get(row.cardNumber)!;
        expect(card.teamOnCardIds, `${side} #${row.cardNumber} team`).toHaveLength(1);
        expect(
          careerGapPairs([card]).map((pair) => pair.role ?? null),
          `${side} #${row.cardNumber}`,
        ).toEqual([row.manager ? "manager" : null]);
      }
    },
  );
});
