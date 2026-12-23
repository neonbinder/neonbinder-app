import { useEffect, useRef, useState, type ReactNode } from "react";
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

export function Prompt({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="rounded-md border border-notice-warn-rule bg-notice-warn-bg px-3 py-2">
      <p className="m-0 text-sm text-notice-warn-ink">{text}</p>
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
}: {
  runId: Id<"intakeRuns">;
  row: IntakeMatchRow;
  label: string;
  /** The card went back to be checked; it leaves the lane. */
  onQueued: () => void;
}) {
  const retry = useMutation(api.intakeRuns.retryIntakeMatchCheck);
  const lookInAll = useMutation(api.intakeRuns.lookInAllForIntakeMatch);
  const { inform, notify } = usePageApi();
  const busy = useRef(false);
  const canRetry = row.checkState === "failed" || row.checkState === "capped" || row.versionReason === "lookupFailed";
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
        <NeonButton size="1" variant="secondary" className={BUTTON} aria-label={`Try again on ${label}`} onClick={() => ask(retry)}>
          Try again
        </NeonButton>
      )}
      {row.lookWider && (
        <NeonButton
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

/** A pair's versions, read once when first wanted (never subscribed). null: couldn't be read. */
function useVersionChoices(runId: Id<"intakeRuns">, pairId: Id<"placeholderPairs">, wanted: boolean) {
  const { query, ready } = useOneOffQuery();
  const { notify } = usePageApi();
  const [read, setRead] = useState<{ pairId: string; versions: Versions | null } | null>(null);
  const notifyRef = useRef(notify);
  useEffect(() => {
    notifyRef.current = notify;
  });
  useEffect(() => {
    if (!wanted || !ready) return;
    let live = true;
    query(api.intakeRuns.intakeVersionChoices, { runId, pairId }).then(
      (versions) => {
        if (live) setRead({ pairId, versions });
      },
      (e: unknown) => {
        if (!live) return;
        setRead({ pairId, versions: null });
        notifyRef.current(writeErrorMessage(e));
      },
    );
    return () => {
      live = false;
    };
  }, [wanted, ready, query, runId, pairId]);
  return read?.pairId === pairId ? read.versions : undefined;
}

function VersionPicker({
  label,
  versions,
  onPick,
}: {
  label: string;
  /** undefined while being read. */
  versions: Version[] | undefined;
  onPick: (version: Version) => void;
}) {
  const [typed, setTyped] = useState("");
  const needle = typed.trim().toLowerCase();
  const items = (versions ?? []).filter((v) => v.label.toLowerCase().includes(needle));
  return (
    <Autocomplete<Version>
      label={label}
      placeholder="Type to narrow the list"
      query={typed}
      onQueryChange={setTyped}
      items={items}
      getKey={(v) => v.versionId}
      getLabel={(v) => v.label}
      onSelect={(v) => {
        setTyped("");
        onPick(v);
      }}
      loading={versions === undefined}
      openOnEmpty
      className="w-full"
      inputClassName="text-ellipsis"
      emptyMessage="No version by that name"
    />
  );
}

const TRUNCATED_LINE = "This set has more versions than fit here.";

/** In the card's drawer: the sets on a tie, and the versions this card could be. */
export function DrawerVersions({
  runId,
  row,
  onPickCard,
}: {
  runId: Id<"intakeRuns">;
  row: IntakeMatchRow;
  onPickCard: (cardId: Id<"cardChecklist">) => void;
}) {
  const choices = useVersionChoices(runId, row.pairId, true);
  const [chosen, setChosen] = useState<Version | null>(null);
  if (choices === null) return null;
  if (choices && choices.versions.length === 0 && choices.tiedSets.length === 0) return null;
  return (
    <div className="space-y-2">
      {choices && choices.tiedSets.length > 0 && (
        <p className="m-0 text-sm text-ink-2">It could be in: {choices.tiedSets.map((s) => s.title).join(", ")}.</p>
      )}
      {(!choices || choices.versions.length > 0) && (
        <div>
          <p aria-hidden="true" className="m-0 mb-1 text-xs font-semibold text-ink-2">
            Version
          </p>
          <VersionPicker
            label="Version"
            versions={choices?.versions}
            onPick={(version) => {
              // One card of that version: that's the answer. Two or more: ask which.
              if (version.cards.length === 1) onPickCard(version.cards[0]._id);
              else setChosen(version);
            }}
          />
        </div>
      )}
      {chosen && chosen.cards.length > 1 && (
        <Prompt text={`Which card in ${chosen.label}?`}>
          {chosen.cards.map((card) => (
            <NeonButton key={card._id} size="1" variant="secondary" outline className={BUTTON} onClick={() => onPickCard(card._id)}>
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
  const choices = useVersionChoices(runId, row.pairId, wanted);
  const answer = useMutation(api.intakeRuns.answerIntakeVersionGroup);
  const { inform, notify } = usePageApi();

  const answerAll = async (version: Version) => {
    onStart();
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
      <Prompt text={`Which version are ${label} and ${more} more?`}>
        <VersionPicker label={`Version for ${label} and ${more} more`} versions={choices === null ? [] : choices?.versions} onPick={(v) => void answerAll(v)} />
        {choices?.truncated && <p className="m-0 text-xs text-ink-3">{TRUNCATED_LINE}</p>}
      </Prompt>
    </div>
  );
}
