import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { ChevronRightIcon, ExclamationTriangleIcon } from "@heroicons/react/24/outline";
import { LiveLine, RunGlyph } from "@/components/modules/RunLedger";
import { WaitingOnMarketplace } from "@/components/modules/WaitingOnMarketplace";
import { isReportableSyncReason } from "@/lib/collection/sync-report";
import { FOCUS } from "../../../prototypes/p1/ui";
import HeldBlock from "./HeldBlock";
import type { CardId, ListingPlatform, PlatformSyncStatus, SetProblems, SyncProblem, SyncStatus, VariantId } from "../../data/types";
import {
  cardName,
  LINK,
  TONES,
  foldedLines,
  notConnectedLine,
  reauthLinkWords,
  stepKind,
  stepWaitingSince,
  type LedgerLine,
} from "./SyncStatusView";
import {
  EBAY_PATH,
  EBAY_SETTINGS_LINK,
  EBAY_SETUP_LINE,
  PLATFORM_NAME,
  PLATFORM_PROFILE_PATH,
  awaitingSellerLine,
  errorsLoadFailedLine,
  errorsLoadingLine,
  errorsLoadedLine,
  cardErrorWhere,
  errorsListName,
  fixIsInEbaySettings,
  pausedLine,
  problemCardName,
  problemSentence,
  reauthLine,
  runStepsName,
  sellerAccountStalledLine,
  sellerConflictLine,
  showAllErrorsWhere,
  stepName,
  STEP_STATE_WORD,
  whenSynced,
} from "./copy";
import {
  groupBySet,
  hasError,
  listedTotalOf,
  queueIsCut,
  queuedCardCount,
  queueLines,
  queueOf,
  type ActiveSync,
  type PlatformOutcome,
  type QueuedSet,
  type SetGroup,
} from "./syncBySet";

/**
 * NEO-759 — Inventory → Sync status. Presentational: everything comes in as
 * props, nothing reads Convex. The real tab (`./SyncStatusTab`) hands it
 * `useSyncStatus()`, the card panel and the crew's report; the logged-out demo
 * (`./SyncStatusDemo`) hands it fake data and a report that sends nothing.
 *
 * What a seller wants from it, in order: what is listed, what listed most
 * recently, and anything that went wrong. So, top to bottom:
 *
 * 1. Syncing now, then the queue (Jason: "active and queued syncs at the
 *    top"). Only a sync going now shows its steps; once it is done the steps
 *    are gone, because they only matter while it runs.
 * 2. Listed now: how many cards are listed on each platform, and, in that
 *    platform's tile, what stops it listing while that is so (a sign-in that
 *    ran out, a break, a setup to finish) in pink, or, when it isn't
 *    connected, that it isn't, in plain ink.
 * 3. Recent syncs, by set (Jason: "by set not by platform"): the set is the
 *    heading, then each platform with the count it listed, or its errors.
 *
 * An error is a card only the crew can fix (`isReportableSyncReason`: the
 * marketplace turned it down, a league it lacks, a title over the limit...)
 * or a sync that failed. Errors are pink, say "error" in words, and carry the
 * report (`renderReport`) so the seller can escalate.
 *
 * A set whose last sync held cards back (a price, a photo, a condition it is
 * still missing, a listing that may already be up) is no clean success
 * (Jason, 2026-12-10: "Right now the sync status page shows green checkmarks
 * but the sync wasn't successful."): its mark is the warning triangle in the
 * dashboard's yellow, its line says how many are held back, and each held card
 * is the dashboard's own tile (`./HeldBlock`). A hold that only informs (a
 * graded copy) is left out, as on the dashboard. A set that held nothing back
 * keeps its green check.
 *
 * Headings: h2 for each part, h3 for each set. The page above owns the h1.
 */

export interface SyncStatusScreenProps {
  status: SyncStatus;
  /** A card link: opens the card's panel over this screen. */
  onOpenCard: (cardId: CardId) => void;
  /**
   * "Report to our crew" on a set's errors on one platform, drawn under them:
   * the real tab's is the dashboard's own, the demo's sends nothing.
   */
  renderReport: (set: { variantId: VariantId; setLabel: string }, platform: ListingPlatform) => ReactNode;
  /**
   * A set's whole held-back list on one platform, read once on demand, for
   * "Show all N errors". Left out where there is none (the demo), and the
   * toggle with it.
   */
  loadProblems?: (variantId: VariantId, platform: ListingPlatform) => Promise<SetProblems>;
  /** Platforms connected but not set up yet (eBay's shipping, payment, returns, ships-from). */
  unfinishedSetup?: ReadonlyArray<ListingPlatform>;
}

