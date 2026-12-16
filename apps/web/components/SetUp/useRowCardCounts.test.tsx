/**
 * NEO-854 — `useRowCardCountState().settled`: true only once every read the
 * counts depend on has answered, so a caller can tell "no count" from "not read
 * yet". Group Parallels waits for it before suggesting anything.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Id } from "../../convex/_generated/dataModel";

vi.mock("../../convex/_generated/api", () => ({
  api: {
    publishedChecklists: { getForSet: "getForSet", leafChecklistSummary: "leafChecklistSummary" },
    marketplaceFetchCache: { statusForSet: "statusForSet" },
  },
}));

let checklist: unknown;
let fetched: unknown;
const summaryQuery = vi.fn();

// One client for the life of the test, as the real provider hands out.
const client = { query: (...args: unknown[]) => summaryQuery(...args) };
vi.mock("convex/react", () => ({
  useConvex: () => client,
  useQuery: (ref: string, args: unknown) => {
    if (args === "skip") return undefined;
    return ref === "getForSet" ? checklist : fetched;
  },
}));

import { useRowCardCountState } from "./useRowCardCounts";

const SET_ID = "set1" as Id<"selectorOptions">;
const row = (id: string) => ({ _id: id as Id<"selectorOptions">, platformData: {} });
const ROWS_A = [row("a1"), row("a2")];
const ROWS_B = [row("b1")];

afterEach(() => {
  checklist = undefined;
  fetched = undefined;
  summaryQuery.mockReset();
});

describe("useRowCardCountState — settled (NEO-854)", () => {
  test("the checklist query still pending: not settled", () => {
    checklist = undefined;
    fetched = { lines: [] };
    const { result } = renderHook(() => useRowCardCountState(SET_ID, ROWS_A, true));
    expect(result.current.settled).toBe(false);
  });

  test("the fetch-status query still pending: not settled", () => {
    checklist = null;
    fetched = undefined;
    const { result } = renderHook(() => useRowCardCountState(SET_ID, ROWS_A, true));
    expect(result.current.settled).toBe(false);
  });

  test("a checklist is there but the per-row read has not answered: not settled, then settled with its counts", async () => {
    checklist = { checklistId: "c1" };
    fetched = { lines: [] };
    const pending: Array<(value: unknown) => void> = [];
    const answer = (value: unknown) => pending.forEach((resolve) => resolve(value));
    summaryQuery.mockImplementation(() => new Promise((resolve) => pending.push(resolve)));

    const { result } = renderHook(() => useRowCardCountState(SET_ID, ROWS_A, true));
    expect(result.current.settled).toBe(false);

    await act(async () => {
      answer({ kind: "sections", rowCount: 12 });
    });
    expect(result.current.settled).toBe(true);
    expect(result.current.counts.get("a1")).toBe(12);
  });

  test("a checklist is there but the per-row read is for OTHER rows: not settled until these rows are read", async () => {
    checklist = { checklistId: "c1" };
    fetched = { lines: [] };
    summaryQuery.mockResolvedValue({ kind: "none", rowCount: 0 });

    const { result, rerender } = renderHook(
      ({ rows }) => useRowCardCountState(SET_ID, rows, true),
      { initialProps: { rows: ROWS_A } },
    );
    await act(async () => {});
    expect(result.current.settled).toBe(true);

    // The rows change: the read held is for the old rows, so the answer is not in.
    let answer!: (value: unknown) => void;
    summaryQuery.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    rerender({ rows: ROWS_B });
    expect(result.current.settled).toBe(false);

    await act(async () => {
      answer({ kind: "none", rowCount: 0 });
    });
    expect(result.current.settled).toBe(true);
  });

  test("turned off and on again (the popup closed and reopened): the same rows are read afresh, never the old counts", async () => {
    checklist = { checklistId: "c1" };
    fetched = { lines: [] };
    summaryQuery.mockResolvedValue({ kind: "sections", rowCount: 12 });
    const { result, rerender } = renderHook(
      ({ enabled }) => useRowCardCountState(SET_ID, ROWS_B, enabled),
      { initialProps: { enabled: true } },
    );
    await act(async () => {});
    expect(result.current.counts.get("b1")).toBe(12);

    rerender({ enabled: false });
    let answer!: (value: unknown) => void;
    summaryQuery.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    rerender({ enabled: true });
    expect(result.current.settled).toBe(false);
    expect(result.current.counts.size).toBe(0);

    await act(async () => {
      answer({ kind: "sections", rowCount: 20 });
    });
    expect(result.current.settled).toBe(true);
    expect(result.current.counts.get("b1")).toBe(20);
  });

  test("no checklist settles at once, with the fetch status in", () => {
    checklist = null;
    fetched = { lines: [] };
    const { result } = renderHook(() => useRowCardCountState(SET_ID, ROWS_A, true));
    expect(result.current.settled).toBe(true);
    expect(summaryQuery).not.toHaveBeenCalled();
  });

  test("no rows settles at once, even with a checklist", () => {
    checklist = { checklistId: "c1" };
    fetched = { lines: [] };
    const { result } = renderHook(() => useRowCardCountState(SET_ID, [], true));
    expect(result.current.settled).toBe(true);
    expect(summaryQuery).not.toHaveBeenCalled();
  });

  test("disabled is never settled", () => {
    checklist = null;
    fetched = { lines: [] };
    const { result } = renderHook(() => useRowCardCountState(SET_ID, ROWS_A, false));
    expect(result.current.settled).toBe(false);
    expect(result.current.counts.size).toBe(0);
  });
});
