/** NEO-903 — the pure rules of an eBay ship group (`lib/saleGroups`). */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import type { Doc } from "../_generated/dataModel";
import { MAX_SHIP_GROUP, SHIP_GROUP_WINDOW_MS, combinedAmount, newestFirst, shipGroupKeyOf, shipGroupOf, singleAmount } from "./saleGroups";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("../**/*.*s");

describe("shipGroupKeyOf", () => {
  test("the first shipment's number, upper-cased", () => {
    expect(shipGroupKeyOf([{ trackingNumber: "abc12345xy" }, { trackingNumber: "ZZZZZZZZ" }])).toBe("ABC12345XY");
  });
  test("no shipments, or an empty number, is no key", () => {
    expect(shipGroupKeyOf(undefined)).toBeUndefined();
    expect(shipGroupKeyOf([])).toBeUndefined();
    expect(shipGroupKeyOf([{ trackingNumber: "" }])).toBeUndefined();
  });
});

describe("newestFirst", () => {
  test("newest order date first; the highest id breaks a tie; the input is not mutated", () => {
    const rows = [
      { _id: "a", orderDate: 1 },
      { _id: "b", orderDate: 3 },
      { _id: "c", orderDate: 3 },
      { _id: "d", orderDate: 2 },
    ];
    expect(newestFirst(rows).map((r) => r._id)).toEqual(["c", "b", "d", "a"]);
    expect(rows[0]._id).toBe("a");
  });
});

describe("combinedAmount", () => {
  test("sum of totals less sum of refunds (Jason's 253 + 424 - 98 = 579)", () => {
    expect(combinedAmount([{ totals: { totalCents: 253 } }, { totals: { totalCents: 424, refundedCents: 98 } }])).toEqual({
      totalCents: 579,
      refundedCents: 98,
    });
  });
  test("no refunds: no refundedCents key", () => {
    expect(combinedAmount([{ totals: { totalCents: 100 } }, { totals: { totalCents: 50 } }])).toEqual({ totalCents: 150 });
  });
  test("a member with no total leaves the total out, keeps the refunds", () => {
    expect(combinedAmount([{ totals: {} }, { totals: { totalCents: 424, refundedCents: 98 } }])).toEqual({ refundedCents: 98 });
  });
});

describe("singleAmount", () => {
  test("its total less its refunds (net), each key only when there", () => {
    expect(singleAmount({ totals: { totalCents: 424, refundedCents: 98 } })).toEqual({ totalCents: 326, refundedCents: 98 });
    expect(singleAmount({ totals: { totalCents: 424, refundedCents: 0 } })).toEqual({ totalCents: 424 });
    expect(singleAmount({ totals: { refundedCents: 98 } })).toEqual({ refundedCents: 98 });
    expect(singleAmount({ totals: {} })).toEqual({});
  });
});

