import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import { slotIds } from "@/convex/platformSlots";
import { variantTypeKind } from "@/convex/variantRole";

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
  /**
   * Production's own test for "the Base has been mapped" (SetSelector's
   * `baseHasMapping`): a SportLots slot. The BSC slug on a fresh Base is
   * written by Sync Variant Types, so it says nothing about the operator's pick.
   */
  baseMapped: boolean;
}

/** "Set up 2026 Bowman Chrome": the year, unless the set's own name already opens with it. */
export function setUpTitle(year: string | null, setName: string): string {
  const name = setName.trim();
  const y = year?.trim() ?? "";
  const opensWithYear = y !== "" && (name === y || name.startsWith(`${y} `));
  const parts = [opensWithYear ? "" : y, name].filter((p) => p !== "");
  return parts.length > 0 ? `Set up ${parts.join(" ")}` : "Set up this set";
}

export function useSetUpFacts(setId: Id<"selectorOptions">): SetUpFacts {
  const set = useQuery(api.selectorOptions.getSelectorOptionById, { id: setId });
  const chain = useQuery(api.selectorOptions.getAncestorChain, { id: setId });
  const types = useQuery(api.selectorOptions.getSelectorOptions, { level: "variantType", parentId: setId });

  const year = chain?.find((row) => row.level === "year")?.value ?? null;
  const setName = chain?.find((row) => row.level === "setName")?.value ?? "";
  const ofKind = (kind: "base" | "insert" | "parallel") => types?.find((row) => variantTypeKind(row) === kind);
  const base = ofKind("base");

  return {
    set,
    ready: set !== undefined && chain !== undefined && types !== undefined,
    title: setUpTitle(year, setName),
    setName,
    year,
    base,
    insertType: ofKind("insert"),
    parallelType: ofKind("parallel"),
    baseMapped: base ? slotIds(base, "sportlots").length > 0 : false,
  };
}
