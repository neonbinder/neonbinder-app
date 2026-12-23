import { createContext, useContext } from "react";

/**
 * NEO-780 — how many sets an admin still has to build (`/catalog/sets-to-build`), as the dashboard draws it. Only the signed-in page supplies it
 * (`../real/useSetsToBuildCount`, through `SetsToBuildProvider`); the
 * logged-out demo has none, so it never loads Convex and draws nothing here.
 */

export interface SetsToBuildCount {
  count: number;
  /** A walk bound stopped the read early: `count` is a floor, shown "357+". */
  truncated: boolean;
}

/** An admin's count is still being read (NEO-845): the tile holds its place. */
export interface SetsToBuildLoading {
  loading: true;
}

const SetsToBuildContext = createContext<SetsToBuildCount | SetsToBuildLoading | null>(null);

export const SetsToBuildProvider = SetsToBuildContext.Provider;

/** The count, `loading` for an admin while the read settles, or null on a page that has none (the demo), for a non-admin and after a failed read. */
export function useSetsToBuildCount(): SetsToBuildCount | SetsToBuildLoading | null {
  return useContext(SetsToBuildContext);
}

/** Where the tile goes: the Sets to Build tab, which lists the sets. */
export const SETS_TO_BUILD_HREF = "/catalog/sets-to-build";
