/**
 * NEO-714 — `updateCard` and the print run that is NOT serial numbered
 * (`unnumberedPrintRun`): set, clear with null, the 1..1,000,000 whole-number
 * bound (the same as `printRun`), and no variant print-run refresh, because
 * the field is the card's own and never moves a row's shown "/N".
 *
 * Fixture conventions mirror `selectorOptions.printRunRefresh.test.ts`.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import { drainScheduled } from "../lib/testing/drain-scheduled";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = { subject: "user_admin_neo714", role: "admin" };
const NOW = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;

async function seed(t: T): Promise<{ base: Id<"selectorOptions"> }> {
  return t.run(async (ctx) => {
    const row = (
      level: Doc<"selectorOptions">["level"],
      value: string,
      parentId?: Id<"selectorOptions">,
    ) =>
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
    return { base };
  });
}

async function addCard(
  t: T,
  selectorOptionId: Id<"selectorOptions">,
  extra: Partial<Doc<"cardChecklist">> = {},
): Promise<Id<"cardChecklist">> {
  return t.run((ctx) =>
    insertTestCard(ctx, {
      selectorOptionId,
      cardNumber: "1",
      cardName: "Card 1",
      listingTitle: "Card 1",
      platformData: {},
      sortOrder: 1,
      lastUpdated: NOW,
      ...extra,
    }),
  );
}

const pendingRefreshes = (t: T): Promise<string[]> =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect())
      .filter((j) => j.name.includes("refreshVariantPrintRun") && j.state.kind === "pending")
      .map((j) => (j.args as unknown as Array<{ selectorOptionId: string }>)[0].selectorOptionId),
  );

const read = (t: T, id: Id<"cardChecklist">) => t.run((ctx) => ctx.db.get(id));
const asAdmin = (t: T) => t.withIdentity(ADMIN);
const update = (t: T, id: Id<"cardChecklist">, unnumberedPrintRun: number | null) =>
  asAdmin(t).mutation(api.selectorOptions.updateCard, { id, unnumberedPrintRun });

describe("updateCard — unnumberedPrintRun (NEO-714)", () => {
  test("sets the value, and leaves printRun alone", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const id = await addCard(t, base, { printRun: 99 });
    await update(t, id, 25812);
    const row = await read(t, id);
    expect(row?.unnumberedPrintRun).toBe(25812);
    expect(row?.printRun).toBe(99);
    await drainScheduled(t);
  });

  test("null clears it: the key is gone, not stored as null", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const id = await addCard(t, base, { unnumberedPrintRun: 25812 });
    await update(t, id, null);
    const row = await read(t, id);
    expect(row?.unnumberedPrintRun).toBeUndefined();
    expect(row).not.toHaveProperty("unnumberedPrintRun");
    await drainScheduled(t);
  });

  test("an edit that leaves it out keeps the stored value", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const id = await addCard(t, base, { unnumberedPrintRun: 25812 });
    await asAdmin(t).mutation(api.selectorOptions.updateCard, { id, cardName: "Renamed" });
    expect((await read(t, id))?.unnumberedPrintRun).toBe(25812);
    await drainScheduled(t);
  });

  test.each([1, 1_000_000])("%i is the edge of the range and is accepted", async (value) => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const id = await addCard(t, base);
    await update(t, id, value);
    expect((await read(t, id))?.unnumberedPrintRun).toBe(value);
    await drainScheduled(t);
  });

  test.each([0, -5, 1.5, 1_000_001, Number.NaN])("%s is refused and nothing is written", async (value) => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const id = await addCard(t, base, { unnumberedPrintRun: 25812 });
    await expect(update(t, id, value)).rejects.toThrow(/Print run \(not numbered\)/);
    expect((await read(t, id))?.unnumberedPrintRun).toBe(25812);
  });

  test("the refusal names the field and the bound", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const id = await addCard(t, base);
    await expect(update(t, id, 0)).rejects.toThrow(/between 1 and 1,000,000/);
  });

  test("setting, changing and clearing it schedule no variant print-run refresh", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const id = await addCard(t, base);
    await update(t, id, 25812);
    await update(t, id, 500);
    await update(t, id, null);
    expect(await pendingRefreshes(t)).toEqual([]);
    await drainScheduled(t);
  });

  test("control: a real printRun change on the same card does schedule one", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const id = await addCard(t, base);
    await asAdmin(t).mutation(api.selectorOptions.updateCard, { id, printRun: 5 });
    expect(await pendingRefreshes(t)).toEqual([base]);
    await drainScheduled(t);
  });

  test("the row's own shown print run is not moved by it", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    const id = await addCard(t, base);
    await update(t, id, 25812);
    await drainScheduled(t);
    const row = await t.run((ctx) => ctx.db.get(base));
    expect(row?.printRun ?? null).toBeNull();
  });
});

describe("getCardChecklist — unnumberedPrintRun (NEO-714)", () => {
  test("returns the value (the returns validator is strict, so omitting it would throw)", async () => {
    const t = convexTest(schema, modules);
    const { base } = await seed(t);
    await addCard(t, base, { unnumberedPrintRun: 25812 });
    const rows = await asAdmin(t).query(api.selectorOptions.getCardChecklist, { selectorOptionId: base });
    expect(rows).toHaveLength(1);
    expect(rows[0].unnumberedPrintRun).toBe(25812);
    expect(rows[0].printRun).toBeUndefined();
  });
});
