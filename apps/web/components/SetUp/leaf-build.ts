/**
 * NEO-681 (D7) — one Set Up build job, run the way the Set Builder runs it.
 *
 * A checklist job is `CardChecklist`'s own checklist path, called without the
 * screen: the same functions, in the same order, with the same sentences.
 * Nothing here is a rule of the wizard's own; where a rule lives in
 * production it is IMPORTED, and where production keeps it inline in the
 * component (a sentence, a poll interval, the "do the sides agree" test) the
 * copy is named below and pinned to CardChecklist's source by
 * `leaf-build.parity.test.tsx`.
 *
 * ## The checklist path (`CardChecklist.handleSync`, the auto-keep branch)
 *
 *   1. the sport ancestor, the attached sides minus the paused ones, and the
 *      sources the client expects (`attachedSidesOf`, `sidesOfSites`);
 *   2. `fetchCardChecklist`;
 *   3. a failed fetch is the fetch's own message; `candidateCount === 0`
 *      commits empty, as production does;
 *   4. the wait for the streamed batch (`streamRowsArrived` /
 *      `streamTeamsLanded`), rows and teams;
 *   5. `matchCardsNeeded(live.cards, sources)`, or the sides disagreeing:
 *      the job PARKS on that batch and Match Cards opens from it (D8);
 *   6. else `candidatesToPairingCards` -> `resolveChecklistEntities` ->
 *      `commitCardChecklist` -> `discardCandidates`: built.
 *
 * ## What differs from the screen, on purpose
 *
 *   - There is no dialog to stream into, so a parked run waits for its whole
 *     batch first (step 4 runs before the park/commit decision, also when the
 *     sides disagree); Match Cards then opens on a settled batch.
 *   - The content diff (`diffChecklistAgainstExisting` / `needsSyncReview`)
 *     is not called (D7): a commit with no `applyFields` never overwrites.
 *     NEO-779: a leaf that already holds cards is read as the checklist
 *     (`fetchCardChecklist` with `fromNbCards`), each pair carries the NB
 *     card's id, and the commit attaches the marketplace ids to that card
 *     only (never adds a second copy, renames or renumbers it).
 *   - A pasted publisher checklist is the Checklist step's: the job passes
 *     none, so the sources are the marketplace sides plus whatever stored
 *     checklist the fetch itself reports.
 *
 * ## The resume tail
 *
 * Match Cards' Confirm on a parked job runs `commitConfirmedCards`, which is
 * `handlePairingConfirm` after the diff: `resolveChecklistEntities` ->
 * `commitCardChecklist` -> `discardCandidates`.
 *
 * Everything returns a `JobOutcome`, which is `setUp.report`'s `outcome`
 * (plus `aborted`, which the runner turns into a `held` report so an
 * abandoned job goes back to the queue instead of waiting out its lease).
 */

import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { userFacingMessage } from "@/lib/errors/user-facing-message";
import { mintWaitKey } from "@/lib/marketplace/wait-key";
import {
  streamRowsArrived,
  streamTeamsLanded,
  type StreamFence,
} from "@/lib/cards/streamed-batch";
import { attachedSidesOf } from "@/convex/marketplaceResolvability";
import { isKnownSite, sidesOfSites } from "@/convex/lib/marketplacePause";
import {
  BLOCKED_SOURCE_LOOKING_UP_TEAMS,
  BLOCKED_SOURCE_NOT_TIDY,
} from "@/convex/lib/parallelBuildRefusals";
import { candidatesToPairingCards } from "../SetSelector/pairing-cards";
import { matchCardsNeeded, sourcesWithCards, type FetchSource } from "../SetSelector/match-cards-needed";
import type { PairingCard, PairingResult } from "../SetSelector/CardPairingModal";
import { blockedText, failedText } from "../SetSelector/ParallelBuildPanel";
import { SOLO_STREAM_TIMEOUT_MESSAGE } from "../SetSelector/CardChecklist";

