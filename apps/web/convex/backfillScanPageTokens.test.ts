/**
 * NEO-764 — the armed scan page token backfill: a dry run writes nothing, an
 * armed run fills only rows with no token, never rewrites one, pages and
 * reschedules itself, and a rerun is a no-op.
 */
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import schema from "./schema";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import { SCAN_PAGE_TOKEN_RE } from "../lib/shipping/scan-page-link";
import { PURCHASE_PAGE } from "./backfillScanPageTokens";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const KEPT = "Ab3_-Zq9Xw1Yt5Ur7Io2Pl";

type T = ReturnType<typeof convexTest>;

async function seedRow(t: T, n: number, scanPageToken?: string) {
  return await t.run(async (ctx) =>
    ctx.db.insert("labelPurchases", {
      userId: "user_seller_aaaa1111",
      easypostShipmentId: `shp_backfill_${n}`,
      trackingCode: `code-${n}`,
      costCents: 78,
      weightOz: 1,
      toAddress: { name: "Fixture", line1: "1 Fixture Way", city: "Olympia", state: "WA", postalCode: "98501", country: "US" },
      labelUrl: "https://easypost-files.invalid/fixture.png",
      purchasedAt: n,
      ...(scanPageToken ? { scanPageToken } : {}),
    }),
  );
}

const allRows = (t: T) => t.run(async (ctx) => ctx.db.query("labelPurchases").collect());

describe("backfillScanPageTokens.run", () => {
  test("a dry run counts the tokenless rows and writes nothing", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t, 1);
    await seedRow(t, 2);
    await seedRow(t, 3, KEPT);

    const result = await t.mutation(internal.backfillScanPageTokens.run, {});

    expect(result).toMatchObject({ armed: false, scanned: 3, filled: 2, isDone: true });
    expect((await allRows(t)).filter((row) => row.scanPageToken !== undefined)).toHaveLength(1);
  });

  test("an armed run fills only the rows with no token and never rewrites one", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t, 1);
    await seedRow(t, 2);
    const kept = await seedRow(t, 3, KEPT);

    const result = await t.mutation(internal.backfillScanPageTokens.run, { arm: true });

    expect(result).toMatchObject({ armed: true, scanned: 3, filled: 2, isDone: true });
    const rows = await allRows(t);
    for (const row of rows) expect(row.scanPageToken).toMatch(SCAN_PAGE_TOKEN_RE);
    expect(rows.find((row) => row._id === kept)!.scanPageToken).toBe(KEPT);
    expect(new Set(rows.map((row) => row.scanPageToken)).size).toBe(3);
  });

  test("a rerun is a no-op and the answer never carries a token", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t, 1);
    await t.mutation(internal.backfillScanPageTokens.run, { arm: true });
    const before = await allRows(t);

    const again = await t.mutation(internal.backfillScanPageTokens.run, { arm: true });

    expect(again).toMatchObject({ armed: true, scanned: 1, filled: 0, isDone: true });
    expect(await allRows(t)).toEqual(before);
    expect(JSON.stringify(again)).not.toContain(before[0].scanPageToken!);
  });

  test("an armed run past one page reschedules itself and ends with every row filled", async () => {
    const t = convexTest(schema, modules);
    for (let n = 1; n <= PURCHASE_PAGE + 1; n++) await seedRow(t, n);

    const first = await t.mutation(internal.backfillScanPageTokens.run, { arm: true });
    expect(first).toMatchObject({ scanned: PURCHASE_PAGE, filled: PURCHASE_PAGE, isDone: false });
    await drainScheduled(t);

    const rows = await allRows(t);
    expect(rows).toHaveLength(PURCHASE_PAGE + 1);
    for (const row of rows) expect(row.scanPageToken).toMatch(SCAN_PAGE_TOKEN_RE);
  });

  test("the answer, the log lines and the rescheduled args carry counts and the cursor, never a token", async () => {
    const t = convexTest(schema, modules);
    for (let n = 1; n <= PURCHASE_PAGE + 1; n++) await seedRow(t, n);
    const logged: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    try {
      const first = await t.mutation(internal.backfillScanPageTokens.run, { arm: true });
      const scheduled = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
      const tokens = (await allRows(t)).map((row) => row.scanPageToken).filter((token): token is string => !!token);

      expect(tokens.length).toBe(PURCHASE_PAGE);
      expect(Object.keys(first).sort()).toEqual(["armed", "continueCursor", "filled", "isDone", "scanned"]);
      expect(scheduled).toHaveLength(1);
      expect(Object.keys(scheduled[0].args[0] as object).sort()).toEqual(["arm", "cursor"]);
      const everything = JSON.stringify([first, scheduled.map((job) => job.args), logged]);
      for (const token of tokens) expect(everything).not.toContain(token);
    } finally {
      spy.mockRestore();
    }
  });
});
