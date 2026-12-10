/**
 * NEO-681 (D5, D6) — the runner's picker.
 *
 * `createRunnerEngine` is React-free; the fakes stand in for the server's
 * `claim` / `report` and for the two things a job runs. The server's own rules
 * (throttle, holds) are pinned in `convex/setUp.test.ts`; what is pinned here
 * is how the tab reacts to them.
 */

import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { SetUpJobView } from "./setUpApi";
import {
  createRunnerEngine,
  HELD_RETRY_MS,
  RENEW_MS,
  type ClaimResult,
  type RunnerIo,
} from "./useSetUpRunner";
import type { JobOutcome } from "./leaf-build";

const id = <T extends string>(s: string) => s as Id<T & never> as never;
const leaf = (s: string) => `leaf-${s}` as Id<"selectorOptions">;
const jobId = (s: string) => `job-${s}` as Id<"setUpJobs">;

const job = (name: string, over: Partial<SetUpJobView> = {}): SetUpJobView => ({
  jobId: jobId(name),
  leafId: leaf(name),
  name,
  level: "insert",
  kind: "checklist",
  status: "queued",
  attempts: 0,
  ...over,
});
const parallel = (name: string, source: string, over: Partial<SetUpJobView> = {}) =>
  job(name, { level: "parallel", kind: "parallel", sourceLeafId: leaf(source), ...over });

/** An io that claims everything, and runs each job to the outcome `outcomeOf` gives (default built). */
function makeIo(
  over: {
    claim?: (jobId: Id<"setUpJobs">, n: number) => ClaimResult | Promise<ClaimResult>;
    outcomeOf?: (leafId: Id<"selectorOptions">, gate: Promise<void>) => Promise<JobOutcome>;
  } = {},
) {
  const reports: Array<{ jobId: string; attempt: number | undefined; outcome: unknown }> = [];
  const claims: string[] = [];
  const started: string[] = [];
  const holds = new Map<string, (blocking: boolean) => void>();
  const unsubscribed: string[] = [];
  let release: () => void = () => undefined;
  let gate = new Promise<void>((resolve) => (release = resolve));
  const io: RunnerIo = {
    claim: vi.fn(async (jobIdValue) => {
      claims.push(jobIdValue);
      if (over.claim) return over.claim(jobIdValue, claims.length);
      return { claimed: true, attempt: 1, kind: "checklist", leafId: leaf("x") } as ClaimResult;
    }),
    renew: vi.fn(async () => ({ ok: true })),
    report: vi.fn(async (jobIdValue, attempt, outcome) => {
      reports.push({ jobId: jobIdValue, attempt, outcome });
      return { ok: true };
    }),
    runChecklist: vi.fn(async (leafId) => {
      started.push(leafId);
      return over.outcomeOf ? over.outcomeOf(leafId, gate) : { kind: "built" };
    }),
    runParallel: vi.fn(async (leafId) => {
      started.push(leafId);
      return over.outcomeOf ? over.outcomeOf(leafId, gate) : { kind: "built" };
    }),
    watchHold: vi.fn((source, onBlocking) => {
      holds.set(source, onBlocking);
      return () => {
        holds.delete(source);
        unsubscribed.push(source);
      };
    }),
  };
  return {
    io,
    reports,
    claims,
    started,
    holds,
    unsubscribed,
    gateOpened: () => gate,
    open() {
      release();
      gate = Promise.resolve();
    },
  };
}

afterEach(() => vi.useRealTimers());

describe("picking in the server's order", () => {
  test("a queued leaf is claimed, run and reported built, with the attempt the claim returned", async () => {
    const t = makeIo({ claim: () => ({ claimed: true, attempt: 3, kind: "checklist", leafId: leaf("base") }) });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("base", { level: "variantType" })]);
    await engine.idle();
    expect(t.claims).toEqual([jobId("base")]);
    expect(t.reports).toEqual([{ jobId: jobId("base"), attempt: 3, outcome: { kind: "built" } }]);
    expect(engine.inFlight().size).toBe(0);
  });

  test("it runs at most two at a time and one checklist, then picks up the rest as they finish", async () => {
    const t = makeIo({
      claim: (jobIdValue) => ({
        claimed: true,
        attempt: 1,
        kind: jobIdValue.startsWith("job-p") ? "parallel" : "checklist",
        leafId: leaf("x"),
      }),
      outcomeOf: async (_leaf, gate) => {
        await gate;
        return { kind: "built" };
      },
    });
    const engine = createRunnerEngine(t.io);
    // Order as the server sends it: checklist rows, then parallels (sources already built or absent).
    engine.onJobs([job("a"), job("b"), parallel("p1", "none"), parallel("p2", "none")]);
    await vi.waitFor(() => expect(t.started).toHaveLength(2));
    // `a` (the one checklist) and `p1`; `b` waits for the checklist slot, `p2` for a free place.
    expect(t.started).toEqual([leaf("a"), leaf("p1")]);
    t.open();
    await engine.idle();
    expect(t.started).toEqual(expect.arrayContaining([leaf("a"), leaf("b"), leaf("p1"), leaf("p2")]));
    expect(t.reports).toHaveLength(4);
  });

  test("a throttled claim stops the pass: nothing else is tried until the jobs move", async () => {
    const t = makeIo({ claim: () => ({ claimed: false, reason: "throttled" }) });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("a"), job("b")]);
    await engine.idle();
    expect(t.claims).toEqual([jobId("a")]);
    engine.onJobs([job("a"), job("b")]);
    await engine.idle();
    expect(t.claims).toEqual([jobId("a"), jobId("a")]);
  });

  test("a job already building elsewhere (not queued) is never claimed", async () => {
    const t = makeIo();
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("a", { status: "building" }), job("b", { status: "parked" }), job("c", { status: "built" })]);
    await engine.idle();
    expect(t.claims).toEqual([]);
  });
});

