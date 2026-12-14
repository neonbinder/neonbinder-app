/**
 * NEO-810 — `orderSticker.forSale`: the owner's Print QR call. Owner only,
 * mints once, never rewrites, returns the caller's own filtered logo.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { SCAN_PAGE_TOKEN_RE } from "../lib/shipping/scan-page-link";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const NOW = 1_700_000_000_000;

function setup() {
  const t = convexTest(schema, modules);
  const sale = (ownerId: string, trackPageToken?: string) =>
    t.run(async (ctx) =>
      ctx.db.insert("marketplaceSales", {
        ownerId,
        platform: "ebay",
        orderId: `order-${ownerId}`,
        orderNo: "ORD-1",
        orderDate: NOW,
        status: "PAID",
        totals: {},
        items: [],
        firstSeenAt: NOW,
        lastUpdated: NOW,
        ...(trackPageToken ? { trackPageToken } : {}),
      }),
    );
  const profile = (userId: string, photoUrl?: string, qrLogoUrl?: string) =>
    t.run(async (ctx) =>
      ctx.db.insert("publicProfiles", {
        userId,
        username: `u-${userId}`,
        ...(photoUrl !== undefined ? { photoUrl } : {}),
        ...(qrLogoUrl !== undefined ? { qrLogoUrl } : {}),
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
  return { t, sale, profile };
}

describe("orderSticker.forSale", () => {
  test("mints a well-formed token on first use and stores it on the sale", async () => {
    const { t, sale } = setup();
    const saleId = await sale("alice");

    const out = await t.withIdentity({ subject: "alice" }).mutation(api.orderSticker.forSale, { saleId });

    expect(out.token).toMatch(SCAN_PAGE_TOKEN_RE);
    expect(Object.keys(out)).toEqual(["token"]);
    const row = await t.run(async (ctx) => ctx.db.get(saleId));
    expect(row!.trackPageToken).toBe(out.token);
  });

  test("a second press returns the same token and never rewrites", async () => {
    const { t, sale } = setup();
    const saleId = await sale("alice");
    const alice = t.withIdentity({ subject: "alice" });

    const first = await alice.mutation(api.orderSticker.forSale, { saleId });
    const second = await alice.mutation(api.orderSticker.forSale, { saleId });

    expect(second.token).toBe(first.token);
  });

  test("an order stored with a token keeps it", async () => {
    const { t, sale } = setup();
    const saleId = await sale("alice", "Ex3_-Lm5Nq7Rs9Tu1Vw2Xy");

    const out = await t.withIdentity({ subject: "alice" }).mutation(api.orderSticker.forSale, { saleId });

    expect(out.token).toBe("Ex3_-Lm5Nq7Rs9Tu1Vw2Xy");
  });

  test("someone else's order and a deleted order throw the same error, and mint nothing", async () => {
    const { t, sale } = setup();
    const bobs = await sale("bob");
    const gone = await sale("alice");
    await t.run(async (ctx) => ctx.db.delete(gone));
    const alice = t.withIdentity({ subject: "alice" });

    const foreign = await alice.mutation(api.orderSticker.forSale, { saleId: bobs }).catch((e: Error) => e.message);
    const missing = await alice.mutation(api.orderSticker.forSale, { saleId: gone }).catch((e: Error) => e.message);

    expect(foreign).toContain("Order not found");
    expect(missing).toContain("Order not found");
    const row = await t.run(async (ctx) => ctx.db.get(bobs));
    expect(row!.trackPageToken).toBeUndefined();
  });

  test("a signed-out caller is refused", async () => {
    const { t, sale } = setup();
    const saleId = await sale("alice");
    await expect(t.mutation(api.orderSticker.forSale, { saleId })).rejects.toThrow("Not authenticated");
  });

  test("returns the caller's own logo, filtered like the buyer page's", async () => {
    const { t, sale, profile } = setup();
    const saleId = await sale("alice");
    await profile("alice", "https://img.invalid/logo.png");
    await profile("bob", "https://img.invalid/bob.png");

    const out = await t.withIdentity({ subject: "alice" }).mutation(api.orderSticker.forSale, { saleId });

    expect(out.logoUrl).toBe("https://img.invalid/logo.png");
  });

  test.each([["javascript:alert(1)"], ["http://img.invalid/plain.png"], ["/relative.png"]])(
    "a logo that is not https or data:image (%s) is omitted",
    async (photoUrl) => {
      const { t, sale, profile } = setup();
      const saleId = await sale("alice");
      await profile("alice", photoUrl);

      const out = await t.withIdentity({ subject: "alice" }).mutation(api.orderSticker.forSale, { saleId });

      expect(out.logoUrl).toBeUndefined();
      expect("logoUrl" in out).toBe(false);
    },
  );

  test("a staged data:image logo is kept; no profile means no logo", async () => {
    const { t, sale, profile } = setup();
    const saleId = await sale("alice");
    const alice = t.withIdentity({ subject: "alice" });
    expect((await alice.mutation(api.orderSticker.forSale, { saleId })).logoUrl).toBeUndefined();

    await profile("alice", "data:image/png;base64,AAAA");
    expect((await alice.mutation(api.orderSticker.forSale, { saleId })).logoUrl).toBe("data:image/png;base64,AAAA");
  });

  test("the QR logo wins over the main shop logo, and the main logo is the fallback", async () => {
    const { t, sale, profile } = setup();
    const saleId = await sale("alice");
    const both = await profile("alice", "https://img.invalid/main.png", "https://img.invalid/qr.png");
    const alice = t.withIdentity({ subject: "alice" });
    expect((await alice.mutation(api.orderSticker.forSale, { saleId })).logoUrl).toBe("https://img.invalid/qr.png");

    await t.run(async (ctx) => ctx.db.patch(both, { qrLogoUrl: undefined }));
    expect((await alice.mutation(api.orderSticker.forSale, { saleId })).logoUrl).toBe("https://img.invalid/main.png");
  });

  test("a QR logo alone is used; neither logo means none", async () => {
    const { t, sale, profile } = setup();
    const saleId = await sale("alice");
    const alice = t.withIdentity({ subject: "alice" });
    const id = await profile("alice", undefined, "https://img.invalid/qr.png");
    expect((await alice.mutation(api.orderSticker.forSale, { saleId })).logoUrl).toBe("https://img.invalid/qr.png");

    await t.run(async (ctx) => ctx.db.patch(id, { qrLogoUrl: undefined }));
    expect((await alice.mutation(api.orderSticker.forSale, { saleId })).logoUrl).toBeUndefined();
  });

  test("the QR logo is held to the same filter as the photo", async () => {
    const { t, sale, profile } = setup();
    const saleId = await sale("alice");
    await profile("alice", "https://img.invalid/main.png", "javascript:alert(1)");
    const out = await t.withIdentity({ subject: "alice" }).mutation(api.orderSticker.forSale, { saleId });
    expect(out.logoUrl).toBe("https://img.invalid/main.png");
  });
});