describe("shipGroupOf", () => {
  const OWNER = "group-owner";
  const KEY = "9400111899223197428490";
  const make = (orderNo: string, extra: Partial<Doc<"marketplaceSales">> = {}) => ({
    ownerId: OWNER,
    platform: "ebay" as const,
    orderId: `id-${orderNo}`,
    orderNo,
    orderDate: 1000,
    status: "FULFILLED",
    totals: {},
    items: [],
    shipGroupKey: KEY,
    firstSeenAt: 1,
    lastUpdated: 1,
    ...extra,
  });
  /** Inserts the rows, then runs `shipGroupOf` on the first one's stored copy. */
  async function groupOf(rows: Array<ReturnType<typeof make>>, patch?: Partial<Doc<"marketplaceSales">>) {
    const t = convexTest(schema, modules);
    return t.run(async (ctx) => {
      const ids = [];
      for (const r of rows) ids.push(await ctx.db.insert("marketplaceSales", r));
      const row = { ...(await ctx.db.get(ids[0]))!, ...patch };
      const group = await shipGroupOf(ctx, row);
      return { group, ids };
    });
  }

  test("two eBay orders of one owner on one key: both, newest first", async () => {
    const { group, ids } = await groupOf([make("A", { orderDate: 1 }), make("B", { orderDate: 2 })]);
    expect(group?.map((r) => r._id)).toEqual([ids[1], ids[0]]);
  });
  test("a row that is not eBay is null, even with a key and a partner", async () => {
    const { group } = await groupOf([make("A", { platform: "bsc" }), make("B", { platform: "bsc" })]);
    expect(group).toBeNull();
  });
  test("an empty or absent key is null", async () => {
    const empty = await groupOf([make("A"), make("B")], { shipGroupKey: "" });
    expect(empty.group).toBeNull();
    const absent = await groupOf([make("A"), make("B")], { shipGroupKey: undefined });
    expect(absent.group).toBeNull();
  });
  test("a single member is null", async () => {
    expect((await groupOf([make("A")])).group).toBeNull();
  });
  test("more than MAX_SHIP_GROUP members is null; exactly MAX_SHIP_GROUP is a group", async () => {
    const over = await groupOf(Array.from({ length: MAX_SHIP_GROUP + 1 }, (_, i) => make(`O${i}`)));
    expect(over.group).toBeNull();
    const at = await groupOf(Array.from({ length: MAX_SHIP_GROUP }, (_, i) => make(`O${i}`)));
    expect(at.group).toHaveLength(MAX_SHIP_GROUP);
  });
  test("another owner's order on the same key is not a member", async () => {
    const { group } = await groupOf([make("MINE"), make("THEIRS", { ownerId: "someone-else" })]);
    expect(group).toBeNull();
  });
  test("a result that does not contain the row itself is null", async () => {
    // The row claims a key whose stored members are two other orders (its own stored key differs).
    const t = convexTest(schema, modules);
    const group = await t.run(async (ctx) => {
      const lone = await ctx.db.insert("marketplaceSales", make("LONE", { shipGroupKey: "OTHERKEY0000" }));
      await ctx.db.insert("marketplaceSales", make("A"));
      await ctx.db.insert("marketplaceSales", make("B"));
      const row = { ...(await ctx.db.get(lone))!, shipGroupKey: KEY };
      return shipGroupOf(ctx, row);
    });
    expect(group).toBeNull();
  });
  test("the window is 30 days", () => {
    expect(SHIP_GROUP_WINDOW_MS).toBe(30 * 24 * 60 * 60 * 1000);
  });
  test("orders more than 30 days apart are not combined, from either member", async () => {
    const t = convexTest(schema, modules);
    const { first, second } = await t.run(async (ctx) => {
      const a = await ctx.db.insert("marketplaceSales", make("A", { orderDate: 1_000 }));
      const b = await ctx.db.insert("marketplaceSales", make("B", { orderDate: 1_000 + SHIP_GROUP_WINDOW_MS + 1 }));
      return { first: await shipGroupOf(ctx, (await ctx.db.get(a))!), second: await shipGroupOf(ctx, (await ctx.db.get(b))!) };
    });
    expect(first).toBeNull();
    expect(second).toBeNull();
  });
  test("exactly 30 days apart is still one group", async () => {
    const { group } = await groupOf([make("A", { orderDate: 1_000 }), make("B", { orderDate: 1_000 + SHIP_GROUP_WINDOW_MS })]);
    expect(group).toHaveLength(2);
  });
  test("orders 25 and 50 days after the first split: every member is within 30 days of the others, the same from each", async () => {
    const day = 24 * 60 * 60 * 1000;
    const t = convexTest(schema, modules);
    const results = await t.run(async (ctx) => {
      const ids = [];
      for (const [i, days] of [0, 25, 50].entries()) ids.push(await ctx.db.insert("marketplaceSales", make(`C${i}`, { orderDate: 1_000 + days * day })));
      const out = [];
      for (const id of ids) out.push((await shipGroupOf(ctx, (await ctx.db.get(id))!))?.map((r) => r.orderNo) ?? null);
      return out;
    });
    expect(results).toEqual([["C1", "C0"], ["C1", "C0"], null]);
  });
  test("the window is measured from the cluster's first order: day 0, 20, 30 combine, day 31 starts the next", async () => {
    const day = 24 * 60 * 60 * 1000;
    const t = convexTest(schema, modules);
    const results = await t.run(async (ctx) => {
      const ids = [];
      for (const [i, days] of [0, 20, 30, 31].entries()) ids.push(await ctx.db.insert("marketplaceSales", make(`W${i}`, { orderDate: 1_000 + days * day })));
      const out = [];
      for (const id of ids) out.push((await shipGroupOf(ctx, (await ctx.db.get(id))!))?.map((r) => r.orderNo) ?? null);
      return out;
    });
    expect(results).toEqual([["W2", "W1", "W0"], ["W2", "W1", "W0"], ["W2", "W1", "W0"], null]);
  });
  test("a gap splits the number into clusters; each member reads its own, a lone cluster is null", async () => {
    const day = 24 * 60 * 60 * 1000;
    const t = convexTest(schema, modules);
    const results = await t.run(async (ctx) => {
      const days: Array<[string, number]> = [["A", 0], ["B", 10], ["C", 100], ["D", 110], ["E", 300]];
      const ids = [];
      for (const [name, d] of days) ids.push(await ctx.db.insert("marketplaceSales", make(name, { orderDate: 1_000 + d * day })));
      const out = [];
      for (const id of ids) out.push((await shipGroupOf(ctx, (await ctx.db.get(id))!))?.map((r) => r.orderNo) ?? null);
      return out;
    });
    expect(results).toEqual([["B", "A"], ["B", "A"], ["D", "C"], ["D", "C"], null]);
  });
});
