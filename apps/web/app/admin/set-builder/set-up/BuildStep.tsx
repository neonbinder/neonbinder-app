import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { useConvex, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { activateOnEnter } from "@/lib/dom/activate-on-enter";
import NeonButton from "@/components/modules/NeonButton";
import { ModeRadioGroup } from "@/components/primitives/ModeRadioGroup";
import {
  PICK_SOURCE_QUESTION,
  copyFromLabel,
  copyingFromText,
  pickFailedText,
  useBaseParallelsPlan,
} from "@/components/SetSelector/BaseParallelsBuildSection";
import { liveSearchParams, noteSearchWrite } from "@/components/SetSelector/live-search-params";
import { resetSitting } from "@/components/SetSelector/tidy/walk-order";
import BuildLedger, {
  CONFIRMING_ROW_BROWSER_OTHER_TEXT,
  CONFIRMING_ROW_BROWSER_TEXT,
  CONFIRMING_ROW_TEXT,
  summarizeBuild,
  type BuildLedgerRow,
} from "@/components/SetUp/BuildLedger";
import { MatchCardsDialog } from "@/components/SetUp/BuildDialogs";
import { StepFooter } from "@/components/SetUp/footer-host";
import { BuildTidyHosts, useBuildTidyAll } from "@/components/SetUp/useBuildTidyAll";
import { TIDY_ALL_KEY, TIDY_ALL_PARAM, nowhereToFocus } from "@/components/SetUp/useTidyAll";
import { useRetryAllJobs, useRetryJob, useSetUpEligibility, useSetUpJobStatuses, useSkipJob, useStartBuild } from "@/components/SetUp/setUpApi";
import { setsToBuildReturnPath } from "@/components/SetUp/steps";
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
 *   Retry all     above the rows, once two or more have failed: Try again for each of them
 *                 (`setUp.retryAll`, NEO-1115). Held while a parallel pick is owed.
 *   Skip          beside Try again: sets the row aside (its parallels with it).
 *                 It is not built here (the single variant builder can still
 *                 build it later) and counts as finished, so Done unlocks.
 *
 * The rows are the server's queue (`setUp.jobs`), and the server runs it (NEO-940:
 * `setUpExecutor`, as the admin who pressed Build it), so a closed tab does not stop
 * a build. This step only asks the server to look again (`setUp.kick`): when it opens,
 * and when a held parallel's source stops holding it back. A parallel reads "Waiting on
 * <parent>" until its parent is built and tidy, then starts on its own.
 *
 * NEO-779: when every row is built or skipped and the set still has cards a marketplace could
 * link (`eligible`), the footer offers the build again. A finished run purges the fetch cache, so
 * until Fetch has run and settled since it reads "Link remaining cards" and goes back through Fetch
 * (`onRelink`); after that it reads "Build it", which puts the rows back in the queue.
 */

const NOTHING_BUILDING_TEXT = "Nothing is building yet. Press Build it to start.";
const CARDS_STILL_NEED_LINKING_TEXT = "Some cards still need linking.";
const LINK_REMAINING_LABEL = "Link remaining cards";
const COULDNT_START_TEXT = "The build didn't start. Press Build it to try again.";
/** Beside the held Build it while a set with no Base has not said which parallel the others copy from. */
const PICK_PARALLEL_FIRST_TEXT = "Pick a parallel to copy from first.";
const RETRY_ALL_LABEL = "Retry all";
const RETRY_ALL_FAILED_TEXT = "Retry all didn't go through. Press Retry all to try again.";

