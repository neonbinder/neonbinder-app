import * as Sentry from "@sentry/react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api } from "@/convex/_generated/api";
import { setLabel, variantLabel, cardSubject } from "@/app/collection/final/data/labels";
import { writeErrorMessage } from "@/app/collection/final/data/store";
import { PhotoFrame } from "@/app/requests/panels/SuggestedPhotos";
import NeonButton from "@/components/modules/NeonButton";
import { variantWords } from "@/lib/collection/variant-words";
import { useDocumentTitle } from "@/src/hooks/useDocumentTitle";

/**
 * /catalog/reference-scans?checklist=<id> — NEO-939. The front scans NB matches
 * one checklist's cards against, and the switch that stops NB using them. The
 * functions behind it are requireAdmin server-side. Nothing here says whose
 * scan is whose.
 *
 * The checklist is in the URL, and is reached from "See matching scans" on the
 * Set Builder's card list; there is no picker here.
 *
 * The server leaves out a scan whose copy or photo has since gone, so a page
 * can come back short (or empty) with more behind it: the list keeps loading
 * until it holds what was asked for, or there is no more.
 *
 * The h1 lives in the section layout, so this heads its content with an h2.
 */

type Summary = NonNullable<FunctionReturnType<typeof api.matchReferences.checklistReferenceSummary>>;
type Scan = FunctionReturnType<typeof api.matchReferences.listChecklistReferences>["page"][number];

/** Scans asked for at a time. */
export const PAGE_SIZE = 24;

/** Why NB trusts a scan, by its tier (`MATCH_REFERENCE_TIER`). */
const TRUST: Record<Scan["tier"], string> = {
  1: "NB matched it and the collector kept it",
  2: "Scanned with this version already picked",
  3: "A collector picked this version",
  4: "Version read off the card",
};

export default function AdminReferenceScansPage() {
  useDocumentTitle("Reference Scans · Admin");
  const [params] = useSearchParams();
  const checklistId = params.get("checklist")?.trim() ?? "";
  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-semibold">Reference Scans</h2>
      {checklistId ? (
        <Sentry.ErrorBoundary key={checklistId} fallback={({ resetError }) => <LoadFailed onRetry={resetError} />}>
          <Checklist checklistId={checklistId} />
        </Sentry.ErrorBoundary>
      ) : (
        <NoChecklist message="No checklist picked. Open one in the Set Builder and press See matching scans." />
      )}
    </div>
  );
}

function NoChecklist({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-md border border-dashed border-rule-strong p-4">
      <p className="text-sm text-ink-2">{message}</p>
      <NeonButton asChild variant="secondary" outline className="max-sm:min-h-11">
        <Link to="/catalog/set-builder">Find a checklist</Link>
      </NeonButton>
    </div>
  );
}

function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3">
      <p role="alert" className="text-sm text-notice-danger-ink">
        Couldn&apos;t load these scans.
      </p>
      <NeonButton type="button" variant="secondary" outline className="max-sm:min-h-11" onClick={onRetry}>
        Try again
      </NeonButton>
    </div>
  );
}

function Loading() {
  return (
    <p role="status" className="text-sm text-ink-3">
      Loading scans…
    </p>
  );
}

function Checklist({ checklistId }: { checklistId: string }) {
  const summary = useQuery(api.matchReferences.checklistReferenceSummary, { checklistId });
  if (summary === undefined) return <Loading />;
  // A row that is neither in a set nor a version of one is not a checklist.
  if (summary === null || (!summary.set && !summary.variant)) {
    return <NoChecklist message="That checklist isn't in the catalog." />;
  }
  return <Scans summary={summary} />;
}

/** "2024 Topps Chrome Gold Refractor", said as the collection says it. */
function checklistTitle({ set, variant }: Summary): string {
  const version = variant
    ? variantLabel(variantWords({ ...variant, insertName: variant.insert?.name ?? null }))
    : "";
  return [set ? setLabel(set) : "", version].filter(Boolean).join(" ");
}

/** "#13 Elly De La Cruz, Sliding variation". */
function cardName({ card }: Scan): string {
  const name = [`#${card.cardNumber}`, cardSubject(card)].filter(Boolean).join(" ");
  return card.cardVariation ? `${name}, ${card.cardVariation} variation` : name;
}

