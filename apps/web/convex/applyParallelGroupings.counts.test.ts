/**
 * NEO-854 — an AUTOMATIC promotion is re-checked against the rows' card counts
 * by the server, from stored data, and skipped when it no longer qualifies.
 * A promotion without the marker is a hand grouping and is never checked.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { groupingRefusal } from "./selectorOptions";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = {
  subject: "admin_user_counts_001",
  issuer: "https://clerk.example.com",
  tokenIdentifier: "clerk|admin_user_counts_001",
  name: "Admin User",
  role: "admin",
};
const NOW = 1_000_000;

type T = ReturnType<typeof convexTest>;
type RowId = Id<"selectorOptions">;

async function seed(t: T) {
  return t.run(async (ctx) => {
    const setId = await ctx.db.insert("selectorOptions", {
      level: "setName",
      value: "2026 Bowman",
      platformData: {},
      children: [],
      lastUpdated: NOW,
    });
    const variantTypeId = await ctx.db.insert("selectorOptions", {
      level: "variantType",
      value: "Inserts",
      parentId: setId,
      platformData: {},
      children: [],
      lastUpdated: NOW,
    });
    return { setId, variantTypeId };
  });
}

async function addInsert(
  t: T,
  variantTypeId: RowId,
  value: string,
  platformData: Record<string, Record<string, string>> = {},
): Promise<RowId> {
  return t.run(async (ctx) => {
    const id = await ctx.db.insert("selectorOptions", {
      level: "insert",
      value,
      parentId: variantTypeId,
      platformData,
      children: [],
      lastUpdated: NOW,
    });
    const parent = (await ctx.db.get(variantTypeId))!;
    await ctx.db.patch(variantTypeId, { children: [...parent.children, id] });
    return id;
  });
}

/** A ready checklist with one section per entry, and each row linked to its section. */
async function checklistCounts(
  t: T,
  setId: RowId,
  counts: Array<{ row: RowId; cards: number }>,
) {
  await t.run(async (ctx) => {
    const checklistId = await ctx.db.insert("publishedChecklists", {
      setId,
      status: "ready",
      fileName: "checklist.csv",
      format: "csv",
      createdByUserId: ADMIN.subject,
      startedAt: NOW,
      lastActivityAt: NOW,
      finishedAt: NOW,
      sectionCount: counts.length,
      rowCount: counts.reduce((n, c) => n + c.cards, 0),
      byteSize: 1,
    });
    let ordinal = 0;
    for (const { row, cards } of counts) {
      const sectionKey = `section ${ordinal}`;
      await ctx.db.insert("publishedChecklistSections", {
        checklistId,
        ordinal,
        name: sectionKey,
        sectionKey,
        rowCount: cards,
        byteSize: 1,
        chunkCount: 0,
      });
      await ctx.db.insert("publishedChecklistLinks", {
        setId,
        selectorOptionId: row,
        sectionKey,
        createdAt: NOW,
        createdByUserId: ADMIN.subject,
      });
      ordinal += 1;
    }
  });
}

async function fetchLine(
  t: T,
  setId: RowId,
  line: { side: "bsc" | "sportlots"; platformValue: string; rowCount: number },
) {
  await t.run(async (ctx) => {
    await ctx.db.insert("marketplaceFetchCache", {
      setId,
      side: line.side,
      kind: "checklist",
      requestKey: `{"v":"${line.platformValue}"}`,
      domain: "deployment",
      platformValue: line.platformValue,
      status: "ok",
      generation: 0,
      rowCount: line.rowCount,
      createdByUserId: ADMIN.subject,
    });
  });
}

const apply = (
  t: T,
  variantTypeId: RowId,
  promotions: Array<{ insertId: RowId; targetInsertId: RowId; automatic?: "strict" | "mismatch" }>,
) =>
  t
    .withIdentity(ADMIN)
    .mutation(api.selectorOptions.applyParallelGroupings, { variantTypeId, promotions, demotions: [] });

const levelOf = (t: T, id: RowId) => t.run(async (ctx) => (await ctx.db.get(id))!.level);

