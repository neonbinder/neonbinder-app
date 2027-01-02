/**
 * NEO-941 (P2-B2) — `setUpBase.options` and `setUpBase.map`: the MCP's Map Base.
 *
 * The marketplace fetch (`setReconciliation.fetchRawOptions`) is the one thing faked: it answers what
 * the test sets, and records the arguments `BaseMappingForm` would have sent. Everything else is the
 * real thing: the chain reads, the picker's scores, the real `setVariantTypePlatformData`.
 */
import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { HANDLE_SHAPE, optionHandle } from "./lib/optionHandles";
import {
  baseLinkedMessage,
  NO_BASE_MESSAGE,
  PICK_A_SET_MESSAGE,
  SECTIONS_ADD_ONLY_MESSAGE,
  SECTIONS_NOT_OFFERED_MESSAGE,
  UNKNOWN_HANDLE_MESSAGE,
  UNKNOWN_SECTION_MESSAGE,
} from "./setUpBase";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo941_base", role: "admin" };
const MEMBER = { subject: "member_neo941_base" };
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

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;

const SL_EXACT = "sl-884412";
const SL_BASE = "sl-884413";
const BSC_EXACT = "bsc-topps-chrome";
const BSC_SET_SLUG = "bsc-set-slug-2026";

function raw(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    bscOptions: [{ value: "Topps Chrome", platformValue: BSC_EXACT }],
    slOptions: [
      { value: "Base", platformValue: SL_BASE },
      { value: "Topps Chrome", platformValue: SL_EXACT },
    ],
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

async function seed(t: T, base: { platformData?: Record<string, unknown> } = {}, withBase = true) {
  return t.run(async (ctx) => {
    const row = async (
      level: "sport" | "year" | "manufacturer" | "setName" | "variantType",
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
    const sport = await row("sport", "Baseball");
    const year = await row("year", "2026", sport);
    const mfr = await row("manufacturer", "Topps", year);
    const set = await row("setName", "Topps Chrome", mfr, {
      subtreeCardCount: 0,
      platformData: { bsc: { b0: BSC_SET_SLUG } },
    });
    const baseId = withBase ? await row("variantType", "Base", set, base) : undefined;
    await ctx.db.patch(set, { children: baseId ? [baseId] : [] });
    return { sport, year, mfr, set, base: baseId as SO };
  });
}

const baseRow = (t: T, id: SO) => t.run(async (ctx) => ctx.db.get(id));

beforeEach(() => {
  fake.result = raw();
  fake.calls = [];
  fake.throws = false;
  vi.spyOn(console, "log").mockImplementation(() => {});
});

const asAdmin = (t: T) => t.withIdentity(ADMIN);

describe("options", () => {
  test("lists what the picker lists, scored best first, with the picker's pre-picks", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const out = await asAdmin(t).action(api.setUpBase.options, { setId: w.set });
    if (!out.ok) throw new Error(out.message);
    expect(out.mapped).toBe(false);
    // SportLots: the exact name first (1000), then the generic "Base" (795, a likely match, not pre-picked).
    expect(out.sportlots.map((o) => [o.name, o.score, o.likelyMatch, o.preselected])).toEqual([
      ["Topps Chrome", 1000, true, true],
      ["Base", 795, true, false],
    ]);
    // BSC: the exact row (pre-picked), then the set's own listing, unscored.
    expect(out.bsc.map((o) => [o.name, o.score, o.preselected, o.isSetListing ?? false])).toEqual([
      ["Topps Chrome", 1000, true, false],
      ["Topps Chrome", undefined, false, true],
    ]);
    expect(out.preselected.sportlots).toBe(out.sportlots[0].handle);
    expect(out.preselected.bsc).toBe(out.bsc[0].handle);
    expect(out.preselected.sectionKeys).toEqual([]);
    expect(out.checklist).toBeNull();
  });

  test("asks the marketplaces the way the form does: the Base as parent, the chain's names as filters", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await asAdmin(t).action(api.setUpBase.options, { setId: w.set });
    expect(fake.calls).toEqual([
      {
        level: "insert",
        parentId: w.base,
        parentFilters: { sport: "Baseball", year: "2026", manufacturer: "Topps", setName: "Topps Chrome", variantType: "Base" },
      },
    ]);
  });

  test("no marketplace id appears anywhere in the result; every option has an opaque handle", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const out = await asAdmin(t).action(api.setUpBase.options, { setId: w.set });
    const text = JSON.stringify(out);
    for (const id of [SL_EXACT, SL_BASE, BSC_EXACT, BSC_SET_SLUG]) expect(text).not.toContain(id);
    expect(text).not.toContain("platformValue");
    if (!out.ok) throw new Error(out.message);
    for (const option of [...out.sportlots, ...out.bsc]) expect(option.handle).toMatch(HANDLE_SHAPE);
    // The handle is the documented hash, per set and side.
    expect(out.sportlots[0].handle).toBe(await optionHandle(w.set, "sportlots", SL_EXACT));
    expect(out.bsc[0].handle).toBe(await optionHandle(w.set, "bsc", BSC_EXACT));
    expect(out.bsc[1].handle).toBe(await optionHandle(w.set, "bscSetListing", BSC_SET_SLUG));
    expect(new Set([...out.sportlots, ...out.bsc].map((o) => o.handle)).size).toBe(4);
  });

  test("two SportLots twins both exact: neither is pre-picked, and each says it shares its name", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = raw({
      slOptions: [
        { value: "Topps Chrome", platformValue: "sl-a" },
        { value: "Topps Chrome", platformValue: "sl-b" },
      ],
    });
    const out = await asAdmin(t).action(api.setUpBase.options, { setId: w.set });
    if (!out.ok) throw new Error(out.message);
    expect(out.preselected.sportlots).toBeNull();
    expect(out.sportlots.map((o) => [o.preselected, o.sameNameAsAnother])).toEqual([
      [false, true],
      [false, true],
    ]);
    expect(out.sportlots[0].handle).not.toBe(out.sportlots[1].handle);
  });

  test("a side the Base already holds is marked current", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { platformData: { sportlots: { s1: SL_BASE }, bsc: { b1: BSC_EXACT } } });
    const out = await asAdmin(t).action(api.setUpBase.options, { setId: w.set });
    if (!out.ok) throw new Error(out.message);
    expect(out.mapped).toBe(true);
    expect(out.sportlots.filter((o) => o.current).map((o) => o.name)).toEqual(["Base"]);
  });

  test("the checklist sections come back with the dialog's pre-ticks", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = raw({
      checklist: {
        sections: [
          { sectionKey: "k1", name: "Base", kind: "base", rowCount: 100 },
          { sectionKey: "k2", name: "Base Rated Prospects", kind: "base-subset", rowCount: 20 },
          { sectionKey: "k3", name: "Rookies", kind: "other", rowCount: 10 },
        ],
        rowLinks: [{ rowId: "someone-else", sections: [] }],
      },
    });
    const out = await asAdmin(t).action(api.setUpBase.options, { setId: w.set });
    if (!out.ok) throw new Error(out.message);
    expect(out.checklist?.sections.map((s) => [s.sectionKey, s.preselected, s.linked])).toEqual([
      ["k1", true, false],
      ["k2", true, false],
      ["k3", false, false],
    ]);
    expect(out.preselected.sectionKeys).toEqual(["k1", "k2"]);
  });

  test("a failed fetch is the form's own sentence, never the marketplace's text", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = raw({ success: false, errors: [{ platform: "bsc", message: "https://bsc.example/x token=zzz" }] });
    const out = await asAdmin(t).action(api.setUpBase.options, { setId: w.set });
    expect(out.ok).toBe(false);
    expect(JSON.stringify(out)).not.toContain("token=zzz");
    expect(JSON.stringify(out)).toContain("Failed to fetch options");
    fake.throws = true;
    const thrown = await asAdmin(t).action(api.setUpBase.options, { setId: w.set });
    expect(thrown).toEqual({ ok: false, message: "Failed to fetch options. Nothing was changed." });
  });

  test("nothing anywhere is the form's own sentence", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await t.run(async (ctx) => ctx.db.patch(w.set, { platformData: {} }));
    fake.result = raw({ bscOptions: [], slOptions: [] });
    const out = await asAdmin(t).action(api.setUpBase.options, { setId: w.set });
    expect(out).toMatchObject({ ok: false, message: expect.stringContaining("Nothing to link yet") });
  });

  test("a set with no Base, and an id that is not a set", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, {}, false);
    expect(await asAdmin(t).action(api.setUpBase.options, { setId: w.set })).toEqual({ ok: false, message: NO_BASE_MESSAGE });
    // NEO-997: the refusal says how to go on.
    expect(NO_BASE_MESSAGE).toContain("set_variant_type_add");
    expect(await asAdmin(t).action(api.setUpBase.options, { setId: w.sport })).toMatchObject({ ok: false });
  });
});

