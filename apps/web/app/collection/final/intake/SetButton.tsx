import { useEffect, useEffectEvent, useRef, useState } from "react";
import NeonButton from "@/components/modules/NeonButton";
import Cascade from "../catalog/Cascade";
import { drillToCard, EMPTY_DRILL, type Drill } from "../catalog/drill";
import { useDrillState, type DrillState } from "../catalog/useDrillState";
import { useSettledPick } from "../catalog/useSettledPick";
import { useTransientMessage } from "../catalog/useTransientMessage";
import { useCard } from "../data/store";
import type { DrillItem, VariantId } from "../data/types";
import { INSERT_WITH_PARALLELS, SEED_CARD_ID, SET_LABEL } from "./sim";
import { RING } from "./ui";

/** What the run is matched in: the picked row, at whatever level (NEO-939). */
export interface SetPick {
  /** "2024 Topps Chrome Base", "2024 Baseball", "Any sport". */
  title: string;
  /** A single checklist's own name ("Base", "Refractor"); null on a wide pick. */
  variant: string | null;
  /** NEO-1098: a single checklist's id, the key for its common price; null on a wide pick. */
  checklistId: VariantId | null;
  /** True above a single checklist: results carry a label and no percentage. */
  wide: boolean;
}

/** A pick the run can be given, with what tells it apart from the others. */
interface Choice {
  key: string;
  pick: SetPick;
}

interface Target extends Choice {
  /** A single checklist with nothing under it: it follows the drill live (NEO-781). */
  live: boolean;
  /** An insert with parallels: the "Only" choice beside the insert and its parallels. */
  only?: Choice;
}

/** NEO-939 — the row at the top of the Sports column. */
const ANY_SPORT: DrillItem = { id: "any-sport", level: "sport", name: "Any sport", hasChildren: false };

/** Long titles wrap rather than clip. */
const WRAP = "h-auto min-h-8 max-w-full whitespace-normal py-1";