describe("applyParallelGroupings — automatic promotions re-check the card counts (NEO-854)", () => {
  test("Angry Runs 20 / Angry Runs Autographs 10: an automatic promotion is skipped, both stay inserts", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const parent = await addInsert(t, variantTypeId, "Angry Runs");
    const child = await addInsert(t, variantTypeId, "Angry Runs Autographs");
    await checklistCounts(t, setId, [
      { row: parent, cards: 20 },
      { row: child, cards: 10 },
    ]);

    for (const mode of ["strict", "mismatch"] as const) {
      const res = await apply(t, variantTypeId, [{ insertId: child, targetInsertId: parent, automatic: mode }]);
      expect(res).toEqual({ success: true, promoted: 0, demoted: 0, reparented: 0, skipped: [child] });
      expect(await levelOf(t, child)).toBe("insert");
      expect(await levelOf(t, parent)).toBe("insert");
    }
  });

  test("equal counts: the automatic promotion applies", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const parent = await addInsert(t, variantTypeId, "Stadium Credentials Autographs");
    const child = await addInsert(t, variantTypeId, "Stadium Credentials Autographs Black Foil");
    await checklistCounts(t, setId, [
      { row: parent, cards: 18 },
      { row: child, cards: 18 },
    ]);

    const res = await apply(t, variantTypeId, [{ insertId: child, targetInsertId: parent, automatic: "strict" }]);
    expect(res).toMatchObject({ promoted: 1, skipped: [] });
    expect(await levelOf(t, child)).toBe("parallel");
  });

  test("the same plan without the marker is a hand grouping: applied whatever the counts", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const parent = await addInsert(t, variantTypeId, "Angry Runs");
    const child = await addInsert(t, variantTypeId, "Angry Runs Autographs");
    await checklistCounts(t, setId, [
      { row: parent, cards: 20 },
      { row: child, cards: 10 },
    ]);

    const res = await apply(t, variantTypeId, [{ insertId: child, targetInsertId: parent }]);
    expect(res).toEqual({ success: true, promoted: 1, demoted: 0, reparented: 0, skipped: [] });
    expect(await levelOf(t, child)).toBe("parallel");
  });

  test("a missing count: strict skips it, mismatch (the popup) still groups by name", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const parent = await addInsert(t, variantTypeId, "Angry Runs");
    const strictChild = await addInsert(t, variantTypeId, "Angry Runs Autographs");
    const looseChild = await addInsert(t, variantTypeId, "Angry Runs Gold");
    await checklistCounts(t, setId, [{ row: parent, cards: 20 }]); // the children have none

    const res = await apply(t, variantTypeId, [
      { insertId: strictChild, targetInsertId: parent, automatic: "strict" },
      { insertId: looseChild, targetInsertId: parent, automatic: "mismatch" },
    ]);
    expect(res).toMatchObject({ promoted: 1, skipped: [strictChild] });
    expect(await levelOf(t, strictChild)).toBe("insert");
    expect(await levelOf(t, looseChild)).toBe("parallel");
  });

  test("the rest of the call applies around a skipped entry, a demotion and a hand grouping included", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const parent = await addInsert(t, variantTypeId, "Angry Runs");
    const bad = await addInsert(t, variantTypeId, "Angry Runs Autographs");
    const good = await addInsert(t, variantTypeId, "Angry Runs Gold");
    const hand = await addInsert(t, variantTypeId, "Unrelated");
    await checklistCounts(t, setId, [
      { row: parent, cards: 20 },
      { row: bad, cards: 10 },
      { row: good, cards: 20 },
      { row: hand, cards: 3 },
    ]);

    const res = await apply(t, variantTypeId, [
      { insertId: bad, targetInsertId: parent, automatic: "strict" },
      { insertId: good, targetInsertId: parent, automatic: "strict" },
      { insertId: hand, targetInsertId: parent },
    ]);
    expect(res).toMatchObject({ promoted: 2, skipped: [bad] });
    expect(await levelOf(t, bad)).toBe("insert");
    expect(await levelOf(t, good)).toBe("parallel");
    expect(await levelOf(t, hand)).toBe("parallel");
  });

  test("counts come from stored data: the marketplace count stands in when a row has no checklist section, and the checklist wins when it has one", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const parent = await addInsert(t, variantTypeId, "Angry Runs", { bsc: { b0: "angry-runs" } });
    const sameFetch = await addInsert(t, variantTypeId, "Angry Runs Gold", { bsc: { b0: "angry-runs-gold" } });
    const otherFetch = await addInsert(t, variantTypeId, "Angry Runs Autographs", { sportlots: { s0: "991" } });
    await fetchLine(t, setId, { side: "bsc", platformValue: "angry-runs", rowCount: 20 });
    await fetchLine(t, setId, { side: "bsc", platformValue: "angry-runs-gold", rowCount: 20 });
    await fetchLine(t, setId, { side: "sportlots", platformValue: "991", rowCount: 10 });

    const res = await apply(t, variantTypeId, [
      { insertId: sameFetch, targetInsertId: parent, automatic: "strict" },
      { insertId: otherFetch, targetInsertId: parent, automatic: "strict" },
    ]);
    expect(res).toMatchObject({ promoted: 1, skipped: [otherFetch] });

    // A checklist count beats the marketplace's for the same row (the hook's precedence).
    const t2 = convexTest(schema, modules);
    const s2 = await seed(t2);
    const p2 = await addInsert(t2, s2.variantTypeId, "Angry Runs", { bsc: { b0: "angry-runs" } });
    const c2 = await addInsert(t2, s2.variantTypeId, "Angry Runs Gold", { bsc: { b0: "angry-runs-gold" } });
    await fetchLine(t2, s2.setId, { side: "bsc", platformValue: "angry-runs", rowCount: 20 });
    await fetchLine(t2, s2.setId, { side: "bsc", platformValue: "angry-runs-gold", rowCount: 20 });
    await checklistCounts(t2, s2.setId, [{ row: c2, cards: 7 }]);
    const res2 = await apply(t2, s2.variantTypeId, [{ insertId: c2, targetInsertId: p2, automatic: "strict" }]);
    expect(res2).toMatchObject({ promoted: 0, skipped: [c2] });
  });

  test("a fetch that has not finished is not a count", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const parent = await addInsert(t, variantTypeId, "Angry Runs", { bsc: { b0: "angry-runs" } });
    const child = await addInsert(t, variantTypeId, "Angry Runs Gold", { bsc: { b0: "angry-runs-gold" } });
    await fetchLine(t, setId, { side: "bsc", platformValue: "angry-runs", rowCount: 20 });
    await t.run(async (ctx) => {
      await ctx.db.insert("marketplaceFetchCache", {
        setId,
        side: "bsc",
        kind: "checklist",
        requestKey: "{\"v\":\"angry-runs-gold\"}",
        domain: "deployment",
        platformValue: "angry-runs-gold",
        status: "failed",
        generation: 0,
        rowCount: 20,
        createdByUserId: ADMIN.subject,
      });
    });
    const res = await apply(t, variantTypeId, [{ insertId: child, targetInsertId: parent, automatic: "strict" }]);
    expect(res).toMatchObject({ promoted: 0, skipped: [child] });
  });

  test("a fetch still marked fetching long ago (stale) is not a count", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const parent = await addInsert(t, variantTypeId, "Angry Runs", { bsc: { b0: "angry-runs" } });
    const child = await addInsert(t, variantTypeId, "Angry Runs Gold", { bsc: { b0: "angry-runs-gold" } });
    await fetchLine(t, setId, { side: "bsc", platformValue: "angry-runs", rowCount: 20 });
    await t.run(async (ctx) => {
      await ctx.db.insert("marketplaceFetchCache", {
        setId,
        side: "bsc",
        kind: "checklist",
        requestKey: "{\"v\":\"angry-runs-gold\"}",
        domain: "deployment",
        platformValue: "angry-runs-gold",
        status: "fetching",
        attemptStartedAt: 1,
        generation: 0,
        rowCount: 20,
        createdByUserId: ADMIN.subject,
      });
    });
    const res = await apply(t, variantTypeId, [{ insertId: child, targetInsertId: parent, automatic: "strict" }]);
    expect(res).toMatchObject({ promoted: 0, skipped: [child] });
  });
});

