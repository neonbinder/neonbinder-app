import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { ConvexProvider } from "convex/react";
import {
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  MinusCircleIcon,
} from "@heroicons/react/24/outline";
import WizardChrome from "@/components/SetSelector/WizardChrome";
import { useWizardEnter } from "@/components/SetSelector/WizardFooter";
import DemoThemeToggle from "@/app/collection/final/DemoThemeToggle";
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
import { FooterHostProvider } from "./footer-host";
import { optionId } from "./demo-store";
import { ROW_BY_ID, SET_NAME } from "./fixture";
import {
  STEPS,
  STEP_KEYS,
  isStepKey,
  skippedSteps,
  stepAfter,
  stepBefore,
  stepLabel,
  useSetUp,
  type LiveReads,
  type StepKey,
} from "./state";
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
 * run against a fake Convex client under their own provider.
 */

const EMBEDDED: ReadonlySet<StepKey> = new Set(["base", "inserts", "parallels", "group"]);

export default function SetUpDemoPage() {
  useDocumentTitle("Set up a set · demo");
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

  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const stepParam = params.get("step");
  const current: StepKey = isStepKey(stepParam) ? stepParam : "checklist";

  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const enter = useRef<(() => void) | null>(null);
  const setEnter = useCallback((press: (() => void) | null) => {
    enter.current = press;
  }, []);
  useWizardEnter(() => enter.current?.());

  const toStep = useCallback(
    (step: StepKey, from?: StepKey) => navigate({ search: `?step=${step}` }, from ? { state: { from } } : undefined),
    [navigate],
  );
  const { markDone } = setUp;
  const go = useMemo<StepProps["go"]>(
    () => ({
      next: () => {
        markDone(current);
        const next = stepAfter(current);
        if (next) toStep(next, current);
      },
      back: () => {
        const before = stepBefore(current);
        if (!before) return;
        const from = (location.state as { from?: StepKey } | null)?.from;
        if (from === before) navigate(-1);
        else navigate({ search: `?step=${before}` }, { replace: true });
      },
      to: (step) => toStep(step),
    }),
    [current, markDone, toStep, navigate, location.state],
  );

  const skipped = skippedSteps();
  const doneCount = STEP_KEYS.filter((k) => setUp.done.has(k) || skipped[k]).length;
  const index = STEP_KEYS.indexOf(current);

  // The step's heading takes focus when it opens.
  const bodyRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const heading = bodyRef.current?.querySelector<HTMLElement>("h1, h2, h3");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.classList.add("focus-outline");
    heading.focus({ preventScroll: true });
  }, [current]);

  // The phone's step list is open for the step it was opened on, so moving on closes it.
  const [railOpenFor, setRailOpenFor] = useState<StepKey | null>(null);
  const railOpen = railOpenFor === current;

  const stepProps: StepProps = { setUp, go };
  const embedded = EMBEDDED.has(current);

  return (
    <FooterHostProvider value={{ slot, goBack: go.back, setEnter }}>
      <div className="min-h-dvh bg-surface text-ink md:h-dvh">
        <div className="mx-auto flex max-w-7xl flex-col px-3 py-3 sm:px-6 md:h-full">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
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
          </div>

          <div className="flex flex-col overflow-hidden rounded-lg border border-rule-strong bg-raised-deep/60 shadow-offset md:min-h-0 md:flex-1">
            <WizardChrome
              title={`Set up ${SET_NAME}`}
              subtitle={`Step ${index + 1} of ${STEPS.length}`}
              done={doneCount}
              planned={STEPS.length}
            />

            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              {/* Phone: one line, a disclosure for the rest. */}
              <div className="border-b border-rule md:hidden">
                <button
                  type="button"
                  aria-expanded={railOpen}
                  aria-controls="set-up-steps"
                  onClick={() => setRailOpenFor(railOpen ? null : current)}
                  className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-sm font-medium text-ink focus-outline max-sm:min-h-11"
                >
                  <span>{`${stepLabel(current)} · ${index + 1} of ${STEPS.length}`}</span>
                  <ChevronDownIcon aria-hidden="true" className={`h-4 w-4 shrink-0 ${railOpen ? "rotate-180" : ""}`} />
                </button>
              </div>
              <nav
                id="set-up-steps"
                aria-label="Set up steps"
                className={`${railOpen ? "block" : "hidden"} max-h-72 overflow-y-auto border-b border-rule p-2 md:block md:max-h-none md:w-60 md:shrink-0 md:border-b-0 md:border-r`}
              >
                <ol className="space-y-0.5">
                  {STEPS.map((step) => {
                    const skip = skipped[step.key];
                    const isDone = setUp.done.has(step.key);
                    const active = step.key === current;
                    const Icon = skip ? MinusCircleIcon : isDone ? CheckIcon : ClockIcon;
                    const tone = skip ? "text-ink-3" : isDone ? "text-neon-green-text" : "text-ink-3";
                    return (
                      <li key={step.key}>
                        <Link
                          to={{ search: `?step=${step.key}` }}
                          aria-current={active ? "step" : undefined}
                          className={`flex items-start gap-2.5 rounded-md border px-3 py-2 focus-outline max-sm:min-h-11 ${
                            active ? "border-neon-green-text bg-wash-green" : "border-transparent hover:bg-hover-raised"
                          }`}
                        >
                          <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${tone}`} />
                          <span className="min-w-0">
                            <span className="block text-sm font-medium text-ink wrap-anywhere">
                              {step.label}
                              <span className="sr-only">{skip ? ", skipped" : isDone ? ", done" : ", not done"}</span>
                            </span>
                            {skip && <span className="block text-xs text-ink-3">{skip}</span>}
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ol>
              </nav>

              <main
                ref={bodyRef}
                className={`min-h-0 min-w-0 flex-1 p-4 md:overflow-y-auto ${embedded ? "md:overflow-hidden" : ""}`}
              >
                {current === "checklist" && <ChecklistStep {...stepProps} />}
                {current === "fetch" && <FetchStep {...stepProps} />}
                {current === "base" && <BaseStep {...stepProps} />}
                {current === "inserts" && <ReconcileStep {...stepProps} which="inserts" />}
                {current === "parallels" && <ReconcileStep {...stepProps} which="parallels" />}
                {current === "variants" && <VariantsStep {...stepProps} store={store} />}
                {current === "group" && <GroupStep {...stepProps} />}
                {current === "attributes" && <AttributesStep {...stepProps} store={store} />}
                {current === "build" && <BuildStep {...stepProps} store={store} />}
              </main>
            </div>

            <div ref={setSlot} />
          </div>
        </div>
      </div>
    </FooterHostProvider>
  );
}
