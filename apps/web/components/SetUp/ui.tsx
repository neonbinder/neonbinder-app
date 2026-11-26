import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Theme } from "@radix-ui/themes";
import { XMarkIcon } from "@heroicons/react/24/outline";

/** The small shared pieces of the Set Up wizard and its demo: a toggle chip, a count word and the side drawer. */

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
      className={`rounded-md border px-2 py-0.5 text-xs font-medium transition-colors focus-outline max-sm:min-h-11 ${
        pressed
          ? "border-neon-blue-text bg-wash-blue text-neon-blue-text"
          : "border-rule-strong text-ink-2 hover:bg-hover-raised"
      }`}
    >
      {children}
    </button>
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
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    headingRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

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
