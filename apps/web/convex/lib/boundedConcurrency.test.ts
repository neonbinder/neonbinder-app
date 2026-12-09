import { describe, expect, it } from "vitest";
import {
  STORAGE_BATCH_WIDTH,
  firstMatchInWaves,
  mapBounded,
  memoizeAsync,
  settleAll,
} from "./boundedConcurrency";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("mapBounded", () => {
  it("keeps the input order whatever order the calls finish in", async () => {
    const out = await mapBounded([30, 1, 20, 2, 10], async (ms, i) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return `${i}:${ms}`;
    });
    expect(out).toEqual(["0:30", "1:1", "2:20", "3:2", "4:10"]);
  });

  it("answers an empty list without calling fn", async () => {
    let calls = 0;
    const out = await mapBounded([], async () => {
      calls++;
      return 1;
    });
    expect(out).toEqual([]);
    expect(calls).toBe(0);
  });

  it("never has more than `limit` calls in flight, and uses the whole pool", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapBounded(
      Array.from({ length: 50 }, (_, i) => i),
      async (n) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await tick();
        inFlight--;
        return n * 2;
      },
      5,
    );
    expect(peak).toBe(5);
    expect(out).toEqual(Array.from({ length: 50 }, (_, i) => i * 2));
  });

  it("defaults to the storage batch width", async () => {
    let inFlight = 0;
    let peak = 0;
    await mapBounded(
      Array.from({ length: 100 }, (_, i) => i),
      async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await tick();
        inFlight--;
      },
    );
    expect(STORAGE_BATCH_WIDTH).toBe(16);
    expect(peak).toBe(STORAGE_BATCH_WIDTH);
  });

  it("settles every in-flight call before it rethrows the first error", async () => {
    const finished: number[] = [];
    let started = 0;
    const failure = new Error("first");
    await expect(
      mapBounded(
        Array.from({ length: 10 }, (_, i) => i),
        async (n) => {
          started++;
          if (n === 1) {
            await tick();
            throw failure;
          }
          // Still running when item 1 rejects; one of them rejects LATER too.
          await new Promise((resolve) => setTimeout(resolve, 20));
          finished.push(n);
          if (n === 2) throw new Error("late");
        },
        3,
      ),
    ).rejects.toBe(failure);
    // The two calls that were in flight beside the failing one ran to the end
    // before the throw reached the caller...
    expect(finished.sort()).toEqual([0, 2]);
    // ...and nothing new was started once one had failed.
    expect(started).toBe(3);
  });

  it("rejects a limit below one", async () => {
    await expect(mapBounded([1], async (n) => n, 0)).rejects.toThrow(/limit/);
  });

  // The limit check is `Number.isInteger(limit) && limit >= 1`: anything else is
  // refused up front, before any item is started. Pinned as current behaviour:
  // a fractional limit is not rounded and NaN is not "unbounded".
  it.each([
    ["a fractional limit", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["a negative limit", -3],
  ])("rejects %s without starting any call", async (_label, limit) => {
    let calls = 0;
    await expect(
      mapBounded(
        [1, 2, 3],
        async (n) => {
          calls++;
          return n;
        },
        limit,
      ),
    ).rejects.toThrow(/limit must be a positive integer/);
    expect(calls).toBe(0);
  });

  it("rejects a bad limit even for an empty list", async () => {
    await expect(mapBounded([], async (n) => n, Number.NaN)).rejects.toThrow(/limit/);
  });

  it("runs every item at once, and no more, when the limit exceeds the list", async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapBounded(
      [10, 20, 30],
      async (n, i) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await tick();
        inFlight--;
        return `${i}:${n}`;
      },
      1000,
    );
    expect(peak).toBe(3);
    expect(out).toEqual(["0:10", "1:20", "2:30"]);
  });

  it("treats a synchronous throw inside fn like a rejection: siblings settle, then it is rethrown", async () => {
    const failure = new Error("sync boom");
    const finished: number[] = [];
    let started = 0;
    await expect(
      mapBounded(
        [0, 1, 2, 3, 4, 5],
        // Deliberately NOT async: item 1 throws before returning any promise.
        (n): Promise<void> => {
          started++;
          if (n === 1) throw failure;
          return new Promise((resolve) =>
            setTimeout(() => {
              finished.push(n);
              resolve();
            }, 10),
          );
        },
        3,
      ),
    ).rejects.toBe(failure);
    // The throw lands before the third worker takes its first item, so only
    // item 0 was in flight beside it: it ran to the end, and nothing new began.
    expect(finished).toEqual([0]);
    expect(started).toBe(2);
  });
});

