import { useId, type MutableRefObject, type Ref } from "react";
import NeonButton from "@/components/modules/NeonButton";
import { LiveLine, RunGlyph, SleeveStrip, type RunLineKind } from "@/components/modules/RunLedger";
import { cardsLeftText } from "@/components/SetSelector/tidy/walk-order";
import { cardsText } from "./FetchLedger";
import type { SetUpJobView } from "./setUpApi";
import { TIDY_ALL_KEY } from "./useTidyAll";

/**
 * NEO-681 — step 9: the build, and everything that needs the admin, in one
 * ledger. One line per insert or parallel, at most one action at the line's
 * end:
 *
 *   Match Cards   opens the real Match Cards dialog for that row. Held (`aria-disabled`, still focusable,
 *                 its reason under the row and described by it) while a confirm is saving that row (it
 *                 holds the row's confirm lease).
 *   Tidy Up       opens the real Tidy Up walk for that row's cards.
 *   Try again     builds the row once more.
 *   Skip          sets a failed row aside (beside Try again): it is not built,
 *                 and counts as finished so the admin can close out.
 *
 * The headline holds the actions for the whole ledger: Retry all (two or more failed rows,
 * NEO-1115) and Tidy Up All.
 *
 * A parallel waits on its parent and starts on its own once the parent is
 * built and tidied. The same look as the Fetch ledger (modules/RunLedger).
 *
 * This file draws rows it is handed (`BuildLedger`) and derives them from the
 * queue (`deriveBuildRows`, pure). The real wizard feeds it `setUp.jobs`; the
 * demo feeds it its own clock-driven rows.
 */

/** The reason line under a parked row's held Match Cards button: its confirm lease is live (`SetUpJobView.confirming`). */
export const CONFIRMING_ROW_TEXT = "An agent is confirming this row.";
/** The same line when the lease is the admin's own browser's (`confirming: "browser"`): never "an agent". */
export const CONFIRMING_ROW_BROWSER_TEXT = "Match Cards is saving this row in another tab.";
/** The browser's hold as another admin sees it (`confirming: "browser"`, no `heldByYou`): "another tab" is only the run's admin's. */
export const CONFIRMING_ROW_BROWSER_OTHER_TEXT = "Match Cards is saving this row.";

/** The id of a row's reason line, which its action button is described by (`aria-describedby`). */
export const reasonId = (rowKey: string): string => `${rowKey}-reason`;

export type BuildRowState = "queued" | "building" | "done" | "held" | "matching" | "tidy" | "failed" | "skipped";

export interface BuildLedgerAction {
  /** The button's visible text. */
  label: string;
  /** Its accessible name: names the row it acts on. */
  ariaLabel: string;
  onPress: () => void;
  /**
   * The button is held (`aria-disabled`, not native `disabled`, so it keeps focus) and this says why, on
   * its own line under the row, which the button is described by (a parked row a confirm is saving:
   * Match Cards waits until the confirm lets go).
   */
  disabledReason?: string;
  /** Id of words elsewhere on the step that bear on this button (a pick still owed above the ledger). */
  describedBy?: string;
}

export interface BuildLedgerRow {
  key: string;
  name: string;
  /** A parallel sits under its insert. */
  indented: boolean;
  state: BuildRowState;
  /** What the row says after its name: "Waiting on Chrome", "Built 24 cards". */
  text: string;
  action?: BuildLedgerAction;
  /** NEO-681 (Jason, 2026-11-28): Skip, drawn after `action` on a failed row. Its button sits in `actionRefs` under `skipKey(row.key)`. */
  secondaryAction?: BuildLedgerAction;
}

/** The `actionRefs` key of the headline's Retry all button. */
export const RETRY_ALL_KEY = "retry-all";

/** The `actionRefs` key of a row's secondary (Skip) button. */
export const skipKey = (rowKey: string): string => `${rowKey}:skip`;