describe("applyParallelGroupings — the count check comes after the scope checks (NEO-854)", () => {
  /** A second variant type under the same set, holding one insert of its own. */
  async function otherType(t: T, setId: RowId, value: string) {
    return t.run(async (ctx) => {
      const vt = await ctx.db.insert("selectorOptions", {
        level: "variantType",
        value: "Inserts 2",
        parentId: setId,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      const id = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value,
        parentId: vt,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      return { vt, id };
    });
  }
  const parentOf = (t: T, id: RowId) => t.run(async (ctx) => (await ctx.db.get(id))!.parentId);

  test("a source that belongs to another variant type is refused as moved, not reported as a count mismatch, and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const parent = await addInsert(t, variantTypeId, "Angry Runs");
    const { vt, id: stray } = await otherType(t, setId, "Angry Runs Stray");
    await checklistCounts(t, setId, [
      { row: parent, cards: 20 },
      { row: stray, cards: 10 }, // would be a mismatch if it were judged
    ]);

    await expect(
      apply(t, variantTypeId, [{ insertId: stray, targetInsertId: parent, automatic: "strict" }]),
    ).rejects.toThrow(groupingRefusal.moved("Angry Runs Stray"));
    expect(await levelOf(t, stray)).toBe("insert");
    expect(await parentOf(t, stray)).toBe(vt);
  });

  test("a target that belongs to another variant type is refused as not an insert here, and nothing is written", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const child = await addInsert(t, variantTypeId, "Angry Runs Gold");
    const { id: stray } = await otherType(t, setId, "Angry Runs");
    await checklistCounts(t, setId, [
      { row: stray, cards: 20 },
      { row: child, cards: 10 },
    ]);

    await expect(
      apply(t, variantTypeId, [{ insertId: child, targetInsertId: stray, automatic: "strict" }]),
    ).rejects.toThrow(groupingRefusal.notAnInsert("Angry Runs"));
    expect(await levelOf(t, child)).toBe("insert");
    expect(await parentOf(t, child)).toBe(variantTypeId);
  });

  test("a missing row still gets the usual refusal", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const parent = await addInsert(t, variantTypeId, "Angry Runs");
    const child = await addInsert(t, variantTypeId, "Angry Runs Gold");
    await checklistCounts(t, setId, [
      { row: parent, cards: 20 },
      { row: child, cards: 10 },
    ]);
    await t.run(async (ctx) => ctx.db.delete(parent));

    await expect(
      apply(t, variantTypeId, [{ insertId: child, targetInsertId: parent, automatic: "strict" }]),
    ).rejects.toThrow(groupingRefusal.gone());
    expect(await levelOf(t, child)).toBe("insert");
  });

  test("a target the same plan demotes is judged, not refused", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const grand = await addInsert(t, variantTypeId, "Angry");
    const parentId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("selectorOptions", {
        level: "parallel",
        value: "Angry Runs",
        parentId: grand,
        platformData: {},
        children: [],
        lastUpdated: NOW,
      });
      await ctx.db.patch(grand, { children: [id] });
      return id;
    });
    const child = await addInsert(t, variantTypeId, "Angry Runs Gold");
    await checklistCounts(t, setId, [
      { row: parentId, cards: 20 },
      { row: child, cards: 10 },
    ]);
    const res = await t.withIdentity(ADMIN).mutation(api.selectorOptions.applyParallelGroupings, {
      variantTypeId,
      promotions: [{ insertId: child, targetInsertId: parentId, automatic: "strict" }],
      demotions: [{ parallelId: parentId }],
    });
    expect(res).toMatchObject({ demoted: 1, promoted: 0, skipped: [child] });
  });

  test("the same row named twice: the last entry decides, and it is reported once", async () => {
    const t = convexTest(schema, modules);
    const { setId, variantTypeId } = await seed(t);
    const parent = await addInsert(t, variantTypeId, "Angry Runs");
    const child = await addInsert(t, variantTypeId, "Angry Runs Gold");
    await checklistCounts(t, setId, [
      { row: parent, cards: 20 },
      { row: child, cards: 10 },
    ]);

    // Automatic and failing, then by hand: the hand grouping is the last word.
    const hand = await apply(t, variantTypeId, [
      { insertId: child, targetInsertId: parent, automatic: "strict" },
      { insertId: child, targetInsertId: parent },
    ]);
    expect(hand).toMatchObject({ promoted: 1, skipped: [] });
    expect(await levelOf(t, child)).toBe("parallel");

    const t2 = convexTest(schema, modules);
    const s2 = await seed(t2);
    const p2 = await addInsert(t2, s2.variantTypeId, "Angry Runs");
    const c2 = await addInsert(t2, s2.variantTypeId, "Angry Runs Gold");
    await checklistCounts(t2, s2.setId, [
      { row: p2, cards: 20 },
      { row: c2, cards: 10 },
    ]);
    // By hand, then automatic and failing: the skipped entry is the last word.
    const auto = await apply(t2, s2.variantTypeId, [
      { insertId: c2, targetInsertId: p2 },
      { insertId: c2, targetInsertId: p2, automatic: "strict" },
      { insertId: c2, targetInsertId: p2, automatic: "mismatch" },
    ]);
    expect(auto).toMatchObject({ promoted: 0, skipped: [c2] });
    expect(await levelOf(t2, c2)).toBe("insert");
  });
});
