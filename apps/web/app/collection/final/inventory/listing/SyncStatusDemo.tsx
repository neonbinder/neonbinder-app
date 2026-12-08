import { useState } from "react";
import { usePageApi } from "../../pageApi";
import SyncStatusProposal, { reportKey } from "./SyncStatusProposal";
import { DEMO_LISTED_TOTALS, demoQueuedSets, demoSyncStatus } from "./syncProposalFixture";

/**
 * NEO-759 — Inventory → Sync status on the logged-out demo: the proposed
 * screen on fake data. A card link opens the demo's own card drawer over this
 * tab (the page's `openCard`: `detail=<id>` on the URL, so the tab stays put
 * and Back closes the drawer). "Report to our crew" sends nothing; it flips
 * the line to "Reported to our crew" so the state can be seen.
 */
export default function SyncStatusProposalDemo() {
  const { openCard } = usePageApi();
  // Read once, when the tab opens: the fake times are minutes ago, and they stay that way while it is open.
  const [status] = useState(() => demoSyncStatus(Date.now()));
  const [queuedSets] = useState(() => demoQueuedSets(Date.now()));
  const [reported, setReported] = useState<ReadonlySet<string>>(() => new Set());
  return (
    <SyncStatusProposal
      status={status}
      queuedSets={queuedSets}
      listedTotals={DEMO_LISTED_TOTALS}
      onOpenCard={(cardId) => openCard(cardId)}
      onReport={(variantId, platform) => setReported((prev) => new Set(prev).add(reportKey(variantId, platform)))}
      reported={reported}
    />
  );
}
