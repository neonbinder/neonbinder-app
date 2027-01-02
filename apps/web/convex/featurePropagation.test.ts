/**
 * NEO-24 Stage 2 / NEO-71-74: unit tests for feature persistence.
 *
 * Covers `setSelectorOptionFeature` (NEO-71-74: patches the row; NEO-773: the
 * rows beneath that still follow it take the edit too, cards never do),
 * `setCardFeature`, and the
 * `commitCardChecklist` card-creation read path (a single leaf-node read,
 * since every selectorOptions row is already a complete, self-contained
 * `features` snapshot from its own creation — see
 * convex/features/deriveCardFeatures.ts's `deriveOwnLevelFeatures` and the
 * copy-down wiring in `storeSelectorOptions`/`addCustomSelectorOption`/
 * `storeReconciledOptions`).
 *
 * Test matrix:
 *  - setSelectorOptionFeature never writes a card, and a row outside the
 *    follow (a sport row, an unlisted key) leaves descendants untouched
 *  - rows beneath a set/variant type/insert/parallel edit follow it unless
 *    they hold their own value (NEO-773)
 *  - Existing values are overwritten; other keys on the row are preserved
 *  - validateFeatureValue's era-enum guard still fires
 *  - commitCardChecklist reads the leaf node's complete snapshot for new
 *    cards, with card-observed facts winning over it
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { Id } from "./_generated/dataModel";
// NEO-236: the one place a team row's identity fields are derived. Fixtures go
// through it too, so a seeded team is keyed exactly the way a real one is —
// otherwise a test could "prove" a lookup works against a row production would
// never have written.
import { teamRowFields } from "./lib/teamRow";
import { teamFullName } from "../lib/teams/team-name";
import { insertTestCard } from "../lib/testing/card-row";
import {
  captureBscTeamLane,
  runBscTeamLane,
  type BscTeamLaneItem,
} from "../lib/testing/bsc-team-lane";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

/**
 * NEO-188: several tests in this file commit cards carrying a BSC ref, which
 * schedules the per-card team-enrichment action. Any test that does not drain
 * that chain used to let a REAL request to BSC's production API escape and
 * land after teardown — surfacing only as `Errors 1 error` in the summary.
 *
 * This is the file-level backstop: a benign stub that keeps a forgotten drain
 * from ever becoming network traffic. It is NOT a substitute for draining —
 * tests below still await their scheduled functions so nothing lands after
 * the test that started it. Tests that assert on the request install their
 * own `vi.stubGlobal("fetch", ...)`, which takes precedence.
 */
beforeEach(() => {
  // Fake timers file-wide: `processBscTeamEnrichmentQueue` walks the card list
  // by RESCHEDULING ITSELF after BSC_TEAM_ENRICH_DELAY_MS (now 1.7 s) per card. On
  // real timers only the head runs inside the test — every remaining card is a
  // pending timeout that fires during whichever test happens to be running
  // next. That, not the head call, is what made this leak cross-test and
  // intermittent. Fake timers let a test drain the WHOLE chain.
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    (async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch,
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Auth identities
// ---------------------------------------------------------------------------

const ADMIN_IDENTITY = {
  subject: "admin_user_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_user_001",
  name: "Admin User",
  role: "admin",
};

// ---------------------------------------------------------------------------
// Builder: seed a sport → setName → variantType subtree with cards under
// the variantType. Returns every id the test will need. Raw inserts here
// deliberately do NOT go through the copy-down write path (that's exercised
// separately in convex/selectorOptions.test.ts) — these fixtures exist to
// test setSelectorOptionFeature's single-row-only behavior in isolation.
// ---------------------------------------------------------------------------

type SubtreeIds = {
  sportId: Id<"selectorOptions">;
  setNameId: Id<"selectorOptions">;
  variantTypeId: Id<"selectorOptions">;
  cardIds: Array<Id<"cardChecklist">>;
};

async function seedSubtree(
  t: ReturnType<typeof convexTest>,
  opts?: { cardFeaturesPerIndex?: Record<number, Record<string, string>> },
): Promise<SubtreeIds> {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      sportConfig: {
        skuCode: "BB",
        league: "MLB",
        espn: { path: "baseball/mlb", leagueName: "Major League Baseball" },
        wikidata: { sportQid: "Q5369", hallOfFameQid: "Q1194380" },
      },
      platformData: { bsc: { b0: "bsc-baseball" }, sportlots: { s0: "sl-baseball" } },
      platformSlotSeq: { bsc: 1, sportlots: 1 },
      children: [],
      lastUpdated: Date.now(),
    });
    const setNameId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "2024 Topps",
      platformData: { bsc: { b0: "bsc-2024-topps" }, sportlots: { s0: "sl-2024-topps" } },
      platformSlotSeq: { bsc: 1, sportlots: 1 },
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    await ctx.db.patch(sportId, { children: [setNameId] });
    const variantTypeId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: { bsc: { b0: "bsc-2024-topps-base" }, sportlots: { s0: "sl-base" } },
      platformSlotSeq: { bsc: 1, sportlots: 1 },
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
    await ctx.db.patch(setNameId, { children: [variantTypeId] });

    const cardIds: Array<Id<"cardChecklist">> = [];
    for (let i = 0; i < 3; i++) {
      const features = opts?.cardFeaturesPerIndex?.[i];
      const id = await insertTestCard(ctx, {
        selectorOptionId: variantTypeId,
        cardNumber: String(i + 1),
        cardName: `Card ${i + 1}`,
        platformData: {},
        sortOrder: i,
        lastUpdated: Date.now(),
        ...(features ? { features } : {}),
      });
      cardIds.push(id);
    }

    return { sportId, setNameId, variantTypeId, cardIds };
  });
}

// ===========================================================================
// setSelectorOptionFeature: single-row patch only (NEO-71-74)
// ===========================================================================

describe("setSelectorOptionFeature", () => {
  test("edits only the target row; descendant nodes and cards are unaffected", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);

    const subtree = await seedSubtree(t);

    const result = await asAdmin.mutation(
      api.selectorOptions.setSelectorOptionFeature,
      { selectorOptionId: subtree.sportId, key: "subsetLabel", value: "MLB" },
    );
    expect(result).toBeNull();

    const root = await t.run(async (ctx) => ctx.db.get(subtree.sportId));
    expect(root!.features?.subsetLabel).toBe("MLB");

    // Descendant nodes and cards — even though the OLD cascade would have
    // fill-absent-matched every one of them — must stay untouched.
    const setNameNode = await t.run(async (ctx) =>
      ctx.db.get(subtree.setNameId),
    );
    const variantTypeNode = await t.run(async (ctx) =>
      ctx.db.get(subtree.variantTypeId),
    );
    expect(setNameNode!.features?.subsetLabel).toBeUndefined();
    expect(variantTypeNode!.features?.subsetLabel).toBeUndefined();
    for (const id of subtree.cardIds) {
      const card = await t.run(async (ctx) => ctx.db.get(id));
      expect(card!.features?.subsetLabel).toBeUndefined();
    }
  });

  test("overwrites an existing value on the target row only", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);

    await asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: subtree.sportId,
      key: "subsetLabel",
      value: "MLB",
    });
    await asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: subtree.sportId,
      key: "subsetLabel",
      value: "MLB-International",
    });

    const root = await t.run(async (ctx) => ctx.db.get(subtree.sportId));
    expect(root!.features?.subsetLabel).toBe("MLB-International");
  });

  test("onlyIfEmpty fills an empty key and never overwrites a stored value", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);
    const fill = (value: string) =>
      asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
        selectorOptionId: subtree.sportId,
        key: "subsetLabel",
        value,
        onlyIfEmpty: true,
      });

    await fill("MLB");
    expect((await t.run((ctx) => ctx.db.get(subtree.sportId)))!.features?.subsetLabel).toBe("MLB");

    // A value stored since the caller looked is the operator's: the fill leaves it.
    await fill("MLB-International");
    expect((await t.run((ctx) => ctx.db.get(subtree.sportId)))!.features?.subsetLabel).toBe("MLB");
  });

  test("a descendant card that independently already holds the same value is not touched by an ancestor edit", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    // Card 0 already has subsetLabel=MLB from its OWN fixture value (simulating
    // it having been resolved at its own creation, unrelated to the edit
    // below) — the edit must not be the reason it holds that value.
    const subtree = await seedSubtree(t, {
      cardFeaturesPerIndex: { 0: { subsetLabel: "MLB" } },
    });

    await asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: subtree.sportId,
      key: "subsetLabel",
      value: "MLB",
    });

    const card0 = await t.run(async (ctx) => ctx.db.get(subtree.cardIds[0]));
    expect(card0!.features?.subsetLabel).toBe("MLB");
    const card1 = await t.run(async (ctx) => ctx.db.get(subtree.cardIds[1]));
    expect(card1!.features?.subsetLabel).toBeUndefined();
  });

  test("preserves other existing keys on the row when patching one key", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);

    await t.run(async (ctx) => {
      await ctx.db.patch(subtree.sportId, {
        features: { manufacturer: "Topps" },
      });
    });

    await asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: subtree.sportId,
      key: "subsetLabel",
      value: "MLB",
    });

    const root = await t.run(async (ctx) => ctx.db.get(subtree.sportId));
    expect(root!.features?.subsetLabel).toBe("MLB");
    expect(root!.features?.manufacturer).toBe("Topps");
  });

  test("rejects an invalid era value via validateFeatureValue", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);

    await expect(
      asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
        selectorOptionId: subtree.sportId,
        key: "era",
        value: "Not A Real Era",
      }),
    ).rejects.toThrow();
  });

  test("throws for a non-existent selectorOptionId", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);
    await t.run(async (ctx) => ctx.db.delete(subtree.sportId));

    await expect(
      asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
        selectorOptionId: subtree.sportId,
        key: "subsetLabel",
        value: "MLB",
      }),
    ).rejects.toThrow();
  });
});

