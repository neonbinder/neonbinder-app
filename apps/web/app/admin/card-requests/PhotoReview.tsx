import { useMutation, useQuery } from "convex/react";
import { useEffect, useId, useRef, useState } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { Textarea } from "@/components/primitives/Textarea";
import { api } from "@/convex/_generated/api";
import { writeErrorMessage } from "@/app/collection/final/data/store";
import { RequestThread } from "@/app/requests/RequestThread";
import { PhotoFrame, SuggestedSides } from "@/app/requests/panels/SuggestedPhotos";

/**
 * NEO-381 — one collector's stock photo suggestion, reviewed the way a card
 * or set request is (`RequestReview`): what they suggested beside the card's
 * stock photo now (the one approving replaces, side by side), then the
 * request's thread with the decision as its panel. Approve puts each made
 * side live on the card; Decline deletes the suggestion, with an optional
 * note the collector reads in the thread.
 *
 * A side is made in the background after the collector sends it. While one
 * is still being made, Approve waits (`stillMaking` on the server too). A
 * side that didn't come out is shown as such; Approve takes the sides that
 * did, and with none left only Decline is live (its line says the collector
 * can suggest again). Decline asks first, inline, as the collector's Withdraw
 * does: Keep takes the keyboard, Escape keeps. Every photo opens full size in
 * a new tab, as a card request's photos do.
 */
