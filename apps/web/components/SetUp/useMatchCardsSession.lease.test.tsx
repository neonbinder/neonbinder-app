/**
 * NEO-942 — the browser's Match Cards Confirm takes the row's confirm lease (the one an agent's confirm
 * takes) before it commits, and lets it go after: a lease that is not free commits nothing and says why.
 */

import { act, renderHook } from "@testing-library/react";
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

type Call = { kind: "claim" | "release" | "report" | "commit"; args: Record<string, unknown> };
let calls: Call[];
let claimAnswer: unknown;
let commits: number;

const kindOf = (args: Record<string, unknown>): Call["kind"] =>
  "outcome" in args ? "report" : "lease" in args ? "release" : "attempt" in args ? "claim" : "commit";

const convexStub = {
  watchQuery: vi.fn(() => ({ onUpdate: () => () => undefined, localQueryResult: () => undefined })),
  mutation: vi.fn(async (_ref: unknown, args: Record<string, unknown>) => {
    const kind = kindOf(args);
    calls.push({ kind, args });
    return kind === "claim" ? claimAnswer : kind === "release" ? null : { ok: true };
  }),
  query: vi.fn(async () => [{ _id: "sport1", level: "sport", value: "baseball", platformData: {} }]),
  action: vi.fn(async (_ref: unknown, args: Record<string, unknown>) => {
    if ("pairs" in args) return [];
    commits += 1;
    return { batchId: "gate", gateLinks: [], unknownTeams: [] };
  }),
};

vi.mock("convex/react", () => ({ useConvex: () => convexStub }));
vi.mock("./setUpApi", () => ({ useSetUpJobStatuses: () => [] }));

beforeEach(() => {
  calls = [];
  commits = 0;
  claimAnswer = { ok: true, lease: 12345 };
  convexStub.mutation.mockClear();
  convexStub.action.mockClear();
});

/** The lease calls and the report, in order (the commit's own writes are not what this pins). */
const leaseCalls = () => calls.filter((c) => c.kind !== "commit");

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
  test("claims the row at its attempt and batch, commits, reports, then lets the lease go (in that order)", async () => {
    const outcome = await confirmOnce(parked);
    expect(outcome).toEqual({ kind: "built" });
    expect(leaseCalls().map((c) => c.kind)).toEqual(["claim", "report", "release"]);
    expect(leaseCalls()[0].args).toEqual({ jobId: "job1", attempt: 3, batchId: "b1" });
    expect(leaseCalls()[2].args).toEqual({ jobId: "job1", lease: 12345 });
  });

  test("a row an agent is confirming is refused: nothing is committed or reported, and it says why", async () => {
    claimAnswer = { ok: false, reason: "confirming" };
    const outcome = await confirmOnce(parked);
    expect(outcome).toEqual({ kind: "refused", reason: CONFIRM_REFUSED_TEXT.confirming });
    expect(commits).toBe(0);
    expect(calls.filter((c) => c.kind === "commit")).toHaveLength(0);
    expect(leaseCalls().map((c) => c.kind)).toEqual(["claim"]);
  });

  test.each([
    ["notParked", CONFIRM_REFUSED_TEXT.notParked],
    ["staleAttempt", CONFIRM_REFUSED_TEXT.stale],
    ["staleBatch", CONFIRM_REFUSED_TEXT.stale],
  ])("%s is refused with its own sentence and commits nothing", async (reason, text) => {
    claimAnswer = { ok: false, reason };
    expect(await confirmOnce(parked)).toEqual({ kind: "refused", reason: text });
    expect(commits).toBe(0);
    expect(leaseCalls().map((c) => c.kind)).toEqual(["claim"]);
  });

  test("a commit that fails still lets the lease go", async () => {
    convexStub.action.mockImplementationOnce(async () => {
      throw new Error("prelude: boom");
    });
    await confirmOnce(parked);
    expect(leaseCalls().map((c) => c.kind)).toEqual(["claim", "report", "release"]);
    expect(leaseCalls()[1].args).toMatchObject({ outcome: { kind: "failed" } });
  });
});
