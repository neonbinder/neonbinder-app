/**
 * NEO-780 — the nightly BSC new-set check (`bscNewSetCheck.ts`), driven through
 * the real entries and the real scheduler chain (convex-test). The two outside
 * calls (production's Sync action and the owner's BSC token-presence check) are replaced
 * through `bscNewSetCheckIo`; what the Sync does to the catalogue (creates a
 * set, links one, adds variant types) is played by the fake, because
 * `ensureSelectorOptionsAs` itself is pinned in `ensureSelectorOptionsAs.owner.test.ts`.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { PAUSED_PLATFORMS_ENV } from "./lib/marketplacePause";
import { drainScheduled } from "../lib/testing/drain-scheduled";
import * as bscNewSetCheckModule from "./bscNewSetCheck";
import { LEASE_MS, STEP_BUDGET_MS, bscNewSetCheckIo } from "./bscNewSetCheck";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

type T = ReturnType<typeof convexTest>;
type Level = "sport" | "year" | "manufacturer" | "setName" | "variantType";
type SyncArgs = Parameters<typeof bscNewSetCheckIo.sync>[1];
type SyncResult = Awaited<ReturnType<typeof bscNewSetCheckIo.sync>>;

const OWNER = "user_neo780_check_owner";
const THIS_YEAR = new Date().getUTCFullYear();
const NOW = 1_700_000_000_000;
const SYNCED: SyncResult = { ran: true, reason: "synced", skippedSides: [], pausedSides: [] };
const ERRORED: SyncResult = { ran: true, reason: "error", skippedSides: [], pausedSides: [] };

const realIo = { ...bscNewSetCheckIo };
let calls: SyncArgs[] = [];
let logs: Array<Record<string, unknown>> = [];
let hasToken = true;
/** What the fake Sync does for one call; the default plays nothing and succeeds. */
let behave: (t: T, args: SyncArgs) => Promise<SyncResult> = async () => SYNCED;

function install(t: T) {
  bscNewSetCheckIo.sync = async (_ctx, args) => {
    calls.push(args);
    return behave(t, args);
  };
  bscNewSetCheckIo.hasToken = async () => hasToken;
}

beforeEach(() => {
  calls = [];
  logs = [];
  hasToken = true;
  behave = async () => SYNCED;
  vi.stubEnv("BSC_NEW_SET_CHECK_ENABLED", "true");
  vi.stubEnv("BSC_NEW_SET_CHECK_OWNER", OWNER);
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    try {
      const parsed = JSON.parse(String(line)) as Record<string, unknown>;
      if (typeof parsed.msg === "string" && parsed.msg.startsWith("bsc_new_set_check_")) logs.push(parsed);
    } catch {
      /* not a structured line */
    }
  });
});

