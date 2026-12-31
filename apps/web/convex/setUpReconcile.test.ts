/**
 * NEO-941 (P2-C2) — `setUpReconcile.options` and `setUpReconcile.save`: the MCP's Reconcile Inserts and
 * Reconcile Parallels.
 *
 * The marketplace fetch (`setReconciliation.fetchRawOptions`) is the one thing faked: it answers what the
 * test sets and records what it was asked. Everything else is the real thing: the reads, the dialog's
 * own seed and reducer, and the real `storeReconciledOptions` (so `refuseUnlink` is proved inside the
 * transaction, not beside it).
 */
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { HANDLE_SHAPE } from "./lib/optionHandles";
import { BSC_BATCH, SL_COUNT_BATCH, SL_FIRST_PAGE_BATCH } from "./lib/baseMatchProbeRun";
import {
  RECONCILE_UNLINK_REFUSED,
  buildRawOptionsChecklist,
  readVariantSyncChecklistContext,
} from "./setReconciliation";
import { SERVER_CHECK_BUDGET_MS } from "./lib/baseMatchProbeRun";
import {
  ACCEPT_NEEDS_OPEN_MESSAGE,
  ACTIONS_NEED_STORE_MESSAGE,
  BOTH_ASKED_MESSAGE,
  EMPTY_TITLE_MESSAGE,
  NOTHING_ASKED_MESSAGE,
  NOTHING_TO_SAVE_MESSAGE,
  NOT_A_SET_MESSAGE,
  NO_CHANGE_MESSAGE,
  NO_PLACEMENT_MESSAGE,
  PARTLY_SAVED_MESSAGE,
  SAVED_SET_MESSAGE,
  SAVE_CHECK_BUDGET_MS,
  TOO_MANY_ACTIONS_MESSAGE,
  UNKNOWN_HANDLE_MESSAGE,
  UNKNOWN_INSERT_MESSAGE,
  UNKNOWN_SET_MESSAGE,
  UNLINK_REFUSED_MESSAGE,
  noTypeMessage,
} from "./setUpReconcile";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo941_reconcile", role: "admin" };
const NOW = 1_700_000_000_000;

const fake = vi.hoisted(() => ({
  result: null as unknown,
  calls: [] as unknown[],
  throws: false,
}));

/** The marketplace fetch is not under test: it answers what the test says and records what it was asked. */
vi.mock("./setReconciliation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./setReconciliation")>();
  const { action } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    fetchRawOptions: action({
      args: {
        level: v.any(),
        parentId: v.optional(v.any()),
        parentFilters: v.optional(v.any()),
        baseSlPrefix: v.optional(v.any()),
        waitKey: v.optional(v.any()),
      },
      returns: v.any(),
      handler: async (_ctx, args) => {
        fake.calls.push(args);
        if (fake.throws) throw new Error("https://bsc.example/secret-path failed with token abc123");
        return fake.result;
      },
    }),
  };
});

/**
 * A link going stale between the preflight and the main store: when `afterPlaced` is set, the confirm's
 * store answers the placed commit for real, then refuses any later call as the unlink refusal does.
 */
const confirmHook = vi.hoisted(() => ({ refuseMainStore: false }));
vi.mock("./lib/reconcile/planVariantSync", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/reconcile/planVariantSync")>();
  const { ConvexError } = await import("convex/values");
  return {
    ...actual,
    runReconcileConfirm: ((store: Parameters<typeof actual.runReconcileConfirm>[0], plan: Parameters<typeof actual.runReconcileConfirm>[1], progress: Parameters<typeof actual.runReconcileConfirm>[2]) => {
      if (!confirmHook.refuseMainStore) return actual.runReconcileConfirm(store, plan, progress);
      const guarded: typeof store = async (args) => {
        if (progress?.placedCommitted) throw new ConvexError({ code: "RECONCILE_UNLINK_REFUSED", total: 1, unlinked: [] });
        return store(args);
      };
      return actual.runReconcileConfirm(guarded, plan, progress);
    }) as typeof actual.runReconcileConfirm,
  };
});

/**
 * NEO-325: the Base check's marketplace probes are faked the same way. `signature` is what the saved Base reads
 * as (`noBase`: the check is off, as for a set with no usable Base); `bsc` / `sl` answer per marketplace id.
 */
const probe = vi.hoisted(() => ({
  signature: { status: "noBase" } as unknown,
  /** id -> the set's non-variation card count and first card. */
  sets: new Map<string, { count: number; first: { cardNumber: string; cardName: string; players: string[] } }>(),
  /** id -> a failure kind (the probe could not answer). */
  failed: new Map<string, string>(),
  /** Each SportLots first-page call moves the faked clock on by this much (0: it does not). */
  jumpMs: 0,
  offsetMs: 0,
  calls: { signature: 0, bsc: [] as string[][], slFirst: [] as string[][], slCount: [] as string[][] },
}));

vi.mock("./baseMatchProbe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./baseMatchProbe")>();
  const { action, query } = await import("./_generated/server");
  const { v } = await import("convex/values");
  const answer = (id: string) => {
    const kind = probe.failed.get(id);
    if (kind) return { id, status: "failed" as const, kind };
    const set = probe.sets.get(id);
    return set ? { id, status: "ok" as const, ...set } : { id, status: "failed" as const, kind: "unknown" };
  };
  return {
    ...actual,
    getBaseSignatureForVariantType: query({
      args: { variantTypeId: v.any() },
      returns: v.any(),
      handler: async () => {
        probe.calls.signature++;
        return probe.signature;
      },
    }),
    probeBscSets: action({
      args: { variantTypeId: v.any(), variantNameIds: v.array(v.string()), waitKey: v.optional(v.string()) },
      returns: v.any(),
      handler: async (_ctx, args) => {
        probe.calls.bsc.push(args.variantNameIds);
        return args.variantNameIds.map(answer);
      },
    }),
  };
});

/** SportLots' own pages are the other marketplace call: `probeSlListcardsBatch` answers per id from `probe.sets`. */
vi.mock("./adapters/sportlots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./adapters/sportlots")>();
  const { internalAction } = await import("./_generated/server");
  const { v } = await import("convex/values");
  return {
    ...actual,
    probeSlListcardsBatch: internalAction({
      args: { setIds: v.array(v.string()), mode: v.union(v.literal("firstPage"), v.literal("count")), cacheSetId: v.optional(v.any()) },
      returns: v.any(),
      handler: async (_ctx, args) => {
        (args.mode === "firstPage" ? probe.calls.slFirst : probe.calls.slCount).push(args.setIds);
        if (args.mode === "firstPage") probe.offsetMs += probe.jumpMs;
        return args.setIds.map((id) => {
          const kind = probe.failed.get(id);
          if (kind) return { id, status: "failed", kind };
          const set = probe.sets.get(id);
          if (!set) return { id, status: "failed", kind: "unknown" };
          return { id, status: "ok", first: set.first, rows: set.count, nonVariationRows: set.count, pages: 1 };
        });
      },
    }),
  };
});

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;
type Item = { value: string; platformValue: string };

// Every marketplace id in the fixtures. None may appear in anything an agent reads.
const IDS = {
  bscRefractor: "bsc-id-refractor-7731",
  bscGold: "bsc-id-gold-7732",
  bscPurple: "bsc-id-purple-7733",
  slRefractor: "9005521001",
  slPurple: "9005522002",
};
const BSC_REFRACTOR: Item = { value: "Refractor", platformValue: IDS.bscRefractor };
const BSC_GOLD: Item = { value: "Gold", platformValue: IDS.bscGold };
const BSC_PURPLE: Item = { value: "Purple", platformValue: IDS.bscPurple };
const SL_REFRACTOR: Item = { value: "Topps Chrome Refractor", platformValue: IDS.slRefractor };
const SL_PURPLE: Item = { value: "Topps Chrome Purple", platformValue: IDS.slPurple };

function raw(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    bscOptions: [],
    slOptions: [],
    autoMatched: [],
    unmatchedBsc: [],
    unmatchedSl: [],
    slCandidates: [],
    errors: [],
    message: "",
    skippedSides: [],
    pausedSides: [],
    twinIds: { bsc: [], sportlots: [] },
    ...overrides,
  };
}

