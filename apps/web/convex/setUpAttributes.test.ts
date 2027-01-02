/**
 * NEO-941 (P2-B2) — `setUpAttributes.grid` and `setUpAttributes.save`: the MCP's Attributes step.
 *
 * `grid` reads the rows `attributesRowsOfSet` gives the screen (and `fillOfferedTotals`); `save` goes
 * through the same mutations the grid's cells call. The S5 refusals (a row of another set, a field
 * that does not apply, a key outside the list, caps, missing teams) are each pinned with a check that
 * nothing was written.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { teamRowFields } from "./lib/teamRow";
import { FEATURE_TEXT_MAX } from "./selectorOptions";
import { ATTRIBUTE_TEXT_MAX, ATTRIBUTE_FEATURES, MAX_ATTRIBUTE_CHANGES } from "./lib/attributeFields";
import { EXPECTED_FEATURES } from "./features/expectedFeatures";
import { DOES_NOT_APPLY_MESSAGE, LEAGUES_WHOLE_SET_ONLY_MESSAGE, NOT_A_ROW_MESSAGE, NOT_A_SET_MESSAGE, NO_CHANGES_MESSAGE, TOO_MANY_CHANGES_MESSAGE, WHOLE_SET_ONLY_MESSAGE } from "./setUpAttributes";

const modules = (import.meta as unknown as {
  glob: (pattern: string) => Record<string, () => Promise<unknown>>;
}).glob("./**/*.*s");

const ADMIN = { subject: "admin_neo941_attr", role: "admin" };
const MEMBER = { subject: "member_neo941_attr" };
const NOW = 1_700_000_000_000;

type T = ReturnType<typeof convexTest>;
type SO = Id<"selectorOptions">;
const asAdmin = (t: T) => t.withIdentity(ADMIN);

async function seed(t: T) {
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
    const base = await row("variantType", "Base", set);
    const inserts = await row("variantType", "Inserts", set);
    const rookies = await row("insert", "Rookies", inserts);
    const aces = await row("insert", "Aces", inserts);
    const refractor = await row("parallel", "Refractor", rookies);
    await ctx.db.patch(set, { children: [base, inserts] });
    await ctx.db.patch(inserts, { children: [rookies, aces] });
    await ctx.db.patch(rookies, { children: [refractor] });
    const team = await ctx.db.insert("teams", {
      ...teamRowFields({ location: "New York", name: "Yankees" }),
      sportId: sport,
      lastUpdated: NOW,
    });
    return { sport, year, set, base, inserts, rookies, aces, refractor, team };
  });
}

const rowOf = (t: T, id: SO) => t.run(async (ctx) => ctx.db.get(id));
const snapshot = (t: T) => t.run(async (ctx) => ctx.db.query("selectorOptions").collect());

