import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useConvex, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import SetUpShell, { useSetUpSteps } from "@/components/SetUp/SetUpShell";
import SetUpCredentialsGate from "@/components/SetUp/SetUpCredentialsGate";
import { useFetchStatus, useSetUpEligibility, useSetUpJobStatuses } from "@/components/SetUp/setUpApi";
import { usePassedSteps } from "@/components/SetUp/usePassedSteps";
import { useSetUpFetchDriver } from "@/components/SetUp/useSetUpFetchDriver";
import { LINKING_CHECKLIST_SKIP, setUpDocumentTitle, type SkippedSteps, type StepKey } from "@/components/SetUp/steps";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";
import AttributesStep from "./AttributesStep";
import BaseStep from "./BaseStep";
import BuildStep from "./BuildStep";
import ChecklistStep from "./ChecklistStep";
import FetchStep from "./FetchStep";
import GroupStep from "./GroupStep";
import ReconcileStep from "./ReconcileStep";
import { useSetUpFacts } from "./set-up-facts";
import type { SetUpStepProps } from "./step-types";

/**
 * /admin/set-builder/set-up?set=<setId>&step=<key> — the Set Up wizard.
 *
 * NEO-681: a brand-new set, from its checklist to its built cards, in one
 * sitting. NEO-779: a set that already has cards a marketplace has not linked runs the same
 * steps, but reads the set's own cards where it would read the uploaded checklist, so its
 * Checklist step is skipped. Eight steps, each the production component the Set Builder already
 * uses, shown inline under one footer (Back left, Next right, Enter presses
 * Next). The step is in the URL, so Back walks the steps one at a time and a
 * refresh or a pasted link reopens the same one; a set the admin has not
 * picked yet sends them back to the Set Builder. The wizard stores no answers:
 * every mark on the rail is read live from the set's own rows, or is where the
 * admin has been in this tab.
 *
 * A sub-page of the Set Builder, inside the Admin section like its other
 * pages: the app's header and nav, the Admin tabs with Set Builder lit, the
 * wizard as the page's content. The credentials gate is the Set Builder's own.
 */

const KEEP: readonly string[] = ["set"];

/** The server's own sentence for a set that has cards and nothing left to link (`setUp.go`'s refusal). */
const NOT_NEW_TEXT = "Nothing to set up here: this set's cards are already linked wherever they can be.";

export default function SetUpPage() {
  const [params] = useSearchParams();
  // The step is in the title once a set is open; before that (no set, the credentials gate) it is the page's name.
  useDocumentTitle(params.get("set") ? setUpDocumentTitle(params.get("step")) : "Set up a set");
  return (
    <SetUpCredentialsGate>
      <SetUpRoute />
    </SetUpCredentialsGate>
  );
}

function SetUpRoute() {
  const [params] = useSearchParams();
  const set = params.get("set");
  if (!set) {
    return (
      <Notice>
        Pick a set in the Set Builder, then press Set up this set.
      </Notice>
    );
  }
  return <Wizard key={set} setId={set as Id<"selectorOptions">} />;
}

type ReconcilePending = { inserts: number; parallels: number };

/** What the rail's marks are read from, besides the pending count. */
interface MarksInputs {
  passed: ReadonlySet<StepKey>;
  checklist: unknown;
  fetchStatus: { lines: { kind: string; status: string }[] } | undefined;
  baseMapped: boolean;
  insertRows: readonly unknown[] | undefined;
  parallelRows: readonly unknown[] | undefined;
  jobs: readonly { status: string }[] | undefined;
  /** The set still has cards a marketplace could link (`setUp.eligibility`): a finished run is not done. */
  eligible: boolean;
}

function deriveMarks(inputs: MarksInputs, pending: ReconcilePending | undefined): Set<StepKey> {
  const { passed, checklist, fetchStatus, baseMapped, insertRows, parallelRows, jobs, eligible } = inputs;
  const marks = new Set<StepKey>(passed);
  if (checklist) marks.add("checklist");
  const lines = (fetchStatus?.lines ?? []).filter((line) => line.kind === "checklist");
  if (lines.length > 0 && lines.every((line) => line.status === "ok" || line.status === "failed")) marks.add("fetch");
  if (baseMapped) marks.add("base");
  // The two Reconcile steps (Jason, 2026-12-03: checked only at 0 pending): rows, or the admin has
  // been past, AND nothing pending. Where the admin has been never overrides a pending section.
  marks.delete("inserts");
  marks.delete("parallels");
  if ((passed.has("inserts") || (insertRows && insertRows.length > 0)) && pending?.inserts === 0) marks.add("inserts");
  if ((passed.has("parallels") || (parallelRows && parallelRows.length > 0)) && pending?.parallels === 0) marks.add("parallels");
  // NEO-779 (D5): while the set is still eligible and nothing is open, Build is not done (Build it again), or
  // NEO-724's Next would skip past it.
  if (!eligible && jobs && jobs.length > 0 && jobs.every((job) => job.status === "built" || job.status === "skipped")) {
    marks.add("build");
  }
  return marks;
}