describe("a skipped job (NEO-681, Jason 2026-11-28)", () => {
  test("is never claimed, and a parallel on a skipped source never starts", async () => {
    const t = makeIo();
    const engine = createRunnerEngine(t.io);
    engine.onJobs([
      job("aces", { status: "skipped" }),
      parallel("gold", "aces", { status: "skipped" }),
      parallel("silver", "aces", { status: "queued" }),
      job("zeds"),
    ]);
    await engine.idle();
    expect(t.claims).toEqual([jobId("zeds")]);
    expect(t.started).toHaveLength(1);
  });
});

describe("a parallel waits for its source, then builds", () => {
  test("it is not claimed while the source's job is unbuilt; the jobs moving to built starts it", async () => {
    const t = makeIo({
      claim: (jobIdValue) => ({
        claimed: true,
        attempt: 1,
        kind: jobIdValue === jobId("src") ? "checklist" : "parallel",
        leafId: leaf("x"),
      }),
    });
    const engine = createRunnerEngine(t.io);
    const source = job("src", { status: "building" });
    engine.onJobs([source, parallel("child", "src")]);
    await engine.idle();
    expect(t.claims).toEqual([]);

    engine.onJobs([{ ...source, status: "built" }, parallel("child", "src")]);
    await engine.idle();
    expect(t.claims).toEqual([jobId("child")]);
    expect(t.reports).toEqual([{ jobId: jobId("child"), attempt: 1, outcome: { kind: "built" } }]);
  });

  test("a claim the server refuses for a pink source subscribes to the source and starts the moment it clears", async () => {
    let answer: ClaimResult = { claimed: false, reason: "tidyUpFirst" };
    const t = makeIo({ claim: () => answer });
    const engine = createRunnerEngine(t.io);
    const jobs = [job("src", { status: "built" }), parallel("child", "src")];
    engine.onJobs(jobs);
    await engine.idle();
    expect(t.claims).toEqual([jobId("child")]);
    expect([...t.holds.keys()]).toEqual([leaf("src")]);

    // More jobs-query noise does not retry a held source.
    engine.onJobs(jobs);
    await engine.idle();
    expect(t.claims).toHaveLength(1);

    // The operator's Tidy Up clears the last pink card.
    answer = { claimed: true, attempt: 1, kind: "parallel", leafId: leaf("child") };
    t.holds.get(leaf("src"))?.(true);
    await engine.idle();
    expect(t.claims).toHaveLength(1);
    t.holds.get(leaf("src"))?.(false);
    await engine.idle();
    expect(t.claims).toHaveLength(2);
    expect(t.reports.at(-1)).toMatchObject({ jobId: jobId("child"), outcome: { kind: "built" } });
    expect(t.unsubscribed).toEqual([leaf("src")]);
  });

  test("the lookups refusal is held the same way", async () => {
    const t = makeIo({ claim: () => ({ claimed: false, reason: "lookingUpTeams" }) });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("src", { status: "built" }), parallel("child", "src")]);
    await engine.idle();
    expect([...t.holds.keys()]).toEqual([leaf("src")]);
  });
});

