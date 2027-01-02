/**
 * NEO-681 — the Set Up Fetch step's server half (`convex/setUpFetch.ts`) and
 * the Base check from the cache (`baseMatchProbe.baseSignatureFromCache`),
 * through the REAL adapters with `fetch` stubbed.
 *
 * Jason: "fetch from BSC exactly once", and "I should be able to check against
 * base by using the cache for its cards and the built card in NB to compare for
 * Base."
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { insertTestCard } from "../lib/testing/card-row";
import * as cacheModule from "./marketplaceFetchCache";
import * as reconciliationModule from "./setReconciliation";
import * as sportlotsModule from "./adapters/sportlots";
import * as selectorOptionsModule from "./selectorOptions";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo681_fetch",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo681_fetch",
  name: "Admin",
  role: "admin",
};
const MEMBER = {
  subject: "member_neo681_fetch",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|member_neo681_fetch",
  name: "Member",
};
const SENTINEL = 1_700_000_000_000;

const st = vi.hoisted(() => ({
  token: "test-bsc-token" as string | null,
  /** When set, the NEO-718 add step refuses with this message (its store failing). */
  addStepFails: null as string | null,
}));

/** Only the add step's own failure is faked; every other export, and the step itself when unarmed, is real. */
vi.mock("./selectorOptions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./selectorOptions")>();
  return {
    ...actual,
    addChecklistVariantTypes: (...args: Parameters<typeof actual.addChecklistVariantTypes>) => {
      if (st.addStepFails !== null) return Promise.reject(new Error(st.addStepFails));
      return actual.addChecklistVariantTypes(...args);
    },
  };
});

/** Credentials are not under test: hand the adapter a token (or none). */
vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  const getSiteToken = internalAction({
    args: { site: v.string() },
    returns: v.any(),
    handler: async () => (st.token ? { token: st.token } : null),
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
type SetId = Id<"selectorOptions">;

/** The network, as the adapter sees it. */
const wire = {
  checklist: [] as Filters[],
  options: [] as Filters[],
  /** Status each next checklist request answers (consumed in order). */
  checklistStatus: [] as number[],
  /** How many insert/parallel options the lists call answers (Anime and Chrome first). */
  optionCount: 2,
  /** What BSC's `variant` list answers (the variant-type sync's call), as slug/label pairs. */
  variants: [] as Array<{ label: string; slug: string }>,
  /** When set, the variant-type sync's call (a request with no `variant` filter) answers this status. */
  variantStatus: null as number | null,
  /** The variant-type sync's call times out instead of answering. */
  variantTimesOut: false,
  /** The lists BSC answers under one `variant` slug, instead of Anime and Chrome. */
  listsByVariant: {} as Record<string, Array<{ label: string; slug: string }>>,
  /** The lists call under this `variant` slug answers 500. */
  failVariant: null as string | null,
};

const BASE_CARDS = [
  { id: "b1", cardNo: "1", players: "Ada Base", setName: "bowman", playerAttribute: "" },
  { id: "b2", cardNo: "2", players: "Bo Base", setName: "bowman", playerAttribute: "" },
  { id: "b3", cardNo: "3", players: "Cy Base", setName: "bowman", playerAttribute: "" },
];

beforeEach(() => {
  wire.checklist = [];
  wire.options = [];
  wire.checklistStatus = [];
  wire.optionCount = 2;
  wire.variants = [];
  wire.variantStatus = null;
  wire.variantTimesOut = false;
  wire.listsByVariant = {};
  wire.failVariant = null;
  st.token = "test-bsc-token";
  st.addStepFails = null;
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
      const variant = body.filters?.variant?.[0];
      if (variant === "base") return ok(BASE_CARDS);
      const slug = body.filters?.variantName?.[0] ?? "none";
      return ok(
        [1, 2].map((n) => ({
          id: `${slug}-${n}`,
          cardNo: String(n),
          players: `Player ${n}`,
          setName: "bowman",
          playerAttribute: "",
        })),
      );
    }
    if (text.includes("/search/bulk-upload/filters")) {
      wire.options.push(body.filters ?? {});
      if (wire.variantTimesOut && body.filters?.variant === undefined) {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }
      if (wire.variantStatus !== null && body.filters?.variant === undefined) {
        return new Response("boom", { status: wire.variantStatus });
      }
      const under = body.filters?.variant?.[0] ?? "";
      if (under !== "" && under === wire.failVariant) return new Response("boom", { status: 500 });
      return ok({
        aggregations: {
          variant: wire.variants.map((variant) => ({ ...variant, count: 5 })),
          variantName: wire.listsByVariant[under]
            ? wire.listsByVariant[under].map((list) => ({ ...list, count: 3 }))
            : wire.optionCount === 2
              ? [
                  { label: "Anime", slug: "anime", count: 4 },
                  { label: "Chrome", slug: "chrome", count: 2 },
                ]
              : Array.from({ length: wire.optionCount }, (_, i) => ({
                  label: `Option ${i}`,
                  slug: `option-${i}`,
                  count: 3,
                })),
        },
      });
    }
    return ok([]);
  }) as unknown as typeof fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.NEONBINDER_PAUSED_PLATFORMS;
});

async function insertRow(
  t: T,
  fields: Record<string, unknown> & { level: string; value: string },
): Promise<SetId> {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("selectorOptions", {
      platformData: {},
      children: [],
      lastUpdated: SENTINEL,
      ...fields,
    } as never);
    const parentId = fields.parentId as SetId | undefined;
    if (parentId) {
      const parent = await ctx.db.get(parentId);
      await ctx.db.patch(parentId, { children: [...(parent?.children ?? []), id] });
    }
    return id;
  });
}

/** sport > year > set, then Base / Insert / Parallel variant types as the variant-type sync writes them. */
async function seedSet(t: T, opts: { baseSlId?: string; subtreeCardCount?: number } = {}) {
  const sport = await insertRow(t, {
    level: "sport",
    value: "Baseball",
    platformData: { bsc: { b0: "baseball" } },
  });
  const year = await insertRow(t, {
    level: "year",
    value: "2024",
    parentId: sport,
    platformData: { bsc: { b0: "2024" } },
  });
  const set = await insertRow(t, {
    level: "setName",
    value: "Bowman",
    parentId: year,
    platformData: { bsc: { b0: "bowman" } },
    subtreeCardCount: opts.subtreeCardCount ?? 0,
  });
  const variantType = (value: string, bscId: string, extra: Record<string, unknown> = {}) =>
    insertRow(t, {
      level: "variantType",
      value,
      parentId: set,
      platformData: { bsc: { b0: bscId } },
      platformFacets: { bsc: { b0: "variant" } },
      ...extra,
    });
  return {
    set,
    base: await variantType(
      "Base",
      "base",
      opts.baseSlId ? { platformData: { bsc: { b0: "base" }, sportlots: { s0: opts.baseSlId } } } : {},
    ),
    insertType: await variantType("Insert", "insert"),
    parallelType: await variantType("Parallel", "parallel"),
  };
}

const asAdmin = (t: T) => t.withIdentity(ADMIN);
const fetchOptions = (t: T, setId: SetId) =>
  asAdmin(t).action(api.setUpFetch.fetchOptions, { setId });
const fetchLine = (t: T, setId: SetId, cacheId: Id<"marketplaceFetchCache">) =>
  asAdmin(t).action(api.setUpFetch.fetchLine, { setId, cacheId });
/** The Fetch ledger's lines: the checklist requests (the options lists are kept beside them, not shown). */
const status = async (t: T, setId: SetId) => {
  const all = await asAdmin(t).query(api.marketplaceFetchCache.statusForSet, { setId });
  return { ...all, lines: all.lines.filter((line) => line.kind === "checklist") };
};
const headers = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query("marketplaceFetchCache").collect()).filter((h) => h.kind === "checklist"),
  );

