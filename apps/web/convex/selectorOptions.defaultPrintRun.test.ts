/**
 * NEO-710 — a row's default Print run (`features.defaultPrintRun`) at the
 * selector-option doors: `setSelectorOptionFeature` writes it only on the rows
 * cards hang from and validates it, `setCardFeature` refuses it, and
 * `addCustomCard` is born with it (the card keeps its own run elsewhere; the
 * form has none).
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { NODE_ONLY_FEATURE_KEYS } from "./features/deriveCardFeatures";
import type { Doc, Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { drainScheduled } from "../lib/testing/drain-scheduled";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = { subject: "user_admin_neo710", role: "admin" };
const NOW = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type Level = Doc<"selectorOptions">["level"];

/** Baseball › 2024 › Topps › Chrome › Base, with an Inserts type and one insert. */
async function seed(t: T) {
  return t.run(async (ctx) => {
    const row = (level: Level, value: string, parentId?: Id<"selectorOptions">) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2024", sport);
    const brand = await row("manufacturer", "Topps", year);
    const set = await row("setName", "Chrome", brand);
    const base = await row("variantType", "Base", set);
    const inserts = await row("variantType", "Inserts", set);
    const insert = await row("insert", "Stars", inserts);
    const parallel = await row("parallel", "Gold", insert);
    return { sport, year, brand, set, base, inserts, insert, parallel };
  });
}

const asAdmin = (t: T) => t.withIdentity(ADMIN);
const features = (t: T, id: Id<"selectorOptions">) =>
  t.run(async (ctx) => (await ctx.db.get(id))!.features ?? {});

describe("setSelectorOptionFeature — defaultPrintRun", () => {
  test("writes on the Base variant type, an insert and a parallel", async () => {
    const t = convexTest(schema, modules);
    const rows = await seed(t);
    for (const id of [rows.base, rows.insert, rows.parallel]) {
      await asAdmin(t).mutation(api.selectorOptions.setSelectorOptionFeature, {
        selectorOptionId: id,
        key: "defaultPrintRun",
        value: "99",
      });
      expect((await features(t, id)).defaultPrintRun).toBe("99");
    }
  });

  test("refuses a set, year, brand and sport row", async () => {
    const t = convexTest(schema, modules);
    const rows = await seed(t);
    for (const id of [rows.set, rows.year, rows.brand, rows.sport]) {
      await expect(
        asAdmin(t).mutation(api.selectorOptions.setSelectorOptionFeature, {
          selectorOptionId: id,
          key: "defaultPrintRun",
          value: "99",
        }),
      ).rejects.toThrow(/base, insert or parallel/);
      expect(await features(t, id)).not.toHaveProperty("defaultPrintRun");
    }
  });

  test("refuses a value that is not a whole number from 1 to 1,000,000", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    for (const value of ["0", "-1", "2.5", "abc", "1000001"]) {
      await expect(
        asAdmin(t).mutation(api.selectorOptions.setSelectorOptionFeature, {
          selectorOptionId: base,
          key: "defaultPrintRun",
          value,
        }),
      ).rejects.toThrow(/Invalid defaultPrintRun/);
    }
    expect(await features(t, base)).not.toHaveProperty("defaultPrintRun");
  });

  test("a clear removes the key", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const set = (value: string) =>
      asAdmin(t).mutation(api.selectorOptions.setSelectorOptionFeature, {
        selectorOptionId: base,
        key: "defaultPrintRun",
        value,
      });
    await set("50");
    await set("");
    expect(await features(t, base)).not.toHaveProperty("defaultPrintRun");
  });
});

describe("setCardFeature — defaultPrintRun", () => {
  test("refuses the key on a card", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const cardChecklistId = await t.run((ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: base,
        cardNumber: "1",
        cardName: "Card 1",
        listingTitle: "Card 1",
        platformData: {},
        sortOrder: 1,
        lastUpdated: NOW,
      }),
    );
    await expect(
      asAdmin(t).mutation(api.selectorOptions.setCardFeature, {
        cardChecklistId,
        key: "defaultPrintRun",
        value: "99",
      }),
    ).rejects.toThrow(/Print run is its own/);
    const card = await t.run((ctx) => ctx.db.get(cardChecklistId));
    expect(card?.features ?? {}).not.toHaveProperty("defaultPrintRun");
  });

  test("every node-only key is refused on a card, a clear included", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const cardChecklistId = await t.run((ctx) =>
      insertTestCard(ctx, {
        selectorOptionId: base,
        cardNumber: "1",
        cardName: "Card 1",
        listingTitle: "Card 1",
        platformData: {},
        sortOrder: 1,
        lastUpdated: NOW,
      }),
    );
    for (const key of NODE_ONLY_FEATURE_KEYS) {
      await expect(
        asAdmin(t).mutation(api.selectorOptions.setCardFeature, {
          cardChecklistId,
          key,
          value: "",
        }),
      ).rejects.toThrow();
    }
  });
});

describe("addCustomCard — born with the row's default Print run", () => {
  const add = (t: T, selectorOptionId: Id<"selectorOptions">, cardNumber: string) =>
    asAdmin(t).mutation(api.selectorOptions.addCustomCard, {
      selectorOptionId,
      cardNumber,
      cardName: "Hand Added",
    });

  test("a row with a default: the stored run, the title and the features", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seed(t);
    await asAdmin(t).mutation(api.selectorOptions.setSelectorOptionFeature, {
      selectorOptionId: insert,
      key: "defaultPrintRun",
      value: "99",
    });
    const id = await add(t, insert, "9001");
    const card = await t.run((ctx) => ctx.db.get(id));
    expect(card?.printRun).toBe(99);
    expect(card?.listingTitle).toContain("/99");
    expect(card?.features ?? {}).not.toHaveProperty("defaultPrintRun");
    await drainScheduled(t);
    // The row's derived run follows (a different field, `selectorOptions.printRun`).
    const row = await t.run((ctx) => ctx.db.get(insert));
    expect(row?.printRun).toBe(99);
    expect(row?.features?.defaultPrintRun).toBe("99");
  });

  test("a row with no default: no run", async () => {
    const t = convexTest(schema, modules);
    const { insert } = await seed(t);
    const id = await add(t, insert, "9001");
    const card = await t.run((ctx) => ctx.db.get(id));
    expect(card?.printRun).toBeUndefined();
    expect(card?.listingTitle).not.toMatch(/\/\d/);
    await drainScheduled(t);
  });
});
