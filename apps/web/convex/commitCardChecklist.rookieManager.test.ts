/**
 * NEO-715 — what `commitCardChecklist` does with a checklist's rookie and
 * manager claims, through the real commit chunk (a hand-kept validator copy
 * that misses `isManager` refuses here).
 *
 *  - `isRookie` (the flag a marketplace's RC also sets) is born as the RC chip
 *    and `isManager` as the MGR chip, on a NEW card only, once, whatever case
 *    the attributes already hold.
 *  - A card that already exists is never touched by either.
 *  - The preview, title and diff reads accept a card carrying `isManager`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { Doc, Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";
import { teamRowFields } from "./lib/teamRow";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    (async (url: string | URL) => {
      throw new Error(`this test file must not reach the network: ${String(url)}`);
    }) as unknown as typeof fetch,
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN_IDENTITY = {
  subject: "admin_rookie_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_rookie_001",
  name: "Admin User",
  role: "admin",
};

type T = ReturnType<typeof convexTest>;

async function seedTree(t: T): Promise<{ sportId: Id<"selectorOptions">; leafId: Id<"selectorOptions"> }> {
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
      value: "Test Set",
      platformData: {},
      features: { manufacturer: "Topps", season: "2024" },
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    const leafId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Base",
      platformData: {},
      features: { manufacturer: "Topps", season: "2024" },
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
    return { sportId, leafId };
  });
}

function card(opts: {
  cardNumber: string;
  bscRef?: string;
  isRookie?: boolean;
  isManager?: boolean;
  attributes?: string[];
  applyFields?: string[];
  baseVersion?: number;
}) {
  return {
    cardNumber: opts.cardNumber,
    cardName: `Card ${opts.cardNumber}`,
    teams: [] as string[],
    players: [] as string[],
    platformData: opts.bscRef !== undefined ? { bsc: { ref: opts.bscRef } } : {},
    ...(opts.isRookie ? { isRookie: true } : {}),
    ...(opts.isManager ? { isManager: true } : {}),
    ...(opts.attributes ? { attributes: opts.attributes } : {}),
    ...(opts.applyFields ? { applyFields: opts.applyFields } : {}),
    ...(opts.baseVersion !== undefined ? { baseVersion: opts.baseVersion } : {}),
  };
}

const commit = (
  t: T,
  sportId: Id<"selectorOptions">,
  leafId: Id<"selectorOptions">,
  cards: ReturnType<typeof card>[],
) =>
  t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.commitCardChecklist, {
    selectorOptionId: leafId,
    sportId,
    cards,
  });

async function rowsByNumber(t: T, leafId: Id<"selectorOptions">): Promise<Map<string, Doc<"cardChecklist">>> {
  const rows = await t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))
      .collect(),
  );
  return new Map(rows.map((r) => [r.cardNumber, r]));
}

async function settle(t: T) {
  await drainScheduled(t);
  await cancelScheduled(t);
}

describe("commitCardChecklist: the RC and MGR chips from a checklist's claims", () => {
  test("a new card the checklist called a manager is born with MGR; a rookie with RC; both with both", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);

    await commit(t, sportId, leafId, [
      card({ cardNumber: "1", isManager: true }),
      card({ cardNumber: "2", isRookie: true }),
      card({ cardNumber: "3", isRookie: true, isManager: true }),
      card({ cardNumber: "4" }),
    ]);

    const rows = await rowsByNumber(t, leafId);
    expect(rows.get("1")!.attributes).toEqual(["MGR"]);
    expect(rows.get("2")!.attributes).toEqual(["RC"]);
    expect([...rows.get("3")!.attributes!].sort()).toEqual(["MGR", "RC"]);
    expect(rows.get("4")!.attributes ?? []).toEqual([]);
    await settle(t);
  });

  test("is a chip only: no typed column and no feature key is written", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);

    await commit(t, sportId, leafId, [card({ cardNumber: "1", isRookie: true, isManager: true })]);

    const row = (await rowsByNumber(t, leafId)).get("1")! as Record<string, unknown>;
    expect(row.isManager).toBeUndefined();
    expect(row.isRookie).toBeUndefined();
    expect(row.features ?? {}).not.toHaveProperty("isManager");
    await settle(t);
  });

  test("a marketplace that also says RC gives one RC chip, in any case", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);

    await commit(t, sportId, leafId, [
      card({ cardNumber: "1", isRookie: true, attributes: ["RC"] }),
      card({ cardNumber: "2", isRookie: true, attributes: ["rc", "MGR"], isManager: true }),
    ]);

    const rows = await rowsByNumber(t, leafId);
    expect(rows.get("1")!.attributes).toEqual(["RC"]);
    expect(rows.get("2")!.attributes).toEqual(["rc", "MGR"]);
    await settle(t);
  });

  test("an existing card is untouched by a later checklist's claims, even when its fields are applied", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await commit(t, sportId, leafId, [card({ cardNumber: "1", bscRef: "B1" })]);
    const before = (await rowsByNumber(t, leafId)).get("1")!;

    await commit(t, sportId, leafId, [
      card({
        cardNumber: "1",
        bscRef: "B1",
        isRookie: true,
        isManager: true,
        applyFields: ["cardName"],
        baseVersion: before.lastUpdated,
      }),
    ]);

    const after = (await rowsByNumber(t, leafId)).get("1")!;
    expect(after._id).toBe(before._id);
    expect(after.attributes ?? []).not.toContain("MGR");
    expect(after.attributes ?? []).not.toContain("RC");
    await settle(t);
  });

  test("a chip the operator already has is kept when a re-sync says nothing", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    await commit(t, sportId, leafId, [card({ cardNumber: "1", bscRef: "B1", isRookie: true, isManager: true })]);

    await commit(t, sportId, leafId, [card({ cardNumber: "1", bscRef: "B1" })]);

    expect([...(await rowsByNumber(t, leafId)).get("1")!.attributes!].sort()).toEqual(["MGR", "RC"]);
    await settle(t);
  });
});

describe("a card carrying isManager is accepted by the reads that take the whole card", () => {
  test("resolveChecklistEntities and diffChecklistAgainstExisting take isRookie and isManager", async () => {
    const t = convexTest(schema, modules);
    const { sportId, leafId } = await seedTree(t);
    const cards = [card({ cardNumber: "1", isRookie: true, isManager: true })];

    const resolved = await t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.resolveChecklistEntities, {
      selectorOptionId: leafId,
      sportId,
      cards,
    });
    expect(resolved).toBeDefined();

    const diff = await t.withIdentity(ADMIN_IDENTITY).query(api.selectorOptions.diffChecklistAgainstExisting, {
      selectorOptionId: leafId,
      cards,
    });
    expect(diff.cards[0].bucket).toBe("new");
    await settle(t);
  });
});
