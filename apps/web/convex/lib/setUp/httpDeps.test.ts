/**
 * NEO-940 — `httpLeafBuildDeps` (`httpDeps.ts`): the executor's binding of `LeafBuildDeps`. Its one
 * behaviour of its own is the candidate watch: a worker has no subscription, so it POLLS
 * `readyCandidates` every `CANDIDATE_POLL_MS` and `latest()` answers the last value seen.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "../../_generated/dataModel";
import type { ExecutorClient } from "../executorClient";
import { CANDIDATE_POLL_MS, httpLeafBuildDeps } from "./httpDeps";

const LEAF = "leaf1" as Id<"selectorOptions">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

function clientWith(reads: Array<unknown | Error>) {
  const readyCandidates = vi.fn(async (_args: unknown) => {
    const next = reads.length > 1 ? reads.shift() : reads[0];
    if (next instanceof Error) throw next;
    return next;
  });
  return { client: { readyCandidates } as unknown as ExecutorClient, readyCandidates };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("the candidate watch", () => {
  test("polls every second, and latest() is the last batch read", async () => {
    expect(CANDIDATE_POLL_MS).toBe(1_000);
    const { client, readyCandidates } = clientWith([{ batchId: "b1" }, { batchId: "b2" }]);
    const watch = httpLeafBuildDeps(client).watchCandidates(LEAF);
    expect(watch.latest()).toBeUndefined(); // nothing read yet
    await settle();
    expect(readyCandidates).toHaveBeenCalledTimes(1);
    expect(readyCandidates).toHaveBeenLastCalledWith({ selectorOptionId: LEAF });
    expect(watch.latest()).toEqual({ batchId: "b1" });

    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS - 1);
    expect(readyCandidates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(readyCandidates).toHaveBeenCalledTimes(2);
    expect(watch.latest()).toEqual({ batchId: "b2" });
    watch.dispose();
  });

  test("a change in the ready candidates shows up on the next poll", async () => {
    const { client } = clientWith([null, { batchId: "b1", ready: 1 }, { batchId: "b1", ready: 2 }]);
    const watch = httpLeafBuildDeps(client).watchCandidates(LEAF);
    await settle();
    expect(watch.latest()).toBeNull();
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS);
    expect(watch.latest()).toEqual({ batchId: "b1", ready: 1 });
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS);
    expect(watch.latest()).toEqual({ batchId: "b1", ready: 2 });
    watch.dispose();
  });

  test("dispose stops the polling", async () => {
    const { client, readyCandidates } = clientWith([{ batchId: "b1" }]);
    const watch = httpLeafBuildDeps(client).watchCandidates(LEAF);
    await settle();
    watch.dispose();
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS * 5);
    expect(readyCandidates).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a read already in flight when dispose is called schedules no further poll", async () => {
    let land: (batch: unknown) => void = () => undefined;
    const readyCandidates = vi.fn(() => new Promise((resolve) => (land = resolve)));
    const watch = httpLeafBuildDeps({ readyCandidates } as unknown as ExecutorClient).watchCandidates(LEAF);
    await settle();
    expect(readyCandidates).toHaveBeenCalledTimes(1);
    watch.dispose();
    land({ batchId: "late" });
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS * 5);
    expect(readyCandidates).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a dispose before the first read lands never schedules another", async () => {
    const { client, readyCandidates } = clientWith([{ batchId: "b1" }]);
    const watch = httpLeafBuildDeps(client).watchCandidates(LEAF);
    watch.dispose();
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS * 5);
    expect(readyCandidates).toHaveBeenCalledTimes(1);
  });

  test("a read that throws keeps the last value and polling goes on", async () => {
    const { client, readyCandidates } = clientWith([{ batchId: "b1" }, new Error("offline"), { batchId: "b3" }]);
    const watch = httpLeafBuildDeps(client).watchCandidates(LEAF);
    await settle();
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS);
    expect(readyCandidates).toHaveBeenCalledTimes(2);
    expect(watch.latest()).toEqual({ batchId: "b1" });
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS);
    expect(watch.latest()).toEqual({ batchId: "b3" });
    watch.dispose();
  });

  test("the poll interval is configurable for a caller that needs it", async () => {
    const { client, readyCandidates } = clientWith([{ batchId: "b1" }]);
    const watch = httpLeafBuildDeps(client, { pollMs: 10 }).watchCandidates(LEAF);
    await settle();
    await vi.advanceTimersByTimeAsync(10);
    expect(readyCandidates).toHaveBeenCalledTimes(2);
    watch.dispose();
  });
});

describe("the other calls ride the loopback client unchanged", () => {
  test("the checklist fetch always asks for the leaf's own cards; paused sites come back as a set", async () => {
    const client = {
      fetchCardChecklist: vi.fn(async () => ({ success: true })),
      pausedPlatforms: vi.fn(async () => ["sportlots"]),
      ancestorChain: vi.fn(async () => []),
      discardCandidates: vi.fn(async () => null),
    } as unknown as ExecutorClient;
    const deps = httpLeafBuildDeps(client);
    await deps.fetchChecklist({ selectorOptionId: LEAF, waitKey: "w1" });
    expect(client.fetchCardChecklist).toHaveBeenCalledWith({ selectorOptionId: LEAF, waitKey: "w1", fromNbCards: true });
    expect(await deps.pausedSites()).toEqual(new Set(["sportlots"]));
    await deps.ancestorChain(LEAF);
    expect(client.ancestorChain).toHaveBeenCalledWith({ id: LEAF });
    await deps.discard(LEAF);
    expect(client.discardCandidates).toHaveBeenCalledWith({ selectorOptionId: LEAF });
  });
});
