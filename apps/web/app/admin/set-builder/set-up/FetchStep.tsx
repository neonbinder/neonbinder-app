import { useEffect, useMemo, useRef } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { SITE_TO_SIDE, CHECKLIST_SITES } from "@/convex/lib/marketplacePause";
import { attachedSidesOf } from "@/convex/marketplaceResolvability";
import type { PlatformSide } from "@/convex/platformSlots";
import NeonButton from "@/components/modules/NeonButton";
import FetchLedger, {
  cardsText,
  fetchHeading,
  type FetchLedgerCell,
  type FetchLedgerLine,
  type FetchLedgerStatus,
} from "@/components/SetUp/FetchLedger";
import { StepFooter } from "@/components/SetUp/footer-host";
import { useFetchStatus, type FetchLine } from "@/components/SetUp/setUpApi";
import type { SetUpFetchDriver } from "@/components/SetUp/useSetUpFetchDriver";
import type { SetUpStepProps } from "./step-types";

/**
 * Step 2: the one fetch from each marketplace. A line per insert or parallel
 * (and the Base, once it is mapped), each asked of its marketplace one after
 * the other. Every later step reads what this pass stored, so nothing past
 * here goes back to a marketplace. A failed line is retried on its own, and once the
 * first pass is over with any line failed the footer's button is **Retry all** (every
 * failed line, one after the other); Next is back only when every line has loaded.
 *
 * The lines are the server's (`marketplaceFetchCache.statusForSet`). NEO-691:
 * the requests are not made here. The wizard's driver (`useSetUpFetchDriver`)
 * asks each marketplace for its lists as soon as the wizard opens and goes on
 * while the admin moves between steps; this step draws what it has done and
 * hands Retry back to it.
 */

function sideText(status: FetchLedgerStatus, line: FetchLine): string {
  switch (status) {
    case "waiting":
      return "Waiting";
    case "fetching":
      return "Fetching…";
    case "fetched":
      return cardsText(line.rowCount ?? 0);
    case "failed":
      return "Didn't answer";
    case "skipped":
      return "Skipped";
  }
}

export default function FetchStep({ setId, facts, go, driver }: SetUpStepProps & { driver: SetUpFetchDriver }) {
  const status = useFetchStatus(setId);
  // The Base's own ancestor chain says which marketplaces the set is linked to.
  const baseChain = useQuery(api.selectorOptions.getAncestorChain, facts.base ? { id: facts.base._id } : "skip");
  const pausedSites = useQuery(api.marketplacePause.getPausedPlatforms, {});
  const pausedSides = useMemo(() => {
    const out = new Set<PlatformSide>();
    for (const site of CHECKLIST_SITES) {
      const side = SITE_TO_SIDE[site];
      if (side !== undefined && Array.isArray(pausedSites) && pausedSites.includes(site)) out.add(side);
    }
    return out;
  }, [pausedSites]);

  const { listsState, retryingAll, askAgain, enter, retry, retryAll, shown } = driver;
  // Every arrival at this step asks again, once (the ref keeps StrictMode's second effect run from doubling it).
  const entered = useRef(false);
  useEffect(() => {
    if (entered.current) return;
    entered.current = true;
    enter();
  }, [enter]);
  const checklistLines = (status?.lines ?? []).filter((line) => line.kind === "checklist");

  const ledger: FetchLedgerLine[] = checklistLines.map((line) => {
    const state = shown(line);
    const cell: FetchLedgerCell = {
      status: state,
      text: sideText(state, line),
      onRetry: state === "failed" ? () => retry(line.cacheId) : undefined,
    };
    return { key: line.cacheId, name: line.label, ...(line.side === "bsc" ? { bsc: cell } : { sl: cell }) };
  });
  const states = checklistLines.map(shown);
  const failed = states.filter((s) => s === "failed").length;
  const running = listsState === "running" || retryingAll || states.some((s) => s === "waiting" || s === "fetching");
  // The first pass is over and something did not load: the footer retries instead of moving on.
  const needsRetry = !running && (failed > 0 || listsState === "failed");
  const done = states.filter((s) => s === "fetched").length;

  // The Base's request is known only after Map Base, which fetches it. A side
  // that is paused, or that the set has no link on, says so instead of waiting.
  const baseHasLine = !!facts.base && checklistLines.some((line) => line.variantTypeId === facts.base?._id);
  if (facts.base && !facts.baseMapped && !baseHasLine) {
    const pendingSide = (side: PlatformSide): FetchLedgerCell => {
      if (pausedSides.has(side)) return { status: "skipped", text: "Paused" };
      // Until the chain answers, nothing is known: the line waits like the others.
      if (baseChain !== undefined && !attachedSidesOf(baseChain).includes(side)) {
        return { status: "skipped", text: "No link" };
      }
      return { status: "waiting", text: "After Map Base" };
    };
    ledger.unshift({ key: "base-after-map", name: "Base", bsc: pendingSide("bsc"), sl: pendingSide("sportlots") });
  }

  const heading =
    checklistLines.length === 0
      ? running
        ? "Fetching…"
        : "Nothing to fetch"
      : fetchHeading({ running, failed, done, total: checklistLines.length });

  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus:outline-none">
        Fetch from marketplaces
      </h2>
      {needsRetry && (
        <p
          role="alert"
          className="rounded-md border border-notice-warn-rule bg-notice-warn-bg px-3 py-2 text-sm text-notice-warn-ink"
        >
          {failed > 0
            ? `${failed === 1 ? "1 line didn't answer." : `${failed} lines didn't answer.`} Press Retry all to ask again.`
            : "The marketplaces didn't answer. Press Retry all to ask again."}
        </p>
      )}
      <FetchLedger heading={heading} lines={ledger}>
        {listsState === "failed" && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <NeonButton variant="secondary" outline size="1" aria-label="Ask the marketplaces again" onClick={askAgain}>
              Try again
            </NeonButton>
          </div>
        )}
      </FetchLedger>
      <StepFooter
        nextLabel={needsRetry ? "Retry all" : "Next"}
        onNext={needsRetry ? retryAll : go.next}
        held={running}
        reason="Fetching from the marketplaces…"
      />
    </div>
  );
}