afterEach(() => {
  Object.assign(bscNewSetCheckIo, realIo);
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function row(
  t: T,
  level: Level,
  value: string,
  parentId?: Id<"selectorOptions">,
  bsc?: string,
): Promise<Id<"selectorOptions">> {
  return t.run(async (ctx) =>
    ctx.db.insert("selectorOptions", {
      level,
      value,
      parentId,
      platformData: bsc ? { bsc: { b0: bsc } } : {},
      children: [],
      lastUpdated: NOW,
    }),
  );
}

/** A BSC sport with this year's row (BSC-linked) and one brand. */
async function world(t: T, name = "Baseball", opts: { yearBsc?: string | null; yearValue?: string } = {}) {
  const sport = await row(t, "sport", name, undefined, `${name}-bsc`);
  const yearBsc = opts.yearBsc === undefined ? `${name}-year` : (opts.yearBsc ?? undefined);
  const year = await row(t, "year", opts.yearValue ?? String(THIS_YEAR), sport, yearBsc);
  const brand = await row(t, "manufacturer", "Topps", year);
  return { sport, year, brand };
}

const seedSet = (t: T, brand: Id<"selectorOptions">, name: string, bsc: string | null, withVariantType = false) =>
  row(t, "setName", name, brand, bsc ?? undefined).then(async (setId) => {
    if (withVariantType) await row(t, "variantType", "Base", setId);
    return setId;
  });

async function settle(t: T) {
  for (let i = 0; i < 200; i++) {
    await drainScheduled(t);
    const open = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (s) => s.state.kind === "pending" || s.state.kind === "inProgress",
      ),
    );
    if (open.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("The check's chain did not finish.");
}

async function night(t: T, entry: "nightly" | "runNow" = "nightly") {
  install(t);
  const res = await t.action(internal.bscNewSetCheck[entry], {});
  await settle(t);
  return res;
}

const ZERO = { sports: 0, yearSyncs: 0, setSyncs: 0, newSets: 0, variantSyncs: 0, failed: 0, skipped: 0 };

const leaseRows = (t: T) => t.run(async (ctx) => ctx.db.query("bscNewSetCheckState").collect());
const leaseHeld = async (t: T) => (await leaseRows(t))[0]?.lease;
const take = (t: T, runId: string) => t.mutation(internal.bscNewSetCheck.takeLease, { runId });

const lastLog = (msg: string) => logs.filter((l) => l.msg === `bsc_new_set_check_${msg}`).at(-1);
const levelsOf = (...levels: string[]) => calls.filter((c) => levels.includes(c.level));

/** What a BSC 429 leaves behind: the gate's breaker open. */
async function open429(t: T) {
  const g = await t.mutation(internal.bscCallGate.acquire, { count: 1 });
  if (!g.ok) throw new Error("expected a grant");
  await t.mutation(internal.bscCallGate.recordOutcome, { grantedAt: g.grantedAt, outcome: "rateLimited" });
}

describe("bscNewSetCheck: does nothing unless switched on", () => {
  test("flag off: no read, no sync, nothing scheduled", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    vi.stubEnv("BSC_NEW_SET_CHECK_ENABLED", "false");
    const res = await night(t);
    expect(res).toEqual({ started: false, reason: "BSC_NEW_SET_CHECK_ENABLED is not true." });
    expect(calls).toEqual([]);
    expect(await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect())).toEqual([]);
    expect(logs).toEqual([]);
  });

  test("flag unset or not exactly true: off", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    vi.stubEnv("BSC_NEW_SET_CHECK_ENABLED", "1");
    expect((await night(t)).started).toBe(false);
    vi.stubEnv("BSC_NEW_SET_CHECK_ENABLED", "");
    expect((await night(t)).started).toBe(false);
    expect(calls).toEqual([]);
  });

  test("owner missing or blank: off", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    vi.stubEnv("BSC_NEW_SET_CHECK_OWNER", "");
    expect(await night(t)).toEqual({ started: false, reason: "BSC_NEW_SET_CHECK_OWNER is not set." });
    vi.stubEnv("BSC_NEW_SET_CHECK_OWNER", "   ");
    expect((await night(t, "runNow")).started).toBe(false);
    expect(calls).toEqual([]);
  });

  test("BSC paused: returns before any sync, with one line", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    vi.stubEnv(PAUSED_PLATFORMS_ENV, "buysportscards");
    const res = await night(t);
    expect(res.started).toBe(false);
    expect(calls).toEqual([]);
    expect(logs).toEqual([{ msg: "bsc_new_set_check_skipped", reason: "paused" }]);
  });

  test("a paused SportLots does not stop the night", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    vi.stubEnv(PAUSED_PLATFORMS_ENV, "sportlots");
    expect((await night(t)).started).toBe(true);
    expect(levelsOf("setName")).toHaveLength(1);
  });

  test("runNow runs the same night", async () => {
    const t = convexTest(schema, modules);
    const { year } = await world(t);
    expect((await night(t, "runNow")).started).toBe(true);
    expect(calls).toEqual([
      { ownerId: OWNER, level: "setName", parentId: year, force: true, bscOnly: true },
    ]);
  });
});

