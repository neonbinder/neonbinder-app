/** NEO-903 — the pure rules of an eBay ship group (`lib/saleGroups`). */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import type { Doc } from "../_generated/dataModel";
import { MAX_SHIP_GROUP, combinedAmount, newestFirst, shipGroupKeyOf, shipGroupOf, singleAmount } from "./saleGroups";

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
});
