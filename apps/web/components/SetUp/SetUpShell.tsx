import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router";
import { CheckIcon, ChevronDownIcon, ClockIcon, MinusCircleIcon } from "@heroicons/react/24/outline";
import WizardChrome from "@/components/SetSelector/WizardChrome";
import { useWizardEnter } from "@/components/SetSelector/WizardFooter";
import { useFillViewport } from "@/src/hooks/useFillViewport";
import { PICKS_BAR_HEIGHT_VAR, WIZARD_FOOTER_HEIGHT_VAR, usePublishedHeight } from "@/src/hooks/usePublishedHeight";
import { FooterHostProvider } from "./footer-host";
import {
  STEPS,
  STEP_KEYS,
  isStepKey,
  nextAnnouncement,
  nextStepKey,
  previousStepKey,
  stepLabel,
  type SkippedSteps,
  type StepGo,
  type StepNavState,
  type StepKey,
} from "./steps";

/**
 * NEO-681 — the wizard's shell: the card, the progress chrome, the step rail
 * (a disclosure on a phone), the step in the URL, the heading that takes focus
 * when a step opens, and the one footer slot every step draws into.
 *
 * It is page content, nothing more: the real wizard sits inside the app's
 * shell (header, nav, the Catalog section's tabs), and the demo wraps it in its
 * own page. The card is always at least as tall as the screen leaves room for
 * (NEO-724), so a short step and a long one put the footer, and its Next, in
 * the same place; a long step grows the card and the page scrolls. The footer
 * is the card's own bottom edge, sticky to the bottom of the viewport while
 * the card is taller than the screen.
 *
 * Shared by the real wizard and its demo, which differ only in the link line
 * above the card, the title, which steps are done or skipped, and what each
 * step renders.
 */

const NO_KEEP: readonly string[] = [];
const NO_DONE: ReadonlySet<StepKey> = new Set();

/** How long a step may take to mount its heading before the shell stops waiting. */
const HEADING_WAIT_MS = 1000;

/**
 * NEO-724 — how long a Next waits on `refreshDone` before the footer's Next says it is busy
 * (WCAG 4.1.3). A read that answers sooner shows nothing, so an ordinary press never flickers.
 */
export const NEXT_BUSY_AFTER_MS = 300;

export interface SetUpSteps {
  current: StepKey;
  index: number;
  go: StepGo;
  searchFor: (step: StepKey) => string;
  /**
   * NEO-724 — true while a Next has waited on `refreshDone` for more than `NEXT_BUSY_AFTER_MS`, on the
   * step it was pressed on. Pass it to `SetUpShell`, which marks the footer's Next `aria-busy`.
   */
  nextBusy: boolean;
}

/**
 * The step the URL names (`?step=`), and how to move between steps.
 *
 * Next pushes a history entry; Back pops the one Next pushed, and replaces
 * when the admin arrived some other way (a rail link, a pasted link), so Back
 * never walks in a circle. `keep` names the search params that survive a step
 * change (the real wizard's `set`); anything else (a Tidy Up walk's `row`) is
 * dropped.
 */
