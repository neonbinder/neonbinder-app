import { useCallback, useState } from "react";
import { ConvexError } from "convex/values";
import AttributesGrid from "@/components/SetUp/AttributesGrid";
import { StepFooter } from "@/components/SetUp/footer-host";
import { useSetUpJobStatuses, useStartBuild } from "@/components/SetUp/setUpApi";
import type { SetUpStepProps } from "./step-types";

/**
 * Step 8: every insert's and parallel's attributes in one grid, before any
 * card is built. A cell saves the moment it changes, through the same
 * mutations the Attributes panel calls (`AttributesGrid`); a row's name opens
 * the real panel in a drawer. **Build it** turns the set into its queue of
 * build jobs (`setUp.go`) and opens the Build step.
 */

const COULDNT_START_TEXT = "The build didn't start. Press Build it to try again.";

export default function AttributesStep({ setId, facts, go }: SetUpStepProps) {
  const start = useStartBuild(setId);
  const jobs = useSetUpJobStatuses(setId);
  // A finished build: Build it would only show the ledger, so the footer says Next.
  const buildDone = jobs !== undefined && jobs.length > 0 && jobs.every((job) => job.status === "built");
  const [editing, setEditing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildIt = useCallback(async () => {
    setStarting(true);
    setError(null);
    try {
      await start();
      go.next();
    } catch (caught) {
      // The server's own sentence when it has one (a set with cards is not a new set).
      setError(caught instanceof ConvexError && typeof caught.data === "string" ? caught.data : COULDNT_START_TEXT);
    } finally {
      setStarting(false);
    }
  }, [start, go]);

  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus-outline">
        Attributes
      </h2>
      <AttributesGrid
        setId={setId}
        baseId={facts.base?._id}
        insertTypeId={facts.insertType?._id}
        parallelTypeId={facts.parallelType?._id}
        onEditingChange={setEditing}
      />
      <StepFooter
        nextLabel={buildDone ? "Next" : "Build it"}
        onNext={buildDone ? go.next : () => void buildIt()}
        held={editing || starting}
        reason={editing ? "Close the attributes first." : "Starting the build…"}
      >
        {error && (
          <p role="alert" className="text-neon-pink-text">
            {error}
          </p>
        )}
      </StepFooter>
    </div>
  );
}
