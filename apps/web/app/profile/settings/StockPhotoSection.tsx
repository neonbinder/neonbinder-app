import { useId, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Switch } from "@/components/primitives/Switch";

/**
 * Settings → Stock photos — NEO-976. Whether the collector's card photos may
 * become stock photos (`userProfiles.stockPhotoConsent`): the same answer the
 * Add Cards question records, changed here any time. Never answered shows as
 * off. That photos already used stay is said only as it is flipped.
 *
 * A flip shows at once (an optimistic update on `stockPhotoConsent.get`) and is
 * then saved; a failed save is rolled back by Convex itself and an alert says
 * so. Only the latest flip reports.
 */

export const STOCK_PHOTO_SHARE_LABEL = "Share my card photos as stock photos";
export const STOCK_PHOTO_ON_SAVED =
  "Saved. New card photos can become stock photos everyone sees. Once one's up, it stays up, even if you turn this off.";
export const STOCK_PHOTO_OFF_SAVED = "Saved. Photos already used as stock photos stay.";
export const STOCK_PHOTO_NOT_SAVED = "That didn't save, so your old choice is back. Give it another try.";

type SaveState = "idle" | "saving" | "on" | "off" | "failed";

export default function StockPhotoSection() {
  const consent = useQuery(api.stockPhotoConsent.get, {});
  const save = useMutation(api.stockPhotoConsent.set).withOptimisticUpdate((local, args) => {
    local.setQuery(api.stockPhotoConsent.get, {}, args.allowed ? "yes" : "no");
  });
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const latestFlip = useRef(0);
  const headingId = useId();
  const switchId = useId();

  const flip = async (allowed: boolean) => {
    const mine = ++latestFlip.current;
    setSaveState("saving");
    try {
      await save({ allowed });
      if (mine === latestFlip.current) setSaveState(allowed ? "on" : "off");
    } catch {
      if (mine === latestFlip.current) setSaveState("failed");
    }
  };

  return (
    <section aria-labelledby={headingId} className="space-y-6 p-6 border border-rule rounded-lg">
      <div>
        <h2 id={headingId} className="text-xl font-semibold text-ink">
          Stock photos
        </h2>
      </div>

      <div aria-busy={consent === undefined || undefined}>
        {consent === undefined ? (
          <p className="text-sm text-ink-3">Loading your choice…</p>
        ) : (
          consent !== null && (
            // The whole row is the label: a 44px target, and the switch's name.
            <label htmlFor={switchId} className="flex min-h-11 cursor-pointer items-center gap-3">
              <Switch id={switchId} checked={consent === "yes"} onCheckedChange={(on) => void flip(on)} />
              <span className="min-w-0 text-sm font-medium text-ink">{STOCK_PHOTO_SHARE_LABEL}</span>
            </label>
          )
        )}
      </div>

      {/* The same live region as the sections above: a polite status always
          mounted, remounted as an alert on failure; empty, it takes no room. */}
      <p
        key={saveState === "failed" ? "failed" : "ok"}
        role={saveState === "failed" ? "alert" : "status"}
        aria-live={saveState === "failed" ? undefined : "polite"}
        className={"text-sm empty:-mt-6 " + (saveState === "failed" ? "text-neon-pink-text" : "text-ink-3")}
      >
        {saveState === "saving" && "Saving…"}
        {saveState === "on" && STOCK_PHOTO_ON_SAVED}
        {saveState === "off" && STOCK_PHOTO_OFF_SAVED}
        {saveState === "failed" && STOCK_PHOTO_NOT_SAVED}
      </p>
    </section>
  );
}
