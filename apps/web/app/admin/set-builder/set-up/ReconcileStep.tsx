import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import VariantForm from "@/components/SetSelector/VariantForm";
import { StepFooter } from "@/components/SetUp/footer-host";
import { PANE_STEP_HEIGHT } from "@/components/SetUp/ui";
import { fetchLineCounts } from "@/components/SetUp/fetch-line-counts";
import StepMessage from "./StepMessage";
import type { SetUpStepProps } from "./step-types";

/**
 * Steps 4 and 5: the real VariantForm, shown inline, first for the Inserts and
 * then for the Parallels. It syncs (its auto-sync, its store, its holds, its
 * twins and the parallels' Base check are production's) and opens Reconcile
 * with the checklist's sections as the third column. Next saves what is on
 * screen and goes on. A single-source build that stores cleanly (NEO-724) also
 * opens Reconcile, on the stored sets with Ready unfolded, so odd marketplace
 * names can be edited. When the sync has nothing to reconcile (nothing came
 * back, a refusal) the form's own message shows, with the wizard's Back and
 * Next. While it loads the form shows a skeleton in the shape of Reconcile; the
 * footer's "Still loading." stays.
 */
export default function ReconcileStep({
  which,
  ...props
}: SetUpStepProps & { which: "inserts" | "parallels" }) {
  const { setId, facts, go } = props;
  const type = which === "inserts" ? facts.insertType : facts.parallelType;
  const label = which === "inserts" ? "Inserts" : "Parallels";
  if (!type) {
    return <StepMessage heading={`Reconcile ${label.toLowerCase()}`} message={`This set has no ${label}.`} go={go} />;
  }
  return <ReconcileBody key={type._id} setId={setId} variantTypeId={type._id} go={go} />;
}

function ReconcileBody({
  setId,
  variantTypeId,
  go,
}: {
  setId: SetUpStepProps["setId"];
  variantTypeId: NonNullable<SetUpStepProps["facts"]["insertType"]>["_id"];
  go: SetUpStepProps["go"];
}) {
  // The sync or Reconcile's data is still arriving: Next waits (the footer below says why).
  const [busy, setBusy] = useState(false);
  // NEO-729: each marketplace set's card count, from the Fetch step's lines (the query the wizard
  // page already subscribes to, same arguments). A set with no count draws none.
  const fetched = useQuery(api.marketplaceFetchCache.statusForSet, { setId });
  const cardCounts = useMemo(
    () => fetchLineCounts(fetched?.lines ?? [], variantTypeId),
    [fetched, variantTypeId],
  );
  // Which button asked decides where the dialog's close leads.
  const intent = useRef<"next" | "back" | null>(null);
  // A press on one of the form's own buttons (Close, Cancel) in the same event.
  const pressed = useRef(false);
  // A save went through in this visit: only then does one of the form's own buttons move on.
  const saved = useRef(false);
  const onDone = useCallback(() => {
    const asked = intent.current;
    intent.current = null;
    if (asked === "back") go.back();
    else if (asked === "next") go.next();
    // The form's own Close, after a save it held open to show a notice. A Cancel after a
    // failed sync, or a Close with nothing saved, stays here (nothing was done yet).
    // The form also calls this when a sync finishes with nothing to review: the
    // admin reads its message, and Next goes on.
    else if (pressed.current && saved.current) go.next();
  }, [go]);

  return (
    <div
      className={PANE_STEP_HEIGHT}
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
        onBusyChange={setBusy}
        cardCounts={cardCounts}
        renderFooter={(actions) => (
          <>
            <SaveWatch busy={actions.busy} intent={intent} saved={saved} />
            <StepFooter
              nextLabel={actions.confirmLabel}
              onNext={() => {
                intent.current = "next";
                actions.confirm();
              }}
              held={!actions.canConfirm || actions.busy}
              reason={actions.busy ? "Saving…" : "Nothing to save yet."}
              onBack={() => {
                intent.current = "back";
                actions.cancel();
              }}
            />
          </>
        )}
      />
      <StepFooter fallback nextLabel="Next" onNext={go.next} held={busy} reason="Still loading." />
    </div>
  );
}

/**
 * Tells a save that went through from one that did not. The dialog closes
 * itself when a save succeeds and stays open (with its error) when it fails,
 * so the footer going away while Next is the intent means saved; a footer that
 * is still there once the save settles means it failed, and the intent is
 * dropped so a later Escape or Cancel cannot move the wizard on.
 */
function SaveWatch({
  busy,
  intent,
  saved,
}: {
  busy: boolean;
  intent: MutableRefObject<"next" | "back" | null>;
  saved: MutableRefObject<boolean>;
}) {
  const mounted = useRef(true);
  const wasBusy = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (intent.current === "next") saved.current = true;
    };
  }, [intent, saved]);
  useEffect(() => {
    if (wasBusy.current && !busy) {
      const timer = setTimeout(() => {
        if (mounted.current) intent.current = null;
      }, 0);
      wasBusy.current = busy;
      return () => clearTimeout(timer);
    }
    wasBusy.current = busy;
  }, [busy, intent]);
  return null;
}
