/**
 * NEO-681 — adversarial pass on "fetch from BSC exactly once": two fake users
 * sharing one key, an options list against a checklist of the same filters,
 * fan-out combos in any order, two fetches of one key at the same moment, and a
 * request that failed part way through a fan-out. Through the REAL adapter with
 * `fetch` stubbed; nothing leaves the process.
 *
 * Jason: "We need to ensure as we build this wizard we fetch from BSC exactly
 * once."
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { resetBscInflightForTests } from "./lib/bscCallTelemetry";
import { fakeBscNamespaceFor } from "./testing";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo681_once",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo681_once",
  name: "Admin",
  role: "admin",
};
const SENTINEL = 1_700_000_000_000;

vi.mock("./lib/bscFakeIdToken", () => ({
  nodeBscIdToken: async () => "stub-id-token",
  idTokenExpiresAt: (_token: string, fallback: number) => fallback,
}));

/** Credentials are not under test: hand the adapter a token. */
vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  const getSiteToken = internalAction({
    args: { site: v.string() },
    returns: v.any(),
    handler: async () => ({ token: "test-bsc-token" }),
  });
  return {
    ...actual,
    getSiteToken,
    siteTokenForCurrentUser: (ctx: unknown, site: string) =>
      (
        getSiteToken as unknown as {
          _handler: (c: unknown, a: { site: string }) => unknown;
        }
      )._handler(ctx, { site }),
    authenticateBsc: internalAction({
      args: { userId: v.optional(v.string()), tokenRefused: v.optional(v.boolean()) },
      returns: v.any(),
      handler: async () => ({ success: true }),
    }),
  };
});
await import("./credentials");

type T = ReturnType<typeof convexTest>;
type Filters = Record<string, string[]>;

/** The network, as the adapter sees it. */
const wire = {
  checklist: [] as Filters[],
  filters: [] as Filters[],
  /** Status the next checklist requests answer (each consumed in order). */
  checklistStatus: [] as number[],
};

beforeEach(() => {
  wire.checklist = [];
  wire.filters = [];
  wire.checklistStatus = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const text = String(url);
    const body = JSON.parse(String(init?.body ?? "{}")) as { filters?: Filters };
    const ok = (payload: unknown) =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    if (text.includes("/search/bulk-upload/results")) {
      wire.checklist.push(body.filters ?? {});
      const status = wire.checklistStatus.shift();
      if (status && status !== 200) return new Response("boom", { status });
      const slug = body.filters?.variantName?.[0] ?? body.filters?.setName?.[0] ?? "none";
      return ok(
        [1, 2, 3].map((n) => ({
          id: `${slug}-${n}`,
          cardNo: String(n),
          players: `Player ${n}`,
          setName: "bowman",
          playerAttribute: n === 3 ? "RC" : "",
        })),
      );
    }
    if (text.includes("/search/bulk-upload/filters")) {
      wire.filters.push(body.filters ?? {});
      return ok({
        aggregations: {
          variantName: [
            { label: "Anime", slug: "anime", count: 4 },
            { label: "Chrome", slug: "chrome", count: 2 },
            { label: "Empty", slug: "empty", count: 0 },
          ],
        },
      });
    }
    return ok([]);
  }) as unknown as typeof fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SCOPE: Filters = {
  sport: ["baseball"],
  year: ["2024"],
  setName: ["bowman"],
  variant: ["insert"],
};

async function seedSetWithRun(t: T, withRun = true) {
  return t.run(async (ctx) => {
    const set = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "Bowman",
      platformData: { bsc: { b0: "bowman" } },
      children: [],
      lastUpdated: SENTINEL,
    });
    if (withRun) {
      await ctx.db.insert("setUpRuns", {
        setId: set,
        startedByUserId: ADMIN.subject,
        startedAt: Date.now(),
        lastActivityAt: Date.now(),
      });
    }
    return set;
  });
}

const fetchChecklist = (
  t: T,
  facetFilters: Filters,
  cacheSetId?: Id<"selectorOptions">,
) =>
  t.withIdentity(ADMIN).action(api.adapters.buysportscards.fetchBscChecklist, {
    parentFilters: {},
    facetFilters,
    sourceFacet: "variantName",
    ...(cacheSetId ? { cacheSetId } : {}),
  });

const cacheHeaders = (t: T) =>
  t.run(async (ctx) => ctx.db.query("marketplaceFetchCache").collect());


const CLOUD_URL = "https://happy-otter-123.convex.cloud";
const ALICE = { ...ADMIN, subject: "user_alice_once" };
const BOB = { ...ADMIN, subject: "user_bob_once" };

function armFake() {
  resetBscInflightForTests();
  vi.stubEnv("NEONBINDER_BSC_API_BASE", "https://neonbinder-fake-bsc-0000-uc.a.run.app");
  vi.stubEnv("NEONBINDER_FAKE_BSC_KEY", "caller-key");
  vi.stubEnv("TESTING_RESET_SECRET", "armed");
  vi.stubEnv("CONVEX_CLOUD_URL", CLOUD_URL);
}

