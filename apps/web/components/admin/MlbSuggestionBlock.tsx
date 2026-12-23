import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { Link, useSearchParams } from "react-router";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { RadioButton } from "@/components/primitives/RadioButton";
import NeonButton from "@/components/modules/NeonButton";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import { reviewCountOf } from "@/lib/mlb-sync/review-count";
import { pendingGlyphTitle, type PendingSource } from "@/lib/mlb-sync/pending-note";
import { MLB_WORDS, SOURCE_WORDS, type SourceWords } from "@/lib/mlb-sync/source-words";
import { formatBirthDate } from "@/lib/players/birth-date";
import {
  DEFAULT_MANAGING_STINT_LABEL,
  aOrAn,
  inSentence,
  stintRoleLabel,
} from "@/lib/players/managing-stint-label";
import { COACH_STINT_LABEL } from "@/lib/players/stint-role";
import { stintRange } from "@/lib/players/stint-range";
import { teamFullName } from "@/lib/teams/team-name";
import { teamTextColor } from "@/lib/teams/team-text-color";
import { useTheme } from "@/src/theme/ThemeProvider";
import { surfaceHex } from "@/src/theme/tokens";

/**
 * NEO-677 — what MLB's nightly sync asks an operator, on Team and Player
 * Management.
 *
 * A suggestion is a question, never NB data: the server raises one when MLB
 * says something an NB row does not, and approving or dismissing it deletes it
 * (`convex/mlbSyncSuggestions.ts`). Nothing here remembers an answer. This file
 * is the whole client side of it:
 *
 *  - `useMlbReview` — the screen's count, its row badges and its "Needs review"
 *    list, read once so the toggle, the glyphs and the list cannot disagree;
 *  - `MlbReviewToggle`, `MlbReviewList`, `MlbPendingGlyph` — the master column;
 *  - `MlbSuggestionBlock` — the questions themselves, at the top of a detail
 *    panel.
 *
 * Admin screens may name MLB (CLAUDE.md, "Admin copy"). No MLB id ever reaches
 * the client: the view rows carry names, dates and NB ids only.
 *
 * NEO-771 — every source's questions share the block. Each row says which sync
 * raised it (`syncSource`, absent on MLB's), and its copy names that source:
 * "nflverse:" or "CFBD:" where an MLB row reads "MLB:" (`sourceOf`). A coach
 * question also says which weeks he coached that season when the source
 * gives them (nflverse does; CFBD's carries none, so it reads team and season).
 */

type Screen = "teams" | "players";
type View = FunctionReturnType<typeof api.mlbSyncSuggestions.forTarget>[number];
type TargetId = View["targetId"];
type Kind = View["kind"];

/** The same surface the team chips in the detail panels are measured on. */
const CHIP_SURFACE = "field" as const;

const KIND_LABEL: Record<Kind, string> = {
  teamName: "New name",
  teamParentClub: "Parent club",
  playerName: "Name",
  playerBirthDate: "Birth date",
  playerIdentity: "Which player",
  managerPlayingOverlap: "Playing and managing",
};

/** NEO-858: an overlap row for a coach reads "Playing and coaching". */
const COACH_OVERLAP_LABEL = "Playing and coaching";
const kindLabelOf = (row: View): string =>
  row.kind === "managerPlayingOverlap" && row.overlapRole === "coach"
    ? COACH_OVERLAP_LABEL
    : KIND_LABEL[row.kind];

/** NEO-771: the source that raised this row; a row with no `syncSource` is MLB's. */
const sourceOf = (row: View): SourceWords =>
  row.syncSource === undefined ? MLB_WORDS : SOURCE_WORDS[row.syncSource];

/**
 * NEO-771: the sport row's label ("Head coach") names football's stint only;
 * an MLB row (no `syncSource`) reads "Manager", as it always has.
 */
const stintLabelOf = (row: View, managingStintLabel: string): string =>
  row.syncSource === undefined ? DEFAULT_MANAGING_STINT_LABEL : managingStintLabel;

/**
 * NEO-858: the role word a row's own question is about. A coach question
 * (an identity row from a coach list, an overlap with a coach stint) says
 * "Coach" in every sport; any other row says what `stintLabelOf` says.
 */
const rowRoleLabelOf = (row: View, managingStintLabel: string): string =>
  row.source === "coach" || (row.kind === "managerPlayingOverlap" && row.overlapRole === "coach")
    ? COACH_STINT_LABEL
    : stintLabelOf(row, managingStintLabel);

/** NEO-771 (D18): a coach's first and last played week, as "weeks 6–17" or "week 6". */
function weeksText(weeks: View["weeks"]): string | null {
  if (weeks === undefined) return null;
  return weeks.first === weeks.last ? `week ${weeks.first}` : `weeks ${weeks.first}–${weeks.last}`;
}

/** A birth-date row with no MLB date is the admin's own question; its note lives on the player. */
const isActionable = (row: View): boolean =>
  !(row.kind === "playerBirthDate" && row.mlbBirthDate === undefined);

// ---------------------------------------------------------------------------
// The screen's read
// ---------------------------------------------------------------------------

/** The URL param that holds "Needs review" on, beside `?player=` / `?team=`. */
export const REVIEW_PARAM = "review";