describe("fetchOptions", () => {
  test("declares a labelled waiting line for every option, and fetches no card list", async () => {
    const t = convexTest(schema, modules);
    const { set, insertType, parallelType } = await seedSet(t);

    await fetchOptions(t, set);

    const { lines } = await status(t, set);
    // Two options (Anime, Chrome) under each of the Insert and Parallel types.
    expect(lines).toHaveLength(4);
    for (const line of lines) {
      expect(line).toMatchObject({ side: "bsc", kind: "checklist", status: "waiting" });
      expect(line.label).toBeTruthy();
      expect(line.platformValue).toBeTruthy();
    }
    expect(lines.filter((l) => l.variantTypeId === insertType).map((l) => l.label).sort()).toEqual([
      "Anime",
      "Chrome",
    ]);
    expect(lines.filter((l) => l.variantTypeId === parallelType)).toHaveLength(2);
    // The variant types and each type's lists were asked for; no card list was.
    expect(wire.options.map((filters) => filters.variant)).toEqual([undefined, ["insert"], ["parallel"]]);
    expect(wire.checklist).toHaveLength(0);
  });

  test("declares the lines in batches of 100 (300 lines = 3 calls), in the order collected", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    wire.optionCount = 150; // x Insert and Parallel = 300 lines
    const batch = vi.spyOn(
      cacheModule.declareLines as unknown as { _handler: (...a: unknown[]) => unknown },
      "_handler",
    );
    const single = vi.spyOn(
      cacheModule.declareLine as unknown as { _handler: (...a: unknown[]) => unknown },
      "_handler",
    );

    await fetchOptions(t, set);

    expect(batch).toHaveBeenCalledTimes(3);
    expect(single).not.toHaveBeenCalled();
    const { lines } = await status(t, set);
    expect(lines).toHaveLength(300);
    // Insert's 150 first, then Parallel's: the order they were collected.
    const created = (await headers(t)).sort((a, b) => a._creationTime - b._creationTime);
    expect(created.slice(0, 150).every((h) => h.requestKey.includes("insert"))).toBe(true);
    expect(created.slice(150).every((h) => h.requestKey.includes("parallel"))).toBe(true);

    // A rerun (the wizard asks again) declares nothing new.
    await fetchOptions(t, set);
    expect(await headers(t)).toHaveLength(300);
  });

  test("starts the set's run, and a second call asks only the variant types again and adds no line", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    expect(await t.run(async (ctx) => ctx.db.query("setUpRuns").collect())).toHaveLength(0);

    await fetchOptions(t, set);
    const optionsAsked = wire.options.length;
    await fetchOptions(t, set);

    expect(await t.run(async (ctx) => ctx.db.query("setUpRuns").collect())).toHaveLength(1);
    // The lists are kept under the run: once per variant type. The variant types are not.
    expect(wire.options).toHaveLength(optionsAsked + 1);
    expect(wire.options[optionsAsked].variant).toBeUndefined();
    expect((await status(t, set)).lines).toHaveLength(4);
  });

  test("a set with cards and no run is refused, like Go", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t, { subtreeCardCount: 12 });

    await expect(fetchOptions(t, set)).rejects.toThrow(/nothing to set up/i);
    expect(wire.options).toHaveLength(0);
    expect(await headers(t)).toHaveLength(0);
  });

  test("the Base has a line only once it is mapped, labelled with its title", async () => {
    const t = convexTest(schema, modules);
    // SportLots is paused here so the lists never reach it; the Base counts as
    // mapped once it holds a SportLots id.
    process.env.NEONBINDER_PAUSED_PLATFORMS = "sportlots";
    const { set, base } = await seedSet(t);

    await fetchOptions(t, set);
    expect((await status(t, set)).lines.some((l) => l.variantTypeId === base)).toBe(false);

    await t.run(async (ctx) =>
      ctx.db.patch(base, { platformData: { bsc: { b0: "base" }, sportlots: { s0: "777" } } }),
    );
    await fetchOptions(t, set);

    const baseLines = (await status(t, set)).lines.filter((l) => l.variantTypeId === base);
    expect(baseLines).toHaveLength(1);
    expect(baseLines[0]).toMatchObject({ side: "bsc", label: "Base", status: "waiting" });
    expect(wire.checklist).toHaveLength(0);
  });

  test("a side that did not answer is reported, and the lines that did answer are kept", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    vi.stubGlobal("fetch", (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch);

    await expect(fetchOptions(t, set)).rejects.toThrow(/didn't answer/);
    expect((await status(t, set)).lines).toHaveLength(0);
  });

  test("refuses a signed-in member", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);

    await expect(
      t.withIdentity(MEMBER).action(api.setUpFetch.fetchOptions, { setId: set }),
    ).rejects.toThrow(/Admin access required/);
    await expect(t.action(api.setUpFetch.fetchOptions, { setId: set })).rejects.toThrow(
      /Not authenticated/,
    );
  });
});

/**
 * NEO-779 R-B1 — a Base that BSC never tagged `variant` gets it from production's own
 * variant-type sync, which Fetch runs on every call (NEO-1108); R-B2 — that sync leaves
 * the Base's `setName` slot (Map Base's set id) exactly as it is.
 */
describe("fetchOptions: the Base's BSC variant (NEO-779)", () => {
  /** The variant-type sync's own entry point (production's `fetchAggregatedOptions` at level variantType). */
  let aggregated: { mock: { calls: unknown[][] } };
  const variantSyncCalls = () =>
    aggregated.mock.calls.filter(
      (call) => (call[1] as { level?: string } | undefined)?.level === "variantType",
    );

  /** A Base as Map Base left it: the set id in a `setName` slot, no `variant` slot. */
  const mapBaseOnly = async (t: T, base: SetId) =>
    t.run(async (ctx) =>
      ctx.db.patch(base, {
        platformData: { bsc: { b0: "2024-bowman" } },
        platformFacets: { bsc: { b0: "setName" } },
        platformLabels: { bsc: { b0: "2024 Bowman" } },
        platformSlotSeq: { bsc: 1 },
      }),
    );
  const startLinkingRun = (t: T, set: SetId) =>
    t.run(async (ctx) =>
      ctx.db.insert("setUpRuns", {
        setId: set,
        startedByUserId: "admin_neo681_fetch",
        startedAt: SENTINEL,
        lastActivityAt: SENTINEL,
        linking: true,
      }),
    );
  const rowOf = (t: T, id: SetId) => t.run(async (ctx) => ctx.db.get(id));

  beforeEach(() => {
    wire.variants = [{ label: "Base", slug: "base" }];
    aggregated = vi.spyOn(
      selectorOptionsModule.fetchAggregatedOptions as unknown as { _handler: (...a: unknown[]) => unknown },
      "_handler",
    );
  });

  test("the Base gets its variant in its own slot and keeps its setName slot", async () => {
    const t = convexTest(schema, modules);
    const { set, base } = await seedSet(t);
    await mapBaseOnly(t, base);
    await startLinkingRun(t, set);
    // Insert and Parallel stay listed, so their links stay.
    wire.variants = [
      { label: "Base", slug: "base" },
      { label: "Insert", slug: "insert" },
      { label: "Parallel", slug: "parallel" },
    ];

    await fetchOptions(t, set);

    expect(variantSyncCalls()).toHaveLength(1);
    expect(variantSyncCalls()[0][1]).toMatchObject({
      level: "variantType",
      parentId: set,
      parentFilters: { sport: "Baseball", year: "2024", setName: "Bowman" },
    });
    const row = await rowOf(t, base);
    expect(row?.platformData.bsc).toEqual({ b0: "2024-bowman", b1: "base" });
    expect(row?.platformFacets?.bsc).toEqual({ b0: "setName", b1: "variant" });
    expect(row?.platformLabels?.bsc?.b0).toBe("2024 Bowman");
    expect(row?.primaryPlatformId?.bsc).toBe("b1");

    // A second call (Map Base's askAgain) asks again and leaves the Base as it is.
    await fetchOptions(t, set);
    expect(variantSyncCalls()).toHaveLength(2);
    expect((await rowOf(t, base))?.platformData.bsc).toEqual({ b0: "2024-bowman", b1: "base" });
  });

  test("runs on a brand-new run too", async () => {
    const t = convexTest(schema, modules);
    const { set, base } = await seedSet(t);
    await mapBaseOnly(t, base);
    wire.variants = [
      { label: "Base", slug: "base" },
      { label: "Insert", slug: "insert" },
      { label: "Parallel", slug: "parallel" },
    ];

    await fetchOptions(t, set);

    expect(variantSyncCalls()).toHaveLength(1);
    expect((await rowOf(t, base))?.platformData.bsc).toEqual({ b0: "2024-bowman", b1: "base" });
  });

  test("runs when every type is already linked, and changes no link", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedSet(t);
    await startLinkingRun(t, set);
    wire.variants = [
      { label: "Base", slug: "base" },
      { label: "Insert", slug: "insert" },
      { label: "Parallel", slug: "parallel" },
    ];
    const before = (await rowsUnder(t, "variantType", set)).map((row) => row.platformData);

    await fetchOptions(t, set);

    expect(variantSyncCalls()).toHaveLength(1);
    expect((await rowsUnder(t, "variantType", set)).map((row) => row.platformData)).toEqual(before);
  });

  test("does not run while BSC is paused", async () => {
    const t = convexTest(schema, modules);
    process.env.NEONBINDER_PAUSED_PLATFORMS = "buysportscards";
    const { set, base } = await seedSet(t);
    await mapBaseOnly(t, base);
    await startLinkingRun(t, set);

    await fetchOptions(t, set);

    expect(variantSyncCalls()).toHaveLength(0);
    expect((await rowOf(t, base))?.platformData.bsc).toEqual({ b0: "2024-bowman" });
  });

  test("a sync BSC did not answer leaves the step unanswered (try again), and the set link untouched", async () => {
    const t = convexTest(schema, modules);
    const { set, base } = await seedSet(t);
    await mapBaseOnly(t, base);
    await startLinkingRun(t, set);
    wire.variantStatus = 500;

    await expect(fetchOptions(t, set)).rejects.toThrow(/didn't answer/);

    expect((await rowOf(t, base))?.platformData.bsc).toEqual({ b0: "2024-bowman" });
    expect((await rowOf(t, base))?.platformFacets?.bsc).toEqual({ b0: "setName" });
  });

  test("a link the sync detaches leaves the Variant Types column's notice (the operator is told)", async () => {
    const t = convexTest(schema, modules);
    const { set, base } = await seedSet(t);
    await mapBaseOnly(t, base);
    await startLinkingRun(t, set);
    // A type linked to a BSC variant the fetched list no longer returns.
    const promo = await insertRow(t, {
      level: "variantType",
      value: "Promo",
      parentId: set,
      platformData: { bsc: { b0: "promo" } },
      platformFacets: { bsc: { b0: "variant" } },
      platformSlotSeq: { bsc: 1 },
    });

    await fetchOptions(t, set);

    expect((await rowOf(t, promo))?.platformData.bsc ?? {}).toEqual({});
    const notice = await asAdmin(t).query(api.selectorOptions.getSelectorSyncStatus, {
      level: "variantType",
      parentId: set,
    });
    // The list answered with only Base, so the seeded Insert, Parallel and Promo links all go.
    expect(notice).toMatchObject({ status: "done", unlinkedTotal: 3 });
    expect(notice?.unlinked?.map((entry) => entry.value).sort()).toEqual(["Insert", "Parallel", "Promo"]);
  });

  test("a sync that returns no Base never unlinks the setName slot", async () => {
    const t = convexTest(schema, modules);
    const { set, base } = await seedSet(t);
    await mapBaseOnly(t, base);
    await startLinkingRun(t, set);
    wire.variants = [{ label: "Insert", slug: "insert" }];

    await fetchOptions(t, set);

    const row = await rowOf(t, base);
    expect(row?.platformData.bsc).toEqual({ b0: "2024-bowman" });
    expect(row?.platformFacets?.bsc).toEqual({ b0: "setName" });
  });
});

