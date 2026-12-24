/**
 * NEO-941 (P2-B2) — `setUpGroup.options` and `setUpGroup.save`: the MCP's Group Parallels.
 *
 * The options are the dialog's own starting state (`buildInitialState`, strict mode) over the counts
 * `GroupStep` reads, so the first test builds that state by hand from the same tree and counts and asks
 * for the same suggestions. The save tests record what reaches `applyParallelGroupings` (the real
 * mutation runs behind the recorder) and pin B5: promotions only, never a demotion or reparenting.
 */
import { convexTest } from "convex-test";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { loadRowCardCounts } from "./lib/rowCardCounts";
import { buildInitialState } from "./lib/parallelGrouping";
import { insertTreeOf } from "./selectorOptions";
import {
  NOTHING_ASKED_MESSAGE,
  NOT_AN_INSERT_MESSAGE,
  NO_INSERTS_MESSAGE,
  TOO_MANY_PLACEMENTS_MESSAGE,
} from "./setUpGroup";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo941_group", role: "admin" };
const MEMBER = { subject: "member_neo941_group" };
const NOW = 1_700_000_000_000;

const seen = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));

/** The real `applyParallelGroupings`, behind a recorder of what it was sent. */
vi.mock("./selectorOptions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./selectorOptions")>();
  const { mutation } = await import("./_generated/server");
  const { v } = await import("convex/values");
  const real = actual.applyParallelGroupings as unknown as {
    _handler: (ctx: unknown, args: unknown) => Promise<unknown>;
  };
  return {
    ...actual,
    applyParallelGroupings: mutation({
      args: {
        variantTypeId: v.any(),
        promotions: v.any(),
        demotions: v.any(),
        reparentings: v.optional(v.any()),
      },
      returns: v.any(),
      handler: async (ctx, args) => {
        seen.calls.push(args as Record<string, unknown>);
        return real._handler(ctx, args);
      },
    }),
  };
});

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;
const asAdmin = (t: T) => t.withIdentity(ADMIN);

beforeEach(() => {
  seen.calls = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
});

