/**
 * NEO-773 — `readMyEbayItem`: the caller names one of their listed cards by
 * printed number; the action resolves it against the caller's OWN live eBay
 * listings (exactly one), reads the item through the eBay client and shows
 * its package type, weight in oz and first "Card Thickness" value. The eBay
 * client is replaced (a file of its own: the mock is file-wide); its real
 * request shape is in `adapters/ebaySeller.test.ts`.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { __resetContractCache } from "./credentials";

const ebay = vi.hoisted(() => ({ open: vi.fn(), item: vi.fn() }));
vi.mock("./adapters/ebaySeller", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./adapters/ebaySeller")>()),
  openEbaySellerSession: ebay.open,
  getInventoryItem: ebay.item,
}));

const modules = (import.meta as unknown as { glob: (pattern: string) => Record<string, () => Promise<unknown>> }).glob(
  "./**/*.*s",
);
const ME = "user_readitem_aaaa";
const OTHER = "user_readitem_bbbb";
const NOW = 1_700_000_000_000;
const FAKE_ENV = {
  TESTING_RESET_SECRET: "test-enabled",
  NEONBINDER_BSC_API_BASE: "https://neonbinder-fake-bsc-abc123-uc.a.run.app",
  NEONBINDER_FAKE_BSC_KEY: "caller-key",
  CONVEX_CLOUD_URL: "https://happy-otter-123.convex.cloud",
  EBAY_ENVIRONMENT: "fake",
};
const SESSION = { ownerId: ME, token: "t" };

type T = ReturnType<typeof convexTest>;

