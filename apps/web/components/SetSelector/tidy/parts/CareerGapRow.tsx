import { useId } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { hasAttribute } from "../../../../convex/lib/cardAttributes";
import { defaultGapStint } from "../../../../convex/lib/careerGapStint";
import { sortTeamYears } from "../../../../lib/players/team-tenure";
import NeonButton from "../../../modules/NeonButton";
import { useAnswered } from "../answered";
import type { TidyCardContext, TidyRow } from "../tile-types";
import CareerStintEntry from "./CareerStintEntry";
import { careerSwapOptions } from "./career-swap";
import { NO_CAREER_TEXT, NO_PLAYING_CAREER_TEXT, careerLineText, noStintText } from "./copy";
import type { TidyWrite } from "./tidy-write";

type Ctx = NonNullable<TidyCardContext>;

/**
 * NEO-645 — a player already in NeonBinder whose career has no stint for the
 * team this card shows (`careerGap`, blue). Never a stop: the card's team is
 * not wrong, the career may just be short.
 *
 * The default is main's: "Add to career". Save & next with the gap still open
 * adds the stint from the set's year (`tidyCards.saveCard`, the same stint "Add
 * to career" writes: `defaultGapStint`). "Add to career" writes it to the
 * PLAYER now (`players.addStint`). Nothing records that the gap was seen
 * (NEO-656): it is blue for as long as the data holds it. A wrong team is
 * Change on the Team tile, never here.
 *
 * NEO-657: the "+ Add stint" under it (`CareerStintEntry`) carries the new
 * player's prefill from the card's team; see there.
 */
export default function CareerGapRow({
  row,
  context,
  playerId,
  teamId,
  setYear,
  leafId,
  multi,
  write,
}: {
  row: TidyRow;
  context: Ctx;
  playerId: string;
  teamId: string;
  setYear: number | undefined;
  leafId: Id<"selectorOptions">;
  multi: boolean;
  write: TidyWrite;
}) {
  const addStint = useMutation(api.players.addStint);
  const answered = useAnswered();
  const defaultHintId = useId();
  const player = context.players.find((p) => p.playerId === playerId);
  const team = context.teams.find((t) => t.teamId === teamId);
  if (!player) return null;

  const noCareer = player.stints.length === 0 && !player.stintsMore;
  // NEO-678 — with manager chips beside it, "No career" would read as wrong.
  const managesOnly = noCareer && ((player.managerStints?.length ?? 0) > 0 || !!player.managerStintsMore);
  // NEO-678 — the chips list the playing career and, labelled "Manager", the
  // managing stints (display only; every rule here reads `player.stints`), in
  // career order as admin Career history lists them.
  const chips = sortTeamYears<{
    teamId: string;
    teamName: string;
    fromYear?: number;
    toYear?: number;
    role?: "manager";
  }>([...player.stints, ...(player.managerStints ?? []).map((s) => ({ ...s, role: "manager" as const }))]);
  const suffix = multi ? ` for ${player.name}` : "";
  const disabled = write.busy ? true : undefined;
  // The Team tile offers swap pills for this gap on the same inputs (`careerSwapOptions`).
  const offersSwap = careerSwapOptions({ stints: player.stints, teamsOnCard: row.teamOnCardIds ?? [], setYear }).length > 0;

  // NEO-715: on an MGR card the default stint is a manager stint, and the hint says so.
  const managerCard = hasAttribute(row.attributes, "MGR");
  const add = async (stint: { teamId: Id<"teams">; fromYear: number; toYear?: number }): Promise<boolean> => {
    const ok = await write.run(
      () =>
        addStint({
          playerId: player.playerId,
          teamId: stint.teamId,
          fromYear: stint.fromYear,
          ...(stint.toYear !== undefined ? { toYear: stint.toYear } : {}),
          // NEO-715: a card carrying the MGR chip gets the manager stint.
          ...(managerCard ? { role: "manager" as const } : {}),
        }),
      "Couldn't add that stint. Try again.",
    );
    if (ok) answered();
    return ok;
  };
  return (
    <div role="group" aria-label={`Career ${player.name}`} className="grid gap-1.5">
      <p className="text-sm text-ink wrap-anywhere">
        <span className="font-medium">{player.name}:</span>{" "}
        <span>{managesOnly ? NO_PLAYING_CAREER_TEXT : noCareer ? NO_CAREER_TEXT : noStintText(team?.name, setYear)}</span>
      </p>
      {chips.length > 0 && (
        <ul aria-label={`Career on file for ${player.name}`} className="flex flex-wrap gap-1.5">
          {chips.map((s, i) => (
            <li
              key={`${s.role ?? "playing"}:${s.teamId}:${s.fromYear ?? ""}:${i}`}
              className="rounded-full border border-control bg-raised px-2 py-0.5 text-xs text-ink-2 wrap-anywhere"
            >
              {careerLineText(s.teamName, s.fromYear, s.toYear)}
              {s.role === "manager" ? " · Manager" : ""}
            </li>
          ))}
          {(player.stintsMore || player.managerStintsMore) && <li className="text-xs text-ink-3">and more</li>}
        </ul>
      )}
      {setYear !== undefined && (
        <p id={defaultHintId} className="text-xs text-ink-2">
          {managerCard ? "Save & next adds it to the career as a manager." : "Save & next adds it to the career."}
        </p>
      )}
      {offersSwap && <p className="text-xs text-ink-2">Or swap the card&apos;s team below.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {setYear !== undefined && (
          <NeonButton
            size="1"
            aria-label={`Add to career${suffix}`}
            aria-describedby={managerCard ? defaultHintId : undefined}
            aria-disabled={disabled}
            onClick={() => void add({ teamId: teamId as Id<"teams">, ...defaultGapStint(setYear) })}
          >
            Add to career
          </NeonButton>
        )}
        <CareerStintEntry
          row={row}
          context={context}
          playerId={playerId}
          setYear={setYear}
          leafId={leafId}
          write={write}
        />
      </div>
    </div>
  );
}