const KIND: Record<BuildRowState, RunLineKind> = {
  queued: "waiting",
  building: "building",
  done: "built",
  held: "unfinished",
  matching: "blocked",
  tidy: "blocked",
  failed: "failed",
  skipped: "skipped",
};

/** What a built leaf's cards say, read live (`LeafAttentionProbe`). */
export interface LeafAttention {
  /** Cards on the leaf. */
  total: number;
  /** Pink cards (production's `deriveCardAttention` level "fix"): the "N cards left" count. Blue checks are not counted. */
  attention: number;
  /** A card holds the leaf's parallels back (production's `blocksParallelBuild`). */
  blocking: boolean;
  /** NEO-1147: names on cards whose team lookup has not ended. Absent: none. */
  namesAwaitingLookup?: number;
}

/** What a built row adds while names wait for their lookup; nothing at none. */
const namesWaitingText = (count: number) =>
  count > 0 ? ` · ${count} ${count === 1 ? "name" : "names"} waiting on a team lookup` : "";

export interface DerivedBuildRow {
  job: SetUpJobView;
  state: BuildRowState;
  text: string;
  /** Cards still to tidy (state `tidy`). */
  tidyCount: number;
}

/**
 * The ledger's row for each job, from the queue and the built leaves' cards.
 *
 * A queued parallel is *held* while its source (live, `sourceLeafId`) is not
 * built or a card on it holds the build back; once neither is true the runner
 * starts it, and until then it reads Waiting. A built row with a pink
 * card is `tidy`, every other built row `done` (blue checks never make a row
 * tidy; Jason, 2026-11-26: "Only blockers, ie pink, should trigger the tidy up
 * button").
 */
export function deriveBuildRows(
  jobs: readonly SetUpJobView[],
  attention: ReadonlyMap<string, LeafAttention>,
): DerivedBuildRow[] {
  const byLeaf = new Map(jobs.map((job) => [job.leafId as string, job]));
  return jobs.map((job): DerivedBuildRow => {
    switch (job.status) {
      case "building":
        return { job, state: "building", text: "Building…", tidyCount: 0 };
      case "parked":
        return { job, state: "matching", text: "Needs matching", tidyCount: 0 };
      case "skipped":
        return { job, state: "skipped", text: "Skipped", tidyCount: 0 };
      case "failed": {
        const failure = job.failure ? `Didn't finish. ${job.failure}` : "Didn't finish";
        return {
          job,
          state: "failed",
          // NEO-1107: a build that wrote no card names the cards it couldn't place.
          text: job.check ? `${failure} · ${job.check}` : failure,
          tidyCount: 0,
        };
      }
      case "built": {
        const facts = attention.get(job.leafId);
        const waiting = namesWaitingText(facts?.namesAwaitingLookup ?? 0);
        // NEO-1107: the build's own "what to check" sentence, last (it is a full sentence). The row stays done.
        const check = job.check ? ` · ${job.check}` : "";
        if (facts && facts.attention > 0) {
          return {
            job,
            state: "tidy",
            text: `Built · ${cardsLeftText(facts.attention)}${waiting}${check}`,
            tidyCount: facts.attention,
          };
        }
        const built = facts ? `Built ${cardsText(facts.total)}` : "Built";
        return { job, state: "done", text: `${built}${waiting}${check}`, tidyCount: 0 };
      }
      case "queued": {
        const source = job.kind === "parallel" && job.sourceLeafId ? byLeaf.get(job.sourceLeafId) : undefined;
        if (source && (source.status !== "built" || attention.get(source.leafId)?.blocking)) {
          return { job, state: "held", text: `Waiting on ${source.name}`, tidyCount: 0 };
        }
        return { job, state: "queued", text: "Waiting", tidyCount: 0 };
      }
    }
  });
}

export interface BuildSummary {
  total: number;
  done: number;
  /** Rows that need the admin: matching, tidy or failed. */
  needYou: number;
  /** Rows the admin set aside (Skip): finished, but not built. */
  skipped: number;
  finished: boolean;
  heading: string;
}

