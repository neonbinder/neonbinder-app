/**
 * NEO-771 — the armed, id-keyed write of `sportConfig.managingStintLabel` onto
 * an existing sport row.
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

const SENTINEL = 1_000_000;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type T = ReturnType<typeof convexTest>;

async function seedSport(t: T, label?: string): Promise<Id<"selectorOptions">> {
  return t.run((ctx) =>
    ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Football",
      platformData: {},
      children: [],
      sportConfig: {
        skuCode: "FB",
        league: "NFL",
        ...(label !== undefined ? { managingStintLabel: label } : {}),
      },
      lastUpdated: SENTINEL,
    }),
  );
}

const rowOf = (t: T, id: Id<"selectorOptions">) => t.run((ctx) => ctx.db.get(id));

const run = (t: T, args: { sportId: Id<"selectorOptions">; label: string; confirm?: string }) =>
  t.mutation(internal.setSportManagingStintLabel.run, args);

describe("setSportManagingStintLabel", () => {
  test("a dry run reports before and after and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const report = await run(t, { sportId, label: "Head coach" });
    expect(report).toMatchObject({ armed: false, before: null, after: "Head coach", changes: true });
    expect(report.message).toMatch(/^Dry run/);
    const row = await rowOf(t, sportId);
    expect(row?.sportConfig).toEqual({ skuCode: "FB", league: "NFL" });
    expect(row?.lastUpdated).toBe(SENTINEL);
  });

  test("the confirm token on an unarmed deployment is refused and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const report = await run(t, { sportId, label: "Head coach", confirm: "SET_LABEL" });
    expect(report.armed).toBe(false);
    expect(report.message).toMatch(/^Refused/);
    expect((await rowOf(t, sportId))?.sportConfig?.managingStintLabel).toBeUndefined();
  });

  test("armed, it writes the trimmed label and keeps the rest of the config", async () => {
    vi.stubEnv("ALLOW_SELECTOR_BACKFILL", "1");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const report = await run(t, { sportId, label: "  Head coach ", confirm: "SET_LABEL" });
    expect(report).toMatchObject({ armed: true, before: null, after: "Head coach", changes: true });
    expect((await rowOf(t, sportId))?.sportConfig).toEqual({
      skuCode: "FB",
      league: "NFL",
      managingStintLabel: "Head coach",
    });
    // Idempotent: a second armed run changes nothing.
    const again = await run(t, { sportId, label: "Head coach", confirm: "SET_LABEL" });
    expect(again).toMatchObject({ armed: true, before: "Head coach", after: "Head coach", changes: false });
  });

  test("armed, an empty label removes the key", async () => {
    vi.stubEnv("ALLOW_SELECTOR_BACKFILL", "1");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t, "Head coach");
    const report = await run(t, { sportId, label: "   ", confirm: "SET_LABEL" });
    expect(report).toMatchObject({ armed: true, before: "Head coach", after: null, changes: true });
    expect((await rowOf(t, sportId))?.sportConfig).toEqual({ skuCode: "FB", league: "NFL" });
  });

  test("a label over 40 characters is refused", async () => {
    vi.stubEnv("ALLOW_SELECTOR_BACKFILL", "1");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    await expect(run(t, { sportId, label: "x".repeat(41), confirm: "SET_LABEL" })).rejects.toThrow(
      /40 characters/,
    );
    expect((await rowOf(t, sportId))?.sportConfig?.managingStintLabel).toBeUndefined();
  });

  test("a row that is not a sport is refused", async () => {
    vi.stubEnv("ALLOW_SELECTOR_BACKFILL", "1");
    const t = convexTest(schema, modules);
    const sportId = await seedSport(t);
    const yearId = await t.run((ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "year",
        value: "2024",
        platformData: {},
        parentId: sportId,
        children: [],
        lastUpdated: SENTINEL,
      }),
    );
    await expect(run(t, { sportId: yearId, label: "Head coach", confirm: "SET_LABEL" })).rejects.toThrow(
      /not a sport/,
    );
  });
});
