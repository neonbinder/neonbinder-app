import { useMutation, useQuery } from "convex/react";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import NeonButton from "@/components/modules/NeonButton";
import { api } from "@/convex/_generated/api";
import { SkeletonBars } from "@/app/collection/final/catalog/Skeleton";
import { writeErrorMessage } from "@/app/collection/final/data/store";
import { everySideFailed, SuggestedSides } from "./SuggestedPhotos";

/**
 * NEO-381 — a stock photo suggestion's own panel on the collector's thread:
 * the photo they suggested (each side as it is made, or that it didn't come
 * out), a link to the card once it is the stock photo, and Withdraw while it
 * waits, behind a confirm. The crew's note reads as a message in the thread
 * and the status as the thread's pill, so neither is repeated here. A
 * declined suggestion's files are gone; their copy's own photo never moves.
 * A waiting one whose every side failed says what to do next.
 *
 * `onWithdrawing` is told as Withdraw goes out (true) and if it is refused
 * (false), so the page can word the thread's gone line for a withdrawal.
 */
export function PhotoPanel({ id, onWithdrawing }: { id: string; onWithdrawing?: (withdrawing: boolean) => void }) {
  const s = useQuery(api.catalogPhotos.suggestion, { requestId: id });
  const withdraw = useMutation(api.catalogPhotos.withdraw);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const askButton = useRef<HTMLButtonElement>(null);
  const warningId = useId();
  // The keyboard follows the question: onto "Keep it" (Enter never destroys by default), and back to the ask when kept.
  const opened = useRef(false);
  useEffect(() => {
    if (confirming) keepButton.current?.focus();
    else if (opened.current) askButton.current?.focus();
    opened.current = confirming;
  }, [confirming]);

  if (s === undefined) return <SkeletonBars rows={2} />;
  if (s === null) return null;

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      // The request goes with it; the thread around this panel says so and takes the keyboard.
      // Said before the write: the thread hears it is gone before the write's answer lands.
      onWithdrawing?.(true);
      await withdraw({ requestId: s.requestId });
    } catch (err) {
      onWithdrawing?.(false);
      setProblem(writeErrorMessage(err));
      setBusy(false);
    }
  };

  const seeIt =
    s.status === "added" ? `/collection?${new URLSearchParams({ tab: "checklists", card: s.cardId })}` : null;

  return (
    <div className="space-y-3 rounded-md border border-rule-strong px-3 py-2">
      {s.sides.length > 0 ? (
        <SuggestedSides sides={s.sides} altPrefix="Your suggested" label="Your suggested photo" />
      ) : (
        s.status === "declined" && <p className="text-xs text-ink-3">Your copy keeps its photo.</p>
      )}
      {s.status === "waiting" && (
        <p role="status" className="text-sm text-ink-2 empty:hidden">
          {everySideFailed(s.sides) ? "This one didn't come out on our end. Withdraw it and suggest again." : null}
        </p>
      )}
      {seeIt && (
        <Link
          to={seeIt}
          className="inline-flex min-h-6 items-center rounded-sm text-sm text-neon-blue-text max-sm:min-h-11 underline underline-offset-2 focus-outline"
        >
          See it in your binder
        </Link>
      )}
      {s.status === "waiting" &&
        (confirming ? (
          <div
            role="group"
            aria-label="Withdraw this photo suggestion?"
            aria-describedby={warningId}
            className="space-y-2 rounded-md border border-notice-danger-rule p-2"
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              // Escape answers the question, never the dialog behind it.
              e.preventDefault();
              if (!busy) setConfirming(false);
            }}
          >
            <p id={warningId} className="text-sm text-ink">
              Withdraw this photo suggestion? Your copy keeps its photo. This can&apos;t be undone.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <NeonButton
                ref={keepButton}
                type="button"
                variant="secondary"
                outline
                className="max-sm:min-h-11"
                onClick={() => !busy && setConfirming(false)}
                aria-disabled={busy || undefined}
              >
                Keep it
              </NeonButton>
              <NeonButton
                type="button"
                variant="negative"
                className="max-sm:min-h-11"
                onClick={() => void run()}
                aria-disabled={busy || undefined}
              >
                {busy ? "Withdrawing…" : "Withdraw"}
              </NeonButton>
            </div>
          </div>
        ) : (
          <div className="flex justify-end">
            <NeonButton
              ref={askButton}
              type="button"
              variant="negative"
              outline
              className="max-sm:min-h-11"
              aria-label="Withdraw photo suggestion"
              onClick={() => setConfirming(true)}
            >
              Withdraw
            </NeonButton>
          </div>
        ))}
      {/* Mounted from the start so it is announced; empty, it hides itself. */}
      <p role="alert" className="text-sm text-neon-pink-text empty:hidden">
        {problem}
      </p>
    </div>
  );
}
