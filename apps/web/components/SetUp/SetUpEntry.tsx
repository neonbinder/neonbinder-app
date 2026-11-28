import { Link } from "react-router";
import NeonButton from "@/components/modules/NeonButton";
import type { Id } from "@/convex/_generated/dataModel";
import { useSetUpEligibility, useSetUpJobStatuses } from "./setUpApi";

/**
 * NEO-681 — the Set Builder's door to the Set Up wizard, shown on a set row:
 * **Set up this set** when the set is brand new (the server says so), and
 * **Continue set up** once a run has begun and has jobs still to finish.
 * Nothing otherwise: a run whose every job is built has nothing to continue.
 *
 * It is drawn as a tab on the set's attributes panel (the next block in the
 * Set Builder), so it belongs to the set instead of floating between the drill
 * columns and the panel. The negative bottom margin takes back the page's gap; the tab sits above the panel so its focus ring is never covered.
 */
export default function SetUpEntry({ setId }: { setId: Id<"selectorOptions"> }) {
  const eligibility = useSetUpEligibility(setId);
  // The jobs are read only once a run exists.
  const jobs = useSetUpJobStatuses(eligibility?.hasRun ? setId : undefined);
  if (!eligibility || (!eligibility.eligible && !eligibility.hasRun)) return null;
  // A run with its jobs still loading shows nothing yet; one whose every job is built or skipped is done.
  if (eligibility.hasRun && (jobs === undefined || (jobs.length > 0 && jobs.every((job) => job.status === "built" || job.status === "skipped")))) {
    return null;
  }
  return (
    <div className="-mb-6 flex">
      <div className="relative z-10 rounded-t-lg border border-b-0 border-rule-strong bg-raised-deep/60 px-3 pt-2 pb-3">
        <NeonButton asChild>
          <Link to={{ pathname: "/admin/set-builder/set-up", search: `?set=${setId}` }}>
            {eligibility.hasRun ? "Continue set up" : "Set up this set"}
          </Link>
        </NeonButton>
      </div>
    </div>
  );
}
