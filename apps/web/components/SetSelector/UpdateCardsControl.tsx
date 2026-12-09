import { useEffect, useId, useRef, useState } from "react";
import { useConvex } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import NeonButton from "@/components/modules/NeonButton";
import { ConfirmDialog } from "../modules/confirm-dialog";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import {
  LiveLine,
  RunGlyph,
  SleeveStrip,
  pulseText,
  type RunLineKind,
} from "../modules/RunLedger";

/**
 * NEO-773 — "Copy to Cards", the Attributes panel's button that puts the
 * row's attributes on the cards already beneath it (Jason, 2026-12-09: "We
 * should update the attribute panel to add a button that says "Copy to Cards"
 * that copies all attributes to cards.").
 *
 * An attribute set on a row reaches NEW cards on its own; the cards already
 * there change only through this run. Modelled on `NoTeamCardsControl`
 * (NEO-556), with the same shape:
 *
 *   1. The button is always there while the panel is open, at a set and the
 *      parts of one. Pressing it reads `cardFeaturesResolve.updateCardsPlan` ONCE
 *      (it counts up to 2,000 cards, so never subscribed).
 *   2. Nothing to change (no cards, or every card already matched, and no row
 *      beneath to update) says so beside the button and opens no dialog.
 *      Otherwise a confirm names how many cards change ("at least" when the
 *      count hit its cap).
 *   3. Confirm → `updateCardsPage`, page by page, shown as the NEO-312 run
 *      ledger (`modules/RunLedger`): one line per checklist, the sleeve strip,
 *      one polite live line. Idempotent, so a stopped or failed run is
 *      finished by pressing again (cards already done are skipped).
 *
 * The ledger stays on screen until dismissed, panel open or not.
 */

/** `updateCardsPlan`, as this control reads it. */
export type UpdateCardsPlanView = {
  targets: Array<{
    _id: Id<"selectorOptions">;
    name: string;
    level?: "variantType" | "insert" | "parallel";
    /** Home cards on the row; absent = never counted. */
    cardCount?: number;
    toChange: number;
  }>;
  cardsToChange: number;
  cardsMatching: number;
  rowsToChange: number;
  /** The walk stopped at its cap: the rows past it are not in `targets`, and the run never visits them. */
  walkTruncated: boolean;
  /** The count stopped at its cap: the card numbers are a floor ("at least"). */
  countTruncated: boolean;
};

/** One `updateCardsPage` answer. */
export type UpdateCardsPageView = {
  targetId: Id<"selectorOptions"> | null;
  targetIndex: number;
  targetCount: number;
  scanned: number;
  copied: number;
  alreadyMatched: number;
  rowUpdated: boolean;
  cursor: string | null;
};

export type UpdateLineCounts = { scanned: number; copied: number };

export type UpdateLine = {
  id: string;
  name: string;
  kind: RunLineKind;
  counts: UpdateLineCounts;
  error?: string;
};

export type UpdateRun = {
  lines: UpdateLine[];
  phase: "running" | "done" | "stopped" | "failed";
  /** The run covers only the first checklists the walk cap allows. */
  walkTruncated: boolean;
  announcement: string;
};

const ZERO: UpdateLineCounts = { scanned: 0, copied: 0 };

/**
 * Where the button is offered: a set and the parts of one. The server refuses
 * the rest ("Copy to Cards works on a set or a part of one."); keep in step
 * with `UPDATE_CARDS_LEVELS` in convex/cardFeaturesResolve.ts (a client cannot import it:
 * that module's graph is the server's).
 */
const UPDATE_CARDS_LEVELS: ReadonlySet<string> = new Set(["setName", "variantType", "insert", "parallel"]);

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

const count = (n: number) => n.toLocaleString();
const cards = (n: number) => `${count(n)} card${n === 1 ? "" : "s"}`;

/** The button's visible text, which is also its accessible name. */
export const UPDATE_CARDS_LABEL = "Copy to Cards";
export const UPDATE_CARDS_COUNTING_TEXT = "Counting cards…";
/** The count found no card here at all and no row to update. */
export const UPDATE_CARDS_NO_CARDS_TEXT = "No cards here yet. New cards get these anyway.";
/** Cards are here and every one carries the values already. */
export const UPDATE_CARDS_ALL_MATCHED_TEXT = "Every card already matched. Nothing to copy.";
export const UPDATE_CARDS_CONFIRM_LABEL = "Yes, copy";
export const UPDATE_CARDS_STOP_LABEL = "Stop copying";
export const UPDATE_CARDS_STOPPING_LABEL = "Stopping…";
/** The finished ledger's close: visible "Dismiss", named apart from the other runs' ledgers. */
export const UPDATE_CARDS_DISMISS_LABEL = "Dismiss the copy run";
/** The walk cap: checklists past the first 500 are not in this run at all. */
export const UPDATE_CARDS_WALK_TRUNCATED_TEXT =
  "Over 500 checklists here. This run covers only the first 500; copy the rest from their own set or insert.";
