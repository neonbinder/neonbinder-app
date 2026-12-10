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
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SCAN_PAGE_TOKEN_RE } from "../lib/shipping/scan-page-link";
import { describeTrackingStatus } from "../lib/shipping/tracking-status";
import { PUBLIC_TRACKING_STATUSES } from "./publicTracking";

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
    expect(Object.keys(result!).sort()).toEqual(["purchasedAt", "scans", "status"]);
    expect(result!.purchasedAt).toBe(NOW);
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
      "seller_handle_xyz",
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

    expect(result).toEqual({ purchasedAt: NOW, scans: [] });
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

const LABEL_FOR_IN_TRANSIT = describeTrackingStatus("in_transit").label;

async function messagesFor(
  scans: Array<{ at: number; status: string; message: string; city?: string; state?: string }>,
) {
  const t = convexTest(schema, modules);
  await seedRow(t, { scans });
  const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });
  return result!.scans;
}

async function seedProfile(
  t: ReturnType<typeof convexTest>,
  fields: Record<string, unknown> = {},
) {
  await t.run(async (ctx) =>
    ctx.db.insert("publicProfiles", {
      userId: "user_seller_aaaa1111",
      username: "seller_handle_xyz".replace(/_/g, "-"),
      tagline: "A tagline nobody asked for",
      brandColor1: "#123456",
      paypalUsername: "seller-pp-handle",
      twitterUrl: "https://x.example/seller",
      createdAt: NOW,
      updatedAt: NOW,
      ...fields,
    } as never),
  );
}

describe("publicTracking.scanPage names the seller's store", () => {
  test("the purchase date is the day the label was bought", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t, { purchasedAt: NOW - 5 * HOUR });
    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });
    expect(result!.purchasedAt).toBe(NOW - 5 * HOUR);
  });

  test("a profile with a display name gives its name and https logo, and nothing else of the profile", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t);
    await seedProfile(t, { displayName: "  Diamond Cards  ", photoUrl: "https://storage.example/logo.png" });

    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });

    expect(result!.seller).toEqual({ name: "Diamond Cards", photoUrl: "https://storage.example/logo.png" });
    const text = JSON.stringify(result);
    for (const leak of ["seller-handle-xyz", "A tagline", "#123456", "seller-pp-handle", "x.example", "user_seller_aaaa1111", "username", "tagline"]) {
      expect(text, leak).not.toContain(leak);
    }
  });

  test("a staged data:image logo is kept", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t);
    await seedProfile(t, { displayName: "Diamond Cards", photoUrl: "data:image/png;base64,iVBORw0KGgo=" });
    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });
    expect(result!.seller).toEqual({ name: "Diamond Cards", photoUrl: "data:image/png;base64,iVBORw0KGgo=" });
  });

  test.each([
    ["a blank display name", { displayName: "   " }],
    ["no display name", {}],
  ])("%s falls back to the username", async (_name, fields) => {
    const t = convexTest(schema, modules);
    await seedRow(t);
    await seedProfile(t, fields);
    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });
    expect(result!.seller).toEqual({ name: "seller-handle-xyz" });
  });

  test("a seller with no profile has no seller key at all", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t);
    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });
    expect(result).not.toBeNull();
    expect("seller" in result!).toBe(false);
  });

  test("another user's profile is never read", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t);
    await seedProfile(t, { userId: "user_someone_else", username: "other-store", displayName: "Other Store" });
    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });
    expect("seller" in result!).toBe(false);
  });

  test.each([
    ["http", "http://storage.example/logo.png"],
    ["javascript", "javascript:alert(1)"],
    ["data but not an image", "data:text/html;base64,PHNjcmlwdD4="],
    ["a relative path", "/logo.png"],
    ["a protocol-relative url", "//storage.example/logo.png"],
    ["blank", "  "],
  ])("a %s photoUrl is dropped, the name stays", async (_name, photoUrl) => {
    const t = convexTest(schema, modules);
    await seedRow(t);
    await seedProfile(t, { displayName: "Diamond Cards", photoUrl });
    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });
    expect(result!.seller).toEqual({ name: "Diamond Cards" });
    expect(Object.keys(result!.seller!)).toEqual(["name"]);
  });
});

