import { useMutation, useQuery } from "convex/react";
import { useEffect, useId, useRef, useState } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { writeErrorMessage } from "@/app/collection/final/data/store";
import SyncButton from "@/app/collection/final/inventory/listing/SyncButton";
import { cardRowText, lastSyncedLine, SYNC_PANEL_COPY, syncSummary } from "../threadCopy";

/**
 * NEO-720 — the sync report's own panel on its thread: how the reported cards
 * stand now (read live, nothing stored), the failure sentence when the last
 * sync didn't finish, a Sync button for the set, and Withdraw while the report
 * is open and the crew has not written yet.
 */
export function SyncPanel({ id }: { id: string }) {
  const status = useQuery(api.syncReports.myStatus, { id });
  const thread = useQuery(api.requests.thread, { id });
  const request = thread?.request;
  const canWithdraw = request !== undefined && request.state === "open" && !request.crewReplied;
  // Marked fixed and no finished sync since: the next sync is what shows the cards landing.
  const fixedAwaitingSync = request?.kind === "sync" && request.awaiting === "syncToSee";
  if (!status) return null;

  const summary = syncSummary(status.cards, status.lastRunFailed);
  return (
    <div className="space-y-3 rounded-md border border-rule-strong px-3 py-2">
      <div className="space-y-1 [overflow-wrap:anywhere]">
        {fixedAwaitingSync && <p className="text-sm font-semibold text-neon-green-text">{SYNC_PANEL_COPY.fixedSyncToSee}</p>}
        {summary && <p className="text-sm text-ink">{summary}</p>}
        {status.failure && <p className="text-sm text-ink-2">{status.failure}</p>}
        {status.lastFinishedAt !== undefined && (
          <p className="text-xs text-ink-3">{lastSyncedLine(status.lastFinishedAt)}</p>
        )}
      </div>
      <SyncButton variantId={status.variantId} title={status.label} prominent />
      {status.cards.length > 0 && (
        <ul aria-label={SYNC_PANEL_COPY.cardsLabel} className="space-y-1">
          {status.cards.map((c) => (
            <li key={c.key} className="flex flex-wrap items-start gap-2">
              <p className="min-w-0 flex-1 text-sm text-ink-2 [overflow-wrap:anywhere]">
                {cardRowText(c, c.reason)}
              </p>
              <span
                className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${
                  c.state === "listed" ? "border-neon-green/60 text-neon-green-text" : "border-neon-blue/60 text-neon-blue-text"
                }`}
              >
                {c.state === "listed" ? SYNC_PANEL_COPY.listed : SYNC_PANEL_COPY.held}
              </span>
            </li>
          ))}
        </ul>
      )}
      {canWithdraw && <Withdraw id={id} />}
    </div>
  );
}

function Withdraw({ id }: { id: string }) {
  const withdraw = useMutation(api.syncReports.withdraw);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const askButton = useRef<HTMLButtonElement>(null);
  const questionId = useId();
  // The keyboard follows the question: onto "Keep it" (Enter never destroys by default), and back to the ask when kept.
  const opened = useRef(false);
  useEffect(() => {
    if (confirming) keepButton.current?.focus();
    else if (opened.current) askButton.current?.focus();
    opened.current = confirming;
  }, [confirming]);

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      // The request goes with it; the thread around this panel says so and takes the keyboard.
      await withdraw({ id: id as Id<"requests"> });
    } catch (err) {
      setProblem(writeErrorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      {confirming ? (
        <div
          role="group"
          aria-label={SYNC_PANEL_COPY.withdrawGroup}
          aria-describedby={questionId}
          className="space-y-2 rounded-md border border-neon-pink/50 p-2"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            // Escape answers the question, never the pane behind it.
            e.preventDefault();
            if (!busy) setConfirming(false);
          }}
        >
          <p id={questionId} className="text-sm text-ink">
            {SYNC_PANEL_COPY.withdrawQuestion}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <NeonButton
              ref={keepButton}
              type="button"
              variant="secondary"
              outline
              aria-disabled={busy || undefined}
              onClick={() => !busy && setConfirming(false)}
            >
              {SYNC_PANEL_COPY.keepIt}
            </NeonButton>
            <NeonButton type="button" variant="negative" aria-disabled={busy || undefined} onClick={() => void run()}>
              {busy ? SYNC_PANEL_COPY.withdrawing : SYNC_PANEL_COPY.withdrawIt}
            </NeonButton>
          </div>
        </div>
      ) : (
        <div className="flex justify-end">
          <NeonButton ref={askButton} type="button" variant="negative" outline onClick={() => setConfirming(true)}>
            {SYNC_PANEL_COPY.withdraw}
          </NeonButton>
        </div>
      )}
      {/* Mounted from the start, so a refusal is announced; empty, it hides itself. */}
      <p role="alert" className="text-sm text-neon-pink-text empty:hidden">
        {problem}
      </p>
    </div>
  );
}
