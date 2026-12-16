import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import DialogFrame, { trapTab } from "@/components/modules/DialogFrame";
import NeonButton from "@/components/modules/NeonButton";
import { Autocomplete, focusWithoutOpening } from "@/components/primitives/Autocomplete";
import { SportTag } from "@/components/SetSelector/PlayerPicker";
import { inertBackground } from "@/lib/dom/inert-background";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import { formatBirthDate } from "@/lib/players/birth-date";
import { inSentence } from "@/lib/players/managing-stint-label";
import { stintRange } from "@/lib/players/stint-range";
import { COACH_STINT_LABEL } from "@/lib/players/stint-role";

/**
 * NEO-726 — "Merge into…": fold a duplicate player into the one to keep.
 *
 * Two steps in one dialog. Pick the player to keep (any sport; the open player
 * is the one that goes away), then read the preview — both rows side by side,
 * what moves, and where both hold a value which one wins — and confirm. The
 * swap puts the choice the other way round without starting over.
 *
 * The work is the server's, paged: `mergeStep` is called in a loop (cards,
 * cameos, binders, questions, finish) until it answers `merged`, so no single
 * call reads more than a page of cards. Nothing is kept here after it ends.
 *
 * Keyboard and focus follow `RemoveSyncLinks`'s dialog contract, for the same
 * reason: Escape cancels, focus opens on the first safe control (the picker),
 * Tab is trapped and the page behind goes `inert`, and focus returns to what
 * opened the dialog. The preview step parks focus on the title, which already
 * reads the final question ("Merge X into Y?", from the names known the moment
 * the pair is picked), so the first thing a screen reader hears is what is
 * about to happen. The next Tab lands on the scrollable preview group, then the
 * swap, never on the destructive button. While the merge runs
 * every control stays focusable but refuses the press (`aria-disabled`), so
 * focus is never dropped to <body>.
 */

// ---------------------------------------------------------------------------
// The server's contract (`convex/playerMerge.ts`)
// ---------------------------------------------------------------------------

type MergePreview = NonNullable<
  FunctionReturnType<typeof api.playerMerge.mergePreview>
>;
type MergeSide = MergePreview["keep"];
type MergeStint = MergeSide["stints"][number];
type MergePhase = FunctionArgs<typeof api.playerMerge.mergeStep>["phase"];
type MergeStepResult = FunctionReturnType<typeof api.playerMerge.mergeStep>;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const count = (n: number, one: string, many: string, capped?: boolean) =>
  `${n.toLocaleString("en-US")}${capped ? "+" : ""} ${n === 1 && !capped ? one : many}`;

// A stint is the same stint by team, start year and role, as `savePlayerFields`
// reads it; the end year is not part of who it is.
const stintKey = (s: MergeStint) =>
  `${s.teamId}|${s.fromYear ?? "undated"}|${s.role ?? "player"}`;

// NEO-771: a managing stint reads as its side's sport calls it ("head coach"
// on football, "manager" by default), lowercased in the line as before.
const stintLine = (s: MergeStint, managingLabel: string) =>
  `${s.team} · ${stintRange({
    fromYear: s.fromYear ?? undefined,
    toYear: s.toYear ?? undefined,
  })}${s.role === undefined ? "" : ` · ${inSentence(s.role === "coach" ? COACH_STINT_LABEL : managingLabel)}`}`;

function birthLine(side: MergeSide): string {
  if (side.birthDate !== null) {
    return formatBirthDate(side.birthDate) ?? side.birthDate;
  }
  return side.birthYear === null ? "unknown" : String(side.birthYear);
}

/**
 * What the merge hands to the kept row, as plain lines for "What moves":
 * everything the merged-away row holds that the result gains over the kept row
 * (a value only it had, its stints, its aliases, its sports), after the cards.
 */
