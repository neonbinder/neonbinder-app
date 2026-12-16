import type {
  HTMLAttributes,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  Ref,
} from "react";
import { createPortal } from "react-dom";
import { Theme } from "@radix-ui/themes";

/**
 * NEO-681 — the one frame the Set Builder's hand-rolled dialogs share.
 *
 * Every dialog in `components/SetSelector/` used to open with the same
 * boilerplate: `createPortal(<Theme>…, document.body)`, a fixed scrim, the
 * `role="dialog"` trio, a panel that swallows clicks, and a Tab trap copied
 * from the dialog next door. This is that boilerplate, once.
 *
 * Two presentations:
 *
 * - `"modal"` (the default) is exactly what each dialog rendered before: a
 *   portal to `document.body` with its own nested `<Theme>` (a portal escapes
 *   the root Theme's CSS scope, so Radix tokens would resolve to zero
 *   otherwise — NEO-71-74), a scrim, and the dialog role on the element the
 *   caller names. The caller still owns the keyboard contract (Escape, the
 *   discard guard) and the open/restore focus effects, through
 *   `scrimProps` / `panelProps`: they differ dialog to dialog on purpose.
 *   `trapTab` below is the shared half of that contract.
 *
 * - `"embedded"` renders the same panel inline, in the parent's flow: no
 *   portal, no scrim, no `role="dialog"` / `aria-modal` (nothing is modal),
 *   no Tab trap, no Escape, no page scroll lock, and no event props at all on
 *   the wrapper. The heading stays, and the wrapper is a named group so it is
 *   still announced. A wizard step shows a dialog this way and owns the
 *   buttons itself.
 *
 * A caller's `scrimClassName` / `panelClassName` are used verbatim in modal
 * mode, so migrating a dialog onto the frame changes no pixel and no
 * attribute.
 */

type DialogDivProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  | "className"
  | "children"
  | "role"
  | "aria-modal"
  | "aria-label"
  | "aria-labelledby"
  | "aria-describedby"
>;

export type DialogPresentation = "modal" | "embedded";

/**
 * What a host (a wizard step) needs to draw the buttons of a dialog it shows
 * embedded. The dialog still owns what confirming and cancelling DO; the host
 * only owns where the buttons are.
 */
export interface DialogFooterActions {
  /** What the dialog's own confirm button does. Guards itself against a double press. */
  confirm(): void;
  /** What the dialog's own Cancel does, including its discard guard. */
  cancel(): void;
  /** False while the dialog's own confirm button would be disabled. */
  canConfirm: boolean;
  /** The confirm button's text right now, including "Saving…" while busy. */
  confirmLabel: string;
  /** True while the confirm is in flight. */
  busy: boolean;
  /**
   * True while the dialog is still making its first suggestions (NEO-854), so
   * a host holds its Next/confirm the way it does while busy. Only the Group
   * Parallels dialog sets it; absent means false.
   */
  checking?: boolean;
}

/** A host's replacement for the dialog's own button row. */
export type RenderDialogFooter = (actions: DialogFooterActions) => ReactNode;

/**
 * Calls a host's {@link RenderDialogFooter} from its own component, so the
 * dialog hands over its handlers as props rather than as an argument to a
 * render-time call (which reads like a ref read to `react-hooks/refs`, since
 * the confirm guards itself with one).
 */
export function DialogFooterSlot({
  render,
  actions,
}: {
  render: RenderDialogFooter;
  actions: DialogFooterActions;
}) {
  return <>{render(actions)}</>;
}

export interface DialogFrameProps {
  /** `"modal"` (default): a popup. `"embedded"`: inline in the parent's flow. */
  presentation?: DialogPresentation;
  /** Id of the heading that names the dialog. */
  labelledBy?: string;
  /** Id(s) of what describes it. */
  describedBy?: string;
  /** A name for a dialog with no heading to point at. */
  label?: string;
  /**
   * Which element carries `role="dialog"` and its name: the scrim (the
   * default, and what almost every dialog here did) or the panel inside it.
   */
  dialogOn?: "scrim" | "panel";
  /** Modal: the fixed overlay, used verbatim. */
  scrimClassName: string;
  /** Modal: the box on the scrim, used verbatim. */
  panelClassName: string;
  /**
   * Embedded: the wrapper in the parent's flow. Defaults to filling the
   * parent's height so a bounded step body scrolls its own list.
   */
  embeddedClassName?: string;
  /**
   * Embedded: the panel inside it. Defaults to a plain column with no border,
   * shadow or max height; the wizard step is the chrome.
   */
  embeddedPanelClassName?: string;
  /** The scrim element (modal) or the wrapper (embedded). */
  scrimRef?: Ref<HTMLDivElement>;
  panelRef?: Ref<HTMLDivElement>;
  /**
   * Extra attributes and handlers for the scrim (`tabIndex`, `onKeyDown`,
   * `onClick`, `aria-busy`, …). Embedded drops every `on…` handler and
   * `tabIndex`: a step is not a modal, so nothing here is wired up.
   */
  scrimProps?: DialogDivProps;
  /** Same for the panel. Embedded drops its `on…` handlers only. */
  panelProps?: DialogDivProps;
  /** Header, body, footer: inside the panel. */
  children: ReactNode;
  /**
   * After the panel, INSIDE the scrim (a nested confirm that already lived
   * there). Prefer `beside`; this exists so a dialog that nested its confirm
   * keeps its DOM when it moves onto the frame.
   */
  afterPanel?: ReactNode;
  /**
   * A SIBLING of the scrim, not a child of it (the discard confirm): a
   * confirm nested in a scrim that closes on backdrop click would hand its own
   * backdrop click to the thing it protects. Rendered the same in both modes.
   */
  beside?: ReactNode;
}