// ===========================================================================
// NEO-773: rows beneath an edit follow it; cards never do
// ===========================================================================

type FollowRowId = Id<"selectorOptions">;

/** Insert one selector row under `parentId` and list it in the parent's `children`. */
async function addFollowRow(
  ctx: MutationCtxForTest,
  parentId: FollowRowId | null,
  level: "sport" | "year" | "manufacturer" | "setName" | "variantType" | "insert" | "parallel",
  value: string,
  features?: Record<string, string>,
): Promise<FollowRowId> {
  const id = await ctx.db.insert("selectorOptions", {
    level,
    value,
    platformData: {},
    platformSlotSeq: {},
    ...(parentId ? { parentId } : {}),
    ...(features ? { features } : {}),
    children: [],
    lastUpdated: 1,
  });
  if (parentId) {
    const parent = await ctx.db.get(parentId);
    await ctx.db.patch(parentId, { children: [...(parent?.children ?? []), id] });
  }
  return id;
}
type MutationCtxForTest = Parameters<Parameters<ReturnType<typeof convexTest>["run"]>[0]>[0];

/**
 * sport > setName(20) > Base(20) > { insert A(20) > { A1(20), A2(130) }, insert B(130) > B1(20) }.
 * One card on Base holding "20".
 */
async function seedFollowTree(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    const sport = await addFollowRow(ctx, null, "sport", "Baseball");
    const setName = await addFollowRow(ctx, sport, "setName", "2024 Topps", { cardThickness: "20" });
    const base = await addFollowRow(ctx, setName, "variantType", "Base", { cardThickness: "20" });
    const insertA = await addFollowRow(ctx, base, "insert", "Insert A", {});
    const a1 = await addFollowRow(ctx, insertA, "parallel", "A1", { cardThickness: "20" });
    const a2 = await addFollowRow(ctx, insertA, "parallel", "A2", { cardThickness: "130" });
    const insertB = await addFollowRow(ctx, base, "insert", "Insert B", { cardThickness: "130" });
    const b1 = await addFollowRow(ctx, insertB, "parallel", "B1", { cardThickness: "20" });
    const card = await insertTestCard(ctx, {
      selectorOptionId: base,
      cardNumber: "1",
      cardName: "Card 1",
      platformData: {},
      sortOrder: 0,
      lastUpdated: 1,
      features: { cardThickness: "20" },
    });
    return { sport, setName, base, insertA, a1, a2, insertB, b1, card };
  });
}

const thicknessOf = (t: ReturnType<typeof convexTest>, id: FollowRowId) =>
  t.run(async (ctx) => (await ctx.db.get(id))?.features?.cardThickness);

describe("setSelectorOptionFeature: rows beneath follow the edit (NEO-773)", () => {
  const setThickness = (
    asAdmin: ReturnType<ReturnType<typeof convexTest>["withIdentity"]>,
    id: FollowRowId,
    value: string,
    key = "cardThickness",
  ) =>
    asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: id,
      key,
      value,
    });

  test("rows holding the old value or nothing follow; an override keeps its value and its subtree is not walked", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const tree = await seedFollowTree(t);

    await setThickness(asAdmin, tree.setName, "35");

    expect(await thicknessOf(t, tree.setName)).toBe("35");
    expect(await thicknessOf(t, tree.base)).toBe("35"); // held the old 20
    expect(await thicknessOf(t, tree.insertA)).toBe("35"); // held nothing
    expect(await thicknessOf(t, tree.a1)).toBe("35"); // held the old 20, beneath a follower
    expect(await thicknessOf(t, tree.a2)).toBe("130"); // an override
    expect(await thicknessOf(t, tree.insertB)).toBe("130"); // an override
    // B1 holds the old value, but its parent is an override: the branch ends there.
    expect(await thicknessOf(t, tree.b1)).toBe("20");
  });

  test("the nearest row that set a value wins: an edit at an insert level leaves the variant type alone", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const tree = await seedFollowTree(t);

    await setThickness(asAdmin, tree.insertA, "25");

    expect(await thicknessOf(t, tree.insertA)).toBe("25");
    expect(await thicknessOf(t, tree.a1)).toBe("20"); // held 20, insert A held nothing before: not its old value
    expect(await thicknessOf(t, tree.a2)).toBe("130");
    expect(await thicknessOf(t, tree.base)).toBe("20"); // above the edit
    expect(await thicknessOf(t, tree.setName)).toBe("20");
  });

  test("a row deliberately equal to the old value follows", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const tree = await seedFollowTree(t);
    // B holds "130" on purpose; the edit moves Base 20 -> 130 first, then 130 -> 40.
    await setThickness(asAdmin, tree.base, "130");
    expect(await thicknessOf(t, tree.insertB)).toBe("130"); // already there
    await setThickness(asAdmin, tree.base, "40");
    expect(await thicknessOf(t, tree.insertB)).toBe("40");
    expect(await thicknessOf(t, tree.a2)).toBe("40");
  });

  test("a row already at the new value ends its branch", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const tree = await seedFollowTree(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(tree.insertB, { features: { cardThickness: "35" } });
    });

    await setThickness(asAdmin, tree.setName, "35");

    expect(await thicknessOf(t, tree.insertB)).toBe("35");
    expect(await thicknessOf(t, tree.b1)).toBe("20"); // not walked
  });

  test("cards are never touched", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const tree = await seedFollowTree(t);

    await setThickness(asAdmin, tree.setName, "35");

    const card = await t.run(async (ctx) => ctx.db.get(tree.card));
    expect(card!.features?.cardThickness).toBe("20");
  });

  test("a trait toggle follows the same way", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const tree = await seedFollowTree(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(tree.setName, { features: { isReprint: "false" } });
      await ctx.db.patch(tree.base, { features: { isReprint: "false" } });
    });

    await setThickness(asAdmin, tree.setName, "true", "isReprint");

    const base = await t.run(async (ctx) => ctx.db.get(tree.base));
    expect(base!.features?.isReprint).toBe("true");
    const insertA = await t.run(async (ctx) => ctx.db.get(tree.insertA));
    expect(insertA!.features?.isReprint).toBe("true");
  });

  test("a year or manufacturer row does not cascade", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const { year, manufacturer, setName } = await t.run(async (ctx) => {
      const sport = await addFollowRow(ctx, null, "sport", "Baseball");
      const year = await addFollowRow(ctx, sport, "year", "2024", { era: "Vintage (1970-79)" });
      const manufacturer = await addFollowRow(ctx, year, "manufacturer", "Topps", {
        era: "Vintage (1970-79)",
      });
      const setName = await addFollowRow(ctx, manufacturer, "setName", "Set", {
        era: "Vintage (1970-79)",
      });
      return { year, manufacturer, setName };
    });

    await setThickness(asAdmin, year, "Modern (1980-Now)", "era");
    await setThickness(asAdmin, manufacturer, "Modern (1980-Now)", "era");

    const row = await t.run(async (ctx) => ctx.db.get(setName));
    expect(row!.features?.era).toBe("Vintage (1970-79)");
  });

  test("defaultPrintRun and totalCardCount do not cascade; autographFormat has its own door", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const tree = await seedFollowTree(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(tree.base, { features: { defaultPrintRun: "10", totalCardCount: "100" } });
      await ctx.db.patch(tree.insertA, { features: { defaultPrintRun: "10" } });
      await ctx.db.patch(tree.setName, { features: { totalCardCount: "100" } });
    });

    await setThickness(asAdmin, tree.base, "99", "defaultPrintRun");
    await setThickness(asAdmin, tree.setName, "250", "totalCardCount");
    await expect(setThickness(asAdmin, tree.base, "On Card", "autographFormat")).rejects.toThrow();

    const insertA = await t.run(async (ctx) => ctx.db.get(tree.insertA));
    expect(insertA!.features?.defaultPrintRun).toBe("10");
    const base = await t.run(async (ctx) => ctx.db.get(tree.base));
    expect(base!.features?.totalCardCount).toBe("100");
  });

  test("a clear touches nothing beneath", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const tree = await seedFollowTree(t);

    await setThickness(asAdmin, tree.setName, "");

    expect(await thicknessOf(t, tree.setName)).toBeNull(); // t.run turns undefined into null
    expect(await thicknessOf(t, tree.base)).toBe("20");
    expect(await thicknessOf(t, tree.a1)).toBe("20");
  });

  test("a child whose parentId is another row is skipped, and so is its subtree", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const tree = await seedFollowTree(t);
    // B1 is listed under insert A as well, but its parent is insert B.
    await t.run(async (ctx) => {
      const a = await ctx.db.get(tree.insertA);
      await ctx.db.patch(tree.insertA, { children: [...(a?.children ?? []), tree.b1] });
      await ctx.db.patch(tree.insertB, { features: { cardThickness: "20" } });
    });

    await setThickness(asAdmin, tree.insertA, "25");

    expect(await thicknessOf(t, tree.b1)).toBe("20");
  });

  test("a row's cardThickness written as \"35pt\" is saved as \"35\"; \"0\" is refused (both doors)", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const tree = await seedFollowTree(t);

    await setThickness(asAdmin, tree.setName, "35pt");
    expect(await thicknessOf(t, tree.setName)).toBe("35");
    expect(await thicknessOf(t, tree.base)).toBe("35"); // the follower gets the normalised value
    await setThickness(asAdmin, tree.setName, " 40 PT ");
    expect(await thicknessOf(t, tree.setName)).toBe("40");

    await expect(setThickness(asAdmin, tree.setName, "0")).rejects.toThrow(/cardThickness/);
    expect(await thicknessOf(t, tree.setName)).toBe("40");

    await asAdmin.mutation(api.selectorOptions.setCardFeature, {
      cardChecklistId: tree.card,
      key: "cardThickness",
      value: "35pt",
    });
    const card = await t.run(async (ctx) => ctx.db.get(tree.card));
    expect(card!.features?.cardThickness).toBe("35");
    await expect(
      asAdmin.mutation(api.selectorOptions.setCardFeature, {
        cardChecklistId: tree.card,
        key: "cardThickness",
        value: "0",
      }),
    ).rejects.toThrow(/cardThickness/);
  });
});

