import { useCallback, useMemo, useRef } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import ParallelGroupingModal, { CHECKING_REASON, type GroupingCountCheck } from "@/components/SetSelector/ParallelGroupingModal";
import { StepFooter } from "@/components/SetUp/footer-host";
import { PANE_STEP_HEIGHT } from "@/components/SetUp/ui";
import { useRowCardCountState } from "@/components/SetUp/useRowCardCounts";
import StepMessage from "./StepMessage";
import type { SetUpStepProps } from "./step-types";

/**
 * Step 6: the real Group Parallels dialog, shown inline: the same one the
 * blue Group Parallels button opens in the Set Builder. Next saves the
 * placements (or just goes on when there are none) and the dialog closes
 * itself; which button asked decides where that close leads. Each row shows
 * its card count, the one the Attributes step offers as Total Cards (NEO-724),
 * and a parallel is suggested only when both counts are known and equal (NEO-854).
 */
const NO_ROWS: never[] = [];

export default function GroupStep({ setId, facts, go }: SetUpStepProps) {
  const intent = useRef<"next" | "back">("next");
  const onClose = useCallback(() => (intent.current === "back" ? go.back() : go.next()), [go]);
  // The dialog reads this same tree (one subscription); the counts need the rows' marketplace links.
  const insertTypeId = facts.insertType?._id;
  const tree = useQuery(api.selectorOptions.getInsertTreeByVariantType, insertTypeId ? { variantTypeId: insertTypeId } : "skip");
  const rows = useMemo(() => (tree ? tree.flatMap(({ insert, parallels }) => [insert, ...parallels]) : NO_ROWS), [tree]);
  const { counts: cardCounts, settled } = useRowCardCountState(setId, rows, insertTypeId !== undefined);
  // NEO-854: the wizard is strict: a parallel is suggested only when both counts are known and equal.
  // Counts still being read are not "unknown": suggestions wait for them.
  const countCheck = useMemo<GroupingCountCheck>(
    () => ({ mode: "strict", counts: cardCounts, settled: settled && tree !== undefined }),
    [cardCounts, settled, tree],
  );
  if (!facts.insertType) {
    return <StepMessage heading="Group Parallels" message="This set has no Inserts to group parallels under." go={go} />;
  }
  return (
    <div className={PANE_STEP_HEIGHT}>
      <ParallelGroupingModal
        isOpen
        presentation="embedded"
        variantTypeId={facts.insertType._id}
        cardCounts={cardCounts}
        countCheck={countCheck}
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