describe("a refusal from the build itself", () => {
  test("held: reported held, the source is watched, and the build is tried again once it clears", async () => {
    vi.useFakeTimers();
    let n = 0;
    const t = makeIo({
      claim: () => ({ claimed: true, attempt: ++n, kind: "parallel", leafId: leaf("child") }),
      outcomeOf: async () => (n === 1 ? { kind: "held" } : { kind: "built" }),
    });
    const engine = createRunnerEngine(t.io);
    const jobs = [job("src", { status: "built" }), parallel("child", "src")];
    engine.onJobs(jobs);
    await vi.advanceTimersByTimeAsync(0);
    await engine.idle();
    expect(t.reports).toEqual([{ jobId: jobId("child"), attempt: 1, outcome: { kind: "held" } }]);
    expect([...t.holds.keys()]).toEqual([leaf("src")]);

    // The cards read pink here too; nothing to retry yet.
    t.holds.get(leaf("src"))?.(true);
    await vi.advanceTimersByTimeAsync(HELD_RETRY_MS * 2);
    expect(t.claims).toHaveLength(1);

    // They clear: the next pick builds it. The server put the job back to queued.
    t.holds.get(leaf("src"))?.(false);
    await vi.advanceTimersByTimeAsync(0);
    await engine.idle();
    expect(t.reports.at(-1)).toEqual({ jobId: jobId("child"), attempt: 2, outcome: { kind: "built" } });
  });

  test("held while the cards already read clear waits HELD_RETRY_MS rather than spinning", async () => {
    vi.useFakeTimers();
    let n = 0;
    const t = makeIo({
      claim: () => ({ claimed: true, attempt: ++n, kind: "parallel", leafId: leaf("child") }),
      outcomeOf: async () => (n === 1 ? { kind: "held" } : { kind: "built" }),
    });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("src", { status: "built" }), parallel("child", "src")]);
    await vi.advanceTimersByTimeAsync(0);
    t.holds.get(leaf("src"))?.(false);
    await vi.advanceTimersByTimeAsync(HELD_RETRY_MS - 1);
    expect(t.claims).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await engine.idle();
    expect(t.claims).toHaveLength(2);
  });

  test("any other refusal is the failure the leaf reported, unchanged", async () => {
    const t = makeIo({
      claim: () => ({ claimed: true, attempt: 1, kind: "parallel", leafId: leaf("child") }),
      outcomeOf: async () => ({ kind: "failed", failure: "Blocked — this set has no Base yet" }),
    });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([parallel("child", "none")]);
    await engine.idle();
    expect(t.reports).toEqual([
      { jobId: jobId("child"), attempt: 1, outcome: { kind: "failed", failure: "Blocked — this set has no Base yet" } },
    ]);
    expect(t.holds.size).toBe(0);
  });
});

describe("what a report can say back", () => {
  test("a stale report (a later claim took the job) is dropped without a fuss", async () => {
    const t = makeIo();
    (t.io.report as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: false, reason: "stale" });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("a")]);
    await engine.idle();
    expect(engine.inFlight().size).toBe(0);
    expect(t.claims).toEqual([jobId("a")]);
  });

  test("a report that throws leaves the job to its lease and the tab carries on", async () => {
    const t = makeIo();
    (t.io.report as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("offline"));
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("a"), job("b")]);
    await engine.idle();
    expect(engine.inFlight().size).toBe(0);
  });

  test("a run that throws is reported failed with production's `Error:` line", async () => {
    const t = makeIo({
      outcomeOf: async () => {
        throw new Error("kaput");
      },
    });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("a")]);
    await engine.idle();
    expect(t.reports[0].outcome).toEqual({ kind: "failed", failure: "Error: kaput" });
  });

  test("a parked job is reported with its batch and sources", async () => {
    const parked: JobOutcome = { kind: "parked", batchId: "b9", sources: ["bsc", "checklist"] };
    const t = makeIo({ outcomeOf: async () => parked });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("a")]);
    await engine.idle();
    expect(t.reports[0].outcome).toEqual(parked);
  });
});