/** The variant-type sync's calls: production's `fetchAggregatedOptions` at level variantType. */
function spyVariantSync() {
  const spy = vi.spyOn(
    selectorOptionsModule.fetchAggregatedOptions as unknown as { _handler: (...a: unknown[]) => unknown },
    "_handler",
  );
  return () =>
    spy.mock.calls.filter((call) => (call[1] as { level?: string } | undefined)?.level === "variantType");
}

const rowsUnder = (t: T, level: "variantType" | "insert", parentId: SetId) =>
  t.run(async (ctx) =>
    ctx.db
      .query("selectorOptions")
      .withIndex("by_level_and_parent", (q) => q.eq("level", level).eq("parentId", parentId))
      .collect(),
  );

/** sport > year > set > Base, each linked to BSC, plus one variant type per extra entry. */
async function seedTypes(t: T, extra: Array<{ value: string; bsc?: string }>) {
  const linked = (slug: string) => ({
    platformData: { bsc: { b0: slug } },
    platformFacets: { bsc: { b0: "variant" } },
  });
  const sport = await insertRow(t, { level: "sport", value: "Baseball", platformData: { bsc: { b0: "baseball" } } });
  const year = await insertRow(t, { level: "year", value: "2024", parentId: sport, platformData: { bsc: { b0: "2024" } } });
  const set = await insertRow(t, {
    level: "setName",
    value: "Bowman",
    parentId: year,
    platformData: { bsc: { b0: "bowman" } },
    subtreeCardCount: 0,
  });
  await insertRow(t, { level: "variantType", value: "Base", parentId: set, ...linked("base") });
  const types: Record<string, SetId> = {};
  for (const type of extra) {
    types[type.value] = await insertRow(t, {
      level: "variantType",
      value: type.value,
      parentId: set,
      ...(type.bsc ? linked(type.bsc) : {}),
    });
  }
  return { sport, year, set, types };
}

const columnStatus = (t: T, level: "variantType" | "insert", parentId: SetId) =>
  asAdmin(t).query(api.selectorOptions.getSelectorSyncStatus, { level, parentId });

const labelsUnder = async (t: T, setId: SetId, variantTypeId: SetId) =>
  (await status(t, setId)).lines
    .filter((l) => l.variantTypeId === variantTypeId)
    .map((l) => `${l.side}:${l.label}`)
    .sort();

