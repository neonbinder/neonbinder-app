import { lazy, Suspense, useContext, useEffect, useRef, useState } from "react";
import { useRealCrew } from "@/app/dashboard/real/useCrewDesk";
import { CrewProvider, type Crew } from "@/app/dashboard/screen/crew";
import { FixedByCrew, fixedOf, SyncActionHost, type FixedLatch } from "@/app/dashboard/screen/CrewFixed";
import ReportToCrew from "@/app/dashboard/screen/ReportToCrew";
import { LiveLine } from "@/components/modules/RunLedger";
import { SkeletonBars } from "../../catalog/Skeleton";
import { CollectionStoreContext, useListing, type ListingExtension } from "../../data/store";
import type { EbaySetupView, ListingPlatform, SyncStatus } from "../../data/types";
import { usePageApi } from "../../pageApi";
import SyncStatusScreen, { type SyncStatusScreenProps } from "./SyncStatusScreen";
import { useRunLine } from "./SyncStatusView";
import { groupBySet, hasError } from "./syncBySet";
import { takeSyncStatusArrival } from "./ListingGate";

// NEO-759: the demo's fake data stays out of the real tab's chunk.
const SyncStatusDemo = lazy(() => import("./SyncStatusDemo"));

/**
 * NEO-370 Rev 4 — Inventory → Sync status (`/inventory?tab=sync`), read live:
 * what Sync on a checklist sets going, what the next round will send, how many
 * cards are listed on each marketplace and how each set's last sync went
 * (NEO-759, `SyncStatusScreen`). A card in an error opens its panel over this
 * tab (`detail=` on the same URL: Back closes it and focus returns to the
 * link), and an error carries the dashboard's own "Report to our crew".
 *
 * One polite line says each step of a run as it lands and how the run ended
 * (NEO-415), so a collector who pressed Sync and came here hears it land. The
 * queue coming and going is not announced: it churns.
 *
 * Arriving by "See what's syncing" (NEO-370), the keyboard lands on the
 * first heading once the status is drawn (or on the empty line, when nothing
 * has synced yet), since the link it came from is gone. The demo has no such
 * link, so it has no arrival.
 *
 * A store with no listing (the demo) draws the same screen on fake data
 * (`SyncStatusDemo`) where its capabilities say so, and otherwise the page
 * leaves the tab out.
 */
export default function SyncStatusTab() {
  const listing = useListing();
  // Not `useCapabilities`: a tab drawn outside a store (a test's) simply has no demo screen.
  const demo = useContext(CollectionStoreContext)?.capabilities.syncStatus === true;
  if (listing) return <Status listing={listing} />;
  if (!demo) return null;
  return (
    <Suspense fallback={<SkeletonBars rows={5} />}>
      <SyncStatusDemo />
    </Suspense>
  );
}

/** A store without eBay has no setup to read. */
const noEbaySetup = (): EbaySetupView | undefined => undefined;

/** NEO-415 — eBay connected but its setup unfinished: nothing goes up there until it is. */
function unfinishedOf(ebay: EbaySetupView | undefined): ListingPlatform[] {
  return ebay && ebay.connected && !ebay.setupComplete ? ["ebay"] : [];
}

function Status({ listing }: { listing: ListingExtension }) {
  const status = listing.useSyncStatus();
  const useEbaySetup = listing.useEbaySetup ?? noEbaySetup;
  const unfinished = unfinishedOf(useEbaySetup());
  // The tab only reports: the crew desk's admin read stays off.
  const crew = useRealCrew({ desk: false });
  const { openCard } = usePageApi();
  const root = useRef<HTMLDivElement>(null);
  const arrived = useRef<boolean | null>(null);
  useEffect(() => {
    if (arrived.current === null) arrived.current = takeSyncStatusArrival();
    if (!arrived.current || status === undefined || !root.current) return;
    // "Listed now" is drawn once the status loads; "Syncing now" and "Queued" unmount when the run ends and would drop focus to the body.
    // With nothing synced yet the screen has no heading, and the empty line is the target.
    const target = root.current.querySelector<HTMLElement>("#listed-now, #sync-empty");
    if (!target) return;
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus();
    // Spent only once the focus took (a target that can't hold it yet, or a layer over the page, leaves it armed for the next status).
    if (document.activeElement === target) arrived.current = false;
  }, [status]);
  return (
    <div ref={root}>
      {status === undefined ? (
        <div aria-busy="true">
          <SkeletonBars rows={5} />
        </div>
      ) : (
        <CrewProvider value={crew}>
          <Loaded
            status={status}
            crew={crew}
            loadProblems={listing.loadSetProblems}
            unfinishedSetup={unfinished}
            onOpenCard={(cardId) => openCard(cardId)}
          />
        </CrewProvider>
      )}
    </div>
  );
}

function Loaded({
  status,
  crew,
  loadProblems,
  unfinishedSetup,
  onOpenCard,
}: {
  status: SyncStatus;
  crew: Crew;
  loadProblems: SyncStatusScreenProps["loadProblems"];
  unfinishedSetup: ReadonlyArray<ListingPlatform>;
  onOpenCard: SyncStatusScreenProps["onOpenCard"];
}) {
  // One polite line for every platform's run, mounted empty so its first sentence is a change it speaks.
  const runLine = useRunLine(status.platforms);
  const [latch] = useState<FixedLatch>(() => new Map());
  // One status line and one ?tab=sync redirect for every fixed set's Sync, however many there are.
  const anyFixed = groupBySet(status).sets.some((set) =>
    set.outcomes.some(
      (outcome) =>
        hasError(outcome) &&
        fixedOf(crew, { variantId: set.variantId, marketplace: outcome.platform }, latch)?.awaiting === "syncToSee",
    ),
  );
  return (
    <div className="space-y-8">
      <LiveLine text={runLine} />
      {anyFixed && (
        <Suspense fallback={null}>
          <SyncActionHost />
        </Suspense>
      )}
      <SyncStatusScreen
        status={status}
        onOpenCard={onOpenCard}
        loadProblems={loadProblems}
        unfinishedSetup={unfinishedSetup}
        renderReport={(set, platform) => {
          const fixed = fixedOf(crew, { variantId: set.variantId, marketplace: platform }, latch);
          const named = { setLabel: set.setLabel, marketplace: platform };
          return fixed ? (
            <FixedByCrew awaiting={fixed} set={named} variantId={set.variantId} />
          ) : (
            <ReportToCrew crew={crew} set={named} variantId={set.variantId} />
          );
        }}
      />
    </div>
  );
}