/** Anything the server didn't word for a person. */
export const UPDATE_CARDS_SIDEWAYS_TEXT = "Something went sideways. Give it another go.";

/** What the plan says when there is nothing to put a dialog in front of; null = open the confirm. */
export function updateNothingToDoText(plan: UpdateCardsPlanView): string | null {
  if (plan.cardsToChange > 0 || plan.rowsToChange > 0) return null;
  return plan.cardsMatching > 0 ? UPDATE_CARDS_ALL_MATCHED_TEXT : UPDATE_CARDS_NO_CARDS_TEXT;
}

/** The confirm's title and body. */
export function updateConfirmCopy(plan: UpdateCardsPlanView, rowName: string): { title: string; description: string } {
  const floor = plan.countTruncated ? "at least " : "";
  const cap = plan.walkTruncated ? ` ${UPDATE_CARDS_WALK_TRUNCATED_TEXT}` : "";
  return {
    title: `Copy to ${floor}${cards(plan.cardsToChange)}?`,
    description: `Every card under ${rowName} takes these attributes in place of its own. Anything not set here stays as it is.${cap}`,
  };
}

/** What a finished line says after its name. */
export function updateLineResult(c: UpdateLineCounts): string {
  if (c.scanned === 0) return "no cards yet";
  return c.copied > 0 ? `copied to ${cards(c.copied)}` : "already matched";
}

/** One ledger line as a single text node: "{checklist} — {state}". */
export function updateLineText(line: UpdateLine): string {
  switch (line.kind) {
    case "waiting":
      return `${line.name} — waiting`;
    case "building":
      return line.counts.scanned > 0
        ? `${line.name} — working, ${cards(line.counts.scanned)} checked`
        : `${line.name} — working…`;
    case "built":
    case "skipped":
      return `${line.name} — ${updateLineResult(line.counts)}`;
    case "unfinished":
      return `${line.name} — stopped partway, ${cards(line.counts.scanned)} checked`;
    case "stopped":
      return `${line.name} — not reached`;
    case "failed":
      return `${line.name} — ${line.error ?? "didn't finish"}`;
    default:
      return line.name;
  }
}

function totals(run: UpdateRun): UpdateLineCounts {
  return run.lines.reduce(
    (sum, l) => ({ scanned: sum.scanned + l.counts.scanned, copied: sum.copied + l.counts.copied }),
    ZERO,
  );
}

/** The ledger's heading: where the run is, then how it ended. */
export function updateHeading(run: UpdateRun): string {
  const { copied, scanned } = totals(run);
  const n = run.lines.length;
  const done = run.lines.filter((l) => l.kind === "built" || l.kind === "skipped").length;
  if (run.phase === "running") {
    return `Copying to cards: checklist ${count(Math.min(done + 1, n))} of ${count(n)}`;
  }
  if (run.phase === "done") {
    if (copied > 0) return `Copied to ${cards(copied)}`;
    return scanned === 0 ? UPDATE_CARDS_NO_CARDS_TEXT : UPDATE_CARDS_ALL_MATCHED_TEXT;
  }
  const soFar = `copied to ${cards(copied)}`;
  if (run.phase === "stopped") {
    return `Stopped, like you asked. So far: ${soFar}. Run it again to finish; cards already done are skipped.`;
  }
  const where = run.lines.find((l) => l.kind === "failed");
  return `Stopped at ${where?.name ?? "a checklist"}. So far: ${soFar}. Run it again to finish.`;
}

/** A refusal in the operator's words: the server's own sentence, else the fallback. */
export function updateErrorText(error: unknown): string {
  return userFacingMessage(error, "") || UPDATE_CARDS_SIDEWAYS_TEXT;
}

// ---------------------------------------------------------------------------
// The run, as pure steps (tested directly)
// ---------------------------------------------------------------------------

