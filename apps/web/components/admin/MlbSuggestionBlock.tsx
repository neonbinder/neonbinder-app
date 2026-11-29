import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { Link } from "react-router";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { RadioButton } from "@/components/primitives/RadioButton";
import NeonButton from "@/components/modules/NeonButton";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import { formatBirthDate } from "@/lib/players/birth-date";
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
};

/** A birth-date row with no MLB date is the admin's own question; its note lives on the player. */
const isActionable = (row: View): boolean =>
  !(row.kind === "playerBirthDate" && row.mlbBirthDate === undefined);

// ---------------------------------------------------------------------------
// The screen's read
// ---------------------------------------------------------------------------

/**
 * The count, the badged targets and (while "Needs review" is on) the list.
 *
 * `on` falls back to off the moment the count reaches zero: the toggle hides
 * at zero, and a list the operator cannot leave would be a trap. Adjusted
 * during render, the pattern the screens' param followers use.
 */
export function useMlbReview(screen: Screen) {
  const [on, setOn] = useState(false);
  const count = useQuery(api.mlbSyncSuggestions.countPending, { screen });
  const targets = useQuery(api.mlbSyncSuggestions.pendingTargets, { screen });
  if (on && count !== undefined && count.count === 0) setOn(false);
  const list = useQuery(
    api.mlbSyncSuggestions.listPending,
    on ? { screen } : "skip",
  );
  const targetIds = useMemo(
    () => new Set<string>((targets?.targetIds ?? []) as string[]),
    [targets],
  );
  return { on, setOn, count, targetIds, list };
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
          className="w-full"
          onClick={onToggle}
        >
          {`Needs review (${count.count.toLocaleString("en-US")}${count.capped ? "+" : ""})`}
        </NeonButton>
      )}
    </div>
  );
}

/** The mark on a list row that has a suggestion. Decorative: say it with `MlbPendingNote`. */
export function MlbPendingGlyph() {
  return (
    <span
      aria-hidden="true"
      className="shrink-0 text-xs text-neon-blue-text"
      title="MLB has a suggestion"
    >
      ●
    </span>
  );
}

/** The sentence the glyph stands for. `sr-only`; point `aria-describedby` at it. */
export const MLB_PENDING_NOTE = "MLB has a suggestion.";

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
}: {
  rows: View[] | undefined;
  capped: boolean;
  selectedId: string | null;
  onOpen: (id: TargetId) => void;
  variant: "team" | "player";
}) {
  const prefix = useId();
  const targets = useMemo(() => {
    const byId = new Map<string, { head: View; kinds: Kind[] }>();
    for (const row of rows ?? []) {
      const found = byId.get(row.targetId);
      if (found) {
        if (!found.kinds.includes(row.kind)) found.kinds.push(row.kind);
      } else {
        byId.set(row.targetId, { head: row, kinds: [row.kind] });
      }
    }
    return [...byId.values()];
  }, [rows]);

  if (rows === undefined) {
    return <p className="p-3 text-sm text-ink-3">Loading suggestions…</p>;
  }
  if (targets.length === 0) {
    return <p className="p-3 text-sm text-ink-3">Nothing to review.</p>;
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
                <span className="w-full truncate" title={fullName}>
                  {variant === "team" ? head.targetName : fullName}
                </span>
                <span
                  id={describedBy}
                  className="flex w-full items-baseline gap-x-2 text-xs text-ink-3"
                >
                  {variant === "team" && head.targetLocation && (
                    <span className="min-w-0 truncate">{head.targetLocation}</span>
                  )}
                  <span
                    className={`shrink-0 ${
                      variant === "team" && head.targetLocation
                        ? "border-l border-rule-strong pl-2"
                        : ""
                    }`}
                  >
                    {kinds.map((k) => KIND_LABEL[k]).join(", ")}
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
type Problem = { text: string; takenBy?: string };

function nameOf(row: View): string {
  return teamFullName({ name: row.mlbName ?? "", location: row.mlbLocation }).trim();
}

/** The sentence the status line reads once a suggestion is settled. */
function settledText(row: View, outcome: "approved" | "dismissed", choice?: string): string {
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
      if (outcome === "dismissed") return `Dismissed ${nameOf(row)}.`;
      return choice === "new"
        ? `Added ${nameOf(row)} as a new player.`
        : `Linked ${nameOf(row)}.`;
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
      className="rounded-md bg-field px-2 py-0.5 text-ink-2"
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
 * Everything MLB is asking about one team or player, at the top of its panel.
 * Renders nothing when there is nothing to ask.
 *
 * `onOpenPlayer` is the Player screen's way of opening a player; an identity
 * approval hands it the player the MLB person now is.
 */
export function MlbSuggestionBlock({
  targetId,
  onOpenPlayer,
}: {
  targetId: TargetId;
  onOpenPlayer?: (id: Id<"players">, notice?: string) => void;
}) {
  const found = useQuery(api.mlbSyncSuggestions.forTarget, { targetId });
  const approve = useMutation(api.mlbSyncSuggestions.approve);
  const dismiss = useMutation(api.mlbSyncSuggestions.dismiss);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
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
    run: () => Promise<{ status: string; playerId?: Id<"players"> }>,
    outcome: "approved" | "dismissed",
    choice?: string,
  ) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await run();
      const text =
        result.status === "stale" ? "Already settled." : settledText(row, outcome, choice);
      setNotice(text);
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
          ? { text: "Another player already has that name.", takenBy: taken[1] }
          : { text: userFacingMessage(e, "Could not save that.") },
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
        </p>
      )}
      {problem && (
        <p role="alert" className="text-sm text-neon-pink-text">
          {problem.text}
          {problem.takenBy && (
            <>
              {" "}
              <Link
                to={`/admin/players?player=${problem.takenBy}`}
                className="underline underline-offset-2 focus-outline rounded-sm"
              >
                Open that player
              </Link>
            </>
          )}
        </p>
      )}
      {rows.map((row) => (
        <Suggestion
          key={row._id}
          row={row}
          busy={busy}
          choice={choices[row._id]}
          onChoice={(value) => setChoices((c) => ({ ...c, [row._id]: value }))}
          onApprove={() => void doApprove(row)}
          onDismiss={() => void doDismiss(row)}
        />
      ))}
    </div>
  );
}

