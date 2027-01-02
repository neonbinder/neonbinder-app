import { useCallback, useMemo } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import type { GenericId } from "convex/values";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

/**
 * NEO-681 — every call the Set Up wizard makes to the set-up backend
 * (`marketplaceFetchCache`, `setUpFetch`, `setUp`), in one file.
 *
 * Every function here is a real `api.*` reference (`setUp`, `setUpFetch`,
 * `marketplaceFetchCache`); the compiler checks the shapes below against them.
 *
 * Nothing the wizard reads here is stored by it (invariant 9): the lines and
 * jobs are the server's own temporary rows.
 */

type SetId = Id<"selectorOptions">;
export type FetchCacheId = GenericId<"marketplaceFetchCache">;

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export type FetchLineState = "waiting" | "fetching" | "ok" | "failed";

/** One request the Fetch step asks of one marketplace (`marketplaceFetchCache.statusForSet`). */
export interface FetchLine {
  cacheId: FetchCacheId;
  side: "bsc" | "sportlots";
  /** `checklist`: a set's cards (a ledger row). `options`: a variant type's list of sets. */
  kind: "checklist" | "options";
  label: string;
  variantTypeId?: SetId;
  /** The marketplace's id for the set this line asks about. */
  platformValue?: string;
  status: FetchLineState;
  failureKind?: string;
  rowCount?: number;
  nonVariationCount?: number;
}

export interface FetchStatusView {
  lines: FetchLine[];
}

/**
 * `setUp.eligibility`: may this set be set up, and has a run already started.
 *
 * `linking` (NEO-779): the run links the set's OWN cards instead of building from an uploaded
 * checklist. It is the run's `linking` latch, and before one exists, what the run would be: true for a
 * set that has cards, or a finished run that `go` would put back in the queue. The wizard skips its
 * Checklist step on it, and the build reads the set's cards where it would read the checklist.
 */
export interface EligibilityView {
  eligible: boolean;
  hasRun: boolean;
  linking: boolean;
}

/**
 * One build job (`setUp.jobs`), in the server's build order: the Base, inserts,
 * then parallels. Names, levels and the source are live; `status` reads an
 * expired lease as `queued`.
 */
