/**
 * NEO-714 (Jason, 2026-12-01) — `unnumberedPrintRun` through
 * `commitCardChecklist`: born on an insert; on a re-sync it only FILLS an empty
 * field and never overwrites (invariant 3). NEO-797 (Jason: "Show it with a
 * checkbox"): the fill is a reviewed NEO-203 content field, written only when
 * the operator ticks it (`applyFields`, a fresh `baseVersion`). It is never
 * `printRun`.
 *
 * Fixture conventions mirror `commitCardChecklist.resync.test.ts`.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { cancelScheduled, drainScheduled } from "../lib/testing/drain-scheduled";

const SRC = readFileSync(join(import.meta.dirname, "selectorOptions.ts"), "utf8");

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN_IDENTITY = {
  subject: "admin_pr_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_pr_001",
  name: "Admin User",
  role: "admin",
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    (async (url: string | URL) => {
      throw new Error(`NEO-714: this test file must not reach the network: ${String(url)}`);
    }) as unknown as typeof fetch,
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function seedTree(t: ReturnType<typeof convexTest>) {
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
      platformData: { bsc: { b0: "set-primary" } },
      features: { manufacturer: "Topps", season: "2024" },
      parentId: setNameId,
      children: [],
      lastUpdated: Date.now(),
    });
    return { sportId, leafId };
  });
}

function card(opts: {
  cardNumber?: string;
  cardName?: string;
  unnumberedPrintRun?: number;
  printRun?: number;
  applyFields?: string[];
  baseVersion?: number;
}) {
  return {
    cardNumber: opts.cardNumber ?? "1",
    cardName: opts.cardName ?? "Shohei Ohtani",
    team: undefined,
    teams: [],
    players: [],
    attributes: [],
    printRun: opts.printRun,
    unnumberedPrintRun: opts.unnumberedPrintRun,
    platformData: { bsc: { ref: "bsc-1", setId: "set-primary" } },
    applyFields: opts.applyFields,
    baseVersion: opts.baseVersion,
  };
}

async function rows(t: ReturnType<typeof convexTest>, leafId: Id<"selectorOptions">) {
  return t.run(async (ctx) =>
    ctx.db
      .query("cardChecklist")
      .withIndex("by_selector_option", (q) => q.eq("selectorOptionId", leafId))
      .collect(),
  );
}

async function commit(
  t: ReturnType<typeof convexTest>,
  ids: { sportId: Id<"selectorOptions">; leafId: Id<"selectorOptions"> },
  cards: ReturnType<typeof card>[],
) {
  const result = await t.withIdentity(ADMIN_IDENTITY).action(api.selectorOptions.commitCardChecklist, {
    selectorOptionId: ids.leafId,
    sportId: ids.sportId,
    cards,
  });
  await drainScheduled(t);
  await cancelScheduled(t);
  return result;
}

describe("commitCardChecklist — unnumberedPrintRun (NEO-714)", () => {
  test("an insert is born with it, titled 'PR 25812', and never as printRun", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await commit(t, ids, [card({ unnumberedPrintRun: 25812 })]);

    const [row] = await rows(t, ids.leafId);
    expect(row.unnumberedPrintRun).toBe(25812);
    expect(row.printRun).toBeUndefined();
    expect(row.listingTitle).toContain("PR 25812");
    expect(row.listingTitle).not.toMatch(/\/\d/);
    expect(row.listingDescription).not.toContain("Serial numbered");
  });

  test("a card that brings none is born without the field", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await commit(t, ids, [card({})]);
    const [row] = await rows(t, ids.leafId);
    expect(row).not.toHaveProperty("unnumberedPrintRun");
  });

  test.each([-5, 2.5, 1_000_001, 0])(
    "a client-sent %s is not a print run: the card is born without the field",
    async (bad) => {
      const t = convexTest(schema, modules);
      const ids = await seedTree(t);
      await commit(t, ids, [card({ unnumberedPrintRun: bad })]);
      const [row] = await rows(t, ids.leafId);
      expect(row).toBeDefined();
      expect(row).not.toHaveProperty("unnumberedPrintRun");
      expect(row.listingTitle ?? "").not.toContain("PR ");
    },
  );

  test("a re-sync with no applyFields does not fill an empty field", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await commit(t, ids, [card({})]);
    expect((await rows(t, ids.leafId))[0].unnumberedPrintRun).toBeUndefined();

    await commit(t, ids, [card({ unnumberedPrintRun: 25812 })]);
    const after = await rows(t, ids.leafId);
    expect(after).toHaveLength(1);
    expect(after[0].unnumberedPrintRun).toBeUndefined();
  });

  test("a re-sync FILLS an empty field when the operator ticks it, on a fresh baseVersion", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await commit(t, ids, [card({})]);
    const [inserted] = await rows(t, ids.leafId);

    await commit(t, ids, [
      card({
        unnumberedPrintRun: 25812,
        applyFields: ["unnumberedPrintRun"],
        baseVersion: inserted.lastUpdated,
      }),
    ]);
    const after = await rows(t, ids.leafId);
    expect(after).toHaveLength(1);
    expect(after[0].unnumberedPrintRun).toBe(25812);
  });

  test("a ticked fill on a stale baseVersion writes nothing", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await commit(t, ids, [card({})]);
    const [inserted] = await rows(t, ids.leafId);

    await commit(t, ids, [
      card({
        unnumberedPrintRun: 25812,
        applyFields: ["unnumberedPrintRun"],
        baseVersion: inserted.lastUpdated - 1,
      }),
    ]);
    expect((await rows(t, ids.leafId))[0].unnumberedPrintRun).toBeUndefined();
  });

  // The wire card is the client's: a ticked fill is written by the commit
  // transaction (`commitCardChecklist` -> the re-sync arm), so that is the
  // layer under test, entered through the public action like the test above.
  test.each([-5, 2.5, 1_000_001, 0])(
    "a ticked fill of an invalid %s writes nothing and leaves the run empty",
    async (bad) => {
      const t = convexTest(schema, modules);
      const ids = await seedTree(t);
      await commit(t, ids, [card({})]);
      const [inserted] = await rows(t, ids.leafId);

      await commit(t, ids, [
        card({
          unnumberedPrintRun: bad,
          applyFields: ["unnumberedPrintRun"],
          baseVersion: inserted.lastUpdated,
        }),
      ]);
      const after = await rows(t, ids.leafId);
      expect(after).toHaveLength(1);
      expect(after[0].unnumberedPrintRun).toBeUndefined();
    },
  );

  test("a re-sync without applyFields never overwrites an existing value", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await commit(t, ids, [card({ unnumberedPrintRun: 25812 })]);

    await commit(t, ids, [card({ unnumberedPrintRun: 500 })]);
    expect((await rows(t, ids.leafId))[0].unnumberedPrintRun).toBe(25812);
  });

  test("a re-sync that carries none leaves an operator's value alone", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await commit(t, ids, [card({})]);
    const [inserted] = await rows(t, ids.leafId);
    await t.run(async (ctx) => ctx.db.patch(inserted._id, { unnumberedPrintRun: 7000 }));

    await commit(t, ids, [card({})]);
    expect((await rows(t, ids.leafId))[0].unnumberedPrintRun).toBe(7000);
  });

  test("naming it in applyFields still never overwrites a stored value (fill-only)", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await commit(t, ids, [card({ unnumberedPrintRun: 25812 })]);
    const [inserted] = await rows(t, ids.leafId);

    await commit(t, ids, [
      card({
        unnumberedPrintRun: 500,
        applyFields: ["unnumberedPrintRun", "cardName"],
        baseVersion: inserted.lastUpdated,
      }),
    ]);
    expect((await rows(t, ids.leafId))[0].unnumberedPrintRun).toBe(25812);
  });

  test("a numbered run and an unnumbered one are two facts: a re-sync fills one and leaves the other", async () => {
    const t = convexTest(schema, modules);
    const ids = await seedTree(t);
    await commit(t, ids, [card({ printRun: 99 })]);
    const [inserted] = await rows(t, ids.leafId);

    await commit(t, ids, [
      card({
        printRun: 5,
        unnumberedPrintRun: 25812,
        applyFields: ["unnumberedPrintRun"],
        baseVersion: inserted.lastUpdated,
      }),
    ]);
    const [row] = await rows(t, ids.leafId);
    expect(row.printRun).toBe(99);
    expect(row.unnumberedPrintRun).toBe(25812);
  });

  test("pin: it is one of the NEO-203 content fields the review diff offers", () => {
    const start = SRC.indexOf("const NB_CONTENT_FIELDS = [");
    expect(start).toBeGreaterThan(-1);
    const fields = SRC.slice(start, SRC.indexOf("] as const", start));
    expect(fields).toContain('"printRun"');
    expect(fields).toContain("unnumberedPrintRun");
  });
});
