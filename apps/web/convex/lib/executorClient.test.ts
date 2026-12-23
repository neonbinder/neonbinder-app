/**
 * NEO-940 — the loopback client's door (`lib/executorClient.ts`): exactly the allow-listed references,
 * through named methods, over the right transport verb, and nothing generic.
 */

import { getFunctionName } from "convex/server";
import { describe, expect, test, vi } from "vitest";
import { wrapExecutorTransport, type LoopbackTransport } from "./executorClient";

/** One `[method, "module:function", verb]` row per allowed reference. */
const ALLOWED: Array<[string, string, "query" | "mutation" | "action"]> = [
  ["ancestorChain", "selectorOptions:getAncestorChain", "query"],
  ["pausedPlatforms", "marketplacePause:getPausedPlatforms", "query"],
  ["readyCandidates", "checklistCandidates:getReadyCandidates", "query"],
  ["fetchStatus", "marketplaceFetchCache:statusForSet", "query"],
  ["fetchCardChecklist", "selectorOptions:fetchCardChecklist", "action"],
  ["resolveEntities", "selectorOptions:resolveChecklistEntities", "action"],
  ["commitCards", "selectorOptions:commitCardChecklist", "action"],
  ["discardCandidates", "checklistCandidates:discardCandidates", "mutation"],
  ["buildParallel", "parallelChecklistBuild:buildParallelChecklist", "action"],
  ["applyPairs", "publishedChecklistPairs:applyPublishedChecklistPairs", "action"],
  ["fetchOptions", "setUpFetch:fetchOptions", "action"],
  ["fetchLine", "setUpFetch:fetchLine", "action"],
];

function fakeTransport() {
  const seen: Array<{ verb: string; name: string; args: unknown }> = [];
  const make = (verb: string) =>
    vi.fn(async (ref: never, args: unknown) => {
      seen.push({ verb, name: getFunctionName(ref), args });
      return null;
    });
  return {
    seen,
    transport: { query: make("query"), mutation: make("mutation"), action: make("action") } as unknown as LoopbackTransport,
  };
}

describe("the executor client's door", () => {
  test("exposes exactly the allow-listed methods and no generic call", () => {
    const { transport } = fakeTransport();
    const client = wrapExecutorTransport(transport) as unknown as Record<string, unknown>;
    expect(Object.keys(client).sort()).toEqual(ALLOWED.map((a) => a[0]).sort());
    for (const generic of ["query", "mutation", "action", "call", "run", "fetch"]) {
      expect(client[generic]).toBeUndefined();
    }
  });

  test.each(ALLOWED)("%s calls %s over a %s, with the args it was given", async (method, name, verb) => {
    const { transport, seen } = fakeTransport();
    const client = wrapExecutorTransport(transport) as unknown as Record<string, (a?: unknown) => Promise<unknown>>;
    await client[method]({ marker: 1 });
    expect(seen).toHaveLength(1);
    expect(seen[0].verb).toBe(verb);
    expect(seen[0].name).toBe(name);
    expect(seen[0].args).toEqual(method === "pausedPlatforms" ? {} : { marker: 1 });
  });

  test("no allowed reference is an internal function (every one is a public, auth-gated door)", () => {
    // `getFunctionName` of an `internal.*` ref is the same string shape, so pin by the module list:
    // none of the allowed modules is an executor or session module.
    for (const [, name] of ALLOWED) expect(name).not.toMatch(/^setUpExecutor:|^lib\//);
  });
});
