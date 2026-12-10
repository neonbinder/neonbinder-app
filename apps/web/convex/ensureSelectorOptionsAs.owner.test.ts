/**
 * NEO-780 — `ensureSelectorOptionsAs`: Set Builder's Sync Sets (year level)
 * run with NO signed-in user, as a named owner, BSC side only — the nightly
 * new-set check's entry.
 *
 * Whole-stack (convex-test, the browser service and BSC stubbed at `fetch`):
 *   - the run stores through the internal twins and never reads `ctx.auth`
 *     (a public `requireAdmin` on any hop would turn the run into "error"),
 *   - the owner's BSC sign-in is the credential read (the token URL carries
 *     the owner's id),
 *   - SportLots is never contacted (an owner run is BSC only whether or not
 *     `bscOnly` is passed), and the signed-in admin's run, beside it, still asks
 *     both marketplaces (the control that makes that claim mean something),
 *   - the status row the run leaves behind says nothing about SportLots,
 *   - the public `ensureSelectorOptions` still refuses everyone but an admin.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { __resetContractCache } from "./credentials";
import { api, internal } from "./_generated/api";
import { PAUSED_PLATFORMS_ENV } from "./lib/marketplacePause";
import type { Id } from "./_generated/dataModel";

vi.mock("posthog-node", () => {
  class FakePostHog {
    capture() {
      /* no-op */
    }
    async shutdown() {
      /* no-op */
    }
  }
  return { PostHog: FakePostHog };
});

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const OWNER = "user_neo780_nightly_owner";

type FetchStub = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

let fetched: string[] = [];

function stubFetch(handler: FetchStub) {
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    if (href.endsWith("/health")) {
      return jsonResponse({ status: "ok", environment: "test", contractVersion: 1 });
    }
    fetched.push(href);
    return handler(url, init);
  }) as FetchStub);
}

function isTokenUrl(href: string, site: "buysportscards" | "sportlots") {
  return href.includes("/credentials/") && href.includes(site) && href.endsWith("/token");
}

function slSetListHtml(sets: Array<[string, string]>): string {
  return sets
    .map(
      ([id, label], i) =>
        `<input type="radio" Name="selset" Value="${id}"></td> <td>${i + 1}  ${label}</td>`,
    )
    .join("");
}

function bscSetListJson(sets: Array<[string, string]>) {
  return {
    aggregations: {
      setName: sets.map(([slug, label]) => ({ label, slug, count: 400, active: true })),
    },
  };
}

/** BSC and (when asked) SportLots, both answering. */
function stubBothSides() {
  stubFetch(async (url) => {
    const href = String(url);
    if (isTokenUrl(href, "sportlots")) {
      return jsonResponse({ token: "SLSESSION=stub", expiresAt: Date.now() + 86_400_000 });
    }
    if (href.includes("dealsets.tpl")) {
      return new Response(slSetListHtml([["501", "Topps Series 1"]]), {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }
    if (isTokenUrl(href, "buysportscards")) {
      return jsonResponse({ token: "bsc-stub" });
    }
    if (href.includes("api-prod.buysportscards.com")) {
      return jsonResponse(bscSetListJson([["topps-series-1", "Topps Series 1"]]));
    }
    throw new Error(`unexpected fetch: ${href}`);
  });
}

const sportlotsContacted = () =>
  fetched.some((u) => u.includes("sportlots") || u.includes("dealsets.tpl"));

beforeEach(() => {
  fetched = [];
  process.env.POSTHOG_API_KEY = "test-posthog-key";
  process.env.NEONBINDER_BROWSER_URL = "http://localhost:9999";
  __resetContractCache();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.POSTHOG_API_KEY;
  delete process.env.NEONBINDER_BROWSER_URL;
  delete process.env[PAUSED_PLATFORMS_ENV];
});

async function seedYearWithBrand(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    const sportId = await ctx.db.insert("selectorOptions", {
      level: "sport",
      value: "Hockey",
      sportConfig: { skuCode: "HK", league: "NHL" },
      platformData: { bsc: { b0: "hockey" }, sportlots: { s0: "HK" } },
      platformSlotSeq: { bsc: 1, sportlots: 1 },
      children: [],
      lastUpdated: Date.now(),
    });
    const yearId = await ctx.db.insert("selectorOptions", {
      level: "year",
      value: "1997",
      platformData: { bsc: { b0: "1997" }, sportlots: { s0: "1997" } },
      platformSlotSeq: { bsc: 1, sportlots: 1 },
      parentId: sportId,
      children: [],
      lastUpdated: Date.now(),
    });
    const toppsId = await ctx.db.insert("selectorOptions", {
      level: "manufacturer",
      value: "Topps",
      platformData: { sportlots: { s0: "1" } },
      platformSlotSeq: { sportlots: 1 },
      parentId: yearId,
      children: [],
      metadata: { setNamePrefix: "Topps" },
      lastUpdated: Date.now(),
    });
    await ctx.db.patch(sportId, { children: [yearId] });
    await ctx.db.patch(yearId, { children: [toppsId] });
    return { sportId, yearId, toppsId };
  });
}