describe("publicTracking.scanPage filters the scan text at the read", () => {
  test("real USPS wording passes unchanged, the whole fixture included", async () => {
    const scans = await messagesFor(
      [...SCANS, "Arrived at USPS Regional Facility", "Delivered, Front Door/Porch", "Notice Left (No Authorized Recipient Available)", "Departed Post Office", "USPS in possession of item.", "Out for Delivery, Expected Delivery by 8:00pm"].map(
        (entry, i) => (typeof entry === "string" ? { at: NOW + i, status: "in_transit", message: entry } : entry),
      ),
    );
    expect(scans.map((scan) => scan.message).sort()).toEqual(
      [
        "Origin Processing Cancellation of Postage",
        "Destination MMP Processing",
        "Delivery",
        "Arrived at USPS Regional Facility",
        "Delivered, Front Door/Porch",
        "Notice Left (No Authorized Recipient Available)",
        "Departed Post Office",
        "USPS in possession of item.",
        "Out for Delivery, Expected Delivery by 8:00pm",
      ].sort(),
    );
  });

  test.each([
    ["an https URL", "See https://evil.example/pay now"],
    ["a bare domain", "Visit evil.com today"],
    ["a domain with a space before the dot", "Visit evil .com"],
    ["a domain with a space after the dot", "Visit evil. com now"],
    ["a spaced domain ending the text", "Pay at evil .net"],
    ["a spaced domain mid-text", "visit evil .net now"],
    ["a spaced dot-com", "evil .com"],
    ["a dot then space then com", "evil. com"],
    ["a dot, space and ru", "evil. ru now"],
    ["a dot, space and de", "evil. de"],
    ["a spaced .ru", "EVIL. RU"],
    ["a spaced .cn", "evil. cn"],
    ["a spaced .tk", "evil. tk"],
    ["a spaced .top", "evil. top"],
    ["a spaced .click", "evil. click"],
    ["a spaced .ai", "evil. ai"],
    ["a spaced .gg", "evil. gg"],
    ["a space before .to", "evil .to"],
    ["a spaced .cc", "evil. cc"],
    ["a spaced .pw", "evil. pw"],
    ["a dotted-quad address", "Go to 192.168.0.1 now"],
    ["a bare dotted-quad address", "8.8.8.8"],
    ["www.", "Go to www.evil now"],
    ["an email", "Mail me at a@evil.com"],
    ["a dashed phone number", "Call 555-123-4567"],
    ["a bracketed phone number", "Call (555) 123 4567"],
    ["a plus-one phone number", "Call +1 555 123 4567"],
    ["ten bare digits", "5551234567"],
    ["a right-to-left override", "Delivered\u202Egpj.exe"],
    ["a zero-width space", "Deliv\u200Bered"],
    ["markup", "<b>Delivered</b>"],
    ["an empty string", ""],
    ["a whitespace-only string", "   "],
    ["201 characters", "a".repeat(201)],
    ["a full-width URL", "ｈｔｔｐｓ://evil.example"],
  ])("%s falls back to the scan status's own words", async (_name, message) => {
    const scans = await messagesFor([{ at: NOW, status: "in_transit", message }]);
    expect(scans[0].message).toBe(LABEL_FOR_IN_TRANSIT);
  });

  test("real USPS lines with a dot, a comma or a time still pass", async () => {
    const lines = [
      "Delivered, Front Door/Porch",
      "Out for Delivery, Expected Delivery by 8:00pm",
      "USPS in possession of item.",
      "Arrived at Hub.",
      "Arrived at ST. LOUIS MO DISTRIBUTION CENTER",
      "Accepted by U.S. Postal Service",
      "Arrived at Hub. Departed",
      "Delivery Attempted. To schedule redelivery",
      "ST. CLOUD",
      "W. COLUMBIA",
      "FT. MYERS",
    ];
    const scans = await messagesFor(lines.map((message, i) => ({ at: NOW + i, status: "in_transit", message })));
    expect(scans.map((scan) => scan.message)).toEqual(lines);
  });

  test("the length boundary: 200 characters are kept, 201 are not", async () => {
    const kept = "a".repeat(200);
    const scans = await messagesFor([
      { at: 1, status: "in_transit", message: kept },
      { at: 2, status: "in_transit", message: "a".repeat(201) },
    ]);
    expect(scans.map((scan) => scan.message)).toEqual([kept, LABEL_FOR_IN_TRANSIT]);
  });

  test("the digit boundary: a run of 6 digits is kept, a run of 7 is not", async () => {
    const scans = await messagesFor([
      { at: 1, status: "in_transit", message: "Hub 123456" },
      { at: 2, status: "in_transit", message: "Hub 1234567" },
    ]);
    expect(scans.map((scan) => scan.message)).toEqual(["Hub 123456", LABEL_FOR_IN_TRANSIT]);
  });

  test("the city boundary: 40 characters are kept, 41 are not", async () => {
    const forty = "X".repeat(40);
    const scans = await messagesFor([
      { at: 1, status: "in_transit", message: "A", city: forty },
      { at: 2, status: "in_transit", message: "B", city: "X".repeat(41) },
    ]);
    expect(scans.map((scan) => scan.city)).toEqual([forty, undefined]);
  });

  test("a message is normalised: runs of whitespace collapse and the ends are trimmed", async () => {
    const scans = await messagesFor([{ at: NOW, status: "in_transit", message: "  Arrived \n at   Hub  " }]);
    expect(scans[0].message).toBe("Arrived at Hub");
  });

  test("the fallback follows the scan's own status", async () => {
    const scans = await messagesFor([{ at: NOW, status: "delivered", message: "https://evil.example" }]);
    expect(scans[0].message).toBe(describeTrackingStatus("delivered").label);
  });

  test("a city is kept when plain and omitted otherwise", async () => {
    const scans = await messagesFor([
      { at: 1, status: "in_transit", message: "A", city: "ST. LOUIS" },
      { at: 2, status: "in_transit", message: "B", city: "O'FALLON" },
      { at: 3, status: "in_transit", message: "C", city: "Tacoma@evil" },
      { at: 8, status: "in_transit", message: "H", city: "evil.com" },
      { at: 9, status: "in_transit", message: "I", city: "MADISON" },
      { at: 10, status: "in_transit", message: "J", city: "OLYMPIA" },
      { at: 11, status: "in_transit", message: "K", city: "evil .com" },
      { at: 12, status: "in_transit", message: "L", city: "evil. com" },
      { at: 13, status: "in_transit", message: "M", city: "VISIT EVIL .COM" },
      { at: 14, status: "in_transit", message: "N", city: "FT. WORTH" },
      { at: 15, status: "in_transit", message: "O", city: "EVIL. TK" },
      { at: 4, status: "in_transit", message: "D", city: "Tacoma 98409" },
      { at: 5, status: "in_transit", message: "E", city: "X".repeat(41) },
      { at: 6, status: "in_transit", message: "F", city: "" },
      { at: 7, status: "in_transit", message: "G", city: "  Des   Moines " },
    ]);
    expect(scans.map((scan) => scan.city)).toEqual(["ST. LOUIS", "O'FALLON", undefined, undefined, undefined, undefined, "Des Moines", undefined, "MADISON", "OLYMPIA", undefined, undefined, undefined, "FT. WORTH", undefined]);
    for (const scan of scans) expect(Object.keys(scan).sort()).toEqual(scan.city === undefined ? ["at", "message"] : ["at", "city", "message"]);
  });

  test("a state is trimmed and upper-cased, and omitted unless two letters", async () => {
    const scans = await messagesFor([
      { at: 1, status: "in_transit", message: "A", state: " wa " },
      { at: 2, status: "in_transit", message: "B", state: "WA" },
      { at: 3, status: "in_transit", message: "C", state: "Washington" },
      { at: 4, status: "in_transit", message: "D", state: "W1" },
      { at: 5, status: "in_transit", message: "E", state: "" },
    ]);
    expect(scans.map((scan) => scan.state)).toEqual(["WA", "WA", undefined, undefined, undefined]);
  });
});

