import DemoReport from "@/app/dashboard/screen/DemoReport";
import { useState } from "react";
import { usePageApi } from "../../pageApi";
import { PLATFORM_NAME } from "./copy";
import SyncStatusScreen from "./SyncStatusScreen";
import { demoSyncStatus } from "./syncStatusDemoFixture";

/**
 * NEO-759 — Inventory → Sync status on the logged-out demo: the screen on fake
 * data. A card link opens the demo's own card drawer over this tab (the page's
 * `openCard`: `detail=<id>` on the URL, so the tab stays put and Back closes
 * the drawer). "Report to our crew" sends nothing; it flips the line to
 * "Reported to our crew" so the state can be seen, and focus follows it onto
 * that line, as the real report's does (`DemoReport`, the dashboard demo's too).
 */
export default function SyncStatusDemo() {
  const { openCard } = usePageApi();
  // Read once, when the tab opens: the fake times are minutes ago, and they stay that way while it is open.
  const [status] = useState(() => demoSyncStatus(Date.now()));
  return (
    <SyncStatusScreen
      status={status}
      onOpenCard={(cardId) => openCard(cardId)}
      renderReport={(set, platform) => <DemoReport setLabel={set.setLabel} marketplace={PLATFORM_NAME[platform]} />}
    />
  );
}
