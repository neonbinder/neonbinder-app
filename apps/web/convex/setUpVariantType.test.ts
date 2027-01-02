/**
 * NEO-997 — `setUpVariantType.add`: the MCP's "+ Custom" for a missing Base, Insert or Parallel type.
 */
import { convexTest } from "convex-test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { ALREADY_HAS_TYPE_MESSAGES, NOT_A_SET_MESSAGE } from "./setUpVariantType";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo997", role: "admin" };
const MEMBER = { subject: "member_neo997" };
const NOW = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

/** A set whose variant types are `titles`, as a sync leaves them. */
async function seed(t: T, titles: string[]) {
  return t.run(async (ctx) => {
    const row = (level: "sport" | "year" | "setName" | "variantType", value: string, parentId?: SO) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2026", sport);
    const set = await row("setName", "Chrome", year);
    const types: SO[] = [];
    for (const title of titles) types.push(await row("variantType", title, set));
    await ctx.db.patch(set, { children: types });
    return { year, set, types };
  });
}

const typesOf = (t: T, set: SO) =>
  t.run(async (ctx) =>
    ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", set))
      .collect(),
  );

describe("add", () => {
  test.each([
    ["base", "Base"],
    ["insert", "Inserts"],
    ["parallel", "Parallels"],
  ] as const)("adds a missing %s type as %s, beside what is there", async (type, title) => {
    const t = convexTest(schema, modules);
    const w = await seed(t, ["Promo"]);
    const out = await t.withIdentity(ADMIN).mutation(api.setUpVariantType.add, { setId: w.set, type });
    if (!out.ok) throw new Error(out.message);

    const rows = await typesOf(t, w.set);
    expect(rows.map((r) => r.value)).toEqual(["Promo", title]);
    const added = rows.find((r) => r._id === out.variantTypeId)!;
    expect(added.value).toBe(title);
    expect(added.platformData).toEqual({});
    const set = await t.run(async (ctx) => ctx.db.get(w.set));
    expect(set!.children).toEqual([w.types[0], out.variantTypeId]);
  });

  test.each([
    ["base", "Base"],
    ["base", "Bases"],
    ["insert", "Insert"],
    ["insert", "inserts"],
    ["parallel", "Parallel"],
    ["parallel", "Parallels"],
  ] as const)("refuses a %s type when the set has %s, writing nothing", async (type, existing) => {
    const t = convexTest(schema, modules);
    const w = await seed(t, [existing]);
    const before = await typesOf(t, w.set);
    expect(await t.withIdentity(ADMIN).mutation(api.setUpVariantType.add, { setId: w.set, type })).toEqual({
      ok: false,
      message: ALREADY_HAS_TYPE_MESSAGES[type],
    });
    expect(await typesOf(t, w.set)).toEqual(before);
  });

  test("the refusals are worded for the person", () => {
    expect(ALREADY_HAS_TYPE_MESSAGES).toEqual({
      base: "This set already has a Base.",
      insert: "This set already has an Insert type.",
      parallel: "This set already has a Parallel type.",
    });
  });

  test("a row that is not a set is refused", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, []);
    expect(
      await t.withIdentity(ADMIN).mutation(api.setUpVariantType.add, { setId: w.year, type: "base" }),
    ).toEqual({ ok: false, message: NOT_A_SET_MESSAGE });
  });

  test("only an admin, and that check is first", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, []);
    const args = { setId: w.set, type: "base" as const };
    await expect(t.mutation(api.setUpVariantType.add, args)).rejects.toThrow(/not authenticated/i);
    await expect(t.withIdentity(MEMBER).mutation(api.setUpVariantType.add, args)).rejects.toThrow(
      /admin access required/i,
    );
    expect(await typesOf(t, w.set)).toEqual([]);

    const src = readFileSync(join(__dirname, "setUpVariantType.ts"), "utf8");
    expect([...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1])).toEqual(["add"]);
    const handler = src.indexOf("handler: async (ctx");
    expect(src.slice(handler, handler + 200)).toMatch(/await requireAdmin\(ctx\)/);
  });
});