async function setsUnder(t: ReturnType<typeof convexTest>, parentId: Id<"selectorOptions">) {
  return t.run(async (ctx) =>
    ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", "setName").eq("parentId", parentId))
      .collect(),
  );
}

describe("ensureSelectorOptionsAs(setName, bscOnly) — no signed-in user", () => {
  test("files the year's BSC sets, as the owner, and never contacts SportLots", async () => {
    const t = convexTest(schema, modules);
    const { yearId, toppsId } = await seedYearWithBrand(t);
    stubBothSides();

    // `t.action` with no `withIdentity`: ctx.auth is empty for every hop.
    const result = await t.action(internal.selectorOptions.ensureSelectorOptionsAs, {
      ownerId: OWNER,
      level: "setName",
      parentId: yearId,
      force: true,
      bscOnly: true,
    });

    expect(result.ran).toBe(true);
    expect(result.reason).toBe("synced");
    const sets = await setsUnder(t, toppsId);
    expect(sets.map((s) => s.value)).toEqual(["Topps Series 1"]);
    expect(sets[0].platformData.bsc).toBeDefined();
    expect(sportlotsContacted()).toBe(false);
    // The credential read was the OWNER's.
    const bscTokenReads = fetched.filter((u) => isTokenUrl(u, "buysportscards"));
    expect(bscTokenReads.length).toBeGreaterThan(0);
    for (const u of bscTokenReads) expect(u).toContain(OWNER);
  });

  test("the status row the run leaves says nothing about SportLots", async () => {
    const t = convexTest(schema, modules);
    const { yearId } = await seedYearWithBrand(t);
    stubBothSides();

    await t.action(internal.selectorOptions.ensureSelectorOptionsAs, {
      ownerId: OWNER,
      level: "setName",
      parentId: yearId,
      force: true,
      bscOnly: true,
    });

    const row = await t.run(async (ctx) =>
      ctx.db
        .query("selectorSyncStatus")
        .collect(),
    );
    for (const status of row) expect(status.message ?? "").not.toMatch(/sportlots|paused|skipped/i);
  });

  test("an owner run never asks SportLots, bscOnly or not (its adapter actions need a signed-in admin)", async () => {
    const t = convexTest(schema, modules);
    const { yearId } = await seedYearWithBrand(t);
    stubBothSides();

    const result = await t.action(internal.selectorOptions.ensureSelectorOptionsAs, {
      ownerId: OWNER,
      level: "setName",
      parentId: yearId,
      force: true,
    });
    expect(result.reason).toBe("synced");
    expect(sportlotsContacted()).toBe(false);
  });

  test("a top-level (no parent) aggregator level runs the owner path end to end", async () => {
    const t = convexTest(schema, modules);
    stubFetch(async (url) => {
      const href = String(url);
      if (isTokenUrl(href, "buysportscards")) return jsonResponse({ token: "bsc-stub" });
      if (href.includes("api-prod.buysportscards.com")) {
        return jsonResponse({
          aggregations: { sport: [{ label: "Baseball", slug: "baseball", count: 3, active: true }] },
        });
      }
      throw new Error(`unexpected fetch: ${href}`);
    });

    const result = await t.action(internal.selectorOptions.ensureSelectorOptionsAs, {
      ownerId: OWNER,
      level: "sport",
      force: true,
      bscOnly: true,
    });
    expect(result.reason).toBe("synced");
    expect(sportlotsContacted()).toBe(false);
    const sports = await t.run(async (ctx) =>
      ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) => q.eq("level", "sport").eq("parentId", undefined))
        .collect(),
    );
    expect(sports.map((s) => s.value)).toEqual(["Baseball"]);
  });
});

