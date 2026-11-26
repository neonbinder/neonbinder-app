import { useCallback, useRef } from "react";
import VariantForm from "@/components/SetSelector/VariantForm";
import { StepFooter } from "@/components/SetUp/footer-host";
import StepMessage from "./StepMessage";
import type { SetUpStepProps } from "./step-types";

/**
 * Steps 4 and 5: the real VariantForm, shown inline, first for the Inserts and
 * then for the Parallels. It syncs (its auto-sync, its store, its holds, its
 * twins and the parallels' Base check are production's) and opens Reconcile
 * with the checklist's sections as the third column. Next saves what is on
 * screen and goes on. When the sync has nothing to reconcile (one source, a
 * refusal) the form's own message shows, with the wizard's Back and Next.
 */
export default function ReconcileStep({
  which,
  ...props
}: SetUpStepProps & { which: "inserts" | "parallels" }) {
  const { facts, go } = props;
  const type = which === "inserts" ? facts.insertType : facts.parallelType;
  const label = which === "inserts" ? "Inserts" : "Parallels";
  if (!type) {
    return <StepMessage heading={`Reconcile ${label.toLowerCase()}`} message={`This set has no ${label}.`} go={go} />;
  }
  return <ReconcileBody key={type._id} variantTypeId={type._id} go={go} />;
}

function ReconcileBody({
  variantTypeId,
  go,
}: {
  variantTypeId: NonNullable<SetUpStepProps["facts"]["insertType"]>["_id"];
  go: SetUpStepProps["go"];
}) {
  // Which button asked decides where the dialog's close leads.
  const intent = useRef<"next" | "back" | null>(null);
  // A press on one of the form's own buttons (Close, Cancel) in the same event.
  const pressed = useRef(false);
  const onDone = useCallback(() => {
    const asked = intent.current;
    intent.current = null;
    if (asked === "back") go.back();
    // The form also calls this when a sync finishes with nothing to review: the
    // admin reads its message, and Next goes on.
    else if (asked === "next" || pressed.current) go.next();
  }, [go]);

  return (
    <div
      className="flex h-full min-h-[30rem] flex-col"
      onClickCapture={() => {
        pressed.current = true;
        window.setTimeout(() => {
          pressed.current = false;
        }, 0);
      }}
    >
      <VariantForm
        variantTypeId={variantTypeId}
        onDone={onDone}
        presentation="embedded"
        renderFooter={(actions) => (
          <StepFooter
            nextLabel={actions.confirmLabel}
            onNext={() => {
              intent.current = "next";
              actions.confirm();
            }}
            held={!actions.canConfirm || actions.busy}
            reason="Nothing to save yet."
            onBack={() => {
              intent.current = "back";
              actions.cancel();
            }}
          />
        )}
      />
      <StepFooter fallback nextLabel="Next" onNext={go.next} />
    </div>
  );
}
