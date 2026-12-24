import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import NeonButton from "@/components/modules/NeonButton";
import { Autocomplete } from "@/components/primitives/Autocomplete";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useOneOffQuery } from "@/src/hooks/useOneOffQuery";
import { writeErrorMessage } from "../data/store";
import { usePageApi } from "../pageApi";
import { cardLabel, type IntakeMatchRow } from "./realLanes";

/**
 * NEO-939 — what a collector can do with a "Check this" card from a wide pick:
 * check it again, look wider, pick the version, or answer one version for a
 * group of cards.
 */

type Versions = NonNullable<FunctionReturnType<typeof api.intakeRuns.intakeVersionChoices>>;
type Version = Versions["versions"][number];
type CheckResult = FunctionReturnType<typeof api.intakeRuns.retryIntakeMatchCheck>;

export function Prompt({
  text,
  textId,
  keepClear = false,
  children,
}: {
  text: string;
  /** For a control that should be heard with the question. */
  textId?: string;
  /** A combobox inside must not open its list over this box. */
  keepClear?: boolean;
  children?: ReactNode;
}) {
  return (
    <div data-keep-clear={keepClear ? "" : undefined} className="rounded-md border border-notice-warn-rule bg-notice-warn-bg px-3 py-2">
      <p id={textId} className="m-0 text-sm text-notice-warn-ink">
        {text}
      </p>
      {children && <div className="mt-2 flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

function checkLine(result: CheckResult, label: string): string {
  switch (result) {
    case "queued":
      return `Checking ${label} again…`;
    case "settled":
      return `Checked ${label} again.`;
    case "capped":
      return "The daily card-check limit is used up. Try again tomorrow.";
    case "limit":
      return "That card has used all its tries. Find it by hand.";
    case "notNeeded":
      return "Nothing to check again for that card.";
  }
}

const BUTTON = "h-auto min-h-6 max-w-full whitespace-normal py-1 text-left wrap-anywhere max-sm:min-h-11";

/** Try again (a check that never finished), and "Look in all <wider>". */
export function CheckActions({
  runId,
  row,
  label,
  onQueued,
  onGone,
}: {
  runId: Id<"intakeRuns">;
  row: IntakeMatchRow;
  label: string;
  /** The card went back to be checked; it leaves the lane. */
  onQueued: () => void;
  /** A button left the screen while it had focus, and focus fell to the page. */
  onGone: () => void;
}) {
  const retry = useMutation(api.intakeRuns.retryIntakeMatchCheck);
  const lookInAll = useMutation(api.intakeRuns.lookInAllForIntakeMatch);
  const { inform, notify } = usePageApi();
  const busy = useRef(false);
  // Runs as the button leaves, while focus is still on it.
  const watch = (node: HTMLButtonElement | null) => {
    if (!node) return;
    return () => {
      if (document.activeElement !== node) return;
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) onGone();
      });
    };
  };
  // The server says whether Try again would be taken (tries left included).
  const { canRetry } = row;
  if (!canRetry && !row.lookWider) return null;
  const ask = (check: typeof retry) => {
    if (busy.current) return;
    busy.current = true;
    void check({ runId, pairId: row.pairId })
      .then(
        (result) => {
          inform(checkLine(result, label));
          if (result === "queued") onQueued();
        },
        (e: unknown) => notify(writeErrorMessage(e)),
      )
      .finally(() => {
        busy.current = false;
      });
  };
  return (
    <div className="flex flex-wrap gap-2">
      {canRetry && (
        <NeonButton ref={watch} size="1" variant="secondary" className={BUTTON} aria-label={`Try again on ${label}`} onClick={() => ask(retry)}>
          Try again
        </NeonButton>
      )}
      {row.lookWider && (
        <NeonButton
          ref={watch}
          size="1"
          variant="secondary"
          outline
          className={BUTTON}
          aria-label={`Look in all ${row.lookWider.title} for ${label}`}
          onClick={() => ask(lookInAll)}
        >
          Look in all {row.lookWider.title}
        </NeonButton>
      )}
    </div>
  );
}

/**
 * A pair's versions, read once when first wanted (never subscribed). `versions`
 * undefined: being read, or the read `failed`; null: the pair isn't the
 * caller's to see.
 */