/** What the green button would use from where the drill stands, or null with nothing picked. */
function targetOf(state: DrillState, anySport: boolean): Target | null {
  if (anySport) {
    return { key: ANY_SPORT.id, pick: { title: ANY_SPORT.name, variant: null, checklistId: null, wide: true }, live: false };
  }
  const { checklist } = state;
  if (checklist) {
    const title = state.checklistTitle ?? checklist.name;
    const key = checklist.variantId ?? checklist.id;
    const single = { key, pick: { title, variant: checklist.name, checklistId: key, wide: false } };
    if (key !== INSERT_WITH_PARALLELS) return { ...single, live: true };
    const both = { title: `${title} and its parallels`, variant: null, checklistId: null, wide: true };
    return { key: `${key}+parallels`, pick: both, live: false, only: single };
  }
  if (state.pending || !state.title) return null;
  const pick = { title: state.title, variant: null, checklistId: null, wide: true };
  return { key: Object.values(state.drill).join("|"), pick, live: false };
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
 *
 * NEO-939: any level can be used, not only a checklist. A single checklist
 * still commits live; a wider pick (and an insert with parallels) waits for
 * its button.
 */
export default function SetButton({
  open,
  onOpenChange,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What was picked, or null for Skip. */
  onPick: (pick: SetPick | null) => void;
}) {
  const seed = useCard(SEED_CARD_ID);
  const [drill, setDrill] = useState<Drill | null>(null);
  const [anySport, setAnySport] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const shown = drill ?? (seed ? drillToCard(seed) : EMPTY_DRILL);
  const state = useDrillState(anySport ? EMPTY_DRILL : shown);
  const target = targetOf(state, anySport);
  const live = target?.live ? target : null;
  const button = useRef<HTMLButtonElement>(null);
  const useButton = useRef<HTMLButtonElement>(null);

  // NEO-781: a single checklist is followed live, 800 ms after the last pick;
  // Use, Enter on an empty box and closing the panel commit it at once.
  const { message: announce, say: setAnnounce, clear: clearAnnounce } = useTransientMessage(open);
  /** The pick the run was last given (nothing is stored; the demo has no server). */
  const committed = useRef<string | null>(null);
  /** The same, for the Set button and the line shown while the drill has moved off it. */
  const [committedPick, setCommittedPick] = useState<SetPick | null>(null);
  // A wide pick, or "Only" an insert the drill still stands on, is named from what the run was given.
  const stands = committedPick?.title === target?.pick.title || committedPick?.title === target?.only?.pick.title;
  const given = committedPick && (committedPick.wide || stands) ? committedPick.title : null;
  const label = `Set: ${
    skipped ? "from the photos" : (live?.pick.title ?? given ?? (state.pending ? SET_LABEL : "pick one"))
  }`;
  const folding = useRef(false);
  const commit = ({ key, pick }: Choice) => {
    committed.current = key;
    setCommittedPick(pick);
    onPick(pick);
    if (!folding.current) setAnnounce(`Cards are matched in ${pick.title}.`);
  };
  const { set: settleLater, flush, cancel } = useSettledPick<Choice>(commit);
  const liveKey = live?.key ?? null;
  const liveTitle = live?.pick.title ?? null;
  const liveVariant = live?.pick.variant ?? null;
  useEffect(() => {
    if (!open) return;
    const pick = liveTitle === null ? null : { title: liveTitle, variant: liveVariant, checklistId: liveKey, wide: false };
    // The seed set's variant counts as already committed: opening the panel commits nothing.
    if (drill === null && !anySport && liveKey && pick && committed.current === null) {
      committed.current = liveKey;
      setCommittedPick(pick);
    }
    if (!liveKey || !pick || liveKey === committed.current) {
      // Off a single checklist, or back on the committed one: a pick replaced before it settled does nothing.
      cancel();
      return;
    }
    settleLater({ key: liveKey, pick });
  }, [open, drill, anySport, liveKey, liveTitle, liveVariant, settleLater, cancel]);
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
  /** A pick that waits for its button: given to the run, then the panel folds. */
  const use = (choice: Choice) => {
    if (skipped || choice.key !== committed.current) {
      cancel();
      folding.current = true;
      commit(choice);
      folding.current = false;
    }
    setSkipped(false);
    close();
  };

  // "Any sport" heads the Sports column.
  const columns = state.columns.map((column) =>
    column.step !== "sport" || !column.items
      ? column
      : { ...column, items: [ANY_SPORT, ...column.items], selectedId: anySport ? ANY_SPORT.id : column.selectedId },
  );

  return (
    <>
      <NeonButton
        ref={button}
        variant="secondary"
        outline
        className={WRAP}
        aria-expanded={open}
        aria-controls="intake-set-panel"
        onClick={() => onOpenChange(!open)}
      >
        {label}
      </NeonButton>
      {open && (
        <div id="intake-set-panel" className="order-last w-full space-y-3 border-t border-rule pt-3">
          <Cascade
            state={{ ...state, columns }}
            onDrill={(next) => {
              clearAnnounce();
              const any = next.sport === ANY_SPORT.id;
              setAnySport(any);
              setDrill(any ? EMPTY_DRILL : next);
              setSkipped(false);
            }}
            label="Sport, year, brand, set and variant"
            inPanel
            onStop={() => {
              if (live) close();
            }}
            onReachedChecklist={() => {
              if (!target) return false;
              if (!target.live) {
                // Any sport, or an insert with parallels: the caret goes to the button it waits for.
                useButton.current?.focus();
                return !!useButton.current;
              }
              // A variant picked: the run takes it and the panel folds back
              // into the button, which takes the caret.
              if (target.key !== committed.current) settleLater({ key: target.key, pick: target.pick });
              close();
              return true;
            }}
          />
          {!live && committedPick && !stands && (
            <p className="m-0 text-sm text-ink-2">{`Still matching in ${committedPick.title}.`}</p>
          )}
          {target && (
            <div className="flex flex-wrap gap-2">
              <NeonButton
                ref={useButton}
                variant="primary"
                className={`${WRAP} max-sm:min-h-11`}
                onClick={() => (target.live ? close() : use(target))}
              >
                Use {target.pick.title}
              </NeonButton>
              {target.only && (
                <NeonButton variant="secondary" outline className={`${WRAP} max-sm:min-h-11`} onClick={() => use(target.only!)}>
                  {`Only ${target.only.pick.title}`}
                </NeonButton>
              )}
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
                setCommittedPick(null);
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
