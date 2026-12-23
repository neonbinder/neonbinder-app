import type { RefObject } from "react";
import { Link } from "react-router";
import NeonButton from "@/components/modules/NeonButton";
import type { Id } from "@/convex/_generated/dataModel";
import { useSetUpEligibility, useSetUpJobStatuses } from "./setUpApi";
import SetTidyUpAll from "./SetTidyUpAll";
import { EntryTab } from "./ui";

/**
 * NEO-681 — the Set Builder's door to the Set Up wizard, shown on a set row:
 * **Set up this set** when the set may be set up (the server says so: a brand-new
 * set, or, NEO-779, a set with cards a marketplace has not linked yet), and
 * **Continue set up** once a run has begun and has jobs still to finish.
 * Once every job is built or skipped there is nothing to continue, and the tab
 * carries **Tidy Up All** instead (NEO-739) when any built row still needs tidying.
 * When that finished run's set still has cards to link (`eligible`), the door
 * comes back beside it, as **Link remaining cards**.
 *
 * It is drawn as a tab on the set's attributes panel (the next block in the
 * Set Builder), so it belongs to the set instead of floating between the drill
 * columns and the panel. The negative bottom margin takes back the page's gap; the tab sits above the panel so its focus ring is never covered.
 * A run that links the set's own cards opens on Fetch: its Checklist step is skipped.
 */
export default function SetUpEntry({
  setId,
  restoreFocusFallbackRef,
}: {
  setId: Id<"selectorOptions">;
  /** Where focus goes when the Tidy Up All dialog closes and its button is gone (the drill's selected row). */
  restoreFocusFallbackRef?: RefObject<HTMLElement | null>;
}) {
  const eligibility = useSetUpEligibility(setId);
  // The jobs are read only once a run exists.
  const jobs = useSetUpJobStatuses(eligibility?.hasRun ? setId : undefined);
  if (!eligibility || (!eligibility.eligible && !eligibility.hasRun)) return null;
  // A run with its jobs still loading shows nothing yet; one whose every job is built or skipped is done.
  if (eligibility.hasRun && jobs === undefined) return null;
  const door = (label: string) => (
    <EntryTab>
      <NeonButton asChild>
        <Link
          to={{
            pathname: "/catalog/set-builder/set-up",
            search: eligibility.linking ? `?set=${setId}&step=fetch` : `?set=${setId}`,
          }}
        >
          {label}
        </Link>
      </NeonButton>
    </EntryTab>
  );
  if (eligibility.hasRun && jobs && jobs.length > 0 && jobs.every((job) => job.status === "built" || job.status === "skipped")) {
    const tidy = <SetTidyUpAll key={setId} jobs={jobs} restoreFocusFallbackRef={restoreFocusFallbackRef} />;
    if (!eligibility.eligible) return tidy;
    return (
      <div className="flex flex-wrap items-end gap-2">
        {tidy}
        {door("Link remaining cards")}
      </div>
    );
  }
  return door(eligibility.hasRun ? "Continue set up" : "Set up this set");
}