export function startUpdateRun(plan: Pick<UpdateCardsPlanView, "targets" | "walkTruncated">): UpdateRun {
  return {
    lines: plan.targets.map((t, i) => ({
      id: t._id as string,
      name: t.name,
      kind: i === 0 ? "building" : "waiting",
      counts: ZERO,
    })),
    phase: "running",
    walkTruncated: plan.walkTruncated,
    announcement: "Copying to cards.",
  };
}

const finished = (c: UpdateLineCounts): RunLineKind => (c.scanned === 0 ? "skipped" : "built");

/**
 * Fold one page in. Lines before the page's target are finished (the server
 * moved past them); the page's own line takes its counts and finishes when
 * the page was the last one, or once a later page starts on the next target.
 */
export function applyUpdatePage(run: UpdateRun, page: UpdateCardsPageView): UpdateRun {
  const last = page.cursor === null;
  const lines = run.lines.map((line, i): UpdateLine => {
    if (i < page.targetIndex) {
      return line.kind === "building" || line.kind === "waiting"
        ? { ...line, kind: finished(line.counts) }
        : line;
    }
    if (i === page.targetIndex && page.targetId !== null) {
      const counts = { scanned: line.counts.scanned + page.scanned, copied: line.counts.copied + page.copied };
      return { ...line, counts, kind: last ? finished(counts) : "building" };
    }
    return last && (line.kind === "waiting" || line.kind === "building")
      ? { ...line, kind: finished(line.counts) }
      : line;
  });
  const next: UpdateRun = { ...run, lines, phase: last ? "done" : "running" };
  const isDone = (l: UpdateLine) => l.kind === "built" || l.kind === "skipped";
  const doneCount = lines.filter(isDone).length;
  const before = run.lines.filter(isDone).length;
  if (last) next.announcement = updateHeading(next);
  else if (doneCount !== before) next.announcement = pulseText(doneCount, lines.length);
  return next;
}

/** Stop was pressed and the page in flight has landed. */
export function stopUpdateRun(run: UpdateRun): UpdateRun {
  const lines = run.lines.map((line): UpdateLine => {
    if (line.kind === "building") {
      return { ...line, kind: line.counts.scanned > 0 ? "unfinished" : "stopped" };
    }
    if (line.kind === "waiting") return { ...line, kind: "stopped" };
    return line;
  });
  const next: UpdateRun = { ...run, lines, phase: "stopped" };
  next.announcement = updateHeading(next);
  return next;
}

/** A page was refused: the line it was on fails, the rest are not reached. */
export function failUpdateRun(run: UpdateRun, message: string): UpdateRun {
  let marked = false;
  const lines = run.lines.map((line): UpdateLine => {
    if (!marked && (line.kind === "building" || line.kind === "waiting")) {
      marked = true;
      return { ...line, kind: "failed", error: message };
    }
    if (line.kind === "building" || line.kind === "waiting") return { ...line, kind: "stopped" };
    return line;
  });
  const next: UpdateRun = { ...run, lines, phase: "failed" };
  next.announcement = updateHeading(next);
  return next;
}

// ---------------------------------------------------------------------------
// The control
// ---------------------------------------------------------------------------

/** Past this many lines the ledger scrolls inside itself (NEO-321's cap). */
const SCROLL_AFTER = 40;
/** A runaway guard: no run needs more pages than this. */
const MAX_PAGES = 5000;
/** Full size on a phone, the panel's compact size from `sm` up (NEO-528's choice). */
const BUTTON_SIZE = { initial: "2", sm: "1" } as const;

