import { useCallback, useMemo } from "react";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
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

/** `setUp.eligibility`: may this set be set up, and has a run already started. */
export interface EligibilityView {
  eligible: boolean;
  hasRun: boolean;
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
  candidateBatchId?: string;
  sources?: Array<"bsc" | "sportlots" | "checklist">;
  attempts: number;
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

/** Whether a set may be set up, and whether a run is already under way. Undefined while loading. */
export function useSetUpEligibility(setId: SetId | undefined): EligibilityView | undefined {
  return useQuery(api.setUp.eligibility, setId ? { setId } : "skip");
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
  /** Asks each marketplace for its lists and writes the lines (`Base` too once it is mapped). */
  fetchOptions: () => Promise<void>;
  /** One request, through the cache. On a failed line this is Retry. */
  fetchLine: (cacheId: FetchCacheId) => Promise<void>;
  /**
   * Map Base's Next: write the Base line and fetch it. Never throws: a Base
   * line that fails shows as failed on the Fetch step with its Retry.
   */
  startBaseFetch: (baseVariantTypeId: SetId) => Promise<void>;
}

export function useFetchActions(setId: SetId): FetchActions {
  const fetchOptionsAction = useAction(api.setUpFetch.fetchOptions);
  const fetchLineAction = useAction(api.setUpFetch.fetchLine);
  const convex = useConvex();

  const fetchOptions = useCallback(async () => {
    await fetchOptionsAction({ setId });
  }, [fetchOptionsAction, setId]);
  const fetchLine = useCallback(
    async (cacheId: FetchCacheId) => {
      await fetchLineAction({ setId, cacheId });
    },
    [fetchLineAction, setId],
  );
  const startBaseFetch = useCallback(
    async (baseVariantTypeId: SetId) => {
      try {
        await fetchOptionsAction({ setId });
        const status = await convex.query(api.marketplaceFetchCache.statusForSet, { setId });
        const waiting = status.lines.filter(
          (line) =>
            line.kind === "checklist" && line.variantTypeId === baseVariantTypeId && line.status === "waiting",
        );
        // Both sides' requests, one after the other, like the step does.
        for (const line of waiting) await fetchLineAction({ setId, cacheId: line.cacheId });
      } catch {
        // The Fetch step shows what did not land, with Retry.
      }
    },
    [convex, fetchLineAction, fetchOptionsAction, setId],
  );

  return useMemo(() => ({ fetchOptions, fetchLine, startBaseFetch }), [fetchOptions, fetchLine, startBaseFetch]);
}

/**
 * Build it: turns the set into its queue of build jobs (`setUp.go`). Safe to
 * press twice (a leaf that has a job is left alone), so the Attributes step and
 * an empty Build step share it. Throws the server's own sentence when the set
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
