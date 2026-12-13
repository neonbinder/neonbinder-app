/**
 * NEO-805 — the public demo's Bulk box: the one box whose rows are long enough
 * to stack at desktop width (a row there fits about 15 tiles of 72px; each
 * Bulk box row holds dozens of lines, one over a hundred cards), and whose sets
 * stand as Base, an insert and a parallel under Sort by set.
 *
 * This is the light half: the id scheme only, no catalog, so the demo's store
 * (`../../store`) can route the box's copies without pulling the checklists in.
 * `./index` builds the copies themselves from the catalog.
 */

export const BULK_BOX_ID = "box-bulk";
export const BULK_BOX_NAME = "Bulk box";
export const BULK_BOX_DESCRIPTION = "Commons and dupes by the hundred, filed by row and priced to move.";

const PREFIX = "copy-bulk-r";

/** The Bulk box copy's id: its row (0-4) and its place in that row. */
export function bulkCopyId(row: number, n: number): string {
  return `${PREFIX}${row + 1}-${String(n).padStart(3, "0")}`;
}

/** The row (0-4) a Bulk box copy sits in, or undefined when the copy is not one of its own. */
export function bulkBoxRow(copyId: string): number | undefined {
  if (!copyId.startsWith(PREFIX)) return undefined;
  const row = Number(copyId.slice(PREFIX.length, PREFIX.length + 1)) - 1;
  return Number.isInteger(row) && row >= 0 ? row : undefined;
}