async function seed(t: T, counts: Record<string, number> = {}, withInserts = true) {
  return t.run(async (ctx) => {
    const row = async (
      level: "sport" | "year" | "setName" | "variantType" | "insert" | "parallel",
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
    const set = await row("setName", "Chrome", year, { subtreeCardCount: 0 });
    const inserts = withInserts ? await row("variantType", "Inserts", set) : undefined;
    // Each insert carries a SportLots id; a count is a fetch line for that id.
    const ins = async (name: string) =>
      row("insert", name, inserts as SO, { platformData: { sportlots: { s1: `sl-${name}` } } });
    const ids: Record<string, SO> = {};
    if (inserts) {
      for (const name of ["Stars", "Stars Gold", "Stars Red", "Aces", "Rookies", "Rookies Gold"]) ids[name] = await ins(name);
      // Stars already holds a parallel of its own.
      ids["Stars Blue"] = await row("parallel", "Stars Blue", ids["Stars"]);
      await ctx.db.patch(ids["Stars"], { children: [ids["Stars Blue"]] });
      await ctx.db.patch(inserts, { children: Object.values(ids).filter((id) => id !== ids["Stars Blue"]) });
    }
    await ctx.db.patch(set, { children: inserts ? [inserts] : [] });
    for (const [name, rowCount] of Object.entries(counts)) {
      await ctx.db.insert("marketplaceFetchCache", {
        setId: set,
        side: "sportlots",
        kind: "checklist",
        requestKey: `{"v":"${name}"}`,
        domain: "deployment",
        platformValue: `sl-${name}`,
        status: "ok",
        generation: 0,
        rowCount,
        createdByUserId: ADMIN.subject,
      });
    }
    return { sport, year, set, inserts: inserts as SO, ids };
  });
}

const rowOf = (t: T, id: SO) => t.run(async (ctx) => ctx.db.get(id));
const COUNTS = { Stars: 100, "Stars Gold": 100, "Stars Red": 90, Rookies: 50, "Rookies Gold": 50 };

describe("options", () => {
  test("equal what the dialog suggests on the same tree and counts (strict)", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, COUNTS);
    const out = await asAdmin(t).query(api.setUpGroup.options, { setId: w.set });
    if (!out.ok) throw new Error(out.message);
    // The dialog's own state, built here from what the step reads.
    const { tree, counts } = await t.run(async (ctx) => {
      const tree = await insertTreeOf(ctx, w.inserts);
      const read = await loadRowCardCounts(ctx, w.set, Date.now());
      const map = new Map<string, number>();
      for (const { insert, parallels } of tree) for (const r of [insert, ...parallels]) {
        const c = read(r);
        if (c !== undefined) map.set(r._id, c);
      }
      return { tree, counts: [...map] };
    });
    const state = buildInitialState(tree, { mode: "strict", counts: new Map(counts), settled: true });
    const expected = [...state.placement]
      .filter(([id, p]) => p.kind === "child" && state.rows.get(id)?.originalKind === "insert")
      .map(([id, p]) => [id, (p as { parentId: string }).parentId])
      .sort();
    const actual = out.inserts
      .filter((i) => i.suggestedParentRowId !== undefined)
      .map((i) => [i.rowId, i.suggestedParentRowId])
      .sort();
    expect(actual).toEqual(expected);
    // And in plain words: each Gold goes under its parent (counts equal), Red does not (90 != 100).
    expect(out.inserts.filter((i) => i.suggestedParentRowId).map((i) => i.name).sort()).toEqual(["Rookies Gold", "Stars Gold"]);
  });

  test("counts, parallels already held, and the suggested parent are listed", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, COUNTS);
    const out = await asAdmin(t).query(api.setUpGroup.options, { setId: w.set });
    if (!out.ok) throw new Error(out.message);
    const stars = out.inserts.find((i) => i.name === "Stars")!;
    expect(stars.cardCount).toBe(100);
    expect(stars.parallels.map((p) => p.name)).toEqual(["Stars Blue"]);
    expect(out.inserts.find((i) => i.name === "Stars Gold")?.suggestedParentRowId).toBe(w.ids["Stars"]);
    expect(out.inserts.find((i) => i.name === "Stars Red")?.suggestedParentRowId).toBeUndefined();
    expect(out.inserts.find((i) => i.name === "Aces")?.cardCount).toBeUndefined();
  });

  test("a set with no Insert type, and an id that is not a set", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, {}, false);
    expect(await asAdmin(t).query(api.setUpGroup.options, { setId: w.set })).toEqual({ ok: false, message: NO_INSERTS_MESSAGE });
    expect(await asAdmin(t).query(api.setUpGroup.options, { setId: w.year })).toMatchObject({ ok: false });
  });
});