/**
 * "Building 4 of 7 · 2 need you", or "Built 7 of 7" once every row is done.
 * A skipped row is finished (never "needs you"); it is named after the count:
 * "Built 6 of 7 · 1 skipped".
 */
export function summarizeBuild(rows: readonly Pick<BuildLedgerRow, "state">[]): BuildSummary {
  const total = rows.length;
  const done = rows.filter((row) => row.state === "done").length;
  const needYou = rows.filter((row) => row.state === "matching" || row.state === "tidy" || row.state === "failed").length;
  const skipped = rows.filter((row) => row.state === "skipped").length;
  const finished = total > 0 && done + skipped === total;
  const skippedText = skipped > 0 ? ` · ${skipped} skipped` : "";
  const heading = finished
    ? `Built ${done} of ${total}${skippedText}`
    : `Building ${done} of ${total}${needYou > 0 ? ` · ${needYou} need you` : ""}${skippedText}`;
  return { total, done, needYou, skipped, finished, heading };
}

export default function BuildLedger({
  rows,
  actionRefs,
  headingRef,
  tidyAll,
  retryAll,
}: {
  rows: readonly BuildLedgerRow[];
  /** Each row's action button by row key, so the page can focus the first one and hand focus back. */
  actionRefs?: MutableRefObject<Map<string, HTMLButtonElement | null>>;
  /** The headline, a durable place to give focus back to. */
  headingRef?: Ref<HTMLParagraphElement>;
  /**
   * NEO-681 (Jason, 2026-11-28): "Tidy Up All" at the right end of the headline.
   * Shown only while at least one row is waiting on Tidy Up. Its button sits in
   * `actionRefs` under `TIDY_ALL_KEY`.
   */
  tidyAll?: BuildLedgerAction;
  /**
   * NEO-1115: "Retry all", beside Tidy Up All. Shown only while two or more rows have failed; each
   * row keeps its own Try again and Skip. `busy` while its press is in flight. Its button sits in
   * `actionRefs` under `RETRY_ALL_KEY`. `failedText`: its press didn't go through, said under the
   * headline so a long ledger never puts it off screen.
   */
  retryAll?: BuildLedgerAction & { busy?: boolean; failedText?: string };
}) {
  const headingId = useId();
  const { total, done, needYou, skipped, finished, heading } = summarizeBuild(rows);
  const skippedText = skipped > 0 ? ` · ${skipped} skipped` : "";
  const offersTidyAll = tidyAll !== undefined && rows.some((row) => row.state === "tidy");
  const offersRetryAll = retryAll !== undefined && rows.filter((row) => row.state === "failed").length >= 2;

  const focusFirstAction = () => {
    // The first row that needs you and can be acted on now; a row whose button is held (a confirm is saving it) is
    // the fallback, so the shortcut still lands somewhere when every such row is held.
    const needsYou = rows.filter(
      (row) => row.action && (row.state === "matching" || row.state === "tidy" || row.state === "failed"),
    );
    const first = needsYou.find((row) => !row.action?.disabledReason) ?? needsYou[0];
    if (first) actionRefs?.current.get(first.key)?.focus();
  };

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-md border border-notice-info-rule bg-notice-info-bg p-3 text-sm text-notice-info-ink shadow-offset"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p id={headingId} ref={headingRef} tabIndex={-1} className="rounded-sm font-semibold tabular-nums focus-outline">
          {finished ? heading : `Building ${done} of ${total}`}
          {!finished && needYou > 0 && (
            <>
              {" · "}
              <button
                type="button"
                onClick={focusFirstAction}
                className="rounded font-semibold underline decoration-dotted underline-offset-2 hover:decoration-solid focus-outline"
              >
                {`${needYou} need you`}
              </button>
            </>
          )}
          {!finished && skippedText}
        </p>
        {(offersRetryAll || offersTidyAll) && (
          <div className="flex flex-wrap items-center gap-2">
            {offersRetryAll && (
              <NeonButton
                ref={(el: HTMLButtonElement | null) => {
                  actionRefs?.current.set(RETRY_ALL_KEY, el);
                }}
                variant="secondary"
                outline
                size="1"
                aria-label={retryAll.ariaLabel}
                aria-disabled={retryAll.disabledReason !== undefined || retryAll.busy ? true : undefined}
                aria-busy={retryAll.busy ? true : undefined}
                aria-describedby={
                  retryAll.disabledReason !== undefined ? reasonId(RETRY_ALL_KEY) : retryAll.describedBy
                }
                onClick={() => {
                  if (retryAll.disabledReason !== undefined || retryAll.busy) return;
                  retryAll.onPress();
                }}
              >
                {retryAll.label}
              </NeonButton>
            )}
            {offersTidyAll && (
              <NeonButton
                ref={(el: HTMLButtonElement | null) => {
                  actionRefs?.current.set(TIDY_ALL_KEY, el);
                }}
                variant="negative"
                outline
                size="1"
                aria-label={tidyAll.ariaLabel}
                onClick={tidyAll.onPress}
              >
                {tidyAll.label}
              </NeonButton>
            )}
          </div>
        )}
      </div>
      {offersRetryAll && retryAll.disabledReason !== undefined && (
        <p id={reasonId(RETRY_ALL_KEY)} className="mt-1 text-xs text-ink-2 sm:text-right">
          {retryAll.disabledReason}
        </p>
      )}
      {offersRetryAll && retryAll.failedText !== undefined && (
        <p role="alert" className="mt-1 text-sm text-neon-pink-text sm:text-right">
          {retryAll.failedText}
        </p>
      )}
      <SleeveStrip
        items={rows.map((row) => ({ key: row.key, kind: KIND[row.state], title: `${row.name}: ${row.text}` }))}
      />
      <ul aria-label="Build results" className="mt-3 space-y-0.5 text-xs">
        {rows.map((row) => (
          <li key={row.key} className="leading-5">
            <div className="flex flex-wrap items-start gap-x-1.5 gap-y-1 py-0.5">
              <RunGlyph kind={KIND[row.state]} />
              <span className={`min-w-0 flex-1 basis-40 break-words ${row.indented ? "pl-3" : ""}`}>
                <span className="font-semibold">{row.name}</span>
                {": "}
                {row.text}
              </span>
              {row.action && (
                <NeonButton
                  ref={(el: HTMLButtonElement | null) => {
                    actionRefs?.current.set(row.key, el);
                  }}
                  variant={row.state === "tidy" ? "negative" : "secondary"}
                  outline
                  size="1"
                  aria-label={row.action.ariaLabel}
                  aria-disabled={row.action.disabledReason !== undefined ? true : undefined}
                  aria-describedby={row.action.disabledReason !== undefined ? reasonId(row.key) : row.action.describedBy}
                  onClick={() => {
                    // Held: the button stays focusable and reachable, and does nothing.
                    if (row.action?.disabledReason !== undefined) return;
                    row.action?.onPress();
                  }}
                >
                  {row.action.label}
                </NeonButton>
              )}
              {row.secondaryAction && (
                <NeonButton
                  ref={(el: HTMLButtonElement | null) => {
                    actionRefs?.current.set(skipKey(row.key), el);
                  }}
                  variant="negative"
                  outline
                  size="1"
                  aria-label={row.secondaryAction.ariaLabel}
                  onClick={row.secondaryAction.onPress}
                >
                  {row.secondaryAction.label}
                </NeonButton>
              )}
            </div>
            {row.action?.disabledReason !== undefined && (
              <p id={reasonId(row.key)} className={`pb-0.5 text-ink-2 ${row.indented ? "pl-8" : "pl-5"}`}>
                {row.action.disabledReason}
              </p>
            )}
          </li>
        ))}
      </ul>
      <LiveLine text={heading} />
    </section>
  );
}
