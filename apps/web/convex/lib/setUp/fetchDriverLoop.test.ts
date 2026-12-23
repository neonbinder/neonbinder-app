/**
 * NEO-940 — one lap of the server fetch driver, against fakes of the loopback client and the run's
 * bookkeeping. The cases are `useSetUpFetchDriver.test.tsx`'s (NEO-691, NEO-754, NEO-718), moved with
 * the rules: the lists once, then the lines three at a time in server order, SportLots one at a time,
 * a request that threw is not asked again by itself, Retry all one request at a time.
 */

import { describe, expect, test, vi } from "vitest";
import type { Id } from "../../_generated/dataModel";
import { isActorRefusalText } from "../../setUpExecutor";
import { runFetchLap, type DriverBookkeeping, type DriverTick } from "./fetchDriverLoop";
import {
  FETCH_DRAIN_MS,
  FETCH_LAP_MS,
  FETCH_LINES_IN_FLIGHT,
  FETCH_POLL_MS,
} from "../setUpFetchRun";

type CacheId = Id<"marketplaceFetchCache">;
const SET = "set1" as Id<"selectorOptions">;
const cid = (s: string) => s as CacheId;

type Line = { cacheId: CacheId; kind: "checklist" | "options"; side: "bsc" | "sportlots"; status: string };

/** A fake world: a clock the sleeps advance, the run's state, the lines, and a log of every call. */
function world(initial: Partial<{ listsState: "running" | "done" | "failed"; asks: number; retrying: boolean }> = {}) {
  let clock = 1_000_000;
  const run = { listsState: "running" as "running" | "done" | "failed", asks: 0, retrying: false, ...initial };
  const lines: Line[] = [];
  const calls: string[] = [];
  const open = new Map<string, { resolve: () => void; reject: (e?: unknown) => void }>();
  const sleepers: Array<{ at: number; wake: () => void }> = [];
  const seen = { now: 0, most: 0 };
  /** Lines and lists calls that stay open until the test settles them (else they answer at once). */
  const hold = { lines: false, lists: false };
  const state = {
    superseded: false,
    finishNotDone: 0,
    listsResult: "ok" as "ok" | "fail",
    markFails: false,
  };

  const advance = (ms: number) => {
    clock += ms;
    for (const s of [...sleepers]) {
      if (s.at <= clock) {
        sleepers.splice(sleepers.indexOf(s), 1);
        s.wake();
      }
    }
  };

  const setLine = (id: string, status: string, failureKind?: string) => {
    const line = lines.find((l) => l.cacheId === id);
    if (line) {
      line.status = status;
      (line as { failureKind?: string }).failureKind = failureKind;
    }
  };

  const client = {
    fetchOptions: vi.fn(async () => {
      calls.push("lists");
      if (hold.lists) {
        await new Promise<void>((resolve, reject) => open.set("lists", { resolve, reject }));
        return null;
      }
      if (state.listsResult === "fail") throw new Error("OPTIONS_DID_NOT_ANSWER");
      return null;
    }),
    fetchLine: vi.fn(async ({ cacheId }: { cacheId: CacheId }) => {
      calls.push(`line:${cacheId}`);
      setLine(cacheId, "fetching");
      seen.now += 1;
      seen.most = Math.max(seen.most, seen.now);
      try {
        if (hold.lines) {
          await new Promise<void>((resolve, reject) => open.set(cacheId, { resolve, reject }));
        }
        setLine(cacheId, "ok");
        return { status: "ok" as const };
      } catch (error) {
        // The seam never answered: the line reads as it did before the call.
        setLine(cacheId, "waiting");
        throw error;
      } finally {
        seen.now -= 1;
      }
    }),
    fetchStatus: vi.fn(async () => ({
      lines: lines.map((l) => ({ ...l })),
      truncated: false,
    })),
  };

  const bk: DriverBookkeeping = {
    tick: vi.fn(async (): Promise<DriverTick> => {
      if (state.superseded) return { ok: false, reason: "superseded" };
      return { ok: true, setId: SET, listsState: run.listsState, asks: run.asks, retrying: run.retrying };
    }),
    listsSettled: vi.fn(async (ask: number, ok: boolean) => {
      calls.push(`settled:${ask}:${ok}`);
      run.listsState = ok ? "done" : "failed";
    }),
    markUnanswered: vi.fn(async (cacheId: CacheId) => {
      if (state.markFails) throw new Error("write failed");
      calls.push(`unanswered:${cacheId}`);
      const line = lines.find((l) => l.cacheId === cacheId);
      if (line && line.status === "waiting") setLine(cacheId, "failed", "unanswered");
    }),
    retryDone: vi.fn(async () => {
      calls.push("retryDone");
      run.retrying = false;
    }),
    finish: vi.fn(async () => {
      if (state.finishNotDone > 0) {
        state.finishNotDone -= 1;
        return { done: false };
      }
      if (run.listsState === "running" || run.retrying) return { done: false };
      calls.push("finish");
      return { done: true };
    }),
  };

  const deps = {
    client: client as never,
    bk,
    now: () => clock,
    // A sleep ends when the test advances the clock past it; auto-advance keeps loops moving.
    sleep: (ms: number) =>
      new Promise<void>((resolve) => {
        sleepers.push({ at: clock + ms, wake: resolve });
        // Let real promises settle first, then move the clock to this sleep's end.
        setTimeout(() => advance(ms), 0);
      }),
    // The driver's own predicate, not a stand-in for it.
    isRefusal: (error: unknown) => isActorRefusalText(error instanceof Error ? error.message : String(error)),
  };

  const add = (...specs: Array<[string, "bsc" | "sportlots"?, string?, ("checklist" | "options")?]>) => {
    for (const [id, side = "bsc", status = "waiting", kind = "checklist"] of specs) {
      lines.push({ cacheId: cid(id), kind, side, status });
    }
  };
  const settle = (id: string) => open.get(id)?.resolve();
  const reject = (id: string) => open.get(id)?.reject(new Error("no answer"));
  const lineCalls = () => calls.filter((c) => c.startsWith("line:")).map((c) => c.slice(5));
  const tickMs = async () => new Promise<void>((r) => setTimeout(r, 5));

  return { run, lines, calls, client, bk, deps, add, settle, reject, lineCalls, state, hold, seen, advance, tickMs, setLine };
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `l${i + 1}`);

