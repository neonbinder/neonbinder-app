import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import NeonButton from "@/components/modules/NeonButton";
import type { Id } from "@/convex/_generated/dataModel";
import { variantShownParts } from "@/lib/collection/variant-words";
import Cascade from "../catalog/Cascade";
import { DRILL_STEPS, EMPTY_DRILL, type Drill, type DrillStep } from "../catalog/drill";
import { useDrillState, type DrillState } from "../catalog/useDrillState";
import { useSettledPick } from "../catalog/useSettledPick";
import { useTransientMessage } from "../catalog/useTransientMessage";
import type { DrillItem } from "../data/types";
import { pickKeyOf, type VariantPick } from "./heldIntake";

/** A pick the run can be given, with its key (`pickKeyOf`). */
interface Choice {
  key: string;
  pick: VariantPick;
}

interface Target extends Choice {
  /** A single checklist with nothing under it: it follows the drill live (NEO-781). */
  live: boolean;
  /** NEO-939, an insert with parallels: the "Only" choice beside the insert and its parallels. */
  only?: Choice;
}

/** Where the drill stands: a row, or (NEO-939) "Any sport". */
export interface SetDrill {
  drill: Drill;
  anySport: boolean;
}

const NOTHING_PICKED: SetDrill = { drill: EMPTY_DRILL, anySport: false };

/** NEO-939: the row at the top of the Sports column. */
const ANY_SPORT: DrillItem = { id: "any-sport", level: "sport", name: "Any sport", hasChildren: false };

/** Long titles wrap rather than clip. */
const WRAP = "h-auto min-h-8 max-w-full whitespace-normal py-1";

/** A picked row's title as the server reads it, for a pick that is not a checklist. */
function rowTitle(state: DrillState, step: DrillStep): string | null {
  // From the sport down to the variant type the drill's own title is the row's.
  if (step !== "variant" && step !== "sub") return state.title;
  const item = (at: DrillStep) => {
    const column = state.columns.find((c) => c.step === at);
    return column?.items?.find((i) => i.id === column.selectedId);
  };
  const season = item("year")?.name;
  // A set listed in the brand column has no Sets column of its own (NEO-527).
  const set = item("set") ?? item("brand");
  const row = item(step);
  if (!season || !set || !row) return null;
  let name = row.displayName?.trim() || row.name;
  const insert = step === "sub" ? item("variant") : undefined;
  if (insert) {
    const parts = variantShownParts({
      name: row.name,
      displayName: row.displayName,
      insertName: insert.name,
      insertDisplayName: insert.displayName,
    });
    name = parts.insert ? `${parts.insert} ${parts.parallel}` : parts.parallel;
  }
  return `${season} ${set.name} ${name}`;
}

/** What the drill stands on: null with nothing that can be used. */
function targetOf(state: DrillState, anySport: boolean, wide: boolean): Target | null {
  const { checklist } = state;
  const single = checklist?.variantId
    ? {
        key: checklist.variantId,
        pick: { variantId: checklist.variantId as Id<"selectorOptions">, title: state.checklistTitle ?? checklist.name },
      }
    : null;
  if (!wide) return single ? { ...single, live: true } : null;
  if (anySport) return { key: "any", pick: { scope: { kind: "any" }, title: ANY_SPORT.name }, live: false };
  const step = [...DRILL_STEPS].reverse().find((s) => state.drill[s] !== null);
  if (!step) return null;
  const rowId = state.drill[step] as Id<"selectorOptions">;
  const scoped = (title: string) => {
    const pick: VariantPick = { scope: { kind: "row", rowId }, title };
    return { key: pickKeyOf(pick)!, pick, live: false };
  };
  if (single && checklist && checklist.id === rowId) {
    // The wider pick reads apart from the one checklist: the same words the run's `pickTitle` carries.
    return checklist.hasChildren
      ? { ...scoped(`${single.pick.title} and its parallels`), only: single }
      : { ...single, live: true };
  }
  if (state.pending) return null;
  const title = rowTitle(state, step);
  return title ? scoped(title) : null;
}

