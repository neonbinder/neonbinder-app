import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { baseIsMapped, otherVariantTypesOf, setUpTitle, variantTypeOfKind } from "@/convex/lib/setUpFacts";
import { DRILL_LEVELS, serializeDrillPath } from "@/components/SetSelector/useDrillUrlState";

/**
 * NEO-681 — what every step of the real Set Up wizard needs to know about the
 * set it is setting up, read live from the set's own rows. Nothing here is
 * stored by the wizard.
 */

export type SetRow = Doc<"selectorOptions">;

export interface SetUpFacts {
  /** The set's row; null when the id names nothing; undefined while loading. */
  set: SetRow | null | undefined;
  /** True once the set and its variant types have both answered. */
  ready: boolean;
  /** "Set up 2026 Bowman Chrome". */
  title: string;
  setName: string;
  year: string | null;
  /** The variant types (their titles are their kinds, NEO-334). */
  base: SetRow | undefined;
  insertType: SetRow | undefined;
  parallelType: SetRow | undefined;
  /** NEO-1104: every other variant type (Mail-In, Promo, ...), in set order. */
  otherTypes: SetRow[];
  /**
   * Whether the Base has been mapped (`baseIsMapped`). Jason, 2026-11-26, on
   * counting a BSC link too: "yes that should be the rule, with an exception
   * that if a platform is paused it doesn't count in that rule". The Base is
   * mapped when it has a slot id on every marketplace side that is not paused;
   * paused sides are ignored. False while the paused list is loading.
   */
  baseMapped: boolean;
  /**
   * The Set Builder opened on this set's own drill path
   * (`/catalog/set-builder?sport=…&year=…&brand=…&set=…`), the address the
   * Set Builder itself writes; the bare Set Builder until the chain answers.
   */
  builderPath: string;
}

/** The Set Builder's address for a set: its drill path from the ancestor chain, root first. */
export function setBuilderPath(chain: ReadonlyArray<{ level: string; _id: string }> | undefined): string {
  const path: string[] = [];
  for (const level of DRILL_LEVELS) {
    const row = chain?.find((entry) => entry.level === level);
    if (!row) break;
    path.push(row._id);
  }
  return path.length === 0 ? "/catalog/set-builder" : `/catalog/set-builder?${serializeDrillPath(path).toString()}`;
}

// The title and the Base-mapped rule moved to `convex/lib/setUpFacts` (NEO-940): the server's
// `setUpStatus.forSet` reads the same definitions. Re-exported so the wizard keeps one import.
export { baseIsMapped, setUpTitle };

export function useSetUpFacts(setId: Id<"selectorOptions">): SetUpFacts {
  const set = useQuery(api.selectorOptions.getSelectorOptionById, { id: setId });
  const chain = useQuery(api.selectorOptions.getAncestorChain, { id: setId });
  const types = useQuery(api.selectorOptions.getSelectorOptions, { level: "variantType", parentId: setId });
  const paused = useQuery(api.marketplacePause.getPausedPlatforms, {});

  const year = chain?.find((row) => row.level === "year")?.value ?? null;
  const setName = chain?.find((row) => row.level === "setName")?.value ?? "";
  const ofKind = (kind: "base" | "insert" | "parallel") => variantTypeOfKind(types, kind);
  const base = ofKind("base");
  const setChildren = set?.children;
  const otherTypes = useMemo(() => otherVariantTypesOf(types, setChildren), [types, setChildren]);

  return {
    set,
    ready: set !== undefined && chain !== undefined && types !== undefined,
    title: setUpTitle(year, setName),
    setName,
    year,
    base,
    insertType: ofKind("insert"),
    parallelType: ofKind("parallel"),
    otherTypes,
    baseMapped: baseIsMapped(base, Array.isArray(paused) ? paused : undefined),
    builderPath: setBuilderPath(chain),
  };
}