describe("runFetchLap: the lists, then the lines", () => {
  test("asks the lists once, fetches the waiting checklist lines in server order, leaves options and done lines alone", async () => {
    const w = world();
    w.add(["o", "bsc", "waiting", "options"], ["a"], ["b"], ["c", "bsc", "ok"]);
    expect(await runFetchLap(w.deps)).toBe("done");
    expect(w.calls.filter((c) => c === "lists")).toHaveLength(1);
    expect(w.lineCalls()).toEqual(["a", "b"]);
    expect(w.calls.indexOf("settled:0:true")).toBeLessThan(w.calls.indexOf("line:a"));
  });

  test("starts no line while the lists call is out", async () => {
    const w = world();
    w.hold.lists = true;
    w.add(["a"]);
    const lap = runFetchLap(w.deps);
    await w.tickMs();
    await w.tickMs();
    expect(w.lineCalls()).toEqual([]);
    w.settle("lists");
    expect(await lap).toBe("done");
    expect(w.lineCalls()).toEqual(["a"]);
  });

  test("fetches the lines the lists declared even when a side's list did not answer", async () => {
    const w = world();
    w.state.listsResult = "fail";
    w.add(["a"], ["b"]);
    expect(await runFetchLap(w.deps)).toBe("done");
    expect(w.calls).toContain("settled:0:false");
    expect(w.lineCalls()).toEqual(["a", "b"]);
    expect(w.run.listsState).toBe("failed");
  });

  test("a lists ask the run is already past is not asked again (a lap that follows a settled ask)", async () => {
    const w = world({ listsState: "done", asks: 4 });
    w.add(["a"]);
    await runFetchLap(w.deps);
    expect(w.calls.filter((c) => c === "lists")).toHaveLength(0);
    expect(w.lineCalls()).toEqual(["a"]);
  });

  test("an ask started while the lap runs is asked at once, with a line still out, and no new line starts meanwhile", async () => {
    const w = world({ listsState: "done", asks: 0 });
    w.hold.lines = true;
    w.add(...ids(5).map((id) => [id] as [string]));
    const lap = runFetchLap(w.deps);
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["l1", "l2", "l3"]);
    expect(w.calls.filter((c) => c === "lists")).toHaveLength(0);
    // `start` asked the lists again (Try again, Map Base's save): the next tick asks, the lines wait.
    w.run.asks = 1;
    w.run.listsState = "running";
    await w.tickMs();
    await w.tickMs();
    expect(w.calls.filter((c) => c === "lists")).toHaveLength(1);
    expect(w.calls).toContain("settled:1:true");
    w.settle("l1");
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["l1", "l2", "l3", "l4"]);
    for (const id of ["l2", "l3", "l4"]) w.settle(id);
    await w.tickMs();
    w.settle("l5");
    expect(await lap).toBe("done");
  });
});