/** Both sides answer: Refractor is paired by the reconciler, Gold (BSC) and Purple (SL) are not. */
const TWO_SIDED = () =>
  raw({
    bscOptions: [BSC_REFRACTOR, BSC_GOLD],
    slOptions: [SL_REFRACTOR, SL_PURPLE],
    autoMatched: [{ displayName: "Refractor", bsc: BSC_REFRACTOR, sl: SL_REFRACTOR, confidence: 0.92 }],
    unmatchedBsc: [BSC_GOLD],
    unmatchedSl: [SL_PURPLE],
  });

/** BSC answers, SportLots answers empty and was reached: the form stores this by itself. */
const ONE_SIDED = (items: Item[] = [BSC_REFRACTOR, BSC_GOLD]) =>
  raw({ bscOptions: items, unmatchedBsc: items });

async function seed(t: T, { insertType = true, parallelType = false } = {}) {
  return t.run(async (ctx) => {
    const row = async (
      level: "sport" | "year" | "manufacturer" | "setName" | "variantType" | "insert",
      value: string,
      parentId?: SO,
      extra: Record<string, unknown> = {},
    ) =>
      ctx.db.insert("selectorOptions", {
        level,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: NOW,
        ...extra,
      });
    // Both marketplaces can be asked about this chain, so the store may unlink on either side.
    const sport = await row("sport", "Baseball", undefined, {
      platformData: { bsc: { b0: "baseball" }, sportlots: { s0: "BB" } },
    });
    const year = await row("year", "2026", sport, {
      platformData: { bsc: { b0: "2026" }, sportlots: { s0: "2026" } },
    });
    const mfr = await row("manufacturer", "Topps", year, { platformData: { sportlots: { s0: "topps" } } });
    const set = await row("setName", "Topps Chrome", mfr, {
      subtreeCardCount: 0,
      platformData: { bsc: { b0: "topps-chrome" } },
    });
    const base = await row("variantType", "Base", set);
    const variantAxis = (id: string) => ({
      platformData: { bsc: { b0: id } },
      platformFacets: { bsc: { b0: "variant" } },
    });
    const inserts = insertType ? await row("variantType", "Inserts", set, variantAxis("insert")) : undefined;
    const parallels = parallelType ? await row("variantType", "Parallels", set, variantAxis("parallel")) : undefined;
    await ctx.db.patch(set, {
      children: [base, ...(inserts ? [inserts] : []), ...(parallels ? [parallels] : [])],
    });
    return { set, base, inserts: inserts as SO, parallels: parallels as SO };
  });
}

const rowsUnder = (t: T, parentId: SO) =>
  t.run(async (ctx) =>
    ctx.db
      .query("selectorOptions")
      .withIndex("by_parent", (q) => q.eq("parentId", parentId))
      .collect(),
  );

const everything = (t: T) => t.run(async (ctx) => ctx.db.query("selectorOptions").collect());

beforeEach(() => {
  probe.signature = { status: "noBase" };
  probe.sets = new Map();
  probe.failed = new Map();
  probe.jumpMs = 0;
  probe.offsetMs = 0;
  probe.calls = { signature: 0, bsc: [], slFirst: [], slCount: [] };
  fake.result = ONE_SIDED();
  fake.calls = [];
  fake.throws = false;
  vi.spyOn(console, "log").mockImplementation(() => {});
});

const asAdmin = (t: T) => t.withIdentity(ADMIN);

/** B4: nothing an agent reads carries a marketplace id. */
function expectNoMarketplaceId(out: unknown) {
  const text = JSON.stringify(out);
  for (const id of Object.values(IDS)) expect(text).not.toContain(id);
}

type Opts = Awaited<ReturnType<typeof callOptions>>;
async function callOptions(t: T, setId: SO, which: "inserts" | "parallels" = "inserts", showAll?: boolean) {
  const out = await asAdmin(t).action(api.setUpReconcile.options, { setId, which, ...(showAll ? { showAll } : {}) });
  expectNoMarketplaceId(out);
  return out;
}
const dialogOf = (out: Opts) => {
  if (!out.ok || !("dialog" in out) || !out.dialog) throw new Error(`no dialog: ${JSON.stringify(out)}`);
  return out.dialog;
};
const handleOfName = (items: Array<{ name: string; handle: string }>, name: string) => {
  const hit = items.find((i) => i.name === name);
  if (!hit) throw new Error(`no ${name} in ${JSON.stringify(items)}`);
  return hit.handle;
};

async function save(
  t: T,
  setId: SO,
  rest: {
    which?: "inserts" | "parallels";
    accept?: boolean;
    actions?: Array<Record<string, unknown>>;
    dryRun?: boolean;
  },
) {
  const out = await asAdmin(t).action(api.setUpReconcile.save, {
    setId,
    which: rest.which ?? "inserts",
    ...(rest.accept !== undefined ? { accept: rest.accept } : {}),
    ...(rest.actions !== undefined ? { actions: rest.actions as never } : {}),
    ...(rest.dryRun !== undefined ? { dryRun: rest.dryRun } : {}),
  });
  expectNoMarketplaceId(out);
  return out;
}

describe("options", () => {
  test("asks the marketplaces as VariantForm does: the Inserts type, its chain, no wait key", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    await callOptions(t, w.set);
    expect(fake.calls).toEqual([
      {
        level: "insert",
        parentId: w.inserts,
        parentFilters: {
          sport: "Baseball",
          year: "2026",
          manufacturer: "Topps",
          setName: "Topps Chrome",
          variantType: "Inserts",
        },
      },
    ]);
  });

  test("two sides: the dialog opens on the reconciler's pair, with the rest pending, all as handles", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    const out = await callOptions(t, w.set);
    if (!out.ok || out.kind !== "open") throw new Error(JSON.stringify(out));
    const d = out.dialog;
    expect(d.reason).toBe("bothSides");
    expect(d.sets.map((s) => [s.title, s.saved, s.links.bsc.map((i) => i.name), s.links.sportlots.map((i) => i.name)])).toEqual([
      ["Refractor", false, ["Refractor"], ["Topps Chrome Refractor"]],
    ]);
    expect(d.pending.bsc.map((i) => i.name)).toEqual(["Gold"]);
    // SportLots lists every variant type's sets: only names that open with this set's are listed.
    expect(d.pending.sportlots.map((i) => i.name)).toEqual(["Topps Chrome Purple"]);
    for (const h of [
      d.sets[0].handle,
      d.sets[0].links.bsc[0].handle,
      d.pending.bsc[0].handle,
      d.pending.sportlots[0].handle,
    ]) {
      expect(h).toMatch(HANDLE_SHAPE);
    }
    expect(d.hiddenSources).toEqual([]);
  });

  test("showAll lists the SportLots names of other sets, as the dialog's Show all does", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = raw({
      ...TWO_SIDED(),
      slOptions: [SL_REFRACTOR, SL_PURPLE, { value: "1999 Pinnacle Museum", platformValue: "sl-id-other-1" }],
      unmatchedSl: [SL_PURPLE, { value: "1999 Pinnacle Museum", platformValue: "sl-id-other-1" }],
    });
    const normal = dialogOf(await callOptions(t, w.set));
    expect(normal.pending.sportlots.map((i) => i.name)).toEqual(["Topps Chrome Purple"]);
    expect(normal.notListed.sportlots).toBe(1);
    const all = dialogOf(await callOptions(t, w.set, "inserts", true));
    expect(all.pending.sportlots.map((i) => i.name).sort()).toEqual(["1999 Pinnacle Museum", "Topps Chrome Purple"]);
  });

  test("one side: the form stores it as it is, so options says so and lists what it would store", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const out = await callOptions(t, w.set);
    if (!out.ok || out.kind !== "store") throw new Error(JSON.stringify(out));
    expect(out.items.map((i) => [i.name, i.source])).toEqual([
      ["Refractor", "bsc"],
      ["Gold", "bsc"],
    ]);
    expect(out.stored).toBe(false);
    expect(out.dialog).toBeUndefined();
    // options never writes.
    expect(await rowsUnder(t, w.inserts)).toEqual([]);
  });

  test("a failed side blocks with our words, never the adapter's", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = raw({ success: false, errors: [{ platform: "bsc", message: "boom https://bsc.example/x token=zzz" }] });
    const out = await callOptions(t, w.set);
    if (!out.ok || out.kind !== "blocked") throw new Error(JSON.stringify(out));
    expect(out.message).toMatch(/^Sync failed: could not load variants/);
    expect(JSON.stringify(out)).not.toMatch(/bsc\.example|token=zzz/);
  });

  test("a fetch that throws is refused without its text", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.throws = true;
    const out = await callOptions(t, w.set);
    expect(out).toEqual({ ok: false, message: "Sync failed: could not load variants. Nothing was changed." });
  });

  test("nothing came back and nothing failed: idle", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = raw();
    const out = await callOptions(t, w.set);
    expect(out).toMatchObject({ ok: true, kind: "idle" });
  });

  test("a set that is not a set, and a set with no such type, are refused", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { insertType: false });
    expect(await callOptions(t, w.base)).toEqual({ ok: false, message: NOT_A_SET_MESSAGE });
    expect(await callOptions(t, w.set)).toEqual({ ok: false, message: noTypeMessage("inserts") });
    expect(await callOptions(t, w.set, "parallels")).toEqual({ ok: false, message: noTypeMessage("parallels") });
  });

  test("once stored, a clean one-sided fetch shows the saved rows in the dialog, as the wizard does", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const first = await save(t, w.set, { accept: true });
    expect(first).toMatchObject({ ok: true, wrote: true, kind: "stored" });
    const out = await callOptions(t, w.set);
    if (!out.ok || out.kind !== "store") throw new Error(JSON.stringify(out));
    expect(out.stored).toBe(true);
    const d = dialogOf(out);
    expect(d.reason).toBe("afterStore");
    expect(d.sets.map((s) => [s.title, s.saved])).toEqual([
      ["Refractor", true],
      ["Gold", true],
    ]);
  });
});