export function useSetUpSteps({
  skipped,
  done,
  onNext,
  refreshDone,
  keep = NO_KEEP,
}: {
  skipped: SkippedSteps;
  /**
   * NEO-724 — the rail's green marks. Next goes past a checked step, to the
   * first one that still needs the admin (or to Build when none does). Left
   * out (the demo), Next goes to the following step as before.
   */
  done?: ReadonlySet<StepKey>;
  /** Runs when Next leaves a step (the demo and the real wizard mark it done). */
  onNext?: (leaving: StepKey) => void;
  /**
   * NEO-724 — reads the marks fresh, right before Next picks its target (the real wizard counts the
   * Reconcile steps' pending sections on demand, so the count must be one taken after the step being
   * left finished its own save). Left out, Next reads `done` as the last render had it and goes at
   * once. While one is under way a second Next is ignored.
   */
  refreshDone?: () => Promise<ReadonlySet<StepKey>>;
  keep?: readonly string[];
}): SetUpSteps {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const stepParam = params.get("step");
  const current: StepKey = isStepKey(stepParam) ? stepParam : "checklist";

  const searchFor = useCallback(
    (step: StepKey) => {
      const next = new URLSearchParams();
      for (const name of keep) {
        const value = params.get(name);
        if (value !== null) next.set(name, value);
      }
      next.set("step", step);
      return `?${next.toString()}`;
    },
    [params, keep],
  );

  // Read when Next is pressed, not when the step rendered: a step's own save (Map Base's confirm) can
  // finish seconds after its render, and the marks it moves must be the ones Next reads.
  const doneNow = useRef(done);
  useEffect(() => {
    doneNow.current = done;
  }, [done]);
  const refreshNow = useRef(refreshDone);
  useEffect(() => {
    refreshNow.current = refreshDone;
  }, [refreshDone]);
  // NEO-724 — which stretch of navigation a Next was pressed in. Back, a rail link, the browser's own
  // Back or Forward (a new location) and `to` each end it, so a Next still waiting on `refreshDone`
  // when one of them happens drops its move instead of navigating forward from a step the admin left.
  const navEpoch = useRef(0);
  useEffect(() => {
    navEpoch.current += 1;
  }, [location.key]);
  // The epoch a Next is waiting in, so a press made after the admin moved on is not swallowed by the
  // stale one's wait.
  const refreshingIn = useRef<number | null>(null);

  // NEO-724 (WCAG 4.1.3) — a Next waiting on `refreshDone` says so once it has waited a moment. The state
  // holds the location the wait began at, and the flag is true only while the URL is still there: a
  // navigation (the move itself, Back, a rail link, the browser's own) ends it with no effect to run.
  const locationKey = useRef(location.key);
  useEffect(() => {
    locationKey.current = location.key;
  }, [location.key]);
  const [busyAt, setBusyAt] = useState<string | null>(null);
  const busyTimer = useRef<number | undefined>(undefined);
  const stopBusyTimer = useCallback(() => {
    if (busyTimer.current === undefined) return;
    window.clearTimeout(busyTimer.current);
    busyTimer.current = undefined;
  }, []);
  useEffect(() => stopBusyTimer, [stopBusyTimer]);
  const nextBusy = busyAt !== null && busyAt === location.key;

  const go = useMemo<StepGo>(
    () => ({
      // `opts` is read for `linkedBase` only: Next is also handed to onClick, which passes an event.
      next: (opts) => {
        const move = (marks: ReadonlySet<StepKey> | undefined) => {
          const next = nextStepKey(current, skipped, marks);
          if (!next) return;
          const announce = nextAnnouncement(current, next, marks ?? NO_DONE, opts?.linkedBase === true) ?? undefined;
          const state: StepNavState = { from: current, advance: true, ...(announce ? { announce } : {}) };
          navigate({ search: searchFor(next) }, { state });
        };
        const refresh = refreshNow.current;
        if (!refresh) {
          onNext?.(current);
          move(doneNow.current);
          return;
        }
        const epoch = navEpoch.current;
        if (refreshingIn.current === epoch) return;
        refreshingIn.current = epoch;
        const pressedAt = locationKey.current;
        stopBusyTimer();
        busyTimer.current = window.setTimeout(() => {
          busyTimer.current = undefined;
          setBusyAt(pressedAt);
        }, NEXT_BUSY_AFTER_MS);
        onNext?.(current);
        void refresh()
          .then((marks) => {
            if (navEpoch.current !== epoch) return;
            move(marks);
          })
          .finally(() => {
            if (refreshingIn.current !== epoch) return;
            refreshingIn.current = null;
            stopBusyTimer();
            setBusyAt(null);
          });
      },
      back: () => {
        const before = previousStepKey(current, skipped);
        if (!before) return;
        navEpoch.current += 1;
        const from = (location.state as StepNavState | null)?.from;
        if (from === before) navigate(-1);
        else navigate({ search: searchFor(before) }, { replace: true });
      },
      to: (step) => {
        navEpoch.current += 1;
        navigate({ search: searchFor(step) });
      },
    }),
    [current, skipped, onNext, navigate, searchFor, location.state, stopBusyTimer],
  );

  return { current, index: STEP_KEYS.indexOf(current), go, searchFor, nextBusy };
}

