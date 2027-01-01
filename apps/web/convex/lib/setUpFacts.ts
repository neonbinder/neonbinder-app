/**
 * NEO-940 — the pure rules the Set Up wizard reads off a set's own rows, moved out of
 * `app/admin/set-builder/set-up/set-up-facts.ts` so the server (`setUpStatus.forSet`, the MCP's
 * `set_setup`) and the wizard (which re-imports them) read one definition. Nothing here is stored.
 *
 * `setBuilderPath` stays in the wizard: it is the SPA's own address, built from the drill-URL
 * helpers the browser owns.
 */

import type { Doc } from "../_generated/dataModel";
import { slotIds, type PlatformSide } from "../platformSlots";
import { variantTypeKind, type VariantKindRow } from "../variantRole";
import { CHECKLIST_SITES, SITE_TO_SIDE } from "./marketplacePause";

/**
 * NEO-681 — "the Base has been mapped": a slot id on EVERY marketplace side
 * that is not paused (Jason, 2026-11-26: "if a platform is paused it doesn't
 * count in that rule"). Every side paused: not mapped. `paused` is
 * `marketplacePause.getPausedPlatforms` (site keys); undefined while loading.
 * Not production's `baseHasMapping`, which SetSelector keeps as it is.
 */
export function baseIsMapped(
  base: Pick<Doc<"selectorOptions">, "platformData"> | undefined,
  paused: ReadonlyArray<string> | undefined,
): boolean {
  if (!base || !paused) return false;
  const sides: PlatformSide[] = [];
  for (const site of CHECKLIST_SITES) {
    const side = SITE_TO_SIDE[site];
    if (side !== undefined && !paused.includes(site)) sides.push(side);
  }
  return sides.length > 0 && sides.every((side) => slotIds(base, side).length > 0);
}

/** "Set up 2026 Bowman Chrome": the year, unless the set's own name already opens with it. */
export function setUpTitle(year: string | null, setName: string): string {
  const name = setName.trim();
  const y = year?.trim() ?? "";
  const opensWithYear = y !== "" && (name === y || name.startsWith(`${y} `));
  const parts = [opensWithYear ? "" : y, name].filter((p) => p !== "");
  return parts.length > 0 ? `Set up ${parts.join(" ")}` : "Set up this set";
}

/** The set's variant type of a kind (its title is its kind, NEO-334); the first one when several. */
export function variantTypeOfKind<T extends VariantKindRow>(
  types: readonly T[] | undefined,
  kind: "base" | "insert" | "parallel",
): T | undefined {
  return types?.find((row) => variantTypeKind(row) === kind);
}

/**
 * NEO-1104 (Jason: the lists under every variant type BSC has "show up in Attributes"): the set's
 * variant types that are not Base, Insert or Parallel (Mail-In, Promo, ...), in set order (the set
 * row's `children`). The Attributes rows of the screen and of `setUpAttributes.grid` both follow it.
 */
export function otherVariantTypesOf<T extends VariantKindRow & { _id: string }>(
  types: readonly T[] | undefined,
  setChildren: readonly string[] | undefined,
): T[] {
  const position = new Map((setChildren ?? []).map((id, i) => [id, i]));
  const at = (row: T) => position.get(row._id) ?? Number.MAX_SAFE_INTEGER;
  return (types ?? []).filter((row) => variantTypeKind(row) === undefined).sort((a, b) => at(a) - at(b));
}

/**
 * A finished build (NEO-940): the set has build rows and every one is built or skipped. The wizard's
 * Attributes step reads it to say Next instead of Build it (and to skip the Total Cards fill), and the
 * MCP's `set_build` reads it to skip the same fill. `statuses` are the rows `setUp.jobs` shows (an
 * expired lease already reads as queued). Undefined (still loading) is not finished.
 */
export function buildIsFinished(statuses: ReadonlyArray<string> | undefined): boolean {
  return statuses !== undefined && statuses.length > 0 && statuses.every((status) => status === "built" || status === "skipped");
}
