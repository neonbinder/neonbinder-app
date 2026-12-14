/**
 * NEO-816 — `setSelectorOptionDisplayName`, the set attributes panel's
 * "Display Name": what a collector sees for an insert or parallel in place of
 * its full name.
 *
 * Same contract as `setSelectorOptionListingShortName`: one metadata key and
 * nothing else touched; trim, `""` deletes, control / invisible characters and
 * over-length refused with a string `ConvexError`; admin only. Plus: only on
 * an insert or a parallel.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { MAX_DISPLAY_NAME_LENGTH } from "./variantDisplayName";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN_IDENTITY = {
  subject: "admin_user_dn_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_user_dn_001",
  name: "Admin User",
  role: "admin",
};

const NON_ADMIN_IDENTITY = {
  subject: "user_dn_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|user_dn_001",
  name: "Normal User",
  role: "user",
};

const SENTINEL = 1_000_000;

type T = ReturnType<typeof convexTest>;
type Level = "setName" | "variantType" | "insert" | "parallel" | "sport" | "year" | "manufacturer";

async function insertRow(
  t: T,
  opts: { level?: Level; metadata?: Record<string, unknown> } = {},
): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level: opts.level ?? "insert",
      value: "Anime Red Refractors",
      platformData: {},
      children: [],
      ...(opts.metadata ? { metadata: opts.metadata } : {}),
      lastUpdated: SENTINEL,
    }),
  );
}

async function getRow(t: T, id: Id<"selectorOptions">) {
  return t.run(async (ctx) => ctx.db.get(id));
}

function set(t: T, id: Id<"selectorOptions">, displayName: string) {
  return t
    .withIdentity(ADMIN_IDENTITY)
    .mutation(api.selectorOptions.setSelectorOptionDisplayName, { id, displayName });
}

describe("setSelectorOptionDisplayName", () => {
  test("trims and stores the Display Name, bumping lastUpdated and leaving the full name alone", async () => {
    const t = convexTest(schema, modules);
    const id = await insertRow(t);
    await set(t, id, "  Anime Red ");
    const row = await getRow(t, id);
    expect(row?.metadata).toEqual({ displayName: "Anime Red" });
    expect(row?.value).toBe("Anime Red Refractors");
    expect(row?.lastUpdated).toBeGreaterThan(SENTINEL);
  });

  test.each(["insert", "parallel"] as const)("is accepted on a %s row", async (level) => {
    const t = convexTest(schema, modules);
    const id = await insertRow(t, { level });
    await set(t, id, "Anime");
    expect((await getRow(t, id))?.metadata?.displayName).toBe("Anime");
  });

  test.each(["setName", "variantType", "sport", "year", "manufacturer"] as const)(
    "is refused on a %s row, writing nothing",
    async (level) => {
      const t = convexTest(schema, modules);
      const id = await insertRow(t, { level });
      await expect(set(t, id, "Anime")).rejects.toThrow(/insert or a parallel/);
      const row = await getRow(t, id);
      expect(row?.metadata).toBeUndefined();
      expect(row?.lastUpdated).toBe(SENTINEL);
    },
  );

  test("\"\" removes the key and leaves every other metadata key intact", async () => {
    const t = convexTest(schema, modules);
    const id = await insertRow(t, {
      metadata: { listingShortName: "UD Hologram", cardNumberPrefix: "H-", displayName: "Anime" },
    });
    await set(t, id, "");
    expect((await getRow(t, id))?.metadata).toEqual({
      listingShortName: "UD Hologram",
      cardNumberPrefix: "H-",
    });
  });

  test("setting one never touches the keys beside it", async () => {
    const t = convexTest(schema, modules);
    const id = await insertRow(t, { metadata: { listingShortName: "UD Hologram" } });
    await set(t, id, "Anime");
    expect((await getRow(t, id))?.metadata).toEqual({
      listingShortName: "UD Hologram",
      displayName: "Anime",
    });
  });

  test("clearing the only key drops the object rather than storing {}", async () => {
    const t = convexTest(schema, modules);
    const id = await insertRow(t, { metadata: { displayName: "Anime" } });
    await set(t, id, "   ");
    expect((await getRow(t, id))?.metadata).toBeUndefined();
  });

  test.each([
    ["a newline", "Anime\nKanji", /line breaks or control characters/],
    ["a control character", "Anime\u0007", /control characters/],
    ["a zero-width character", "Anime​Kanji", /zero-width or invisible/],
  ])("refuses %s, writing nothing", async (_label, raw, message) => {
    const t = convexTest(schema, modules);
    const id = await insertRow(t, { metadata: { displayName: "Kept" } });
    await expect(set(t, id, raw)).rejects.toThrow(message);
    const row = await getRow(t, id);
    expect(row?.metadata).toEqual({ displayName: "Kept" });
    expect(row?.lastUpdated).toBe(SENTINEL);
  });

  test("accepts exactly the cap and refuses one over it", async () => {
    const t = convexTest(schema, modules);
    const id = await insertRow(t);
    const atCap = "X".repeat(MAX_DISPLAY_NAME_LENGTH);
    await set(t, id, atCap);
    expect((await getRow(t, id))?.metadata).toEqual({ displayName: atCap });
    expect(MAX_DISPLAY_NAME_LENGTH).toBe(80);
    await expect(set(t, id, `${atCap}X`)).rejects.toThrow(
      `Display Name tops out at ${MAX_DISPLAY_NAME_LENGTH} characters.`,
    );
    expect((await getRow(t, id))?.metadata).toEqual({ displayName: atCap });
  });

  test("refuses a row that is gone", async () => {
    const t = convexTest(schema, modules);
    const id = await insertRow(t);
    await t.run(async (ctx) => ctx.db.delete(id));
    await expect(set(t, id, "Anime")).rejects.toThrow(/That row is gone/);
  });

  test("a non-admin and a signed-out caller are refused, writing nothing", async () => {
    const t = convexTest(schema, modules);
    const id = await insertRow(t);
    await expect(
      t
        .withIdentity(NON_ADMIN_IDENTITY)
        .mutation(api.selectorOptions.setSelectorOptionDisplayName, { id, displayName: "Anime" }),
    ).rejects.toThrow();
    await expect(
      t.mutation(api.selectorOptions.setSelectorOptionDisplayName, { id, displayName: "Anime" }),
    ).rejects.toThrow();
    const row = await getRow(t, id);
    expect(row?.metadata).toBeUndefined();
    expect(row?.lastUpdated).toBe(SENTINEL);
  });
});