function Suggestion({
  row,
  busy,
  choice,
  onChoice,
  onApprove,
  onDismiss,
}: {
  row: View;
  busy: boolean;
  choice: string | undefined;
  onChoice: (value: string) => void;
  onApprove: () => void;
  onDismiss: () => void;
}) {
  const groupName = `MLB suggestion: ${KIND_LABEL[row.kind].toLowerCase()}${
    row.kind === "playerIdentity" && row.mlbName ? ` for ${row.mlbName}` : ""
  }`;
  const frame =
    "space-y-2 rounded-md border border-neon-orange/40 bg-neon-orange/5 px-3 py-2";
  const line = "text-sm text-ink-2";

  switch (row.kind) {
    case "teamName":
      return (
        <div role="group" aria-label={groupName} aria-busy={busy} className={frame}>
          <p className={line}>
            MLB calls this team {nameOf(row)} from {row.season}.
          </p>
          <Actions
            approveLabel={`Add the new name from ${row.season}`}
            dismissLabel="Keep ours"
            busy={busy}
            onApprove={onApprove}
            onDismiss={onDismiss}
          />
        </div>
      );
    case "teamParentClub":
      return (
        <div role="group" aria-label={groupName} aria-busy={busy} className={frame}>
          <p className={line}>
            {row.mlbParentTeam ? (
              <>
                MLB lists <Chip team={row.mlbParentTeam} /> as the parent club in{" "}
                {row.season}.
              </>
            ) : (
              <>MLB lists no parent club in {row.season}.</>
            )}
          </p>
          <Actions
            approveLabel="Approve"
            approveName="Approve parent club"
            dismissLabel="Dismiss"
            dismissName="Dismiss parent club"
            busy={busy}
            onApprove={onApprove}
            onDismiss={onDismiss}
          />
        </div>
      );
    case "playerName":
      return (
        <div role="group" aria-label={groupName} aria-busy={busy} className={frame}>
          <p className={line}>MLB lists him as {nameOf(row)}.</p>
          <Actions
            approveLabel="Use MLB's name"
            dismissLabel="Keep ours"
            busy={busy}
            onApprove={onApprove}
            onDismiss={onDismiss}
          />
        </div>
      );
    case "playerBirthDate":
      return (
        <div role="group" aria-label={groupName} aria-busy={busy} className={frame}>
          <p className={line}>
            MLB has the birth date as{" "}
            {formatBirthDate(row.mlbBirthDate ?? "") ?? row.mlbBirthDate}.
          </p>
          <Actions
            approveLabel="Approve"
            approveName="Approve birth date"
            dismissLabel="Dismiss"
            dismissName="Dismiss birth date"
            busy={busy}
            onApprove={onApprove}
            onDismiss={onDismiss}
          />
        </div>
      );
    case "playerIdentity": {
      const born = row.mlbBirthDate
        ? (formatBirthDate(row.mlbBirthDate) ?? row.mlbBirthDate)
        : null;
      // The one player holding MLB's id is outside baseball: one choice (he is
      // him) or dismiss; "A new player" would mint a second row for his id.
      const outsideSport = row.reason === "holderOutsideSport";
      return (
        <fieldset aria-busy={busy} className={frame}>
          <legend className="sr-only">{groupName}</legend>
          {outsideSport ? (
            <p className={line}>
              MLB lists {row.mlbName} in baseball; {row.targetName} isn&apos;t in baseball
              here yet.
            </p>
          ) : (
            <p className={line}>
              MLB&apos;s {row.mlbName}
              {born ? `, born ${born}` : ""}
              {row.rosterTeam && (
                <>
                  {" "}
                  on <Chip team={row.rosterTeam} />
                </>
              )}{" "}
              in {row.season} could be:
            </p>
          )}
          <div role="radiogroup" aria-label={`Who is ${row.mlbName}`} className="space-y-1.5">
            <Option
              group={row._id}
              value={row.targetId}
              checked={choice === row.targetId}
              busy={busy}
              onChoose={onChoice}
              text={`${row.targetName} (this player)`}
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
          <Actions
            approveLabel="Link"
            approveName={`Link ${row.mlbName}`}
            dismissLabel="Dismiss"
            dismissName={`Dismiss ${row.mlbName}`}
            busy={busy}
            approveDisabled={choice === undefined}
            approveHint="Pick who this is first."
            onApprove={onApprove}
            onDismiss={onDismiss}
          />
        </fieldset>
      );
    }
  }
}

function Option({
  group,
  value,
  checked,
  busy,
  onChoose,
  text,
}: {
  group: string;
  value: string;
  checked: boolean;
  busy: boolean;
  onChoose: (value: string) => void;
  text: string;
}) {
  // The label wraps the input, so the name is the text and a click on it picks.
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
      <RadioButton
        name={group}
        value={value}
        checked={checked}
        aria-disabled={busy ? true : undefined}
        onChange={() => {
          if (!busy) onChoose(value);
        }}
      />
      <span>{text}</span>
    </label>
  );
}
