import { useCallback, useRef } from "react";
import ParallelGroupingModal from "@/components/SetSelector/ParallelGroupingModal";
import { StepFooter } from "@/components/SetUp/footer-host";
import { PANE_STEP_HEIGHT } from "@/components/SetUp/ui";
import StepMessage from "./StepMessage";
import type { SetUpStepProps } from "./step-types";

/**
 * Step 6: the real Group Parallels dialog, shown inline: the same one the
 * blue Group Parallels button opens in the Set Builder. Next saves the
 * placements (or just goes on when there are none) and the dialog closes
 * itself; which button asked decides where that close leads.
 */
export default function GroupStep({ facts, go }: SetUpStepProps) {
  const intent = useRef<"next" | "back">("next");
  const onClose = useCallback(() => (intent.current === "back" ? go.back() : go.next()), [go]);
  if (!facts.insertType) {
    return <StepMessage heading="Group Parallels" message="This set has no Inserts to group parallels under." go={go} />;
  }
  return (
    <div className={PANE_STEP_HEIGHT}>
      <ParallelGroupingModal
        isOpen
        presentation="embedded"
        variantTypeId={facts.insertType._id}
        onClose={onClose}
        renderFooter={(actions) => (
          <StepFooter
            nextLabel={actions.canConfirm ? actions.confirmLabel : "Next"}
            onNext={() => {
              intent.current = "next";
              actions.confirm();
            }}
            held={actions.busy}
            reason="Saving…"
            onBack={() => {
              intent.current = "back";
              actions.cancel();
            }}
          />
        )}
      />
    </div>
  );
}