describe("ensureSelectorOptionsAs(variantType, bscOnly) — no signed-in user", () => {
  test("fetches a BSC-linked set's variant types with the full scope, as the owner, and files them under the set", async () => {
    const t = convexTest(schema, modules);
    const { toppsId } = await seedYearWithBrand(t);
    const setId = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Topps Series 1",
        platformData: { bsc: { b0: "topps-series-1" } },
        platformSlotSeq: { bsc: 1 },
        parentId: toppsId,
        children: [],
        lastUpdated: Date.now(),
      }),
    );
    const bscBodies: Array<{ filters: Record<string, string[]> }> = [];
    stubFetch(async (url, init) => {
      const href = String(url);
      if (isTokenUrl(href, "buysportscards")) return jsonResponse({ token: "bsc-stub" });
      if (href.includes("api-prod.buysportscards.com")) {
        bscBodies.push(JSON.parse(String(init?.body)));
        return jsonResponse({
          aggregations: {
            variant: [{ label: "Base", slug: "base", count: 400, active: true }],
          },
        });
      }
      throw new Error(`unexpected fetch: ${href}`);
    });

    const result = await t.action(internal.selectorOptions.ensureSelectorOptionsAs, {
      ownerId: OWNER,
      level: "variantType",
      parentId: setId,
      force: true,
      bscOnly: true,
    });

    expect(result.ran).toBe(true);
    expect(result.reason).toBe("synced");
    // The BSC request carried the whole chain's ids, read from the slots.
    expect(bscBodies.length).toBeGreaterThan(0);
    for (const body of bscBodies) {
      expect(body.filters).toMatchObject({
        sport: ["hockey"],
        year: ["1997"],
        setName: ["topps-series-1"],
      });
    }
    // The credential read was the OWNER's, and SportLots was never asked.
    const bscTokenReads = fetched.filter((u) => isTokenUrl(u, "buysportscards"));
    expect(bscTokenReads.length).toBeGreaterThan(0);
    for (const u of bscTokenReads) expect(u).toContain(OWNER);
    expect(sportlotsContacted()).toBe(false);
    // The variant types are stored under the set.
    const types = await t.run(async (ctx) =>
      ctx.db
        .query("selectorOptions")
        .withIndex("by_level_and_parent", (q) =>
          q.eq("level", "variantType").eq("parentId", setId),
        )
        .collect(),
    );
    expect(types.map((r) => r.value)).toEqual(["Base"]);
    expect(types[0].platformData.bsc).toBeDefined();
  });
});

describe("the public ensureSelectorOptions is unchanged", () => {
  const ADMIN = {
    subject: "admin_neo780_public",
    issuer: "https://clerk.example.com",
    tokenIdentifier: "clerk|admin_neo780_public",
    name: "Admin",
    role: "admin",
  };

  test("refuses no identity and a non-admin, before any read or fetch", async () => {
    const t = convexTest(schema, modules);
    const { yearId } = await seedYearWithBrand(t);
    stubBothSides();
    const args = { level: "setName" as const, parentId: yearId, force: true };
    await expect(t.action(api.selectorOptions.ensureSelectorOptions, args)).rejects.toThrow(
      /Not authenticated/,
    );
    await expect(
      t.withIdentity({ ...ADMIN, role: "user" }).action(api.selectorOptions.ensureSelectorOptions, args),
    ).rejects.toThrow(/Admin access required/);
    expect(fetched).toEqual([]);
  });

  test("an admin's run still asks both marketplaces and files the BSC sets", async () => {
    const t = convexTest(schema, modules);
    const { yearId, toppsId } = await seedYearWithBrand(t);
    stubBothSides();
    const result = await t
      .withIdentity(ADMIN)
      .action(api.selectorOptions.ensureSelectorOptions, { level: "setName", parentId: yearId, force: true });
    expect(result.reason).toBe("synced");
    expect((await setsUnder(t, toppsId)).map((s) => s.value)).toEqual(["Topps Series 1"]);
    expect(fetched.some((u) => u.includes("dealsets.tpl"))).toBe(true);
    // Their own credential, not a named owner's.
    for (const u of fetched.filter((x) => isTokenUrl(x, "buysportscards"))) {
      expect(u).toContain(ADMIN.subject);
    }
  });

  test("the waitKey check still follows the admin gate", async () => {
    const t = convexTest(schema, modules);
    const { yearId } = await seedYearWithBrand(t);
    stubBothSides();
    await expect(
      t.withIdentity(ADMIN).action(api.selectorOptions.ensureSelectorOptions, {
        level: "setName",
        parentId: yearId,
        force: true,
        waitKey: "bad key!",
      }),
    ).rejects.toThrow(/waitKey must be/);
    expect(fetched).toEqual([]);
  });
});
