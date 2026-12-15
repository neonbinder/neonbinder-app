import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { Input } from "@/components/primitives/Input";
import { formatDollars, parseDollarsToCents } from "./useSaleStack";

const NEON = { fontFamily: "'Neon', sans-serif" } as const;

export const TOO_LOW = "Too low: the cards need at least $1.00.";
export const NOT_AN_AMOUNT = "Enter dollars and cents, like 12.50.";

/**
 * The sticky bottom dock: the total in the Neon numeral, a quiet "Change
 * total", **Scan a card** and **Pay $X**.
 *
 * Jason: "make the total $ number something the buyer can update ... lower ...
 * Or if they go higher ... spread the adjustment across all of the items".
 * Change total opens a dollars field with "Use $X" and Cancel (in-view state,
 * never in the URL). After Use, the list total is struck through beside the new
 * one, each row shows its spread price, and "Back to $X" returns to the list.
 */
export default function StackDock({
  totalCents,
  listCents,
  changed,
  waiting,
  scanRef,
  payRef,
  tooLow,
  onUseTotal,
  onBackToList,
  onScan,
  onPay,
}: {
  totalCents: number;
  listCents: number;
  changed: boolean;
  /** A card's price has not arrived yet (S10): Pay holds. */
  waiting: boolean;
  scanRef: RefObject<HTMLButtonElement | null>;
  payRef: RefObject<HTMLButtonElement | null>;
  /** True when this total would leave the cards under $1.00. */
  tooLow: (cents: number) => boolean;
  onUseTotal: (cents: number) => void;
  onBackToList: () => void;
  onScan: () => void;
  onPay: () => void;
}) {
  const [changing, setChanging] = useState(false);
  const [text, setText] = useState("");
  const fieldRef = useRef<HTMLInputElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  // Focus returns to "Change total" after the field closes; the button is a new node by then.
  const backToChange = useRef(false);

  // The dock sticks to the bottom of the screen, over whatever scrolls under it. While it does, the page keeps
  // that much scroll padding (a focused row is never hidden behind it) and publishes the height so the undo
  // toast sits above it. On a short screen (a phone turned sideways) it is plain page flow instead, and both are 0.
  const dockRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const root = document.documentElement;
    const before = root.style.scrollPaddingBottom;
    const measure = () => {
      const stuck = getComputedStyle(dock).position === "sticky";
      const height = stuck ? dock.offsetHeight : 0;
      root.style.scrollPaddingBottom = `${height}px`;
      root.style.setProperty("--sale-dock-height", `${height}px`);
    };
    measure();
    const watcher = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    watcher?.observe(dock);
    window.addEventListener("resize", measure);
    return () => {
      watcher?.disconnect();
      window.removeEventListener("resize", measure);
      root.style.scrollPaddingBottom = before;
      root.style.removeProperty("--sale-dock-height");
    };
  }, []);

  useEffect(() => {
    if (changing) fieldRef.current?.focus();
    else if (backToChange.current) {
      backToChange.current = false;
      changeRef.current?.focus();
    }
  }, [changing]);

  const cents = parseDollarsToCents(text);
  const error = text.trim() === "" ? undefined : cents === null ? NOT_AN_AMOUNT : tooLow(cents) ? TOO_LOW : undefined;
  const canUse = cents !== null && !error;

  const open = () => {
    setText("");
    setChanging(true);
  };
  const close = () => {
    backToChange.current = true;
    setChanging(false);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canUse) return;
    onUseTotal(cents);
    close();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  const noTotal = totalCents < 1;
  const payHeld = waiting || noTotal;

  return (
    <section
      ref={dockRef}
      aria-label="Your total"
      className="sticky bottom-0 z-30 [@media(max-height:30rem)]:static border-t border-rule-strong bg-sheet px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]"
    >
      <div className="mx-auto max-w-md space-y-3">
        {changing ? (
          <form onSubmit={submit} onKeyDown={onKeyDown} className="space-y-3">
            <Input
              ref={fieldRef}
              label="New total"
              inputMode="decimal"
              autoComplete="off"
              placeholder="12.50"
              value={text}
              error={error}
              onChange={(event) => setText(event.target.value)}
            />
            {/* The field's own error line is not live: this one, mounted with the field, says it. */}
            <p aria-live="polite" aria-atomic="true" className="sr-only">
              {error}
            </p>
            <div className="flex gap-3">
              <NeonButton type="submit" aria-disabled={!canUse || undefined} className="max-sm:min-h-11">
                {canUse ? `Use ${formatDollars(cents)}` : "Use total"}
              </NeonButton>
              <NeonButton type="button" variant="negative" onClick={close} className="max-sm:min-h-11">
                Cancel
              </NeonButton>
            </div>
          </form>
        ) : (
          <>
            <div className="flex items-end justify-between gap-3">
              <div role="status" className="min-w-0">
                <span className="block text-sm text-ink-2">Total</span>
                <span className="flex flex-wrap items-baseline gap-x-3">
                  <span className="text-4xl tabular-nums text-ink" style={NEON}>
                    {formatDollars(totalCents)}
                  </span>
                  {changed && (
                    <s className="text-lg tabular-nums text-ink-3">
                      <span className="sr-only">List total </span>
                      {formatDollars(listCents)}
                    </s>
                  )}
                </span>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {changed && (
                  <NeonButton
                    type="button"
                    variant="secondary"
                    outline
                    className="max-sm:min-h-11"
                    onClick={() => {
                      // This button goes with the change; the keyboard stays in the dock, on "Change total".
                      onBackToList();
                      changeRef.current?.focus();
                    }}
                  >
                    {`Back to ${formatDollars(listCents)}`}
                  </NeonButton>
                )}
                <NeonButton ref={changeRef} type="button" variant="secondary" outline onClick={open} className="max-sm:min-h-11">
                  Change total
                </NeonButton>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 min-[26rem]:grid-cols-2">
              <NeonButton ref={scanRef} type="button" variant="secondary" size="3" onClick={onScan} className="max-sm:min-h-11">
                Scan a card
              </NeonButton>
              <NeonButton
                ref={payRef}
                type="button"
                size="3"
                aria-disabled={payHeld || undefined}
                className="max-sm:min-h-11"
                onClick={() => {
                  if (!payHeld) onPay();
                }}
              >
                {waiting ? "Waiting for prices" : `Pay ${formatDollars(totalCents)}`}
              </NeonButton>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