beforeEach(() => {
  __resetContractCache();
  ebay.open.mockReset().mockResolvedValue({ ok: true, value: SESSION });
  ebay.item.mockReset();
  for (const [k, val] of Object.entries(FAKE_ENV)) vi.stubEnv(k, val);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** A card per number, and a live eBay link for each of `listed` (owner, number, sku). */
async function seed(t: T, listed: Array<{ owner: string; number: string; sku: string; status?: "live" | "ended" }>) {
  await t.run(async (ctx) => {
    const sport = await ctx.db.insert("selectorOptions", {
      level: "sport", value: "Baseball", platformData: {}, isCustom: false, children: [], lastUpdated: NOW,
    } as never);
    const variant = await ctx.db.insert("selectorOptions", {
      level: "variantType", value: "Base", platformData: {}, isCustom: false, children: [], parentId: sport, lastUpdated: NOW,
    } as never);
    const cards = new Map<string, Id<"cardChecklist">>();
    for (const l of listed) {
      if (!cards.has(l.number)) {
        cards.set(
          l.number,
          await ctx.db.insert("cardChecklist", {
            selectorOptionId: variant, cardNumber: l.number, cardName: `P ${l.number}`, listingTitle: `C ${l.number}`,
            sportId: sport, platformData: {}, sortOrder: 0, lastUpdated: NOW,
          } as never),
        );
      }
      await ctx.db.insert("marketplaceListingLinks", {
        ownerId: l.owner, platform: "ebay", cardId: cards.get(l.number)!, conditionCode: "NM", sku: l.sku, offerId: `O-${l.sku}`,
        status: l.status ?? "live", listingId: `L-${l.sku}`, lastUpdated: NOW,
      } as never);
    }
  });
}

const read = (t: T, cardNumber: string, user: string | null = ME) =>
  (user === null ? t : t.withIdentity({ subject: user })).action(api.testing.readMyEbayItem, { cardNumber });

describe("readMyEbayItem locks", () => {
  test("throws where TESTING_RESET_SECRET is unset, before any read", async () => {
    vi.stubEnv("TESTING_RESET_SECRET", "");
    await expect(read(convexTest(schema, modules), "1")).rejects.toThrow(/not enabled/);
    expect(ebay.open).not.toHaveBeenCalled();
  });

  test("refuses an anonymous caller", async () => {
    await expect(read(convexTest(schema, modules), "1", null)).rejects.toThrow(/Not authenticated/);
    expect(ebay.open).not.toHaveBeenCalled();
  });

  test("refuses a deployment whose eBay is not the fake", async () => {
    vi.stubEnv("EBAY_ENVIRONMENT", "sandbox");
    vi.stubEnv("EBAY_CLIENT_ID", "cid");
    vi.stubEnv("EBAY_RU_NAME", "ru");
    await expect(read(convexTest(schema, modules), "1")).rejects.toThrow(/does not talk to the fake eBay/);
    expect(ebay.open).not.toHaveBeenCalled();
  });

  test("refuses a blank or control-character number before reading anything", async () => {
    const t = convexTest(schema, modules);
    await expect(read(t, "  ")).rejects.toThrow(/cardNumber.listedCardNumber/);
    await expect(read(t, "1\n2")).rejects.toThrow(/cardNumber.listedCardNumber/);
    expect(ebay.open).not.toHaveBeenCalled();
  });
});

describe("readMyEbayItem", () => {
  test("reads the caller's one listing by SKU and shows package, weight in oz and the first thickness value", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [{ owner: ME, number: "TC-1", sku: "SKU-ME" }, { owner: OTHER, number: "TC-1", sku: "SKU-OTHER" }]);
    ebay.item.mockResolvedValue({
      ok: true,
      value: { packageType: "LETTER", weight: { value: 3, unit: "OUNCE" }, aspects: { "Card Thickness": ["35pt", "40pt"] } },
    });
    expect(await read(t, "tc-1")).toEqual({ packageType: "LETTER", weightOz: 3, cardThickness: "35pt" });
    expect(ebay.open).toHaveBeenCalledWith(expect.anything(), ME);
    expect(ebay.item).toHaveBeenCalledTimes(1);
    expect(ebay.item.mock.calls[0][1]).toBe(SESSION);
    expect(ebay.item.mock.calls[0][2]).toBe("SKU-ME");
  });

  test("a missing aspect, package or weight reads as null; a weight in another unit is not an ounce count", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [{ owner: ME, number: "TC-1", sku: "S" }]);
    ebay.item.mockResolvedValue({ ok: true, value: { packageType: null, weight: null, aspects: { Sport: ["Baseball"] } } });
    expect(await read(t, "TC-1")).toEqual({ packageType: null, weightOz: null, cardThickness: null });
    ebay.item.mockResolvedValue({
      ok: true,
      value: { packageType: "PACKAGE_THICK_ENVELOPE", weight: { value: 170, unit: "GRAM" }, aspects: { "Card Thickness": [] } },
    });
    expect(await read(t, "TC-1")).toEqual({ packageType: "PACKAGE_THICK_ENVELOPE", weightOz: null, cardThickness: null });
  });

  test("refuses with no eBay call when no listing, an ended one only, or several listings carry the number", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [
      { owner: ME, number: "NONE", sku: "A", status: "ended" },
      { owner: ME, number: "TWO", sku: "B" },
      { owner: ME, number: "TWO", sku: "C" },
      { owner: OTHER, number: "THEIRS", sku: "D" },
    ]);
    await expect(read(t, "NONE")).rejects.toThrow(/none of your cards with that number is listed on eBay/);
    await expect(read(t, "THEIRS")).rejects.toThrow(/none of your cards with that number is listed on eBay/);
    await expect(read(t, "TWO")).rejects.toThrow(/more than one of your listings on eBay/);
    expect(ebay.open).not.toHaveBeenCalled();
    expect(ebay.item).not.toHaveBeenCalled();
  });

  test("throws NB's sentence when the session or the read fails, and when eBay has no item", async () => {
    const t = convexTest(schema, modules);
    await seed(t, [{ owner: ME, number: "TC-1", sku: "S" }]);
    ebay.open.mockResolvedValueOnce({ ok: false, failure: { kind: "no_token", message: "No eBay token." } });
    await expect(read(t, "TC-1")).rejects.toThrow("Could not open the eBay session: No eBay token.");
    ebay.item.mockResolvedValueOnce({ ok: false, failure: { kind: "http", message: "eBay refused." } });
    await expect(read(t, "TC-1")).rejects.toThrow("Could not read the eBay item: eBay refused.");
    ebay.item.mockResolvedValueOnce({ ok: true, value: null });
    await expect(read(t, "TC-1")).rejects.toThrow("eBay has no item for that listing");
  });
});
