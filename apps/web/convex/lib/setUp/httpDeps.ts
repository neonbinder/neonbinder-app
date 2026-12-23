/**
 * NEO-940 — `LeafBuildDeps` / `ParallelBuildDeps` over the executor's loopback client.
 *
 * The web binds the same seam to a live Convex client (`convexLeafBuildDeps`, `components/SetUp/leaf-build.ts`):
 * the same eight references, with the same arguments. The one difference is the candidate watch: the browser
 * subscribes to `getReadyCandidates`; a worker has no subscription, so it POLLS the same query (`CANDIDATE_POLL_MS`)
 * and `latest()` answers the last value seen. `awaitStreamedBatch` reads `latest()` every 50 ms against a
 * 30-second budget either way, so a poll only changes how soon a value shows up.
 *
 * NEO-940 build timing: two things keep a poll from adding idle time a subscription would not. The tick is
 * measured from the START of the last read (a slow read does not stretch the gap), and the checklist fetch's
 * answer, which is when the leaf's rows are staged, makes the leaf's watch read at once. Measured on a
 * 2-card Base row: the first read that saw the rows came 0.75 s after the fetch ended on a tick, 0.07 s after
 * it on the kick.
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
  // The live watches by leaf, so the fetch can ask its leaf's watch to read now.
  const refreshers = new Map<string, () => void>();
  return {
    ancestorChain: (leafId) => client.ancestorChain({ id: leafId }),
    pausedSites: async () => new Set<string>(await client.pausedPlatforms()),
    // NEO-779 (D6): as the wizard's own binding, the fetch always reads the leaf's own cards as the
    // checklist when it has any.
    //
    // NEO-940 build timing: the fetch has staged the leaf's rows by the time it answers, and the browser's
    // subscription would have pushed them that moment, so the watch reads once more now rather than at its
    // next tick (a measured 0.7 s of idle per row, up to a full interval).
    fetchChecklist: async (args) => {
      const result = await client.fetchCardChecklist({ ...args, fromNbCards: true });
      refreshers.get(args.selectorOptionId)?.();
      return result;
    },
    watchCandidates: (leafId): CandidateWatch => {
      let latest: CandidateBatch | null | undefined;
      let stopped = false;
      let reading = false;
      let again = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Reads never overlap, so `latest` is always the newest answer. The next tick is `pollMs` after this
      // read STARTED, not after it ended: a slow read does not stretch the gap between reads.
      const poll = async () => {
        timer = undefined;
        reading = true;
        const startedAt = Date.now();
        try {
          latest = await client.readyCandidates({ selectorOptionId: leafId });
        } catch {
          // A missed read keeps the last value, as a dropped subscription would.
        }
        reading = false;
        if (stopped) return;
        if (again) {
          // Asked for while this read was in flight: it may predate what the asker knows, so read again now.
          again = false;
          void poll();
          return;
        }
        timer = setTimeout(poll, Math.max(0, pollMs - (Date.now() - startedAt)));
      };
      const refresh = () => {
        if (stopped) return;
        if (reading) {
          again = true;
          return;
        }
        if (timer !== undefined) clearTimeout(timer);
        void poll();
      };
      refreshers.set(leafId, refresh);
      void poll();
      return {
        latest: () => latest,
        dispose: () => {
          stopped = true;
          if (timer !== undefined) clearTimeout(timer);
          if (refreshers.get(leafId) === refresh) refreshers.delete(leafId);
        },
      };
    },
    resolveEntities: (args) => client.resolveEntities(args),
    commit: (args) => client.commitCards(args),
    discard: (leafId) => client.discardCandidates({ selectorOptionId: leafId }),
    buildParallel: (args) => client.buildParallel(args),
  };
}