export default function UpdateCardsControl({
  selectorOptionId,
  level,
  rowName,
  expanded,
  onDismissedCollapsed,
}: {
  /** The row the Attributes panel is on. */
  selectorOptionId: Id<"selectorOptions">;
  /** The row's level; the button is drawn only at a set and the parts of one. */
  level: string;
  /** The row's own name, said in the confirm ("Every card under {row} …"). */
  rowName: string;
  /** The panel is open: the button shows only then, a run's ledger always. */
  expanded: boolean;
  /**
   * Dismiss pressed with the panel shut: the ledger, and the focus in it, are
   * about to go, and there is no button to take it. The panel puts focus on
   * its own expand toggle.
   */
  onDismissedCollapsed: () => void;
}) {
  const convex = useConvex();
  const uid = useId();
  const runHeadingId = `${uid}-run-heading`;
  const offered = UPDATE_CARDS_LEVELS.has(level);

  const [counting, setCounting] = useState(false);
  /** Said beside the button when there is nothing to copy; cleared by the next press. */
  const [note, setNote] = useState<string | null>(null);
  /** The count was refused or failed: the server's sentence; the next press asks again. */
  const [readError, setReadError] = useState<string | null>(null);
  const [asking, setAsking] = useState<UpdateCardsPlanView | null>(null);
  const [run, setRun] = useState<UpdateRun | null>(null);
  const [stopping, setStopping] = useState(false);
  const stopRef = useRef(false);
  const mountedRef = useRef(true);
  const ledgerRef = useRef<HTMLElement | null>(null);
  const offerRef = useRef<HTMLDivElement | null>(null);
  /** Where focus goes once the confirm or the ledger closes: the ledger, or back to the button. */
  const parkRef = useRef<"ledger" | "offer" | null>(null);
  const running = run?.phase === "running";

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // a11y — the confirm took focus; once it is gone, land focus where the
  // operator's next step is (the ledger after Yes, the button after Cancel or
  // after the ledger is dismissed).
  useEffect(() => {
    if (asking !== null || parkRef.current === null) return;
    const target = parkRef.current;
    parkRef.current = null;
    if (target === "ledger") ledgerRef.current?.focus({ preventScroll: true });
    else offerRef.current?.querySelector<HTMLElement>("button")?.focus();
  }, [asking, run]);

  // a11y — when a run stops running its Stop button unmounts; if focus went
  // with it, land it on the ledger so the outcome heading is read next. In a
  // frame, after the browser has moved focus off the removed node.
  const wasRunning = useRef(false);
  const phase = run?.phase ?? null;
  useEffect(() => {
    if (phase === "running") {
      wasRunning.current = true;
      return;
    }
    if (!wasRunning.current) return;
    wasRunning.current = false;
    const frame = requestAnimationFrame(() => {
      const ledger = ledgerRef.current;
      if (!ledger) return;
      const active = document.activeElement;
      const stranded = active === null || active === document.body;
      const inside = active !== ledger && active !== null && ledger.contains(active);
      if (stranded || inside) ledger.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [phase]);

  const press = async () => {
    if (counting) return;
    setNote(null);
    setReadError(null);
    setCounting(true);
    try {
      const plan = (await convex.query(api.cardFeaturesResolve.updateCardsPlan, {
        selectorOptionId,
      })) as UpdateCardsPlanView;
      if (!mountedRef.current) return;
      const nothing = updateNothingToDoText(plan);
      if (nothing !== null) setNote(nothing);
      else setAsking(plan);
    } catch (e) {
      // No dialog rather than a wrong one, and the reason beside the button.
      if (mountedRef.current) setReadError(updateErrorText(e));
    } finally {
      if (mountedRef.current) setCounting(false);
    }
  };

  const go = async (plan: UpdateCardsPlanView) => {
    stopRef.current = false;
    setStopping(false);
    setNote(null);
    let state = startUpdateRun(plan);
    setRun(state);
    try {
      let cursor: string | null = null;
      for (let pages = 0; pages < MAX_PAGES; pages++) {
        const page: UpdateCardsPageView = await convex.mutation(api.cardFeaturesResolve.updateCardsPage, {
          selectorOptionId,
          cursor,
        });
        state = applyUpdatePage(state, page);
        cursor = page.cursor;
        if (cursor === null) break;
        if (stopRef.current) {
          state = stopUpdateRun(state);
          break;
        }
        setRun(state);
      }
      if (state.phase === "running") state = stopUpdateRun(state);
    } catch (e) {
      state = failUpdateRun(state, updateErrorText(e));
    }
    if (!mountedRef.current) return;
    setRun(state);
    setStopping(false);
  };

  const dismiss = () => {
    setRun(null);
    if (expanded) parkRef.current = "offer";
    else onDismissedCollapsed();
  };

  if (!offered) return null;

  const showOffer = expanded && !running && asking === null;
  // One status line, drawn only while it has something to say: "Counting
  // cards…", then the answer in its place. Quiet while a run's ledger is up,
  // whose own live line is speaking.
  const statusText = run ? "" : counting ? UPDATE_CARDS_COUNTING_TEXT : (note ?? "");
  const confirmCopy = asking ? updateConfirmCopy(asking, rowName) : null;
  const ledgerList = run && (
    <ul className="space-y-0.5">
      {run.lines.map((line) => (
        <li key={line.id} className="leading-5">
          <div className="flex items-start gap-1.5 py-0.5">
            <RunGlyph kind={line.kind} />
            <span className="min-w-0 break-words">{updateLineText(line)}</span>
          </div>
        </li>
      ))}
    </ul>
  );

  return (
    <>
      {/* The button, in the panel's quiet weight: one outlined green action
          (it applies, it does not take away), no hint beside it. */}
      {expanded && (
        <div ref={offerRef} className="flex flex-col gap-1">
          {showOffer && (
            <div className="flex flex-wrap items-center gap-2">
              <NeonButton
                type="button"
                size={BUTTON_SIZE}
                outline
                aria-disabled={counting || undefined}
                onClick={() => void press()}
              >
                {UPDATE_CARDS_LABEL}
              </NeonButton>
            </div>
          )}
          {statusText && (
            <span role="status" className="text-xs text-ink-2">
              {statusText}
            </span>
          )}
          {readError && !counting && !run && (
            <p role="alert" className="min-w-0 text-xs text-notice-danger-ink">
              {readError}
            </p>
          )}
        </div>
      )}

      {asking && confirmCopy && (
        <ConfirmDialog
          title={confirmCopy.title}
          description={confirmCopy.description}
          confirmLabel={UPDATE_CARDS_CONFIRM_LABEL}
          // Applying, not taking away: the green yes beside a pink Cancel.
          confirmVariant="primary"
          busyLabel="Starting…"
          busy={false}
          onConfirm={() => {
            const plan = asking;
            parkRef.current = "ledger";
            setAsking(null);
            void go(plan);
          }}
          onCancel={() => {
            parkRef.current = "offer";
            setAsking(null);
          }}
        />
      )}

      {run && (
        // a11y — a labelled region, not a live one (the heading ticks on every
        // page); the live line below speaks the start, the pulses and the end.
        // `tabIndex={-1}` is where focus parks as a run starts and ends.
        <section
          ref={ledgerRef}
          tabIndex={-1}
          aria-labelledby={runHeadingId}
          className="p-3 bg-notice-info-bg border border-notice-info-rule shadow-offset rounded-md text-notice-info-ink text-sm focus-outline"
        >
          <div className="flex items-start justify-between gap-3">
            <h5 id={runHeadingId} className="min-w-0 wrap-anywhere font-semibold tabular-nums">
              {updateHeading(run)}
            </h5>
            {running ? (
              <button
                type="button"
                onClick={() => {
                  if (stopping) return;
                  stopRef.current = true;
                  setStopping(true);
                  // a11y — the button's own relabel is not announced; the
                  // ledger's live line says it. The run's next state (the
                  // stopped heading) replaces it when the page in flight lands.
                  setRun((r) => (r ? { ...r, announcement: UPDATE_CARDS_STOPPING_LABEL } : r));
                }}
                aria-disabled={stopping || undefined}
                className="shrink-0 rounded-sm font-semibold underline decoration-dotted hover:decoration-solid py-1.5 -my-1.5 aria-disabled:no-underline aria-disabled:cursor-not-allowed aria-disabled:opacity-75"
              >
                {stopping ? UPDATE_CARDS_STOPPING_LABEL : UPDATE_CARDS_STOP_LABEL}
              </button>
            ) : (
              <button
                type="button"
                onClick={dismiss}
                aria-label={UPDATE_CARDS_DISMISS_LABEL}
                className="shrink-0 rounded-sm font-semibold underline decoration-dotted hover:decoration-solid py-1.5 -my-1.5"
              >
                Dismiss
              </button>
            )}
          </div>
          <SleeveStrip items={run.lines.map((line) => ({ key: line.id, kind: line.kind, title: updateLineText(line) }))} />
          <div className="mt-2 text-xs">
            {run.lines.length > SCROLL_AFTER ? (
              <div
                role="group"
                aria-label="Checklists in the copy run"
                tabIndex={0}
                className="max-h-[70vh] overflow-y-auto pr-1 rounded-sm focus-outline"
              >
                {ledgerList}
              </div>
            ) : (
              ledgerList
            )}
          </div>
          {run.walkTruncated && <p className="mt-2 text-xs">{UPDATE_CARDS_WALK_TRUNCATED_TEXT}</p>}
        </section>
      )}
      {/* a11y — the run's one live line: the pulses, the stop and the end.
          Drawn only with a run, so a panel with no run carries no extra live
          region (the start is also said by focus landing on the ledger). */}
      {run !== null && <LiveLine text={run.announcement} />}
    </>
  );
}