describe("map", () => {
  async function handlesOf(t: T, setId: SO) {
    const out = await asAdmin(t).action(api.setUpBase.options, { setId });
    if (!out.ok) throw new Error(out.message);
    return out;
  }

  test("saves the picks through setVariantTypePlatformData and starts the Base's fetch", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const opts = await handlesOf(t, w.set);
    const out = await asAdmin(t).action(api.setUpBase.map, {
      setId: w.set,
      sportlots: opts.preselected.sportlots!,
      bsc: opts.preselected.bsc!,
    });
    expect(out).toEqual({ ok: true, wrote: true, mapped: true, fetchStarted: true });
    const row = await baseRow(t, w.base);
    expect(Object.values(row?.platformData.sportlots ?? {})).toEqual([SL_EXACT]);
    expect(Object.values(row?.platformData.bsc ?? {})).toEqual([BSC_EXACT]);
    // The BSC slot's label is BSC's own name for the set (the form's `bscLabel`).
    expect(Object.values(row?.platformLabels?.bsc ?? {})).toEqual(["Topps Chrome"]);
    // `driver.askAgain()`: the lists-only fetch request was made, so the set has a run.
    expect(await t.run(async (ctx) => (await ctx.db.query("setUpRuns").collect()).length)).toBe(1);
  });

  test("a handle the list does not hold is refused and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const other = await seed(t);
    const opts = await handlesOf(t, w.set);
    const before = await baseRow(t, w.base);
    const fromOtherSet = await optionHandle(other.set, "sportlots", SL_EXACT);
    const unlisted = await optionHandle(w.set, "sportlots", "sl-not-offered");
    const crossSide = opts.bsc[0].handle; // a BSC handle in the SportLots slot
    for (const handle of ["not-a-handle", "h_000000000000", fromOtherSet, unlisted, crossSide, SL_EXACT]) {
      const out = await asAdmin(t).action(api.setUpBase.map, { setId: w.set, sportlots: handle });
      expect(out, handle).toEqual({ ok: false, message: UNKNOWN_HANDLE_MESSAGE });
    }
    const badBsc = await asAdmin(t).action(api.setUpBase.map, { setId: w.set, bsc: "h_ffffffffffff" });
    expect(badBsc).toEqual({ ok: false, message: UNKNOWN_HANDLE_MESSAGE });
    expect(await baseRow(t, w.base)).toEqual(before);
  });

  test("the handle is resolved against a fresh fetch: an option that has gone is refused", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const opts = await handlesOf(t, w.set);
    fake.result = raw({ slOptions: [{ value: "Base", platformValue: SL_BASE }] });
    const out = await asAdmin(t).action(api.setUpBase.map, { setId: w.set, sportlots: opts.sportlots[0].handle });
    expect(out).toEqual({ ok: false, message: UNKNOWN_HANDLE_MESSAGE });
  });

  test("nothing picked is the wizard's own sentence", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    expect(await asAdmin(t).action(api.setUpBase.map, { setId: w.set })).toEqual({ ok: false, message: PICK_A_SET_MESSAGE });
    fake.result = raw({ checklist: { sections: [{ sectionKey: "k1", name: "Base", kind: "base" }], rowLinks: [] } });
    expect(await asAdmin(t).action(api.setUpBase.map, { setId: w.set, sectionKeys: [] })).toEqual({
      ok: false,
      message: PICK_A_SET_MESSAGE,
    });
  });

  test("invariant 5: a side that holds a link is never given a different one, and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { platformData: { sportlots: { s1: SL_BASE }, bsc: { b1: BSC_EXACT } } });
    const before = await baseRow(t, w.base);
    const replaceSl = await asAdmin(t).action(api.setUpBase.map, {
      setId: w.set,
      sportlots: await optionHandle(w.set, "sportlots", SL_EXACT),
    });
    expect(replaceSl).toEqual({ ok: false, message: baseLinkedMessage("sportlots") });
    expect(baseLinkedMessage("sportlots")).toMatch(/already linked on SportLots.*only the operator can change it.*Set Up screen/);
    // BSC: the slot the Base holds is the b1 one (untagged), so a different BSC pick replaces it.
    fake.result = raw({ bscOptions: [{ value: "Topps Chrome", platformValue: BSC_EXACT }, { value: "Other", platformValue: "bsc-other" }] });
    const replaceBsc = await asAdmin(t).action(api.setUpBase.map, {
      setId: w.set,
      bsc: await optionHandle(w.set, "bsc", "bsc-other"),
    });
    expect(replaceBsc).toEqual({ ok: false, message: baseLinkedMessage("bsc") });
    expect(await baseRow(t, w.base)).toEqual(before);
  });

  test("B5: the mutation itself refuses to replace a held link with refuseReplacingLinks, and only then", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { platformData: { sportlots: { s1: SL_BASE }, bsc: { b1: BSC_EXACT } } });
    const args = { variantTypeId: w.base, platformData: { sportlots: SL_EXACT } };
    await expect(
      asAdmin(t).mutation(api.selectorOptions.setVariantTypePlatformData, { ...args, refuseReplacingLinks: true }),
    ).rejects.toMatchObject({ data: { code: "BASE_LINK_REPLACE_REFUSED", side: "sportlots" } });
    await expect(
      asAdmin(t).mutation(api.selectorOptions.setVariantTypePlatformData, {
        variantTypeId: w.base,
        platformData: { bsc: "bsc-other" },
        refuseReplacingLinks: true,
      }),
    ).rejects.toMatchObject({ data: { code: "BASE_LINK_REPLACE_REFUSED", side: "bsc" } });
    expect(Object.values((await baseRow(t, w.base))?.platformData.sportlots ?? {})).toEqual([SL_BASE]);
    // The web never sends it: changing a link stays possible on the operator's own screen.
    await asAdmin(t).mutation(api.selectorOptions.setVariantTypePlatformData, args);
    expect(Object.values((await baseRow(t, w.base))?.platformData.sportlots ?? {})).toEqual([SL_EXACT]);
  });

  test("B5: filling an empty side, and the id a side already holds, pass the flag", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { platformData: { sportlots: { s1: SL_BASE } } });
    await asAdmin(t).mutation(api.selectorOptions.setVariantTypePlatformData, {
      variantTypeId: w.base,
      platformData: { bsc: BSC_EXACT, sportlots: SL_BASE },
      refuseReplacingLinks: true,
    });
    const row = await baseRow(t, w.base);
    expect(Object.values(row?.platformData.bsc ?? {})).toEqual([BSC_EXACT]);
    expect(Object.values(row?.platformData.sportlots ?? {})).toEqual([SL_BASE]);
  });

  test("filling the empty side of a half-mapped Base through map writes, and keeps the held side", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { platformData: { sportlots: { s1: SL_BASE } } });
    const out = await asAdmin(t).action(api.setUpBase.map, {
      setId: w.set,
      bsc: await optionHandle(w.set, "bsc", BSC_EXACT),
    });
    expect(out).toMatchObject({ ok: true, wrote: true, mapped: true });
    const row = await baseRow(t, w.base);
    expect(Object.values(row?.platformData.bsc ?? {})).toEqual([BSC_EXACT]);
    expect(Object.values(row?.platformData.sportlots ?? {})).toEqual([SL_BASE]);
  });

  /** A stored, ready checklist with sections k1 (Base) and k2 (Rookies), as `publishedChecklists` keeps one. */
  async function storeChecklist(t: T, setId: SO) {
    await t.run(async (ctx) => {
      const checklistId = await ctx.db.insert("publishedChecklists", {
        setId,
        status: "ready",
        fileName: "c.csv",
        format: "csv",
        createdByUserId: ADMIN.subject,
        startedAt: NOW,
        lastActivityAt: NOW,
        finishedAt: NOW,
        sectionCount: 2,
        rowCount: 9,
        byteSize: 1,
      });
      for (const [ordinal, sectionKey, name] of [
        [0, "k1", "Base"],
        [1, "k2", "Rookies"],
      ] as const) {
        await ctx.db.insert("publishedChecklistSections", {
          checklistId,
          ordinal,
          name,
          sectionKey,
          rowCount: 5,
          byteSize: 1,
          chunkCount: 0,
        });
      }
    });
    fake.result = raw({
      checklist: {
        sections: [
          { sectionKey: "k1", name: "Base", kind: "base", rowCount: 5 },
          { sectionKey: "k2", name: "Rookies", kind: "other", rowCount: 5 },
        ],
        rowLinks: [],
      },
    });
  }

  test("a fully mapped Base: sections alone are written, and no marketplace link moves (the wizard skips Map Base there)", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { platformData: { sportlots: { s1: SL_BASE }, bsc: { b1: BSC_EXACT } } });
    await storeChecklist(t, w.set);
    const before = await baseRow(t, w.base);
    const out = await asAdmin(t).action(api.setUpBase.map, { setId: w.set, sectionKeys: ["k1"] });
    expect(out).toEqual({ ok: true, wrote: true, mapped: true, fetchStarted: true });
    const links = await t.run(async (ctx) => ctx.db.query("publishedChecklistLinks").collect());
    expect(links.map((l) => [l.selectorOptionId, l.sectionKey])).toEqual([[w.base, "k1"]]);
    const after = await baseRow(t, w.base);
    expect(after?.platformData).toEqual(before?.platformData);
    expect(after?.platformLabels).toEqual(before?.platformLabels);
  });

  test("sections are add-only for the MCP: a subset of what the Base links is refused, both links stay, a superset passes", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { platformData: { sportlots: { s1: SL_BASE }, bsc: { b1: BSC_EXACT } } });
    await storeChecklist(t, w.set);
    await t.run(async (ctx) => {
      for (const sectionKey of ["k1", "k2"]) {
        await ctx.db.insert("publishedChecklistLinks", {
          setId: w.set,
          selectorOptionId: w.base,
          sectionKey,
          createdAt: NOW,
          createdByUserId: ADMIN.subject,
        });
      }
    });
    const linkKeys = async () =>
      (await t.run(async (ctx) => ctx.db.query("publishedChecklistLinks").collect())).map((l) => l.sectionKey).sort();
    const baseBefore = await baseRow(t, w.base);
    const linked = [
      { sectionKey: "k1", name: "Base", rowCount: 5 },
      { sectionKey: "k2", name: "Rookies", rowCount: 5 },
    ];
    // The early refusal: the fetch shows both links, the call names one.
    fake.result = raw({
      checklist: {
        sections: [
          { sectionKey: "k1", name: "Base", kind: "base", rowCount: 5 },
          { sectionKey: "k2", name: "Rookies", kind: "other", rowCount: 5 },
        ],
        rowLinks: [{ rowId: w.base, sections: linked }],
      },
    });
    expect(await asAdmin(t).action(api.setUpBase.map, { setId: w.set, sectionKeys: ["k1"] })).toEqual({
      ok: false,
      message: SECTIONS_ADD_ONLY_MESSAGE,
    });
    expect(await asAdmin(t).action(api.setUpBase.map, { setId: w.set, sectionKeys: [] })).toEqual({
      ok: false,
      message: SECTIONS_ADD_ONLY_MESSAGE,
    });
    expect(SECTIONS_ADD_ONLY_MESSAGE).toMatch(/already linked to this Base can only be removed by the operator.*Set Up screen/);
    expect(await linkKeys()).toEqual(["k1", "k2"]);
    // The write's own refusal, in its transaction (a fetch that saw no links cannot slip a subset past it).
    fake.result = raw({
      checklist: {
        sections: [
          { sectionKey: "k1", name: "Base", kind: "base", rowCount: 5 },
          { sectionKey: "k2", name: "Rookies", kind: "other", rowCount: 5 },
        ],
        rowLinks: [],
      },
    });
    expect(await asAdmin(t).action(api.setUpBase.map, { setId: w.set, sectionKeys: ["k1"] })).toEqual({
      ok: false,
      message: SECTIONS_ADD_ONLY_MESSAGE,
    });
    await expect(
      asAdmin(t).mutation(api.selectorOptions.setVariantTypePlatformData, {
        variantTypeId: w.base,
        platformData: {},
        checklistSectionKeys: ["K1 "],
        refuseReplacingLinks: true,
      }),
    ).rejects.toMatchObject({ data: { code: "BASE_SECTION_REMOVE_REFUSED" } });
    expect(await linkKeys()).toEqual(["k1", "k2"]);
    expect(await baseRow(t, w.base)).toEqual(baseBefore);
    // Add-only passes: the same links (a superset of themselves) and one more.
    await t.run(async (ctx) => {
      const k2 = (await ctx.db.query("publishedChecklistLinks").collect()).find((l) => l.sectionKey === "k2")!;
      await ctx.db.delete(k2._id);
    });
    fake.result = raw({
      checklist: {
        sections: [
          { sectionKey: "k1", name: "Base", kind: "base", rowCount: 5 },
          { sectionKey: "k2", name: "Rookies", kind: "other", rowCount: 5 },
        ],
        rowLinks: [{ rowId: w.base, sections: [linked[0]] }],
      },
    });
    expect(await asAdmin(t).action(api.setUpBase.map, { setId: w.set, sectionKeys: ["k1", "k2"] })).toMatchObject({
      ok: true,
      wrote: true,
    });
    expect(await linkKeys()).toEqual(["k1", "k2"]);
  });

  test("sections are add-only whichever set wrote the link: a held link under another set is refused too", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { platformData: { sportlots: { s1: SL_BASE }, bsc: { b1: BSC_EXACT } } });
    await storeChecklist(t, w.set);
    await t.run(async (ctx) => {
      // A link the Base holds that was written under another set row: `setRowChecklistSections` deletes
      // every link that is not wanted, so the guard counts it as held.
      const otherSet = await ctx.db.insert("selectorOptions", {
        level: "setName",
        value: "Another set",
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      await ctx.db.insert("publishedChecklistLinks", {
        setId: otherSet,
        selectorOptionId: w.base,
        sectionKey: "k9",
        createdAt: NOW,
        createdByUserId: ADMIN.subject,
      });
    });
    const linkKeys = async () =>
      (await t.run(async (ctx) => ctx.db.query("publishedChecklistLinks").collect())).map((l) => l.sectionKey).sort();
    const baseBefore = await baseRow(t, w.base);
    await expect(
      asAdmin(t).mutation(api.selectorOptions.setVariantTypePlatformData, {
        variantTypeId: w.base,
        platformData: {},
        checklistSectionKeys: ["k1"],
        refuseReplacingLinks: true,
      }),
    ).rejects.toMatchObject({ data: { code: "BASE_SECTION_REMOVE_REFUSED" } });
    expect(await linkKeys()).toEqual(["k9"]);
    expect(await baseRow(t, w.base)).toEqual(baseBefore);
  });

  test("a fully mapped Base: handles that equal its current links, with sections, write the sections", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { platformData: { sportlots: { s1: SL_EXACT }, bsc: { b1: BSC_EXACT } } });
    await storeChecklist(t, w.set);
    const opts = await handlesOf(t, w.set);
    const out = await asAdmin(t).action(api.setUpBase.map, {
      setId: w.set,
      sportlots: opts.sportlots.find((o) => o.current)!.handle,
      bsc: opts.bsc.find((o) => o.current)!.handle,
      sectionKeys: ["k1", "k2"],
    });
    expect(out).toMatchObject({ ok: true, wrote: true });
    const links = await t.run(async (ctx) => ctx.db.query("publishedChecklistLinks").collect());
    expect(links.map((l) => l.sectionKey).sort()).toEqual(["k1", "k2"]);
    const row = await baseRow(t, w.base);
    expect(Object.values(row?.platformData.sportlots ?? {})).toEqual([SL_EXACT]);
    expect(Object.values(row?.platformData.bsc ?? {})).toEqual([BSC_EXACT]);
  });

  test("picks the Base already holds write nothing, and say so", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, { platformData: { sportlots: { s1: SL_EXACT } } });
    const opts = await handlesOf(t, w.set);
    const before = await baseRow(t, w.base);
    const out = await asAdmin(t).action(api.setUpBase.map, { setId: w.set, sportlots: opts.sportlots[0].handle });
    expect(out).toMatchObject({ ok: true, wrote: false, mapped: false });
    expect(await baseRow(t, w.base)).toEqual(before);
  });

  test("checklist sections: only ones the Base's own list offered, and only when a list was offered", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const opts = await handlesOf(t, w.set);
    const none = await asAdmin(t).action(api.setUpBase.map, {
      setId: w.set,
      sportlots: opts.sportlots[0].handle,
      sectionKeys: ["k1"],
    });
    expect(none).toEqual({ ok: false, message: SECTIONS_NOT_OFFERED_MESSAGE });
    fake.result = raw({
      checklist: { sections: [{ sectionKey: "k1", name: "Base", kind: "base", rowCount: 5 }], rowLinks: [] },
    });
    const unknown = await asAdmin(t).action(api.setUpBase.map, {
      setId: w.set,
      sportlots: opts.sportlots[0].handle,
      sectionKeys: ["k1", "k-made-up"],
    });
    expect(unknown).toEqual({ ok: false, message: UNKNOWN_SECTION_MESSAGE });
    const tooMany = await asAdmin(t).action(api.setUpBase.map, {
      setId: w.set,
      sportlots: opts.sportlots[0].handle,
      sectionKeys: Array.from({ length: 1001 }, (_, i) => `k${i}`),
    });
    expect(tooMany).toMatchObject({ ok: false });
  });

  test("sections are written with the mapping (replacing the Base's links), through the same mutation", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await t.run(async (ctx) => {
      const checklistId = await ctx.db.insert("publishedChecklists", {
        setId: w.set,
        status: "ready",
        fileName: "c.csv",
        format: "csv",
        createdByUserId: ADMIN.subject,
        startedAt: NOW,
        lastActivityAt: NOW,
        finishedAt: NOW,
        sectionCount: 1,
        rowCount: 5,
        byteSize: 1,
      });
      await ctx.db.insert("publishedChecklistSections", {
        checklistId,
        ordinal: 0,
        name: "Base",
        sectionKey: "k1",
        rowCount: 5,
        byteSize: 1,
        chunkCount: 0,
      });
    });
    fake.result = raw({
      checklist: { sections: [{ sectionKey: "k1", name: "Base", kind: "base", rowCount: 5 }], rowLinks: [] },
    });
    const opts = await handlesOf(t, w.set);
    expect(opts.preselected.sectionKeys).toEqual(["k1"]);
    const out = await asAdmin(t).action(api.setUpBase.map, {
      setId: w.set,
      sportlots: opts.sportlots[0].handle,
      sectionKeys: opts.preselected.sectionKeys,
    });
    expect(out).toMatchObject({ ok: true, wrote: true });
    const links = await t.run(async (ctx) => ctx.db.query("publishedChecklistLinks").collect());
    expect(links.map((l) => [l.selectorOptionId, l.sectionKey])).toEqual([[w.base, "k1"]]);
  });

  test("a write the mutation refuses is the form's own sentence, and the Base is as it was", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    fake.result = raw({
      checklist: { sections: [{ sectionKey: "k1", name: "Base", kind: "base" }], rowLinks: [] },
    });
    const opts = await handlesOf(t, w.set);
    const before = await baseRow(t, w.base);
    // k1 is offered by the (faked) fetch but is in no stored checklist: the mutation refuses it.
    const out = await asAdmin(t).action(api.setUpBase.map, {
      setId: w.set,
      sportlots: opts.sportlots[0].handle,
      sectionKeys: ["k1"],
    });
    expect(out).toEqual({ ok: false, message: "Couldn't link that set. Nothing changed — try again." });
    expect(await baseRow(t, w.base)).toEqual(before);
  });

  test("a Base this set does not have, and an id that is not a set", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, {}, false);
    expect(await asAdmin(t).action(api.setUpBase.map, { setId: w.set, sportlots: "h_000000000000" })).toEqual({
      ok: false,
      message: NO_BASE_MESSAGE,
    });
    expect(await asAdmin(t).action(api.setUpBase.map, { setId: w.year, sportlots: "h_000000000000" })).toMatchObject({ ok: false });
  });
});

describe("the gate", () => {
  test("a member is refused by both, before anything is read or fetched", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const member = t.withIdentity(MEMBER);
    await expect(member.action(api.setUpBase.options, { setId: w.set })).rejects.toThrow(/admin access required/i);
    await expect(member.action(api.setUpBase.map, { setId: w.set })).rejects.toThrow(/admin access required/i);
    await expect(t.action(api.setUpBase.options, { setId: w.set })).rejects.toThrow(/not authenticated/i);
    expect(fake.calls).toHaveLength(0);
  });
});