export interface SetUpJobView {
  jobId: Id<"setUpJobs">;
  leafId: SetId;
  name: string;
  level: "variantType" | "insert" | "parallel";
  parentId?: SetId;
  kind: "checklist" | "parallel";
  /** A parallel's source leaf, resolved live (absent when it cannot be). */
  sourceLeafId?: SetId;
  status: "queued" | "building" | "parked" | "failed" | "built" | "skipped";
  failure?: string;
  /** NEO-1107: what a built parallel says needs checking (`setUp.jobs`). */
  check?: string;
  candidateBatchId?: string;
  sources?: Array<"bsc" | "sportlots" | "checklist">;
  /**
   * A parked row whose confirm lease is live: Match Cards waits until it lets go. `agent`: an agent's
   * confirm is committing it; `browser`: the admin's own Match Cards (another tab) is.
   */
  confirming?: "agent" | "browser";
  /** `confirming: "browser"` and the viewer is the admin whose Match Cards holds it (the run's actor). */
  heldByYou?: true;
  attempts: number;
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

/** Whether a set may be set up, and whether a run is already under way. Undefined while loading. */
export function useSetUpEligibility(setId: SetId | undefined): EligibilityView | undefined {
  return useQuery(api.setUp.eligibility, setId ? { setId } : "skip");
}

/** Whether this set's run links the set's own cards (`EligibilityView.linking`). False while loading. */
export function useSetUpLinking(setId: SetId | undefined): boolean {
  return useSetUpEligibility(setId)?.linking === true;
}

/** The Fetch step's lines. Undefined while loading. */
export function useFetchStatus(setId: SetId): FetchStatusView | undefined {
  const status = useQuery(api.marketplaceFetchCache.statusForSet, { setId });
  // An options line (a variant type's list of sets) carries no label; the Fetch step shows checklist lines only.
  return useMemo(
    () => (status ? { lines: status.lines.map((line) => ({ ...line, label: line.label ?? "" })) } : undefined),
    [status],
  );
}

/** The build jobs of the set's run, in the server's order. Undefined while loading. */
export function useSetUpJobStatuses(setId: SetId | undefined): SetUpJobView[] | undefined {
  return useQuery(api.setUp.jobs, setId ? { setId } : "skip");
}

export interface FetchActions {
  /** One request, through the cache. On a failed line this is Retry. */
  fetchLine: (cacheId: FetchCacheId) => Promise<void>;
}

/** The per-row Retry: one line again, as the admin. (The lists and the other lines are the server's driver's.) */
export function useFetchActions(setId: SetId): FetchActions {
  const fetchLineAction = useAction(api.setUpFetch.fetchLine);
  const fetchLine = useCallback(
    async (cacheId: FetchCacheId) => {
      await fetchLineAction({ setId, cacheId });
    },
    [fetchLineAction, setId],
  );
  return useMemo(() => ({ fetchLine }), [fetchLine]);
}

/** NEO-940: what the server's fetch driver keeps on the set's run (`setUpFetch.driverState`). */
export interface FetchDriverStateView {
  listsState: "running" | "done" | "failed";
  asks: number;
  settledAsk: number;
  retrying: boolean;
}

/** The server fetch's state. Undefined while loading or skipped. */
export function useFetchDriverState(setId: SetId, enabled: boolean): FetchDriverStateView | undefined {
  return useQuery(api.setUpFetch.driverState, enabled ? { setId } : "skip");
}

/** What the wizard may ask of the server fetch (`setUpFetch.start`): see that function. */
export interface StartFetchOptions {
  retryFailed?: boolean;
  listsOnly?: boolean;
}

/** Starts, or asks again of, the server's fetch. */
export function useStartFetch(setId: SetId): (options?: StartFetchOptions) => Promise<void> {
  const start = useMutation(api.setUpFetch.start);
  return useCallback(
    async (options?: StartFetchOptions) => {
      await start({ setId, ...options });
    },
    [start, setId],
  );
}

/**
 * Build it: turns the set into its queue of build jobs (`setUp.go`). Safe to
 * press twice (a leaf that has a job is left alone, and a run with jobs still open
 * is not re-armed), so the Attributes step and an empty Build step share it. On a
 * finished run whose set still has cards to link, it puts the jobs back in the queue. Throws the server's own sentence when the set
 * cannot be set up.
 */
export function useStartBuild(setId: SetId): () => Promise<void> {
  const go = useMutation(api.setUp.go);
  return useCallback(async () => {
    await go({ setId });
  }, [go, setId]);
}

/**
 * Skip on a row that did not finish (`setUp.skip`): the row, and the parallels
 * that cannot build without it, are set aside. Resolves true when it did.
 */
export function useSkipJob(): (jobId: Id<"setUpJobs">) => Promise<boolean> {
  const skip = useMutation(api.setUp.skip);
  return useCallback(async (jobId) => (await skip({ jobId })).ok, [skip]);
}

/** Try again on a row that did not finish (`setUp.retry`); the runner picks the job up again. */
export function useRetryJob(): (jobId: Id<"setUpJobs">) => Promise<void> {
  const retry = useMutation(api.setUp.retry);
  return useCallback(
    async (jobId) => {
      await retry({ jobId });
    },
    [retry],
  );
}

/** NEO-1115: Retry all (`setUp.retryAll`): every row that did not finish goes back in the queue. */
export function useRetryAllJobs(setId: Id<"selectorOptions">): () => Promise<{ retried: number; hasMore: boolean }> {
  const retryAll = useMutation(api.setUp.retryAll);
  return useCallback(() => retryAll({ setId }), [retryAll, setId]);
}