describe("save: accept", () => {
  test("stores the fetch as it is, through the real store, and says what it stored", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const out = await save(t, w.set, { accept: true });
    if (!out.ok) throw new Error(out.message);
    expect(out).toMatchObject({ dryRun: false, wrote: true, kind: "stored", unfinished: false, storedCount: 2 });
    expect(out.sets.map((s) => s.name).sort()).toEqual(["Gold", "Refractor"]);
    const rows = await rowsUnder(t, w.inserts);
    expect(rows.map((r) => r.value).sort()).toEqual(["Gold", "Refractor"]);
    // Again: the same list re-matches by id and writes nothing new.
    const again = await save(t, w.set, { accept: true });
    expect(again).toMatchObject({ ok: true, wrote: true, storedCount: 2 });
    expect((await rowsUnder(t, w.inserts)).length).toBe(2);
  });

  test("a dry run says what would be stored and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const before = await everything(t);
    const out = await save(t, w.set, { accept: true, dryRun: true });
    if (!out.ok) throw new Error(out.message);
    expect(out).toMatchObject({ dryRun: true, wrote: false, kind: "stored" });
    expect(out.sets.map((s) => s.name).sort()).toEqual(["Gold", "Refractor"]);
    expect(await everything(t)).toEqual(before);
  });

  test("a fetch that needs the operator's choices is not stored by accept", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    expect(await save(t, w.set, { accept: true })).toEqual({ ok: false, message: ACCEPT_NEEDS_OPEN_MESSAGE });
  });

  test("a fetch with nothing to store writes nothing and says so", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = raw();
    expect(await save(t, w.set, { accept: true })).toMatchObject({ ok: true, wrote: false, kind: "idle" });
  });
});

