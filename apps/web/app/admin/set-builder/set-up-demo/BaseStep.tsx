import { useCallback } from "react";
import BaseSetPicker, { type BaseChecklistSection } from "@/components/SetSelector/BaseSetPicker";
import type { PlatformItem } from "@/components/SetSelector/reconciliation-sources";
import { StepFooter } from "./footer-host";
import { MANUFACTURER, ROWS, SET_NAME } from "./fixture";
import type { StepProps } from "./step-types";

/**
 * Step 3: which marketplace sets are the Base. The real BaseSetPicker, shown
 * inline: its own pre-selection, search and checklist sections. The wizard
 * footer draws its Back and Next; Next saves the pick and goes on.
 */

const base = ROWS.find((r) => r.kind === "base")!;

const SL_OPTIONS: PlatformItem[] = [
  { value: base.sl!.label, platformValue: base.sl!.id },
  { value: "2026 Bowman Draft", platformValue: "481190" },
  { value: "2025 Bowman Chrome", platformValue: "470002" },
];

const BSC_OPTIONS: PlatformItem[] = [
  { value: base.bsc!.label, platformValue: base.bsc!.id },
  { value: "2026 Bowman Draft Baseball", platformValue: "7311180" },
  { value: "2025 Bowman Chrome Baseball", platformValue: "7211204" },
];

const SECTIONS: BaseChecklistSection[] = ROWS.filter((r) => r.kind === "base" || r.kind === "baseParallel").map((r) => ({
  sectionKey: r.sectionKey,
  name: r.section,
  rowCount: r.checklistCount,
  kind: r.kind === "base" ? ("base" as const) : ("base-child" as const),
}));

export default function BaseStep({ go }: StepProps) {
  const onConfirm = useCallback(async () => {
    go.next();
  }, [go]);
  return (
    <div className="h-full min-h-[30rem]">
      <BaseSetPicker
        isOpen
        presentation="embedded"
        onClose={go.back}
        onConfirm={onConfirm}
        setName={SET_NAME}
        manufacturer={MANUFACTURER}
        slOptions={SL_OPTIONS}
        bscOptions={BSC_OPTIONS}
        checklist={{ sections: SECTIONS, linkedKeys: [] }}
        renderFooter={(actions) => (
          <StepFooter
            nextLabel={actions.confirmLabel === "Confirm" ? "Next" : actions.confirmLabel}
            onNext={actions.confirm}
            held={!actions.canConfirm || actions.busy}
            reason="Pick a set to go on."
            onBack={actions.cancel}
          />
        )}
      />
    </div>
  );
}
