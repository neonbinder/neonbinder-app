import { CheckCircleIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import type { ReactNode } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { RunGlyph } from "@/components/modules/RunLedger";
import { WaitingOnMarketplace } from "@/components/modules/WaitingOnMarketplace";
import { FOCUS } from "../../../prototypes/p1/ui";
import type { CardId, ListingPlatform, SyncProblem, SyncStatus, VariantId } from "../../data/types";
import {
  GONE_CARD,
  TONES,
  foldedLines,
  stepKind,
  stepWaitingSince,
  type LedgerLine,
} from "./SyncStatusView";
import { PLATFORM_NAME, problemCardName, problemSentence, runStepsName, stepName, STEP_STATE_WORD, whenSynced } from "./copy";
import {
  groupBySet,
  hasError,
  queuedCardCount,
  queueLines,
  type ActiveSync,
  type PlatformOutcome,
  type QueuedSet,
  type SetGroup,
} from "./syncBySet";

/**
 * NEO-759 — the proposed Inventory → Sync status screen. Presentational:
 * everything comes in as props, nothing reads Convex, so the real tab adopts
 * it by handing it `useSyncStatus()`, a way to open a card and the report.
 *
 * What a seller wants from it, in order: what is listed, what listed most
 * recently, and anything that went wrong. So, top to bottom:
 *
 * 1. Syncing now, then the queue (Jason: "active and queued syncs at the
 *    top"). Only a sync going now shows its steps; once it is done the steps
 *    are gone, because they only matter while it runs.
 * 2. Listed now: how many cards are listed on each platform.
 * 3. Recent syncs, by set (Jason: "by set not by platform"): the set is the
 *    heading, then each platform with the count it listed, or its errors.
 *
 * An error is a card the marketplace turned down, a card that can't list for
 * want of a league, or a sync that failed. Errors are pink, say "error" in
 * words, and carry "Report to our crew" (the dashboard's own button, NEO-536)
 * so the seller can escalate. A card that does not meet the criteria for
 * listing is no error and is not on this screen at all.
 *
 * Headings: h2 for each part, h3 for each set. The page above owns the h1.
 */

export interface SyncStatusProposalProps {
  status: SyncStatus;
  /**
   * What waits for the next sync, by set and platform, each with the server's
   * own count (the queue list is capped, so a count can't come from `status`).
   * A set with fewer than 5 cards queued lists them; 5 or more is one line.
   */
  queuedSets: ReadonlyArray<QueuedSet>;
  /**
   * Cards listed now on each platform. Its own number: a set list is capped,
   * so it can't be added up from the sets below.
   */
  listedTotals: Partial<Record<ListingPlatform, number>>;
  /** A card link: opens the card's panel over this screen. */
  onOpenCard: (cardId: CardId) => void;
  /** "Report to our crew" on a set's errors on one platform. */
  onReport: (variantId: VariantId, platform: ListingPlatform) => void;
  /** Reports sent from here, as `reportKey` says them: those lines read "Reported". */
  reported?: ReadonlySet<string>;
}

/** What a report is keyed on: a set on one platform, as the crew's reports are. */
export function reportKey(variantId: VariantId, platform: ListingPlatform): string {
  return `${variantId}:${platform}`;
}

const H2 = "text-lg font-semibold text-ink";
const SHEET = "rounded-lg border border-rule-strong bg-raised shadow-offset";

export default function SyncStatusProposal({
  status,
  queuedSets,
  listedTotals,
  onOpenCard,
  onReport,
  reported,
}: SyncStatusProposalProps) {
  const { active, sets } = groupBySet(status);
  const platforms = status.platforms.map((p) => p.platform);
  if (platforms.length === 0) {
    return <p className="rounded-md border border-dashed border-rule-strong px-3 py-2 text-sm text-ink-3">Nothing has synced yet. Press Sync on a checklist and it shows up here.</p>;
  }
  return (
    <div className="space-y-8">
      {active.length > 0 && (
        <section aria-labelledby="sync-now" className="space-y-3">
          <h2 id="sync-now" className={H2}>
            Syncing now
          </h2>
          <ul className="space-y-3">
            {active.map((a) => (
              <li key={`${a.platform}-${a.variantId ?? a.setLabel}`}>
                <RunningSync sync={a} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {queuedCardCount(queuedSets) > 0 && <Queue queuedSets={queuedSets} />}

      <section aria-labelledby="listed-now" className="space-y-3">
        <h2 id="listed-now" className={H2}>
          Listed now
        </h2>
        <ul className={`grid grid-cols-1 divide-y divide-rule-strong sm:grid-cols-3 sm:divide-x sm:divide-y-0 ${SHEET}`}>
          {platforms.map((platform) => (
            <li key={platform} className="flex items-baseline justify-between gap-3 px-4 py-3 sm:flex-col sm:items-start sm:gap-0.5">
              <span className="text-sm font-medium text-ink-2">{PLATFORM_NAME[platform]}</span>
              <span className="text-ink">
                <span className="text-3xl font-bold tabular-nums">{(listedTotals[platform] ?? 0).toLocaleString()}</span>{" "}
                <span className="text-sm text-ink-2">listed</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="recent-syncs" className="space-y-3">
        <h2 id="recent-syncs" className={H2}>
          Recent syncs
        </h2>
        {sets.length === 0 ? (
          <p className="text-sm text-ink-2">Nothing has finished syncing yet.</p>
        ) : (
          <ol className={`divide-y divide-rule-strong ${SHEET}`}>
            {sets.map((set) => (
              <li key={set.variantId}>
                <SetSection set={set} onOpenCard={onOpenCard} onReport={onReport} reported={reported} />
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

/** The sync going now: its set and platform, when it started, and the steps as they land. */
function RunningSync({ sync }: { sync: ActiveSync }) {
  const name = PLATFORM_NAME[sync.platform];
  const lines = foldedLines(sync.steps, sync.platform, "running");
  return (
    <div className="space-y-3 rounded-lg border-2 border-selection bg-raised p-4 shadow-offset">
      <p className="flex items-start gap-2 text-sm text-ink">
        <RunGlyph kind="building" tones={TONES} />
        <span className="min-w-0 flex-1">
          <span className="font-semibold">{sync.setLabel}</span> on {name}
        </span>
        <span className="shrink-0 tabular-nums text-ink-3">started {whenSynced(sync.startedAt)}</span>
      </p>
      {lines.length > 0 && <StepChips lines={lines} name={runStepsName(sync.setLabel, sync.platform)} />}
      {/* Mounted always, empty while nothing is outstanding: the first wait is announced as reliably as the rest. */}
      <WaitingOnMarketplace waitingSince={stepWaitingSince(sync.steps)} marketplace={name} />
    </div>
  );
}

const CHIP: Record<LedgerLine["status"], string> = {
  done: "border-rule-strong text-ink",
  working: "border-selection font-medium text-ink",
  waiting: "border-rule-strong text-ink-3",
  failed: "border-notice-danger-rule font-medium text-notice-danger-ink",
};

/** A running sync's steps as chips, in run order. Only ever drawn for a sync going now. */
function StepChips({ lines, name }: { lines: ReadonlyArray<LedgerLine>; name: string }) {
  return (
    // role="list": Safari/VoiceOver drops a list's semantics under list-style: none unless it is said outright.
    <ol role="list" aria-label={name} className="flex flex-wrap gap-2">
      {lines.map(({ label, status }) => (
        <li
          key={label}
          aria-label={stepName(label, status)}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm ${CHIP[status]}`}
        >
          <span className="-mt-0.5 flex">
            <RunGlyph kind={stepKind(status)} tones={TONES} />
          </span>
          <span>
            {label}
            <span className="sr-only">, {STEP_STATE_WORD[status]}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

function Queue({ queuedSets }: { queuedSets: ReadonlyArray<QueuedSet> }) {
  const lines = queueLines(queuedSets);
  return (
    <section aria-labelledby="queued" className="space-y-3">
      <h2 id="queued" className={H2}>
        Queued for the next sync ({queuedCardCount(queuedSets).toLocaleString()})
      </h2>
      <ul aria-labelledby="queued" className={`divide-y divide-rule-strong text-sm ${SHEET}`}>
        {lines.map((line) =>
          line.kind === "card" ? (
            <li key={`${line.platform}-${line.card.cardId}-${line.card.changedAt}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="font-semibold tabular-nums text-ink">
                  {line.card.cardNo || line.card.cardLabel?.trim() ? problemCardName(line.card) : GONE_CARD}
                </span>
                <span className="text-ink-2">
                  {" "}
                  in {line.card.setLabel} on {PLATFORM_NAME[line.platform]}
                </span>
              </span>
              <span className="tabular-nums text-ink-3">queued {whenSynced(line.card.changedAt)}</span>
            </li>
          ) : (
            <li key={`${line.platform}-${line.set.variantId}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="font-semibold text-ink">{line.set.setLabel}</span>
                <span className="text-ink-2">
                  {" "}
                  on {PLATFORM_NAME[line.platform]} · <span className="tabular-nums">{line.set.count.toLocaleString()} cards</span>
                </span>
              </span>
              <span className="tabular-nums text-ink-3">oldest queued {whenSynced(line.set.oldestAt)}</span>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

/** One set: its name, then a line for each platform it synced to. */
function SetSection({
  set,
  onOpenCard,
  onReport,
  reported,
}: {
  set: SetGroup;
  onOpenCard: SyncStatusProposalProps["onOpenCard"];
  onReport: SyncStatusProposalProps["onReport"];
  reported: ReadonlySet<string> | undefined;
}) {
  return (
    <section className="px-4 py-3.5">
      <h3 className="text-base font-semibold text-ink">{set.setLabel}</h3>
      <ul className="mt-2 space-y-2.5">
        {set.outcomes.map((outcome) => (
          <li key={outcome.platform}>
            <PlatformLine
              set={set}
              outcome={outcome}
              onOpenCard={onOpenCard}
              onReport={onReport}
              isReported={reported?.has(reportKey(set.variantId, outcome.platform)) ?? false}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "1 error", "2 errors". */
function errorCount(outcome: PlatformOutcome): number {
  return outcome.cardErrors.length + (outcome.syncError !== undefined ? 1 : 0);
}

function PlatformLine({
  set,
  outcome,
  onOpenCard,
  onReport,
  isReported,
}: {
  set: SetGroup;
  outcome: PlatformOutcome;
  onOpenCard: SyncStatusProposalProps["onOpenCard"];
  onReport: SyncStatusProposalProps["onReport"];
  isReported: boolean;
}) {
  const name = PLATFORM_NAME[outcome.platform];
  const failed = hasError(outcome);
  const errors = errorCount(outcome);
  const words: string[] = [];
  if (outcome.listed !== null) words.push(`${outcome.listed.toLocaleString()} listed`);
  if (outcome.syncError !== undefined && outcome.listed === null) words.push("Sync failed");
  if (outcome.cardErrors.length > 0) words.push(`${outcome.cardErrors.length} ${outcome.cardErrors.length === 1 ? "error" : "errors"}`);
  return (
    <div>
      {/* A phone: the platform and the time share a line and the outcome sits under the platform. From sm up: platform, outcome, time. */}
      <p className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-0.5 text-sm sm:grid-cols-[9rem_1fr_auto]">
        <span className="font-medium text-ink">{name}</span>
        <span
          className={`flex min-w-0 items-start gap-1.5 max-sm:col-span-2 max-sm:row-start-2 ${failed ? "font-medium text-notice-danger-ink" : "text-ink"}`}
        >
          <RunGlyph kind={failed ? "failed" : "built"} tones={TONES} />
          <span>
            {!failed && <span className="sr-only">Synced, </span>}
            {words.join(", ")}
            {failed && <span className="sr-only">, {errors === 1 ? "1 error to look at" : `${errors} errors to look at`}</span>}
          </span>
        </span>
        {outcome.at !== undefined && (
          <span className="shrink-0 tabular-nums text-ink-3 max-sm:col-start-2 max-sm:row-start-1 sm:col-start-3">{whenSynced(outcome.at)}</span>
        )}
      </p>
      {failed && (
        <div className="mt-2 sm:ml-[9.75rem]">
          <ErrorBlock outcome={outcome} onOpenCard={onOpenCard} />
          <Report set={set} outcome={outcome} onReport={onReport} reported={isReported} />
        </div>
      )}
    </div>
  );
}

/** The errors, in pink: the sync's own failure first, then each card. */
function ErrorBlock({ outcome, onOpenCard }: { outcome: PlatformOutcome; onOpenCard: SyncStatusProposalProps["onOpenCard"] }) {
  const platform = outcome.platform;
  return (
    <ul className="space-y-2 rounded-md border border-notice-danger-rule bg-notice-danger-bg px-3 py-2 text-sm text-notice-danger-ink">
      {outcome.syncError !== undefined && (
        <ErrorItem>
          <span>{outcome.syncError}</span>
        </ErrorItem>
      )}
      {outcome.cardErrors.map((problem, i) => (
        <ErrorItem key={`${problem.cardId ?? problem.cardNo ?? "unmatched"}-${problem.reason}-${i}`}>
          <CardError problem={problem} platform={platform} onOpenCard={onOpenCard} />
        </ErrorItem>
      ))}
    </ul>
  );
}

function ErrorItem({ children }: { children: ReactNode }) {
  return (
    <li className="flex items-start gap-2">
      <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </li>
  );
}

/**
 * One card's error: its name opens the card's panel over this screen (a
 * button, so nothing navigates and focus comes back to it on close), then
 * NB's own sentence for what went wrong.
 */
function CardError({
  problem,
  platform,
  onOpenCard,
}: {
  problem: SyncProblem;
  platform: ListingPlatform;
  onOpenCard: SyncStatusProposalProps["onOpenCard"];
}) {
  const label = problemCardName(problem, platform);
  // On this screen the report is right below, so the sentence says "Report it" (the dashboard's wording).
  const sentence = problemSentence(problem, false, platform, "dashboard");
  const { cardId } = problem;
  return (
    <>
      {cardId ? (
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => onOpenCard(cardId)}
          className={`rounded-sm font-semibold text-ink underline decoration-neon-blue-text underline-offset-2 hover:text-neon-blue-text max-sm:-my-2.5 max-sm:py-2.5 ${FOCUS}`}
        >
          {label}
        </button>
      ) : (
        <span className="font-semibold text-ink">{label}</span>
      )}{" "}
      <span>{sentence}</span>
    </>
  );
}

/** "Report to our crew" for a set's errors on one platform, or "Reported" once sent. */
function Report({
  set,
  outcome,
  onReport,
  reported,
}: {
  set: SetGroup;
  outcome: PlatformOutcome;
  onReport: SyncStatusProposalProps["onReport"];
  reported: boolean;
}) {
  const name = PLATFORM_NAME[outcome.platform];
  if (reported) {
    return (
      <p role="status" className="mt-2 flex items-center gap-2 text-sm font-semibold text-neon-green-text">
        <CheckCircleIcon aria-hidden="true" className="size-5 shrink-0" />
        <span>
          Reported to our crew
          <span className="sr-only">
            {" "}
            about {set.setLabel} on {name}
          </span>
        </span>
      </p>
    );
  }
  return (
    <div className="mt-2">
      <NeonButton
        variant="secondary"
        outline
        size="2"
        className="max-sm:min-h-11"
        onClick={() => onReport(set.variantId, outcome.platform)}
      >
        Report to our crew
        <span className="sr-only">
          {" "}
          about {set.setLabel} on {name}
        </span>
      </NeonButton>
    </div>
  );
}