describe("fetchOptions: Insert and Parallel types BSC was never asked about (NEO-1076)", () => {
  let variantSyncCalls: ReturnType<typeof spyVariantSync>;
  const EVERY_TYPE = [
    { label: "Base", slug: "base" },
    { label: "Insert", slug: "insert" },
    { label: "Parallel", slug: "parallel" },
  ];

  beforeEach(() => {
    wire.variants = EVERY_TYPE;
    variantSyncCalls = spyVariantSync();
  });

  test("id-less Inserts and Parallels get linked, and their lists are declared in the same call", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, [{ value: "Inserts" }, { value: "Parallels" }]);

    await fetchOptions(t, set);

    expect(variantSyncCalls()).toHaveLength(1);
    const rows = await rowsUnder(t, "variantType", set);
    expect(rows.map((r) => r.value).sort()).toEqual(["Base", "Inserts", "Parallels"]);
    for (const [title, slug] of [["Inserts", "insert"], ["Parallels", "parallel"]] as const) {
      const row = rows.find((r) => r._id === types[title])!;
      expect(Object.values(row.platformData.bsc ?? {})).toEqual([slug]);
      expect(Object.values(row.platformFacets?.bsc ?? {})).toEqual(["variant"]);
      expect(await labelsUnder(t, set, types[title])).toEqual(["bsc:Anime", "bsc:Chrome"]);
    }
  });

  test("a missing type is asked for, added and its lists declared", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTypes(t, [{ value: "Parallel", bsc: "parallel" }]);

    await fetchOptions(t, set);

    expect(variantSyncCalls()).toHaveLength(1);
    const insert = (await rowsUnder(t, "variantType", set)).find((r) => r.value === "Insert")!;
    expect(await labelsUnder(t, set, insert._id)).toEqual(["bsc:Anime", "bsc:Chrome"]);
  });

  test("is asked on every call, before and after every type is linked", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTypes(t, [{ value: "Parallel", bsc: "parallel" }]);
    wire.variants = EVERY_TYPE.filter((v) => v.slug !== "insert");

    await fetchOptions(t, set);
    await fetchOptions(t, set);
    expect(variantSyncCalls()).toHaveLength(2);

    // BSC fills Insert in later: the next call picks it up, and the one after still asks.
    wire.variants = EVERY_TYPE;
    await fetchOptions(t, set);
    await fetchOptions(t, set);

    expect(variantSyncCalls()).toHaveLength(4);
    expect((await rowsUnder(t, "variantType", set)).map((r) => r.value).sort()).toEqual([
      "Base",
      "Insert",
      "Parallel",
    ]);
  });

  test("a linking run whose Base and types are all unlinked asks once per call", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTypes(t, [{ value: "Inserts" }]);
    await t.run(async (ctx) =>
      ctx.db.insert("setUpRuns", {
        setId: set,
        startedByUserId: "admin_neo681_fetch",
        startedAt: SENTINEL,
        lastActivityAt: SENTINEL,
        linking: true,
      }),
    );
    const base = (await rowsUnder(t, "variantType", set)).find((r) => r.value === "Base")!;
    await t.run(async (ctx) => ctx.db.patch(base._id, { platformData: {}, platformFacets: {} }));

    await fetchOptions(t, set);

    expect(variantSyncCalls()).toHaveLength(1);
  });

  test("an error leaves the fetch unanswered, and the types as they were", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, [{ value: "Inserts" }, { value: "Parallels" }]);
    wire.variantStatus = 500;

    await expect(fetchOptions(t, set)).rejects.toThrow(/didn't answer/);

    const rows = await rowsUnder(t, "variantType", set);
    expect(rows.find((r) => r._id === types.Inserts)?.platformData).toEqual({});
    // With no notice to protect, a real failure is stored as production stores it.
    expect(await columnStatus(t, "variantType", set)).toMatchObject({ status: "error" });
  });

  test("a notice about a removed link survives the next asks, clean, empty, failed or without a set id", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, [{ value: "Insert", bsc: "insert" }]);
    wire.variants = [{ label: "Base", slug: "base" }];

    await fetchOptions(t, set);
    const notice = await columnStatus(t, "variantType", set);
    expect(notice).toMatchObject({ status: "done", unlinkedTotal: 1 });
    expect(notice?.unlinked?.[0]).toMatchObject({ side: "bsc", id: types.Insert });

    // A clean sync: nothing new to say.
    await fetchOptions(t, set);
    expect(await columnStatus(t, "variantType", set)).toEqual(notice);

    // BSC answers with no variant types.
    wire.variants = [];
    await fetchOptions(t, set);
    expect(await columnStatus(t, "variantType", set)).toEqual(notice);

    // A real failure does not cover the removed link.
    wire.variantStatus = 500;
    await expect(fetchOptions(t, set)).rejects.toThrow(/didn't answer/);
    expect(await columnStatus(t, "variantType", set)).toEqual(notice);

    // No BSC id on the set.
    wire.variantStatus = null;
    await t.run(async (ctx) => ctx.db.patch(set, { platformData: {} }));
    await fetchOptions(t, set);
    expect(await columnStatus(t, "variantType", set)).toEqual(notice);
    expect(variantSyncCalls()).toHaveLength(4);
  });

  test.each([
    ["a clean sync", [{ label: "Base", slug: "base" }, { label: "Insert", slug: "insert" }]],
    ["BSC listing no variant types", []],
  ])("an earlier failure is not put back after %s", async (_name, variants) => {
    const t = convexTest(schema, modules);
    const { set } = await seedTypes(t, [{ value: "Insert", bsc: "insert" }]);
    wire.variantStatus = 500;
    await expect(fetchOptions(t, set)).rejects.toThrow(/didn't answer/);
    expect(await columnStatus(t, "variantType", set)).toMatchObject({ status: "error" });

    wire.variantStatus = null;
    wire.variants = variants;
    await fetchOptions(t, set);

    expect(variantSyncCalls()).toHaveLength(2);
    expect(await columnStatus(t, "variantType", set)).toBeNull();
  });

  test("BSC answering with no variant types settles the fetch and leaves the column as it was", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, [{ value: "Parallel", bsc: "parallel" }]);
    wire.variants = [];

    await expect(fetchOptions(t, set)).resolves.toBeNull();

    expect(variantSyncCalls()).toHaveLength(1);
    expect(await labelsUnder(t, set, types.Parallel)).toEqual(["bsc:Anime", "bsc:Chrome"]);
    expect(await columnStatus(t, "variantType", set)).toBeNull();
    const answer = await asAdmin(t).action(api.selectorOptions.ensureSelectorOptions, {
      level: "variantType",
      parentId: set,
      force: true,
    });
    expect(answer).toMatchObject({ reason: "error", answeredEmpty: true });
    const notice = await asAdmin(t).query(api.selectorOptions.getSelectorSyncStatus, {
      level: "variantType",
      parentId: set,
    });
    expect(notice).toMatchObject({ status: "error" });
  });

  test("BSC timing out leaves the fetch unanswered", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTypes(t, [{ value: "Parallel", bsc: "parallel" }]);
    wire.variantTimesOut = true;

    await expect(fetchOptions(t, set)).rejects.toThrow(/didn't answer/);
  });

  test("a sync that throws is not read as an empty answer", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTypes(t, [{ value: "Parallel", bsc: "parallel" }]);
    vi.spyOn(
      selectorOptionsModule.storeSelectorOptions as unknown as { _handler: (...a: unknown[]) => unknown },
      "_handler",
    ).mockImplementation(() => Promise.reject(new Error("store refused")));

    await expect(fetchOptions(t, set)).rejects.toThrow(/didn't answer/);
  });

  test("paused BSC: no call", async () => {
    process.env.NEONBINDER_PAUSED_PLATFORMS = "buysportscards";
    const t = convexTest(schema, modules);
    const { set } = await seedTypes(t, [{ value: "Inserts" }, { value: "Mail-In", bsc: "mail-in" }]);

    await fetchOptions(t, set);

    expect(variantSyncCalls()).toHaveLength(0);
    expect(wire.options).toHaveLength(0);
  });

  test("a set with no BSC id sends BSC nothing", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTypes(t, [{ value: "Inserts" }]);
    await t.run(async (ctx) => ctx.db.patch(set, { platformData: {} }));

    await fetchOptions(t, set);

    expect(variantSyncCalls()).toHaveLength(0);
    expect(wire.options).toHaveLength(0);
    expect(wire.checklist).toHaveLength(0);
  });
});

