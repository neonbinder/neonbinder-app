import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { hasAttribute } from "../../../../convex/lib/cardAttributes";
import { stintCountsForYear } from "../../../../convex/lib/careerCoverage";
import { defaultGapStint } from "../../../../convex/lib/careerGapStint";
import { useAnswered } from "../answered";
import { useBeforeSave } from "../before-save";
import type { TidyCardContext, TidyRow } from "../tile-types";
import { useWalkMemory } from "../walk-memory";
import AddStintEntry, { type AddToCareer, type StintPrefill } from "./AddStintEntry";
import type { TidyWrite } from "./tidy-write";
import type { StintRole } from "../../../../lib/players/stint-role";

type Ctx = NonNullable<TidyCardContext>;

/** One stint the form writes; NEO-678: `role` is "manager" when the Manager box is ticked. */
type Stint = { teamId: Id<"teams">; fromYear: number; toYear?: number; role?: StintRole };

/**
 * NEO-657 (Jason, 2026-11-23: "When adding a new player IF we know the team on
 * the card we should automatically create a new stint for the player for the
 * year of the card. It should be open and editable so that if that is not the
 * right years the admin can fix it."): for a player made on this card in this
 * sitting (the walk's memory), when the card carries exactly one NB team (the
 * tidy context's own `onCard`, never a name) and the set has a year, "+ Add
 * stint" is open already holding that team and the year as both From and To,
 * unless the career has a stint for that team that counts for the year
 * (`stintCountsForYear`, the career-gap rule). It needs one team on the card,
 * not one player: every player made on the card gets it, a career gap or not.
 * Nothing is stored.
 *
 * NEO-842 (Jason, 2026-12-15): its years are the career gap's default stint
 * (`defaultGapStint`): From the set's year alone for a set from this year, the
 * single season for an earlier one.
 *
 * NEO-715: a card carrying the MGR chip is a manager card. Its prefill is a
 * manager stint (the Manager box opens ticked), and any stint on the team for
 * the year, playing or managing, already covers it.
 */
export function stintPrefillFor(
  row: TidyRow,
  context: Ctx,
  playerId: string,
  setYear: number | undefined,
  madeOnCard: boolean,
): StintPrefill | undefined {
  const player = context.players.find((p) => p.playerId === playerId);
  const cardTeams = context.teams.filter((t) => t.onCard);
  const cardTeam = cardTeams.length === 1 ? cardTeams[0] : undefined;
  if (!madeOnCard || !player || !cardTeam || setYear === undefined) return undefined;
  const manager = hasAttribute(row.attributes, "MGR");
  // NEO-738: a managing stint counts like a playing one on every card.
  if (player.stints.some((s) => s.teamId === cardTeam.teamId && stintCountsForYear(s, setYear))) return undefined;
  return {
    teamId: cardTeam.teamId,
    name: cardTeam.name,
    ...defaultGapStint(setYear),
    ...(manager ? { role: "manager" as const } : {}),
  };
}

/**
 * NEO-842: what "Add to career" opens the form holding for a career gap: the
 * gap's own team and `defaultGapStint(setYear)`, a manager stint on an MGR
 * card. Undefined without a set year or when the context does not name the team.
 */
export function gapStintPrefill(
  row: TidyRow,
  context: Ctx,
  teamId: string,
  setYear: number | undefined,
): StintPrefill | undefined {
  const team = context.teams.find((t) => t.teamId === teamId);
  if (!team || setYear === undefined) return undefined;
  return {
    teamId: team.teamId,
    name: team.name,
    ...defaultGapStint(setYear),
    ...(hasAttribute(row.attributes, "MGR") ? { role: "manager" as const } : {}),
  };
}

/**
 * "+ Add stint" under a player's career row, with the NEO-657 prefill when it
 * applies. "+ Add" writes the stint as shown; Esc closes the form and writes
 * nothing; Save & next with the prefilled form still open adds what it shows
 * (`useBeforeSave`) and tells the walk which gap it wrote for, so the walk's own
 * default stint for that gap is not written on top of it.
 *
 * NEO-842: on a career gap row (`gapTeamId`, with a set year) the closed button
 * is "Add to career", which opens the form holding the gap's default stint. The
 * form belongs to that gap, whatever team it is changed to. A form emptied (the
 * Clear button, or by hand) is remembered by the walk for this card, player and
 * team: Save & next then adds no stint for that gap, Esc and Back keep it so,
 * and the form does not open by itself. Pressing "Add to career" forgets it.
 */