describe("runFetchLap: several lines at once (NEO-754)", () => {
  test("keeps at most three in flight and starts the next as each settles, in server order", async () => {
    expect(FETCH_LINES_IN_FLIGHT).toBe(3);
    const w = world({ listsState: "done" });
    w.hold.lines = true;
    w.add(...ids(7).map((id) => [id] as [string]));
    const lap = runFetchLap(w.deps);
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["l1", "l2", "l3"]);
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["l1", "l2", "l3"]);

    // A line finishing out of list order frees one place, which the next in server order takes.
    w.settle("l2");
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["l1", "l2", "l3", "l4"]);
    w.settle("l1");
    w.settle("l3");
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["l1", "l2", "l3", "l4", "l5", "l6"]);
    for (const id of ["l4", "l5", "l6"]) w.settle(id);
    await w.tickMs();
    expect(w.lineCalls()).toEqual(ids(7));
    w.settle("l7");
    expect(await lap).toBe("done");
    expect(w.seen.most).toBe(3);
  });

  test("keeps SportLots lines to one at a time while BSC lines still reach three", async () => {
    const w = world({ listsState: "done" });
    w.hold.lines = true;
    w.add(["s1", "sportlots"], ["s2", "sportlots"], ["b1"], ["b2"], ["b3"]);
    const lap = runFetchLap(w.deps);
    await w.tickMs();
    // s1 and two BSC lines fill the three places; s2 waits for s1 though a place frees.
    expect(w.lineCalls()).toEqual(["s1", "b1", "b2"]);
    w.settle("b1");
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["s1", "b1", "b2", "b3"]);
    await w.tickMs();
    expect(w.lineCalls()).not.toContain("s2");
    w.settle("s1");
    await w.tickMs();
    expect(w.lineCalls()).toContain("s2");
    for (const id of ["b2", "b3", "s2"]) w.settle(id);
    expect(await lap).toBe("done");
  });

  test("a request a per-row Retry has out (the line reads fetching) takes a place and a SportLots turn", async () => {
    const w = world({ listsState: "done" });
    w.hold.lines = true;
    w.add(["s1", "sportlots", "fetching"], ["s2", "sportlots"], ["b1"], ["b2"], ["b3"]);
    const lap = runFetchLap(w.deps);
    await w.tickMs();
    // One place is the fetching SportLots line, so two BSC lines start and the other SportLots waits.
    expect(w.lineCalls()).toEqual(["b1", "b2"]);
    for (const id of ["b1", "b2"]) w.settle(id);
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["b1", "b2", "b3"]);
    w.setLine("s1", "ok");
    w.settle("b3");
    await w.tickMs();
    await w.advance(FETCH_POLL_MS);
    await w.tickMs();
    expect(w.lineCalls()).toContain("s2");
    w.settle("s2");
    expect(await lap).toBe("done");
  });

  test("does not stall the others when one line throws, stores it as not answered and does not ask it again", async () => {
    const w = world({ listsState: "done" });
    w.hold.lines = true;
    w.add(...ids(5).map((id) => [id] as [string]));
    const lap = runFetchLap(w.deps);
    await w.tickMs();
    expect(w.lineCalls()).toHaveLength(3);
    w.reject("l2");
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["l1", "l2", "l3", "l4"]);
    expect(w.lines.find((l) => l.cacheId === "l2")).toMatchObject({ status: "failed", failureKind: "unanswered" });
    for (const id of ["l1", "l3", "l4"]) w.settle(id);
    await w.tickMs();
    w.settle("l5");
    expect(await lap).toBe("done");
    expect(w.lineCalls()).toEqual(ids(5));
  });

  test("a call that throws while its line reads fetching leaves it fetching (only a waiting line is marked)", async () => {
    const w = world({ listsState: "done" });
    w.add(["a"]);
    // The seam took the line (fetching) and the call then threw: the marker finds nothing waiting.
    w.client.fetchLine.mockImplementationOnce(async ({ cacheId }: { cacheId: CacheId }) => {
      w.calls.push(`line:${cacheId}`);
      w.setLine(cacheId, "fetching");
      throw new Error("dropped");
    });
    expect(await runFetchLap(w.deps)).toBe("done");
    expect(w.lines[0]!.status).toBe("fetching");
    expect(w.lineCalls()).toEqual(["a"]);
  });

  test("a line whose mark did not write is not asked again this lap", async () => {
    const w = world({ listsState: "done" });
    w.add(["a"]);
    w.state.markFails = true;
    w.client.fetchLine.mockImplementationOnce(async ({ cacheId }: { cacheId: CacheId }) => {
      w.calls.push(`line:${cacheId}`);
      throw new Error("no answer");
    });
    expect(await runFetchLap(w.deps)).toBe("done");
    expect(w.lineCalls()).toEqual(["a"]);
  });
});