/** What Retry all says it did. With more pages still to come, the server's count isn't the whole. */
function retriedText(retried: number, hasMore: boolean): string {
  if (hasMore) return "Trying every failed row again.";
  if (retried === 0) return "No rows left to try again.";
  return `Trying ${retried} ${retried === 1 ? "row" : "rows"} again.`;
}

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
  // NEO-791: a set with no Base builds from the parallel the operator picked. That parallel is a
  // checklist row of its own (unindented); the type's other parallels are built from it (indented).
  // NEO-1138: which it is, is the server's answer (an empty Base may not count).
  const plan = useBaseParallelsPlan(facts.parallelType?._id ?? null);
  const chosen = plan?.source?.kind === "chosenParallel" ? plan.source : undefined;
  const ready =
    (!facts.insertType || insertTree !== undefined) &&
    (!facts.parallelType || (baseParallels !== undefined && plan !== undefined));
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
    if (chosen) {
      out.push(waiting(chosen.id, chosen.value, false));
      for (const parallel of plan?.parallels ?? []) out.push(waiting(parallel._id, parallel.value, true));
    } else {
      for (const parallel of baseParallels ?? []) out.push(waiting(parallel._id, parallel.value, true));
    }
    return out;
  }, [facts.base, insertTree, baseParallels, chosen, plan?.parallels]);
  if (!ready || rows.length === 0) {
    return (
      <p role="status" className="text-sm text-ink-3">
        Starting the build…
      </p>
    );
  }
  return <BuildLedger rows={rows} />;
}

/**
 * NEO-791 (Jason: "yes the wizard should accept them"): a set with no Base asks which of the Parallel
 * type's own parallels the others copy from, exactly as the Set Builder does (NEO-673: the same list,
 * the same `setParallelTypeSource`). Nothing is chosen until the operator does, and the build is held
 * until then. Focus parks on the step's heading before the write, since this goes away once it lands.
 */
function ParallelSourcePick({
  parallelTypeId,
  options,
  parkFocusRef,
  questionId,
}: {
  parallelTypeId: Id<"selectorOptions">;
  options: ReadonlyArray<{ _id: Id<"selectorOptions">; value: string }>;
  /** The question's id, so a failed row's Try again can be described by it. */
  questionId: string;
  parkFocusRef: RefObject<HTMLElement | null>;
}) {
  const convex = useConvex();
  const [choice, setChoice] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groupRef = useRef<HTMLDivElement | null>(null);
  const saveRef = useRef<HTMLButtonElement | null>(null);
  // A choice that is no longer in the list (a parallel deleted meanwhile) is no choice.
  const picked = options.find((option) => option._id === choice);
  const save = () => {
    if (saving) return;
    if (!picked) {
      groupRef.current?.focus();
      return;
    }
    setError(null);
    setSaving(true);
    parkFocusRef.current?.focus();
    convex
      .mutation(api.parallelTypeSource.setParallelTypeSource, { parallelTypeId, sourceId: picked._id })
      .catch((failure: unknown) => {
        setError(pickFailedText(failure));
        saveRef.current?.focus();
      })
      .finally(() => setSaving(false));
  };
  return (
    <div className="space-y-3">
      <ModeRadioGroup
        label={PICK_SOURCE_QUESTION}
        labelId={questionId}
        value={picked?._id ?? ""}
        options={options.map((option) => ({ value: option._id, label: option.value }))}
        onChange={(next) => {
          setError(null);
          setChoice(next);
        }}
        required
        groupRef={groupRef}
      />
      <div className="flex flex-wrap items-center gap-2">
        <NeonButton
          ref={saveRef}
          className="max-w-full"
          onClick={save}
          onKeyDown={(event) => activateOnEnter(event, save, saving)}
          aria-disabled={!picked || saving || undefined}
          aria-busy={saving || undefined}
        >
          <span className="min-w-0 break-words">{copyFromLabel(picked?.value)}</span>
        </NeonButton>
      </div>
      {error && (
        <p role="alert" className="text-sm text-neon-pink-text">
          {error}
        </p>
      )}
    </div>
  );
}