/**
 * The count, the badged targets and (while "Needs review" is on) the list.
 *
 * The count is the number of targets (players or teams) with at least one
 * pending suggestion, the same thing the list's counter says, never the number
 * of suggestions.
 *
 * `on` lives in the URL (`?review=1`), so Back, refresh and a pasted link keep
 * review mode. It is written with `replace`: it is an in-view tweak, like the
 * league filter beside it. `on` reads false the moment the count reaches zero
 * (the toggle hides at zero, and a list the operator cannot leave would be a
 * trap) and the stale param is dropped.
 *
 * `sportId` (NEO-907, Players) is the screen's Sport filter: the list then
 * reads that sport's own rows (a sport's rows can sit behind another sport's
 * older ones). The count and the badges stay across every sport.
 */
export function useMlbReview(screen: Screen, sportId?: Id<"selectorOptions">) {
  const [searchParams, setSearchParams] = useSearchParams();
  const wanted = searchParams.get(REVIEW_PARAM) === "1";
  const targets = useQuery(api.mlbSyncSuggestions.pendingTargets, { screen });
  const count = useMemo(() => reviewCountOf(targets), [targets]);
  const empty = count !== undefined && count.count === 0;
  const on = wanted && !empty;
  const setOn = useCallback(
    (next: boolean) => {
      setSearchParams(
        (prev) => {
          const out = new URLSearchParams(prev);
          if (next) out.set(REVIEW_PARAM, "1");
          else out.delete(REVIEW_PARAM);
          return out;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  useEffect(() => {
    if (wanted && empty) setOn(false);
  }, [wanted, empty, setOn]);
  const list = useQuery(
    api.mlbSyncSuggestions.listPending,
    on ? { screen, ...(sportId !== undefined ? { sportId } : {}) } : "skip",
  );
  const targetIds = useMemo(
    () => new Set<string>((targets?.targetIds ?? []) as string[]),
    [targets],
  );
  // NEO-771: which source asks about each target (`syncSource` absent is MLB).
  const sourcesByTarget = useMemo(() => {
    const out = new Map<string, PendingSource[]>();
    for (const { targetId, syncSource } of targets?.targetSources ?? []) {
      const found = out.get(targetId);
      if (found) found.push(syncSource);
      else out.set(targetId, [syncSource]);
    }
    return out;
  }, [targets]);
  const sourcesOf = useCallback(
    (id: string): PendingSource[] => sourcesByTarget.get(id) ?? [],
    [sourcesByTarget],
  );
  return { on, setOn, count, targetIds, sourcesOf, list };
}

// ---------------------------------------------------------------------------
// Master column
// ---------------------------------------------------------------------------

/**
 * The "Needs review (N)" toggle, in a slot that is as wide whether or not the
 * button is there. Every admin filter row sits at its wrap boundary (read the
 * note on the Sport select in PlayerManagement), so a button that appears and
 * vanishes with the count would move the Add player button under the pointer.
 */
export function MlbReviewToggle({
  count,
  pressed,
  onToggle,
  parkFocusRef,
}: {
  count: { count: number; capped: boolean } | undefined;
  pressed: boolean;
  onToggle: () => void;
  /**
   * Where focus goes when the button leaves (the count reached zero) while it
   * held focus: the screen's own scope select, the control just before it.
   */
  parkFocusRef?: RefObject<HTMLElement | null>;
}) {
  const shown = count !== undefined && count.count > 0;
  const hadFocus = useRef(false);
  // A callback-ref cleanup runs while the node is still in the document, so it
  // is the one place that can see the button held focus as it goes.
  const buttonRef = useCallback((node: HTMLButtonElement | null) => {
    if (!node) return;
    return () => {
      if (document.activeElement === node) hadFocus.current = true;
    };
  }, []);
  useEffect(() => {
    if (shown || !hadFocus.current) return;
    hadFocus.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) parkFocusRef?.current?.focus();
  }, [shown, parkFocusRef]);
  return (
    <div className="w-40 shrink-0">
      {shown && (
        <NeonButton
          ref={buttonRef}
          type="button"
          variant="secondary"
          outline={!pressed}
          aria-pressed={pressed}
          className="w-full px-2 whitespace-nowrap"
          onClick={onToggle}
        >
          {`Needs review (${count.count.toLocaleString("en-US")}${count.capped ? "+" : ""})`}
        </NeonButton>
      )}
    </div>
  );
}

/**
 * The mark on a list row that has a suggestion. Decorative: say it with
 * `pendingNote(sources)` in an `sr-only` span the row's `aria-describedby`
 * points at. `sources` names who is asking (NEO-771; `undefined` is MLB).
 */
export function MlbPendingGlyph({ sources }: { sources: ReadonlyArray<PendingSource> }) {
  return (
    <span
      aria-hidden="true"
      className="shrink-0 text-xs text-neon-blue-text"
      title={pendingGlyphTitle(sources)}
    >
      ●
    </span>
  );
}

/**
 * The "Needs review" list: one row per target, however many suggestions it has.
 * Rows open the same panel a master row does (`onOpen`).
 *
 * A row's accessible name is the target's name alone; what MLB is asking about
 * rides in the description, which sits inside the button but is not its name.
 */
export function MlbReviewList({
  rows,
  capped,
  selectedId,
  onOpen,
  variant,
  filteredOut = false,
}: {
  rows: View[] | undefined;
  capped: boolean;
  selectedId: string | null;
  onOpen: (id: TargetId) => void;
  variant: "team" | "player";
  /** The queue has rows but the screen's search or filter hid them all. */
  filteredOut?: boolean;
}) {
  const prefix = useId();
  const targets = useMemo(() => {
    const byId = new Map<string, { head: View; kinds: string[] }>();
    for (const row of rows ?? []) {
      const found = byId.get(row.targetId);
      const label = kindLabelOf(row);
      if (found) {
        if (!found.kinds.includes(label)) found.kinds.push(label);
      } else {
        byId.set(row.targetId, { head: row, kinds: [label] });
      }
    }
    return [...byId.values()];
  }, [rows]);

  if (rows === undefined) {
    return <p className="p-3 text-sm text-ink-3">Loading suggestions…</p>;
  }
  if (targets.length === 0) {
    return (
      <p className="p-3 text-sm text-ink-3">
        {filteredOut ? "Nothing here matches that filter." : "Nothing to review."}
      </p>
    );
  }
  return (
    <>
      <ul role="list">
        {targets.map(({ head, kinds }) => {
          const isSelected = head.targetId === selectedId;
          const fullName =
            variant === "team"
              ? teamFullName({ name: head.targetName, location: head.targetLocation })
              : head.targetName;
          const describedBy = `${prefix}-${head.targetId}`;
          return (
            <li key={head.targetId}>
              <button
                type="button"
                onClick={() => onOpen(head.targetId)}
                aria-current={isSelected ? "true" : undefined}
                aria-label={fullName}
                aria-describedby={describedBy}
                className={`flex w-full flex-col gap-y-0.5 px-3 py-2 text-left text-sm border-l-2 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ${
                  isSelected
                    ? variant === "team"
                      ? "border-neon-purple bg-neon-purple/10 text-neon-purple-text"
                      : "border-selection bg-neon-blue/10 text-neon-blue-text"
                    : "border-transparent text-ink-2 hover:bg-list-hover"
                }`}
              >
                <span className="w-full wrap-anywhere">
                  {variant === "team" ? head.targetName : fullName}
                </span>
                <span
                  id={describedBy}
                  className="flex w-full flex-wrap items-baseline gap-x-2 text-xs text-ink-3"
                >
                  {variant === "team" && head.targetLocation && (
                    <span className="min-w-0 wrap-anywhere">{head.targetLocation}</span>
                  )}
                  <span
                    className={`shrink-0 ${
                      variant === "team" && head.targetLocation
                        ? "border-l border-rule-strong pl-2"
                        : ""
                    }`}
                  >
                    {kinds.join(", ")}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {capped && (
        <p className="border-t border-rule p-3 text-xs text-ink-3">
          Showing the first {rows.length.toLocaleString("en-US")}. Settle some to
          see the rest.
        </p>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// The block
// ---------------------------------------------------------------------------

/** What the block has to say about the last thing it did, or went wrong with. */
type Problem = { text: string; takenBy?: string; rowId: string };

/** The refusal, as the last line inside the suggestion it belongs to. */
function ProblemLine({ problem }: { problem: Problem }) {
  return (
    <p role="alert" className="text-sm text-neon-pink-text">
      {problem.text}
      {problem.takenBy && (
        <>
          {" "}
          <Link
            to={`/catalog/players?player=${problem.takenBy}`}
            className="underline underline-offset-2 focus-outline rounded-sm"
          >
            Open that player
          </Link>
        </>
      )}
    </p>
  );
}

function nameOf(row: View): string {
  return teamFullName({ name: row.mlbName ?? "", location: row.mlbLocation }).trim();
}

/** NEO-678: the team an overlap question is about, as "the {full name}". */
function overlapTeamName(row: View): string {
  return row.overlapTeam ? `the ${teamFullName(row.overlapTeam)}` : "a team no longer on file";
}

/**
 * Does approving a new team name close the old era? The approve ends it the
 * year before only when it is open and began earlier (`approveTeamName`), so the
 * line claims it on exactly that condition.
 */
function endsOldEra(years: MlbOurs["yearsActive"], season: number): boolean {
  return years !== undefined && years.to === undefined && years.from <= season - 1;
}

/**
 * Will approving a new team name be refused for want of the old team's Active
 * from year? Only known when the screen handed down what the team holds
 * (`ours`): a team with no years stored, which the server refuses.
 */
function needsYears(ours: MlbOurs | undefined): boolean {
  return ours !== undefined && ours.yearsActive === undefined;
}

/**
 * The season a player question is about: "2026", or both its years when the
 * server gives the year it starts in ("2025–2026", a college basketball season,
 * NEO-835), printed as every stint's years are.
 */
function seasonText(row: View): string {
  return row.seasonFromYear === undefined
    ? String(row.season)
    : stintRange({ fromYear: row.seasonFromYear, toYear: row.season });
}

/**
 * NEO-835: a college basketball question names its season in its accessible
 * names, so a player with two open questions (one per season, or two sources
 * for one season) can be told apart. Only a playerIdentity row with a season
 * start year; every other row reads as it always has.
 */
function seasonSuffixOf(row: View): string {
  return row.kind === "playerIdentity" && row.seasonFromYear !== undefined
    ? `, ${seasonText(row)} season`
    : "";
}

/**
 * Where a row stands among the rows asking the same question: another
 * playerIdentity row with a season start year, the same name and the same
 * season, whatever its source. Set only when there are two or more.
 */
function questionOf(row: View, rows: View[]): { n: number; of: number } | undefined {
  if (row.kind !== "playerIdentity" || row.seasonFromYear === undefined) return undefined;
  const twins = rows.filter(
    (r) =>
      r.kind === "playerIdentity" &&
      r.seasonFromYear !== undefined &&
      r.mlbName === row.mlbName &&
      seasonText(r) === seasonText(row),
  );
  return twins.length >= 2 ? { n: twins.indexOf(row) + 1, of: twins.length } : undefined;
}

/** The sentence the status line reads once a suggestion is settled. */
function settledText(
  row: View,
  outcome: "approved" | "dismissed",
  choice: string | undefined,
  stintLabel: string,
): string {
  const born = row.mlbBirthDate ? (formatBirthDate(row.mlbBirthDate) ?? row.mlbBirthDate) : "";
  switch (row.kind) {
    case "teamName":
      return outcome === "approved"
        ? `Added ${nameOf(row)} from ${row.season}.`
        : `Kept our name. ${nameOf(row)} is saved as an alias.`;
    case "teamParentClub":
      return outcome === "approved"
        ? `Parent club updated for ${row.season}.`
        : "Left the parent club as it was.";
    case "playerName":
      return outcome === "approved"
        ? `Now named ${nameOf(row)}. The old name is saved as an alias.`
        : `Kept our name. ${nameOf(row)} is saved as an alias.`;
    case "playerBirthDate":
      return outcome === "approved"
        ? `Birth date set to ${born}.`
        : "Left the birth date as it was.";
    case "playerIdentity":
      if (outcome === "dismissed") {
        return row.source === "manager" || row.source === "coach"
          ? `Dismissed the ${seasonText(row)} ${inSentence(stintLabel)} question.`
          : `Dismissed ${nameOf(row)}${seasonSuffixOf(row)}.`;
      }
      return choice === "new"
        ? `Added ${nameOf(row)} as a new player.`
        : `Linked ${nameOf(row)}.`;
    case "managerPlayingOverlap":
      return outcome === "approved"
        ? `Removed the playing stint with ${overlapTeamName(row)}.`
        : `Kept both stints with ${overlapTeamName(row)}.`;
  }
}

function Chip({
  team,
}: {
  team: { name: string; location?: string; colors?: { primary?: string; secondary?: string } };
}) {
  const { mode } = useTheme();
  const color = teamTextColor(team.colors, surfaceHex(CHIP_SURFACE, mode));
  return (
    <span
      className="rounded-md bg-field px-2 py-0.5 text-ink-2 box-decoration-clone"
      style={color ? { color } : undefined}
    >
      {teamFullName(team)}
    </span>
  );
}

/**
 * Buttons for one row; `Approve` is green, `Dismiss` the pink outline.
 *
 * `aria-disabled` plus a guard, never native `disabled`: a focused button that
 * goes native-disabled while the write runs drops focus to <body>, and on the
 * error path nothing would put it back. `approveHint` is the visible reason the
 * approve button is held (`approveDisabled`); it describes that button.
 */
function Actions({
  approveLabel,
  approveName,
  dismissLabel,
  dismissName,
  busy,
  approveDisabled,
  approveHint,
  onApprove,
  onDismiss,
}: {
  approveLabel: string;
  approveName?: string;
  dismissLabel: string;
  dismissName?: string;
  busy: boolean;
  approveDisabled?: boolean;
  approveHint?: string;
  onApprove: () => void;
  onDismiss: () => void;
}) {
  const hintId = useId();
  const approveHeld = busy || approveDisabled === true;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <NeonButton
        type="button"
        variant="primary"
        aria-label={approveName}
        aria-disabled={approveHeld ? true : undefined}
        aria-describedby={approveDisabled && approveHint ? hintId : undefined}
        onClick={() => {
          if (approveHeld) return;
          onApprove();
        }}
      >
        {approveLabel}
      </NeonButton>
      <NeonButton
        type="button"
        variant="negative"
        outline
        aria-label={dismissName}
        aria-disabled={busy ? true : undefined}
        onClick={() => {
          if (busy) return;
          onDismiss();
        }}
      >
        {dismissLabel}
      </NeonButton>
      {approveDisabled && approveHint && (
        <span id={hintId} className="text-sm text-ink-2">
          {approveHint}
        </span>
      )}
    </div>
  );
}

/**
 * What the open panel already holds, for the "Ours" lines. The view rows carry
 * the target's name and place only, so the screen hands the rest down. Absent
 * means the caller has nothing to show, and the line is left out.
 */
export type MlbOurs = {
  /** Players: the stored birth date (`YYYY-MM-DD`), none when unset. */
  birthDate?: string;
  /** Players: the stored birth year, shown on the "this player" option. */
  birthYear?: number;
  /** Teams: the stored parent clubs by year. */
  parentClubs?: ReadonlyArray<{ parentTeamId: Id<"teams">; fromYear: number; toYear?: number }>;
  /**
   * Teams: the stored years active, for what approving a new name does to the
   * old era. A team screen that passes `ours` and no years means the team has
   * none, and approving a new name is refused until they are filled in.
   */
  yearsActive?: { from: number; to?: number };
};

/**
 * Is MLB's "Who is this?" question open on this player? `undefined` while the
 * read loads. Same query and args as the block's own read.
 */
export function useMlbIdentityOpen(targetId: TargetId): boolean | undefined {
  const found = useQuery(api.mlbSyncSuggestions.forTarget, { targetId });
  return found === undefined
    ? undefined
    : found.some((r) => r.kind === "playerIdentity" && isActionable(r));
}

/**
 * Is a birth-date question with an MLB date open on this player? The panel
 * hands the birth-year note to the block when it is, so the note sits under the
 * question it belongs beside. Same query and args as the block's own read.
 */
export function useMlbBirthDateOpen(targetId: TargetId): boolean {
  const found = useQuery(api.mlbSyncSuggestions.forTarget, { targetId });
  return (found ?? []).some((r) => r.kind === "playerBirthDate" && isActionable(r));
}

/**
 * One line that leads with the field and then says what each side holds, so
 * every difference reads the same way: "Birth date: ours none, nflverse April
 * 12, 1991". `ours` is left out when the caller has not supplied our data.
 */
function Compare({
  field,
  ours,
  source,
}: {
  field: string;
  ours?: { label: string; value: ReactNode };
  source: { label: string; value: ReactNode };
}) {
  return (
    <p className="text-sm text-ink-2">
      <Label>{field}:</Label>{" "}
      {ours !== undefined && (
        <>
          {ours.label} {ours.value},{" "}
        </>
      )}
      {source.label} {source.value}
    </p>
  );
}

/** The field name that leads a comparison line, part of the line's text. */
function Label({ children }: { children: ReactNode }) {
  return <span className="font-medium text-ink">{children}</span>;
}

/** Our parent club(s) covering the season, named, or "none". */
function OurParentClub({
  parentClubs,
  season,
}: {
  parentClubs: MlbOurs["parentClubs"];
  season: number;
}) {
  const covering = useMemo(
    () =>
      (parentClubs ?? []).filter(
        (e) => e.fromYear <= season && (e.toYear === undefined || e.toYear >= season),
      ),
    [parentClubs, season],
  );
  const ids = useMemo(() => [...new Set(covering.map((e) => e.parentTeamId))], [covering]);
  const labels = useQuery(
    api.teams.parentClubLabels,
    ids.length > 0 ? { ids } : "skip",
  );
  if (covering.length === 0) return <>none</>;
  if (labels === undefined) return <>…</>;
  const byId = new Map(labels.map((l) => [l._id as string, l]));
  return (
    <>
      {ids.map((id, i) => {
        const label = byId.get(id);
        return (
          <Fragment key={id}>
            {i > 0 && ", "}
            {label ? <Chip team={label} /> : "a team no longer on file"}
          </Fragment>
        );
      })}
    </>
  );
}

/**
 * Everything MLB is asking about one team or player, at the top of its panel.
 * Renders nothing when there is nothing to ask.
 *
 * `onOpenPlayer` is the Player screen's way of opening a player; an identity
 * approval hands it the player the MLB person now is.
 */
export function MlbSuggestionBlock({
  targetId,
  onOpenPlayer,
  ours,
  birthDateNote,
  managingStintLabel = DEFAULT_MANAGING_STINT_LABEL,
}: {
  targetId: TargetId;
  onOpenPlayer?: (id: Id<"players">, notice?: string) => void;
  ours?: MlbOurs;
  /** The panel's birth-year note, rendered under an open birth-date question. */
  birthDateNote?: ReactNode;
  /**
   * NEO-771 — what a managing stint is called on the player's sport (the sport
   * row's label, "Head coach" on football). Absent reads "Manager".
   */
  managingStintLabel?: string;
}) {
  const found = useQuery(api.mlbSyncSuggestions.forTarget, { targetId });
  const approve = useMutation(api.mlbSyncSuggestions.approve);
  const dismiss = useMutation(api.mlbSyncSuggestions.dismiss);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // A new team an approval made: the status line offers to open it.
  const [opened, setOpened] = useState<{ teamId: string; label: string } | null>(null);
  const [searchParams] = useSearchParams();
  const [problem, setProblem] = useState<Problem | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const statusRef = useRef<HTMLParagraphElement>(null);
  const [settledTick, setSettledTick] = useState(0);

  // A settled row leaves the block, and the button that settled it with it, so
  // focus would drop to <body>. Park it on the status line, which sits above
  // the next row's buttons: Tab carries on from there.
  useEffect(() => {
    if (settledTick > 0) statusRef.current?.focus();
  }, [settledTick]);

  const rows = (found ?? []).filter(isActionable);

  const settle = async (
    row: View,
    run: () => Promise<{ status: string; playerId?: Id<"players">; teamId?: Id<"teams"> }>,
    outcome: "approved" | "dismissed",
    choice?: string,
  ) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await run();
      const text =
        result.status === "stale" ? "Already settled." : settledText(row, outcome, choice, rowRoleLabelOf(row, managingStintLabel));
      setNotice(text);
      setOpened(
        result.status === "approved" && result.teamId !== undefined && row.kind === "teamName"
          ? { teamId: result.teamId, label: nameOf(row) }
          : null,
      );
      setSettledTick((n) => n + 1);
      // Another player's panel replaces this one (and this block with it), so
      // the result goes with the open: the screen shows it at the head of the
      // panel it lands on. Staying on the same player, this block stays and
      // its own status line, which takes focus, says it.
      if (result.playerId !== undefined) {
        onOpenPlayer?.(result.playerId, result.playerId === targetId ? undefined : text);
      }
    } catch (e) {
      // The collision carries the OTHER player's id so the operator can go
      // there; `.data` is the only thing that survives production's redaction.
      const raw =
        e && typeof e === "object" && "data" in e && typeof e.data === "string"
          ? e.data
          : "";
      const taken = /NAME_TAKEN:([^\s"]+)/.exec(raw);
      setProblem(
        taken
          ? { text: "Another player already has that name.", takenBy: taken[1], rowId: row._id }
          : { text: userFacingMessage(e, "Could not save that."), rowId: row._id },
      );
    } finally {
      setBusy(false);
    }
  };

  const doApprove = (row: View) => {
    const choice = row.kind === "playerIdentity" ? choices[row._id] : undefined;
    return settle(
      row,
      () =>
        choice === undefined
          ? approve({ suggestionId: row._id })
          : approve({ suggestionId: row._id, choice: choice as Id<"players"> | "new" }),
      "approved",
      choice,
    );
  };
  const doDismiss = (row: View) =>
    settle(row, () => dismiss({ suggestionId: row._id }), "dismissed");

  const visible = rows.length > 0 || notice !== null || problem !== null;

  // `contents` while there is nothing to show, so an empty root adds no gap to
  // the panel's own vertical rhythm. The status line is mounted only once there
  // is a result, and carries no live-region role: it takes focus, which is what
  // makes a screen reader read it (a role on an element inserted already
  // focused is a second, unreliable channel).
  return (
    <div className={visible ? "space-y-3" : "contents"}>
      {notice !== null && (
        <p
          ref={statusRef}
          tabIndex={-1}
          className="rounded-sm text-sm text-ink-2 focus-outline"
        >
          {notice}
          {opened && (
            <>
              {" "}
              <Link
                to={`/catalog/teams?team=${opened.teamId}${
                  searchParams.get(REVIEW_PARAM) === "1" ? `&${REVIEW_PARAM}=1` : ""
                }`}
                className="underline underline-offset-2 focus-outline rounded-sm"
              >
                {`Open ${opened.label}`}
              </Link>
            </>
          )}
        </p>
      )}
      {/* The refusal sits inside the suggestion it answers; only one whose row
          has since left (settled elsewhere) falls back to the block's top. */}
      {problem && !rows.some((r) => r._id === problem.rowId) && (
        <ProblemLine problem={problem} />
      )}
      {rows.map((row) => (
        <Fragment key={row._id}>
          <Suggestion
            row={row}
            ours={ours}
            busy={busy}
            problem={problem?.rowId === row._id ? problem : null}
            choice={choices[row._id]}
            managingStintLabel={managingStintLabel}
            question={questionOf(row, rows)}
            onChoice={(value) => setChoices((c) => ({ ...c, [row._id]: value }))}
            onApprove={() => void doApprove(row)}
            onDismiss={() => void doDismiss(row)}
          />
          {row.kind === "playerBirthDate" && birthDateNote}
        </Fragment>
      ))}
    </div>
  );
}

function Suggestion({
  row,
  ours,
  busy,
  problem,
  choice,
  managingStintLabel,
  question,
  onChoice,
  onApprove,
  onDismiss,
}: {
  row: View;
  ours: MlbOurs | undefined;
  busy: boolean;
  problem: Problem | null;
  choice: string | undefined;
  managingStintLabel: string;
  /** NEO-835: which of several identical college questions this is. */
  question?: { n: number; of: number };
  onChoice: (value: string) => void;
  onApprove: () => void;
  onDismiss: () => void;
}) {
  const src = sourceOf(row);
  const stintLabel = stintLabelOf(row, managingStintLabel);
  const roleLabel = rowRoleLabelOf(row, managingStintLabel);
  const managing = inSentence(roleLabel);
  // NEO-835: the season, and which of several twins this is, tell two open
  // college questions for one player apart by name.
  const nameSuffix = `${seasonSuffixOf(row)}${
    question ? `, question ${question.n} of ${question.of}` : ""
  }`;
  const groupName = `${src.name} suggestion: ${kindLabelOf(row).toLowerCase()}${
    row.kind === "playerIdentity" && row.mlbName ? ` for ${row.mlbName}` : ""
  }${row.kind === "managerPlayingOverlap" ? ` with ${overlapTeamName(row)}` : ""}${
    row.kind === "playerIdentity" ? nameSuffix : ""
  }`;
  const frame =
    "rounded-md border border-notice-warn-rule bg-notice-warn-bg px-3 py-2 space-y-2 shadow-offset";
  const line = "text-sm text-ink-2";

  switch (row.kind) {
    case "teamName":
      return (
        <div role="group" aria-label={groupName} aria-busy={busy} className={frame}>
          <Compare
            field={KIND_LABEL[row.kind]}
            ours={{
              label: "ours",
              value: teamFullName({ name: row.targetName, location: row.targetLocation }),
            }}
            source={{ label: `${src.name} from ${row.season}`, value: nameOf(row) }}
          />
          {needsYears(ours) ? (
            <p className={line}>Fill in Active from to add the new name.</p>
          ) : (
            <p className={line}>
              Adds {nameOf(row)} as a new team from {row.season}
              {endsOldEra(ours?.yearsActive, row.season)
                ? `; ${teamFullName({ name: row.targetName, location: row.targetLocation })} ends in ${row.season - 1}`
                : ""}
              .
            </p>
          )}
          <Actions
            approveLabel={`Add the new name from ${row.season}`}
            dismissLabel="Keep ours"
            busy={busy}
            onApprove={onApprove}
            onDismiss={onDismiss}
          />
          {problem && <ProblemLine problem={problem} />}
        </div>
      );
    case "teamParentClub":
      return (
        <div role="group" aria-label={groupName} aria-busy={busy} className={frame}>
          <Compare
            field={KIND_LABEL[row.kind]}
            ours={
              ours !== undefined
                ? {
                    label: `ours for ${row.season}`,
                    value: <OurParentClub parentClubs={ours.parentClubs} season={row.season} />,
                  }
                : undefined
            }
            source={{
              label: src.name,
              value: row.mlbParentTeam ? <Chip team={row.mlbParentTeam} /> : "no parent club",
            }}
          />
          <Actions
            approveLabel="Approve"
            approveName="Approve parent club"
            dismissLabel="Dismiss"
            dismissName="Dismiss parent club"
            busy={busy}
            onApprove={onApprove}
            onDismiss={onDismiss}
          />
          {problem && <ProblemLine problem={problem} />}
        </div>
      );
    case "playerName":
      return (
        <div role="group" aria-label={groupName} aria-busy={busy} className={frame}>
          <Compare
            field={KIND_LABEL[row.kind]}
            ours={{ label: "ours", value: row.targetName }}
            source={{ label: src.name, value: nameOf(row) }}
          />
          <Actions
            approveLabel={`Use ${src.name}'s name`}
            dismissLabel="Keep ours"
            busy={busy}
            onApprove={onApprove}
            onDismiss={onDismiss}
          />
          {problem && <ProblemLine problem={problem} />}
        </div>
      );
    case "playerBirthDate":
      return (
        <div role="group" aria-label={groupName} aria-busy={busy} className={frame}>
          <Compare
            field={KIND_LABEL[row.kind]}
            ours={
              ours !== undefined
                ? {
                    label: "ours",
                    value: ours.birthDate
                      ? (formatBirthDate(ours.birthDate) ?? ours.birthDate)
                      : "none",
                  }
                : undefined
            }
            source={{
              label: src.name,
              value: formatBirthDate(row.mlbBirthDate ?? "") ?? row.mlbBirthDate,
            }}
          />
          <Actions
            approveLabel="Approve"
            approveName="Approve birth date"
            dismissLabel="Dismiss"
            dismissName="Dismiss birth date"
            busy={busy}
            onApprove={onApprove}
            onDismiss={onDismiss}
          />
          {problem && <ProblemLine problem={problem} />}
        </div>
      );
    case "playerIdentity": {
      const born = row.mlbBirthDate
        ? (formatBirthDate(row.mlbBirthDate) ?? row.mlbBirthDate)
        : null;
      // The one player holding MLB's id is outside baseball: one choice (he is
      // him) or dismiss; "A new player" would mint a second row for his id.
      const outsideSport = row.reason === "holderOutsideSport";
      const season = seasonText(row);
      // NEO-771 (D18): a coach question says which weeks he coached.
      const weeks = row.source === "manager" ? weeksText(row.weeks) : null;
      const isCoach = row.source === "coach";
      return (
        <fieldset aria-busy={busy} className={frame}>
          <legend className="sr-only">{groupName}</legend>
          {question && (
            <p className={line}>
              Question {question.n} of {question.of}
            </p>
          )}
          {outsideSport ? (
            <p className={line}>
              {src.name} lists {row.mlbName} in {src.sport}; {row.targetName} isn&apos;t in{" "}
              {src.sport} here yet.
            </p>
          ) : row.source === "manager" ? (
            // NEO-678: a coach roster's manager. The club is the one he manages.
            <p className={line}>
              {src.name} lists {row.mlbName}
              {born ? ` (born ${born})` : ""}{" "}
              {row.rosterTeam ? (
                <>
                  as the {season} {managing} of the <Chip team={row.rosterTeam} />
                </>
              ) : (
                <>as {aOrAn(`${season} ${managing}`)} {season} {managing}</>
              )}
              {weeks ? `, ${weeks}` : ""}. Who is this?
            </p>
          ) : isCoach ? (
            // NEO-858: a coach on the club's staff.
            <p className={line}>
              {src.name} lists {row.mlbName}
              {born ? ` (born ${born})` : ""}{" "}
              {row.rosterTeam ? (
                <>
                  as {aOrAn(`${season} ${managing}`)} {season} {managing} of the{" "}
                  <Chip team={row.rosterTeam} />
                </>
              ) : (
                <>as {aOrAn(`${season} ${managing}`)} {season} {managing}</>
              )}
              . Who is this?
            </p>
          ) : row.source === "draft" ? (
            // NEO-678: a draft pick has no club yet.
            <p className={line}>
              {src.name} lists {row.mlbName}
              {born ? ` (born ${born})` : ""} as a {season} draft pick. Who is this?
            </p>
          ) : (
            <p className={line}>
              {src.name}&apos;s {season} roster has {row.mlbName}
              {born ? ` (born ${born})` : ""}
              {row.rosterTeam && (
                <>
                  {" "}
                  on the <Chip team={row.rosterTeam} /> roster
                </>
              )}
              . Who is this?
            </p>
          )}
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,15rem)]">
            {/* The source's side of the question: first in the source so a screen
                reader hears what is being matched before the choices, and
                beside them from md up. */}
            <dl
              aria-hidden={outsideSport ? undefined : true}
              className="space-y-1 rounded-md border border-rule px-3 py-2 text-sm md:col-start-2 md:row-start-1 md:self-start"
            >
              <div>
                <dt className="text-xs text-ink-3">{src.name} name</dt>
                <dd className="text-ink wrap-anywhere">{row.mlbName}</dd>
              </div>
              {born && (
                <div>
                  <dt className="text-xs text-ink-3">Born</dt>
                  <dd className="text-ink">{born}</dd>
                </div>
              )}
              <div>
                <dt className="text-xs text-ink-3">
                  {row.source === "manager"
                    ? stintLabel
                    : isCoach
                      ? roleLabel
                    : row.source === "draft"
                      ? "Draft"
                      : row.rosterTeam
                        ? "Roster"
                        : "Season"}
                </dt>
                <dd className="text-ink">
                  {row.rosterTeam && (
                    <>
                      <Chip team={row.rosterTeam} />{" "}
                    </>
                  )}
                  {season}
                  {weeks ? `, ${weeks}` : ""}
                </dd>
              </div>
            </dl>
            <div
              role="radiogroup"
              aria-label={`Who is ${row.mlbName}${nameSuffix}`}
              className="space-y-2 md:col-start-1 md:row-start-1"
            >
              <Option
                group={row._id}
                value={row.targetId}
                checked={choice === row.targetId}
                busy={busy}
                onChoose={onChoice}
                text={`${row.targetName}${
                  ours?.birthYear !== undefined ? `, born ${ours.birthYear}` : ""
                } (this player)`}
                birthDate={ours?.birthDate}
                stints={row.targetStints}
                moreStints={row.targetMoreStints}
                managingStintLabel={stintLabel}
              />
              {(row.otherPlayers ?? []).map((other) => (
                <Option
                  key={other._id}
                  group={row._id}
                  value={other._id}
                  checked={choice === other._id}
                  busy={busy}
                  onChoose={onChoice}
                  text={`${other.name}${other.birthYear !== undefined ? `, born ${other.birthYear}` : ""}`}
                  birthDate={other.birthDate}
                  stints={other.stints}
                  moreStints={other.moreStints}
                  managingStintLabel={stintLabel}
                />
              ))}
              {!outsideSport && (
                <Option
                  group={row._id}
                  value="new"
                  checked={choice === "new"}
                  busy={busy}
                  onChoose={onChoice}
                  text="A new player"
                />
              )}
            </div>
          </div>
          <Actions
            approveLabel="Link"
            approveName={`Link ${row.mlbName}${nameSuffix}`}
            dismissLabel="Dismiss"
            dismissName={`Dismiss ${row.mlbName}${nameSuffix}`}
            busy={busy}
            approveDisabled={choice === undefined}
            approveHint="Pick who this is first."
            onApprove={onApprove}
            onDismiss={onDismiss}
          />
          {problem && <ProblemLine problem={problem} />}
        </fieldset>
      );
    }
    case "managerPlayingOverlap": {
      // NEO-678: the nightly wrote a manager stint beside a playing stint on
      // the same team and season. Years read the way Career history prints them.
      const team = overlapTeamName(row);
      const season = seasonText(row);
      const years = (row.playingStints ?? []).map(stintRange).join(", ");
      return (
        <div role="group" aria-label={groupName} aria-busy={busy} className={frame}>
          <p className={line}>
            {row.targetName} has a playing stint with{" "}
            {row.overlapTeam ? (
              <>
                the <Chip team={row.overlapTeam} />
              </>
            ) : (
              team
            )}
            {years ? ` (${years})` : ""}, and {src.name} lists them as{" "}
            {row.overlapRole === "coach"
              ? `${aOrAn(`${season} ${managing}`)} ${season} ${managing}`
              : `the ${season} ${managing}`}
            .
          </p>
          <Actions
            approveLabel="Remove playing stint"
            approveName={`Remove playing stint with ${team}`}
            dismissLabel="Keep both"
            dismissName={`Keep both stints with ${team}`}
            busy={busy}
            onApprove={onApprove}
            onDismiss={onDismiss}
          />
          {problem && <ProblemLine problem={problem} />}
        </div>
      );
    }
  }
}

type StintView = NonNullable<View["targetStints"]>[number];

function Option({
  group,
  value,
  checked,
  busy,
  onChoose,
  text,
  birthDate,
  stints,
  moreStints,
  managingStintLabel = DEFAULT_MANAGING_STINT_LABEL,
}: {
  group: string;
  value: string;
  checked: boolean;
  busy: boolean;
  onChoose: (value: string) => void;
  text: string;
  /** The option's stored birth date, shown beside its career. */
  birthDate?: string;
  stints?: StintView[];
  moreStints?: number;
  /** NEO-771: the managing-stint label of the player's sport. */
  managingStintLabel?: string;
}) {
  // What the option adds to its name (`aria-describedby`): the full birth date
  // and the career. The label stays the name alone, so the radio's accessible
  // name is what it always was.
  const born = birthDate ? (formatBirthDate(birthDate) ?? birthDate) : null;
  const hasDetail = born !== null || (stints?.length ?? 0) > 0;
  const detailId = `${group}-${value}-career`;
  // The label wraps the input, so the name is the text and a click on it picks.
  return (
    <div className="space-y-1">
      <label className="flex min-h-6 cursor-pointer items-center gap-2 text-sm text-ink">
        <RadioButton
          name={group}
          value={value}
          checked={checked}
          aria-disabled={busy ? true : undefined}
          aria-describedby={hasDetail ? detailId : undefined}
          onChange={() => {
            if (!busy) onChoose(value);
          }}
        />
        <span>{text}</span>
      </label>
      {hasDetail && (
        <ul id={detailId} className="ml-6 space-y-1 text-xs text-ink-2">
          {born && <li>Born {born}</li>}
          {(stints ?? []).map((stint, i) => {
            const roleLabel = stintRoleLabel(stint.role, { sportConfig: { managingStintLabel } });
            return (
              <li key={i}>
                <Chip team={stint.team} /> {stintRange(stint)}
                {roleLabel ? ` · ${roleLabel}` : ""}
              </li>
            );
          })}
          {moreStints !== undefined && moreStints > 0 && <li>+{moreStints} more</li>}
        </ul>
      )}
    </div>
  );
}
