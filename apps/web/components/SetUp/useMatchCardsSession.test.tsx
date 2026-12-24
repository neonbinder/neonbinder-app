/**
 * NEO-681 (D8) — Match Cards on a parked row: the stored batch feeds the
 * dialog, Confirm runs the resume tail and reports, closing leaves the row
 * parked (nothing is called), and a batch that is gone can be fetched again.
 */

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import type { SetUpJobView } from "./setUpApi";
import type { PairingResult } from "../SetSelector/CardPairingModal";

const LEAF = "leaf1" as Id<"selectorOptions">;
const parked: SetUpJobView = {
  jobId: "job1" as Id<"setUpJobs">,
  leafId: LEAF,
  name: "Chrome Refractors",
  level: "insert",
  kind: "checklist",
  status: "parked",
  candidateBatchId: "b1",
  sources: ["bsc", "sportlots"],
  attempts: 1,
};

const card = (n: string, bucket: string) => ({
  _id: `c${n}`,
  cardNumber: n,
  cardName: `P${n}`,
  players: [`P${n}`],
  bucket,
  platformData: {},
});

let batch: unknown;
let listeners: Array<() => void>;
const convexStub = {
  watchQuery: vi.fn(() => ({
    onUpdate: (cb: () => void) => {
      listeners.push(cb);
      return () => undefined;
    },
    localQueryResult: () => batch,
  })),
  // The claim, each renew and the report all answer ok; the lease is whatever the row now holds.
  mutation: vi.fn(async () => ({ ok: true, lease: 100 })),
  query: vi.fn(async () => [{ _id: "sport1", level: "sport", value: "baseball", platformData: {} }]),
  action: vi.fn(async (_ref: unknown, args: Record<string, unknown>) =>
    "pairs" in args ? [] : { batchId: "gate", gateLinks: [], unknownTeams: [] },
  ),
};

vi.mock("convex/react", () => ({ useConvex: () => convexStub }));
vi.mock("./setUpApi", () => ({ useSetUpJobStatuses: () => [] }));

beforeEach(() => {
  batch = undefined;
  listeners = [];
  convexStub.mutation.mockClear();
  convexStub.action.mockClear();
});

async function session(job: SetUpJobView | null) {
  const { useMatchCardsSession } = await import("./useSetUpRunner");
  return renderHook(() => useMatchCardsSession(job));
}

describe("the parked row's Match Cards", () => {
  test("loading until the subscription answers, then ready on the batch the job parked on", async () => {
    const hook = await session(parked);
    expect(hook.result.current.status).toBe("loading");
    expect(hook.result.current.initialData).toBeNull();

    batch = { batchId: "b1", total: 2, ready: 2, cards: [card("1", "matched"), card("2", "bscOnly")] };
    act(() => listeners.forEach((l) => l()));
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    expect(hook.result.current.initialData?.autoMatched).toHaveLength(1);
    expect(hook.result.current.initialData?.unmatchedBsc).toHaveLength(1);
    expect(hook.result.current.sources).toEqual(["bsc", "sportlots"]);
  });

  test("a different or empty batch reads as gone, so the row can fetch again", async () => {
    const hook = await session(parked);
    batch = { batchId: "other", total: 1, ready: 1, cards: [card("1", "matched")] };
    act(() => listeners.forEach((l) => l()));
    await waitFor(() => expect(hook.result.current.status).toBe("gone"));

    batch = null;
    act(() => listeners.forEach((l) => l()));
    await waitFor(() => expect(hook.result.current.status).toBe("gone"));
  });

  test("Confirm runs the resume tail and reports built, bound to the row's attempt and the lease it holds", async () => {
    const hook = await session(parked);
    const result = { cards: [{ cardNumber: "1", cardName: "P1", platformData: {} }], conflictsByIndex: {} };
    let outcome: unknown;
    await act(async () => {
      outcome = await hook.result.current.confirm(result as unknown as PairingResult);
    });
    expect(outcome).toEqual({ kind: "built" });
    expect(convexStub.mutation).toHaveBeenCalledWith(expect.anything(), {
      jobId: "job1",
      attempt: 1,
      outcome: { kind: "built" },
      lease: 100,
    });
  });

  test("a commit that throws is reported failed, with production's sentence, for Try again", async () => {
    convexStub.action.mockImplementation(async (_ref: unknown, args: Record<string, unknown>) => {
      if ("pairs" in args) return [];
      if ("gateLinks" in args || "batchId" in args) throw new Error("prelude: boom");
      return { batchId: "gate", gateLinks: [], unknownTeams: [] };
    });
    const hook = await session(parked);
    await act(async () => {
      await hook.result.current.confirm({ cards: [], conflictsByIndex: {} } as PairingResult);
    });
    expect(convexStub.mutation).toHaveBeenCalledWith(expect.anything(), {
      jobId: "job1",
      attempt: 1,
      outcome: { kind: "failed", failure: "Commit failed: prelude: boom" },
      lease: 100,
    });
  });

  test("no job, nothing to do", async () => {
    const hook = await session(null);
    expect(hook.result.current.status).toBe("loading");
    await act(async () => {
      expect(await hook.result.current.confirm({ cards: [], conflictsByIndex: {} } as PairingResult)).toEqual({
        kind: "aborted",
      });
    });
    expect(convexStub.mutation).not.toHaveBeenCalled();
  });
});