export function mergeMoves(preview: Pick<MergePreview, "keep" | "merge" | "result">): string[] {
  const { keep, merge, result } = preview;
  const lines: string[] = [];
  if (merge.cardCount > 0) {
    lines.push(count(merge.cardCount, "card", "cards", merge.cardCountCapped));
  }
  if (merge.cameoCount > 0) {
    lines.push(
      count(merge.cameoCount, "cameo appearance", "cameo appearances", merge.cameoCountCapped),
    );
  }
  const keptStints = new Set(keep.stints.map(stintKey));
  for (const stint of result.stints) {
    if (!keptStints.has(stintKey(stint))) lines.push(`Stint: ${stintLine(stint, result.managingStintLabel)}`);
  }
  const keptAliases = new Set(keep.aliases.map((a) => a.toLowerCase()));
  for (const alias of result.aliases) {
    if (!keptAliases.has(alias.toLowerCase())) lines.push(`Alias: ${alias}`);
  }
  const keptSports = new Set(keep.extraSports);
  for (const sport of result.extraSports) {
    if (!keptSports.has(sport)) lines.push(`Also plays: ${sport}`);
  }
  if (keep.birthYear === null && result.birthYear !== null) {
    lines.push(`Birth year: ${result.birthYear}`);
  }
  if (keep.birthDate === null && result.birthDate !== null) {
    lines.push(`Birth date: ${formatBirthDate(result.birthDate) ?? result.birthDate}`);
  }
  if (!keep.isHallOfFame && result.isHallOfFame) lines.push("Hall of Fame");
  if (keep.wikidataId === null && result.wikidataId !== null) {
    lines.push(`Wikidata id: ${result.wikidataId}`);
  }
  if (!keep.linkedToMlb && result.linkedToMlb) lines.push("The link to MLB");
  return lines;
}

const PHASE_STATUS: Record<Exclude<MergePhase, "cards">, string> = {
  cameos: "Moving cameos…",
  binders: "Updating binders…",
  questions: "Updating MLB questions…",
  finish: "Finishing up…",
};

/** One run of the same answer this many times in a row is the server not progressing. */
const STALL_LIMIT = 5;

// ---------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------

const SEARCH_DEBOUNCE_MS = 200;
const SEARCH_LIMIT = 11;

type SearchRow = FunctionReturnType<typeof api.players.search>[number];

const DIALOG_TABBABLE =
  'button:not([disabled]):not([tabindex="-1"]), input:not([disabled]):not([tabindex="-1"]), a[href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type PlayerMerged = {
  keepId: Id<"players">;
  keepName: string;
  /** The kept row's birth year as the preview showed it; null when it has none. */
  keepBirthYear: number | null;
  mergeName: string;
};

/** "Name (b. 1993)": the birth year tells two same-named players apart. */
const withBirthYear = (name: string, birthYear: number | null | undefined) =>
  birthYear === null || birthYear === undefined ? name : `${name} (b. ${birthYear})`;

