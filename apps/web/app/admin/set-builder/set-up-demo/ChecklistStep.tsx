import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import PublishedChecklistPanel from "@/components/SetSelector/PublishedChecklistPanel";
import NeonButton from "@/components/modules/NeonButton";
import { StepFooter } from "./footer-host";
import { IDS } from "./demo-store";
import { SET_NAME, YEAR } from "./fixture";
import type { StepProps } from "./step-types";

/**
 * Step 1: the set's official checklist, the real PublishedChecklistPanel
 * reading the demo's fake Convex client. Upload and Replace run the real
 * reader and preview; Remove asks first.
 */
export default function ChecklistStep({ go }: StepProps) {
  const stored = useQuery(api.publishedChecklists.getForSet, { setId: IDS.set });
  const [status, setStatus] = useState("");
  return (
    <div className="space-y-4">
      <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus-outline">
        Checklist
      </h2>
      <PublishedChecklistPanel setId={IDS.set} setName={SET_NAME} setYear={YEAR} onStatus={setStatus} />
      <p role="status" className="min-h-5 text-sm text-ink-2">
        {status}
      </p>
      <StepFooter
        first
        nextLabel="Next"
        onNext={go.next}
        held={!stored}
        reason="Add your checklist to go on."
      >
        {stored === null && (
          <NeonButton variant="secondary" outline onClick={go.next} className="max-sm:min-h-11">
            Skip
          </NeonButton>
        )}
      </StepFooter>
    </div>
  );
}
