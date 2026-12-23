/**
 * NEO-940 — `LeafBuildDeps` / `ParallelBuildDeps` over the executor's loopback client.
 *
 * The web binds the same seam to a live Convex client (`convexLeafBuildDeps`, `components/SetUp/leaf-build.ts`):
 * the same eight references, with the same arguments. The one difference is the candidate watch: the browser
 * subscribes to `getReadyCandidates`; a worker has no subscription, so it POLLS the same query (`CANDIDATE_POLL_MS`)
 * and `latest()` answers the last value seen. `awaitStreamedBatch` reads `latest()` every 50 ms against a
 * 30-second budget either way, so a poll only changes how soon a value shows up.
 */

import type { ExecutorClient } from "../executorClient";
import type {
  CandidateBatch,
  CandidateWatch,
  LeafBuildDeps,
  ParallelBuildDeps,
} from "./leafBuild";

/** How often a worker re-reads the staged batch while it waits for a fetch's rows and teams. */
export const CANDIDATE_POLL_MS = 1_000;

export function httpLeafBuildDeps(
  client: ExecutorClient,
  options: { pollMs?: number } = {},
): LeafBuildDeps & ParallelBuildDeps {
  const pollMs = options.pollMs ?? CANDIDATE_POLL_MS;
  return {
    ancestorChain: (leafId) => client.ancestorChain({ id: leafId }),
    pausedSites: async () => new Set<string>(await client.pausedPlatforms()),
    // NEO-779 (D6): as the wizard's own binding, the fetch always reads the leaf's own cards as the
    // checklist when it has any.
    fetchChecklist: (args) => client.fetchCardChecklist({ ...args, fromNbCards: true }),
    watchCandidates: (leafId): CandidateWatch => {
      let latest: CandidateBatch | null | undefined;
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const poll = async () => {
        try {
          latest = await client.readyCandidates({ selectorOptionId: leafId });
        } catch {
          // A missed read keeps the last value, as a dropped subscription would.
        }
        if (!stopped) timer = setTimeout(poll, pollMs);
      };
      void poll();
      return {
        latest: () => latest,
        dispose: () => {
          stopped = true;
          if (timer !== undefined) clearTimeout(timer);
        },
      };
    },
    resolveEntities: (args) => client.resolveEntities(args),
    commit: (args) => client.commitCards(args),
    discard: (leafId) => client.discardCandidates({ selectorOptionId: leafId }),
    buildParallel: (args) => client.buildParallel(args),
  };
}
