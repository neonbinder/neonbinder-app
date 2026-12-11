import { createContext, useContext } from "react";

/**
 * NEO-787 — the admin dashboard's usage counts (`adminUsage.latest`), as the
 * dashboard draws them. Only the signed-in page supplies them
 * (`../real/useUsageSnapshot`, through `UsageProvider`), and only for an
 * admin; the logged-out demo has none, so it never loads Convex and draws
 * nothing here.
 */

/** One count: the total, what was added in the last 7 days, and whether a bound stopped the count early ("N+"). */
export interface UsageStat {
  total: number;
  new7d: number;
  partial: boolean;
  /** NEO-787 chart samples: new per day over the 7 days in `UsageSnapshot.days`, oldest first. */
  daily?: number[] | undefined;
}

/** The three counts of one view. */
export interface UsageView {
  users: UsageStat;
  collection: UsageStat;
  inventory: UsageStat;
}

/** The nightly row. `withoutAdmins` arrives only for a superadmin, who alone gets the toggle. */
export interface UsageSnapshot {
  computedAt: number;
  everyone: UsageView;
  withoutAdmins?: UsageView;
  /** The 7 US Central dates ("YYYY-MM-DD") `daily` counts, oldest first, ending yesterday. */
  days?: string[] | undefined;
}

/** `loading` while the read settles, `none` before the first nightly run. */
export type UsageState = { status: "loading" } | { status: "none" } | { status: "ready"; snapshot: UsageSnapshot };

const UsageContext = createContext<UsageState | null>(null);

export const UsageProvider = UsageContext.Provider;

/** The state, or null on a page that has none (the demo) and for anyone who is not an admin. */
export function useUsage(): UsageState | null {
  return useContext(UsageContext);
}

/** The search param that picks the view: `no-admins` leaves the admins out; absent means everyone. */
export const USAGE_PARAM = "usage";
export const USAGE_NO_ADMINS = "no-admins";