describe("settleAll", () => {
  const later = <T>(ms: number, value: T) =>
    new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

  it("returns each value in its argument position, whatever order they finish in and whatever their types", async () => {
    const out = await settleAll<[string, number, { ok: boolean }, null]>([
      later(30, "slow"),
      later(1, 42),
      later(10, { ok: true }),
      Promise.resolve(null),
    ]);
    expect(out).toEqual(["slow", 42, { ok: true }, null]);
  });

  it("throws the rejection of the earliest ARGUMENT, not the earliest in time, and only after the slow sibling settled", async () => {
    let slowSettled = false;
    const slowError = new Error("promise 0 (slow)");
    const fastError = new Error("promise 2 (fast)");
    const p0 = new Promise<never>((_, reject) =>
      setTimeout(() => {
        slowSettled = true;
        reject(slowError);
      }, 30),
    );
    const p1 = later(5, "fine");
    const p2 = new Promise<never>((_, reject) => setTimeout(() => reject(fastError), 1));
    await expect(settleAll<[never, string, never]>([p0, p1, p2])).rejects.toBe(slowError);
    // `Promise.all` would have thrown fastError at 1 ms with promise 0 still running.
    expect(slowSettled).toBe(true);
  });

  it("leaves no rejection unhandled when several inputs reject", async () => {
    const seen: unknown[] = [];
    const onUnhandled = (reason: unknown) => seen.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      await expect(
        settleAll<[never, never]>([
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("a")), 1)),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("b")), 10)),
        ]),
      ).rejects.toThrow("a");
      await new Promise((resolve) => setTimeout(resolve, 30));
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    expect(seen).toEqual([]);
  });

  it("resolves an empty tuple to an empty array", async () => {
    expect(await settleAll<[]>([])).toEqual([]);
  });
});

describe("memoizeAsync", () => {
  it("loads each key once, even when the second caller arrives before the first answers", async () => {
    let loads = 0;
    const load = memoizeAsync(async (key: string) => {
      loads++;
      await tick();
      return key.toUpperCase();
    });
    const [a, b, c] = await Promise.all([load("x"), load("x"), load("y")]);
    expect([a, b, c]).toEqual(["X", "X", "Y"]);
    expect(loads).toBe(2);
  });
});

describe("memoizeAsync and a rejected load", () => {
  // Pinned as current behaviour, not endorsed: the PROMISE is cached, so a load
  // that rejects stays rejected for its key for the life of the memo. The next
  // caller gets the same rejection and `load` is not asked again.
  it("caches the rejection: the same key fails again without a second load, while other keys still load", async () => {
    let loads = 0;
    const failure = new Error("storage hiccup");
    const load = memoizeAsync(async (key: string) => {
      loads++;
      if (key === "bad") throw failure;
      return key.toUpperCase();
    });
    await expect(load("bad")).rejects.toBe(failure);
    await expect(load("bad")).rejects.toBe(failure);
    expect(loads).toBe(1);
    await expect(load("good")).resolves.toBe("GOOD");
    expect(loads).toBe(2);
  });
});