describe("bscNewSetCheck: which rows it asks about", () => {
  test("a sport without a BSC id is skipped, whatever it is called", async () => {
    const t = convexTest(schema, modules);
    const bsc = await world(t, "Baseball");
    const plain = await row(t, "sport", "Basketball");
    await row(t, "year", String(THIS_YEAR), plain);
    await night(t);
    expect(calls.map((c) => c.parentId)).toEqual([bsc.year]);
    expect(calls.some((c) => c.parentId === plain)).toBe(false);
  });

  test("only the current year's row: last year's and next year's are never synced", async () => {
    const t = convexTest(schema, modules);
    const { sport, year } = await world(t);
    await row(t, "year", String(THIS_YEAR - 1), sport, "old-year");
    await row(t, "year", String(THIS_YEAR + 1), sport, "next-year");
    await night(t);
    expect(calls.map((c) => [c.level, c.parentId])).toEqual([["setName", year]]);
  });

  test("a season year (2026-27) counts as 2026", async () => {
    const t = convexTest(schema, modules);
    const { year } = await world(t, "Hockey", {
      yearValue: `${THIS_YEAR}-${String((THIS_YEAR + 1) % 100).padStart(2, "0")}`,
    });
    await night(t);
    expect(calls.map((c) => [c.level, c.parentId])).toEqual([["setName", year]]);
  });

  test("no year row yet: Sync Years for the sport first, then Sync Sets on the year it made", async () => {
    const t = convexTest(schema, modules);
    const sport = await row(t, "sport", "Baseball", undefined, "bb");
    let made: Id<"selectorOptions"> | undefined;
    behave = async (tt, args) => {
      if (args.level === "year") made = await row(tt, "year", String(THIS_YEAR), args.parentId, "yr");
      return SYNCED;
    };
    await night(t);
    expect(calls[0]).toEqual({ ownerId: OWNER, level: "year", parentId: sport, force: true, bscOnly: true });
    expect(calls[1]).toMatchObject({ level: "setName", parentId: made });
    expect(calls).toHaveLength(2);
  });

  test("a current-year row with no BSC id: Sync Years first so it can be linked", async () => {
    const t = convexTest(schema, modules);
    const { sport, year } = await world(t, "Baseball", { yearBsc: null });
    behave = async (tt, args) => {
      if (args.level === "year") {
        await tt.run(async (ctx) => ctx.db.patch(year, { platformData: { bsc: { b0: "linked" } } }));
      }
      return SYNCED;
    };
    await night(t);
    expect(calls.map((c) => [c.level, c.parentId])).toEqual([
      ["year", sport],
      ["setName", year],
    ]);
  });

  test("a year row that stays unlinked after Sync Years gets no Sync Sets", async () => {
    const t = convexTest(schema, modules);
    const { sport } = await world(t, "Baseball", { yearBsc: null });
    await night(t);
    expect(calls.map((c) => [c.level, c.parentId])).toEqual([["year", sport]]);
  });

  test("a linked current-year row needs no Sync Years", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    await night(t);
    expect(levelsOf("year")).toEqual([]);
  });

  test("every call is the owner's, forced, BSC only", async () => {
    const t = convexTest(schema, modules);
    const { brand } = await world(t);
    await seedSet(t, brand, "Chrome", "c");
    await night(t);
    expect(calls.length).toBeGreaterThan(1);
    for (const c of calls) expect(c).toMatchObject({ ownerId: OWNER, force: true, bscOnly: true });
  });
});

