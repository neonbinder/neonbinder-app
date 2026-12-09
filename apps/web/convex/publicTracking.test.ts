/**
 * NEO-764 — the buyer scan page's one public read. Proves exactly what an
 * anonymous holder of a token can learn (an allowlist, field by field), and
 * that everything that is not a live token reads as the same `null`.
 */
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { newScanPageToken } from "./shipmentTracking";
import { SCAN_PAGE_TOKEN_RE } from "../lib/shipping/scan-page-link";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const TOKEN = "Ab3_-Zq9Xw1Yt5Ur7Io2Pl";
const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

const SCANS = [
  { at: NOW - 3 * HOUR, status: "in_transit", message: "Destination MMP Processing", city: "TACOMA", state: "WA", zip: "98409", country: "US" },
  { at: NOW - 9 * HOUR, status: "pre_transit", message: "Origin Processing Cancellation of Postage", city: "MADISON", state: "WI", zip: "53703", country: "US" },
  { at: NOW - HOUR, status: "out_for_delivery", message: "Delivery" },
];

async function seedRow(
  t: ReturnType<typeof convexTest>,
  fields: Record<string, unknown> = {},
) {
  return await t.run(async (ctx) =>
    ctx.db.insert("labelPurchases", {
      userId: "user_seller_aaaa1111",
      easypostShipmentId: "shp_fixture_0001",
      trackingCode: "0000000000000000000000000000000",
      costCents: 78,
      weightOz: 1,
      toAddress: {
        name: "Fixture Buyer",
        line1: "1 Fixture Way",
        city: "Olympia",
        state: "WA",
        postalCode: "98501",
        country: "US",
      },
      labelUrl: "https://easypost-files.invalid/fixture.png",
      purchasedAt: NOW,
      trackerId: "trk_fixture",
      trackingStatus: "out_for_delivery",
      trackingStatusDetail: "out_for_delivery",
      trackerUpdatedAt: NOW,
      lastScanAt: NOW - HOUR,
      estDeliveryAt: NOW,
      publicTrackingUrl: "https://tracking.invalid/fixture",
      lastRefreshAt: NOW,
      scans: SCANS,
      scanPageToken: TOKEN,
      ...fields,
    }),
  );
}

describe("publicTracking.scanPage", () => {
  test("a known token returns exactly the allowlist, with no zip or country on any scan", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t);

    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });

    expect(result).not.toBeNull();
    expect(Object.keys(result!).sort()).toEqual(["scans", "status"]);
    expect(result!.status).toBe("out_for_delivery");
    expect(result!.scans).toHaveLength(3);
    for (const scan of result!.scans) {
      for (const key of Object.keys(scan)) {
        expect(["at", "message", "city", "state"]).toContain(key);
      }
    }
    expect(result!.scans[1]).toEqual({ at: NOW - 3 * HOUR, message: "Destination MMP Processing", city: "TACOMA", state: "WA" });
    // A scan with no location carries no empty keys.
    expect(result!.scans[2]).toEqual({ at: NOW - HOUR, message: "Delivery" });
    expect(Object.keys(result!.scans[2])).toEqual(["at", "message"]);
  });

  test("nothing about the label, recipient or seller reaches the answer", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t);

    const text = JSON.stringify(await t.query(api.publicTracking.scanPage, { token: TOKEN }));

    for (const secret of [
      "Fixture Buyer",
      "1 Fixture Way",
      "98501",
      "98409",
      "53703",
      "0000000000000000000000000000000",
      "shp_fixture_0001",
      "trk_fixture",
      "user_seller_aaaa1111",
      "tracking.invalid",
      "easypost-files",
      TOKEN,
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  test("scans come back oldest first, the order Label History reads them in", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t);

    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });

    expect(result!.scans.map((scan) => scan.message)).toEqual([
      "Origin Processing Cancellation of Postage",
      "Destination MMP Processing",
      "Delivery",
    ]);
  });

  test("a label with no scans and no status yet is an empty answer, not null", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t, {
      scans: undefined,
      trackingStatus: undefined,
      trackerId: undefined,
      trackingStatusDetail: undefined,
      trackerUpdatedAt: undefined,
      lastScanAt: undefined,
      estDeliveryAt: undefined,
      publicTrackingUrl: undefined,
      lastRefreshAt: undefined,
    });

    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });

    expect(result).toEqual({ scans: [] });
  });

  test("an unknown but well-formed token is null", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t);

    await expect(
      t.query(api.publicTracking.scanPage, { token: "Zz9_-Yy8Xx7Ww6Vv5Uu4Tt" }),
    ).resolves.toBeNull();
  });

  test.each([
    ["empty", ""],
    ["21 characters", TOKEN.slice(1)],
    ["23 characters", `${TOKEN}x`],
    ["a dot", `${TOKEN.slice(0, 21)}.`],
    ["a slash", `${TOKEN.slice(0, 21)}/`],
    ["a space", `${TOKEN.slice(0, 21)} `],
    ["the token plus a path", `${TOKEN}/x`],
    ["a newline", `${TOKEN}\n`],
  ])("a malformed token (%s) is null even beside a live row", async (_name, token) => {
    const t = convexTest(schema, modules);
    await seedRow(t);

    await expect(t.query(api.publicTracking.scanPage, { token })).resolves.toBeNull();
  });

  test("a row with no token is never found by an empty or missing one", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t, { scanPageToken: undefined });

    await expect(t.query(api.publicTracking.scanPage, { token: "" })).resolves.toBeNull();
    await expect(t.query(api.publicTracking.scanPage, { token: "undefined" })).resolves.toBeNull();
  });

  test("two rows sharing a token never throw: the first answers", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t);
    await seedRow(t, { easypostShipmentId: "shp_fixture_0002" });

    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });

    expect(result).not.toBeNull();
  });

  test("it never logs: a hit, a miss and a bad shape write nothing to the console", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t);
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    try {
      await t.query(api.publicTracking.scanPage, { token: TOKEN });
      await t.query(api.publicTracking.scanPage, { token: "Zz9_-Yy8Xx7Ww6Vv5Uu4Tt" });
      await t.query(api.publicTracking.scanPage, { token: "nope" });
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("newScanPageToken", () => {
  test("is 22 base64url characters and differs on every call", () => {
    const tokens = Array.from({ length: 50 }, () => newScanPageToken());
    for (const token of tokens) expect(token).toMatch(SCAN_PAGE_TOKEN_RE);
    expect(new Set(tokens).size).toBe(50);
  });
});
