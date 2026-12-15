import { useEffect, useId, useRef, type KeyboardEvent, type RefObject } from "react";
import { Link } from "react-router";
import DialogFrame, { trapTab } from "@/components/modules/DialogFrame";
import NeonButton from "@/components/modules/NeonButton";
import { inertBackground } from "@/lib/dom/inert-background";
import type { PayMethod, PaymentLink } from "@/lib/sale/payment-links";
import PaymentIcon from "./PaymentIcons";

/**
 * The pay sheet: a bottom sheet over the stack with every payment method the
 * seller has saved (the page's own links, unchanged) and **Paid cash**.
 * Jason: payment apps are "still ... done more 'by hand'" and "a 'paid cash'
 * button". A sheet is in-view state, never in the URL: Escape or Cancel closes
 * it and focus goes back to Pay. Tapping a method hands `onPick` the method
 * (and its link); the page records the sale and opens the link in that one tap.
 */
export default function PaySheet({
  links,
  opener,
  onPick,
  onClose,
}: {
  links: readonly PaymentLink[];
  opener: RefObject<HTMLElement | null>;
  onPick: (method: PayMethod, href?: string) => void;
  onClose: () => void;
}) {
  const scrimRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();

  useEffect(() => {
    const back = opener.current;
    const release = scrimRef.current ? inertBackground(scrimRef.current) : () => {};
    // The sheet opens on its question, so a screen reader reads it before the choices.
    headingRef.current?.focus();
    return () => {
      // Released before focus goes back: an inert element cannot take it.
      release();
      if (back?.isConnected) back.focus();
    };
  }, [opener]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    trapTab(event, scrimRef.current, { holdWhenEmpty: true });
  };

  return (
    <DialogFrame
      labelledBy={titleId}
      scrimClassName="fixed inset-0 z-[60] flex items-end justify-center bg-scrim outline-none sm:items-center sm:p-4"
      panelClassName="flex max-h-[100dvh] w-full max-w-md flex-col rounded-t-2xl border border-rule-strong bg-raised-deep shadow-xl shadow-offset sm:rounded-2xl"
      scrimRef={scrimRef}
      scrimProps={{ tabIndex: -1, onKeyDown, onClick: onClose }}
      panelProps={{ onClick: (event) => event.stopPropagation() }}
    >
      <h2 ref={headingRef} id={titleId} tabIndex={-1} className="px-5 pt-5 pb-3 text-lg font-semibold text-ink outline-none">
        How are you paying?
      </h2>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-3">
        {links.length === 0 && (
          <div className="rounded-lg bg-ink/10 p-4 text-sm text-ink-2">
            No payment methods configured. Visit{" "}
            <Link to="/profile/public" className="underline text-ink hover:opacity-80">
              your profile
            </Link>{" "}
            to add payment information.
          </div>
        )}
        {links.map((link, i) => (
          <NeonButton
            key={link.method}
            type="button"
            variant="secondary"
            size="3"
            className="w-full"
            onClick={() => onPick(link.method, link.href)}
          >
            <PaymentIcon method={link.method} />
            {link.label}
          </NeonButton>
        ))}
        <NeonButton
          type="button"
          size="3"
          className="w-full"
          onClick={() => onPick("cash")}
        >
          <PaymentIcon method="cash" />
          Paid cash
        </NeonButton>
      </div>
      <div className="border-t border-rule px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <NeonButton type="button" variant="negative" onClick={onClose}>
          Cancel
        </NeonButton>
      </div>
    </DialogFrame>
  );
}
