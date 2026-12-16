import { useEffect, useRef } from "react";
import { CheckCircleIcon } from "@heroicons/react/24/solid";
import NeonButton from "@/components/modules/NeonButton";
import { formatDollars, type Receipt as ReceiptData } from "./useSaleStack";

const NEON = { fontFamily: "'Neon', sans-serif" } as const;

/** What `cartStatus` says about the recorded sale (undefined while it loads). */
export type LiveStatus = "pending" | "paid" | "gone" | undefined;

/** The status line, and whether the buyer must go back to their stack. */
export function receiptStatus(receipt: ReceiptData, live: LiveStatus): { text: string; backToStack: boolean } | null {
  switch (receipt.answer) {
    case "none":
      return null;
    case "sending":
      return { text: "Sending to the seller…", backToStack: false };
    case "too_many_waiting":
      return { text: "The seller has a lot waiting. Show them this screen.", backToStack: false };
    case "prices_changed":
      return { text: "Prices changed, check your stack", backToStack: true };
    case "failed":
      return { text: "Couldn't send this to the seller. Check your stack.", backToStack: true };
    case "pending":
    case "paid": {
      const state = live ?? receipt.answer;
      if (state === "paid") return { text: "The seller has it", backToStack: false };
      if (state === "gone") return { text: "The seller didn't confirm this in time", backToStack: false };
      return { text: "Show the seller this screen", backToStack: false };
    }
  }
}

/**
 * The receipt, its own view (`?view=paid`): a check, "Paid $35", what was in
 * the stack and where the seller stands. It is read from what the pay tap
 * stored, so a refresh brings it back. "Start a new stack" clears everything.
 */
export default function Receipt({
  receipt,
  live,
  onBackToStack,
  onStartNew,
}: {
  receipt: ReceiptData;
  live: LiveStatus;
  onBackToStack: () => void;
  onStartNew: () => void;
}) {
  const status = receiptStatus(receipt, live);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // A new view: the keyboard and a screen reader start at its heading.
  useEffect(() => headingRef.current?.focus(), []);

  return (
    <div className="space-y-6 px-4 py-6">
      <div className="flex flex-col items-center gap-2 text-center">
        <CheckCircleIcon aria-hidden="true" className="size-14 text-neon-green-text" />
        <h1 ref={headingRef} tabIndex={-1} className="text-4xl text-ink outline-none" style={NEON}>
          Paid {formatDollars(receipt.cents)}
        </h1>
        {receipt.orderNo && (
          <p className="text-ink-2">
            Order code
            <span className="block text-5xl tracking-widest text-ink" style={NEON}>
              {receipt.orderNo}
            </span>
          </p>
        )}
        {/* Always mounted, so a change of words is announced. */}
        <p role="status" className="min-h-6 text-ink-2">
          {status?.text}
        </p>
      </div>

      {receipt.lines.length > 0 && (
        <ul className="divide-y divide-rule rounded-lg border border-panel-rule bg-panel shadow-offset">
          {receipt.lines.map((line) => (
            <li key={line.key} className="flex items-start gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold wrap-anywhere text-ink">
                  {line.label}
                  {line.quantity > 1 && <span className="ml-2 text-neon-blue-text">×{line.quantity}</span>}
                </p>
                {line.detail && <p className="text-sm wrap-anywhere text-ink-2">{line.detail}</p>}
              </div>
              <p className="shrink-0 text-lg tabular-nums text-ink" style={NEON}>
                {formatDollars(line.cents)}
              </p>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap justify-center gap-3">
        {status?.backToStack && (
          <NeonButton type="button" variant="secondary" onClick={onBackToStack} className="max-sm:min-h-11">
            Back to the stack
          </NeonButton>
        )}
        <NeonButton type="button" onClick={onStartNew} className="max-sm:min-h-11">
          Start a new stack
        </NeonButton>
      </div>
    </div>
  );
}
