/**
 * NEO-681 (D4-D6), NEO-940 — Set Up's build queue, and what is left of the browser side of it.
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
 *   `createRunnerEngine`    the browser picker, kept ONLY for the cases `setUpExecutor.test.ts` does not
 *                           have a counterpart for yet (the work action's run/report/heartbeat paths,
 *                           which need a Clerk session and a loopback client). It runs nowhere in the
 *                           app. DELETE IT, `useSetUpRunner.test.tsx` and the pinned numbers' "kept in
 *                           step by hand" comments in `lib/setUpRunState.ts` once those cases are covered.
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

/** Most jobs this tab runs at once: the server's own cap (`MAX_BUILDING_JOBS`), the checklist one inside it. */
export const MAX_RUNNING_JOBS = 2;
export const MAX_RUNNING_CHECKLIST_JOBS = 1;
/**
 * A source that the build refused as pink/looking-up while its cards already read
 * clear here is asked again after this long, not at once, so two readings that
 * disagree cannot spin.
 */
export const HELD_RETRY_MS = 10_000;
/**
 * How often a running job renews its lease. The server's lease is 10 minutes
 * (`LEASE_MS`); a renew every 3 survives two missed beats before the job can
 * read as queued and be claimed a second time.
 */
export const RENEW_MS = 3 * 60 * 1000;

export type ClaimReason =
  | "gone"
  | "notQueued"
  | "throttled"
  | "waitingOnSource"
  | "tidyUpFirst"
  | "lookingUpTeams";

export type ClaimResult =
  | { claimed: true; attempt: number; kind: "checklist" | "parallel"; leafId: SetId }
  | { claimed: false; reason: ClaimReason };

/** Everything the engine touches outside itself. */
export interface RunnerIo {
  claim(jobId: JobId): Promise<ClaimResult>;
  report(jobId: JobId, attempt: number | undefined, outcome: Exclude<JobOutcome, { kind: "aborted" }>): Promise<unknown>;
  /** The heartbeat. `ok: false` (stale, gone, notBuilding): another claim holds the job now. A throw is a missed beat, not a loss. */
  renew(jobId: JobId, attempt: number): Promise<{ ok: boolean }>;
  runChecklist(leafId: SetId, abandoned: () => boolean): Promise<JobOutcome>;
  runParallel(leafId: SetId): Promise<JobOutcome>;
  /** Watches a source leaf's cards; calls back with whether any of them holds its parallels back. Returns the unsubscribe. */
  watchHold(sourceLeafId: SetId, onBlocking: (blocking: boolean) => void): () => void;
}

export interface RunnerEngine {
  /** The latest `setUp.jobs`; picks again. */
  onJobs(jobs: readonly SetUpJobView[]): void;
  /** Stops taking new work. */
  stop(): void;
  inFlight(): ReadonlySet<JobId>;
  /** Resolves once nothing is being picked or run (tests). */
  idle(): Promise<void>;
}

/**
 * The picker, with no React in it. `onChange` is told whenever the set of jobs
 * this engine is running changes.
 */