describe("save", () => {
  test("acceptSuggested sends the suggestions as promotions, `automatic: strict`, and nothing else", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, COUNTS);
    const out = await asAdmin(t).action(api.setUpGroup.save, { setId: w.set, acceptSuggested: true });
    expect(out).toEqual({ ok: true, promoted: 2, skipped: [] });
    expect(seen.calls).toHaveLength(1);
    expect(seen.calls[0].promotions).toHaveLength(2);
    expect(seen.calls).toEqual([
      {
        variantTypeId: w.inserts,
        promotions: expect.arrayContaining([
          { insertId: w.ids["Rookies Gold"], targetInsertId: w.ids["Rookies"], automatic: "strict" },
          { insertId: w.ids["Stars Gold"], targetInsertId: w.ids["Stars"], automatic: "strict" },
        ]),
        demotions: [],
        reparentings: [],
      },
    ]);
    const moved = await rowOf(t, w.ids["Rookies Gold"]);
    expect(moved).toMatchObject({ level: "parallel", parentId: w.ids["Rookies"] });
    // The grouped parallel that was already there is untouched.
    expect(await rowOf(t, w.ids["Stars Blue"])).toMatchObject({ level: "parallel", parentId: w.ids["Stars"] });
  });

  test("a placement is a hand grouping (no `automatic`), and the suggestions are saved with it", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, COUNTS);
    const out = await asAdmin(t).action(api.setUpGroup.save, {
      setId: w.set,
      placements: [{ rowId: w.ids["Stars Red"], parentRowId: w.ids["Stars"] }],
    });
    expect(out).toMatchObject({ ok: true, promoted: 3 });
    const [call] = seen.calls;
    expect(call.demotions).toEqual([]);
    expect(call.reparentings).toEqual([]);
    expect([...(call.promotions as Array<Record<string, unknown>>)].sort((a, b) => String(a.insertId).localeCompare(String(b.insertId)))).toEqual(
      [
        { insertId: w.ids["Rookies Gold"], targetInsertId: w.ids["Rookies"], automatic: "strict" },
        { insertId: w.ids["Stars Gold"], targetInsertId: w.ids["Stars"], automatic: "strict" },
        { insertId: w.ids["Stars Red"], targetInsertId: w.ids["Stars"] },
      ].sort((a, b) => String(a.insertId).localeCompare(String(b.insertId))),
    );
  });

  test("parentRowId null drops a suggestion for that row", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, COUNTS);
    const out = await asAdmin(t).action(api.setUpGroup.save, {
      setId: w.set,
      placements: [{ rowId: w.ids["Rookies Gold"], parentRowId: null }],
    });
    // Only the other suggestion (Stars Gold) is saved; the dropped one stays an insert.
    expect(out).toEqual({ ok: true, promoted: 1, skipped: [] });
    expect(seen.calls[0].promotions).toEqual([{ insertId: w.ids["Stars Gold"], targetInsertId: w.ids["Stars"], automatic: "strict" }]);
    expect(await rowOf(t, w.ids["Rookies Gold"])).toMatchObject({ level: "insert" });
  });

  test("B5: a parallel is never a placement, so no demotion or reparenting is ever sent", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, COUNTS);
    const before = await rowOf(t, w.ids["Stars Blue"]);
    // Ungroup it, and move it under another insert: both are the operator's.
    for (const parentRowId of [null, w.ids["Rookies"]]) {
      const out = await asAdmin(t).action(api.setUpGroup.save, {
        setId: w.set,
        placements: [{ rowId: w.ids["Stars Blue"], parentRowId }],
      });
      expect(out).toMatchObject({ ok: false, message: NOT_AN_INSERT_MESSAGE });
    }
    // A parallel as the target is no insert either.
    expect(
      await asAdmin(t).action(api.setUpGroup.save, {
        setId: w.set,
        placements: [{ rowId: w.ids["Aces"], parentRowId: w.ids["Stars Blue"] }],
      }),
    ).toMatchObject({ ok: false, message: NOT_AN_INSERT_MESSAGE });
    expect(seen.calls).toHaveLength(0);
    expect(await rowOf(t, w.ids["Stars Blue"])).toEqual(before);
  });

  test("the dialog's own refusals stand: a row holding parallels cannot move; a target that is moving is no target", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, {});
    // Stars holds Stars Blue.
    const holds = await asAdmin(t).action(api.setUpGroup.save, {
      setId: w.set,
      placements: [{ rowId: w.ids["Stars"], parentRowId: w.ids["Aces"] }],
    });
    expect(holds).toMatchObject({ ok: false, message: expect.stringContaining('"Stars" can\'t go under "Aces"') });
    // Aces under Rookies, then Rookies Gold under Aces: Aces is moving, so it is no target (and nothing is written).
    const chain = await asAdmin(t).action(api.setUpGroup.save, {
      setId: w.set,
      placements: [
        { rowId: w.ids["Aces"], parentRowId: w.ids["Rookies"] },
        { rowId: w.ids["Rookies Gold"], parentRowId: w.ids["Aces"] },
      ],
    });
    expect(chain).toMatchObject({ ok: false });
    // An insert under itself.
    const self = await asAdmin(t).action(api.setUpGroup.save, {
      setId: w.set,
      placements: [{ rowId: w.ids["Aces"], parentRowId: w.ids["Aces"] }],
    });
    expect(self).toMatchObject({ ok: false });
    expect(seen.calls).toHaveLength(0);
    expect(await rowOf(t, w.ids["Aces"])).toMatchObject({ level: "insert" });
  });

  test("S5: a row of another set is refused, whatever its level", async () => {
    const t = convexTest(schema, modules);
    const mine = await seed(t, COUNTS);
    const other = await seed(t, COUNTS);
    for (const placements of [
      [{ rowId: other.ids["Aces"], parentRowId: mine.ids["Rookies"] }],
      [{ rowId: mine.ids["Aces"], parentRowId: other.ids["Rookies"] }],
      [{ rowId: other.inserts, parentRowId: null }],
      [{ rowId: mine.set, parentRowId: null }],
    ]) {
      const out = await asAdmin(t).action(api.setUpGroup.save, { setId: mine.set, placements });
      expect(out).toMatchObject({ ok: false, message: NOT_AN_INSERT_MESSAGE });
    }
    expect(seen.calls).toHaveLength(0);
    expect(await rowOf(t, other.ids["Aces"])).toMatchObject({ level: "insert", parentId: other.inserts });
  });

  test("it must be asked for something, and not for more than a save holds", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, COUNTS);
    expect(await asAdmin(t).action(api.setUpGroup.save, { setId: w.set })).toMatchObject({ ok: false, message: NOTHING_ASKED_MESSAGE });
    expect(await asAdmin(t).action(api.setUpGroup.save, { setId: w.set, acceptSuggested: false, placements: [] })).toMatchObject({
      ok: false,
      message: NOTHING_ASKED_MESSAGE,
    });
    const many = Array.from({ length: 201 }, () => ({ rowId: w.ids["Aces"], parentRowId: null }));
    expect(await asAdmin(t).action(api.setUpGroup.save, { setId: w.set, placements: many })).toMatchObject({
      ok: false,
      message: TOO_MANY_PLACEMENTS_MESSAGE,
    });
    expect(seen.calls).toHaveLength(0);
  });

  test("a placed insert is a parallel afterwards, so the same save is refused the second time", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, {});
    // Between the read and the write the target is deleted: the mutation refuses (a stale screen).
    const out = await (async () => {
      const call = asAdmin(t).action(api.setUpGroup.save, {
        setId: w.set,
        placements: [{ rowId: w.ids["Aces"], parentRowId: w.ids["Rookies"] }],
      });
      return call;
    })();
    expect(out).toMatchObject({ ok: true, promoted: 1 });
    // Same plan again: Aces is a parallel now, so it is no insert to place.
    const again = await asAdmin(t).action(api.setUpGroup.save, {
      setId: w.set,
      placements: [{ rowId: w.ids["Aces"], parentRowId: w.ids["Rookies"] }],
    });
    expect(again).toMatchObject({ ok: false, message: NOT_AN_INSERT_MESSAGE });
  });

  test("a member is refused, and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t, COUNTS);
    const member = t.withIdentity(MEMBER);
    await expect(member.query(api.setUpGroup.options, { setId: w.set })).rejects.toThrow(/admin access required/i);
    await expect(member.action(api.setUpGroup.save, { setId: w.set, acceptSuggested: true })).rejects.toThrow(/admin access required/i);
    await expect(t.query(api.setUpGroup.options, { setId: w.set })).rejects.toThrow(/not authenticated/i);
    expect(seen.calls).toHaveLength(0);
  });
});
