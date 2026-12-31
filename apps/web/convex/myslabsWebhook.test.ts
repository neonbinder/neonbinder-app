/**
 * NEO-749 — `POST /webhooks/myslabs/<token>`: only a hint. The token's shape is
 * refused before any database read, an oversize body is refused (413), only the
 * event type and the slab id are read, an unknown slab is ignored, posts for one
 * link are debounced, the body (it holds the buyer's details) is never stored or
 * logged, and the answer schedules ONE re-read of the slab from MySlabs, which
 * runs the poll's own record-and-apply.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import * as webhook from "./myslabsWebhook";
import { MYSLABS_CHECK_DEBOUNCE_MS, MYSLABS_WEBHOOK_MAX_BODY_BYTES } from "./myslabsWebhook";
import { cancelScheduled } from "../lib/testing/drain-scheduled";
import { addedWithPrice } from "../lib/testing/common-prices";
import { myslabsSkuOwnerPart } from "./lib/myslabsListing";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    getSiteTokenForUser: internalAction({
      args: { site: v.string(), userId: v.string() },
      returns: v.any(),
      handler: async () => ({ token: "tok-1" }),
    }),
    refreshSiteTokenForUser: internalAction({
      args: { site: v.string(), userId: v.string() },
      returns: v.any(),
      handler: async () => ({ refreshed: false }),
    }),
  };
});
await import("./credentials");

vi.mock("./lib/convexIdCodec", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/convexIdCodec")>();
  return { ...actual, tableNumberOf: (id: string) => (/^\d+[A-Za-z]+$/.test(id) ? 1 : null) };
});

const OWNER = "collector_myslabs_hook_001";
const ME = { subject: OWNER };
const NOW = 1_700_000_000_000;
const TOKEN = "Zk3_-".repeat(8) + "abc"; // 43 characters
const BUYER = "Jane Q. Buyer";
const BUYER_EMAIL = "jane.buyer@example.com";

type T = ReturnType<typeof convexTest>;

async function setup() {
  const t = convexTest(schema, modules);
  const me = t.withIdentity(ME);
  await me.mutation(api.collectionContainers.ensureSystem, {});
  const box = (await me.mutation(api.collectionContainers.create, { kind: "box", name: "Box A" })).containerId;
  const ids = await t.run(async (ctx) => {
    const row = (level: string, value: string, parentId?: Id<"selectorOptions">) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        platformData: {},
        isCustom: false,
        children: [],
        ...(parentId ? { parentId } : {}),
        lastUpdated: NOW,
      } as never);
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2021", sport);
    const set = await row("setName", "Topps", year);
    const variant = await row("variantType", "Base", set);
    const cardId = await ctx.db.insert("cardChecklist", {
      selectorOptionId: variant,
      cardNumber: "1",
      cardName: "Player 1",
      listingTitle: "2021 Topps #1",
      features: { season: "2021" },
      sportId: sport,
      platformData: {},
      isCustom: false,
      sortOrder: 0,
      lastUpdated: NOW,
    } as never);
    await ctx.db.insert("userProfiles", {
      userId: OWNER,
      marketplaceAccountIds: { myslabsAccountKey: "b".repeat(64) },
      siteCredentials: [{ site: "myslabs", hasCredentials: true }],
    } as never);
    await ctx.db.insert("marketplaceListingStates", { ownerId: OWNER, platform: "myslabs", listingStartedAt: NOW, lastUpdated: NOW });
    await ctx.db.insert("myslabsSellerSettings", { ownerId: OWNER, webhookToken: TOKEN, lastUpdated: NOW });
    return { cardId };
  });
  // NEO-844: the common price is in place for the add, then taken back.
  await addedWithPrice(t, OWNER, [ids.cardId], () =>
    me.mutation(api.collection.addLineItem, {
      cardId: ids.cardId,
      details: { quantity: 1, homeId: box, condition: "Near Mint", minPriceCents: 2500 } as never,
    }),
  );
  const sku = `NB3-${await myslabsSkuOwnerPart(OWNER)}-${ids.cardId}-R-A`;
  await t.run(async (ctx) => {
    await ctx.db.insert("myslabsListingLinks", {
      ownerId: OWNER,
      cardId: ids.cardId,
      listingKey: "R-A",
      target: { kind: "raw", condition: "A" },
      sku,
      slabId: "5001",
      status: "live",
      lastUpdated: NOW,
    });
  });
  return { t, me, sku, ...ids };
}
type S = Awaited<ReturnType<typeof setup>>;

const envelope = (event: string, slabId: unknown = 5001) =>
  JSON.stringify({
    event_type: event,
    event_timestamp: "2026-12-07T10:00:00.000Z",
    slab: {
      id: slabId,
      title: "2021 Topps #1",
      payment: { buyer: BUYER, buyer_email: BUYER_EMAIL, buyer_shipping_address: { line1: "1 Main St" } },
    },
  });

const post = (t: T, token: string, body: string, headers: Record<string, string> = {}) =>
  t.fetch(`/webhooks/myslabs/${token}`, { method: "POST", headers, body });

const scheduledChecks = (t: T) =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes("checkSlab")));
const link = (s: S) => s.t.run(async (ctx) => (await ctx.db.query("myslabsListingLinks").collect())[0]);

let cleanup: T | null = null;
const logged: string[] = [];

beforeEach(() => {
  cleanup = null;
  logged.length = 0;
  vi.stubEnv("MYSLABS_ENVIRONMENT", "production");
  vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "");
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  vi.setSystemTime(NOW + 60_000);
  for (const level of ["log", "warn", "error", "info"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
});
afterEach(async () => {
  if (cleanup) await cancelScheduled(cleanup);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const own = (s: S): S => {
  cleanup = s.t;
  return s;
};

describe("POST /webhooks/myslabs/<token>", () => {
  test("a bad token shape is a 404 before any database read; a good shape with no owner reads once and is also a 404", async () => {
    const s = own(await setup());
    const read = vi.spyOn(webhook.ownerOfToken as unknown as { _handler: (...a: unknown[]) => unknown }, "_handler");
    for (const bad of ["", "short", `${TOKEN}X`, TOKEN.slice(1), "not/a/token", `${TOKEN.slice(1)}!`]) {
      const r = await post(s.t, bad, envelope("PAYMENT_COMPLETE"));
      expect(r.status).toBe(404);
    }
    expect(read).toHaveBeenCalledTimes(0);

    // Control: the check works when the shape is right.
    const unknown = await post(s.t, "B".repeat(43), envelope("PAYMENT_COMPLETE"));
    expect(unknown.status).toBe(404);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await scheduledChecks(s.t)).toEqual([]);
  });

  test("only /webhooks/myslabs/<token> is the URL: extra path segments are a 404 before any database read, even when the last one is the real token", async () => {
    const s = own(await setup());
    const read = vi.spyOn(webhook.ownerOfToken as unknown as { _handler: (...a: unknown[]) => unknown }, "_handler");
    for (const path of [
      `/webhooks/myslabs/extra/${TOKEN}`,
      `/webhooks/myslabs/${TOKEN}/extra`,
      `/webhooks/myslabs/${TOKEN}/`,
      `/webhooks/myslabs//${TOKEN}`,
      `/webhooks/myslabs/a/b/${TOKEN}`,
    ]) {
      const r = await s.t.fetch(path, { method: "POST", body: envelope("PAYMENT_COMPLETE") });
      expect(r.status, path).toBe(404);
    }
    expect(read).toHaveBeenCalledTimes(0);
    expect(await scheduledChecks(s.t)).toEqual([]);
    // Control: the exact URL reads the owner once and schedules the check.
    expect((await post(s.t, TOKEN, envelope("PAYMENT_COMPLETE"))).status).toBe(200);
    expect(read).toHaveBeenCalledTimes(1);
  });

  test("a declared oversize body is refused (413) before the owner is looked up, whoever the token names", async () => {
    const s = own(await setup());
    const read = vi.spyOn(webhook.ownerOfToken as unknown as { _handler: (...a: unknown[]) => unknown }, "_handler");
    const tooBig = { "content-length": String(MYSLABS_WEBHOOK_MAX_BODY_BYTES + 1) };
    expect((await post(s.t, TOKEN, envelope("PAYMENT_COMPLETE"), tooBig)).status).toBe(413);
    expect((await post(s.t, "B".repeat(43), envelope("PAYMENT_COMPLETE"), tooBig)).status).toBe(413);
    expect(read).toHaveBeenCalledTimes(0);
    // A bad path shape is still a 404 first.
    expect((await post(s.t, "short", envelope("PAYMENT_COMPLETE"), tooBig)).status).toBe(404);
  });

  test("an oversize body is a 413: by its declared length, and by its real length", async () => {
    const s = own(await setup());
    const declared = await post(s.t, TOKEN, envelope("PAYMENT_COMPLETE"), { "content-length": String(MYSLABS_WEBHOOK_MAX_BODY_BYTES + 1) });
    expect(declared.status).toBe(413);
    const big = JSON.stringify({ event_type: "PAYMENT_COMPLETE", slab: { id: 5001 }, pad: "x".repeat(MYSLABS_WEBHOOK_MAX_BODY_BYTES) });
    const real = await post(s.t, TOKEN, big);
    expect(real.status).toBe(413);
    expect(await scheduledChecks(s.t)).toEqual([]);
  });

  test("a known slab: 200, one re-read scheduled, the link stamped; the body is neither stored nor logged", async () => {
    const s = own(await setup());
    const r = await post(s.t, TOKEN, envelope("SOLD_PAYMENT_PENDING"));
    expect(r.status).toBe(200);
    const scheduled = await scheduledChecks(s.t);
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].args[0]).toEqual({ ownerId: OWNER, slabId: "5001" });
    expect((await link(s)).checkRequestedAt).toBe(Date.now() + MYSLABS_CHECK_DEBOUNCE_MS);

    // Nothing of the post is on a row, and nothing sensitive in a log line.
    const dump = JSON.stringify({
      links: await s.t.run(async (ctx) => await ctx.db.query("myslabsListingLinks").collect()),
      sales: await s.t.run(async (ctx) => await ctx.db.query("marketplaceSales").collect()),
      settings: [] as unknown[],
    });
    for (const secret of [BUYER, BUYER_EMAIL, "1 Main St"]) expect(dump).not.toContain(secret);
    expect(logged.length).toBeGreaterThan(0);
    for (const secret of [BUYER, BUYER_EMAIL, "1 Main St", TOKEN, "5001"]) {
      expect(logged.join("\n")).not.toContain(secret);
    }
  });

  test("a slab that is not one of this owner's NB links is ignored with a 200 and schedules nothing", async () => {
    const s = own(await setup());
    const r = await post(s.t, TOKEN, envelope("PAYMENT_COMPLETE", 99999));
    expect(r.status).toBe(200);
    expect(await scheduledChecks(s.t)).toEqual([]);
  });

  test("another owner's link for that slab id is not this owner's slab", async () => {
    const s = own(await setup());
    await s.t.run(async (ctx) => {
      const row = (await ctx.db.query("myslabsListingLinks").collect())[0];
      await ctx.db.patch(row._id, { ownerId: "someone_else" });
    });
    const r = await post(s.t, TOKEN, envelope("PAYMENT_COMPLETE"));
    expect(r.status).toBe(200);
    expect(await scheduledChecks(s.t)).toEqual([]);
  });

  test("an unreadable or unknown post is a 200 that does nothing: bad JSON, another event, no slab id, a bad slab id", async () => {
    const s = own(await setup());
    for (const body of [
      "not json",
      "[]",
      envelope("SLAB_VIEWED"),
      JSON.stringify({ event_type: "PAYMENT_COMPLETE" }),
      envelope("PAYMENT_COMPLETE", "5001; drop"),
      envelope("PAYMENT_COMPLETE", -1),
      envelope("PAYMENT_COMPLETE", null),
    ]) {
      const r = await post(s.t, TOKEN, body);
      expect(r.status).toBe(200);
    }
    expect(await scheduledChecks(s.t)).toEqual([]);
    // Control: a good one on the same setup schedules.
    await post(s.t, TOKEN, envelope("PAYMENT_COMPLETE"));
    expect(await scheduledChecks(s.t)).toHaveLength(1);
  });

  test("posts for one link are debounced: the second inside the window schedules nothing, one after it does", async () => {
    const s = own(await setup());
    await post(s.t, TOKEN, envelope("SOLD_PAYMENT_PENDING"));
    await post(s.t, TOKEN, envelope("PAYMENT_COMPLETE"));
    expect(await scheduledChecks(s.t)).toHaveLength(1);
    vi.setSystemTime(Date.now() + MYSLABS_CHECK_DEBOUNCE_MS + 1);
    await post(s.t, TOKEN, envelope("PAYMENT_COMPLETE"));
    expect(await scheduledChecks(s.t)).toHaveLength(2);
  });

  test("a numeric or a string slab id both name the slab", async () => {
    const s = own(await setup());
    await post(s.t, TOKEN, envelope("PAYMENT_COMPLETE", "5001"));
    expect(await scheduledChecks(s.t)).toHaveLength(1);
  });

  test("the scheduled check re-reads the slab and applies a paid sale once (the post itself decides nothing)", async () => {
    const s = own(await setup());
    const paidAt = Date.now() + 1000;
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname.replace(/^\/api\/v2/, "");
      if (path !== "/slabs/5001") return new Response(JSON.stringify({ detail: "x" }), { status: 404 });
      return new Response(
        JSON.stringify({
          id: 5001,
          title: "2021 Topps #1",
          external_id: s.sku,
          for_sale: false,
          sold: true,
          sold_date: new Date(paidAt).toISOString(),
          price: 25,
          shipping_cost: 0,
          payment: { buyer: BUYER, buyer_email: BUYER_EMAIL },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    // The post only names the slab; MySlabs' own answer to the re-read is what is applied, twice read, once applied.
    const forged = await post(s.t, TOKEN, envelope("PAYMENT_COMPLETE"));
    expect(forged.status).toBe(200);
    const [scheduled] = await scheduledChecks(s.t);
    const args = scheduled.args[0] as { ownerId: string; slabId: string };
    await s.t.action(internal.myslabsWebhook.checkSlab, args);
    await s.t.action(internal.myslabsWebhook.checkSlab, args);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const qty = await s.t.run(async (ctx) => (await ctx.db.query("collectionCopies").collect()).reduce((n, c) => n + c.quantity, 0));
    expect(qty).toBe(0);
    const sales = await s.t.run(async (ctx) => await ctx.db.query("marketplaceSales").collect());
    expect(sales).toHaveLength(1);
    expect(JSON.stringify(sales)).not.toContain(BUYER);
    expect(sales[0].items[0].applied).toBe(true);
  });
});

describe("other methods on /webhooks/myslabs/<token> (NEO-1150)", () => {
  test.each(["GET", "PUT", "PATCH", "DELETE", "OPTIONS"])("%s answers 405 with no body", async (method) => {
    const t = convexTest(schema, modules);
    const response = await t.fetch(`/webhooks/myslabs/${TOKEN}`, { method });
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
    expect(await response.text()).toBe("");
  });
});
