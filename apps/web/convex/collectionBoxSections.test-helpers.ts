/**
 * NEO-815 — the pin for every write path that touches a box's lines: the
 * stored section rows (`collectionBoxSections`) must equal a recount of the
 * box's own copies. Not a test file (the name has two dots after the module
 * name, which Convex skips, and the test collector only takes `.test.ts`);
 * the writer-parity tests import it.
 *
 *     await expectSectionsMatchRecount(t, "user_1");              // every built box
 *     await expectSectionsMatchRecount(t, "user_1", { homeId });  // one box, built or not
 *
 * The box's own per-row sums (`sections.rows`, `sections.unplaced`) must equal
 * the same recount, row by row.
 *
 * A box whose `sections` is not `built` is skipped when no `homeId` is named
 * (an unbuilt box keeps no rows by design), and with a `homeId` it is an
 * error: name a box you mean to be built.
 */

import type { convexTest } from "convex-test";
import { expect } from "vitest";
import type { Id } from "./_generated/dataModel";

type T = ReturnType<typeof convexTest>;

type Tally = { lines: number; copies: number };

/** One section row's key, as a string a test can read in a failure. */
function keyOf(slot: number | undefined, setId: string | undefined, variantId: string | undefined): string {
  return `slot=${slot ?? "-"} set=${setId ?? "-"} variant=${variantId ?? "-"}`;
}

/** What a recount of `homeId`'s copies says, and what the stored rows say, by section key. */
export async function sectionsTruth(
  t: T,
  ownerId: string,
  homeId: Id<"collectionContainers">,
): Promise<{ truth: Record<string, Tally>; stored: Record<string, Tally> }> {
  return await t.run(async (ctx) => {
    const truth: Record<string, Tally> = {};
    const copies = (await ctx.db.query("collectionCopies").collect()).filter(
      (c) => c.ownerId === ownerId && c.homeId === homeId,
    );
    for (const copy of copies) {
      const key = keyOf(copy.slot, copy.setId, copy.variantId);
      const entry = (truth[key] ??= { lines: 0, copies: 0 });
      entry.lines += 1;
      entry.copies += copy.quantity;
    }
    const stored: Record<string, Tally> = {};
    const rows = (await ctx.db.query("collectionBoxSections").collect()).filter(
      (r) => r.ownerId === ownerId && r.homeId === homeId,
    );
    for (const row of rows) {
      const key = keyOf(row.slot, row.setId, row.variantId);
      // Two rows for one key is itself a failure: the sum would hide it.
      expect(stored[key], `duplicate section row ${key}`).toBeUndefined();
      stored[key] = { lines: row.lines, copies: row.copies };
    }
    return { truth, stored };
  });
}

/** What a recount says each row of `homeId` holds, and what the box's own sums say. */
export async function rowTotalsTruth(
  t: T,
  ownerId: string,
  homeId: Id<"collectionContainers">,
): Promise<{ truth: Record<string, Tally>; stored: Record<string, Tally> | null }> {
  return await t.run(async (ctx) => {
    const truth: Record<string, Tally> = {};
    const home = await ctx.db.get(homeId);
    const rows: Tally[] = home?.sections?.rows ?? [];
    // Every row the box has, empty or not, and "in no row".
    for (let slot = 0; slot < rows.length; slot++) truth[`row ${slot}`] = { lines: 0, copies: 0 };
    truth["no row"] = { lines: 0, copies: 0 };
    const copies = (await ctx.db.query("collectionCopies").collect()).filter(
      (c) => c.ownerId === ownerId && c.homeId === homeId,
    );
    for (const copy of copies) {
      const entry = (truth[copy.slot === undefined ? "no row" : `row ${copy.slot}`] ??= { lines: 0, copies: 0 });
      entry.lines += 1;
      entry.copies += copy.quantity;
    }
    if (!home?.sections) return { truth, stored: null };
    const stored: Record<string, Tally> = {};
    rows.forEach((row, slot) => (stored[`row ${slot}`] = { lines: row.lines, copies: row.copies }));
    stored["no row"] = { lines: home.sections.unplaced.lines, copies: home.sections.unplaced.copies };
    return { truth, stored };
  });
}

/**
 * The stored section rows equal a recount of each box's copies: same keys,
 * same lines, same copies, no zero row, no row for an empty key. The box's
 * per-row sums equal the same recount.
 */
export async function expectSectionsMatchRecount(
  t: T,
  ownerId: string,
  opts: { homeId?: Id<"collectionContainers"> } = {},
): Promise<void> {
  const boxes = await t.run(async (ctx) =>
    (await ctx.db.query("collectionContainers").collect())
      .filter((c) => c.ownerId === ownerId && c.kind === "box" && (!opts.homeId || c._id === opts.homeId))
      .map((c) => ({ id: c._id, name: c.name, state: c.sections?.state ?? null })),
  );
  if (opts.homeId) expect(boxes.map((b) => b.state), "the named box is built").toEqual(["built"]);
  for (const box of boxes) {
    if (box.state !== "built") continue;
    const { truth, stored } = await sectionsTruth(t, ownerId, box.id);
    expect({ box: box.name, sections: stored }).toEqual({ box: box.name, sections: truth });
    const rows = await rowTotalsTruth(t, ownerId, box.id);
    expect({ box: box.name, rowTotals: rows.stored }).toEqual({ box: box.name, rowTotals: rows.truth });
  }
}
