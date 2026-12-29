import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { Link } from "react-router";
import { QrCodeIcon } from "@heroicons/react/20/solid";
import DialogFrame, { trapTab } from "@/components/modules/DialogFrame";
import NeonButton from "@/components/modules/NeonButton";
import { Checkbox } from "@/components/primitives/Checkbox";
import { inertBackground } from "@/lib/dom/inert-background";
import { printPriceStickers } from "@/lib/print/price-sticker-html";
import { QUIET_BUTTON } from "../../prototypes/p3/classes";
import { useListing } from "../data/store";
import {
  planStickers,
  REFUSAL_LINE,
  stickerPages,
  type MintResult,
  type StickerCopy,
  type StickerPlan,
} from "./stickerPlan";
import { usePriceStickers } from "./usePriceStickers";

export const STICKERS_NOT_READY = "Couldn't get your stickers ready. Close this and try again.";
export const STICKERS_NOT_PRINTED = "Couldn't print the price stickers. Try again.";

export interface PrintPriceStickersProps {
  /** The box copies to print stickers for, already narrowed to what the host shows. */
  copies: readonly StickerCopy[];
  /** The button's own words; the dialog's heading is the same. */
  label?: string;
  /** Names the button for a line it sits on ("Print price sticker, <card>, <line>"). */
  nameFor?: string;
  /** The button's own look, in place of the bordered quiet button (a card panel line wears the same quiet text as Edit and Move beside it). */
  className?: string;
  /** A batch print (checklist, Add Cards): cards under the seller's minimum price are left out. A single card's own print leaves it off. */
  applyMinimum?: boolean;
  /**
   * NEO-1102 — the copies that went to the printer, as they were when the button was pressed. Not called for a
   * print that failed, or for this dialog's own Cancel. `afterprint` also fires when the browser's print window
   * is cancelled, so that counts as printed.
   */
  onPrinted?: (printed: readonly StickerCopy[]) => void;
  /** NEO-1102 — with no copies, the button stays in place, held with `aria-disabled`, instead of being left out. */
  keepWhenEmpty?: boolean;
  /** NEO-1102 — the dialog opened or closed, for a host that may take the button away. */
  onOpenChange?: (open: boolean) => void;
}

/**
 * NEO-831 — "Print price stickers": a 1 inch QR sticker per copy held, from the
 * inventory checklist, a finished box run or a box line in the card panel.
 *
 * A quiet button opens a dialog (a dialog stays out of the URL). The dialog asks
 * `saleStickers.mint` for every copy as it opens, which is the only way to know
 * what can print: it then says how many stickers there are, offers the price-free
 * print (D4), and lists each card left out with the reason the seller can act on
 * (no price, a slab with no cert, no public profile). A card under the minimum is
 * not listed (NEO-1074). The ones that can print, in card number order, print;
 * nothing is held back for the ones that can't (S11). Left out where the
 * store lists nowhere (the public demo), and never on a binder copy: hosts hand
 * over box copies only.
 */
export default function PrintPriceStickers(props: PrintPriceStickersProps) {
  const listing = useListing();
  if (!listing || (props.copies.length === 0 && !props.keepWhenEmpty)) return null;
  return <Control {...props} />;
}

/** A held quiet button, as DESIGN.md's outlines: faded, and no hover. */
const HELD = "aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:border-control aria-disabled:hover:text-ink-2";

function Control({ copies, label = "Print price stickers", nameFor, className, applyMinimum, onPrinted, onOpenChange }: PrintPriceStickersProps) {
  // The copies as they were when the seller pressed the button: the print is of that, not of a list shifting under it.
  const [asked, setAsked] = useState<readonly StickerCopy[] | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const held = copies.length === 0;
  const ask = (next: readonly StickerCopy[] | null) => {
    setAsked(next);
    onOpenChange?.(next !== null);
  };
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          if (!held) ask(copies);
        }}
        aria-haspopup="dialog"
        aria-disabled={held || undefined}
        aria-label={nameFor ? `${label}, ${nameFor}` : undefined}
        className={`${className ?? QUIET_BUTTON}${held ? ` ${HELD}` : ""}`}
      >
        <QrCodeIcon aria-hidden="true" className="size-4" />
        {label}
      </button>
      {asked && (
        <StickersDialog heading={label} copies={asked} applyMinimum={applyMinimum === true} opener={buttonRef} onPrinted={onPrinted} onClose={() => ask(null)} />
      )}
    </>
  );
}

type Ask = { state: "loading" } | { state: "failed" } | { state: "ready"; plan: StickerPlan };