type LeafId = Id<"selectorOptions">;

/** `getReadyCandidates`' value: this user's staged batch for one leaf. */
export type CandidateBatch = FunctionReturnType<typeof api.checklistCandidates.getReadyCandidates>;
type AncestorChain = FunctionReturnType<typeof api.selectorOptions.getAncestorChain>;
type FetchResult = FunctionReturnType<typeof api.selectorOptions.fetchCardChecklist>;
type ResolveArgs = FunctionArgs<typeof api.selectorOptions.resolveChecklistEntities>;
type ResolveResult = FunctionReturnType<typeof api.selectorOptions.resolveChecklistEntities>;
type CommitArgs = FunctionArgs<typeof api.selectorOptions.commitCardChecklist>;
type BuildResult = FunctionReturnType<typeof api.parallelChecklistBuild.buildParallelChecklist>;

/** What `setUp.report` takes, plus `aborted` (the run was abandoned before it wrote anything). */
export type JobOutcome =
  | { kind: "built"; leftOff?: number }
  | { kind: "parked"; batchId: string; sources: FetchSource[] }
  | { kind: "held" }
  | { kind: "failed"; failure: string }
  | { kind: "aborted" };

// ---------------------------------------------------------------------------
// Production's sentences and numbers, kept where CardChecklist keeps them
// (pinned to its source in `leaf-build.parity.test.tsx`)
// ---------------------------------------------------------------------------

/** `CardChecklist.SOLO_STREAM_POLL_MS`. */
export const STREAM_POLL_MS = 50;
/** `CardChecklist.SOLO_STREAM_TIMEOUT_MS`. */
export const STREAM_TIMEOUT_MS = 30_000;
/** `handleSync`'s guard before the fetch. */
export const NO_SPORT_ON_SYNC =
  "Cannot sync — this row has no sport ancestor, so cards cannot be attributed to a sport.";
/** `handlePairingConfirm`'s guard. */
export const NO_SPORT_ON_SAVE =
  "Cannot save — this row has no sport ancestor, so cards cannot be attributed to a sport.";

/** `handleSync`'s catch, `handlePairingConfirm`'s catch. */
const errorLine = (error: unknown): string =>
  `Error: ${error instanceof Error ? error.message : "Unknown error"}`;

/** `runCommit`'s catch. */
const commitFailedLine = (error: unknown): string =>
  `Commit failed: ${userFacingMessage(error, error instanceof Error ? error.message : "Unknown error")}`;

/** `ParallelBuildPanel.errorMessage`, which is private to that file. */
const buildErrorMessage = (error: unknown): string =>
  userFacingMessage(error, error instanceof Error ? error.message : "Unknown error");

// ---------------------------------------------------------------------------
// The calls a job makes, behind one seam (the hook binds them to Convex)
// ---------------------------------------------------------------------------

/** The candidate subscription, readable from inside an async closure (`liveCandidatesRef`). */
export interface CandidateWatch {
  latest(): CandidateBatch | null | undefined;
  dispose(): void;
}

export interface LeafBuildDeps {
  /** `getAncestorChain` for the leaf: the sport row and the attached sides come off it. */
  ancestorChain(leafId: LeafId): Promise<AncestorChain>;
  /** The paused sites, read the moment the job starts (production reads them at the Sync press). */
  pausedSites(): Promise<ReadonlySet<string>>;
  fetchChecklist(args: { selectorOptionId: LeafId; waitKey: string }): Promise<FetchResult>;
  watchCandidates(leafId: LeafId): CandidateWatch;
  resolveEntities(args: ResolveArgs): Promise<ResolveResult>;
  commit(args: CommitArgs): Promise<unknown>;
  discard(leafId: LeafId): Promise<unknown>;
}

export interface ParallelBuildDeps {
  buildParallel(args: {
    parallelId: LeafId;
    waitKey: string;
    /** NEO-779: a linking run adds to a parallel that holds cards, never rebuilds it. */
    linkExisting?: true;
  }): Promise<BuildResult>;
}

