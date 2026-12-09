/**
 * NEO-608 — `ensureBrandRows`: `ensureBrandRow` for a list of names in one
 * transaction. The Sets sync's known-brand pre-pass calls it once instead of
 * once per brand, so what is pinned here is EQUIVALENCE: the same rows and the
 * same `{ id, created, setNamePrefix }` answers, in the same order, as N
 * sequential `ensureBrandRow` calls. Lives at the convex/ root for the
 * `import.meta.glob` reason in `bscTeamEnrichmentQueue.test.ts`.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function seedYear(t: T) {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "year",
      value: "1997",
      platformData: {},
      features: { sport: "Hockey" },
      children: [],
      lastUpdated: 1,
    }),
  );
}

async function seedBrand(
  t: T,
  yearId: Id<"selectorOptions">,
  value: string,
  over: Record<string, unknown> = {},
) {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "manufacturer",
      value,
      platformData: {},
      parentId: yearId,
      children: [],
      lastUpdated: 1,
      ...over,
    }),
  );
}

/** The year's brand rows by name, with the run-specific bits taken out. */
async function brandsUnder(t: T, yearId: Id<"selectorOptions">) {
  return t.run(async (ctx) => {
    const rows = await ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) =>
        q.eq("level", "manufacturer").eq("parentId", yearId),
      )
      .collect();
    const year = await ctx.db.get(yearId);
    return {
      rows: rows
        .map((r) => ({
          value: r.value,
          platformData: r.platformData,
          metadata: r.metadata,
          features: r.features,
          children: r.children,
        }))
        .sort((a, b) => a.value.localeCompare(b.value)),
      // Every row minted joined the year's `children` cache.
      yearChildren: year?.children?.length ?? 0,
      minted: rows.filter((r) => r.metadata?.setNamePrefix === r.value).length,
    };
  });
}

const NAMES = ["Topps", "Bowman", "Upper Deck", "Fleer", "Topps", "Score"];

describe("ensureBrandRows (NEO-608)", () => {
  test("gives the same rows and answers as one ensureBrandRow call per name, in order", async () => {
    const single = convexTest(schema, modules);
    const singleYear = await seedYear(single);
    const batch = convexTest(schema, modules);
    const batchYear = await seedYear(batch);
    // A pre-existing brand, so the list mixes adopted and minted rows.
    await seedBrand(single, singleYear, "Fleer", {
      metadata: { setNamePrefix: "Fleer Corp" },
    });
    await seedBrand(batch, batchYear, "Fleer", {
      metadata: { setNamePrefix: "Fleer Corp" },
    });

    const oneByOne = [];
    for (const name of NAMES) {
      oneByOne.push(
        await single.mutation(internal.selectorOptions.ensureBrandRow, {
          yearId: singleYear,
          name,
        }),
      );
    }
    const together = await batch.mutation(
      internal.selectorOptions.ensureBrandRows,
      { yearId: batchYear, names: NAMES },
    );

    const strip = (r: { created: boolean; setNamePrefix?: string; id: unknown }) => ({
      hasId: r.id !== null,
      created: r.created,
      setNamePrefix: r.setNamePrefix,
    });
    expect(together.map(strip)).toEqual(oneByOne.map(strip));
    // The repeated "Topps" is found, not minted twice.
    expect(together[4].id).toBe(together[0].id);
    expect(together[4].created).toBe(false);
    expect(await brandsUnder(batch, batchYear)).toEqual(
      await brandsUnder(single, singleYear),
    );
    const after = await brandsUnder(batch, batchYear);
    // Five distinct names, one adopted: four minted rows, all in the cache.
    expect(after.yearChildren).toBe(4);
  });

  test("a rerun is idempotent: the same ids, created false, nothing new", async () => {
    const t = convexTest(schema, modules);
    const yearId = await seedYear(t);

    const first = await t.mutation(internal.selectorOptions.ensureBrandRows, {
      yearId,
      names: NAMES,
    });
    const before = await brandsUnder(t, yearId);
    const second = await t.mutation(internal.selectorOptions.ensureBrandRows, {
      yearId,
      names: NAMES,
    });

    expect(second.map((r) => r.id)).toEqual(first.map((r) => r.id));
    expect(second.every((r) => r.created === false)).toBe(true);
    expect(await brandsUnder(t, yearId)).toEqual(before);
  });

  test("null for a name the year's Unknown row already wears, the rest still filed", async () => {
    const t = convexTest(schema, modules);
    const yearId = await seedYear(t);
    await seedBrand(t, yearId, "Bowman", { metadata: { isBrandUnknown: true } });

    const out = await t.mutation(internal.selectorOptions.ensureBrandRows, {
      yearId,
      names: ["Topps", "Bowman", "Fleer"],
    });

    expect(out[0].created).toBe(true);
    expect(out[1]).toEqual({ id: null, created: false });
    expect(out[2].created).toBe(true);
    const brands = (await brandsUnder(t, yearId)).rows.map((r) => r.value);
    expect(brands).toEqual(["Bowman", "Fleer", "Topps"]);
  });

  test("an empty list does nothing", async () => {
    const t = convexTest(schema, modules);
    const yearId = await seedYear(t);
    expect(
      await t.mutation(internal.selectorOptions.ensureBrandRows, {
        yearId,
        names: [],
      }),
    ).toEqual([]);
    expect((await brandsUnder(t, yearId)).rows).toEqual([]);
  });
});
