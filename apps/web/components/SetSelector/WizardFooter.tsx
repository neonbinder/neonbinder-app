import { useEffect, useId, useRef, type ReactNode, type Ref } from "react";
import NeonButton from "../modules/NeonButton";
import { isEditableTarget } from "../../lib/dom/is-editable-target";

/**
 * NEO-681 — the one footer a multi-step wizard wears, beside `WizardChrome`.
 *
 * Jason, 2026-11-25: "we need to have a 'next' button on every screen in the
 * same place so the user can just click through or hit enter to move on". So
 * every step, whatever it hosts, draws this footer, and nothing in a step
 * draws its own Back or Next:
 *
 *   ┌────────────────────────────────────────────────────────────┐
 *   │ [Back]   why Next is held, one short line  [Skip] [ Next ] │
 *   └────────────────────────────────────────────────────────────┘
 *
 * - Back is the quiet outline on the left (absent on the first step, where
 *   there is nowhere back to go; Next stays on the right).
 * - Skip (only on a step that can be passed over) is the pink button
 *   immediately left of Next; it runs `skip.onSkip`, never Enter.
 * - Next is the one primary NeonButton on the right. Its label names the
 *   action ("Next", a hosted dialog's own "Save 4 sets", "Build it").
 * - It is `aria-disabled`, never `disabled`, while held: a keyboard user can
 *   still reach it and hear why (`reason`, one short line beside it), and a
 *   press that lands while busy does nothing. Hold it only on a real blocker.
 * - The footer is the wizard card's bottom edge: its host sticks it to the
 *   bottom of the screen while the card is taller than the screen, so Next
 *   never scrolls away, on a phone included.
 *
 * `useWizardEnter` makes Enter press Next from anywhere in the wizard that
 * Enter does not already mean something else.
 */

export interface WizardFooterProps {
  /** Goes back one step. Omit on the first step. */
  onBack?: () => void;
  /** The Back button's text. Defaults to "Back". */
  backLabel?: string;
  /** The primary action's text: names what happens. */
  nextLabel: string;
  /** Runs the primary action. */
  onNext: () => void;
  /** Held on a real blocker (say why in `reason`) or while the action runs. */
  held?: boolean;
  /**
   * The press is in flight and slow (NEO-724, WCAG 4.1.3): Next is `aria-busy` and `aria-disabled`, and
   * a press does nothing. Unlike `held` it names no reason: the action is under way.
   */
  busy?: boolean;
  /** One short line beside the button: why it is held. */
  reason?: ReactNode;
  /** Focus target for the primary button. */
  nextRef?: Ref<HTMLButtonElement>;
  /** A step that can be passed over: draws a pink button just before Next. */
  skip?: { label?: string; onSkip: () => void };
  /** A short status the step wants beside the actions (rendered before `reason`). */
  children?: ReactNode;
}

export default function WizardFooter({
  onBack,
  backLabel = "Back",
  nextLabel,
  onNext,
  held = false,
  busy = false,
  reason,
  nextRef,
  skip,
  children,
}: WizardFooterProps) {
  const reasonId = useId();
  return (
    <div
      role="group"
      aria-label="Wizard actions"
      className="border-t border-rule-strong bg-raised-deep px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
    >
      <div className="flex w-full items-center gap-3">
        {onBack && (
          <NeonButton variant="secondary" outline onClick={onBack} className="shrink-0 max-sm:min-h-11">
            {backLabel}
          </NeonButton>
        )}
        <div className="min-w-0 flex-1 text-sm text-ink-2 wrap-anywhere">
          {children}
          {held && reason && (
            <p id={reasonId} className="text-ink-2">
              {reason}
            </p>
          )}
        </div>
        {skip && (
          <NeonButton variant="negative" onClick={skip.onSkip} className="shrink-0 max-sm:min-h-11">
            {skip.label ?? "Skip"}
          </NeonButton>
        )}
        <NeonButton
          ref={nextRef}
          variant="primary"
          aria-disabled={held || busy || undefined}
          aria-busy={busy || undefined}
          aria-describedby={held && reason ? reasonId : undefined}
          onClick={() => {
            if (!held && !busy) onNext();
          }}
          className={`shrink-0 max-sm:min-h-11 ${held || busy ? "opacity-60" : ""}`}
        >
          {nextLabel}
        </NeonButton>
      </div>
    </div>
  );
}

/** Controls that answer Enter themselves: Enter on one of them is theirs. */
const OWNS_ENTER =
  'button, a[href], summary, select, [role="button"], [role="option"], [role="menuitem"], [role="switch"], [role="checkbox"], [role="radio"], [role="tab"], [role="link"], [role="combobox"]';

/** A modal on screen (a nested confirm, a drawer): it owns the keyboard. */
const OPEN_MODAL = '[role="dialog"][aria-modal="true"], [role="alertdialog"]';

/** A keyboard or pointer drag is in flight (dnd-kit marks the grabbed item). */
const DRAG_IN_FLIGHT = '[aria-roledescription="draggable"][aria-pressed="true"], [aria-roledescription="sortable"][aria-pressed="true"]';

/**
 * Enter presses Next, from anywhere in the wizard that Enter does not already
 * mean something else: not in a text field (`isEditableTarget`), not on a
 * control that answers Enter itself, not during a drag, and not while a
 * nested dialog is open. `onNext` is read through a ref, so the listener is
 * attached once.
 */
export function useWizardEnter(onNext: () => void, enabled = true): void {
  const latest = useRef(onNext);
  useEffect(() => {
    latest.current = onNext;
  }, [onNext]);
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.defaultPrevented || event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.repeat) return;
      const target = event.target;
      if (isEditableTarget(target)) return;
      if (target instanceof Element && target.closest(OWNS_ENTER)) return;
      if (document.querySelector(OPEN_MODAL) || document.querySelector(DRAG_IN_FLIGHT)) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