describe("setSelectorOptionFeature: the follow's cost on a big set (NEO-773)", () => {
  test("a set-level edit over a 301-row set (1 base, 100 inserts, 200 parallels) is one bounded mutation", async () => {
    // Measured on NEO-773: the edit reads the edited row and its 301 children
    // and writes the row and every follower (302 patches); convex-test charges
    // each patch as a read too, so the cap below, 604, is exactly 302 + 302
    // (it passes at 604 and fails at 603). Real Convex counts 302 documents
    // read and 302 written, about 600 operations: inside the ~900 the house
    // treats as comfortable.
    const t = convexTest({ schema, modules, transactionLimits: { documentsRead: 604 } });
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const ids = await t.run(async (ctx) => {
      const mk = (level: "setName" | "variantType" | "insert" | "parallel", value: string, parentId?: FollowRowId) =>
        ctx.db.insert("selectorOptions", {
          level,
          value,
          platformData: {},
          platformSlotSeq: {},
          ...(parentId ? { parentId } : {}),
          features: { cardThickness: "20" },
          children: [],
          lastUpdated: 1,
        });
      const setName = await mk("setName", "Big Set");
      const base = await mk("variantType", "Base", setName);
      await ctx.db.patch(setName, { children: [base] });
      const inserts: FollowRowId[] = [];
      const parallels: FollowRowId[] = [];
      for (let i = 0; i < 100; i++) {
        const ins = await mk("insert", `Insert ${i}`, base);
        inserts.push(ins);
        const kids = [await mk("parallel", `P${i}a`, ins), await mk("parallel", `P${i}b`, ins)];
        parallels.push(...kids);
        await ctx.db.patch(ins, { children: kids });
      }
      await ctx.db.patch(base, { children: inserts });
      return { setName, base, inserts, parallels };
    });

    await asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: ids.setName,
      key: "cardThickness",
      value: "35",
    });

    expect(await thicknessOf(t, ids.base)).toBe("35");
    expect(await thicknessOf(t, ids.inserts[99])).toBe("35");
    expect(await thicknessOf(t, ids.parallels[199])).toBe("35");
  });
});

// ===========================================================================
// NEO-217: an empty value CLEARS the attribute (removes the key)
// ===========================================================================

/**
 * Both feature setters route through one shared helper (`applyFeatureEdit` in
 * convex/selectorOptions.ts), so these assert the same three things at set
 * level and at card level:
 *
 *  1. `""` REMOVES the key. "Attribute gone" is the key being absent, not the
 *     key present with an empty value — a stored `""` would be a third
 *     spelling of nothing that every reader would then have to know about.
 *  2. Sibling keys on the same row survive the clear untouched.
 *  3. The clear SKIPS `validateFeatureValue`, which is the whole point for
 *     `era`: its closed 4-bucket vocabulary does not contain `""`, so
 *     validating a clear would make the enum features the only ones an
 *     operator could never un-set.
 */