const asUser = (t: T, who: typeof ADMIN, facetFilters: Filters, cacheSetId?: Id<"selectorOptions">) =>
  t.withIdentity(who).action(api.adapters.buysportscards.fetchBscChecklist, {
    parentFilters: {},
    facetFilters,
    sourceFacet: "variantName",
    ...(cacheSetId ? { cacheSetId } : {}),
  });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("two fake users, one request", () => {
  test("each user's answer is kept under their own domain: the same filters are asked once per user, never replayed across", async () => {
    armFake();
    expect(fakeBscNamespaceFor(ALICE.subject, CLOUD_URL)).not.toBe(
      fakeBscNamespaceFor(BOB.subject, CLOUD_URL),
    );
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const filters = { ...SCOPE, variantName: ["anime"] };

    await asUser(t, ALICE, filters, set);
    await asUser(t, BOB, filters, set);
    expect(wire.checklist).toHaveLength(2);

    // Each is then served from their own entry.
    await asUser(t, ALICE, filters, set);
    await asUser(t, BOB, filters, set);
    expect(wire.checklist).toHaveLength(2);
    const headers = await cacheHeaders(t);
    expect(headers).toHaveLength(2);
    expect(new Set(headers.map((h) => h.domain)).size).toBe(2);
    expect(headers.every((h) => h.status === "ok")).toBe(true);
  });

  test("the real-mode domain is the deployment's: two users share one entry", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const filters = { ...SCOPE, variantName: ["anime"] };
    await asUser(t, ALICE, filters, set);
    await asUser(t, BOB, filters, set);
    expect(wire.checklist).toHaveLength(1);
    expect(await cacheHeaders(t)).toMatchObject([{ domain: "deployment" }]);
  });
});

describe("options against checklist", () => {
  test("a list asked with the same filters as a checklist is its own request, each asked once", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const filters = { ...SCOPE, variantName: ["anime"] };

    await asUser(t, ADMIN, filters, set);
    const ask = () =>
      t.withIdentity(ADMIN).action(api.adapters.buysportscards.fetchBscSelectorOptions, {
        level: "insert",
        parentFilters: {},
        platformFilters: SCOPE,
        cacheSetId: set,
      });
    await ask();
    await ask();
    await asUser(t, ADMIN, filters, set);
    expect(wire.checklist).toHaveLength(1);
    expect(wire.filters).toHaveLength(1);
    expect((await cacheHeaders(t)).map((h) => h.kind).sort()).toEqual(["checklist", "options"]);
  });
});

describe("NEO-239 stays ahead of the options cache", () => {
  test("a kept list is not replayed to a call that names a level it sent no id for", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const ask = (parentFilters: { sport?: string; year?: string }) =>
      t.withIdentity(ADMIN).action(api.adapters.buysportscards.fetchBscSelectorOptions, {
        level: "insert",
        parentFilters,
        platformFilters: { sport: ["baseball"] },
        cacheSetId: set,
      });

    const kept = await ask({ sport: "Baseball" });
    expect(kept.success).toBe(true);
    expect(wire.filters).toHaveLength(1);
    expect(await cacheHeaders(t)).toMatchObject([{ kind: "options", status: "ok" }]);

    // Same level, same ids, so the same cache key: but this call names a year
    // it sent no id for, which the live path refuses as unscoped.
    const refused = await ask({ sport: "Baseball", year: "2024" });

    expect(refused).toEqual({
      success: false,
      options: [],
      message:
        "BuySportsCards was not queried: this path has no BuySportsCards ids to " +
        "scope the request with.",
    });
    expect(wire.filters).toHaveLength(1);
    expect(await cacheHeaders(t)).toHaveLength(1);
  });
});

describe("a fan-out that fails part way", () => {
  test("the combo that answered is kept: Retry asks only the one that failed", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const filters = { ...SCOPE, setName: ["series-1", "series-2"] };
    // NEO-936: the second combo answers 500 to its send and to its retry.
    wire.checklistStatus = [200, 500, 500];

    const failed = await asUser(t, ADMIN, filters, set);
    expect(failed.success).toBe(false);
    expect(wire.checklist).toHaveLength(3);
    expect((await cacheHeaders(t)).map((h) => h.status).sort()).toEqual(["failed", "ok"]);

    const retried = await asUser(t, ADMIN, filters, set);
    expect(retried.success).toBe(true);
    expect(wire.checklist).toHaveLength(4);
    expect(wire.checklist[3].setName).toEqual(["series-2"]);
    expect((await cacheHeaders(t)).map((h) => h.status)).toEqual(["ok", "ok"]);
  });
});

describe("a request kept as an empty answer", () => {
  test("an answer of no rows is a kept answer: it is not asked for again", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("/search/bulk-upload/results")) {
        wire.checklist.push(JSON.parse(String(init?.body ?? "{}")).filters ?? {});
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch);
    const filters = { ...SCOPE, variantName: ["nothing"] };
    await asUser(t, ADMIN, filters, set);
    await asUser(t, ADMIN, filters, set);
    expect(wire.checklist).toHaveLength(1);
  });
});

describe("two asks of one key at the same moment", () => {
  // The queue runs a parallel's source probe and a checklist job side by side
  // (throttle of two), so two asks of one key can overlap: the second waits for
  // the first attempt (`acquireCacheAnswer`) and replays its answer.
  test("send ONE network request", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const filters = { ...SCOPE, variantName: ["anime"] };
    const [a, b] = await Promise.all([
      asUser(t, ADMIN, filters, set),
      asUser(t, ADMIN, filters, set),
    ]);
    expect(a.success && b.success).toBe(true);
    expect(wire.checklist).toHaveLength(1);
  });

  test("whatever the count, both get the same cards and the kept answer is the first attempt's", async () => {
    const t = convexTest(schema, modules);
    const set = await seedSetWithRun(t);
    const filters = { ...SCOPE, variantName: ["anime"] };
    const [a, b] = await Promise.all([
      asUser(t, ADMIN, filters, set),
      asUser(t, ADMIN, filters, set),
    ]);
    expect(a.cards).toEqual(b.cards);
    expect(await cacheHeaders(t)).toMatchObject([{ status: "ok", generation: 1 }]);
    const again = await asUser(t, ADMIN, filters, set);
    expect(again.cards).toEqual(a.cards);
    expect(wire.checklist.length).toBeLessThanOrEqual(2);
  });
});