/** The deps over a live Convex client: the same references CardChecklist's hooks use. */
export function convexLeafBuildDeps(convex: ConvexReactClient): LeafBuildDeps & ParallelBuildDeps {
  return {
    ancestorChain: (leafId) => convex.query(api.selectorOptions.getAncestorChain, { id: leafId }),
    pausedSites: async () =>
      new Set<string>(await convex.query(api.marketplacePause.getPausedPlatforms, {})),
    // NEO-779 (D6): the wizard's fetch always reads the leaf's own cards as the
    // checklist when it has any (an empty leaf reads its stored checklist, as
    // before); the Set Builder's screen never sends the flag.
    fetchChecklist: (args) =>
      convex.action(api.selectorOptions.fetchCardChecklist, { ...args, fromNbCards: true }),
    watchCandidates: (leafId) => {
      const watch = convex.watchQuery(api.checklistCandidates.getReadyCandidates, {
        selectorOptionId: leafId,
      });
      const stop = watch.onUpdate(() => undefined);
      return {
        latest: () => {
          try {
            return watch.localQueryResult();
          } catch {
            return undefined;
          }
        },
        dispose: stop,
      };
    },
    resolveEntities: (args) => convex.action(api.selectorOptions.resolveChecklistEntities, args),
    commit: (args) => convex.action(api.selectorOptions.commitCardChecklist, args),
    discard: (leafId) =>
      convex.mutation(api.checklistCandidates.discardCandidates, { selectorOptionId: leafId }),
    buildParallel: (args) => convex.action(api.parallelChecklistBuild.buildParallelChecklist, args),
  };
}

// ---------------------------------------------------------------------------
// awaitStreamedBatch (CardChecklist, ported with the same loop)
// ---------------------------------------------------------------------------

export interface StreamWaitOptions {
  pollMs?: number;
  timeoutMs?: number;
}

/**
 * `CardChecklist.awaitStreamedBatch`: block until this run's batch has reached
 * the client in full (rows, then teams), or give up. Rows that never arrive
 * answer `undefined` (nothing is committed); rows in but teams late answer
 * `teamsLate: true`.
 */
