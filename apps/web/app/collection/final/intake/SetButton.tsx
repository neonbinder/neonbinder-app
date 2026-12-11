import { useEffect, useEffectEvent, useRef, useState } from "react";
import NeonButton from "@/components/modules/NeonButton";
import Cascade from "../catalog/Cascade";
import { drillToCard, EMPTY_DRILL, type Drill } from "../catalog/drill";
import { useDrillState } from "../catalog/useDrillState";
import { useSettledPick } from "../catalog/useSettledPick";
import { useTransientMessage } from "../catalog/useTransientMessage";
import { useCard } from "../data/store";
import { SEED_CARD_ID, SET_LABEL } from "./sim";
import { RING } from "./ui";

/** What the run is pinned to: the picked variant, or nothing (the set comes from the photos). */
export interface SetPick {
  /** "2024 Topps Chrome Base". */
  title: string;
  /** The variant's own name ("Base", "Refractor"): the key for the common price. */
  variant: string;
}

/**
 * NEO-369 — the Add cards tab's set pick: the full set selector (the same
 * cascade as Checklists, sport to variant) behind one button. Jason
 * (2026-10-27): "a button click that opens the full selector widget and then
 * collapses back into just the button once selected", the way Defaults does.
 *
 * It opens on the demo pile's own set (2024 Topps Chrome Base) and offers
 * "Skip": then each card's set is found from its photo, and the prompt to pin
 * "all from this set" appears on the cards.
 */
export default function SetButton({
  open,
  onOpenChange,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The variant picked, or null for Skip. */
  onPick: (pick: SetPick | null) => void;
}) {
  const seed = useCard(SEED_CARD_ID);
  const [drill, setDrill] = useState<Drill | null>(null);
  const [skipped, setSkipped] = useState(false);
  const shown = drill ?? (seed ? drillToCard(seed) : EMPTY_DRILL);
  const state = useDrillState(shown);
  const button = useRef<HTMLButtonElement>(null);
  const label = skipped ? "Set: from the photos" : `Set: ${state.checklistTitle ?? (state.pending ? SET_LABEL : "pick one")}`;

  // NEO-781: whatever the drill points at is followed live, 800 ms after the
  // last pick; Use, Enter on an empty box and closing the panel commit it at once.
  const { message: announce, say: setAnnounce, clear: clearAnnounce } = useTransientMessage(open);
  /** The variant the run was last given (nothing is stored; the demo has no server). */
  const committed = useRef<string | null>(null);
  /** The committed variant's title, for the line shown while the drill sits above a variant. */
  const [committedTitle, setCommittedTitle] = useState<string | null>(null);
  const folding = useRef(false);
  const { set: settleLater, flush, cancel } = useSettledPick<{ id: string; pick: SetPick }>(({ id, pick }) => {
    committed.current = id;
    setCommittedTitle(pick.title);
    onPick(pick);
    if (!folding.current) setAnnounce(`Cards are matched in ${pick.title}.`);
  });
  const checklistId = state.checklist?.id ?? null;
  const checklistTitle = state.checklist ? (state.checklistTitle ?? state.checklist.name) : null;
  const variantName = state.checklist?.name ?? null;
  useEffect(() => {
    if (!open) return;
    // The seed set's variant counts as already committed: opening the panel commits nothing.
    if (drill === null && checklistId && committed.current === null) {
      committed.current = checklistId;
      setCommittedTitle(checklistTitle);
    }
    if (!checklistId || checklistTitle === null || variantName === null || checklistId === committed.current) {
      // Back up the drill, or back on the committed variant: a pick replaced before it settled does nothing.
      cancel();
      return;
    }
    settleLater({ id: checklistId, pick: { title: checklistTitle, variant: variantName } });
  }, [open, drill, checklistId, checklistTitle, variantName, settleLater, cancel]);
  const settle = () => {
    folding.current = true;
    flush();
    folding.current = false;
  };
  const settleOnClose = useEffectEvent(settle);
  useEffect(() => {
    // The panel closed some other way (the Set button): what was picked still counts.
    if (!open) settleOnClose();
  }, [open]);

  const close = () => {
    settle();
    onOpenChange(false);
    requestAnimationFrame(() => button.current?.focus());
  };

  return (
    <>
      <NeonButton
        ref={button}
        variant="secondary"
        outline
        aria-expanded={open}
        aria-controls="intake-set-panel"
        onClick={() => onOpenChange(!open)}
      >
        {label}
      </NeonButton>
      {open && (
        <div id="intake-set-panel" className="order-last w-full space-y-3 border-t border-rule pt-3">
          <p className="m-0 text-sm text-ink-2">
            Pick the set down to the variant. Matching is much surer with it; skip it for a mixed pile.
          </p>
          <Cascade
            state={state}
            onDrill={(next) => {
              clearAnnounce();
              setDrill(next);
              setSkipped(false);
            }}
            label="Sport, year, brand, set and variant"
            inPanel
            onStop={() => {
              if (checklistId) close();
            }}
            onReachedChecklist={() => {
              // A variant picked: the run takes it and the panel folds back
              // into the button, which takes the caret.
              if (!state.checklist || !checklistId || checklistTitle === null || variantName === null) return false;
              if (checklistId !== committed.current) {
                settleLater({ id: checklistId, pick: { title: checklistTitle, variant: variantName } });
              }
              close();
              return true;
            }}
          />
          {!state.checklist && committedTitle && <p className="m-0 text-sm text-ink-2">{`Still matching in ${committedTitle}.`}</p>}
          {checklistId && checklistTitle !== null && (
            <div className="flex">
              <NeonButton variant="primary" className="max-sm:min-h-11" onClick={close}>
                Use {checklistTitle}
              </NeonButton>
            </div>
          )}
          <p role="status" aria-live="polite" className="sr-only">
            {announce}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSkipped(true);
                setCommittedTitle(null);
                onPick(null);
                close();
              }}
              className={`min-h-10 rounded-md px-2 text-sm text-ink-2 underline underline-offset-4 hover:text-ink ${RING}`}
            >
              Skip: find each card&apos;s set from its photo
            </button>
          </div>
        </div>
      )}
    </>
  );
}