function StickersDialog({
  heading,
  copies,
  applyMinimum,
  opener,
  onPrinted,
  onClose,
}: {
  heading: string;
  copies: readonly StickerCopy[];
  applyMinimum: boolean;
  /** The button that opened this: focus goes back to it (a click does not always focus a button). */
  opener: RefObject<HTMLButtonElement | null>;
  onPrinted?: (printed: readonly StickerCopy[]) => void;
  onClose: () => void;
}) {
  const mint = usePriceStickers();
  const [ask, setAsk] = useState<Ask>({ state: "loading" });
  const [withPrice, setWithPrice] = useState(true);
  const [printing, setPrinting] = useState(false);
  const [notPrinted, setNotPrinted] = useState(false);
  const printingNow = useRef(false);
  const scrimRef = useRef<HTMLDivElement>(null);
  const printRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const statusId = useId();
  const failedId = useId();

  // Mint is idempotent (a sticker is its token ever after), so a doubled effect asks twice and gets the same answers.
  useEffect(() => {
    let live = true;
    mint(copies, applyMinimum).then(
      (minted: MintResult) => {
        if (live) setAsk({ state: "ready", plan: planStickers(copies, minted) });
      },
      () => {
        if (live) setAsk({ state: "failed" });
      },
    );
    return () => {
      live = false;
    };
  }, [mint, copies, applyMinimum]);

  useEffect(() => {
    const back = opener.current;
    const release = scrimRef.current ? inertBackground(scrimRef.current) : () => {};
    printRef.current?.focus();
    return () => {
      // Released before focus goes back: an inert element cannot take it.
      release();
      if (back?.isConnected) back.focus();
    };
  }, [opener]);

  const plan = ask.state === "ready" ? ask.plan : null;
  const pages = useMemo(() => (plan ? stickerPages(plan, withPrice) : []), [plan, withPrice]);
  const canPrint = pages.length > 0 && !printing;

  const print = async () => {
    if (!plan || !canPrint || printingNow.current) return;
    printingNow.current = true;
    setPrinting(true);
    setNotPrinted(false);
    let sent = false;
    try {
      await printPriceStickers(pages);
      sent = true;
    } catch {
      setNotPrinted(true);
    } finally {
      printingNow.current = false;
      setPrinting(false);
    }
    if (!sent) return;
    // Outside the try: the host's bookkeeping failing is not a failed print.
    onPrinted?.(plan.printed);
    onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      // Escape closes this and only this: a card panel or drawer behind it must not also close.
      event.stopPropagation();
      if (!printing) onClose();
      return;
    }
    // Enter prints from anywhere but a control that already answers Enter itself.
    if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement) && !(event.target instanceof HTMLAnchorElement)) {
      event.preventDefault();
      // Enter prints here and only here: a card panel or row behind this dialog must not also act on it.
      event.stopPropagation();
      void print();
      return;
    }
    trapTab(event, scrimRef.current, { holdWhenEmpty: true });
  };

  const status =
    ask.state === "loading"
      ? "Getting your stickers ready…"
      : plan
        ? plan.total === 0
          ? "No stickers to print"
          : `${plan.total} ${plan.total === 1 ? "sticker" : "stickers"} to print`
        : "";

  return (
    <DialogFrame
      labelledBy={titleId}
      scrimClassName="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-4 outline-none"
      panelClassName="flex max-h-[calc(100dvh-2rem)] w-full max-w-md flex-col rounded-lg border border-rule-strong bg-raised-deep shadow-xl shadow-offset"
      scrimRef={scrimRef}
      scrimProps={{ tabIndex: -1, onKeyDown, onClick: () => !printing && onClose() }}
      panelProps={{ onClick: (event) => event.stopPropagation() }}
    >
      <h2 id={titleId} className="shrink-0 px-5 pt-5 pb-3 text-lg font-semibold text-ink">
        {heading}
      </h2>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-4">
        <p id={statusId} role="status" className="text-sm text-ink">
          {status}
        </p>

        <Checkbox
          className="max-sm:[&>label]:min-h-11 max-sm:[&>label]:items-center"
          label="Print the price"
          checked={withPrice}
          onChange={(event) => setWithPrice(event.target.checked)}
        />

        {ask.state === "failed" && (
          <p role="alert" className="text-sm text-notice-danger-ink">
            {STICKERS_NOT_READY}
          </p>
        )}

        {plan && plan.leftOut.length > 0 && (
          <section aria-labelledby={`${statusId}-left`} className="space-y-1">
            <h3 id={`${statusId}-left`} className="text-sm font-medium text-ink">
              Left out
            </h3>
            <ul className="space-y-1 text-sm text-ink-2">
              {plan.leftOut.map(({ reason, captions }) => (
                <li key={reason} className="wrap-anywhere">
                  {reason === "no_profile" ? (
                    <Link to="/profile/public" className="text-neon-blue-text underline focus-outline">
                      {REFUSAL_LINE[reason]}
                    </Link>
                  ) : (
                    `${REFUSAL_LINE[reason]}: ${captions.join(", ")}`
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <div className="shrink-0 space-y-3 border-t border-rule px-5 pt-4 pb-5">
        {notPrinted && (
          <p id={failedId} role="alert" className="text-sm text-notice-danger-ink">
            {STICKERS_NOT_PRINTED}
          </p>
        )}
        <div className="flex items-center gap-3">
          <NeonButton
            ref={printRef}
            type="button"
            aria-disabled={!canPrint || undefined}
            aria-busy={printing || undefined}
            aria-describedby={notPrinted ? failedId : statusId}
            onClick={() => void print()}
          >
            {printing ? "Printing…" : "Print"}
          </NeonButton>
          <NeonButton variant="negative" type="button" disabled={printing} onClick={onClose}>
            Cancel
          </NeonButton>
        </div>
      </div>
    </DialogFrame>
  );
}
