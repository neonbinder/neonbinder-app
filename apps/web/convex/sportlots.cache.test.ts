/**
 * NEO-681 — the Set Up fetch cache at the SportLots request seam
 * (`convex/adapters/sportlots.ts`), through the REAL adapter with `fetch`
 * stubbed. SportLots is paused everywhere today, so this is the only place the
 * seam runs; nothing here contacts SportLots.
 *
 * One request is one set's whole listing walk (or one options list). With a
 * Set Up run: asked once, replayed after. Without one (or without
 * `cacheSetId`): exactly the adapter as it was.
 */

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { slOptionsCacheKey } from "./lib/slChecklistRequests";
import { unsupportedLevelMessage } from "./platformLevels";
import { pausedSyncMessage } from "./selectorSyncStore";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_neo681_sl",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_neo681_sl",
  name: "Admin",
  role: "admin",
};
const SL_COOKIE = "PHPSESSID=SECRET-COOKIE-ZZ";

const st = vi.hoisted(() => ({ reads: 0 }));

vi.mock("./credentials", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./credentials")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    getSiteToken: internalAction({
      args: { site: v.string() },
      returns: v.any(),
      handler: async () => {
        st.reads++;
        return { token: SL_COOKIE };
      },
    }),
    authenticateSportlots: internalAction({
      args: {},
      returns: v.any(),
      handler: async () => ({ success: true }),
    }),
  };
});
await import("./credentials");

type T = ReturnType<typeof convexTest>;
type SetId = Id<"selectorOptions">;

const slRow = (n: string, d: string, variation = false) =>
  `<td class="${variation ? "smallcolorleft" : "smallleft"}">${n}</td>\n<td class="smallleft">${d}</td>`;

/** Every request SportLots would receive: its URL, set id and page offset. */
const wire = {
  pages: [] as Array<{ id: string; start: number }>,
  lists: 0,
  /** Status the next listing page answers (consumed in order). */
  pageStatus: [] as number[],
};

/** A set's rows: `id` "11" has 3 rows (one a variation) and ends on page 2. */
const ROWS = [slRow("1", "Ada One"), slRow("1", "Ada One [ VAR Action ]", true), slRow("2", "Bo Two")];

beforeEach(() => {
  st.reads = 0;
  wire.pages = [];
  wire.lists = 0;
  wire.pageStatus = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", (async (url: string | URL | Request, init?: RequestInit) => {
    const text = String(url);
    const body = new URLSearchParams(String(init?.body ?? ""));
    if (text.includes("listcards")) {
      const start = Number(body.get("start"));
      wire.pages.push({ id: body.get("selset") ?? "", start });
      const status = wire.pageStatus.shift();
      if (status && status !== 200) return new Response("boom", { status });
      return new Response(start === 1 ? ROWS.join("\n") : "", { status: 200 });
    }
    if (text.includes("dealsets")) {
      wire.lists++;
      return new Response(
        `<input type="radio" Name="selset" Value="21"> </td> <td>1  Chrome</td>`,
        { status: 200 },
      );
    }
    return new Response("", { status: 200 });
  }) as unknown as typeof fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function seedTree(t: T, withRun = true) {
  return t.run(async (ctx) => {
    const ins = (fields: Record<string, unknown>) =>
      ctx.db.insert("selectorOptions", {
        platformData: {},
        children: [],
        lastUpdated: 1,
        ...fields,
      } as never);
    const set = await ins({ level: "setName", value: "Bowman" });
    const parallel = await ins({ level: "variantType", value: "Parallel", parentId: set });
    if (withRun) {
      await ctx.db.insert("setUpRuns", {
        setId: set,
        startedByUserId: ADMIN.subject,
        startedAt: Date.now(),
        lastActivityAt: Date.now(),
      });
    }
    return { set: set as SetId, parallel: parallel as SetId };
  });
}

const asAdmin = (t: T) => t.withIdentity(ADMIN);
const walk = (t: T, setId: string, cacheSetId?: SetId) =>
  asAdmin(t).action(api.adapters.sportlots.fetchSportLotsChecklist, {
    parentFilters: {},
    platformFilters: { variantType: setId },
    ...(cacheSetId ? { cacheSetId } : {}),
  });
const headers = (t: T) => t.run(async (ctx) => ctx.db.query("marketplaceFetchCache").collect());