export function createRunnerEngine(io: RunnerIo, onChange: () => void = () => undefined): RunnerEngine {
  let jobs: readonly SetUpJobView[] = [];
  let stopped = false;
  let pumping = false;
  let dirty = false;
  const running = new Map<JobId, "checklist" | "parallel">();
  /** Jobs the server refused since the jobs query last moved. */
  let refused = new Set<JobId>();
  /** Sources whose cards are subscribed because they hold a parallel back. */
  const heldSources = new Map<SetId, () => void>();
  const tails = new Set<Promise<unknown>>();

  const wake = () => {
    void pump();
  };

  const holdSource = (source: SetId, fromBuild: boolean) => {
    if (heldSources.has(source) || stopped) return;
    let first = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      const stop = heldSources.get(source);
      heldSources.delete(source);
      stop?.();
      // The held jobs were set aside as refused; the source is clear now.
      refused = new Set();
      wake();
    };
    const unsubscribe = io.watchHold(source, (blocking) => {
      const wasFirst = first;
      first = false;
      if (blocking) return;
      if (wasFirst && fromBuild) {
        timer = setTimeout(release, HELD_RETRY_MS);
        return;
      }
      release();
    });
    heldSources.set(source, () => {
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
    });
  };

  const candidates = (): SetUpJobView[] => {
    const byLeaf = new Map(jobs.map((j) => [j.leafId, j]));
    return jobs.filter((job) => {
      if (job.status !== "queued" || running.has(job.jobId) || refused.has(job.jobId)) return false;
      if (job.kind !== "parallel" || !job.sourceLeafId) return true;
      if (heldSources.has(job.sourceLeafId)) return false;
      const source = byLeaf.get(job.sourceLeafId);
      return source === undefined || source.status === "built";
    });
  };

  const checklistRunning = () => [...running.values()].filter((k) => k === "checklist").length;

  const run = async (job: SetUpJobView, attempt: number) => {
    // The lease heartbeat. A renew the server refuses means another claim holds
    // this job (or it is gone): this run stops its remaining writes where the
    // code allows (the checklist build's `abandoned` checks) and never reports,
    // since the report would only be refused as stale.
    let lost = false;
    const beat = setInterval(() => {
      io.renew(job.jobId, attempt).then(
        (res) => {
          if (res.ok === false) lost = true;
        },
        () => undefined,
      );
    }, RENEW_MS);
    let outcome: JobOutcome;
    try {
      outcome =
        job.kind === "checklist"
          ? await io.runChecklist(job.leafId, () => stopped || lost)
          : await io.runParallel(job.leafId);
    } catch (error) {
      outcome = {
        kind: "failed",
        failure: `Error: ${error instanceof Error ? error.message : "Unknown error"}`,
      };
    } finally {
      clearInterval(beat);
    }
    if (!lost) {
      const reportable = outcome.kind === "aborted" ? ({ kind: "held" } as const) : outcome;
      try {
        await io.report(job.jobId, attempt, reportable);
      } catch {
        // A report that never lands leaves the job to its lease, which reads as queued.
      }
      if (outcome.kind === "held" && job.sourceLeafId) holdSource(job.sourceLeafId, true);
    }
    // The jobs query has not necessarily shown the report yet, and its own move
    // (built, parked, failed, queued again) is what picks this job next; until it
    // does, the stale "queued" row must not be claimed a second time.
    refused.add(job.jobId);
    running.delete(job.jobId);
    onChange();
    wake();
  };

  async function pump(): Promise<void> {
    if (stopped) return;
    if (pumping) {
      dirty = true;
      return;
    }
    pumping = true;
    try {
      do {
        dirty = false;
        for (const job of candidates()) {
          if (stopped) break;
          if (running.size >= MAX_RUNNING_JOBS) break;
          if (job.kind === "checklist" && checklistRunning() >= MAX_RUNNING_CHECKLIST_JOBS) continue;
          let claim: ClaimResult;
          try {
            claim = await io.claim(job.jobId);
          } catch {
            refused.add(job.jobId);
            continue;
          }
          if (!claim.claimed) {
            if (claim.reason === "throttled") break;
            if (claim.reason === "tidyUpFirst" || claim.reason === "lookingUpTeams") {
              if (job.sourceLeafId) holdSource(job.sourceLeafId, false);
            }
            refused.add(job.jobId);
            continue;
          }
          if (stopped) {
            await io.report(job.jobId, claim.attempt, { kind: "held" }).catch(() => undefined);
            break;
          }
          running.set(job.jobId, claim.kind);
          onChange();
          const tail = run(job, claim.attempt);
          tails.add(tail);
          void tail.finally(() => tails.delete(tail));
        }
      } while (dirty && !stopped);
    } finally {
      pumping = false;
    }
  }

  return {
    onJobs(next) {
      jobs = next;
      refused = new Set();
      wake();
    },
    stop() {
      stopped = true;
      for (const release of heldSources.values()) release();
      heldSources.clear();
    },
    inFlight: () => new Set(running.keys()),
    async idle() {
      while (pumping || tails.size > 0) {
        await Promise.allSettled([...tails]);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    },
  };
}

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
