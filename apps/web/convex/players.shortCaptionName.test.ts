/**
 * NEO-856 — `players.savePlayerFields` takes `shortCaptionName` (Jason,
 * 2026-12-18: "add PCA as a 'short caption name'" on the player record): a
 * value sets the field, `null` clears it, the caption word rules refuse what a
 * caption can't use, the check runs against the name the same save leaves on
 * the row, and only the admin panel's detail read returns it.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "user_admin", role: "admin" };
const MEMBER = { subject: "user_member" };
const NOW = 1_700_000_000_000;
type T = ReturnType<typeof convexTest>;

async function seed(t: T) {
  return t.run(async (ctx) => {
    const sport = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Baseball",
      platformData: {},
      children: [],
      lastUpdated: NOW,
    });
    const player = await ctx.db.insert("players", {
      name: "Pete Crow-Armstrong",
      nameNormalized: "armstrong crow pete",
      sportId: sport,
      lastUpdated: NOW,
    });
    return { sport, player };
  });
}

const row = (t: T, id: Id<"players">) => t.run((ctx) => ctx.db.get(id));
const save = (t: T, args: Record<string, unknown> & { id: Id<"players"> }) =>
  t.withIdentity(ADMIN).mutation(api.players.savePlayerFields, args as never);
const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    // Structured, so the panel can tell it from any other refusal and show it at the field.
    const { data } = e as { data?: { code?: string; message?: string } };
    if (data?.code === "SHORT_CAPTION_NAME" && data.message) return data.message;
    return String(e);
  }
  throw new Error("expected a refusal");
};

describe("savePlayerFields: shortCaptionName", () => {
  test("a value sets the field, trimmed and with runs of spaces collapsed", async () => {
    const t = convexTest(schema, modules);
    const { player } = await seed(t);
    await save(t, { id: player, shortCaptionName: "  P   C-A " });
    expect((await row(t, player))!.shortCaptionName).toBe("P C-A");
  });

  test("null clears it: the field is dropped, not stored empty", async () => {
    const t = convexTest(schema, modules);
    const { player } = await seed(t);
    await save(t, { id: player, shortCaptionName: "PCA" });
    await save(t, { id: player, shortCaptionName: null });
    expect(await row(t, player)).not.toHaveProperty("shortCaptionName");
  });

  test("a save that does not send it leaves it alone", async () => {
    const t = convexTest(schema, modules);
    const { player } = await seed(t);
    await save(t, { id: player, shortCaptionName: "PCA" });
    await save(t, { id: player, country: "USA" });
    expect((await row(t, player))!.shortCaptionName).toBe("PCA");
  });

  test.each([
    ["blank", "   ", "The short text can't be blank."],
    ["with a line break", "P\nA", "The short text can't hold line breaks or control characters."],
    ["over 15 characters", "P".repeat(16), "The short text is at most 15 characters."],
    [
      "not shorter than the name",
      "Pete Crow-Arms",
      `"Pete Crow-Arms" isn't shorter than "Pete Crow-Arms", so it wouldn't shorten anything.`,
    ],
  ])("refuses a short caption name %s and changes nothing", async (_label, short, message) => {
    const t = convexTest(schema, modules);
    const { player } = await seed(t);
    // A name the short text can equal (at most 15 characters).
    await t.run((ctx) => ctx.db.patch(player, { name: "Pete Crow-Arms" }));
    expect(await refusal(save(t, { id: player, shortCaptionName: short, country: "USA" }))).toBe(message);
    const after = await row(t, player);
    expect(after).not.toHaveProperty("shortCaptionName");
    expect(after).not.toHaveProperty("country");
  });

  test("it is checked against the name this save leaves on the row, not the one it replaces", async () => {
    const t = convexTest(schema, modules);
    const { player } = await seed(t);
    // Shorter than the old name, not shorter than the new one.
    expect(await refusal(save(t, { id: player, name: "Bo Jackson", shortCaptionName: "Bo Jackson" }))).toBe(
      `"Bo Jackson" isn't shorter than "Bo Jackson", so it wouldn't shorten anything.`,
    );
    expect(await row(t, player)).toMatchObject({ name: "Pete Crow-Armstrong" });
    expect(await row(t, player)).not.toHaveProperty("shortCaptionName");
  });

  test("a rename and a short name in one save both land when they agree", async () => {
    const t = convexTest(schema, modules);
    const { player } = await seed(t);
    await save(t, { id: player, name: "Pete Crow-Armstrong Jr", shortCaptionName: "PCA Jr" });
    expect(await row(t, player)).toMatchObject({ name: "Pete Crow-Armstrong Jr", shortCaptionName: "PCA Jr" });
  });

  test("a rename alone is never checked against a short name already on the row", async () => {
    const t = convexTest(schema, modules);
    const { player } = await seed(t);
    await save(t, { id: player, shortCaptionName: "PCA" });
    await save(t, { id: player, name: "PCA" });
    expect(await row(t, player)).toMatchObject({ name: "PCA", shortCaptionName: "PCA" });
  });

  test("a clear is not checked against anything", async () => {
    const t = convexTest(schema, modules);
    const { player } = await seed(t);
    await save(t, { id: player, shortCaptionName: "PCA" });
    await save(t, { id: player, name: "PC", shortCaptionName: null });
    expect(await row(t, player)).toMatchObject({ name: "PC" });
  });

  test("a non-admin is refused", async () => {
    const t = convexTest(schema, modules);
    const { player } = await seed(t);
    await expect(
      t.withIdentity(MEMBER).mutation(api.players.savePlayerFields, { id: player, shortCaptionName: "PCA" }),
    ).rejects.toThrow(/Admin access required/);
  });
});

describe("the short caption name is returned only where the admin panel needs it", () => {
  test("the detail read carries it; the list, search and plain reads do not", async () => {
    const t = convexTest(schema, modules);
    const { player, sport } = await seed(t);
    await save(t, { id: player, shortCaptionName: "PCA" });
    const admin = t.withIdentity(ADMIN);

    const detail = await admin.query(api.players.getByIdParam, { id: player as string });
    expect(detail?.shortCaptionName).toBe("PCA");

    const managed = await admin.query(api.players.listForManagement, { sportId: sport });
    expect(managed.players).toHaveLength(1);
    expect(managed.players[0]).not.toHaveProperty("shortCaptionName");

    const listed = await admin.query(api.players.list, {});
    expect(listed[0]).not.toHaveProperty("shortCaptionName");

    const found = await admin.query(api.players.search, { query: "Crow" });
    expect(found.length).toBeGreaterThan(0);
    expect(found[0]).not.toHaveProperty("shortCaptionName");

    const plain = await admin.query(api.players.get, { id: player });
    expect(plain).not.toHaveProperty("shortCaptionName");
  });

  test("a player with none has no property on the detail read", async () => {
    const t = convexTest(schema, modules);
    const { player } = await seed(t);
    const detail = await t.withIdentity(ADMIN).query(api.players.getByIdParam, { id: player as string });
    expect(detail).not.toHaveProperty("shortCaptionName");
  });
});