/** Drops the handlers (and `tabIndex`) a modal wires onto its wrapper. */
function withoutHandlers(
  props: DialogDivProps | undefined,
  dropTabIndex: boolean,
): DialogDivProps {
  if (!props) return {};
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (/^on[A-Z]/.test(key)) continue;
    if (dropTabIndex && key === "tabIndex") continue;
    kept[key] = value;
  }
  return kept as DialogDivProps;
}

export default function DialogFrame({
  presentation = "modal",
  labelledBy,
  describedBy,
  label,
  dialogOn = "scrim",
  scrimClassName,
  panelClassName,
  embeddedClassName = "flex h-full min-h-0 w-full flex-col",
  embeddedPanelClassName = "flex min-h-0 w-full flex-1 flex-col",
  scrimRef,
  panelRef,
  scrimProps,
  panelProps,
  children,
  afterPanel,
  beside,
}: DialogFrameProps) {
  if (presentation === "embedded") {
    return (
      <>
        <div
          ref={scrimRef}
          role="group"
          aria-label={label}
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          className={embeddedClassName}
          {...withoutHandlers(scrimProps, true)}
        >
          <div
            ref={panelRef}
            className={embeddedPanelClassName}
            {...withoutHandlers(panelProps, false)}
          >
            {children}
          </div>
          {afterPanel}
        </div>
        {beside}
      </>
    );
  }

  const dialogAttrs = {
    role: "dialog",
    "aria-modal": true,
    "aria-label": label,
    "aria-labelledby": labelledBy,
    "aria-describedby": describedBy,
  } as const;

  return createPortal(
    // A nested <Theme> with no props inherits accentColor/radius/appearance
    // from the ambient Theme via context and re-applies the `.radix-themes`
    // class at this portal root. Without it NeonButton and the other Radix
    // pieces render with the right classes but unresolved tokens (radius 0,
    // padding 0) — createPortal(document.body) escapes the root Theme's scope.
    <Theme>
      <div
        ref={scrimRef}
        className={scrimClassName}
        {...(dialogOn === "scrim" ? dialogAttrs : {})}
        {...scrimProps}
      >
        <div
          ref={panelRef}
          className={panelClassName}
          {...(dialogOn === "panel" ? dialogAttrs : {})}
          {...panelProps}
        >
          {children}
        </div>
        {afterPanel}
      </div>
      {beside}
    </Theme>,
    document.body,
  );
}

/** The tabbable set most dialogs here trap against. */
export const DEFAULT_TABBABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), [href], select, textarea, [tabindex]:not([tabindex="-1"])';

export interface TrapTabOptions {
  /** What counts as tabbable. Defaults to {@link DEFAULT_TABBABLE_SELECTOR}. */
  selector?: string;
  /** Drops candidates the selector matched but Tab will not reach. */
  filter?: (el: HTMLElement) => boolean;
  /**
   * Focus parked somewhere off the tabbable list (the dialog itself, its
   * heading): Shift+Tab from there wraps to the last control, as from the
   * first, rather than walking out to the page behind.
   */
  isParked?: (active: Element | null) => boolean;
  /**
   * With nothing tabbable, hold Tab and put focus on `root`. Off, Tab is left
   * alone (which is what the older dialogs did).
   */
  holdWhenEmpty?: boolean;
}

/**
 * Keeps Tab inside `root` — what `aria-modal="true"` promises. Call it from
 * the dialog's `onKeyDown`; it does nothing for any other key.
 */
export function trapTab(
  event: ReactKeyboardEvent<HTMLElement>,
  root: HTMLElement | null,
  options: TrapTabOptions = {},
): void {
  if (event.key !== "Tab" || !root) return;
  const { selector = DEFAULT_TABBABLE_SELECTOR, filter, isParked, holdWhenEmpty } = options;
  const found = Array.from(root.querySelectorAll<HTMLElement>(selector));
  const focusable = filter ? found.filter(filter) : found;
  if (focusable.length === 0) {
    if (holdWhenEmpty) {
      event.preventDefault();
      root.focus();
    }
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || (isParked?.(active) ?? false))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}
