import { useRef, useState } from "react";
import AttributesGrid from "@/components/SetUp/AttributesGrid";
import { StepFooter } from "@/components/SetUp/footer-host";
import { useSetUpJobStatuses } from "@/components/SetUp/setUpApi";
import type { SetUpStepProps } from "./step-types";

/**
 * Step 7: every insert's and parallel's attributes in one grid, before any
 * card is built. A cell saves the moment it changes, through the same
 * mutations the Attributes panel calls (`AttributesGrid`); a row's name opens
 * the real panel in a drawer. **Build it** opens the Build step at once; that
 * step starts the run (`setUp.go`) and shows its rows as Waiting meanwhile, so
 * there is no pause here for a second press.
 */

export default function AttributesStep({ setId, facts, go }: SetUpStepProps) {
  const jobs = useSetUpJobStatuses(setId);
  // A finished build: Build it would only show the ledger, so the footer says Next.
  const buildDone = jobs !== undefined && jobs.length > 0 && jobs.every((job) => job.status === "built" || job.status === "skipped");
  const [editing, setEditing] = useState(false);
  // A second press (Enter held, a double click) must not push the Build step twice.
  const pressed = useRef(false);
  // Build it also writes each row's offered Total Cards where the cell is still empty.
  const fillTotals = useRef<(() => void) | null>(null);
  const onNext = () => {
    if (pressed.current) return;
    pressed.current = true;
    if (!buildDone) fillTotals.current?.();
    go.next();
  };

  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus:outline-none">
        Attributes
      </h2>
      <AttributesGrid
        setId={setId}
        baseId={facts.base?._id}
        insertTypeId={facts.insertType?._id}
        parallelTypeId={facts.parallelType?._id}
        onEditingChange={setEditing}
        suggestTotals
        fillTotalsRef={fillTotals}
      />
      <StepFooter
        nextLabel={buildDone ? "Next" : "Build it"}
        onNext={onNext}
        held={editing}
        reason="Close the attributes first."
      />
    </div>
  );
}
