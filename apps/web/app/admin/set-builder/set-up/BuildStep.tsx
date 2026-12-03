import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { liveSearchParams, noteSearchWrite } from "@/components/SetSelector/live-search-params";
import { useTidyWalkUrl } from "@/components/SetSelector/tidy/useTidyWalkUrl";
import { resetSitting } from "@/components/SetSelector/tidy/walk-order";
import BuildLedger, {
  deriveBuildRows,
  summarizeBuild,
  type BuildLedgerRow,
  type LeafAttention,
} from "@/components/SetUp/BuildLedger";
import { LeafAttentionProbe, MatchCardsDialog, TidyWalkHost } from "@/components/SetUp/BuildDialogs";
import { StepFooter } from "@/components/SetUp/footer-host";
import { TIDY_ALL_KEY, TIDY_ALL_PARAM, nowhereToFocus, useTidyAll } from "@/components/SetUp/useTidyAll";
import { useRetryJob, useSetUpJobStatuses, useSkipJob, useStartBuild } from "@/components/SetUp/setUpApi";
import { useSetUpRunner } from "@/components/SetUp/useSetUpRunner";
import type { SetUpStepProps } from "./step-types";

/**
 * Step 8: the build, and everything that needs the admin, in one ledger. One
 * line per insert or parallel (and the Base), each with at most one action
 * that opens the real dialog right there:
 *
 *   Match Cards   the real Match Cards dialog, on the fetch the build stored.
 *                 Closing it leaves the row waiting for you.
 *   Tidy Up       the real Tidy Up walk for that row's cards (`?tidy=` and
 *                 `row=` in the URL, so Back and a refresh work).
 *   Try again     builds the row once more.
 *   Skip          beside Try again: sets the row aside (its parallels with it).
 *                 It is not built here (the single variant builder can still
 *                 build it later) and counts as finished, so Done unlocks.
 *
 * The rows are the server's queue (`setUp.jobs`); this open tab is what runs
 * it (`useSetUpRunner`). A parallel reads "Waiting on <parent>" until its
 * parent is built and tidy, then starts on its own.
 */

const NOTHING_BUILDING_TEXT = "Nothing is building yet. Press Build it to start.";
const COULDNT_START_TEXT = "The build didn't start. Press Build it to try again.";

/**
 * The ledger as it will be the moment the run exists: one Waiting line for each
 * row the server is about to queue (the Base, the base parallels, each insert
 * and its parallels), named from the set's own rows. Shown only between
 * pressing Build it and the first job arriving, so the step has something to
 * look at at once; the real queue replaces it.
 */
function PlannedLedger({ facts }: { facts: SetUpStepProps["facts"] }) {
  const insertTree = useQuery(
    api.selectorOptions.getInsertTreeByVariantType,
    facts.insertType ? { variantTypeId: facts.insertType._id } : "skip",
  );
  const baseParallels = useQuery(
    api.selectorOptions.getSelectorOptions,
    facts.parallelType ? { level: "insert", parentId: facts.parallelType._id } : "skip",
  );
  const ready = (!facts.insertType || insertTree !== undefined) && (!facts.parallelType || baseParallels !== undefined);
  const rows = useMemo<BuildLedgerRow[]>(() => {
    const waiting = (key: string, name: string, indented: boolean): BuildLedgerRow => ({
      key,
      name,
      indented,
      state: "queued",
      text: "Waiting",
    });
    const out: BuildLedgerRow[] = [];
    if (facts.base) out.push(waiting(facts.base._id, facts.base.value, false));
    for (const { insert, parallels } of insertTree ?? []) {
      out.push(waiting(insert._id, insert.value, false));
      for (const parallel of parallels) out.push(waiting(parallel._id, parallel.value, true));
    }
    for (const parallel of baseParallels ?? []) out.push(waiting(parallel._id, parallel.value, true));
    return out;
  }, [facts.base, insertTree, baseParallels]);
  if (!ready || rows.length === 0) {
    return (
      <p role="status" className="text-sm text-ink-3">
        Starting the build…
      </p>
    );
  }
  return <BuildLedger rows={rows} />;
}