function Notice({ children }: { children: string }) {
  return (
    <div className="max-w-xl space-y-4 text-sm text-ink-2">
      <p>{children}</p>
      <Link
        to="/admin/set-builder"
        className="-ml-2.5 inline-block rounded-md px-2.5 py-1 font-medium text-neon-blue-text underline decoration-dotted underline-offset-2 hover:decoration-solid focus-outline"
      >
        Back to the Set Builder
      </Link>
    </div>
  );
}

function Wizard({ setId }: { setId: Id<"selectorOptions"> }) {
  const navigate = useNavigate();
  const facts = useSetUpFacts(setId);
  const checklist = useQuery(api.publishedChecklists.getForSet, { setId });
  const fetchStatus = useFetchStatus(setId);
  const jobs = useSetUpJobStatuses(setId);
  const eligibility = useSetUpEligibility(setId);
  // NEO-691: the marketplace fetch starts when the wizard opens on a set that may be set up (the
  // same test the steps are drawn under below), and goes on while the admin moves between steps.
  const mayFetch =
    facts.ready &&
    facts.set !== null &&
    facts.set !== undefined &&
    eligibility !== undefined &&
    (eligibility.eligible || eligibility.hasRun);
  const fetchDriver = useSetUpFetchDriver({ setId, status: fetchStatus, enabled: mayFetch });
  // NEO-779: a finished run purges the fetch cache, so Build reads "Build it" only once a marketplace
  // lists ask that started after the run finished has answered (an empty one, "Nothing to fetch",
  // included). The on-open ask counts when this mount found the run already finished; a run seen to
  // finish while the wizard stays open needs a newer ask (`finishedAfterAsk` is the ask count at that
  // moment). A run under way going back to finished sets it again, so the next finish asks again.
  const runUnderWay = jobs?.some((job) => job.status !== "built" && job.status !== "skipped") === true;
  const [wasUnderWay, setWasUnderWay] = useState(false);
  const [finishedAfterAsk, setFinishedAfterAsk] = useState(-1);
  if (runUnderWay !== wasUnderWay) {
    setWasUnderWay(runUnderWay);
    if (!runUnderWay) setFinishedAfterAsk(fetchDriver.asks);
  }
  const fetchSettled =
    fetchDriver.settledAsk > finishedAfterAsk &&
    fetchDriver.listsState === "done" &&
    !fetchDriver.retryingAll &&
    !(fetchStatus?.lines ?? []).some(
      (line) => line.kind === "checklist" && (line.status === "waiting" || line.status === "fetching"),
    );
  const insertRows = useQuery(
    api.selectorOptions.getSelectorOptions,
    facts.insertType ? { level: "insert", parentId: facts.insertType._id } : "skip",
  );
  const parallelRows = useQuery(
    api.selectorOptions.getSelectorOptions,
    facts.parallelType ? { level: "insert", parentId: facts.parallelType._id } : "skip",
  );

  // NEO-724 (Jason, 2026-12-03): Reconcile counts as checked only with nothing pending. The checklist
  // sections the step's Pending list would hold, from the set's own rows. A heavy read (the set's types,
  // sections and links), so it is read on demand, never subscribed (NEO-392): when the wizard opens, on
  // every step change, when a Reconcile step's rows change length, and right before Next picks its target.
  // Undefined (loading, or the read failed) counts as not checked.
  const convex = useConvex();
  const [pending, setPending] = useState<ReconcilePending | undefined>(undefined);
  const pendingRun = useRef(0);
  const readPending = useCallback(async (): Promise<ReconcilePending | undefined> => {
    const run = ++pendingRun.current;
    let result: ReconcilePending | undefined;
    try {
      result = await convex.query(api.setReconciliation.reconcilePending, { setId });
    } catch {
      result = undefined;
    }
    // A later read owns the state; this one only hands its own answer to the caller.
    if (run === pendingRun.current) setPending(result);
    return result;
  }, [convex, setId]);

  const hasBase = !!facts.base;
  const hasInsertType = !!facts.insertType;
  const hasParallelType = !!facts.parallelType;
  const linking = eligibility?.linking === true;
  const eligible = eligibility?.eligible === true;
  const skipped = useMemo<SkippedSteps>(
    () => ({
      ...(linking ? { checklist: LINKING_CHECKLIST_SKIP } : {}),
      // NEO-791: a set whose variant types have no Base is set up from the types it has.
      ...(hasBase ? {} : { base: "Not in this set" }),
      ...(hasInsertType ? {} : { inserts: "Not in this set", group: "Not in this set" }),
      ...(hasParallelType ? {} : { parallels: "Not in this set" }),
    }),
    [linking, hasBase, hasInsertType, hasParallelType],
  );

  const { passed, markPassed } = usePassedSteps(setId);

  // Marks read live from the set's own rows, on top of where the admin has been.
  const marksInputs = useMemo<MarksInputs>(
    () => ({ passed, checklist, fetchStatus, baseMapped: facts.baseMapped, insertRows, parallelRows, jobs, eligible }),
    [passed, checklist, fetchStatus, facts.baseMapped, insertRows, parallelRows, jobs, eligible],
  );
  const done = useMemo(() => deriveMarks(marksInputs, pending), [marksInputs, pending]);

  // Next reads the marks with a count taken after the step it leaves finished its own save.
  const marksNow = useRef(marksInputs);
  useEffect(() => {
    marksNow.current = marksInputs;
  }, [marksInputs]);
  const refreshDone = useCallback(async () => deriveMarks(marksNow.current, await readPending()), [readPending]);

  // NEO-724: Next goes past the steps the rail shows checked, so the hook reads the same marks.
  const { current, index, go, searchFor, nextBusy } = useSetUpSteps({ skipped, done, onNext: markPassed, refreshDone, keep: KEEP });

  const insertCount = insertRows?.length;
  const parallelCount = parallelRows?.length;
  useEffect(() => {
    void readPending();
  }, [readPending, current, insertCount, parallelCount]);

  if (!facts.ready || eligibility === undefined) {
    return <div className="p-6 text-center text-sm text-ink-3">Loading…</div>;
  }
  if (facts.set === null || facts.set === undefined) {
    return <Notice>That set wasn't found.</Notice>;
  }
  // A set with cards and nothing left to link is the Set Builder's. A run under way keeps working.
  if (!eligibility.eligible && !eligibility.hasRun) {
    return <Notice>{NOT_NEW_TEXT}</Notice>;
  }

  const stepProps: SetUpStepProps = { setId, facts, go };
  // NEO-779: a finished run's cache is gone, so "Link remaining cards" asks the marketplaces again
  // and walks back through Fetch (a push, so Back returns to Build).
  const relink = () => {
    fetchDriver.askAgain();
    navigate({ search: searchFor("fetch") }, { state: { from: "build" } });
  };

  return (
    <SetUpShell
      title={facts.title}
      current={current}
      index={index}
      go={go}
      searchFor={searchFor}
      done={done}
      skipped={skipped}
      nextBusy={nextBusy}
      topBar={
        <Link
          to={facts.builderPath}
          className="-ml-2.5 rounded-md px-2.5 py-1 text-sm font-medium text-neon-blue-text underline decoration-dotted underline-offset-2 hover:decoration-solid focus-outline"
        >
          Back to the Set Builder
        </Link>
      }
    >
      {current === "checklist" && <ChecklistStep {...stepProps} linking={linking} />}
      {current === "fetch" && <FetchStep {...stepProps} driver={fetchDriver} />}
      {current === "base" && <BaseStep {...stepProps} driver={fetchDriver} />}
      {current === "inserts" && <ReconcileStep {...stepProps} which="inserts" />}
      {current === "parallels" && <ReconcileStep {...stepProps} which="parallels" />}
      {current === "group" && <GroupStep {...stepProps} />}
      {current === "attributes" && <AttributesStep {...stepProps} />}
      {current === "build" && <BuildStep {...stepProps} onRelink={relink} fetchSettled={fetchSettled} />}
    </SetUpShell>
  );
}