export default function CareerStintEntry({
  row,
  context,
  playerId,
  setYear,
  leafId,
  write,
  gapTeamId,
  multi = false,
  nameTeam,
  describedBy,
}: {
  row: TidyRow;
  context: Ctx;
  playerId: string;
  setYear: number | undefined;
  leafId: Id<"selectorOptions">;
  write: TidyWrite;
  /** The career gap this row is for (its team), when it is a gap row. */
  gapTeamId?: string;
  /** More than one gap is on the card: "Add to career" carries the player's name. */
  multi?: boolean;
  /**
   * One player has more than one gap on the card: this row's team, added to the
   * names of its button, form and controls so they differ from the other row's.
   */
  nameTeam?: string;
  /** The line saying what Save & next does with the gap, for "Add to career" on an MGR card. */
  describedBy?: string;
}) {
  const addStint = useMutation(api.players.addStint);
  const answered = useAnswered();
  const memory = useWalkMemory();
  // What the open prefilled form would add right now (null when it is closed,
  // or holds nothing addable). Save & next adds it as shown.
  const [draft, setDraft] = useState<Stint | null>(null);
  const player = context.players.find((p) => p.playerId === playerId);

  const writeStint = (stint: Stint): Promise<boolean> =>
    write.run(
      () =>
        addStint({
          playerId: playerId as Id<"players">,
          teamId: stint.teamId,
          fromYear: stint.fromYear,
          ...(stint.toYear !== undefined ? { toYear: stint.toYear } : {}),
          // NEO-678: the form's Manager box.
          ...(stint.role === "manager" ? { role: "manager" as const } : {}),
        }),
      "Couldn't add that stint. Try again.",
    );

  const autoPrefill = stintPrefillFor(row, context, playerId, setYear, memory.madeOnCard(row._id, playerId));
  // The gap this row's form belongs to: its own team, never the one the form is changed to.
  const keyTeamId = gapTeamId ?? autoPrefill?.teamId;
  const cleared = keyTeamId !== undefined && memory.gapCleared(row._id, playerId, keyTeamId);
  const gapPrefill = gapTeamId !== undefined ? gapStintPrefill(row, context, gapTeamId, setYear) : undefined;

  useBeforeSave(draft !== null, async (wrote) => {
    if (!draft || !player) return true;
    const ok = await writeStint(draft);
    if (ok) wrote(player.playerId, gapTeamId ?? draft.teamId);
    return ok;
  });
  if (!player) return null;

  const addToCareer: AddToCareer | undefined =
    gapTeamId !== undefined && gapPrefill !== undefined
      ? {
          prefill: gapPrefill,
          multi,
          nameTeam,
          describedBy,
          onPress: () => memory.setGapCleared(row._id, playerId, gapTeamId, false),
        }
      : undefined;

  return (
    <AddStintEntry
      prefill={autoPrefill}
      cleared={cleared}
      addToCareer={addToCareer}
      gapRow={gapTeamId !== undefined}
      nameTeam={nameTeam}
      onDraft={(next) => {
        setDraft(next);
        // A stint the form can add again (a full refill after Clear) is no clear.
        if (next !== null && keyTeamId !== undefined) memory.setGapCleared(row._id, playerId, keyTeamId, false);
      }}
      onEmptyChange={(empty) => {
        // An emptied form is a clear; a partly refilled one stays so until it can be added.
        if (empty && keyTeamId !== undefined) memory.setGapCleared(row._id, playerId, keyTeamId, true);
      }}
      playerName={player.name}
      sportId={player.sportId}
      leafId={leafId}
      disabled={write.busy}
      onAdd={async (entry) => {
        const ok = await writeStint({
          teamId: entry.teamId,
          fromYear: entry.fromYear,
          ...(entry.toYear !== undefined ? { toYear: entry.toYear } : {}),
          ...(entry.role === "manager" ? { role: "manager" as const } : {}),
        });
        if (ok) {
          // Written: whatever the form was emptied to on the way is no clear.
          if (keyTeamId !== undefined) memory.setGapCleared(row._id, playerId, keyTeamId, false);
          answered();
        }
        return ok;
      }}
    />
  );
}