describe("firstMatchInWaves (NEO-756)", () => {
  const items = (n: number) => Array.from({ length: n }, (_, i) => i);
  /** The sequential loop it replaces: the answer every case must equal. */
  const sequential = (n: number, hits: ReadonlySet<number>) => {
    for (let i = 0; i < n; i++) if (hits.has(i)) return { index: i, looked: i + 1 };
    return { index: -1, looked: n };
  };
  const run = async (n: number, hits: number[], options?: { width?: number; overread?: number }) => {
    const called: number[] = [];
    const set = new Set(hits);
    const out = await firstMatchInWaves(
      items(n),
      async (item) => {
        called.push(item);
        await tick();
        return set.has(item);
      },
      options ?? { overread: 100 },
    );
    return { out, called: [...called].sort((a, b) => a - b) };
  };

  it("finds nothing: index -1, every item looked at, nothing read past a match", async () => {
    const { out, called } = await run(40, []);
    expect(out).toEqual({ index: -1, looked: 40, overread: 0 });
    expect(called).toEqual(items(40));
  });

  it("answers an empty list without calling the predicate", async () => {
    const { out, called } = await run(0, []);
    expect(out).toEqual({ index: -1, looked: 0, overread: 0 });
    expect(called).toEqual([]);
  });

  it.each([
    // [match index, looked, overread, reads made]
    [0, 1, 15, 16], // first wave, first item
    [15, 16, 0, 16], // last item of the first wave
    [16, 17, 15, 32], // first item of the second wave
    [17, 18, 14, 32],
    [35, 36, 4, 40], // a later wave, clipped by the end of the list (32..39)
    [39, 40, 0, 40], // the very last item
  ])("a match at %i: looked %i, overread %i, %i reads in all", async (at, looked, overread, reads) => {
    const { out, called } = await run(40, [at]);
    expect(out).toEqual({ index: at, looked, overread });
    expect(called).toEqual(items(reads));
  });

  it("with several matches, the first in order wins, however late the later ones answer", async () => {
    // The earlier match answers last: order, not speed, decides.
    const out = await firstMatchInWaves(
      items(40),
      async (item) => {
        if (item === 5) await new Promise((resolve) => setTimeout(resolve, 15));
        return item === 5 || item === 9 || item === 20;
      },
      { overread: 100 },
    );
    // Matches at 9 in the same wave are read past 5 and counted in `overread`.
    expect(out).toEqual({ index: 5, looked: 6, overread: 10 });
  });

  it("agrees with the one-at-a-time loop for every match position", async () => {
    for (let at = 0; at < 40; at++) {
      const { out } = await run(40, [at, at + 7, at + 20]);
      const want = sequential(40, new Set([at, at + 7, at + 20]));
      expect({ index: out.index, looked: out.looked }).toEqual(want);
    }
  });

  it("hands the predicate the item's position in the whole list, not in its wave", async () => {
    const seen = new Map<number, number>();
    await firstMatchInWaves(
      items(40).map((n) => n * 10),
      async (item, index) => {
        seen.set(index, item);
        return false;
      },
      { overread: 100 },
    );
    expect(seen.size).toBe(40);
    expect([...seen].every(([index, item]) => item === index * 10)).toBe(true);
  });

  it.each([
    ["an allowance of 0", { overread: 0 }],
    ["a spent (negative) allowance", { overread: -14 }],
    ["no allowance given", {}],
  ])("%s reads one at a time: nothing past the match", async (_label, options) => {
    const { out, called } = await run(40, [17], options);
    expect(out).toEqual({ index: 17, looked: 18, overread: 0 });
    expect(called).toEqual(items(18));
  });

  it("an allowance of 1 still reads a whole wave; the caller deducts what it overread", async () => {
    const { out } = await run(40, [0], { overread: 1 });
    expect(out).toEqual({ index: 0, looked: 1, overread: 15 });
  });

  it("a caller whose allowance runs out partway: the last wide wave overdraws it to -14, every call after reads one at a time", async () => {
    // What the list does: deduct each call's `overread` from one shared allowance.
    let allowance = 1;
    const calls: Array<{ out: Awaited<ReturnType<typeof run>>["out"]; reads: number; allowanceBefore: number }> = [];
    for (let k = 0; k < 3; k++) {
      const allowanceBefore = allowance;
      const { out, called } = await run(40, [0], { overread: allowance });
      allowance -= out.overread;
      calls.push({ out, reads: called.length, allowanceBefore });
    }
    expect(calls[0]).toEqual({ out: { index: 0, looked: 1, overread: 15 }, reads: 16, allowanceBefore: 1 });
    expect(allowance).toBeLessThan(0);
    expect(calls[1]).toEqual({ out: { index: 0, looked: 1, overread: 0 }, reads: 1, allowanceBefore: -14 });
    expect(calls[2]).toEqual({ out: { index: 0, looked: 1, overread: 0 }, reads: 1, allowanceBefore: -14 });
  });

  it("reads in waves of the width given", async () => {
    const { out, called } = await run(20, [5], { width: 4, overread: 100 });
    expect(out).toEqual({ index: 5, looked: 6, overread: 2 });
    expect(called).toEqual(items(8));
  });

  it("rejects a width that is not a positive integer", async () => {
    await expect(firstMatchInWaves([1], async () => true, { width: 0 })).rejects.toThrow(/width/);
    await expect(firstMatchInWaves([1], async () => true, { width: 1.5 })).rejects.toThrow(/width/);
  });

  it("a predicate that throws rejects the call, after its whole wave settled, and reads no further wave", async () => {
    const failure = new Error("storage hiccup");
    const started: number[] = [];
    const finished: number[] = [];
    await expect(
      firstMatchInWaves(
        items(40),
        async (item) => {
          started.push(item);
          if (item === 1) throw failure;
          await new Promise((resolve) => setTimeout(resolve, 10));
          finished.push(item);
          return false;
        },
        { overread: 100 },
      ),
    ).rejects.toBe(failure);
    expect([...started].sort((a, b) => a - b)).toEqual(items(16));
    // Settled, not abandoned: every other read in the wave completed before the throw surfaced.
    expect([...finished].sort((a, b) => a - b)).toEqual(items(16).filter((n) => n !== 1));
  });

  it("a predicate that throws on a one-at-a-time call propagates and stops there", async () => {
    const failure = new Error("boom");
    const started: number[] = [];
    await expect(
      firstMatchInWaves(
        items(10),
        async (item) => {
          started.push(item);
          if (item === 3) throw failure;
          return false;
        },
        { overread: 0 },
      ),
    ).rejects.toBe(failure);
    expect(started).toEqual([0, 1, 2, 3]);
  });
});
