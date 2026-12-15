/**
 * NEO-827 — the npb.jp nightly's own ops state (`npbSyncState`): one row per
 * pass with its own lease, a sibling of `footballSyncState` and `mlbSyncState`
 * so neither source's pass union or lease is touched.
 *
 * Internal only, never shown to a collector, never drained by the set-builder
 * reset, and holding no NB-catalogue id.
 *
 * Pure: imported by `schema.ts`, so it may not import `_generated/server`.
 */
import { v, type Infer } from "convex/values";

/** What `npbSyncState.pass` may hold. Widen to a union if a history row is ever needed. */
export const npbSyncPassValidator = v.literal("npbRosters"); // carries the run lease

export type NpbSyncPass = Infer<typeof npbSyncPassValidator>;
