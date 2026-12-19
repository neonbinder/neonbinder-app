/**
 * NEO-335 — `resolveChecklistEntities` hands the wizard a `titleContext`: the
 * set facts a new card's title reads, and the canonical name behind every
 * printed player/team spelling the resolve gate resolved.
 *
 * The facts must be the ones the commit prelude titles the insert from, and
 * the names must be the gate's own answers — a name the gate sent to the
 * wizard is not in the context, so the step never titles a card with a name
 * the card will not carry.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { MAX_CHECKLIST_TEAM_TEXTS } from "./checklistCandidates";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { normalizeTeamName } from "./teams";
import { normalizePlayerName } from "./players";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { buildTitleContext, emptyResolvedNames } from "./listingTitleContext";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN_IDENTITY = {
  subject: "admin_title_context_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_title_context_001",
  name: "Admin User",
  role: "admin",
};

type T = ReturnType<typeof convexTest>;

/** sport › year › manufacturer › setName › variantType, with a set-level team. */
async function seedTree(
  t: T,
  opts: { brandUnknown?: boolean; withSetTeam?: boolean } = {},
) {
  return t.run(async (ctx) => {
    const now = Date.now();
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: now,
    });
    const yearId = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: "1988",
      platformData: {},
      parentId: sportId,
      children: [],
      lastUpdated: now,
    });
    const manufacturerId = await ctx.db.insert("selectorOptions", {
      level: "manufacturer",
      value: opts.brandUnknown ? "All Brands" : "Topps",
      platformData: {},
      ...(opts.brandUnknown ? { metadata: { isBrandUnknown: true } } : {}),
      parentId: yearId,
      children: [],
      lastUpdated: now,
    });
    const setNameId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Topps Traded",
      platformData: {},
      parentId: manufacturerId,
      children: [],
      lastUpdated: now,
    });
    const athleticsId = await ctx.db.insert("teams", {
      location: "Oakland",
      name: "Athletics",
      nameNormalized: normalizeTeamName("Oakland Athletics"),
      sportId,
      lastUpdated: now,
    });
    const leafId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: {},
      features: { manufacturer: "Topps", season: "1988" },
      ...(opts.withSetTeam ? { teamIds: [athleticsId] } : {}),
      parentId: setNameId,
      children: [],
      lastUpdated: now,
    });
    await ctx.db.patch(setNameId, { children: [leafId] });
    await ctx.db.patch(manufacturerId, { children: [setNameId] });
    await ctx.db.patch(yearId, { children: [manufacturerId] });
    await ctx.db.patch(sportId, { children: [yearId] });
    await ctx.db.insert("players", {
      name: "José Canseco",
      nameNormalized: normalizePlayerName("José Canseco"),
      sportId,
      lastUpdated: now,
    });
    return { sportId, leafId, athleticsId };
  });
}

function previewCard(opts: { players?: string[]; teams?: string[]; team?: string }) {
  return {
    cardNumber: "1T",
    cardName: "Card",
    players: opts.players ?? [],
    teams: opts.teams,
    team: opts.team,
    platformData: {},
  };
}

