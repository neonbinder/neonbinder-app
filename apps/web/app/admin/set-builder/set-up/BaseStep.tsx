import { useState } from "react";
import BaseMappingForm from "@/components/SetSelector/BaseMappingForm";
import NeonButton from "@/components/modules/NeonButton";
import { StepFooter } from "@/components/SetUp/footer-host";
import type { SetUpFetchDriver } from "@/components/SetUp/useSetUpFetchDriver";
import type { Id } from "@/convex/_generated/dataModel";
import StepMessage from "./StepMessage";
import type { SetUpStepProps } from "./step-types";

/**
 * Step 3: which marketplace sets are the Base. The real BaseMappingForm
 * (its fetch, its picker, its checklist sections, its refusals) shown inline;
 * the wizard footer draws the Back and Next. Next saves the pick, asks the wizard's
 * fetch driver again in the background (the Base's request is known only now) and goes
 * on. A Base that is already mapped shows that, with Re-map Base as the
 * production button.
 */
export default function BaseStep(props: SetUpStepProps & { driver: SetUpFetchDriver }) {
  const { facts, go } = props;
  if (!facts.base) {
    return <StepMessage heading="Map Base" message="This set has no Base yet." go={go} />;
  }
  // Latched when the step opens: the pick it saves makes the Base "mapped",
  // and that must not take the form away from under its own confirm.
  return <BaseStepBody {...props} baseId={facts.base._id} />;
}

function BaseStepBody({
  facts,
  go,
  driver,
  baseId,
}: SetUpStepProps & { driver: SetUpFetchDriver; baseId: Id<"selectorOptions"> }) {
  const [formOpen, setFormOpen] = useState(!facts.baseMapped);
  const mode = facts.baseMapped ? "remap" : "initial";

  if (!formOpen) {
    return (
      <div className="space-y-4">
        <h2 tabIndex={-1} className="w-fit rounded-sm text-lg font-semibold text-ink focus-outline">
          Map Base
        </h2>
        <p className="text-sm text-ink-2">Base is mapped.</p>
        <div>
          <NeonButton variant="secondary" onClick={() => setFormOpen(true)}>
            Re-map Base
          </NeonButton>
        </div>
        <StepFooter nextLabel="Next" onNext={go.next} />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-[30rem] flex-col">
      <BaseMappingForm
        key={`${baseId}-${mode}`}
        variantTypeId={baseId}
        autoOpen
        mode={mode}
        presentation="embedded"
        onClose={(reason) => {
          if (reason === "mapped") {
            // The wizard's one queue fetches the Base's lines (two requests never run at once).
            driver.askAgain();
            go.next();
            return;
          }
          // Closed without mapping: move on only when the Base is already mapped
          // (live data); otherwise stay, and the footer's Next is the way past.
          if (facts.baseMapped) go.next();
        }}
        renderFooter={(actions) => (
          <StepFooter
            nextLabel={actions.confirmLabel === "Confirm" ? "Next" : actions.confirmLabel}
            onNext={actions.confirm}
            held={!actions.canConfirm || actions.busy}
            reason="Pick a set to go on."
            onBack={go.back}
          />
        )}
      />
      {/* When the picker is not on screen (nothing to pick from, a refusal),
          the form's own message shows and the wizard's Back and Next stay. */}
      <StepFooter fallback nextLabel="Next" onNext={go.next} />
    </div>
  );
}
