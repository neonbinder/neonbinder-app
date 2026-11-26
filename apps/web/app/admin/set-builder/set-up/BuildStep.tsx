import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ConvexError } from "convex/values";
import type { Id } from "@/convex/_generated/dataModel";
import { liveSearchParams, noteSearchWrite } from "@/components/SetSelector/live-search-params";
import { useTidyWalkUrl } from "@/components/SetSelector/tidy/useTidyWalkUrl";
import { cardsLeftText } from "@/components/SetSelector/tidy/walk-order";
import BuildLedger, {
  deriveBuildRows,
  summarizeBuild,
  type BuildLedgerRow,
  type LeafAttention,
} from "@/components/SetUp/BuildLedger";
import { LeafAttentionProbe, MatchCardsDialog, TidyWalkHost } from "@/components/SetUp/BuildDialogs";
import { StepFooter } from "@/components/SetUp/footer-host";
import { useRetryJob, useSetUpJobStatuses, useStartBuild } from "@/components/SetUp/setUpApi";
import { useSetUpRunner } from "@/components/SetUp/useSetUpRunner";
import type { SetUpStepProps } from "./step-types";

/**
 * Step 9: the build, and everything that needs the admin, in one ledger. One
 * line per insert or parallel (and the Base), each with at most one action
 * that opens the real dialog right there:
 *
 *   Match Cards   the real Match Cards dialog, on the fetch the build stored.
 *                 Closing it leaves the row waiting for you.
 *   Tidy Up (N)   the real Tidy Up walk for that row's cards (`?tidy=` and
 *                 `row=` in the URL, so Back and a refresh work).
 *   Try again     builds the row once more.
 *
 * The rows are the server's queue (`setUp.jobs`); this open tab is what runs
 * it (`useSetUpRunner`). A parallel reads "Waiting on <parent>" until its
 * parent is built and tidy, then starts on its own.
 */

const NOTHING_BUILDING_TEXT = "Nothing is building yet. Press Build it to start.";
const COULDNT_START_TEXT = "The build didn't start. Press Build it to try again.";

export default function BuildStep({ setId }: SetUpStepProps) {
  const navigate = useNavigate();
  const jobs = useSetUpJobStatuses(setId);
  const runner = useSetUpRunner(setId, { enabled: (jobs?.length ?? 0) > 0 });
  const retry = useRetryJob();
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
  const restoreRef = useMemo<RefObject<HTMLElement | null>>(
    () =>
      ({
        get current(): HTMLElement | null {
          return (openedFor.current ? actionRefs.current.get(openedFor.current) : null) ?? headingRef.current;
        },
      }) as RefObject<HTMLElement | null>,
    [],
  );

  const openTidy = useCallback(
    (job: { jobId: string; leafId: string }) => {
      openedFor.current = job.jobId;
      // The walk's own write starts from this one, so the row it walks and
      // `?tidy=first` land in one history entry.
      const next = new URLSearchParams(liveSearchParams(params));
      next.set("row", job.leafId);
      noteSearchWrite(next);
      walk.open();
    },
    [params, walk],
  );

  const derived = useMemo(() => deriveBuildRows(jobs ?? [], attention), [jobs, attention]);
  const rows = useMemo<BuildLedgerRow[]>(
    () =>
      derived.map(({ job, state, text, tidyCount }) => {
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
                label: `Tidy Up (${tidyCount})`,
                ariaLabel: `Tidy Up ${job.name}: ${cardsLeftText(tidyCount)}`,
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
            };
          default:
            return base;
        }
      }),
    [derived, openTidy, retry],
  );
  const summary = summarizeBuild(rows);

  // Starting from here (the step opened with no run, a pasted link): the same press as Attributes'.
  const [starting, setStarting] = useState(false);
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

  if (jobs !== undefined && jobs.length === 0) {
    return (
      <div className="space-y-4">
        <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus-outline">
          Build
        </h2>
        <p className="text-sm text-ink-2">{NOTHING_BUILDING_TEXT}</p>
        <StepFooter nextLabel="Build it" onNext={() => void buildIt()} held={starting} reason="Starting…">
          {startError && <p role="alert">{startError}</p>}
        </StepFooter>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus-outline">
        Build
      </h2>
      {jobs === undefined ? (
        <p className="text-sm text-ink-3">Loading…</p>
      ) : (
        <BuildLedger rows={rows} keepOpen={runner.running} actionRefs={actionRefs} headingRef={headingRef} />
      )}

      {/* A built row's cards are read for its Tidy Up count and its children's hold. */}
      {jobs
        ?.filter((job) => job.status === "built")
        .map((job) => (
          <LeafAttentionProbe key={job.leafId} leafId={job.leafId} onChange={reportAttention} />
        ))}

      {matchingJob && <MatchCardsDialog job={matchingJob} onClose={closeMatch} restoreFocusRef={restoreRef} />}

      {walkJob && <TidyWalkHost leafId={walkJob.leafId} onClose={walk.close} restoreFocusRef={restoreRef} />}

      <StepFooter
        nextLabel="Done"
        onNext={() => navigate("/admin/set-builder")}
        held={!summary.finished}
        reason={
          summary.needYou > 0
            ? `${summary.needYou} still ${summary.needYou === 1 ? "needs" : "need"} you.`
            : "Still building."
        }
      />
    </div>
  );
}
