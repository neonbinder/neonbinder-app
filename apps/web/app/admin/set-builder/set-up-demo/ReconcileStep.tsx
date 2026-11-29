import { useCallback, useMemo } from "react";
import ReconciliationModal, {
  type MatchedPair,
  type ReconcileChecklist,
} from "@/components/SetSelector/ReconciliationModal";
import type { PlatformItem } from "@/components/SetSelector/reconciliation-sources";
import { StepFooter } from "./footer-host";
import { PANE_STEP_HEIGHT } from "@/components/SetUp/ui";
import { INSERT_SIDE_ROWS, MANUFACTURER, PARALLEL_SIDE_ROWS, SET_NAME, type VariantRow } from "./fixture";
import type { StepProps } from "./step-types";

/**
 * Steps 4 and 5: the real ReconciliationModal, shown inline, first for the
 * inserts and then for the parallels. It is handed what the one fetch stored
 * (every id here came from step 2) and the checklist's sections as its third
 * column. Next saves what is on screen and goes on.
 *
 * Not passed: `baseCheck`, the parallels dialog's second look at each
 * marketplace set. Step 2 is the demo's one trip to the marketplaces.
 */

const bscItem = (row: VariantRow): PlatformItem => ({ value: row.bsc!.label, platformValue: row.bsc!.id });
const slItem = (row: VariantRow): PlatformItem => ({ value: row.sl!.label, platformValue: row.sl!.id });

function reconcileData(which: "inserts" | "parallels") {
  const rows = which === "inserts" ? INSERT_SIDE_ROWS : PARALLEL_SIDE_ROWS;
  const autoMatched: MatchedPair[] = rows
    .filter((r) => r.bsc && r.sl)
    .map((r) => ({ displayName: r.name, bsc: bscItem(r), sl: slItem(r), confidence: 1 }));
  const unmatchedBsc = rows.filter((r) => r.bsc && !r.sl).map(bscItem);
  const unmatchedSl = rows.filter((r) => r.sl && !r.bsc).map(slItem);
  const checklist: ReconcileChecklist = {
    scope: which === "inserts" ? "other" : "base-child",
    sections: rows.map((r) => ({
      sectionKey: r.sectionKey,
      name: r.section,
      rowCount: r.checklistCount,
      kind: r.kind === "baseParallel" ? ("base-child" as const) : ("other" as const),
    })),
    matches: rows.map((r) => ({
      sectionKey: r.sectionKey,
      confidence: 1,
      target:
        r.bsc && r.sl
          ? { kind: "pair" as const, bsc: r.bsc.id, sportlots: r.sl.id }
          : r.bsc
            ? { kind: "item" as const, side: "bsc" as const, platformValue: r.bsc.id }
            : { kind: "item" as const, side: "sportlots" as const, platformValue: r.sl!.id },
    })),
  };
  return { initialData: { autoMatched, unmatchedBsc, unmatchedSl }, checklist };
}

export default function ReconcileStep({ which, go }: StepProps & { which: "inserts" | "parallels" }) {
  const data = useMemo(() => reconcileData(which), [which]);
  const label = which === "inserts" ? "Inserts" : "Parallels";
  const onConfirm = useCallback(async () => {
    go.next();
  }, [go]);
  return (
    <div className={PANE_STEP_HEIGHT}>
      <ReconciliationModal
        isOpen
        presentation="embedded"
        onClose={go.back}
        onConfirm={onConfirm}
        level="insert"
        levelLabel={label}
        setName={SET_NAME}
        manufacturer={MANUFACTURER}
        parentPath={`${SET_NAME} › ${label}`}
        initialData={data.initialData}
        checklist={data.checklist}
        renderFooter={(actions) => (
          <StepFooter
            nextLabel={actions.confirmLabel}
            onNext={actions.confirm}
            held={!actions.canConfirm || actions.busy}
            reason="Nothing to save yet."
            onBack={actions.cancel}
          />
        )}
      />
    </div>
  );
}