describe("clearing a feature with an empty value (NEO-217)", () => {
  test("setSelectorOptionFeature: '' removes the key and leaves siblings intact", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(subtree.setNameId, {
        features: { season: "2024", manufacturer: "Topps", league: "MLB" },
      });
    });

    await asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: subtree.setNameId,
      key: "season",
      value: "",
    });

    const row = await t.run(async (ctx) => ctx.db.get(subtree.setNameId));
    // Absent, not "" — assert on the key itself, since `?.season` reads the
    // same `undefined` either way.
    expect(Object.keys(row!.features ?? {}).sort()).toEqual([
      "league",
      "manufacturer",
    ]);
    expect(row!.features).not.toHaveProperty("season");
    expect(row!.features?.manufacturer).toBe("Topps");
    expect(row!.features?.league).toBe("MLB");
  });

  test("setSelectorOptionFeature: '' clears `era` even though '' is not an era bucket", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(subtree.setNameId, {
        features: { era: "Modern (1980-Now)", manufacturer: "Topps" },
      });
    });

    await asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: subtree.setNameId,
      key: "era",
      value: "",
    });

    const row = await t.run(async (ctx) => ctx.db.get(subtree.setNameId));
    expect(row!.features).not.toHaveProperty("era");
    expect(row!.features?.manufacturer).toBe("Topps");
  });

  test("setSelectorOptionFeature: a non-empty era value is still validated", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);

    await expect(
      asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
        selectorOptionId: subtree.setNameId,
        key: "era",
        value: "Junk Wax",
      }),
    ).rejects.toThrow();
  });

  test("setSelectorOptionFeature: clearing a key that was never set does not add an empty one", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(subtree.setNameId, {
        features: { manufacturer: "Topps" },
      });
    });

    await asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: subtree.setNameId,
      key: "season",
      value: "",
    });

    const row = await t.run(async (ctx) => ctx.db.get(subtree.setNameId));
    expect(Object.keys(row!.features ?? {})).toEqual(["manufacturer"]);
  });

  test("setCardFeature: '' removes the key and leaves siblings intact", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t, {
      cardFeaturesPerIndex: {
        0: { season: "2024", manufacturer: "Topps", autographed: "On Card" },
      },
    });

    await asAdmin.mutation(api.selectorOptions.setCardFeature, {
      cardChecklistId: subtree.cardIds[0],
      key: "season",
      value: "",
    });

    const card = await t.run(async (ctx) => ctx.db.get(subtree.cardIds[0]));
    expect(card!.features).not.toHaveProperty("season");
    expect(Object.keys(card!.features ?? {}).sort()).toEqual([
      "autographed",
      "manufacturer",
    ]);
    expect(card!.features?.manufacturer).toBe("Topps");
    expect(card!.features?.autographed).toBe("On Card");
  });

  test("setCardFeature: '' clears `era` even though '' is not an era bucket", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t, {
      cardFeaturesPerIndex: {
        0: { era: "Modern (1980-Now)", manufacturer: "Topps" },
      },
    });

    await asAdmin.mutation(api.selectorOptions.setCardFeature, {
      cardChecklistId: subtree.cardIds[0],
      key: "era",
      value: "",
    });

    const card = await t.run(async (ctx) => ctx.db.get(subtree.cardIds[0]));
    expect(card!.features).not.toHaveProperty("era");
    expect(card!.features?.manufacturer).toBe("Topps");
  });

  test("setCardFeature: clearing one card's feature does not touch its siblings' rows", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t, {
      cardFeaturesPerIndex: {
        0: { season: "2024" },
        1: { season: "2024" },
      },
    });

    await asAdmin.mutation(api.selectorOptions.setCardFeature, {
      cardChecklistId: subtree.cardIds[0],
      key: "season",
      value: "",
    });

    const [first, second] = await t.run(async (ctx) => [
      await ctx.db.get(subtree.cardIds[0]),
      await ctx.db.get(subtree.cardIds[1]),
    ]);
    expect(first!.features).not.toHaveProperty("season");
    expect(second!.features?.season).toBe("2024");
  });

  // -------------------------------------------------------------------------
  // Adversarial pass (NEO-216/217) — two things the design doc calls out by
  // name but the block above never actually pins.
  // -------------------------------------------------------------------------

  test("applyFeatureEdit: clearing a key on a row whose `features` was NEVER set writes an empty object, not undefined", async () => {
    // `applyFeatureEdit` is `{...(existing ?? {})}` then `delete cleared[key]`
    // — on `existing === undefined` that is `{}` with nothing to delete, so
    // the row goes from "no features field at all" to "features: {}" rather
    // than staying field-less. Every existing clear test in this file pre-
    // seeds SOME features object first; this is the one path where the row
    // never had one, and it is the one `applyFeatureEdit`'s own doc comment
    // makes an explicit claim about ("returns {} not undefined").
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);

    const before = await t.run(async (ctx) => ctx.db.get(subtree.setNameId));
    expect(before!.features).toBeUndefined();

    await asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: subtree.setNameId,
      key: "season",
      value: "",
    });

    const after = await t.run(async (ctx) => ctx.db.get(subtree.setNameId));
    expect(after!.features).toEqual({});
    expect("features" in after!).toBe(true);
  });

  test("setCardFeature: clearing a key on a card whose `features` was never set writes an empty object, not undefined", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);

    const before = await t.run(async (ctx) => ctx.db.get(subtree.cardIds[0]));
    expect(before!.features).toBeUndefined();

    await asAdmin.mutation(api.selectorOptions.setCardFeature, {
      cardChecklistId: subtree.cardIds[0],
      key: "season",
      value: "",
    });

    const after = await t.run(async (ctx) => ctx.db.get(subtree.cardIds[0]));
    expect(after!.features).toEqual({});
  });

  test("clearing a feature at the parent leaves a descendant's own already-copied-down value stale — single-row-patch by design (NEO-71-74)", async () => {
    // The clear path shares `applyFeatureEdit` with the set path, and the set
    // path already proved (above, "edits only the target row") that NEITHER
    // direction cascades. This is the same guarantee stated for a CLEAR
    // specifically, because "clear" reads like it should propagate an
    // un-setting even to someone who already accepts that a SET doesn't
    // propagate a value. It doesn't: a descendant that copied the value down
    // at its own creation keeps it, unaffected, exactly like an unrelated
    // per-card override would. This is the documented, intentional behavior
    // (NEO-71-74 killed the cascade engine) — pinned here because "the parent
    // now says nothing about season, but this card still says 2024" is a real
    // support-desk-shaped surprise if it is ever assumed to be a bug and
    // "fixed" into a cascade by accident.
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t, {
      cardFeaturesPerIndex: { 0: { season: "2024" } },
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(subtree.sportId, { features: { season: "2024" } });
      await ctx.db.patch(subtree.variantTypeId, {
        features: { season: "2024" },
      });
    });

    await asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: subtree.sportId,
      key: "season",
      value: "",
    });

    const root = await t.run(async (ctx) => ctx.db.get(subtree.sportId));
    expect(root!.features).not.toHaveProperty("season");

    // Stale on both a descendant NODE and a descendant CARD.
    const variantTypeNode = await t.run(async (ctx) =>
      ctx.db.get(subtree.variantTypeId),
    );
    expect(variantTypeNode!.features?.season).toBe("2024");
    const card0 = await t.run(async (ctx) => ctx.db.get(subtree.cardIds[0]));
    expect(card0!.features?.season).toBe("2024");
  });
});

// ===========================================================================
// commitCardChecklist: card creation reads the leaf node's complete snapshot
// ===========================================================================