describe("resolveChecklistEntities — titleContext (NEO-335)", () => {
  test("the set facts are the ones the commit prelude titles an insert from", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t, { withSetTeam: true });

    const result = await t.withIdentity(ADMIN_IDENTITY).action(
      api.selectorOptions.resolveChecklistEntities,
      { selectorOptionId: leafId, sportId, cards: [previewCard({})] },
    );

    expect(result.titleContext).toMatchObject({
      sportValue: "Baseball",
      setNameValue: "Topps Traded",
      manufacturerBrandUnknown: false,
      inheritedFeatures: { manufacturer: "Topps", season: "1988" },
      setTeamNames: ["Oakland Athletics"],
    });
  });

  test("an unidentified brand is reported as a ROLE, never by its name", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t, { brandUnknown: true });
    const result = await t.withIdentity(ADMIN_IDENTITY).action(
      api.selectorOptions.resolveChecklistEntities,
      { selectorOptionId: leafId, sportId, cards: [previewCard({})] },
    );
    expect(result.titleContext?.manufacturerBrandUnknown).toBe(true);
    expect(result.titleContext?.setTeamNames).toEqual([]);
  });

  test("a printed spelling that resolved maps to the CANONICAL name, verbatim key", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);

    const result = await t.withIdentity(ADMIN_IDENTITY).action(
      api.selectorOptions.resolveChecklistEntities,
      {
        selectorOptionId: leafId,
        sportId,
        cards: [
          previewCard({ players: ["Jose Canseco"], teams: ["Oakland Athletics"] }),
          // The legacy singular `team` is read when `teams` is empty, as the
          // commit reads it.
          previewCard({ players: [" jose canseco "], team: "oakland athletics" }),
        ],
      },
    );

    expect(result.unknownPlayers).toEqual([]);
    expect(result.unknownTeams).toEqual([]);
    expect(result.batchId).toBeUndefined();
    expect(result.titleContext?.players).toEqual([
      { printed: "Jose Canseco", name: "José Canseco" },
      { printed: "jose canseco", name: "José Canseco" },
    ]);
    expect(result.titleContext?.teams).toEqual([
      { printed: "Oakland Athletics", name: "Oakland Athletics" },
      { printed: "oakland athletics", name: "Oakland Athletics" },
    ]);
  });

  test("a name the gate sends to the wizard is NOT in the context", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);

    const result = await t.withIdentity(ADMIN_IDENTITY).action(
      api.selectorOptions.resolveChecklistEntities,
      {
        selectorOptionId: leafId,
        sportId,
        cards: [previewCard({ players: ["Nobody Known"], teams: ["Gotham Knights"] })],
      },
    );
    expect(result.unknownPlayers).toEqual(["Nobody Known"]);
    expect(result.unknownTeams).toEqual(["Gotham Knights"]);
    expect(result.titleContext?.players).toEqual([]);
    expect(result.titleContext?.teams).toEqual([]);
    // The batch schedules its background lookups; none may run at teardown.
    await cancelScheduled(t);
  });
});

describe("listingTitleContext internals", () => {
  test("playerNamesByIds refuses more than one page", async () => {
    const t = convexTest(schema, modules);
    const ids = Array.from(
      { length: 201 },
      () => "k17bad00000000000000000000000000" as unknown as Id<"players">,
    );
    await expect(
      t.query(internal.listingTitleContext.playerNamesByIds, { ids }),
    ).rejects.toThrow();
  });

  test("titleSetFacts refuses more resolved team ids than the gate resolves", async () => {
    const t = convexTest(schema, modules);
    const sportId = await t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        platformData: {},
        children: [],
        lastUpdated: Date.now(),
      }),
    );
    const teamId = await t.run((ctx) =>
      ctx.db.insert("teams", {
        name: "Red Sox",
        nameNormalized: "red sox",
        sportId,
        lastUpdated: Date.now(),
      }),
    );
    const resolvedTeamIds = Array.from({ length: MAX_CHECKLIST_TEAM_TEXTS + 1 }, () => teamId);
    await expect(
      t.query(internal.listingTitleContext.titleSetFacts, {
        selectorOptionId: sportId,
        sportId,
        resolvedTeamIds,
      }),
    ).rejects.toThrow(/resolved team ids exceeds/);
  });

  test("titleSetFacts reads the card-tag vocabulary only when asked (NEO-743 P7)", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await t.run((ctx) =>
      ctx.db.insert("attributeTags", {
        token: "XYZ",
        meaning: { kind: "named", name: "Cross Zone" },
        lastUpdated: 1,
      }),
    );
    const without = await t.query(internal.listingTitleContext.titleSetFacts, {
      selectorOptionId: leafId,
      sportId,
    });
    expect(without.attributeTags).toBeUndefined();
    const off = await t.query(internal.listingTitleContext.titleSetFacts, {
      selectorOptionId: leafId,
      sportId,
      needsTags: false,
    });
    expect(off.attributeTags).toBeUndefined();
    const withTags = await t.query(internal.listingTitleContext.titleSetFacts, {
      selectorOptionId: leafId,
      sportId,
      needsTags: true,
    });
    // NEO-915: the starting tags are in force beside the stored row.
    expect(withTags.attributeTags).toContainEqual({ token: "XYZ", meaning: { name: "Cross Zone" } });
    expect(withTags.attributeTags).toContainEqual({ token: "HC", meaning: {} });
    expect(withTags.attributeTags).toContainEqual({ token: "LL", meaning: { chip: "LL", name: "League Leaders" } });
  });

  test("buildTitleContext asks for the vocabulary only when a card carries a chip the code does not know (NEO-743 P7)", async () => {
    const asked: Array<boolean | undefined> = [];
    const runQuery = (async (_ref: unknown, args: { needsTags?: boolean }) => {
      asked.push(args.needsTags);
      return {
        sportValue: "Baseball",
        setTeamNames: [],
        setPlayerNames: [],
      };
    }) as never;
    const build = (attributes?: string[]) =>
      buildTitleContext({ runQuery }, {
        selectorOptionId: "s" as Id<"selectorOptions">,
        sportId: "p" as Id<"selectorOptions">,
        cards: [{ players: [], ...(attributes ? { attributes } : {}) }],
        resolved: emptyResolvedNames(),
      });
    await build();
    await build([]);
    await build(["RC", "AU", "SN25", "1/1", "UNMATCHED-2"]);
    expect(asked).toEqual([false, false, false]);
    asked.length = 0;
    await build(["RC", "Foo"]);
    // NEO-915: a card-type chip is a tag now, so it needs the list.
    await build(["TC"]);
    expect(asked).toEqual([true, true]);
  });

  test("a card born a team card (a team and no player) needs the vocabulary for its TC (NEO-915)", async () => {
    const asked: Array<boolean | undefined> = [];
    const runQuery = (async (_ref: unknown, args: { needsTags?: boolean }) => {
      asked.push(args.needsTags);
      return { sportValue: "Baseball", setTeamNames: [], setPlayerNames: [] };
    }) as never;
    const build = (card: { players?: string[]; teams?: string[]; team?: string }) =>
      buildTitleContext({ runQuery }, {
        selectorOptionId: "s" as Id<"selectorOptions">,
        sportId: "p" as Id<"selectorOptions">,
        cards: [card],
        resolved: emptyResolvedNames(),
      });
    await build({ teams: ["Chicago Cubs"] });
    await build({ team: "Chicago Cubs" });
    await build({ players: ["Some Player"], teams: ["Chicago Cubs"] });
    await build({ players: [] });
    await build({});
    expect(asked).toEqual([true, true, false, false, false]);
  });

  test.each(["titleSetFacts", "playerNamesByIds"])(
    "%s is declared internalQuery (it trusts its arguments)",
    (fn) => {
      const src = readFileSync(join(__dirname, "listingTitleContext.ts"), "utf8");
      expect(src).toContain(`export const ${fn} = internalQuery({`);
      for (const other of ["query", "mutation", "action", "internalMutation", "internalAction"]) {
        expect(src).not.toContain(`export const ${fn} = ${other}({`);
      }
    },
  );
});