describe("runFetchLap: Retry all", () => {
  test("asks every failed checklist line again, one request at a time, then clears the flag", async () => {
    const w = world({ listsState: "done", retrying: true });
    w.hold.lines = true;
    w.add(["a", "bsc", "failed"], ["b", "bsc", "failed"], ["c", "bsc", "ok"], ["d", "sportlots", "failed"]);
    const lap = runFetchLap(w.deps);
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["a"]);
    w.settle("a");
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["a", "b"]);
    expect(w.run.retrying).toBe(true);
    w.settle("b");
    await w.tickMs();
    w.settle("d");
    expect(await lap).toBe("done");
    expect(w.lineCalls()).toEqual(["a", "b", "d"]);
    expect(w.run.retrying).toBe(false);
  });

  test("does not wait for the lists", async () => {
    const w = world({ listsState: "running", retrying: true });
    w.hold.lists = true;
    w.hold.lines = true;
    w.add(["a", "bsc", "failed"]);
    const lap = runFetchLap(w.deps);
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["a"]);
    w.settle("a");
    w.settle("lists");
    await lap;
  });

  test("a failed line asked again that throws again stays failed and ends the lane", async () => {
    const w = world({ listsState: "done", retrying: true });
    w.add(["a", "bsc", "failed"]);
    w.client.fetchLine.mockImplementationOnce(async ({ cacheId }: { cacheId: CacheId }) => {
      w.calls.push(`line:${cacheId}`);
      throw new Error("no answer");
    });
    expect(await runFetchLap(w.deps)).toBe("done");
    expect(w.lines[0]!.status).toBe("failed");
    expect(w.run.retrying).toBe(false);
  });
});

