/**
 * NEO-940 — the Set Up Attributes grid's row list, moved out of `components/SetUp/AttributesGrid.tsx`
 * so the grid and the server (`setUpTotals.fillOfferedTotals`, which fills each row's Total Cards in
 * the grid's own order) read one definition. Pure: the caller reads the rows.
 *
 * The rows, in order: the whole set; the Base; the Base's parallels (the Parallel variant type's own
 * parallels, one level down); then each insert A to Z, each with its parallels beneath it in their own
 * order; then (NEO-1104) the lists under every other variant type (Mail-In, Promo, ...), type by type in
 * set order, each type's lists A to Z. Those lists are insert rows without the Insert type's own
 * things: no sub-variants (they live only under Insert types), so no "Self Titled Parallels" switch.
 * The chain of a row is root first and ends at the row itself (it feeds the grid's title
 * placeholders; the server ignores it).
 */

import type { Doc, Id } from "../_generated/dataModel";

type Row = Doc<"selectorOptions">;

/** The Pick List's divider role for a row's stripe (`lib/variants/colours` `VariantRole`, kept by hand). */
export type AttributesRowRole = "base" | "parallel" | "insert" | "insertParallel";

export interface AttributesRow<C = Row> {
  option: Row;
  depth: 0 | 1;
  isSet?: boolean;
  /** An insert under the Insert variant type: the row the "Self Titled Parallels" switch belongs to. */
  insertRole?: boolean;
  /** An insert's parallels, in their own order. */
  parallels: readonly Row[];
  /** The row's stripe role: the Base, a Base parallel, an insert, an insert's parallel. The whole-set row has none. */
  role: AttributesRowRole | null;
  /** The row a parallel sits beneath (the Base or an insert): the row whose toggle hides it. */
  parentId?: Id<"selectorOptions">;
  /** How many parallel rows sit beneath this one (Base and inserts). */
  parallelCount: number;
  /**
   * Root first, ending at this row. An insert row's chain feeds the parallel sample title; the
   * set's, the Base's and an insert's feed the "Set name in titles" placeholder.
   */
  chain?: C[];
}

const NO_ROWS: readonly Row[] = [];

export interface AttributesRowsInput<C> {
  set: Row;
  /** The set's own ancestor chain, root first (the grid's `getAncestorChain`). */
  setChain: readonly C[] | undefined;
  base: Row | null | undefined;
  /** The Base parallels: the inserts under the Parallel variant type. */
  baseParallels: readonly Row[] | undefined;
  parallelType: Row | null | undefined;
  insertType: Row | null | undefined;
  insertTree: ReadonlyArray<{ insert: Row; parallels: readonly Row[] }> | undefined;
  /** NEO-1104: the other variant types in set order (`otherVariantTypesOf`), each with its lists. */
  otherTypes?: ReadonlyArray<{ type: Row; lists: readonly Row[] | undefined }>;
}

/** The order the grid reads inserts (and the other types' lists) in. */
const byNameAtoZ = (a: Row, b: Row) => a.value.localeCompare(b.value, undefined, { sensitivity: "base", numeric: true });

export function attributesRowsOf<C>(input: AttributesRowsInput<C>): AttributesRow<C | Row>[] {
  const { set, setChain, base, baseParallels, parallelType, insertType, insertTree, otherTypes } = input;
  const out: AttributesRow<C | Row>[] = [
    {
      option: set,
      depth: 0,
      isSet: true,
      parallels: NO_ROWS,
      role: null,
      parallelCount: 0,
      chain: setChain ? [...setChain] : undefined,
    },
  ];
  if (base) {
    out.push({
      option: base,
      depth: 0,
      parallels: NO_ROWS,
      role: "base",
      parallelCount: baseParallels?.length ?? 0,
      chain: [...(setChain ?? []), base],
    });
  }
  for (const option of baseParallels ?? []) {
    // A parallel's chain, root first: the set's own, the Parallel variant type, the parallel.
    out.push({
      option,
      depth: 1,
      parallels: NO_ROWS,
      role: "parallel",
      parentId: base?._id,
      parallelCount: 0,
      chain: [...(setChain ?? []), ...(parallelType ? [parallelType] : []), option],
    });
  }
  // Inserts read A to Z in this grid; each keeps its own parallels beneath it, in their own order.
  const insertsAtoZ = [...(insertTree ?? [])].sort((a, b) => byNameAtoZ(a.insert, b.insert));
  for (const { insert, parallels } of insertsAtoZ) {
    // The insert's chain, root first: the set's own, the Insert variant type, the insert.
    const chain: Array<C | Row> = [...(setChain ?? []), ...(insertType ? [insertType] : []), insert];
    out.push({
      option: insert,
      depth: 0,
      insertRole: true,
      parallels,
      role: "insert",
      parallelCount: parallels.length,
      chain,
    });
    for (const option of parallels) {
      out.push({
        option,
        depth: 1,
        parallels: NO_ROWS,
        role: "insertParallel",
        parentId: insert._id,
        parallelCount: 0,
        chain: [...chain, option],
      });
    }
  }
  for (const { type, lists } of otherTypes ?? []) {
    for (const option of [...(lists ?? [])].sort(byNameAtoZ)) {
      out.push({
        option,
        depth: 0,
        parallels: NO_ROWS,
        role: "insert",
        parallelCount: 0,
        chain: [...(setChain ?? []), type, option],
      });
    }
  }
  return out;
}
