/**
 * NEO-942 — the browser's Match Cards Confirm takes the row's confirm lease (the one an agent's confirm
 * takes) before it commits, renews it before each write, reports bound to it, and lets it go after: a lease
 * that is not free commits nothing and says why, and one that is lost mid-commit writes and settles nothing.
 */

import { act, renderHook } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { SetUpJobView } from "./setUpApi";
import type { PairingResult } from "../SetSelector/CardPairingModal";
import { CONFIRM_REFUSED_TEXT } from "./useSetUpRunner";

const parked: SetUpJobView = {
  jobId: "job1" as Id<"setUpJobs">,
  leafId: "leaf1" as Id<"selectorOptions">,
  name: "Chrome Refractors",
  level: "insert",
  kind: "checklist",
  status: "parked",
  candidateBatchId: "b1",
  sources: ["bsc", "sportlots"],
  attempts: 3,
};
const result = { cards: [{ cardNumber: "1", cardName: "P1", platformData: {} }], conflictsByIndex: {} } as unknown as PairingResult;

type Kind = "claim" | "renew" | "release" | "report";
type Call = { kind: Kind; args: Record<string, unknown> };
let calls: Call[];
/** Every call in order: the lease calls, the report and the commit's two writes. */
let order: string[];
let claimAnswer: unknown;
/** Each renew's answer, in order; the last one repeats. */
let renewAnswers: unknown[];
let renewCount: number;
let commits: number;
/** The args of each commit write (not the pairs read, not the gate). */
let commitArgs: Array<Record<string, unknown>>;

const KIND_OF: Record<string, Kind> = {
  "matchCards:claimBrowserConfirm": "claim",
  "matchCards:renewBrowserConfirm": "renew",
  "matchCards:releaseBrowserConfirm": "release",
  "setUp:report": "report",
};

const convexStub = {
  watchQuery: vi.fn(() => ({ onUpdate: () => () => undefined, localQueryResult: () => undefined })),
  mutation: vi.fn(async (ref: never, args: Record<string, unknown>) => {
    const kind = KIND_OF[getFunctionName(ref)];
    if (!kind) return null; // the commit's own discard
    calls.push({ kind, args });
    order.push(kind);
    if (kind === "claim") return claimAnswer;
    if (kind === "renew") return renewAnswers[Math.min(renewCount++, renewAnswers.length - 1)];
    return kind === "release" ? null : { ok: true };
  }),
  query: vi.fn(async () => [{ _id: "sport1", level: "sport", value: "baseball", platformData: {} }]),
  action: vi.fn(async (_ref: unknown, args: Record<string, unknown>) => {
    if ("pairs" in args) return [];
    commits += 1;
    order.push("write");
    commitArgs.push(args);
    return { batchId: "gate", gateLinks: [], unknownTeams: [] };
  }),
};

vi.mock("convex/react", () => ({ useConvex: () => convexStub }));
vi.mock("./setUpApi", () => ({ useSetUpJobStatuses: () => [] }));

beforeEach(() => {
  calls = [];
  order = [];
  commits = 0;
  commitArgs = [];
  renewCount = 0;
  claimAnswer = { ok: true, lease: 12345 };
  renewAnswers = [
    { ok: true, lease: 22222 },
    { ok: true, lease: 33333 },
  ];
  convexStub.mutation.mockClear();
  convexStub.action.mockClear();
});

/** The lease calls and the report, in order. */
const leaseCalls = () => calls;

async function confirmOnce(job: SetUpJobView) {
  const { useMatchCardsSession } = await import("./useSetUpRunner");
  const hook = renderHook(() => useMatchCardsSession(job));
  let outcome: unknown;
  await act(async () => {
    outcome = await hook.result.current.confirm(result);
  });
  return outcome;
}