describe("runFetchLap: how a lap ends", () => {
  test("a lap past its time starts nothing new, waits for what is out, and asks to be rescheduled before 8 minutes", async () => {
    const w = world({ listsState: "done" });
    w.hold.lines = true;
    w.add(...ids(6).map((id) => [id] as [string]));
    const lap = runFetchLap(w.deps);
    await w.tickMs();
    expect(w.lineCalls()).toEqual(["l1", "l2", "l3"]);
    w.advance(FETCH_LAP_MS);
    await w.tickMs();
    w.settle("l1");
    w.settle("l2");
    w.settle("l3");
    expect(await lap).toBe("lap");
    // Nothing past the first three started, and the lap fits the 10-minute action limit with room.
    expect(w.lineCalls()).toEqual(["l1", "l2", "l3"]);
    expect(FETCH_LAP_MS + FETCH_DRAIN_MS).toBeLessThanOrEqual(8 * 60 * 1000);
  });

  test("a lap past its time gives up on a request that never settles after the drain", async () => {
    const w = world({ listsState: "done" });
    w.hold.lines = true;
    w.add(["a"]);
    const lap = runFetchLap(w.deps);
    await w.tickMs();
    w.advance(FETCH_LAP_MS);
    await w.tickMs();
    w.advance(FETCH_DRAIN_MS + FETCH_POLL_MS);
    await w.tickMs();
    expect(await lap).toBe("lap");
  });

  test("another driver holds the run: nothing new is started and the lap says superseded", async () => {
    const w = world({ listsState: "done" });
    w.state.superseded = true;
    w.add(["a"]);
    expect(await runFetchLap(w.deps)).toBe("superseded");
    expect(w.lineCalls()).toEqual([]);
  });

  test("goes round again when finish says a request came in", async () => {
    const w = world({ listsState: "done" });
    w.add(["a"]);
    w.state.finishNotDone = 1;
    expect(await runFetchLap(w.deps)).toBe("done");
    expect(w.bk.finish).toHaveBeenCalledTimes(2);
    expect(w.lineCalls()).toEqual(["a"]);
  });

  test("an admin check that refuses the actor ends the lap as refused, the line stored as not answered", async () => {
    const w = world({ listsState: "done" });
    w.add(["a"], ["b"]);
    w.client.fetchLine.mockImplementation(async ({ cacheId }: { cacheId: CacheId }) => {
      w.calls.push(`line:${cacheId}`);
      throw new Error("[Request ID: x] Server Error\nUncaught Error: Admin access required\n    at requireAdmin (../convex/auth.ts:50:12)");
    });
    expect(await runFetchLap(w.deps)).toBe("refused");
    expect(w.lines.every((l) => l.status === "failed")).toBe(true);
  });

  test("an error whose text only mentions the words is not a refusal", async () => {
    const w = world({ listsState: "done" });
    w.add(["a"]);
    w.client.fetchLine.mockImplementation(async ({ cacheId }: { cacheId: CacheId }) => {
      w.calls.push(`line:${cacheId}`);
      throw new Error("seller said Not authenticated");
    });
    expect(await runFetchLap(w.deps)).toBe("done");
  });

  test("a refusal the predicate settles by asking (async) ends the lap as refused, whatever the text says", async () => {
    const w = world({ listsState: "done" });
    w.add(["a"]);
    w.client.fetchLine.mockImplementation(async ({ cacheId }: { cacheId: CacheId }) => {
      w.calls.push(`line:${cacheId}`);
      throw new Error("[Request ID: x] Server Error");
    });
    const asked = vi.fn(async () => true);
    expect(await runFetchLap({ ...w.deps, isRefusal: asked })).toBe("refused");
    expect(asked).toHaveBeenCalledTimes(1);
  });

  test("a run with no actor stops the lap", async () => {
    const w = world({ listsState: "done" });
    w.bk.tick = vi.fn(async () => ({ ok: false as const, reason: "noActor" as const }));
    expect(await runFetchLap(w.deps)).toBe("stopped");
  });
});