describe("bscNewSetCheck: every year from the admin's oldest (NEO-1159)", () => {
  // Only the clock is faked, so every `new Date()` in the night reads 2027.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-02T12:00:00Z"));
  });

  const storeOldest = (t: T, oldestYear: number) =>
    t.run(async (ctx) =>
      ctx.db.insert("setsToBuildSettings", { oldestYear, updatedAt: NOW, updatedBy: "admin" }),
    );
  const yearRow = (t: T, sport: Id<"selectorOptions">, value: string, bsc: string | undefined) =>
    row(t, "year", value, sport, bsc);
  const asked = () => calls.map((c) => [c.level, c.parentId]);

  test("each linked year in the range gets Sync Sets, newest first; no Sync Years, none outside", async () => {
    const t = convexTest(schema, modules);
    const sport = await row(t, "sport", "Baseball", undefined, "bb");
    // Inserted oldest first, so the order asked is not the row order.
    await yearRow(t, sport, "2025", "y25");
    const y26 = await yearRow(t, sport, "2026", "y26");
    const y27 = await yearRow(t, sport, "2027", "y27");
    await yearRow(t, sport, "2028", "y28");
    await storeOldest(t, 2026);
    await night(t);
    expect(asked()).toEqual([
      ["setName", y27],
      ["setName", y26],
    ]);
    expect(lastLog("started")).toMatchObject({ oldest: 2026, newest: 2027 });
    expect(lastLog("finished")).toMatchObject({ oldest: 2026, newest: 2027, setSyncs: 2, yearSyncs: 0 });
  });

  test("with no year stored, only the current year", async () => {
    const t = convexTest(schema, modules);
    const sport = await row(t, "sport", "Baseball", undefined, "bb");
    await yearRow(t, sport, "2026", "y26");
    const y27 = await yearRow(t, sport, "2027", "y27");
    await night(t);
    expect(asked()).toEqual([["setName", y27]]);
    expect(lastLog("finished")).toMatchObject({ oldest: 2027, newest: 2027 });
  });

  test("one of the two years missing: Sync Years once, then both years", async () => {
    const t = convexTest(schema, modules);
    const sport = await row(t, "sport", "Baseball", undefined, "bb");
    const y26 = await yearRow(t, sport, "2026", "y26");
    await storeOldest(t, 2026);
    let made: Id<"selectorOptions"> | undefined;
    behave = async (tt, args) => {
      if (args.level === "year") made = await yearRow(tt, args.parentId, "2027", "y27");
      return SYNCED;
    };
    await night(t);
    expect(asked()).toEqual([
      ["year", sport],
      ["setName", made],
      ["setName", y26],
    ]);
    expect(lastLog("finished")).toMatchObject({ yearSyncs: 1, setSyncs: 2 });
  });

  test("several years missing or unlinked: still one Sync Years, and only linked years are synced", async () => {
    const t = convexTest(schema, modules);
    const sport = await row(t, "sport", "Baseball", undefined, "bb");
    await yearRow(t, sport, "2026", undefined);
    const y27 = await yearRow(t, sport, "2027", "y27");
    await storeOldest(t, 2024);
    await night(t);
    expect(asked()).toEqual([
      ["year", sport],
      ["setName", y27],
    ]);
  });

  /** A sport with a linked row, brand and variant-less BSC set in each of `years`. */
  async function setsPerYear(t: T, years: string[]) {
    const sport = await row(t, "sport", "Baseball", undefined, "bb");
    const out: Record<string, { year: Id<"selectorOptions">; set: Id<"selectorOptions"> }> = {};
    for (const value of years) {
      const year = await yearRow(t, sport, value, `y${value}`);
      const brand = await row(t, "manufacturer", "Topps", year);
      out[value] = { year, set: await seedSet(t, brand, `Chrome ${value}`, `c${value}`) };
    }
    return out;
  }

  const moveOldest = (t: T, oldestYear: number) =>
    t.run(async (ctx) => {
      const stored = await ctx.db.query("setsToBuildSettings").first();
      await ctx.db.patch(stored!._id, { oldestYear });
    });

  test("narrowing mid-night skips the dropped years' tasks", async () => {
    const t = convexTest(schema, modules);
    const y = await setsPerYear(t, ["2025", "2026", "2027"]);
    await storeOldest(t, 2025);
    behave = async (tt, args) => {
      if (args.level === "setName") await moveOldest(tt, 2027);
      return SYNCED;
    };
    await night(t);
    expect(asked()).toEqual([
      ["setName", y["2027"].year],
      ["variantType", y["2027"].set],
    ]);
    // Dropped tasks are not counted, and the night still finishes.
    expect(lastLog("finished")).toMatchObject({ setSyncs: 1, variantSyncs: 1, skipped: 0 });
    expect(await leaseHeld(t)).toBeUndefined();
  });

  test("a queued variants task of a dropped year is skipped", async () => {
    const t = convexTest(schema, modules);
    const y = await setsPerYear(t, ["2026"]);
    await storeOldest(t, 2027);
    install(t);
    await take(t, "run");
    await t.action(internal.bscNewSetCheck.step, {
      oldest: 2026,
      newest: 2027,
      runId: "run",
      queue: [{ kind: "variants", id: y["2026"].set, year: 2026 }],
      counts: ZERO,
    });
    expect(calls).toEqual([]);
    expect(lastLog("finished")).toMatchObject({ variantSyncs: 0 });
  });

  test("a year added mid-night waits for the next night", async () => {
    const t = convexTest(schema, modules);
    const y = await setsPerYear(t, ["2026", "2027"]);
    await storeOldest(t, 2027);
    behave = async (tt, args) => {
      if (args.level === "setName") await moveOldest(tt, 2026);
      return SYNCED;
    };
    await night(t);
    expect(asked()).toEqual([
      ["setName", y["2027"].year],
      ["variantType", y["2027"].set],
    ]);
  });

  test("a set of the older year with no variant types gets them", async () => {
    const t = convexTest(schema, modules);
    const sport = await row(t, "sport", "Baseball", undefined, "bb");
    const y26 = await yearRow(t, sport, "2026", "y26");
    await yearRow(t, sport, "2027", "y27");
    const brand = await row(t, "manufacturer", "Topps", y26);
    const missing = await seedSet(t, brand, "Chrome", "c");
    await storeOldest(t, 2026);
    await night(t);
    expect(levelsOf("variantType").map((c) => c.parentId)).toEqual([missing]);
  });
});

