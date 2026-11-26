import { useMemo, useState, useSyncExternalStore } from "react";
import { Link, useSearchParams } from "react-router";
import { ConvexProvider } from "convex/react";
import DemoThemeToggle from "@/app/collection/final/DemoThemeToggle";
import SetUpShell, { useSetUpSteps } from "@/components/SetUp/SetUpShell";
import { setUpDocumentTitle } from "@/components/SetUp/steps";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";
import AttributesStep from "./AttributesStep";
import BaseStep from "./BaseStep";
import BuildStep from "./BuildStep";
import ChecklistStep from "./ChecklistStep";
import FetchStep from "./FetchStep";
import GroupStep from "./GroupStep";
import ReconcileStep from "./ReconcileStep";
import VariantsStep from "./VariantsStep";
import { asConvexClient, createDemo } from "./create-demo";
import { optionId } from "./demo-store";
import { ROW_BY_ID, SET_NAME } from "./fixture";
import { skippedSteps, useSetUp, type LiveReads } from "./state";
import type { StepProps } from "./step-types";

/**
 * NEO-681 — the Set Up wizard (v2): a clickable vision prototype of building
 * a set in one sitting, on hard-coded data, with no backend.
 *
 * One card, nine steps, in the URL as `?step=` so Back walks them and a
 * refresh or a pasted link reopens the same one. Every step draws the same
 * footer in the same place (Back left, Next right, Enter presses Next), and
 * four of them are the real dialogs the Set Builder opens (Map Base, Reconcile
 * inserts and parallels, Group Parallels) shown inline. The Convex-bound real
 * components (checklist panel, Group Parallels, the Attributes panel, Tidy Up)
 * run against a fake Convex client under their own provider. The shell (rail,
 * chrome, footer slot, step in the URL) is the real wizard's own
 * (components/SetUp/SetUpShell).
 */

export default function SetUpDemoPage() {
  const [params] = useSearchParams();
  useDocumentTitle(setUpDocumentTitle(params.get("step"), "Set up a set · demo"));
  const [demo] = useState(createDemo);
  return (
    <ConvexProvider client={asConvexClient(demo.client)}>
      <Wizard demo={demo} />
    </ConvexProvider>
  );
}

function Wizard({ demo }: { demo: ReturnType<typeof createDemo> }) {
  const { store } = demo;
  const storeVersion = useSyncExternalStore(store.subscribe, store.getVersion);
  const reads = useMemo<LiveReads>(
    () => ({
      tidyCount: (rowId) => store.tidyCountFor(optionId(rowId)),
      parentOf: (rowId) => {
        const o = store.get(optionId(rowId));
        if (o?.level === "parallel" && o.parentId) return o.parentId.replace(/^so_/, "");
        return ROW_BY_ID.get(rowId)?.parentId ?? null;
      },
    }),
    [store],
  );
  const setUp = useSetUp(storeVersion, reads);
  const skipped = useMemo(() => skippedSteps(), []);
  const { markDone } = setUp;
  const { current, index, go, searchFor } = useSetUpSteps({ skipped, onNext: markDone });

  const stepProps: StepProps = { setUp, go };

  // The demo is a page of its own (its own theme switch, outside the demo's tab shell), so it
  // brings the page frame the real wizard gets from the app.
  return (
    <div className="min-h-dvh bg-surface text-ink">
      <main className="mx-auto max-w-7xl px-3 py-3 sm:px-6">
        <SetUpShell
          title={`Set up ${SET_NAME}`}
          current={current}
          index={index}
          go={go}
          searchFor={searchFor}
          done={setUp.done}
          skipped={skipped}
          headingLevel={1}
          topBar={
            <>
              <p className="flex items-center gap-2 text-sm text-ink-2">
                <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-neon-blue" />
                Demo with sample data
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <DemoThemeToggle className="w-80 max-w-full" />
                <Link
                  to="/demo"
                  className="rounded-md px-2.5 py-1 text-sm font-medium text-neon-blue-text underline decoration-dotted underline-offset-2 hover:decoration-solid focus-outline"
                >
                  Back to the demo
                </Link>
              </div>
            </>
          }
        >
          {current === "checklist" && <ChecklistStep {...stepProps} />}
          {current === "fetch" && <FetchStep {...stepProps} />}
          {current === "base" && <BaseStep {...stepProps} />}
          {current === "inserts" && <ReconcileStep {...stepProps} which="inserts" />}
          {current === "parallels" && <ReconcileStep {...stepProps} which="parallels" />}
          {current === "variants" && <VariantsStep {...stepProps} store={store} />}
          {current === "group" && <GroupStep {...stepProps} />}
          {current === "attributes" && <AttributesStep {...stepProps} />}
          {current === "build" && <BuildStep {...stepProps} store={store} />}
        </SetUpShell>
      </main>
    </div>
  );
}