describe("titleContext teamSplits (NEO-606)", () => {
  test("carries the Location / Name of the set's team and of every resolved printed team, once", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId, athleticsId } = await seedTree(t, { withSetTeam: true });
    // A second team, resolved by a card's printed name, and one with no location.
    await t.run(async (ctx) => {
      await ctx.db.insert("teams", {
        location: "Seattle",
        name: "Mariners",
        nameNormalized: normalizeTeamName("Seattle Mariners"),
        sportId,
        lastUpdated: Date.now(),
      });
      await ctx.db.insert("teams", {
        name: "Brooklyn",
        nameNormalized: normalizeTeamName("Brooklyn"),
        sportId,
        lastUpdated: Date.now(),
      });
    });
    expect(athleticsId).toBeTruthy();

    const result = await t.withIdentity(ADMIN_IDENTITY).action(
      api.selectorOptions.resolveChecklistEntities,
      {
        selectorOptionId: leafId,
        sportId,
        cards: [
          previewCard({ teams: ["Oakland Athletics"] }),
          previewCard({ teams: ["Seattle Mariners", "Brooklyn"] }),
        ],
      },
    );
    expect(result.unknownTeams).toEqual([]);
    // The set's own team (Oakland) is listed once even though a card names it too.
    expect(result.titleContext?.teamSplits).toEqual([
      { location: "Oakland", name: "Athletics" },
      { location: "Seattle", name: "Mariners" },
    ]);
  });

  test("a context whose teams have no location carries no teamSplits", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("teams", {
        name: "Brooklyn",
        nameNormalized: normalizeTeamName("Brooklyn"),
        sportId,
        lastUpdated: Date.now(),
      });
    });
    const result = await t.withIdentity(ADMIN_IDENTITY).action(
      api.selectorOptions.resolveChecklistEntities,
      { selectorOptionId: leafId, sportId, cards: [previewCard({ teams: ["Brooklyn"] })] },
    );
    expect(result.titleContext?.teams).toEqual([{ printed: "Brooklyn", name: "Brooklyn" }]);
    expect(result.titleContext?.teamSplits).toBeUndefined();
  });
});
