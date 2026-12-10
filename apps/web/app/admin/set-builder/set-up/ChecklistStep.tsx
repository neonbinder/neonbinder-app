import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import PublishedChecklistPanel from "@/components/SetSelector/PublishedChecklistPanel";
import { StepFooter } from "@/components/SetUp/footer-host";
import { LINKING_CHECKLIST_SKIP } from "@/components/SetUp/steps";
import type { SetUpStepProps } from "./step-types";

/**
 * Step 1: the set's official checklist, the real PublishedChecklistPanel.
 * Upload and Replace run the real reader and preview; Remove asks first.
 *
 * NEO-779: on a run that links the set's own cards there is nothing to upload. The step is
 * skipped on the rail ("Uses this set's cards"); reached by a link or the rail, it says so and
 * Next goes on.
 */
export default function ChecklistStep({ setId, facts, go, linking = false }: SetUpStepProps & { linking?: boolean }) {
  const stored = useQuery(api.publishedChecklists.getForSet, { setId });
  const [status, setStatus] = useState("");
  if (linking) {
    return (
      <div className="space-y-4">
        <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus:outline-none">
          Checklist
        </h2>
        <p className="text-sm text-ink-2">{LINKING_CHECKLIST_SKIP}</p>
        <StepFooter first nextLabel="Next" onNext={go.next} />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus:outline-none">
        Checklist
      </h2>
      <PublishedChecklistPanel
        setId={setId}
        setName={facts.setName}
        setYear={facts.year}
        onStatus={setStatus}
        embedded
      />
      <p role="status" className="min-h-5 text-sm text-ink-2">
        {status}
      </p>
      <StepFooter
        first
        nextLabel="Next"
        onNext={go.next}
        held={!stored}
        skip={stored === null ? { onSkip: go.next } : undefined}
      />
    </div>
  );
}