describe("the lease heartbeat", () => {
  test("a running job renews its lease every few minutes, with the claim's attempt, until it ends", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const t = makeIo({
      claim: () => ({ claimed: true, attempt: 4, kind: "checklist", leafId: leaf("a") }),
      outcomeOf: (_leaf, gate) => gate.then(() => ({ kind: "built" }) as JobOutcome),
    });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("a")]);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.io.renew).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(t.io.renew).toHaveBeenCalledTimes(1);
    expect(t.io.renew).toHaveBeenLastCalledWith(jobId("a"), 4);
    await vi.advanceTimersByTimeAsync(RENEW_MS * 2);
    expect(t.io.renew).toHaveBeenCalledTimes(3);

    t.open();
    await engine.idle();
    expect(t.reports).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(RENEW_MS * 3);
    expect(t.io.renew).toHaveBeenCalledTimes(3);
  });

  test("a renew the server refuses stops the job's writes and the job is not reported", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let abandoned: () => boolean = () => false;
    const t = makeIo({
      claim: () => ({ claimed: true, attempt: 1, kind: "checklist", leafId: leaf("a") }),
    });
    (t.io.runChecklist as ReturnType<typeof vi.fn>).mockImplementation(async (_leafId, isAbandoned) => {
      abandoned = isAbandoned;
      await t.gateOpened();
      return isAbandoned() ? { kind: "aborted" } : { kind: "built" };
    });
    (t.io.renew as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: false, reason: "stale" });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("a")]);
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(abandoned()).toBe(true);
    t.open();
    await engine.idle();
    expect(t.reports).toEqual([]);
    expect(engine.inFlight().size).toBe(0);
  });

  test("a renew that throws is a missed beat: the run goes on and reports", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const t = makeIo({
      claim: () => ({ claimed: true, attempt: 1, kind: "checklist", leafId: leaf("a") }),
      outcomeOf: (_leaf, gate) => gate.then(() => ({ kind: "built" }) as JobOutcome),
    });
    (t.io.renew as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("offline"));
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("a")]);
    await vi.advanceTimersByTimeAsync(RENEW_MS * 2);
    t.open();
    await engine.idle();
    expect(t.reports).toHaveLength(1);
  });
});

describe("stopping", () => {
  test("a run abandoned mid-way goes back to queued (held), not out to its lease", async () => {
    const t = makeIo({ outcomeOf: async () => ({ kind: "aborted" }) });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("a")]);
    await engine.idle();
    expect(t.reports[0].outcome).toEqual({ kind: "held" });
  });

  test("after stop() nothing new is claimed, and a claim that lands after it is handed back", async () => {
    let resolveClaim: (c: ClaimResult) => void = () => undefined;
    const t = makeIo({ claim: () => new Promise<ClaimResult>((r) => (resolveClaim = r)) });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("a"), job("b")]);
    await vi.waitFor(() => expect(t.claims).toHaveLength(1));
    engine.stop();
    resolveClaim({ claimed: true, attempt: 1, kind: "checklist", leafId: leaf("a") });
    await engine.idle();
    expect(t.started).toEqual([]);
    expect(t.reports).toEqual([{ jobId: jobId("a"), attempt: 1, outcome: { kind: "held" } }]);
    engine.onJobs([job("c")]);
    await engine.idle();
    expect(t.claims).toEqual([jobId("a")]);
  });

  test("stop() lets go of every source subscription", async () => {
    const t = makeIo({ claim: () => ({ claimed: false, reason: "tidyUpFirst" }) });
    const engine = createRunnerEngine(t.io);
    engine.onJobs([job("src", { status: "built" }), parallel("child", "src")]);
    await engine.idle();
    engine.stop();
    expect(t.unsubscribed).toEqual([leaf("src")]);
  });
});

describe("the beforeunload warning", () => {
  test("is on while a job of this tab runs and off when it ends or the page unmounts", async () => {
    vi.resetModules();
    let jobs: SetUpJobView[] | undefined = [job("a")];
    let finish: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    vi.doMock("convex/react", () => ({
      useConvex: () => convexStub,
    }));
    vi.doMock("./setUpApi", () => ({ useSetUpJobStatuses: () => jobs, useSetUpLinking: () => false }));
    vi.doMock("./leaf-build", async (original) => ({
      ...(await original<typeof import("./leaf-build")>()),
      convexLeafBuildDeps: () => ({}),
      buildChecklistLeaf: async () => {
        await gate;
        return { kind: "built" };
      },
    }));
    const convexStub = {
      mutation: vi.fn(async (_ref: unknown, args: Record<string, unknown>) =>
        "outcome" in args ? { ok: true } : { claimed: true, attempt: 1, kind: "checklist", leafId: leaf("a") },
      ),
      watchQuery: vi.fn(),
    };
    const { useSetUpRunner } = await import("./useSetUpRunner");
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    function Host() {
      useSetUpRunner("set1" as Id<"selectorOptions">);
      return null;
    }
    const view = render(<Host />);
    await vi.waitFor(() => expect(added.mock.calls.some(([type]) => type === "beforeunload")).toBe(true));
    const warn = added.mock.calls.find(([type]) => type === "beforeunload")?.[1] as (e: BeforeUnloadEvent) => void;
    const event = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
    warn(event);
    expect(event.defaultPrevented).toBe(true);

    await act(async () => {
      finish();
      jobs = [{ ...job("a"), status: "built" }];
    });
    await vi.waitFor(() => expect(removed.mock.calls.some(([type]) => type === "beforeunload")).toBe(true));
    view.unmount();
    vi.doUnmock("convex/react");
    vi.doUnmock("./setUpApi");
    vi.doUnmock("./leaf-build");
    void id;
  });
});
