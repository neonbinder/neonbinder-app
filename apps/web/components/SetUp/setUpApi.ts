import { useCallback, useMemo } from "react";
import { useAction, useConvex, useQuery } from "convex/react";
import type { DefaultFunctionArgs, FunctionReference } from "convex/server";
import type { GenericId } from "convex/values";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

/**
 * NEO-681 — every call the Set Up wizard makes to the set-up backend
 * (`marketplaceFetchCache`, `setUpFetch`, `setUp`), in one file.
 *
 * `setUp.*` is the real `api.setUp.*` (the compiler checks the shapes below
 * against it). `marketplaceFetchCache` and `setUpFetch` are still typed here, by
 * hand, and reached through a cast of `api`, until `_generated/api` carries
 * `setUpFetch`.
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
  status: "queued" | "building" | "parked" | "failed" | "built";
  failure?: string;
  candidateBatchId?: string;
  sources?: Array<"bsc" | "sportlots" | "checklist">;
  attempts: number;
}

type Q<Args extends DefaultFunctionArgs, Ret> = FunctionReference<"query", "public", Args, Ret>;
type A<Args extends DefaultFunctionArgs, Ret> = FunctionReference<"action", "public", Args, Ret>;

interface SetUpBackend {
  marketplaceFetchCache: { statusForSet: Q<{ setId: SetId }, FetchStatusView> };
  setUpFetch: {
    fetchOptions: A<{ setId: SetId }, unknown>;
    fetchLine: A<{ setId: SetId; cacheId: FetchCacheId }, unknown>;
  };
}

const backend = api as unknown as SetUpBackend;

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

/** Whether a set may be set up, and whether a run is already under way. Undefined while loading. */
export function useSetUpEligibility(setId: SetId | undefined): EligibilityView | undefined {
  // The Set Builder mounts this on every set row, and its own tests stand `api`
  // up with only the functions they read: no reference means nothing to ask.
  const eligibility = (api as Partial<typeof api>).setUp?.eligibility;
  return useQuery(eligibility as NonNullable<typeof eligibility>, eligibility && setId ? { setId } : "skip");
}

/** The Fetch step's lines. Undefined while loading. */
export function useFetchStatus(setId: SetId): FetchStatusView | undefined {
  return useQuery(backend.marketplaceFetchCache.statusForSet, { setId });
}

/** The build jobs of the set's run, in the server's order. Undefined while loading. */
export function useSetUpJobStatuses(setId: SetId): SetUpJobView[] | undefined {
  return useQuery(api.setUp.jobs, { setId });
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
  const fetchOptionsAction = useAction(backend.setUpFetch.fetchOptions);
  const fetchLineAction = useAction(backend.setUpFetch.fetchLine);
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
        const status = await convex.query(backend.marketplaceFetchCache.statusForSet, { setId });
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