describe("commitCardChecklist (ancestor feature inheritance)", () => {
  test("new cards inherit the complete resolved snapshot from their leaf node (deeper edits override shallower auto-derivation)", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);

    // Build via the real creation mutations, in parent->child order, so
    // copy-down (NEO-71-74) naturally carries values forward — this
    // exercises the real pipeline end-to-end rather than hand-injecting a
    // `features` shape production code could never produce.
    const sportId = await asAdmin.mutation(
      api.selectorOptions.addCustomSelectorOption,
      { level: "sport", value: "Baseball" },
    );
    // NEO-569: a sport row derives no league any more.

    const setNameId = await asAdmin.mutation(
      api.selectorOptions.addCustomSelectorOption,
      { level: "setName", value: "2024 Topps", parentId: sportId },
    );
    // auto: own isReprint="false"

    // Operator overrides at the setName level, BEFORE the variantType child
    // exists, so copy-down carries them forward. `subsetLabel` has no
    // deriver at all — proves an arbitrary key still flows through
    // copy-down.
    await asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: setNameId,
      key: "subsetLabel",
      value: "Flagship",
    });
    const variantTypeId = await asAdmin.mutation(
      api.selectorOptions.addCustomSelectorOption,
      { level: "variantType", value: "Base", parentId: setNameId },
    );
    // auto: copies subsetLabel="Flagship", isReprint="false" down from
    // setName + own cardType="Base"

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [
        {
          cardNumber: "1",
          cardName: "Mike Trout",
          team: undefined,
          teams: [],
          players: ["Mike Trout"],
          attributes: [],
          isRookie: false,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: { bsc: { ref: "bsc-card-1" } },
          unmatched: undefined,
        },
        {
          cardNumber: "2",
          cardName: "Aaron Judge",
          team: undefined,
          teams: [],
          players: ["Aaron Judge"],
          attributes: [],
          isRookie: false,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: { bsc: { ref: "bsc-card-2" } },
          unmatched: undefined,
        },
      ],
    });

    // NEO-188: these refs queue BSC team enrichment. This test asserts nothing
    // about it, but the chain must finish HERE — left running, it resolved
    // after teardown and hit BSC's prod API from inside a later test.
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const cards = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) =>
          q.eq("selectorOptionId", variantTypeId),
        )
        .collect(),
    );

    expect(cards).toHaveLength(2);
    for (const card of cards) {
      // NEO-569: the retired League is never minted or copied.
      expect(card.features).not.toHaveProperty("league");
      // Arbitrary non-heuristic key flows through copy-down untouched.
      expect(card.features?.subsetLabel).toBe("Flagship");
      // Own-level heuristic at the leaf (variantType).
      expect(card.features?.cardType).toBe("Base");
      // Seeded at setName creation and copied down the nodes, but a trait is a
      // chip (NEO-693): the card's own features never carry it.
      expect(card.features ?? {}).not.toHaveProperty("isReprint");
    }
  });

  // -------------------------------------------------------------------------
  // NEO-24 Stage 3b — per-card feature derivation from BSC/SL adapter fields
  // -------------------------------------------------------------------------
  test("per-card derived features (signedBy, parallelName, isRookie, isRelic) land on insert", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);

    // NEO-71-74: commitCardChecklist now reads a single leaf node's
    // `features` (no ancestor walk), so the fixture must put the resolved
    // value directly on the LEAF (variantTypeId) row it actually reads —
    // mirroring what real copy-down would have produced.
    const subtreeIds = await t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        sportConfig: {
          skuCode: "BB",
          league: "MLB",
          espn: { path: "baseball/mlb", leagueName: "Major League Baseball" },
          wikidata: { sportQid: "Q5369", hallOfFameQid: "Q1194380" },
        },
        platformData: {},
        features: { league: "MLB" },
        children: [],
        lastUpdated: Date.now(),
      });
      const setNameId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "2024 Topps Chrome",
        platformData: {},
        features: { league: "MLB" },
        parentId: sportId,
        children: [],
        lastUpdated: Date.now(),
      });
      await ctx.db.patch(sportId, { children: [setNameId] });
      const variantTypeId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        platformData: {},
        features: { league: "MLB" },
        parentId: setNameId,
        children: [],
        lastUpdated: Date.now(),
      });
      await ctx.db.patch(setNameId, { children: [variantTypeId] });
      return { sportId, setNameId, variantTypeId };
    });

    // NEO-92: commitCardChecklist only resolves a card's players/teams to
    // real ids when the name is already in the players/teams table (or the
    // name was reviewed via a batchId's entityReviewQueue decision — not
    // exercised here). This test asserts `signedBy`/`listingTitle`-style
    // behavior that depends on a REAL resolved playerId (see
    // `playerNames`/`wasBlank && isNowSet` in commitCardChecklist), so
    // pre-seed both players directly via the same findOrCreate mutation the
    // old confirmedNewPlayers path used to call under the hood.
    await asAdmin.mutation(api.players.findOrCreate, { name: "Mike Trout", sportId: subtreeIds.sportId });
    await asAdmin.mutation(api.players.findOrCreate, { name: "Aaron Judge", sportId: subtreeIds.sportId });

    // NEO-220: `players.findOrCreate` schedules a Wikidata enrichment on its
    // insert branch, and convex-test runs a scheduled function in the
    // background without waiting for it — a test that returns while it is
    // still running races the worker teardown (see drain-scheduled.ts).
    // Drained HERE rather than at the end of the test: the commit below
    // schedules its own BSC team backfill, and a later drain would pull that
    // outbound call forward instead of leaving it exactly as it was.
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: subtreeIds.variantTypeId,
      sportId: subtreeIds.sportId,
      cards: [
        // Card 1: rookie, signed, gold parallel
        {
          cardNumber: "1",
          cardName: "Mike Trout",
          team: undefined,
          teams: [],
          players: ["Mike Trout"],
          attributes: ["RC", "AU"],
          isRookie: true,
          isRelic: false,
          printRun: 99,
          autographType: "On-Card",
          cardVariation: "Gold",
          platformData: { bsc: { ref: "bsc-1" } },
          unmatched: undefined,
        },
        // Card 2: relic, no auto, no variation
        {
          cardNumber: "2",
          cardName: "Aaron Judge",
          team: undefined,
          teams: [],
          players: ["Aaron Judge"],
          attributes: ["RELIC"],
          isRookie: false,
          isRelic: true,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: { bsc: { ref: "bsc-2" } },
          unmatched: undefined,
        },
      ],
      // NEO-345: the wizard's "Autographed cards" answer. The format comes
      // from HERE (written onto the leaf, read by every new AU card), never
      // from card 1's marketplace `autographType`.
      autographFormat: "On Card",
    });

    // NEO-188: drain the BSC enrichment chain these refs queue (see above).
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const cards = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) =>
          q.eq("selectorOptionId", subtreeIds.variantTypeId),
        )
        .collect(),
    );

    const byNumber = new Map(cards.map((c) => [c.cardNumber, c]));
    const c1 = byNumber.get("1")!;
    const c2 = byNumber.get("2")!;

    // NEO-569: the leaf's legacy `league` is NOT copied onto a new card
    // (`mergeCardFeatures` drops retired keys); the card's league is
    // `cardChecklist.leagueId`.
    expect(c1.features).not.toHaveProperty("league");
    expect(c2.features ?? {}).not.toHaveProperty("league");

    // NEO-693: a trait is a chip, never a feature key and never a column.
    expect(c1.attributes).toEqual(expect.arrayContaining(["RC", "AU"]));
    expect(c1.features).not.toHaveProperty("isRookie");
    // NEO-345: card 1 carries AU and the leaf now holds the operator's
    // format, so it is born "On Card"; that's a blank->set transition on
    // insert with a resolved player on the card, so signedBy defaults from
    // the roster (real name). The format is the leaf's, not the card's.
    expect(c1.features?.autographed).toBe("On Card");
    expect(c1.features?.signedBy).toBe("Mike Trout");
    expect(c1.features).not.toHaveProperty("autographFormat");
    const leafAfter = await t.run(async (ctx) => ctx.db.get(subtreeIds.variantTypeId));
    expect(leafAfter!.features?.autographFormat).toBe("On Card");
    // NEO-217: the RAW `autographType` column is no longer written on insert.
    // The wire field still arrives (and is still exactly what the derivation
    // above reads), but `features.autographed` is the one stored truth — the
    // column would otherwise give the row sub-line and the NEO-203 re-sync
    // diff a second, worse answer ("Unknown" for every SportLots auto).
    expect(c1).not.toHaveProperty("autographType");
    expect(c2).not.toHaveProperty("autographType");
    expect(c1.features?.parallelName).toBe("Gold");
    expect(c1.features?.isRelic).toBeUndefined();

    expect(c2.attributes).toEqual(["RELIC"]);
    expect(c2.features?.isRelic).toBeUndefined();
    expect(c2.features?.isRookie).toBeUndefined();
    expect(c2.features?.autographed).toBeUndefined();
    expect(c2.features?.signedBy).toBeUndefined();
    expect(c2.features?.parallelName).toBeUndefined();
  });

  test("set-level totalCardCount lands on the setName ancestor's features after commit", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);

    const subtreeIds = await t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        sportConfig: {
          skuCode: "BB",
          league: "MLB",
          espn: { path: "baseball/mlb", leagueName: "Major League Baseball" },
          wikidata: { sportQid: "Q5369", hallOfFameQid: "Q1194380" },
        },
        platformData: {},
        children: [],
        lastUpdated: Date.now(),
      });
      const setNameId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "2024 Topps Chrome",
        platformData: {},
        parentId: sportId,
        children: [],
        lastUpdated: Date.now(),
      });
      await ctx.db.patch(sportId, { children: [setNameId] });
      // Commit AT the setName level so totalCardCount is taken as-is.
      return { sportId, setNameId };
    });

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: subtreeIds.setNameId,
      sportId: subtreeIds.sportId,
      cards: [
        {
          cardNumber: "1",
          cardName: "A",
          team: undefined,
          teams: [],
          players: ["A"],
          attributes: [],
          isRookie: false,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: {},
          unmatched: undefined,
        },
        {
          cardNumber: "2",
          cardName: "B",
          team: undefined,
          teams: [],
          players: ["B"],
          attributes: [],
          isRookie: false,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: {},
          unmatched: undefined,
        },
        {
          cardNumber: "3",
          cardName: "C",
          team: undefined,
          teams: [],
          players: ["C"],
          attributes: [],
          isRookie: false,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: {},
          unmatched: undefined,
        },
      ],
    });

    const row = await asAdmin.query(
      api.selectorOptions.getSelectorOptionById,
      { id: subtreeIds.setNameId },
    );
    expect(row).not.toBeNull();
    expect(row!.features?.totalCardCount).toBe("3");
  });
});