describe("grid", () => {
  test("the screen's rows in the screen's order, with the values its cells show", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await asAdmin(t).mutation(api.selectorOptions.setSelectorOptionFeature, { selectorOptionId: w.rookies, key: "totalCardCount", value: "120" });
    await asAdmin(t).mutation(api.selectorOptions.setSelectorOptionTeams, { selectorOptionId: w.set, teamIds: [w.team] });
    const out = await asAdmin(t).query(api.setUpAttributes.grid, { setId: w.set });
    if (!out.ok) throw new Error(out.message);
    expect(out.nextCursor).toBeNull();
    expect(out.rows.map((r) => [r.name, r.role, r.parentRowId ?? null])).toEqual([
      ["Chrome", "set", null],
      ["Base", "base", null],
      ["Aces", "insert", null],
      ["Rookies", "insert", null],
      ["Refractor", "insertParallel", w.rookies],
    ]);
    const [set, base, aces, rookies] = out.rows;
    expect(set.teams).toEqual({ teams: [{ teamId: w.team, name: "New York Yankees" }], noTeam: false });
    expect(set.fieldsOff).toEqual(["parallelTitles", "autographFormat", "feature:defaultPrintRun"]);
    expect(set.autographFormat).toBeUndefined();
    expect(base.autographFormat).toBe("");
    expect(rookies.features.totalCardCount).toBe("120");
    expect(rookies.parallelCount).toBe(1);
    expect(rookies.parallelTitles).toBe(false);
    // Aces has no parallel, so Self Titled Parallels does not apply.
    expect(aces.parallelTitles).toBeUndefined();
    expect(aces.fieldsOff).toEqual(["parallelTitles"]);
  });

  test("pages of at most 100 rows, with a cursor", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await t.run(async (ctx) => {
      for (let i = 0; i < 110; i++) {
        const id = await ctx.db.insert("selectorOptions", {
          level: "insert",
          value: `Insert ${String(i).padStart(3, "0")}`,
          parentId: w.inserts,
          platformData: {},
          children: [],
          lastUpdated: NOW,
        });
        const parent = await ctx.db.get(w.inserts);
        await ctx.db.patch(w.inserts, { children: [...(parent?.children ?? []), id] });
      }
    });
    const first = await asAdmin(t).query(api.setUpAttributes.grid, { setId: w.set });
    if (!first.ok) throw new Error(first.message);
    expect(first.rows).toHaveLength(100);
    expect(first.nextCursor).toBe("100");
    const second = await asAdmin(t).query(api.setUpAttributes.grid, { setId: w.set, cursor: first.nextCursor! });
    if (!second.ok) throw new Error(second.message);
    // the set, the Base, 112 inserts and Refractor: 115 rows.
    expect(second.rows).toHaveLength(15);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.rows, ...second.rows].map((r) => r.rowId)).size).toBe(first.rows.length + second.rows.length);
  });

  test("the catalog lists the attributes `save` accepts, and no id leaves the set", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const out = await asAdmin(t).query(api.setUpAttributes.grid, { setId: w.set });
    if (!out.ok) throw new Error(out.message);
    expect(out.catalog.map((c) => c.key)).toEqual(ATTRIBUTE_FEATURES.map((f) => f.key));
    expect(out.catalog.some((c) => c.key === "autographFormat" || c.key === "signedBy")).toBe(false);
    expect(out.autographFormats).toEqual(["On Card", "Sticker/Label"]);
    expect(out.catalog.find((c) => c.key === "shortPrint")).toMatchObject({ kind: "choice", choices: ["SP", "SSP"] });
    expect(out.catalog.find((c) => c.key === "totalCardCount")?.kind).toBe("number");
  });

  test("an id that is not a set; a member is refused", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    expect(await asAdmin(t).query(api.setUpAttributes.grid, { setId: w.year })).toEqual({ ok: false, message: NOT_A_SET_MESSAGE });
    await expect(t.withIdentity(MEMBER).query(api.setUpAttributes.grid, { setId: w.set })).rejects.toThrow(/admin access required/i);
  });
});

