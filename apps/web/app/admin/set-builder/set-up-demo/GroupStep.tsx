import { useCallback, useRef } from "react";
import ParallelGroupingModal, { CHECKING_REASON, type GroupingCountCheck } from "@/components/SetSelector/ParallelGroupingModal";
import { StepFooter } from "./footer-host";
import { PANE_STEP_HEIGHT } from "@/components/SetUp/ui";
import { IDS } from "./demo-store";
import { ROWS } from "./fixture";
import { optionId } from "./ids";
import type { StepProps } from "./step-types";

/**
 * NEO-854 — the demo plays the wizard, which is strict: a parallel is suggested
 * only when both counts are known and equal. Each row's checklist count is the
 * one the real step reads off its linked sections, so Gold (150) still lands
 * under Chrome Prospects (150). Counts are checked, not shown (as before).
 */
const COUNT_CHECK: GroupingCountCheck = {
  mode: "strict",
  counts: new Map(ROWS.map((row) => [optionId(row.id), row.checklistCount])),
  settled: true,
};

/**
 * Step 6: the real Group Parallels dialog, shown inline: the same one the
 * blue Group Parallels button opens in the Set Builder, reading and writing
 * the demo's fake Convex client. Next saves the placements (or just goes on
 * when there are none) and the dialog closes itself; which button asked
 * decides where that close leads.
 */
export default function GroupStep({ go }: StepProps) {
  const intent = useRef<"next" | "back">("next");
  const onClose = useCallback(() => (intent.current === "back" ? go.back() : go.next()), [go]);
  return (
    <div className={PANE_STEP_HEIGHT}>
      <ParallelGroupingModal
        isOpen
        presentation="embedded"
        variantTypeId={IDS.insertsType}
        countCheck={COUNT_CHECK}
        onClose={onClose}
        renderFooter={(actions) => (
          <StepFooter
            nextLabel={actions.canConfirm ? actions.confirmLabel : "Next"}
            onNext={() => {
              intent.current = "next";
              actions.confirm();
            }}
            held={actions.busy || actions.checking}
            reason={actions.busy ? "Saving…" : CHECKING_REASON}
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
