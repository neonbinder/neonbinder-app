import { createContext, useContext } from "react";

/**
 * NEO-780 — how many sets an admin still has to build (`/admin/sets-to-build`), as the dashboard draws it. Only the signed-in page supplies it
 * (`../real/useSetsToBuildCount`, through `SetsToBuildProvider`); the
 * logged-out demo has none, so it never loads Convex and draws nothing here.
 */

export interface SetsToBuildCount {
  count: number;
  /** A walk bound stopped the read early: `count` is a floor, shown "357+". */
  truncated: boolean;
}

const SetsToBuildContext = createContext<SetsToBuildCount | null>(null);

export const SetsToBuildProvider = SetsToBuildContext.Provider;

/** The count, or null on a page that has none (the demo), while the read settles, and for a non-admin. */
export function useSetsToBuildCount(): SetsToBuildCount | null {
  return useContext(SetsToBuildContext);
}

/** Where the tile goes: the Sets to Build tab, which lists the sets. */
export const SETS_TO_BUILD_HREF = "/admin/sets-to-build";