describe("save", () => {
  test("applies each kind of change through the screen's own mutations", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await t.run(async (ctx) => {
      const r = await ctx.db.get(w.rookies);
      await ctx.db.patch(w.refractor, { features: { ...(r?.features ?? {}) } });
    });
    const out = await asAdmin(t).action(api.setUpAttributes.save, {
      setId: w.set,
      changes: [
        { rowId: w.rookies, field: "shortName", value: "Rookies" },
        { rowId: w.rookies, field: "parallelTitles", on: true },
        { rowId: w.rookies, field: "autographFormat", value: "On Card" },
        { rowId: w.rookies, field: "feature", key: "totalCardCount", value: "99999" },
        { rowId: w.base, field: "feature", key: "shortPrint", value: "SP" },
        { rowId: w.set, field: "teams", teamIds: [w.team] },
      ],
    });
    expect(out).toMatchObject({ ok: true, applied: 6 });
    const rookies = await rowOf(t, w.rookies);
    expect(rookies?.metadata?.listingShortName).toBe("Rookies");
    expect(rookies?.metadata?.parallelsNameThemselves).toBe(true);
    expect(rookies?.features?.autographFormat).toBe("On Card");
    expect(rookies?.features?.totalCardCount).toBe("99999");
    // An insert's autograph format carries down to its parallels, as the grid does.
    expect((await rowOf(t, w.refractor))?.features?.autographFormat).toBe("On Card");
    expect((await rowOf(t, w.base))?.features?.shortPrint).toBe("SP");
    expect((await rowOf(t, w.set))?.teamIds).toEqual([w.team]);
  });

  test("S5: each refusal says why, the rest still apply, and the refused ones write nothing", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const other = await seed(t);
    const before = await snapshot(t);
    const refused = await asAdmin(t).action(api.setUpAttributes.save, {
      setId: w.set,
      changes: [
        { rowId: other.rookies, field: "shortName", value: "Nope" }, // another set's row
        { rowId: w.inserts, field: "shortName", value: "Nope" }, // a variant type, not a grid row
        { rowId: w.year, field: "feature", key: "totalCardCount", value: "1" }, // not under the set
        { rowId: w.aces, field: "parallelTitles", on: true }, // no parallel: does not apply
        { rowId: w.set, field: "autographFormat", value: "On Card" }, // the set row has none
        { rowId: w.set, field: "feature", key: "defaultPrintRun", value: "99" },
        { rowId: w.aces, field: "feature", key: "notAnAttribute", value: "x" },
        { rowId: w.aces, field: "feature", key: "autographFormat", value: "On Card" }, // own door
        { rowId: w.aces, field: "feature", key: "signedBy", value: "x" },
        { rowId: w.aces, field: "shortName", value: "x".repeat(81) },
        { rowId: w.aces, field: "feature", key: "totalCardCount", value: "100000" },
        { rowId: w.aces, field: "feature", key: "totalCardCount", value: "-1" },
        { rowId: w.aces, field: "feature", key: "totalCardCount", value: "12.5" },
        { rowId: w.aces, field: "feature", key: "releaseDate", value: "x".repeat(ATTRIBUTE_TEXT_MAX + 1) },
        { rowId: w.aces, field: "feature", key: "releaseDate", value: "a‮b" },
        { rowId: w.aces, field: "feature", key: "shortPrint", value: "XL" },
        { rowId: w.aces, field: "feature", key: "isReprint", value: "yes" },
        { rowId: w.aces, field: "teams", teamIds: [w.team] }, // teams are the whole set's
        { rowId: w.set, field: "teams", teamIds: Array.from({ length: 9 }, () => w.team) },
        { rowId: w.aces, field: "shortName", value: "Aces" }, // this one is fine
      ],
    });
    if (!refused.ok) throw new Error(refused.message);
    expect(refused.applied).toBe(1);
    const failures = refused.results.filter((r) => !r.ok);
    expect(failures).toHaveLength(19);
    expect(failures.every((f) => !f.ok && f.message.length > 0)).toBe(true);
    expect(refused.results.slice(0, 3).map((r) => !r.ok && r.message)).toEqual([NOT_A_ROW_MESSAGE, NOT_A_ROW_MESSAGE, NOT_A_ROW_MESSAGE]);
    expect(refused.results.slice(3, 6).map((r) => !r.ok && r.message)).toEqual([DOES_NOT_APPLY_MESSAGE, DOES_NOT_APPLY_MESSAGE, DOES_NOT_APPLY_MESSAGE]);
    expect(refused.results[17]).toMatchObject({ ok: false, message: WHOLE_SET_ONLY_MESSAGE });
    // Only Aces' short name changed, anywhere.
    const after = await snapshot(t);
    const changed = after.filter((row, i) => JSON.stringify(row) !== JSON.stringify(before.find((b) => b._id === row._id)));
    expect(changed.map((r) => r._id)).toEqual([w.aces]);
    expect(after.length).toBe(before.length);
  });

  test("a team that does not exist is the mutation's own refusal, and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const gone = await t.run(async (ctx) => {
      const id = await ctx.db.insert("teams", { ...teamRowFields({ location: "Gone", name: "Team" }), sportId: w.sport, lastUpdated: NOW });
      await ctx.db.delete(id);
      return id;
    });
    const out = await asAdmin(t).action(api.setUpAttributes.save, {
      setId: w.set,
      changes: [{ rowId: w.set, field: "teams", teamIds: [gone] }],
    });
    expect(out).toMatchObject({ ok: true, applied: 0, results: [{ index: 0, ok: false, message: "One of the selected teams no longer exists." }] });
    expect((await rowOf(t, w.set))?.teamIds ?? []).toEqual([]);
  });

  test("a value of '' clears, and No Team is set on the whole set", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await asAdmin(t).action(api.setUpAttributes.save, {
      setId: w.set,
      changes: [{ rowId: w.aces, field: "feature", key: "totalCardCount", value: "10" }, { rowId: w.set, field: "teams", teamIds: [], noTeam: true }],
    });
    expect((await rowOf(t, w.aces))?.features?.totalCardCount).toBe("10");
    expect((await rowOf(t, w.set))?.noTeamDefault).toBeTruthy();
    await asAdmin(t).action(api.setUpAttributes.save, {
      setId: w.set,
      changes: [{ rowId: w.aces, field: "feature", key: "totalCardCount", value: "" }],
    });
    expect((await rowOf(t, w.aces))?.features?.totalCardCount).toBeUndefined();
  });

  test("none, or more than a save holds, is refused whole; an id that is not a set; a member", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    expect(await asAdmin(t).action(api.setUpAttributes.save, { setId: w.set, changes: [] })).toEqual({ ok: false, message: NO_CHANGES_MESSAGE });
    const many = Array.from({ length: MAX_ATTRIBUTE_CHANGES + 1 }, () => ({ rowId: w.aces, field: "shortName" as const, value: "x" }));
    expect(await asAdmin(t).action(api.setUpAttributes.save, { setId: w.set, changes: many })).toEqual({ ok: false, message: TOO_MANY_CHANGES_MESSAGE });
    expect((await rowOf(t, w.aces))?.metadata?.listingShortName).toBeUndefined();
    expect(
      await asAdmin(t).action(api.setUpAttributes.save, { setId: w.year, changes: [{ rowId: w.aces, field: "shortName", value: "x" }] }),
    ).toEqual({ ok: false, message: NOT_A_SET_MESSAGE });
    await expect(
      t.withIdentity(MEMBER).action(api.setUpAttributes.save, { setId: w.set, changes: [{ rowId: w.aces, field: "shortName", value: "x" }] }),
    ).rejects.toThrow(/admin access required/i);
  });
});