/**
 * The set pick: the collection's own cascade (sport to variant) behind one
 * button that folds back once a set is picked (the demo's `SetButton`, on the
 * real catalog).
 *
 * NEO-939, where wide picks are on (`wide`): any level can be used, not only a
 * checklist, and "Any sport" heads the sports. A single checklist with nothing
 * beneath still commits live; a wider pick (and an insert with parallels) waits
 * for its button.
 */
export default function RealSetButton({
  open,
  onOpenChange,
  current,
  currentKey,
  runOpen = false,
  wide,
  restore,
  onPick,
  onFold,
  onReturn,
  buttonRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  current: string | null;
  /** The pick the run (or the setup) is pinned to now (`pickKeyOf`). */
  currentKey: string | null;
  /** NEO-939: a run is open, so a wide pick made with "Use" is said aloud once it lands. */
  runOpen?: boolean;
  wide: boolean;
  /** NEO-939: an open wide run's pick, where the drill stands until the collector moves it. */
  restore: SetDrill | null;
  /**
   * A pick the screen below should follow now (live, before the panel folds).
   * True when the pick took effect; false when it was held back or refused (NEO-795).
   */
  onPick: (pick: VariantPick) => Promise<boolean>;
  /** The panel folded after `onPick` took a new pick while it was open. */
  onFold: (pick: VariantPick) => void;
  /** A pick made in the open panel came back to the run's own. */
  onReturn: () => boolean;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  const [picked, setPicked] = useState<SetDrill | null>(null);
  const at = picked ?? restore ?? NOTHING_PICKED;
  const anySport = wide && at.anySport;
  const { message: announce, say: setAnnounce, clear: clearAnnounce } = useTransientMessage(open);
  // NEO-939: outside the panel, which folds on "Use" before the run has the pick.
  const { message: used, say: sayUsed } = useTransientMessage(true);
  /** The wide pick pressed with "Use" that the run has yet to take. */
  const awaited = useRef<{ key: string; title: string } | null>(null);
  const tookPick = useEffectEvent((key: string) => {
    const pressed = awaited.current;
    if (!pressed || pressed.key !== key) return;
    awaited.current = null;
    sayUsed(`Cards are matched in ${pressed.title}.`);
  });
  useEffect(() => {
    if (currentKey) tookPick(currentKey);
  }, [currentKey]);
  // NEO-781: subscribed while the tab is mounted, not just while the panel is open. Closing
  // would skip the queries, and a reopen inside one round trip would paint the cached
  // columns, focus the deepest box, then see the server's answer drop them and rebuild
  // them unfocused. Each column read is capped (MAX_DRILL_ITEMS) and holds counts it stored.
  const state = useDrillState(anySport ? EMPTY_DRILL : at.drill, true);
  const target = targetOf(state, anySport, wide);
  const live = target?.live ? target : null;
  const useButton = useRef<HTMLButtonElement>(null);
  /** The drill as the panel opened: only a pick made after that drives the update. */
  const pickedAtOpen = useRef(picked);
  const noteOpen = useEffectEvent(() => {
    pickedAtOpen.current = picked;
  });
  useEffect(() => {
    if (open) noteOpen();
  }, [open]);
  /** The last pick `onPick` took while the panel was open; cleared by the fold. */
  const landed = useRef<VariantPick | null>(null);
  const folding = useRef(false);
  const commit = (pick: VariantPick) => {
    landed.current = pick;
    const quiet = folding.current;
    // A live commit says so once it took effect; a fold says nothing (the Set button names it).
    void onPick(pick).then((applied) => {
      if (applied && !quiet) setAnnounce(`Cards are matched in ${pick.title}.`);
    });
  };
  /**
   * Back on the run's own pick: one that was held back no longer stands, so it never folds.
   * Not when that pick is the one that landed (a live commit that took effect).
   */
  const returned = (key: string) => {
    if (landed.current && pickKeyOf(landed.current) === key) return;
    if (onReturn()) landed.current = null;
  };
  const returnedOnEffect = useEffectEvent(returned);
  const { set: settleLater, flush, cancel } = useSettledPick<VariantPick>(commit);
  const liveKey = live?.key ?? null;
  const liveTitle = live?.pick.title ?? null;
  const onCurrent = currentKey !== null && (target?.key === currentKey || target?.only?.key === currentKey);
  useEffect(() => {
    if (!open) return;
    const moved = picked !== pickedAtOpen.current;
    // The remembered drill is not a pick: only a row picked since the panel opened drives the update.
    if (!moved || !liveKey || liveTitle === null || liveKey === currentKey) {
      // Back up the drill, or back on the run's own pick: one replaced before it settled does nothing.
      cancel();
      if (moved && onCurrent && currentKey) returnedOnEffect(currentKey);
      return;
    }
    settleLater({ variantId: liveKey as Id<"selectorOptions">, title: liveTitle });
  }, [open, picked, liveKey, liveTitle, currentKey, onCurrent, settleLater, cancel]);
  /** Commit what is pending at once, and tell the screen the panel folded if a pick landed. */
  const settle = () => {
    folding.current = true;
    flush();
    folding.current = false;
    const pick = landed.current;
    landed.current = null;
    if (pick) onFold(pick);
  };
  const settleOnClose = useEffectEvent(settle);
  useEffect(() => {
    // The panel closed some other way (the Set button, another panel): what was picked still counts.
    if (!open) settleOnClose();
  }, [open]);
  const close = () => {
    settle();
    onOpenChange(false);
    requestAnimationFrame(() => buttonRef.current?.focus());
  };
  /** A pick that waits for its button: given to the run, then the panel folds. */
  const use = (choice: Choice) => {
    if (choice.key === currentKey) returned(choice.key);
    else {
      awaited.current = runOpen && choice.pick.scope ? { key: choice.key, title: choice.pick.title } : null;
      cancel();
      folding.current = true;
      commit(choice.pick);
      folding.current = false;
    }
    close();
  };

  // "Any sport" heads the Sports column.
  const shown: DrillState = wide
    ? {
        ...state,
        columns: state.columns.map((column) =>
          column.step !== "sport" || !column.items
            ? column
            : { ...column, items: [ANY_SPORT, ...column.items], selectedId: anySport ? ANY_SPORT.id : column.selectedId },
        ),
      }
    : state;
  const offRun = wide
    ? !live && !state.pending && !onCurrent
    : !state.checklist;

  return (
    <>
      <NeonButton
        ref={buttonRef}
        variant="secondary"
        outline
        className={wide ? WRAP : undefined}
        aria-expanded={open}
        aria-controls="intake-set-panel"
        onClick={() => onOpenChange(!open)}
      >
        Set: {current ?? "pick one"}
      </NeonButton>
      <p role="status" aria-live="polite" className="sr-only">
        {used}
      </p>
      {open && (
        <div id="intake-set-panel" className="order-last w-full space-y-3 border-t border-rule pt-3">
          {!wide && <p className="m-0 text-sm text-ink-2">Pick the set down to the variant. Cards are matched in it.</p>}
          <Cascade
            state={shown}
            onDrill={(next) => {
              clearAnnounce();
              awaited.current = null;
              const any = wide && next.sport === ANY_SPORT.id;
              setPicked({ drill: any ? EMPTY_DRILL : next, anySport: any });
            }}
            label="Sport, year, brand, set and variant"
            inPanel
            onStop={() => {
              if (live) close();
            }}
            onReachedChecklist={() => {
              if (!target) return false;
              if (!target.live) {
                // Any sport, or a row with no checklist under it: the caret goes to the button it waits for.
                useButton.current?.focus();
                return !!useButton.current;
              }
              // A checklist picked: the run takes it and the panel folds back
              // into the button, which takes the caret.
              if (target.key !== currentKey) settleLater(target.pick);
              else returned(target.key);
              close();
              return true;
            }}
          />
          {offRun && current && <p className="m-0 text-sm text-ink-2">{`Still matching in ${current}.`}</p>}
          {target && (
            <div className="flex flex-wrap gap-2">
              <NeonButton
                ref={useButton}
                variant="primary"
                className={wide ? `${WRAP} max-sm:min-h-11` : "max-sm:min-h-11"}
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
        </div>
      )}
    </>
  );
}
