import { useEffect, useState } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router";
import BaseMappingForm from "@/components/SetSelector/BaseMappingForm";
import { StepFooter } from "@/components/SetUp/footer-host";
import type { StepNavState } from "@/components/SetUp/steps";
import type { SetUpFetchDriver } from "@/components/SetUp/useSetUpFetchDriver";
import type { Id } from "@/convex/_generated/dataModel";
import StepMessage from "./StepMessage";
import type { SetUpStepProps } from "./step-types";

/**
 * Step 3: which marketplace sets are the Base. The real BaseMappingForm
 * (its fetch, its picker, its checklist sections, its refusals) shown inline;
 * the wizard footer draws the Back and Next. Next saves the pick, asks the wizard's
 * fetch driver again in the background (the Base's request is known only now) and goes
 * on. A Base that is already mapped opens the same form in re-map mode (the
 * "Currently mapped" notice, the Base's linked checklist sections ticked), so the
 * admin sees what is mapped instead of a bare summary. The footer reads "Next"
 * for a first map and a re-map alike (NEO-724, consistency with the rest of the
 * flow); nothing is written while the picks match the current mapping, and a
 * visually hidden status says whether Next keeps the mapping or links the picks.
 *
 * NEO-724: Next skips a step the rail shows checked, so it reaches this one only
 * while the Base is unmapped. When it does, and the picker pre-picks one set on
 * every marketplace that offers sets, the step saves that pick itself, exactly as
 * its own Next would, and goes on to the next step that needs the admin. Two
 * candidates, a refusal or an error leave the picker as it is.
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
  // Latched when the step opens: an initial map flips `baseMapped` mid-confirm,
  // and the form key includes the mode.
  const [mode] = useState<"remap" | "initial">(() => (facts.baseMapped ? "remap" : "initial"));
  // NEO-724: whether Next brought the admin here, read once from the history entry and then
  // cleared from it, so Back, a refresh or a rail link to this step never saves anything.
  // Only a push counts: a browser Forward onto an entry Next pushed (and that was left before this
  // step ever mounted) is a pop, and a pop never saves.
  const location = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const [arrivedByNext] = useState(
    () => navigationType === "PUSH" && (location.state as StepNavState | null)?.advance === true,
  );
  useEffect(() => {
    const state = location.state as StepNavState | null;
    if (state?.advance) navigate({ search: location.search }, { replace: true, state: { from: state.from } });
    // Once, on arrival: later location changes are other navigations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex h-full min-h-[30rem] flex-col">
      <BaseMappingForm
        key={`${baseId}-${mode}`}
        variantTypeId={baseId}
        autoOpen
        mode={mode}
        autoConfirm={arrivedByNext && mode === "initial"}
        presentation="embedded"
        onClose={(reason, detail) => {
          if (reason === "mapped") {
            // The wizard's one queue fetches the Base's lines (two requests never run at once).
            driver.askAgain();
            // A save the picker made on its own is said aloud; the operator's own Next is not.
            if (detail?.auto) go.next({ linkedBase: true });
            else go.next();
            return;
          }
          // Closed without mapping: move on only when the Base is already mapped
          // (live data); otherwise stay, and the footer's Next is the way past.
          if (facts.baseMapped) go.next();
        }}
        renderFooter={(actions) => (
          <StepFooter
            nextLabel={actions.confirmLabel}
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