// ===========================================================================
// NEO-24/71-74 — commitCardChecklist write-once listingTitle/listingDescription
// ===========================================================================
//
// `generateListingTitle`/`generateListingDescription` already have full unit
// coverage in generateListing.test.ts. These tests prove the WIRING into
// commitCardChecklist's insert branch: a newly-inserted card gets a
// non-empty listingTitle/listingDescription generated from the leaf node's
// features snapshot + the batch-level setName ancestor value (fetched once
// via findSetNameValue) + real resolved player names (unlike addCustomCard,
// which uses pendingPlayerNames — here players are already resolved to real
// ids by this same mutation's findOrCreate pass). Also proves the
// write-once contract: RE-committing an already-existing card number never
// regenerates/overwrites an operator-edited listingTitle, matching every
// other default this session (existing rows are owned by the propagation
// engine, not by this insert-time generation).
describe("commitCardChecklist generates listingTitle/listingDescription (NEO-24/71-74)", () => {
  async function seedVariantTypeUnderChromeSet(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        sportConfig: {
          skuCode: "BB",
          league: "MLB",
          espn: { path: "baseball/mlb", leagueName: "Major League Baseball" },
          wikidata: { sportQid: "Q5369", hallOfFameQid: "Q1194380" },
        },
        platformData: {},
        children: [],
        lastUpdated: Date.now(),
      });
      const setNameId = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Chrome",
        platformData: {},
        features: { manufacturer: "Topps", season: "2024" },
        parentId: sportId,
        children: [],
        lastUpdated: Date.now(),
      });
      await ctx.db.patch(sportId, { children: [setNameId] });
      const variantTypeId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        platformData: {},
        features: { manufacturer: "Topps", season: "2024" },
        parentId: setNameId,
        children: [],
        lastUpdated: Date.now(),
      });
      await ctx.db.patch(setNameId, { children: [variantTypeId] });
      return { sportId, setNameId, variantTypeId };
    });
  }

  test("a freshly committed card gets a non-empty listingTitle/listingDescription reflecting its actual data", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const { variantTypeId, sportId } = await seedVariantTypeUnderChromeSet(t);

    // Real listingTitle generation reads `playerNames` off the card's
    // RESOLVED playerIds (see commitCardChecklist) — pre-seed the player so
    // it resolves instead of going through the (unexercised here) batchId
    // review-decision path.
    await asAdmin.mutation(api.players.findOrCreate, { name: "Elly De La Cruz", sportId });

    // NEO-220: `players.findOrCreate` schedules a Wikidata enrichment on its
    // insert branch, and convex-test runs a scheduled function in the
    // background without waiting for it — a test that returns while it is
    // still running races the worker teardown (see drain-scheduled.ts).
    // Drained HERE rather than at the end of the test: the commit below
    // schedules its own BSC team backfill, and a later drain would pull that
    // outbound call forward instead of leaving it exactly as it was.
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [
        {
          cardNumber: "50",
          cardName: "Elly De La Cruz",
          team: undefined,
          teams: [],
          players: ["Elly De La Cruz"],
          attributes: ["RC"],
          isRookie: true,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: { bsc: { ref: "bsc-50" } },
          unmatched: undefined,
        },
      ],
    });

    const cards = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantTypeId))
        .collect(),
    );
    expect(cards).toHaveLength(1);
    const card = cards[0];

    // year/manufacturer/set — resolved from the leaf's features snapshot +
    // the batch-level setName ancestor value.
    expect(card.listingTitle).toBeTruthy();
    expect(card.listingTitle).toContain("2024");
    expect(card.listingTitle).toContain("Topps");
    expect(card.listingTitle).toContain("Chrome");
    // player — resolved to a REAL name via this mutation's own findOrCreate
    // pass (unlike addCustomCard, which only has a pending name at add-time).
    expect(card.listingTitle).toContain("Elly De La Cruz");
    expect(card.listingTitle).toContain("#50");
    expect(card.listingTitle).toContain("RC");

    expect(card.listingDescription).toBeTruthy();
    expect(card.listingDescription).toContain("Elly De La Cruz");
    expect(card.listingDescription).toContain("Rookie Card");
  });

  test("re-committing an already-existing card number does NOT regenerate/overwrite an operator-edited listingTitle", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const { variantTypeId, sportId } = await seedVariantTypeUnderChromeSet(t);

    const commitCard = () =>
      asAdmin.action(api.selectorOptions.commitCardChecklist, {
        selectorOptionId: variantTypeId,
        sportId,
        cards: [
          {
            cardNumber: "50",
            cardName: "Elly De La Cruz",
            team: undefined,
            teams: [],
            players: ["Elly De La Cruz"],
            attributes: [],
            isRookie: false,
            isRelic: false,
            printRun: undefined,
            autographType: undefined,
            cardVariation: undefined,
            platformData: { bsc: { ref: "bsc-50" } },
            unmatched: undefined,
          },
        ],
      });

    // First commit — inserts the row and generates its listingTitle.
    await commitCard();
    const firstPass = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantTypeId))
        .collect(),
    );
    expect(firstPass).toHaveLength(1);
    const cardId = firstPass[0]._id;
    expect(firstPass[0].listingTitle).toBeTruthy();

    // Operator manually overrides the generated title.
    await asAdmin.mutation(api.selectorOptions.updateCard, {
      id: cardId,
      listingTitle: "My Custom Operator Title",
    });

    // Re-commit the SAME card number — e.g. a marketplace re-sync. The
    // existing-row patch branch in commitCardChecklist never writes
    // listingTitle/listingDescription, so the operator's edit must survive.
    await commitCard();

    const secondPass = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantTypeId))
        .collect(),
    );
    expect(secondPass).toHaveLength(1);
    expect(secondPass[0]._id).toBe(cardId);
    expect(secondPass[0].listingTitle).toBe("My Custom Operator Title");
  });

  // NEO-101 — the insert branch records that the generator had to CUT the
  // title's core, because nothing downstream can re-derive it: the stored row
  // carries neither the player names (they are behind `playerIds`) nor the set
  // name (an ancestor walk), so "did the core fit?" is not a question the row
  // can answer about itself. See `cardChecklist.listingTitleTruncated`.
  test("a title that lost a first name writes listingTitleTruncated: true (NEO-535)", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const { variantTypeId, sportId } = await seedVariantTypeUnderChromeSet(t);

    const hugeName =
      "An Absurdly Long Player Full Name That Alone Exceeds The Entire Title Budget";
    await asAdmin.mutation(api.players.findOrCreate, { name: hugeName, sportId });

    // NEO-220: `players.findOrCreate` schedules a Wikidata enrichment on its
    // insert branch, and convex-test runs a scheduled function in the
    // background without waiting for it — a test that returns while it is
    // still running races the worker teardown (see drain-scheduled.ts).
    // Drained HERE rather than at the end of the test: the commit below
    // schedules its own BSC team backfill, and a later drain would pull that
    // outbound call forward instead of leaving it exactly as it was.
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [
        {
          cardNumber: "99999",
          cardName: hugeName,
          team: undefined,
          teams: [],
          players: [hugeName],
          attributes: [],
          isRookie: false,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: { bsc: { ref: "bsc-99999" } },
          unmatched: undefined,
        },
      ],
    });

    const [card] = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantTypeId))
        .collect(),
    );

    // NEO-535: the number and the first word "An" are cut; the rest of the
    // name is never cut, so the title STOPs over the cap. The flag puts the
    // card on the Card titles step for the first name; the length raises
    // `titleOverLimit` besides. No ellipsis, nothing sliced.
    expect(card.listingTitleTruncated).toBe(true);
    expect(card.listingTitle).toBe(
      "2024 Topps Chrome Absurdly Long Player Full Name That Alone Exceeds The Entire Title Budget",
    );
    expect(card.listingTitle!.length).toBeGreaterThan(80);
    expect(card.listingTitle).not.toContain("…");
  });

  test("a card whose core fits omits listingTitleTruncated entirely", async () => {
    // Absent, not `false`: the mean real title is 34 characters, so this is
    // the overwhelming majority of rows and they should carry no field at all.
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const { variantTypeId, sportId } = await seedVariantTypeUnderChromeSet(t);
    await asAdmin.mutation(api.players.findOrCreate, {
      name: "Elly De La Cruz",
      sportId,
    });

    // NEO-220: `players.findOrCreate` schedules a Wikidata enrichment on its
    // insert branch, and convex-test runs a scheduled function in the
    // background without waiting for it — a test that returns while it is
    // still running races the worker teardown (see drain-scheduled.ts).
    // Drained HERE rather than at the end of the test: the commit below
    // schedules its own BSC team backfill, and a later drain would pull that
    // outbound call forward instead of leaving it exactly as it was.
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [
        {
          cardNumber: "50",
          cardName: "Elly De La Cruz",
          team: undefined,
          teams: [],
          players: ["Elly De La Cruz"],
          attributes: [],
          isRookie: false,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: { bsc: { ref: "bsc-50" } },
          unmatched: undefined,
        },
      ],
    });

    const [card] = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantTypeId))
        .collect(),
    );
    expect(card.listingTitleTruncated).toBeUndefined();
  });

  // NEO-101 — the packed title. Team names are resolved ONCE per commit in the
  // prelude (`teamNameById`, alongside `playerNameById`) rather than per card
  // in the chunk, which would have been one `db.get` per team per card; the
  // sport value the chunk already carries for the SKU prefix doubles as the
  // title's last fill token.
  test("team name and sport reach the stored title on a fresh commit", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const { variantTypeId, sportId } = await seedVariantTypeUnderChromeSet(t);
    await asAdmin.mutation(api.players.findOrCreate, {
      name: "Julio Rodriguez",
      sportId,
    });
    await asAdmin.mutation(api.teams.findOrCreate, {
      name: "Seattle Mariners",
      sportId,
    });

    // NEO-220: `players.findOrCreate` schedules a Wikidata enrichment on its
    // insert branch, and convex-test runs a scheduled function in the
    // background without waiting for it — a test that returns while it is
    // still running races the worker teardown (see drain-scheduled.ts).
    // Drained HERE rather than at the end of the test: the commit below
    // schedules its own BSC team backfill, and a later drain would pull that
    // outbound call forward instead of leaving it exactly as it was.
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [
        {
          cardNumber: "12",
          cardName: "Julio Rodriguez",
          team: undefined,
          teams: ["Seattle Mariners"],
          players: ["Julio Rodriguez"],
          attributes: ["RC"],
          isRookie: true,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: { bsc: { ref: "bsc-12" } },
          unmatched: undefined,
        },
      ],
    });

    const [card] = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantTypeId))
        .collect(),
    );

    expect(card.listingTitle).toBe(
      "2024 Topps Chrome Base Julio Rodriguez #12 RC Seattle Mariners Rookie Baseball",
    );
    // The old generator stopped at 37 characters here. Sold listings average
    // 70; this is the whole point of the change.
    expect(card.listingTitle!.length).toBeGreaterThanOrEqual(60);
    expect(card.listingTitle!.length).toBeLessThanOrEqual(80);
    expect(card.listingDescription).toContain("Team: Seattle Mariners.");
  });

  // NEO-101 — `cardVariation` reaches the generated title and description
  // VERBATIM. Before this ticket the generator ignored the field entirely, so
  // a synced variation card titled identically to its parent apart from the
  // card number — losing the one word a buyer was most likely searching for.
  test("cardVariation reaches the generated title and description", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const { variantTypeId, sportId } = await seedVariantTypeUnderChromeSet(t);
    await asAdmin.mutation(api.players.findOrCreate, {
      name: "Julio Rodriguez",
      sportId,
    });

    // NEO-220: `players.findOrCreate` schedules a Wikidata enrichment on its
    // insert branch, and convex-test runs a scheduled function in the
    // background without waiting for it — a test that returns while it is
    // still running races the worker teardown (see drain-scheduled.ts).
    // Drained HERE rather than at the end of the test: the commit below
    // schedules its own BSC team backfill, and a later drain would pull that
    // outbound call forward instead of leaving it exactly as it was.
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [
        {
          cardNumber: "300b",
          cardName: "Julio Rodriguez",
          team: undefined,
          teams: [],
          players: ["Julio Rodriguez"],
          attributes: [],
          isRookie: false,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: "Image Variation",
          platformData: { bsc: { ref: "bsc-300b" } },
          unmatched: undefined,
        },
      ],
    });

    const [card] = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantTypeId))
        .collect(),
    );
    // NEO-693 (Jason, 2026-11-29): a variation is never built with the Base
    // word. NEO-1099 (NEO-1015): a name that says "Variation" has no
    // "Variation:" label in the title.
    expect(card.listingTitle).toBe(
      "2024 Topps Chrome Julio Rodriguez #300b Image Variation Baseball",
    );
    // Once, not twice: `deriveCardObservedFeatures` also copies cardVariation
    // into `features.parallelName`; a parallel that IS the variation is stated
    // as the variation only (NEO-535 gives it its own line).
    expect(card.listingDescription).toBe(
      "2024 Topps Chrome card of Julio Rodriguez, #300b.\nVariation: Image Variation.\nSport: Baseball.",
    );
    expect(card.listingDescription!.split("Image Variation")).toHaveLength(2);
  });
});