describe("fetchSportLotsChecklist with a Set Up run", () => {
  test("the same set twice is one walk, and the replay is the same cards with no session read", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTree(t);

    const first = await walk(t, "11", set);
    const second = await walk(t, "11", set);

    expect(first.success).toBe(true);
    expect(first.cards).toHaveLength(3);
    expect(second.cards).toEqual(first.cards);
    // Page 1 (rows) and page 2 (the end): one walk.
    expect(wire.pages).toEqual([
      { id: "11", start: 1 },
      { id: "11", start: 101 },
    ]);
    expect(st.reads).toBe(1);
    const [header] = await headers(t);
    expect(header).toMatchObject({
      side: "sportlots",
      kind: "checklist",
      status: "ok",
      rowCount: 3,
      nonVariationCount: 2,
    });
  });

  test("a different set id is a different request", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTree(t);

    await walk(t, "11", set);
    await walk(t, "12", set);

    expect(new Set(wire.pages.map((p) => p.id))).toEqual(new Set(["11", "12"]));
    expect(await headers(t)).toHaveLength(2);
  });

  test("a failed walk is not kept: the next call asks again, and then keeps it", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTree(t);
    wire.pageStatus = [500];

    const failed = await walk(t, "11", set);
    expect(failed.success).toBe(false);
    expect((await headers(t))[0]).toMatchObject({ status: "failed" });

    const retried = await walk(t, "11", set);
    expect(retried.success).toBe(true);
    expect((await headers(t))[0]).toMatchObject({ status: "ok" });
    const again = await walk(t, "11", set);
    expect(again.cards).toEqual(retried.cards);
    expect(wire.pages.filter((p) => p.start === 1)).toHaveLength(2);
  });

  test("two walks of one set at the same moment are one walk, and both get the cards", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTree(t);

    const [a, b] = await Promise.all([walk(t, "11", set), walk(t, "11", set)]);

    expect(a.success && b.success).toBe(true);
    expect(b.cards).toEqual(a.cards);
    expect(wire.pages.filter((p) => p.start === 1)).toHaveLength(1);
    expect(await headers(t)).toMatchObject([{ status: "ok", generation: 1 }]);
  });

  test("a line declared by the Fetch step is the header the walk fills", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTree(t);
    const { slChecklistCacheKey } = await import("./lib/slChecklistRequests");
    const requestKey = slChecklistCacheKey("11")!;
    await t.run(async (ctx) =>
      ctx.db.insert("marketplaceFetchCache", {
        setId: set,
        side: "sportlots",
        kind: "checklist",
        requestKey,
        domain: "deployment",
        label: "Chrome",
        platformValue: "11",
        status: "waiting",
        generation: 0,
        createdByUserId: ADMIN.subject,
      }),
    );

    await walk(t, "11", set);

    const all = await headers(t);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: "ok", label: "Chrome", platformValue: "11" });
  });
});

describe("without a run, or without cacheSetId, the adapter is as it was", () => {
  test("a set with no run walks every time and keeps nothing", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTree(t, false);

    await walk(t, "11", set);
    await walk(t, "11", set);

    expect(wire.pages.filter((p) => p.start === 1)).toHaveLength(2);
    expect(await headers(t)).toHaveLength(0);
  });

  test("no cacheSetId: nothing is read or written even with a run", async () => {
    const t = convexTest(schema, modules);
    await seedTree(t);

    await walk(t, "11");
    await walk(t, "11");

    expect(wire.pages.filter((p) => p.start === 1)).toHaveLength(2);
    expect(await headers(t)).toHaveLength(0);
  });
});

describe("the Base probe's SportLots calls read the kept walk", () => {
  test("probeSlCount and probeSlFirstPage answer from it with no session and no request", async () => {
    const t = convexTest(schema, modules);
    const { set, parallel } = await seedTree(t);
    await walk(t, "11", set);
    const pages = wire.pages.length;
    const reads = st.reads;

    const counted = await asAdmin(t).action(api.baseMatchProbe.probeSlCount, {
      setIds: ["11"],
      variantTypeId: parallel,
    });
    const first = await asAdmin(t).action(api.baseMatchProbe.probeSlFirstPage, {
      setIds: ["11"],
      variantTypeId: parallel,
    });

    expect(counted).toEqual([{ id: "11", status: "ok", count: 2, pages: 2 }]);
    expect(first).toEqual([
      expect.objectContaining({
        id: "11",
        status: "ok",
        pageHadRows: true,
        first: expect.objectContaining({ cardNumber: "1" }),
      }),
    ]);
    expect(wire.pages).toHaveLength(pages);
    expect(st.reads).toBe(reads);
  });

  test("a complete count walk is kept, so the checklist fetch after it is served", async () => {
    const t = convexTest(schema, modules);
    const { set, parallel } = await seedTree(t);

    await asAdmin(t).action(api.baseMatchProbe.probeSlCount, {
      setIds: ["11"],
      variantTypeId: parallel,
    });
    const pages = wire.pages.length;
    const fetched = await walk(t, "11", set);

    expect(fetched.cards).toHaveLength(3);
    expect(wire.pages).toHaveLength(pages);
  });

  test("a first-page probe reads one page and keeps nothing", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await seedTree(t);

    await asAdmin(t).action(api.baseMatchProbe.probeSlFirstPage, {
      setIds: ["11"],
      variantTypeId: parallel,
    });
    await asAdmin(t).action(api.baseMatchProbe.probeSlFirstPage, {
      setIds: ["11"],
      variantTypeId: parallel,
    });

    expect(wire.pages).toEqual([
      { id: "11", start: 1 },
      { id: "11", start: 1 },
    ]);
    expect(await headers(t)).toHaveLength(0);
  });

  test("ids that are kept and ids that are not are answered in the caller's order", async () => {
    const t = convexTest(schema, modules);
    const { set, parallel } = await seedTree(t);
    await walk(t, "22", set);

    const out = await asAdmin(t).action(api.baseMatchProbe.probeSlCount, {
      setIds: ["11", "22", "33"],
      variantTypeId: parallel,
    });

    expect(out.map((r) => r.id)).toEqual(["11", "22", "33"]);
    expect(out.every((r) => r.status === "ok")).toBe(true);
    // 22 was kept; 11 and 33 were walked.
    expect(new Set(wire.pages.slice(2).map((p) => p.id))).toEqual(new Set(["11", "33"]));
  });

  test("without a run the probe walks as it always did", async () => {
    const t = convexTest(schema, modules);
    const { parallel } = await seedTree(t, false);

    await asAdmin(t).action(api.baseMatchProbe.probeSlCount, { setIds: ["11"], variantTypeId: parallel });
    await asAdmin(t).action(api.baseMatchProbe.probeSlCount, { setIds: ["11"], variantTypeId: parallel });

    expect(wire.pages.filter((p) => p.start === 1)).toHaveLength(2);
    expect(await headers(t)).toHaveLength(0);
  });

  test("a call without variantTypeId is exactly the old call", async () => {
    const t = convexTest(schema, modules);
    await seedTree(t);

    const out = await asAdmin(t).action(api.baseMatchProbe.probeSlCount, { setIds: ["11"] });

    expect(out).toEqual([{ id: "11", status: "ok", count: 2, pages: 2 }]);
    expect(await headers(t)).toHaveLength(0);
  });
});