describe("fetchOptions: variant types that are not Base, Insert or Parallel (NEO-1104)", () => {
  const KINDLESS = [
    { value: "Insert", bsc: "insert" },
    { value: "Parallel", bsc: "parallel" },
    { value: "Mail-In", bsc: "mail-in" },
    { value: "Promo", bsc: "promo" },
  ];
  const storeSpy = () =>
    vi.spyOn(
      reconciliationModule.storeReconciledOptions as unknown as { _handler: (...a: unknown[]) => unknown },
      "_handler",
    );
  /** SportLots answers every list call with the brand's list; calls past `failAfter` fail. */
  const sportlots = (failAfter = Number.POSITIVE_INFINITY) => {
    let calls = 0;
    return vi
      .spyOn(
        sportlotsModule.fetchSportLotsSelectorOptions as unknown as { _handler: (...a: unknown[]) => Promise<unknown> },
        "_handler",
      )
      .mockImplementation(async () =>
        ++calls > failAfter
          ? { success: false, options: [], message: "down" }
          : { success: true, options: [{ value: "Brand Thing", platformValue: "9001" }] },
      );
  };
  const giveSportLotsIds = (t: T, ids: { sport: SetId; year: SetId }) =>
    t.run(async (ctx) => {
      await ctx.db.patch(ids.sport, { platformData: { bsc: { b0: "baseball" }, sportlots: { s0: "BB" } } });
      await ctx.db.patch(ids.year, { platformData: { bsc: { b0: "2024" }, sportlots: { s0: "2024" } } });
    });
  const stored = async (t: T, typeId: SetId) =>
    (await rowsUnder(t, "insert", typeId))
      .map((r) => ({
        value: r.value,
        bsc: Object.values(r.platformData.bsc ?? {}),
        sportlots: Object.values(r.platformData.sportlots ?? {}),
      }))
      .sort((a, b) => a.value.localeCompare(b.value));

  beforeEach(() => {
    wire.listsByVariant = {
      "mail-in": [
        { label: "Wrapper Redemption", slug: "wrapper-redemption" },
        { label: "Box Topper", slug: "box-topper" },
      ],
      promo: [{ label: "National Convention", slug: "national" }],
    };
  });

  test("a Mail-In and a Promo type get their lists stored and their BSC lines declared, never SportLots'", async () => {
    const t = convexTest(schema, modules);
    const seeded = await seedTypes(t, KINDLESS);
    const { set, types } = seeded;
    await giveSportLotsIds(t, seeded);
    sportlots();

    await fetchOptions(t, set);

    expect(await stored(t, types["Mail-In"])).toEqual([
      { value: "Box Topper", bsc: ["box-topper"], sportlots: [] },
      { value: "Wrapper Redemption", bsc: ["wrapper-redemption"], sportlots: [] },
    ]);
    expect(await stored(t, types.Promo)).toEqual([
      { value: "National Convention", bsc: ["national"], sportlots: [] },
    ]);
    expect(await labelsUnder(t, set, types["Mail-In"])).toEqual(["bsc:Box Topper", "bsc:Wrapper Redemption"]);
    expect(await labelsUnder(t, set, types.Promo)).toEqual(["bsc:National Convention"]);
    // Insert and Parallel are as before: both sides declared, nothing stored.
    expect(await labelsUnder(t, set, types.Insert)).toContain("sportlots:Brand Thing");
    expect(await stored(t, types.Insert)).toEqual([]);
    expect(await stored(t, types.Parallel)).toEqual([]);
  });

  test("types the set lacks are added with their lists by one fetch, though Insert and Parallel are linked", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, [
      { value: "Insert", bsc: "insert" },
      { value: "Parallel", bsc: "parallel" },
    ]);
    wire.variants = [
      { label: "Base", slug: "base" },
      { label: "Insert", slug: "insert" },
      { label: "Parallel", slug: "parallel" },
      { label: "Mail-In", slug: "mail-in" },
      { label: "Zebra Crossing", slug: "zebra-crossing" },
    ];
    wire.listsByVariant["zebra-crossing"] = [{ label: "Stripes", slug: "stripes" }];

    await fetchOptions(t, set);

    const rows = await rowsUnder(t, "variantType", set);
    expect(rows.map((r) => r.value).sort()).toEqual(["Base", "Insert", "Mail-In", "Parallel", "Zebra Crossing"]);
    for (const [title, slug, lists] of [
      ["Mail-In", "mail-in", ["Box Topper", "Wrapper Redemption"]],
      ["Zebra Crossing", "zebra-crossing", ["Stripes"]],
    ] as const) {
      const row = rows.find((r) => r.value === title)!;
      expect(Object.values(row.platformData.bsc ?? {})).toEqual([slug]);
      expect(Object.values(row.platformFacets?.bsc ?? {})).toEqual(["variant"]);
      expect((await stored(t, row._id)).map((list) => list.value)).toEqual([...lists]);
      expect(await labelsUnder(t, set, row._id)).toEqual(lists.map((name) => `bsc:${name}`));
    }
    expect(await labelsUnder(t, set, types.Insert)).toEqual(["bsc:Anime", "bsc:Chrome"]);
  });

  test("SportLots failing for a kindless type leaves the fetch answered", async () => {
    const t = convexTest(schema, modules);
    const seeded = await seedTypes(t, KINDLESS);
    await giveSportLotsIds(t, seeded);
    sportlots(2); // Insert and Parallel are asked first, in set order.

    await fetchOptions(t, seeded.set);

    expect(await stored(t, seeded.types.Promo)).toHaveLength(1);
  });

  test("a second fetch stores nothing twice and still declares the lines once", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, KINDLESS);
    const store = storeSpy();

    await fetchOptions(t, set);
    expect(store).toHaveBeenCalledTimes(2);
    for (const call of store.mock.calls) {
      expect((call[1] as { coveredSides?: string[] }).coveredSides).toEqual([]);
    }
    const lines = (await status(t, set)).lines.length;
    await fetchOptions(t, set);

    expect(store).toHaveBeenCalledTimes(2);
    expect(await stored(t, types["Mail-In"])).toHaveLength(2);
    expect((await status(t, set)).lines).toHaveLength(lines);
  });

  test("a type that already has lists keeps them as they are, and its lines are declared", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, KINDLESS);
    await insertRow(t, { level: "insert", value: "Hand Made", parentId: types.Promo });

    await fetchOptions(t, set);

    expect(await stored(t, types.Promo)).toEqual([{ value: "Hand Made", bsc: [], sportlots: [] }]);
    expect(await labelsUnder(t, set, types.Promo)).toEqual(["bsc:National Convention"]);
  });

  test("a BSC error stores nothing for that type and leaves the fetch unanswered", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, KINDLESS);
    wire.failVariant = "mail-in";

    await expect(fetchOptions(t, set)).rejects.toThrow(/didn't answer/);

    expect(await stored(t, types["Mail-In"])).toEqual([]);
    expect(await labelsUnder(t, set, types["Mail-In"])).toEqual([]);
    expect(await stored(t, types.Promo)).toHaveLength(1);
  });

  test("two BSC lists sharing a name are left, the rest stored, and the column says so", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, KINDLESS);
    wire.listsByVariant.promo = [
      { label: "National Convention", slug: "national" },
      { label: "National Convention", slug: "national-2" },
      { label: "Show Exclusive", slug: "show" },
    ];

    await fetchOptions(t, set);

    expect(await stored(t, types.Promo)).toEqual([{ value: "Show Exclusive", bsc: ["show"], sportlots: [] }]);
    expect(await labelsUnder(t, set, types.Promo)).toHaveLength(3);
    expect(await columnStatus(t, "insert", types.Promo)).toMatchObject({
      status: "done",
      twinsLeftTotal: 1,
      twinsLeft: [{ name: "National Convention", bsc: ["national", "national-2"], sportlots: [] }],
    });
    expect(await columnStatus(t, "insert", types["Mail-In"])).toBeNull();
  });

  test("a failed holder read reports every same-named list and still stores the rest", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, KINDLESS);
    wire.listsByVariant.promo = [
      { label: "National Convention", slug: "national" },
      { label: "National Convention", slug: "national-2" },
      { label: "Show Exclusive", slug: "show" },
    ];
    const holderRead = vi
      .spyOn(
        selectorOptionsModule.heldIdsForTwinNotice as unknown as { _handler: (...a: unknown[]) => unknown },
        "_handler",
      )
      .mockImplementation(() => Promise.reject(new Error("holder read refused")));

    await fetchOptions(t, set);

    expect(holderRead).toHaveBeenCalledTimes(1);
    expect(await columnStatus(t, "insert", types.Promo)).toMatchObject({
      status: "done",
      twinsLeftTotal: 1,
      twinsLeft: [{ name: "National Convention", bsc: ["national", "national-2"], sportlots: [] }],
    });
    expect(await stored(t, types.Promo)).toEqual([{ value: "Show Exclusive", bsc: ["show"], sportlots: [] }]);
  });

  test("a type whose every list another type already holds gains no rows, and the fetch still settles", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, KINDLESS);
    for (const slug of ["wrapper-redemption", "box-topper"]) {
      await insertRow(t, {
        level: "insert",
        value: `Moved ${slug}`,
        parentId: types.Insert,
        platformData: { bsc: { b0: slug } },
      });
    }

    await fetchOptions(t, set);

    expect(await stored(t, types["Mail-In"])).toEqual([]);
    expect(await stored(t, types.Promo)).toHaveLength(1);
    expect(await labelsUnder(t, set, types["Mail-In"])).toEqual(["bsc:Box Topper", "bsc:Wrapper Redemption"]);
    expect(await labelsUnder(t, set, types.Promo)).toEqual(["bsc:National Convention"]);
    expect(await labelsUnder(t, set, types.Insert)).toContain("bsc:Anime");
  });

  test("a list BSC also answers under Insert or Parallel is neither stored nor declared for another type", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, KINDLESS);
    wire.listsByVariant.insert = [{ label: "Anime", slug: "anime" }];
    wire.listsByVariant.parallel = [{ label: "Gold", slug: "gold" }];
    wire.listsByVariant["mail-in"] = [
      { label: "Anime", slug: "anime" },
      { label: "Gold", slug: "gold" },
      { label: "Box Topper", slug: "box-topper" },
    ];

    await fetchOptions(t, set);

    expect(await stored(t, types["Mail-In"])).toEqual([{ value: "Box Topper", bsc: ["box-topper"], sportlots: [] }]);
    expect(await labelsUnder(t, set, types["Mail-In"])).toEqual(["bsc:Box Topper"]);
    expect(await labelsUnder(t, set, types.Insert)).toEqual(["bsc:Anime"]);
  });

  test("with BSC failing the Insert lists, no other type's lists are stored until a Retry answers", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, KINDLESS);
    wire.listsByVariant.insert = [{ label: "Anime", slug: "anime" }];
    wire.listsByVariant.parallel = [{ label: "Gold", slug: "gold" }];
    wire.listsByVariant.promo = [
      { label: "Anime", slug: "anime" },
      { label: "National Convention", slug: "national" },
    ];
    wire.failVariant = "insert";

    await expect(fetchOptions(t, set)).rejects.toThrow(/didn't answer/);

    expect(await stored(t, types.Promo)).toEqual([]);
    expect(await labelsUnder(t, set, types.Promo)).toHaveLength(2);

    wire.failVariant = null;
    await fetchOptions(t, set);

    expect(await stored(t, types.Promo)).toEqual([
      { value: "National Convention", bsc: ["national"], sportlots: [] },
    ]);
  });

  test("storing one type's lists throwing leaves the fetch unanswered and carries on with the rest", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, KINDLESS);
    storeSpy().mockImplementationOnce(() => Promise.reject(new Error("store refused")));

    await expect(fetchOptions(t, set)).rejects.toThrow(/didn't answer/);

    expect(await stored(t, types["Mail-In"])).toEqual([]);
    expect(await stored(t, types.Promo)).toHaveLength(1);
    expect(await labelsUnder(t, set, types["Mail-In"])).toHaveLength(2);
    expect(await labelsUnder(t, set, types.Promo)).toHaveLength(1);
  });

  test("a set whose build is finished gains no rows under other types", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, KINDLESS);
    const base = (await rowsUnder(t, "variantType", set)).find((r) => r.value === "Base")!;
    await t.run(async (ctx) => {
      const runId = await ctx.db.insert("setUpRuns", {
        setId: set,
        startedByUserId: "admin_neo681_fetch",
        startedAt: SENTINEL,
        lastActivityAt: SENTINEL,
      });
      await ctx.db.insert("setUpJobs", {
        runId,
        setId: set,
        leafId: base._id,
        kind: "checklist",
        status: "built",
        attempts: 1,
        updatedAt: SENTINEL,
      });
    });

    await fetchOptions(t, set);

    expect(await stored(t, types["Mail-In"])).toEqual([]);
    expect(await stored(t, types.Promo)).toEqual([]);
  });

  test("another type's lines come after the Base's, so they are the ones past the cap", async () => {
    // The Base counts as mapped with a SportLots id; SportLots is paused so only BSC lines are written.
    process.env.NEONBINDER_PAUSED_PLATFORMS = "sportlots";
    const t = convexTest(schema, modules);
    const { set, base, insertType, parallelType } = await seedSet(t, { baseSlId: "777" });
    const mailIn = await insertRow(t, {
      level: "variantType",
      value: "Mail-In",
      parentId: set,
      platformData: { bsc: { b0: "mail-in" } },
      platformFacets: { bsc: { b0: "variant" } },
    });
    // First in the set's own order.
    await t.run(async (ctx) => ctx.db.patch(set, { children: [mailIn, base, insertType, parallelType] }));
    wire.optionCount = 199; // Insert and Parallel: 398 lines, the Base 1, room for 1 more.

    await fetchOptions(t, set);

    const { lines } = await status(t, set);
    const count = (id: SetId) => lines.filter((l) => l.variantTypeId === id).length;
    expect([count(insertType), count(parallelType), count(base), count(mailIn)]).toEqual([199, 199, 1, 1]);
  });

  test("a ready checklist does not hold the BSC lists back", async () => {
    const t = convexTest(schema, modules);
    const { set, types } = await seedTypes(t, KINDLESS);
    const who = asAdmin(t);
    const { checklistId } = await who.mutation(api.publishedChecklists.start, {
      setId: set,
      fileName: "bowman.csv",
      format: "csv",
    });
    await who.mutation(api.publishedChecklists.addSections, {
      checklistId,
      firstOrdinal: 0,
      sections: [{ name: "Ballpark Stars", rows: [{ number: "1", players: ["Player 1"], teams: ["Team"] }] }],
    });
    await who.mutation(api.publishedChecklists.finish, { checklistId, sectionCount: 1, rowCount: 1 });

    await fetchOptions(t, set);

    expect(await stored(t, types["Mail-In"])).toHaveLength(2);
  });
});