describe("commitCardChecklist wires up BSC per-card team enrichment (NEO-90)", () => {
  // Same fixture shape as the listingTitle describe block above — just a
  // bare sport → variantType leaf (no setName features needed here).
  async function seedVariantType(t: ReturnType<typeof convexTest>) {
    return t.run(async (ctx) => {
      const sportId = await ctx.db.insert("selectorOptions", {
        level: "sport",
        value: "Baseball",
        sportConfig: {
          skuCode: "BB",
          league: "MLB",
          espn: { path: "baseball/mlb", leagueName: "Major League Baseball" },
          wikidata: { sportQid: "Q5369", hallOfFameQid: "Q1194380" },
        },
        platformData: {},
        children: [],
        lastUpdated: Date.now(),
      });
      const variantTypeId = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Base",
        platformData: {},
        parentId: sportId,
        children: [],
        lastUpdated: Date.now(),
      });
      await ctx.db.patch(sportId, { children: [variantTypeId] });
      return { variantTypeId, sportId };
    });
  }

  /**
   * NEO-236: a `teams` row the BSC resolution can LINK to.
   *
   * Inserted directly rather than through `teams.findOrCreate`, which schedules
   * a Wikidata enrichment — this suite asserts the exact list of fetched URLs,
   * so an extra scheduled lookup would show up as a phantom call.
   */
  async function seedTeam(
    t: ReturnType<typeof convexTest>,
    sportId: Id<"selectorOptions">,
    parts: { name: string; location?: string },
  ) {
    return t.run(async (ctx) =>
      ctx.db.insert("teams", {
        ...teamRowFields(parts),
        sportId,
        lastUpdated: Date.now(),
      }),
    );
  }

  // PR 451 (NEO-487): the commit queues the card on the `bscTeamPool` lane,
  // a workpool component convex-test cannot register. The pool's enqueue is
  // captured and the lane run by hand after the drain
  // (lib/testing/bsc-team-lane.ts); the item's pacing pause elapses in real
  // time.
  let lane: BscTeamLaneItem[] = [];
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    lane = captureBscTeamLane();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("a new card with a BSC ref and no team is LINKED to the team BSC names", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const { variantTypeId, sportId } = await seedVariantType(t);

    // NEO-236: the queue links, it does not create. So the team has to already
    // exist for this card to acquire one — and it is seeded SPLIT, because the
    // string BSC returns is the whole name and a split row still has to match
    // it (the dedup key is token-sorted over the composed name).
    const redsId = await seedTeam(t, sportId, {
      location: "Cincinnati",
      name: "Reds",
    });

    // NEO-188: RECORD the URLs and assert after the drain, rather than calling
    // expect() inside the stub. `fetchBscCardTeamNameRaw` wraps its fetch in a
    // try/catch, so an assertion that throws in here is swallowed by the code
    // under test — the failure then reappears as a confusing downstream
    // expectation miss, or is lost entirely.
    const fetchedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      (async (url: string | URL | Request) => {
        fetchedUrls.push(String(url));
        return new Response(JSON.stringify({ teamName: "Cincinnati Reds" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as unknown as typeof fetch,
    );

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [
        {
          cardNumber: "50",
          cardName: "Elly De La Cruz",
          team: undefined,
          teams: [], // no team recoverable from the bulk players/teams string
          players: ["Elly De La Cruz"],
          attributes: [],
          isRookie: true,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: { bsc: { ref: "bsc-50" } },
          unmatched: undefined,
        },
      ],
    });

    // Drain the commit's scheduled enqueue, then run the lane it fed.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await runBscTeamLane(t, lane);

    // The enrichment called BSC for THIS card and nothing else. Asserting the
    // exact call list (not just "contains") is what makes a stray request from
    // another test visible here instead of silently satisfying the match.
    expect(fetchedUrls).toEqual([
      "https://api-prod.buysportscards.com/marketplace/card/bsc-50/card-listing",
    ]);

    const cards = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantTypeId))
        .collect(),
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].teamOnCardIds).toEqual([redsId]);
    expect(cards[0].teamCheckDoneAt).toBeTypeOf("number");
    const teamRow = await t.run(async (ctx) => ctx.db.get(cards[0].teamOnCardIds![0]));
    expect(teamFullName(teamRow!)).toBe("Cincinnati Reds");
    // The existing row is reused, not duplicated by a second insert.
    const allTeams = await t.run(async (ctx) => ctx.db.query("teams").collect());
    expect(allTeams).toHaveLength(1);
  });

  test("...and when we hold no such team, nothing is created and the card is left for the operator", async () => {
    // NEO-236, the other half of link-or-leave. This path used to INSERT a
    // `teams` row from whatever string BSC's per-card endpoint returned: a
    // globally-shared row minted by a background queue, from a marketplace
    // string, with no operator in the loop. Creation takes Location + Name now
    // and a queue has neither, so the card is simply left teamless — which is
    // exactly what the attention walker's missing-team lane looks for.
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const { variantTypeId, sportId } = await seedVariantType(t);
    // Deliberately NO seedTeam call.

    const fetchedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      (async (url: string | URL | Request) => {
        fetchedUrls.push(String(url));
        return new Response(JSON.stringify({ teamName: "Cincinnati Reds" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as unknown as typeof fetch,
    );

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [
        {
          cardNumber: "50",
          cardName: "Elly De La Cruz",
          team: undefined,
          teams: [],
          players: ["Elly De La Cruz"],
          attributes: [],
          isRookie: true,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: { bsc: { ref: "bsc-50" } },
          unmatched: undefined,
        },
      ],
    });

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await runBscTeamLane(t, lane);

    // The lookup still HAPPENED — this is a miss, not a skip.
    expect(fetchedUrls).toEqual([
      "https://api-prod.buysportscards.com/marketplace/card/bsc-50/card-listing",
    ]);

    const cards = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantTypeId))
        .collect(),
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].teamOnCardIds ?? []).toEqual([]);
    // Stamped anyway, and that is the point: the answer came back and there is
    // nothing to point at. Leaving it unset would put the row back into
    // `enqueueBscTeamBackfill`'s scan and spend a live BSC request per pass to
    // re-learn the same string, forever.
    expect(cards[0].teamCheckDoneAt).toBeTypeOf("number");
    // Nothing minted from the marketplace string.
    const allTeams = await t.run(async (ctx) => ctx.db.query("teams").collect());
    expect(allTeams).toEqual([]);
  });

  test("a card whose team is already recoverable from the bulk fetch is NOT re-queued (fetch never called)", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const { variantTypeId, sportId } = await seedVariantType(t);

    // Only the BSC per-card lookup is under test here — this card's team
    // is already known, so THAT call must never happen. NEO-92: since
    // commitCardChecklist no longer auto-enriches newly-created entities
    // (Wikidata/ESPN lookups now happen pre-commit, during the review
    // wizard, only for names it doesn't already recognize), pre-seed
    // "Kansas City Royals" directly so it resolves to a real team id
    // without needing a batchId/decision — nothing besides the guarded BSC
    // endpoint should ever call fetch in this test.
    let bscFetchCalled = false;
    vi.stubGlobal(
      "fetch",
      (async (url: string | URL) => {
        if (String(url).includes("buysportscards.com")) {
          bscFetchCalled = true;
          throw new Error("BSC per-card fetch must not be called");
        }
        return new Response(null, { status: 500 });
      }) as unknown as typeof fetch,
    );

    await asAdmin.mutation(api.teams.findOrCreate, { name: "Kansas City Royals", sportId });

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [
        {
          cardNumber: "1",
          cardName: "Kansas City Royals TC",
          team: undefined,
          teams: ["Kansas City Royals"], // already resolved via BSC's bulk players field
          players: ["Kansas City Royals"],
          attributes: [],
          isRookie: false,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: { bsc: { ref: "bsc-1" } },
          unmatched: undefined,
        },
      ],
    });

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await runBscTeamLane(t, lane);
    expect(bscFetchCalled).toBe(false);

    const cards = await t.run(async (ctx) =>
      ctx.db
        .query("cardChecklist")
        .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", variantTypeId))
        .collect(),
    );
    expect(cards[0].teamOnCardIds).toHaveLength(1);
    // Never queued, so the enrichment marker is never touched.
    expect(cards[0].teamCheckDoneAt).toBeUndefined();
  });

  test("a card with no BSC ref at all is not queued for BSC enrichment (fetch never called)", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const { variantTypeId, sportId } = await seedVariantType(t);

    // Same scoping as the test above — "Some Player" isn't pre-seeded and
    // has no batchId/decision, so commitCardChecklist just leaves it
    // unresolved (no player row created, no fetch of any kind triggered).
    // Only the BSC card-listing endpoint is under test.
    let bscFetchCalled = false;
    vi.stubGlobal(
      "fetch",
      (async (url: string | URL) => {
        if (String(url).includes("buysportscards.com")) {
          bscFetchCalled = true;
          throw new Error("BSC per-card fetch must not be called");
        }
        return new Response(null, { status: 500 });
      }) as unknown as typeof fetch,
    );

    await asAdmin.action(api.selectorOptions.commitCardChecklist, {
      selectorOptionId: variantTypeId,
      sportId,
      cards: [
        {
          cardNumber: "1",
          cardName: "Some SportLots-only Card",
          team: undefined,
          teams: [],
          players: ["Some Player"],
          attributes: [],
          isRookie: false,
          isRelic: false,
          printRun: undefined,
          autographType: undefined,
          cardVariation: undefined,
          platformData: { sportlots: { ref: "sl-1" } }, // no bsc ref
          unmatched: undefined,
        },
      ],
    });

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await runBscTeamLane(t, lane);
    expect(bscFetchCalled).toBe(false);
  });
});