describe("Match Cards' Confirm and the row's confirm lease", () => {
  test("claims the row at its attempt and batch, renews before each write, reports bound to the renewed lease, then lets go", async () => {
    const outcome = await confirmOnce(parked);
    expect(outcome).toEqual({ kind: "built" });
    expect(order).toEqual(["claim", "renew", "write", "renew", "write", "report", "release"]);
    expect(calls[0].args).toEqual({ jobId: "job1", attempt: 3, batchId: "b1" });
    // Each renew carries the lease the last one answered.
    expect(calls[1].args).toEqual({ jobId: "job1", lease: 12345 });
    expect(calls[2].args).toEqual({ jobId: "job1", lease: 22222 });
    // The report is bound to the claim it read (attempt) and the lease it holds now.
    expect(calls[3].args).toEqual({ jobId: "job1", attempt: 3, outcome: { kind: "built" }, lease: 33333 });
    expect(calls[4].args).toEqual({ jobId: "job1", lease: 33333 });
  });

  test("the commit carries the lease it holds, so its own writes compare it in their transaction", async () => {
    await confirmOnce(parked);
    // The gate (resolve) is a read and carries none; the commit carries the lease its renew just answered.
    expect(commitArgs).toHaveLength(2);
    expect(commitArgs[0]).not.toHaveProperty("confirmLease");
    expect(commitArgs[1]).toMatchObject({ confirmLease: { jobId: "job1", lease: 33333 } });
  });

  test("a lease lost before a write aborts: nothing more is written, nothing is reported, no release is sent", async () => {
    renewAnswers = [{ ok: true, lease: 22222 }, { ok: false, reason: "lost" }];
    const outcome = await confirmOnce(parked);
    expect(outcome).toEqual({ kind: "aborted" });
    // The first write landed under a live lease; the second never ran.
    expect(order).toEqual(["claim", "renew", "write", "renew"]);
    expect(commits).toBe(1);
  });

  test("a lease lost before the first write writes nothing at all", async () => {
    renewAnswers = [{ ok: false, reason: "lost" }];
    expect(await confirmOnce(parked)).toEqual({ kind: "aborted" });
    expect(order).toEqual(["claim", "renew"]);
    expect(commits).toBe(0);
  });

  test("a row an agent is confirming is refused: nothing is committed or reported, and it says why", async () => {
    claimAnswer = { ok: false, reason: "confirming" };
    const outcome = await confirmOnce(parked);
    expect(outcome).toEqual({ kind: "refused", reason: CONFIRM_REFUSED_TEXT.confirming });
    expect(commits).toBe(0);
    expect(leaseCalls().map((c) => c.kind)).toEqual(["claim"]);
  });

  test.each([
    // Another tab of the run's own admin (the ledger's `heldByYou`) is "another tab"; any other viewer is not told so.
    ["confirmingBrowser", CONFIRM_REFUSED_TEXT.confirmingBrowserOther],
    ["anotherAdmin", CONFIRM_REFUSED_TEXT.anotherAdmin],
    ["notParked", CONFIRM_REFUSED_TEXT.notParked],
    ["staleAttempt", CONFIRM_REFUSED_TEXT.stale],
    ["staleBatch", CONFIRM_REFUSED_TEXT.stale],
  ])("%s is refused with its own sentence and commits nothing", async (reason, text) => {
    claimAnswer = { ok: false, reason };
    expect(await confirmOnce(parked)).toEqual({ kind: "refused", reason: text });
    expect(commits).toBe(0);
    expect(leaseCalls().map((c) => c.kind)).toEqual(["claim"]);
  });

  test("the run's own admin, whose other tab holds the row, is told it is another tab", async () => {
    claimAnswer = { ok: false, reason: "confirmingBrowser" };
    expect(await confirmOnce({ ...parked, confirming: "browser", heldByYou: true })).toEqual({
      kind: "refused",
      reason: CONFIRM_REFUSED_TEXT.confirmingBrowser,
    });
    expect(CONFIRM_REFUSED_TEXT.confirmingBrowserOther).not.toMatch(/another tab/i);
  });

  test("a refetch does nothing while a confirm holds the row: no build, no report", async () => {
    const { useMatchCardsSession } = await import("./useSetUpRunner");
    for (const confirming of ["agent", "browser"] as const) {
      convexStub.action.mockClear();
      calls = [];
      const hook = renderHook(() => useMatchCardsSession({ ...parked, confirming }));
      let outcome: unknown;
      await act(async () => {
        outcome = await hook.result.current.refetch();
      });
      expect(outcome).toEqual({ kind: "aborted" });
      expect(convexStub.action).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    }
  });

  test("a commit that fails still reports, and lets the lease go", async () => {
    convexStub.action.mockImplementationOnce(async () => {
      throw new Error("prelude: boom");
    });
    await confirmOnce(parked);
    expect(leaseCalls().map((c) => c.kind)).toEqual(["claim", "renew", "report", "release"]);
    expect(calls[2].args).toMatchObject({ outcome: { kind: "failed" }, attempt: 3, lease: 22222 });
  });
});