describe("save: actions", () => {
  test("an empty list saves the dialog as it opens: the reconciler's pair, nothing else", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    const out = await save(t, w.set, { actions: [] });
    if (!out.ok) throw new Error(out.message);
    expect(out).toMatchObject({ wrote: true, kind: "confirmed", unfinished: false });
    expect(out.sets).toEqual([{ name: "Refractor", saved: false, links: { bsc: 1, sportlots: 1, checklist: 0 } }]);
    const rows = await rowsUnder(t, w.inserts);
    expect(rows.map((r) => r.value)).toEqual(["Refractor"]);
    const platformData = rows[0].platformData as { bsc?: Record<string, string>; sportlots?: Record<string, string> };
    expect(Object.values(platformData.bsc ?? {})).toEqual([IDS.bscRefractor]);
    expect(Object.values(platformData.sportlots ?? {})).toEqual([IDS.slRefractor]);
  });

  test("promotes, pairs and renames through handles; a set an earlier action made is named newSet", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    const d = dialogOf(await callOptions(t, w.set));
    const gold = { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") };
    const purple = { source: "sportlots", handle: handleOfName(d.pending.sportlots, "Topps Chrome Purple") };
    const out = await save(t, w.set, {
      actions: [
        { type: "PROMOTE_PAIR", a: gold, b: purple },
        { type: "RENAME", set: { newSet: 1 }, title: "  Gold​ Purple  " },
        { type: "UPDATE_METADATA", set: { newSet: 1 }, cardNumberPrefix: "GP-" },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.sets.map((s) => s.name)).toEqual(["Refractor", "Gold Purple"]);
    const rows = await rowsUnder(t, w.inserts);
    expect(rows.map((r) => r.value).sort()).toEqual(["Gold Purple", "Refractor"]);
    const made = rows.find((r) => r.value === "Gold Purple");
    expect(made?.metadata).toEqual({ cardNumberPrefix: "GP-" });
  });

  test("ATTACH joins a pending item to a set; DISBAND of a set made here returns its items", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    const d = dialogOf(await callOptions(t, w.set));
    const out = await save(t, w.set, {
      dryRun: true,
      actions: [
        { type: "ATTACH", set: { handle: d.sets[0].handle }, item: { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") } },
        { type: "PROMOTE_SOLO", item: { source: "sportlots", handle: handleOfName(d.pending.sportlots, "Topps Chrome Purple") } },
        { type: "DISBAND", set: { newSet: 1 } },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals).toEqual([]);
    expect(out.sets).toEqual([{ name: "Refractor", saved: false, links: { bsc: 2, sportlots: 1, checklist: 0 } }]);
  });

  test("an unknown handle is refused and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    const before = await everything(t);
    const out = await save(t, w.set, {
      actions: [{ type: "PROMOTE_SOLO", item: { source: "bsc", handle: "h_0123456789ab" } }],
    });
    expect(out).toEqual({
      ok: false,
      message: `Nothing was saved. Action 1: ${UNKNOWN_HANDLE_MESSAGE}`,
    });
    expect(await everything(t)).toEqual(before);
    expect(fake.calls.length).toBe(1);
  });

  test("a handle for one source is not a handle for another, and not one from another set", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t);
    fake.result = TWO_SIDED();
    const d = dialogOf(await callOptions(t, a.set));
    const gold = handleOfName(d.pending.bsc, "Gold");
    const wrongSource = await save(t, a.set, {
      dryRun: true,
      actions: [{ type: "PROMOTE_SOLO", item: { source: "sportlots", handle: gold } }],
    });
    if (!wrongSource.ok) throw new Error(wrongSource.message);
    expect(wrongSource.refusals).toEqual([{ index: 0, message: UNKNOWN_HANDLE_MESSAGE }]);
    // The same marketplace data under a second set hashes to different handles.
    const b = await seed(t);
    const d2 = dialogOf(await callOptions(t, b.set));
    expect(handleOfName(d2.pending.bsc, "Gold")).not.toBe(gold);
    const other = await save(t, b.set, {
      dryRun: true,
      actions: [{ type: "PROMOTE_SOLO", item: { source: "bsc", handle: gold } }],
    });
    if (!other.ok) throw new Error(other.message);
    expect(other.refusals).toEqual([{ index: 0, message: UNKNOWN_HANDLE_MESSAGE }]);
  });

  test("an unknown set, an empty title and an action that changes nothing are refused", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    const d = dialogOf(await callOptions(t, w.set));
    const out = await save(t, w.set, {
      dryRun: true,
      actions: [
        { type: "RENAME", set: { handle: "h_0123456789ab" }, title: "X" },
        { type: "RENAME", set: { newSet: 1 }, title: "X" },
        { type: "RENAME", set: { handle: d.sets[0].handle }, title: " ​ " },
        // Refractor already holds its BSC item.
        { type: "ATTACH", set: { handle: d.sets[0].handle }, item: { source: "bsc", handle: d.sets[0].links.bsc[0].handle } },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals).toEqual([
      { index: 0, message: UNKNOWN_SET_MESSAGE },
      { index: 1, message: UNKNOWN_SET_MESSAGE },
      { index: 2, message: EMPTY_TITLE_MESSAGE },
      // The item is a link the set already holds: the dialog's resolveItem finds it, and the reducer changes nothing.
      { index: 3, message: NO_CHANGE_MESSAGE },
    ]);
  });

  test("a dry run reports every refusal at once and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    const before = await everything(t);
    const d = dialogOf(await callOptions(t, w.set));
    const out = await save(t, w.set, {
      dryRun: true,
      actions: [
        { type: "PROMOTE_SOLO", item: { source: "bsc", handle: "h_0123456789ab" } },
        // Two sets both called Refractor: the dialog blocks Save on it.
        { type: "PROMOTE_SOLO", item: { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") } },
        { type: "RENAME", set: { newSet: 1 }, title: "Refractor" },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out).toMatchObject({ dryRun: true, wrote: false });
    expect(out.refusals.map((r) => r.index)).toEqual([0, undefined]);
    expect(out.refusals[1].message).toMatch(/Two sets are both named “Refractor”/);
    expect(await everything(t)).toEqual(before);
  });

  test("saving with no set ready is refused, as the dialog's Save is disabled", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = raw({ bscOptions: [BSC_GOLD], slOptions: [SL_PURPLE], unmatchedBsc: [BSC_GOLD], unmatchedSl: [SL_PURPLE] });
    const out = await save(t, w.set, { actions: [] });
    expect(out).toEqual({ ok: false, message: `Nothing was saved. ${NOTHING_TO_SAVE_MESSAGE}` });
  });

  test("only one of accept and actions, and not too many actions", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    expect(await save(t, w.set, { accept: true, actions: [] })).toEqual({ ok: false, message: BOTH_ASKED_MESSAGE });
    expect(await save(t, w.set, {})).toEqual({ ok: false, message: NOTHING_ASKED_MESSAGE });
    const many = Array.from({ length: 201 }, () => ({ type: "DISBAND", set: { newSet: 1 } }));
    expect(await save(t, w.set, { actions: many })).toEqual({ ok: false, message: TOO_MANY_ACTIONS_MESSAGE });
    // None of these asked a marketplace anything.
    expect(fake.calls.length).toBe(0);
  });

  test("a fetch the form stores by itself has no dialog to replay before it is stored", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    expect(await save(t, w.set, { actions: [] })).toEqual({ ok: false, message: ACTIONS_NEED_STORE_MESSAGE });
  });

  test("a stored one-sided fetch can be edited in the dialog the wizard shows: a rename keeps the row", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await save(t, w.set, { accept: true });
    const before = await rowsUnder(t, w.inserts);
    const d = dialogOf(await callOptions(t, w.set));
    const refractor = d.sets.find((s) => s.title === "Refractor");
    const out = await save(t, w.set, {
      actions: [{ type: "RENAME", set: { handle: refractor?.handle }, title: "Refractors" }],
    });
    if (!out.ok) throw new Error(out.message);
    const rows = await rowsUnder(t, w.inserts);
    expect(rows.map((r) => r.value).sort()).toEqual(["Gold", "Refractors"]);
    // The same row, renamed: its id survives.
    expect(rows.find((r) => r.value === "Refractors")?._id).toBe(before.find((r) => r.value === "Refractor")?._id);
  });
});

describe("typed values and hidden columns", () => {
  test("a title and a card prefix are cleaned and capped", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    const d = dialogOf(await callOptions(t, w.set));
    const out = await save(t, w.set, {
      dryRun: true,
      actions: [
        { type: "RENAME", set: { handle: d.sets[0].handle }, title: "x".repeat(201) },
        { type: "UPDATE_METADATA", set: { handle: d.sets[0].handle }, cardNumberPrefix: "p".repeat(41) },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals.map((r) => r.index)).toEqual([0, 1]);
  });

  test("a paused SportLots hides its Pending column, as the dialog does while it is paused", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    vi.stubEnv("NEONBINDER_PAUSED_PLATFORMS", "sportlots");
    try {
      const d = dialogOf(await callOptions(t, w.set));
      expect(d.hiddenSources).toEqual(["sportlots"]);
      expect(d.pending.sportlots).toEqual([]);
      expect(d.pending.bsc.map((i) => i.name)).toEqual(["Gold"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("save: nothing is detached (D7, invariant 5)", () => {
  /** A saved set holding both ids, and Gold and Purple still pending. */
  async function savedPair(t: T) {
    const w = await seed(t);
    fake.result = TWO_SIDED();
    await save(t, w.set, { actions: [] });
    const d = dialogOf(await callOptions(t, w.set));
    return { w, d, saved: d.sets.find((s) => s.title === "Refractor")! };
  }

  test("a saved set comes back as saved, and DETACH and DISBAND on it are refused", async () => {
    const t = convexTest(schema, modules);
    const { w, saved } = await savedPair(t);
    expect(saved.saved).toBe(true);
    const before = await everything(t);
    const out = await save(t, w.set, {
      actions: [
        { type: "DETACH", set: { handle: saved.handle }, item: { source: "sportlots", handle: saved.links.sportlots[0].handle } },
        { type: "DISBAND", set: { handle: saved.handle } },
      ],
    });
    expect(out).toEqual({
      ok: false,
      message: `Nothing was saved. Action 1: ${SAVED_SET_MESSAGE} Action 2: ${SAVED_SET_MESSAGE}`,
    });
    expect(await everything(t)).toEqual(before);
  });

  test("a set made in this save can be taken apart: nothing saved is detached", async () => {
    const t = convexTest(schema, modules);
    const { w, d } = await savedPair(t);
    const out = await save(t, w.set, {
      dryRun: true,
      actions: [
        { type: "PROMOTE_PAIR", a: { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") }, b: { source: "sportlots", handle: handleOfName(d.pending.sportlots, "Topps Chrome Purple") } },
        { type: "DETACH", set: { newSet: 1 }, item: { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") } },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals).toEqual([]);
    // The pair kept the BSC name it started with; only its SportLots link is left.
    expect(out.sets.map((s) => [s.name, s.links.bsc, s.links.sportlots])).toEqual([
      ["Refractor", 1, 1],
      ["Gold", 0, 1],
    ]);
  });

  /** The saved row holds Gold; the marketplace has stopped listing it and lists a new one. */
  async function goldGone(t: T) {
    const w = await seed(t);
    await save(t, w.set, { accept: true });
    fake.result = ONE_SIDED([BSC_REFRACTOR, BSC_PURPLE]);
    return w;
  }

  test("an accept that would take a stale link off a saved row is refused, and the new row is not written either", async () => {
    const t = convexTest(schema, modules);
    const w = await goldGone(t);
    const before = await everything(t);
    const out = await save(t, w.set, { accept: true });
    expect(out).toEqual({ ok: false, message: UNLINK_REFUSED_MESSAGE });
    // Purple would have been inserted on the same page: the refusal rolled it back.
    expect(await everything(t)).toEqual(before);
    expect((await rowsUnder(t, w.inserts)).map((r) => r.value).sort()).toEqual(["Gold", "Refractor"]);
  });

  test("a dialog save is refused the same way", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    await save(t, w.set, { actions: [] });
    // SportLots stops listing Refractor and lists nothing in its place.
    fake.result = raw({
      bscOptions: [BSC_REFRACTOR, BSC_GOLD],
      slOptions: [SL_PURPLE],
      unmatchedBsc: [BSC_REFRACTOR, BSC_GOLD],
      unmatchedSl: [SL_PURPLE],
    });
    const before = await everything(t);
    const out = await save(t, w.set, { actions: [] });
    expect(out).toEqual({ ok: false, message: UNLINK_REFUSED_MESSAGE });
    expect(await everything(t)).toEqual(before);
  });

  test("storeReconciledOptions with refuseUnlink throws before the write pass; without it the same call unlinks", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await save(t, w.set, { accept: true });
    const before = await everything(t);
    const call = (refuseUnlink: boolean) =>
      asAdmin(t).mutation(api.setReconciliation.storeReconciledOptions, {
        level: "insert",
        parentId: w.inserts,
        // A new item beside the saved Refractor, and Gold missing from what the marketplace returned.
        reconciledItems: [
          { value: "Refractor", platformData: { bsc: [IDS.bscRefractor] }, metadata: undefined },
          { value: "Purple", platformData: { bsc: [IDS.bscPurple] }, metadata: undefined },
        ],
        coveredSides: ["bsc", "sportlots"],
        returnedIds: { bsc: [IDS.bscRefractor, IDS.bscPurple], sportlots: [] },
        ...(refuseUnlink ? { refuseUnlink: true } : {}),
      });
    const error = await call(true).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConvexError);
    const data = (error as ConvexError<{ code: string; total: number; unlinked: Array<{ value: string; side: string }> }>).data;
    expect(data).toEqual({ code: RECONCILE_UNLINK_REFUSED, total: 1, unlinked: [{ value: "Gold", side: "bsc" }] });
    expect(await everything(t)).toEqual(before);

    const result = await call(false);
    expect(result.unlinked.map((u) => u.value)).toEqual(["Gold"]);
    expect((await rowsUnder(t, w.inserts)).map((r) => r.value).sort()).toEqual(["Gold", "Purple", "Refractor"]);
  });

  test("refuseUnlink lets a call with nothing stale through", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const result = await asAdmin(t).mutation(api.setReconciliation.storeReconciledOptions, {
      level: "insert",
      parentId: w.inserts,
      reconciledItems: [{ value: "Gold", platformData: { bsc: [IDS.bscGold] }, metadata: undefined }],
      coveredSides: ["bsc", "sportlots"],
      returnedIds: { bsc: [IDS.bscGold], sportlots: [] },
      refuseUnlink: true,
    });
    expect(result.success).toBe(true);
    expect((await rowsUnder(t, w.inserts)).map((r) => r.value)).toEqual(["Gold"]);
  });
});

describe("save: placement (Parallels, with an Insert type)", () => {
  async function parallelsWorld(t: T) {
    const w = await seed(t, { parallelType: true });
    const joinable = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Autographs",
        parentId: w.inserts,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      }),
    );
    fake.result = TWO_SIDED();
    return { ...w, joinable };
  }

  test("options offers the inserts a parallel can join", async () => {
    const t = convexTest(schema, modules);
    const w = await parallelsWorld(t);
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    expect(d.placement).toEqual({ inserts: [{ insertId: w.joinable, title: "Autographs" }] });
    // Inserts have no such control.
    const inserts = dialogOf(await callOptions(t, w.set, "inserts"));
    expect(inserts.placement).toBeUndefined();
  });

  test("an unsaved set can be filed as a new insert or into an offered insert", async () => {
    const t = convexTest(schema, modules);
    const w = await parallelsWorld(t);
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    const out = await save(t, w.set, {
      which: "parallels",
      dryRun: true,
      actions: [
        { type: "PLACE", set: { handle: d.sets[0].handle }, placement: { kind: "joinInsert", insertId: w.joinable } },
        { type: "PROMOTE_SOLO", item: { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") } },
        { type: "PLACE", set: { newSet: 1 }, placement: { kind: "newInsert" } },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals).toEqual([]);
    expect(out.sets.map((s) => [s.name, s.placement])).toEqual([
      ["Refractor", "joinInsert"],
      ["Gold", "newInsert"],
    ]);
  });

  test("an insert the control does not offer, and a placement where there is no control, are refused", async () => {
    const t = convexTest(schema, modules);
    const w = await parallelsWorld(t);
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    const out = await save(t, w.set, {
      which: "parallels",
      dryRun: true,
      actions: [{ type: "PLACE", set: { handle: d.sets[0].handle }, placement: { kind: "joinInsert", insertId: w.base } }],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals).toEqual([{ index: 0, message: UNKNOWN_INSERT_MESSAGE }]);

    const noControl = await seed(t);
    fake.result = TWO_SIDED();
    const d2 = dialogOf(await callOptions(t, noControl.set, "inserts"));
    const refused = await save(t, noControl.set, {
      dryRun: true,
      actions: [{ type: "PLACE", set: { handle: d2.sets[0].handle }, placement: { kind: "newInsert" } }],
    });
    if (!refused.ok) throw new Error(refused.message);
    expect(refused.refusals).toEqual([{ index: 0, message: NO_PLACEMENT_MESSAGE }]);
  });
});

describe("save: only what the dialog offers is replayed (S1)", () => {
  /** Refractor is saved (both ids); Gold (BSC) and Purple (SL) are pending. */
  async function savedPair(t: T) {
    const w = await seed(t);
    fake.result = TWO_SIDED();
    await save(t, w.set, { actions: [] });
    const d = dialogOf(await callOptions(t, w.set));
    return { w, d, saved: d.sets.find((s) => s.title === "Refractor")! };
  }

  test("a link a saved set holds is not a Pending row for a solo or a Keep all: both are refused", async () => {
    const t = convexTest(schema, modules);
    const { w, saved } = await savedPair(t);
    const held = { source: "sportlots", handle: saved.links.sportlots[0].handle };
    const before = await everything(t);
    const out = await save(t, w.set, {
      dryRun: true,
      actions: [
        { type: "PROMOTE_SOLO", item: held },
        { type: "PROMOTE_SOLO_MANY", source: "sportlots", handles: [held.handle] },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals.filter((r) => r.index !== undefined)).toEqual([
      { index: 0, message: UNKNOWN_HANDLE_MESSAGE },
      { index: 1, message: UNKNOWN_HANDLE_MESSAGE },
    ]);
    expect(await everything(t)).toEqual(before);
  });

  test("a pair, a group and an attach resolve as the dialog's resolveItem: Pending, or a link of a current Ready set (Show mapped)", async () => {
    const t = convexTest(schema, modules);
    const { w, d, saved } = await savedPair(t);
    const held = { source: "sportlots", handle: saved.links.sportlots[0].handle };
    const gold = { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") };
    const before = await everything(t);
    // ATTACH of a Ready link onto another (new) set: one marketplace set backing two NB sets, the 1996 Score case.
    const attach = await save(t, w.set, {
      dryRun: true,
      actions: [
        { type: "PROMOTE_SOLO", item: gold },
        { type: "ATTACH", set: { newSet: 1 }, item: held },
      ],
    });
    if (!attach.ok) throw new Error(attach.message);
    expect(attach.refusals.filter((r) => r.index !== undefined)).toEqual([]);
    expect(attach.sets.map((s) => [s.name, s.links.sportlots])).toEqual([
      ["Refractor", 1],
      ["Gold", 1],
    ]);
    // A pair and a group take a Ready link too (the reducer, not the handle, decides what that does).
    const drags = await save(t, w.set, {
      dryRun: true,
      actions: [
        { type: "PROMOTE_PAIR", a: held, b: gold },
        { type: "PROMOTE_GROUP", items: [held, gold] },
      ],
    });
    if (!drags.ok) throw new Error(drags.message);
    expect(drags.refusals.filter((r) => r.message === UNKNOWN_HANDLE_MESSAGE)).toEqual([]);
    expect(await everything(t)).toEqual(before);
  });

  test("a real save of a pair that takes a saved set's Ready link is held back by the store: the saved row's links are unchanged", async () => {
    const t = convexTest(schema, modules);
    const { w, d, saved } = await savedPair(t);
    const held = { source: "sportlots", handle: saved.links.sportlots[0].handle };
    const gold = { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") };
    // The saved set also links a publisher checklist section, so "its checklist links" is a real assertion.
    const refractor = (await rowsUnder(t, w.inserts)).find((r) => r.value === "Refractor")!;
    await t.run(async (ctx) => {
      await ctx.db.insert("publishedChecklistLinks", {
        setId: w.set,
        selectorOptionId: refractor._id,
        sectionKey: "base",
        createdAt: NOW,
        createdByUserId: ADMIN.subject,
      });
    });
    const linksOf = (id: SO) =>
      t.run(async (ctx) =>
        ctx.db
          .query("publishedChecklistLinks")
          .withIndex("by_selector_option_and_key", (q) => q.eq("selectorOptionId", id))
          .collect(),
      );
    const rowBefore = (await rowsUnder(t, w.inserts)).find((r) => r.value === "Refractor")!;
    const linksBefore = await linksOf(refractor._id);
    const everythingBefore = await everything(t);
    expect(linksBefore).toHaveLength(1);

    // Not a dry run: this runs through to the real store, whose match pass sees the saved row first.
    const out = await save(t, w.set, { actions: [{ type: "PROMOTE_PAIR", a: held, b: gold }] });
    if (!out.ok) throw new Error(out.message);

    // The pair (named Gold, from the pending BSC item) is withheld: the saved Refractor row is already claimed by its own item.
    expect(out.holds?.withheldSiblings).toEqual([{ label: "Gold", reason: "idClaimedTwice" }]);
    expect(out.holds?.withheldSiblingsTotal).toBe(1);

    // The saved row is exactly as it was: platformData, primaryPlatformId and its checklist section links.
    const rowAfter = (await rowsUnder(t, w.inserts)).find((r) => r._id === refractor._id)!;
    expect(rowAfter.platformData).toEqual(rowBefore.platformData);
    expect(rowAfter.primaryPlatformId).toEqual(rowBefore.primaryPlatformId);
    expect(await linksOf(refractor._id)).toEqual(linksBefore);
    // And the pair wrote no row of its own: Gold was not created.
    expect((await rowsUnder(t, w.inserts)).map((r) => r.value)).toEqual(["Refractor"]);
    expect((await everything(t)).filter((r) => r.level === "insert")).toEqual(
      everythingBefore.filter((r) => r.level === "insert"),
    );
  });

  test("PROMOTE_SOLO_MANY takes only Pending items; an ATTACH onto the set that holds the link changes nothing; a solo of an item an earlier action moved is refused", async () => {
    const t = convexTest(schema, modules);
    const { w, d, saved } = await savedPair(t);
    const gold = handleOfName(d.pending.bsc, "Gold");
    const out = await save(t, w.set, {
      dryRun: true,
      actions: [
        { type: "PROMOTE_SOLO_MANY", source: "sportlots", handles: [saved.links.sportlots[0].handle] },
        { type: "ATTACH", set: { handle: saved.handle }, item: { source: "sportlots", handle: saved.links.sportlots[0].handle } },
        { type: "PROMOTE_SOLO", item: { source: "bsc", handle: gold } },
        { type: "PROMOTE_SOLO", item: { source: "bsc", handle: gold } },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals.filter((r) => r.index !== undefined)).toEqual([
      { index: 0, message: UNKNOWN_HANDLE_MESSAGE },
      { index: 1, message: NO_CHANGE_MESSAGE },
      { index: 3, message: UNKNOWN_HANDLE_MESSAGE },
    ]);
  });

  test("DETACH of an item the named set does not hold changes nothing and is said so", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = TWO_SIDED();
    const d = dialogOf(await callOptions(t, w.set));
    const out = await save(t, w.set, {
      dryRun: true,
      actions: [
        { type: "DETACH", set: { handle: d.sets[0].handle }, item: { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") } },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals.filter((r) => r.index !== undefined)).toEqual([{ index: 0, message: NO_CHANGE_MESSAGE }]);
  });

  test("a twin the dialog never lists gets no handle, and nothing resolves to one", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    // Two BSC sets share a name; both ids are in the fetch's full lists, one is already a Ready pair's link and
    // the other id is named only as a twin, listed nowhere else.
    fake.result = raw({
      ...TWO_SIDED(),
      twinIds: { bsc: [IDS.bscRefractor, "bsc-id-twin-only-9"], sportlots: ["sl-id-twin-only-9"] },
    });
    const out = await callOptions(t, w.set);
    const d = dialogOf(out);
    // Only the twin the dialog holds (Refractor's own link) has a handle; the twin-only ids have none.
    expect(d.twins.bsc).toHaveLength(1);
    expect(d.twins.sportlots).toHaveLength(0);
    expect(d.twins.bsc[0]).toBe(d.sets[0].links.bsc[0].handle);
    // And no handle the agent could invent resolves to a twin-only id.
    const { optionHandle } = await import("./lib/optionHandles");
    const forged = await optionHandle(String(w.set), "reconcileBsc", `${w.inserts}|bsc-id-twin-only-9`);
    const refused = await save(t, w.set, {
      dryRun: true,
      actions: [{ type: "PROMOTE_SOLO", item: { source: "bsc", handle: forged } }],
    });
    if (!refused.ok) throw new Error(refused.message);
    expect(refused.refusals.filter((r) => r.index !== undefined)).toEqual([{ index: 0, message: UNKNOWN_HANDLE_MESSAGE }]);
  });

  test("no output carries a raw marketplace id: options, preview and save, refusals included", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = raw({ ...TWO_SIDED(), twinIds: { bsc: [IDS.bscRefractor, "bsc-id-twin-only-9"], sportlots: [] } });
    const opened = await callOptions(t, w.set);
    const d = dialogOf(opened);
    const actions = [
      { type: "PROMOTE_SOLO", item: { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") } },
      { type: "PROMOTE_SOLO", item: { source: "sportlots", handle: handleOfName(d.pending.sportlots, "Topps Chrome Purple") } },
      { type: "PROMOTE_SOLO", item: { source: "bsc", handle: "h_0123456789ab" } },
    ];
    const preview = await save(t, w.set, { dryRun: true, actions });
    const refused = await save(t, w.set, { actions });
    const saved = await save(t, w.set, { actions: actions.slice(0, 2) });
    for (const out of [opened, preview, refused, saved]) {
      const text = JSON.stringify(out);
      for (const id of [...Object.values(IDS), "bsc-id-twin-only-9"]) expect(text).not.toContain(id);
    }
    expect(saved).toMatchObject({ ok: true, wrote: true });
  });
});

describe("save: a would-unlink is found before the placed sets are committed (S3)", () => {
  /** Parallels saved from a one-sided fetch (Refractor, Gold); then the marketplace stops listing Gold. */
  async function goldGoneWithPending(t: T) {
    const w = await seed(t, { parallelType: true });
    fake.result = ONE_SIDED([BSC_REFRACTOR, BSC_GOLD]);
    await save(t, w.set, { which: "parallels", accept: true });
    fake.result = raw({
      bscOptions: [BSC_REFRACTOR, BSC_PURPLE],
      slOptions: [SL_PURPLE],
      unmatchedBsc: [BSC_REFRACTOR, BSC_PURPLE],
      unmatchedSl: [SL_PURPLE],
    });
    return w;
  }

  const placeActions = (d: ReturnType<typeof dialogOf>) => [
    { type: "PROMOTE_SOLO", item: { source: "bsc", handle: handleOfName(d.pending.bsc, "Purple") } },
    { type: "PLACE", set: { newSet: 1 }, placement: { kind: "newInsert" } },
  ];

  test("PLACE plus a stale id: the save is refused with nothing committed, not 'Nothing was saved' after a placed commit", async () => {
    const t = convexTest(schema, modules);
    const w = await goldGoneWithPending(t);
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    const before = await everything(t);
    const out = await save(t, w.set, { which: "parallels", actions: placeActions(d) });
    expect(out).toEqual({ ok: false, message: `Nothing was saved. ${UNLINK_REFUSED_MESSAGE}` });
    // The placed insert (Purple, filed under Inserts) was never committed.
    expect(await everything(t)).toEqual(before);
    expect(await rowsUnder(t, w.inserts)).toEqual([]);
  });

  test("a dry run reports the same refusal, and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await goldGoneWithPending(t);
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    const before = await everything(t);
    const out = await save(t, w.set, { which: "parallels", dryRun: true, actions: placeActions(d) });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals).toEqual([{ index: undefined, message: UNLINK_REFUSED_MESSAGE }]);
    expect(out.message).toBe("Would refuse: 1 thing to fix.");
    expect(await everything(t)).toEqual(before);
  });

  test("with nothing stale, the same placement saves, and the partly-saved sentence is never used", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { parallelType: true });
    fake.result = TWO_SIDED();
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    const out = await save(t, w.set, {
      which: "parallels",
      actions: [
        { type: "PROMOTE_SOLO", item: { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") } },
        { type: "PLACE", set: { newSet: 1 }, placement: { kind: "newInsert" } },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.message).not.toBe(PARTLY_SAVED_MESSAGE);
    expect(out).toMatchObject({ wrote: true, kind: "confirmed" });
    expect((await rowsUnder(t, w.inserts)).map((r) => r.value)).toEqual(["Gold"]);
  });

  test("the main store refusing after the placed sets were committed says some were saved, not 'Nothing was saved'", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { parallelType: true });
    fake.result = TWO_SIDED();
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    confirmHook.refuseMainStore = true;
    try {
      const out = await save(t, w.set, {
        which: "parallels",
        actions: [
          { type: "PROMOTE_SOLO", item: { source: "bsc", handle: handleOfName(d.pending.bsc, "Gold") } },
          { type: "PLACE", set: { newSet: 1 }, placement: { kind: "newInsert" } },
        ],
      });
      expect(out).toEqual({ ok: false, message: PARTLY_SAVED_MESSAGE });
      expect(out.ok ? "" : out.message).not.toMatch(/Nothing was saved/);
    } finally {
      confirmHook.refuseMainStore = false;
    }
    // The placed insert is the part that was saved.
    expect((await rowsUnder(t, w.inserts)).map((r) => r.value)).toEqual(["Gold"]);
  });

  test("storeReconciledOptions with unlinkCheckOnly never writes: UNLINK_REFUSED when stale, CHECKED when not", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await save(t, w.set, { accept: true });
    const before = await everything(t);
    const call = (returned: string[]) =>
      asAdmin(t)
        .mutation(api.setReconciliation.storeReconciledOptions, {
          level: "insert",
          parentId: w.inserts,
          reconciledItems: [
            { value: "Refractor", platformData: { bsc: [IDS.bscRefractor] }, metadata: undefined },
            { value: "Purple", platformData: { bsc: [IDS.bscPurple] }, metadata: undefined },
          ],
          coveredSides: ["bsc", "sportlots"],
          returnedIds: { bsc: returned, sportlots: [] },
          refuseUnlink: true,
          unlinkCheckOnly: true,
        })
        .catch((e: unknown) => (e as ConvexError<{ code: string }>).data.code);
    expect(await call([IDS.bscRefractor, IDS.bscPurple])).toBe("RECONCILE_UNLINK_REFUSED");
    expect(await call([IDS.bscRefractor, IDS.bscPurple, IDS.bscGold])).toBe("RECONCILE_UNLINK_CHECKED");
    expect(await everything(t)).toEqual(before);
  });
});

describe("Reconcile Parallels: the Base check (NEO-325)", () => {
  const FIRST = { cardNumber: "1", cardName: "Mike Trout", players: ["Mike Trout"] };
  const SIGNATURE = {
    status: "ok",
    baseId: "base1",
    baseName: "Base",
    first: { cardNumber: "1", cardName: "Mike Trout", namesOnCard: ["Mike Trout"], isTeamCard: false },
    perSide: { bsc: 100, sportlots: 100 },
    cards: [],
  };

  /** Gold (BSC) matches the Base; Purple (BSC) is a different product; SL Purple matches. */
  async function world(t: T) {
    const w = await seed(t, { parallelType: true });
    fake.result = raw({
      bscOptions: [BSC_GOLD, BSC_PURPLE],
      slOptions: [SL_PURPLE, SL_REFRACTOR],
      unmatchedBsc: [BSC_GOLD, BSC_PURPLE],
      unmatchedSl: [SL_PURPLE, SL_REFRACTOR],
    });
    probe.signature = SIGNATURE;
    probe.sets.set(IDS.bscGold, { count: 100, first: FIRST });
    probe.sets.set(IDS.bscPurple, { count: 40, first: { cardNumber: "7", cardName: "Other Player", players: ["Other Player"] } });
    probe.sets.set(IDS.slPurple, { count: 100, first: FIRST });
    probe.sets.set(IDS.slRefractor, { count: 12, first: { cardNumber: "9", cardName: "Third Player", players: ["Third Player"] } });
    return w;
  }

  test("each pending marketplace set carries the dialog's verdict and reason; the mismatches are set aside, not listed", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    expect(d.pending.bsc.map((i) => [i.name, i.baseCheck?.verdict])).toEqual([["Gold", "match"]]);
    expect(d.pending.sportlots.map((i) => [i.name, i.baseCheck?.verdict])).toEqual([["Topps Chrome Purple", "match"]]);
    expect(d.setAside?.bsc.map((i) => [i.name, i.baseCheck?.verdict])).toEqual([["Purple", "mismatch"]]);
    expect(d.setAside?.sportlots.map((i) => [i.name, i.baseCheck?.verdict])).toEqual([["Topps Chrome Refractor", "mismatch"]]);
    // The reason is the dialog's own sentence for it.
    const { BASE_MATCH_COPY } = await import("../lib/cards/base-match");
    expect(d.setAside?.bsc[0].baseCheck?.reason).toContain(BASE_MATCH_COPY.mismatch("", "").slice(0, 6));
    expect(d.setAside?.bsc[0].baseCheck?.reason).toMatch(/Other Player/);
  });

  test("the verdicts equal the dialog's: the same data judged by lib/cards/base-match.ts", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    const { judgeAgainstBase } = await import("../lib/cards/base-match");
    const sig = SIGNATURE as Parameters<typeof judgeAgainstBase>[0];
    const bscMismatch = judgeAgainstBase(sig, "bsc", { status: "ok", first: { cardNumber: "7", cardName: "Other Player", players: ["Other Player"] }, count: 40 });
    const slMismatch = judgeAgainstBase(sig, "sportlots", { status: "ok", first: { cardNumber: "9", cardName: "Third Player", players: ["Third Player"] } });
    expect(d.setAside?.bsc[0].baseCheck).toEqual(bscMismatch);
    expect(d.setAside?.sportlots[0].baseCheck).toEqual(slMismatch);
    expect(d.pending.bsc[0].baseCheck).toEqual(judgeAgainstBase(sig, "bsc", { status: "ok", first: FIRST, count: 100 }));
  });

  test("a set that could not be probed is unverifiable and stays listed, never a mismatch", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    probe.failed.set(IDS.bscPurple, "timeout");
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    expect(d.pending.bsc.map((i) => [i.name, i.baseCheck?.verdict]).sort()).toEqual([
      ["Gold", "match"],
      ["Purple", "unverifiable"],
    ]);
    expect(d.setAside?.bsc).toEqual([]);
  });

  test("the check is off for Inserts, and off when the Base gives nothing to check against: nothing set aside, no probe", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const inserts = dialogOf(await callOptions(t, w.set, "inserts"));
    expect(inserts.setAside).toBeUndefined();
    expect(inserts.pending.bsc.every((i) => i.baseCheck === undefined)).toBe(true);
    expect([probe.calls.bsc, probe.calls.slFirst, probe.calls.slCount]).toEqual([[], [], []]);
    probe.signature = { status: "noBase" };
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    expect(d.setAside).toBeUndefined();
    expect(d.pending.bsc.map((i) => i.name).sort()).toEqual(["Gold", "Purple"]);
    expect(d.pending.bsc.every((i) => i.baseCheck === undefined)).toBe(true);
    expect([probe.calls.bsc, probe.calls.slFirst, probe.calls.slCount]).toEqual([[], [], []]);
  });

  test("batches as the dialog's queue does, and counts only the SportLots sets whose first card agreed", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    await callOptions(t, w.set, "parallels");
    // 2 BSC ids in one batch of at most 4; 2 SportLots ids in one first-page call of at most 32.
    expect(BSC_BATCH).toBe(4);
    expect(SL_FIRST_PAGE_BATCH).toBe(32);
    expect(SL_COUNT_BATCH).toBe(8);
    expect(probe.calls.bsc.map((b) => b.sort())).toEqual([[IDS.bscGold, IDS.bscPurple].sort()]);
    expect(probe.calls.slFirst.map((b) => b.sort())).toEqual([[IDS.slPurple, IDS.slRefractor].sort()]);
    // Only the SportLots set whose first card matched is counted (a wrong first card costs no count).
    expect(probe.calls.slCount).toEqual([[IDS.slPurple]]);
  });

  test("Keep all (PROMOTE_SOLO_MANY) leaves out the set-aside rows; a single PROMOTE_SOLO of one is still allowed", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    const gold = d.pending.bsc[0].handle;
    const purple = d.setAside!.bsc[0].handle;
    const keepAll = await save(t, w.set, {
      which: "parallels",
      dryRun: true,
      actions: [{ type: "PROMOTE_SOLO_MANY", source: "bsc", handles: [gold, purple] }],
    });
    if (!keepAll.ok) throw new Error(keepAll.message);
    expect(keepAll.refusals).toEqual([]);
    expect(keepAll.sets.map((s) => s.name)).toEqual(["Gold"]);

    const solo = await save(t, w.set, {
      which: "parallels",
      dryRun: true,
      actions: [{ type: "PROMOTE_SOLO", item: { source: "bsc", handle: purple } }],
    });
    if (!solo.ok) throw new Error(solo.message);
    expect(solo.refusals).toEqual([]);
    expect(solo.sets.map((s) => s.name)).toEqual(["Purple"]);

    // Keep all of only set-aside rows changes nothing.
    const onlyAside = await save(t, w.set, {
      which: "parallels",
      dryRun: true,
      actions: [{ type: "PROMOTE_SOLO_MANY", source: "bsc", handles: [purple] }],
    });
    if (!onlyAside.ok) throw new Error(onlyAside.message);
    expect(onlyAside.refusals.filter((r) => r.index !== undefined)).toEqual([{ index: 0, message: NO_CHANGE_MESSAGE }]);
  });

  test("Keep all probes every item its handles resolve to, Pending or not; replay still refuses one that is not Pending", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    const saved = await save(t, w.set, {
      which: "parallels",
      actions: [{ type: "PROMOTE_SOLO", item: { source: "bsc", handle: d.pending.bsc[0].handle } }],
    });
    if (!saved.ok) throw new Error(saved.message);
    const after = dialogOf(await callOptions(t, w.set, "parallels"));
    const held = after.sets.find((s) => s.title === "Gold")!.links.bsc[0].handle;
    probe.calls = { signature: 0, bsc: [], slFirst: [], slCount: [] };
    const out = await save(t, w.set, {
      which: "parallels",
      dryRun: true,
      actions: [{ type: "PROMOTE_SOLO_MANY", source: "bsc", handles: [held] }],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals.filter((r) => r.index !== undefined)).toEqual([{ index: 0, message: UNKNOWN_HANDLE_MESSAGE }]);
    expect(probe.calls.bsc.flat()).toEqual([IDS.bscGold]);
  });

  test("a save's check has its own, shorter budget: an item it does not reach has no verdict and Keep all leaves it out", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    // Options (5 minutes) reaches the SportLots count step; the save's 2 minutes does not, when the first-page
    // call takes 3 minutes of the faked clock.
    expect(SAVE_CHECK_BUDGET_MS).toBeLessThan(3 * 60_000);
    expect(3 * 60_000).toBeLessThan(SERVER_CHECK_BUDGET_MS);
    const real = Date.now.bind(Date);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + probe.offsetMs);
    probe.jumpMs = 3 * 60_000;
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    expect(d.pending.sportlots.map((i) => [i.name, i.baseCheck?.verdict])).toEqual([["Topps Chrome Purple", "match"]]);
    const purple = d.pending.sportlots[0].handle;
    const gold = d.pending.bsc[0].handle;

    const out = await save(t, w.set, {
      which: "parallels",
      dryRun: true,
      actions: [
        { type: "PROMOTE_SOLO_MANY", source: "sportlots", handles: [purple] },
        { type: "PROMOTE_SOLO_MANY", source: "bsc", handles: [gold] },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    // The SportLots set the save's check did not reach has no verdict, so Keep all leaves it out (nothing to
    // change); the BSC one it did reach is kept.
    expect(out.refusals.filter((r) => r.index !== undefined)).toEqual([{ index: 0, message: NO_CHANGE_MESSAGE }]);
    expect(out.sets.map((s) => s.name)).toEqual(["Gold"]);
    // Asked again with the clock still, the same Keep all takes it.
    probe.jumpMs = 0;
    const again = await save(t, w.set, {
      which: "parallels",
      dryRun: true,
      actions: [{ type: "PROMOTE_SOLO_MANY", source: "sportlots", handles: [purple] }],
    });
    if (!again.ok) throw new Error(again.message);
    expect(again.sets.map((s) => s.name)).toEqual(["Topps Chrome Purple"]);
    clock.mockRestore();
  });

  test("a save with no Keep all makes no probe call", async () => {
    const t = convexTest(schema, modules);
    const w = await world(t);
    const d = dialogOf(await callOptions(t, w.set, "parallels"));
    probe.calls = { signature: 0, bsc: [], slFirst: [], slCount: [] };
    await save(t, w.set, {
      which: "parallels",
      dryRun: true,
      actions: [{ type: "PROMOTE_SOLO", item: { source: "bsc", handle: d.pending.bsc[0].handle } }],
    });
    expect(probe.calls).toEqual({ signature: 0, bsc: [], slFirst: [], slCount: [] });
  });
});

/** NEO-1108: the dialog's lists start kept when the checklist is the only source, and `dialog.sets` says so. */
describe("a checklist that is the only source starts kept", () => {
  const SECTIONS = [
    { sectionKey: "future stars", name: "FUTURE STARS", rowCount: 10, kind: "other" },
    { sectionKey: "bomb squad", name: "Bomb Squad", rowCount: 5, kind: "other" },
    { sectionKey: "base red", name: "Base Red", rowCount: 100, kind: "base-child" },
  ];
  const checklistOnly = () =>
    raw({
      skippedSides: ["bsc", "sportlots"],
      checklist: { sections: SECTIONS, matches: [], rowLinks: [] },
    });

  /** The set and its ready checklist: the store links a section only when the set's checklist holds its key. */
  async function withChecklist(t: T) {
    const w = await seed(t);
    await t.run(async (ctx) => {
      const checklistId = await ctx.db.insert("publishedChecklists", {
        setId: w.set,
        status: "ready",
        fileName: "checklist.csv",
        format: "csv",
        createdByUserId: ADMIN.subject,
        startedAt: NOW,
        lastActivityAt: NOW,
        finishedAt: NOW,
        sectionCount: SECTIONS.length,
        rowCount: SECTIONS.reduce((n, section) => n + section.rowCount, 0),
        byteSize: 1,
      });
      for (const [ordinal, section] of SECTIONS.entries()) {
        await ctx.db.insert("publishedChecklistSections", {
          checklistId,
          ordinal,
          name: section.name,
          sectionKey: section.sectionKey,
          rowCount: section.rowCount,
          byteSize: 1,
          chunkCount: 0,
        });
      }
    });
    return w;
  }

  test("options lists them as sets, and a save of no actions stores them", async () => {
    const t = convexTest(schema, modules);
    const w = await withChecklist(t);
    fake.result = checklistOnly();

    const d = dialogOf(await callOptions(t, w.set));
    expect(d.sets.map((s) => [s.title, s.saved, s.links.checklist.map((i) => i.name)])).toEqual([
      ["Future Stars", false, ["FUTURE STARS"]],
      ["Bomb Squad", false, ["Bomb Squad"]],
    ]);
    expect(d.pending.checklist).toEqual([]);

    const out = await save(t, w.set, { actions: [] });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals).toEqual([]);
    expect(out.wrote).toBe(true);
    expect((await rowsUnder(t, w.inserts)).map((r) => r.value).sort()).toEqual(["Bomb Squad", "Future Stars"]);
  });

  test("a section two saved rows tie on stays Pending, and the save makes no third set for it", async () => {
    const t = convexTest(schema, modules);
    const w = await withChecklist(t);
    await t.run(async (ctx) => {
      // The set's name comes off a row's front, so both rows are exactly "bomb squad".
      for (const value of ["Bomb Squad", "Topps Chrome Bomb Squad"]) {
        await ctx.db.insert("selectorOptions", {
          level: "insert",
          value,
          parentId: w.inserts,
          platformData: {},
          children: [],
          lastUpdated: NOW,
        });
      }
    });
    // The sync's own context and matcher; only the marketplaces are faked.
    const context = await t.run((ctx) => readVariantSyncChecklistContext(ctx.db, w.inserts));
    fake.result = raw({
      skippedSides: ["bsc", "sportlots"],
      checklist: buildRawOptionsChecklist(context!, { autoMatched: [], unmatchedBsc: [], unmatchedSl: [] }),
    });

    const d = dialogOf(await callOptions(t, w.set));
    // With no Base section in the file, the classifier reads "Base Red" as an ordinary one.
    expect(d.sets.filter((s) => !s.saved).map((s) => s.title)).toEqual(["Future Stars", "Base Red"]);
    expect(d.pending.checklist.map((i) => i.name)).toEqual(["Bomb Squad"]);
    expect(d).not.toHaveProperty("tiedSectionKeys");

    const out = await save(t, w.set, { actions: [] });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals).toEqual([]);
    expect((await rowsUnder(t, w.inserts)).map((r) => r.value).sort()).toEqual([
      "Base Red",
      "Bomb Squad",
      "Future Stars",
      "Topps Chrome Bomb Squad",
    ]);
  });

  test("a kept set can be removed: DISBAND leaves it out of the save", async () => {
    const t = convexTest(schema, modules);
    const w = await withChecklist(t);
    fake.result = checklistOnly();
    const d = dialogOf(await callOptions(t, w.set));

    const out = await save(t, w.set, {
      actions: [{ type: "DISBAND", set: { handle: d.sets[1].handle } }],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.refusals).toEqual([]);
    expect((await rowsUnder(t, w.inserts)).map((r) => r.value)).toEqual(["Future Stars"]);
  });
});
