import { useId } from "react";
import type { Id } from "../../../../convex/_generated/dataModel";
import { hasAttribute } from "../../../../convex/lib/cardAttributes";
import { sortTeamYears } from "../../../../lib/players/team-tenure";
import type { TidyCardContext, TidyRow } from "../tile-types";
import CareerStintEntry from "./CareerStintEntry";
import { careerSwapOptions } from "./career-swap";
import { NO_CAREER_TEXT, careerLineText, noStintText } from "./copy";
import { COACH_STINT_LABEL } from "../../../../lib/players/stint-role";
import { aOrAn, inSentence } from "../../../../lib/players/managing-stint-label";
import { useManagingStintLabel } from "./use-sport-value";
import type { TidyWrite } from "./tidy-write";
import { useWalkMemory } from "../walk-memory";

type Ctx = NonNullable<TidyCardContext>;

/**
 * NEO-645 — a player already in NeonBinder whose career has no stint for the
 * team this card shows (`careerGap`, blue). Never a stop: the card's team is
 * not wrong, the career may just be short.
 *
 * The default is main's: Save & next with the gap still open adds the stint
 * from the set's year (`tidyCards.saveCard`, `defaultGapStint`). Nothing
 * records that the gap was seen (NEO-656): it is blue for as long as the data
 * holds it. A wrong team is Change on the Team tile, never here.
 *
 * NEO-842 (Jason, 2026-12-15): "Add to career" no longer writes. It opens the
 * career form (`CareerStintEntry`) holding this gap's team and that same
 * default stint, and replaces "+ Add stint" while the set has a year; it is not
 * shown while the form is open. A form the operator emptied (Clear, or by hand)
 * says Save & next leaves the career as it is: a person pictured in the team's
 * uniform may not be on the team, and the card keeps its team with no stint.
 *
 * NEO-657: the form also carries the new player's prefill from the card's team;
 * see there.
 */
export default function CareerGapRow({
  row,
  context,
  playerId,
  teamId,
  setYear,
  leafId,
  multi,
  sameTeamNames,
  write,
}: {
  row: TidyRow;
  context: Ctx;
  playerId: string;
  teamId: string;
  setYear: number | undefined;
  leafId: Id<"selectorOptions">;
  multi: boolean;
  /**
   * One player has more than one gap on the card: this row's team joins the
   * names of its group, button, form and controls, and the cleared hint.
   */
  sameTeamNames?: boolean;
  write: TidyWrite;
}) {
  const memory = useWalkMemory();
  const defaultHintId = useId();
  const player = context.players.find((p) => p.playerId === playerId);
  const team = context.teams.find((t) => t.teamId === teamId);
  // NEO-771: a managing stint is called what the player's sport calls it.
  const managerLabel = useManagingStintLabel(player?.sportId);
  if (!player) return null;

  const noCareer = player.stints.length === 0 && !player.stintsMore;
  // NEO-738 — `player.stints` is the whole career, a managing stint counting
  // like a playing one (every rule here reads it). The chips label a managing
  // stint with the sport's word for it ("Manager", "Head coach"), in career
  // order as admin Career history lists them.
  const chips = sortTeamYears(player.stints);
  // The Team tile offers swap pills for this gap on the same inputs (`careerSwapOptions`).
  const offersSwap = careerSwapOptions({ stints: player.stints, teamsOnCard: row.teamOnCardIds ?? [], setYear }).length > 0;

  // NEO-715: on an MGR card the default stint is a manager stint, and the hint says so.
  const managerCard = hasAttribute(row.attributes, "MGR");
  // NEO-842: the operator emptied this gap's form, so Save & next adds no stint for it.
  const cleared = memory.gapCleared(row._id, playerId, teamId);
  // NEO-842: two gaps for one player read the same by name; the team tells them apart.
  const nameTeam = sameTeamNames ? team?.name : undefined;
  return (
    <div
      role="group"
      aria-label={`Career ${player.name}${nameTeam ? `, ${nameTeam}` : ""}`}
      className="grid gap-1.5"
    >
      <p className="text-sm text-ink wrap-anywhere">
        <span className="font-medium">{player.name}:</span>{" "}
        <span>{noCareer ? NO_CAREER_TEXT : noStintText(team?.name, setYear)}</span>
      </p>
      {chips.length > 0 && (
        <ul aria-label={`Career on file for ${player.name}`} className="flex flex-wrap gap-1.5">
          {chips.map((s, i) => (
            <li
              key={`${s.role ?? "playing"}:${s.teamId}:${s.fromYear ?? ""}:${i}`}
              className="rounded-full border border-control bg-raised px-2 py-0.5 text-xs text-ink-2 wrap-anywhere"
            >
              {careerLineText(s.teamName, s.fromYear, s.toYear)}
              {s.role === undefined ? "" : ` · ${s.role === "coach" ? COACH_STINT_LABEL : managerLabel}`}
            </li>
          ))}
          {player.stintsMore && <li className="text-xs text-ink-3">and more</li>}
        </ul>
      )}
      {setYear !== undefined && (
        // A live region, so the change on Clear is spoken while focus stays on the team box.
        <p id={defaultHintId} role="status" className="text-xs text-ink-2">
          {cleared
            ? `Save & next leaves the career as it is${nameTeam ? ` for ${nameTeam}` : ""}.`
            : managerCard
              ? `Save & next adds it to the career as ${aOrAn(managerLabel)} ${inSentence(managerLabel)}.`
              : "Save & next adds it to the career."}
        </p>
      )}
      {offersSwap && <p className="text-xs text-ink-2">Or swap the card&apos;s team below.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <CareerStintEntry
          row={row}
          context={context}
          playerId={playerId}
          setYear={setYear}
          leafId={leafId}
          write={write}
          gapTeamId={teamId}
          multi={multi}
          nameTeam={nameTeam}
          describedBy={managerCard && !cleared ? defaultHintId : undefined}
        />
      </div>
    </div>
  );
}
