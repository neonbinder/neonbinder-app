import { useCallback, useEffect, useRef, useState } from "react";
import type { Id } from "../../../../convex/_generated/dataModel";
import { roleField, type StintRole } from "../../../../lib/players/stint-role";
import NeonButton from "../../../modules/NeonButton";
import CareerTeamEntry, { type CareerTeamAdded } from "../../CareerTeamEntry";
import { useInlinePart } from "../inline-stack";
import { useManagingStintLabel } from "./use-sport-value";

/**
 * NEO-645 — "+ Add stint": the career entry form (team search, years), opened
 * inline under a player's career row. Only a team NeonBinder holds can be
 * added (`knownTeamsOnly`); a team it lacks is made first, in the row's New
 * team form. `onAdd` writes the stint to the player (`players.addStint`) and
 * resolves true when it went through, which closes the form.
 *
 * NEO-657 — `prefill` opens the form already holding a stint (a team NB holds,
 * and its years). It is the same form and the same `onAdd`: the operator
 * changes what is wrong, then "+ Add" (or Enter on a year) writes it, and
 * closing it (Esc) writes nothing. While it is that open prefilled form,
 * `onDraft` hears what + Add would add, so the walk's Save & next can add it as
 * shown. Closing it, or reopening with "+ Add stint", is a plain empty form
 * with no `onDraft`.
 *
 * NEO-842 — `addToCareer` (a career gap with a set year) swaps "+ Add stint"
 * for "Add to career": the button opens this same form, prefilled with the
 * gap's team and the default stint. It writes nothing. While the form is open,
 * however it opened, neither button is rendered. The form has a Clear button;
 * `onEmptyChange` hears when it holds nothing (Clear or by hand: the same), and
 * `cleared` (the walk remembers a clear) keeps the form from opening by itself.
 */
export type StintPrefill = {
  teamId: Id<"teams">;
  /** The team's full name, as the form shows it. */
  name: string;
  fromYear: number;
  toYear?: number;
  /** NEO-715: "manager" for a card carrying the MGR chip; the Manager box opens ticked. NEO-858: a loaded "coach" opens with Coach ticked. */
  role?: StintRole;
};

export type AddToCareer = {
  /** The gap's team and its default stint: what pressing the button opens the form holding. */
  prefill: StintPrefill;
  /** Another player's gap is on the card too: the button's name carries the player. */
  multi: boolean;
  /** This player has another gap on the card: the team joins the button's name. */
  nameTeam?: string;
  /** The line that says what Save & next does with the gap, for an MGR card. */
  describedBy?: string;
  /** Pressed: the walk forgets that this gap was cleared. */
  onPress?: () => void;
};

