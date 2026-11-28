/**
 * The Pick List's variant divider colours, as class strings (the roles live in
 * app/theme.css: `--variant-*`, with light and paper overrides). Shared by the
 * Pick List (`app/collection/final/pick/colours.ts` re-exports them) and the
 * Set Up Attributes grid, so a Base, a parallel, an insert and an insert's
 * parallel read the same wherever they are listed.
 *
 * Colour is never the only cue: every row is also named. Pink (the insert
 * parallel) only ever marks a row, never a control: pink is the negative
 * button colour.
 */

/** Which divider a card files behind. */
export type VariantRole = "base" | "parallel" | "insert" | "insertParallel";

/** The variant's text chip: the divider's colour, black ink, and an edge that reads on white. */
export const VARIANT_CHIP: Record<VariantRole, string> = {
  base: "bg-variant-base text-on-variant border-variant-base-rule",
  parallel: "bg-variant-parallel text-on-variant border-variant-parallel-rule",
  insert: "bg-variant-insert text-on-variant border-variant-insert-rule",
  insertParallel: "bg-variant-insert-parallel text-on-variant border-variant-insert-parallel-rule",
};

/**
 * NEO-522 — the heavier rule under the last row of a variant's run, in the
 * colour of the variant that starts next: the on-screen divider card. The
 * edge roles carry it in both modes (the white Base edge turns grey in light).
 */
export const VARIANT_RULE: Record<VariantRole, string> = {
  base: "border-b-variant-base-rule",
  parallel: "border-b-variant-parallel-rule",
  insert: "border-b-variant-insert-rule",
  insertParallel: "border-b-variant-insert-parallel-rule",
};

/** The stripe down a row's left edge, with the same edge so a white Base stripe shows on a white row. */
export const VARIANT_STRIPE: Record<VariantRole, string> = {
  base: "bg-variant-base border-variant-base-rule",
  parallel: "bg-variant-parallel border-variant-parallel-rule",
  insert: "bg-variant-insert border-variant-insert-rule",
  insertParallel: "bg-variant-insert-parallel border-variant-insert-parallel-rule",
};
