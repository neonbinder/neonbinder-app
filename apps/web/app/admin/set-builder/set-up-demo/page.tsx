import { useCallback } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  CheckIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  MinusCircleIcon,
  ArrowPathIcon,
  MoonIcon,
  SunIcon,
} from "@heroicons/react/24/outline";
import WizardChrome from "@/components/SetSelector/WizardChrome";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";
import { useTheme } from "@/src/theme/ThemeProvider";
import AttributesStep from "./AttributesStep";
import BuildStep, { buildHeading } from "./BuildStep";
import ChecklistStep from "./ChecklistStep";
import { ROWS, SET_TITLE } from "./fixture";
import FetchStep from "./FetchStep";
import GroupParallelsStep from "./GroupParallelsStep";
import NeedsYouStep from "./NeedsYouStep";
import ReviewStep from "./ReviewStep";
import { isStepKey, useSetUp, overrideCount, type SetUp, type StepKey } from "./state";
import VariantTypesStep from "./VariantTypesStep";
import { plural } from "./ui";

/**
 * NEO-681 — the Set Up wizard: a clickable vision prototype, hard-coded, no
 * Convex. One page, seven steps, in the URL as `?step=` so Back walks them
 * one at a time and a refresh or a pasted link reopens the same one.
 *
 * It is a view over the set. Each step's mark is derived from the data below
 * it, steps open in any order, and each one says which existing screen it
 * opens. Where that screen reads Convex at render (Group Parallels, the
 * Attributes panel, the tidy walk, the published checklist) a stand-in with
 * the same look takes its place; Reconcile, Map Base Set and Match Cards are
 * the real components.
 */

type StepState = "done" | "todo" | "attention" | "running" | "optional";

interface StepInfo {
  key: StepKey;
  label: string;
  state: StepState;
  summary: string;
}

function fetchInfo(setUp: SetUp): StepInfo {
  const statuses = ROWS.map((r) => setUp.fetch.status[r.id]);
  const failed = statuses.filter((x) => x === "failed").length;
  const busy = statuses.some((x) => x === "waiting" || x === "fetching");
  const fetched = statuses.filter((x) => x === "fetched").length;
  if (!setUp.fetch.started) return { key: "fetch", label: "Fetch from BSC", state: "todo", summary: "Not fetched" };
  if (setUp.fetchedAll) {
    return { key: "fetch", label: "Fetch from BSC", state: "done", summary: `Fetched ${setUp.fetchTime}` };
  }
  if (busy) {
    return { key: "fetch", label: "Fetch from BSC", state: "running", summary: `${fetched} of ${ROWS.length} fetched` };
  }
  return { key: "fetch", label: "Fetch from BSC", state: "attention", summary: `${plural(failed, "fetch", "fetches")} failed` };
}

function stepInfo(setUp: SetUp): StepInfo[] {
  const ungrouped = setUp.blockers.filter((b) => b.step === "group-parallels").length;
  const overrides = ROWS.reduce((n, r) => n + overrideCount(r.id, setUp.attrs), 0);
  const started = setUp.run.started;
  return [
    { key: "checklist", label: "Checklist", state: "done", summary: plural(ROWS.length, "section") },
    fetchInfo(setUp),
    {
      key: "variant-types",
      label: "Variant types",
      state: ROWS.every((r) => r.bsc || r.sl) ? "done" : "todo",
      summary: `${ROWS.length} of ${ROWS.length} mapped`,
    },
    {
      key: "group-parallels",
      label: "Group parallels",
      state: ungrouped === 0 ? "done" : "attention",
      summary: ungrouped === 0 ? "All placed" : `${plural(ungrouped, "parallel")} left to place`,
    },
    {
      key: "attributes",
      label: "Attributes",
      state: setUp.attributesSeen ? "done" : "optional",
      summary: `${overrides} set on a row`,
    },
    {
      key: "review",
      label: "Review and go",
      state: started ? "done" : setUp.blockers.length > 0 ? "attention" : "todo",
      summary: started ? "Started" : setUp.blockers.length > 0 ? plural(setUp.blockers.length, "blocker") : "Ready to go",
    },
    {
      key: "build",
      label: "Build",
      state: !started ? "todo" : setUp.buildFinished ? "done" : "running",
      summary: buildHeading(setUp),
    },
    {
      key: "needs-you",
      label: "Needs you",
      state: !started ? "todo" : setUp.needsYouCount === 0 && setUp.buildFinished ? "done" : "attention",
      summary: !started ? "After Go" : setUp.needsYouCount === 0 ? "Nothing waiting" : `${setUp.needsYouCount} to do`,
    },
  ];
}

const GLYPH: Record<StepState, { Icon: typeof CheckIcon; tone: string; name: string }> = {
  done: { Icon: CheckIcon, tone: "text-neon-green-text", name: "Done" },
  todo: { Icon: ClockIcon, tone: "text-ink-3", name: "Not done" },
  attention: { Icon: ExclamationTriangleIcon, tone: "text-notice-warn-ink", name: "Needs attention" },
  running: { Icon: ArrowPathIcon, tone: "text-neon-blue-text motion-safe:animate-spin", name: "Running" },
  optional: { Icon: MinusCircleIcon, tone: "text-ink-3", name: "Optional" },
};