export async function awaitStreamedBatch(
  watch: CandidateWatch,
  fence: StreamFence,
  previousBatchId: string | undefined,
  abandoned: () => boolean,
  options: StreamWaitOptions = {},
): Promise<{ live: NonNullable<CandidateBatch>; teamsLate: boolean } | undefined> {
  const pollMs = options.pollMs ?? STREAM_POLL_MS;
  const deadline = Date.now() + (options.timeoutMs ?? STREAM_TIMEOUT_MS);
  while (!abandoned()) {
    const live = watch.latest();
    const whole = live !== undefined && live !== null && streamRowsArrived(live, fence, previousBatchId);
    if (whole && streamTeamsLanded(live, fence)) {
      return { live, teamsLate: false };
    }
    if (Date.now() > deadline) {
      return whole ? { live, teamsLate: true } : undefined;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// The commit tail (handlePairingConfirm after the diff, resolveAndCommit, runCommit)
// ---------------------------------------------------------------------------

/**
 * `resolveAndCommit` and `runCommit` over the confirmed cards, with no review
 * decisions (`NO_SYNC_DECISIONS`): the gate, the commit, then the staged
 * candidates dropped. `discardCandidates` is awaited after the commit, as
 * production does, and a failed discard never fails the save.
 */
async function resolveAndCommit(
  deps: LeafBuildDeps,
  leafId: LeafId,
  sportId: Id<"selectorOptions">,
  cards: PairingCard[],
): Promise<JobOutcome> {
  let batchId: string | undefined;
  let gateLinks: ResolveResult["gateLinks"];
  let unknownTeams: ResolveResult["unknownTeams"];
  try {
    ({ batchId, gateLinks, unknownTeams } = await deps.resolveEntities({
      selectorOptionId: leafId,
      sportId,
      cards,
    }));
  } catch (error) {
    // `handlePairingConfirm`'s catch: say it, and bin the staged candidates.
    await deps.discard(leafId).catch(() => undefined);
    return { kind: "failed", failure: errorLine(error) };
  }
  try {
    await deps.commit({
      selectorOptionId: leafId,
      sportId,
      cards,
      batchId,
      ...(gateLinks && gateLinks.length > 0 ? { gateLinks } : {}),
      ...(unknownTeams.length > 0 ? { gateTeamNames: unknownTeams } : {}),
    });
  } catch (error) {
    return { kind: "failed", failure: commitFailedLine(error) };
  }
  try {
    await deps.discard(leafId);
  } catch (error) {
    // The cards ARE saved; the next fetch's clear-stale step sweeps the rows.
    console.warn("Failed to discard checklist candidates:", error);
  }
  return { kind: "built" };
}

/**
 * The resume tail: Match Cards' Confirm on a parked job. `PairingResult` is
 * what the dialog hands back, committable cards only.
 */
export async function commitConfirmedCards(
  deps: LeafBuildDeps,
  leafId: LeafId,
  result: PairingResult,
): Promise<JobOutcome> {
  try {
    const sportId = (await deps.ancestorChain(leafId))?.find((c) => c.level === "sport")?._id;
    if (!sportId) return { kind: "failed", failure: NO_SPORT_ON_SAVE };
    return await resolveAndCommit(deps, leafId, sportId, result.cards);
  } catch (error) {
    await deps.discard(leafId).catch(() => undefined);
    return { kind: "failed", failure: errorLine(error) };
  }
}

// ---------------------------------------------------------------------------
// The checklist job
// ---------------------------------------------------------------------------

export interface ChecklistJobOptions extends StreamWaitOptions {
  /** True once the run is abandoned (the page unmounted): nothing more is written. */
  abandoned?: () => boolean;
}

/** `CardChecklist.handleSync`, auto-keep branch, for one leaf. */
export async function buildChecklistLeaf(
  deps: LeafBuildDeps,
  leafId: LeafId,
  options: ChecklistJobOptions = {},
): Promise<JobOutcome> {
  const abandoned = options.abandoned ?? (() => false);
  let watch: CandidateWatch | undefined;
  try {
    const ancestorChain = await deps.ancestorChain(leafId);
    const sportId = ancestorChain?.find((c) => c.level === "sport")?._id;
    if (!sportId) return { kind: "failed", failure: NO_SPORT_ON_SYNC };

    const pausedNow = sidesOfSites(new Set([...(await deps.pausedSites())].filter(isKnownSite)));
    const expectedSides = attachedSidesOf(ancestorChain ?? []).filter((side) => !pausedNow.has(side));
    const expectedSources: FetchSource[] = [...expectedSides];
    const expectSolo = expectedSources.length <= 1;

    watch = deps.watchCandidates(leafId);
    const previousBatchId = watch.latest()?.batchId;

    const result = await deps.fetchChecklist({ selectorOptionId: leafId, waitKey: mintWaitKey() });
    if (abandoned()) return { kind: "aborted" };
    if (!result.success) {
      await deps.discard(leafId);
      return { kind: "failed", failure: result.message };
    }
    let serverSources: FetchSource[] = result.sources;
    if (result.candidateCount === 0) {
      return await resolveAndCommit(deps, leafId, sportId, []);
    }
    const fence: StreamFence = {
      count: result.candidateCount,
      batchId: result.candidateBatchId,
      readyAfterTeams: result.readyAfterTeams,
    };
    const serverPaused = new Set(result.pausedSides ?? []);
    const serverSides = result.attachedSides.filter((side) => !serverPaused.has(side));
    const agreed =
      expectedSides.length === serverSides.length &&
      expectedSides.every((side, i) => side === serverSides[i]);
    const sameSources =
      expectedSources.length === serverSources.length &&
      expectedSources.every((s) => serverSources.includes(s));
    const mayKeep = agreed && serverSources.length >= 1 && (expectSolo || sameSources);

    const streamed = await awaitStreamedBatch(watch, fence, previousBatchId, abandoned, options);
    if (abandoned()) return { kind: "aborted" };
    if (!streamed) {
      await deps.discard(leafId);
      return { kind: "failed", failure: SOLO_STREAM_TIMEOUT_MESSAGE };
    }
    const { live } = streamed;
    // NEO-779 (Jason: "We shouldn't need to run match when there is only one
    // input, all should be auto accepted as a 'keep'"): `sources` is what was
    // asked, so a side that answered with no cards is still in it. When only
    // one source put cards in the batch, the one-source rule below is the
    // question. A parked job still carries the sources as asked.
    const askedSources = serverSources;
    if (mayKeep) serverSources = sourcesWithCards(live.cards, serverSources);
    if (!mayKeep || matchCardsNeeded(live.cards, serverSources)) {
      return {
        kind: "parked",
        batchId: fence.batchId ?? live.batchId ?? "",
        sources: askedSources,
      };
    }
    // NEO-779: a row of the set's own cards that no marketplace card paired
    // with has nothing to write: it exists already, and is never kept as a
    // new card.
    const cards = candidatesToPairingCards(live.cards).filter(
      (card) => !(card.nbCardId && !card.platformData.bsc && !card.platformData.sportlots),
    );
    return await resolveAndCommit(deps, leafId, sportId, cards);
  } catch (error) {
    if (abandoned()) return { kind: "aborted" };
    return { kind: "failed", failure: errorLine(error) };
  } finally {
    watch?.dispose();
  }
}

// ---------------------------------------------------------------------------
// The parallel job
// ---------------------------------------------------------------------------

/**
 * The two refusals that mean "not yet" rather than "no": the source still has a
 * pink card, or is still looking up teams. The sentences are the build's own,
 * read from the one pure module both sides import.
 */
export const HELD_REFUSALS: readonly string[] = [
  BLOCKED_SOURCE_NOT_TIDY,
  BLOCKED_SOURCE_LOOKING_UP_TEAMS,
];

/**
 * `ParallelBuildPanel`'s call, once: `buildParallelChecklist({ parallelId, waitKey })`.
 * A refusal for a pink or still-looking-up source is `held` (back to queued);
 * any other refusal is `failed` with production's own `blockedText`, a throw
 * with `failedText` (the sentences the ledger line and the notice carry).
 *
 * NEO-752: a parallel holding collected cards is no longer refused. The build
 * only adds the marketplace's new cards (`mode: "addNew"`) and answers
 * `status: "built"`, so it is `built` here like any other; the ledger reads
 * the same whether it added 2 cards or none.
 */
export async function buildParallelLeaf(
  deps: ParallelBuildDeps,
  leafId: LeafId,
  /** NEO-779: the run links an existing set's cards (`setUpRuns.linking`). */
  options: { linking?: boolean } = {},
): Promise<JobOutcome> {
  try {
    const result = options.linking
      ? await deps.buildParallel({ parallelId: leafId, waitKey: mintWaitKey(), linkExisting: true })
      : await deps.buildParallel({ parallelId: leafId, waitKey: mintWaitKey() });
    // NEO-917: a build that left source cards off says how many, so the ledger
    // line does not read "built" for a short parallel.
    if (result.status !== "blocked") {
      return result.notCopied > 0 ? { kind: "built", leftOff: result.notCopied } : { kind: "built" };
    }
    if (result.blockedReason !== undefined && HELD_REFUSALS.includes(result.blockedReason)) {
      return { kind: "held" };
    }
    return { kind: "failed", failure: blockedText(result.blockedReason, result.deletedCount) };
  } catch (error) {
    return { kind: "failed", failure: failedText(buildErrorMessage(error)) };
  }
}