const H2 = "text-lg font-semibold text-ink";
const SHEET = "rounded-lg border border-rule-strong bg-raised shadow-offset";

export default function SyncStatusScreen({
  status,
  onOpenCard,
  renderReport,
  loadProblems,
  unfinishedSetup = [],
}: SyncStatusScreenProps) {
  const { active, sets } = groupBySet(status);
  const queuedSets = queueOf(status);
  if (status.platforms.length === 0) {
    // The arrival target when there is no "Listed now" to land on (`SyncStatusTab`): focus lands from script only.
    return (
      <p
        id="sync-empty"
        tabIndex={-1}
        className="rounded-md border border-dashed border-rule-strong px-3 py-2 text-sm text-ink-3 focus-outline"
      >
        Nothing has synced yet. Press Sync on a checklist and it shows up here.
      </p>
    );
  }
  return (
    <div className="space-y-8">
      {active.length > 0 && (
        <section aria-labelledby="sync-now" className="space-y-3">
          <h2 id="sync-now" className={H2}>
            Syncing now
          </h2>
          <ul role="list" className="space-y-3">
            {active.map((a) => (
              <li key={`${a.platform}-${a.variantId ?? a.setLabel}`}>
                <RunningSync sync={a} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {queuedCardCount(queuedSets) > 0 && <Queue queuedSets={queuedSets} cut={queueIsCut(status)} />}

      <section aria-labelledby="listed-now" className="space-y-3">
        <h2 id="listed-now" className={H2}>
          Listed now
        </h2>
        <ul role="list" className={`grid grid-cols-1 divide-y divide-rule-strong sm:grid-cols-3 sm:divide-x sm:divide-y-0 ${SHEET}`}>
          {status.platforms.map((p) => (
            <ListedTile key={p.platform} p={p} unfinished={unfinishedSetup.includes(p.platform)} />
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
          <ol role="list" className={`divide-y divide-rule-strong ${SHEET}`}>
            {sets.map((set) => (
              <li key={set.variantId}>
                <SetSection set={set} onOpenCard={onOpenCard} renderReport={renderReport} loadProblems={loadProblems} />
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

/** A blocker's sentence, and the way to fix it when there is one (the same links the collector's old Sync status carries). */
interface Blocker {
  line: string;
  link?: { to: string; words: string };
}

/**
 * What stops a platform listing, in NB's own sentences (the collector's old
 * Sync status says the same ones, `SyncStatusView`'s `StateNote` and
 * `RunningNow`), only while it is so. A platform that isn't connected has
 * just that to say, in plain ink. Each line that has somewhere to go carries
 * `StateNote`'s own link.
 */
function blockersOf(p: PlatformSyncStatus, unfinished: boolean): { pink: Blocker[]; plain: Blocker | null } {
  const name = PLATFORM_NAME[p.platform];
  const profile = PLATFORM_PROFILE_PATH[p.platform];
  if (!p.connected) {
    return {
      pink: [],
      plain: { line: notConnectedLine(p.platform, name), link: { to: profile, words: `Connect ${name} in Profile → Credentials` } },
    };
  }
  const pink: Blocker[] = [];
  if (p.sellerConflict) pink.push({ line: sellerConflictLine(name) });
  else if (p.paused) pink.push({ line: pausedLine(name) });
  else if (p.needsReauth) pink.push({ line: reauthLine(p.platform), link: { to: profile, words: reauthLinkWords(p.platform, name) } });
  else if (unfinished) pink.push({ line: EBAY_SETUP_LINE, link: { to: profile, words: `Finish your ${name} setup` } });
  // No sync can start until the marketplace names the seller account.
  if (!p.running) {
    if (p.awaitingSellerSince !== undefined) pink.push({ line: awaitingSellerLine(p.platform) });
    else if (p.sellerAccountStalled) pink.push({ line: sellerAccountStalledLine(p.platform, p.sellerAccountStalled) });
  }
  return { pink, plain: null };
}

/** A blocker's sentence, then its link (a space between, as `StateNote` has it). */
function BlockerText({ blocker }: { blocker: Blocker }) {
  return (
    <>
      {blocker.line}
      {blocker.link && (
        <>
          {" "}
          <Link to={blocker.link.to} className={LINK}>
            {blocker.link.words}
          </Link>
        </>
      )}
    </>
  );
}

/** One platform's tile: how many cards are listed there, and what stops it listing while something does. */
function ListedTile({ p, unfinished }: { p: PlatformSyncStatus; unfinished: boolean }) {
  const { pink, plain } = blockersOf(p, unfinished);
  const name = PLATFORM_NAME[p.platform];
  // The old Sync status's live count under the seller-wait sentence
  // (`SyncStatusView`'s `RunningNow`): with no run, it counts the wait for the
  // seller account. A running sync draws its own line (`RunningSync`).
  const sellerWait = p.connected && !p.running ? p.awaitingSellerSince : undefined;
  return (
    <li className="px-4 py-3">
      <div className="flex items-baseline justify-between gap-3 sm:flex-col sm:items-start sm:gap-0.5">
        <span className="text-sm font-medium text-ink-2">{name}</span>
        <span className="text-ink">
          <span className="text-3xl font-bold tabular-nums">{listedTotalOf(p).toLocaleString()}</span>{" "}
          <span className="text-sm text-ink-2">listed</span>
        </span>
      </div>
      {plain !== null && (
        <p className="mt-2 text-sm text-ink-2">
          <BlockerText blocker={plain} />
        </p>
      )}
      {pink.length > 0 && (
        <ul role="list" className="mt-2 space-y-1.5 text-sm font-medium text-notice-danger-ink">
          {pink.map((blocker) => (
            <ErrorItem key={blocker.line}>
              <BlockerText blocker={blocker} />
            </ErrorItem>
          ))}
        </ul>
      )}
      {sellerWait !== undefined && <WaitingOnMarketplace waitingSince={sellerWait} marketplace={name} className="mt-1.5" />}
    </li>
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

function Queue({ queuedSets, cut }: { queuedSets: ReadonlyArray<QueuedSet>; cut: boolean }) {
  const lines = queueLines(queuedSets);
  // The server's window was cut: more wait than it counted, so the count is "at least".
  const total = `${queuedCardCount(queuedSets).toLocaleString()}${cut ? "+" : ""}`;
  return (
    <section aria-labelledby="queued" className="space-y-3">
      <h2 id="queued" className={H2}>
        Queued for the next sync ({total})
      </h2>
      <ul role="list" className={`divide-y divide-rule-strong text-sm ${SHEET}`}>
        {lines.map((line) =>
          line.kind === "card" ? (
            <li key={`${line.platform}-${line.card.cardId}-${line.card.changedAt}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="font-semibold tabular-nums text-ink">
                  {cardName(line.card)}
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
  renderReport,
  loadProblems,
}: {
  set: SetGroup;
  onOpenCard: SyncStatusScreenProps["onOpenCard"];
  renderReport: SyncStatusScreenProps["renderReport"];
  loadProblems: SyncStatusScreenProps["loadProblems"];
}) {
  const headingId = useId();
  return (
    // An article named by its heading, not a section: that is where the card panel's focus goes back to when the
    // card it was opened from is no longer on the page (`focusHomes`), and an article is no landmark, so a long list of sets is no list of regions.
    <article aria-labelledby={headingId} className="px-4 py-3.5">
      <h3 id={headingId} tabIndex={-1} className="rounded-sm text-base font-semibold text-ink focus-outline">
        {set.setLabel}
      </h3>
      <ul role="list" className="mt-2 space-y-2.5">
        {set.outcomes.map((outcome) => (
          <li key={outcome.platform}>
            <PlatformLine set={set} outcome={outcome} onOpenCard={onOpenCard} renderReport={renderReport} loadProblems={loadProblems} />
          </li>
        ))}
      </ul>
    </article>
  );
}

/** A card held back wears the dashboard's yellow, on the error's triangle. */
const HELD_TONES = { ...TONES, failed: "text-notice-warn-ink" };
const TEXT_TONE = { ink: undefined, pink: "font-medium text-notice-danger-ink", warn: "font-medium text-notice-warn-ink" } as const;

function PlatformLine({
  set,
  outcome,
  onOpenCard,
  renderReport,
  loadProblems,
}: {
  set: SetGroup;
  outcome: PlatformOutcome;
  onOpenCard: SyncStatusScreenProps["onOpenCard"];
  renderReport: SyncStatusScreenProps["renderReport"];
  loadProblems: SyncStatusScreenProps["loadProblems"];
}) {
  const name = PLATFORM_NAME[outcome.platform];
  const failed = hasError(outcome);
  const heldBack = outcome.heldTotal > 0;
  // What the line says, a part at a time: the count listed is ink, an error is pink, a card held back is yellow.
  const parts: Array<{ text: string; tone: "ink" | "pink" | "warn" }> = [];
  if (outcome.listed !== null) parts.push({ text: `${outcome.listed.toLocaleString()} listed`, tone: "ink" });
  if (outcome.syncError !== undefined && outcome.listed === null) parts.push({ text: "Sync failed", tone: "pink" });
  if (outcome.cardErrorsTotal > 0) {
    parts.push({ text: `${outcome.cardErrorsTotal} ${outcome.cardErrorsTotal === 1 ? "error" : "errors"}`, tone: "pink" });
  }
  if (heldBack) parts.push({ text: `${outcome.heldTotal.toLocaleString()} held back`, tone: "warn" });
  return (
    <div>
      {/* A phone: the platform and the time share a line and the outcome sits under the platform. From sm up: platform, outcome, time. */}
      <p className="grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-0.5 text-sm sm:grid-cols-[9rem_1fr_auto]">
        <span className="font-medium text-ink">{name}</span>
        <span className="flex min-w-0 items-start gap-1.5 text-ink max-sm:col-span-2 max-sm:row-start-2">
          {/* The triangle is the error's own shape; yellow is the dashboard's colour for a card held back. */}
          <RunGlyph kind={failed || heldBack ? "failed" : "built"} tones={failed || !heldBack ? TONES : HELD_TONES} />
          <span>
            {!failed && !heldBack && <span className="sr-only">Synced, </span>}
            {parts.map((part, i) => (
              <span key={part.text} className={TEXT_TONE[part.tone]}>
                {i > 0 ? ", " : ""}
                {part.text}
              </span>
            ))}
          </span>
        </span>
        {outcome.at !== undefined && (
          <span className="shrink-0 tabular-nums text-ink-3 max-sm:col-start-2 max-sm:row-start-1 sm:col-start-3">{whenSynced(outcome.at)}</span>
        )}
      </p>
      {(failed || heldBack) && (
        <div className="mt-2 sm:ml-[9.75rem]">
          {failed && <ErrorBlock set={set} outcome={outcome} onOpenCard={onOpenCard} loadProblems={loadProblems} />}
          {failed && renderReport({ variantId: set.variantId, setLabel: set.setLabel }, outcome.platform)}
          {heldBack && (
            <HeldBlock
              variantId={set.variantId}
              setLabel={set.setLabel}
              platform={outcome.platform}
              held={outcome.held}
              total={outcome.heldTotal}
              loadProblems={loadProblems}
            />
          )}
        </div>
      )}
    </div>
  );
}

type Loaded = { state: "idle" } | { state: "loading" } | { state: "error" } | { state: "done"; errors: SyncProblem[] };

/**
 * The errors, in pink: the sync's own failure first, then each card. The
 * server names a few cards; "Show all N errors" reads the rest once, on
 * demand (the set's whole held-back list, cut to the errors in it).
 */
function ErrorBlock({
  set,
  outcome,
  onOpenCard,
  loadProblems,
}: {
  set: SetGroup;
  outcome: PlatformOutcome;
  onOpenCard: SyncStatusScreenProps["onOpenCard"];
  loadProblems: SyncStatusScreenProps["loadProblems"];
}) {
  const platform = outcome.platform;
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded>({ state: "idle" });
  const total = outcome.cardErrorsTotal;
  const hasMore = loadProblems !== undefined && total > outcome.cardErrors.length;
  const shown = open && loaded.state === "done" ? loaded.errors : outcome.cardErrors;

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (loadProblems === undefined || loaded.state === "done" || loaded.state === "loading") return;
    setLoaded({ state: "loading" });
    loadProblems(set.variantId, platform).then(
      (list) => setLoaded({ state: "done", errors: list.problems.filter((p) => isReportableSyncReason(p.reason)) }),
      () => setLoaded({ state: "error" }),
    );
  };

  const live = !open
    ? ""
    : loaded.state === "loading"
      ? errorsLoadingLine(set.setLabel, platform)
      : loaded.state === "done"
        ? errorsLoadedLine(loaded.errors.length, set.setLabel, platform)
        : loaded.state === "error"
          ? errorsLoadFailedLine(set.setLabel, platform)
          : "";

  // Two errors can match on card and reason (a card that is no card of ours, named twice): the second gets its count.
  const seen = new Map<string, number>();
  const keyed = shown.map((problem) => {
    const base = `${problem.cardId ?? `${problem.cardNo ?? ""}|${problem.cardLabel ?? "unmatched"}`}-${problem.reason}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { problem, key: n === 1 ? base : `${base}-${n}` };
  });
  const loading = open && loaded.state === "loading";

  return (
    <div className="space-y-1.5">
      <ul
        id={listId}
        role="list"
        aria-label={errorsListName(set.setLabel, platform)}
        aria-busy={loading || undefined}
        className="space-y-2 rounded-md border border-notice-danger-rule bg-notice-danger-bg px-3 py-2 text-sm text-notice-danger-ink"
      >
        {outcome.syncError !== undefined && (
          <ErrorItem>
            <span>{outcome.syncError}</span>
          </ErrorItem>
        )}
        {keyed.map(({ problem, key }) => (
          <ErrorItem key={key}>
            <CardError problem={problem} platform={platform} setLabel={set.setLabel} onOpenCard={onOpenCard} />
          </ErrorItem>
        ))}
      </ul>
      {shown.some(fixIsInEbaySettings) && (
        // NEO-762 (Jason: "include direct links to where the user can fix it"): a refused card's fix is in eBay's settings, not on the card. One link per set and platform, beside its errors, never inside a card button.
        <p>
          <Link to={EBAY_PATH} className={`${LINK} inline-flex min-h-11 items-center text-sm sm:min-h-0`}>
            {EBAY_SETTINGS_LINK}
            <span className="sr-only"> for {set.setLabel}</span>
          </Link>
        </p>
      )}
      {hasMore && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={toggle}
          className={`inline-flex min-h-6 items-center gap-1 rounded text-sm font-medium text-neon-blue-text hover:underline max-sm:min-h-11 ${FOCUS}`}
        >
          <ChevronRightIcon aria-hidden="true" className={`h-4 w-4 transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
          {/* The words are the name's start (WCAG 2.5.3); what follows them, unseen, says which list. */}
          <span>
            {open ? "Show fewer" : `Show all ${total} errors`}
            <span className="sr-only">{showAllErrorsWhere(open, set.setLabel, platform)}</span>
          </span>
        </button>
      )}
      {open && loaded.state === "error" && <p className="text-sm text-neon-pink-text">Couldn&apos;t pull the full list. Close it and try again.</p>}
      {hasMore && <LiveLine text={live} />}
    </div>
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
 * NB's own sentence for what went wrong. The button's name says which set and
 * marketplace after the card's name (unseen), and the sentence is its
 * description, so a list of buttons read alone still says what and where.
 */
function CardError({
  problem,
  platform,
  setLabel,
  onOpenCard,
}: {
  problem: SyncProblem;
  platform: ListingPlatform;
  setLabel: string;
  onOpenCard: SyncStatusScreenProps["onOpenCard"];
}) {
  const reasonId = useId();
  const label = problemCardName(problem, platform);
  // On this screen the report is right below, so the sentence says "Report it" (the dashboard's wording).
  // A refusal's own text follows it as "Reason: ..." (`problemSentence` joins it, the same everywhere).
  const sentence = problemSentence(problem, false, platform, "dashboard");
  const { cardId } = problem;
  return (
    <>
      {cardId ? (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-describedby={reasonId}
          onClick={() => onOpenCard(cardId)}
          className={`min-h-6 rounded-sm font-semibold leading-6 text-ink underline decoration-neon-blue-text underline-offset-2 hover:text-neon-blue-text max-sm:-my-2.5 max-sm:py-2.5 ${FOCUS}`}
        >
          {label}
          <span className="sr-only">{cardErrorWhere(setLabel, platform)}</span>
        </button>
      ) : (
        <span className="font-semibold text-ink">{label}</span>
      )}{" "}
      <span id={reasonId}>{sentence}</span>
    </>
  );
}
