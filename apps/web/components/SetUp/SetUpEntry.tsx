import { Link } from "react-router";
import NeonButton from "@/components/modules/NeonButton";
import type { Id } from "@/convex/_generated/dataModel";
import { useSetUpEligibility } from "./setUpApi";

/**
 * NEO-681 — the Set Builder's door to the Set Up wizard, shown on a set row:
 * **Set up this set** when the set is brand new (the server says so), and
 * **Continue set up** once a run has begun. Nothing otherwise.
 */
export default function SetUpEntry({ setId }: { setId: Id<"selectorOptions"> }) {
  const eligibility = useSetUpEligibility(setId);
  if (!eligibility || (!eligibility.eligible && !eligibility.hasRun)) return null;
  return (
    <div>
      <NeonButton asChild>
        <Link to={{ pathname: "/admin/set-builder/set-up", search: `?set=${setId}` }}>
          {eligibility.hasRun ? "Continue set up" : "Set up this set"}
        </Link>
      </NeonButton>
    </div>
  );
}