describe("bscNewSetCheck: which sets get Sync Variant Types", () => {
  test("a set created tonight, a set linked tonight, and a set with no variant types do; a linked set with them does not", async () => {
    const t = convexTest(schema, modules);
    const { year, brand } = await world(t);
    const done = await seedSet(t, brand, "Done", "d", true);
    const noVariants = await seedSet(t, brand, "NoVariants", "n");
    const unlinked = await seedSet(t, brand, "Unlinked", null);
    let created: Id<"selectorOptions"> | undefined;
    behave = async (tt, args) => {
      if (args.level === "setName") {
        created = await row(tt, "setName", "Created", brand, "created");
        await tt.run(async (ctx) => ctx.db.patch(unlinked, { platformData: { bsc: { b0: "now" } } }));
      }
      if (args.level === "variantType") await row(tt, "variantType", "Base", args.parentId);
      return SYNCED;
    };
    await night(t);
    expect(levelsOf("setName").map((c) => c.parentId)).toEqual([year]);
    const variantTargets = levelsOf("variantType").map((c) => c.parentId);
    expect([...variantTargets].sort()).toEqual([created!, noVariants, unlinked].sort());
    expect(variantTargets).not.toContain(done);
    expect(lastLog("finished")).toMatchObject({ newSets: 2, variantSyncs: 3 });
  });

  test("a rerun the next night asks about none of them again", async () => {
    const t = convexTest(schema, modules);
    const { brand } = await world(t);
    let made = false;
    behave = async (tt, args) => {
      if (args.level === "setName" && !made) {
        made = true;
        await row(tt, "setName", "Created", brand, "created");
      }
      if (args.level === "variantType") await row(tt, "variantType", "Base", args.parentId);
      return SYNCED;
    };
    await night(t);
    expect(levelsOf("variantType")).toHaveLength(1);
    calls = [];
    await night(t);
    expect(levelsOf("variantType")).toEqual([]);
  });

  test("an unlinked set the Sync leaves unlinked is not asked about", async () => {
    const t = convexTest(schema, modules);
    const { brand } = await world(t);
    await seedSet(t, brand, "Unlinked", null);
    await night(t);
    expect(levelsOf("variantType")).toEqual([]);
  });

  test("sets of another year are not given variant types", async () => {
    const t = convexTest(schema, modules);
    const { sport } = await world(t);
    const oldYear = await row(t, "year", String(THIS_YEAR - 1), sport, "old");
    const oldBrand = await row(t, "manufacturer", "Topps", oldYear);
    await seedSet(t, oldBrand, "OldSet", "old-set");
    await night(t);
    expect(levelsOf("variantType")).toEqual([]);
  });
});

