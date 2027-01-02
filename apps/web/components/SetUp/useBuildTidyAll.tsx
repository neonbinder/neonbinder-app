import { useCallback, useMemo, useState, type RefObject } from "react";
import { useSearchParams } from "react-router";
import { useTidyWalkUrl } from "@/components/SetSelector/tidy/useTidyWalkUrl";
import { resetSitting } from "@/components/SetSelector/tidy/walk-order";
import { deriveBuildRows, type LeafAttention } from "@/components/SetUp/BuildLedger";
import { LeafAttentionProbe, TidyRunCountProbe, TidyWalkHost } from "@/components/SetUp/BuildDialogs";
import type { SetUpJobView } from "@/components/SetUp/setUpApi";
import { useTidyAll } from "@/components/SetUp/useTidyAll";

/**
 * The Build step's Tidy Up All wiring (NEO-681), lifted out of `BuildStep` unchanged so
 * the Set Builder's set screen (NEO-739) runs the very same walk: each built row's
 * attention is read by a probe, the ledger's rows are derived from it, and `useTidyAll`
 * walks the rows that need tidying, in ledger order (`?tidyAll=1`).
 *
 * `walkJob` is only ever one of this run's built leaves, so a pasted `row=` never
 * reaches a query.
 */
export function useBuildTidyAll(jobs: readonly SetUpJobView[] | undefined) {
  const [attention, setAttention] = useState<ReadonlyMap<string, LeafAttention>>(() => new Map());
  const reportAttention = useCallback((leafId: string, facts: LeafAttention | undefined) => {
    setAttention((prev) => {
      const before = prev.get(leafId);
      if (before === facts) return prev;
      if (
        before &&
        facts &&
        before.total === facts.total &&
        before.attention === facts.attention &&
        before.blocking === facts.blocking &&
        before.namesAwaitingLookup === facts.namesAwaitingLookup
      ) {
        return prev;
      }
      const next = new Map(prev);
      if (facts) next.set(leafId, facts);
      else next.delete(leafId);
      return next;
    });
  }, []);

  const [params] = useSearchParams();
  const walk = useTidyWalkUrl();
  // The walk's row is only ever one of this run's built leaves, so a pasted `row=` never reaches a query.
  const walkRowParam = walk.location.kind !== "closed" ? params.get("row") : null;
  const walkJob = walkRowParam ? jobs?.find((job) => job.leafId === walkRowParam && job.status === "built") : undefined;

  // NEO-811: what each row's walk would open, read only while a run is open (`TidyRunCountProbe`).
  const [runCounts, setRunCounts] = useState<ReadonlyMap<string, number>>(() => new Map());
  const reportRunCount = useCallback((leafId: string, count: number | undefined) => {
    setRunCounts((prev) => {
      if (prev.get(leafId) === count) return prev;
      const next = new Map(prev);
      if (count !== undefined) next.set(leafId, count);
      else next.delete(leafId);
      return next;
    });
  }, []);

  const derived = useMemo(() => deriveBuildRows(jobs ?? [], attention), [jobs, attention]);
  // Tidy Up All: the same walk, row after row (`?tidyAll=1`), in ledger order. A row's count is
  // what its walk opens (NEO-811) once that is read; until then the ledger's Tidy Up count.
  const tidyRows = useMemo(
    () =>
      derived.map(({ job, state, tidyCount }) => ({
        id: job.leafId as string,
        tidy: state === "tidy",
        count: runCounts.get(job.leafId as string) ?? tidyCount,
      })),
    [derived, runCounts],
  );
  const tidyAll = useTidyAll({ walk, params, rowId: walkRowParam, rows: tidyRows });
  /** Opens the run on the first row that needs tidying; false when no row does. */
  const startTidyAll = useCallback((): boolean => {
    const first = derived.find(({ state }) => state === "tidy");
    if (!first) return false;
    // Every row starts a new sitting with the run (not on the row switch inside it).
    // A row that has nothing to tidy yet may by the time the run reaches it.
    for (const row of tidyRows) resetSitting(row.id);
    tidyAll.start(first.job.leafId);
    return true;
  }, [derived, tidyRows, tidyAll]);

  // The rows whose walk-counts the run needs: the tidy rows, while it runs.
  const countLeafIds = useMemo(
    () => (tidyAll.active ? tidyRows.filter((row) => row.tidy).map((row) => row.id) : []),
    [tidyAll.active, tidyRows],
  );

  return { derived, params, walk, walkJob, tidyAll, startTidyAll, reportAttention, reportRunCount, countLeafIds };
}

type BuildTidy = ReturnType<typeof useBuildTidyAll>;

/** The probes that read each built row's cards, and the Tidy Up walk itself (one row at a time). */
export function BuildTidyHosts({
  jobs,
  walkJob,
  walk,
  tidyAll,
  reportAttention,
  reportRunCount,
  countLeafIds,
  restoreFocusRef,
}: {
  jobs: readonly SetUpJobView[] | undefined;
  walkJob: BuildTidy["walkJob"];
  walk: BuildTidy["walk"];
  tidyAll: BuildTidy["tidyAll"];
  reportAttention: BuildTidy["reportAttention"];
  /** NEO-811: where `TidyRunCountProbe` reports what a row's walk would open. */
  reportRunCount: BuildTidy["reportRunCount"];
  /** NEO-811: the rows to count (the tidy rows, while a run is open). */
  countLeafIds: BuildTidy["countLeafIds"];
  restoreFocusRef: RefObject<HTMLElement | null>;
}) {
  return (
    <>
      {/* A built row's cards are read for its Tidy Up count and its children's hold. */}
      {jobs
        ?.filter((job) => job.status === "built")
        .map((job) => (
          <LeafAttentionProbe
            key={job.leafId}
            leafId={job.leafId}
            onChange={reportAttention}
            paused={walkJob?.leafId === job.leafId}
          />
        ))}

      {/* NEO-811: while a Tidy Up All run is open, each row it will walk is counted the way its walk counts. */}
      {jobs
        ?.filter((job) => job.status === "built" && countLeafIds.includes(job.leafId))
        .map((job) => <TidyRunCountProbe key={job.leafId} leafId={job.leafId} onChange={reportRunCount} />)}

      {walkJob && (
        <TidyWalkHost
          // Each row of a Tidy Up All run starts a fresh walk (its own memory and sitting).
          key={walkJob.leafId}
          leafId={walkJob.leafId}
          onClose={walk.close}
          onFinished={tidyAll.active ? tidyAll.onFinished : undefined}
          run={tidyAll.run}
          restoreFocusRef={restoreFocusRef}
        />
      )}
    </>
  );
}
