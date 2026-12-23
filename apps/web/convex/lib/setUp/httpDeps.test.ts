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
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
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

describe("the candidate watch's timing (NEO-940 build timing)", () => {
  test("the next read is one interval after the last read STARTED, so a slow read does not stretch it", async () => {
    const starts: number[] = [];
    const t0 = Date.now();
    const readyCandidates = vi.fn(async () => {
      starts.push(Date.now() - t0);
      await new Promise((resolve) => setTimeout(resolve, 400));
      return { batchId: "b" };
    });
    const watch = httpLeafBuildDeps({ readyCandidates } as unknown as ExecutorClient).watchCandidates(LEAF);
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS * 3 + 1);
    expect(starts.slice(0, 3)).toEqual([0, CANDIDATE_POLL_MS, CANDIDATE_POLL_MS * 2]);
    watch.dispose();
  });

  test("a read slower than the interval is followed at once, never two at a time", async () => {
    let live = 0;
    let most = 0;
    const readyCandidates = vi.fn(async () => {
      live++;
      most = Math.max(most, live);
      await new Promise((resolve) => setTimeout(resolve, CANDIDATE_POLL_MS * 2));
      live--;
      return { batchId: "b" };
    });
    const watch = httpLeafBuildDeps({ readyCandidates } as unknown as ExecutorClient).watchCandidates(LEAF);
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS * 2 + 1);
    expect(readyCandidates).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS * 6);
    expect(most).toBe(1);
    watch.dispose();
  });

  test("the fetch's answer makes its leaf's watch read at once, not at the next tick", async () => {
    const { client, readyCandidates } = clientWith([{ batchId: "old" }, { batchId: "new", ready: 2 }]);
    const fetchCardChecklist = vi.fn(async () => ({ success: true }));
    const deps = httpLeafBuildDeps({ ...client, fetchCardChecklist } as unknown as ExecutorClient);
    const watch = deps.watchCandidates(LEAF);
    await settle();
    expect(readyCandidates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300); // part-way to the next tick

    await deps.fetchChecklist({ selectorOptionId: LEAF, waitKey: "w1" });
    await settle();
    expect(readyCandidates).toHaveBeenCalledTimes(2);
    expect(watch.latest()).toEqual({ batchId: "new", ready: 2 });

    // The tick that was pending is gone: the cadence restarts from the read just made.
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS - 1);
    expect(readyCandidates).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(readyCandidates).toHaveBeenCalledTimes(3);
    watch.dispose();
  });

  test("a fetch that answers while a read is in flight is followed by exactly one more read, right after it lands", async () => {
    const landings: Array<(batch: unknown) => void> = [];
    const readyCandidates = vi.fn(() => new Promise((resolve) => landings.push(resolve)));
    const fetchCardChecklist = vi.fn(async () => ({ success: true }));
    const deps = httpLeafBuildDeps({ readyCandidates, fetchCardChecklist } as unknown as ExecutorClient);
    const watch = deps.watchCandidates(LEAF);
    await settle();
    await deps.fetchChecklist({ selectorOptionId: LEAF, waitKey: "w1" });
    await deps.fetchChecklist({ selectorOptionId: LEAF, waitKey: "w2" }); // asking twice is still one more read
    expect(readyCandidates).toHaveBeenCalledTimes(1);

    landings[0]({ batchId: "before the rows" }); // the read that began before the fetch answered
    await settle();
    expect(readyCandidates).toHaveBeenCalledTimes(2);
    expect(watch.latest()).toEqual({ batchId: "before the rows" });
    landings[1]({ batchId: "after" });
    await settle();
    expect(watch.latest()).toEqual({ batchId: "after" });
    expect(readyCandidates).toHaveBeenCalledTimes(2);
    watch.dispose();
  });

  test("a fetch for another leaf, one with no watch, or one after dispose reads nothing more", async () => {
    const { client, readyCandidates } = clientWith([{ batchId: "b1" }]);
    const fetchCardChecklist = vi.fn(async () => ({ success: true }));
    const deps = httpLeafBuildDeps({ ...client, fetchCardChecklist } as unknown as ExecutorClient);
    await deps.fetchChecklist({ selectorOptionId: LEAF, waitKey: "w0" }); // no watch yet
    const watch = deps.watchCandidates(LEAF);
    await settle();
    expect(readyCandidates).toHaveBeenCalledTimes(1);
    await deps.fetchChecklist({ selectorOptionId: "other" as Id<"selectorOptions">, waitKey: "w1" });
    await settle();
    expect(readyCandidates).toHaveBeenCalledTimes(1);
    watch.dispose();
    await deps.fetchChecklist({ selectorOptionId: LEAF, waitKey: "w2" });
    await vi.advanceTimersByTimeAsync(CANDIDATE_POLL_MS * 3);
    expect(readyCandidates).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("the fetch's own answer, and its failure, pass through untouched", async () => {
    const answer = { success: true, candidateCount: 2 };
    const fetchCardChecklist = vi.fn().mockResolvedValueOnce(answer).mockRejectedValueOnce(new Error("boom"));
    const { client } = clientWith([{ batchId: "b1" }]);
    const deps = httpLeafBuildDeps({ ...client, fetchCardChecklist } as unknown as ExecutorClient);
    const watch = deps.watchCandidates(LEAF);
    await settle();
    await expect(deps.fetchChecklist({ selectorOptionId: LEAF, waitKey: "w1" })).resolves.toBe(answer);
    await expect(deps.fetchChecklist({ selectorOptionId: LEAF, waitKey: "w2" })).rejects.toThrow("boom");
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
