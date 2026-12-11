/**
 * NEO-787 — a container whose count was never kept and cannot be counted by
 * hand within the page's budget stays unknown: the stat is partial ("N+") and
 * adds nothing for it. The budget is lowered here with a module mock, so this
 * lives apart from `adminUsage.test.ts`.
 */
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

vi.mock("./collection", async (importOriginal) => {
  const original = await importOriginal<typeof import("./collection")>();
  return {
    ...original,
    get MAX_CONTAINER_RECOUNT_LINES() {
      return 1;
    },
  };
});

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("compute past the recount budget", () => {
  test("an uncounted binder the budget cannot cover makes the collection stat partial, and adds nothing", async () => {
    const t = convexTest(schema, modules);
    const fx = await seedCollectionCatalog(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("collectionContainers", {
        ownerId: "u1",
        kind: "binder",
        name: "Mets",
        count: { copies: 3, lines: 1 },
        lastUpdated: 0,
      });
      const loose = await ctx.db.insert("collectionContainers", { ownerId: "u1", kind: "binder", name: "Loose", lastUpdated: 0 });
      for (let slot = 0; slot < 3; slot++) {
        await ctx.db.insert("collectionCopies", {
          ownerId: "u1",
          cardId: fx.gooden1,
          variantId: fx.baseId,
          setId: fx.setId,
          homeId: loose,
          slot,
          quantity: 1,
          lastUpdated: 0,
          addedAt: 1,
        });
      }
    });
    vi.stubEnv("CLERK_SECRET_KEY", "sk_test");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify([{ id: "u1", created_at: 1, public_metadata: {} }]), { status: 200 })),
    );
    await t.action(internal.adminUsage.compute, {});
    const [row] = await t.run((ctx) => ctx.db.query("usageSnapshots").collect());
    expect(row.everyone.collection).toEqual({ total: 3, new7d: 0, partial: true, daily: [0, 0, 0, 0, 0, 0, 0] });
    expect(row.everyone.inventory.partial).toBe(false);
  });
});
