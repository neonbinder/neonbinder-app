import { useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import NeonButton from "@/components/modules/NeonButton";
import { serializeDrillPath } from "@/components/SetSelector/useDrillUrlState";
import { api } from "@/convex/_generated/api";
import { writeErrorMessage } from "@/app/collection/final/data/store";
import { problemCopyReadOnly } from "@/app/collection/final/inventory/listing/copy";
import { RequestThread, useComposer, type ComposerControls } from "@/app/requests/RequestThread";
import { PLATFORM_NAME } from "@/lib/marketplace/listing-copy";
import {
  ALSO_REPORTED_INK,
  alsoGroupLabel,
  alsoReportedSentence,
  collectorsReached,
  heldBackWords,
  reportSummary,
  syncReportWhen,
} from "./syncReportCopy";

/** What the server says too, said first here so the admin isn't sent to it. */
export const NOT_A_BUG_NEEDS_A_NOTE = "Add a note saying why it isn't a bug. The collector reads it.";

const OUTCOME = {
  fixed: { label: "Fixed", cls: "border-neon-green/60 text-neon-green-text" },
  notABug: { label: "Not a bug", cls: "border-rule-strong text-ink-2" },
  /** The collector closed it themselves: no resolution. */
  closed: { label: "Closed by the collector", cls: "border-rule-strong text-ink-2" },
} as const;

/** Not a bug and Mark fixed, beside Send: they take the reply box's words as the note. */
function CloseButtons({ onClose }: { onClose: (how: "fixed" | "notABug", c: ComposerControls) => void }) {
  const c = useComposer();
  return (
    <>
      <NeonButton type="button" variant="negative" outline aria-disabled={c.busy || undefined} onClick={() => onClose("notABug", c)}>
        Not a bug
      </NeonButton>
      <NeonButton type="button" variant="secondary" aria-disabled={c.busy || undefined} onClick={() => onClose("fixed", c)}>
        Mark fixed
      </NeonButton>
    </>
  );
}

/**
 * NEO-536 — one sync report, reviewed. A collector's set (one variant on one
 * listing platform) held cards back for a reason only the crew can fix: the
 * held cards by NB number and name with NB's reason, the sync's own detail
 * set apart (eBay's field name for `missingAspect`, the sync's sentence for
 * `rejected`; display-only, never NB data), NB's sentence when the sync
 * failed, when their set last listed cleanly, and who else reported it.
 *
 * NEO-720: the report is the request thread's panel (`RequestThread`, crew
 * side), so the thread's own heading names the report and the details sit
 * under it. The timeline is the collector's note and every message, and one
 * box below it does three things: Send replies, Mark fixed closes it (note
 * optional) and Not a bug closes it (note required, the collector reads it).
 * A close settles every open report on the set and platform, and its note
 * goes to every one of those collectors, each of whom sees their own cards
 * above it, so with others on the set the hint says so. A reply goes to this
 * collector alone unless the box under it is ticked. A closed report shows
 * how it closed and nothing to close with.
 */
export default function SyncReportReview({ reportId, onDone }: { reportId: string; onDone: () => void }) {
  const r = useQuery(api.syncReports.review, { id: reportId });
  const chain = useQuery(api.selectorOptions.getAncestorChain, r ? { id: r.variantId } : "skip");
  const close = useMutation(api.requests.crewClose);

  const heldId = useId();
  const [done, setDone] = useState<string | null>(null);

  // The thread's own heading takes the keyboard when the review opens: once, when it first mounts.
  const focused = useRef(false);
  const headingRef = useCallback((el: HTMLHeadingElement | null) => {
    if (!el || focused.current) return;
    focused.current = true;
    el.focus();
  }, []);
  // The buttons go once the report is closed: land on the outcome.
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done) outcome.current?.focus();
  }, [done]);

  if (r === undefined) return <p className="text-sm text-ink-3">Loading…</p>;
  if (r === null) {
    return <p className="text-sm text-ink-3">That report isn&apos;t there anymore. The collector may have withdrawn it.</p>;
  }
  const status = r.resolution ?? "closed";

  const platform = PLATFORM_NAME[r.platform];
  const reasons = problemCopyReadOnly(r.platform);
  const also = r.state === "open" ? alsoReportedSentence(r.alsoReportedBy) : null;
  // The close note goes to everyone who reported the set, not only this one.
  const toEveryone = r.alsoReportedBy > 0;
  const notKept = r.heldBack - r.cards.length - r.cardsGone;
  const setBuilderHref = chain && chain.length > 0
    ? `/catalog/set-builder?${serializeDrillPath(chain.map((c) => c._id))}`
    : "/catalog/set-builder";

  const closeAs = (how: "fixed" | "notABug", c: ComposerControls) => {
    const trimmed = c.draft.trim();
    if (how === "notABug" && !trimmed) {
      c.refuse(NOT_A_BUG_NEEDS_A_NOTE);
      return;
    }
    void c.run(async () => {
      const { closed } = await close({ id: r._id, resolution: how, ...(trimmed ? { body: trimmed } : {}) });
      const others = closed > 1 ? ` ${closed} reports on this set closed with it.` : "";
      c.clear();
      setDone(how === "fixed" ? `Marked fixed.${others}` : `Closed as not a bug.${others}`);
    });
  };

  const alsoGroup = r.state === "open" ? alsoGroupLabel(r.alsoReportedBy) : undefined;
  // Mark fixed and Not a bug sit beside Send and take the box's words as the note.
  const composerActions =
    r.state === "open" && !done ? <CloseButtons onClose={(how, c) => closeAs(how, c)} /> : undefined;
  const hint =
    r.state === "open" && !done
      ? toEveryone
        ? `Mark fixed and Not a bug send this note to ${collectorsReached(r.alsoReportedBy)} collectors. Each sees their own cards above it. Optional for Mark fixed. Not a bug needs one.`
        : "Optional for Mark fixed. Not a bug needs one: they read it."
      : undefined;

  // The report itself is the thread's panel: how it stands, the held cards, and where to fix it.
  const panel = (
    <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      <div className="space-y-1">
        <p className="text-xs text-ink-3">
          {platform}, {reportSummary(r.heldBack, r.failure !== undefined)}. Reported {syncReportWhen(r.reportedAt)}
          {r.lastUpdated > r.reportedAt ? `, refreshed ${syncReportWhen(r.lastUpdated)}` : ""}.
        </p>
        {also && <p className={`text-sm font-semibold ${ALSO_REPORTED_INK}`}>{also}</p>}
      </div>

      {r.state !== "open" && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
          <span className={`rounded-full border px-2 py-0.5 text-xs ${OUTCOME[status as keyof typeof OUTCOME].cls}`}>
            {OUTCOME[status as keyof typeof OUTCOME].label}
          </span>
          {r.closedAt !== undefined && <span>Closed {syncReportWhen(r.closedAt)}</span>}
        </p>
      )}

      {r.listedCleanlySince !== undefined && (
        <p className="rounded-md border border-neon-green/50 px-3 py-2 text-sm text-neon-green-text">
          Listed cleanly since {syncReportWhen(r.listedCleanlySince)}. Their last sync held none of these back.
        </p>
      )}

      <div className="space-y-2">
        {(r.cards.length > 0 || r.cardsGone > 0) && (
          <h4 id={heldId} className="text-sm font-semibold text-ink-2">
            Held back on {platform}
          </h4>
        )}
        {r.cards.length > 0 && (
          <ul className="space-y-1.5" aria-labelledby={heldId}>
            {r.cards.map((c) => (
              <li key={c.cardId} className="flex gap-3 rounded-md border border-rule-strong px-3 py-2">
                <span className="shrink-0 self-start rounded border border-field-rule px-1.5 py-0.5 text-xs font-semibold tabular-nums text-ink">
                  #{c.cardNumber}
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-sm text-ink [overflow-wrap:anywhere]">{c.cardLabel ?? "No name on this card"}</p>
                  <p className="text-xs text-ink-2">{reasons[c.reason]}</p>
                  {c.detail && (
                    <p className="border-l-2 border-neon-blue/60 pl-2 text-xs text-ink-2 [overflow-wrap:anywhere]">
                      <span className="text-ink-3">
                        {c.reason === "missingAspect" ? `${platform} asked for: ` : "The sync recorded: "}
                      </span>
                      “{c.detail}”
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {r.cardsGone > 0 && (
          <p className="text-xs text-ink-3">
            {r.cardsGone === 1
              ? "1 card in the report isn't in NeonBinder anymore."
              : `${r.cardsGone} cards in the report aren't in NeonBinder anymore.`}
          </p>
        )}
        {notKept > 0 && (
          <p className="text-xs text-ink-3">
            {notKept === 1 ? "1 more card was held back too" : `${notKept} more cards were held back too`}; the report keeps the first{" "}
            {r.cards.length + r.cardsGone}.
          </p>
        )}
      </div>

      {r.failure !== undefined && (
        <p className="rounded-md border border-notice-danger-rule bg-notice-danger-bg px-3 py-2 text-sm text-notice-danger-ink">
          {r.failure}
        </p>
      )}

      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <Link
          to={`/admin/sync-status?${new URLSearchParams({ owner: r.ownerId })}`}
          className="rounded-sm text-neon-blue-text underline underline-offset-2 focus-outline"
        >
          Open their Sync status
        </Link>
        <Link to={setBuilderHref} className="rounded-sm text-neon-blue-text underline underline-offset-2 focus-outline">
          Open the set builder
        </Link>
      </p>
    </div>
  );

  return (
    <div className="min-w-0 space-y-4 rounded-lg bg-raised p-4 shadow-offset [overflow-wrap:anywhere]">
      <RequestThread
        side="crew"
        id={r._id}
        panel={panel}
        headingRef={headingRef}
        replyLabel="Reply or closing note"
        placeholder="e.g. Relinked the card to the right listing. Sync again and it goes up."
        {...(composerActions ? { composerActions } : {})}
        {...(hint ? { composerHint: hint } : {})}
        {...(alsoGroup ? { alsoGroupLabel: alsoGroup } : {})}
      />
      {/* Mounted from the start, so the outcome is announced; under the box the close came from. */}
      <div role="status" ref={outcome} tabIndex={-1} className="rounded-md focus-outline empty:hidden">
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
}
