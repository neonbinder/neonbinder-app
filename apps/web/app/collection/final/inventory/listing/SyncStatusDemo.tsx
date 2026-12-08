import { CheckCircleIcon } from "@heroicons/react/24/outline";
import { useState } from "react";
import NeonButton from "@/components/modules/NeonButton";
import type { ListingPlatform, VariantId } from "../../data/types";
import { usePageApi } from "../../pageApi";
import { PLATFORM_NAME } from "./copy";
import SyncStatusScreen from "./SyncStatusScreen";
import { demoSyncStatus } from "./syncStatusDemoFixture";

/**
 * NEO-759 — Inventory → Sync status on the logged-out demo: the screen on fake
 * data. A card link opens the demo's own card drawer over this tab (the page's
 * `openCard`: `detail=<id>` on the URL, so the tab stays put and Back closes
 * the drawer). "Report to our crew" sends nothing; it flips the line to
 * "Reported to our crew" so the state can be seen.
 */
export default function SyncStatusDemo() {
  const { openCard } = usePageApi();
  // Read once, when the tab opens: the fake times are minutes ago, and they stay that way while it is open.
  const [status] = useState(() => demoSyncStatus(Date.now()));
  const [reported, setReported] = useState<ReadonlySet<string>>(() => new Set());
  return (
    <SyncStatusScreen
      status={status}
      onOpenCard={(cardId) => openCard(cardId)}
      renderReport={(set, platform) => (
        <DemoReport
          setLabel={set.setLabel}
          platform={platform}
          reported={reported.has(reportKey(set.variantId, platform))}
          onReport={() => setReported((prev) => new Set(prev).add(reportKey(set.variantId, platform)))}
        />
      )}
    />
  );
}

/** What a demo report is keyed on: a set on one platform, as the crew's reports are. */
function reportKey(variantId: VariantId, platform: ListingPlatform): string {
  return `${variantId}:${platform}`;
}

/** "Report to our crew" for a set's errors on one platform, or "Reported" once sent. Sends nothing. */
function DemoReport({
  setLabel,
  platform,
  reported,
  onReport,
}: {
  setLabel: string;
  platform: ListingPlatform;
  reported: boolean;
  onReport: () => void;
}) {
  const name = PLATFORM_NAME[platform];
  if (reported) {
    return (
      <p role="status" className="mt-2 flex items-center gap-2 text-sm font-semibold text-neon-green-text">
        <CheckCircleIcon aria-hidden="true" className="size-5 shrink-0" />
        <span>
          Reported to our crew
          <span className="sr-only">
            {" "}
            about {setLabel} on {name}
          </span>
        </span>
      </p>
    );
  }
  return (
    <div className="mt-2">
      <NeonButton variant="secondary" outline size="2" className="max-sm:min-h-11" onClick={onReport}>
        Report to our crew
        <span className="sr-only">
          {" "}
          about {setLabel} on {name}
        </span>
      </NeonButton>
    </div>
  );
}
