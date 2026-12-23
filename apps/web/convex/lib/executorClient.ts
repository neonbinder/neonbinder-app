/**
 * NEO-940 — the loopback client a Set Up worker acts through.
 *
 * A worker holds a Convex JWT minted for the run's actor (`serverActor.withActorSession`) and calls the
 * SAME public functions the Set Builder's screens call, so `requireAdmin` and every ownership check run
 * as they do for the web app. This wrapper is the narrow door: it exposes ONLY the functions the leaf
 * build and the fetch driver call, as named methods, and nothing generic (no `query(ref)`, no
 * `mutation(ref)`), so the JWT can be used for no other call from here. Adding a reference is a change
 * to this file, reviewed as one.
 *
 * Nothing is logged here; a failure carries the Convex client's own error to the caller, which logs
 * stage tags and `error.name` only.
 */

import { ConvexHttpClient } from "convex/browser";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { api } from "../_generated/api";

type Args<F extends FunctionReference<"query" | "mutation" | "action">> = FunctionArgs<F>;

/**
 * Every reference a worker may call, by the method that calls it. Not exported: its type reads from the
 * generated `api`, which includes this module, so an exported value would make the inferred types cycle.
 */
const ALLOWED_REFS = {
  ancestorChain: api.selectorOptions.getAncestorChain,
  pausedPlatforms: api.marketplacePause.getPausedPlatforms,
  readyCandidates: api.checklistCandidates.getReadyCandidates,
  fetchStatus: api.marketplaceFetchCache.statusForSet,
  fetchCardChecklist: api.selectorOptions.fetchCardChecklist,
  resolveEntities: api.selectorOptions.resolveChecklistEntities,
  commitCards: api.selectorOptions.commitCardChecklist,
  discardCandidates: api.checklistCandidates.discardCandidates,
  buildParallel: api.parallelChecklistBuild.buildParallelChecklist,
  applyPairs: api.publishedChecklistPairs.applyPublishedChecklistPairs,
  fetchOptions: api.setUpFetch.fetchOptions,
  fetchLine: api.setUpFetch.fetchLine,
} as const;

type Refs = typeof ALLOWED_REFS;

/** The methods a worker has. Each is one allowed reference, typed by that reference. */
export type ExecutorClient = {
  ancestorChain(args: Args<Refs["ancestorChain"]>): Promise<FunctionReturnType<Refs["ancestorChain"]>>;
  pausedPlatforms(): Promise<FunctionReturnType<Refs["pausedPlatforms"]>>;
  readyCandidates(args: Args<Refs["readyCandidates"]>): Promise<FunctionReturnType<Refs["readyCandidates"]>>;
  fetchStatus(args: Args<Refs["fetchStatus"]>): Promise<FunctionReturnType<Refs["fetchStatus"]>>;
  fetchCardChecklist(args: Args<Refs["fetchCardChecklist"]>): Promise<FunctionReturnType<Refs["fetchCardChecklist"]>>;
  resolveEntities(args: Args<Refs["resolveEntities"]>): Promise<FunctionReturnType<Refs["resolveEntities"]>>;
  commitCards(args: Args<Refs["commitCards"]>): Promise<FunctionReturnType<Refs["commitCards"]>>;
  discardCandidates(args: Args<Refs["discardCandidates"]>): Promise<FunctionReturnType<Refs["discardCandidates"]>>;
  buildParallel(args: Args<Refs["buildParallel"]>): Promise<FunctionReturnType<Refs["buildParallel"]>>;
  applyPairs(args: Args<Refs["applyPairs"]>): Promise<FunctionReturnType<Refs["applyPairs"]>>;
  fetchOptions(args: Args<Refs["fetchOptions"]>): Promise<FunctionReturnType<Refs["fetchOptions"]>>;
  fetchLine(args: Args<Refs["fetchLine"]>): Promise<FunctionReturnType<Refs["fetchLine"]>>;
};

/** What the wrapper needs of a Convex client (a test passes a fake). */
export type LoopbackTransport = Pick<ConvexHttpClient, "query" | "mutation" | "action">;

/** The wrapper over any transport. Exported for the unit test; production calls `makeExecutorClient`. */
export function wrapExecutorTransport(client: LoopbackTransport): ExecutorClient {
  return {
    ancestorChain: (args) => client.query(ALLOWED_REFS.ancestorChain, args),
    pausedPlatforms: () => client.query(ALLOWED_REFS.pausedPlatforms, {}),
    readyCandidates: (args) => client.query(ALLOWED_REFS.readyCandidates, args),
    fetchStatus: (args) => client.query(ALLOWED_REFS.fetchStatus, args),
    fetchCardChecklist: (args) => client.action(ALLOWED_REFS.fetchCardChecklist, args),
    resolveEntities: (args) => client.action(ALLOWED_REFS.resolveEntities, args),
    commitCards: (args) => client.action(ALLOWED_REFS.commitCards, args),
    discardCandidates: (args) => client.mutation(ALLOWED_REFS.discardCandidates, args),
    buildParallel: (args) => client.action(ALLOWED_REFS.buildParallel, args),
    applyPairs: (args) => client.action(ALLOWED_REFS.applyPairs, args),
    fetchOptions: (args) => client.action(ALLOWED_REFS.fetchOptions, args),
    fetchLine: (args) => client.action(ALLOWED_REFS.fetchLine, args),
  };
}

/**
 * A loopback client on this deployment (`CONVEX_CLOUD_URL`, as the MCP's) authenticated with `jwt`.
 * The JWT lives in this closure for one worker's run: never logged, stored or returned.
 */
export function makeExecutorClient(jwt: string): ExecutorClient {
  const url = process.env.CONVEX_CLOUD_URL;
  if (!url) throw new Error("CONVEX_CLOUD_URL is not set");
  const client = new ConvexHttpClient(url);
  client.setAuth(jwt);
  return wrapExecutorTransport(client);
}
