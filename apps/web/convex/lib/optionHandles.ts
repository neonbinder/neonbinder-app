/**
 * NEO-941 (plan R-table B4) — an opaque handle for a marketplace row an MCP tool offers.
 *
 * "No marketplace id in any MCP input, output or new public return: options carry opaque handles
 * (`h_` + 12 hex of SHA-256 over setId, side and id), and a save re-fetches (the fetch cache
 * answers) and resolves each handle against that list; an unknown handle is refused."
 *
 * The handle names a row for one set and one side: it is not the marketplace's id, and a tool that
 * takes one resolves it against a fresh list of that set's options, so a handle the list does not
 * hold (made up, from another set, or gone since) is refused.
 */

/**
 * Which list a handle was made for. The set listing is the Base picker's own extra BSC row. The
 * `reconcile*` sides (NEO-941 P2-C2) are Reconcile's own: an item of one source, or a set the dialog
 * is holding, always scoped to one variant type (its id leads the hashed text), so a marketplace id
 * that shows in both the Inserts and the Parallels list has a handle for each.
 */
export type HandleSide =
  | "sportlots"
  | "bsc"
  | "bscSetListing"
  | "reconcileSportlots"
  | "reconcileBsc"
  | "reconcileChecklist"
  | "reconcileSet";

export const HANDLE_SHAPE = /^h_[0-9a-f]{12}$/;

/** `h_` + the first 12 hex characters of SHA-256 over `setId|side|id`. */
export async function optionHandle(setId: string, side: HandleSide, id: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${setId}|${side}|${id}`));
  const hex = Array.from(new Uint8Array(digest).subarray(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
  return `h_${hex}`;
}