describe("fetchLine", () => {
  async function declared() {
    const t = convexTest(schema, modules);
    const seeded = await seedSet(t);
    await fetchOptions(t, seeded.set);
    const { lines } = await status(t, seeded.set);
    const anime = lines.find((l) => l.label === "Anime" && l.variantTypeId === seeded.insertType)!;
    return { t, ...seeded, anime, lines };
  }

  test("fetches the line's request once, then is served from the cache", async () => {
    const { t, set, anime } = await declared();

    const first = await fetchLine(t, set, anime.cacheId);
    const second = await fetchLine(t, set, anime.cacheId);

    expect(first).toEqual({ status: "ok" });
    expect(second).toEqual({ status: "ok" });
    expect(wire.checklist).toHaveLength(1);
    expect(wire.checklist[0]).toMatchObject({ variantName: ["anime"], variant: ["insert"] });
    const line = (await status(t, set)).lines.find((l) => l.cacheId === anime.cacheId);
    expect(line).toMatchObject({ status: "ok", rowCount: 2, label: "Anime" });
    // The line the step declared IS the header the seam filled: no twin.
    expect((await headers(t)).filter((h) => h.status === "ok")).toHaveLength(1);
    expect(await headers(t)).toHaveLength(4);
  });

  test("two lines of one set fetched at once both settle, each its own header (no twin, no cross-write)", async () => {
    const { t, set, lines } = await declared();
    const [first, second] = lines.filter((l) => l.status === "waiting");

    const out = await Promise.all([
      fetchLine(t, set, first.cacheId),
      fetchLine(t, set, second.cacheId),
    ]);

    expect(out).toEqual([{ status: "ok" }, { status: "ok" }]);
    expect(wire.checklist).toHaveLength(2);
    const after = await headers(t);
    expect(after).toHaveLength(4);
    expect(after.filter((h) => h.status === "ok").map((h) => h._id).sort()).toEqual(
      [first.cacheId, second.cacheId].sort(),
    );
    for (const h of after.filter((x) => x.status === "ok")) expect(h.rowCount).toBe(2);
    expect(after.filter((h) => h.status === "waiting")).toHaveLength(2);
  });

  test("the same line asked twice at once is still one request", async () => {
    const { t, set, anime } = await declared();

    const out = await Promise.all([
      fetchLine(t, set, anime.cacheId),
      fetchLine(t, set, anime.cacheId),
    ]);

    expect(out).toEqual([{ status: "ok" }, { status: "ok" }]);
    expect(wire.checklist).toHaveLength(1);
    expect(await headers(t)).toHaveLength(4);
  });

  test("two lines that never reached the cache are each marked failed, and the rest of the set is untouched", async () => {
    const { t, set, lines } = await declared();
    st.token = null;
    const [first, second, third] = lines;

    const out = await Promise.all([
      fetchLine(t, set, first.cacheId),
      fetchLine(t, set, second.cacheId),
    ]);

    expect(out).toEqual([{ status: "failed" }, { status: "failed" }]);
    const after = await status(t, set);
    const byId = new Map(after.lines.map((l) => [l.cacheId, l]));
    expect(byId.get(first.cacheId)).toMatchObject({ status: "failed", failureKind: "no_sign_in" });
    expect(byId.get(second.cacheId)).toMatchObject({ status: "failed", failureKind: "no_sign_in" });
    expect(byId.get(third.cacheId)).toMatchObject({ status: "waiting" });
    expect(wire.checklist).toHaveLength(0);
  });

  test("the build's request is then a cache hit (one request in all)", async () => {
    const { t, set, anime } = await declared();
    await fetchLine(t, set, anime.cacheId);

    // The same request the checklist fetch of the stored row would send.
    const again = await asAdmin(t).action(api.adapters.buysportscards.fetchBscChecklist, {
      parentFilters: {},
      facetFilters: {
        sport: ["baseball"],
        year: ["2024"],
        setName: ["bowman"],
        variant: ["insert"],
        variantName: ["anime"],
      },
      cacheSetId: set,
    });

    expect(again.success).toBe(true);
    expect(wire.checklist).toHaveLength(1);
  });

  test("Retry: a failed line is asked again, only that one, and then kept", async () => {
    const { t, set, anime, lines } = await declared();
    const chrome = lines.find((l) => l.label === "Chrome" && l.variantTypeId === anime.variantTypeId)!;
    // NEO-936: both the send and its one server-error retry.
    wire.checklistStatus = [500, 500];

    const failed = await fetchLine(t, set, anime.cacheId);
    expect(failed).toEqual({ status: "failed" });
    expect(
      (await status(t, set)).lines.find((l) => l.cacheId === anime.cacheId),
    ).toMatchObject({ status: "failed", failureKind: "http_error" });
    // Nothing else moved.
    expect(
      (await status(t, set)).lines.find((l) => l.cacheId === chrome.cacheId)?.status,
    ).toBe("waiting");

    const retried = await fetchLine(t, set, anime.cacheId);

    expect(retried).toEqual({ status: "ok" });
    expect(wire.checklist.map((f) => f.variantName)).toEqual([["anime"], ["anime"], ["anime"]]);
    expect(
      (await status(t, set)).lines.find((l) => l.cacheId === chrome.cacheId)?.status,
    ).toBe("waiting");
  });

  test("an attempt that never reached BSC (no sign-in) leaves a failed line with its kind", async () => {
    const { t, set, anime } = await declared();
    st.token = null;

    const out = await fetchLine(t, set, anime.cacheId);

    expect(out).toEqual({ status: "failed" });
    expect(wire.checklist).toHaveLength(0);
    expect(
      (await status(t, set)).lines.find((l) => l.cacheId === anime.cacheId),
    ).toMatchObject({ status: "failed", failureKind: "no_sign_in" });
    // The cause is gone: Retry works.
    st.token = "test-bsc-token";
    expect(await fetchLine(t, set, anime.cacheId)).toEqual({ status: "ok" });
  });

  test("a line of another set is refused", async () => {
    const { t, anime } = await declared();
    const other = await seedSet(t);

    await expect(fetchLine(t, other.set, anime.cacheId)).rejects.toThrow(/not part of this set/);
    expect(wire.checklist).toHaveLength(0);
  });

  test("a BSC line declared under another call domain is refused and its header is left alone", async () => {
    const { t, set, anime } = await declared();
    await t.run(async (ctx) => ctx.db.patch(anime.cacheId, { domain: "another-users-namespace" }));

    await expect(fetchLine(t, set, anime.cacheId)).rejects.toThrow(/not part of this set/);

    expect(wire.checklist).toHaveLength(0);
    const header = await t.run(async (ctx) => ctx.db.get(anime.cacheId));
    expect(header).toMatchObject({ status: "waiting", domain: "another-users-namespace" });
    expect(header?.failureKind).toBeUndefined();
  });

  test("refuses a signed-in member", async () => {
    const { t, set, anime } = await declared();

    await expect(
      t.withIdentity(MEMBER).action(api.setUpFetch.fetchLine, { setId: set, cacheId: anime.cacheId }),
    ).rejects.toThrow(/Admin access required/);
  });
});

