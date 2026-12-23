/**
 * NEO-681 (D7) — one Set Up build job, run the way the Set Builder runs it.
 *
 * NEO-940: the job orchestration moved verbatim to
 * `convex/lib/setUp/leafBuild.ts` (see its header for the checklist path, the
 * resume tail and what differs from the screen) so `convex/` can call it. This
 * file re-exports it and keeps the one part only the browser can do:
 * `convexLeafBuildDeps`, the deps over a live Convex client.
 */

import type { ConvexReactClient } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { LeafBuildDeps, ParallelBuildDeps } from "../../convex/lib/setUp/leafBuild";

// NEO-940: the job orchestration (everything but the Convex-client binding
// below) lives in `convex/lib/setUp/leafBuild.ts` so `convex/` can run it too.
export * from "../../convex/lib/setUp/leafBuild";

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
