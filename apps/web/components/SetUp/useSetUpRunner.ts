/**
 * NEO-681 (D4-D8), NEO-940 — the browser side of Set Up's build queue: Match Cards on a parked row.
 *
 * The queue is run by the SERVER since NEO-940 (`convex/setUpExecutor.ts`: a pump claims, a worker
 * action builds as the admin who pressed Build it and settles). The open tab no longer claims, runs or
 * reports a job, no longer renews a lease, and no longer asks before it is closed (the tab-closing
 * prompt and "Keep this tab open while it builds." went with it, Jason's flow-required change); the
 * Build step only asks the server to look again (`setUp.kick`).
 *
 * What stays here:
 *
 *   `useMatchCardsSession`  the web's Match Cards dialog on a parked row (D8, below): it commits the
 *                           admin's own confirmed pairs, in the admin's own session.
 *
 * ## For the Build step (S6)
 *
 *   const mc = useMatchCardsSession(parkedJob);   // parkedJob.status === "parked"
 *   <CardPairingModal initialData={mc.initialData} sources={mc.sources}
 *     resolveChecklistPairs={mc.resolveChecklistPairs}
 *     isOpen onClose={close}   // close only: the row stays parked (Q6)
 *     onConfirm={async (r) => { await mc.confirm(r); close(); }} streamSettled />
 *
 * Try again is `setUp.retry({ jobId })`; the server's pump picks the job up again.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useConvex } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { PairingResult } from "../SetSelector/CardPairingModal";
import type { FetchSource } from "../SetSelector/match-cards-needed";
import type { SetUpJobView } from "./setUpApi";
import {
  buildChecklistLeaf,
  buildParallelLeaf,
  commitConfirmedCards,
  convexLeafBuildDeps,
  type CandidateBatch,
  type JobOutcome,
} from "./leaf-build";
import {
  resolveChecklistPairs,
  streamedPairing,
  type PairingInitialData,
} from "./pairing-inputs";

type JobId = Id<"setUpJobs">;
type SetId = Id<"selectorOptions">;

// ---------------------------------------------------------------------------
// Match Cards on a parked row (D8)
// ---------------------------------------------------------------------------

export interface MatchCardsSession {
  /**
   * `loading`: the stored batch has not arrived. `ready`: it is the batch the job
   * parked on. `gone`: it is not there (swept, or replaced); `refetch` asks again.
   */
  status: "loading" | "ready" | "gone";
  /** `CardPairingModal`'s `initialData`, built the way CardChecklist builds it. Null until ready. */
  initialData: PairingInitialData | null;
  /** The sources the parked fetch drew from. */
  sources: FetchSource[] | undefined;
  resolveChecklistPairs: ReturnType<typeof resolveChecklistPairs>;
  /** Match Cards' Confirm: the resume tail, then the job's report (built or failed). */
  confirm: (result: PairingResult) => Promise<JobOutcome>;
  /** The batch is gone: runs the fetch again (served from the cache) and parks, commits or fails like a first run. */
  refetch: () => Promise<JobOutcome>;
  busy: boolean;
}

/** Match Cards' inputs and actions for one parked job (null: nothing open). */
export function useMatchCardsSession(job: SetUpJobView | null): MatchCardsSession {
  const convex = useConvex();
  const deps = useMemo(() => convexLeafBuildDeps(convex), [convex]);
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState<CandidateBatch | null | undefined>(undefined);
  const leafId = job?.leafId;

  useEffect(() => {
    if (!leafId) return;
    const watcher = convex.watchQuery(api.checklistCandidates.getReadyCandidates, { selectorOptionId: leafId });
    const read = () => {
      try {
        setBatch(watcher.localQueryResult());
      } catch {
        setBatch(undefined);
      }
    };
    const unsubscribe = watcher.onUpdate(read);
    read();
    return () => {
      unsubscribe();
      setBatch(undefined);
    };
  }, [convex, leafId]);

  const status: MatchCardsSession["status"] =
    !job || batch === undefined
      ? "loading"
      : batch !== null && batch.total > 0 && batch.batchId === job.candidateBatchId
        ? "ready"
        : "gone";
  const initialData = useMemo(() => (status === "ready" ? streamedPairing(batch) : null), [status, batch]);
  const pairs = useMemo(
    () => (leafId ? resolveChecklistPairs(convex, leafId) : async () => []),
    [convex, leafId],
  );

  const settle = useCallback(
    async (outcome: JobOutcome) => {
      if (!job || outcome.kind === "aborted" || outcome.kind === "held") return;
      await convex.mutation(api.setUp.report, { jobId: job.jobId, outcome });
    },
    [convex, job],
  );

  const confirm = useCallback(
    async (result: PairingResult) => {
      if (!job) return { kind: "aborted" } as const;
      setBusy(true);
      try {
        const outcome = await commitConfirmedCards(deps, job.leafId, result);
        await settle(outcome);
        return outcome;
      } finally {
        setBusy(false);
      }
    },
    [deps, job, settle],
  );

  const refetch = useCallback(async () => {
    if (!job) return { kind: "aborted" } as const;
    setBusy(true);
    try {
      const outcome = await buildChecklistLeaf(deps, job.leafId);
      await settle(outcome);
      return outcome;
    } finally {
      setBusy(false);
    }
  }, [deps, job, settle]);

  return {
    status,
    initialData,
    sources: job?.sources,
    resolveChecklistPairs: pairs,
    confirm,
    refetch,
    busy,
  };
}