describe("bscNewSetCheck: stopping the night", () => {
  test("a gate already open stops the night before any sync", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    await open429(t);
    await night(t);
    expect(calls).toEqual([]);
    expect(lastLog("stopped")).toMatchObject({ reason: "rate_limited", remaining: 1 });
  });

  test("a BSC 429 during Sync Sets (the gate opens, the sync answers error) stops the night: no variants, no next sport", async () => {
    const t = convexTest(schema, modules);
    const first = await world(t, "Baseball");
    await seedSet(t, first.brand, "NoVariants", "n");
    const second = await world(t, "Football");
    behave = async (tt, args) => {
      if (args.level === "setName" && args.parentId === first.year) {
        await open429(tt);
        return ERRORED;
      }
      return SYNCED;
    };
    await night(t);
    expect(calls.map((c) => [c.level, c.parentId])).toEqual([["setName", first.year]]);
    expect(calls.some((c) => c.parentId === second.year)).toBe(false);
    const stopped = lastLog("stopped");
    expect(stopped).toMatchObject({ reason: "rate_limited" });
    // The unfinished year and the next sport are left for tomorrow.
    expect(stopped?.remaining).toBe(2);
    expect(lastLog("finished")).toBeUndefined();
  });

  test("a gate refusal that throws out of the sync is read the same way", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    behave = async (tt) => {
      await open429(tt);
      throw new Error("refused");
    };
    await night(t);
    expect(calls).toHaveLength(1);
    expect(lastLog("stopped")).toMatchObject({ reason: "rate_limited" });
    expect(logs.find((l) => l.msg === "bsc_new_set_check_sync_threw")).toMatchObject({ error: "Error" });
  });

  test("an error with the gate closed and a token is counted and the night goes on", async () => {
    const t = convexTest(schema, modules);
    const first = await world(t, "Baseball");
    const second = await world(t, "Football");
    behave = async (_tt, args) => (args.parentId === first.year ? ERRORED : SYNCED);
    await night(t);
    expect(levelsOf("setName").map((c) => c.parentId).sort()).toEqual([first.year, second.year].sort());
    expect(lastLog("finished")).toMatchObject({ failed: 1, setSyncs: 1 });
  });

  test("a missing owner token before the night: one line, no sync", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    hasToken = false;
    await night(t);
    expect(calls).toEqual([]);
    expect(logs.filter((l) => l.msg === "bsc_new_set_check_stopped")).toEqual([
      expect.objectContaining({ reason: "no_token", remaining: 1 }),
    ]);
  });

  test("a token lost mid-night (an error, then no token) stops the night", async () => {
    const t = convexTest(schema, modules);
    await world(t, "Baseball");
    await world(t, "Football");
    behave = async () => {
      hasToken = false;
      return ERRORED;
    };
    await night(t);
    expect(calls).toHaveLength(1);
    expect(lastLog("stopped")).toMatchObject({ reason: "no_token" });
  });

  test("production answering paused stops the night", async () => {
    const t = convexTest(schema, modules);
    await world(t, "Baseball");
    await world(t, "Football");
    behave = async () => ({ ran: false, reason: "paused", skippedSides: ["bsc", "sportlots"], pausedSides: ["bsc"] });
    await night(t);
    expect(calls).toHaveLength(1);
    expect(lastLog("stopped")).toMatchObject({ reason: "paused" });
  });

  test("production declining to ask (no marketplace ids) skips the row and goes on", async () => {
    const t = convexTest(schema, modules);
    const { brand } = await world(t);
    await seedSet(t, brand, "NoVariants", "n");
    behave = async (_tt, args) =>
      args.level === "variantType"
        ? { ran: false, reason: "no_marketplace_ids", skippedSides: ["bsc", "sportlots"], pausedSides: [] }
        : SYNCED;
    await night(t);
    expect(lastLog("finished")).toMatchObject({ skipped: 1, variantSyncs: 0 });
  });

  test("turning the flag off mid-night ends it at the next step", async () => {
    const t = convexTest(schema, modules);
    const { year } = await world(t);
    install(t);
    const args = {
      oldest: THIS_YEAR,
      newest: THIS_YEAR,
      runId: "run",
      queue: [{ kind: "sets" as const, id: year, year: THIS_YEAR }],
      counts: ZERO,
    };
    await take(t, "run");
    await t.action(internal.bscNewSetCheck.step, args);
    expect(calls).toHaveLength(1);
    calls = [];
    // The first step finished and let go: this one takes it again.
    await take(t, "run");
    vi.stubEnv("BSC_NEW_SET_CHECK_ENABLED", "false");
    await t.action(internal.bscNewSetCheck.step, args);
    expect(calls).toEqual([]);
    expect(lastLog("stopped")).toMatchObject({ reason: "disabled" });
  });
});

