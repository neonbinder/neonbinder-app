import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Theme } from "@radix-ui/themes";
import { XMarkIcon } from "@heroicons/react/24/outline";

/** The small shared pieces of the Set Up wizard and its demo: a toggle chip, a count word and the side drawer. */

/**
 * One chip look for every toggle: 26px tall on a pointer, 44px on a phone (SC 2.5.8).
 *
 * A pressed chip is the blue pick (an opaque fill and its own ink), not a
 * translucent wash with neon-blue-text: that text is never on `row-hover`
 * (TEXT_NEVER_ON), and a wash lets the row under the pointer through, which put
 * the checked chip at 3.2:1 in dark when the grid's row was hovered (NEO-681).
 * An opaque fill reads the same on a row, its hover and the page.
 */
function chipClass(pressed: boolean): string {
  return `rounded-md border px-2 py-1 text-xs font-medium transition-colors focus-outline min-h-6 max-sm:min-h-11 ${
    pressed
      ? "border-neon-blue-text bg-pick-blue text-pick-blue-ink"
      : "border-control text-ink-2 hover:bg-hover-raised"
  }`;
}

/** A toggle chip: selected state is a pressed button, not a colour alone. */
export function ChoiceChip({
  pressed,
  onClick,
  children,
  label,
  disabled,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (!disabled) onClick();
      }}
      className={chipClass(pressed)}
    >
      {children}
    </button>
  );
}

export interface ChoiceRadioOption {
  value: string;
  /** The radio's accessible name; it must contain the visible text. */
  label: string;
  children: ReactNode;
}

/**
 * One-of-N chips as a radiogroup: one Tab stop (the checked chip, else the
 * first), arrows move the choice with focus, and pressing the checked chip
 * clears it (`onChange("")`), as the grid's chips always could.
 */
export function ChoiceRadioGroup({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly ChoiceRadioOption[];
  /** The checked option's value, or "" for none. */
  value: string;
  onChange: (next: string) => void;
}) {
  const groupRef = useRef<HTMLDivElement | null>(null);
  const checkedIndex = options.findIndex((o) => o.value === value);
  const tabStop = checkedIndex === -1 ? 0 : checkedIndex;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    const radios = Array.from(groupRef.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []);
    const from = radios.findIndex((r) => r === document.activeElement);
    if (from === -1 || radios.length === 0) return;
    event.preventDefault();
    const to = (from + step + radios.length) % radios.length;
    radios[to].focus();
    onChange(options[to].value);
  };

  return (
    <div ref={groupRef} role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className="flex flex-wrap gap-1">
      {options.map((option, i) => {
        const checked = i === checkedIndex;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={option.label}
            tabIndex={i === tabStop ? 0 : -1}
            onClick={() => onChange(checked ? "" : option.value)}
            className={chipClass(checked)}
          >
            {option.children}
          </button>
        );
      })}
    </div>
  );
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/**
 * A drawer from the right edge: a scrim, a dialog named by `title`, Escape or
 * the close button to leave, focus on the heading when it opens and back on
 * the opener when it closes. At phone width it fills the screen.
 */
export function Drawer({
  title,
  onClose,
  openerRef,
  children,
}: {
  title: string;
  onClose: () => void;
  /**
   * The control that opened it, stored from the click's `currentTarget`
   * (Safari does not focus a button on click, so `document.activeElement`
   * would be the body). Absent: the focused element at open.
   */
  openerRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // The click stored its control before the drawer mounted.
    const opener = openerRef?.current ?? (document.activeElement as HTMLElement | null);
    headingRef.current?.focus();
    return () => opener?.focus?.();
  }, [openerRef]);

  return createPortal(
    <Theme>
      <div
        ref={rootRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="fixed inset-0 z-50 flex justify-end bg-scrim outline-none"
        onClick={onClose}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.defaultPrevented) {
            event.preventDefault();
            onClose();
            return;
          }
          if (event.key !== "Tab") return;
          const nodes = rootRef.current?.querySelectorAll<HTMLElement>(
            'button:not([disabled]):not([tabindex="-1"]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
          );
          if (!nodes || nodes.length === 0) return;
          const first = nodes[0];
          const last = nodes[nodes.length - 1];
          const active = document.activeElement;
          if (event.shiftKey && (active === first || active === headingRef.current)) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && active === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <div
          onClick={(event) => event.stopPropagation()}
          className="flex h-full w-full max-w-xl flex-col border-l border-rule-strong bg-raised-deep shadow-offset sm:rounded-l-xl"
        >
          <header className="flex items-start justify-between gap-3 border-b border-rule-strong px-4 py-3">
            <h2
              ref={headingRef}
              tabIndex={-1}
              className="min-w-0 rounded-sm text-lg font-semibold text-ink wrap-anywhere focus-outline"
            >
              {title}
            </h2>
            <button
              type="button"
              aria-label="Close attributes"
              onClick={onClose}
              className="shrink-0 rounded p-1.5 text-ink-2 hover:bg-hover-raised focus-outline max-sm:min-h-11 max-sm:min-w-11"
            >
              <XMarkIcon aria-hidden="true" className="h-5 w-5" />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
        </div>
      </div>
    </Theme>,
    document.body,
  );
}

/**
 * The height of a step whose dialog scrolls its own panes (Reconcile's Ready list beside its
 * Pending columns, Group Parallels' two columns). From md up the step is as tall as the screen
 * leaves room for under the app's header and the wizard's own chrome, so each pane scrolls on
 * its own and the footer stays in view; below md the page scrolls as one.
 */
export const PANE_STEP_HEIGHT = "flex min-h-[30rem] flex-col md:h-[max(30rem,calc(100dvh-24rem))]";

/**
 * The tab on the set's attributes panel that the Set Builder's set-up doors sit in (NEO-681, NEO-739):
 * it belongs to the set instead of floating between the drill columns and the panel. The negative
 * bottom margin takes back the page's gap; the tab sits above the panel so its focus ring is never covered.
 */
export function EntryTab({ children }: { children: ReactNode }) {
  return (
    <div className="-mb-6 flex">
      <div className="relative z-10 rounded-t-lg border border-b-0 border-rule-strong bg-raised-deep/60 px-3 pt-2 pb-3">
        {children}
      </div>
    </div>
  );
}