// ===========================================================================
// NEO-773 (security): a feature value is one short line
// ===========================================================================

describe("a free-text feature value is one line of at most 200 characters (NEO-773)", () => {
  const TOO_LONG = "Keep this to 200 characters or fewer.";
  const LINE_BREAK = "Keep this to one line: take out the line breaks.";

  test("setSelectorOptionFeature: 201 characters or a line break is refused and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);
    const write = (value: string) =>
      asAdmin.mutation(api.selectorOptions.setSelectorOptionFeature, {
        selectorOptionId: subtree.setNameId,
        key: "signedBy",
        value,
      });

    await expect(write("x".repeat(201))).rejects.toThrow(TOO_LONG);
    for (const value of ["one\ntwo", "one\r\ntwo", "one\rtwo"]) {
      await expect(write(value)).rejects.toThrow(LINE_BREAK);
    }
    const row = await t.run(async (ctx) => ctx.db.get(subtree.setNameId));
    expect(row!.features?.signedBy).toBeUndefined();

    // Exactly 200 goes through, as does a clear.
    await write("y".repeat(200));
    expect((await t.run(async (ctx) => ctx.db.get(subtree.setNameId)))!.features?.signedBy).toBe("y".repeat(200));
    await write("");
    expect((await t.run(async (ctx) => ctx.db.get(subtree.setNameId)))!.features).not.toHaveProperty("signedBy");
  });

  test("setCardFeature: the same two refusals; a normal value is saved", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);
    const write = (value: string) =>
      asAdmin.mutation(api.selectorOptions.setCardFeature, {
        cardChecklistId: subtree.cardIds[0],
        key: "language",
        value,
      });

    await expect(write("x".repeat(201))).rejects.toThrow(TOO_LONG);
    await expect(write("Spanish\nEnglish")).rejects.toThrow(LINE_BREAK);
    expect((await t.run(async (ctx) => ctx.db.get(subtree.cardIds[0])))!.features?.language).toBeUndefined();

    await write("Spanish");
    expect((await t.run(async (ctx) => ctx.db.get(subtree.cardIds[0])))!.features?.language).toBe("Spanish");
  });

  test("updateCard has no features argument: a full-replacement map is refused and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t, { cardFeaturesPerIndex: { 0: { language: "Spanish" } } });
    const before = await t.run(async (ctx) => ctx.db.get(subtree.cardIds[0]));

    // Cast: the argument no longer exists, which is the point.
    await expect(
      asAdmin.mutation(api.selectorOptions.updateCard, {
        id: subtree.cardIds[0],
        features: { signedBy: "a\nb" },
      } as never),
    ).rejects.toThrow();
    await expect(
      asAdmin.mutation(api.selectorOptions.updateCard, {
        id: subtree.cardIds[0],
        features: { signedBy: "x".repeat(5000) },
      } as never),
    ).rejects.toThrow();

    expect(await t.run(async (ctx) => ctx.db.get(subtree.cardIds[0]))).toEqual(before);
  });

  test("the length refusal comes before the value is validated, so a 5000-character invalid era is never echoed", async () => {
    const t = convexTest(schema, modules);
    const asAdmin = t.withIdentity(ADMIN_IDENTITY);
    const subtree = await seedSubtree(t);
    const huge = "Q".repeat(5000);

    const refusal = await asAdmin
      .mutation(api.selectorOptions.setSelectorOptionFeature, {
        selectorOptionId: subtree.sportId,
        key: "era",
        value: huge,
      })
      .then(
        () => null,
        (error: unknown) => error as Error,
      );
    expect(refusal).not.toBeNull();
    expect(refusal!.message).toContain(TOO_LONG);
    expect(refusal!.message).not.toContain("QQQQQ");
    expect(JSON.stringify((refusal as { data?: unknown }).data ?? "")).not.toContain("QQQQQ");
    expect((await t.run(async (ctx) => ctx.db.get(subtree.sportId)))!.features?.era).toBeUndefined();
  });
});
