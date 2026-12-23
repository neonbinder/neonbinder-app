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

/** What Confirm answered: the job's outcome, or a refusal to take the row (nothing was committed). */
export type ConfirmOutcome = JobOutcome | { kind: "refused"; reason: string };

/** What the Build step says when the row's confirm lease is not free (`matchCards.claimBrowserConfirm`). */
export const CONFIRM_REFUSED_TEXT = {
  confirming: "An agent is confirming this row. It updates here when that finishes.",
  notParked: "This row isn't waiting on Match Cards anymore.",
  stale: "This row changed since Match Cards opened. Open it again.",
} as const;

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
  /**
   * Match Cards' Confirm: takes the row's confirm lease (the one an agent's confirm takes), commits, then
   * the job's report (built or failed), then lets the lease go. A lease that is not free (an agent is
   * confirming, the row moved on) commits nothing and answers `refused` with the sentence to show.
   */
  confirm: (result: PairingResult) => Promise<ConfirmOutcome>;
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
    async (result: PairingResult): Promise<ConfirmOutcome> => {
      if (!job) return { kind: "aborted" } as const;
      setBusy(true);
      let held: { lease: number } | null = null;
      try {
        // The same claim an agent's confirm takes: while either holds the row, the other is refused and
        // nothing is committed twice.
        if (job.candidateBatchId === undefined) return { kind: "refused", reason: CONFIRM_REFUSED_TEXT.notParked };
        const claim = await convex.mutation(api.matchCards.claimBrowserConfirm, {
          jobId: job.jobId,
          attempt: job.attempts,
          batchId: job.candidateBatchId,
        });
        if (!claim.ok) {
          return {
            kind: "refused",
            reason:
              claim.reason === "confirming"
                ? CONFIRM_REFUSED_TEXT.confirming
                : claim.reason === "notParked"
                  ? CONFIRM_REFUSED_TEXT.notParked
                  : CONFIRM_REFUSED_TEXT.stale,
          };
        }
        held = claim;
        const outcome = await commitConfirmedCards(deps, job.leafId, result);
        await settle(outcome);
        return outcome;
      } finally {
        if (held) {
          // After the report (which clears the lease with the row's other fields): a no-op then. On any
          // other way out it frees the row for the next confirm.
          try {
            await convex.mutation(api.matchCards.releaseBrowserConfirm, { jobId: job.jobId, lease: held.lease });
          } catch {
            // A release that never lands leaves the lease to expire on its own.
          }
        }
        setBusy(false);
      }
    },
    [convex, deps, job, settle],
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
