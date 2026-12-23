/**
 * NEO-681 (D5, D6), NEO-940 — what is left of the browser runner's picker.
 *
 * The server runs the queue now (`convex/setUpExecutor.ts`), and each case of this file that has a
 * counterpart there was retired with the browser run. What stays pins `createRunnerEngine` where the
 * executor's test has no case yet: the worker's run/report/heartbeat paths, which need a Clerk session
 * and a loopback client, and the engine's own stop(). Delete this file and the engine together once
 * `setUpExecutor.test.ts` covers those (see the header of `useSetUpRunner.ts`).
 *
 * Retired, and where each is pinned now (`convex/setUpExecutor.test.ts` unless named):
 *   claimed/run/reported built with the claim's attempt  pump "claims the Base first ... {jobId, attempt}"; settle "built is a report"
 *   two at a time, one checklist                         pump "two jobs at most, one checklist ..."
 *   a throttled claim stops the pass                     pump "a running pair is never joined by a third"
 *   a job not queued is never claimed                    pump claims `queued` rows only; setUp.test.ts claim "notQueued"
 *   a skipped job / a parallel on a skipped source       "a skipped job is never claimed, and a parallel whose source was skipped never starts"
 *   a parallel waits for its source                      pump "two jobs at most ..." (Gold waits on Aces); setUp.test.ts "waitingOnSource"
 *   a pink source holds, then starts once it clears      pump "a parallel whose source has a pink card is left queued and re-checked ..."
 *   the lookups refusal is held the same way             pump treats tidyUpFirst and lookingUpTeams alike; setUp.test.ts claim "lookingUpTeams"
 *   held outcome / held waits HELD_RETRY_MS              settle "held does not stamp the window and asks for the re-check HELD_RETRY_MS out"
 *   any other refusal is the failure the leaf reported   "a failed outcome is stored as the leaf said it, unchanged"
 *   a stale report is dropped                            settle "a stale or missing claim changes nothing"
 *   a parked job carries its batch and sources           setUp.test.ts report "parked" cases (settle is reportJob)
 *   an abandoned run goes back to queued                 settle "aborted goes back to queued at once"
 *   the beforeunload warning                             removed on purpose (Jason, flow-required): BuildStep.test.tsx "never runs a job itself"
 */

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

describe("what the browser engine still pins (no counterpart in setUpExecutor.test.ts yet)", () => {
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