export default function BuildStep({
  setId,
  facts,
  onRelink,
  fetchSettled,
}: SetUpStepProps & {
  onRelink: () => void;
  /** The Fetch step has run and settled since the run finished (the wizard's `relinked` + driver). */
  fetchSettled: boolean;
}) {
  const navigate = useNavigate();
  const [urlParams] = useSearchParams();
  const jobs = useSetUpJobStatuses(setId);
  const eligibility = useSetUpEligibility(setId);
  const convex = useConvex();
  const retry = useRetryJob();
  const skip = useSkipJob();
  const start = useStartBuild(setId);
  const retryAllJobs = useRetryAllJobs(setId);

  const [matchingJobId, setMatchingJobId] = useState<Id<"setUpJobs"> | null>(null);
  const closeMatch = useCallback(() => setMatchingJobId(null), []);
  // Why a Match Cards Confirm was refused (a confirm holds the row), and for which row: said under the ledger
  // until the next Match Cards press on any row (`onPress` clears it). It stays when the row's hold lets go or the
  // row moves on, so the alert a screen reader was told about is never taken away under it. `count` keys the alert
  // so an identical repeat is announced again.
  const [matchRefusal, setMatchRefusal] = useState<{
    name: string;
    reason: string;
    count: number;
  } | null>(null);
  const refusalCount = useRef(0);
  const matchingJob = matchingJobId ? jobs?.find((job) => job.jobId === matchingJobId && job.status === "parked") : undefined;
  // The row moved on (built, failed): a later park must not reopen a dialog nobody asked for.
  if (matchingJobId && jobs && !matchingJob) setMatchingJobId(null);

  const { derived, params, walk, walkJob, tidyAll, startTidyAll, reportAttention, reportRunCount, countLeafIds } = useBuildTidyAll(jobs);

  // NEO-940: the server runs the queue; this asks it to look again, best effort. Production's runner started
  // on mount (`useSetUpRunner`, `enabled: jobs.length > 0`): so does this.
  const kick = useCallback(() => {
    void (async () => {
      try {
        await convex.mutation(api.setUp.kick, { setId });
      } catch {
        // The pump re-checks on its own; a missed ask costs a delay, never a build.
      }
    })();
  }, [convex, setId]);
  const hasJobs = (jobs?.length ?? 0) > 0;
  useEffect(() => {
    if (hasJobs) kick();
  }, [hasJobs, kick]);
  // Production's `watchHold` (the browser runner's, removed in NEO-940): a held parallel starts the moment its source stops
  // holding it back (a pink card tidied, a team lookup done). The server cannot see a card edit
  // as a job event, so a row that was held and now reads Waiting is the ask.
  const heldBefore = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const held = new Set(derived.filter(({ state }) => state === "held").map(({ job }) => job.jobId as string));
    const released = derived.some(({ job, state }) => state === "queued" && heldBefore.current.has(job.jobId));
    heldBefore.current = held;
    if (released) kick();
  }, [derived, kick]);

  const actionRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const headingRef = useRef<HTMLParagraphElement | null>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);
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

  useEffect(() => {
    switchingRef.current = tidyAll.switching;
  }, [tidyAll.switching]);
  const openTidyAll = useCallback(() => {
    if (!derived.some(({ state }) => state === "tidy")) return;
    openedFor.current = TIDY_ALL_KEY;
    startTidyAll();
  }, [derived, startTidyAll]);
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
  // NEO-1115: Retry all. The ref stops a second press before the busy state has rendered.
  const retryAllInFlight = useRef(false);
  // Pressed, and its button not yet seen to go away.
  const retryAllPressed = useRef(false);
  const [retryingAll, setRetryingAll] = useState(false);
  const [retryAllSaid, setRetryAllSaid] = useState("");
  const [retryAllFailed, setRetryAllFailed] = useState(false);
  const retryAll = useCallback(async () => {
    if (retryAllInFlight.current) return;
    retryAllInFlight.current = true;
    retryAllPressed.current = true;
    setRetryingAll(true);
    setRetryAllSaid("");
    setRetryAllFailed(false);
    try {
      const { retried, hasMore } = await retryAllJobs();
      setRetryAllSaid(retriedText(retried, hasMore));
    } catch {
      retryAllPressed.current = false;
      setRetryAllFailed(true);
    } finally {
      retryAllInFlight.current = false;
      setRetryingAll(false);
    }
  }, [retryAllJobs]);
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
                  setMatchRefusal(null);
                  setMatchingJobId(job.jobId);
                },
                // A confirm holds the row (an agent's, or this admin's own Match Cards in another tab):
                // Match Cards waits for it to let go.
                ...(job.confirming
                  ? {
                      disabledReason:
                        job.confirming !== "browser"
                          ? CONFIRMING_ROW_TEXT
                          : job.heldByYou
                            ? CONFIRMING_ROW_BROWSER_TEXT
                            : CONFIRMING_ROW_BROWSER_OTHER_TEXT,
                    }
                  : {}),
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
  const failedCount = rows.filter((row) => row.state === "failed").length;

  // Retry all goes once fewer than two rows have failed: if its press is what took the rows away,
  // focus lands on the ledger's headline rather than nowhere. Focus moved elsewhere is left alone.
  useEffect(() => {
    if (!retryAllPressed.current || failedCount >= 2) return;
    retryAllPressed.current = false;
    const at = document.activeElement;
    if (!at || at === document.body || !at.isConnected) headingRef.current?.focus();
  }, [failedCount]);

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

  // NEO-791: a set with no Base builds from a parallel the operator picks. While that pick is owed
  // nothing starts, on its own or by Build it; the server refuses the same case (`setUp.go`).
  // NEO-1138: the server also says when an empty Base doesn't count, so the plan is asked beside a
  // Base too, but only while a pick could be owed: before a run, or with a row that failed (the plan
  // is a heavy read to keep subscribed through a build).
  const noRun = jobs !== undefined && jobs.length === 0;
  const failed = jobs?.some((job) => job.status === "failed") === true;
  const parallelTypeId =
    !facts.base || jobs === undefined || noRun || failed ? facts.parallelType?._id : undefined;
  const plan = useBaseParallelsPlan(parallelTypeId ?? null);
  const planLoading = parallelTypeId !== undefined && plan === undefined;
  const pickNeeded = plan?.sourcePickable === true && !plan.source;
  const pickOwed = pickNeeded && (noRun || failed);
  const picked = plan?.source;
  // With a pick owed above the ledger, a failed row's Try again is described by the question.
  const questionId = useId();
  const ledgerRows = pickOwed
    ? rows.map((row) =>
        row.state === "failed" && row.action ? { ...row, action: { ...row.action, describedBy: questionId } } : row,
      )
    : rows;

  // Safe to start twice (a leaf that has a job is left alone), so a refresh on this step is harmless.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!arrivedFromAttributes || autoStarted.current || planLoading || pickNeeded) return;
    autoStarted.current = true;
    void buildIt();
  }, [arrivedFromAttributes, buildIt, planLoading, pickNeeded]);

  // One footer at one position in the tree, so focus stays on its button when the jobs arrive
  // and "Build it" becomes "Done".
  // NEO-779 (D5): a finished run on a set that still has cards to link is built again from here.
  const rearm =
    eligibility?.eligible === true &&
    jobs !== undefined &&
    jobs.length > 0 &&
    jobs.every((job) => job.status === "built" || job.status === "skipped");
  const offersBuild = noRun || rearm;
  // A finished run purges the fetch cache, so a re-armed build goes back through Fetch first, which
  // re-asks and links the Base. Once Fetch has run and settled since the run finished (even with
  // nothing to fetch: a Base-only set has no checklist line), it reads "Build it".
  const relink = rearm && !fetchSettled;

  return (
    <div className="space-y-4">
      <h2 ref={stepHeadingRef} tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus:outline-none">
        Build
      </h2>
      {pickOwed && parallelTypeId && plan && (
        <ParallelSourcePick
          parallelTypeId={parallelTypeId}
          options={plan.parallels}
          parkFocusRef={stepHeadingRef}
          questionId={questionId}
        />
      )}
      {/* Before a run the pick stands alone; with failed rows it sits above their ledger. */}
      {pickOwed && noRun ? null : (jobs === undefined || noRun) && starting ? (
        <PlannedLedger facts={facts} />
      ) : jobs === undefined ? (
        <p className="text-sm text-ink-3">Loading…</p>
      ) : noRun ? (
        <p className="text-sm text-ink-2">{NOTHING_BUILDING_TEXT}</p>
      ) : (
        <BuildLedger
          rows={ledgerRows}
          actionRefs={actionRefs}
          headingRef={headingRef}
          tidyAll={{ label: "Tidy Up All", ariaLabel: "Tidy Up All", onPress: openTidyAll }}
          retryAll={{
            label: RETRY_ALL_LABEL,
            ariaLabel: RETRY_ALL_LABEL,
            onPress: () => void retryAll(),
            busy: retryingAll,
            ...(pickOwed ? { disabledReason: PICK_PARALLEL_FIRST_TEXT } : {}),
          }}
        />
      )}

      {/* NEO-1115: mounted while Retry all is offered, so its words are announced when they arrive. */}
      {(failedCount >= 2 || retryAllSaid !== "") && (
        <p role="status" className="sr-only">
          {retryAllSaid}
        </p>
      )}
      {retryAllFailed && failedCount >= 2 && (
        <p role="alert" className="text-sm text-neon-pink-text">
          {RETRY_ALL_FAILED_TEXT}
        </p>
      )}

      {matchRefusal && (
        // Keyed by the refusal's count: a second, identical refusal is a new element and is announced again.
        <p key={matchRefusal.count} role="alert" className="text-sm text-neon-pink-text">
          {`Match Cards for ${matchRefusal.name} wasn't saved. ${matchRefusal.reason}`}
        </p>
      )}

      {matchingJob && (
        <MatchCardsDialog
          job={matchingJob}
          onClose={closeMatch}
          onRefused={(reason) =>
            setMatchRefusal({
              name: matchingJob.name,
              reason,
              count: ++refusalCount.current,
            })
          }
          restoreFocusRef={restoreRef}
        />
      )}

      <BuildTidyHosts
        jobs={jobs}
        walkJob={walkJob}
        walk={walk}
        tidyAll={tidyAll}
        reportAttention={reportAttention}
        reportRunCount={reportRunCount}
        countLeafIds={countLeafIds}
        restoreFocusRef={restoreRef}
      />

      {/* NEO-791: the parallel the others copy from, once picked. Always mounted so it is announced. */}
      {parallelTypeId && (noRun || failed) && plan?.sourcePickable === true && (
        <p role="status" className="text-sm text-ink-2">
          {picked ? copyingFromText(picked.value) : ""}
        </p>
      )}

      {/* NEO-779: a finished run with cards left to link says why Build it is offered again. */}
      {rearm && <p className="text-sm text-ink-2">{CARDS_STILL_NEED_LINKING_TEXT}</p>}

      <StepFooter
        nextLabel={relink ? LINK_REMAINING_LABEL : offersBuild ? "Build it" : "Done"}
        onNext={relink ? onRelink : offersBuild ? () => void buildIt() : () => navigate(setsToBuildReturnPath(urlParams) ?? facts.builderPath)}
        held={relink ? false : offersBuild ? starting || pickOwed : !summary.finished}
        reason={
          offersBuild
            ? pickOwed
              ? PICK_PARALLEL_FIRST_TEXT
              : "Starting…"
            : summary.needYou > 0
              ? `${summary.needYou} still ${summary.needYou === 1 ? "needs" : "need"} you.`
              : "Still building."
        }
      >
        {offersBuild && startError && (
          <p role="alert" className="text-neon-pink-text">
            {startError}
          </p>
        )}
      </StepFooter>
    </div>
  );
}