function ThemeButton() {
  const { mode, setPreference } = useTheme();
  const next = mode === "dark" ? "light" : "dark";
  const Icon = mode === "dark" ? SunIcon : MoonIcon;
  return (
    <button
      type="button"
      onClick={() => setPreference(next)}
      aria-label={`Switch to ${next} theme`}
      className="flex items-center gap-1.5 rounded-md border border-rule-strong px-2.5 py-1 text-sm font-medium text-ink-2 hover:bg-hover-raised focus-outline"
    >
      <Icon aria-hidden="true" className="h-4 w-4" />
      {next === "light" ? "Light" : "Dark"}
    </button>
  );
}

export default function SetUpDemoPage() {
  useDocumentTitle("Set Up wizard · prototype");
  const setUp = useSetUp();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const stepParam = params.get("step");
  const current: StepKey = isStepKey(stepParam) ? stepParam : "checklist";

  const goToStep = useCallback(
    (step: StepKey) => navigate({ search: `?step=${step}` }),
    [navigate],
  );

  const steps = stepInfo(setUp);
  const info = steps.find((s) => s.key === current)!;
  const doneSteps = steps.filter((s) => s.state === "done").length;

  const { markAttributesSeen } = setUp;

  return (
    <div className="min-h-screen bg-surface text-ink">
      <div className="mx-auto max-w-7xl px-4 py-4 sm:px-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-rule-strong bg-raised px-3 py-2">
          <p className="flex items-center gap-2 text-sm text-ink-2">
            <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-neon-blue" />
            UI prototype, fake data
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <ThemeButton />
            <Link
              to="/demo"
              className="rounded-md px-2.5 py-1 text-sm font-medium text-neon-blue-text underline decoration-dotted underline-offset-2 hover:decoration-solid focus-outline"
            >
              Back to the demo
            </Link>
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-rule-strong bg-raised-deep/60 shadow-offset">
          <WizardChrome
            title={`Set up ${SET_TITLE}`}
            subtitle={info.label}
            done={doneSteps}
            planned={steps.length}
          >
            {setUp.run.started && (
              <p className="mt-1 text-sm text-ink-2">
                {buildHeading(setUp)}
                {setUp.needsYouCount > 0 && (
                  <>
                    {". "}
                    <button
                      type="button"
                      onClick={() => goToStep("needs-you")}
                      className="rounded font-medium text-neon-blue-text underline decoration-dotted hover:decoration-solid focus-outline"
                    >
                      {`${setUp.needsYouCount} waiting on you`}
                    </button>
                  </>
                )}
              </p>
            )}
          </WizardChrome>
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-[15rem_minmax(0,1fr)]">
          <nav aria-label="Set up steps">
            <ol className="space-y-1">
              {steps.map((step) => {
                const { Icon, tone, name } = GLYPH[step.state];
                const active = step.key === current;
                return (
                  <li key={step.key}>
                    <Link
                      to={{ search: `?step=${step.key}` }}
                      aria-current={active ? "step" : undefined}
                      className={`flex items-start gap-2.5 rounded-md border px-3 py-2 focus-outline ${
                        active
                          ? "border-neon-green-text bg-wash-green"
                          : "border-transparent hover:bg-hover-raised"
                      }`}
                    >
                      <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${tone}`} />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-ink wrap-anywhere">
                          {step.label}
                          <span className="sr-only">{`, ${name}`}</span>
                        </span>
                        <span className="block text-xs text-ink-3 wrap-anywhere">{step.summary}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ol>
          </nav>

          <main className="min-w-0">
            {current === "checklist" && <ChecklistStep />}
            {current === "fetch" && <FetchStep setUp={setUp} />}
            {current === "variant-types" && (
              <VariantTypesStep
                reconciled={setUp.reconciled}
                onReconciled={setUp.markReconciled}
                fetchTime={setUp.fetchTime}
                fetchedAll={setUp.fetchedAll}
                onGoToStep={goToStep}
              />
            )}
            {current === "group-parallels" && (
              <GroupParallelsStep
                grouping={setUp.grouping}
                onSave={(next) => Object.entries(next).forEach(([id, parent]) => setUp.setGrouping(id, parent))}
              />
            )}
            {current === "attributes" && (
              <AttributesStep
                attrs={setUp.attrs}
                grouping={setUp.grouping}
                setAttr={setUp.setAttr}
                onSeen={markAttributesSeen}
              />
            )}
            {current === "review" && (
              <ReviewStep
                setUp={setUp}
                onGoToStep={goToStep}
                onGo={() => {
                  setUp.go();
                  goToStep("build");
                }}
              />
            )}
            {current === "build" && <BuildStep setUp={setUp} onGoToStep={goToStep} />}
            {current === "needs-you" && <NeedsYouStep setUp={setUp} onGoToStep={goToStep} />}
          </main>
        </div>
      </div>
    </div>
  );
}

