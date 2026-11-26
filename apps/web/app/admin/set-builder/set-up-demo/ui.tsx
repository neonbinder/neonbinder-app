import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Theme } from "@radix-ui/themes";

/** The small shared pieces of the Set Up demo: pills, panels and the stand-in dialog shell. */

export type Tone = "info" | "warn" | "success" | "danger" | "quiet";

const TONE: Record<Tone, string> = {
  info: "border-notice-info-rule bg-notice-info-bg text-notice-info-ink",
  warn: "border-notice-warn-rule bg-notice-warn-bg text-notice-warn-ink",
  success: "border-notice-success-rule bg-notice-success-bg text-notice-success-ink",
  danger: "border-notice-danger-rule bg-notice-danger-bg text-notice-danger-ink",
  quiet: "border-rule bg-transparent text-ink-2",
};

export function Pill({ tone = "quiet", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-xs font-medium leading-4 break-words ${TONE[tone]}`}
    >
      {children}
    </span>
  );
}

/** A panel with a heading, used for every step body. */
export function Panel({
  title,
  aside,
  children,
  id,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section
      aria-labelledby={id}
      className="rounded-lg border border-rule-strong bg-raised-deep/60 p-4 shadow-offset"
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <h3 id={id} className="min-w-0 text-base font-semibold text-ink wrap-anywhere">
          {title}
        </h3>
        {aside && <div className="flex flex-wrap items-center gap-2">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

/** "Opens <screen>": which existing screen a step is a door to. */
export function OpensLine({ screen }: { screen: string }) {
  return (
    <p className="text-sm text-ink-3">
      Opens <span className="font-medium text-ink-2">{screen}</span>
    </p>
  );
}

/**
 * The shell the stand-in screens share (the real ones draw their own): a
 * scrim, a dialog named by its heading, Escape to close, and focus parked on
 * the heading and handed back on close. `drawer` pins it to the right edge.
 */
export function StandInDialog({
  title,
  titleId,
  onClose,
  children,
  footer,
  drawer = false,
  wide = false,
}: {
  title: string;
  titleId: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  drawer?: boolean;
  wide?: boolean;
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
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`fixed inset-0 z-50 flex bg-scrim p-4 outline-none ${
          drawer ? "justify-end p-0" : "items-center justify-center"
        }`}
        onClick={onClose}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
            return;
          }
          if (event.key !== "Tab") return;
          const nodes = rootRef.current?.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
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
          className={`flex max-h-full min-h-0 w-full flex-col border border-rule-strong bg-raised-deep shadow-offset ${
            drawer
              ? "h-full max-w-md rounded-l-xl"
              : `${wide ? "max-w-5xl" : "max-w-2xl"} rounded-xl`
          }`}
        >
          <header className="border-b border-rule-strong px-5 py-4">
            <h2
              id={titleId}
              ref={headingRef}
              tabIndex={-1}
              className="rounded-sm text-lg font-semibold text-ink wrap-anywhere focus-outline"
            >
              {title}
            </h2>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer && (
            <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-rule-strong px-5 py-3">
              {footer}
            </footer>
          )}
        </div>
      </div>
    </Theme>,
    document.body,
  );
}

/** A toggle chip: selected state is a pressed button, not a colour alone. */
export function ChoiceChip({
  pressed,
  onClick,
  children,
  label,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
  label?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      onClick={onClick}
      className={`rounded-md border px-2.5 py-1 text-sm font-medium transition-colors focus-outline ${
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