describe("publicTracking.scanPage status is a closed set of literals", () => {
  test("the literals are exactly the keys of STATUS_WORDS", () => {
    const source = readFileSync(join(__dirname, "..", "lib", "shipping", "tracking-status.ts"), "utf8");
    const block = source.match(/const STATUS_WORDS[^=]*=\s*\{([\s\S]*?)\n\};/)![1];
    const keys = [...block.matchAll(/^  (\w+):/gm)].map((match) => match[1]);
    expect([...PUBLIC_TRACKING_STATUSES].sort()).toEqual(keys.sort());
  });

  test.each([...PUBLIC_TRACKING_STATUSES])("%s passes through", async (status) => {
    const t = convexTest(schema, modules);
    await seedRow(t, { trackingStatus: status });
    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });
    expect(result!.status).toBe(status);
  });

  test("case and padding are folded onto the literal", async () => {
    const t = convexTest(schema, modules);
    await seedRow(t, { trackingStatus: "  In_Transit " });
    const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });
    expect(result!.status).toBe("in_transit");
  });

  test.each(["<script>alert(1)</script>", "https://evil.example", "delivered!", "", "in transit"])(
    "%j reads as no status at all",
    async (status) => {
      const t = convexTest(schema, modules);
      await seedRow(t, { trackingStatus: status });
      const result = await t.query(api.publicTracking.scanPage, { token: TOKEN });
      expect(result).not.toBeNull();
      expect(Object.keys(result!).sort()).toEqual(["purchasedAt", "scans"]);
    },
  );
});

describe("newScanPageToken", () => {
  test("is 22 base64url characters and differs on every call", () => {
    const tokens = Array.from({ length: 50 }, () => newScanPageToken());
    for (const token of tokens) expect(token).toMatch(SCAN_PAGE_TOKEN_RE);
    expect(new Set(tokens).size).toBe(50);
  });
});