describe("bscNewSetCheck: one night at a time (NEO-1159)", () => {
  /** Only the clock is faked, from the real now, so the UTC year holds. */
  function pinNow() {
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    return now;
  }

  test("a start while a night is running is refused and starts no second chain", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    let finishSync!: () => void;
    const held = new Promise<void>((resolve) => (finishSync = resolve));
    behave = async () => {
      await held;
      return SYNCED;
    };
    install(t);
    expect((await t.action(internal.bscNewSetCheck.nightly, {})).started).toBe(true);
    for (const entry of ["runNow", "nightly"] as const) {
      expect(await t.action(internal.bscNewSetCheck[entry], {})).toEqual({
        started: false,
        reason: "Another new-set check is running.",
      });
    }
    expect(lastLog("skipped")).toEqual({ msg: "bsc_new_set_check_skipped", reason: "already_running" });
    finishSync();
    await settle(t);
    expect(calls).toHaveLength(1);
    expect(logs.filter((l) => l.msg === "bsc_new_set_check_started")).toHaveLength(1);
    // Finished, so the next start is taken.
    expect((await night(t)).started).toBe(true);
  });

  test("a held lease refuses until it expires; an expired one is taken", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    const now = pinNow();
    expect(await take(t, "dead")).toBe(true);
    vi.setSystemTime(now + LEASE_MS - 1);
    expect((await night(t)).started).toBe(false);
    expect(calls).toEqual([]);
    expect((await leaseHeld(t))?.runId).toBe("dead");
    vi.setSystemTime(now + LEASE_MS);
    expect((await night(t)).started).toBe(true);
    expect(calls).toHaveLength(1);
    expect(await leaseRows(t)).toHaveLength(1);
    expect(await leaseHeld(t)).toBeUndefined();
  });

  test("each step renews the lease", async () => {
    const t = convexTest(schema, modules);
    const { brand } = await world(t);
    await seedSet(t, brand, "A", "a");
    await seedSet(t, brand, "B", "b");
    const start = pinNow();
    const heldUntil: number[] = [];
    behave = async (tt, args) => {
      if (args.level === "variantType") {
        heldUntil.push((await leaseHeld(tt))!.expiresAt);
        await row(tt, "variantType", "Base", args.parentId);
        vi.setSystemTime(Date.now() + STEP_BUDGET_MS);
      }
      return SYNCED;
    };
    await night(t);
    expect(heldUntil).toEqual([start + LEASE_MS, start + STEP_BUDGET_MS + LEASE_MS]);
    expect(await leaseHeld(t)).toBeUndefined();
  });

  test("a lease taken by another run stops the chain, and is left to it", async () => {
    const t = convexTest(schema, modules);
    const { brand } = await world(t);
    await seedSet(t, brand, "A", "a");
    await seedSet(t, brand, "B", "b");
    pinNow();
    behave = async (tt, args) => {
      if (args.level === "variantType") {
        await row(tt, "variantType", "Base", args.parentId);
        vi.setSystemTime(Date.now() + LEASE_MS);
        expect(await take(tt, "other")).toBe(true);
      }
      return SYNCED;
    };
    await night(t);
    expect(levelsOf("variantType")).toHaveLength(1);
    expect(lastLog("lease_lost")).toMatchObject({ remaining: 1, setSyncs: 1, variantSyncs: 1 });
    expect(lastLog("finished")).toBeUndefined();
    expect((await leaseHeld(t))?.runId).toBe("other");
  });

  test.each([
    ["a finished night", "finished", async (_t: T) => {}],
    ["an open BSC gate", "rate_limited", async (t: T) => open429(t)],
    ["a missing token", "no_token", async (_t: T) => void (hasToken = false)],
    [
      "production answering paused",
      "paused",
      async (_t: T) => void (behave = async () => ({ ran: false, reason: "paused", skippedSides: ["bsc"], pausedSides: ["bsc"] })),
    ],
  ])("%s releases the lease", async (_why, outcome, arrange) => {
    const t = convexTest(schema, modules);
    await world(t);
    await arrange(t);
    await night(t);
    expect(logs.some((l) => l.reason === outcome || l.msg === `bsc_new_set_check_${outcome}`)).toBe(true);
    expect(await leaseRows(t)).toHaveLength(1);
    expect(await leaseHeld(t)).toBeUndefined();
  });

  test.each([
    ["the flag turned off", "disabled", "BSC_NEW_SET_CHECK_ENABLED", "false"],
    ["BSC paused in env", "paused", PAUSED_PLATFORMS_ENV, "buysportscards"],
  ])("%s before a step releases the lease", async (_why, reason, name, value) => {
    const t = convexTest(schema, modules);
    const { year } = await world(t);
    install(t);
    await take(t, "run");
    vi.stubEnv(name, value);
    await t.action(internal.bscNewSetCheck.step, {
      oldest: THIS_YEAR,
      newest: THIS_YEAR,
      runId: "run",
      queue: [{ kind: "sets", id: year, year: THIS_YEAR }],
      counts: ZERO,
    });
    expect(lastLog("stopped")).toMatchObject({ reason });
    expect(await leaseHeld(t)).toBeUndefined();
  });

  // The first line each logs is made to throw: any uncaught error takes the same way out.
  test("a start or a step that throws releases the lease, says so, and still throws", async () => {
    const t = convexTest(schema, modules);
    await world(t);
    install(t);
    const boom = () => {
      throw new TypeError("a message that names rows");
    };
    vi.mocked(console.log).mockImplementationOnce(boom);
    await expect(t.action(internal.bscNewSetCheck.nightly, {})).rejects.toThrow(TypeError);
    expect(lastLog("stopped")).toEqual({
      msg: "bsc_new_set_check_stopped",
      reason: "error",
      error: "TypeError",
    });
    expect(await leaseHeld(t)).toBeUndefined();

    logs.length = 0;
    await take(t, "run");
    vi.mocked(console.log).mockImplementationOnce(boom);
    await expect(
      t.action(internal.bscNewSetCheck.step, {
        oldest: THIS_YEAR,
        newest: THIS_YEAR,
        runId: "run",
        queue: [],
        counts: ZERO,
      }),
    ).rejects.toThrow(TypeError);
    expect(lastLog("stopped")).toMatchObject({ reason: "error", error: "TypeError" });
    expect(await leaseHeld(t)).toBeUndefined();
  });

  test("a night with no BSC sport releases it at once", async () => {
    const t = convexTest(schema, modules);
    expect((await night(t)).started).toBe(true);
    expect(lastLog("finished")).toBeDefined();
    expect(await leaseRows(t)).toHaveLength(1);
    expect(await leaseHeld(t)).toBeUndefined();
  });
});