describe("baseSignatureFromCache", () => {
  const sig = (t: T, variantTypeId: SetId) =>
    asAdmin(t).action(api.baseMatchProbe.baseSignatureFromCache, { variantTypeId });

  async function mappedBase() {
    process.env.NEONBINDER_PAUSED_PLATFORMS = "sportlots";
    const t = convexTest(schema, modules);
    const seeded = await seedSet(t, { baseSlId: "777" });
    return { t, ...seeded };
  }

  test("before the Base is built, the signature comes from the Base's cached cards, with no new request", async () => {
    const { t, set, base, parallelType } = await mappedBase();
    await fetchOptions(t, set);
    const baseLine = (await status(t, set)).lines.find((l) => l.variantTypeId === base)!;
    await fetchLine(t, set, baseLine.cacheId);
    expect(wire.checklist).toHaveLength(1);

    const out = await sig(t, parallelType);

    expect(out).toMatchObject({
      status: "ok",
      baseId: base,
      baseName: "Base",
      perSide: { bsc: 3, sportlots: 0 },
      first: { cardNumber: "1", cardName: expect.any(String), namesOnCard: ["Ada Base"], isTeamCard: false },
    });
    if (out.status !== "ok") throw new Error("unreachable");
    expect(out.cards.map((c) => c.cardNumber)).toEqual(["1", "2", "3"]);
    // Exactly once: the Fetch step's request is the one the check read.
    expect(wire.checklist).toHaveLength(1);
  });

  test("a Base line not fetched yet is fetched once for the check, and the line is then filled", async () => {
    const { t, set, base, parallelType } = await mappedBase();
    await fetchOptions(t, set);

    const first = await sig(t, parallelType);
    const second = await sig(t, parallelType);

    expect(first.status).toBe("ok");
    expect(second).toEqual(first);
    expect(wire.checklist).toHaveLength(1);
    const baseLine = (await status(t, set)).lines.find((l) => l.variantTypeId === base)!;
    expect(baseLine).toMatchObject({ status: "ok", rowCount: 3 });
  });

  test("strips the set's card number prefix and skips variations, as a built Base's signature does", async () => {
    const { t, set, base, parallelType } = await mappedBase();
    await t.run(async (ctx) => ctx.db.patch(set, { metadata: { cardNumberPrefix: "DK-" } }));
    await fetchOptions(t, set);
    vi.stubGlobal("fetch", (async (url: string | URL | Request) => {
      if (String(url).includes("/search/bulk-upload/results")) {
        wire.checklist.push({});
        return new Response(
          JSON.stringify([
            { id: "r1", cardNo: "DK-1", players: "Ada Base", setName: "bowman", playerAttribute: "" },
            { id: "r2", cardNo: "DK-1", players: "Ada Base", setName: "bowman", playerAttribute: "VAR" },
            { id: "r3", cardNo: "DK-2", players: "Bo Base", setName: "bowman", playerAttribute: "" },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ aggregations: {} }), { status: 200 });
    }) as unknown as typeof fetch);

    const out = await sig(t, parallelType);

    expect(out.status).toBe("ok");
    if (out.status !== "ok") throw new Error("unreachable");
    expect(out.cardNumberPrefix).toBe("DK-");
    expect(out.cards.map((c) => c.cardNumber)).toEqual(["1", "2"]);
    expect(out.perSide.bsc).toBe(2);
    // Every fetched BSC row, the variation too.
    expect(out.totalPerSide?.bsc).toBe(3);
    void base;
  });

  test("without a Set Up run it is noCards and asks nobody (the Set Builder is unchanged)", async () => {
    const t = convexTest(schema, modules);
    const { parallelType } = await seedSet(t);

    expect(await sig(t, parallelType)).toEqual({ status: "noCards" });
    expect(wire.checklist).toHaveLength(0);
    expect(await headers(t)).toHaveLength(0);
  });

  test("a Base BSC cannot answer is noCards, never a signature of nothing", async () => {
    const { t, set, parallelType } = await mappedBase();
    await fetchOptions(t, set);
    // NEO-936: both the send and its one server-error retry.
    wire.checklistStatus = [500, 500];

    expect(await sig(t, parallelType)).toEqual({ status: "noCards" });
    expect(wire.checklist).toHaveLength(2);
  });

  test("answers the structural statuses like the stored signature does", async () => {
    const { t, base, set } = await mappedBase();
    await fetchOptions(t, set);

    expect(await sig(t, base)).toEqual({ status: "notParallelType" });
  });

  test("once the Base is built, the stored Base is what getBaseSignatureForVariantType answers", async () => {
    const { t, base, parallelType } = await mappedBase();
    await t.run(async (ctx) => {
      await insertTestCard(ctx, {
        selectorOptionId: base,
        platformData: {},
        cardNumber: "9",
        cardName: "Built Card",
        sortOrder: 0,
        lastUpdated: SENTINEL,
      });
    });

    const stored = await asAdmin(t).query(api.baseMatchProbe.getBaseSignatureForVariantType, {
      variantTypeId: parallelType,
    });

    expect(stored).toMatchObject({ status: "ok", first: { cardNumber: "9" } });
  });

  test("the stored signature says a Base with no cards can be checked from the cache only in a set with a run", async () => {
    const { t, set, parallelType } = await mappedBase();
    const stored = () =>
      asAdmin(t).query(api.baseMatchProbe.getBaseSignatureForVariantType, {
        variantTypeId: parallelType,
      });

    // No run: exactly the answer it always gave (no extra field).
    expect(await stored()).toStrictEqual({ status: "noCards" });

    await fetchOptions(t, set);
    expect(await stored()).toStrictEqual({ status: "noCards", setUpRun: true });
  });

  test("refuses a signed-in member", async () => {
    const { t, parallelType } = await mappedBase();

    await expect(
      t.withIdentity(MEMBER).action(api.baseMatchProbe.baseSignatureFromCache, {
        variantTypeId: parallelType,
      }),
    ).rejects.toThrow(/Admin access required/);
  });
});

describe("the parallels' probe reads the same cache", () => {
  test("probeBscSets: a line fetched by the Fetch step is not asked again", async () => {
    const t = convexTest(schema, modules);
    const { set, parallelType } = await seedSet(t);
    await fetchOptions(t, set);
    const { lines } = await status(t, set);
    const anime = lines.find((l) => l.label === "Anime" && l.variantTypeId === parallelType)!;
    await fetchLine(t, set, anime.cacheId);
    expect(wire.checklist).toHaveLength(1);

    const out = await asAdmin(t).action(api.baseMatchProbe.probeBscSets, {
      variantTypeId: parallelType,
      variantNameIds: ["anime"],
    });

    expect(out).toEqual([
      expect.objectContaining({ id: "anime", status: "ok", count: 2 }),
    ]);
    expect(wire.checklist).toHaveLength(1);
  });

  test("probeBscSets without a run asks BSC and keeps nothing", async () => {
    const t = convexTest(schema, modules);
    const { parallelType } = await seedSet(t);

    await asAdmin(t).action(api.baseMatchProbe.probeBscSets, {
      variantTypeId: parallelType,
      variantNameIds: ["anime"],
    });
    await asAdmin(t).action(api.baseMatchProbe.probeBscSets, {
      variantTypeId: parallelType,
      variantNameIds: ["anime"],
    });

    expect(wire.checklist).toHaveLength(2);
    expect(await headers(t)).toHaveLength(0);
  });
});

describe("a checklist that arrives after the variant-type sync (NEO-718)", () => {
  /** A set whose BSC side lists only parallels: the sync wrote Base and Parallel, each linked. */
  async function seedWithoutInserts(t: T, extraTitles: string[] = []) {
    const sport = await insertRow(t, {
      level: "sport",
      value: "Baseball",
      platformData: { bsc: { b0: "baseball" } },
    });
    const year = await insertRow(t, {
      level: "year",
      value: "2024",
      parentId: sport,
      platformData: { bsc: { b0: "2024" } },
    });
    const set = await insertRow(t, {
      level: "setName",
      value: "Bowman",
      parentId: year,
      platformData: { bsc: { b0: "bowman" } },
      subtreeCardCount: 0,
    });
    const linked = (value: string, bscId: string) =>
      insertRow(t, {
        level: "variantType",
        value,
        parentId: set,
        platformData: { bsc: { b0: bscId } },
        platformFacets: { bsc: { b0: "variant" } },
      });
    const base = await linked("Base", "base");
    const parallelType = await linked("Parallel", "parallel");
    // What BSC lists for this set: Fetch asks BSC for the types on every call (NEO-1108).
    wire.variants = [
      { label: "Base", slug: "base" },
      { label: "Parallel", slug: "parallel" },
    ];
    for (const title of extraTitles) await insertRow(t, { level: "variantType", value: title, parentId: set });
    return { set, base, parallelType };
  }

  /** Start a checklist upload with these sections; `finish` makes it the set's ready checklist. */
  async function upload(t: T, setId: SetId, names: string[], opts: { finish: boolean }) {
    const who = asAdmin(t);
    const { checklistId } = await who.mutation(api.publishedChecklists.start, {
      setId,
      fileName: "bowman.csv",
      format: "csv",
    });
    // Every section's one card is #1, so the classifier reads each by its name
    // (a run on from the base's numbers would make it a base subset).
    await who.mutation(api.publishedChecklists.addSections, {
      checklistId,
      firstOrdinal: 0,
      sections: names.map((name, i) => ({
        name,
        rows: [{ number: "1", players: [`Player ${i + 1}`], teams: ["Team"] }],
      })),
    });
    if (opts.finish) {
      await who.mutation(api.publishedChecklists.finish, {
        checklistId,
        sectionCount: names.length,
        rowCount: names.length,
      });
    }
  }

  const variantTypes = (t: T, setId: SetId) =>
    t.run(async (ctx) =>
      (
        await ctx.db
          .query("selectorOptions")
          .withIndex("by_level_and_parent", (q) => q.eq("level", "variantType").eq("parentId", setId))
          .collect()
      ).map((row) => ({ id: row._id, value: row.value, platformData: row.platformData })),
    );
  const titles = async (t: T, setId: SetId) => (await variantTypes(t, setId)).map((r) => r.value).sort();
  const SECTIONS = ["Base", "Base Red", "Ballpark Stars"];

  test("a ready checklist with an insert section adds Inserts, and fetchOptions reads it", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedWithoutInserts(t);
    const before = await variantTypes(t, set);
    await upload(t, set, SECTIONS, { finish: true });

    await fetchOptions(t, set);

    expect(await titles(t, set)).toEqual(["Base", "Inserts", "Parallel"]);
    // The kinds already there keep their rows and their marketplace slots.
    const after = await variantTypes(t, set);
    for (const row of before) expect(after.find((r) => r.id === row.id)).toEqual(row);
    // The new type is plain NB data, and the Fetch step's own read now has it as an insert.
    const inserts = after.find((r) => r.value === "Inserts")!;
    expect(inserts.platformData).toEqual({});
    const context = await t.query(internal.setUpFetch.lineContext, { setId: set });
    expect(context.variantTypes).toContainEqual({ id: inserts.id, title: "Inserts", kind: "insert" });
  });

  test("with BSC paused the variant-type sync does not run, and the add step still adds Inserts", async () => {
    process.env.NEONBINDER_PAUSED_PLATFORMS = "buysportscards";
    const t = convexTest(schema, modules);
    const { set } = await seedWithoutInserts(t);
    await upload(t, set, SECTIONS, { finish: true });

    await fetchOptions(t, set);

    expect(await titles(t, set)).toEqual(["Base", "Inserts", "Parallel"]);
  });

  test("no ready checklist: nothing is added", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedWithoutInserts(t);

    await fetchOptions(t, set);
    expect(await titles(t, set)).toEqual(["Base", "Parallel"]);

    // An upload that has not finished is not the set's checklist yet.
    await upload(t, set, SECTIONS, { finish: false });
    await fetchOptions(t, set);
    expect(await titles(t, set)).toEqual(["Base", "Parallel"]);
  });

  test("run twice: the second run adds nothing", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedWithoutInserts(t);
    await upload(t, set, SECTIONS, { finish: true });

    await fetchOptions(t, set);
    const once = await variantTypes(t, set);
    await fetchOptions(t, set);

    expect(await titles(t, set)).toEqual(["Base", "Inserts", "Parallel"]);
    expect(await variantTypes(t, set)).toEqual(once);
  });

  test("a set with an Insert type (singular) gets nothing added, renamed or removed", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedWithoutInserts(t, ["Insert"]);
    const before = await variantTypes(t, set);
    await upload(t, set, SECTIONS, { finish: true });

    await fetchOptions(t, set);

    expect(await variantTypes(t, set)).toEqual(before);
    expect(await titles(t, set)).toEqual(["Base", "Insert", "Parallel"]);
  });

  test("a ready checklist with only base sections adds nothing", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedWithoutInserts(t);
    const before = await variantTypes(t, set);
    await upload(t, set, ["Base", "Base Red"], { finish: true });

    await fetchOptions(t, set);

    expect(await variantTypes(t, set)).toEqual(before);
    expect(await titles(t, set)).toEqual(["Base", "Parallel"]);
  });

  test("when the add step fails, fetchOptions rejects and declares no lines", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedWithoutInserts(t);
    await upload(t, set, SECTIONS, { finish: true });
    st.addStepFails = "store refused";
    // Without BSC, only the add step can add the kind, so its failure is what is tested.
    process.env.NEONBINDER_PAUSED_PLATFORMS = "buysportscards";

    await expect(fetchOptions(t, set)).rejects.toThrow("store refused");

    expect(await headers(t)).toHaveLength(0);
    expect(await t.run(async (ctx) => ctx.db.query("marketplaceFetchCache").collect())).toHaveLength(0);
    expect(await titles(t, set)).toEqual(["Base", "Parallel"]);
  });
});

describe("the public surface", () => {
  const src = readFileSync(join(__dirname, "setUpFetch.ts"), "utf8");

  test("exactly fetchOptions, fetchLine, start and driverState are public, and each calls requireAdmin first", () => {
    const publicFns = [...src.matchAll(/export const (\w+) = (query|mutation|action)\(/g)].map((m) => m[1]);
    expect(publicFns.sort()).toEqual(["driverState", "fetchLine", "fetchOptions", "start"]);
    for (const name of publicFns) {
      const at = src.indexOf(`export const ${name} = `);
      const handler = src.indexOf("handler: async (ctx", at);
      expect(src.slice(handler, handler + 200)).toMatch(/await requireAdmin\(ctx\)/);
    }
  });
});