export default function PhotoReview({ requestId, onDone }: { requestId: string; onDone: () => void }) {
  const r = useQuery(api.catalogPhotos.review, { requestId });
  const approve = useMutation(api.catalogPhotos.approve);
  const decline = useMutation(api.catalogPhotos.decline);

  const heading = useRef<HTMLHeadingElement>(null);
  const suggestedId = useId();
  const currentId = useId();
  /** Why Approve waits, or that it no longer does: Approve's description. */
  const approveStateId = useId();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Decline's inline confirm. The keyboard follows the question: onto Keep, and back to Decline when kept.
  const [confirmingDecline, setConfirmingDecline] = useState(false);
  const keepButton = useRef<HTMLButtonElement>(null);
  const declineAsk = useRef<HTMLButtonElement>(null);
  const declineQuestionId = useId();
  const askedDecline = useRef(false);
  useEffect(() => {
    if (confirmingDecline) keepButton.current?.focus();
    else if (askedDecline.current) declineAsk.current?.focus();
    askedDecline.current = confirmingDecline;
  }, [confirmingDecline]);

  const loaded = r !== undefined;
  const making = !!r && r.sides.some((s) => s.status === "pending");
  // A side seen being made in this session, so its arrival can be said.
  const [sawMaking, setSawMaking] = useState(false);
  if (making && !sawMaking) setSawMaking(true);
  useEffect(() => {
    if (loaded) heading.current?.focus();
  }, [loaded]);
  // The buttons go with the decision: land on the outcome.
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done) outcome.current?.focus();
  }, [done]);

  if (r === undefined) return <p className="text-sm text-ink-3">Loading…</p>;
  if (r === null) return <p className="text-sm text-ink-3">That request isn&apos;t there anymore.</p>;

  const ready = r.sides.filter((s) => s.status === "submitted").length;
  const approveState = making
    ? "Still making their photo…"
    : ready === 0
      ? "Their photo didn't come out. Decline it and they can suggest again."
      : sawMaking
        ? "Ready to approve."
        : "";
  const waiting = r.status === "waiting";
  const noteArg = note.trim() ? { note: note.trim() } : {};

  const act = async (what: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      setDone(await what());
    } catch (err) {
      setProblem(writeErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const current = (["front", "back"] as const).flatMap((side) => {
    const photo = r.current[side];
    return photo ? [{ side, photo }] : [];
  });

  const panel = (
    <div className="space-y-5">
      {waiting && (
        <div className="space-y-3">
          <Textarea
            label="Note to the collector (optional)"
            placeholder="Thanks, that's a sharp scan…"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          {confirmingDecline ? (
            <div
              role="group"
              aria-labelledby={declineQuestionId}
              className="space-y-2 rounded-md border border-notice-danger-rule p-2"
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                // Escape answers the question, never the page around it.
                e.preventDefault();
                if (!busy) setConfirmingDecline(false);
              }}
            >
              <p id={declineQuestionId} className="text-sm text-ink">
                Decline and delete the suggested photo?
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <NeonButton
                  ref={keepButton}
                  type="button"
                  variant="secondary"
                  outline
                  className="max-sm:min-h-11"
                  aria-disabled={busy || undefined}
                  onClick={() => !busy && setConfirmingDecline(false)}
                >
                  Keep
                </NeonButton>
                <NeonButton
                  type="button"
                  variant="negative"
                  className="max-sm:min-h-11"
                  aria-disabled={busy || undefined}
                  onClick={() =>
                    void act(async () => {
                      await decline({ requestId: r.requestId, ...noteArg });
                      // Decided: the confirm goes with the buttons, and the outcome takes the keyboard.
                      askedDecline.current = false;
                      setConfirmingDecline(false);
                      return "Declined. Their photo stays on their copy.";
                    })
                  }
                >
                  {busy ? "Declining…" : "Decline"}
                </NeonButton>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap justify-end gap-2">
              <NeonButton
                ref={declineAsk}
                type="button"
                variant="negative"
                outline
                className="max-sm:min-h-11"
                aria-disabled={busy || undefined}
                onClick={() => !busy && setConfirmingDecline(true)}
              >
                Decline
              </NeonButton>
              <NeonButton
                type="button"
                variant="primary"
                className="max-sm:min-h-11"
                aria-disabled={busy || making || ready === 0 || undefined}
                aria-describedby={approveStateId}
                onClick={() =>
                  !making &&
                  ready > 0 &&
                  void act(async () => {
                    const { sides } = await approve({ requestId: r.requestId, ...noteArg });
                    return sides === 1
                      ? "Added. It's the card's stock photo now."
                      : "Added. Both sides are the card's stock photo now.";
                  })
                }
              >
                Approve
              </NeonButton>
            </div>
          )}
          {/* Mounted with the buttons, so a screen reader hears Approve's wait end. */}
          <p id={approveStateId} role="status" className="text-right text-xs text-ink-3">
            {approveState}
          </p>
        </div>
      )}

      {r.status === "closed" && (
        <p className="text-sm text-ink-2">The collector closed this request. Nothing left to decide.</p>
      )}

      {/* Mounted from the start so it is announced; empty, it hides itself. */}
      <p role="alert" className="text-sm text-neon-pink-text empty:hidden">
        {problem}
      </p>
      {/* Mounted from the start, so the outcome is announced. */}
      <div role="status" ref={outcome} tabIndex={-1} className="rounded-md focus-outline">
        {done && (
          <div className="flex flex-wrap items-center gap-3 text-sm text-neon-green-text">
            <span className="flex-1">{done}</span>
            <NeonButton type="button" variant="secondary" outline onClick={onDone}>
              Back to the list
            </NeonButton>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="space-y-5 rounded-lg bg-raised p-4 shadow-offset">
      <div className="space-y-1">
        <h3
          ref={heading}
          tabIndex={-1}
          className="text-lg font-semibold text-ink [overflow-wrap:anywhere] focus:outline-none"
        >
          Photo: {r.label}
        </h3>
        <p className="text-xs text-ink-3">
          Suggested {new Date(r.requestedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
          {r.card === null ? " · that card isn't in the catalog anymore" : ""}
        </p>
      </div>

      {/* Side by side on a phone too: the suggestion beside the stock photo it would replace. */}
      <div className="flex flex-wrap gap-x-4 gap-y-5 sm:gap-x-8">
        <section aria-labelledby={suggestedId} className="space-y-2">
          <h4 id={suggestedId} className="text-sm font-semibold text-ink-2">
            {r.status === "added" ? "Their photo, now the stock photo" : "Suggested"}
          </h4>
          {r.sides.length > 0 ? (
            <SuggestedSides sides={r.sides} altPrefix="Suggested" label="Suggested sides" accent />
          ) : (
            <p className="text-sm text-ink-3">{r.status === "declined" ? "Deleted when it was declined." : "Their photo didn't come out."}</p>
          )}
        </section>
        {r.status !== "added" && (
          <section aria-labelledby={currentId} className="space-y-2">
            <h4 id={currentId} className="text-sm font-semibold text-ink-2">
              Stock photo now
            </h4>
            {current.length > 0 ? (
              <ul aria-label="Stock photo sides" className="flex flex-wrap gap-3">
                {current.map(({ side, photo }) => (
                  <li key={side}>
                    <PhotoFrame side={side} alt={`Stock ${side} now`} photo={photo} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-3">None yet.</p>
            )}
          </section>
        )}
      </div>

      <RequestThread side="crew" id={r.requestId} panel={panel} />
    </div>
  );
}
