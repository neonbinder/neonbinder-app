import type { RefObject } from "react";
import { Link } from "react-router";
import NeonButton from "@/components/modules/NeonButton";
import type { Id } from "@/convex/_generated/dataModel";
import { useSetUpEligibility, useSetUpJobStatuses } from "./setUpApi";
import SetTidyUpAll from "./SetTidyUpAll";
import { EntryTab } from "./ui";

/**
 * NEO-681 — the Set Builder's door to the Set Up wizard, shown on a set row:
 * **Set up this set** when the set is brand new (the server says so), and
 * **Continue set up** once a run has begun and has jobs still to finish.
 * Once every job is built or skipped there is nothing to continue, and the tab
 * carries **Tidy Up All** instead (NEO-739) when any built row still needs tidying.
 *
 * It is drawn as a tab on the set's attributes panel (the next block in the
 * Set Builder), so it belongs to the set instead of floating between the drill
 * columns and the panel. The negative bottom margin takes back the page's gap; the tab sits above the panel so its focus ring is never covered.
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
  if (eligibility.hasRun && jobs && jobs.length > 0 && jobs.every((job) => job.status === "built" || job.status === "skipped")) {
    return <SetTidyUpAll key={setId} jobs={jobs} restoreFocusFallbackRef={restoreFocusFallbackRef} />;
  }
  return (
    <EntryTab>
      <NeonButton asChild>
        <Link to={{ pathname: "/admin/set-builder/set-up", search: `?set=${setId}` }}>
          {eligibility.hasRun ? "Continue set up" : "Set up this set"}
        </Link>
      </NeonButton>
    </EntryTab>
  );
}
