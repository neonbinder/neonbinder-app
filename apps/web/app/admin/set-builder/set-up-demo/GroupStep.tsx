import { useCallback, useRef } from "react";
import ParallelGroupingModal from "@/components/SetSelector/ParallelGroupingModal";
import { StepFooter } from "./footer-host";
import { IDS } from "./demo-store";
import type { StepProps } from "./step-types";

/**
 * Step 7: the real Group Parallels dialog, shown inline: the same one the
 * blue Group Parallels button opens in the Set Builder, reading and writing
 * the demo's fake Convex client. Next saves the placements (or just goes on
 * when there are none) and the dialog closes itself; which button asked
 * decides where that close leads.
 */
export default function GroupStep({ go }: StepProps) {
  const intent = useRef<"next" | "back">("next");
  const onClose = useCallback(() => (intent.current === "back" ? go.back() : go.next()), [go]);
  return (
    <div className="h-full min-h-[30rem]">
      <ParallelGroupingModal
        isOpen
        presentation="embedded"
        variantTypeId={IDS.insertsType}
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