describe("NEO-1104: the lists under the other variant types", () => {
  /** Mail-In and Promo with lists (set order: Promo first, though made second), and a Proof with none. */
  async function seedOtherTypes(t: T, w: Awaited<ReturnType<typeof seed>>) {
    return t.run(async (ctx) => {
      const row = async (level: "variantType" | "insert", value: string, parentId: SO) =>
        ctx.db.insert("selectorOptions", { level, value, parentId, platformData: {}, children: [], lastUpdated: NOW });
      const mailIn = await row("variantType", "Mail-In", w.set);
      const promo = await row("variantType", "Promo", w.set);
      const proof = await row("variantType", "Proof", w.set);
      const redemption = await row("insert", "Redemption", mailIn);
      const arcade = await row("insert", "Arcade", mailIn);
      const national = await row("insert", "National", promo);
      await ctx.db.patch(w.set, { children: [w.base, w.inserts, promo, mailIn, proof] });
      await ctx.db.patch(mailIn, { children: [redemption, arcade] });
      await ctx.db.patch(promo, { children: [national] });
      return { mailIn, promo, proof, redemption, arcade, national };
    });
  }
  const rowsOf = async (t: T, setId: SO) => {
    const out = await asAdmin(t).query(api.setUpAttributes.grid, { setId });
    if (!out.ok) throw new Error(out.message);
    return out.rows;
  };

  test("after the inserts, by variant type in set order then A to Z; no row for a type with no lists", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const before = await rowsOf(t, w.set);
    await seedOtherTypes(t, w);
    const after = await rowsOf(t, w.set);
    // The set's own rows are exactly what they were; the lists follow them.
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length).map((r) => [r.name, r.role, r.parentRowId ?? null, r.parallelCount])).toEqual([
      ["National", "insert", null, 0],
      ["Arcade", "insert", null, 0],
      ["Redemption", "insert", null, 0],
    ]);
    for (const r of after.slice(before.length)) {
      expect(r.parallelTitles).toBeUndefined();
      expect(r.fieldsOff).toEqual(["parallelTitles"]);
      expect(r.autographFormat).toBe("");
    }
  });

  test("a type with no lists adds no row", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const before = await rowsOf(t, w.set);
    await t.run(async (ctx) => {
      const proof = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Proof",
        parentId: w.set,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      await ctx.db.patch(w.set, { children: [w.base, w.inserts, proof] });
    });
    expect(await rowsOf(t, w.set)).toEqual(before);
  });

  test("a save on a Mail-In and a Promo list is applied; Self Titled Parallels is refused", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const o = await seedOtherTypes(t, w);
    const out = await asAdmin(t).action(api.setUpAttributes.save, {
      setId: w.set,
      changes: [
        { rowId: o.redemption, field: "shortName", value: "Mail Away" },
        { rowId: o.redemption, field: "autographFormat", value: "On Card" },
        { rowId: o.national, field: "feature", key: "totalCardCount", value: "12" },
        { rowId: o.national, field: "feature", key: "isProspect", value: "true" },
        { rowId: o.redemption, field: "parallelTitles", on: true },
        // The variant type itself is still not a row.
        { rowId: o.mailIn, field: "shortName", value: "x" },
      ],
    });
    if (!out.ok) throw new Error(out.message);
    expect(out.results).toEqual([
      { index: 0, ok: true },
      { index: 1, ok: true },
      { index: 2, ok: true },
      { index: 3, ok: true },
      { index: 4, ok: false, message: DOES_NOT_APPLY_MESSAGE },
      { index: 5, ok: false, message: NOT_A_ROW_MESSAGE },
    ]);
    expect((await rowOf(t, o.redemption))?.metadata?.listingShortName).toBe("Mail Away");
    expect((await rowOf(t, o.redemption))?.features?.autographFormat).toBe("On Card");
    expect((await rowOf(t, o.redemption))?.metadata?.parallelsNameThemselves).toBeUndefined();
    expect((await rowOf(t, o.national))?.features).toMatchObject({ totalCardCount: "12", isProspect: "true" });
  });
});

