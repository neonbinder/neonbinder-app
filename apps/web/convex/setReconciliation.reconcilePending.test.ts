/**
 * NEO-724 — `reconcilePending`, the Set Up wizard's pending count (read on demand, not
 * subscribed). The set's variant types, links and sections are read once and shared by the
 * Inserts and Parallels contexts; `readVariantSyncChecklistContext` without a shared object
 * (its `variantSyncChecklistContext` caller) reads as before.
 *
 * Fixture copied from `variantTypes.checklist.test.ts`.
 */

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import type { DatabaseReader } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { setRowChecklistSections } from "./lib/publishedChecklistSections";
import { readVariantSyncChecklistContext, type SetContextReads } from "./setReconciliation";

const modules = (
  import.meta as unknown as {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("./**/*.*s");

const ADMIN = { subject: "admin_reconcile_pending_724", role: "admin" };
type SO = Id<"selectorOptions">;

async function seed(t: ReturnType<typeof convexTest>) {
  const ids = await t.run(async (ctx) => {
    const node = async (level: string, value: string, parentId?: SO): Promise<SO> =>
      ctx.db.insert("selectorOptions", {
        level: level as never,
        value,
        ...(parentId ? { parentId } : {}),
        platformData: {},
        children: [],
        lastUpdated: 1_000_000,
      });
    const sport = await node("sport", "Baseball");
    const year = await node("year", "2025", sport);
    const brand = await node("manufacturer", "Panini", year);
    const setId = await node("setName", "Donruss", brand);
    const base = await node("variantType", "Base", setId);
    const inserts = await node("variantType", "Inserts", setId);
    const parallels = await node("variantType", "Parallels", setId);
    return { setId, base, inserts, parallels };
  });
  const who = t.withIdentity(ADMIN);
  const { checklistId } = await who.mutation(api.publishedChecklists.start, {
    setId: ids.setId,
    fileName: "donruss.csv",
    format: "csv",
  });
  const names = ["Base", "Base Red", "Base Blue", "Rated Rookies", "Diamond Kings"];
  await who.mutation(api.publishedChecklists.addSections, {
    checklistId,
    firstOrdinal: 0,
    sections: names.map((name, i) => ({
      name,
      rows: [{ number: "1", players: [`Player ${i + 1}`], teams: ["Team"] }],
    })),
  });
  await who.mutation(api.publishedChecklists.finish, {
    checklistId,
    sectionCount: names.length,
    rowCount: names.length,
  });
  return ids;
}

/** A db whose `query(table)` calls are counted per table. */
function counting(db: DatabaseReader, counts: Record<string, number>): DatabaseReader {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "query") {
        return (table: string) => {
          counts[table] = (counts[table] ?? 0) + 1;
          return target.query(table as never);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as DatabaseReader;
}

describe("reconcilePending (NEO-724)", () => {
  test("counts what each kind's own context counts", async () => {
    const t = convexTest(schema, modules);
    const { setId, inserts, parallels } = await seed(t);
    const counts = await t.withIdentity(ADMIN).query(api.setReconciliation.reconcilePending, { setId });
    const separately = await t.run(async (ctx) => {
      const { pendingChecklistSectionCount } = await import("./setReconciliation");
      const i = await readVariantSyncChecklistContext(ctx.db, inserts);
      const p = await readVariantSyncChecklistContext(ctx.db, parallels);
      return { inserts: i ? pendingChecklistSectionCount(i) : 0, parallels: p ? pendingChecklistSectionCount(p) : 0 };
    });
    expect(counts).toEqual(separately);
    expect(counts.inserts + counts.parallels).toBeGreaterThan(0);
  });

  test("a section a saved row links is no longer pending", async () => {
    const t = convexTest(schema, modules);
    const { setId, parallels } = await seed(t);
    const before = await t.withIdentity(ADMIN).query(api.setReconciliation.reconcilePending, { setId });
    const rowId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("selectorOptions", {
        level: "insert",
        value: "Red",
        parentId: parallels,
        platformData: {},
        children: [],
        lastUpdated: 1_000_000,
      });
      await setRowChecklistSections(ctx, { rowId: id, setId, keys: ["base red"], userId: ADMIN.subject });
      return id;
    });
    expect(rowId).toBeTruthy();
    const after = await t.withIdentity(ADMIN).query(api.setReconciliation.reconcilePending, { setId });
    expect(after.parallels).toBe(before.parallels - 1);
    expect(after.inserts).toBe(before.inserts);
  });

  test("a shared read reads the set's types, links and sections once for both kinds", async () => {
    const t = convexTest(schema, modules);
    const { inserts, parallels } = await seed(t);
    const { shared, unshared, sharedOut, unsharedOut } = await t.run(async (ctx) => {
      const shared: Record<string, number> = {};
      const reads: SetContextReads = {};
      const sdb = counting(ctx.db, shared);
      const sharedOut = [
        await readVariantSyncChecklistContext(sdb, inserts, reads),
        await readVariantSyncChecklistContext(sdb, parallels, reads),
      ];
      const unshared: Record<string, number> = {};
      const udb = counting(ctx.db, unshared);
      const unsharedOut = [
        await readVariantSyncChecklistContext(udb, inserts),
        await readVariantSyncChecklistContext(udb, parallels),
      ];
      return { shared, unshared, sharedOut, unsharedOut };
    });
    // Same answers either way.
    expect(sharedOut).toEqual(unsharedOut);
    expect(unshared["publishedChecklistLinks"]).toBe(2);
    expect(shared["publishedChecklistLinks"]).toBe(1);
    expect(unshared["publishedChecklistSections"]).toBe(2);
    expect(shared["publishedChecklistSections"]).toBe(1);
    // Types: one read for the set's variant types, plus each kind's own insert siblings.
    expect(shared["selectorOptions"]).toBe(unshared["selectorOptions"]! - 1);
  });

  test("a shared read records its set and refuses another set's variant type", async () => {
    const t = convexTest(schema, modules);
    const first = await seed(t);
    const second = await seed(t);
    const outcome = await t.run(async (ctx) => {
      const reads: SetContextReads = {};
      await readVariantSyncChecklistContext(ctx.db, first.inserts, reads);
      const recorded = reads.setId;
      // The same set's other kind still reuses the reads.
      await readVariantSyncChecklistContext(ctx.db, first.parallels, reads);
      let refusal: string | null = null;
      try {
        await readVariantSyncChecklistContext(ctx.db, second.inserts, reads);
      } catch (err) {
        refusal = err instanceof Error ? err.message : String(err);
      }
      return { recorded, after: reads.setId, refusal };
    });
    expect(outcome.recorded).toBe(first.setId);
    expect(outcome.after).toBe(first.setId);
    expect(outcome.refusal).toBe("SetContextReads belongs to another set");
  });
});