describe("bscNewSetCheck: long work is chained through steps", () => {
  test("a step out of budget schedules the rest, ids and counts in its args, and the chain finishes in order", async () => {
    const t = convexTest(schema, modules);
    const { brand } = await world(t);
    const sets = [
      await seedSet(t, brand, "A", "a"),
      await seedSet(t, brand, "B", "b"),
      await seedSet(t, brand, "C", "c"),
    ];
    // Only the clock moves, from the real now, so the UTC year is still this year.
    const realNow = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(realNow);
    // Each variant sync "takes" a whole step budget, so every step does one.
    behave = async (tt, args) => {
      if (args.level === "variantType") {
        await row(tt, "variantType", "Base", args.parentId);
        vi.setSystemTime(Date.now() + STEP_BUDGET_MS);
      }
      return SYNCED;
    };
    await night(t);
    const variantCalls = levelsOf("variantType").map((c) => c.parentId);
    // Every set exactly once, in the order the first step queued them.
    expect([...variantCalls].sort()).toEqual([...sets].sort());
    expect(new Set(variantCalls).size).toBe(3);
    const stepLines = logs.filter((l) => l.msg === "bsc_new_set_check_step");
    expect(stepLines.map((l) => l.remaining)).toEqual([2, 1]);
    expect(stepLines[1]).toMatchObject({ variantSyncs: 2, setSyncs: 1 });
    expect(lastLog("finished")).toMatchObject({ variantSyncs: 3, setSyncs: 1 });
    // The chain scheduled itself: begin's step plus the two continuations.
    const scheduled = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled).toHaveLength(3);
    const carried = scheduled
      .map((s) => s.args[0] as { queue: Array<{ kind: string; id: string }> })
      .map((a) => a.queue.map((q) => q.id));
    expect(carried[0]).toHaveLength(1);
    expect(carried[1]).toHaveLength(2);
    expect(carried[2]).toHaveLength(1);
  });

  test("log lines carry ids and counts only, never a label", async () => {
    const t = convexTest(schema, modules);
    const { brand } = await world(t, "Baseball");
    await seedSet(t, brand, "ChromeUniqueLabel", "c");
    behave = async (_tt, args) => (args.level === "variantType" ? ERRORED : SYNCED);
    await night(t);
    const text = JSON.stringify(logs);
    expect(text).not.toContain("Baseball");
    expect(text).not.toContain("ChromeUniqueLabel");
    expect(text).not.toContain("Topps");
    expect(text).not.toContain("tok");
  });
});

describe("bscNewSetCheck registration", () => {
  test("every function in the module is internal; none is public", () => {
    type Registered = { isInternal?: boolean; isPublic?: boolean };
    const reg = (fn: unknown) => fn as Registered;
    const fns = [
      bscNewSetCheckModule.nightly,
      bscNewSetCheckModule.runNow,
      bscNewSetCheckModule.step,
      bscNewSetCheckModule.bscSportIds,
      bscNewSetCheckModule.yearRowsInRange,
      bscNewSetCheckModule.bscSetsUnderYear,
      bscNewSetCheckModule.takeLease,
      bscNewSetCheckModule.renewLease,
      bscNewSetCheckModule.releaseLease,
    ];
    for (const fn of fns) {
      expect(reg(fn).isInternal).toBe(true);
      expect(reg(fn).isPublic).not.toBe(true);
    }
    // A new export that is a registered Convex function must join the list above.
    const registered = Object.entries(bscNewSetCheckModule).filter(([, fn]) => {
      const r = fn as Registered | undefined;
      return r != null && (r.isInternal === true || r.isPublic === true);
    });
    expect(new Set(registered.map(([, fn]) => fn))).toEqual(new Set(fns));
  });
});
