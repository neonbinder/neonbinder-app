/**
 * NEO-1033 — the cfl.ca nightly's own ops state (`cflSyncState`): one row per
 * pass with its own lease, a sibling of `npbSyncState` so no other source's
 * pass union or lease is touched.
 *
 * Internal only, never shown to a collector, never drained by the set-builder
 * reset, and holding no NB-catalogue id.
 *
 * Pure: imported by `schema.ts`, so it may not import `_generated/server`.
 */
import { v, type Infer } from "convex/values";

/** What `cflSyncState.pass` may hold. Widen to a union if another pass is ever needed. */
export const cflSyncPassValidator = v.literal("cflRosters"); // carries the run lease

export type CflSyncPass = Infer<typeof cflSyncPassValidator>;