export interface SetUpShellProps {
  /** "Set up 2026 Bowman Chrome". */
  title: string;
  current: StepKey;
  index: number;
  go: StepGo;
  /** The search string a rail link opens for a step (`useSetUpSteps().searchFor`). */
  searchFor: (step: StepKey) => string;
  done: ReadonlySet<StepKey>;
  skipped: SkippedSteps;
  /** NEO-724 — `useSetUpSteps().nextBusy`: Next is waiting on a slow read, so the footer's Next says so. */
  nextBusy?: boolean;
  /** The line above the card: a note on the left, links on the right. Left out, there is none. */
  topBar?: ReactNode;
  /** The title's heading level: 2 inside the app (the Catalog section owns the h1), 1 on a page of its own. */
  headingLevel?: 1 | 2;
  /** The current step. */
  children: ReactNode;
}

export default function SetUpShell({
  title,
  current,
  index,
  go,
  searchFor,
  done,
  skipped,
  nextBusy = false,
  topBar,
  headingLevel = 2,
  children,
}: SetUpShellProps) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [card, setCard] = useState<HTMLElement | null>(null);
  const titleId = useId();
  const enter = useRef<(() => void) | null>(null);
  const setEnter = useCallback((press: (() => void) | null) => {
    enter.current = press;
  }, []);
  useWizardEnter(() => enter.current?.());

  // NEO-724 — one polite status that outlives the step change. A Next that passed over checked steps, or
  // after which Map Base saved itself, leaves its sentence in the entry it pushes; only that push is
  // announced, so Back, Forward and a refresh say nothing, and the step's own replace keeps what was said.
  const location = useLocation();
  const navigationType = useNavigationType();
  const [announceKey, setAnnounceKey] = useState(location.key);
  const [announcement, setAnnouncement] = useState("");
  if (announceKey !== location.key) {
    setAnnounceKey(location.key);
    if (navigationType === "PUSH") setAnnouncement((location.state as StepNavState | null)?.announce ?? "");
    else if (navigationType === "POP") setAnnouncement("");
  }

  const doneCount = STEP_KEYS.filter((k) => done.has(k) || skipped[k]).length;

  // The step's heading takes focus when it opens (a screen reader announces the
  // step) and draws no ring: it is not a control, so nothing asks for one. A step
  // that hosts a dialog mounts its own heading a moment later (after a query answers), so until
  // one appears the focus is parked on the step's body (never the page body)
  // and a MutationObserver takes the first heading that arrives, then lets go.
  // It stops early when focus has moved to a control inside the body (the
  // admin got there first), and gives up after a second.
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const main = bodyRef.current;
    if (!main) return;
    const takeHeading = (): boolean => {
      const heading = main.querySelector<HTMLElement>("h1, h2, h3");
      if (!heading) return false;
      heading.tabIndex = -1;
      heading.classList.add("focus:outline-none");
      heading.focus({ preventScroll: true });
      main.removeAttribute("tabindex");
      return true;
    };
    if (takeHeading()) return;
    main.tabIndex = -1;
    main.focus({ preventScroll: true });
    const observer = new MutationObserver(() => {
      const now = document.activeElement;
      if (now && now !== main && main.contains(now)) {
        main.removeAttribute("tabindex");
        observer.disconnect();
        return;
      }
      if (takeHeading()) observer.disconnect();
    });
    observer.observe(main, { childList: true, subtree: true });
    const giveUp = window.setTimeout(() => observer.disconnect(), HEADING_WAIT_MS);
    return () => {
      observer.disconnect();
      window.clearTimeout(giveUp);
    };
  }, [current]);

  // The footer sticks to the bottom of the screen and grows when its note wraps on a phone: publish
  // its real height, for whatever sticks just above it (Reconcile's picks bar reads `--wizard-footer-h`).
  usePublishedHeight(slot, WIZARD_FOOTER_HEIGHT_VAR);

  // NEO-724 — the card reaches the bottom of the screen on every step, so the footer (Back / Next)
  // does not move between a short step and a long one.
  useFillViewport(card);

  // Keep a focused control clear of what sticks to the bottom (SC 2.4.11): the footer, and while
  // Reconcile's picks bar sticks to the screen beside it (below md; it publishes its height then,
  // and it is 0 otherwise) the bar too. 5rem + 1rem is the footer's usual height before it is measured.
  useEffect(() => {
    const root = document.documentElement;
    const before = root.style.scrollPaddingBottom;
    root.style.scrollPaddingBottom = `calc(var(${WIZARD_FOOTER_HEIGHT_VAR}, 5rem) + 1rem + var(${PICKS_BAR_HEIGHT_VAR}, 0px))`;
    return () => {
      root.style.scrollPaddingBottom = before;
    };
  }, []);

  // The phone's step list is open for the step it was opened on, so moving on closes it.
  const [railOpenFor, setRailOpenFor] = useState<StepKey | null>(null);
  const railOpen = railOpenFor === current;

  // NEO-779: a step with nothing before it (Fetch, when a linking run skips Checklist) has no Back.
  const goBack = previousStepKey(current, skipped) ? go.back : null;

  return (
    <FooterHostProvider value={{ slot, goBack, setEnter, nextBusy }}>
      {/* The gap under the card is the gap above it (`space-y-3`, the line above to the card): `pb-3`
          here, and the footer below sticks that far up from the screen's bottom (NEO-724). */}
      <div className="space-y-3 pb-3">
        {topBar && <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">{topBar}</div>}

        {/* overflow-clip, not hidden: the footer sticks inside this card, and a
            hidden box would become the scroller it sticks to. */}
        {/* A named region, so the card is a landmark a screen reader (and a spec) can find and measure:
            its name is the title ("Set up 2026 Bowman Chrome"). */}
        <div
          ref={setCard}
          role="region"
          aria-labelledby={titleId}
          className="flex flex-col overflow-clip rounded-lg border border-rule-strong bg-raised-deep/60 shadow-offset"
        >
        <WizardChrome
          title={title}
          titleId={titleId}
          subtitle={`Step ${index + 1} of ${STEPS.length}`}
          done={doneCount}
          planned={STEPS.length}
          headingLevel={headingLevel}
        />

        <div className="flex flex-1 flex-col md:flex-row">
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
            className={`${railOpen ? "block" : "hidden"} border-b border-rule p-2 md:sticky md:top-20 md:block md:w-48 md:shrink-0 md:self-start md:border-b-0`}
          >
            <ol className="space-y-0.5">
              {STEPS.map((step) => {
                const skip = skipped[step.key];
                const isDone = done.has(step.key);
                const active = step.key === current;
                const Icon = skip ? MinusCircleIcon : isDone ? CheckIcon : ClockIcon;
                const tone = skip ? "text-ink-3" : isDone ? "text-neon-green-text" : "text-ink-3";
                return (
                  <li key={step.key}>
                    <Link
                      to={{ search: searchFor(step.key) }}
                      aria-current={active ? "step" : undefined}
                      className={`group flex items-start gap-2.5 rounded-md border px-3 py-2 focus-outline max-sm:min-h-11 ${
                        active ? "border-neon-green-text bg-wash-green" : "border-transparent hover:bg-hover-raised"
                      }`}
                    >
                      <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${tone}`} />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-ink wrap-anywhere">
                          <span aria-hidden="true">{step.label}</span>
                          <span className="sr-only">{`${step.label}, ${skip ? "skipped" : isDone ? "done" : "not done"}`}</span>
                        </span>
                        {skip && <span className="block text-xs text-ink-3 group-hover:text-ink-2">{skip}</span>}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ol>
          </nav>

          <div ref={bodyRef} className="min-w-0 flex-1 p-4 md:border-l md:border-rule">
            {children}
          </div>
        </div>
        <div role="status" aria-live="polite" className="sr-only">
          {announcement}
        </div>

        {/* The footer sticks 0.75rem above the bottom of the screen, the same gap as under the card.
            The slot's own `pb-3` is that gap: it paints the page colour under the footer, so no
            card content shows below it, and `-mb-3` takes the padding out of the layout, so at rest
            the footer ends flush with the card and the padding hangs below it, where the card clips
            it (its offset shadow stays whole). The slot's measured height therefore includes the
            gap, which is what the picks bar and the scroll padding want. */}
        <div ref={setSlot} className="sticky bottom-0 z-10 -mb-3 bg-surface pb-3" />
        </div>
      </div>
    </FooterHostProvider>
  );
}