function Scans({ summary }: { summary: Summary }) {
  const { checklistId, stoppedAt } = summary;
  const { results, status, loadMore } = usePaginatedQuery(
    api.matchReferences.listChecklistReferences,
    { checklistId },
    { initialNumItems: PAGE_SIZE },
  );
  const [wanted, setWanted] = useState(PAGE_SIZE);
  const exhausted = status === "Exhausted";
  const filling = !exhausted && (status !== "CanLoadMore" || results.length < wanted);
  useEffect(() => {
    if (status === "CanLoadMore" && results.length < wanted) loadMore(PAGE_SIZE);
  }, [status, results.length, wanted, loadMore]);
  // How many scans were listed at the last press of "Show more scans".
  const [shownBefore, setShownBefore] = useState<number | null>(null);
  const arrived = shownBefore === null || filling ? null : Math.max(0, results.length - shownBefore);
  const arrivedWords =
    arrived === null
      ? ""
      : arrived === 0
        ? "No more scans."
        : arrived === 1
          ? "1 more scan added."
          : `${arrived} more scans added.`;

  // The last page takes "Show more scans" away: the keyboard stays on the scans.
  const listRef = useRef<HTMLDivElement>(null);
  const moreRef = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button) listRef.current?.focus({ preventScroll: true });
    };
  }, []);

  const stop = useMutation(api.matchReferences.stopChecklistReferences);
  const resume = useMutation(api.matchReferences.resumeChecklistReferences);
  const [saving, setSaving] = useState<"stop" | "resume" | null>(null);
  const [problem, setProblem] = useState("");
  const stopped = stoppedAt !== null;
  const toggle = async () => {
    if (saving) return;
    const action = stopped ? "resume" : "stop";
    setSaving(action);
    setProblem("");
    try {
      await (action === "stop" ? stop : resume)({ checklistId });
    } catch (error) {
      const failed = action === "stop" ? "Couldn't stop these scans." : "Couldn't start these scans again.";
      setProblem(`${failed} ${writeErrorMessage(error)}`);
    } finally {
      setSaving(null);
    }
  };

  // Once every page is in, the list itself is the count: the summary's also
  // counts scans whose photo has since gone.
  const count = exhausted ? results.length : summary.total;
  const over = !exhausted && summary.truncated;
  const state = stopped
    ? `Stopped ${new Date(stoppedAt).toLocaleDateString([], { dateStyle: "medium" })}. NB isn't using any scans from this checklist.`
    : count === 0
      ? "NB isn't using any scans from this checklist yet."
      : `NB is using ${over ? "more than " : ""}${count} ${count === 1 && !over ? "scan" : "scans"} to match cards.`;
  const stopping = saving ? saving === "stop" : !stopped;
  const sport = summary.set?.sport?.name;

  return (
    <div className="space-y-6">
      {/* gap, not space-y: the empty alert line takes no room. */}
      <section className="flex flex-col items-stretch gap-3 rounded-lg bg-raised p-4 shadow-offset">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-xl font-semibold text-ink wrap-anywhere">{checklistTitle(summary)}</h3>
            {sport && <p className="text-sm text-ink-3">{sport}</p>}
          </div>
          <NeonButton
            type="button"
            variant={stopping ? "negative" : "primary"}
            className="max-sm:min-h-11"
            aria-disabled={saving ? true : undefined}
            onClick={() => void toggle()}
          >
            {saving === "stop"
              ? "Stopping…"
              : saving === "resume"
                ? "Starting…"
                : stopped
                  ? "Start using scans again"
                  : "Stop using scans"}
          </NeonButton>
        </div>
        <p
          role="status"
          className={
            stopped
              ? "rounded-md border border-notice-warn-rule bg-notice-warn-bg px-3 py-2 text-sm text-notice-warn-ink"
              : "text-sm text-ink-2"
          }
        >
          {state}
        </p>
        <p role="alert" className="text-sm text-notice-danger-ink empty:hidden">
          {problem}
        </p>
      </section>

      <div
        ref={listRef}
        tabIndex={-1}
        role="group"
        aria-label="Front scans"
        className="space-y-6 rounded-md focus-outline"
      >
        {status === "LoadingFirstPage" && <Loading />}
        {results.length > 0 && (
          // ph-no-capture: session recordings never hold other collectors' photo links.
          <ul aria-label="Front scans" className="ph-no-capture grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]">
            {results.map((scan, i) => (
              // Every frame here is a front, so its "Front" caption is left off.
              <li key={scan.referenceId} className="flex min-w-0 flex-col items-start gap-1 [&_figcaption]:hidden">
                <PhotoFrame
                  side="front"
                  lazy
                  // Two scans can be of one card, so each link's name carries its place.
                  alt={`Scan ${i + 1}, ${cardName(scan)}`}
                  photo={{ imageUrl: scan.imageUrl, thumbUrl: scan.thumbUrl }}
                />
                <p className="max-w-full text-sm font-medium text-ink wrap-anywhere">{cardName(scan)}</p>
                <p className="max-w-full text-xs text-ink-3">{TRUST[scan.tier]}</p>
              </li>
            ))}
          </ul>
        )}
        {status !== "LoadingFirstPage" && !exhausted && (
          <NeonButton
            ref={moreRef}
            type="button"
            variant="secondary"
            outline
            className="max-sm:min-h-11"
            aria-disabled={filling || undefined}
            aria-busy={filling || undefined}
            onClick={() => {
              if (filling) return;
              setShownBefore(results.length);
              setWanted(results.length + PAGE_SIZE);
            }}
          >
            {filling ? "Loading more…" : "Show more scans"}
          </NeonButton>
        )}
        {/* There from the first press, so what it then says is announced. */}
        {shownBefore !== null && (
          <p role="status" className="text-sm text-ink-3 empty:sr-only">
            {arrivedWords}
          </p>
        )}
      </div>
    </div>
  );
}