export default function BuildStep({ setId, facts }: SetUpStepProps) {
  const navigate = useNavigate();
  const jobs = useSetUpJobStatuses(setId);
  const runner = useSetUpRunner(setId, { enabled: (jobs?.length ?? 0) > 0 });
  const retry = useRetryJob();
  const skip = useSkipJob();
  const start = useStartBuild(setId);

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
        before.blocking === facts.blocking
      ) {
        return prev;
      }
      const next = new Map(prev);
      if (facts) next.set(leafId, facts);
      else next.delete(leafId);
      return next;
    });
  }, []);

  const [matchingJobId, setMatchingJobId] = useState<Id<"setUpJobs"> | null>(null);
  const closeMatch = useCallback(() => setMatchingJobId(null), []);
  const matchingJob = matchingJobId ? jobs?.find((job) => job.jobId === matchingJobId && job.status === "parked") : undefined;
  // The row moved on (built, failed): a later park must not reopen a dialog nobody asked for.
  if (matchingJobId && jobs && !matchingJob) setMatchingJobId(null);

  const [params] = useSearchParams();
  const walk = useTidyWalkUrl();
  // The walk's row is only ever one of this run's built leaves, so a pasted `row=` never reaches a query.
  const walkRowParam = walk.location.kind !== "closed" ? params.get("row") : null;
  const walkJob = walkRowParam ? jobs?.find((job) => job.leafId === walkRowParam && job.status === "built") : undefined;

  const actionRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const headingRef = useRef<HTMLParagraphElement | null>(null);
  const openedFor = useRef<string | null>(null);
  // Handed back to when a dialog closes: the row's button if it is still there (a row that
  // finished has none), else the ledger's headline.
  // Between two rows of a Tidy Up All run it answers "nowhere" (see `useTidyAll`).
  const switchingRef = useRef<() => boolean>(() => false);
  const restoreRef = useMemo<RefObject<HTMLElement | null>>(
    () =>
      ({
        get current(): HTMLElement | null {
          if (switchingRef.current()) return nowhereToFocus();
          return (openedFor.current ? actionRefs.current.get(openedFor.current) : null) ?? headingRef.current;
        },
      }) as RefObject<HTMLElement | null>,
    [],
  );

  const openTidy = useCallback(
    (job: { jobId: string; leafId: string }) => {
      openedFor.current = job.jobId;
      // A new sitting: anything skipped last time is offered again (as CardChecklist.openTidyWalk).
      resetSitting(job.leafId);
      // The walk's own write starts from this one, so the row it walks and
      // `?tidy=first` land in one history entry.
      const next = new URLSearchParams(liveSearchParams(params));
      next.set("row", job.leafId);
      next.delete(TIDY_ALL_PARAM);
      noteSearchWrite(next);
      walk.open();
    },
    [params, walk],
  );

  const derived = useMemo(() => deriveBuildRows(jobs ?? [], attention), [jobs, attention]);
  // Tidy Up All: the same walk, row after row (`?tidyAll=1`), in ledger order.
  const tidyRows = useMemo(
    () => derived.map(({ job, state, tidyCount }) => ({ id: job.leafId as string, tidy: state === "tidy", count: tidyCount })),
    [derived],
  );
  const tidyAll = useTidyAll({ walk, params, rowId: walkRowParam, rows: tidyRows });
  useEffect(() => {
    switchingRef.current = tidyAll.switching;
  }, [tidyAll.switching]);
  const openTidyAll = useCallback(() => {
    const first = derived.find(({ state }) => state === "tidy");
    if (!first) return;
    openedFor.current = TIDY_ALL_KEY;
    // Every row starts a new sitting with the run (not on the row switch inside it).
    for (const row of tidyRows) if (row.tidy) resetSitting(row.id);
    tidyAll.start(first.job.leafId);
  }, [derived, tidyRows, tidyAll]);
  // The job just skipped, until its row reads Skipped and focus has moved on.
  const skippedJobId = useRef<string | null>(null);
  const skipRow = useCallback(
    (jobId: string) => {
      skippedJobId.current = jobId;
      void skip(jobId as Id<"setUpJobs">).then(
        (ok) => {
          if (!ok && skippedJobId.current === jobId) skippedJobId.current = null;
        },
        () => {
          if (skippedJobId.current === jobId) skippedJobId.current = null;
        },
      );
    },
    [skip],
  );
  const rows = useMemo<BuildLedgerRow[]>(
    () =>
      derived.map(({ job, state, text }) => {
        const base = { key: job.jobId, name: job.name, indented: job.kind === "parallel", state, text };
        switch (state) {
          case "matching":
            return {
              ...base,
              action: {
                label: "Match Cards",
                ariaLabel: `Match Cards for ${job.name}`,
                onPress: () => {
                  openedFor.current = job.jobId;
                  setMatchingJobId(job.jobId);
                },
              },
            };
          case "tidy":
            return {
              ...base,
              action: {
                label: "Tidy Up",
                ariaLabel: `Tidy Up for ${job.name}`,
                onPress: () => openTidy(job),
              },
            };
          case "failed":
            return {
              ...base,
              action: {
                label: "Try again",
                ariaLabel: `Try again for ${job.name}`,
                onPress: () => void retry(job.jobId),
              },
              secondaryAction: {
                label: "Skip",
                ariaLabel: `Skip ${job.name}`,
                onPress: () => skipRow(job.jobId),
              },
            };
          default:
            return base;
        }
      }),
    [derived, openTidy, retry, skipRow],
  );
  const summary = summarizeBuild(rows);

  // The skipped row has no button now: focus goes to the next row that needs you
  // (after it, then from the top), else the ledger's headline.
  useEffect(() => {
    const jobId = skippedJobId.current;
    if (!jobId) return;
    const at = rows.findIndex((row) => row.key === jobId);
    if (at === -1 || rows[at].state !== "skipped") return;
    skippedJobId.current = null;
    const needs = (row: BuildLedgerRow) =>
      row.action !== undefined && (row.state === "matching" || row.state === "tidy" || row.state === "failed");
    const next = [...rows.slice(at + 1), ...rows.slice(0, at)].find(needs);
    (next ? actionRefs.current.get(next.key) : headingRef.current)?.focus();
  }, [rows]);

  // Starting from here (the step opened with no run, a pasted link): the same press as Attributes'.
  // Arriving from Attributes' Build it: the step opens first and the run starts from here.
  const arrivedFromAttributes = (useLocation().state as { from?: string } | null)?.from === "attributes";
  const [starting, setStarting] = useState(arrivedFromAttributes);
  const [startError, setStartError] = useState<string | null>(null);
  const buildIt = useCallback(async () => {
    setStarting(true);
    setStartError(null);
    try {
      await start();
    } catch (error) {
      setStartError(error instanceof ConvexError && typeof error.data === "string" ? error.data : COULDNT_START_TEXT);
    } finally {
      setStarting(false);
    }
  }, [start]);

  // Safe to start twice (a leaf that has a job is left alone), so a refresh on this step is harmless.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!arrivedFromAttributes || autoStarted.current) return;
    autoStarted.current = true;
    void buildIt();
  }, [arrivedFromAttributes, buildIt]);

  // One footer at one position in the tree, so focus stays on its button when the jobs arrive
  // and "Build it" becomes "Done".
  const noRun = jobs !== undefined && jobs.length === 0;

  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus:outline-none">
        Build
      </h2>
      {(jobs === undefined || noRun) && starting ? (
        <PlannedLedger facts={facts} />
      ) : jobs === undefined ? (
        <p className="text-sm text-ink-3">Loading…</p>
      ) : noRun ? (
        <p className="text-sm text-ink-2">{NOTHING_BUILDING_TEXT}</p>
      ) : (
        <BuildLedger
          rows={rows}
          keepOpen={runner.running}
          actionRefs={actionRefs}
          headingRef={headingRef}
          tidyAll={{ label: "Tidy Up All", ariaLabel: "Tidy Up All", onPress: openTidyAll }}
        />
      )}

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

      {matchingJob && <MatchCardsDialog job={matchingJob} onClose={closeMatch} restoreFocusRef={restoreRef} />}

      {walkJob && (
        <TidyWalkHost
          // Each row of a Tidy Up All run starts a fresh walk (its own memory and sitting).
          key={walkJob.leafId}
          leafId={walkJob.leafId}
          onClose={walk.close}
          onFinished={tidyAll.active ? tidyAll.onFinished : undefined}
          run={tidyAll.run}
          restoreFocusRef={restoreRef}
        />
      )}

      <StepFooter
        nextLabel={noRun ? "Build it" : "Done"}
        onNext={noRun ? () => void buildIt() : () => navigate(facts.builderPath)}
        held={noRun ? starting : !summary.finished}
        reason={
          noRun
            ? "Starting…"
            : summary.needYou > 0
              ? `${summary.needYou} still ${summary.needYou === 1 ? "needs" : "need"} you.`
              : "Still building."
        }
      >
        {noRun && startError && (
          <p role="alert" className="text-neon-pink-text">
            {startError}
          </p>
        )}
      </StepFooter>
    </div>
  );
}