export default function PlayerMergeDialog({
  playerId,
  playerName,
  playerBirthYear,
  onClose,
  onMerged,
}: {
  /** The open player: the one that goes away unless the operator swaps. */
  playerId: Id<"players">;
  playerName: string;
  playerBirthYear?: number;
  onClose: () => void;
  /** The merge finished. The host selects the kept player and says so. */
  onMerged: (merged: PlayerMerged) => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const onMergedRef = useRef(onMerged);
  useEffect(() => {
    onMergedRef.current = onMerged;
  });

  const [pair, setPair] = useState<{
    keepId: Id<"players">;
    mergeId: Id<"players">;
    /** Known the moment the pair is, so the title reads its final text at once. */
    keepName: string;
    mergeName: string;
    keepBirthYear: number | null;
    mergeBirthYear: number | null;
  } | null>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  /**
   * The preview, read ONCE per pair, on demand (it reads up to a few thousand
   * rows, so it is never a live subscription), and held here: what the operator
   * confirms is what they read, and it survives the merged-away row's deletion.
   * `undefined` while it loads, `null` when either player is gone.
   */
  const [preview, setPreview] = useState<MergePreview | null | undefined>(undefined);
  const previewToken = useRef(0);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ phase: string; count?: string }>({ phase: "" });
  const [error, setError] = useState<string | null>(null);

  const mergeStep = useMutation(api.playerMerge.mergeStep);
  const convex = useConvex();

  const showPair = async (next: NonNullable<typeof pair>) => {
    const token = ++previewToken.current;
    setPair(next);
    setPreview(undefined);
    setError(null);
    try {
      const answer = await convex.query(api.playerMerge.mergePreview, {
        keepId: next.keepId,
        mergeId: next.mergeId,
      });
      if (token === previewToken.current) setPreview(answer);
    } catch (e) {
      if (token !== previewToken.current) return;
      setPreview(null);
      setError(userFacingMessage(e, "Could not compare these players."));
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);
  const results = useQuery(
    api.players.search,
    pair === null && debouncedQuery
      ? { query: debouncedQuery, limit: SEARCH_LIMIT }
      : "skip",
  );
  const items = useMemo(
    () => (results ?? []).filter((row) => row._id !== playerId),
    [results, playerId],
  );

  // Open: remember the opener, make the page inert, start on the picker. Close:
  // release the page first (focusing an inert element is a no-op), then give
  // focus back — unless the opener is gone, which a finished merge does.
  useEffect(() => {
    triggerRef.current = document.activeElement as HTMLElement | null;
    const release = dialogRef.current ? inertBackground(dialogRef.current) : () => {};
    dialogRef.current?.querySelector<HTMLInputElement>('input[role="combobox"]')?.focus();
    return () => {
      release();
      const trigger = triggerRef.current;
      if (trigger?.isConnected) focusWithoutOpening(trigger);
    };
  }, []);

  // Choosing, and swapping, replaces what the dialog shows: the title takes
  // focus so the new question is read out and the next Tab is the swap.
  const keepId = pair?.keepId;
  const mergeId = pair?.mergeId;
  useEffect(() => {
    if (keepId !== undefined) titleRef.current?.focus({ preventScroll: true });
  }, [keepId, mergeId]);

  const close = () => {
    if (!running) onClose();
  };

  const confirm = async () => {
    if (running || !pair || !preview || preview.refusal !== undefined) return;
    const shown = preview;
    setRunning(true);
    setError(null);
    let phase: MergePhase = "cards";
    let cursor: string | null = null;
    let movedCards = 0;
    let lastAnswer = "";
    let repeats = 0;
    try {
      for (;;) {
        setProgress(
          phase === "cards"
            ? {
                phase: "Moving cards…",
                count: `${movedCards.toLocaleString("en-US")}${
                  shown.merge.cardCountCapped
                    ? ""
                    : ` of ${shown.merge.cardCount.toLocaleString("en-US")}`
                }`,
              }
            : { phase: PHASE_STATUS[phase] },
        );
        const result: MergeStepResult = await mergeStep({
          keepId: pair.keepId,
          mergeId: pair.mergeId,
          fingerprint: shown.fingerprint,
          phase,
          cursor,
        });
        if (result.status === "merged") break;
        if (result.next === null) {
          throw new Error("The merge stopped without saying where it was.");
        }
        if (phase === "cards") {
          movedCards = shown.merge.cardCountCapped
            ? movedCards + result.moved
            : Math.min(movedCards + result.moved, shown.merge.cardCount);
        }
        const answer = `${result.next.phase}|${result.next.cursor ?? ""}`;
        repeats = answer === lastAnswer && result.moved === 0 ? repeats + 1 : 0;
        if (repeats >= STALL_LIMIT) {
          throw new Error("The merge is not moving.");
        }
        lastAnswer = answer;
        phase = result.next.phase;
        cursor = result.next.cursor;
      }
      onMergedRef.current({
        keepId: pair.keepId,
        keepName: shown.keep.name,
        keepBirthYear: shown.keep.birthYear,
        mergeName: shown.merge.name,
      });
    } catch (e) {
      setError(
        userFacingMessage(
          e,
          "The merge stopped before it finished. Press Yes, merge to carry on where it left off.",
        ),
      );
      setRunning(false);
      setProgress({ phase: "" });
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    trapTab(event, dialogRef.current, {
      selector: DIALOG_TABBABLE,
      holdWhenEmpty: true,
    });
  };

  const title = !pair
    ? `Merge ${playerName} into another player`
    : `Merge ${withBirthYear(
        preview?.merge.name ?? pair.mergeName,
        preview ? preview.merge.birthYear : pair.mergeBirthYear,
      )} into ${withBirthYear(
        preview?.keep.name ?? pair.keepName,
        preview ? preview.keep.birthYear : pair.keepBirthYear,
      )}?`;

  const refusalId = `${titleId}-refusal`;
  const differsId = `${titleId}-differs`;
  // R1 (Jason, 2026-12-03): different names and/or home sports are warned at
  // the top, side by side, and the merge stays allowed.
  const differLines: string[] = [];
  if (preview?.differs.names) {
    differLines.push(
      `Different names: ${preview.merge.name} (goes away) → ${preview.keep.name} (keeps)`,
    );
  }
  if (preview?.differs.sports) {
    differLines.push(
      `Different sports: ${preview.merge.sport} (goes away) → ${preview.keep.sport} (keeps)`,
    );
  }
  const describedBy =
    [preview?.refusal !== undefined ? refusalId : null, differLines.length > 0 ? differsId : null]
      .filter((id): id is string => id !== null)
      .join(" ") || undefined;
  // The one status region: the comparison while it loads, then the phase of the
  // run. The moved count is the visible tail only (aria-hidden), so the region
  // changes for assistive tech once per phase, never once per page of cards.
  const statusPhase =
    progress.phase || (pair !== null && preview === undefined ? "Comparing the two players…" : "");

  const swapLabel =
    preview &&
    `Keep ${preview.merge.name}${
      preview.merge.birthYear !== null ? `, b. ${preview.merge.birthYear}` : ""
    } instead`;

  return (
    <DialogFrame
      labelledBy={titleId}
      scrimClassName="fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-4 outline-none"
      panelClassName="flex max-h-[calc(100dvh-2rem)] w-full max-w-3xl flex-col rounded-lg border border-rule-strong bg-raised-deep shadow-xl shadow-offset"
      scrimRef={dialogRef}
      scrimProps={{
        tabIndex: -1,
        onKeyDown,
        onClick: close,
        "aria-busy": running || undefined,
      }}
      panelProps={{ onClick: (event) => event.stopPropagation() }}
    >
      <h2
        id={titleId}
        ref={titleRef}
        tabIndex={-1}
        className="shrink-0 rounded-sm px-5 pt-5 pb-4 text-lg font-semibold text-ink wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
      >
        {title}
      </h2>

      {differLines.length > 0 && (
        <div id={differsId} className="shrink-0 space-y-1 px-5 pb-3 text-sm text-neon-pink-text">
          {differLines.map((line) => (
            <p key={line} className="wrap-anywhere">
              {line}
            </p>
          ))}
        </div>
      )}

      {pair === null ? (
        <div className="min-h-0 flex-1 px-5 pb-4">
          <Autocomplete<SearchRow>
            query={query}
            onQueryChange={setQuery}
            items={items}
            getKey={(row) => row._id}
            getLabel={(row) => row.name}
            getDescription={(row) =>
              [
                row.sportValue,
                row.birthYear === undefined ? "no birth year" : `b. ${row.birthYear}`,
                ...row.stints.map((s) => s.label),
              ].join(" · ")
            }
            descriptionBelow
            onSelect={(row) => {
              void showPair({
                keepId: row._id,
                mergeId: playerId,
                keepName: row.name,
                mergeName: playerName,
                keepBirthYear: row.birthYear ?? null,
                mergeBirthYear: playerBirthYear ?? null,
              });
            }}
            label="Player to keep"
            placeholder="Search players…"
            loading={debouncedQuery.length > 0 && results === undefined}
            emptyMessage="No players found"
          />
        </div>
      ) : (
        <div
          role="group"
          tabIndex={0}
          aria-label="Merge preview"
          className="min-h-0 flex-1 space-y-5 overflow-y-auto rounded-sm px-5 pb-4 focus-outline"
        >
          {preview === null && !error && (
            <p role="alert" className="text-sm text-neon-pink-text">
              One of these players is gone, so there is nothing to merge.
            </p>
          )}
          {preview && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <SideColumn side={preview.keep} kind="keep" />
                <SideColumn side={preview.merge} kind="merge" />
              </div>

              <NeonButton
                type="button"
                variant="tertiary"
                outline
                aria-disabled={running ? true : undefined}
                onClick={() => {
                  if (running) return;
                  void showPair({
                    keepId: pair.mergeId,
                    mergeId: pair.keepId,
                    keepName: pair.mergeName,
                    mergeName: pair.keepName,
                    keepBirthYear: pair.mergeBirthYear,
                    mergeBirthYear: pair.keepBirthYear,
                  });
                }}
              >
                {swapLabel}
              </NeonButton>

              {preview.conflicts.length > 0 && (
                <section aria-labelledby={`${titleId}-both`}>
                  <h3
                    id={`${titleId}-both`}
                    className="mb-2 text-sm font-semibold text-ink"
                  >
                    Where they differ
                  </h3>
                  <ul className="space-y-1 text-sm text-ink-2">
                    {preview.conflicts.map((c) => (
                      <li key={c.field} className="wrap-anywhere">
                        {c.field}: {c.kept} (kept), {c.dropped} (dropped)
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section aria-labelledby={`${titleId}-moves`}>
                <h3
                  id={`${titleId}-moves`}
                  className="mb-2 text-sm font-semibold text-ink"
                >
                  What moves
                </h3>
                <MovesList lines={mergeMoves(preview)} />
              </section>
            </>
          )}
        </div>
      )}

      <div className="shrink-0 space-y-3 border-t border-rule px-5 pt-4 pb-5">
        {/* Always mounted, so the region exists before the first line lands. */}
        <p role="status" className="text-sm text-ink-2 wrap-anywhere empty:hidden">
          {statusPhase}
          {progress.count !== undefined && (
            <>
              {" "}
              <span aria-hidden="true">{progress.count}</span>
            </>
          )}
        </p>
        {preview && preview.refusal !== undefined && (
          <p id={refusalId} role="alert" className="text-sm text-neon-pink-text wrap-anywhere">
            {preview.refusal}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-neon-pink-text wrap-anywhere">
            {error}
          </p>
        )}
        {preview && !running && preview.refusal === undefined && (
          <p className="text-sm text-ink-2 wrap-anywhere">
            {withBirthYear(preview.merge.name, preview.merge.birthYear)} is deleted once everything
            has moved. There is no undo.
          </p>
        )}
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          {preview && (
            <NeonButton
              type="button"
              variant="negative"
              aria-disabled={running || preview.refusal !== undefined ? true : undefined}
              aria-describedby={describedBy}
              onClick={() => void confirm()}
            >
              {running ? "Merging…" : "Yes, merge"}
            </NeonButton>
          )}
          <NeonButton
            type="button"
            variant="secondary"
            aria-disabled={running ? true : undefined}
            onClick={close}
          >
            Cancel
          </NeonButton>
        </div>
      </div>
    </DialogFrame>
  );
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

function SideColumn({ side, kind }: { side: MergeSide; kind: "keep" | "merge" }) {
  const keeps = kind === "keep";
  return (
    <div
      role="group"
      aria-label={`${keeps ? "Kept player" : "Merged-away player"}: ${side.name}`}
      className={`min-w-0 space-y-2 rounded-md border p-3 text-sm ${
        keeps ? "border-neon-green/40" : "border-neon-pink/40"
      }`}
    >
      <p
        className={`font-semibold ${keeps ? "text-neon-green-text" : "text-neon-pink-text"}`}
      >
        {keeps ? "Keeps" : "Goes away"}
      </p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold text-ink wrap-anywhere">
        {side.name}
        <SportTag label={side.sport} />
      </p>
      <ul className="space-y-1 text-ink-2">
        <li>Born: {birthLine(side)}</li>
        {side.isHallOfFame && <li>Hall of Fame</li>}
        {side.linkedToMlb && <li>Linked to MLB</li>}
        {side.extraSports.length > 0 && (
          <li className="wrap-anywhere">Also plays: {side.extraSports.join(", ")}</li>
        )}
        {side.aliases.length > 0 && (
          <li className="wrap-anywhere">Also known as: {side.aliases.join(", ")}</li>
        )}
        {side.stints.map((s) => (
          <li key={stintKey(s)} className="wrap-anywhere">
            {stintLine(s, side.managingStintLabel)}
          </li>
        ))}
        <li>{count(side.cardCount, "card", "cards", side.cardCountCapped)}</li>
        {side.cameoCount > 0 && (
          <li>{count(side.cameoCount, "cameo appearance", "cameo appearances", side.cameoCountCapped)}</li>
        )}
      </ul>
    </div>
  );
}

function MovesList({ lines }: { lines: string[] }) {
  if (lines.length === 0) {
    return <p className="text-sm text-ink-2">No cards or details to move.</p>;
  }
  return (
    <ul className="divide-y divide-rule rounded border border-rule text-sm text-foreground">
      {lines.map((line) => (
        <li key={line} className="p-2 wrap-anywhere">
          {line}
        </li>
      ))}
    </ul>
  );
}