describe("the options list", () => {
  const options = (t: T, cacheSetId?: SetId) =>
    asAdmin(t).action(api.adapters.sportlots.fetchSportLotsSelectorOptions, {
      level: "insert",
      parentFilters: { sport: "Baseball", year: "2024", manufacturer: "Topps" },
      platformFilters: { sport: "BB", year: "2024", manufacturer: "55" },
      ...(cacheSetId ? { cacheSetId } : {}),
    });

  test("asked once under a run, then replayed", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTree(t);

    const first = await options(t, set);
    const second = await options(t, set);

    expect(first.options).toEqual([{ value: "Chrome", platformValue: "21" }]);
    expect(second).toEqual(first);
    expect(wire.lists).toBe(1);
    expect((await headers(t))[0]).toMatchObject({ side: "sportlots", kind: "options", status: "ok" });
  });

  test("without a run it is asked every time", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTree(t, false);

    await options(t, set);
    await options(t, set);
    await options(t);

    expect(wire.lists).toBe(3);
    expect(await headers(t)).toHaveLength(0);
  });

  test("NEO-287: a kept answer is not replayed while SportLots is paused", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTree(t);
    const kept = await options(t, set);
    expect(kept.success).toBe(true);
    expect(wire.lists).toBe(1);

    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots");
    const paused = await options(t, set);

    expect(paused).toEqual({
      success: false,
      options: [],
      message: pausedSyncMessage(["sportlots"]),
    });
    expect(wire.lists).toBe(1);
    vi.unstubAllEnvs();
    // The pause lifted, the kept answer serves again, with no new request.
    expect(await options(t, set)).toEqual(kept);
    expect(wire.lists).toBe(1);
  });

  test("NEO-216: a kept answer under a level SportLots does not serve is refused, not replayed", async () => {
    const t = convexTest(schema, modules);
    const { set } = await seedTree(t);
    const platformFilters = { sport: "BB", year: "2024" };
    const requestKey = slOptionsCacheKey({
      level: "setName",
      platformFilters,
      brandScope: undefined,
      labelManufacturer: undefined,
    });
    expect(requestKey).not.toBeNull();
    // An answer for the unserved level, kept as the seam keeps one.
    await t.run(async (ctx) => {
      const json = JSON.stringify({
        success: true,
        options: [{ value: "Stale", platformValue: "99" }],
      });
      const cacheId = await ctx.db.insert("marketplaceFetchCache", {
        setId: set,
        side: "sportlots",
        kind: "options",
        requestKey: requestKey!,
        domain: "deployment",
        status: "ok",
        generation: 1,
        rowCount: 1,
        nonVariationCount: 0,
        byteSize: json.length,
        chunkCount: 1,
        fetchedAt: Date.now(),
        createdByUserId: ADMIN.subject,
      });
      await ctx.db.insert("marketplaceFetchCacheChunks", {
        cacheId,
        generation: 1,
        seq: 0,
        json,
      });
    });

    const out = await asAdmin(t).action(api.adapters.sportlots.fetchSportLotsSelectorOptions, {
      level: "setName",
      parentFilters: {},
      platformFilters,
      cacheSetId: set,
    });

    expect(out).toEqual({
      success: false,
      options: [],
      message: unsupportedLevelMessage("sportlots", "setName"),
    });
  });
});