function useVersionChoices(runId: Id<"intakeRuns">, pairId: Id<"placeholderPairs">, wanted: boolean) {
  const { query, ready } = useOneOffQuery();
  const [read, setRead] = useState<{ pairId: string; versions?: Versions | null; failed: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!wanted || !ready) return;
    let live = true;
    query(api.intakeRuns.intakeVersionChoices, { runId, pairId }).then(
      (versions) => {
        if (live) setRead({ pairId, versions, failed: false });
      },
      () => {
        if (live) setRead({ pairId, failed: true });
      },
    );
    return () => {
      live = false;
    };
  }, [wanted, ready, query, runId, pairId, attempt]);
  const mine = read?.pairId === pairId ? read : null;
  return {
    choices: mine?.versions,
    failed: !!mine?.failed,
    retry: () => {
      setRead(null);
      setAttempt((n) => n + 1);
    },
  };
}

const FAILED_LINE = "Couldn't load the versions.";

const MOVE_KEYS = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);

function VersionPicker({
  label,
  retryName,
  versions,
  failed,
  onRetry,
  guardEnter = false,
  current,
  onPick,
}: {
  label: string;
  /** The retry button's name, when the read failed. */
  retryName: string;
  /** undefined while being read. */
  versions: Version[] | undefined;
  failed: boolean;
  onRetry: () => void;
  /**
   * Enter takes the highlighted version only once the collector has moved or
   * typed, never the one the list opened on: it is a pick they haven't made.
   */
  guardEnter?: boolean;
  /** The version the card is on: shown in the box, and marked in the list. */
  current?: { id: string | undefined; label: string };
  onPick: (version: Version) => void;
}) {
  /** null: nothing typed, so the box shows the current version. */
  const [typed, setTyped] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const needle = (typed ?? "").trim().toLowerCase();
  const items = (versions ?? []).filter((v) => v.label.toLowerCase().includes(needle));
  const engaged = moved || needle !== "";
  const hintId = useId();
  return (
    <div
      ref={box}
      className="w-full"
      onKeyDownCapture={(e) => {
        if (MOVE_KEYS.has(e.key)) setMoved(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setMoved(false);
      }}
    >
      <Autocomplete<Version>
        label={label}
        placeholder="Type to narrow the list"
        query={typed ?? current?.label ?? ""}
        onQueryChange={(next) => {
          setTyped(next);
          setMoved(false);
        }}
        items={items}
        getKey={(v) => v.versionId}
        getLabel={(v) => v.label}
        onSelect={(v) => {
          setTyped(null);
          onPick(v);
        }}
        selectedKey={current?.id}
        // Typing replaces the version shown, and leaving puts it back.
        selectOnFocus={!!current}
        onDismiss={current ? () => setTyped(null) : undefined}
        holdEnter={guardEnter ? () => !engaged : undefined}
        describedBy={guardEnter ? hintId : undefined}
        loading={versions === undefined && !failed}
        openOnEmpty
        hideWhenEmpty={failed}
        className="w-full"
        inputClassName="text-ellipsis"
        emptyMessage="No version by that name"
      />
      {guardEnter && (
        <span id={hintId} className="sr-only">
          Use the arrow keys, then Enter.
        </span>
      )}
      {failed && (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <p role="alert" className="m-0 text-xs text-ink">
            {FAILED_LINE}
          </p>
          <NeonButton
            size="1"
            variant="secondary"
            outline
            className={BUTTON}
            aria-label={retryName}
            onClick={() => {
              // Focus first: this button goes as the read starts again.
              box.current?.querySelector("input")?.focus();
              onRetry();
            }}
          >
            Try again
          </NeonButton>
        </div>
      )}
    </div>
  );
}

const TRUNCATED_LINE = "This set has more versions than fit here.";

/** In the card's drawer: the sets on a tie, and the versions this card could be. */
export function DrawerVersions({
  runId,
  row,
  checking,
  onPickCard,
}: {
  runId: Id<"intakeRuns">;
  row: IntakeMatchRow;
  /**
   * Still to be checked: a tie's sets are named, and picking the version NB
   * already guessed confirms it. On any other card that pick changes nothing.
   */
  checking: boolean;
  onPickCard: (cardId: Id<"cardChecklist">) => void;
}) {
  const { choices, failed, retry } = useVersionChoices(runId, row.pairId, true);
  // A new object each pick, so picking the same version again moves focus again.
  const [chosen, setChosen] = useState<{ version: Version; from: IntakeMatchRow["cardId"] } | null>(null);
  // The card changed some other way: that question is over.
  if (chosen && chosen.from !== row.cardId) setChosen(null);
  const firstCard = useRef<HTMLButtonElement>(null);
  const questionId = useId();
  useEffect(() => {
    if (chosen) firstCard.current?.focus();
  }, [chosen]);
  if (choices === null) return null;
  // Only a card being checked is sure to have versions: on any other the box
  // waits for the answer, so it never goes from under the keyboard.
  if (!checking && !choices && !failed) return null;
  const ties = checking ? (choices?.tiedSets ?? []) : [];
  if (choices && choices.versions.length === 0 && ties.length === 0) return null;
  // The card's own checklist is its version. One that isn't listed (found by
  // hand, elsewhere) reads as its checklist's title.
  const onNow = choices ? (choices.versions.find((v) => v.versionId === row.checklistId)?.label ?? row.cardTitle ?? "") : "";
  return (
    <div className="space-y-2">
      {ties.length > 0 && (
        <p className="m-0 text-sm text-ink-2">It could be in: {ties.map((s) => s.title).join(", ")}.</p>
      )}
      {(!choices || choices.versions.length > 0) && (
        <div>
          <p aria-hidden="true" className="m-0 mb-1 text-xs font-semibold text-ink-2">
            Version
          </p>
          <VersionPicker
            label="Version"
            retryName="Try again: versions"
            versions={choices?.versions}
            failed={failed}
            onRetry={retry}
            guardEnter
            current={{ id: row.checklistId, label: onNow }}
            onPick={(version) => {
              setChosen(null);
              if (version.versionId === row.checklistId && !checking) return;
              // One card of that version: that's the answer. Two or more: ask which.
              if (version.cards.length === 1) onPickCard(version.cards[0]._id);
              else setChosen({ version, from: row.cardId });
            }}
          />
        </div>
      )}
      {chosen && chosen.version.cards.length > 1 && (
        <Prompt text={`Which card in ${chosen.version.label}?`} textId={questionId}>
          {chosen.version.cards.map((card, at) => (
            <NeonButton
              key={card._id}
              ref={at === 0 ? firstCard : undefined}
              aria-describedby={at === 0 ? questionId : undefined}
              size="1"
              variant="secondary"
              outline
              className={BUTTON}
              onClick={() => {
                setChosen(null);
                onPickCard(card._id);
              }}
            >
              {cardLabel(card)}
            </NeonButton>
          ))}
        </Prompt>
      )}
      {choices?.truncated && <p className="m-0 text-xs text-ink-3">{TRUNCATED_LINE}</p>}
    </div>
  );
}

const cards = (n: number) => `${n} ${n === 1 ? "card" : "cards"}`;
const stillNeed = (n: number) => `${n} still ${n === 1 ? "needs" : "need"} you.`;

function groupLine(version: string, answered: number, left: number): string {
  if (answered === 0) return left === 0 ? "Those cards are already settled." : `Couldn't settle any of them as ${version}. ${stillNeed(left)}`;
  return `Set ${cards(answered)} to ${version}.${left > 0 ? ` ${stillNeed(left)}` : ""}`;
}

/**
 * On a group's first tile: one version answered for every card that shares the
 * question. The server takes them a batch at a time; a card that version
 * doesn't settle stays with the collector.
 */
export function GroupQuestion({
  runId,
  row,
  label,
  more,
  onStart,
  onEnd,
}: {
  runId: Id<"intakeRuns">;
  /** The group's first card; its `groupKey` names the group. */
  row: IntakeMatchRow & { groupKey: string };
  label: string;
  /** How many other cards share the question. */
  more: number;
  /** An answer is on its way: the question steps off the screen until it lands. */
  onStart: () => void;
  onEnd: () => void;
}) {
  const [wanted, setWanted] = useState(false);
  const { choices, failed, retry } = useVersionChoices(runId, row.pairId, wanted);
  const answer = useMutation(api.intakeRuns.answerIntakeVersionGroup);
  const { inform, notify } = usePageApi();

  const answerAll = async (version: Version) => {
    onStart();
    inform(`Setting ${cards(more + 1)}…`);
    let answered = 0;
    let left = 0;
    let after: number | undefined;
    try {
      for (;;) {
        const result = await answer({
          runId,
          groupKey: row.groupKey,
          versionId: version.versionId,
          ...(after === undefined ? {} : { after }),
        });
        answered += result.answered;
        left += result.left;
        if (result.next === null) break;
        after = result.next;
      }
      inform(groupLine(version.label, answered, left));
    } catch (e) {
      notify(writeErrorMessage(e));
    } finally {
      onEnd();
    }
  };

  return (
    <div onFocus={() => setWanted(true)}>
      <Prompt text={`Which version are ${label} and ${more} more?`} keepClear>
        <VersionPicker
          label={`Version for ${label} and ${more} more`}
          retryName={`Try again: versions for ${label} and ${more} more`}
          versions={choices === null ? [] : choices?.versions}
          failed={failed}
          onRetry={retry}
          guardEnter
          onPick={(v) => void answerAll(v)}
        />
        {choices?.truncated && <p className="m-0 text-xs text-ink-3">{TRUNCATED_LINE}</p>}
      </Prompt>
    </div>
  );
}
