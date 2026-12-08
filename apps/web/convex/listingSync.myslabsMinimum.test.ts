/**
 * NEO-749 (B6) — the one MySlabs summary line on Sync status ("N cards under
 * your $X MySlabs minimum") needs X: Sync status carries the owner's minimum
 * (cents) beside `belowMinimum`, MySlabs only, and only while some card is
 * under it.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { seedCollectionCatalog } from "../lib/testing/collection-fixture";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ME = { subject: "collector_myslabs_minimum" };
const NOW = 1_700_000_000_000;

beforeEach(() => {
  vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.stubEnv("TESTING_RESET_SECRET", "");
});
afterEach(() => vi.unstubAllEnvs());

async function setup(belowMinimum: number | undefined, minimumCents?: number) {
  const t = convexTest(schema, modules);
  const fx = await seedCollectionCatalog(t);
  await t.run(async (ctx) => {
    await ctx.db.insert("marketplaceListingStates", { ownerId: ME.subject, platform: "myslabs", listingStartedAt: NOW, lastUpdated: NOW });
    await ctx.db.insert("marketplaceListingSyncs", {
      ownerId: ME.subject,
      variantId: fx.baseId,
      platform: "myslabs",
      status: "idle",
      problems: [],
      conditionsPushed: [],
      ...(belowMinimum !== undefined ? { belowMinimum } : {}),
      lastUpdated: NOW,
    });
    if (minimumCents !== undefined) {
      await ctx.db.insert("myslabsSellerSettings", { ownerId: ME.subject, minimumCents, lastUpdated: NOW });
    }
  });
  return t.withIdentity(ME);
}

const myslabsOf = async (me: Awaited<ReturnType<typeof setup>>) =>
  (await me.query(api.listingSync.syncStatus, {})).platforms.find((p) => p.platform === "myslabs");

describe("Sync status carries the minimum beside the below-minimum count", () => {
  test("the default $10 when the owner never set one", async () => {
    const mySlabs = await myslabsOf(await setup(3));
    expect(mySlabs).toMatchObject({ belowMinimum: 3, minimumCents: 1000 });
  });

  test("the owner's own minimum", async () => {
    expect(await myslabsOf(await setup(2, 2550))).toMatchObject({ belowMinimum: 2, minimumCents: 2550 });
  });

  test("nothing under the minimum: neither key is sent", async () => {
    const mySlabs = await myslabsOf(await setup(undefined, 2550));
    expect(mySlabs).toBeDefined();
    expect("belowMinimum" in mySlabs!).toBe(false);
    expect("minimumCents" in mySlabs!).toBe(false);
  });
});