describe("the caps match the mutations", () => {
  test("the text cap is the mutation's", () => {
    expect(ATTRIBUTE_TEXT_MAX).toBe(FEATURE_TEXT_MAX);
  });
  test("every offered feature is one the panel lists, and no key with its own door is offered", () => {
    for (const f of ATTRIBUTE_FEATURES) expect(EXPECTED_FEATURES).toContain(f);
    expect(ATTRIBUTE_FEATURES.map((f) => f.key)).not.toContain("league");
    expect(ATTRIBUTE_FEATURES.map((f) => f.key)).not.toContain("autographFormat");
  });
});

// NEO-1057 — the set's League: read on the whole-set row, saved as the whole list through the League
// control's own mutation.
describe("the set's leagues", () => {
  // A league change schedules the card cascade, which holds the set's lock until it has run.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const drain = (t: T) => t.finishAllScheduledFunctions(vi.runAllTimers);
  const league = (t: T, sportId: SO, name: string) =>
    t.run(async (ctx) =>
      ctx.db.insert("leagues", { sportId, name, nameNormalized: name.toLowerCase(), level: "major" as const, lastUpdated: NOW }),
    );
  const leaguesOfSetRow = async (t: T, setId: SO) => {
    const out = await asAdmin(t).query(api.setUpAttributes.grid, { setId });
    if (!out.ok) throw new Error(out.message);
    expect(out.rows.filter((r) => r.role !== "set").map((r) => r.leagues)).not.toContainEqual(expect.anything());
    return out.rows.find((r) => r.role === "set")!.leagues;
  };

  test("the whole-set row returns them, and save replaces the list, then clears it", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const ncaa = await league(t, w.sport, "NCAA");
    const nfl = await league(t, w.sport, "NFL");
    expect(await leaguesOfSetRow(t, w.set)).toEqual([]);

    const first = await asAdmin(t).action(api.setUpAttributes.save, {
      setId: w.set,
      changes: [{ rowId: w.set, field: "leagues", leagueIds: [nfl] }],
    });
    expect(first).toMatchObject({ ok: true, applied: 1 });
    expect(await leaguesOfSetRow(t, w.set)).toEqual([{ leagueId: nfl, name: "NFL" }]);

    await drain(t);
    await asAdmin(t).action(api.setUpAttributes.save, {
      setId: w.set,
      changes: [{ rowId: w.set, field: "leagues", leagueIds: [ncaa, nfl] }],
    });
    expect((await leaguesOfSetRow(t, w.set))!.map((l) => l.name).sort()).toEqual(["NCAA", "NFL"]);

    await drain(t);
    await asAdmin(t).action(api.setUpAttributes.save, {
      setId: w.set,
      changes: [{ rowId: w.set, field: "leagues", leagueIds: [] }],
    });
    expect(await leaguesOfSetRow(t, w.set)).toEqual([]);
    expect((await rowOf(t, w.set))!.leagueIds).toBeUndefined();
    await drain(t);
  });

  test("a set that already has cards takes a league too", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    await t.run(async (ctx) => ctx.db.patch(w.set, { subtreeCardCount: 12 }));
    const nfl = await league(t, w.sport, "NFL");
    const out = await asAdmin(t).action(api.setUpAttributes.save, {
      setId: w.set,
      changes: [{ rowId: w.set, field: "leagues", leagueIds: [nfl] }],
    });
    expect(out).toMatchObject({ ok: true, applied: 1 });
    expect(await leaguesOfSetRow(t, w.set)).toEqual([{ leagueId: nfl, name: "NFL" }]);
    await drain(t);
  });

  test("the control's own refusals come back, and only the whole set's row takes a league", async () => {
    const t = convexTest(schema, modules);
    const w = await seed(t);
    const otherSport = await t.run(async (ctx) =>
      ctx.db.insert("selectorOptions", {
        level: "sport", value: "Hockey", platformData: {}, children: [], lastUpdated: NOW,
      }),
    );
    const nhl = await league(t, otherSport, "NHL");
    const nfl = await league(t, w.sport, "NFL");
    const out = await asAdmin(t).action(api.setUpAttributes.save, {
      setId: w.set,
      changes: [
        { rowId: w.set, field: "leagues", leagueIds: [nhl] },
        { rowId: w.aces, field: "leagues", leagueIds: [nfl] },
      ],
    });
    expect(out).toEqual({
      ok: true,
      applied: 0,
      results: [
        { index: 0, ok: false, message: "NHL is a league in another sport." },
        { index: 1, ok: false, message: LEAGUES_WHOLE_SET_ONLY_MESSAGE },
      ],
    });
    expect((await rowOf(t, w.set))!.leagueIds).toBeUndefined();
    expect((await rowOf(t, w.aces))!.leagueIds).toBeUndefined();
  });
});