export default function AddStintEntry({
  playerName,
  sportId,
  leafId,
  disabled,
  onAdd,
  prefill,
  cleared = false,
  onDraft,
  onEmptyChange,
  addToCareer,
  gapRow = false,
  nameTeam,
}: {
  playerName: string;
  sportId: Id<"selectorOptions">;
  leafId: Id<"selectorOptions">;
  disabled: boolean;
  onAdd: (entry: CareerTeamAdded & { teamId: Id<"teams"> }) => Promise<boolean>;
  prefill?: StintPrefill;
  /** The walk remembers the operator emptied this form: it does not open by itself. */
  cleared?: boolean;
  onDraft?: (draft: (CareerTeamAdded & { teamId: Id<"teams"> }) | null) => void;
  /** While the form opened with a stint is open: whether it holds nothing at all. */
  onEmptyChange?: (empty: boolean) => void;
  addToCareer?: AddToCareer;
  /**
   * The form belongs to a career gap row, which offers "Add to career" once the
   * set's year is known. Its form hears the draft and the emptying however it
   * opened, so a form opened before the year arrived still counts.
   */
  gapRow?: boolean;
  /** This player has another gap on the card: the team joins the names of the form and its controls. */
  nameTeam?: string;
}) {
  const [open, setOpen] = useState(prefill !== undefined && !cleared);
  // NEO-771: the Manager box reads the player's sport's own word for it.
  const managerLabel = useManagingStintLabel(sportId);
  /** The form is the one opened with the prefill and nothing has closed it. */
  const [prefilled, setPrefilled] = useState(prefill !== undefined && !cleared);
  /** The stint "Add to career" opened the form with (until the form closes). */
  const [pressed, setPressed] = useState<StintPrefill | undefined>(undefined);
  // One instance for the row's life: the form follows the prefill prop rather
  // than being remounted, so close() finds its button to return focus to. A
  // prefill that arrives later (the card's Team answered after the player was
  // made) opens it; one that goes away (the stint is written) closes it.
  const hasPrefill = prefill !== undefined;
  const [sawPrefill, setSawPrefill] = useState(hasPrefill);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const scopeRef = useRef<HTMLDivElement | null>(null);
  // The form's element, as state, so a render can ask where focus is while the
  // form is still mounted (a ref is not readable during render).
  const [scopeEl, setScopeEl] = useState<HTMLDivElement | null>(null);
  const attachScope = useCallback((el: HTMLDivElement | null) => {
    scopeRef.current = el;
    setScopeEl(el);
  }, []);
  // The prefill going away closes the form from outside, so close() never
  // runs. If focus was inside the form (still mounted during this render), it
  // would drop to <body>; count a ticket here and restore it to "+ Add stint"
  // after the commit.
  const [focusTicket, setFocusTicket] = useState(0);
  if (hasPrefill !== sawPrefill) {
    setSawPrefill(hasPrefill);
    setOpen(hasPrefill && !cleared);
    setPrefilled(hasPrefill && !cleared);
    if (!hasPrefill) setPressed(undefined);
    // The form closes from outside (the prefill went, or arrived on a cleared form), so close() never runs.
    if (!(hasPrefill && !cleared) && scopeEl?.contains(document.activeElement)) {
      setFocusTicket(focusTicket + 1);
    }
  }
  useEffect(() => {
    if (focusTicket === 0) return;
    requestAnimationFrame(() => {
      // Only re-home focus the unmount dropped; a user who moved on in that frame keeps theirs.
      const active = document.activeElement;
      if (active && active !== document.body) return;
      buttonRef.current?.focus({ preventScroll: true });
    });
  }, [focusTicket]);
  // A plain form (opened before the year was known, holding no stint) starts
  // empty: that is not a clear. Only an emptying after it held something is
  // reported. A prefilled form starts holding its stint, so every report counts.
  const heldSomething = useRef(false);
  const reportEmpty = (empty: boolean) => {
    if (!empty) heldSomething.current = true;
    else if (!heldSomething.current) return;
    onEmptyChange?.(empty);
  };
  useEffect(() => {
    if (!open) heldSomething.current = false;
  }, [open]);
  const named = nameTeam ? `${playerName}, ${nameTeam}` : playerName;
  const close = () => {
    setOpen(false);
    setPrefilled(false);
    setPressed(undefined);
    requestAnimationFrame(() => buttonRef.current?.focus({ preventScroll: true }));
  };
  useInlinePart(open, close, scopeRef);

  if (open) {
    // The stint "Add to career" opened it with wins over the card's own prefill.
    const shown = pressed ?? prefill;
    const asPrefilled = prefilled && shown !== undefined;
    return (
      <div
        ref={attachScope}
        {...(asPrefilled
          ? { role: "group", "aria-label": `New stint for ${named}, prefilled from the card` }
          : {})}
      >
        <CareerTeamEntry
          sportId={sportId}
          contextOptionId={leafId}
          stagedNames={[]}
          knownTeamsOnly
          label={named}
          managerLabel={managerLabel}
          disabled={disabled}
          clearable
          onDone={close}
          {...(asPrefilled
            ? {
                load: {
                  token: 1,
                  name: shown.name,
                  teamId: shown.teamId,
                  fromYear: shown.fromYear,
                  ...(shown.toYear !== undefined ? { toYear: shown.toYear } : {}),
                  ...roleField(shown.role),
                },
              }
            : {})}
          {...(asPrefilled || gapRow
            ? {
                onEmptyChange: asPrefilled ? onEmptyChange : reportEmpty,
                onDraftChange: (draft: CareerTeamAdded | null) =>
                  onDraft?.(draft?.teamId ? { ...draft, teamId: draft.teamId } : null),
              }
            : {})}
          onAdd={async (entry) => {
            if (!entry.teamId) return;
            const ok = await onAdd({ ...entry, teamId: entry.teamId });
            if (ok) close();
          }}
        />
      </div>
    );
  }
  if (addToCareer) {
    return (
      <NeonButton
        ref={buttonRef}
        size="1"
        aria-label={`Add to career${
          addToCareer.multi ? ` for ${playerName}${addToCareer.nameTeam ? `, ${addToCareer.nameTeam}` : ""}` : ""
        }`}
        aria-describedby={addToCareer.describedBy}
        aria-disabled={disabled ? true : undefined}
        onClick={() => {
          addToCareer.onPress?.();
          setPressed(addToCareer.prefill);
          setPrefilled(true);
          setOpen(true);
        }}
      >
        Add to career
      </NeonButton>
    );
  }
  return (
    <NeonButton
      ref={buttonRef}
      size="1"
      variant="secondary"
      outline
      aria-label={`+ Add stint for ${named}`}
      aria-disabled={disabled ? true : undefined}
      onClick={() => setOpen(true)}
    >
      + Add stint
    </NeonButton>
  );
}
